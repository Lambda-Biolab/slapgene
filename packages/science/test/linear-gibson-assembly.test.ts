/**
 * Linear Gibson assembly acceptance: exact products, junction counts, free ends
 * and contribution spans.
 *
 * Every expectation is derived from the fixture strings by hand: a linear
 * product is `f1 + f2[overlap:] + ... + fn[overlap:]`, a composition entry is
 * the request index and strand, and contributions tile the product with the
 * first fragment untrimmed at its 5' end and the last untrimmed at its 3' end.
 * `circular: false` is a request filter: it stops discarding linear candidates
 * but does not hide circular ones, so the palindromic pair reports both
 * topologies and the ring reports its circle.
 */
import type { Diagnostic, ScienceRequest, ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  reverseComplement,
  type GibsonAssemblyOutput,
  type GibsonAssemblyProduct,
} from "../src/index.js";
import {
  CHAIN_LEFT,
  CHAIN_MIDDLE,
  CHAIN_PRODUCT,
  CHAIN_RIGHT,
  DIRECT_LEFT,
  DIRECT_PRODUCT,
  DIRECT_RIGHT,
  JUNCTION_A,
  PALINDROMIC,
  RING_LEFT,
  RING_MIDDLE,
  RING_PRODUCT,
  RING_RIGHT,
  SAME_END_LEFT,
  SAME_END_RIGHT,
  SHORT_LEFT,
  SHORT_RIGHT,
} from "./fixtures/gibson-linear/sequences.js";
import { issueCodes } from "./helpers.js";

const ENGINE = createSlapGeneScienceEngine();

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function request(
  fragments: readonly { readonly residues: string; readonly circular?: boolean }[],
  parameters: { readonly overlap?: number; readonly circular?: boolean },
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "linear-gibson-assembly-test",
    operation: "gibson-assembly",
    capabilityVersion: "1.0",
    parameters: {
      fragments,
      ...(parameters.overlap === undefined ? {} : { overlap: parameters.overlap }),
      ...(parameters.circular === undefined ? {} : { circular: parameters.circular }),
    },
    inputs: [dna(fragments[0]?.residues ?? "ACGT")],
  };
}

async function run(
  fragments: readonly { readonly residues: string; readonly circular?: boolean }[],
  parameters: { readonly overlap?: number; readonly circular?: boolean } = {},
): Promise<GibsonAssemblyOutput> {
  const result = await ENGINE.run(request(fragments, parameters));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as GibsonAssemblyOutput;
}

async function refusal(
  fragments: readonly { readonly residues: string; readonly circular?: boolean }[],
  parameters: { readonly overlap?: number; readonly circular?: boolean } = {},
): Promise<readonly Diagnostic[]> {
  const result = await ENGINE.run(request(fragments, parameters));
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  return result.diagnostics;
}

/** The one product, so a case that must stay a single answer cannot pass by count. */
function onlyProduct(output: GibsonAssemblyOutput): GibsonAssemblyProduct {
  expect(output.products).toHaveLength(1);
  const product = output.products[0];
  if (product === undefined) {
    throw new Error("no product");
  }
  return product;
}

/** Contributions tile the product and each composition entry names its source. */
function expectTiled(product: GibsonAssemblyProduct): void {
  let productStart = 0;
  expect(product.contributions).toHaveLength(product.composition.length);
  product.contributions.forEach((entry, index) => {
    expect(product.composition[index]).toEqual({
      fragment: entry.fragment,
      orientation: entry.orientation,
    });
    expect(entry.productStart).toBe(productStart);
    expect(entry.productEnd - entry.productStart).toBe(entry.sourceEnd - entry.sourceStart);
    productStart = entry.productEnd;
  });
  expect(productStart).toBe(product.residues.length);
}

/**
 * The product shape before GP5's junction facts. The legacy fields stay
 * asserted exactly; the new field is asserted separately below from the same
 * hand-derived arithmetic, so a wrong junction cannot hide in a broader match.
 */
function withoutTerminalJunctions(product: GibsonAssemblyProduct): {
  readonly residues: string;
  readonly circular: boolean;
  readonly composition: GibsonAssemblyProduct["composition"];
  readonly contributions: GibsonAssemblyProduct["contributions"];
} {
  return {
    residues: product.residues,
    circular: product.circular,
    composition: product.composition,
    contributions: product.contributions,
  };
}

