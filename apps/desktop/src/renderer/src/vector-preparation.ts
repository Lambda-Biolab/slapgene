import type { RangeSpan, Span } from "@slapgene/core";
import {
  endsAt,
  findSites,
  geometryOf,
  iupacOccurrences,
  openEnzymeDefinitions,
  reverseComplement,
  sliceRegion,
} from "@slapgene/science";
import type { DnaEnd, EnzymeDefinition } from "@slapgene/science";
import { grouped } from "./components/wizard/grouped-number";

/**
 * The vector's declared preparation, resolved before any science runs.
 *
 * Frozen for the Gibson remediation (`.opencode/work/rewrite-r4/gibson-remediation.phase0.md`).
 * The wizard used to infer one of these from a nullable linearisation mode, a
 * nullable cut and a nullable position, which let a selected range silently
 * borrow an unrelated restriction cut. Every intent is now explicit and every
 * resolved fact is a coordinate, not a hint:
 *
 * - `whole` keeps a circular vector; Gibson opens it through the two overlaps.
 * - `direct-linear` uses an already-linear vector, rotated or not.
 * - `insertion-point` opens a circular vector at one base (a caret).
 * - `single-cut` opens a circular vector at one restriction nick.
 * - `replace-region` removes exactly a selected range and keeps its complement;
 *   only inverse PCR can realise it, so `requiresPcr` is true.
 * - `replace-between-cuts` removes the arc between two restriction nicks.
 * - `pcr-whole` amplifies the whole circle from one junction.
 */
export type VectorPreparation =
  | { readonly kind: "whole"; readonly topology: "circular" }
  | { readonly kind: "direct-linear" }
  | { readonly kind: "insertion-point"; readonly position: number }
  | { readonly kind: "single-cut"; readonly cut: ResolvedCut }
  | { readonly kind: "replace-region"; readonly removed: RangeSpan }
  | {
      readonly kind: "replace-between-cuts";
      readonly first: ResolvedCut;
      readonly second: ResolvedCut;
    }
  | { readonly kind: "pcr-whole"; readonly junction: Junction };

/** One catalogue restriction nick in source coordinates (0-based). */
export interface ResolvedCut {
  readonly enzyme: string;
  /** The top-strand nick, 0-based, in the source molecule's frame. */
  readonly cut: number;
  /** The recognition sequence start, 0-based. */
  readonly recognition: number;
  readonly strand: "+" | "-";
  /** The label the UI shows, e.g. `EcoRI (2855)`. */
  readonly label: string;
}

/**
 * Where each strand of a restriction cut actually breaks (GP10).
 *
 * Declared beside its producer and re-exported from the frozen contract facade
 * (`assembly-contracts.ts`), the same way `ReadinessRemedy`/`RemedyTarget` are,
 * so `PreparedPart.digestEnds` and this resolver share one shape without a
 * contract/implementation import cycle.
 */
export interface DigestPhysicalEnd {
  readonly enzyme: string;
  readonly side: "left" | "right";
  /** 0-based source coordinate of the top-strand nick. */
  readonly topStrandCut: number;
  /** 0-based source coordinate of the bottom-strand nick. */
  readonly bottomStrandCut: number;
  readonly overhang: {
    readonly length: number;
    readonly polarity: "5'" | "3'" | "blunt";
    readonly sequence: string;
  };
  /** Whether the recognition site survives in the prepared molecule. */
  readonly siteRetained: boolean;
}

/** Where the vector opens, in source coordinates. */
export interface Junction {
  readonly position: number;
  /**
   * `caret` came from a clicked base; `cut` from a resolved restriction nick;
   * `region` from a replaced range's boundary, which is not a restriction cut.
   */
  readonly kind: "caret" | "cut" | "region";
}

export interface VectorPreparationRequest {
  readonly source: VectorSource | null;
  /**
   * The workspace selection captured for this plan. A caret means an insertion
   * point; a range means a replacement or an exclusion. It is never interpreted
   * as a cut.
   */
  readonly selection: Span | null;
  /** The user's declared mode, when the UI has one; null asks the resolver to infer. */
  readonly declared?: DeclaredVectorMode | null;
  /** The cut or cut pair the UI holds, when restriction is declared. */
  readonly cuts?: { readonly first: ResolvedCut; readonly second: ResolvedCut | null } | null;
  /** An explicit 0-based position for an insertion point. */
  readonly position?: number | null;
  /**
   * The enzyme facts the caller searched with. Absent uses the shipped open
   * catalogue, and an enzyme outside it still resolves the preparation with no
   * modelled physical ends (archived names keep working). When present the set
   * is authoritative: a cut naming an enzyme outside it cannot be represented
   * and is refused by name.
   */
  readonly enzymes?: readonly EnzymeDefinition[] | null;
}

/**
 * What the Vector tab's control set says. `infer` is the legacy behaviour the
 * resolver must replace: it may only pick a mode when the intent is
 * unambiguous, and must refuse otherwise.
 */
