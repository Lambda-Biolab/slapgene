import type { MoleculeDocument } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CRISPR_GUIDE_LENGTH,
  DEFAULT_CRISPR_PAM,
  NO_GUIDE_FILTERS,
  chooseGuideScope,
  computeGuides,
  filterGuideRows,
  formatEfficacy,
  formatGcPercent,
  sortGuideRows,
  type GuideRow,
} from "../../src/renderer/src/crispr-model";
import {
  GUIDE_TSV_COLUMNS,
  GUIDE_TSV_EMPTY_CODE,
  buildGuideTsv,
  suggestedGuideFileName,
} from "../../src/renderer/src/crispr-export-model";

const ENGINE = createSlapGeneScienceEngine();

/** The same 129 bp fixture the guide-model suite uses; six SpCas9 guides. */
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

async function realRows(): Promise<readonly GuideRow[]> {
  const document: MoleculeDocument = {
    schemaVersion: 1,
    documentId: "doc-crispr-export",
    revision: 0,
    name: "pGUIDE",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: GUIDE_RESIDUES,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
  const outcome = await computeGuides(ENGINE, {
    document,
    selection: [],
    pam: DEFAULT_CRISPR_PAM,
    guideLength: DEFAULT_CRISPR_GUIDE_LENGTH,
    scope: chooseGuideScope(document, []),
  });
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.rows;
}

function row(index: number, overrides: Partial<GuideRow> = {}): GuideRow {
  return {
    id: `export-${String(index)}`,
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
    ...overrides,
  };
}

function dataLines(text: string): readonly string[] {
  return text.split("\n").slice(1, -1);
}

describe("guide TSV header", () => {
  it("is exactly the dialog's visible columns in table order", () => {
    expect(GUIDE_TSV_COLUMNS).toEqual([
      "Spacer",
      "PAM",
      "Position",
      "Strand",
      "GC %",
      "Poly-T",
      "Efficacy",
      "GC score",
      "Poly-T penalty",
      "Seed",
      "PAM-proximal",
      "Self-complement",
      "Homopolymer",
    ]);
    const result = buildGuideTsv([row(0)], { documentName: "pGUIDE" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text.split("\n")[0]).toBe(GUIDE_TSV_COLUMNS.join("\t"));
  });

  it("has no hidden column and one tab between adjacent cells", () => {
    const result = buildGuideTsv([row(0)], { documentName: "pGUIDE" });
    if (!result.ok) throw new Error(result.message);
    const line = dataLines(result.text)[0];
    expect(line?.split("\t")).toHaveLength(GUIDE_TSV_COLUMNS.length);
    expect(result.text).not.toContain("Cut");
    expect(result.text).not.toContain("Off-target");
  });
});

describe("guide TSV rows", () => {
  it("writes the screen formatters' exact values", () => {
    const result = buildGuideTsv([row(0)], { documentName: "pGUIDE" });
    if (!result.ok) throw new Error(result.message);
    expect(dataLines(result.text)).toEqual([
      [
        "ACGTACGTACGTACGTACGT",
        "TGG",
        "1",
        "+",
        "50.0%",
        "no",
        "1.400",
        "1.000",
        "0.000",
        "0.200",
        "0.200",
        "0.000",
        "0.000",
      ].join("\t"),
    ]);
  });

  it("matches the dialog formatters for a real guide's GC and efficacy breakdown", async () => {
    const [first] = await realRows();
    if (first === undefined) throw new Error("fixture produced no guide");
    const result = buildGuideTsv([first], { documentName: "pGUIDE" });
    if (!result.ok) throw new Error(result.message);
    const cells = dataLines(result.text)[0]?.split("\t") ?? [];
    expect(cells[4]).toBe(formatGcPercent(first.gcPercent));
    expect(cells[5]).toBe(first.polyT ? "yes" : "no");
    expect(cells.slice(6)).toEqual([
      formatEfficacy(first.efficacy.total),
      formatEfficacy(first.efficacy.gcScore),
      formatEfficacy(first.efficacy.polyTPenalty),
      formatEfficacy(first.efficacy.seedScore),
      formatEfficacy(first.efficacy.pamProximalScore),
      formatEfficacy(first.efficacy.selfComplementPenalty),
      formatEfficacy(first.efficacy.homopolymerPenalty),
    ]);
    expect(cells[4]).toBe("55.0%");
  });

  it("keeps the caller's filtered and sorted order without re-sorting", async () => {
    const ordered = sortGuideRows(await realRows(), {
      key: "position",
      direction: "descending",
    });
    const filtered = filterGuideRows(ordered, { ...NO_GUIDE_FILTERS, strand: "+" });
    const result = buildGuideTsv(filtered, { documentName: "pGUIDE" });
    if (!result.ok) throw new Error(result.message);
    expect(dataLines(result.text).map((line) => line.split("\t")[2])).toEqual(
      filtered.map((guide) => String(guide.position)),
    );
    expect(filtered.map((guide) => guide.position)).toEqual([96, 95, 72, 39, 1]);
  });

  it("escapes tabs, carriage returns and newlines inside a cell with spaces", () => {
    const result = buildGuideTsv([row(0, { spacer: "AC\tGT\nAC\rGT", pam: "T\tGG" })], {
      documentName: "pGUIDE",
    });
    if (!result.ok) throw new Error(result.message);
    const lines = dataLines(result.text);
    expect(lines).toHaveLength(1);
    const cells = lines[0]?.split("\t") ?? [];
    expect(cells).toHaveLength(GUIDE_TSV_COLUMNS.length);
    expect(cells[0]).toBe("AC GT AC GT");
    expect(cells[1]).toBe("T GG");
  });

  it("writes one newline-terminated line per supplied row", () => {
    const rows = [row(0), row(1), row(2)];
    const result = buildGuideTsv(rows, { documentName: "pGUIDE" });
    if (!result.ok) throw new Error(result.message);
    expect(result.rowCount).toBe(3);
    expect(result.text.endsWith("\n")).toBe(true);
    expect(result.text.split("\n")).toHaveLength(5);
  });

  it("does not mutate the supplied rows or their order", async () => {
    const rows = await realRows();
    const before = JSON.parse(JSON.stringify(rows)) as unknown;
    buildGuideTsv(rows, { documentName: "pGUIDE" });
    expect(JSON.parse(JSON.stringify(rows))).toEqual(before);
  });
});

describe("guide TSV refusal and file name", () => {
  it("refuses zero rows by name instead of writing an empty file", () => {
    const result = buildGuideTsv([], { documentName: "pGUIDE" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe(GUIDE_TSV_EMPTY_CODE);
    expect(result.code).toBe("crispr.export-empty");
    expect(result.message).toContain("no rows to export");
    expect(result.message).toContain("PAM");
  });

  it("suggests '<document name> guides.tsv' with the existing sanitisation rule", () => {
    expect(suggestedGuideFileName("pGUIDE")).toBe("pGUIDE guides.tsv");
    expect(suggestedGuideFileName("my /plas\tmid?.gb")).toBe("my_plas_mid_.gb guides.tsv");
    expect(suggestedGuideFileName("pBR322-mini_2.1")).toBe("pBR322-mini_2.1 guides.tsv");
    expect(suggestedGuideFileName("   ")).toBe("document guides.tsv");
  });

  it("bounds the suggested name to the save channel's base-name limit", () => {
    const name = suggestedGuideFileName("p".repeat(400));
    expect(name.length).toBeLessThanOrEqual(255);
    expect(name.endsWith(" guides.tsv")).toBe(true);
  });

  it("carries the suggested name on a successful build", () => {
    const result = buildGuideTsv([row(0)], { documentName: "my plasmid" });
    if (!result.ok) throw new Error(result.message);
    expect(result.suggestedFileName).toBe("my_plasmid guides.tsv");
  });
});
