/**
 * Translation authoring: add, edit and remove one translation record.
 *
 * OVE already draws every translation lane (`RowItem/Translations` over
 * `selectors/translationsSelector`), so this module authors only the core
 * `Translation` records the adapter projects into that lane. It never renders a
 * codon or amino-acid row.
 *
 * The biology lives in `@slapgene/science`: this module carries no codon table
 * of its own. The selected NCBI table is resolved through `codonTableById`, and
 * the residues are recomputed by the science's own `translation` handler
 * (`runTranslation`), on the top strand for a positive frame and on the reverse
 * complement for a negative one. That split matches the pinned adapter, which
 * shrinks the core source span to the coding window using `abs(frame) - 1` as
 * the offset on the chosen strand.
 *
 * `Translation.residues` is therefore always derived, never typed by the user:
 * changing the genetic code, the reading frame or the strand recomputes it.
 * `frame` and `sourceStrand` are one value in two encodings (core rejects a
 * mismatch), so the draft stores the frame and the strand is derived from its
 * sign. The dialog exposes both controls and maps one onto the other.
 *
 * Command shape is fixed here so every caller submits exactly one transaction:
 * `add-translation` for add, `update-translation` for edit and
 * `remove-translation` for removal. One command means one undo and one History
 * node.
 *
 * Two G13 capabilities are deliberately deferred by name rather than invented:
 *
 * - "Designate a Non-ATG Start Codon" needs a per-translation start-codon
 *   override, which the frozen core `Translation` has no field for. A draft that
 *   asks for one is refused with `translation.non-atg-start-unsupported`.
 * - "Adjust Translated Feature Numbering" is a lane label OVE draws from the
 *   translation's id and residues; it is not a core field, so no numbering
 *   offset is authored here.
 */
import type {
  MoleculeDocument,
  MutationOperation,
  RangeSpan,
  ScienceSequenceInput,
  Span,
  StableId,
  Strand,
  Translation,
  TranslationFrame,
} from "@slapgene/core";
import { isRangeSpan, spanWithin } from "@slapgene/core";
import {
  SUPPORTED_CODON_TABLES,
  codonTableById,
  reverseComplement,
  runTranslation,
  type CodonTableDefinition,
  type TranslationParameters,
} from "@slapgene/science";

/** Every reading frame the core `translationFrameSchema` accepts, in UI order. */
export const TRANSLATION_FRAMES: readonly TranslationFrame[] = Object.freeze([1, 2, 3, -1, -2, -3]);

/** NCBI table 1, the standard code, preselected for a new translation. */
export const DEFAULT_TRANSLATION_CODON_TABLE = 1;
/** Forward frame 1, the reading frame a new selection starts in. */
export const DEFAULT_TRANSLATION_FRAME: TranslationFrame = 1;
/** The dialog always offers the standard code first. */
export const STANDARD_CODON_TABLE_ID = 1;
/** Longest notes string the core `translationSchema` accepts. */
export const MAX_TRANSLATION_NOTES_LENGTH = 100_000;
/** Longest stable id the core `stableIdSchema` accepts. */
export const MAX_TRANSLATION_ID_LENGTH = 256;
/** A translation source must hold at least one complete codon. */
export const TRANSLATION_CODON_BASES = 3;

/** A codon table choice as the dialog's selector shows it. */
export interface TranslationCodonTableChoice {
  readonly id: number;
  readonly name: string;
}

export type TranslationRefusal = {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
};

/** What the dialog collected. The store turns it into one core command. */
export interface TranslationDraft {
  /** The source range on the top-strand axis; the frame sign picks the strand. */
  readonly source: Span;
  readonly frame: TranslationFrame;
  readonly codonTable: number;
  /** Free text; trimmed before it is written. */
  readonly notes: string;
  /**
   * A start codon the caller wants used instead of the table's own. The frozen
   * core shape has no field for it, so any non-empty value is refused by name.
   */
  readonly startCodonOverride: string | null;
  /** Document residues the source was chosen against, for the staleness check. */
  readonly documentResidues: string;
}

