/**
 * Golden Gate assembly against hand-built Type IIS fixtures: the merged
 * single-fragment slice and the multi-fragment ordered extension.
 *
 * The fixtures are constructed from the enzyme's own recognition site and cut
 * offsets, not from the handler: a forward site at p cuts at p+cutFwd, a reverse
 * site at r cuts at r+siteLen-cutRev, and the overhang is the top-strand slice
 * [top, bottom). The vector uses two sites pointing away from the region to
 * replace, so one arc is the backbone and the other carries both recognition
 * sites; the insert uses two sites pointing inward, so the kept piece between
 * the cuts excludes both.
 */
import {
  moleculeDocumentFromDraft,
  parseMoleculeDocument,
  type ScienceRequest,
  type ScienceSequenceInput,
  type ScienceResult,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  FULL_ENZYME_CATALOG,
  GOLDEN_GATE_DEFAULT_ENZYME,
  GOLDEN_GATE_ENZYMES,
  GOLDEN_GATE_FIDELITY_ABSENCE,
  goldenGateInsertSummary,
  goldenGateSiteSummary,
  reverseComplement,
  type GoldenGateAssemblyOutput,
  type GoldenGateEnzyme,
} from "../src/index.js";
import { issueCodes } from "./helpers.js";

const ENGINE = createSlapGeneScienceEngine();

interface Fixture {
  readonly enzyme: GoldenGateEnzyme;
  readonly vector: string;
  readonly insert: string;
  readonly piece: string;
  readonly backbone: string;
  readonly product: string;
  readonly reverseVector: string;
  readonly reversePiece: string;
  readonly reverseProduct: string;
  readonly vectorCutA: number;
  readonly vectorCutB: number;
  readonly insertCutStart: number;
  readonly insertCutEnd: number;
}

const BACKBONE_1 = "AAAACCCCGGGGTTT";
const BACKBONE_2 = "TTTTGGGGG";
const BODY = "GGGGCCCC";
const VECTOR_CUT_A = 15;
const VECTOR_CUT_B = 47;

/**
 * Build the same topology for any enzyme in the table. The two vector sites
 * point outward (left reverse, right forward) and the two insert sites point
 * inward (left forward, right reverse), which is what leaves the insert's kept
 * piece free of recognition sites and the vector's backbone free of them too.
 */
function fixture(enzymeName: GoldenGateEnzyme): Fixture {
  const enzyme = GOLDEN_GATE_ENZYMES.find((entry) => entry.name === enzymeName);
  if (enzyme === undefined) {
    throw new Error(`missing enzyme ${enzymeName}`);
  }
  const siteLength = enzyme.site.length;
  const overhang = enzyme.cutRev - enzyme.cutFwd;
  const stufferFiller = 32 - overhang - 2 - 2 * siteLength;
  const iL = overhang === 4 ? "AAGC" : "AAG";
  const iR = overhang === 4 ? "TTGC" : "TTC";
  const reverseSite = reverseComplement(enzyme.site);
  const vector =
    BACKBONE_1 +
    iL +
    "A" +
    reverseSite +
    "C".repeat(stufferFiller) +
    enzyme.site +
    "T" +
    iR +
    BACKBONE_2;
  const insert = enzyme.site + "T" + iL + BODY + iR + "A" + reverseSite;
  const piece = iL + BODY;
  const backbone = vector.slice(VECTOR_CUT_B) + vector.slice(0, VECTOR_CUT_A);
  const product = backbone + piece;
  const reverseVector =
    BACKBONE_1 +
    reverseComplement(iR) +
    "A" +
    reverseSite +
    "C".repeat(stufferFiller) +
    enzyme.site +
    "T" +
    reverseComplement(iL) +
    BACKBONE_2;
  const reversedInsert = reverseComplement(insert);
  const reversePiece = reversedInsert.slice(enzyme.cutFwd, enzyme.cutFwd + overhang + BODY.length);
  const reverseBackbone = reverseVector.slice(VECTOR_CUT_B) + reverseVector.slice(0, VECTOR_CUT_A);
  return {
    enzyme: enzymeName,
    vector,
    insert,
    piece,
    backbone,
    product,
    reverseVector,
    reversePiece,
    reverseProduct: reverseBackbone + reversePiece,
    vectorCutA: VECTOR_CUT_A,
    vectorCutB: VECTOR_CUT_B,
    insertCutStart: enzyme.cutFwd,
    insertCutEnd: enzyme.cutFwd + overhang + BODY.length,
  };
}

