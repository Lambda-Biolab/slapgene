import { useEffect, useMemo, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import {
  RNA_FOLD_MAX_LENGTH,
  chooseFoldWindow,
  computeRnaFold,
  describeFoldWindow,
  formatRnaFoldEnergy,
  rnaFoldScienceEngine,
  type RnaFoldOutcome,
} from "../rna-fold-model";

interface RnaFoldDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  readonly onClose: () => void;
}

const TOO_LONG_CODE = "science.rna-fold.sequence-too-long";

function ArcFigure({ outcome }: { readonly outcome: RnaFoldOutcome }): JSX.Element | null {
  if (!outcome.ok) return null;
  const { layout, window } = outcome;
  return (
    <>
      <p className="modal__hint" id="rna-fold-figure-description">
        Arc diagram: {String(layout.bases.length)} bases left to right, {String(layout.pairCount)}{" "}
        base pair{layout.pairCount === 1 ? "" : "s"} drawn as arc
        {layout.pairCount === 1 ? "" : "s"} above the baseline. The same structure follows in
        dot-bracket notation.
      </p>
      <div className="rna-fold-figure-scroll">
        <svg
          className="rna-fold-figure"
          viewBox={`0 0 ${String(layout.width)} ${String(layout.height)}`}
          width={layout.width}
          height={layout.height}
          role="img"
          aria-label={`RNA secondary structure of ${describeFoldWindow(window)}: ${String(layout.pairCount)} base pairs`}
          aria-describedby="rna-fold-figure-description"
          data-testid="rna-fold-figure"
        >
          <line
            className="rna-fold-baseline"
            x1={layout.bases[0]?.x ?? 0}
            x2={layout.bases[layout.bases.length - 1]?.x ?? 0}
            y1={layout.baselineY}
            y2={layout.baselineY}
          />
          {layout.bases.map((base) => (
            <text
              key={`base-${String(base.index)}`}
              className="rna-fold-base"
              data-testid="rna-fold-base"
              data-index={base.index + 1}
              data-base={base.base}
              x={base.x}
              y={layout.baselineY}
              textAnchor="middle"
            >
              {base.base}
            </text>
          ))}
          {layout.arcs.map((arc) => (
            <path
              key={`arc-${String(arc.pairIndex)}`}
              className="rna-fold-arc"
              data-testid="rna-fold-arc"
              data-pair={arc.pairIndex + 1}
              data-left={arc.left + 1}
              data-right={arc.right + 1}
              d={arc.path}
            />
          ))}
        </svg>
      </div>
    </>
  );
}

