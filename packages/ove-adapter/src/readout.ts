/**
 * Core-selection read-out.
 *
 * The sequence and map status line must describe the authoritative selection,
 * not OVE's transient `selectionLayer`. This module therefore accepts only the
 * core `SelectionState` shape (half-open spans plus caret) and the canonical
 * document; it has no OVE import and no store access.
 *
 * Display positions are 1-based and inclusive, matching the SnapGene status
 * convention in `docs/ui-reference.md` ("`Start..End = N bp [GC%]`"), while the
 * returned numeric fields stay in core's 0-based half-open coordinates.
 */
import type { MoleculeDocument, Span } from "@slapgene/core";
import { runMeltingTemperature } from "@slapgene/science";

export interface CoreSelectionReadout {
  readonly kind: "none" | "caret" | "range" | "wrapped";
  /** 0-based half-open start of the first selected residue. */
  readonly start: number | null;
  /** 0-based half-open end of the last selected residue. */
  readonly end: number | null;
  /** Number of residues covered by range spans. */
  readonly length: number;
  /** GC percentage over the selected residues, one decimal place. */
  readonly gcPercent: number | null;
  /** Core caret position in 0-based half-open coordinates. */
  readonly caret: number | null;
  readonly spans: readonly { readonly start: number; readonly end: number }[];
  /** Nearest-neighbour Tm of a single contiguous selection, or null. */
  readonly tmCelsius: number | null;
  /** Human-readable status text. */
  readonly label: string;
}

function rangeSpans(selection: {
  readonly spans: readonly Span[];
}): readonly { readonly start: number; readonly end: number }[] {
  return selection.spans
    .filter((span) => span.kind === "range" && span.end > span.start)
    .map((span) => ({ start: span.start, end: span.end }));
}

function gcPercentFor(
  document: MoleculeDocument,
  spans: readonly { start: number; end: number }[],
): number {
  let gc = 0;
  let total = 0;
  for (const span of spans) {
    for (
      let index = Math.max(0, span.start);
      index < Math.min(span.end, document.residues.length);
      index += 1
    ) {
      const residue = document.residues.charAt(index).toUpperCase();
      total += 1;
      if (residue === "G" || residue === "C") {
        gc += 1;
      }
    }
  }
  if (total === 0) {
    return 0;
  }
  return Math.round((gc / total) * 1000) / 10;
}

/** One contiguous selection's nearest-neighbour Tm at the primer conditions. */
function selectionTm(
  document: MoleculeDocument,
  span: { readonly start: number; readonly end: number },
): number | null {
  const sequence = document.residues
    .slice(Math.max(0, span.start), Math.min(span.end, document.residues.length))
    .toUpperCase();
  if (sequence.length < 2 || !/^[ACGT]+$/u.test(sequence)) return null;
  const { celsius } = runMeltingTemperature({ naMillimolar: 50, oligoNanomolar: 250 }, [
    {
      kind: "sequence",
      molecule: "dna",
      topology: "linear",
      strandedness: "single",
      residues: sequence,
    },
  ]);
  return Number.isFinite(celsius) ? celsius : null;
}

/**
 * The `start..end = N bp` members of a range selection, without GC or Tm.
 *
 * The status bar uses this as the prefix of its fuller readout, and the surface
 * pill uses it alone so following a drag never pays for a Tm computation.
 */
export function selectionRangeLabel(
  spans: readonly { readonly start: number; readonly end: number }[],
): string | null {
  const ranges = spans.filter((span) => span.end > span.start);
  if (ranges.length === 0) return null;
  const length = ranges.reduce((total, span) => total + (span.end - span.start), 0);
  const members = ranges
    .map((span) =>
      span.end - span.start === 1
        ? `${String(span.start + 1)}`
        : `${String(span.start + 1)}..${String(span.end)}`,
    )
    .join(" + ");
  return `${ranges.length > 1 ? "Wrapped " : ""}${members} = ${String(length)} bp`;
}

export function selectionReadout(
  document: MoleculeDocument,
  selection: {
    readonly spans: readonly Span[];
    readonly caret: number | null;
  },
): CoreSelectionReadout {
  const spans = rangeSpans(selection);
  if (spans.length === 0) {
    if (selection.caret === null) {
      return {
        kind: "none",
        start: null,
        end: null,
        length: 0,
        gcPercent: null,
        caret: null,
        spans: [],
        tmCelsius: null,
        label: "No Selection",
      };
    }
    return {
      kind: "caret",
      start: null,
      end: null,
      length: 0,
      gcPercent: null,
      caret: selection.caret,
      spans: [],
      tmCelsius: null,
      label: `Caret ${String(selection.caret + 1)} = 0 bp`,
    };
  }
  const first = spans[0] as { readonly start: number; readonly end: number };
  const last = spans[spans.length - 1] as { readonly start: number; readonly end: number };
  const wrapped = spans.length > 1;
  const length = spans.reduce((total, span) => total + (span.end - span.start), 0);
  const gcPercent = gcPercentFor(document, spans);
  const tmCelsius = spans.length === 1 ? selectionTm(document, first) : null;
  const rangeLabel = selectionRangeLabel(spans) ?? "";
  return {
    kind: wrapped ? "wrapped" : "range",
    start: first.start,
    end: last.end,
    length,
    gcPercent,
    tmCelsius,
    caret: null,
    spans,
    label:
      `${rangeLabel} [${gcPercent.toFixed(1)}% GC]` +
      (tmCelsius === null ? "" : ` · Tm = ${tmCelsius.toFixed(1)} °C`),
  };
}
