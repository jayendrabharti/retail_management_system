import { Decimal } from "@prisma/client/runtime/client";
import { discountTest, feeTest, type FormulaDefinition, type FormulaPurpose, type FormulaTest } from "@/lib/formulas/contracts";

const Exact = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const numericLiteral = /^-?\d{1,10}(\.\d{1,12})?$/;
const intermediateLimit = new Exact("999999999999.999999999999");
type ValueKind = "decimal" | "boolean";
type Value = Decimal | boolean;
const variables = {
  DISCOUNT: { subtotal: "decimal", quantity: "decimal", eligible: "boolean" },
  OVERDUE_FEE: { balance: "decimal", daysOverdue: "decimal", overdue: "boolean", alreadyCharged: "boolean" },
} satisfies Record<FormulaPurpose, Record<string, ValueKind>>;
const operators = {
  "+": ["decimal", "decimal", "decimal"], "-": ["decimal", "decimal", "decimal"],
  "*": ["decimal", "decimal", "decimal"], "/": ["decimal", "decimal", "decimal"],
  min: ["decimal", "decimal", "decimal"], max: ["decimal", "decimal", "decimal"],
  "<": ["decimal", "decimal", "boolean"], "<=": ["decimal", "decimal", "boolean"],
  ">": ["decimal", "decimal", "boolean"], ">=": ["decimal", "decimal", "boolean"],
  "=": ["decimal", "decimal", "boolean"],
  and: ["boolean", "boolean", "boolean"], or: ["boolean", "boolean", "boolean"], not: ["boolean", "boolean"],
} as const;
type Operator = keyof typeof operators | "if";
type Node =
  | { type: ValueKind; value: Value }
  | { type: ValueKind; variable: string }
  | { type: ValueKind; op: Operator; args: Node[] };

export class FormulaError extends Error {
  constructor(message: string) { super(message); this.name = "FormulaError"; }
}

export function compileFormula(purpose: FormulaPurpose, definition: FormulaDefinition) {
  const { expression, feeLimit } = definition;
  if (Buffer.byteLength(expression, "utf8") > 4096) throw new FormulaError("The formula is limited to 4,096 bytes");
  if (purpose === "OVERDUE_FEE" ? !feeLimit || new Exact(feeLimit).lte(0) : feeLimit !== undefined) {
    throw new FormulaError(purpose === "OVERDUE_FEE" ? "Set a positive maximum fee before saving" : "A discount formula does not use a fee limit");
  }
  let input: unknown;
  try { input = JSON.parse(expression); }
  catch { throw new FormulaError("Enter a JSON expression with named inputs and decimal constants in double quotes"); }
  let count = 0;
  const fields: Record<string, ValueKind> = variables[purpose];
  function visit(value: unknown, depth: number): Node {
    if (++count > 64 || depth > 10) throw new FormulaError("Use at most 64 expression nodes and 10 levels of nesting");
    if (typeof value === "boolean") return { value, type: "boolean" };
    if (typeof value === "string") {
      if (Object.hasOwn(fields, value)) return { variable: value, type: fields[value] };
      if (numericLiteral.test(value)) return { value: new Exact(value), type: "decimal" };
      throw new FormulaError("Unknown input or invalid decimal constant");
    }
    if (!Array.isArray(value) || value.length < 2 || value.length > 4 || typeof value[0] !== "string") {
      throw new FormulaError("Use an operator array, a quoted decimal or input name, or true/false");
    }
    const [op, ...args] = value;
    if (op !== "if" && !Object.hasOwn(operators, op)) throw new FormulaError("This operator is not allowed");
    const children = args.map((arg) => visit(arg, depth + 1));
    if (op === "if") {
      if (children.length !== 3 || children[0].type !== "boolean" || children[1].type !== children[2].type) {
        throw new FormulaError("if needs a boolean condition and two branches of the same type");
      }
      return { op, args: children, type: children[1].type };
    }
    const spec = [...operators[op as keyof typeof operators]];
    const type = spec.pop()!;
    if (children.length !== spec.length || children.some((node, index) => node.type !== spec[index])) {
      throw new FormulaError("Incorrect argument types or count for " + op);
    }
    if (op === "/" && "value" in children[1] && typeof children[1].value !== "boolean" && children[1].value.isZero()) {
      throw new FormulaError("Division by zero");
    }
    return { op: op as Operator, args: children, type };
  }
  const root = visit(input, 1);
  if (root.type !== "decimal") throw new FormulaError("A finance formula must return a decimal amount");
  return root;
}

