/**
 * Protein Properties: the mass model, extinction and A280, pI and charge, the
 * composition table, the parameter/output contract and the named refusals.
 *
 * The expected numbers were derived offline with Biopython 1.87
 * (`IUPACData.protein_weights`, `IUPACData.monoisotopic_protein_weights`,
 * `ProtParam.molar_extinction_coefficient`, `IsoelectricPoint`) using the exact
 * conventions `proteins.ts` states: Biopython's `(n - 1) * water` summation, a
 * 0..14 bisection stopped at a 1e-4 bracket, and percentage as
 * `count / length * 100`. The tests pin them so a table edit, a swapped
 * monoisotopic table, a pKa change or a rounding leak fails loudly.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  PROTEIN_AVERAGE_AMINO_ACID_MASSES,
  PROTEIN_ISOELECTRIC_POINT_RANGE,
  PROTEIN_MONOISOTOPIC_AMINO_ACID_MASSES,
  PROTEIN_PKA_NEGATIVE,
  PROTEIN_PKA_POSITIVE,
  PROTEIN_PROPERTIES_DEFAULT_PH,
  PROTEIN_STANDARD_RESIDUES,
  proteinChargeAtPh,
  proteinExtinctionCoefficient,
  proteinIsoelectricPoint,
  proteinMolecularWeight,
  proteinPropertiesSpec,
  runProteinProperties,
  WATER_MONOISOTOPIC_MASS,
  type ProteinPropertiesOutput,
  type ProteinPropertiesParameters,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

/** Human insulin chain B, 30 aa with two cysteines and two tyrosines. */
const INSULIN_B = "FVNQHLCGSHLVEALYLVCGERGFFYTPKT";
/** Human ubiquitin, 76 aa with no cysteine and one tyrosine. */
const UBIQUITIN = "MQIFVKTLTGKTITLEVEPSDTIENVKAKIQDKEGIPPDQQRLIFAGKQLEDGRTLSDYNIQKESTLHLVLRLRGG";
/** All 20 standard residues once, in canonical order. */
const ALL_TWENTY = "ACDEFGHIKLMNPQRSTVWY";

