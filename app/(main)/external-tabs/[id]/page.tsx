import { notFound } from "next/navigation";
import { getAuthorizedExternalTab } from "@/lib/external-tabs/access";
import ExternalTabView from "./tab-view";

export const dynamic = "force-dynamic";

export default async function ExternalTabPage({ params }: { params: Promise<{ id: string }> }) {
  const tab = await getAuthorizedExternalTab((await params).id);
  if (!tab) notFound();
  return <ExternalTabView id={tab.id} businessId={tab.businessId} label={tab.label} mode={tab.mode} />;
}
