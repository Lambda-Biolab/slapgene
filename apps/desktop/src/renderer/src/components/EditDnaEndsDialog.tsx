import { useState, type JSX } from "react";
import type { MoleculeDocument } from "@slapgene/core";

import { useDialogFocus } from "../dialog-focus";
import type { DnaEndsWriteResult } from "../document-store";
import {
  DNA_ENDS_PREVIEW_BASES,
  parseTrimCount,
  planDnaEnds,
  type DnaEndsDraft,
  type DnaEndsPlan,
} from "../dna-ends-model";

interface EditDnaEndsDialogProps {
  readonly document: MoleculeDocument | null;
  readonly busy: boolean;
  /** Submits one `compound` command; a no-op must not reach the authority. */
  readonly onSubmit: (draft: DnaEndsDraft) => DnaEndsWriteResult;
  readonly onClose: () => void;
}

/** The field a plan refusal names, so only the offending control is marked. */
type RefusalField = "trim-5" | "trim-3" | "trim-both" | "add-5" | "add-3";

function refusalFieldOf(plan: DnaEndsPlan): RefusalField | null {
  if (plan.ok) return null;
  if (plan.code === "dna-ends.invalid-trim") {
    return plan.message.includes("3'") ? "trim-3" : "trim-5";
  }
  if (plan.code === "dna-ends.trim-exceeds-sequence") return "trim-both";
  if (plan.code === "dna-ends.invalid-addition") {
    return plan.message.includes("3'") ? "add-3" : "add-5";
  }
  return null;
}

function annotationSummary(preview: {
  readonly clippedFeatures: number;
  readonly droppedFeatures: number;
  readonly droppedTranslations: number;
}): string {
  const parts: string[] = [];
  if (preview.clippedFeatures > 0) {
    parts.push(
      `${String(preview.clippedFeatures)} feature${preview.clippedFeatures === 1 ? "" : "s"} clipped to the surviving residues`,
    );
  }
  if (preview.droppedFeatures > 0) {
    parts.push(
      `${String(preview.droppedFeatures)} feature${preview.droppedFeatures === 1 ? "" : "s"} dropped`,
    );
  }
  if (preview.droppedTranslations > 0) {
    parts.push(
      `${String(preview.droppedTranslations)} translation${preview.droppedTranslations === 1 ? "" : "s"} dropped`,
    );
  }
  return parts.length === 0
    ? "No feature or translation is touched by this edit."
    : `Core reports: ${parts.join(", ")}.`;
}

/** True when Apply would submit a real change: not busy, valid and changed. */
function endsCanApply(busy: boolean, plan: DnaEndsPlan): boolean {
  return !busy && plan.ok && plan.changed;
}

/** Which control a plan refusal marks invalid. */
interface RefusedFields {
  readonly trim5: boolean;
  readonly trim3: boolean;
  readonly add5: boolean;
  readonly add3: boolean;
}

/** The invalid flags for the four controls, from the refused field. */
function refusedFields(plan: DnaEndsPlan): RefusedFields {
  const field = refusalFieldOf(plan);
  const both = field === "trim-both";
  return {
    trim5: both || field === "trim-5",
    trim3: both || field === "trim-3",
    add5: field === "add-5",
    add3: field === "add-3",
  };
}

/** The preview of a valid plan: length, end bases, annotations and the no-op note. */
function EndsPreview({
  plan,
}: {
  readonly plan: Extract<DnaEndsPlan, { readonly ok: true }>;
}): JSX.Element {
  return (
    <>
      <p className="modal__hint" aria-live="polite" data-testid="dna-ends-preview-length">
        Result: {plan.preview.length.toLocaleString("en-US")} bp after trimming{" "}
        {String(plan.preview.trimmed)} and adding {String(plan.preview.added)} base
        {plan.preview.added === 1 ? "" : "s"}
      </p>
      <div className="modal__row">
        <div className="modal__field">
          <span>First {String(DNA_ENDS_PREVIEW_BASES)} bases</span>
          <code data-testid="dna-ends-preview-first">{plan.preview.firstBases}</code>
        </div>
        <div className="modal__field">
          <span>Last {String(DNA_ENDS_PREVIEW_BASES)} bases</span>
          <code data-testid="dna-ends-preview-last">{plan.preview.lastBases}</code>
        </div>
      </div>
      <p className="modal__hint" data-testid="dna-ends-preview-annotations">
        {annotationSummary(plan.preview)}
      </p>
      {!plan.changed && (
        <p className="modal__hint" data-testid="dna-ends-unchanged">
          Nothing would change, so Apply is disabled and no History node would be added.
        </p>
      )}
    </>
  );
}

/**
 * Edit the ends of a linear DNA molecule: trim bases from either end and add
 * bases to either end.
 *
 * The dialog owns no splice arithmetic. Each change goes through
 * `planDnaEnds`, which validates the four fields, builds the one `compound`
 * command Apply will submit, and previews the result by running that command's
 * own edits through core, so the resulting length, the quoted bases and the
 * clipped/dropped annotation counts are core's output. Apply is disabled when
 * the draft changes nothing or the document is circular, and the store refuses
 * the same cases independently.
 */
