/**
 * Wizard planning for the Gibson / In-Fusion assembly dialog.
 *
 * This module is the pure planning layer between the three-tab wizard and the
 * one science request in `assembly-model.ts`. It picks the vector's region,
 * rotates a circular vector so a chosen cut site sits at the origin, slices
 * each insert's region, applies each row's orientation, and emits the ordered
 * draft list. It never joins, trims, searches a junction or picks an
 * orientation: `gibson-assembly` / `in-fusion-assembly` remain the only
 * assembler, and its answer is presented unranked.
 *
 * Coordinates follow core: a region is a 0-based half-open `Span`, and a caret
 * span is an insertion point. Rotation and slicing are index work
 * (`residues.slice(cut) + residues.slice(0, cut)` and `slice(start, end)`);
 * orientation reversal calls `@slapgene/science`'s IUPAC-aware
 * `reverseComplement`, the function the `reverse-complement` operation wraps,
 * and never a local complement table.
 *
 * The Gibson slice adds two planning seams without adding science:
 * - the Vector tab's three linearisation modes (`restriction`, `pcr`,
 *   `direct`). Restriction sites and cuts come from `@slapgene/science`'s
 *   `findSites` over `openEnzymeDefinitions()`; the plan only rotates and
 *   slices the vector at those cuts. Direct mode is limited to an already
 *   linear vector. PCR mode plans the whole molecule as a linear amplicon; the
 *   primer pair and amplicon come from the science operations in
 *   `assembly-model.ts`.
 * - a template row carries the designed amplicon instead of its source region;
 *   `planFragment` refuses by name when the design has not run. `PlannedPart`
 *   additionally carries the designed primer pair and amplicon as read-only
 *   metadata; `attachPrimerDesigns` attaches them to a plan without changing
 *   any residue.
 */
import type { Span } from "@slapgene/core";
import {
  findSites,
  openEnzymeDefinitions,
  reverseComplement,
  type EnzymeDefinition,
} from "@slapgene/science";

import {
  resolveGibsonContributions,
  type GibsonPartContribution,
  type ResolvedGibsonContributions,
} from "./assembly-contribution";
import {
  parsePastedFragment,
  type AssemblyFragmentDraft,
  type GibsonProductSource,
} from "./assembly-model";
import {
  resolveVectorPreparation,
  type ResolvedCut,
  type VectorPreparation,
  type VectorPreparationFacts,
  type VectorPreparationRequest,
} from "./vector-preparation";

/** Forward strand keeps the planned residues; reverse uses the science helper. */
export type Orientation = "+" | "-";

/** How the Vector tab picks the vector's contribution. */
export type VectorRegionChoice = "whole" | "selection" | "insertion";

/**
 * The Gibson Vector tab's three linearisation choices. `restriction` opens the
 * circular vector at a chosen cut (or removes the span between two cuts);
 * `pcr` uses the whole molecule as the PCR amplicon (the primers carry no
 * Gibson extensions); `direct` uses an already-linear vector unchanged.
 */
export type VectorLinearization = "restriction" | "pcr" | "direct" | "replace-region";

/** How a fragment row picks its contribution. */
export type FragmentRegionChoice = "whole" | "selection";

/** How a Gibson fragment row reaches the assembly. */
export type FragmentSourceMode = "template" | "direct";

/** One restriction cut as the Vector tab lists it. */
export interface VectorCutSite {
  readonly enzyme: string;
  /** 0-based recognition-site start. */
  readonly siteStart: number;
  /** 0-based top-strand nick. */
  readonly cut: number;
  readonly strand: 1 | -1;
  /** The guide's label, e.g. `SmaI (691)`: the 1-based top-strand nick. */
  readonly label: string;
}

/**
 * One `Site of insertion` choice. A single cut linearises the vector there; a
 * pair removes the clockwise span between the two cuts (the second enzyme's
 * cut is `endCut`).
 */
export interface VectorInsertionSite {
  readonly key: string;
  readonly label: string;
  readonly enzyme: string;
  readonly secondEnzyme: string | null;
  readonly cut: number;
  readonly endCut: number | null;
}

/** One designed primer as the PCR design reports it. */
export interface PlannedPrimer {
  readonly name: string;
  readonly sequence: string;
  readonly bindingRegion: string;
  readonly tail: string;
  readonly overlapLength: number;
  /** Annealing-duplex Tm of `bindingRegion`, from the science output. */
  readonly tmCelsius: number | null;
  /** Tm of the 5' homology tail, or null when the tail is shorter than 2 bases. */
  readonly overlapTmCelsius: number | null;
  readonly gcPercent: number;
  /**
   * 0-based start of the primer's footprint in the original source molecule.
   * Present when a design amplified the source itself (inverse or insert PCR),
   * so the Vector/Fragment tabs can show the binding position the user needs.
   */
  readonly bindingStart?: number | null;
  /** 0-based half-open end of the source footprint; `end <= start` wraps the origin. */
  readonly bindingEnd?: number | null;
  /** The source strand the primer reads; absent when the design cannot say. */
  readonly strand?: "+" | "-";
}

export interface PlannedPrimerPair {
  readonly forward: PlannedPrimer;
  readonly reverse: PlannedPrimer;
}

/** One PCR product: its residues and the source span it amplifies. */
export interface PlannedAmplicon {
  readonly residues: string;
  readonly length: number;
  /** 0-based half-open source span of the template region amplified. */
  readonly start: number;
  readonly end: number;
  /** Length of the source region before the tails were added. */
  readonly sourceLength: number;
  /**
   * True when the amplified source region crosses its molecule's origin, so
   * `end <= start` is a wrap rather than an empty range. Carried from the
   * science amplicon; absent on amplicons that predate the field.
   */
  readonly wraps?: boolean;
}

/** One row's designed pair and its amplified product. */
export interface WizardPrimerDesign {
  readonly rowKey: string;
  readonly pair: PlannedPrimerPair;
  readonly amplicon: PlannedAmplicon;
}

/** The Vector tab's restriction choice. */
export interface VectorCutSelection {
  readonly enzyme: string;
  readonly secondEnzyme: string | null;
  readonly cut: number;
  readonly endCut: number | null;
}

/** The Gibson Vector tab's initial state from the captured selection. */
export interface GibsonVectorDefaults {
  readonly mode: VectorLinearization;
  readonly enzyme: string;
  readonly cutKey: string;
}

/** One open DNA document as a source for the vector or a fragment row. */
export interface WizardSourceDocument {
  readonly documentId: string;
  readonly name: string;
  readonly residues: string;
  readonly topology: "linear" | "circular";
}

/**
 * The source coordinates a planned part's residues came from, before
 * orientation. `span` wraps once when `start >= end`, the core circular
 * convention; a pasted row has no document and no span.
 */
export interface PlannedPartSource {
  readonly documentId: string;
  readonly span: Span | null;
  /** The resolved vector preparation; null for an insert or an unresolved plan. */
  readonly preparation: VectorPreparation["kind"] | null;
}

/**
 * One planned part (the vector or an insert) after region and orientation.
 * `origin` is the 0-based source coordinate the planned residues start at, so
 * the dialog can name the region it sends without re-deriving it.
 */
export interface PlannedPart {
  readonly rowKey: string;
  readonly name: string;
  readonly residues: string;
  readonly topology: "linear" | "circular";
  readonly orientation: Orientation;
  readonly origin: number;
  readonly length: number;
  /** The designed pair when this part is a PCR amplicon. */
  readonly primers?: PlannedPrimerPair;
  /** The designed amplicon this part uses, when it is a PCR template row. */
  readonly amplicon?: PlannedAmplicon;
  /** Where the residues came from; absent when the part does not know. */
  readonly source?: PlannedPartSource;
  /**
   * GX1: the source document's topology, kept separately from the planned
   * part's topology. A circular document has no physical ends; rotating its
   * serialized origin never creates them.
   */
  readonly sourceTopology?: "linear" | "circular";
  /**
   * GX1/GX2: where the planned residues' ends come from. A typed range is a
   * design region, not a prepared molecule; only a real preparation or an
   * explicitly declared supplied linear fragment supplies physical ends.
   */
  readonly physicalEnds?: PartPhysicalEnds;
  /** GX2: an explicit provenance declaration, never inferred from a typed range. */
  readonly preparationDeclaration?: "declared-prepared-linear" | "synthetic";
}

export type PartPhysicalEnds =
  | "none"
  | "design-region"
  | "declared-prepared-linear"
  | "restriction"
  | "pcr";

/** One named refusal; the science refusals keep their own code and message. */
export interface NamedRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

/**
 * One restriction half-site the primer dialog can ask the science to restore.
 * It is derived from the site search, never from a motif scan here: the
 * `recognition` is the concrete top-strand occurrence the search matched and
 * `cutOffset` is its top-strand nick minus its start.
 */
