/**
 * `gibson-assembly` and `in-fusion-assembly` contracts.
 *
 * Both operations take the same parameter shape and publish the same product
 * set; only the pydna junction rule differs, so one tolerance table serves both
 * specs. `GoldenGateAssemblyCompositionEntry` in `golden-gate-contract.ts` is
 * this module's `GibsonAssemblyCompositionEntry`, imported from here rather
 * than from `operations.ts`.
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
  isJsonObject,
  isString,
  readKey,
  type JsonObjectView,
} from "../guards.js";
import { exact, INPUT_SCHEMA } from "./primitives.js";

/**
 * One Gibson fragment. `circular` marks a fragment supplied as a closed molecule
 * (for example a plasmid backbone); pydna keeps its origin fixed and may open it
 * through the two overlaps when the product is circular.
 */
export type GibsonAssemblyFragment = {
  readonly residues: string;
  readonly circular?: boolean;
};
/**
 * Parameters of `gibson-assembly`.
 *
 * `fragments` is the complete assembly definition; the request order only fixes
 * the fragment indices used by `composition` and pydna's canonical rotation, not
 * the join order, which the algorithm searches. `overlap` is the minimum
 * terminal homology in bases and defaults to 20, the legacy wrapper's default
 * (pydna's own default is 25). `circular` requests only circular products and
 * defaults to true, the legacy wrapper's default.
 */
export type GibsonAssemblyParameters = {
  readonly fragments: readonly GibsonAssemblyFragment[];
  readonly overlap?: number;
  readonly circular?: boolean;
};
/**
 * One source fragment in product order: the 0-based request index and `1` for
 * the forward strand or `-1` for the reverse complement.
 */
export type GibsonAssemblyCompositionEntry = {
  readonly fragment: number;
  readonly orientation: 1 | -1;
};
/**
 * One fragment's kept contribution to a product.
 *
 * `sourceStart`/`sourceEnd` are the 0-based half-open window of the oriented
 * fragment (the strand `orientation` names) that survives the junction trims,
 * and `productStart`/`productEnd` are the same bases' window on the product.
 * A fragment whose whole length is covered by its incoming and closing overlaps
 * has a zero-length window; it appears in `composition` but contributes no
 * residues, which lets a consumer report the ambiguity instead of guessing.
 */
export type GibsonAssemblyContribution = {
  readonly fragment: number;
  readonly orientation: 1 | -1;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly productStart: number;
  readonly productEnd: number;
};
/**
 * One prepared part's side of a junction: the terminal interval it shares.
 *
 * The interval is 0-based half-open on the *oriented* fragment (the strand
 * `orientation` names): a suffix of the left part and a prefix of the right
 * part. `end <= start` marks a window that continues through that part's origin,
 * which this blunt terminal match does not produce today but the coordinate
 * convention keeps expressible for a circular prepared part.
 */
export type GibsonAssemblyJunctionSide = {
  readonly fragment: number;
  readonly orientation: 1 | -1;
  readonly start: number;
  readonly end: number;
};
/** A 0-based half-open window of the product string. */
export type GibsonAssemblyJunctionWindow = {
  readonly start: number;
  readonly end: number;
};
/**
 * One actual join between two adjacent prepared parts in product order.
 *
 * This is the terminal sequence the two oriented parts really share, not a
 * designed primer tail: a prepared PCR product whose 5' tail is 40 bases can
 * share 80 bases with its neighbour, and `length`/`sequence` report the 80.
 * `closure` marks the circular closing join (the last part back onto the first)
 * and is the last entry of a circular product; a linear product has
 * `composition.length - 1` joins and none is a closure. `productWindows` is
 * where `sequence` sits in `residues`: one window per join, or an empty list
 * when a closing trim shortened the product past that join so the shared bases
 * are not retained. A circular product's closing overlap is trimmed from the
 * end of the concatenation, so the shared bases survive once, at the product's
 * start; the closing join's `productWindows` is `[0, length)` and the upstream
 * flank is the product end.
 *
 * Named `terminalJunctions` rather than `junctions` so it cannot be confused
 * with Golden Gate's `junctions` (cohesive-end overhangs) in the desktop's
 * shared product shape.
 */
export type GibsonAssemblyJunction = {
  readonly left: GibsonAssemblyJunctionSide;
  readonly right: GibsonAssemblyJunctionSide;
  readonly sequence: string;
  readonly length: number;
  readonly closure: boolean;
  readonly productWindows: readonly GibsonAssemblyJunctionWindow[];
};
/**
 * One assembled product. The list is sorted by residues, then linear before
 * circular, then composition; that order is a presentation convention, not
 * pydna's search order, and the first entry is not the legacy `products[0]`.
 * `contributions` is in product order and tiles `residues` exactly, so source
 * annotations are remapped from published spans instead of re-derived.
 * `terminalJunctions` is the actual shared sequence at every join, derived from
 * the same edge lengths the product string comes from.
 */
