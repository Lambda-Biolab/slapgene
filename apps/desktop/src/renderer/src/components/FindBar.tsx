/**
 * The inline Find bar.
 *
 * It is docked above the document pane instead of using a modal: the sequence,
 * the map and the tables stay visible while the query runs, and every match is
 * highlighted on the mounted surfaces. Enter steps forward, Shift+Enter back,
 * Escape closes. The bar searches the active document only.
 */
import { useEffect, useRef, type JSX } from "react";

import {
  SIMILAR_TOLERANCE_FREQUENCIES,
  type SearchMode,
  type SimilarToleranceMode,
} from "../search-model";
import { findCounter, type FindBarView } from "../find-bar-model";

interface FindBarProps {
  readonly view: FindBarView;
}

const MODES: readonly { readonly id: SearchMode; readonly label: string }[] = [
  { id: "any", label: "Name or sequence" },
  { id: "protein", label: "Protein sequence" },
  { id: "similar", label: "Similar DNA" },
];

function inputLabel(mode: SearchMode): string {
  if (mode === "protein") return "Find protein sequence";
  if (mode === "similar") return "Find similar DNA sequences";
  return "Find in document";
}

function placeholderFor(mode: SearchMode): string {
  if (mode === "protein") return "Protein sequence, e.g. MKTAYIAK";
  if (mode === "similar") return "Nucleotide query; IUPAC codes; ! excludes";
  return "Feature, primer or enzyme name, or a nucleotide motif";
}

function scopeLabel(mode: SearchMode): string {
  if (mode === "protein") return "translated protein sequences";
  if (mode === "similar") return "similar DNA sequences";
  return "features, primers, enzymes or motifs";
}

/** The explanatory line under the inputs: a refusal or a no-match sentence. */
function FindStatus({ view }: FindBarProps): JSX.Element | null {
  const trimmed = view.query.trim();
  if (view.outcome.refusal !== null) {
    return (
      <p
        className="find-bar__status find-bar__status--refused"
        role="alert"
        data-testid="find-refusal"
      >
        {view.outcome.refusal.message}
      </p>
    );
  }
  if (trimmed.length === 0) return null;
  if (view.hits.length === 0) {
    return (
      <p className="find-bar__status" role="status" data-testid="find-status">
        No {scopeLabel(view.mode)} match {JSON.stringify(trimmed)}.
      </p>
    );
  }
  const notes = view.outcome.notes;
  if (notes.length === 0) return null;
  return (
    <ul className="find-bar__notes" data-testid="find-notes">
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

export function FindBar({ view }: FindBarProps): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const trimmed = view.query.trim();
  const textOnly =
    view.mode === "any" &&
    view.outcome.normalizedMotif === null &&
    trimmed.length >= 4 &&
    trimmed === trimmed.toUpperCase();

  return (
    <section
      className="find-bar"
      role="search"
      aria-label="Find in document"
      data-testid="find-bar"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          view.onClose();
        }
      }}
    >
      <div className="find-bar__row">
        <label className="find-bar__field">
          <span className="find-bar__label">{inputLabel(view.mode)}</span>
          <input
            ref={inputRef}
            type="search"
            value={view.query}
            placeholder={placeholderFor(view.mode)}
            aria-label={`${inputLabel(view.mode)}:`}
            data-testid="find-input"
            onChange={(event) => {
              view.onQueryChange(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (event.shiftKey) view.onPrevious();
                else view.onNext();
              } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
                event.preventDefault();
              }
            }}
          />
        </label>
        <label className="find-bar__option">
          <span>Mode</span>
          <select
            value={view.mode}
            aria-label="Find mode"
            data-testid="find-mode"
            onChange={(event) => {
              view.onModeChange(event.target.value as SearchMode);
            }}
          >
            {MODES.map((mode) => (
              <option key={mode.id} value={mode.id}>
                {mode.label}
              </option>
            ))}
          </select>
        </label>
        <label className="find-bar__option">
          <input
            type="checkbox"
            checked={view.bothStrands}
            data-testid="find-both-strands"
            onChange={(event) => {
              view.onBothStrandsChange(event.target.checked);
            }}
          />
          <span>Both strands</span>
        </label>
        {view.mode === "similar" && (
          <div className="find-bar__option" data-testid="find-tolerance">
            <label className="find-bar__option">
              <span>Allow a</span>
              <select
                value={view.tolerance.mode}
                data-testid="find-tolerance-mode"
                aria-label="Allowed change"
                onChange={(event) => {
                  const mode: SimilarToleranceMode =
                    event.target.value === "gap" ? "gap" : "mismatch";
                  view.onToleranceChange({ ...view.tolerance, mode });
                }}
              >
                <option value="mismatch">mismatch only</option>
                <option value="gap">mismatch or gap/insertion</option>
              </select>
            </label>
            <label className="find-bar__option">
              <span>for every</span>
              <select
                value={String(view.tolerance.everyBases)}
                data-testid="find-tolerance-frequency"
                aria-label="Bases per allowed change"
                onChange={(event) => {
                  view.onToleranceChange({
                    ...view.tolerance,
                    everyBases: Number(event.target.value),
                  });
                }}
              >
                {SIMILAR_TOLERANCE_FREQUENCIES.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
              <span>bases</span>
            </label>
          </div>
        )}
        <span className="find-bar__count" aria-live="polite" data-testid="find-count">
          {findCounter(view.hits, view.activeIndex)}
        </span>
        <div className="find-bar__actions" role="group" aria-label="Find matches">
          <button
            type="button"
            className="find-bar__button"
            aria-label="Previous match"
            title="Previous match (Shift+Enter)"
            data-testid="find-previous"
            disabled={view.hits.length === 0}
            onClick={view.onPrevious}
          >
            ↑
          </button>
          <button
            type="button"
            className="find-bar__button"
            aria-label="Next match"
            title="Next match (Enter)"
            data-testid="find-next"
            disabled={view.hits.length === 0}
            onClick={view.onNext}
          >
            ↓
          </button>
          <button
            type="button"
            className="find-bar__button"
            aria-label="Close find"
            title="Close find (Escape)"
            data-testid="find-close"
            onClick={view.onClose}
          >
            ×
          </button>
        </div>
      </div>
      {textOnly && (
        <p className="find-bar__hint" data-testid="find-text-only">
          This query is not an IUPAC nucleotide motif, so only feature and primer text is matched.
        </p>
      )}
      <FindStatus view={view} />
    </section>
  );
}
