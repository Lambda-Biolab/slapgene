/**
 * `restriction-digest`, `enzyme-site-search` and `cloning-digest` contracts.
 *
 * The restriction half and the cloning digest travel together: `cloning-digest`
 * validates its parameters with `restrictionDigestParameters` and its output
 * cuts with `restrictionSite`, so separating them would force two private
 * guards into the public surface. `DigestFragment` carries the explicit
 * cohesive `DnaEnd`s that only the cloning digest publishes.
 */
import type { JsonValue } from "@slapgene/core";

import { SCIENCE_CONTRACT_VERSION, type ScienceOperationSpec } from "../contract.js";
import {
  hasExactKeys,
  isArrayOf,
  isInteger,
  isJsonObject,
  isNonEmptyString,
  isString,
  readKey,
} from "../guards.js";
import { dnaEnd, exact, INPUT_SCHEMA, INTEGER_COORDINATE, type DnaEnd } from "./primitives.js";

export type OverhangKind = "5'" | "3'" | "blunt";
export type EnzymeDefinition = {
  readonly name: string;
  readonly site: string;
  readonly cutFwd: number;
  readonly cutRev: number;
  readonly overhang: OverhangKind;
};
export type RestrictionDigestParameters = { readonly enzymes: readonly EnzymeDefinition[] };
export type RestrictionSite = {
  readonly enzyme: string;
  readonly position: number;
  readonly strand: 1 | -1;
  readonly cut: number;
};
export type RestrictionFragment = {
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly residues: string;
};
export type RestrictionDigestOutput = {
  readonly sites: readonly RestrictionSite[];
  readonly fragments: readonly RestrictionFragment[];
};
/** Host methylation systems modelled by `services/methylation.py`. */
export type MethylationSource = "dam" | "dcm" | "ecoki";
export type EnzymeSiteSearchParameters = {
  readonly enzymes: readonly EnzymeDefinition[];
  readonly methylationSources: readonly MethylationSource[];
};
export type BlockedCut = { readonly enzyme: string; readonly cut: number };
export type EnzymeSiteSearchOutput = {
  readonly sites: readonly RestrictionSite[];
  readonly blockedCuts: readonly BlockedCut[];
};

export type DigestFragment = {
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly residues: string;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
};
export type CloningDigestOutput = {
  readonly topology: "linear" | "circular";
  readonly cuts: readonly RestrictionSite[];
  readonly fragments: readonly DigestFragment[];
};

function enzymeDefinition(value: JsonValue): value is EnzymeDefinition {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["name", "site", "cutFwd", "cutRev", "overhang"])
  ) {
    return false;
  }
  const overhang = readKey(value, "overhang");
  return (
    isNonEmptyString(readKey(value, "name")) &&
    isNonEmptyString(readKey(value, "site")) &&
    isInteger(readKey(value, "cutFwd")) &&
    isInteger(readKey(value, "cutRev")) &&
    (overhang === "5'" || overhang === "3'" || overhang === "blunt")
  );
}

function restrictionDigestParameters(value: JsonValue): value is RestrictionDigestParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["enzymes"])) {
    return false;
  }
  const enzymes = readKey(value, "enzymes");
  return enzymes !== undefined && isArrayOf(enzymes, enzymeDefinition) && enzymes.length > 0;
}

function restrictionSite(value: JsonValue): value is RestrictionSite {
  if (!isJsonObject(value) || !hasExactKeys(value, ["enzyme", "position", "strand", "cut"])) {
    return false;
  }
  const strand = readKey(value, "strand");
  return (
    isNonEmptyString(readKey(value, "enzyme")) &&
    isInteger(readKey(value, "position")) &&
    (strand === 1 || strand === -1) &&
    isInteger(readKey(value, "cut"))
  );
}

function restrictionFragment(value: JsonValue): value is RestrictionFragment {
  if (!isJsonObject(value) || !hasExactKeys(value, ["start", "end", "length", "residues"])) {
    return false;
  }
  return (
    isInteger(readKey(value, "start")) &&
    isInteger(readKey(value, "end")) &&
    isInteger(readKey(value, "length")) &&
    isString(readKey(value, "residues"))
  );
}

function restrictionDigestOutput(value: JsonValue): value is RestrictionDigestOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["sites", "fragments"])) {
    return false;
  }
  const sites = readKey(value, "sites");
  const fragments = readKey(value, "fragments");
  return (
    sites !== undefined &&
    fragments !== undefined &&
    isArrayOf(sites, restrictionSite) &&
    isArrayOf(fragments, restrictionFragment)
  );
}

function methylationSource(value: JsonValue): value is MethylationSource {
  return value === "dam" || value === "dcm" || value === "ecoki";
}

