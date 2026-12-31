/**
 * Graphical History view: the current product above its branching ancestry,
 * fitted into the available history pane.
 *
 * The layout model places the current product top-centre, direct inputs side by
 * side below it and each older generation one visual row lower. Each node is
 * an OVE static circular/linear map with its caption beside the map on normal
 * panes (and beneath it only when the pane is too narrow for a side caption).
 * Connector lines run only through the clear gap between map rows, so they
 * never cross map titles, metadata or the current-state note. Arrowheads point
 * at the child map; operation chips and compact parameters sit at the bottom
 * of each child caption, adjacent to that edge.
 *
 * Small trees are measured and fitted to the pane without an inner scroller.
 * A tree larger than the pane grows the outer history pane only. Maps are
 * OVE's own static previews through `StaticMapPreview`; this component draws no
 * map geometry. History Colors, trim/erase and transform resolution remain
 * separate lanes.
 *
 * Keyboard: the graph is one tree with a roving tab stop. Up/Down/Home/End
 * move focus in root-first order, Enter/Space selects, and `aria-selected`
 * carries the inspector's current event.
 */
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import type { HistoryEvent, HistoryGraph, MoleculeDocument, Span } from "@slapgene/core";
import { highlightLayersFromSpans, type OveHighlightLayer } from "@slapgene/ove-adapter";

import {
  HISTORY_COLORS_UNAVAILABLE,
  HISTORY_IDENTITY_VIEWPORT,
  HISTORY_MAX_ZOOM,
  HISTORY_OUTPUT_SELECTION_REQUIRED,
  HISTORY_SNAPSHOT_UNAVAILABLE,
  HISTORY_TRANSFORM_UNRESOLVED,
  HISTORY_ZOOM_STEP,
  buildHistoryGraphModel,
  clampHistoryViewport,
  fitHistoryViewport,
  historyContentExceedsViewport,
  historyMinZoom,
  historyViewportsEqual,
  initialHistoryViewport,
  liveHistoryStateId,
  panHistoryViewport,
  revealHistoryNodeInViewport,
  zoomHistoryViewport,
  type HistoryAncestorOpenRequest,
  type HistoryContentRect,
  type HistoryGraphNode,
  type HistoryHighlightSides,
  type HistoryPrimerOpenRequest,
  type HistoryViewport,
  type HistoryViewportSize,
} from "../history-graph-model";
import {
  STACK_CAPTION_GAP,
  captionRequiredHeight,
  captionSizeKey,
  graphGeometry,
  graphSizingContext,
  paneSizeFor,
  type CaptionSize,
  type GraphGeometry,
  type NodeBox,
  type ViewportArea,
} from "../history-graph-geometry";
import { HISTORY_INSERTED_COLOR, HISTORY_REPLACED_COLOR } from "../history-highlight";
import {
  HistoryGraphModelCache,
  SELECTION_OVERLAY_RESERVED_HEIGHT,
  initialMountedPreviewIds,
  isLargeHistoryGraph,
  visiblePreviewNodeIds,
} from "../history-graph-render";
import { historyMapCallouts, type HistoryMapCallout } from "../history-map-callouts";
import type { HistoryPrimerInspectionResult } from "../history-inspection";
import {
  formatPrimerBinding,
  formatPrimerBindingSource,
  formatPrimerBindingStrand,
  resolvePrimerRowBinding,
  type EntityRef,
} from "../tables";
import { ColorSwatch } from "./ColorSwatch";
import { StaticMapPreview } from "./StaticMapPreview";

const ARROW_BASE_OFFSET = 8;
const REPLACED_STYLE = {
  color: HISTORY_REPLACED_COLOR,
  className: "history-color--replaced",
} as const;
const INSERTED_STYLE = {
  color: HISTORY_INSERTED_COLOR,
  className: "history-color--inserted",
} as const;
const HIDDEN_ANNOTATION_LABELS = {
  features: false,
  primers: false,
  cutsites: false,
} as const;
const EMPTY_HIGHLIGHT_LAYERS: readonly OveHighlightLayer[] = Object.freeze([]);
const HISTORY_ACTION_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  boxSizing: "border-box",
  minWidth: "24px",
  minHeight: "24px",
  border: "1px solid var(--og-color-border-subtle)",
  borderRadius: "var(--og-radius-md)",
  padding: "0 8px",
  margin: 0,
  background: "var(--og-color-surface-raised)",
  color: "var(--og-color-text)",
  font: "inherit",
  lineHeight: "inherit",
  textAlign: "center",
  cursor: "pointer",
};

function highlightLayers(
  sides: HistoryHighlightSides | undefined,
  length: number,
): readonly OveHighlightLayer[] {
  if (sides === undefined || length <= 0) return EMPTY_HIGHLIGHT_LAYERS;
  return [
    ...highlightLayersFromSpans(sides.replaced, length, REPLACED_STYLE),
    ...highlightLayersFromSpans(sides.inserted, length, INSERTED_STYLE),
  ];
}

function layerCount(layers: readonly OveHighlightLayer[], className: string): number {
  return layers.filter((layer) => layer.className === className).length;
}

function countLabel(replaced: number, inserted: number): string {
  if (replaced === 0 && inserted === 0) return "This operation changes no residues.";
  return (
    `${String(replaced)} replaced · ${String(inserted)} ` +
    `inserted region${inserted === 1 ? "" : "s"}`
  );
}

function ColorLegend({
  selected,
  productLayers,
  ancestorLayers,
  matchesLive,
}: {
  readonly selected: HistoryGraphNode;
  readonly productLayers: readonly OveHighlightLayer[];
  readonly ancestorLayers: readonly OveHighlightLayer[];
  readonly matchesLive: boolean;
}): JSX.Element {
  if (selected.highlight === null) {
    return (
      <p
        className="history-graph__colors-note"
        data-testid="history-colors-unavailable"
        data-refusal-code={HISTORY_COLORS_UNAVAILABLE}
        style={{
          margin: 0,
          padding: "0 6px",
          fontSize: "var(--og-font-size-xs)",
          lineHeight: 1.15,
        }}
      >
        {selected.highlightNote ??
          "Region highlighting is unavailable because this event records no typed core operation, so the regions it replaced and inserted cannot be derived."}
      </p>
    );
  }
  const productCount = productLayers.length;
  const ancestorCount = ancestorLayers.length;
  const replacedCount =
    layerCount(productLayers, REPLACED_STYLE.className) +
    layerCount(ancestorLayers, REPLACED_STYLE.className);
  const insertedCount = layerCount(productLayers, INSERTED_STYLE.className);
  return (
    <div
      className="history-graph__legend"
      role="group"
      aria-label="History colors legend"
      data-testid="history-colors-legend"
      data-product-layers={productCount}
      data-ancestor-layers={ancestorCount}
      style={{
        padding: "0 6px",
        gap: "0 8px",
        fontSize: "var(--og-font-size-xs)",
        lineHeight: 1.15,
      }}
    >
      <span className="history-graph__legend-title">History colors</span>
      <span className="history-graph__legend-item">
        <span
          className="history-graph__swatch history-graph__swatch--replaced"
          style={{ background: HISTORY_REPLACED_COLOR }}
          aria-hidden="true"
        />
        Replaced or removed
      </span>
      <span className="history-graph__legend-item">
        <span
          className="history-graph__swatch history-graph__swatch--inserted"
          style={{ background: HISTORY_INSERTED_COLOR }}
          aria-hidden="true"
        />
        Inserted
      </span>
      <span className="history-graph__legend-count" data-testid="history-colors-count">
        {countLabel(replacedCount, insertedCount)}
      </span>
      {matchesLive ? null : (
        <span className="history-graph__legend-note" data-testid="history-colors-ancestor-note">
          The live map shows the current product, so these colours stay on the event's own map.
        </span>
      )}
    </div>
  );
}

export interface HistoryGraphViewProps {
  /** The live document, drawn as the current product. */
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly selected: EntityRef | null;
  readonly onSelect: (ref: EntityRef | null, spans: readonly Span[]) => void;
  /** Per-pane large-graph viewport retained by the host across view switches. */
  readonly viewport?: HistoryViewport | null;
  readonly onViewportChange?: (viewport: HistoryViewport) => void;
  /** Stable callback affordances for the later HV09 viewer links. */
  readonly onOpenAncestor?: (request: HistoryAncestorOpenRequest) => void;
  readonly onOpenPrimer?: (request: HistoryPrimerOpenRequest) => void;
  /** Event-time primer inspection result from the host's typed projection. */
  readonly primerInspection?: HistoryPrimerInspectionResult | null;
  readonly onClosePrimerInspection?: () => void;
}

function refusalText(node: HistoryGraphNode): string {
  if (node.unresolvedReason === HISTORY_SNAPSHOT_UNAVAILABLE) {
    const reason = node.outputSnapshotReason === null ? "" : ` (${node.outputSnapshotReason})`;
    return `${HISTORY_SNAPSHOT_UNAVAILABLE}: the event's recorded snapshot is unavailable${reason}. This slice does not reconstruct the document.`;
  }
  if (node.unresolvedReason === HISTORY_TRANSFORM_UNRESOLVED) {
    return `${HISTORY_TRANSFORM_UNRESOLVED}: the event stores a transform, not a recorded snapshot. This slice does not reconstruct the document.`;
  }
  if (node.unresolvedReason === HISTORY_OUTPUT_SELECTION_REQUIRED) {
    return `${HISTORY_OUTPUT_SELECTION_REQUIRED}: the event records multiple output states, so its map is not chosen by output order. Select an output state.`;
  }
  return node.unresolvedReason ?? "history.node-unresolved";
}

