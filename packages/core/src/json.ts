/**
 * JSON-only value contract for SlapGene core metadata and science payloads.
 *
 * Core never stores `Date`, functions, `undefined`, symbols, bigints, class
 * instances, `NaN` or `Infinity`. Validation rejects them so a document can
 * always cross a process boundary with `JSON.stringify`/`JSON.parse`.
 */
import * as z from "zod";

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type JsonObject = { readonly [key: string]: JsonValue };

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema).readonly(),
    z.record(z.string(), jsonValueSchema).readonly(),
  ]),
);

export const jsonObjectSchema: z.ZodType<JsonObject> = z
  .record(z.string(), jsonValueSchema)
  .readonly();

interface JsonResourceLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxStringLength: number;
}

/**
 * Version 1 finite resource bounds. They are deliberately larger than any
 * plasmid or cloned construct in the migration ledger while still bounding an
 * untrusted payload before structural validation runs. These are validation
 * policy, not product maxima; larger payloads require a versioned,
 * caller-configurable limit policy.
 */
const JSON_RESOURCE_LIMITS: JsonResourceLimits = Object.freeze({
  maxDepth: 64,
  maxNodes: 1_000_000,
  maxStringLength: 5_000_000,
});

interface JsonResourceIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

interface VisitFrame {
  readonly kind: "visit";
  readonly value: unknown;
  readonly path: string;
  readonly depth: number;
}

interface LeaveFrame {
  readonly kind: "leave";
  readonly value: object;
}

type Frame = VisitFrame | LeaveFrame;

const IDENTIFIER_PATH = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

export function formatPath(segments: readonly PropertyKey[]): string {
  let path = "$";
  for (const segment of segments) {
    if (typeof segment === "number") {
      path += `[${String(segment)}]`;
    } else if (typeof segment === "string" && IDENTIFIER_PATH.test(segment)) {
      path += `.${segment}`;
    } else {
      path += `[${JSON.stringify(String(segment))}]`;
    }
  }
  return path;
}

function childPath(base: string, key: string): string {
  return IDENTIFIER_PATH.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;
}

/**
 * Leave-shaped issues for values that carry no children: strings over the
 * length bound, non-finite numbers, and types JSON cannot represent at all.
 */
function scalarIssue(
  value: unknown,
  path: string,
  limits: JsonResourceLimits,
): JsonResourceIssue | null {
  if (typeof value === "string") {
    if (value.length <= limits.maxStringLength) {
      return null;
    }
    return {
      code: "json.string-too-long",
      path,
      message: `String length ${String(value.length)} exceeds the ${String(limits.maxStringLength)} character bound`,
    };
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) {
      return null;
    }
    return {
      code: "json.non-finite-number",
      path,
      message: "JSON numbers must be finite; NaN and Infinity are not serializable",
    };
  }
  if (value === null || typeof value === "boolean") {
    return null;
  }
  return {
    code: "json.unsupported-type",
    path,
    message: `Value of type ${typeof value} is not JSON-serializable`,
  };
}

/** First reason an object still waiting to be expanded cannot be walked. */
function objectBlocker(
  current: object,
  frame: VisitFrame,
  active: ReadonlySet<object>,
  limits: JsonResourceLimits,
): JsonResourceIssue | null {
  if (active.has(current)) {
    return {
      code: "json.cycle",
      path: frame.path,
      message: "Cyclic references cannot be serialized as JSON",
    };
  }
  if (frame.depth > limits.maxDepth) {
    return {
      code: "json.too-deep",
      path: frame.path,
      message: `JSON nesting at depth ${String(frame.depth)} exceeds the ${String(limits.maxDepth)} level bound`,
    };
  }
  if (Array.isArray(current)) {
    return null;
  }
  const prototype: unknown = Object.getPrototypeOf(current);
  if (prototype === Object.prototype || prototype === null) {
    return null;
  }
  return {
    code: "json.unsupported-type",
    path: frame.path,
    message: "Only plain objects and arrays are JSON-serializable",
  };
}

function pushChildren(
  current: object,
  frame: VisitFrame,
  stack: Frame[],
  active: Set<object>,
  issues: JsonResourceIssue[],
  limits: JsonResourceLimits,
): void {
  active.add(current);
  stack.push({ kind: "leave", value: current });
  if (Array.isArray(current)) {
    pushArrayVisits(current, frame, stack);
    return;
  }
  pushObjectVisits(current as Record<string, unknown>, frame, stack, issues, limits);
}

function pushArrayVisits(array: readonly unknown[], frame: VisitFrame, stack: Frame[]): void {
  for (let index = array.length - 1; index >= 0; index -= 1) {
    stack.push({
      kind: "visit",
      value: array[index],
      path: `${frame.path}[${String(index)}]`,
      depth: frame.depth + 1,
    });
  }
}

function pushObjectVisits(
  record: Record<string, unknown>,
  frame: VisitFrame,
  stack: Frame[],
  issues: JsonResourceIssue[],
  limits: JsonResourceLimits,
): void {
  for (const key of Object.keys(record).reverse()) {
    // Zod deliberately strips __proto__ from record output to avoid changing
    // the result prototype. Diagnose it here instead of losing the key.
    if (key === "__proto__") {
      issues.push({
        code: "json.unsupported-key",
        path: childPath(frame.path, key),
        message: 'Object key "__proto__" cannot be preserved safely through JSON object validation',
      });
      continue;
    }
    if (key.length > limits.maxStringLength) {
      issues.push({
        code: "json.string-too-long",
        path: childPath(frame.path, key),
        message: "Object key exceeds the string resource bound",
      });
    }
    stack.push({
      kind: "visit",
      value: record[key],
      path: childPath(frame.path, key),
      depth: frame.depth + 1,
    });
  }
}
/**
 * Reject values that cannot round-trip through JSON or that exceed the v1
 * resource budget. This runs before schema parsing so cycles cannot recurse
 * through a lazy schema.
 */
export function checkJsonResourceBounds(
  value: unknown,
  limits: JsonResourceLimits = JSON_RESOURCE_LIMITS,
): readonly JsonResourceIssue[] {
  const issues: JsonResourceIssue[] = [];
  const active = new Set<object>();
  const stack: Frame[] = [{ kind: "visit", value, path: "$", depth: 0 }];
  let nodes = 0;

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) {
      break;
    }
    if (frame.kind === "leave") {
      active.delete(frame.value);
      continue;
    }

    nodes += 1;
    if (nodes > limits.maxNodes) {
      issues.push({
        code: "json.too-many-nodes",
        path: frame.path,
        message: `JSON value exceeds the ${String(limits.maxNodes)} node resource bound`,
      });
      break;
    }

    const current = frame.value;
    if (current === null || typeof current !== "object") {
      const issue = scalarIssue(current, frame.path, limits);
      if (issue !== null) {
        issues.push(issue);
      }
      continue;
    }
    const blocked = objectBlocker(current, frame, active, limits);
    if (blocked !== null) {
      issues.push(blocked);
      continue;
    }
    pushChildren(current, frame, stack, active, issues, limits);
  }

  return issues;
}