export type GibsonAssemblyProduct = {
  readonly residues: string;
  readonly circular: boolean;
  readonly composition: readonly GibsonAssemblyCompositionEntry[];
  readonly contributions: readonly GibsonAssemblyContribution[];
  readonly terminalJunctions: readonly GibsonAssemblyJunction[];
};
export type GibsonAssemblyOutput = {
  readonly products: readonly GibsonAssemblyProduct[];
};

export type InFusionAssemblyParameters = GibsonAssemblyParameters;
export type InFusionAssemblyOutput = GibsonAssemblyOutput;

function gibsonAssemblyFragment(value: JsonValue): value is GibsonAssemblyFragment {
  if (!isJsonObject(value) || !hasOnlyKeys(value, ["residues"], ["circular"])) {
    return false;
  }
  const circular = readKey(value, "circular");
  return isString(readKey(value, "residues")) && (circular === undefined || isBoolean(circular));
}

function gibsonAssemblyParameters(value: JsonValue): value is GibsonAssemblyParameters {
  if (!isJsonObject(value) || !hasOnlyKeys(value, ["fragments"], ["overlap", "circular"])) {
    return false;
  }
  const fragments = readKey(value, "fragments");
  const overlap = readKey(value, "overlap");
  const circular = readKey(value, "circular");
  return (
    fragments !== undefined &&
    isArrayOf(fragments, gibsonAssemblyFragment) &&
    (overlap === undefined || isInteger(overlap)) &&
    (circular === undefined || isBoolean(circular))
  );
}

export function gibsonAssemblyCompositionEntry(
  value: JsonValue,
): value is GibsonAssemblyCompositionEntry {
  if (!isJsonObject(value) || !hasExactKeys(value, ["fragment", "orientation"])) {
    return false;
  }
  const orientation = readKey(value, "orientation");
  return isInteger(readKey(value, "fragment")) && (orientation === 1 || orientation === -1);
}

function gibsonAssemblyContribution(value: JsonValue): value is GibsonAssemblyContribution {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "fragment",
      "orientation",
      "sourceStart",
      "sourceEnd",
      "productStart",
      "productEnd",
    ])
  ) {
    return false;
  }
  const orientation = readKey(value, "orientation");
  return (
    isInteger(readKey(value, "fragment")) &&
    (orientation === 1 || orientation === -1) &&
    isInteger(readKey(value, "sourceStart")) &&
    isInteger(readKey(value, "sourceEnd")) &&
    isInteger(readKey(value, "productStart")) &&
    isInteger(readKey(value, "productEnd"))
  );
}

export function gibsonAssemblyJunctionSide(value: JsonValue): value is GibsonAssemblyJunctionSide {
  if (!isJsonObject(value) || !hasExactKeys(value, ["fragment", "orientation", "start", "end"])) {
    return false;
  }
  const orientation = readKey(value, "orientation");
  return (
    isInteger(readKey(value, "fragment")) &&
    (orientation === 1 || orientation === -1) &&
    isInteger(readKey(value, "start")) &&
    isInteger(readKey(value, "end"))
  );
}

function gibsonAssemblyJunctionWindow(value: JsonValue): value is GibsonAssemblyJunctionWindow {
  if (!isJsonObject(value) || !hasExactKeys(value, ["start", "end"])) {
    return false;
  }
  return isInteger(readKey(value, "start")) && isInteger(readKey(value, "end"));
}

function junctionSideAt(value: JsonObjectView, key: "left" | "right"): boolean {
  const side = readKey(value, key);
  return side !== undefined && gibsonAssemblyJunctionSide(side);
}

function junctionWindowsAre(value: JsonObjectView): boolean {
  const productWindows = readKey(value, "productWindows");
  return productWindows !== undefined && isArrayOf(productWindows, gibsonAssemblyJunctionWindow);
}

export function gibsonAssemblyJunction(value: JsonValue): value is GibsonAssemblyJunction {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["left", "right", "sequence", "length", "closure", "productWindows"])
  ) {
    return false;
  }
  return (
    junctionSideAt(value, "left") &&
    junctionSideAt(value, "right") &&
    isString(readKey(value, "sequence")) &&
    isInteger(readKey(value, "length")) &&
    isBoolean(readKey(value, "closure")) &&
    junctionWindowsAre(value)
  );
}

/**
 * A product's junction facts are optional in the guard so a golden fixture
 * written before the field existed still validates: `readGoldenCorpus` must
 * accept the older expectations, while a new output always carries them. The
 * structural comparison in `verify.ts` intentionally reports the added key, so
 * the corpus fixtures are regenerated with the independent derivation.
 */
