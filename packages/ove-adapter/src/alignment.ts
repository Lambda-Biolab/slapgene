/**
 * Reference + Sanger trace -> OVE alignment-run projection.
 *
 * This module computes no alignment. It receives the renderer's already
 * computed `TraceAlignment` (the existing `pairwise-alignment` operation in
 * `trace-model.ts`) and reshapes it into the payload OVE's own `AlignmentView`
 * reads through `UPSERT_ALIGNMENT_RUN`. There is deliberately no aligner import
 * here: the adapter is a projection layer, and a test scans this file to prove
 * it (`test/alignment.test.ts`).
 *
 * The two tracks follow OVE's own layout: track 0 is the template (the whole
 * reference with the aligned segment substituted by the gapped reference row)
 * and track 1 is the read. `checkForIssues` in OVE's alignment reducer requires
 * that every gapped row has the template's length and that each track's
 * ungapped `sequenceData.sequence` matches its own gapped row without dashes.
 * `alignmentRunFromTrace` enforces both before it returns, so a malformed run
 * becomes a named refusal instead of OVE's console error.
 */
import type { MoleculeDocument } from "@slapgene/core";

import { AdapterDocumentError, projectDocument, type OveSequenceData } from "./projection.js";

/** The fork's label for a reference-guided Sanger alignment. */
export const SANGER_ALIGNMENT_TYPE = "SANGER SEQUENCING";

/**
 * The alignment facts the projection consumes.
 *
 * `TraceAlignment` in the desktop renderer is structurally assignable to this
 * interface, so the adapter never imports the renderer (and the renderer never
 * re-exports the adapter). Only the fields used for layout are named.
 */
export interface TraceAlignmentFacts {
  /** The reference side of the alignment, gapped. */
  readonly target: string;
  /** The read side of the alignment, gapped. */
  readonly query: string;
  /** 0-based half-open reference coordinates of the aligned segment. */
  readonly referenceStart: number;
  readonly referenceEnd: number;
  /** The read is already oriented; the projection never reverse-complements. */
  readonly orientation: "forward" | "reverse-complement";
  readonly trimmedStart: number;
  readonly trimmedEnd: number;
  /** Display name of the read (the trace file name in the desktop shell). */
  readonly traceName: string;
}

export interface OveAlignmentTrack {
  readonly sequenceData: OveSequenceData;
  readonly alignmentData: {
    readonly sequence: string;
    readonly name: string;
  };
  /** OVE draws the REV badge for a reverse-complemented read. */
  readonly isReversed?: boolean;
  /** OVE draws the TRIMMED badge when low-confidence ends were removed. */
  readonly wasTrimmed?: boolean;
}

export interface OveAlignmentRun {
  readonly id: string;
  readonly name: string;
  readonly alignmentType: string;
  readonly alignmentTracks: readonly OveAlignmentTrack[];
  /**
   * Reads that did not map. This projection refuses a failed alignment with a
   * code instead, so the field stays absent; it is part of the run shape
   * because OVE's view reads it when a host supplies one.
   */
  readonly unmappedSeqs?: readonly { readonly sequenceData: OveSequenceData }[];
}

export type AlignmentRefusalCode =
  | "adapter.alignment-invalid-run-id"
  | "adapter.alignment-unsupported-molecule"
  | "adapter.alignment-empty-reference"
  | "adapter.alignment-empty-read"
  | "adapter.alignment-column-mismatch"
  | "adapter.alignment-region-out-of-bounds"
  | "adapter.alignment-reference-mismatch"
  | "adapter.alignment-gapped-length-mismatch"
  | "adapter.alignment-ungapped-length-mismatch"
  | "adapter.alignment-projection-failed";

export interface AlignmentRefusal {
  readonly ok: false;
  readonly code: AlignmentRefusalCode;
  readonly message: string;
}

export interface AlignmentRunSuccess {
  readonly ok: true;
  readonly run: OveAlignmentRun;
}

export type AlignmentRunResult = AlignmentRunSuccess | AlignmentRefusal;