export interface PrimerRegenerationTarget {
  readonly primer: "forward" | "reverse";
  readonly enzyme: string;
  /** The label the Vector tab shows, e.g. `SmaI (64)`. */
  readonly label: string;
  /** The top-strand occurrence, uppercase `A`/`C`/`G`/`T` only. */
  readonly recognition: string;
  /** 0-based top-strand nick inside `recognition`. */
  readonly cutOffset: number;
}

export type PrimerRegenerationOutcome =
  | { readonly ok: true; readonly target: PrimerRegenerationTarget }
  | NamedRefusal;

/** A 0-based half-open span mapped back into the original molecule's frame. */
export interface OriginalSpan {
  readonly start: number;
  readonly end: number;
  /** True when the span crosses the original origin and needs two ranges. */
  readonly wraps: boolean;
}

export type PartPlanOutcome =
  | {
      readonly ok: true;
      readonly part: PlannedPart;
      /** The declared vector preparation, when the intent was resolved. */
      readonly facts?: VectorPreparationFacts;
    }
  | NamedRefusal;

export type SequenceOutcome = { readonly ok: true; readonly residues: string } | NamedRefusal;

/** The complete plan: the vector (null for a vector-free assembly), then the inserts in row order. */
export interface WizardPlan {
  readonly vector: PlannedPart | null;
  readonly fragments: readonly PlannedPart[];
  /** The vector first when there is one, then the fragments in row order. */
  readonly parts: readonly PlannedPart[];
  /** The vector's declared preparation, when the plan resolved one. */
  readonly vectorPreparation?: VectorPreparationFacts;
}

export type WizardPlanOutcome = { readonly ok: true; readonly plan: WizardPlan } | NamedRefusal;

/** The Vector tab's request. */
export interface VectorPlanRequest {
  readonly source: WizardSourceDocument | null;
  readonly region: VectorRegionChoice;
  /** The selection captured when the dialog opened, on the active document. */
  readonly selection: Span | null;
  /** The 0-based insertion/rotation point when the user set one. */
  readonly position: number | null;
  /** Keep a circular vector's topology, or linearise it at the insertion point. */
  readonly linearise: boolean;
  readonly orientation: Orientation;
  /**
   * Gibson's three linearisation choices. When absent the legacy
   * whole/selection/insertion-point path is used (In-Fusion and Golden Gate).
   */
  readonly linearization?: VectorLinearization;
  /** The chosen restriction cut or cut pair, for `restriction` mode. */
  readonly cutSite?: VectorCutSelection | null;
  /**
   * In-Fusion/Golden Gate legacy path: a captured selection or insertion point
   * is a design region on the intact circle, not a Gibson physical preparation.
   * Only the wizard's non-terminal-homology path sets this.
   */
  readonly legacyRegionPath?: boolean;
}

/** One Fragments tab row's request. */
export interface FragmentPlanRequest {
  readonly rowKey: string;
  readonly name: string;
  /** An open document row; null when `pasted` is used. */
  readonly source: WizardSourceDocument | null;
  /** The pasted text; null when `source` is used. */
  readonly pasted: string | null;
  readonly region: FragmentRegionChoice;
  readonly selection: Span | null;
  readonly orientation: Orientation;
  /**
   * Gibson's fragment source choice. `template` requires a designed
   * `amplicon`; `direct` (or absent) uses the source region exactly as before.
   */
  readonly sourceMode?: FragmentSourceMode;
  /**
   * The designed PCR product a template row sends instead of its source
   * region. It is already on the row's chosen strand; `planFragment` must not
   * reverse-complement it again.
   */
  readonly amplicon?: PlannedAmplicon | null;
  /**
   * GX2: explicit provenance for supplied linear DNA. Absent means the row has
   * not declared physical ends; a typed range alone never sets it.
   */
  readonly preparationDeclaration?: "declared-prepared-linear" | "synthetic";
}

function refusal(code: string, message: string): NamedRefusal {
  return { ok: false, code, message };
}

/**
 * Rotate a circular molecule so `cut` becomes the first base. A cut at 0 (or
 * at the molecule's full length) is unchanged. Purely an index operation.
 */
export function rotateCircular(residues: string, cut: number): SequenceOutcome {
  if (residues.length === 0) {
    return refusal(
      "assembly.wizard.empty-molecule",
      "The molecule has no residues, so there is no cut position to rotate",
    );
  }
  if (!Number.isSafeInteger(cut) || cut < 0) {
    return refusal(
      "assembly.wizard.invalid-position",
      `The cut position ${String(cut)} is not a non-negative whole number`,
    );
  }
  const position = cut % residues.length;
  return {
    ok: true,
    residues: `${residues.slice(position)}${residues.slice(0, position)}`,
  };
}

/**
 * Slice one 0-based half-open range; a caret is an insertion point, not a slice.
 *
 * `end < start` is the core circular wrap convention: the region runs from
 * `start` to the molecule's end and continues at 0 up to `end`. Only a circular
 * molecule has that continuation, so a wrapped span on a linear source is
 * refused by name instead of being flattened into one contiguous slice.
 */
export function sliceRegion(
  residues: string,
  span: Span,
  topology: "linear" | "circular" = "linear",
): SequenceOutcome {
  if (span.kind === "caret" || span.end === span.start) {
    return refusal(
      "assembly.wizard.empty-region",
      "A caret is an insertion point, not a region; select at least one base",
    );
  }
  if (span.end < span.start) return sliceWrappedRegion(residues, span, topology);
  if (!regionInside(residues, span)) return outsideRegion(residues, span);
  return { ok: true, residues: residues.slice(span.start, span.end) };
}

/** True when every index of a contiguous span is inside the molecule. */
function regionInside(residues: string, span: Span): boolean {
  return span.start >= 0 && span.start < residues.length && span.end <= residues.length;
}

function outsideRegion(residues: string, span: Span): NamedRefusal {
  return refusal(
    "assembly.wizard.region-outside-document",
    `The range ${String(span.start)}–${String(span.end)} is outside the molecule's ${String(
      residues.length,
    )} residues`,
  );
}

/** The two-arc slice a wrapped region needs, or the named refusal. */
function sliceWrappedRegion(
  residues: string,
  span: Span,
  topology: "linear" | "circular",
): SequenceOutcome {
  if (topology !== "circular") {
    return refusal(
      "assembly.wizard.region-wraps-linear-source",
      `The range ${String(span.start)}–${String(span.end)} crosses the origin; a linear molecule has no origin to wrap, so select one contiguous range`,
    );
  }
  if (
    span.start < 0 ||
    span.start >= residues.length ||
    span.end < 0 ||
    span.end > residues.length
  ) {
    return outsideRegion(residues, span);
  }
  return {
    ok: true,
    residues: `${residues.slice(span.start)}${residues.slice(0, span.end)}`,
  };
}

/** Apply the row's orientation through the science reverse complement. */
export function orientResidues(residues: string, orientation: Orientation): string {
  return orientation === "+" ? residues : reverseComplement(residues);
}

function enzymeDefinitions(names: readonly string[]): readonly EnzymeDefinition[] {
  if (names.length === 0) return [];
  const wanted = new Set(names);
  return openEnzymeDefinitions().filter((enzyme) => wanted.has(enzyme.name));
}

/**
 * The half-site request for one chosen cut, derived from the science site
 * search. The enzyme's own recognition may be degenerate on paper (EcoRII
 * `CCWGG`); half-site restoration needs a concrete top-strand occurrence and a
 * nick strictly inside it, so those cases are refused by the same names the
 * science uses instead of being approximated. A cut the search did not report
 * is refused rather than trusting the caller's position.
 */
export function primerRegenerationTarget(
  residues: string,
  enzyme: string,
  cut: number,
  primer: "forward" | "reverse",
): PrimerRegenerationOutcome {
  const definition = enzymeDefinitions([enzyme])[0];
  if (definition === undefined) {
    return refusal(
      "assembly.wizard.regeneration-unknown-enzyme",
      `The vector plan names ${enzyme}, which is not in the restriction catalogue, so its half-site cannot be derived`,
    );
  }
  if (!/^[ACGT]+$/u.test(definition.site.toUpperCase())) {
    return refusal(
      "science.overlapping-primer-design.degenerate-recognition",
      `${enzyme}'s recognition ${definition.site} contains a degenerate code, so there is no single top-strand half-site to restore`,
    );
  }
  const site = findSites(residues, [definition]).find((entry) => entry.cut === cut);
  if (site === undefined) {
    return refusal(
      "assembly.wizard.regeneration-site-not-found",
      `${enzyme} has no ${String(cut + 1)} cut the science site search reports, so the half-site cannot be derived`,
    );
  }
  const recognition = residues
    .slice(site.position, site.position + definition.site.length)
    .toUpperCase();
  if (!/^[ACGT]+$/u.test(recognition)) {
    return refusal(
      "science.overlapping-primer-design.degenerate-recognition",
      `The ${enzyme} occurrence at ${String(site.position + 1)} reads ${JSON.stringify(recognition)}, which is not uppercase A/C/G/T`,
    );
  }
  const cutOffset = site.cut - site.position;
  if (cutOffset < 1 || cutOffset >= recognition.length) {
    return refusal(
      "science.overlapping-primer-design.cut-outside-site",
      `${enzyme} cuts at offset ${String(cutOffset)} of ${JSON.stringify(recognition)}, outside the site; a cut that does not split the recognition sequence cannot be restored by half-site logic`,
    );
  }
  return {
    ok: true,
    target: {
      primer,
      enzyme,
      label: cutLabel(enzyme, site.cut),
      recognition,
      cutOffset,
    },
  };
}