function productLayersFor(node: HistoryGraphNode | undefined): ReturnType<typeof highlightLayers> {
  if (node === undefined) return EMPTY_HIGHLIGHT_LAYERS;
  return highlightLayers(node.highlight?.product, node.outputSnapshot?.residues.length ?? 0);
}

function ancestorLayersFor(node: HistoryGraphNode | undefined): ReturnType<typeof highlightLayers> {
  if (node === undefined) return EMPTY_HIGHLIGHT_LAYERS;
  return highlightLayers(node.highlight?.ancestor, node.ancestorSnapshot?.residues.length ?? 0);
}

function eventCountText(count: number): string {
  return count === 1 ? "event" : "events";
}

function steppedFocusId(key: string, nodeIds: readonly string[], index: number): string | null {
  const delta = key === "ArrowDown" ? 1 : -1;
  const next = nodeIds[Math.min(nodeIds.length - 1, Math.max(0, index + delta))];
  return next ?? null;
}

function edgeFocusId(key: string, nodeIds: readonly string[]): string | null {
  return key === "Home" ? (nodeIds[0] ?? null) : (nodeIds.at(-1) ?? null);
}

function boolAttr(value: boolean): string {
  return value ? "true" : "false";
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

function liveSelectionLayers(layers: readonly OveHighlightLayer[]): {
  readonly additionalSelectionLayers?: readonly OveHighlightLayer[];
} {
  return layers.length === 0 ? {} : { additionalSelectionLayers: layers };
}

function initialFocusIdFor(
  selectedId: string | null,
  nodeIds: readonly string[],
  currentNodeId: string,
): string | null {
  if (selectedId !== null && nodeIds.includes(selectedId)) return selectedId;
  if (nodeIds.includes(currentNodeId)) return currentNodeId;
  return nodeIds[0] ?? null;
}

function effectiveFocus(
  focusId: string | null,
  initialFocusId: string | null,
  nodeIds: readonly string[],
): string | null {
  return focusId !== null && nodeIds.includes(focusId) ? focusId : initialFocusId;
}

interface EdgeRoute {
  readonly parentId: string;
  readonly childId: string;
  readonly inputIndex: number;
  readonly parentX: number;
  readonly childX: number;
  readonly parentTop: number;
  readonly childBottom: number;
  readonly busY: number;
  readonly captionMode: "side" | "below";
  readonly laneX: number | null;
}

function stackedLaneX(child: NodeBox, width: number): number {
  const preferred = child.left > 16 ? child.left - 6 : child.left + child.width + 6;
  return Math.min(width - 4, Math.max(4, preferred));
}

function edgeRoutes(
  model: ReturnType<typeof buildHistoryGraphModel>,
  geometry: GraphGeometry,
): readonly EdgeRoute[] {
  const routes: EdgeRoute[] = [];
  for (const edge of model.edges) {
    const parent = geometry.boxes.get(edge.parentId);
    const child = geometry.boxes.get(edge.childId);
    if (parent === undefined || child === undefined) continue;
    const below = child.captionMode === "below";
    // Route the horizontal bus through the next row's gap. A short linear
    // frame centers within its row, so the child map's own bottom edge can sit
    // above a sibling caption; the row bottom is the last content edge.
    const busBase = child.top + child.height;
    const gapCeiling = below ? parent.mapTop : parent.top;
    const gap = gapCeiling - busBase;
    const busY = busBase + Math.max(6, gap / 2);
    routes.push({
      parentId: edge.parentId,
      childId: edge.childId,
      inputIndex: edge.inputIndex,
      parentX: parent.mapCenterX,
      childX: child.mapCenterX,
      parentTop: parent.mapTop,
      childBottom: child.mapBottom,
      busY,
      captionMode: child.captionMode,
      laneX: below ? stackedLaneX(child, geometry.width) : null,
    });
  }
  return routes;
}

function connectorPath(route: EdgeRoute): string {
  const arrowBaseY = route.childBottom + ARROW_BASE_OFFSET;
  if (route.laneX !== null) {
    return `M ${route.parentX} ${route.parentTop} V ${route.busY} H ${route.laneX} V ${arrowBaseY} H ${route.childX}`;
  }
  if (Math.abs(route.parentX - route.childX) < 0.5) {
    return `M ${route.parentX} ${route.parentTop} V ${arrowBaseY}`;
  }
  const busY = Math.max(route.busY, arrowBaseY);
  return `M ${route.parentX} ${route.parentTop} V ${busY} H ${route.childX} V ${arrowBaseY}`;
}

function nodeBoxStyle(box: NodeBox, isSelected: boolean): CSSProperties {
  const side = box.captionMode === "side";
  return {
    position: "absolute",
    left: `${String(box.left)}px`,
    top: `${String(box.top)}px`,
    width: `${String(box.width)}px`,
    height: `${String(box.height)}px`,
    padding: 0,
    gap: side ? "4px" : `${String(STACK_CAPTION_GAP)}px`,
    borderColor: isSelected ? "var(--og-color-accent)" : "transparent",
    boxShadow: isSelected ? "0 0 0 2px var(--og-color-accent)" : "none",
    background: "transparent",
    zIndex: 1,
    display: "flex",
    flexDirection: side ? (box.captionOnLeft ? "row-reverse" : "row") : "column",
    alignItems: side ? "center" : "stretch",
    justifyContent: side ? "flex-start" : "flex-end",
    minWidth: 0,
    boxSizing: "border-box",
  };
}

function NodeMap({
  node,
  isCurrent,
  document,
  selectionLayers,
  mapHeight,
  fitToken,
  deferred,
  onLinearFrameHeight,
}: {
  readonly node: HistoryGraphNode;
  readonly isCurrent: boolean;
  readonly document: MoleculeDocument;
  readonly selectionLayers: readonly OveHighlightLayer[];
  readonly mapHeight: number;
  readonly fitToken: number;
  readonly deferred: boolean;
  readonly onLinearFrameHeight: (height: number) => void;
}): JSX.Element {
  if (isCurrent) {
    return (
      <StaticMapPreview
        key={fitToken}
        document={document}
        label={document.name}
        testId="history-product-map"
        height={mapHeight}
        fitToken={fitToken}
        className="history-graph__preview"
        hideLabel
        fullOuterAnnotationLabels
        annotationLabelVisibility={HIDDEN_ANNOTATION_LABELS}
        shrinkLinearToContent
        declutterLinearAxis
        onLinearFrameHeight={onLinearFrameHeight}
        {...liveSelectionLayers(selectionLayers)}
      />
    );
  }
  if (!node.resolvable || node.outputSnapshot === null) {
    return (
      <p
        className="history-graph__refusal"
        data-testid="history-node-unresolved"
        data-refusal-code={node.unresolvedReason}
        style={{ margin: 0, padding: "var(--og-space-2)", fontSize: "var(--og-font-size-xs)" }}
      >
        This event's output cannot be drawn: {refusalText(node)}
      </p>
    );
  }
  if (deferred) {
    return (
      <div data-testid="history-node-map" data-event-id={node.event.id} data-map-deferred="true">
        <p
          className="history-graph__deferred"
          data-testid="history-map-deferred"
          data-event-id={node.event.id}
          style={{ margin: 0, padding: "var(--og-space-2)", fontSize: "var(--og-font-size-xs)" }}
        >
          Map deferred to keep this large History responsive.
        </p>
      </div>
    );
  }
  return (
    <StaticMapPreview
      key={fitToken}
      document={node.outputSnapshot}
      label={node.outputSnapshot.name}
      testId="history-node-map"
      height={mapHeight}
      fitToken={fitToken}
      className="history-graph__preview"
      hideLabel
      fullOuterAnnotationLabels
      annotationLabelVisibility={HIDDEN_ANNOTATION_LABELS}
      shrinkLinearToContent
      declutterLinearAxis
      onLinearFrameHeight={onLinearFrameHeight}
      {...liveSelectionLayers(selectionLayers)}
    />
  );
}

function MapCalloutList({
  callouts,
  width,
  compact,
}: {
  readonly callouts: readonly HistoryMapCallout[];
  readonly width: number;
  readonly compact: boolean;
}): JSX.Element | null {
  if (callouts.length === 0) return null;
  const fontSize = compact ? "8.5px" : width < 135 ? "9.5px" : "10.5px";
  const showSwatch = width >= 125;
  return (
    <ul
      className="history-graph__callouts"
      data-testid="history-map-callouts"
      aria-label="Map annotations"
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: compact ? "0 4px" : "1px 5px",
        width: "100%",
        minWidth: 0,
        margin: 0,
        padding: 0,
        listStyle: "none",
        fontSize,
        lineHeight: compact ? 1 : 1.08,
      }}
    >
      {callouts.map((callout) => (
        <li
          key={callout.id}
          data-callout-kind={callout.kind}
          data-callout-label={callout.label}
          title={callout.title}
          style={{
            display: "inline-flex",
            alignItems: "flex-start",
            gap: showSwatch ? "2px" : 0,
            maxWidth: "100%",
            minWidth: 0,
          }}
        >
          {showSwatch ? (
            <span
              aria-hidden="true"
              style={{
                width: "6px",
                height: "6px",
                marginTop: "2px",
                flex: "none",
                borderRadius: "2px",
                background: callout.color ?? "var(--og-color-accent)",
                boxShadow: "inset 0 0 0 1px var(--og-color-border-strong)",
              }}
            />
          ) : null}
          <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{callout.label}</span>
        </li>
      ))}
    </ul>
  );
}