const BSAI = fixture("BsaI");
const BSMBI = fixture("BsmBI");
const SAPI = fixture("SapI");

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
  inputs: readonly ScienceSequenceInput[] = [dna(BSAI.vector)],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "golden-gate-assembly-test",
    operation: "golden-gate-assembly",
    capabilityVersion: "1.0",
    parameters: parameters as ScienceRequest["parameters"],
    inputs,
  };
}

function parameters(
  fixtureValue: Fixture,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    vector: { residues: fixtureValue.vector, topology: "circular" },
    insert: { residues: fixtureValue.insert, topology: "linear" },
    ...overrides,
  };
}

async function run(
  parametersValue: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[] = [dna(BSAI.vector)],
): Promise<GoldenGateAssemblyOutput> {
  const result = await ENGINE.run(request(parametersValue, inputs));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as GoldenGateAssemblyOutput;
}

async function rejection(
  parametersValue: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[] = [dna(BSAI.vector)],
): Promise<readonly string[]> {
  const result: ScienceResult = await ENGINE.run(request(parametersValue, inputs));
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  return issueCodes(result.diagnostics);
}

describe("Golden Gate enzyme table", () => {
  it("matches the full catalog for every documented enzyme", () => {
    const names = GOLDEN_GATE_ENZYMES.map((entry) => entry.name).sort();
    expect(names).toEqual([
      "BbsI",
      "BfuAI",
      "BsaI",
      "BsmBI",
      "BspQI",
      "BtgZI",
      "Esp3I",
      "PaqCI",
      "SapI",
    ]);
    for (const enzyme of GOLDEN_GATE_ENZYMES) {
      const record = FULL_ENZYME_CATALOG.find((entry) => entry.name === enzyme.name);
      expect(record).toBeDefined();
      expect({
        site: record?.site,
        cutFwd: record?.cutFwd,
        cutRev: record?.cutRev,
        overhang: record?.overhang,
      }).toEqual({
        site: enzyme.site,
        cutFwd: enzyme.cutFwd,
        cutRev: enzyme.cutRev,
        overhang: enzyme.overhang,
      });
    }
  });

  it("defaults to BsaI and leaves four or three base 5' overhangs", () => {
    expect(GOLDEN_GATE_DEFAULT_ENZYME).toBe("BsaI");
    expect(GOLDEN_GATE_ENZYMES.find((entry) => entry.name === "BsaI")?.cutRev).toBe(11);
    expect(GOLDEN_GATE_ENZYMES.find((entry) => entry.name === "SapI")?.cutRev).toBe(11);
    expect(
      (GOLDEN_GATE_ENZYMES.find((entry) => entry.name === "SapI")?.cutRev ?? 0) -
        (GOLDEN_GATE_ENZYMES.find((entry) => entry.name === "SapI")?.cutFwd ?? 0),
    ).toBe(3);
  });
});

