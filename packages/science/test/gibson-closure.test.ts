/**
 * Single-fragment homology closure.
 *
 * `closeSingleFragment` is a pure derivation, not an engine operation: the
 * legacy `assembly_gibson([fragment])` returns the fragment unchanged, so the
 * operations and their golden corpus keep that divergence while this export
 * performs the SnapGene-style closure. These tests pin the unique-repeat rule,
 * the ambiguity refusal, the shared product arithmetic (the closing overlap is
 * counted once), the guards, and that the shipped operation still behaves as
 * before.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  closeSingleFragment,
  createSlapGeneScienceEngine,
  runGibsonAssembly,
  ScienceHandlerRejection,
  type GibsonAssemblyOutput,
} from "../src/index.js";

/** The closure outcome shape; the science module keeps its named types local. */
type SingleFragmentClosureOutcome = ReturnType<typeof closeSingleFragment>;

const ENGINE = createSlapGeneScienceEngine();

/** 20 bp closing repeat. */
const P = "TTGGCCAATTGGCCGTAACC";
/** 6 bp middle unit, kept whole in the product. */
const M = "CCGCGG";
/** 46 bp: one full repeat at each end, so the only terminal match is P. */
const PMP = `${P}${M}${P}`;

/** 10 bp repeat used for the ambiguous case. */
const R = "GCTTAGCGAT";
/** 46 bp: closes through the 20 bp and the 10 bp repeat, so it is ambiguous. */
const RRMRR = `${R}${R}${M}${R}${R}`;

/** 10 bp unit repeated twice: the whole fragment is its own closing overlap. */
const WHOLE_UNIT = "TTGGCCAATT";
const TWO_UNITS = `${WHOLE_UNIT}${WHOLE_UNIT}`;

/** Golden `single-fragment-rejection` fixture: a valid 48 bp non-closing input. */
const NO_REPEAT = "TTGGCCAATTGGCCGTAACCACGTTGCAAACCGGTTAACCAAGGCCTT"; // pragma: allowlist secret

/** The shipped 46/46 two-fragment fixture from `gibson.test.ts`. */
const OVERLAP_A = "TTGGCCAATTGGCCGTAACC";
const OVERLAP_B = "AACCGGTTAACCAAGGCCTT";
const F1 = `${OVERLAP_A}GGGGGG${OVERLAP_B}`;
const F2 = `${OVERLAP_B}CCCCCC${OVERLAP_A}`;

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function expectRefusal(outcome: SingleFragmentClosureOutcome, reason: string): void {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) {
    throw new Error("expected a refusal");
  }
  expect(outcome.code).toBe(`science.fragment-closure.${reason}`);
  expect(outcome.message.length).toBeGreaterThan(0);
}

/** The code of a named handler rejection thrown synchronously. */
function rejectionCode(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) {
      return error.code;
    }
    throw error;
  }
  throw new Error("expected a named handler rejection");
}

async function run(parameters: Record<string, unknown>): Promise<GibsonAssemblyOutput> {
  const request: ScienceRequest = {
    schemaVersion: 1,
    requestId: "gibson-closure-test",
    operation: "gibson-assembly",
    capabilityVersion: "1.0",
    parameters: parameters as ScienceRequest["parameters"],
    inputs: [dna(F1)],
  };
  const result: ScienceResult = await ENGINE.run(request);
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as GibsonAssemblyOutput;
}

function withoutContributions(products: GibsonAssemblyOutput["products"]): readonly {
  readonly residues: string;
  readonly circular: boolean;
  readonly composition: GibsonAssemblyOutput["products"][number]["composition"];
}[] {
  return products.map(({ residues, circular, composition }) => ({
    residues,
    circular,
    composition,
  }));
}

describe("closeSingleFragment", () => {
  it("closes a direct repeat and counts the overlap once", () => {
    const outcome = closeSingleFragment({ residues: PMP, overlap: 20 });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      throw new Error(`unexpected refusal: ${outcome.code}`);
    }
    const product = outcome.product;

    expect(PMP.length).toBe(46);
    expect(product.residues).toBe(`${P}${M}`);
    expect(product.residues).toBe(PMP.slice(0, PMP.length - 20));
    expect(product.residues.length).toBe(26);
    expect(product.circular).toBe(true);
    expect(product.composition).toEqual([{ fragment: 0, orientation: 1 }]);
    expect(product.contributions).toEqual([
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 26,
        productStart: 0,
        productEnd: 26,
      },
    ]);
    // The single junction is the closure: the 20 bp repeat survives once, at the
    // product start, and the fragment is read whole except its 20 bp tail.
    expect(product.terminalJunctions).toEqual([
      {
        left: { fragment: 0, orientation: 1, start: 26, end: 46 },
        right: { fragment: 0, orientation: 1, start: 0, end: 20 },
        sequence: P,
        length: 20,
        closure: true,
        productWindows: [{ start: 0, end: 20 }],
      },
    ]);
  });

  it("refuses a fragment with no terminal repeat", () => {
    expectRefusal(closeSingleFragment({ residues: NO_REPEAT }), "no-closure");
  });

  it("refuses an ambiguous closure instead of selecting one repeat", () => {
    const outcome = closeSingleFragment({ residues: RRMRR, overlap: 10 });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) {
      throw new Error("expected a refusal");
    }
    expect(outcome.code).toBe("science.fragment-closure.ambiguous-closure");
    expect(outcome).not.toHaveProperty("product");
    expect(outcome.message).toContain("20, 10");
  });

  it("does not treat a whole-fragment overlap as a closure", () => {
    // The only candidate length equals the fragment length, which the closure
    // rule excludes, so the repeat cannot swallow the molecule.
    expectRefusal(
      closeSingleFragment({ residues: TWO_UNITS, overlap: TWO_UNITS.length }),
      "no-closure",
    );
  });

  it("names the guard refusals", () => {
    expectRefusal(closeSingleFragment({ residues: "" }), "empty-fragment");

    const nonAcgt = closeSingleFragment({ residues: `${P}N` });
    expect(nonAcgt.ok).toBe(false);
    if (nonAcgt.ok) {
      throw new Error("expected a refusal");
    }
    expect(nonAcgt.code).toBe("science.fragment-closure.non-acgt-residue");
    expect(nonAcgt.message).toContain('"N"');
    expect(nonAcgt.message).toContain("position 20");

    expectRefusal(closeSingleFragment({ residues: PMP, overlap: 0 }), "non-positive-overlap");
  });
});

describe("gibson-assembly regression", () => {
  it("still refuses a single fragment instead of closing it", () => {
    expect(
      rejectionCode(() => runGibsonAssembly({ fragments: [{ residues: F1 }] }, [dna(F1)])),
    ).toBe("science.gibson-assembly.too-few-fragments");
  });

  it("keeps the existing two-fragment circle product unchanged", async () => {
    const output = await run({ fragments: [{ residues: F1 }, { residues: F2 }] });

    expect(withoutContributions(output.products)).toEqual([
      {
        residues: `${F1}CCCCCC`,
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
        ],
      },
    ]);
  });
});
