/**
 * GU1 wiring (lane B2): the wizard's assembly minimum comes from the same
 * overlap policy the primer design used. The Advanced 20 is the detection
 * threshold for direct/user-authored homology only, never a second default
 * that silently overrides a designed junction.
 *
 * Every product length below is a plain arithmetic oracle on the fixture:
 * a circular join of a 600 and a 180 bp fragment loses one overlap per join,
 * so 15 bp joins give 750 bp and 20 bp joins give 740 bp.
 */
import { describe, expect, it } from "vitest";

import {
  assemblyScienceEngine,
  runAssembly,
  type AssemblyPrimerPairView,
} from "../../src/renderer/src/assembly-model";
import {
  type AssemblySettings,
  DEFAULT_ASSEMBLY_SETTINGS,
  readAssemblySettings,
} from "../../src/shared/ipc";
import { assemblyMinimumOf } from "../../src/renderer/src/assembly-readiness";
import {
  assemblySettingsAfterAssemble,
  assemblyWizardSeedOf,
} from "../../src/renderer/src/components/assembly/assembly-settings";
import { vectorOverlapsOf } from "../../src/renderer/src/components/assembly/assembly-derivations";
import { runPreconditionRefusal } from "../../src/renderer/src/components/assembly/assembly-refusals";
import {
  requestOverlappingDesign,
  runOptions,
} from "../../src/renderer/src/components/assembly/assembly-wizard-actions";
import type {
  FragmentRow,
  PrimerChoice,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import type { VectorPlanRequest } from "../../src/renderer/src/assembly-wizard-model";

const C15 = "ACGTTGCAACGTTGC";
const S15 = "GGACTTGCAGTCATG";
const C20 = "ACGTTGCAACGTTGCACGTA";
const S20 = "GGACTTGCAGTCATGGCCTG";

function middle(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    residues += "ACGT".charAt((state >>> 16) & 3);
  }
  return residues;
}

const FRAG_600_15 = C15 + middle(570, 0x6000_0001) + S15;
const FRAG_180_15 = S15 + middle(150, 0x1800_0002) + C15;
const FRAG_600_20 = C20 + middle(560, 0x6000_0003) + S20;
const FRAG_180_20 = S20 + middle(140, 0x1800_0004) + C20;

function draftsOf(...fragments: string[]) {
  return fragments.map((residues, index) => ({
    key: `frag-${String(index)}`,
    name: `Fragment ${String(index + 1)}`,
    residues,
    topology: "linear" as const,
  }));
}

async function assembleAt(minimum: number, fragments: readonly string[]) {
  const options = runOptions({
    isGoldenGate: false,
    enzyme: "BsaI",
    overlapMinimum: minimum,
    productTopology: "circular",
  });
  const outcome = await runAssembly(
    assemblyScienceEngine(),
    "gibson",
    draftsOf(...fragments),
    options,
  );
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.products;
}

/** A row that carries a designed pair, as the helper's structural input. */
/** The row shape `assemblyMinimumOf` reads, named without exporting it. */
type DesignedOverlapRow = Parameters<typeof assemblyMinimumOf>[1][number];

function designedRow(): DesignedOverlapRow {
  return { sourceMode: "template", design: { amplicon: null } };
}

/** A direct row carries no designed overlap. */
function directRow(): DesignedOverlapRow {
  return { sourceMode: "direct", design: null };
}

function baseChoice(overrides: Partial<PrimerChoice> = {}): PrimerChoice {
  return {
    targetTmCelsius: 60,
    overlapTmTarget: 50,
    overlapMode: "tm",
    overlapWindow: { min: 15, max: 25, target: 20 },
    circularAssembly: true,
    amplifyVector: false,
    phosphorylate5Prime: false,
    ...overrides,
  };
}

/** A full fragment row with one informational tail length for the readiness view. */
function rowWithTail(name: string, tail: string): FragmentRow {
  const pair = {
    forward: { tail },
    reverse: { tail },
  } as unknown as AssemblyPrimerPairView;
  return {
    rowKey: name,
    kind: "pasted",
    documentId: "",
    name,
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "template",
    design: {
      pair,
      amplicon: null,
      origin: "designed",
      refusal: null,
      circularAssembly: true,
    },
  };
}

