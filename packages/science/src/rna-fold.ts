/**
 * RNA minimum-free-energy secondary structure: a pure TypeScript port of the
 * Zuker-style dynamic program and Turner 2004 energy model used by `seqfold`.
 *
 * Basis and attribution: the algorithm and the parameter tables are a direct
 * port of Lattice Automation's MIT-licensed `seqfold` 0.10.2 (sdist sha256
 * `45e090094ff240371301bde9926b781fcef6ce7e8a9da98df5580918a51b83af`);
 * see `rna-fold-tables.ts` for the parameter source. No ViennaRNA source,
 * parameter file or binary is used at runtime, and no runtime dependency is
 * added: this module is plain source.
 *
 * MIT License
 *
 * Copyright (c) 2019 Lattice Automation
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * The energy model is the single-strand RNA Turner nearest-neighbour model at
 * 37 °C with the seqfold simplifications: no coaxial stacking, a linear
 * multibranch penalty, and dangling ends only at helix termini. It is an
 * approximation of ViennaRNA, not a parity claim; the measured differences are
 * recorded in science contract §17.
 *
 * The port deliberately normalises seqfold's non-finite sentinels so the output
 * is a well-formed structure rather than seqfold's internal representation:
 *
 * - a sequence of one to four bases returns an all-dot structure and zero
 *   energy instead of seqfold's `-inf`/garbage pair;
 * - a sequence with no possible pair returns an all-dot structure and zero
 *   energy instead of seqfold's `-inf` and a malformed bracket;
 * - a sequence whose traceback selects an unpaired `V` cell returns an all-dot
 *   structure and zero energy instead of seqfold's `+inf` and a well-formed
 *   bracket.
 *
 * All are documented divergences; on every sequence with a finite seqfold
 * energy the port reproduces seqfold's structure and energy exactly (within the
 * fixture tolerance).
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { ScienceHandlerRejection } from "./engine.js";
import type { RnaFoldOutput, RnaFoldParameters, RnaFoldPair } from "./operations.js";
import { RNA_FOLD_MAX_LENGTH } from "./operations.js";
import {
  RNA_BULGE_LOOPS,
  RNA_DE,
  RNA_HAIRPIN_LOOPS,
  RNA_INTERNAL_LOOPS,
  RNA_INTERNAL_MM,
  RNA_MULTIBRANCH,
  RNA_NN,
  RNA_TERMINAL_MM,
  type RnaLoopEntry,
  type RnaParameterEntry,
} from "./rna-fold-tables.js";

/** Fixed model temperature, matching the legacy ViennaRNA default and seqfold. */
export const RNA_FOLD_TEMPERATURE_CELSIUS = 37;
/** Bases shorter than this cannot close a hairpin (minimum loop is three). */
export const RNA_FOLD_MIN_LOOP_SPAN = 4;
const ABSOLUTE_ZERO_CELSIUS = 273.15;
const GAS_CONSTANT = 1.9872e-3;
const TABLE_LENGTH = 1 << 12;
const DOT = 46;
const A = 65;
const T = 84;
const U = 85;

/** ASCII symbol codes used by the dense parameter tables. */
const SYM = new Uint8Array(256).fill(7);
SYM[A] = 0;
SYM[67] = 1; // C
SYM[71] = 2; // G
SYM[T] = 3;
SYM[U] = 4;
SYM[78] = 5; // N
SYM[DOT] = 6;

/** Canonical RNA partner as an ASCII code, or 0 for an unsupported base. */
const PARTNER = new Uint8Array(256);
PARTNER[A] = U;
PARTNER[67] = 71; // C -> G
PARTNER[71] = 67; // G -> C
PARTNER[U] = A;

type Pair = readonly [number, number];
type Parameter = readonly [enthalpy: number, entropy: number];
type Tag = "none" | "hairpin" | "pair" | "bifurcation";

interface FoldStruct {
  readonly e: number;
  readonly tag: Tag;
  readonly ij: readonly Pair[];
}

const NULL_STRUCT: FoldStruct = { e: Number.POSITIVE_INFINITY, tag: "none", ij: [] };
const DEFAULT_STRUCT: FoldStruct = { e: Number.NEGATIVE_INFINITY, tag: "none", ij: [] };

interface ParameterTable {
  readonly enthalpy: Float64Array;
  readonly entropy: Float64Array;
}

function encodeKey(key: string): number {
  const a = key.charCodeAt(0);
  const b = key.charCodeAt(1);
  const c = key.charCodeAt(3);
  const d = key.charCodeAt(4);
  return (SYM[a]! << 9) | (SYM[b]! << 6) | (SYM[c]! << 3) | SYM[d]!;
}

