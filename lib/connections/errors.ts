import "server-only";

const diagnostics = {
  ACCESS_DENIED: "Business administrator access is required.",
  NOT_FOUND: "Connection not found or access denied.",
  INVALID_INPUT: "Check the connection details and try again.",
  NOT_CONFIGURED: "Connection credentials are unavailable. Check the server configuration.",
  INVALID_CREDENTIAL: "The provider rejected the credential. Reconnect with a valid credential.",
  EXPIRED: "The provider credential expired. Reconnect to continue.",
  SCOPE_MISMATCH: "The provider did not grant the required scopes.",
  ACCOUNT_MISMATCH: "Choose the same provider account to reconnect this connection.",
  ALREADY_CONNECTED: "This provider account already has a connection. Open it to rotate or reconnect.",
  INVALID_STATE: "The authorization request does not match this session. Start a new authorization.",
  EXPIRED_STATE: "The authorization request expired. Start a new authorization.",
  PAUSED: "This connection is paused. Resume it before starting work.",
  DISCONNECTED: "This connection is disconnected. Reconnect before starting work.",
  RECONNECT: "This connection requires new authorization.",
  STALE_WORK: "The connection changed after this work was queued. A new work request is required.",
  TEMPORARY: "The provider check could not finish. Try again.",
  RATE_LIMITED: "Shopify is rate limiting this request. Retry after the scheduled wait.",
  SHOPIFY_RESPONSE: "Shopify could not complete the request. Review the mapping and the provider record.",
  SHOPIFY_VERSION: "Shopify returned a different API version. Update the connector before continuing.",
  SHOPIFY_DEV_STORE: "Choose a Shopify partner development store to use this connection.",
} as const;

export type ConnectionErrorCode = keyof typeof diagnostics;

export class ConnectionError extends Error {
  constructor(readonly code: ConnectionErrorCode) { super(diagnostics[code]); }
}

export function safeConnectionError(error: unknown) {
  return error instanceof ConnectionError ? error : new ConnectionError("TEMPORARY");
}

export function diagnosticText(code: string | null) {
  return code && Object.hasOwn(diagnostics, code) ? diagnostics[code as ConnectionErrorCode] : null;
}
