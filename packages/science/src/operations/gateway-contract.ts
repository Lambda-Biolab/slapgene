/**
 * Gateway recombination contracts: BP, LR and the combined BP-then-LR workflow.
 *
 * The operation speaks in declared `att` sites rather than terminal sequence
 * guesses. A fragment carries its residues, topology and exactly two ordered
 * site declarations; each declaration gives the site kind and variant, the
 * top-strand orientation, the 0-based half-open span and the 15-bp core span
 * where recombinase strand exchange occurs. `gateway.ts` owns the frozen
 * chemistry and validates every declared span against the residues, while the
 * guards here keep malformed request shapes out of a handler.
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
  isJsonArray,
  isJsonObject,
  isNonEmptyString,
  isString,
  readKey,
} from "../guards.js";
import { exact, INPUT_SCHEMA } from "./primitives.js";

export type GatewayAttKind = "attB" | "attP" | "attL" | "attR";
export type GatewayAttVariant = 1 | 2 | 3 | 4 | 5;
export type GatewayStrand = 1 | -1;
export type GatewayTopology = "linear" | "circular";

/**
 * One declared `att` site on a fragment top strand. `start`/`end` are the
 * half-open site span, `coreStart`/`coreEnd` the half-open 15-bp core span, and
 * `strand` is +1 when the canonical site sequence appears on the fragment's top
 * strand and -1 when its reverse complement appears.
 */
export type GatewaySiteDeclaration = {
  readonly kind: GatewayAttKind;
  readonly variant: GatewayAttVariant;
  readonly strand: GatewayStrand;
  readonly start: number;
  readonly end: number;
  readonly coreStart: number;
  readonly coreEnd: number;
};

/**
 * One substrate molecule for a Gateway reaction. Sites are declared in
 * ascending 0-based start order; the first is the left flank and the second the
 * right flank of the segment the reaction transfers or replaces.
 */
export type GatewayFragment = {
  readonly residues: string;
  readonly topology: GatewayTopology;
  readonly sites: readonly GatewaySiteDeclaration[];
};

export type GatewayBpParameters = {
  readonly donor: GatewayFragment;
  readonly insert: GatewayFragment;
};

export type GatewayLrParameters = {
  readonly destination: GatewayFragment;
  readonly entryClones: readonly GatewayFragment[];
};

type GatewayBpLrFragment = {
  readonly insert: GatewayFragment;
  readonly donor: GatewayFragment;
};

export type GatewayBpLrParameters = {
  readonly fragments: readonly GatewayBpLrFragment[];
  readonly destination: GatewayFragment;
};

/** One annotated `att` site in a product top strand. */
export type GatewayResultSite = {
  readonly kind: GatewayAttKind;
  readonly variant: GatewayAttVariant;
  readonly strand: GatewayStrand;
  readonly start: number;
  readonly end: number;
  readonly coreStart: number;
  readonly coreEnd: number;
};

export type GatewayCompositionRole = "donor" | "insert" | "destination" | "entry";

/**
 * One contiguous interval of a product top strand attributed to one input
 * molecule. `start`/`end` are product coordinates; `sourceStart` is the 0-based
 * coordinate on the contributing molecule's top strand. A circular source arc
 * that crosses product offset 0 is reported as separate intervals in product
 * order.
 */
export type GatewayContribution = {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly orientation: GatewayStrand;
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly sourceStart: number;
};

/**
 * One recombination join in product order. `position` is the 0-based product
 * offset where the right-hand parent's suffix begins (the result site's core
 * end), and the left/right role and index identify the two source molecules
 * whose arms were joined.
 */
export type GatewayJunction = {
  readonly position: number;
  readonly variant: GatewayAttVariant;
  readonly kind: GatewayAttKind;
  readonly strand: GatewayStrand;
  readonly leftRole: GatewayCompositionRole;
  readonly leftIndex: number;
  readonly rightRole: GatewayCompositionRole;
  readonly rightIndex: number;
};

export type GatewayProduct = {
  readonly residues: string;
  readonly length: number;
  readonly topology: GatewayTopology;
  readonly circular: boolean;
  readonly composition: readonly GatewayContribution[];
  readonly sites: readonly GatewayResultSite[];
  readonly junctions: readonly GatewayJunction[];
};

export type GatewayBpOutput = { readonly product: GatewayProduct };
export type GatewayLrOutput = { readonly product: GatewayProduct };
export type GatewayBpLrOutput = {
  readonly entryClones: readonly GatewayProduct[];
  readonly product: GatewayProduct;
};