function buildTable(entries: readonly RnaParameterEntry[]): ParameterTable {
  const enthalpy = new Float64Array(TABLE_LENGTH).fill(Number.NaN);
  const entropy = new Float64Array(TABLE_LENGTH).fill(Number.NaN);
  for (const [key, dH, dS] of entries) {
    if (key.length !== 5 || key.charAt(2) !== "/") {
      continue;
    }
    const index = encodeKey(key);
    enthalpy[index] = dH;
    entropy[index] = dS;
  }
  return { enthalpy, entropy };
}

interface LoopTable {
  readonly enthalpy: Float64Array;
  readonly entropy: Float64Array;
}

function buildLoopTable(entries: readonly RnaLoopEntry[]): LoopTable {
  const enthalpy = new Float64Array(31).fill(Number.NaN);
  const entropy = new Float64Array(31).fill(Number.NaN);
  for (const [length, dH, dS] of entries) {
    enthalpy[length] = dH;
    entropy[length] = dS;
  }
  return { enthalpy, entropy };
}

const NN = buildTable(RNA_NN);
const INTERNAL_MM = buildTable(RNA_INTERNAL_MM);
const TERMINAL_MM = buildTable(RNA_TERMINAL_MM);
const DE = buildTable(RNA_DE);
const BULGE = buildLoopTable(RNA_BULGE_LOOPS);
const HAIRPIN = buildLoopTable(RNA_HAIRPIN_LOOPS);
const INTERNAL = buildLoopTable(RNA_INTERNAL_LOOPS);

function entryAt(table: ParameterTable, index: number): Parameter | undefined {
  const dH = table.enthalpy[index];
  const dS = table.entropy[index];
  if (dH === undefined || dS === undefined || Number.isNaN(dH) || Number.isNaN(dS)) {
    return undefined;
  }
  return [dH, dS];
}

function requiredEntry(table: ParameterTable, index: number, name: string): Parameter {
  const entry = entryAt(table, index);
  if (entry === undefined) {
    throw new Error(`missing ${name} parameter for table index ${String(index)}`);
  }
  return entry;
}

function loopAt(table: LoopTable, length: number): Parameter | undefined {
  const dH = table.enthalpy[length];
  const dS = table.entropy[length];
  if (dH === undefined || dS === undefined || Number.isNaN(dH) || Number.isNaN(dS)) {
    return undefined;
  }
  return [dH, dS];
}

function loopRequired(table: LoopTable, length: number, name: string): Parameter {
  const entry = loopAt(table, length);
  if (entry === undefined) {
    throw new Error(`missing ${name} loop parameter for length ${String(length)}`);
  }
  return entry;
}

/**
 * Python-compatible `round(value, digits)`.
 *
 * The exact seqfold total is a sum of structure energies already rounded to one
 * decimal, then rounded to two; reproducing that composition needs the same
 * ties-to-even rule. The values here are sums of small decimal parameters, so
 * the scaled comparison is stable and is verified against seqfold on the corpus.
 */
export function pyRound(value: number, digits: number): number {
  if (!Number.isFinite(value)) {
    return value;
  }
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const fraction = scaled - floor;
  let rounded: number;
  if (fraction > 0.5) {
    rounded = floor + 1;
  } else if (fraction < 0.5) {
    rounded = floor;
  } else {
    rounded = floor % 2 === 0 ? floor : floor + 1;
  }
  return rounded / factor;
}

function baseAt(sequence: Uint8Array, index: number): number {
  return index < 0 ? DOT : (sequence[index] ?? DOT);
}

function code4(sequence: Uint8Array, i: number, i1: number, j: number, j1: number): number {
  return (
    (SYM[baseAt(sequence, i)]! << 9) |
    (SYM[baseAt(sequence, i1)]! << 6) |
    (SYM[baseAt(sequence, j)]! << 3) |
    SYM[baseAt(sequence, j1)]!
  );
}

function partner(base: number): number {
  return PARTNER[base] ?? 0;
}

function dG(dH: number, dS: number, kelvin: number): number {
  return dH - kelvin * (dS / 1000.0);
}

function jacobsonStockmayer(
  queryLength: number,
  knownLength: number,
  knownDeltaG: number,
  kelvin: number,
): number {
  return knownDeltaG + 2.44 * GAS_CONSTANT * kelvin * Math.log(queryLength / knownLength);
}

function truthy(struct: FoldStruct): boolean {
  return struct.e !== Number.POSITIVE_INFINITY && struct.e !== Number.NEGATIVE_INFINITY;
}

function sameStruct(a: FoldStruct, b: FoldStruct): boolean {
  if (a.e !== b.e || a.ij.length !== b.ij.length) {
    return false;
  }
  for (let index = 0; index < a.ij.length; index += 1) {
    const left = a.ij[index];
    const right = b.ij[index];
    if (left === undefined || right === undefined || left[0] !== right[0] || left[1] !== right[1]) {
      return false;
    }
  }
  return true;
}

