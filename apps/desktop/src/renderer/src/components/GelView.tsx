import { useEffect, useMemo, useState, type JSX, type KeyboardEvent } from "react";
import type { GelDocument, GelLane, GelPcr, MoleculeDocument } from "@slapgene/core";
import type { RecentEntry } from "../../../shared/ipc";
import { FORMAT_LABELS } from "../../../shared/format-catalogue";
import {
  buildGelFragmentList,
  gelLaneTopologyLabel as topologyLabel,
  type GelFragmentExportPlan,
  type GelFragmentExportResult,
} from "../gel-export-model";
import {
  GEL_BROWSE_SOURCE_VALUE,
  GEL_FULL_ENZYME_CHOICES,
  GEL_LADDER_CHOICES,
  GEL_LANE_COUNT_BLOCKER_MESSAGE,
  GEL_MAX_PRIMER_FIELDS,
  GEL_PCR_NO_PRIMERS_CODE,
  GEL_PCR_NO_PRIMERS_MESSAGE,
  GEL_SECOND_MARKER_BLOCKER_MESSAGE,
  applyGelEnzymesToAll,
  applyGelPrimersToAll,
  clearGelLane,
  computeGelCollection,
  currentGelSourceValue,
  duplicateGelLane,
  gelEnzymeFields,
  gelLaneFragmentRows,
  gelLaneModePatch,
  gelLanePcrPatch,
  gelLanePrimerChoices,
  gelLaneResultLabel,
  gelLaneSourcePatch,
  gelSequenceChoices,
  gelCollectionLayout,
  gelScienceEngine,
  gelSourceFromDocument,
  moveGelLane,
  openSequenceChoices,
  recentSourceId,
  recentSourceValue,
  setGelEnzymeSlot,
  setGelPrimerSlot,
  type GelBandSpan,
  type GelBufferChoice,
  type GelCollectionLayout,
  type GelCollectionRequest,
  type GelCollectionLaneShape,
  type GelCollectionOutcome,
  type GelFailure,
  type GelLaneFragmentRow,
  type GelLaneGestureResult,
  type GelLaneMove,
  type GelLaneSource,
  type GelPrimerChoice,
  type GelSourceChoice,
} from "../gel-model";
import { GelLanePreview } from "./GelLanePreview";
import { SearchSelect, type SearchSelectOption } from "./SearchSelect";

interface GelViewProps {
  readonly document: GelDocument;
  readonly savedRevision: number | null;
  readonly busy: boolean;
  readonly saveMessage: string | null;
  /** Open molecule documents; the lane source menu lists their DNA entries. */
  readonly documents?: readonly MoleculeDocument[];
  /**
   * The store's recent-file list, in store order. Absent in a build that has
   * not wired it, so the source menu states that instead of offering a list it
   * cannot read.
   */
  readonly recent?: readonly RecentEntry[];
  /**
   * Opens one recent entry through the store's ordinary open path and resolves
   * the opened document id, or null when nothing opened.
   */
  readonly onOpenRecent?: (recentId: string) => Promise<string | null>;
  /**
   * Opens the ordinary file picker and resolves the opened document id, or null
   * when nothing opened. A multi-record file keeps the record chooser, and the
   * record the user chooses is the one this resolves with; a cancelled picker
   * resolves null and changes nothing.
   */
  readonly onChooseFiles?: () => Promise<string | null>;
  readonly onChange: (next: GelDocument) => void;
  readonly onSave: (mode: "save" | "save-as") => void;
  /** The shell owns the clipboard; absent in a build that has not wired it. */
  readonly onCopy?: (plan: GelFragmentExportPlan) => void;
  /** The shell owns the save channel; absent in a build that has not wired it. */
  readonly onExport?: (plan: GelFragmentExportPlan) => void;
  readonly onClose: () => void;
}

const FRAGMENT_COPY_DISCONNECTED_REASON = "Copy Fragment List is not connected in this build.";
const FRAGMENT_EXPORT_DISCONNECTED_REASON = "Export Fragment List is not connected in this build.";
const FRAGMENT_BUSY_REASON = "A save or export is already running.";

const ENZYME_OPTIONS: readonly SearchSelectOption[] = GEL_FULL_ENZYME_CHOICES.map((enzyme) => ({
  value: enzyme.name,
  label: enzyme.name,
  description: `cuts ${enzyme.site}`,
  group: "Enzymes",
}));
const LADDER_OPTIONS: readonly SearchSelectOption[] = GEL_LADDER_CHOICES.map((ladder) => ({
  value: ladder.name,
  label: ladder.name,
  description: `${String(ladder.sizes.length)} bands`,
  group: "Marker ladders",
}));
/** The empty field a lane uses to drop one enzyme; a lane may have none. */
const ENZYME_FIELD_OPTIONS: readonly SearchSelectOption[] = [
  {
    value: "",
    label: "—",
    description: "No enzyme in this field",
    group: "Lane",
  },
  ...ENZYME_OPTIONS,
];

/** The second marker lane the core gel contract refuses; always disabled. */
const SECOND_MARKER_OPTION: SearchSelectOption = {
  value: "marker",
  label: "MW Marker",
  description: "Only one marker lane is drawn",
  group: "Unavailable",
  disabled: true,
  title: GEL_SECOND_MARKER_BLOCKER_MESSAGE,
};
/** Clearing removes the whole lane, not just its source. */
const CLEAR_LANE_OPTION: SearchSelectOption = {
  value: "clear",
  label: "Clear",
  description: "Remove this lane",
  group: "Lane",
};

/** Text entry keeps its native Alt+Arrow behaviour instead of moving a lane. */
function isEditableEventTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  );
}

function sampleNumber(lanes: readonly GelLane[], index: number): number {
  let count = 0;
  for (let cursor = 0; cursor <= index; cursor += 1) {
    if (lanes[cursor]?.kind === "sample") count += 1;
  }
  return count;
}

function GelFigure({
  layout,
  selectedFigureId,
  onSelectLane,
  onSelectBand,
}: {
  readonly layout: GelCollectionLayout;
  readonly selectedFigureId: string | null;
  readonly onSelectLane: (layoutLaneId: string) => void;
  readonly onSelectBand: (layoutLaneId: string, bandIndex: number) => void;
}): JSX.Element {
  return (
    <svg
      className="gel-figure gel-figure--document"
      viewBox={`0 0 ${String(layout.width)} ${String(layout.height)}`}
      role="group"
      aria-label="Agarose gel: marker lane and sample lanes on one size scale"
      data-testid="gel-figure"
    >
      {layout.lanes.length > 0 &&
        (() => {
          const first = layout.lanes[0];
          const last = layout.lanes[layout.lanes.length - 1];
          if (first === undefined || last === undefined) return null;
          return (
            <>
              <rect
                className="gel-backdrop"
                x={first.x - 12}
                y={layout.migrationTop - 6}
                width={last.x + last.width + 12 - (first.x - 12)}
                height={layout.migrationHeight + 12}
                rx={4}
              />
              <text className="gel-kb" x={first.x - 56} y={layout.migrationTop - 10}>
                kb
              </text>
            </>
          );
        })()}
      {layout.lanes.map((lane) => (
        <g
          key={lane.id}
          className={
            lane.id === selectedFigureId
              ? "gel-lane-group gel-lane-group--selected"
              : "gel-lane-group"
          }
          data-testid="gel-lane"
          data-lane={lane.id}
          data-marker={lane.marker ? "true" : "false"}
          data-selected={lane.id === selectedFigureId ? "true" : "false"}
          onClick={() => {
            onSelectLane(lane.id);
          }}
        >
          {lane.number === null ? (
            <text
              className="gel-lane-number"
              x={lane.x + lane.width / 2}
              y={layout.laneNumberY}
              textAnchor="middle"
              data-testid="gel-lane-marker-label"
              data-lane={lane.id}
            >
              MW
            </text>
          ) : (
            <text
              className="gel-lane-number"
              x={lane.x + lane.width / 2}
              y={layout.laneNumberY}
              textAnchor="middle"
              data-testid="gel-lane-number"
              data-lane={lane.id}
            >
              {lane.number}
            </text>
          )}
          <rect
            className="gel-lane"
            x={lane.x}
            y={layout.migrationTop - 6}
            width={lane.width}
            height={layout.migrationHeight + 12}
            rx={2}
          />
          <rect
            className="gel-well"
            x={lane.x + 1}
            y={layout.wellY}
            width={lane.width - 2}
            height={layout.wellHeight}
            rx={1}
          />
          {lane.bands.map((band, index) => {
            const laneName = lane.number === null ? lane.label : `Lane ${String(lane.number)}`;
            const span = band.span;
            const title =
              span === null
                ? "This band has no fragment span on the map; choosing it selects the lane only."
                : `Show this fragment (${String(span.start)}-${String(span.end)}) on the lane map`;
            return (
              <g key={`band-${String(index)}-${String(band.size)}`}>
                <title>{title}</title>
                <rect
                  className="gel-band"
                  aria-hidden="true"
                  x={lane.x}
                  y={band.y - band.thickness / 2}
                  width={lane.width}
                  height={band.thickness}
                  rx={band.thickness / 2}
                />
                {/* The thin band is the drawing; this 24 px hit row is the
                 * button, so axe's target-size rule and the pointer agree. */}
                <rect
                  className="gel-band-hit"
                  role="button"
                  tabIndex={0}
                  aria-label={`${laneName}, ${band.size.toLocaleString("en-US")} bp`}
                  data-testid="gel-band"
                  data-lane={lane.id}
                  data-size={band.size}
                  data-position={band.position}
                  data-band-span={
                    span === null ? "none" : `${String(span.start)}-${String(span.end)}`
                  }
                  x={lane.x}
                  y={band.y - Math.max(band.thickness, 24) / 2}
                  width={lane.width}
                  height={Math.max(band.thickness, 24)}
                  rx={4}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelectBand(lane.id, index);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    event.stopPropagation();
                    onSelectBand(lane.id, index);
                  }}
                />
              </g>
            );
          })}
          {lane.bands.map((band, index) =>
            band.label === null ? null : (
              <text
                key={`label-${String(index)}-${String(band.size)}`}
                className="gel-band-label"
                data-testid="gel-band-label"
                data-size={band.size}
                x={band.labelX}
                y={band.labelY}
                textAnchor={band.labelAnchor}
              >
                {band.label}
              </text>
            ),
          )}
        </g>
      ))}
    </svg>
  );
}