export interface AlignmentRunInput {
  /** Stable id shared by the OVE panel and the alignment-run record. */
  readonly runId: string;
  readonly reference: MoleculeDocument;
  readonly trace: TraceAlignmentFacts;
  /** Surface id used only for projection diagnostics. */
  readonly surfaceId: string;
}

function refuse(code: AlignmentRefusalCode, message: string): AlignmentRefusal {
  return { ok: false, code, message };
}

function isInteger(value: number): boolean {
  return Number.isSafeInteger(value);
}

function runHeaderRefusal(input: AlignmentRunInput): AlignmentRefusal | null {
  const { reference, trace, runId } = input;
  if (runId.trim().length === 0) {
    return refuse("adapter.alignment-invalid-run-id", "An alignment run needs a non-empty id");
  }
  if (reference.molecule !== "dna") {
    return refuse(
      "adapter.alignment-unsupported-molecule",
      `Reference alignment needs a DNA document; ${reference.name} is ${reference.molecule.toUpperCase()}`,
    );
  }
  // Reason: the renderer's trace model already enforces these two guards before
  // it aligns. Repeating them here keeps the projection total for any caller.
  if (reference.residues.length === 0) {
    return refuse(
      "adapter.alignment-empty-reference",
      `${reference.name} has no residues to align against`,
    );
  }
  if (trace.target.length !== trace.query.length) {
    return refuse(
      "adapter.alignment-column-mismatch",
      `The alignment's two sides have different column counts (${String(trace.target.length)} and ${String(trace.query.length)}); OVE lays every row over the same columns`,
    );
  }
  if (trace.query.replace(/-/gu, "").length === 0) {
    return refuse("adapter.alignment-empty-read", "The aligned read has no residues");
  }
  return null;
}

function traceBoundsRefusal(input: AlignmentRunInput): AlignmentRefusal | null {
  const { reference, trace } = input;
  const { referenceStart, referenceEnd } = trace;
  if (
    !isInteger(referenceStart) ||
    !isInteger(referenceEnd) ||
    referenceStart < 0 ||
    referenceEnd < referenceStart ||
    referenceEnd > reference.residues.length
  ) {
    return refuse(
      "adapter.alignment-region-out-of-bounds",
      `The aligned region ${String(referenceStart)}-${String(referenceEnd)} falls outside ${reference.name}'s ${String(reference.residues.length)} residues`,
    );
  }
  return null;
}

function referenceMismatchRefusal(
  reference: MoleculeDocument,
  referenceStart: number,
  referenceEnd: number,
  region: string,
  alignedReference: string,
): AlignmentRefusal | null {
  if (region.toUpperCase() === alignedReference.toUpperCase()) {
    return null;
  }
  return refuse(
    "adapter.alignment-reference-mismatch",
    `The aligned reference segment at ${String(referenceStart)}-${String(referenceEnd)} does not match ${reference.name}'s residues; the alignment was produced against a different sequence`,
  );
}

function rowLengthRefusal(
  residueLength: number,
  readSequenceLength: number,
  referenceRow: string,
  readRow: string,
  gappedLength: number,
): AlignmentRefusal | null {
  if (referenceRow.length !== gappedLength || readRow.length !== gappedLength) {
    return refuse(
      "adapter.alignment-gapped-length-mismatch",
      `OVE needs every gapped row to share one length; the rows are ${String(referenceRow.length)} and ${String(readRow.length)} against ${String(gappedLength)} columns`,
    );
  }
  if (referenceRow.replace(/-/gu, "").length !== residueLength) {
    return refuse(
      "adapter.alignment-ungapped-length-mismatch",
      `The reference row's ungapped length ${String(referenceRow.replace(/-/gu, "").length)} does not match its ${String(residueLength)} residues`,
    );
  }
  if (readRow.replace(/-/gu, "").length !== readSequenceLength) {
    return refuse(
      "adapter.alignment-ungapped-length-mismatch",
      `The read row's ungapped length does not match the ${String(readSequenceLength)}-residue read`,
    );
  }
  return null;
}

type ReferenceProjection =
  | { readonly ok: true; readonly sequenceData: OveSequenceData }
  | { readonly ok: false; readonly refusal: AlignmentRefusal };

