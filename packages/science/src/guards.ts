/**
 * Minimal JSON guards for the science contract.
 *
 * The package deliberately adds no runtime dependency: core already owns JSON
 * validation for envelopes, and these guards only narrow value-only payloads
 * that are validated by each operation spec. Values are JSON-only by contract.
 */
import type { JsonValue } from "@slapgene/core";

export type JsonObjectView = { readonly [key: string]: JsonValue };

export function isJsonObject(value: JsonValue | undefined): value is JsonObjectView {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) {
    return true;
  }
  switch (typeof value) {
    case "string":
    case "boolean":
      return true;
    case "number":
      return Number.isFinite(value);
    case "object": {
      if (Array.isArray(value)) {
        return value.every((entry) => isJsonValue(entry as unknown));
      }
      const prototype: unknown = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        return false;
      }
      return Object.values(value as Record<string, unknown>).every((entry) => isJsonValue(entry));
    }
    default:
      return false;
  }
}

export function isString(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

export function isBoolean(value: JsonValue | undefined): value is boolean {
  return typeof value === "boolean";
}

export function isFiniteNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isInteger(value: JsonValue | undefined): value is number {
  return isFiniteNumber(value) && Number.isInteger(value);
}

export function isIntegerInRange(
  value: JsonValue | undefined,
  minimum: number,
  maximum: number,
): value is number {
  return isInteger(value) && value >= minimum && value <= maximum;
}

export function isNonEmptyString(value: JsonValue | undefined): value is string {
  return isString(value) && value.length > 0;
}

export function readKey(object: JsonObjectView, key: string): JsonValue | undefined {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

export function hasExactKeys(object: JsonObjectView, keys: readonly string[]): boolean {
  const actual = Object.keys(object);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(object, key));
}

/** Required keys must be present, and no key outside required-plus-optional may appear. */
export function hasOnlyKeys(
  object: JsonObjectView,
  required: readonly string[],
  optional: readonly string[],
): boolean {
  return (
    required.every((key) => Object.hasOwn(object, key)) &&
    Object.keys(object).every((key) => required.includes(key) || optional.includes(key))
  );
}

export function isArrayOf<T extends JsonValue>(
  value: JsonValue,
  guard: (entry: JsonValue) => entry is T,
): value is readonly T[] {
  return Array.isArray(value) && value.every((entry) => guard(entry as JsonValue));
}
