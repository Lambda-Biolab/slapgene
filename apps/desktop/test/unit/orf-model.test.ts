import type { MoleculeDocument, Span } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORF_CODON_TABLE,
  DEFAULT_ORF_MIN_AMINO_ACIDS,
  DEFAULT_ORF_REQUIRE_START,
  DEFAULT_ORF_SORT,
  NO_ORF_FILTERS,
  ORF_TABLE_LIMIT,
  buildOrfRows,
  capOrfRows,
  chooseOrfScope,
  computeOrfs,
  describeOrfScope,
  describeOrfSpan,
  filterOrfRows,
  nextOrfSort,
  orfRow,
  readStartCodon,
  sortOrfRows,
  type OrfRequest,
  type OrfRow,
  type OrfScope,
} from "../../src/renderer/src/orf-model";

const ENGINE = createSlapGeneScienceEngine();

/** 81 amino acids on the forward strand: ATG + 80 GCT + TAA = 246 bp. */
const LONG_ORF = `${"ATG"}${"GCT".repeat(80)}TAA`;
/** 2 amino acids on the forward strand, immediately after the long ORF. */
const SHORT_ORF = "ATGAAATAA";
const LONG_AND_SHORT = `${LONG_ORF}${SHORT_ORF}`;
/**
 * The R5a corpus case `forward-and-reverse-strand-orfs`: a 30 bp DNA where the
 * forward ORF is 0..12 and the reverse ORF is 18..30 (0-based half-open).
 */
const BOTH_STRANDS = "ATGGCCGCCTAATTTTTTCTAAGCAGCCAT";

