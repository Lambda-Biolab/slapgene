import { describe, expect, it } from "vitest";

import type { AssemblyPrimerPairView } from "../../src/renderer/src/assembly-model";
import type {
  FragmentRow,
  RowDesign,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  gibsonFragmentInput,
  vectorPrimersInput,
} from "../../src/renderer/src/components/assembly/assembly-creation";
import type { PlannedPart } from "../../src/renderer/src/assembly-wizard-model";
import type { VectorPrimerDesign } from "../../src/renderer/src/assembly-model";

/**
 * GP1 creation wiring: the dialog's annealing target, the science's achieved
 * Tm and its fallback flag reach the History parameters additively.
 *
 * The science model and serializers are covered by the science lane's tests;
 * this pins that the creation seam actually supplies them.
 */

function primer(name: string, sequence: string, tmCelsius: number | null) {
  return {
    name,
    sequence,
    bindingRegion: sequence,
    tail: "ACGT",
    siteExtension: "",
    overlapLength: 4,
    tmCelsius,
    overlapTmCelsius: 52,
    gcPercent: 50,
    bindingStart: 0,
    bindingEnd: sequence.length,
  };
}

const PAIR: AssemblyPrimerPairView = {
  forward: primer("insert-F", "ACGTACGTACGT", 55.8),
  reverse: primer("insert-R", "TGCATGCATGCA", 54.5),
};

const DESIGN: RowDesign = {
  pair: PAIR,
  amplicon: { residues: "ACGTACGT", length: 8, start: 0, end: 8, sourceLength: 8 },
  origin: "designed",
  refusal: null,
  circularAssembly: true,
  targetTmCelsius: 56,
  bestEffort: false,
};

function row(design: RowDesign | null): FragmentRow {
  return {
    rowKey: "row-1",
    kind: "document",
    documentId: "doc-insert",
    name: "Insert",
    pastedResidues: "",
    region: "selection",
    selection: { kind: "range", start: 0, end: 8 },
    orientation: "+",
    sourceMode: "template",
    design,
  };
}

const PART: PlannedPart = {
  rowKey: "row-1",
  name: "Insert",
  residues: "ACGTACGT",
  topology: "linear",
  orientation: "+",
  origin: 0,
  length: 8,
};

describe("gibsonFragmentInput", () => {
  it("records the requested target, the fallback flag and per-primer achieved Tm", () => {
    const input = gibsonFragmentInput(row(DESIGN), PART, () => []);
    expect(input.targetTmCelsius).toBe(56);
    expect(input.bestEffort).toBe(false);
    expect(input.primers).toEqual({
      forward: { name: "insert-F", sequence: "ACGTACGTACGT", annealingTmCelsius: 55.8 },
      reverse: { name: "insert-R", sequence: "TGCATGCATGCA", annealingTmCelsius: 54.5 },
    });
  });

  it("omits the design facts an edited pair does not know", () => {
    const { targetTmCelsius: _target, bestEffort: _flag, ...designed } = DESIGN;
    const edited: RowDesign = {
      ...designed,
      origin: "edited",
      pair: { forward: primer("f", "ACGT", null), reverse: primer("r", "TGCA", null) },
    };
    const input = gibsonFragmentInput(row(edited), PART, () => []);
    expect(input).not.toHaveProperty("targetTmCelsius");
    expect(input).not.toHaveProperty("bestEffort");
    expect(input.primers).toEqual({
      forward: { name: "f", sequence: "ACGT" },
      reverse: { name: "r", sequence: "TGCA" },
    });
  });
});

describe("vectorPrimersInput", () => {
  const design: VectorPrimerDesign = {
    forward: {
      name: "vector-F",
      sequence: "ACGTACGT",
      bindingStart: 0,
      bindingEnd: 8,
      tmCelsius: 55.81,
      gcPercent: 50,
    },
    reverse: {
      name: "vector-R",
      sequence: "TGCATGCA",
      bindingStart: 0,
      bindingEnd: 8,
      tmCelsius: 54.55,
      gcPercent: 50,
    },
    amplicon: { residues: "ACGT", length: 4 },
    targetTmCelsius: 56,
    bestEffort: true,
  };

  it("records the design's target, fallback flag and both achieved annealing Tm values", () => {
    const input = vectorPrimersInput(design);
    expect(input).toEqual({
      forward: { name: "vector-F", sequence: "ACGTACGT", annealingTmCelsius: 55.81 },
      reverse: { name: "vector-R", sequence: "TGCATGCA", annealingTmCelsius: 54.55 },
      ampliconLength: 4,
      targetTmCelsius: 56,
      bestEffort: true,
    });
  });

  it("omits facts a pair recorded before they existed does not carry", () => {
    const { targetTmCelsius: _target, bestEffort: _flag, ...legacy } = design;
    const input = vectorPrimersInput(legacy);
    expect(input).toEqual({
      forward: { name: "vector-F", sequence: "ACGTACGT", annealingTmCelsius: 55.81 },
      reverse: { name: "vector-R", sequence: "TGCATGCA", annealingTmCelsius: 54.55 },
      ampliconLength: 4,
    });
  });

  it("stays null without a vector pair", () => {
    expect(vectorPrimersInput(null)).toBeNull();
  });
});

