/**
 * `golden-gate-assembly` contract.
 *
 * The operation reuses the Gibson composition entry as its own: a product is a
 * vector followed by inserts, which is the same `{fragment, orientation}` pair,
 * so both the type and its guard are imported from `gibson-contract.ts` rather
 * than re-declared or reached through `operations.ts`. The enzyme names are a
 * runtime list because the parameter guard rejects an unknown Type IIS enzyme
 * before a handler runs.
 */
import type { JsonValue } from "@slapgene/core";

import {
  SCIENCE_CONTRACT_VERSION,
  type ScienceOperationSpec,
  type ToleranceSpec,
} from "../contract.js";
import {
  hasExactKeys,
  hasOnlyKeys,
  isArrayOf,
  isBoolean,
  isInteger,
  isJsonArray,
  isJsonObject,
  isString,
  readKey,
  type JsonObjectView,
} from "../guards.js";
import {
  gibsonAssemblyCompositionEntry,
  type GibsonAssemblyCompositionEntry,
} from "./gibson-contract.js";
import { absentOr, exact, INPUT_SCHEMA } from "./primitives.js";

/**
 * The Type IIS enzymes the Golden Gate slice understands. The names and cut
 * facts are repeated as a runtime list so the parameter guard can reject an
 * unknown enzyme before a handler runs; `golden-gate.ts` owns the definitions
 * and a test cross-checks them against the full catalog.
 */
export const GOLDEN_GATE_ENZYME_NAMES = [
  "BbsI",
  "BfuAI",
  "BsaI",
  "BsmBI",
  "BspQI",
  "BtgZI",
  "Esp3I",
  "PaqCI",
  "SapI",
] as const;
export type GoldenGateEnzyme = (typeof GOLDEN_GATE_ENZYME_NAMES)[number];
/**
 * One Golden Gate substrate: the residues and the topology they were entered
 * with. The vector is normally circular and every insert linear; the operation
 * refuses a circular insert by name because two sites would define two possible
 * kept pieces.
 */
export type GoldenGateAssemblySequence = {
  readonly residues: string;
  readonly topology: "linear" | "circular";
};
/**
 * One inserted fragment in a multi-fragment Golden Gate assembly. It is a
 * sequence plus the orientation to read it in; a reversed fragment is reverse-
 * complemented whole and re-cut, exactly as the single-insert form's
 * `insertOrientation` does, because reverse-complementing only the kept piece
 * loses the asymmetric one-base spacer.
 */
type GoldenGateAssemblyFragment = GoldenGateAssemblySequence & {
  readonly orientation?: "forward" | "reverse";
};
/**
 * Parameters of `golden-gate-assembly`.
 *
 * The operation assembles one vector and one or more inserts in declared order.
 * `enzyme` defaults to BsaI; the substrates travel in the parameters because
 * the frozen core envelope admits only one `inputs` sequence, and every
 * molecule must carry its own topology. Two mutually exclusive forms exist:
 * the merged single-insert `insert` (with `insertOrientation`, default forward)
 * and the ordered `fragments` list, where each entry carries its own
 * orientation. `circular` defaults to true: a linear product request is refused
 * by name because Golden Gate ligates cohesive ends into a closed circle.
 */
export type GoldenGateAssemblyParameters = {
  readonly enzyme?: GoldenGateEnzyme;
  readonly vector: GoldenGateAssemblySequence;
  /** The single-insert form; mutually exclusive with `fragments`. */
  readonly insert?: GoldenGateAssemblySequence;
  readonly insertOrientation?: "forward" | "reverse";
  /** One or more inserts in declared order; mutually exclusive with `insert`. */
  readonly fragments?: readonly GoldenGateAssemblyFragment[];
  readonly circular?: boolean;
};
/** One source piece in product order: 0 is the vector, then the inserts. */
export type GoldenGateAssemblyCompositionEntry = GibsonAssemblyCompositionEntry;
/**
 * One ligated junction, at a 0-based position in the circular product string.
 * `overhang` is the top-strand sequence contributed at the junction (the
 * enzyme's 4- or 3-base cohesive end).
 */
export type GoldenGateAssemblyJunction = {
  readonly position: number;
  readonly overhang: string;
};
export type GoldenGateAssemblyProduct = {
  readonly residues: string;
  readonly circular: boolean;
  readonly composition: readonly GoldenGateAssemblyCompositionEntry[];
  readonly junctions: readonly GoldenGateAssemblyJunction[];
};
export type GoldenGateAssemblyOutput = {
  readonly products: readonly GoldenGateAssemblyProduct[];
};

