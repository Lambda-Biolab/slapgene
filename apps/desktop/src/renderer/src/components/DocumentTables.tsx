import { useEffect, useMemo, useState, type JSX } from "react";
import type { HistoryEvent, HistoryGraph, MoleculeDocument, Span } from "@slapgene/core";
import type { MenuItemModel } from "@slapgene/ui";
import { ColorSwatch } from "./ColorSwatch";
import { DataTable, type DataTableColumn } from "./DataTable";
import { HistoryTextView } from "./HistoryTextView";
import { buildHistoryTextRows, formatHistoryText } from "../history-text-model";
import type { HistoryVisibility } from "../history-display-state";
import type { EntityRef } from "../tables";
import type { HistoryAncestorOpenRequest, HistoryPrimerOpenRequest } from "../history-graph-model";
import type { HistoryPrimerInspectionResult } from "../history-inspection";
import { HistoryEventActions, HistoryPrimerInspectionPanel } from "./HistoryGraphView";
import {
  buildFeatureRows,
  buildHistoryRows,
  buildPrimerRows,
  featureSpans,
  sortByNumbers,
  sortByStrings,
  type FeatureRow,
  type HistoryRow,
  type PrimerRow,
} from "../tables";

export interface EntitySelectHandler {
  readonly onSelect: (ref: EntityRef | null, spans: readonly Span[]) => void;
  readonly onShow: (ref: EntityRef, spans: readonly Span[], view: "map" | "sequence") => void;
  readonly onEdit: (ref: EntityRef) => void;
}

export interface FeatureTableViewProps extends EntitySelectHandler {
  readonly document: MoleculeDocument;
  readonly selected: EntityRef | null;
  readonly onRemoveFeature: (featureId: string) => void;
  /** Open the Add Feature dialog; its location comes from the view selection. */
  readonly onAddFeature: () => void;
  /** Open the Edit Feature dialog for this row. */
  readonly onEditFeature: (featureId: string) => void;
  /** Open the colour-only Feature Color dialog for this row. */
  readonly onColorFeature: (featureId: string) => void;
}

export interface PrimerTableViewProps extends EntitySelectHandler {
  readonly document: MoleculeDocument;
  readonly selected: EntityRef | null;
  readonly onRemovePrimer: (primerId: string) => void;
  /** Open the Edit Primer dialog for this row. */
  readonly onEditPrimer: (primerId: string) => void;
}

interface HistoryTableViewProps {
  /** Full recorded graph; text and summary project it with `hiddenEventIds`. */
  readonly history: HistoryGraph;
  /** Visually filtered graph for the table rows; defaults to `history`. */
  readonly visibleHistory?: HistoryGraph;
  /** Reversible display hiding scoped to this pane's History state. */
  readonly hiddenEventIds?: readonly string[];
  readonly selected: EntityRef | null;
  readonly onSelect: (ref: EntityRef | null, spans: readonly Span[]) => void;
  readonly onEdit: (ref: EntityRef) => void;
  /** Host callbacks for the standalone History text toolbar. */
  readonly textMode?: boolean;
  readonly onTextModeChange?: (textMode: boolean) => void;
  readonly onCopyHistory?: (() => void) | undefined;
  readonly onExportHistory?: (() => void) | undefined;
  readonly onPrintHistory?: (() => void) | undefined;
  readonly onOpenAncestor?: ((request: HistoryAncestorOpenRequest) => void) | undefined;
  readonly onOpenPrimer?: ((request: HistoryPrimerOpenRequest) => void) | undefined;
  readonly primerInspection?: HistoryPrimerInspectionResult | null | undefined;
  readonly onClosePrimerInspection?: (() => void) | undefined;
}

interface HistoryTableOutputSelection {
  readonly history: HistoryGraph;
  readonly eventId: string;
  readonly stateId: string;
}

/**
 * Filter a canonical graph by E's visible event/edge projection without
 * mutating any canonical event. Hidden events leave every parent/child list
 * and therefore every drawn edge, so no dangling connector survives. Shared
 * ancestors the projection kept stay attached to their visible branches.
 */