export type DeclaredVectorMode =
  | "infer"
  | "whole"
  | "direct"
  | "insertion-point"
  | "restriction"
  | "pcr"
  | "replace-region";

export interface VectorSource {
  readonly documentId: string;
  readonly name: string;
  readonly residues: string;
  readonly topology: "linear" | "circular";
}

/**
 * How one cut's recognition survives the preparation. The three values are
 * distinct facts and are never collapsed:
 *
 * - `retained`: the intact recognition lies wholly on the kept fragment, so no
 *   processing is needed and none is offered.
 * - `regeneratable`: the cut splits the recognition, leaving a validated
 *   half-site at the junction. Only the existing primer regeneration path
 *   (`regenerateSites`, driven by `primerRegenerationTarget`) restores it; this
 *   fact never removes a site and unchecking a box never does either.
 * - `split-unavailable`: the cut splits the recognition, but the existing primer
 *   path cannot restore it (the enzyme is outside the open regeneration
 *   catalogue, the recognition is degenerate, or the nick does not split the
 *   recognition strictly inside it). The site stays split; no half-site is
 *   promised and it is never reported as removed.
 * - `removed`: the whole recognition lies inside the arc the preparation
 *   explicitly removes, so it leaves with that arc.
 */
interface VectorSitePolicy {
  readonly enzyme: string;
  readonly recognitionStart: number;
  readonly recognitionLength: number;
  readonly disposition: "retained" | "regeneratable" | "split-unavailable" | "removed";
}

/** What the UI, the planner and the science all read. Nothing is re-derived. */
export interface VectorPreparationFacts {
  readonly preparation: VectorPreparation;
  /** How the backbone is opened: nothing, a restriction nick, or PCR. */
  readonly mechanism: "none" | "restriction" | "pcr";
  /** The span that leaves the source, or null when nothing is removed. */
  readonly removed: Span | null;
  /** The arcs kept, in source coordinates, in molecule order (may wrap once). */
  readonly kept: readonly Span[];
  /** Bases kept before any insert is added; equals the sum of `kept`. */
  readonly retainedLength: number;
  /** Where the kept arc opens, or null when the vector is not linearised here. */
  readonly junction: Junction | null;
  /** True when the assembly input must be the PCR product of the kept arc. */
  readonly requiresPcr: boolean;
  /** The cuts the restriction mechanism uses, in order; empty for other mechanisms. */
  readonly cuts: readonly ResolvedCut[];
  /**
   * Where each strand of every kept restriction end breaks (GP10), in prepared
   * 5'->3' order: the left end before the right end. Empty for every
   * non-restriction preparation and for a cut whose enzyme the catalogue cannot
   * represent.
   */
  readonly digestEnds: readonly DigestPhysicalEnd[];
  /** How each cut's recognition survives; the site-policy fact, distinct from regeneration. */
  readonly sitePolicies: readonly VectorSitePolicy[];
}

export type VectorPreparationOutcome =
  | { readonly ok: true; readonly facts: VectorPreparationFacts }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * Resolve the declared intent into facts.
 *
 * Invariants every implementation must hold (each is pinned by a test):
 *
 * 1. A caret never removes bases; a range never resolves to a single cut.
 * 2. `replace-region` keeps exactly the complement of the range and reports
 *    `retainedLength = source.length - removedLength`, wrap-safe.
 * 3. `replace-between-cuts` removes exactly the arc between the two nicks, in
 *    the source frame, and reports the same invariant.
 * 4. `single-cut` and both cut-pair kinds require a circular source.
 * 5. `pcr-whole` and `replace-region` on a circular source report the junction
 *    they open at, in source coordinates; `requiresPcr` is true for both.
 * 6. A declared restriction mode with a range and no explicit cut pair is a
 *    named refusal, never a first-match pick; several catalogue sites inside the
 *    range without an explicit pair is the same refusal with its own code.
 * 7. Every fact is total: a caller never has to fall back to the raw source.
 */
export function resolveVectorPreparation(
  request: VectorPreparationRequest,
): VectorPreparationOutcome {
  const source = request.source;
  if (source === null || source.residues.length === 0) {
    return failure(
      "assembly.vector.empty-vector",
      "The vector has no residues; choose an open DNA document that has a sequence",
    );
  }
  const declared = request.declared ?? "infer";
  return DECLARED_RESOLVERS[declared](request, source);
}

/** One resolver per declared mode; the request names which one runs. */
const DECLARED_RESOLVERS: Readonly<
  Record<
    DeclaredVectorMode,
    (request: VectorPreparationRequest, source: VectorSource) => VectorPreparationOutcome
  >
> = {
  whole: (_request, source) => resolveWhole(source),
  direct: (_request, source) => resolveDirect(source),
  "insertion-point": (request, source) => resolveInsertion(request, source),
  restriction: (request, source) => resolveRestriction(request, source),
  pcr: (request, source) => resolvePcr(request, source),
  "replace-region": (request, source) => resolveReplacement(request, source),
  infer: (request, source) => resolveInferred(request, source),
};