function PairTable({ outcome }: { readonly outcome: RnaFoldOutcome }): JSX.Element | null {
  if (!outcome.ok) return null;
  if (outcome.layout.pairCount === 0) {
    return (
      <p className="modal__hint" data-testid="rna-fold-no-pairs">
        No base pairs: the minimum-free-energy structure is entirely unpaired. The dots and the 0.0
        kcal/mol energy are the model's answer, not an empty result.
      </p>
    );
  }
  return (
    <table className="rna-fold-pairs" data-testid="rna-fold-pair-table">
      <caption>Base pairs, 1-based positions in the folded sequence</caption>
      <thead>
        <tr>
          <th scope="col">Pair</th>
          <th scope="col">5′ position</th>
          <th scope="col">Base</th>
          <th scope="col">3′ position</th>
          <th scope="col">Base</th>
        </tr>
      </thead>
      <tbody>
        {outcome.layout.pairs.map((pair) => (
          <tr
            key={`pair-${String(pair.pairIndex)}`}
            data-testid="rna-fold-pair-row"
            data-left={pair.left}
            data-right={pair.right}
          >
            <td>{pair.pairIndex + 1}</td>
            <td>{pair.left}</td>
            <td>{pair.leftBase}</td>
            <td>{pair.right}</td>
            <td>{pair.rightBase}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The fold's refusal or its energy, arc figure, dot-bracket and pair table. */
function FoldOutcome({ outcome }: { readonly outcome: RnaFoldOutcome | null }): JSX.Element | null {
  if (outcome === null) return null;
  if (!outcome.ok) return <FoldRefusal outcome={outcome} />;
  return (
    <>
      <dl className="rna-fold-summary" data-testid="rna-fold-summary">
        <div>
          <dt>Minimum free energy</dt>
          <dd data-testid="rna-fold-energy" data-energy={String(outcome.layout.energy)}>
            {formatRnaFoldEnergy(outcome.layout.energy)} kcal/mol
          </dd>
        </div>
        <div>
          <dt>Base pairs</dt>
          <dd data-testid="rna-fold-pair-count">{outcome.layout.pairCount}</dd>
        </div>
        <div>
          <dt>Folded bases</dt>
          <dd data-testid="rna-fold-length">{outcome.layout.bases.length}</dd>
        </div>
      </dl>
      <ArcFigure outcome={outcome} />
      <div className="rna-fold-structure">
        <span className="rna-fold-structure__label">
          Dot-bracket, 5′ to 3′ (scroll sideways on a long fold)
        </span>
        <div
          className="rna-fold-dot-bracket"
          role="region"
          aria-label="Dot-bracket structure"
          tabIndex={0}
          data-testid="rna-fold-dot-bracket-wrapper"
        >
          <code data-testid="rna-fold-dot-bracket">{outcome.layout.structure}</code>
        </div>
      </div>
      <PairTable outcome={outcome} />
      {outcome.layout.ignoredPairCount > 0 && (
        <p className="modal__error" role="alert" data-testid="rna-fold-ignored-pairs">
          {String(outcome.layout.ignoredPairCount)} pair
          {outcome.layout.ignoredPairCount === 1 ? "" : "s"} fell outside the structure and{" "}
          {outcome.layout.ignoredPairCount === 1 ? "was" : "were"} not drawn.
        </p>
      )}
    </>
  );
}

/** The operation's refusal, with the over-length hint when that is the reason. */
function FoldRefusal({
  outcome,
}: {
  readonly outcome: Extract<RnaFoldOutcome, { readonly ok: false }>;
}): JSX.Element {
  return (
    <>
      <p className="modal__error" role="alert" data-testid="rna-fold-error">
        <span data-testid="rna-fold-error-code">{outcome.code}</span>: {outcome.message}
      </p>
      {outcome.code === TOO_LONG_CODE && (
        <p className="modal__hint" data-testid="rna-fold-select-hint">
          Select at most {String(RNA_FOLD_MAX_LENGTH)} bases in the sequence view and run the
          command again.
        </p>
      )}
    </>
  );
}

/**
 * Read-only RNA secondary-structure tool.
 *
 * It submits no document command: the fold is a science result rendered in a
 * dialog, so the active document's revision, dirty state and History cannot
 * change. DNA documents are accepted and folded with T treated as U by the
 * operation; a protein document is refused by the operation's named diagnostic.
 */
export function RnaFoldDialog({ document, selection, onClose }: RnaFoldDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [outcome, setOutcome] = useState<RnaFoldOutcome | null>(null);

  const window = useMemo(
    () => (document === null ? null : chooseFoldWindow(document, selection)),
    [document, selection],
  );

  useEffect(() => {
    if (document === null) {
      setOutcome(null);
      return undefined;
    }
    let cancelled = false;
    void computeRnaFold(rnaFoldScienceEngine(), { document, selection })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled || window === null) return;
        setOutcome({
          ok: false,
          window,
          code: "rna-fold.failed",
          message: failure instanceof Error ? failure.message : "The fold failed",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [document, selection, window]);

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rna-fold-dialog-title"
        data-testid="rna-fold-dialog"
      >
        <header className="modal__header">
          <h2 id="rna-fold-dialog-title">Fold RNA Secondary Structure</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null || window === null ? (
            <p className="modal__hint" data-testid="rna-fold-empty-state">
              Open a document first. The tool folds the current selection, or the whole document
              when it is at most {String(RNA_FOLD_MAX_LENGTH)} bases; it never substitutes a sample
              sequence.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="rna-fold-document">
                Active document: {document.name}, {document.residues.length.toLocaleString("en-US")}{" "}
                bases, {document.molecule.toUpperCase()}, {document.topology}. Folding{" "}
                {describeFoldWindow(window)} ({String(window.residues.length)} bases).
                {window.selectionRanges > 1
                  ? ` ${String(window.selectionRanges)} ranges are selected; only the first is folded.`
                  : ""}
              </p>
              {outcome === null && (
                <p className="modal__hint" data-testid="rna-fold-pending" aria-live="polite">
                  Folding {describeFoldWindow(window)} with the seqfold-derived model…
                </p>
              )}
              <FoldOutcome outcome={outcome} />
            </>
          )}
          <div className="rna-fold-unavailable" data-testid="rna-fold-unavailable">
            <h3>Model and limits</h3>
            <ul>
              <li>
                This is the seqfold-derived Turner 2004 model: an approximation with recorded
                divergence from ViennaRNA, not parity. The reported energy is the model's minimum
                free energy in kcal/mol at 37 °C; it is not a probability, a Phred-like score or a
                confidence, and none is invented.
              </li>
              <li>
                Pseudoknots, partition function, base-pair probabilities, suboptimal structures and
                ensemble statistics are not in this slice.
              </li>
              <li>
                Editing the fold, exporting an image or structure, and a <code>maxLength</code>{" "}
                above {String(RNA_FOLD_MAX_LENGTH)} bases are not in this slice.
              </li>
              <li>
                DNA documents are accepted and folded as RNA with T treated as U. A protein document
                is refused by name. A circular document is still folded as the linear sequence the
                model consumes.
              </li>
              <li>
                Folding is read-only: it does not change the document, its revision, dirty state or
                History.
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
