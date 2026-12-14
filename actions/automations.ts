"use server";

import { z } from "zod";
import type { AutomationVersion, Prisma } from "@prisma/client";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { lockIntegrationQueue } from "@/lib/integration-worker";
import { reference, ruleDefinition, triggerNames, uuid, type RuleDefinition } from "@/lib/automation/contracts";
import { allowedActions, automationAdmin, AutomationError, matchingTargets, sandboxDestination } from "@/lib/automation/domain";
import { canonicalTimeZone, localDate, nextOccurrence } from "@/lib/automation/schedule";
import { automationJobKinds } from "@/lib/automation/worker";
import { verifiedTestEmail, webhookMailEnabled } from "@/lib/webhooks/mail";
import { activeFinanceFormula } from "@/lib/formulas/domain";

type Tx = Prisma.TransactionClient;
const scope = z.object({ businessId: reference });
const ruleScope = scope.extend({ ruleId: uuid, expectedVersion: z.number().int().positive() });
const saveSchema = scope.extend({ ruleId: uuid, expectedVersion: z.number().int().nonnegative(), definition: ruleDefinition });
const previewSchema = scope.extend({ definition: ruleDefinition, eventId: uuid.optional() });
const sampleSchema = scope.extend({ warehouseId: reference, trigger: z.enum(triggerNames) });
const historySchema = scope.extend({ ruleId: uuid, before: uuid.optional() });
const states = ["READY", "RUNNING"] as const;

async function requireFeeFormula(tx: Tx, businessId: string, definition: RuleDefinition) {
  if (!definition.actions.some(({ kind }) => kind === "lateFee")) return;
  const policy = await activeFinanceFormula(tx, businessId, definition.warehouseId, "OVERDUE_FEE");
  if (!policy || (policy.definition.customerId && definition.customerId && policy.definition.customerId !== definition.customerId)) {
    throw new AutomationError("FEE_INACTIVE", "Publish an overdue fee formula for this warehouse and customer in Settings → Finance formulas");
  }
}

async function reply<T>(work: () => Promise<T>) {
  try { return { data: await work(), error: null }; }
  catch (error) {
    if (error instanceof AutomationError) return { data: null, error: error.message };
    if (error instanceof z.ZodError) return { data: null, error: error.issues[0].message };
    return { data: null, error: "The automation request could not be confirmed. Refresh and try again." };
  }
}

async function session(businessId: string) {
  const identity = await warehouseIdentity();
  if (!identity.userId || identity.businessId !== businessId) throw new AutomationError("SCOPE_DENIED", "Select an authorized business");
  return { ...identity, userId: identity.userId };
}

async function currentVersion(tx: Tx, businessId: string, ruleId: string) {
  const rule = await tx.automationRule.findUnique({ where: { id_businessId: { id: ruleId, businessId } } });
  if (!rule) throw new AutomationError("SCOPE_DENIED");
  const version = await tx.automationVersion.findUniqueOrThrow({
    where: { ruleId_version: { ruleId, version: rule.currentVersion } },
  });
  return { rule, version };
}

async function cancelPending(tx: Tx, version: AutomationVersion) {
  const where = { businessId: version.businessId, queueId: version.id, kind: { in: automationJobKinds }, status: { in: [...states] } };
  const updated = await tx.integrationJob.updateMany({
    where, data: { status: "FAILED", resultCode: "RULE_INACTIVE", leaseToken: null, leaseUntil: null },
  });
  if (updated.count) {
    await tx.integrationJobAttempt.updateMany({
      where: { status: "RUNNING", job: { businessId: version.businessId, queueId: version.id, resultCode: "RULE_INACTIVE" } },
      data: { status: "CANCELLED", code: "RULE_INACTIVE", finishedAt: new Date() },
    });
  }
  await tx.automationVersion.update({ where: { id: version.id }, data: { nextRunAt: null } });
}