/** One terminal junction from explicit coordinates and the shared sequence. */
function terminalJunction(
  left: readonly [number, 1 | -1, number, number],
  right: readonly [number, 1 | -1, number, number],
  sequence: string,
  closure: boolean,
  productWindows: readonly { readonly start: number; readonly end: number }[] = [],
): GibsonAssemblyProduct["terminalJunctions"][number] {
  return {
    left: { fragment: left[0], orientation: left[1], start: left[2], end: left[3] },
    right: { fragment: right[0], orientation: right[1], start: right[2], end: right[3] },
    sequence,
    length: sequence.length,
    closure,
    productWindows,
  };
}

/** A linear product keeps both free ends: nothing is trimmed from the last 3' end. */
function expectFreeEnds(
  product: GibsonAssemblyProduct,
  fragments: readonly { readonly residues: string }[],
): void {
  expect(product.circular).toBe(false);
  const first = product.contributions[0];
  const last = product.contributions[product.contributions.length - 1];
  expect(first?.sourceStart).toBe(0);
  expect(first?.productStart).toBe(0);
  const lastFragment =
    fragments[product.composition[product.composition.length - 1]?.fragment ?? -1];
  expect(last?.sourceEnd).toBe(lastFragment?.residues.length);
  expect(last?.productEnd).toBe(product.residues.length);
  // A linear product of n fragments has n - 1 junctions, each of which consumes
  // a positive incoming overlap from the fragment it joins.
  const internal = product.contributions.slice(1);
  expect(internal).toHaveLength(product.composition.length - 1);
  expect(internal.every((entry) => entry.sourceStart > 0)).toBe(true);
}

describe("gibson-assembly linear products", () => {
  it("builds a two-fragment linear product from a shared 20 bp suffix/prefix", async () => {
    const fragments = [{ residues: DIRECT_LEFT }, { residues: DIRECT_RIGHT }];
    const product = onlyProduct(await run(fragments, { circular: false }));

    expect(product.residues).toBe(DIRECT_PRODUCT);
    expect(product.residues).toBe(`AAAACCCC${JUNCTION_A}GGGGTTTT`);
    expect(product.residues).toHaveLength(36);
    expect(product.circular).toBe(false);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);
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
    expectFreeEnds(product, fragments);
  });

  it("builds three ordered fragments with two internal junctions", async () => {
    const fragments = [
      { residues: CHAIN_LEFT },
      { residues: CHAIN_MIDDLE },
      { residues: CHAIN_RIGHT },
    ];
    const product = onlyProduct(await run(fragments, { circular: false }));

    expect(product.residues).toBe(CHAIN_PRODUCT);
    expect(product.residues).toHaveLength(64);
    expect(product.circular).toBe(false);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
      { fragment: 2, orientation: 1 },
    ]);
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
        sourceEnd: 48,
        productStart: 28,
        productEnd: 56,
      },
      {
        fragment: 2,
        orientation: 1,
        sourceStart: 20,
        sourceEnd: 28,
        productStart: 56,
        productEnd: 64,
      },
    ]);
    expectTiled(product);
    expectFreeEnds(product, fragments);
  });

  it("reads the second fragment on the reverse strand when that is the joining orientation", async () => {
    const supplied = { residues: reverseComplement(DIRECT_RIGHT) };
    const fragments = [{ residues: DIRECT_LEFT }, supplied];
    const product = onlyProduct(await run(fragments, { circular: false }));

    expect(product.residues).toBe(DIRECT_PRODUCT);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: -1 },
    ]);
    // The source window is reported in the oriented strand, so the 20 bp
    // junction is still the fragment's 5' window after the flip.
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
        orientation: -1,
        sourceStart: 20,
        sourceEnd: 28,
        productStart: 28,
        productEnd: 36,
      },
    ]);
    expectTiled(product);
    expectFreeEnds(product, fragments);
  });

  it("keeps a reversed middle fragment in a three-fragment linear product", async () => {
    const fragments = [
      { residues: CHAIN_LEFT },
      { residues: reverseComplement(CHAIN_MIDDLE) },
      { residues: CHAIN_RIGHT },
    ];
    const product = onlyProduct(await run(fragments, { circular: false }));

    expect(product.residues).toBe(CHAIN_PRODUCT);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: -1 },
      { fragment: 2, orientation: 1 },
    ]);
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
        orientation: -1,
        sourceStart: 20,
        sourceEnd: 48,
        productStart: 28,
        productEnd: 56,
      },
      {
        fragment: 2,
        orientation: 1,
        sourceStart: 20,
        sourceEnd: 28,
        productStart: 56,
        productEnd: 64,
      },
    ]);
    expectTiled(product);
    expectFreeEnds(product, fragments);
  });

  it("accepts a circular middle fragment but not a circular free end", async () => {
    const withCircularMiddle = onlyProduct(
      await run(
        [
          { residues: CHAIN_LEFT },
          { residues: CHAIN_MIDDLE, circular: true },
          { residues: CHAIN_RIGHT },
        ],
        { circular: false },
      ),
    );
    expect(withCircularMiddle.residues).toBe(CHAIN_PRODUCT);
    expect(withCircularMiddle.contributions).toEqual([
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
        sourceEnd: 48,
        productStart: 28,
        productEnd: 56,
      },
      {
        fragment: 2,
        orientation: 1,
        sourceStart: 20,
        sourceEnd: 28,
        productStart: 56,
        productEnd: 64,
      },
    ]);

    const linearFragments = [
      { residues: CHAIN_LEFT },
      { residues: CHAIN_MIDDLE },
      { residues: CHAIN_RIGHT },
    ];
    expect(onlyProduct(await run(linearFragments, { circular: false })).residues).toBe(
      CHAIN_PRODUCT,
    );

    for (const circularIndex of [0, 2]) {
      const diagnostics = await refusal(
        linearFragments.map((fragment, index) => ({
          ...fragment,
          ...(index === circularIndex ? { circular: true } : {}),
        })),
        { circular: false },
      );
      // A linear product may not begin or end with a closed molecule, and these
      // fragments admit no geometry in which that molecule is a middle.
      expect(issueCodes(diagnostics)).toEqual(["science.gibson-assembly.no-product"]);
    }
  });
});