export function projectVisibleHistory(
  history: HistoryGraph,
  visibility: HistoryVisibility,
): HistoryGraph {
  const visible = new Set(visibility.visibleEventIds);
  const edges = new Set(
    visibility.visibleEdges.map((edge) => `${edge.parentId}\u0000${edge.childId}`),
  );
  return {
    ...history,
    events: history.events
      .filter((event) => visible.has(event.id))
      .map((event) => ({
        ...event,
        parents: event.parents.filter(
          (parentId) => visible.has(parentId) && edges.has(`${parentId}\u0000${event.id}`),
        ),
        children: event.children.filter(
          (childId) => visible.has(childId) && edges.has(`${event.id}\u0000${childId}`),
        ),
      })),
  };
}

function unavailable(id: string, label: string, reason: string): MenuItemModel {
  return { id, label, shortcut: null, unavailable: true, reason };
}

function available(id: string, label: string): MenuItemModel {
  return { id, label, shortcut: null, unavailable: false, reason: null };
}

function featureRowItems(): readonly MenuItemModel[] {
  return [
    available("select-map", "Select in map"),
    available("select-sequence", "Select in sequence"),
    available("add-feature", "Add Feature…"),
    available("edit-feature", "Edit Feature…"),
    available("feature-color", "Feature Color…"),
    available("edit", "Edit in inspector"),
    available("remove", "Remove feature"),
    unavailable(
      "copy-location",
      "Copy location (clipboard pending)",
      "Row copy is not wired; the write-only clipboard command is available to dialogs.",
    ),
    unavailable(
      "design-primers",
      "Design primers (R5b)",
      "Primer design is owned by R5b; the feature row action is intentionally unavailable.",
    ),
  ];
}

function primerRowItems(hasBinding: boolean): readonly MenuItemModel[] {
  return [
    hasBinding
      ? available("select-map", "Select binding site in map")
      : unavailable(
          "select-map",
          "Select binding site in map",
          "This primer has no recorded binding site.",
        ),
    hasBinding
      ? available("select-sequence", "Select binding site in sequence")
      : unavailable(
          "select-sequence",
          "Select binding site in sequence",
          "This primer has no recorded binding site.",
        ),
    available("edit-primer", "Edit Primer…"),
    available("edit", "Edit in inspector"),
    available("remove", "Remove primer"),
    unavailable(
      "copy-sequence",
      "Copy sequence (clipboard pending)",
      "Row copy is not wired; the write-only clipboard command is available to dialogs.",
    ),
    unavailable(
      "design-pcr",
      "Design PCR (R5a)",
      "PCR workflows are owned by R5a; this entry is intentionally unavailable.",
    ),
  ];
}

function historyRowItems(): readonly MenuItemModel[] {
  return [
    available("edit", "Inspect event in inspector"),
    unavailable(
      "copy-label",
      "Copy event label (clipboard pending)",
      "Row copy is not wired; the write-only clipboard command is available to dialogs.",
    ),
  ];
}