function enzymeSiteSearchParameters(value: JsonValue): value is EnzymeSiteSearchParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["enzymes", "methylationSources"])) {
    return false;
  }
  const enzymes = readKey(value, "enzymes");
  const sources = readKey(value, "methylationSources");
  return (
    enzymes !== undefined &&
    sources !== undefined &&
    isArrayOf(enzymes, enzymeDefinition) &&
    enzymes.length > 0 &&
    isArrayOf(sources, methylationSource)
  );
}

function blockedCut(value: JsonValue): value is BlockedCut {
  if (!isJsonObject(value) || !hasExactKeys(value, ["enzyme", "cut"])) {
    return false;
  }
  return isNonEmptyString(readKey(value, "enzyme")) && isInteger(readKey(value, "cut"));
}

function enzymeSiteSearchOutput(value: JsonValue): value is EnzymeSiteSearchOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["sites", "blockedCuts"])) {
    return false;
  }
  const sites = readKey(value, "sites");
  const blockedCuts = readKey(value, "blockedCuts");
  return (
    sites !== undefined &&
    blockedCuts !== undefined &&
    isArrayOf(sites, restrictionSite) &&
    isArrayOf(blockedCuts, blockedCut)
  );
}

function digestFragment(value: JsonValue): value is DigestFragment {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["start", "end", "length", "residues", "leftEnd", "rightEnd"])
  ) {
    return false;
  }
  const leftEnd = readKey(value, "leftEnd");
  const rightEnd = readKey(value, "rightEnd");
  return (
    isInteger(readKey(value, "start")) &&
    isInteger(readKey(value, "end")) &&
    isInteger(readKey(value, "length")) &&
    isString(readKey(value, "residues")) &&
    leftEnd !== undefined &&
    rightEnd !== undefined &&
    dnaEnd(leftEnd) &&
    dnaEnd(rightEnd)
  );
}

function cloningDigestOutput(value: JsonValue): value is CloningDigestOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["topology", "cuts", "fragments"])) {
    return false;
  }
  const topology = readKey(value, "topology");
  const cuts = readKey(value, "cuts");
  const fragments = readKey(value, "fragments");
  return (
    (topology === "linear" || topology === "circular") &&
    cuts !== undefined &&
    fragments !== undefined &&
    isArrayOf(cuts, restrictionSite) &&
    isArrayOf(fragments, digestFragment)
  );
}

export const restrictionDigestSpec: ScienceOperationSpec<
  RestrictionDigestParameters,
  RestrictionDigestOutput
> = {
  operation: "restriction-digest",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-restriction-digest-v1",
  outputKind: "restriction-digest",
  description: "Restriction sites on both strands and top-strand digest fragments",
  tolerances: [
    exact("$.sites[].position", INTEGER_COORDINATE),
    exact("$.sites[].strand", "Strand is a +1/-1 discriminator, not a quantity."),
    exact("$.sites[].cut", INTEGER_COORDINATE),
    exact("$.fragments[].start", INTEGER_COORDINATE),
    exact("$.fragments[].end", INTEGER_COORDINATE),
    exact("$.fragments[].length", INTEGER_COORDINATE),
  ],
  validateParameters: restrictionDigestParameters,
  validateExpected: restrictionDigestOutput,
};

export const enzymeSiteSearchSpec: ScienceOperationSpec<
  EnzymeSiteSearchParameters,
  EnzymeSiteSearchOutput
> = {
  operation: "enzyme-site-search",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-enzyme-site-search-v1",
  outputKind: "enzyme-site-search",
  description: "Restriction sites on both strands with Dam, Dcm and EcoKI methylation-blocked cuts",
  tolerances: [
    exact("$.sites[].position", INTEGER_COORDINATE),
    exact("$.sites[].strand", "Strand is a +1/-1 discriminator, not a quantity."),
    exact("$.sites[].cut", INTEGER_COORDINATE),
    exact("$.blockedCuts[].cut", INTEGER_COORDINATE),
  ],
  validateParameters: enzymeSiteSearchParameters,
  validateExpected: enzymeSiteSearchOutput,
};

export const cloningDigestSpec: ScienceOperationSpec<
  RestrictionDigestParameters,
  CloningDigestOutput
> = {
  operation: "cloning-digest",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-cloning-digest-v1",
  outputKind: "cloning-digest",
  description:
    "Restriction digest with explicit 5-prime, 3-prime or blunt fragment ends and topology",
  tolerances: [
    exact("$.cuts[].position", INTEGER_COORDINATE),
    exact("$.cuts[].strand", "Strand is a +1/-1 discriminator, not a quantity."),
    exact("$.cuts[].cut", INTEGER_COORDINATE),
    exact("$.fragments[].start", INTEGER_COORDINATE),
    exact("$.fragments[].end", INTEGER_COORDINATE),
    exact("$.fragments[].length", INTEGER_COORDINATE),
  ],
  validateParameters: restrictionDigestParameters,
  validateExpected: cloningDigestOutput,
};