function dnaDocument(
  residues: string,
  molecule: "dna" | "rna" | "protein" = "dna",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-orf",
    revision: 0,
    name: "pORF",
    molecule,
    topology: "linear",
    strandedness: molecule === "protein" ? "single" : "double",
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

function request(
  residues: string,
  selection: readonly Span[] = [],
  overrides: Partial<OrfRequest> = {},
): OrfRequest {
  return {
    document: dnaDocument(residues),
    selection,
    minAminoAcids: DEFAULT_ORF_MIN_AMINO_ACIDS,
    codonTable: DEFAULT_ORF_CODON_TABLE,
    requireStart: DEFAULT_ORF_REQUIRE_START,
    ...overrides,
  };
}

async function foundRows(
  residues: string,
  selection: readonly Span[] = [],
  overrides: Partial<OrfRequest> = {},
): Promise<readonly OrfRow[]> {
  const outcome = await computeOrfs(ENGINE, request(residues, selection, overrides));
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.rows;
}

function syntheticScope(): OrfScope {
  return {
    residues: "A".repeat(300),
    source: "document",
    documentStart: 0,
    documentEnd: 300,
    selectionRanges: 0,
  };
}

function syntheticRow(index: number, overrides: Partial<OrfRow> = {}): OrfRow {
  const start = index + 1;
  const end = start + 5;
  return {
    id: `+-${String(start)}-${String(end)}`,
    start,
    end,
    strand: "+",
    aminoAcids: 1 + index,
    startCodon: "ATG",
    span: range(start - 1, end),
    ...overrides,
  };
}

describe("orf scope", () => {
  it("uses the whole document when there is no range selection", () => {
    const document = dnaDocument("A".repeat(200));
    expect(chooseOrfScope(document, [])).toEqual({
      residues: document.residues,
      source: "document",
      documentStart: 0,
      documentEnd: 200,
      selectionRanges: 0,
    });
    expect(describeOrfScope(chooseOrfScope(document, []))).toBe("whole document");
  });

  it("uses a single range selection and keeps its document offset", () => {
    const document = dnaDocument("ACGT".repeat(50));
    const scope = chooseOrfScope(document, [range(10, 26)]);
    expect(scope.source).toBe("selection");
    expect(scope.documentStart).toBe(10);
    expect(scope.documentEnd).toBe(26);
    expect(scope.residues).toBe(document.residues.slice(10, 26));
    expect(scope.selectionRanges).toBe(1);
    expect(describeOrfScope(scope)).toBe("selection 11–26");
  });

  it("falls back to the document for a caret or an empty range", () => {
    const document = dnaDocument("ACGT".repeat(50));
    expect(chooseOrfScope(document, [{ kind: "caret", start: 7, end: 7 }]).source).toBe("document");
    expect(chooseOrfScope(document, [range(30, 30)]).source).toBe("document");
  });

  it("clamps selection bounds to the document and counts multiple ranges", () => {
    const document = dnaDocument("A".repeat(50));
    const scope = chooseOrfScope(document, [range(-10, 20), range(30, 90), range(30, 40)]);
    expect(scope.documentStart).toBe(0);
    expect(scope.documentEnd).toBe(20);
    expect(scope.selectionRanges).toBe(3);

    const multi = chooseOrfScope(document, [range(0, 10), range(20, 30)]);
    expect(multi.selectionRanges).toBe(2);
    expect(multi.documentStart).toBe(0);
    expect(multi.documentEnd).toBe(10);
  });
});

describe("orf rows and coordinate mapping", () => {
  it("maps both strands to 1-based inclusive top-strand coordinates", async () => {
    const rows = await foundRows(BOTH_STRANDS, [], { minAminoAcids: 2 });
    expect(rows).toHaveLength(2);

    const [forward, reverse] = rows;
    expect(forward).toMatchObject({
      start: 1,
      end: 12,
      strand: "+",
      aminoAcids: 3,
      startCodon: "ATG",
      span: { kind: "range", start: 0, end: 12 },
    });
    expect(reverse).toMatchObject({
      start: 19,
      end: 30,
      strand: "-",
      aminoAcids: 3,
      startCodon: "ATG",
      span: { kind: "range", start: 18, end: 30 },
    });
    if (reverse === undefined) throw new Error("expected a reverse-strand row");
    expect(describeOrfSpan(reverse)).toBe("top-strand bases 19–30 on strand -");
  });

  it("adds the document offset of a selection to every row", async () => {
    const document = dnaDocument(`GGG${"ATGAAATAG"}CCC`);
    const scope = chooseOrfScope(document, [range(3, 12)]);
    const outcome = await computeOrfs(
      ENGINE,
      request(document.residues, [range(3, 12)], {
        minAminoAcids: 1,
        scope,
      }),
    );
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.rows).toHaveLength(1);
    expect(outcome.rows[0]).toMatchObject({
      start: 4,
      end: 12,
      strand: "+",
      aminoAcids: 2,
      startCodon: "ATG",
      span: { kind: "range", start: 3, end: 12 },
    });
  });

  it("reads the reverse-strand start codon from the span's last top-strand bases", () => {
    // The reverse ORF 19..30 on the corpus sequence starts with the reverse
    // complement of top-strand bases 28..30, which is ATG.
    expect(readStartCodon(BOTH_STRANDS, 27, "-")).toBe("ATG");
    expect(readStartCodon(BOTH_STRANDS, 0, "+")).toBe("ATG");
    expect(readStartCodon("A", 0, "+")).toBeNull();
  });

  it("passes the genetic code through and keeps the reverse start codon of table 2", async () => {
    const residues = "GTGAAACCCAGATTTTTTATGAAATAA";
    const rows = await foundRows(residues, [], {
      minAminoAcids: 2,
      codonTable: 2,
    });
    expect(rows.map((row) => [row.start, row.end, row.strand, row.startCodon])).toEqual([
      [1, 12, "+", "GTG"],
      [19, 27, "+", "ATG"],
      [17, 25, "-", "ATT"],
    ]);
  });

  it("omits the start codon and reports stop-to-stop spans when not required", async () => {
    const rows = await foundRows("TAAATGAAATAG", [], {
      minAminoAcids: 1,
      requireStart: false,
    });
    expect(rows.map((row) => [row.start, row.end, row.aminoAcids, row.startCodon])).toEqual([
      [1, 12, 3, null],
      [2, 7, 1, null],
    ]);
  });

  it("builds rows from an output without re-deriving the finder", () => {
    const scope = syntheticScope();
    const rows = buildOrfRows(
      { orfs: [{ start: 9, end: 24, strand: -1 }] },
      { ...scope, documentStart: 6 },
      true,
    );
    expect(
      orfRow({ start: 9, end: 24, strand: -1 }, { ...scope, documentStart: 6 }, false),
    ).toMatchObject({ id: "-15-30", start: 16, end: 30, aminoAcids: 4, startCodon: null });
    expect(rows[0]?.span).toEqual({ kind: "range", start: 15, end: 30 });
  });
});

