/**
 * `silent-site-edit` contract: synonymous substitutions that add or remove a
 * recognition site.
 *
 * The spec below is deliberately absent from `SCIENCE_OPERATION_SPECS`: it has
 * no legacy oracle to derive a corpus expectation from, and the spec's own doc
 * comment records the rest of that decision. Every guard here is reachable only
 * through `silentSiteEditSpec`.
 */
import type { JsonValue } from "@slapgene/core";

import { SCIENCE_CONTRACT_VERSION, type ScienceOperationSpec } from "../contract.js";
import {
  hasExactKeys,
  hasOnlyKeys,
  isArrayOf,
  isInteger,
  isIntegerInRange,
  isJsonObject,
  isNonEmptyString,
  isString,
  readKey,
  type JsonObjectView,
} from "../guards.js";
import {
  absentOr,
  exact,
  INPUT_SCHEMA,
  INTEGER_COORDINATE,
  isNonNegativeInteger,
} from "./primitives.js";

/** The two silent-site workflows: add a recognition site or remove every one. */
export type SilentSiteMode = "create" | "destroy";

/** Changes a request may make when the caller does not choose a bound. */
export const SILENT_SITE_DEFAULT_MAX_CHANGES = 2;
/** Largest substitution count a request may ask for; the search is combinatorial. */
const SILENT_SITE_MAX_CHANGES = 4;

/**
 * Parameters of `silent-site-edit`.
 *
 * The edited molecule travels in the single core DNA sequence input, the same
 * place every other operation reads its residues from. `start`/`end` are the
 * 0-based half-open coding region inside that input; the region's first codon
 * base is `frameStart` (0, 1 or 2) bases into it, so the bases from `start` to
 * `start + frameStart` are kept verbatim and are not codons. The number of bases
 * from the first codon to `end` must be a multiple of three: the handler refuses
 * `science.silent-site.region-not-codon-multiple` by name rather than skipping a
 * trailing base.
 *
 * `enzyme` is a catalog name (`BamHI`) or an explicit IUPAC recognition sequence
 * (`GGATCC`, `CCWGG`); an unknown name is refused by name. `mode` asks for at
 * least one new site occurrence or for every existing occurrence to disappear.
 * `maxChanges` bounds the substituted bases (default
 * `SILENT_SITE_DEFAULT_MAX_CHANGES`) and `codonTable` is the NCBI genetic code
 * used to translate the region and to prove every substitution synonymous
 * (default 1, the standard code).
 */
export type SilentSiteEditParameters = {
  readonly start: number;
  readonly end: number;
  readonly frameStart: 0 | 1 | 2;
  readonly enzyme: string;
  readonly mode: SilentSiteMode;
  readonly maxChanges?: number;
  readonly codonTable?: number;
};

/** The resolved recognition pattern; `site` is IUPAC and uppercased. */
export type SilentSiteEnzyme = { readonly name: string; readonly site: string };

/** One substituted base: 0-based `position` in the input, `from`/`to` are bases. */
export type SilentSiteChange = {
  readonly position: number;
  readonly from: string;
  readonly to: string;
};

/** One recognition-site occurrence: 0-based match start and its strand. */
export type SilentSiteOccurrence = {
  readonly position: number;
  readonly strand: 1 | -1;
};

/**
 * One designed edit.
 *
 * `changes` are the substituted bases in input coordinates, `residues` is the
 * replacement for the request's `[start, end)` region (never the whole input),
 * and the two occurrence lists are the sites this edit adds and removes
 * relative to the input. The lists are present in both modes: a create edit may
 * also remove an existing occurrence, and a destroy edit may create one.
 */
export type SilentSiteCandidate = {
  readonly changes: readonly SilentSiteChange[];
  readonly residues: string;
  readonly createdSites: readonly SilentSiteOccurrence[];
  readonly removedSites: readonly SilentSiteOccurrence[];
};

/**
 * The protein is the region's translation with the requested table, published
 * once so a caller can prove invariance without translating again; every
 * returned candidate reproduces it exactly.
 */
export type SilentSiteEditOutput = {
  readonly protein: string;
  readonly enzyme: SilentSiteEnzyme;
  readonly mode: SilentSiteMode;
  readonly candidates: readonly SilentSiteCandidate[];
};

/**
 * Shape-only validation: the region rules (a positive span, a codon multiple, a
 * frame inside the region) are the handler's own named refusals, so a fixture
 * can record the operation's code instead of the generic engine one.
 */
/** The required region: a non-negative span, a codon frame, an enzyme and a mode. */
function silentSiteEditRegionIs(value: JsonObjectView): boolean {
  const mode = readKey(value, "mode");
  return (
    isNonNegativeInteger(readKey(value, "start")) &&
    isNonNegativeInteger(readKey(value, "end")) &&
    isIntegerInRange(readKey(value, "frameStart"), 0, 2) &&
    isNonEmptyString(readKey(value, "enzyme")) &&
    (mode === "create" || mode === "destroy")
  );
}

