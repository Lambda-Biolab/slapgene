/**
 * Export the selected region of a DNA, RNA or protein document.
 *
 * The source document stays untouched. This module builds a new canonical
 * `MoleculeDocument` whose residues are the selected slice (0-based half-open,
 * as core stores every span) and whose annotations are re-based to the
 * fragment. The existing save/export channel receives that document, so this
 * module never writes a file or a second codec.
 *
 * Boundary rules are stated once here and repeated in the export dialog:
 * - A feature wholly inside the range is kept and shifted.
 * - A single-segment feature that crosses a boundary is clipped to the range.
 * - A joined or circular-wrap feature that crosses a boundary is dropped and
 *   counted. A circular-wrap location inside the whole molecule becomes joined
 *   because the exported fragment is linear.
 * - A primer has no stored coordinates; the established selection rule keeps it
 *   when its binding sequence occurs in the extracted residues on either strand.
 * - A translation whose source crosses the boundary is dropped rather than
 *   clipped, because its stored residues are the source product.
 * - Provenance and metadata are copied; History, edit markers and methylation
 *   describe the source lifecycle and start empty.
 *
 * The display name uses 1-based inclusive offsets (`name - 12-34`) while every
 * stored coordinate remains 0-based half-open, which is what the writers parse.
 */
import {
  isRangeSpan,
  moleculeDocumentFromDraft,
  parseMoleculeDocument,
  type Diagnostic,
  type Feature,
  type MoleculeDocument,
  type MoleculeType,
  type Span,
  type Translation,
} from "@slapgene/core";

import { DOCUMENT_FORMAT_IDS, isDocumentFormatId, type DocumentFormatId } from "../../shared/ipc";
import { EXPORT_FORMATS, FORMAT_LABELS } from "../../shared/format-catalogue";
import { createPayloadFromSelection, type SelectionCreateResult } from "./selection-create";

/** Formats the guide shows in the selection save sheet but the codecs lack. */
export const DDBJ_FORMAT_ID = "ddbj" as const;
export const PLAIN_TEXT_FORMAT_ID = "plain-text" as const;

export type SelectionExportFormatId =
  | DocumentFormatId
  | typeof DDBJ_FORMAT_ID
  | typeof PLAIN_TEXT_FORMAT_ID;

const MAX_DOCUMENT_NAME_LENGTH = 1024;

/**
 * The selection save sheet is narrower than the whole-document catalogue: the
 * guide offers DDBJ, EMBL, FASTA, GenBank and Plain Text for DNA and
 * FASTA/GenPept/Swiss-Prot/Plain Text for protein. The intersection with
 * `EXPORT_FORMATS` leaves EMBL, FASTA and GenBank for DNA, EMBL and FASTA for
 * RNA, and FASTA for protein. DDBJ and Plain Text have no writer and are named
 * as refused formats instead of being invented here.
 */
const SELECTION_FORMATS: Readonly<Record<MoleculeType, readonly DocumentFormatId[]>> =
  Object.freeze({
    dna: Object.freeze([
      DOCUMENT_FORMAT_IDS.embl,
      DOCUMENT_FORMAT_IDS.fasta,
      DOCUMENT_FORMAT_IDS.genbank,
    ]),
    rna: Object.freeze([DOCUMENT_FORMAT_IDS.embl, DOCUMENT_FORMAT_IDS.fasta]),
    protein: Object.freeze([DOCUMENT_FORMAT_IDS.fasta]),
  });

const UNAVAILABLE_FORMAT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  [DDBJ_FORMAT_ID]: "DDBJ",
  [PLAIN_TEXT_FORMAT_ID]: "Plain Text",
});

export type SelectionExportRefusalCode =
  | "export-selection.no-document"
  | "export-selection.empty"
  | "export-selection.multiple-ranges"
  | "export-selection.format-unavailable"
  | "export-selection.format-incompatible"
  | "export-selection.invalid-document";

export interface SelectionExportRefusal {
  readonly ok: false;
  readonly code: SelectionExportRefusalCode;
  readonly message: string;
  readonly diagnostics: readonly Diagnostic[];
}

export interface SelectionExportSummary {
  /** The selected half-open range in source coordinates. */
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly topology: "linear";
  readonly keptFeatures: number;
  readonly clippedFeatures: number;
  readonly droppedFeatures: number;
  readonly keptPrimers: number;
  readonly droppedPrimers: number;
  readonly keptTranslations: number;
  readonly droppedTranslations: number;
}

export interface SelectionExportSuccess {
  readonly ok: true;
  readonly document: MoleculeDocument;
  readonly summary: SelectionExportSummary;
}

export type SelectionExportResult = SelectionExportSuccess | SelectionExportRefusal;

export type SelectionExportRange =
  | { readonly ok: true; readonly start: number; readonly end: number }
  | SelectionExportRefusal;

