/**
 * GP1: a requested annealing target reaches source-template design.
 *
 * The science already resolves `targetTmCelsius ?? 60`; these tests pin that a
 * 56 °C or 64 °C request changes the achieved annealing Tm on both the vector
 * and insert paths, and that a pair which cannot hit the window reports
 * `bestEffort`. The fixtures are labelled synthetic molecules; the real
 * `.dna` files are not in this checkout.
 *
 * Achieved values are asserted as a window plus a direction, never as a magic
 * float: the designer is free to change a candidate length, but it must move
 * towards the request and stay exact when an exact candidate exists.
 */
import { describe, expect, it } from "vitest";

import { expectedInsertPcrProduct, planGibsonVectorPcr, planInsertPcr } from "../src/index.js";
import {
  SYNTHETIC_INSERT,
  SYNTHETIC_VECTOR,
  SYNTHETIC_VECTOR_REMOVED,
} from "./fixtures/gibson-prep/synthetic.js";

const TM_WINDOW = 2;
const DEFAULT_TARGET = 60;

/** The vector's kept arc, independently: [796, 2445) then [0, 88). */
const VECTOR_BACKBONE = `${SYNTHETIC_VECTOR.slice(796)}${SYNTHETIC_VECTOR.slice(0, 88)}`;

/** A balanced insert region, chosen so the 56/60/64 runs pick different arms. */
const BALANCED_REGION = { start: 600, end: 1100 } as const;
/** The insert's original region, whose forward edge is GC-rich on purpose. */
const GC_RICH_REGION = { start: 300, end: 1950 } as const;

function withinWindow(achieved: number, target: number): boolean {
  return Math.abs(achieved - target) <= TM_WINDOW + 0.001;
}

function vectorPlan(targetTmCelsius?: number) {
  const outcome = planGibsonVectorPcr({
    template: { residues: SYNTHETIC_VECTOR, topology: "circular" },
    removed: SYNTHETIC_VECTOR_REMOVED,
    retained: VECTOR_BACKBONE,
    ...(targetTmCelsius === undefined ? {} : { targetTmCelsius }),
  });
  if (!outcome.ok)
    throw new Error(`Expected a vector plan, got ${outcome.code}: ${outcome.message}`);
  return outcome.plan;
}

function insertPlan(
  region: { readonly start: number; readonly end: number },
  targetTmCelsius?: number,
) {
  const source = SYNTHETIC_INSERT.slice(region.start, region.end);
  const outcome = planInsertPcr({
    template: { residues: SYNTHETIC_INSERT, topology: "linear" },
    region,
    orientation: "+",
    forwardTail: "",
    reverseTail: "",
    expected: expectedInsertPcrProduct(source, "+", "", ""),
    ...(targetTmCelsius === undefined ? {} : { targetTmCelsius }),
  });
  if (!outcome.ok)
    throw new Error(`Expected an insert plan, got ${outcome.code}: ${outcome.message}`);
  return outcome.plan;
}

describe("planGibsonVectorPcr honors the requested annealing target", () => {
  const cold = vectorPlan(56);
  const standard = vectorPlan(DEFAULT_TARGET);
  const hot = vectorPlan(64);

  it("lands both arms inside the 56 °C window and reports an exact design", () => {
    expect(withinWindow(cold.forward.tmCelsius, 56)).toBe(true);
    expect(withinWindow(cold.reverse.tmCelsius, 56)).toBe(true);
    expect(cold.bestEffort).toBe(false);
  });

  it("lands both arms inside the default 60 °C window when no target is requested", () => {
    const unspecified = vectorPlan();
    expect(unspecified.forward.tmCelsius).toBeCloseTo(standard.forward.tmCelsius, 6);
    expect(unspecified.reverse.tmCelsius).toBeCloseTo(standard.reverse.tmCelsius, 6);
    expect(unspecified.bestEffort).toBe(standard.bestEffort);
    expect(withinWindow(standard.forward.tmCelsius, DEFAULT_TARGET)).toBe(true);
    expect(withinWindow(standard.reverse.tmCelsius, DEFAULT_TARGET)).toBe(true);
    expect(standard.bestEffort).toBe(false);
  });

  it("moves the achieved annealing Tm in the requested direction", () => {
    expect(cold.forward.tmCelsius).toBeLessThan(standard.forward.tmCelsius - 0.5);
    expect(cold.reverse.tmCelsius).toBeLessThan(standard.reverse.tmCelsius - 0.5);
    expect(hot.forward.tmCelsius).toBeGreaterThan(standard.forward.tmCelsius + 0.5);
    expect(hot.reverse.tmCelsius).toBeGreaterThan(standard.reverse.tmCelsius + 0.5);
  });

  it("names a best-effort fallback when no 64 °C candidate fits the window", () => {
    expect(withinWindow(hot.forward.tmCelsius, 64)).toBe(false);
    expect(withinWindow(hot.reverse.tmCelsius, 64)).toBe(false);
    expect(hot.bestEffort).toBe(true);
  });
});

describe("planInsertPcr honors the requested annealing target", () => {
  const cold = insertPlan(BALANCED_REGION, 56);
  const standard = insertPlan(BALANCED_REGION, DEFAULT_TARGET);
  const hot = insertPlan(BALANCED_REGION, 64);

  it("lands both arms inside each requested window and reports exact designs", () => {
    for (const [plan, target] of [
      [cold, 56],
      [standard, DEFAULT_TARGET],
      [hot, 64],
    ] as const) {
      expect(withinWindow(plan.forward.tmCelsius, target)).toBe(true);
      expect(withinWindow(plan.reverse.tmCelsius, target)).toBe(true);
      expect(plan.bestEffort).toBe(false);
    }
  });

  it("moves the achieved annealing Tm in the requested direction", () => {
    expect(cold.forward.tmCelsius).toBeLessThan(standard.forward.tmCelsius - 0.5);
    expect(cold.reverse.tmCelsius).toBeLessThan(standard.reverse.tmCelsius - 0.5);
    expect(hot.forward.tmCelsius).toBeGreaterThan(standard.forward.tmCelsius + 0.5);
    expect(hot.reverse.tmCelsius).toBeGreaterThan(standard.reverse.tmCelsius + 0.5);
  });

  it("keeps the default 60 °C design when no target is requested", () => {
    const unspecified = insertPlan(BALANCED_REGION);
    expect(unspecified.forward.tmCelsius).toBeCloseTo(standard.forward.tmCelsius, 6);
    expect(unspecified.reverse.tmCelsius).toBeCloseTo(standard.reverse.tmCelsius, 6);
    expect(unspecified.bestEffort).toBe(standard.bestEffort);
  });

  it("names a best-effort fallback when the source has no exact candidate", () => {
    const gcRich = insertPlan(GC_RICH_REGION, DEFAULT_TARGET);
    expect(gcRich.bestEffort).toBe(true);
    expect(withinWindow(gcRich.forward.tmCelsius, DEFAULT_TARGET)).toBe(false);
  });
});
