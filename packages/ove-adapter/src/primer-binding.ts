/**
 * One read-side authority for a core primer's binding site.
 *
 * Core's `Primer` has no first-class binding: `metadata` carries it, and two
 * conventions exist in this repository.
 *
 * 1. `metadata.snapgene.bindingSite` is the convention the SnapGene codec and
 *    the desktop dialog write. `location` is a **0-based inclusive**
 *    `start-end` span on the top strand and `boundStrand` is `"0"` for a
 *    top-strand footprint (forward primer) or `"1"` for a bottom-strand one.
 *    This is the authoritative source for anything the codec imported or the
 *    desktop created.
 * 2. `metadata.binding` is the adapter's older input shape:
 *    `{ start, end, strand }` in core's **0-based half-open** convention with
 *    `strand` `"forward"` or `"reverse"`.
 *
 * The projection and any other adapter read path must call
 * `resolvePrimerBinding` instead of re-implementing either convention.
 *
 * ## Healing a stale record
 *
 * Core edits shift and clip features and translations, but they never touch a
 * primer's stored binding: the contract says binding coordinates are derived
 * data. Insert ten bases upstream of a primer and the record still names the
 * old span, so projecting it would draw the primer at a lie.
 *
 * This resolver therefore verifies the record before trusting it. It compares
 * the document residues at the stored span against the primer's annealed bases
 * (the primer sequence is the whole annealed portion until a tail field exists;
 * the comparison is the codec's "the site is a 3' suffix of the primer" rule,
 * so an imported 5' tail keeps its site). When they match exactly, the stored
 * span is projected unchanged. A stored span is also accepted when it carries
 * exactly one unpaired base strictly inside the annealed region, mirroring the
 * frozen science `single-isolated` policy: the primer's 3'-terminal base and the
 * region's 5'-most base both pair. That keeps a primer committed under the
 * mismatch policy drawable, which is a parity requirement rather than a
 * tolerance of its own. A 3'-terminal or 5'-edge mismatch is not a stored
 * binding; the latter means the true region is shorter, so the record falls
 * through to the exact heal path below instead of being projected longer.
 *
 * The verification input is the stored span alone. A fresh search could return
 * a different locus and bless it, which would draw the primer where the file
 * never said it bound. When the stored span is not accepted, the site is
 * re-derived by the same exact, IUPAC-aware `primer-binding-sites` operation the
 * primer dialog calls, and the result names the stale record
 * (`PrimerBindingHealing`) so the projection can report it.
 *
 * Healing is projection-time only. It never writes the document, never bumps a
 * revision, never dirties the document and never repairs the stored metadata:
 * a save writes the same stale `location` the file already carried. Refusals
 * are named rather than guessed: a sequence that no longer occurs exactly is
 * `adapter.primer-binding-stale`, and an exact match that cannot be chosen
 * without a coin toss is `adapter.primer-binding-ambiguous`.
 *
 * Refusals are typed and named per primer: an absent convention is
 * `adapter.primer-binding-unavailable`, a binding that wraps the circular origin
 * is `adapter.wrapped-primer-unsupported` (the write path refuses the same
 * shape), a malformed binding is `adapter.primer-binding-invalid`, and a stored
 * span that an edit has made unusable is healed like any other stale record.
 * A binding site that is present but malformed is never silently overridden by
 * the legacy field: the authoritative record is reported instead of masked.
 */
import type { Primer } from "@slapgene/core";
import {
  reverseComplement,
  runPrimerBindingSites,
  type PrimerBindingSite,
} from "@slapgene/science";

/** Binding in core half-open coordinates. */
export interface PrimerBinding {
  readonly start: number;
  readonly end: number;
  readonly strand: "forward" | "reverse";
  /**
   * Which metadata convention resolved this binding. A healed binding reports
   * `"sequence"`: the span came from the document, not from the stored record.
   */
  readonly source: "snapgene.bindingSite" | "metadata.binding" | "sequence";
}

/** The stale record a healed binding replaced, in the file's own convention. */
export interface PrimerBindingHealing {
  /** Metadata path that carried the stale span. */
  readonly path: string;
  /** The stale span as the document wrote it, for example `10-29`. */
  readonly storedLabel: string;
  /** The re-derived span in the same convention, for example `20-39`. */
  readonly derivedLabel: string;
  /** Exact document sites the primer sequence matched when it was re-derived. */
  readonly matchCount: number;
}

export type PrimerBindingRefusalCode =
  | "adapter.primer-binding-unavailable"
  | "adapter.wrapped-primer-unsupported"
  | "adapter.primer-binding-invalid"
  | "adapter.primer-binding-stale"
  | "adapter.primer-binding-ambiguous";