/**
 * The one sentence the Vector tab shows for the resolved plan, e.g.
 * `Replace 2,759-3,347 (589 bp); keep 6,646 bp and open at 3,348`.
 *
 * It must agree with `VectorPreparationFacts` exactly; the UI never builds its
 * own sentence from the request.
 */
export function describeVectorPreparation(facts: VectorPreparationFacts): string {
  const kept = `${grouped(facts.retainedLength)} bp`;
  const preparation = facts.preparation;
  switch (preparation.kind) {
    case "whole":
      return `Keep the whole circular vector (${kept}); the assembly opens it at both overlaps`;
    case "direct-linear":
      return `Use the linear vector as it is (${kept})`;
    case "insertion-point":
      return `Open the vector at insertion point ${grouped(preparation.position + 1)} (caret); keep ${kept}`;
    case "single-cut":
      return `Open at ${preparation.cut.label}; keep ${kept} and close it at the two overlaps${physicalEndsClause(facts)}`;
    case "replace-region":
      return replacedSentence(preparation.removed, facts.junction, keptArcs(facts), "");
    case "replace-between-cuts":
      return `${replacedSentence(
        removedRange(facts.removed),
        facts.junction,
        keptArcs(facts),
        ` between ${preparation.first.label} and ${preparation.second.label}`,
      )}${physicalEndsClause(facts)}`;
    case "pcr-whole":
      return `Amplify the whole circular vector by PCR from ${
        preparation.junction.kind === "cut" ? "the restriction cut at" : "insertion point"
      } ${grouped(preparation.junction.position + 1)}; keep ${kept}`;
  }
}

/**
 * The restriction sentence's physical-ends clause, or `""` when nothing is
 * modelled. It reads `digestEnds` (both nicks, overhang and retention) and the
 * site-policy fact that the ends alone cannot express: a site the preparation
 * explicitly removes, and whether a split site actually has a restorable
 * half-site. A split site is never reported as an automatic removal, and an
 * unsupported split is never promised a half-site.
 */
function physicalEndsClause(facts: VectorPreparationFacts): string {
  if (facts.digestEnds.length === 0) return "";
  const ends = facts.digestEnds.map(describePhysicalEnd).join("; ");
  const split = facts.sitePolicies
    .filter((policy) => policy.disposition !== "retained")
    .map((policy) => {
      switch (policy.disposition) {
        case "removed":
          return `${policy.enzyme} site removed`;
        case "regeneratable":
          return `${policy.enzyme} half-site at the junction`;
        case "split-unavailable":
          return `${policy.enzyme} site split; half-site restoration unavailable`;
      }
    });
  const site = split.length === 0 ? "" : `; ${split.join(", ")}`;
  return `; cut ends: ${ends}${site}`;
}

function describePhysicalEnd(end: DigestPhysicalEnd): string {
  const overhang = end.overhang;
  const shape =
    overhang.polarity === "blunt"
      ? "blunt"
      : `${overhang.polarity} ${overhang.sequence} (${grouped(overhang.length)} nt)`;
  return `${end.side} ${shape} ${end.siteRetained ? "site retained" : "site cut"}`;
}

function failure(code: string, message: string): VectorPreparationOutcome {
  return { ok: false, code, message };
}

function rangeSpan(start: number, end: number): RangeSpan {
  return { kind: "range", start, end };
}

/** Re-shape a selection core types as `kind: "range" | "caret"` into a range. */
function rangeOf(span: Span): RangeSpan {
  return rangeSpan(span.start, span.end);
}

function removedRange(span: Span | null): RangeSpan | null {
  return span === null ? null : rangeOf(span);
}

function fullArc(size: number): readonly RangeSpan[] {
  return [rangeSpan(0, size)];
}

/**
 * The arcs kept once `removed` leaves the molecule, in molecule order. A range
 * that ends before it starts has already crossed the origin, so its complement
 * is one arc; the result never wraps and never contains an empty span.
 */
function complement(removed: RangeSpan | null, size: number): readonly RangeSpan[] {
  if (removed === null) return fullArc(size);
  if (removed.start < removed.end) {
    const arcs: RangeSpan[] = [];
    if (removed.end < size) arcs.push(rangeSpan(removed.end, size));
    if (removed.start > 0) arcs.push(rangeSpan(0, removed.start));
    return arcs;
  }
  return [rangeSpan(removed.end, removed.start)];
}

function facts(
  preparation: VectorPreparation,
  mechanism: VectorPreparationFacts["mechanism"],
  removed: RangeSpan | null,
  kept: readonly RangeSpan[],
  junction: Junction | null,
  requiresPcr: boolean,
  cuts: readonly ResolvedCut[],
  digestEnds: readonly DigestPhysicalEnd[] = [],
  sitePolicies: readonly VectorSitePolicy[] = [],
): VectorPreparationFacts {
  return {
    preparation,
    mechanism,
    removed,
    kept,
    retainedLength: kept.reduce((total, arc) => total + (arc.end - arc.start), 0),
    junction,
    requiresPcr,
    cuts,
    digestEnds,
    sitePolicies,
  };
}

