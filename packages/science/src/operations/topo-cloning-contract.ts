/**
 * `topo-ta-cloning`, `topo-blunt-cloning` and `topo-directional-cloning` contracts.
 *
 * Each TOPO mode takes the same two explicitly prepared linear fragments and
 * publishes circular products under the same shape. The three modes stay
 * separate operations because their physical end rules differ and must never be
 * inferred from terminal letters: TA needs 3'-T vector and 3'-A insert ends
 * with those bases present at the top-strand 3' suffix, blunt needs four blunt
 * ends, and directional needs a 5' vector overhang paired with an insert 5'
 * CACC extension present at the top-strand 5' prefix plus blunt ends at the
 * other join.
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
  isInteger,
  isJsonObject,
  isString,
  readKey,
  type JsonObjectView,
} from "../guards.js";
import { dnaEnd, exact, INPUT_SCHEMA, INTEGER_COORDINATE, type DnaEnd } from "./primitives.js";

/** One explicitly prepared linear fragment with its declared physical ends. */
export type TopoPreparedFragment = {
  readonly residues: string;
  readonly topology: "linear" | "circular";
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
};
/** Parameters shared by every TOPO mode: one vector and one insert. */
type TopoCloningParameters = {
  readonly vector: TopoPreparedFragment;
  readonly insert: TopoPreparedFragment;
};
/** One product source piece: 0 is the vector and 1 the insert. */
type TopoCloningCompositionEntry = {
  readonly fragment: 0 | 1;
  readonly orientation: 1 | -1;
};
/**
 * One validated physical-end join at a 0-based offset in the circular product.
 * `position` is where the right-hand fragment starts (0 is the vector and the
 * vector length is the insert); `leftEnd` and `rightEnd` are the prepared ends
 * the join pairs, read in product order.
 */
export type TopoCloningJunction = {
  readonly position: number;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
};
export type TopoCloningProduct = {
  readonly residues: string;
  readonly length: number;
  readonly topology: "circular";
  readonly circular: true;
  readonly composition: readonly TopoCloningCompositionEntry[];
  readonly junctions: readonly TopoCloningJunction[];
};
type TopoCloningOutput = {
  readonly products: readonly TopoCloningProduct[];
};

export type TopoTaCloningParameters = TopoCloningParameters;
export type TopoTaCloningOutput = TopoCloningOutput;
export type TopoBluntCloningParameters = TopoCloningParameters;
export type TopoBluntCloningOutput = TopoCloningOutput;
export type TopoDirectionalCloningParameters = TopoCloningParameters;
export type TopoDirectionalCloningOutput = TopoCloningOutput;

function topoPreparedFragment(value: JsonValue): value is TopoPreparedFragment {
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

function topoCloningParameters(value: JsonValue): value is TopoCloningParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["vector", "insert"])) {
    return false;
  }
  const vector = readKey(value, "vector");
  const insert = readKey(value, "insert");
  return (
    vector !== undefined &&
    insert !== undefined &&
    topoPreparedFragment(vector) &&
    topoPreparedFragment(insert)
  );
}

function topoCompositionEntry(value: JsonValue): value is TopoCloningCompositionEntry {
  if (!isJsonObject(value) || !hasExactKeys(value, ["fragment", "orientation"])) {
    return false;
  }
  const fragment = readKey(value, "fragment");
  const orientation = readKey(value, "orientation");
  return (fragment === 0 || fragment === 1) && (orientation === 1 || orientation === -1);
}

function topoJunction(value: JsonValue): value is TopoCloningJunction {
  if (!isJsonObject(value) || !hasExactKeys(value, ["position", "leftEnd", "rightEnd"])) {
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
    dnaEnd(rightEnd)
  );
}

function topoProductScalars(value: JsonObjectView): boolean {
  const length = readKey(value, "length");
  return (
    isString(readKey(value, "residues")) &&
    isInteger(length) &&
    length >= 0 &&
    readKey(value, "topology") === "circular" &&
    readKey(value, "circular") === true
  );
}

function topoProductCollections(value: JsonObjectView): boolean {
  const composition = readKey(value, "composition");
  const junctions = readKey(value, "junctions");
  return (
    composition !== undefined &&
    isArrayOf(composition, topoCompositionEntry) &&
    junctions !== undefined &&
    isArrayOf(junctions, topoJunction)
  );
}

function topoProduct(value: JsonValue): value is TopoCloningProduct {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["residues", "length", "topology", "circular", "composition", "junctions"])
  ) {
    return false;
  }
  return topoProductScalars(value) && topoProductCollections(value);
}

function topoCloningOutputOfCount(expected: number) {
  return (value: JsonValue): value is TopoCloningOutput => {
    if (!isJsonObject(value) || !hasExactKeys(value, ["products"])) {
      return false;
    }
    const products = readKey(value, "products");
    return (
      products !== undefined && isArrayOf(products, topoProduct) && products.length === expected
    );
  };
}

const topoTwoProductOutput = topoCloningOutputOfCount(2);
const topoOneProductOutput = topoCloningOutputOfCount(1);

const TOPO_TOLERANCES: readonly ToleranceSpec[] = [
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
    "$.products[].junctions[].position",
    "Junction position is a 0-based coordinate in the circular product string; a one-base shift is a different junction.",
  ),
];

export const topoTaCloningSpec: ScienceOperationSpec<TopoCloningParameters, TopoCloningOutput> = {
  operation: "topo-ta-cloning",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-topo-ta-cloning-v1",
  outputKind: "topo-ta-cloning",
  description:
    "TOPO TA cloning: ligates a prepared linear 3'-T vector and a prepared linear 3'-A insert into the exact circular product in forward and reverse insert orientations, reporting composition and validated physical-end junctions",
  tolerances: TOPO_TOLERANCES,
  validateParameters: topoCloningParameters,
  validateExpected: topoTwoProductOutput,
};

export const topoBluntCloningSpec: ScienceOperationSpec<TopoCloningParameters, TopoCloningOutput> =
  {
    operation: "topo-blunt-cloning",
    version: SCIENCE_CONTRACT_VERSION,
    inputSchema: INPUT_SCHEMA,
    outputSchema: "science-topo-blunt-cloning-v1",
    outputKind: "topo-blunt-cloning",
    description:
      "Blunt TOPO cloning: ligates a prepared linear blunt vector and a prepared linear blunt insert into the exact circular product in forward and reverse insert orientations, reporting composition and validated physical-end junctions",
    tolerances: TOPO_TOLERANCES,
    validateParameters: topoCloningParameters,
    validateExpected: topoTwoProductOutput,
  };

export const topoDirectionalCloningSpec: ScienceOperationSpec<
  TopoCloningParameters,
  TopoCloningOutput
> = {
  operation: "topo-directional-cloning",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-topo-directional-cloning-v1",
  outputKind: "topo-directional-cloning",
  description:
    "Directional TOPO cloning: ligates a prepared linear vector with a 5-prime GGTG overhang and blunt other end to a prepared linear insert with a 5-prime CACC extension and blunt other end in the forward orientation only, reporting composition and validated physical-end junctions",
  tolerances: TOPO_TOLERANCES,
  validateParameters: topoCloningParameters,
  validateExpected: topoOneProductOutput,
};
