/**
 * Edit DNA Ends (Edit ▸ Edit DNA Ends…) model.
 *
 * The dialog collects four numbers/strings and this module turns them into one
 * atomic core command. Nothing here re-implements a splice: the preview applies
 * the very same `editDelete`/`editInsert` calls core's authority applies, so the
 * residues, the feature spans and the "clipped" or "dropped" annotation counts
 * shown before Apply are core's own output.
 *
 * The retained body is `[trim5, length - trim3)`. The command is one `compound`
 * whose edits run in a fixed order:
 *
 * 1. `delete` the 3' trim (higher coordinates first, so the 5' span is still
 *    expressed in the original coordinates);
 * 2. `delete` the 5' trim;
 * 3. `insert` the 5' addition at caret 0;
 * 4. `insert` the 3' addition at the end of the body plus the 5' addition.
 *
 * Core's documented remap rule then applies unchanged: a feature or translation
 * wholly inside the body shifts by the net change, one that crosses a trimmed
 * boundary is clipped to the surviving residues and reported, and one that loses
 * every residue is dropped and reported. The legacy Qt engine dropped a merely
 * crossing feature; core clips it, and core is authoritative here.
 */
import {
  DOCUMENT_LIMITS,
  caretSpan,
  editDelete,
  editInsert,
  findInvalidResidue,
  rangeSpan,
  type DeleteOperation,
  type Diagnostic,
  type InsertOperation,
  type MoleculeDocument,
  type MutationOperation,
} from "@slapgene/core";

/** How many resulting bases the preview quotes from each end. */
export const DNA_ENDS_PREVIEW_BASES = 10;

/** The four fields exactly as the dialog holds them. */
export interface DnaEndsDraft {
  readonly trim5: number;
  readonly trim3: number;
  readonly add5: string;
  readonly add3: string;
}

export interface DnaEndsFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

function failure(code: string, message: string): DnaEndsFailure {
  return { ok: false, code, message };
}

/** Whitespace is formatting; lower case is read as upper case, as everywhere else. */
export function normaliseDnaEndsAddition(text: string): string {
  return text.replace(/\s+/gu, "").toUpperCase();
}

/**
 * Read a trim field. An empty field means "trim nothing"; anything that is not
 * a run of digits is `NaN` so validation can refuse it by name instead of
 * silently reading `1.9` as one base.
 */
export function parseTrimCount(text: string): number {
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  return /^\d+$/u.test(trimmed) ? Number.parseInt(trimmed, 10) : Number.NaN;
}

/** Why this document cannot be edited here, or null when it can. */
export function dnaEndsGuard(document: MoleculeDocument | null): DnaEndsFailure | null {
  if (document === null) {
    return failure("dna-ends.no-document", "Open a DNA document before editing its ends");
  }
  if (document.molecule !== "dna") {
    return failure(
      "dna-ends.unsupported-molecule",
      `Edit DNA Ends applies to DNA documents; this document is ${document.molecule.toUpperCase()}`,
    );
  }
  if (document.topology === "circular") {
    return failure(
      "dna-ends.circular-document",
      `Edit DNA Ends applies to a linear DNA document. ${JSON.stringify(document.name)} is circular, and trimming or extending a circle is a different operation: it rotates the origin and moves the wrap point rather than two free ends, so nothing is submitted.`,
    );
  }
  return null;
}

/** True when the draft would change the molecule; a whitespace-only draft does not. */
export function dnaEndsChanged(draft: DnaEndsDraft): boolean {
  return (
    draft.trim5 !== 0 ||
    draft.trim3 !== 0 ||
    normaliseDnaEndsAddition(draft.add5) !== "" ||
    normaliseDnaEndsAddition(draft.add3) !== ""
  );
}

function trimFailure(trim: number, end: "5'" | "3'"): DnaEndsFailure | null {
  if (Number.isSafeInteger(trim) && trim >= 0) return null;
  return failure(
    "dna-ends.invalid-trim",
    Number.isNaN(trim)
      ? `Enter a whole number of bases to trim from the ${end} end`
      : `The ${end} trim must be a non-negative whole number of bases; ${String(trim)} is not`,
  );
}

