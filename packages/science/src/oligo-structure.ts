/**
 * Oligo secondary-structure thermodynamics: hairpin, homodimer and heterodimer.
 *
 * Clean-room basis. The legacy primitives (`opengene.services.primers.hairpin`
 * and `self_dimer`) are thin wrappers over primer3, which is GPL-2.0 and must
 * never enter the product. No primer3 source, constant table or binary was read
 * or copied; the model below is built from published thermodynamics only:
 *
 * - stacking: the SantaLucia & Hicks (2004) unified nearest-neighbour table
 *   (Table 1), reused from `thermo.ts` as `DNA_NN4`;
 * - hairpin loop initiation: SantaLucia & Hicks (2004) Table 4, hairpin column.
 *   Every published size is used (3-10, 12, 14, 16, 18, 20, 25, 30), an
 *   unlisted size is interpolated log-linearly between its neighbours (the
 *   functional form of Eq 7) and a size above 30 is extrapolated with Eq 7
 *   anchored at the published 30-mer value;
 * - loop enthalpy: Table 4 states that every loop dH is zero, so a loop
 *   contributes entropy `-dG37 * 1000 / 310.15` only;
 * - the 3-nt-loop closing A-T penalty of +0.5 kcal/mol (Eq 8);
 * - the self-complementary symmetry correction dS = -1.4 cal/mol/K (Table 1);
 * - monovalent salt correction: Eq 5, `dS += 0.368 * (N / 2) * ln[Na+]`, with
 *   the paper's explicit "N = 1" rule for correcting a nearest-neighbour
 *   parameter (one half step per stack) and N = 2 * (pairs - 1) for a duplex;
 * - duplex initiation and terminal A-T penalties (Table 1) for the two dimer
 *   operations, which are ordinary bimolecular duplexes (Eq 1);
 * - two-state Tm (Eq 3 for duplexes, Eq 11 for hairpins).
 *
 * The contract's fixed conditions are 50 mM monovalent sodium, a 250 nM strand
 * concentration and 37 °C; there is no divalent, dNTP, temperature or length
 * parameter. The strand concentration enters only the duplex Tm (Eq 3); it does
 * not enter dG or the unimolecular hairpin Tm.
 *
 * The hairpin handler publishes ΔG only. Its internal Eq 11 Tm is computed but
 * withheld from the operation output: without the terminal-mismatch and
 * tri/tetraloop terms the model's hairpin Tm diverges from primer3 by up to
 * 12.5 °C on the corpus, which is too wide to publish as a prediction. The
 * dimer handlers publish the Eq 3 Tm.
 *
 * The model searches contiguous perfect Watson-Crick stems only. It has no
 * mismatch, bulge or dangling-end parameter, so:
 *
 * - a stem interrupted by a mismatch is scored from the remaining perfect pairs,
 *   possibly in a shifted register, so it is never scored with mismatch terms;
 * - a structure that the oracle would stabilise through mismatched base pairs or
 *   dangling ends is reported as `structureFound: false` rather than guessed.
 *
 * Both are documented divergences in science contract §18; the measured
 * numbers are recorded with the science test suite.
 * primer3 remains an offline oracle only: this module imports nothing beyond
 * `@slapgene/core` types and local pure modules.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type { OligoStructureOutput } from "./operations.js";
import { DNA_NN4 } from "./thermo.js";

/** Fixed model temperature, matching the legacy structure calls. */
export const OLIGO_STRUCTURE_TEMPERATURE_CELSIUS = 37;
/** Monovalent sodium concentration fixed by the contract. */
export const OLIGO_STRUCTURE_NA_MILLIMOLAR = 50;
/** Strand concentration fixed by the contract; enters only the duplex Tm. */
export const OLIGO_STRUCTURE_OLIGO_NANOMOLAR = 250;
/** A stem shorter than three pairs is not a structure worth reporting. */
export const OLIGO_STRUCTURE_MIN_STEM_PAIRS = 3;
/** Sterically forbidden below three unpaired loop bases. */
export const OLIGO_STRUCTURE_MIN_LOOP = 3;
/** Largest oligo this value-only folder evaluates; larger inputs are rejected. */
export const OLIGO_STRUCTURE_MAX_LENGTH = 200;
/** Three pairs, three loop bases and three pairs: the shortest evaluable hairpin. */
export const OLIGO_HAIRPIN_MIN_LENGTH =
  2 * OLIGO_STRUCTURE_MIN_STEM_PAIRS + OLIGO_STRUCTURE_MIN_LOOP;

