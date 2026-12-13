import { getAuthorizedExternalTab } from "@/lib/external-tabs/access";
import { frameExternalTab, missingExternalTab } from "@/lib/external-tabs/responses";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const tab = await getAuthorizedExternalTab((await params).id);
  return tab?.mode === "EMBED" ? frameExternalTab(tab.destination, tab.label) : missingExternalTab();
}
