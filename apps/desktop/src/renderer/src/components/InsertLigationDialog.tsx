import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import type { Feature, MoleculeDocument, Span } from "@slapgene/core";

import type { CreateDocumentPayload, DocumentCreateResponse } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import {
  analyseCloningLigation,
  insertSourceOptions,
  orientedVectorDocument,
  projectCloningLigationJunctionEvidence,
  type CloningInsertRow,
  type CloningLigationAnalysis,
  type CloningLigationMode,
  type InsertSourceFragmentChoice,
  type InsertSourceOptions,
} from "../cloning-ligation-model";
import { formatPosition } from "../delete-fragment-model";
import { selectedEnzymeDefinitions } from "../enzyme-model";
import {
  cutMarkers,
  declaredOverview,
  insertSourceHint,
  junctionFacts,
  junctionPositionLabel,
  preparedDnaFacts,
  productJunctionHighlights,
  productJunctionMarkers,
  productJunctionSelectionHighlight,
  productJunctions,
  replacedArcHighlight,
  replacedRegion,
  restrictionReadiness,
  type CloningFactRow,
} from "../insert-ligation-presentation";
import type { WorkspaceRow } from "../assembly-workspace-model";
import { panelJunctions } from "./assembly/linear-junctions";
import { ProductPreview } from "./wizard/ProductPreview";
import { productPreviewDocument } from "./wizard/gibson-preview-model";
import { JunctionPanel } from "./wizard/JunctionPanel";
import type { SelectedJunctionItem } from "./wizard/JunctionPanelSurface";
import { DocumentSourceSelect, OrientationButtons } from "./wizard/source-controls";
import {
  ProductCompositionFigure,
  ReactionSchematic,
  SourceShape,
  reactionOccurrenceClass,
  type ReactionSchematicContribution,
  type ReactionSchematicView,
} from "./wizard/ReactionSchematic";
import { SelectableWorkspace, type WorkspaceViewRequest } from "./wizard/SelectableWorkspace";
import { WizardQuadrant, WizardQuadrants } from "./wizard/WizardQuadrants";
import { WizardShell } from "./wizard/WizardShell";
import { productEnzymeRows, productEnzymeSites } from "./assembly/product-inspection-model";
import "./insert-ligation-dialog.css";

interface InsertLigationDialogProps {
  readonly mode: CloningLigationMode;
  readonly document: MoleculeDocument | null;
  /** Every open document, so an insert row can select a created fragment. */
  readonly documents: readonly MoleculeDocument[];
  readonly enzymeNames: readonly string[];
  readonly busy: boolean;
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
  readonly onClose: () => void;
}

const TESTID = "cloning-dialog";
const HINT_TESTID = "cloning-hint";

/**
 * The insert-fragment workspaces, in the approved order. The shell owns the tab
 * strip and the panel; the dialog keeps the active step and nothing else. Linear
 * ligation has no vector workspace, so it uses the same plain shell and grid
 * without a step strip rather than fabricating a Vector tab.
 */
const STEPS = [
  { id: "vector", label: "Vector" },
  { id: "fragment", label: "Fragment" },
  { id: "product", label: "Product" },
] as const;

type CloningStep = (typeof STEPS)[number]["id"];
type ProductJunction = ReturnType<typeof productJunctions>[number];

/** Controlled lower-left junction overview/detail state for one product. */
interface JunctionInspection {
  readonly selectedId: string | null;
  readonly detailOpen: boolean;
  readonly openerRequest: { readonly testid: string } | null;
  readonly item: SelectedJunctionItem | null;
}

interface StoredJunctionInspection extends JunctionInspection {
  readonly key: string | null;
}

const EMPTY_JUNCTION_INSPECTION: JunctionInspection = {
  selectedId: null,
  detailOpen: false,
  openerRequest: null,
  item: null,
};

const EMPTY_STORED_INSPECTION: StoredJunctionInspection = {
  key: null,
  ...EMPTY_JUNCTION_INSPECTION,
};

/**
 * Per-code remedy copy. The science code and message stay the authority; this
 * only adds the one executable next step for the restriction workspaces.
 */
const GUIDANCE: Readonly<
  Record<string, (analysis: CloningLigationAnalysis, message: string) => string>
> = {
  "cloning.ligation.cut-count": (analysis, message) =>
    analysis.cuts.length === 0
      ? "No cut is available for the chosen enzymes. Choose enzymes with Ctrl+E, then select the two cuts that open the vector."
      : `${message}. Check the two rows that bound the fragment the inserts replace.`,
  "cloning.ligation.no-enzymes": () =>
    "No enzymes are selected for this session. Use Enzymes ▸ Choose Enzymes… (Ctrl+E) to choose from the full digest catalog.",
  "cloning.ligation.no-inserts": (_analysis, message) => message,
  "cloning.ligation.insert-unresolved": (_analysis, message) =>
    `${message}; the row's document picker lists every other open DNA document.`,
  "cloning.ligation.insert-cut-count": (_analysis, message) =>
    `${message}. Choose the second cut that bounds the fragment, or set both cut rows to the whole source.`,
  "cloning.ligation.insert-cut-missing": (_analysis, message) =>
    `${message}. Choose two current cuts or the whole source.`,
  "cloning.ligation.insert-cut-fragment": (_analysis, message) =>
    `${message}. Use the Fragment to insert list to pick a digest fragment.`,
  "cloning.ligation.insert-zero-length": (_analysis, message) =>
    `${message}. Choose two different cuts, or the whole source.`,
};

function guidanceOf(analysis: CloningLigationAnalysis): string | null {
  if (analysis.refusal === null) return null;
  const guidance = GUIDANCE[analysis.refusal.code];
  return guidance === undefined ? null : guidance(analysis, analysis.refusal.message);
}

function titleOf(mode: CloningLigationMode): string {
  return mode === "insert-fragment" ? "Insert Fragment" : "Linear Ligation";
}

/** The one mode sentence the shell keeps folded under "How this step works". */
function hintOf(mode: CloningLigationMode): JSX.Element {
  if (mode === "linear-ligation") {
    return (
      <>
        Add the linear fragments in the order they should ligate. Each fragment&apos;s cut ends come
        from the digest that created it; a plain sequence has blunt ends. The source documents are
        left unchanged.
      </>
    );
  }
  return (
    <>
      Check exactly two cuts: the arc from the first checked cut to the second is replaced by the
      inserts. Use Ctrl+E to change the enzymes; the source document is left unchanged.
    </>
  );
}

/** The refusal to show: the analysis' own, unless a guidance hint supersedes it. */
function shownRefusal(
  analysis: CloningLigationAnalysis,
  hint: string | null,
): CloningLigationAnalysis["refusal"] {
  if (hint !== null || analysis.refusal === null) return null;
  return analysis.refusal;
}

/** The create failure text, or null when the document was created. */
async function submitLigation(
  analysis: CloningLigationAnalysis,
  payload: CreateDocumentPayload | null,
  onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>,
): Promise<string | null> {
  if (payload === null) {
    if (analysis.refusal === null) return "The wizard has no product to create yet";
    return `${analysis.refusal.code}: ${analysis.refusal.message}`;
  }
  const response = await onCreate(
    analysis.history === null ? payload : { ...payload, creation: analysis.history },
  );
  if (response === null) return "The document service did not respond";
  if (response.ok) return null;
  return `${response.code}: ${response.message}`;
}

/** The product payload with an edited product name, or the exact default. */
function payloadWithProductName(
  payload: CreateDocumentPayload | null,
  derivedName: string | null,
  editedName: string | null,
): CreateDocumentPayload | null {
  if (payload === null) return null;
  if (editedName === null || editedName === derivedName) return payload;
  return { ...payload, name: editedName };
}

/** A section title inside one workspace cell. */
function CellTitle({ children }: { readonly children: string }): JSX.Element {
  return <h3 className="cloning-cell__title">{children}</h3>;
}

/**
 * One labelled-value block of the Product cell. The rows are the model's own
 * facts; this only lays them out with the label left and the value right, the
 * composition the approved Product reference uses for configuration, prepared
 * DNA and output.
 */
