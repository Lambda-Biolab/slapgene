import type { MoleculeDocument, Span } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  RNA_FOLD_BASE_SPACING,
  RNA_FOLD_FRAME_LEFT,
  RNA_FOLD_FRAME_MIN_WIDTH,
  buildRnaFoldLayout,
  chooseFoldWindow,
  computeRnaFold,
  describeFoldWindow,
  formatRnaFoldEnergy,
  rnaFoldScienceEngine,
  type FoldWindow,
} from "../../src/renderer/src/rna-fold-model";

const ENGINE = createSlapGeneScienceEngine();
const HAIRPIN = "GGGAAACCC";

function document(residues: string, molecule: "dna" | "rna" | "protein" = "dna"): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-rna-fold",
    revision: 0,
    name: "rna_fold",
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

function foldWindow(residues: string, selection: readonly Span[]): FoldWindow {
  return chooseFoldWindow(document(residues), selection);
}

describe("RNA fold input window", () => {
  it("folds the first range selection and reports 1-based document bounds", () => {
    const window = foldWindow("AAGGGAAACCC", [range(2, 11)]);

    expect(window.source).toBe("selection");
    expect(window.residues).toBe(HAIRPIN);
    expect(window.documentStart).toBe(2);
    expect(window.documentEnd).toBe(11);
    expect(window.selectionRanges).toBe(1);
    expect(describeFoldWindow(window)).toBe("selection 3–11");
  });

  it("ignores a caret-only selection and folds the whole document", () => {
    const window = foldWindow("AAGGGAAACCC", [{ kind: "caret", start: 3, end: 3 }]);

    expect(window.source).toBe("document");
    expect(window.residues).toBe("AAGGGAAACCC");
    expect(window.documentStart).toBe(0);
    expect(window.documentEnd).toBe(11);
    expect(describeFoldWindow(window)).toBe("whole document");
  });

  it("folds only the first of several selected ranges and counts them", () => {
    const window = foldWindow("GGGAAACCCAAA", [range(9, 12), range(0, 9)]);

    expect(window.residues).toBe(HAIRPIN);
    expect(window.source).toBe("selection");
    expect(window.selectionRanges).toBe(2);
    expect(describeFoldWindow(window)).toBe("selection 1–9");
  });
});