function refusal(
  code: SelectionExportRefusalCode,
  message: string,
  diagnostics: readonly Diagnostic[] = [],
): SelectionExportRefusal {
  return { ok: false, code, message, diagnostics };
}

/**
 * Validate the one-range rule and clamp the end to the molecule. The export
 * refuses a multi-range selection instead of exporting the first range and
 * silently losing the others.
 */
export function resolveSelectionExportRange(
  document: MoleculeDocument | null,
  spans: readonly Span[],
): SelectionExportRange {
  if (document === null) {
    return refusal(
      "export-selection.no-document",
      "Open a DNA or protein document before exporting a selection",
    );
  }
  const ranges = spans.filter(isRangeSpan);
  if (ranges.length === 0) {
    return refusal(
      "export-selection.empty",
      "The selection is empty; select one contiguous range in the Sequence or Map view first",
    );
  }
  if (ranges.length > 1) {
    return refusal(
      "export-selection.multiple-ranges",
      `The selection has ${String(ranges.length)} ranges; export one contiguous range at a time`,
    );
  }
  const range = ranges[0];
  if (range === undefined) {
    return refusal("export-selection.empty", "The selection is empty");
  }
  const start = range.start;
  const end = Math.min(range.end, document.residues.length);
  if (end <= start) {
    return refusal(
      "export-selection.empty",
      "The selection is empty; select a contiguous range of residues first",
    );
  }
  return { ok: true, start, end };
}

/** The formats the selection save sheet may offer for this document. */
export function selectionExportFormats(
  document: MoleculeDocument | null,
): readonly DocumentFormatId[] {
  if (document === null) return [];
  return SELECTION_FORMATS[document.molecule].filter((formatId) =>
    EXPORT_FORMATS.includes(formatId),
  );
}

/**
 * The sub-document name follows the guide's save-sheet style with 1-based
 * inclusive offsets, then uses the same filename sanitisation as the document
 * service so a typed name cannot escape the save dialog's basename.
 */
export function selectionExportDocumentName(
  document: MoleculeDocument,
  start: number,
  end: number,
): string {
  const candidate = `${document.name} - ${String(start + 1)}-${String(end)}`;
  const sanitized = candidate.replace(/[^A-Za-z0-9._-]+/gu, "_");
  if (sanitized.length <= MAX_DOCUMENT_NAME_LENGTH) return sanitized;
  const suffix = `_-_${String(start + 1)}-${String(end)}`;
  const base = document.name.replace(/[^A-Za-z0-9._-]+/gu, "_") || "selection";
  return `${base.slice(0, Math.max(1, MAX_DOCUMENT_NAME_LENGTH - suffix.length))}${suffix}`;
}

interface RemappedFeature {
  readonly feature: Feature;
  readonly clipped: boolean;
}

function shiftSegments(
  segments: Feature["location"]["segments"],
  start: number,
): Feature["location"]["segments"] {
  return segments.map((segment) => ({
    start: segment.start - start,
    end: segment.end - start,
  }));
}

function insideRange(
  segments: Feature["location"]["segments"],
  start: number,
  end: number,
): boolean {
  return segments.every((segment) => segment.start >= start && segment.end <= end);
}

function remapFeature(feature: Feature, start: number, end: number): RemappedFeature | null {
  if (feature.location.kind === "single") {
    const segment = feature.location.segments[0];
    if (segment === undefined) return null;
    if (segment.end <= start || segment.start >= end) return null;
    const clippedStart = Math.max(segment.start, start);
    const clippedEnd = Math.min(segment.end, end);
    if (clippedEnd <= clippedStart) return null;
    return {
      feature: {
        ...feature,
        location: {
          kind: "single",
          segments: [{ start: clippedStart - start, end: clippedEnd - start }],
        },
      },
      clipped: clippedStart !== segment.start || clippedEnd !== segment.end,
    };
  }

  if (!insideRange(feature.location.segments, start, end)) return null;
  const segments = shiftSegments(feature.location.segments, start);
  // A wrap location only exists on a circular molecule. The exported fragment
  // is linear, so the same two segments are valid only as a joined location.
  const location =
    feature.location.kind === "circular-wrap"
      ? { kind: "joined" as const, segments }
      : { ...feature.location, segments };
  return { feature: { ...feature, location }, clipped: false };
}

function remapTranslation(
  translation: Translation,
  start: number,
  end: number,
): Translation | null {
  const source = translation.source;
  if (
    source.kind !== "range" ||
    source.start < start ||
    source.end > end ||
    source.end <= source.start
  ) {
    return null;
  }
  return {
    ...translation,
    source: {
      kind: "range",
      start: source.start - start,
      end: source.end - start,
    },
  };
}

