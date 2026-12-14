"use server";

import { Prisma } from "@prisma/client";
import { z } from "zod";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { requireWarehouse, resolveWarehouseActor, type WarehouseActor, type WarehousePermission } from "@/lib/warehouse-access";
import { recordWarehouseOperation } from "@/lib/warehouse-workflow-write";
import {
  algorithmVersion, boxInput, entityId, inputVersion, legacySize, maxBoxes, maxUnits, measurementInput, measurementIssues,
  packingSnapshot, placement,
} from "@/lib/packing-plans/contracts";
import { boxSpec, inputDigest, normalizeBox, normalizeProduct, PackingPlanError, packingContents, productMeasure } from "@/lib/packing-plans/domain";
import { recommendLayouts, validateLayout } from "@/lib/packing-plans/solver";

type Tx = Prisma.TransactionClient;
const business = z.object({ businessId: entityId });
const warehouse = business.extend({ warehouseId: entityId });
const parcel = warehouse.extend({ packageId: entityId });
const operation = warehouse.extend({ operationId: z.string().uuid(), expectedVersion: z.number().int().nonnegative() });
const measurementRequest = operation.extend({ productId: entityId, measurement: measurementInput });
const boxRequest = operation.extend({ boxId: z.string().uuid().optional(), definition: boxInput });
const planRequest = parcel.extend({
  operationId: z.string().uuid(),
  expectedPlanRevision: z.number().int().nonnegative(),
  expectedInputHash: z.string().regex(/^[a-f0-9]{64}$/),
});
const reason = z.string().trim().min(3, "Enter a reason for the manual decision.").max(300);
const savePlan = z.discriminatedUnion("mode", [
  planRequest.extend({ mode: z.literal("RECOMMENDED"), boxId: z.string().uuid() }).strict(),
  planRequest.extend({ mode: z.literal("MANUAL"), boxId: z.string().uuid(), reason, placements: z.array(placement).min(1).max(maxUnits) }).strict(),
  planRequest.extend({ mode: z.literal("UNVERIFIED"), boxId: z.string().uuid().optional(), reason }).strict(),
]);

function owner(actor: WarehouseActor) {
  if (!actor.isAdmin) throw new PackingPlanError("Only a business administrator can manage packing measurements and box types.");
}

async function signed(businessId: string) {
  const identity = await warehouseIdentity();
  if (!identity.userId || identity.businessId !== businessId) throw new PackingPlanError("Select an authorized business.");
  return identity.userId;
}

function sameBusiness(actor: WarehouseActor, businessId: string) {
  if (actor.businessId !== businessId) throw new PackingPlanError("Select an authorized business.");
}

function message(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0].message;
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "That record already exists. Refresh and try again.";
  if (error instanceof Error && !("code" in error) && !error.name.startsWith("Prisma")) return error.message;
  return "The packing request could not be completed. Refresh and try again.";
}

async function reply<T>(work: () => Promise<T>) {
  try { return { data: await work(), error: null }; }
  catch (error) { return { data: null, error: message(error) }; }
}

export async function getPackingSetupAction(input: { businessId: string; warehouseId?: string; search?: string }) {
  return reply(async () => {
    const { businessId, warehouseId, search } = business.extend({
      warehouseId: entityId.optional(), search: z.string().trim().max(80).optional(),
    }).parse(input);
    const actor = await resolveWarehouseActor(prisma, await signed(businessId), businessId);
    owner(actor);
    if (warehouseId) await requireWarehouse(prisma, actor, warehouseId);
    const [warehouses, products, boxes] = await Promise.all([
      prisma.warehouse.findMany({ where: { businessId }, orderBy: [{ name: "asc" }, { id: "asc" }],
        select: { id: true, name: true, code: true } }),
      warehouseId ? prisma.product.findMany({ where: { businessId, isActive: true, isService: false,
        ...(search ? { OR: [{ name: { contains: search, mode: "insensitive" } }, { sku: { contains: search, mode: "insensitive" } }] } : {}),
      }, select: { id: true, name: true, sku: true, dimensions: true, weight: true, packingMeasurement: true },
      orderBy: [{ name: "asc" }, { id: "asc" }], take: 31 }) : [],
      warehouseId ? prisma.packingBoxType.findMany({ where: { businessId, warehouseId },
        orderBy: [{ enabled: "desc" }, { name: "asc" }, { id: "asc" }] }) : [],
    ]);
    return {
      warehouses, boxes: boxes.map(boxSpec), moreProducts: products.length > 30,
      products: products.slice(0, 30).map(({ id, name, sku, dimensions, weight, packingMeasurement }) => {
        const legacyWeight = weight?.toString() ?? null;
        return { id, name, sku, legacyDimensions: dimensions, legacyWeight, suggestedSize: legacySize(dimensions),
          measurement: packingMeasurement ? productMeasure(packingMeasurement) : null,
          issues: packingMeasurement ? [] : measurementIssues(dimensions, legacyWeight),
        };
      }),
    };
  });
}

