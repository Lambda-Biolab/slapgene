/**
 * The extra molecular facts the primer rows show, from published fields only.
 *
 * `PrimerPairEditor` already renders the designed pair's Tm, binding span, 5'
 * tail and restored half-site from `primer-row-model.ts`. UI-7 adds the GC of
 * the binding region, the strand each footprint anneals to, the binding span in
 * the *source* molecule's coordinates, and a compact bar that separates the 5'
 * tail from the 3' binding region.
 *
 * GC has one canonical display scope across designed, edited, inspector and
 * vector rows: the binding-region GC. The value comes from the published
 * `gcPercent` only; no view derives it from the residues. The label says so
 * explicitly (`Binding GC`) and the publication model supplies that scope for
 * every provenance (designed rows match edited rows for the same binding site
 * once the model publishes the same scope).
 *
 * Nothing here searches, designs or measures. `gcPercent`, `bindingStart/End`,
 * `tail` and `siteExtension` are `AssemblyPrimerView` fields; the source span is
 * the shared `originalSpan` remap the Vector tab already uses. The 5' homology
 * tail and a restored half-site are additions that do not exist on the
 * template, so they are shown as primer segments and never given a template
 * coordinate they do not have.
 */
import { PRIMER_TM_NA_MILLIMOLAR, PRIMER_TM_OLIGO_NANOMOLAR } from "@slapgene/science";

import type { AssemblyPrimerPairView, AssemblyPrimerView } from "../../assembly-model";
import { originalSpan, originalSpanLabel } from "../../assembly-wizard-model";
import { primerRowFacts } from "../../primer-row-model";
import type { PrimerFieldSegment } from "../primer/primer-field-segments";
import type { PreviewSpan } from "./preview-span";

/** One 5'->3' segment of a primer, in primer order. */
export interface PrimerSegment {
  readonly kind: "tail" | "extension" | "binding";
  readonly length: number;
  readonly bases: string;
}

/**
 * One named region of the primer, present or not.
 *
 * The bar only draws the non-empty `segments`; the workbench also lists every
 * region with an explicit `none`, so a designed pair with no 5' extension says
 * so instead of leaving the reader to infer absence from a missing row.
 */
export interface PrimerSegmentRow {
  readonly kind: "tail" | "extension" | "binding";
  readonly length: number;
  readonly bases: string;
  readonly present: boolean;
}

export interface PrimerInspectionRow {
  readonly side: "forward" | "reverse";
  /** `Primer 1` / `Primer 2`, the row's own numbering. */
  readonly heading: string;
  readonly name: string;
  readonly sequence: string;
  /** `Tm 61.2 °C` or `Tm unavailable`, from the published value. */
  readonly tmText: string;
  /** `Binding GC 55.0%` from `gcPercent`; never computed from the residues here. */
  readonly gcText: string;
  /** `55.0%` or `unavailable` for the structured metric row. */
  readonly gcValueText: string;
  /** `+ strand` / `− strand`: which strand the footprint anneals to. */
  readonly strandText: string;
  /** `Forward · + strand` / `Reverse · − strand` for the orientation metric. */
  readonly orientationText: string;
  /** `binding 21–40` or `binding unavailable`, in the template frame. */
  readonly bindingText: string;
  /** `21–40` or `unavailable` for the structured metric row. */
  readonly bindingValueText: string;
  /** `source 201–220`, or null when the caller passed no source mapping. */
  readonly sourceText: string | null;
  /** `201–220` (or the original-molecule wording), or null without mapping. */
  readonly sourceValueText: string | null;
  /**
   * The published 5'->3' segments whose bases match this exact sequence, with
   * authoritative 0-based half-open endpoints for the editable field overlay.
   */
  readonly fieldSegments: readonly PrimerFieldSegment[];
  /** `5' tail 20 nt · overlap Tm 52.0 °C` or `no 5' tail`. */
  readonly tailText: string;
  /** `regenerated site +CCCGGG`, or null when the pair restores none. */
  readonly extensionText: string | null;
  /** The primer's 5'->3' layout for the compact bar, non-empty regions only. */
  readonly segments: readonly PrimerSegment[];
  /** Every named region in primer order, including absent ones. */
  readonly segmentRows: readonly PrimerSegmentRow[];
  /** The binding footprint in the template/plan frame, for the plan preview. */
  readonly bindingSpans: readonly PreviewSpan[];
  /**
   * The terminal reverse primer's closing-tail expectation. Null unless the
   * caller declares a linear product and marks this side terminal; the pair is
   * never assumed to be terminal from its position here.
   */
  readonly terminalTailText: string | null;
  /** `expected-absent` is the valid linear case; `stale-circular` is a warning. */
  readonly terminalTailState: "expected-absent" | "stale-circular" | null;
}

