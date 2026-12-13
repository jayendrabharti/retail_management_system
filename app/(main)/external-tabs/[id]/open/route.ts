import { getAuthorizedExternalTab } from "@/lib/external-tabs/access";
import { missingExternalTab, openExternalTab } from "@/lib/external-tabs/responses";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const tab = await getAuthorizedExternalTab((await params).id);
  return tab ? openExternalTab(tab.destination) : missingExternalTab();
}