function minStruct(structs: readonly FoldStruct[]): FoldStruct {
  let chosen = NULL_STRUCT;
  for (const struct of structs) {
    if (struct.e !== Number.NEGATIVE_INFINITY && struct.e < chosen.e) {
      chosen = struct;
    }
  }
  return chosen;
}

/** A `-1` coordinate means a dangling side rather than a paired base. */
function hasDanglingSide(i: number, i1: number, j: number, j1: number): boolean {
  return i === -1 || i1 === -1 || j === -1 || j1 === -1;
}

/** A coordinate at or past the sequence end is outside the model, not an error. */
function outsideSequence(n: number, i: number, i1: number, j: number, j1: number): boolean {
  return i >= n || i1 >= n || j >= n || j1 >= n;
}

function danglingEndEnergy(index: number, kelvin: number): number {
  const [dH, dS] = requiredEntry(DE, index, "dangling-end");
  return dG(dH, dS, kelvin);
}

/** The interior stack or internal-mismatch table for a non-terminal pair. */
function internalMismatchEnergy(index: number, kelvin: number): number {
  const entry = entryAt(NN, index) ?? requiredEntry(INTERNAL_MM, index, "internal mismatch");
  return dG(entry[0], entry[1], kelvin);
}

/** The outer pair sits at one or both sequence ends: a terminal mismatch, plus a dangling end. */
function terminalStackEnergy(
  sequence: Uint8Array,
  i: number,
  j: number,
  kelvin: number,
  index: number,
): number {
  const n = sequence.length;
  const entry = entryAt(NN, index) ?? requiredEntry(TERMINAL_MM, index, "terminal mismatch");
  let value = dG(entry[0], entry[1], kelvin);
  if (i > 0 && j === n - 1) {
    const dangling = entryAt(DE, code4(sequence, i - 1, i, -1, j));
    if (dangling !== undefined) {
      value += dG(dangling[0], dangling[1], kelvin);
    }
    return value;
  }
  if (i === 0 && j < n - 1) {
    const dangling = entryAt(DE, code4(sequence, -1, i, j + 1, j));
    if (dangling !== undefined) {
      value += dG(dangling[0], dangling[1], kelvin);
    }
  }
  return value;
}

/**
 * Free energy of a stack, dangling end or terminal mismatch between the two
 * pairs `(i, j)` and `(i1, j1)`. A `-1` index means a dangling side.
 */
function stackEnergy(
  sequence: Uint8Array,
  i: number,
  i1: number,
  j: number,
  j1: number,
  kelvin: number,
): number {
  if (outsideSequence(sequence.length, i, i1, j, j1)) {
    return 0;
  }

  const index = code4(sequence, i, i1, j, j1);
  if (hasDanglingSide(i, i1, j, j1)) {
    return danglingEndEnergy(index, kelvin);
  }
  if (i > 0 && j < sequence.length - 1) {
    return internalMismatchEnergy(index, kelvin);
  }
  return terminalStackEnergy(sequence, i, j, kelvin, index);
}

function hairpinEnergy(sequence: Uint8Array, i: number, j: number, kelvin: number): number {
  if (j - i < 4) {
    return Number.POSITIVE_INFINITY;
  }
  if (partner(sequence[i]!) !== sequence[j]) {
    throw new Error("hairpin: closing bases do not pair");
  }

  const hairpinLength = j - i - 1;
  const index = code4(sequence, i, i + 1, j, j - 1);
  let value = 0;

  const lengthParameter = loopAt(HAIRPIN, hairpinLength);
  if (lengthParameter !== undefined) {
    value += dG(lengthParameter[0], lengthParameter[1], kelvin);
  } else {
    const fallback = loopRequired(HAIRPIN, 30, "hairpin");
    value += jacobsonStockmayer(hairpinLength, 30, dG(fallback[0], fallback[1], kelvin), kelvin);
  }

  if (hairpinLength > 3) {
    const mismatch = entryAt(TERMINAL_MM, index);
    if (mismatch !== undefined) {
      value += dG(mismatch[0], mismatch[1], kelvin);
    }
  }

  if (hairpinLength === 3 && (sequence[i] === A || sequence[j] === A)) {
    value += 0.5;
  }

  return value;
}

function bulgeEnergy(
  sequence: Uint8Array,
  i: number,
  i1: number,
  j: number,
  j1: number,
  kelvin: number,
): number {
  const loopLength = Math.max(i1 - i - 1, j - j1 - 1);
  if (loopLength <= 0) {
    throw new Error("bulge: non-positive loop length");
  }

  const lengthParameter = loopAt(BULGE, loopLength);
  let value =
    lengthParameter !== undefined
      ? dG(lengthParameter[0], lengthParameter[1], kelvin)
      : jacobsonStockmayer(loopLength, 30, dG(...loopRequired(BULGE, 30, "bulge"), kelvin), kelvin);

  if (loopLength === 1) {
    value += stackEnergy(sequence, i, i1, j, j1, kelvin);
  }

  if (sequence[i] === A || sequence[i1] === A || sequence[j] === A || sequence[j1] === A) {
    value += 0.5;
  }

  return value;
}

