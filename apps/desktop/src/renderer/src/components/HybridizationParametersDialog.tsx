/**
 * Document-level hybridization parameters.
 *
 * The policy is analysis input, so this dialog writes only the `.sdna`
 * project manifest field through the document store: no document command, no
 * revision bump and no History node. A document that is not an SlapGene project
 * says so instead of inventing a sidecar; the application-wide small/large
 * template policy remains the default.
 */
import { useState, type JSX } from "react";
import type { DocumentFormatId, HybridizationPolicy } from "../../../shared/ipc";
import { hybridizationPolicyEquals } from "../../../shared/hybridization";
import { hybridizationPolicyLine } from "../primer-edit-model";
import { useDialogFocus } from "../dialog-focus";
import { HybridizationPolicyEditor } from "./HybridizationPolicyControls";

interface HybridizationParametersDialogProps {
  /** The active document's length, shown so the default slot is unambiguous. */
  readonly documentLength: number;
  readonly formatId: DocumentFormatId;
  /** The application policy that applies to this template length. */
  readonly defaultPolicy: HybridizationPolicy;
  /** The stored project override, or null when the defaults apply. */
  readonly override: HybridizationPolicy | null;
  /** Persist the choice; null means "use the application defaults". */
  readonly onSave: (policy: HybridizationPolicy | null) => Promise<string | null>;
  readonly onClose: () => void;
}

/** True when the chosen scope would change what the document already stores. */
function selectionChanged(
  override: HybridizationPolicy | null,
  desired: HybridizationPolicy | null,
): boolean {
  if (desired === null) return override !== null;
  return override === null || !hybridizationPolicyEquals(desired, override);
}

/** Save is available only for a project document with a valid, changed policy. */
function canSaveSelection(input: {
  readonly projectStored: boolean;
  readonly saving: boolean;
  readonly policyError: string | null;
  readonly changed: boolean;
}): boolean {
  return input.projectStored && !input.saving && input.policyError === null && input.changed;
}

function ProjectRequiredNotice({
  projectStored,
}: {
  readonly projectStored: boolean;
}): JSX.Element | null {
  if (projectStored) return null;
  return (
    <p className="modal__hint" data-testid="hybridization-project-required">
      A per-document policy is stored in an SlapGene project. Save this document as a project first;
      other formats have no field for it.
    </p>
  );
}

function DialogError({
  message,
  testId,
}: {
  readonly message: string | null;
  readonly testId: string;
}): JSX.Element | null {
  if (message === null) return null;
  return (
    <p className="modal__error" role="alert" data-testid={testId}>
      {message}
    </p>
  );
}

export function HybridizationParametersDialog({
  documentLength,
  formatId,
  defaultPolicy,
  override,
  onSave,
  onClose,
}: HybridizationParametersDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [useDefaults, setUseDefaults] = useState(override === null);
  const [policy, setPolicy] = useState<HybridizationPolicy>(override ?? defaultPolicy);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const projectStored = formatId === "opengene-project";
  const policyError = Object.values(errors)[0] ?? null;
  const desired: HybridizationPolicy | null = useDefaults ? null : policy;
  const changed = selectionChanged(override, desired);
  const canSave = canSaveSelection({ projectStored, saving, policyError, changed });

  const setErrorFor = (id: string, message: string | null): void => {
    setErrors((current) => {
      const next = { ...current };
      if (message === null) delete next[id];
      else next[id] = message;
      return next;
    });
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    const failure = await onSave(desired);
    setSaving(false);
    if (failure !== null) {
      setError(failure);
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
        aria-labelledby="hybridization-parameters-title"
        data-testid="hybridization-parameters-dialog"
      >
        <header className="modal__header">
          <h2 id="hybridization-parameters-title">Hybridization Parameters</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint">
            {`This document is ${String(documentLength)} bases long. The application default is `}
            {hybridizationPolicyLine(defaultPolicy)}
          </p>
          <fieldset className="preference-row" data-testid="hybridization-scope">
            <legend className="preference-row__label">Scope</legend>
            <label>
              <input
                type="radio"
                name="hybridization-scope"
                checked={useDefaults}
                data-testid="hybridization-use-defaults"
                onChange={() => {
                  setUseDefaults(true);
                }}
              />
              <span> Use the application defaults</span>
            </label>
            <label>
              <input
                type="radio"
                name="hybridization-scope"
                checked={!useDefaults}
                data-testid="hybridization-override"
                onChange={() => {
                  setUseDefaults(false);
                }}
              />
              <span> Override for this document</span>
            </label>
          </fieldset>
          <ProjectRequiredNotice projectStored={projectStored} />
          {useDefaults ? null : (
            <HybridizationPolicyEditor
              title="This document"
              description="These values are stored in the project and used whenever this document is reopened."
              prefix="document-hybridization"
              policy={policy}
              onPolicy={setPolicy}
              onInvalid={setErrorFor}
            />
          )}
          <DialogError message={policyError} testId="hybridization-parameters-error" />
          <DialogError message={error} testId="hybridization-save-error" />
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canSave}
            data-testid="hybridization-save"
            onClick={() => {
              void save();
            }}
          >
            Save
          </button>
        </div>
      </section>
    </div>
  );
}
