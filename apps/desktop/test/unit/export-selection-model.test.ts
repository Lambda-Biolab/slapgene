import {
  parseMoleculeDocument,
  type Feature,
  type MoleculeDocument,
  type Primer,
  type Translation,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  buildSelectionExportDocument,
  resolveSelectionExportRange,
  selectionExportDocumentName,
  selectionExportFormats,
} from "../../src/renderer/src/export-selection-model";

const RESIDUES = "ACGT".repeat(10);
const RANGE = { kind: "range" as const, start: 0, end: 1 };

function feature(
  id: string,
  location: Feature["location"],
  strand: Feature["strand"] = "forward",
): Feature {
  return {
    id,
    name: id,
    type: "misc_feature",
    strand,
    location,
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(id: string, sequence: string, metadata: Primer["metadata"] = {}): Primer {
  return {
    id,
    name: id,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata,
  };
}

function translation(id: string, start: number, end: number): Translation {
  return {
    id,
    residues: "M",
    source: { kind: "range", start, end },
    frame: 1,
    codonTable: 1,
    sourceStrand: "forward",
    notes: "",
    metadata: {},
  };
}

function dna(overrides: Partial<MoleculeDocument> = {}): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-source",
    revision: 7,
    name: "pUC19 test",
    molecule: "dna",
    topology: "circular",
    strandedness: "double",
    residues: RESIDUES,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: true, dcm: false, ecoki: false },
    metadata: { genbank: { locus: "TEST" } },
    provenance: [{ id: "prov-1", source: "fixture", timestamp: null, detail: { note: "source" } }],
    ...overrides,
  };
}

function protein(overrides: Partial<MoleculeDocument> = {}): MoleculeDocument {
  return dna({
    documentId: "doc-protein",
    name: "PphIS4",
    molecule: "protein",
    topology: "linear",
    strandedness: "single",
    residues: "MEEPQSDPSV",
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
    ...overrides,
  });
}

