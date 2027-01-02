/**
 * The Fragments tab: the ordered rows, the workspace quadrant, source picking,
 * paste, the per-row guardrails and the row count and order controls.
 */

import { type JSX, type RefObject, useEffect, useRef, useState } from "react";
import { type Feature, type MoleculeDocument, type Span } from "@slapgene/core";
import { type RecentEntry } from "../../../../shared/ipc";
import { remedyFocusSelectorFor, type AssemblyReadiness } from "../../assembly-readiness";
import {
  type AssemblyEntry,
  type AssemblyPrimerPairView,
  type AssemblyPrimerView,
  type GoldenGateFragmentReport,
} from "../../assembly-model";
import {
  type Orientation,
  type PlannedAmplicon,
  type PlannedPart,
} from "../../assembly-wizard-model";
import { describeWorkspaceSelection } from "../../assembly-workspace-model";
import { FragmentsPartPreview, partPreviewFeatures } from "./fragments-part-preview";
import { PrimerBindingInspector, PrimerPairEditor } from "../wizard/PrimerPairEditor";
import { SelectableWorkspace } from "../wizard/SelectableWorkspace";
import { SourcePorts, SOURCE_DROP_REFUSALS } from "../wizard/SourcePorts";
import { WizardNotice } from "../wizard/WizardNotice";
import { WizardQuadrant, WizardQuadrants } from "../wizard/WizardQuadrants";
import { expectedFragmentLength } from "../wizard/gibson-readiness-model";
import { grouped } from "../wizard/grouped-number";

import "./assembly-prep-panel.css";
import {
  goldenGateInsertOverlay,
  goldenGateInsertPreparationFor,
  regionPatch,
} from "./assembly-derivations";
import {
  type NamedError,
  type FragmentRow,
  type LastValidPair,
  type RowDesign,
  type PlannedRow,
  regionLabel,
} from "../assembly/assembly-helpers";
import { FragmentRowEditor, type FragmentRowEditorProps } from "../assembly/fragment-row-editor";
import {
  PrimerWorkbenchRevealBack,
  PrimerWorkbenchRevealButton,
  usePrimerWorkbenchReveal,
} from "./primer-workbench-reveal";
import type { ProductReadinessSummary } from "../wizard/gibson-readiness-model";
import { GibsonReadinessPanel, remedyTargetFor, type ReadinessAction } from "./gibson-readiness";
import { ProductTopologyChoice } from "./linear-topology-choice";
import type { RemedyTarget } from "../../assembly-contracts";

/** One row's planned part, or null when the row could not be planned. */
export function plannedPartAt(planned: readonly PlannedRow[], index: number): PlannedPart | null {
  return planned[index]?.plan.part ?? null;
}

export function plannedErrorAt(planned: readonly PlannedRow[], index: number): NamedError | null {
  return planned[index]?.plan.error ?? null;
}

/** True when a document row names a document that is no longer open. */
export function rowDocumentLost(row: FragmentRow, documents: readonly MoleculeDocument[]): boolean {
  if (row.kind !== "document" || row.documentId === "") return false;
  return !documents.some((entry) => entry.documentId === row.documentId);
}

/** Choosing a source starts from a whole-molecule region in the new document. */
export function documentSourcePatch(documentId: string, name: string): Partial<FragmentRow> {
  // Reason: the previous document's span is not a coordinate in the new one;
  // clearing it keeps the row from slicing the new document at the old range.
  return { documentId, name, region: "whole", selection: null };
}

export function orientationPatch(value: string): Partial<FragmentRow> {
  return { orientation: value === "-" ? "-" : "+" };
}

export function reverseOrientation(orientation: Orientation): Orientation {
  return orientation === "+" ? "-" : "+";
}

export function resolvedFragmentIndex(
  rows: readonly FragmentRow[],
  activeRowKey: string | null,
): number {
  const index = rows.findIndex((row) => row.rowKey === activeRowKey);
  if (index >= 0) return index;
  return rows.length > 0 ? 0 : -1;
}

export function rowAt(rows: readonly FragmentRow[], index: number): FragmentRow | null {
  return index < 0 ? null : (rows[index] ?? null);
}

export function planAt(planned: readonly PlannedRow[], index: number): PlannedRow["plan"] | null {
  return index < 0 ? null : (planned[index]?.plan ?? null);
}

/** Everything the Fragment tab reads from the active row, resolved once. */
interface FragmentsStepContext {
  readonly resolvedIndex: number;
  readonly sectionId: string;
  readonly row: FragmentRow | null;
  readonly part: PlannedPart | null;
  readonly design: RowDesign | null;
  readonly sourceDocument: MoleculeDocument | null;
  readonly workspaceDocument: MoleculeDocument | null;
}

function fragmentsStepContext(props: FragmentsStepProps): FragmentsStepContext {
  const resolvedIndex = resolvedFragmentIndex(props.rows, props.activeRowKey);
  const row = rowAt(props.rows, resolvedIndex);
  const plan = planAt(props.planned, resolvedIndex);
  return {
    resolvedIndex,
    sectionId: String(Math.max(resolvedIndex, 0)),
    row,
    part: plan?.part ?? null,
    design: row?.design ?? null,
    sourceDocument: activeSourceDocument(row, props.documents),
    workspaceDocument: workspaceDocumentFor(row, props.documents, props.pastedDocument),
  };
}

/** The document a row's workspace shows; a pasted row has none of its own. */
export function activeSourceDocument(
  row: FragmentRow | null,
  documents: readonly MoleculeDocument[],
): MoleculeDocument | null {
  if (row?.kind !== "document") return null;
  return documents.find((entry) => entry.documentId === row.documentId) ?? null;
}

export function fragmentWorkspaceKey(
  row: FragmentRow | null,
  document: MoleculeDocument | null,
): string {
  return `fragment-workspace:${row?.rowKey ?? "none"}:${String(document?.revision ?? 0)}`;
}

export function fragmentSitesReason(row: FragmentRow | null): string {
  return row === null
    ? "add a fragment row to inspect its document"
    : "the fragment step has no enzyme selection; drag a region or click a feature to choose the insert";
}

/** The row's own document, or the pasted workspace when it has none. */
export function workspaceDocumentFor(
  row: FragmentRow | null,
  documents: readonly MoleculeDocument[],
  pasted: MoleculeDocument | null,
): MoleculeDocument | null {
  return activeSourceDocument(row, documents) ?? pasted;
}

export function fragmentWorkspaceTitle(row: FragmentRow | null): string {
  return `Fragment · ${row?.name ?? "no row"}`;
}

/**
 * The transient binding view the DNA quadrant shows instead of the map.
 *
 * The Fragment workspace keeps its Map as the default; opening a primer row's
 * Inspect action replaces the Map canvas with the published binding detail in
 * the shared workspace's Sequence slot, and `Back to map` returns. The caller
 * owns the state and focus.
 */
interface FragmentBindingView {
  readonly primer: AssemblyPrimerView;
  readonly side: "forward" | "reverse";
  readonly part: PlannedPart | null;
  /** View-only source annotations already mapped into the template frame. */
  readonly templateFeatures: readonly Feature[];
  readonly headingRef: RefObject<HTMLHeadingElement>;
  readonly onBack: () => void;
  /** Close the detail because the shared workspace strip chose another view. */
  readonly onExit: () => void;
}

