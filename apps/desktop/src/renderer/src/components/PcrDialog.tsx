import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";
import { PCR_POLYMERASES } from "@slapgene/science";

import type { CreateDocumentPayload, DocumentCreateResponse } from "../../../shared/ipc";
import { createPayloadFromProduct } from "../../../shared/document-creation";
import { useDialogFocus } from "../dialog-focus";
import { ViewerControls, useViewerControls } from "./PlasmidViewControls";
import { STATIC_PREVIEW_UNSUPPORTED_DISPLAY, StaticMapPreview } from "./StaticMapPreview";
import { WizardNotice } from "./wizard/WizardNotice";
import { WizardShell } from "./wizard/WizardShell";
import "./sequence-tool-dialog.css";
import {
  annotationStrandMismatch,
  defaultProductName,
  describeAnnealing,
  describePolymerase,
  describePrimerAnnotation,
  emptyPcrTemplate,
  pcrProvenanceRecord,
  pcrScienceEngine,
  pcrTemplateFromDocument,
  previewProduct,
  primerAnnotations,
  runAmplification,
  runInversePcr,
  runOverlapExtension,
  selectPrimerAnnotation,
  typedPrimer,
  type PcrFragmentRequest,
  type PcrMode,
  type PcrOutcome,
  type PcrPrimerAnnotation,
  type PcrPrimerChoice,
  type PcrProductTopology,
  type PcrProvenancePart,
  type PcrTemplate,
} from "../pcr-model";

interface PcrDialogProps {
  /** Every open document; the active one is the amplify/inverse template. */
  readonly documents: readonly MoleculeDocument[];
  readonly activeDocument: MoleculeDocument | null;
  readonly initialMode: PcrMode;
  readonly busy: boolean;
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
  readonly onClose: () => void;
}

const MODE_ORDER: readonly PcrMode[] = ["amplify", "inverse", "overlap"];

const MODE_LABELS: Readonly<Record<PcrMode, string>> = {
  amplify: "Amplify",
  inverse: "Inverse PCR",
  overlap: "Overlap extension",
};

/** The shared shell's step shapes for the three PCR modes. */
const MODE_STEPS: readonly { readonly id: PcrMode; readonly label: string }[] = MODE_ORDER.map(
  (id) => ({ id, label: MODE_LABELS[id] }),
);

/** The UI is bounded: two fragments by default and four at most. */
const MINIMUM_FRAGMENTS = 2;
const MAXIMUM_FRAGMENTS = 4;

interface FragmentDraft {
  readonly documentId: string | null;
  readonly forwardPrimer: string;
  readonly reversePrimer: string;
}

function initialFragments(documents: readonly MoleculeDocument[]): readonly FragmentDraft[] {
  const first = documents[0] ?? null;
  const second = documents[1] ?? first;
  return [
    { documentId: first?.documentId ?? null, forwardPrimer: "", reversePrimer: "" },
    { documentId: second?.documentId ?? null, forwardPrimer: "", reversePrimer: "" },
  ];
}

function SourceLine({ choice }: { readonly choice: PcrPrimerChoice }): JSX.Element | null {
  if (choice.annotation === null) {
    return (
      <span className="modal__hint" data-testid="pcr-annotation-source">
        Typed sequence; no document annotation is the source.
      </span>
    );
  }
  return (
    <span className="modal__hint" data-testid="pcr-annotation-source">
      {describePrimerAnnotation(choice.annotation)}
    </span>
  );
}

/** The primer input an annealing refusal names, so only that field is marked. */
function refusedPrimerSlot(outcome: PcrOutcome | null): "forward" | "reverse" | null {
  if (outcome === null || outcome.ok) return null;
  if (outcome.code === "science.pcr.forward-primer-not-annealed") return "forward";
  if (outcome.code === "science.pcr.reverse-primer-not-annealed") return "reverse";
  if (outcome.code === "science.pcr.primer-orientation-mismatch") {
    return outcome.message.includes("forward primer") ? "forward" : "reverse";
  }
  return null;
}