/**
 * Map a 0-based rotated span back into the original molecule's frame. The
 * planned part's `origin` is the original coordinate its first base came from,
 * so `start`/`end` are relative to it; a span that crosses the original origin
 * is reported as wrapping instead of being silently unwrapped.
 */
export function originalSpan(
  origin: number,
  size: number,
  start: number,
  end: number,
): OriginalSpan {
  if (size <= 0) return { start: 0, end: 0, wraps: false };
  const mappedStart = (origin + start) % size;
  const mappedEnd = (origin + end) % size;
  // A span ending at the original origin maps its end to 0; that is the top of
  // the frame, not an empty range, so the label ends at `size`.
  if (mappedEnd === 0 && end > 0) {
    return { start: mappedStart, end: size, wraps: false };
  }
  // The rotated span crosses the original origin only when its mapped end sits
  // before its mapped start; a span wholly past the origin maps contiguously.
  return { start: mappedStart, end: mappedEnd, wraps: mappedStart > mappedEnd };
}

/** `62–81`, or `62–200 + 1–3` when the span crosses the original origin. */
export function originalSpanLabel(span: OriginalSpan, size: number): string {
  if (span.wraps) {
    return `${String(span.start + 1)}–${String(size)} + 1–${String(span.end)}`;
  }
  return `${String(span.start + 1)}–${String(span.end)}`;
}

function cutLabel(enzyme: string, cut: number): string {
  return `${enzyme} (${String(cut + 1)})`;
}

/**
 * Every cut of the named enzymes on the vector, in ascending cut order. The
 * recognition scan and the cut offsets come from the science helpers; this
 * function only labels them the way the guide does (1-based top-strand nick).
 */
export function vectorCutSites(
  residues: string,
  enzymes: readonly string[],
): readonly VectorCutSite[] {
  if (residues.length === 0) return [];
  const definitions = enzymeDefinitions(enzymes.filter((name) => name !== ""));
  if (definitions.length === 0) return [];
  return findSites(residues, definitions).map((site) => ({
    enzyme: site.enzyme,
    siteStart: site.position,
    cut: site.cut,
    strand: site.strand,
    label: cutLabel(site.enzyme, site.cut),
  }));
}

function singleCutKey(site: VectorCutSite): string {
  return `${site.enzyme}:${String(site.cut)}`;
}

/**
 * The `Site of insertion` list. With one enzyme every cut is a choice; with a
 * second enzyme every ordered pair is a choice whose clockwise span is removed
 * from the vector (a vector region replacement). A zero-length pair is skipped
 * because it replaces nothing.
 */
export function vectorInsertionSites(
  residues: string,
  primary: string | null,
  secondary: string | null,
): readonly VectorInsertionSite[] {
  if (primary === null || primary === "") return [];
  const primarySites = vectorCutSites(residues, [primary]);
  if (secondary === null || secondary === "") {
    return primarySites.map((site) => ({
      key: singleCutKey(site),
      label: site.label,
      enzyme: site.enzyme,
      secondEnzyme: null,
      cut: site.cut,
      endCut: null,
    }));
  }
  const secondarySites = vectorCutSites(residues, [secondary]);
  const size = residues.length;
  const choices: VectorInsertionSite[] = [];
  const seen = new Set<string>();
  for (const first of primarySites) {
    for (const second of secondarySites) {
      const removed = (((second.cut - first.cut) % size) + size) % size;
      if (removed <= 0 || removed >= size) continue;
      const key = `${singleCutKey(first)}-${String(second.cut)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({
        key,
        label: `${first.label}–${cutLabel(second.enzyme, second.cut)}`,
        enzyme: first.enzyme,
        secondEnzyme: second.enzyme,
        cut: first.cut,
        endCut: second.cut,
      });
    }
  }
  return choices;
}

/**
 * The restriction site matching the selection captured when the dialog opened.
 * A caret matches a site whose nick sits on it (or whose recognition start
 * does); a range matches a site whose nick or recognition start falls inside
 * it. Nothing is guessed when no site matches.
 */
export function matchVectorSelection(
  source: WizardSourceDocument,
  selection: Span | null,
): { readonly enzyme: string; readonly site: VectorCutSite } | null {
  if (selection === null || source.residues.length === 0) return null;
  const catalogue = openEnzymeDefinitions();
  if (catalogue.length === 0) return null;
  const sites = findSites(source.residues, catalogue);
  const inside = (position: number): boolean =>
    selection.kind === "caret"
      ? position === selection.start
      : position >= selection.start && position < selection.end;
  for (const site of sites) {
    if (!inside(site.cut) && !inside(site.position)) continue;
    const entry: VectorCutSite = {
      enzyme: site.enzyme,
      siteStart: site.position,
      cut: site.cut,
      strand: site.strand,
      label: cutLabel(site.enzyme, site.cut),
    };
    return { enzyme: site.enzyme, site: entry };
  }
  return null;
}

/** A captured range or caret fixes the initial intent before any site match. */
function selectionVectorDefaults(selection: Span | null): GibsonVectorDefaults | null {
  if (selection === null) return null;
  if (selection.kind === "range") return { mode: "replace-region", enzyme: "", cutKey: "" };
  if (selection.kind === "caret") return { mode: "pcr", enzyme: "", cutKey: "" };
  return null;
}

/**
 * The initial Gibson Vector-tab state. A captured site chooses restriction
 * mode with that enzyme and cut; an already-linear vector is used directly; a
 * circular vector with no captured site starts on restriction mode with the
 * first catalogue enzyme that cuts it. A circular vector no catalogue enzyme
 * cuts starts on the PCR path, which needs no restriction site.
 */
export function gibsonVectorDefaults(
  source: WizardSourceDocument | null,
  selection: Span | null,
): GibsonVectorDefaults {
  if (source === null || source.residues.length === 0) {
    return { mode: "direct", enzyme: "", cutKey: "" };
  }
  if (source.topology === "linear") {
    return { mode: "direct", enzyme: "", cutKey: "" };
  }
  // A range is a replacement and a caret is an insertion point; neither may
  // default to a restriction nick inside the gesture. The user still chooses
  // restriction mode explicitly, and then a click matches a catalogued site.
  const selected = selectionVectorDefaults(selection);
  if (selected !== null) return selected;
  const matched = matchVectorSelection(source, selection);
  if (matched !== null) {
    return {
      mode: "restriction",
      enzyme: matched.enzyme,
      cutKey: singleCutKey(matched.site),
    };
  }
  for (const enzyme of openEnzymeDefinitions()) {
    const sites = vectorInsertionSites(source.residues, enzyme.name, null);
    const first = sites[0];
    if (first !== undefined) {
      return { mode: "restriction", enzyme: enzyme.name, cutKey: first.key };
    }
  }
  return { mode: "pcr", enzyme: "", cutKey: "" };
}

/** One planned part as the provenance span helper reads it. */
export interface GibsonProductPartInput {
  readonly name: string;
  readonly role: "vector" | "insert";
  /** The open document the part came from; empty for a pasted row. */
  readonly documentId: string;
  /**
   * Stable identity of this part occurrence, not of its source document.
   *
   * The same document used twice in one assembly is two occurrences; without
   * this the duplicate-name check would treat them as one part. Display names
   * remain labels and are never identity when an occurrence is supplied.
   */
  readonly occurrenceId?: string;
  /** The source molecule's full length. */
  readonly sourceLength: number;
  /** The part's kept contribution in product coordinates, or null when unknown. */
  readonly keptLength: number | null;
}

/** One composition entry as the science names it, plus its stable part index. */
interface GibsonProductCompositionEntry {
  readonly name: string;
  readonly orientation: Orientation;
  /**
   * The index into the planned parts, vector first. It is the science's own
   * fragment index, so it stays stable when a row is renamed between the run and
   * the annotation step.
   */
  readonly part?: number;
}

export interface GibsonProductSpanInput {
  /** The science's composition, names resolved from the planned parts. */
  readonly composition: readonly GibsonProductCompositionEntry[];
  /** The planned parts in declared order, vector first. */
  readonly parts: readonly GibsonProductPartInput[];
  /** The science's own product length. */
  readonly productLength: number;
  /**
   * The science's per-fragment kept/trimmed spans. When present they are the
   * provenance authority: they place a direct, pre-overlapped fragment that has
   * no designed kept length. Without them the older kept-length tiling is used.
   */
  readonly contributions?: readonly GibsonPartContribution[];
  /**
   * True for the vector-free entry: the planned parts are fragments only, so
   * there is no vector role to require and a single part (the closed fragment)
   * is a valid composition.
   */
  readonly vectorFree?: boolean;
}

export type GibsonProductSpanOutcome =
  | {
      readonly ok: true;
      readonly sources: readonly GibsonProductSource[];
      /**
       * The single resolution of the science's contribution spans, present only
       * when the contribution path ran. The create path hands it to the
       * provenance and contribution-window builders so no one resolves twice.
       */
      readonly resolvedContributions?: ResolvedGibsonContributions;
    }
  | NamedRefusal;

function orderText(entries: readonly { readonly name: string }[]): string {
  return entries.map((entry) => entry.name).join(" → ");
}

/** Composition must be the planned parts in order, each on the forward strand. */
function plannedOrderRefusal(
  composition: GibsonProductSpanInput["composition"],
  parts: readonly GibsonProductPartInput[],
): NamedRefusal | null {
  const planned = new Set(parts.map((part) => part.name));
  const unplanned = composition.find((entry) => !planned.has(entry.name));
  if (unplanned !== undefined) {
    return refusal(
      "assembly.gibson.composition-orientation",
      `The product places ${JSON.stringify(
        unplanned.name,
      )}, which is not one of the planned parts. Choose another product row, or run the assembly again after checking the fragment rows.`,
    );
  }
  if (composition.length !== parts.length) {
    return refusal(
      "assembly.gibson.composition-order",
      `The product places ${orderText(composition)}, not the planned ${orderText(
        parts,
      )} order. Choose another product row, or reorder the fragments so the science finds the same circle.`,
    );
  }
  for (const [index, part] of parts.entries()) {
    const placed = composition[index];
    if (placed === undefined) continue;
    if (placed.name !== part.name) {
      return refusal(
        "assembly.gibson.composition-order",
        `The product places ${orderText(composition)}, not the planned ${orderText(
          parts,
        )} order. Choose another product row, or reorder the fragments so the science finds the same circle.`,
      );
    }
    if (placed.orientation !== "+") {
      return refusal(
        "assembly.gibson.composition-orientation",
        `The product places ${JSON.stringify(
          part.name,
        )} on the reverse strand, but every row was sent already oriented. Run the assembly again after checking each row's Orientation.`,
      );
    }
  }
  return null;
}

