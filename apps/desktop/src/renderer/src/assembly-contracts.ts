/**
 * The frozen cross-lane assembly contracts (plan GP0).
 *
 * These five shapes are the one vocabulary the Gibson/HiFi next wave shares:
 * the wizard's input, the science-facing prepared part, the resolved junction,
 * the selected product projection and the readiness remedy. They are additive
 * types over the shipped models, not a second implementation: each field maps
 * to an existing authority and is covered by the assembly tests.
 *
 * Two rules make the set usable by parallel lanes:
 *
 * 1. `assemblyInputSignature` is the provenance key: it answers "does this
 *    answer still correspond to these source revisions?". It covers
 *    molecule-affecting input (source identity and revision, span, orientation,
 *    topology, preparation, primer sequence, overlap, requested topology) and
 *    nothing display-only (names, selection, focus, theme). An answer stored
 *    under another signature must not be adopted. It is not the plan
 *    invalidation key: "is this the same computed plan?" (mode, fragment
 *    drafts, options, resolved overlap semantics) is answered by
 *    `assemblyPlanKey` in `assembly-plan-key.ts`. The two keys have different
 *    domains and must not be merged; neither one replaces the other.
 * 2. A junction is a terminal match between two prepared parts, never a primer
 *    tail. `PreparedPart.tails` and `ResolvedJunction.homology` are separate
 *    fields so a 40 bp tail cannot be reported as an 80 bp shared homology.
 *
 * Coordinator-owned for the whole wave: a lane that needs a different field
 * returns a contract amendment, it does not edit this file.
 */
import type { Feature, Primer, Span } from "@slapgene/core";
import type { DnaEnd, GibsonPcrPrimer } from "@slapgene/science";

import type { AssemblyMode, AssemblyWarning } from "./assembly-model";
import type {
  ReadinessPhase,
  ReadinessReason,
  ReadinessRemedy,
  RemedyTarget,
} from "./assembly-readiness";

export type { ReadinessRemedy, RemedyTarget };
import type { DigestPhysicalEnd, VectorPreparation } from "./vector-preparation";

export type { DigestPhysicalEnd };

/**
 * Bumped only by the coordinator when a frozen shape changes incompatibly.
 * The value is part of the input signature, so a bump invalidates every stored
 * answer instead of letting an older answer be adopted by a newer reader.
 */
export const ASSEMBLY_CONTRACT_VERSION = 1;

/** The resolved protein/DNA default the wizard shows when nothing is typed. */
export const DEFAULT_PRIMER_TARGET_TM_CELSIUS = 60;
/** The legacy terminal-homology default both Gibson and In-Fusion ship. */
export const DEFAULT_OVERLAP_BASES = 20;

export type AssemblyPartRole = "vector" | "insert";
export type AssemblyTopology = "linear" | "circular";
export type AssemblyOrientation = "+" | "-";

/* ------------------------------------------------------------------------- *
 * 1. AssemblyInputSnapshot — everything the answer depends on, nothing else
 * ------------------------------------------------------------------------- */

/**
 * How one part reaches the assembly. This is the wizard's own vocabulary
 * (`FragmentSourceMode` plus the vector's preparation), widened to one enum so
 * the signature does not have to serialize two unrelated discriminants.
 */
export type AssemblyPartMethod = "direct" | "pcr" | "restriction" | "none";

/** One ordered part of the requested assembly: the vector first, then inserts. */
export interface AssemblyInputPart {
  /**
   * Stable identity of this occurrence, not of the source document. The same
   * document used twice has two occurrence IDs, which is what keeps repeated
   * sources and their annotations separate.
   */
  readonly occurrenceId: string;
  readonly role: AssemblyPartRole;
  /** The source molecule, or null when the part was pasted or is unresolved. */
  readonly sourceDocumentId: string | null;
  /** The source revision the plan was made against; null when unknown. */
  readonly sourceRevision: number | null;
  /** 0-based half-open source window; `start >= end` wraps a circular origin. */
  readonly span: Span | null;
  readonly orientation: AssemblyOrientation;
  /** The source molecule's topology, which decides whether a wrap is legal. */
  readonly topology: AssemblyTopology;
  readonly method: AssemblyPartMethod;
  /** The resolved vector preparation; inserts carry null. */
  readonly preparation: VectorPreparation | null;
  /** The requested annealing Tm for this part's pair, resolved to a number. */
  readonly annealingTargetTmCelsius: number;
  /** The edited or designed pair's full 5'->3' sequences, when the part has one. */
  readonly primers: { readonly forward: string; readonly reverse: string } | null;
}

