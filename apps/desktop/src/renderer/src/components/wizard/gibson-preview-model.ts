/**
 * The annotations the Gibson previews draw, derived only from frozen facts.
 *
 * `VectorPlanPreview` shows the *source* molecule with its own features and the
 * planned preparation layered on it, so the drawing needs three things the OVE
 * canvas cannot infer: which arcs are kept, which arc leaves, and where the
 * molecule opens. All three exist in `VectorPreparationFacts`; this module only
 * turns half-open core spans into the drawable, non-wrapping arcs the pinned
 * fork's selection channel accepts, and formats the caption from the same facts.
 *
 * Nothing here re-plans the vector. `describeVectorPreparation` remains the one
 * sentence source; the caption rows add the coordinates the packet asks for and
 * never reconcile two plans, because there is only one plan to read.
 */
import type { MoleculeDocument } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { resolvePrimerBinding } from "@slapgene/ove-adapter";

import type { CreateDocumentPayload } from "../../../../shared/ipc";
import type { VectorPreparationFacts } from "../../vector-preparation";
import { describeVectorPreparation } from "../../vector-preparation";
import { originalSpan, originalSpanLabel } from "../../assembly-wizard-model";

export type { PreviewSpan } from "./preview-span";
import type { PreviewSpan } from "./preview-span";

/**
 * The design tokens every Gibson preview pass draws with.
 *
 * They live here, next to the annotations, so a renamed token is one edit and a
 * unit test can resolve each name through `@slapgene/ui` before a dialog opens.
 * A preview never writes a colour literal.
 */
export const PREVIEW_TOKENS = Object.freeze({
  kept: "--og-color-accent",
  removed: "--og-color-danger",
  primer: "--og-color-success",
  junction: "--og-color-warning-text",
} as const);

/**
 * A vector primer design as the panel and the preview read it.
 *
 * It is `VectorPrimerDesign` structurally. `gcPercent` stays optional so a
 * caller that has no science value (or a test fixture) is shown as unavailable
 * instead of deriving a number from the residues.
 */
export interface VectorPrimerFacts {
  readonly forward: {
    readonly name: string;
    readonly sequence: string;
    readonly bindingStart: number;
    readonly bindingEnd: number;
    readonly tmCelsius: number;
    readonly gcPercent?: number | null;
  };
  readonly reverse: {
    readonly name: string;
    readonly sequence: string;
    readonly bindingStart: number;
    readonly bindingEnd: number;
    readonly tmCelsius: number;
    readonly gcPercent?: number | null;
  };
  readonly amplicon: { readonly residues: string; readonly length: number };
}

/** One designed vector primer placed on the source molecule. */
export interface VectorPrimerFootprint {
  readonly side: "forward" | "reverse";
  readonly name: string;
  readonly sequence: string;
  readonly tmCelsius: number;
  /** The binding region's GC, or null when the model does not publish it. */
  readonly gcPercent: number | null;
  /** Bases at the 5' end outside the footprint; the vector pair carries none. */
  readonly tailLength: number;
  /** 1-based inclusive source coordinates, e.g. `2847–2866`. */
  readonly label: string;
  readonly arcs: readonly PreviewSpan[];
  /** The strand the designed footprint anneals to, in the created product. */
  readonly strand: "+" | "-";
}

/** One caption row: a fact's label and its already-formatted value. */
export interface PreviewFactRow {
  readonly label: string;
  readonly value: string;
}

export interface VectorPreviewCaption {
  readonly rows: readonly PreviewFactRow[];
  /** `describeVectorPreparation(facts)`, verbatim. */
  readonly sentence: string;
  /** `facts.retainedLength`: the planned molecule's length. */
  readonly plannedLength: number;
  /** The source coordinate the planned molecule starts at. */
  readonly plannedOrigin: number;
  /** Bases that leave the source; 0 when nothing is removed. */
  readonly removedLength: number;
  readonly keptLabel: string;
  readonly removedLabel: string;
  readonly junctionLabel: string;
}

export interface VectorPreviewAnnotation {
  readonly kept: readonly PreviewSpan[];
  readonly removed: readonly PreviewSpan[];
  readonly junction: PreviewSpan | null;
}

/** `11,203` for the user; no locale dependency so two runs agree. */
import { grouped } from "./grouped-number";

/**
 * Split a core span into drawable arcs on a molecule of `size` residues.
 *
 * `vector-preparation` represents an origin-crossing span as `start > end`
 * (the arc runs to the end of the molecule and continues at 0), and a span with
 * `start === end` as empty. The OVE selection channel draws inclusive ranges, so
 * a wrapped span becomes two arcs; a reversed range is never passed through.
 */
