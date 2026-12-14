export const connectionStatuses = {
  ACTIVE: "Active", PAUSED: "Paused", AUTH_REQUIRED: "Reconnect required", DISCONNECTED: "Disconnected",
} as const;

export const connectionHealthLabels = { UNCHECKED: "Awaiting check", HEALTHY: "Healthy", FAILED: "Check failed" } as const;

export type ConnectionSummary = {
  id: string;
  provider: string;
  externalAccountId: string;
  accountLabel: string;
  authMethod: "API_KEY" | "DELEGATED";
  scopes: string[];
  status: keyof typeof connectionStatuses;
  expiresAt: string | null;
  health: keyof typeof connectionHealthLabels;
  lastCheckedAt: string | null;
  lastError: string | null;
  hasCredential: boolean;
};

export const localTestProviderId = "local-test";
export const localTestProviderName = "Local test adapter";
