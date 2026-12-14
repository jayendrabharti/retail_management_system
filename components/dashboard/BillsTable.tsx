import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { DashboardSales } from "@/lib/dashboard-data";

export default function BillsTable({ sales, currency }: { sales: DashboardSales["recent"]; currency: string }) {
  return <Card>
    <CardHeader>
      <CardTitle>Recent Sales</CardTitle>
      <CardDescription>Latest sales in your accessible warehouses.</CardDescription>
    </CardHeader>
    <CardContent>
      {!sales.length ? <p className="text-sm text-muted-foreground">No sales recorded yet.</p> : <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Sale</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Total</TableHead>
            <TableHead>Order</TableHead>
            <TableHead>Payment</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sales.map((sale) => <TableRow key={sale.id}>
            <TableCell className="font-medium">#{sale.number}</TableCell>
            <TableCell>{sale.customer}</TableCell>
            <TableCell className="tabular-nums">{currency} {sale.total}</TableCell>
            <TableCell>{sale.orderStatus.toLowerCase()}</TableCell>
            <TableCell>{sale.paymentStatus}</TableCell>
          </TableRow>)}
        </TableBody>
      </Table>}
    </CardContent>
  </Card>;
}