/** Exactly one part is the vector, and it is first. */
function vectorRoleRefusal(parts: readonly GibsonProductPartInput[]): NamedRefusal | null {
  const vector = parts[0];
  if (
    vector === undefined ||
    vector.role !== "vector" ||
    parts.slice(1).some((part) => part.role === "vector")
  ) {
    return refusal(
      "assembly.gibson.provenance-unsupported",
      "The planned parts do not name exactly one vector, first, so no source span is recorded",
    );
  }
  return null;
}

function duplicatePartRefusal(parts: readonly GibsonProductPartInput[]): NamedRefusal | null {
  const identities = new Set<string>();
  for (const part of parts) {
    const identity = part.occurrenceId ?? part.name;
    if (identities.has(identity)) {
      return refusal(
        "assembly.gibson.provenance-unsupported",
        `Two parts share the occurrence ${JSON.stringify(identity)} (${JSON.stringify(
          part.name,
        )}); junction positions and provenance are keyed by part occurrence, so one source span cannot describe both`,
      );
    }
    identities.add(identity);
  }
  return null;
}

/** Every kept length is known and they tile the science's product length. */
function keptTilingRefusal(
  parts: readonly GibsonProductPartInput[],
  productLength: number,
): NamedRefusal | null {
  let total = 0;
  for (const part of parts) {
    if (part.keptLength === null || part.keptLength <= 0) {
      return refusal(
        "assembly.gibson.provenance-unsupported",
        `The kept length of ${JSON.stringify(part.name)} is unknown, so no source span is recorded`,
      );
    }
    total += part.keptLength;
  }
  if (total !== productLength) {
    return refusal(
      "assembly.gibson.provenance-unsupported",
      `The kept lengths sum to ${String(total)} bp but the science's product is ${String(
        productLength,
      )} bp, so a source span cannot be stated without guessing`,
    );
  }
  return null;
}

/**
 * Composition identity for the contribution path: each entry must name its
 * planned part by index, in declared order, on the forward strand. Names are
 * display labels and may have changed since the run; the index is the identity.
 */
function contributionCompositionRefusal(
  composition: GibsonProductSpanInput["composition"],
  parts: readonly GibsonProductPartInput[],
): NamedRefusal | null {
  if (composition.length !== parts.length) {
    return refusal(
      "assembly.gibson.composition-order",
      `The product places ${String(composition.length)} part${
        composition.length === 1 ? "" : "s"
      } but the plan declares ${String(parts.length)}`,
    );
  }
  for (const [index, part] of parts.entries()) {
    const placed = composition[index];
    if (placed === undefined) continue;
    if (placed.part === undefined) {
      return refusal(
        "assembly.gibson.provenance-unsupported",
        `The composition entry for ${JSON.stringify(
          part.name,
        )} does not name its planned part index, so the science contribution cannot be matched by a stable identity`,
      );
    }
    if (placed.part !== index) {
      return refusal(
        "assembly.gibson.composition-order",
        `The product places planned part ${String(placed.part)} at position ${String(
          index,
        )}; the science contribution is keyed by part index, so the declared order cannot be remapped`,
      );
    }
    if (placed.orientation !== "+") {
      return refusal(
        "assembly.gibson.composition-orientation",
        `The product places ${JSON.stringify(
          part.name,
        )} on the reverse strand, but every row was sent already oriented. Run the assembly again after checking each row's Orientation.`,
      );
    }
  }
  return null;
}

/**
 * Provenance from the science's published contribution spans.
 *
 * The spans are matched to planned parts by their stable index and only have to
 * tile the science's own product; a part's kept length may be unknown (a direct,
 * pre-overlapped fragment) because the span, not a subtraction, states it.
 */
function contributionSpans(input: GibsonProductSpanInput): GibsonProductSpanOutcome {
  const { composition, parts, contributions, productLength } = input;
  const orderRefusal = contributionCompositionRefusal(composition, parts);
  if (orderRefusal !== null) return orderRefusal;
  // A vector-free composition is fragments only; there is no vector role to
  // require and no first "vector" part to check.
  const roleRefusal = input.vectorFree === true ? null : vectorRoleRefusal(parts);
  if (roleRefusal !== null) return roleRefusal;
  const duplicateRefusal = duplicatePartRefusal(parts);
  if (duplicateRefusal !== null) return duplicateRefusal;
  const resolved = resolveGibsonContributions({
    contributions: contributions ?? [],
    partCount: parts.length,
    productLength,
  });
  if (!resolved.ok) return resolved;

  const sources = parts.map((part, index): GibsonProductSource => {
    const contribution = resolved.byPart.get(index);
    if (contribution === undefined) {
      throw new Error(`missing resolved contribution for part ${String(index)}`);
    }
    return {
      name: part.name,
      role: part.role,
      documentId: part.documentId,
      length: part.sourceLength,
      productSpan: {
        start: contribution.productStart,
        end: contribution.productEnd,
      },
    };
  });
  return { ok: true, sources, resolvedContributions: resolved };
}

/** The part-count guards: a vector assembly needs a vector and an insert. */
function provenanceShapeRefusal(
  parts: readonly GibsonProductPartInput[],
  vectorFree: boolean,
): NamedRefusal | null {
  if (vectorFree) {
    return parts.length === 0
      ? refusal(
          "assembly.gibson.provenance-unsupported",
          "The plan declares no parts, so no source span is recorded",
        )
      : null;
  }
  if (parts.length < 2) {
    return refusal(
      "assembly.gibson.provenance-unsupported",
      `Gibson provenance needs the vector and at least one insert; this plan has ${String(
        parts.length,
      )} part${parts.length === 1 ? "" : "s"}, so no source span is recorded`,
    );
  }
  return null;
}

