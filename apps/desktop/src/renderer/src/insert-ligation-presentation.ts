/**
 * Restriction cloning workspace presentation (CU10/CU11 lane B).
 *
 * The dialog already receives everything it shows from `cloning-ligation-model`
 * (the renderer projection over `@slapgene/science`'s `cloning-digest` and
 * `cloning-ligation`). This module only turns those published values into the
 * plain facts a visual step renders: which arc the two checked cuts replace,
 * where the digest's own cut marks sit, the declared parts of the reaction, and
 * the readiness state of the current plan. It derives no product, junction, end
 * or compatibility, and every value it omits is rendered as a truthful absence
 * by its caller.
 *
 * The readiness split is a UI vocabulary, not science: a refusal that only says
 * the plan is incomplete (fewer than two cuts, no fragment yet) is `pending`,
 * while any answer the science actually refused is `refused`. Both keep the
 * model's own code and message; nothing here rewrites them.
 */
import { modulo } from "./annotation-remap";
import { formatPosition } from "./delete-fragment-model";
import {
  projectCloningLigationJunctionEvidence,
  type CloningLigationAnalysis,
  type CloningLigationMode,
  type InsertSourceOptions,
} from "./cloning-ligation-model";
import type { JunctionEvidenceProjection } from "./assembly-contracts";
import type { DnaEnd } from "@slapgene/science";

/**
 * The shared product-junction view shape, declared structurally here so this
 * pure presentation module stays free of the `.tsx`/OVE imports the wizard
 * model reaches. It matches `GibsonProductJunction` field for field.
 */
interface RestrictionProductJunction {
  readonly id: string;
  readonly index: number;
  readonly position: number | null;
  readonly positionLabel: string;
  readonly overlapLength: number | null;
  readonly tmCelsius: number | null;
  readonly overlap: string;
  readonly leftLabel: string;
  readonly rightLabel: string;
  readonly windows: readonly { readonly start: number; readonly end: number }[];
  readonly sequence: string;
  readonly evidence?: JunctionEvidenceProjection;
}

/** The three states the lower-right readiness cell reports. */
type RestrictionReadiness = "ready" | "pending" | "refused";

/**
 * The plain data the shared map components take.
 *
 * These are declared here instead of re-exporting the components' own types so
 * this module stays free of `.tsx` imports: its unit suite runs in the pure test
 * project, and the JSX boundary in the dialog still checks the real prop types
 * structurally. The shapes intentionally match `StaticMapMarker` and
 * `StaticMapHighlightGroup`.
 */
interface RestrictionMarker {
  readonly position: number;
  readonly token: string;
  readonly className: string;
  /** Stable identity for a marker that opens a detail, e.g. `junction-0`. */
  readonly id?: string;
  /** Short visible callout label for emphasized markers, e.g. a cut coordinate. */
  readonly label?: string;
  /** Selected/current marker claims the first collision-free callout slot. */
  readonly priority?: boolean;
  /** Explicit deterministic callout rank; preparation cuts are rank 0. */
  readonly priorityRank?: number;
  /** Presentation category for the marker and its callout. */
  readonly kind?: "junction" | "site" | "annotation";
  /** Selected/current state carried to the callout badge. */
  readonly selected?: boolean;
}

interface RestrictionHighlightGroup {
  readonly spans: readonly { readonly start: number; readonly end: number }[];
  readonly token: string;
  readonly className: string;
}

/**
 * The model codes that mean "the plan is still incomplete", not "the science
 * refused this product". Every other refusal is a real answer and stays
 * `refused`; an unrecognised code is never silently promoted to pending.
 */
const INCOMPLETE_CODES = new Set([
  "cloning.ligation.cut-count",
  "cloning.ligation.cut-missing",
  "cloning.ligation.no-enzymes",
  "cloning.ligation.no-inserts",
  "cloning.ligation.insert-unresolved",
  "cloning.ligation.insert-cut-count",
  "cloning.ligation.insert-cut-missing",
  "cloning.ligation.insert-cut-fragment",
  "cloning.ligation.insert-zero-length",
]);

/** Design tokens the workspace maps use, resolved by the shared preview path. */
const RESTRICTION_PREVIEW_TOKENS = Object.freeze({
  replaced: "--og-color-accent",
  cut: "--og-color-warning-text",
  junction: "--og-color-warning-text",
  selectedJunction: "--og-color-accent",
} as const);

/** Candidate identity one restriction product's junction projections carry. */
const RESTRICTION_PRODUCT_CANDIDATE = "cloning-ligation-product";