function PrimerField({
  slot,
  label,
  choice,
  annotations,
  onChange,
  invalid,
  errorId,
}: {
  readonly slot: "forward" | "reverse";
  readonly label: string;
  readonly choice: PcrPrimerChoice;
  readonly annotations: readonly PcrPrimerAnnotation[];
  readonly onChange: (choice: PcrPrimerChoice) => void;
  /** True when the operation's diagnostic names this primer. */
  readonly invalid: boolean;
  /** The refusal paragraph that names which primer did not anneal, if any. */
  readonly errorId: string | null;
}): JSX.Element {
  const mismatch = annotationStrandMismatch(choice.annotation, slot);
  const selectedId = choice.annotation?.primerId ?? "";
  return (
    <div className="pcr-primer">
      <label className="modal__field">
        <span>{label}</span>
        <input
          value={choice.sequence}
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby={errorId ?? undefined}
          onChange={(event) => {
            onChange(typedPrimer(event.target.value));
          }}
          data-testid={`pcr-${slot}-primer`}
        />
      </label>
      <label className="modal__field">
        <span>{label} source</span>
        <select
          value={selectedId}
          onChange={(event) => {
            const annotation =
              annotations.find((entry) => entry.primerId === event.target.value) ?? null;
            onChange(
              annotation === null
                ? typedPrimer(choice.sequence)
                : selectPrimerAnnotation(annotation),
            );
          }}
          data-testid={`pcr-${slot}-annotation`}
        >
          <option value="">
            {annotations.length === 0 ? "No primers in this document" : "Typed sequence"}
          </option>
          {annotations.map((annotation) => (
            <option key={annotation.primerId} value={annotation.primerId}>
              {describePrimerAnnotation(annotation)}
            </option>
          ))}
        </select>
      </label>
      <SourceLine choice={choice} />
      {mismatch && (
        <p className="pcr-primer__warning" data-testid={`pcr-${slot}-strand-warning`}>
          This annotation is a {choice.annotation?.strand ?? "other"} primer, but the {slot} primer
          must anneal to the {slot === "forward" ? "bottom" : "top"} strand. The sequence is copied
          unchanged, so the PCR operation will refuse it by name.
        </p>
      )}
    </div>
  );
}

function ResultBlock({
  outcome,
  documents,
}: {
  readonly outcome: PcrOutcome;
  readonly documents: readonly MoleculeDocument[];
}): JSX.Element {
  if (!outcome.ok) {
    return (
      <p className="modal__error" role="alert" id="pcr-error" data-testid="pcr-error">
        <span data-testid="pcr-error-code">{outcome.code}</span>: {outcome.message}
      </p>
    );
  }
  const preview = previewProduct(outcome.product);
  const annealingSummary =
    outcome.mode === "overlap"
      ? "Each fragment's primers anneal by their exact 3′ footprint; any 5′ overlap tail is kept in the fused product."
      : outcome.annealing === null
        ? "Both primers anneal over their whole length, so there is no 5′ tail."
        : `${describeAnnealing("Forward", outcome.annealing.forward)} ${describeAnnealing(
            "Reverse",
            outcome.annealing.reverse,
          )}`;
  const summary = [
    `Product: ${outcome.length.toLocaleString("en-US")} bp from ${String(
      outcome.templateCount,
    )} template${outcome.templateCount === 1 ? "" : "s"}${
      outcome.junctions === null
        ? ""
        : `, ${String(outcome.junctions)} junction${outcome.junctions === 1 ? "" : "s"}`
    }.`,
    annealingSummary,
    outcome.polymerase === null ? "" : describePolymerase(outcome.polymerase),
  ]
    .filter((part) => part.length > 0)
    .join(" ");
  return (
    <div className="pcr-result" data-testid="pcr-result">
      <WizardNotice kind="notice" testId="pcr-result-summary">
        {summary}
      </WizardNotice>
      <p className="pcr-result__length" data-testid="pcr-product-length">
        {outcome.length.toLocaleString("en-US")} bp
      </p>
      <code className="pcr-result__sequence" data-testid="pcr-product-sequence">
        {preview.text}
      </code>
      {preview.truncated && (
        <p className="modal__hint" data-testid="pcr-product-truncated">
          Showing the first {String(preview.text.length)} of {preview.total.toLocaleString("en-US")}{" "}
          bases. The new document holds the whole product.
        </p>
      )}
      <p className="modal__hint" data-testid="pcr-result-sources">
        Templates: {documents.map((document) => document.name).join(", ")}
      </p>
    </div>
  );
}