describe("RNA fold arc layout", () => {
  it("draws one arc per nested pair with a deterministic viewBox", () => {
    const layout = buildRnaFoldLayout(
      {
        structure: "(((...)))",
        pairs: [
          { i: 0, j: 8 },
          { i: 1, j: 7 },
          { i: 2, j: 6 },
        ],
        energy: -1.2,
      },
      HAIRPIN,
    );

    expect(layout.bases).toHaveLength(9);
    expect(layout.bases.map((base) => base.base).join("")).toBe(HAIRPIN);
    expect(layout.bases[0]?.x).toBe(RNA_FOLD_FRAME_LEFT);
    expect(layout.arcs).toHaveLength(3);
    expect(layout.pairCount).toBe(3);
    expect(layout.ignoredPairCount).toBe(0);
    expect(layout.width).toBe(RNA_FOLD_FRAME_MIN_WIDTH);
    expect(layout.baselineY).toBe(66);
    expect(layout.height).toBe(96);
    expect(layout.arcs.map((arc) => arc.height)).toEqual([46, 38, 30]);
    expect(new Set(layout.arcs.map((arc) => arc.path)).size).toBe(3);
    expect(layout.arcs[0]?.path).toBe("M24 60 Q68 14 112 60");
    expect(layout.energy).toBe(-1.2);
  });

  it("converts pair positions to 1-based display rows in 5-prime order", () => {
    const layout = buildRnaFoldLayout(
      {
        structure: "(((...)))",
        pairs: [
          { i: 2, j: 6 },
          { i: 0, j: 8 },
        ],
        energy: -1.2,
      },
      HAIRPIN,
    );

    expect(layout.pairs).toEqual([
      { pairIndex: 0, left: 1, right: 9, leftBase: "G", rightBase: "C" },
      { pairIndex: 1, left: 3, right: 7, leftBase: "G", rightBase: "C" },
    ]);
  });

  it("does not crash on crossing pairs the contract cannot produce", () => {
    const layout = buildRnaFoldLayout(
      {
        structure: "(((...)))",
        pairs: [
          { i: 0, j: 4 },
          { i: 1, j: 5 },
          { i: 2, j: 6 },
        ],
        energy: 0,
      },
      HAIRPIN,
    );

    expect(layout.arcs).toHaveLength(3);
    expect(layout.pairCount).toBe(3);
    expect(layout.pairs.map((pair) => [pair.left, pair.right])).toEqual([
      [1, 5],
      [2, 6],
      [3, 7],
    ]);
    expect(layout.pairs.map((pair) => pair.leftBase)).toEqual(["G", "G", "G"]);
    expect(layout.pairs.map((pair) => pair.rightBase)).toEqual(["A", "A", "C"]);
  });

  it("skips and counts malformed pairs instead of rendering them", () => {
    const layout = buildRnaFoldLayout(
      {
        structure: "(((...)))",
        pairs: [
          { i: 0, j: 8 },
          { i: 9, j: 10 },
          { i: 4, j: 4 },
        ],
        energy: -1.2,
      },
      HAIRPIN,
    );

    expect(layout.pairCount).toBe(1);
    expect(layout.ignoredPairCount).toBe(2);
    expect(layout.arcs).toHaveLength(1);
    expect(layout.pairs).toHaveLength(1);
  });

  it("renders a no-pair fold explicitly instead of leaving it blank", () => {
    const layout = buildRnaFoldLayout({ structure: "....", pairs: [], energy: 0 }, "ACGU");

    expect(layout.bases).toHaveLength(4);
    expect(layout.bases.map((base) => base.base).join("")).toBe("ACGU");
    expect(layout.arcs).toHaveLength(0);
    expect(layout.pairs).toHaveLength(0);
    expect(layout.pairCount).toBe(0);
    expect(layout.baselineY).toBe(20);
    expect(layout.height).toBe(50);
    expect(formatRnaFoldEnergy(layout.energy)).toBe("0");
  });

  it("lays out a single base without an arc", () => {
    const layout = buildRnaFoldLayout({ structure: ".", pairs: [], energy: 0 }, "A");

    expect(layout.bases).toEqual([{ index: 0, base: "A", x: RNA_FOLD_FRAME_LEFT }]);
    expect(layout.arcs).toHaveLength(0);
    expect(layout.width).toBe(RNA_FOLD_FRAME_MIN_WIDTH);
  });

  it("lays out the 150-base extreme with horizontal scrolling", () => {
    const structure = `${"(".repeat(3)}${".".repeat(144)}${")".repeat(3)}`;
    const residues = `${"G".repeat(3)}${"A".repeat(144)}${"C".repeat(3)}`;
    const layout = buildRnaFoldLayout(
      {
        structure,
        pairs: [
          { i: 0, j: 149 },
          { i: 1, j: 148 },
          { i: 2, j: 147 },
        ],
        energy: -1.2,
      },
      residues,
    );

    expect(layout.bases).toHaveLength(150);
    expect(layout.bases.map((base) => base.base).join("")).toBe(residues);
    expect(layout.arcs).toHaveLength(3);
    expect(layout.width).toBe(RNA_FOLD_FRAME_LEFT * 2 + (150 - 1) * RNA_FOLD_BASE_SPACING);
    expect(layout.width).toBe(1687);
    expect(layout.arcs.map((arc) => arc.height)).toEqual([140, 140, 140]);
    expect(layout.baselineY).toBe(160);
    expect(layout.height).toBe(190);
    expect(layout.pairs.at(-1)).toEqual({
      pairIndex: 2,
      left: 3,
      right: 148,
      leftBase: "G",
      rightBase: "C",
    });
  });

  it("keeps the energy text free of invented precision", () => {
    expect(formatRnaFoldEnergy(-1.2)).toBe("-1.2");
    expect(formatRnaFoldEnergy(-21.9)).toBe("-21.9");
    expect(formatRnaFoldEnergy(0)).toBe("0");
    expect(formatRnaFoldEnergy(Number.POSITIVE_INFINITY)).toBe("n/a");
  });
});