/** The presentation window half-width around a published physical join. */
const JUNCTION_WINDOW_HALF = 30;

/** One half-open cut row the digest published; the subset the map needs. */
interface RestrictionCut {
  readonly id: string;
  readonly enzyme: string;
  /** 0-based science cut. */
  readonly cut: number;
  /** 1-based display cut, folded into the circle for a circular molecule. */
  readonly position: number;
}

/**
 * The arc between the two checked cuts, in source coordinates.
 *
 * The model's own instruction is that the arc from the first checked cut to the
 * second is replaced by the inserts, so the map marks exactly that arc in the
 * selection channel. `end` may exceed the molecule length when the arc crosses
 * the origin; the preview splits it, the same convention as every other span.
 * The helper returns null until two distinct cuts resolve, and it invents no
 * arc for a selection the model would refuse.
 */
interface RestrictionReplacedRegion {
  /** Half-open source arc from the first cut to the second. */
  readonly span: { readonly start: number; readonly end: number };
  readonly length: number;
}

/**
 * The arc between the two selected cuts, in source coordinates.
 *
 * The model's own instruction is that the arc from the first checked cut to the
 * second is replaced by the inserts, so the map marks exactly that arc in the
 * selection channel. `end` may exceed the molecule length when the arc crosses
 * the origin; the preview splits it, the same convention as every other span.
 * The helper returns null until two distinct cuts resolve, and it invents no
 * arc for a selection the model would refuse.
 */
export function replacedRegion(
  cuts: readonly RestrictionCut[],
  selectedIds: readonly string[],
  size: number,
): RestrictionReplacedRegion | null {
  if (selectedIds.length !== 2 || size <= 0) return null;
  const first = cuts.find((cut) => cut.id === selectedIds[0]);
  const second = cuts.find((cut) => cut.id === selectedIds[1]);
  if (first === undefined || second === undefined) return null;
  const length = modulo(second.cut - first.cut, size);
  if (length === 0) return null;
  const start = modulo(first.cut, size);
  return { span: { start, end: start + length }, length };
}

function replacedArc(
  cuts: readonly RestrictionCut[],
  selectedIds: readonly string[],
  size: number,
): { readonly start: number; readonly end: number } | null {
  return replacedRegion(cuts, selectedIds, size)?.span ?? null;
}

/**
 * The digest's whole cut list as point marks, one per published cut.
 * Selected preparation cuts keep an exact identity/label and claim callout
 * priority; without a selection the historical marker shape is unchanged.
 */
export function cutMarkers(
  cuts: readonly RestrictionCut[],
  selectedIds: readonly string[] = [],
): readonly RestrictionMarker[] {
  const selected = new Set(selectedIds);
  return cuts.map((cut) => {
    const base = {
      position: cut.position - 1,
      token: RESTRICTION_PREVIEW_TOKENS.cut,
      className: "cloning-preview--cut",
    };
    if (!selected.has(cut.id)) return base;
    return {
      ...base,
      id: cut.id,
      label: `${cut.enzyme} · ${formatPosition(cut.position)}`,
      priority: true,
      priorityRank: 0,
      kind: "site" as const,
      selected: false,
    };
  });
}

/** The one styled pass that marks the replaced arc, or none while it is unresolved. */
export function replacedArcHighlight(
  cuts: readonly RestrictionCut[],
  selectedIds: readonly string[],
  size: number,
): readonly RestrictionHighlightGroup[] {
  const arc = replacedArc(cuts, selectedIds, size);
  if (arc === null) return [];
  return [
    {
      spans: [arc],
      token: RESTRICTION_PREVIEW_TOKENS.replaced,
      className: "cloning-preview--replace",
    },
  ];
}

/**
 * Why a selected source offers no cut fragment, or null when it does.
 *
 * The whole source remains a supported insertion, so these are not refusals of
 * the workflow: they tell the user why the optional cut selection is absent and
 * that the existing whole-document behavior still applies.
 */
export function insertSourceHint(options: InsertSourceOptions): string | null {
  if (options.refusal !== null) return options.refusal.message;
  if (options.fragments.length > 0) return null;
  if (options.cuts.length === 0) {
    return (
      `The session enzymes cut this ${options.wholeLength.toLocaleString("en-US")} bp source nowhere, ` +
      "so the whole source is inserted. Choose enzymes with Ctrl+E to offer cut fragments."
    );
  }
  if (options.cuts.length === 1) {
    return (
      "The session enzymes cut this source once; a cut fragment needs two usable cuts, " +
      "so the whole source is inserted."
    );
  }
  return (
    "The session enzymes do not bound a two-cut fragment on this source, " +
    "so the whole source is inserted."
  );
}

