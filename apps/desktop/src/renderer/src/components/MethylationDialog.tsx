import { useEffect, useState, type JSX } from "react";
import type { MethylationFlags, MoleculeDocument } from "@slapgene/core";

import { useDialogFocus } from "../dialog-focus";
import { enzymeScienceEngine } from "../enzyme-model";
import type { MethylationWriteResult } from "../document-store";
import {
  METHYLATION_FLAGS,
  computeMethylationPreview,
  methylationFlagsEqual,
  methylationFlagsFromDocument,
  methylationGuard,
  toggleMethylationFlag,
  type MethylationFlagKey,
  type MethylationPreviewOutcome,
} from "../methylation-model";

interface MethylationDialogProps {
  readonly document: MoleculeDocument | null;
  readonly busy: boolean;
  /** Submits one `set-methylation` command; a no-op must not reach the authority. */
  readonly onSubmit: (flags: MethylationFlags) => MethylationWriteResult;
  readonly onClose: () => void;
}

/** True when Apply would submit nothing: busy, guarded, or already stored. */
function methylationApplyState(
  document: MoleculeDocument | null,
  flags: MethylationFlags,
  busy: boolean,
): { readonly unchanged: boolean; readonly canApply: boolean } {
  const unchanged = document !== null && methylationFlagsEqual(document.methylation, flags);
  const canApply = !busy && methylationGuard(document) === null && !unchanged;
  return { unchanged, canApply };
}

/** The three stored methylation sources, as labelled checkboxes. */
function MethylationFlagFields({
  flags,
  onToggle,
}: {
  readonly flags: MethylationFlags;
  readonly onToggle: (key: MethylationFlagKey) => void;
}): JSX.Element {
  return (
    <>
      {METHYLATION_FLAGS.map((definition) => (
        <label
          key={definition.key}
          className="modal__row"
          htmlFor={`methylation-${definition.key}`}
        >
          <input
            id={`methylation-${definition.key}`}
            type="checkbox"
            checked={flags[definition.key]}
            onChange={() => {
              onToggle(definition.key);
            }}
            data-testid={`methylation-${definition.key}`}
          />
          <span>
            <strong>{definition.label}</strong> ({definition.siteLabel}) — {definition.explanation}
          </span>
        </label>
      ))}
    </>
  );
}

/** The blocked-site preview: checking, counted, or the operation's refusal. */
function MethylationPreviewLine({
  preview,
}: {
  readonly preview: MethylationPreviewOutcome | null;
}): JSX.Element {
  if (preview === null) {
    return (
      <p className="modal__hint" aria-live="polite" data-testid="methylation-preview">
        Checking the catalog for blocked sites…
      </p>
    );
  }
  if (!preview.ok) {
    return (
      <p className="modal__error" role="alert" data-testid="methylation-preview-error">
        <span data-testid="methylation-preview-error-code">{preview.code}</span>: {preview.message}
      </p>
    );
  }
  return (
    <p className="modal__hint" aria-live="polite" data-testid="methylation-preview">
      {preview.blockedSiteCount === 0
        ? `No catalog-enzyme site is blocked by this combination, across ${preview.siteCount.toLocaleString("en-US")} sites for the ${preview.catalogSize}-enzyme catalog.`
        : `${preview.blockedSiteCount.toLocaleString("en-US")} blocked site${
            preview.blockedSiteCount === 1 ? "" : "s"
          } of ${preview.siteCount.toLocaleString("en-US")} catalog sites for the ${
            preview.catalogSize
          }-enzyme catalog (${preview.blockedEnzymes.join(", ")}).`}
    </p>
  );
}

/**
 * Edit the document's Dam/Dcm/EcoKI host-methylation flags.
 *
 * The dialog owns no site logic. Each change reruns `enzyme-site-search` over
 * the shipped catalog with the proposed flags and shows the operation's own
 * blocked-site count and catalog size. Apply submits one `set-methylation`
 * command, so it is one History node and one undo. The core command commits
 * even when the flags are unchanged, so an identical combination disables
 * Apply; the store independently refuses to submit it.
 */
export function MethylationDialog({
  document,
  busy,
  onSubmit,
  onClose,
}: MethylationDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [flags, setFlags] = useState<MethylationFlags>(() =>
    document === null
      ? { dam: false, dcm: false, ecoki: false }
      : methylationFlagsFromDocument(document),
  );
  const [preview, setPreview] = useState<MethylationPreviewOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (document === null) {
      setPreview(null);
      return undefined;
    }
    let cancelled = false;
    setPreview(null);
    void computeMethylationPreview(enzymeScienceEngine(), document, flags).then((result) => {
      if (!cancelled) setPreview(result);
    });
    return () => {
      cancelled = true;
    };
  }, [document, flags]);

  const { unchanged, canApply } = methylationApplyState(document, flags, busy);

  const submit = (): void => {
    if (!canApply) return;
    setError(null);
    const result = onSubmit(flags);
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
        aria-labelledby="methylation-dialog-title"
        data-testid="methylation-dialog"
      >
        <header className="modal__header">
          <h2 id="methylation-dialog-title">Edit Methylation</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="methylation-empty-state">
              Open a DNA document first. Methylation flags are stored on the document and change
              restriction analysis; this dialog never substitutes a sample sequence.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="methylation-document">
                {document.name}, {document.residues.length.toLocaleString("en-US")} bp,{" "}
                {document.molecule.toUpperCase()}, {document.topology}
              </p>
              <div className="modal__field" role="group" aria-label="Host methylation">
                <MethylationFlagFields
                  flags={flags}
                  onToggle={(key) => {
                    setFlags((current) => toggleMethylationFlag(current, key));
                  }}
                />
              </div>
              <MethylationPreviewLine preview={preview} />
              <p className="modal__hint" data-testid="methylation-effect">
                Methylation changes restriction analysis, not the bases. The Enzymes view marks a
                blocked site, and a digest refuses a blocked cut instead of cutting through it. When
                any source is set, the science model refuses an enzyme whose recognition site is
                non-palindromic rather than modelling an asymmetric block.
              </p>
              <p className="modal__hint" data-testid="methylation-format-note">
                Dam, Dcm and EcoKI are stored in .sdna and in the SnapGene .dna flags byte, so both
                keep this dialog&apos;s choice. GenBank, EMBL and FASTA cannot represent methylation
                and omit it on save.
              </p>
              {unchanged && (
                <p className="modal__hint" data-testid="methylation-unchanged">
                  The current combination is already stored. Apply is disabled so an identical
                  command cannot add an empty History node.
                </p>
              )}
            </>
          )}
          {error !== null && (
            <p className="modal__error" role="alert" data-testid="methylation-error">
              {error}
            </p>
          )}
        </div>
        <div className="modal__footer">
          <button
            type="button"
            className="primary-button"
            disabled={!canApply}
            onClick={submit}
            data-testid="methylation-apply"
          >
            Apply
          </button>
          <button
            type="button"
            className="link-button"
            onClick={onClose}
            data-testid="methylation-cancel"
          >
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}