export function FeatureTableView({
  document,
  selected,
  onSelect,
  onShow,
  onEdit,
  onRemoveFeature,
  onAddFeature,
  onEditFeature,
  onColorFeature,
}: FeatureTableViewProps): JSX.Element {
  const features = useMemo(() => buildFeatureRows(document.features), [document.features]);
  const rows = useMemo(() => features.map((row) => ({ id: row.id, row })), [features]);
  const [rowSelection, setRowSelection] = useState<readonly string[]>([]);
  useEffect(() => {
    setRowSelection((current) => current.filter((id) => rows.some((row) => row.id === id)));
  }, [rows]);
  const columns: readonly DataTableColumn<FeatureRow>[] = [
    {
      key: "name",
      label: "Name",
      sortable: true,
      compare: (left, right) => sortByStrings(left.name, right.name, "ascending"),
      cell: (row) => <span data-testid="feature-name">{row.name}</span>,
    },
    {
      key: "type",
      label: "Type",
      sortable: true,
      compare: (left, right) => sortByStrings(left.type, right.type, "ascending"),
      cell: (row) => row.type,
    },
    {
      key: "strand",
      label: "Strand",
      sortable: true,
      compare: (left, right) => sortByStrings(left.strand, right.strand, "ascending"),
      cell: (row) => row.strand,
    },
    {
      key: "location",
      label: "Location (0-based, half-open)",
      sortable: true,
      compare: (left, right) => sortByNumbers(left.start, right.start, "ascending"),
      cell: (row) => (
        <>
          <span data-testid="feature-location">{row.locationLabel}</span>{" "}
          <span className="data-table__cell-hint">{row.locationKind}</span>
        </>
      ),
    },
    {
      key: "color",
      label: "Colour",
      sortable: true,
      compare: (left, right) => sortByStrings(left.color ?? "", right.color ?? "", "ascending"),
      cell: (row) => (
        <span className="data-table__colour">
          <ColorSwatch color={row.color} />
          <span data-testid="feature-color">{row.color ?? "none"}</span>
        </span>
      ),
    },
    {
      key: "qualifiers",
      label: "Qualifiers",
      sortable: true,
      compare: (left, right) =>
        sortByNumbers(left.qualifierCount, right.qualifierCount, "ascending"),
      cell: (row) => row.qualifierCount,
    },
  ];

  const parentSelectedIds: readonly string[] = selected?.kind === "feature" ? [selected.id] : [];
  const selectedIds = rowSelection.length > 0 ? rowSelection : parentSelectedIds;
  const activeId = selected?.kind === "feature" ? selected.id : null;

  return (
    <div className="view-panel__surface view-panel__surface--table">
      <div className="view-panel__table-heading">
        <p className="view-panel__summary" data-testid="features-summary">
          {String(features.length)} {features.length === 1 ? "feature" : "features"} from the core
          document. Locations are shown as core 0-based half-open segments; joins and circular wraps
          keep their recorded order.
        </p>
      </div>
      <DataTable<FeatureRow>
        label="Features"
        testId="features-table"
        columns={columns}
        rows={rows}
        rowLabel={(row) => row.name}
        filterText={(row) => `${row.name} ${row.type} ${row.strand} ${row.locationLabel}`}
        emptyTitle="No features in this document"
        emptyHint="The open document contains no feature annotations. Use Features ▸ Add Feature… with a range selected; this table never invents rows."
        selectedIds={selectedIds}
        activeId={activeId}
        onSelect={(ids, activeId) => {
          setRowSelection(ids);
          const active =
            activeId !== null && ids.includes(activeId) ? activeId : (ids[ids.length - 1] ?? null);
          const feature = features.find((row) => row.id === active);
          if (feature === undefined) {
            onSelect(null, []);
            return;
          }
          const spans = ids.flatMap((id) => {
            const candidate = features.find((row) => row.id === id);
            return candidate === undefined ? [] : featureSpans(candidate.feature.location);
          });
          onSelect({ kind: "feature", id: feature.id }, spans);
        }}
        contextMenuLabel="Feature row actions"
        contextMenu={() => featureRowItems()}
        onContextAction={(entry, itemId) => {
          const ref: EntityRef = { kind: "feature", id: entry.row.id };
          const spans = featureSpans(entry.row.feature.location);
          if (itemId === "select-map" || itemId === "select-sequence") {
            onShow(ref, spans, itemId === "select-map" ? "map" : "sequence");
          } else if (itemId === "add-feature") {
            // Add uses the core selection as the location, so make this row's
            // own span the selection before opening the dialog.
            onSelect(ref, spans);
            onAddFeature();
          } else if (itemId === "edit-feature") {
            onEditFeature(entry.row.id);
          } else if (itemId === "feature-color") {
            onColorFeature(entry.row.id);
          } else if (itemId === "edit") {
            onEdit(ref);
          } else if (itemId === "remove") {
            onRemoveFeature(entry.row.id);
          }
        }}
      />
    </div>
  );
}

