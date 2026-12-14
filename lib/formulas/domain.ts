import "server-only";

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { cents, postCommercialLedger } from "@/lib/commercial-money";
import { definitionSchema, type FeeCode, type FormulaPurpose } from "@/lib/formulas/contracts";
import { calculateFormula, FormulaError } from "@/lib/formulas/engine";
import { localDate } from "@/lib/automation/schedule";

type Tx = Prisma.TransactionClient;
type FormulaScope = { businessId: string; warehouseId: string; actorId: string };
const day = 86_400_000;

export function formulaForWarehouse(tx: Tx, businessId: string, warehouseId: string, purpose: FormulaPurpose) {
  return tx.financeFormula.findUnique({ where: { businessId_warehouseId_purpose: { businessId, warehouseId, purpose } } });
}

export async function activeFinanceFormula(tx: Tx, businessId: string, warehouseId: string, purpose: FormulaPurpose) {
  const formula = await formulaForWarehouse(tx, businessId, warehouseId, purpose);
  if (!formula?.activeVersion) return null;
  const row = await tx.financeFormulaVersion.findUniqueOrThrow({
    where: { formulaId_version: { formulaId: formula.id, version: formula.activeVersion } },
  });
  return { versionId: row.id, version: row.version, definition: definitionSchema.parse(row.definition) };
}

export function discountForLine(
  policy: Awaited<ReturnType<typeof activeFinanceFormula>>, customerId: string,
  line: { quantity: number; unitPrice: Decimal | string; discount: Decimal | string; suppliedDiscount?: string },
) {
  if (!policy || (policy.definition.customerId && policy.definition.customerId !== customerId) ||
    line.suppliedDiscount !== undefined || !new Decimal(line.discount).isZero()) return null;
  return {
    versionId: policy.versionId,
    ...calculateFormula("DISCOUNT", policy.definition, {
      subtotal: cents(new Decimal(line.unitPrice).mul(line.quantity)).toFixed(2), quantity: line.quantity, eligible: true,
    }),
  };
}

export async function scopedFormulaSale(tx: Tx, scope: FormulaScope, saleId: string) {
  const sale = await tx.sale.findFirst({
    where: { id: saleId, businessId: scope.businessId, warehouseId: scope.warehouseId },
    select: { id: true, saleNumber: true, invoiceNumber: true, status: true, dueDate: true, balanceAmount: true, partyId: true,
      party: { select: { businessId: true, type: true } } },
  });
  if (!sale || (sale.party && (sale.party.businessId !== scope.businessId || sale.party.type === "SUPPLIER"))) {
    throw new FormulaError("The sale is unavailable in this warehouse");
  }
  return sale;
}

export async function readFeeQuote(
  tx: Tx, scope: FormulaScope, saleId: string, at = new Date(), occurrenceDate?: string,
) {
  const sale = await scopedFormulaSale(tx, scope, saleId);
  const { timeZone, currency } = await tx.business.findUniqueOrThrow({
    where: { id: scope.businessId }, select: { timeZone: true, currency: true },
  });
  const date = localDate(at, timeZone);
  const period = date.slice(0, 7);
  const skip = (code: FeeCode, savedId?: string) => ({
    code, period, currency, savedId, quote: null,
  });
  if (occurrenceDate && occurrenceDate.slice(0, 7) !== period) return skip("FEE_PERIOD_CHANGED");
  if (!sale.invoiceNumber?.startsWith("MX-") || !["CONFIRMED", "SHIPPED", "DELIVERED", "COMPLETED"].includes(sale.status)) {
    return skip("FEE_INELIGIBLE");
  }
  const existing = await tx.financeFormulaApplication.findUnique({
    where: { saleId_period: { saleId, period } }, select: { id: true },
  });
  if (existing) return skip("FEE_ALREADY_CHARGED", existing.id);
  const policy = await activeFinanceFormula(tx, scope.businessId, scope.warehouseId, "OVERDUE_FEE");
  if (!policy || (policy.definition.customerId && policy.definition.customerId !== sale.partyId)) return skip("FEE_INACTIVE");
  const dueOn = sale.dueDate?.toISOString().slice(0, 10);
  if (!dueOn || dueOn >= date) return skip("FEE_NOT_DUE");
  if (sale.balanceAmount.lte(0)) return skip("FEE_PAID");
  const daysOverdue = (Date.parse(date) - Date.parse(dueOn)) / day;
  const result = calculateFormula("OVERDUE_FEE", policy.definition, {
    balance: cents(sale.balanceAmount).toFixed(2), daysOverdue, alreadyCharged: false,
  });
  if (!("balance" in result.inputs)) throw new FormulaError("The fee inputs are invalid");
  if (new Decimal(result.amount).isZero()) return skip("FEE_ZERO");
  const inputs = { ...result.inputs, localDate: date, timeZone, period, dueOn, currency };
  const token = createHash("sha256").update(JSON.stringify([scope.businessId, saleId, policy.versionId, inputs, result.amount])).digest("hex");
  return {
    code: "FEE_READY" as const, period, currency, savedId: undefined,
    quote: { token, inputs, amount: result.amount, versionId: policy.versionId, version: policy.version, name: policy.definition.name },
  };
}

// Call within the business stock lock used by commercial payments and formula publication.
export async function postFormulaFee(tx: Tx, scope: FormulaScope, saleId: string, approval:
  { source: "BILLING"; token: string; period: string } | { source: "AUTOMATION"; occurrenceDate: string }) {
  const review = await readFeeQuote(tx, scope, saleId, new Date(),
    approval.source === "AUTOMATION" ? approval.occurrenceDate : undefined);
  if (approval.source === "BILLING" &&
      (approval.period !== review.period || (review.quote && approval.token !== review.quote.token))) {
    throw new FormulaError("The balance or formula changed. Preview the fee again before posting");
  }
  if (!review.quote) return { code: review.code, id: review.savedId ?? null };
  const { quote } = review;
  const sale = await scopedFormulaSale(tx, scope, saleId);
  const entry = await tx.financeFormulaApplication.create({ data: {
    businessId: scope.businessId, saleId, purpose: "OVERDUE_FEE", period: review.period, formulaVersionId: quote.versionId,
    amount: quote.amount, inputs: quote.inputs, source: approval.source, actorId: scope.actorId, createdAt: new Date(),
  } });
  await postCommercialLedger(tx, { businessId: scope.businessId, saleId, partyId: sale.partyId }, entry.amount,
    "receivable", "lateFeeRevenue", "ADJUSTMENT", "overdue-fee:" + entry.id, "Monthly overdue fee · " + review.period);
  return { code: "FEE_POSTED" as const, id: entry.id };
}
