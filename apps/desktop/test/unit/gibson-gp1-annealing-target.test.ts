/**
 * GP1 at the wizard seam: the renderer must hand the requested annealing target
 * and binding window to the science unchanged, and publish the science's
 * `bestEffort` signal rather than a fresh guess.
 *
 * The fixtures are labelled synthetic stand-ins of the user's vector (2,445 bp
 * circular) and insert (2,151 bp linear); the real `.dna` files are not in this
 * checkout. Achieved values are checked as a window and a direction.
 */
import { describe, expect, it } from "vitest";

import { planInsertPcrForRow, planVectorPcr } from "../../src/renderer/src/assembly-pcr-planning";
import {
  planVector,
  type PlannedPart,
  type WizardSourceDocument,
} from "../../src/renderer/src/assembly-wizard-model";
import {
  resolveVectorPreparation,
  type VectorPreparationFacts,
} from "../../src/renderer/src/vector-preparation";

function syntheticDna(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    residues += "ACGT".charAt((state >>> 16) & 3);
  }
  return residues;
}

const TM_WINDOW = 2;

const VECTOR = syntheticDna(2445, 0x5eed_0001);
const REMOVED = { kind: "range", start: 88, end: 796 } as const;
const VECTOR_SOURCE: WizardSourceDocument = {
  documentId: "doc-vector",
  name: "pIDMv5K-J23100-aeBlue-B1006 (synthetic stand-in)",
  residues: VECTOR,
  topology: "circular",
};

const INSERT = syntheticDna(2151, 0xbeef_0002);
const INSERT_SOURCE: WizardSourceDocument = {
  documentId: "doc-insert",
  name: "CAGA12-Luc2 (synthetic stand-in)",
  residues: INSERT,
  topology: "linear",
};

/** A balanced region, chosen so the 56/60/64 runs pick different arms. */
const BALANCED = { kind: "range", start: 600, end: 1100 } as const;

function withinWindow(achieved: number, target: number): boolean {
  return Math.abs(achieved - target) <= TM_WINDOW + 0.001;
}

/** A PCR-designed primer always has a Tm; a null would be a different refusal. */
function tmOf(primer: { readonly tmCelsius: number | null }): number {
  if (primer.tmCelsius === null) throw new Error("Expected an annealing Tm for a designed primer");
  return primer.tmCelsius;
}

function facts(): VectorPreparationFacts {
  const outcome = resolveVectorPreparation({
    source: VECTOR_SOURCE,
    selection: REMOVED,
    declared: "replace-region",
    cuts: null,
    position: null,
  });
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.facts;
}

function plannedVector(): PlannedPart {
  const outcome = planVector({
    source: VECTOR_SOURCE,
    region: "whole",
    selection: REMOVED,
    position: null,
    linearise: true,
    orientation: "+",
    linearization: "replace-region",
  });
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.part;
}

function vectorPlan(overrides: {
  readonly targetTmCelsius?: number;
  readonly bindingLengthMin?: number;
  readonly bindingLengthMax?: number;
}) {
  const outcome = planVectorPcr({
    source: VECTOR_SOURCE,
    preparation: facts(),
    planned: plannedVector(),
    ...overrides,
  });
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.plan;
}

function insertPlan(overrides: {
  readonly targetTmCelsius?: number;
  readonly bindingLengthMin?: number;
  readonly bindingLengthMax?: number;
}) {
  const sourceRegion = INSERT.slice(BALANCED.start, BALANCED.end);
  const outcome = planInsertPcrForRow({
    source: INSERT_SOURCE,
    span: BALANCED,
    orientation: "+",
    forwardTail: "",
    reverseTail: "",
    expected: sourceRegion,
    ...overrides,
  });
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.plan;
}

