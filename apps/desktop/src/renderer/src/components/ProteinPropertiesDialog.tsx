import { useEffect, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import {
  computeProteinProperties,
  DEFAULT_PROTEIN_PH,
  describeProteinScope,
  formatPh,
  PROTEIN_PH_OPTIONS,
  proteinPropertiesScienceEngine,
  type ProteinCompositionRow,
  type ProteinPropertiesOutcome,
  type ProteinPropertiesReport,
  type ProteinPropertiesSuccess,
  type ProteinPropertyRow,
} from "../protein-properties-model";

interface ProteinPropertiesDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  readonly onClose: () => void;
}

/**
 * Read-only protein Properties view over the active document.
 *
 * It calls the in-process `protein-properties` science operation, which publishes
 * length, average and monoisotopic weight, extinction coefficient and A280,
 * isoelectric point, charge at the chosen pH and the amino-acid composition for
 * the whole protein and for one selection. This dialog chooses the pH, shows both
 * columns and formats that output: it never sums a mass, counts a residue,
 * bisects a pI or divides an extinction coefficient, and it submits no document
 * command, so revision, dirty state and History cannot change.
 */
interface DocumentFields {
  readonly documentId: string | null;
  readonly documentResidues: string;
  readonly documentMolecule: MoleculeDocument["molecule"] | null;
}

function documentFields(document: MoleculeDocument | null): DocumentFields {
  if (document === null) {
    return {
      documentId: null,
      documentResidues: "",
      documentMolecule: null,
    };
  }
  return {
    documentId: document.documentId,
    documentResidues: document.residues,
    documentMolecule: document.molecule,
  };
}

function nullableText(value: string | null, placeholder: string): string {
  return value ?? placeholder;
}

function propertySelectionRaw(row: ProteinPropertyRow): string | undefined {
  return row.selectionRaw === null ? undefined : String(row.selectionRaw);
}

function PropertyTableRow({ row }: { readonly row: ProteinPropertyRow }): JSX.Element {
  return (
    <tr
      key={row.id}
      data-testid={`protein-properties-row-${row.id}`}
      data-whole={String(row.wholeRaw)}
      data-selection={propertySelectionRaw(row)}
    >
      <th scope="row">{row.label}</th>
      <td data-testid={`protein-properties-${row.id}-whole`}>{row.whole}</td>
      <td data-testid={`protein-properties-${row.id}-selection`}>
        {nullableText(row.selection, "—")}
      </td>
    </tr>
  );
}

function CompositionTableRow({ row }: { readonly row: ProteinCompositionRow }): JSX.Element {
  return (
    <tr key={row.residue} data-testid={`protein-properties-composition-${row.residue}`}>
      <th scope="row">{row.residue}</th>
      <td>{row.code}</td>
      <td>{row.name}</td>
      <td>{row.wholeNumber}</td>
      <td>{row.wholePercent}</td>
      <td>{nullableText(row.selectionNumber, "—")}</td>
      <td>{nullableText(row.selectionPercent, "—")}</td>
    </tr>
  );
}

function PropertiesTables({ report }: { readonly report: ProteinPropertiesReport }): JSX.Element {
  return (
    <>
      <table className="protein-properties-table" data-testid="protein-properties-table">
        <caption>
          Whole protein and selection properties. Rounding happens here, once; the operation
          publishes full-precision values.
        </caption>
        <thead>
          <tr>
            <th scope="col">Property</th>
            <th scope="col">Whole protein</th>
            <th scope="col">Selection</th>
          </tr>
        </thead>
        <tbody>
          {report.properties.map((row) => (
            <PropertyTableRow key={row.id} row={row} />
          ))}
        </tbody>
      </table>

      <table
        className="protein-properties-composition"
        data-testid="protein-properties-composition"
      >
        <caption>Amino-acid composition of each column.</caption>
        <thead>
          <tr>
            <th scope="col" rowSpan={2}>
              Residue
            </th>
            <th scope="col" rowSpan={2}>
              Code
            </th>
            <th scope="col" rowSpan={2}>
              Amino acid
            </th>
            <th scope="colgroup" colSpan={2}>
              Whole protein
            </th>
            <th scope="colgroup" colSpan={2}>
              Selection
            </th>
          </tr>
          <tr>
            <th scope="col">Number</th>
            <th scope="col">Percent</th>
            <th scope="col">Number</th>
            <th scope="col">Percent</th>
          </tr>
        </thead>
        <tbody>
          {report.composition.map((row) => (
            <CompositionTableRow key={row.residue} row={row} />
          ))}
        </tbody>
      </table>
    </>
  );
}