describe("gibson-assembly circular:false request filter", () => {
  it("keeps linear candidates that a circular-only request refuses", async () => {
    const fragments = [{ residues: DIRECT_LEFT }, { residues: DIRECT_RIGHT }];
    expect(onlyProduct(await run(fragments, { circular: false })).residues).toBe(DIRECT_PRODUCT);

    const diagnostics = await refusal(fragments, { circular: true });
    expect(issueCodes(diagnostics)).toEqual(["science.gibson-assembly.no-circular-product"]);
  });

  it("does not hide a circular candidate when the request merely permits both", async () => {
    const fragments = [
      { residues: RING_LEFT },
      { residues: RING_MIDDLE },
      { residues: RING_RIGHT },
    ];
    const both = await run(fragments, { circular: false });
    const circularOnly = await run(fragments, { circular: true });

    expect(both).toEqual(circularOnly);
    const product = onlyProduct(both);
    expect(product.residues).toBe(RING_PRODUCT);
    expect(product.circular).toBe(true);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
      { fragment: 2, orientation: 1 },
    ]);
    // The closing 20 bp junction is trimmed from the last fragment's 3' end.
    expect(product.contributions).toEqual([
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 44,
        productStart: 0,
        productEnd: 44,
      },
      {
        fragment: 1,
        orientation: 1,
        sourceStart: 20,
        sourceEnd: 44,
        productStart: 44,
        productEnd: 68,
      },
      {
        fragment: 2,
        orientation: 1,
        sourceStart: 20,
        sourceEnd: 24,
        productStart: 68,
        productEnd: 72,
      },
    ]);
    expectTiled(product);
  });

  it("reports both topologies for a palindromic pair, with free ends on every linear product", async () => {
    const fragments = [{ residues: PALINDROMIC }, { residues: PALINDROMIC }];
    const output = await run(fragments, { circular: false });

    // A 24 bp self-reverse-complementary pair closes a circle at the 20 bp
    // overlap and forms a linear path at the 24 bp (whole-fragment) overlap.
    expect(output.products.map(withoutTerminalJunctions)).toEqual([
      {
        residues: "GATCGATC",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: -1 },
        ],
        contributions: [
          {
            fragment: 0,
            orientation: 1,
            sourceStart: 0,
            sourceEnd: 8,
            productStart: 0,
            productEnd: 8,
          },
          {
            fragment: 1,
            orientation: -1,
            sourceStart: 20,
            sourceEnd: 20,
            productStart: 8,
            productEnd: 8,
          },
        ],
      },
      {
        residues: "GATCGATC",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
        ],
        contributions: [
          {
            fragment: 0,
            orientation: 1,
            sourceStart: 0,
            sourceEnd: 8,
            productStart: 0,
            productEnd: 8,
          },
          {
            fragment: 1,
            orientation: 1,
            sourceStart: 20,
            sourceEnd: 20,
            productStart: 8,
            productEnd: 8,
          },
        ],
      },
      {
        residues: PALINDROMIC,
        circular: false,
        composition: [
          { fragment: 0, orientation: -1 },
          { fragment: 1, orientation: 1 },
        ],
        contributions: [
          {
            fragment: 0,
            orientation: -1,
            sourceStart: 0,
            sourceEnd: 24,
            productStart: 0,
            productEnd: 24,
          },
          {
            fragment: 1,
            orientation: 1,
            sourceStart: 24,
            sourceEnd: 24,
            productStart: 24,
            productEnd: 24,
          },
        ],
      },
      {
        residues: PALINDROMIC,
        circular: false,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: -1 },
        ],
        contributions: [
          {
            fragment: 0,
            orientation: 1,
            sourceStart: 0,
            sourceEnd: 24,
            productStart: 0,
            productEnd: 24,
          },
          {
            fragment: 1,
            orientation: -1,
            sourceStart: 24,
            sourceEnd: 24,
            productStart: 24,
            productEnd: 24,
          },
        ],
      },
      {
        residues: PALINDROMIC,
        circular: false,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
        ],
        contributions: [
          {
            fragment: 0,
            orientation: 1,
            sourceStart: 0,
            sourceEnd: 24,
            productStart: 0,
            productEnd: 24,
          },
          {
            fragment: 1,
            orientation: 1,
            sourceStart: 24,
            sourceEnd: 24,
            productStart: 24,
            productEnd: 24,
          },
        ],
      },
      {
        residues: PALINDROMIC,
        circular: false,
        composition: [
          { fragment: 1, orientation: 1 },
          { fragment: 0, orientation: 1 },
        ],
        contributions: [
          {
            fragment: 1,
            orientation: 1,
            sourceStart: 0,
            sourceEnd: 24,
            productStart: 0,
            productEnd: 24,
          },
          {
            fragment: 0,
            orientation: 1,
            sourceStart: 24,
            sourceEnd: 24,
            productStart: 24,
            productEnd: 24,
          },
        ],
      },
    ]);

    // Every circle join is 20 bp of shared homology (one of them the closure);
    // every linear path shares the whole 24 bp fragment, with one window and no
    // closure. The sequence is the palindrome prefix, not a primer tail.
    const shared20 = PALINDROMIC.slice(0, 20);
    const windows24 = [{ start: 0, end: 24 }];
    expect(output.products.map((product) => product.terminalJunctions)).toEqual([
      [
        terminalJunction([0, 1, 4, 24], [1, -1, 0, 20], shared20, false),
        terminalJunction([1, -1, 4, 24], [0, 1, 0, 20], shared20, true),
      ],
      [
        terminalJunction([0, 1, 4, 24], [1, 1, 0, 20], shared20, false),
        terminalJunction([1, 1, 4, 24], [0, 1, 0, 20], shared20, true),
      ],
      [terminalJunction([0, -1, 0, 24], [1, 1, 0, 24], PALINDROMIC, false, windows24)],
      [terminalJunction([0, 1, 0, 24], [1, -1, 0, 24], PALINDROMIC, false, windows24)],
      [terminalJunction([0, 1, 0, 24], [1, 1, 0, 24], PALINDROMIC, false, windows24)],
      [terminalJunction([1, 1, 0, 24], [0, 1, 0, 24], PALINDROMIC, false, windows24)],
    ]);

    const linears = output.products.filter((product) => !product.circular);
    expect(linears).toHaveLength(4);
    for (const product of linears) {
      expect(product.residues).toBe(PALINDROMIC);
      expectFreeEnds(product, fragments);
    }

    const circles = await run(fragments, { circular: true });
    expect(circles.products).toHaveLength(2);
    expect(circles.products.every((product) => product.circular)).toBe(true);
  });
});