export function PrimerTableView({
  document,
  selected,
  onSelect,
  onShow,
  onEdit,
  onRemovePrimer,
  onEditPrimer,
}: PrimerTableViewProps): JSX.Element {
  const primers = useMemo(() => buildPrimerRows(document.primers, document), [document]);
  const rows = useMemo(() => primers.map((row) => ({ id: row.id, row })), [primers]);
  const [rowSelection, setRowSelection] = useState<readonly string[]>([]);
  useEffect(() => {
    setRowSelection((current) => current.filter((id) => rows.some((row) => row.id === id)));
  }, [rows]);
  const columns: readonly DataTableColumn<PrimerRow>[] = [
    {
      key: "name",
      label: "Name",
      sortable: true,
      compare: (left, right) => sortByStrings(left.name, right.name, "ascending"),
      cell: (row) => <span data-testid="primer-name">{row.name}</span>,
    },
    {
      key: "sequence",
      label: "Sequence",
      sortable: true,
      compare: (left, right) => sortByStrings(left.sequence, right.sequence, "ascending"),
      cell: (row) => <span className="data-table__mono">{row.sequence}</span>,
    },
    {
      key: "binding",
      label: "Binding (0-based, half-open)",
      sortable: true,
      compare: (left, right) =>
        sortByNumbers(
          left.binding?.span.start ?? Number.POSITIVE_INFINITY,
          right.binding?.span.start ?? Number.POSITIVE_INFINITY,
          "ascending",
        ),
      cell: (row) => (
        <span
          data-testid="primer-binding"
          data-binding-state={row.bindingState}
          title={row.bindingTitle}
        >
          {row.bindingLabel}
          {row.bindingHint !== "" && (
            <span className="data-table__cell-hint" data-testid="primer-binding-source">
              {row.bindingHint}
            </span>
          )}
        </span>
      ),
    },
    {
      key: "strand",
      label: "Binding strand",
      sortable: true,
      compare: (left, right) => sortByStrings(left.strandLabel, right.strandLabel, "ascending"),
      cell: (row) => <span data-testid="primer-strand">{row.strandLabel}</span>,
    },
    {
      key: "added",
      label: "Added",
      sortable: true,
      compare: (left, right) =>
        sortByStrings(left.dateAdded ?? "", right.dateAdded ?? "", "ascending"),
      cell: (row) => <span data-testid="primer-date">{row.dateAdded ?? "not recorded"}</span>,
    },
    {
      key: "notes",
      label: "Notes",
      sortable: true,
      compare: (left, right) => sortByStrings(left.notes, right.notes, "ascending"),
      cell: (row) => row.notes || "—",
    },
  ];

  const parentSelectedIds: readonly string[] = selected?.kind === "primer" ? [selected.id] : [];
  const selectedIds = rowSelection.length > 0 ? rowSelection : parentSelectedIds;
  const activeId = selected?.kind === "primer" ? selected.id : null;

  return (
    <div className="view-panel__surface view-panel__surface--table">
      <div className="view-panel__table-heading">
        <p className="view-panel__summary" data-testid="primers-summary">
          {String(primers.length)} {primers.length === 1 ? "primer" : "primers"} from the core
          document. Each Binding cell shows the span the map and sequence views draw: the stored
          site when it still matches the residues, a healed one marked with the span the file
          carries, and the refusal code when a binding cannot be verified. A primer with no stored
          binding is reported as such rather than matched by sequence.
        </p>
      </div>
      <DataTable<PrimerRow>
        label="Primers"
        testId="primers-table"
        columns={columns}
        rows={rows}
        rowLabel={(row) => row.name}
        filterText={(row) => `${row.name} ${row.sequence} ${row.bindingLabel} ${row.notes}`}
        emptyTitle="No primers in this document"
        emptyHint="No primer records exist in the open document. Primer design and import arrive with R5b; this table never synthesises primer rows."
        selectedIds={selectedIds}
        activeId={activeId}
        onSelect={(ids, activeId) => {
          setRowSelection(ids);
          const active =
            activeId !== null && ids.includes(activeId) ? activeId : (ids[ids.length - 1] ?? null);
          const primer = primers.find((row) => row.id === active);
          if (primer === undefined) {
            onSelect(null, []);
            return;
          }
          const spans = ids.flatMap((id) => {
            const candidate = primers.find((row) => row.id === id);
            return candidate?.binding === null || candidate === undefined
              ? []
              : [candidate.binding.span];
          });
          onSelect({ kind: "primer", id: primer.id }, spans);
        }}
        contextMenuLabel="Primer row actions"
        contextMenu={(entry) => primerRowItems(entry.row.binding !== null)}
        onContextAction={(entry, itemId) => {
          const ref: EntityRef = { kind: "primer", id: entry.row.id };
          const spans = entry.row.binding === null ? [] : [entry.row.binding.span];
          if (itemId === "select-map" || itemId === "select-sequence") {
            if (spans.length > 0) {
              onShow(ref, spans, itemId === "select-map" ? "map" : "sequence");
            }
          } else if (itemId === "edit-primer") {
            onEditPrimer(entry.row.id);
          } else if (itemId === "edit") {
            onEdit(ref);
          } else if (itemId === "remove") {
            onRemovePrimer(entry.row.id);
          }
        }}
      />
    </div>
  );
}