describe("golden-gate-assembly products", () => {
  it("assembles the BsaI forward single insert with exact residues and junctions", async () => {
    const output = await run(parameters(BSAI));
    expect(output.products).toEqual([
      {
        residues: "TTGCTTTTGGGGGAAAACCCCGGGGTTTAAGCGGGGCCCC",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
        ],
        junctions: [
          { position: 0, overhang: "TTGC" },
          { position: 28, overhang: "AAGC" },
        ],
      },
    ]);
    expect(output.products[0]?.residues).toBe(BSAI.product);
  });

  it("assembles the BsaI reverse insert by reverse-complementing the substrate", async () => {
    const output = await run({
      vector: { residues: BSAI.reverseVector, topology: "circular" },
      insert: { residues: BSAI.insert, topology: "linear" },
      insertOrientation: "reverse",
    });
    expect(output.products[0]?.residues).toBe(BSAI.reverseProduct);
    expect(output.products[0]?.residues).toBe("GCTTTTTTGGGGGAAAACCCCGGGGTTTGCAAGGGGCCCC");
    expect(output.products[0]?.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: -1 },
    ]);
    expect(output.products[0]?.junctions).toEqual([
      { position: 0, overhang: "GCTT" },
      { position: 28, overhang: "GCAA" },
    ]);
  });

  it("assembles a BsmBI fixture with the same geometry", async () => {
    const output = await run(parameters(BSMBI, { enzyme: "BsmBI" }));
    expect(output.products[0]?.residues).toBe(BSMBI.product);
    expect(output.products[0]?.junctions).toEqual([
      { position: 0, overhang: "TTGC" },
      { position: 28, overhang: "AAGC" },
    ]);
  });

  it("assembles a SapI fixture with a three-base overhang", async () => {
    const output = await run(parameters(SAPI, { enzyme: "SapI" }));
    expect(output.products[0]?.residues).toBe(SAPI.product);
    expect(output.products[0]?.residues).toHaveLength(38);
    expect(output.products[0]?.junctions).toEqual([
      { position: 0, overhang: "TTC" },
      { position: 27, overhang: "AAG" },
    ]);
  });

  it("finds a vector site that spans the circular origin", async () => {
    const shift = 43;
    const rotated = `${BSAI.vector.slice(shift)}${BSAI.vector.slice(0, shift)}`;
    const summary = goldenGateSiteSummary(rotated, "circular", "BsaI");
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    expect(summary.sites).toHaveLength(2);
    expect(summary.sites.some((site) => site.position === 57)).toBe(true);
    const output = await run({
      vector: { residues: rotated, topology: "circular" },
      insert: { residues: BSAI.insert, topology: "linear" },
    });
    // The origin moved, so the product is the same circle starting at the same
    // junction: the backbone arc is V[47..] + V[..15) before and after rotation.
    expect(output.products[0]?.residues).toBe(BSAI.product);
  });

  it("keeps the region to replace on the reverse-to-forward site arc across the origin", () => {
    // The vector's reverse site starts at 20 and its forward site at 40. After
    // rotation the site positions move; the region to replace stays the 20 bp
    // arc from the reverse site to the forward site, wrapping the origin when
    // it has to. A cut-sorted region goes negative or names the 40 bp backbone.
    for (const shift of [0, 16, 40, 43]) {
      const rotated = `${BSAI.vector.slice(shift)}${BSAI.vector.slice(0, shift)}`;
      const summary = goldenGateSiteSummary(rotated, "circular", "BsaI");
      expect(summary.ok).toBe(true);
      if (!summary.ok) return;
      expect(summary.region).toEqual({
        start: (20 - shift + 60) % 60,
        end: (40 - shift + 60) % 60,
        length: 20,
      });
    }
  });

  it("reports a palindromic junction as a warning while still assembling", async () => {
    const vector =
      BACKBONE_1 +
      "GATC" +
      "A" +
      reverseComplement("GGTCTC") +
      "C".repeat(14) +
      "GGTCTC" +
      "T" +
      "TTGC" +
      BACKBONE_2;
    const insert = "GGTCTC" + "T" + "GATC" + BODY + "TTGC" + "A" + reverseComplement("GGTCTC");
    const result = await ENGINE.run(
      request({
        vector: { residues: vector, topology: "circular" },
        insert: { residues: insert, topology: "linear" },
      }),
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "science.golden-gate-assembly.palindromic-overhang",
    );
    expect(result.diagnostics.every((entry) => entry.severity === "warning")).toBe(true);
    expect(result.diagnostics[0]?.message).toContain(GOLDEN_GATE_FIDELITY_ABSENCE);
  });

  it("reports complementary junction overhangs as a warning", async () => {
    const vector =
      BACKBONE_1 +
      "AAGC" +
      "A" +
      reverseComplement("GGTCTC") +
      "C".repeat(14) +
      "GGTCTC" +
      "T" +
      "GCTT" +
      BACKBONE_2;
    const insert = "GGTCTC" + "T" + "AAGC" + BODY + "GCTT" + "A" + reverseComplement("GGTCTC");
    const result = await ENGINE.run(
      request({
        vector: { residues: vector, topology: "circular" },
        insert: { residues: insert, topology: "linear" },
      }),
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "science.golden-gate-assembly.complementary-overhangs",
    );
  });

  it("warns about a repeated junction on a linear vector without refusing", async () => {
    const vector =
      BACKBONE_1 +
      "AAGC" +
      "A" +
      reverseComplement("GGTCTC") +
      "C".repeat(14) +
      "GGTCTC" +
      "T" +
      "AAGC" +
      BACKBONE_2;
    const insert = "GGTCTC" + "T" + "AAGC" + BODY + "AAGC" + "A" + reverseComplement("GGTCTC");
    const result = await ENGINE.run(
      request({
        vector: { residues: vector, topology: "linear" },
        insert: { residues: insert, topology: "linear" },
      }),
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "science.golden-gate-assembly.repeated-overhang",
    );
  });
});

