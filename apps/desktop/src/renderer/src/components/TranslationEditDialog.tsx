import { useMemo, useState, type JSX } from "react";
import type {
  MoleculeDocument,
  Span,
  StableId,
  Strand,
  Translation,
  TranslationFrame,
} from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import {
  DEFAULT_TRANSLATION_CODON_TABLE,
  DEFAULT_TRANSLATION_FRAME,
  MAX_TRANSLATION_NOTES_LENGTH,
  TRANSLATION_FRAMES,
  checkTranslationDraft,
  formatTranslationCodonTable,
  formatTranslationFrame,
  formatTranslationSource,
  frameForStrand,
  frameMagnitude,
  strandForFrame,
  translationCodonTableChoices,
  translationDraftFromSelection,
  translationSourceLength,
  type TranslationDraft,
  type TranslationDraftResult,
  type TranslationWriteResult,
} from "../translation-edit-model";

export interface TranslationEditDialogProps {
  readonly mode: "add" | "edit";
  readonly document: MoleculeDocument | null;
  /** The selected translation in edit mode; ignored when adding. */
  readonly translation: Translation | null;
  /** The core selection the shell currently holds, used as an add source. */
  readonly selection: readonly Span[];
  readonly onSubmit: (draft: TranslationDraft) => TranslationWriteResult;
  /** One `remove-translation`; the button only appears in edit mode. */
  readonly onRemove?: (translationId: StableId) => TranslationWriteResult;
  readonly onClose: () => void;
}

function isStrand(value: string): value is Strand {
  return value === "forward" || value === "reverse";
}

/**
 * Add or edit one translation record.
 *
 * Add takes its source from the current selection and refuses to invent one:
 * the selection must be exactly one range holding a whole number of codons. A
 * protein document is refused by name. Edit shows the recorded source, and the
 * strand, reading frame, genetic code and notes are editable.
 *
 * The residues are recomputed live by `@slapgene/science` for the chosen table,
 * frame and strand and shown with their length before the write; the dialog
 * never renders a codon or amino-acid lane, because OVE draws every translation
 * lane from the core record.
 *
 * Submit hands one validated draft to the store, which submits exactly one
 * `add-translation` or `update-translation`. Remove submits one
 * `remove-translation`. One command means one undo and one History node.
 *
 * Choosing a non-ATG start codon is not offered: the frozen core `Translation`
 * shape has no start-codon field, so the model refuses a draft that asks for it
 * (`translation.non-atg-start-unsupported`) and the hint below records the gap.
 */
/** The frame, codon table and notes the dialog opens with. */
function initialTranslationValues(
  translation: Translation | null,
  selectionDraft: TranslationDraftResult | null,
): { readonly frame: TranslationFrame; readonly codonTable: number; readonly notes: string } {
  return {
    frame: initialFrame(translation, selectionDraft),
    codonTable: initialCodonTable(translation, selectionDraft),
    notes: translation?.notes ?? "",
  };
}

/** The frame a new dialog opens on: the record's, else the draft's. */
function initialFrame(
  translation: Translation | null,
  selectionDraft: TranslationDraftResult | null,
): TranslationFrame {
  if (translation !== null) return translation.frame;
  return selectionDraft?.ok ? selectionDraft.draft.frame : DEFAULT_TRANSLATION_FRAME;
}

/** The codon table a new dialog opens on: the record's, else the draft's. */
function initialCodonTable(
  translation: Translation | null,
  selectionDraft: TranslationDraftResult | null,
): number {
  if (translation !== null) return translation.codonTable;
  return selectionDraft?.ok ? selectionDraft.draft.codonTable : DEFAULT_TRANSLATION_CODON_TABLE;
}

/** The source the dialog shows, from the record or from the selection draft. */
function dialogSource(
  mode: "add" | "edit",
  translation: Translation | null,
  selectionDraft: TranslationDraftResult | null,
): Span | null {
  if (mode === "edit") return translation?.source ?? null;
  return selectionDraft?.ok ? selectionDraft.draft.source : null;
}

/** The add-mode selection refusal, when there is one. */
function addRefusalOf(
  mode: "add" | "edit",
  selectionDraft: TranslationDraftResult | null,
): Extract<TranslationDraftResult, { readonly ok: false }> | null {
  if (mode !== "add" || selectionDraft === null || selectionDraft.ok) return null;
  return selectionDraft;
}