describe("orf sorting, filtering and cap", () => {
  it("sorts by length descending by default with a position tie-break", () => {
    const rows = [
      syntheticRow(0, { start: 31, end: 36, aminoAcids: 5, span: range(30, 36) }),
      syntheticRow(1, { start: 11, end: 16, aminoAcids: 5, span: range(10, 16) }),
      syntheticRow(2, { start: 21, end: 26, aminoAcids: 9, span: range(20, 26) }),
    ];
    expect(sortOrfRows(rows).map((row) => row.aminoAcids)).toEqual([9, 5, 5]);
    expect(sortOrfRows(rows).map((row) => row.start)).toEqual([21, 11, 31]);
    expect(DEFAULT_ORF_SORT).toEqual({ key: "length", direction: "descending" });
  });

  it("sorts by position ascending and by strand with a position tie-break", () => {
    const rows = [
      syntheticRow(0, { start: 11, end: 16, strand: "+", span: range(10, 16) }),
      syntheticRow(1, { start: 6, end: 11, strand: "-", span: range(5, 11) }),
      syntheticRow(2, { start: 21, end: 26, strand: "+", span: range(20, 26) }),
    ];
    expect(
      sortOrfRows(rows, { key: "position", direction: "ascending" }).map((row) => row.start),
    ).toEqual([6, 11, 21]);
    expect(
      sortOrfRows(rows, { key: "strand", direction: "ascending" }).map((row) => [
        row.strand,
        row.start,
      ]),
    ).toEqual([
      ["+", 11],
      ["+", 21],
      ["-", 6],
    ]);
    expect(
      sortOrfRows(rows, { key: "strand", direction: "descending" }).map((row) => row.strand),
    ).toEqual(["-", "+", "+"]);
  });

  it("toggles a repeated sort key and resets a new key to its default direction", () => {
    expect(nextOrfSort(DEFAULT_ORF_SORT, "length")).toEqual({
      key: "length",
      direction: "ascending",
    });
    expect(nextOrfSort(DEFAULT_ORF_SORT, "position")).toEqual({
      key: "position",
      direction: "ascending",
    });
    expect(nextOrfSort(DEFAULT_ORF_SORT, "strand")).toEqual({
      key: "strand",
      direction: "ascending",
    });
  });

  it("filters by strand only and leaves both strands as the identity filter", () => {
    const rows = [
      syntheticRow(0, { strand: "+" }),
      syntheticRow(1, { strand: "-" }),
      syntheticRow(2, { strand: "+" }),
    ];
    expect(filterOrfRows(rows, NO_ORF_FILTERS)).toHaveLength(3);
    expect(filterOrfRows(rows, { strand: "+" }).map((row) => row.strand)).toEqual(["+", "+"]);
    expect(filterOrfRows(rows, { strand: "-" }).map((row) => row.strand)).toEqual(["-"]);
  });

  it("caps the rendered rows and states the hidden remainder", () => {
    const rows = Array.from({ length: ORF_TABLE_LIMIT + 3 }, (_, index) => syntheticRow(index));
    const capped = capOrfRows(rows);
    expect(capped.rows).toHaveLength(ORF_TABLE_LIMIT);
    expect(capped.total).toBe(ORF_TABLE_LIMIT + 3);
    expect(capped.hidden).toBe(3);
    expect(capOrfRows(rows, 0)).toMatchObject({
      total: ORF_TABLE_LIMIT + 3,
      hidden: ORF_TABLE_LIMIT + 3,
    });
  });
});

describe("orf operation contract", () => {
  it("returns an explicit empty list for a sequence without an ORF", async () => {
    const outcome = await computeOrfs(ENGINE, request("AC".repeat(20), [], { minAminoAcids: 1 }));
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.rows).toEqual([]);
  });

  it("passes the minimum length unchanged", async () => {
    expect(await foundRows(LONG_AND_SHORT, [], { minAminoAcids: 1 })).toHaveLength(2);
    const onlyLong = await foundRows(LONG_AND_SHORT, [], { minAminoAcids: 3 });
    expect(onlyLong).toHaveLength(1);
    expect(onlyLong[0]).toMatchObject({ start: 1, end: 246, aminoAcids: 81 });
  });

  it("refuses a multi-range selection by name instead of joining it", async () => {
    const outcome = await computeOrfs(
      ENGINE,
      request(LONG_AND_SHORT, [range(0, 30), range(60, 90)], { minAminoAcids: 1 }),
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("orf.multi-range");
      expect(outcome.message).toContain("2 ranges");
      expect(outcome.message).toContain("contiguous");
    }
  });

  it("surfaces the operation's named schema rejection for a bad minimum", async () => {
    const outcome = await computeOrfs(ENGINE, request(LONG_AND_SHORT, [], { minAminoAcids: 0 }));
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("science.invalid-parameters");
  });

  it("accepts any NCBI-defined genetic code and refuses only the undefined ids", async () => {
    const bacterial = await computeOrfs(ENGINE, request(LONG_AND_SHORT, [], { codonTable: 11 }));
    expect(bacterial.ok).toBe(true);

    const undefinedId = await computeOrfs(ENGINE, request(LONG_AND_SHORT, [], { codonTable: 7 }));
    expect(undefinedId.ok).toBe(false);
    if (!undefinedId.ok) {
      expect(undefinedId.code).toBe("science.orf.unsupported-codon-table");
    }
  });

  it("refuses a non-DNA document and an empty document", async () => {
    const protein = await computeOrfs(ENGINE, {
      ...request("MKKV"),
      document: dnaDocument("MKKV", "protein"),
    });
    expect(protein).toMatchObject({ ok: false, code: "orf.unsupported-molecule" });

    const empty = await computeOrfs(ENGINE, request(""));
    expect(empty).toMatchObject({ ok: false, code: "orf.empty-document" });
  });
});
