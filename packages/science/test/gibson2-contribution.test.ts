/**
 * `gibson-assembly` contribution spans.
 *
 * The product's `composition` names which fragment and strand each product
 * segment reads; these tests pin the per-fragment kept/trimmed source window and
 * its product window, which are what source annotations are remapped from. The
 * expectations are hand-derived from the fragment strings:
 *
 *   A = TTGGCCAATTGGCCGTAACC (20 bp)
 *   B = AACCGGTTAACCAAGGCCTT (20 bp)
 *   V = B + CCGCGGATCCGC + A  (52 bp)
 *   I = A + TTACGTACGTAA + B  (52 bp)
 *
 * The V -> I junction is the 20 bp A suffix/prefix, I -> V is B, so the circle
 * contributes V whole and I[20..32) (the insert core); both I arms are trimmed.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  type GibsonAssemblyOutput,
  type GibsonAssemblyProduct,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

const A = "TTGGCCAATTGGCCGTAACC";
const B = "AACCGGTTAACCAAGGCCTT";

const CORE = "CCGCGGATCCGC";
const INSERT_CORE = "TTACGTACGTAA";
const VECTOR = `${B}${CORE}${A}`;
const INSERT = `${A}${INSERT_CORE}${B}`;

const F1 = `${A}GGGGGG${B}`;
const F2 = `${B}CCCCCC${A}`;
// Reverse complement of F2, so the only joining orientation is fragment 1 on `-`.
const F2_REVERSED = "GGTTACGGCCAATTGGCCAAGGGGGGAAGGCCTTGGTTAACCGGTT";

const LINEAR_LEFT = `AAAACCCC${A}`;
const LINEAR_RIGHT = `${A}GGGGTTTT`;

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

async function run(
  fragments: readonly { readonly residues: string; readonly circular?: boolean }[],
  options: { readonly overlap?: number; readonly circular?: boolean } = {},
): Promise<GibsonAssemblyOutput> {
  const request: ScienceRequest = {
    schemaVersion: 1,
    requestId: "gibson2-contribution-test",
    operation: "gibson-assembly",
    capabilityVersion: "1.0",
    parameters: {
      fragments,
      ...(options.overlap === undefined ? {} : { overlap: options.overlap }),
      ...(options.circular === undefined ? {} : { circular: options.circular }),
    },
    inputs: [dna(fragments[0]?.residues ?? "A")],
  };
  const result: ScienceResult = await ENGINE.run(request);
  if (result.status !== "ok") {
    throw new Error(`unexpected rejection: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as GibsonAssemblyOutput;
}

/** Contributions must tile the product exactly and name composition identities. */
function expectTiled(product: GibsonAssemblyProduct): void {
  let productStart = 0;
  expect(product.contributions).toHaveLength(product.composition.length);
  product.contributions.forEach((entry, index) => {
    const composition = product.composition[index];
    expect(composition).toEqual({
      fragment: entry.fragment,
      orientation: entry.orientation,
    });
    expect(entry.productStart).toBe(productStart);
    expect(entry.productEnd - entry.productStart).toBe(entry.sourceEnd - entry.sourceStart);
    expect(entry.sourceEnd).toBeGreaterThan(entry.sourceStart);
    productStart = entry.productEnd;
  });
  expect(productStart).toBe(product.residues.length);
}

describe("gibson-assembly contribution spans", () => {
  it("trims the closing overlap of a two-fragment circle", async () => {
    const output = await run([{ residues: F1 }, { residues: F2 }]);
    const product = output.products[0];
    expect(product).toBeDefined();
    if (product === undefined) return;
    expect(product.residues).toBe(`${F1}CCCCCC`);
    expect(product.contributions).toEqual([
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 46,
        productStart: 0,
        productEnd: 46,
      },
      {
        fragment: 1,
        orientation: 1,
        sourceStart: 20,
        sourceEnd: 26,
        productStart: 46,
        productEnd: 52,
      },
    ]);
    expectTiled(product);
  });

  it("publishes a pre-overlapped direct insert's kept core and trimmed arms", async () => {
    const output = await run([{ residues: VECTOR }, { residues: INSERT }]);
    const product = output.products[0];
    expect(product).toBeDefined();
    if (product === undefined) return;
    // V whole (52) + the insert core I[20..32) (12); both 20 bp arms are trim.
    expect(product.residues).toBe(`${VECTOR}${INSERT_CORE}`);
    expect(product.circular).toBe(true);
    expect(product.contributions).toEqual([
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 52,
        productStart: 0,
        productEnd: 52,
      },
      {
        fragment: 1,
        orientation: 1,
        sourceStart: 20,
        sourceEnd: 32,
        productStart: 52,
        productEnd: 64,
      },
    ]);
    expectTiled(product);
  });

  it("keeps both linear fragments' terminal ends untrimmed", async () => {
    const output = await run([{ residues: LINEAR_LEFT }, { residues: LINEAR_RIGHT }], {
      circular: false,
    });
    const product = output.products[0];
    expect(product).toBeDefined();
    if (product === undefined) return;
    expect(product.residues).toBe("AAAACCCCTTGGCCAATTGGCCGTAACCGGGGTTTT");
    expect(product.contributions).toEqual([
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 28,
        productStart: 0,
        productEnd: 28,
      },
      {
        fragment: 1,
        orientation: 1,
        sourceStart: 20,
        sourceEnd: 28,
        productStart: 28,
        productEnd: 36,
      },
    ]);
    expectTiled(product);
  });

  it("reports source windows in the oriented strand", async () => {
    const output = await run([{ residues: F1 }, { residues: F2_REVERSED }]);
    expect(output.products).toHaveLength(1);
    const product = output.products[0];
    expect(product).toBeDefined();
    if (product === undefined) return;
    expect(product.composition[1]).toEqual({ fragment: 1, orientation: -1 });
    const reversed = product.contributions[1];
    expect(reversed).toEqual({
      fragment: 1,
      orientation: -1,
      sourceStart: 20,
      sourceEnd: 26,
      productStart: 46,
      productEnd: 52,
    });
    expectTiled(product);
  });

  it("tiles every product of a repeat-junction probe", async () => {
    const homopolymer = "A".repeat(12);
    const output = await run(
      [{ residues: `CCCC${homopolymer}` }, { residues: `${homopolymer}GGGG` }],
      { overlap: 8, circular: false },
    );
    expect(output.products.length).toBeGreaterThan(1);
    for (const product of output.products) {
      expectTiled(product);
    }
  });
});