/**
 * The snapshot a run answers. `parts` order *is* the assembly order, so the
 * order has one representation and cannot drift from an index field.
 */
export interface AssemblyInputSnapshot {
  readonly contractVersion: number;
  readonly mode: AssemblyMode;
  readonly requestedTopology: AssemblyTopology;
  /** Minimum terminal homology per junction, in bases. */
  readonly overlapBases: number;
  readonly parts: readonly AssemblyInputPart[];
  /** `assemblyInputSignature` of this snapshot. */
  readonly signature: string;
}

/** A snapshot before its signature is computed. */
export type AssemblySnapshotInput = Omit<AssemblyInputSnapshot, "contractVersion" | "signature">;

/**
 * Canonicalise one vector preparation: a fixed field order per kind, so two
 * equal preparations built by different code paths serialize identically.
 */
function preparationKey(preparation: VectorPreparation | null): unknown {
  if (preparation === null) return null;
  switch (preparation.kind) {
    case "whole":
      return ["whole", preparation.topology];
    case "direct-linear":
      return ["direct-linear"];
    case "insertion-point":
      return ["insertion-point", preparation.position];
    case "single-cut":
      return [
        "single-cut",
        preparation.cut.enzyme,
        preparation.cut.cut,
        preparation.cut.recognition,
        preparation.cut.strand,
      ];
    case "replace-region":
      return [
        "replace-region",
        preparation.removed.kind,
        preparation.removed.start,
        preparation.removed.end,
      ];
    case "replace-between-cuts":
      return [
        "replace-between-cuts",
        [
          preparation.first.enzyme,
          preparation.first.cut,
          preparation.first.recognition,
          preparation.first.strand,
        ],
        [
          preparation.second.enzyme,
          preparation.second.cut,
          preparation.second.recognition,
          preparation.second.strand,
        ],
      ];
    case "pcr-whole":
      return ["pcr-whole", preparation.junction.position, preparation.junction.kind];
  }
}

function spanKey(span: Span | null): unknown {
  return span === null ? null : [span.kind, span.start, span.end];
}

/**
 * The stable serialization of a snapshot's molecule-affecting input: the
 * provenance key. It answers "do these sources still vouch for this answer?",
 * not "is this the same computed plan?"; the plan's content identity is
 * `assemblyPlanKey` in `assembly-plan-key.ts`, and the two keys are never
 * merged.
 *
 * Names, labels, selections, focus and theme are deliberately absent: changing
 * them must not invalidate a computed product. Anything else, including the
 * source revision, invalidates it.
 */
export function assemblyInputSignature(input: AssemblySnapshotInput): string {
  return JSON.stringify([
    ASSEMBLY_CONTRACT_VERSION,
    input.mode,
    input.requestedTopology,
    input.overlapBases,
    input.parts.map((part) => [
      part.occurrenceId,
      part.role,
      part.sourceDocumentId,
      part.sourceRevision,
      spanKey(part.span),
      part.orientation,
      part.topology,
      part.method,
      preparationKey(part.preparation),
      part.annealingTargetTmCelsius,
      part.primers === null ? null : [part.primers.forward, part.primers.reverse],
    ]),
  ]);
}

/** Fill the contract version and signature; the input object is unchanged. */
export function buildAssemblyInputSnapshot(input: AssemblySnapshotInput): AssemblyInputSnapshot {
  return {
    contractVersion: ASSEMBLY_CONTRACT_VERSION,
    mode: input.mode,
    requestedTopology: input.requestedTopology,
    overlapBases: input.overlapBases,
    parts: input.parts,
    signature: assemblyInputSignature(input),
  };
}

