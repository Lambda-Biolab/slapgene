/**
 * Golden Gate Settings dialog.
 *
 * Compact modal for the nine supported Type IIS Golden Gate enzymes: a
 * checkbox per supported enzyme, a default-enzyme select limited to the
 * enabled set, the choose-set-when-simulating preference, and reset/cancel/save.
 * The draft is validated before saving: an empty enabled set or a default
 * enzyme outside it is shown as a named refusal and keeps Save disabled. Save
 * writes through the shell's existing settings update path; Cancel changes
 * nothing and closes the dialog.
 */
import { useEffect, useState, type JSX } from "react";
import {
  DEFAULT_GOLDEN_GATE_SETTINGS,
  GOLDEN_GATE_SETTINGS_ENZYME_NAMES,
  goldenGateSettingsEqual,
  goldenGateSettingsProblem,
  type GoldenGateEnzymeName,
  type GoldenGateSettings,
} from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import "./golden-gate-settings-dialog.css";

interface GoldenGateSettingsDialogProps {
  readonly settings: GoldenGateSettings;
  readonly onSave: (settings: GoldenGateSettings) => Promise<string | null>;
  readonly onClose: () => void;
}

function withEnzymeEnabled(
  current: GoldenGateSettings,
  enzyme: GoldenGateEnzymeName,
  enabled: boolean,
): GoldenGateSettings {
  const selected = new Set(current.enabledEnzymes);
  if (enabled) selected.add(enzyme);
  else selected.delete(enzyme);
  return {
    ...current,
    enabledEnzymes: GOLDEN_GATE_SETTINGS_ENZYME_NAMES.filter((name) => selected.has(name)),
  };
}

function saveBlockReason(problem: string | null, unchanged: boolean): string {
  if (problem !== null) return "Resolve the highlighted problem before saving.";
  return unchanged ? "No changes to save." : "Save writes these Golden Gate settings.";
}

function ProblemLine({ problem }: { readonly problem: string | null }): JSX.Element | null {
  if (problem === null) return null;
  return (
    <p
      className="modal__error"
      role="alert"
      id="golden-gate-settings-error"
      data-testid="golden-gate-settings-error"
    >
      {problem}
    </p>
  );
}

function SaveErrorLine({ error }: { readonly error: string | null }): JSX.Element | null {
  if (error === null) return null;
  return (
    <p className="modal__error" role="alert" data-testid="golden-gate-settings-save-error">
      {error}
    </p>
  );
}

export function GoldenGateSettingsDialog({
  settings,
  onSave,
  onClose,
}: GoldenGateSettingsDialogProps): JSX.Element {
  const [draft, setDraft] = useState<GoldenGateSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const dialogRef = useDialogFocus(onClose);

  useEffect(() => {
    setDraft(settings);
    setSaveError(null);
  }, [settings]);

  const problem = goldenGateSettingsProblem(draft);
  const unchanged = goldenGateSettingsEqual(draft, settings);
  const atDefaults = goldenGateSettingsEqual(draft, DEFAULT_GOLDEN_GATE_SETTINGS);
  const canSave = !saving && problem === null && !unchanged;
  const saveReason = saveBlockReason(problem, unchanged);
  const enabledSet = new Set(draft.enabledEnzymes);
  const problemDescription = problem === null ? undefined : "golden-gate-settings-error";

  const save = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    const failure = await onSave(draft);
    setSaving(false);
    if (failure !== null) {
      setSaveError(failure);
      return;
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal golden-gate-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="golden-gate-settings-dialog-title"
        data-testid="golden-gate-settings-dialog"
      >
        <header className="modal__header">
          <h2 id="golden-gate-settings-dialog-title">Golden Gate Settings</h2>
          <button
            type="button"
            className="link-button"
            onClick={onClose}
            data-testid="golden-gate-settings-close"
          >
            Close
          </button>
        </header>
        <div className="modal__body golden-gate-settings-dialog__body">
          <p className="modal__hint">
            Choose from the nine supported Type IIS enzymes for Golden Gate Assembly. These
            preferences are stored in application settings.
          </p>
          <fieldset
            className="golden-gate-settings-dialog__enzymes"
            aria-describedby={problemDescription}
            data-testid="golden-gate-settings-enzymes"
          >
            <legend>Supported Golden Gate enzymes</legend>
            {GOLDEN_GATE_SETTINGS_ENZYME_NAMES.map((name) => (
              <label key={name} className="golden-gate-settings-dialog__enzyme">
                <input
                  type="checkbox"
                  checked={enabledSet.has(name)}
                  disabled={saving}
                  onChange={(event) => {
                    setDraft((current) => withEnzymeEnabled(current, name, event.target.checked));
                    setSaveError(null);
                  }}
                  data-testid={`golden-gate-settings-enzyme-${name}`}
                />
                <span>{name}</span>
              </label>
            ))}
          </fieldset>
          <label className="modal__field golden-gate-settings-dialog__default">
            <span>Default Golden Gate enzyme</span>
            <select
              value={draft.defaultEnzyme}
              disabled={saving || draft.enabledEnzymes.length === 0}
              onChange={(event) => {
                setDraft((current) => ({
                  ...current,
                  defaultEnzyme: event.target.value as GoldenGateEnzymeName,
                }));
                setSaveError(null);
              }}
              data-testid="golden-gate-settings-default-enzyme"
              aria-describedby={problemDescription}
            >
              {GOLDEN_GATE_SETTINGS_ENZYME_NAMES.map((name) => (
                <option key={name} value={name} disabled={!enabledSet.has(name)}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="golden-gate-settings-dialog__choice">
            <input
              type="checkbox"
              checked={draft.chooseSetWhenSimulating}
              disabled={saving}
              onChange={(event) => {
                setDraft((current) => ({
                  ...current,
                  chooseSetWhenSimulating: event.target.checked,
                }));
                setSaveError(null);
              }}
              data-testid="golden-gate-settings-choose-set"
            />
            <span>Choose the enabled set when simulating Golden Gate Assembly</span>
          </label>
          <ProblemLine problem={problem} />
          <SaveErrorLine error={saveError} />
          <p
            className="modal__hint golden-gate-settings-dialog__status"
            data-testid="golden-gate-settings-status"
            id="golden-gate-settings-status"
          >
            {saveReason}
          </p>
        </div>
        <div className="modal__footer">
          <button
            type="button"
            className="link-button"
            disabled={saving || atDefaults}
            title={
              atDefaults
                ? "The settings are already at their defaults"
                : "Reset to all nine enzymes, BsaI and choose-set checked"
            }
            onClick={() => {
              setDraft(DEFAULT_GOLDEN_GATE_SETTINGS);
              setSaveError(null);
            }}
            data-testid="golden-gate-settings-reset"
          >
            Reset Defaults
          </button>
          <button
            type="button"
            className="link-button"
            disabled={saving}
            onClick={onClose}
            data-testid="golden-gate-settings-cancel"
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canSave}
            aria-describedby="golden-gate-settings-status"
            onClick={() => {
              void save();
            }}
            data-testid="golden-gate-settings-save"
          >
            Save
          </button>
        </div>
      </section>
    </div>
  );
}
