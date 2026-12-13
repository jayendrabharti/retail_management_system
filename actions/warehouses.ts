"use server";

import { z } from "zod";
import prisma from "@/prisma/client";
import { currentWarehouseActor, warehouseIdentity } from "@/lib/current-warehouse-access";
import { lockBusinessStock, requireWarehouse, resolveWarehouseActor, warehouseScope } from "@/lib/warehouse-access";
import { applyPhysicalStockOperation } from "@/lib/stock-operation";

const id = z.string().trim().min(1).max(160);
const name = z.string().trim().min(1, "Enter a warehouse name").max(80);
const quantity = z.number().int().positive().max(2_147_483_647);
const permissions = z.object({
  canView: z.boolean(), canReceive: z.boolean(), canPack: z.boolean(), canTransfer: z.boolean(),
}).refine((grant) => grant.canView || !(grant.canReceive || grant.canPack || grant.canTransfer),
  "Enable View before allowing warehouse operations");
const inputStock = z.object({ productId: id, quantity, operationId: z.string().uuid() });
const filter = z.object({ warehouseId: id.optional(), search: z.string().trim().max(100).default("") });

function failure(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0].message;
  if (error instanceof Error && "code" in error) {
    if (error.code === "P2002") return "A record with this code already exists";
    console.error(error);
    return "The warehouse request could not be completed";
  }
  return error instanceof Error ? error.message : "The warehouse request could not be completed";
}

export async function getWarehouseInventoryAction(input: { warehouseId?: string; search?: string } = {}) {
  try {
    const { warehouseId, search } = filter.parse(input);
    const actor = await currentWarehouseActor();
    if (warehouseId) await requireWarehouse(prisma, actor, warehouseId);
    const inventory = await prisma.inventory.findMany({
      where: {
        businessId: actor.businessId,
        warehouse: { ...warehouseScope(actor), ...(warehouseId ? { id: warehouseId } : {}) },
        product: {
          businessId: actor.businessId,
          ...(search ? { OR: [
            { name: { contains: search, mode: "insensitive" } },
            { sku: { contains: search, mode: "insensitive" } },
          ] } : {}),
        },
      },
      select: {
        id: true, quantity: true, reservedQty: true, availableQty: true,
        product: { select: { id: true, name: true, sku: true } },
        warehouse: { select: { id: true, name: true, code: true } },
      },
      orderBy: [{ warehouse: { code: "asc" } }, { product: { name: "asc" } }, { id: "asc" }],
    });
    return { data: inventory, error: null, status: 200 };
  } catch (error) {
    return { data: null, error: failure(error), status: error instanceof z.ZodError ? 400 : 404 };
  }
}

export async function getWarehouseOptionsAction() {
  try {
    const actor = await currentWarehouseActor();
    const warehouses = await prisma.warehouse.findMany({
      where: warehouseScope(actor), orderBy: { code: "asc" },
      select: {
        id: true, code: true, name: true,
        grants: {
          where: actor.isAdmin ? {} : { memberId: actor.memberId },
          select: { memberId: true, canView: true, canReceive: true, canPack: true, canTransfer: true },
        },
      },
    });
    const members = actor.isAdmin ? await prisma.businessUser.findMany({
      where: { businessId: actor.businessId, isActive: true, user: { isActive: true } },
      select: { id: true, role: true, user: { select: { fullName: true, phone: true } } },
      orderBy: { joinedAt: "asc" },
    }) : [];
    const mayReceive = actor.isAdmin || warehouses.some(({ grants }) => grants.some((grant) => grant.canReceive));
    const products = mayReceive ? await prisma.product.findMany({
      where: { businessId: actor.businessId, isActive: true, trackInventory: true },
      select: { id: true, name: true, sku: true }, orderBy: { name: "asc" },
    }) : [];
    return { data: { warehouses, members, products, isAdmin: actor.isAdmin }, error: null };
  } catch (error) {
    return { data: null, error: failure(error) };
  }
}

export async function createWarehouseAction(input: { code: string; name: string }) {
  try {
    const data = z.object({
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,20}$/, "Use 1–20 letters, digits or hyphens").refine((code) => code !== "DEFAULT", "DEFAULT is reserved"),
      name,
    }).parse(input);
    const actor = await currentWarehouseActor();
    if (!actor.isAdmin) throw new Error("Warehouse administration is required");
    await prisma.warehouse.create({ data: { ...data, businessId: actor.businessId } });
    return { error: null };
  } catch (error) {
    return { error: failure(error) };
  }
}

