/**
 * Shared primer annealing search, anchored at the primer's 3' end by default.
 *
 * A primer's 5' end may carry bases that do not occur in the template (a
 * restriction site, a codon, a short feature). The portion that anneals is the
 * longest 3'-terminal region of the primer that occurs on one template strand.
 * `pcr.ts` applies that rule once per primer to build an amplicon; the Add Primer
 * analysis publishes every candidate site instead, so the search lives here and
 * both callers share it.
 *
 * `anchoring: "5-prime"` mirrors that rule. The annealed region is then the
 * primer's longest 5'-terminal prefix that occurs on a template strand and the
 * nonannealing portion is the 3' suffix, as when a primer's 3' end carries a
 * non-template tail. Absent anchoring means `3-prime`, so every existing caller
 * keeps the PCR rule unchanged.
 *
 * Conventions:
 * - The full primer is the only primer input, 5' to 3', including any 5'
 *   extension. The template is the top strand, 5' to 3'.
 * - `strand` is the template strand the primer reads: `1` for the top strand and
 *   `-1` for the bottom strand. A `1` site searches the primer as written; a `-1`
 *   site searches its reverse complement, exactly as `pcr.ts` always has.
 * - `start`/`end` are 0-based half-open coordinates of the annealed footprint on
 *   the top strand. On a circular template `end < start` means the footprint
 *   crosses the origin; both bounds otherwise stay in `[0, size]`.
 * - Sites are keyed by the template base paired with the primer's anchored base
 *   (the 3'-terminal base, or the 5'-terminal base when `anchoring` is
 *   `5-prime`), not by the footprint start. For a forward 3'-anchored primer the
 *   3' end is the footprint's right edge and the footprint grows leftwards as
 *   more bases anneal; for a reverse primer the 3' end is the footprint's left
 *   edge. Keying on the anchored base is what makes each reported length the
 *   maximal anneal at that placement instead of a shorter suffix of a longer one.
 * - Lengths are independent per site: two loci can anneal 19 and 17 bases, and
 *   both are reported. This is the per-site result PCR deliberately does not
 *   publish, because PCR keeps only the globally longest suffix.
 * - `exact` reproduces the PCR search bit for bit. `iupac` treats the primer as
 *   an IUPAC pattern and the template as plain bases, the same rule as
 *   `primer-binding-sites`. The caller selects the mode; there is no default.
 * - `mismatchPolicy` is a separate axis from the base alphabet. `exact` (the
 *   default) is the literal search. `single-isolated` admits exactly one unpaired
 *   base strictly inside the anchored annealed region: the anchored terminal base
 *   must pair, the region's far edge (the edge opposite the anchor) must pair (so
 *   an extension base is never counted as a mismatch), and the unpaired base must
 *   have paired bases on both sides. Two unpaired bases, a mismatched anchor and a
 *   mismatch at the region's far edge are all inadmissible. A tolerant site
 *   publishes its unpaired bases in `mismatches`; an exact site carries none.
 * - The result order is deterministic: start ascending, then top before bottom,
 *   then the shorter footprint first.
 */
import { iupacOccurrences, occurrences, reverseComplement } from "./dna.js";

/** The template strand a primer reads: `1` top, `-1` bottom. */
type PrimerAnnealingStrand = 1 | -1;

/** Which strand scans to run: the primer as written, its reverse complement, or both. */
type PrimerAnnealingStrandMode = "forward" | "reverse" | "both";

/**
 * `exact` matches the primer's bases literally, the rule PCR has always used.
 * `iupac` treats the primer as an IUPAC pattern and the template as plain bases.
 */
type PrimerAnnealingMatchMode = "exact" | "iupac";

/**
 * Mismatch tolerance at a candidate placement. `exact` is the literal search
 * every pre-existing caller uses. `single-isolated` admits one unpaired base
 * inside the annealed region, with the anchor and the region's far edge paired.
 */
type PrimerAnnealingMismatchPolicy = "exact" | "single-isolated";

/**
 * Which end of the primer must lie inside the annealed region. `3-prime` is the
 * PCR/Add Primer rule every pre-existing caller uses; `5-prime` anchors the
 * primer's 5' end and lets the 3' end overhang.
 */
type PrimerAnnealingAnchoring = "3-prime" | "5-prime";

/**
 * One unpaired base inside an annealed region. Same shape the frozen
 * `primer-hybridization` contract publishes: `primerIndex` is 0-based over the
 * full primer 5' to 3', `templateIndex` is 0-based on the template top strand,
 * `primerBase` is read in primer orientation and `templateBase` on the top
 * strand, so a bottom-strand site is not complemented in these two fields.
 */