describe("assembly minimum wiring", () => {
  it("derives 15 from a 15/15 range design and assembles the 750 bp circle", async () => {
    // ARRANGE
    const choice = baseChoice({ overlapWindow: { min: 15, max: 15, target: 15 } });
    // ACT
    const minimum = assemblyMinimumOf(choice, [designedRow()], "999");
    const products = await assembleAt(minimum.minimum, [FRAG_600_15, FRAG_180_15]);
    // ASSERT
    expect(minimum).toEqual({ minimum: 15, source: "design", valid: true });
    expect(products).toHaveLength(1);
    expect(products[0]?.length).toBe(750);
    expect(products[0]?.topology).toBe("circular");
  });

  it("honors an explicit fixed 20 and assembles the 740 bp circle", async () => {
    // ARRANGE
    const choice = baseChoice({ overlapMode: "fixed40", fixedOverlapLength: 20 });
    // ACT
    const minimum = assemblyMinimumOf(choice, [designedRow()], "8");
    const products = await assembleAt(minimum.minimum, [FRAG_600_20, FRAG_180_20]);
    // ASSERT
    expect(minimum).toEqual({ minimum: 20, source: "design", valid: true });
    expect(products).toHaveLength(1);
    expect(products[0]?.length).toBe(740);
  });

  it("keeps the Advanced detection threshold for all-direct work and says so", () => {
    // ARRANGE: the 15/25 design window is irrelevant when nothing was designed.
    const choice = baseChoice();
    // ACT / ASSERT
    expect(assemblyMinimumOf(choice, [directRow()], "32")).toEqual({
      minimum: 32,
      source: "advanced",
      valid: true,
    });
    expect(assemblyMinimumOf(choice, [], "not-a-number")).toEqual({
      minimum: Number.NaN,
      source: "advanced",
      valid: false,
    });
  });

  it("prefers the dialog's edited range over the mode fallback", async () => {
    // ARRANGE: two 200 bp pasted fragments with exact 30 bp terminal homology.
    const LEFT30 = "GATCCTAGGCTAACGTTCAGGATCCGTAAC";
    const RIGHT30 = "TTGACCGTAGGCTTACGATCGGATCCAAGT";
    const A30 = `${LEFT30}${middle(140, 0x3030_0001)}${RIGHT30}`;
    const B30 = `${RIGHT30}${middle(140, 0x3030_0002)}${LEFT30}`;
    const rows: readonly FragmentRow[] = [
      {
        rowKey: "a",
        kind: "pasted",
        documentId: "",
        name: "A",
        pastedResidues: A30,
        region: "whole",
        selection: null,
        orientation: "+",
        sourceMode: "template",
        design: null,
      },
      {
        rowKey: "b",
        kind: "pasted",
        documentId: "",
        name: "B",
        pastedResidues: B30,
        region: "whole",
        selection: null,
        orientation: "+",
        sourceMode: "template",
        design: null,
      },
    ];
    const noVector: VectorPlanRequest = {
      source: null,
      region: "whole",
      selection: null,
      position: null,
      linearise: false,
      orientation: "+",
    };
    // ACT: the choice carries the user's 30/30 window; the mode row is 15/25.
    const outcome = await requestOverlappingDesign({
      vectorFree: true,
      vectorRequest: noVector,
      rows,
      documents: [],
      selectionFor: () => null,
      choice: baseChoice({ overlapWindow: { min: 30, max: 30, target: 30 } }),
      overlapWindow: { min: 15, max: 25, target: 20 },
    });
    // ASSERT
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(
      outcome.pairs.flatMap((pair) => [pair.forward.tail.length, pair.reverse.tail.length]),
    ).toEqual([30, 30, 30, 30]);
  });

  it("keeps a short per-tail readout informational once a product exists", () => {
    // ARRANGE: a 15 bp designed tail against a 20 bp policy minimum.
    const rows = [rowWithTail("insert", "A".repeat(15))];
    // ACT
    const beforeProduct = vectorOverlapsOf({ rows, circularOnly: true, minimum: 20 });
    const afterProduct = vectorOverlapsOf({
      rows,
      circularOnly: true,
      minimum: 20,
      hasProduct: true,
    });
    // ASSERT: the pre-science check reports the shortfall; the verified junction
    // (not one tail) owns validity once the science published a product.
    expect(beforeProduct[0]?.valid).toBe(false);
    expect(beforeProduct[0]?.detail).toContain("minimum 20");
    expect(afterProduct[0]?.valid).toBe(true);
    expect(afterProduct[0]?.detail).toContain("15 bp");
  });
});