function captionTypography(width: number): {
  readonly compact: boolean;
  readonly labelFont: string;
} {
  if (width < 125) return { compact: true, labelFont: "9px" };
  return {
    compact: false,
    labelFont: width < 135 ? "10px" : "var(--og-font-size-xs)",
  };
}

function MapLabelLine({
  mapName,
  length,
  side,
  labelFont,
  dense,
}: {
  readonly mapName: string;
  readonly length: number | null;
  readonly side: boolean;
  readonly labelFont: string;
  readonly dense: boolean;
}): JSX.Element {
  return (
    <span
      className="static-map-preview__label history-graph__map-label"
      style={{
        display: "flex",
        flexWrap: "wrap",
        justifyContent: side ? "flex-start" : "center",
        gap: "1px 5px",
        fontSize: labelFont,
        lineHeight: dense ? 1.1 : "var(--og-line-height-tight)",
      }}
    >
      <span className="static-map-preview__name" title={mapName}>
        {mapName}
      </span>
      {length === null ? null : (
        <span className="static-map-preview__length">{`${String(length)} bp`}</span>
      )}
    </span>
  );
}

function OperationLine({
  node,
  side,
  labelFont,
  compact,
}: {
  readonly node: HistoryGraphNode;
  readonly side: boolean;
  readonly labelFont: string;
  readonly compact: boolean;
}): JSX.Element {
  return (
    <span
      className="history-graph__header"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: side ? "flex-start" : "center",
        gap: "1px 4px",
        fontSize: labelFont,
      }}
    >
      <span
        className="history-graph__operation"
        data-testid="history-operation"
        style={compact ? { fontSize: "8.5px", padding: "0 3px" } : undefined}
      >
        {node.operationLabel}
      </span>
      <span className="history-graph__label" data-testid="history-label">
        {node.event.operation.label}
      </span>
    </span>
  );
}

function ParamsLine({
  node,
  visible,
  compact,
}: {
  readonly node: HistoryGraphNode;
  readonly visible: boolean;
  readonly compact: boolean;
}): JSX.Element | null {
  if (node.parameterSummary.length === 0) return null;
  return (
    <span
      className={visible ? "history-graph__params" : "history-graph__params visually-hidden"}
      data-testid="history-operation-params"
      style={{
        color: "var(--og-color-text-muted)",
        fontSize: compact ? "9px" : "var(--og-font-size-xs)",
      }}
    >
      {node.parameterSummary.join(" · ")}
    </span>
  );
}

function NodeCaption({
  node,
  isCurrent,
  mapName,
  length,
  mode,
  width,
  callouts,
  forceCompact,
  onCaptionSize,
}: {
  readonly node: HistoryGraphNode;
  readonly isCurrent: boolean;
  readonly mapName: string;
  readonly length: number | null;
  readonly mode: "side" | "below";
  readonly width: number;
  readonly callouts: readonly HistoryMapCallout[];
  readonly forceCompact: boolean;
  readonly onCaptionSize: (id: string, compact: boolean, width: number, height: number) => void;
}): JSX.Element {
  const side = mode === "side";
  const baseTypography = captionTypography(width);
  const compact = forceCompact || baseTypography.compact;
  const labelFont = compact ? "9px" : baseTypography.labelFont;
  // Compact captions already use the smaller type size; keeping the dense
  // line height on them prevents narrow side captions from growing past the
  // row reservation on wider system fonts.
  const dense = compact;
  const captionRef = useRef<HTMLDivElement>(null);
  const onCaptionSizeRef = useRef(onCaptionSize);
  onCaptionSizeRef.current = onCaptionSize;
  useLayoutEffect(() => {
    const element = captionRef.current;
    if (element === null) return undefined;
    const report = (): void => {
      // The pannable canvas scales its subtree, so the viewport rect is in
      // visual pixels. Divide out that scale so row heights are reserved in
      // content coordinates.
      const rect = element.getBoundingClientRect();
      const layoutWidth = element.offsetWidth;
      const height =
        layoutWidth > 0 && rect.width > 0 ? (rect.height * layoutWidth) / rect.width : rect.height;
      if (height > 0) onCaptionSizeRef.current(node.event.id, compact, width, height);
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [compact, node.event.id, side, width]);
  return (
    <div
      ref={captionRef}
      className="history-graph__operation-panel"
      data-testid="history-operation-panel"
      data-caption-mode={mode}
      style={{
        width: `${String(width)}px`,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: side ? "flex-start" : "center",
        justifyContent: "flex-end",
        gap: compact ? 0 : "1px",
        textAlign: side ? "left" : "center",
        fontSize: compact ? "9px" : "var(--og-font-size-xs)",
        lineHeight: dense ? 1.1 : "var(--og-line-height-tight)",
        overflowWrap: "anywhere",
      }}
    >
      <MapLabelLine
        mapName={mapName}
        length={length}
        side={side}
        labelFont={labelFont}
        dense={dense}
      />
      <MapCalloutList callouts={callouts} width={width} compact={compact} />
      <OperationLine node={node} side={side} labelFont={labelFont} compact={compact} />
      <ParamsLine node={node} visible={side && !compact} compact={compact} />
      <span className="history-graph__meta visually-hidden" data-testid="history-revision">
        revision {String(node.event.revision)}
      </span>
      <span className="history-graph__meta visually-hidden" data-testid="history-author">
        {node.event.author}
      </span>
      <span className="history-graph__meta visually-hidden" data-testid="history-timestamp">
        {node.event.timestamp}
      </span>
      {isCurrent ? (
        <span className="history-graph__current visually-hidden" data-testid="history-current-note">
          The current state is the product map above.
        </span>
      ) : null}
    </div>
  );
}

function selectionLayersForNode(
  id: string,
  isCurrent: boolean,
  selectedNode: HistoryGraphNode | undefined,
  liveLayers: readonly OveHighlightLayer[],
  productLayers: readonly OveHighlightLayer[],
  ancestorLayers: readonly OveHighlightLayer[],
): readonly OveHighlightLayer[] {
  if (id === selectedNode?.event.id) {
    return isCurrent ? liveLayers : productLayers;
  }
  return id === selectedNode?.ancestorEventId ? ancestorLayers : EMPTY_HIGHLIGHT_LAYERS;
}

interface HistoryEventNodeProps {
  readonly node: HistoryGraphNode;
  readonly index: number;
  readonly isCurrent: boolean;
  readonly isSelected: boolean;
  readonly mapDeferred: boolean;
  readonly tabbable: boolean;
  readonly box: NodeBox;
  readonly document: MoleculeDocument;
  readonly selectionLayers: readonly OveHighlightLayer[];
  readonly registerRef: (id: string, element: HTMLLIElement | null) => void;
  readonly onFocusNode: (id: string, reveal: boolean) => void;
  readonly onSelectNode: (id: string) => void;
  readonly onNodeKey: (event: KeyboardEvent<HTMLLIElement>, node: HistoryGraphNode) => void;
  readonly onLinearFrameHeight: (id: string, height: number) => void;
  readonly forceCompact: boolean;
  readonly onCaptionSize: (id: string, compact: boolean, width: number, height: number) => void;
}

const HistoryEventNode = memo(function HistoryEventNode({
  node,
  index,
  isCurrent,
  isSelected,
  mapDeferred,
  tabbable,
  box,
  document,
  selectionLayers,
  registerRef,
  onFocusNode,
  onSelectNode,
  onNodeKey,
  onLinearFrameHeight,
  forceCompact,
  onCaptionSize,
}: HistoryEventNodeProps): JSX.Element {
  const id = node.event.id;
  const mapDocument = isCurrent ? document : node.outputSnapshot;
  // Primer and feature callouts come from the event-time recorded snapshot,
  // never the live document, so an inspection cannot borrow current data.
  const callouts = node.outputSnapshot === null ? [] : historyMapCallouts(node.outputSnapshot);
  const mapWrapperStyle: CSSProperties = {
    width: `${String(box.mapWidth)}px`,
    height: `${String(box.mapHeight)}px`,
    flex: "none",
    minWidth: 0,
    position: "relative",
    overflow: "visible",
  };
  const captionStyle: CSSProperties =
    box.captionMode === "side"
      ? { marginLeft: 0, marginRight: 0 }
      : {
          height: `${String(box.captionHeight)}px`,
          flex: "none",
        };
  return (
    <NodeFragment index={index}>
      <li
        ref={(element) => {
          registerRef(id, element);
        }}
        className={
          isCurrent ? "history-graph__node history-graph__node--current" : "history-graph__node"
        }
        style={nodeBoxStyle(box, isSelected)}
        role="treeitem"
        aria-level={node.depth + 1}
        aria-selected={isSelected}
        tabIndex={tabbable ? 0 : -1}
        data-testid="history-event"
        data-event-id={id}
        data-row={String(node.row)}
        data-column={String(node.column)}
        data-caption-mode={box.captionMode}
        data-resolvable={boolAttr(node.resolvable)}
        data-current={boolAttr(isCurrent)}
        onFocus={(event) => {
          onFocusNode(id, event.currentTarget.matches(":focus-visible"));
        }}
        onClick={() => {
          onSelectNode(id);
        }}
        onKeyDown={(event) => {
          onNodeKey(event, node);
        }}
      >
        <div className="history-graph__map" style={mapWrapperStyle}>
          <NodeMap
            node={node}
            isCurrent={isCurrent}
            document={document}
            selectionLayers={selectionLayers}
            mapHeight={box.mapHeight}
            fitToken={Math.round(box.mapWidth)}
            deferred={mapDeferred}
            onLinearFrameHeight={(frameHeight) => {
              onLinearFrameHeight(id, frameHeight);
            }}
          />
        </div>
        <div style={captionStyle}>
          <NodeCaption
            node={node}
            isCurrent={isCurrent}
            mapName={mapDocument?.name ?? node.event.operation.label}
            length={mapDocument === null ? null : mapDocument.residues.length}
            mode={box.captionMode}
            width={box.captionWidth}
            callouts={callouts}
            forceCompact={forceCompact}
            onCaptionSize={onCaptionSize}
          />
        </div>
      </li>
    </NodeFragment>
  );
});

function useStableRootTop(rootRef: RefObject<HTMLDivElement | null>, enabled: boolean): number {
  const anchorRef = useRef<number | null>(null);
  const [compensation, setCompensation] = useState(0);
  // Reason: the large-graph contribution legend above this view changes height
  // with the selection; measure every commit so the graph top stays anchored
  // instead of jumping the viewport frame or resizing the pane. Small trees do
  // not need this and must not loop while panes mount or resize.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- sibling layout is measured every commit
  useLayoutEffect(() => {
    if (!enabled) return;
    const root = rootRef.current;
    const body = root?.closest(".view-panel__body") as HTMLElement | null;
    if (root === null || body === null) return;
    const offset =
      root.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    const naturalOffset = offset - compensation;
    const anchor = anchorRef.current;
    if (anchor === null) {
      anchorRef.current = naturalOffset;
      return;
    }
    const desired = Math.max(0, anchor - naturalOffset);
    if (Math.abs(desired - compensation) > 0.5) setCompensation(desired);
  });
  return enabled ? compensation : 0;
}

function rootStyle(
  pannable: boolean,
  viewportWidth: number,
  rootTopCompensation: number,
): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "2px 8px 6px",
    marginTop: rootTopCompensation === 0 ? undefined : `${String(rootTopCompensation)}px`,
    minWidth: 0,
    maxWidth: rootMaxWidth(pannable, viewportWidth),
    backgroundImage: "none",
  };
}