/** A named, typed refusal: the primer is not drawn and its binding is not guessed. */
export interface PrimerBindingRefusal {
  readonly ok: false;
  readonly code: PrimerBindingRefusalCode;
  readonly message: string;
  readonly path: string;
}

export type PrimerBindingResolution =
  | {
      readonly ok: true;
      readonly binding: PrimerBinding;
      /** `null` when the stored record verified as-is. */
      readonly healed: PrimerBindingHealing | null;
    }
  | PrimerBindingRefusal;

export interface PrimerBindingContext {
  /** The document residues the binding is projected against. */
  readonly residues: string;
  readonly topology: "linear" | "circular";
  readonly strandedness: "single" | "double";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function refusal(
  code: PrimerBindingRefusalCode,
  primer: Primer,
  path: string,
  reason: string,
): PrimerBindingRefusal {
  return {
    ok: false,
    code,
    message: `Primer ${primer.id} is not drawn: ${reason}`,
    path,
  };
}

const BINDING_SITE_PATH = "metadata.snapgene.bindingSite";
const LEGACY_BINDING_PATH = "metadata.binding";

function parseInclusiveLocation(value: unknown): { start: number; end: number } | null {
  if (typeof value !== "string") {
    return null;
  }
  const match = /^(\d+)-(\d+)$/u.exec(value.trim());
  if (match === null) {
    return null;
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return null;
  }
  return { start, end };
}

/** A stored binding after its declaration was accepted, before it is trusted. */
interface StoredBinding {
  /** Core half-open span on the top strand. */
  readonly start: number;
  readonly end: number;
  readonly strand: "forward" | "reverse";
  readonly source: "snapgene.bindingSite" | "metadata.binding";
  readonly path: string;
  /** The span formatted in the convention that carried it (0-based). */
  readonly label: string;
}

type StoredBindingResolution =
  | { readonly ok: true; readonly stored: StoredBinding }
  | PrimerBindingRefusal;

function storedBindingLabel(source: StoredBinding["source"], start: number, end: number): string {
  return source === "snapgene.bindingSite"
    ? `${String(start)}-${String(end - 1)}`
    : `${String(start)}..${String(end)}`;
}

function normalizedBoundStrand(raw: unknown): "0" | "1" | null {
  // The codec defaults a missing boundStrand to the top strand; it never
  // writes any other sentinel, so anything else is a malformed record.
  const boundStrand = raw === undefined || raw === null ? "0" : raw;
  if (boundStrand === "0" || boundStrand === "1") {
    return boundStrand;
  }
  return null;
}

function readSnapgeneBinding(primer: Primer, bindingSite: unknown): StoredBindingResolution {
  const site = asRecord(bindingSite);
  if (site === null) {
    return refusal(
      "adapter.primer-binding-invalid",
      primer,
      BINDING_SITE_PATH,
      `${BINDING_SITE_PATH} is not an object`,
    );
  }
  const location = parseInclusiveLocation(site["location"]);
  if (location === null) {
    return refusal(
      "adapter.primer-binding-invalid",
      primer,
      BINDING_SITE_PATH,
      `${BINDING_SITE_PATH}.location is not a 0-based inclusive "start-end" span`,
    );
  }
  const boundStrand = normalizedBoundStrand(site["boundStrand"]);
  if (boundStrand === null) {
    return refusal(
      "adapter.primer-binding-invalid",
      primer,
      BINDING_SITE_PATH,
      `${BINDING_SITE_PATH}.boundStrand must be "0" (top) or "1" (bottom)`,
    );
  }
  const start = location.start;
  const end = location.end + 1;
  return {
    ok: true,
    stored: {
      start,
      end,
      strand: boundStrand === "1" ? "reverse" : "forward",
      source: "snapgene.bindingSite",
      path: BINDING_SITE_PATH,
      label: storedBindingLabel("snapgene.bindingSite", start, end),
    },
  };
}

function readLegacyBinding(primer: Primer): StoredBindingResolution {
  const legacy = asRecord(primer.metadata["binding"]);
  if (legacy === null) {
    return refusal(
      "adapter.primer-binding-unavailable",
      primer,
      LEGACY_BINDING_PATH,
      `it has neither ${BINDING_SITE_PATH} nor ${LEGACY_BINDING_PATH} and its binding is never guessed`,
    );
  }
  const start = legacy["start"];
  const end = legacy["end"];
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0
  ) {
    return refusal(
      "adapter.primer-binding-invalid",
      primer,
      LEGACY_BINDING_PATH,
      `${LEGACY_BINDING_PATH} must have non-negative integer start and end`,
    );
  }
  if (end === start) {
    return refusal(
      "adapter.primer-binding-invalid",
      primer,
      LEGACY_BINDING_PATH,
      `${LEGACY_BINDING_PATH} is an empty half-open range`,
    );
  }
  return {
    ok: true,
    stored: {
      start,
      end,
      strand: legacy["strand"] === "reverse" ? "reverse" : "forward",
      source: "metadata.binding",
      path: LEGACY_BINDING_PATH,
      label: storedBindingLabel("metadata.binding", start, end),
    },
  };
}

