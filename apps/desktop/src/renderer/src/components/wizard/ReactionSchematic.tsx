/**
 * The shared result schematic (CU07).
 *
 * It presents what the caller already has: the ordered source contributions of
 * a candidate, the published join markers between them, and the product's
 * physical closure or free ends. It computes nothing. Every name, length,
 * status and coordinate arrives in the caller's `ReactionSchematicView`,
 * built from facts the science already published; a field the published facts
 * do not carry is rendered as a truthful absence, never guessed. A repeated
 * source name is told apart by the caller's stable occurrence key, never by
 * the name.
 *
 * This is not a DNA map: all molecular drawing stays with OVE. The graph is a
 * compact, wrapping row of part bars and join markers inside the caller's
 * column. A marker retains the join's published evidence and stays an inert,
 * clearly named marker unless the caller supplies an explicit `onSelectJoin`
 * handler; with a handler the marker becomes one native button that opens the
 * caller's detail for that join. Either way the schematic never renders a
 * second selectable list: the caller's own junction rows stay the selection
 * controls, and a consumer without a handler (the restriction summary) keeps
 * every marker inert. A join the result attaches to a contribution by its
 * published identity is drawn after that contribution; a join the result
 * publishes no attachment identity for is rendered in a separate named-marker
 * strip instead of being force-fitted between contributions.
 *
 * The graph's generic free ends are the default for a linear view, so a
 * consumer without a separate header (the restriction summary) keeps them. A
 * caller that already paints the product's free ends elsewhere — the junction
 * panel's linear header names them with product coordinates — passes
 * `showFreeEnds: false`, and the graph omits its own generic pair instead of
 * duplicating it. The option suppresses only the two end labels: contributions,
 * joins, caption and the honest non-ready states are unchanged.
 */
import { Fragment, type JSX, useEffect, useLayoutEffect, useRef, useState } from "react";

import "./reaction-schematic.css";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * One ordered source contribution, keyed by the caller's stable occurrence
 * identity. The name may repeat; the key may not.
 */
export interface ReactionSchematicContribution {
  readonly key: string;
  readonly name: string;
  /** The published kept length, or null when the caller publishes none. */
  readonly length: number | null;
  /** The composed strand, or null when the caller publishes no orientation. */
  readonly orientation: "+" | "-" | null;
  /**
   * The contribution's published or planned 0-based half-open window on the
   * product, when the caller already has one. Presentation only: the component
   * never derives a placement from science or invents a coordinate.
   */
  readonly placement?: { readonly start: number; readonly end: number } | null | undefined;
  /** True for a declared but unresolved slot (pending planning only). */
  readonly unresolved?: boolean | undefined;
}

/** One published join of the candidate, keyed within it. */
interface ReactionSchematicJoin {
  /** Stable identity of this join within its candidate (the `junction-N` key). */
  readonly key: string;
  /** The 1-based join number the marker label shows (J1, J2, …). */
  readonly number: number;
  readonly status: "resolved" | "pending" | "unavailable";
  /**
   * True only for the circular closing join. Null when the source cannot tell
   * per join; false is never asserted without an authority.
   */
  readonly closure: boolean | null;
  /**
   * The stable key of the contribution this join attaches after, by the
   * result's own published identity. Null when the result publishes no
   * attachment identity; the marker then renders in the separate strip.
   */
  readonly afterKey: string | null;
  /** The fusion boundary in product coordinates, or null when it cannot tell. */
  readonly fusionBoundary: number | null;
  /**
   * The fact line the caller composed from published fields (shared match,
   * Tm, …), or null when the caller publishes none. The component never
   * measures or inspects sequence.
   */
  readonly detail: string | null;
}

/**
 * The projected view one caller supplies: a ready result graph, or the
 * caller's explicit pending/unavailable statement. The component renders the
 * state it is given and never promotes a pending product to a result.
 */
export interface ReactionSchematicView {
  readonly state: "ready" | "pending" | "unavailable";
  /** The caller's honest note for a non-ready state; null when ready. */
  readonly note: string | null;
  readonly topology: "linear" | "circular";
  readonly productLength: number | null;
  readonly contributions: readonly ReactionSchematicContribution[];
  /** The published joins, in product order; the closing join is last. */
  readonly joins: readonly ReactionSchematicJoin[];
}

interface ReactionSchematicProps {
  readonly view: ReactionSchematicView;
  /** Prefix for the `-schematic*` test IDs; defaults to `assembly`. */
  readonly testIdPrefix?: string;
  /**
   * Opens the caller's detail for one join, keyed by the join's stable
   * `junction-N` identity. Present, every marker becomes one native button
   * that calls it; absent, every marker stays an inert named span. The handler
   * never changes the marker's identity, facts or test ID.
   */
  readonly onSelectJoin?: (key: string) => void;
  /**
   * False when the caller already paints the product's free ends elsewhere
   * (the junction panel's linear header names them with product coordinates),
   * so the graph omits its own generic end labels instead of duplicating the
   * pair. Default true: consumers without a separate header, such as the
   * restriction summary, keep the schematic's ends.
   */
  readonly showFreeEnds?: boolean;
  /**
   * How a ready plan is composed. `compact` (default) keeps the shipped
   * bar-and-marker row every current consumer renders.
   *
   * `reaction` is a presentation option for a caller whose column has room for
   * the approved reaction composition: the caller's ordered contributions as
   * generic source shapes (the first, orientation-less contribution is the
   * source backbone, later ones are inserts), an arrow, and a separate product
   * silhouette built from the published topology and length. It reads exactly
   * the same view and invents no coordinate, molecule or attribution. The join
   * labels stay visible by default through the shared `joinMarkers` contract;
   * the product silhouette alone carries the output, so reaction mode draws no
   * separate free-end labels.
   */
  readonly composition?: "compact" | "reaction";
  /**
   * How reaction mode carries the join evidence. `visible` (default) keeps the
   * shipped visible marker callouts, wrapping them into one labeled marker
   * list when the figure cannot place every label without a collision; with a
   * handler they are the visible keyboard launchers. `hidden` keeps the same
   * markers, facts, accessible names and test IDs in one visually hidden inert
   * list for a caller whose own visible summary is the control, so no hidden
   * tab stop is added.
   */
  readonly joinMarkers?: "hidden" | "visible";
  /**
   * The selected join's stable key, when the caller has one. The matching
   * marker carries `aria-current`/`data-selected`; the selected styling is a
   * semantic state, never a pressed control (the schematic CSS keeps the
   * marker a named surface without `aria-pressed` or a pointer cursor).
   */
  readonly selectedKey?: string | null;
  /**
   * Whether the figure states its topology/length caption. Default true keeps
   * every current consumer unchanged. A caller whose own visible facts already
   * state the same length (the Product junction rows and the product
   * silhouette) passes false instead of repeating it above the graphic.
   */
  readonly showCaption?: boolean;
}

/** The truthful absence sentence for a state whose caller note is absent. */
function defaultNote(state: "pending" | "unavailable"): string {
  return state === "pending"
    ? "No product is published for this view yet; nothing is drawn until the science answers."
    : "Junction facts are unavailable for this product; nothing is inferred in their place.";
}

/** The caption's topology and published length, or topology alone. */
function captionText(view: ReactionSchematicView): string {
  const topology = view.topology === "circular" ? "Circular" : "Linear";
  return view.productLength === null
    ? topology
    : `${topology} · ${view.productLength.toLocaleString("en-US")} bp`;
}

