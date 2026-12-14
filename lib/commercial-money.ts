import { PaymentMethod, type AccountType, type Prisma, type TransactionType } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { sourceAmountsSchema } from "@/lib/channels/contracts";

type Tx = Prisma.TransactionClient;
type Price = {
  unitPrice: Decimal; taxRate: Decimal; discount: Decimal; sourceAmounts?: unknown;
  quantity?: number | Decimal; formulaDiscountAmount?: Decimal | null;
};
export const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export function legacyPaymentAmount(amount: number, method: PaymentMethod) {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Payment amount must be greater than 0");
  if (amount > 999999999) throw new Error("Payment amount is too large");
  if (!Object.values(PaymentMethod).includes(method)) throw new Error("Invalid payment method");
  const payment = new Decimal(amount);
  if (payment.decimalPlaces() > 2) throw new Error("Payment amount must have at most two decimal places");
  return payment;
}

export function manualLedgerAmount(amount: number) {
  if (!Number.isFinite(amount) || amount <= 0 || amount > 999999999) {
    throw new Error("Transaction amount must be greater than 0 and at most 999999999");
  }
  const value = new Decimal(amount);
  if (value.decimalPlaces() > 2) throw new Error("Transaction amount must have at most two decimal places");
  return value;
}

export async function requireLedgerSources(
  tx: Tx, businessId: string, source: { saleId?: string; purchaseId?: string; partyId?: string; expenseId?: string },
) {
  const { saleId, purchaseId, partyId, expenseId } = source;
  if (saleId && !await tx.sale.findUnique({
    where: { id: saleId, businessId, warehouseId: null }, select: { id: true },
  })) throw new Error("Referenced sale not found");
  if (purchaseId && !await tx.purchase.findUnique({
    where: { id: purchaseId, businessId, warehouseId: null }, select: { id: true },
  })) throw new Error("Referenced purchase not found");
  if (partyId && !await tx.party.findUnique({
    where: { id: partyId, businessId, isActive: true }, select: { id: true },
  })) throw new Error("Referenced party not found");
  if (expenseId && !await tx.expense.findUnique({
    where: { id: expenseId, businessId }, select: { id: true },
  })) throw new Error("Referenced expense not found");
}

export function legacyPaymentBalances(
  document: { totalAmount: Decimal; paidAmount: Decimal; balanceAmount: Decimal }, payment: Decimal,
) {
  const previousPaid = cents(document.paidAmount);
  const previousBalance = cents(document.balanceAmount);
  if (!previousPaid.plus(previousBalance).eq(cents(document.totalAmount))) {
    throw new Error("Reconcile the document total and outstanding balance before recording a payment");
  }
  if (payment.gt(previousBalance)) throw new Error("Payment amount cannot exceed the outstanding balance");
  return { paidAmount: previousPaid.plus(payment), balanceAmount: previousBalance.minus(payment) };
}

export function pricedQuantity(price: Price, quantity: number) {
  if (price.sourceAmounts && quantity > 0) {
    const exact = sourceAmountsSchema.parse(price.sourceAmounts);
    if (exact.quantity !== quantity) throw new Error("This provider line needs exact updated prices before changing its billed quantity");
    const subtotal = new Decimal(exact.subtotal), discountAmount = new Decimal(exact.discount), taxAmount = new Decimal(exact.tax);
    return { subtotal, discountAmount, taxAmount, totalAmount: subtotal.minus(discountAmount).plus(taxAmount) };
  }
  const subtotal = cents(price.unitPrice.mul(quantity));
  const discountAmount = price.formulaDiscountAmount != null && typeof price.quantity === "number" && price.quantity > 0
    ? Decimal.min(subtotal, cents(price.formulaDiscountAmount.mul(quantity).div(price.quantity)))
    : cents(subtotal.mul(price.discount).div(100));
  const net = subtotal.minus(discountAmount);
  const taxAmount = cents(net.mul(price.taxRate).div(100));
  return { subtotal, discountAmount, taxAmount, totalAmount: net.plus(taxAmount) };
}

// Follow the app's debit-increases / credit-decreases account convention.
const accounts = {
  receivable: ["ACCOUNTS_RECEIVABLE", "Accounts Receivable"],
  payable: ["ACCOUNTS_PAYABLE", "Accounts Payable"],
  revenue: ["REVENUE", "Sales Revenue"],
  lateFeeRevenue: ["REVENUE", "Overdue Fee Revenue"],
  cost: ["EXPENSE", "Cost of Goods Sold"],
  cash: ["CASH", "Cash"],
  stripeClearing: ["ASSET", "Stripe Clearing"],
} satisfies Record<string, [AccountType, string]>;
type AccountKey = keyof typeof accounts;