export interface PrimerInspectionOptions {
  /**
   * The planned part's origin and the source molecule's length. When present,
   * each resolved binding footprint is reported in source coordinates through
   * `originalSpan`; otherwise only the template frame is reported.
   */
  readonly source?: { readonly origin: number; readonly length: number } | null;
  /**
   * The declared product topology. Only `linear` gives the terminal reverse
   * primer a closing-tail expectation; a circular pair keeps its closing tail.
   */
  readonly productTopology?: "circular" | "linear";
  /**
   * True for the last fragment row's reverse primer when the product is linear.
   * The orchestrator owns topology and row order, so this is passed in, never
   * inferred from the primer's sequence or its position in a list.
   */
  readonly terminalReverse?: boolean;
  /**
   * Naming of the mapped source span. Default `source` keeps the template
   * remap wording; `original` names the original-molecule Vector footprint.
   */
  readonly sourceFrameLabel?: "source" | "original";
}

/** Which strand a designed pair's footprint anneals to on the planned part. */
const STRAND_BY_SIDE = { forward: "+", reverse: "-" } as const;

function bindingSpans(primer: AssemblyPrimerView): readonly PreviewSpan[] {
  if (primer.bindingStart === null || primer.bindingEnd === null) return [];
  if (primer.bindingStart >= primer.bindingEnd) return [];
  return [{ start: primer.bindingStart, end: primer.bindingEnd }];
}

function gcValueText(primer: AssemblyPrimerView): string {
  // `gcPercent` falls back to 0 in the model when the science found no binding
  // site; without a resolved footprint there is no binding region to report.
  if (primer.bindingStart === null || primer.bindingEnd === null) {
    return "unavailable";
  }
  const value: unknown = primer.gcPercent;
  return typeof value === "number" && Number.isFinite(value)
    ? `${value.toFixed(1)}%`
    : "unavailable";
}

function gcText(primer: AssemblyPrimerView): string {
  return `Binding GC ${gcValueText(primer)}`;
}

/**
 * The editable field's nucleotide-level segments, from the published fields.
 *
 * Endpoints come from the authoritative `tail`, `siteExtension` and
 * `bindingRegion` lengths, never by searching the characters. When an edit has
 * moved the sequence past those published fields (before revalidation replaces
 * them), the split no longer describes this sequence, so no overlay is drawn
 * onto unrelated bases instead of painting a stale endpoint.
 */
function primerFieldSegments(primer: AssemblyPrimerView): readonly PrimerFieldSegment[] {
  const parts: readonly {
    readonly kind: PrimerFieldSegment["kind"];
    readonly bases: string;
  }[] = [
    { kind: "tail", bases: primer.tail },
    { kind: "extension", bases: primer.siteExtension },
    { kind: "binding", bases: primer.bindingRegion },
  ];
  const segments: PrimerFieldSegment[] = [];
  let cursor = 0;
  for (const part of parts) {
    const end = cursor + part.bases.length;
    if (part.bases.length > 0) {
      if (primer.sequence.slice(cursor, end) !== part.bases) return [];
      segments.push({ kind: part.kind, start: cursor, end });
    }
    cursor = end;
  }
  return cursor === primer.sequence.length ? segments : [];
}