export type TranslationDraftResult =
  | { readonly ok: true; readonly draft: TranslationDraft }
  | TranslationRefusal;

/** The dialog's draft name, symmetric with the feature and primer edit models. */
export type TranslationEditDraft = TranslationDraft;

/** The validated, derived values every plan and every preview shares. */
export interface CheckedTranslationDraft {
  /** Science-translated residues for the draft's table, frame and strand. */
  readonly residues: string;
  /** Notes trimmed for the write; an empty string is a legitimate value. */
  readonly notes: string;
  /** `forward` for a positive frame, `reverse` for a negative one. */
  readonly sourceStrand: Strand;
}

export type TranslationDraftCheck =
  | { readonly ok: true; readonly check: CheckedTranslationDraft }
  | TranslationRefusal;

export type TranslationPlan =
  | {
      readonly ok: true;
      readonly changed: true;
      readonly translation: Translation;
      readonly residues: string;
      readonly operation: MutationOperation;
    }
  | {
      readonly ok: true;
      readonly changed: false;
      readonly translation: Translation;
      readonly residues: string;
    }
  | TranslationRefusal;

export type TranslationRemovalPlan =
  | {
      readonly ok: true;
      readonly translationId: StableId;
      readonly operation: MutationOperation;
    }
  | TranslationRefusal;

/**
 * The codon tables the selector offers, straight from the science list. The
 * standard code is first so a new translation defaults to table 1.
 */
export function translationCodonTableChoices(): readonly TranslationCodonTableChoice[] {
  const choices = SUPPORTED_CODON_TABLES.map((table) => ({
    id: table.id,
    name: table.name,
  }));
  const standard = choices.find((choice) => choice.id === STANDARD_CODON_TABLE_ID);
  if (standard === undefined) return choices;
  return [standard, ...choices.filter((choice) => choice.id !== STANDARD_CODON_TABLE_ID)];
}

/** `1 (Standard)` for the selector label. */
export function formatTranslationCodonTable(table: { id: number; name: string }): string {
  return `${String(table.id)} (${table.name})`;
}

/** `+1` / `−2`: the sign names the strand, the digit names the reading frame. */
export function formatTranslationFrame(frame: TranslationFrame): string {
  return frame > 0 ? `+${String(frame)}` : `−${String(Math.abs(frame))}`;
}

/** The strand a frame is read on; core refuses any other pairing. */
export function strandForFrame(frame: TranslationFrame): Strand {
  return frame > 0 ? "forward" : "reverse";
}

/**
 * The frame with the requested strand and reading-frame magnitude. Returns null
 * for a magnitude outside 1-3 so the dialog can keep the previous frame instead
 * of writing an unrepresentable value.
 */
export function frameForStrand(strand: Strand, magnitude: number): TranslationFrame | null {
  if (magnitude !== 1 && magnitude !== 2 && magnitude !== 3) return null;
  return (strand === "forward" ? magnitude : -magnitude) as TranslationFrame;
}

/** Reading-frame magnitude, 1-3, independent of the strand. */
export function frameMagnitude(frame: TranslationFrame): 1 | 2 | 3 {
  return Math.abs(frame) as 1 | 2 | 3;
}

/** `1–30` on the 1-based inclusive axis a molecular biologist reads. */
export function formatTranslationSource(source: Span): string {
  if (source.kind !== "range") return "no range";
  return `${String(source.start + 1)}–${String(source.end)}`;
}

/** Bases selected by a translation source, 0 for a caret. */
export function translationSourceLength(source: Span): number {
  return source.kind === "range" ? Math.max(0, source.end - source.start) : 0;
}