/** True when two snapshots describe different molecules or settings. */
export function inputChanged(
  previous: AssemblyInputSnapshot,
  next: AssemblySnapshotInput,
): boolean {
  return previous.signature !== assemblyInputSignature(next);
}

/* ------------------------------------------------------------------------- *
 * 2. PreparedPart — the oriented dsDNA the assembly actually consumes
 * ------------------------------------------------------------------------- */

/**
 * One source interval mapped onto a prepared part. `intervals` tile
 * `[0, length)` in order; a wrapped source window is one interval with
 * `sourceEnd <= sourceStart` and `wraps = true`.
 */
export interface PreparedSourceInterval {
  readonly preparedStart: number;
  readonly preparedEnd: number;
  readonly sourceStart: number;
  /** `sourceEnd <= sourceStart` means the interval crosses the source origin. */
  readonly sourceEnd: number;
  readonly wraps: boolean;
}

/** The science's primer fact, unchanged; the alias keeps one authoritative shape. */
export type PreparedPrimer = GibsonPcrPrimer;

/** The PCR product a template part consumes, in the science's coordinates. */
export interface PreparedAmplicon {
  readonly residues: string;
  readonly length: number;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly wraps: boolean;
}

export interface PartDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly severity: "info" | "warning" | "error";
}

/**
 * One part as the assembly consumes it. `residues` is the oriented 5'->3' top
 * strand; `origin` is the 0-based source coordinate of `residues[0]`. The
 * primer tails are `tails`/`primers`, never part of `intervals`.
 */
export interface PreparedPart {
  readonly occurrenceId: string;
  readonly role: AssemblyPartRole;
  readonly name: string;
  readonly residues: string;
  readonly length: number;
  readonly topology: AssemblyTopology;
  readonly orientation: AssemblyOrientation;
  readonly origin: number;
  readonly intervals: readonly PreparedSourceInterval[];
  readonly primers: { readonly forward: PreparedPrimer; readonly reverse: PreparedPrimer } | null;
  /** The 5' homology (and half-site) bases each primer adds; null without a pair. */
  readonly tails: { readonly forward: string; readonly reverse: string } | null;
  readonly amplicon: PreparedAmplicon | null;
  /** Empty until GP10 models physical ends. */
  readonly digestEnds: readonly DigestPhysicalEnd[];
  readonly diagnostics: readonly PartDiagnostic[];
}

/* ------------------------------------------------------------------------- *
 * 3. ResolvedJunction — the actual shared terminal sequence, not the tail
 * ------------------------------------------------------------------------- */

/** One prepared part's side of a junction: the matched terminal interval. */
export interface JunctionSideMatch {
  readonly occurrenceId: string;
  readonly preparedStart: number;
  readonly preparedEnd: number;
  /** `preparedEnd <= preparedStart` means the match wraps that part's origin. */
  readonly wraps: boolean;
  /** The science's orientation of this prepared side, when it published one. */
  readonly orientation?: AssemblyOrientation;
}

/**
 * The overlap Tm, tagged by how it was obtained. A tail's Tm is never reported
 * here: this is the Tm of `ResolvedJunction.homology.sequence`.
 */
export type JunctionOverlapTm =
  | { readonly kind: "computed"; readonly celsius: number }
  | { readonly kind: "model"; readonly celsius: number; readonly model: string }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface JunctionCaution {
  readonly code: string;
  readonly message: string;
}

/** One fusion point of the selected product, in product order. */
export interface ResolvedJunction {
  /** Boundary index in product order; the closure is last on a circle. */
  readonly index: number;
  readonly left: JunctionSideMatch;
  readonly right: JunctionSideMatch;
  readonly leftName: string;
  readonly rightName: string;
  /** True for the circular closing join (last part back onto the first). */
  readonly closure: boolean;
  /** The exact terminal sequence both prepared parts share. */
  readonly homology: { readonly sequence: string; readonly length: number };
  readonly overlapTm: JunctionOverlapTm;
  /** Placement in `SelectedProductProjection.residues`; null when unplaced. */
  readonly product: {
    readonly start: number;
    readonly end: number;
    readonly wraps: boolean;
  } | null;
  readonly cautions: readonly JunctionCaution[];
}