function internalLoopEnergy(
  sequence: Uint8Array,
  i: number,
  i1: number,
  j: number,
  j1: number,
  kelvin: number,
): number {
  const loopLeft = i1 - i - 1;
  const loopRight = j - j1 - 1;
  const loopLength = loopLeft + loopRight;

  if (loopLeft < 1 || loopRight < 1) {
    throw new Error("internal loop: bad loop size");
  }

  if (loopLeft === 1 && loopRight === 1) {
    const mismatchLeft = stackEnergy(sequence, i, i1, j, j1, kelvin);
    const mismatchRight = stackEnergy(sequence, i1 - 1, i1, j1 + 1, j1, kelvin);
    return mismatchLeft + mismatchRight;
  }

  const lengthParameter = loopAt(INTERNAL, loopLength);
  let value =
    lengthParameter !== undefined
      ? dG(lengthParameter[0], lengthParameter[1], kelvin)
      : jacobsonStockmayer(
          loopLength,
          30,
          dG(...loopRequired(INTERNAL, 30, "internal loop"), kelvin),
          kelvin,
        );

  value += 0.3 * Math.abs(loopLeft - loopRight);

  const first = requiredEntry(
    TERMINAL_MM,
    code4(sequence, i, i + 1, j, j - 1),
    "terminal mismatch",
  );
  value += dG(first[0], first[1], kelvin);

  const second = requiredEntry(
    TERMINAL_MM,
    code4(sequence, i1 - 1, i1, j1 + 1, j1),
    "terminal mismatch",
  );
  value += dG(second[0], second[1], kelvin);

  return value;
}

type Cache = readonly (readonly FoldStruct[])[];

function cacheStruct(cache: Cache, i: number, j: number): FoldStruct {
  const row = cache[i];
  if (row === undefined) {
    throw new Error(`cache row ${String(i)} is out of range`);
  }
  const struct = row[j];
  if (struct === undefined) {
    throw new Error(`cache cell (${String(i)}, ${String(j)}) is out of range`);
  }
  return struct;
}

function addBranch(struct: FoldStruct, branches: Pair[], cache: Cache): void {
  if (!truthy(struct) || struct.ij.length === 0) {
    return;
  }
  if (struct.ij.length === 1) {
    const pair = struct.ij[0];
    if (pair !== undefined) {
      branches.push(pair);
    }
    return;
  }
  for (const pair of struct.ij) {
    addBranch(cacheStruct(cache, pair[0], pair[1]), branches, cache);
  }
}

type BranchKind = "closing" | "outer" | "interior";

interface BranchGeometry {
  readonly left: number;
  readonly right: number;
  readonly kind: BranchKind;
}

/** `branches[index]`, or the invariant violation the model treats as fatal. */
function branchAt(branches: readonly Pair[], index: number): Pair {
  const branch = branches[index];
  if (branch === undefined) {
    throw new Error("multibranch: missing branch");
  }
  return branch;
}

/**
 * Unpaired bases flanking one branch and the case it falls in: the branch is
 * followed by the closing helix, is the outer helix itself, or is interior.
 */
function branchGeometry(
  index: number,
  count: number,
  helix: boolean,
  current: Pair,
  previous: Pair,
  next: Pair,
  outerI: number,
  outerJ: number,
): BranchGeometry {
  if (index === count - 1 && !helix) {
    // The last branch of a non-helical multibranch contributes no dangling end.
    return { left: 0, right: 0, kind: "interior" };
  }
  const [i2, j2] = current;
  const [i3, j3] = next;
  const previousJ = previous[1];
  if (i3 === outerI && j3 === outerJ) {
    return { left: i2 - previousJ - 1, right: j3 - j2 - 1, kind: "closing" };
  }
  if (i2 === outerI && j2 === outerJ) {
    return { left: j2 - previousJ - 1, right: i3 - i2 - 1, kind: "outer" };
  }
  return { left: i2 - previousJ - 1, right: i3 - j2 - 1, kind: "interior" };
}

/** A single 3' unpaired base gets the better of its two possible dangling placements. */
function loneBaseDanglingEnergy(
  sequence: Uint8Array,
  kind: BranchKind,
  current: Pair,
  next: Pair,
  kelvin: number,
): number {
  const [i2, j2] = current;
  if (kind === "outer") {
    return Math.min(
      stackEnergy(sequence, next[0] - 1, next[0], -1, next[1], kelvin),
      stackEnergy(sequence, i2, i2 + 1, j2, -1, kelvin),
    );
  }
  const dangling = stackEnergy(sequence, -1, i2, j2 + 1, j2, kelvin);
  if (kind === "interior") {
    return Math.min(stackEnergy(sequence, i2 - 1, i2, j2 + 1, j2, kelvin), dangling);
  }
  return Math.min(stackEnergy(sequence, next[0], -1, next[1], next[1] - 1, kelvin), dangling);
}