function gibsonAssemblyProduct(value: JsonValue): value is GibsonAssemblyProduct {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(
      value,
      ["residues", "circular", "composition", "contributions"],
      ["terminalJunctions"],
    )
  ) {
    return false;
  }
  const composition = readKey(value, "composition");
  const contributions = readKey(value, "contributions");
  const terminalJunctions = readKey(value, "terminalJunctions");
  return (
    isString(readKey(value, "residues")) &&
    isBoolean(readKey(value, "circular")) &&
    composition !== undefined &&
    isArrayOf(composition, gibsonAssemblyCompositionEntry) &&
    contributions !== undefined &&
    isArrayOf(contributions, gibsonAssemblyContribution) &&
    (terminalJunctions === undefined || isArrayOf(terminalJunctions, gibsonAssemblyJunction))
  );
}

function gibsonAssemblyOutput(value: JsonValue): value is GibsonAssemblyOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["products"])) {
    return false;
  }
  const products = readKey(value, "products");
  return products !== undefined && isArrayOf(products, gibsonAssemblyProduct);
}

const TERMINAL_ASSEMBLY_TOLERANCES: readonly ToleranceSpec[] = [
  exact(
    "$.products[].composition[].fragment",
    "0-based request fragment index. A one-fragment difference is a different composition, so exact equality is required.",
  ),
  exact(
    "$.products[].composition[].orientation",
    "Strand is a +1/-1 discriminator, not a quantity.",
  ),
  exact(
    "$.products[].contributions[].fragment",
    "The contribution's fragment index must name the same request fragment as composition, so it is exact.",
  ),
  exact(
    "$.products[].contributions[].orientation",
    "Strand is a +1/-1 discriminator, not a quantity.",
  ),
  exact(
    "$.products[].contributions[].sourceStart",
    "0-based source coordinate; pydna trims by whole bases, so any difference is a different product.",
  ),
  exact(
    "$.products[].contributions[].sourceEnd",
    "0-based half-open source coordinate; pydna trims by whole bases, so any difference is a different product.",
  ),
  exact(
    "$.products[].contributions[].productStart",
    "0-based product coordinate; the contribution spans must tile the product exactly.",
  ),
  exact(
    "$.products[].contributions[].productEnd",
    "0-based half-open product coordinate; the contribution spans must tile the product exactly.",
  ),
  exact(
    "$.products[].terminalJunctions[].left.fragment",
    "The junction side names the request fragment the science matched, so it is exact.",
  ),
  exact(
    "$.products[].terminalJunctions[].left.orientation",
    "Strand is a +1/-1 discriminator, not a quantity.",
  ),
  exact(
    "$.products[].terminalJunctions[].left.start",
    "0-based coordinate on the oriented prepared fragment; a one-base difference is a different match.",
  ),
  exact(
    "$.products[].terminalJunctions[].left.end",
    "0-based half-open coordinate on the oriented prepared fragment; a one-base difference is a different match.",
  ),
  exact(
    "$.products[].terminalJunctions[].right.fragment",
    "The junction side names the request fragment the science matched, so it is exact.",
  ),
  exact(
    "$.products[].terminalJunctions[].right.orientation",
    "Strand is a +1/-1 discriminator, not a quantity.",
  ),
  exact(
    "$.products[].terminalJunctions[].right.start",
    "0-based coordinate on the oriented prepared fragment; a one-base difference is a different match.",
  ),
  exact(
    "$.products[].terminalJunctions[].right.end",
    "0-based half-open coordinate on the oriented prepared fragment; a one-base difference is a different match.",
  ),
  exact(
    "$.products[].terminalJunctions[].length",
    "The shared terminal length must equal the published sequence length.",
  ),
  exact(
    "$.products[].terminalJunctions[].productWindows[].start",
    "0-based product coordinate; a window the closing trim pushes outside the product is an empty list.",
  ),
  exact(
    "$.products[].terminalJunctions[].productWindows[].end",
    "0-based half-open product coordinate; a window the closing trim pushes outside the product is an empty list.",
  ),
];

export const gibsonAssemblySpec: ScienceOperationSpec<
  GibsonAssemblyParameters,
  GibsonAssemblyOutput
> = {
  operation: "gibson-assembly",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-gibson-assembly-v1",
  outputKind: "gibson-assembly",
  description:
    "Gibson/NEBuilder HiFi assembly as the whole pydna product set: searches every fragment order and orientation for terminal homology of at least overlap bases, with each product's source composition and no first-product guarantee",
  tolerances: TERMINAL_ASSEMBLY_TOLERANCES,
  validateParameters: gibsonAssemblyParameters,
  validateExpected: gibsonAssemblyOutput,
};

export const inFusionAssemblySpec: ScienceOperationSpec<
  InFusionAssemblyParameters,
  InFusionAssemblyOutput
> = {
  operation: "in-fusion-assembly",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-in-fusion-assembly-v1",
  outputKind: "in-fusion-assembly",
  description:
    "In-Fusion assembly as the whole pydna product set: the same graph search as gibson-assembly with pydna's terminal_overlap(trim_ends=\"3'\") junction rule instead of \"5'\", with each product's source composition and no first-product guarantee",
  tolerances: TERMINAL_ASSEMBLY_TOLERANCES,
  validateParameters: gibsonAssemblyParameters,
  validateExpected: gibsonAssemblyOutput,
};