export async function saveProductPackingMeasurementAction(input: z.input<typeof measurementRequest>) {
  try {
    const requested = measurementRequest.parse(input);
    await signed(requested.businessId);
    return await recordWarehouseOperation(requested, "packing-measurement-save", "canView", async (tx, actor, data) => {
      sameBusiness(actor, data.businessId);
      const product = await tx.product.findFirst({ where: { id: data.productId, businessId: actor.businessId, isActive: true, isService: false },
        select: { id: true, packingMeasurement: { select: { version: true } } } });
      if (!product) throw new PackingPlanError("Product not found in this business.");
      if ((product.packingMeasurement?.version ?? 0) !== data.expectedVersion) throw new PackingPlanError("The measurements changed. Refresh before saving.");
      const values = normalizeProduct(data.measurement);
      await tx.productPackingMeasurement.upsert({
        where: { productId_businessId: { productId: product.id, businessId: actor.businessId } },
        create: { ...values, productId: product.id, businessId: actor.businessId },
        update: { ...values, version: { increment: 1 } },
      });
      return product.id;
    }, owner);
  } catch (error) { return { id: null, applied: false, error: message(error) }; }
}

export async function savePackingBoxAction(input: z.input<typeof boxRequest>) {
  try {
    const requested = boxRequest.parse(input);
    await signed(requested.businessId);
    return await recordWarehouseOperation(requested, "packing-box-save", "canView", async (tx, actor, data) => {
      sameBusiness(actor, data.businessId);
      const scope = { businessId: actor.businessId, warehouseId: data.warehouseId };
      const current = data.boxId ? await tx.packingBoxType.findFirst({ where: { ...scope, id: data.boxId } }) : null;
      if (data.boxId && !current) throw new PackingPlanError("Box type not found in this warehouse.");
      if ((current?.version ?? 0) !== data.expectedVersion) throw new PackingPlanError("The box changed. Refresh before saving.");
      const values = normalizeBox(data.definition);
      if (values.enabled && !current?.enabled && await tx.packingBoxType.count({ where: { ...scope, enabled: true } }) >= maxBoxes) {
        throw new PackingPlanError("Disable a box first. A warehouse can have up to " + maxBoxes + " active box types.");
      }
      if (current) await tx.packingBoxType.update({ where: { id: current.id }, data: { ...values, version: { increment: 1 } } });
      else await tx.packingBoxType.create({ data: { ...scope, ...values, id: data.operationId } });
      return current?.id ?? data.operationId;
    }, owner);
  } catch (error) { return { id: null, applied: false, error: message(error) }; }
}

async function packageInputs(tx: Tx, data: z.infer<typeof parcel>) {
  const contents = await packingContents(tx, data);
  const boxes = (await tx.packingBoxType.findMany({
    where: { businessId: data.businessId, warehouseId: data.warehouseId, enabled: true },
    orderBy: { id: "asc" }, take: maxBoxes + 1,
  })).map(boxSpec);
  const latest = await tx.packagePackingPlan.findFirst({ where: { businessId: data.businessId, warehouseId: data.warehouseId, packageId: data.packageId },
    orderBy: { revision: "desc" }, select: { revision: true } });
  return { contents, boxes, latestRevision: latest?.revision ?? 0 };
}

async function scopedRead<T>(data: z.infer<typeof parcel>, permission: WarehousePermission, work: (tx: Tx) => Promise<T>) {
  const authId = await signed(data.businessId);
  return prisma.$transaction(async (tx) => {
    const actor = await resolveWarehouseActor(tx, authId, data.businessId);
    await requireWarehouse(tx, actor, data.warehouseId, permission);
    return work(tx);
  }, { isolationLevel: "RepeatableRead" });
}

