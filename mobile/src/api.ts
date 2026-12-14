export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export function nativeOrigin() {
  const value = process.env.EXPO_PUBLIC_SEED_API_URL?.trim() ?? "";
  const match = /^(https?):\/\/([a-zA-Z0-9.-]+)(?::\d{1,5})?\/?$/.exec(value);
  const local = match?.[2] === "127.0.0.1" || match?.[2] === "localhost" || match?.[2] === "10.0.2.2";
  if (!match || (match[1] !== "https" && !(__DEV__ && local))) {
    throw new ApiError(0, "CONFIG", "Set EXPO_PUBLIC_SEED_API_URL to a trusted HTTPS origin or a supported local development address.");
  }
  return value.replace(/\/$/, "");
}

export function queryString(fields: Record<string, string | number | undefined>) {
  return Object.entries(fields).flatMap(([key, value]) => value === undefined || value === ""
    ? [] : [encodeURIComponent(key) + "=" + encodeURIComponent(String(value))]).join("&");
}

export async function nativeRequest<T>(path: string, options: { token?: string; body?: unknown; controller?: AbortController } = {}): Promise<T> {
  const url = nativeOrigin() + "/api/native/v1" + path;
  const controller = options.controller ?? new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      method: options.body === undefined ? "GET" : "POST", signal: controller.signal,
      headers: { Accept: "application/json",
        ...(options.token ? { Authorization: "Bearer " + options.token } : {}),
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const value = await response.json();
    if (!response.ok) throw new ApiError(response.status, value.code ?? "REQUEST_FAILED", value.error ?? "The request could not be completed.");
    return value as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, "CONNECTION", "The connection did not confirm this request. Reconnect and try again.");
  } finally { clearTimeout(timer); }
}

export const message = (error: unknown) => error instanceof ApiError ? error.message : "The request could not be completed.";

