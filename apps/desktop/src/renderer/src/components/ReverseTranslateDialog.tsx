import { useEffect, useState, type JSX } from "react";
import type { MoleculeDocument, Span, Translation } from "@slapgene/core";

import type { CreateDocumentPayload, DocumentCreateResponse } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import {
  applyReverseInsert,
  codonScienceEngine,
  computeReverseTranslation,
  formatCai,
  formatCodonFraction,
  reverseCreatePayload,
  reverseTranslatedName,
  visibleReverseTranslation,
  type ReverseTranslateMode,
  type ReverseTranslateSource,
  type ReverseTranslationOutcome,
} from "../codon-model";
import type { DocumentStore } from "../document-store";

interface ReverseTranslateDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  readonly caret: number | null;
  readonly busy: boolean;
  readonly store: DocumentStore;
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
  readonly onClose: () => void;
}

interface SourceOption {
  readonly id: ReverseTranslateSource;
  readonly label: string;
}

/**
 * The protein sources the shell can prove. The first two are the packet's
 * sources (the active protein document and a translation it holds); pasted
 * text goes through the same validator and needs no document at all.
 */
function sourceOptions(document: MoleculeDocument | null): readonly SourceOption[] {
  const options: SourceOption[] = [];
  if (document !== null && document.molecule === "protein") {
    options.push({
      id: "protein-document",
      label: `Active protein document (${document.name})`,
    });
  }
  if (document !== null && document.translations.length > 0) {
    options.push({ id: "translation", label: "A translation in the active document" });
  }
  options.push({ id: "pasted", label: "Pasted amino acids" });
  return options;
}

/**
 * Translations that overlap the captured selection, or every translation when
 * the selection is only a caret. The dialog lists these; the model refuses a
 * named id the document does not hold.
 */
function translationCandidates(
  document: MoleculeDocument | null,
  selection: readonly Span[],
): readonly Translation[] {
  const translations = document?.translations ?? [];
  const ranges = selection.filter((span) => span.kind === "range" && span.end > span.start);
  if (ranges.length === 0) return translations;
  return translations.filter((translation) => {
    const source = translation.source;
    if (source.kind !== "range") return false;
    return ranges.some((range) => source.start < range.end && source.end > range.start);
  });
}

function initialSource(document: MoleculeDocument | null): ReverseTranslateSource {
  if (document !== null && document.molecule === "protein") return "protein-document";
  if (document !== null && document.translations.length > 0) return "translation";
  return "pasted";
}

function initialTranslationId(
  document: MoleculeDocument | null,
  selection: readonly Span[],
): string | null {
  return translationCandidates(document, selection)[0]?.id ?? null;
}

function translationKey(document: MoleculeDocument | null): string {
  return (document?.translations ?? [])
    .map((translation) => {
      const source = translation.source;
      return `${translation.id}:${String(source.start)}-${String(source.end)}:${translation.residues}`;
    })
    .join("|");
}

/**
 * Reverse translation: a protein becomes DNA codons through the science's
 * `codon-optimisation` operation, the same operation the optimisation dialog
 * uses. The model resolves the source, refuses an internal stop and proves the
 * result by translating it back; this dialog only presents the plan.
 *
 * Apply performs one of two writes, never a replacement:
 * - a new DNA document through the existing create payload, one `create`;
 * - one core `insert` at the captured range's 5' end or the caret, so it is one
 *   revision, one History node and one undo.
 */
interface DocumentFields {
  readonly documentId: string | null;
  readonly documentRevision: number;
  readonly documentResidues: string;
  readonly documentMolecule: MoleculeDocument["molecule"] | null;
}

function documentFields(document: MoleculeDocument | null): DocumentFields {
  return {
    documentId: document?.documentId ?? null,
    documentRevision: document?.revision ?? -1,
    documentResidues: document?.residues ?? "",
    documentMolecule: document?.molecule ?? null,
  };
}

function activeSourceFor(
  source: ReverseTranslateSource,
  options: readonly { readonly id: ReverseTranslateSource }[],
): ReverseTranslateSource {
  return options.some((option) => option.id === source) ? source : (options[0]?.id ?? "pasted");
}