/**
 * Read-only map of the PCR product under the shared circular/linear and Display
 * controls. The residues are the operation's product, copied unchanged; only
 * the view changes. A draft document is used so the static-map recipe needs no
 * workspace session and nothing here becomes the created document.
 */
function ProductMapPreview({
  residues,
  topology,
}: {
  readonly residues: string;
  readonly topology: PcrProductTopology;
}): JSX.Element {
  const document = useMemo(
    () =>
      moleculeDocumentFromDraft({
        documentId: "pcr-product-preview",
        name: "PCR product",
        molecule: "dna",
        topology,
        residues,
      }),
    [residues, topology],
  );
  const [controls] = useViewerControls("preview:pcr-product", topology);
  return (
    <div className="pcr-result__map" data-testid="pcr-product-map">
      <ViewerControls
        surfaceKey="preview:pcr-product"
        topology={topology}
        compact
        unsupported={STATIC_PREVIEW_UNSUPPORTED_DISPLAY}
      />
      <StaticMapPreview
        document={document}
        label="Product map"
        testId="pcr-product-preview"
        orientation={controls.orientation}
        display={controls.display}
      />
    </div>
  );
}

/** One PCR input part the run actually used, named for provenance. */
function provenancePartsFor(
  mode: PcrMode,
  parts: {
    readonly fragments: readonly FragmentDraft[];
    readonly template: PcrTemplate | null;
    readonly forward: PcrPrimerChoice;
    readonly reverse: PcrPrimerChoice;
    readonly templateOf: (draft: FragmentDraft) => PcrTemplate;
  },
): readonly PcrProvenancePart[] {
  if (mode !== "overlap") {
    return [
      {
        templateName: parts.template?.name ?? "",
        forwardPrimer: parts.forward.sequence,
        reversePrimer: parts.reverse.sequence,
      },
    ];
  }
  return parts.fragments.map((draft) => ({
    templateName: parts.templateOf(draft).name,
    forwardPrimer: draft.forwardPrimer,
    reversePrimer: draft.reversePrimer,
  }));
}

/** Run the operation the dialog's mode names; null when no template exists. */
async function runPcrFor(
  mode: PcrMode,
  parts: {
    readonly fragments: readonly FragmentDraft[];
    readonly template: PcrTemplate | null;
    readonly forward: PcrPrimerChoice;
    readonly reverse: PcrPrimerChoice;
    readonly polymerase: string;
    readonly templateOf: (draft: FragmentDraft) => PcrTemplate;
  },
): Promise<PcrOutcome | null> {
  if (mode === "overlap") {
    const requests: PcrFragmentRequest[] = parts.fragments.map((draft) => ({
      template: parts.templateOf(draft),
      forwardPrimer: draft.forwardPrimer,
      reversePrimer: draft.reversePrimer,
    }));
    return runOverlapExtension(pcrScienceEngine(), requests);
  }
  if (parts.template === null) return null;
  if (mode === "inverse") {
    return runInversePcr(pcrScienceEngine(), {
      template: parts.template,
      forwardPrimer: parts.forward.sequence,
      reversePrimer: parts.reverse.sequence,
    });
  }
  return runAmplification(
    pcrScienceEngine(),
    {
      template: parts.template,
      forwardPrimer: parts.forward.sequence,
      reversePrimer: parts.reverse.sequence,
    },
    parts.polymerase,
  );
}

/** The template names a successful run records on the product. */
function templateNamesFor(
  mode: PcrMode,
  fragments: readonly FragmentDraft[],
  template: PcrTemplate | null,
  templateOf: (draft: FragmentDraft) => PcrTemplate,
): readonly string[] {
  if (mode !== "overlap") return [template?.name ?? ""];
  return fragments.map((draft) => templateOf(draft).name);
}

/** The documents a result block draws rows for. */
function resultDocuments(
  mode: PcrMode,
  fragments: readonly FragmentDraft[],
  dnaDocuments: readonly MoleculeDocument[],
  openedDocument: MoleculeDocument | null,
): readonly MoleculeDocument[] {
  if (mode !== "overlap") {
    return openedDocument === null ? [] : [openedDocument];
  }
  return fragments
    .map((draft) => dnaDocuments.find((document) => document.documentId === draft.documentId))
    .filter((document): document is MoleculeDocument => document !== undefined);
}