function noCuts(): readonly ResolvedCut[] {
  return [];
}

/** A safe 0-based position folded into the molecule's frame, or null. */
function baseOf(value: number, size: number): number | null {
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return value % size;
}

function whole(source: VectorSource): VectorPreparationOutcome {
  const size = source.residues.length;
  return {
    ok: true,
    facts: facts(
      { kind: "whole", topology: "circular" },
      "none",
      null,
      fullArc(size),
      null,
      false,
      noCuts(),
    ),
  };
}

function direct(source: VectorSource): VectorPreparationOutcome {
  const size = source.residues.length;
  return {
    ok: true,
    facts: facts({ kind: "direct-linear" }, "none", null, fullArc(size), null, false, noCuts()),
  };
}

function resolveWhole(source: VectorSource): VectorPreparationOutcome {
  if (source.topology !== "circular") {
    return failure(
      "assembly.vector.whole-requires-circular",
      "A whole vector is a circular molecule; this source is linear, so use it directly or replace a region",
    );
  }
  return whole(source);
}

function resolveDirect(source: VectorSource): VectorPreparationOutcome {
  if (source.topology !== "linear") {
    return failure(
      "assembly.vector.direct-requires-linear",
      "A circular vector cannot be used directly as the assembly input; open it with a restriction cut or by PCR first",
    );
  }
  return direct(source);
}

function resolveInferred(
  request: VectorPreparationRequest,
  source: VectorSource,
): VectorPreparationOutcome {
  if (request.cuts !== undefined && request.cuts !== null) {
    return resolveRestriction(request, source);
  }
  const selection = request.selection;
  if (selection !== null && selection.kind === "caret") {
    return resolveInsertion(request, source);
  }
  if (selection !== null && selection.kind === "range") {
    return resolveReplacement(request, source);
  }
  if (source.topology === "circular") return whole(source);
  return direct(source);
}

function resolveInsertion(
  request: VectorPreparationRequest,
  source: VectorSource,
): VectorPreparationOutcome {
  if (source.topology !== "circular") {
    return failure(
      "assembly.vector.insertion-requires-circular",
      "An insertion point opens a circular vector; a linear vector is used directly",
    );
  }
  const size = source.residues.length;
  const raw =
    request.position ?? (request.selection?.kind === "caret" ? request.selection.start : null);
  if (raw === null) {
    return failure(
      "assembly.vector.position-required",
      "An insertion point needs one base; click a base or type a 0-based position",
    );
  }
  const position = baseOf(raw, size);
  if (position === null) {
    return failure(
      "assembly.vector.invalid-position",
      `The insertion point ${String(raw)} is not a non-negative whole number`,
    );
  }
  return {
    ok: true,
    facts: facts(
      { kind: "insertion-point", position },
      "none",
      null,
      fullArc(size),
      { position, kind: "caret" },
      false,
      noCuts(),
    ),
  };
}

/** The cut pair the restriction intent needs, or the refusal that explains it. */
type RestrictionCutResolution =
  | {
      readonly ok: true;
      readonly cuts: { readonly first: ResolvedCut; readonly second: ResolvedCut | null };
    }
  | { readonly ok: false; readonly outcome: VectorPreparationOutcome };

function resolveRestrictionCuts(
  request: VectorPreparationRequest,
  source: VectorSource,
): RestrictionCutResolution {
  if (request.cuts === undefined || request.cuts === null) {
    const selection = request.selection;
    if (selection !== null && selection.kind === "range") {
      // An explicit `null` says restriction was chosen and no pair is named, so
      // a range holding several catalogue sites is ambiguous and must say so.
      // An absent `cuts` carries no site-search context at all: the pair is
      // simply missing. Neither is ever resolved to the first matching cut.
      const explicitNoPair = request.cuts === null;
      const range = rangeOf(selection);
      const inside = explicitNoPair ? sitesInside(source.residues, range) : 0;
      if (inside > 1) {
        return {
          ok: false,
          outcome: failure(
            "assembly.vector.ambiguous-cut",
            `The selected range contains ${String(
              inside,
            )} catalogue restriction sites; name the two cuts that bound the replaced region instead of letting the first one be picked`,
          ),
        };
      }
      return {
        ok: false,
        outcome: failure(
          "assembly.vector.cut-pair-required",
          "A restriction replacement needs the two cuts that bound the removed region; choose the first and second enzyme sites",
        ),
      };
    }
    return {
      ok: false,
      outcome: failure(
        "assembly.vector.cut-required",
        "Restriction linearisation needs one cut; choose the enzyme site the vector opens at",
      ),
    };
  }
  return { ok: true, cuts: request.cuts };
}

