/**
 * `ta-cloning` contract.
 *
 * One prepared linear T-vector and one prepared linear Taq 3'-A insert are
 * supplied as parameters. Their overhangs are explicit `DnaEnd` metadata and
 * are never inferred from terminal residues: the guard admits every structurally
 * valid end, circular topology and arbitrary string residues so the handler can
 * refuse semantically invalid requests by name (`science.ta-cloning.*`). The
 * handler still requires a right-end 3' overhang base to be present at the end
 * of the prepared top strand, because that base physically protrudes there.
 *
 * The product is the exact circular top-strand concatenation of the prepared
 * residues, with the insert reported in both non-directional orientations in
 * deterministic forward-then-reverse order. Coordinates are 0-based on that
 * circular product string, which starts at the vector's prepared 5' base.
 */
import type { JsonValue } from "@slapgene/core";

import {
  SCIENCE_CONTRACT_VERSION,
  type ScienceOperationSpec,
  type ToleranceSpec,
} from "../contract.js";
import {
  hasExactKeys,
  isArrayOf,
  isBoolean,
  isInteger,
  isJsonObject,
  isString,
  readKey,
} from "../guards.js";
import { dnaEnd, exact, INPUT_SCHEMA, INTEGER_COORDINATE, type DnaEnd } from "./primitives.js";

/** One prepared linear DNA substrate with its explicit physical ends. */
export type TaCloningSubstrate = {
  /**
   * Prepared top-strand residues, 5'->3'; includes any prepared terminal bases,
   * so a right-end 3' overhang base appears at the end of this string.
   */
  readonly residues: string;
  /** The guard admits circular so the handler can refuse a raw circular molecule by name. */
  readonly topology: "linear" | "circular";
  /** Physical left end as prepared, 5'->3' on the protruding strand. */
  readonly leftEnd: DnaEnd;
  /** Physical right end as prepared, 5'->3' on the protruding strand. */
  readonly rightEnd: DnaEnd;
};

export type TaCloningParameters = {
  readonly vector: TaCloningSubstrate;
  readonly insert: TaCloningSubstrate;
};

/** One source piece in product order. */
type TaCloningCompositionEntry = {
  /** 0 is the vector and 1 the insert. */
  readonly fragment: 0 | 1;
  /** `1` reads the substrate as prepared; `-1` is its reverse complement. */
  readonly orientation: 1 | -1;
};

/**
 * One ligated join of the circular product.
 *
 * `offset` is the 0-based index in `TaCloningProduct.residues` of the first base
 * after the join: `vector.length` for the vector-to-insert join and `0` for the
 * closing insert-to-vector join, which wraps past the last product base.
 * `leftEnd` is the right physical end of the fragment left of the join and
 * `rightEnd` is the left physical end of the fragment right of it.
 */
export type TaCloningJunction = {
  readonly offset: number;
  readonly leftFragment: 0 | 1;
  readonly rightFragment: 0 | 1;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
  /** True only for the closing join from the insert back to the vector. */
  readonly closing: boolean;
};

export type TaCloningProduct = {
  readonly residues: string;
  readonly length: number;
  readonly topology: "circular";
  readonly circular: boolean;
  readonly composition: readonly TaCloningCompositionEntry[];
  readonly junctions: readonly TaCloningJunction[];
};

export type TaCloningOutput = {
  /** Two candidates in deterministic order: insert forward (+1), then reverse (-1). */
  readonly products: readonly TaCloningProduct[];
};

function taCloningSubstrate(value: JsonValue): value is TaCloningSubstrate {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["residues", "topology", "leftEnd", "rightEnd"])
  ) {
    return false;
  }
  const topology = readKey(value, "topology");
  const leftEnd = readKey(value, "leftEnd");
  const rightEnd = readKey(value, "rightEnd");
  return (
    isString(readKey(value, "residues")) &&
    (topology === "linear" || topology === "circular") &&
    leftEnd !== undefined &&
    rightEnd !== undefined &&
    dnaEnd(leftEnd) &&
    dnaEnd(rightEnd)
  );
}