function activeTranslationFor(
  translationId: string | null,
  candidates: readonly { readonly id: string }[],
): string | null {
  return candidates.some((entry) => entry.id === translationId)
    ? translationId
    : (candidates[0]?.id ?? null);
}

function activeModeFor(mode: ReverseTranslateMode, canInsert: boolean): ReverseTranslateMode {
  return mode === "insert" && !canInsert ? "new-document" : mode;
}

function currentFailureOf(
  outcome: ReverseTranslationOutcome | null,
  mode: ReverseTranslateMode,
  source: ReverseTranslateSource,
): Extract<ReverseTranslationOutcome, { readonly ok: false }> | null {
  if (outcome === null || outcome.ok) return null;
  return outcome.mode === mode && outcome.source === source ? outcome : null;
}

function canApplyFor(
  plan: ReturnType<typeof visibleReverseTranslation>,
  applying: boolean,
  busy: boolean,
  name: string,
): boolean {
  if (plan === null || applying || busy) return false;
  return plan.mode === "insert" ? plan.insert !== null : name.trim().length > 0;
}

async function applyInsertPlan(
  store: Parameters<typeof applyReverseInsert>[1],
  plan: NonNullable<ReturnType<typeof visibleReverseTranslation>>,
): Promise<string | null> {
  if (plan.insert === null) return null;
  const result = await applyReverseInsert(codonScienceEngine(), store, plan.insert);
  if (result.ok) return null;
  if (result.message === undefined) return "The document authority refused the codon insert";
  return `${result.code ?? "codon.apply-refused"}: ${result.message}`;
}

async function applyCreatePlan(
  plan: NonNullable<ReturnType<typeof visibleReverseTranslation>>,
  name: string,
  onCreate: ReverseTranslateDialogProps["onCreate"],
): Promise<string | null> {
  const response = await onCreate(reverseCreatePayload(plan, name.trim()));
  if (response === null) return "The document service did not respond";
  if (!response.ok) return `${response.code}: ${response.message}`;
  return null;
}