function additionFailure(addition: string, end: "5'" | "3'"): DnaEndsFailure | null {
  const invalid = findInvalidResidue(addition, "dna");
  if (invalid === null) return null;
  return failure(
    "dna-ends.invalid-addition",
    `The ${end} addition has residue ${JSON.stringify(invalid.residue)} at index ${String(
      invalid.index,
    )}; only the DNA IUPAC alphabet ACGTRYSWKMBDHVN is accepted`,
  );
}

/** The retained body plus both additions, before core applies anything. */
export function resultingLength(document: MoleculeDocument, draft: DnaEndsDraft): number {
  return (
    document.residues.length -
    draft.trim5 -
    draft.trim3 +
    normaliseDnaEndsAddition(draft.add5).length +
    normaliseDnaEndsAddition(draft.add3).length
  );
}

/**
 * Everything that can be wrong with a draft, in the order the dialog presents
 * it. Every refusal is named and happens before a command exists.
 */
export function validateDnaEnds(
  document: MoleculeDocument | null,
  draft: DnaEndsDraft,
): DnaEndsFailure | null {
  const guard = dnaEndsGuard(document);
  if (guard !== null) return guard;
  if (document === null) return null;
  for (const [trim, end] of [
    [draft.trim5, "5'"],
    [draft.trim3, "3'"],
  ] as const) {
    const trimRefusal = trimFailure(trim, end);
    if (trimRefusal !== null) return trimRefusal;
  }
  const length = document.residues.length;
  if (draft.trim5 + draft.trim3 > length) {
    return failure(
      "dna-ends.trim-exceeds-sequence",
      `Trimming ${String(draft.trim5)} base(s) from the 5' end and ${String(draft.trim3)} from the 3' end removes ${String(
        draft.trim5 + draft.trim3,
      )} bases, but the document has ${String(length)}`,
    );
  }
  for (const [addition, end] of [
    [normaliseDnaEndsAddition(draft.add5), "5'"],
    [normaliseDnaEndsAddition(draft.add3), "3'"],
  ] as const) {
    const additionRefusal = additionFailure(addition, end);
    if (additionRefusal !== null) return additionRefusal;
  }
  const result = resultingLength(document, draft);
  if (result === 0) {
    return failure(
      "dna-ends.empty-molecule",
      `The edit would leave an empty molecule: ${String(draft.trim5 + draft.trim3)} of ${String(
        length,
      )} bases trimmed and no bases added`,
    );
  }
  if (result > DOCUMENT_LIMITS.maxResidues) {
    return failure(
      "dna-ends.too-long",
      `The edit would produce ${String(result)} residues, above the ${String(
        DOCUMENT_LIMITS.maxResidues,
      )} residue document limit`,
    );
  }
  return null;
}

/**
 * The one command Apply submits. `validateDnaEnds` is the gate: an
 * out-of-range trim would make `rangeSpan` throw, so the dialog and the store
 * both plan (validate, then build) instead of calling this directly.
 */
export function buildDnaEndsOperation(
  document: MoleculeDocument,
  draft: DnaEndsDraft,
): MutationOperation {
  const length = document.residues.length;
  const add5 = normaliseDnaEndsAddition(draft.add5);
  const add3 = normaliseDnaEndsAddition(draft.add3);
  const edits: (DeleteOperation | InsertOperation)[] = [];
  // Deletions run high-coordinate first so the 5' span needs no rebasing.
  if (draft.trim3 > 0) {
    edits.push({ kind: "delete", span: rangeSpan(length - draft.trim3, length) });
  }
  if (draft.trim5 > 0) {
    edits.push({ kind: "delete", span: rangeSpan(0, draft.trim5) });
  }
  if (add5.length > 0) {
    edits.push({ kind: "insert", at: caretSpan(0), residues: add5 });
  }
  if (add3.length > 0) {
    const bodyLength = length - draft.trim5 - draft.trim3;
    edits.push({
      kind: "insert",
      at: caretSpan(bodyLength + add5.length),
      residues: add3,
    });
  }
  return { kind: "compound", edits };
}

export interface DnaEndsPreview {
  /** Resulting residue count, from the sequence core produces. */
  readonly length: number;
  readonly firstBases: string;
  readonly lastBases: string;
  readonly trimmed: number;
  readonly added: number;
  /** Features core reports as clipped to the surviving residues. */
  readonly clippedFeatures: number;
  /** Features that lost every residue and were removed. */
  readonly droppedFeatures: number;
  /** Translations that overlapped an edit and were removed. */
  readonly droppedTranslations: number;
}