/** The dangling-end energy one branch contributes to the multibranch loop. */
function branchDanglingEnergy(
  sequence: Uint8Array,
  geometry: BranchGeometry,
  current: Pair,
  next: Pair,
  kelvin: number,
): number {
  const [i2, j2] = current;
  if (geometry.left !== 0 && geometry.right !== 0) {
    return stackEnergy(sequence, i2 - 1, i2, j2 + 1, j2, kelvin);
  }
  if (geometry.right === 0) {
    return 0;
  }
  if (geometry.right > 1) {
    // More than one unpaired base: only the base adjacent to the branch dangles
    // on it. The lone-base alternative would double-count a base that belongs to
    // the next branch's own dangling term.
    return geometry.kind === "outer"
      ? stackEnergy(sequence, i2, i2 + 1, j2, -1, kelvin)
      : stackEnergy(sequence, -1, i2, j2 + 1, j2, kelvin);
  }
  return loneBaseDanglingEnergy(sequence, geometry.kind, current, next, kelvin);
}

/**
 * The sum of each branch's own free energy plus its dangling term, and the total
 * unpaired count that sizes the multibranch penalty.
 */
function branchLoopTerms(
  sequence: Uint8Array,
  branches: readonly Pair[],
  outerI: number,
  outerJ: number,
  helix: boolean,
  cache: Cache,
  kelvin: number,
): { readonly unpaired: number; readonly energySum: number } {
  const count = branches.length;
  let unpaired = 0;
  let energySum = 0;
  for (let index = 0; index < count; index += 1) {
    const current = branchAt(branches, index);
    const previous = branchAt(branches, (index + count - 1) % count);
    const next = branchAt(branches, (index + 1) % count);
    const geometry = branchGeometry(index, count, helix, current, previous, next, outerI, outerJ);
    energySum += branchDanglingEnergy(sequence, geometry, current, next, kelvin);
    unpaired += geometry.right;
    const [i2, j2] = current;
    if (i2 !== outerI || j2 !== outerJ) {
      energySum += cacheStruct(cache, i2, j2).e;
    }
  }
  return { unpaired, energySum };
}

function multibranchEnergy(
  sequence: Uint8Array,
  i: number,
  k: number,
  j: number,
  kelvin: number,
  cache: Cache,
  helix: boolean,
): FoldStruct {
  const left = helix ? cacheStruct(cache, i + 1, k) : cacheStruct(cache, i, k);
  const right = helix ? cacheStruct(cache, k + 1, j - 1) : cacheStruct(cache, k + 1, j);
  if (!truthy(left) || !truthy(right)) {
    return NULL_STRUCT;
  }

  const branches: Pair[] = [];
  addBranch(left, branches, cache);
  addBranch(right, branches, cache);
  if (branches.length < 2) {
    return NULL_STRUCT;
  }

  const outerI = i;
  const outerJ = j;
  if (helix) {
    branches.push([outerI, outerJ]);
  }

  const { unpaired, energySum } = branchLoopTerms(
    sequence,
    branches,
    outerI,
    outerJ,
    helix,
    cache,
    kelvin,
  );
  const [a, b, c, d] = RNA_MULTIBRANCH;
  let multibranch = a + b * branches.length + c * unpaired;
  if (unpaired === 0) {
    multibranch = a + d;
  }
  const energy = multibranch + energySum;

  if (helix) {
    branches.pop();
  }

  return { e: energy, tag: "bifurcation", ij: branches };
}

/** The lowest-energy multibranch split over every interior `k`, or `NULL_STRUCT`. */
function bestMultibranchCandidate(
  sequence: Uint8Array,
  i: number,
  j: number,
  kelvin: number,
  wCache: Cache,
  helix: boolean,
): FoldStruct {
  let best = NULL_STRUCT;
  for (let k = i + 1; k < j - 1; k += 1) {
    const candidate = multibranchEnergy(sequence, i, k, j, kelvin, wCache, helix);
    if (truthy(candidate) && candidate.e < best.e) {
      best = candidate;
    }
  }
  return best;
}

function computeW(
  sequence: Uint8Array,
  i: number,
  j: number,
  kelvin: number,
  vIJ: FoldStruct,
  wCache: Cache,
): FoldStruct {
  const w1 = cacheStruct(wCache, i + 1, j);
  const w2 = cacheStruct(wCache, i, j - 1);
  const w3 = vIJ;
  const w4 = bestMultibranchCandidate(sequence, i, j, kelvin, wCache, false);
  return minStruct([w1, w2, w3, w4]);
}