describe("golden-gate-assembly refusals", () => {
  it("refuses an insert with no sites with the PCR-then-digest name", async () => {
    const codes = await rejection({
      vector: { residues: BSAI.vector, topology: "circular" },
      insert: { residues: "A".repeat(30), topology: "linear" },
    });
    expect(codes).toEqual(["science.golden-gate-assembly.pcr-then-digest-unsupported"]);
  });

  it("refuses zero, one or three vector sites by count", async () => {
    for (const vector of [
      "A".repeat(60),
      `${"A".repeat(20)}GGTCTC${"A".repeat(34)}`,
      `${BSAI.vector}GGTCTC`,
    ]) {
      const codes = await rejection({
        vector: { residues: vector, topology: "circular" },
        insert: { residues: BSAI.insert, topology: "linear" },
      });
      expect(codes).toEqual(["science.golden-gate-assembly.vector-site-count"]);
    }
  });

  it("refuses one or three insert sites by count", async () => {
    for (const insert of [
      `GGTCTC${"A".repeat(20)}`,
      `GGTCTC${"A".repeat(10)}GGTCTC${"A".repeat(10)}GGTCTC${"T".repeat(10)}`,
    ]) {
      const codes = await rejection({
        vector: { residues: BSAI.vector, topology: "circular" },
        insert: { residues: insert, topology: "linear" },
      });
      expect(codes).toEqual(["science.golden-gate-assembly.insert-site-count"]);
    }
  });

  it("refuses an empty kept piece when both cuts coincide", async () => {
    const insert = `GGTCTC${"T"}AAAAA${reverseComplement("GGTCTC")}${"T".repeat(12)}`;
    const codes = await rejection({
      vector: { residues: BSAI.vector, topology: "circular" },
      insert: { residues: insert, topology: "linear" },
    });
    expect(codes).toEqual(["science.golden-gate-assembly.empty-kept-piece"]);
  });

  it("refuses an insert whose kept piece starts at the molecule end", async () => {
    const insert = `${"T".repeat(5)}${reverseComplement("GGTCTC")}${"A".repeat(12)}GGTCTC${"T".repeat(5)}`;
    const codes = await rejection({
      vector: { residues: BSAI.vector, topology: "circular" },
      insert: { residues: insert, topology: "linear" },
    });
    expect(codes).toEqual(["science.golden-gate-assembly.insert-covers-whole-molecule"]);
  });

  it("refuses non-complementary overhangs with the computed ends in the message", async () => {
    const vector =
      BACKBONE_1 +
      "TTTT" +
      "A" +
      reverseComplement("GGTCTC") +
      "C".repeat(14) +
      "GGTCTC" +
      "T" +
      "CCCC" +
      BACKBONE_2;
    const result = await ENGINE.run(
      request({
        vector: { residues: vector, topology: "circular" },
        insert: { residues: BSAI.insert, topology: "linear" },
      }),
    );
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.diagnostics[0]?.code).toBe(
      "science.golden-gate-assembly.non-complementary-overhangs",
    );
    expect(result.diagnostics[0]?.message).toContain("AAGC");
    expect(result.diagnostics[0]?.message).toContain("TTTT");
  });

  it("refuses an ambiguous vector backbone when both arcs share the overhangs", async () => {
    const vector =
      BACKBONE_1 +
      "AAGC" +
      "A" +
      reverseComplement("GGTCTC") +
      "C".repeat(14) +
      "GGTCTC" +
      "T" +
      "AAGC" +
      BACKBONE_2;
    const insert = "GGTCTC" + "T" + "AAGC" + BODY + "AAGC" + "A" + reverseComplement("GGTCTC");
    const codes = await rejection({
      vector: { residues: vector, topology: "circular" },
      insert: { residues: insert, topology: "linear" },
    });
    expect(codes).toEqual(["science.golden-gate-assembly.ambiguous-vector-backbone"]);
  });

  it("refuses a non-circular product request", async () => {
    const codes = await rejection(parameters(BSAI, { circular: false }));
    expect(codes).toEqual(["science.golden-gate-assembly.non-circular-request"]);
  });

  it("refuses a circular insert because its kept piece is ambiguous", async () => {
    const codes = await rejection({
      vector: { residues: BSAI.vector, topology: "circular" },
      insert: { residues: BSAI.insert, topology: "circular" },
    });
    expect(codes).toEqual(["science.golden-gate-assembly.circular-insert"]);
  });

  it("refuses a non-ACGT residue by position", async () => {
    const codes = await rejection({
      vector: {
        residues: `${BSAI.vector.slice(0, 10)}N${BSAI.vector.slice(11)}`,
        topology: "circular",
      },
      insert: { residues: BSAI.insert, topology: "linear" },
    });
    expect(codes).toEqual(["science.golden-gate-assembly.non-acgt-residue"]);
  });

  it("refuses an RNA source input", async () => {
    const codes = await rejection(parameters(BSAI), [dna(BSAI.vector.replaceAll("T", "U"), "rna")]);
    expect(codes).toEqual(["science.golden-gate-assembly.unsupported-molecule"]);
  });

  it("rejects an enzyme outside the documented list at the parameter guard", async () => {
    const codes = await rejection(parameters(BSAI, { enzyme: "XhoI" }));
    expect(codes).toEqual(["science.invalid-parameters"]);
    const summary = goldenGateSiteSummary(BSAI.vector, "circular", "XhoI");
    expect(summary.ok).toBe(false);
    if (summary.ok) return;
    expect(summary.code).toBe("science.golden-gate-assembly.unsupported-enzyme");
  });
});