function taCloningParameters(value: JsonValue): value is TaCloningParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["vector", "insert"])) {
    return false;
  }
  const vector = readKey(value, "vector");
  const insert = readKey(value, "insert");
  return (
    vector !== undefined &&
    insert !== undefined &&
    taCloningSubstrate(vector) &&
    taCloningSubstrate(insert)
  );
}

function taCloningCompositionEntry(value: JsonValue): value is TaCloningCompositionEntry {
  if (!isJsonObject(value) || !hasExactKeys(value, ["fragment", "orientation"])) {
    return false;
  }
  const fragment = readKey(value, "fragment");
  const orientation = readKey(value, "orientation");
  return (fragment === 0 || fragment === 1) && (orientation === 1 || orientation === -1);
}

function isFragmentIndex(value: JsonValue | undefined): value is 0 | 1 {
  return value === 0 || value === 1;
}

function isNonNegativeInteger(value: JsonValue | undefined): value is number {
  return isInteger(value) && value >= 0;
}

function isEndValue(value: JsonValue | undefined): value is DnaEnd {
  return value !== undefined && dnaEnd(value);
}

function taCloningJunction(value: JsonValue): value is TaCloningJunction {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "offset",
      "leftFragment",
      "rightFragment",
      "leftEnd",
      "rightEnd",
      "closing",
    ])
  ) {
    return false;
  }
  return (
    isNonNegativeInteger(readKey(value, "offset")) &&
    isFragmentIndex(readKey(value, "leftFragment")) &&
    isFragmentIndex(readKey(value, "rightFragment")) &&
    isEndValue(readKey(value, "leftEnd")) &&
    isEndValue(readKey(value, "rightEnd")) &&
    isBoolean(readKey(value, "closing"))
  );
}

function taCloningProduct(value: JsonValue): value is TaCloningProduct {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["residues", "length", "topology", "circular", "composition", "junctions"])
  ) {
    return false;
  }
  const composition = readKey(value, "composition");
  const junctions = readKey(value, "junctions");
  return (
    isString(readKey(value, "residues")) &&
    isNonNegativeInteger(readKey(value, "length")) &&
    readKey(value, "topology") === "circular" &&
    readKey(value, "circular") === true &&
    composition !== undefined &&
    isArrayOf(composition, taCloningCompositionEntry) &&
    junctions !== undefined &&
    isArrayOf(junctions, taCloningJunction)
  );
}

function taCloningOutput(value: JsonValue): value is TaCloningOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["products"])) {
    return false;
  }
  const products = readKey(value, "products");
  return products !== undefined && isArrayOf(products, taCloningProduct) && products.length === 2;
}

const TA_CLONING_TOLERANCES: readonly ToleranceSpec[] = [
  exact("$.products[].length", INTEGER_COORDINATE),
  exact(
    "$.products[].composition[].fragment",
    "0-based substrate index: 0 is the vector and 1 the insert. A different index is a different composition.",
  ),
  exact(
    "$.products[].composition[].orientation",
    "Strand is a +1/-1 discriminator, not a quantity.",
  ),
  exact(
    "$.products[].junctions[].offset",
    "Junction offset is a 0-based index in the circular product string of the first base after the join; a one-base shift is a different junction.",
  ),
  exact(
    "$.products[].junctions[].leftFragment",
    "0-based substrate index of the fragment left of the join: 0 is the vector and 1 the insert.",
  ),
  exact(
    "$.products[].junctions[].rightFragment",
    "0-based substrate index of the fragment right of the join: 0 is the vector and 1 the insert.",
  ),
];

export const taCloningSpec: ScienceOperationSpec<TaCloningParameters, TaCloningOutput> = {
  operation: "ta-cloning",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-ta-cloning-v1",
  outputKind: "ta-cloning",
  description:
    "TA cloning of one prepared Taq 3'-A insert into one prepared linear 3'-T vector, reporting the exact circular product for both non-directional insert orientations with junction offsets and validated physical ends; it adds no bases, trims nothing and predicts no homology, Tm or overlap",
  tolerances: TA_CLONING_TOLERANCES,
  validateParameters: taCloningParameters,
  validateExpected: taCloningOutput,
};
