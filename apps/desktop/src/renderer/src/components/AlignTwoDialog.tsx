import { useMemo, useState, type JSX } from "react";
import type { MoleculeDocument, MoleculeType, Span } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import {
  ALIGNMENT_RENDER_LIMIT,
  ALIGN_TWO_MODES,
  DEFAULT_ALIGN_TWO_MODE,
  alignScienceEngine,
  alignTwo,
  chooseFirstSide,
  chooseSecondDocumentSide,
  chooseSecondPasteSide,
  describeSideSource,
  formatAlignScore,
  formatAlignmentText,
  formatIdentityPercent,
  moleculeLabel,
  type AlignColumn,
  type AlignFirstDocument,
  type AlignSideResult,
  type AlignTwoOutcome,
  type AlignTwoResult,
  type AlignTwoSuccess,
} from "../align-two-model";
import type { AlignmentMode } from "@slapgene/science";

interface AlignTwoDialogProps {
  readonly document: MoleculeDocument | null;
  /** Every open document; the active one is excluded from Sequence B. */
  readonly documents: readonly MoleculeDocument[];
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  readonly onClose: () => void;
}

/**
 * Copy through the one write-only bridge command. The sandboxed session denies
 * the web Clipboard permission, so the renderer never reaches the system
 * clipboard directly and the main process owns the write.
 */
async function copyAlignment(text: string): Promise<boolean> {
  const bridge = window.slapgene;
  if (bridge === undefined) return false;
  const result = await bridge.copyText({ text });
  return result.ok;
}

function columnCells(
  columns: readonly AlignColumn[],
  side: "a" | "b" | "marker",
): readonly JSX.Element[] {
  return columns.map((column) => (
    <span
      key={column.column}
      className={`align-two-column align-two-column--${column.kind}`}
      data-column={column.column}
      data-kind={column.kind}
    >
      {side === "marker"
        ? column.kind === "match"
          ? "|"
          : column.kind === "mismatch"
            ? "x"
            : " "
        : column[side]}
    </span>
  ));
}

function AlignmentBlock({
  result,
  firstLabel,
  secondLabel,
}: {
  readonly result: AlignTwoResult;
  readonly firstLabel: string;
  readonly secondLabel: string;
}): JSX.Element {
  const shown = result.columns.slice(0, ALIGNMENT_RENDER_LIMIT);
  const hidden = result.columns.length - shown.length;
  return (
    <>
      <div className="align-two-block-scroll">
        <div
          className="align-two-block"
          data-testid="align-two-block"
          role="group"
          aria-label={`Alignment of ${firstLabel} and ${secondLabel}: ${String(
            result.columnCount,
          )} columns, ${String(result.mismatches)} mismatch columns`}
        >
          <div className="align-two-row" data-testid="align-two-row-a">
            {columnCells(shown, "a")}
          </div>
          <div
            className="align-two-row align-two-row--marker"
            data-testid="align-two-row-marker"
            aria-hidden="true"
          >
            {columnCells(shown, "marker")}
          </div>
          <div className="align-two-row" data-testid="align-two-row-b">
            {columnCells(shown, "b")}
          </div>
        </div>
      </div>
      {hidden > 0 && (
        <p className="modal__hint" data-testid="align-two-cap">
          Showing the first {String(shown.length)} of {String(result.columns.length)} aligned
          columns; {String(hidden)} more are not drawn. Copy copies the whole aligned block.
        </p>
      )}
    </>
  );
}

/**
 * Read-only pairwise alignment of the active document against another open
 * document or pasted sequence.
 *
 * The dialog calls the existing in-process `pairwise-alignment` operation once
 * per explicit Align press with the shared legacy scoring, shows the
 * operation's identity, score and gap count unchanged, classifies its gapped
 * strings for the mismatch markers and coverage counts, and submits no document
 * command: the document, its revision, dirty state and History cannot change.
 */
interface DocumentFields {
  readonly documentId: string | null;
  readonly documentResidues: string;
  readonly documentMolecule: MoleculeDocument["molecule"] | null;
  readonly documentTopology: MoleculeDocument["topology"] | null;
}

function documentFields(document: MoleculeDocument | null): DocumentFields {
  if (document === null) {
    return {
      documentId: null,
      documentResidues: "",
      documentMolecule: null,
      documentTopology: null,
    };
  }
  return {
    documentId: document.documentId,
    documentResidues: document.residues,
    documentMolecule: document.molecule,
    documentTopology: document.topology,
  };
}

