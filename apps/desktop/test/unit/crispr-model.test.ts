import type { MoleculeDocument, Span } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  CRISPR_MAX_SCOPE,
  CRISPR_TABLE_LIMIT,
  DEFAULT_CRISPR_GUIDE_LENGTH,
  DEFAULT_CRISPR_PAM,
  DEFAULT_GUIDE_SORT,
  NO_GUIDE_FILTERS,
  buildGuideRows,
  capGuideRows,
  chooseGuideScope,
  computeGuides,
  cutBondFor,
  describeCut,
  describeGuideScope,
  filterGuideRows,
  guideRow,
  sortGuideRows,
  type GuideRow,
  type GuideScope,
} from "../../src/renderer/src/crispr-model";
import type { CrisprGuide } from "@slapgene/science";

const ENGINE = createSlapGeneScienceEngine();

/**
 * 129 bp with five forward and one reverse SpCas9 guide: a GC-balanced guide at
 * position 1, a guide whose spacer begins with the reverse-strand PAM's
 * top-strand `CCA`, a poly-T/high-GC guide, two zero-GC guides and the single
 * reverse-strand guide. Raw enumeration was cross-checked against the operation.
 */
const GUIDE_RESIDUES =
  "GACGATCGATCGTAGCTAGC" +
  "TGG" +
  "AATTCGATCGATCGA" +
  "CCA" +
  "TTGCACTGATCGTAGCTAGG" +
  "AAAAAAAAAA" +
  "TTTTGCGCGCGCGCGCGCGC" +
  "TGG" +
  "ATATATATATATAATAAATA" +
  "TGG" +
  "GCTAGCTAGCTA";

