/**
 * Restriction analysis: sites on both strands, digest fragments and
 * methylation-blocked cuts.
 *
 * `findSites` and `digestFragments` are the legacy `restriction.find_sites` and
 * `restriction.digest` conventions shared with the R5a cloning handler: a
 * forward site reports its top-strand nick, a reverse site mirrors the cut
 * around the recognition site, and a circular fragment may cross the origin.
 *
 * `enzyme-site-search` adds the `services/methylation.py` model. Dam `GATC`, Dcm
 * `CCWGG` and EcoKI `AACNNNNNNGTGC` / `GCACNNNNNNGTT` regions are found with the
 * same IUPAC scan as the legacy service; a cut is blocked when its 0-based
 * position is covered by one of those regions. Blocked cuts are grouped by
 * enzyme in request order, each enzyme's positions ascending, exactly the order
 * of one legacy `methylation_blocked_cutsites` call per enzyme.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { EXCLUDED_ENZYME_RECORDS } from "./enzyme-catalog.generated.js";
import { iupacOccurrences, reverseComplement, sliceRegion } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  BlockedCut,
  EnzymeDefinition,
  EnzymeSiteSearchOutput,
  EnzymeSiteSearchParameters,
  MethylationSource,
  RestrictionDigestOutput,
  RestrictionDigestParameters,
  RestrictionFragment,
  RestrictionSite,
} from "./operations.js";

export interface RestrictionGeometry {
  /** Top-strand nick, in top-strand coordinates. */
  readonly top: number;
  /** Bottom-strand nick, in top-strand coordinates. */
  readonly bottom: number;
}

/**
 * Nick positions of a site, in top-strand coordinates.
 *
 * A forward-strand site uses the enzyme offsets directly. A reverse-strand site
 * is mirrored around the recognition site, which is why the legacy
 * `restriction.find_sites` reports `position + len(site) - cut_rev` as its cut.
 */
export function geometryOf(site: RestrictionSite, enzyme: EnzymeDefinition): RestrictionGeometry {
  const siteLength = enzyme.site.length;
  if (site.strand === 1) {
    return { top: site.position + enzyme.cutFwd, bottom: site.position + enzyme.cutRev };
  }
  return {
    top: site.position + siteLength - enzyme.cutRev,
    bottom: site.position + siteLength - enzyme.cutFwd,
  };
}

export function findSites(
  residues: string,
  enzymes: readonly EnzymeDefinition[],
): readonly RestrictionSite[] {
  const sites: RestrictionSite[] = [];
  for (const enzyme of enzymes) {
    const site = enzyme.site.toUpperCase();
    for (const position of iupacOccurrences(residues, site)) {
      sites.push({
        enzyme: enzyme.name,
        position,
        strand: 1,
        cut: position + enzyme.cutFwd,
      });
    }
    const reverse = reverseComplement(site);
    if (reverse !== site) {
      for (const position of iupacOccurrences(residues, reverse)) {
        sites.push({
          enzyme: enzyme.name,
          position,
          strand: -1,
          cut: position + site.length - enzyme.cutRev,
        });
      }
    }
  }
  return [...sites].sort((left, right) => left.cut - right.cut);
}

export function digestFragments(
  size: number,
  cuts: readonly number[],
  topology: "linear" | "circular",
): readonly { readonly start: number; readonly end: number; readonly length: number }[] {
  if (cuts.length === 0) {
    return [{ start: 0, end: size, length: size }];
  }
  if (topology === "circular") {
    // A Type IIS nick may sit before the origin or one full turn past it, so
    // raw cut values are not guaranteed to be in cyclic order. Reduce each cut
    // to its position on the circle, keep one raw representative per position,
    // then walk the positions in ascending order. Without this, cuts that
    // differ by a multiple of the template size produce duplicated fragments
    // and a fragment total larger than one turn.
    const representatives = new Map<number, number>();
    for (const cut of cuts) {
      const position = ((cut % size) + size) % size;
      if (!representatives.has(position)) {
        representatives.set(position, cut);
      }
    }
    const positions = [...representatives.keys()].sort((left, right) => left - right);
    return positions.map((position, index) => {
      const next = positions[(index + 1) % positions.length] ?? 0;
      const start = representatives.get(position) ?? 0;
      const end = representatives.get(next) ?? 0;
      const length = (((next - position) % size) + size) % size || size;
      return { start, end, length };
    });
  }
  const bounds = [0, ...cuts, size];
  const fragments: { start: number; end: number; length: number }[] = [];
  for (let index = 0; index + 1 < bounds.length; index += 1) {
    const start = bounds[index] ?? 0;
    const end = bounds[index + 1] ?? size;
    fragments.push({ start, end, length: end - start });
  }
  return fragments;
}