const ABSOLUTE_ZERO_CELSIUS = 273.15;
const REFERENCE_KELVIN = OLIGO_STRUCTURE_TEMPERATURE_CELSIUS + ABSOLUTE_ZERO_CELSIUS;
const GAS_CONSTANT = 1.9872;
const SALT_ENTROPY_FACTOR = 0.368;
const JACOBSON_STOCKMAYER = (2.44 * GAS_CONSTANT * REFERENCE_KELVIN) / 1000;
const INITIATION: readonly [number, number] = [0.2, -5.7];
const TERMINAL_AT: readonly [number, number] = [2.2, 6.9];
const SYMMETRY_ENTROPY = -1.4;
const CLOSING_AT_PENALTY = 0.5;

/** SantaLucia & Hicks (2004) Table 4, hairpin column, kcal/mol at 37 °C in 1 M NaCl. */
const HAIRPIN_LOOP_KCAL: Readonly<Record<number, number>> = {
  3: 3.5,
  4: 3.5,
  5: 3.3,
  6: 4.0,
  7: 4.2,
  8: 4.3,
  9: 4.5,
  10: 4.6,
  12: 5.0,
  14: 5.1,
  16: 5.3,
  18: 5.5,
  20: 5.7,
  25: 6.1,
  30: 6.3,
};
const HAIRPIN_LOOP_SIZES: readonly number[] = Object.keys(HAIRPIN_LOOP_KCAL)
  .map(Number)
  .sort((left, right) => left - right);
const LARGEST_PUBLISHED_LOOP = 30;

const COMPLEMENT: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
const DNA_BASES = new Set(["A", "C", "G", "T"]);
const AMBIGUOUS_BASES = new Set(["R", "Y", "S", "W", "K", "M", "B", "D", "H", "V", "N"]);

/** A structure the model could evaluate: free energy and two-state Tm. */
export interface OligoStructureEnergy {
  /** kcal/mol at 37 °C and 50 mM Na+. */
  readonly dgKcal: number;
  /**
   * Two-state melting temperature in °C.
   *
   * The hairpin handler computes this for internal evidence but publishes
   * `null`; the dimer handlers publish it (see the module note).
   */
  readonly tmCelsius: number;
}

/** The most stable hairpin, with the stem and loop that produce it. */
export interface HairpinStructure extends OligoStructureEnergy {
  readonly stemLength: number;
  readonly loopLength: number;
}

/** The most stable bimolecular duplex, with its paired length. */
export interface DimerStructure extends OligoStructureEnergy {
  readonly stemLength: number;
}

/**
 * Hairpin loop initiation free energy in kcal/mol at 37 °C in 1 M NaCl.
 *
 * Published sizes are exact; an unlisted size interpolates log-linearly between
 * the two published neighbours and a size above 30 uses the published
 * Jacobson-Stockmayer extrapolation (Eq 7) anchored at the 30-mer value.
 */
export function hairpinLoopEnergy(loopLength: number): number {
  const exact = HAIRPIN_LOOP_KCAL[loopLength];
  if (exact !== undefined) {
    return exact;
  }
  const anchored = HAIRPIN_LOOP_KCAL[LARGEST_PUBLISHED_LOOP];
  if (anchored === undefined) {
    throw new Error("hairpin loop table lost its 30-base entry");
  }
  if (loopLength > LARGEST_PUBLISHED_LOOP) {
    return anchored + JACOBSON_STOCKMAYER * Math.log(loopLength / LARGEST_PUBLISHED_LOOP);
  }
  let below = OLIGO_STRUCTURE_MIN_LOOP;
  let above = LARGEST_PUBLISHED_LOOP;
  for (const size of HAIRPIN_LOOP_SIZES) {
    if (size < loopLength) {
      below = size;
    } else if (size > loopLength && size < above) {
      above = size;
    }
  }
  const low = HAIRPIN_LOOP_KCAL[below];
  const high = HAIRPIN_LOOP_KCAL[above];
  if (low === undefined || high === undefined) {
    throw new Error(
      `hairpin loop interpolation brackets are missing for length ${String(loopLength)}`,
    );
  }
  const fraction = Math.log(loopLength / below) / Math.log(above / below);
  return low + (high - low) * fraction;
}

