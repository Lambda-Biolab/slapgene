/**
 * GP5: the junction model consumes the science's actual terminal facts.
 *
 * The facts below are hand-written science-shaped values for hand-built
 * fixtures. The assertions are the folded blocks (a shared 80-base end is two
 * 40-base blocks), so a model that echoed a designed 40-base tail, or placed a
 * boundary from planned part lengths, cannot pass here. One case drives the
 * real science engine through the builder to pin the wire shape.
 */
import { createSlapGeneScienceEngine } from "@slapgene/science";
import type { GibsonAssemblyJunction } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import {
  JUNCTION_OVERLAP_TM_MODEL,
  junctionView,
  resolvedGibsonJunctions,
} from "../../src/renderer/src/assembly-workspace-model";
import { ASSEMBLY_CONTRACT_VERSION } from "../../src/renderer/src/assembly-contracts";
import {
  MULTI_JUNCTIONS,
  MULTI_PRODUCT_LENGTH,
  MULTI_PRODUCT_RESIDUES,
  MULTI_VECTOR_RESIDUES,
  multiBAmplicon,
  multiCAmplicon,
} from "../fixtures/gibson-linear/experiment";

// --- two 40-base blocks shared end-to-end: an actual 80-base homology ---
const A = "ACCAGTAGAATCCCGGCCGCAGTACAGACTTGTACTAATA";
const B = "ACGGGTCGATACATCAAGCACCTTGCTCACTGGCATCAGT";
const C = "CGAAACCGCGGATACTCTCCACATCGATCTATATGTCGAT";
const D = "CTTAGCAACTCTGTCGTTGATGTATCGAGCCCTACCGTTG";
const VECTOR_BODY =
  "CAAGGCAACGTACCAATAAGACTAAGGCCTCACGAGAGGCAACCAAATACCGGTACGCAGCCAGGATTAGGATGGTGGCT";
const INSERT_BODY =
  "CCGAAGAAGCAGAGCGTCCATCCATTAAGCGCTAGCAAACCGAAGAGACAATCTAAACGGGCATACTAAATCTTATAGCCTTTGAGATTTTTCTTCACCGGCAGTGGCTAATCGTATTGGAAGGCCACATGTTCGGAATACAGACGCTGTATGGCTATGT";
const PREPARED_VECTOR = C + D + VECTOR_BODY + A + B;
const CIRCLE = PREPARED_VECTOR + INSERT_BODY;

const PARTS = [
  { fragment: 0, name: "VEC", orientation: "+", occurrenceId: "occ-vec" },
  { fragment: 1, name: "INS", orientation: "+", occurrenceId: "occ-ins" },
] as const;

const PCR_PAIR_JUNCTIONS: readonly GibsonAssemblyJunction[] = [
  {
    left: { fragment: 0, orientation: 1, start: 160, end: 240 },
    right: { fragment: 1, orientation: 1, start: 0, end: 80 },
    sequence: A + B,
    length: 80,
    closure: false,
    productWindows: [{ start: 160, end: 240 }],
  },
  {
    left: { fragment: 1, orientation: 1, start: 240, end: 320 },
    right: { fragment: 0, orientation: 1, start: 0, end: 80 },
    sequence: C + D,
    length: 80,
    closure: true,
    productWindows: [{ start: 0, end: 80 }],
  },
];

/** The junction at `index`, so the assertions read the value without `?.` chains. */
function junctionAt<T>(junctions: readonly T[], index: number): T {
  const junction = junctions[index];
  if (junction === undefined) throw new Error(`no junction at ${String(index)}`);
  return junction;
}

