import "server-only";

export function appOrigin() {
  const localOrigin = "http://127.0.0.1:3000";
  const configured = process.env.SEED_APP_ORIGIN ??
    (process.env.NEXT_PUBLIC_SUPABASE_URL === "http://127.0.0.1:55431" ? localOrigin : "");
  try {
    const url = new URL(configured);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
        (url.protocol !== "https:" && url.origin !== localOrigin)) throw new Error();
    return url.origin;
  } catch {
    throw new Error("Configure the application address to send confirmation links.");
  }
}