function selectionOverlaySlotStyle(
  primerInspection: HistoryPrimerInspectionResult | null | undefined,
  reserveHeight: boolean,
): CSSProperties {
  const style: CSSProperties = {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-start",
    alignContent: "flex-start",
    gap: "2px 8px",
    minWidth: 0,
  };
  if (!reserveHeight) return style;
  const hasPrimerInspection = primerInspection !== undefined && primerInspection !== null;
  return {
    ...style,
    height: hasPrimerInspection ? undefined : `${String(SELECTION_OVERLAY_RESERVED_HEIGHT)}px`,
    minHeight: `${String(SELECTION_OVERLAY_RESERVED_HEIGHT)}px`,
  };
}

function shouldReserveSelectionOverlaySlot(
  largeGraph: boolean,
  selectedNode: HistoryGraphNode | undefined,
  primerInspection: HistoryPrimerInspectionResult | null | undefined,
): boolean {
  if (largeGraph || selectedNode !== undefined) return true;
  return primerInspection !== undefined && primerInspection !== null;
}

function useViewportArea(rootRef: RefObject<HTMLDivElement | null>): ViewportArea {
  const [area, setArea] = useState<ViewportArea>({ width: 0, height: 0 });
  const scrollbarReserveRef = useRef(0);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const body = root?.closest(".view-panel__body") as HTMLElement | null;
    if (root === null || body === null) return undefined;
    const update = (): void => {
      const bodyRect = body.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      const frame = root.querySelector<HTMLElement>(".history-graph__viewport");
      const topInBody = rootRect.top - bodyRect.top + body.scrollTop;
      // Everything above the frame (heading, warning, selection overlays)
      // consumes pane height; measure the frame offset so wrapped action rows
      // and primer panels shrink the viewport instead of overflowing the body.
      const frameTop = frame === null ? 0 : frame.getBoundingClientRect().top - rootRect.top;
      const bottomPadding = Number.parseFloat(getComputedStyle(root).paddingBottom) || 0;
      const width = Math.max(180, body.clientWidth - 16);
      // The History contribution legend can toggle a horizontal scrollbar as
      // the selection changes; keep the viewport area stable instead of
      // resizing the frame when that transient scrollbar appears or leaves.
      const scrollbarThickness = Math.max(0, bodyRect.height - body.clientHeight);
      scrollbarReserveRef.current = Math.max(scrollbarReserveRef.current, scrollbarThickness);
      const stableBodyHeight = bodyRect.height - scrollbarReserveRef.current;
      const height = Math.max(140, stableBodyHeight - topInBody - frameTop - bottomPadding - 2);
      setArea((current) =>
        Math.abs(current.width - width) < 1 && Math.abs(current.height - height) < 1
          ? current
          : { width, height },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(body);
    observer.observe(root);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [rootRef]);
  return area;
}

interface ViewportDrag {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly startViewport: HistoryViewport;
  moved: boolean;
}

function resolveHistoryViewport(args: {
  readonly pannable: boolean;
  readonly storedViewport: HistoryViewport | null;
  readonly contentSize: HistoryViewportSize;
  readonly pane: HistoryViewportSize;
  readonly productCenterX: number | undefined;
}): HistoryViewport {
  if (!args.pannable) return HISTORY_IDENTITY_VIEWPORT;
  const initial = initialHistoryViewport(args.contentSize, args.pane, args.productCenterX);
  return clampHistoryViewport(args.storedViewport ?? initial, args.contentSize, args.pane);
}

function selectedHistoryId(selected: EntityRef | null): string | null {
  return selected?.kind === "history" ? selected.id : null;
}

function liveHighlightLayers(
  matchesLive: boolean,
  productLayers: readonly OveHighlightLayer[],
): readonly OveHighlightLayer[] {
  return matchesLive ? productLayers : EMPTY_HIGHLIGHT_LAYERS;
}

function viewportWidthFor(
  pannable: boolean,
  pane: HistoryViewportSize,
  content: HistoryViewportSize,
): number {
  return pannable ? pane.width : content.width;
}

function viewportHeightFor(
  pannable: boolean,
  pane: HistoryViewportSize,
  content: HistoryViewportSize,
): number {
  return pannable ? pane.height : content.height;
}

function nodeBoxRect(
  box: ReturnType<ReturnType<typeof graphGeometry>["boxes"]["get"]>,
): HistoryContentRect | null {
  return box === undefined
    ? null
    : { left: box.left, top: box.top, width: box.width, height: box.height };
}

function rootMaxWidth(pannable: boolean, width: number): string {
  // The root border box includes its horizontal padding, so constrain it to
  // the viewport width plus that padding to keep the frame inside the body.
  return pannable ? `${String(width + 16)}px` : "none";
}

function useHistoryGraphViewport(args: {
  readonly pannable: boolean;
  readonly contentSize: HistoryViewportSize;
  readonly pane: HistoryViewportSize;
  readonly productCenterX: number | undefined;
  readonly storedViewport: HistoryViewport | null | undefined;
  readonly onViewportChange: ((viewport: HistoryViewport) => void) | undefined;
}): {
  readonly viewport: HistoryViewport;
  readonly zoomBy: (factor: number) => void;
  readonly fitEntireHistory: () => void;
  readonly revealNode: (node: HistoryContentRect | null) => void;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onClickCapture: (event: ReactMouseEvent<HTMLDivElement>) => void;
  readonly frameRef: RefObject<HTMLDivElement>;
} {
  const dragRef = useRef<ViewportDrag | null>(null);
  const suppressClickRef = useRef(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const wheelHandlerRef = useRef<(event: WheelEvent) => void>(() => undefined);
  const [internalViewport, setInternalViewport] = useState<HistoryViewport | null>(null);
  const externalViewport = args.storedViewport;
  const viewport = resolveHistoryViewport({
    pannable: args.pannable,
    storedViewport: externalViewport === undefined ? internalViewport : externalViewport,
    contentSize: args.contentSize,
    pane: args.pane,
    productCenterX: args.productCenterX,
  });

  const commit = (next: HistoryViewport): void => {
    const clamped = clampHistoryViewport(next, args.contentSize, args.pane);
    if (historyViewportsEqual(clamped, viewport)) return;
    if (externalViewport === undefined) setInternalViewport(clamped);
    if (args.onViewportChange !== undefined) args.onViewportChange(clamped);
  };

  const zoomBy = (factor: number): void => {
    commit(
      zoomHistoryViewport(
        viewport,
        factor,
        { x: args.pane.width / 2, y: args.pane.height / 2 },
        args.contentSize,
        args.pane,
      ),
    );
  };

  const fitEntireHistory = (): void => {
    commit(fitHistoryViewport(args.contentSize, args.pane));
  };

  const revealNode = (node: HistoryContentRect | null): void => {
    if (!args.pannable || node === null) return;
    commit(revealHistoryNodeInViewport(viewport, node, args.contentSize, args.pane));
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!args.pannable || event.button !== 0) return;
    const target = event.target;
    if (target instanceof Element && target.closest("button") !== null) return;
    suppressClickRef.current = false;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startViewport: viewport,
      moved: false,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.abs(deltaX) < 4 && Math.abs(deltaY) < 4) return;
      drag.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
    commit(panHistoryViewport(drag.startViewport, deltaX, deltaY, args.contentSize, args.pane));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!suppressClickRef.current) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const handleWheel = (event: WheelEvent): void => {
    if (!args.pannable) return;
    event.preventDefault();
    const frame = frameRef.current;
    if (frame === null) return;
    if (event.ctrlKey || event.metaKey) {
      const rect = frame.getBoundingClientRect();
      const factor = event.deltaY < 0 ? HISTORY_ZOOM_STEP : 1 / HISTORY_ZOOM_STEP;
      commit(
        zoomHistoryViewport(
          viewport,
          factor,
          { x: event.clientX - rect.left, y: event.clientY - rect.top },
          args.contentSize,
          args.pane,
        ),
      );
      return;
    }
    commit(panHistoryViewport(viewport, -event.deltaX, -event.deltaY, args.contentSize, args.pane));
  };
  wheelHandlerRef.current = handleWheel;

  // Reason: React's delegated wheel listener is passive, so preventDefault in
  // that handler is ignored (and warns); the graph must cancel native scrolling
  // and browser zoom while panning or zooming the viewport.
  useEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return undefined;
    const listener = (event: WheelEvent): void => {
      wheelHandlerRef.current(event);
    };
    frame.addEventListener("wheel", listener, { passive: false });
    return () => {
      frame.removeEventListener("wheel", listener);
    };
  }, []);

  return {
    viewport,
    zoomBy,
    fitEntireHistory,
    revealNode,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onClickCapture,
    frameRef,
  };
}