async function accountFor(tx: Tx, businessId: string, key: AccountKey) {
  const [accountType, name] = accounts[key];
  const where = { businessId, accountType, name };
  const existing = await tx.account.findFirst({ where, orderBy: { id: "asc" } });
  if (existing && !existing.isActive) throw new Error(`Activate the ${name} account before posting`);
  return existing ?? tx.account.create({ data: where });
}

export async function postCommercialLedger(
  tx: Tx,
  document: { businessId: string; saleId?: string; purchaseId?: string; partyId?: string | null },
  amount: Decimal, debit: AccountKey, credit: AccountKey, type: TransactionType,
  reference: string, description: string, notes?: string | null,
) {
  if (amount.isZero()) return;
  const reversal = amount.isNegative();
  const debitAccount = await accountFor(tx, document.businessId, reversal ? credit : debit);
  const creditAccount = await accountFor(tx, document.businessId, reversal ? debit : credit);
  const posted = amount.abs();
  await tx.transaction.create({
    data: { ...document, amount: posted, debitAccountId: debitAccount.id, creditAccountId: creditAccount.id,
      type: reversal ? "ADJUSTMENT" : type, reference, description, notes },
  });
  await tx.account.update({ where: { id: debitAccount.id }, data: { balance: { increment: posted } } });
  await tx.account.update({ where: { id: creditAccount.id }, data: { balance: { decrement: posted } } });
}

export async function reconcileCommercialSale(tx: Tx, saleId: string, reference: string) {
  const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: {
    items: { include: { fulfillmentLine: { select: { cancelled: true } } } },
    channelOrder: { select: { id: true } },
  } });
  let subtotal = new Decimal(0), discountAmount = new Decimal(0), taxAmount = new Decimal(0);
  let activeUnits = 0;
  for (const item of sale.items) {
    const quantity = item.quantity - (item.fulfillmentLine?.cancelled ?? item.cancelledQuantity);
    const price = pricedQuantity(item, quantity);
    activeUnits += quantity;
    subtotal = subtotal.plus(price.subtotal);
    discountAmount = discountAmount.plus(price.discountAmount);
    taxAmount = taxAmount.plus(price.taxAmount);
    await tx.saleItem.update({ where: { id: item.id }, data: { totalPrice: price.subtotal, taxAmount: price.taxAmount } });
  }
  const channelShipping = sale.channelOrder && activeUnits > 0 ? cents(sale.shippingAmount) : new Decimal(0);
  const totalAmount = subtotal.minus(discountAmount).plus(taxAmount).plus(channelShipping);
  if (totalAmount.lt(sale.paidAmount)) throw new Error("Cancel fewer units or arrange a customer refund first");
  await tx.sale.update({ where: { id: sale.id }, data: {
    subtotal, discountAmount, taxAmount, totalAmount, balanceAmount: totalAmount.minus(sale.paidAmount),
    ...(sale.channelOrder ? { shippingAmount: channelShipping } : {}),
    ...(activeUnits === 0 ? { status: "CANCELLED" } : {}),
  } });
  await postCommercialLedger(tx, { businessId: sale.businessId, saleId, partyId: sale.partyId },
    totalAmount.minus(sale.totalAmount), "receivable", "revenue", "SALE", reference,
    sale.channelOrder ? "Channel sale receivable" : "Mixed sale receivable");
}

export async function reconcileSupplierPayable(tx: Tx, purchaseId: string, reference: string) {
  const purchase = await tx.purchase.findUniqueOrThrow({ where: { id: purchaseId }, include: {
    dropshipLines: { include: { purchaseItem: true } },
  } });
  let subtotal = new Decimal(0), discountAmount = new Decimal(0), taxAmount = new Decimal(0);
  for (const line of purchase.dropshipLines) {
    const price = pricedQuantity(line.purchaseItem, line.dispatched);
    subtotal = subtotal.plus(price.subtotal);
    discountAmount = discountAmount.plus(price.discountAmount);
    taxAmount = taxAmount.plus(price.taxAmount);
  }
  const totalAmount = subtotal.minus(discountAmount).plus(taxAmount);
  if (totalAmount.lt(purchase.paidAmount)) throw new Error("Correct fewer units or arrange a supplier credit first");
  const cancelled = purchase.dropshipLines.every((line) => line.released === line.ordered);
  await tx.purchase.update({ where: { id: purchaseId }, data: {
    subtotal, discountAmount, taxAmount, totalAmount, balanceAmount: totalAmount.minus(purchase.paidAmount),
    ...(cancelled ? { status: "CANCELLED" } : {}),
  } });
  await postCommercialLedger(tx, { businessId: purchase.businessId, purchaseId, partyId: purchase.partyId },
    totalAmount.minus(purchase.totalAmount), "cost", "payable", "PURCHASE", reference, "Supplier dropship cost");
}