interface DigestTemplate {
  readonly residues: string;
  readonly size: number;
  readonly topology: "linear" | "circular";
  readonly circular: boolean;
}

/** IUPAC codes `iupacOccurrences` can match; anything else cannot be scanned. */
const SUPPORTED_SITE_CODES = "ACGTURYSWKMBDHVN";

const DOUBLE_CUT_ENZYME_NAMES: ReadonlyMap<string, string> = new Map(
  EXCLUDED_ENZYME_RECORDS.map((record) => [record.name, record.elucidate] as const),
);

/**
 * Refuse an enzyme the single-cut model cannot represent.
 *
 * Two cases fail closed by name instead of cutting once: the 11 LibreGene
 * `is_cut_twice` records, whose two recognition-adjacent cuts have no
 * `{cutFwd, cutRev}` representation, and any site outside the IUPAC alphabet the
 * shared scanner understands.
 */
function requireRepresentableEnzymes(enzymes: readonly EnzymeDefinition[], prefix: string): void {
  for (const enzyme of enzymes) {
    const doubleCut = DOUBLE_CUT_ENZYME_NAMES.get(enzyme.name);
    if (doubleCut !== undefined) {
      throw new ScienceHandlerRejection(
        `${prefix}.double-cut`,
        `${enzyme.name} cuts twice at two recognition-adjacent positions (${doubleCut}); a single {cutFwd, cutRev} pair cannot represent it`,
        "$.parameters.enzymes",
      );
    }
    for (const code of enzyme.site.toUpperCase()) {
      if (!SUPPORTED_SITE_CODES.includes(code)) {
        throw new ScienceHandlerRejection(
          `${prefix}.unsupported-site`,
          `${enzyme.name} has the recognition site ${JSON.stringify(enzyme.site)}; ${JSON.stringify(code)} is outside the IUPAC alphabet the scanner supports`,
          "$.parameters.enzymes",
        );
      }
    }
  }
}

