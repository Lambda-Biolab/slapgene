import { useEffect, useMemo, useState, type JSX } from "react";
import type { MoleculeDocument } from "@slapgene/core";

import type { CreateDocumentPayload, DocumentCreateResponse } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import {
  analyseDeleteFragment,
  formatPosition,
  type DeleteFragmentAnalysis,
} from "../delete-fragment-model";
import { selectedEnzymeDefinitions } from "../enzyme-model";
import { ProductPreview } from "./wizard/ProductPreview";
import { WizardQuadrant, WizardQuadrants } from "./wizard/WizardQuadrants";
import { WizardShell } from "./wizard/WizardShell";
import "./insert-ligation-dialog.css";
import "./delete-fragment-dialog.css";

interface DeleteFragmentDialogProps {
  readonly document: MoleculeDocument | null;
  readonly enzymeNames: readonly string[];
  readonly busy: boolean;
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
  readonly onClose: () => void;
}

const TESTID = "cloning-dialog";
const MODE = "delete-fragment";

/**
 * The refusal codes that mean the deletion plan is still incomplete, not that
 * the science refused the chosen reaction. Every other code stays a real
 * refusal in the readiness cell.
 */
const INCOMPLETE_CODES = new Set([
  "cloning.delete.cut-count",
  "cloning.delete.cut-missing",
  "cloning.delete.no-enzymes",
]);

function guidance(analysis: DeleteFragmentAnalysis): string | null {
  if (analysis.refusal === null) return null;
  switch (analysis.refusal.code) {
    case "cloning.delete.cut-count":
      return analysis.cuts.length === 0
        ? "No cut is available for the chosen enzymes. Choose enzymes with Ctrl+E, then select the two cuts that bound the fragment to delete."
        : `${analysis.refusal.message}. Check the two rows that bound the fragment to delete; the first checked cut is the fragment's start, the second its end.`;
    case "cloning.delete.no-enzymes":
      return "No enzymes are selected for this session. Use Enzymes ▸ Choose Enzymes… (Ctrl+E) to choose from the full digest catalog.";
    default:
      return null;
  }
}

function readinessState(analysis: DeleteFragmentAnalysis): "ready" | "pending" | "refused" {
  if (analysis.payload !== null) return "ready";
  if (analysis.refusal === null) return "pending";
  return INCOMPLETE_CODES.has(analysis.refusal.code) ? "pending" : "refused";
}

/**
 * Delete Restriction Fragment.
 *
 * The cut rows are `cloning-digest`'s own cuts for the session's enzyme
 * selection, one row per science cut. Checking a row appends it to the
 * selection in check order; exactly two cuts bound the deleted arc, and the
 * second cut may be behind the first so the deleted fragment wraps the origin.
 * The preview, the destroyed sites and the product payload are
 * `delete-fragment-model`'s output, which is the science's output; this
 * component renders and submits, it computes no biology.
 *
 * The workspace uses the shared cloning shell and four-cell grid without a
 * step strip: deletion is one workspace, so no Vector or Product tabs are
 * fabricated. The upper-left cell previews the exact create payload through the
 * shared passive OVE product preview and its viewer controls; the upper-right
 * cell owns the source facts and native cut checkboxes; the lower-left states
 * the deletion facts the science published; the lower-right carries the product
 * summary. The one blocker or remedy lives in the footer beside Cancel and
 * Create product.
 *
 * A refused join keeps the science code and message verbatim and disables
 * creation. The source document is never modified: the product is one new
 * document through the ordinary create channel.
 */
function destroyedSitesText(sites: readonly string[]): string {
  return sites.length === 0 ? "none" : sites.join(", ");
}

function ProductSummary({
  analysis,
}: {
  readonly analysis: ReturnType<typeof analyseDeleteFragment>;
}): JSX.Element {
  const product = analysis.product;
  const features = analysis.features;
  return (
    <p className="modal__hint" data-testid="cloning-product-summary">
      <span data-testid="cloning-product-length">
        {product === null ? "—" : `${product.length.toLocaleString("en-US")} bp`}
      </span>{" "}
      ·{" "}
      <span data-testid="cloning-product-topology">
        {product === null ? "—" : product.topology}
      </span>
      {features !== null && (
        <>
          {" "}
          · {features.kept} feature
          {features.kept === 1 ? "" : "s"} kept, {features.dropped} dropped
        </>
      )}
    </p>
  );
}

