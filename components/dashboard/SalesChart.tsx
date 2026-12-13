"use client";
import {
  Line,
  LineChart,
  XAxis,
  YAxis,
  CartesianGrid,
  Legend,
} from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { DashboardSales } from "@/lib/dashboard-data";

export default function SalesChart({ data, currency }: { data: DashboardSales["chart"]; currency: string }) {
  return (
    <Card className="xl:col-span-2">
      <CardHeader className="flex flex-row items-center">
        <div className="grid gap-2">
          <CardTitle>Sales Overview</CardTitle>
          <CardDescription>Recorded sales by day for the last 30 UTC days · {currency}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <ChartContainer
          config={{
            sales: {
              label: "Sales",
              color: "var(--chart-1)",
            },
          }}
          className="h-[300px] w-full"
        >
            <LineChart
              data={data}
              margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
            >
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="date" tickFormatter={(value) => value.slice(5)} />
              <YAxis />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Legend />
              <Line
                type="monotone"
                dataKey="sales"
                stroke="var(--color-sales)"
                name="Sales"
              />
            </LineChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}