/** The band a click selected: its lane and its index in that lane's bands. */
interface GelBandSelection {
  readonly laneId: string;
  readonly bandIndex: number;
}

/** One lane's row model: its number label, selection and fragment rows. */
interface GelLaneRowModel {
  readonly lane: GelLane;
  readonly number: string;
  readonly selected: boolean;
  readonly fragmentRows: readonly GelLaneFragmentRow[];
}

/** The selected lane's resolved identity, number and figure lane. */
interface GelSelection {
  readonly lane: GelLane | null;
  readonly index: number;
  readonly number: number | null;
  readonly figureId: string | null;
}

function gelLaneRowModels(
  lanes: readonly GelLane[],
  selectedLaneId: string | null,
  layoutLanes: ReadonlyMap<string, GelCollectionLaneShape>,
): readonly GelLaneRowModel[] {
  return lanes.map((lane, index) => ({
    lane,
    // SnapGene numbers the sample lanes; the marker lane is the ladder, not lane 1.
    number: lane.kind === "marker" ? "MW" : String(sampleNumber(lanes, index)),
    selected: lane.id === selectedLaneId,
    fragmentRows:
      lane.kind === "marker" ? [] : gelLaneFragmentRows(lane, gelBandSizes(layoutLanes, lane.id)),
  }));
}

function gelBandSizes(
  layoutLanes: ReadonlyMap<string, GelCollectionLaneShape>,
  laneId: string,
): readonly number[] | null {
  const layoutLane = layoutLanes.get(laneId);
  if (layoutLane === undefined) return null;
  return layoutLane.bands.map((band) => band.size);
}

function gelMarkerLaneId(lanes: readonly GelLane[]): string | null {
  return lanes.find((lane) => lane.kind === "marker")?.id ?? null;
}

function gelSelection(lanes: readonly GelLane[], selectedLaneId: string | null): GelSelection {
  const index = lanes.findIndex((lane) => lane.id === selectedLaneId);
  const lane = index < 0 ? null : (lanes[index] ?? null);
  if (lane === null) return { lane: null, index, number: null, figureId: null };
  return {
    lane,
    index,
    number: sampleNumber(lanes, index),
    figureId: lane.kind === "marker" ? "marker" : lane.id,
  };
}

function layoutLaneFor(
  layoutLanes: ReadonlyMap<string, GelCollectionLaneShape>,
  figureId: string | null,
): GelCollectionLaneShape | undefined {
  return figureId === null ? undefined : layoutLanes.get(figureId);
}

/** The figure draws the marker lane as `marker`; the store keeps its own id. */
function laneIdFromFigure(figureId: string, markerLaneId: string | null): string | null {
  return figureId === "marker" ? markerLaneId : figureId;
}

function bandSelection(laneId: string | null, bandIndex: number | null): GelBandSelection | null {
  if (laneId === null || bandIndex === null) return null;
  return { laneId, bandIndex };
}

function selectedBandIndexIn(selectedBand: GelBandSelection | null, laneId: string): number | null {
  return selectedBand !== null && selectedBand.laneId === laneId ? selectedBand.bandIndex : null;
}

function highlightedBandSpan(
  layoutLanes: ReadonlyMap<string, GelCollectionLaneShape>,
  figureId: string | null,
  selectedBand: GelBandSelection | null,
  selectedLaneId: string | null,
): GelBandSpan | null {
  if (selectedBand === null || selectedBand.laneId !== selectedLaneId) return null;
  const layoutLane = layoutLaneFor(layoutLanes, figureId);
  return layoutLane?.bands[selectedBand.bandIndex]?.span ?? null;
}

function highlightSpansFor(span: GelBandSpan | null): readonly GelBandSpan[] {
  return span === null ? [] : [span];
}

function fragmentSummaryText(
  laneNumber: number | null,
  position: number,
  total: number,
  size: number,
  span: GelBandSpan | null,
): string {
  const number = laneNumber === null ? "" : String(laneNumber);
  return `Lane ${number} · Fragment ${String(position + 1)} of ${String(
    total,
  )} · ${size.toLocaleString("en-US")} bp${
    span === null ? "" : ` · ${String(span.start)}-${String(span.end)}`
  }`;
}

/**
 * The selected band's fragment summary: the whole source map stays, and this
 * line names the fragment, its size and the same span the band title uses.
 */
function bandFragmentSummary(
  lane: GelLane | null,
  selectedBand: GelBandSelection | null,
  layoutLane: GelCollectionLaneShape | undefined,
  laneNumber: number | null,
): string | null {
  if (lane === null) return null;
  if (selectedBand === null) return null;
  if (lane.kind !== "sample") return null;
  if (layoutLane === undefined) return null;
  const band = layoutLane.bands[selectedBand.bandIndex];
  if (band === undefined) return null;
  const rows = gelLaneFragmentRows(
    lane,
    layoutLane.bands.map((entry) => entry.size),
  );
  const position = rows.findIndex((row) => row.bandIndex === selectedBand.bandIndex);
  if (position < 0) return null;
  return fragmentSummaryText(laneNumber, position, rows.length, band.size, band.span);
}

function lanePcrPair(lane: GelLane | null): GelPcr | null {
  if (lane === null || lane.kind !== "sample") return null;
  return lane.pcr ?? null;
}

function primerSelectionValue(
  choices: readonly GelPrimerChoice[],
  pair: GelPcr | null,
  end: "forward" | "reverse",
): string {
  if (pair === null) return "";
  const sequence = pair[end].sequence;
  return choices.find((choice) => choice.sequence === sequence)?.id ?? "";
}

function gelPcrSourceAvailable(lane: GelLane | null): boolean {
  if (lane === null || lane.kind !== "sample") return false;
  return (lane.source?.primers ?? []).length >= GEL_MAX_PRIMER_FIELDS;
}

function hasOtherSampleLane(lanes: readonly GelLane[], laneId: string): boolean {
  return lanes.some((lane) => lane.kind === "sample" && lane.id !== laneId);
}

