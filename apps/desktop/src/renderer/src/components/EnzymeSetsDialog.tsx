import { useState, type JSX } from "react";

import type { EnzymeSetEntry } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import { applyEnzymeSet, normaliseEnzymeSelection } from "../enzyme-model";
import {
  BUILT_IN_ENZYME_SETS,
  ENZYME_SET_LIMITS,
  enzymeSetExportFile,
  importEnzymeSetFile,
  removeEnzymeSet,
  renameEnzymeSet,
  validateEnzymeSet,
} from "../enzyme-set-model";

/** A set file the shell has already read; import parsing stays in the model. */
export interface EnzymeSetImportSource {
  readonly fileName: string;
  readonly text: string;
}

/** A refusal from the shell's import channel; `null` from the callback is cancel. */
export interface EnzymeSetImportFailure {
  readonly error: string;
}

export type EnzymeSetImportOutcome = EnzymeSetImportSource | EnzymeSetImportFailure;

interface EnzymeSetsDialogProps {
  /** The session's current enzyme selection, the source for a new set. */
  readonly selected: readonly string[];
  readonly savedSets: readonly EnzymeSetEntry[];
  readonly onSaveSets: (sets: readonly EnzymeSetEntry[]) => Promise<string | null>;
  /** Apply a set to the session; the shell owns the state. */
  readonly onApplySet: (enzymes: readonly string[]) => void;
  /** Write one exported set through the shell's save channel. */
  readonly onExportSet: (fileName: string, text: string) => Promise<string | null>;
  /** Read one set file through the shell's open channel; null is cancel. */
  readonly onImportSets: () => Promise<EnzymeSetImportOutcome | null>;
  readonly onClose: () => void;
}

/**
 * Manage Enzyme Sets over the bundled list and the saved settings sets.
 *
 * The dialog computes nothing about enzymes: every count, validation, rename,
 * export line and import parse comes from `enzyme-set-model.ts`, which derives
 * from the one science catalog. Export and import go back through the shell so
 * this component never touches a path or the filesystem.
 */