function resolveRestriction(
  request: VectorPreparationRequest,
  source: VectorSource,
): VectorPreparationOutcome {
  if (source.topology !== "circular") {
    return failure(
      "assembly.vector.restriction-requires-circular",
      "Restriction linearisation needs a circular vector; a linear vector is used directly or amplified by PCR",
    );
  }
  const resolution = resolveRestrictionCuts(request, source);
  if (!resolution.ok) return resolution.outcome;
  return resolveRestrictionSites(request, source, resolution.cuts);
}

/**
 * Resolve the named cut(s) once the intent and topology are known.
 *
 * The catalogue the caller searched with is `request.enzymes`. `null` keeps the
 * legacy tolerance: an archived enzyme name still resolves the preparation,
 * without modelled physical ends. When the caller declares the set, a cut
 * outside it is a named refusal instead of a silently partial answer.
 */
function resolveRestrictionSites(
  request: VectorPreparationRequest,
  source: VectorSource,
  cuts: { readonly first: ResolvedCut; readonly second: ResolvedCut | null },
): VectorPreparationOutcome {
  const size = source.residues.length;
  const declared = request.enzymes ?? null;
  const enzymes = declared ?? openEnzymeDefinitions();
  const first = normalisedCut(cuts.first, size);
  if (first === null) return outsideMolecule(cuts.first, "first", size);
  const firstEnzyme = catalogueEnzyme(first.enzyme, enzymes);
  if (firstEnzyme === null && declared !== null) return unrepresentableCut(first.enzyme);
  if (cuts.second === null) return singleCutFacts(source, first, firstEnzyme);
  const second = normalisedCut(cuts.second, size);
  if (second === null) return outsideMolecule(cuts.second, "second", size);
  const secondEnzyme = catalogueEnzyme(second.enzyme, enzymes);
  if (secondEnzyme === null && declared !== null) return unrepresentableCut(second.enzyme);
  return replaceBetweenCutsFacts(source, first, second, firstEnzyme, secondEnzyme);
}

/** `single-cut`: one nick opens the circle; both ends are the same cut's. */
function singleCutFacts(
  source: VectorSource,
  cut: ResolvedCut,
  enzyme: EnzymeDefinition | null,
): VectorPreparationOutcome {
  const size = source.residues.length;
  const model =
    enzyme === null ? null : modelCut(cut, enzyme, source.residues, null, ["left", "right"]);
  return {
    ok: true,
    facts: facts(
      { kind: "single-cut", cut },
      "restriction",
      null,
      fullArc(size),
      { position: cut.cut, kind: "cut" },
      false,
      [cut],
      model === null ? [] : [model.left, model.right],
      model === null ? [] : [model.policy],
    ),
  };
}

/** `replace-between-cuts`: the kept backbone's two ends, in prepared order. */
function replaceBetweenCutsFacts(
  source: VectorSource,
  first: ResolvedCut,
  second: ResolvedCut,
  firstEnzyme: EnzymeDefinition | null,
  secondEnzyme: EnzymeDefinition | null,
): VectorPreparationOutcome {
  if (first.cut === second.cut) {
    return failure(
      "assembly.vector.empty-replaced-region",
      "The two cuts are the same base, so nothing would be replaced; choose a different second site",
    );
  }
  const size = source.residues.length;
  // The arc between the nicks is what leaves the molecule: clockwise from the
  // first cut to the second, which crosses the origin when the second is lower.
  const removed = rangeSpan(first.cut, second.cut);
  const kept = complement(removed, size);
  if (kept.length === 0) {
    return failure(
      "assembly.vector.empty-replaced-region",
      "The two cuts remove every base, so no vector is left; choose a smaller replaced region",
    );
  }
  const firstModel =
    firstEnzyme === null ? null : modelCut(first, firstEnzyme, source.residues, removed, ["right"]);
  const secondModel =
    secondEnzyme === null
      ? null
      : modelCut(second, secondEnzyme, source.residues, removed, ["left"]);
  // The backbone starts at the second cut and ends at the first, so its ends
  // are the second cut's left end and the first cut's right end, in prepared
  // 5'->3' order.
  const digestEnds: DigestPhysicalEnd[] = [];
  if (secondModel !== null) digestEnds.push(secondModel.left);
  if (firstModel !== null) digestEnds.push(firstModel.right);
  const sitePolicies: VectorSitePolicy[] = [];
  if (firstModel !== null) sitePolicies.push(firstModel.policy);
  if (secondModel !== null) sitePolicies.push(secondModel.policy);
  return {
    ok: true,
    facts: facts(
      { kind: "replace-between-cuts", first, second },
      "restriction",
      removed,
      kept,
      { position: second.cut, kind: "cut" },
      false,
      [first, second],
      digestEnds,
      sitePolicies,
    ),
  };
}

/** The shipped refusal for a nick that is not a base of the molecule. */
function outsideMolecule(
  cut: ResolvedCut,
  ordinal: "first" | "second",
  size: number,
): VectorPreparationOutcome {
  return failure(
    "assembly.vector.invalid-cut-site",
    `The ${ordinal} cut position ${String(cut.cut)} is not a base of the ${String(
      size,
    )} residue vector`,
  );
}