function gelCanApplyEnzymes(lane: GelLane | null, lanes: readonly GelLane[]): boolean {
  if (lane === null || lane.kind !== "sample") return false;
  if (lane.mode !== "digest" || lane.enzymes.length === 0) return false;
  return hasOtherSampleLane(lanes, lane.id);
}

function gelCanApplyPrimers(
  lane: GelLane | null,
  pair: GelPcr | null,
  lanes: readonly GelLane[],
): boolean {
  if (lane === null || lane.kind !== "sample") return false;
  if (lane.mode !== "pcr" || pair === null) return false;
  return hasOtherSampleLane(lanes, lane.id);
}

function gelSelectedSourceValue(lane: GelLane | null, choices: readonly GelSourceChoice[]): string {
  if (lane?.source === null || lane?.source === undefined) return "";
  return currentGelSourceValue(lane.source, choices);
}

/** A PCR refusal belongs beside the primer controls, not only in the footer. */
function gelPcrFailure(
  lane: GelLane | null,
  outcome: GelCollectionOutcome | null,
): GelFailure | null {
  if (lane === null || lane.kind !== "sample") return null;
  if (outcome === null || outcome.ok) return null;
  return outcome.code.startsWith("science.pcr") || outcome.code.startsWith("gel.pcr")
    ? outcome
    : null;
}

function gelFragmentListReason(list: GelFragmentExportResult): string | null {
  return list.ok ? null : list.message;
}

/** One disabled reason per action, in precedence order: list, wiring, busy. */
function fragmentActionReason(
  fragmentReason: string | null,
  connected: boolean,
  disconnectedReason: string,
  busy: boolean,
): string | null {
  if (fragmentReason !== null) return fragmentReason;
  if (!connected) return disconnectedReason;
  return busy ? FRAGMENT_BUSY_REASON : null;
}

function describedById(
  reason: string | null,
  sharedReason: string | null,
  id: string,
): string | undefined {
  if (reason === null) return undefined;
  return sharedReason === null ? id : "gel-fragment-reason";
}

function sharedReasonOf(copyReason: string | null, exportReason: string | null): string | null {
  return copyReason === exportReason ? copyReason : null;
}

function runFragmentAction(
  action: ((plan: GelFragmentExportPlan) => void) | undefined,
  list: GelFragmentExportResult,
): void {
  if (action !== undefined && list.ok) action(list.plan);
}

// The recent list is rebuilt from the live store list on every render it
// arrives in, so a file opened a moment ago is already offered. An empty list
// says it is empty; only a build that has not wired the store says that.
function recentSourceOptions(
  recent: readonly RecentEntry[] | undefined,
): readonly SearchSelectOption[] {
  if (recent === undefined) {
    return [
      {
        value: "recent",
        label: "Recent DNA Files",
        description: "Opening a recent file from this gel tab is not connected in this build",
        group: "Recent DNA files",
        disabled: true,
        title: "The shell has not wired the recent-file list to this gel tab",
      },
    ];
  }
  if (recent.length === 0) {
    return [
      {
        value: "recent",
        label: "No recent DNA files yet",
        description: "Open a DNA file and it is listed here",
        group: "Recent DNA files",
        disabled: true,
      },
    ];
  }
  return recent.map((entry) => ({
    value: recentSourceValue(entry.recentId),
    label: entry.name,
    description: FORMAT_LABELS[entry.formatId],
    group: "Recent DNA files",
  }));
}

function browseSourceOption(
  onChooseFiles: (() => Promise<string | null>) | undefined,
): SearchSelectOption {
  return {
    value: GEL_BROWSE_SOURCE_VALUE,
    label: "Browse…",
    description:
      onChooseFiles === undefined
        ? "Opening a file from this gel tab is not connected in this build"
        : "Open a DNA file and snapshot it into this lane",
    group: "Lane",
    disabled: onChooseFiles === undefined,
    ...(onChooseFiles === undefined
      ? { title: "The shell has not wired this build's file picker to the gel tab" }
      : {}),
  };
}

function sourceChoiceOptions(choices: readonly GelSourceChoice[]): readonly SearchSelectOption[] {
  return choices.map((choice) => ({
    value: choice.value,
    label: choice.label,
    description: choice.group === "gel" ? "Gel sequence" : "Open sequence",
    group: choice.group === "gel" ? "Gel sequences" : "Open sequences",
  }));
}

/** The lane move an Alt+Arrow key event asks for, or null for any other key. */
function laneKeyMove(event: KeyboardEvent<HTMLElement>): GelLaneMove | null {
  // Alt+Arrow reorders the selected lane outside text entry; plain arrows stay
  // as list navigation, and Ctrl/Cmd+Alt belongs to the shell's Flip shortcut.
  if (!event.altKey || event.ctrlKey || event.metaKey) return null;
  if (isEditableEventTarget(event.target)) return null;
  if (event.key === "ArrowLeft") return "left";
  return event.key === "ArrowRight" ? "right" : null;
}

/** Type a new agarose percentage; only a valid run condition is committed. */
function applyAgaroseText(
  text: string,
  setText: (value: string) => void,
  commit: (patch: Partial<GelDocument>) => void,
): void {
  setText(text);
  const value = Number(text);
  if (!Number.isFinite(value)) return;
  if (value < 0.5 || value > 2) return;
  commit({ agarosePercent: value });
}

function laneModeFromSelect(value: string): GelLane["mode"] {
  if (value === "digest") return "digest";
  if (value === "pcr") return "pcr";
  return "uncut";
}

interface PendingSourceSink {
  readonly setPendingSource: (
    pending: { readonly laneId: string; readonly documentId: string | null } | null,
  ) => void;
  readonly setLaneMessage: (message: string | null) => void;
  readonly applyLaneSource: (lane: GelLane, source: GelLaneSource) => void;
}

/**
 * Resolve a source the ordinary open reported once the shell has published the
 * document. The id is the opened document's, so no other open can be mistaken
 * for this request.
 */
function settlePendingSource(
  pendingSource: { readonly laneId: string; readonly documentId: string | null } | null,
  openDocuments: readonly MoleculeDocument[],
  lanes: readonly GelLane[],
  sink: PendingSourceSink,
): void {
  if (pendingSource === null || pendingSource.documentId === null) return;
  const opened = openDocuments.find((entry) => entry.documentId === pendingSource.documentId);
  if (opened === undefined) return;
  const lane = lanes.find((entry) => entry.id === pendingSource.laneId);
  sink.setPendingSource(null);
  if (lane === undefined || lane.kind === "marker") return;
  const snapshot = gelSourceFromDocument(opened);
  if (!snapshot.ok) {
    sink.setLaneMessage(`${snapshot.code}: ${snapshot.message}`);
    return;
  }
  sink.applyLaneSource(lane, snapshot.source);
}

/** Every lane edit the tab can make, closed over this render's document. */
interface GelLaneEditor {
  readonly commit: (patch: Partial<GelDocument>) => void;
  readonly applyLaneSource: (lane: GelLane, source: GelLaneSource) => void;
  readonly applySourceChoice: (lane: GelLane, value: string) => void;
  readonly applyMode: (lane: GelLane, mode: GelLane["mode"]) => void;
  readonly applyPrimerSlot: (lane: GelLane, slot: 0 | 1, value: string) => void;
  readonly applyEnzymeSlot: (lane: GelLane, slot: number, name: string) => void;
  readonly applyEnzymesToAll: (lane: GelLane) => void;
  readonly applyPrimersToAll: (lane: GelLane) => void;
  readonly renameLane: (laneId: string, label: string) => void;
  readonly chooseLadder: (value: string) => void;
  readonly toggleBuffer: () => void;
  readonly moveLane: (direction: GelLaneMove) => void;
  readonly duplicateLane: () => void;
  readonly clearSelectedLane: () => void;
}

interface GelLaneEditorArgs {
  readonly document: GelDocument;
  readonly selectedLaneId: string | null;
  readonly sourceChoices: readonly GelSourceChoice[];
  readonly onChooseFiles: (() => Promise<string | null>) | undefined;
  readonly onOpenRecent: ((recentId: string) => Promise<string | null>) | undefined;
  readonly onChange: (next: GelDocument) => void;
  readonly clearSelectedBand: () => void;
  readonly selectLane: (laneId: string | null, bandIndex?: number | null) => void;
  readonly setLaneMessage: (message: string | null) => void;
  readonly setPendingSource: (
    pending: { readonly laneId: string; readonly documentId: string | null } | null,
  ) => void;
}