const ATT_KINDS: readonly GatewayAttKind[] = ["attB", "attP", "attL", "attR"];

function gatewayAttKind(value: JsonValue | undefined): value is GatewayAttKind {
  return typeof value === "string" && (ATT_KINDS as readonly string[]).includes(value);
}

function gatewayVariant(value: JsonValue | undefined): value is GatewayAttVariant {
  return isInteger(value) && value >= 1 && value <= 5;
}

function gatewayStrand(value: JsonValue | undefined): value is GatewayStrand {
  return value === 1 || value === -1;
}

function gatewayTopology(value: JsonValue | undefined): value is GatewayTopology {
  return value === "linear" || value === "circular";
}

function isNonNegativeInteger(value: JsonValue | undefined): value is number {
  return isInteger(value) && value >= 0;
}

function gatewaySiteDeclaration(value: JsonValue): value is GatewaySiteDeclaration {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["kind", "variant", "strand", "start", "end", "coreStart", "coreEnd"])
  ) {
    return false;
  }
  return (
    gatewayAttKind(readKey(value, "kind")) &&
    gatewayVariant(readKey(value, "variant")) &&
    gatewayStrand(readKey(value, "strand")) &&
    isNonNegativeInteger(readKey(value, "start")) &&
    isNonNegativeInteger(readKey(value, "end")) &&
    isNonNegativeInteger(readKey(value, "coreStart")) &&
    isNonNegativeInteger(readKey(value, "coreEnd"))
  );
}

function gatewaySiteDeclarations(value: JsonValue): value is readonly GatewaySiteDeclaration[] {
  return isJsonArray(value) && isArrayOf(value, gatewaySiteDeclaration);
}

function gatewayFragment(value: JsonValue): value is GatewayFragment {
  if (!isJsonObject(value) || !hasExactKeys(value, ["residues", "topology", "sites"])) {
    return false;
  }
  const sites = readKey(value, "sites");
  return (
    isString(readKey(value, "residues")) &&
    gatewayTopology(readKey(value, "topology")) &&
    sites !== undefined &&
    gatewaySiteDeclarations(sites)
  );
}

function gatewayFragments(value: JsonValue): value is readonly GatewayFragment[] {
  return isJsonArray(value) && isArrayOf(value, gatewayFragment);
}

function gatewayBpParameters(value: JsonValue): value is GatewayBpParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["donor", "insert"])) {
    return false;
  }
  const donor = readKey(value, "donor");
  const insert = readKey(value, "insert");
  return (
    donor !== undefined && insert !== undefined && gatewayFragment(donor) && gatewayFragment(insert)
  );
}

function gatewayLrParameters(value: JsonValue): value is GatewayLrParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["destination", "entryClones"])) {
    return false;
  }
  const destination = readKey(value, "destination");
  const entryClones = readKey(value, "entryClones");
  return (
    destination !== undefined &&
    entryClones !== undefined &&
    gatewayFragment(destination) &&
    gatewayFragments(entryClones)
  );
}

function gatewayBpLrFragment(value: JsonValue): value is GatewayBpLrFragment {
  if (!isJsonObject(value) || !hasExactKeys(value, ["insert", "donor"])) {
    return false;
  }
  const insert = readKey(value, "insert");
  const donor = readKey(value, "donor");
  return (
    insert !== undefined && donor !== undefined && gatewayFragment(insert) && gatewayFragment(donor)
  );
}

function gatewayBpLrFragments(value: JsonValue): value is readonly GatewayBpLrFragment[] {
  return isJsonArray(value) && isArrayOf(value, gatewayBpLrFragment);
}

function gatewayBpLrParameters(value: JsonValue): value is GatewayBpLrParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["fragments", "destination"])) {
    return false;
  }
  const destination = readKey(value, "destination");
  const fragments = readKey(value, "fragments");
  return (
    destination !== undefined &&
    fragments !== undefined &&
    gatewayFragment(destination) &&
    gatewayBpLrFragments(fragments)
  );
}

function gatewayResultSite(value: JsonValue): value is GatewayResultSite {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["kind", "variant", "strand", "start", "end", "coreStart", "coreEnd"])
  ) {
    return false;
  }
  return (
    gatewayAttKind(readKey(value, "kind")) &&
    gatewayVariant(readKey(value, "variant")) &&
    gatewayStrand(readKey(value, "strand")) &&
    isNonNegativeInteger(readKey(value, "start")) &&
    isNonNegativeInteger(readKey(value, "end")) &&
    isNonNegativeInteger(readKey(value, "coreStart")) &&
    isNonNegativeInteger(readKey(value, "coreEnd"))
  );
}

