/**
 * `gc-cloning` contract.
 *
 * GC cloning uses an explicitly prepared linear vector with 3'-C overhangs and
 * a prepared linear insert with 3'-G overhangs. The chemistry is independent
 * of TA cloning (vector 3'-T, insert 3'-A) and is never inferred from terminal
 * residue letters: both ends of both fragments are declared `DnaEnd` values,
 * every refusal names the exact chemistry mismatch, and a right-end 3'
 * overhang base must be present at the end of the prepared top strand.
 *
 * The contract publishes both circular insert orientations in deterministic
 * order (forward then reverse), the exact prepared-residue concatenation,
 * length, topology/circularity, composition and the validated ends at every
 * join. It carries no homology, Tm or overlap fields.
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
  type JsonObjectView,
} from "../guards.js";
import { dnaEnd, exact, INPUT_SCHEMA, type DnaEnd } from "./primitives.js";

/**
 * One explicitly prepared linear substrate. The residues are the top-strand
 * sequence to concatenate unchanged, including a right-end 3' overhang base on
 * the protruding top strand; `leftEnd`/`rightEnd` are the declared physical
 * ends, read 5' to 3' on the protruding strand.
 */
export type GcCloningFragment = {
  readonly residues: string;
  readonly topology: "linear" | "circular";
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
};
/** Parameters of `gc-cloning`: one prepared linear vector and one insert. */
export type GcCloningParameters = {
  readonly vector: GcCloningFragment;
  readonly insert: GcCloningFragment;
};
/** One source fragment in product order: 0 is the vector, 1 the insert. */
export type GcCloningCompositionEntry = {
  readonly fragment: 0 | 1;
  readonly orientation: 1 | -1;
};
/**
 * One validated join at a 0-based product offset. `position` is the offset of
 * the first residue of the right-hand fragment: 0 for the closing join where
 * the vector starts, and the vector length for the insertion join where the
 * insert starts. `leftEnd` is the right end of the fragment left of the join;
 * `rightEnd` is the left end of the fragment right of the join.
 */
export type GcCloningJunction = {
  readonly position: number;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
  readonly closing: boolean;
};
/** One circular GC cloning product: vector followed by the oriented insert. */
export type GcCloningProduct = {
  readonly residues: string;
  readonly length: number;
  readonly topology: "circular";
  readonly circular: boolean;
  readonly composition: readonly GcCloningCompositionEntry[];
  readonly junctions: readonly GcCloningJunction[];
};
/** Both insert orientation candidates, forward then reverse. */
export type GcCloningOutput = {
  readonly products: readonly GcCloningProduct[];
};

function gcCloningFragment(value: JsonValue): value is GcCloningFragment {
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

function gcCloningParameters(value: JsonValue): value is GcCloningParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["vector", "insert"])) {
    return false;
  }
  const vector = readKey(value, "vector");
  const insert = readKey(value, "insert");
  return (
    vector !== undefined &&
    insert !== undefined &&
    gcCloningFragment(vector) &&
    gcCloningFragment(insert)
  );
}

function gcCloningCompositionEntry(value: JsonValue): value is GcCloningCompositionEntry {
  if (!isJsonObject(value) || !hasExactKeys(value, ["fragment", "orientation"])) {
    return false;
  }
  const fragment = readKey(value, "fragment");
  const orientation = readKey(value, "orientation");
  return (fragment === 0 || fragment === 1) && (orientation === 1 || orientation === -1);
}

function gcCloningJunction(value: JsonValue): value is GcCloningJunction {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["position", "leftEnd", "rightEnd", "closing"])
  ) {
    return false;
  }
  const position = readKey(value, "position");
  const leftEnd = readKey(value, "leftEnd");
  const rightEnd = readKey(value, "rightEnd");
  return (
    isInteger(position) &&
    position >= 0 &&
    leftEnd !== undefined &&
    rightEnd !== undefined &&
    dnaEnd(leftEnd) &&
    dnaEnd(rightEnd) &&
    isBoolean(readKey(value, "closing"))
  );
}

function gcCloningProductScalars(value: JsonObjectView): boolean {
  const length = readKey(value, "length");
  return (
    isString(readKey(value, "residues")) &&
    isInteger(length) &&
    length >= 0 &&
    readKey(value, "topology") === "circular" &&
    readKey(value, "circular") === true
  );
}

function gcCloningProductCollections(value: JsonObjectView): boolean {
  const composition = readKey(value, "composition");
  const junctions = readKey(value, "junctions");
  return (
    composition !== undefined &&
    isArrayOf(composition, gcCloningCompositionEntry) &&
    junctions !== undefined &&
    isArrayOf(junctions, gcCloningJunction)
  );
}

function gcCloningProduct(value: JsonValue): value is GcCloningProduct {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["residues", "length", "topology", "circular", "composition", "junctions"])
  ) {
    return false;
  }
  return gcCloningProductScalars(value) && gcCloningProductCollections(value);
}

function gcCloningOutput(value: JsonValue): value is GcCloningOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["products"])) {
    return false;
  }
  const products = readKey(value, "products");
  return products !== undefined && isArrayOf(products, gcCloningProduct) && products.length === 2;
}

const GC_CLONING_TOLERANCES: readonly ToleranceSpec[] = [
  exact(
    "$.products[].length",
    "Product length is an exact base count; a one-base difference is a different molecule.",
  ),
  exact(
    "$.products[].composition[].fragment",
    "0-based substrate index: 0 is the vector and 1 the insert. A different index is a different composition.",
  ),
  exact(
    "$.products[].composition[].orientation",
    "Strand is a +1/-1 discriminator, not a quantity.",
  ),
  exact(
    "$.products[].junctions[].position",
    "Junction position is a 0-based offset in the circular product string; a one-base shift is a different junction.",
  ),
];

export const gcCloningSpec: ScienceOperationSpec<GcCloningParameters, GcCloningOutput> = {
  operation: "gc-cloning",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-gc-cloning-v1",
  outputKind: "gc-cloning",
  description:
    "GC cloning of an explicitly prepared linear 3'-C vector and 3'-G insert into circular products in both insert orientations, with exact concatenated residues, composition and validated junction ends; it never infers terminal ends from sequence letters",
  tolerances: GC_CLONING_TOLERANCES,
  validateParameters: gcCloningParameters,
  validateExpected: gcCloningOutput,
};
