/**
 * Pure, DOM-free table model for the document views.
 *
 * Every value here is derived from the canonical core document or History
 * graph. The renderer never invents feature, primer, enzyme or history data:
 * feature locations come from `Feature.location`, primer binding sites come from
 * the adapter's one read-side authority `resolvePrimerBinding` (the same
 * resolver the OVE projection draws from), and History rows come from
 * `HistoryGraph.events`.
 */
import { rangeSpan } from "@slapgene/core";
import type {
  Feature,
  FeatureLocation,
  FeatureSegment,
  HistoryEvent,
  HistoryGraph,
  HistoryState,
  MoleculeDocument,
  Primer,
  Span,
  Strand,
} from "@slapgene/core";
import {
  resolvePrimerBinding,
  type PrimerBindingHealing,
  type PrimerBindingRefusalCode,
} from "@slapgene/ove-adapter/primer-binding";

export type EntityKind = "feature" | "primer" | "enzyme" | "history";

export interface EntityRef {
  readonly kind: EntityKind;
  readonly id: string;
}

export interface FeatureRow {
  readonly id: string;
  readonly feature: Feature;
  readonly name: string;
  readonly type: string;
  readonly strand: Strand;
  readonly locationLabel: string;
  readonly locationKind: FeatureLocation["kind"];
  readonly start: number;
  readonly color: string | null;
  readonly qualifierCount: number;
}

export interface PrimerBindingView {
  /** 0-based half-open core span on the top strand: the span the canvas draws. */
  readonly span: Span;
  readonly strand: Strand;
  /**
   * `file` when the stored record verified against the document residues,
   * `sequence` when an edit made it stale and the site was re-derived.
   */
  readonly source: "file" | "sequence";
  /** The stale record a healed binding replaced, in the file's own convention. */
  readonly healed: PrimerBindingHealing | null;
  /** Exact document sites the re-derivation found; `1` for a verified record. */
  readonly matchCount: number;
}

/** A named, typed refusal from `resolvePrimerBinding`: nothing is drawn. */
export interface PrimerBindingRefusalView {
  readonly code: PrimerBindingRefusalCode;
  readonly message: string;
}

/** What one primer's binding resolved to, drawn or refused. */
export interface ResolvedPrimerBinding {
  readonly binding: PrimerBindingView | null;
  readonly refusal: PrimerBindingRefusalView | null;
}

/**
 * How a row's binding relates to the file: the stored record verified, an edit
 * forced a re-derivation, no record exists, or the resolver refused.
 */
export type PrimerBindingState = "stored" | "healed" | "absent" | "refused";

export interface PrimerRow {
  readonly id: string;
  readonly primer: Primer;
  readonly name: string;
  readonly sequence: string;
  readonly binding: PrimerBindingView | null;
  readonly refusal: PrimerBindingRefusalView | null;
  readonly bindingState: PrimerBindingState;
  readonly bindingLabel: string;
  readonly bindingHint: string;
  readonly bindingTitle: string;
  readonly strandLabel: string;
  readonly dateAdded: string | null;
  readonly notes: string;
  readonly color: string | null;
}

export interface HistoryRow {
  readonly id: string;
  readonly event: HistoryEvent;
  readonly revision: number;
  readonly label: string;
  readonly author: string | null;
  readonly timestamp: string | null;
  readonly branchId: string;
  readonly inputCount: number;
  readonly outputCount: number;
}

const COMPLEMENT: Readonly<Record<string, string>> = Object.freeze({
  A: "T",
  C: "G",
  G: "C",
  T: "A",
  U: "A",
  R: "Y",
  Y: "R",
  S: "S",
  W: "W",
  K: "M",
  M: "K",
  B: "V",
  V: "B",
  D: "H",
  H: "D",
  N: "N",
});

export function reverseComplement(sequence: string): string {
  let result = "";
  for (let index = sequence.length - 1; index >= 0; index -= 1) {
    const residue = sequence.charAt(index).toUpperCase();
    result += COMPLEMENT[residue] ?? "N";
  }
  return result;
}

export function featureSegments(location: FeatureLocation): readonly {
  readonly start: number;
  readonly end: number;
}[] {
  return location.segments.filter((segment) => segment.end > segment.start);
}

/** Core spans for a feature location, preserving segment order. */
export function featureSpans(location: FeatureLocation): readonly Span[] {
  return featureSegments(location).map((segment) => rangeSpan(segment.start, segment.end));
}

export function formatLocationKind(kind: FeatureLocation["kind"]): string {
  if (kind === "single") return "single";
  if (kind === "joined") return "join";
  return "wrap";
}

export function formatSegment(start: number, end: number): string {
  return `${String(start)}–${String(end)}`;
}

/**
 * Canonical display order for a wrap: the length arm first, the arm that starts
 * at 0 second. Core accepts either stored order, so the label must not depend
 * on it.
 */
