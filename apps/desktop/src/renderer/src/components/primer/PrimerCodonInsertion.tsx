/**
 * The Codon insertion tool: amino acid, codon and orientation.
 *
 * The lists are derived from `@slapgene/science` codon tables through the pure
 * helpers in `primer-insertion-catalog`. The dialog uses the standard table, as
 * SnapGene's compact card does; the component still accepts another table for
 * callers that need one. Choosing a residue resets the codon to that residue's
 * first, so Insert can never submit a stale pair. The component is
 * presentational: it owns only its transient widget state and hands the caller
 * one `PrimerInsertion`.
 */
import { useId, useState, type JSX } from "react";

import type { PrimerInsertion } from "./primer-contracts";
import {
  codonInsertion,
  primerAminoAcids,
  primerCodonOptions,
  primerCodonTables,
} from "./primer-insertion-catalog";
import { InsertionActions, InsertionError, InsertionToggle } from "./PrimerInsertionParts";
import "./primer-insertion.css";

const DEFAULT_TABLE_ID = 1;

/** The first offered residue and codon for a table, or empty when it codes none. */
function firstChoice(tableId: number): { readonly residue: string; readonly codon: string } {
  const residue = primerAminoAcids(tableId)[0]?.residue ?? "";
  return { residue, codon: primerCodonOptions(tableId, residue)[0]?.codon ?? "" };
}

interface PrimerCodonInsertionProps {
  /** Genetic code the tool opens with; `1` when omitted. */
  readonly defaultTableId?: number;
  readonly disabled?: boolean;
  /** Receives the composed insertion; the caller applies it to the draft. */
  readonly onInsert: (insertion: PrimerInsertion) => void;
}

/**
 * One codon, always for the residue and table currently shown.
 *
 * `onInsert` receives bases in the orientation the user chose; the dialog's
 * draft reducer decides where they replace the selection and creates the
 * annotation. Nothing here touches a document, the store or the engine.
 */
export function PrimerCodonInsertion({
  defaultTableId = DEFAULT_TABLE_ID,
  disabled = false,
  onInsert,
}: PrimerCodonInsertionProps): JSX.Element {
  const initial = firstChoice(defaultTableId);
  const [aminoAcid, setAminoAcid] = useState(initial.residue);
  const [codon, setCodon] = useState(initial.codon);
  const [reverseComplemented, setReverseComplemented] = useState(false);
  const errorId = `${useId()}-error`;

  const aminoAcids = primerAminoAcids(defaultTableId);
  const codons = primerCodonOptions(defaultTableId, aminoAcid);
  const resolution = codonInsertion({
    tableId: defaultTableId,
    aminoAcid,
    codon,
    reverseComplemented,
  });
  const describedBy = resolution.ok ? undefined : errorId;
  const tableName =
    primerCodonTables().find((table) => table.id === defaultTableId)?.name ?? "Unknown table";

  const chooseAminoAcid = (nextResidue: string): void => {
    setAminoAcid(nextResidue);
    setCodon(primerCodonOptions(defaultTableId, nextResidue)[0]?.codon ?? "");
  };

  return (
    <div
      className="primer-insertion"
      data-testid="primer-codon-insertion"
      data-genetic-code={tableName}
    >
      <div className="primer-insertion__row">
        <select
          value={aminoAcid}
          aria-label="Amino acid"
          aria-invalid={!resolution.ok}
          aria-describedby={describedBy}
          data-testid="primer-codon-amino-acid"
          onChange={(event) => {
            chooseAminoAcid(event.target.value);
          }}
        >
          {aminoAcids.map((option) => (
            <option key={option.residue} value={option.residue}>
              {option.code}
            </option>
          ))}
          {aminoAcids.length === 0 ? <option value="">No amino acid</option> : null}
        </select>
        <select
          value={codon}
          aria-label="Codon"
          aria-invalid={!resolution.ok}
          aria-describedby={describedBy}
          data-testid="primer-codon-codon"
          onChange={(event) => {
            setCodon(event.target.value);
          }}
        >
          {codons.map((option) => (
            <option key={option.codon} value={option.codon}>
              {option.codon}
            </option>
          ))}
          {codons.length === 0 ? <option value="">No codon</option> : null}
        </select>
      </div>

      <InsertionError id={errorId} testId="primer-codon-error" resolution={resolution} />

      <div className="primer-insertion__footer">
        <InsertionToggle
          checked={reverseComplemented}
          testId="primer-codon-reverse-complement"
          onChange={setReverseComplemented}
        />
        <InsertionActions
          disabled={disabled}
          resolution={resolution}
          testId="primer-codon-insert"
          onInsert={onInsert}
        />
      </div>
    </div>
  );
}