function render(value: Value) {
  return typeof value === "boolean" ? String(value) : value.toFixed();
}

function binary(op: Operator, left: Decimal, right: Decimal): Value {
  switch (op) {
    case "+": return left.plus(right);
    case "-": return left.minus(right);
    case "*": return left.mul(right);
    case "/":
      if (right.isZero()) throw new FormulaError("Division by zero");
      return left.div(right);
    case "min": return left.lte(right) ? left : right;
    case "max": return left.gte(right) ? left : right;
    case "<": return left.lt(right);
    case "<=": return left.lte(right);
    case ">": return left.gt(right);
    case ">=": return left.gte(right);
    case "=": return left.eq(right);
    default: throw new FormulaError("This operator is not allowed");
  }
}

export function calculateFormula(purpose: FormulaPurpose, definition: FormulaDefinition, raw: FormulaTest) {
  const root = compileFormula(purpose, definition);
  const input = purpose === "DISCOUNT" ? discountTest.parse(raw) : feeTest.parse(raw);
  const discount = "subtotal" in input;
  const inputs = discount ? input : { ...input, overdue: input.daysOverdue > 0 };
  const reason = discount ? (!input.eligible ? "Customer or line is not eligible" : null)
    : input.alreadyCharged ? "This invoice was already charged in this period"
    : new Exact(input.balance).isZero() ? "The invoice principal is paid"
    : !input.daysOverdue ? "The invoice is not overdue" : null;
  const steps: string[] = [];
  const environment = new Map<string, Value>(Object.entries(inputs).map(([key, value]) =>
    [key, typeof value === "boolean" ? value : new Exact(value)]));
  function evaluate(node: Node): Value {
    if ("variable" in node) return environment.get(node.variable)!;
    if ("value" in node) return node.value;
    const [first, second, third] = node.args;
    const left = evaluate(first);
    let value: Value;
    switch (node.op) {
      case "if": {
        value = evaluate(left ? second : third);
        steps.push("if " + render(left) + " → " + render(value));
        return value;
      }
      case "and": value = Boolean(left) && Boolean(evaluate(second)); break;
      case "or": value = Boolean(left) || Boolean(evaluate(second)); break;
      case "not": value = !left; break;
      default: {
        const right = evaluate(second) as Decimal;
        value = binary(node.op, left as Decimal, right);
        if (typeof value !== "boolean" && (!value.isFinite() || value.abs().gt(intermediateLimit))) {
          throw new FormulaError("An intermediate value exceeded the numeric limit");
        }
        steps.push(node.op + " (" + render(left) + ", " + render(right) + ") → " + render(value));
        return value;
      }
    }
    steps.push(node.op + " → " + render(value));
    return value;
  }
  const result = reason ? new Exact(0) : evaluate(root) as Decimal;
  const amount = result.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const maximum = new Exact(discount ? input.subtotal : input.balance);
  if (result.lt(0) || result.gt(maximum) || (!discount && result.gt(definition.feeLimit!))) {
    throw new FormulaError(discount ? "The discount must be between zero and the line subtotal"
      : "The fee must be between zero and both the configured limit and unpaid principal");
  }
  return { inputs, raw: result.toFixed(), amount: amount.toFixed(2), reason, steps };
}
