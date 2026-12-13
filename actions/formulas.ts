"use server";

import type { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { z } from "zod";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { requireWarehouse, resolveWarehouseActor, type WarehouseActor } from "@/lib/warehouse-access";
import { recordWarehouseOperation, withWarehouseLock } from "@/lib/warehouse-workflow-write";
import { postCommercialLedger, pricedQuantity } from "@/lib/commercial-money";
import { definitionSchema, discountTest, entityId, feeTest, moneyInput, purposes } from "@/lib/formulas/contracts";
import { calculateFormula, compileFormula, FormulaError } from "@/lib/formulas/engine";
import { formulaForWarehouse, postFormulaFee, readFeeQuote, scopedFormulaSale } from "@/lib/formulas/domain";

type Tx = Prisma.TransactionClient;
const workspace = z.object({ businessId: entityId });
const scope = workspace.extend({ warehouseId: entityId, purpose: z.enum(purposes) });
const current = scope.extend({ expectedLatest: z.number().int().nonnegative() });
const draft = current.extend({ requestId: z.string().uuid(), definition: definitionSchema });
const change = current.extend({
  action: z.enum(["publish", "revert", "deactivate"]), targetVersion: z.number().int().positive().optional(),
  expectedActive: z.number().int().positive().nullable(),
});
const saleScope = workspace.extend({ warehouseId: entityId, saleId: entityId });
const confirm = saleScope.extend({ token: z.string().regex(/^[a-f0-9]{64}$/), period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
const payment = saleScope.extend({ feeId: z.string().uuid(), operationId: z.string().uuid(), amount: moneyInput });
const testSchema = scope.extend({ definition: definitionSchema, values: z.union([discountTest, feeTest]) });

function administrator(actor: WarehouseActor) {
  if (!actor.isAdmin) throw new FormulaError("Only a business administrator can manage finance formulas or overdue fees");
}

async function getSession(businessId: string) {
  const identity = await warehouseIdentity();
  if (!identity.userId || identity.businessId !== businessId) throw new FormulaError("Select an authorized business");
  return identity.userId;
}

async function validateCustomer(tx: Tx, businessId: string, definition: z.infer<typeof definitionSchema>) {
  if (definition.customerId && !await tx.party.findFirst({
    where: { id: definition.customerId, businessId, isActive: true, type: { in: ["CUSTOMER", "BOTH"] } }, select: { id: true },
  })) throw new FormulaError("Choose an active customer from this business");
}

async function reply<T>(work: () => Promise<T>) {
  try { return { data: await work(), error: null }; }
  catch (error) {
    if (error instanceof z.ZodError) return { data: null, error: error.issues[0].message };
    if (error instanceof Error && !("code" in error) && !error.name.startsWith("Prisma")) {
      return { data: null, error: error.message };
    }
    return { data: null, error: "The finance formula request could not be completed. Refresh and try again." };
  }
}

export async function getFormulaWorkspaceAction(input: z.input<typeof workspace>) {
  return reply(async () => {
    const { businessId } = workspace.parse(input);
    administrator(await resolveWarehouseActor(prisma, await getSession(businessId), businessId));
    const [warehouses, customers, business] = await Promise.all([
      prisma.warehouse.findMany({ where: { businessId }, orderBy: { name: "asc" }, select: { id: true, name: true, code: true } }),
      prisma.party.findMany({ where: { businessId, isActive: true, type: { in: ["CUSTOMER", "BOTH"] } },
        orderBy: { name: "asc" }, select: { id: true, name: true } }),
      prisma.business.findUniqueOrThrow({ where: { id: businessId }, select: { currency: true, timeZone: true } }),
    ]);
    return { warehouses, customers, ...business };
  });
}

export async function getFinanceFormulaAction(input: z.input<typeof scope>) {
  return reply(async () => {
    const { businessId, warehouseId, purpose } = scope.parse(input);
    const actor = await resolveWarehouseActor(prisma, await getSession(businessId), businessId);
    administrator(actor);
    await requireWarehouse(prisma, actor, warehouseId);
    const formula = await formulaForWarehouse(prisma, businessId, warehouseId, purpose);
    if (!formula) return { formula: null, versions: [], applications: [], changes: [] };
    const [versions, applications, changes] = await Promise.all([
      prisma.financeFormulaVersion.findMany({ where: { businessId, formulaId: formula.id }, orderBy: { version: "desc" } }),
      prisma.financeFormulaApplication.findMany({ where: { businessId, sale: { warehouseId }, version: { formulaId: formula.id } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30,
        select: { id: true, inputs: true, amount: true, paidAmount: true, createdAt: true, period: true, source: true,
          sale: { select: { saleNumber: true, invoiceNumber: true } }, version: { select: { version: true } } },
      }),
      prisma.auditLog.findMany({ where: { tableName: "finance_formulas", recordId: formula.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30,
        select: { id: true, action: true, createdAt: true, oldData: true, newData: true },
      }),
    ]);
    return { formula, versions: versions.map((row) => ({ ...row, definition: definitionSchema.parse(row.definition) })),
      applications: applications.map((row) => ({ ...row, amount: row.amount.toFixed(2), paidAmount: row.paidAmount.toFixed(2) })), changes };
  });
}

export async function testFinanceFormulaAction(input: z.input<typeof testSchema>) {
  return reply(async () => {
    const data = testSchema.parse(input);
    const actor = await resolveWarehouseActor(prisma, await getSession(data.businessId), data.businessId);
    administrator(actor);
    await requireWarehouse(prisma, actor, data.warehouseId);
    await validateCustomer(prisma, actor.businessId, data.definition);
    return calculateFormula(data.purpose, data.definition, data.values);
  });
}

export async function saveFinanceFormulaAction(input: z.input<typeof draft>) {
  return reply(async () => {
    const data = draft.parse(input);
    await getSession(data.businessId);
    return withWarehouseLock(data.warehouseId, "canView", async (tx, actor) => {
      administrator(actor);
      if (actor.businessId !== data.businessId) throw new FormulaError("Select an authorized business");
      compileFormula(data.purpose, data.definition);
      await validateCustomer(tx, actor.businessId, data.definition);
      const found = await formulaForWarehouse(tx, actor.businessId, data.warehouseId, data.purpose);
      const previous = await tx.financeFormulaVersion.findUnique({
        where: { id_businessId: { id: data.requestId, businessId: actor.businessId } },
      });
      if (previous) {
        if (previous.formulaId !== found?.id || previous.authorId !== actor.actorId ||
          JSON.stringify(definitionSchema.parse(previous.definition)) !== JSON.stringify(data.definition)) {
          throw new FormulaError("This request ID was already used for a different formula");
        }
        return { version: previous.version };
      }
      if (data.expectedLatest !== (found?.latestVersion ?? 0)) throw new FormulaError("The formula changed. Refresh before saving a new version");
      const version = data.expectedLatest + 1;
      const formula = found ? await tx.financeFormula.update({ where: { id: found.id }, data: { latestVersion: version } })
        : await tx.financeFormula.create({ data: { businessId: actor.businessId, warehouseId: data.warehouseId, purpose: data.purpose } });
      await tx.financeFormulaVersion.create({ data: {
        id: data.requestId, formulaId: formula.id, businessId: actor.businessId, version,
        definition: data.definition, authorId: actor.actorId, createdAt: new Date(),
      } });
      return { version };
    });
  });
}

export async function changeFinanceFormulaAction(input: z.input<typeof change>) {
  return reply(async () => {
    const data = change.parse(input);
    await getSession(data.businessId);
    return withWarehouseLock(data.warehouseId, "canView", async (tx, actor) => {
      administrator(actor);
      if (actor.businessId !== data.businessId) throw new FormulaError("Select an authorized business");
      const formula = await formulaForWarehouse(tx, actor.businessId, data.warehouseId, data.purpose);
      if (!formula) throw new FormulaError("Save a formula draft first");
      const next = data.action === "deactivate" ? null : data.targetVersion;
      if (next === undefined) throw new FormulaError("Choose a version");
      if (formula.activeVersion === next) return { activeVersion: next };
      if (formula.latestVersion !== data.expectedLatest || formula.activeVersion !== data.expectedActive) {
        throw new FormulaError("The active version changed. Refresh before applying another change");
      }
      if (next !== null) {
        const version = await tx.financeFormulaVersion.findUnique({
          where: { formulaId_version: { formulaId: formula.id, version: next } },
        });
        if (!version || (data.action === "publish" && next !== formula.latestVersion) ||
            (data.action === "revert" && !version.publishedAt)) {
          throw new FormulaError("Publish the latest draft or revert to a previously published version");
        }
        const definition = definitionSchema.parse(version.definition);
        compileFormula(data.purpose, definition);
        await validateCustomer(tx, actor.businessId, definition);
        if (!version.publishedAt) await tx.financeFormulaVersion.update({ where: { id: version.id }, data: { publishedAt: new Date() } });
      }
      await tx.financeFormula.update({ where: { id: formula.id }, data: { activeVersion: next } });
      await tx.auditLog.create({ data: {
        tableName: "finance_formulas", recordId: formula.id, action: data.action.toUpperCase(), userId: actor.actorId,
        oldData: { activeVersion: formula.activeVersion }, newData: { activeVersion: next }, createdAt: new Date(),
      } });
      return { activeVersion: next };
    });
  });
}

export async function getSaleFormulaHistoryAction(input: z.input<typeof saleScope>) {
  return reply(async () => {
    const { businessId, warehouseId, saleId } = saleScope.parse(input);
    const actor = await resolveWarehouseActor(prisma, await getSession(businessId), businessId);
    administrator(actor);
    await requireWarehouse(prisma, actor, warehouseId);
    await scopedFormulaSale(prisma, { ...actor, warehouseId }, saleId);
    const rows = await prisma.financeFormulaApplication.findMany({
      where: { businessId, saleId, sale: { warehouseId } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { version: { select: { version: true, definition: true } }, saleItem: { select: {
        formulaDiscountAmount: true, quantity: true, cancelledQuantity: true, unitPrice: true, taxRate: true, discount: true,
        fulfillmentLine: { select: { cancelled: true } },
      } } },
    });
    return rows.map(({ amount, paidAmount, version, saleItem, ...row }) => ({
      ...row, amount: amount.toFixed(2), paid: paidAmount.toFixed(2), balance: amount.minus(paidAmount).toFixed(2),
      version: version.version, name: definitionSchema.parse(version.definition).name,
      appliedDiscount: saleItem ? pricedQuantity(saleItem, saleItem.quantity - (saleItem.fulfillmentLine?.cancelled ?? saleItem.cancelledQuantity))
        .discountAmount.toFixed(2) : null,
    }));
  });
}

export async function previewFormulaFeeAction(input: z.input<typeof saleScope>) {
  return reply(async () => {
    const { businessId, warehouseId, saleId } = saleScope.parse(input);
    const actor = await resolveWarehouseActor(prisma, await getSession(businessId), businessId);
    administrator(actor);
    await requireWarehouse(prisma, actor, warehouseId);
    return readFeeQuote(prisma, { ...actor, warehouseId }, saleId);
  });
}

export async function postFormulaFeeAction(input: z.input<typeof confirm>) {
  return reply(async () => {
    const data = confirm.parse(input);
    await getSession(data.businessId);
    return withWarehouseLock(data.warehouseId, "canView", async (tx, actor) => {
      administrator(actor);
      if (actor.businessId !== data.businessId) throw new FormulaError("Select an authorized business");
      return postFormulaFee(tx, { ...actor, warehouseId: data.warehouseId }, data.saleId, {
        source: "BILLING", token: data.token, period: data.period,
      });
    });
  });
}

export async function payFormulaFeeAction(input: z.input<typeof payment>) {
  try {
    const data = payment.parse(input);
    await getSession(data.businessId);
    return await recordWarehouseOperation(data, "formula-fee-payment", "canView", async (tx, actor) => {
      if (actor.businessId !== data.businessId) throw new FormulaError("Select an authorized business");
      const sale = await scopedFormulaSale(tx, { ...actor, warehouseId: data.warehouseId }, data.saleId);
      const fee = await tx.financeFormulaApplication.findFirst({
        where: { id: data.feeId, businessId: actor.businessId, saleId: sale.id, purpose: "OVERDUE_FEE" },
      });
      if (!fee) throw new FormulaError("The overdue fee was not found in this warehouse");
      const amount = new Decimal(data.amount);
      if (amount.lte(0) || amount.gt(fee.amount.minus(fee.paidAmount))) {
        throw new FormulaError("Enter a positive cash receipt up to the outstanding fee");
      }
      await tx.financeFormulaApplication.update({ where: { id: fee.id }, data: { paidAmount: { increment: amount } } });
      await postCommercialLedger(tx, { businessId: actor.businessId, saleId: sale.id, partyId: sale.partyId }, amount,
        "cash", "receivable", "RECEIPT", data.operationId, "Overdue fee cash receipt · " + fee.period);
      return fee.id;
    }, administrator);
  } catch (error) {
    return { id: null, applied: false, error: error instanceof Error && !error.name.startsWith("Prisma")
      ? error.message : "The overdue fee receipt could not be recorded" };
  }
}