function DeleteDocumentLine({
  document,
  enzymeNames,
}: {
  readonly document: MoleculeDocument;
  readonly enzymeNames: readonly string[];
}): JSX.Element {
  return (
    <div className="cloning-source">
      <h3 className="cloning-cell__title">Source document</h3>
      <p className="modal__hint" data-testid="cloning-document">
        {document.name}, {document.residues.length.toLocaleString("en-US")} bp,{" "}
        {document.molecule.toUpperCase()}, {document.topology} · enzymes:{" "}
        {enzymeNames.length === 0 ? "none" : enzymeNames.join(" + ")}
      </p>
    </div>
  );
}

function DeleteCuts({
  analysis,
  selected,
  onToggle,
}: {
  readonly analysis: DeleteFragmentAnalysis;
  readonly selected: readonly string[];
  readonly onToggle: (id: string, checked: boolean) => void;
}): JSX.Element {
  return (
    <section className="cloning-section" aria-labelledby="cloning-delete-cuts-title">
      <h3 className="cloning-cell__title" id="cloning-delete-cuts-title">
        Restriction sites
      </h3>
      {analysis.cuts.length > 0 && (
        <ul className="cloning-cut-list" aria-label="Vector cuts">
          {analysis.cuts.map((cut) => (
            <li key={cut.id} className="cloning-cut" data-testid="cloning-vector-cut">
              <label className="cloning-cut__label">
                <input
                  type="checkbox"
                  checked={selected.includes(cut.id)}
                  onChange={(event) => {
                    onToggle(cut.id, event.target.checked);
                  }}
                />
                <span className="data-table__mono" data-testid="cloning-vector-cut-enzyme">
                  {cut.enzyme}
                </span>
                <span className="data-table__mono" data-testid="cloning-vector-cut-position">
                  {formatPosition(cut.position)}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DeleteOverview({ analysis }: { readonly analysis: DeleteFragmentAnalysis }): JSX.Element {
  return (
    <section
      className="cloning-overview delete-fragment-overview"
      aria-labelledby="cloning-delete-overview-title"
    >
      <h3 className="cloning-cell__title" id="cloning-delete-overview-title">
        Deletion overview
      </h3>
      {analysis.removed !== null && (
        <p className="modal__hint" data-testid="cloning-removed-fragment">
          Fragment to delete: {analysis.removed.label} ·{" "}
          {analysis.removed.length.toLocaleString("en-US")} bp
        </p>
      )}
      <p className="modal__hint" data-testid="cloning-destroyed-sites">
        Sites destroyed by the join: {destroyedSitesText(analysis.destroyedSites)}
      </p>
    </section>
  );
}

function DeleteReadiness({ analysis }: { readonly analysis: DeleteFragmentAnalysis }): JSX.Element {
  return (
    <section
      className="cloning-readiness"
      aria-labelledby="cloning-readiness-title"
      data-testid="cloning-readiness"
      data-state={readinessState(analysis)}
    >
      <h3 className="cloning-cell__title" id="cloning-readiness-title">
        Product
      </h3>
      <ProductSummary analysis={analysis} />
      {analysis.name !== null && analysis.refusal === null && (
        <p className="modal__hint" data-testid="cloning-product-name">
          New document: {analysis.name}. The product is created as one new document; the source is
          not edited.
        </p>
      )}
    </section>
  );
}

function noProductMessage(analysis: ReturnType<typeof analyseDeleteFragment>): string {
  if (analysis.refusal === null) return "The wizard has no product to create yet";
  return `${analysis.refusal.code}: ${analysis.refusal.message}`;
}

/** The create payload with the product's History node, when the model has one. */
function creationPayload(
  payload: CreateDocumentPayload,
  history: ReturnType<typeof analyseDeleteFragment>["history"],
): CreateDocumentPayload {
  return history === null ? payload : { ...payload, creation: history };
}

function createFailedMessage(
  response: { readonly code: string; readonly message: string } | null,
): string {
  if (response === null) return "The document service did not respond";
  return `${response.code}: ${response.message}`;
}

export function DeleteFragmentDialog({
  document,
  enzymeNames,
  busy,
  onCreate,
  onClose,
}: DeleteFragmentDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);

  const enzymes = useMemo(() => selectedEnzymeDefinitions(enzymeNames), [enzymeNames]);
  const analysis = useMemo(
    () => analyseDeleteFragment(document, enzymes, selected),
    [document, enzymes, selected],
  );

  // Reason: the shared shell owns the dialog element attributes; the delete
  // dialog keeps its existing structural identity hook without changing the
  // shared shell's API or behavior.
  useEffect(() => {
    dialogRef.current?.setAttribute("data-mode", MODE);
  }, [dialogRef]);

  const toggle = (id: string, checked: boolean): void => {
    setCreateError(null);
    setSelected((current) =>
      checked
        ? [...current.filter((entry) => entry !== id), id]
        : current.filter((entry) => entry !== id),
    );
  };

  const hint = guidance(analysis);
  // Reason: the empty-document state carries its own explanation; the model's
  // no-document refusal belongs to the body guard, not a second footer alert.
  const refusal =
    document !== null && analysis.refusal !== null && hint === null ? analysis.refusal : null;

  const submit = async (): Promise<void> => {
    if (analysis.payload === null) {
      setCreateError(noProductMessage(analysis));
      return;
    }
    setCreateError(null);
    // The product's first History node names the operation, enzymes, cuts and
    // sizes; a plain create keeps the core root event.
    const response = await onCreate(creationPayload(analysis.payload, analysis.history));
    if (response === null || !response.ok) {
      setCreateError(createFailedMessage(response));
      return;
    }
    onClose();
  };

  const footer = (
    <>
      {hint !== null ? (
        <p
          className="modal__hint cloning-footer__reason"
          role="status"
          data-testid="cloning-guidance"
        >
          {hint}
        </p>
      ) : refusal !== null ? (
        <p
          className="modal__error cloning-footer__reason"
          role="alert"
          data-testid="cloning-refusal"
        >
          <span data-testid="cloning-refusal-code">{refusal.code}</span>: {refusal.message}
        </p>
      ) : null}
      <button type="button" className="link-button cloning-footer__action" onClick={onClose}>
        Cancel
      </button>
      <button
        type="button"
        className="primary-button cloning-footer__action"
        disabled={busy || analysis.payload === null}
        onClick={() => {
          void submit();
        }}
        data-testid="cloning-product-create"
      >
        Create product
      </button>
    </>
  );

  const shellHint = (
    <span data-testid="cloning-enzyme-hint">
      Cut rows below are cloning-digest&apos;s cuts for the session&apos;s enzymes. Check exactly
      two: the arc from the first checked cut to the second is deleted. Use Ctrl+E to change the
      enzymes; the source document is left unchanged.
    </span>
  );

  const workspace =
    document === null ? (
      <p className="modal__hint" data-testid="cloning-empty-state">
        Open a DNA document first. The wizard reads the active document from the core authority and
        never substitutes a sample sequence.
      </p>
    ) : (
      <WizardQuadrants testId="cloning-quad-delete" layout="vector">
        <WizardQuadrant quadrant="dna" modifier="dna" testId="cloning-quad-delete-dna">
          <ProductPreview
            payload={analysis.payload}
            fill
            label="Proposed product"
            testId="cloning-product-preview"
            emptyReason="The product preview appears once the plan is ready."
          />
        </WizardQuadrant>
        <WizardQuadrant quadrant="config" modifier="config" testId="cloning-quad-delete-config">
          <div className="cloning-config">
            <DeleteDocumentLine document={document} enzymeNames={enzymeNames} />
            <DeleteCuts analysis={analysis} selected={selected} onToggle={toggle} />
          </div>
        </WizardQuadrant>
        <WizardQuadrant
          quadrant="primers"
          modifier="schematic"
          testId="cloning-quad-delete-schematic"
        >
          <DeleteOverview analysis={analysis} />
        </WizardQuadrant>
        <WizardQuadrant
          quadrant="validation"
          modifier="readiness"
          testId="cloning-quad-delete-readiness"
        >
          <DeleteReadiness analysis={analysis} />
        </WizardQuadrant>
      </WizardQuadrants>
    );

  return (
    <WizardShell
      dialogRef={dialogRef}
      title="Delete Restriction Fragment"
      titleId="cloning-dialog-title"
      dialogTestId={TESTID}
      hintTestId="cloning-hint"
      className="assembly-modal"
      hint={shellHint}
      onClose={onClose}
      footer={footer}
      testIdPrefix="cloning"
    >
      <>
        {workspace}
        {createError !== null && (
          <p className="modal__error" role="alert" data-testid="cloning-create-error">
            {createError}
          </p>
        )}
      </>
    </WizardShell>
  );
}