/**
 * The provenance spans of a Gibson product.
 *
 * A product is placeable only when its composition is exactly the planned parts
 * in their declared order, every part is forward, and the parts' kept lengths
 * tile the science's product length exactly. The spans are then the running
 * sums of those kept lengths, so the vector occupies `0..vectorLength` and
 * every insert follows it in product order. A permutation, a reverse-oriented
 * part, a part that was not planned, or a kept length that does not tile is
 * refused by name: recording one would be a guess. Unknown compositions record
 * no sources rather than a fabricated span.
 *
 * When the science publishes contribution spans they take precedence: they are
 * matched by stable part index and tile the product exactly, which places a
 * direct, pre-overlapped fragment whose kept length the plan cannot state. The
 * resolution is returned as `resolvedContributions` so the create path can hand
 * the same validated spans to provenance and feature windows without resolving
 * again.
 */
export function gibsonProductSpans(input: GibsonProductSpanInput): GibsonProductSpanOutcome {
  const { composition, parts } = input;
  const vectorFree = input.vectorFree === true;
  const shapeRefusal = provenanceShapeRefusal(parts, vectorFree);
  if (shapeRefusal !== null) return shapeRefusal;
  if (input.contributions !== undefined && input.contributions.length > 0) {
    return contributionSpans(input);
  }
  const orderRefusal = plannedOrderRefusal(composition, parts);
  if (orderRefusal !== null) return orderRefusal;
  const roleRefusal = vectorFree ? null : vectorRoleRefusal(parts);
  if (roleRefusal !== null) return roleRefusal;
  const duplicateRefusal = duplicatePartRefusal(parts);
  if (duplicateRefusal !== null) return duplicateRefusal;
  const tilingRefusal = keptTilingRefusal(parts, input.productLength);
  if (tilingRefusal !== null) return tilingRefusal;

  let start = 0;
  const sources = parts.map((part) => {
    const kept = part.keptLength ?? 0;
    const source: GibsonProductSource = {
      name: part.name,
      role: part.role,
      documentId: part.documentId,
      length: part.sourceLength,
      productSpan: { start, end: start + kept },
    };
    start += kept;
    return source;
  });
  return { ok: true, sources };
}

/**
 * One product as the candidate filter reads it. `composition` is the science's
 * part index and orientation, never the editable row name: a name can change
 * between the run and the filter, the index cannot.
 */
export interface DeclaredProductLikeness {
  readonly residues: string;
  readonly length: number;
  readonly topology: "linear" | "circular";
  readonly composition: readonly {
    /** The index into the plan's declared parts, vector first. */
    readonly part: number;
    readonly orientation: Orientation;
  }[];
}

export type DeclaredProductsOutcome<T extends DeclaredProductLikeness> =
  | { readonly ok: true; readonly products: readonly T[] }
  | NamedRefusal;

/**
 * Keep only the science products the declared rows can express.
 *
 * A product is declarable when its composition is exactly the planned parts in
 * declared order, addressed by index, and every part is placed forward: the plan
 * already applied each row's orientation to the residues, so the draft the
 * science received is forward. A permutation, a reverse placement, a different
 * part count or an index the plan does not declare is the named
 * `assembly.wizard.candidate-not-declarable` refusal, because annotating it
 * would mean guessing which row it stands for. The selected products keep the
 * science's order; the caller's own product fields are preserved.
 */
export function selectDeclaredProducts<T extends DeclaredProductLikeness>(
  plan: WizardPlan,
  products: readonly T[],
): DeclaredProductsOutcome<T> {
  const parts = plan.parts;
  const order = parts.map(declaredRowLabel).join(" → ");
  const selected: T[] = [];
  let firstRefusal: NamedRefusal | null = null;
  for (const product of products) {
    // Each candidate is judged on its own: an undeclarable permutation is not
    // offered, but it does not suppress a declarable product beside it. Only a
    // run with no declarable candidate refuses.
    const reason = undeclarableReason(plan, product, order);
    if (reason !== null) {
      firstRefusal ??= reason;
      continue;
    }
    selected.push(product);
  }
  if (selected.length === 0) {
    return (
      firstRefusal ?? {
        ok: false,
        code: "assembly.wizard.candidate-not-declarable",
        message: `The run returned no product that places the declared parts in order (${order})`,
      }
    );
  }
  return { ok: true, products: selected };
}

/** The user-facing row label, never the internal occurrence key. */
function declaredRowLabel(part: { readonly name: string }): string {
  return part.name.trim() === "" ? "An unnamed row" : part.name;
}

/** Why this candidate cannot be annotated as the declared rows, or null. */
function undeclarableReason<T extends DeclaredProductLikeness>(
  plan: WizardPlan,
  product: T,
  order: string,
): NamedRefusal | null {
  const parts = plan.parts;
  if (product.composition.length !== parts.length) {
    return {
      ok: false,
      code: "assembly.wizard.candidate-not-declarable",
      message: `The product places ${String(product.composition.length)} part${
        product.composition.length === 1 ? "" : "s"
      }, not the ${String(parts.length)} declared (${order}); only a product with the declared parts can be annotated`,
    };
  }
  for (const [index, entry] of product.composition.entries()) {
    const placed = parts[entry.part];
    if (
      !Number.isSafeInteger(entry.part) ||
      entry.part < 0 ||
      entry.part >= parts.length ||
      placed === undefined
    ) {
      return {
        ok: false,
        code: "assembly.wizard.candidate-not-declarable",
        message: `The product places a part at index ${String(
          entry.part,
        )}, which the plan does not declare; the declared rows are ${order}`,
      };
    }
    if (entry.part !== index) {
      return {
        ok: false,
        code: "assembly.wizard.candidate-not-declarable",
        message: `The product places ${JSON.stringify(
          declaredRowLabel(placed),
        )} at position ${String(
          index + 1,
        )}, but the declared order is ${order}; a reordered product cannot be annotated`,
      };
    }
    if (entry.orientation !== "+") {
      return {
        ok: false,
        code: "assembly.wizard.candidate-not-declarable",
        message: `The product places ${JSON.stringify(
          declaredRowLabel(placed),
        )} on the reverse strand, but the plan already applied each row's orientation; only a forward placement can be expressed`,
      };
    }
  }
  return null;
}

function plannedPart(
  rowKey: string,
  name: string,
  residues: string,
  topology: "linear" | "circular",
  orientation: Orientation,
  origin: number,
  source?: PlannedPartSource,
): PlannedPart {
  return {
    rowKey,
    name,
    residues,
    topology,
    orientation,
    origin,
    length: residues.length,
    ...(source === undefined ? {} : { source }),
  };
}

/** The span the kept arcs cover, wrap-marked when it crosses the origin. */
function keptSpan(kept: readonly Span[]): Span | null {
  const first = kept[0];
  const last = kept[kept.length - 1];
  if (first === undefined || last === undefined) return null;
  return { kind: "range", start: first.start, end: last.end };
}

/**
 * The caller's cut as the typed resolver wants it. The recognition start and
 * strand come from the catalogue search when it reports this nick; a caller cut
 * the search does not report keeps the nick as its anchor and is labelled from
 * it, so the plan never invents a site.
 */
function resolvedCut(
  residues: string,
  enzyme: string,
  cut: number,
  fallbackEnzyme: string,
): ResolvedCut {
  const name = enzyme === "" ? fallbackEnzyme : enzyme;
  const site = vectorCutSites(residues, [name]).find((entry) => entry.cut === cut);
  return {
    enzyme: name,
    cut,
    recognition: site?.siteStart ?? cut,
    strand: site === undefined ? "+" : site.strand === 1 ? "+" : "-",
    label: cutLabel(name, site?.cut ?? cut),
  };
}

function preparationCuts(
  request: VectorPlanRequest,
  source: WizardSourceDocument,
): NonNullable<VectorPreparationRequest["cuts"]> | null {
  const cutSite = request.cutSite ?? null;
  if (cutSite === null) return null;
  return {
    first: resolvedCut(source.residues, cutSite.enzyme, cutSite.cut, cutSite.enzyme),
    second:
      cutSite.endCut === null
        ? null
        : resolvedCut(source.residues, cutSite.secondEnzyme ?? "", cutSite.endCut, cutSite.enzyme),
  };
}

/** A range is a replacement intent or an inverse-PCR exclusion, never a junction. */
function pcrPosition(request: VectorPlanRequest): number | null {
  if (request.selection?.kind === "range") return null;
  const cutSite = request.cutSite ?? null;
  return request.position ?? (cutSite === null ? 0 : null);
}

/**
 * The Vector tab's nullable fields as the typed preparation request. The cut or
 * cut pair is only named when the tab is in restriction mode; PCR keeps the
 * same junction precedence the legacy path used (typed position, then the
 * chosen cut, then the origin).
 */
