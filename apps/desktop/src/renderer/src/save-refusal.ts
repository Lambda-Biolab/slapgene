/**
 * Structured renderer explanation for native save refusals.
 *
 * Main already returns the authoritative refusal through the existing
 * DocumentRefusal contract. This module keeps the stable diagnostic code and
 * path while turning them into a user-facing cause, explanation and
 * preservation statement for the accessible notice. It covers native History
 * refusals, primer binding-site compatibility refusals and the stable
 * `native.*` preservation capability reason codes. Read support never changes
 * this outcome: every mapping here describes a refused save, not an available
 * writer.
 */
import type { Diagnostic } from "@slapgene/core";
import type { DocumentRefusal } from "../../shared/ipc";

type NativeHistorySaveRefusalCause =
  | "source-history"
  | "source-history-v2"
  | "existing-target-history"
  | "source-primer-compatibility"
  | "source-native-history"
  | "source-preservation-context";

interface SaveRefusalDiagnosticDetail {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export interface SaveRefusalExplanation {
  readonly documentId: string;
  readonly cause: NativeHistorySaveRefusalCause;
  readonly title: string;
  readonly summary: string;
  readonly detail: string;
  readonly preservation: string;
  readonly diagnosticCode: string;
  readonly diagnosticPath: string;
  readonly diagnostics: readonly SaveRefusalDiagnosticDetail[];
}

const SOURCE_HISTORY_CODE = "codec.dna.history-write-unsupported";
const SOURCE_HISTORY_V2_CODE = "repository.history-v2-unsupported";
const TARGET_HISTORY_CODE = "repository.history-target-unsupported";
const PRIMER_BINDING_TOO_SHORT_CODE = "codec.dna.primer-binding-too-short";
const NATIVE_HISTORY_PREFIX = "native.history.";
const NATIVE_PRESERVATION_PREFIX = "native-preservation.";

interface RefusalCopy {
  readonly title: string;
  readonly summary: string;
  readonly preservation: string;
}

const REFUSAL_COPY: Readonly<Record<NativeHistorySaveRefusalCause, RefusalCopy>> = Object.freeze({
  "source-history": {
    title: "Save refused to protect History",
    summary:
      "SlapGene cannot write this .dna file's History safely, so it did not write any bytes.",
    preservation:
      "Your unsaved edits, undo/redo history, and recovery journal were kept. The source file and the chosen destination are unchanged. Save As an .sdna project to keep the supported History.",
  },
  "source-history-v2": {
    title: "Save refused because native .dna History writing is disabled",
    summary:
      "SlapGene can display this History graph but cannot yet write it into a .dna file, so it did not write any bytes.",
    preservation:
      "Your unsaved edits, undo/redo history, and recovery journal were kept. The source file and the chosen destination are unchanged. Save As an .sdna project to keep this History graph.",
  },
  "existing-target-history": {
    title: "Save refused to protect the destination's History",
    summary:
      "The chosen .dna file already contains History that SlapGene cannot preserve when overwriting it, so it did not write any bytes.",
    preservation:
      "Your unsaved edits, undo/redo history, and recovery journal were kept. The chosen destination was not changed. Choose a different file name or save as an .sdna project.",
  },
  "source-primer-compatibility": {
    title: "Save refused to protect primer binding-site compatibility",
    summary:
      "A primer binding site is shorter than SnapGene retains safely on load, so SlapGene did not write any bytes to avoid reference erasure.",
    preservation:
      "Your unsaved edits, undo/redo history, and recovery journal were kept. The original file and the chosen destination are unchanged. Save As an .sdna project to keep the primer and binding site.",
  },
  "source-native-history": {
    title: "Save refused because this native History cannot be written",
    summary:
      "SlapGene can read this legacy or unsupported .dna History but cannot write it back safely, so it did not write any bytes.",
    preservation:
      "Your unsaved edits, undo/redo history, and recovery journal were kept. The original file and the chosen destination are unchanged. Save As an .sdna project to keep the available History.",
  },
  "source-preservation-context": {
    title: "Save refused because native preservation could not be verified",
    summary:
      "The persisted .dna preservation context is stale, missing, or unsupported, so SlapGene did not write any bytes.",
    preservation:
      "Your unsaved edits, undo/redo history, and recovery journal were kept. The original file and the chosen destination are unchanged. Save As an .sdna project to keep your work and the stored preservation data.",
  },
});

function causeForDiagnosticCode(code: string): NativeHistorySaveRefusalCause | null {
  if (code === SOURCE_HISTORY_CODE || code.startsWith("codec.history.")) {
    return "source-history";
  }
  if (code === SOURCE_HISTORY_V2_CODE) return "source-history-v2";
  if (code === TARGET_HISTORY_CODE) return "existing-target-history";
  if (code === PRIMER_BINDING_TOO_SHORT_CODE) return "source-primer-compatibility";
  if (code.startsWith(NATIVE_HISTORY_PREFIX)) return "source-native-history";
  if (code.startsWith("native.") || code.startsWith(NATIVE_PRESERVATION_PREFIX)) {
    return "source-preservation-context";
  }
  return null;
}

function diagnosticDetails(
  diagnostics: readonly Diagnostic[],
): readonly SaveRefusalDiagnosticDetail[] {
  return diagnostics.map((entry) => ({
    code: entry.code,
    path: entry.path,
    message: entry.message,
  }));
}

/**
 * Return a stable explanation only when the refusal names a native save
 * compatibility or preservation diagnostic. Other save refusals keep their
 * existing status-only path.
 */
export function describeSaveRefusal(
  refusal: DocumentRefusal,
  documentId: string,
): SaveRefusalExplanation | null {
  const diagnostics = refusal.diagnostics ?? [];
  let primary: Diagnostic | undefined;
  let cause: NativeHistorySaveRefusalCause | null = null;
  for (const diagnostic of diagnostics) {
    const candidate = causeForDiagnosticCode(diagnostic.code);
    if (candidate !== null) {
      primary = diagnostic;
      cause = candidate;
      break;
    }
  }
  if (primary === undefined || cause === null) return null;
  const copy = REFUSAL_COPY[cause];
  return {
    documentId,
    cause,
    title: copy.title,
    summary: copy.summary,
    detail: primary.message,
    preservation: copy.preservation,
    diagnosticCode: primary.code,
    diagnosticPath: primary.path,
    diagnostics: diagnosticDetails(diagnostics),
  };
}

function sameSaveRefusalFields(
  left: SaveRefusalExplanation,
  right: SaveRefusalExplanation,
): boolean {
  return (
    left.documentId === right.documentId &&
    left.cause === right.cause &&
    left.diagnosticCode === right.diagnosticCode &&
    left.detail === right.detail &&
    left.title === right.title &&
    left.summary === right.summary &&
    left.preservation === right.preservation
  );
}

function isAbsentRefusal(
  value: SaveRefusalExplanation | null | undefined,
): value is null | undefined {
  return value === null || value === undefined;
}

export function sameSaveRefusal(
  left: SaveRefusalExplanation | null | undefined,
  right: SaveRefusalExplanation | null | undefined,
): boolean {
  if (isAbsentRefusal(left) && isAbsentRefusal(right)) return true;
  if (isAbsentRefusal(left) || isAbsentRefusal(right)) return false;
  return sameSaveRefusalFields(left, right);
}
