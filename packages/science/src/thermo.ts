/**
 * Nearest-neighbor melting temperature.
 *
 * Reproduces `opengene.services.tm`, which calls Biopython
 * `MeltingTemp.Tm_NN(seq, nn_table=DNA_NN4, Na=..., dnac1=oligo, dnac2=0)`.
 * The SantaLucia & Hicks (2004) DNA_NN4 stacking/initiation values are public
 * thermodynamic facts; the salt correction is Biopython's method 5
 * (`0.368 * (N - 1) * ln[Na+]`) applied to entropy.
 *
 * The legacy `tm()` sentinel `0.0` for empty or non-ACGT input is deliberately
 * not reproduced: such a request is a named rejection instead of a numeric Tm.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { ScienceHandlerRejection } from "./engine.js";
import type { MeltingTemperatureOutput, MeltingTemperatureParameters } from "./operations.js";

/**
 * Unified DNA nearest-neighbour stacking parameters from SantaLucia & Hicks
 * (2004) Table 1, as `[dH kcal/mol, dS cal/mol/K]`.
 *
 * Exported so the oligo secondary-structure model uses the same stacking table
 * instead of keeping a second copy of published constants.
 */
export const DNA_NN4: Readonly<Record<string, readonly [number, number]>> = {
  "AA/TT": [-7.6, -21.3],
  "AT/TA": [-7.2, -20.4],
  "TA/AT": [-7.2, -21.3],
  "CA/GT": [-8.5, -22.7],
  "GT/CA": [-8.4, -22.4],
  "CT/GA": [-7.8, -21.0],
  "GA/CT": [-8.2, -22.2],
  "CG/GC": [-10.6, -27.2],
  "GC/CG": [-9.8, -24.4],
  "GG/CC": [-8.0, -19.9],
};

const INIT: readonly [number, number] = [0.2, -5.7];
const INIT_AT: readonly [number, number] = [2.2, 6.9];
const INIT_GC: readonly [number, number] = [0, 0];
const INIT_ALL_AT: readonly [number, number] = [0, 0];
const INIT_ONE_GC: readonly [number, number] = [0, 0];
const INIT_5T_A: readonly [number, number] = [0, 0];
const GAS_CONSTANT = 1.987;
const SALT_ENTROPY_FACTOR = 0.368;

const COMPLEMENT: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };

function complement(residues: string): string {
  let result = "";
  for (const base of residues) {
    const paired = COMPLEMENT[base];
    if (paired === undefined) {
      throw new ScienceHandlerRejection(
        "science.melting-temperature.invalid-oligo",
        "Melting temperature requires a DNA oligo over A, C, G and T",
        "$.inputs[0].residues",
      );
    }
    result += paired;
  }
  return result;
}

function requireOligo(inputs: readonly ScienceSequenceInput[]): string {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.melting-temperature.input-count",
      `Melting temperature expects exactly one sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      "science.melting-temperature.input-count",
      "Melting temperature expects exactly one sequence input",
      "$.inputs",
    );
  }
  if (input.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      "science.melting-temperature.unsupported-molecule",
      `Melting temperature requires a DNA input, received ${input.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  const residues = input.residues.toUpperCase();
  if (residues.length < 2 || /[^ACGT]/.test(residues)) {
    throw new ScienceHandlerRejection(
      "science.melting-temperature.invalid-oligo",
      `Melting temperature requires at least two bases over A, C, G and T, received ${JSON.stringify(residues)}`,
      "$.inputs[0].residues",
    );
  }
  return residues;
}

function gcFraction(residues: string): number {
  let gc = 0;
  for (const base of residues) {
    if (base === "G" || base === "C") {
      gc += 1;
    }
  }
  return gc / residues.length;
}

/** The initiation terms: all-A/T or one-GC, then the 5' T / 3' A penalty. */
function initiationTerms(residues: string): { readonly deltaH: number; readonly deltaS: number } {
  const allAt = gcFraction(residues) === 0;
  let deltaH = INIT[0] + (allAt ? INIT_ALL_AT[0] : INIT_ONE_GC[0]);
  let deltaS = INIT[1] + (allAt ? INIT_ALL_AT[1] : INIT_ONE_GC[1]);
  if (residues.startsWith("T") || residues.endsWith("A")) {
    deltaH += INIT_5T_A[0];
    deltaS += INIT_5T_A[1];
  }
  return { deltaH, deltaS };
}

function isAtBase(base: string): boolean {
  return base === "A" || base === "T";
}

function isGcBase(base: string): boolean {
  return base === "G" || base === "C";
}

/** The terminal A/T and G/C counts used by the initiation correction. */
function terminalCounts(residues: string): { readonly at: number; readonly gc: number } {
  const ends = (residues[0] ?? "") + (residues[residues.length - 1] ?? "");
  let at = 0;
  let gc = 0;
  for (const base of ends) {
    if (isAtBase(base)) {
      at += 1;
    } else if (isGcBase(base)) {
      gc += 1;
    }
  }
  return { at, gc };
}

/** The DNA_NN4 stacking entry for every dinucleotide, in sequence order. */
function stackEntries(
  residues: string,
  complementary: string,
): readonly (readonly [number, number])[] {
  const entries: (readonly [number, number])[] = [];
  for (let index = 0; index + 1 < residues.length; index += 1) {
    const neighbors = `${residues.slice(index, index + 2)}/${complementary.slice(index, index + 2)}`;
    const reversed = neighbors.split("").reverse().join("");
    const entry = DNA_NN4[neighbors] ?? DNA_NN4[reversed];
    if (entry === undefined) {
      throw new ScienceHandlerRejection(
        "science.melting-temperature.invalid-oligo",
        `No DNA_NN4 stacking entry for ${neighbors}`,
        "$.inputs[0].residues",
      );
    }
    entries.push(entry);
  }
  return entries;
}

export function runMeltingTemperature(
  parameters: MeltingTemperatureParameters,
  inputs: readonly ScienceSequenceInput[],
): MeltingTemperatureOutput {
  const residues = requireOligo(inputs);
  const complementary = complement(residues);

  const initiation = initiationTerms(residues);
  const ends = terminalCounts(residues);
  let deltaH = initiation.deltaH + (INIT_AT[0] * ends.at + INIT_GC[0] * ends.gc);
  let deltaS = initiation.deltaS + (INIT_AT[1] * ends.at + INIT_GC[1] * ends.gc);
  // The accumulation order is the legacy oracle's, so the published double is identical.
  for (const entry of stackEntries(residues, complementary)) {
    deltaH += entry[0];
    deltaS += entry[1];
  }

  const sodiumMolar = parameters.naMillimolar / 1000;
  const saltCorrection = SALT_ENTROPY_FACTOR * (residues.length - 1) * Math.log(sodiumMolar);
  const concentration = parameters.oligoNanomolar * 1e-9;
  const celsius =
    (1000 * deltaH) / (deltaS + saltCorrection + GAS_CONSTANT * Math.log(concentration)) - 273.15;

  return { celsius };
}
