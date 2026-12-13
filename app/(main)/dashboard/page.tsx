import { redirect } from "next/navigation";
import Link from "next/link";
import BillsTable from "@/components/dashboard/BillsTable";
import { DashboardCards } from "@/components/dashboard/DashboardCards";
import SalesChart from "@/components/dashboard/SalesChart";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { readDashboardSales } from "@/lib/dashboard-data";
import prisma from "@/prisma/client";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const identity = await warehouseIdentity();
  if (!identity.businessId) redirect("/dashboard/select-business");

  const data = await readDashboardSales(prisma, identity).catch((error: unknown) => {
    console.error("Dashboard sales could not be read", error instanceof Error ? error.name : "Unknown error");
    return null;
  });

  if (!data) return <div className="p-6">
    <h1 className="text-xl font-semibold">Dashboard unavailable</h1>
    <p className="mt-2">We could not load sales for this business.</p>
    <Link href="/businesses" className="mt-2 inline-block underline">Choose a business</Link>
  </div>;

  if (!data.warehouseCount) return <div className="p-6">
    <h1 className="text-xl font-semibold">Sales dashboard</h1>
    <p className="mt-2">You do not have access to any warehouses in this business.</p>
  </div>;

  return <div className="flex flex-col gap-4">
    <DashboardCards summary={data.summary} currency={data.currency} />
    <div className="grid max-w-full gap-4 lg:grid-cols-2 xl:grid-cols-3">
      <SalesChart data={data.chart} currency={data.currency} />
      <BillsTable sales={data.recent} currency={data.currency} />
    </div>
  </div>;
}
