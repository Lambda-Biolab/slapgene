import { useEffect, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";

import { useDialogFocus } from "../dialog-focus";
import {
  DEFAULT_CODON_FRAME,
  CODON_FRAME_VALUES,
  describeCodonScope,
  type CodonFrame,
} from "../codon-model";
import {
  SILENT_SITE_DEFAULT_ENZYME,
  SILENT_SITE_DEFAULT_MAX_CHANGES,
  SILENT_SITE_ENZYME_NAMES,
  SILENT_SITE_MAX_CHANGES_CHOICES,
  SILENT_SITE_MODES,
  applySilentSite,
  computeSilentSites,
  silentSiteScienceEngine,
  visibleSilentSite,
  type SilentSiteCandidateView,
  type SilentSiteOutcome,
  type SilentSitePlan,
} from "../silent-site-model";
import type { DocumentStore } from "../document-store";
import type { SilentSiteMode } from "@slapgene/science";

interface SilentSiteDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  readonly store: DocumentStore;
  readonly onClose: () => void;
}

/**
 * Add or remove a restriction site without changing the translation.
 *
 * The search, the translation and the protein proof are the science
 * `silent-site-edit` operation's. The dialog chooses the mode, the enzyme, the
 * coding region and the substitution bound, shows the operation's deterministic
 * candidates with the changed bases marked, and applies the chosen one as one
 * core `replace` of the region. A refusal is the operation's own diagnostic code
 * and message; nothing is approximated in the renderer.
 */
function isSearchPending(outcome: SilentSiteOutcome | null, plan: SilentSitePlan | null): boolean {
  if (outcome === null) return true;
  return outcome.ok && plan === null;
}

