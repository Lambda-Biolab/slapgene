/**
 * The live preview of the feature being edited.
 *
 * The dialog shows the feature on the pinned OVE linear view. A whole-document
 * map would squeeze a 552 bp CDS into a few pixels, so the preview projects a
 * slice of the document covering exactly the feature's outer span: the OVE
 * view then fills the dialog width and its axis stays in base pairs, with the
 * joins drawn as gaps between the segment arrows.
 */
import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";

import type { UiSegment } from "./feature-edit-model";

interface FeaturePreviewStyle {
  readonly name: string;
  readonly type: string;
  readonly strand: "forward" | "reverse";
  readonly color: string | null;
}

interface FeaturePreview {
  /** A linear document holding only the slice and this feature, rebased to 1. */
  readonly document: MoleculeDocument;
  /** Outer span, in bp, from the first segment's start to the last end. */
  readonly spanLength: number;
  readonly segmentCount: number;
  /** Bases the location actually covers, gaps excluded. */
  readonly splicedLength: number;
}

const MAX_NAME = 1_024;
const MAX_TYPE = 1_024;
const MAX_COLOR = 64;

/**
 * Project the draft feature, or null while a segment is incomplete or out of
 * range. The preview is advisory: refusing to draw an invalid draft is not a
 * refusal of the edit, which the submit path names separately.
 */
export function featurePreviewFor(
  document: MoleculeDocument | null,
  segments: readonly UiSegment[],
  style: FeaturePreviewStyle,
): FeaturePreview | null {
  if (document === null || document.molecule !== "dna" || segments.length === 0) return null;
  if (!segments.every((segment) => validSegment(segment, document.residues.length))) return null;
  const ordered = [...segments].sort((left, right) => left.start - right.start);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (first === undefined || last === undefined) return null;
  const outerStart = first.start - 1;
  const outerEnd = last.end;
  const spanLength = outerEnd - outerStart;
  if (spanLength <= 0) return null;

  const rebased = ordered.map((segment) => ({
    start: segment.start - 1 - outerStart,
    end: segment.end - outerStart,
  }));
  const feature: Feature = {
    id: "feature-preview",
    name: previewText(style.name, "Feature", MAX_NAME),
    type: previewText(style.type, "misc_feature", MAX_TYPE),
    strand: style.strand,
    location:
      rebased.length === 1
        ? { kind: "single", segments: [rebased[0] as { start: number; end: number }] }
        : { kind: "joined", segments: rebased },
    color: previewColor(style.color),
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
  return {
    document: moleculeDocumentFromDraft({
      documentId: "feature-preview",
      name: "Feature preview",
      molecule: "dna",
      topology: "linear",
      residues: document.residues.slice(outerStart, outerEnd),
      features: [feature],
      primers: [],
    }),
    spanLength,
    segmentCount: ordered.length,
    splicedLength: ordered.reduce((total, segment) => total + (segment.end - segment.start + 1), 0),
  };
}

function validSegment(segment: UiSegment, moleculeLength: number): boolean {
  return (
    Number.isInteger(segment.start) &&
    Number.isInteger(segment.end) &&
    segment.start >= 1 &&
    segment.end >= segment.start &&
    segment.end <= moleculeLength
  );
}

function previewText(value: string, fallback: string, limit: number): string {
  const trimmed = value.trim();
  if (trimmed === "") return fallback;
  return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
}

function previewColor(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" || trimmed.length > MAX_COLOR ? null : trimmed;
}
