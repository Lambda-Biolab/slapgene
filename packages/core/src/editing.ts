/**
 * Pure biological editing operations.
 *
 * These functions never mutate their input. They return the complete edited
 * annotation set (features, translations, edit markers) plus diagnostics for
 * any annotation that could not be mapped faithfully. The authority applies
 * the outcome in one atomic commit; this module only owns sequence and
 * coordinate biology.
 *
 * Remap policy for insert/delete/replace:
 * - features wholly before an edit are unchanged;
 * - features wholly after an edit translate by the net length change;
 * - features enclosing the edit keep their start and grow/shrink their end;
 * - partially overlapping features/segments are clipped to the surviving
 *   sequence and reported with `editing.feature-clipped`;
 * - annotations that vanish are dropped and reported, never silently.
 * A circular-wrap location always stays attached to the origin (one arm ends at
 * molecule length, the other starts at 0). Either stored arm order is valid;
 * remapping identifies the arms by shape, not position, and writes the
 * canonical length-arm-first order. If an edit destroys that shape, it degrades
 * to a single/joined location with a diagnostic.
 *
 * Translations are derived data. Their source coordinates shift when an edit
 * is wholly outside the source; any edit that overlaps a source drops that
 * translation with `editing.translation-dropped` because core has no science
 * engine to recompute protein residues.
 */
import {
  findInvalidResidue,
  type EditMarker,
  type Feature,
  type FeatureLocation,
  type FeatureSegment,
  type MoleculeDocument,
  type MoleculeType,
  type Strand,
  type Translation,
  type TranslationFrame,
} from "./document.js";
import { caretSpan, rangeSpan, type Span } from "./span.js";
import { diagnostic, type Diagnostic } from "./validation.js";

export interface SequenceEditOutcome {
  readonly residues: string;
  readonly features: readonly Feature[];
  readonly translations: readonly Translation[];
  readonly editMarkers: readonly EditMarker[];
  readonly diagnostics: readonly Diagnostic[];
}