/** `[dH, dS]` for one 5'-to-3' Watson-Crick stack, `top` being two bases. */
function stackParameters(top: string): readonly [number, number] {
  const bottom = COMPLEMENT[top[0] ?? ""] ?? "";
  const second = COMPLEMENT[top[1] ?? ""] ?? "";
  const key = `${top}/${bottom}${second}`;
  const entry = DNA_NN4[key] ?? DNA_NN4[key.split("").reverse().join("")];
  if (entry === undefined) {
    throw new Error(`no DNA_NN4 stacking entry for ${key}`);
  }
  return entry;
}

function pairsWith(left: string, right: string): boolean {
  return COMPLEMENT[left] === right;
}

/** Eq 5 per corrected nearest-neighbour parameter: N/2 = 0.5. */
function stackSaltEntropy(sodium: number): number {
  return SALT_ENTROPY_FACTOR * 0.5 * Math.log(sodium);
}

/** Eq 5 for a duplex of `stacks + 1` pairs: N/2 equals the stack count. */
function duplexSaltEntropy(stacks: number, sodium: number): number {
  return SALT_ENTROPY_FACTOR * stacks * Math.log(sodium);
}

/**
 * True when a stretch is its own reverse complement, the published condition
 * for applying the symmetry correction to a duplex.
 */
function isSelfComplementary(sequence: string, start: number, length: number): boolean {
  const stretch = sequence.slice(start, start + length);
  return stretch === reverseComplement(stretch);
}

/**
 * Canonical strand orientation: the lexicographically smaller of a sequence and
 * its reverse complement.
 *
 * The SantaLucia & Hicks (2004) table is a least-squares fit and is not exactly
 * symmetric under strand reversal (CG/GC and GC/CG differ), so scoring the same
 * duplex from either strand changes the energy by up to ~1.4 kcal/mol on a long
 * alternating stem. Picking one canonical reading removes that arbitrary
 * dependence: a reverse-complemented request and a swapped heterodimer pair
 * produce the identical structure and value.
 */
function canonicalOrientation(sequence: string): string {
  const reverse = reverseComplement(sequence);
  return sequence <= reverse ? sequence : reverse;
}

function freeEnergy(deltaH: number, deltaS: number): number {
  return deltaH - (REFERENCE_KELVIN * deltaS) / 1000;
}

function monovalentFraction(): number {
  return OLIGO_STRUCTURE_NA_MILLIMOLAR / 1000;
}

/**
 * Most stable intramolecular hairpin of one uppercase ACGT sequence.
 *
 * Every closing pair and stem length is searched; the loop must be at least
 * three bases. Returns `null` when no stem of three contiguous Watson-Crick
 * pairs exists (a mismatched stem is not representable, see the module note).
 */
/** The published hairpin values for one candidate stem. */
function hairpinCandidate(
  canonical: string,
  left: number,
  leftBase: string,
  deltaH: number,
  deltaS: number,
  stemLength: number,
  loopLength: number,
  sodium: number,
): HairpinStructure {
  let structureEntropy = deltaS + stackSaltEntropy(sodium) * (stemLength - 1);
  structureEntropy -= (hairpinLoopEnergy(loopLength) * 1000) / REFERENCE_KELVIN;
  if (loopLength === OLIGO_STRUCTURE_MIN_LOOP && (leftBase === "A" || leftBase === "T")) {
    structureEntropy -= (CLOSING_AT_PENALTY * 1000) / REFERENCE_KELVIN;
  }
  if (isSelfComplementary(canonical, left, stemLength)) {
    structureEntropy += SYMMETRY_ENTROPY;
  }
  return {
    dgKcal: freeEnergy(deltaH, structureEntropy),
    tmCelsius: (deltaH * 1000) / structureEntropy - ABSOLUTE_ZERO_CELSIUS,
    stemLength,
    loopLength,
  };
}

