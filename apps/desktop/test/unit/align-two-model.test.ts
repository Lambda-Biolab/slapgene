import type { MoleculeDocument, MoleculeType, ScienceEngine, Span } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  ALIGNMENT_RENDER_LIMIT,
  ALIGN_TWO_MODES,
  DEFAULT_ALIGN_TWO_MODE,
  alignScienceEngine,
  alignTwo,
  buildAlignTwoResult,
  checkAlignPair,
  chooseFirstSide,
  chooseSecondDocumentSide,
  chooseSecondPasteSide,
  classifyAlignment,
  describeSideSource,
  formatAlignScore,
  formatAlignmentText,
  formatIdentityPercent,
  formatMarkerLine,
  moleculeLabel,
  type AlignSide,
} from "../../src/renderer/src/align-two-model";

const ENGINE = createSlapGeneScienceEngine();

/** A 39 bp DNA with a unique 3' tail; B has one substitution and a 2 bp deletion. */
const DNA_A = "ATGGCGATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG";
const DNA_B = "ATGGCGATTGTAATGGGCCGCAGAAAGGGTCCGATAG";
/** The gapped pair the operation returns for DNA_A against DNA_B in global mode. */
const GAPPED_A = "ATGGCGATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG";
const GAPPED_B = "ATGGCGATTGTAATGGGCCGCAGAAAGGGT--CCGATAG";

/** A local-mode pair whose shared core is 14 bases with four-base flanks. */
const FLANK_A = "TTTTGATTACAGATTACAGGGG";
const FLANK_B = "CCCCGATTACAGATTACATTTT";
const SHARED_CORE = "GATTACAGATTACA";

const PROTEIN_A = "MKTAYIAKQRQISFVKSHFSRQLEERLGLIEVQ";
const PROTEIN_B = "MKTAYIAKQRQISFVKAHFSRQLEERLGLIEVQ";

function document(
  residues: string,
  molecule: MoleculeType = "dna",
  name = "pPROBE",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-align",
    revision: 0,
    name,
    molecule,
    topology: "linear",
    strandedness: molecule === "dna" ? "double" : "single",
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function range(start: number, end: number): Span {
  return { kind: "range", start, end };
}

function side(residues: string, molecule: MoleculeType = "dna"): AlignSide {
  return {
    label: "A",
    residues,
    molecule,
    source: "document",
    documentStart: null,
    documentEnd: null,
  };
}

/** An engine that fails the test if a refused request ever reaches it. */
function explodingEngine(): ScienceEngine {
  return {
    id: "exploding",
    version: "0",
    capabilities: () => [
      {
        operation: "pairwise-alignment",
        version: "test",
        inputSchema: "science-request-v1",
        outputSchema: "science-pairwise-alignment-v1",
        description: "test stub",
      },
    ],
    run: () => {
      throw new Error("a refused request must not reach the engine");
    },
  };
}

describe("align two input selection", () => {
  it("uses the whole document when there is no range selection", () => {
    const choice = chooseFirstSide(document(DNA_A), []);
    expect(choice.ok).toBe(true);
    if (!choice.ok) return;
    expect(choice.side.source).toBe("document");
    expect(choice.side.residues).toBe(DNA_A);
    expect(choice.side.label).toBe("pPROBE");
    expect(describeSideSource(choice.side)).toBe("DNA, 39 bp");
  });

  it("uses one contiguous range selection and keeps its 1-based label", () => {
    const choice = chooseFirstSide(document(DNA_A), [range(10, 25)]);
    expect(choice.ok).toBe(true);
    if (!choice.ok) return;
    expect(choice.side.source).toBe("selection");
    expect(choice.side.residues).toBe(DNA_A.slice(10, 25));
    expect(choice.side.documentStart).toBe(10);
    expect(choice.side.documentEnd).toBe(25);
    expect(choice.side.label).toBe("pPROBE (selection 11–25)");
    expect(describeSideSource(choice.side)).toBe("selection 11–25 of the active document, 15 bp");
  });

  it("falls back to the document for a caret or an empty range", () => {
    const caret = chooseFirstSide(document(DNA_A), [{ kind: "caret", start: 4, end: 4 }]);
    expect(caret.ok && caret.side.source).toBe("document");
    const empty = chooseFirstSide(document(DNA_A), [range(4, 4)]);
    expect(empty.ok && empty.side.source).toBe("document");
  });

  it("clamps selection bounds to the document and refuses several ranges by name", () => {
    const clamped = chooseFirstSide(document(DNA_A), [range(-5, 10_000)]);
    expect(clamped.ok).toBe(true);
    if (!clamped.ok) return;
    expect(clamped.side.documentStart).toBe(0);
    expect(clamped.side.documentEnd).toBe(DNA_A.length);

    const multi = chooseFirstSide(document(DNA_A), [range(0, 5), range(10, 20)]);
    expect(multi.ok).toBe(false);
    if (multi.ok) return;
    expect(multi.code).toBe("align.multi-range");
    expect(multi.message).toContain("2 ranges");
  });

  it("refuses RNA, an empty document and a missing document by name", () => {
    const rna = chooseFirstSide(document("ACGU", "rna"), []);
    expect(rna.ok).toBe(false);
    if (!rna.ok) {
      expect(rna.code).toBe("align.unsupported-molecule");
      expect(rna.message).toContain("RNA");
    }

    const empty = chooseFirstSide(document(""), []);
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.code).toBe("align.empty-input");
      expect(empty.message).toContain("no residues");
    }

    const missing = chooseFirstSide(null, []);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("align.no-document");
  });
});