function FactList({
  rows,
  testId,
}: {
  readonly rows: readonly CloningFactRow[];
  readonly testId: string;
}): JSX.Element {
  return (
    <dl className="cloning-facts" data-testid={testId}>
      {rows.map((row) => (
        <div className="cloning-fact" key={row.key}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The accessible full-name path for the existing annotations beside a map.
 *
 * The pinned OVE circular view can visually abbreviate a feature label inside
 * the map, and its internal label carries no full-name title. This native
 * disclosure lists the same existing annotation identities by their published
 * names, without changing the map, adding coordinates or inventing a feature.
 * The features are the ones the document (or ready create payload) already
 * carries; an empty list renders nothing.
 */
function AnnotationIndex({
  features,
  testId,
  label,
}: {
  readonly features: readonly Feature[];
  readonly testId: string;
  readonly label: string;
}): JSX.Element | null {
  if (features.length === 0) return null;
  return (
    <details className="cloning-annotations" data-testid={testId}>
      <summary data-testid={`${testId}-summary`}>Annotations ({features.length})</summary>
      <ul className="cloning-annotations__list" aria-label={label}>
        {features.map((feature, index) => (
          <li key={`${feature.id}-${String(index)}`} data-testid={`${testId}-item`}>
            {feature.name}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The document line: name, length, molecule, topology and session enzymes. */
function CloningDocumentLine({
  title = "Vector source",
  document,
  enzymeNames,
}: {
  readonly title?: string;
  readonly document: MoleculeDocument;
  readonly enzymeNames: readonly string[];
}): JSX.Element {
  return (
    <div className="cloning-source">
      <CellTitle>{title}</CellTitle>
      <p className="modal__hint" data-testid="cloning-document">
        {document.name}, {document.residues.length.toLocaleString("en-US")} bp,{" "}
        {document.molecule.toUpperCase()}, {document.topology} · enzymes:{" "}
        {enzymeNames.length === 0 ? "none" : enzymeNames.join(" + ")}
      </p>
    </div>
  );
}

/** One cut option label, in the digest's own enzyme and 1-based position. */
function cutOptionLabel(cut: CloningLigationAnalysis["cuts"][number]): string {
  return `${cut.enzyme} (${formatPosition(cut.position)})`;
}

/**
 * The vector's two ordered cuts and the region they replace.
 *
 * The first and second cut selects preserve the model's ordered
 * `selectedCutIds`: the first row is the first checked cut, the second row is
 * the second. Selecting the same cut twice is refused by the model as a
 * zero-length region; a stale cut from an earlier enzyme set stays visible as
 * an unavailable option so the model's named refusal remains truthful instead
 * of silently discarding the selection.
 */
// eslint-disable-next-line complexity -- two ordered site selects, stale options and region facts stay one control group
function VectorCuts({
  analysis,
  selected,
  sourceLength,
  onSelectedChange,
}: {
  readonly analysis: CloningLigationAnalysis;
  readonly selected: readonly string[];
  readonly sourceLength: number;
  readonly onSelectedChange: (next: readonly string[]) => void;
}): JSX.Element {
  const cuts = analysis.cuts;
  const firstId = selected[0] ?? "";
  const secondId = selected[1] ?? "";
  const firstKnown = firstId === "" || cuts.some((cut) => cut.id === firstId);
  const secondKnown = secondId === "" || cuts.some((cut) => cut.id === secondId);
  const secondOptions = cuts.filter((cut) => cut.id !== firstId);
  const region = replacedRegion(cuts, selected, sourceLength);
  const regionCuts = selected
    .map((id) => cuts.find((cut) => cut.id === id))
    .filter((cut): cut is CloningLigationAnalysis["cuts"][number] => cut !== undefined);
  const firstRegion = regionCuts[0];
  const secondRegion = regionCuts[1];
  const regionLabel =
    firstRegion !== undefined && secondRegion !== undefined
      ? `${cutOptionLabel(firstRegion)} → ${cutOptionLabel(secondRegion)}`
      : (analysis.vector?.cutsLabel ?? "");
  const changeFirst = (value: string): void => {
    if (value === "") {
      onSelectedChange([]);
      return;
    }
    onSelectedChange(value === secondId ? [value] : secondId === "" ? [value] : [value, secondId]);
  };
  const changeSecond = (value: string): void => {
    if (firstId === "") {
      onSelectedChange(value === "" ? [] : [value]);
      return;
    }
    onSelectedChange(value === "" ? [firstId] : [firstId, value]);
  };
  return (
    <section className="cloning-section" aria-labelledby="cloning-vector-cuts-title">
      <h3 className="cloning-cell__title" id="cloning-vector-cuts-title">
        Restriction sites
      </h3>
      {cuts.length === 0 ? (
        <p className="modal__hint" data-testid="cloning-cuts-empty">
          {analysis.refusal?.code === "cloning.ligation.no-enzymes"
            ? "No enzymes are selected for this session. Choose enzymes with Ctrl+E."
            : "The chosen enzymes cut this vector nowhere. Choose enzymes with Ctrl+E."}
        </p>
      ) : null}
      <div className="cloning-vector-sites">
        <label className="modal__field">
          <span>First cut</span>
          <select
            aria-label="First cut"
            data-testid="cloning-vector-first-cut"
            value={firstId}
            onChange={(event) => {
              changeFirst(event.target.value);
            }}
          >
            <option value="">Choose first cut…</option>
            {firstKnown ? null : (
              <option value={firstId} disabled>
                Unavailable cut
              </option>
            )}
            {cuts.map((cut) => (
              <option key={cut.id} value={cut.id}>
                {cutOptionLabel(cut)}
              </option>
            ))}
          </select>
        </label>
        <label className="modal__field">
          <span>Second cut</span>
          <select
            aria-label="Second cut"
            data-testid="cloning-vector-second-cut"
            value={secondId}
            disabled={firstId === ""}
            onChange={(event) => {
              changeSecond(event.target.value);
            }}
          >
            <option value="">
              {firstId === "" ? "Choose first cut first" : "Choose second cut…"}
            </option>
            {secondKnown ? null : (
              <option value={secondId} disabled>
                Unavailable cut
              </option>
            )}
            {secondOptions.map((cut) => (
              <option key={cut.id} value={cut.id}>
                {cutOptionLabel(cut)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {analysis.vector !== null ? (
        <>
          <div className="cloning-vector-region" data-testid="cloning-vector-region">
            <span className="cloning-vector-region__label">Region to replace</span>
            <span className="cloning-vector-region__cuts">
              {regionLabel === "" ? analysis.vector.cutsLabel : regionLabel}
            </span>
            {region === null ? null : (
              <span className="cloning-vector-region__length">
                {region.length.toLocaleString("en-US")} bp
              </span>
            )}
          </div>
          <p className="modal__hint" data-testid="cloning-vector-fragment">
            Vector: {analysis.vector.cutsLabel} · {analysis.vector.length.toLocaleString("en-US")}{" "}
            bp kept
          </p>
        </>
      ) : (
        <p className="modal__hint">
          Check the first and second cut; the arc from the first cut to the second is replaced by
          the inserts.
        </p>
      )}
    </section>
  );
}

/** The source fragment matching the row's selected cut pair, or null. */
function chosenSourceFragment(
  row: CloningInsertRow,
  options: InsertSourceOptions,
): InsertSourceFragmentChoice | null {
  const selected = row.sourceCutIds ?? [];
  if (selected.length !== 2) return null;
  return (
    options.fragments.find(
      (fragment) => fragment.firstCutId === selected[0] && fragment.secondCutId === selected[1],
    ) ?? null
  );
}

interface InsertCutState {
  readonly firstId: string;
  readonly secondId: string;
  readonly selected: InsertSourceFragmentChoice | null;
  readonly firstKnown: boolean;
  readonly secondKnown: boolean;
  readonly staleOrInvalid: boolean;
}

/** The row's current cut pair judged against the current source digest options. */
function insertCutState(row: CloningInsertRow, options: InsertSourceOptions): InsertCutState {
  const selectedCutIds = row.sourceCutIds ?? [];
  const firstId = selectedCutIds[0] ?? "";
  const secondId = selectedCutIds[1] ?? "";
  const selected = chosenSourceFragment(row, options);
  const secondOptions = options.cuts.filter((cut) => cut.id !== firstId);
  const firstKnown = firstId === "" || options.cuts.some((cut) => cut.id === firstId);
  const secondKnown = secondId === "" || secondOptions.some((cut) => cut.id === secondId);
  const unresolvedPair = selectedCutIds.length === 2 && selected === null;
  return {
    firstId,
    secondId,
    selected,
    firstKnown,
    secondKnown,
    staleOrInvalid: selectedCutIds.length > 0 && (!firstKnown || !secondKnown || unresolvedPair),
  };
}

/** The next row cut pair after changing the first cut. */
function firstCutChange(
  value: string,
  secondId: string,
  fragments: readonly InsertSourceFragmentChoice[],
): readonly string[] {
  if (value === "") return [];
  const keepSecond =
    secondId !== "" &&
    fragments.some(
      (fragment) => fragment.firstCutId === value && fragment.secondCutId === secondId,
    );
  return keepSecond ? [value, secondId] : [value];
}

/** The summary sentence under the optional source cut controls. */
function insertCutSummary(options: InsertSourceOptions, state: InsertCutState): string {
  if (state.selected !== null) {
    return `Prepared fragment: ${state.selected.length.toLocaleString("en-US")} bp · ${
      state.selected.spanLabel
    } · ${state.selected.leftEndLabel} → ${state.selected.rightEndLabel}`;
  }
  if (state.staleOrInvalid) {
    return "The selected cuts do not bound one current source fragment; choose the fragment, two current cuts, or the whole source.";
  }
  if (state.firstId === "") {
    return `Prepared fragment: whole source · ${options.wholeLength.toLocaleString("en-US")} bp`;
  }
  return "Choose the second cut to prepare the source fragment.";
}

function UseWholeSourceButton({ onReset }: { readonly onReset: () => void }): JSX.Element {
  return (
    <button
      type="button"
      className="link-button"
      data-testid="cloning-insert-use-whole-source"
      onClick={onReset}
    >
      Use whole source
    </button>
  );
}

function InsertCutHint({
  hint,
  stale,
  onReset,
}: {
  readonly hint: string;
  readonly stale: boolean;
  readonly onReset: () => void;
}): JSX.Element {
  return (
    <>
      <p className="modal__hint cloning-insert__cut-hint" data-testid="cloning-insert-cut-hint">
        {stale
          ? `${hint} This row still has cuts selected for an earlier enzyme set; use the whole source to clear them.`
          : hint}
      </p>
      {stale ? <UseWholeSourceButton onReset={onReset} /> : null}
    </>
  );
}

/**
 * The optional source cut selection for one insert row.
 *
 * The first and second cut selects are the row's state; the Fragment to insert
 * list is the same digest answer expressed as its ready choices, so a user can
 * choose the fragment directly. The whole source stays the default and remains
 * available. A source with fewer than two usable cuts keeps that whole-source
 * behavior and states why no cut fragment is offered.
 */
function InsertCutSelection({
  row,
  index,
  options,
  onUpdate,
  onInspect,
}: {
  readonly row: CloningInsertRow;
  readonly index: number;
  readonly options: InsertSourceOptions;
  readonly onUpdate: (id: string, patch: Partial<CloningInsertRow>) => void;
  readonly onInspect: (id: string) => void;
}): JSX.Element {
  const hint = insertSourceHint(options);
  const selectedCutIds = row.sourceCutIds ?? [];
  const setCuts = (next: readonly string[]): void => {
    onInspect(row.id);
    onUpdate(row.id, { sourceCutIds: next });
  };
  const reset = (): void => {
    setCuts([]);
  };
  if (hint !== null) {
    return <InsertCutHint hint={hint} stale={selectedCutIds.length > 0} onReset={reset} />;
  }
  const state = insertCutState(row, options);
  const secondOptions = options.cuts.filter((cut) => cut.id !== state.firstId);
  return (
    <div className="cloning-insert__cuts" data-testid="cloning-insert-cut-controls">
      <span className="cloning-cell__title">Restriction sites</span>
      <label className="modal__field">
        <span>First cut</span>
        <select
          aria-label={`Insert ${String(index + 1)} first cut`}
          data-testid="cloning-insert-first-cut"
          value={state.firstId}
          onFocus={() => {
            onInspect(row.id);
          }}
          onChange={(event) => {
            setCuts(firstCutChange(event.target.value, state.secondId, options.fragments));
          }}
        >
          <option value="">Whole source</option>
          {state.firstKnown ? null : (
            <option value={state.firstId} disabled>
              Unavailable cut
            </option>
          )}
          {options.cuts.map((cut) => (
            <option key={cut.id} value={cut.id}>
              {cut.enzyme} ({formatPosition(cut.position)})
            </option>
          ))}
        </select>
      </label>
      <label className="modal__field">
        <span>Second cut</span>
        <select
          aria-label={`Insert ${String(index + 1)} second cut`}
          data-testid="cloning-insert-second-cut"
          value={state.secondId}
          disabled={state.firstId === ""}
          onFocus={() => {
            onInspect(row.id);
          }}
          onChange={(event) => {
            const value = event.target.value;
            setCuts(
              value === "" ? (state.firstId === "" ? [] : [state.firstId]) : [state.firstId, value],
            );
          }}
        >
          <option value="">
            {state.firstId === "" ? "Whole source" : "Choose the second cut…"}
          </option>
          {state.secondKnown ? null : (
            <option value={state.secondId} disabled>
              Unavailable cut
            </option>
          )}
          {secondOptions.map((cut) => (
            <option key={cut.id} value={cut.id}>
              {cut.enzyme} ({formatPosition(cut.position)})
            </option>
          ))}
        </select>
      </label>
      <label className="modal__field">
        <span>Fragment to insert</span>
        <select
          aria-label={`Insert ${String(index + 1)} source fragment`}
          data-testid="cloning-insert-fragment"
          value={state.selected?.key ?? ""}
          onFocus={() => {
            onInspect(row.id);
          }}
          onChange={(event) => {
            const fragment = options.fragments.find(
              (candidate) => candidate.key === event.target.value,
            );
            setCuts(fragment === undefined ? [] : [fragment.firstCutId, fragment.secondCutId]);
          }}
        >
          <option value="">Whole source · {options.wholeLength.toLocaleString("en-US")} bp</option>
          {options.fragments.map((fragment) => (
            <option key={fragment.key} value={fragment.key}>
              {fragment.cutsLabel} · {fragment.length.toLocaleString("en-US")} bp
            </option>
          ))}
        </select>
      </label>
      <p
        className="modal__hint cloning-insert__fragment-summary"
        data-testid="cloning-insert-fragment-summary"
      >
        {insertCutSummary(options, state)}
      </p>
      {state.staleOrInvalid ? <UseWholeSourceButton onReset={reset} /> : null}
    </div>
  );
}

/** The declared insert rows, each with its document and orientation. */
function InsertRows({
  rows,
  candidates,
  sourceOptions,
  allowSourceCuts,
  onAdd,
  onUpdate,
  onRemove,
  onInspect,
}: {
  readonly rows: readonly CloningInsertRow[];
  readonly candidates: readonly MoleculeDocument[];
  readonly sourceOptions: ReadonlyMap<string, InsertSourceOptions>;
  /** Restriction Insert Fragment offers source cuts; linear ligation does not. */
  readonly allowSourceCuts: boolean;
  readonly onAdd: () => void;
  readonly onUpdate: (id: string, patch: Partial<CloningInsertRow>) => void;
  readonly onRemove: (id: string) => void;
  /** The row whose fragment map the Fragment step shows; null when no map. */
  readonly onInspect: (id: string) => void;
}): JSX.Element {
  return (
    <div className="cloning-inserts">
      <div className="cloning-inserts__header">
        <CellTitle>Inserts</CellTitle>
        <button
          type="button"
          className="link-button"
          data-testid="cloning-insert-add"
          onClick={onAdd}
        >
          Add fragment
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="modal__hint" data-testid="cloning-insert-empty">
          No fragment yet. Add one to declare the order and orientation.
        </p>
      ) : (
        <ul className="cloning-insert-list" aria-label="Inserts">
          {rows.map((row, index) => {
            const options = sourceOptions.get(row.id);
            return (
              <li key={row.id} className="cloning-insert" data-testid="cloning-insert-row">
                <div className="cloning-insert__line">
                  <span className="data-table__mono" data-testid="cloning-insert-order">
                    {index + 1}
                  </span>
                  <div
                    className="cloning-insert__source"
                    onFocus={() => {
                      onInspect(row.id);
                    }}
                  >
                    <DocumentSourceSelect
                      label={`Insert ${String(index + 1)} document`}
                      testId="cloning-insert-document"
                      value={row.documentId ?? ""}
                      documents={candidates}
                      offerOrder={candidates}
                      onPick={(documentId) => {
                        onInspect(row.id);
                        onUpdate(row.id, {
                          documentId: documentId === "" ? null : documentId,
                          sourceCutIds: [],
                        });
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    className="link-button"
                    data-testid="cloning-insert-remove"
                    onClick={() => {
                      onRemove(row.id);
                    }}
                  >
                    Remove
                  </button>
                </div>
                {allowSourceCuts && options !== undefined ? (
                  <InsertCutSelection
                    row={row}
                    index={index}
                    options={options}
                    onUpdate={onUpdate}
                    onInspect={onInspect}
                  />
                ) : null}
                <div onFocus={() => onInspect(row.id)}>
                  <OrientationButtons
                    label={`Insert ${String(index + 1)} orientation`}
                    testId={`cloning-insert-orientation-${String(index)}`}
                    value={row.orientation === "reverse" ? "-" : "+"}
                    onChange={(value) => {
                      onInspect(row.id);
                      onUpdate(row.id, {
                        orientation: value === "-" ? "reverse" : "forward",
                      });
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The declared insert ends, in insert order. */
function InsertEndsList({
  inserts,
}: {
  readonly inserts: CloningLigationAnalysis["inserts"];
}): JSX.Element | null {
  if (inserts.length === 0) return null;
  return (
    <section className="cloning-section" aria-labelledby="cloning-insert-ends-title">
      <h3 className="cloning-cell__title" id="cloning-insert-ends-title">
        Prepared fragments
      </h3>
      <ul className="cloning-insert-ends" aria-label="Declared insert ends">
        {inserts.map((insert, index) => (
          <li key={insert.rowId} data-testid="cloning-insert-ends">
            {index + 1}. {insert.documentName} · {insert.length.toLocaleString("en-US")} bp ·{" "}
            {insert.orientation} · {insert.leftEndLabel} → {insert.rightEndLabel}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The published cut rows as shared enzyme workspace rows. */
function cutWorkspaceRows(
  cuts: readonly CloningLigationAnalysis["cuts"][number][],
): readonly WorkspaceRow[] {
  return cuts.map((cut) => {
    const start = Math.max(0, cut.position - 1);
    return {
      key: cut.id,
      label: cut.enzyme,
      detail: `cut ${formatPosition(cut.position)}`,
      span: { start, end: start + 1 },
    };
  });
}

/** The product payload's published curated enzyme rows, through the shared model. */
function productEnzymeWorkspaceRows(payload: CreateDocumentPayload): readonly WorkspaceRow[] {
  const length = payload.residues.length;
  return productEnzymeRows(payload).map((row, index) => {
    const start = Math.min(Math.max(row.siteStart, 0), Math.max(0, length - 1));
    return {
      key: `${row.enzyme}:${String(row.siteStart)}:${String(index)}`,
      label: row.enzyme,
      detail: `site ${formatPosition(row.siteStart + 1)} · cut ${formatPosition(
        row.cut + 1,
      )} · ${row.strand}`,
      span: { start, end: Math.min(length, start + 1) },
    };
  });
}

/** The source map caption, shared with its Sequence view's identity label. */
function vectorWorkspaceLabel(document: MoleculeDocument): string {
  return `${document.name} · ${document.residues.length.toLocaleString("en-US")} bp · ${
    document.topology
  }`;
}

/** The Vector step's shared workspace: published cuts and replaced arc. */
function VectorPreview({
  document,
  analysis,
  selected,
  selection,
  onSelectionChange,
  onSelectionRefused,
}: {
  readonly document: MoleculeDocument | null;
  readonly analysis: CloningLigationAnalysis;
  readonly selected: readonly string[];
  readonly selection: Span | null;
  readonly onSelectionChange: (span: Span | null) => void;
  readonly onSelectionRefused: (code: string, message: string) => void;
}): JSX.Element {
  const size = document?.residues.length ?? 0;
  return (
    <SelectableWorkspace
      testId="cloning-source-workspace"
      document={document}
      selection={selection}
      onSelectionChange={onSelectionChange}
      onSelectionRefused={onSelectionRefused}
      sites={cutWorkspaceRows(analysis.cuts)}
      sitesReason={null}
      title={
        document === null ? "Vector · no document" : `Vector · ${vectorWorkspaceLabel(document)}`
      }
      markers={cutMarkers(analysis.cuts)}
      preparationSiteKeys={selected}
      highlightGroups={replacedArcHighlight(analysis.cuts, selected, size)}
      fullOuterAnnotationLabels
      noDocumentReason="Choose a vector source to see its map."
      sitesEmptyMessage="No cut sites for the chosen enzymes on this document"
      primersEmptyMessage="This document has no primers"
    />
  );
}

/** The Fragment step's shared workspace: inspected source, cuts and selected arc. */
function FragmentPreview({
  insert,
  row,
  documents,
  sourceOptions,
  selection,
  onSelectionChange,
  onSelectionRefused,
}: {
  readonly insert: CloningLigationAnalysis["inserts"][number] | null;
  readonly row: CloningInsertRow | null;
  readonly documents: readonly MoleculeDocument[];
  readonly sourceOptions: InsertSourceOptions | null;
  readonly selection: Span | null;
  readonly onSelectionChange: (span: Span | null) => void;
  readonly onSelectionRefused: (code: string, message: string) => void;
}): JSX.Element {
  if (insert === null) {
    return (
      <p className="modal__hint" data-testid="cloning-fragment-empty">
        Choose a fragment to see its map here. The wizard inserts the fragment&apos;s whole
        residues; it does not re-cut this document.
      </p>
    );
  }
  const document = documents.find((candidate) => candidate.documentId === insert.documentId);
  if (document === undefined) {
    return (
      <p className="modal__hint" data-testid="cloning-fragment-empty">
        {insert.documentName} is no longer open; reselect the fragment&apos;s document.
      </p>
    );
  }
  const selectedCutIds = row?.sourceCutIds ?? [];
  const cuts = sourceOptions?.cuts ?? [];
  const label =
    insert.sourceFragment === null
      ? `${insert.documentName} · ${insert.length.toLocaleString("en-US")} bp · ${insert.orientation}`
      : `${insert.documentName} · ${document.residues.length.toLocaleString("en-US")} bp · ${
          insert.sourceFragment.cutsLabel
        }`;
  return (
    <SelectableWorkspace
      testId="cloning-fragment-workspace"
      document={document}
      selection={selection}
      onSelectionChange={onSelectionChange}
      onSelectionRefused={onSelectionRefused}
      sites={cutWorkspaceRows(cuts)}
      sitesReason={null}
      title={`Fragment · ${label}`}
      markers={cutMarkers(cuts)}
      preparationSiteKeys={selectedCutIds}
      highlightGroups={replacedArcHighlight(cuts, selectedCutIds, document.residues.length)}
      fullOuterAnnotationLabels
      sitesEmptyMessage="No cut sites for the chosen enzymes on this document"
      primersEmptyMessage="This document has no primers"
    />
  );
}

/** The Product step's shared workspace over the exact effective create payload. */
function ProductWorkspace({
  payload,
  productDocument,
  junctions,
  selectedJunctionId,
  selection,
  onSelectionChange,
  onSelectionRefused,
  onMarkerSelect,
  viewRequest,
}: {
  readonly payload: CreateDocumentPayload | null;
  readonly productDocument: MoleculeDocument | null;
  readonly junctions: readonly ProductJunction[];
  readonly selectedJunctionId: string | null;
  readonly selection: Span | null;
  readonly onSelectionChange: (span: Span | null) => void;
  readonly onSelectionRefused: (code: string, message: string) => void;
  readonly onMarkerSelect: ((id: string) => void) | undefined;
  readonly viewRequest: WorkspaceViewRequest | null;
}): JSX.Element {
  const markers = productJunctionMarkers(junctions, selectedJunctionId);
  const highlights = productJunctionHighlights(junctions, selectedJunctionId);
  const title =
    payload === null
      ? "Product · not ready"
      : `Product · ${payload.name} · ${payload.residues.length.toLocaleString("en-US")} bp`;
  return (
    <SelectableWorkspace
      testId="cloning-product-workspace"
      document={productDocument}
      selection={selection}
      onSelectionChange={onSelectionChange}
      onSelectionRefused={onSelectionRefused}
      sites={payload === null ? [] : productEnzymeWorkspaceRows(payload)}
      sitesReason={null}
      title={title}
      markers={markers}
      highlightGroups={highlights}
      onMarkerSelect={onMarkerSelect}
      markerSelectionScope={
        payload === null ? undefined : `${payload.topology}:${String(payload.residues.length)}`
      }
      fullOuterAnnotationLabels
      noDocumentReason="The product preview appears once the plan is ready."
      sitesEmptyMessage={
        payload === null
          ? "No enzyme rows are published for a product that is not ready."
          : "None of the curated enzymes recognizes this product."
      }
      primersEmptyMessage={
        payload === null
          ? "No product primers are published until the plan is ready."
          : "The payload carries no primer."
      }
      viewRequest={viewRequest}
    />
  );
}

/** The candidate identity one ligation analysis carries; stable while open. */
const LIGATION_SCHEMATIC_CANDIDATE = "cloning-ligation-product";

/**
 * The projected result graph of a successful ligation.
 *
 * The contributions are the dialog's own ordered sources: the kept vector arc
 * first in insert mode, then the insert rows in declared order, the same order
 * the science ligated them (`[vectorFragment, ...inserts]`, inserts alone in
 * linear mode). The joins are `projectCloningLigationJunctionEvidence`'s
 * projection of the prepared ends the compatibility check already validated,
 * carried by identity; nothing is re-derived here and the component measures
 * nothing. The restriction source publishes prepared ends but no oriented
 * occurrence spans, so no attachment identity is known; the markers render in
 * the schematic's separate strip rather than between invented contributions.
 */
function ligationSchematicView(analysis: CloningLigationAnalysis): ReactionSchematicView | null {
  if (analysis.product === null) return null;
  const segments: {
    readonly key: string;
    readonly name: string;
    readonly length: number;
    readonly orientation: "+" | "-" | null;
  }[] = [];
  if (analysis.vector !== null) {
    segments.push({
      key: "vector",
      name: analysis.vector.name,
      length: analysis.vector.length,
      orientation: null,
    });
  }
  for (const insert of analysis.inserts) {
    segments.push({
      key: insert.rowId,
      name: insert.documentName,
      length: insert.length,
      orientation: insert.orientation === "forward" ? "+" : "-",
    });
  }
  // The ligation operation concatenates the fragments in exactly this order;
  // their published kept lengths therefore place each contribution on the
  // product. When the lengths do not add up to the published product length
  // nothing is placed and the schematic falls back to its ordered layout.
  const sum = segments.reduce((total, segment) => total + segment.length, 0);
  let cursor = 0;
  const contributions: ReactionSchematicContribution[] = segments.map((segment) => {
    const start = cursor;
    cursor += segment.length;
    return {
      ...segment,
      placement: sum === analysis.product?.length ? { start, end: cursor } : null,
    };
  });
  const joins = projectCloningLigationJunctionEvidence({
    candidateKey: LIGATION_SCHEMATIC_CANDIDATE,
    analysis,
  }).map((projection, index) => ({
    key: projection.junctionKey,
    number: index + 1,
    status: projection.status,
    closure: projection.closure,
    // The restriction source publishes prepared ends but no oriented occurrence
    // spans, so no attachment identity is known. The marker is positioned by
    // the join's own published fusion boundary; a closing join is at origin.
    afterKey: null,
    fusionBoundary:
      projection.closure === true ? (projection.fusionBoundary ?? 0) : projection.fusionBoundary,
    detail: null,
  }));
  return {
    state: "ready",
    note: null,
    topology: analysis.product.topology,
    productLength: analysis.product.length,
    contributions,
    joins,
  };
}

type DeclaredOverviewPart = ReturnType<typeof declaredOverview>[number];

/** One declared source in the pending/unavailable reaction composition. */
function PendingReactionPart({
  part,
  shape,
  occurrence,
}: {
  readonly part: DeclaredOverviewPart;
  readonly shape: "ring" | "bar";
  readonly occurrence: number;
}): JSX.Element {
  const resolved = part.length !== null;
  return (
    <div
      className={`cloning-pending-source reaction-schematic__source ${reactionOccurrenceClass(
        occurrence,
      )}${resolved ? "" : " cloning-pending-source--unresolved reaction-schematic__source--unresolved"}`}
      data-testid={`cloning-pending-part-${part.key}`}
      data-resolved={resolved}
      data-occurrence={occurrence}
    >
      <div className="reaction-schematic__shape-band">
        {resolved ? (
          <SourceShape shape={shape} />
        ) : (
          <span
            className={
              shape === "ring"
                ? "cloning-pending-placeholder cloning-pending-placeholder--ring"
                : "cloning-pending-placeholder"
            }
            aria-hidden="true"
          />
        )}
      </div>
      <strong className="reaction-schematic__source-name">{part.name}</strong>
      <span
        className="cloning-pending-source__role"
        data-testid={`cloning-pending-role-${part.key}`}
      >
        {part.role}
        {part.length === null ? "" : ` · ${part.length.toLocaleString("en-US")} bp`}
        {part.orientation === null ? "" : ` · ${part.orientation}`}
      </span>
      {part.ends === null ? null : (
        <span
          className="cloning-pending-source__ends"
          data-testid={`cloning-pending-ends-${part.key}`}
        >
          Prepared ends: {part.ends.left} → {part.ends.right}
        </span>
      )}
    </div>
  );
}

/**
 * The non-ready reaction composition: the shared ordered source shapes, the
 * arrow, and a dashed planned product whose segments show the resolved or
 * unresolved declared contributions in order. It states no product, length,
 * coordinate or join, because the science has published none; each source shows
 * only its already resolved name, length, orientation and prepared end labels.
 */
function PendingReactionComposition({
  parts,
  state,
}: {
  readonly parts: readonly DeclaredOverviewPart[];
  readonly state: "pending" | "refused";
}): JSX.Element {
  const [backbone, ...inserts] = parts;
  const plannedContributions = parts.map((part) => ({
    key: part.key,
    name: part.name,
    length: part.length,
    orientation: part.orientation,
    placement: null,
    unresolved: part.length === null,
  }));
  return (
    <div
      className="reaction-schematic__reaction cloning-pending-reaction"
      data-testid="cloning-pending-reaction"
      data-state={state}
      data-composition="reaction"
    >
      {backbone === undefined ? null : (
        <PendingReactionPart part={backbone} shape="ring" occurrence={0} />
      )}
      {backbone === undefined || inserts.length === 0 ? null : (
        <span className="reaction-schematic__plus" aria-hidden="true">
          +
        </span>
      )}
      {inserts.length === 0 ? null : (
        <ul className="reaction-schematic__inserts" aria-label="Declared fragments">
          {inserts.map((part, index) => (
            <li className="reaction-schematic__insert" key={part.key}>
              <PendingReactionPart part={part} shape="bar" occurrence={index + 1} />
            </li>
          ))}
        </ul>
      )}
      <span className="reaction-schematic__arrow" aria-hidden="true">
        →
      </span>
      <div
        className="reaction-schematic__product cloning-pending-product"
        data-testid="cloning-pending-product"
        data-state={state}
      >
        <ProductCompositionFigure
          topology="circular"
          productLength={null}
          contributions={plannedContributions}
          markers={[]}
          pending
          contributionsTestId="cloning-pending-product-contributions"
        />
        <span className="reaction-schematic__product-name" data-testid="cloning-overview-pending">
          {state === "refused" ? "Product: unavailable" : "Product: pending"}
        </span>
      </div>
    </div>
  );
}

/**
 * The lower-left reaction overview: the ready schematic of a successful plan,
 * or the declared parts and the readiness vocabulary of the non-ready plan. An
 * incomplete plan is pending; a plan the science refused is unavailable, never
 * pending. Neither form draws joins or a product, because the science has not
 * published any.
 */
function ReactionOverview({
  mode,
  analysis,
  composition = "compact",
}: {
  readonly mode: CloningLigationMode;
  readonly analysis: CloningLigationAnalysis;
  readonly composition?: "compact" | "reaction";
}): JSX.Element {
  const schematic = ligationSchematicView(analysis);
  const parts = declaredOverview(mode, analysis);
  const state = restrictionReadiness(analysis);
  const junctions = junctionFacts(analysis);
  return (
    <section
      className="cloning-overview"
      aria-labelledby="cloning-overview-title"
      data-testid="cloning-reaction-overview"
      data-state={state}
    >
      <h3 className="cloning-cell__title" id="cloning-overview-title">
        Reaction overview
      </h3>
      {schematic === null ? (
        composition === "reaction" ? (
          <PendingReactionComposition
            parts={parts}
            state={state === "refused" ? "refused" : "pending"}
          />
        ) : (
          <>
            <ul className="cloning-overview__parts" aria-label="Declared parts">
              {parts.map((part) => (
                <li key={part.key} data-testid="cloning-overview-part">
                  {part.role}: {part.name}
                  {part.length === null ? "" : ` · ${part.length.toLocaleString("en-US")} bp`}
                  {part.orientation === null ? "" : ` · ${part.orientation}`}
                  {part.detail === null ? "" : ` · ${part.detail}`}
                </li>
              ))}
            </ul>
            <p className="modal__hint" data-testid="cloning-overview-pending">
              {state === "refused" ? "Product: unavailable" : "Product: pending"}
            </p>
          </>
        )
      ) : (
        <ReactionSchematic view={schematic} testIdPrefix="cloning" composition={composition} />
      )}
      {junctions.length > 0 ? (
        <ol
          className="cloning-junctions"
          aria-label="Junctions"
          data-testid="cloning-product-junctions"
        >
          {junctions.map((junction) => (
            <li className="cloning-junction" key={junction.key} data-testid="cloning-junction">
              <span className="cloning-junction__label">{junction.label}</span>
              <span className="cloning-junction__position">{junctionPositionLabel(junction)}</span>
              <span className="cloning-junction__ends">
                {junction.leftEnd} → {junction.rightEnd}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

/**
 * The lower-right readiness cell: the plan's state and the published product
 * facts. The insert wizard places its blocker here; tabless ligation retains
 * its existing footer guidance.
 */
function readinessTitle(
  analysis: CloningLigationAnalysis,
  state: ReturnType<typeof restrictionReadiness>,
): string {
  if (state === "ready") return "Ready";
  if (
    state === "pending" &&
    analysis.mode === "insert-fragment" &&
    analysis.refusal?.code === "cloning.ligation.no-inserts"
  ) {
    return "Fragment required";
  }
  return "Product";
}

function CloningReadiness({
  analysis,
  blocker,
  remedy,
}: {
  readonly analysis: CloningLigationAnalysis;
  readonly blocker?: JSX.Element | null;
  readonly remedy?: JSX.Element | null;
}): JSX.Element {
  const state = restrictionReadiness(analysis);
  const title = readinessTitle(analysis, state);
  return (
    <section
      className="cloning-readiness"
      aria-labelledby="cloning-readiness-title"
      data-testid="cloning-readiness"
      data-state={state}
    >
      <h3 className="cloning-cell__title" id="cloning-readiness-title">
        {title}
      </h3>
      {blocker ??
        (analysis.product === null ? (
          <p className="modal__hint" data-testid="cloning-readiness-pending">
            {state === "pending" ? "No product yet." : "No product is published for this plan."}
          </p>
        ) : (
          <p
            className="modal__hint cloning-readiness__summary"
            role="status"
            data-testid="cloning-product-summary"
          >
            <strong data-testid="cloning-product-length">
              {analysis.product.length.toLocaleString("en-US")} bp
            </strong>{" "}
            · <span data-testid="cloning-product-topology">{analysis.product.topology}</span> ·{" "}
            <span data-testid="cloning-junction-compatibility">
              {analysis.junctionEnds.length} compatible junction
              {analysis.junctionEnds.length === 1 ? "" : "s"}
            </span>
            {analysis.features !== null && (
              <>
                {" "}
                · {analysis.features.kept} feature
                {analysis.features.kept === 1 ? "" : "s"} kept
              </>
            )}
          </p>
        ))}
      {remedy ?? null}
    </section>
  );
}

/**
 * The ready Product step's interactive lower-left junction overview/detail.
 *
 * The map, schematic join controls and summary rows all open the same shared
 * junction detail through `JunctionPanel`; this wrapper only carries the
 * restriction junction facts and the caller's controlled selection.
 */
function ProductOverview({
  analysis,
  junctions,
  productDocument,
  inspection,
  onOpenJunction,
  onBack,
  onStep,
  onSelectItem,
  focusSequenceEnabled,
  focusSequenceUnavailableReason,
  onFocusSequence,
}: {
  readonly analysis: CloningLigationAnalysis;
  readonly junctions: readonly ProductJunction[];
  readonly productDocument: MoleculeDocument | null;
  readonly inspection: JunctionInspection;
  readonly onOpenJunction: (id: string, openerTestid: string) => void;
  readonly onBack: () => void;
  readonly onStep: (delta: number) => void;
  readonly onSelectItem: (item: SelectedJunctionItem | null) => void;
  readonly focusSequenceEnabled: boolean;
  readonly focusSequenceUnavailableReason?: string | undefined;
  readonly onFocusSequence?: (() => void) | undefined;
}): JSX.Element {
  return (
    <section
      className="cloning-overview"
      data-testid="cloning-reaction-overview"
      data-state="ready"
    >
      <JunctionPanel
        junctions={junctions}
        productDocument={productDocument}
        emptyReason="No junctions are published for this product."
        testIdPrefix="cloning"
        heading="Assembly overview"
        topology={analysis.product?.topology ?? "circular"}
        productLength={analysis.product?.length ?? null}
        schematic={ligationSchematicView(analysis)}
        selectedId={inspection.selectedId}
        detailOpen={inspection.detailOpen}
        selectedItem={inspection.item}
        openerRequest={inspection.openerRequest}
        onOpenJunction={onOpenJunction}
        onBack={onBack}
        onStep={onStep}
        onSelectItem={onSelectItem}
        focusSequenceEnabled={focusSequenceEnabled}
        focusSequenceUnavailableReason={focusSequenceUnavailableReason}
        onFocusSequence={onFocusSequence}
      />
    </section>
  );
}

/** The Product step's configuration: the declared parts and the output name. */
function ProductConfiguration({
  mode,
  analysis,
  productName,
}: {
  readonly mode: CloningLigationMode;
  readonly analysis: CloningLigationAnalysis;
  readonly productName: string | null;
}): JSX.Element {
  /* The approved Product reference groups the resolved plan: the declared
   * parts, the prepared DNA lengths and the output document. A plan without a
   * product keeps the dialog's existing declared-parts list, so no preparation
   * or output is claimed before the science answers. */
  if (analysis.product !== null && analysis.vector !== null) {
    const configuration: readonly CloningFactRow[] = declaredOverview(mode, analysis).map(
      (part) => ({ key: part.key, label: part.role, value: part.name }),
    );
    const prepared = preparedDnaFacts(analysis);
    return (
      <>
        <CellTitle>Assembly configuration</CellTitle>
        <FactList rows={configuration} testId="cloning-configuration" />
        <CellTitle>Prepared DNA</CellTitle>
        <FactList rows={prepared} testId="cloning-prepared-dna" />
        {productName !== null && (
          <>
            <CellTitle>Output</CellTitle>
            <FactList
              rows={[{ key: "output", label: "New DNA document", value: productName }]}
              testId="cloning-output"
            />
          </>
        )}
      </>
    );
  }
  const parts = declaredOverview(mode, analysis);
  return (
    <>
      <CellTitle>Assembly configuration</CellTitle>
      <ul className="cloning-overview__parts" data-testid="cloning-configuration">
        {parts.map((part) => (
          <li key={part.key}>
            {part.role}: {part.name}
            {part.length === null ? "" : ` · ${part.length.toLocaleString("en-US")} bp`}
          </li>
        ))}
      </ul>
    </>
  );
}

type CloningQuadrantLayout = "vector" | "fragments" | "product";

/** The four cells one workspace shows, in the shared grid's own order. */
function WorkspaceQuadrants({
  testId,
  layout,
  children,
}: {
  readonly testId: string;
  readonly layout: CloningQuadrantLayout;
  readonly children: readonly [JSX.Element, JSX.Element, JSX.Element, JSX.Element];
}): JSX.Element {
  const [dna, config, schematic, readiness] = children;
  return (
    <WizardQuadrants testId={testId} layout={layout}>
      <WizardQuadrant quadrant="dna" modifier="dna" testId={`${testId}-dna`}>
        {dna}
      </WizardQuadrant>
      <WizardQuadrant quadrant="config" modifier="config" testId={`${testId}-config`}>
        {config}
      </WizardQuadrant>
      <WizardQuadrant quadrant="primers" modifier="schematic" testId={`${testId}-schematic`}>
        {schematic}
      </WizardQuadrant>
      <WizardQuadrant quadrant="validation" modifier="readiness" testId={`${testId}-readiness`}>
        {readiness}
      </WizardQuadrant>
    </WizardQuadrants>
  );
}

/** The four cells one Insert Fragment step shows. */
function StepQuadrants({
  step,
  children,
}: {
  readonly step: CloningStep;
  readonly children: readonly [JSX.Element, JSX.Element, JSX.Element, JSX.Element];
}): JSX.Element {
  const layout = step === "fragment" ? "fragments" : step;
  return (
    <WorkspaceQuadrants testId={`cloning-quad-${step}`} layout={layout}>
      {children}
    </WorkspaceQuadrants>
  );
}

/**
 * Insert Fragment and Linear Ligation.
 *
 * The cut rows are `cloning-digest`'s own cuts for the session's enzymes; the
 * insert rows are the declared order and orientation. In insert mode the
 * product is the opened vector plus every insert, in linear mode the inserts
 * end to end. Every number, junction and refusal is `cloning-ligation`'s; a
 * reverse row is reverse-complemented by the model before the science sees it.
 *
 * Insert Fragment uses the approved shared cloning workspace: the common shell
 * with Vector, Fragment and Product steps, each in the shared four-cell grid.
 * The Vector step draws the source document through the read-only OVE preview
 * with the digest's cuts and the arc the inserts replace; the Fragment step
 * previews the inspected insert and declares the order and orientation; the
 * Product step shows the exact create payload through the passive preview. The
 * dialog owns no map, product, junction or end: all of those arrive from the
 * model and science. Linear Ligation uses the same plain shell and shared
 * four-cell grid without a Vector tab: its exact create payload previews in
 * the DNA cell, the fragment rows and their true prepared ends stay in the
 * config cell, the shared reaction overview and product facts follow, and the
 * ProductPreview reports the linear product's two real free ends.
 *
 * A refused junction keeps the science code and message verbatim and disables
 * creation. The source documents are never modified: the product is one new
 * document through the ordinary create channel, with one creation History node
 * naming the operation, cuts, inserts and junctions. The footer's Cancel and
 * the header Close both invoke the dialog's one close handler and create
 * nothing.
 */
// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one dialog owns the two modes, source selection, row list, create payload and junction inspection
export function InsertLigationDialog({
  mode,
  document,
  documents,
  enzymeNames,
  busy,
  onCreate,
  onClose,
}: InsertLigationDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [vectorSourceId, setVectorSourceId] = useState<string>(() => document?.documentId ?? "");
  const [vectorOrientation, setVectorOrientation] = useState<"+" | "-">("+");
  const [rows, setRows] = useState<readonly CloningInsertRow[]>([]);
  const [step, setStep] = useState<CloningStep>("vector");
  const [inspectedRowId, setInspectedRowId] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [editedProductName, setEditedProductName] = useState<string | null>(null);
  const [closeOnCreate, setCloseOnCreate] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [createdSignature, setCreatedSignature] = useState<string | null>(null);
  const [vectorSelection, setVectorSelection] = useState<Span | null>(null);
  const [fragmentSelection, setFragmentSelection] = useState<Span | null>(null);
  const [productSelection, setProductSelection] = useState<Span | null>(null);
  const [productViewRequest, setProductViewRequest] = useState<WorkspaceViewRequest | null>(null);
  const [inspection, setInspection] = useState<StoredJunctionInspection>(EMPTY_STORED_INSPECTION);
  const nextRow = useRef(1);
  const tabbed = mode === "insert-fragment" && document !== null;
  const ignoreSelectionRefusal = (): void => undefined;

  const vectorSources = useMemo(() => {
    const unique = new Map<string, MoleculeDocument>();
    if (document !== null && document.molecule === "dna") {
      unique.set(document.documentId, document);
    }
    for (const candidate of documents) {
      if (candidate.molecule === "dna") unique.set(candidate.documentId, candidate);
    }
    return [...unique.values()];
  }, [document, documents]);

  useEffect(() => {
    if (mode !== "insert-fragment") return;
    if (
      vectorSourceId !== "" &&
      vectorSources.some((candidate) => candidate.documentId === vectorSourceId)
    ) {
      return;
    }
    const fallback =
      document !== null && document.molecule === "dna"
        ? document.documentId
        : (vectorSources[0]?.documentId ?? "");
    if (fallback !== vectorSourceId) {
      setVectorSourceId(fallback);
      setSelected([]);
      setVectorSelection(null);
    }
  }, [mode, vectorSources, vectorSourceId, document]);

  const vectorSource = vectorSources.find((entry) => entry.documentId === vectorSourceId) ?? null;
  const orientedVector = useMemo(
    () => (vectorSource === null ? null : orientedVectorDocument(vectorSource, vectorOrientation)),
    [vectorSource, vectorOrientation],
  );

  const enzymes = useMemo(() => selectedEnzymeDefinitions(enzymeNames), [enzymeNames]);
  const analysisVector = mode === "insert-fragment" ? vectorSource : document;
  const analysis = useMemo(
    () =>
      analyseCloningLigation(
        mode,
        analysisVector,
        documents,
        enzymes,
        selected,
        rows,
        vectorOrientation,
      ),
    [mode, analysisVector, documents, enzymes, selected, rows, vectorOrientation],
  );

  const vectorIdForCandidates =
    mode === "insert-fragment" ? (vectorSource?.documentId ?? document?.documentId ?? null) : null;
  const candidates = useMemo(() => {
    const unique = new Map<string, MoleculeDocument>();
    for (const candidate of documents) {
      if (candidate.molecule !== "dna") continue;
      if (mode === "insert-fragment" && candidate.documentId === vectorIdForCandidates) {
        continue;
      }
      unique.set(candidate.documentId, candidate);
    }
    return [...unique.values()];
  }, [documents, mode, vectorIdForCandidates]);

  const sourceOptions = useMemo(() => {
    const byRow = new Map<string, InsertSourceOptions>();
    for (const row of rows) {
      if (row.documentId === null) continue;
      const source = documents.find((candidate) => candidate.documentId === row.documentId);
      if (source === undefined) continue;
      byRow.set(row.id, insertSourceOptions(source, enzymes));
    }
    return byRow;
  }, [rows, documents, enzymes]);

  const inspectedInsert = useMemo(
    () =>
      analysis.inserts.find((insert) => insert.rowId === inspectedRowId) ??
      analysis.inserts[0] ??
      null,
    [analysis.inserts, inspectedRowId],
  );
  const inspectedRow = rows.find((row) => row.id === inspectedInsert?.rowId) ?? null;
  const inspectedRowKey =
    inspectedRow === null
      ? "none"
      : `${inspectedRow.id}:${inspectedRow.documentId ?? ""}:${inspectedRow.orientation}:${(
          inspectedRow.sourceCutIds ?? []
        ).join(",")}`;
  useEffect(() => {
    setFragmentSelection(null);
  }, [inspectedRowKey]);

  const junctions = useMemo(() => productJunctions(analysis), [analysis]);
  const junctionKey = useMemo(() => {
    if (analysis.product === null) return null;
    return [
      analysis.product.topology,
      String(analysis.product.length),
      ...analysis.junctionEnds.map(
        (join) =>
          `${join.closing ? "c" : "i"}:${join.offset === null ? "" : String(join.offset)}:${
            join.leftEnd.kind
          }:${join.leftEnd.sequence}:${join.rightEnd.kind}:${join.rightEnd.sequence}`,
      ),
    ].join("|");
  }, [analysis]);
  const effectiveInspection =
    junctionKey !== null && inspection.key === junctionKey ? inspection : EMPTY_JUNCTION_INSPECTION;
  useEffect(() => {
    setProductSelection(null);
    setProductViewRequest(null);
  }, [junctionKey]);

  const derivedName = analysis.name;
  const effectiveName = editedProductName ?? derivedName;
  const effectivePayload = useMemo(
    () => payloadWithProductName(analysis.payload, derivedName, editedProductName),
    [analysis.payload, derivedName, editedProductName],
  );
  const productDocument = useMemo(
    () => (effectivePayload === null ? null : productPreviewDocument(effectivePayload)),
    [effectivePayload],
  );
  const junctionDocument = useMemo(
    () => (analysis.payload === null ? null : productPreviewDocument(analysis.payload)),
    [analysis.payload],
  );
  const createSignature = useMemo(
    () =>
      effectivePayload === null
        ? null
        : JSON.stringify({ payload: effectivePayload, history: analysis.history }),
    [effectivePayload, analysis.history],
  );
  const createdSame =
    createSignature !== null && createdSignature !== null && createdSignature === createSignature;

  const changeVectorSource = (documentId: string): void => {
    setCreateError(null);
    setVectorSourceId(documentId);
    setSelected([]);
    setVectorSelection(null);
  };
  const changeVectorOrientation = (orientation: "+" | "-"): void => {
    setCreateError(null);
    setVectorOrientation(orientation);
    setSelected([]);
    setVectorSelection(null);
  };
  const setVectorCuts = (next: readonly string[]): void => {
    setCreateError(null);
    setSelected(next);
    setVectorSelection(null);
  };

  /**
   * Move to the step that owns the blocked control and focus it when it
   * renders, waiting a couple of frames for the step's panel to mount. The
   * action only navigates/focuses an existing control; it never changes a
   * source, cut or row.
   */
  const revealControl = (nextStep: CloningStep, testIds: readonly string[]): void => {
    if (mode === "insert-fragment") setStep(nextStep);
    const attempt = (remaining: number): void => {
      window.requestAnimationFrame(() => {
        const root = dialogRef.current;
        if (root === null) return;
        for (const testId of testIds) {
          const target = root.querySelector<HTMLElement>(
            `[data-testid="${testId}"]:not(:disabled)`,
          );
          if (target !== null) {
            target.focus();
            return;
          }
        }
        if (remaining > 0) attempt(remaining - 1);
      });
    };
    attempt(2);
  };

  const addRow = (): void => {
    setCreateError(null);
    const id = `insert-${String(nextRow.current)}`;
    nextRow.current += 1;
    setInspectedRowId(id);
    setRows((current) => [...current, { id, documentId: null, orientation: "forward" }]);
  };

  const chooseFragment = (): void => {
    if (mode !== "insert-fragment") return;
    if (rows.length === 0) addRow();
    revealControl("fragment", ["cloning-insert-document"]);
  };

  const updateRow = (id: string, patch: Partial<CloningInsertRow>): void => {
    setCreateError(null);
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeRow = (id: string): void => {
    setCreateError(null);
    setRows((current) => current.filter((row) => row.id !== id));
  };

  const patchInspection = (patch: Partial<JunctionInspection>): void => {
    if (junctionKey === null) return;
    setInspection((current) => ({
      ...(current.key === junctionKey ? current : EMPTY_STORED_INSPECTION),
      key: junctionKey,
      ...patch,
    }));
  };
  const openJunction = (id: string, openerTestid: string): void => {
    if (junctionKey === null || !junctions.some((junction) => junction.id === id)) return;
    patchInspection({
      selectedId: id,
      detailOpen: true,
      openerRequest: { testid: openerTestid },
    });
  };
  const openJunctionFromMap = (id: string): void => {
    const junction = junctions.find((entry) => entry.id === id);
    if (junction === undefined) return;
    openJunction(id, `cloning-junction-select-${String(junction.index)}`);
  };
  const closeJunctionDetail = (): void => {
    patchInspection({ detailOpen: false });
  };
  const stepJunction = (delta: number): void => {
    if (analysis.product === null) return;
    const visible = panelJunctions(junctions, analysis.product.topology);
    const position = visible.findIndex(
      (junction) => junction.id === effectiveInspection.selectedId,
    );
    if (position < 0) return;
    const next = visible[position + delta];
    if (next === undefined) return;
    patchInspection({ selectedId: next.id, item: null });
  };
  const selectJunctionItem = (item: SelectedJunctionItem | null): void => {
    patchInspection({ item });
  };

  const selectedJunction =
    junctions.find((junction) => junction.id === effectiveInspection.selectedId) ?? null;
  const focusSequenceEnabled =
    mode === "insert-fragment" &&
    analysis.payload !== null &&
    selectedJunction !== null &&
    selectedJunction.position !== null;
  const requestSequenceFocus = (): void => {
    if (!focusSequenceEnabled || selectedJunction === null || selectedJunction.position === null) {
      return;
    }
    const length = analysis.product?.length ?? 0;
    if (length <= 0) return;
    const start = Math.min(Math.max(selectedJunction.position, 0), length - 1);
    setProductSelection({ kind: "range", start, end: start + 1 });
    setProductViewRequest((current) => ({
      view: "sequence",
      sequence: (current?.sequence ?? 0) + 1,
    }));
  };

  const guidance = guidanceOf(analysis);
  const refusal = shownRefusal(analysis, guidance);

  const submit = async (): Promise<void> => {
    if (submitting) return;
    setCreateError(null);
    setSubmitting(true);
    const signature = createSignature;
    const failure = await submitLigation(analysis, effectivePayload, onCreate);
    setSubmitting(false);
    if (failure !== null) {
      setCreateError(failure);
      return;
    }
    setCreatedSignature(signature);
    if (!tabbed || closeOnCreate) onClose();
  };

  const insertRows = (
    <InsertRows
      rows={rows}
      candidates={candidates}
      sourceOptions={sourceOptions}
      allowSourceCuts={mode === "insert-fragment"}
      onAdd={addRow}
      onUpdate={updateRow}
      onRemove={removeRow}
      onInspect={setInspectedRowId}
    />
  );

  const overview = (
    <ReactionOverview key="schematic" mode={mode} analysis={analysis} composition="reaction" />
  );
  // The restriction Vector step shows the shared reaction composition for both
  // a ready plan and an incomplete/refused one, with a truthful pending or
  // unavailable product placeholder and no invented product facts.
  const vectorOverview = (
    <ReactionOverview key="schematic" mode={mode} analysis={analysis} composition="reaction" />
  );
  const productOverview =
    analysis.product !== null ? (
      <ProductOverview
        key="schematic"
        analysis={analysis}
        junctions={junctions}
        productDocument={junctionDocument}
        inspection={effectiveInspection}
        onOpenJunction={openJunction}
        onBack={closeJunctionDetail}
        onStep={stepJunction}
        onSelectItem={selectJunctionItem}
        focusSequenceEnabled={focusSequenceEnabled}
        focusSequenceUnavailableReason={
          mode === "linear-ligation"
            ? "Linear Ligation has no Map/Sequence workspace tabs; Focus sequence is available only in Insert Fragment."
            : undefined
        }
        onFocusSequence={mode === "insert-fragment" ? requestSequenceFocus : undefined}
      />
    ) : (
      <ReactionOverview
        key="schematic"
        mode={mode}
        analysis={analysis}
        composition={mode === "insert-fragment" ? "reaction" : "compact"}
      />
    );
  const blocker =
    guidance !== null ? (
      <p
        className="modal__hint cloning-footer__reason"
        role="status"
        data-testid="cloning-guidance"
      >
        {guidance}
      </p>
    ) : refusal !== null ? (
      <p className="modal__error cloning-footer__reason" role="alert" data-testid="cloning-refusal">
        <span data-testid="cloning-refusal-code">{refusal.code}</span>: {refusal.message}
      </p>
    ) : null;
  const readinessAction = (label: string, testId: string, run: () => void): JSX.Element => (
    <button
      type="button"
      className="secondary-button cloning-readiness__action"
      data-testid={testId}
      onClick={run}
    >
      {label}
    </button>
  );
  const refusalCode = analysis.refusal?.code ?? null;
  const readinessRemedy = ((): JSX.Element | null => {
    if (refusalCode === "cloning.ligation.no-inserts") {
      return mode === "insert-fragment"
        ? readinessAction("Choose fragment", "cloning-choose-fragment", chooseFragment)
        : readinessAction("Add fragment", "cloning-add-fragment", () => {
            addRow();
            revealControl("fragment", ["cloning-insert-document"]);
          });
    }
    if (refusalCode === "cloning.ligation.insert-unresolved") {
      return readinessAction("Choose insert document", "cloning-choose-insert-document", () => {
        revealControl("fragment", ["cloning-insert-document"]);
      });
    }
    if (
      refusalCode === "cloning.ligation.insert-cut-count" ||
      refusalCode === "cloning.ligation.insert-cut-missing" ||
      refusalCode === "cloning.ligation.insert-cut-fragment" ||
      refusalCode === "cloning.ligation.insert-zero-length"
    ) {
      return readinessAction("Choose insert cuts", "cloning-choose-insert-cuts", () => {
        revealControl("fragment", [
          "cloning-insert-first-cut",
          "cloning-insert-fragment",
          "cloning-insert-document",
        ]);
      });
    }
    if (
      refusalCode === "cloning.ligation.cut-count" ||
      refusalCode === "cloning.ligation.no-vector"
    ) {
      return readinessAction("Choose vector cuts", "cloning-choose-vector-cuts", () => {
        revealControl("vector", ["cloning-vector-first-cut", "cloning-vector-source"]);
      });
    }
    return null;
  })();
  const readiness = (
    <CloningReadiness
      key="readiness"
      analysis={analysis}
      blocker={blocker}
      remedy={readinessRemedy}
    />
  );
  // Linear Ligation keeps its footer blocker, so its readiness panel carries
  // only the direct remedy without repeating the same alert.
  const linearReadiness = (
    <CloningReadiness key="readiness" analysis={analysis} remedy={readinessRemedy} />
  );

  const emptyState = (
    <p className="modal__hint" data-testid="cloning-empty-state">
      Open a DNA document first. The wizard reads the active document from the core authority and
      never substitutes a sample sequence.
    </p>
  );

  // eslint-disable-next-line complexity -- one switch over the three step panels and the tabless linear ligation panel
  const stepPanel = ((): JSX.Element => {
    if (document === null) return emptyState;
    if (mode === "linear-ligation") {
      return (
        <WorkspaceQuadrants testId="cloning-quad-linear" layout="fragments">
          {[
            <ProductPreview
              key="dna"
              payload={effectivePayload}
              junctions={junctions}
              fill
              label="Proposed product"
              testId="cloning-product-preview"
              emptyReason="The product preview appears once the plan is ready."
              sites={effectivePayload === null ? undefined : productEnzymeSites(effectivePayload)}
              selectedMarkerIds={
                effectiveInspection.selectedId === null
                  ? undefined
                  : [effectiveInspection.selectedId]
              }
              selectionHighlight={productJunctionSelectionHighlight(
                junctions,
                effectiveInspection.selectedId,
              )}
              onOpenJunction={openJunction}
              markerOpenerTestId={(junction) => `cloning-junction-select-${String(junction.index)}`}
            />,
            <div key="config" className="cloning-config">
              <CloningDocumentLine
                title="Linear fragments"
                document={document}
                enzymeNames={enzymeNames}
              />
              {insertRows}
              <InsertEndsList inserts={analysis.inserts} />
            </div>,
            productOverview,
            linearReadiness,
          ]}
        </WorkspaceQuadrants>
      );
    }
    if (step === "vector") {
      return (
        <StepQuadrants step="vector">
          {[
            <VectorPreview
              key="dna"
              document={orientedVector}
              analysis={analysis}
              selected={selected}
              selection={vectorSelection}
              onSelectionChange={setVectorSelection}
              onSelectionRefused={ignoreSelectionRefusal}
            />,
            <div key="config" className="cloning-config">
              <DocumentSourceSelect
                label="Vector source"
                testId="cloning-vector-source"
                value={vectorSourceId}
                documents={vectorSources}
                offerOrder={vectorSources}
                onPick={(documentId) => {
                  changeVectorSource(documentId);
                }}
              />
              <VectorCuts
                analysis={analysis}
                selected={selected}
                sourceLength={orientedVector?.residues.length ?? 0}
                onSelectedChange={setVectorCuts}
              />
              <div className="cloning-vector-orientation">
                <OrientationButtons
                  label="Orientation"
                  testId="cloning-vector-orientation"
                  value={vectorOrientation}
                  onChange={changeVectorOrientation}
                />
              </div>
              <AnnotationIndex
                features={orientedVector?.features ?? []}
                testId="cloning-vector-annotations"
                label="Vector annotations"
              />
            </div>,
            vectorOverview,
            readiness,
          ]}
        </StepQuadrants>
      );
    }
    if (step === "fragment") {
      return (
        <StepQuadrants step="fragment">
          {[
            <FragmentPreview
              key="dna"
              insert={inspectedInsert}
              row={inspectedRow}
              documents={documents}
              sourceOptions={
                inspectedRow === null ? null : (sourceOptions.get(inspectedRow.id) ?? null)
              }
              selection={fragmentSelection}
              onSelectionChange={setFragmentSelection}
              onSelectionRefused={ignoreSelectionRefusal}
            />,
            <div key="config" className="cloning-config">
              {insertRows}
              <InsertEndsList inserts={analysis.inserts} />
            </div>,
            overview,
            readiness,
          ]}
        </StepQuadrants>
      );
    }
    return (
      <StepQuadrants step="product">
        {[
          <ProductWorkspace
            key="dna"
            payload={effectivePayload}
            productDocument={productDocument}
            junctions={junctions}
            selectedJunctionId={effectiveInspection.selectedId}
            selection={productSelection}
            onSelectionChange={setProductSelection}
            onSelectionRefused={ignoreSelectionRefusal}
            onMarkerSelect={openJunctionFromMap}
            viewRequest={productViewRequest}
          />,
          <div key="config" className="cloning-config">
            <ProductConfiguration
              mode={mode}
              analysis={analysis}
              productName={effectivePayload === null ? null : effectiveName}
            />
            <AnnotationIndex
              features={effectivePayload?.features ?? []}
              testId="cloning-product-annotations"
              label="Product annotations"
            />
          </div>,
          productOverview,
          readiness,
        ]}
      </StepQuadrants>
    );
  })();

  const productNameValue = effectiveName ?? "";
  const nameEmpty = productNameValue.trim() === "";
  const createDisabled =
    busy || submitting || effectivePayload === null || (tabbed && (nameEmpty || createdSame));
  const footer = (
    <>
      {tabbed ? (
        <>
          <label className="modal__field assembly-footer__name">
            <span>Product name</span>
            <input
              value={productNameValue}
              spellCheck={false}
              title={productNameValue}
              onChange={(event) => {
                setCreateError(null);
                setEditedProductName(event.target.value);
              }}
              data-testid="cloning-product-name"
            />
          </label>
          <label className="assembly-toggle">
            <input
              type="checkbox"
              checked={closeOnCreate}
              onChange={(event) => {
                setCloseOnCreate(event.target.checked);
              }}
              data-testid="cloning-close-on-create"
            />
            <span>Close when created</span>
          </label>
          {createdSame ? (
            <p className="modal__hint" role="status" data-testid="cloning-created-status">
              Product created: {productNameValue}
            </p>
          ) : null}
        </>
      ) : (
        blocker
      )}
      <button type="button" className="link-button cloning-footer__action" onClick={onClose}>
        Cancel
      </button>
      <button
        type="button"
        className="primary-button cloning-footer__action"
        disabled={createDisabled}
        {...(createdSame
          ? {
              title:
                "This product has already been created; change the plan or name to create another.",
            }
          : {})}
        onClick={() => {
          void submit();
        }}
        data-testid="cloning-product-create"
      >
        Create product
      </button>
    </>
  );

  const commonProps = {
    dialogRef,
    title: titleOf(mode),
    titleId: "cloning-dialog-title",
    dialogTestId: TESTID,
    hintTestId: HINT_TESTID,
    className: "assembly-modal",
    hint: hintOf(mode),
    onClose,
    footer,
    testIdPrefix: "cloning",
  } as const;

  return tabbed ? (
    <WizardShell
      {...commonProps}
      steps={STEPS}
      lowerRightCreation
      activeStep={step}
      onStepSelect={(next) => {
        setStep(next);
        setProductViewRequest(null);
      }}
      stepsLabel="Insert Fragment steps"
    >
      <>
        {stepPanel}
        {createError !== null && (
          <p className="modal__error" role="alert" data-testid="cloning-create-error">
            {createError}
          </p>
        )}
      </>
    </WizardShell>
  ) : (
    <WizardShell {...commonProps}>
      <>
        {stepPanel}
        {createError !== null && (
          <p className="modal__error" role="alert" data-testid="cloning-create-error">
            {createError}
          </p>
        )}
      </>
    </WizardShell>
  );
}