export async function getAutomationWorkspaceAction(input: z.input<typeof scope>) {
  return reply(async () => {
    const { businessId } = scope.parse(input);
    const identity = await session(businessId);
    await automationAdmin(prisma, identity.userId, businessId);
    const summaries = await prisma.automationRule.findMany({ where: { businessId }, orderBy: { updatedAt: "desc" }, include: {
      versions: { take: 1, orderBy: { version: "desc" }, select: { warehouseId: true, definition: true, nextRunAt: true } },
    } });
    const [business, warehouses, products, customers, subscriptions] = await Promise.all([
      prisma.business.findUniqueOrThrow({ where: { id: businessId }, select: { timeZone: true } }),
      prisma.warehouse.findMany({ where: { businessId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.product.findMany({ where: { businessId, isActive: true, trackInventory: true }, select: { id: true, sku: true, name: true }, orderBy: { sku: "asc" } }),
      prisma.party.findMany({ where: { businessId, isActive: true, type: { in: ["CUSTOMER", "BOTH"] } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.webhookSubscription.findMany({ where: { businessId, queue: { paused: false } },
        select: { id: true, name: true, destination: true, warehouseId: true }, orderBy: { name: "asc" } }),
    ]);
    const rules = summaries.map(({ versions: [version], ...rule }) => ({
      ...rule, definition: ruleDefinition.parse(version.definition), nextRunAt: version.nextRunAt,
    }));
    const webhooks = subscriptions.filter(({ destination }) => sandboxDestination(destination))
      .map(({ id, name, warehouseId }) => ({ id, name, warehouseId }));
    const email = webhookMailEnabled() ? verifiedTestEmail({
      email: identity.email, email_confirmed_at: identity.emailConfirmedAt,
    }) : null;
    return { ...business, rules, warehouses, products, customers, webhooks, email };
  });
}

export async function setAutomationTimeZoneAction(input: { businessId: string; timeZone: string }) {
  return reply(async () => {
    const data = scope.extend({ timeZone: z.string().trim().max(100) }).parse(input);
    const timeZone = canonicalTimeZone(data.timeZone);
    if (!timeZone) throw new AutomationError("INVALID_RULE", "Enter an IANA timezone such as Asia/Kolkata or America/New_York");
    const identity = await session(data.businessId);
    return prisma.$transaction(async (tx) => {
      await lockIntegrationQueue(tx, data.businessId, "automation-control");
      await automationAdmin(tx, identity.userId, data.businessId);
      const current = await tx.business.findUniqueOrThrow({ where: { id: data.businessId }, select: { timeZone: true } });
      if (current.timeZone === timeZone) return current;
      const enabled = await tx.automationVersion.findFirst({ where: { businessId: data.businessId, nextRunAt: { not: null } }, select: { id: true } });
      if (enabled) throw new AutomationError("INVALID_RULE", "Disable enabled schedules before changing the business timezone");
      return tx.business.update({ where: { id: data.businessId }, data: { timeZone }, select: { timeZone: true } });
    });
  });
}

export async function saveAutomationRuleAction(input: z.input<typeof saveSchema>) {
  return reply(async () => {
    const { businessId, ruleId, expectedVersion, definition } = saveSchema.parse(input);
    const identity = await session(businessId);
    const selectedEmail = definition.actions.find((action) => action.kind === "email");
    if (selectedEmail && selectedEmail.recipient !== verifiedTestEmail({
      email: identity.email, email_confirmed_at: identity.emailConfirmedAt,
    })) throw new AutomationError("MAIL_UNVERIFIED");
    return prisma.$transaction(async (tx) => {
      await lockIntegrationQueue(tx, businessId, "automation-control");
      await allowedActions(tx, identity.userId, businessId, definition, false);
      const existing = await tx.automationRule.findUnique({ where: { id_businessId: { id: ruleId, businessId } } });
      if (!expectedVersion && existing) {
        const { version } = await currentVersion(tx, businessId, ruleId);
        const same = version.operatorAuthId === identity.userId && existing.currentVersion === 1 &&
          JSON.stringify(ruleDefinition.parse(version.definition)) === JSON.stringify(definition);
        if (same) return { id: ruleId, version: 1 };
      }
      if (expectedVersion !== (existing?.currentVersion ?? 0)) throw new AutomationError("INVALID_RULE", "The rule changed. Refresh before saving another version");
      if (existing) {
        const { version } = await currentVersion(tx, businessId, ruleId);
        await lockIntegrationQueue(tx, businessId, version.id);
        await cancelPending(tx, version);
      }
      const version = expectedVersion + 1;
      const fields = { name: definition.name, currentVersion: version, state: "DRAFT" as const };
      if (existing) await tx.automationRule.update({ where: { id_businessId: { id: ruleId, businessId } }, data: fields });
      else await tx.automationRule.create({ data: { id: ruleId, businessId, ...fields } });
      const queue = await tx.integrationQueue.create({ data: { businessId } });
      await tx.automationVersion.create({ data: {
        id: queue.id, businessId, ruleId, version, warehouseId: definition.warehouseId, trigger: definition.trigger,
        definition, operatorAuthId: identity.userId, createdAt: new Date(),
      } });
      return { id: ruleId, version };
    }, { timeout: 18_000 });
  });
}

export async function setAutomationEnabledAction(input: z.input<typeof ruleScope> & { enabled: boolean }) {
  return reply(async () => {
    const { businessId, ruleId, expectedVersion, enabled } = ruleScope.extend({ enabled: z.boolean() }).parse(input);
    const identity = await session(businessId);
    return prisma.$transaction(async (tx) => {
      await lockIntegrationQueue(tx, businessId, "automation-control");
      await automationAdmin(tx, identity.userId, businessId);
      const { rule, version } = await currentVersion(tx, businessId, ruleId);
      if (expectedVersion !== version.version) throw new AutomationError("INVALID_RULE", "Refresh before changing the rule state");
      await lockIntegrationQueue(tx, businessId, version.id);
      if (enabled && rule.state === "ENABLED") return { state: rule.state };
      let activeVersion = version;
      if (enabled) {
        const definition = ruleDefinition.parse(version.definition);
        await allowedActions(tx, version.operatorAuthId, businessId, definition, true);
        await requireFeeFormula(tx, businessId, definition);
        if (rule.state === "DISABLED") {
          const queue = await tx.integrationQueue.create({ data: { businessId } });
          activeVersion = await tx.automationVersion.create({ data: {
            id: queue.id, businessId, ruleId, version: version.version + 1, warehouseId: version.warehouseId,
            trigger: version.trigger, definition, operatorAuthId: version.operatorAuthId, createdAt: new Date(),
          } });
        }
        if (definition.schedule) {
          const { timeZone } = await tx.business.findUniqueOrThrow({ where: { id: businessId }, select: { timeZone: true } });
          await tx.automationVersion.update({ where: { id: activeVersion.id },
            data: { nextRunAt: nextOccurrence(new Date(), definition.schedule, timeZone) } });
        }
      } else {
        await cancelPending(tx, version);
      }
      const state = enabled ? "ENABLED" : "DISABLED";
      await tx.automationRule.update({ where: { id_businessId: { id: ruleId, businessId } },
        data: { state, currentVersion: activeVersion.version } });
      return { state };
    }, { timeout: 18_000 });
  });
}

export async function getAutomationSamplesAction(input: z.input<typeof sampleSchema>) {
  return reply(async () => {
    const { businessId, warehouseId, trigger } = sampleSchema.parse(input);
    const identity = await session(businessId);
    await automationAdmin(prisma, identity.userId, businessId, warehouseId);
    if (trigger === "invoice.overdue") return [];
    return prisma.integrationEvent.findMany({ where: { businessId, warehouseId, type: trigger },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 15, select: { id: true, occurredAt: true, entityId: true } });
  });
}

export async function previewAutomationAction(input: z.input<typeof previewSchema>) {
  return reply(async () => {
    const { businessId, definition, eventId } = previewSchema.parse(input);
    const identity = await session(businessId);
    await allowedActions(prisma, identity.userId, businessId, definition, true);
    await requireFeeFormula(prisma, businessId, definition);
    const { warehouseId, trigger } = definition;
    const { timeZone } = await prisma.business.findUniqueOrThrow({ where: { id: businessId }, select: { timeZone: true } });
    const now = new Date();
    const nextRunAt = definition.schedule ? nextOccurrence(now, definition.schedule, timeZone) : null;
    const date = localDate(now, timeZone);
    const base = { source: "Business data", timeZone, nextRunAt, date, actions: definition.actions.map(({ kind }) => kind) };
    if (trigger === "invoice.overdue") {
      const targets = await matchingTargets(prisma, businessId, definition, {
        type: trigger, warehouseId, entityId: "", orderId: "", payload: { localDate: date, timeZone },
      });
      return { ...base, count: targets.length, targets: targets.slice(0, 20) };
    }
    if (eventId) {
      const event = await prisma.integrationEvent.findFirst({ where: { id: eventId, businessId, warehouseId, type: trigger } });
      if (!event) throw new AutomationError("SCOPE_DENIED");
      const targets = await matchingTargets(prisma, businessId, definition, event);
      return { ...base, source: "Recorded event", count: targets.length, targets };
    }
    if (trigger !== "inventory.decreased") throw new AutomationError("INVALID_RULE", "Select a recorded event from the chosen warehouse");
    const product = await prisma.product.findFirst({
      where: { businessId, id: definition.productId, isActive: true, trackInventory: true }, orderBy: { sku: "asc" }, select: { id: true },
    });
    if (!product) return { ...base, source: "Sample low-stock event", count: 0, targets: [] };
    const available = definition.availableAtMost!;
    const targets = await matchingTargets(prisma, businessId, definition, {
      type: trigger, warehouseId, entityId: product.id, orderId: product.id, payload: { previous: available + 1, available },
    }, { sample: true });
    return { ...base, source: "Sample low-stock event", count: targets.length, targets };
  });
}

export async function getAutomationHistoryAction(input: z.input<typeof historySchema>) {
  return reply(async () => {
    const { businessId, ruleId, before } = historySchema.parse(input);
    const identity = await session(businessId);
    await automationAdmin(prisma, identity.userId, businessId);
    await currentVersion(prisma, businessId, ruleId);
    const versions = await prisma.automationVersion.findMany({ where: { businessId, ruleId }, orderBy: { version: "desc" },
      select: { id: true, version: true, definition: true, createdAt: true } });
    const index = new Map(versions.map(({ id, version }) => [id, version]));
    const where = { businessId, queueId: { in: [...index.keys()] }, kind: { in: automationJobKinds } };
    if (before && !await prisma.integrationJob.findFirst({ where: { ...where, id: before }, select: { id: true } })) {
      throw new AutomationError("SCOPE_DENIED");
    }
    const jobs = await prisma.integrationJob.findMany({
      where, take: 31, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      select: { id: true, queueId: true, kind: true, cycle: true, status: true, resultCode: true, nextRunAt: true,
        event: { select: { id: true, type: true, entityId: true, occurredAt: true, payload: true } },
        attempts: { orderBy: { startedAt: "desc" }, take: 20,
          select: { id: true, status: true, code: true, startedAt: true, cycle: true, httpStatus: true } },
      },
    });
    return { versions: versions.map(({ id, version, definition, createdAt }) => ({ id, version, definition: ruleDefinition.parse(definition), createdAt })),
      jobs: jobs.slice(0, 30).map((job) => ({ ...job, version: index.get(job.queueId)! })),
      next: jobs.length > 30 ? jobs[29].id : null };
  });
}

export async function retryAutomationJobAction(input: z.input<typeof ruleScope> & { jobId: string }) {
  return reply(async () => {
    const { businessId, ruleId, expectedVersion, jobId } = ruleScope.extend({ jobId: uuid }).parse(input);
    const identity = await session(businessId);
    return prisma.$transaction(async (tx) => {
      await lockIntegrationQueue(tx, businessId, "automation-control");
      await automationAdmin(tx, identity.userId, businessId);
      const { rule, version } = await currentVersion(tx, businessId, ruleId);
      await lockIntegrationQueue(tx, businessId, version.id);
      if (rule.state !== "ENABLED" || expectedVersion !== version.version) throw new AutomationError("RULE_INACTIVE");
      const job = await tx.integrationJob.findFirst({ where: { id: jobId, businessId, queueId: version.id, kind: { in: automationJobKinds } } });
      if (!job) throw new AutomationError("SCOPE_DENIED");
      if (job.status !== "FAILED") return { status: job.status };
      if (job.cycle >= 4 || ["RULE_INACTIVE", "INVALID_RULE", "LOOP_BLOCKED", "TOO_MANY_INVOICES"].includes(job.resultCode ?? "")) {
        throw new AutomationError("INVALID_RULE", "This execution cannot be retried. Review the failure and rule settings.");
      }
      await allowedActions(tx, version.operatorAuthId, businessId, ruleDefinition.parse(version.definition), true);
      await tx.integrationJob.update({ where: { id: jobId }, data: {
        status: "READY", cycle: { increment: 1 }, attemptsUsed: 0, nextRunAt: new Date(), resultCode: null,
        leaseToken: null, leaseUntil: null,
      } });
      return { status: "READY" as const };
    }, { timeout: 18_000 });
  });
}