function preparationRequest(
  request: VectorPlanRequest,
  source: WizardSourceDocument,
): VectorPreparationRequest {
  const cuts = preparationCuts(request, source);
  if (request.linearization === "restriction") {
    return {
      source,
      selection: request.selection,
      declared: "restriction",
      cuts,
      position: null,
    };
  }
  if (request.linearization === "pcr") {
    // A range is a replacement intent or an inverse-PCR exclusion, so it must
    // not borrow the tab's cut or default position. A caret, a typed position
    // and a resolved cut are all legitimate junctions.
    const range = request.selection?.kind === "range";
    return {
      source,
      selection: request.selection,
      declared: "pcr",
      cuts: range ? null : cuts,
      position: pcrPosition(request),
    };
  }
  if (request.linearization === "replace-region") {
    // The declared replacement is the only intent that removes exactly the
    // selected bases; the kept arc is its complement and must be amplified.
    return {
      source,
      selection: request.selection,
      declared: "replace-region",
      cuts: null,
      position: null,
    };
  }
  return { source, selection: request.selection, declared: "direct", cuts: null, position: null };
}

function invalidCutSiteRefusal(request: VectorPlanRequest, size: number): NamedRefusal {
  const cut = request.cutSite?.cut ?? 0;
  const firstInvalid = !Number.isSafeInteger(cut) || cut < 0 || cut >= size;
  const position = firstInvalid ? cut : (request.cutSite?.endCut ?? cut);
  const label = firstInvalid ? "cut" : "second cut";
  return refusal(
    "assembly.wizard.invalid-cut-site",
    `The ${label} position ${String(position)} is not a whole number from 0 to ${String(size - 1)}`,
  );
}

function emptyReplacedRegionRefusal(
  outcome: { readonly message: string },
  request: VectorPlanRequest,
): NamedRefusal {
  return refusal(
    "assembly.wizard.empty-replaced-region",
    request.linearization === "replace-region"
      ? outcome.message
      : "The two cut sites are the same position, so nothing would be replaced; choose a different site of insertion",
  );
}

function invalidPositionRefusal(request: VectorPlanRequest): NamedRefusal {
  return refusal(
    "assembly.wizard.invalid-position",
    `The cut position ${String(
      request.position ?? request.cutSite?.cut ?? 0,
    )} is not a non-negative whole number`,
  );
}

/**
 * The resolver's refusal in the Vector tab's own vocabulary. The dialog and its
 * tests key on the `assembly.wizard.*` codes, so a Gibson intent keeps the
 * refusal it always returned; only code the legacy path could not express (an
 * ambiguous range, for instance) travels under its own name.
 */
function legacyVectorRefusal(
  outcome: { readonly code: string; readonly message: string },
  request: VectorPlanRequest,
  size: number,
): NamedRefusal {
  switch (outcome.code) {
    case "assembly.vector.direct-requires-linear":
      return refusal(
        "assembly.wizard.direct-requires-linear",
        "A circular vector cannot be used directly as the linearized vector; linearize it with a restriction enzyme or by PCR, or make the vector linear first",
      );
    case "assembly.vector.restriction-requires-circular":
      return refusal(
        "assembly.wizard.restriction-requires-circular",
        "Restriction linearisation needs a circular vector; a linear vector is used directly or amplified by PCR",
      );
    case "assembly.vector.ambiguous-cut":
      // The ambiguity is the refusal's whole point: several catalogue sites sit
      // inside the selected range, so the wizard must name that rather than
      // tell the user to choose a site it refused to pick.
      return refusal(outcome.code, outcome.message);
    case "assembly.vector.cut-required":
    case "assembly.vector.cut-pair-required":
      return refusal(
        "assembly.wizard.no-cut-site",
        "Choose a site of insertion (a restriction cut) before running the assembly",
      );
    case "assembly.vector.invalid-cut-site":
      return invalidCutSiteRefusal(request, size);
    case "assembly.vector.empty-replaced-region":
      // A replacement declared from a range has no cut sites, so the
      // restriction wording would describe a different intent and a different
      // mistake; keep the resolver's own explanation for it.
      return emptyReplacedRegionRefusal(outcome, request);
    case "assembly.vector.invalid-position":
      return invalidPositionRefusal(request);
    default:
      return refusal(outcome.code, outcome.message);
  }
}

interface VectorCore {
  readonly residues: string;
  readonly topology: "linear" | "circular";
  readonly origin: number;
  readonly facts: VectorPreparationFacts | null;
  readonly sourceTopology?: "linear" | "circular";
  readonly physicalEnds?: PartPhysicalEnds;
}

type VectorCoreOutcome = ({ readonly ok: true } & VectorCore) | NamedRefusal;

/** The typed preparation path used when Gibson names a linearisation. */
// eslint-disable-next-line complexity -- GX wave: End provenance is a flat switch over the preparation union; adding a helper would hide the origin arithmetic it documents.
function preparedVectorCore(
  request: VectorPlanRequest,
  source: WizardSourceDocument,
): VectorCoreOutcome {
  const resolved = resolveVectorPreparation(preparationRequest(request, source));
  if (!resolved.ok) {
    return legacyVectorRefusal(resolved, request, source.residues.length);
  }
  const facts = resolved.facts;
  const junction = facts.junction;
  // The kept arc opens at the junction; the retained length drops exactly
  // the removed bases. Both come from the resolved facts, never from the
  // nullable region/cut/position fields again.
  const rotated =
    junction === null
      ? { ok: true as const, residues: source.residues }
      : rotateCircular(source.residues, junction.position);
  if (!rotated.ok) return rotated;
  // Reason: the preparation facts, never the rotation, decide which physical
  // ends exist. A serialized-origin rotation is an index operation; only a
  // declared cut/PCR/library operation can produce a linear molecule from a
  // circular source.
  const physicalEnds: NonNullable<PartPhysicalEnds> =
    facts.mechanism === "pcr"
      ? "pcr"
      : facts.mechanism === "restriction"
        ? "restriction"
        : facts.preparation.kind === "direct-linear"
          ? "declared-prepared-linear"
          : facts.preparation.kind === "whole"
            ? "none"
            : "design-region";
  return {
    ok: true,
    residues: rotated.residues.slice(0, facts.retainedLength),
    topology: facts.preparation.kind === "whole" ? "circular" : "linear",
    origin: junction?.position ?? 0,
    facts,
    sourceTopology: source.topology,
    physicalEnds,
  };
}

function selectionVectorCore(
  request: VectorPlanRequest,
  source: WizardSourceDocument,
): VectorCoreOutcome {
  const selection = request.selection;
  if (selection === null) {
    return refusal(
      "assembly.wizard.no-selection",
      "No range selection was captured when the dialog opened; choose the whole molecule, or select a range before opening the dialog",
    );
  }
  const sliced = sliceRegion(source.residues, selection, source.topology);
  if (!sliced.ok) return sliced;
  return {
    ok: true,
    residues: sliced.residues,
    topology: "linear",
    origin: selection.start,
    facts: null,
    sourceTopology: source.topology,
    physicalEnds: "design-region",
  };
}

function insertionVectorCore(
  request: VectorPlanRequest,
  source: WizardSourceDocument,
): VectorCoreOutcome {
  if (source.topology !== "circular") {
    return refusal(
      "assembly.wizard.caret-requires-circular",
      "A linear vector has no origin to rotate; choose the whole molecule, or make the vector circular first",
    );
  }
  const position = request.position ?? request.selection?.start ?? null;
  if (position === null) {
    return refusal(
      "assembly.wizard.no-insertion-point",
      "No insertion point is available; type a 0-based position or select a base before opening the dialog",
    );
  }
  const rotated = rotateCircular(source.residues, position);
  if (!rotated.ok) return rotated;
  return {
    ok: true,
    residues: rotated.residues,
    topology: "linear",
    origin: position % source.residues.length,
    facts: null,
    sourceTopology: source.topology,
    physicalEnds: "design-region",
  };
}

function lineariseVectorCore(
  request: VectorPlanRequest,
  source: WizardSourceDocument,
): VectorCoreOutcome {
  if (source.topology !== "circular") {
    return refusal(
      "assembly.wizard.rotate-requires-circular",
      "Only a circular vector can be linearised at an insertion point; a linear vector is used directly",
    );
  }
  const position = request.position ?? request.selection?.start ?? 0;
  const rotated = rotateCircular(source.residues, position);
  if (!rotated.ok) return rotated;
  return {
    ok: true,
    residues: rotated.residues,
    topology: "linear",
    origin: position % source.residues.length,
    facts: null,
    sourceTopology: source.topology,
    physicalEnds: "design-region",
  };
}

function vectorCore(request: VectorPlanRequest, source: WizardSourceDocument): VectorCoreOutcome {
  if (request.linearization !== undefined) return preparedVectorCore(request, source);
  if (request.region === "selection") return selectionVectorCore(request, source);
  if (request.region === "insertion") return insertionVectorCore(request, source);
  if (request.linearise) return lineariseVectorCore(request, source);
  return {
    ok: true,
    residues: source.residues,
    topology: source.topology,
    origin: 0,
    facts: null,
    sourceTopology: source.topology,
    physicalEnds: source.topology === "linear" ? "declared-prepared-linear" : "none",
  };
}

