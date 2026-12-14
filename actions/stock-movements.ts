"use server";

import prisma from "@/prisma/client";
import { StockMovement, MovementType, Prisma } from "@prisma/client";
import { requireLegacyWarehouse } from "@/lib/current-warehouse-access";
import { lockBusinessStock } from "@/lib/warehouse-access";
import { getErrorMessage } from "@/utils/utils";
import { revalidatePath } from "next/cache";

// Types
interface CreateStockMovementData {
  productId: string;
  type: MovementType;
  quantity: number;
  reference?: string;
  reason?: string;
  notes?: string;
}

interface StockMovementResult {
  data: StockMovement | null;
  errorMessage: string | null;
}

interface StockMovementsResult {
  data: StockMovement[] | null;
  errorMessage: string | null;
}

interface StockSummary {
  totalIn: number;
  totalOut: number;
  netChange: number;
}

// Get stock movements for current business
export const getStockMovementsAction = async (
  limit?: number,
  offset?: number,
  productId?: string,
  movementType?: MovementType,
  startDate?: Date,
  endDate?: Date,
): Promise<StockMovementsResult> => {
  try {
    const { businessId, warehouseId } = await requireLegacyWarehouse();

    const whereClause: Prisma.StockMovementWhereInput = {
      warehouseId,
      businessId,
      product: { businessId },
    };

    if (productId) whereClause.productId = productId;
    if (movementType) whereClause.type = movementType;
    if (startDate || endDate) {
      whereClause.createdAt = {};
      if (startDate) whereClause.createdAt.gte = startDate;
      if (endDate) whereClause.createdAt.lte = endDate;
    }

    const stockMovements = await prisma.stockMovement.findMany({
      where: whereClause,
      include: {
        product: {
          select: {
            id: true,
            name: true,
            sku: true,
            image: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    });

    return {
      data: stockMovements,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Create stock movement and update inventory
export const createStockMovementAction = async (
  movementData: CreateStockMovementData,
): Promise<StockMovementResult> => {
  try {
    const { businessId, warehouseId, userId } = await requireLegacyWarehouse(movementData.type === "IN" ? "canReceive" : "canPack");
    if (!["IN", "OUT"].includes(movementData.type) || !Number.isInteger(movementData.quantity) || movementData.quantity <= 0) {
      throw new Error("Enter a positive whole quantity for an IN or OUT movement");
    }
    const { productId, type, quantity, reference, reason, notes } = movementData;

    const result = await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, businessId);
      const product = await tx.product.findUnique({ where: { id: productId, businessId }, select: { id: true } });
      if (!product) throw new Error("Product not found in this business");
      // Create stock movement
      const stockMovement = await tx.stockMovement.create({
        data: {
          productId, type, quantity, reference, reason, notes, businessId, createdBy: userId,
        },
        include: {
          product: {
            select: {
              id: true,
              name: true,
              sku: true,
              image: true,
            },
          },
        },
      });

      // Update inventory
      const inventory = await tx.inventory.findUnique({
        where: {
          productId_warehouseId: {
            productId: movementData.productId,
            warehouseId,
          },
        },
      });

      if (inventory) {
        const newQuantity =
          movementData.type === "IN"
            ? inventory.quantity + movementData.quantity
            : inventory.quantity - movementData.quantity;
        if (movementData.type === "OUT" && newQuantity < inventory.reservedQty) throw new Error("Insufficient available stock");

        await tx.inventory.update({
          where: {
            productId_warehouseId: {
              productId: movementData.productId,
              warehouseId,
            },
          },
          data: {
            quantity: newQuantity,
            availableQty: newQuantity - inventory.reservedQty,
            lastUpdated: new Date(),
          },
        });
      } else {
        // Create new inventory record if it doesn't exist
        if (movementData.type !== "IN") throw new Error("Insufficient available stock");
        const initialQuantity = movementData.quantity;
        await tx.inventory.create({
          data: {
            productId: movementData.productId,
            businessId,
            quantity: initialQuantity,
            reservedQty: 0,
            availableQty: initialQuantity,
          },
        });
      }

      return stockMovement;
    });

    revalidatePath("/inventory");
    return {
      data: result,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Get stock movements by product
export const getStockMovementsByProductAction = async (
  productId: string,
): Promise<StockMovementsResult> => {
  try {
    const { businessId, warehouseId } = await requireLegacyWarehouse();

    const stockMovements = await prisma.stockMovement.findMany({
      where: {
        warehouseId,
        productId,
        businessId,
        product: { businessId },
      },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            sku: true,
            image: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return {
      data: stockMovements,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Get stock summary for a product
export const getStockSummaryAction = async (
  productId: string,
  startDate?: Date,
  endDate?: Date,
): Promise<{ data: StockSummary | null; errorMessage: string | null }> => {
  try {
    const { businessId, warehouseId } = await requireLegacyWarehouse();

    const whereClause: Prisma.StockMovementWhereInput = {
      warehouseId,
      productId,
      businessId,
      product: { businessId },
    };

    if (startDate || endDate) {
      whereClause.createdAt = {};
      if (startDate) whereClause.createdAt.gte = startDate;
      if (endDate) whereClause.createdAt.lte = endDate;
    }

    const movements = await prisma.stockMovement.findMany({
      where: whereClause,
      select: {
        type: true,
        quantity: true,
      },
    });

    const summary = movements.reduce(
      (acc, movement) => {
        if (movement.type === "IN" || movement.type === "RETURN") {
          acc.totalIn += movement.quantity;
        } else if (movement.type === "OUT" || movement.type === "DAMAGE") {
          acc.totalOut += movement.quantity;
        }
        return acc;
      },
      { totalIn: 0, totalOut: 0, netChange: 0 },
    );

    summary.netChange = summary.totalIn - summary.totalOut;

    return {
      data: summary,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Bulk stock adjustment
export const bulkStockAdjustmentAction = async (
  adjustments: Array<{
    productId: string;
    quantity: number;
    reason: string;
    notes?: string;
  }>,
): Promise<{ data: StockMovement[] | null; errorMessage: string | null }> => {
  try {
    const { businessId, warehouseId, userId } = await requireLegacyWarehouse("canPack");
    if (adjustments.some((row) => row.quantity > 0)) await requireLegacyWarehouse("canReceive");

    const result = await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, businessId);
      const stockMovements: StockMovement[] = [];

      for (const adjustment of adjustments) {
        if (!Number.isInteger(adjustment.quantity) || adjustment.quantity === 0) throw new Error("Enter a nonzero whole quantity");
        const product = await tx.product.findUnique({
          where: { id: adjustment.productId, businessId },
          select: { id: true },
        });
        if (!product) throw new Error("Product not found in this business");
        // Create stock movement
        const stockMovement = await tx.stockMovement.create({
          data: {
            productId: adjustment.productId,
            businessId,
            type: adjustment.quantity > 0 ? "IN" : "OUT",
            quantity: Math.abs(adjustment.quantity),
            reason: adjustment.reason,
            notes: adjustment.notes,
            createdBy: userId,
          },
        });

        stockMovements.push(stockMovement);

        // Update inventory
        const inventory = await tx.inventory.findUnique({
          where: {
            productId_warehouseId: {
              productId: adjustment.productId,
              warehouseId,
            },
          },
        });

        if (inventory) {
          const newQuantity = inventory.quantity + adjustment.quantity;
          if (adjustment.quantity < 0 && newQuantity < inventory.reservedQty) throw new Error("Insufficient available stock");
          await tx.inventory.update({
            where: {
              productId_warehouseId: {
                productId: adjustment.productId,
                warehouseId,
              },
            },
            data: {
              quantity: newQuantity,
              availableQty: newQuantity - inventory.reservedQty,
              lastUpdated: new Date(),
            },
          });
        } else if (adjustment.quantity > 0) {
          // Create new inventory record only if adding stock
          await tx.inventory.create({
            data: {
              productId: adjustment.productId,
              businessId,
              quantity: adjustment.quantity,
              reservedQty: 0,
              availableQty: adjustment.quantity,
            },
          });
        } else throw new Error("Insufficient available stock");
      }

      return stockMovements;
    });

    revalidatePath("/inventory");
    return {
      data: result,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};
