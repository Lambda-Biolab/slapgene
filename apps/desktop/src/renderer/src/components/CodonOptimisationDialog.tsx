import { useEffect, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";

import { useDialogFocus } from "../dialog-focus";
import {
  CODON_FRAME_VALUES,
  CODON_GENETIC_TABLE_LABEL,
  CODON_TARGETS,
  DEFAULT_CODON_FRAME,
  applyCodonOptimisation,
  codonScienceEngine,
  codonTrailingPositions,
  computeCodonOptimisation,
  describeCodonScope,
  formatCai,
  splitCodonFrame,
  visibleCodonOptimisation,
  type CodonApplyResult,
  type CodonFrame,
  type CodonOptimisationOutcome,
  type CodonOptimisationPlan,
  type CodonTarget,
} from "../codon-model";
import type { DocumentStore } from "../document-store";

interface CodonOptimisationDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  readonly store: DocumentStore;
  readonly onClose: () => void;
}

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

function isPending(
  outcome: CodonOptimisationOutcome | null,
  plan: CodonOptimisationPlan | null,
): boolean {
  if (outcome === null) return true;
  return outcome.ok && plan === null;
}

function canApplyNow(plan: CodonOptimisationPlan | null, applying: boolean): boolean {
  return plan !== null && plan.changed.length > 0 && !applying;
}

function trailingText(
  split: ReturnType<typeof splitCodonFrame>,
  frame: CodonFrame,
  first: number,
  last: number,
): string {
  const count = split.trailing.length;
  const bases = count === 1 ? "base" : "bases";
  const where = count === 1 ? "position" : "positions";
  const range = count === 1 ? "" : `–${String(last.toLocaleString("en-US"))}`;
  return (
    `Frame ${String(frame)} leaves ${String(count)} trailing ${bases} (${split.trailing}) at ` +
    `${where} ${String(first.toLocaleString("en-US"))}${range}. They are not codons; ` +
    "the replace keeps them unchanged."
  );
}

