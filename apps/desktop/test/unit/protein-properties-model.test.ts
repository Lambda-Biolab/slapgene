/**
 * Protein Properties view model: scope resolution, parameter mapping, the
 * two-column table, the composition table, the pH re-query and the refusals.
 *
 * The model calculates nothing, so these tests never restate a mass, pI or
 * extinction formula: a capturing engine proves what crosses to
 * `protein-properties`, the shipped engine pins the displayed values of a known
 * peptide, and the operation's own tests pin the arithmetic.
 */
import type {
  MoleculeDocument,
  ScienceEngine,
  ScienceRequest,
  ScienceResult,
  Span,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { ProteinPropertiesOutput } from "@slapgene/science";

import {
  buildProteinPropertiesReport,
  chooseProteinSelection,
  computeProteinProperties,
  DEFAULT_PROTEIN_PH,
  describeProteinScope,
  formatAbsorbance,
  formatCharge,
  formatCompositionPercent,
  formatDalton,
  formatExtinction,
  formatIsoelectricPoint,
  formatPh,
  formatProteinLength,
  PROTEIN_AMINO_ACID_INFO,
  PROTEIN_PH_OPTIONS,
  PROTEIN_PROPERTIES_REFUSAL_CODES,
  proteinPropertiesScienceEngine,
  type ProteinPropertiesReport,
  type ProteinPropertyRow,
} from "../../src/renderer/src/protein-properties-model";

/** Human insulin chain B, the peptide the operation tests use. */
const INSULIN_B = "FVNQHLCGSHLVEALYLVCGERGFFYTPKT";

function document(overrides: Partial<MoleculeDocument> = {}): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc",
    revision: 0,
    name: "insulin chain B",
    molecule: "protein",
    topology: "linear",
    strandedness: "single",
    residues: INSULIN_B,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
    ...overrides,
  };
}

function range(start: number, end: number): Span {
  return { kind: "range", start, end };
}

function caret(position: number): Span {
  return { kind: "caret", start: position, end: position };
}

class CapturingEngine implements ScienceEngine {
  readonly id = "capturing";
  readonly version = "test";
  readonly requests: ScienceRequest[] = [];
  readonly #result: ScienceResult;

  constructor(result?: ScienceResult) {
    this.#result =
      result ??
      ({
        status: "ok",
        schemaVersion: 1,
        requestId: "test",
        outputs: [
          {
            kind: "protein-properties",
            value: {
              ph: DEFAULT_PROTEIN_PH,
              whole: {
                length: 5,
                molecularWeight: 560.7501,
                monoisotopicMolecularWeight: 560.335603,
                extinctionCoefficient: { reduced: 0, oxidized: 0 },
                absorbance: { reduced: 0, oxidized: 0 },
                isoelectricPoint: 8.50008773803711,
                charge: 0.49935568654234397,
                composition: Array.from("ACDEFGHIKLMNPQRSTVWY", (residue) => ({
                  residue,
                  number: residue === "M" ? 1 : 0,
                  percent: residue === "M" ? 20 : 0,
                })),
              },
              selection: null,
            },
          },
        ],
        diagnostics: [],
      } as unknown as ScienceResult);
  }

  capabilities() {
    return [
      {
        operation: "protein-properties",
        version: "1.0",
        inputSchema: "science-sequence-v1",
        outputSchema: "science-protein-properties-v1",
        description: "test engine",
      },
    ];
  }