/* ------------------------------------------------------------------------- *
 * 4. SelectedProductProjection — the one derivation every surface reads
 * ------------------------------------------------------------------------- */

export interface ProductCompositionEntry {
  readonly occurrenceId: string;
  readonly role: AssemblyPartRole;
  readonly name: string;
  readonly orientation: AssemblyOrientation;
}

/** One prepared part's surviving window, on the source and on the product. */
export interface ProductContribution {
  readonly occurrenceId: string;
  readonly orientation: AssemblyOrientation;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly productStart: number;
  readonly productEnd: number;
  readonly wraps: boolean;
}

export interface ProductAnnotationRefusal {
  readonly name: string;
  readonly reason: string;
}

/**
 * The selected product, science-authoritative. Preview, export, footer and
 * History read this one value; none of them may recompute residues or remap
 * annotations independently.
 */
export interface SelectedProductProjection {
  readonly selection: { readonly index: number; readonly count: number };
  readonly residues: string;
  readonly length: number;
  readonly topology: AssemblyTopology;
  readonly composition: readonly ProductCompositionEntry[];
  readonly contributions: readonly ProductContribution[];
  readonly junctions: readonly ResolvedJunction[];
  /** Remapped annotations, already restricted to what the product can express. */
  readonly features: readonly Feature[];
  readonly primers: readonly Primer[];
  /** Features the product cannot carry at all. */
  readonly excludedFeatures: readonly ProductAnnotationRefusal[];
  /** Features kept clipped at a junction, with their surviving bases. */
  readonly partialFeatures: readonly ProductAnnotationRefusal[];
  readonly warnings: readonly AssemblyWarning[];
}

/* ------------------------------------------------------------------------- *
 * 5. ReadinessRemedy — one current blocker, one actionable target
 * ------------------------------------------------------------------------- */

/**
 * One secondary diagnostic. It never replaces the current remedy; the panel may
 * show it under the one blocking sentence.
 */
export interface ReadinessDiagnostic {
  readonly code: string;
  readonly message: string;
}

/**
 * The wizard publishes exactly one current remedy; diagnostics are secondary.
 * A `ready` or `calculating` phase carries no blocker.
 */
export interface ReadinessContract {
  readonly phase: ReadinessPhase;
  readonly remedy: ReadinessRemedy | null;
  readonly diagnostics: readonly ReadinessDiagnostic[];
}

/** Wrap an existing reason as a remedy, keeping every frozen field. */
export function asReadinessRemedy(
  reason: ReadinessReason,
  target: RemedyTarget | null = null,
): ReadinessRemedy {
  return {
    code: reason.code,
    message: reason.message,
    tab: reason.tab,
    nextAction: reason.nextAction,
    target,
  };
}

/**
 * The one blocker to show: the first candidate in wizard step order that has
 * one. Callers pass candidates already ordered; this function never reorders.
 */
export function firstRemedy(
  candidates: readonly (ReadinessRemedy | null)[],
): ReadinessRemedy | null {
  for (const candidate of candidates) {
    if (candidate !== null) return candidate;
  }
  return null;
}

/* ------------------------------------------------------------------------- *
 * 6. JunctionEvidenceProjection — the method-independent read-only facade
 * ------------------------------------------------------------------------- *
 *
 * CU06's delegated projection contract: one shape the reaction schematic
 * (CU07) and the join-evidence panel (CU08) read, built only from facts the
 * science already published. It computes nothing, infers no chemistry, and
 * never derives a cut, match, closure, compatibility or attachment from a
 * label, an offset or readiness alone. A ready result that carries no
 * authoritative evidence for a junction reports that junction `unavailable`
 * with a reason instead of inventing one. Source context stays separate from
 * the oriented prepared sides, and pending never carries product coordinates.
 */