export function drawableArcs(start: number, end: number, size: number): readonly PreviewSpan[] {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || size <= 0) return [];
  if (start === end) return [];
  const from = Math.max(0, Math.min(start, size));
  const to = Math.max(0, Math.min(end, size));
  if (start < end) return from < to ? [{ start: from, end: to }] : [];
  const arcs: PreviewSpan[] = [];
  if (from < size) arcs.push({ start: from, end: size });
  if (to > 0) arcs.push({ start: 0, end: to });
  return arcs;
}

/** `1-2,758 + 3,348-7,235`; the same 1-based inclusive convention as the model. */
export function arcLabel(arcs: readonly PreviewSpan[]): string {
  if (arcs.length === 0) return "none";
  return arcs.map((arc) => `${grouped(arc.start + 1)}-${grouped(arc.end)}`).join(" + ");
}

/** Bases covered by a possibly-wrapping span. */
export function spanLength(span: PreviewSpan, size: number): number {
  const start = Math.max(0, Math.min(span.start, size));
  const end = Math.max(0, Math.min(span.end, size));
  if (start < end) return end - start;
  if (start > end) return size - start + end;
  return 0;
}

/** The kept, removed and junction arcs of one resolved preparation. */
export function vectorPreviewAnnotation(
  facts: VectorPreparationFacts,
  size: number,
): VectorPreviewAnnotation {
  const kept = facts.kept.flatMap((arc) => drawableArcs(arc.start, arc.end, size));
  const removed =
    facts.removed === null ? [] : drawableArcs(facts.removed.start, facts.removed.end, size);
  const junction =
    facts.junction === null
      ? null
      : (drawableArcs(facts.junction.position, facts.junction.position + 1, size)[0] ?? null);
  return { kept, removed, junction };
}

/**
 * The Vector tab's caption: the facts row by row, plus the model's sentence.
 *
 * `source` is the molecule being drawn; its name and length are the only values
 * read from it. Every coordinate comes from `facts`.
 */
export function vectorPreviewCaption(
  facts: VectorPreparationFacts,
  source: Pick<MoleculeDocument, "name" | "residues">,
): VectorPreviewCaption {
  const size = source.residues.length;
  const keptArcs = facts.kept.map((arc) => ({
    start: arc.start,
    end: arc.end,
  }));
  const removedArcs =
    facts.removed === null ? [] : drawableArcs(facts.removed.start, facts.removed.end, size);
  const removedLength = facts.removed === null ? 0 : spanLength(facts.removed, size);
  const keptLabel = `${arcLabel(keptArcs)} (${grouped(facts.retainedLength)} bp)`;
  const removedLabel =
    facts.removed === null || removedLength === 0
      ? "none"
      : `${arcLabel(removedArcs)} (${grouped(removedLength)} bp)`;
  const junctionLabel =
    facts.junction === null
      ? "none"
      : `${grouped(facts.junction.position + 1)} (${facts.junction.kind})`;
  return {
    rows: [
      {
        label: "Source",
        value: `${source.name} · ${grouped(size)} bp`,
      },
      { label: "Planned length", value: `${grouped(facts.retainedLength)} bp` },
      { label: "Kept", value: keptLabel },
      { label: "Removed", value: removedLabel },
      { label: "Junction", value: junctionLabel },
      { label: "Mechanism", value: facts.mechanism },
    ],
    sentence: describeVectorPreparation(facts),
    plannedLength: facts.retainedLength,
    plannedOrigin: facts.junction?.position ?? 0,
    removedLength,
    keptLabel,
    removedLabel,
    junctionLabel,
  };
}

/**
 * One designed vector primer's inspection facts, source frame when available.
 *
 * The sequence, Tm and GC are published by the science for both sides in every
 * orientation. `sourceLabel` and `strand` are null only when the plan is the
 * reverse complement: then a top-strand source range cannot name the binding
 * footprint, and the panel says so instead of mirroring a coordinate. Keeping
 * the published molecular values in the same row means the reverse view never
 * hides the pair the user just designed.
 */
export interface VectorPrimerRow {
  readonly side: "forward" | "reverse";
  readonly name: string;
  readonly sequence: string;
  readonly tmCelsius: number;
  readonly gcPercent: number | null;
  /** 1-based inclusive source coordinates, or null on a reverse-complement plan. */
  readonly sourceLabel: string | null;
  /** The source top strand the footprint is reported on, or null. */
  readonly strand: "+" | "-" | null;
  /** 3' binding footprint length in primer bases. */
  readonly bindingLength: number;
  /** Bases at the 5' end outside the footprint; the vector pair carries none. */
  readonly tailLength: number;
  /** Drawable source arcs; empty when no source span is published. */
  readonly arcs: readonly PreviewSpan[];
}