describe("RNA fold through the science engine", () => {
  it("folds a DNA hairpin in process and exposes the science output", async () => {
    const outcome = await computeRnaFold(ENGINE, {
      document: document(HAIRPIN),
      selection: [],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.window.source).toBe("document");
    expect(outcome.output.structure).toBe("(((...)))");
    expect(outcome.output.energy).toBe(-1.2);
    expect(outcome.output.pairs).toEqual([
      { i: 0, j: 8 },
      { i: 1, j: 7 },
      { i: 2, j: 6 },
    ]);
    expect(outcome.layout.pairCount).toBe(3);
    expect(outcome.layout.bases.map((base) => base.base).join("")).toBe(HAIRPIN);
    expect(outcome.layout.pairs[0]).toEqual({
      pairIndex: 0,
      left: 1,
      right: 9,
      leftBase: "G",
      rightBase: "C",
    });
  });

  it("folds a short selection inside an over-length document", async () => {
    const residues = `${"A".repeat(20)}${HAIRPIN}${"T".repeat(171)}`;
    const outcome = await computeRnaFold(ENGINE, {
      document: document(residues),
      selection: [range(20, 29)],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.window.source).toBe("selection");
    expect(outcome.window.documentStart).toBe(20);
    expect(outcome.window.residues).toBe(HAIRPIN);
    expect(outcome.output.structure).toBe("(((...)))");
    expect(outcome.output.energy).toBe(-1.2);
  });

  it("folds an RNA molecule with U as the RNA base, not the DNA hairpin", async () => {
    // U at index 3 pairs with the loop's A at index 7 and is drawn as U; the
    // DNA hairpin the other cases fold is a different molecule with a different
    // stem, so its structure and energy cannot stand in for this one.
    const residues = "GGGUAAAACCC";
    const rna = await computeRnaFold(ENGINE, {
      document: document(residues, "rna"),
      selection: [],
    });
    const dna = await computeRnaFold(ENGINE, {
      document: document(HAIRPIN),
      selection: [],
    });

    expect(rna.ok).toBe(true);
    if (!rna.ok) return;
    expect(dna.ok).toBe(true);
    if (!dna.ok) return;

    expect(rna.output.structure).toBe("((((...))))");
    expect(rna.output.energy).toBe(-2.9);
    expect(rna.output.pairs).toEqual([
      { i: 0, j: 10 },
      { i: 1, j: 9 },
      { i: 2, j: 8 },
      { i: 3, j: 7 },
    ]);
    expect(rna.layout.bases.map((base) => base.base).join("")).toBe(residues);
    expect(rna.layout.pairs.at(-1)).toEqual({
      pairIndex: 3,
      left: 4,
      right: 8,
      leftBase: "U",
      rightBase: "A",
    });

    expect(rna.output).not.toEqual(dna.output);
    expect(rna.output.structure).not.toBe(dna.output.structure);
    expect(rna.output.energy).not.toBe(dna.output.energy);
  });

  it("refuses an unselected over-length document by the named diagnostic", async () => {
    const outcome = await computeRnaFold(ENGINE, {
      document: document("A".repeat(200)),
      selection: [],
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.rna-fold.sequence-too-long");
    expect(outcome.message).toContain("150");
  });

  it("refuses an over-length selection by the same named diagnostic", async () => {
    const outcome = await computeRnaFold(ENGINE, {
      document: document("A".repeat(200)),
      selection: [range(0, 200)],
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.rna-fold.sequence-too-long");
  });

  it("refuses a protein document by name", async () => {
    const outcome = await computeRnaFold(ENGINE, {
      document: document("MPEPTIDE", "protein"),
      selection: [],
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.rna-fold.unsupported-molecule");
    expect(outcome.message).toContain("protein");
  });

  it("shares one renderer science engine", () => {
    expect(rnaFoldScienceEngine()).toBe(rnaFoldScienceEngine());
  });
});