function HistoryViewportControls({
  viewport,
  minZoom,
  onZoomBy,
  onFit,
}: {
  readonly viewport: HistoryViewport;
  readonly minZoom: number;
  readonly onZoomBy: (factor: number) => void;
  readonly onFit: () => void;
}): JSX.Element {
  return (
    <div
      className="history-graph__viewport-controls"
      role="group"
      aria-label="History viewport controls"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "4px",
        flexWrap: "wrap",
      }}
    >
      <button
        type="button"
        data-testid="history-zoom-out"
        aria-label="Zoom out"
        title="Zoom out"
        disabled={viewport.zoom <= minZoom}
        onClick={() => {
          onZoomBy(1 / HISTORY_ZOOM_STEP);
        }}
        style={{
          padding: "0 6px",
          fontSize: "var(--og-font-size-xs)",
          lineHeight: "18px",
        }}
      >
        −
      </button>
      <span
        data-testid="history-zoom-level"
        aria-live="polite"
        style={{ fontSize: "var(--og-font-size-xs)", fontVariantNumeric: "tabular-nums" }}
      >
        {Math.round(viewport.zoom * 100)}%
      </span>
      <button
        type="button"
        data-testid="history-zoom-in"
        aria-label="Zoom in"
        title="Zoom in"
        disabled={viewport.zoom >= HISTORY_MAX_ZOOM}
        onClick={() => {
          onZoomBy(HISTORY_ZOOM_STEP);
        }}
        style={{
          padding: "0 6px",
          fontSize: "var(--og-font-size-xs)",
          lineHeight: "18px",
        }}
      >
        +
      </button>
      <button
        type="button"
        data-testid="history-fit-history"
        onClick={onFit}
        style={{
          padding: "0 6px",
          fontSize: "var(--og-font-size-xs)",
          lineHeight: "18px",
        }}
      >
        Fit Entire History
      </button>
    </div>
  );
}

function HistoryGraphHeader({
  nodeCount,
  pannable,
  viewport,
  minZoom,
  onZoomBy,
  onFit,
}: {
  readonly nodeCount: number;
  readonly pannable: boolean;
  readonly viewport: HistoryViewport;
  readonly minZoom: number;
  readonly onZoomBy: (factor: number) => void;
  readonly onFit: () => void;
}): JSX.Element {
  return (
    <div
      className="view-panel__table-heading"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "2px 8px",
        minHeight: "20px",
      }}
    >
      <p
        className="view-panel__summary"
        data-testid="history-event-count"
        style={{ margin: 0, maxWidth: "none", fontSize: "var(--og-font-size-sm)" }}
      >
        {String(nodeCount)} recorded {eventCountText(nodeCount)}
      </p>
      {pannable ? (
        <HistoryViewportControls
          viewport={viewport}
          minZoom={minZoom}
          onZoomBy={onZoomBy}
          onFit={onFit}
        />
      ) : null}
    </div>
  );
}

function HistoryGraphWarning({ connected }: { readonly connected: boolean }): JSX.Element | null {
  if (connected) return null;
  return (
    <p className="history-graph__warning" data-testid="history-graph-warning" style={{ margin: 0 }}>
      The graph has more than one root event; all recorded branches are shown.
    </p>
  );
}

function outputStateLabel(history: HistoryGraph, stateId: string): string {
  const state = history.states.find((candidate) => candidate.stateId === stateId);
  if (state === undefined) return `Missing state · ${stateId}`;
  if (state.kind === "transform") {
    return `Transform · rev ${String(state.revision)} · ${stateId}`;
  }
  if (state.availability === "available") {
    return `${state.document.name} · rev ${String(state.revision)} · ${stateId}`;
  }
  return `Unavailable snapshot · rev ${String(state.revision)} · ${stateId}`;
}

function OutputStateSelector({
  history,
  stateIds,
  selectedStateId,
  onSelect,
}: {
  readonly history: HistoryGraph;
  readonly stateIds: readonly string[];
  readonly selectedStateId: string | null;
  readonly onSelect: (stateId: string | null) => void;
}): JSX.Element {
  return (
    <label
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "4px",
        fontSize: "var(--og-font-size-xs)",
      }}
    >
      <span>Output state:</span>
      <select
        data-testid="history-output-state-selector"
        aria-label="Output state"
        value={selectedStateId ?? ""}
        onChange={(event) => {
          const value = event.currentTarget.value;
          onSelect(value === "" ? null : value);
        }}
        style={{ ...HISTORY_ACTION_STYLE, minWidth: 0, maxWidth: "100%" }}
      >
        <option value="">Select output state</option>
        {stateIds.map((stateId) => (
          <option
            key={stateId}
            value={stateId}
            data-state-id={stateId}
            data-testid="history-output-state-option"
          >
            {outputStateLabel(history, stateId)}
          </option>
        ))}
      </select>
    </label>
  );
}

function ancestorActionTitle(
  isCurrent: boolean,
  selectedOutputStateId: string | null,
  label: string,
): string {
  if (selectedOutputStateId === null) return "Select an output state first";
  return isCurrent
    ? `Open the current state ${label} as an independent unsaved document`
    : `Open ancestor ${label} as an independent unsaved document`;
}

function primersForOutputState(
  history: HistoryGraph,
  selectedOutputStateId: string | null,
): MoleculeDocument["primers"] {
  if (selectedOutputStateId === null) return [];
  const selectedState = history.states.find((state) => state.stateId === selectedOutputStateId);
  return selectedState?.kind === "snapshot" && selectedState.availability === "available"
    ? selectedState.document.primers
    : [];
}

function HistoryOpenAncestorButton({
  event,
  history,
  isCurrent,
  selectedOutputStateId,
  onOpenAncestor,
}: {
  readonly event: HistoryEvent;
  readonly history: HistoryGraph;
  readonly isCurrent: boolean;
  readonly selectedOutputStateId: string | null;
  readonly onOpenAncestor: (request: HistoryAncestorOpenRequest) => void;
}): JSX.Element {
  const selectedState =
    selectedOutputStateId === null
      ? undefined
      : history.states.find((state) => state.stateId === selectedOutputStateId);
  const canOpenSelectedState =
    selectedState?.kind === "snapshot" && selectedState.availability === "available";
  return (
    <button
      type="button"
      data-testid="history-open-ancestor"
      data-event-id={event.id}
      title={
        selectedOutputStateId === null
          ? "Select an output state first"
          : canOpenSelectedState
            ? ancestorActionTitle(isCurrent, selectedOutputStateId, event.operation.label)
            : "This History snapshot is unavailable and cannot be recovered"
      }
      disabled={!canOpenSelectedState}
      style={HISTORY_ACTION_STYLE}
      onClick={() => {
        if (selectedOutputStateId === null || !canOpenSelectedState) return;
        onOpenAncestor({ eventId: event.id, stateId: selectedOutputStateId });
      }}
    >
      {isCurrent ? "Open snapshot" : "Open ancestor"}
    </button>
  );
}

function HistoryPrimerLinks({
  event,
  selectedOutputStateId,
  primers,
  onOpenPrimer,
}: {
  readonly event: HistoryEvent;
  readonly selectedOutputStateId: string | null;
  readonly primers: MoleculeDocument["primers"];
  readonly onOpenPrimer: (request: HistoryPrimerOpenRequest) => void;
}): JSX.Element {
  return (
    <>
      <span>Recorded primers:</span>
      {primers.map((primer) => {
        const label = primer.name.trim().length > 0 ? primer.name.trim() : primer.id;
        return (
          <button
            key={primer.id}
            type="button"
            data-testid="history-primer-link"
            data-primer-id={primer.id}
            title={`Inspect recorded primer ${label}`}
            style={HISTORY_ACTION_STYLE}
            onClick={() => {
              if (selectedOutputStateId === null) return;
              onOpenPrimer({
                eventId: event.id,
                primerId: primer.id,
                stateId: selectedOutputStateId,
              });
            }}
          >
            {label}
          </button>
        );
      })}
    </>
  );
}

interface SnapshotProvenanceDisclosure {
  readonly inheritedMethylation: boolean;
  readonly syntheticCookieFields: readonly string[];
}

const SNAPSHOT_COOKIE_FIELDS = [
  { key: "fileType", label: "file type" },
  { key: "exportVersion", label: "export version" },
  { key: "importVersion", label: "import version" },
] as const;

function jsonRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function selectedAvailableOutputDocument(
  history: HistoryGraph,
  event: HistoryEvent,
  selectedOutputStateId: string | null,
): MoleculeDocument | null {
  if (selectedOutputStateId === null) return null;
  if (!event.outputStateIds.includes(selectedOutputStateId)) return null;
  const state = history.states.find((candidate) => candidate.stateId === selectedOutputStateId);
  if (state === undefined || state.kind !== "snapshot" || state.availability !== "available") {
    return null;
  }
  return state.document;
}

function snapshotProvenanceDisclosure(
  outputDocument: MoleculeDocument | null,
): SnapshotProvenanceDisclosure | null {
  if (outputDocument === null) return null;
  const metadata = jsonRecord(outputDocument.metadata);
  if (metadata === null) return null;
  const snapgene = jsonRecord(metadata["snapgene"]);
  const provenance = jsonRecord(snapgene?.["snapshotProvenance"]);
  if (provenance === null) return null;
  const inheritedMethylation = provenance["methylation"] === "inherited-current-document";
  const cookie = jsonRecord(provenance["cookie"]);
  const syntheticCookieFields =
    cookie === null
      ? []
      : SNAPSHOT_COOKIE_FIELDS.flatMap((field) =>
          cookie[field.key] === "synthetic-default" ? [field.label] : [],
        );
  if (!inheritedMethylation && syntheticCookieFields.length === 0) return null;
  return { inheritedMethylation, syntheticCookieFields };
}

function listText(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
}

function snapshotProvenanceMessage(disclosure: SnapshotProvenanceDisclosure): string {
  const messages: string[] = [];
  if (disclosure.inheritedMethylation) {
    messages.push(
      "Methylation flags were inherited from the current document because this snapshot has no recorded flags of its own. The historical methylation flags are unknown.",
    );
  }
  if (disclosure.syntheticCookieFields.length > 0) {
    messages.push(
      `Snapshot header values for ${listText(disclosure.syntheticCookieFields)} are defaults filled in because the original header metadata was missing or invalid. The original header values are unknown.`,
    );
  }
  return messages.join(" ");
}

function SnapshotProvenanceNotice({
  disclosure,
}: {
  readonly disclosure: SnapshotProvenanceDisclosure;
}): JSX.Element {
  return (
    <p
      className="history-graph__provenance-note"
      role="note"
      data-testid="history-snapshot-provenance"
      style={{
        margin: 0,
        flexBasis: "100%",
        color: "var(--og-color-text-muted)",
        fontSize: "var(--og-font-size-xs)",
        lineHeight: 1.15,
      }}
    >
      {snapshotProvenanceMessage(disclosure)}
    </p>
  );
}

export function HistoryEventActions({
  event,
  history,
  isCurrent,
  selectedOutputStateId,
  onSelectOutputState,
  onOpenAncestor,
  onOpenPrimer,
}: {
  readonly event: HistoryEvent;
  readonly history: HistoryGraph;
  readonly isCurrent: boolean;
  readonly selectedOutputStateId: string | null;
  readonly onSelectOutputState?: ((stateId: string | null) => void) | undefined;
  readonly onOpenAncestor?: ((request: HistoryAncestorOpenRequest) => void) | undefined;
  readonly onOpenPrimer?: ((request: HistoryPrimerOpenRequest) => void) | undefined;
}): JSX.Element | null {
  if (onOpenAncestor === undefined && onOpenPrimer === undefined) return null;
  const selectionRequired = !isCurrent && event.outputStateIds.length > 1;
  const primers = primersForOutputState(history, selectedOutputStateId);
  const provenanceDisclosure = snapshotProvenanceDisclosure(
    selectedAvailableOutputDocument(history, event, selectedOutputStateId),
  );
  return (
    <div
      role="group"
      aria-label="Selected History event actions"
      data-testid="history-event-actions"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "2px 4px",
        fontSize: "var(--og-font-size-xs)",
        lineHeight: 1.15,
      }}
    >
      {selectionRequired && onSelectOutputState !== undefined ? (
        <OutputStateSelector
          history={history}
          stateIds={event.outputStateIds}
          selectedStateId={selectedOutputStateId}
          onSelect={onSelectOutputState}
        />
      ) : null}
      {provenanceDisclosure === null ? null : (
        <SnapshotProvenanceNotice disclosure={provenanceDisclosure} />
      )}
      {onOpenAncestor === undefined ? null : (
        <HistoryOpenAncestorButton
          event={event}
          history={history}
          isCurrent={isCurrent}
          selectedOutputStateId={selectedOutputStateId}
          onOpenAncestor={onOpenAncestor}
        />
      )}
      {onOpenPrimer === undefined || primers.length === 0 ? null : (
        <HistoryPrimerLinks
          event={event}
          selectedOutputStateId={selectedOutputStateId}
          primers={primers}
          onOpenPrimer={onOpenPrimer}
        />
      )}
    </div>
  );
}

function HistorySelectionOverlays({
  selectedNode,
  history,
  currentNodeId,
  selectedOutputStateId,
  onSelectOutputState,
  onOpenAncestor,
  onOpenPrimer,
  primerInspection,
  onClosePrimerInspection,
}: {
  readonly selectedNode: HistoryGraphNode | undefined;
  readonly history: HistoryGraph;
  readonly currentNodeId: string;
  readonly selectedOutputStateId: string | null;
  readonly onSelectOutputState: (stateId: string | null) => void;
  readonly onOpenAncestor?: ((request: HistoryAncestorOpenRequest) => void) | undefined;
  readonly onOpenPrimer?: ((request: HistoryPrimerOpenRequest) => void) | undefined;
  readonly primerInspection?: HistoryPrimerInspectionResult | null | undefined;
  readonly onClosePrimerInspection?: (() => void) | undefined;
}): JSX.Element {
  return (
    <div
      data-testid="history-selection-overlays"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "2px",
        flex: "1 1 auto",
        minWidth: 0,
      }}
    >
      {selectedNode === undefined ? null : (
        <HistoryEventActions
          event={selectedNode.event}
          history={history}
          isCurrent={selectedNode.event.id === currentNodeId}
          selectedOutputStateId={selectedOutputStateId}
          onSelectOutputState={onSelectOutputState}
          onOpenAncestor={onOpenAncestor}
          onOpenPrimer={onOpenPrimer}
        />
      )}
      {primerInspection === undefined || primerInspection === null ? null : (
        <HistoryPrimerInspectionPanel result={primerInspection} onClose={onClosePrimerInspection} />
      )}
    </div>
  );
}

export function HistoryPrimerInspectionPanel({
  result,
  onClose,
}: {
  readonly result: HistoryPrimerInspectionResult;
  readonly onClose?: (() => void) | undefined;
}): JSX.Element {
  const closeButton =
    onClose === undefined ? null : (
      <button
        type="button"
        data-testid="history-primer-close"
        aria-label="Close primer inspection"
        style={HISTORY_ACTION_STYLE}
        onClick={onClose}
      >
        Close
      </button>
    );
  if (!result.ok) {
    return (
      <section
        className="history-graph__primer-inspection"
        data-testid="history-primer-inspection"
        data-ok="false"
        role="region"
        aria-label="Recorded primer inspection"
        style={{
          padding: "var(--og-space-2)",
          border: "1px dashed var(--og-color-border-strong)",
          borderRadius: "var(--og-radius-md)",
          fontSize: "var(--og-font-size-sm)",
        }}
      >
        <header
          style={{ display: "flex", justifyContent: "space-between", gap: "var(--og-space-2)" }}
        >
          <strong>Recorded primer unavailable</strong>
          {closeButton}
        </header>
        <p role="alert" className="history-graph__refusal" data-testid="history-primer-refusal">
          {result.code}: {result.message}
        </p>
      </section>
    );
  }
  const { primer, document: eventDocument } = result;
  const recording = eventDocument;
  const resolvedBinding = resolvePrimerRowBinding(primer, eventDocument);
  return (
    <section
      className="history-graph__primer-inspection"
      data-testid="history-primer-inspection"
      data-ok="true"
      data-event-id={result.eventId}
      data-state-id={result.stateId}
      data-primer-id={result.primerId}
      role="region"
      aria-label="Recorded primer inspection"
      style={{
        padding: "var(--og-space-2)",
        border: "1px solid var(--og-color-border-subtle)",
        borderRadius: "var(--og-radius-md)",
        background: "var(--og-color-surface-raised)",
        fontSize: "var(--og-font-size-sm)",
      }}
    >
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--og-space-2)",
        }}
      >
        <strong data-testid="history-primer-title">Recorded primer: {primer.name}</strong>
        {closeButton}
      </header>
      <p className="history-graph__meta" data-testid="history-primer-event" style={{ margin: 0 }}>
        Event-time snapshot {result.eventLabel} · {recording.name} ·{" "}
        {String(recording.residues.length)} bp
      </p>
      <dl
        style={{
          display: "grid",
          gridTemplateColumns: "max-content minmax(0, 1fr)",
          gap: "2px var(--og-space-2)",
          margin: "var(--og-space-2) 0 0",
        }}
      >
        <dt>Name</dt>
        <dd data-testid="history-primer-name" style={{ margin: 0 }}>
          {primer.name}
        </dd>
        <dt>Primer ID</dt>
        <dd data-testid="history-primer-id" style={{ margin: 0 }}>
          {primer.id}
        </dd>
        <dt>Sequence</dt>
        <dd data-testid="history-primer-sequence" style={{ margin: 0, overflowWrap: "anywhere" }}>
          {primer.sequence}
        </dd>
        <dt>Notes</dt>
        <dd data-testid="history-primer-notes" style={{ margin: 0 }}>
          {primer.notes}
        </dd>
        <dt>Colour</dt>
        <dd data-testid="history-primer-color" style={{ margin: 0 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
            <ColorSwatch color={primer.color} label={primer.color ?? "not recorded"} />
            <span>{primer.color ?? "not recorded"}</span>
          </span>
        </dd>
        <dt>5′ phosphorylated</dt>
        <dd data-testid="history-primer-phosphorylated" style={{ margin: 0 }}>
          {primer.phosphorylated5Prime ? "yes" : "no"}
        </dd>
        <dt>Added</dt>
        <dd data-testid="history-primer-date" style={{ margin: 0 }}>
          {primer.dateAdded ?? "not recorded"}
        </dd>
        <dt>Binding</dt>
        <dd data-testid="history-primer-binding" style={{ margin: 0 }}>
          {formatPrimerBinding(resolvedBinding)}
        </dd>
        <dt>Binding strand</dt>
        <dd data-testid="history-primer-strand" style={{ margin: 0 }}>
          {formatPrimerBindingStrand(resolvedBinding)}
        </dd>
        <dt>Binding source</dt>
        <dd data-testid="history-primer-source" style={{ margin: 0 }}>
          {formatPrimerBindingSource(resolvedBinding)}
        </dd>
      </dl>
      <details style={{ marginTop: "var(--og-space-2)" }}>
        <summary>Recorded metadata</summary>
        <pre
          data-testid="history-primer-metadata"
          style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
        >
          {JSON.stringify(primer.metadata, null, 2)}
        </pre>
      </details>
    </section>
  );
}