function segmentsOf(primer: AssemblyPrimerView): readonly PrimerSegment[] {
  return [
    ...(primer.tail.length === 0
      ? []
      : [{ kind: "tail" as const, length: primer.tail.length, bases: primer.tail }]),
    ...(primer.siteExtension.length === 0
      ? []
      : [
          {
            kind: "extension" as const,
            length: primer.siteExtension.length,
            bases: primer.siteExtension,
          },
        ]),
    { kind: "binding" as const, length: primer.bindingRegion.length, bases: primer.bindingRegion },
  ];
}

const SEGMENT_KINDS = ["tail", "extension", "binding"] as const;

function segmentRowsOf(primer: AssemblyPrimerView): readonly PrimerSegmentRow[] {
  return SEGMENT_KINDS.map((kind) => {
    const bases =
      kind === "tail"
        ? primer.tail
        : kind === "extension"
          ? primer.siteExtension
          : primer.bindingRegion;
    return { kind, length: bases.length, bases, present: bases.length > 0 };
  });
}

/** The mapped original-molecule span, named in the requested coordinate frame. */
function sourceFacts(
  primer: AssemblyPrimerView,
  options: PrimerInspectionOptions,
): { readonly sourceText: string | null; readonly sourceValueText: string | null } {
  const source = options.source ?? null;
  if (source === null || primer.bindingStart === null || primer.bindingEnd === null) {
    return { sourceText: null, sourceValueText: null };
  }
  const label = originalSpanLabel(
    originalSpan(source.origin, source.length, primer.bindingStart, primer.bindingEnd),
    source.length,
  );
  return {
    sourceText: `source ${label}`,
    sourceValueText:
      options.sourceFrameLabel === "original" ? `binding ${label} in the original molecule` : label,
  };
}

/**
 * One primer's inspection row.
 *
 * `side` is the pair's own order: Primer 1 is the forward primer, Primer 2 the
 * reverse. The wizard designs both on the planned part, so Primer 1's footprint
 * is on that part's + strand and Primer 2's on its − strand, which is the strand
 * `gibsonPrimers` records for the created document.
 */
export function inspectPrimer(
  primer: AssemblyPrimerView,
  side: "forward" | "reverse",
  options: PrimerInspectionOptions = {},
): PrimerInspectionRow {
  const facts = primerRowFacts(primer, side === "forward" ? 0 : 1, null);
  const source = sourceFacts(primer, options);
  const terminalTail = terminalTailFact(primer, side, options);
  const strandText = `${STRAND_BY_SIDE[side]} strand`;
  return {
    side,
    heading: facts.heading,
    name: primer.name,
    sequence: primer.sequence,
    tmText: facts.tmText,
    gcText: gcText(primer),
    gcValueText: gcValueText(primer),
    strandText,
    orientationText: `${SIDE_LABEL[side]} · ${strandText}`,
    bindingText: facts.bindingText,
    bindingValueText: facts.bindingValueText,
    sourceText: source.sourceText,
    sourceValueText: source.sourceValueText,
    fieldSegments: primerFieldSegments(primer),
    tailText: facts.tailText,
    extensionText:
      facts.siteExtensionText === null ? null : `regenerated site ${facts.siteExtensionText}`,
    segments: segmentsOf(primer),
    segmentRows: segmentRowsOf(primer),
    bindingSpans: bindingSpans(primer),
    terminalTailText: terminalTail.text,
    terminalTailState: terminalTail.state,
  };
}

/**
 * The terminal reverse primer of a linear product has no closing homology
 * tail, and that absence is the expected design, not a missing feature. A tail
 * still present after a topology change is named as a stale circular design
 * rather than shown as a valid closing arm.
 */