export interface PrimerAnnealingMismatch {
  readonly primerIndex: number;
  readonly templateIndex: number;
  readonly primerBase: string;
  readonly templateBase: string;
}

interface PrimerAnnealingRequest {
  /** The full synthesized primer, 5' to 3', including any 5' extension. */
  readonly primer: string;
  /** The template top strand, 5' to 3'. */
  readonly template: string;
  readonly topology: "linear" | "circular";
  readonly strands: PrimerAnnealingStrandMode;
  /**
   * Shortest 3'-anchored match a site may have, in bases. Required on purpose:
   * PCR's 13-base floor is a PCR rule, not a default for every caller.
   */
  readonly minimumAnnealedBases: number;
  readonly matchMode: PrimerAnnealingMatchMode;
  /**
   * Which primer end the annealed region must contain. Absent means `3-prime`,
   * so every existing caller keeps the literal PCR/Add Primer rule.
   */
  readonly anchoring?: PrimerAnnealingAnchoring;
  /**
   * Mismatch tolerance. Absent means `exact`, so every existing caller keeps the
   * literal search. Module-internal: only `primer-hybridization` selects
   * `single-isolated`, and only with `matchMode: "exact"`.
   */
  readonly mismatchPolicy?: PrimerAnnealingMismatchPolicy;
}

/** One qualifying binding site with an anchored annealed region. */
export interface PrimerAnnealingSite {
  readonly strand: PrimerAnnealingStrand;
  /** 0-based start of the annealed footprint on the template top strand. */
  readonly start: number;
  /** 0-based half-open end; `end < start` means a circular origin wrap. */
  readonly end: number;
  /** Bases in the anchored annealed region. */
  readonly annealedLength: number;
  /** Nonannealing bases at the end opposite the anchor. */
  readonly extensionLength: number;
  /**
   * Present only for a 5'-anchored site. A 3'-anchored site omits the property so
   * its published shape stays identical to the pre-existing result.
   */
  readonly anchoring?: "5-prime";
  /**
   * Unpaired bases inside the annealed region, ordered by `primerIndex`. Present
   * only for a mismatched site found by the `single-isolated` policy; an exact
   * search leaves the property absent.
   */
  readonly mismatches?: readonly PrimerAnnealingMismatch[];
}

const STRANDS_BY_MODE: Readonly<
  Record<PrimerAnnealingStrandMode, readonly PrimerAnnealingStrand[]>
> = {
  forward: [1],
  reverse: [-1],
  both: [1, -1],
};

/**
 * The primer's anchored `length`-base region as it reads on the template top
 * strand. For a 3' anchor that is the 3'-terminal region, for a 5' anchor the
 * 5'-terminal region. On the reverse strand the primer's anchored base is
 * complemented, so the pattern is the reverse complement of that region, not a
 * region of the reverse complement.
 */
function anchoringPattern(
  primer: string,
  length: number,
  strand: PrimerAnnealingStrand,
  anchoring: PrimerAnnealingAnchoring,
): string {
  const region =
    anchoring === "5-prime" ? primer.slice(0, length) : primer.slice(primer.length - length);
  return strand === 1 ? region : reverseComplement(region);
}

/** Ascending starts where `pattern` matches, restricted to one turn of a circle. */
function matchingStarts(
  haystack: string,
  pattern: string,
  matchMode: PrimerAnnealingMatchMode,
  size: number,
): readonly number[] {
  const found =
    matchMode === "iupac" ? iupacOccurrences(haystack, pattern) : occurrences(haystack, pattern);
  return found.filter((start) => start < size);
}

/**
 * The top-strand position paired with the primer's anchored base. For a
 * 3'-anchored forward primer that is the footprint's right edge; for a
 * 3'-anchored reverse primer it is the footprint's left edge. A 5'-anchored
 * primer swaps those edges.
 */
function anchoringBase(
  start: number,
  length: number,
  strand: PrimerAnnealingStrand,
  size: number,
  circular: boolean,
  anchoring: PrimerAnnealingAnchoring,
): number {
  const anchor =
    anchoring === "5-prime"
      ? strand === 1
        ? start
        : start + length - 1
      : strand === 1
        ? start + length - 1
        : start;
  return circular && size > 0 ? anchor % size : anchor;
}

/** The half-open site for one placement, with the circular origin folded back. */
function siteOf(
  strand: PrimerAnnealingStrand,
  start: number,
  annealedLength: number,
  primerLength: number,
  size: number,
  circular: boolean,
  anchoring: PrimerAnnealingAnchoring,
): PrimerAnnealingSite {
  const rawEnd = start + annealedLength;
  const site = {
    strand,
    start,
    end: circular && rawEnd > size ? rawEnd - size : rawEnd,
    annealedLength,
    extensionLength: primerLength - annealedLength,
  };
  return anchoring === "5-prime" ? { ...site, anchoring } : site;
}

