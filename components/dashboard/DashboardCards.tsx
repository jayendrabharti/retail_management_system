import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { DashboardSales } from "@/lib/dashboard-data";

export function DashboardCards({ summary, currency }: { summary: DashboardSales["summary"]; currency: string }) {
  const cards = [
    ["Sales booked", currency + " " + summary.sales],
    ["Payments recorded on those sales", currency + " " + summary.paid],
    ["Outstanding on those sales", currency + " " + summary.balance],
    ["Sales recorded", summary.count.toLocaleString("en-IN")],
  ];
  return <section aria-label="Sales totals for the last 30 UTC days" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
    {cards.map(([label, value]) => (
      <Card key={label}>
        <CardHeader>
          <CardDescription>{label}</CardDescription>
          <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
        </CardHeader>
      </Card>
    ))}
  </section>;
}
