import { useEffect, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";

import { useDialogFocus } from "../dialog-focus";
import { sequenceContentOf } from "../document-content";
import {
  CODON_FRAME_VALUES,
  CODON_GENETIC_TABLE_LABEL,
  DEFAULT_CODON_FRAME,
  codonScienceEngine,
  codonTrailingPositions,
  computeCodonUsage,
  describeCodonScope,
  formatCai,
  formatCodonFraction,
  splitCodonFrame,
  visibleCodonUsage,
  type CodonFrame,
  type CodonFrameSplit,
  type CodonUsageOutcome,
  type CodonUsageSuccess,
} from "../codon-model";

interface CodonUsageDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  readonly onClose: () => void;
}

function frameLabel(frame: CodonFrame): string {
  return `Frame ${String(frame)}`;
}

/** The document's content fields, read so a selection-only refresh is inert. */
function documentFields(document: MoleculeDocument | null): {
  readonly documentId: string | null;
  readonly documentResidues: string;
  readonly documentMolecule: MoleculeDocument["molecule"] | null;
  readonly documentTopology: MoleculeDocument["topology"] | null;
  readonly documentStrandedness: MoleculeDocument["strandedness"] | null;
} {
  if (document === null) {
    return {
      documentId: null,
      documentResidues: "",
      documentMolecule: null,
      documentTopology: null,
      documentStrandedness: null,
    };
  }
  return {
    documentId: document.documentId,
    documentResidues: document.residues,
    documentMolecule: document.molecule,
    documentTopology: document.topology,
    documentStrandedness: document.strandedness,
  };
}

/** The frame split and its trailing-base positions for the visible result. */
function trailingPositions(
  document: MoleculeDocument | null,
  result: CodonUsageSuccess | null,
  frame: CodonFrame,
): {
  readonly split: CodonFrameSplit;
  readonly first: number;
  readonly last: number;
} {
  const split = splitCodonFrame(result?.scope.residues ?? document?.residues ?? "", frame);
  const trailing = result === null ? null : codonTrailingPositions(result.scope, split);
  return {
    split,
    first: trailing?.first ?? 0,
    last: trailing?.last ?? 0,
  };
}

/** The frame a select's value names, defaulting to frame 1. */
function parseCodonFrame(value: string): CodonFrame {
  const next = Number(value);
  return next === 2 || next === 3 ? next : 1;
}

/** True while the operation has not published a result for this frame yet. */
function usagePending(
  outcome: CodonUsageOutcome | null,
  result: CodonUsageSuccess | null,
): boolean {
  if (outcome === null) return true;
  return outcome.ok && result === null;
}