function requireTemplate(
  inputs: readonly ScienceSequenceInput[],
  prefix: string,
  label: string,
): DigestTemplate {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      `${prefix}.template-count`,
      `${label} expects exactly one template input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const template = inputs[0];
  if (template === undefined) {
    throw new ScienceHandlerRejection(
      `${prefix}.template-count`,
      `${label} expects exactly one template input`,
      "$.inputs",
    );
  }
  if (template.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      `${prefix}.unsupported-molecule`,
      `${label} requires a DNA template, received ${template.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  const residues = template.residues.toUpperCase();
  if (residues.length === 0) {
    throw new ScienceHandlerRejection(
      `${prefix}.empty-template`,
      `${label} requires a non-empty template`,
      "$.inputs[0].residues",
    );
  }
  const topology = template.topology === "circular" ? "circular" : "linear";
  return { residues, size: residues.length, topology, circular: topology === "circular" };
}

export function runRestrictionDigest(
  parameters: RestrictionDigestParameters,
  inputs: readonly ScienceSequenceInput[],
): RestrictionDigestOutput {
  const template = requireTemplate(inputs, "science.digest", "Digest");
  requireRepresentableEnzymes(parameters.enzymes, "science.digest");
  const sites = findSites(template.residues, parameters.enzymes);

  if (!template.circular) {
    for (const site of sites) {
      if (site.cut < 0 || site.cut > template.size) {
        throw new ScienceHandlerRejection(
          "science.digest.cut-out-of-range",
          `The ${site.enzyme} cut at ${String(site.position)} falls outside a linear template of ${String(template.size)} bases`,
          "$.parameters.enzymes",
        );
      }
    }
  }

  const uniqueCuts = [...new Set(sites.map((site) => site.cut))].sort(
    (left, right) => left - right,
  );
  const fragments: RestrictionFragment[] = digestFragments(
    template.size,
    uniqueCuts,
    template.topology,
  ).map((fragment) => ({
    start: fragment.start,
    end: fragment.end,
    length: fragment.length,
    residues: sliceRegion(template.residues, fragment.start, fragment.length, template.circular),
  }));

  return { sites, fragments };
}

const DAM_PATTERN = "GATC";
const DAM_LENGTH = 4;
const DCM_PATTERN = "CCWGG";
const DCM_LENGTH = 5;
const ECOKI_PATTERNS = ["AACNNNNNNGTGC", "GCACNNNNNNGTT"] as const;
const ECOKI_LENGTH = 13;

function coverPositions(
  residues: string,
  pattern: string,
  patternLength: number,
  covered: Set<number>,
): void {
  for (const start of iupacOccurrences(residues, pattern)) {
    for (let offset = 0; offset < patternLength; offset += 1) {
      covered.add(start + offset);
    }
  }
}

export function methylatedPositions(
  residues: string,
  sources: readonly MethylationSource[],
): ReadonlySet<number> {
  const covered = new Set<number>();
  if (sources.includes("dam")) {
    coverPositions(residues, DAM_PATTERN, DAM_LENGTH, covered);
  }
  if (sources.includes("dcm")) {
    coverPositions(residues, DCM_PATTERN, DCM_LENGTH, covered);
  }
  if (sources.includes("ecoki")) {
    for (const pattern of ECOKI_PATTERNS) {
      coverPositions(residues, pattern, ECOKI_LENGTH, covered);
    }
  }
  return covered;
}

/** Methylation blocking follows the legacy palindromic cut listing. */
function requireMethylationSites(parameters: EnzymeSiteSearchParameters): void {
  if (parameters.methylationSources.length === 0) {
    return;
  }
  for (const enzyme of parameters.enzymes) {
    const site = enzyme.site.toUpperCase();
    if (reverseComplement(site) !== site) {
      throw new ScienceHandlerRejection(
        "science.enzyme-search.unsupported-methylation-enzyme",
        `Methylation blocking follows the legacy palindromic cut listing; the non-palindromic site ${JSON.stringify(enzyme.site)} of ${enzyme.name} cannot be modelled`,
        "$.parameters.enzymes",
      );
    }
  }
}

/** A nick the legacy linear search keeps: strictly inside the template. */
function insideNick(nick: number, size: number): boolean {
  return nick > 0 && nick < size;
}

/** The methylated nicks of one enzyme's in-range sites. */
function methylatedCuts(
  enzyme: EnzymeDefinition,
  sites: ReturnType<typeof findSites>,
  size: number,
  methylated: ReadonlySet<number>,
): Set<number> {
  const cuts = new Set<number>();
  for (const site of sites) {
    if (site.enzyme !== enzyme.name) {
      continue;
    }
    const geometry = geometryOf(site, enzyme);
    // Legacy parity: Bio.Restriction's linear search drops a site unless both
    // 0-based nicks satisfy 1 <= nick <= length - 1, and
    // `methylation_blocked_cutsites` always uses that linear search.
    if (!insideNick(geometry.top, size) || !insideNick(geometry.bottom, size)) {
      continue;
    }
    for (const nick of [geometry.top, geometry.bottom]) {
      if (methylated.has(nick)) {
        cuts.add(nick);
      }
    }
  }
  return cuts;
}

/** Every blocked cut, named once per enzyme and position, in cut order. */
function blockedCutsFor(
  enzymes: readonly EnzymeDefinition[],
  sites: ReturnType<typeof findSites>,
  size: number,
  methylated: ReadonlySet<number>,
): BlockedCut[] {
  const blockedCuts: BlockedCut[] = [];
  const seen = new Set<string>();
  for (const enzyme of enzymes) {
    const cuts = [...methylatedCuts(enzyme, sites, size, methylated)].sort(
      (left, right) => left - right,
    );
    for (const cut of cuts) {
      const key = `${enzyme.name}:${String(cut)}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      blockedCuts.push({ enzyme: enzyme.name, cut });
    }
  }
  return blockedCuts;
}

export function runEnzymeSiteSearch(
  parameters: EnzymeSiteSearchParameters,
  inputs: readonly ScienceSequenceInput[],
): EnzymeSiteSearchOutput {
  const template = requireTemplate(inputs, "science.enzyme-search", "Enzyme search");
  requireRepresentableEnzymes(parameters.enzymes, "science.enzyme-search");
  requireMethylationSites(parameters);

  const sites = findSites(template.residues, parameters.enzymes);
  const methylated = methylatedPositions(template.residues, parameters.methylationSources);
  const blockedCuts = blockedCutsFor(parameters.enzymes, sites, template.size, methylated);

  return { sites, blockedCuts };
}