function createGelLaneEditor(args: GelLaneEditorArgs): GelLaneEditor {
  const {
    document,
    selectedLaneId,
    sourceChoices,
    onChooseFiles,
    onOpenRecent,
    onChange,
    clearSelectedBand,
    selectLane,
    setLaneMessage,
    setPendingSource,
  } = args;

  const commit = (patch: Partial<GelDocument>): void => {
    // A document edit can change or remove the highlighted band; the band
    // click itself is a view-only selection and never reaches this function.
    clearSelectedBand();
    onChange({ ...document, ...patch, revision: document.revision + 1 });
  };

  const commitLanes = (lanes: readonly GelLane[]): void => {
    commit({ lanes });
  };

  const updateLane = (laneId: string, patch: Partial<GelLane>): void => {
    commitLanes(document.lanes.map((lane) => (lane.id === laneId ? { ...lane, ...patch } : lane)));
  };

  const applyLaneGesture = (result: GelLaneGestureResult): void => {
    setLaneMessage(result.message);
    if (!result.changed) return;
    selectLane(result.selectedLaneId);
    commitLanes(result.lanes);
  };

  /** Commit one chosen source into its lane: exactly one revision. */
  const applyLaneSource = (lane: GelLane, source: GelLaneSource): void => {
    const result = gelLaneSourcePatch(lane, source);
    if (result === null) {
      // The lane already snapshots this source: no revision, and no refusal
      // from a choice that changed nothing.
      setLaneMessage(null);
      return;
    }
    setLaneMessage(result.refusal);
    selectLane(lane.id);
    updateLane(lane.id, result.patch);
  };

  /**
   * Start the ordinary open for a lane source. A picker that opens nothing is a
   * no-op: no commit, no message, so a cancelled pick leaves the gel alone.
   */
  const beginSourceOpen = (
    lane: GelLane,
    opener: (() => Promise<string | null>) | undefined,
  ): void => {
    if (opener === undefined) return;
    setLaneMessage(null);
    setPendingSource({ laneId: lane.id, documentId: null });
    void opener().then((documentId) => {
      setPendingSource(documentId === null ? null : { laneId: lane.id, documentId });
    });
  };

  const applySourceChoice = (lane: GelLane, value: string): void => {
    if (value === "clear") {
      applyLaneGesture(clearGelLane(document.lanes, lane.id));
      return;
    }
    if (value === GEL_BROWSE_SOURCE_VALUE) {
      beginSourceOpen(lane, onChooseFiles);
      return;
    }
    const recentId = recentSourceId(value);
    if (recentId !== null) {
      beginSourceOpen(lane, onOpenRecent === undefined ? undefined : () => onOpenRecent(recentId));
      return;
    }
    const choice = sourceChoices.find((entry) => entry.value === value);
    if (choice === undefined) return;
    applyLaneSource(lane, choice.source);
  };

  const applyMode = (lane: GelLane, mode: GelLane["mode"]): void => {
    if (mode === "pcr") {
      const result = gelLanePcrPatch(lane);
      if (!result.ok) {
        setLaneMessage(result.message);
        return;
      }
      setLaneMessage(null);
      updateLane(lane.id, result.patch);
      return;
    }
    setLaneMessage(null);
    updateLane(lane.id, gelLaneModePatch(lane, mode));
  };

  const applyPrimerSlot = (lane: GelLane, slot: 0 | 1, value: string): void => {
    const result = setGelPrimerSlot(lane, slot, value);
    if (!result.ok) {
      setLaneMessage(result.message);
      return;
    }
    setLaneMessage(null);
    updateLane(lane.id, { pcr: result.pcr });
  };

  const applyEnzymeSlot = (lane: GelLane, slot: number, name: string): void => {
    const result = setGelEnzymeSlot(gelEnzymeFields(lane), slot, name);
    if (!result.ok) {
      setLaneMessage(result.message);
      return;
    }
    setLaneMessage(null);
    updateLane(lane.id, { enzymes: result.enzymes });
  };

  return {
    commit,
    applyLaneSource,
    applySourceChoice,
    applyMode,
    applyPrimerSlot,
    applyEnzymeSlot,
    applyEnzymesToAll: (lane) => {
      applyLaneGesture(applyGelEnzymesToAll(document.lanes, lane.id));
    },
    applyPrimersToAll: (lane) => {
      applyLaneGesture(applyGelPrimersToAll(document.lanes, lane.id));
    },
    renameLane: (laneId, label) => {
      if (label.trim().length === 0) return;
      updateLane(laneId, { label });
    },
    chooseLadder: (value) => {
      commit({
        markerLadderId: value,
        lanes: document.lanes.map((entry) =>
          entry.kind === "marker" ? { ...entry, label: value } : entry,
        ),
      });
    },
    toggleBuffer: () => {
      const buffer: GelBufferChoice = document.buffer === "TBE" ? "TAE" : "TBE";
      commit({ buffer });
    },
    moveLane: (direction) => {
      applyLaneGesture(moveGelLane(document.lanes, selectedLaneId, direction));
    },
    duplicateLane: () => {
      applyLaneGesture(duplicateGelLane(document.lanes, selectedLaneId));
    },
    clearSelectedLane: () => {
      applyLaneGesture(clearGelLane(document.lanes, selectedLaneId));
    },
  };
}

function GelViewHeader({
  name,
  dirty,
  busy,
  onSave,
  onClose,
}: {
  readonly name: string;
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly onSave: (mode: "save" | "save-as") => void;
  readonly onClose: () => void;
}): JSX.Element {
  return (
    <header className="gel-view__header">
      <div>
        <h1 className="gel-view__title">Gel view</h1>
        <p className="gel-view__subtitle" data-testid="gel-view-name">
          {name}
          {dirty ? " · unsaved changes" : " · saved"}
        </p>
      </div>
      <div className="gel-view__actions">
        <button
          type="button"
          className="primary-button"
          disabled={busy || !dirty}
          onClick={() => {
            onSave("save");
          }}
          data-testid="gel-save"
        >
          Save
        </button>
        <button
          type="button"
          className="link-button"
          disabled={busy}
          onClick={() => {
            onSave("save-as");
          }}
          data-testid="gel-save-as"
        >
          Save As…
        </button>
        <button type="button" className="link-button" onClick={onClose} data-testid="gel-close">
          Close
        </button>
      </div>
    </header>
  );
}

function GelSaveMessage({ message }: { readonly message: string | null }): JSX.Element | null {
  if (message === null) return null;
  return (
    <p className="modal__error" role="alert" data-testid="gel-save-message">
      {message}
    </p>
  );
}

function GelFooter({
  laneCount,
  agaroseText,
  buffer,
  onAgaroseChange,
  onBufferToggle,
}: {
  readonly laneCount: number;
  readonly agaroseText: string;
  readonly buffer: GelBufferChoice;
  readonly onAgaroseChange: (text: string) => void;
  readonly onBufferToggle: () => void;
}): JSX.Element {
  return (
    <div className="gel-view__gel-footer" data-testid="gel-gel-footer">
      <span
        className="gel-view__lane-count"
        data-testid="gel-lane-count"
        title={`${GEL_LANE_COUNT_BLOCKER_MESSAGE}`}
      >
        {laneCount} lane{laneCount === 1 ? "" : "s"}
      </span>
      <label className="gel-view__agarose">
        <input
          type="number"
          min={0.5}
          max={2}
          step={0.1}
          value={agaroseText}
          onChange={(event) => {
            onAgaroseChange(event.target.value);
          }}
          aria-invalid={Number(agaroseText) < 0.5 || Number(agaroseText) > 2}
          aria-label="Agarose percentage"
          data-testid="gel-agarose"
        />
        <span>% agarose</span>
      </label>
      <button
        type="button"
        className="link-button gel-view__buffer"
        data-testid="gel-buffer"
        data-buffer={buffer}
        aria-label={`Buffer ${buffer}. Supercoiled DNA migration simulated using ${buffer}. Switch to ${buffer === "TBE" ? "TAE" : "TBE"}.`}
        onClick={onBufferToggle}
      >
        {buffer}
      </button>
      <span className="modal__hint" data-testid="gel-buffer-hint">
        Supercoiled DNA migration simulated using {buffer}
      </span>
    </div>
  );
}

