import { moleculeDocumentFromDraft, type ScienceEngine } from "@slapgene/core";
import {
  findSites,
  goldenGateInsertSummary,
  goldenGateSiteSummary,
  openEnzymeDefinitions,
  reverseComplement,
} from "@slapgene/science";
import { describe, expect, it } from "vitest";

import type { GoldenGateSettings } from "../../src/shared/ipc";
import {
  ASSEMBLY_MODES,
  GOLDEN_GATE_ENZYME_OPTIONS,
  GOLDEN_GATE_FIDELITY_NOTICE,
  goldenGateActiveEnzymeNames,
  goldenGateRetainedEnzyme,
  goldenGateSeedEnzyme,
  RESTRICTION_ENZYME_NAMES,
  amplifyWithPrimers,
  assemblyScienceEngine,
  assemblyStartTab,
  buildAssemblyParameters,
  buildGoldenGateFragmentsParameters,
  buildGoldenGateParameters,
  defaultAssemblyProductName,
  describeGoldenGateInsertOverhangs,
  describeGoldenGateRegion,
  designOverlappingPrimers,
  designVectorPrimers,
  draftFromDocument,
  gibsonCreation,
  gibsonJunctionCallouts,
  gibsonOverlapCalloutText,
  gibsonPairOverlaps,
  gibsonPcrCreation,
  gibsonPrimers,
  gibsonProvenanceRecord,
  goldenGateCreation,
  goldenGateFragmentReports,
  goldenGateJunctionReadouts,
  goldenGateDigestOptions,
  goldenGateDigestRefusal,
  goldenGateEnzymeOption,
  goldenGateRecognitionText,
  isVectorFreeEntry,
  parsePastedFragment,
  revalidatePrimerPair,
  runAssembly,
  type AssemblyMode,
  type AssemblyPrimerPairView,
} from "../../src/renderer/src/assembly-model";
import { assertDefined } from "./helpers/assertions";

function engine(): ScienceEngine {
  return assemblyScienceEngine();
}

/**
 * Two-fragment fixture with hand-computed terminal overlaps.
 *
 * OV1 (20 bp) is the suffix of fragment A and the prefix of fragment B;
 * OV2 (20 bp) is the suffix of fragment B and the prefix of fragment A, and
 * every longer terminal comparison mismatches by construction. So the only
 * circular product is the cycle A -> B with both junctions at exactly 20 bp:
 *
 *   length = |A| + |B| - 20 - 20 = 44 + 46 - 40 = 50 bp.
 *
 * The product string starts at fragment A's origin (the science keeps the
 * first fragment's origin at the start of a circular product), so it is A's
 * 44 residues plus the first 6 residues of B's post-overlap tail (UNIQUE_B),
 * giving exactly the 50 expected residues asserted below.
 */
const OV1 = "ACGTACGTACGTACGTACGT";
const OV2 = "GGGGAAAACCCCTTTTGGGG";
const UNIQUE_A = "CTAG";
const UNIQUE_B = "TCAAGG";
const FRAGMENT_A = OV2 + UNIQUE_A + OV1;
const FRAGMENT_B = OV1 + UNIQUE_B + OV2;
const EXPECTED_PRODUCT = FRAGMENT_A + UNIQUE_B.slice(0, 50 - FRAGMENT_A.length);

/**
 * Reverse-orientation fixture. A = Q + CC + P; B = rc(Q) + GAT + rc(P), so
 * suffix(A) == prefix(rc(B)) over P and suffix(rc(B)) == prefix(A) over Q.
 * The forward junctions mismatch, so the only cycle is A(+) -> B(-) and the
 * product length is 42 + 43 - 20 - 20 = 45 bp.
 */
const Q20 = "AGCTTGCATGCCTGCAGGTC";
const RC_Q20 = "GACCTGCAGGCATGCAAGCT";
const P20 = "GAACAGCTTATGAATATCGA";
const RC_P20 = "TCGATATTCATAAGCTGTTC";
const REVERSE_FRAG_A = Q20 + "CC" + P20;
const REVERSE_FRAG_B = RC_Q20 + "GAT" + RC_P20;

function draft(
  key: string,
  name: string,
  residues: string,
  topology: "linear" | "circular" = "linear",
) {
  return { key, name, residues, topology };
}

describe("assembly mode table", () => {
  it("maps each mode to its operation id, menu action id, label, History prefix and overlap window", () => {
    expect(ASSEMBLY_MODES.gibson.operation).toBe("gibson-assembly");
    expect(ASSEMBLY_MODES.gibson.actionId).toBe("actions:gibson");
    expect(ASSEMBLY_MODES.gibson.label).toBe("Gibson Assembly");
    expect(ASSEMBLY_MODES.gibson.historyName).toBe("GIBSON ASSEMBLY");
    expect(ASSEMBLY_MODES.gibson.overlap).toEqual({ min: 15, max: 25, target: 20 });
    expect(ASSEMBLY_MODES["in-fusion"].operation).toBe("in-fusion-assembly");
    expect(ASSEMBLY_MODES["in-fusion"].actionId).toBe("actions:in-fusion");
    expect(ASSEMBLY_MODES["in-fusion"].label).toBe("In-Fusion Cloning");
    expect(ASSEMBLY_MODES["in-fusion"].historyName).toBeNull();
    expect(ASSEMBLY_MODES["in-fusion"].overlap).toEqual({ min: 15, max: 25, target: 20 });
    expect(ASSEMBLY_MODES["golden-gate"].operation).toBe("golden-gate-assembly");
    expect(ASSEMBLY_MODES["golden-gate"].actionId).toBe("actions:golden-gate");
    expect(ASSEMBLY_MODES["golden-gate"].label).toBe("Golden Gate Assembly");
    expect(ASSEMBLY_MODES["golden-gate"].historyName).toBeNull();
    expect(ASSEMBLY_MODES["golden-gate"].overlap).toBeNull();
    expect(ASSEMBLY_MODES.hifi.operation).toBe("gibson-assembly");
    expect(ASSEMBLY_MODES.hifi.actionId).toBe("actions:nebuilder");
    expect(ASSEMBLY_MODES.hifi.label).toBe("HiFi DNA Assembly");
    expect(ASSEMBLY_MODES.hifi.historyName).toBe("HIFI DNA ASSEMBLY");
    expect(ASSEMBLY_MODES.hifi.overlap).toEqual({ min: 15, max: 25, target: 20 });
  });

  it("has every mode entry complete and exactly the four documented modes", () => {
    const modes = Object.keys(ASSEMBLY_MODES).sort();
    expect(modes).toEqual(["gibson", "golden-gate", "hifi", "in-fusion"]);
    for (const mode of modes as AssemblyMode[]) {
      const entry = ASSEMBLY_MODES[mode];
      expect(entry.mode).toBe(mode);
      expect(entry.operation.length).toBeGreaterThan(0);
      expect(entry.actionId.startsWith("actions:")).toBe(true);
      expect(entry.label.length).toBeGreaterThan(0);
      if (entry.overlap !== null) {
        expect(entry.overlap.min).toBeLessThanOrEqual(entry.overlap.target);
        expect(entry.overlap.target).toBeLessThanOrEqual(entry.overlap.max);
      }
    }
  });

  it("is frozen", () => {
    expect(Object.isFrozen(ASSEMBLY_MODES)).toBe(true);
  });

  it("starts the multi-fragment entry on the Fragments tab", () => {
    expect(assemblyStartTab("single")).toBe("vector");
    expect(assemblyStartTab("multi")).toBe("fragments");
  });

  it("starts the vector-free entry on the Fragments tab and marks it vector-free", () => {
    expect(assemblyStartTab("assemble")).toBe("fragments");
    expect(isVectorFreeEntry("assemble")).toBe(true);
    expect(isVectorFreeEntry("single")).toBe(false);
    expect(isVectorFreeEntry("multi")).toBe(false);
  });
});

describe("fragment drafts", () => {
  it("draftFromDocument copies residues verbatim and keeps topology", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "doc-asm",
      name: "Backbone",
      molecule: "dna",
      topology: "circular",
      residues: "acgtACGTtcaagg",
      features: [],
      primers: [],
    });
    expect(draftFromDocument(document)).toEqual({
      key: "doc-asm",
      name: "Backbone",
      residues: "acgtACGTtcaagg",
      topology: "circular",
    });
  });

  it("buildAssemblyParameters defaults overlap to 20 and circular to true", () => {
    const parameters = buildAssemblyParameters([
      draft("a", "A", "ACGT"),
      draft("b", "B", "TTTT", "circular"),
    ]);
    expect(parameters.overlap).toBe(20);
    expect(parameters.circular).toBe(true);
    expect(parameters.fragments).toEqual([
      { residues: "ACGT", circular: false },
      { residues: "TTTT", circular: true },
    ]);
  });

  it("buildAssemblyParameters honours explicit options", () => {
    const parameters = buildAssemblyParameters([], { overlap: 15, circular: false });
    expect(parameters.overlap).toBe(15);
    expect(parameters.circular).toBe(false);
    expect(parameters.fragments).toEqual([]);
  });
});

