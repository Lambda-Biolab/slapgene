import { useState, type JSX } from "react";
import type { MoleculeDocument, Topology } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import type { TopologyWriteResult } from "../document-store";
import {
  ORIGIN_ROTATION_UNAVAILABLE,
  TOPOLOGY_CHOICES,
  setTopologyOperation,
  topologyWarning,
  type TopologyWarning,
} from "../topology-model";

interface SetTopologyDialogProps {
  readonly document: MoleculeDocument | null;
  /** Submits the choice; the store decides the no-op and keeps the refusal. */
  readonly onSubmit: (choice: Topology) => TopologyWriteResult;
  readonly onClose: () => void;
}

function choiceLabel(choice: Topology): string {
  return choice === "circular" ? "Circular" : "Linear";
}

/** The warning a topology change would raise, or null with no document. */
function topologyWarningFor(
  document: MoleculeDocument | null,
  choice: Topology,
): TopologyWarning | null {
  if (document === null) return null;
  return topologyWarning(document.topology, choice);
}

/** True when the last submit was refused. */
function isRefused(error: TopologyWriteResult | null): boolean {
  return error !== null && !error.ok;
}

/** The two topology radio choices. */
function TopologyChoices({
  choice,
  onChoose,
}: {
  readonly choice: Topology;
  readonly onChoose: (option: Topology) => void;
}): JSX.Element {
  return (
    <>
      {TOPOLOGY_CHOICES.map((option) => (
        <label className="topology-choice__option" key={option}>
          <input
            type="radio"
            name="set-topology-choice"
            value={option}
            checked={choice === option}
            onChange={() => {
              onChoose(option);
            }}
            data-testid={`set-topology-${option}`}
          />
          <span>{choiceLabel(option)}</span>
        </label>
      ))}
    </>
  );
}

/** The caution/notice paragraph a pending change raises. */
function TopologyWarningLine({
  warning,
}: {
  readonly warning: TopologyWarning | null;
}): JSX.Element | null {
  if (warning === null) return null;
  return (
    <p
      className={
        warning.tone === "caution"
          ? "topology-warning topology-warning--caution"
          : "topology-warning"
      }
      data-testid="set-topology-warning"
      data-tone={warning.tone}
    >
      {warning.message}
    </p>
  );
}

/** The authority's refusal, keeping its own code ahead of the generic one. */
function TopologyErrorLine({
  error,
}: {
  readonly error: TopologyWriteResult | null;
}): JSX.Element | null {
  if (error === null || error.ok) return null;
  return (
    <p
      className="modal__error"
      role="alert"
      id="set-topology-error"
      data-testid="set-topology-error"
    >
      <span data-testid="set-topology-error-code">{error.refusal ?? error.code}</span>:{" "}
      {error.message}
    </p>
  );
}

/**
 * Set Topology dialog.
 *
 * The dialog is a choice plus the warning that belongs to that change. It never
 * decides the topology itself: Apply submits one `set-topology` command through
 * the store, a same-value choice submits nothing at all, and a refused change
 * (a circular document whose feature wraps the origin) keeps the authority's
 * named diagnostic visible instead of applying a partial edit. Origin rotation
 * is not implemented, so it is stated as unavailable rather than guessed at.
 */
export function SetTopologyDialog({
  document,
  onSubmit,
  onClose,
}: SetTopologyDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [choice, setChoice] = useState<Topology>(document?.topology ?? "linear");
  const [error, setError] = useState<TopologyWriteResult | null>(null);

  const warning = topologyWarningFor(document, choice);
  const operation = setTopologyOperation(choice);
  const refused = isRefused(error);

  const submit = (): void => {
    if (document === null) return;
    setError(null);
    const result = onSubmit(choice);
    if (!result.ok) {
      setError(result);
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
        aria-labelledby="set-topology-dialog-title"
        data-testid="set-topology-dialog"
      >
        <header className="modal__header">
          <h2 id="set-topology-dialog-title">Set Topology</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="set-topology-empty-state">
              Open a DNA document first. Topology is a property of the active core document, so the
              dialog never substitutes a sample sequence.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="set-topology-current">
                Current topology: {document.topology} ({document.name},{" "}
                {document.residues.length.toLocaleString("en-US")} bp, {document.features.length}{" "}
                feature
                {document.features.length === 1 ? "" : "s"}).
              </p>
              <fieldset
                className="topology-choice"
                aria-invalid={refused}
                aria-describedby={refused ? "set-topology-error" : undefined}
                data-testid="set-topology-choice"
              >
                <legend>New topology</legend>
                <TopologyChoices
                  choice={choice}
                  onChoose={(option) => {
                    setChoice(option);
                    setError(null);
                  }}
                />
              </fieldset>
              <TopologyWarningLine warning={warning} />
              <p className="modal__hint" data-testid="set-topology-origin-unavailable">
                {ORIGIN_ROTATION_UNAVAILABLE}
              </p>
              <p className="modal__hint" data-testid="set-topology-command">
                Apply submits one set-topology command: new topology {operation.topology}, origin{" "}
                {operation.origin === null ? "none (linear)" : String(operation.origin)}.
              </p>
              <TopologyErrorLine error={error} />
            </>
          )}
        </div>
        <div className="modal__footer">
          <button
            type="button"
            className="primary-button"
            onClick={submit}
            disabled={document === null}
            data-testid="set-topology-submit"
          >
            Apply Topology
          </button>
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}