type PcrCreateOutcome =
  | { readonly ok: true; readonly status: string }
  | { readonly ok: false; readonly error: string };

/** Create the product and build its status sentence, or the failure text. */
async function submitPcrProduct(input: {
  readonly outcome: Extract<PcrOutcome, { readonly ok: true }>;
  readonly parts: readonly PcrProvenancePart[];
  readonly productName: string;
  readonly productTopology: PcrProductTopology;
  readonly names: readonly string[];
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
}): Promise<PcrCreateOutcome> {
  const payload = createPayloadFromProduct({
    product: input.outcome.product,
    name:
      input.productName.trim().length === 0
        ? defaultProductName(input.outcome.mode, input.names, input.outcome.length)
        : input.productName,
    topology: input.productTopology,
    provenance: [
      pcrProvenanceRecord({
        mode: input.outcome.mode,
        parts: input.parts,
        polymeraseName: input.outcome.polymerase?.name ?? null,
        length: input.outcome.length,
        annealing: input.outcome.annealing,
      }),
    ],
  });
  const response = await input.onCreate(payload);
  if (response === null) return { ok: false, error: "The document service did not respond" };
  if (!response.ok) return { ok: false, error: `${response.code}: ${response.message}` };
  return { ok: true, status: createdStatus(payload, input.outcome) };
}

/** The status sentence a created product publishes. */
function createdStatus(
  payload: CreateDocumentPayload,
  outcome: Extract<PcrOutcome, { readonly ok: true }>,
): string {
  const historyNote =
    outcome.mode === "overlap"
      ? "History records one event naming the templates and their primers."
      : outcome.polymerase === null
        ? "History records one event naming the template and both primers."
        : `History records one event naming the template, both primers and the ${outcome.polymerase.name} polymerase.`;
  const unchanged =
    outcome.mode === "overlap" ? "The templates are unchanged." : "The template is unchanged.";
  return `Created ${payload.name} as a new ${payload.topology} DNA document with ${outcome.length.toLocaleString("en-US")} bp. ${unchanged} ${historyNote}`;
}

/** The chosen template's line, the primer pair and the polymerase choice. */
function TemplatePanel({
  openedDocument,
  template,
  mode,
  activeIsCircular,
  forward,
  reverse,
  annotations,
  refusedPrimer,
  polymerase,
  chosenPolymerase,
  onForward,
  onReverse,
  onPolymerase,
}: {
  readonly openedDocument: MoleculeDocument | null;
  readonly template: PcrTemplate | null;
  readonly mode: PcrMode;
  readonly activeIsCircular: boolean;
  readonly forward: PcrPrimerChoice;
  readonly reverse: PcrPrimerChoice;
  readonly annotations: ReturnType<typeof primerAnnotations>;
  readonly refusedPrimer: "forward" | "reverse" | null;
  readonly polymerase: string;
  readonly chosenPolymerase: (typeof PCR_POLYMERASES)[number] | null;
  readonly onForward: (choice: PcrPrimerChoice) => void;
  readonly onReverse: (choice: PcrPrimerChoice) => void;
  readonly onPolymerase: (id: string) => void;
}): JSX.Element | null {
  if (template === null || mode === "overlap") return null;
  return (
    <>
      <p className="modal__hint" data-testid="pcr-template">
        Template: {openedDocument?.name}, {template.residues.length.toLocaleString("en-US")} bp,{" "}
        {template.molecule.toUpperCase()}, {template.topology}. The circular flag is the document
        topology; a linear template is never sliced across an origin.
      </p>
      {mode === "inverse" && !activeIsCircular && (
        <p className="modal__hint" data-testid="pcr-inverse-linear">
          Inverse PCR needs a circular template. This document is linear, so the operation will
          refuse the request by name instead of treating it as a circle.
        </p>
      )}
      <div className="modal__row">
        <PrimerField
          slot="forward"
          label="Forward primer (5′ → 3′)"
          choice={forward}
          annotations={annotations}
          onChange={onForward}
          invalid={refusedPrimer === "forward"}
          errorId={refusedPrimer === "forward" ? "pcr-error" : null}
        />
        <PrimerField
          slot="reverse"
          label="Reverse primer (5′ → 3′)"
          choice={reverse}
          annotations={annotations}
          onChange={onReverse}
          invalid={refusedPrimer === "reverse"}
          errorId={refusedPrimer === "reverse" ? "pcr-error" : null}
        />
      </div>
      <PolymerasePanel
        mode={mode}
        polymerase={polymerase}
        chosen={chosenPolymerase}
        onPolymerase={onPolymerase}
      />
    </>
  );
}