/** The draft the fields describe, or null before it can be built. */
function currentTranslationDraft(
  document: MoleculeDocument | null,
  source: Span | null,
  frame: TranslationFrame,
  codonTable: number,
  notes: string,
): TranslationDraft | null {
  if (document === null || source === null) return null;
  return {
    source,
    frame,
    codonTable,
    notes,
    startCodonOverride: null,
    documentResidues: document.residues,
  };
}

/** The check for the current draft, or null before one exists. */
function checkedDraft(
  document: MoleculeDocument | null,
  draft: TranslationDraft | null,
): ReturnType<typeof checkTranslationDraft> | null {
  if (document === null || draft === null) return null;
  return checkTranslationDraft(document, draft);
}

/** True when Submit cannot run. */
function submitDisabledFor(
  document: MoleculeDocument | null,
  draft: TranslationDraft | null,
  checked: ReturnType<typeof checkTranslationDraft> | null,
): boolean {
  if (document === null || draft === null || checked === null) return true;
  return !checked.ok;
}

/** The submit error, or null when the store accepted the command. */
function submitTranslation(
  document: MoleculeDocument | null,
  draft: TranslationDraft | null,
  checked: ReturnType<typeof checkTranslationDraft> | null,
  onSubmit: (draft: TranslationDraft) => TranslationWriteResult,
): string | null {
  if (document === null) return "Open a document before adding or editing a translation.";
  if (draft === null) return "Choose one range of whole codons before adding a translation.";
  if (checked === null) return "The translation is not computed yet.";
  if (!checked.ok) return `${checked.code}: ${checked.message}`;
  const result = onSubmit(draft);
  if (result.ok) return null;
  return `${result.code}: ${result.message}`;
}