describe("planVectorPcr forwards the requested annealing target", () => {
  it("moves both achieved annealing Tms in the requested direction", () => {
    const cold = vectorPlan({ targetTmCelsius: 56 });
    const standard = vectorPlan({ targetTmCelsius: 60 });
    const hot = vectorPlan({ targetTmCelsius: 64 });
    expect(withinWindow(tmOf(cold.pair.forward), 56)).toBe(true);
    expect(withinWindow(tmOf(cold.pair.reverse), 56)).toBe(true);
    expect(cold.bestEffort).toBe(false);
    expect(tmOf(cold.pair.forward)).toBeLessThan(tmOf(standard.pair.forward) - 0.5);
    expect(tmOf(cold.pair.reverse)).toBeLessThan(tmOf(standard.pair.reverse) - 0.5);
    expect(tmOf(hot.pair.forward)).toBeGreaterThan(tmOf(standard.pair.forward) + 0.5);
    expect(tmOf(hot.pair.reverse)).toBeGreaterThan(tmOf(standard.pair.reverse) + 0.5);
  });

  it("keeps the science's 60 °C default when no target is passed", () => {
    const unspecified = vectorPlan({});
    const standard = vectorPlan({ targetTmCelsius: 60 });
    expect(tmOf(unspecified.pair.forward)).toBeCloseTo(tmOf(standard.pair.forward), 6);
    expect(tmOf(unspecified.pair.reverse)).toBeCloseTo(tmOf(standard.pair.reverse), 6);
    expect(unspecified.bestEffort).toBe(standard.bestEffort);
  });

  it("publishes the science's best-effort fallback at 64 °C", () => {
    const hot = vectorPlan({ targetTmCelsius: 64 });
    expect(withinWindow(tmOf(hot.pair.forward), 64)).toBe(false);
    expect(hot.bestEffort).toBe(true);
  });

  it("forwards the binding window instead of silently using the default lengths", () => {
    const forced = vectorPlan({ targetTmCelsius: 60, bindingLengthMin: 26, bindingLengthMax: 26 });
    expect(forced.pair.forward.bindingRegion.length).toBe(26);
    expect(forced.pair.reverse.bindingRegion.length).toBe(26);
    expect(forced.bestEffort).toBe(true);
  });
});

describe("planInsertPcrForRow forwards the requested annealing target", () => {
  it("moves both achieved annealing Tms in the requested direction", () => {
    const cold = insertPlan({ targetTmCelsius: 56 });
    const standard = insertPlan({ targetTmCelsius: 60 });
    const hot = insertPlan({ targetTmCelsius: 64 });
    for (const [plan, target] of [
      [cold, 56],
      [standard, 60],
      [hot, 64],
    ] as const) {
      expect(withinWindow(tmOf(plan.pair.forward), target)).toBe(true);
      expect(withinWindow(tmOf(plan.pair.reverse), target)).toBe(true);
      expect(plan.bestEffort).toBe(false);
    }
    expect(tmOf(cold.pair.forward)).toBeLessThan(tmOf(standard.pair.forward) - 0.5);
    expect(tmOf(cold.pair.reverse)).toBeLessThan(tmOf(standard.pair.reverse) - 0.5);
    expect(tmOf(hot.pair.forward)).toBeGreaterThan(tmOf(standard.pair.forward) + 0.5);
    expect(tmOf(hot.pair.reverse)).toBeGreaterThan(tmOf(standard.pair.reverse) + 0.5);
  });

  it("keeps the science's 60 °C default when no target is passed", () => {
    const unspecified = insertPlan({});
    const standard = insertPlan({ targetTmCelsius: 60 });
    expect(tmOf(unspecified.pair.forward)).toBeCloseTo(tmOf(standard.pair.forward), 6);
    expect(tmOf(unspecified.pair.reverse)).toBeCloseTo(tmOf(standard.pair.reverse), 6);
    expect(unspecified.bestEffort).toBe(standard.bestEffort);
  });

  it("forwards the binding window instead of silently using the default lengths", () => {
    const forced = insertPlan({ targetTmCelsius: 60, bindingLengthMin: 25, bindingLengthMax: 25 });
    expect(forced.pair.forward.bindingRegion.length).toBe(25);
    expect(forced.pair.reverse.bindingRegion.length).toBe(25);
    expect(forced.bestEffort).toBe(true);
    expect(forced.amplicon.residues).toBe(INSERT.slice(BALANCED.start, BALANCED.end));
  });
});
