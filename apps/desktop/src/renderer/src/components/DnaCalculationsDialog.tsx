import { useEffect, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import { sequenceContentOf } from "../document-content";
import {
  computeDnaCalculations,
  defaultDoubleStranded,
  describeCalculationWindow,
  dnaCalculationsScienceEngine,
  lengthUnit,
  strandednessToggleEnabled,
  type CalculationsReport,
  type CalculationsScope,
  type DnaCalculationsOutcome,
  type DnaCalculationsSuccess,
} from "../dna-calculations-model";

interface DnaCalculationsDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  readonly onClose: () => void;
}

function selectionSummary(selection: readonly Span[]): string {
  const ranges = selection
    .filter((span) => span.kind === "range" && span.end > span.start)
    .sort((left, right) => left.start - right.start);
  if (ranges.length === 0) return "no range selected";
  if (ranges.length === 1) {
    const range = ranges[0];
    return range === undefined
      ? "no range selected"
      : `range ${String(range.start + 1)}–${String(range.end)}`;
  }
  return `${String(ranges.length)} ranges selected`;
}

/**
 * Read-only DNA Calculations tool over the active document.
 *
 * It calls the existing in-process `dna-calculations` science operation, which
 * publishes length, base counts, GC, molecular weight and the A260/mass
 * conversions. This dialog only chooses the scope and formats that output: it
 * never recomputes a count, mass or conversion, and it submits no document
 * command, so revision, dirty state and History cannot change.
 */
interface DocumentFields {
  readonly documentId: string | null;
  readonly documentResidues: string;
  readonly documentMolecule: MoleculeDocument["molecule"] | null;
  readonly documentTopology: MoleculeDocument["topology"] | null;
  readonly documentStrandedness: MoleculeDocument["strandedness"] | null;
}