export async function setWarehouseGrantAction(input: { warehouseId: string; memberId: string; grant: z.infer<typeof permissions> }) {
  try {
    const { warehouseId, memberId, grant } = z.object({ warehouseId: id, memberId: id, grant: permissions }).parse(input);
    const identity = await warehouseIdentity();
    await prisma.$transaction(async (tx) => {
      if (!identity.businessId) throw new Error("No business selected");
      await lockBusinessStock(tx, identity.businessId);
      const actor = await resolveWarehouseActor(tx, identity.userId, identity.businessId);
      if (!actor.isAdmin) throw new Error("Warehouse administration is required");
      await requireWarehouse(tx, actor, warehouseId);
      const member = await tx.businessUser.findFirst({
        where: { id: memberId, businessId: actor.businessId, isActive: true, user: { isActive: true } },
        select: { role: true, userId: true, business: { select: { ownerId: true } } },
      });
      if (!member) throw new Error("Business member not found");
      if (member.role === "BUSINESS_OWNER" || member.userId === member.business.ownerId) {
        throw new Error("Business owners and administrators already have full warehouse access");
      }
      await tx.warehouseGrant.upsert({
        where: { warehouseId_memberId: { warehouseId, memberId } },
        create: { businessId: actor.businessId, warehouseId, memberId, ...grant },
        update: grant,
      });
    });
    return { error: null };
  } catch (error) {
    return { error: failure(error) };
  }
}

export async function addWarehouseMemberAction(phone: string) {
  try {
    const number = z.string().trim().regex(/^\+[1-9][0-9]{7,14}$/, "Enter a registered phone with country code").parse(phone);
    const actor = await currentWarehouseActor();
    if (!actor.isAdmin) throw new Error("Warehouse administration is required");
    const user = await prisma.user.findUnique({ where: { phone: number, isActive: true }, select: { id: true } });
    if (!user) throw new Error("Ask the employee to register with this phone first");
    const member = await prisma.businessUser.upsert({
      where: { businessId_userId: { businessId: actor.businessId, userId: user.id } },
      create: { businessId: actor.businessId, userId: user.id, role: "EMPLOYEE" }, update: {},
    });
    if (!member.isActive) throw new Error("This business member is inactive");
    return { error: null };
  } catch (error) {
    return { error: failure(error) };
  }
}

export async function receiveWarehouseStockAction(input: z.infer<typeof inputStock> & { warehouseId: string }) {
  try {
    const data = inputStock.extend({ warehouseId: id }).parse(input);
    const identity = await warehouseIdentity();
    const applied = await prisma.$transaction(async (tx) => {
      if (!identity.businessId) throw new Error("No business selected");
      await lockBusinessStock(tx, identity.businessId);
      const actor = await resolveWarehouseActor(tx, identity.userId, identity.businessId);
      await requireWarehouse(tx, actor, data.warehouseId, "canReceive");
      const result = await applyPhysicalStockOperation(tx, {
        ...actor, ...data, operationId: `receipt:${data.operationId}`,
        quantityDelta: data.quantity, reference: "Warehouse receipt",
      });
      return result.applied;
    });
    return { applied, error: null };
  } catch (error) {
    return { applied: false, error: failure(error) };
  }
}

export async function transferWarehouseStockAction(input: z.infer<typeof inputStock> & { fromWarehouseId: string; toWarehouseId: string }) {
  try {
    const data = inputStock.extend({ fromWarehouseId: id, toWarehouseId: id })
      .refine((value) => value.fromWarehouseId !== value.toWarehouseId, "Choose different warehouses").parse(input);
    const identity = await warehouseIdentity();
    const applied = await prisma.$transaction(async (tx) => {
      if (!identity.businessId) throw new Error("No business selected");
      await lockBusinessStock(tx, identity.businessId);
      const actor = await resolveWarehouseActor(tx, identity.userId, identity.businessId);
      await requireWarehouse(tx, actor, data.fromWarehouseId, "canTransfer");
      await requireWarehouse(tx, actor, data.toWarehouseId, "canTransfer");
      const common = { ...actor, productId: data.productId, reference: "Warehouse transfer" };
      const out = await applyPhysicalStockOperation(tx, {
        ...common, warehouseId: data.fromWarehouseId, operationId: `transfer:${data.operationId}:out`,
        quantityDelta: -data.quantity,
      });
      const incoming = await applyPhysicalStockOperation(tx, {
        ...common, warehouseId: data.toWarehouseId, operationId: `transfer:${data.operationId}:in`,
        quantityDelta: data.quantity,
      });
      if (out.applied !== incoming.applied) throw new Error("Transfer history needs reconciliation");
      return out.applied;
    });
    return { applied, error: null };
  } catch (error) {
    return { applied: false, error: failure(error) };
  }
}