/** Sequence A's three values, or null before a document opens. */
function firstDocumentOf(
  name: string | null,
  residues: string,
  molecule: MoleculeDocument["molecule"] | null,
): AlignFirstDocument | null {
  if (name === null || molecule === null) return null;
  return { name, residues, molecule };
}

/** Sequence B from the chosen open document, or a refusal when it closed. */
function secondSideFor(
  source: string,
  pasted: string,
  molecule: MoleculeType,
  others: readonly MoleculeDocument[],
): AlignSideResult {
  if (source === "paste") return chooseSecondPasteSide(pasted, molecule);
  const chosen = others.find((candidate) => candidate.documentId === source);
  if (chosen === undefined) {
    return {
      ok: false,
      code: "align.no-document",
      message: "That document is no longer open; choose another sequence B.",
    };
  }
  return chooseSecondDocumentSide(chosen);
}

/** A refusal caused by the pasted sequence itself. */
function pasteRefusalOf(outcome: AlignTwoOutcome | null, source: string): boolean {
  return (
    outcome !== null &&
    !outcome.ok &&
    source === "paste" &&
    (outcome.code === "align.empty-input" || outcome.code === "science.invalid-residues")
  );
}

/** The first Sequence B the dialog offers: a same-molecule document, else paste. */
function initialSecondSource(
  others: readonly MoleculeDocument[],
  molecule: MoleculeDocument["molecule"] | null,
): string {
  const preferred = others.find((candidate) => candidate.molecule === molecule) ?? others[0];
  return preferred?.documentId ?? "paste";
}

function runLabel(busy: boolean): string {
  return busy ? "Aligning…" : "Align";
}

function ariaDescribedBy(pasteRefusal: boolean): string | undefined {
  return pasteRefusal ? "align-two-error" : undefined;
}

function topologyNote(topology: "linear" | "circular" | null): string {
  return topology === "circular"
    ? "The circular document is aligned as its linear residue string; the origin is not rotated. "
    : "";
}

function AlignResultSummary({
  outcome,
  copyStatus,
  onCopy,
}: {
  readonly outcome: AlignTwoSuccess;
  readonly copyStatus: string | null;
  readonly onCopy: () => void;
}): JSX.Element {
  return (
    <>
      <dl className="align-two-summary" aria-live="polite" data-testid="align-two-summary">
        <div>
          <dt>Identity</dt>
          <dd data-testid="align-two-identity" data-identity={String(outcome.result.identity)}>
            {formatIdentityPercent(outcome.result.identity)}
          </dd>
        </div>
        <div>
          <dt>Score</dt>
          <dd data-testid="align-two-score" data-score={String(outcome.result.score)}>
            {formatAlignScore(outcome.result.score)}
          </dd>
        </div>
        <div>
          <dt>Gaps</dt>
          <dd data-testid="align-two-gaps" data-gaps={String(outcome.result.gaps)}>
            {outcome.result.gaps}
          </dd>
        </div>
        <div>
          <dt>Aligned columns</dt>
          <dd data-testid="align-two-columns">{outcome.result.columnCount}</dd>
        </div>
        <div>
          <dt>Mismatch columns</dt>
          <dd data-testid="align-two-mismatches">{outcome.result.mismatches}</dd>
        </div>
        <div>
          <dt>Covered residues A</dt>
          <dd data-testid="align-two-covered-a">{outcome.result.coveredTarget}</dd>
        </div>
        <div>
          <dt>Covered residues B</dt>
          <dd data-testid="align-two-covered-b">{outcome.result.coveredQuery}</dd>
        </div>
        <div>
          <dt>Algorithm</dt>
          <dd data-testid="align-two-mode-result">
            {outcome.result.mode === "local" ? "Local" : "Global"}
          </dd>
        </div>
      </dl>
      <p className="modal__hint" data-testid="align-two-coverage-note">
        The operation publishes no coordinates, so a covered span is the number of non-gap residues
        of that side inside the returned gapped strings, not a document interval. A mismatch column
        has a residue on both sides that differ; a column with a gap is an indel, not a mismatch.
      </p>
      <AlignmentBlock
        result={outcome.result}
        firstLabel={outcome.first.label}
        secondLabel={outcome.second.label}
      />
      <div className="align-two-actions">
        <button
          type="button"
          className="secondary-button"
          data-testid="align-two-copy"
          onClick={onCopy}
        >
          Copy aligned block
        </button>
        <span role="status" data-testid="align-two-copy-status">
          {copyStatus}
        </span>
      </div>
      {outcome.result.matches === 0 && (
        <p className="modal__hint" data-testid="align-two-no-matches">
          No aligned column is identical, so the operation's identity is 0.0%. The block above is
          the alignment the operation returned, not a failed run.
        </p>
      )}
    </>
  );
}