describe("parsePastedFragment", () => {
  it("removes whitespace, upper-cases and keeps the IUPAC DNA alphabet", () => {
    const outcome = parsePastedFragment("  acgtn\r\n ryswk mbdhv \t");
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.draft.residues).toBe("ACGTNRYSWKMBDHV");
      expect(outcome.draft.name).toBe("Pasted fragment");
      expect(outcome.draft.topology).toBe("linear");
    }
  });

  it("carries the caller's key and name", () => {
    const outcome = parsePastedFragment("acgt", { key: "paste-2", name: "Insert" });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.draft.key).toBe("paste-2");
      expect(outcome.draft.name).toBe("Insert");
    }
  });

  it("refuses empty pasted text by name", () => {
    const outcome = parsePastedFragment("  \n\t ");
    expect(outcome).toEqual({
      ok: false,
      code: "assembly.paste.empty",
      message: expect.stringContaining("no sequence characters"),
    });
  });

  it("refuses a non-IUPAC character by name and position instead of dropping it", () => {
    const outcome = parsePastedFragment("acgtZacgt");
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("assembly.paste.non-iupac");
      expect(outcome.message).toContain('"Z"');
      expect(outcome.message).toContain("position 4");
    }
  });

  it("refuses a FASTA header instead of dropping the angle bracket", () => {
    const outcome = parsePastedFragment(">my seq\nACGT");
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("assembly.paste.non-iupac");
      expect(outcome.message).toContain('">"');
      expect(outcome.message).toContain("position 0");
    }
  });

  it("refuses RNA uracil as non-IUPAC DNA", () => {
    const outcome = parsePastedFragment("ACGU");
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("assembly.paste.non-iupac");
      expect(outcome.message).toContain('"U"');
    }
  });
});

describe("runAssembly refusals", () => {
  it("passes the too-few-fragments refusal through verbatim (gibson)", async () => {
    const outcome = await runAssembly(engine(), "gibson", [draft("a", "A", FRAGMENT_A)]);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.mode).toBe("gibson");
      expect(outcome.code).toBe("science.gibson-assembly.too-few-fragments");
      expect(outcome.message).toContain("at least two fragments");
    }
  });

  it("passes the no-product refusal through verbatim (in-fusion, linear allowed)", async () => {
    const outcome = await runAssembly(
      engine(),
      "in-fusion",
      [draft("a", "A", "AAAAAAAAAAAAAAAAAAAAAAAA"), draft("b", "B", "CCCCCCCCCCCCCCCCCCCCCCCC")],
      { circular: false },
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.mode).toBe("in-fusion");
      expect(outcome.code).toBe("science.in-fusion-assembly.no-product");
      expect(outcome.message).toContain("terminal homology of at least 20 bases");
    }
  });

  it("names the circular-only refusal when circular products are required", async () => {
    const outcome = await runAssembly(
      engine(),
      "gibson",
      [draft("a", "A", "AAAAAAAAAAAAAAAAAAAAAAAA"), draft("b", "B", "CCCCCCCCCCCCCCCCCCCCCCCC")],
      {},
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("science.gibson-assembly.no-circular-product");
    }
  });
});