/** The counts, convention note, trailing-base note and the codon table. */
function CodonUsageReport({
  result,
  split,
  frame,
  trailingFirst,
  trailingLast,
}: {
  readonly result: CodonUsageSuccess | null;
  readonly split: CodonFrameSplit;
  readonly frame: CodonFrame;
  readonly trailingFirst: number;
  readonly trailingLast: number;
}): JSX.Element | null {
  if (result === null) return null;
  return (
    <>
      <dl className="modal__report" data-testid="codon-usage-summary">
        <div>
          <dt>CAI (Sharp–Li)</dt>
          <dd data-testid="codon-usage-cai" data-value={String(result.cai)}>
            {formatCai(result.cai)}
          </dd>
        </div>
        <div>
          <dt>Complete codons</dt>
          <dd data-testid="codon-usage-codon-count">{result.codonCount.toLocaleString("en-US")}</dd>
        </div>
        <div>
          <dt>Codon table</dt>
          <dd data-testid="codon-usage-table-name">{result.tableName}</dd>
        </div>
      </dl>
      <p className="modal__hint" data-testid="codon-usage-convention">
        Frames are read from the first base of the scope. Frequencies are per residue: the
        synonymous codons of one amino acid sum to 100%. CAI is the operation&apos;s number over the
        complete codons; the science strips one terminal stop codon.
      </p>
      <TrailingNote
        split={split}
        frame={frame}
        trailingFirst={trailingFirst}
        trailingLast={trailingLast}
      />
      <div className="codon-table-scroll">
        <table className="codon-table" data-testid="codon-usage-table">
          <caption>
            Codon counts and per-residue fractions for {describeCodonScope(result.scope)} in frame{" "}
            {String(frame)}. Synonymous codons are grouped under their amino acid.
          </caption>
          <thead>
            <tr>
              <th scope="col">Amino acid</th>
              <th scope="col">Codon</th>
              <th scope="col">Count</th>
              <th scope="col">Fraction of synonymous</th>
            </tr>
          </thead>
          {result.groups.map((group) => (
            <tbody key={group.residue}>
              <tr className="codon-table__group">
                <th scope="rowgroup" colSpan={4}>
                  {group.residue} ({String(group.total)} codon
                  {group.total === 1 ? "" : "s"}, {String(group.codons.length)} synonymous)
                </th>
              </tr>
              {group.codons.map((entry) => (
                <tr
                  key={entry.codon}
                  data-testid="codon-usage-row"
                  data-residue={group.residue}
                  data-codon={entry.codon}
                  data-count={entry.count}
                  data-frequency={entry.frequency}
                >
                  <td>{group.residue}</td>
                  <td className="codon-table__codon">{entry.codon}</td>
                  <td>{String(entry.count)}</td>
                  <td>{formatCodonFraction(entry.frequency)}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </>
  );
}

/** The trailing-base note, or the line that says the frame ends cleanly. */
function TrailingNote({
  split,
  frame,
  trailingFirst,
  trailingLast,
}: {
  readonly split: CodonFrameSplit;
  readonly frame: CodonFrame;
  readonly trailingFirst: number;
  readonly trailingLast: number;
}): JSX.Element {
  const count = split.trailing.length;
  if (count === 0) {
    return (
      <p className="modal__hint" data-testid="codon-usage-no-trailing">
        Frame {String(frame)} ends on a complete codon; no trailing bases.
      </p>
    );
  }
  const plural = count === 1 ? "" : "s";
  const positions = count === 1 ? "position" : "positions";
  const last = count === 1 ? "" : `–${String(trailingLast.toLocaleString("en-US"))}`;
  return (
    <p
      className="modal__hint"
      data-testid="codon-usage-trailing"
      data-count={count}
      data-bases={split.trailing}
    >
      Frame {String(frame)} leaves {String(count)} trailing base{plural} ({split.trailing}) at{" "}
      {positions} {String(trailingFirst.toLocaleString("en-US"))}
      {last} in the document. They are not part of a complete codon; they are reported here and left
      untouched, not dropped.
    </p>
  );
}

/**
 * Codon usage over the active DNA document or one contiguous selection.
 *
 * Every count and fraction is a reduction of the science's standard genetic
 * code over the operation's own sequence; CAI is the `codon-usage` operation's
 * number. The dialog never defines a codon table, never chooses a codon and
 * submits no document command, so revision, dirty state and History cannot
 * change.
 */
export function CodonUsageDialog({
  document,
  selection,
  onClose,
}: CodonUsageDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  // Captured once: the workspace is inert behind the dialog, and a later
  // selection change must not silently re-scope an open table.
  const [openedSelection] = useState(selection);
  const [frame, setFrame] = useState<CodonFrame>(DEFAULT_CODON_FRAME);
  const [outcome, setOutcome] = useState<CodonUsageOutcome | null>(null);

  const fields = documentFields(document);
  const documentId = fields.documentId;
  const { documentMolecule, documentResidues, documentTopology, documentStrandedness } = fields;

  useEffect(() => {
    const content = sequenceContentOf({
      documentId,
      residues: documentResidues,
      molecule: documentMolecule,
      topology: documentTopology,
      strandedness: documentStrandedness,
    });
    if (content === null) {
      setOutcome(null);
      return undefined;
    }
    let cancelled = false;
    setOutcome(null);
    void computeCodonUsage(codonScienceEngine(), {
      document: content,
      selection: openedSelection,
      frame,
    })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setOutcome({
          ok: false,
          scope: null,
          code: "codon.usage.failed",
          message:
            failure instanceof Error ? failure.message : "The codon usage calculation failed",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    documentId,
    documentMolecule,
    documentResidues,
    documentTopology,
    documentStrandedness,
    openedSelection,
    frame,
  ]);

  const result = visibleCodonUsage(outcome, frame);
  const trailing = trailingPositions(document, result, frame);

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="codon-usage-dialog-title"
        data-testid="codon-usage-dialog"
      >
        <header className="modal__header">
          <h2 id="codon-usage-dialog-title">Codon Usage</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="codon-usage-empty-state">
              Open a DNA document first. The tool reads the active document and never substitutes a
              sample sequence.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="codon-usage-document">
                Active document: {document.name}, {document.residues.length.toLocaleString("en-US")}{" "}
                bp, {document.molecule.toUpperCase()}, {document.topology}. Analysing{" "}
                {result !== null ? describeCodonScope(result.scope) : "the active scope"}. Genetic
                table:{" "}
                <span data-testid="codon-usage-genetic-table">{CODON_GENETIC_TABLE_LABEL}</span>.
              </p>
              <div className="modal__row">
                <label className="modal__field">
                  <span>Reading frame</span>
                  <select
                    value={String(frame)}
                    onChange={(event) => {
                      setFrame(parseCodonFrame(event.target.value));
                    }}
                    data-testid="codon-usage-frame"
                  >
                    {CODON_FRAME_VALUES.map((value) => (
                      <option key={value} value={String(value)}>
                        {frameLabel(value)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {usagePending(outcome, result) && (
                <p className="modal__hint" aria-live="polite" data-testid="codon-usage-pending">
                  Reading codon usage…
                </p>
              )}

              {outcome !== null && !outcome.ok && (
                <p className="modal__error" role="alert" data-testid="codon-usage-error">
                  <span data-testid="codon-usage-error-code">{outcome.code}</span>:{" "}
                  {outcome.message}
                </p>
              )}

              <CodonUsageReport
                result={result}
                split={trailing.split}
                frame={frame}
                trailingFirst={trailing.first}
                trailingLast={trailing.last}
              />
            </>
          )}
        </div>
        <footer className="modal__footer">
          <button type="button" className="secondary-button" onClick={onClose}>
            Close
          </button>
        </footer>
      </section>
    </div>
  );
}