export function FragmentsWorkspaceQuadrant({
  row,
  document,
  onSelectionChange,
  onSelectionRefused,
  binding = null,
}: {
  readonly row: FragmentRow | null;
  readonly document: MoleculeDocument | null;
  readonly onSelectionChange: (span: Span | null) => void;
  readonly onSelectionRefused: (code: string, message: string) => void;
  /** The open primer binding view, or null for the default Map workspace. */
  readonly binding?: FragmentBindingView | null;
}): JSX.Element {
  return (
    <WizardQuadrant quadrant="dna" modifier="dna" testId="assembly-quad-fragments-dna">
      <SelectableWorkspace
        key={fragmentWorkspaceKey(row, document)}
        document={document}
        selection={row?.selection ?? null}
        onSelectionChange={onSelectionChange}
        onSelectionRefused={onSelectionRefused}
        sites={[]}
        sitesReason={fragmentSitesReason(row)}
        title={fragmentWorkspaceTitle(row)}
        testId="assembly-fragment-workspace"
        detail={
          binding === null
            ? null
            : {
                onExit: binding.onExit,
                content: (
                  /* The cell is `overflow: hidden`, so this wrapper is the one
                   * scroll surface for a long inspector and is a tab stop for
                   * that reason. */
                  <div
                    className="primer-binding-workspace"
                    data-testid="assembly-binding-workspace"
                    tabIndex={0}
                    aria-label={`${binding.primer.name.trim() === "" ? "Primer" : binding.primer.name} binding workspace`}
                  >
                    <PrimerBindingInspector
                      primer={binding.primer}
                      side={binding.side}
                      part={binding.part}
                      templateFeatures={binding.templateFeatures}
                      headingRef={binding.headingRef}
                      onBack={binding.onBack}
                    />
                  </div>
                ),
              }
        }
      />
    </WizardQuadrant>
  );
}

export function FragmentsGoldenGateExplainer({ enzyme }: { readonly enzyme: string }): JSX.Element {
  return (
    <div className="assembly-wizard__group" data-testid="assembly-gg-fragment">
      <p className="modal__hint" data-testid="assembly-gg-fragment-path">
        Digest with {enzyme} only: every row must already carry two flanking {enzyme} sites. Add one
        or more inserts; their list order is the product order, one junction per adjacent pair, and
        the last row joins back to the vector. Run PCR and then digest needs primer design and is a
        later G07 slice.
      </p>
      <p className="modal__hint">
        Insert orientation is the row&apos;s Orientation control; the wizard applies it with the
        science reverse-complement helper before the request, so the ordered fragments are sent
        forward with their residues already oriented.
      </p>
    </div>
  );
}

/** The Golden Gate explainer, and the empty-state sentence before any row. */
export function FragmentsIntro({
  isGoldenGate,
  enzyme,
  isEmpty,
}: {
  readonly isGoldenGate: boolean;
  readonly enzyme: string;
  readonly isEmpty: boolean;
}): JSX.Element {
  return (
    <>
      {isGoldenGate && <FragmentsGoldenGateExplainer enzyme={enzyme} />}
      {isEmpty && <FragmentsEmptyHint />}
    </>
  );
}

export function FragmentsEmptyHint(): JSX.Element {
  return (
    <p className="modal__hint" data-testid="assembly-fragments-empty">
      No fragments yet. Add an open DNA document or paste a sequence; an assembly needs the vector
      plus at least one insert.
    </p>
  );
}

/** The compact ordered list plus the selected row's inspector. */
export function FragmentsRowsSection(
  props: FragmentsStepProps & { readonly resolvedIndex: number },
): JSX.Element | null {
  if (props.rows.length === 0) return null;
  return (
    <>
      <FragmentsCompactRowList {...props} />
      <FragmentsSelectedInspector {...props} />
    </>
  );
}

/**
 * The multi-insert list: one focusable row per fragment, in product order.
 *
 * Selection is the list's own button; the inspector beside it owns the editor,
 * so a five-insert assembly is five short lines instead of five full forms.
 * Each item carries its occurrence key, which survives reorder because the key
 * comes from the row, never from its index.
 */
