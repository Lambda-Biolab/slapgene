import { useEffect, useMemo, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import { PRIMER_BINDING_TM_TARGET } from "@slapgene/science";
import { useDialogFocus } from "../dialog-focus";
import { identifiedSequenceContentOf } from "../document-content";
import {
  choosePrimerTemplate,
  describeBindingSpan,
  describePrimerTemplate,
  designPrimerPair,
  formatGc,
  formatTm,
  primerDesignScienceEngine,
  type PrimerDesignOutcome,
  type PrimerPair,
  type PrimerPairPrimer,
} from "../primer-design-model";
import type { PrimerPairAddResult } from "../document-store";

interface PrimerDesignDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  /** Add both primers as one atomic compound command. */
  readonly onAdd: (pair: PrimerPair) => PrimerPairAddResult;
  /** Undo the last transaction on the active document. */
  readonly onUndo: () => boolean;
  readonly onClose: () => void;
}

/**
 * Copy through the one write-only bridge command. The sandboxed session denies
 * the web Clipboard permission, so the renderer never reaches the system
 * clipboard directly and the main process owns the write.
 */
async function copySequence(text: string): Promise<boolean> {
  const bridge = window.slapgene;
  if (bridge === undefined) return false;
  const result = await bridge.copyText({ text });
  return result.ok;
}

function primerStrandLabel(primer: PrimerPairPrimer): string {
  return primer.label === "forward"
    ? "forward strand (top strand 5′ end)"
    : "reverse strand (top strand 3′ end)";
}

function PrimerRow({
  primer,
  onCopy,
}: {
  readonly primer: PrimerPairPrimer;
  readonly onCopy: (primer: PrimerPairPrimer) => void;
}): JSX.Element {
  return (
    <tr
      data-testid={`primer-design-${primer.label}`}
      data-strand={primer.strand}
      data-binding-start={primer.bindingStart}
      data-binding-end={primer.bindingEnd}
      data-tm={primer.tmCelsius}
      data-gc={primer.gcPercent}
    >
      <th scope="row">
        <span>{primer.label === "forward" ? "Forward" : "Reverse"}</span>
        <span className="primer-pair__strand">{primerStrandLabel(primer)}</span>
      </th>
      <td>
        <code data-testid={`primer-design-${primer.label}-sequence`}>{primer.sequence}</code>
        <button
          type="button"
          className="link-button"
          data-testid={`primer-design-${primer.label}-copy`}
          aria-label={`Copy ${primer.label} primer sequence`}
          onClick={() => {
            onCopy(primer);
          }}
        >
          Copy
        </button>
      </td>
      <td data-testid={`primer-design-${primer.label}-binding`}>
        {describeBindingSpan(primer.span)} · {primerStrandLabel(primer)}
      </td>
      <td data-testid={`primer-design-${primer.label}-tm`}>{formatTm(primer.tmCelsius)}</td>
      <td data-testid={`primer-design-${primer.label}-gc`}>{formatGc(primer.gcPercent)}</td>
    </tr>
  );
}

/** The document's content fields and the target-Tm parameters. */
function designerFields(
  document: MoleculeDocument | null,
  targetTm: string,
): {
  readonly documentId: string | null;
  readonly documentResidues: string;
  readonly documentMolecule: MoleculeDocument["molecule"] | null;
  readonly documentTopology: MoleculeDocument["topology"] | null;
  readonly documentStrandedness: MoleculeDocument["strandedness"] | null;
  readonly requestedTargetTm: number | undefined;
  readonly targetTmLabel: string;
} {
  const base = documentFieldsOf(document);
  const parsed = targetTm.trim().length === 0 ? undefined : Number(targetTm);
  const celsius = parsed !== undefined && Number.isFinite(parsed) ? parsed : undefined;
  // The field starts at the operation's own default. Keeping it there sends no
  // parameter, so the operation's legacy fixed window and its best-effort
  // fallback behave exactly as before; only a moved target is requested.
  const requested =
    celsius === undefined || celsius === PRIMER_BINDING_TM_TARGET ? undefined : celsius;
  return {
    ...base,
    requestedTargetTm: requested,
    targetTmLabel: targetTm.trim().length === 0 ? String(PRIMER_BINDING_TM_TARGET) : targetTm,
  };
}

