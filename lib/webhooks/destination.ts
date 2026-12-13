import "server-only";

import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { isolatedFixturesEnabled } from "@/lib/fixture-environment";

export class DestinationError extends Error {}
class DestinationLookupError extends Error {}
const localPaths = new Set(["/webhook", "/retry", "/fail", "/redirect"]);
const localOrigin = "http://127.0.0.1:55440";
const blockedV4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blockedV4.addSubnet(network, prefix, "ipv4");

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
for (const [network, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  blockedV6.addSubnet(network, prefix, "ipv6");
}

export function localReceiverEnabled() {
  return process.env.SEED_WEBHOOK_LOCAL_RECEIVER === "1" && isolatedFixturesEnabled();
}

export function parseWebhookDestination(input: string) {
  let url: URL;
  try { url = new URL(input); } catch { throw new DestinationError("Enter a valid webhook URL"); }
  if (url.username || url.password || input.includes("?") || input.includes("#")
      || /[\s\\]/.test(input) || !/^https?:\/\//.test(input)) {
    throw new DestinationError("URLs cannot contain credentials, a query, or a fragment");
  }
  if (localReceiverEnabled() && localPaths.has(url.pathname) && input === localOrigin + url.pathname) return { url, local: true };
  const host = url.hostname;
  if (url.protocol !== "https:" || url.port || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)
      || isIP(host) || /\.(?:localhost|local|internal|lan|home|test|onion|invalid|example)$/.test(host)) {
    throw new DestinationError("Use a public HTTPS hostname on port 443");
  }
  return { url, local: false };
}

type Address = { address: string; family: number };
export async function resolveWebhookDestination(
  input: string, resolve: (host: string) => Promise<Address[]> = (host) => lookup(host, { all: true, verbatim: true }),
) {
  const { url, local } = parseWebhookDestination(input);
  if (local) return { url, address: "127.0.0.1" };
  let addresses: Address[];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    addresses = await Promise.race([resolve(url.hostname), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error()), 2000);
    })]);
  } catch {
    throw new DestinationLookupError("The destination DNS lookup failed");
  } finally {
    clearTimeout(timer);
  }
  if (!addresses.length) throw new DestinationLookupError("The destination has no DNS address");
  const isPublic = ({ address, family }: Address) => family === 4
    ? isIP(address) === 4 && !blockedV4.check(address, "ipv4")
    : family === 6 && isIP(address) === 6 && globalV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6");
  if (!addresses.every(isPublic)) throw new DestinationError("The destination must resolve only to public addresses");
  return { url, address: addresses[0].address };
}

export async function postWebhook(destination: string, body: string, headers: Record<string, string>) {
  let target: Awaited<ReturnType<typeof resolveWebhookDestination>>;
  try { target = await resolveWebhookDestination(destination); }
  catch (error) {
    return error instanceof DestinationError
      ? { outcome: "fail", code: "INVALID_DESTINATION" } as const
      : { outcome: "retry", code: "NETWORK" } as const;
  }
  const { url, address } = target;
  const tls = url.protocol === "https:";
  const signal = AbortSignal.timeout(5000);
  const send = tls ? httpsRequest : httpRequest;
  return new Promise<{ outcome: "success" | "retry" | "fail"; code: string; httpStatus?: number }>((resolve) => {
    // The socket uses the vetted IP directly. HTTP Host and TLS verification retain the original hostname.
    const request = send({
      hostname: address, port: url.port || 443, path: url.pathname, method: "POST",
      ...(tls ? { servername: url.hostname, rejectUnauthorized: true } : {}),
      agent: false, signal, maxHeaderSize: 8192,
      headers: { ...headers, host: url.host, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }, (response) => {
      const httpStatus = response.statusCode ?? 0;
      response.destroy();
      if (httpStatus >= 200 && httpStatus < 300) resolve({ outcome: "success", code: "ACCEPTED", httpStatus });
      else if ([408, 425, 429].includes(httpStatus) || httpStatus >= 500) resolve({ outcome: "retry", code: "HTTP_RETRY", httpStatus });
      else resolve({ outcome: "fail", code: "HTTP_REJECTED", httpStatus });
    });
    request.on("error", () => resolve({ outcome: "retry", code: signal.aborted ? "TIMEOUT" : "NETWORK" }));
    request.end(body);
  });
}