function terminalTailFact(
  primer: AssemblyPrimerView,
  side: "forward" | "reverse",
  options: PrimerInspectionOptions,
): {
  readonly text: string | null;
  readonly state: "expected-absent" | "stale-circular" | null;
} {
  if (
    options.productTopology !== "linear" ||
    side !== "reverse" ||
    options.terminalReverse !== true
  ) {
    return { text: null, state: null };
  }
  if (primer.tail.length === 0) {
    return {
      text: "No closing 5′ homology tail: expected for the terminal reverse primer of a linear product, whose product has two free ends and no closing junction.",
      state: "expected-absent",
    };
  }
  return {
    text: "This reverse primer carries a 5′ homology tail left from a stale circular design. A linear product has no closing junction, so regenerate the pair before assembling.",
    state: "stale-circular",
  };
}

export function inspectPrimerPair(
  pair: AssemblyPrimerPairView,
  options: PrimerInspectionOptions = {},
): readonly PrimerInspectionRow[] {
  return (["forward", "reverse"] as const).map((side) => inspectPrimer(pair[side], side, options));
}

/**
 * The distinct binding inspector's published facts.
 *
 * The inspector is a separate view of the same designed primer, not a second
 * renderer of it: every value here is copied from `AssemblyPrimerView` (the published
 * Tm, the published binding span and annealed region). Nothing is searched,
 * measured or inferred. Fields the model does not publish stay named as
 * unavailable instead of being filled with a plausible number.
 */
interface PrimerBindingInspectorFacts {
  /** The primer's own name, or its side when the design left the name empty. */
  readonly label: string;
  /** `41–60 · Forward` in the template frame, or null with no published span. */
  readonly contextText: string | null;
  /** `61.2 °C` or `unavailable`, from the published Tm. */
  readonly tmText: string;
  /** `20 nt` or `unavailable`, from the published annealed region. */
  readonly lengthText: string;
  /** `1 designed site` or `unavailable`: the pair publishes at most one span. */
  readonly sitesText: string;
  /** `55.0%` or `unavailable`, from the published value only; renders once under the Binding GC label. */
  readonly gcValueText: string;
  /** `Forward · + strand` / `Reverse · − strand`. */
  readonly directionText: string;
  /** The published unpaired 5' extension, or its honest unavailable state. */
  readonly extensionText: string;
  /** Exact-match status of the designed 3' footprint, never inferred anew. */
  readonly mismatchText: string;
  /** The Tm nearest-neighbour model and its fixed primer conditions. */
  readonly modelText: string;
  /** `Selected binding site 41–60 · 20 nt`, or null with no published span. */
  readonly selectedText: string | null;
  /** Why no advanced analysis is shown; this build publishes none. */
  readonly advancedReason: string;
}

const SIDE_LABEL = { forward: "Forward", reverse: "Reverse" } as const;

/** The published top-strand span, or null when the science resolved none. */
function publishedSpan(
  primer: AssemblyPrimerView,
): { readonly start: number; readonly end: number } | null {
  if (primer.bindingStart === null || primer.bindingEnd === null) return null;
  if (primer.bindingEnd <= primer.bindingStart) return null;
  return { start: primer.bindingStart, end: primer.bindingEnd };
}

/** `41–60` in 1-based template bases, or null with no published span. */
function spanLabel(span: { readonly start: number; readonly end: number } | null): string | null {
  return span === null ? null : `${String(span.start + 1)}–${String(span.end)}`;
}

/** The annealed length: the published span's, else the published region's. */
function annealedLength(
  primer: AssemblyPrimerView,
  span: { readonly start: number; readonly end: number } | null,
): number | null {
  if (span !== null) return span.end - span.start;
  return primer.bindingRegion.length > 0 ? primer.bindingRegion.length : null;
}