/** Session-scoped History presentation. Graphical stays the default. */
const HISTORY_TEXT_MODE_PREFERENCE = "slapgene.history.text-mode";

export function readHistoryTextMode(): boolean {
  try {
    return window.sessionStorage.getItem(HISTORY_TEXT_MODE_PREFERENCE) === "true";
  } catch {
    return false;
  }
}

export function rememberHistoryTextMode(textMode: boolean): void {
  try {
    window.sessionStorage.setItem(HISTORY_TEXT_MODE_PREFERENCE, String(textMode));
  } catch {
    // Session storage is optional; the toggle still works for this mount.
  }
}

function historyTextToolbar(props: {
  readonly onCopyHistory?: (() => void) | undefined;
  readonly onExportHistory?: (() => void) | undefined;
  readonly onPrintHistory?: (() => void) | undefined;
}): JSX.Element | null {
  const { onCopyHistory, onExportHistory, onPrintHistory } = props;
  if (
    onCopyHistory === undefined &&
    onExportHistory === undefined &&
    onPrintHistory === undefined
  ) {
    return null;
  }
  return (
    <div
      className="history-text-view__toolbar"
      data-testid="history-text-toolbar"
      style={{ display: "flex", gap: "var(--og-space-2)", marginBottom: "var(--og-space-2)" }}
    >
      {onCopyHistory === undefined ? null : (
        <button type="button" data-testid="history-text-copy" onClick={onCopyHistory}>
          Copy History
        </button>
      )}
      {onExportHistory === undefined ? null : (
        <button type="button" data-testid="history-text-export" onClick={onExportHistory}>
          Export History Text
        </button>
      )}
      {onPrintHistory === undefined ? null : (
        <button type="button" data-testid="history-text-print" onClick={onPrintHistory}>
          Print History
        </button>
      )}
    </div>
  );
}

function historyTableToolbar(props: {
  readonly onCopyHistory?: (() => void) | undefined;
  readonly onExportHistory?: (() => void) | undefined;
}): JSX.Element | null {
  const { onCopyHistory, onExportHistory } = props;
  if (onCopyHistory === undefined && onExportHistory === undefined) return null;
  return (
    <div
      className="history-text-view__toolbar"
      role="group"
      aria-label="History table actions"
      data-testid="history-table-toolbar"
      style={{ display: "flex", gap: "var(--og-space-2)", marginBottom: "var(--og-space-2)" }}
    >
      {onCopyHistory === undefined ? null : (
        <button type="button" data-testid="history-table-copy" onClick={onCopyHistory}>
          Copy History
        </button>
      )}
      {onExportHistory === undefined ? null : (
        <button type="button" data-testid="history-table-export" onClick={onExportHistory}>
          Export History
        </button>
      )}
    </div>
  );
}

function historyTextProjection(
  history: HistoryGraph,
  hiddenEventIds: readonly string[] | undefined,
): {
  readonly rows: ReturnType<typeof buildHistoryTextRows>;
  readonly summary: { readonly lines: number; readonly characters: number };
  readonly hiddenProps: { readonly hiddenEventIds?: readonly string[] };
} {
  const options = hiddenEventIds === undefined ? undefined : { hiddenEventIds };
  const rows = buildHistoryTextRows(history, options);
  const text = formatHistoryText(rows);
  return {
    rows,
    // Projection diagnostics stay canonical without changing E's exact text node.
    summary: { lines: text.split("\n").length, characters: text.length },
    hiddenProps: hiddenEventIds === undefined ? {} : { hiddenEventIds },
  };
}

type HistoryTextProjection = ReturnType<typeof historyTextProjection>;