/** Remap every feature that survives the range, counting the clipped ones. */
function remapFeaturesInRange(
  features: readonly Feature[],
  start: number,
  end: number,
): { readonly features: Feature[]; readonly clipped: number } {
  const kept: Feature[] = [];
  let clipped = 0;
  for (const feature of features) {
    const remapped = remapFeature(feature, start, end);
    if (remapped === null) continue;
    kept.push(remapped.feature);
    if (remapped.clipped) clipped += 1;
  }
  return { features: kept, clipped };
}

/** Remap every translation whose source lies wholly inside the range. */
function remapTranslationsInRange(
  translations: readonly Translation[],
  start: number,
  end: number,
): Translation[] {
  const kept: Translation[] = [];
  for (const translation of translations) {
    const remapped = remapTranslation(translation, start, end);
    if (remapped !== null) kept.push(remapped);
  }
  return kept;
}

/** The export refusal code for each selection-creation failure. */
const PRIMER_SELECTION_REFUSAL_CODES = {
  "multi-range": "export-selection.multiple-ranges",
  "empty-selection": "export-selection.empty",
  "no-document": "export-selection.no-document",
} as const;

function primerSelectionFailure(
  failure: Extract<SelectionCreateResult, { ok: false }>,
): SelectionExportRefusal {
  return refusal(PRIMER_SELECTION_REFUSAL_CODES[failure.code], failure.message);
}

function formatRefusal(
  document: MoleculeDocument,
  formatId: string,
): SelectionExportRefusal | null {
  const unavailable = UNAVAILABLE_FORMAT_LABELS[formatId];
  if (unavailable !== undefined) {
    return refusal(
      "export-selection.format-unavailable",
      `${unavailable} export is not available: @slapgene/formats has no ${unavailable} writer yet, so the format is refused instead of being written in the renderer`,
    );
  }
  if (!isDocumentFormatId(formatId)) {
    return refusal(
      "export-selection.format-unavailable",
      `The requested export format ${JSON.stringify(formatId)} is not in the document catalogue`,
    );
  }
  const offered = selectionExportFormats(document);
  if (!offered.includes(formatId)) {
    return refusal(
      "export-selection.format-incompatible",
      `${FORMAT_LABELS[formatId]} is not offered for a ${document.molecule} selection; choose ${offered
        .map((candidate) => FORMAT_LABELS[candidate])
        .join(" or ")}`,
    );
  }
  return null;
}

/**
 * Build and validate the selected-region document. The caller exports the
 * returned document through the existing channel, unchanged.
 */
export function buildSelectionExportDocument(
  document: MoleculeDocument | null,
  spans: readonly Span[],
  formatId: string,
): SelectionExportResult {
  const range = resolveSelectionExportRange(document, spans);
  if (!range.ok) return range;
  if (document === null) {
    return refusal(
      "export-selection.no-document",
      "Open a DNA or protein document before exporting a selection",
    );
  }
  const formatFailure = formatRefusal(document, formatId);
  if (formatFailure !== null) return formatFailure;

  const { start, end } = range;
  const residues = document.residues.slice(start, end);

  const { features, clipped: clippedFeatures } = remapFeaturesInRange(
    document.features,
    start,
    end,
  );

  // The existing selection helper owns the primer rule: a primer has no stored
  // coordinates, so it is kept only when its binding sequence is in the
  // fragment, and a non-whole fragment drops stale source binding metadata.
  const primerSelection = createPayloadFromSelection(document, spans, document.name);
  if (!primerSelection.ok) return primerSelectionFailure(primerSelection);
  const primers = primerSelection.payload.primers ?? [];

  const translations = remapTranslationsInRange(document.translations, start, end);

  const draft = moleculeDocumentFromDraft({
    documentId: document.documentId,
    name: selectionExportDocumentName(document, start, end),
    molecule: document.molecule,
    topology: "linear",
    residues,
    features,
    primers,
    translations,
    provenance: document.provenance,
    metadata: document.metadata,
  });
  // A fragment never closes on itself, but strandedness is a property of the
  // molecule and is carried over rather than guessed from the topology.
  const candidate: MoleculeDocument = {
    ...draft,
    strandedness: document.strandedness,
  };
  const parsed = parseMoleculeDocument(candidate);
  if (!parsed.ok) {
    return refusal(
      "export-selection.invalid-document",
      `The selected region did not produce a valid ${document.molecule} document: ${parsed.diagnostics
        .map((diagnostic) => diagnostic.code)
        .join(", ")}`,
      parsed.diagnostics,
    );
  }

  return {
    ok: true,
    document: parsed.value,
    summary: {
      start,
      end,
      length: end - start,
      topology: "linear",
      keptFeatures: features.length,
      clippedFeatures,
      droppedFeatures: document.features.length - features.length,
      keptPrimers: primers.length,
      droppedPrimers: document.primers.length - primers.length,
      keptTranslations: translations.length,
      droppedTranslations: document.translations.length - translations.length,
    },
  };
}
