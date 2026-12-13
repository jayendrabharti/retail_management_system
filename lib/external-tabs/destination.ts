import "server-only";
import { isIP } from "node:net";
import { isolatedFixturesEnabled } from "@/lib/fixture-environment";

export const localTabOrigin = "https://127.0.0.1:55441";
const localPaths = new Set(["/embed", "/blocked", "/redirect"]);

export class ExternalTabError extends Error {}

function httpsUrl(value: string) {
  const authority = /^https:\/\/([a-z0-9.-]+(?::\d+)?)(?:\/|$)/i.exec(value);
  if (!authority || /[\s\\?#\u0000-\u001f\u007f]/.test(value) || /%(?![a-f0-9]{2})/i.test(value)) {
    throw new ExternalTabError("Enter an HTTPS URL without credentials, a query, or a fragment");
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new ExternalTabError("Enter a valid HTTPS destination"); }
  const suppliedHost = authority[1].split(":")[0].toLowerCase();
  if (suppliedHost !== url.hostname || url.username || url.password || url.hostname.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(url.hostname)) {
    throw new ExternalTabError("Enter a valid HTTPS hostname");
  }
  return url;
}

function isPublicOrigin(url: URL) {
  return !isIP(url.hostname) && !/\.(?:localhost|local|internal|lan|home|test|onion|invalid|example)$/.test(url.hostname);
}

function approvedOrigins(value?: string) {
  const origins = new Set<string>();
  for (const entry of value?.split(",") ?? []) {
    const origin = entry.trim();
    try {
      const url = httpsUrl(origin);
      if (isPublicOrigin(url) && (origin === url.origin || origin === url.origin + "/")) origins.add(url.origin);
    } catch (error) {
      if (!(error instanceof ExternalTabError)) throw error;
    }
  }
  return origins;
}

function fixtureEnabled() {
  return process.env.SEED_EXTERNAL_TAB_LOCAL_FIXTURE === "1" && isolatedFixturesEnabled();
}

export function externalTabPolicy() {
  const links = approvedOrigins(process.env.SEED_EXTERNAL_TAB_ORIGINS);
  const embeds = approvedOrigins(process.env.SEED_EXTERNAL_TAB_EMBED_ORIGINS);
  for (const origin of embeds) if (!links.has(origin)) embeds.delete(origin);
  const local = fixtureEnabled();
  if (local) {
    links.add(localTabOrigin);
    embeds.add(localTabOrigin);
  }
  return { links, embeds, local };
}

export function validateExternalDestination(value: string, mode: "LINK" | "EMBED", policy = externalTabPolicy()) {
  const url = httpsUrl(value.trim());
  if (!isPublicOrigin(url) && !(policy.local && url.origin === localTabOrigin && localPaths.has(url.pathname)
      && value.trim() === localTabOrigin + url.pathname)) {
    throw new ExternalTabError("Use an approved HTTPS destination");
  }
  if (!policy.links.has(url.origin)) throw new ExternalTabError("This origin is not approved for external tabs");
  if (mode === "EMBED" && !policy.embeds.has(url.origin)) throw new ExternalTabError("This origin is approved for links only");
  return url;
}
