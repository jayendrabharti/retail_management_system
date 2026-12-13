import { z } from "zod";
import { webhookEvents } from "@/lib/webhooks/contracts";
import { feeMessages } from "@/lib/formulas/contracts";

export const automationTriggers = {
  "inventory.decreased": "Stock crosses a low threshold",
  ...webhookEvents,
  "invoice.overdue": "Overdue invoices on a schedule",
} as const;

export const triggerNames = ["inventory.decreased", "order.confirmed", "package.packed",
  "package.shipped", "package.delivered", "invoice.overdue"] as const;
export const actionNames = {
  notify: "In-app notification",
  email: "Email the verified test recipient",
  webhook: "Invoke a webhook subscription",
  review: "Flag invoice for collection review",
  lateFee: "Post configured monthly overdue fee",
} as const;

export const reference = z.string().trim().min(1).max(160);
export const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,8}(\.\d{1,2})?$/, "Enter a balance with at most two decimal places");
export const scheduleSchema = z.object({
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "Enter a time as HH:MM"),
  weekdays: z.boolean(),
}).strict();
export type Schedule = z.infer<typeof scheduleSchema>;

const actionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("notify") }).strict(),
  z.object({ kind: z.literal("email"), recipient: z.string().regex(/^[a-z0-9][a-z0-9._+-]{0,62}@seed\.test$/) }).strict(),
  z.object({ kind: z.literal("webhook"), subscriptionId: uuid }).strict(),
  z.object({ kind: z.literal("review") }).strict(),
  z.object({ kind: z.literal("lateFee") }).strict(),
]);
export const ruleDefinition = z.object({
  name: z.string().trim().min(1, "Enter a rule name").max(80),
  warehouseId: reference,
  trigger: z.enum(triggerNames),
  productId: reference.optional(),
  customerId: reference.optional(),
  orderId: reference.optional(),
  availableAtMost: z.number().int().min(0, "The minimum available stock threshold is 0.").max(1_000_000).optional(),
  daysOverdue: z.number().int().min(1).max(365).optional(),
  minimumBalance: money.optional(),
  schedule: scheduleSchema.optional(),
  delayMinutes: z.number().int().min(0).max(1440),
  actions: z.array(actionSchema).min(1, "Choose at least one action").max(5),
}).strict().superRefine((data, ctx) => {
  const invalid = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  const stock = data.trigger === "inventory.decreased";
  const invoice = data.trigger === "invoice.overdue";
  if (stock !== (data.availableAtMost !== undefined) || (!stock && data.productId)) {
    invalid("Enter a stock threshold and optional product only for a stock rule");
  }
  if (invoice !== Boolean(data.schedule) || invoice !== (data.daysOverdue !== undefined) ||
    (!invoice && (data.minimumBalance || data.actions.some(({ kind }) => kind === "review" || kind === "lateFee")))) {
    invalid("Invoice conditions, schedules, fees and collection review require the overdue invoice trigger");
  }
  if ((stock && data.customerId) || ((stock || invoice) && data.orderId)) invalid("This trigger cannot use the selected filter");
  if (new Set(data.actions.map(({ kind }) => kind)).size !== data.actions.length) invalid("Choose each action once");
});
export type RuleDefinition = z.infer<typeof ruleDefinition>;
export type RuleAction = RuleDefinition["actions"][number];
export const scanLimit = 100;

export const automationCodes: Record<string, string> = {
  ...feeMessages,
  QUEUED_ACTIONS: "Matched and queued actions", NO_MATCH: "Conditions did not match",
  RULE_INACTIVE: "Cancelled because the rule was disabled or replaced", SCOPE_DENIED: "Warehouse, customer or administrator access is unavailable",
  TARGET_CHANGED: "The target no longer qualifies", INVALID_RULE: "The saved rule or trigger is invalid",
  TOO_MANY_INVOICES: "More than 100 invoices match. Narrow the customer, days overdue or balance filter.",
  NOTIFIED: "In-app notification created", REVIEW_FLAGGED: "Collection review requested", MAIL_SENT: "Accepted by local SMTP",
  MAIL_RETRY: "Local email delivery will be retried", MAIL_DISABLED: "Local email is disabled", MAIL_UNVERIFIED: "The configured test recipient is no longer verified",
  WEBHOOK_UNAVAILABLE: "The selected sandbox subscription is paused, unavailable or outside the rule scope",
  WORK_RETRY: "The worker rolled back this attempt", LOOP_BLOCKED: "Automation output cannot trigger another rule",
};