/** One declared part of the reaction, in the dialog's own reading order. */
interface DeclaredOverviewPart {
  readonly key: string;
  /** `Vector` or `Fragment N`; never a science name. */
  readonly role: string;
  readonly name: string;
  readonly length: number | null;
  readonly orientation: "+" | "-" | null;
  /** A published end sentence, or null when the part is not resolved. */
  readonly detail: string | null;
  /**
   * The already-resolved prepared end labels of this part, or null when the
   * model published no ends. Never inferred from cut labels or residues.
   */
  readonly ends: { readonly left: string; readonly right: string } | null;
}

/** The vector part's declared facts, or its honest unresolved absence. */
function declaredVectorPart(vector: CloningLigationAnalysis["vector"]): DeclaredOverviewPart {
  return {
    key: "vector",
    role: "Vector",
    name: vector?.name ?? "Not opened yet",
    length: vector?.length ?? null,
    orientation: null,
    detail: vector?.cutsLabel ?? null,
    ends: vector === null ? null : { left: vector.leftEndLabel, right: vector.rightEndLabel },
  };
}

/**
 * The declared parts in the order the model would ligate them: the kept vector
 * first in insert mode, then the resolved inserts in declared order.
 *
 * A part the plan has not resolved yet keeps its role and reports the absence
 * in words ("Not selected yet"). That is the plan the user is building, not a
 * product claim; the product line is the caller's separate pending state.
 */
export function declaredOverview(
  mode: CloningLigationMode,
  analysis: Pick<CloningLigationAnalysis, "vector" | "inserts">,
): readonly DeclaredOverviewPart[] {
  const parts: DeclaredOverviewPart[] = [];
  if (mode === "insert-fragment") {
    parts.push(declaredVectorPart(analysis.vector));
  }
  if (mode === "insert-fragment" && analysis.inserts.length === 0) {
    parts.push({
      key: "insert-none",
      role: "Fragment",
      name: "Not selected yet",
      length: null,
      orientation: null,
      detail: null,
      ends: null,
    });
  }
  analysis.inserts.forEach((insert, index) => {
    parts.push({
      key: insert.rowId,
      role: `Fragment ${String(index + 1)}`,
      name: insert.documentName,
      length: insert.length,
      orientation: insert.orientation === "forward" ? "+" : "-",
      detail: `${insert.leftEndLabel} → ${insert.rightEndLabel}`,
      ends: { left: insert.leftEndLabel, right: insert.rightEndLabel },
    });
  });
  return parts;
}

/**
 * The readiness vocabulary of the current plan.
 *
 * A published payload is `ready` regardless of any earlier refusal, because the
 * model clears the refusal with the product. With no payload, an incomplete-plan
 * code is `pending`; every other refusal, and a plan with no answer at all, is
 * `refused` only when a refusal exists. A null refusal (no document) is
 * reported as `pending`: the dialog renders its own empty state for that case.
 */
export function restrictionReadiness(
  analysis: Pick<CloningLigationAnalysis, "payload" | "refusal">,
): RestrictionReadiness {
  if (analysis.payload !== null) return "ready";
  if (analysis.refusal === null) return "pending";
  return INCOMPLETE_CODES.has(analysis.refusal.code) ? "pending" : "refused";
}

/** One labelled value in the Product cell, in the approved reading order. */
export interface CloningFactRow {
  /** Stable identity: the part or insert occurrence, never the display text. */
  readonly key: string;
  /** `Vector`, `Fragment 1`, `Retained backbone`, `Insert 1`, … */
  readonly label: string;
  readonly value: string;
}

/**
 * The prepared DNA a plan has resolved: the kept vector arc and every resolved
 * insert, in the model's own order and with its published kept lengths.
 *
 * This is the Product cell's "Prepared DNA" block, not a product claim. It
 * returns no rows until the vector is resolved, so an incomplete plan keeps the
 * dialog's declared-parts rendering instead of showing an invented preparation.
 * The labels are layout roles; the lengths are the model's own.
 */
export function preparedDnaFacts(
  analysis: Pick<CloningLigationAnalysis, "vector" | "inserts">,
): readonly CloningFactRow[] {
  if (analysis.vector === null) return [];
  const rows: CloningFactRow[] = [
    {
      key: "backbone",
      label: "Retained backbone",
      value: `${analysis.vector.length.toLocaleString("en-US")} bp`,
    },
  ];
  const single = analysis.inserts.length === 1;
  analysis.inserts.forEach((insert, index) => {
    rows.push({
      key: insert.rowId,
      label: single ? "Insert" : `Insert ${String(index + 1)}`,
      value: `${insert.length.toLocaleString("en-US")} bp`,
    });
  });
  return rows;
}