export function EditDnaEndsDialog({
  document,
  busy,
  onSubmit,
  onClose,
}: EditDnaEndsDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [trim5Text, setTrim5Text] = useState("");
  const [trim3Text, setTrim3Text] = useState("");
  const [add5, setAdd5] = useState("");
  const [add3, setAdd3] = useState("");
  const [error, setError] = useState<string | null>(null);

  const draft: DnaEndsDraft = {
    trim5: parseTrimCount(trim5Text),
    trim3: parseTrimCount(trim3Text),
    add5,
    add3,
  };
  const plan = planDnaEnds(document, draft);
  const canApply = endsCanApply(busy, plan);
  const refused = refusedFields(plan);
  const trim5Refused = refused.trim5;
  const trim3Refused = refused.trim3;
  const add5Refused = refused.add5;
  const add3Refused = refused.add3;

  const submit = (): void => {
    if (!canApply) return;
    setError(null);
    const result = onSubmit(draft);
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
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dna-ends-dialog-title"
        data-testid="dna-ends-dialog"
      >
        <header className="modal__header">
          <h2 id="dna-ends-dialog-title">Edit DNA Ends</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="dna-ends-empty-state">
              Open a DNA document first. This dialog trims and extends the two ends of a linear
              molecule; it never substitutes a sample sequence.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="dna-ends-document">
                {document.name}, {document.residues.length.toLocaleString("en-US")} bp,{" "}
                {document.molecule.toUpperCase()}, {document.topology}
              </p>
              <div className="modal__row">
                <label className="modal__field">
                  <span>Trim from 5′ end (bases)</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={trim5Text}
                    aria-invalid={trim5Refused}
                    aria-describedby={trim5Refused ? "dna-ends-refusal" : undefined}
                    onChange={(event) => {
                      setTrim5Text(event.target.value);
                    }}
                    data-testid="dna-ends-trim-5"
                  />
                </label>
                <label className="modal__field">
                  <span>Trim from 3′ end (bases)</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={trim3Text}
                    aria-invalid={trim3Refused}
                    aria-describedby={trim3Refused ? "dna-ends-refusal" : undefined}
                    onChange={(event) => {
                      setTrim3Text(event.target.value);
                    }}
                    data-testid="dna-ends-trim-3"
                  />
                </label>
              </div>
              <div className="modal__row">
                <label className="modal__field">
                  <span>Add to 5′ end</span>
                  <input
                    spellCheck={false}
                    value={add5}
                    aria-invalid={add5Refused}
                    aria-describedby={
                      add5Refused ? "dna-ends-alphabet dna-ends-refusal" : "dna-ends-alphabet"
                    }
                    onChange={(event) => {
                      setAdd5(event.target.value);
                    }}
                    data-testid="dna-ends-add-5"
                  />
                </label>
                <label className="modal__field">
                  <span>Add to 3′ end</span>
                  <input
                    spellCheck={false}
                    value={add3}
                    aria-invalid={add3Refused}
                    aria-describedby={
                      add3Refused ? "dna-ends-alphabet dna-ends-refusal" : "dna-ends-alphabet"
                    }
                    onChange={(event) => {
                      setAdd3(event.target.value);
                    }}
                    data-testid="dna-ends-add-3"
                  />
                </label>
              </div>
              <p className="modal__hint" id="dna-ends-alphabet" data-testid="dna-ends-alphabet">
                Additions accept ACGT and the IUPAC ambiguity codes ACGTRYSWKMBDHVN. Whitespace is
                removed and lower case is read as upper case.
              </p>

              {!plan.ok ? (
                <p
                  className="modal__error"
                  role="alert"
                  id="dna-ends-refusal"
                  data-testid="dna-ends-refusal"
                >
                  <span data-testid="dna-ends-error-code">{plan.code}</span>
                  {": "}
                  {plan.message}
                </p>
              ) : (
                <EndsPreview plan={plan} />
              )}

              <p className="modal__hint" data-testid="dna-ends-rule">
                Trim runs before add. Apply submits one compound command of deletes then inserts, so
                it is one History node and one undo. A feature or translation wholly inside the
                retained body shifts by the net change; one that crosses a trimmed boundary is
                clipped to the surviving residues and one that loses every residue is removed, by
                core&apos;s editing rule rather than by this dialog. Additions do not extend an
                existing feature.
              </p>

              {error !== null && (
                <p className="modal__error" role="alert" data-testid="dna-ends-submit-error">
                  {error}
                </p>
              )}
            </>
          )}
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canApply}
            onClick={submit}
            data-testid="dna-ends-apply"
          >
            Apply
          </button>
        </div>
      </section>
    </div>
  );
}