describe("Golden Gate wizard summaries", () => {
  it("reports the two vector sites and the site-to-site region", () => {
    const summary = goldenGateSiteSummary(BSAI.vector, "circular", "BsaI");
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    expect(summary.sites).toHaveLength(2);
    expect(summary.region).toEqual({ start: 20, end: 40, length: 20 });
  });

  it("reports the insert overhang blocks and kept piece", () => {
    const summary = goldenGateInsertSummary(BSAI.insert, "BsaI");
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    expect(summary.left).toBe("AAGC");
    expect(summary.leftComplement).toBe("GCTT");
    expect(summary.right).toBe("TTGC");
    expect(summary.rightComplement).toBe("GCAA");
    expect(summary.pieceStart).toBe(7);
    expect(summary.pieceEnd).toBe(19);
    expect(summary.pieceLength).toBe(12);
  });

  it("returns the PCR-then-digest refusal for a site-free insert", () => {
    const summary = goldenGateInsertSummary("A".repeat(30), "BsaI");
    expect(summary.ok).toBe(false);
    if (summary.ok) return;
    expect(summary.code).toBe("science.golden-gate-assembly.pcr-then-digest-unsupported");
  });
});

/**
 * Multi-fragment BsaI fixture. Three distinct 4-base junction overhangs keep
 * every junction identifiable: J0 is the vector backbone's left end, J1 to J3
 * are the fragments' left ends. Each fragment's right top-strand slice equals
 * the next junction's slice, which is the top-strand continuity ligation
 * produces; the vector is the same 60 bp molecule as `BSAI.vector`, whose right
 * slice is J1 and whose left is J0.
 */
const J0 = "TTGC";
const J1 = "AAGC";
const J2 = "CCAT";
const J3 = "GGAC";
const MULTI_BODY_1 = "GGGGCCCC";
const MULTI_BODY_2 = "AAAATTTT";
const MULTI_BODY_3 = "GGGGCCCC";

function bsaIInsert(left: string, body: string, right: string): string {
  return `${"GGTCTC"}T${left}${body}${right}A${reverseComplement("GGTCTC")}`;
}

const MULTI_INSERT_A = bsaIInsert(J1, MULTI_BODY_1, J2);
const MULTI_INSERT_B = bsaIInsert(J2, MULTI_BODY_2, J0);
const MULTI_INSERT_MIDDLE = bsaIInsert(J2, MULTI_BODY_2, J3);
const MULTI_INSERT_C = bsaIInsert(J3, MULTI_BODY_3, J0);
/** 28 bp backbone plus one 12 bp kept piece per fragment. */
const MULTI_BACKBONE_LENGTH = 28;
const MULTI_PIECE_LENGTH = 12;
const MULTI_PRODUCT_TWO = "TTGCTTTTGGGGGAAAACCCCGGGGTTTAAGCGGGGCCCCCCATAAAATTTT";
const MULTI_PRODUCT_THREE = `${MULTI_PRODUCT_TWO}GGACGGGGCCCC`;