/**
 * One published join of a ready plan, as the Product overview lists it.
 *
 * Module-private on purpose: `junctionFacts` is its only producer and
 * `junctionPositionLabel` its only consumer, so the shape stays an
 * implementation detail of this presentation module.
 */
interface CloningJunctionFact {
  /** Stable identity within the candidate: `junction-0`, `junction-1`, … */
  readonly key: string;
  /** The 1-based marker label: J1, J2, … */
  readonly label: string;
  /** The measured product offset, or null for the circular closing join. */
  readonly position: number | null;
  readonly closing: boolean;
  /** The prepared ends the science already validated, as polarity + overhang. */
  readonly leftEnd: string;
  readonly rightEnd: string;
}

/** One prepared DnaEnd as text: `5' AATT`, `3' GATC`, or `blunt`. */
function preparedEndLabel(end: { readonly kind: string; readonly sequence: string }): string {
  return end.kind === "blunt" ? "blunt" : `${end.kind} ${end.sequence}`;
}

/**
 * The joins of a successful ligation, in the product's own order.
 *
 * Every value is `junctionEnds`' published metadata: the offset the science
 * measured (null for the closing join it validates without publishing one) and
 * the two prepared ends it united. No enzyme is attributed, because the source
 * publishes none per join, and no end is inferred for a refused or empty plan.
 */
export function junctionFacts(
  analysis: Pick<CloningLigationAnalysis, "junctionEnds">,
): readonly CloningJunctionFact[] {
  return analysis.junctionEnds.map((join, index) => ({
    key: `junction-${String(index)}`,
    label: `J${String(index + 1)}`,
    position: join.offset,
    closing: join.closing,
    leftEnd: preparedEndLabel(join.leftEnd),
    rightEnd: preparedEndLabel(join.rightEnd),
  }));
}

/**
 * The join row's position text, from the join's own published facts.
 *
 * Closure is the published `closing` boolean, never an offset that happens to
 * be absent: a non-closing join with no published offset says so instead of
 * claiming it is the closing join.
 */
export function junctionPositionLabel(junction: CloningJunctionFact): string {
  if (junction.closing) return "at 1 (circular closing join)";
  return junction.position === null
    ? "position not published"
    : `at ${formatPosition(junction.position + 1)} (offset ${formatPosition(junction.position)})`;
}

/** One prepared DnaEnd as text: `5' AATT`, `3' GATC`, or `blunt`. */
function dnaEndLabel(end: DnaEnd): string {
  return end.kind === "blunt" ? "blunt" : `${end.kind} ${end.sequence}`;
}

/** Order each published join's left/right part names from the declared parts. */
function junctionPartNames(analysis: CloningLigationAnalysis): readonly string[] {
  const names: string[] = [];
  if (analysis.mode === "insert-fragment" && analysis.vector !== null) {
    names.push(analysis.vector.name);
  }
  for (const insert of analysis.inserts) names.push(insert.documentName);
  return names;
}

function partNameAt(names: readonly string[], index: number, fallback: string): string {
  return names[index] ?? fallback;
}

/**
 * The display windows around a published physical join.
 *
 * These are presentation context only: the product residues flanking the
 * boundary, never a shared homology. A circular closing join is shown as the
 * product end and start, so the marker sits at the origin like the shared
 * Gibson convention.
 */
function physicalJoinWindows(
  position: number | null,
  closing: boolean,
  productLength: number,
): readonly { readonly start: number; readonly end: number }[] {
  if (productLength <= 0) return [];
  if (closing) {
    return [
      { start: Math.max(0, productLength - JUNCTION_WINDOW_HALF), end: productLength },
      { start: 0, end: Math.min(productLength, JUNCTION_WINDOW_HALF) },
    ].filter((window) => window.end > window.start);
  }
  if (position === null) return [];
  const start = Math.max(0, position - JUNCTION_WINDOW_HALF);
  const end = Math.min(productLength, position + JUNCTION_WINDOW_HALF);
  return end > start ? [{ start, end }] : [];
}

