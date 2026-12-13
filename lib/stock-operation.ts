import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { defaultWarehouseId, lockBusinessStock } from "@/lib/warehouse-access";

type StockOperation = {
  businessId: string;
  productId: string;
  actorId: string;
  operationId: string;
  quantityDelta: number;
  reference: string;
  warehouseId?: string;
};

export type StockLocation = { businessId: string; warehouseId: string; productId: string };

// Called under the business stock lock by an order allocation transaction.
export async function orderStockAt(tx: Prisma.TransactionClient, location: StockLocation) {
  const { businessId, warehouseId, productId } = location;
  const stock = await tx.inventory.findFirst({ where: { businessId, warehouseId, productId, product: { businessId } } });
  if (stock && (stock.availableQty !== stock.quantity - stock.reservedQty ||
      stock.availableQty < 0 || stock.reservedQty < stock.orderReservedQty)) {
    throw new Error("Reconcile the warehouse stock counts before allocating this product");
  }
  return stock;
}

export async function changeOrderReservation(tx: Prisma.TransactionClient, location: StockLocation, delta: number) {
  const stock = await orderStockAt(tx, location);
  if (!stock || delta > stock.availableQty || -delta > stock.orderReservedQty) {
    throw new Error("The order reservation exceeds warehouse stock");
  }
  await tx.inventory.update({
    where: { id: stock.id },
    data: {
      reservedQty: { increment: delta },
      orderReservedQty: { increment: delta },
      availableQty: { decrement: delta },
      lastUpdated: new Date(),
    },
  });
}

// Call with an authorized business and actor, inside the caller's transaction.
// Use a persistent operation key assigned to the business event and line.
export async function applyPhysicalStockOperation(
  tx: Prisma.TransactionClient,
  { businessId, productId, actorId, operationId, quantityDelta, reference,
    warehouseId = defaultWarehouseId(businessId) }: StockOperation,
) {
  if (!operationId.trim() || !reference.trim() || !Number.isInteger(quantityDelta)
      || quantityDelta === 0 || Math.abs(quantityDelta) > 2_147_483_647) {
    throw new Error("A stock operation needs a stable ID, reference and nonzero whole quantity");
  }

  const id = "stock_op_" + createHash("sha256")
    .update(JSON.stringify([businessId, operationId])).digest("hex");
  await lockBusinessStock(tx, businessId);
  // Serialize duplicate keys even when their payloads name different products.
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
  const type = quantityDelta > 0 ? "IN" : "OUT";
  const quantity = Math.abs(quantityDelta);
  const existing = await tx.stockMovement.findUnique({ where: { id } });
  if (existing) {
    if (existing.businessId !== businessId || existing.productId !== productId
        || existing.reference !== reference || existing.type !== type
        || existing.quantity !== quantity || existing.warehouseId !== warehouseId) {
      throw new Error("Stock operation ID already used with different details");
    }
    return { movement: existing, applied: false };
  }

  const [inventory] = await tx.$queryRaw<{ id: string; quantity: number; reservedQty: number; availableQty: number }[]>`
    SELECT i.id, i.quantity, i."reservedQty", i."availableQty"
    FROM inventory i JOIN products p ON p.id = i."productId" AND p."businessId" = i."businessId"
    WHERE i."businessId" = ${businessId} AND i."productId" = ${productId}
      AND i."warehouseId" = ${warehouseId}
      AND p."isActive" AND p."trackInventory"
    FOR UPDATE OF i
  `;
  if (inventory) {
    if (inventory.availableQty !== inventory.quantity - inventory.reservedQty || inventory.reservedQty < 0) {
      throw new Error("Stock counts need reconciliation before this operation");
    }
    const onHand = inventory.quantity + quantityDelta;
    const available = onHand - inventory.reservedQty;
    if (quantityDelta < 0 && available < 0) throw new Error("Insufficient available stock");
    if (onHand > 2_147_483_647 || available > 2_147_483_647) throw new Error("Warehouse stock limit exceeded");
    await tx.inventory.update({
      where: { id: inventory.id },
      data: { quantity: onHand, availableQty: available, lastUpdated: new Date() },
    });
  } else {
    const product = await tx.product.findFirst({ where: { id: productId, businessId, isActive: true, trackInventory: true }, select: { id: true } });
    if (!product) throw new Error("Tracked inventory not found in this business");
    if (quantityDelta < 0) throw new Error("Insufficient available stock");
    await tx.inventory.create({
      data: { businessId, warehouseId, productId, quantity: quantityDelta, availableQty: quantityDelta },
    });
  }
  const movement = await tx.stockMovement.create({
    data: { id, businessId, warehouseId, productId, createdBy: actorId, reference, type, quantity },
  });
  return { movement, applied: true };
}