function documentFields(document: MoleculeDocument | null): DocumentFields {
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

function doubleStrandedChecked(enabled: boolean, doubleStranded: boolean): boolean {
  return enabled && doubleStranded;
}

function toggleEnabledFor(document: MoleculeDocument | null): boolean {
  return document !== null && strandednessToggleEnabled(document);
}

function isNoSelectionRefusal(outcome: DnaCalculationsOutcome | null): boolean {
  return outcome !== null && !outcome.ok && outcome.code === "calculations.no-selection";
}

function pendingScopeText(scope: CalculationsScope): string {
  return scope === "selection" ? "the selection" : "the whole molecule";
}

/** The mass row's unavailable marker and title, when the model had no value. */
function rawValue(raw: number | null): string | undefined {
  return raw === null ? undefined : String(raw);
}

function unavailableClass(raw: number | null): string | undefined {
  return raw === null ? "dna-calculations-table__unavailable" : undefined;
}

function CalculationsTable({ report }: { readonly report: CalculationsReport }): JSX.Element {
  return (
    <>
      <table className="dna-calculations-table" data-testid="dna-calculations-table">
        <caption>
          Values published by the in-process dna-calculations operation; the table formats them and
          derives nothing.
        </caption>
        <tbody>
          {report.rows.map((row) => (
            <tr
              key={row.id}
              data-testid={`dna-calculations-${row.id}`}
              data-value={rawValue(row.raw)}
              data-unavailable={row.raw === null ? "true" : undefined}
              className={unavailableClass(row.raw)}
            >
              <th scope="row">{row.label}</th>
              <td>{row.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {report.molecularWeightAvailable ? null : (
        <p className="modal__hint" role="status" data-testid="dna-calculations-mass-unavailable">
          Unavailable: {report.unavailableReason}
        </p>
      )}
    </>
  );
}

function CalculationsResult({
  outcome,
  document,
}: {
  readonly outcome: DnaCalculationsSuccess;
  readonly document: MoleculeDocument;
}): JSX.Element {
  return (
    <>
      <p className="modal__hint" role="status" data-testid="dna-calculations-scope-summary">
        Calculating {describeCalculationWindow(outcome.window)} (
        {outcome.window.residues.length.toLocaleString("en-US")}{" "}
        {lengthUnit(document.molecule, outcome.parameters.doubleStranded)}),{" "}
        {outcome.parameters.doubleStranded ? "double-stranded" : "single-stranded"},{" "}
        {outcome.parameters.circular ? "circular" : "linear"}.
        {outcome.window.source === "selection"
          ? " A selection is calculated as a linear sub-range: it has two free ends."
          : ""}
      </p>
      <CalculationsTable report={outcome.report} />
    </>
  );
}

export function DnaCalculationsDialog({
  document,
  selection,
  onClose,
}: DnaCalculationsDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  // Captured once: the workspace is inert behind the dialog, and a later
  // selection change must not silently re-scope an open calculation.
  const [openedSelection] = useState(selection);
  const [scope, setScope] = useState<CalculationsScope>("molecule");
  const [doubleStranded, setDoubleStranded] = useState(() =>
    document === null ? true : defaultDoubleStranded(document),
  );
  const [outcome, setOutcome] = useState<DnaCalculationsOutcome | null>(null);

  const { documentId, documentResidues, documentMolecule, documentTopology, documentStrandedness } =
    documentFields(document);
  const toggleEnabled = toggleEnabledFor(document);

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
    void computeDnaCalculations(dnaCalculationsScienceEngine(), {
      document: content,
      selection: openedSelection,
      scope,
      doubleStranded,
    })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setOutcome({
          ok: false,
          code: "dna-calculations.failed",
          message: failure instanceof Error ? failure.message : "The DNA calculations failed",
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
    doubleStranded,
    openedSelection,
    scope,
  ]);

  const selectionText = selectionSummary(openedSelection);
  const noSelection = isNoSelectionRefusal(outcome);

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dna-calculations-dialog-title"
        data-testid="dna-calculations-dialog"
      >
        <header className="modal__header">
          <h2 id="dna-calculations-dialog-title">DNA Calculations</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="dna-calculations-empty-state">
              Open a document first. The tool calculates the active document and never substitutes a
              sample sequence.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="dna-calculations-document">
                Active document: {document.name}, {document.residues.length.toLocaleString("en-US")}{" "}
                bases, {document.molecule.toUpperCase()}, {document.topology}. Current selection:{" "}
                {selectionText}.
              </p>
              <div className="modal__row">
                <fieldset className="dna-calculations-scope" data-testid="dna-calculations-scope">
                  <legend>Scope</legend>
                  <label className="dna-calculations-scope__choice">
                    <input
                      type="radio"
                      name="dna-calculations-scope"
                      value="molecule"
                      checked={scope === "molecule"}
                      onChange={() => {
                        setScope("molecule");
                      }}
                      data-testid="dna-calculations-scope-molecule"
                    />
                    <span>Whole molecule</span>
                  </label>
                  <label className="dna-calculations-scope__choice">
                    <input
                      type="radio"
                      name="dna-calculations-scope"
                      value="selection"
                      checked={scope === "selection"}
                      aria-invalid={noSelection}
                      aria-describedby={noSelection ? "dna-calculations-error" : undefined}
                      onChange={() => {
                        setScope("selection");
                      }}
                      data-testid="dna-calculations-scope-selection"
                    />
                    <span>Selection</span>
                  </label>
                </fieldset>
                <label className="orf-toggle">
                  <input
                    type="checkbox"
                    checked={doubleStrandedChecked(toggleEnabled, doubleStranded)}
                    disabled={!toggleEnabled}
                    aria-describedby={
                      documentMolecule === "rna"
                        ? "dna-calculations-strandedness-reason"
                        : undefined
                    }
                    onChange={(event) => {
                      setDoubleStranded(event.target.checked);
                    }}
                    data-testid="dna-calculations-double-stranded"
                  />
                  <span>Double-stranded</span>
                </label>
              </div>
              {documentMolecule === "rna" ? (
                <p
                  className="modal__hint"
                  id="dna-calculations-strandedness-reason"
                  data-testid="dna-calculations-strandedness-reason"
                >
                  RNA is single-stranded: the mass model and the A260 unit treat RNA as one strand,
                  so the toggle is fixed off.
                </p>
              ) : null}

              {outcome === null && (
                <p
                  className="modal__hint"
                  aria-live="polite"
                  data-testid="dna-calculations-pending"
                >
                  Calculating {pendingScopeText(scope)}…
                </p>
              )}

              {outcome !== null && !outcome.ok && (
                <p
                  className="modal__error"
                  role="alert"
                  id="dna-calculations-error"
                  data-testid="dna-calculations-error"
                >
                  <span data-testid="dna-calculations-error-code">{outcome.code}</span>:{" "}
                  {outcome.message}
                </p>
              )}

              {outcome !== null && outcome.ok && (
                <CalculationsResult outcome={outcome} document={document} />
              )}
            </>
          )}

          <div className="dna-calculations-unavailable" data-testid="dna-calculations-unavailable">
            <h3>Model and limits</h3>
            <ul>
              <li>
                The numbers come from the <code>dna-calculations</code> science operation, a
                differential match of the legacy residue-mass model (0.0 Da against Biopython). This
                dialog does not reimplement a count, mass, conversion or A260 constant.
              </li>
              <li>
                A zero molecular weight is the legacy statement for an IUPAC ambiguity code with no
                exact residue mass. It is shown as Unavailable with that reason, never as{" "}
                <code>0 Da</code>.
              </li>
              <li>
                No editing, no export (text, table or image) and no concentration calculator (ng to
                molecules, ng/µl to nM) in this slice. The legacy dialog&apos;s two interactive
                calculators are absent here, as is saving the report.
              </li>
              <li>
                Protein documents are refused by name. RNA is always single-stranded, and a
                selection is always a linear sub-range.
              </li>
              <li>
                Calculating is read-only: it does not change the document, its revision, dirty state
                or History.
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
