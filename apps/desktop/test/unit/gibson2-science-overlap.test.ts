/**
 * Minimum-overlap field validation.
 *
 * The control asks for a base-pair count: only a positive safe integer is
 * acceptable, and every other input names the reason it is rejected.
 */
import { describe, expect, it } from "vitest";

import { parseMinimumOverlap } from "../../src/renderer/src/assembly-overlap";

describe("parseMinimumOverlap", () => {
  it.each([
    { input: "20", value: 20 },
    { input: " 20 ", value: 20 },
    { input: 20, value: 20 },
    { input: "1", value: 1 },
    { input: "40", value: 40 },
  ])("accepts $input as $value", ({ input, value }) => {
    expect(parseMinimumOverlap(input)).toEqual({ ok: true, value });
  });

  it.each([
    { input: "", reason: "blank" },
    { input: "   ", reason: "blank" },
    { input: 0, reason: "not-positive" },
    { input: "0", reason: "not-positive" },
    { input: -1, reason: "not-positive" },
    { input: "-20", reason: "not-positive" },
    { input: 1.5, reason: "not-integer" },
    { input: "20.5", reason: "not-integer" },
    { input: Number.NaN, reason: "not-numeric" },
    { input: "NaN", reason: "not-numeric" },
    { input: "20bp", reason: "not-numeric" },
    { input: Number.POSITIVE_INFINITY, reason: "not-finite" },
    { input: "Infinity", reason: "not-finite" },
    { input: Number.MAX_SAFE_INTEGER + 1, reason: "not-safe-integer" },
    { input: null, reason: "not-numeric" },
  ])("rejects $input as $reason", ({ input, reason }) => {
    const outcome = parseMinimumOverlap(input);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe(reason);
    expect(outcome.code).toBe(
      {
        blank: "assembly.overlap.blank",
        "not-numeric": "assembly.overlap.not-numeric",
        "not-finite": "assembly.overlap.not-finite",
        "not-integer": "assembly.overlap.not-integer",
        "not-positive": "assembly.overlap.not-positive",
        "not-safe-integer": "assembly.overlap.not-safe-integer",
      }[reason],
    );
    expect(outcome.message.length).toBeGreaterThan(0);
  });
});