/**
 * GX1/GX2: a circular document has no physical ends. Rotating its serialized
 * origin or slicing a typed interval is an index operation, not a preparation.
 * Only a real supported preparation (facts present) may publish a linear part;
 * an intact circle kept whole is still allowed as a circular source.
 */
function unpreparedCircularRefusal(
  request: VectorPlanRequest,
  source: WizardSourceDocument,
  core: VectorCore,
): NamedRefusal | null {
  // The physical-end rule belongs to Gibson/HiFi, where a source must be
  // physically prepared. In-Fusion and Golden Gate use a captured selection
  // or insertion point as a design region on the intact circle, which is a
  // different chemistry and must keep its legacy path.
  if (
    request.legacyRegionPath === true ||
    source.topology !== "circular" ||
    core.facts !== null ||
    core.topology !== "linear"
  ) {
    return null;
  }
  // Reason: a sliced, opened or rotated circle is being published as a linear
  // part. Only a supported preparation supplies physical ends. A whole circle
  // kept circular is not a linear fragment and stays a valid source object.
  return refusal(
    "assembly.wizard.preparation-needed",
    "This circular source has no prepared linear ends. Select PCR linearization, a supported restriction digest, or declare an already-prepared linear DNA; a region selection does not create a molecule.",
  );
}

/** The vector's source span: the kept arc, the selection, or the whole molecule. */
function vectorSourceSpan(
  facts: VectorPreparationFacts | null,
  request: VectorPlanRequest,
  source: WizardSourceDocument,
): Span | null {
  if (facts !== null) return keptSpan(facts.kept);
  const selection = request.selection;
  if (request.linearization === undefined && request.region === "selection" && selection !== null) {
    return selection;
  }
  return { kind: "range", start: 0, end: source.residues.length };
}

/**
 * Plan the Vector tab. In Gibson's `restriction` mode the vector is opened at
 * the chosen cut (or the span between two cuts is removed); `pcr` plans the
 * whole molecule as a linear amplicon; `direct` uses an already-linear vector.
 * The legacy whole/selection/insertion-point path is unchanged for In-Fusion
 * (and Golden Gate), where `linearization` is absent.
 */
export function planVector(request: VectorPlanRequest): PartPlanOutcome {
  const source = request.source;
  if (source === null || source.residues.length === 0) {
    return refusal(
      "assembly.wizard.empty-vector",
      "The vector has no residues; choose an open DNA document that has a sequence",
    );
  }

  const core = vectorCore(request, source);
  if (!core.ok) return core;
  const unprepared = unpreparedCircularRefusal(request, source, core);
  if (unprepared !== null) return unprepared;

  const part: PlannedPart = {
    ...plannedPart(
      source.documentId,
      source.name,
      orientResidues(core.residues, request.orientation),
      core.topology,
      request.orientation,
      core.origin,
      {
        documentId: source.documentId,
        span: vectorSourceSpan(core.facts, request, source),
        preparation: core.facts?.preparation.kind ?? null,
      },
    ),
    ...(core.sourceTopology === undefined ? {} : { sourceTopology: core.sourceTopology }),
    ...(core.physicalEnds === undefined ? {} : { physicalEnds: core.physicalEnds }),
  };
  return core.facts === null ? { ok: true, part } : { ok: true, part, facts: core.facts };
}

interface FragmentCore {
  readonly residues: string;
  readonly topology: "linear" | "circular";
  readonly origin: number;
  /** True when the residues are already the row's oriented product. */
  readonly oriented: boolean;
  readonly partSource: PlannedPartSource;
  readonly sourceTopology?: "linear" | "circular";
  readonly physicalEnds?: PartPhysicalEnds;
  readonly preparationDeclaration?: "declared-prepared-linear" | "synthetic";
}

type FragmentCoreOutcome = ({ readonly ok: true } & FragmentCore) | NamedRefusal;

function templateFragmentCore(
  request: FragmentPlanRequest,
  amplicon: PlannedAmplicon | null,
): FragmentCoreOutcome {
  if (amplicon === null) {
    return refusal(
      "assembly.wizard.primers-required",
      `"${request.name}" is a PCR template; choose overlapping PCR primers on the Product tab before running`,
    );
  }
  return {
    ok: true,
    residues: amplicon.residues,
    topology: "linear",
    origin: amplicon.start,
    oriented: true,
    partSource: {
      documentId: request.source?.documentId ?? "",
      span: { kind: "range", start: amplicon.start, end: amplicon.end },
      preparation: null,
    },
    ...(request.source === undefined || request.source === null
      ? {}
      : { sourceTopology: request.source.topology }),
    physicalEnds: "pcr",
  };
}

function pastedFragmentCore(request: FragmentPlanRequest, pasted: string): FragmentCoreOutcome {
  const parsed = parsePastedFragment(pasted, {
    key: request.rowKey,
    name: request.name,
  });
  if (!parsed.ok) return refusal(parsed.code, parsed.message);
  return {
    ok: true,
    residues: parsed.draft.residues,
    topology: "linear",
    origin: 0,
    oriented: false,
    partSource: {
      documentId: "",
      span: null,
      preparation: null,
    },
    physicalEnds: "declared-prepared-linear",
  };
}

function documentFragmentCore(
  request: FragmentPlanRequest,
  source: WizardSourceDocument,
): FragmentCoreOutcome {
  const declaration = request.preparationDeclaration ?? null;
  if (declaration !== null) {
    if (request.region === "selection") {
      return refusal(
        "assembly.wizard.range-not-prepared-declared",
        `A selected interval on "${source.name}" is a design region, not prepared DNA; declare a supplied linear molecule or transfer the interval into a PCR plan`,
      );
    }
    if (source.topology !== "linear") {
      return refusal(
        "assembly.wizard.declaration-requires-linear-source",
        `"${source.name}" is circular; a declared prepared-linear or synthetic fragment must have physical ends, so supply a linear molecule instead`,
      );
    }
    return {
      ok: true,
      residues: source.residues,
      topology: "linear",
      origin: 0,
      oriented: false,
      partSource: {
        documentId: source.documentId,
        span: { kind: "range", start: 0, end: source.residues.length },
        preparation: null,
      },
      sourceTopology: source.topology,
      physicalEnds: "declared-prepared-linear",
      preparationDeclaration: declaration,
    };
  }
  if (request.region === "selection") {
    const selection = request.selection;
    if (selection === null) {
      return refusal(
        "assembly.wizard.no-selection",
        `No range selection was captured for "${request.name}" when the dialog opened; choose the whole molecule, or select a range before opening the dialog`,
      );
    }
    const sliced = sliceRegion(source.residues, selection, source.topology);
    if (!sliced.ok) return sliced;
    return {
      ok: true,
      residues: sliced.residues,
      topology: "linear",
      origin: selection.start,
      oriented: false,
      partSource: {
        documentId: source.documentId,
        span: { kind: "range", start: selection.start, end: selection.end },
        preparation: null,
      },
      sourceTopology: source.topology,
      physicalEnds: "design-region",
    };
  }
  return {
    ok: true,
    residues: source.residues,
    topology: source.topology,
    origin: 0,
    oriented: false,
    partSource: {
      documentId: source.documentId,
      span: { kind: "range", start: 0, end: source.residues.length },
      preparation: null,
    },
    sourceTopology: source.topology,
    physicalEnds: source.topology === "linear" ? "declared-prepared-linear" : "none",
  };
}

function fragmentCore(request: FragmentPlanRequest): FragmentCoreOutcome {
  if (request.sourceMode === "template") {
    return templateFragmentCore(request, request.amplicon ?? null);
  }
  if (request.pasted !== null) return pastedFragmentCore(request, request.pasted);
  const source = request.source;
  if (source === null || source.residues.length === 0) {
    return refusal(
      "assembly.wizard.empty-fragment",
      `"${request.name}" has no residues; choose an open DNA document or paste a sequence`,
    );
  }
  return documentFragmentCore(request, source);
}

/**
 * Plan one Fragments tab row: a pasted sequence (normalised and validated by
 * the shared paste rule) or a document region, then the row's orientation.
 * A template row's designed amplicon is already the PCR product on the row's
 * chosen strand (the design call received the oriented draft), so it is used
 * verbatim instead of being reversed a second time. The paste refusal keeps
 * the assembly model's code and message verbatim.
 */