function goldenGateAssemblySequence(value: JsonValue): value is GoldenGateAssemblySequence {
  if (!isJsonObject(value) || !hasExactKeys(value, ["residues", "topology"])) {
    return false;
  }
  const topology = readKey(value, "topology");
  return isString(readKey(value, "residues")) && (topology === "linear" || topology === "circular");
}

function goldenGateEnzymeName(value: JsonValue): value is GoldenGateEnzyme {
  return (
    typeof value === "string" && (GOLDEN_GATE_ENZYME_NAMES as readonly string[]).includes(value)
  );
}

function goldenGateAssemblyFragment(value: JsonValue): value is GoldenGateAssemblyFragment {
  if (!isJsonObject(value) || !hasOnlyKeys(value, ["residues", "topology"], ["orientation"])) {
    return false;
  }
  const topology = readKey(value, "topology");
  const orientation = readKey(value, "orientation");
  return (
    isString(readKey(value, "residues")) &&
    (topology === "linear" || topology === "circular") &&
    (orientation === undefined || orientation === "forward" || orientation === "reverse")
  );
}

function goldenGateAssemblyFragments(value: JsonValue): boolean {
  return isJsonArray(value) && isArrayOf(value, goldenGateAssemblyFragment);
}

function goldenGateAssemblyOrientation(value: JsonValue | undefined): boolean {
  return value === "forward" || value === "reverse";
}

/** The optional half of the parameter object; the vector itself is required. */
function goldenGateAssemblyOptionsAre(value: JsonObjectView): boolean {
  return (
    absentOr(value, ["insert"], goldenGateAssemblySequence) &&
    absentOr(value, ["fragments"], goldenGateAssemblyFragments) &&
    absentOr(value, ["enzyme"], goldenGateEnzymeName) &&
    absentOr(value, ["insertOrientation"], goldenGateAssemblyOrientation) &&
    absentOr(value, ["circular"], isBoolean)
  );
}

function goldenGateAssemblyParameters(value: JsonValue): value is GoldenGateAssemblyParameters {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(
      value,
      ["vector"],
      ["insert", "insertOrientation", "fragments", "enzyme", "circular"],
    )
  ) {
    return false;
  }
  const vector = readKey(value, "vector");
  return (
    vector !== undefined &&
    goldenGateAssemblySequence(vector) &&
    goldenGateAssemblyOptionsAre(value)
  );
}

function goldenGateAssemblyJunction(value: JsonValue): value is GoldenGateAssemblyJunction {
  if (!isJsonObject(value) || !hasExactKeys(value, ["position", "overhang"])) {
    return false;
  }
  return isInteger(readKey(value, "position")) && isString(readKey(value, "overhang"));
}

function goldenGateAssemblyProduct(value: JsonValue): value is GoldenGateAssemblyProduct {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["residues", "circular", "composition", "junctions"])
  ) {
    return false;
  }
  const composition = readKey(value, "composition");
  const junctions = readKey(value, "junctions");
  return (
    isString(readKey(value, "residues")) &&
    isBoolean(readKey(value, "circular")) &&
    composition !== undefined &&
    isArrayOf(composition, gibsonAssemblyCompositionEntry) &&
    junctions !== undefined &&
    isArrayOf(junctions, goldenGateAssemblyJunction)
  );
}

function goldenGateAssemblyOutput(value: JsonValue): value is GoldenGateAssemblyOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["products"])) {
    return false;
  }
  const products = readKey(value, "products");
  return products !== undefined && isArrayOf(products, goldenGateAssemblyProduct);
}

const GOLDEN_GATE_TOLERANCES: readonly ToleranceSpec[] = [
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

export const goldenGateAssemblySpec: ScienceOperationSpec<
  GoldenGateAssemblyParameters,
  GoldenGateAssemblyOutput
> = {
  operation: "golden-gate-assembly",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-golden-gate-assembly-v1",
  outputKind: "golden-gate-assembly",
  description:
    "Golden Gate assembly: digests a vector and one or more inserted fragments, each at the two Type IIS recognition sites of the selected enzyme, ligates the complementary cohesive ends of every junction into one circular product in the declared fragment order, and reports the composition and junction overhangs; it predicts no assembly fidelity and designs no primers",
  tolerances: GOLDEN_GATE_TOLERANCES,
  validateParameters: goldenGateAssemblyParameters,
  validateExpected: goldenGateAssemblyOutput,
};