function viewportFrameStyle(pannable: boolean, width: number, height: number): CSSProperties {
  return {
    position: "relative",
    width: `${String(width)}px`,
    height: `${String(height)}px`,
    minWidth: 0,
    overflow: pannable ? "hidden" : "visible",
    touchAction: pannable ? "none" : undefined,
    userSelect: pannable ? "none" : undefined,
    cursor: pannable ? "grab" : undefined,
  };
}

function historyCanvasStyle(
  pannable: boolean,
  viewport: HistoryViewport,
  width: number,
  height: number,
): CSSProperties {
  const style: CSSProperties = {
    position: pannable ? "absolute" : "relative",
    top: 0,
    left: 0,
    width: `${String(width)}px`,
    height: `${String(height)}px`,
    minWidth: 0,
  };
  if (pannable) {
    style.transform = `translate(${String(viewport.offsetX)}px, ${String(viewport.offsetY)}px) scale(${String(viewport.zoom)})`;
    style.transformOrigin = "0 0";
  }
  return style;
}

function HistoryGraphViewportFrame({
  frameRef,
  viewportWidth,
  viewportHeight,
  pannable,
  viewport,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onClickCapture,
  children,
}: {
  readonly frameRef: RefObject<HTMLDivElement>;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly pannable: boolean;
  readonly viewport: HistoryViewport;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onClickCapture: (event: ReactMouseEvent<HTMLDivElement>) => void;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <div
      ref={frameRef}
      className="history-graph__viewport"
      data-testid="history-graph-viewport"
      data-viewport-width={String(viewportWidth)}
      data-viewport-height={String(viewportHeight)}
      data-viewport-zoom={String(viewport.zoom)}
      data-viewport-offset-x={String(viewport.offsetX)}
      data-viewport-offset-y={String(viewport.offsetY)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClickCapture={onClickCapture}
      style={viewportFrameStyle(pannable, viewportWidth, viewportHeight)}
    >
      {children}
    </div>
  );
}

interface HistoryOutputSelection {
  readonly history: HistoryGraph;
  readonly eventId: string;
  readonly stateId: string;
}

function activeOutputSelectionFor(
  selection: HistoryOutputSelection | null,
  history: HistoryGraph,
  selectedId: string | null,
): string | null {
  if (selection === null) return null;
  if (selection.history !== history) return null;
  if (selection.eventId !== selectedId) return null;
  return selection.stateId;
}

function useHistoryOutputSelection(
  history: HistoryGraph,
  selectedId: string | null,
): {
  readonly selectedStateId: string | null;
  readonly select: (stateId: string | null) => void;
} {
  const [selection, setSelection] = useState<HistoryOutputSelection | null>(null);
  useEffect(() => {
    setSelection(null);
  }, [history, selectedId]);
  const selectedStateId = activeOutputSelectionFor(selection, history, selectedId);
  return {
    selectedStateId,
    select: (stateId) => {
      if (selectedId === null) return;
      setSelection(stateId === null ? null : { history, eventId: selectedId, stateId });
    },
  };
}

export function HistoryGraphView({
  document,
  history,
  selected,
  onSelect,
  viewport,
  onViewportChange,
  onOpenAncestor,
  onOpenPrimer,
  primerInspection,
  onClosePrimerInspection,
}: HistoryGraphViewProps): JSX.Element {
  const selectedId = selectedHistoryId(selected);
  const outputSelection = useHistoryOutputSelection(history, selectedId);
  const [graphCache] = useState(() => new HistoryGraphModelCache());
  const { model, selectedNode, selectedOutputStateId } = useMemo(
    () => graphCache.resolve(history, selectedId, outputSelection.selectedStateId),
    [graphCache, history, selectedId, outputSelection.selectedStateId],
  );
  const liveStateId = liveHistoryStateId(history, document);
  const matchesLive =
    liveStateId !== null && (selectedNode?.event.outputStateIds.includes(liveStateId) ?? false);
  const selectedProductLayers = useMemo(() => productLayersFor(selectedNode), [selectedNode]);
  const ancestorLayers = useMemo(() => ancestorLayersFor(selectedNode), [selectedNode]);
  const liveLayers = useMemo(
    () => liveHighlightLayers(matchesLive, selectedProductLayers),
    [matchesLive, selectedProductLayers],
  );
  const nodeIds = useMemo(() => model.nodes.map((node) => node.event.id), [model]);
  const initialFocusId = useMemo(
    () => initialFocusIdFor(selectedId, nodeIds, model.currentNodeId),
    [selectedId, nodeIds, model.currentNodeId],
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [focusId, setFocusId] = useState<string | null>(initialFocusId);
  const [linearFrameHeights, setLinearFrameHeights] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const [captionSizes, setCaptionSizes] = useState<ReadonlyMap<string, CaptionSize>>(
    () => new Map(),
  );
  const effectiveFocusId = effectiveFocus(focusId, initialFocusId, nodeIds);
  const rootTopCompensation = useStableRootTop(rootRef, isLargeHistoryGraph(model));
  const area = useViewportArea(rootRef);
  const sizingContext = useMemo(() => graphSizingContext(model, area), [model, area]);
  // Reason: circular previews store DOM measurements before applying their
  // own fit scale on first mount; a settled layout-fit pass after mount or a
  // width/selection change keeps every measurement in the scaled frame so
  // remounts and zoom comparisons agree regardless of mount timing.
  useEffect(() => {
    const view = rootRef.current?.ownerDocument.defaultView ?? null;
    if (view === null) return undefined;
    let second = 0;
    const dispatch = (): void => {
      view.dispatchEvent(new Event("resize"));
    };
    const first = view.requestAnimationFrame(() => {
      second = view.requestAnimationFrame(dispatch);
    });
    const delayed = view.setTimeout(dispatch, 80);
    return () => {
      view.cancelAnimationFrame(first);
      if (second !== 0) view.cancelAnimationFrame(second);
      view.clearTimeout(delayed);
    };
  }, [sizingContext.width, model, selectedId]);
  const forceCompact = useMemo(() => {
    if (!(sizingContext.sizing.sideCaption && sizingContext.sizing.captionWidth >= 125)) {
      return false;
    }
    // When measured side captions cannot fit the pane at normal type size,
    // switch to compact typography instead of clipping or overlapping rows.
    const required = captionRequiredHeight(
      model,
      captionSizes,
      false,
      sizingContext.sizing.captionWidth,
    );
    if (required === null) return false;
    const available = sizingContext.height - Math.max(0, model.maxRow) * sizingContext.linkGap;
    return required > available;
  }, [model, sizingContext, captionSizes]);
  const geometry = useMemo(
    () => graphGeometry(model, area, document, linearFrameHeights, captionSizes, forceCompact),
    [model, area, document, linearFrameHeights, captionSizes, forceCompact],
  );
  const pane = useMemo(() => paneSizeFor(area), [area]);
  const contentSize = useMemo<HistoryViewportSize>(
    () => ({ width: geometry.width, height: geometry.height }),
    [geometry],
  );
  const pannable = historyContentExceedsViewport(contentSize, pane);
  const viewportInteraction = useHistoryGraphViewport({
    pannable,
    contentSize,
    pane,
    productCenterX: geometry.boxes.get(model.currentNodeId)?.mapCenterX,
    storedViewport: viewport,
    onViewportChange,
  });
  const effectiveViewport = viewportInteraction.viewport;
  const viewportZoom = effectiveViewport.zoom;
  const viewportOffsetX = effectiveViewport.offsetX;
  const viewportOffsetY = effectiveViewport.offsetY;
  const minZoom = historyMinZoom(contentSize, pane);
  const viewportWidth = viewportWidthFor(pannable, pane, contentSize);
  const viewportHeight = viewportHeightFor(pannable, pane, contentSize);
  const routes = useMemo(() => edgeRoutes(model, geometry), [model, geometry]);
  const largeGraph = isLargeHistoryGraph(model);
  const [previewState, setPreviewState] = useState<{
    readonly model: ReturnType<typeof buildHistoryGraphModel>;
    readonly mounted: ReadonlySet<string>;
  }>(() => ({ model, mounted: initialMountedPreviewIds(model, selectedId) }));
  const mountedPreviewIds = !largeGraph
    ? null
    : previewState.model === model
      ? previewState.mounted
      : initialMountedPreviewIds(model, selectedId);

  // Reason: mounting every static map preview for a large History graph on
  // the first paint blocks pan/selection. Keep the immediate set (product and
  // selection) and mount only the visible budget after the viewport settles;
  // every treeitem, caption and keyboard target stays in the DOM.
  useEffect(() => {
    if (!largeGraph) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const viewportSnapshot: HistoryViewport = {
        zoom: viewportZoom,
        offsetX: viewportOffsetX,
        offsetY: viewportOffsetY,
      };
      const next = new Set(
        visiblePreviewNodeIds({
          model,
          geometry,
          viewport: viewportSnapshot,
          viewportSize: pannable ? pane : contentSize,
          selectedId,
        }),
      );
      setPreviewState((current) => {
        if (current.model === model && sameStringSet(current.mounted, next)) return current;
        return { model, mounted: next };
      });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    contentSize,
    geometry,
    largeGraph,
    model,
    pane,
    pannable,
    selectedId,
    viewportOffsetX,
    viewportOffsetY,
    viewportZoom,
  ]);

  const recordLinearFrameHeight = useCallback((id: string, frameHeight: number): void => {
    const rounded = Math.round(frameHeight * 2) / 2;
    setLinearFrameHeights((current) => {
      if (current.get(id) === rounded) return current;
      const next = new Map(current);
      next.set(id, rounded);
      return next;
    });
  }, []);
  const recordCaptionSize = useCallback(
    (id: string, compact: boolean, width: number, height: number): void => {
      const measuredWidth = Math.round(width);
      const rounded = Math.round(height * 2) / 2;
      const key = captionSizeKey(id, compact);
      setCaptionSizes((current) => {
        const previous = current.get(key);
        if (previous?.width === measuredWidth && previous.height === rounded) return current;
        const next = new Map(current);
        next.set(key, { width: measuredWidth, height: rounded });
        return next;
      });
    },
    [],
  );

  const revealNodeRef = useRef<(id: string) => void>(() => undefined);
  const revealNode = (id: string): void => {
    viewportInteraction.revealNode(nodeBoxRect(geometry.boxes.get(id)));
  };
  revealNodeRef.current = revealNode;

  const moveFocus = useCallback((id: string | null): void => {
    if (id === null) return;
    setFocusId(id);
    itemRefs.current.get(id)?.focus();
  }, []);
  const onNodeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLLIElement>, node: HistoryGraphNode): void => {
      const index = nodeIds.indexOf(node.event.id);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        moveFocus(steppedFocusId(event.key, nodeIds, index));
        return;
      }
      if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        moveFocus(edgeFocusId(event.key, nodeIds));
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onSelectRef.current({ kind: "history", id: node.event.id }, []);
      }
    },
    [moveFocus, nodeIds],
  );
  const registerRef = useCallback((eventId: string, element: HTMLLIElement | null): void => {
    if (element === null) itemRefs.current.delete(eventId);
    else itemRefs.current.set(eventId, element);
  }, []);
  const onFocusNode = useCallback((eventId: string, reveal: boolean): void => {
    setFocusId(eventId);
    if (reveal) revealNodeRef.current(eventId);
  }, []);
  const onSelectNode = useCallback((eventId: string): void => {
    onSelectRef.current({ kind: "history", id: eventId }, []);
  }, []);

  const connected = model.singleRoot;
  const canvasStyle = historyCanvasStyle(
    pannable,
    effectiveViewport,
    geometry.width,
    geometry.height,
  );

  return (
    <div
      ref={rootRef}
      className="history-graph"
      data-testid="history-graph"
      data-graph-width={String(viewportWidth)}
      data-graph-height={String(geometry.height)}
      data-graph-content-width={String(geometry.width)}
      data-graph-content-height={String(geometry.height)}
      data-graph-pannable={boolAttr(pannable)}
      style={rootStyle(pannable, viewportWidth, rootTopCompensation)}
    >
      <HistoryGraphHeader
        nodeCount={model.nodes.length}
        pannable={pannable}
        viewport={effectiveViewport}
        minZoom={minZoom}
        onZoomBy={viewportInteraction.zoomBy}
        onFit={viewportInteraction.fitEntireHistory}
      />

      <HistoryGraphWarning connected={connected} />

      {shouldReserveSelectionOverlaySlot(largeGraph, selectedNode, primerInspection) ? (
        <div
          data-testid="history-selection-overlay-slot"
          data-selection-overlay-reserved-height={String(SELECTION_OVERLAY_RESERVED_HEIGHT)}
          style={selectionOverlaySlotStyle(primerInspection, largeGraph)}
        >
          {selectedNode === undefined ? null : (
            <div style={{ flex: "0 1 auto", minWidth: 0 }}>
              <ColorLegend
                selected={selectedNode}
                productLayers={selectedProductLayers}
                ancestorLayers={ancestorLayers}
                matchesLive={matchesLive}
              />
            </div>
          )}
          <HistorySelectionOverlays
            selectedNode={selectedNode}
            history={history}
            currentNodeId={model.currentNodeId}
            selectedOutputStateId={selectedOutputStateId}
            onSelectOutputState={outputSelection.select}
            onOpenAncestor={onOpenAncestor}
            onOpenPrimer={onOpenPrimer}
            primerInspection={primerInspection}
            onClosePrimerInspection={onClosePrimerInspection}
          />
        </div>
      ) : null}

      <HistoryGraphViewportFrame
        frameRef={viewportInteraction.frameRef}
        viewportWidth={viewportWidth}
        viewportHeight={viewportHeight}
        pannable={pannable}
        viewport={effectiveViewport}
        onPointerDown={viewportInteraction.onPointerDown}
        onPointerMove={viewportInteraction.onPointerMove}
        onPointerUp={viewportInteraction.onPointerUp}
        onClickCapture={viewportInteraction.onClickCapture}
      >
        <div
          className="history-graph__canvas"
          data-testid="history-graph-canvas"
          data-graph-rows={String(model.maxRow + 1)}
          data-graph-min-column={String(model.minColumn)}
          data-graph-max-column={String(model.maxColumn)}
          style={canvasStyle}
        >
          <svg
            aria-hidden="true"
            width={geometry.width}
            height={geometry.height}
            viewBox={`0 0 ${String(geometry.width)} ${String(geometry.height)}`}
            style={{
              position: "absolute",
              inset: 0,
              pointerEvents: "none",
              color: "var(--og-color-border-strong)",
              zIndex: 0,
            }}
          >
            {routes.map((route) => (
              <g key={`${route.parentId}->${route.childId}:${String(route.inputIndex)}`}>
                <path
                  data-testid="history-edge"
                  data-parent-id={route.parentId}
                  data-child-id={route.childId}
                  data-input-index={String(route.inputIndex)}
                  d={connectorPath(route)}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.5}
                />
                <polygon
                  data-testid="history-edge-arrow"
                  points={`${String(route.childX)},${String(route.childBottom)} ${String(route.childX - 5)},${String(route.childBottom + 8)} ${String(route.childX + 5)},${String(route.childBottom + 8)}`}
                  fill="currentColor"
                />
              </g>
            ))}
          </svg>
          <ol
            className="history-graph__chain"
            role="tree"
            aria-label="History events, root first"
            style={{
              position: "absolute",
              inset: 0,
              display: "block",
              margin: 0,
              padding: 0,
              listStyle: "none",
            }}
          >
            {model.nodes.map((node, index) => {
              const id = node.event.id;
              const box = geometry.boxes.get(id);
              if (box === undefined) return null;
              const isCurrent = id === model.currentNodeId;
              const mapDeferred =
                largeGraph &&
                !isCurrent &&
                id !== selectedId &&
                mountedPreviewIds?.has(id) !== true;
              return (
                <HistoryEventNode
                  key={id}
                  node={node}
                  index={index}
                  isCurrent={isCurrent}
                  isSelected={id === selectedId}
                  mapDeferred={mapDeferred}
                  tabbable={effectiveFocusId === id}
                  box={box}
                  document={document}
                  selectionLayers={selectionLayersForNode(
                    id,
                    isCurrent,
                    selectedNode,
                    liveLayers,
                    selectedProductLayers,
                    ancestorLayers,
                  )}
                  registerRef={registerRef}
                  onFocusNode={onFocusNode}
                  onSelectNode={onSelectNode}
                  onNodeKey={onNodeKeyDown}
                  onLinearFrameHeight={recordLinearFrameHeight}
                  forceCompact={forceCompact}
                  onCaptionSize={recordCaptionSize}
                />
              );
            })}
          </ol>
        </div>
      </HistoryGraphViewportFrame>
    </div>
  );
}

/**
 * A hidden separator between adjacent treeitems keeps the legacy card-chain
 * sibling connector (`__node + __node::before`) inactive without removing the
 * shared node class used by the theme surfaces and focus styling.
 */
function NodeFragment({
  index,
  children,
}: {
  readonly index: number;
  readonly children: JSX.Element;
}): JSX.Element {
  if (index === 0) return children;
  return (
    <>
      <li aria-hidden="true" role="none" style={{ display: "none" }} />
      {children}
    </>
  );
}