/** The figure's caption, or nothing when the caller already states the facts. */
function schematicCaption(
  view: ReactionSchematicView,
  testIdPrefix: string,
  showCaption: boolean | undefined,
): JSX.Element | null {
  if (showCaption === false) return null;
  return (
    <figcaption
      className="reaction-schematic__caption"
      data-testid={`${testIdPrefix}-schematic-caption`}
    >
      {captionText(view)}
    </figcaption>
  );
}

function schematicFigureClass(composition: "compact" | "reaction"): string {
  return composition === "reaction"
    ? "reaction-schematic reaction-schematic--reaction"
    : "reaction-schematic";
}

function schematicCompositionMarkers(
  composition: "compact" | "reaction",
  joinMarkers: "hidden" | "visible",
): "hidden" | "visible" | undefined {
  return composition === "reaction" ? joinMarkers : undefined;
}

export function ReactionSchematic(props: ReactionSchematicProps): JSX.Element {
  const {
    view,
    testIdPrefix = "assembly",
    onSelectJoin,
    showFreeEnds = true,
    joinMarkers = "visible",
    selectedKey = null,
  } = props;
  const composition = props.composition ?? "compact";
  if (view.state !== "ready") {
    return (
      <p
        className="reaction-schematic__note"
        data-testid={`${testIdPrefix}-schematic-${view.state}`}
        data-state={view.state}
      >
        {view.note ?? defaultNote(view.state)}
      </p>
    );
  }
  const body =
    composition === "reaction" ? (
      <ReactionComposition
        view={view}
        testIdPrefix={testIdPrefix}
        onSelectJoin={onSelectJoin}
        joinMarkers={joinMarkers}
        selectedKey={selectedKey}
      />
    ) : (
      <CompactComposition
        view={view}
        testIdPrefix={testIdPrefix}
        onSelectJoin={onSelectJoin}
        showFreeEnds={showFreeEnds}
        selectedKey={selectedKey}
      />
    );
  return (
    <figure
      className={schematicFigureClass(composition)}
      data-testid={`${testIdPrefix}-schematic`}
      data-state="ready"
      data-topology={view.topology}
      data-composition={composition}
      data-join-markers={schematicCompositionMarkers(composition, joinMarkers)}
    >
      {schematicCaption(view, testIdPrefix, props.showCaption)}
      {body}
    </figure>
  );
}

/**
 * The shipped compact composition: one wrapping row of part bars and markers.
 *
 * A join renders inline only where the view gives it a verifiable attachment;
 * the rest keep their evidence in a separate named-marker strip. This is the
 * default for every consumer that does not ask for the reaction composition.
 */
function CompactComposition({
  view,
  testIdPrefix,
  onSelectJoin,
  showFreeEnds,
  selectedKey,
}: {
  readonly view: ReactionSchematicView;
  readonly testIdPrefix: string;
  readonly onSelectJoin?: ((key: string) => void) | undefined;
  readonly showFreeEnds: boolean;
  readonly selectedKey: string | null;
}): JSX.Element {
  const contributionKeys = new Set(view.contributions.map((contribution) => contribution.key));
  const separate = view.joins.filter(
    (join) => join.afterKey === null || !contributionKeys.has(join.afterKey),
  );
  return (
    <>
      <ol className="reaction-schematic__graph">
        {view.topology === "linear" && showFreeEnds ? (
          <FreeEnd side="5prime" testIdPrefix={testIdPrefix} />
        ) : null}
        {view.contributions.map((contribution, occurrence) => (
          <Fragment key={contribution.key}>
            <Contribution
              contribution={contribution}
              occurrence={occurrence}
              testIdPrefix={testIdPrefix}
            />
            {view.joins
              .filter((join) => join.afterKey === contribution.key)
              .map((join) => (
                <JoinMarker
                  key={join.key}
                  join={join}
                  testIdPrefix={testIdPrefix}
                  onSelectJoin={onSelectJoin}
                  selected={join.key === selectedKey}
                />
              ))}
          </Fragment>
        ))}
        {view.topology === "linear" && showFreeEnds ? (
          <FreeEnd side="3prime" testIdPrefix={testIdPrefix} />
        ) : null}
      </ol>
      {separate.length === 0 ? null : (
        <ul
          className="reaction-schematic__markers"
          data-testid={`${testIdPrefix}-schematic-markers`}
        >
          {separate.map((join) => (
            <JoinMarker
              key={join.key}
              join={join}
              testIdPrefix={testIdPrefix}
              onSelectJoin={onSelectJoin}
              selected={join.key === selectedKey}
            />
          ))}
        </ul>
      )}
    </>
  );
}

/** One contribution in the product-composition figure. */
interface ProductFigureContribution {
  readonly key: string;
  readonly name: string;
  readonly length: number | null;
  readonly orientation?: "+" | "-" | null | undefined;
  readonly placement?: { readonly start: number; readonly end: number } | null | undefined;
  readonly unresolved?: boolean | undefined;
  /** A semantic preparation role that keeps the source-map token pairing. */
  readonly role?: "retained" | "excluded" | undefined;
}

/** One positioned publication (or planned) join marker in the product figure. */
interface ProductFigureMarker {
  readonly key: string;
  /** Short visible label, e.g. `J1`. */
  readonly label: string;
  /** Full accessible name; must contain the visible label. */
  readonly accessibleLabel: string;
  readonly testId: string;
  /** 0-based product boundary, or null when the source publishes none. */
  readonly position: number | null;
  readonly status: "resolved" | "pending" | "unavailable";
  readonly closure: boolean | null;
  readonly symbol: string | null;
  readonly onSelect?: (() => void) | undefined;
  readonly selected?: boolean | undefined;
}

interface ProductCompositionFigureProps {
  readonly topology: "linear" | "circular";
  readonly productLength: number | null;
  readonly contributions: readonly ProductFigureContribution[];
  readonly markers: readonly ProductFigureMarker[];
  /** Mark the whole silhouette as planned/pending rather than a result. */
  readonly pending?: boolean | undefined;
  readonly contributionsTestId?: string | undefined;
  /** Test ID for the wrapping marker list when dense markers cannot be positioned. */
  readonly markersTestId?: string | undefined;
  /**
   * Where the contribution legend renders. The shared default keeps it inline
   * under the figure; the reaction composition lifts it out of the product
   * column so it can use the caller's full width instead of wrapping narrow.
   */
  readonly legend?: "inline" | "none";
}

interface LayoutSegment extends ProductFigureContribution {
  readonly occurrence: number;
  readonly startFraction: number;
  readonly endFraction: number;
}

interface SegmentLayout {
  readonly kind: "published" | "lengths" | "equal";
  readonly segments: readonly LayoutSegment[];
}

/**
 * Place the ordered contributions on a 0..1 product track without inventing
 * coordinates. Published placements win; otherwise ordered lengths are used
 * proportionally; when a slot has no length yet the slots share the track
 * equally as an explicitly planned layout.
 */
