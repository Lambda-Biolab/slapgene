import { describe, expect, it } from "vitest";
import type { Feature, FeatureLocation, MoleculeDocument } from "@slapgene/core";
import { FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT } from "../../src/shared/ipc";
import {
  DEFAULT_FEATURE_EXPORT_COLUMNS,
  FEATURE_EXPORT_COLUMNS,
  FEATURE_EXPORT_FILE_EXTENSIONS,
  buildFeatureExport,
  escapeFeatureExportCell,
  featureExportDirectionality,
  formatFeatureExportLocation,
  sanitiseExportFileStem,
  serialiseFeatureExportRow,
  suggestFeatureExportFileName,
  type FeatureExportResult,
} from "../../src/renderer/src/feature-export-model";

function single(start: number, end: number): FeatureLocation {
  return { kind: "single", segments: [{ start, end }] };
}

function feature(overrides: Partial<Feature> = {}): Feature {
  return {
    id: "feature-1",
    name: "M13 fwd",
    type: "primer_bind",
    strand: "forward",
    location: single(378, 395),
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
    ...overrides,
  };
}

function documentWith(
  features: readonly Feature[],
  overrides: Partial<MoleculeDocument> = {},
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-1",
    revision: 0,
    name: "pUC19",
    molecule: "dna",
    topology: "circular",
    strandedness: "double",
    residues: "A".repeat(2_686),
    features,
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
    ...overrides,
  };
}

function expectPlan(result: FeatureExportResult) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  return result.plan;
}