describe("export selection model > range validation", () => {
  it("refuses an empty selection by name", () => {
    const result = buildSelectionExportDocument(dna(), [], "fasta");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("export-selection.empty");
  });

  it("refuses a multi-range selection by name", () => {
    const result = buildSelectionExportDocument(
      dna(),
      [
        { kind: "range", start: 0, end: 5 },
        { kind: "range", start: 10, end: 15 },
      ],
      "fasta",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("export-selection.multiple-ranges");
  });

  it("refuses without a document", () => {
    const result = buildSelectionExportDocument(null, [RANGE], "fasta");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("export-selection.no-document");
  });

  it("clamps a selection that runs past the molecule", () => {
    const range = resolveSelectionExportRange(dna(), [{ kind: "range", start: 30, end: 999 }]);
    expect(range).toEqual({ ok: true, start: 30, end: 40 });
  });
});

describe("export selection model > slice boundaries", () => {
  it("exports the first base with a one-based name", () => {
    const result = buildSelectionExportDocument(
      dna(),
      [{ kind: "range", start: 0, end: 1 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.residues).toBe("A");
    expect(result.document.name).toBe("pUC19_test_-_1-1");
    expect(result.summary).toMatchObject({ start: 0, end: 1, length: 1 });
  });

  it("exports the last base with a one-based name", () => {
    const result = buildSelectionExportDocument(
      dna(),
      [{ kind: "range", start: 39, end: 40 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.residues).toBe("T");
    expect(result.document.name).toBe("pUC19_test_-_40-40");
  });

  it("exports the whole molecule as a linear document", () => {
    const result = buildSelectionExportDocument(
      dna(),
      [{ kind: "range", start: 0, end: 40 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.residues).toBe(RESIDUES);
    expect(result.document.topology).toBe("linear");
    expect(result.document.name).toBe("pUC19_test_-_1-40");
    expect(result.document.revision).toBe(0);
    expect(result.document.documentId).toBe("doc-source");
    expect(result.document.strandedness).toBe("double");
  });

  it("does not mutate the source document", () => {
    const source = dna({
      features: [
        feature("f1", {
          kind: "single",
          segments: [{ start: 5, end: 15 }],
        }),
      ],
    });
    const before = structuredClone(source);
    const result = buildSelectionExportDocument(
      source,
      [{ kind: "range", start: 10, end: 20 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    expect(source).toEqual(before);
  });
});

describe("export selection model > annotations", () => {
  it("shifts a feature wholly inside and drops one outside", () => {
    const result = buildSelectionExportDocument(
      dna({
        features: [
          feature("inside", {
            kind: "single",
            segments: [{ start: 12, end: 18 }],
          }),
          feature("outside", {
            kind: "single",
            segments: [{ start: 0, end: 5 }],
          }),
        ],
      }),
      [{ kind: "range", start: 10, end: 20 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.features).toHaveLength(1);
    expect(result.document.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 2, end: 8 }],
    });
    expect(result.summary).toMatchObject({
      keptFeatures: 1,
      clippedFeatures: 0,
      droppedFeatures: 1,
    });
  });

  it("clips a single-segment feature at each boundary", () => {
    const result = buildSelectionExportDocument(
      dna({
        features: [
          feature("left", {
            kind: "single",
            segments: [{ start: 2, end: 15 }],
          }),
          feature("right", {
            kind: "single",
            segments: [{ start: 25, end: 38 }],
          }),
        ],
      }),
      [{ kind: "range", start: 10, end: 30 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.features.map((entry) => entry.location)).toEqual([
      { kind: "single", segments: [{ start: 0, end: 5 }] },
      { kind: "single", segments: [{ start: 15, end: 20 }] },
    ]);
    expect(result.summary.clippedFeatures).toBe(2);
  });

  it("keeps a joined feature wholly inside and preserves strand", () => {
    const result = buildSelectionExportDocument(
      dna({
        features: [
          feature(
            "joined",
            {
              kind: "joined",
              segments: [
                { start: 12, end: 16 },
                { start: 20, end: 24 },
              ],
            },
            "reverse",
          ),
        ],
      }),
      [{ kind: "range", start: 10, end: 30 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.features[0]?.strand).toBe("reverse");
    expect(result.document.features[0]?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 2, end: 6 },
        { start: 10, end: 14 },
      ],
    });
  });

  it("drops a joined feature that crosses the boundary", () => {
    const result = buildSelectionExportDocument(
      dna({
        features: [
          feature("joined", {
            kind: "joined",
            segments: [
              { start: 5, end: 15 },
              { start: 25, end: 35 },
            ],
          }),
        ],
      }),
      [{ kind: "range", start: 10, end: 30 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.features).toHaveLength(0);
    expect(result.summary).toMatchObject({ droppedFeatures: 1, clippedFeatures: 0 });
  });

  it("drops a circular-wrap feature on a proper fragment", () => {
    const result = buildSelectionExportDocument(
      dna({
        features: [
          feature("wrap", {
            kind: "circular-wrap",
            segments: [
              { start: 35, end: 40 },
              { start: 0, end: 5 },
            ],
          }),
        ],
      }),
      [{ kind: "range", start: 0, end: 20 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.features).toHaveLength(0);
    expect(result.summary.droppedFeatures).toBe(1);
  });

  it("turns a circular-wrap feature into a joined location for a whole linear export", () => {
    const result = buildSelectionExportDocument(
      dna({
        features: [
          feature("wrap", {
            kind: "circular-wrap",
            segments: [
              { start: 35, end: 40 },
              { start: 0, end: 5 },
            ],
          }),
        ],
      }),
      [{ kind: "range", start: 0, end: 40 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.topology).toBe("linear");
    expect(result.document.features[0]?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 35, end: 40 },
        { start: 0, end: 5 },
      ],
    });
  });

  it("keeps a primer whose sequence is in the fragment and drops one that is not", () => {
    const result = buildSelectionExportDocument(
      dna({
        primers: [primer("inside", "ACGT"), primer("outside", "TTTTTTTT")],
      }),
      [{ kind: "range", start: 0, end: 8 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.primers.map((entry) => entry.id)).toEqual(["inside"]);
    expect(result.summary).toMatchObject({ keptPrimers: 1, droppedPrimers: 1 });
  });

  it("strips source binding metadata from a primer kept in a proper fragment", () => {
    const result = buildSelectionExportDocument(
      dna({
        primers: [
          primer("bound", "ACGT", {
            snapgene: { bindingSite: "0,4,0", rawXml: "<BindingSite/>" },
          }),
        ],
      }),
      [{ kind: "range", start: 0, end: 8 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.primers[0]?.metadata).toEqual({});
  });

  it("keeps a primer's source binding metadata on a whole-molecule export", () => {
    const result = buildSelectionExportDocument(
      dna({
        primers: [primer("bound", "ACGT", { bindingSite: "0,4,0" })],
      }),
      [{ kind: "range", start: 0, end: 40 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.primers[0]?.metadata).toEqual({ bindingSite: "0,4,0" });
  });

  it("shifts a translation inside the range and drops one that crosses", () => {
    const result = buildSelectionExportDocument(
      dna({
        translations: [translation("inside", 12, 20), translation("crossing", 15, 35)],
      }),
      [{ kind: "range", start: 10, end: 30 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.translations).toHaveLength(1);
    expect(result.document.translations[0]?.source).toEqual({
      kind: "range",
      start: 2,
      end: 10,
    });
    expect(result.summary).toMatchObject({
      keptTranslations: 1,
      droppedTranslations: 1,
    });
  });

  it("preserves provenance and metadata", () => {
    const source = dna();
    const result = buildSelectionExportDocument(
      source,
      [{ kind: "range", start: 0, end: 10 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.provenance).toEqual(source.provenance);
    expect(result.document.metadata).toEqual(source.metadata);
    expect(result.document.editMarkers).toEqual([]);
    expect(result.document.methylation).toEqual({ dam: false, dcm: false, ecoki: false });
  });
});

describe("export selection model > formats and names", () => {
  it("offers EMBL, FASTA and GenBank for DNA but not SnapGene or project formats", () => {
    expect(selectionExportFormats(dna())).toEqual(["embl", "fasta", "genbank"]);
  });

  it("offers FASTA only for a protein selection", () => {
    expect(selectionExportFormats(protein())).toEqual(["fasta"]);
    const result = buildSelectionExportDocument(
      protein(),
      [{ kind: "range", start: 0, end: 5 }],
      "fasta",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.molecule).toBe("protein");
    expect(result.document.residues).toBe("MEEPQ");
  });

  it("refuses a non-FASTA protein format by name", () => {
    const result = buildSelectionExportDocument(
      protein(),
      [{ kind: "range", start: 0, end: 5 }],
      "genbank",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("export-selection.format-incompatible");
    expect(result.message).toContain("FASTA");
  });

  it("refuses Plain Text and DDBJ by name because no writer exists", () => {
    for (const formatId of ["plain-text", "ddbj"] as const) {
      const result = buildSelectionExportDocument(
        dna(),
        [{ kind: "range", start: 0, end: 5 }],
        formatId,
      );
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.code).toBe("export-selection.format-unavailable");
      expect(result.message).toContain("not available");
    }
  });

  it("refuses a whole-document format that the selection save sheet does not offer", () => {
    const result = buildSelectionExportDocument(
      dna(),
      [{ kind: "range", start: 0, end: 5 }],
      "snapgene-dna",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("export-selection.format-incompatible");
  });

  it("sanitises the name and keeps the suffix when truncating", () => {
    const document = dna({ name: "My plasmid / v2" });
    expect(selectionExportDocumentName(document, 0, 4)).toBe("My_plasmid_v2_-_1-4");

    const longName = "A".repeat(2000);
    const name = selectionExportDocumentName(dna({ name: longName }), 0, 4);
    expect(name.length).toBeLessThanOrEqual(1024);
    expect(name.endsWith("_-_1-4")).toBe(true);
  });

  it("refuses to return a document that core validation rejects", () => {
    const invalid = dna({ residues: "ACGTAZGT" });
    const result = buildSelectionExportDocument(
      invalid,
      [{ kind: "range", start: 0, end: 8 }],
      "fasta",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("export-selection.invalid-document");
    expect(result.diagnostics.length).toBeGreaterThan(0);
    // The source is invalid but the model still did not mutate it.
    expect(parseMoleculeDocument(invalid).ok).toBe(false);
  });
});