export type DnaEndsPlan =
  | {
      readonly ok: true;
      readonly changed: boolean;
      /** Null when the draft changes nothing; never submitted then. */
      readonly operation: MutationOperation | null;
      readonly preview: DnaEndsPreview;
    }
  | DnaEndsFailure;

function countDiagnostics(diagnostics: readonly Diagnostic[], code: string): number {
  return diagnostics.filter((entry) => entry.code === code).length;
}

interface AppliedEdits {
  readonly document: MoleculeDocument;
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Apply the command's own edits to a copy through core. The same calls in the
 * same order are what the authority runs on Apply, so the preview is the edit,
 * not an approximation of it.
 */
function applyEdits(
  document: MoleculeDocument,
  operation: MutationOperation,
): AppliedEdits | DnaEndsFailure {
  const edits = operation.kind === "compound" ? operation.edits : [operation];
  let draft = document;
  const diagnostics: Diagnostic[] = [];
  for (const edit of edits) {
    const outcome =
      edit.kind === "delete"
        ? editDelete(draft, edit.span)
        : edit.kind === "insert"
          ? editInsert(draft, edit.at, edit.residues)
          : null;
    if (outcome === null) {
      return failure(
        "dna-ends.unsupported-edit",
        `Edit DNA Ends only submits deletes and inserts; ${edit.kind} is not part of this command`,
      );
    }
    diagnostics.push(...outcome.diagnostics);
    draft = {
      ...draft,
      residues: outcome.residues,
      features: outcome.features,
      translations: outcome.translations,
      editMarkers: outcome.editMarkers,
    };
    const error = diagnostics.find((entry) => entry.severity === "error");
    if (error !== undefined) {
      return failure(error.code, error.message);
    }
  }
  return { document: draft, diagnostics };
}

/** The counts the preview reports, kept beside the preview so both share one path. */
function previewCounts(diagnostics: readonly Diagnostic[]): {
  readonly clippedFeatures: number;
  readonly droppedFeatures: number;
  readonly droppedTranslations: number;
} {
  return {
    clippedFeatures: countDiagnostics(diagnostics, "editing.feature-clipped"),
    droppedFeatures: countDiagnostics(diagnostics, "editing.feature-dropped"),
    droppedTranslations: countDiagnostics(diagnostics, "editing.translation-dropped"),
  };
}

/**
 * Validate the draft, build the command and preview the real result. A no-op
 * draft returns `changed: false` with no operation, so neither the dialog nor
 * the store can add an empty History node.
 */
export function planDnaEnds(document: MoleculeDocument | null, draft: DnaEndsDraft): DnaEndsPlan {
  const refusal = validateDnaEnds(document, draft);
  if (refusal !== null) return refusal;
  if (document === null) {
    return failure("dna-ends.no-document", "Open a DNA document before editing its ends");
  }
  const changed = dnaEndsChanged(draft);
  if (!changed) {
    const length = document.residues.length;
    return {
      ok: true,
      changed: false,
      operation: null,
      preview: {
        length,
        firstBases: document.residues.slice(0, DNA_ENDS_PREVIEW_BASES),
        lastBases: document.residues.slice(Math.max(0, length - DNA_ENDS_PREVIEW_BASES)),
        trimmed: 0,
        added: 0,
        clippedFeatures: 0,
        droppedFeatures: 0,
        droppedTranslations: 0,
      },
    };
  }
  const operation = buildDnaEndsOperation(document, draft);
  const outcome = applyEdits(document, operation);
  if ("ok" in outcome) return outcome;
  const residues = outcome.document.residues;
  return {
    ok: true,
    changed: true,
    operation,
    preview: {
      length: residues.length,
      firstBases: residues.slice(0, DNA_ENDS_PREVIEW_BASES),
      lastBases: residues.slice(Math.max(0, residues.length - DNA_ENDS_PREVIEW_BASES)),
      trimmed: draft.trim5 + draft.trim3,
      added:
        normaliseDnaEndsAddition(draft.add5).length + normaliseDnaEndsAddition(draft.add3).length,
      ...previewCounts(outcome.diagnostics),
    },
  };
}