function sourceRefusal(document: MoleculeDocument, source: Span): TranslationRefusal | null {
  if (!isRangeSpan(source)) {
    return {
      ok: false,
      code: "translation.source-not-a-range",
      message:
        "Select one range for the translation. A translation is read from one contiguous " +
        "range, never from a caret or several disjoint ranges.",
    };
  }
  if (!spanWithin(source, document.residues.length)) {
    return {
      ok: false,
      code: "translation.source-out-of-range",
      message:
        `The source ${formatTranslationSource(source)} is outside the document ` +
        `(${String(document.residues.length)} residues).`,
    };
  }
  if ((source.end - source.start) % TRANSLATION_CODON_BASES !== 0) {
    return {
      ok: false,
      code: "translation.source-not-a-codon-multiple",
      message:
        `The source is ${String(source.end - source.start)} bases, which is not a multiple ` +
        "of three, so it does not hold a whole number of codons.",
    };
  }
  return null;
}

/**
 * The draft an Add Translation starts from: the one selected range on either
 * strand, forward frame 1 and the standard genetic code. The caller changes the
 * frame sign to read the other strand; nothing is translated yet.
 */
export function translationDraftFromSelection(
  document: MoleculeDocument,
  spans: readonly Span[],
): TranslationDraftResult {
  if (document.molecule === "protein") {
    return {
      ok: false,
      code: "translation.requires-nucleotide",
      message:
        "A translation needs a nucleotide document; this document is a protein and has " +
        "no codons to read.",
    };
  }
  const ranges = spans.filter(isRangeSpan);
  if (ranges.length !== 1) {
    return {
      ok: false,
      code: "translation.source-not-a-range",
      message:
        ranges.length === 0
          ? "Select one range of whole codons. Add Translation uses the selection and never " +
            "invents a source."
          : `The selection carries ${String(ranges.length)} ranges; Add Translation reads one ` +
            "contiguous range.",
    };
  }
  const source = ranges[0];
  if (source === undefined) {
    return {
      ok: false,
      code: "translation.source-not-a-range",
      message: "Select one range of whole codons before adding a translation.",
    };
  }
  const refusal = sourceRefusal(document, source);
  if (refusal !== null) return refusal;
  return {
    ok: true,
    draft: {
      source,
      frame: DEFAULT_TRANSLATION_FRAME,
      codonTable: DEFAULT_TRANSLATION_CODON_TABLE,
      notes: "",
      startCodonOverride: null,
      documentResidues: document.residues,
    },
  };
}

function notesRefusal(notes: string): TranslationRefusal | null {
  const trimmed = notes.trim();
  if (trimmed.length > MAX_TRANSLATION_NOTES_LENGTH) {
    return {
      ok: false,
      code: "translation.notes-too-long",
      message: `Translation notes are at most ${String(MAX_TRANSLATION_NOTES_LENGTH)} characters.`,
    };
  }
  return null;
}

function idRefusal(id: string): TranslationRefusal | null {
  if (id.length === 0 || id.length > MAX_TRANSLATION_ID_LENGTH || /\s/u.test(id)) {
    return {
      ok: false,
      code: "translation.invalid-id",
      message:
        "A translation needs a non-empty stable id of at most " +
        `${String(MAX_TRANSLATION_ID_LENGTH)} characters with no whitespace.`,
    };
  }
  return null;
}

function startCodonRefusal(startCodonOverride: string | null): TranslationRefusal | null {
  if (startCodonOverride === null || startCodonOverride.trim().length === 0) return null;
  return {
    ok: false,
    code: "translation.non-atg-start-unsupported",
    message:
      "Choosing a non-ATG start codon for one translation is not supported yet: the core " +
      "Translation record has no start-codon field (G13 'Designate a Non-ATG Start Codon'). " +
      "Every translation starts at the first complete codon of its frame.",
  };
}

/**
 * Translate the draft's source with the science's own `translation` handler and
 * derive the strand from the frame sign.
 *
 * The source must be one in-bounds range whose length is a multiple of three.
 * The reverse strand is the reverse complement of that range, translated at the
 * same 0/1/2 offset, which is the window the adapter draws.
 */