  run(request: ScienceRequest): Promise<ScienceResult> {
    this.requests.push(request);
    return Promise.resolve(this.#result);
  }
}

function engineFailure(): ScienceResult {
  return {
    status: "error",
    schemaVersion: 1,
    requestId: "test",
    reason: "failed",
    diagnostics: [
      {
        code: "science.protein-properties.unsupported-residue",
        path: "$.inputs[0].residues[5]",
        message: 'Residue "X" at position 6 is not one of the 20 standard amino acids',
        severity: "error",
      },
    ],
  };
}

function propertyRow(report: ProteinPropertiesReport, id: string): ProteinPropertyRow {
  const row = report.properties.find((entry) => entry.id === id);
  if (row === undefined) throw new Error(`missing property row ${id}`);
  return row;
}

describe("protein properties formatting", () => {
  it("formats each quantity once, at presentation", () => {
    expect(formatProteinLength(267)).toBe("267 aa");
    expect(formatDalton(3429.9208)).toBe("3,429.92 Da");
    expect(formatExtinction(2980)).toBe("2,980 M⁻¹ cm⁻¹");
    expect(formatAbsorbance(0.8688247262152525)).toBe("0.87");
    expect(formatIsoelectricPoint(6.903736114501953)).toBe("6.90");
    expect(formatCharge(-0.08273806845012688)).toBe("-0.08");
    expect(formatCompositionPercent((1 / 3) * 100)).toBe("33.3%");
    expect(formatCompositionPercent(40)).toBe("40.0%");
    expect(formatPh(7)).toBe("7.0");
    expect(formatPh(7.4)).toBe("7.4");
  });

  it("offers the guide's pH choices and defaults to 7.0", () => {
    expect(PROTEIN_PH_OPTIONS).toEqual([5, 6, 7, 7.4, 8, 9, 10]);
    expect(DEFAULT_PROTEIN_PH).toBe(7);
    expect(PROTEIN_PH_OPTIONS).toContain(DEFAULT_PROTEIN_PH);
  });
});

describe("protein properties selection", () => {
  it("has no selection column without a range", () => {
    expect(chooseProteinSelection([], INSULIN_B.length)).toEqual({
      selection: null,
      omittedReason: null,
    });
    expect(chooseProteinSelection([caret(4)], INSULIN_B.length)).toEqual({
      selection: null,
      omittedReason: null,
    });
    expect(describeProteinScope({ selection: null, omittedReason: null })).toBe(
      "whole protein only (no range selected)",
    );
  });

  it("sends exactly the one range, clamped to the document", () => {
    const choice = chooseProteinSelection([range(5, 25)], INSULIN_B.length);
    expect(choice.selection).toEqual({ start: 5, end: 25 });
    expect(describeProteinScope(choice)).toBe("whole protein and selection 6–25");

    const clamped = chooseProteinSelection([range(20, 999)], INSULIN_B.length);
    expect(clamped.selection).toEqual({ start: 20, end: 30 });
    const outside = chooseProteinSelection([range(40, 60)], INSULIN_B.length);
    expect(outside.selection).toBeNull();
  });

  it("does not join several ranges and states why", () => {
    const choice = chooseProteinSelection([range(0, 5), range(10, 15)], INSULIN_B.length);
    expect(choice.selection).toBeNull();
    expect(choice.omittedReason).toContain("2 ranges");
    expect(describeProteinScope(choice)).toBe("whole protein only");
  });
});

describe("protein properties request", () => {
  it("sends the pH, the selection and one protein input", async () => {
    const engine = new CapturingEngine();
    const outcome = await computeProteinProperties(engine, {
      document: document(),
      selection: [range(5, 25)],
      ph: 8,
    });

    expect(outcome.ok).toBe(true);
    const request = engine.requests[0];
    expect(request?.operation).toBe("protein-properties");
    expect(request?.capabilityVersion).toBe("1.0");
    expect(request?.parameters).toEqual({ ph: 8, selection: { start: 5, end: 25 } });
    expect(request?.inputs).toEqual([
      {
        kind: "sequence",
        molecule: "protein",
        topology: "linear",
        strandedness: "single",
        residues: INSULIN_B,
      },
    ]);
  });

  it("omits the selection parameter when there is no range", async () => {
    const engine = new CapturingEngine();
    const outcome = await computeProteinProperties(engine, {
      document: document(),
      selection: [],
      ph: DEFAULT_PROTEIN_PH,
    });

    expect(outcome.ok).toBe(true);
    expect(engine.requests[0]?.parameters).toEqual({ ph: DEFAULT_PROTEIN_PH });
    if (outcome.ok) {
      expect(outcome.selection).toBeNull();
      expect(outcome.report.properties.every((row) => row.selection === null)).toBe(true);
      expect(outcome.report.composition.every((row) => row.selectionNumber === null)).toBe(true);
    }
  });

  it("re-queries with each pH choice", async () => {
    const engine = new CapturingEngine();
    await computeProteinProperties(engine, {
      document: document(),
      selection: [],
      ph: 5,
    });
    await computeProteinProperties(engine, {
      document: document(),
      selection: [],
      ph: 12,
    });

    expect(engine.requests.map((request) => request.parameters)).toEqual([{ ph: 5 }, { ph: 12 }]);
  });

  it("refuses a pH outside the operation's closed 0 to 14 range instead of clamping it", async () => {
    const engine = proteinPropertiesScienceEngine();

    // The module documents that the pH crosses to the operation unchanged and
    // that a malformed value surfaces as the engine's own invalid-parameters.
    const boundary = await computeProteinProperties(engine, {
      document: document(),
      selection: [],
      ph: 14,
    });
    expect(boundary.ok).toBe(true);
    if (!boundary.ok) return;
    expect(boundary.ph).toBe(14);
    expect(propertyRow(boundary.report, "charge").label).toBe("Charge at pH 14.0");
    expect(propertyRow(boundary.report, "charge").label).not.toBe("Charge at pH 10.0");

    const outside = await computeProteinProperties(engine, {
      document: document(),
      selection: [],
      ph: 15,
    });
    expect(outside.ok).toBe(false);
    if (outside.ok) return;
    expect(outside.code).toBe("science.invalid-parameters");
    expect(outside.message).toContain("protein-properties");
  });

  it("refuses a non-protein document and an empty one by name", async () => {
    const engine = new CapturingEngine();
    const dna = await computeProteinProperties(engine, {
      document: document({ molecule: "dna", residues: "ATGC", topology: "circular" }),
      selection: [],
      ph: 7,
    });
    expect(dna.ok).toBe(false);
    if (!dna.ok) {
      expect(dna.code).toBe(PROTEIN_PROPERTIES_REFUSAL_CODES.unsupportedMolecule);
      expect(dna.message).toContain("DNA");
    }

    const empty = await computeProteinProperties(engine, {
      document: document({ residues: "" }),
      selection: [],
      ph: 7,
    });
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.code).toBe(PROTEIN_PROPERTIES_REFUSAL_CODES.emptyDocument);
    }
    expect(engine.requests).toEqual([]);
  });

