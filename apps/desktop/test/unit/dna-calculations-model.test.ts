/**
 * DNA calculations: scope selection, parameter mapping, formatting, the
 * zero-weight display and the refusal codes.
 *
 * The model does not calculate anything, so these tests never restate a mass
 * formula: a capturing engine proves what crosses to `dna-calculations`, a fixed
 * validated output proves the formatting, and the shipped engine pins one
 * published value. The corpus and the E2E carry the parity evidence.
 */
import type {
  MoleculeDocument,
  ScienceEngine,
  ScienceRequest,
  ScienceResult,
  Span,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { DnaCalculationsOutput } from "@slapgene/science";

import {
  CALCULATIONS_REFUSAL_CODES,
  type CalculationRowId,
  UNDEFINED_MASS_REASON,
  buildCalculationsReport,
  calculationParameters,
  chooseCalculationWindow,
  computeDnaCalculations,
  defaultDoubleStranded,
  describeCalculationWindow,
  dnaCalculationsScienceEngine,
  formatBaseCount,
  formatGcPercent,
  formatLength,
  formatMicrogramsPerMl,
  formatMicrogramsPerPmol,
  formatMolecularWeight,
  formatPmolPerMicrogram,
  lengthUnit,
  strandednessToggleEnabled,
} from "../../src/renderer/src/dna-calculations-model";
import { assertDefined } from "./helpers/assertions";

function document(overrides: Partial<MoleculeDocument> = {}): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc",
    revision: 0,
    name: "test molecule",
    molecule: "dna",
    topology: "circular",
    strandedness: "double",
    residues: "ATGCGCATGCTA",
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

/** The shipped operation's output for the whole pUC19 fixture (2,686 bp, circular). */
const PUC19_DOUBLE_STRANDED: DnaCalculationsOutput = {
  length: 2686,
  baseCounts: { A: 667, C: 675, G: 685, T: 659, other: 0 },
  gcFraction: 0.5063291139240507,
  molecularWeight: 1659679.2741999999,
  pmolPerUg: 0.6025260515963369,
  ugPerPmol: 1.6596792742,
  ugPerMlPerA260: 50,
};

const PUC19_SINGLE_STRANDED: DnaCalculationsOutput = {
  ...PUC19_DOUBLE_STRANDED,
  molecularWeight: 830075.8108,
  pmolPerUg: 1.2047092409984006,
  ugPerPmol: 0.8300758107999999,
  ugPerMlPerA260: 33,
};

/** The shipped zero-weight path: `ACGTNNACGT` (10 bases, two ambiguity codes). */
const AMBIGUOUS: DnaCalculationsOutput = {
  length: 10,
  baseCounts: { A: 2, C: 2, G: 2, T: 2, other: 2 },
  gcFraction: 0.4,
  molecularWeight: 0,
  pmolPerUg: 0,
  ugPerPmol: 0,
  ugPerMlPerA260: 50,
};

const RNA: DnaCalculationsOutput = {
  length: 10,
  baseCounts: { A: 3, C: 3, G: 2, U: 2, other: 0 },
  gcFraction: 0.5,
  molecularWeight: 3223.9192000000003,
  pmolPerUg: 310.1814710492744,
  ugPerPmol: 0.0032239192,
  ugPerMlPerA260: 40,
};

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
        outputs: [{ kind: "dna-calculations", value: PUC19_DOUBLE_STRANDED }],
        diagnostics: [],
      } as unknown as ScienceResult);
  }

  capabilities() {
    return [
      {
        operation: "dna-calculations",
        version: "1.0",
        inputSchema: "science-sequence-v1",
        outputSchema: "science-dna-calculations-v1",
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
    reason: "invalid-request",
    diagnostics: [
      {
        code: "science.invalid-parameters",
        path: "$.parameters",
        message: "doubleStranded must be a boolean",
        severity: "error",
      },
    ],
  };
}

describe("calculation scope", () => {
  it("sends the whole molecule with its document coordinates", () => {
    const choice = chooseCalculationWindow(document(), [], "molecule");
    expect(choice.ok).toBe(true);
    if (!choice.ok) return;
    expect(choice.window.residues).toBe("ATGCGCATGCTA");
    expect(choice.window.source).toBe("molecule");
    expect(choice.window.documentStart).toBe(0);
    expect(choice.window.documentEnd).toBe(12);
    expect(choice.window.selectionRanges).toBe(0);
    expect(describeCalculationWindow(choice.window)).toBe("whole molecule");
  });

  it("sends exactly the one range selection, with its offset", () => {
    const choice = chooseCalculationWindow(document(), [range(2, 6)], "selection");
    expect(choice.ok).toBe(true);
    if (!choice.ok) return;
    expect(choice.window.residues).toBe("GCGC");
    expect(choice.window.source).toBe("selection");
    expect(choice.window.documentStart).toBe(2);
    expect(choice.window.documentEnd).toBe(6);
    expect(choice.window.selectionRanges).toBe(1);
    expect(describeCalculationWindow(choice.window)).toBe("selection 3–6");
  });

  it("refuses a caret-only or empty selection instead of quietly using the molecule", () => {
    for (const selection of [[], [caret(4)]]) {
      const choice = chooseCalculationWindow(document(), selection, "selection");
      expect(choice.ok).toBe(false);
      if (choice.ok) return;
      expect(choice.code).toBe(CALCULATIONS_REFUSAL_CODES.noSelection);
      expect(choice.message).toContain("one range selected");
    }
  });

  it("refuses several ranges by name rather than joining disjoint regions", () => {
    const choice = chooseCalculationWindow(document(), [range(0, 3), range(5, 9)], "selection");
    expect(choice.ok).toBe(false);
    if (choice.ok) return;
    expect(choice.code).toBe(CALCULATIONS_REFUSAL_CODES.multiRange);
    expect(choice.message).toContain("2 ranges");
  });

  it("clamps a range to the molecule instead of slicing past its end", () => {
    const choice = chooseCalculationWindow(document(), [range(8, 40)], "selection");
    expect(choice.ok).toBe(true);
    if (!choice.ok) return;
    expect(choice.window.residues).toBe("GCTA");
    expect(choice.window.documentEnd).toBe(12);
  });
});

describe("parameter mapping", () => {
  it("takes circularity from the document only for the whole molecule", () => {
    expect(calculationParameters(document(), "molecule", true)).toEqual({
      doubleStranded: true,
      circular: true,
    });
    expect(calculationParameters(document(), "selection", true)).toEqual({
      doubleStranded: true,
      circular: false,
    });
    expect(calculationParameters(document({ topology: "linear" }), "molecule", true)).toEqual({
      doubleStranded: true,
      circular: false,
    });
  });

  it("forces RNA single-stranded whatever the toggle says", () => {
    const rna = document({ molecule: "rna", strandedness: "single", topology: "linear" });
    expect(calculationParameters(rna, "molecule", true)).toEqual({
      doubleStranded: false,
      circular: false,
    });
  });

  it("defaults the toggle from the document's strandedness", () => {
    expect(defaultDoubleStranded(document({ strandedness: "double" }))).toBe(true);
    expect(defaultDoubleStranded(document({ strandedness: "single" }))).toBe(false);
    expect(defaultDoubleStranded(document({ molecule: "rna", strandedness: "single" }))).toBe(
      false,
    );
  });

  it("enables the toggle for DNA only", () => {
    expect(strandednessToggleEnabled(document())).toBe(true);
    expect(strandednessToggleEnabled(document({ molecule: "rna" }))).toBe(false);
    expect(strandednessToggleEnabled(document({ molecule: "protein" }))).toBe(false);
  });
});

describe("formatting", () => {
  it("shows length in base pairs for a duplex and nucleotides for one strand", () => {
    expect(formatLength(2686, "dna", true)).toBe("2,686 bp");
    expect(formatLength(2686, "dna", false)).toBe("2,686 nt");
    expect(formatLength(10, "rna", false)).toBe("10 nt");
    expect(lengthUnit("dna", true)).toBe("bp");
    expect(lengthUnit("dna", false)).toBe("nt");
  });

  it("keeps GC at two decimals and counts unrounded", () => {
    expect(formatGcPercent(1 / 3)).toBe("33.33%");
    expect(formatGcPercent(0.5063291139240507)).toBe("50.63%");
    expect(formatBaseCount(1234)).toBe("1,234");
  });

  it("does not round away a real molecular-weight or conversion difference", () => {
    expect(formatMolecularWeight(1659679.2741999999)).toBe("1,659,679.27 Da");
    expect(formatMolecularWeight(1659715.3048)).toBe("1,659,715.30 Da");
    expect(formatMolecularWeight(1659679.2741999999)).not.toBe(
      formatMolecularWeight(PUC19_SINGLE_STRANDED.molecularWeight),
    );
    expect(formatPmolPerMicrogram(0.6025260515963369)).toBe("0.602526");
    expect(formatPmolPerMicrogram(0.6025260515963369)).not.toBe(
      formatPmolPerMicrogram(1.2047092409984006),
    );
    expect(formatMicrogramsPerPmol(0.0618352806)).toBe("0.0618353");
    expect(formatMicrogramsPerMl(50)).toBe("50 µg/ml");
    expect(formatMicrogramsPerMl(33)).toBe("33 µg/ml");
  });
});

describe("report", () => {
  it("formats every published quantity for a double-stranded molecule", () => {
    const report = buildCalculationsReport(PUC19_DOUBLE_STRANDED, "dna", true);
    const byId = new Map(report.rows.map((row) => [row.id, row]));
    const published: readonly (readonly [CalculationRowId, string])[] = [
      ["length", "2,686 bp"],
      ["a", "667"],
      ["c", "675"],
      ["g", "685"],
      ["t", "659"],
      ["other", "0"],
      ["gc", "50.63%"],
      ["molecular-weight", "1,659,679.27 Da"],
      ["pmol-per-ug", "0.602526"],
      ["ug-per-pmol", "1.65968"],
      ["a260", "50 µg/ml"],
    ];
    for (const [id, value] of published) {
      expect(assertDefined(byId.get(id), `row ${id}`).value).toBe(value);
    }
    expect(assertDefined(byId.get("molecular-weight"), "molecular-weight row").raw).toBe(
      1659679.2741999999,
    );
    expect(report.molecularWeightAvailable).toBe(true);
    expect(report.unavailableReason).toBeNull();
  });

  it("keeps the operation's numbers and only changes the displayed unit for one strand", () => {
    const report = buildCalculationsReport(PUC19_SINGLE_STRANDED, "dna", false);
    const byId = new Map(report.rows.map((row) => [row.id, row]));
    expect(byId.get("length")?.value).toBe("2,686 nt");
    expect(byId.get("molecular-weight")?.value).toBe("830,075.81 Da");
    expect(byId.get("pmol-per-ug")?.value).toBe("1.20471");
    expect(byId.get("a260")?.value).toBe("33 µg/ml");
  });

  it("shows U and never T for RNA", () => {
    const report = buildCalculationsReport(RNA, "rna", false);
    const ids = report.rows.map((row) => row.id);
    expect(ids).toContain("u");
    expect(ids).not.toContain("t");
    const byId = new Map(report.rows.map((row) => [row.id, row]));
    expect(byId.get("u")?.label).toBe("U");
    expect(byId.get("u")?.value).toBe("2");
    expect(byId.get("length")?.value).toBe("10 nt");
    expect(byId.get("a260")?.value).toBe("40 µg/ml");
  });

  it("displays the legacy zero weight as Unavailable with its reason", () => {
    const report = buildCalculationsReport(AMBIGUOUS, "dna", true);
    const byId = new Map(report.rows.map((row) => [row.id, row]));
    for (const id of ["molecular-weight", "pmol-per-ug", "ug-per-pmol"] as const) {
      expect(byId.get(id)?.value).toBe("Unavailable");
      expect(byId.get(id)?.raw).toBeNull();
      expect(byId.get(id)?.unavailableReason).toBe(UNDEFINED_MASS_REASON);
    }
    expect(byId.get("molecular-weight")?.value).not.toBe("0 Da");
    expect(report.molecularWeightAvailable).toBe(false);
    expect(report.unavailableReason).toContain("ambiguity");
    // The defined quantities stay defined.
    expect(byId.get("length")?.value).toBe("10 bp");
    expect(byId.get("other")?.value).toBe("2");
    expect(byId.get("gc")?.value).toBe("40.00%");
    expect(byId.get("a260")?.value).toBe("50 µg/ml");
  });
});

describe("computeDnaCalculations", () => {
  it("sends the whole circular molecule with explicit parameters", async () => {
    const engine = new CapturingEngine();
    const outcome = await computeDnaCalculations(engine, {
      document: document(),
      selection: [],
      scope: "molecule",
      doubleStranded: true,
    });
    expect(outcome.ok).toBe(true);
    const request = engine.requests[0];
    expect(request?.operation).toBe("dna-calculations");
    expect(request?.capabilityVersion).toBe("1.0");
    expect(request?.parameters).toEqual({ doubleStranded: true, circular: true });
    expect(request?.inputs[0]).toEqual({
      kind: "sequence",
      molecule: "dna",
      topology: "circular",
      strandedness: "double",
      residues: "ATGCGCATGCTA",
    });
  });

  it("sends a selection as a linear sub-range with the toggle off", async () => {
    const engine = new CapturingEngine();
    const outcome = await computeDnaCalculations(engine, {
      document: document(),
      selection: [range(2, 6)],
      scope: "selection",
      doubleStranded: false,
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.window.residues).toBe("GCGC");
    expect(engine.requests[0]?.parameters).toEqual({
      doubleStranded: false,
      circular: false,
    });
    expect(engine.requests[0]?.inputs[0]).toEqual({
      kind: "sequence",
      molecule: "dna",
      topology: "linear",
      strandedness: "single",
      residues: "GCGC",
    });
  });

  it("passes RNA as one strand even when the request still carries a true toggle", async () => {
    const engine = new CapturingEngine();
    await computeDnaCalculations(engine, {
      document: document({ molecule: "rna", strandedness: "single", topology: "linear" }),
      selection: [],
      scope: "molecule",
      doubleStranded: true,
    });
    expect(engine.requests[0]?.parameters).toEqual({
      doubleStranded: false,
      circular: false,
    });
    expect(engine.requests[0]?.inputs[0]?.strandedness).toBe("single");
  });

  it("refuses a protein document by name without calling the engine", async () => {
    const engine = new CapturingEngine();
    const outcome = await computeDnaCalculations(engine, {
      document: document({ molecule: "protein", strandedness: "single", topology: "linear" }),
      selection: [],
      scope: "molecule",
      doubleStranded: true,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe(CALCULATIONS_REFUSAL_CODES.unsupportedMolecule);
    expect(outcome.message).toContain("PROTEIN");
    expect(engine.requests).toHaveLength(0);
  });

  it("refuses an empty document without calling the engine", async () => {
    const engine = new CapturingEngine();
    const outcome = await computeDnaCalculations(engine, {
      document: document({ residues: "" }),
      selection: [],
      scope: "molecule",
      doubleStranded: true,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe(CALCULATIONS_REFUSAL_CODES.emptyDocument);
    expect(engine.requests).toHaveLength(0);
  });

  it("refuses the selection scope with nothing selected, before the engine", async () => {
    const engine = new CapturingEngine();
    const outcome = await computeDnaCalculations(engine, {
      document: document(),
      selection: [],
      scope: "selection",
      doubleStranded: true,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe(CALCULATIONS_REFUSAL_CODES.noSelection);
    expect(engine.requests).toHaveLength(0);
  });

  it("refuses a multi-range selection before the engine", async () => {
    const engine = new CapturingEngine();
    const outcome = await computeDnaCalculations(engine, {
      document: document(),
      selection: [range(0, 2), range(4, 6)],
      scope: "selection",
      doubleStranded: true,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe(CALCULATIONS_REFUSAL_CODES.multiRange);
    expect(engine.requests).toHaveLength(0);
  });

  it("surfaces the engine's own named diagnostic instead of a local code", async () => {
    const engine = new CapturingEngine(engineFailure());
    const outcome = await computeDnaCalculations(engine, {
      document: document(),
      selection: [],
      scope: "molecule",
      doubleStranded: true,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.invalid-parameters");
    expect(outcome.message).toContain("boolean");
  });

  it("reports a missing output as a named failure", async () => {
    const engine = new CapturingEngine({
      status: "ok",
      schemaVersion: 1,
      requestId: "test",
      outputs: [],
      diagnostics: [],
    } as unknown as ScienceResult);
    const outcome = await computeDnaCalculations(engine, {
      document: document(),
      selection: [],
      scope: "molecule",
      doubleStranded: true,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.invalid-output");
  });

  it("pins one published value through the shipped engine", async () => {
    const outcome = await computeDnaCalculations(dnaCalculationsScienceEngine(), {
      document: document({
        residues: "GGGAAACCC",
        topology: "linear",
        strandedness: "double",
      }),
      selection: [],
      scope: "molecule",
      doubleStranded: false,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const byId = new Map(outcome.report.rows.map((row) => [row.id, row]));
    expect(outcome.output.molecularWeight).toBe(2812.7978999999996);
    expect(byId.get("molecular-weight")?.value).toBe("2,812.80 Da");
    expect(byId.get("a260")?.value).toBe("33 µg/ml");
    expect(byId.get("gc")?.value).toBe("66.67%");
  });
});