export function planFragment(request: FragmentPlanRequest): PartPlanOutcome {
  const core = fragmentCore(request);
  if (!core.ok) return core;
  return {
    ok: true,
    part: {
      ...plannedPart(
        request.rowKey,
        request.name,
        core.oriented ? core.residues : orientResidues(core.residues, request.orientation),
        core.topology,
        request.orientation,
        core.origin,
        core.partSource,
      ),
      ...(core.sourceTopology === undefined ? {} : { sourceTopology: core.sourceTopology }),
      ...(core.physicalEnds === undefined ? {} : { physicalEnds: core.physicalEnds }),
      ...(core.preparationDeclaration === undefined
        ? {}
        : { preparationDeclaration: core.preparationDeclaration }),
    },
  };
}

/**
 * The run-time gate for a PCR-prepared vector.
 *
 * Planning may proceed without the PCR product, because the insert pairs are
 * designed against the planned arc before the vector pair exists. The run may
 * not: when the preparation requires PCR, the assembly input must be the
 * product, byte for byte. Returns the named refusal, or null when the plan is
 * ready to assemble.
 */
export function requireVectorAmplicon(plan: WizardPlan): NamedRefusal | null {
  // A vector-free plan has no vector and therefore no vector preparation to
  // satisfy; its fragments are the whole assembly input.
  if (plan.vector === null) return null;
  const prepared = plan.vectorPreparation;
  if (prepared === undefined || !prepared.requiresPcr) return null;
  if (plan.vector.amplicon !== undefined) return null;
  return refusal(
    "assembly.wizard.vector-pcr-identity",
    `The vector opens by PCR (${String(
      prepared.retainedLength,
    )} bp kept) but no vector PCR product was supplied; the PCR product and the assembly input must be identical`,
  );
}

/** One planned vector part after the PCR substitution, or the named refusal. */
export type VectorPartOutcome = { readonly ok: true; readonly part: PlannedPart } | NamedRefusal;

/**
 * Substitute the supplied PCR product for the planned vector, when required.
 * The planned vector carries its declared preparation; when that preparation
 * requires PCR the product is the assembly input and must carry exactly the
 * planned vector's residues, so a missing or different product is the named
 * `vector-pcr-identity` refusal rather than a silent substitution.
 */
export function substituteVectorAmplicon(
  vectorPlan: Extract<PartPlanOutcome, { readonly ok: true }>,
  vectorAmplicon: PlannedAmplicon | null,
): VectorPartOutcome {
  const vectorPart = vectorPlan.part;
  const prepared = vectorPlan.facts ?? null;
  if (prepared === null || !prepared.requiresPcr || vectorAmplicon === null) {
    return { ok: true, part: vectorPart };
  }
  if (vectorAmplicon.residues !== vectorPart.residues) {
    return refusal(
      "assembly.wizard.vector-pcr-identity",
      `The vector PCR product is ${String(
        vectorAmplicon.residues.length,
      )} bp and the assembly input is ${String(
        vectorPart.residues.length,
      )} bp, but their sequences differ; the PCR product and the assembly input must be identical`,
    );
  }
  const span =
    vectorAmplicon.end > vectorAmplicon.start
      ? { kind: "range" as const, start: vectorAmplicon.start, end: vectorAmplicon.end }
      : (vectorPart.source?.span ?? null);
  return {
    ok: true,
    part: {
      ...vectorPart,
      residues: vectorAmplicon.residues,
      length: vectorAmplicon.residues.length,
      amplicon: vectorAmplicon,
      ...(vectorPart.source === undefined ? {} : { source: { ...vectorPart.source, span } }),
    },
  };
}

function planFragmentRows(
  requests: readonly FragmentPlanRequest[],
): { readonly ok: true; readonly fragments: readonly PlannedPart[] } | NamedRefusal {
  const fragments: PlannedPart[] = [];
  for (const request of requests) {
    const planned = planFragment(request);
    if (!planned.ok) return planned;
    fragments.push(planned.part);
  }
  return { ok: true, fragments };
}

/**
 * The plain builder: assemble already-planned parts into the wizard plan,
 * vector first. This is the single place the part list and the two
 * too-few-parts sentences are formed, so `planAssembly`,
 * `planVectorFreeAssembly` and the run seam cannot drift apart.
 *
 * A vector entry needs the vector plus one insert; a vector-free entry needs
 * at least the one fragment it would close (GP11 closes a single fragment
 * through its own terminal repeat), so only the truly empty case refuses. The
 * vector-free plan keeps the fragment array itself as `parts`, the same
 * reference the plan's `fragments` holds.
 */
export function assemblePlannedParts(args: {
  readonly vector: PlannedPart | null;
  readonly fragments: readonly PlannedPart[];
  readonly vectorPreparation?: VectorPreparationFacts | undefined;
}): WizardPlanOutcome {
  const { vector, fragments, vectorPreparation } = args;
  const parts = vector === null ? fragments : [vector, ...fragments];
  if (vector === null ? parts.length === 0 : parts.length < 2) {
    return refusal(
      "assembly.wizard.too-few-parts",
      vector === null
        ? "A vector-free assembly needs at least one fragment; add a fragment row (one row is closed through its own terminal repeat, two or more form a circle)"
        : "An assembly needs at least two parts, the vector and one insert; add a fragment row (the operation refuses fewer than two fragments by name)",
    );
  }
  return {
    ok: true,
    plan: {
      vector,
      fragments,
      parts,
      ...(vectorPreparation === undefined ? {} : { vectorPreparation }),
    },
  };
}

/**
 * Plan the whole wizard in one pass: the vector first, then each fragment row
 * in order. The first named refusal stops planning; an assembly with fewer
 * than two parts is refused here rather than by a science call that cannot
 * form a junction, and the message names the operation's own rule.
 *
 * When the vector's declared preparation is PCR (`pcr-whole` or a replacement
 * realised by inverse PCR), the amplification is the assembly input: the
 * supplied `vectorAmplicon` must carry exactly the planned vector's residues.
 * A missing or different product is the named `vector-pcr-identity` refusal;
 * the rotated plan is never silently substituted for it.
 */
export function planAssembly(
  vectorRequest: VectorPlanRequest,
  fragmentRequests: readonly FragmentPlanRequest[],
  vectorAmplicon: PlannedAmplicon | null = null,
): WizardPlanOutcome {
  const vector = planVector(vectorRequest);
  if (!vector.ok) return vector;

  const substituted = substituteVectorAmplicon(vector, vectorAmplicon);
  if (!substituted.ok) return substituted;

  const plannedFragments = planFragmentRows(fragmentRequests);
  if (!plannedFragments.ok) return plannedFragments;

  return assemblePlannedParts({
    vector: substituted.part,
    fragments: plannedFragments.fragments,
    ...(vector.facts === undefined ? {} : { vectorPreparation: vector.facts }),
  });
}

/**
 * Plan the vector-free entry in one pass: the fragment rows alone, with no
 * vector part and no vector preparation.
 *
 * One row is GP11's single-fragment closure (the science closes the fragment
 * through its own terminal repeat); two or more rows are the multi-piece
 * vector-free circle. Zero rows is the named `too-few-parts` refusal: a
 * vector-free assembly needs at least the one fragment it would close.
 */
export function planVectorFreeAssembly(
  fragmentRequests: readonly FragmentPlanRequest[],
): WizardPlanOutcome {
  const planned = planFragmentRows(fragmentRequests);
  if (!planned.ok) return planned;
  return assemblePlannedParts({ vector: null, fragments: planned.fragments });
}

/** The ordered drafts the one science request consumes, vector first. */
export function wizardDrafts(plan: WizardPlan): readonly AssemblyFragmentDraft[] {
  return plan.parts.map((part) => ({
    key: part.rowKey,
    name: part.name,
    residues: part.residues,
    topology: part.topology,
    // GX4: a PCR product or an untransferred design region carries designed
    // homology; a declared supplied molecule carries physical ends directly.
    preparation:
      part.physicalEnds === "pcr" || part.physicalEnds === "design-region"
        ? ("design" as const)
        : ("direct" as const),
  }));
}

/**
 * Attach each row's designed pair and amplicon to the matching planned part.
 * The plan's residues are already the amplicon (the run request carried it), so
 * this only adds the read-only metadata the Product tab and History read.
 */
export function attachPrimerDesigns(
  plan: WizardPlan,
  designs: readonly WizardPrimerDesign[],
): WizardPlan {
  if (designs.length === 0) return plan;
  const byKey = new Map(designs.map((design) => [design.rowKey, design] as const));
  const attach = (part: PlannedPart): PlannedPart => {
    const design = byKey.get(part.rowKey);
    return design === undefined
      ? part
      : { ...part, primers: design.pair, amplicon: design.amplicon };
  };
  const vector = plan.vector === null ? null : attach(plan.vector);
  const fragments = plan.fragments.map(attach);
  return {
    vector,
    fragments,
    parts: vector === null ? fragments : [vector, ...fragments],
    ...(plan.vectorPreparation === undefined ? {} : { vectorPreparation: plan.vectorPreparation }),
  };
}