function PropertiesResult({
  outcome,
  scopeText,
}: {
  readonly outcome: ProteinPropertiesSuccess;
  readonly scopeText: string | null;
}): JSX.Element {
  return (
    <>
      <p className="modal__hint" role="status" data-testid="protein-properties-scope-summary">
        Showing {scopeText}. Values are published by the in-process protein-properties operation;
        the table formats them and derives nothing.
      </p>
      {outcome.omittedReason === null ? null : (
        <p className="modal__hint" data-testid="protein-properties-selection-omitted">
          {outcome.omittedReason}
        </p>
      )}
      <PropertiesTables report={outcome.report} />
    </>
  );
}

export function ProteinPropertiesDialog({
  document,
  selection,
  onClose,
}: ProteinPropertiesDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  // Captured once: the workspace is inert behind the dialog, and a later
  // selection change must not silently re-scope an open Properties view.
  const [openedSelection] = useState(selection);
  const [ph, setPh] = useState(DEFAULT_PROTEIN_PH);
  const [outcome, setOutcome] = useState<ProteinPropertiesOutcome | null>(null);

  const { documentId, documentResidues, documentMolecule } = documentFields(document);

  useEffect(() => {
    if (documentId === null || documentMolecule === null) {
      setOutcome(null);
      return undefined;
    }
    let cancelled = false;
    void computeProteinProperties(proteinPropertiesScienceEngine(), {
      document: { residues: documentResidues, molecule: documentMolecule },
      selection: openedSelection,
      ph,
    })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setOutcome({
          ok: false,
          code: "protein-properties.failed",
          message: failure instanceof Error ? failure.message : "The protein properties failed",
        });
      });
    return () => {
      cancelled = true;
    };
    // `ph` re-queries the charge row; the content fields are what the operation
    // reads, so a selection-only refresh does not re-run it.
  }, [documentId, documentMolecule, documentResidues, openedSelection, ph]);

  const scopeText =
    outcome === null || !outcome.ok
      ? null
      : describeProteinScope({
          selection: outcome.selection,
          omittedReason: outcome.omittedReason,
        });

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="protein-properties-dialog-title"
        data-testid="protein-properties-dialog"
      >
        <header className="modal__header">
          <h2 id="protein-properties-dialog-title">Protein Properties</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="protein-properties-empty-state">
              Open a document first. The view calculates the active document and never substitutes a
              sample protein.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="protein-properties-document">
                Active document: {document.name}, {document.residues.length.toLocaleString("en-US")}{" "}
                residues, PROTEIN.
              </p>
              <div className="modal__row">
                <label className="modal__field">
                  <span>Charge at pH</span>
                  <select
                    value={String(ph)}
                    onChange={(event) => {
                      setPh(Number(event.target.value));
                    }}
                    data-testid="protein-properties-ph"
                  >
                    {PROTEIN_PH_OPTIONS.map((option) => (
                      <option key={option} value={String(option)}>
                        {formatPh(option)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {outcome === null && (
                <p
                  className="modal__hint"
                  aria-live="polite"
                  data-testid="protein-properties-pending"
                >
                  Calculating protein properties…
                </p>
              )}

              {outcome !== null && !outcome.ok && (
                <p
                  className="modal__error"
                  role="alert"
                  id="protein-properties-error"
                  data-testid="protein-properties-error"
                >
                  <span data-testid="protein-properties-error-code">{outcome.code}</span>:{" "}
                  {outcome.message}
                </p>
              )}

              {outcome !== null && outcome.ok && (
                <PropertiesResult outcome={outcome} scopeText={scopeText} />
              )}
            </>
          )}

          <div className="protein-properties-limits" data-testid="protein-properties-limits">
            <h3>Model and limits</h3>
            <ul>
              <li>
                The numbers come from the <code>protein-properties</code> science operation. Average
                and monoisotopic weights use Biopython&apos;s published amino-acid tables (residues
                plus one water). Extinction is 5500·W + 1490·Y + 125·cystines at 280 nm, and A280 of
                a 0.1 % solution is that coefficient divided by the average weight.
              </li>
              <li>
                The isoelectric point is the charge-zero pH from bisection over 0–14 with the
                Bjellqvist pKa set, including the first and last residue&apos;s terminal pKa. Charge
                uses the same set at the chosen pH; the value is never a rounded table entry.
              </li>
              <li>
                Amino-acid composition is the 20 standard residues; percent is of that column&apos;s
                own length. A residue outside the 20 standard amino acids (an IUPAC ambiguity code,
                selenocysteine, pyrrolysine or a stop) is refused by name instead of binned into a
                standard row or dropped from the denominator.
              </li>
              <li>
                A multi-range selection is not joined: only the whole-protein column is shown, and
                the reason is stated above. Coloring schemes and export (Properties, Amino Acid
                Composition, or both) are not in this slice.
              </li>
              <li>
                The view is read-only: it does not change the document, its revision, dirty state or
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
