export const webhookEvents = {
  "order.confirmed": "Order confirmed",
  "package.packed": "Package packed",
  "package.shipped": "Package shipped",
  "package.delivered": "Package fully delivered",
} as const;

export type WebhookEventType = keyof typeof webhookEvents;
export const webhookEventNames = Object.keys(webhookEvents) as WebhookEventType[];
export const webhookDelayLimit = 86400;

export const jobLabels: Record<string, string> = {
  READY: "Scheduled", RUNNING: "Running", SUCCEEDED: "Succeeded", FAILED: "Final failure",
  DEFERRED: "Held by pause", RETRY: "Retry scheduled", LEASE_EXPIRED: "Worker stopped before recording the result",
  ACCEPTED: "Accepted by receiver", INVALID_DESTINATION: "Unsafe destination", NETWORK: "Connection failed",
  TIMEOUT: "Request timed out", HTTP_RETRY: "Temporary receiver response", HTTP_REJECTED: "Receiver rejected the request",
  SCOPE_DENIED: "Warehouse or administrator access is unavailable", KEY_UNAVAILABLE: "Signing key unavailable",
  MAIL_SENT: "Email accepted by local SMTP", MAIL_RETRY: "Local email could not be sent", MAIL_DISABLED: "Failure emails are disabled",
  MAIL_UNVERIFIED: "Recipient is no longer verified or authorized",
};