describe("align two second input", () => {
  it("keeps another open document's own molecule and name", () => {
    const choice = chooseSecondDocumentSide(document(PROTEIN_A, "protein", "kinase"));
    expect(choice.ok).toBe(true);
    if (!choice.ok) return;
    expect(choice.side.label).toBe("kinase");
    expect(choice.side.molecule).toBe("protein");
    expect(choice.side.source).toBe("document");
    expect(describeSideSource(choice.side)).toBe("PROTEIN, 33 aa");
  });

  it("refuses an empty second document by name", () => {
    const empty = chooseSecondDocumentSide(document(""));
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.code).toBe("align.empty-input");
      expect(empty.message).toContain("Sequence B");
    }
  });

  it("strips white space from pasted sequence and keeps its characters otherwise", () => {
    const pasted = chooseSecondPasteSide("acgt aCGT\n\tacgt", "dna");
    expect(pasted.ok).toBe(true);
    if (!pasted.ok) return;
    expect(pasted.side.residues).toBe("acgtaCGTacgt");
    expect(pasted.side.molecule).toBe("dna");
    expect(pasted.side.source).toBe("paste");
    expect(pasted.side.label).toBe("Pasted sequence");
    expect(describeSideSource(pasted.side)).toBe("pasted sequence, 12 bp");
  });

  it("refuses a blank paste by name", () => {
    const blank = chooseSecondPasteSide(" \n\t ", "protein");
    expect(blank.ok).toBe(false);
    if (!blank.ok) {
      expect(blank.code).toBe("align.empty-input");
      expect(blank.message).toContain("Sequence B");
    }
  });
});

describe("align two pair guards", () => {
  it("refuses DNA against protein instead of coercing either side", () => {
    const refused = checkAlignPair(side(DNA_A), side(PROTEIN_A, "protein"));
    expect(refused).not.toBeNull();
    expect(refused?.code).toBe("align.mixed-molecule");
    expect(refused?.message).toContain("Sequence A is DNA");
    expect(refused?.message).toContain("sequence B is PROTEIN");
  });

  it("refuses an empty side and accepts a matching pair", () => {
    expect(checkAlignPair(side(""), side(DNA_A))?.code).toBe("align.empty-input");
    expect(checkAlignPair(side(DNA_A), side(""))?.code).toBe("align.empty-input");
    expect(checkAlignPair(side(DNA_A), side(DNA_B))).toBeNull();
  });

  it("labels molecule types in upper case", () => {
    expect(moleculeLabel("dna")).toBe("DNA");
    expect(moleculeLabel("protein")).toBe("PROTEIN");
  });
});