function canApplyNow(
  plan: SilentSitePlan | null,
  selected: SilentSiteCandidateView | null,
  applying: boolean,
): boolean {
  return plan !== null && selected !== null && !applying;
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

function SilentSiteReport({
  plan,
  selectedIndex,
  onSelect,
  applyError,
}: {
  readonly plan: SilentSitePlan;
  readonly selectedIndex: number | null;
  readonly onSelect: (index: number) => void;
  readonly applyError: { readonly code: string; readonly message: string } | null;
}): JSX.Element {
  return (
    <>
      <dl className="modal__report" data-testid="silent-site-summary">
        <div>
          <dt>Enzyme</dt>
          <dd data-testid="silent-site-enzyme-name">
            {plan.enzyme.name} ({plan.enzyme.site})
          </dd>
        </div>
        <div>
          <dt>Protein</dt>
          <dd data-testid="silent-site-protein" data-protein={plan.protein}>
            {plan.protein} ({String(plan.protein.length)} residue
            {plan.protein.length === 1 ? "" : "s"})
          </dd>
        </div>
        <div>
          <dt>Candidates</dt>
          <dd data-testid="silent-site-candidate-count" data-value={String(plan.totalCandidates)}>
            {String(plan.totalCandidates)}
            {plan.truncated ? ` (showing the first ${String(plan.candidates.length)})` : ""}
          </dd>
        </div>
      </dl>
      <p className="modal__success" data-testid="silent-site-invariant" data-protein={plan.protein}>
        Translation is unchanged: the region translates to {plan.protein} before and after every
        candidate. Each candidate was proven codon by codon with the same genetic code, and apply
        translates the chosen one again before writing.
      </p>

      <div className="codon-table-scroll">
        <table className="codon-table" data-testid="silent-site-candidate-table">
          <caption>
            Candidates in the operation&apos;s order: fewest substituted bases first, then left to
            right. Changed bases are marked in the context window, read from the edited region.
          </caption>
          <thead>
            <tr>
              <th scope="col">Use</th>
              <th scope="col">Changes</th>
              <th scope="col">Created</th>
              <th scope="col">Removed</th>
              <th scope="col">Context</th>
            </tr>
          </thead>
          <tbody>
            {plan.candidates.map((candidate) => (
              <tr
                key={candidate.index}
                data-testid="silent-site-candidate-row"
                data-index={candidate.index}
                data-changes={candidate.changeCount}
                data-created={candidate.createdSites.length}
                data-removed={candidate.removedSites.length}
              >
                <td>
                  <input
                    type="radio"
                    name="silent-site-candidate"
                    value={String(candidate.index)}
                    checked={selectedIndex === candidate.index}
                    onChange={() => onSelect(candidate.index)}
                    aria-label={`Use candidate ${String(candidate.index)}`}
                    data-testid="silent-site-candidate-select"
                  />
                </td>
                <td>
                  {candidate.changes.map((change) => (
                    <span
                      key={`${String(change.position)}-${change.to}`}
                      data-testid="silent-site-change"
                      data-position={change.position}
                      data-from={change.from}
                      data-to={change.to}
                      className="codon-table__codon"
                    >
                      {String(change.position)} {change.originalCodon}→{change.codon} (
                      {change.aminoAcid})
                    </span>
                  ))}
                </td>
                <td>{String(candidate.createdSites.length)}</td>
                <td>{String(candidate.removedSites.length)}</td>
                <td>
                  <code data-testid="silent-site-context">
                    {candidate.preview.map((segment, index) =>
                      segment.changed ? (
                        <mark key={index}>{segment.text}</mark>
                      ) : (
                        <span key={index}>{segment.text}</span>
                      ),
                    )}
                  </code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="modal__hint" data-testid="silent-site-apply-hint">
        Apply writes one core <code>replace</code> over {describeCodonScope(plan.scope)}. It is one
        revision, one History node and one undo.
      </p>
      {applyError !== null && (
        <p className="modal__error" role="alert" data-testid="silent-site-apply-error">
          <span data-testid="silent-site-apply-error-code">{applyError.code}</span>:{" "}
          {applyError.message}
        </p>
      )}
    </>
  );
}

export function SilentSiteDialog({
  document,
  selection,
  store,
  onClose,
}: SilentSiteDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [openedSelection] = useState(selection);
  const [mode, setMode] = useState<SilentSiteMode>("create");
  const [enzyme, setEnzyme] = useState(SILENT_SITE_DEFAULT_ENZYME);
  const [frame, setFrame] = useState<CodonFrame>(DEFAULT_CODON_FRAME);
  const [maxChanges, setMaxChanges] = useState<number>(SILENT_SITE_DEFAULT_MAX_CHANGES);
  const [outcome, setOutcome] = useState<SilentSiteOutcome | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<{ code: string; message: string } | null>(null);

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
    void computeSilentSites(silentSiteScienceEngine(), {
      document,
      selection: openedSelection,
      mode,
      enzyme,
      frame,
      maxChanges,
    })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setOutcome({
          ok: false,
          scope: null,
          code: "silent-site.failed",
          message: failure instanceof Error ? failure.message : "The silent site search failed",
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
    mode,
    enzyme,
    frame,
    maxChanges,
  ]);

  const plan = visibleSilentSite(outcome, mode, enzyme, frame);

  useEffect(() => {
    setSelectedIndex(plan?.candidates[0]?.index ?? null);
  }, [plan]);

  const selected: SilentSiteCandidateView | null =
    plan?.candidates.find((candidate) => candidate.index === selectedIndex) ?? null;
  const canApply = canApplyNow(plan, selected, applying);

  const apply = async (): Promise<void> => {
    if (plan === null || selected === null || !canApplyNow(plan, selected, applying)) return;
    setApplying(true);
    try {
      const result = await applySilentSite(silentSiteScienceEngine(), store, plan, selected);
      if (result.ok) {
        onClose();
        return;
      }
      setApplyError({
        code: result.code ?? "silent-site.apply-refused",
        message: result.message ?? "The silent site edit could not be applied",
      });
    } catch (failure) {
      setApplyError({
        code: "silent-site.apply-failed",
        message:
          failure instanceof Error ? failure.message : "The silent site edit could not be applied",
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
        aria-labelledby="silent-site-dialog-title"
        data-testid="silent-site-dialog"
      >
        <header className="modal__header">
          <h2 id="silent-site-dialog-title">Silent Site Editing</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="silent-site-empty-state">
              Open a DNA document first. The tool edits the active coding region and never
              substitutes a sample sequence.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="silent-site-document">
                Active document: {document.name}, {document.residues.length.toLocaleString("en-US")}{" "}
                bp, {document.molecule.toUpperCase()}, {document.topology}. Searching{" "}
                {plan !== null ? describeCodonScope(plan.scope) : "the active scope"} with the
                standard genetic code.
              </p>

              <fieldset className="modal__field" data-testid="silent-site-mode-fieldset">
                <legend>Edit</legend>
                {SILENT_SITE_MODES.map((entry) => (
                  <label key={entry.id} className="modal__choice">
                    <input
                      type="radio"
                      name="silent-site-mode"
                      value={entry.id}
                      checked={mode === entry.id}
                      onChange={() => setMode(entry.id)}
                      data-testid={`silent-site-mode-${entry.id}`}
                    />
                    <span>{entry.label}</span>
                  </label>
                ))}
              </fieldset>

              <div className="modal__row">
                <label className="modal__field">
                  <span>Enzyme or recognition sequence</span>
                  <input
                    type="text"
                    list="silent-site-enzyme-names"
                    value={enzyme}
                    spellCheck={false}
                    onChange={(event) => setEnzyme(event.target.value)}
                    data-testid="silent-site-enzyme"
                  />
                  <datalist id="silent-site-enzyme-names">
                    {SILENT_SITE_ENZYME_NAMES.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </label>
                <label className="modal__field">
                  <span>Reading frame</span>
                  <select
                    value={String(frame)}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      setFrame(next === 2 || next === 3 ? next : 1);
                    }}
                    data-testid="silent-site-frame"
                  >
                    {CODON_FRAME_VALUES.map((value) => (
                      <option key={value} value={String(value)}>
                        Frame {String(value)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="modal__field">
                  <span>Maximum substituted bases</span>
                  <select
                    value={String(maxChanges)}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      setMaxChanges(
                        SILENT_SITE_MAX_CHANGES_CHOICES.includes(
                          next as (typeof SILENT_SITE_MAX_CHANGES_CHOICES)[number],
                        )
                          ? next
                          : SILENT_SITE_DEFAULT_MAX_CHANGES,
                      );
                    }}
                    data-testid="silent-site-max-changes"
                  >
                    {SILENT_SITE_MAX_CHANGES_CHOICES.map((value) => (
                      <option key={value} value={String(value)}>
                        {String(value)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {isSearchPending(outcome, plan) && (
                <p className="modal__hint" aria-live="polite" data-testid="silent-site-pending">
                  Searching synonymous codons…
                </p>
              )}

              {outcome !== null && !outcome.ok && (
                <p className="modal__error" role="alert" data-testid="silent-site-error">
                  <span data-testid="silent-site-error-code">{outcome.code}</span>:{" "}
                  {outcome.message}
                </p>
              )}

              {plan !== null && (
                <SilentSiteReport
                  plan={plan}
                  selectedIndex={selectedIndex}
                  onSelect={setSelectedIndex}
                  applyError={applyError}
                />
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
            data-testid="silent-site-apply"
          >
            Apply
          </button>
        </footer>
      </section>
    </div>
  );
}
