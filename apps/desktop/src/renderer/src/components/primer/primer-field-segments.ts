/**
 * VR05: nucleotide-level segments drawn behind the shared editable primer field.
 *
 * The endpoints are supplied by the authoritative primer inspection projection
 * (`primerFieldSegments` in `primer-inspection.ts`), never derived from the
 * rendered characters. This module only names and locates those published
 * runs so the field's decoration layer and its accessible description agree.
 */
type PrimerFieldSegmentKind = "tail" | "extension" | "binding";

/** One 0-based half-open segment of the full primer, in 5'->3' order. */
export interface PrimerFieldSegment {
  readonly kind: PrimerFieldSegmentKind;
  readonly start: number;
  readonly end: number;
}

const PRIMER_FIELD_SEGMENT_LABELS: Readonly<Record<PrimerFieldSegmentKind, string>> = {
  tail: "5′ homology tail",
  extension: "5′ site extension",
  binding: "3′ annealing",
};

/** The visible, already-approved name of one published primer region. */
function primerFieldSegmentLabel(kind: PrimerFieldSegmentKind): string {
  return PRIMER_FIELD_SEGMENT_LABELS[kind];
}

/** The segment covering `index`, or null when that base is undecorated. */
export function primerFieldSegmentAt(
  segments: readonly PrimerFieldSegment[],
  index: number | null,
): PrimerFieldSegment | null {
  if (index === null) return null;
  return segments.find((segment) => index >= segment.start && index < segment.end) ?? null;
}

/** Hover/accessible detail for one published segment, in 1-based primer bases. */
export function primerFieldSegmentDetail(segment: PrimerFieldSegment): string {
  return `${primerFieldSegmentLabel(segment.kind)} · bases ${String(segment.start + 1)}–${String(
    segment.end,
  )} · ${String(segment.end - segment.start)} nt`;
}