export function vectorPrimerRows(
  design: VectorPrimerFacts | null,
  options: {
    readonly origin: number;
    readonly sourceLength: number;
    readonly orientation: "+" | "-";
  },
): readonly VectorPrimerRow[] {
  if (design === null) return [];
  const size = options.sourceLength;
  const mapped = options.orientation === "+" && size > 0;
  return (["forward", "reverse"] as const).map((side) => {
    const primer = design[side];
    const span = mapped
      ? originalSpan(options.origin, size, primer.bindingStart, primer.bindingEnd)
      : null;
    const bindingLength = Math.max(0, primer.bindingEnd - primer.bindingStart);
    const arcs: readonly PreviewSpan[] =
      span === null
        ? []
        : span.wraps
          ? [
              { start: span.start, end: size },
              { start: 0, end: span.end },
            ]
          : [{ start: span.start, end: span.end }];
    return {
      side,
      name: primer.name,
      sequence: primer.sequence,
      tmCelsius: primer.tmCelsius,
      gcPercent: primer.gcPercent ?? null,
      sourceLabel: span === null ? null : originalSpanLabel(span, size),
      strand: span === null ? null : side === "forward" ? "+" : "-",
      bindingLength,
      tailLength: Math.max(0, primer.sequence.length - bindingLength),
      arcs,
    };
  });
}

/**
 * Map the designed vector pair from the rotated plan back to the source.
 *
 * `bindingStart`/`bindingEnd` are measured on the plan's rotated frame, whose
 * first base is `origin`; `originalSpan` is the same remap the Vector tab has
 * always used, so the preview and the panel cannot disagree. A reverse-
 * complemented plan binds the bottom strand, which a top-strand source range
 * cannot name, so it publishes no footprint (the caller says so instead of
 * showing a mirrored coordinate).
 */
export function vectorPrimerFootprints(
  design: VectorPrimerFacts | null,
  options: {
    readonly origin: number;
    readonly sourceLength: number;
    readonly orientation: "+" | "-";
  },
): readonly VectorPrimerFootprint[] {
  return vectorPrimerRows(design, options).flatMap((row) =>
    row.sourceLabel === null || row.strand === null
      ? []
      : [
          {
            side: row.side,
            name: row.name,
            sequence: row.sequence,
            tmCelsius: row.tmCelsius,
            gcPercent: row.gcPercent,
            tailLength: row.tailLength,
            label: row.sourceLabel,
            arcs: row.arcs,
            // `gibsonPrimers` stores the forward footprint on the forward
            // strand and the reverse footprint on the reverse strand of the
            // product.
            strand: row.strand,
          },
        ],
  );
}

/**
 * The document the product preview draws: a projection of the create payload.
 *
 * This is not a second model. It copies the payload's residues, topology,
 * features and primers verbatim, exactly as `createPayloadFromProduct` hands
 * them to the create channel, so a preview and the created document cannot
 * disagree about length, annotation count or a feature's span. The agreement
 * test builds both from one payload and compares them, and compares the adapter
 * projection the map actually draws.
 */
export function productPreviewDocument(payload: CreateDocumentPayload): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "assembly-product-preview",
    name: payload.name,
    molecule: payload.molecule,
    topology: payload.topology,
    residues: payload.residues,
    ...(payload.features === undefined ? {} : { features: payload.features }),
    ...(payload.primers === undefined ? {} : { primers: payload.primers }),
  });
}

/**
 * One primer the product preview actually draws, with the adapter's resolved
 * product span. The binding is the same resolution `StaticMapPreview` uses, so
 * a caption row and a drawn primer cannot disagree. A refused binding is
 * reported by code instead of a guessed position.
 */
export interface ProductPrimerPosition {
  readonly name: string;
  readonly sequence: string;
  /** 1-based inclusive product span, or null when the primer is not drawn. */
  readonly label: string | null;
  readonly strand: "+" | "-" | null;
  readonly refusalCode: string | null;
}

export function productPrimerPositions(
  payload: CreateDocumentPayload,
): readonly ProductPrimerPosition[] {
  return (payload.primers ?? []).map((primer) => {
    const resolution = resolvePrimerBinding(primer, {
      residues: payload.residues,
      topology: payload.topology,
      strandedness: "double",
    });
    if (!resolution.ok) {
      return {
        name: primer.name,
        sequence: primer.sequence,
        label: null,
        strand: null,
        refusalCode: resolution.code,
      };
    }
    return {
      name: primer.name,
      sequence: primer.sequence,
      label: `${String(resolution.binding.start + 1)}–${String(resolution.binding.end)}`,
      strand: resolution.binding.strand === "forward" ? "+" : "-",
      refusalCode: null,
    };
  });
}

/** `12-40`, or `12-40+60-80` for a joined feature; one entry per feature. */
export function featureSpanLabels(
  features: NonNullable<CreateDocumentPayload["features"]>,
): readonly string[] {
  return features.map((feature) =>
    feature.location.segments
      .map((segment) => `${String(segment.start)}-${String(segment.end)}`)
      .join("+"),
  );
}