/** The catalogue entry for an enzyme name, or null when it cannot represent it. */
function catalogueEnzyme(
  name: string,
  enzymes: readonly EnzymeDefinition[],
): EnzymeDefinition | null {
  return enzymes.find((enzyme) => enzyme.name === name) ?? null;
}

/** The refusal for a cut the declared catalogue cannot represent. */
function unrepresentableCut(name: string): VectorPreparationOutcome {
  return failure(
    "assembly.vector.invalid-cut-site",
    `The cut names ${name}, which is not an enzyme of the catalogue this site search used; choose a site the search reported`,
  );
}

/** One cut's two physical ends and its site-policy fact. */
interface ModeledCut {
  readonly left: DigestPhysicalEnd;
  readonly right: DigestPhysicalEnd;
  readonly policy: VectorSitePolicy;
}

/**
 * Model one catalogue cut through the shared science helpers: `geometryOf`
 * places both nicks, `endsAt` reads each fragment's overhang 5'->3', and the
 * recognition interval decides retention. Nothing is re-derived here.
 *
 * `keptSides` names the ends the preparation keeps; a pair keeps only one side
 * of each cut, so retention must be judged on that side or a recognition inside
 * the removed arc would be reported as retained. `topStrandCut`/
 * `bottomStrandCut` are folded into `[0, size)` because a Type IIS nick may sit
 * one turn outside the source frame; the overhang sequence is sliced from the
 * unwrapped geometry, so a wrapped end is still exact.
 */
function modelCut(
  cut: ResolvedCut,
  enzyme: EnzymeDefinition,
  residues: string,
  removed: Span | null,
  keptSides: readonly ("left" | "right")[],
): ModeledCut | null {
  const size = residues.length;
  const geometry = geometryOf(
    {
      enzyme: cut.enzyme,
      position: cut.recognition,
      strand: cut.strand === "+" ? 1 : -1,
      cut: cut.cut,
    },
    enzyme,
  );
  // A cut is modelled only when the recognition anchor reproduces the nick the
  // caller stated. The catalogue search sets `cut = position + cutFwd`, so a
  // mismatch means the caller's cut is not one the search reported (the wizard's
  // `resolvedCut` then anchors `recognition` at the nick itself); modelling it
  // would invent a site, so the preparation resolves with no physical ends.
  if (geometry.top !== cut.cut) return null;
  // A reproduced nick does not confirm the recognition by itself: a `cutFwd = 0`
  // enzyme (MboI, EcoRII) puts the top nick at the anchor, so the wizard's
  // `recognition = cut` fallback would pass the check above and invent a site.
  // Confirm the enzyme's recognition really starts at the anchor, on the stated
  // strand, reading across the origin for a wrapped site.
  if (!Number.isSafeInteger(cut.recognition) || cut.recognition < 0 || cut.recognition >= size) {
    return null;
  }
  const anchor = sliceRegion(residues, cut.recognition, enzyme.site.length, true);
  const pattern = cut.strand === "+" ? enzyme.site : reverseComplement(enzyme.site);
  if (iupacOccurrences(anchor, pattern).length === 0) return null;
  // Restriction preparations always require a circular source, so the overhang
  // slice may cross the origin (a site or nick that wraps position 0).
  const overhangs = endsAt(geometry, residues.toUpperCase(), true);
  const lowNick = Math.min(geometry.top, geometry.bottom);
  const highNick = Math.max(geometry.top, geometry.bottom);
  const recognitionEnd = cut.recognition + enzyme.site.length;
  // The intact recognition is retained on a side only when it ends before the
  // first dsDNA break or starts after the last one; a site the cut passes
  // through is split and cannot be reported as retained.
  const retainedRight = recognitionEnd <= lowNick;
  const retainedLeft = cut.recognition >= highNick;
  const topology = {
    enzyme: cut.enzyme,
    topStrandCut: sourceCoordinate(geometry.top, size),
    bottomStrandCut: sourceCoordinate(geometry.bottom, size),
  };
  const end = (side: "left" | "right"): DigestPhysicalEnd => ({
    ...topology,
    side,
    overhang: overhangOf(side === "left" ? overhangs.left : overhangs.right),
    siteRetained: side === "left" ? retainedLeft : retainedRight,
  });
  const retained = keptSides.some((side) => (side === "left" ? retainedLeft : retainedRight));
  // Judge restoration by the same gates and the same site search the primer
  // path uses before calling a split regeneratable.
  const regenerationAvailable = canRestoreHalfSite(enzyme, residues, cut);
  return {
    left: end("left"),
    right: end("right"),
    policy: {
      enzyme: cut.enzyme,
      recognitionStart: cut.recognition,
      recognitionLength: enzyme.site.length,
      disposition: siteDisposition(
        retained,
        removed,
        cut.recognition,
        enzyme.site.length,
        size,
        regenerationAvailable,
      ),
    },
  };
}

