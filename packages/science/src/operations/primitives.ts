/**
 * The shared primitive layer every science operation domain imports.
 *
 * The operation specs are 21 independent declarative domains, and every one of
 * them validates with the same shape guards, quotes the same integer-coordinate
 * tolerance string and describes cohesive ends the same way. Those pieces live
 * here once instead of being copied per domain: the golden tests compare a
 * tolerance table by value, so a duplicated string in two modules passes every
 * test and every mutant, and nothing fails.
 *
 * Nothing here knows a domain. `operations.ts` re-exports `DnaEnd` and
 * `DnaEndKind` because they are public, and the two guards for the generic
 * sequence and empty-parameter outputs take their types from there. That one
 * edge is type-only and erases at build time.
 */
import type { JsonValue } from "@slapgene/core";

import type { ToleranceSpec } from "../contract.js";
import {
  hasExactKeys,
  isFiniteNumber,
  isInteger,
  isJsonObject,
  isString,
  readKey,
  type JsonObjectView,
} from "../guards.js";

export type DnaEndKind = "5'" | "3'" | "blunt";
/** One cohesive (single-strand) end of a DNA fragment, read 5' to 3'. */
export type DnaEnd = { readonly kind: DnaEndKind; readonly sequence: string };

export const INPUT_SCHEMA = "science-sequence-v1";

export function exact(quantity: string, justification: string): ToleranceSpec {
  return { path: quantity, mode: "exact", justification };
}

export const INTEGER_COORDINATE =
  "Integer coordinate or count. A one-base difference is a different biological answer, so exact equality is required.";

export type EmptyParameters = { readonly [key: string]: never };
export type SequenceOutput = { readonly residues: string };

export function sequenceOutput(value: JsonValue): value is SequenceOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["residues"])) {
    return false;
  }
  return isString(readKey(value, "residues"));
}

export function emptyParameters(value: JsonValue): value is EmptyParameters {
  return isJsonObject(value) && Object.keys(value).length === 0;
}

/** A finite number in `[0, 1]`: a fraction, ratio or identity. */
export function isUnitInterval(value: JsonValue | undefined): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 1;
}

/** A finite number that cannot be negative: a mass, count or coefficient. */
export function isNonNegativeNumber(value: JsonValue | undefined): value is number {
  return isFiniteNumber(value) && value >= 0;
}

/** An integer that cannot be negative: an index, coordinate or count. */
export function isNonNegativeInteger(value: JsonValue | undefined): value is number {
  return isInteger(value) && value >= 0;
}

/** A finite percentage in `[0, 100]`. */
export function isPercent(value: JsonValue | undefined): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 100;
}

/** A finite number greater than zero: a length, mass or weight. */
export function isPositiveNumber(value: JsonValue | undefined): value is number {
  return isFiniteNumber(value) && value > 0;
}

/** A pH in `[0, 14]`. */
export function isPhLike(value: JsonValue | undefined): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 14;
}

/** Every named key is absent, or passes `guard`. */
export function absentOr(
  object: JsonObjectView,
  keys: readonly string[],
  guard: (entry: JsonValue) => boolean,
): boolean {
  return keys.every((key) => {
    const entry = readKey(object, key);
    return entry === undefined || guard(entry);
  });
}

/** Every named key holds a value that passes `guard`. */
export function keysAre(
  object: JsonObjectView,
  keys: readonly string[],
  guard: (entry: JsonValue | undefined) => boolean,
): boolean {
  return keys.every((key) => guard(readKey(object, key)));
}

const DNA_OVERHANG = /^[ACGT]+$/;

export function dnaEnd(value: JsonValue): value is DnaEnd {
  if (!isJsonObject(value) || !hasExactKeys(value, ["kind", "sequence"])) {
    return false;
  }
  const kind = readKey(value, "kind");
  const sequence = readKey(value, "sequence");
  if (kind === "blunt") {
    return sequence === "";
  }
  if (kind === "5'" || kind === "3'") {
    return isString(sequence) && DNA_OVERHANG.test(sequence);
  }
  return false;
}