function tableSelectedOutputStateId(
  history: HistoryGraph,
  event: HistoryEvent,
  isCurrentEvent: boolean,
  rememberedStateId: string | null,
): string | null {
  if (isCurrentEvent) {
    return event.outputStateIds.includes(history.currentStateId) ? history.currentStateId : null;
  }
  if (event.outputStateIds.length === 1) return event.outputStateIds[0] ?? null;
  return rememberedStateId !== null && event.outputStateIds.includes(rememberedStateId)
    ? rememberedStateId
    : null;
}

function activeTableOutputSelection(
  selection: HistoryTableOutputSelection | null,
  history: HistoryGraph,
  eventId: string | null,
): string | null {
  if (selection === null || selection.history !== history || selection.eventId !== eventId) {
    return null;
  }
  return selection.stateId;
}

export function HistoryTableView({
  history,
  visibleHistory,
  hiddenEventIds,
  selected,
  onSelect,
  onEdit,
  textMode: controlledTextMode,
  onTextModeChange,
  onCopyHistory,
  onExportHistory,
  onPrintHistory,
  onOpenAncestor,
  onOpenPrimer,
  primerInspection,
  onClosePrimerInspection,
}: HistoryTableViewProps): JSX.Element {
  const tableHistory = visibleHistory ?? history;
  const events = useMemo(() => buildHistoryRows(tableHistory), [tableHistory]);
  const textProjection = useMemo(
    () => historyTextProjection(history, hiddenEventIds),
    [history, hiddenEventIds],
  );
  const textRows = textProjection.rows;
  const textSummary = textProjection.summary;
  const [localTextMode, setLocalTextMode] = useState<boolean>(readHistoryTextMode);
  const textMode = controlledTextMode ?? localTextMode;
  const setTextMode = (next: boolean): void =>
    updateHistoryTextMode(next, onTextModeChange, setLocalTextMode);
  const rows = useMemo(() => events.map((row) => ({ id: row.id, row })), [events]);
  const columns = useMemo(historyTableColumns, []);
  const selection = useHistoryTableSelection(history, tableHistory, rows, selected, onSelect);

  return (
    <HistoryTableContent
      events={events}
      textMode={textMode}
      setTextMode={setTextMode}
      textSummary={textSummary}
      textRows={textRows}
      history={history}
      textProjection={textProjection}
      onCopyHistory={onCopyHistory}
      onExportHistory={onExportHistory}
      onPrintHistory={onPrintHistory}
      selectedEvent={selection.selectedEvent}
      isCurrentEvent={selection.isCurrentEvent}
      selectedOutputStateId={selection.selectedOutputStateId}
      onSelectOutputState={selection.onSelectOutputState}
      onOpenAncestor={onOpenAncestor}
      onOpenPrimer={onOpenPrimer}
      primerInspection={primerInspection}
      onClosePrimerInspection={onClosePrimerInspection}
      columns={columns}
      rows={rows}
      selectedIds={selection.selectedIds}
      activeId={selection.activeId}
      onSelectRow={selection.onSelectRow}
      onEdit={onEdit}
    />
  );
}

function historyTableColumns(): readonly DataTableColumn<HistoryRow>[] {
  return [
    {
      key: "revision",
      label: "Revision",
      sortable: true,
      compare: (left, right) => sortByNumbers(left.revision, right.revision, "ascending"),
      cell: (row) => <span data-testid="history-revision">revision {String(row.revision)}</span>,
    },
    {
      key: "label",
      label: "Event",
      sortable: true,
      compare: (left, right) => sortByStrings(left.label, right.label, "ascending"),
      cell: (row) => <span data-testid="history-label">{row.label}</span>,
    },
    {
      key: "author",
      label: "Author",
      sortable: true,
      compare: (left, right) => sortByStrings(left.author ?? "", right.author ?? "", "ascending"),
      cell: (row) => <span data-testid="history-author">{row.author ?? ""}</span>,
    },
    {
      key: "timestamp",
      label: "Timestamp",
      sortable: true,
      compare: (left, right) =>
        sortByStrings(left.timestamp ?? "", right.timestamp ?? "", "ascending"),
      cell: (row) => <span data-testid="history-timestamp">{row.timestamp ?? ""}</span>,
    },
    {
      key: "states",
      label: "Inputs / outputs",
      sortable: true,
      compare: (left, right) => sortByNumbers(left.inputCount, right.inputCount, "ascending"),
      cell: (row) => (
        <span data-testid="history-states">
          {row.inputCount} / {row.outputCount}
        </span>
      ),
    },
  ];
}

