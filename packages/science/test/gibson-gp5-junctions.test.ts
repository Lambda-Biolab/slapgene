/**
 * GP5: science-authoritative actual junctions.
 *
 * The fixtures below are hand-built from named blocks. The expected product
 * strings, side intervals and shared sequences are written out from those
 * blocks, not read back from the implementation, so a junction that merely
 * echoes a designed 40-base tail cannot pass. The graph search reports the
 * longest terminal match, so a prepared pair that shares two 40-base blocks
 * end-to-end reports 80 bases, and the closing join of a circle publishes both
 * product windows.
 */
import { describe, expect, it } from "vitest";

import {
  gibsonAssemblySpec,
  inFusionAssemblySpec,
  type GibsonAssemblyOutput,
  type GibsonAssemblyProduct,
} from "../src/index.js";
import { createSlapGeneScienceEngine } from "../src/index.js";

// --- PCR-to-PCR pair: two distinct 40 bp blocks form an 80 bp shared end ---
const A = "ACCAGTAGAATCCCGGCCGCAGTACAGACTTGTACTAATA";
const B = "ACGGGTCGATACATCAAGCACCTTGCTCACTGGCATCAGT";
const C = "CGAAACCGCGGATACTCTCCACATCGATCTATATGTCGAT";
const D = "CTTAGCAACTCTGTCGTTGATGTATCGAGCCCTACCGTTG";
const VECTOR_BODY =
  "CAAGGCAACGTACCAATAAGACTAAGGCCTCACGAGAGGCAACCAAATACCGGTACGCAGCCAGGATTAGGATGGTGGCT";
const INSERT_BODY =
  "CCGAAGAAGCAGAGCGTCCATCCATTAAGCGCTAGCAAACCGAAGAGACAATCTAAACGGGCATACTAAATCTTATAGCCTTTGAGATTTTTCTTCACCGGCAGTGGCTAATCGTATTGGAAGGCCACATGTTCGGAATACAGACGCTGTATGGCTATGT";
/** Prepared vector: the closing homology `C+D`, body, then the `A+B` suffix. */
const PREPARED_VECTOR = C + D + VECTOR_BODY + A + B;
/** Prepared insert: the `A+B` prefix, body, then the `C+D` suffix. */
const PREPARED_INSERT = A + B + INSERT_BODY + C + D;
/** Hand-built circle: the vector followed by the insert body (400 bp). */
const CIRCLE = PREPARED_VECTOR + INSERT_BODY;

// --- All-direct pair: one 40 bp homology, linear product ---
const DIRECT_HOMOLOGY = "CCTGAGCAGAGTTAACTGTGAACTCACACTTCCCCGCATA";
const DIRECT_VECTOR_BODY =
  "CTGGGGAGGCCGGTTACGAATCAATTGCGCATCGTAGCGGATAAAAAAATAGACTGGCCATAACCTGTCTTGGGCTGCGGAATGCGCGGGTGCGTGCTTCGGGCGGTCGCTACGGAACTCATGATTCATG";
const DIRECT_INSERT_BODY =
  "CAACAAAGTATACAAGGTCGGACACAAAAACATAGAGTATCCTTGAGCATTGTCTCAAGATAAGTATACAATCTATAAGATAGCTTTAAATACTGTAATTTTCGTACGGGCTCTGCAAACCTTCAGGGCG";
const DIRECT_VECTOR = DIRECT_VECTOR_BODY + DIRECT_HOMOLOGY;
const DIRECT_INSERT = DIRECT_HOMOLOGY + DIRECT_INSERT_BODY;
const DIRECT_LINEAR = DIRECT_VECTOR_BODY + DIRECT_HOMOLOGY + DIRECT_INSERT_BODY;