function layoutSegments(
  contributions: readonly ProductFigureContribution[],
  productLength: number | null,
  pending: boolean,
): SegmentLayout {
  const total = productLength !== null && productLength > 0 ? productLength : null;
  const published =
    !pending &&
    total !== null &&
    contributions.length > 0 &&
    contributions.every(
      (entry) =>
        entry.placement !== undefined &&
        entry.placement !== null &&
        Number.isFinite(entry.placement.start) &&
        Number.isFinite(entry.placement.end) &&
        entry.placement.start >= 0 &&
        entry.placement.end >= entry.placement.start &&
        entry.placement.end <= total,
    );
  if (published && total !== null) {
    return {
      kind: "published",
      segments: contributions.map((entry, occurrence) => {
        const placement = entry.placement as { readonly start: number; readonly end: number };
        return {
          ...entry,
          occurrence,
          startFraction: placement.start / total,
          endFraction: placement.end / total,
        };
      }),
    };
  }
  const lengthsUsable =
    contributions.length > 0 &&
    contributions.every(
      (entry) =>
        typeof entry.length === "number" && Number.isFinite(entry.length) && entry.length > 0,
    );
  if (lengthsUsable) {
    const lengths = contributions.map((entry) => entry.length as number);
    const sum = lengths.reduce((totalLength, value) => totalLength + value, 0);
    let cursor = 0;
    return {
      kind: "lengths",
      segments: contributions.map((entry, occurrence) => {
        const start = cursor / sum;
        cursor += lengths[occurrence] ?? 0;
        return {
          ...entry,
          occurrence,
          startFraction: start,
          endFraction: cursor / sum,
        };
      }),
    };
  }
  const count = Math.max(contributions.length, 1);
  return {
    kind: "equal",
    segments: contributions.map((entry, occurrence) => ({
      ...entry,
      occurrence,
      startFraction: occurrence / count,
      endFraction: (occurrence + 1) / count,
    })),
  };
}

/** Occurrence colour class; the same class colours the source and its product segment. */
export function reactionOccurrenceClass(occurrence: number): string {
  return `reaction-schematic__occ--${String(occurrence % 6)}`;
}

interface MarkerAnchorEntry {
  readonly marker: ProductFigureMarker;
  readonly fraction: number;
  readonly anchor: { readonly x: number; readonly y: number };
}

type MarkerLane = "top" | "bottom" | "left" | "right";

interface PlacedMarkerEntry extends MarkerAnchorEntry {
  readonly centerX: number;
  readonly centerY: number;
  readonly lane: MarkerLane;
}

interface FigureView {
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
}

interface FigureBox {
  readonly width: number;
  readonly height: number;
}