function useHistoryTableSelection(
  history: HistoryGraph,
  tableHistory: HistoryGraph,
  rows: readonly { readonly id: string; readonly row: HistoryRow }[],
  selected: EntityRef | null,
  onSelect: HistoryTableViewProps["onSelect"],
) {
  const [rowSelection, setRowSelection] = useState<readonly string[]>([]);
  const [outputSelection, setOutputSelection] = useState<HistoryTableOutputSelection | null>(null);
  const parentSelectedIds = selected?.kind === "history" ? [selected.id] : [];
  const selectedIds = rowSelection.length > 0 ? rowSelection : parentSelectedIds;
  const activeId = selected?.kind === "history" ? selected.id : null;
  useEffect(() => {
    setRowSelection((current) => current.filter((id) => rows.some((row) => row.id === id)));
  }, [rows]);
  useEffect(() => {
    setOutputSelection(null);
  }, [history, activeId]);
  const selectedEvent =
    activeId === null ? undefined : tableHistory.events.find((event) => event.id === activeId);
  const isCurrentEvent = selectedEvent?.id === history.currentEventId;
  const rememberedOutputStateId = activeTableOutputSelection(outputSelection, history, activeId);
  const selectedOutputStateId =
    selectedEvent === undefined
      ? null
      : tableSelectedOutputStateId(history, selectedEvent, isCurrentEvent, rememberedOutputStateId);
  const onSelectOutputState = (stateId: string | null): void => {
    if (selectedEvent === undefined) return;
    setOutputSelection(stateId === null ? null : { history, eventId: selectedEvent.id, stateId });
  };
  const onSelectRow = (ids: readonly string[], selectedActiveId: string | null): void => {
    setRowSelection(ids);
    const id = resolveActiveRowId(ids, selectedActiveId);
    onSelect(id === null ? null : { kind: "history", id }, []);
  };
  return {
    selectedEvent,
    isCurrentEvent,
    selectedOutputStateId,
    selectedIds,
    activeId,
    onSelectOutputState,
    onSelectRow,
  };
}

interface HistoryTableContentProps {
  readonly events: readonly HistoryRow[];
  readonly textMode: boolean;
  readonly setTextMode: (next: boolean) => void;
  readonly textSummary: HistoryTextProjection["summary"];
  readonly textRows: HistoryTextProjection["rows"];
  readonly history: HistoryGraph;
  readonly textProjection: HistoryTextProjection;
  readonly onCopyHistory?: (() => void) | undefined;
  readonly onExportHistory?: (() => void) | undefined;
  readonly onPrintHistory?: (() => void) | undefined;
  readonly selectedEvent: HistoryEvent | undefined;
  readonly isCurrentEvent: boolean;
  readonly selectedOutputStateId: string | null;
  readonly onSelectOutputState: (stateId: string | null) => void;
  readonly onOpenAncestor?: ((request: HistoryAncestorOpenRequest) => void) | undefined;
  readonly onOpenPrimer?: ((request: HistoryPrimerOpenRequest) => void) | undefined;
  readonly primerInspection?: HistoryPrimerInspectionResult | null | undefined;
  readonly onClosePrimerInspection?: (() => void) | undefined;
  readonly columns: readonly DataTableColumn<HistoryRow>[];
  readonly rows: readonly { readonly id: string; readonly row: HistoryRow }[];
  readonly selectedIds: readonly string[];
  readonly activeId: string | null;
  readonly onSelectRow: (ids: readonly string[], activeId: string | null) => void;
  readonly onEdit: (ref: EntityRef) => void;
}

function HistoryTableContent(props: HistoryTableContentProps): JSX.Element {
  return (
    <div className="view-panel__surface view-panel__surface--table">
      <HistoryTableHeading
        count={props.events.length}
        textMode={props.textMode}
        onToggle={() => props.setTextMode(!props.textMode)}
      />
      {props.textMode ? <HistoryTextContent {...props} /> : <HistoryRowsContent {...props} />}
    </div>
  );
}

