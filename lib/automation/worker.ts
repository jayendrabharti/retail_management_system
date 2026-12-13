import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import type { AutomationVersion, IntegrationEvent, IntegrationJob, Prisma, PrismaClient } from "@prisma/client";
import { automationTriggers, ruleDefinition, type RuleDefinition } from "@/lib/automation/contracts";
import { actionEvent, allowedActions, AutomationError, invoiceEvent, invoiceScope, matchingTargets, stockEvent } from "@/lib/automation/domain";
import { localDate, nextOccurrence } from "@/lib/automation/schedule";
import { lockIntegrationQueue, type JobResult } from "@/lib/integration-worker";
import { saveBusinessNotification } from "@/lib/notification-store";
import { sendLocalAlert } from "@/lib/webhooks/mail";
import { deliverSignedWebhook } from "@/lib/webhooks/worker";
import { lockBusinessStock } from "@/lib/warehouse-access";
import { postFormulaFee } from "@/lib/formulas/domain";
import { FormulaError } from "@/lib/formulas/engine";

type Tx = Prisma.TransactionClient;
const evaluateKind = "AUTOMATION_EVALUATE";
const actionKind = "AUTOMATION_ACTION";
export const automationJobKinds = [evaluateKind, actionKind];
const actionType = "automation.action";
const result = (code: string): JobResult => ({ outcome: "success", code });
const fail = (code: string): JobResult => ({ outcome: "fail", code });
const readEvent = (tx: Tx, businessId: string, id: string) => tx.integrationEvent.findUnique({
  where: { id_businessId: { id, businessId } },
});

async function enqueue(tx: Tx, version: AutomationVersion, event: Prisma.IntegrationEventUncheckedCreateInput,
  kind: typeof evaluateKind | typeof actionKind, nextRunAt: Date) {
  const row = await tx.integrationEvent.upsert({
    where: { businessId_type_operationId: { businessId: version.businessId, type: event.type, operationId: event.operationId } },
    create: event, update: {}, select: { id: true },
  });
  const { businessId, id: queueId } = version;
  await tx.integrationJob.upsert({
    where: { queueId_eventId_kind: { queueId, eventId: row.id, kind } },
    create: { queueId, eventId: row.id, businessId, kind, nextRunAt, createdAt: new Date() }, update: {},
  });
}

const occurrenceKey = (versionId: string, date: string) => "automation-schedule:" + versionId + ":" + date;

export async function enqueueDueAutomations(db: PrismaClient, now = new Date(), businessId?: string) {
  const pending = await db.automationVersion.findMany({
    where: { nextRunAt: { lte: now }, businessId, trigger: "invoice.overdue" },
    orderBy: [{ nextRunAt: "asc" }, { id: "asc" }], take: 25, select: { id: true, businessId: true },
  });
  for (const picked of pending) {
    await db.$transaction(async (tx) => {
      await lockIntegrationQueue(tx, picked.businessId, picked.id);
      const version = await tx.automationVersion.findUniqueOrThrow({ where: { id: picked.id },
        include: { rule: { include: { business: { select: { timeZone: true } } } } },
      });
      if (version.rule.state !== "ENABLED" || version.rule.currentVersion !== version.version ||
        !version.nextRunAt || version.nextRunAt > now) return;
      const config = ruleDefinition.parse(version.definition);
      const { timeZone } = version.rule.business;
      const date = localDate(version.nextRunAt, timeZone);
      await enqueue(tx, version, {
        businessId: version.businessId, warehouseId: version.warehouseId, type: "invoice.overdue",
        operationId: occurrenceKey(version.id, date), entityId: version.ruleId, orderId: version.ruleId,
        occurredAt: version.nextRunAt, payload: { localDate: date, timeZone },
      }, evaluateKind, now);
      const nextRunAt = nextOccurrence(now, config.schedule!, timeZone);
      await tx.automationVersion.update({ where: { id: version.id }, data: { nextRunAt } });
    });
  }
}

function assertOrigin(version: AutomationVersion, config: RuleDefinition, event: IntegrationEvent | null) {
  if (event?.type.startsWith("automation.")) throw new AutomationError("LOOP_BLOCKED");
  if (!event || event.type !== config.trigger || event.warehouseId !== version.warehouseId) {
    throw new AutomationError("INVALID_RULE");
  }
  if (config.trigger === "invoice.overdue" &&
      event.operationId !== occurrenceKey(version.id, invoiceEvent.parse(event.payload).localDate)) {
    throw new AutomationError("INVALID_RULE");
  }
  return event;
}

async function evaluate(tx: Tx, version: AutomationVersion, config: RuleDefinition, event: IntegrationEvent) {
  const origin = assertOrigin(version, config, event);
  await allowedActions(tx, version.operatorAuthId, version.businessId, config, true);
  const targets = await matchingTargets(tx, version.businessId, config, origin);
  const due = new Date(origin.occurredAt.getTime() + config.delayMinutes * 60_000);
  for (const target of targets) {
    for (const action of config.actions) {
      const key = createHash("sha256").update(JSON.stringify([version.id, origin.id, target.id, action.kind])).digest("hex");
      await enqueue(tx, version, {
        businessId: version.businessId, warehouseId: version.warehouseId, type: actionType, orderId: origin.orderId,
        operationId: "automation-action:" + key, entityId: target.id, occurredAt: origin.occurredAt,
        payload: { originId: origin.id, action: action.kind, reference: target.reference, detail: target.detail },
      }, actionKind, due);
    }
  }
  return result(targets.length ? "QUEUED_ACTIONS" : "NO_MATCH");
}