describe("settings round-trip of the overlap request", () => {
  it("seeds and writes all four editable overlap fields", () => {
    // ARRANGE
    const stored: AssemblySettings = {
      ...DEFAULT_ASSEMBLY_SETTINGS,
      fixedOverlapLength: 55,
      overlapLengthMin: 18,
      overlapLengthMax: 28,
      overlapLengthTarget: 24,
    };
    // ACT
    const seed = assemblyWizardSeedOf(stored, "gibson");
    const written = assemblySettingsAfterAssemble(DEFAULT_ASSEMBLY_SETTINGS, {
      ...baseChoice(seed),
      ...(seed.overlapWindow === undefined ? {} : { overlapWindow: seed.overlapWindow }),
    });
    // ASSERT
    expect(seed.fixedOverlapLength).toBe(55);
    expect(seed.overlapWindow).toEqual({ min: 18, max: 28, target: 24 });
    expect(written.fixedOverlapLength).toBe(55);
    expect(written.overlapLengthMin).toBe(18);
    expect(written.overlapLengthMax).toBe(28);
    expect(written.overlapLengthTarget).toBe(24);
  });

  it("loads an older group with the documented overlap defaults", () => {
    // ARRANGE: the four GP13-1 members and no editable overlap fields.
    const read = readAssemblySettings({
      targetTmCelsius: 60,
      overlapTmTarget: 50,
      overlapMode: "tm",
      keepOpenAfterAssemble: false,
    });
    // ACT / ASSERT
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const seed = assemblyWizardSeedOf(read.assembly, "gibson");
    expect(seed.fixedOverlapLength).toBe(40);
    expect(seed.overlapWindow).toEqual({ min: 15, max: 25, target: 20 });
  });

  it("retains the other mode's numbers when the overlap mode is toggled", () => {
    // ARRANGE
    const seed = assemblyWizardSeedOf(DEFAULT_ASSEMBLY_SETTINGS, "gibson");
    const range = baseChoice(seed);
    // ACT: a toggle changes only the mode tag; both number sets stay held.
    const fixed = { ...range, overlapMode: "fixed40" as const };
    // ASSERT
    expect(fixed.overlapWindow).toEqual(range.overlapWindow);
    expect(fixed.fixedOverlapLength).toBe(40);
    expect(assemblyMinimumOf(fixed, [designedRow()], "999")).toEqual({
      minimum: 40,
      source: "design",
      valid: true,
    });
    const backToRange = { ...fixed, overlapMode: "tm" as const };
    expect(assemblyMinimumOf(backToRange, [designedRow()], "999")).toEqual({
      minimum: 15,
      source: "design",
      valid: true,
    });
  });
});

describe("direct-homology detection threshold", () => {
  it("refuses a blank Advanced threshold when no design supplies the minimum", () => {
    // ARRANGE: a direct-only plan keeps the explicitly labelled threshold.
    const choice = baseChoice(assemblyWizardSeedOf(DEFAULT_ASSEMBLY_SETTINGS, "gibson"));
    // ACT
    const blank = assemblyMinimumOf(choice, [], "");
    const restored = assemblyMinimumOf(choice, [], "20");
    // ASSERT: the blank value is an invalid request, not a silent 20.
    expect(blank).toEqual({ minimum: Number.NaN, source: "advanced", valid: false });
    expect(restored).toEqual({ minimum: 20, source: "advanced", valid: true });
    expect(
      runPreconditionRefusal({
        isTerminalHomology: true,
        vectorRequiresPcr: false,
        hasVectorDesign: true,
        isGoldenGate: false,
        overlapValid: blank.valid,
        overlapText: "",
      }),
    ).toMatchObject({ code: "assembly.wizard.overlap-invalid" });
  });
});
