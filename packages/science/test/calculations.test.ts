/**
 * DNA Calculations: molecular-weight model, parameter resolution and rejections.
 *
 * The weight model is a value-only port of the legacy calculation service,
 * which delegates the mass to Biopython. These tests pin the published
 * atomic-weight derivation, the end-group rules for linear/circular and
 * single/double-stranded molecules, the RNA strandedness rule, the A260
 * constants, the zero-weight path for an ambiguity code and the named
 * rejections. The legacy-derived golden corpus
 * (`tests/science/fixtures/golden/dna-calculations.json`) is the parity
 * evidence; these tests keep the rules readable without the Python oracle.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  A260_UG_PER_ML_DOUBLE_STRANDED_DNA,
  A260_UG_PER_ML_RNA,
  A260_UG_PER_ML_SINGLE_STRANDED_DNA,
  createSlapGeneScienceEngine,
  DNA_RESIDUE_MASSES,
  dnaMolecularWeight,
  RNA_RESIDUE_MASSES,
  runDnaCalculations,
  WATER_MASS,
  type DnaCalculationsOutput,
  type DnaCalculationsParameters,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

/** IUPAC 2001 standard atomic weights, the publication the residue table cites. */
const ATOMIC_WEIGHTS: Readonly<Record<string, number>> = {
  C: 12.0107,
  H: 1.00794,
  N: 14.0067,
  O: 15.9994,
  P: 30.973761,
};

const RESIDUE_COMPOSITIONS: Readonly<
  Record<"dna" | "rna", Readonly<Record<string, Readonly<Record<string, number>>>>>
> = {
  dna: {
    A: { C: 10, H: 14, N: 5, O: 6, P: 1 },
    C: { C: 9, H: 14, N: 3, O: 7, P: 1 },
    G: { C: 10, H: 14, N: 5, O: 7, P: 1 },
    T: { C: 10, H: 15, N: 2, O: 8, P: 1 },
  },
  rna: {
    A: { C: 10, H: 14, N: 5, O: 7, P: 1 },
    C: { C: 9, H: 14, N: 3, O: 8, P: 1 },
    G: { C: 10, H: 14, N: 5, O: 8, P: 1 },
    U: { C: 9, H: 13, N: 2, O: 9, P: 1 },
  },
};

function dna(residues: string, topology: "linear" | "circular" = "linear"): ScienceSequenceInput {
  return { kind: "sequence", molecule: "dna", topology, strandedness: "double", residues };
}

function rna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "rna",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

function protein(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "protein",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

function request(
  parameters: DnaCalculationsParameters,
  inputs: readonly ScienceSequenceInput[],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "dna-calculations-test",
    operation: "dna-calculations",
    capabilityVersion: "1.0",
    parameters: parameters,
    inputs,
  };
}

async function errorCodes(result: ScienceResult): Promise<readonly string[]> {
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  return result.diagnostics.map((entry) => entry.code);
}

async function rejectionCodes(result: ScienceResult): Promise<readonly string[]> {
  const codes = await errorCodes(result);
  if (result.status === "error") {
    expect(result.reason).toBe("failed");
  }
  return codes;
}

async function output(
  parameters: DnaCalculationsParameters,
  inputs: readonly ScienceSequenceInput[],
): Promise<DnaCalculationsOutput> {
  const result = await ENGINE.run(request(parameters, inputs));
  expect(result.status).toBe("ok");
  if (result.status !== "ok") {
    throw new Error("expected a successful result");
  }
  return result.outputs[0]?.value as DnaCalculationsOutput;
}

/** Average monophosphate mass from a published composition and the atomic weights. */
function derivedMass(composition: Readonly<Record<string, number>>): number {
  let mass = 0;
  for (const [element, count] of Object.entries(composition)) {
    mass += (ATOMIC_WEIGHTS[element] ?? 0) * count;
  }
  return mass;
}