/** The document's content fields, or blanks before a document opens. */
function documentFieldsOf(document: MoleculeDocument | null): {
  readonly documentId: string | null;
  readonly documentResidues: string;
  readonly documentMolecule: MoleculeDocument["molecule"] | null;
  readonly documentTopology: MoleculeDocument["topology"] | null;
  readonly documentStrandedness: MoleculeDocument["strandedness"] | null;
} {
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

/** The active-document line, with the disjoint-range note when one applies. */
function DesignDocumentLine({
  document,
  template,
}: {
  readonly document: MoleculeDocument;
  readonly template: ReturnType<typeof choosePrimerTemplate>;
}): JSX.Element {
  return (
    <p className="modal__hint" data-testid="primer-design-document">
      Active document: {document.name}, {document.residues.length.toLocaleString("en-US")} bp,{" "}
      {document.molecule.toUpperCase()}, {document.topology}. Designing from{" "}
      {describePrimerTemplate(template)} ({template.residues.length.toLocaleString("en-US")} bases).
      {template.selectionRanges > 1
        ? ` ${String(template.selectionRanges)} disjoint selection ranges were supplied; the command refuses rather than folding them.`
        : ""}
    </p>
  );
}

/** The design operation's refusal. */
function DesignErrorLine({
  outcome,
}: {
  readonly outcome: PrimerDesignOutcome | null;
}): JSX.Element | null {
  if (outcome === null || outcome.ok) return null;
  return (
    <p
      className="modal__error"
      role="alert"
      id="primer-design-error"
      data-testid="primer-design-error"
    >
      <span data-testid="primer-design-error-code">{outcome.code}</span>: {outcome.message}
    </p>
  );
}

/** The designed pair, its copy/add/undo actions and their status lines. */
function PairPanel({
  pair,
  targetTmLabel,
  copyStatus,
  added,
  addError,
  undoNote,
  onCopy,
  onAdd,
  onUndo,
}: {
  readonly pair: PrimerPair | null;
  readonly targetTmLabel: string;
  readonly copyStatus: string | null;
  readonly added: Extract<PrimerPairAddResult, { readonly ok: true }> | null;
  readonly addError: string | null;
  readonly undoNote: string | null;
  readonly onCopy: (primer: PrimerPairPrimer) => void;
  readonly onAdd: () => void;
  readonly onUndo: () => void;
}): JSX.Element | null {
  if (pair === null) return null;
  return (
    <>
      <p className="modal__hint" data-testid="primer-design-amplicon">
        Amplicon: {pair.ampliconLength.toLocaleString("en-US")} bp, the template exactly. The
        forward primer anneals at the 5′ edge and the reverse primer at the 3′ edge, so the product
        does not extend beyond the selected region.
      </p>

      {pair.bestEffort && <BestEffortNote targetTmLabel={targetTmLabel} />}

      <table className="primer-pair" data-testid="primer-design-pair">
        <caption>The designed pair. Binding coordinates are 1-based top-strand positions.</caption>
        <thead>
          <tr>
            <th scope="col">Primer</th>
            <th scope="col">Sequence (5′ → 3′)</th>
            <th scope="col">Binding</th>
            <th scope="col">Tm</th>
            <th scope="col">GC</th>
          </tr>
        </thead>
        <tbody>
          <PrimerRow primer={pair.forward} onCopy={onCopy} />
          <PrimerRow primer={pair.reverse} onCopy={onCopy} />
        </tbody>
      </table>

      {copyStatus !== null && (
        <p className="modal__hint" role="status" data-testid="primer-design-copy-status">
          {copyStatus}
        </p>
      )}

      <div className="modal__row primer-pair__actions">
        <button
          type="button"
          className="primary-button"
          data-testid="primer-design-add"
          disabled={added !== null}
          onClick={onAdd}
        >
          Add both primers
        </button>
        <button
          type="button"
          className="link-button"
          data-testid="primer-design-undo"
          disabled={added === null}
          onClick={onUndo}
        >
          Undo addition
        </button>
        <span className="modal__hint">
          One compound command: a single undo removes both primers.
        </span>
      </div>

      {addError !== null && (
        <p className="modal__error" role="alert" data-testid="primer-design-add-error">
          {addError}
        </p>
      )}

      {added === null ? null : (
        <p className="primer-pair__added" role="status" data-testid="primer-design-added">
          Added {added.names.forward} ({describeBindingSpan(pair.forward.span)}) and{" "}
          {added.names.reverse} ({describeBindingSpan(pair.reverse.span)}) as one undoable edit.
          Undo removes both.
        </p>
      )}

      {undoNote !== null && (
        <p className="primer-pair__added" role="status" data-testid="primer-design-undone">
          {undoNote}
        </p>
      )}
    </>
  );
}

/** The best-effort warning above the pair table. */
function BestEffortNote({ targetTmLabel }: { readonly targetTmLabel: string }): JSX.Element {
  return (
    <p className="primer-pair__warning" role="alert" data-testid="primer-design-best-effort">
      <strong>Best effort.</strong> The constrained scan found no candidate meeting every constraint
      in at least one direction, so the candidate nearest the {targetTmLabel} °C target was chosen.
      Treat this pair as a starting point, not a validated assay.
    </p>
  );
}

/**
 * Read-only PCR primer pair for the active document's template.
 *
 * The pair comes from `pcr-primer-design` in this renderer process: the legacy
 * edge-binding heuristic that amplifies the selected region exactly. Adding the
 * pair submits one compound `add-primer` transaction through the core authority,
 * so one undo removes both primers and History records one node. The sequences
 * are displayed, never edited, in this slice.
 */
export function PrimerDesignDialog({
  document,
  selection,
  onAdd,
  onUndo,
  onClose,
}: PrimerDesignDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  // Captured once: adding primers changes the document, and that must not
  // re-scope the design to a different template.
  const [openedSelection] = useState(selection);
  const [targetTm, setTargetTm] = useState<string>(String(PRIMER_BINDING_TM_TARGET));
  const [outcome, setOutcome] = useState<PrimerDesignOutcome | null>(null);
  const [addResult, setAddResult] = useState<PrimerPairAddResult | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [undoNote, setUndoNote] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  const fields = designerFields(document, targetTm);
  const { documentId, documentMolecule, documentResidues, documentTopology, documentStrandedness } =
    fields;
  const { requestedTargetTm, targetTmLabel } = fields;

  const template = useMemo(() => {
    if (documentId === null) return null;
    return choosePrimerTemplate({ residues: documentResidues }, openedSelection);
  }, [documentId, documentResidues, openedSelection]);

  useEffect(() => {
    const content = identifiedSequenceContentOf({
      documentId,
      residues: documentResidues,
      molecule: documentMolecule,
      topology: documentTopology,
      strandedness: documentStrandedness,
    });
    if (content === null || template === null) {
      setOutcome(null);
      return undefined;
    }
    let cancelled = false;
    void designPrimerPair(primerDesignScienceEngine(), {
      document: content,
      selection: openedSelection,
      template,
      ...(requestedTargetTm === undefined ? {} : { targetTmCelsius: requestedTargetTm }),
    })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setOutcome({
          ok: false,
          template,
          code: "primer-design.failed",
          message: failure instanceof Error ? failure.message : "Primer design failed",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    documentId,
    documentMolecule,
    documentResidues,
    documentTopology,
    documentStrandedness,
    openedSelection,
    template,
    requestedTargetTm,
  ]);

  const copy = (primer: PrimerPairPrimer): void => {
    setCopyStatus(null);
    const label = primer.label === "forward" ? "Forward" : "Reverse";
    void copySequence(primer.sequence).then(
      (copied) => {
        setCopyStatus(
          copied
            ? `${label} primer sequence copied.`
            : "The system clipboard refused the copy; select the sequence and copy it manually.",
        );
      },
      () => {
        setCopyStatus(
          "The system clipboard refused the copy; select the sequence and copy it manually.",
        );
      },
    );
  };

  const add = (): void => {
    if (outcome === null || !outcome.ok) return;
    setAddError(null);
    setUndoNote(null);
    const result = onAdd(outcome.pair);
    setAddResult(result);
    if (!result.ok) setAddError(result.message);
  };

  const undo = (): void => {
    if (!onUndo()) {
      setAddError("Undo is not available for the active document.");
      return;
    }
    const addedName =
      addResult !== null && addResult.ok
        ? `${addResult.names.forward} and ${addResult.names.reverse}`
        : "Both primers";
    setAddResult(null);
    setAddError(null);
    setUndoNote(`Undo removed ${addedName}. History records the undo as its own node.`);
  };

  const pair = outcome !== null && outcome.ok ? outcome.pair : null;
  const added = addResult !== null && addResult.ok ? addResult : null;

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="primer-design-dialog-title"
        data-testid="primer-design-dialog"
      >
        <header className="modal__header">
          <h2 id="primer-design-dialog-title">Design PCR Primers</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null || template === null ? (
            <p className="modal__hint" data-testid="primer-design-empty-state">
              Open a DNA document first. The tool reads the active document from the core authority
              and never substitutes a sample sequence.
            </p>
          ) : (
            <>
              <DesignDocumentLine document={document} template={template} />

              <DesignErrorLine outcome={outcome} />

              <label className="modal__field">
                <span>Target Tm (°C)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="100"
                  value={targetTm}
                  onChange={(event) => {
                    setTargetTm(event.target.value);
                  }}
                  data-testid="primer-design-target-tm"
                />
              </label>
              <p className="modal__hint" data-testid="primer-design-target-tm-note">
                The operation centres its Tm window ±2 °C around this target and uses it for the
                best-effort fallback. The value starts at the operation&apos;s own default (
                {String(PRIMER_BINDING_TM_TARGET)} °C); keeping it there sends no parameter, so the
                legacy answer is unchanged. A target this template cannot reach is refused by name.
              </p>

              <PairPanel
                pair={pair}
                targetTmLabel={targetTmLabel}
                copyStatus={copyStatus}
                added={added}
                addError={addError}
                undoNote={undoNote}
                onCopy={copy}
                onAdd={add}
                onUndo={undo}
              />

              <div className="primer-pair__limits" data-testid="primer-design-unavailable">
                <h3>Model and limits</h3>
                <ul>
                  <li>
                    This is the <strong>legacy edge-binding heuristic</strong>, not primer3. It
                    reproduces SnapGene&apos;s &quot;Choose PCR Primers&quot; edge pair over a fixed
                    18–30 bp binding length, a Tm window of ±2 °C around the target (58–62 °C by
                    default), GC 40–60 % and a 3′ G/C-run clamp.
                  </li>
                  <li>
                    It designs <strong>only to amplify the template</strong>: the amplicon is the
                    selected region exactly. It does not place internal primers, extend a product
                    beyond the selection or design overlap-extension tails.
                  </li>
                  <li>
                    It does{" "}
                    <strong>
                      not check off-target binding, hairpins, homodimers, heterodimers or ordering
                      suitability
                    </strong>
                    . The R5g oligo operations (`oligo-hairpin`, `oligo-homodimer`,
                    `oligo-heterodimer`) are the separate value source for those properties; this
                    dialog does not call them.
                  </li>
                  <li>
                    The <strong>target Tm</strong> is sent to the operation, which centres its
                    window ±2 °C around it over a fixed 18–30 bp binding length, GC 40–60 % and a 3′
                    G/C-run clamp. A target this template cannot reach is refused by name, and the
                    displayed sequences stay read-only.
                  </li>
                </ul>
              </div>
            </>
          )}
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}