describe("ensureVectorPair", () => {
  /**
   * The derivations module reaches the DOM-typed OVE adapter through its
   * workspace model. A computed specifier keeps the node test typecheck from
   * pulling that graph in, while Vitest still executes the real function.
   */
  type VectorPairGate = (args: {
    readonly requiresPcr: boolean;
    readonly amplifyVector: boolean;
    readonly hasVectorDesign: boolean;
    readonly existingTargetTm?: number | null;
    readonly targetTm: number;
    readonly design: (targetTm: number) => Promise<{ readonly ok: boolean }>;
    readonly clearDesign: () => void;
  }) => Promise<{ readonly ok: boolean }>;

  async function vectorPairGate(): Promise<VectorPairGate> {
    const path = "../../src/renderer/src/components/assembly/assembly-derivations";
    const loaded = (await import(path)) as { readonly ensureVectorPair: VectorPairGate };
    return loaded.ensureVectorPair;
  }

  it("redesigns a required vector pair when the requested target changed", async () => {
    const ensureVectorPair = await vectorPairGate();
    const requested: number[] = [];
    const outcome = await ensureVectorPair({
      requiresPcr: true,
      amplifyVector: false,
      hasVectorDesign: true,
      existingTargetTm: 56,
      targetTm: 64,
      design: async (targetTm) => {
        requested.push(targetTm);
        return { ok: true };
      },
      clearDesign: () => undefined,
    });
    expect(outcome.ok).toBe(true);
    expect(requested).toEqual([64]);
  });

  it("keeps a required vector pair already designed at the requested target", async () => {
    const ensureVectorPair = await vectorPairGate();
    let designs = 0;
    const outcome = await ensureVectorPair({
      requiresPcr: true,
      amplifyVector: false,
      hasVectorDesign: true,
      existingTargetTm: 64,
      targetTm: 64,
      design: async () => {
        designs += 1;
        return { ok: true };
      },
      clearDesign: () => undefined,
    });
    expect(outcome.ok).toBe(true);
    expect(designs).toBe(0);
  });

  it("redesigns when an existing pair has no recorded target", async () => {
    const ensureVectorPair = await vectorPairGate();
    let designs = 0;
    const outcome = await ensureVectorPair({
      requiresPcr: true,
      amplifyVector: false,
      hasVectorDesign: true,
      existingTargetTm: null,
      targetTm: 60,
      design: async () => {
        designs += 1;
        return { ok: true };
      },
      clearDesign: () => undefined,
    });
    expect(outcome.ok).toBe(true);
    expect(designs).toBe(1);
  });

  it("designs an optional vector pair only when amplifyVector is requested", async () => {
    const ensureVectorPair = await vectorPairGate();
    const requested: number[] = [];
    const designed = await ensureVectorPair({
      requiresPcr: false,
      amplifyVector: true,
      hasVectorDesign: false,
      targetTm: 56,
      design: async (targetTm) => {
        requested.push(targetTm);
        return { ok: true };
      },
      clearDesign: () => undefined,
    });
    expect(designed.ok).toBe(true);
    expect(requested).toEqual([56]);

    let cleared = 0;
    let designs = 0;
    const kept = await ensureVectorPair({
      requiresPcr: false,
      amplifyVector: false,
      hasVectorDesign: true,
      targetTm: 56,
      design: async () => {
        designs += 1;
        return { ok: true };
      },
      clearDesign: () => {
        cleared += 1;
      },
    });
    expect(kept.ok).toBe(true);
    expect(designs).toBe(0);
    expect(cleared).toBe(1);
  });
});