export async function getPackagePackingPlanAction(input: z.input<typeof parcel> & { revision?: number; before?: number }) {
  return reply(async () => {
    const data = parcel.extend({ revision: z.number().int().positive().optional(), before: z.number().int().positive().optional() }).parse(input);
    return scopedRead(data, "canView", async (tx) => {
      const { contents, boxes, latestRevision } = await packageInputs(tx, data);
      const where = { businessId: data.businessId, warehouseId: data.warehouseId, packageId: data.packageId };
      const [rows, saved] = await Promise.all([
        tx.packagePackingPlan.findMany({ where: { ...where, revision: data.before ? { lt: data.before } : undefined },
          orderBy: { revision: "desc" }, take: 21, select: { revision: true, mode: true, packageRevision: true } }),
        tx.packagePackingPlan.findFirst({ where: { ...where, revision: data.revision ?? latestRevision } }),
      ]);
      if (data.revision && !saved) throw new PackingPlanError("This package plan revision is unavailable.");
      const snapshot = saved ? packingSnapshot.parse(saved.snapshot) : null;
      const currentBox = saved?.boxId ? boxes.find(({ id }) => id === saved.boxId) : null;
      const stale = saved !== null && (saved.algorithmVersion !== algorithmVersion || saved.inputVersion !== inputVersion ||
        Boolean(saved.boxId && !currentBox) || inputDigest(contents, currentBox ?? null) !== saved.inputHash);
      return {
        contents, boxes, latestRevision, baseHash: inputDigest(contents, null),
        hashes: Object.fromEntries(boxes.map((box) => [box.id, inputDigest(contents, box)])),
        revisions: rows.slice(0, 20), next: rows.length > 20 ? rows[19].revision : null,
        saved: saved && snapshot ? { revision: saved.revision, mode: saved.mode, snapshot, stale, reason: saved.reason,
          createdAt: saved.createdAt, algorithmVersion: saved.algorithmVersion, inputVersion: saved.inputVersion } : null,
      };
    });
  });
}

export async function generatePackagePackingPlansAction(input: z.input<typeof parcel>) {
  return reply(async () => {
    const data = parcel.parse(input);
    const { contents, boxes, latestRevision } = await scopedRead(data, "canPack", (tx) => packageInputs(tx, data));
    if (contents.status !== "DRAFT") throw new PackingPlanError("Only draft packages accept new packing plans.");
    const result = recommendLayouts(contents.items, boxes);
    return { ...result, contents, latestRevision,
      hashes: Object.fromEntries(boxes.map((box) => [box.id, inputDigest(contents, box)])),
    };
  });
}

export async function savePackagePackingPlanAction(input: z.input<typeof savePlan>) {
  try {
    const requested = savePlan.parse(input);
    await signed(requested.businessId);
    return await recordWarehouseOperation(requested, "packing-plan-save", "canPack", async (tx, actor, data) => {
      sameBusiness(actor, data.businessId);
      const { contents, boxes, latestRevision } = await packageInputs(tx, data);
      if (contents.status !== "DRAFT") throw new PackingPlanError("Only draft packages accept new packing plans.");
      if (latestRevision !== data.expectedPlanRevision) throw new PackingPlanError("Another packing plan was saved. Refresh before saving.");
      const chosen = boxes.find(({ id }) => id === data.boxId) ?? null;
      if (data.boxId && !chosen) throw new PackingPlanError("This box is unavailable in the selected warehouse.");
      const inputHash = inputDigest(contents, chosen);
      if (inputHash !== data.expectedInputHash) throw new PackingPlanError("Package quantities, measurements or box settings changed. Refresh and generate a new plan.");
      let layout = null;
      if (data.mode !== "UNVERIFIED") {
        if (!chosen) throw new PackingPlanError("Choose a box before saving placements.");
        if (data.mode === "MANUAL") {
          const checked = validateLayout(contents.items, chosen, data.placements);
          if (checked.error) throw new PackingPlanError(checked.error.message);
          layout = checked.data;
        } else {
          const result = recommendLayouts(contents.items, [chosen]);
          const choice = result.choices[0];
          if (!choice?.layout) throw new PackingPlanError(result.error?.message ?? choice?.error?.message ?? "The selected box has no valid recommendation.");
          layout = choice.layout;
        }
      }
      const snapshot = { packageRevision: contents.packageRevision, items: contents.items, box: chosen, layout };
      const plan = await tx.packagePackingPlan.create({ data: {
        businessId: actor.businessId, warehouseId: data.warehouseId, packageId: data.packageId,
        boxId: chosen?.id, revision: latestRevision + 1, packageRevision: contents.packageRevision,
        mode: data.mode, algorithmVersion, inputVersion, inputHash, snapshot,
        reason: data.mode === "RECOMMENDED" ? null : data.reason, actorId: actor.actorId, createdAt: new Date(),
      }, select: { id: true } });
      return plan.id;
    });
  } catch (error) { return { id: null, applied: false, error: message(error) }; }
}
