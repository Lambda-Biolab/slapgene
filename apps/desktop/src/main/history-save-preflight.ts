/**
 * Main-process native History and native compatibility save preflight.
 *
 * Native SnapGene History writing stays disabled. This module turns the
 * existing Formats results into one early, structured refusal before a save
 * candidate is encoded or an authorized write is attempted:
 *
 * - `.sdna` and non-`.dna` formats keep their existing behaviour; a
 *   readable native History graph is never treated as evidence that `.dna`
 *   writing is supported.
 * - Source History schema v2 is refused with the repository's existing
 *   `repository.history-v2-unsupported` diagnostic.
 * - A flat `.dna` whose metadata retains History packets is checked with the
 *   existing SnapGene writer result, preserving its exact diagnostics and
 *   `codec.dna.history-write-unsupported` refusal.
 * - A flat `.dna` whose generated minimal primer binding site is too short
 *   for SnapGene to retain is refused with the writer's exact
 *   `codec.dna.primer-binding-too-short` diagnostic, including metadata-free
 *   drafts and existing documents.
 * - A persisted native preservation context is checked with the existing
 *   Formats capability model; unsupported native History and stale, lost or
 *   malformed preservation context surface their structured `native.*`
 *   reasons without replacing the historic legacy codes above.
 * - An existing destination whose bytes retain History is refused with the
 *   repository's `repository.history-target-unsupported` diagnostic before a
 *   candidate is validated or written.
 *
 * The caller supplies only bounded existing-target bytes. This module reads no
 * filesystem and never writes; the shared guarded-write boundary still owns
 * atomic replacement, no-replace and external-change protection.
 */
import type { Diagnostic, HistoryGraph, MoleculeDocument } from "@slapgene/core";
import {
  assessNativePreservation,
  diagnostic,
  NATIVE_PRESERVATION_METADATA_FIELD,
  NATIVE_REASON_CODES,
  readPersistedNativePreservationContext,
  snapgeneBytesContainHistoryPackets,
  writeSnapGeneDna,
} from "@slapgene/formats";

import { DOCUMENT_FORMAT_IDS, type DocumentFormatId } from "../shared/ipc";

type NativeHistorySaveRefusalCause =
  | "source-history"
  | "source-history-v2"
  | "existing-target-history"
  | "source-primer-compatibility"
  | "source-native-history"
  | "source-preservation-context";

type NativeHistorySaveFailureReason = "unsupported" | "invalid";

export interface NativeHistorySavePreflightRefusal {
  readonly ok: false;
  readonly cause: NativeHistorySaveRefusalCause;
  readonly reason: NativeHistorySaveFailureReason;
  readonly diagnostics: readonly Diagnostic[];
}

interface NativeHistorySourcePreflightInput {
  readonly formatId: DocumentFormatId;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
}

interface NativeHistoryTargetPreflightInput {
  readonly formatId: DocumentFormatId;
  /** Already bounded by the caller; null when no existing target is inspected. */
  readonly existingBytes: Uint8Array | null;
}

const NATIVE_HISTORY_SAVE_DIAGNOSTIC_CODES = Object.freeze({
  source: "codec.dna.history-write-unsupported",
  sourceV2: "repository.history-v2-unsupported",
  target: "repository.history-target-unsupported",
  primerCompatibility: "codec.dna.primer-binding-too-short",
} as const);

const HISTORY_TREE_PACKET = 0x07;
const HISTORY_NODE_PACKET = 0x0b;

