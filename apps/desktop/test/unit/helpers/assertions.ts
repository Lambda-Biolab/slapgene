/**
 * Narrowing assertions shared by unit tests.
 *
 * A test that reads a successful result through optional chaining spends one
 * branch per `?.`, which makes a long but linear scenario look deeply nested.
 * These helpers assert the same facts once and hand back the narrowed value, so
 * the rest of the test reads directly and the assertions stay exactly as
 * strict: `assertOk` keeps the `expect(ok).toBe(true)` and `assertDefined` keeps
 * the "must exist" check a `?.` comparison would otherwise only imply.
 */
import { expect } from "vitest";

/** Assert a discriminated result is the success arm and narrow it. */
export function assertOk<T extends { readonly ok: boolean }>(
  value: T,
): asserts value is Extract<T, { readonly ok: true }> {
  expect(value.ok).toBe(true);
}

/** Assert a value is present and narrow it, for array element access. */
export function assertDefined<T>(value: T | null | undefined, label: string): T {
  expect(value, `expected ${label}`).toBeDefined();
  if (value === null || value === undefined) {
    throw new Error(`expected ${label}`);
  }
  return value;
}