describe("resolvedGibsonJunctions", () => {
  it("reports the actual 80-base homology and never a 40-base tail", () => {
    const junctions = resolvedGibsonJunctions({
      product: { residues: CIRCLE, circular: true },
      parts: PARTS,
      junctions: PCR_PAIR_JUNCTIONS,
    });

    expect(junctions).toHaveLength(2);
    const forward = junctionAt(junctions, 0);
    expect(forward.homology).toEqual({ sequence: A + B, length: 80 });
    expect(forward.homology.sequence).not.toBe(A);
    expect(forward.homology.sequence).not.toBe(B);
    expect(forward.left).toEqual({
      occurrenceId: "occ-vec",
      preparedStart: 160,
      preparedEnd: 240,
      wraps: false,
      orientation: "+",
    });
    expect(forward.right).toEqual({
      occurrenceId: "occ-ins",
      preparedStart: 0,
      preparedEnd: 80,
      wraps: false,
      orientation: "+",
    });
    expect(forward.leftName).toBe("VEC (forward)");
    expect(forward.rightName).toBe("INS (forward)");
    expect(forward.closure).toBe(false);
    expect(forward.product).toEqual({ start: 160, end: 240, wraps: false });
    expect(forward.windows).toEqual([{ start: 130, end: 270 }]);
  });

  it("keeps the shipped boundary at the end of the homology and the closure at the origin", () => {
    const product = { residues: CIRCLE, circular: true };
    const views = resolvedGibsonJunctions({
      product,
      parts: PARTS,
      junctions: PCR_PAIR_JUNCTIONS,
    }).map((junction) => junctionView(junction, product));

    // The forward boundary is the end of the 80 bp shared run, not its start;
    // the closing join stays at +0 even though its retained window is [0, 80).
    expect(views.map((view) => view.position)).toEqual([240, 0]);
    expect(views.map((view) => view.positionLabel)).toEqual(["+240", "+0"]);
    // The marker is still at the boundary inside the 140-base display window.
    expect(views[0]?.sequence.indexOf("|")).toBe(110);
  });

  it("tags the homology Tm with the nearest-neighbour model", () => {
    const forward = junctionAt(
      resolvedGibsonJunctions({
        product: { residues: CIRCLE, circular: true },
        parts: PARTS,
        junctions: PCR_PAIR_JUNCTIONS,
      }),
      0,
    );

    expect(forward.overlapTm.kind).toBe("model");
    if (forward.overlapTm.kind !== "model") return;
    expect(forward.overlapTm.model).toBe(JUNCTION_OVERLAP_TM_MODEL);
    expect(forward.overlapTm.model).toContain("DNA_NN4");
    expect(Number.isFinite(forward.overlapTm.celsius)).toBe(true);
    expect(forward.overlapTm.celsius).toBeGreaterThan(40);
    expect(forward.overlapTm.celsius).toBeLessThan(100);
  });

  it("reports unavailable Tm with a reason rather than a bare number", () => {
    const junction: GibsonAssemblyJunction = {
      left: { fragment: 0, orientation: 1, start: 99, end: 100 },
      right: { fragment: 1, orientation: 1, start: 0, end: 1 },
      sequence: "A",
      length: 1,
      closure: false,
      productWindows: [{ start: 99, end: 100 }],
    };
    const resolved = junctionAt(
      resolvedGibsonJunctions({
        product: { residues: "ACGT".repeat(25), circular: false },
        parts: PARTS,
        junctions: [junction],
      }),
      0,
    );
    expect(resolved.overlapTm.kind).toBe("unavailable");
    if (resolved.overlapTm.kind !== "unavailable") return;
    expect(resolved.overlapTm.reason).toContain("at least two");
  });

  it("places a circular closing join's two display windows around the origin", () => {
    const junctions = resolvedGibsonJunctions({
      product: { residues: CIRCLE, circular: true },
      parts: PARTS,
      junctions: PCR_PAIR_JUNCTIONS,
    });
    const closing = junctionAt(junctions, 1);

    expect(closing.closure).toBe(true);
    expect(closing.homology).toEqual({ sequence: C + D, length: 80 });
    // The retained copy of the closing homology is the product's first 80 bases.
    expect(CIRCLE.slice(0, 80)).toBe(C + D);
    expect(closing.product).toEqual({ start: 0, end: 80, wraps: false });
    expect(closing.windows).toEqual([
      { start: 370, end: 400 },
      { start: 0, end: 110 },
    ]);
    // The end-then-start windows are the product's upstream flank and start.
    expect(CIRCLE.slice(370, 400)).toBe(INSERT_BODY.slice(130, 160));
    expect(CIRCLE.slice(0, 80)).toBe(closing.homology.sequence);
  });

  it("maps both side intervals onto the oriented minus strand", () => {
    const homology = "CGGTACCTTCTCCATCTGTCGATAATGGATCGAGGCGCCA";
    const closing = "CCCCACCTTGGAGGATAGCTCCTCTCCCCCCTGCTCCGGC";
    const bodyA =
      "CTAAGCAGTGTACTTCCTATCCGGGGAGCCGAAAAAATTTGAGAATATTTTCCTTTGGCTAGAGAGATTCTTCCGCGCGTTCTAGCTTTA";
    const bodyB =
      "CAGAATACAGGGCTCCTTTGTCTGTCACTCTGTATTTCGATTGCCTACGGAACCGTCTAACTAATAGCCGCTAGAGCAGGCGACCACCAC";
    // The prepared vector and the forward insert; the insert is supplied as its
    // reverse complement, so the science orients it to the minus strand.
    const vector = closing + bodyA + homology;
    const insert = homology + bodyB + closing;
    const supplied = reverseComplement(insert);
    const junction: GibsonAssemblyJunction = {
      left: { fragment: 0, orientation: 1, start: 130, end: 170 },
      right: { fragment: 1, orientation: -1, start: 0, end: 40 },
      sequence: homology,
      length: 40,
      closure: false,
      productWindows: [{ start: 130, end: 170 }],
    };
    const resolved = junctionAt(
      resolvedGibsonJunctions({
        product: { residues: closing + bodyA + homology + bodyB, circular: true },
        parts: PARTS,
        junctions: [junction],
      }),
      0,
    );

    expect(resolved.right.preparedStart).toBe(0);
    expect(resolved.right.preparedEnd).toBe(40);
    expect(resolved.right.occurrenceId).toBe("occ-ins");
    // The science side orientations are kept: the left part is forward and
    // the supplied insert was oriented onto the minus strand.
    expect(resolved.left.orientation).toBe("+");
    expect(resolved.right.orientation).toBe("-");
    expect(insert.slice(resolved.right.preparedStart, resolved.right.preparedEnd)).toBe(
      resolved.homology.sequence,
    );
    // The supplied molecule is the other strand, so its prefix is not the match.
    expect(supplied.slice(0, 40)).not.toBe(resolved.homology.sequence);
    expect(supplied.slice(supplied.length - 40)).toBe(
      reverseComplement(resolved.homology.sequence),
    );
    expect(vector.slice(-40)).toBe(homology);
  });

  it("reports n-1 internal joins with no junction at a linear product's free ends", () => {
    const product =
      "CGACTGCCGGTACTCCGATATGAGTGGGTCCGTACCGCACCGGAATCGGCCCGAACGAGCGGAAACGGCATAGGCAGTCACATCAAAAAATGAGCCATGACGAAAAAGTG" +
      "CAAATAGTGAATGAAGGTATGCACATTAAG" +
      "CATCGGTATTGTCGCCCAATGTTTACTTATGAGGTAAGTACATAGTTGGTAGTACTCCTTCTAGCTGCCTGAAAGCCCCCCGCTGTCACTATGTCAGAATTGTAGGCGTA" +
      "CCTAGACGGCTGCTACCAACCGTGGGCACA" +
      "CCCTTAATTGTCTTGTCCAACTATTGCGGCTCAAGAACCAGGTATTCATGTTGACGTCAACTATTATGAAACTGACTCGTAGAGAATCTCACGTCCCCTGATGCGATATC"; // pragma: allowlist secret
    const junctions: readonly GibsonAssemblyJunction[] = [
      {
        left: { fragment: 0, orientation: 1, start: 110, end: 140 },
        right: { fragment: 1, orientation: 1, start: 0, end: 30 },
        sequence: "CAAATAGTGAATGAAGGTATGCACATTAAG",
        length: 30,
        closure: false,
        productWindows: [{ start: 110, end: 140 }],
      },
      {
        left: { fragment: 1, orientation: 1, start: 140, end: 170 },
        right: { fragment: 2, orientation: 1, start: 0, end: 30 },
        sequence: "CCTAGACGGCTGCTACCAACCGTGGGCACA",
        length: 30,
        closure: false,
        productWindows: [{ start: 250, end: 280 }],
      },
    ];
    const resolved = resolvedGibsonJunctions({
      product: { residues: product, circular: false },
      parts: [
        { fragment: 0, name: "LEFT" },
        { fragment: 1, name: "MIDDLE" },
        { fragment: 2, name: "RIGHT" },
      ],
      junctions,
    });

    expect(product).toHaveLength(390);
    expect(resolved).toHaveLength(2);
    expect(resolved.every((junction) => !junction.closure)).toBe(true);
    expect(resolved.map((junction) => junction.windows)).toEqual([
      [{ start: 80, end: 170 }],
      [{ start: 220, end: 310 }],
    ]);
    for (const junction of resolved) {
      for (const window of junction.windows) {
        expect(window.start).toBeGreaterThan(0);
        expect(window.end).toBeLessThan(product.length);
      }
    }
  });

  it("refuses to place a junction the science did not place inside the product", () => {
    const junction: GibsonAssemblyJunction = {
      left: { fragment: 0, orientation: 1, start: 200, end: 240 },
      right: { fragment: 1, orientation: 1, start: 0, end: 40 },
      sequence: "A".repeat(40),
      length: 40,
      closure: false,
      productWindows: [{ start: 200, end: 240 }],
    };
    const [resolved] = resolvedGibsonJunctions({
      product: { residues: "ACGT".repeat(25), circular: false },
      parts: PARTS,
      junctions: [junction],
    });
    expect(resolved?.product).toBeNull();
    expect(resolved?.windows).toEqual([]);
    expect(resolved?.cautions.map((caution) => caution.code)).toContain(
      "assembly.junction.unplaceable",
    );
  });

  it("cautions when a side interval does not match the shared length", () => {
    const junction: GibsonAssemblyJunction = {
      left: { fragment: 0, orientation: 1, start: 0, end: 10 },
      right: { fragment: 1, orientation: 1, start: 0, end: 40 },
      sequence: "A".repeat(40),
      length: 40,
      closure: false,
      productWindows: [{ start: 0, end: 40 }],
    };
    const [resolved] = resolvedGibsonJunctions({
      product: { residues: "ACGT".repeat(25), circular: false },
      parts: PARTS,
      junctions: [junction],
    });
    expect(resolved?.cautions.map((caution) => caution.code)).toContain(
      "assembly.junction.length-mismatch",
    );
  });

  it("returns no junctions when the science published none, never a tail fallback", () => {
    expect(
      resolvedGibsonJunctions({
        product: { residues: CIRCLE, circular: true },
        parts: PARTS,
        junctions: undefined,
      }),
    ).toEqual([]);
    expect(
      resolvedGibsonJunctions({
        product: { residues: CIRCLE, circular: true },
        parts: PARTS,
        junctions: [],
      }),
    ).toEqual([]);
  });

  it("keeps the frozen contract version and shape", () => {
    expect(ASSEMBLY_CONTRACT_VERSION).toBe(1);
    const [resolved] = resolvedGibsonJunctions({
      product: { residues: CIRCLE, circular: true },
      parts: PARTS,
      junctions: PCR_PAIR_JUNCTIONS,
    });
    expect(Object.keys(resolved ?? {}).sort()).toEqual([
      "cautions",
      "closure",
      "homology",
      "index",
      "left",
      "leftName",
      "overlapTm",
      "product",
      "right",
      "rightName",
      "windows",
    ]);
  });
});