describe("feature export text", () => {
  it("writes one row per feature with the reviewed default columns and one trailing newline", () => {
    const document = documentWith([
      feature(),
      feature({
        id: "feature-2",
        name: "Kozak sequence",
        type: "misc_feature",
        location: single(987, 997),
      }),
      feature({
        id: "feature-3",
        name: "EGF",
        type: "CDS",
        location: single(993, 1_713),
      }),
    ]);

    const plan = expectPlan(
      buildFeatureExport(document, { columns: DEFAULT_FEATURE_EXPORT_COLUMNS, delimiter: "tab" }),
    );

    expect(plan.columns).toEqual(["name", "location"]);
    expect(plan.rows).toEqual([
      ["M13 fwd", "379..395"],
      ["Kozak sequence", "988..997"],
      ["EGF", "994..1713"],
    ]);
    expect(plan.rowCount).toBe(3);
    expect(plan.text).toBe("M13 fwd\t379..395\nKozak sequence\t988..997\nEGF\t994..1713\n");
    expect(plan.suggestedFileName).toBe("Features from pUC19.txt");
  });

  it("writes every selected column in the canonical order and one cell per column", () => {
    const document = documentWith([feature()]);
    const plan = expectPlan(
      buildFeatureExport(document, {
        columns: ["type", "size", "name", "directionality", "location"],
        delimiter: "tab",
      }),
    );

    expect(plan.columns).toEqual(["name", "location", "size", "directionality", "type"]);
    expect(plan.rows[0]).toEqual(["M13 fwd", "379..395", "17", "forward", "primer_bind"]);
    expect(plan.text).toBe("M13 fwd\t379..395\t17\tforward\tprimer_bind\n");
  });

  it("accepts every column combination and collapses duplicates", () => {
    const document = documentWith([feature()]);
    for (let mask = 0; mask < 1 << FEATURE_EXPORT_COLUMNS.length; mask += 1) {
      const columns = FEATURE_EXPORT_COLUMNS.filter(
        (_column, index) => (mask & (1 << index)) !== 0,
      );
      const result = buildFeatureExport(document, { columns, delimiter: "comma" });
      if (columns.length === 0) {
        expect(result).toMatchObject({ ok: false, code: "feature-export.no-columns" });
        continue;
      }
      const plan = expectPlan(result);
      expect(plan.columns).toEqual(columns);
      expect(plan.rows[0]).toHaveLength(columns.length);
    }

    const deduplicated = expectPlan(
      buildFeatureExport(document, {
        columns: ["location", "name", "name", "location"],
        delimiter: "tab",
      }),
    );
    expect(deduplicated.columns).toEqual(["name", "location"]);
  });

  it("keeps a joined location in SnapGene notation instead of flattening it", () => {
    const document = documentWith([
      feature({
        location: {
          kind: "joined",
          segments: [
            { start: 0, end: 30 },
            { start: 60, end: 90 },
          ],
        },
      }),
    ]);
    const plan = expectPlan(
      buildFeatureExport(document, { columns: ["name", "location", "size"], delimiter: "tab" }),
    );
    expect(plan.rows[0]).toEqual(["M13 fwd", "join(1..30,61..90)", "60"]);
  });

  it("writes a circular wrap as the stored two-segment join, not one span", () => {
    const location: FeatureLocation = {
      kind: "circular-wrap",
      segments: [
        { start: 2_599, end: 2_686 },
        { start: 0, end: 50 },
      ],
    };
    expect(formatFeatureExportLocation(location)).toBe("join(2600..2686,1..50)");

    const plan = expectPlan(
      buildFeatureExport(documentWith([feature({ location })]), {
        columns: ["location", "size"],
        delimiter: "tab",
      }),
    );
    expect(plan.rows[0]).toEqual(["join(2600..2686,1..50)", "137"]);
  });

  it("sizes a single segment from its residue span", () => {
    const plan = expectPlan(
      buildFeatureExport(documentWith([feature({ location: single(100, 200) })]), {
        columns: ["size"],
        delimiter: "tab",
      }),
    );
    expect(plan.rows[0]).toEqual(["100"]);
  });

  it("writes forward, reverse and none for directionality", () => {
    const double = documentWith([
      feature({ id: "forward", strand: "forward" }),
      feature({
        id: "reverse",
        strand: "reverse",
        location: {
          kind: "joined",
          segments: [
            { start: 0, end: 10 },
            { start: 20, end: 30 },
          ],
        },
      }),
    ]);
    expect(featureExportDirectionality(double, double.features[0]!)).toBe("forward");
    expect(featureExportDirectionality(double, double.features[1]!)).toBe("reverse");

    const singleStranded = documentWith([feature({ strand: "reverse" })], {
      molecule: "rna",
      strandedness: "single",
    });
    expect(featureExportDirectionality(singleStranded, singleStranded.features[0]!)).toBe("none");
    const plan = expectPlan(
      buildFeatureExport(singleStranded, { columns: ["directionality"], delimiter: "tab" }),
    );
    expect(plan.text).toBe("none\n");
  });

  it("writes an empty cell for an empty feature name", () => {
    const document = documentWith([feature({ name: "" })]);
    expect(
      expectPlan(buildFeatureExport(document, { columns: ["name", "location"], delimiter: "tab" }))
        .text,
    ).toBe("\t379..395\n");
    expect(
      expectPlan(
        buildFeatureExport(document, { columns: ["name", "location"], delimiter: "comma" }),
      ).text,
    ).toBe(",379..395\n");
  });

  it("does not mutate the document", () => {
    const document = documentWith([
      feature(),
      feature({
        id: "feature-2",
        location: {
          kind: "joined",
          segments: [
            { start: 0, end: 5 },
            { start: 10, end: 15 },
          ],
        },
      }),
    ]);
    const before = JSON.stringify(document);
    const featuresBefore = document.features;
    expectPlan(
      buildFeatureExport(document, {
        columns: FEATURE_EXPORT_COLUMNS,
        delimiter: "comma",
      }),
    );
    expect(JSON.stringify(document)).toBe(before);
    expect(document.features).toBe(featuresBefore);
  });
});

