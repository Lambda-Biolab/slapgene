import { useMemo, useState, type JSX } from "react";

import type { EnzymeSetEntry } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import {
  DEFAULT_ENZYME_SET_NAME,
  ENZYME_CATALOG_SIZE,
  allEnzymeNames,
  applyEnzymeSet,
  builtInEnzymeSets,
  doubleCutterMessage,
  filterEnzymeChoices,
  findExcludedEnzyme,
  normaliseEnzymeSelection,
  saveEnzymeSet,
  selectedEnzymeCount,
  toggleEnzymeSelection,
} from "../enzyme-model";
import { validateEnzymeSet } from "../enzyme-set-model";

interface EnzymePickerDialogProps {
  readonly selected: readonly string[];
  readonly onChange: (names: readonly string[]) => void;
  readonly savedSets: readonly EnzymeSetEntry[];
  readonly onSaveSets: (sets: readonly EnzymeSetEntry[]) => Promise<string | null>;
  readonly onClose: () => void;
}

/**
 * Choose Enzymes over the full 612-record science catalog.
 *
 * The selection applies to the session immediately; named sets are saved
 * through the existing settings service and survive a relaunch. A set is a flat
 * list of enzyme names, never another set: saving a name that already exists
 * (case-insensitively) replaces that set. A double cutter is refused with the
 * science operation's message instead of being silently dropped.
 */