/** The best stem closing at `(left, right)`, or `null` when no three-pair stem fits. */
function hairpinAt(
  canonical: string,
  left: number,
  right: number,
  sodium: number,
): HairpinStructure | null {
  let deltaH = 0;
  let deltaS = 0;
  let best: HairpinStructure | null = null;
  for (let step = 0; ; step += 1) {
    const innerLeft = left + step;
    const innerRight = right - step;
    if (
      innerLeft >= innerRight ||
      !pairsWith(canonical.charAt(innerLeft), canonical.charAt(innerRight))
    ) {
      break;
    }
    if (step > 0) {
      const [dH, dS] = stackParameters(canonical.slice(innerLeft - 1, innerLeft + 1));
      deltaH += dH;
      deltaS += dS;
    }
    const stemLength = step + 1;
    if (stemLength < OLIGO_STRUCTURE_MIN_STEM_PAIRS) {
      continue;
    }
    const loopLength = right - left - 2 * stemLength + 1;
    if (loopLength < OLIGO_STRUCTURE_MIN_LOOP) {
      break;
    }
    const candidate = hairpinCandidate(
      canonical,
      left,
      canonical.charAt(innerLeft),
      deltaH,
      deltaS,
      stemLength,
      loopLength,
      sodium,
    );
    if (best === null || candidate.dgKcal < best.dgKcal) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Most stable intramolecular hairpin of one uppercase ACGT sequence.
 *
 * Every closing pair and stem length is searched; the loop must be at least
 * three bases. Returns `null` when no stem of three contiguous Watson-Crick
 * pairs exists (a mismatched stem is not representable, see the module note).
 */
export function foldOligoHairpin(sequence: string): HairpinStructure | null {
  // The unified table is not exactly symmetric under strand reversal, so fold
  // the canonical orientation and make reverse-complement invariance exact.
  const canonical = canonicalOrientation(sequence);
  const n = canonical.length;
  const sodium = monovalentFraction();
  let best: HairpinStructure | null = null;

  for (let left = 0; left + OLIGO_HAIRPIN_MIN_LENGTH <= n; left += 1) {
    for (let right = left + OLIGO_HAIRPIN_MIN_LENGTH - 1; right < n; right += 1) {
      const candidate = hairpinAt(canonical, left, right, sodium);
      if (candidate !== null && (best === null || candidate.dgKcal < best.dgKcal)) {
        best = candidate;
      }
    }
  }

  return best;
}

interface DimerSearch {
  readonly top: string;
  readonly partner: string;
}

/** A closing A or T base earns the terminal A/T penalty. */
function isAtBase(base: string): boolean {
  return base === "A" || base === "T";
}

/** The number of terminal A/T bases a duplex stem exposes. */
function terminalAtCount(top: string, stemStart: number, run: number): number {
  let count = 0;
  if (isAtBase(top.charAt(stemStart))) {
    count += 1;
  }
  if (isAtBase(top.charAt(stemStart + run - 1))) {
    count += 1;
  }
  return count;
}

/** The published dimer values for one complementary run. */
function dimerCandidate(
  top: string,
  stemStart: number,
  run: number,
  stackHTotals: readonly number[],
  stackSTotals: readonly number[],
  sodium: number,
  concentration: number,
): DimerStructure {
  const terminalCount = terminalAtCount(top, stemStart, run);
  const deltaH = INITIATION[0] + TERMINAL_AT[0] * terminalCount + (stackHTotals[run - 1] ?? 0);
  let deltaS = INITIATION[1] + TERMINAL_AT[1] * terminalCount + (stackSTotals[run - 1] ?? 0);
  const selfComplementary = isSelfComplementary(top, stemStart, run);
  if (selfComplementary) {
    deltaS += SYMMETRY_ENTROPY;
  }
  deltaS += duplexSaltEntropy(run - 1, sodium);
  const strands = selfComplementary ? 1 : 4;
  const denominator = deltaS + GAS_CONSTANT * Math.log(concentration / strands);
  return {
    dgKcal: freeEnergy(deltaH, deltaS),
    tmCelsius: (deltaH * 1000) / denominator - ABSOLUTE_ZERO_CELSIUS,
    stemLength: run,
  };
}

/** The best run this offset exposes, or the incoming best when it exposes none. */
function bestDimerAtOffset(
  search: DimerSearch,
  offset: number,
  sodium: number,
  concentration: number,
  incoming: DimerStructure | null,
): DimerStructure | null {
  const { top, partner } = search;
  const firstTop = Math.max(0, offset);
  const firstPartner = Math.max(0, -offset);
  let run = 0;
  let previousTop = "";
  const stackHTotals: number[] = [0];
  const stackSTotals: number[] = [0];
  let best = incoming;

  for (
    let index = firstTop, partnerIndex = firstPartner;
    index < top.length && partnerIndex < partner.length;
    index += 1, partnerIndex += 1
  ) {
    const topBase = top.charAt(index);
    // `partner` is already reverse-complemented, so a pairing base equals it.
    if (topBase !== partner.charAt(partnerIndex)) {
      run = 0;
      previousTop = "";
      stackHTotals.length = 1;
      stackSTotals.length = 1;
      continue;
    }
    if (previousTop.length === 0) {
      stackHTotals.length = 1;
      stackSTotals.length = 1;
    } else {
      const [dH, dS] = stackParameters(previousTop + topBase);
      stackHTotals.push((stackHTotals[stackHTotals.length - 1] ?? 0) + dH);
      stackSTotals.push((stackSTotals[stackSTotals.length - 1] ?? 0) + dS);
    }
    previousTop = topBase;
    run += 1;
    if (run < OLIGO_STRUCTURE_MIN_STEM_PAIRS) {
      continue;
    }
    const candidate = dimerCandidate(
      top,
      index - run + 1,
      run,
      stackHTotals,
      stackSTotals,
      sodium,
      concentration,
    );
    if (best === null || candidate.dgKcal < best.dgKcal) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Most stable antiparallel duplex between `top` and `partner`.
 *
 * `partner` is already the strand that pairs with `top` position for position,
 * so the search walks every offset and scores each contiguous run of three or
 * more complementary bases. Ties keep the earliest offset and the shortest run,
 * which makes the result independent of iteration order.
 */
function foldDimerPair(search: DimerSearch): DimerStructure | null {
  const sodium = monovalentFraction();
  const concentration = OLIGO_STRUCTURE_OLIGO_NANOMOLAR * 1e-9;
  let best: DimerStructure | null = null;
  for (let offset = -(search.partner.length - 1); offset < search.top.length; offset += 1) {
    best = bestDimerAtOffset(search, offset, sodium, concentration, best);
  }
  return best;
}

/** Most stable homodimer of one uppercase ACGT sequence. */
export function foldOligoHomodimer(sequence: string): DimerStructure | null {
  const canonical = canonicalOrientation(sequence);
  return foldDimerPair({ top: canonical, partner: reverseComplement(canonical) });
}

/**
 * Most stable heterodimer of two uppercase ACGT sequences.
 *
 * The pair is ordered lexicographically before the search, so `(a, b)` and
 * `(b, a)` produce the identical structure and energy by construction.
 */
export function foldOligoHeterodimer(left: string, right: string): DimerStructure | null {
  const [top, bottom] = left <= right ? [left, right] : [right, left];
  return foldDimerPair({ top, partner: reverseComplement(bottom) });
}

function notFound(): OligoStructureOutput {
  return { structureFound: false, dgKcal: null, tmCelsius: null };
}

function found(structure: OligoStructureEnergy, tmCelsius: number | null): OligoStructureOutput {
  return { structureFound: true, dgKcal: structure.dgKcal, tmCelsius };
}

/**
 * Validate one DNA oligo and return its uppercase residues.
 *
 * Rejections are named and point at the offending input: empty, longer than the
 * 200-base cap, a base outside ACGT (an IUPAC ambiguity code cannot be
 * evaluated because it expands to several different structures), and a length
 * below `minimum`.
 */
function requireOligo(
  input: ScienceSequenceInput,
  operation: string,
  index: number,
  minimum: number,
): string {
  const residues = input.residues.toUpperCase();
  const path = `$.inputs[${String(index)}].residues`;
  if (residues.length === 0) {
    throw new ScienceHandlerRejection(
      `science.${operation}.empty-sequence`,
      `${operation} requires a non-empty oligo`,
      path,
    );
  }
  if (residues.length > OLIGO_STRUCTURE_MAX_LENGTH) {
    throw new ScienceHandlerRejection(
      `science.${operation}.sequence-too-long`,
      `Oligo length ${String(residues.length)} exceeds the contract maximum of ${String(OLIGO_STRUCTURE_MAX_LENGTH)} bases`,
      path,
    );
  }
  for (let position = 0; position < residues.length; position += 1) {
    const base = residues.charAt(position);
    if (DNA_BASES.has(base)) {
      continue;
    }
    // The core envelope admits the whole IUPAC DNA alphabet, so an ambiguity
    // code reaches this handler; anything else only through a direct call.
    const detail = AMBIGUOUS_BASES.has(base)
      ? `Ambiguous base ${JSON.stringify(base)} at index ${String(position)} cannot be evaluated; an ambiguity code stands for several oligos with different secondary structures`
      : `Residue ${JSON.stringify(base)} at index ${String(position)} is not a DNA base`;
    throw new ScienceHandlerRejection(
      `science.${operation}.non-acgt-base`,
      `${detail}; only A, C, G and T are supported`,
      `${path}[${String(position)}]`,
    );
  }
  if (residues.length < minimum) {
    throw new ScienceHandlerRejection(
      `science.${operation}.sequence-too-short`,
      `${operation} needs at least ${String(minimum)} bases to close a ${String(OLIGO_STRUCTURE_MIN_STEM_PAIRS)}-pair stem around a ${String(OLIGO_STRUCTURE_MIN_LOOP)}-base loop, received ${String(residues.length)}`,
      path,
    );
  }
  return residues;
}

function requireDna(input: ScienceSequenceInput, operation: string, index: number): void {
  if (input.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      `science.${operation}.unsupported-molecule`,
      `${operation} requires DNA oligos, received ${input.molecule}`,
      `$.inputs[${String(index)}].molecule`,
    );
  }
}

/** Handler for `oligo-hairpin`: one DNA oligo against itself. */
export function runOligoHairpin(
  _parameters: Record<string, never>,
  inputs: readonly ScienceSequenceInput[],
): OligoStructureOutput {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.oligo-hairpin.input-count",
      `Oligo hairpin expects exactly one sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      "science.oligo-hairpin.input-count",
      "Oligo hairpin expects exactly one sequence input",
      "$.inputs",
    );
  }
  requireDna(input, "oligo-hairpin", 0);
  const sequence = requireOligo(input, "oligo-hairpin", 0, OLIGO_HAIRPIN_MIN_LENGTH);
  const structure = foldOligoHairpin(sequence);
  // The contract publishes only dG for hairpins; the internal Tm is evidence
  // for withholding the field, not a validated operation output.
  return structure === null ? notFound() : found(structure, null);
}

/** Handler for `oligo-homodimer`: one DNA oligo against a second copy of itself. */
export function runOligoHomodimer(
  _parameters: Record<string, never>,
  inputs: readonly ScienceSequenceInput[],
): OligoStructureOutput {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.oligo-homodimer.input-count",
      `Oligo homodimer expects exactly one sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      "science.oligo-homodimer.input-count",
      "Oligo homodimer expects exactly one sequence input",
      "$.inputs",
    );
  }
  requireDna(input, "oligo-homodimer", 0);
  const sequence = requireOligo(input, "oligo-homodimer", 0, OLIGO_STRUCTURE_MIN_STEM_PAIRS);
  const structure = foldOligoHomodimer(sequence);
  return structure === null ? notFound() : found(structure, structure.tmCelsius);
}

/** Handler for `oligo-heterodimer`: exactly two DNA oligos, in either order. */
export function runOligoHeterodimer(
  _parameters: Record<string, never>,
  inputs: readonly ScienceSequenceInput[],
): OligoStructureOutput {
  if (inputs.length !== 2) {
    throw new ScienceHandlerRejection(
      "science.oligo-heterodimer.input-count",
      `Oligo heterodimer expects exactly two sequence inputs, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const left = inputs[0];
  const right = inputs[1];
  if (left === undefined || right === undefined) {
    throw new ScienceHandlerRejection(
      "science.oligo-heterodimer.input-count",
      "Oligo heterodimer expects exactly two sequence inputs",
      "$.inputs",
    );
  }
  requireDna(left, "oligo-heterodimer", 0);
  requireDna(right, "oligo-heterodimer", 1);
  const first = requireOligo(left, "oligo-heterodimer", 0, OLIGO_STRUCTURE_MIN_STEM_PAIRS);
  const second = requireOligo(right, "oligo-heterodimer", 1, OLIGO_STRUCTURE_MIN_STEM_PAIRS);
  const structure = foldOligoHeterodimer(first, second);
  return structure === null ? notFound() : found(structure, structure.tmCelsius);
}