const DNA_COMPLEMENT: Readonly<Record<string, string>> = Object.freeze({
  A: "T",
  C: "G",
  G: "C",
  T: "A",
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

const RNA_COMPLEMENT: Readonly<Record<string, string>> = Object.freeze({
  A: "U",
  C: "G",
  G: "C",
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

function complementTable(molecule: MoleculeType): Readonly<Record<string, string>> {
  if (molecule === "dna") {
    return DNA_COMPLEMENT;
  }
  if (molecule === "rna") {
    return RNA_COMPLEMENT;
  }
  throw new RangeError("Protein residues have no nucleotide complement");
}

export function complementResidues(residues: string, molecule: MoleculeType): string {
  const table = complementTable(molecule);
  let output = "";
  for (const residue of residues) {
    const complement = table[residue];
    if (complement === undefined) {
      throw new RangeError(`Residue ${JSON.stringify(residue)} has no ${molecule} complement`);
    }
    output += complement;
  }
  return output;
}

export function reverseComplementResidues(residues: string, molecule: MoleculeType): string {
  return complementResidues(residues, molecule).split("").reverse().join("");
}

function fail(diagnostics: Diagnostic[], code: string, path: string, message: string): void {
  diagnostics.push(diagnostic(code, path, message));
}

function warn(diagnostics: Diagnostic[], code: string, path: string, message: string): void {
  diagnostics.push(diagnostic(code, path, message, "warning"));
}

function unchanged(document: MoleculeDocument, diagnostics: Diagnostic[]): SequenceEditOutcome {
  return {
    residues: document.residues,
    features: document.features,
    translations: document.translations,
    editMarkers: document.editMarkers,
    diagnostics,
  };
}

function locationFromSegments(
  segments: readonly FeatureSegment[],
  kind: "single" | "joined",
): FeatureLocation {
  return kind === "single" ? { kind: "single", segments } : { kind: "joined", segments };
}

function reverseSegment(segment: FeatureSegment, length: number): FeatureSegment {
  return { start: length - segment.end, end: length - segment.start };
}

function flipStrand(strand: Strand): Strand {
  return strand === "forward" ? "reverse" : "forward";
}

function flipFrame(frame: TranslationFrame): TranslationFrame {
  switch (frame) {
    case 1:
      return -1;
    case 2:
      return -2;
    case 3:
      return -3;
    case -1:
      return 1;
    case -2:
      return 2;
    case -3:
      return 3;
  }
}

function segmentTotal(segments: readonly FeatureSegment[]): number {
  return segments.reduce((total, segment) => total + (segment.end - segment.start), 0);
}

interface Splice {
  readonly start: number;
  readonly end: number;
  readonly insertedLength: number;
}

/**
 * Map a single boundary through delete-then-insert. At an insertion point the
 * boundary moves right, which matches the public editing contract.
 */
function mapPointForSplice(point: number, splice: Splice): number {
  const delta = splice.insertedLength - (splice.end - splice.start);
  if (point >= splice.end) {
    return point + delta;
  }
  if (point <= splice.start) {
    return point;
  }
  return splice.start;
}

function remapSegmentForSplice(segment: FeatureSegment, splice: Splice): FeatureSegment | null {
  const delta = splice.insertedLength - (splice.end - splice.start);
  let candidate: FeatureSegment;
  if (splice.end > splice.start && segment.start <= splice.start && segment.end >= splice.end) {
    candidate = { start: segment.start, end: segment.end + delta };
  } else if (segment.end <= splice.start) {
    candidate = segment;
  } else if (segment.start >= splice.end) {
    candidate = { start: segment.start + delta, end: segment.end + delta };
  } else {
    // Partial overlap: keep the part that still exists after the splice. A
    // segment that starts inside a replacement survives only to the right of
    // the inserted bases, so its clipped start follows the replacement.
    const start =
      segment.start <= splice.start ? segment.start : splice.start + splice.insertedLength;
    const end = segment.end >= splice.end ? segment.end + delta : splice.start;
    candidate = { start, end };
  }
  return candidate.end > candidate.start ? candidate : null;
}

interface WrapArms {
  readonly firstValid: FeatureSegment | null;
  readonly secondValid: FeatureSegment | null;
}

function clampWrapArms(
  first: FeatureSegment | null,
  second: FeatureSegment | null,
  moleculeLength: number,
): WrapArms {
  const firstValid =
    first !== null && first.start < moleculeLength
      ? { start: first.start, end: moleculeLength }
      : null;
  const secondEnd = second === null ? 0 : Math.min(second.end, moleculeLength);
  const secondValid = second !== null && secondEnd > 0 ? { start: 0, end: secondEnd } : null;
  return { firstValid, secondValid };
}

function wholeCircleLocation(
  moleculeLength: number,
  diagnostics: Diagnostic[],
  path: string,
): FeatureLocation {
  // The edit removed the gap between the two arms, so the feature covers the
  // whole circle. A single full-length segment is the valid representation.
  warn(
    diagnostics,
    "editing.location-degraded",
    path,
    "The circular-wrap feature now covers the whole molecule; using a single full-length location",
  );
  return { kind: "single", segments: [{ start: 0, end: moleculeLength }] };
}

function wrapLocationAfterSplice(
  first: FeatureSegment | null,
  second: FeatureSegment | null,
  moleculeLength: number,
  diagnostics: Diagnostic[],
  path: string,
): FeatureLocation | null {
  const { firstValid, secondValid } = clampWrapArms(first, second, moleculeLength);

  if (firstValid !== null && secondValid !== null) {
    if (firstValid.start > secondValid.end) {
      return { kind: "circular-wrap", segments: [firstValid, secondValid] };
    }
    return wholeCircleLocation(moleculeLength, diagnostics, path);
  }

  const remaining = [firstValid, secondValid].filter(
    (segment): segment is FeatureSegment => segment !== null,
  );
  if (remaining.length === 0) {
    return null;
  }
  if (remaining.length === 1) {
    return { kind: "single", segments: remaining };
  }
  return { kind: "joined", segments: remaining };
}

interface RemapResult {
  readonly feature: Feature | null;
  readonly diagnostics: readonly Diagnostic[];
}

function warnFeatureDropped(diagnostics: Diagnostic[], path: string, feature: Feature): void {
  warn(
    diagnostics,
    "editing.feature-dropped",
    path,
    `Feature ${JSON.stringify(feature.id)} lost every residue in the edit and was removed`,
  );
}

function warnFeatureLostResidues(
  diagnostics: Diagnostic[],
  path: string,
  feature: Feature,
  before: number,
  after: number,
): void {
  if (after < before) {
    warn(
      diagnostics,
      "editing.feature-clipped",
      path,
      `Feature ${JSON.stringify(feature.id)} lost ${String(before - after)} residue(s) to the edit`,
    );
  }
}

interface WrapArmsByShape {
  readonly lengthArm: FeatureSegment | null;
  readonly originArm: FeatureSegment | null;
}

/**
 * Identify a wrap's arms by shape; either stored order is valid.
 *
 * `sourceLength` is the molecule length before the edit: the length arm still
 * ends there, while `moleculeLength` may already be the post-edit length.
 */
function wrapArmsByShape(
  segments: readonly FeatureSegment[],
  sourceLength: number,
): WrapArmsByShape {
  const lengthArm = segments.find((segment) => segment.end === sourceLength) ?? null;
  const originArm =
    segments.find((segment) => segment.start === 0 && segment !== lengthArm) ?? null;
  return { lengthArm, originArm };
}

function remapWrappedFeature(
  feature: Feature,
  splice: Splice,
  sourceLength: number,
  moleculeLength: number,
  diagnostics: Diagnostic[],
  path: string,
): RemapResult {
  const { lengthArm, originArm } = wrapArmsByShape(feature.location.segments, sourceLength);
  const first = lengthArm === null ? null : remapSegmentForSplice(lengthArm, splice);
  const second = originArm === null ? null : remapSegmentForSplice(originArm, splice);
  const location = wrapLocationAfterSplice(first, second, moleculeLength, diagnostics, path);
  if (location === null) {
    warnFeatureDropped(diagnostics, path, feature);
    return { feature: null, diagnostics };
  }
  if (location.kind !== "circular-wrap") {
    warn(
      diagnostics,
      "editing.location-degraded",
      path,
      `Feature ${JSON.stringify(feature.id)} can no longer be represented as a circular-wrap location`,
    );
  }
  warnFeatureLostResidues(
    diagnostics,
    path,
    feature,
    segmentTotal(feature.location.segments),
    segmentTotal(location.segments),
  );
  return { feature: { ...feature, location }, diagnostics };
}

function remapLinearFeature(
  feature: Feature,
  splice: Splice,
  diagnostics: Diagnostic[],
  path: string,
): RemapResult {
  const segments: FeatureSegment[] = [];
  let droppedSegment = false;
  feature.location.segments.forEach((segment) => {
    const mapped = remapSegmentForSplice(segment, splice);
    if (mapped === null) {
      droppedSegment = true;
      return;
    }
    segments.push(mapped);
  });

  if (segments.length === 0) {
    warnFeatureDropped(diagnostics, path, feature);
    return { feature: null, diagnostics };
  }

  if (droppedSegment || segmentTotal(segments) < segmentTotal(feature.location.segments)) {
    warn(
      diagnostics,
      "editing.feature-clipped",
      path,
      `Feature ${JSON.stringify(feature.id)} was clipped to the sequence surviving the edit`,
    );
  }

  const kind = segments.length === 1 ? "single" : "joined";
  return {
    feature: { ...feature, location: locationFromSegments(segments, kind) },
    diagnostics,
  };
}

function remapFeatureForSplice(
  feature: Feature,
  index: number,
  splice: Splice,
  sourceLength: number,
  moleculeLength: number,
): RemapResult {
  const diagnostics: Diagnostic[] = [];
  const path = `$.features[${String(index)}]`;
  if (feature.location.kind === "circular-wrap") {
    return remapWrappedFeature(feature, splice, sourceLength, moleculeLength, diagnostics, path);
  }
  return remapLinearFeature(feature, splice, diagnostics, path);
}

function translationAffectedBySplice(source: Span, splice: Splice): boolean {
  if (splice.end === splice.start) {
    return splice.start > source.start && splice.start < source.end;
  }
  return source.start < splice.end && source.end > splice.start;
}

function remapTranslationForSplice(
  translation: Translation,
  index: number,
  splice: Splice,
): { readonly translation: Translation | null; readonly diagnostics: readonly Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const path = `$.translations[${String(index)}]`;
  const source = translation.source;
  if (source.kind !== "range") {
    fail(
      diagnostics,
      "editing.translation-source-invalid",
      path,
      "A translation source must be a range",
    );
    return { translation: null, diagnostics };
  }

  if (translationAffectedBySplice(source, splice)) {
    warn(
      diagnostics,
      "editing.translation-dropped",
      path,
      `Translation ${JSON.stringify(translation.id)} overlaps the edit and cannot be recomputed without a science engine`,
    );
    return { translation: null, diagnostics };
  }

  if (splice.end === splice.start) {
    if (splice.start <= source.start) {
      return {
        translation: {
          ...translation,
          source: rangeSpan(
            source.start + splice.insertedLength,
            source.end + splice.insertedLength,
          ),
        },
        diagnostics,
      };
    }
    return { translation, diagnostics };
  }

  const delta = splice.insertedLength - (splice.end - splice.start);
  if (source.end <= splice.start) {
    return { translation, diagnostics };
  }
  if (source.start >= splice.end) {
    return {
      translation: {
        ...translation,
        source: rangeSpan(source.start + delta, source.end + delta),
      },
      diagnostics,
    };
  }
  // The source only partially overlaps the edit; recomputing it needs science.
  warn(
    diagnostics,
    "editing.translation-dropped",
    path,
    `Translation ${JSON.stringify(translation.id)} overlaps the edit and cannot be recomputed without a science engine`,
  );
  return { translation: null, diagnostics };
}

function remapMarkerForSplice(
  marker: EditMarker,
  index: number,
  splice: Splice,
): { readonly marker: EditMarker | null; readonly diagnostics: readonly Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const path = `$.editMarkers[${String(index)}]`;

  if (marker.span.kind === "caret") {
    const point = mapPointForSplice(marker.span.start, splice);
    if (marker.kind !== "deletion") {
      warn(
        diagnostics,
        "editing.marker-collapsed",
        path,
        "A zero-width marker is a deletion caret; the marker kind was adjusted",
      );
    }
    return { marker: { kind: "deletion", span: caretSpan(point) }, diagnostics };
  }

  const start = mapPointForSplice(marker.span.start, splice);
  const end = mapPointForSplice(marker.span.end, splice);
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  if (high <= low) {
    if (marker.kind !== "deletion") {
      warn(
        diagnostics,
        "editing.marker-collapsed",
        path,
        "The marker collapsed to the join point and is now a deletion caret",
      );
    }
    return { marker: { kind: "deletion", span: caretSpan(low) }, diagnostics };
  }
  if (marker.kind === "deletion") {
    warn(
      diagnostics,
      "editing.marker-collapsed",
      path,
      "A deletion marker must be a caret; the marker was adjusted to the join point",
    );
    return { marker: { kind: "deletion", span: caretSpan(low) }, diagnostics };
  }
  return { marker: { kind: marker.kind, span: rangeSpan(low, high) }, diagnostics };
}

type SpliceMarkerKind = "insert" | "delete" | "replace";

function newMarkerForSplice(
  start: number,
  insertedLength: number,
  kind: SpliceMarkerKind,
  diagnostics: Diagnostic[],
): EditMarker {
  if (kind === "delete") {
    return { kind: "deletion", span: caretSpan(start) };
  }
  if (kind === "insert") {
    return { kind: "insertion", span: rangeSpan(start, start + insertedLength) };
  }
  if (insertedLength === 0) {
    warn(
      diagnostics,
      "editing.marker-kind-adjusted",
      "$.editMarkers",
      "A zero-length replacement is recorded as a deletion caret, not a zero-width substitution",
    );
    return { kind: "deletion", span: caretSpan(start) };
  }
  return { kind: "substitution", span: rangeSpan(start, start + insertedLength) };
}

function spliceSpanIssues(start: number, end: number, length: number): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    fail(diagnostics, "editing.invalid-span", "$.residues", "Edit bounds must be safe integers");
    return diagnostics;
  }
  if (start < 0 || end > length || start > end) {
    fail(
      diagnostics,
      "editing.invalid-span",
      "$.residues",
      `Edit [${String(start)}, ${String(end)}) is outside the ${String(length)} residue molecule`,
    );
  }
  return diagnostics;
}

function spliceShapeIssues(
  start: number,
  end: number,
  inserted: string,
  kind: SpliceMarkerKind,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  if (kind === "insert" && start !== end) {
    fail(
      diagnostics,
      "editing.insert-requires-caret",
      "$.residues",
      "Insertion requires a caret anchor",
    );
    return diagnostics;
  }
  if (kind !== "insert" && start === end) {
    fail(
      diagnostics,
      "editing.edit-requires-range",
      "$.residues",
      "Delete and replace require a non-empty half-open range",
    );
    return diagnostics;
  }
  if (kind === "insert" && inserted.length === 0) {
    fail(
      diagnostics,
      "editing.empty-insertion",
      "$.residues",
      "An insertion must add at least one residue",
    );
  }
  return diagnostics;
}

function spliceResidueIssues(document: MoleculeDocument, inserted: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const invalid = findInvalidResidue(inserted, document.molecule);
  if (invalid !== null) {
    fail(
      diagnostics,
      "editing.invalid-residues",
      "$.residues",
      `Residue ${JSON.stringify(invalid.residue)} at index ${String(invalid.index)} is not in the ${document.molecule} IUPAC alphabet`,
    );
  }
  return diagnostics;
}

function remapFeaturesAfterSplice(
  document: MoleculeDocument,
  splice: Splice,
  residueLength: number,
  diagnostics: Diagnostic[],
): Feature[] {
  const features: Feature[] = [];
  document.features.forEach((feature, index) => {
    const remapped = remapFeatureForSplice(
      feature,
      index,
      splice,
      document.residues.length,
      residueLength,
    );
    diagnostics.push(...remapped.diagnostics);
    if (remapped.feature !== null) {
      features.push(remapped.feature);
    }
  });
  return features;
}

function remapTranslationsAfterSplice(
  document: MoleculeDocument,
  splice: Splice,
  diagnostics: Diagnostic[],
): Translation[] {
  const translations: Translation[] = [];
  document.translations.forEach((translation, index) => {
    const remapped = remapTranslationForSplice(translation, index, splice);
    diagnostics.push(...remapped.diagnostics);
    if (remapped.translation !== null) {
      translations.push(remapped.translation);
    }
  });
  return translations;
}

function remapMarkersAfterSplice(
  document: MoleculeDocument,
  splice: Splice,
  diagnostics: Diagnostic[],
): EditMarker[] {
  const editMarkers: EditMarker[] = [];
  document.editMarkers.forEach((marker, index) => {
    const remapped = remapMarkerForSplice(marker, index, splice);
    diagnostics.push(...remapped.diagnostics);
    if (remapped.marker !== null) {
      editMarkers.push(remapped.marker);
    }
  });
  return editMarkers;
}

function applySpliceEdit(
  document: MoleculeDocument,
  start: number,
  end: number,
  inserted: string,
  kind: SpliceMarkerKind,
): SequenceEditOutcome {
  const spanIssues = spliceSpanIssues(start, end, document.residues.length);
  if (spanIssues.length > 0) {
    return unchanged(document, spanIssues);
  }
  const shapeIssues = spliceShapeIssues(start, end, inserted, kind);
  if (shapeIssues.length > 0) {
    return unchanged(document, shapeIssues);
  }
  const residueIssues = spliceResidueIssues(document, inserted);
  if (residueIssues.length > 0) {
    return unchanged(document, residueIssues);
  }

  const diagnostics: Diagnostic[] = [];
  const splice: Splice = { start, end, insertedLength: inserted.length };
  const residues = document.residues.slice(0, start) + inserted + document.residues.slice(end);
  const features = remapFeaturesAfterSplice(document, splice, residues.length, diagnostics);
  const translations = remapTranslationsAfterSplice(document, splice, diagnostics);
  const editMarkers = remapMarkersAfterSplice(document, splice, diagnostics);
  editMarkers.push(newMarkerForSplice(start, inserted.length, kind, diagnostics));

  return { residues, features, translations, editMarkers, diagnostics };
}

export function editInsert(
  document: MoleculeDocument,
  at: Span,
  residues: string,
): SequenceEditOutcome {
  return applySpliceEdit(document, at.start, at.end, residues, "insert");
}

export function editDelete(document: MoleculeDocument, span: Span): SequenceEditOutcome {
  return applySpliceEdit(document, span.start, span.end, "", "delete");
}

export function editReplace(
  document: MoleculeDocument,
  span: Span,
  residues: string,
): SequenceEditOutcome {
  return applySpliceEdit(document, span.start, span.end, residues, "replace");
}

function wrapLocationAfterWholeReverseComplement(
  segments: readonly FeatureSegment[],
  moleculeLength: number,
): FeatureLocation {
  const first = segments.find((segment) => segment.end === moleculeLength);
  const second = segments.find((segment) => segment.start === 0);
  if (first !== undefined && second !== undefined && first !== second) {
    return { kind: "circular-wrap", segments: [first, second] };
  }
  if (segments.length === 1) {
    return locationFromSegments(segments, "single");
  }
  return locationFromSegments(segments, "joined");
}

function reverseComplementWhole(document: MoleculeDocument): SequenceEditOutcome {
  const length = document.residues.length;
  const residues = reverseComplementResidues(document.residues, document.molecule);

  const features = document.features.map((feature): Feature => {
    const transformed = feature.location.segments
      .map((segment) => reverseSegment(segment, length))
      .reverse();
    const location =
      feature.location.kind === "circular-wrap"
        ? wrapLocationAfterWholeReverseComplement(transformed, length)
        : locationFromSegments(transformed, transformed.length === 1 ? "single" : "joined");
    return { ...feature, location, strand: flipStrand(feature.strand) };
  });

  const translations = document.translations.map((translation): Translation => {
    const source = translation.source;
    if (source.kind !== "range") {
      return translation;
    }
    return {
      ...translation,
      source: rangeSpan(length - source.end, length - source.start),
      frame: flipFrame(translation.frame),
      sourceStrand: flipStrand(translation.sourceStrand),
    };
  });

  const editMarkers = document.editMarkers.map((marker): EditMarker => {
    if (marker.span.kind === "caret") {
      return { kind: "deletion", span: caretSpan(length - marker.span.start) };
    }
    const start = length - marker.span.end;
    const end = length - marker.span.start;
    return { kind: marker.kind, span: rangeSpan(start, end) };
  });

  return { residues, features, translations, editMarkers, diagnostics: [] };
}

interface TargetedRcResult {
  readonly feature: Feature | null;
  readonly diagnostics: readonly Diagnostic[];
}

function remapFeatureForTargetedRc(
  feature: Feature,
  index: number,
  start: number,
  end: number,
): TargetedRcResult {
  const diagnostics: Diagnostic[] = [];
  const path = `$.features[${String(index)}]`;
  const intersecting = feature.location.segments.filter(
    (segment) => segment.start < end && segment.end > start,
  );
  if (intersecting.length === 0) {
    return { feature, diagnostics };
  }

  let clipped = intersecting.length !== feature.location.segments.length;
  const contributions: FeatureSegment[] = [];
  intersecting.forEach((segment) => {
    const clippedStart = Math.max(segment.start, start);
    const clippedEnd = Math.min(segment.end, end);
    if (clippedStart !== segment.start || clippedEnd !== segment.end) {
      clipped = true;
    }
    if (clippedEnd > clippedStart) {
      contributions.push({ start: clippedStart, end: clippedEnd });
    }
  });

  const transformed = contributions
    .map((segment) => ({
      start: start + end - segment.end,
      end: start + end - segment.start,
    }))
    .reverse();

  if (transformed.length === 0) {
    warn(
      diagnostics,
      "editing.feature-dropped",
      path,
      `Feature ${JSON.stringify(feature.id)} has no reverse-complemented residues and was removed`,
    );
    return { feature: null, diagnostics };
  }

  if (feature.location.kind === "circular-wrap") {
    clipped = true;
    warn(
      diagnostics,
      "editing.location-degraded",
      path,
      `Feature ${JSON.stringify(feature.id)} can no longer be represented as a circular-wrap location after a targeted reverse complement`,
    );
  }
  if (clipped) {
    warn(
      diagnostics,
      "editing.feature-clipped",
      path,
      `Feature ${JSON.stringify(feature.id)} was clipped to the reverse-complemented target; its untransformed remainder was removed`,
    );
  }

  const location =
    transformed.length === 1
      ? locationFromSegments(transformed, "single")
      : locationFromSegments(transformed, "joined");
  return {
    feature: { ...feature, location, strand: flipStrand(feature.strand) },
    diagnostics,
  };
}

function remapTranslationForTargetedRc(
  translation: Translation,
  index: number,
  start: number,
  end: number,
): { readonly translation: Translation | null; readonly diagnostics: readonly Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const path = `$.translations[${String(index)}]`;
  const source = translation.source;
  if (source.kind !== "range") {
    return { translation, diagnostics };
  }
  if (source.start >= start && source.end <= end) {
    return {
      translation: {
        ...translation,
        source: rangeSpan(start + end - source.end, start + end - source.start),
        frame: flipFrame(translation.frame),
        sourceStrand: flipStrand(translation.sourceStrand),
      },
      diagnostics,
    };
  }
  if (source.end <= start || source.start >= end) {
    return { translation, diagnostics };
  }
  warn(
    diagnostics,
    "editing.translation-dropped",
    path,
    `Translation ${JSON.stringify(translation.id)} only partially overlaps the reverse-complemented target and cannot be recomputed`,
  );
  return { translation: null, diagnostics };
}

function remapMarkerForTargetedRc(
  marker: EditMarker,
  index: number,
  start: number,
  end: number,
): { readonly marker: EditMarker | null; readonly diagnostics: readonly Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const path = `$.editMarkers[${String(index)}]`;

  if (marker.span.kind === "caret") {
    const point = marker.span.start;
    if (point > start && point < end) {
      return {
        marker: { kind: "deletion", span: caretSpan(start + end - point) },
        diagnostics,
      };
    }
    return { marker, diagnostics };
  }

  if (marker.span.start >= start && marker.span.end <= end) {
    return {
      marker: {
        kind: marker.kind,
        span: rangeSpan(start + end - marker.span.end, start + end - marker.span.start),
      },
      diagnostics,
    };
  }
  if (marker.span.end <= start || marker.span.start >= end) {
    return { marker, diagnostics };
  }

  const clippedStart = Math.max(marker.span.start, start);
  const clippedEnd = Math.min(marker.span.end, end);
  if (clippedEnd <= clippedStart) {
    return { marker: null, diagnostics };
  }
  warn(
    diagnostics,
    "editing.marker-clipped",
    path,
    "A tracked-change marker was clipped to the reverse-complemented target",
  );
  return {
    marker: {
      kind: marker.kind,
      span: rangeSpan(start + end - clippedEnd, start + end - clippedStart),
    },
    diagnostics,
  };
}

function reverseComplementTargeted(
  document: MoleculeDocument,
  start: number,
  end: number,
): SequenceEditOutcome {
  const diagnostics: Diagnostic[] = [];
  const length = document.residues.length;
  if (start < 0 || end > length || start >= end) {
    fail(
      diagnostics,
      "editing.invalid-span",
      "$.residues",
      `Reverse-complement target [${String(start)}, ${String(end)}) is invalid for ${String(length)} residues`,
    );
    return unchanged(document, diagnostics);
  }

  const residues =
    document.residues.slice(0, start) +
    reverseComplementResidues(document.residues.slice(start, end), document.molecule) +
    document.residues.slice(end);

  const features: Feature[] = [];
  document.features.forEach((feature, index) => {
    const remapped = remapFeatureForTargetedRc(feature, index, start, end);
    diagnostics.push(...remapped.diagnostics);
    if (remapped.feature !== null) {
      features.push(remapped.feature);
    }
  });

  const translations: Translation[] = [];
  document.translations.forEach((translation, index) => {
    const remapped = remapTranslationForTargetedRc(translation, index, start, end);
    diagnostics.push(...remapped.diagnostics);
    if (remapped.translation !== null) {
      translations.push(remapped.translation);
    }
  });

  const editMarkers: EditMarker[] = [];
  document.editMarkers.forEach((marker, index) => {
    const remapped = remapMarkerForTargetedRc(marker, index, start, end);
    diagnostics.push(...remapped.diagnostics);
    if (remapped.marker !== null) {
      editMarkers.push(remapped.marker);
    }
  });

  return { residues, features, translations, editMarkers, diagnostics };
}

/** Whole-document or targeted reverse complement (IUPAC DNA/RNA only). */
export function editReverseComplement(
  document: MoleculeDocument,
  target: { readonly kind: "whole" } | { readonly kind: "range"; readonly span: Span },
): SequenceEditOutcome {
  if (document.molecule === "protein") {
    return unchanged(document, [
      diagnostic(
        "editing.reverse-complement-protein",
        "$.operation",
        "Protein documents cannot be reverse-complemented",
      ),
    ]);
  }
  if (target.kind === "whole") {
    return reverseComplementWhole(document);
  }
  if (target.span.kind !== "range") {
    return unchanged(document, [
      diagnostic(
        "editing.reverse-complement-requires-range",
        "$.operation.target.span",
        "A targeted reverse complement requires a non-empty range",
      ),
    ]);
  }
  if (target.span.start === 0 && target.span.end === document.residues.length) {
    return reverseComplementWhole(document);
  }
  return reverseComplementTargeted(document, target.span.start, target.span.end);
}