export function ReverseTranslateDialog({
  document,
  selection,
  caret,
  busy,
  store,
  onCreate,
  onClose,
}: ReverseTranslateDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [openedSelection] = useState(selection);
  const [openedCaret] = useState(caret);
  const [source, setSource] = useState<ReverseTranslateSource>(() => initialSource(document));
  const [translationId, setTranslationId] = useState<string | null>(() =>
    initialTranslationId(document, selection),
  );
  const [pastedProtein, setPastedProtein] = useState("");
  const [mode, setMode] = useState<ReverseTranslateMode>("new-document");
  const [name, setName] = useState(() => reverseTranslatedName(document));
  const [outcome, setOutcome] = useState<ReverseTranslationOutcome | null>(null);
  const [applying, setApplying] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const { documentId, documentRevision, documentResidues, documentMolecule } =
    documentFields(document);
  const translations = translationKey(document);
  const options = sourceOptions(document);
  const activeSource = activeSourceFor(source, options);
  const candidates = translationCandidates(document, openedSelection);
  const activeTranslationId = activeTranslationFor(translationId, candidates);
  const canInsert = document !== null && document.molecule === "dna";
  const activeMode = activeModeFor(mode, canInsert);

  useEffect(() => {
    let cancelled = false;
    setOutcome(null);
    setActionError(null);
    void computeReverseTranslation(codonScienceEngine(), {
      document,
      selection: openedSelection,
      caret: openedCaret,
      source: activeSource,
      translationId: activeSource === "translation" ? activeTranslationId : null,
      pastedProtein,
      mode: activeMode,
      insertMode: "insert",
    })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setOutcome({
          ok: false,
          source: activeSource,
          mode: activeMode,
          code: "codon.reverse.failed",
          message:
            failure instanceof Error
              ? failure.message
              : "The reverse translation calculation failed",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    document,
    documentId,
    documentRevision,
    documentResidues,
    documentMolecule,
    translations,
    activeSource,
    activeTranslationId,
    pastedProtein,
    activeMode,
    openedSelection,
    openedCaret,
  ]);

  const plan = visibleReverseTranslation(outcome, activeMode, activeSource);
  const currentFailure = currentFailureOf(outcome, activeMode, activeSource);
  const insert = plan?.insert ?? null;
  const insertAtEnd = insert !== null && insert.anchor.start === (document?.residues.length ?? 0);
  const canApply = canApplyFor(plan, applying, busy, name);

  const apply = async (): Promise<void> => {
    if (plan === null || applying) return;
    setApplying(true);
    setActionError(null);
    try {
      const failure =
        plan.mode === "insert"
          ? await applyInsertPlan(store, plan)
          : await applyCreatePlan(plan, name, onCreate);
      if (failure !== null) {
        setActionError(failure);
        return;
      }
      onClose();
    } finally {
      setApplying(false);
    }
  };

  const renderSource = (): JSX.Element => (
    <>
      <div className="modal__row">
        <label className="modal__field">
          <span>Protein source</span>
          <select
            value={activeSource}
            onChange={(event) => {
              const next = event.target.value;
              setSource(next === "protein-document" || next === "translation" ? next : "pasted");
            }}
            data-testid="reverse-translate-source"
          >
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {activeSource === "translation" && (
          <label className="modal__field">
            <span>Translation</span>
            <select
              value={activeTranslationId ?? ""}
              onChange={(event) => {
                setTranslationId(event.target.value === "" ? null : event.target.value);
              }}
              data-testid="reverse-translate-translation"
            >
              {candidates.length === 0 && <option value="">No translation available</option>}
              {candidates.map((translation) => (
                <option key={translation.id} value={translation.id}>
                  {translation.id} ({String(translation.residues.length)} aa)
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {activeSource === "protein-document" && document !== null && (
        <p className="modal__hint" data-testid="reverse-translate-protein-document">
          Active protein document: {document.name}, {String(document.residues.length)} residue
          {document.residues.length === 1 ? "" : "s"}. The science's shipped uniform codon table
          chooses one codon per residue.
        </p>
      )}

      {activeSource === "pasted" && (
        <label className="modal__field">
          <span>Pasted amino acids</span>
          <textarea
            rows={4}
            spellCheck={false}
            value={pastedProtein}
            onChange={(event) => {
              setPastedProtein(event.target.value);
            }}
            placeholder="MAA*"
            data-testid="reverse-translate-pasted"
          />
        </label>
      )}
    </>
  );

  const renderMode = (): JSX.Element => (
    <>
      <fieldset className="align-two-mode" data-testid="reverse-translate-mode">
        <legend>Output</legend>
        <label className="align-two-mode__option">
          <input
            type="radio"
            name="reverse-translate-mode"
            checked={activeMode === "new-document"}
            onChange={() => {
              setMode("new-document");
            }}
            data-testid="reverse-translate-mode-new-document"
          />{" "}
          <span>New DNA document</span>
        </label>
        <label className="align-two-mode__option">
          <input
            type="radio"
            name="reverse-translate-mode"
            checked={activeMode === "insert"}
            disabled={!canInsert}
            onChange={() => {
              setMode("insert");
            }}
            data-testid="reverse-translate-mode-insert"
          />{" "}
          <span>Insert into the active DNA document</span>
        </label>
        {!canInsert && (
          <span className="modal__hint" data-testid="reverse-translate-insert-unavailable">
            Open a DNA document to insert codons into it. Insertion never replaces a selection.
          </span>
        )}
      </fieldset>

      {activeMode === "new-document" ? (
        <label className="modal__field">
          <span>New document name</span>
          <input
            value={name}
            spellCheck={false}
            onChange={(event) => {
              setName(event.target.value);
            }}
            data-testid="reverse-translate-name"
          />
        </label>
      ) : (
        <p className="modal__hint" data-testid="reverse-translate-anchor">
          {insert === null
            ? "The codons will be inserted at the captured selection."
            : insertAtEnd
              ? `Insert ${String(insert.residues.length)} bp at the 3' end; nothing is replaced.`
              : `Insert ${String(insert.residues.length)} bp before base ${String(
                  insert.anchor.start + 1,
                )}; nothing is replaced.`}
        </p>
      )}
    </>
  );

  const renderStatus = (): JSX.Element => (
    <>
      {outcome === null && (
        <p className="modal__hint" aria-live="polite" data-testid="reverse-translate-pending">
          Reverse translating the protein…
        </p>
      )}

      {currentFailure !== null && (
        <p className="modal__error" role="alert" data-testid="reverse-translate-error">
          <span data-testid="reverse-translate-error-code">{currentFailure.code}</span>:{" "}
          {currentFailure.message}
        </p>
      )}
    </>
  );

  const renderPlan = (): JSX.Element => (
    <>
      {plan !== null && (
        <>
          <dl className="modal__report" data-testid="reverse-translate-summary">
            <div>
              <dt>Protein length</dt>
              <dd
                data-testid="reverse-translate-protein-length"
                data-value={String(plan.protein.length)}
              >
                {String(plan.protein.length)}
              </dd>
            </div>
            <div>
              <dt>Codon table</dt>
              <dd data-testid="reverse-translate-table">{plan.tableName}</dd>
            </div>
            <div>
              <dt>DNA length</dt>
              <dd data-testid="reverse-translate-dna-length" data-value={String(plan.dnaLength)}>
                {String(plan.dnaLength)} bp
              </dd>
            </div>
            <div>
              <dt>First codon</dt>
              <dd data-testid="reverse-translate-first-codon">{plan.firstCodon}</dd>
            </div>
            <div>
              <dt>Last codon</dt>
              <dd data-testid="reverse-translate-last-codon">{plan.lastCodon}</dd>
            </div>
            <div>
              <dt>CAI (Sharp-Li)</dt>
              <dd data-testid="reverse-translate-cai" data-value={String(plan.cai)}>
                {formatCai(plan.cai)}
              </dd>
            </div>
          </dl>
          <div className="codon-table-scroll">
            <table className="codon-table" data-testid="reverse-translate-codon-table">
              <caption>
                One codon per residue, chosen by the {plan.tableName} table. Positions are 1-based
                residue indexes in the protein.
              </caption>
              <thead>
                <tr>
                  <th scope="col">Residue</th>
                  <th scope="col">Amino acid</th>
                  <th scope="col">Codon</th>
                  <th scope="col">Table weight</th>
                </tr>
              </thead>
              <tbody>
                {plan.codons.map((row) => (
                  <tr
                    key={`${String(row.index)}-${row.residue}`}
                    data-testid="reverse-translate-codon-row"
                    data-residue={row.residue}
                    data-codon={row.codon}
                    data-frequency={String(row.frequency)}
                  >
                    <td>{row.index.toLocaleString("en-US")}</td>
                    <td>{row.residue}</td>
                    <td className="codon-table__codon">{row.codon}</td>
                    <td>{formatCodonFraction(row.frequency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {actionError !== null && (
            <p className="modal__error" role="alert" data-testid="reverse-translate-action-error">
              {actionError}
            </p>
          )}
        </>
      )}
    </>
  );

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reverse-translate-title"
        data-testid="reverse-translate-dialog"
      >
        <header className="modal__header">
          <h2 id="reverse-translate-title">Reverse Translate</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null && (
            <p className="modal__hint" data-testid="reverse-translate-no-document">
              No document is open. Paste an amino-acid sequence below to back-translate it into a
              new DNA document.
            </p>
          )}
          {renderSource()}
          {renderMode()}
          {renderStatus()}
          {renderPlan()}
        </div>
        <footer className="modal__footer">
          <button type="button" className="secondary-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canApply}
            onClick={() => {
              void apply();
            }}
            data-testid="reverse-translate-apply"
          >
            {activeMode === "insert" ? "Insert" : "Create DNA"}
          </button>
        </footer>
      </section>
    </div>
  );
}