/**
 * Read one primer's stored binding declaration, preferring the SnapGene
 * convention. Shape and convention checks live here; whether the span still
 * describes the residues is decided by `resolvePrimerBinding`.
 */
function readStoredBinding(primer: Primer): StoredBindingResolution {
  const bindingSite = asRecord(primer.metadata["snapgene"])?.["bindingSite"];
  if (bindingSite !== null && bindingSite !== undefined) {
    return readSnapgeneBinding(primer, bindingSite);
  }
  return readLegacyBinding(primer);
}

/**
 * The primer-oriented sequence a stored span covers, or `null` when the span
 * cannot be read against the document.
 */
function spanSequence(stored: StoredBinding, context: PrimerBindingContext): string | null {
  if (stored.start < 0 || stored.end > context.residues.length || stored.end <= stored.start) {
    return null;
  }
  const top = context.residues.slice(stored.start, stored.end);
  if (stored.strand === "forward") {
    return top;
  }
  try {
    return reverseComplement(top);
  } catch {
    return null;
  }
}

/**
 * True when `site` equals `region` with at most one strictly internal unpaired
 * base, the frozen science `single-isolated` shape. The region's first and last
 * bases must pair: a terminal mismatch is not a stored binding.
 */
function regionMatches(site: string, region: string): boolean {
  if (region.length !== site.length) {
    return false;
  }
  let mismatch = -1;
  for (let index = 0; index < site.length; index += 1) {
    if (region[index] === site[index]) {
      continue;
    }
    if (mismatch !== -1) {
      return false;
    }
    mismatch = index;
  }
  return mismatch === -1 || (mismatch > 0 && mismatch < site.length - 1);
}

/**
 * True when the stored span still describes the primer's annealed bases.
 *
 * The comparison is the SnapGene codec's rule: the site reads as the 3'
 * annealing suffix of the primer, so an imported 5' tail keeps its site. With
 * no tail the two sequences are equal, which is the normal case.
 *
 * A primer written by the 5'-anchored Add Primer mode has a 3' tail instead, and
 * the `.dna` `bindingSite` record carries no anchor field (none is invented
 * here). Such a record is accepted when the stored span reads as the primer's
 * 5' prefix; that is the same evidence the 3' rule uses, read from the other
 * end. A span matching neither end is stale and falls through to the heal path.
 *
 * One unpaired base is accepted only when it is strictly internal, the frozen
 * science `single-isolated` rule: both ends of the region must pair. A terminal
 * mismatch cannot anneal, and an edge mismatch means the true region is shorter
 * than the stored span, so neither is a stored binding; both fall through to the
 * exact heal path unchanged. Only the stored span is verified here: a search
 * could bless a different locus, which is not what the stored record claims.
 */
function storedSpanMatches(
  stored: StoredBinding,
  primer: Primer,
  context: PrimerBindingContext,
): boolean {
  const site = spanSequence(stored, context);
  if (site === null || site.length === 0 || site.length > primer.sequence.length) {
    return false;
  }
  const suffix = primer.sequence.slice(primer.sequence.length - site.length);
  const prefix = primer.sequence.slice(0, site.length);
  return regionMatches(site, suffix) || regionMatches(site, prefix);
}

/** Circular-aware distance between two start offsets. */
function siteDistance(from: number, to: number, size: number, circular: boolean): number {
  const direct = Math.abs(from - to);
  return circular && size > 0 ? Math.min(direct, size - direct) : direct;
}

type SiteChoice =
  | { readonly ok: true; readonly site: PrimerBindingSite }
  | { readonly ok: false; readonly reason: string };

/**
 * Pick one exact site, nearest the stale record first.
 *
 * Several exact sites exist once a document carries a repeat, so the stored
 * start is the only evidence about which one this primer means. When two sites
 * are equally near, the stored strand breaks the tie; if neither rule decides,
 * the site is refused rather than guessed.
 */
function chooseSite(
  sites: readonly PrimerBindingSite[],
  stored: StoredBinding,
  context: PrimerBindingContext,
): SiteChoice {
  const size = context.residues.length;
  const distances = sites.map((site) =>
    siteDistance(stored.start, site.start, size, context.topology === "circular"),
  );
  const closest = Math.min(...distances);
  const nearest = sites.filter((_site, index) => distances[index] === closest);
  const onlyNearest = nearest[0];
  if (nearest.length === 1 && onlyNearest !== undefined) {
    return { ok: true, site: onlyNearest };
  }
  const storedStrand = stored.strand === "reverse" ? -1 : 1;
  const sameStrand = nearest.filter((site) => site.strand === storedStrand);
  const onlySameStrand = sameStrand[0];
  if (sameStrand.length === 1 && onlySameStrand !== undefined) {
    return { ok: true, site: onlySameStrand };
  }
  return {
    ok: false,
    reason: `${String(nearest.length)} exact sites are equally near the stale span and the stored strand does not choose between them`,
  };
}