function refused(
  cause: NativeHistorySaveRefusalCause,
  reason: NativeHistorySaveFailureReason,
  diagnostics: readonly Diagnostic[],
): NativeHistorySavePreflightRefusal {
  return { ok: false, cause, reason, diagnostics };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Relevance check only: the real refusal decision comes from the existing
 * SnapGene writer result below. Retained raw tree/node metadata means the
 * writer must inspect the History packets before this candidate can be allowed.
 */
function hasRetainedHistoryMetadata(document: MoleculeDocument): boolean {
  const snapgene = document.metadata["snapgene"];
  if (!isRecord(snapgene)) return false;
  const blockOrder = snapgene["blockOrder"];
  if (!Array.isArray(blockOrder)) return false;
  return blockOrder.some((entry) => {
    if (!isRecord(entry)) return false;
    const type = entry["type"];
    return type === HISTORY_TREE_PACKET || type === HISTORY_NODE_PACKET;
  });
}

function isNativeHistoryWriterDiagnostic(entry: Diagnostic): boolean {
  return (
    entry.code === NATIVE_HISTORY_SAVE_DIAGNOSTIC_CODES.source ||
    entry.code.startsWith("codec.history.")
  );
}

function isPrimerCompatibilityWriterDiagnostic(entry: Diagnostic): boolean {
  return entry.code === NATIVE_HISTORY_SAVE_DIAGNOSTIC_CODES.primerCompatibility;
}

function nativeHistoryStatusReasonCode(status: string): string {
  if (status === "legacy-opaque") return NATIVE_REASON_CODES.legacyHistory;
  if (status === "unsupported") return NATIVE_REASON_CODES.unsupportedHistory;
  return NATIVE_REASON_CODES.malformedHistory;
}

function preservationFreshnessMessage(code: string): string {
  if (code === NATIVE_REASON_CODES.sourceMissing) {
    return "The persisted native preservation context cannot be verified because the original source bytes are unavailable to save preflight";
  }
  if (code === NATIVE_REASON_CODES.sourceStale) {
    return "The source bytes no longer match the persisted native preservation context";
  }
  if (code === NATIVE_REASON_CODES.importedMismatch) {
    return "The current document or History no longer matches the imported state recorded by the persisted native preservation context";
  }
  if (code === NATIVE_REASON_CODES.retainedMetadataMismatch) {
    return "The retained native metadata no longer matches the persisted native preservation context";
  }
  return `The persisted native preservation context is not fresh (${code})`;
}

function nativeHistoryStatusDiagnostic(context: {
  readonly nativeHistory: { readonly status: string };
}): Diagnostic | null {
  const status = context.nativeHistory.status;
  if (status === "valid" || status === "absent") return null;
  return diagnostic(
    nativeHistoryStatusReasonCode(status),
    "$.metadata.historyNativePreservation.nativeHistory.status",
    `The persisted native preservation context records ${status} native History that SlapGene cannot write safely into a .dna file`,
  );
}

function preservationFreshnessDiagnostics(
  assessment: ReturnType<typeof assessNativePreservation>,
): readonly Diagnostic[] {
  if (assessment.contextFreshness.fresh) return [];
  return assessment.contextFreshness.reasonCodes.map((code) =>
    diagnostic(code, "$.metadata.historyNativePreservation", preservationFreshnessMessage(code)),
  );
}

function isUnsupportedNativeHistoryDiagnostic(entry: Diagnostic): boolean {
  return (
    entry.code === NATIVE_REASON_CODES.legacyHistory ||
    entry.code === NATIVE_REASON_CODES.unsupportedHistory ||
    entry.code === NATIVE_REASON_CODES.malformedHistory
  );
}

/**
 * Surface structured native History and preservation-context refusals from the
 * existing Formats capability model. Only documents that carry a persisted
 * preservation context are assessed, and the historic History codes above keep
 * precedence. No production writer dispatch is activated.
 */
function preflightNativePreservationSource(
  document: MoleculeDocument,
  history: HistoryGraph | null,
): NativeHistorySavePreflightRefusal | null {
  if (!(NATIVE_PRESERVATION_METADATA_FIELD in document.metadata)) return null;
  const persisted = readPersistedNativePreservationContext(document);
  if (!persisted.ok) {
    return refused("source-preservation-context", "invalid", persisted.diagnostics);
  }
  if (persisted.value === null) return null;
  const context = persisted.value;
  const assessment = assessNativePreservation(context, {
    imported: { document, history },
    current: { document, history },
  });
  const statusDiagnostic = nativeHistoryStatusDiagnostic(context);
  const diagnostics = [
    ...(statusDiagnostic === null ? [] : [statusDiagnostic]),
    ...preservationFreshnessDiagnostics(assessment),
  ];
  if (diagnostics.length === 0) return null;
  const nativeHistoryUnsupported = diagnostics.some(isUnsupportedNativeHistoryDiagnostic);
  return refused(
    nativeHistoryUnsupported ? "source-native-history" : "source-preservation-context",
    nativeHistoryUnsupported ? "unsupported" : "invalid",
    diagnostics,
  );
}

/** Refuse a native `.dna` save candidate whose History or primer binding cannot be written. */
export function preflightNativeHistorySource(
  input: NativeHistorySourcePreflightInput,
): NativeHistorySavePreflightRefusal | null {
  if (input.formatId !== DOCUMENT_FORMAT_IDS.snapgeneDna) return null;
  if (input.history !== null) {
    return refused("source-history-v2", "unsupported", [
      diagnostic(
        NATIVE_HISTORY_SAVE_DIAGNOSTIC_CODES.sourceV2,
        "$.history",
        "SnapGene .dna saving does not yet support History schema v2",
      ),
    ]);
  }
  const writerCheckNeeded =
    hasRetainedHistoryMetadata(input.document) || input.document.primers.length > 0;
  if (writerCheckNeeded) {
    const encoded = writeSnapGeneDna(input.document, { history: input.history });
    if (!encoded.ok) {
      const errors = encoded.diagnostics.filter((entry) => entry.severity === "error");
      const nativeHistory = errors.filter(isNativeHistoryWriterDiagnostic);
      if (nativeHistory.length > 0) {
        return refused(
          "source-history",
          nativeHistory.some((entry) => entry.code === NATIVE_HISTORY_SAVE_DIAGNOSTIC_CODES.source)
            ? "unsupported"
            : "invalid",
          errors,
        );
      }
      if (errors.some(isPrimerCompatibilityWriterDiagnostic)) {
        return refused("source-primer-compatibility", "unsupported", errors);
      }
    }
  }
  return preflightNativePreservationSource(input.document, input.history);
}

/** Refuse replacing an existing `.dna` destination whose bytes retain History. */
export function preflightNativeHistoryTarget(
  input: NativeHistoryTargetPreflightInput,
): NativeHistorySavePreflightRefusal | null {
  if (input.formatId !== DOCUMENT_FORMAT_IDS.snapgeneDna) return null;
  if (input.existingBytes === null) return null;
  if (!snapgeneBytesContainHistoryPackets(input.existingBytes)) return null;
  return refused("existing-target-history", "unsupported", [
    diagnostic(
      NATIVE_HISTORY_SAVE_DIAGNOSTIC_CODES.target,
      "$",
      "The existing target .dna file retains opaque History that SlapGene cannot write back; overwriting it is refused",
    ),
  ]);
}