const COMPOSITION_ROLES: readonly GatewayCompositionRole[] = [
  "donor",
  "insert",
  "destination",
  "entry",
];

function gatewayCompositionRole(value: JsonValue | undefined): value is GatewayCompositionRole {
  return typeof value === "string" && (COMPOSITION_ROLES as readonly string[]).includes(value);
}

function gatewayContribution(value: JsonValue): value is GatewayContribution {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["role", "index", "orientation", "start", "end", "length", "sourceStart"])
  ) {
    return false;
  }
  return (
    gatewayCompositionRole(readKey(value, "role")) &&
    isNonNegativeInteger(readKey(value, "index")) &&
    gatewayStrand(readKey(value, "orientation")) &&
    isNonNegativeInteger(readKey(value, "start")) &&
    isNonNegativeInteger(readKey(value, "end")) &&
    isNonNegativeInteger(readKey(value, "length")) &&
    isNonNegativeInteger(readKey(value, "sourceStart"))
  );
}

function gatewayJunction(value: JsonValue): value is GatewayJunction {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "position",
      "variant",
      "kind",
      "strand",
      "leftRole",
      "leftIndex",
      "rightRole",
      "rightIndex",
    ])
  ) {
    return false;
  }
  return (
    isNonNegativeInteger(readKey(value, "position")) &&
    gatewayVariant(readKey(value, "variant")) &&
    gatewayAttKind(readKey(value, "kind")) &&
    gatewayStrand(readKey(value, "strand")) &&
    gatewayCompositionRole(readKey(value, "leftRole")) &&
    isNonNegativeInteger(readKey(value, "leftIndex")) &&
    gatewayCompositionRole(readKey(value, "rightRole")) &&
    isNonNegativeInteger(readKey(value, "rightIndex"))
  );
}

function gatewayContributionList(
  value: JsonValue | undefined,
): value is readonly GatewayContribution[] {
  return value !== undefined && isJsonArray(value) && isArrayOf(value, gatewayContribution);
}

function gatewayResultSiteList(
  value: JsonValue | undefined,
): value is readonly GatewayResultSite[] {
  return value !== undefined && isJsonArray(value) && isArrayOf(value, gatewayResultSite);
}

function gatewayJunctionList(value: JsonValue | undefined): value is readonly GatewayJunction[] {
  return value !== undefined && isJsonArray(value) && isArrayOf(value, gatewayJunction);
}

function gatewayProductCollections(value: JsonValue): boolean {
  if (!isJsonObject(value)) {
    return false;
  }
  return (
    gatewayContributionList(readKey(value, "composition")) &&
    gatewayResultSiteList(readKey(value, "sites")) &&
    gatewayJunctionList(readKey(value, "junctions"))
  );
}

function gatewayProduct(value: JsonValue): value is GatewayProduct {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "residues",
      "length",
      "topology",
      "circular",
      "composition",
      "sites",
      "junctions",
    ])
  ) {
    return false;
  }
  const topology = readKey(value, "topology");
  const circular = readKey(value, "circular");
  if (
    !gatewayTopology(topology) ||
    !isBoolean(circular) ||
    circular !== (topology === "circular")
  ) {
    return false;
  }
  if (
    !isNonEmptyString(readKey(value, "residues")) ||
    !isNonNegativeInteger(readKey(value, "length"))
  ) {
    return false;
  }
  return gatewayProductCollections(value);
}

function gatewayProducts(value: JsonValue): value is readonly GatewayProduct[] {
  return isJsonArray(value) && isArrayOf(value, gatewayProduct);
}

function gatewayBpOutput(value: JsonValue): value is GatewayBpOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["product"])) {
    return false;
  }
  const product = readKey(value, "product");
  return product !== undefined && gatewayProduct(product);
}

function gatewayLrOutput(value: JsonValue): value is GatewayLrOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["product"])) {
    return false;
  }
  const product = readKey(value, "product");
  return product !== undefined && gatewayProduct(product);
}

function gatewayBpLrOutput(value: JsonValue): value is GatewayBpLrOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["entryClones", "product"])) {
    return false;
  }
  const entryClones = readKey(value, "entryClones");
  const product = readKey(value, "product");
  return (
    entryClones !== undefined &&
    gatewayProducts(entryClones) &&
    entryClones.length >= 1 &&
    entryClones.length <= 4 &&
    product !== undefined &&
    gatewayProduct(product)
  );
}