export function EnzymeSetsDialog({
  selected,
  savedSets,
  onSaveSets,
  onApplySet,
  onExportSet,
  onImportSets,
  onClose,
}: EnzymeSetsDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [name, setName] = useState("");
  const [selectedSaved, setSelectedSaved] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = normaliseEnzymeSelection(selected);

  const persist = async (sets: readonly EnzymeSetEntry[], message: string): Promise<boolean> => {
    setBusy(true);
    const failure = await onSaveSets(sets);
    setBusy(false);
    if (failure !== null) {
      setError(failure);
      setStatus(null);
      return false;
    }
    setError(null);
    setStatus(message);
    return true;
  };

  const apply = (set: EnzymeSetEntry): void => {
    const outcome = applyEnzymeSet(set);
    if (!outcome.ok) {
      setError(`${outcome.code}: ${outcome.message}`);
      setStatus(null);
      return;
    }
    setError(null);
    onApplySet(outcome.enzymes);
    setStatus(`${set.name} applied to this session (${String(outcome.enzymes.length)} enzymes)`);
  };

  const create = async (): Promise<void> => {
    const validation = validateEnzymeSet(name, selected, { userSets: savedSets });
    if (!validation.ok) {
      setError(`${validation.code}: ${validation.message}`);
      setStatus(null);
      return;
    }
    if (savedSets.length >= ENZYME_SET_LIMITS.maxSets) {
      setError(
        `enzyme-set.limit: At most ${String(ENZYME_SET_LIMITS.maxSets)} named enzyme sets are supported`,
      );
      setStatus(null);
      return;
    }
    const saved = await persist(
      [...savedSets, validation.set],
      `${validation.set.name} saved with ${String(validation.set.enzymes.length)} enzymes`,
    );
    if (saved) setName("");
  };

  const rename = async (): Promise<void> => {
    if (selectedSaved === null) {
      setError("Select a saved set before renaming it");
      setStatus(null);
      return;
    }
    const result = renameEnzymeSet(savedSets, selectedSaved, renameValue);
    if (!result.ok) {
      setError(`${result.code}: ${result.message}`);
      setStatus(null);
      return;
    }
    const renamed = renameValue.trim();
    if (await persist(result.sets, `${selectedSaved} renamed to ${renamed}`)) {
      setSelectedSaved(renamed);
      setRenameValue(renamed);
    }
  };

  const remove = async (set: EnzymeSetEntry): Promise<void> => {
    if (await persist(removeEnzymeSet(savedSets, set.name), `${set.name} deleted`)) {
      if (selectedSaved === set.name) {
        setSelectedSaved(null);
        setRenameValue("");
      }
    }
  };

  const exportSet = async (set: EnzymeSetEntry): Promise<void> => {
    const file = enzymeSetExportFile(set);
    setBusy(true);
    const failure = await onExportSet(file.fileName, file.text);
    setBusy(false);
    if (failure !== null) {
      setError(failure);
      setStatus(null);
      return;
    }
    setError(null);
    setStatus(`${set.name} exported as ${file.fileName}`);
  };

  const importSets = async (): Promise<void> => {
    const source = await onImportSets();
    if (source === null) return;
    if ("error" in source) {
      setError(source.error);
      setStatus(null);
      return;
    }
    const result = importEnzymeSetFile(savedSets, source.text);
    if (!result.ok) {
      setError(`${result.code}: ${result.message}`);
      setStatus(null);
      return;
    }
    await persist(
      result.sets,
      `Imported ${String(result.imported.length)} set(s) from ${source.fileName}`,
    );
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="enzyme-sets-title"
        data-testid="enzyme-sets-dialog"
      >
        <header className="modal__header">
          <h2 id="enzyme-sets-title">Manage Enzyme Sets</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint">
            A set is a flat list of catalog enzyme names. Bundled sets are derived from the science
            catalog; saved sets live in settings and are available for all files. The current
            selection holds {String(chosen.length)} enzymes.
          </p>

          <section className="enzyme-sets" data-testid="enzyme-sets-built-in">
            <h3>Bundled sets</h3>
            <ul className="enzyme-sets__list">
              {BUILT_IN_ENZYME_SETS.map((set) => (
                <li key={set.id} className="enzyme-sets__item">
                  <span>
                    {set.name} ({String(set.count)} enzymes, built in)
                  </span>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      apply({ name: set.name, enzymes: set.enzymes });
                    }}
                    data-testid={`enzyme-set-apply-built-in-${set.id}`}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    disabled={busy}
                    onClick={() => {
                      void exportSet({ name: set.name, enzymes: set.enzymes });
                    }}
                    data-testid={`enzyme-set-export-built-in-${set.id}`}
                  >
                    Export
                  </button>
                </li>
              ))}
            </ul>
            {BUILT_IN_ENZYME_SETS.length === 0 && (
              <p className="modal__hint" data-testid="enzyme-sets-built-in-empty">
                The catalog supports no bundled set.
              </p>
            )}
          </section>

          <section className="enzyme-sets" data-testid="enzyme-sets-saved">
            <h3>Saved sets</h3>
            <ul className="enzyme-sets__list">
              {savedSets.map((set) => (
                <li key={set.name} className="enzyme-sets__item">
                  <button
                    type="button"
                    className="link-button"
                    aria-pressed={selectedSaved === set.name}
                    onClick={() => {
                      setSelectedSaved(set.name);
                      setRenameValue(set.name);
                      setError(null);
                    }}
                    data-testid={`enzyme-set-saved-${set.name}`}
                  >
                    {set.name} ({String(set.enzymes.length)} enzymes)
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      apply(set);
                    }}
                    data-testid={`enzyme-set-apply-saved-${set.name}`}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    disabled={busy}
                    onClick={() => {
                      void exportSet(set);
                    }}
                    data-testid={`enzyme-set-export-saved-${set.name}`}
                  >
                    Export
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    disabled={busy}
                    onClick={() => {
                      void remove(set);
                    }}
                    data-testid={`enzyme-set-delete-saved-${set.name}`}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
            {savedSets.length === 0 && (
              <p className="modal__hint" data-testid="enzyme-sets-saved-empty">
                No saved set yet; name the current selection below or import a set file.
              </p>
            )}
          </section>

          <section className="enzyme-sets" data-testid="enzyme-sets-create">
            <h3>Save the current selection</h3>
            <div className="modal__row">
              <label className="modal__field">
                <span>Set name</span>
                <input
                  type="text"
                  value={name}
                  spellCheck={false}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                  data-testid="enzyme-sets-name"
                />
              </label>
              <button
                type="button"
                className="link-button"
                disabled={busy}
                onClick={() => {
                  void create();
                }}
                data-testid="enzyme-sets-create-button"
              >
                Save set
              </button>
            </div>
          </section>

          <section className="enzyme-sets" data-testid="enzyme-sets-rename">
            <h3>Rename the selected saved set</h3>
            <div className="modal__row">
              <label className="modal__field">
                <span>New name</span>
                <input
                  type="text"
                  value={renameValue}
                  spellCheck={false}
                  disabled={selectedSaved === null}
                  onChange={(event) => {
                    setRenameValue(event.target.value);
                  }}
                  data-testid="enzyme-sets-rename-name"
                />
              </label>
              <button
                type="button"
                className="link-button"
                disabled={busy || selectedSaved === null}
                onClick={() => {
                  void rename();
                }}
                data-testid="enzyme-sets-rename-button"
              >
                Rename
              </button>
            </div>
            <p className="modal__hint">
              Select a saved set above to rename or export it. Names are unique case-insensitively
              and cannot reuse a bundled set name.
            </p>
          </section>

          <section className="enzyme-sets" data-testid="enzyme-sets-io">
            <h3>Import or export</h3>
            <p className="modal__hint">
              A set file holds one set per line: the name, a tab, then a comma-separated enzyme
              list. Export writes <code>txt</code>; import refuses duplicate names instead of
              overwriting a saved set.
            </p>
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={() => {
                void importSets();
              }}
              data-testid="enzyme-sets-import"
            >
              Import set file…
            </button>
          </section>

          {error !== null && (
            <p className="modal__error" role="alert" data-testid="enzyme-sets-error">
              {error}
            </p>
          )}
          {status !== null && (
            <p className="modal__hint" role="status" data-testid="enzyme-sets-status">
              {status}
            </p>
          )}
        </div>
        <div className="modal__footer">
          <button
            type="button"
            className="primary-button"
            onClick={onClose}
            data-testid="enzyme-sets-done"
          >
            Done
          </button>
        </div>
      </section>
    </div>
  );
}