async function executeAction(tx: Tx, version: AutomationVersion, config: RuleDefinition, event: IntegrationEvent): Promise<JobResult> {
  if (event.type !== actionType) throw new AutomationError("INVALID_RULE");
  const { originId, action, reference, detail } = actionEvent.parse(event.payload);
  const origin = assertOrigin(version, config, await readEvent(tx, version.businessId, originId));
  const selected = config.actions.find(({ kind }) => kind === action);
  if (!selected) throw new AutomationError("INVALID_RULE");
  if (selected.kind === "webhook") await lockIntegrationQueue(tx, version.businessId, selected.subscriptionId);
  if (selected.kind === "lateFee") await lockBusinessStock(tx, version.businessId);
  const destinations = await allowedActions(tx, version.operatorAuthId, version.businessId, config, true);
  const [target] = await matchingTargets(tx, version.businessId, config, origin, { targetId: event.entityId });
  if (!target) return result("TARGET_CHANGED");
  const title = automationTriggers[config.trigger];
  const message = (reference ?? target.reference) + " · " + (detail ?? target.detail);
  switch (selected.kind) {
    case "lateFee": {
      const { localDate: occurrenceDate } = invoiceEvent.parse(origin.payload);
      const applied = await postFormulaFee(tx, { ...destinations.actor, warehouseId: version.warehouseId }, target.id,
        { source: "AUTOMATION", occurrenceDate });
      return result(applied.code);
    }
    case "notify":
      await saveBusinessNotification(tx, {
        id: "automation-" + event.id, businessId: version.businessId, title, message, administratorOnly: true,
        type: config.trigger === "invoice.overdue" ? "PAYMENT_DUE" : config.trigger === "inventory.decreased" ? "LOW_STOCK" : "SYSTEM_ALERT",
      });
      return result("NOTIFIED");
    case "review": {
      const { localDate: date } = invoiceEvent.parse(origin.payload);
      const updated = await tx.sale.updateMany({
        where: { ...invoiceScope(version.businessId, config, date), id: target.id, collectionReviewRequestedAt: null },
        data: { collectionReviewRequestedAt: new Date() },
      });
      return result(updated.count ? "REVIEW_FLAGGED" : "ALREADY_FLAGGED_OR_CHANGED");
    }
    case "email":
      try {
        await sendLocalAlert({ from: "SEED alerts <automation@seed.test>", to: destinations.email!,
          subject: "SEED automation · " + title, messageId: "<automation-" + event.id + "@seed.test>",
          text: title + "\n" + message + "\nOpen Settings > Automations to review the execution.\n",
        });
        return result("MAIL_SENT");
      } catch { return { outcome: "retry", code: "MAIL_RETRY" }; }
    case "webhook":
      return deliverSignedWebhook(destinations.subscription!, {
        id: event.id, type: origin.type, version: 1, occurredAt: event.occurredAt,
        data: {
          sourceEventId: origin.id, warehouseId: version.warehouseId, entityId: target.id,
          ...(config.trigger === "inventory.decreased" ? stockEvent.parse(origin.payload)
            : config.trigger === "invoice.overdue" ? invoiceEvent.parse(origin.payload) : { orderId: origin.orderId }),
        },
      });
  }
}

function handler(run: typeof evaluate) {
  return {
    async run(tx: Tx, job: IntegrationJob): Promise<JobResult> {
      const version = await tx.automationVersion.findUnique({
        where: { id_businessId: { id: job.queueId, businessId: job.businessId } }, include: { rule: true },
      });
      if (!version || version.rule.state !== "ENABLED" || version.rule.currentVersion !== version.version) return fail("RULE_INACTIVE");
      const config = ruleDefinition.safeParse(version.definition);
      const event = await readEvent(tx, job.businessId, job.eventId);
      if (!config.success || !event || event.warehouseId !== version.warehouseId || config.data.warehouseId !== version.warehouseId ||
          config.data.trigger !== version.trigger) return fail("INVALID_RULE");
      await tx.$executeRaw`SAVEPOINT automation_work`;
      try {
        const outcome = await run(tx, version, config.data, event);
        await tx.$executeRaw`RELEASE SAVEPOINT automation_work`;
        return outcome;
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT automation_work`;
        await tx.$executeRaw`RELEASE SAVEPOINT automation_work`;
        if (error instanceof AutomationError) return fail(error.code);
        if (error instanceof FormulaError) return fail("FEE_FORMULA_ERROR");
        if (error instanceof z.ZodError) return fail("INVALID_RULE");
        return { outcome: "retry", code: "WORK_RETRY" };
      }
    },
  };
}

export const automationHandlers = {
  [evaluateKind]: handler(evaluate),
  [actionKind]: handler(executeAction),
};
