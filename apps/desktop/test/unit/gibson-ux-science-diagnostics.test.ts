/**
 * GU-A / GU3: candidate-selection facts and one documented bound set.
 *
 * Each fixture forces one cause and the expected Tm/GC values are computed here
 * by slicing and counting the fixture, never by calling the planner. The
 * uniqueness case is a named refusal, not a published primer: no specific pair
 * exists, so the planner must still say which constraint failed and what it saw.
 */
import { planGibsonVectorPcr } from "@slapgene/science";
import * as science from "@slapgene/science";
import { describe, expect, it } from "vitest";

interface SelectionShape {
  readonly kind: string;
  readonly cause: string | null;
  readonly requestedTmCelsius: number;
  readonly achievedTmCelsius: number;
  readonly requestedGcRange: { readonly min: number; readonly max: number };
  readonly achievedGcPercent: number;
}

const selectionOf = (value: object): SelectionShape | undefined =>
  (value as { readonly selection?: SelectionShape }).selection;

function middle(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    residues += "ACGT".charAt((state >>> 16) & 3);
  }
  return residues;
}

function gcPercent(region: string): number {
  return (
    (region.split("").filter((base) => base === "G" || base === "C").length / region.length) * 100
  );
}

const BACKGROUND = middle(300, 0x1234);
/** A non-periodic all-G/C block: GC fails but no three-prime clamp exists. */
const GC_ONLY = "CCGGCCGCGCGCCCGGCGCCGGCCCCCGCGGGGCCGGGGC";
/** A poly-G block: both GC and the 3' clamp fail, and the clamp dominates. */
const POLY_G = "G".repeat(30);
const DUPLICATED = middle(40, 0x99);

function wholeVector(residues: string, targetTmCelsius?: number) {
  return planGibsonVectorPcr({
    template: { residues, topology: "circular" },
    removed: null,
    junction: 0,
    retained: residues,
    ...(targetTmCelsius === undefined ? {} : { targetTmCelsius }),
  });
}

function published(residues: string, targetTmCelsius?: number) {
  const outcome = wholeVector(residues, targetTmCelsius);
  if (!outcome.ok) throw new Error(`Expected a plan, got ${outcome.code}: ${outcome.message}`);
  return outcome.plan;
}

describe("gibson PCR selection reasons", () => {
  it("names a met target with no cause and the achieved values", () => {
    const forward = published(BACKGROUND, 60).forward;
    const selection = selectionOf(forward);
    expect(selection).toEqual({
      kind: "target",
      cause: null,
      requestedTmCelsius: 60,
      achievedTmCelsius: forward.tmCelsius,
      requestedGcRange: { min: 40, max: 60 },
      achievedGcPercent: gcPercent(forward.templateBinding),
    });
  });

  it.each([
    { label: "Tm", residues: BACKGROUND, target: 68, cause: "tm" },
    { label: "GC", residues: GC_ONLY + BACKGROUND, target: 60, cause: "gc" },
    { label: "clamp", residues: POLY_G + BACKGROUND, target: 60, cause: "clamp" },
  ])("names the $label fallback with achieved values", ({ residues, target, cause }) => {
    const plan = published(residues, target);
    const forward = plan.forward;
    expect(plan.bestEffort).toBe(true);
    const selection = selectionOf(forward);
    expect(selection).toBeDefined();
    if (selection === undefined) return;
    expect(selection.kind).toBe("fallback");
    expect(selection.cause).toBe(cause);
    expect(selection.requestedTmCelsius).toBe(target);
    expect(selection.achievedTmCelsius).toBeCloseTo(forward.tmCelsius, 6);
    expect(selection.requestedGcRange).toEqual({ min: 40, max: 60 });
    expect(selection.achievedGcPercent).toBeCloseTo(gcPercent(forward.templateBinding), 6);
  });

  it("names a uniqueness fallback on the repeated-site refusal", () => {
    const outcome = wholeVector(`${DUPLICATED}${BACKGROUND}${DUPLICATED}`);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.primer-not-unique");
    const selection = selectionOf(outcome);
    expect(selection).toBeDefined();
    if (selection === undefined) return;
    expect(selection.kind).toBe("fallback");
    expect(selection.cause).toBe("uniqueness");
    expect(selection.requestedTmCelsius).toBe(60);
    expect(selection.achievedTmCelsius).toBeGreaterThan(0);
    expect(selection.achievedGcPercent).toBeGreaterThanOrEqual(0);
  });
});

describe("one documented science bound set", () => {
  it("publishes the four accepted ranges in one place", () => {
    const limits = (science as unknown as { SCIENCE_PARAMETER_LIMITS?: Record<string, unknown> })
      .SCIENCE_PARAMETER_LIMITS;
    expect(limits).toBeDefined();
    expect(limits?.["targetTmCelsius"]).toEqual({ min: 0, max: 100 });
    expect(limits?.["overlapTmTarget"]).toEqual({ min: 30, max: 80 });
    expect(limits?.["bindingLength"]).toEqual({ min: 18, max: 30 });
    expect(limits?.["overlapLength"]).toEqual({ min: 15, max: 40 });
  });

  it("refuses an annealing target outside the documented range by name", () => {
    const outcome = wholeVector(BACKGROUND, 101);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("science.gibson-pcr.unsupported-target-tm");
  });

  it("refuses a binding window outside the documented range by name", () => {
    const outcome = planGibsonVectorPcr({
      template: { residues: BACKGROUND, topology: "circular" },
      removed: null,
      junction: 0,
      retained: BACKGROUND,
      bindingLengthMin: 31,
      bindingLengthMax: 31,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("science.gibson-pcr.unsupported-binding-length");
  });
});
