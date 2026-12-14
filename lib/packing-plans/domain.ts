import "server-only";

import { createHash } from "node:crypto";
import type { PackingBoxType, Prisma, ProductPackingMeasurement } from "@prisma/client";
import {
  algorithmVersion, inputVersion, maxDimensionMm, maxMassGrams, measurementIssues,
  type BoxInput, type Measurement, type MeasurementInput, type PackingBox, type PlanItem, type Vector,
} from "@/lib/packing-plans/contracts";

type Tx = Prisma.TransactionClient;
type PackageScope = { businessId: string; warehouseId: string; packageId: string };

export class PackingPlanError extends Error {}

const thousandths = (value: string) => {
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 1000 + Number(fraction.padEnd(3, "0"));
};
const lengthFactors = { mm: 10, cm: 100, in: 254 };
const massFactors = { g: 1, kg: 1000 };

function sizeInMillimeters(input: Pick<BoxInput, "length" | "width" | "height" | "lengthUnit">, round: typeof Math.floor) {
  const canonical = [input.length, input.width, input.height].map((value) =>
    round(thousandths(value) * lengthFactors[input.lengthUnit] / 10_000));
  if (canonical.some((side) => side < 1 || side > maxDimensionMm)) {
    throw new PackingPlanError("Each converted dimension must be from 1 to " + maxDimensionMm + " mm.");
  }
  const [lengthMm, widthMm, heightMm] = canonical;
  return { lengthMm, widthMm, heightMm };
}

function grams(value: string, unit: BoxInput["massUnit"], round: typeof Math.floor) {
  const canonical = round(thousandths(value) * massFactors[unit] / 1000);
  if (canonical < 0 || canonical > maxMassGrams) throw new PackingPlanError("Converted mass must be at most 1,000,000 g.");
  return canonical;
}

export function normalizeProduct(input: MeasurementInput) {
  if (thousandths(input.length) === 0 || thousandths(input.width) === 0 || thousandths(input.height) === 0) {
    throw new PackingPlanError("Enter positive dimensions.");
  }
  const massGrams = grams(input.mass, input.massUnit, Math.ceil);
  if (!massGrams) throw new PackingPlanError("Enter a positive product mass.");
  return { ...sizeInMillimeters(input, Math.ceil), massGrams, rotation: input.rotation, fragile: input.fragile,
    noTopLoad: input.noTopLoad, minimumPaddingMm: input.minimumPaddingMm };
}

export function normalizeBox(input: BoxInput) {
  const size = sizeInMillimeters(input, Math.floor);
  const maxGrossGrams = grams(input.capacity, input.massUnit, Math.floor);
  const tareGrams = grams(input.tare, input.massUnit, Math.ceil);
  const paddingGrams = grams(input.paddingMass, input.massUnit, Math.ceil);
  if (tareGrams + paddingGrams >= maxGrossGrams) throw new PackingPlanError("Capacity must exceed the combined mass of the empty box and cushioning.");
  if (input.paddingMm * 2 >= Math.min(size.lengthMm, size.widthMm, size.heightMm)) {
    throw new PackingPlanError("Wall cushioning leaves no usable box interior.");
  }
  return { ...size, name: input.name, enabled: input.enabled, maxGrossGrams, tareGrams,
    paddingGrams, paddingMm: input.paddingMm, supportsFragile: input.supportsFragile };
}

const physicalSize = (row: { lengthMm: number; widthMm: number; heightMm: number }): Vector => [row.lengthMm, row.widthMm, row.heightMm];

export function productMeasure(row: ProductPackingMeasurement): Measurement {
  return { version: row.version, size: physicalSize(row), massGrams: row.massGrams, rotation: row.rotation,
    fragile: row.fragile, noTopLoad: row.noTopLoad, minimumPaddingMm: row.minimumPaddingMm };
}

export function boxSpec(row: PackingBoxType): PackingBox {
  return { id: row.id, name: row.name, version: row.version, enabled: row.enabled, size: physicalSize(row),
    maxGrossGrams: row.maxGrossGrams, tareGrams: row.tareGrams, paddingGrams: row.paddingGrams,
    paddingMm: row.paddingMm, supportsFragile: row.supportsFragile };
}

export async function packingContents(tx: Tx, scope: PackageScope) {
  const parcel = await tx.warehousePackage.findFirst({
    where: { id: scope.packageId, businessId: scope.businessId, warehouseId: scope.warehouseId },
    select: { id: true, status: true, contentsRevision: true, items: {
      orderBy: { lineId: "asc" }, select: { lineId: true, quantity: true, line: {
        select: { product: { select: { id: true, businessId: true, name: true, sku: true, dimensions: true, weight: true, packingMeasurement: true } } },
      } },
    } },
  });
  if (!parcel || parcel.items.some((item) => item.line.product.businessId !== scope.businessId)) {
    throw new PackingPlanError("Package not found or access denied.");
  }
  const items: PlanItem[] = parcel.items.map(({ lineId, quantity, line: { product } }) => ({
    lineId, quantity, productId: product.id, name: product.name, sku: product.sku,
    measurement: product.packingMeasurement ? productMeasure(product.packingMeasurement) : null,
    issues: product.packingMeasurement ? [] : measurementIssues(product.dimensions, product.weight?.toString() ?? null),
  }));
  return { id: parcel.id, status: parcel.status, packageRevision: parcel.contentsRevision, items };
}

export function inputDigest(contents: { packageRevision: number; items: PlanItem[] }, box: PackingBox | null) {
  return createHash("sha256").update(JSON.stringify([
    algorithmVersion, inputVersion, contents.packageRevision,
    contents.items.map(({ lineId, productId, quantity, measurement }) => [lineId, productId, quantity, measurement]),
    box,
  ])).digest("hex");
}