function inspectorTmText(primer: AssemblyPrimerView): string {
  const tm = primer.tmCelsius;
  return typeof tm === "number" && Number.isFinite(tm) ? `${tm.toFixed(1)} °C` : "unavailable";
}

function inspectorLabel(primer: AssemblyPrimerView, side: "forward" | "reverse"): string {
  const name = primer.name.trim();
  return name === "" ? `Primer ${side === "forward" ? "1" : "2"}` : name;
}

export function primerBindingInspectorFacts(
  primer: AssemblyPrimerView,
  side: "forward" | "reverse",
): PrimerBindingInspectorFacts {
  const span = publishedSpan(primer);
  const spanText = spanLabel(span);
  const length = annealedLength(primer, span);
  const strandLabel = side === "forward" ? "+ strand" : "- strand";
  const extensionBases = `${primer.tail}${primer.siteExtension}`;
  const extensionText =
    primer.bindingRegion.length === 0
      ? "extension unavailable"
      : extensionBases.length === 0
        ? "none"
        : `${String(extensionBases.length)} nt · ${extensionBases}`;
  return {
    label: inspectorLabel(primer, side),
    contextText: spanText === null ? null : `${spanText} · ${SIDE_LABEL[side]}`,
    tmText: inspectorTmText(primer),
    lengthText: length === null ? "unavailable" : `${String(length)} nt`,
    sitesText: spanText === null ? "unavailable" : "1 designed site",
    gcValueText: gcValueText(primer),
    directionText: `${SIDE_LABEL[side]} · ${strandLabel}`,
    extensionText,
    mismatchText:
      span === null
        ? "unavailable"
        : "none (exact-match 3′ design; no unpaired bases are inferred)",
    modelText:
      `DNA_NN4 nearest-neighbour Tm (${String(PRIMER_TM_NA_MILLIMOLAR)} mM Na+, ` +
      `${String(PRIMER_TM_OLIGO_NANOMOLAR)} nM oligo)`,
    selectedText:
      spanText === null || length === null
        ? null
        : `Selected binding site ${spanText} · ${String(length)} nt`,
    advancedReason:
      "No advanced binding analysis (off-target or secondary sites) is published for this primer pair, so this version shows none.",
  };
}

/**
 * The frame a primer's workbench segment bar is drawn in.
 *
 * Both rows sit directly under their editable 5′→3′ oligo field, so both draw
 * the primer's own order (5′ extension left, 3′ annealing right). A reverse
 * primer's annealing footprint reads right-to-left on the template top strand;
 * that template-frame fact stays in the published binding span and the
 * separate template-context view instead of silently mirroring the bar beneath
 * a 5′→3′ field. The bases stay the primer's own 5′→3′ characters in both rows.
 */
type PrimerDisplayFrame = "primer" | "physical";

export function primerDisplayFrame(side: "forward" | "reverse"): PrimerDisplayFrame {
  return side === "reverse" ? "primer" : "primer";
}

/** The segments in the row's displayed primer order, 5′ to 3′. */
export function primerSegmentsInFrame<T extends { readonly kind: string }>(
  segments: readonly T[],
  _side: "forward" | "reverse",
): readonly T[] {
  void _side;
  return segments;
}

/** The end labels the primer-order bar reads. */
export function primerFrameEnds(_side: "forward" | "reverse"): string {
  void _side;
  return "5′ left · 3′ right";
}

/**
 * The plan preview's compact highlight: each primer's 3' binding footprint in
 * the planned part's frame. The 5' tail and a restored half-site are additions
 * to the 5' end, not template coordinates, so they are drawn in the panel's
 * segment bar and never painted onto the molecule.
 */
export function primerHighlightSpans(pair: AssemblyPrimerPairView): {
  readonly forward: readonly PreviewSpan[];
  readonly reverse: readonly PreviewSpan[];
} {
  return {
    forward: bindingSpans(pair.forward),
    reverse: bindingSpans(pair.reverse),
  };
}