function canonicalWrapSegments(segments: readonly FeatureSegment[]): readonly FeatureSegment[] {
  const originArm = segments.find((segment) => segment.start === 0);
  if (originArm === undefined) return segments;
  return [...segments.filter((segment) => segment !== originArm), originArm];
}

/** Human label that keeps joins and circular wraps explicit and ordered. */
export function formatFeatureLocation(location: FeatureLocation): string {
  const ordered =
    location.kind === "circular-wrap"
      ? canonicalWrapSegments(location.segments)
      : location.segments;
  const segments = ordered.map((segment) => formatSegment(segment.start, segment.end));
  if (location.kind === "single") return segments[0] ?? "empty";
  if (location.kind === "joined") return `join(${segments.join(", ")})`;
  return `wrap(${segments.join(", ")})`;
}

function firstSegmentStart(location: FeatureLocation): number {
  let minimum = Number.POSITIVE_INFINITY;
  for (const segment of location.segments) {
    minimum = Math.min(minimum, segment.start);
  }
  return Number.isFinite(minimum) ? minimum : 0;
}

export function buildFeatureRows(features: readonly Feature[]): readonly FeatureRow[] {
  return features.map((feature) => ({
    id: feature.id,
    feature,
    name: feature.name,
    type: feature.type,
    strand: feature.strand,
    locationLabel: formatFeatureLocation(feature.location),
    locationKind: feature.location.kind,
    start: firstSegmentStart(feature.location),
    color: feature.color,
    qualifierCount: feature.qualifiers.length,
  }));
}

/**
 * Resolve one primer's binding the way the projection does.
 *
 * The adapter owns both metadata conventions and the stale-record check, so the
 * Primers table calls `resolvePrimerBinding` instead of reading
 * `metadata.snapgene.bindingSite` itself. The table therefore shows the span
 * the canvas draws: the stored one when it still matches the residues, the
 * re-derived one when an edit moved it, and no span at all when the resolver
 * refuses. This is also why the table has no sequence matcher of its own: a
 * primer with no stored binding is reported as such rather than guessed at.
 */
export function resolvePrimerRowBinding(
  primer: Primer,
  document: MoleculeDocument,
): ResolvedPrimerBinding {
  const resolution = resolvePrimerBinding(primer, {
    residues: document.residues,
    topology: document.topology,
    strandedness: document.strandedness,
  });
  if (!resolution.ok) {
    return {
      binding: null,
      refusal: { code: resolution.code, message: resolution.message },
    };
  }
  const binding = resolution.binding;
  return {
    binding: {
      span: rangeSpan(binding.start, binding.end),
      strand: binding.strand,
      source: binding.source === "sequence" ? "sequence" : "file",
      healed: resolution.healed,
      matchCount: resolution.healed === null ? 1 : resolution.healed.matchCount,
    },
    refusal: null,
  };
}

/** True when the resolver found no stored binding convention at all. */
function isAbsent(resolved: ResolvedPrimerBinding): boolean {
  return resolved.refusal?.code === "adapter.primer-binding-unavailable";
}

export function primerBindingState(resolved: ResolvedPrimerBinding): PrimerBindingState {
  if (resolved.binding !== null) {
    return resolved.binding.source === "sequence" ? "healed" : "stored";
  }
  return isAbsent(resolved) ? "absent" : "refused";
}

/** The span the canvas draws, or the named reason it draws nothing. */
export function formatPrimerBinding(resolved: ResolvedPrimerBinding): string {
  const binding = resolved.binding;
  if (binding !== null) {
    return formatSegment(binding.span.start, binding.span.end);
  }
  return isAbsent(resolved) ? "not recorded" : "not drawn";
}

/** `forward`/`reverse` strand of the drawn binding, never a guess. */
export function formatPrimerBindingStrand(resolved: ResolvedPrimerBinding): string {
  const binding = resolved.binding;
  if (binding !== null) return `${binding.strand} strand`;
  return isAbsent(resolved) ? "unbound" : "not drawn";
}

/**
 * Provenance of the drawn binding in the resolver's own terms, so the table, the
 * inspector and search read one vocabulary.
 */
export function formatPrimerBindingSource(resolved: ResolvedPrimerBinding): string {
  const { binding, refusal } = resolved;
  if (binding !== null) {
    return binding.source === "sequence" && binding.healed !== null
      ? `healed after an edit (stored ${binding.healed.storedLabel})`
      : "stored binding site";
  }
  if (refusal === null || isAbsent(resolved)) return "not recorded";
  return `refused (${refusal.code})`;
}

/**
 * Secondary text for the Binding cell: which span the file carries, and how many
 * exact sites a re-derivation had to choose from.
 */
