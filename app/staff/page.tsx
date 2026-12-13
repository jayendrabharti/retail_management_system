import type { Metadata, Viewport } from "next";
import { Station } from "./station";

export const metadata: Metadata = {
  title: "Warehouse mobile | SEED",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { themeColor: "#0f172a", viewportFit: "cover" };

export default async function StaffWarehouse({ searchParams }: {
  searchParams: Promise<{ warehouse?: string; order?: string; package?: string }>;
}) {
  const requested = await searchParams;
  const id = (value: string | undefined) => typeof value === "string" && value.length <= 160 ? value : "";
  return <Station initialWarehouse={id(requested.warehouse)} initialOrder={id(requested.order)} initialPackage={id(requested.package)} />;
}

