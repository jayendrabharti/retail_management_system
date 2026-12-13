import "server-only";

import { z } from "zod";

export const providerCredential = z.discriminatedUnion("method", [
  z.object({ method: z.literal("API_KEY"), apiKey: z.string().min(1).max(4096) }),
  z.object({ method: z.literal("DELEGATED"), accessToken: z.string().min(1).max(8192), refreshToken: z.string().min(1).max(8192).optional(),
    shopify: z.object({ shop: z.string().max(80), expiresAt: z.number().int().positive() }).optional() }),
]);
export type ProviderCredential = z.infer<typeof providerCredential>;

export type ProviderContext = { businessId: string; scopes: readonly string[] };
export type ProviderAccount = { id: string; label: string; scopes: readonly string[]; expiresAt: Date | null };

export interface ProviderAdapter {
  id: string;
  label: string;
  enabled(): boolean;
  allowsApiKey: boolean;
  /** Maps each approved use case to its minimum scope set. */
  scopesFor(capability: string): readonly string[] | undefined;
  inspect(credential: ProviderCredential, context: ProviderContext): Promise<ProviderAccount>;
  renew?(credential: ProviderCredential, context: ProviderContext): Promise<ProviderCredential>;
  authorization?: {
    callbackUrl(): string;
    start(input: { attemptId: string; state: string; codeChallenge: string; callbackUrl: string; scopes: readonly string[] }): string;
    finish(input: { response: FormData; codeVerifier: string; callbackUrl: string; accountHint: string; context: ProviderContext }): Promise<ProviderCredential>;
    refresh(credential: Extract<ProviderCredential, { method: "DELEGATED" }>, context: ProviderContext): Promise<ProviderCredential>;
  };
}
