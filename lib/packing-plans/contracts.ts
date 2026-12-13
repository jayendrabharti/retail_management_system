import { z } from "zod";

export const maxUnits = 40;
export const maxBoxes = 12;
export const maxDimensionMm = 3000;
export const maxMassGrams = 1_000_000;
export const algorithmVersion = "rectangular-extreme-points/1";
export const inputVersion = 1;
export const entityId = z.string().trim().min(1).max(160);
export const rotation = z.enum(["FIXED", "UPRIGHT", "ANY"]);
export const orientation = z.enum(["LWH", "WLH", "LHW", "HWL", "WHL", "HLW"]);
export type Orientation = z.infer<typeof orientation>;
export const orientations = orientation.options;
export const rotationLabels = {
  FIXED: "Fixed orientation",
  UPRIGHT: "Keep upright, allow turns on the base",
  ANY: "Allow all rectangular rotations",
};
export const dimensions = z.tuple([
  z.number().int().min(1).max(maxDimensionMm), z.number().int().min(1).max(maxDimensionMm), z.number().int().min(1).max(maxDimensionMm),
]);
export const position = z.tuple([
  z.number().int().min(0).max(maxDimensionMm), z.number().int().min(0).max(maxDimensionMm), z.number().int().min(0).max(maxDimensionMm),
]);
export type Vector = z.infer<typeof dimensions>;
const version = z.number().int().positive();
const weight = z.number().int().min(0).max(maxMassGrams);
export const measurement = z.object({
  version, size: dimensions, massGrams: weight.min(1), rotation,
  fragile: z.boolean(), noTopLoad: z.boolean(), minimumPaddingMm: z.number().int().min(0).max(500),
});
export const box = z.object({
  id: z.string().uuid(), name: z.string().min(1).max(80), version, enabled: z.boolean(),
  size: dimensions, maxGrossGrams: weight.min(1), tareGrams: weight, paddingGrams: weight,
  paddingMm: z.number().int().min(0).max(500), supportsFragile: z.boolean(),
});
export const planItem = z.object({
  lineId: entityId, productId: entityId, name: z.string(), sku: z.string(), quantity: z.number().int().positive(),
  measurement: measurement.nullable(),
  issues: z.array(z.string()),
});
export const placement = z.object({
  lineId: entityId, unit: z.number().int().positive().max(maxUnits), orientation, at: position,
}).strict();
export const positioned = placement.extend({ size: dimensions });
export const metrics = z.object({
  volumePercent: z.number(), weightPercent: z.number(), grossGrams: z.number(), itemGrams: z.number(),
});
export const layout = z.object({ placements: z.array(positioned).max(maxUnits), metrics });
export const packingSnapshot = z.object({
  packageRevision: version, items: z.array(planItem), box: box.nullable(), layout: layout.nullable(),
});
export type Measurement = z.infer<typeof measurement>;
export type PackingBox = z.infer<typeof box>;
export type PlanItem = z.infer<typeof planItem>;
export type Placement = z.infer<typeof placement>;
export type Positioned = z.infer<typeof positioned>;
export type Layout = z.infer<typeof layout>;
export type PackingSnapshot = z.infer<typeof packingSnapshot>;

export const lengthUnit = z.enum(["mm", "cm", "in"]);
export const massUnit = z.enum(["g", "kg"]);
const decimalInput = z.string().trim().regex(/^\d{1,6}(\.\d{1,3})?$/, "Use a number with up to three decimal places");
const sizeInput = z.object({ length: decimalInput, width: decimalInput, height: decimalInput, lengthUnit });
export const measurementInput = sizeInput.extend({
  mass: decimalInput, massUnit, rotation, fragile: z.boolean(), noTopLoad: z.boolean(),
  minimumPaddingMm: z.number().int().min(0).max(500),
});
export const boxInput = sizeInput.extend({
  name: z.string().trim().min(1, "Enter a box name").max(80), enabled: z.boolean(), supportsFragile: z.boolean(),
  capacity: decimalInput, tare: decimalInput, paddingMass: decimalInput, massUnit,
  paddingMm: z.number().int().min(0).max(500),
});
export type MeasurementInput = z.infer<typeof measurementInput>;
export type BoxInput = z.infer<typeof boxInput>;

export function legacySize(text: string | null) {
  const match = text?.trim().match(/^(\d{1,6}(?:\.\d{1,3})?)\s*[x×]\s*(\d{1,6}(?:\.\d{1,3})?)\s*[x×]\s*(\d{1,6}(?:\.\d{1,3})?)\s*(mm|cm|in)$/i);
  if (!match) return null;
  const [, length, width, height, unit] = match;
  return { length, width, height, lengthUnit: lengthUnit.parse(unit.toLowerCase()) };
}

export function measurementIssues(rawDimensions: string | null, rawMass: string | null) {
  return [
    !rawDimensions?.trim() ? "Product dimensions are missing."
      : legacySize(rawDimensions) ? "Confirm the legacy dimensions before planning."
      : "Legacy dimensions could not be parsed with an explicit unit.",
    rawMass === null ? "Product mass is missing."
      : Number(rawMass) > 0 ? "Legacy weight has no recorded unit."
      : "Legacy weight is invalid.",
  ];
}