/** One `DnaEnd` as the frozen physical-end overhang fact. */
function overhangOf(end: DnaEnd): DigestPhysicalEnd["overhang"] {
  return { length: end.sequence.length, polarity: end.kind, sequence: end.sequence };
}

/**
 * Whether the existing primer-regeneration path can restore this split site.
 *
 * These are the same gates `primerRegenerationTarget` applies: the enzyme must
 * be the shipped open-catalogue definition (the caller's catalogue only
 * authorises preparation, not regeneration), the site search must report this
 * exact nick, the recognition must be concrete A/C/G/T on both the definition
 * and the occurrence, and the nick must fall strictly inside the recognition.
 * Keeping the search and the gates in step with the wizard is what makes
 * `regeneratable` a truthful promise.
 */
function canRestoreHalfSite(enzyme: EnzymeDefinition, residues: string, cut: ResolvedCut): boolean {
  const definition = openEnzymeDefinitions().find((entry) => entry.name === enzyme.name);
  if (definition === undefined) return false;
  if (!/^[ACGT]+$/u.test(definition.site.toUpperCase())) return false;
  const site = findSites(residues, [definition]).find((entry) => entry.cut === cut.cut);
  if (site === undefined) return false;
  const recognition = residues
    .slice(site.position, site.position + definition.site.length)
    .toUpperCase();
  if (!/^[ACGT]+$/u.test(recognition)) return false;
  const cutOffset = site.cut - site.position;
  return cutOffset >= 1 && cutOffset < recognition.length;
}

/**
 * The site-policy fact from retention, then explicit removal, then whether the
 * existing primer path can restore the split. `retained` and `removed` are
 * checked first so a split site is never misreported as removed and a kept site
 * is never called regeneratable; a split the wizard refuses is reported as
 * unavailable instead of promising a half-site.
 */
function siteDisposition(
  retained: boolean,
  removed: Span | null,
  recognitionStart: number,
  recognitionLength: number,
  size: number,
  regenerationAvailable: boolean,
): VectorSitePolicy["disposition"] {
  if (retained) return "retained";
  if (removed !== null && arcContains(removed, recognitionStart, recognitionLength, size)) {
    return "removed";
  }
  return regenerationAvailable ? "regeneratable" : "split-unavailable";
}

/** True when `[start, start + length)` lies wholly inside the removed arc. */
function arcContains(arc: Span, start: number, length: number, size: number): boolean {
  const span = arc.start < arc.end ? arc.end - arc.start : arc.end + size - arc.start;
  const offset = sourceCoordinate(start - arc.start, size);
  return offset + length <= span;
}

/** A coordinate folded into the molecule's frame, including negative nicks. */
function sourceCoordinate(value: number, size: number): number {
  return ((value % size) + size) % size;
}

/** The refusal for a range with no explicit junction, or null when there is none. */
function rangeJunctionFailure(request: VectorPreparationRequest): VectorPreparationOutcome | null {
  const selection = request.selection;
  if (selection?.kind !== "range" || request.position != null || request.cuts != null) {
    return null;
  }
  // A range in the whole-vector PCR intent is ambiguous: it can mean
  // "replace these bases" or "exclude them by inverse PCR". Neither is a
  // junction, and guessing one is the defect this contract removes.
  return failure(
    "assembly.vector.junction-required",
    "A selected range is not a PCR junction: click one base to open the whole circle there, or choose the region-replacement intent",
  );
}

/** The clicked base's position, when the selection is a caret. */
function caretPosition(selection: Span | null): number | null {
  return selection?.kind === "caret" ? selection.start : null;
}

/** The first resolved cut's nick, when the request carries a cut pair. */
function firstCutPosition(request: VectorPreparationRequest): number | null {
  return request.cuts?.first.cut ?? null;
}

/**
 * The junction the caller named, if any.
 *
 * An explicit position or a clicked base is a caret; a cut-derived junction
 * stays a nick so the dialog can name the enzyme it came from.
 */
function requestedJunction(request: VectorPreparationRequest): {
  readonly raw: number | null;
  readonly caret: boolean;
} {
  const fromPosition = request.position ?? null;
  const fromCaret = caretPosition(request.selection);
  const fromCut = firstCutPosition(request);
  return {
    raw: fromPosition ?? fromCaret ?? fromCut,
    caret: fromPosition !== null || fromCaret !== null,
  };
}

function resolvePcr(
  request: VectorPreparationRequest,
  source: VectorSource,
): VectorPreparationOutcome {
  if (source.topology !== "circular") {
    return failure(
      "assembly.vector.pcr-requires-circular",
      "Whole-vector PCR amplifies a circular template; a linear vector is used directly",
    );
  }
  const size = source.residues.length;
  const rangeFailure = rangeJunctionFailure(request);
  if (rangeFailure !== null) return rangeFailure;
  const { raw, caret } = requestedJunction(request);
  if (raw === null) {
    return failure(
      "assembly.vector.junction-required",
      "Whole-vector PCR needs the base it opens at; click a base, type a 0-based position, or choose a cut",
    );
  }
  const position = baseOf(raw, size);
  if (position === null) {
    return failure(
      "assembly.vector.invalid-position",
      `The PCR junction ${String(raw)} is not a non-negative whole number`,
    );
  }
  const junction: Junction = { position, kind: caret ? "caret" : "cut" };
  return {
    ok: true,
    facts: facts(
      { kind: "pcr-whole", junction },
      "pcr",
      null,
      fullArc(size),
      junction,
      true,
      noCuts(),
    ),
  };
}