describe("feature export escaping", () => {
  it("quotes only cells that contain the delimiter, a quote or a line break", () => {
    expect(escapeFeatureExportCell("alpha,beta", "comma")).toBe('"alpha,beta"');
    expect(escapeFeatureExportCell("alpha,beta", "tab")).toBe("alpha,beta");
    expect(escapeFeatureExportCell("alpha\tbeta", "tab")).toBe('"alpha\tbeta"');
    expect(escapeFeatureExportCell("alpha\tbeta", "comma")).toBe("alpha\tbeta");
    expect(escapeFeatureExportCell('say "hi"', "tab")).toBe('"say ""hi"""');
    expect(escapeFeatureExportCell("line\nbreak", "comma")).toBe('"line\nbreak"');
    expect(escapeFeatureExportCell("plain", "comma")).toBe("plain");
  });

  it("keeps a comma in a feature name inside one comma-separated cell", () => {
    const document = documentWith([feature({ name: "A, B" })]);
    const plan = expectPlan(
      buildFeatureExport(document, { columns: ["name", "location"], delimiter: "comma" }),
    );
    expect(plan.text).toBe('"A, B",379..395\n');
    expect(plan.rows[0]).toEqual(["A, B", "379..395"]);
  });

  it("uses the same escaping in rows and in the dialog preview", () => {
    expect(serialiseFeatureExportRow(['A "quoted" name', "1..10"], "comma")).toBe(
      '"A ""quoted"" name",1..10',
    );
    expect(serialiseFeatureExportRow(["A, B", "1..10"], "tab")).toBe("A, B\t1..10");
  });
});

describe("feature export refusals and file names", () => {
  it("refuses a document with no features by name", () => {
    expect(buildFeatureExport(documentWith([]), { columns: ["name"], delimiter: "tab" })).toEqual({
      ok: false,
      code: "feature-export.no-features",
      message: "This document has no features to export.",
    });
  });

  it("refuses an empty column set by name", () => {
    expect(
      buildFeatureExport(documentWith([feature()]), { columns: [], delimiter: "tab" }),
    ).toEqual({
      ok: false,
      code: "feature-export.no-columns",
      message: "Choose at least one column to export.",
    });
  });

  it("sanitises the document name with the existing save-path rule", () => {
    expect(sanitiseExportFileStem("pUC19 (cloning vector)")).toBe("pUC19_cloning_vector_");
    expect(sanitiseExportFileStem("a/b:c*d?e")).toBe("a_b_c_d_e");
    expect(sanitiseExportFileStem("pUC19.dna")).toBe("pUC19.dna");
  });

  it("names the file from the source document and the chosen delimiter", () => {
    expect(suggestFeatureExportFileName("pUC19 (cloning vector)", "tab")).toBe(
      "Features from pUC19_cloning_vector_.txt",
    );
    expect(suggestFeatureExportFileName("pUC19 (cloning vector)", "comma")).toBe(
      "Features from pUC19_cloning_vector_.csv",
    );
    expect(FEATURE_EXPORT_FILE_EXTENSIONS.tab).toBe(".txt");
    expect(FEATURE_EXPORT_FILE_EXTENSIONS.comma).toBe(".csv");
  });

  it("keeps a long document name inside the save channel's base-name limit", () => {
    const document = documentWith([feature()], { name: "x".repeat(1_024) });
    for (const delimiter of ["tab", "comma"] as const) {
      const plan = expectPlan(buildFeatureExport(document, { columns: ["name"], delimiter }));
      expect(plan.suggestedFileName).toHaveLength(FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT);
      expect(plan.suggestedFileName.startsWith("Features from xxx")).toBe(true);
      expect(plan.suggestedFileName.endsWith(FEATURE_EXPORT_FILE_EXTENSIONS[delimiter])).toBe(true);
    }
  });

  it("ends a non-empty export with exactly one newline", () => {
    const document = documentWith([feature(), feature({ id: "feature-2" })]);
    const plan = expectPlan(buildFeatureExport(document, { columns: ["name"], delimiter: "tab" }));
    expect(plan.text.endsWith("\n")).toBe(true);
    expect(plan.text.endsWith("\n\n")).toBe(false);
    expect(plan.text.match(/\n/gu)).toHaveLength(plan.rowCount);
  });
});