/**
 * Re-derive the binding for a stored record that no longer matches, or refuse.
 *
 * The search is `runPrimerBindingSites`, the value-only operation behind the
 * primer dialog's `primer-binding-sites` request: exact, IUPAC-aware and
 * two-stranded. The adapter does not carry a second matcher.
 */
function healOrRefuse(
  primer: Primer,
  context: PrimerBindingContext,
  stored: StoredBinding,
  reason: string,
): PrimerBindingResolution {
  let sites: readonly PrimerBindingSite[];
  try {
    sites = runPrimerBindingSites({ primer: primer.sequence }, [
      {
        kind: "sequence",
        molecule: "dna",
        topology: context.topology,
        strandedness: context.strandedness,
        residues: context.residues,
      },
    ]).sites;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return refusal(
      "adapter.primer-binding-stale",
      primer,
      stored.path,
      `${stored.path} ${stored.label} is stale (${reason}) and the exact search could not run: ${detail}; no binding is guessed`,
    );
  }
  if (sites.length === 0) {
    return refusal(
      "adapter.primer-binding-stale",
      primer,
      stored.path,
      `${stored.path} ${stored.label} is stale (${reason}) and its sequence no longer occurs exactly in the ${String(context.residues.length)} residue document; no binding is guessed`,
    );
  }
  const choice = chooseSite(sites, stored, context);
  if (!choice.ok) {
    return refusal(
      "adapter.primer-binding-ambiguous",
      primer,
      stored.path,
      `${stored.path} ${stored.label} is stale (${reason}) and ${choice.reason}; no binding is guessed`,
    );
  }
  const site = choice.site;
  if (site.end < site.start && context.topology === "circular") {
    return refusal(
      "adapter.wrapped-primer-unsupported",
      primer,
      stored.path,
      `the re-derived site ${String(site.start)}-${String(site.end - 1)} wraps the circular origin, which has no single OVE primer range`,
    );
  }
  const strand: PrimerBinding["strand"] = site.strand === -1 ? "reverse" : "forward";
  return {
    ok: true,
    binding: {
      start: site.start,
      end: site.end,
      strand,
      source: "sequence",
    },
    healed: {
      path: stored.path,
      storedLabel: stored.label,
      derivedLabel: storedBindingLabel(stored.source, site.start, site.end),
      matchCount: sites.length,
    },
  };
}

/**
 * Resolve one primer's binding, preferring the SnapGene convention.
 *
 * A `snapgene.bindingSite` that is `null` is how the codec records "no stored
 * site", so it counts as absent and the legacy field is considered. Any other
 * present-but-unusable value is a refusal. A stored span that an edit has
 * shifted, clipped or overwritten is healed at projection time (see the file
 * comment); the document is never changed.
 */
export function resolvePrimerBinding(
  primer: Primer,
  context: PrimerBindingContext,
): PrimerBindingResolution {
  const declaration = readStoredBinding(primer);
  if (!declaration.ok) {
    return declaration;
  }
  const stored = declaration.stored;
  const length = context.residues.length;
  if (stored.start > stored.end) {
    if (context.topology === "circular") {
      return refusal(
        "adapter.wrapped-primer-unsupported",
        primer,
        stored.path,
        `${stored.path} ${stored.label} wraps the circular origin, which has no single OVE primer range`,
      );
    }
    return refusal(
      "adapter.primer-binding-invalid",
      primer,
      stored.path,
      `${stored.path} ${stored.label} ends before it starts on a linear molecule`,
    );
  }
  // Reason: an edit upstream can clip the stored span (a deletion shortens the
  // molecule), so an out-of-range record is stale data to verify, not a
  // malformed convention to reject unread.
  const inRange = stored.start >= 0 && stored.end <= length && stored.end > stored.start;
  if (inRange && storedSpanMatches(stored, primer, context)) {
    return { ok: true, binding: toBinding(stored), healed: null };
  }
  return healOrRefuse(
    primer,
    context,
    stored,
    inRange
      ? `the residues there are no longer the primer's annealed bases`
      : `the span no longer fits the ${String(length)} residue molecule`,
  );
}

function toBinding(stored: StoredBinding): PrimerBinding {
  return {
    start: stored.start,
    end: stored.end,
    strand: stored.strand,
    source: stored.source,
  };
}
