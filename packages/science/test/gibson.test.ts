/**
 * Gibson assembly: the TS handler against the pydna-derived rules.
 *
 * The corpus is the parity gate; this file pins the behaviour the corpus only
 * samples: the legacy default overlap of 20 (pydna's own is 25), the searched
 * order and orientation with its composition readout, the canonical output
 * order, multi-product junctions, circular input fragments, every named
 * rejection, and the pydna pre-validation guard.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  GIBSON_DEFAULT_OVERLAP,
  GIBSON_MAX_ASSEMBLIES,
  type GibsonAssemblyOutput,
} from "../src/index.js";
import { issueCodes } from "./helpers.js";

const ENGINE = createSlapGeneScienceEngine();

const OVERLAP_A = "TTGGCCAATTGGCCGTAACC";
const OVERLAP_B = "AACCGGTTAACCAAGGCCTT";
const OVERLAP_C = "GCTTAGCGATCCGTAAGGCA";

const F1 = `${OVERLAP_A}GGGGGG${OVERLAP_B}`;
const F2 = `${OVERLAP_B}CCCCCC${OVERLAP_A}`;
const F2_REVERSED = "GGTTACGGCCAATTGGCCAAGGGGGGAAGGCCTTGGTTAACCGGTT";

const LINEAR_LEFT = `AAAACCCC${OVERLAP_A}`;
const LINEAR_RIGHT = `${OVERLAP_A}GGGGTTTT`;

const G1 = `${OVERLAP_A}AAAA${OVERLAP_B}`;
const G2 = `${OVERLAP_B}TTTT${OVERLAP_C}`;
const G3 = `${OVERLAP_C}GGGG${OVERLAP_A}`;

const DUPLICATE = `${OVERLAP_A}ACGTTGCA${OVERLAP_B}`;

const BACKBONE = `${OVERLAP_A}CCGCGGATCCGC${OVERLAP_B}`;
const INSERT = `${OVERLAP_B}TTACGTACGTAA${OVERLAP_A}`;

const TOO_MANY_OVERLAP = "AACCGGTTAACCGGTT";
const TOO_MANY_FRAGMENT = `${TOO_MANY_OVERLAP}GGGGCC${TOO_MANY_OVERLAP}`;

function dna(residues: string, molecule: "dna" | "rna" = "dna"): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule,
    topology: "linear",
    strandedness: molecule === "rna" ? "single" : "double",
    residues,
  };
}

function request(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[] = [dna(F1)],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "gibson-assembly-test",
    operation: "gibson-assembly",
    capabilityVersion: "1.0",
    parameters: parameters as ScienceRequest["parameters"],
    inputs,
  };
}

async function run(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[] = [dna(F1)],
): Promise<GibsonAssemblyOutput> {
  const result = await ENGINE.run(request(parameters, inputs));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as GibsonAssemblyOutput;
}

async function rejection(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[] = [dna(F1)],
): Promise<readonly string[]> {
  const result: ScienceResult = await ENGINE.run(request(parameters, inputs));
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  return issueCodes(result.diagnostics);
}

/**
 * The residues/circular/composition readout these tests pin. Contribution spans
 * are asserted exactly in `gibson2-contribution.test.ts`, so this projection
 * keeps the product expectations focused instead of duplicating them.
 */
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