interface FigureGeometry {
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

interface LabelRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface ObstacleRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * The positioned marker label is a fixed CSS-pixel control (a 24 px target
 * floor with 12 px type, padding, border and an optional status/closure glyph).
 * The figure box owns the full shape band; the shape SVG is fitted inside it
 * with its true aspect ratio, and labels take the nearest free lane outside the
 * shape and its anchor halo (top/bottom rows or left/right side lanes) with a
 * leader back to the published boundary. If no lane can hold every label, the
 * caller renders the wrapping marker list instead of a collision.
 */
const MARKER_LABEL_GAP_PX = 8;
const MARKER_LABEL_HEIGHT_PX = 24;
const MARKER_OBSTACLE_GAP_PX = 4;
const MARKER_ANCHOR_RADIUS_PX = 3;
const TRACK_STROKE_WIDTH = 13;
/** Nominal figure box matching the unmeasured SSR/default shape band. */
const DEFAULT_FIGURE_BOX: FigureBox = { width: 176, height: 112 };

/** Conservative CSS-pixel width of one positioned marker label. */
function markerLabelCssWidth(marker: ProductFigureMarker): number {
  const text = marker.label.length * 7 + (marker.symbol === null ? 0 : 14);
  return Math.max(24, text + 10);
}

function resolvedFigureBox(box: FigureBox | null): FigureBox {
  return box !== null && box.width > 0 && box.height > 0 ? box : DEFAULT_FIGURE_BOX;
}

/** How the viewBox maps into the measured figure box with `meet` alignment. */
function figureGeometry(view: FigureView, box: FigureBox): FigureGeometry {
  const scale = Math.min(box.width / view.width, box.height / view.height);
  const safeScale = scale > 0 && Number.isFinite(scale) ? scale : 1;
  return {
    scale: safeScale,
    offsetX: (box.width - view.width * safeScale) / 2,
    offsetY: (box.height - view.height * safeScale) / 2,
  };
}

function viewToFigure(
  point: { readonly x: number; readonly y: number },
  geometry: FigureGeometry,
): { readonly x: number; readonly y: number } {
  return {
    x: geometry.offsetX + point.x * geometry.scale,
    y: geometry.offsetY + point.y * geometry.scale,
  };
}

function figureToView(
  point: { readonly x: number; readonly y: number },
  geometry: FigureGeometry,
): { readonly x: number; readonly y: number } {
  return {
    x: (point.x - geometry.offsetX) / geometry.scale,
    y: (point.y - geometry.offsetY) / geometry.scale,
  };
}

/** The rendered shape and its anchor halo, in figure CSS pixels. */
function shapeObstacle(
  view: FigureView,
  topology: "linear" | "circular",
  geometry: FigureGeometry,
): ObstacleRect {
  if (topology === "circular") {
    const center = viewToFigure({ x: view.cx, y: view.cy }, geometry);
    const outer = (view.radius + TRACK_STROKE_WIDTH / 2) * geometry.scale + MARKER_ANCHOR_RADIUS_PX;
    return {
      left: center.x - outer,
      top: center.y - outer,
      right: center.x + outer,
      bottom: center.y + outer,
    };
  }
  const left = geometry.offsetX + 3.5 * geometry.scale - MARKER_ANCHOR_RADIUS_PX;
  const right = (view.width - 3.5) * geometry.scale + geometry.offsetX + MARKER_ANCHOR_RADIUS_PX;
  const centerY = geometry.offsetY + view.cy * geometry.scale;
  const half = (TRACK_STROKE_WIDTH / 2) * geometry.scale + MARKER_ANCHOR_RADIUS_PX;
  return { left, top: centerY - half, right, bottom: centerY + half };
}

function expandedObstacle(obstacle: ObstacleRect, gap: number): ObstacleRect {
  return {
    left: obstacle.left - gap,
    top: obstacle.top - gap,
    right: obstacle.right + gap,
    bottom: obstacle.bottom + gap,
  };
}

function freeIntervals(
  min: number,
  max: number,
  half: number,
  occupied: readonly { readonly start: number; readonly end: number }[],
): readonly { readonly start: number; readonly end: number }[] {
  const blocked = occupied
    .map((interval) => ({
      start: interval.start - MARKER_LABEL_GAP_PX - half,
      end: interval.end + MARKER_LABEL_GAP_PX + half,
    }))
    .slice()
    .sort((first, second) => first.start - second.start);
  const free: { readonly start: number; readonly end: number }[] = [];
  let cursor = min;
  for (const interval of blocked) {
    if (interval.end <= cursor) continue;
    if (interval.start > max) break;
    if (interval.start > cursor) free.push({ start: cursor, end: Math.min(interval.start, max) });
    cursor = Math.max(cursor, interval.end);
    if (cursor > max) break;
  }
  if (cursor <= max) free.push({ start: cursor, end: max });
  return free;
}

/** Nearest free centre on one axis, avoiding occupied label intervals. */
function nearestFreeCenter(
  preferred: number,
  half: number,
  lower: number,
  upper: number,
  occupied: readonly { readonly start: number; readonly end: number }[],
): number | null {
  const min = lower + half;
  const max = upper - half;
  if (min > max) return null;
  const free = freeIntervals(min, max, half, occupied);
  if (free.length === 0) return null;
  const clamped = Math.min(Math.max(preferred, min), max);
  let bestPoint = Math.min(Math.max(clamped, free[0]!.start), free[0]!.end);
  let bestDistance = Math.abs(bestPoint - clamped);
  for (const gap of free.slice(1)) {
    const point = Math.min(Math.max(clamped, gap.start), gap.end);
    const distance = Math.abs(point - clamped);
    if (distance < bestDistance) {
      bestPoint = point;
      bestDistance = distance;
    }
  }
  return bestPoint;
}

interface MarkerCandidate extends LabelRect {
  readonly lane: MarkerLane;
  readonly centerX: number;
  readonly centerY: number;
  readonly distance: number;
}

function placeMarkerLabels(
  positioned: readonly MarkerAnchorEntry[],
  view: FigureView,
  topology: "linear" | "circular",
  measuredBox: FigureBox | null,
): {
  readonly mode: "none" | "positioned" | "list";
  readonly placed: readonly PlacedMarkerEntry[];
  readonly box: FigureBox;
} {
  const box = resolvedFigureBox(measuredBox);
  if (positioned.length === 0) return { mode: "none", placed: [], box };
  // The compact figure cannot fit more than six full marker labels without
  // forcing collisions; a wrapping marker list keeps every label readable and
  // focusable instead of drawing overlapping callouts over the silhouette.
  if (positioned.length > 6) return { mode: "list", placed: [], box };
  const geometry = figureGeometry(view, box);
  const forbidden = expandedObstacle(
    shapeObstacle(view, topology, geometry),
    MARKER_OBSTACLE_GAP_PX,
  );
  const topRows: number[] = [];
  for (
    let y = MARKER_LABEL_HEIGHT_PX / 2;
    y + MARKER_LABEL_HEIGHT_PX / 2 <= forbidden.top;
    y += MARKER_LABEL_HEIGHT_PX + MARKER_LABEL_GAP_PX
  ) {
    topRows.push(y);
  }
  const bottomRows: number[] = [];
  for (
    let y = box.height - MARKER_LABEL_HEIGHT_PX / 2;
    y - MARKER_LABEL_HEIGHT_PX / 2 >= forbidden.bottom;
    y -= MARKER_LABEL_HEIGHT_PX + MARKER_LABEL_GAP_PX
  ) {
    bottomRows.push(y);
  }
  const placed: PlacedMarkerEntry[] = [];
  const placedRects: LabelRect[] = [];
  for (const entry of positioned) {
    const anchorPoint = viewToFigure(entry.anchor, geometry);
    const width = markerLabelCssWidth(entry.marker);
    const halfWidth = width / 2;
    const halfHeight = MARKER_LABEL_HEIGHT_PX / 2;
    const candidates: MarkerCandidate[] = [];
    const consider = (candidate: MarkerCandidate): void => {
      const epsilon = 0.01;
      if (candidate.left < -epsilon || candidate.right > box.width + epsilon) return;
      if (candidate.top < -epsilon || candidate.bottom > box.height + epsilon) return;
      const overlapsForbidden =
        candidate.right > forbidden.left &&
        candidate.left < forbidden.right &&
        candidate.bottom > forbidden.top &&
        candidate.top < forbidden.bottom;
      if (overlapsForbidden) return;
      const overlapsPlaced = placedRects.some(
        (rect) =>
          candidate.right + 0.01 > rect.left &&
          candidate.left - 0.01 < rect.right &&
          candidate.bottom + 0.01 > rect.top &&
          candidate.top - 0.01 < rect.bottom,
      );
      if (overlapsPlaced) return;
      candidates.push(candidate);
    };
    const horizontalLane = (y: number, lane: "top" | "bottom"): void => {
      const occupied = placedRects
        .filter(
          (rect) =>
            rect.bottom + MARKER_LABEL_GAP_PX > y - halfHeight &&
            rect.top - MARKER_LABEL_GAP_PX < y + halfHeight,
        )
        .map((rect) => ({ start: rect.left, end: rect.right }));
      const x = nearestFreeCenter(anchorPoint.x, halfWidth, 0, box.width, occupied);
      if (x === null) return;
      const rect = {
        left: x - halfWidth,
        right: x + halfWidth,
        top: y - halfHeight,
        bottom: y + halfHeight,
      };
      if (placedRects.some((other) => intersects(rect, other))) return;
      consider({
        ...rect,
        lane,
        centerX: x,
        centerY: y,
        distance: (x - anchorPoint.x) ** 2 + (y - anchorPoint.y) ** 2,
      });
    };
    for (const y of topRows) horizontalLane(y, "top");
    for (const y of bottomRows) horizontalLane(y, "bottom");
    const verticalLane = (lane: "left" | "right"): void => {
      const left = lane === "left" ? forbidden.left - width : forbidden.right;
      const right = lane === "left" ? forbidden.left : forbidden.right + width;
      if (left < -0.01 || right > box.width + 0.01) return;
      const occupied = placedRects
        .filter(
          (rect) =>
            rect.right + MARKER_LABEL_GAP_PX > left && rect.left - MARKER_LABEL_GAP_PX < right,
        )
        .map((rect) => ({ start: rect.top, end: rect.bottom }));
      const y = nearestFreeCenter(anchorPoint.y, halfHeight, 0, box.height, occupied);
      if (y === null) return;
      const rect = { left, right, top: y - halfHeight, bottom: y + halfHeight };
      if (placedRects.some((other) => intersects(rect, other))) return;
      consider({
        ...rect,
        lane,
        centerX: (left + right) / 2,
        centerY: y,
        distance: ((left + right) / 2 - anchorPoint.x) ** 2 + (y - anchorPoint.y) ** 2,
      });
    };
    verticalLane("left");
    verticalLane("right");
    if (candidates.length === 0) return { mode: "list", placed: [], box };
    candidates.sort((first, second) => {
      if (first.distance !== second.distance) return first.distance - second.distance;
      const laneOrder: readonly MarkerLane[] = ["top", "bottom", "left", "right"];
      const laneDelta = laneOrder.indexOf(first.lane) - laneOrder.indexOf(second.lane);
      if (laneDelta !== 0) return laneDelta;
      return first.centerY - second.centerY || first.centerX - second.centerX;
    });
    const chosen = candidates[0]!;
    placedRects.push(chosen);
    placed.push({
      ...entry,
      centerX: chosen.centerX,
      centerY: chosen.centerY,
      lane: chosen.lane,
    });
  }
  return { mode: "positioned", placed, box };
}

function intersects(first: LabelRect, second: LabelRect): boolean {
  return (
    first.right + MARKER_LABEL_GAP_PX > second.left &&
    first.left - MARKER_LABEL_GAP_PX < second.right &&
    first.bottom + MARKER_LABEL_GAP_PX > second.top &&
    first.top - MARKER_LABEL_GAP_PX < second.bottom
  );
}

function markerSelectedAttributes(selected: boolean | undefined): {
  readonly "aria-current"?: "true";
  readonly "data-selected"?: "true";
} {
  return selected === true ? { "aria-current": "true", "data-selected": "true" } : {};
}

type MarkerFocusHandler = (testId: string, element: HTMLElement) => void;

/** The current control for one marker test ID, when it is still in the document. */
function markerFocusElement(testId: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const escaped = testId.replace(/["\\]/gu, "\\$&");
  return document.querySelector<HTMLElement>(`[data-testid="${escaped}"]`);
}

/** One marker in a callout list: inert span without a handler, native button with one. */
function MarkerListItem({
  marker,
  onFocusMarker,
}: {
  readonly marker: ProductFigureMarker;
  readonly onFocusMarker?: MarkerFocusHandler | undefined;
}): JSX.Element {
  const className = `reaction-schematic__join${
    marker.status === "resolved" ? "" : ` reaction-schematic__join--${marker.status}`
  }${marker.selected === true ? " reaction-schematic__join--selected" : ""}`;
  const selected = markerSelectedAttributes(marker.selected);
  const content = (
    <>
      {marker.label}
      {marker.symbol === null ? null : <span aria-hidden="true"> {marker.symbol}</span>}
    </>
  );
  return (
    <li className="reaction-schematic__marker">
      {marker.onSelect === undefined ? (
        <span
          className={className}
          data-testid={marker.testId}
          data-status={marker.status}
          data-closure={marker.closure === true ? "true" : "false"}
          {...selected}
          aria-label={marker.accessibleLabel}
        >
          {content}
        </span>
      ) : (
        <button
          type="button"
          className={className}
          data-testid={marker.testId}
          data-status={marker.status}
          data-closure={marker.closure === true ? "true" : "false"}
          {...selected}
          aria-label={marker.accessibleLabel}
          onClick={marker.onSelect}
          onFocus={(event) => {
            onFocusMarker?.(marker.testId, event.currentTarget);
          }}
        >
          {content}
        </button>
      )}
    </li>
  );
}

/**
 * A contribution this small is sub-pixel on the proportional silhouette at
 * ordinary preview widths. Its geometry is never inflated; the ordered
 * legend/callout names it so the identity stays discoverable.
 */
const TINY_CONTRIBUTION_FRACTION = 0.02;

function tinyContributionKeys(segments: readonly LayoutSegment[]): ReadonlySet<string> {
  if (segments.length <= 1) return new Set();
  return new Set(
    segments
      .filter((segment) => {
        const span = segment.endFraction - segment.startFraction;
        return span > 0 && span < TINY_CONTRIBUTION_FRACTION;
      })
      .map((segment) => segment.key),
  );
}

/** The ordered contribution legend, shown once colour alone cannot identify every slot. */
function segmentColorClass(segment: {
  readonly occurrence: number;
  readonly role?: "retained" | "excluded" | undefined;
}): string {
  return segment.role === undefined
    ? reactionOccurrenceClass(segment.occurrence)
    : `reaction-schematic__role--${segment.role}`;
}

function ProductContributionLegend({
  segments,
  layoutKind,
  total,
  testId,
  tinyKeys,
}: {
  readonly segments: readonly LayoutSegment[];
  readonly layoutKind: SegmentLayout["kind"];
  readonly total: number | null;
  readonly testId: string | undefined;
  readonly tinyKeys: ReadonlySet<string>;
}): JSX.Element | null {
  const repeated = new Set(segments.map((segment) => segment.name)).size < segments.length;
  const roleKeyed = segments.some((segment) => segment.role !== undefined);
  if (segments.length <= 6 && !repeated && !roleKeyed && tinyKeys.size === 0) return null;
  return (
    <ol
      className="reaction-schematic__product-legend"
      data-testid={testId === undefined ? undefined : `${testId}-legend`}
      data-tiny-callout={tinyKeys.size > 0 ? "true" : undefined}
    >
      {segments.map((segment) => {
        const tiny = tinyKeys.has(segment.key);
        return (
          <li
            key={segment.key}
            data-contribution-key={segment.key}
            data-occurrence={segment.occurrence}
            data-role={segment.role}
            data-tiny-callout={tiny ? "true" : undefined}
            className={`${segmentColorClass(segment)}${
              tiny ? " reaction-schematic__product-legend-item--tiny" : ""
            }`}
          >
            <span className="reaction-schematic__legend-swatch" aria-hidden="true" />
            {`${String(segment.occurrence + 1)} · ${segment.name}`}
            {segment.length === null ? "" : ` · ${segment.length.toLocaleString("en-US")} bp`}
            {segment.orientation === null || segment.orientation === undefined
              ? ""
              : ` · ${segment.orientation}`}
            {segment.unresolved === true ? " · pending" : ""}
            {tiny ? " · tiny segment callout" : ""}
            {layoutKind === "published" && total !== null
              ? ` · product ${String(Math.round(segment.startFraction * total))}–${String(
                  Math.round(segment.endFraction * total),
                )}`
              : ""}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The shared ordered product silhouette: each contribution's actual or planned
 * segment sits in product order on a circular ring or linear track, coloured by
 * the same occurrence class as its source, and every positioned join marker
 * anchors at its published boundary with a collision-free label and leader.
 * The shapes are relationship graphics, never a molecular map.
 */
// eslint-disable-next-line complexity -- one figure owns measurement, shape, lanes, leaders, legend and marker fallback
export function ProductCompositionFigure({
  topology,
  productLength,
  contributions,
  markers,
  pending = false,
  contributionsTestId,
  markersTestId,
  legend = "inline",
}: ProductCompositionFigureProps): JSX.Element {
  const figureRef = useRef<HTMLDivElement>(null);
  const [figureBox, setFigureBox] = useState<FigureBox | null>(null);
  const focusedMarkerRef = useRef<{
    readonly testId: string;
    readonly element: HTMLElement;
  } | null>(null);
  const rememberFocusedMarker: MarkerFocusHandler = (testId, element) => {
    focusedMarkerRef.current = { testId, element };
  };
  useIsomorphicLayoutEffect(() => {
    const element = figureRef.current;
    if (element === null) return undefined;
    const measure = (): void => {
      const rect = element.getBoundingClientRect();
      setFigureBox((current) =>
        current !== null &&
        Math.abs(current.width - rect.width) < 0.5 &&
        Math.abs(current.height - rect.height) < 0.5
          ? current
          : { width: rect.width, height: rect.height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return (): void => {
      observer.disconnect();
    };
  }, []);
  // Measurement can switch the marker DOM between positioned callouts and the
  // dense marker list. React replaces the focused button in that transition,
  // so replay focus to the same marker test ID once its replacement exists.
  useIsomorphicLayoutEffect(() => {
    const focused = focusedMarkerRef.current;
    if (focused === null) return;
    const active = document.activeElement;
    if (focused.element.isConnected) {
      if (active !== focused.element) focusedMarkerRef.current = null;
      return;
    }
    const focusMovedElsewhere =
      active instanceof HTMLElement &&
      active.isConnected &&
      active !== document.body &&
      active !== focused.element;
    if (focusMovedElsewhere) {
      focusedMarkerRef.current = null;
      return;
    }
    const replacement = markerFocusElement(focused.testId);
    if (replacement === null || replacement === focused.element) {
      focusedMarkerRef.current = null;
      return;
    }
    focusedMarkerRef.current = { testId: focused.testId, element: replacement };
    replacement.focus();
  });
  const layout = layoutSegments(contributions, productLength, pending);
  const tinyKeys = tinyContributionKeys(layout.segments);
  const view: FigureView =
    topology === "circular"
      ? { width: 160, height: 126, cx: 80, cy: 64, radius: 34 }
      : { width: 200, height: 70, cx: 100, cy: 46, radius: 0 };
  const total = productLength !== null && productLength > 0 ? productLength : null;
  const positioned: MarkerAnchorEntry[] = markers.flatMap((marker) => {
    if (total === null || marker.position === null || !Number.isFinite(marker.position)) return [];
    const fraction = Math.min(Math.max(marker.position / total, 0), 1);
    const angle = fraction * Math.PI * 2 - Math.PI / 2;
    if (topology === "circular") {
      const anchor = {
        x: view.cx + (view.radius + 7) * Math.cos(angle),
        y: view.cy + (view.radius + 7) * Math.sin(angle),
      };
      return [{ marker, fraction, anchor }];
    }
    const x = 14 + fraction * (view.width - 28);
    return [{ marker, fraction, anchor: { x, y: view.cy } }];
  });
  const markerPlacement = placeMarkerLabels(positioned, view, topology, figureBox);
  const placed = markerPlacement.placed;
  const placedGeometry = figureGeometry(view, markerPlacement.box);
  const placedByKey = new Map(placed.map((entry) => [entry.marker.key, entry]));
  const unplaced = markers.filter((marker) => !positioned.some((entry) => entry.marker === marker));
  return (
    <>
      <div className="reaction-schematic__shape-band">
        <div
          ref={figureRef}
          className={`reaction-schematic__figure reaction-schematic__figure--${topology}${
            pending ? " reaction-schematic__figure--pending" : ""
          }`}
          data-topology={topology}
          data-placement={layout.kind}
          data-marker-layout={markerPlacement.mode}
          data-figure-width={String(Number(markerPlacement.box.width.toFixed(2)))}
          data-figure-height={String(Number(markerPlacement.box.height.toFixed(2)))}
        >
          <svg
            className="reaction-schematic__product-shape"
            viewBox={`0 0 ${String(view.width)} ${String(view.height)}`}
            width={view.width}
            height={view.height}
            aria-hidden="true"
            focusable="false"
          >
            {topology === "circular" ? (
              <>
                <circle
                  className="reaction-schematic__product-track"
                  cx={view.cx}
                  cy={view.cy}
                  r={view.radius}
                />
                {layout.segments.map((segment) =>
                  segment.endFraction <= segment.startFraction ? null : (
                    <SegmentArc
                      key={segment.key}
                      segment={segment}
                      view={view}
                      published={layout.kind === "published"}
                    />
                  ),
                )}
              </>
            ) : (
              <>
                <line
                  className="reaction-schematic__product-track"
                  x1={10}
                  y1={view.cy}
                  x2={view.width - 10}
                  y2={view.cy}
                />
                {layout.segments.map((segment) =>
                  segment.endFraction <= segment.startFraction ? null : (
                    <line
                      key={segment.key}
                      className={`reaction-schematic__product-segment ${segmentColorClass(
                        segment,
                      )}${segment.unresolved === true ? " reaction-schematic__product-segment--unresolved" : ""}`}
                      x1={14 + segment.startFraction * (view.width - 28)}
                      y1={view.cy}
                      x2={14 + segment.endFraction * (view.width - 28)}
                      y2={view.cy}
                      data-contribution-key={segment.key}
                      data-occurrence={segment.occurrence}
                      data-role={segment.role}
                      data-start={
                        layout.kind === "published" ? segment.placement?.start : undefined
                      }
                      data-end={layout.kind === "published" ? segment.placement?.end : undefined}
                    />
                  ),
                )}
              </>
            )}
            {positioned.map((entry) => {
              const label = placedByKey.get(entry.marker.key);
              const labelView =
                label === undefined
                  ? null
                  : figureToView({ x: label.centerX, y: label.centerY }, placedGeometry);
              return (
                <g key={entry.marker.key}>
                  {labelView === null ? null : (
                    <line
                      className="reaction-schematic__leader"
                      x1={entry.anchor.x}
                      y1={entry.anchor.y}
                      x2={labelView.x}
                      y2={labelView.y}
                    />
                  )}
                  <circle
                    className={`reaction-schematic__junction-anchor reaction-schematic__junction-anchor--${entry.marker.status}`}
                    cx={entry.anchor.x}
                    cy={entry.anchor.y}
                    r={3}
                  />
                </g>
              );
            })}
          </svg>
          {placed.map((entry) => (
            <ProductMarker
              key={entry.marker.key}
              marker={entry.marker}
              centerX={entry.centerX}
              centerY={entry.centerY}
              lane={entry.lane}
              anchorX={(entry.anchor.x / view.width) * 100}
              anchorY={(entry.anchor.y / view.height) * 100}
              onFocusMarker={rememberFocusedMarker}
            />
          ))}
        </div>
      </div>
      {markerPlacement.mode !== "list" ? null : (
        <ul
          className="reaction-schematic__markers reaction-schematic__markers--dense"
          data-testid={markersTestId}
        >
          {positioned.map((entry) => (
            <MarkerListItem
              key={entry.marker.key}
              marker={entry.marker}
              onFocusMarker={rememberFocusedMarker}
            />
          ))}
        </ul>
      )}
      {legend === "none" ? null : (
        <ProductContributionLegend
          segments={layout.segments}
          layoutKind={layout.kind}
          total={total}
          testId={contributionsTestId}
          tinyKeys={tinyKeys}
        />
      )}
      <ol
        className="visually-hidden reaction-schematic__product-contributions"
        data-testid={contributionsTestId ?? "assembly-schematic-product-contributions"}
      >
        {layout.segments.map((segment) => (
          <li
            key={segment.key}
            data-contribution-key={segment.key}
            data-occurrence={segment.occurrence}
            data-role={segment.role}
            data-placement={layout.kind}
          >
            {segment.name}
            {segment.length === null ? "" : ` · ${segment.length.toLocaleString("en-US")} bp`}
            {segment.orientation === null || segment.orientation === undefined
              ? ""
              : ` · ${segment.orientation}`}
            {segment.unresolved === true ? " · pending" : ""}
            {layout.kind === "published"
              ? ` · product ${String(Math.round(segment.startFraction * total!))}–${String(
                  Math.round(segment.endFraction * total!),
                )}`
              : ""}
          </li>
        ))}
      </ol>
      {unplaced.length === 0 ? null : (
        <ul className="reaction-schematic__markers reaction-schematic__markers--unplaced">
          {unplaced.map((marker) => (
            <MarkerListItem
              key={marker.key}
              marker={marker}
              onFocusMarker={rememberFocusedMarker}
            />
          ))}
        </ul>
      )}
    </>
  );
}

// eslint-disable-next-line complexity -- one segment chooses the full-circle or arc path from its span
function SegmentArc({
  segment,
  view,
  published,
}: {
  readonly segment: LayoutSegment;
  readonly view: {
    readonly width: number;
    readonly height: number;
    readonly cx: number;
    readonly cy: number;
    readonly radius: number;
  };
  readonly published: boolean;
}): JSX.Element {
  const span = segment.endFraction - segment.startFraction;
  const className = `reaction-schematic__product-segment ${segmentColorClass(segment)}${
    segment.unresolved === true ? " reaction-schematic__product-segment--unresolved" : ""
  }`;
  if (span >= 0.999999) {
    return (
      <circle
        className={className}
        cx={view.cx}
        cy={view.cy}
        r={view.radius}
        data-contribution-key={segment.key}
        data-occurrence={segment.occurrence}
        data-role={segment.role}
        data-start={published ? segment.placement?.start : undefined}
        data-end={published ? segment.placement?.end : undefined}
      />
    );
  }
  const start = segment.startFraction * Math.PI * 2 - Math.PI / 2;
  const end = segment.endFraction * Math.PI * 2 - Math.PI / 2;
  const x1 = view.cx + view.radius * Math.cos(start);
  const y1 = view.cy + view.radius * Math.sin(start);
  const x2 = view.cx + view.radius * Math.cos(end);
  const y2 = view.cy + view.radius * Math.sin(end);
  const largeArc = span > 0.5 ? 1 : 0;
  return (
    <path
      className={className}
      d={`M ${String(x1)} ${String(y1)} A ${String(view.radius)} ${String(
        view.radius,
      )} 0 ${String(largeArc)} 1 ${String(x2)} ${String(y2)}`}
      data-contribution-key={segment.key}
      data-occurrence={segment.occurrence}
      data-role={segment.role}
      data-start={published ? segment.placement?.start : undefined}
      data-end={published ? segment.placement?.end : undefined}
    />
  );
}

function ProductMarker({
  marker,
  centerX,
  centerY,
  lane,
  anchorX,
  anchorY,
  onFocusMarker,
}: {
  readonly marker: ProductFigureMarker;
  readonly centerX: number;
  readonly centerY: number;
  readonly lane: MarkerLane;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly onFocusMarker?: MarkerFocusHandler | undefined;
}): JSX.Element {
  const className = `reaction-schematic__join reaction-schematic__join--positioned${
    marker.status === "resolved" ? "" : ` reaction-schematic__join--${marker.status}`
  }${marker.selected === true ? " reaction-schematic__join--selected" : ""}`;
  const selected = markerSelectedAttributes(marker.selected);
  const content = (
    <>
      {marker.label}
      {marker.symbol === null ? null : <span aria-hidden="true"> {marker.symbol}</span>}
    </>
  );
  const style = {
    left: `${String(Number(centerX.toFixed(2)))}px`,
    top: `${String(Number(centerY.toFixed(2)))}px`,
  };
  const anchor = {
    "data-anchor-x": `${String(anchorX)}%`,
    "data-anchor-y": `${String(anchorY)}%`,
  };
  return (
    <span className="reaction-schematic__marker-position" data-marker-lane={lane} style={style}>
      {marker.onSelect === undefined ? (
        <span
          className={className}
          {...anchor}
          data-testid={marker.testId}
          data-status={marker.status}
          data-closure={marker.closure === true ? "true" : "false"}
          {...selected}
          aria-label={marker.accessibleLabel}
        >
          {content}
        </span>
      ) : (
        <button
          type="button"
          className={className}
          {...anchor}
          data-testid={marker.testId}
          data-status={marker.status}
          data-closure={marker.closure === true ? "true" : "false"}
          {...selected}
          aria-label={marker.accessibleLabel}
          onClick={marker.onSelect}
          onFocus={(event) => {
            onFocusMarker?.(marker.testId, event.currentTarget);
          }}
        >
          {content}
        </button>
      )}
    </span>
  );
}

/**
 * The approved reaction composition: ordered source shapes, an arrow and the
 * product figure whose segments carry the same occurrence colours and whose
 * join markers anchor at the published boundaries.
 */
// eslint-disable-next-line complexity -- one composition maps joins, markers, sources and the external legend
function ReactionComposition({
  view,
  testIdPrefix,
  onSelectJoin,
  joinMarkers,
  selectedKey,
}: {
  readonly view: ReactionSchematicView;
  readonly testIdPrefix: string;
  readonly onSelectJoin?: ((key: string) => void) | undefined;
  readonly joinMarkers: "hidden" | "visible";
  readonly selectedKey: string | null;
}): JSX.Element {
  const [backbone, ...inserts] = view.contributions;
  const markers: readonly ProductFigureMarker[] = view.joins.map((join) => ({
    key: join.key,
    label: `J${String(join.number)}`,
    accessibleLabel: markerLabel(join),
    testId: `${testIdPrefix}-schematic-join-${join.key}`,
    position: join.fusionBoundary ?? (join.closure === true ? 0 : null),
    status: join.status,
    closure: join.closure,
    symbol: join.closure === true ? "↺" : statusSymbol(join),
    selected: join.key === selectedKey,
    onSelect:
      onSelectJoin === undefined
        ? undefined
        : () => {
            onSelectJoin(join.key);
          },
  }));
  const legendLayout = layoutSegments(view.contributions, view.productLength, false);
  const legendTinyKeys = tinyContributionKeys(legendLayout.segments);
  const legendTotal =
    view.productLength !== null && view.productLength > 0 ? view.productLength : null;
  return (
    <>
      <div
        className="reaction-schematic__reaction"
        data-testid={`${testIdPrefix}-schematic-reaction`}
        data-topology={view.topology}
      >
        {backbone === undefined ? null : (
          <ReactionSource
            contribution={backbone}
            occurrence={0}
            testIdPrefix={testIdPrefix}
            shape={view.topology === "circular" ? "ring" : "line"}
          />
        )}
        {backbone === undefined || inserts.length === 0 ? null : (
          <span className="reaction-schematic__plus" aria-hidden="true">
            +
          </span>
        )}
        {inserts.length === 0 ? null : (
          <ul className="reaction-schematic__inserts" aria-label="Inserted fragments">
            {inserts.map((contribution, index) => (
              <li className="reaction-schematic__insert" key={contribution.key}>
                <ReactionSource
                  contribution={contribution}
                  occurrence={index + 1}
                  testIdPrefix={testIdPrefix}
                  shape="bar"
                />
              </li>
            ))}
          </ul>
        )}
        <span className="reaction-schematic__arrow" aria-hidden="true">
          →
        </span>
        <div
          className="reaction-schematic__product"
          data-testid={`${testIdPrefix}-schematic-product`}
          data-shape={view.topology}
        >
          <ProductCompositionFigure
            topology={view.topology}
            productLength={view.productLength}
            contributions={view.contributions}
            markers={joinMarkers === "visible" ? markers : []}
            contributionsTestId={`${testIdPrefix}-schematic-product-contributions`}
            markersTestId={`${testIdPrefix}-schematic-product-markers`}
            legend="none"
          />
          <strong className="reaction-schematic__product-name">Product</strong>
          {view.productLength === null ? null : (
            <span className="reaction-schematic__product-length">
              {view.productLength.toLocaleString("en-US")} bp
            </span>
          )}
        </div>
        {joinMarkers === "hidden" ? (
          <ul
            className="visually-hidden reaction-schematic__markers reaction-schematic__markers--hidden"
            data-testid={`${testIdPrefix}-schematic-markers`}
          >
            {view.joins.map((join) => (
              <JoinMarker
                key={join.key}
                join={join}
                testIdPrefix={testIdPrefix}
                selected={join.key === selectedKey}
              />
            ))}
          </ul>
        ) : null}
      </div>
      <ProductContributionLegend
        segments={legendLayout.segments}
        layoutKind={legendLayout.kind}
        total={legendTotal}
        testId={`${testIdPrefix}-schematic-product-contributions`}
        tinyKeys={legendTinyKeys}
      />
    </>
  );
}

/** One source in the reaction composition: shape, published name, length, strand. */
function ReactionSource({
  contribution,
  occurrence,
  testIdPrefix,
  shape,
}: {
  readonly contribution: ReactionSchematicContribution;
  readonly occurrence: number;
  readonly testIdPrefix: string;
  readonly shape: "ring" | "line" | "bar";
}): JSX.Element {
  return (
    <div
      className={`reaction-schematic__source reaction-schematic__source--${shape} ${reactionOccurrenceClass(
        occurrence,
      )}${contribution.unresolved === true ? " reaction-schematic__source--unresolved" : ""}`}
      data-testid={`${testIdPrefix}-schematic-part-${contribution.key}`}
      data-orientation={contribution.orientation ?? "unknown"}
      data-occurrence={occurrence}
    >
      <div className="reaction-schematic__shape-band">
        {contribution.unresolved === true ? (
          <span
            className={
              shape === "ring"
                ? "cloning-pending-placeholder cloning-pending-placeholder--ring"
                : "cloning-pending-placeholder"
            }
            aria-hidden="true"
          />
        ) : (
          <SourceShape shape={shape} />
        )}
      </div>
      <strong className="reaction-schematic__source-name">
        <span className="reaction-schematic__occurrence">{`#${String(occurrence + 1)}`}</span>{" "}
        {contribution.name}
      </strong>
      {contribution.length === null ? null : (
        <span className="reaction-schematic__source-length">
          {contribution.length.toLocaleString("en-US")} bp
        </span>
      )}
      {contribution.orientation === null ? null : (
        <span
          className="reaction-schematic__source-strand"
          aria-label={
            contribution.orientation === "+" ? "forward strand" : "reverse complement strand"
          }
        >
          {contribution.orientation === "+" ? "+" : "−"}
        </span>
      )}
    </div>
  );
}

/** A generic source silhouette; no molecule, coordinate or feature is drawn. */
export function SourceShape({ shape }: { readonly shape: "ring" | "line" | "bar" }): JSX.Element {
  if (shape === "ring") {
    return (
      <svg
        className="reaction-schematic__shape reaction-schematic__shape--ring"
        viewBox="0 0 120 120"
        aria-hidden="true"
        focusable="false"
      >
        <circle
          cx="60"
          cy="60"
          r="46"
          fill="none"
          stroke="currentColor"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray="250 39"
          transform="rotate(-70 60 60)"
        />
      </svg>
    );
  }
  if (shape === "line") {
    return (
      <svg
        className="reaction-schematic__shape reaction-schematic__shape--line"
        viewBox="0 0 180 40"
        aria-hidden="true"
        focusable="false"
      >
        <rect
          x="4"
          y="14"
          width="172"
          height="12"
          rx="6"
          fill="none"
          stroke="currentColor"
          strokeWidth="4"
        />
      </svg>
    );
  }
  return (
    <svg
      className="reaction-schematic__shape reaction-schematic__shape--bar"
      viewBox="0 0 120 40"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="4" y="12" width="112" height="16" rx="8" fill="currentColor" />
    </svg>
  );
}

/** One source contribution's bar: its name, published length and strand. */
function Contribution({
  contribution,
  occurrence,
  testIdPrefix,
}: {
  readonly contribution: ReactionSchematicContribution;
  readonly occurrence: number;
  readonly testIdPrefix: string;
}): JSX.Element {
  return (
    <li
      className="reaction-schematic__part"
      data-testid={`${testIdPrefix}-schematic-part-${contribution.key}`}
      data-orientation={contribution.orientation ?? "unknown"}
      data-occurrence={occurrence}
    >
      <span className="reaction-schematic__occurrence">{`#${String(occurrence + 1)}`}</span>
      <strong className="reaction-schematic__part-name">{contribution.name}</strong>
      {contribution.length === null ? null : (
        <span className="reaction-schematic__part-length">
          {contribution.length.toLocaleString("en-US")} bp
        </span>
      )}
      {contribution.orientation === null ? null : (
        <span
          className="reaction-schematic__part-strand"
          aria-label={
            contribution.orientation === "+" ? "forward strand" : "reverse complement strand"
          }
        >
          {contribution.orientation === "+" ? "+" : "−"}
        </span>
      )}
    </li>
  );
}

/**
 * The marker's accessible name: its short visible label first, then the
 * join's identity, status and published facts. The visible label anchors the
 * accessibility gate's `label-content-name-mismatch` contract for the button
 * form: the accessible name must contain the marker's visible text, token
 * for token. The decorative closure/status symbol stays aria-hidden and
 * contributes no visible tokens, so it never needs to appear here. The same
 * name serves both marker forms, keeping identity, facts and test ID
 * identical between them.
 */
function markerLabel(join: ReactionSchematicJoin): string {
  const boundary =
    join.fusionBoundary === null
      ? null
      : join.closure === true
        ? "fusion boundary at origin (base 1)"
        : `fusion boundary at ${(join.fusionBoundary + 1).toLocaleString("en-US")} (offset ${join.fusionBoundary.toLocaleString("en-US")})`;
  const facts = [
    `J${String(join.number)}`,
    `Junction ${String(join.number)}`,
    join.closure === true ? "closing join" : null,
    join.status === "pending" ? "pending" : null,
    join.status === "unavailable" ? "unavailable" : null,
    boundary,
    join.detail,
  ].filter((fact): fact is string => fact !== null);
  return facts.join(" · ");
}

/**
 * The join marker for one published join: a clearly named surface that
 * retains the join's evidence. The closing join carries the closure symbol; a
 * pending or unavailable join keeps its number and states that status in words
 * and symbol, not colour alone. Without a caller handler the marker is an inert
 * named span; with one it is a single native button opening that join's detail
 * for the caller. Neither form is a list row: the caller's own junction rows
 * stay the selection controls, so the schematic never becomes a second
 * selectable list. The identity, facts and test ID are identical in both forms.
 */
function JoinMarker({
  join,
  testIdPrefix,
  onSelectJoin,
  selected = false,
}: {
  readonly join: ReactionSchematicView["joins"][number];
  readonly testIdPrefix: string;
  readonly onSelectJoin?: ((key: string) => void) | undefined;
  readonly selected?: boolean | undefined;
}): JSX.Element {
  const className = `reaction-schematic__join${
    join.status === "resolved" ? "" : ` reaction-schematic__join--${join.status}`
  }${selected ? " reaction-schematic__join--selected" : ""}`;
  const symbol = join.closure === true ? "↺" : statusSymbol(join);
  const testId = `${testIdPrefix}-schematic-join-${join.key}`;
  const label = markerLabel(join);
  const closure = join.closure === true ? "true" : "false";
  const selectedAttributes = markerSelectedAttributes(selected);
  const content = (
    <>
      {`J${String(join.number)}`}
      {symbol === null ? null : <span aria-hidden="true"> {symbol}</span>}
    </>
  );
  return (
    <li className="reaction-schematic__marker">
      {onSelectJoin === undefined ? (
        <span
          className={className}
          data-testid={testId}
          data-status={join.status}
          data-closure={closure}
          {...selectedAttributes}
          aria-label={label}
        >
          {content}
        </span>
      ) : (
        <button
          type="button"
          className={className}
          data-testid={testId}
          data-status={join.status}
          data-closure={closure}
          {...selectedAttributes}
          aria-label={label}
          onClick={() => {
            onSelectJoin(join.key);
          }}
        >
          {content}
        </button>
      )}
    </li>
  );
}

/** The status symbol a non-resolved marker shows beside its number. */
function statusSymbol(join: ReactionSchematicJoin): string | null {
  if (join.status === "pending") return "…";
  if (join.status === "unavailable") return "×";
  return null;
}

/** A linear product's free end: the graph's start or finish, never a join. */
function FreeEnd({
  side,
  testIdPrefix,
}: {
  readonly side: "5prime" | "3prime";
  readonly testIdPrefix: string;
}): JSX.Element {
  const text = side === "5prime" ? "5′ free end" : "3′ free end";
  return (
    <li
      className="reaction-schematic__end"
      data-testid={`${testIdPrefix}-schematic-free-end-${side}`}
    >
      {text}
    </li>
  );
}