/** A pair already closes an internal mismatch when the inner neighbour stack exists. */
function hasInnerMismatch(sequence: Uint8Array, i1: number, j1: number, known: boolean): boolean {
  return known || entryAt(NN, code4(sequence, i1 - 1, i1, j1 + 1, j1)) !== undefined;
}

/** An internal loop is only modelled when neither flanking mismatch is known. */
function internalLoopOrNone(
  sequence: Uint8Array,
  i: number,
  i1: number,
  j: number,
  j1: number,
  kelvin: number,
  knownInnerMismatch: boolean,
): number | undefined {
  if (hasInnerMismatch(sequence, i1, j1, knownInnerMismatch)) {
    return undefined;
  }
  return internalLoopEnergy(sequence, i, i1, j, j1, kelvin);
}

/** The loop energy for one nested pair, or `undefined` when the geometry is no loop. */
function nestedPairEnergy(
  sequence: Uint8Array,
  i: number,
  i1: number,
  j: number,
  j1: number,
  kelvin: number,
  knownInnerMismatch: boolean,
): number | undefined {
  if (i1 === i + 1 && j1 === j - 1) {
    return stackEnergy(sequence, i, i1, j, j1, kelvin);
  }
  const bulgeLeft = i1 > i + 1;
  const bulgeRight = j1 < j - 1;
  if (bulgeLeft && bulgeRight) {
    return internalLoopOrNone(sequence, i, i1, j, j1, kelvin, knownInnerMismatch);
  }
  if (bulgeLeft || bulgeRight) {
    return bulgeEnergy(sequence, i, i1, j, j1, kelvin);
  }
  return undefined;
}

/** The best `(energy, i1, j1)` nested pair of `(i, j)`, or `undefined` if none exists. */
function bestNestedPair(
  sequence: Uint8Array,
  i: number,
  j: number,
  kelvin: number,
  vCache: Cache,
  knownInnerMismatch: boolean,
): readonly [energy: number, i1: number, j1: number] | undefined {
  let best: readonly [energy: number, i1: number, j1: number] | undefined;
  for (let i1 = i + 1; i1 < j - 4; i1 += 1) {
    for (let j1 = i1 + 4; j1 < j; j1 += 1) {
      if (partner(sequence[i1]!) !== sequence[j1]) {
        continue;
      }
      const value = nestedPairEnergy(sequence, i, i1, j, j1, kelvin, knownInnerMismatch);
      if (value === undefined) {
        continue;
      }
      const total = value + cacheStruct(vCache, i1, j1).e;
      const current = best?.[0] ?? Number.POSITIVE_INFINITY;
      if (total !== Number.NEGATIVE_INFINITY && total < current) {
        best = [total, i1, j1];
      }
    }
  }
  return best;
}

/** An outer pair is isolated when neither flanking base is paired to it. */
function hasIsolatedOuterPair(sequence: Uint8Array, i: number, j: number): boolean {
  if (i === 0 || j === sequence.length - 1) {
    // No outer neighbour exists, so the pair counts as isolated, as in seqfold.
    return true;
  }
  return partner(sequence[i - 1]!) !== sequence[j + 1];
}

/** A multibranch is considered unless the isolated outer pair already closes the loop. */
function considersMultibranch(
  sequence: Uint8Array,
  i: number,
  j: number,
  isolatedOuter: boolean,
): boolean {
  return !isolatedOuter || i === 0 || j === sequence.length - 1;
}

function computeV(
  sequence: Uint8Array,
  i: number,
  j: number,
  kelvin: number,
  vCache: Cache,
  wCache: Cache,
): FoldStruct {
  if (partner(sequence[i]!) !== sequence[j]) {
    return NULL_STRUCT;
  }

  const isolatedOuter = hasIsolatedOuterPair(sequence, i, j);
  const isolatedInner = partner(sequence[i + 1]!) !== sequence[j - 1];
  if (isolatedOuter && isolatedInner) {
    return { e: 1600.0, tag: "none", ij: [] };
  }

  const hairpin = hairpinEnergy(sequence, i, j, kelvin);
  const e1: FoldStruct = { e: hairpin, tag: "hairpin", ij: [] };
  if (j - i === 4) {
    return e1;
  }

  let e2: FoldStruct = NULL_STRUCT;
  if (j >= 4) {
    const knownInnerMismatch = entryAt(NN, code4(sequence, i, i + 1, j, j - 1)) !== undefined;
    const best = bestNestedPair(sequence, i, j, kelvin, vCache, knownInnerMismatch);
    if (best !== undefined) {
      e2 = { e: best[0], tag: "pair", ij: [[best[1], best[2]]] };
    }
  }

  const e3 = considersMultibranch(sequence, i, j, isolatedOuter)
    ? bestMultibranchCandidate(sequence, i, j, kelvin, wCache, true)
    : NULL_STRUCT;

  return minStruct([e1, e2, e3]);
}