export function checkTranslationDraft(
  document: MoleculeDocument,
  draft: TranslationDraft,
): TranslationDraftCheck {
  if (document.molecule === "protein") {
    return {
      ok: false,
      code: "translation.requires-nucleotide",
      message:
        "A translation needs a nucleotide document; this document is a protein and has " +
        "no codons to read.",
    };
  }
  const refusal = sourceRefusal(document, draft.source);
  if (refusal !== null) return refusal;
  if (!TRANSLATION_FRAMES.includes(draft.frame)) {
    return {
      ok: false,
      code: "translation.invalid-frame",
      message: "Choose a reading frame of +1, +2, +3, −1, −2 or −3.",
    };
  }
  const table = codonTableById(draft.codonTable);
  if (table === undefined) {
    return {
      ok: false,
      code: "translation.unknown-codon-table",
      message:
        `Genetic code ${String(draft.codonTable)} is not one of the NCBI tables this ` +
        "document format records.",
    };
  }
  const notesTooLong = notesRefusal(draft.notes);
  if (notesTooLong !== null) return notesTooLong;
  const startCodon = startCodonRefusal(draft.startCodonOverride);
  if (startCodon !== null) return startCodon;

  const source = draft.source;
  if (!isRangeSpan(source)) {
    // Unreachable after sourceRefusal; kept so the slice below is total.
    return {
      ok: false,
      code: "translation.source-not-a-range",
      message: "Select one range of whole codons for the translation.",
    };
  }
  const residues = translateSource(document, source, draft.frame, table);
  if (!residues.ok) return residues;
  if (residues.value.length === 0) {
    return {
      ok: false,
      code: "translation.no-complete-codon",
      message:
        `Frame ${formatTranslationFrame(draft.frame)} leaves no complete codon inside the ` +
        "source; widen the selection or choose a smaller frame offset.",
    };
  }
  return {
    ok: true,
    check: {
      residues: residues.value,
      notes: draft.notes.trim(),
      sourceStrand: strandForFrame(draft.frame),
    },
  };
}

function translateSource(
  document: MoleculeDocument,
  source: RangeSpan,
  frame: TranslationFrame,
  table: CodonTableDefinition,
): { readonly ok: true; readonly value: string } | TranslationRefusal {
  const topStrand = document.residues.slice(source.start, source.end).toUpperCase();
  let coding: string;
  try {
    coding = frame > 0 ? topStrand : reverseComplement(topStrand);
  } catch (error) {
    return {
      ok: false,
      code: "translation.untranslatable-source",
      message:
        "The source contains a residue the reverse complement cannot read: " +
        (error instanceof Error ? error.message : "unknown residue"),
    };
  }
  const parameters: TranslationParameters = {
    frame: (Math.abs(frame) - 1) as 0 | 1 | 2,
    codonTable: table.id,
  };
  const input: ScienceSequenceInput = {
    kind: "sequence",
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
    residues: coding,
  };
  try {
    return { ok: true, value: runTranslation(parameters, [input]).residues };
  } catch (error) {
    return {
      ok: false,
      code: "translation.untranslatable-source",
      message:
        "The science translation refused the source: " +
        (error instanceof Error ? error.message : "unknown refusal"),
    };
  }
}

/** Residues only, for the dialog's live preview. */
export function translationResidues(
  document: MoleculeDocument,
  draft: TranslationDraft,
): { readonly ok: true; readonly residues: string } | TranslationRefusal {
  const checked = checkTranslationDraft(document, draft);
  return checked.ok ? { ok: true, residues: checked.check.residues } : checked;
}

/**
 * The core `Translation` for a new translation. Identity comes from the caller
 * (the store mints it with `nextAnnotationId("translation")`); the residues come
 * from the science, and a new record carries no metadata.
 */
export function buildAddedTranslation(
  draft: TranslationDraft,
  id: StableId,
  checked: CheckedTranslationDraft,
): Translation {
  return {
    id,
    residues: checked.residues,
    source: draft.source,
    frame: draft.frame,
    codonTable: draft.codonTable,
    sourceStrand: checked.sourceStrand,
    notes: checked.notes,
    metadata: {},
  };
}

/**
 * The core `Translation` for an edited translation. Identity, metadata and any
 * field this slice does not author stay exactly as recorded.
 */