function protein(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "protein",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function request(
  parameters: ProteinPropertiesParameters,
  inputs: readonly ScienceSequenceInput[],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "protein-properties-test",
    operation: "protein-properties",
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
  parameters: ProteinPropertiesParameters,
  inputs: readonly ScienceSequenceInput[],
): Promise<ProteinPropertiesOutput> {
  const result = await ENGINE.run(request(parameters, inputs));
  expect(result.status).toBe("ok");
  if (result.status !== "ok") {
    throw new Error("expected a successful result");
  }
  return result.outputs[0]?.value as ProteinPropertiesOutput;
}

describe("protein mass tables", () => {
  it("pins Biopython's average amino-acid table", () => {
    expect(PROTEIN_AVERAGE_AMINO_ACID_MASSES).toEqual({
      A: 89.0932,
      C: 121.1582,
      D: 133.1027,
      E: 147.1293,
      F: 165.1891,
      G: 75.0666,
      H: 155.1546,
      I: 131.1729,
      K: 146.1876,
      L: 131.1729,
      M: 149.2113,
      N: 132.1179,
      P: 115.1305,
      Q: 146.1445,
      R: 174.201,
      S: 105.0926,
      T: 119.1192,
      V: 117.1463,
      W: 204.2252,
      Y: 181.1885,
    });
  });

  it("pins Biopython's monoisotopic amino-acid table", () => {
    expect(PROTEIN_MONOISOTOPIC_AMINO_ACID_MASSES).toEqual({
      A: 89.047678,
      C: 121.019749,
      D: 133.037508,
      E: 147.053158,
      F: 165.078979,
      G: 75.032028,
      H: 155.069477,
      I: 131.094629,
      K: 146.105528,
      L: 131.094629,
      M: 149.051049,
      N: 132.053492,
      P: 115.063329,
      Q: 146.069142,
      R: 174.111676,
      S: 105.042593,
      T: 119.058243,
      V: 117.078979,
      W: 204.089878,
      Y: 181.073893,
    });
    expect(WATER_MONOISOTOPIC_MASS).toBe(18.010565);
  });

  it("pins the 20-residue composition order and the pKa sets", () => {
    expect(PROTEIN_STANDARD_RESIDUES).toBe("ACDEFGHIKLMNPQRSTVWY");
    expect(PROTEIN_PKA_POSITIVE).toEqual({ Nterm: 7.5, K: 10.0, R: 12.0, H: 5.98 });
    expect(PROTEIN_PKA_NEGATIVE).toEqual({ Cterm: 3.55, D: 4.05, E: 4.45, C: 9.0, Y: 10.0 });
    expect(PROTEIN_ISOELECTRIC_POINT_RANGE).toEqual([0, 14]);
  });
});

describe("protein molecular weight", () => {
  it("sums the average table minus one water per condensation bond", () => {
    expect(proteinMolecularWeight("MKVLA", false)).toBe(560.7501);
    expect(proteinMolecularWeight(INSULIN_B, false)).toBe(3429.9208);
    expect(proteinMolecularWeight(ALL_TWENTY, false)).toBe(2395.7134);
    expect(proteinMolecularWeight("M", false)).toBe(149.2113);
  });

  it("uses the monoisotopic table and monoisotopic water", () => {
    expect(proteinMolecularWeight("MKVLA", true)).toBe(560.335603);
    expect(proteinMolecularWeight(INSULIN_B, true)).toBe(3427.6845670000002);
    expect(proteinMolecularWeight(ALL_TWENTY, true)).toBe(2394.124902);
  });

  it("returns 0 Da for an empty sequence instead of a water molecule", () => {
    expect(proteinMolecularWeight("", false)).toBe(0);
    expect(proteinMolecularWeight("", true)).toBe(0);
  });
});

describe("protein extinction coefficient and A280", () => {
  it("counts W and Y only when every cysteine is reduced", () => {
    // 2 W? No: insulin B has 0 W and 2 Y -> 2980 M-1 cm-1 reduced.
    expect(proteinExtinctionCoefficient({ W: 0, Y: 2, C: 2 })).toEqual({
      reduced: 2980,
      oxidized: 3105,
    });
  });

  it("adds 125 per cystine pair and leaves an odd cysteine unpaired", () => {
    expect(proteinExtinctionCoefficient({ W: 0, Y: 0, C: 1 }).oxidized).toBe(0);
    expect(proteinExtinctionCoefficient({ W: 0, Y: 0, C: 2 }).oxidized).toBe(125);
    expect(proteinExtinctionCoefficient({ W: 0, Y: 0, C: 3 }).oxidized).toBe(125);
    expect(proteinExtinctionCoefficient({ W: 0, Y: 0, C: 4 }).oxidized).toBe(250);
    expect(proteinExtinctionCoefficient({ W: 1, Y: 2, C: 0 }).reduced).toBe(8480);
  });
});

describe("protein isoelectric point and charge", () => {
  it("bisects the Bjellqvist charge function on 0..14", () => {
    expect(proteinIsoelectricPoint(INSULIN_B)).toBe(6.903736114501953);
    expect(proteinIsoelectricPoint(UBIQUITIN)).toBe(6.561618804931641);
    expect(proteinIsoelectricPoint("AACDE")).toBe(4.085193634033203);
    expect(proteinIsoelectricPoint("MKVLA")).toBe(8.50008773803711);
  });

  it("returns a pH where the net charge is zero within the bracket", () => {
    for (const residues of [INSULIN_B, UBIQUITIN, ALL_TWENTY]) {
      const pI = proteinIsoelectricPoint(residues);
      expect(Math.abs(proteinChargeAtPh(residues, pI))).toBeLessThan(1e-3);
    }
  });

  it("applies the N-terminal pKa override of the first residue", () => {
    // A and G differ only in the terminal pKa (7.59 versus the 7.5 default).
    expect(proteinIsoelectricPoint("AK")).toBe(8.795047760009766);
    expect(proteinIsoelectricPoint("GK")).toBe(8.75002670288086);
    expect(proteinIsoelectricPoint("AK")).not.toBe(proteinIsoelectricPoint("GK"));
  });

  it("matches Biopython's charge at several pH values", () => {
    expect(proteinChargeAtPh(INSULIN_B, 7.0)).toBe(-0.08273806845012688);
    expect(proteinChargeAtPh(INSULIN_B, 5.0)).toBe(2.2810491624668625);
    expect(proteinChargeAtPh(INSULIN_B, 12.0)).toBe(-6.468265436029197);
    expect(proteinChargeAtPh(UBIQUITIN, 7.0)).toBe(-0.39803655525759574);
  });

  it("is 0 for an empty sequence, never a fabricated charge", () => {
    expect(proteinIsoelectricPoint("")).toBe(0);
    expect(proteinChargeAtPh("", 7.0)).toBe(0);
  });
});

describe("protein-properties operation", () => {
  it("publishes the whole column at the default pH", async () => {
    const value = await output({}, [protein(INSULIN_B)]);

    expect(value.ph).toBe(PROTEIN_PROPERTIES_DEFAULT_PH);
    expect(value.selection).toBeNull();
    expect(value.whole.length).toBe(30);
    expect(value.whole.molecularWeight).toBe(3429.9208);
    expect(value.whole.monoisotopicMolecularWeight).toBe(3427.6845670000002);
    expect(value.whole.extinctionCoefficient).toEqual({ reduced: 2980, oxidized: 3105 });
    expect(value.whole.absorbance.reduced).toBe(2980 / 3429.9208);
    expect(value.whole.absorbance.oxidized).toBe(3105 / 3429.9208);
    expect(value.whole.isoelectricPoint).toBe(6.903736114501953);
    expect(value.whole.charge).toBe(-0.08273806845012688);
  });

  it("computes the selection column from its own span and termini", async () => {
    const value = await output({ selection: { start: 5, end: 25 }, ph: 5.0 }, [protein(INSULIN_B)]);

    expect(value.ph).toBe(5.0);
    expect(value.whole.length).toBe(30);
    expect(value.selection).not.toBeNull();
    const selection = value.selection;
    if (selection === null) throw new Error("expected a selection column");
    expect(selection.length).toBe(20);
    expect(selection.molecularWeight).toBe(2213.5764);
    expect(selection.monoisotopicMolecularWeight).toBe(2212.080912);
    expect(selection.extinctionCoefficient).toEqual({ reduced: 1490, oxidized: 1615 });
    expect(selection.absorbance.reduced).toBe(1490 / 2213.5764);
    expect(selection.isoelectricPoint).toBe(5.398868560791016);
    expect(selection.charge).toBe(0.37585655824006103);
    expect(value.whole.charge).toBe(2.2810491624668625);
  });

  it("reports the 20-residue composition with exact counts and percents", async () => {
    const value = await output({}, [protein("AACDE")]);

    expect(value.whole.composition.map((entry) => entry.residue)).toEqual(
      PROTEIN_STANDARD_RESIDUES.split(""),
    );
    const byResidue = new Map(value.whole.composition.map((entry) => [entry.residue, entry]));
    expect(byResidue.get("A")).toEqual({ residue: "A", number: 2, percent: 40 });
    expect(byResidue.get("C")).toEqual({ residue: "C", number: 1, percent: 20 });
    expect(byResidue.get("D")).toEqual({ residue: "D", number: 1, percent: 20 });
    expect(byResidue.get("E")).toEqual({ residue: "E", number: 1, percent: 20 });
    expect(byResidue.get("W")).toEqual({ residue: "W", number: 0, percent: 0 });
  });

  it("percent uses each column's own length", async () => {
    const value = await output({ selection: { start: 0, end: 20 } }, [protein(UBIQUITIN)]);
    const selection = value.selection;
    if (selection === null) throw new Error("expected a selection column");

    // Ubiquitin 0..20 has 20 residues: T appears 4 times -> 4 / 20 * 100.
    const threonine = selection.composition.find((entry) => entry.residue === "T");
    expect(threonine?.number).toBe(4);
    expect(threonine?.percent).toBe((4 / 20) * 100);
    const wholeThreonine = value.whole.composition.find((entry) => entry.residue === "T");
    expect(wholeThreonine?.percent).toBe((7 / 76) * 100);
  });

  it("uppercases residues for a direct call", () => {
    const value = runProteinProperties({}, [protein("mkvla")]);

    expect(value.whole.length).toBe(5);
    expect(value.whole.molecularWeight).toBe(560.7501);
  });

  it("rejects a non-protein input, an empty sequence and a wrong input count", async () => {
    expect(await rejectionCodes(await ENGINE.run(request({}, [dna("ATGC")])))).toEqual([
      "science.protein-properties.unsupported-molecule",
    ]);
    expect(await rejectionCodes(await ENGINE.run(request({}, [protein("")])))).toEqual([
      "science.protein-properties.empty-sequence",
    ]);
    expect(
      await rejectionCodes(await ENGINE.run(request({}, [protein("MK"), protein("MK")]))),
    ).toEqual(["science.protein-properties.input-count"]);
  });

  it("names an ambiguous or non-standard residue instead of binning it", async () => {
    const result = await ENGINE.run(request({}, [protein("MKVLAXB")]));
    expect(await rejectionCodes(result)).toEqual([
      "science.protein-properties.unsupported-residue",
    ]);
    if (result.status === "error") {
      const diagnostic = result.diagnostics[0];
      expect(diagnostic?.path).toBe("$.inputs[0].residues[5]");
      expect(diagnostic?.message).toContain('"X"');
      expect(diagnostic?.message).toContain("position 6");
    }
    for (const residue of ["B", "Z", "X", "J", "U", "O", "*"]) {
      expect(
        await rejectionCodes(await ENGINE.run(request({}, [protein(`MK${residue}`)]))),
      ).toEqual(["science.protein-properties.unsupported-residue"]);
    }
  });

  it("refuses a selection outside the sequence", async () => {
    expect(
      await rejectionCodes(
        await ENGINE.run(request({ selection: { start: 0, end: 31 } }, [protein(INSULIN_B)])),
      ),
    ).toEqual(["science.protein-properties.selection-out-of-range"]);
    expect(
      await rejectionCodes(
        await ENGINE.run(request({ selection: { start: 10, end: 10 } }, [protein(INSULIN_B)])),
      ),
    ).toEqual(["science.protein-properties.selection-out-of-range"]);
    expect(
      await rejectionCodes(
        await ENGINE.run(request({ selection: { start: 20, end: 10 } }, [protein(INSULIN_B)])),
      ),
    ).toEqual(["science.protein-properties.selection-out-of-range"]);
  });

  it("refuses an out-of-range pH and a malformed selection at the contract", async () => {
    const outOfRangePh = await ENGINE.run(request({ ph: 15 }, [protein(INSULIN_B)]));
    expect(await errorCodes(outOfRangePh)).toEqual(["science.invalid-parameters"]);
    if (outOfRangePh.status === "error") {
      expect(outOfRangePh.reason).toBe("invalid-request");
    }
    const fractionalSelection = await ENGINE.run(
      request({ selection: { start: 1.5, end: 4 } }, [protein(INSULIN_B)]),
    );
    expect(await errorCodes(fractionalSelection)).toEqual(["science.invalid-parameters"]);
  });

  it("declares its version, schemas and typed value in the contract", async () => {
    expect(proteinPropertiesSpec.operation).toBe("protein-properties");
    expect(proteinPropertiesSpec.version).toBe("1.0");
    expect(proteinPropertiesSpec.outputSchema).toBe("science-protein-properties-v1");
    expect(proteinPropertiesSpec.outputKind).toBe("protein-properties");

    const value = await output({}, [protein(INSULIN_B)]);
    expect(proteinPropertiesSpec.validateExpected(value)).toBe(true);
    expect(
      proteinPropertiesSpec.validateExpected({
        ...value,
        whole: { ...value.whole, composition: value.whole.composition.slice(0, 19) },
      }),
    ).toBe(false);
    expect(
      proteinPropertiesSpec.validateExpected({
        ...value,
        whole: { ...value.whole, molecularWeight: -1 },
      }),
    ).toBe(false);

    expect(proteinPropertiesSpec.validateParameters({ ph: 7.4 })).toBe(true);
    expect(proteinPropertiesSpec.validateParameters({ ph: 14.1 })).toBe(false);
    expect(proteinPropertiesSpec.validateParameters({ selection: { start: 0, end: 3 } })).toBe(
      true,
    );
    expect(proteinPropertiesSpec.validateParameters({ selection: { start: 0 } })).toBe(false);
    expect(proteinPropertiesSpec.validateParameters({ residues: "MK" })).toBe(false);
  });

  it("is advertised by the science engine", () => {
    const capability = ENGINE.capabilities().find(
      (entry) => entry.operation === "protein-properties",
    );
    expect(capability?.version).toBe("1.0");
    expect(capability?.outputSchema).toBe("science-protein-properties-v1");
  });
});