export function EnzymePickerDialog({
  selected,
  onChange,
  savedSets,
  onSaveSets,
  onClose,
}: EnzymePickerDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [query, setQuery] = useState("");
  const [setName, setSetName] = useState("");
  const [setError, setSetError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const choices = useMemo(() => filterEnzymeChoices(query), [query]);
  const excluded = findExcludedEnzyme(query);
  const chosen = normaliseEnzymeSelection(selected);
  const count = selectedEnzymeCount(selected);
  const builtIn = builtInEnzymeSets();

  const applySet = (set: EnzymeSetEntry): void => {
    const outcome = applyEnzymeSet(set);
    if (!outcome.ok) {
      setSetError(`${outcome.code}: ${outcome.message}`);
      return;
    }
    setSetError(null);
    onChange(outcome.enzymes);
  };

  const persist = async (sets: readonly EnzymeSetEntry[]): Promise<void> => {
    setSaving(true);
    const failure = await onSaveSets(sets);
    setSaving(false);
    if (failure !== null) {
      setSetError(failure);
      return;
    }
    setSetError(null);
    setSetName("");
  };

  const save = (): void => {
    // The manager and the picker share one validator, so a bundled name or a
    // punctuation-only variant cannot create a second set with the same menu
    // action id. `ignoreName` keeps the picker's replace-this-set semantics.
    const validation = validateEnzymeSet(setName, selected, {
      userSets: savedSets,
      ignoreName: setName,
    });
    if (!validation.ok) {
      setSetError(`${validation.code}: ${validation.message}`);
      return;
    }
    const result = saveEnzymeSet(savedSets, setName, selected);
    if (!result.ok) {
      setSetError(`${result.code}: ${result.message}`);
      return;
    }
    void persist(result.sets);
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="enzyme-picker-title"
        data-testid="enzyme-picker-dialog"
      >
        <header className="modal__header">
          <h2 id="enzyme-picker-title">Choose Enzymes</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint" data-testid="enzyme-picker-catalog">
            Digest enzymes are the {String(ENZYME_CATALOG_SIZE)}-record catalog shipped in{" "}
            <code>@slapgene/science</code>. The selection applies to this session immediately; named
            sets are saved to settings.
          </p>

          <section className="enzyme-sets" data-testid="enzyme-picker-sets">
            <h3>Enzyme sets</h3>
            <ul className="enzyme-sets__list">
              {builtIn.map((set) => (
                <li key={set.name} className="enzyme-sets__item">
                  <span>
                    {set.name} ({String(set.enzymes.length)} enzymes, built in)
                  </span>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      applySet(set);
                    }}
                    data-testid={`enzyme-set-apply-${set.name === DEFAULT_ENZYME_SET_NAME ? "default" : set.name}`}
                  >
                    Apply
                  </button>
                </li>
              ))}
              {savedSets.map((set) => (
                <li key={set.name} className="enzyme-sets__item">
                  <span>
                    {set.name} ({String(set.enzymes.length)} enzymes)
                  </span>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      applySet(set);
                    }}
                    data-testid={`enzyme-set-apply-saved-${set.name}`}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    disabled={saving}
                    onClick={() => {
                      void persist(savedSets.filter((candidate) => candidate.name !== set.name));
                    }}
                    data-testid={`enzyme-set-delete-${set.name}`}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
            <div className="modal__row">
              <label className="modal__field">
                <span>Save current selection as a set</span>
                <input
                  type="text"
                  value={setName}
                  spellCheck={false}
                  onChange={(event) => {
                    setSetName(event.target.value);
                  }}
                  data-testid="enzyme-set-name"
                />
              </label>
              <button
                type="button"
                className="link-button"
                disabled={saving}
                onClick={save}
                data-testid="enzyme-set-save"
              >
                Save set
              </button>
            </div>
            <p className="modal__hint">
              Set names are unique case-insensitively; saving an existing name replaces it. A set
              holds enzyme names only, so sets do not nest or extend one another.
            </p>
            {setError !== null && (
              <p className="modal__error" role="alert" data-testid="enzyme-set-error">
                {setError}
              </p>
            )}
          </section>

          <div className="modal__row">
            <label className="modal__field">
              <span>Search name or recognition sequence</span>
              <input
                type="search"
                value={query}
                spellCheck={false}
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
                data-testid="enzyme-picker-search"
              />
            </label>
            <div className="modal__field">
              <span>Selection</span>
              <div role="group" aria-label="Bulk enzyme selection">
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    onChange(allEnzymeNames());
                  }}
                  data-testid="enzyme-picker-select-all"
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    onChange([]);
                  }}
                  data-testid="enzyme-picker-select-none"
                >
                  Select none
                </button>
              </div>
            </div>
          </div>
          <p className="modal__hint" aria-live="polite" data-testid="enzyme-picker-count">
            {String(count)} of {String(ENZYME_CATALOG_SIZE)} enzymes selected
            {choices.length === ENZYME_CATALOG_SIZE
              ? ""
              : ` · ${String(choices.length)} matching the search`}
          </p>
          {excluded !== null && (
            <p className="modal__error" role="alert" data-testid="enzyme-picker-double-cutter">
              {doubleCutterMessage(excluded.name)}
            </p>
          )}
          <fieldset className="gel-enzymes" data-testid="enzyme-picker-options">
            <legend>Catalog enzymes</legend>
            <div className="gel-enzymes__grid">
              {choices.map((enzyme) => (
                <label key={enzyme.name} className="gel-enzymes__choice">
                  <input
                    type="checkbox"
                    value={enzyme.name}
                    checked={chosen.includes(enzyme.name)}
                    onChange={() => {
                      onChange(toggleEnzymeSelection(selected, enzyme.name));
                    }}
                  />
                  <span>
                    {enzyme.name} ({enzyme.site})
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {choices.length === 0 && (
            <p className="modal__hint" data-testid="enzyme-picker-filtered-empty">
              No catalog enzyme matches {JSON.stringify(query.trim())}. Clear the search to see the
              whole catalog.
            </p>
          )}
          <div className="gel-unavailable" data-testid="enzyme-picker-unavailable">
            <h3>Not in this slice</h3>
            <ul>
              <li>
                Enzyme database, custom enzymes and suppliers: owner is the enzyme-database slice.
              </li>
              <li>Enzymes preferences: owner is the preferences slice.</li>
            </ul>
          </div>
        </div>
        <div className="modal__footer">
          <button
            type="button"
            className="primary-button"
            onClick={onClose}
            data-testid="enzyme-picker-done"
          >
            Done
          </button>
        </div>
      </section>
    </div>
  );
}