describe("runAssembly products", () => {
  it("assembles the two-fragment fixture into one 50 bp circular product", async () => {
    // Hand-computed: |A| + |B| - 20 - 20 = 44 + 46 - 40 = 50, both junctions
    // at exactly the default 20 bp overlap. Length and circular are asserted
    // independently.
    const outcome = await runAssembly(engine(), "gibson", [
      draft("a", "Fragment A", FRAGMENT_A),
      draft("b", "Fragment B", FRAGMENT_B),
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    const product = outcome.products[0];
    expect(product?.length).toBe(50);
    expect(product?.topology).toBe("circular");
    expect(product?.residues).toBe(EXPECTED_PRODUCT);
    expect(product?.composition).toEqual([
      { part: 0, name: "Fragment A", orientation: "+" },
      { part: 1, name: "Fragment B", orientation: "+" },
    ]);
  });

  it("resolves composition to draft names with reverse orientation marked", async () => {
    // Hand-computed: 42 + 43 - 20 - 20 = 45, one cycle A(+) -> B(-).
    const outcome = await runAssembly(engine(), "in-fusion", [
      draft("a", "Left arm", REVERSE_FRAG_A),
      draft("b", "Right arm", REVERSE_FRAG_B),
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    const product = outcome.products[0];
    expect(product?.length).toBe(45);
    expect(product?.topology).toBe("circular");
    expect(product?.composition).toEqual([
      { part: 0, name: "Left arm", orientation: "+" },
      { part: 1, name: "Right arm", orientation: "-" },
    ]);
  });
});

describe("Gibson overlapping primer design", () => {
  it("requests the pair in assembly order and copies the vector tails", async () => {
    const outcome = await designOverlappingPrimers(
      engine(),
      [draft("v", "Vector", FRAGMENT_A), draft("i", "Insert", FRAGMENT_B)],
      { targetTmCelsius: 60, overlapMode: "fixed40" },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pairs).toHaveLength(2);
    const vectorPair = outcome.pairs[0];
    const insertPair = outcome.pairs[1];
    expect(insertPair?.forward.tail).toBe(FRAGMENT_A.slice(-40));
    expect(insertPair?.reverse.tail).toBe(reverseComplement(FRAGMENT_A.slice(0, 40)));
    expect(insertPair?.forward.overlapLength).toBe(40);
    expect(insertPair?.reverse.overlapLength).toBe(40);
    expect(insertPair?.forward.overlapTmCelsius).toBeTypeOf("number");
    expect(vectorPair?.forward.tail).toBe(FRAGMENT_B.slice(-40));
    expect(vectorPair?.reverse.tail).toBe(reverseComplement(FRAGMENT_B.slice(0, 40)));
  });

  it("forwards the optional 5' phosphorylation flag without changing the design", async () => {
    const drafts = [draft("v", "Vector", FRAGMENT_A), draft("i", "Insert", FRAGMENT_B)];
    const options = { targetTmCelsius: 60, overlapMode: "fixed40" } as const;
    const off = await designOverlappingPrimers(engine(), drafts, options);
    const on = await designOverlappingPrimers(engine(), drafts, {
      ...options,
      phosphorylate5Prime: true,
    });
    expect(off.ok && on.ok).toBe(true);
    if (!off.ok || !on.ok) return;

    // Optional synthesis metadata never changes a tail, a sequence or an
    // overlap; only the published flag moves.
    expect(on.pairs).toHaveLength(off.pairs.length);
    for (const [index, pair] of on.pairs.entries()) {
      expect(pair.forward.sequence).toBe(off.pairs[index]?.forward.sequence);
      expect(pair.reverse.sequence).toBe(off.pairs[index]?.reverse.sequence);
      expect(pair.forward.tail).toBe(off.pairs[index]?.forward.tail);
      expect(pair.reverse.tail).toBe(off.pairs[index]?.reverse.tail);
      expect(pair.forward.phosphorylated5Prime).toBe(true);
      expect(pair.reverse.phosphorylated5Prime).toBe(true);
    }
    for (const pair of off.pairs) {
      expect(pair.forward.phosphorylated5Prime).toBe(false);
      expect(pair.reverse.phosphorylated5Prime).toBe(false);
    }
  });

  it("passes the independent overlap target through to the arm search", async () => {
    const drafts = [draft("v", "Vector", FRAGMENT_A), draft("i", "Insert", FRAGMENT_B)];
    const bindingTarget = await designOverlappingPrimers(engine(), drafts, {
      targetTmCelsius: 60,
      overlapMode: "tm",
    });
    const overlapTarget = await designOverlappingPrimers(engine(), drafts, {
      targetTmCelsius: 60,
      overlapMode: "tm",
      overlapTmTarget: 50,
    });
    expect(bindingTarget.ok && overlapTarget.ok).toBe(true);
    if (!bindingTarget.ok || !overlapTarget.ok) return;
    // The legacy search follows each fragment's ~59 °C binding Tm; a 50 °C
    // target selects shorter arms at both junctions.
    expect(bindingTarget.pairs.map((pair) => pair.forward.overlapLength)).toEqual([20, 23]);
    expect(overlapTarget.pairs.map((pair) => pair.forward.overlapLength)).toEqual([16, 17]);
    expect(overlapTarget.pairs[0]?.forward.overlapTmCelsius).toBeCloseTo(49.83, 1);
    expect(overlapTarget.pairs[1]?.forward.overlapTmCelsius).toBeCloseTo(50.86, 1);
  });

  it("designs the mode's overlap window and keeps the fixed-40 arm at 40", async () => {
    const drafts = [draft("v", "Vector", FRAGMENT_A), draft("i", "Insert", FRAGMENT_B)];
    // The HiFi row ships the same evidence-backed window as Gibson today, so a
    // design with its row matches the default request.
    const fromRow = await designOverlappingPrimers(engine(), drafts, {
      targetTmCelsius: 60,
      overlapMode: "tm",
      overlapTmTarget: 50,
      ...(ASSEMBLY_MODES.hifi.overlap === null
        ? {}
        : { overlapWindow: ASSEMBLY_MODES.hifi.overlap }),
    });
    const fromDefault = await designOverlappingPrimers(engine(), drafts, {
      targetTmCelsius: 60,
      overlapMode: "tm",
      overlapTmTarget: 50,
    });
    expect(fromRow.ok && fromDefault.ok).toBe(true);
    if (!fromRow.ok || !fromDefault.ok) return;
    expect(fromRow.pairs).toEqual(fromDefault.pairs);

    // A narrower window is read, not ignored: every arm now fits inside it.
    const narrowed = await designOverlappingPrimers(engine(), drafts, {
      targetTmCelsius: 60,
      overlapMode: "tm",
      overlapTmTarget: 50,
      overlapWindow: { min: 18, max: 20, target: 19 },
    });
    expect(narrowed.ok).toBe(true);
    if (!narrowed.ok) return;
    for (const pair of narrowed.pairs) {
      for (const primer of [pair.forward, pair.reverse]) {
        expect(primer.overlapLength).toBeGreaterThanOrEqual(18);
        expect(primer.overlapLength).toBeLessThanOrEqual(20);
      }
    }

    // The fixed-40 arm wins unchanged even when a window is supplied.
    const fixed = await designOverlappingPrimers(engine(), drafts, {
      targetTmCelsius: 60,
      overlapMode: "fixed40",
      overlapWindow: { min: 18, max: 20, target: 19 },
    });
    expect(fixed.ok).toBe(true);
    if (!fixed.ok) return;
    for (const pair of fixed.pairs) {
      expect(pair.forward.overlapLength).toBe(40);
      expect(pair.reverse.overlapLength).toBe(40);
    }
  });

  it("amplifies the fragment with both tails and reports the source span", async () => {
    const outcome = await designOverlappingPrimers(
      engine(),
      [draft("v", "Vector", FRAGMENT_A), draft("i", "Insert", FRAGMENT_B)],
      { targetTmCelsius: 60, overlapMode: "fixed40" },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const pair = outcome.pairs[1];
    expect(pair).toBeDefined();
    if (pair === undefined) return;
    const amplified = await amplifyWithPrimers(
      engine(),
      draft("i", "Insert", FRAGMENT_B),
      { forward: pair.forward.sequence, reverse: pair.reverse.sequence },
      false,
    );
    expect(amplified.ok).toBe(true);
    if (!amplified.ok) return;
    expect(amplified.residues).toBe(
      `${FRAGMENT_A.slice(-40)}${FRAGMENT_B}${FRAGMENT_A.slice(0, 40)}`,
    );
    expect(amplified.length).toBe(126);
  });

  it("refuses a single grouped input through the science diagnostic", async () => {
    const outcome = await designOverlappingPrimers(engine(), [draft("v", "Vector", FRAGMENT_A)], {
      targetTmCelsius: 60,
      overlapMode: "tm",
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("science.overlapping-primer-design.too-few-fragments");
    }
  });

  it("designs a vector PCR pair and the full-length amplicon", async () => {
    const outcome = await designVectorPrimers(
      engine(),
      draft("v", "Vector", FRAGMENT_A, "circular"),
      60,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.design.amplicon.length).toBe(FRAGMENT_A.length);
    expect(outcome.design.forward.sequence.length).toBeGreaterThanOrEqual(18);
    expect(outcome.design.reverse.sequence.length).toBeGreaterThanOrEqual(18);
  });

  it("turns the designed tails into the guide's overlap callouts", async () => {
    const outcome = await designOverlappingPrimers(
      engine(),
      [draft("v", "Vector", FRAGMENT_A), draft("i", "Insert", FRAGMENT_B)],
      { targetTmCelsius: 60, overlapMode: "fixed40" },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const pair = outcome.pairs[1];
    expect(pair).toBeDefined();
    if (pair === undefined) return;
    const callouts = gibsonPairOverlaps(pair);
    expect(callouts).toHaveLength(2);
    expect(callouts[0]).toMatchObject({
      side: "forward",
      length: 40,
      sequence: FRAGMENT_A.slice(-40),
    });
    expect(callouts[1]).toMatchObject({
      side: "reverse",
      length: 40,
      sequence: reverseComplement(FRAGMENT_A.slice(0, 40)),
    });
    expect(gibsonOverlapCalloutText(callouts[0]!)).toMatch(/^40 bp Tm \d+ °C$/u);
    expect(gibsonPairOverlaps(null)).toEqual([]);
  });

  it("attributes one junction callout per boundary in planned order", () => {
    const pair = (
      forwardTail: string,
      reverseTail: string,
      overlapTmCelsius: number,
    ): AssemblyPrimerPairView => ({
      forward: {
        name: "f",
        sequence: forwardTail,
        bindingRegion: "",
        tail: forwardTail,
        siteExtension: "",
        overlapLength: forwardTail.length,
        tmCelsius: 60,
        overlapTmCelsius,
        gcPercent: 50,
        bindingStart: 0,
        bindingEnd: 0,
      },
      reverse: {
        name: "r",
        sequence: reverseTail,
        bindingRegion: "",
        tail: reverseTail,
        siteExtension: "",
        overlapLength: reverseTail.length,
        tmCelsius: 60,
        overlapTmCelsius,
        gcPercent: 50,
        bindingStart: 0,
        bindingEnd: 0,
      },
    });
    const vector = { name: "VEC", pair: null };
    const two = gibsonJunctionCallouts([
      vector,
      { name: "A", pair: pair("A".repeat(40), "C".repeat(40), 70) },
    ]);
    expect(two.map((callout) => `${callout.partName}:${callout.side}`)).toEqual([
      "A:forward",
      "A:reverse",
    ]);
    expect(two[0]).toMatchObject({ length: 40, sequence: "A".repeat(40), tmCelsius: 70 });

    const three = gibsonJunctionCallouts([
      vector,
      { name: "A", pair: pair("A".repeat(40), "C".repeat(40), 70) },
      { name: "B", pair: pair("G".repeat(40), "T".repeat(40), 72) },
      { name: "C", pair: pair("C".repeat(40), "A".repeat(40), 68) },
    ]);
    expect(three.map((callout) => `${callout.partName}:${callout.side}`)).toEqual([
      "A:forward",
      "B:forward",
      "C:forward",
      "C:reverse",
    ]);
    // A linear product has no closure, so it stops at the last boundary.
    expect(
      gibsonJunctionCallouts(
        [
          vector,
          { name: "A", pair: pair("A".repeat(40), "C".repeat(40), 70) },
          { name: "B", pair: pair("G".repeat(40), "T".repeat(40), 72) },
        ],
        false,
      ).map((callout) => `${callout.partName}:${callout.side}`),
    ).toEqual(["A:forward", "B:forward"]);
    // A direct part contributes no callout rather than an empty one.
    expect(gibsonJunctionCallouts([vector, { name: "A", pair: null }])).toEqual([]);
  });

  it("names one GIBSON ASSEMBLY History node with the PCR parameters", () => {
    const creation = gibsonCreation({
      vectorName: "pIB2",
      vectorLinearization: "restriction",
      enzyme: "SmaI",
      site: { label: "SmaI (691)", cut: 690 },
      vectorRegion: null,
      vectorPrimers: null,
      fragments: [
        {
          name: "pEGFP-1",
          orientation: "forward",
          region: { start: 96, end: 816, length: 720 },
          ampliconLength: 752,
          primers: {
            forward: { name: "fragment_2_forward", sequence: "ACGTACGT" },
            reverse: { name: "fragment_2_reverse", sequence: "TGCATGCA" },
          },
          overlaps: [
            { length: 15, tmCelsius: 52 },
            { length: 17, tmCelsius: 50 },
          ],
        },
      ],
      productLength: 6270,
    });
    expect(creation.label).toBe(
      "GIBSON ASSEMBLY: Insert at SmaI (691), Overlap and insert 1..720 (PCR Amplify 97..816) · 6270 bp",
    );
    expect(creation.parameters).toMatchObject({
      operation: "gibson-assembly",
      vector: {
        name: "pIB2",
        linearization: "restriction",
        enzyme: "SmaI",
        site: { label: "SmaI (691)", cut: 690 },
      },
      fragments: [
        {
          name: "pEGFP-1",
          orientation: "forward",
          region: { start: 96, end: 816, length: 720 },
          amplicon: { length: 752 },
          primers: {
            forward: { name: "fragment_2_forward", sequence: "ACGTACGT" },
            reverse: { name: "fragment_2_reverse", sequence: "TGCATGCA" },
          },
          overlaps: [
            { length: 15, tmCelsius: 52 },
            { length: 17, tmCelsius: 50 },
          ],
        },
      ],
      pcr: {
        template: "pEGFP-1",
        region: { start: 96, end: 816, length: 720 },
        primers: {
          forward: { name: "fragment_2_forward" },
          reverse: { name: "fragment_2_reverse" },
        },
      },
      length: 6270,
    });
  });

  it("takes the History prefix from the mode, keeping Gibson's bytes unchanged", () => {
    const input = {
      vectorName: "pIB2",
      vectorLinearization: "restriction" as const,
      enzyme: "SmaI",
      site: { label: "SmaI (691)", cut: 690 },
      vectorRegion: null,
      vectorPrimers: null,
      fragments: [
        {
          name: "pEGFP-1",
          orientation: "forward" as const,
          region: { start: 96, end: 816, length: 720 },
          ampliconLength: 752,
          primers: {
            forward: { name: "fragment_2_forward", sequence: "ACGTACGT" },
            reverse: { name: "fragment_2_reverse", sequence: "TGCATGCA" },
          },
          overlaps: [],
        },
      ],
      productLength: 6270,
    };
    const gibson = gibsonCreation(input).label;
    expect(gibson).toBe(
      "GIBSON ASSEMBLY: Insert at SmaI (691), Overlap and insert 1..720 (PCR Amplify 97..816) · 6270 bp",
    );
    const hifi = gibsonCreation({ ...input, historyName: "HIFI DNA ASSEMBLY" });
    expect(hifi.label).toBe(gibson.replace("GIBSON ASSEMBLY", "HIFI DNA ASSEMBLY"));
    // The chemistry is carried by the prefix only: the parameter still names
    // the operation that ran.
    expect(hifi.parameters).toMatchObject({ operation: "gibson-assembly" });
  });

  it("records one pcrs entry per amplified fragment and keeps every source", () => {
    const fragment = (name: string, index: number) => ({
      name,
      orientation: "forward" as const,
      region: { start: 20, end: 80, length: 60 },
      ampliconLength: 140,
      primers: {
        forward: { name: `fragment_${String(index)}_forward`, sequence: "ACGT" },
        reverse: { name: `fragment_${String(index)}_reverse`, sequence: "TGCA" },
      },
      overlaps: [],
    });
    const sources = ["VEC", "A", "B", "C"].map((name, index) => ({
      name,
      role: index === 0 ? ("vector" as const) : ("insert" as const),
      documentId: `doc-${name}`,
      length: 200,
      productSpan: { start: index * 60, end: index * 60 + 60 },
    }));
    const creation = gibsonCreation({
      vectorName: "VEC",
      vectorLinearization: "restriction",
      enzyme: "SmaI",
      site: { label: "SmaI (64)", cut: 63 },
      vectorRegion: null,
      vectorPrimers: null,
      fragments: [fragment("A", 2), fragment("B", 3), fragment("C", 4)],
      productLength: 380,
      sources,
    });
    expect(creation.label).toContain("Fragment 1 Overlap and insert 1..60");
    expect(creation.label).toContain("Fragment 2 Overlap and insert 1..60");
    expect(creation.label).toContain("Fragment 3 Overlap and insert 1..60");
    expect(creation.label).toContain(
      "(PCR Amplify 21..80) (PCR Amplify 21..80) (PCR Amplify 21..80)",
    );
    expect(creation.parameters).not.toHaveProperty("pcr");
    expect(creation.parameters["pcrs"]).toEqual([
      expect.objectContaining({ template: "A" }),
      expect.objectContaining({ template: "B" }),
      expect.objectContaining({ template: "C" }),
    ]);
    expect(creation.parameters["sources"]).toHaveLength(4);
  });

  it("records the chosen product only when several products were valid", () => {
    const input = {
      vectorName: "pIB2",
      vectorLinearization: "direct" as const,
      enzyme: null,
      site: null,
      vectorRegion: null,
      vectorPrimers: null,
      fragments: [],
      productLength: 500,
    };
    expect(gibsonCreation(input).parameters).not.toHaveProperty("product");
    expect(
      gibsonCreation({ ...input, productSelection: { index: 1, count: 2 } }).parameters,
    ).toMatchObject({ product: { index: 1, count: 2 } });
  });

  it("labels a replaced vector region when the site pair is chosen", () => {
    const creation = gibsonCreation({
      vectorName: "pIB2",
      vectorLinearization: "restriction",
      enzyme: "EcoRI",
      site: null,
      vectorRegion: { start: 5, end: 13, length: 8 },
      vectorPrimers: null,
      fragments: [
        {
          name: "Insert",
          orientation: "forward",
          region: { start: 0, end: 60, length: 60 },
          ampliconLength: null,
          primers: null,
          overlaps: [],
        },
      ],
      productLength: 100,
    });
    expect(creation.label).toBe(
      "GIBSON ASSEMBLY: Replace vector region 6..13, Overlap and insert 1..60 · 100 bp",
    );
    expect(creation.parameters.vector).toMatchObject({
      name: "pIB2",
      linearization: "restriction",
      enzyme: "EcoRI",
      replace: { start: 5, end: 13, length: 8 },
    });
  });

  it("records a range replacement as replace-region with its removed span", () => {
    const creation = gibsonCreation({
      vectorName: "pIB2",
      vectorLinearization: "replace-region",
      enzyme: null,
      site: null,
      vectorRegion: { start: 2758, end: 3347, length: 589 },
      vectorPrimers: null,
      fragments: [
        {
          name: "Insert",
          orientation: "forward",
          region: { start: 0, end: 60, length: 60 },
          ampliconLength: null,
          primers: null,
          overlaps: [],
        },
      ],
      productLength: 6706,
    });
    expect(creation.label).toContain("Replace vector region 2759..3347");
    expect(creation.parameters.vector).toMatchObject({
      name: "pIB2",
      linearization: "replace-region",
      replace: { start: 2758, end: 3347, length: 589 },
    });
    // The restriction fields belong to the path that ran, not to the one the
    // tab still holds in state.
    expect(creation.parameters.vector).not.toHaveProperty("enzyme");
    expect(creation.parameters.vector).not.toHaveProperty("site");
  });

  it("records a vector PCR pair inside the same Gibson creation node", () => {
    const creation = gibsonCreation({
      vectorName: "pIB2",
      vectorLinearization: "pcr",
      enzyme: null,
      site: null,
      vectorRegion: null,
      vectorPrimers: {
        forward: { name: "vector_forward", sequence: "ACGTACGT" },
        reverse: { name: "vector_reverse", sequence: "TGCATGCA" },
        ampliconLength: 200,
      },
      fragments: [
        {
          name: "pEGFP-1",
          orientation: "forward",
          region: { start: 0, end: 60, length: 60 },
          ampliconLength: 140,
          primers: {
            forward: { name: "fragment_2_forward", sequence: "ACGTACGT" },
            reverse: { name: "fragment_2_reverse", sequence: "TGCATGCA" },
          },
          overlaps: [{ length: 40, tmCelsius: 60 }],
        },
      ],
      productLength: 260,
    });
    expect(creation.label).toContain("Insert into the PCR-linearized vector");
    expect(creation.parameters.vector).toMatchObject({
      name: "pIB2",
      linearization: "pcr",
      pcr: {
        primers: {
          forward: { name: "vector_forward", sequence: "ACGTACGT" },
          reverse: { name: "vector_reverse", sequence: "TGCATGCA" },
        },
        length: 200,
      },
    });
  });

  it("names the PCR junction and records the regenerated half-sites", () => {
    const creation = gibsonCreation({
      vectorName: "pIB2",
      vectorLinearization: "pcr",
      enzyme: null,
      site: null,
      vectorRegion: null,
      pcrJunction: 60,
      vectorPrimers: null,
      fragments: [
        {
          name: "pEGFP-1",
          orientation: "forward",
          region: { start: 0, end: 60, length: 60 },
          ampliconLength: 146,
          primers: {
            forward: { name: "fragment_2_forward", sequence: "ACGTACGT" },
            reverse: { name: "fragment_2_reverse", sequence: "TGCATGCA" },
          },
          overlaps: [{ length: 40, tmCelsius: 60 }],
          regeneratedSites: [
            { site: "SmaI (64)", primer: "forward", addedBases: "GGG" },
            { site: "SmaI (64)", primer: "reverse", addedBases: "GGG" },
          ],
        },
      ],
      productLength: 266,
    });
    // The label names the original-frame position (0-based 60 reads as 61).
    expect(creation.label).toBe(
      "GIBSON ASSEMBLY: Insert into the PCR-linearized vector at 61, Overlap and insert 1..66 (PCR Amplify 1..60) · 266 bp",
    );
    expect(creation.parameters.vector).toMatchObject({
      name: "pIB2",
      linearization: "pcr",
      junction: { position: 60 },
    });
    expect(creation.parameters.fragments).toMatchObject([
      {
        regeneratedSites: [
          { site: "SmaI (64)", primer: "forward", addedBases: "GGG" },
          { site: "SmaI (64)", primer: "reverse", addedBases: "GGG" },
        ],
      },
    ]);
  });

  it("ignores a stale enzyme, site or region outside the restriction path", () => {
    const creation = gibsonCreation({
      vectorName: "pIB2",
      vectorLinearization: "pcr",
      // The dialog keeps the previous restriction controls in state; a PCR
      // vector must not claim the insert landed at that restriction site.
      enzyme: "SmaI",
      site: { label: "SmaI (64)", cut: 63 },
      vectorRegion: { start: 63, end: 100, length: 37 },
      vectorPrimers: null,
      fragments: [
        {
          name: "Insert",
          orientation: "forward",
          region: { start: 0, end: 60, length: 60 },
          ampliconLength: null,
          primers: null,
          overlaps: [],
        },
      ],
      productLength: 260,
    });
    expect(creation.label).toBe(
      "GIBSON ASSEMBLY: Insert into the PCR-linearized vector, Overlap and insert 1..60 · 260 bp",
    );
    expect(creation.parameters.vector).toEqual({
      name: "pIB2",
      linearization: "pcr",
    });
  });

  it("lists the curated restriction catalogue for the Vector tab", () => {
    expect(RESTRICTION_ENZYME_NAMES).toContain("EcoRI");
    expect(RESTRICTION_ENZYME_NAMES).toContain("SmaI");
    expect(RESTRICTION_ENZYME_NAMES).not.toContain("BsaI");
  });
});

/**
 * The E2E restriction fixture, hand-checked: a 200 bp circular vector with one
 * SmaI site at index 60 (cut at 63) and a 60 bp linear insert. A 40 bp fixed
 * overlap pair makes a 40 + 60 + 40 = 140 bp amplicon, so the circle is
 * 200 + 140 - 40 - 40 = 260 bp and starts at the vector's cut origin.
 */
const GIBSON_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA";
const GIBSON_FRAGMENT = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";
const GIBSON_CUT = 63;

describe("Gibson restriction and template fixture", () => {
  it("assembles the designed 140 bp amplicon into the 260 bp circle", async () => {
    const vector = `${GIBSON_VECTOR.slice(GIBSON_CUT)}${GIBSON_VECTOR.slice(0, GIBSON_CUT)}`;
    const design = await designOverlappingPrimers(
      engine(),
      [draft("v", "Vector", vector), draft("i", "Insert", GIBSON_FRAGMENT)],
      { targetTmCelsius: 60, overlapMode: "fixed40" },
    );
    expect(design.ok).toBe(true);
    if (!design.ok) return;
    const pair = design.pairs[1];
    expect(pair).toBeDefined();
    if (pair === undefined) return;
    const amplified = await amplifyWithPrimers(
      engine(),
      draft("i", "Insert", GIBSON_FRAGMENT),
      { forward: pair.forward.sequence, reverse: pair.reverse.sequence },
      false,
    );
    expect(amplified.ok).toBe(true);
    if (!amplified.ok) return;
    expect(amplified.length).toBe(140);
    const outcome = await runAssembly(engine(), "gibson", [
      draft("v", "Vector", vector),
      draft("i", "Insert", amplified.residues),
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    expect(outcome.products[0]?.length).toBe(260);
    expect(outcome.products[0]?.topology).toBe("circular");
    expect(outcome.products[0]?.residues).toBe(`${vector}${GIBSON_FRAGMENT}`);
  });

  it("carries the regenerate option into the product and restores the site", async () => {
    const vector = `${GIBSON_VECTOR.slice(GIBSON_CUT)}${GIBSON_VECTOR.slice(0, GIBSON_CUT)}`;
    const regeneration = [
      { fragmentIndex: 1, primer: "forward" as const, recognition: "CCCGGG", cutOffset: 3 },
      { fragmentIndex: 1, primer: "reverse" as const, recognition: "CCCGGG", cutOffset: 3 },
    ];

    const amplifiedProduct = async (
      regenerateSites: typeof regeneration | undefined,
    ): Promise<{ readonly length: number; readonly residues: string } | null> => {
      const design = await designOverlappingPrimers(
        engine(),
        [draft("v", "Vector", vector), draft("i", "Insert", GIBSON_FRAGMENT)],
        {
          targetTmCelsius: 60,
          overlapMode: "fixed40",
          ...(regenerateSites === undefined ? {} : { regenerateSites }),
        },
      );
      if (!design.ok) return null;
      const pair = design.pairs[1];
      if (pair === undefined) return null;
      // The view maps the science's siteExtension, so the extension the product
      // receives is the one the primer row shows.
      expect(pair.forward.siteExtension).toBe(regenerateSites === undefined ? "" : "GGG");
      expect(pair.reverse.siteExtension).toBe(regenerateSites === undefined ? "" : "GGG");
      const amplified = await amplifyWithPrimers(
        engine(),
        draft("i", "Insert", GIBSON_FRAGMENT),
        { forward: pair.forward.sequence, reverse: pair.reverse.sequence },
        false,
      );
      if (!amplified.ok) return null;
      expect(amplified.length).toBe(regenerateSites === undefined ? 140 : 146);
      const outcome = await runAssembly(engine(), "gibson", [
        draft("v", "Vector", vector),
        draft("i", "Insert", amplified.residues),
      ]);
      if (!outcome.ok) return null;
      const product = outcome.products[0];
      return product === undefined ? null : { length: product.length, residues: product.residues };
    };

    const unchecked = await amplifiedProduct(undefined);
    const checked = await amplifiedProduct(regeneration);
    expect(unchecked).not.toBeNull();
    expect(checked).not.toBeNull();
    if (unchecked === null || checked === null) return;

    // Both extensions are additive: the product is exactly six bases longer.
    expect(checked.length - unchecked.length).toBe(6);

    // Objective product oracle over one circular turn: the science site search
    // finds SmaI in the checked product and none in the unchecked one. The
    // regenerated site sits at the vector/insert junction and across the
    // circular boundary, so the scan runs one turn plus a wrap.
    const smaI = openEnzymeDefinitions().filter((enzyme) => enzyme.name === "SmaI");
    const circularSites = (residues: string) =>
      findSites(`${residues}${residues.slice(0, 6)}`, smaI).filter(
        (site) => site.position < residues.length,
      );
    expect(circularSites(unchecked.residues)).toHaveLength(0);
    const restored = circularSites(checked.residues);
    expect(restored).toHaveLength(2);
    const checkedTurn = `${checked.residues}${checked.residues.slice(0, 6)}`;
    for (const site of restored) {
      expect(checkedTurn.slice(site.position, site.position + 6)).toBe("CCCGGG");
    }
  });
});

describe("defaultAssemblyProductName", () => {
  it("names the workflow and joins fragment names", () => {
    expect(defaultAssemblyProductName("gibson", ["Backbone", "Insert"])).toBe(
      "Gibson Assembly of Backbone + Insert",
    );
    expect(defaultAssemblyProductName("in-fusion", ["V"])).toBe("In-Fusion Cloning of V");
    expect(defaultAssemblyProductName("hifi", ["A", "B"])).toBe("HiFi DNA Assembly of A + B");
  });

  it("falls back to the workflow label when no fragment has a name", () => {
    expect(defaultAssemblyProductName("gibson", ["", "  "])).toBe("Gibson Assembly product");
  });
});

/**
 * BsaI single-fragment fixture, the same hand-computed geometry the science
 * suite pins: the circular vector's reverse site at 20 and forward site at 40
 * cut at 15 and 47; the linear insert's forward site at 0 and reverse site at
 * 24 cut at 7 and 19. The product is the vector arc V[47..]+V[..15) followed by
 * the insert piece I[7..19).
 */
const GG_VECTOR = "AAAACCCCGGGGTTTAAGCAGAGACCCCCCCCCCCCCCCCGGTCTCTTTGCTTTTGGGGG";
const GG_INSERT = "GGTCTCTAAGCGGGGCCCCTTGCAGAGACC";
const GG_PRODUCT = "TTGCTTTTGGGGGAAAACCCCGGGGTTTAAGCGGGGCCCC";
const GG_REVERSE_VECTOR = "AAAACCCCGGGGTTTGCAAAGAGACCCCCCCCCCCCCCCCGGTCTCTGCTTTTTTGGGGG";
const GG_REVERSE_PRODUCT = "GCTTTTTTGGGGGAAAACCCCGGGGTTTGCAAGGGGCCCC";

const GG_PALINDROMIC_VECTOR =
  "AAAACCCCGGGGTTTGATCA" + "GAGACC" + "C".repeat(14) + "GGTCTC" + "T" + "TTGC" + "TTTTGGGGG";
const GG_PALINDROMIC_INSERT = "GGTCTC" + "T" + "GATC" + "GGGGCCCC" + "TTGC" + "A" + "GAGACC";

/**
 * Two-insert fixture with the same BsaI geometry the science suite pins: three
 * distinct junction overhangs (TTGC at the backbone's left end, AAGC at the
 * first fragment's, CCAT at the second's), so the 52 bp product is the 28 bp
 * backbone plus two 12 bp kept pieces.
 */
const GG_INSERT_A = "GGTCTCTAAGCGGGGCCCCCCATAGAGACC";
const GG_INSERT_B = "GGTCTCTCCATAAAATTTTTTGCAGAGACC";
const GG_MULTI_PRODUCT = "TTGCTTTTGGGGGAAAACCCCGGGGTTTAAGCGGGGCCCCCCATAAAATTTT";

function goldenGateDrafts(
  vector = GG_VECTOR,
  insert = GG_INSERT,
): readonly [ReturnType<typeof draft>, ReturnType<typeof draft>] {
  return [draft("v", "pGGA vector", vector, "circular"), draft("i", "msGFP insert", insert)];
}

describe("Golden Gate enzyme and digestion controls", () => {
  it("offers the nine documented enzymes with BsaI as the default", () => {
    expect(GOLDEN_GATE_ENZYME_OPTIONS.map((option) => option.name)).toEqual([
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
    expect(goldenGateEnzymeOption("BsaI")?.recognition).toBe("GGTCTC(N)↓NNNN");
    expect(goldenGateEnzymeOption("SapI")?.overhangLength).toBe(3);
    expect(goldenGateEnzymeOption("SapI")?.recognition).toBe("GCTCTTC(N)↓NNN");
    expect(goldenGateEnzymeOption("XhoI")).toBeNull();
  });

  it("bounds the picker by the stored set and replaces a now-disabled selection", () => {
    const subset: GoldenGateSettings = {
      enabledEnzymes: ["BsaI", "BsmBI"],
      defaultEnzyme: "BsmBI",
      chooseSetWhenSimulating: true,
    };
    expect(goldenGateActiveEnzymeNames(subset)).toEqual(["BsaI", "BsmBI"]);
    expect(goldenGateActiveEnzymeNames({ ...subset, chooseSetWhenSimulating: false })).toEqual(
      GOLDEN_GATE_ENZYME_OPTIONS.map((option) => option.name),
    );
    expect(goldenGateSeedEnzyme(subset)).toBe("BsmBI");
    expect(goldenGateSeedEnzyme({ ...subset, defaultEnzyme: "SapI" })).toBe("BsaI");
    expect(goldenGateRetainedEnzyme("BsaI", subset)).toBe("BsaI");
    expect(goldenGateRetainedEnzyme("SapI", subset)).toBe("BsmBI");
    expect(goldenGateRetainedEnzyme("SapI", { ...subset, chooseSetWhenSimulating: false })).toBe(
      "SapI",
    );
  });

  it("renders the recognition arrow from the cut offsets, not a local table", () => {
    expect(goldenGateRecognitionText({ site: "GGTCTC", cutFwd: 8, cutRev: 12 })).toBe(
      "GGTCTC(NN)↓NNNN",
    );
    expect(goldenGateRecognitionText({ site: "GCTCTTC", cutFwd: 8, cutRev: 11 })).toBe(
      "GCTCTTC(N)↓NNN",
    );
  });

  it("makes only Digest with <enzyme> available and names the other two refusals", () => {
    const options = goldenGateDigestOptions("BsaI");
    expect(options.map((option) => option.id)).toEqual([
      "digest",
      "pcr-then-digest",
      "other-enzymes",
    ]);
    const digest = assertDefined(options[0], "digest option");
    const pcrThenDigest = assertDefined(options[1], "PCR-then-digest option");
    const otherEnzymes = assertDefined(options[2], "other-enzymes option");
    expect(digest.label).toBe("Digest with BsaI");
    expect(digest.available).toBe(true);
    expect(pcrThenDigest.available).toBe(false);
    expect(assertDefined(pcrThenDigest.reason, "PCR-then-digest reason").code).toBe(
      "science.golden-gate-assembly.pcr-then-digest-unsupported",
    );
    expect(assertDefined(pcrThenDigest.reason, "PCR-then-digest reason").message).toContain(
      "primer design",
    );
    expect(assertDefined(otherEnzymes.reason, "other-enzymes reason").code).toBe(
      "science.golden-gate-assembly.non-type-iis-cut-unsupported",
    );
    expect(goldenGateDigestRefusal("digest", "BsaI")).toBeNull();
    expect(goldenGateDigestRefusal("pcr-then-digest", "BsaI")?.message).toContain(
      "later G07 slice",
    );
  });

  it("states that fidelity is not predicted and never shows a percentage", () => {
    expect(GOLDEN_GATE_FIDELITY_NOTICE).toContain("not predicted");
    expect(GOLDEN_GATE_FIDELITY_NOTICE).toContain("Potapov 2018");
    expect(GOLDEN_GATE_FIDELITY_NOTICE).not.toMatch(/\d+ ?%/u);
  });

  it("builds the Golden Gate request with the vector, insert and BsaI default", () => {
    const [vector, insert] = goldenGateDrafts();
    const parameters = buildGoldenGateParameters(vector, insert);
    expect(parameters).toEqual({
      enzyme: "BsaI",
      vector: { residues: GG_VECTOR, topology: "circular" },
      insert: { residues: GG_INSERT, topology: "linear" },
      insertOrientation: "forward",
      circular: true,
    });
    expect(
      buildGoldenGateParameters(vector, insert, {
        enzyme: "SapI",
        insertOrientation: "reverse",
      }).enzyme,
    ).toBe("SapI");
  });

  it("builds the ordered fragments request for more than one insert", () => {
    const [vector] = goldenGateDrafts();
    const parameters = buildGoldenGateFragmentsParameters(
      vector,
      [draft("a", "Insert A", GG_INSERT_A), draft("b", "Insert B", GG_INSERT_B)],
      { enzyme: "BsaI" },
    );
    expect(parameters).toEqual({
      enzyme: "BsaI",
      vector: { residues: GG_VECTOR, topology: "circular" },
      fragments: [
        { residues: GG_INSERT_A, topology: "linear" },
        { residues: GG_INSERT_B, topology: "linear" },
      ],
      circular: true,
    });
  });
});

describe("Golden Gate summaries", () => {
  it("describes the vector region to replace from the two sites", () => {
    const summary = goldenGateSiteSummary(GG_VECTOR, "circular", "BsaI");
    expect(describeGoldenGateRegion(summary, "BsaI")).toBe(
      "Region to replace BsaI (21)—BsaI (41) · 20 bp",
    );
  });

  it("describes the insert overhang blocks and kept piece", () => {
    const summary = goldenGateInsertSummary(GG_INSERT, "BsaI");
    expect(describeGoldenGateInsertOverhangs(summary, "BsaI")).toBe(
      "Overhangs for BsaI: AAGC/GCTT and TTGC/GCAA · kept piece 12 bp",
    );
  });

  it("names the missing insert sites instead of inventing overhangs", () => {
    const summary = goldenGateInsertSummary("A".repeat(30), "BsaI");
    expect(describeGoldenGateInsertOverhangs(summary, "BsaI")).toContain(
      "pcr-then-digest-unsupported",
    );
  });

  it("reports each fragment's own overhang blocks in declared order", () => {
    const reports = goldenGateFragmentReports(
      [
        {
          rowKey: "a",
          name: "Insert A",
          residues: GG_INSERT_A,
          topology: "linear",
          orientation: "+",
        },
        {
          rowKey: "b",
          name: "Insert B",
          residues: GG_INSERT_B,
          topology: "linear",
          orientation: "-",
        },
      ],
      "BsaI",
    );
    expect(reports).toHaveLength(2);
    expect(reports[0]).toMatchObject({
      rowKey: "a",
      name: "Insert A",
      length: 30,
      orientation: "+",
      left: "AAGC",
      right: "CCAT",
      pieceStart: 7,
      pieceEnd: 19,
      pieceLength: 12,
      error: null,
    });
    expect(reports[0]?.overhangText).toBe(
      "Overhangs for BsaI: AAGC/GCTT and CCAT/ATGG · kept piece 12 bp",
    );
    expect(reports[1]).toMatchObject({
      rowKey: "b",
      orientation: "-",
      left: "CCAT",
      right: "TTGC",
      pieceLength: 12,
    });
  });

  it("reports a circular fragment row as the science's circular-insert refusal", () => {
    const reports = goldenGateFragmentReports(
      [
        {
          rowKey: "c",
          name: "Circular fragment",
          residues: GG_INSERT_A,
          topology: "circular",
          orientation: "+",
        },
      ],
      "BsaI",
    );
    expect(reports[0]?.error?.code).toBe("science.golden-gate-assembly.circular-insert");
    expect(reports[0]?.overhangText).toContain("circular-insert");
    expect(reports[0]?.left).toBeNull();
  });

  it("names both pieces on every junction in product order", () => {
    const readouts = goldenGateJunctionReadouts(
      [
        { position: 0, overhang: "TTGC" },
        { position: 28, overhang: "AAGC" },
        { position: 40, overhang: "CCAT" },
      ],
      [
        { name: "pGGA vector", orientation: "+" },
        { name: "Insert A", orientation: "+" },
        { name: "Insert B", orientation: "+" },
      ],
    );
    expect(readouts).toEqual([
      { position: 0, overhang: "TTGC", leftName: "Insert B", rightName: "pGGA vector" },
      { position: 28, overhang: "AAGC", leftName: "pGGA vector", rightName: "Insert A" },
      { position: 40, overhang: "CCAT", leftName: "Insert A", rightName: "Insert B" },
    ]);
  });
});

describe("runAssembly Golden Gate", () => {
  it("assembles the forward insert into the one circular product", async () => {
    const [vector, insert] = goldenGateDrafts();
    const outcome = await runAssembly(engine(), "golden-gate", [vector, insert]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.mode).toBe("golden-gate");
    expect(outcome.warnings).toEqual([]);
    expect(outcome.products).toHaveLength(1);
    const product = outcome.products[0];
    expect(product?.residues).toBe(GG_PRODUCT);
    expect(product?.length).toBe(40);
    expect(product?.topology).toBe("circular");
    expect(product?.composition).toEqual([
      { part: 0, name: "pGGA vector", orientation: "+" },
      { part: 1, name: "msGFP insert", orientation: "+" },
    ]);
    expect(product?.junctions).toEqual([
      { position: 0, overhang: "TTGC" },
      { position: 28, overhang: "AAGC" },
    ]);
  });

  it("assembles the reverse insert and marks the composition minus", async () => {
    const [vector, insert] = goldenGateDrafts(GG_REVERSE_VECTOR, GG_INSERT);
    const outcome = await runAssembly(engine(), "golden-gate", [vector, insert], {
      insertOrientation: "reverse",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products[0]?.residues).toBe(GG_REVERSE_PRODUCT);
    expect(outcome.products[0]?.composition).toEqual([
      { part: 0, name: "pGGA vector", orientation: "+" },
      { part: 1, name: "msGFP insert", orientation: "-" },
    ]);
    expect(outcome.products[0]?.junctions).toEqual([
      { position: 0, overhang: "GCTT" },
      { position: 28, overhang: "GCAA" },
    ]);
  });

  it("carries the palindromic-overhang warning with the product", async () => {
    const [vector, insert] = goldenGateDrafts(GG_PALINDROMIC_VECTOR, GG_PALINDROMIC_INSERT);
    const outcome = await runAssembly(engine(), "golden-gate", [vector, insert], {
      enzyme: "BsaI",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    expect(outcome.warnings.map((warning) => warning.code)).toContain(
      "science.golden-gate-assembly.palindromic-overhang",
    );
    expect(outcome.warnings[0]?.message).toContain("Potapov 2018");
  });

  it("passes the science refusal through verbatim", async () => {
    const [vector] = goldenGateDrafts();
    const outcome = await runAssembly(engine(), "golden-gate", [
      vector,
      draft("i", "No sites", "A".repeat(30)),
    ]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.golden-gate-assembly.pcr-then-digest-unsupported");
  });

  it("refuses a missing insert before calling the science", async () => {
    const [vector] = goldenGateDrafts();
    const missing = await runAssembly(engine(), "golden-gate", [vector]);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe("assembly.golden-gate.vector-and-insert");
    }
  });

  it("assembles two inserts in declared order through the ordered fragments list", async () => {
    const [vector] = goldenGateDrafts();
    const outcome = await runAssembly(engine(), "golden-gate", [
      vector,
      draft("a", "Insert A", GG_INSERT_A),
      draft("b", "Insert B", GG_INSERT_B),
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.warnings).toEqual([]);
    const product = outcome.products[0];
    expect(product?.residues).toBe(GG_MULTI_PRODUCT);
    expect(product?.length).toBe(52);
    expect(product?.topology).toBe("circular");
    expect(product?.composition).toEqual([
      { part: 0, name: "pGGA vector", orientation: "+" },
      { part: 1, name: "Insert A", orientation: "+" },
      { part: 2, name: "Insert B", orientation: "+" },
    ]);
    expect(product?.junctions).toEqual([
      { position: 0, overhang: "TTGC" },
      { position: 28, overhang: "AAGC" },
      { position: 40, overhang: "CCAT" },
    ]);
  });

  it("passes an incompatible junction through with its index", async () => {
    const [vector] = goldenGateDrafts();
    const outcome = await runAssembly(engine(), "golden-gate", [
      vector,
      draft("b", "Insert B", GG_INSERT_B),
      draft("a", "Insert A", GG_INSERT_A),
    ]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.golden-gate-assembly.incompatible-junction");
    expect(outcome.message).toContain("Junction 0");
    expect(outcome.message).toContain(JSON.stringify("GCAA"));
    expect(outcome.message).toContain(JSON.stringify("CCAT"));
  });

  it("names the one GOLDEN GATE ASSEMBLY creation event", () => {
    const creation = goldenGateCreation({
      enzyme: "BsaI",
      vectorName: "pGGA vector",
      vectorRegion: { start: 19, end: 39, length: 20 },
      inserts: [
        {
          name: "msGFP insert",
          orientation: "forward",
          piece: { pieceStart: 7, pieceEnd: 19, pieceLength: 12 },
          overhangs: { left: "AAGC", right: "TTGC" },
        },
      ],
      productLength: 40,
    });
    expect(creation.label).toBe(
      "GOLDEN GATE ASSEMBLY: Replace BsaI (20)—BsaI (40), Insert BsaI (8)—BsaI (19) · 40 bp",
    );
    expect(creation.parameters).toMatchObject({
      operation: "golden-gate-assembly",
      enzyme: "BsaI",
      vector: { name: "pGGA vector", replace: { start: 19, end: 39, length: 20 } },
      insert: { name: "msGFP insert", orientation: "forward", start: 7, end: 19, length: 12 },
      overhangs: { left: "AAGC", right: "TTGC" },
      length: 40,
      fidelity: "not-predicted",
    });
  });

  it("records the ordered fragments of a multi-fragment creation", () => {
    const creation = goldenGateCreation({
      enzyme: "BsaI",
      vectorName: "pGGA vector",
      vectorRegion: { start: 19, end: 39, length: 20 },
      inserts: [
        {
          name: "Insert A",
          orientation: "forward",
          piece: { pieceStart: 7, pieceEnd: 19, pieceLength: 12 },
          overhangs: { left: "AAGC", right: "CCAT" },
        },
        {
          name: "Insert B",
          orientation: "forward",
          piece: { pieceStart: 7, pieceEnd: 19, pieceLength: 12 },
          overhangs: { left: "CCAT", right: "TTGC" },
        },
      ],
      productLength: 52,
    });
    expect(creation.label).toBe(
      "GOLDEN GATE ASSEMBLY: Replace BsaI (20)—BsaI (40), Insert 1 BsaI (8)—BsaI (19), Insert 2 BsaI (8)—BsaI (19) · 52 bp",
    );
    expect(creation.parameters).toMatchObject({
      operation: "golden-gate-assembly",
      enzyme: "BsaI",
      vector: { name: "pGGA vector", replace: { start: 19, end: 39, length: 20 } },
      fragments: [
        {
          name: "Insert A",
          orientation: "forward",
          start: 7,
          end: 19,
          length: 12,
          overhangs: { left: "AAGC", right: "CCAT" },
        },
        {
          name: "Insert B",
          orientation: "forward",
          start: 7,
          end: 19,
          length: 12,
          overhangs: { left: "CCAT", right: "TTGC" },
        },
      ],
      length: 52,
      fidelity: "not-predicted",
    });
    expect(creation.parameters).not.toHaveProperty("insert");
  });
});

/**
 * The Gibson PCR fixture the E2E drives: a 60 bp linear insert whose 3' ends
 * are unique in the molecule, so a typed pair's footprint is unambiguous.
 */
const EDIT_TEMPLATE = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";

function templateDraft(): {
  readonly key: string;
  readonly name: string;
  readonly residues: string;
  readonly topology: "linear" | "circular";
} {
  return {
    key: "edit-template",
    name: "EDIT_TEMPLATE",
    residues: EDIT_TEMPLATE,
    topology: "linear",
  };
}

describe("revalidatePrimerPair", () => {
  const forwardBinding = EDIT_TEMPLATE.slice(0, 20);
  const reverseBinding = EDIT_TEMPLATE.slice(-20);

  it("accepts a typed pair with tails and reports the science footprint", async () => {
    const forward = `GGGG${forwardBinding}`;
    const reverse = `TTTT${reverseComplement(reverseBinding)}`;
    const outcome = await revalidatePrimerPair(
      engine(),
      templateDraft(),
      { forward, reverse },
      false,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pair.forward.tail).toBe("GGGG");
    expect(outcome.pair.reverse.tail).toBe("TTTT");
    expect(outcome.pair.forward.bindingRegion).toBe(forwardBinding);
    expect(outcome.pair.forward.bindingStart).toBe(0);
    expect(outcome.pair.forward.bindingEnd).toBe(20);
    expect(outcome.pair.forward.overlapLength).toBe(4);
    expect(typeof outcome.pair.forward.tmCelsius).toBe("number");
    expect(outcome.pair.forward.overlapTmCelsius).not.toBeNull();
    // The amplicon is the science's own product, tails included.
    expect(outcome.amplicon.residues.startsWith("GGGG")).toBe(true);
    expect(outcome.amplicon.residues.endsWith("AAAA")).toBe(true);
    expect(outcome.amplicon.length).toBe(outcome.amplicon.residues.length);
  });

  it("accepts an untailed pair and still reports both footprints", async () => {
    const outcome = await revalidatePrimerPair(
      engine(),
      templateDraft(),
      { forward: forwardBinding, reverse: reverseComplement(reverseBinding) },
      false,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pair.forward.tail).toBe("");
    expect(outcome.pair.reverse.tail).toBe("");
    expect(outcome.pair.forward.bindingStart).toBe(0);
    expect(outcome.pair.reverse.bindingStart).toBe(EDIT_TEMPLATE.length - 20);
    expect(outcome.amplicon.length).toBe(EDIT_TEMPLATE.length);
  });

  it("refuses a pair whose 3' end does not anneal, by the science code", async () => {
    // Break the forward primer's 3' end: the operation refuses rather than
    // searching for a nearby site.
    const forward = `GGGG${forwardBinding.slice(0, 16)}TTTT`;
    const outcome = await revalidatePrimerPair(
      engine(),
      templateDraft(),
      { forward, reverse: `TTTT${reverseComplement(reverseBinding)}` },
      false,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code.startsWith("science.pcr.")).toBe(true);
    expect(outcome.message.length).toBeGreaterThan(0);
  });

  it("refuses a non-DNA primer by name", async () => {
    const outcome = await revalidatePrimerPair(
      engine(),
      templateDraft(),
      { forward: "GGGGZZZZ", reverse: reverseComplement(reverseBinding) },
      false,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code.startsWith("science.pcr.")).toBe(true);
  });
});

/**
 * The PR C contract for a created product: the PCR root, the GIBSON child with
 * recorded sources, and the designed pair placed by its 3' footprint only.
 */
describe("Gibson product creation records", () => {
  const PAIR: AssemblyPrimerPairView = {
    forward: {
      name: "fragment_2_forward",
      sequence: "TTTTTTTTTTAAAAAAAAAA",
      bindingRegion: "AAAAAAAAAA",
      tail: "TTTTTTTTTT",
      siteExtension: "",
      overlapLength: 10,
      tmCelsius: 58,
      overlapTmCelsius: 55,
      gcPercent: 10,
      bindingStart: 0,
      bindingEnd: 10,
    },
    reverse: {
      name: "fragment_2_reverse",
      sequence: "GGGGGGGGGGCCCCCCCCCC",
      bindingRegion: "CCCCCCCCCC",
      tail: "GGGGGGGGGG",
      siteExtension: "",
      overlapLength: 10,
      tmCelsius: 58,
      overlapTmCelsius: 55,
      gcPercent: 100,
      bindingStart: 50,
      bindingEnd: 60,
    },
  };

  it("records the designed pair's 5' phosphorylation truthfully", () => {
    const phosphorylated: AssemblyPrimerPairView = {
      forward: { ...PAIR.forward, phosphorylated5Prime: true },
      reverse: { ...PAIR.reverse, phosphorylated5Prime: true },
    };
    const marked = gibsonPrimers({
      rowKey: "row-0",
      sourceDocumentId: "doc-insert",
      insertProductStart: 0,
      regionLength: 60,
      orientation: "forward",
      pair: phosphorylated,
      dateAdded: "2026-11-15T00:00:00.000Z",
    });
    expect(marked.ok).toBe(true);
    if (!marked.ok) return;
    expect(marked.primers.map((primer) => primer.phosphorylated5Prime)).toEqual([true, true]);

    // The unchecked design stays false; an absent optional field is not true.
    const plain = gibsonPrimers({
      rowKey: "row-0",
      sourceDocumentId: "doc-insert",
      insertProductStart: 0,
      regionLength: 60,
      orientation: "forward",
      pair: PAIR,
      dateAdded: "2026-11-15T00:00:00.000Z",
    });
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(plain.primers.map((primer) => primer.phosphorylated5Prime)).toEqual([false, false]);
  });

  it("names a PCR root with the template, region, pair and amplicon", () => {
    const pcr = gibsonPcrCreation({
      sourceDocumentId: "doc-insert",
      templateName: "GIBSON_INS",
      region: { start: 20, end: 80 },
      pair: {
        forward: { name: "fragment_2_forward", sequence: PAIR.forward.sequence },
        reverse: { name: "fragment_2_reverse", sequence: PAIR.reverse.sequence },
      },
      ampliconLength: 140,
    });
    expect(pcr.label).toBe(
      "PCR amplification: GIBSON_INS · fragment_2_forward / fragment_2_reverse · 140 bp",
    );
    expect(pcr.parameters).toMatchObject({
      operation: "pcr-amplification",
      template: "GIBSON_INS",
      // The guide and the snapshot parameters use 1-based inclusive coordinates.
      region: { start: 21, end: 80 },
      amplicon: { length: 140 },
      sources: [{ name: "GIBSON_INS", role: "template", documentId: "doc-insert" }],
    });
    expect(pcr.parameters["primers"]).toMatchObject({
      forward: { name: "fragment_2_forward", sequence: PAIR.forward.sequence },
      reverse: { name: "fragment_2_reverse", sequence: PAIR.reverse.sequence },
    });
  });

  it("wraps the GIBSON node as provenance under the PCR root", () => {
    const creation = gibsonCreation({
      vectorName: "GIBSON_VEC",
      vectorLinearization: "restriction",
      enzyme: "SmaI",
      site: { label: "SmaI (64)", cut: 63 },
      vectorRegion: null,
      vectorPrimers: null,
      fragments: [],
      productLength: 260,
      sources: [
        {
          name: "GIBSON_VEC",
          role: "vector",
          documentId: "doc-vector",
          length: 200,
          productSpan: { start: 0, end: 200 },
        },
        {
          name: "GIBSON_INS",
          role: "insert",
          documentId: "doc-insert",
          length: 60,
          productSpan: { start: 200, end: 260 },
        },
      ],
    });
    expect(creation.parameters["sources"]).toEqual([
      {
        name: "GIBSON_VEC",
        role: "vector",
        documentId: "doc-vector",
        length: 200,
        productSpan: { start: 0, end: 200 },
      },
      {
        name: "GIBSON_INS",
        role: "insert",
        documentId: "doc-insert",
        length: 60,
        productSpan: { start: 200, end: 260 },
      },
    ]);
    const record = gibsonProvenanceRecord(creation, ["doc-vector", "doc-insert"]);
    expect(record.id).toBe("gibson-assembly:260");
    expect(record.source).toBe("gibson-assembly");
    expect(record.detail).toMatchObject({
      operation: "gibson-assembly",
      sourceDocumentIds: ["doc-vector", "doc-insert"],
      history: { label: creation.label, parameters: creation.parameters },
    });
  });

  it("records an explicit exclusion instead of dropping the feature", () => {
    const creation = gibsonCreation({
      vectorName: "GIBSON_VEC",
      vectorLinearization: "direct",
      enzyme: null,
      site: null,
      vectorRegion: null,
      vectorPrimers: null,
      fragments: [],
      productLength: 260,
      excludedFeatures: [
        {
          name: "flank feature",
          role: "insert",
          partName: "Fragment 2",
          reason: "outside-window",
        },
      ],
    });
    expect(creation.parameters["excludedFeatures"]).toEqual([
      {
        name: "flank feature",
        role: "insert",
        partName: "Fragment 2",
        reason: "outside-window",
      },
    ]);
  });

  it("records a clipped annotation as partial instead of presenting it intact", () => {
    const creation = gibsonCreation({
      vectorName: "GIBSON_VEC",
      vectorLinearization: "direct",
      enzyme: null,
      site: null,
      vectorRegion: null,
      vectorPrimers: null,
      fragments: [],
      productLength: 260,
      partialFeatures: [
        {
          name: "KANR",
          role: "insert",
          partName: "Fragment 2",
          reason: "crosses-junction",
        },
      ],
    });
    expect(creation.parameters["partialFeatures"]).toEqual([
      {
        name: "KANR",
        role: "insert",
        partName: "Fragment 2",
        reason: "crosses-junction",
      },
    ]);
  });

  it("places the designed pair by its 3' footprint and keeps the tail in the sequence", () => {
    const outcome = gibsonPrimers({
      rowKey: "row-2",
      sourceDocumentId: "doc-insert",
      insertProductStart: 200,
      regionLength: 60,
      orientation: "forward",
      pair: PAIR,
      dateAdded: "2026-11-15T00:00:00.000Z",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [forward, reverse] = outcome.primers;
    expect(forward?.name).toBe("fragment_2_forward");
    expect(forward?.sequence).toBe(PAIR.forward.sequence);
    expect(forward?.metadata).toMatchObject({
      binding: { start: 200, end: 210, strand: "forward" },
      snapgene: {
        bindingSite: { location: "200-209", boundStrand: "0" },
      },
      gibson: {
        role: "forward",
        tail: "TTTTTTTTTT",
        siteExtension: "",
        annealer: "AAAAAAAAAA",
        overlapLength: 10,
        annealingTmCelsius: 58,
        overlapTmCelsius: 55,
        gcPercent: 10,
      },
    });
    expect(reverse?.metadata).toMatchObject({
      binding: { start: 250, end: 260, strand: "reverse" },
      snapgene: {
        bindingSite: { location: "250-259", boundStrand: "1" },
      },
      gibson: {
        role: "reverse",
        tail: "GGGGGGGGGG",
        siteExtension: "",
        annealer: "CCCCCCCCCC",
        overlapLength: 10,
        annealingTmCelsius: 58,
        overlapTmCelsius: 55,
        gcPercent: 100,
      },
    });
  });

  it("shifts the 3' footprint past a restored forward half-site", () => {
    // siteExtension sits between the 5' tail and the binding region, so the
    // product starts with it and the template footprint moves right by its
    // length. The reverse footprint stays one reverse-extension away from the
    // product end.
    const outcome = gibsonPrimers({
      rowKey: "row-2",
      sourceDocumentId: "doc-insert",
      insertProductStart: 200,
      regionLength: 66,
      orientation: "forward",
      pair: {
        forward: { ...PAIR.forward, siteExtension: "GGG" },
        reverse: { ...PAIR.reverse, siteExtension: "CCC" },
      },
      dateAdded: "2026-11-15T00:00:00.000Z",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [forward, reverse] = outcome.primers;
    expect(forward?.metadata).toMatchObject({
      binding: { start: 203, end: 213, strand: "forward" },
      snapgene: { bindingSite: { location: "203-212" } },
    });
    expect(reverse?.metadata).toMatchObject({
      binding: { start: 253, end: 263, strand: "reverse" },
      snapgene: { bindingSite: { location: "253-262" } },
    });
  });

  it("places a primer at the last base and one ending at the product edge", () => {
    const outcome = gibsonPrimers({
      rowKey: "row-2",
      sourceDocumentId: "doc-insert",
      insertProductStart: 200,
      regionLength: 60,
      orientation: "forward",
      pair: {
        forward: { ...PAIR.forward, bindingStart: 59, bindingEnd: 60 },
        reverse: { ...PAIR.reverse, bindingStart: 0, bindingEnd: 10 },
      },
      dateAdded: "2026-11-15T00:00:00.000Z",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [forward, reverse] = outcome.primers;
    expect(forward?.metadata).toMatchObject({
      binding: { start: 259, end: 260, strand: "forward" },
    });
    expect(reverse?.metadata).toMatchObject({
      binding: { start: 200, end: 210, strand: "reverse" },
    });
  });

  it("mirrors a pair measured on the forward source region for a reversed insert", () => {
    const outcome = gibsonPrimers({
      rowKey: "row-2",
      sourceDocumentId: "doc-insert",
      insertProductStart: 200,
      regionLength: 60,
      orientation: "reverse",
      pair: PAIR,
      dateAdded: "2026-11-15T00:00:00.000Z",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [forward, reverse] = outcome.primers;
    expect(forward?.metadata).toMatchObject({
      binding: { start: 250, end: 260, strand: "reverse" },
    });
    expect(reverse?.metadata).toMatchObject({
      binding: { start: 200, end: 210, strand: "forward" },
    });
  });

  it("mirrors a restored half-site with a reversed insert", () => {
    const outcome = gibsonPrimers({
      rowKey: "row-2",
      sourceDocumentId: "doc-insert",
      insertProductStart: 200,
      regionLength: 66,
      orientation: "reverse",
      pair: {
        forward: { ...PAIR.forward, siteExtension: "GGG" },
        reverse: { ...PAIR.reverse, siteExtension: "CCC" },
      },
      dateAdded: "2026-11-15T00:00:00.000Z",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [forward, reverse] = outcome.primers;
    // The reverse complement moves the source region to 203..263; the forward
    // primer's source-start footprint is now at the far end and the reverse
    // primer's source-end footprint is near the product start.
    expect(forward?.metadata).toMatchObject({
      binding: { start: 253, end: 263, strand: "reverse" },
    });
    expect(reverse?.metadata).toMatchObject({
      binding: { start: 203, end: 213, strand: "forward" },
    });
  });

  it("refuses a missing or origin-wrapping footprint by name", () => {
    const missing = gibsonPrimers({
      rowKey: "row-2",
      sourceDocumentId: "doc-insert",
      insertProductStart: 200,
      regionLength: 60,
      orientation: "forward",
      pair: {
        forward: { ...PAIR.forward, bindingStart: null, bindingEnd: null },
        reverse: PAIR.reverse,
      },
      dateAdded: "2026-11-15T00:00:00.000Z",
    });
    expect(missing).toMatchObject({
      ok: false,
      code: "assembly.gibson.primer-binding-unknown",
    });

    const wrapped = gibsonPrimers({
      rowKey: "row-2",
      sourceDocumentId: "doc-insert",
      insertProductStart: 200,
      regionLength: 60,
      orientation: "forward",
      pair: {
        forward: { ...PAIR.forward, bindingStart: 55, bindingEnd: 65 },
        reverse: PAIR.reverse,
      },
      dateAdded: "2026-11-15T00:00:00.000Z",
    });
    expect(wrapped).toMatchObject({
      ok: false,
      code: "adapter.wrapped-primer-unsupported",
    });
  });
});