describe("alignment classification", () => {
  it("marks matches, mismatches and indels from the gapped strings", () => {
    const classification = classifyAlignment(GAPPED_A, GAPPED_B);
    expect(classification.columnCount).toBe(39);
    expect(classification.matches).toBe(36);
    expect(classification.mismatches).toBe(1);
    expect(classification.indels).toBe(2);
    // Covered residues are non-gap counts, not gapped lengths.
    expect(classification.coveredTarget).toBe(39);
    expect(classification.coveredQuery).toBe(37);
    const mismatch = classification.columns.filter((column) => column.kind === "mismatch");
    expect(mismatch.map((column) => column.column)).toEqual([22]);
    expect(mismatch[0]?.a).toBe("T");
    expect(mismatch[0]?.b).toBe("A");
    // A gap column is an indel, never a mismatch, on either side.
    for (const column of classification.columns.filter(
      (candidate) => candidate.a === "-" || candidate.b === "-",
    )) {
      expect(column.kind).toBe("indel");
    }
  });

  it("keeps the all-gap and empty cases explicit", () => {
    const allGap = classifyAlignment("A-C", "A-G");
    expect(allGap.columnCount).toBe(3);
    expect(allGap.matches).toBe(1);
    expect(allGap.mismatches).toBe(1);
    expect(allGap.indels).toBe(1);
    expect(allGap.coveredTarget).toBe(2);
    expect(allGap.coveredQuery).toBe(2);

    const empty = classifyAlignment("", "");
    expect(empty.columnCount).toBe(0);
    expect(empty.matches).toBe(0);
    expect(empty.mismatches).toBe(0);
    expect(empty.columns).toEqual([]);
  });

  it("copies the operation's numbers and never re-derives them", () => {
    const result = buildAlignTwoResult(
      { target: GAPPED_A, query: GAPPED_B, score: 70.4, identity: 0.9230769230769231, gaps: 2 },
      "global",
    );
    expect(result.score).toBe(70.4);
    expect(result.identity).toBe(0.9230769230769231);
    expect(result.gaps).toBe(2);
    expect(result.mode).toBe("global");
    expect(result.mismatches).toBe(1);
  });
});

describe("alignment formatting", () => {
  it("formats identity and score without inventing precision", () => {
    expect(formatIdentityPercent(0.9230769230769231)).toBe("92.3%");
    expect(formatIdentityPercent(1)).toBe("100.0%");
    expect(formatIdentityPercent(0)).toBe("0.0%");
    expect(formatAlignScore(70.4)).toBe("70.4");
    expect(formatAlignScore(73.40000000000001)).toBe("73.4");
  });

  it("builds the marker line and the copyable block", () => {
    const result = buildAlignTwoResult(
      { target: "ACGT-A", query: "ACGTAA", score: 7, identity: 0.8, gaps: 1 },
      "local",
    );
    expect(formatMarkerLine(result.columns)).toBe("|||| |");
    const text = formatAlignmentText("pA", "pB", result);
    expect(text.split("\n")).toEqual([
      "; Align Two Sequences local: score 7, identity 80.0%, gaps 1, mismatches 0, columns 6",
      "A pA",
      "ACGT-A",
      "|||| |",
      "B pB",
      "ACGTAA",
    ]);
  });

  it("names the two algorithms and the local default", () => {
    expect(ALIGN_TWO_MODES.map((entry) => entry.mode)).toEqual(["local", "global"]);
    expect(ALIGN_TWO_MODES[0]?.label).toContain("Smith-Waterman");
    expect(ALIGN_TWO_MODES[1]?.label).toContain("Needleman-Wunsch");
    expect(DEFAULT_ALIGN_TWO_MODE).toBe("local");
    expect(ALIGNMENT_RENDER_LIMIT).toBeGreaterThan(0);
  });
});