/**
 * Every site of one strand, longest anneal per anchor placement.
 *
 * Lengths are scanned from the full primer downwards so the first placement
 * recorded for an anchored base is its longest anneal; shorter regions that
 * merely extend a longer footprint are dropped rather than reported as separate
 * sites.
 */
function scanStrand(
  primer: string,
  request: PrimerAnnealingRequest,
  strand: PrimerAnnealingStrand,
): PrimerAnnealingSite[] {
  const { template } = request;
  const size = template.length;
  const circular = request.topology === "circular";
  const anchoring = request.anchoring ?? "3-prime";
  const haystack = circular ? template + template : template;
  const sites = new Map<number, PrimerAnnealingSite>();
  for (
    let length = primer.length;
    length >= request.minimumAnnealedBases && length > 0;
    length -= 1
  ) {
    const pattern = anchoringPattern(primer, length, strand, anchoring);
    for (const start of matchingStarts(haystack, pattern, request.matchMode, size)) {
      const anchor = anchoringBase(start, length, strand, size, circular, anchoring);
      if (!sites.has(anchor)) {
        sites.set(anchor, siteOf(strand, start, length, primer.length, size, circular, anchoring));
      }
    }
  }
  return [...sites.values()];
}

/**
 * The top-strand index one placement reads, or null when a linear template ends
 * first. A circular template wraps every index into `[0, size)`.
 */
function readableTemplateIndex(index: number, size: number, circular: boolean): number | null {
  if (size === 0) {
    return null;
  }
  if (circular) {
    return ((index % size) + size) % size;
  }
  return index >= 0 && index < size ? index : null;
}

/**
 * One base of a candidate placement: the primer base in primer orientation, the
 * top-strand base it would pair with, and whether that pair matches.
 */
interface PlacedRead {
  readonly primerIndex: number;
  readonly templateIndex: number;
  readonly primerBase: string;
  readonly templateBase: string;
  readonly paired: boolean;
}

/** One placement's read `offset` bases in from the anchored end, or null past a linear end. */
function placedRead(
  primer: string,
  template: string,
  anchor: number,
  offset: number,
  strand: PrimerAnnealingStrand,
  circular: boolean,
  anchoring: PrimerAnnealingAnchoring,
): PlacedRead | null {
  const rawTemplateIndex =
    anchoring === "5-prime"
      ? strand === 1
        ? anchor + offset
        : anchor - offset
      : strand === 1
        ? anchor - offset
        : anchor + offset;
  const templateIndex = readableTemplateIndex(rawTemplateIndex, template.length, circular);
  if (templateIndex === null) {
    return null;
  }
  const primerIndex = anchoring === "5-prime" ? offset : primer.length - 1 - offset;
  const primerBase = primer[primerIndex] ?? "";
  const readBase = strand === 1 ? primerBase : reverseComplement(primerBase);
  const templateBase = template[templateIndex] ?? "";
  return {
    primerIndex,
    templateIndex,
    primerBase,
    templateBase,
    paired: readBase === templateBase,
  };
}

/** The region scanned from one anchor before the second unpaired base. */
interface TolerantRegion {
  readonly length: number;
  readonly mismatches: PrimerAnnealingMismatch[];
}

/**
 * Read away from one anchor while at most one unpaired base is seen. The anchor
 * base is already known to pair, so a mismatch at offset 0 is unreachable; a
 * second mismatch ends the region. A lone unpaired base at the region's far edge
 * belongs to the extension, not to an isolated internal mismatch, so it is
 * trimmed back to the paired region.
 */
function tolerantRegion(
  primer: string,
  request: PrimerAnnealingRequest,
  strand: PrimerAnnealingStrand,
  anchor: number,
): TolerantRegion {
  const { template } = request;
  const circular = request.topology === "circular";
  const anchoring = request.anchoring ?? "3-prime";
  const mismatches: PrimerAnnealingMismatch[] = [];
  let length = 0;
  for (let offset = 0; offset < primer.length; offset += 1) {
    const read = placedRead(primer, template, anchor, offset, strand, circular, anchoring);
    if (read === null || (mismatches.length > 0 && !read.paired)) {
      break;
    }
    if (!read.paired) {
      const { primerIndex, templateIndex, primerBase, templateBase } = read;
      mismatches.push({ primerIndex, templateIndex, primerBase, templateBase });
    }
    length = offset + 1;
  }
  const edge = mismatches[0];
  const farEdgeIndex = anchoring === "5-prime" ? length - 1 : primer.length - length;
  if (edge !== undefined && edge.primerIndex === farEdgeIndex) {
    mismatches.length = 0;
    length -= 1;
  }
  return { length, mismatches };
}