// --- Three-fragment linear product: two internal joins and two free ends ---
const CHAIN_HOMOLOGY_0 = "CAAATAGTGAATGAAGGTATGCACATTAAG";
const CHAIN_HOMOLOGY_1 = "CCTAGACGGCTGCTACCAACCGTGGGCACA";
const CHAIN_BODY_0 =
  "CGACTGCCGGTACTCCGATATGAGTGGGTCCGTACCGCACCGGAATCGGCCCGAACGAGCGGAAACGGCATAGGCAGTCACATCAAAAAATGAGCCATGACGAAAAAGTG"; // pragma: allowlist secret
const CHAIN_BODY_1 =
  "CATCGGTATTGTCGCCCAATGTTTACTTATGAGGTAAGTACATAGTTGGTAGTACTCCTTCTAGCTGCCTGAAAGCCCCCCGCTGTCACTATGTCAGAATTGTAGGCGTA"; // pragma: allowlist secret
const CHAIN_BODY_2 =
  "CCCTTAATTGTCTTGTCCAACTATTGCGGCTCAAGAACCAGGTATTCATGTTGACGTCAACTATTATGAAACTGACTCGTAGAGAATCTCACGTCCCCTGATGCGATATC"; // pragma: allowlist secret
const CHAIN_LEFT = CHAIN_BODY_0 + CHAIN_HOMOLOGY_0;
const CHAIN_MIDDLE = CHAIN_HOMOLOGY_0 + CHAIN_BODY_1 + CHAIN_HOMOLOGY_1;
const CHAIN_RIGHT = CHAIN_HOMOLOGY_1 + CHAIN_BODY_2;
const CHAIN_PRODUCT =
  CHAIN_BODY_0 + CHAIN_HOMOLOGY_0 + CHAIN_BODY_1 + CHAIN_HOMOLOGY_1 + CHAIN_BODY_2;

// --- Reverse-oriented insert: the same circle read through the minus strand ---
const REVERSE_CLOSING = "CCCCACCTTGGAGGATAGCTCCTCTCCCCCCTGCTCCGGC";
const REVERSE_HOMOLOGY = "CGGTACCTTCTCCATCTGTCGATAATGGATCGAGGCGCCA";
const REVERSE_BODY_A =
  "CTAAGCAGTGTACTTCCTATCCGGGGAGCCGAAAAAATTTGAGAATATTTTCCTTTGGCTAGAGAGATTCTTCCGCGCGTTCTAGCTTTA";
const REVERSE_BODY_B =
  "CAGAATACAGGGCTCCTTTGTCTGTCACTCTGTATTTCGATTGCCTACGGAACCGTCTAACTAATAGCCGCTAGAGCAGGCGACCACCAC";
const REVERSE_VECTOR = REVERSE_CLOSING + REVERSE_BODY_A + REVERSE_HOMOLOGY;
const REVERSE_INSERT = REVERSE_HOMOLOGY + REVERSE_BODY_B + REVERSE_CLOSING;

const ENGINE = createSlapGeneScienceEngine();

async function run(
  fragments: readonly { readonly residues: string; readonly circular?: boolean }[],
  options: { readonly overlap?: number; readonly circular?: boolean } = {},
): Promise<GibsonAssemblyOutput> {
  const parameters = {
    fragments,
    ...(options.overlap === undefined ? {} : { overlap: options.overlap }),
    ...(options.circular === undefined ? {} : { circular: options.circular }),
  };
  const result = await ENGINE.run({
    schemaVersion: 1,
    requestId: "gibson-gp5-junctions",
    operation: "gibson-assembly",
    capabilityVersion: "1.0",
    parameters,
    inputs: [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "double",
        residues: fragments[0]?.residues ?? "ACGT",
      },
    ],
  });
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as GibsonAssemblyOutput;
}

/** The one product, so a fixture cannot pass by returning a different answer. */
function onlyProduct(output: GibsonAssemblyOutput): GibsonAssemblyProduct {
  expect(output.products).toHaveLength(1);
  const product = output.products[0];
  if (product === undefined) {
    throw new Error("no product");
  }
  return product;
}