export function AlignTwoDialog({
  document,
  documents,
  selection,
  onClose,
}: AlignTwoDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  // Captured once, like the ORF finder: a later selection change behind the
  // modal must not re-scope the sequence that was measured.
  const [openedSelection] = useState(selection);
  // The name only labels the chosen side, and a rename behind the modal must
  // not re-run the choice: captured once, like the selection.
  const [openedName] = useState<string | null>(() => document?.name ?? null);
  const { documentId, documentResidues, documentMolecule, documentTopology } =
    documentFields(document);

  const firstSide = useMemo(
    () =>
      chooseFirstSide(
        firstDocumentOf(openedName, documentResidues, documentMolecule),
        openedSelection,
      ),
    [openedName, documentResidues, documentMolecule, openedSelection],
  );

  const others = useMemo(
    () => documents.filter((candidate) => candidate.documentId !== documentId),
    [documentId, documents],
  );
  const initialSource = initialSecondSource(others, documentMolecule);
  const [source, setSource] = useState(initialSource);
  const [pasted, setPasted] = useState("");
  const [mode, setMode] = useState<AlignmentMode>(DEFAULT_ALIGN_TWO_MODE);
  const [outcome, setOutcome] = useState<AlignTwoOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const pasteRefusal = pasteRefusalOf(outcome, source);

  const reset = (): void => {
    setOutcome(null);
    setCopyStatus(null);
  };

  const run = (): void => {
    if (!firstSide.ok || busy) return;
    const second = secondSideFor(source, pasted, firstSide.side.molecule, others);
    if (!second.ok) {
      setOutcome(second);
      setCopyStatus(null);
      return;
    }
    setBusy(true);
    setCopyStatus(null);
    void alignTwo(alignScienceEngine(), {
      first: firstSide.side,
      second: second.side,
      mode,
    }).then(
      (result) => {
        setBusy(false);
        setOutcome(result);
      },
      (failure: unknown) => {
        setBusy(false);
        setOutcome({
          ok: false,
          code: "align.failed",
          message: failure instanceof Error ? failure.message : "Pairwise alignment failed",
        });
      },
    );
  };

  const copy = (result: AlignTwoResult, firstLabel: string, secondLabel: string): void => {
    setCopyStatus(null);
    void copyAlignment(formatAlignmentText(firstLabel, secondLabel, result)).then(
      (copied) => {
        setCopyStatus(
          copied
            ? "Aligned block copied."
            : "The system clipboard refused the copy; select the block and copy it manually.",
        );
      },
      () => {
        setCopyStatus(
          "The system clipboard refused the copy; select the block and copy it manually.",
        );
      },
    );
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="align-two-title"
        data-testid="align-two-dialog"
      >
        <header className="modal__header">
          <h2 id="align-two-title">Align Two Sequences</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="align-two-empty-state">
              Open a DNA or protein document first. Sequence A is the active document, or its
              current range selection; this dialog never substitutes a sample sequence.
            </p>
          ) : !firstSide.ok ? (
            <>
              <p className="modal__error" role="alert" data-testid="align-two-first-error">
                <span data-testid="align-two-first-error-code">{firstSide.code}</span>:{" "}
                {firstSide.message}
              </p>
              {firstSide.code === "align.multi-range" && (
                <p className="modal__hint" data-testid="align-two-multi-range-hint">
                  Disjoint ranges are never joined, because that would align a sequence you did not
                  select. Clear the selection to use the whole document, or select one region and
                  open the command again.
                </p>
              )}
            </>
          ) : (
            <>
              <p className="modal__hint" data-testid="align-two-first">
                Sequence A: {firstSide.side.label} ({describeSideSource(firstSide.side)}).{" "}
                {topologyNote(documentTopology)}
                Sequence B is another open document or pasted text; both sides must be the same
                molecule type.
              </p>
              <div className="modal__row">
                <label className="modal__field">
                  <span>Sequence B</span>
                  <select
                    value={source}
                    disabled={busy}
                    onChange={(event) => {
                      setSource(event.target.value);
                      reset();
                    }}
                    data-testid="align-two-second-source"
                  >
                    {others.map((candidate) => (
                      <option key={candidate.documentId} value={candidate.documentId}>
                        {candidate.name} ({moleculeLabel(candidate.molecule)},{" "}
                        {candidate.residues.length.toLocaleString("en-US")}{" "}
                        {candidate.molecule === "protein" ? "aa" : "bp"})
                      </option>
                    ))}
                    <option value="paste">Pasted sequence</option>
                  </select>
                </label>
                <fieldset className="align-two-mode" data-testid="align-two-mode">
                  <legend>Algorithm</legend>
                  {ALIGN_TWO_MODES.map((entry) => (
                    <label key={entry.mode} className="align-two-mode__option">
                      <input
                        type="radio"
                        name="align-two-mode"
                        value={entry.mode}
                        checked={mode === entry.mode}
                        disabled={busy}
                        onChange={() => {
                          setMode(entry.mode);
                          reset();
                        }}
                        data-testid={`align-two-mode-${entry.mode}`}
                      />
                      <span>{entry.label}</span>
                    </label>
                  ))}
                </fieldset>
              </div>
              {source === "paste" && (
                <label className="modal__field">
                  <span>Pasted sequence B</span>
                  <textarea
                    value={pasted}
                    rows={5}
                    spellCheck={false}
                    disabled={busy}
                    placeholder="Paste or type a sequence; white space is ignored"
                    aria-invalid={pasteRefusal}
                    aria-describedby={ariaDescribedBy(pasteRefusal)}
                    onChange={(event) => {
                      setPasted(event.target.value);
                      reset();
                    }}
                    data-testid="align-two-paste"
                  />
                </label>
              )}
              <div className="modal__row">
                <button
                  type="button"
                  className="primary-button"
                  onClick={run}
                  disabled={busy}
                  data-testid="align-two-run"
                >
                  {runLabel(busy)}
                </button>
              </div>

              {outcome !== null && !outcome.ok && (
                <p
                  className="modal__error"
                  role="alert"
                  id="align-two-error"
                  data-testid="align-two-error"
                >
                  <span data-testid="align-two-error-code">{outcome.code}</span>: {outcome.message}
                </p>
              )}

              {outcome !== null && outcome.ok && (
                <AlignResultSummary
                  outcome={outcome}
                  copyStatus={copyStatus}
                  onCopy={() => {
                    copy(outcome.result, outcome.first.label, outcome.second.label);
                  }}
                />
              )}

              <p className="modal__hint" data-testid="align-two-readonly">
                Aligning is read-only: no document is edited, reordered or created, and no History
                entry is written. The active document&apos;s revision, dirty state and History are
                unchanged.
              </p>
            </>
          )}

          <div className="align-two-limits" data-testid="align-two-limits">
            <h3>Model and limits</h3>
            <ul>
              <li>
                This is <strong>pairwise alignment only</strong>: exactly two sequences, local
                (Smith-Waterman) or global (Needleman-Wunsch). Multiple sequence alignment,
                semi-global/overlap mode, consensus and guide trees are not implemented.
              </li>
              <li>
                The scoring is the shared legacy default (match 2, mismatch −1, gap open −0.5, gap
                extend −0.1). Custom match/mismatch/gap controls are not in this slice; the dialog
                passes the default unchanged to the operation.
              </li>
              <li>
                Identity, score and gap count are the <code>pairwise-alignment</code>
                operation&apos;s own values, including its convention that gap columns count toward
                the gapped length. The dialog formats them for display but never re-scores or
                recomputes them.
              </li>
              <li>
                Sequence A is the active document or its single range selection; Sequence B is
                another open document or pasted text. A pasted sequence is read as the active
                document&apos;s molecule type because it carries no type of its own.
              </li>
              <li>
                Mixed molecule types (DNA against protein), an empty input and a multi-range
                selection are refused by name rather than coerced or joined.
              </li>
              <li>
                A circular document is aligned as its linear residue string; the origin is not
                rotated and no wrap-around alignment is attempted.
              </li>
              <li>
                Editing, exporting a `.dnaln`/`.praln` file, NCBI import, consensus generation and
                saving an alignment as a document are absent.
              </li>
            </ul>
          </div>
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}