// Reason: the reference is projected through the same validated path every
// mount uses, so its identity, annotations and colours are the document's.
function projectReference(reference: MoleculeDocument, surfaceId: string): ReferenceProjection {
  try {
    return {
      ok: true,
      sequenceData: projectDocument(reference, { surfaceId }).sequenceData,
    };
  } catch (error) {
    if (error instanceof AdapterDocumentError) {
      return {
        ok: false,
        refusal: refuse(
          "adapter.alignment-projection-failed",
          `The reference projection failed: ${error.message}`,
        ),
      };
    }
    throw error;
  }
}

function buildRun(
  input: AlignmentRunInput,
  referenceSequenceData: OveSequenceData,
  readSequence: string,
  referenceRow: string,
  readRow: string,
): OveAlignmentRun {
  const { reference, trace, runId } = input;
  const isReversed = trace.orientation === "reverse-complement";
  const wasTrimmed = trace.trimmedStart > 0 || trace.trimmedEnd > 0;
  const readSequenceData: OveSequenceData = {
    // Reason: the read is not a document. Its ids are scoped to the run so two
    // reads of one reference never share a track identity in OVE.
    id: `${runId}:read`,
    name: trace.traceName,
    sequence: readSequence,
    size: readSequence.length,
    circular: false,
    isProtein: false,
    isRna: false,
    isOligo: false,
    isSingleStrandedDNA: false,
    features: [],
    primers: [],
    translations: [],
    parts: [],
  };

  return {
    id: runId,
    name: `${reference.name} vs ${trace.traceName}`,
    alignmentType: SANGER_ALIGNMENT_TYPE,
    alignmentTracks: [
      {
        sequenceData: referenceSequenceData,
        alignmentData: { sequence: referenceRow, name: reference.name },
      },
      {
        sequenceData: readSequenceData,
        alignmentData: { sequence: readRow, name: trace.traceName },
        ...(isReversed ? { isReversed: true } : {}),
        ...(wasTrimmed ? { wasTrimmed: true } : {}),
      },
    ],
  };
}

/**
 * Project one trace alignment onto the reference document as an OVE run.
 *
 * Pure: the same inputs always produce the same run, and nothing is read from
 * or written to the document. A run that cannot satisfy OVE's invariants is
 * refused by name so the shell can show the reason instead of mounting a
 * broken view.
 */
export function alignmentRunFromTrace(input: AlignmentRunInput): AlignmentRunResult {
  const { reference, trace, surfaceId } = input;
  const header = runHeaderRefusal(input);
  if (header !== null) {
    return header;
  }
  const bounds = traceBoundsRefusal(input);
  if (bounds !== null) {
    return bounds;
  }
  const residues = reference.residues;
  const readSequence = trace.query.replace(/-/gu, "");
  const alignedReference = trace.target.replace(/-/gu, "");
  const region = residues.slice(trace.referenceStart, trace.referenceEnd);
  const mismatch = referenceMismatchRefusal(
    reference,
    trace.referenceStart,
    trace.referenceEnd,
    region,
    alignedReference,
  );
  if (mismatch !== null) {
    return mismatch;
  }

  const leadingDashes = trace.referenceStart;
  const trailingDashes = residues.length - trace.referenceEnd;
  const gappedLength = leadingDashes + trace.target.length + trailingDashes;
  const referenceRow = `${residues.slice(0, trace.referenceStart)}${trace.target}${residues.slice(trace.referenceEnd)}`;
  const readRow = `${"-".repeat(leadingDashes)}${trace.query}${"-".repeat(gappedLength - leadingDashes - trace.query.length)}`;
  const rows = rowLengthRefusal(
    residues.length,
    readSequence.length,
    referenceRow,
    readRow,
    gappedLength,
  );
  if (rows !== null) {
    return rows;
  }

  const projected = projectReference(reference, surfaceId);
  if (!projected.ok) {
    return projected.refusal;
  }

  return {
    ok: true,
    run: buildRun(input, projected.sequenceData, readSequence, referenceRow, readRow),
  };
}