/** True when the selection is not a range of bases this molecule carries. */
function rangeOutsideMolecule(
  selection: { readonly start: number; readonly end: number },
  size: number,
): boolean {
  return (
    !Number.isSafeInteger(selection.start) ||
    !Number.isSafeInteger(selection.end) ||
    selection.start < 0 ||
    selection.start >= size ||
    selection.end <= 0 ||
    selection.end > size
  );
}

function resolveReplacement(
  request: VectorPreparationRequest,
  source: VectorSource,
): VectorPreparationOutcome {
  const selection = request.selection;
  if (selection === null || selection.kind !== "range") {
    return failure(
      "assembly.vector.region-required",
      "A replaced region needs a selected range; a caret only inserts at one base and never replaces it",
    );
  }
  if (source.topology !== "circular") {
    // The kept complement of a linear range is two arcs that do not touch; the
    // only way to realise a replacement is inverse PCR, which needs a circle.
    // Joining the arcs into one part would invent a junction the source does
    // not have and no PCR product could reproduce.
    return failure(
      "assembly.vector.replacement-requires-circular",
      "A replaced region is realised by inverse PCR, which needs a circular vector; on a linear vector use it directly or let the assembly's inserts replace the region",
    );
  }
  const size = source.residues.length;
  if (rangeOutsideMolecule(selection, size)) {
    return failure(
      "assembly.vector.region-outside-document",
      `The range ${String(selection.start)}-${String(
        selection.end,
      )} is outside the molecule's ${String(size)} residues`,
    );
  }
  if (selection.start === selection.end) {
    return failure(
      "assembly.vector.empty-replaced-region",
      "The selected range is empty, so nothing would be replaced; select at least one base",
    );
  }
  const removed: RangeSpan = rangeOf(selection);
  const kept = complement(removed, size);
  if (kept.length === 0) {
    return failure(
      "assembly.vector.empty-replaced-region",
      "The selected range removes every base, so no vector is left; keep at least one base",
    );
  }
  return {
    ok: true,
    facts: facts(
      { kind: "replace-region", removed },
      "pcr",
      removed,
      kept,
      { position: removed.end, kind: "region" },
      true,
      noCuts(),
    ),
  };
}

/**
 * The caller's cut when its nick is a base of the molecule, or null.
 *
 * A nick outside `[0, size)` is not folded into the frame: a cut is a site the
 * catalogue search reported, and `size` is not a base. Folding accepted a
 * nonsense position and silently turned it into another cut instead of the
 * `invalid-cut-site` refusal the Vector tab has always shown.
 */
function normalisedCut(cut: ResolvedCut, size: number): ResolvedCut | null {
  if (!Number.isSafeInteger(cut.cut) || cut.cut < 0 || cut.cut >= size) return null;
  return cut;
}

/** Catalogue sites whose nick or recognition start falls inside the selection. */
function sitesInside(residues: string, selection: RangeSpan): number {
  const catalogue = openEnzymeDefinitions();
  if (catalogue.length === 0) return 0;
  const wraps = selection.start >= selection.end;
  const inside = (position: number): boolean =>
    wraps
      ? position >= selection.start || position < selection.end
      : position >= selection.start && position < selection.end;
  return findSites(residues, catalogue).filter((site) => inside(site.cut) || inside(site.position))
    .length;
}

/**
 * `1-2,758 + 3,348-7,235 (6,646 bp)`.
 *
 * Spans are half-open internally and 1-based inclusive to the reader, the same
 * convention the status bar and the sequence view use.
 */
function keptArcs(facts: VectorPreparationFacts): string {
  const arcs = facts.kept.map((arc) => `${grouped(arc.start + 1)}-${grouped(arc.end)}`);
  return `${arcs.length === 0 ? "nothing" : arcs.join(" + ")} (${grouped(
    facts.retainedLength,
  )} bp)`;
}

function replacedSentence(
  removed: RangeSpan | null,
  junction: Junction | null,
  kept: string,
  cuts: string,
): string {
  if (removed === null) return `Open${cuts}; keep ${kept}`;
  const acrossOrigin = removed.start >= removed.end;
  const text = acrossOrigin
    ? `Replace ${grouped(removed.start + 1)}-${grouped(removed.end)} across the origin`
    : `Replace ${grouped(removed.start + 1)}-${grouped(removed.end)} (${grouped(
        removed.end - removed.start,
      )} bp)`;
  const opening = junction === null ? "" : ` and open at ${grouped(junction.position + 1)}`;
  return `${text}${cuts}; keep ${kept}${opening}`;
}
