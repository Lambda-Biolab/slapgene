/**
 * In-Fusion assembly: the TS handler against the pydna-derived rules.
 *
 * `in-fusion-assembly` is the same graph search as `gibson-assembly` with
 * pydna's `terminal_overlap(..., trim_ends="3'")` instead of `"5'"`. This file
 * pins that correspondence where the corpus only samples it: the two operations
 * publish the same parameters and output, return identical products on the blunt
 * fragments the value model can express, and refuse by their own diagnostic
 * names. The pydna equality itself is measured by `test_in_fusion.py`.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  GIBSON_DEFAULT_OVERLAP,
  IN_FUSION_DEFAULT_OVERLAP,
  IN_FUSION_MAX_ASSEMBLIES,
  type InFusionAssemblyOutput,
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
  operation: "gibson-assembly" | "in-fusion-assembly",
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[] = [dna(F1)],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: `${operation}-test`,
    operation,
    capabilityVersion: "1.0",
    parameters: parameters as ScienceRequest["parameters"],
    inputs,
  };
}

async function run(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[] = [dna(F1)],
): Promise<InFusionAssemblyOutput> {
  const result = await ENGINE.run(request("in-fusion-assembly", parameters, inputs));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as InFusionAssemblyOutput;
}

async function rejection(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[] = [dna(F1)],
): Promise<readonly string[]> {
  const result: ScienceResult = await ENGINE.run(request("in-fusion-assembly", parameters, inputs));
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  return issueCodes(result.diagnostics);
}

/**
 * The residues/circular/composition readout these tests pin. Contribution spans
 * share the Gibson contract and are asserted in `gibson2-contribution.test.ts`,
 * so this projection keeps the product expectations focused.
 */
function withoutContributions(products: InFusionAssemblyOutput["products"]): readonly {
  readonly residues: string;
  readonly circular: boolean;
  readonly composition: InFusionAssemblyOutput["products"][number]["composition"];
}[] {
  return products.map(({ residues, circular, composition }) => ({
    residues,
    circular,
    composition,
  }));
}

describe("in-fusion-assembly", () => {
  it("publishes the same legacy defaults and guard as Gibson", () => {
    expect(IN_FUSION_DEFAULT_OVERLAP).toBe(20);
    expect(IN_FUSION_DEFAULT_OVERLAP).toBe(GIBSON_DEFAULT_OVERLAP);
    expect(IN_FUSION_MAX_ASSEMBLIES).toBe(50);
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

  it("returns exactly the Gibson products on blunt fragments", async () => {
    // Reason: pydna trims an overhang, and the value model has none, so the 5'
    // and 3' trim directions are inert here. The differential measures this
    // against pydna for both oracles; this pin catches a divergence in the port.
    const parameters = {
      fragments: [{ residues: G1 }, { residues: G2 }, { residues: G3 }],
      overlap: 20,
      circular: true,
    };
    const gibson = await ENGINE.run(request("gibson-assembly", parameters));
    const infusion = await ENGINE.run(request("in-fusion-assembly", parameters));
    expect(gibson.status).toBe("ok");
    expect(infusion.status).toBe("ok");
    if (gibson.status !== "ok" || infusion.status !== "ok") {
      throw new Error("expected both operations to succeed");
    }
    expect(infusion.outputs[0]?.value).toEqual(gibson.outputs[0]?.value);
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

  it("refuses a one-base-short overlap by its own name", async () => {
    expect(
      await rejection({
        fragments: [{ residues: G1 }, { residues: G2 }, { residues: G3 }],
        overlap: 21,
        circular: true,
      }),
    ).toContain("science.in-fusion-assembly.no-circular-product");
  });

  it("refuses the request layouts by name", async () => {
    expect(await rejection({ fragments: [{ residues: F1 }] })).toContain(
      "science.in-fusion-assembly.too-few-fragments",
    );
    expect(
      await rejection({
        fragments: [{ residues: LINEAR_LEFT }, { residues: LINEAR_RIGHT }],
        overlap: 0,
        circular: false,
      }),
    ).toContain("science.in-fusion-assembly.non-positive-overlap");
    expect(
      await rejection({ fragments: [{ residues: F1 }, { residues: F2 }] }, [
        dna("ACGUACGUACGUACGU", "rna"),
      ]),
    ).toContain("science.in-fusion-assembly.unsupported-molecule");
  });
});