/** The polymerase selector and what the chosen enzyme does to the product ends. */
function PolymerasePanel({
  mode,
  polymerase,
  chosen,
  onPolymerase,
}: {
  readonly mode: PcrMode;
  readonly polymerase: string;
  readonly chosen: (typeof PCR_POLYMERASES)[number] | null;
  readonly onPolymerase: (id: string) => void;
}): JSX.Element | null {
  if (mode !== "amplify") return null;
  return (
    <>
      <label className="modal__field">
        <span>Polymerase</span>
        <select
          value={polymerase}
          onChange={(event) => {
            onPolymerase(event.target.value);
          }}
          data-testid="pcr-polymerase"
        >
          {PCR_POLYMERASES.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
          <option value="not-a-polymerase">
            Unsupported polymerase (sent unchanged for its named refusal)
          </option>
        </select>
      </label>
      <p className="modal__hint" data-testid="pcr-polymerase-note">
        {polymeraseNote(chosen)}
      </p>
    </>
  );
}

/** The note under the polymerase selector. */
function polymeraseNote(chosen: (typeof PCR_POLYMERASES)[number] | null): string {
  if (chosen === null) {
    return "This polymerase id is not supported. Run sends it to the operation unchanged so the refusal names it.";
  }
  if (chosen.threePrimeAddition === "") {
    return `${chosen.name} leaves blunt product ends.`;
  }
  return `${chosen.name} adds a non-templated 3' ${chosen.threePrimeAddition} overhang to both product ends.`;
}

/** The per-fragment rows of an overlap-extension run. */
function OverlapPanel({
  fragments,
  dnaDocuments,
  onUpdate,
  onRemove,
  onAdd,
}: {
  readonly fragments: readonly FragmentDraft[];
  readonly dnaDocuments: readonly MoleculeDocument[];
  readonly onUpdate: (index: number, patch: Partial<FragmentDraft>) => void;
  readonly onRemove: (index: number) => void;
  readonly onAdd: () => void;
}): JSX.Element {
  return (
    <>
      <p className="modal__hint" data-testid="pcr-overlap-rule">
        Each fragment is amplified from one open DNA document with its own primer pair, then the
        products are fused at the longest exact terminal overlap. A fragment without a chosen
        document or primer pair is sent as-is, so the operation&apos;s named diagnostic is the
        refusal.
      </p>
      {fragments.map((draft, index) => (
        <fieldset key={index} className="pcr-fragment" data-testid={`pcr-fragment-${index}`}>
          <legend>Fragment {index + 1}</legend>
          <label className="modal__field">
            <span>Template</span>
            <select
              value={draft.documentId ?? ""}
              onChange={(event) => {
                onUpdate(index, {
                  documentId: event.target.value === "" ? null : event.target.value,
                });
              }}
              data-testid={`pcr-fragment-template-${index}`}
            >
              <option value="">No template</option>
              {dnaDocuments.map((document) => (
                <option key={document.documentId} value={document.documentId}>
                  {document.name} ({document.topology})
                </option>
              ))}
            </select>
          </label>
          <label className="modal__field">
            <span>Forward primer (5′ → 3′)</span>
            <input
              value={draft.forwardPrimer}
              spellCheck={false}
              onChange={(event) => {
                onUpdate(index, { forwardPrimer: event.target.value });
              }}
              data-testid={`pcr-fragment-forward-${index}`}
            />
          </label>
          <label className="modal__field">
            <span>Reverse primer (5′ → 3′)</span>
            <input
              value={draft.reversePrimer}
              spellCheck={false}
              onChange={(event) => {
                onUpdate(index, { reversePrimer: event.target.value });
              }}
              data-testid={`pcr-fragment-reverse-${index}`}
            />
          </label>
          <button
            type="button"
            className="link-button"
            disabled={fragments.length <= MINIMUM_FRAGMENTS}
            onClick={() => {
              onRemove(index);
            }}
            data-testid={`pcr-fragment-remove-${index}`}
          >
            Remove fragment {index + 1}
          </button>
        </fieldset>
      ))}
      <div className="modal__row">
        <button
          type="button"
          className="link-button"
          disabled={fragments.length >= MAXIMUM_FRAGMENTS}
          onClick={onAdd}
          data-testid="pcr-fragment-add"
        >
          Add fragment
        </button>
        <span className="modal__hint">
          {fragments.length} of at most {MAXIMUM_FRAGMENTS} fragments; knowledge of the exact
          overlap is the operation&apos;s, not the dialog&apos;s.
        </span>
      </div>
    </>
  );
}

/** The product panel: name, topology, preview, create and its status lines. */
function PcrProductPanel({
  outcome,
  productName,
  productTopology,
  busy,
  createError,
  createStatus,
  onCreateName,
  onTopology,
  onCreate,
}: {
  readonly outcome: PcrOutcome | null;
  readonly productName: string;
  readonly productTopology: PcrProductTopology;
  readonly busy: boolean;
  readonly createError: string | null;
  readonly createStatus: string | null;
  readonly onCreateName: (name: string) => void;
  readonly onTopology: (topology: PcrProductTopology) => void;
  readonly onCreate: () => void;
}): JSX.Element | null {
  if (outcome === null || !outcome.ok) return null;
  return (
    <div className="pcr-product" data-testid="pcr-product">
      <h3>New document</h3>
      <p className="modal__hint">
        The product is created through the same create channel as File ▸ New DNA or RNA File…: one
        new document at revision 0 whose History records this PCR run, with the template, both
        primers and the polymerase. The template keeps its revision, residues and annotations, and
        undo in the product never touches it.
      </p>
      <label className="modal__field">
        <span>Name</span>
        <input
          value={productName}
          spellCheck={false}
          onChange={(event) => {
            onCreateName(event.target.value);
          }}
          data-testid="pcr-product-name"
        />
      </label>
      <label className="modal__field">
        <span>Topology</span>
        <select
          value={productTopology}
          onChange={(event) => {
            onTopology(event.target.value === "circular" ? "circular" : "linear");
          }}
          data-testid="pcr-product-topology"
        >
          <option value="linear">Linear</option>
          <option value="circular">Circular</option>
        </select>
      </label>
      <p className="modal__hint" data-testid="pcr-product-topology-note">
        A PCR product is linear DNA; the operation returns residues only, so the topology is your
        choice and defaults to linear.
      </p>
      <ProductMapPreview residues={outcome.product} topology={productTopology} />
      <div className="modal__row">
        <button
          type="button"
          className="primary-button"
          disabled={busy}
          onClick={onCreate}
          data-testid="pcr-product-create"
        >
          Create document
        </button>
      </div>
      {createError !== null && (
        <WizardNotice kind="alert" testId="pcr-create-error">
          {createError}
        </WizardNotice>
      )}
      {createStatus !== null && (
        <p className="pcr-result__created" role="status" data-testid="pcr-created">
          {createStatus}
        </p>
      )}
    </div>
  );
}

/**
 * PCR dialog: amplify, inverse and overlap extension over open documents.
 *
 * Every product and refusal comes from the in-process `@slapgene/science`
 * operation named by the mode. Leaving the dialog is the only way it changes a
 * document: a successful product can be created as a new linear (or circular)
 * DNA document through the shared product helper and the existing create
 * channel. The product is created at revision 0 with one History node naming the
 * template, both primers and the polymerase; the template keeps its revision,
 * residues and annotations.
 */
export function PcrDialog({
  documents,
  activeDocument,
  initialMode,
  busy,
  onCreate,
  onClose,
}: PcrDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const dnaDocuments = useMemo(
    () => documents.filter((document) => document.molecule === "dna"),
    [documents],
  );
  const [mode, setMode] = useState<PcrMode>(initialMode);
  // The dialog is opened on one active document. Creating a product makes the
  // new document active behind the dialog, so the template is captured here
  // and cannot silently re-scope to the product.
  const [openedDocument] = useState<MoleculeDocument | null>(activeDocument);
  const [forward, setForward] = useState<PcrPrimerChoice>(() => typedPrimer(""));
  const [reverse, setReverse] = useState<PcrPrimerChoice>(() => typedPrimer(""));
  const [fragments, setFragments] = useState<readonly FragmentDraft[]>(() =>
    initialFragments(dnaDocuments),
  );
  const [outcome, setOutcome] = useState<PcrOutcome | null>(null);
  // The inputs the successful run actually used. Primer or fragment fields stay
  // editable after a run, so provenance must not be rebuilt from their later
  // values: the History would name inputs that did not make this product.
  const [executedParts, setExecutedParts] = useState<readonly PcrProvenancePart[] | null>(null);
  const [names, setNames] = useState<readonly string[]>([]);
  const [productName, setProductName] = useState("");
  const [productTopology, setProductTopology] = useState<PcrProductTopology>("linear");
  const [polymerase, setPolymerase] = useState<string>(PCR_POLYMERASES[0]?.id ?? "");
  const [createStatus, setCreateStatus] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const runSeq = useRef(0);

  const annotations = useMemo(
    () => (openedDocument === null ? [] : primerAnnotations(openedDocument)),
    [openedDocument],
  );

  const template = openedDocument === null ? null : pcrTemplateFromDocument(openedDocument);

  useEffect(() => {
    setOutcome(null);
    setExecutedParts(null);
    setCreateStatus(null);
    setCreateError(null);
  }, [mode]);

  const resetProduct = (templateNames: readonly string[], length: number, next: PcrMode): void => {
    setNames(templateNames);
    setProductName(defaultProductName(next, templateNames, length));
    setProductTopology("linear");
    setCreateStatus(null);
    setCreateError(null);
  };

  const fragmentTemplate = (draft: FragmentDraft) => {
    const document = dnaDocuments.find((entry) => entry.documentId === draft.documentId);
    return document === undefined ? emptyPcrTemplate() : pcrTemplateFromDocument(document);
  };

  const run = async (): Promise<void> => {
    const sequence = runSeq.current + 1;
    runSeq.current = sequence;
    setCreateStatus(null);
    setCreateError(null);
    // Capture the inputs at the click, not when the async answer arrives: the
    // fields stay editable while the operation runs.
    const runParts = provenancePartsFor(mode, {
      fragments,
      template,
      forward,
      reverse,
      templateOf: fragmentTemplate,
    });
    const next = await runPcrFor(mode, {
      fragments,
      template,
      forward,
      reverse,
      polymerase,
      templateOf: fragmentTemplate,
    });
    if (runSeq.current !== sequence) return;
    if (next === null) return;
    setOutcome(next);
    if (!next.ok) {
      setExecutedParts(null);
      return;
    }
    setExecutedParts(runParts);
    resetProduct(
      templateNamesFor(mode, fragments, template, fragmentTemplate),
      next.length,
      next.mode,
    );
  };

  const create = async (): Promise<void> => {
    if (outcome === null || !outcome.ok || executedParts === null) return;
    setCreateError(null);
    const result = await submitPcrProduct({
      outcome,
      parts: executedParts,
      productName,
      productTopology,
      names,
      onCreate,
    });
    if (!result.ok) {
      setCreateError(result.error);
      setCreateStatus(null);
      return;
    }
    setCreateStatus(result.status);
  };

  const updateFragment = (index: number, patch: Partial<FragmentDraft>): void => {
    setFragments((current) =>
      current.map((entry, position) => (position === index ? { ...entry, ...patch } : entry)),
    );
  };

  const addFragment = (): void => {
    setFragments((current) => {
      if (current.length >= MAXIMUM_FRAGMENTS) return current;
      const fallback = dnaDocuments[current.length] ?? dnaDocuments[0] ?? null;
      return [
        ...current,
        {
          documentId: fallback?.documentId ?? null,
          forwardPrimer: "",
          reversePrimer: "",
        },
      ];
    });
  };

  const removeFragment = (index: number): void => {
    setFragments((current) =>
      current.length <= MINIMUM_FRAGMENTS
        ? current
        : current.filter((_, position) => position !== index),
    );
  };

  const activeIsCircular = openedDocument?.topology === "circular";
  const modeReady = mode === "overlap" || template !== null;
  /** The primer a refusal names, not the template. */
  const refusedPrimer = refusedPrimerSlot(outcome);
  const chosenPolymerase = PCR_POLYMERASES.find((entry) => entry.id === polymerase) ?? null;
  const limits = (
    <div className="pcr-limits" data-testid="pcr-unavailable">
      <h3>Model and limits</h3>
      <ul>
        <li>
          Annealing is exact over each primer&apos;s <strong>3′ footprint</strong>: the longest 3′
          region of the primer that occurs on its template strand anneals, and a non-annealing 5′
          tail (a clamp, a restriction site) is kept in the product. The operation reports both
          annealed boundaries. A mismatch inside the footprint, a degenerate base or a touchdown
          programme is not modelled.
        </li>
        <li>
          The polymerase choice changes the product ends: Taq appends its non-templated 3′ A
          overhang to both ends, and the proofreading enzymes leave them blunt. An id the operation
          does not support is refused by name. Colony PCR, primer thermodynamics and secondary
          structure are not modelled; the separate oligo operations own Tm, GC and structure.
        </li>
        <li>
          Amplification requires exactly one amplicon from the pair; a second product is refused as
          ambiguous instead of being picked.
        </li>
        <li>
          Overlap extension fuses per-fragment products at the{" "}
          <strong>longest exact terminal overlap</strong>, and a zero-length overlap is a plain
          concatenation, as in the legacy loop. The dialog cannot see an overlap the operation does
          not find.
        </li>
        <li>
          Fragment templates are chosen from the open DNA documents, at most four per run, and their
          primers are typed. The same limits are recorded in the project documentation.
        </li>
      </ul>
    </div>
  );

  return (
    <WizardShell
      dialogRef={dialogRef}
      title="PCR"
      titleId="pcr-dialog-title"
      dialogTestId="pcr-dialog"
      hintTestId="pcr-hint"
      className="pcr-dialog"
      onClose={onClose}
      hint={
        <>
          Every product and refusal comes from the in-process @slapgene/science operation named by
          the mode. The template keeps its revision, residues and annotations; a created product is
          one new document.
        </>
      }
      technical={limits}
      steps={MODE_STEPS}
      activeStep={mode}
      onStepSelect={setMode}
      stepsLabel="PCR mode"
      testIdPrefix="pcr"
      footer={
        <>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!modeReady}
            onClick={() => {
              void run();
            }}
            data-testid="pcr-run"
          >
            Run {MODE_LABELS[mode]}
          </button>
        </>
      }
    >
      <>
        {!modeReady && (
          <p className="modal__hint" data-testid="pcr-empty-state">
            Open a DNA document first. The dialog reads the active document from the core authority
            and never substitutes a sample sequence.
          </p>
        )}

        <TemplatePanel
          openedDocument={openedDocument}
          template={template}
          mode={mode}
          activeIsCircular={activeIsCircular}
          forward={forward}
          reverse={reverse}
          annotations={annotations}
          refusedPrimer={refusedPrimer}
          polymerase={polymerase}
          chosenPolymerase={chosenPolymerase}
          onForward={setForward}
          onReverse={setReverse}
          onPolymerase={setPolymerase}
        />

        {mode === "overlap" && (
          <OverlapPanel
            fragments={fragments}
            dnaDocuments={dnaDocuments}
            onUpdate={updateFragment}
            onRemove={removeFragment}
            onAdd={addFragment}
          />
        )}

        {outcome !== null && (
          <ResultBlock
            outcome={outcome}
            documents={resultDocuments(mode, fragments, dnaDocuments, openedDocument)}
          />
        )}

        <PcrProductPanel
          outcome={outcome}
          productName={productName}
          productTopology={productTopology}
          busy={busy}
          createError={createError}
          createStatus={createStatus}
          onCreateName={setProductName}
          onTopology={setProductTopology}
          onCreate={() => {
            void create();
          }}
        />
      </>
    </WizardShell>
  );
}