function dnaDocument(
  residues: string,
  molecule: "dna" | "rna" | "protein" = "dna",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-crispr",
    revision: 0,
    name: "pGUIDE",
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

async function scan(
  residues: string,
  selection: readonly Span[] = [],
  pam = DEFAULT_CRISPR_PAM,
  guideLength = DEFAULT_CRISPR_GUIDE_LENGTH,
): Promise<Awaited<ReturnType<typeof computeGuides>>> {
  const document = dnaDocument(residues);
  return computeGuides(ENGINE, {
    document,
    selection,
    pam,
    guideLength,
    scope: chooseGuideScope(document, selection),
  });
}

async function foundRows(): Promise<readonly GuideRow[]> {
  const outcome = await scan(GUIDE_RESIDUES);
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.rows;
}

function syntheticRow(index: number, overrides: Partial<GuideRow> = {}): GuideRow {
  const base: GuideRow = {
    id: `synthetic-${String(index)}`,
    spacer: "ACGT".repeat(5),
    pam: "TGG",
    position: index + 1,
    strand: "+",
    gcContent: 0.5,
    gcPercent: 50,
    polyT: false,
    efficacy: {
      gcScore: 1,
      polyTPenalty: 0,
      seedScore: 0.2,
      pamProximalScore: 0.2,
      selfComplementPenalty: 0,
      homopolymerPenalty: 0,
      total: 1.4,
    },
    cutPosition: index + 1,
    span: { kind: "range", start: index, end: index + 20 },
  };
  return { ...base, ...overrides };
}

describe("guide scope", () => {
  it("scans the whole document when there is no range selection", () => {
    const document = dnaDocument(GUIDE_RESIDUES);
    expect(chooseGuideScope(document, [])).toEqual({
      residues: GUIDE_RESIDUES,
      source: "document",
      documentStart: 0,
      documentEnd: GUIDE_RESIDUES.length,
      selectionRanges: 0,
    });
    expect(chooseGuideScope(document, [{ kind: "caret", start: 5, end: 5 }]).source).toBe(
      "document",
    );
    expect(describeGuideScope(chooseGuideScope(document, []))).toBe("whole document");
  });

  it("scans the first range selection and reports its 1-based bounds", () => {
    const document = dnaDocument(GUIDE_RESIDUES);
    const scope = chooseGuideScope(document, [range(20, 60), range(80, 100)]);
    expect(scope.source).toBe("selection");
    expect(scope.residues).toBe(GUIDE_RESIDUES.slice(20, 60));
    expect(scope.documentStart).toBe(20);
    expect(scope.documentEnd).toBe(60);
    expect(scope.selectionRanges).toBe(2);
    expect(describeGuideScope(scope)).toBe("selection 21–60");
  });

  it("clamps a selection to the document", () => {
    const document = dnaDocument("ATGC");
    const scope = chooseGuideScope(document, [range(-5, 99)]);
    expect(scope.documentStart).toBe(0);
    expect(scope.documentEnd).toBe(4);
  });

  it("refuses a scope above 50,000 bases by name", async () => {
    const outcome = await scan("A".repeat(CRISPR_MAX_SCOPE + 1));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("crispr.scope-too-large");
    expect(outcome.message).toContain("50,001");
    expect(outcome.message).toContain("Select a region of 50,000 bases or fewer");
  });

  it("accepts exactly 50,000 bases", async () => {
    const outcome = await scan("A".repeat(CRISPR_MAX_SCOPE));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.rows).toHaveLength(0);
  });

  it("refuses a selected scope above the limit even when the document is longer", async () => {
    const document = dnaDocument("A".repeat(CRISPR_MAX_SCOPE + 100));
    const outcome = await computeGuides(ENGINE, {
      document,
      selection: [range(0, CRISPR_MAX_SCOPE + 1)],
      pam: DEFAULT_CRISPR_PAM,
      guideLength: DEFAULT_CRISPR_GUIDE_LENGTH,
      scope: chooseGuideScope(document, [range(0, CRISPR_MAX_SCOPE + 1)]),
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("crispr.scope-too-large");
    expect(outcome.message).toContain("Selected region");
  });
});

describe("guide rows and cut-site arithmetic", () => {
  it("enumerates both strands with 1-based document positions", async () => {
    const rows = await foundRows();
    expect(rows).toHaveLength(6);
    const forward = rows.filter((row) => row.strand === "+");
    const reverse = rows.filter((row) => row.strand === "-");
    expect(forward).toHaveLength(5);
    expect(reverse).toHaveLength(1);

    const first = forward[0];
    expect(first).toMatchObject({
      spacer: "GACGATCGATCGTAGCTAGC",
      pam: "TGG",
      position: 1,
      strand: "+",
      gcPercent: 55,
      polyT: false,
    });
    expect(first?.span).toEqual(range(0, 20));

    const reversed = reverse[0];
    expect(reversed).toMatchObject({
      spacer: "CCTAGCTACGATCAGTGCAA",
      pam: "TGG",
      position: 42,
      strand: "-",
      gcPercent: 50,
      polyT: false,
    });
    expect(reversed?.span).toEqual(range(41, 61));
  });

  it("places the cut 3 bases from the PAM on the forward strand", () => {
    // Spacer 0-19 (1-based 1-20), PAM at 21-23, so the cut is after base 17.
    expect(cutBondFor({ strand: "+", pamStart: 20, pam: "TGG" }, 20)).toBe(17);
  });

  it("places the cut 3 bases from the PAM on the reverse strand", () => {
    // PAM 0-based 38-40 (1-based 39-41), spacer 41-60 (1-based 42-61),
    // so the cut is after 1-based base 44, between 44 and 45.
    expect(cutBondFor({ strand: "-", pamStart: 38, pam: "TGG" }, 20)).toBe(44);
  });

  it("reports the cut and position in document coordinates for a selection scope", () => {
    const outcome = buildGuideRows(
      {
        pam: "NGG",
        guideLength: 20,
        guides: [
          {
            spacer: "GACGATCGATCGTAGCTAGC",
            pam: "TGG",
            pamStart: 20,
            spacerStart: 0,
            strand: "+",
            gcContent: 0.55,
            polyT: false,
            efficacy: {
              gcScore: 0.9,
              polyTPenalty: 0,
              seedScore: 0.2,
              pamProximalScore: 0.2,
              selfComplementPenalty: 0,
              homopolymerPenalty: 0,
              total: 1,
            },
          } satisfies CrisprGuide,
        ],
      },
      {
        residues: "",
        source: "selection",
        documentStart: 100,
        documentEnd: 120,
        selectionRanges: 1,
      } satisfies GuideScope,
    );
    expect(outcome[0]?.position).toBe(101);
    expect(outcome[0]?.span).toEqual(range(100, 120));
    expect(outcome[0]?.cutPosition).toBe(117);
  });

  it("maps both strands' cuts through a non-zero selection offset", async () => {
    // Selection 0-based 20..79 (1-based 21..80). The forward guide's top-strand
    // spacer is 0-based 38..57 with PAM 58..60, so its cut is after 1-based base
    // 55. The reverse guide's PAM is 0-based 38..40 and its spacer 41..60, so
    // its cut is after 1-based base 44. Both cuts are inside their spacers.
    const outcome = await scan(GUIDE_RESIDUES, [range(20, 80)]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.scope).toMatchObject({
      source: "selection",
      documentStart: 20,
      documentEnd: 80,
      selectionRanges: 1,
    });
    expect(
      outcome.rows.map((row) => ({
        strand: row.strand,
        position: row.position,
        cutPosition: row.cutPosition,
        span: row.span,
      })),
    ).toEqual([
      { strand: "+", position: 39, cutPosition: 55, span: range(38, 58) },
      { strand: "-", position: 42, cutPosition: 44, span: range(41, 61) },
    ]);
  });

  it("withholds a cut position for a guide shorter than 3 bases", () => {
    const guide: CrisprGuide = {
      spacer: "AC",
      pam: "TGG",
      pamStart: 2,
      spacerStart: 0,
      strand: "+",
      gcContent: 0.5,
      polyT: false,
      efficacy: {
        gcScore: 1,
        polyTPenalty: 0,
        seedScore: 0.1,
        pamProximalScore: 0.1,
        selfComplementPenalty: 0,
        homopolymerPenalty: 0,
        total: 1,
      },
    };
    const row = guideRow(guide, 2, 0);
    expect(row.cutPosition).toBeNull();
    expect(describeCut(row)).toContain("undefined");
  });

  it("describes the cut with the top-strand convention", async () => {
    const rows = await foundRows();
    const forward = rows.find((row) => row.strand === "+");
    const reverse = rows.find((row) => row.strand === "-");
    expect(forward === undefined ? "" : describeCut(forward)).toBe(
      "Cut after top-strand base 17 (between bases 17 and 18), 3 bases from the PAM",
    );
    expect(reverse === undefined ? "" : describeCut(reverse)).toBe(
      "Cut after top-strand base 44 (between bases 44 and 45), 3 bases from the PAM",
    );
  });

  it("reports GC, poly-T and the legacy efficacy breakdown", async () => {
    const rows = await foundRows();
    const polyT = rows.find((row) => row.polyT);
    expect(polyT).toMatchObject({ position: 72, gcPercent: 80, polyT: true });
    expect(polyT?.efficacy.total).toBe(0);
    expect(polyT?.efficacy.polyTPenalty).toBe(-0.5);
    expect(rows.find((row) => row.position === 95)?.gcPercent).toBe(0);
    expect(rows.find((row) => row.position === 95)?.efficacy.total).toBe(0.2);
  });
});

describe("sorting", () => {
  it("defaults to efficacy total descending with a position tie-break", async () => {
    const rows = await foundRows();
    expect(DEFAULT_GUIDE_SORT).toEqual({ key: "efficacy", direction: "descending" });
    expect(sortGuideRows(rows).map((row) => row.position)).toEqual([1, 39, 42, 95, 96, 72]);
  });

  it("sorts by position, GC and strand with toggled directions", async () => {
    const rows = await foundRows();
    expect(
      sortGuideRows(rows, { key: "position", direction: "ascending" }).map((row) => row.position),
    ).toEqual([1, 39, 42, 72, 95, 96]);
    expect(
      sortGuideRows(rows, { key: "position", direction: "descending" }).map((row) => row.position),
    ).toEqual([96, 95, 72, 42, 39, 1]);
    expect(
      sortGuideRows(rows, { key: "gc", direction: "descending" }).map((row) => row.position),
    ).toEqual([72, 1, 39, 42, 95, 96]);
    expect(
      sortGuideRows(rows, { key: "strand", direction: "ascending" }).map((row) => row.strand),
    ).toEqual(["+", "+", "+", "+", "+", "-"]);
    expect(
      sortGuideRows(rows, { key: "strand", direction: "descending" }).map((row) => row.strand),
    ).toEqual(["-", "+", "+", "+", "+", "+"]);
  });

  it("does not mutate the input order", async () => {
    const rows = await foundRows();
    const before = rows.map((row) => row.id);
    sortGuideRows(rows, { key: "gc", direction: "ascending" });
    expect(rows.map((row) => row.id)).toEqual(before);
  });
});

describe("filters", () => {
  it("starts with every guide visible", async () => {
    const rows = await foundRows();
    expect(filterGuideRows(rows, NO_GUIDE_FILTERS)).toHaveLength(rows.length);
  });

  it("applies a minimum GC percentage inclusive of the boundary", async () => {
    const rows = await foundRows();
    expect(
      filterGuideRows(rows, { ...NO_GUIDE_FILTERS, minimumGcPercent: 55 }).map(
        (row) => row.position,
      ),
    ).toEqual([1, 72]);
    expect(
      filterGuideRows(rows, { ...NO_GUIDE_FILTERS, minimumGcPercent: 50 }).map(
        (row) => row.position,
      ),
    ).toEqual([1, 39, 72, 42]);
  });

  it("filters by strand", async () => {
    const rows = await foundRows();
    expect(
      filterGuideRows(rows, { ...NO_GUIDE_FILTERS, strand: "+" }).every(
        (row) => row.strand === "+",
      ),
    ).toBe(true);
    expect(
      filterGuideRows(rows, { ...NO_GUIDE_FILTERS, strand: "-" }).map((row) => row.position),
    ).toEqual([42]);
  });

  it("hides poly-T guides", async () => {
    const rows = await foundRows();
    const visible = filterGuideRows(rows, { ...NO_GUIDE_FILTERS, hidePolyT: true });
    expect(visible).toHaveLength(5);
    expect(visible.some((row) => row.polyT)).toBe(false);
  });

  it("searches the spacer case-insensitively", async () => {
    const rows = await foundRows();
    expect(
      filterGuideRows(rows, { ...NO_GUIDE_FILTERS, search: "ttttgc" }).map((row) => row.position),
    ).toEqual([72]);
    expect(
      filterGuideRows(rows, { ...NO_GUIDE_FILTERS, search: "  cctag  " }).map(
        (row) => row.position,
      ),
    ).toEqual([42]);
    expect(filterGuideRows(rows, { ...NO_GUIDE_FILTERS, search: "CCCC" })).toHaveLength(0);
  });

  it("combines the filters with AND semantics", async () => {
    const rows = await foundRows();
    expect(
      filterGuideRows(rows, {
        minimumGcPercent: 50,
        strand: "+",
        hidePolyT: true,
        search: "ccatt",
      }).map((row) => row.position),
    ).toEqual([39]);
  });
});

describe("table cap", () => {
  it("renders the limit and states the hidden remainder", () => {
    const rows = Array.from({ length: CRISPR_TABLE_LIMIT + 37 }, (_value, index) =>
      syntheticRow(index),
    );
    const capped = capGuideRows(rows);
    expect(capped.rows).toHaveLength(CRISPR_TABLE_LIMIT);
    expect(capped.total).toBe(CRISPR_TABLE_LIMIT + 37);
    expect(capped.hidden).toBe(37);
  });

  it("does not claim a remainder below the limit", () => {
    const rows = Array.from({ length: 3 }, (_value, index) => syntheticRow(index));
    expect(capGuideRows(rows)).toMatchObject({ total: 3, hidden: 0 });
  });
});

describe("operation boundaries", () => {
  it("returns an explicit empty result for a document with no PAM site", async () => {
    const outcome = await scan("A".repeat(40));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.rows).toHaveLength(0);
  });

  it("refuses a non-DNA document by name", async () => {
    const document = dnaDocument("ACGT".repeat(20), "protein");
    const outcome = await computeGuides(ENGINE, {
      document,
      selection: [],
      pam: DEFAULT_CRISPR_PAM,
      guideLength: DEFAULT_CRISPR_GUIDE_LENGTH,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("crispr.unsupported-molecule");
  });

  it("refuses an empty document by name", async () => {
    const outcome = await scan("");
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("crispr.empty-document");
  });

  it("surfaces the operation's invalid-PAM diagnostic unchanged", async () => {
    const outcome = await scan(GUIDE_RESIDUES, [], "NGGU");
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.crispr.invalid-pam");
    expect(outcome.message).toContain("IUPAC");
  });

  it("surfaces the operation's out-of-range guide-length diagnostic", async () => {
    for (const guideLength of [0, 101, 2.5]) {
      const outcome = await scan(GUIDE_RESIDUES, [], DEFAULT_CRISPR_PAM, guideLength);
      expect(outcome.ok).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.code).toBe("science.invalid-parameters");
    }
  });

  it("passes a lowercase PAM through and returns the operation's uppercase motif", async () => {
    const outcome = await scan(GUIDE_RESIDUES, [], "ngg");
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pam).toBe("NGG");
    expect(outcome.rows).toHaveLength(6);
  });

  it("folds a selection into a guide list with document coordinates", async () => {
    const outcome = await scan(GUIDE_RESIDUES, [range(0, 60)]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.scope.source).toBe("selection");
    // A 20-base spacer plus 3-base PAM needs 23 bases inside the slice, so the
    // guides whose PAM crosses the 60-base boundary are not enumerated.
    expect(outcome.rows.map((row) => row.position)).toEqual([1]);
  });
});