function fill(sequence: Uint8Array, kelvin: number): { readonly v: Cache; readonly w: Cache } {
  const n = sequence.length;
  const v: FoldStruct[][] = Array.from({ length: n }, () =>
    new Array<FoldStruct>(n).fill(DEFAULT_STRUCT),
  );
  const w: FoldStruct[][] = Array.from({ length: n }, () =>
    new Array<FoldStruct>(n).fill(DEFAULT_STRUCT),
  );

  for (let span = 0; span < 4; span += 1) {
    if (span >= n) {
      break;
    }
    for (let i = 0; i < n - span; i += 1) {
      w[i]![i + span] = NULL_STRUCT;
    }
  }

  for (let span = 4; span < n; span += 1) {
    for (let i = 0; i < n - span; i += 1) {
      const j = i + span;
      const vCell = computeV(sequence, i, j, kelvin, v, w);
      const wCell = computeW(sequence, i, j, kelvin, vCell, w);
      v[i]![j] = vCell;
      w[i]![j] = wCell;
    }
  }

  return { v, w };
}

/** Add the energy of a structure relative to the next one down the traceback. */
function tracebackEnergy(structs: readonly FoldStruct[]): FoldStruct[] {
  return structs.map((struct, index) => {
    const next = structs[index + 1];
    const correction = index === structs.length - 1 ? 0 : (next?.e ?? 0);
    return { e: pyRound(struct.e - correction, 1), tag: struct.tag, ij: struct.ij };
  });
}

/**
 * Advance the start to the outer end of the run of W cells identical to the
 * original, so a trailing unpaired base does not shift the reported pairs.
 */
function widenAroundOriginal(
  sequence: Uint8Array,
  startI: number,
  startJ: number,
  wCache: Cache,
  original: FoldStruct,
): { readonly i: number; readonly j: number } {
  let i = startI;
  let j = startJ;
  if (original.tag === "hairpin") {
    return { i, j };
  }
  while (i + 1 < sequence.length && sameStruct(cacheStruct(wCache, i + 1, j), original)) {
    i += 1;
  }
  while (j > 0 && sameStruct(cacheStruct(wCache, i, j - 1), original)) {
    j -= 1;
  }
  return { i, j };
}

/** The rows for a bifurcation: the closing row, then each branch unwound in order. */
function bifurcationRows(
  sequence: Uint8Array,
  current: FoldStruct,
  structs: FoldStruct[],
  vCache: Cache,
  wCache: Cache,
): FoldStruct[] {
  let energySum = 0;
  const corrected = tracebackEnergy(structs);
  const branches: FoldStruct[] = [];
  for (const [i1, j1] of current.ij) {
    const sub = traceback(sequence, i1, j1, vCache, wCache);
    const first = sub[0];
    if (first !== undefined && first.ij.length > 0) {
      const pair = first.ij[0];
      if (pair !== undefined) {
        energySum += cacheStruct(wCache, pair[0], pair[1]).e;
      }
      branches.push(...sub);
    }
  }
  const last = corrected[corrected.length - 1];
  if (last !== undefined) {
    corrected[corrected.length - 1] = {
      e: pyRound(last.e - energySum, 1),
      tag: last.tag,
      ij: last.ij,
    };
  }
  corrected.push(...branches);
  return corrected;
}

function traceback(
  sequence: Uint8Array,
  startI: number,
  startJ: number,
  vCache: Cache,
  wCache: Cache,
): FoldStruct[] {
  const original = cacheStruct(wCache, startI, startJ);
  const start = widenAroundOriginal(sequence, startI, startJ, wCache, original);
  let i = start.i;
  let j = start.j;

  const structs: FoldStruct[] = [];
  for (;;) {
    const row = cacheStruct(vCache, i, j);
    const current = original.ij.length > 1 ? original : row;

    structs.push({ e: current.e, tag: current.tag, ij: [[i, j]] });

    if (current.ij.length > 1) {
      return bifurcationRows(sequence, current, structs, vCache, wCache);
    }

    const pair = current.ij[0];
    if (pair === undefined) {
      return tracebackEnergy(structs);
    }
    i = pair[0];
    j = pair[1];
  }
}

/** Dot-bracket rendering, matching seqfold's marker rule. */
export function dotBracket(structs: readonly FoldStruct[], length: number): string {
  const cells = new Array<string>(length).fill(".");
  for (const struct of structs) {
    if (struct.ij.length === 1) {
      const pair = struct.ij[0];
      if (pair !== undefined) {
        cells[pair[0]] = "(";
        cells[pair[1]] = ")";
      }
    }
  }
  return cells.join("");
}

/** Paired positions of a structure, sorted by 5-prime position. */
export function pairPositions(structs: readonly FoldStruct[]): RnaFoldPair[] {
  const pairs: RnaFoldPair[] = [];
  for (const struct of structs) {
    if (struct.ij.length !== 1) {
      continue;
    }
    const pair = struct.ij[0];
    if (pair !== undefined) {
      pairs.push({ i: pair[0], j: pair[1] });
    }
  }
  return pairs.sort((left, right) => left.i - right.i);
}