describe("gibson-assembly", () => {
  it("publishes the legacy overlap default and not pydna's", () => {
    expect(GIBSON_DEFAULT_OVERLAP).toBe(20);
    expect(GIBSON_MAX_ASSEMBLIES).toBe(50);
  });

  it("builds the two-fragment circle at the default overlap and circular flag", async () => {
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

  it("uses the reverse complement of a fragment when that is the only orientation that joins", async () => {
    const output = await run({
      fragments: [{ residues: F1 }, { residues: F2_REVERSED }],
      overlap: 20,
      circular: true,
    });

    expect(output.products).toHaveLength(1);
    expect(output.products[0]?.residues).toBe(`${F1}CCCCCC`);
    expect(output.products[0]?.circular).toBe(true);
    expect(output.products[0]?.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: -1 },
    ]);
  });

  it("builds a three-fragment circle in product order", async () => {
    const output = await run({
      fragments: [{ residues: G1 }, { residues: G2 }, { residues: G3 }],
      overlap: 20,
      circular: true,
    });

    expect(withoutContributions(output.products)).toEqual([
      {
        residues: "TTGGCCAATTGGCCGTAACCAAAAAACCGGTTAACCAAGGCCTTTTTTGCTTAGCGATCCGTAAGGCAGGGG",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
          { fragment: 2, orientation: 1 },
        ],
      },
    ]);
  });

  it("builds a linear product when no circle closes", async () => {
    const output = await run({
      fragments: [{ residues: LINEAR_LEFT }, { residues: LINEAR_RIGHT }],
      overlap: 20,
      circular: false,
    });

    expect(withoutContributions(output.products)).toEqual([
      {
        residues: "AAAACCCCTTGGCCAATTGGCCGTAACCGGGGTTTT",
        circular: false,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
        ],
      },
    ]);
  });

  it("keeps duplicate identical fragments as two products, not one", async () => {
    const output = await run({
      fragments: [{ residues: DUPLICATE }, { residues: DUPLICATE }],
      overlap: 20,
      circular: false,
    });

    expect(output.products).toHaveLength(2);
    expect(output.products.map((product) => product.residues)).toEqual([DUPLICATE, DUPLICATE]);
    expect(output.products.map((product) => product.composition)).toEqual([
      [
        { fragment: 0, orientation: 1 },
        { fragment: 1, orientation: 1 },
      ],
      [
        { fragment: 1, orientation: 1 },
        { fragment: 0, orientation: 1 },
      ],
    ]);
    // Reason: canonical presentation order, not pydna's search order.
    expect(output.products).toEqual(
      [...output.products].sort((left, right) => {
        if (left.residues !== right.residues) return left.residues < right.residues ? -1 : 1;
        if (left.circular !== right.circular) return left.circular ? 1 : -1;
        return (left.composition[0]?.fragment ?? 0) - (right.composition[0]?.fragment ?? 0);
      }),
    );
  });

  it("opens a circular backbone through the two overlaps", async () => {
    const output = await run({
      fragments: [{ residues: BACKBONE, circular: true }, { residues: INSERT }],
      overlap: 20,
      circular: true,
    });

    expect(output.products).toHaveLength(1);
    expect(output.products[0]?.circular).toBe(true);
    expect(output.products[0]?.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);
    expect(output.products[0]?.residues).toHaveLength(BACKBONE.length + INSERT.length - 2 * 20);
  });

  it("returns one product per admissible overlap length at a repeat junction", async () => {
    const homopolymer = "A".repeat(12);
    const output = await run({
      fragments: [{ residues: `CCCC${homopolymer}` }, { residues: `${homopolymer}GGGG` }],
      overlap: 8,
      circular: false,
    });

    const lengths = output.products.map((product) => product.residues.length).sort((a, b) => a - b);
    expect(lengths).toEqual([20, 21, 22, 23, 24]);
    expect(output.products.every((product) => product.circular === false)).toBe(true);
    expect(output.products.map((product) => product.residues)).toEqual(
      [...output.products.map((product) => product.residues)].sort(),
    );
  });

  it("normalises lower-case fragments", async () => {
    const upper = await run({ fragments: [{ residues: F1 }, { residues: F2 }] });
    const lower = await run({
      fragments: [{ residues: F1.toLowerCase() }, { residues: F2.toLowerCase() }],
    });
    expect(lower).toEqual(upper);
  });

  it("does not read the envelope source input", async () => {
    const first = await run({ fragments: [{ residues: F1 }, { residues: F2 }] }, [dna(F1)]);
    const second = await run({ fragments: [{ residues: F1 }, { residues: F2 }] }, [
      dna("GGGGGGGGGGGG"),
    ]);
    expect(second).toEqual(first);
  });

  it("requires a positive overlap and refuses 19 bp at the default 20", async () => {
    const short = `${OVERLAP_A.slice(1)}`; // 19 bases
    const left = `AAAACCCC${short}`;
    const right = `${short}GGGGTTTT`;
    expect(
      await rejection({ fragments: [{ residues: left }, { residues: right }], circular: false }),
    ).toContain("science.gibson-assembly.no-product");
    expect(
      await rejection({
        fragments: [{ residues: LINEAR_LEFT }, { residues: LINEAR_RIGHT }],
        overlap: 0,
        circular: false,
      }),
    ).toContain("science.gibson-assembly.non-positive-overlap");
  });

  it("distinguishes an empty circular result from an empty result", async () => {
    expect(
      await rejection({
        fragments: [{ residues: DUPLICATE }, { residues: DUPLICATE }],
        overlap: 20,
        circular: true,
      }),
    ).toContain("science.gibson-assembly.no-circular-product");
    expect(
      await rejection({
        fragments: [{ residues: "GCACTGACCTAGGCTAACCGT" }, { residues: "TTACGTACGTAAGGCCATTAG" }],
        overlap: 20,
        circular: false,
      }),
    ).toContain("science.gibson-assembly.no-product");
  });

  it("refuses the request layouts by name", async () => {
    expect(await rejection({ fragments: [{ residues: F1 }] })).toContain(
      "science.gibson-assembly.too-few-fragments",
    );
    expect(await rejection({ fragments: [{ residues: "" }, { residues: F1 }] })).toContain(
      "science.gibson-assembly.empty-fragment",
    );
    expect(
      await rejection({
        fragments: [{ residues: F1 }, { residues: `N${F2.slice(1)}` }],
      }),
    ).toContain("science.gibson-assembly.non-acgt-residue");
    expect(
      await rejection({ fragments: [{ residues: F1 }, { residues: F2 }] }, [dna(F1), dna(F2)]),
    ).toContain("science.gibson-assembly.input-count");
    expect(
      await rejection({ fragments: [{ residues: F1 }, { residues: F2 }] }, [
        dna("ACGUACGUACGUACGU", "rna"),
      ]),
    ).toContain("science.gibson-assembly.unsupported-molecule");
  });

  it("applies pydna's pre-validation guard instead of enumerating forever", async () => {
    const fragments = Array.from({ length: 4 }, () => ({
      residues: TOO_MANY_FRAGMENT,
    }));
    const result = await ENGINE.run(
      request({ fragments, overlap: TOO_MANY_OVERLAP.length, circular: true }),
    );
    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected an error result");
    }
    expect(issueCodes(result.diagnostics)).toContain("science.gibson-assembly.too-many-assemblies");
    expect(result.diagnostics[0]?.message).toContain("pre-validation");
  });
});