describe("gibson-assembly linear refusals", () => {
  it("names no terminal homology by code, path and sentence", async () => {
    const unrelated = [
      { residues: "GCACTGACCTAGGCTAACCGT" },
      { residues: "TTACGTACGTAAGGCCATTAG" },
    ];
    expect(await refusal(unrelated, { overlap: 20, circular: false })).toEqual([
      {
        code: "science.gibson-assembly.no-product",
        path: "$.parameters.fragments",
        message:
          "No Gibson assembly exists for 2 fragments with terminal homology of at least 20 bases",
        severity: "error",
      },
    ]);
  });

  it("refuses homology at the same molecular end as an incompatible orientation", async () => {
    // Both fragments carry JUNCTION_A at their 5' end, so no suffix/prefix pair
    // joins head to tail in either orientation.
    expect(
      await refusal([{ residues: SAME_END_LEFT }, { residues: SAME_END_RIGHT }], {
        circular: false,
      }),
    ).toEqual([
      {
        code: "science.gibson-assembly.no-product",
        path: "$.parameters.fragments",
        message:
          "No Gibson assembly exists for 2 fragments with terminal homology of at least 20 bases",
        severity: "error",
      },
    ]);
  });

  it("refuses 19 bp of homology at the default 20 bp minimum and accepts it at 19", async () => {
    expect(
      await refusal([{ residues: SHORT_LEFT }, { residues: SHORT_RIGHT }], { circular: false }),
    ).toEqual([
      {
        code: "science.gibson-assembly.no-product",
        path: "$.parameters.fragments",
        message:
          "No Gibson assembly exists for 2 fragments with terminal homology of at least 20 bases",
        severity: "error",
      },
    ]);

    const accepted = onlyProduct(
      await run([{ residues: SHORT_LEFT }, { residues: SHORT_RIGHT }], {
        overlap: 19,
        circular: false,
      }),
    );
    expect(accepted.residues).toBe("AAAACCCCTGGCCAATTGGCCGTAACCGGGGTTTT");
    expect(accepted.residues).toHaveLength(35);
    expect(accepted.contributions).toEqual([
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 27,
        productStart: 0,
        productEnd: 27,
      },
      {
        fragment: 1,
        orientation: 1,
        sourceStart: 19,
        sourceEnd: 27,
        productStart: 27,
        productEnd: 35,
      },
    ]);
    expectTiled(accepted);
  });

  it("surfaces repeated homology as every admissible product instead of guessing one", async () => {
    const homopolymer = "A".repeat(12);
    const output = await run(
      [{ residues: `CCCC${homopolymer}` }, { residues: `${homopolymer}GGGG` }],
      { overlap: 8, circular: false },
    );

    // Junction lengths 8..12 each yield a distinct product; the canonical order
    // sorts by residues, so the shortest (12 bp junction) comes first.
    const expected = [8, 9, 10, 11, 12].map((length) => ({
      residues: `CCCC${"A".repeat(24 - length)}GGGG`,
      circular: false,
      composition: [
        { fragment: 0, orientation: 1 },
        { fragment: 1, orientation: 1 },
      ],
      contributions: [
        {
          fragment: 0,
          orientation: 1,
          sourceStart: 0,
          sourceEnd: 16,
          productStart: 0,
          productEnd: 16,
        },
        {
          fragment: 1,
          orientation: 1,
          sourceStart: length,
          sourceEnd: 16,
          productStart: 16,
          productEnd: 32 - length,
        },
      ],
    }));
    expect(output.products.map(withoutTerminalJunctions)).toEqual(expected);
    // Each product keeps the same 24 bp concatenation window; the shared run
    // starts where fragment 0's suffix begins and fragment 1's prefix ends.
    expect(output.products.map((product) => product.terminalJunctions)).toEqual(
      [8, 9, 10, 11, 12].map((length) => [
        terminalJunction([0, 1, 16 - length, 16], [1, 1, 0, length], "A".repeat(length), false, [
          { start: 16 - length, end: 16 },
        ]),
      ]),
    );
    for (const [index, product] of output.products.entries()) {
      expect(product.residues).toHaveLength(32 - (8 + index));
    }
  });
});
