import {
  maxBoxes, maxUnits, orientations,
  type Layout, type Measurement, type Orientation, type PackingBox, type Placement, type PlanItem, type Positioned, type Vector,
} from "@/lib/packing-plans/contracts";

const axes = [0, 1, 2] as const;
const permutations: Record<Orientation, [number, number, number]> = {
  LWH: [0, 1, 2], WLH: [1, 0, 2], LHW: [0, 2, 1], HWL: [2, 1, 0], WHL: [1, 2, 0], HLW: [2, 0, 1],
};
const volume = (size: Vector) => size[0] * size[1] * size[2];
const byText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const key = (lineId: string, unit: number) => JSON.stringify([lineId, unit]);
const percent = (part: number, whole: number) => Math.round(part * 1000 / whole) / 10;
const permitted = (item: Measurement): readonly Orientation[] =>
  item.rotation === "FIXED" ? ["LWH"] : item.rotation === "UPRIGHT" ? ["LWH", "WLH"] : orientations;
const rotated = (m: Measurement, value: Orientation): Vector => {
  const [x, y, z] = permutations[value];
  return [m.size[x], m.size[y], m.size[z]];
};
type Unit = { lineId: string; sku: string; unit: number; measurement: Measurement };
type Placed = Positioned & { measurement: Measurement };
type PackingError = { code: string; message: string };
type Check<T> = { data: T; error?: never } | { data?: never; error: PackingError };
type Choice = { box: PackingBox; layout: Layout; error?: never } | { box: PackingBox; layout?: never; error: PackingError };
const bad = (code: string, message: string) => ({ error: { code, message } });
const workLimit = 6000;

function expand(items: PlanItem[]): Check<Unit[]> {
  const total = items.reduce((sum, item) => sum + item.quantity, 0);
  if (!total || total > maxUnits) return bad("QUANTITY_LIMIT", "Visual planning supports 1–" + maxUnits + " units in one package. Split large packages or record a manual decision.");
  const units: Unit[] = [];
  for (const item of items) {
    if (!item.measurement) return bad("MEASUREMENT_REQUIRED", item.sku + " needs verified dimensions and mass.");
    for (let unit = 1; unit <= item.quantity; unit++) {
      units.push({ lineId: item.lineId, sku: item.sku, unit, measurement: item.measurement });
    }
  }
  return { data: units };
}

function preflight(units: Unit[], box: PackingBox): Check<{ itemGrams: number; grossGrams: number; sizes: Map<string, Orientation[]> }> {
  if (!box.enabled) return bad("BOX_DISABLED", "This box type is disabled.");
  const itemGrams = units.reduce((sum, item) => sum + item.measurement.massGrams, 0);
  const grossGrams = itemGrams + box.tareGrams + box.paddingGrams;
  if (grossGrams > box.maxGrossGrams) return bad("OVERWEIGHT", "Estimated gross mass " + grossGrams + " g exceeds the " + box.maxGrossGrams + " g capacity.");
  const clearance = box.paddingMm;
  const interior = box.size.map((side) => side - clearance * 2) as Vector;
  const fits = (m: Measurement, value: Orientation) => rotated(m, value).every((side, axis) => side <= interior[axis]);
  const sizes = new Map<string, Orientation[]>();
  for (const { measurement: m, sku, lineId } of units) {
    if (sizes.has(lineId)) continue;
    if (m.fragile && !box.supportsFragile) return bad("FRAGILE", sku + " requires a box approved for fragile products.");
    if (m.minimumPaddingMm > clearance) return bad("PADDING", sku + " requires at least " + m.minimumPaddingMm + " mm of cushioning on each wall.");
    const allowed = permitted(m).filter((value) => fits(m, value));
    if (!allowed.length) {
      return orientations.some((value) => fits(m, value))
        ? bad("ROTATION", sku + " would fit only using an orientation that is prohibited.")
        : bad("OVERSIZED", sku + " is larger than the usable box interior in every orientation.");
    }
    sizes.set(lineId, allowed);
  }
  const itemVolume = units.reduce((sum, unit) => sum + volume(unit.measurement.size), 0);
  if (itemVolume > volume(interior)) return bad("VOLUME", "Combined product volume exceeds the padded interior volume.");
  return { data: { itemGrams, grossGrams, sizes } };
}

const end = (piece: Positioned, axis: number) => piece.at[axis] + piece.size[axis];
const intersects = (a: Positioned, b: Positioned, axis: number) => a.at[axis] < end(b, axis) && b.at[axis] < end(a, axis);
const unstackable = (m: Measurement) => m.fragile || m.noTopLoad;

function geometryIssue(piece: Placed, others: Placed[], box: PackingBox): PackingError | null {
  const pad = box.paddingMm;
  if (axes.some((axis) => piece.at[axis] < pad || end(piece, axis) > box.size[axis] - pad)) {
    return { code: "OUT_OF_BOUNDS", message: "A unit crosses the box interior or its wall cushioning." };
  }
  let supported = piece.at[2] === pad;
  for (const other of others) {
    if (!intersects(piece, other, 0) || !intersects(piece, other, 1)) continue;
    if (intersects(piece, other, 2)) return { code: "OVERLAP", message: "Two product units overlap." };
    if ((unstackable(other.measurement) && end(other, 2) <= piece.at[2]) ||
        (unstackable(piece.measurement) && end(piece, 2) <= other.at[2])) {
      return { code: "TOP_LOAD", message: "A product that prohibits top loading has another unit above its footprint." };
    }
    if (end(other, 2) === piece.at[2] && piece.at[0] >= other.at[0] && piece.at[1] >= other.at[1] &&
        end(piece, 0) <= end(other, 0) && end(piece, 1) <= end(other, 1)) supported = true;
  }
  return supported ? null : { code: "UNSUPPORTED", message: "Each unit must rest on the padded base or on one unit that supports its entire footprint." };
}