function CodonChangeTable({ plan }: { readonly plan: CodonOptimisationPlan }): JSX.Element {
  return (
    <div className="codon-table-scroll">
      <table className="codon-table" data-testid="codon-change-table">
        <caption>
          Codons that change when the {describeCodonScope(plan.scope)} is recoded with the{" "}
          {plan.tableName} table. Positions are 1-based first bases in the document.
        </caption>
        <thead>
          <tr>
            <th scope="col">Position</th>
            <th scope="col">From</th>
            <th scope="col">To</th>
            <th scope="col">Amino acid</th>
          </tr>
        </thead>
        <tbody>
          {plan.changed.map((row) => (
            <tr
              key={`${String(row.index)}-${row.from}`}
              data-testid="codon-change-row"
              data-position={row.position}
              data-from={row.from}
              data-to={row.to}
              data-amino-acid={row.aminoAcid}
            >
              <td>{row.position.toLocaleString("en-US")}</td>
              <td className="codon-table__codon">{row.from}</td>
              <td className="codon-table__codon">{row.to}</td>
              <td>{row.aminoAcid}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CodonOptimisationReport({
  plan,
  frame,
  applyError,
}: {
  readonly plan: CodonOptimisationPlan;
  readonly frame: CodonFrame;
  readonly applyError: CodonApplyResult | null;
}): JSX.Element {
  const split = splitCodonFrame(plan.scope.residues, frame);
  const trailing = codonTrailingPositions(plan.scope, split);
  return (
    <>
      <dl className="modal__report" data-testid="codon-optimisation-summary">
        <div>
          <dt>Changed codons</dt>
          <dd data-testid="codon-optimisation-changed" data-value={String(plan.changed.length)}>
            {String(plan.changed.length)}
          </dd>
        </div>
        <div>
          <dt>Optimised CAI (Sharp–Li)</dt>
          <dd data-testid="codon-optimisation-cai" data-value={String(plan.cai)}>
            {formatCai(plan.cai)}
          </dd>
        </div>
        <div>
          <dt>Codon table</dt>
          <dd data-testid="codon-optimisation-table-name">{plan.tableName}</dd>
        </div>
      </dl>
      <p
        className="modal__success"
        data-testid="codon-optimisation-invariant"
        data-protein={plan.protein}
      >
        The amino-acid sequence is preserved: {plan.protein} ({String(plan.protein.length)} residue
        {plan.protein.length === 1 ? "" : "s"}). The optimised DNA was translated again and matches
        this sequence exactly.
      </p>
      {split.trailing.length > 0 && (
        <p
          className="modal__hint"
          data-testid="codon-optimisation-trailing"
          data-count={split.trailing.length}
          data-bases={split.trailing}
        >
          {trailingText(split, frame, trailing?.first ?? 0, trailing?.last ?? 0)}
        </p>
      )}
      {plan.changed.length === 0 ? (
        <p className="modal__hint" data-testid="codon-optimisation-no-change">
          No codon changes under this table; the sequence already uses the preferred codon for every
          residue.
        </p>
      ) : (
        <CodonChangeTable plan={plan} />
      )}
      <p className="modal__hint" data-testid="codon-optimisation-apply-hint">
        Apply writes one core <code>replace</code> over {describeCodonScope(plan.scope)}. It is one
        revision, one History node and one undo.
      </p>
      {applyError !== null && !applyError.ok && (
        <p className="modal__error" role="alert" data-testid="codon-apply-error">
          <span data-testid="codon-apply-error-code">{applyError.code}</span>: {applyError.message}
        </p>
      )}
    </>
  );
}

/**
 * Codon optimisation over the active DNA document or one contiguous selection.
 *
 * The amino-acid sequence comes from the science's `translation`, the recoded
 * DNA from `codon-optimisation`, and the model re-translates that DNA and
 * refuses unless the protein is identical. Apply submits exactly one core
 * `replace` over the captured range, so it is one revision, one History node
 * and one undo; a refusal returns before a command exists.
 */
export function CodonOptimisationDialog({
  document,
  selection,
  store,
  onClose,
}: CodonOptimisationDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [openedSelection] = useState(selection);
  const [frame, setFrame] = useState<CodonFrame>(DEFAULT_CODON_FRAME);
  const [target, setTarget] = useState<CodonTarget>("uniform");
  const [outcome, setOutcome] = useState<CodonOptimisationOutcome | null>(null);
  const [applyError, setApplyError] = useState<CodonApplyResult | null>(null);
  const [applying, setApplying] = useState(false);

  const { documentId, documentResidues, documentMolecule, documentTopology, documentStrandedness } =
    documentFields(document);

  useEffect(() => {
    if (document === null) {
      setOutcome(null);
      return undefined;
    }
    let cancelled = false;
    setApplyError(null);
    setOutcome(null);
    void computeCodonOptimisation(codonScienceEngine(), {
      document,
      selection: openedSelection,
      frame,
      target,
    })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setOutcome({
          ok: false,
          scope: null,
          code: "codon.optimisation.failed",
          message:
            failure instanceof Error
              ? failure.message
              : "The codon optimisation calculation failed",
        });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the document is read through its content fields on purpose: re-running on the object identity would discard the dialog's state
  }, [
    documentId,
    documentMolecule,
    documentResidues,
    documentTopology,
    documentStrandedness,
    openedSelection,
    frame,
    target,
  ]);

  const plan = visibleCodonOptimisation(outcome, frame, target);
  const canApply = canApplyNow(plan, applying);

  const apply = async (): Promise<void> => {
    if (plan === null || !canApplyNow(plan, applying)) return;
    setApplying(true);
    try {
      const result = await applyCodonOptimisation(codonScienceEngine(), store, plan);
      if (result.ok) {
        onClose();
        return;
      }
      setApplyError(result);
    } catch (failure) {
      setApplyError({
        ok: false,
        code: "codon.apply-failed",
        message: failure instanceof Error ? failure.message : "The codon edit could not be applied",
      });
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="codon-optimisation-dialog-title"
        data-testid="codon-optimisation-dialog"
      >
        <header className="modal__header">
          <h2 id="codon-optimisation-dialog-title">Optimise Codons</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="codon-optimisation-empty-state">
              Open a DNA document first. The tool recodes the active document and never substitutes
              a sample sequence.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="codon-optimisation-document">
                Active document: {document.name}, {document.residues.length.toLocaleString("en-US")}{" "}
                bp, {document.molecule.toUpperCase()}, {document.topology}. Analysing{" "}
                {plan !== null ? describeCodonScope(plan.scope) : "the active scope"}. Genetic
                table:{" "}
                <span data-testid="codon-optimisation-genetic-table">
                  {CODON_GENETIC_TABLE_LABEL}
                </span>
                .
              </p>
              <div className="modal__row">
                <label className="modal__field">
                  <span>Reading frame</span>
                  <select
                    value={String(frame)}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      setFrame(next === 2 || next === 3 ? next : 1);
                    }}
                    data-testid="codon-optimisation-frame"
                  >
                    {CODON_FRAME_VALUES.map((value) => (
                      <option key={value} value={String(value)}>
                        Frame {String(value)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="modal__field">
                  <span>Codon usage table</span>
                  <select
                    value={target}
                    onChange={(event) => {
                      setTarget(event.target.value === "document" ? "document" : "uniform");
                    }}
                    data-testid="codon-optimisation-target"
                  >
                    {CODON_TARGETS.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {isPending(outcome, plan) && (
                <p
                  className="modal__hint"
                  aria-live="polite"
                  data-testid="codon-optimisation-pending"
                >
                  Recoding the amino-acid sequence…
                </p>
              )}

              {outcome !== null && !outcome.ok && (
                <p className="modal__error" role="alert" data-testid="codon-optimisation-error">
                  <span data-testid="codon-optimisation-error-code">{outcome.code}</span>:{" "}
                  {outcome.message}
                </p>
              )}

              {plan !== null && (
                <CodonOptimisationReport plan={plan} frame={frame} applyError={applyError} />
              )}
            </>
          )}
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
            data-testid="codon-apply"
          >
            Apply
          </button>
        </footer>
      </section>
    </div>
  );
}