/**
 * The authoritative terminal evidence for one junction, tagged by how it was
 * obtained.
 *
 * - `homology`: the actual shared terminal sequence, its length, and the real
 *   shared interval it occupies in the product, all carried by identity from
 *   the science's resolved match (Gibson/HiFi/In-Fusion). The shared interval
 *   is the retained copy of the homology, not the fusion boundary; it keeps its
 *   own `wraps` and is null while the science left the junction unplaced. This
 *   is never a primer-tail length.
 * - `physical-ends`: the science's own cohesive/blunt end chemistry on each
 *   prepared side. Restriction ligation emits this tag, carrying by identity the
 *   two prepared ends its compatibility check already joined; no compatibility
 *   verdict and no enzyme attribution is inferred here.
 * - `unavailable`: no authoritative evidence for this junction; `reason` says
 *   why in concise user-facing terms. Nothing is inferred in its place.
 */
type JunctionEvidence =
  | {
      readonly kind: "homology";
      readonly sequence: string;
      readonly length: number;
      /** The real shared interval in product coordinates, by identity; null when unplaced. */
      readonly interval: {
        readonly start: number;
        readonly end: number;
        readonly wraps: boolean;
      } | null;
    }
  | { readonly kind: "physical-ends"; readonly left: DnaEnd; readonly right: DnaEnd }
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * The explicit outcome of one projected junction. `resolved` carries
 * authoritative evidence, `unavailable` does not, and `pending` marks a join
 * that has no product coordinates yet. It is never a derived compatibility
 * verdict.
 */
type JunctionProjectionStatus = "resolved" | "pending" | "unavailable";

/**
 * One oriented prepared part side of a resolved junction, over already-published
 * science facts only. It is the terminal evidence the Join evidence view reads:
 * the source occurrence and part, which end of that part meets the join and its
 * prepared orientation, the oriented 5'->3' terminal sequence, and either the
 * homology's prepared interval or the physical end chemistry.
 */
export interface JunctionTerminalSide {
  readonly occurrenceId: string | null;
  readonly partName: string;
  readonly junctionSide: "left" | "right";
  readonly partEnd: "left" | "right" | null;
  readonly orientation: AssemblyOrientation | null;
  /** Oriented 5'->3' terminal sequence on this prepared side, or null unavailable. */
  readonly sequence: string | null;
  /** Physical end chemistry for restriction ligation joins; null for homology. */
  readonly physicalEnd: DnaEnd | null;
  readonly preparedStart: number | null;
  readonly preparedEnd: number | null;
  readonly wraps: boolean | null;
}

/**
 * One junction as the method-independent facade sees it, over already-published
 * facts only. The fusion boundary is a coordinate distinct from the shared
 * interval (which the homology evidence carries); display context windows are
 * not carried here.
 */
export interface JunctionEvidenceProjection {
  /** Stable identity of the product candidate this junction belongs to. */
  readonly candidateKey: string;
  /** Stable identity of this result junction within its candidate. */
  readonly junctionKey: string;
  readonly status: JunctionProjectionStatus;
  /**
   * The fusion boundary coordinate in product coordinates, following the
   * existing Product-tab presentation convention. Null while the junction is
   * unplaced, pending, or the source cannot tell. Distinct from the shared
   * interval carried by the homology evidence.
   */
  readonly fusionBoundary: number | null;
  /**
   * True for the circular closing join. Null when the source cannot tell per
   * join; false is never asserted without an authority. Gibson and restriction
   * ligation both report it per join from their own resolved facts.
   */
  readonly closure: boolean | null;
  /**
   * True when the shared interval crosses the product origin. Null when the
   * source cannot tell; false is never asserted without an authority.
   */
  readonly wraps: boolean | null;
  readonly evidence: JunctionEvidence;
  /** The tagged overlap Tm, carried by identity; never recomputed here. */
  readonly overlapTm: JunctionOverlapTm;
  /**
   * The left/right oriented prepared spans, carried by identity; empty when the
   * source publishes none. Gibson carries its two oriented spans; restriction
   * ligation publishes prepared ends but no oriented occurrence spans.
   */
  readonly sides: readonly JunctionSideMatch[];
  /**
   * The left/right oriented terminal evidence when resolved; empty when pending
   * or unavailable, or when the source has no producer authority.
   */
  readonly terminalSides: readonly JunctionTerminalSide[];
  /**
   * True only when the science result itself validated that join; null when no
   * explicit verdict exists. Never inferred from labels or positions.
   */
  readonly compatible: boolean | null;
}