/** The site a `single-isolated` anchor publishes, or null when the anneal is too short. */
function tolerantSite(
  primer: string,
  request: PrimerAnnealingRequest,
  strand: PrimerAnnealingStrand,
  anchor: number,
): PrimerAnnealingSite | null {
  const anchoring = request.anchoring ?? "3-prime";
  const { length, mismatches } = tolerantRegion(primer, request, strand, anchor);
  if (length === 0 || length < request.minimumAnnealedBases) {
    return null;
  }
  const size = request.template.length;
  const circular = request.topology === "circular";
  const rawStart =
    anchoring === "5-prime"
      ? strand === 1
        ? anchor
        : anchor - length + 1
      : strand === 1
        ? anchor - length + 1
        : anchor;
  const start = circular ? ((rawStart % size) + size) % size : rawStart;
  return {
    ...siteOf(strand, start, length, primer.length, size, circular, anchoring),
    mismatches,
  };
}

/**
 * Every `single-isolated` site of one strand, longest qualifying anneal per
 * anchor.
 *
 * A placement exists only where the primer's anchored terminal base pairs, so a
 * mismatched anchor is never a site. Scanning per anchor gives exactly the
 * exact search's one-site-per-anchor dedupe.
 */
/** The primer base that must pair at its anchored end. */
function anchoredTerminal(primer: string, anchoring: PrimerAnnealingAnchoring): string {
  return anchoring === "5-prime" ? (primer[0] ?? "") : (primer[primer.length - 1] ?? "");
}

function scanTolerantStrand(
  primer: string,
  request: PrimerAnnealingRequest,
  strand: PrimerAnnealingStrand,
): PrimerAnnealingSite[] {
  const { template } = request;
  const size = template.length;
  if (primer.length === 0 || size === 0) {
    return [];
  }
  const anchoring = request.anchoring ?? "3-prime";
  const terminal = anchoredTerminal(primer, anchoring);
  const terminalTemplate = strand === 1 ? terminal : reverseComplement(terminal);
  const sites: PrimerAnnealingSite[] = [];
  for (let anchor = 0; anchor < size; anchor += 1) {
    if (template[anchor] !== terminalTemplate) {
      continue;
    }
    const site = tolerantSite(primer, request, strand, anchor);
    if (site !== null) {
      sites.push(site);
    }
  }
  return sites;
}

function compareSites(left: PrimerAnnealingSite, right: PrimerAnnealingSite): number {
  if (left.start !== right.start) {
    return left.start - right.start;
  }
  if (left.strand !== right.strand) {
    return right.strand - left.strand;
  }
  return left.end - right.end;
}

/**
 * Every qualifying anchored binding site of `request.primer` on
 * `request.template`, in deterministic order.
 *
 * `anchoring` defaults to `3-prime`, the pre-existing rule. A 5'-anchored site
 * publishes `anchoring: "5-prime"`; a 3'-anchored site omits it, so the existing
 * result shape is unchanged.
 *
 * The template is used as given, so its bases must already be uppercase; the
 * primer is normalized to uppercase. A primer at least as long as a circular
 * template is the one case where a single footprint can wrap more than one turn
 * and `end` may exceed `size`; callers that need a bounded span should not ask a
 * circular template for sites longer than the template.
 *
 * `mismatchPolicy` defaults to `exact`, which is the pre-existing literal search
 * unchanged. `single-isolated` is literal matching with one tolerated unpaired
 * base; it is undefined for an IUPAC pattern, so combining the two is rejected
 * rather than answered with a different rule.
 */
export function findPrimerAnnealingSites(
  request: PrimerAnnealingRequest,
): readonly PrimerAnnealingSite[] {
  const primer = request.primer.toUpperCase();
  const mismatchPolicy = request.mismatchPolicy ?? "exact";
  if (mismatchPolicy === "single-isolated" && request.matchMode !== "exact") {
    throw new Error(
      `primer-annealing: single-isolated requires matchMode "exact", received "${request.matchMode}"`,
    );
  }
  const scan = mismatchPolicy === "single-isolated" ? scanTolerantStrand : scanStrand;
  const sites = STRANDS_BY_MODE[request.strands].flatMap((strand) => scan(primer, request, strand));
  return sites.sort(compareSites);
}