  it("surfaces the operation's rejection code and message", async () => {
    const engine = new CapturingEngine(engineFailure());
    const outcome = await computeProteinProperties(engine, {
      document: document(),
      selection: [],
      ph: 7,
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("science.protein-properties.unsupported-residue");
      expect(outcome.message).toContain("20 standard amino acids");
    }
  });
});

describe("protein properties report from the shipped operation", () => {
  it("maps the whole and selection columns of a known peptide", async () => {
    const outcome = await computeProteinProperties(proteinPropertiesScienceEngine(), {
      document: document(),
      selection: [range(5, 25)],
      ph: 7,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.report.properties).toHaveLength(9);
    expect(propertyRow(outcome.report, "length").whole).toBe("30 aa");
    expect(propertyRow(outcome.report, "length").selection).toBe("20 aa");
    expect(propertyRow(outcome.report, "molecular-weight").whole).toBe("3,429.92 Da");
    expect(propertyRow(outcome.report, "molecular-weight").selection).toBe("2,213.58 Da");
    expect(propertyRow(outcome.report, "monoisotopic-molecular-weight").whole).toBe("3,427.68 Da");
    expect(propertyRow(outcome.report, "extinction-reduced").whole).toBe("2,980 M⁻¹ cm⁻¹");
    expect(propertyRow(outcome.report, "extinction-reduced").selection).toBe("1,490 M⁻¹ cm⁻¹");
    expect(propertyRow(outcome.report, "extinction-oxidized").whole).toBe("3,105 M⁻¹ cm⁻¹");
    expect(propertyRow(outcome.report, "extinction-oxidized").selection).toBe("1,615 M⁻¹ cm⁻¹");
    expect(propertyRow(outcome.report, "absorbance-reduced").whole).toBe("0.87");
    expect(propertyRow(outcome.report, "absorbance-oxidized").whole).toBe("0.91");
    expect(propertyRow(outcome.report, "isoelectric-point").whole).toBe("6.90");
    expect(propertyRow(outcome.report, "isoelectric-point").selection).toBe("5.40");
    expect(propertyRow(outcome.report, "charge").label).toBe("Charge at pH 7.0");
    expect(propertyRow(outcome.report, "charge").whole).toBe("-0.08");
    expect(propertyRow(outcome.report, "charge").selection).toBe("-1.17");
  });

  it("builds the 20-residue composition table for both columns", async () => {
    const outcome = await computeProteinProperties(proteinPropertiesScienceEngine(), {
      document: document(),
      selection: [range(5, 25)],
      ph: 7,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.report.composition).toHaveLength(20);
    expect(outcome.report.composition.map((row) => row.residue).join("")).toBe(
      "ACDEFGHIKLMNPQRSTVWY",
    );
    const alanine = outcome.report.composition[0];
    expect(alanine).toMatchObject({
      residue: "A",
      code: "Ala",
      name: "Alanine",
      wholeNumber: "1",
      wholePercent: "3.3%",
      selectionNumber: "1",
      selectionPercent: "5.0%",
    });
    const cysteine = outcome.report.composition.find((row) => row.residue === "C");
    expect(cysteine?.wholeNumber).toBe("2");
    expect(cysteine?.wholePercent).toBe("6.7%");
    expect(cysteine?.selectionPercent).toBe("10.0%");
    const threonine = outcome.report.composition.find((row) => row.residue === "T");
    expect(threonine?.wholeNumber).toBe("2");
    expect(threonine?.wholePercent).toBe("6.7%");
    expect(Object.keys(PROTEIN_AMINO_ACID_INFO)).toHaveLength(20);
  });

  it("re-queries the charge row at another pH", async () => {
    const outcome = await computeProteinProperties(proteinPropertiesScienceEngine(), {
      document: document(),
      selection: [range(5, 25)],
      ph: 5,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.ph).toBe(5);
    expect(propertyRow(outcome.report, "charge").label).toBe("Charge at pH 5.0");
    expect(propertyRow(outcome.report, "charge").whole).toBe("2.28");
    expect(propertyRow(outcome.report, "charge").selection).toBe("0.38");
  });

  it("shows only the whole column and a reason when several ranges are selected", async () => {
    const engine = new CapturingEngine();
    const outcome = await computeProteinProperties(engine, {
      document: document(),
      selection: [range(0, 5), range(10, 15)],
      ph: 7,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.selection).toBeNull();
    expect(outcome.omittedReason).toContain("2 ranges");
    expect(engine.requests[0]?.parameters).toEqual({ ph: 7 });
  });

  it("pairs a crafted output without recomputing anything", () => {
    const output: ProteinPropertiesOutput = {
      ph: 7.4,
      whole: {
        length: 1,
        molecularWeight: 89.0932,
        monoisotopicMolecularWeight: 89.047678,
        extinctionCoefficient: { reduced: 0, oxidized: 0 },
        absorbance: { reduced: 0, oxidized: 0 },
        isoelectricPoint: 6.0032,
        charge: 0.0625,
        composition: Array.from("ACDEFGHIKLMNPQRSTVWY", (residue) => ({
          residue,
          number: residue === "A" ? 1 : 0,
          percent: residue === "A" ? 100 : 0,
        })),
      },
      selection: null,
    };

    const report = buildProteinPropertiesReport(output);
    expect(propertyRow(report, "charge").label).toBe("Charge at pH 7.4");
    expect(propertyRow(report, "charge").whole).toBe("0.06");
    expect(report.composition[0]?.wholePercent).toBe("100.0%");
    expect(report.composition[1]?.wholePercent).toBe("0.0%");
  });
});