function reverseComplement(residues: string): string {
  const pairs: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
  return [...residues]
    .reverse()
    .map((base) => pairs[base] ?? base)
    .join("");
}

describe("gibson-assembly surface junctions", () => {
  it("reports the tested 80-base shared homology of a PCR-to-PCR pair, not the 40-base tail", async () => {
    const product = onlyProduct(
      await run([{ residues: PREPARED_VECTOR }, { residues: PREPARED_INSERT }]),
    );

    // The hand-built circle is the vector followed by the insert body: the
    // closing 80 bases of the insert are the vector's own first 80 bases.
    expect(product.residues).toBe(CIRCLE);
    expect(product.residues).toHaveLength(400);
    expect(product.circular).toBe(true);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);

    expect(product.terminalJunctions).toHaveLength(2);
    const [forward, closing] = product.terminalJunctions;
    expect(forward).toEqual({
      left: { fragment: 0, orientation: 1, start: 160, end: 240 },
      right: { fragment: 1, orientation: 1, start: 0, end: 80 },
      sequence: A + B,
      length: 80,
      closure: false,
      productWindows: [{ start: 160, end: 240 }],
    });
    // The reported match is both 40-base blocks, not one designed tail.
    expect(forward?.length).toBe(80);
    expect(forward?.sequence).toBe(A + B);
    expect(forward?.sequence).not.toBe(A);
    expect(forward?.sequence).not.toBe(B);
    expect(product.residues.slice(forward?.productWindows[0]?.start ?? 0, 240)).toBe(A + B);

    expect(closing).toEqual({
      left: { fragment: 1, orientation: 1, start: 240, end: 320 },
      right: { fragment: 0, orientation: 1, start: 0, end: 80 },
      sequence: C + D,
      length: 80,
      closure: true,
      productWindows: [{ start: 0, end: 80 }],
    });
    // The closing overlap is trimmed from the end of the concatenation, so the
    // retained copy of the shared bases is the circle's first 80 bases.
    expect(CIRCLE.slice(0, 80)).toBe(C + D);
    expect(CIRCLE.slice(CIRCLE.length - 80)).not.toBe(C + D);
  });

  it("reports a direct pair's 40-base homology once, without a closure", async () => {
    const product = onlyProduct(
      await run([{ residues: DIRECT_VECTOR }, { residues: DIRECT_INSERT }], { circular: false }),
    );

    expect(product.circular).toBe(false);
    expect(product.residues).toBe(DIRECT_LINEAR);
    expect(product.residues).toHaveLength(300);
    expect(product.terminalJunctions).toEqual([
      {
        left: { fragment: 0, orientation: 1, start: 130, end: 170 },
        right: { fragment: 1, orientation: 1, start: 0, end: 40 },
        sequence: DIRECT_HOMOLOGY,
        length: 40,
        closure: false,
        productWindows: [{ start: 130, end: 170 }],
      },
    ]);
  });

  it("marks only the last join of a circle as the closing join", async () => {
    const product = onlyProduct(
      await run([{ residues: PREPARED_VECTOR }, { residues: PREPARED_INSERT }]),
    );
    expect(product.terminalJunctions.map((junction) => junction.closure)).toEqual([false, true]);
    expect(product.terminalJunctions[1]?.productWindows).toEqual([{ start: 0, end: 80 }]);
    expect(product.terminalJunctions[0]?.productWindows).toEqual([{ start: 160, end: 240 }]);
  });

  it("maps both side intervals onto the oriented strand for a reverse insert", async () => {
    const supplied = reverseComplement(REVERSE_INSERT);
    const oriented = REVERSE_INSERT;
    const product = onlyProduct(await run([{ residues: REVERSE_VECTOR }, { residues: supplied }]));

    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: -1 },
    ]);
    expect(product.residues).toBe(
      REVERSE_CLOSING + REVERSE_BODY_A + REVERSE_HOMOLOGY + REVERSE_BODY_B,
    );
    expect(product.residues).toHaveLength(260);

    const [forward, closing] = product.terminalJunctions;
    expect(forward?.left).toEqual({ fragment: 0, orientation: 1, start: 130, end: 170 });
    expect(forward?.right).toEqual({ fragment: 1, orientation: -1, start: 0, end: 40 });
    expect(forward?.sequence).toBe(REVERSE_HOMOLOGY);
    // The right interval is on the oriented (minus-strand) prepared part.
    expect(oriented.slice(0, 40)).toBe(forward?.sequence);
    // The supplied molecule is the reverse complement: the oriented prefix is
    // its last 40 bases, so the interval is not read from the supplied strand.
    expect(supplied.slice(supplied.length - 40)).toBe(reverseComplement(REVERSE_HOMOLOGY));

    expect(closing?.left).toEqual({ fragment: 1, orientation: -1, start: 130, end: 170 });
    expect(closing?.right).toEqual({ fragment: 0, orientation: 1, start: 0, end: 40 });
    expect(closing?.sequence).toBe(REVERSE_CLOSING);
    expect(oriented.slice(130, 170)).toBe(closing?.sequence);
    expect(closing?.productWindows).toEqual([{ start: 0, end: 40 }]);
  });

  it("reports n-1 internal joins and no junction at a linear product's free ends", async () => {
    const product = onlyProduct(
      await run([{ residues: CHAIN_LEFT }, { residues: CHAIN_MIDDLE }, { residues: CHAIN_RIGHT }], {
        circular: false,
      }),
    );

    expect(product.circular).toBe(false);
    expect(product.residues).toBe(CHAIN_PRODUCT);
    expect(product.residues).toHaveLength(390);
    expect(product.terminalJunctions).toHaveLength(2);
    expect(product.terminalJunctions.every((junction) => !junction.closure)).toBe(true);
    expect(
      product.terminalJunctions.map((junction) => [junction.sequence, junction.length]),
    ).toEqual([
      [CHAIN_HOMOLOGY_0, 30],
      [CHAIN_HOMOLOGY_1, 30],
    ]);
    expect(product.terminalJunctions.map((junction) => junction.productWindows)).toEqual([
      [{ start: 110, end: 140 }],
      [{ start: 250, end: 280 }],
    ]);
    // No join sits at either free end of the 390-base product.
    for (const junction of product.terminalJunctions) {
      for (const window of junction.productWindows) {
        expect(window.start).toBeGreaterThan(0);
        expect(window.end).toBeLessThan(product.residues.length);
      }
    }
  });

  it("publishes no product window when a closing trim removed the shared bases", async () => {
    // Two identical 24-base fragments overlap 20 bases on both ends, so the
    // circle is only 8 bases and neither junction's 20-base homology survives.
    const palindromic = "GATC".repeat(6);
    const output = await run([{ residues: palindromic }, { residues: palindromic }]);

    expect(output.products).toHaveLength(2);
    for (const product of output.products) {
      expect(product.residues).toHaveLength(8);
      expect(product.terminalJunctions.map((junction) => junction.length)).toEqual([20, 20]);
      expect(product.terminalJunctions.map((junction) => junction.productWindows)).toEqual([
        [],
        [],
      ]);
      expect(product.terminalJunctions[1]?.closure).toBe(true);
    }
  });

  it("leaves the product fields it already published untouched", async () => {
    const product = onlyProduct(
      await run([{ residues: PREPARED_VECTOR }, { residues: PREPARED_INSERT }]),
    );
    expect(product.contributions).toEqual([
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 240,
        productStart: 0,
        productEnd: 240,
      },
      {
        fragment: 1,
        orientation: 1,
        sourceStart: 80,
        sourceEnd: 240,
        productStart: 240,
        productEnd: 400,
      },
    ]);
  });
});