function linearInsert(residues: string): Record<string, unknown> {
  return { residues, topology: "linear" };
}

function multiParameters(
  fragments: readonly Record<string, unknown>[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    vector: { residues: BSAI.vector, topology: "circular" },
    fragments,
    ...overrides,
  };
}

/** The first error diagnostic of a multi-fragment request. */
async function multiRejection(
  parametersValue: Record<string, unknown>,
): Promise<{ readonly code: string; readonly message: string }> {
  const result = await ENGINE.run(request(parametersValue));
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  const first = result.diagnostics[0];
  return { code: first?.code ?? "", message: first?.message ?? "" };
}

describe("golden-gate-assembly multiple inserts", () => {
  it("assembles two inserts in declared order with the exact product and junctions", async () => {
    const output = await run(
      multiParameters([linearInsert(MULTI_INSERT_A), linearInsert(MULTI_INSERT_B)]),
    );
    expect(output.products).toEqual([
      {
        residues: MULTI_PRODUCT_TWO,
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
          { fragment: 2, orientation: 1 },
        ],
        junctions: [
          { position: 0, overhang: J0 },
          { position: 28, overhang: J1 },
          { position: 40, overhang: J2 },
        ],
      },
    ]);
    // Length from the cut geometry: backbone plus the two kept pieces.
    expect(output.products[0]?.residues.length).toBe(
      MULTI_BACKBONE_LENGTH + 2 * MULTI_PIECE_LENGTH,
    );
  });

  it("assembles three inserts in declared order", async () => {
    const output = await run(
      multiParameters([
        linearInsert(MULTI_INSERT_A),
        linearInsert(MULTI_INSERT_MIDDLE),
        linearInsert(MULTI_INSERT_C),
      ]),
    );
    expect(output.products[0]?.residues).toBe(MULTI_PRODUCT_THREE);
    expect(output.products[0]?.residues.length).toBe(
      MULTI_BACKBONE_LENGTH + 3 * MULTI_PIECE_LENGTH,
    );
    expect(output.products[0]?.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
      { fragment: 2, orientation: 1 },
      { fragment: 3, orientation: 1 },
    ]);
    expect(output.products[0]?.junctions).toEqual([
      { position: 0, overhang: J0 },
      { position: 28, overhang: J1 },
      { position: 40, overhang: J2 },
      { position: 52, overhang: J3 },
    ]);
  });

  it("applies a per-fragment reverse orientation to the middle insert", async () => {
    const output = await run(
      multiParameters([
        linearInsert(MULTI_INSERT_A),
        {
          residues: reverseComplement(MULTI_INSERT_MIDDLE),
          topology: "linear",
          orientation: "reverse",
        },
        linearInsert(MULTI_INSERT_C),
      ]),
    );
    expect(output.products[0]?.residues).toBe(MULTI_PRODUCT_THREE);
    expect(output.products[0]?.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
      { fragment: 2, orientation: -1 },
      { fragment: 3, orientation: 1 },
    ]);
  });

  it("validates the product as a circular molecule document", async () => {
    const output = await run(
      multiParameters([linearInsert(MULTI_INSERT_A), linearInsert(MULTI_INSERT_B)]),
    );
    const product = output.products[0];
    expect(product).toBeDefined();
    const parsed = parseMoleculeDocument(
      moleculeDocumentFromDraft({
        documentId: "gg-multi-product",
        name: "Golden Gate two-insert product",
        molecule: "dna",
        topology: "circular",
        residues: product?.residues ?? "",
        features: [],
        primers: [],
      }),
    );
    expect(parsed.ok).toBe(true);
  });

  it("returns the same product for one insert through the ordered list form", async () => {
    const single = await run(parameters(BSAI));
    const listed = await run(multiParameters([linearInsert(BSAI.insert)]));
    expect(listed.products).toEqual(single.products);
  });

  it("refuses the first incompatible junction by index with both cohesive ends", async () => {
    const broken = bsaIInsert("AGGT", MULTI_BODY_2, J0);
    const failure = await multiRejection(
      multiParameters([linearInsert(MULTI_INSERT_A), linearInsert(broken)]),
    );
    expect(failure.code).toBe("science.golden-gate-assembly.incompatible-junction");
    expect(failure.message).toContain("Junction 1");
    expect(failure.message).toContain("fragment 1 to fragment 2");
    expect(failure.message).toContain(JSON.stringify(reverseComplement(J2)));
    expect(failure.message).toContain(JSON.stringify("AGGT"));
  });

  it("refuses a repeated junction overhang when the order cannot be identified", async () => {
    const failure = await multiRejection(
      multiParameters([
        linearInsert(bsaIInsert(J1, MULTI_BODY_1, J1)),
        linearInsert(bsaIInsert(J1, MULTI_BODY_2, J0)),
      ]),
    );
    expect(failure.code).toBe("science.golden-gate-assembly.duplicate-overhang");
    expect(failure.message).toContain("Junctions 1 and 2");
    expect(failure.message).toContain(JSON.stringify(J1));
  });

  it("keeps a palindromic multi-fragment junction legal and warns", async () => {
    const palindrome = "GATC";
    const result = await ENGINE.run(
      request(
        multiParameters([
          linearInsert(bsaIInsert(J1, MULTI_BODY_1, palindrome)),
          linearInsert(bsaIInsert(palindrome, MULTI_BODY_2, J0)),
        ]),
      ),
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.diagnostics.map((entry) => entry.code)).toEqual([
      "science.golden-gate-assembly.palindromic-overhang",
    ]);
    expect(result.outputs[0]?.value).toMatchObject({
      products: [{ circular: true, residues: expect.any(String) }],
    });
  });

  it("refuses an empty fragments list, a missing insert list, and both forms at once", async () => {
    expect((await multiRejection(multiParameters([]))).code).toBe(
      "science.golden-gate-assembly.empty-fragment-list",
    );
    expect(
      (await multiRejection({ vector: { residues: BSAI.vector, topology: "circular" } })).code,
    ).toBe("science.golden-gate-assembly.no-inserts");
    expect(
      (
        await multiRejection({
          vector: { residues: BSAI.vector, topology: "circular" },
          insert: linearInsert(MULTI_INSERT_A),
          fragments: [linearInsert(MULTI_INSERT_A)],
        })
      ).code,
    ).toBe("science.golden-gate-assembly.conflicting-insert-parameters");
  });

  it("refuses one or three sites, an empty kept piece and a circular fragment by name", async () => {
    const oneSite = `${"GGTCTC"}${"A".repeat(20)}`;
    const threeSites = `${"GGTCTC"}${"A".repeat(10)}GGTCTC${"A".repeat(10)}GGTCTC${"T".repeat(10)}`;
    for (const broken of [oneSite, threeSites]) {
      const failure = await multiRejection(
        multiParameters([linearInsert(MULTI_INSERT_A), linearInsert(broken)]),
      );
      expect(failure.code).toBe("science.golden-gate-assembly.insert-site-count");
      expect(failure.message).toContain("insert fragment 2");
    }
    const emptyPiece = `${"GGTCTC"}TAAAAA${reverseComplement("GGTCTC")}${"T".repeat(12)}`;
    expect(
      (
        await multiRejection(
          multiParameters([linearInsert(MULTI_INSERT_A), linearInsert(emptyPiece)]),
        )
      ).code,
    ).toBe("science.golden-gate-assembly.empty-kept-piece");
    expect(
      (
        await multiRejection(
          multiParameters([
            linearInsert(MULTI_INSERT_A),
            { residues: MULTI_INSERT_B, topology: "circular" },
          ]),
        )
      ).code,
    ).toBe("science.golden-gate-assembly.circular-insert");
  });

  it("reports a non-ACGT residue in the fragment that carries it", async () => {
    const failure = await multiRejection(
      multiParameters([
        linearInsert(MULTI_INSERT_A),
        linearInsert(`${MULTI_INSERT_B.slice(0, 5)}N${MULTI_INSERT_B.slice(6)}`),
      ]),
    );
    expect(failure.code).toBe("science.golden-gate-assembly.non-acgt-residue");
    expect(failure.message).toContain("insert fragment 2");
  });
});