describe("dna calculations residue masses", () => {
  it("are the published nucleotide-5'-monophosphate masses at four decimals", () => {
    const tables = { dna: DNA_RESIDUE_MASSES, rna: RNA_RESIDUE_MASSES } as const;
    for (const molecule of ["dna", "rna"] as const) {
      const compositions = RESIDUE_COMPOSITIONS[molecule];
      for (const [residue, mass] of Object.entries(tables[molecule])) {
        const composition = compositions[residue];
        if (composition === undefined) {
          throw new RangeError(`no ${molecule} composition for ${residue}`);
        }
        expect(
          Math.abs(mass - derivedMass(composition)),
          `${molecule} ${residue}`,
        ).toBeLessThanOrEqual(5e-5);
      }
    }
  });

  it("uses water from the same atomic weights", () => {
    const water = 2 * (ATOMIC_WEIGHTS["H"] ?? 0) + (ATOMIC_WEIGHTS["O"] ?? 0);
    expect(Math.abs(WATER_MASS - water)).toBeLessThanOrEqual(5e-5);
  });
});

describe("dna molecular-weight model", () => {
  it("computes a single-stranded linear chain with a 5' phosphate and free 3' OH", () => {
    // AGC = A + G + C - 2 water.
    const expected = 331.2218 + 347.2212 + 307.1971 - 2 * WATER_MASS;
    expect(dnaMolecularWeight("AGC", { rna: false, doubleStranded: false, circular: false })).toBe(
      expected,
    );
  });

  it("adds the complementary strand for a double-stranded linear molecule", () => {
    const top = dnaMolecularWeight("AGC", { rna: false, doubleStranded: false, circular: false });
    const complement = dnaMolecularWeight("TCG", {
      rna: false,
      doubleStranded: false,
      circular: false,
    });
    expect(dnaMolecularWeight("AGC", { rna: false, doubleStranded: true, circular: false })).toBe(
      top + complement,
    );
  });

  it("subtracts one closure water per strand for a circular molecule", () => {
    expect(dnaMolecularWeight("AGC", { rna: false, doubleStranded: false, circular: true })).toBe(
      dnaMolecularWeight("AGC", { rna: false, doubleStranded: false, circular: false }) -
        WATER_MASS,
    );
    expect(dnaMolecularWeight("AGC", { rna: false, doubleStranded: true, circular: true })).toBe(
      dnaMolecularWeight("AGC", { rna: false, doubleStranded: true, circular: false }) -
        2 * WATER_MASS,
    );
  });

  it("uses the RNA residue table and U pairs with A", () => {
    const expected = 347.2212 + 363.2206 + 323.1965 - 2 * WATER_MASS;
    expect(dnaMolecularWeight("AGC", { rna: true, doubleStranded: false, circular: false })).toBe(
      expected,
    );
    expect(dnaMolecularWeight("AGC", { rna: true, doubleStranded: false, circular: true })).toBe(
      expected - WATER_MASS,
    );
  });

  it("returns the legacy zero for an ambiguity code", () => {
    expect(dnaMolecularWeight("ACGTN", { rna: false, doubleStranded: true, circular: false })).toBe(
      0,
    );
    expect(dnaMolecularWeight("ACGUN", { rna: true, doubleStranded: false, circular: false })).toBe(
      0,
    );
  });
});