function productTolerances(prefix: string): readonly ToleranceSpec[] {
  return [
    exact(
      `${prefix}.length`,
      "Product length is a base count; a one-base difference is a different product.",
    ),
    exact(
      `${prefix}.composition[].index`,
      "0-based source index identifies the contributing input molecule.",
    ),
    exact(
      `${prefix}.composition[].orientation`,
      "Orientation is a +1/-1 discriminator, not a quantity.",
    ),
    exact(
      `${prefix}.composition[].start`,
      "Contribution start is a 0-based product coordinate; a one-base shift is a different border.",
    ),
    exact(
      `${prefix}.composition[].end`,
      "Contribution end is a 0-based half-open product coordinate.",
    ),
    exact(
      `${prefix}.composition[].length`,
      "Contribution length is a base count; a one-base difference moves the border.",
    ),
    exact(
      `${prefix}.composition[].sourceStart`,
      "Source start is a 0-based coordinate on the contributing molecule's top strand.",
    ),
    exact(`${prefix}.sites[].variant`, "Att-site variant is a 1..5 identifier, not a quantity."),
    exact(`${prefix}.sites[].strand`, "Strand is a +1/-1 discriminator, not a quantity."),
    exact(
      `${prefix}.sites[].start`,
      "Result site start is a 0-based product coordinate; a one-base shift is a different site.",
    ),
    exact(`${prefix}.sites[].end`, "Result site end is a 0-based half-open product coordinate."),
    exact(`${prefix}.sites[].coreStart`, "Result site core start is a 0-based product coordinate."),
    exact(
      `${prefix}.sites[].coreEnd`,
      "Result site core end is a 0-based half-open product coordinate.",
    ),
    exact(
      `${prefix}.junctions[].position`,
      "Junction join position is a 0-based product coordinate; a one-base shift is a different join.",
    ),
    exact(
      `${prefix}.junctions[].variant`,
      "Junction variant is a 1..5 identifier, not a quantity.",
    ),
    exact(`${prefix}.junctions[].strand`, "Strand is a +1/-1 discriminator, not a quantity."),
    exact(
      `${prefix}.junctions[].leftIndex`,
      "Left source index identifies the contributing input molecule.",
    ),
    exact(
      `${prefix}.junctions[].rightIndex`,
      "Right source index identifies the contributing input molecule.",
    ),
  ];
}

const BP_TOLERANCES: readonly ToleranceSpec[] = productTolerances("$.product");
const LR_TOLERANCES: readonly ToleranceSpec[] = productTolerances("$.product");
const BP_LR_TOLERANCES: readonly ToleranceSpec[] = [
  ...productTolerances("$.product"),
  ...productTolerances("$.entryClones[]"),
];

export const gatewayBpSpec: ScienceOperationSpec<GatewayBpParameters, GatewayBpOutput> = {
  operation: "gateway-bp",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-gateway-entry-clone-v1",
  outputKind: "gateway-entry-clone",
  description:
    "Gateway BP recombination between a circular attP donor vector and one linear attB fragment with two declared flanking sites: conservative arm exchange around the 15-bp core produces the circular attL/attR entry clone, with exact residues, result sites, composition and junction offsets",
  tolerances: BP_TOLERANCES,
  validateParameters: gatewayBpParameters,
  validateExpected: gatewayBpOutput,
};

export const gatewayLrSpec: ScienceOperationSpec<GatewayLrParameters, GatewayLrOutput> = {
  operation: "gateway-lr",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-gateway-expression-clone-v1",
  outputKind: "gateway-expression-clone",
  description:
    "Gateway LR recombination between one circular attR destination vector and 1 to 4 ordered circular entry clones: conservative arm exchange around variant-specific attL/attR cores produces the circular attB-flanked expression clone, with exact residues, result sites, composition and junction offsets",
  tolerances: LR_TOLERANCES,
  validateParameters: gatewayLrParameters,
  validateExpected: gatewayLrOutput,
};

export const gatewayBpLrSpec: ScienceOperationSpec<GatewayBpLrParameters, GatewayBpLrOutput> = {
  operation: "gateway-bp-lr",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-gateway-bp-lr-v1",
  outputKind: "gateway-bp-lr",
  description:
    "Combined Gateway BP then LR workflow for 1 to 4 ordered attB fragments with their attP donor vectors and one attR destination vector: each BP reaction yields an intermediate entry clone and the ordered LR reaction yields the final attB-flanked expression clone, identical in sequence, result sites and composition to running BP then LR",
  tolerances: BP_LR_TOLERANCES,
  validateParameters: gatewayBpLrParameters,
  validateExpected: gatewayBpLrOutput,
};