/** The window's product residues with the fusion boundary marked by `|`. */
function physicalJoinSequence(residues: string, position: number | null, closing: boolean): string {
  if (residues.length === 0) return "";
  if (closing) {
    const tail = residues.slice(Math.max(0, residues.length - JUNCTION_WINDOW_HALF));
    const head = residues.slice(0, Math.min(residues.length, JUNCTION_WINDOW_HALF));
    return `${tail}|${head}`;
  }
  if (position === null) return "";
  const clamped = Math.min(Math.max(position, 0), residues.length);
  return `${residues.slice(Math.max(0, clamped - JUNCTION_WINDOW_HALF), clamped)}|${residues.slice(
    clamped,
    Math.min(residues.length, clamped + JUNCTION_WINDOW_HALF),
  )}`;
}

/**
 * Presentation-only junction views for a ready restriction product.
 *
 * Every join comes from `junctionEnds`: the prepared physical ends, the
 * closing flag and the measured offset. No shared homology, shared sequence or
 * Tm is inferred, and a product without a successful answer publishes no join.
 * The positions, display windows and product-residue context are mapped from
 * those published facts and the product residues only; the oriented Join
 * evidence view remains deferred.
 */
export function productJunctions(
  analysis: CloningLigationAnalysis,
  candidateKey = RESTRICTION_PRODUCT_CANDIDATE,
): readonly RestrictionProductJunction[] {
  if (analysis.refusal !== null || analysis.product === null) return [];
  const product = analysis.product;
  const residues = product.residues;
  const circular = product.topology === "circular";
  const evidence = projectCloningLigationJunctionEvidence({ candidateKey, analysis });
  const names = junctionPartNames(analysis);
  const count = analysis.junctionEnds.length;
  return analysis.junctionEnds.map((join, index) => {
    const position = join.closing ? 0 : join.offset;
    const windows = physicalJoinWindows(position, join.closing, residues.length);
    const rightIndex = circular ? (index + 1) % Math.max(count, 1) : index + 1;
    return {
      id: `junction-${String(index)}`,
      index,
      position,
      positionLabel:
        position === null ? "" : circular ? `+${String(position)}` : `at ${String(position + 1)}`,
      overlapLength: null,
      tmCelsius: null,
      overlap: "",
      leftLabel: partNameAt(names, index, `Left end ${String(index + 1)}`),
      rightLabel: partNameAt(names, rightIndex, `Right end ${String(index + 1)}`),
      windows,
      sequence: physicalJoinSequence(residues, position, join.closing),
      ...(evidence[index] === undefined ? {} : { evidence: evidence[index] }),
    };
  });
}

/** One map marker per published restriction junction, keyed by its stable id. */
export function productJunctionMarkers(
  junctions: readonly RestrictionProductJunction[],
  selectedId: string | null = null,
): readonly RestrictionMarker[] {
  return junctions.flatMap((junction) =>
    junction.position === null
      ? []
      : [
          {
            position: junction.position,
            token: RESTRICTION_PREVIEW_TOKENS.junction,
            className: "cloning-preview--junction",
            id: junction.id,
            label: `J${String(junction.index + 1)}`,
            ...(junction.id === selectedId ? { priority: true } : {}),
          },
        ],
  );
}

/** The selected join's windows in the accent pass, or none. */
export function productJunctionSelectionHighlight(
  junctions: readonly RestrictionProductJunction[],
  selectedId: string | null,
): readonly RestrictionHighlightGroup[] {
  const selected = junctions.find((junction) => junction.id === selectedId);
  if (selected === undefined || selected.windows.length === 0) return [];
  return [
    {
      spans: selected.windows,
      token: RESTRICTION_PREVIEW_TOKENS.selectedJunction,
      className: "cloning-preview--junction-selected",
    },
  ];
}

/**
 * Display windows for all published joins, plus the selected join's own
 * windows in the accent pass so the map and the selected detail agree.
 */
export function productJunctionHighlights(
  junctions: readonly RestrictionProductJunction[],
  selectedId: string | null,
): readonly RestrictionHighlightGroup[] {
  const allWindows = junctions.flatMap((junction) => junction.windows);
  const groups: RestrictionHighlightGroup[] = [];
  if (allWindows.length > 0) {
    groups.push({
      spans: allWindows,
      token: RESTRICTION_PREVIEW_TOKENS.junction,
      className: "cloning-preview--junction-window",
    });
  }
  groups.push(...productJunctionSelectionHighlight(junctions, selectedId));
  return groups;
}

/** Expose the shared physical-end formatter for the dialog's junction copy. */
export function preparedEndLabelForDisplay(end: DnaEnd): string {
  return dnaEndLabel(end);
}