function silentSiteEditParameters(value: JsonValue): value is SilentSiteEditParameters {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(
      value,
      ["start", "end", "frameStart", "enzyme", "mode"],
      ["maxChanges", "codonTable"],
    )
  ) {
    return false;
  }
  return (
    silentSiteEditRegionIs(value) &&
    absentOr(value, ["maxChanges"], (entry) =>
      isIntegerInRange(entry, 1, SILENT_SITE_MAX_CHANGES),
    ) &&
    absentOr(value, ["codonTable"], (entry) => isIntegerInRange(entry, 1, 33))
  );
}

function silentSiteEnzyme(value: JsonValue): value is SilentSiteEnzyme {
  if (!isJsonObject(value) || !hasExactKeys(value, ["name", "site"])) {
    return false;
  }
  return isNonEmptyString(readKey(value, "name")) && isNonEmptyString(readKey(value, "site"));
}

function silentSiteChange(value: JsonValue): value is SilentSiteChange {
  if (!isJsonObject(value) || !hasExactKeys(value, ["position", "from", "to"])) {
    return false;
  }
  const from = readKey(value, "from");
  const to = readKey(value, "to");
  return (
    isInteger(readKey(value, "position")) &&
    isString(from) &&
    from.length === 1 &&
    isString(to) &&
    to.length === 1
  );
}

function silentSiteOccurrence(value: JsonValue): value is SilentSiteOccurrence {
  if (!isJsonObject(value) || !hasExactKeys(value, ["position", "strand"])) {
    return false;
  }
  const strand = readKey(value, "strand");
  return isInteger(readKey(value, "position")) && (strand === 1 || strand === -1);
}

function silentSiteCandidate(value: JsonValue): value is SilentSiteCandidate {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["changes", "residues", "createdSites", "removedSites"])
  ) {
    return false;
  }
  const changes = readKey(value, "changes");
  const created = readKey(value, "createdSites");
  const removed = readKey(value, "removedSites");
  return (
    changes !== undefined &&
    isArrayOf(changes, silentSiteChange) &&
    changes.length > 0 &&
    isString(readKey(value, "residues")) &&
    created !== undefined &&
    isArrayOf(created, silentSiteOccurrence) &&
    removed !== undefined &&
    isArrayOf(removed, silentSiteOccurrence)
  );
}

function silentSiteEditOutput(value: JsonValue): value is SilentSiteEditOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["protein", "enzyme", "mode", "candidates"])) {
    return false;
  }
  const enzyme = readKey(value, "enzyme");
  const mode = readKey(value, "mode");
  const candidates = readKey(value, "candidates");
  return (
    isString(readKey(value, "protein")) &&
    enzyme !== undefined &&
    silentSiteEnzyme(enzyme) &&
    (mode === "create" || mode === "destroy") &&
    candidates !== undefined &&
    isArrayOf(candidates, silentSiteCandidate) &&
    candidates.length > 0
  );
}

/**
 * Silent restriction-site engineering: synonymous codon substitutions that add a
 * recognition site or remove every occurrence without changing the translation.
 *
 * This operation is deliberately absent from `SCIENCE_OPERATION_SPECS` below.
 * That array is the golden-corpus registry: `readGoldenCorpus` resolves each
 * fixture's spec through it and the corpus suite requires exactly one fixture per
 * registered operation, while a corpus expectation is by contract the output of a
 * legacy Python oracle. This operation has no legacy implementation to derive an
 * expectation from, so it is exported, registered with the engine and covered by
 * its own behavioural suite instead of being given a fabricated fixture. Add it to
 * the registry in the slice that records a real oracle for it.
 */
export const silentSiteEditSpec: ScienceOperationSpec<
  SilentSiteEditParameters,
  SilentSiteEditOutput
> = {
  operation: "silent-site-edit",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-silent-site-edit-v1",
  outputKind: "silent-site-edit",
  description:
    "Synonymous codon substitutions inside a coding region that create at least one recognition site or remove every occurrence of one, proven to reproduce the region's translation exactly and sorted by substituted-base count then left-to-right position; an unknown enzyme, a non-codon region, a stop introduction and an unattainable edit are refused by name",
  tolerances: [
    exact("$.candidates[].changes[].position", INTEGER_COORDINATE),
    exact("$.candidates[].createdSites[].position", INTEGER_COORDINATE),
    exact(
      "$.candidates[].createdSites[].strand",
      "Strand is a +1/-1 discriminator, not a quantity.",
    ),
    exact("$.candidates[].removedSites[].position", INTEGER_COORDINATE),
    exact(
      "$.candidates[].removedSites[].strand",
      "Strand is a +1/-1 discriminator, not a quantity.",
    ),
  ],
  validateParameters: silentSiteEditParameters,
  validateExpected: silentSiteEditOutput,
};