export function TranslationEditDialog({
  mode,
  document,
  translation,
  selection,
  onSubmit,
  onRemove,
  onClose,
}: TranslationEditDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const selectionDraft = useMemo<TranslationDraftResult | null>(
    () =>
      mode !== "add" || document === null
        ? null
        : translationDraftFromSelection(document, selection),
    [mode, document, selection],
  );
  const initial = initialTranslationValues(translation, selectionDraft);
  const [frame, setFrame] = useState<TranslationFrame>(initial.frame);
  const [codonTable, setCodonTable] = useState(initial.codonTable);
  const [notes, setNotes] = useState(initial.notes);
  const [error, setError] = useState<string | null>(null);

  const source = dialogSource(mode, translation, selectionDraft);
  const addRefusal = addRefusalOf(mode, selectionDraft);
  const currentDraft = currentTranslationDraft(document, source, frame, codonTable, notes);
  const checked = checkedDraft(document, currentDraft);
  const tableChoices = useMemo(() => translationCodonTableChoices(), []);
  const strand = strandForFrame(frame);
  const magnitude = frameMagnitude(frame);
  const title = mode === "add" ? "Add Translation" : "Edit Translation";
  const submitDisabled = submitDisabledFor(document, currentDraft, checked);

  const changeStrand = (value: string): void => {
    if (!isStrand(value)) return;
    const next = frameForStrand(value, magnitude);
    if (next !== null) setFrame(next);
  };
  const changeMagnitude = (value: string): void => {
    const next = frameForStrand(strand, Number(value));
    if (next !== null) setFrame(next);
  };

  const submit = (): void => {
    setError(null);
    const failure = submitTranslation(document, currentDraft, checked, onSubmit);
    if (failure !== null) {
      setError(failure);
      return;
    }
    onClose();
  };

  const remove = (): void => {
    setError(null);
    if (translation === null || onRemove === undefined) return;
    const result = onRemove(translation.id);
    if (!result.ok) {
      setError(`${result.code}: ${result.message}`);
      return;
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--fitted"
        role="dialog"
        aria-modal="true"
        aria-labelledby="translation-edit-dialog-title"
        data-testid="translation-edit-dialog"
      >
        <header className="modal__header">
          <h2 id="translation-edit-dialog-title">{title}</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div
          className="modal__body"
          data-testid="translation-edit-body"
          role="region"
          aria-label="Translation fields"
          tabIndex={0}
        >
          <TranslationBody
            mode={mode}
            document={document}
            translation={translation}
            source={source}
            addRefusal={addRefusal}
            frame={frame}
            codonTable={codonTable}
            notes={notes}
            strand={strand}
            magnitude={magnitude}
            tableChoices={tableChoices}
            checked={checked}
            error={error}
            onChangeStrand={changeStrand}
            onChangeMagnitude={changeMagnitude}
            onChangeCodonTable={setCodonTable}
            onChangeNotes={setNotes}
          />
        </div>
        <div className="modal__footer" data-testid="translation-edit-footer">
          <TranslationFooter
            mode={mode}
            translation={translation}
            submitDisabled={submitDisabled}
            onSubmit={submit}
            onRemove={remove}
            onClose={onClose}
          />
        </div>
      </section>
    </div>
  );
}

/** The dialog body: the empty states, or the fields and their preview. */
function TranslationBody({
  mode,
  document,
  translation,
  source,
  addRefusal,
  frame,
  codonTable,
  notes,
  strand,
  magnitude,
  tableChoices,
  checked,
  error,
  onChangeStrand,
  onChangeMagnitude,
  onChangeCodonTable,
  onChangeNotes,
}: {
  readonly mode: "add" | "edit";
  readonly document: MoleculeDocument | null;
  readonly translation: Translation | null;
  readonly source: Span | null;
  readonly addRefusal: ReturnType<typeof addRefusalOf>;
  readonly frame: TranslationFrame;
  readonly codonTable: number;
  readonly notes: string;
  readonly strand: Strand;
  readonly magnitude: number;
  readonly tableChoices: ReturnType<typeof translationCodonTableChoices>;
  readonly checked: ReturnType<typeof checkedDraft>;
  readonly error: string | null;
  readonly onChangeStrand: (value: string) => void;
  readonly onChangeMagnitude: (value: string) => void;
  readonly onChangeCodonTable: (table: number) => void;
  readonly onChangeNotes: (notes: string) => void;
}): JSX.Element {
  if (document === null) {
    return (
      <p className="modal__hint" data-testid="translation-edit-empty-state">
        Open a nucleotide document first. A translation is read from the active document, and its
        source is never invented.
      </p>
    );
  }
  if (mode === "edit" && translation === null) {
    return (
      <p className="modal__hint" data-testid="translation-edit-missing">
        Choose a translation in the document first. Edit Translation reads the recorded source and
        never substitutes another range.
      </p>
    );
  }
  return (
    <TranslationFields
      document={document}
      source={source}
      addRefusal={addRefusal}
      frame={frame}
      codonTable={codonTable}
      notes={notes}
      strand={strand}
      magnitude={magnitude}
      tableChoices={tableChoices}
      checked={checked}
      error={error}
      onChangeStrand={onChangeStrand}
      onChangeMagnitude={onChangeMagnitude}
      onChangeCodonTable={onChangeCodonTable}
      onChangeNotes={onChangeNotes}
    />
  );
}

/** The document line, source, strand/frame/code fields, preview and errors. */
function TranslationFields({
  document,
  source,
  addRefusal,
  frame,
  codonTable,
  notes,
  strand,
  magnitude,
  tableChoices,
  checked,
  error,
  onChangeStrand,
  onChangeMagnitude,
  onChangeCodonTable,
  onChangeNotes,
}: {
  readonly document: MoleculeDocument;
  readonly source: Span | null;
  readonly addRefusal: ReturnType<typeof addRefusalOf>;
  readonly frame: TranslationFrame;
  readonly codonTable: number;
  readonly notes: string;
  readonly strand: Strand;
  readonly magnitude: number;
  readonly tableChoices: ReturnType<typeof translationCodonTableChoices>;
  readonly checked: ReturnType<typeof checkedDraft>;
  readonly error: string | null;
  readonly onChangeStrand: (value: string) => void;
  readonly onChangeMagnitude: (value: string) => void;
  readonly onChangeCodonTable: (table: number) => void;
  readonly onChangeNotes: (notes: string) => void;
}): JSX.Element {
  return (
    <>
      <p className="modal__hint" data-testid="translation-edit-document">
        Active document: {document.name}, {document.residues.length.toLocaleString("en-US")}{" "}
        residues, {document.molecule.toUpperCase()}, {document.topology}.
      </p>

      {source !== null && (
        <p className="modal__field" data-testid="translation-edit-source">
          <span>Source (1-based, inclusive)</span>
          <strong>
            {formatTranslationSource(source)} · {String(translationSourceLength(source))} bp
          </strong>
        </p>
      )}

      {addRefusal !== null && (
        <p className="modal__error" role="alert" data-testid="translation-edit-source-refusal">
          <span data-testid="translation-edit-source-refusal-code">{addRefusal.code}</span>:{" "}
          {addRefusal.message}
        </p>
      )}

      <div className="modal__row">
        <label className="modal__field">
          <span>Strand</span>
          <select
            value={strand}
            onChange={(event) => {
              onChangeStrand(event.target.value);
            }}
            data-testid="translation-edit-strand"
          >
            <option value="forward">Forward (+)</option>
            <option value="reverse">Reverse (−)</option>
          </select>
        </label>
        <label className="modal__field">
          <span>Reading frame</span>
          <select
            value={String(magnitude)}
            onChange={(event) => {
              onChangeMagnitude(event.target.value);
            }}
            data-testid="translation-edit-frame"
          >
            {TRANSLATION_FRAMES.filter((candidate) => candidate > 0).map((candidate) => (
              <option key={String(candidate)} value={String(candidate)}>
                Frame {String(candidate)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <p className="modal__hint" data-testid="translation-edit-frame-readout">
        Reading frame {formatTranslationFrame(frame)} on the {strand} strand. The genetic code and
        the frame decide the residues below.
      </p>

      <label className="modal__field">
        <span>Genetic code</span>
        <select
          value={String(codonTable)}
          onChange={(event) => {
            onChangeCodonTable(Number(event.target.value));
          }}
          data-testid="translation-edit-codon-table"
        >
          {tableChoices.map((table) => (
            <option key={String(table.id)} value={String(table.id)}>
              {formatTranslationCodonTable(table)}
            </option>
          ))}
        </select>
      </label>

      <label className="modal__field">
        <span>Notes</span>
        <textarea
          rows={3}
          maxLength={MAX_TRANSLATION_NOTES_LENGTH}
          value={notes}
          onChange={(event) => {
            onChangeNotes(event.target.value);
          }}
          data-testid="translation-edit-notes"
        />
      </label>

      <TranslationPreview checked={checked} />

      {error !== null && (
        <p className="modal__error" role="alert" data-testid="translation-edit-error">
          {error}
        </p>
      )}

      <p className="modal__hint" data-testid="translation-edit-start-codon-note">
        Non-ATG start codons are not offered yet: the core translation record has no start-codon
        field, so a translation begins at the first complete codon of its frame. Every submission is
        one command, so one undo reverses it and History records one node.
      </p>
    </>
  );
}

/** The residue preview, or the promise of one, and the draft's refusal. */
function TranslationPreview({
  checked,
}: {
  readonly checked: ReturnType<typeof checkedDraft>;
}): JSX.Element {
  return (
    <>
      <TranslationPreviewLine checked={checked} />
      {checked !== null && !checked.ok && (
        <p className="modal__error" role="alert" data-testid="translation-edit-preview-error">
          <span data-testid="translation-edit-preview-code">{checked.code}</span>: {checked.message}
        </p>
      )}
    </>
  );
}

/** The translated residues, or the note that they are not available yet. */
function TranslationPreviewLine({
  checked,
}: {
  readonly checked: ReturnType<typeof checkedDraft>;
}): JSX.Element {
  if (checked === null || !checked.ok) {
    return (
      <p className="modal__hint" data-testid="translation-edit-preview">
        The residues appear here once the source, strand, frame and genetic code describe at least
        one complete codon.
      </p>
    );
  }
  return (
    <p className="modal__hint" data-testid="translation-edit-preview">
      <span data-testid="translation-edit-preview-length">
        {String(checked.check.residues.length)} aa
      </span>
      {" · "}
      <span className="data-table__mono" data-testid="translation-edit-residues">
        {checked.check.residues}
      </span>
    </p>
  );
}

/** The submit, optional remove and cancel buttons. */
function TranslationFooter({
  mode,
  translation,
  submitDisabled,
  onSubmit,
  onRemove,
  onClose,
}: {
  readonly mode: "add" | "edit";
  readonly translation: Translation | null;
  readonly submitDisabled: boolean;
  readonly onSubmit: () => void;
  readonly onRemove: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  return (
    <>
      <button
        type="button"
        className="primary-button"
        disabled={submitDisabled}
        onClick={onSubmit}
        data-testid="translation-edit-submit"
      >
        {mode === "add" ? "Add Translation" : "Apply Changes"}
      </button>
      {mode === "edit" && translation !== null && (
        <button
          type="button"
          className="secondary-button"
          onClick={onRemove}
          data-testid="translation-edit-remove"
        >
          Remove Translation
        </button>
      )}
      <button type="button" className="link-button" onClick={onClose}>
        Cancel
      </button>
    </>
  );
}