/**
 * The wire shape: the engine's product facts feed the builder unchanged, and
 * the hand-built linear product is what the selected product would show.
 */
describe("resolvedGibsonJunctions from the science engine", () => {
  const ENGINE = createSlapGeneScienceEngine();
  const DIRECT_HOMOLOGY = "CCTGAGCAGAGTTAACTGTGAACTCACACTTCCCCGCATA";
  const DIRECT_VECTOR_BODY =
    "CTGGGGAGGCCGGTTACGAATCAATTGCGCATCGTAGCGGATAAAAAAATAGACTGGCCATAACCTGTCTTGGGCTGCGGAATGCGCGGGTGCGTGCTTCGGGCGGTCGCTACGGAACTCATGATTCATG";
  const DIRECT_INSERT_BODY =
    "CAACAAAGTATACAAGGTCGGACACAAAAACATAGAGTATCCTTGAGCATTGTCTCAAGATAAGTATACAATCTATAAGATAGCTTTAAATACTGTAATTTTCGTACGGGCTCTGCAAACCTTCAGGGCG";
  const VECTOR = DIRECT_VECTOR_BODY + DIRECT_HOMOLOGY;
  const INSERT = DIRECT_HOMOLOGY + DIRECT_INSERT_BODY;

  it("resolves a 40-base direct join from the engine's own product", async () => {
    const result = await ENGINE.run({
      schemaVersion: 1,
      requestId: "gibson-gp5-desktop",
      operation: "gibson-assembly",
      capabilityVersion: "1.0",
      parameters: {
        fragments: [{ residues: VECTOR }, { residues: INSERT }],
        circular: false,
      },
      inputs: [
        {
          kind: "sequence",
          molecule: "dna",
          topology: "linear",
          strandedness: "double",
          residues: VECTOR,
        },
      ],
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const product = result.outputs[0]?.value as
      | {
          products: {
            residues: string;
            circular: boolean;
            terminalJunctions: GibsonAssemblyJunction[];
          }[];
        }
      | undefined;
    const selected = product?.products[0];
    if (selected === undefined) throw new Error("no product");

    const resolved = resolvedGibsonJunctions({
      product: { residues: selected.residues, circular: selected.circular },
      parts: PARTS,
      junctions: selected.terminalJunctions,
    });

    expect(selected.residues).toBe(DIRECT_VECTOR_BODY + DIRECT_HOMOLOGY + DIRECT_INSERT_BODY);
    expect(selected.residues).toHaveLength(300);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.homology).toEqual({ sequence: DIRECT_HOMOLOGY, length: 40 });
    expect(resolved[0]?.left).toEqual({
      occurrenceId: "occ-vec",
      preparedStart: 130,
      preparedEnd: 170,
      wraps: false,
      orientation: "+",
    });
    expect(resolved[0]?.right.preparedStart).toBe(0);
    expect(resolved[0]?.right.preparedEnd).toBe(40);
    expect(resolved[0]?.windows).toEqual([{ start: 100, end: 200 }]);
  });

  it("resolves the three-part multi join with its actual 80-base homology", async () => {
    const fragments = [
      { residues: MULTI_VECTOR_RESIDUES },
      { residues: multiBAmplicon(22) },
      { residues: multiCAmplicon(22) },
    ];
    const result = await ENGINE.run({
      schemaVersion: 1,
      requestId: "gibson-gp5-multi",
      operation: "gibson-assembly",
      capabilityVersion: "1.0",
      parameters: { fragments, circular: false },
      inputs: [
        {
          kind: "sequence",
          molecule: "dna",
          topology: "linear",
          strandedness: "double",
          residues: fragments[0]!.residues,
        },
      ],
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const output = result.outputs[0]?.value as
      | {
          products: {
            residues: string;
            circular: boolean;
            composition: { fragment: number; orientation: 1 | -1 }[];
            terminalJunctions: GibsonAssemblyJunction[];
          }[];
        }
      | undefined;
    const selected = output?.products.find(
      (product) => product.residues === MULTI_PRODUCT_RESIDUES,
    );
    if (selected === undefined) throw new Error("no multi-part product");
    expect(selected.residues).toHaveLength(MULTI_PRODUCT_LENGTH);
    expect(selected.terminalJunctions.map((junction) => junction.length)).toEqual([40, 80]);

    const views = resolvedGibsonJunctions({
      product: { residues: selected.residues, circular: selected.circular },
      parts: [
        { fragment: 0, name: "VEC", orientation: "+" },
        { fragment: 1, name: "MID", orientation: "+" },
        { fragment: 2, name: "LAST", orientation: "+" },
      ],
      junctions: selected.terminalJunctions,
    }).map((junction) =>
      junctionView(junction, { residues: selected.residues, circular: selected.circular }),
    );

    // The second join is the two 40-base blocks end to end, and the shipped
    // boundary sits at the end of that 80-base run, not on the designed tail.
    expect(views.map((view) => view.overlapLength)).toEqual(
      MULTI_JUNCTIONS.map((junction) => junction.overlap),
    );
    expect(views.map((view) => view.position)).toEqual(
      MULTI_JUNCTIONS.map((junction) => junction.position),
    );
    expect(views.map((view) => view.positionLabel)).toEqual(["at 1801", "at 2341"]);
    expect(views[1]?.overlap).toHaveLength(80);
    expect(views[1]?.leftLabel).toBe("MID (forward)");
  });
});

function reverseComplement(residues: string): string {
  const pairs: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
  return [...residues]
    .reverse()
    .map((base) => pairs[base] ?? base)
    .join("");
}