describe("alignTwo operation contract", () => {
  it("returns the operation's exact identity, score and gaps for a global pair", async () => {
    const outcome = await alignTwo(alignScienceEngine(), {
      first: side(DNA_A),
      second: side(DNA_B),
      mode: "global",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.score).toBe(70.4);
    expect(outcome.result.identity).toBe(0.9230769230769231);
    expect(outcome.result.gaps).toBe(2);
    expect(outcome.result.columnCount).toBe(39);
    expect(outcome.result.matches).toBe(36);
    expect(outcome.result.mismatches).toBe(1);
    expect(outcome.result.coveredTarget).toBe(39);
    expect(outcome.result.coveredQuery).toBe(37);
    expect(outcome.result.target).toBe(GAPPED_A);
    expect(outcome.result.query).toBe(GAPPED_B);
  });

  it("lets local mode clip the unshared flanks the operation clips", async () => {
    const local = await alignTwo(ENGINE, {
      first: side(FLANK_A),
      second: side(FLANK_B),
      mode: "local",
    });
    expect(local.ok).toBe(true);
    if (!local.ok) return;
    expect(local.result.target).toBe(SHARED_CORE);
    expect(local.result.query).toBe(SHARED_CORE);
    expect(local.result.coveredTarget).toBe(SHARED_CORE.length);
    expect(local.result.coveredQuery).toBe(SHARED_CORE.length);
    expect(local.result.coveredTarget).toBeLessThan(FLANK_A.length);
    expect(local.result.identity).toBe(1);
    expect(local.result.score).toBe(28);

    const global = await alignTwo(ENGINE, {
      first: side(FLANK_A),
      second: side(FLANK_B),
      mode: "global",
    });
    expect(global.ok).toBe(true);
    if (!global.ok) return;
    // Global penalizes unaligned ends, so the operation opens terminal gaps:
    // 30 columns for two 22-residue inputs.
    expect(global.result.columnCount).toBe(30);
    expect(global.result.identity).toBeLessThan(1);
  });

  it("aligns two protein sequences with no DNA coercion", async () => {
    const outcome = await alignTwo(ENGINE, {
      first: side(PROTEIN_A, "protein"),
      second: side(PROTEIN_B, "protein"),
      mode: "global",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.first.molecule).toBe("protein");
    expect(outcome.result.identity).toBe(32 / 33);
    expect(outcome.result.mismatches).toBe(1);
  });

  it("surfaces a local alignment with no positive segment instead of a blank panel", async () => {
    const outcome = await alignTwo(ENGINE, {
      first: side("AAAA"),
      second: side("TTTT"),
      mode: "local",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.alignment.no-local-match");
    expect(outcome.message).toContain("No positive-scoring local alignment");
  });

  it("refuses a mixed pair and an empty input before the engine runs", async () => {
    const mixed = await alignTwo(explodingEngine(), {
      first: side(DNA_A),
      second: side(PROTEIN_A, "protein"),
      mode: "global",
    });
    expect(mixed.ok).toBe(false);
    if (!mixed.ok) expect(mixed.code).toBe("align.mixed-molecule");

    const empty = await alignTwo(explodingEngine(), {
      first: side(""),
      second: side(DNA_B),
      mode: "global",
    });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe("align.empty-input");
  });

  it("uses the shared engine accessor", () => {
    expect(alignScienceEngine()).toBe(alignScienceEngine());
    expect(
      alignScienceEngine()
        .capabilities()
        .some((c) => c.operation === "pairwise-alignment"),
    ).toBe(true);
  });
});
