import "server-only";

export const nativePushEvents = new Set(["package.shipped", "package.delivered"]);
export const pushSendKind = "NATIVE_PUSH_SEND";
export const pushReceiptKind = "NATIVE_PUSH_RECEIPT";

export function pushConfiguration() {
  const projectId = process.env.SEED_NATIVE_PUSH_PROJECT_ID;
  const accessToken = process.env.SEED_NATIVE_PUSH_ACCESS_TOKEN;
  if (process.env.SEED_NATIVE_ENABLED === "0" || !projectId || !accessToken ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) return null;
  return { projectId, accessToken };
}