export function buildUpdatedTranslation(
  existing: Translation,
  draft: TranslationDraft,
  checked: CheckedTranslationDraft,
): Translation {
  return {
    ...existing,
    residues: checked.residues,
    source: draft.source,
    frame: draft.frame,
    codonTable: draft.codonTable,
    sourceStrand: checked.sourceStrand,
    notes: checked.notes,
  };
}

/** One `add-translation` command: one undo, one History node. */
export function buildAddTranslationOperation(translation: Translation): MutationOperation {
  return { kind: "add-translation", translation };
}

/** One `update-translation` command; the id must equal the record's id. */
export function buildUpdateTranslationOperation(translation: Translation): MutationOperation {
  return {
    kind: "update-translation",
    translationId: translation.id,
    translation,
  };
}

/** One `remove-translation` command; undo restores the whole record. */
export function buildRemoveTranslationOperation(translationId: StableId): MutationOperation {
  return { kind: "remove-translation", translationId };
}

function translationsEqual(left: Translation, right: Translation): boolean {
  return (
    left.source.kind === right.source.kind &&
    left.source.start === right.source.start &&
    left.source.end === right.source.end &&
    left.frame === right.frame &&
    left.codonTable === right.codonTable &&
    left.sourceStrand === right.sourceStrand &&
    left.residues === right.residues &&
    left.notes === right.notes
  );
}

/**
 * Build the record and the one `add-translation` command for a draft. The id is
 * the caller's minted stable id; the model never derives identity from a name.
 */
export function planAddTranslation(
  document: MoleculeDocument,
  draft: TranslationDraft,
  id: StableId,
): TranslationPlan {
  const invalidId = idRefusal(id);
  if (invalidId !== null) return invalidId;
  const checked = checkTranslationDraft(document, draft);
  if (!checked.ok) return checked;
  const translation = buildAddedTranslation(draft, id, checked.check);
  return {
    ok: true,
    changed: true,
    translation,
    residues: checked.check.residues,
    operation: buildAddTranslationOperation(translation),
  };
}

/**
 * Build the edited record and the one `update-translation` command for a draft.
 *
 * A save that would write the recorded values again (for example notes that
 * differ only by surrounding whitespace) is `changed: false` and carries no
 * command, so the store submits nothing and no empty History node appears.
 */
export function planUpdateTranslation(
  document: MoleculeDocument,
  translationId: StableId,
  draft: TranslationDraft,
): TranslationPlan {
  const existing = document.translations.find((translation) => translation.id === translationId);
  if (existing === undefined) {
    return {
      ok: false,
      code: "translation.not-found",
      message: "The translation is no longer in the document; run Edit Translation again.",
    };
  }
  const checked = checkTranslationDraft(document, draft);
  if (!checked.ok) return checked;
  const translation = buildUpdatedTranslation(existing, draft, checked.check);
  if (translationsEqual(existing, translation)) {
    return {
      ok: true,
      changed: false,
      translation: existing,
      residues: existing.residues,
    };
  }
  return {
    ok: true,
    changed: true,
    translation,
    residues: checked.check.residues,
    operation: buildUpdateTranslationOperation(translation),
  };
}

/** One `remove-translation` for a translation the document still holds. */
export function planRemoveTranslation(
  document: MoleculeDocument,
  translationId: StableId,
): TranslationRemovalPlan {
  if (!document.translations.some((translation) => translation.id === translationId)) {
    return {
      ok: false,
      code: "translation.not-found",
      message: "The translation is no longer in the document; nothing was removed.",
    };
  }
  return {
    ok: true,
    translationId,
    operation: buildRemoveTranslationOperation(translationId),
  };
}

/** The refusal shape a store method returns when a dialog submit fails. */
export type TranslationWriteResult =
  | { readonly ok: true; readonly translationId: StableId }
  | {
      readonly ok: false;
      readonly code: "no-document" | "not-nucleotide" | "missing" | "changed" | "refused";
      readonly message: string;
    };