export function FragmentsCompactRowList(
  props: FragmentsStepProps & { readonly resolvedIndex: number },
): JSX.Element {
  return (
    <ol className="assembly-fragment-list" data-testid="assembly-fragment-list">
      {props.rows.map((row, index) => {
        const active = index === props.resolvedIndex;
        const part = plannedPartAt(props.planned, index);
        const hasSource =
          row.kind === "pasted" ? row.pastedResidues.length > 0 : row.documentId !== "";
        const detail = hasSource
          ? part === null
            ? "not planned yet"
            : `${part.length.toLocaleString("en-US")} bp · ${part.topology}`
          : "no source";
        return (
          <li
            key={row.rowKey}
            data-row-key={row.rowKey}
            data-testid={`assembly-fragment-list-row-${String(index)}`}
          >
            <button
              type="button"
              className={
                active
                  ? "assembly-fragment-list__row assembly-fragment-list__row--active"
                  : "assembly-fragment-list__row"
              }
              aria-pressed={active}
              onClick={() => {
                props.setActiveRowKey(row.rowKey);
              }}
              data-testid={`assembly-row-activate-${String(index)}`}
            >
              <span className="assembly-fragment-list__order">{index + 1}</span>
              <span className="assembly-fragment-list__name">{row.name}</span>
              <span className="assembly-fragment-list__detail">{detail}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The selected row's full editor.
 *
 * It renders one row, keyed by its occurrence, so replacing a source or
 * reordering rows keeps the editor identity stable and never appends a second
 * form.
 */
export function FragmentsSelectedInspector(
  props: FragmentsStepProps & { readonly resolvedIndex: number },
): JSX.Element {
  const editor = fragmentRowEditorProps(props, props.resolvedIndex);
  const selectedRowKey = editor?.row.rowKey ?? null;
  const inspectorRef = useRef<HTMLElement | null>(null);

  // CU11: the compact one-column layout stacks the source workspace above this
  // editor, so with several rows mounted only the list used to be visible. When
  // the selected row changes (including the initial selection), reveal its
  // editor if it is outside the dialog's scroll viewport. The move is a layout
  // correction only: it never changes the selected row, the plan or the focus.
  useEffect(() => {
    if (selectedRowKey === null) return;
    const node = inspectorRef.current;
    if (node === null) return;
    const scroller = node.closest<HTMLElement>(".modal__body") ?? document.documentElement;
    const view = scroller.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    // VF05 closure: a compact editor that fits the body viewport is revealed
    // whole, so its source, name and range controls are edited together; only
    // an editor taller than the viewport falls back to the first-160-px rule.
    const stickyInset = 44;
    const available = Math.max(1, view.height - stickyInset);
    const top = Math.max(box.top, view.top + stickyInset);
    const visible = Math.max(0, Math.min(box.bottom, view.bottom) - top);
    const fullyVisible = box.height <= available && visible >= box.height - 1;
    if (!fullyVisible && visible < Math.min(box.height, 160)) {
      node.scrollIntoView({ block: "nearest" });
    } else if (box.height <= available && !fullyVisible) {
      node.scrollIntoView({ block: "nearest" });
    }
  }, [selectedRowKey]);

  if (editor === null) {
    return (
      <p className="modal__hint" data-testid="assembly-fragment-inspector-empty">
        Add a fragment row to edit its source, method and range.
      </p>
    );
  }
  return (
    <section
      ref={inspectorRef}
      className="assembly-fragment-inspector"
      data-testid="assembly-fragment-inspector"
      data-row-key={editor.row.rowKey}
      data-remedy-anchor="source-picker"
      tabIndex={-1}
    >
      <ol className="assembly-wizard__rows assembly-wizard__rows--single">
        <FragmentRowEditor key={editor.row.rowKey} {...editor} />
      </ol>
    </section>
  );
}

/**
 * The one-insert flow's single slot: the insert is the primary control, with
 * its source, region, template-vs-direct choice, orientation and expected
 * length in the configuration column.
 *
 * The slot always exists. Before a source is chosen it is one editable, empty
 * insert, and the source controls sit inside the slot so the way in is visible
 * without scrolling to a secondary "more fragments" area. There is no
 * "add another insert" control here: a chosen source fills this slot, and more
 * inserts are the multi-fragment entry's job.
 */
function FragmentsInsertSlot(
  props: FragmentsStepProps & {
    readonly onSourceAnchor?: ((node: HTMLElement | null) => void) | undefined;
  },
): JSX.Element {
  const editor = props.rows.length === 1 ? fragmentRowEditorProps(props, 0) : null;
  return (
    <section className="assembly-insert" data-testid="assembly-insert-slot" data-entry="single">
      <h3 className="visually-hidden">Insert</h3>
      {editor === null ? (
        <p
          className="modal__hint assembly-insert__empty"
          data-testid="assembly-fragments-empty"
          data-slot="empty"
        >
          This one insert is the only fragment. Choose its source below, from an open DNA document,
          a recent file, or a pasted sequence; the choice fills this slot.
        </p>
      ) : (
        <>
          <ol
            className="assembly-wizard__rows assembly-wizard__rows--single"
            data-testid="assembly-rows"
          >
            <FragmentRowEditor key={editor.row.rowKey} {...editor} />
          </ol>
        </>
      )}
      <FragmentsSourceSection props={props} single onAnchor={props.onSourceAnchor} />
    </section>
  );
}

/** The named source ports: the way into the insert slot, or the way to add one. */
function FragmentSourcePorts(props: FragmentsStepProps): JSX.Element {
  return (
    <SourcePorts
      scope="fragments"
      recent={props.recent}
      busy={props.sourceBusy}
      open={props.sourceListOpen === "fragment"}
      onToggleOpen={() => {
        props.setSourceListOpen((current) => (current === "fragment" ? null : "fragment"));
      }}
      onBrowse={() => {
        void props.pickSource("fragment", props.onSelectFile, "browse");
      }}
      onChooseRecent={(recentId) => {
        void props.pickSource("fragment", () => props.onOpenRecent(recentId), "list");
      }}
      onDropFile={(file) => {
        void props.pickSource("fragment", () => props.onDropSource(file), "drop");
      }}
      onDropRefusal={(code) => {
        props.noteWorkspaceRefusal(code, SOURCE_DROP_REFUSALS[code]);
      }}
    />
  );
}

/**
 * The two source-section layouts, so the shared component has no repeated
 * three-way ternaries.
 */
const SOURCE_SECTION_VARIANTS = {
  single: {
    className: "assembly-insert__source",
    testId: "assembly-insert-source",
    title: "Insert source",
    anchor: "source-picker",
    tabIndex: -1,
  },
  multi: {
    className: "assembly-secondary",
    testId: "assembly-fragment-secondary",
    title: "More fragments",
    anchor: undefined,
    tabIndex: undefined,
  },
} as const;

/**
 * The source controls, shared by the single insert slot and the multi entry's
 * secondary area. The single entry's copy never says "add another": its
 * handlers are the dialog's replace path, so the wording matches what happens.
 */
function FragmentsSourceSection({
  props,
  single,
  onAnchor,
}: {
  readonly props: FragmentsStepProps;
  readonly single: boolean;
  readonly onAnchor?: ((node: HTMLElement | null) => void) | undefined;
}): JSX.Element {
  const variant = single ? SOURCE_SECTION_VARIANTS.single : SOURCE_SECTION_VARIANTS.multi;
  return (
    <section
      className={variant.className}
      data-testid={variant.testId}
      data-remedy-anchor={variant.anchor}
      ref={single ? onAnchor : undefined}
      tabIndex={variant.tabIndex}
    >
      <h3 className="visually-hidden">{variant.title}</h3>
      {!single && props.isTerminalHomology && props.entry === "multi" && (
        <FragmentsRowCountToolbar
          canAddDocument={props.canAddDocument}
          rowCount={props.rows.length}
          nestedOpenerRef={props.nestedOpenerRef}
          onAdd={props.addDocumentFragment}
          onRemoveLast={() => {
            props.removeRow(props.rows.length - 1);
          }}
          onOpenCount={() => {
            props.setCountDialogOpen(true);
          }}
          onOpenOrder={() => {
            props.setOrderDialogOpen(true);
          }}
        />
      )}
      <FragmentSourcePorts {...props} />
      <FragmentDocumentRow
        documentCount={props.documents.length}
        canAddDocument={props.canAddDocument}
        onAdd={props.addDocumentFragment}
        single={single}
      />
      <details className="assembly-paste-disclosure" open={props.pasteError !== null || undefined}>
        <summary data-testid="assembly-paste-summary">Paste sequence…</summary>
        <PasteFragmentFieldset
          text={props.pasteText}
          error={props.pasteError}
          onText={props.setPasteText}
          onAdd={props.addPastedFragment}
          single={single}
        />
        {single && (
          <p className="modal__hint" data-testid="assembly-insert-replaces">
            A source replaces this insert slot; it never adds a second fragment. Use the
            multi-fragment entry when the assembly needs more than one insert.
          </p>
        )}
      </details>
    </section>
  );
}

/** The editor props for one row, so the list and the single slot share them. */
function fragmentRowEditorProps(
  props: FragmentsStepProps,
  index: number,
): FragmentRowEditorProps | null {
  const row = props.rows[index];
  if (row === undefined) return null;
  const sourceTopology =
    row.kind === "pasted"
      ? "linear"
      : (props.documents.find((entry) => entry.documentId === row.documentId)?.topology ??
        "linear");
  return {
    row,
    index,
    rowCount: props.rows.length,
    singleEntry: props.entry === "single",
    part: plannedPartAt(props.planned, index),
    error: plannedErrorAt(props.planned, index),
    lost: rowDocumentLost(row, props.documents),
    fragmentRange: row.selection ?? props.selectionFor(row.documentId),
    sourceLength:
      row.kind === "pasted"
        ? row.pastedResidues.length
        : (props.documents.find((entry) => entry.documentId === row.documentId)?.residues.length ??
          null),
    sourceTopology,
    report: props.isGoldenGate ? props.fragmentReportFor(row.rowKey) : null,
    isGoldenGate: props.isGoldenGate,
    isTerminalHomology: props.isTerminalHomology,
    documents: props.documents,
    offerOrder: props.offerOrder,
    vectorDocumentId: props.vectorDocumentId,
    onDocument: (documentId, name) => {
      props.updateRow(index, documentSourcePatch(documentId, name));
    },
    onName: (name) => {
      props.updateRow(index, { name });
    },
    onRegion: (region) => {
      props.updateRow(index, regionPatch(props.isTerminalHomology, region));
    },
    onRange: (start, end) => {
      props.updateRow(index, {
        selection: { kind: "range", start: start - 1, end },
        ...regionPatch(props.isTerminalHomology, "selection"),
      });
    },
    onOrientation: (value) => {
      props.updateRow(index, orientationPatch(value));
    },
    onSourceMode: (mode) => {
      props.updateRow(index, { sourceMode: mode });
    },
    onMove: (delta) => {
      props.moveRow(index, delta);
    },
    onReverse: () => {
      props.updateRow(index, {
        orientation: reverseOrientation(row.orientation),
      });
    },
    onRemove: () => {
      props.removeRow(index);
    },
  };
}

/** Add/remove rows, plus the count and order dialogs the multi entry offers. */
export function FragmentsRowCountToolbar({
  canAddDocument,
  rowCount,
  nestedOpenerRef,
  onAdd,
  onRemoveLast,
  onOpenCount,
  onOpenOrder,
}: {
  readonly canAddDocument: boolean;
  readonly rowCount: number;
  readonly nestedOpenerRef: { current: HTMLButtonElement | null };
  readonly onAdd: () => void;
  readonly onRemoveLast: () => void;
  readonly onOpenCount: () => void;
  readonly onOpenOrder: () => void;
}): JSX.Element {
  return (
    <div className="modal__row assembly-row-count-tools">
      <button
        type="button"
        className="link-button"
        disabled={!canAddDocument}
        onClick={onAdd}
        data-testid="assembly-fragments-more"
      >
        Add row
      </button>
      <button
        type="button"
        className="link-button"
        disabled={rowCount === 0}
        onClick={onRemoveLast}
        data-testid="assembly-fragments-fewer"
      >
        Remove last
      </button>
      <button
        type="button"
        className="link-button"
        onClick={(event) => {
          nestedOpenerRef.current = event.currentTarget;
          onOpenCount();
        }}
        data-testid="assembly-fragments-count-open"
      >
        Count…
      </button>
      <button
        type="button"
        className="link-button"
        disabled={rowCount < 2}
        onClick={(event) => {
          nestedOpenerRef.current = event.currentTarget;
          onOpenOrder();
        }}
        data-testid="assembly-fragments-order-open"
        data-remedy-focus="action:fragment-order"
      >
        Order…
      </button>
      <span className="visually-hidden" data-testid="assembly-fragments-count">
        {rowCount} fragment{rowCount === 1 ? "" : "s"}, in product order after the vector
      </span>
    </div>
  );
}

export function FragmentDocumentRow({
  documentCount,
  canAddDocument,
  onAdd,
  single = false,
}: {
  readonly documentCount: number;
  readonly canAddDocument: boolean;
  readonly onAdd: () => void;
  /** The one-insert slot uses replace wording and never says "add a row". */
  readonly single?: boolean;
}): JSX.Element {
  return (
    <div className="modal__row">
      <button
        type="button"
        className="link-button"
        disabled={!canAddDocument}
        onClick={onAdd}
        data-testid="assembly-add-document"
        data-remedy-focus="action:fragment-add"
      >
        {single ? "Use an open document as the Insert" : "Add fragment from document"}
      </button>
      <span className="visually-hidden">
        {single
          ? `Choose among ${String(
              documentCount,
            )} open DNA document(s); the vector is not offered, and a choice replaces the current insert instead of adding a second one.`
          : `${String(documentCount)} open DNA document${
              documentCount === 1 ? "" : "s"
            }; each row is its own part, and Add fragment from document skips the vector and the documents already listed.`}
      </span>
    </div>
  );
}

/** The pasted-sequence fieldset and its refusal. */
export function PasteFragmentFieldset({
  text,
  error,
  onText,
  onAdd,
  single = false,
}: {
  readonly text: string;
  readonly error: NamedError | null;
  readonly onText: (text: string) => void;
  readonly onAdd: () => void;
  /** The one-insert slot's paste replaces the insert rather than adding a row. */
  readonly single?: boolean;
}): JSX.Element {
  const legend = single ? "Use a pasted sequence as the Insert" : "Add a pasted fragment";
  const actionLabel = single ? "Use pasted sequence as the Insert" : "Add pasted fragment";
  return (
    <fieldset className="assembly-fragment" data-testid="assembly-paste">
      <legend>{legend}</legend>
      <label className="modal__field">
        <span>Pasted sequence</span>
        <textarea
          value={text}
          spellCheck={false}
          rows={3}
          onChange={(event) => {
            onText(event.target.value);
          }}
          data-testid="assembly-paste-text"
        />
      </label>
      <div className="modal__row">
        <button
          type="button"
          className="link-button"
          onClick={onAdd}
          data-testid="assembly-add-paste"
        >
          {actionLabel}
        </button>
        <span className="modal__hint">
          Whitespace is removed and the text is upper-cased; anything that is not IUPAC DNA is
          refused by name instead of being dropped.
        </span>
      </div>
      {error !== null && (
        <p
          className="modal__error"
          role="alert"
          id="assembly-paste-error"
          data-testid="assembly-paste-error"
        >
          <span className="assembly-code" data-testid="assembly-paste-error-code">
            {error.code}
          </span>
          : {error.message}
        </p>
      )}
    </fieldset>
  );
}

const EMPTY_PRIMER_EDITOR_DESIGN = {
  pair: null,
  amplicon: null,
  refusal: null,
  origin: "designed",
  bestEffort: null,
  targetTmCelsius: null,
} as const;

/** The pair a designed row carries, in the editor's own prop shape. */
export function primerEditorDesign(design: RowDesign | null): {
  readonly pair: AssemblyPrimerPairView | null;
  readonly amplicon: PlannedAmplicon | null;
  readonly refusal: NamedError | null;
  readonly origin: "designed" | "edited";
  readonly bestEffort: boolean | null;
  readonly targetTmCelsius: number | null;
} {
  if (design === null) return EMPTY_PRIMER_EDITOR_DESIGN;
  return {
    pair: design.pair,
    amplicon: design.amplicon,
    refusal: design.refusal,
    origin: design.origin,
    bestEffort: design.bestEffort ?? null,
    targetTmCelsius: design.targetTmCelsius ?? null,
  };
}

export function primerEditorSource(
  row: FragmentRow | null,
  part: PlannedPart | null,
  document: MoleculeDocument | null,
): { readonly origin: number; readonly length: number } | null {
  if (row?.orientation !== "+") return null;
  if (part === null || document === null) return null;
  return { origin: part.origin, length: document.residues.length };
}

// eslint-disable-next-line complexity, project/cognitive-complexity -- GX wave: The lower panel is a single preparation-driven switch; splitting it would duplicate the primer workbench.
export function FragmentPrimerQuadrant({
  row,
  part,
  error,
  design,
  document,
  sectionId,
  fragmentRange,
  isTerminalHomology,
  onEdit,
  productTopology,
  index,
  rowCount,
  staleReason = null,
  lastValid = null,
  inspectedSide = null,
  onInspect,
  revealBack = null,
  isGoldenGate = false,
  enzyme = "",
  report = null,
}: {
  readonly row: FragmentRow | null;
  readonly part: PlannedPart | null;
  readonly error: NamedError | null;
  readonly design: RowDesign | null;
  readonly document: MoleculeDocument | null;
  readonly sectionId: string;
  /** The row's own span, or the captured selection that seeds it. */
  readonly fragmentRange: Span | null;
  readonly isTerminalHomology: boolean;
  readonly onEdit: (
    side: "forward" | "reverse",
    patch: { readonly name?: string; readonly sequence?: string },
  ) => void;
  readonly productTopology?: "circular" | "linear" | undefined;
  readonly index: number;
  readonly rowCount: number;
  /** The dialog's explicit sentence when the template or region moved. */
  readonly staleReason?: string | null;
  /** The row's retained last-valid pair, shown read-only beside the live edit. */
  readonly lastValid?: LastValidPair | null;
  /** The side whose binding view the DNA quadrant shows, if any. */
  readonly inspectedSide?: "forward" | "reverse" | null;
  /** Open the DNA quadrant's binding view for one side of this row's pair. */
  readonly onInspect?: (side: "forward" | "reverse", opener: HTMLElement | null) => void;
  /** The compact reveal return action, when the workbench has been revealed. */
  readonly revealBack?: JSX.Element | null;
  readonly isGoldenGate?: boolean;
  readonly enzyme?: string;
  readonly report?: GoldenGateFragmentReport | null;
}): JSX.Element {
  const goldenGatePreparation = isGoldenGate ? goldenGateInsertPreparationFor(report) : null;
  const goldenGateOverlay =
    goldenGatePreparation === null ? null : goldenGateInsertOverlay(goldenGatePreparation, enzyme);
  const editable = isTerminalHomology && row !== null && row.sourceMode === "template";
  const primerDesign = primerEditorDesign(design);
  // D10: the active row's AmpliconStatus is the one carrier of its amplicon
  // length; the secondary preparation prose still reports the source length.
  const authoritativeAmpliconStatus =
    editable && primerDesign.pair !== null && primerDesign.amplicon !== null;
  const sourceMode = row?.sourceMode ?? ("template" as const);
  const hasDesign = design?.amplicon != null;
  // A template row still waiting for its pair has no prepared amplicon yet:
  // the raw source selection must never be reported as prepared DNA.
  const preparedLength =
    sourceMode === "direct" || hasDesign
      ? expectedFragmentLength(part, design?.amplicon ?? null)
      : null;
  // The lower-left preview repeats the workspace only when it carries the same
  // annotated whole-source result. Existing one-insert acceptance coverage
  // (`assembly.spec.ts:346`, `accessibility.spec.ts:2349`) requires a genuine
  // PartPreview for an unannotated whole-source fragment, so that existing
  // surface stays; the annotated duplicate the review found is suppressed.
  const previewHasAnnotations =
    part !== null && document !== null ? partPreviewFeatures(part, document).length > 0 : false;
  const previewDuplicatesSource =
    part !== null &&
    document !== null &&
    row !== null &&
    row.sourceMode === "template" &&
    design?.amplicon == null &&
    part.orientation === "+" &&
    part.topology === document.topology &&
    part.residues === document.residues &&
    previewHasAnnotations;
  const showWorkbench = editable || primerDesign.pair !== null || lastValid !== null;
  const preparation = (
    <FragmentPreparationPanel
      mode={sourceMode}
      hasDesign={hasDesign}
      sourceLength={document?.residues.length ?? null}
      preparedLength={preparedLength}
      circular={document?.topology === "circular"}
      omitPreparedLength={authoritativeAmpliconStatus}
      testId={`assembly-fragment-prep-panel-${sectionId}`}
    />
  );
  const preview = previewDuplicatesSource ? null : (
    <FragmentsPartPreview
      part={part}
      error={error}
      design={design}
      source={document}
      sectionId={sectionId}
      label={fragmentPartPreviewLabel(row, design, sectionId, fragmentRange)}
      isGoldenGate={isGoldenGate}
      enzyme={enzyme}
      goldenGatePreparation={goldenGatePreparation}
      goldenGateOverlay={goldenGateOverlay}
    />
  );
  const preparedPreview =
    showWorkbench || preview !== null ? (
      <details
        className="assembly-prepared-preview"
        data-testid="assembly-fragment-prepared-details"
      >
        <summary data-testid="assembly-fragment-prepared-details-summary">
          {preview === null ? "Preparation details" : "Prepared preview"}
        </summary>
        {showWorkbench ? preparation : null}
        {preview}
      </details>
    ) : null;
  return (
    <WizardQuadrant
      quadrant="primers"
      modifier="schematic"
      testId="assembly-quad-fragments-schematic"
    >
      {revealBack}
      {showWorkbench ? (
        <>
          <PrimerPairEditor
            pair={primerDesign.pair}
            amplicon={primerDesign.amplicon}
            refusal={primerDesign.refusal}
            origin={primerDesign.origin}
            source={primerEditorSource(row, part, document)}
            sectionId={sectionId}
            productTopology={productTopology}
            terminalReverse={productTopology === "linear" && index === rowCount - 1}
            bestEffort={primerDesign.bestEffort}
            targetTmCelsius={primerDesign.targetTmCelsius}
            staleReason={staleReason}
            lastValid={lastValid}
            inspectedSide={inspectedSide}
            {...(onInspect === undefined ? {} : { onInspect })}
            onChange={(side, patch) => {
              onEdit(side, patch);
            }}
            {...(editable
              ? {
                  missingReason: (
                    <p
                      className="modal__hint"
                      data-testid={`assembly-row-primers-missing-${sectionId}`}
                    >
                      PCR primers are required for this insert.
                    </p>
                  ),
                }
              : {})}
          />
          {preparedPreview}
        </>
      ) : (
        <>
          {preparation}
          {preparedPreview}
        </>
      )}
    </WizardQuadrant>
  );
}

/**
 * The lower-left panel's preparation facts for a fragment row. It reports the
 * two lengths apart and changes with the preparation: a PCR pair is pending or
 * authoritative, or the insert is already prepared and needs no PCR. No map is
 * drawn here, so the panel never duplicates the source workspace.
 */
function preparedLengthFact(
  preparedLength: number | null,
  omitPreparedLength: boolean,
): string | null {
  if (omitPreparedLength) return null;
  return preparedLength === null
    ? "Pending primer design"
    : `Prepared ${grouped(preparedLength)} bp`;
}

export function FragmentPreparationPanel({
  mode,
  hasDesign,
  sourceLength,
  preparedLength,
  circular,
  omitPreparedLength = false,
  testId,
}: {
  readonly mode: "template" | "direct";
  readonly hasDesign: boolean;
  readonly sourceLength: number | null;
  readonly preparedLength: number | null;
  readonly circular: boolean;
  /** True when the same active row's authoritative AmpliconStatus carries the
   * amplicon length, so this secondary fact does not restate it. */
  readonly omitPreparedLength?: boolean;
  readonly testId: string;
}): JSX.Element {
  const prep = mode === "template" ? (hasDesign ? "pcr-valid" : "pcr-pending") : "direct";
  const source =
    sourceLength === null ? "Source length unavailable" : `Source ${grouped(sourceLength)} bp`;
  const prepared = preparedLengthFact(preparedLength, omitPreparedLength);
  const sentence =
    prep === "pcr-pending"
      ? "PCR primers are required; the target region is above and the amplicon is pending."
      : prep === "pcr-valid"
        ? "The forward and reverse workbench above is the authoritative prepared amplicon with its added tails."
        : `PCR not required; the selected region is the insert with no primer pair.${
            circular ? " A circular source needs PCR or a supported preparation." : ""
          }`;
  return (
    <div className="assembly-prep-panel" data-testid={testId} data-prep={prep}>
      <p className="modal__hint" data-testid={`${testId}-lengths`}>
        {prepared === null ? source : `${source} · ${prepared}`}
      </p>
      <p className="modal__hint" data-testid={`${testId}-detail`}>
        {sentence}
      </p>
    </div>
  );
}

/** Source annotations in the same display frame as the binding template. */
function bindingTemplateFeatures(
  part: PlannedPart | null,
  source: MoleculeDocument | null,
): readonly Feature[] {
  if (part === null || source === null) return [];
  // The source-form row plan is normally untailed. A tail-offset projection
  // is valid only when the displayed residues are the corresponding amplicon.
  if (part.amplicon !== undefined && part.amplicon.residues !== part.residues) return [];
  return partPreviewFeatures(part, source);
}

/** The lower-left map's own name: a pending template part is a source region. */
function fragmentPartPreviewLabel(
  row: FragmentRow | null,
  design: RowDesign | null,
  sectionId: string,
  fragmentRange: Span | null,
): string {
  if (row?.sourceMode === "template" && design?.amplicon == null) {
    return `Selected source region · ${regionLabel(row.region, fragmentRange)}`;
  }
  return `Fragment ${String(Math.max(Number(sectionId), 0) + 1)} preview`;
}

function FragmentsValidationQuadrant({
  navigationAction,
  workspaceNotice,
  row,
  sectionId,
  readiness,
  productSummary = null,
  onRemedyTarget,
  onOpenPrimerDesign,
}: {
  readonly workspaceNotice: NamedError | null;
  readonly row: FragmentRow | null;
  readonly sectionId: string;
  readonly readiness?: AssemblyReadiness | undefined;
  readonly productSummary?: ProductReadinessSummary | null | undefined;
  readonly onRemedyTarget?: ((target: RemedyTarget) => void) | undefined;
  readonly navigationAction?: ReadinessAction | undefined;
  readonly onOpenPrimerDesign?: (() => void) | undefined;
}): JSX.Element {
  const remedyTarget =
    readiness !== undefined && readiness.phase !== "ready" && readiness.phase !== "calculating"
      ? (readiness.reason.target ?? remedyTargetFor(readiness.reason))
      : null;
  const hostable = fragmentRemedyHostable(remedyTarget, onOpenPrimerDesign !== undefined);
  return (
    <WizardQuadrant
      quadrant="validation"
      modifier="readiness"
      testId="assembly-quad-fragments-validation"
    >
      <GibsonReadinessPanel
        readiness={readiness}
        currentTab="fragments"
        productSummary={productSummary}
        action={navigationAction}
        target={remedyTarget}
        testId="assembly-readiness-fragments"
        {...(hostable && remedyTarget !== null
          ? {
              onTarget: (target: RemedyTarget) => {
                if (target.kind === "primer-design") {
                  onOpenPrimerDesign?.();
                  return;
                }
                onRemedyTarget?.(target);
              },
            }
          : {})}
      >
        <WizardNotice kind="facts" testId="assembly-active-row">
          {activeRowLabel(row, sectionId)}
        </WizardNotice>
        <div
          className="assembly-fragment-invalidation"
          data-testid="assembly-fragment-invalidation"
        >
          <p className="modal__hint" data-testid="assembly-fragment-invalidation-detail">
            What clears the design: a source, region, orientation, map selection, add, remove,
            reorder or fragment-count change clears the designed and edited primers and the product,
            so a stale pair can never reach the run.
          </p>
        </div>
      </GibsonReadinessPanel>
      {workspaceNotice !== null && (
        <WizardNotice
          kind="notice"
          testId="assembly-workspace-notice-fragments"
          codeTestId="assembly-workspace-notice-fragments-code"
          code={workspaceNotice.code}
        >
          {workspaceNotice.message}
        </WizardNotice>
      )}
    </WizardQuadrant>
  );
}

export function activeRowLabel(row: FragmentRow | null, sectionId: string): string {
  if (row === null) return "No fragment row yet";
  return `Row ${String(Math.max(Number(sectionId), 0) + 1)}: ${row.name} · ${describeWorkspaceSelection(
    row.selection,
  )}`;
}

/**
 * True when this step can actually move focus for a remedy target.
 *
 * A source or range target lives in this step. A primer-design target is the
 * Product step's action, so it is hostable only when the dialog supplied the
 * opener; otherwise the panel stays a sentence rather than a dead button.
 */
export function fragmentRemedyHostable(
  target: RemedyTarget | null,
  canOpenPrimerDesign: boolean,
): boolean {
  if (target === null) return false;
  if (target.kind === "action" && target.tab === "fragments") return true;
  if (target.kind === "source-picker" || target.kind === "range-editor") {
    // The Vector step's source and range controls live in its own panel; this
    // step must not host a control that would focus the insert source instead.
    return target.occurrenceId === "fragment";
  }
  return (
    target.kind === "primer-design" && target.occurrenceId === "fragment" && canOpenPrimerDesign
  );
}

export interface FragmentsStepProps {
  readonly navigationAction?: ReadinessAction | undefined;
  readonly rows: readonly FragmentRow[];
  readonly planned: readonly PlannedRow[];
  readonly documents: readonly MoleculeDocument[];
  readonly pastedDocument: MoleculeDocument | null;
  readonly offerOrder: readonly MoleculeDocument[];
  readonly vectorDocumentId: string;
  readonly activeRowKey: string | null;
  readonly isGoldenGate: boolean;
  readonly enzyme: string;
  readonly entry: AssemblyEntry;
  readonly isTerminalHomology: boolean;
  /** The orchestrator's readiness; absent until the dialog is wired. */
  readonly readiness?: AssemblyReadiness | undefined;
  readonly productSummary?: ProductReadinessSummary | null | undefined;
  /**
   * Opens the Product step's primer-design action. Supplied by the dialog; the
   * missing-primer remedy renders only when it can actually reach that action.
   */
  readonly onOpenPrimerDesign?: (() => void) | undefined;
  /**
   * The declared product topology. Absent until the dialog is wired; when
   * supplied, a linear product marks its last row's reverse primer terminal.
   */
  readonly productTopology?: "circular" | "linear";
  /**
   * The closing-junction intent control, rendered only for the vector-free
   * entry where this step is the first design step. Optional so an unwired
   * coordinator keeps the shipped fragment step unchanged.
   */
  readonly onProductTopologyChange?: ((topology: "circular" | "linear") => void) | undefined;
  /**
   * The dialog's explicit stale sentence per row key. The parent owns detecting
   * that a template or region moved since the design; this step only shows it.
   */
  readonly primerStaleReason?: ((rowKey: string) => string | null) | undefined;
  /**
   * The last pair the science accepted per row key, for the read-only
   * last-valid view beside a refused or cleared edit. Display-only.
   */
  readonly primerLastValid?: ((rowKey: string) => LastValidPair | null) | undefined;
  readonly canAddDocument: boolean;
  readonly workspaceNotice: NamedError | null;
  readonly nestedOpenerRef: { current: HTMLButtonElement | null };
  readonly selectionFor: (documentId: string) => Span | null;
  readonly fragmentReportFor: (rowKey: string) => GoldenGateFragmentReport | null;
  readonly pasteText: string;
  readonly setPasteText: (text: string) => void;
  readonly pasteError: NamedError | null;
  readonly addPastedFragment: () => void;
  readonly recent: readonly RecentEntry[];
  readonly sourceBusy: boolean;
  readonly sourceListOpen: "vector" | "fragment" | null;
  readonly setSourceListOpen: (
    update: (current: "vector" | "fragment" | null) => "vector" | "fragment" | null,
  ) => void;
  readonly pickSource: (
    scope: "vector" | "fragment",
    opener: () => Promise<string | null>,
    mode: "browse" | "list" | "drop",
  ) => Promise<void>;
  readonly onSelectFile: () => Promise<string | null>;
  readonly onOpenRecent: (recentId: string) => Promise<string | null>;
  /** Open one OS-dropped file and resolve its document id, or null on refusal. */
  readonly onDropSource: (file: File) => Promise<string | null>;
  readonly changeRowSelection: (index: number, span: Span | null) => void;
  readonly noteWorkspaceRefusal: (code: string, message: string) => void;
  readonly addDocumentFragment: () => void;
  readonly removeRow: (index: number) => void;
  readonly moveRow: (index: number, delta: -1 | 1) => void;
  readonly updateRow: (index: number, patch: Partial<FragmentRow>) => void;
  readonly setCountDialogOpen: (open: boolean) => void;
  readonly setOrderDialogOpen: (open: boolean) => void;
  readonly editPrimer: (
    index: number,
    side: "forward" | "reverse",
    patch: { readonly name?: string; readonly sequence?: string },
  ) => void;
  readonly setActiveRowKey: (rowKey: string) => void;
}

/** The Fragment tab's configuration column: the insert slot, then the extras. */
function FragmentsConfigQuadrant({
  props,
  resolvedIndex,
  sourceAnchorRef,
  primerReveal,
}: {
  readonly props: FragmentsStepProps;
  readonly resolvedIndex: number;
  readonly sourceAnchorRef: { current: HTMLElement | null };
  readonly primerReveal: JSX.Element | null;
}): JSX.Element {
  // CU11: the closing-junction intent is a design-step option, not a fact that
  // must sit above the ordered rows. In the multi entry it follows the selected
  // row's editor so the compact one-column layout keeps that editor visible
  // before the secondary source controls; the single slot keeps its shipped
  // order.
  const topologyChoice =
    props.productTopology !== undefined && props.onProductTopologyChange !== undefined ? (
      <ProductTopologyChoice
        compact
        productTopology={props.productTopology}
        onProductTopologyChange={props.onProductTopologyChange}
        testIdPrefix="assembly-intent"
        remedyFocus="action:product-topology"
      />
    ) : null;
  return (
    <WizardQuadrant quadrant="config" modifier="config" testId="assembly-quad-fragments-config">
      {primerReveal}
      <FragmentsIntro
        isGoldenGate={props.isGoldenGate}
        enzyme={props.enzyme}
        isEmpty={props.entry === "multi" && props.rows.length === 0}
      />
      {props.entry === "single" ? (
        <>
          {props.rows.length <= 1 ? (
            <FragmentsInsertSlot
              {...props}
              onSourceAnchor={(node) => {
                sourceAnchorRef.current = node;
              }}
            />
          ) : (
            <FragmentsRowsSection {...props} resolvedIndex={resolvedIndex} />
          )}
          {topologyChoice}
        </>
      ) : (
        <>
          <FragmentsRowsSection {...props} resolvedIndex={resolvedIndex} />
          {topologyChoice}
          <FragmentsSourceSection props={props} single={false} />
        </>
      )}
    </WizardQuadrant>
  );
}

/** Change one row's map selection; a missing row has no workspace to change. */
export function changeRowSelection(
  props: FragmentsStepProps,
  index: number,
  span: Span | null,
): void {
  if (index >= 0) props.changeRowSelection(index, span);
}

/**
 * The designed pair's identity for the transient binding view.
 *
 * Reason: a re-created but unchanged design object must not close the view, so
 * the key is the published pair content plus the row and the planned template,
 * not object identity. A row change, a renamed/edited primer, a moved binding
 * span or a different planned template changes it.
 */
function bindingSnapshotKey(
  row: FragmentRow | null,
  pair: AssemblyPrimerPairView | null,
  part: PlannedPart | null,
): string {
  if (row === null || pair === null) return "none";
  const side = (value: AssemblyPrimerView): string =>
    `${value.name}|${value.sequence}|${String(value.bindingStart)}|${String(value.bindingEnd)}`;
  const template = `${part?.rowKey ?? ""}|${String(part?.residues.length ?? 0)}`;
  return `${row.rowKey}|${template}|${side(pair.forward)}|${side(pair.reverse)}`;
}

/**
 * The Fragment step's transient binding-workspace state.
 *
 * Reason: the view belongs to this step, not the controller; the hook owns the
 * selected side, the opener/heading focus pair and the reset on a row or
 * snapshot change, so the panel itself stays a layout switch.
 */
function useFragmentBinding(
  row: FragmentRow | null,
  pair: AssemblyPrimerPairView | null,
  part: PlannedPart | null,
  templateFeatures: readonly Feature[],
): {
  readonly inspectedSide: "forward" | "reverse" | null;
  readonly open: (side: "forward" | "reverse", opener: HTMLElement | null) => void;
  readonly binding: FragmentBindingView | null;
} {
  const [side, setSide] = useState<"forward" | "reverse" | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef(false);
  const snapshotKey = bindingSnapshotKey(row, pair, part);

  // Reason: the binding view cannot outlive the design it describes; a row or
  // published-snapshot change closes it instead of leaving another pair's view
  // on screen, and focus returns to the row action that opened it. The Map
  // default returns with the closed state.
  useEffect(() => {
    setSide(null);
    restoreFocus.current = opener.current !== null;
  }, [snapshotKey]);

  useEffect(() => {
    if (side !== null) {
      heading.current?.focus();
      return;
    }
    if (restoreFocus.current === true) {
      restoreFocus.current = false;
      opener.current?.focus();
    }
  }, [side]);

  const open = (next: "forward" | "reverse", element: HTMLElement | null): void => {
    if (side === next) {
      restoreFocus.current = true;
      setSide(null);
      return;
    }
    opener.current = element;
    restoreFocus.current = false;
    setSide(next);
  };

  const close = (): void => {
    restoreFocus.current = true;
    setSide(null);
  };

  // Reason: a view-tab choice closes the detail without stealing focus back to
  // the row opener; focus stays on the shared tab the user chose.
  const exit = (): void => {
    setSide(null);
  };

  const primer = side === null || pair === null ? null : pair[side];
  const binding: FragmentBindingView | null =
    primer === null || side === null
      ? null
      : {
          primer,
          side,
          part,
          templateFeatures,
          headingRef: heading,
          onBack: close,
          onExit: exit,
        };
  return { inspectedSide: side, open, binding };
}

/** The active row's own primer snapshot, or two nulls with no active row. */
function activePrimerSnapshot(
  props: FragmentsStepProps,
  row: FragmentRow | null,
): { readonly staleReason: string | null; readonly lastValid: LastValidPair | null } {
  if (row === null) return { staleReason: null, lastValid: null };
  return {
    staleReason: props.primerStaleReason?.(row.rowKey) ?? null,
    lastValid: props.primerLastValid?.(row.rowKey) ?? null,
  };
}

// eslint-disable-next-line complexity -- one Fragment step panel composes the workspace, active-row editor, compact primer reveal and readiness quadrants
export function FragmentsStepPanel(props: FragmentsStepProps): JSX.Element {
  const context = fragmentsStepContext(props);
  const snapshot = activePrimerSnapshot(props, context.row);
  const sourceAnchor = useRef<HTMLElement | null>(null);
  const templateFeatures = bindingTemplateFeatures(context.part, context.sourceDocument);
  const binding = useFragmentBinding(
    context.row,
    context.design?.pair ?? null,
    context.part,
    templateFeatures,
  );
  const fragmentRange =
    context.row === null
      ? null
      : (context.row.selection ?? props.selectionFor(context.row.documentId));
  const hasPrimerWorkbench =
    (props.isTerminalHomology && context.row !== null && context.row.sourceMode === "template") ||
    (context.design?.pair ?? null) !== null ||
    snapshot.lastValid !== null;
  const workbenchReveal = usePrimerWorkbenchReveal(hasPrimerWorkbench);
  return (
    <>
      <WizardQuadrants testId="assembly-quad-fragments" layout="fragments">
        <FragmentsWorkspaceQuadrant
          row={context.row}
          document={context.workspaceDocument}
          onSelectionChange={(span) => {
            changeRowSelection(props, context.resolvedIndex, span);
          }}
          onSelectionRefused={props.noteWorkspaceRefusal}
          binding={binding.binding}
        />
        <FragmentsConfigQuadrant
          props={props}
          resolvedIndex={context.resolvedIndex}
          sourceAnchorRef={sourceAnchor}
          primerReveal={
            hasPrimerWorkbench ? (
              <PrimerWorkbenchRevealButton onReveal={workbenchReveal.reveal} />
            ) : null
          }
        />
        <FragmentPrimerQuadrant
          row={context.row}
          part={context.part}
          error={planAt(props.planned, context.resolvedIndex)?.error ?? null}
          design={context.design}
          document={context.sourceDocument}
          sectionId={context.sectionId}
          fragmentRange={fragmentRange}
          isTerminalHomology={props.isTerminalHomology}
          isGoldenGate={props.isGoldenGate}
          enzyme={props.enzyme}
          report={context.row === null ? null : props.fragmentReportFor(context.row.rowKey)}
          productTopology={props.productTopology}
          index={context.resolvedIndex}
          rowCount={props.rows.length}
          inspectedSide={binding.inspectedSide}
          onInspect={binding.open}
          staleReason={snapshot.staleReason}
          lastValid={snapshot.lastValid}
          revealBack={
            workbenchReveal.revealed ? (
              <PrimerWorkbenchRevealBack onBack={workbenchReveal.back} />
            ) : null
          }
          onEdit={(side, patch) => {
            props.editPrimer(context.resolvedIndex, side, patch);
          }}
        />
        <FragmentsValidationQuadrant
          navigationAction={props.navigationAction}
          workspaceNotice={props.workspaceNotice}
          row={context.row}
          sectionId={context.sectionId}
          readiness={props.readiness}
          productSummary={props.productSummary}
          onRemedyTarget={(target) => {
            focusFragmentsRemedy(sourceAnchor, target, props.setActiveRowKey);
          }}
          {...(props.onOpenPrimerDesign === undefined
            ? {}
            : { onOpenPrimerDesign: props.onOpenPrimerDesign })}
        />
      </WizardQuadrants>
    </>
  );
}

/**
 * Move focus to the control a Fragment-step remedy names.
 *
 * The source target is the slot's own anchored section, so the empty-Fragment
 * advice lands on the source control instead of another step. A range target is
 * the active row's typed range, which only exists in the configuration column.
 */
function focusFragmentsRemedy(
  sourceAnchor: { current: HTMLElement | null },
  target: RemedyTarget,
  setActiveRowKey?: (rowKey: string) => void,
): void {
  if ("rowKey" in target && target.rowKey !== undefined) {
    setActiveRowKey?.(target.rowKey);
  }
  const selector = remedyFocusSelectorFor(target);
  if (selector !== null) {
    const attempt = (remaining: number): void => {
      window.requestAnimationFrame(() => {
        const control = document.querySelector<HTMLElement>(
          `[data-remedy-focus="${selector}"]:not(:disabled)`,
        );
        if (control !== null) {
          control.focus();
          return;
        }
        if (remaining > 0) {
          attempt(remaining - 1);
          return;
        }
        if (target.kind === "source-picker") {
          fallbackFragmentsAnchor(sourceAnchor);
        }
      });
    };
    attempt(2);
    return;
  }
  if (target.kind === "source-picker") {
    fallbackFragmentsAnchor(sourceAnchor);
    return;
  }
  if (target.kind === "range-editor") {
    document.querySelector<HTMLInputElement>('[data-testid^="assembly-row-range-from-"]')?.focus();
  }
}

function fallbackFragmentsAnchor(sourceAnchor: { current: HTMLElement | null }): void {
  // The single slot registers its anchor directly; a multi entry renders the
  // selected row's inspector as the anchor instead.
  const anchor =
    sourceAnchor.current ??
    document.querySelector<HTMLElement>('[data-remedy-anchor="source-picker"]');
  anchor?.focus();
}

/* ------------------------------------------------------------------------- *
 * Vector step
 * ------------------------------------------------------------------------- */