describe("dna calculations handler", () => {
  it("defaults to double-stranded linear DNA and publishes the A260 constant", async () => {
    const value = await output({}, [dna("AGCT")]);

    expect(value.length).toBe(4);
    expect(value.baseCounts).toEqual({ A: 1, C: 1, G: 1, T: 1, other: 0 });
    expect(value.gcFraction).toBe(0.5);
    expect(value.ugPerMlPerA260).toBe(A260_UG_PER_ML_DOUBLE_STRANDED_DNA);
    expect(value.pmolPerUg).toBe(1_000_000 / value.molecularWeight);
    expect(value.ugPerPmol).toBe(value.molecularWeight / 1_000_000);
  });

  it("takes circular from the input topology unless the parameter overrides it", async () => {
    const linear = await output({}, [dna("AGCT")]);
    const fromTopology = await output({}, [dna("AGCT", "circular")]);
    const overriddenOn = await output({ circular: true }, [dna("AGCT")]);
    const overriddenOff = await output({ circular: false }, [dna("AGCT", "circular")]);

    expect(fromTopology.molecularWeight).toBe(linear.molecularWeight - 2 * WATER_MASS);
    expect(overriddenOn.molecularWeight).toBe(fromTopology.molecularWeight);
    expect(overriddenOff.molecularWeight).toBe(linear.molecularWeight);
  });

  it("honours doubleStranded false for DNA and publishes the 33 ug/ml constant", async () => {
    const value = await output({ doubleStranded: false }, [dna("AGCT")]);

    expect(value.ugPerMlPerA260).toBe(A260_UG_PER_ML_SINGLE_STRANDED_DNA);
    expect(value.molecularWeight).toBe(
      dnaMolecularWeight("AGCT", { rna: false, doubleStranded: false, circular: false }),
    );
  });

  it("ignores doubleStranded for RNA and publishes U counts and the 40 ug/ml constant", async () => {
    const value = await output({ doubleStranded: true }, [rna("ACGU")]);

    expect(value.baseCounts).toEqual({ A: 1, C: 1, G: 1, U: 1, other: 0 });
    expect(value.ugPerMlPerA260).toBe(A260_UG_PER_ML_RNA);
    expect(value.molecularWeight).toBe(
      dnaMolecularWeight("ACGU", { rna: true, doubleStranded: false, circular: false }),
    );
  });

  it("keeps counts, GC and A260 defined on the zero-weight path", async () => {
    const value = await output({}, [dna("ACGTNN")]);

    expect(value.length).toBe(6);
    expect(value.baseCounts).toEqual({ A: 1, C: 1, G: 1, T: 1, other: 2 });
    expect(value.gcFraction).toBe(1 / 3);
    expect(value.molecularWeight).toBe(0);
    expect(value.pmolPerUg).toBe(0);
    expect(value.ugPerPmol).toBe(0);
    expect(value.ugPerMlPerA260).toBe(A260_UG_PER_ML_DOUBLE_STRANDED_DNA);
  });

  it("uppercases residues for a direct call, like the legacy service", () => {
    const value = runDnaCalculations({}, [dna("agct")]);

    expect(value.length).toBe(4);
    expect(value.baseCounts).toEqual({ A: 1, C: 1, G: 1, T: 1, other: 0 });
  });

  it("rejects protein and empty input by name", async () => {
    expect(await rejectionCodes(await ENGINE.run(request({}, [protein("MKVLA")])))).toEqual([
      "science.dna-calculations.unsupported-molecule",
    ]);
    expect(await rejectionCodes(await ENGINE.run(request({}, [dna("")])))).toEqual([
      "science.dna-calculations.empty-sequence",
    ]);
    expect(await rejectionCodes(await ENGINE.run(request({}, [rna("")])))).toEqual([
      "science.dna-calculations.empty-sequence",
    ]);
  });

  it("rejects a wrong input count and unknown parameters", async () => {
    expect(await rejectionCodes(await ENGINE.run(request({}, [dna("AGCT"), dna("AGCT")])))).toEqual(
      ["science.dna-calculations.input-count"],
    );
    const invalid = await ENGINE.run(
      request({ doubleStranded: "yes" } as unknown as DnaCalculationsParameters, [dna("AGCT")]),
    );
    expect(await errorCodes(invalid)).toEqual(["science.invalid-parameters"]);
    if (invalid.status === "error") {
      expect(invalid.reason).toBe("invalid-request");
    }
  });
});