function GelFigurePanel({
  layout,
  outcome,
  selectedFigureId,
  laneCount,
  agaroseText,
  buffer,
  onSelectLane,
  onSelectBand,
  onAgaroseChange,
  onBufferToggle,
}: {
  readonly layout: GelCollectionLayout | null;
  readonly outcome: GelCollectionOutcome | null;
  readonly selectedFigureId: string | null;
  readonly laneCount: number;
  readonly agaroseText: string;
  readonly buffer: GelBufferChoice;
  readonly onSelectLane: (layoutLaneId: string) => void;
  readonly onSelectBand: (layoutLaneId: string, bandIndex: number) => void;
  readonly onAgaroseChange: (text: string) => void;
  readonly onBufferToggle: () => void;
}): JSX.Element {
  return (
    <div className="gel-view__figure">
      {layout !== null ? (
        <GelFigure
          layout={layout}
          selectedFigureId={selectedFigureId}
          onSelectLane={onSelectLane}
          onSelectBand={onSelectBand}
        />
      ) : (
        <p className="modal__hint" data-testid="gel-figure-pending">
          {outcome !== null && !outcome.ok
            ? "The gel has not been simulated; fix the named error below."
            : "Simulating the gel…"}
        </p>
      )}
      <GelFooter
        laneCount={laneCount}
        agaroseText={agaroseText}
        buffer={buffer}
        onAgaroseChange={onAgaroseChange}
        onBufferToggle={onBufferToggle}
      />
    </div>
  );
}