export interface RnaFoldResult {
  readonly structure: string;
  readonly pairs: readonly RnaFoldPair[];
  readonly energy: number;
}

/**
 * Fold one normalised uppercase ACGU sequence.
 *
 * Pure and deterministic: no I/O, no clock, no randomness and no shared mutable
 * state. The sequence may be empty; lengths below a hairpin return no pairs.
 */
export function foldRnaSequence(sequence: string): RnaFoldResult {
  const n = sequence.length;
  if (n < RNA_FOLD_MIN_LOOP_SPAN + 1) {
    return { structure: ".".repeat(n), pairs: [], energy: 0 };
  }

  const bytes = new Uint8Array(n);
  for (let index = 0; index < n; index += 1) {
    bytes[index] = sequence.charCodeAt(index);
  }

  const kelvin = RNA_FOLD_TEMPERATURE_CELSIUS + ABSOLUTE_ZERO_CELSIUS;
  const { v, w } = fill(bytes, kelvin);
  const structs = traceback(bytes, 0, n - 1, v, w);
  const energy = pyRound(
    structs.reduce((total, struct) => total + struct.e, 0),
    2,
  );

  if (!Number.isFinite(energy)) {
    // seqfold's sentinel for "no structure": the port reports the honest empty
    // structure instead of a -inf energy and a malformed bracket.
    return { structure: ".".repeat(n), pairs: [], energy: 0 };
  }

  return { structure: dotBracket(structs, n), pairs: pairPositions(structs), energy };
}

const RNA_BASES = new Set(["A", "C", "G", "U"]);
const AMBIGUOUS_BASES = new Set(["R", "Y", "S", "W", "K", "M", "B", "D", "H", "V", "N"]);

function normaliseSequence(residues: string): string {
  let normalised = "";
  for (let index = 0; index < residues.length; index += 1) {
    const base = residues.charAt(index).toUpperCase();
    if (RNA_BASES.has(base)) {
      normalised += base;
    } else if (base === "T") {
      // The legacy fold accepts DNA; T is the RNA U in the same position.
      normalised += "U";
    } else if (AMBIGUOUS_BASES.has(base)) {
      throw new ScienceHandlerRejection(
        "science.rna-fold.ambiguous-base",
        `Ambiguous base ${JSON.stringify(base)} at index ${String(index)} cannot be folded; only A, C, G and U are supported`,
        `$.inputs[0].residues[${String(index)}]`,
      );
    } else {
      throw new ScienceHandlerRejection(
        "science.rna-fold.invalid-base",
        `Residue ${JSON.stringify(base)} at index ${String(index)} is not an RNA base`,
        `$.inputs[0].residues[${String(index)}]`,
      );
    }
  }
  return normalised;
}

/**
 * Handler for `rna-fold`: validate one nucleotide input and fold it.
 *
 * Rejections are named before any work: a wrong input count, a protein input,
 * an empty sequence, an ambiguous or invalid base, and a sequence longer than
 * the caller's `maxLength` (itself capped by the contract).
 */
export function runRnaFold(
  parameters: RnaFoldParameters,
  inputs: readonly ScienceSequenceInput[],
): RnaFoldOutput {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.rna-fold.input-count",
      `RNA fold expects exactly one sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      "science.rna-fold.input-count",
      "RNA fold expects exactly one sequence input",
      "$.inputs",
    );
  }
  if (input.molecule === "protein") {
    throw new ScienceHandlerRejection(
      "science.rna-fold.unsupported-molecule",
      `RNA fold requires a nucleotide input, received ${input.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  if (input.residues.length === 0) {
    throw new ScienceHandlerRejection(
      "science.rna-fold.empty-sequence",
      "RNA fold requires at least one base",
      "$.inputs[0].residues",
    );
  }
  if (input.residues.length > RNA_FOLD_MAX_LENGTH) {
    throw new ScienceHandlerRejection(
      "science.rna-fold.sequence-too-long",
      `Sequence length ${String(input.residues.length)} exceeds the contract maximum of ${String(RNA_FOLD_MAX_LENGTH)} bases`,
      "$.inputs[0].residues",
    );
  }
  if (input.residues.length > parameters.maxLength) {
    throw new ScienceHandlerRejection(
      "science.rna-fold.sequence-too-long",
      `Sequence length ${String(input.residues.length)} exceeds the requested maximum of ${String(parameters.maxLength)} bases`,
      "$.inputs[0].residues",
    );
  }

  const normalised = normaliseSequence(input.residues);
  const result = foldRnaSequence(normalised);
  return {
    structure: result.structure,
    pairs: result.pairs,
    energy: result.energy,
  };
}