export function validateLayout(items: PlanItem[], box: PackingBox, placements: Placement[]): Check<Layout> {
  const expanded = expand(items);
  if (expanded.error) return expanded;
  const units = expanded.data;
  const checks = preflight(units, box);
  if (checks.error) return checks;
  if (placements.length !== units.length) return bad("UNIT_COUNT", "Include exactly one placement per package unit.");
  const expected = new Map(units.map((unit) => [key(unit.lineId, unit.unit), unit]));
  const placed: Placed[] = [];
  for (const entry of placements) {
    const id = key(entry.lineId, entry.unit);
    const unit = expected.get(id);
    if (!unit) return bad("UNIT_COUNT", "A placement refers to a duplicate or unknown package unit.");
    expected.delete(id);
    if (!checks.data.sizes.get(entry.lineId)?.includes(entry.orientation)) return bad("ROTATION", unit.sku + " cannot be placed in the selected orientation.");
    if (entry.at.some((axis) => !Number.isInteger(axis))) return bad("OUT_OF_BOUNDS", "Placement coordinates must be whole millimeters.");
    placed.push({ ...entry, size: rotated(unit.measurement, entry.orientation), measurement: unit.measurement });
  }
  for (const piece of placed) {
    const issue = geometryIssue(piece, placed.filter((other) => other !== piece), box);
    if (issue) return { error: issue };
  }
  const { itemGrams, grossGrams } = checks.data;
  return { data: { placements: placed.map(({ lineId, unit, orientation, at, size }) => ({ lineId, unit, orientation, at, size })),
    metrics: {
      itemGrams, grossGrams,
      volumePercent: percent(placed.reduce((sum, entry) => sum + volume(entry.size), 0), volume(box.size)),
      weightPercent: percent(grossGrams, box.maxGrossGrams),
    },
  } };
}

function attempt(units: Unit[], box: PackingBox, byLine: Map<string, Orientation[]>, budget: { left: number }) {
  const pad = box.paddingMm;
  const points = new Map<string, Vector>();
  const add = (at: Vector) => {
    if (at.every((value, axis) => value < box.size[axis] - pad)) points.set(at.join(","), at);
  };
  add([pad, pad, pad]);
  const filled: Placed[] = [];
  for (const unit of units) {
    let next: Placed | undefined;
    const candidates = [...points.values()].sort((a, b) => a[2] - b[2] || a[1] - b[1] || a[0] - b[0]);
    const choices = byLine.get(unit.lineId)!.map((value) => ({ orientation: value, size: rotated(unit.measurement, value) }));
    choices.sort((a, b) => a.size[2] - b.size[2] || b.size[0] - a.size[0] || byText(a.orientation, b.orientation));
    search: for (const at of candidates) {
      for (const choice of choices) {
        if (--budget.left < 0) return null;
        const proposed = { ...unit, ...choice, at };
        if (!geometryIssue(proposed, filled, box)) { next = proposed; break search; }
      }
    }
    if (!next) return null;
    filled.push(next);
    const [x, y, z] = next.at;
    add([end(next, 0), y, z]);
    add([x, end(next, 1), z]);
    add([end(next, 0), pad, z]);
    add([pad, end(next, 1), z]);
    if (!unstackable(next.measurement)) add([x, y, end(next, 2)]);
    points.delete(next.at.join(","));
  }
  return filled.map(({ lineId, unit, at, orientation }) => ({ lineId, unit, at, orientation }));
}

export function recommendLayouts(items: PlanItem[], boxes: PackingBox[]) {
  const expanded = expand(items);
  if (expanded.error) return { choices: [] as Choice[], error: expanded.error };
  if (boxes.length > maxBoxes) return { choices: [] as Choice[], error: bad("BOX_LIMIT", "Enable at most " + maxBoxes + " box types in this warehouse.").error };
  const sortStable = (a: Unit, b: Unit) => byText(a.sku, b.sku) || byText(a.lineId, b.lineId) || a.unit - b.unit;
  const byVolume = (a: Unit, b: Unit) => volume(b.measurement.size) - volume(a.measurement.size) || sortStable(a, b);
  const orders = [
    [...expanded.data].sort(byVolume),
    [...expanded.data].sort((a, b) => Number(unstackable(a.measurement)) - Number(unstackable(b.measurement)) ||
      Math.max(...b.measurement.size) - Math.max(...a.measurement.size) || byVolume(a, b)),
  ];
  const sorted = [...boxes].sort((a, b) => volume(a.size) - volume(b.size) || a.tareGrams - b.tareGrams || byText(a.id, b.id));
  const choices: Choice[] = sorted.map((box) => {
    const checks = preflight(expanded.data, box);
    if (checks.error) return { box, error: checks.error };
    const budget = { left: workLimit };
    for (const units of orders) {
      const trial = attempt(units, box, checks.data.sizes, budget);
      if (trial) {
        const validated = validateLayout(items, box, trial);
        if (validated.data) return { box, layout: validated.data };
      }
      if (budget.left < 0) return { box, ...bad("SEARCH_LIMIT", "The bounded search stopped. Try a larger box or a verified manual layout.") };
    }
    return { box, ...bad("NO_ARRANGEMENT", "The heuristic found no supported, non-overlapping arrangement. A different arrangement may still fit.") };
  });
  return { choices, error: null };
}