describe("in-fusion-assembly shares the junction facts", () => {
  it("publishes the same 40-base direct homology under its own operation", async () => {
    const result = await ENGINE.run({
      schemaVersion: 1,
      requestId: "gibson-gp5-junctions-in-fusion",
      operation: "in-fusion-assembly",
      capabilityVersion: "1.0",
      parameters: {
        fragments: [{ residues: DIRECT_VECTOR }, { residues: DIRECT_INSERT }],
        circular: false,
      },
      inputs: [
        {
          kind: "sequence",
          molecule: "dna",
          topology: "linear",
          strandedness: "double",
          residues: DIRECT_VECTOR,
        },
      ],
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const output = result.outputs[0]?.value as GibsonAssemblyOutput | undefined;
    const product = output?.products[0];
    expect(product?.terminalJunctions).toEqual([
      {
        left: { fragment: 0, orientation: 1, start: 130, end: 170 },
        right: { fragment: 1, orientation: 1, start: 0, end: 40 },
        sequence: DIRECT_HOMOLOGY,
        length: 40,
        closure: false,
        productWindows: [{ start: 130, end: 170 }],
      },
    ]);
  });
});

describe("the junction output guard", () => {
  const JUNCTION = {
    left: { fragment: 0, orientation: 1, start: 160, end: 240 },
    right: { fragment: 1, orientation: 1, start: 0, end: 80 },
    sequence: "A".repeat(80),
    length: 80,
    closure: false,
    productWindows: [{ start: 160, end: 240 }],
  };
  const LEGACY_PRODUCT = {
    residues: "ACGT",
    circular: true,
    composition: [{ fragment: 0, orientation: 1 }],
    contributions: [
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 4,
        productStart: 0,
        productEnd: 4,
      },
    ],
  };

  it("keeps a product written before the field existed readable", () => {
    expect(gibsonAssemblySpec.validateExpected({ products: [LEGACY_PRODUCT] })).toBe(true);
    expect(inFusionAssemblySpec.validateExpected({ products: [LEGACY_PRODUCT] })).toBe(true);
  });

  it("accepts the junction facts and rejects malformed ones", () => {
    const valid = { products: [{ ...LEGACY_PRODUCT, terminalJunctions: [JUNCTION] }] };
    expect(gibsonAssemblySpec.validateExpected(valid)).toBe(true);

    expect(
      gibsonAssemblySpec.validateExpected({
        products: [{ ...LEGACY_PRODUCT, terminalJunctions: [{ ...JUNCTION, length: 80.5 }] }],
      }),
    ).toBe(false);
    expect(
      gibsonAssemblySpec.validateExpected({
        products: [{ ...LEGACY_PRODUCT, terminalJunctions: [{ ...JUNCTION, closure: "no" }] }],
      }),
    ).toBe(false);
    expect(
      gibsonAssemblySpec.validateExpected({
        products: [
          {
            ...LEGACY_PRODUCT,
            terminalJunctions: [
              { ...JUNCTION, left: { fragment: 0, orientation: 0, start: 0, end: 1 } },
            ],
          },
        ],
      }),
    ).toBe(false);
    expect(
      gibsonAssemblySpec.validateExpected({
        products: [
          {
            ...LEGACY_PRODUCT,
            terminalJunctions: [{ ...JUNCTION, productWindows: [{ start: 0 }] }],
          },
        ],
      }),
    ).toBe(false);
    expect(
      gibsonAssemblySpec.validateExpected({
        products: [{ ...LEGACY_PRODUCT, terminalJunctions: [{ ...JUNCTION, extra: 1 }] }],
      }),
    ).toBe(false);
    expect(
      gibsonAssemblySpec.validateExpected({
        products: [{ ...LEGACY_PRODUCT, terminalJunctions: JUNCTION }],
      }),
    ).toBe(false);
  });
});
