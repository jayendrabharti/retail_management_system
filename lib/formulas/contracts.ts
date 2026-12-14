import { z } from "zod";

export const purposes = ["DISCOUNT", "OVERDUE_FEE"] as const;
export type FormulaPurpose = typeof purposes[number];
export const formulaLabels = { DISCOUNT: "Customer discount", OVERDUE_FEE: "Monthly overdue fee" } as const;
export const formulaExamples = {
  DISCOUNT: '["if", "eligible", ["*", "subtotal", "0.10"], "0"]',
  OVERDUE_FEE: '["if", ["and", "overdue", ["not", "alreadyCharged"]], ["min", ["*", "balance", "0.02"], "25.00"], "0"]',
} as const;
export const entityId = z.string().trim().min(1).max(160);
export const moneyInput = z.string().regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter a nonnegative amount with up to two decimal places");
export const definitionSchema = z.object({
  name: z.string().trim().min(1, "Enter a formula name").max(80),
  expression: z.string().trim().min(1, "Enter a formula").max(4096),
  customerId: entityId.optional(),
  feeLimit: moneyInput.optional(),
}).strict();
export type FormulaDefinition = z.infer<typeof definitionSchema>;

export const discountTest = z.object({
  subtotal: moneyInput, quantity: z.number().int().min(1).max(1_000_000), eligible: z.boolean(),
}).strict();
export const feeTest = z.object({
  balance: moneyInput, daysOverdue: z.number().int().min(0).max(1_000_000), alreadyCharged: z.boolean(),
}).strict();
export type FormulaTest = z.infer<typeof discountTest> | z.infer<typeof feeTest>;

export const feeMessages = {
  FEE_READY: "A fee is ready for review",
  FEE_POSTED: "Overdue fee posted",
  FEE_ALREADY_CHARGED: "A fee has already been posted for this invoice and period",
  FEE_INACTIVE: "There is no active overdue fee formula for this warehouse and customer",
  FEE_INELIGIBLE: "Only active sales from Billing → New sale qualify for overdue fees",
  FEE_NOT_DUE: "A past invoice due date is required",
  FEE_PAID: "The invoice principal is paid",
  FEE_ZERO: "The formula returned zero",
  FEE_PERIOD_CHANGED: "The scheduled occurrence is from a closed fee period",
  FEE_FORMULA_ERROR: "The fee formula could not calculate a valid amount. Open Settings → Finance formulas to test it",
} as const;
export type FeeCode = keyof typeof feeMessages;