function bindingHint(resolved: ResolvedPrimerBinding): string {
  const binding = resolved.binding;
  if (binding === null) {
    return resolved.refusal === null || isAbsent(resolved) ? "" : resolved.refusal.code;
  }
  if (binding.source !== "sequence" || binding.healed === null) return "stored";
  const matches = binding.matchCount > 1 ? ` · ${String(binding.matchCount)} exact sites` : "";
  return `healed from ${binding.healed.storedLabel}${matches}`;
}

/** Full explanation for the cell's tooltip, including the conventions in play. */
function bindingTitle(resolved: ResolvedPrimerBinding): string {
  const { binding, refusal } = resolved;
  if (refusal !== null) return refusal.message;
  if (binding === null) return "";
  if (binding.healed === null) {
    return (
      "Stored binding site verified against the document residues; drawn at 0-based " +
      `half-open ${formatSegment(binding.span.start, binding.span.end)}.`
    );
  }
  const healed = binding.healed;
  return (
    `The stored ${healed.path} (${healed.storedLabel}, the file's own convention) no longer ` +
    `matches the primer's sequence after an edit, so the binding was re-derived as ` +
    `${healed.derivedLabel} and is drawn at 0-based half-open ` +
    `${formatSegment(binding.span.start, binding.span.end)}. The document still stores ` +
    `${healed.storedLabel}: healing never rewrites the file.`
  );
}

export function buildPrimerRows(
  primers: readonly Primer[],
  document: MoleculeDocument,
): readonly PrimerRow[] {
  return primers.map((primer) => {
    const resolved = resolvePrimerRowBinding(primer, document);
    return {
      id: primer.id,
      primer,
      name: primer.name,
      sequence: primer.sequence,
      binding: resolved.binding,
      refusal: resolved.refusal,
      bindingState: primerBindingState(resolved),
      bindingLabel: formatPrimerBinding(resolved),
      bindingHint: bindingHint(resolved),
      bindingTitle: bindingTitle(resolved),
      strandLabel: formatPrimerBindingStrand(resolved),
      dateAdded: primer.dateAdded,
      notes: primer.notes,
      color: primer.color,
    };
  });
}

export function buildHistoryRows(history: HistoryGraph): readonly HistoryRow[] {
  return history.events.map((event) => ({
    id: event.id,
    event,
    revision: event.revision,
    label: event.operation.label,
    author: event.author,
    timestamp: event.timestamp,
    branchId: event.branchId,
    inputCount: event.inputs.length,
    outputCount: event.outputStateIds.length,
  }));
}

/** Compact, read-only description of one History input or output state. */
export function formatHistoryState(state: HistoryState): string {
  if (state.kind === "snapshot") {
    if (state.availability === "unavailable") {
      const reason = state.reason === null ? "" : ` · ${state.reason}`;
      return `snapshot unavailable rev ${String(state.revision)}${reason}`;
    }
    const document = state.document;
    return `snapshot "${document.name}" rev ${String(document.revision)} · ${String(
      document.residues.length,
    )} bp`;
  }
  return `transform rev ${String(state.baseRevision)} → ${String(state.revision)} · ${
    state.operation.kind
  }`;
}

export function historyStateDocumentId(state: HistoryState): string {
  return state.documentId;
}

export function sortByStrings(
  left: string,
  right: string,
  direction: "ascending" | "descending",
): number {
  const comparison = left.localeCompare(right, undefined, { sensitivity: "base" });
  return direction === "ascending" ? comparison : -comparison;
}

export function sortByNumbers(
  left: number,
  right: number,
  direction: "ascending" | "descending",
): number {
  const comparison = left - right;
  return direction === "ascending" ? comparison : -comparison;
}

/**
 * Resolve the row list after filtering and sorting. The original position is
 * the stable tie-breaker, so equal cells never shuffle between renders.
 */
export function orderRows<Row extends { readonly id: string }>(
  rows: readonly Row[],
  filter: string,
  filterText: (row: Row) => string,
  compare: ((left: Row, right: Row) => number) | null,
): readonly Row[] {
  const needle = filter.trim().toLowerCase();
  const filtered =
    needle.length === 0
      ? rows
      : rows.filter((row) => filterText(row).toLowerCase().includes(needle));
  const indexed = filtered.map((row, index) => ({ row, index }));
  if (compare !== null) {
    indexed.sort((left, right) => {
      const result = compare(left.row, right.row);
      return result !== 0 ? result : left.index - right.index;
    });
  }
  return indexed.map((entry) => entry.row);
}

/** Row indexes for Shift+Arrow / Shift+Home / Shift+End range extension. */
export function selectionRange(
  rows: readonly { readonly id: string }[],
  anchorId: string | null,
  targetId: string,
  additive: boolean,
): readonly string[] {
  const targetIndex = rows.findIndex((row) => row.id === targetId);
  if (targetIndex < 0) return [];
  const anchorIndex = anchorId === null ? -1 : rows.findIndex((row) => row.id === anchorId);
  if (!additive || anchorIndex < 0) return [targetId];
  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  return rows.slice(start, end + 1).map((row) => row.id);
}