function GelLaneRow({
  row,
  ladderId,
  selectedBandIndex,
  onSelect,
  onSelectBand,
  onLadderChange,
  onLabelChange,
}: {
  readonly row: GelLaneRowModel;
  readonly ladderId: string;
  readonly selectedBandIndex: number | null;
  readonly onSelect: () => void;
  readonly onSelectBand: (bandIndex: number) => void;
  readonly onLadderChange: (value: string) => void;
  readonly onLabelChange: (value: string) => void;
}): JSX.Element {
  const lane = row.lane;
  const laneNumber = row.number;
  return (
    <li
      className="gel-lane-row"
      data-testid="gel-lane-row"
      data-lane-id={lane.id}
      data-kind={lane.kind}
      aria-current={row.selected ? "true" : undefined}
      onClick={onSelect}
    >
      <div className="gel-lane-row__head">
        <button
          type="button"
          className="gel-lane-row__number"
          aria-pressed={row.selected}
          aria-label={`Select lane ${laneNumber}`}
          onClick={onSelect}
          data-testid="gel-lane-select"
          data-lane-id={lane.id}
        >
          {laneNumber}
        </button>
        {lane.kind === "marker" ? (
          <SearchSelect
            className="gel-lane-row__ladder"
            label="Marker ladder"
            value={ladderId}
            options={LADDER_OPTIONS}
            placeholder="Choose a marker ladder"
            testId="gel-ladder"
            emptyMessage="No marker ladder matches that name"
            onChange={onLadderChange}
          />
        ) : (
          <>
            <input
              className="gel-lane-row__label"
              aria-label={`Lane label ${laneNumber}`}
              data-testid="gel-lane-label"
              value={lane.label}
              onChange={(event) => {
                onLabelChange(event.target.value);
              }}
            />
            {lane.mode === "uncut" && (
              <span className="gel-lane-row__topology" data-testid="gel-lane-topology">
                {topologyLabel(lane)}
              </span>
            )}
          </>
        )}
      </div>
      <p className="gel-lane-row__result" data-testid="gel-lane-result">
        {gelLaneResultLabel(lane)}
      </p>
      {row.fragmentRows.length > 0 && (
        <ol className="gel-fragment-rows" data-testid="gel-fragment-rows">
          {row.fragmentRows.map((fragment, position) => {
            const sizeText = `${fragment.size.toLocaleString("en-US")} bp`;
            return (
              <li key={`fragment-${String(fragment.bandIndex)}-${String(fragment.size)}`}>
                <button
                  type="button"
                  className="gel-fragment-row"
                  data-testid="gel-fragment-row"
                  data-lane={lane.id}
                  data-band-index={fragment.bandIndex}
                  data-size={fragment.size}
                  aria-pressed={fragment.bandIndex === selectedBandIndex}
                  aria-label={`Select fragment ${String(position + 1)} of lane ${laneNumber}, ${sizeText}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelectBand(fragment.bandIndex);
                  }}
                >
                  {`${String(position + 1)}. ${sizeText}`}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </li>
  );
}

function GelLaneActions({
  selectedLane,
  selectedLaneIndex,
  laneCount,
  onDuplicate,
  onClear,
  onMove,
}: {
  readonly selectedLane: GelLane | null;
  readonly selectedLaneIndex: number;
  readonly laneCount: number;
  readonly onDuplicate: () => void;
  readonly onClear: () => void;
  readonly onMove: (direction: GelLaneMove) => void;
}): JSX.Element {
  const label = selectedLane?.label ?? "the selected lane";
  const atBottom = selectedLane === null || selectedLaneIndex >= laneCount - 1;
  return (
    <div
      className="modal__footer gel-view__lane-actions"
      role="group"
      aria-label="Lane actions"
      data-testid="gel-lane-footer"
    >
      <button
        type="button"
        className="link-button"
        disabled={selectedLane === null}
        onClick={onDuplicate}
        data-testid="gel-lane-duplicate"
      >
        Duplicate
      </button>
      <button
        type="button"
        className="link-button"
        disabled={selectedLane === null}
        onClick={onClear}
        data-testid="gel-lane-clear"
      >
        Clear
      </button>
      <button
        type="button"
        className="link-button"
        disabled={selectedLaneIndex <= 0}
        aria-label={`Move ${label} to the top`}
        onClick={() => {
          onMove("first");
        }}
        data-testid="gel-lane-move-first"
      >
        ⇤
      </button>
      <button
        type="button"
        className="link-button"
        disabled={selectedLaneIndex <= 0}
        aria-label={`Move ${label} up one`}
        onClick={() => {
          onMove("left");
        }}
        data-testid="gel-lane-move-left"
      >
        ↑
      </button>
      <button
        type="button"
        className="link-button"
        disabled={atBottom}
        aria-label={`Move ${label} down one`}
        onClick={() => {
          onMove("right");
        }}
        data-testid="gel-lane-move-right"
      >
        ↓
      </button>
      <button
        type="button"
        className="link-button"
        disabled={atBottom}
        aria-label={`Move ${label} to the bottom`}
        onClick={() => {
          onMove("last");
        }}
        data-testid="gel-lane-move-last"
      >
        ⇥
      </button>
    </div>
  );
}

function GelFragmentActions({
  copyReason,
  exportReason,
  copyDescribedBy,
  exportDescribedBy,
  onCopy,
  onExport,
}: {
  readonly copyReason: string | null;
  readonly exportReason: string | null;
  readonly copyDescribedBy: string | undefined;
  readonly exportDescribedBy: string | undefined;
  readonly onCopy: () => void;
  readonly onExport: () => void;
}): JSX.Element {
  return (
    <div
      className="modal__row"
      role="group"
      aria-label="Fragment list actions"
      data-testid="gel-fragment-actions"
    >
      <button
        type="button"
        className="link-button"
        style={{ width: "auto", margin: 0 }}
        disabled={copyReason !== null}
        aria-describedby={copyDescribedBy}
        onClick={onCopy}
        data-testid="gel-fragment-copy"
      >
        Copy Fragment List
      </button>
      <button
        type="button"
        className="link-button"
        style={{ width: "auto", margin: 0 }}
        disabled={exportReason !== null}
        aria-describedby={exportDescribedBy}
        onClick={onExport}
        data-testid="gel-fragment-export"
      >
        Export Fragment List…
      </button>
    </div>
  );
}

/** The shared reason is written once, so both buttons point at one hint. */
function GelFragmentReasons({
  sharedReason,
  copyReason,
  exportReason,
}: {
  readonly sharedReason: string | null;
  readonly copyReason: string | null;
  readonly exportReason: string | null;
}): JSX.Element {
  if (sharedReason !== null) {
    return (
      <p className="modal__hint" id="gel-fragment-reason" data-testid="gel-fragment-reason">
        {sharedReason}
      </p>
    );
  }
  return (
    <>
      {copyReason !== null && (
        <p
          className="modal__hint"
          id="gel-fragment-copy-reason"
          data-testid="gel-fragment-copy-reason"
        >
          {copyReason}
        </p>
      )}
      {exportReason !== null && (
        <p
          className="modal__hint"
          id="gel-fragment-export-reason"
          data-testid="gel-fragment-export-reason"
        >
          {exportReason}
        </p>
      )}
    </>
  );
}

function GelNotices({
  sharedReason,
  copyReason,
  exportReason,
  laneMessage,
  outcome,
  pcrFailure,
}: {
  readonly sharedReason: string | null;
  readonly copyReason: string | null;
  readonly exportReason: string | null;
  readonly laneMessage: string | null;
  readonly outcome: GelCollectionOutcome | null;
  readonly pcrFailure: GelFailure | null;
}): JSX.Element {
  return (
    <div className="gel-view__notices" data-testid="gel-notices">
      <GelFragmentReasons
        sharedReason={sharedReason}
        copyReason={copyReason}
        exportReason={exportReason}
      />
      {laneMessage !== null && (
        <p className="modal__error" role="alert" data-testid="gel-lane-message">
          {laneMessage}
        </p>
      )}
      {outcome !== null && !outcome.ok && pcrFailure === null && (
        <p className="modal__error" role="alert" data-testid="gel-error">
          <span data-testid="gel-error-code">{outcome.code}</span>: {outcome.message}
        </p>
      )}
    </div>
  );
}

function GelDigestPanel({
  lane,
  laneNumber,
  canApply,
  onEnzymeSlot,
  onApplyToAll,
}: {
  readonly lane: GelLane;
  readonly laneNumber: number | null;
  readonly canApply: boolean;
  readonly onEnzymeSlot: (slot: number, name: string) => void;
  readonly onApplyToAll: () => void;
}): JSX.Element {
  return (
    <section className="gel-lane-panel__cut" data-testid="gel-lane-enzymes">
      <h3 className="gel-lane-panel__label">Cut with</h3>
      <p className="modal__hint" data-testid="gel-enzyme-hint">
        Choose at least one enzyme; until then this lane runs uncut.
      </p>
      <div className="gel-lane-panel__enzyme-fields">
        {gelEnzymeFields(lane).map((value, slot) => (
          <SearchSelect
            key={`enzyme-field-${String(slot)}`}
            label={`Enzyme ${String(slot + 1)} for lane ${String(laneNumber)}`}
            value={value}
            options={ENZYME_FIELD_OPTIONS}
            placeholder="—"
            testId={`gel-lane-enzyme-${String(slot)}`}
            emptyMessage="No enzyme name or site matches"
            onChange={(name) => {
              onEnzymeSlot(slot, name);
            }}
          />
        ))}
      </div>
      <button
        type="button"
        className="link-button"
        disabled={!canApply}
        onClick={onApplyToAll}
        data-testid="gel-apply-enzymes"
      >
        Apply Enzymes to All Lanes
      </button>
    </section>
  );
}

function GelPcrPanel({
  laneNumber,
  forwardValue,
  reverseValue,
  primerOptions,
  canApply,
  onPrimerSlot,
  onApplyToAll,
}: {
  readonly laneNumber: number | null;
  readonly forwardValue: string;
  readonly reverseValue: string;
  readonly primerOptions: readonly SearchSelectOption[];
  readonly canApply: boolean;
  readonly onPrimerSlot: (slot: 0 | 1, value: string) => void;
  readonly onApplyToAll: () => void;
}): JSX.Element {
  return (
    <fieldset className="gel-lane-panel__pcr" data-testid="gel-pcr">
      <legend>amplified by PCR</legend>
      <div className="gel-lane-panel__pcr-fields">
        <div className="modal__field">
          <span>Primer 1</span>
          <SearchSelect
            label={`Primer 1 for lane ${String(laneNumber)}`}
            value={forwardValue}
            options={primerOptions}
            placeholder="< Please choose >"
            testId="gel-primer-1"
            emptyMessage="No primer name or sequence matches"
            onChange={(value) => {
              onPrimerSlot(0, value);
            }}
          />
        </div>
        <div className="modal__field">
          <span>Primer 2</span>
          <SearchSelect
            label={`Primer 2 for lane ${String(laneNumber)}`}
            value={reverseValue}
            options={primerOptions}
            placeholder="< Please choose >"
            testId="gel-primer-2"
            emptyMessage="No primer name or sequence matches"
            onChange={(value) => {
              onPrimerSlot(1, value);
            }}
          />
        </div>
      </div>
      <button
        type="button"
        className="link-button"
        disabled={!canApply}
        onClick={onApplyToAll}
        data-testid="gel-apply-primers"
      >
        Apply Primers to All Lanes
      </button>
    </fieldset>
  );
}

interface GelLaneEditorProps {
  readonly lane: GelLane;
  readonly laneNumber: number | null;
  readonly sourceValue: string;
  readonly sourceOptions: readonly SearchSelectOption[];
  readonly pcrSourceAvailable: boolean;
  readonly primerOptions: readonly SearchSelectOption[];
  readonly forwardValue: string;
  readonly reverseValue: string;
  readonly canApplyEnzymes: boolean;
  readonly canApplyPrimers: boolean;
  readonly pcrFailure: GelFailure | null;
  readonly highlightSpans: readonly GelBandSpan[];
  readonly fragmentSummary: string | null;
  readonly documents: readonly MoleculeDocument[];
  readonly onSourceChoice: (lane: GelLane, value: string) => void;
  readonly onModeChange: (lane: GelLane, mode: GelLane["mode"]) => void;
  readonly onEnzymeSlot: (lane: GelLane, slot: number, name: string) => void;
  readonly onPrimerSlot: (lane: GelLane, slot: 0 | 1, value: string) => void;
  readonly onApplyEnzymes: (lane: GelLane) => void;
  readonly onApplyPrimers: (lane: GelLane) => void;
}

/** One sample lane's source, run conditions and preview controls. */
function GelSampleLaneEditor({
  lane,
  laneNumber,
  sourceValue,
  sourceOptions,
  pcrSourceAvailable,
  primerOptions,
  forwardValue,
  reverseValue,
  canApplyEnzymes,
  canApplyPrimers,
  pcrFailure,
  highlightSpans,
  fragmentSummary,
  documents,
  onSourceChoice,
  onModeChange,
  onEnzymeSlot,
  onPrimerSlot,
  onApplyEnzymes,
  onApplyPrimers,
}: GelLaneEditorProps): JSX.Element {
  return (
    <>
      <h2 className="gel-view__heading" data-testid="gel-lane-panel-title">
        Lane {String(laneNumber)}:
      </h2>
      <div className="gel-view__lane-controls">
        <div className="modal__field">
          <span>Source</span>
          <SearchSelect
            label={`Source for lane ${String(laneNumber)}`}
            value={sourceValue}
            options={sourceOptions}
            placeholder="< Please choose >"
            testId="gel-lane-source-select"
            emptyMessage="No gel sequence, open document or recent file matches that name"
            onChange={(value) => {
              onSourceChoice(lane, value);
            }}
          />
        </div>
        <label className="modal__field">
          <span>Mode</span>
          <select
            value={lane.mode}
            aria-label={`Mode for lane ${String(laneNumber)}`}
            data-testid="gel-lane-mode"
            onChange={(event) => {
              onModeChange(lane, laneModeFromSelect(event.target.value));
            }}
          >
            <option value="uncut">Uncut</option>
            <option value="digest">cut with</option>
            <option
              value="pcr"
              disabled={!pcrSourceAvailable}
              title={pcrSourceAvailable ? undefined : GEL_PCR_NO_PRIMERS_MESSAGE}
            >
              amplified by PCR
            </option>
          </select>
        </label>
      </div>
      <p className="modal__hint" data-testid="gel-source-hint">
        Clear removes the lane: the core gel contract requires every sample lane to keep a source
        snapshot.
      </p>

      {!pcrSourceAvailable && (
        <p
          className="modal__hint"
          data-testid="gel-pcr-reason"
          data-blocker-code={GEL_PCR_NO_PRIMERS_CODE}
        >
          {GEL_PCR_NO_PRIMERS_CODE}: {GEL_PCR_NO_PRIMERS_MESSAGE}
        </p>
      )}

      {lane.mode === "digest" ? (
        <GelDigestPanel
          lane={lane}
          laneNumber={laneNumber}
          canApply={canApplyEnzymes}
          onEnzymeSlot={(slot, name) => {
            onEnzymeSlot(lane, slot, name);
          }}
          onApplyToAll={() => {
            onApplyEnzymes(lane);
          }}
        />
      ) : lane.mode === "pcr" ? (
        <GelPcrPanel
          laneNumber={laneNumber}
          forwardValue={forwardValue}
          reverseValue={reverseValue}
          primerOptions={primerOptions}
          canApply={canApplyPrimers}
          onPrimerSlot={(slot, value) => {
            onPrimerSlot(lane, slot, value);
          }}
          onApplyToAll={() => {
            onApplyPrimers(lane);
          }}
        />
      ) : (
        <p className="modal__hint" data-testid="gel-lane-uncut">
          Uncut: a circular source runs supercoiled, a linear one runs at its full length.
        </p>
      )}

      <GelLanePreview
        lane={lane}
        documents={documents}
        highlightSpans={highlightSpans}
        fragmentSummary={fragmentSummary}
      />

      {pcrFailure !== null && (
        <p
          className="modal__error"
          role="alert"
          data-testid="gel-pcr-refusal"
          data-error-code={pcrFailure.code}
        >
          <span data-testid="gel-pcr-refusal-code">{pcrFailure.code}</span>: {pcrFailure.message}
        </p>
      )}
    </>
  );
}

/**
 * The right column: nothing selected, the marker lane, or one sample lane's
 * editor.
 */
function GelLanePanel({
  lane,
  laneNumber,
  ladderId,
  ...editor
}: {
  readonly lane: GelLane | null;
  readonly laneNumber: number | null;
  readonly ladderId: string;
} & Omit<GelLaneEditorProps, "lane" | "laneNumber">): JSX.Element {
  return (
    <aside className="gel-view__lane-panel" data-testid="gel-lane-panel" aria-label="Lane settings">
      {lane === null ? (
        <p className="modal__hint" data-testid="gel-lane-panel-empty">
          Select a lane to edit its source, run conditions and preview.
        </p>
      ) : lane.kind === "marker" ? (
        <>
          <h2 className="gel-view__heading" data-testid="gel-lane-panel-title">
            MW Marker
          </h2>
          <p className="modal__hint">{ladderId}</p>
          <p className="modal__hint">Move the marker lane with the arrows under the lane list.</p>
        </>
      ) : (
        <GelSampleLaneEditor lane={lane} laneNumber={laneNumber} {...editor} />
      )}
    </aside>
  );
}

/**
 * A gel document tab.
 *
 * The left column is the gel workspace (image, lane numbers, gel footer, lane
 * list and lane gestures); the right column edits the selected lane's source,
 * run conditions and source preview. The lane list snapshots its sources, so
 * every band and fragment size comes from `restriction-digest` and
 * `gel-simulation` in this renderer process. The document itself is edited
 * through the shell callback, which advances its revision. The fragment list is
 * copied and exported through shell callbacks, so this component never touches
 * the clipboard or the filesystem. No OVE editing surface is mounted for this
 * tab: the only OVE mount is the read-only StaticMapPreview.
 */
export function GelView({
  document,
  savedRevision,
  busy,
  saveMessage,
  documents,
  recent,
  onOpenRecent,
  onChooseFiles,
  onChange,
  onSave,
  onCopy,
  onExport,
  onClose,
}: GelViewProps): JSX.Element {
  const [outcome, setOutcome] = useState<GelCollectionOutcome | null>(null);
  const [agaroseText, setAgaroseText] = useState(document.agarosePercent.toFixed(1));
  const [laneMessage, setLaneMessage] = useState<string | null>(null);
  const [selectedLaneId, setSelectedLaneId] = useState<string | null>(null);
  /**
   * The lane waiting for a document the ordinary open reported. The store
   * publishes the new document in `documents` after the picker resolves, so the
   * snapshot is taken on a later render instead of from the stale array this
   * picker handler closed over. `documentId` is null while the pick runs.
   */
  const [pendingSource, setPendingSource] = useState<{
    readonly laneId: string;
    readonly documentId: string | null;
  } | null>(null);
  /** The band whose span is lit on the preview; null is no highlight. */
  const [selectedBand, setSelectedBand] = useState<GelBandSelection | null>(null);

  const openDocuments = useMemo(() => documents ?? [], [documents]);
  const sampleLanes = document.lanes.filter(
    (lane): lane is GelLane & { kind: "sample"; source: NonNullable<GelLane["source"]> } =>
      lane.kind === "sample" && lane.source !== null,
  );
  // The figure follows the document lane order, not the order of the last
  // simulation result, so a move is drawn in the same commit. Labels are read
  // from the document too, so a rename reaches the figure without re-simulating.
  const laneOrder = useMemo(
    () =>
      document.lanes.map((lane) => ({
        id: lane.id,
        label: lane.label,
        marker: lane.kind === "marker",
      })),
    [document.lanes],
  );

  // The lane arrays are new objects on every store refresh, so the request is
  // identified by its serialized form: the memo hands the effect one request per
  // distinct input, and the effect depends on that request, not on the document.
  const request: GelCollectionRequest = {
    lanes: sampleLanes.map((lane) => ({
      id: lane.id,
      label: lane.label,
      source: lane.source,
      mode: lane.mode,
      enzymes: lane.enzymes,
      pcr: lane.pcr ?? null,
    })),
    ladderName: document.markerLadderId,
    agarosePercent: document.agarosePercent,
    buffer: document.buffer,
  };
  const requestKey = JSON.stringify(request);
  const settledRequest = useMemo(
    () => JSON.parse(requestKey) as GelCollectionRequest,
    [requestKey],
  );

  useEffect(() => {
    let cancelled = false;
    // The previous outcome is kept while the next one computes: the drawn lane
    // order comes from `document.lanes`, so a move or rename never blanks the
    // figure or shows the pre-move order. Bands attach by lane id when the
    // re-simulation lands.
    void computeGelCollection(gelScienceEngine(), settledRequest).then((result) => {
      if (!cancelled) setOutcome(result);
    });
    return () => {
      cancelled = true;
    };
  }, [settledRequest]);

  const layout = useMemo(
    () => (outcome?.ok === true ? gelCollectionLayout(outcome, laneOrder) : null),
    [laneOrder, outcome],
  );
  const layoutLanesById = useMemo(
    () => new Map((layout?.lanes ?? []).map((lane) => [lane.id, lane])),
    [layout],
  );

  // The copy and export actions write the same plan; it is built from the outcome
  // and layout above, never by digesting a lane again.
  const fragmentList = useMemo(() => buildGelFragmentList(document, layout), [document, layout]);
  // One disabled reason per action, named in a hint so it is readable without
  // hover. A missing callback is a build-level gap, not a gel error.
  const fragmentReason = gelFragmentListReason(fragmentList);
  const copyReason = fragmentActionReason(
    fragmentReason,
    onCopy !== undefined,
    FRAGMENT_COPY_DISCONNECTED_REASON,
    busy,
  );
  const exportReason = fragmentActionReason(
    fragmentReason,
    onExport !== undefined,
    FRAGMENT_EXPORT_DISCONNECTED_REASON,
    busy,
  );
  const sharedReason = sharedReasonOf(copyReason, exportReason);
  const copyDescribedBy = describedById(copyReason, sharedReason, "gel-fragment-copy-reason");
  const exportDescribedBy = describedById(exportReason, sharedReason, "gel-fragment-export-reason");

  /** Select one lane and, optionally, one of its bands. View state only. */
  const selectLane = (laneId: string | null, bandIndex: number | null = null): void => {
    setSelectedLaneId(laneId);
    setSelectedBand(bandSelection(laneId, bandIndex));
  };

  const gelChoices = useMemo(() => gelSequenceChoices(document.lanes), [document.lanes]);
  const openChoices = useMemo(() => openSequenceChoices(openDocuments), [openDocuments]);
  const sourceChoices: readonly GelSourceChoice[] = useMemo(
    () => [...gelChoices, ...openChoices],
    [gelChoices, openChoices],
  );
  const recentOptions = useMemo(() => recentSourceOptions(recent), [recent]);
  const browseOption = useMemo(() => browseSourceOption(onChooseFiles), [onChooseFiles]);
  const sourceOptions: readonly SearchSelectOption[] = useMemo(
    () => [
      ...sourceChoiceOptions(sourceChoices),
      ...recentOptions,
      browseOption,
      SECOND_MARKER_OPTION,
      CLEAR_LANE_OPTION,
    ],
    [browseOption, recentOptions, sourceChoices],
  );

  const editor = createGelLaneEditor({
    document,
    selectedLaneId,
    sourceChoices,
    onChooseFiles,
    onOpenRecent,
    onChange,
    clearSelectedBand: () => {
      setSelectedBand(null);
    },
    selectLane,
    setLaneMessage,
    setPendingSource,
  });

  const selection = gelSelection(document.lanes, selectedLaneId);
  const selectedLane = selection.lane;
  const selectedLaneIndex = selection.index;
  const selectedLaneNumber = selection.number;
  const selectedFigureId = selection.figureId;
  const markerLaneId = gelMarkerLaneId(document.lanes);
  const selectedLayoutLane = layoutLaneFor(layoutLanesById, selectedFigureId);

  // A band highlight is only meaningful while its own lane is selected and the
  // latest simulation still has that band; any edit clears it.
  const highlightSpans = highlightSpansFor(
    highlightedBandSpan(layoutLanesById, selectedFigureId, selectedBand, selectedLaneId),
  );
  const selectedFragmentSummary = bandFragmentSummary(
    selectedLane,
    selectedBand,
    selectedLayoutLane,
    selectedLaneNumber,
  );

  const selectedSourceValue = gelSelectedSourceValue(selectedLane, sourceChoices);
  const selectedPair = lanePcrPair(selectedLane);
  const primerChoices = gelLanePrimerChoices(selectedLane);
  const primerOptions: readonly SearchSelectOption[] = primerChoices.map((primer) => ({
    value: primer.id,
    label: primer.name,
    description: primer.sequence,
    group: "Source primers",
  }));
  const selectedForwardValue = primerSelectionValue(primerChoices, selectedPair, "forward");
  const selectedReverseValue = primerSelectionValue(primerChoices, selectedPair, "reverse");
  const pcrSourceAvailable = gelPcrSourceAvailable(selectedLane);
  const canApplyEnzymes = gelCanApplyEnzymes(selectedLane, document.lanes);
  const canApplyPrimers = gelCanApplyPrimers(selectedLane, selectedPair, document.lanes);
  // A PCR refusal belongs beside the primer controls, not only in the gel
  // footer: it is the lane's pair, not a missing band, that the user must fix.
  const pcrFailure = gelPcrFailure(selectedLane, outcome);

  const dirty = savedRevision === null || document.revision !== savedRevision;
  const rowModels = gelLaneRowModels(document.lanes, selectedLaneId, layoutLanesById);

  // Resolve a source the ordinary open reported once the shell has published
  // the document. The id is the opened document's, so no other open can be
  // mistaken for this request.
  useEffect(() => {
    settlePendingSource(pendingSource, openDocuments, document.lanes, {
      setPendingSource,
      setLaneMessage,
      applyLaneSource: editor.applyLaneSource,
    });
    // The commit runs once per opened document; `document.lanes` and the commit
    // helpers are read through the values the resolved request already names.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one commit per opened document; re-running on document.lanes identity would re-apply the source
  }, [openDocuments, pendingSource]);

  return (
    <section
      className="gel-view"
      data-testid="gel-view"
      data-revision={document.revision}
      aria-label="Gel document"
      onKeyDown={(event) => {
        const move = laneKeyMove(event);
        if (move === null) return;
        event.preventDefault();
        editor.moveLane(move);
      }}
    >
      <GelViewHeader
        name={document.name}
        dirty={dirty}
        busy={busy}
        onSave={onSave}
        onClose={onClose}
      />
      <GelSaveMessage message={saveMessage} />

      <div className="gel-view__workspace">
        <div className="gel-view__gel-column">
          <GelFigurePanel
            layout={layout}
            outcome={outcome}
            selectedFigureId={selectedFigureId}
            laneCount={document.lanes.length}
            agaroseText={agaroseText}
            buffer={document.buffer}
            onSelectLane={(figureId) => {
              selectLane(laneIdFromFigure(figureId, markerLaneId));
            }}
            onSelectBand={(figureId, bandIndex) => {
              selectLane(laneIdFromFigure(figureId, markerLaneId), bandIndex);
            }}
            onAgaroseChange={(text) => {
              applyAgaroseText(text, setAgaroseText, editor.commit);
            }}
            onBufferToggle={editor.toggleBuffer}
          />

          <h2 className="gel-view__heading">Lanes</h2>
          <ol className="gel-view__lanes" aria-label="Gel lanes">
            {rowModels.map((row) => (
              <GelLaneRow
                key={row.lane.id}
                row={row}
                ladderId={document.markerLadderId}
                selectedBandIndex={selectedBandIndexIn(selectedBand, row.lane.id)}
                onSelect={() => {
                  selectLane(row.lane.id);
                }}
                onSelectBand={(bandIndex) => {
                  selectLane(row.lane.id, bandIndex);
                }}
                onLadderChange={editor.chooseLadder}
                onLabelChange={(label) => {
                  editor.renameLane(row.lane.id, label);
                }}
              />
            ))}
          </ol>
          <GelLaneActions
            selectedLane={selectedLane}
            selectedLaneIndex={selectedLaneIndex}
            laneCount={document.lanes.length}
            onDuplicate={editor.duplicateLane}
            onClear={editor.clearSelectedLane}
            onMove={editor.moveLane}
          />
          <GelFragmentActions
            copyReason={copyReason}
            exportReason={exportReason}
            copyDescribedBy={copyDescribedBy}
            exportDescribedBy={exportDescribedBy}
            onCopy={() => {
              runFragmentAction(onCopy, fragmentList);
            }}
            onExport={() => {
              runFragmentAction(onExport, fragmentList);
            }}
          />
          <GelNotices
            sharedReason={sharedReason}
            copyReason={copyReason}
            exportReason={exportReason}
            laneMessage={laneMessage}
            outcome={outcome}
            pcrFailure={pcrFailure}
          />
        </div>

        <GelLanePanel
          lane={selectedLane}
          laneNumber={selectedLaneNumber}
          ladderId={document.markerLadderId}
          sourceValue={selectedSourceValue}
          sourceOptions={sourceOptions}
          pcrSourceAvailable={pcrSourceAvailable}
          primerOptions={primerOptions}
          forwardValue={selectedForwardValue}
          reverseValue={selectedReverseValue}
          canApplyEnzymes={canApplyEnzymes}
          canApplyPrimers={canApplyPrimers}
          pcrFailure={pcrFailure}
          highlightSpans={highlightSpans}
          fragmentSummary={selectedFragmentSummary}
          documents={openDocuments}
          onSourceChoice={(lane, value) => {
            editor.applySourceChoice(lane, value);
          }}
          onModeChange={(lane, mode) => {
            editor.applyMode(lane, mode);
          }}
          onEnzymeSlot={(lane, slot, name) => {
            editor.applyEnzymeSlot(lane, slot, name);
          }}
          onPrimerSlot={(lane, slot, value) => {
            editor.applyPrimerSlot(lane, slot, value);
          }}
          onApplyEnzymes={(lane) => {
            editor.applyEnzymesToAll(lane);
          }}
          onApplyPrimers={(lane) => {
            editor.applyPrimersToAll(lane);
          }}
        />
      </div>
    </section>
  );
}