function HistoryTableHeading({
  count,
  textMode,
  onToggle,
}: {
  readonly count: number;
  readonly textMode: boolean;
  readonly onToggle: () => void;
}): JSX.Element {
  return (
    <div className="view-panel__table-heading">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--og-space-3)",
        }}
      >
        <button
          type="button"
          className="history-toggle"
          aria-label="History as text"
          aria-pressed={textMode}
          title="Show the History tree as text"
          data-testid="history-text-toggle"
          onClick={onToggle}
        >
          T
        </button>
      </div>
      <p className="view-panel__summary" data-testid="history-event-count">
        {String(count)} recorded {count === 1 ? "event" : "events"} in the core History graph.
        Select an event to inspect its immutable inputs, outputs and parameters; inspecting never
        changes the document.
      </p>
    </div>
  );
}

function HistoryTextContent(props: HistoryTableContentProps): JSX.Element {
  return (
    <>
      {historyTextToolbar({
        onCopyHistory: props.onCopyHistory,
        onExportHistory: props.onExportHistory,
        onPrintHistory: props.onPrintHistory,
      })}
      <div
        data-testid="history-text"
        aria-label="History text"
        data-history-lines={String(props.textSummary.lines)}
        data-history-characters={String(props.textSummary.characters)}
        style={{
          margin: 0,
          padding: "var(--og-space-3)",
          border: "1px solid var(--og-color-border-subtle)",
          borderRadius: "var(--og-radius-md)",
          background: "var(--og-color-surface-sunken)",
          overflow: "auto",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        }}
      >
        <HistoryTextView
          history={props.history}
          rows={props.textRows}
          {...props.textProjection.hiddenProps}
        />
      </div>
    </>
  );
}

function HistoryRowsContent(props: HistoryTableContentProps): JSX.Element {
  return (
    <>
      {historyTableToolbar({
        onCopyHistory: props.onCopyHistory,
        onExportHistory: props.onExportHistory,
      })}
      {props.selectedEvent === undefined ? null : (
        <HistoryEventActions
          event={props.selectedEvent}
          history={props.history}
          isCurrent={props.isCurrentEvent}
          selectedOutputStateId={props.selectedOutputStateId}
          onSelectOutputState={props.onSelectOutputState}
          onOpenAncestor={props.onOpenAncestor}
          onOpenPrimer={props.onOpenPrimer}
        />
      )}
      {props.primerInspection === undefined || props.primerInspection === null ? null : (
        <HistoryPrimerInspectionPanel
          result={props.primerInspection}
          onClose={props.onClosePrimerInspection}
        />
      )}
      <HistoryRowsDataTable {...props} />
    </>
  );
}

function HistoryRowsDataTable(props: HistoryTableContentProps): JSX.Element {
  return (
    <DataTable<HistoryRow>
      label="History"
      testId="history-table"
      rowTestId="history-event"
      columns={props.columns}
      rows={props.rows}
      rowLabel={(row) => `revision ${String(row.revision)} ${row.label}`}
      filterText={(row) => `${row.label} ${row.author ?? ""} ${row.timestamp ?? ""}`}
      emptyTitle="No History events"
      emptyHint="The core History graph is empty; this should not happen for an open document."
      selectedIds={props.selectedIds}
      activeId={props.activeId}
      onSelect={props.onSelectRow}
      contextMenuLabel="History row actions"
      contextMenu={() => historyRowItems()}
      onContextAction={(entry, itemId) => {
        if (itemId === "edit") props.onEdit({ kind: "history", id: entry.row.id });
      }}
    />
  );
}

function resolveActiveRowId(ids: readonly string[], activeId: string | null): string | null {
  if (ids.length === 0) return null;
  if (activeId !== null && ids.includes(activeId)) return activeId;
  return ids[ids.length - 1] ?? null;
}

function updateHistoryTextMode(
  next: boolean,
  onChange: ((value: boolean) => void) | undefined,
  setLocal: (value: boolean) => void,
): void {
  if (onChange === undefined) setLocal(next);
  else onChange(next);
  rememberHistoryTextMode(next);
}
