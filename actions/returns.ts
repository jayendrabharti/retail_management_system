"use server";

import prisma from "@/prisma/client";
import { Return, ReturnStatus, ReturnItem } from "@prisma/client";
import { requireLegacyWarehouse } from "@/lib/current-warehouse-access";
import { lockBusinessStock } from "@/lib/warehouse-access";
import { getErrorMessage } from "@/utils/utils";
import { revalidatePath } from "next/cache";

// Types
interface CreateReturnData {
  saleId?: string;
  reason: string;
  items: Array<{
    productId: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
  }>;
}

interface UpdateReturnData {
  id: string;
  reason?: string;
  status?: ReturnStatus;
}

interface ReturnResult {
  data: (Return & { items: ReturnItem[] }) | null;
  errorMessage: string | null;
}

interface ReturnsResult {
  data: (Return & { items: ReturnItem[] })[] | null;
  errorMessage: string | null;
}

function requireReturnQuantity(quantity: number) {
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 2_147_483_647) {
    throw new Error("Return quantity must be a positive whole number within the stock limit");
  }
}

// Get all returns for current business
export const getReturnsAction = async (
  limit?: number,
  offset?: number,
  status?: ReturnStatus,
  startDate?: Date,
  endDate?: Date,
): Promise<ReturnsResult> => {
  try {
    const { businessId } = await requireLegacyWarehouse();

    const whereClause: any = {
      businessId,
    };

    if (status) whereClause.status = status;
    if (startDate || endDate) {
      whereClause.returnDate = {};
      if (startDate) whereClause.returnDate.gte = startDate;
      if (endDate) whereClause.returnDate.lte = endDate;
    }

    const returns = await prisma.return.findMany({
      where: whereClause,
      include: {
        items: {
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
        },
        sale: {
          select: {
            id: true,
            saleNumber: true,
            saleDate: true,
            party: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
      },
      orderBy: { returnDate: "desc" },
      take: limit,
      skip: offset,
    });

    return {
      data: returns,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Create return
export const createReturnAction = async (
  returnData: CreateReturnData,
): Promise<ReturnResult> => {
  try {
    const { businessId } = await requireLegacyWarehouse();

    const { items, saleId, reason } = returnData;
    if (!Array.isArray(items) || items.length === 0 || !reason?.trim()) {
      throw new Error("Provide a return reason and at least one item");
    }
    for (const item of items) {
      requireReturnQuantity(item.quantity);
      if (!Number.isFinite(item.unitPrice) || item.unitPrice < 0 ||
          !Number.isFinite(item.totalPrice) || item.totalPrice < 0) {
        throw new Error("Return prices must be finite and nonnegative");
      }
    }
    if (saleId && !await prisma.sale.findUnique({ where: { warehouseId: null, id: saleId, businessId }, select: { id: true } })) {
      throw new Error("Sale not found");
    }
    const productIds = [...new Set(items.map((item) => item.productId))];
    if (await prisma.product.count({ where: { businessId, id: { in: productIds } } }) !== productIds.length) {
      throw new Error("Return product not found in this business");
    }
    const totalAmount = items.reduce((sum, item) => sum + item.totalPrice, 0);
    if (!Number.isFinite(totalAmount)) throw new Error("Return total exceeds the supported amount");

    const result = await prisma.$transaction(async (tx) => {
      // Create return
      const returnRecord = await tx.return.create({
        data: {
          saleId, reason,
          businessId,
          totalAmount,
          status: "INITIATED",
        },
      });

      // Create return items
      await tx.returnItem.createMany({
        data: items.map((item) => ({
          returnId: returnRecord.id,
          productId: item.productId,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          totalPrice: item.totalPrice,
        })),
      });

      // Get the complete return with items
      const completeReturn = await tx.return.findUnique({
        where: { id: returnRecord.id },
        include: {
          items: {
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
          },
        },
      });

      return completeReturn;
    });

    revalidatePath("/returns");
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

// Update return
export const updateReturnAction = async (
  returnData: UpdateReturnData,
): Promise<ReturnResult> => {
  try {
    const { businessId } = await requireLegacyWarehouse("canReceive");
    const { id, reason, status } = returnData;
    if (status !== undefined) throw new Error("Use the specific return status action");

    const returnRecord = await prisma.return.update({
      where: { id, businessId, status: "INITIATED" },
      data: { reason },
      include: {
        items: {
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
        },
      },
    });

    revalidatePath("/returns");
    return {
      data: returnRecord,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Get return by ID
export const getReturnByIdAction = async (
  id: string,
): Promise<ReturnResult> => {
  try {
    const { businessId } = await requireLegacyWarehouse();
    const returnRecord = await prisma.return.findUnique({
      where: { id, businessId },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                sku: true,
                image: true,
                sellingPrice: true,
              },
            },
          },
        },
        sale: {
          select: {
            id: true,
            saleNumber: true,
            saleDate: true,
            party: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
      },
    });

    return {
      data: returnRecord,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Approve return
export const approveReturnAction = async (
  id: string,
): Promise<ReturnResult> => {
  try {
    const { businessId, warehouseId, actorId } = await requireLegacyWarehouse("canReceive");
    const result = await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, businessId);
      // Update return status
      const returnRecord = await tx.return.update({
        where: { id, businessId, status: "INITIATED" },
        data: { status: "APPROVED" },
        include: {
          items: {
            include: {
              product: true,
            },
          },
        },
      });

      if (!returnRecord.items.length) throw new Error("The return has no items to approve");
      for (const item of returnRecord.items) {
        if (item.product.businessId !== businessId) throw new Error("Return product not found in this business");
        requireReturnQuantity(item.quantity);
        if (!item.product.trackInventory) continue;

        await tx.inventory.upsert({
          where: { productId_warehouseId: { productId: item.productId, warehouseId } },
          create: { productId: item.productId, businessId, warehouseId,
            quantity: item.quantity, availableQty: item.quantity },
          update: { quantity: { increment: item.quantity }, availableQty: { increment: item.quantity },
            lastUpdated: new Date() },
        });
        await tx.stockMovement.create({
          data: {
            productId: item.productId,
            businessId,
            warehouseId,
            createdBy: actorId,
            type: "IN",
            quantity: item.quantity,
            reference: `RETURN-${returnRecord.returnNumber}`,
            reason: "Return",
            notes: `Customer return: ${returnRecord.reason}`,
          },
        });
      }

      return returnRecord;
    });

    revalidatePath("/returns");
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

// Reject return
export const rejectReturnAction = async (id: string): Promise<ReturnResult> => {
  try {
    const { businessId } = await requireLegacyWarehouse("canReceive");
    const returnRecord = await prisma.return.update({
      where: { id, businessId, status: "INITIATED" },
      data: { status: "REJECTED" },
      include: {
        items: {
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
        },
      },
    });

    revalidatePath("/returns");
    return {
      data: returnRecord,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Complete return
export const completeReturnAction = async (
  id: string,
): Promise<ReturnResult> => {
  try {
    const { businessId } = await requireLegacyWarehouse("canReceive");
    const returnRecord = await prisma.return.update({
      where: { id, businessId, status: "APPROVED" },
      data: { status: "COMPLETED" },
      include: {
        items: {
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
        },
      },
    });

    revalidatePath("/returns");
    return {
      data: returnRecord,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Get returns by sale
export const getReturnsBySaleAction = async (
  saleId: string,
): Promise<ReturnsResult> => {
  try {
    const { businessId } = await requireLegacyWarehouse();
    const returns = await prisma.return.findMany({
      where: { saleId, businessId },
      include: {
        items: {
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
        },
      },
      orderBy: { returnDate: "desc" },
    });

    return {
      data: returns,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};
