/**
 * The linear overview under the Sequence view.
 *
 * It is a read-only static OVE map of the active document: no session and no
 * command sink. The strip is linear even for a circular
 * molecule, so it lines up with the sequence row box and shows the document's
 * features and primers across the whole length. Two highlight groups ride the
 * fork's own selection channel: the residue range the row box currently shows
 * (light) and the core selection (accent). It updates as the row view scrolls
 * and as the selection changes, and it never edits the document.
 *
 * The shell passes the range from the adapter's `visibleRange` seam, so the
 * block is computed from OVE's rendered rows rather than a pixel guess.
 *
 * A click on a feature selects its segments; a click in a gap selects the one
 * base. The shell then reveals the selection in the sequence row and the map,
 * so the overview is a navigation control as well as a context strip.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type MouseEvent,
  type RefObject,
} from "react";
import { isRangeSpan, type Feature, type MoleculeDocument, type Span } from "@slapgene/core";
import {
  type DocumentProjectionSnapshot,
  type MapDisplayOptions,
  type VisibleResidueRange,
} from "@slapgene/ove-adapter";
import { ANNOTATION_COLOR_PALETTE, tokenValue } from "@slapgene/ui";

import { decorateSequenceLabels } from "./sequence-label-decoration";
import {
  OVERVIEW_METRICS,
  overviewBarLabelPadding,
  overviewHeightBudget,
  overviewLayout,
  type OverviewFeatureEntry,
  type OverviewLayout,
  type OverviewPrimerEntry,
} from "./sequence-overview-model";
import {
  StaticMapPreview,
  type StaticMapHighlightGroup,
  type StaticMapHighlightSpan,
} from "./StaticMapPreview";

import "./sequence-minimap.css";

/** The overview strip: features and primers are the context, cuts are noise. */
const MINI_DISPLAY: MapDisplayOptions = Object.freeze({
  showEnzymes: false,
  showFeatures: true,
  showPrimers: true,
  showTranslationsAndOrfs: false,
  showColors: false,
  showLocations: true,
});

/**
 * The overview draws no external label rows. OVE's LinearView stacks one label
 * row per horizontal collision, which for dense features exceeds the fixed
 * strip height and clips the drawn bars and axis. The feature/primer bars still
 * draw with their in-bar names and title tooltips, and the list below names
 * every annotation in full.
 */
const MINI_LABEL_VISIBILITY: Readonly<Record<string, boolean>> = Object.freeze({
  features: false,
  primers: false,
});

interface SequenceMiniMapProps {
  readonly document: MoleculeDocument;
  /**
   * The document's shared parsed/binding snapshot, when the pane's session has
   * one. Ignored unless its source is this exact document object; standalone
   * previews fall back to the adapter's own resolution.
   */
  readonly preparedProjection?: DocumentProjectionSnapshot | null;
  /** The range the sequence row box shows, or null before OVE renders it. */
  readonly viewport: VisibleResidueRange | null;
  /** The core selection in this document. */
  readonly selectionSpans: readonly Span[];
  /** The selected feature, when the shell's entity selection is a feature. */
  readonly selectedFeatureId?: string | null;
  /** What a click on the strip selects: a feature or the one clicked base. */
  readonly onSeek: (selection: OverviewSeek) => void;
  /** Hide the strip without unmounting its read-only OVE surface. */
  readonly hidden?: boolean;
}

/** A click on the overview: the feature it hit, or the bare base. */
export interface OverviewSeek {
  readonly spans: readonly Span[];
  readonly featureId: string | null;
}

/** The selection's range spans as half-open highlight spans. */
function selectionRanges(spans: readonly Span[]): readonly StaticMapHighlightSpan[] {
  return spans.filter(isRangeSpan).map((span) => ({ start: span.start, end: span.end }));
}

/** One feature's segments in core coordinates. */
function featureSpans(feature: Feature): readonly Span[] {
  return feature.location.segments.map((segment) => ({
    kind: "range" as const,
    start: segment.start,
    end: segment.end,
  }));
}

function featureLabel(entry: OverviewFeatureEntry): string {
  const name = entry.feature.name === "" ? entry.feature.id : entry.feature.name;
  return entry.duplicateName ? `${name} (#${String(entry.occurrence)})` : name;
}

/** The feature or base a click asks for: exact annotation identity first. */
function seekTarget(
  event: MouseEvent<HTMLElement>,
  length: number,
  features: readonly Feature[],
): OverviewSeek | null {
  if (length <= 0) return null;
  const target = event.target;
  if (target instanceof Element) {
    const annotation = target.closest("[data-id]");
    const id = annotation?.getAttribute("data-id") ?? null;
    if (id !== null) {
      const feature = features.find((candidate) => candidate.id === id);
      if (feature !== undefined) {
        return { spans: featureSpans(feature), featureId: feature.id };
      }
    }
  }
  const linear = event.currentTarget.querySelector<HTMLElement>(".veLinearView");
  if (linear === null) return null;
  const row = linear.querySelector<HTMLElement>(".veRowItem");
  const rect = (row ?? linear).getBoundingClientRect();
  if (rect.width <= 0) return null;
  const fraction = (event.clientX - rect.left) / rect.width;
  const base = Math.min(length - 1, Math.max(0, Math.floor(fraction * length)));
  return {
    spans: [{ kind: "range", start: base, end: Math.min(base + 1, length) }],
    featureId: null,
  };
}

/** The viewport and selection passes, in draw order (selection last). */
function highlightGroups(
  viewport: VisibleResidueRange | null,
  selection: readonly StaticMapHighlightSpan[],
): readonly StaticMapHighlightGroup[] {
  const groups: StaticMapHighlightGroup[] = [];
  if (viewport !== null && viewport.end > viewport.start) {
    groups.push({
      spans: [viewport],
      token: "--og-color-accent",
      className: "sequence-minimap__viewport",
    });
  }
  if (selection.length > 0) {
    groups.push({
      spans: selection,
      token: "--og-color-accent",
      className: "sequence-minimap__selection",
    });
  }
  return groups;
}

function useSequenceLabelDecoration(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return undefined;
    const root = document.querySelector<HTMLElement>(".workspace") ?? document.body;
    if (root === null) return undefined;
    let scheduled = false;
    const decorate = (): void => {
      scheduled = false;
      decorateSequenceLabels(root);
    };
    const schedule = (): void => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(decorate);
    };
    decorate();
    const observer = new MutationObserver(schedule);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    const onResize = (): void => {
      schedule();
    };
    if (typeof window !== "undefined") window.addEventListener("resize", onResize);
    return (): void => {
      observer.disconnect();
      if (typeof window !== "undefined") window.removeEventListener("resize", onResize);
    };
  }, [enabled]);
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

interface OverviewBarLabel {
  readonly key: string;
  readonly kind: "feature" | "primer";
  readonly id: string;
  readonly label: string;
  readonly strand: "forward" | "reverse";
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly color: string;
}

function relativeLuminance(color: string): number | null {
  const match =
    /rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)/u.exec(color);
  if (match === null) return null;
  const channels = [match[1], match[2], match[3]].map((part) => Number(part) / 255);
  const linear = (channel: number): number =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  const red = linear(channels[0] ?? 0);
  const green = linear(channels[1] ?? 0);
  const blue = linear(channels[2] ?? 0);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

const OVERVIEW_DARK_INK =
  ANNOTATION_COLOR_PALETTE.find((choice) => choice.name === "Black")?.value ??
  tokenValue("--og-color-ove-text", "light");
const OVERVIEW_LIGHT_INK = tokenValue("--og-color-ove-surface", "light");
// Reason: choose the ink that gives the stronger contrast on the fill, not a
// fixed luminance threshold: mid-luminance green needs dark ink while blue
// still needs light ink (4.5:1 text target on either side of the crossover).
const OVERVIEW_INK_CROSSOVER_LUMINANCE = 0.1791;

function overviewLabelColor(fill: string): string {
  const luminance = relativeLuminance(fill);
  if (luminance === null) return "var(--og-color-ove-text)";
  return luminance > OVERVIEW_INK_CROSSOVER_LUMINANCE ? OVERVIEW_DARK_INK : OVERVIEW_LIGHT_INK;
}

interface BarBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function barBoxInMap(mapRect: DOMRect, path: SVGElement): BarBox | null {
  const rect = path.getBoundingClientRect();
  const left = Math.max(0, rect.left - mapRect.left);
  const right = Math.min(mapRect.width, rect.right - mapRect.left);
  const top = Math.max(0, rect.top - mapRect.top);
  const bottom = Math.min(mapRect.height, rect.bottom - mapRect.top);
  if (right - left <= 4 || bottom - top <= 2) return null;
  const round = (value: number): number => Math.round(value * 10) / 10;
  return {
    left: round(left),
    top: round(top),
    width: round(right - left),
    height: round(bottom - top),
  };
}

function barFill(path: SVGElement): string {
  return typeof getComputedStyle === "function"
    ? getComputedStyle(path).fill
    : (path.getAttribute("fill") ?? "");
}

function visibleLanesFor(
  kind: "feature" | "primer",
  strand: "forward" | "reverse",
  layout: OverviewLayout,
): number {
  if (kind === "feature") return layout.visibleFeatureLanes;
  return strand === "reverse" ? layout.visibleReversePrimerLanes : layout.visibleForwardPrimerLanes;
}

// eslint-disable-next-line complexity -- resolves one rendered OVE bar into its bounded overlay label
function barLabelFor(
  position: SVGElement,
  kind: "feature" | "primer",
  features: ReadonlyMap<string, OverviewFeatureEntry>,
  primers: ReadonlyMap<string, OverviewPrimerEntry>,
  layout: OverviewLayout,
  mapRect: DOMRect,
): OverviewBarLabel | null {
  const id = position.querySelector("[data-id]")?.getAttribute("data-id") ?? "";
  if (id === "") return null;
  const feature = kind === "feature" ? features.get(id) : undefined;
  const primer = kind === "primer" ? primers.get(id) : undefined;
  if (feature === undefined && primer === undefined) return null;
  const lane = feature?.lane ?? primer?.lane ?? 0;
  const strand = feature?.feature.strand ?? primer?.strand ?? "forward";
  if (lane >= visibleLanesFor(kind, strand, layout)) return null;
  const path = position.querySelector("path");
  if (path === null) return null;
  const box = barBoxInMap(mapRect, path);
  if (box === null) return null;
  const label = feature !== undefined ? featureLabel(feature) : (primer?.primer.name ?? "");
  if (label.trim() === "") return null;
  return {
    key: `${kind}:${id}:${String(Math.round(box.left))}:${String(Math.round(box.top))}`,
    kind,
    id,
    label,
    strand,
    ...box,
    color: overviewLabelColor(barFill(path)),
  };
}

/**
 * Read the rendered OVE annotation bars and place readable HTML labels inside
 * them. OVE's SVG in-bar truncation depends on a body-level measurement probe
 * and collapses narrow bars to nothing; measuring the real bar boxes here
 * keeps the overview labels readable at 10px and clipped inside their own bar
 * without touching the global probe or the pinned fork.
 */
function measureOverviewBarLabels(
  map: HTMLElement,
  layout: OverviewLayout,
): readonly OverviewBarLabel[] {
  const mapRect = map.getBoundingClientRect();
  if (mapRect.width <= 0 || mapRect.height <= 0) return [];
  const preview = map.querySelector(".sequence-minimap__preview");
  if (preview === null) return [];
  const features = new Map(layout.features.map((entry) => [entry.feature.id, entry]));
  const primers = new Map(layout.primers.map((entry) => [entry.primer.id, entry]));
  const labels: OverviewBarLabel[] = [];
  const containers = preview.querySelectorAll<HTMLElement>(
    ".veRowViewFeaturesContainer, .veRowViewPrimersContainer",
  );
  for (const container of containers) {
    const kind = container.classList.contains("veRowViewFeaturesContainer") ? "feature" : "primer";
    for (const position of container.querySelectorAll<SVGElement>(".veRowViewAnnotationPosition")) {
      const label = barLabelFor(position, kind, features, primers, layout, mapRect);
      if (label !== null) labels.push(label);
    }
  }
  labels.sort((first, second) => first.top - second.top || first.left - second.left);
  return labels;
}

function barLabelSignature(label: OverviewBarLabel): string {
  return [
    label.key,
    label.kind,
    label.id,
    label.label,
    label.strand,
    String(label.left),
    String(label.top),
    String(label.width),
    String(label.height),
    label.color,
  ].join("|");
}

function sameBarLabels(
  current: readonly OverviewBarLabel[],
  next: readonly OverviewBarLabel[],
): boolean {
  if (current.length !== next.length) return false;
  return current.every((entry, index) => {
    const other = next[index];
    return other !== undefined && barLabelSignature(entry) === barLabelSignature(other);
  });
}

function useOverviewBudget(): number {
  const [budget, setBudget] = useState<number>(() =>
    overviewHeightBudget(typeof window === "undefined" ? 1000 : window.innerHeight),
  );
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const update = (): void => {
      setBudget(overviewHeightBudget(window.innerHeight));
    };
    update();
    window.addEventListener("resize", update);
    return (): void => {
      window.removeEventListener("resize", update);
    };
  }, []);
  return budget;
}

function useOverviewBarLabels(layout: OverviewLayout): {
  readonly mapRef: RefObject<HTMLDivElement>;
  readonly labels: readonly OverviewBarLabel[];
} {
  const mapRef = useRef<HTMLDivElement>(null);
  const [labels, setLabels] = useState<readonly OverviewBarLabel[]>([]);
  useIsomorphicLayoutEffect(() => {
    const map = mapRef.current;
    if (map === null) return undefined;
    let disposed = false;
    let frame = 0;
    const update = (): void => {
      if (disposed) return;
      const next = measureOverviewBarLabels(map, layout);
      setLabels((current) => (sameBarLabels(current, next) ? current : next));
    };
    const schedule = (): void => {
      if (disposed || frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    update();
    const preview = map.querySelector(".sequence-minimap__preview");
    const resize =
      typeof ResizeObserver === "function" ? new ResizeObserver(() => schedule()) : null;
    resize?.observe(map);
    if (preview !== null) resize?.observe(preview);
    const mutation = typeof MutationObserver === "function" ? new MutationObserver(schedule) : null;
    if (mutation !== null) {
      mutation.observe(preview ?? map, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style", "transform", "width", "height", "class"],
      });
    }
    return (): void => {
      disposed = true;
      if (frame !== 0) cancelAnimationFrame(frame);
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, [layout]);
  return { mapRef, labels };
}

function laneOverflowNotes(layout: OverviewLayout): readonly string[] {
  const notes: string[] = [];
  const add = (visible: number, total: number, name: string): void => {
    if (total > visible) notes.push(`${String(visible)} of ${String(total)} ${name}`);
  };
  add(layout.visibleFeatureLanes, layout.featureLaneCount, "feature lanes");
  add(layout.visibleForwardPrimerLanes, layout.forwardPrimerLaneCount, "forward primer lanes");
  add(layout.visibleReversePrimerLanes, layout.reversePrimerLaneCount, "reverse primer lanes");
  return notes;
}

function overviewLaneStyle(layout: OverviewLayout): CSSProperties {
  return {
    "--sequence-minimap-feature-max-height": `${String(
      layout.visibleFeatureLanes * OVERVIEW_METRICS.OVERVIEW_FEATURE_LANE_HEIGHT,
    )}px`,
    "--sequence-minimap-primer-max-height": `${String(
      Math.max(layout.visibleForwardPrimerLanes, layout.visibleReversePrimerLanes) *
        OVERVIEW_METRICS.OVERVIEW_PRIMER_LANE_HEIGHT,
    )}px`,
  } as CSSProperties;
}

function OverviewHeader({
  layout,
  selected,
}: {
  readonly layout: OverviewLayout;
  readonly selected: OverviewFeatureEntry | null;
}): JSX.Element | null {
  const annotationCount = layout.features.length + layout.primers.length;
  if (annotationCount === 0) return null;
  const notes = laneOverflowNotes(layout);
  const noteText = notes.length === 0 ? "" : ` · showing ${notes.join(", ")}`;
  return (
    <div className="sequence-minimap__header">
      <span className="sequence-minimap__summary" data-testid="sequence-minimap-summary">
        {`${String(layout.features.length)} features · ${String(layout.primers.length)} primers${noteText}`}
      </span>
      {selected === null ? null : (
        <span
          className="sequence-minimap__selected"
          data-testid="sequence-minimap-selected"
          data-feature-id={selected.feature.id}
        >
          {`Selected: ${featureLabel(selected)} · ${selected.rangeLabel}`}
        </span>
      )}
    </div>
  );
}

function OverviewAnnotationList({
  layout,
  selectedFeatureId,
  onSeek,
}: {
  readonly layout: OverviewLayout;
  readonly selectedFeatureId: string | null;
  readonly onSeek: (selection: OverviewSeek) => void;
}): JSX.Element | null {
  const annotationCount = layout.features.length + layout.primers.length;
  if (annotationCount === 0) return null;
  const primerSummary =
    layout.primers.length > 0 ? `, ${String(layout.primers.length)} primers` : "";
  return (
    <details className="sequence-minimap__disclosure" data-testid="sequence-minimap-disclosure">
      <summary className="sequence-minimap__disclosure-summary">
        {`All annotations (${String(layout.features.length)} features${primerSummary})`}
      </summary>
      <ul
        className="sequence-minimap__list"
        aria-label="Sequence annotations"
        data-testid="sequence-minimap-list"
      >
        {layout.features.map((entry) => (
          <OverviewFeatureItem
            key={`feature:${entry.feature.id}`}
            entry={entry}
            selected={entry.feature.id === selectedFeatureId}
            onSeek={onSeek}
          />
        ))}
        {layout.primers.map((entry) => (
          <OverviewPrimerItem key={`primer:${entry.primer.id}`} entry={entry} onSeek={onSeek} />
        ))}
      </ul>
    </details>
  );
}

function OverviewFeatureItem({
  entry,
  selected,
  onSeek,
}: {
  readonly entry: OverviewFeatureEntry;
  readonly selected: boolean;
  readonly onSeek: (selection: OverviewSeek) => void;
}): JSX.Element {
  const meta =
    `${entry.feature.type} · ${entry.feature.strand} · ${entry.rangeLabel}` +
    ` · lane ${String(entry.lane + 1)}`;
  return (
    <li>
      <button
        type="button"
        className={
          selected
            ? "sequence-minimap__item sequence-minimap__item--selected"
            : "sequence-minimap__item"
        }
        data-testid="sequence-minimap-feature-item"
        data-feature-id={entry.feature.id}
        data-feature-occurrence={entry.occurrence}
        data-feature-lane={entry.lane}
        data-feature-range={entry.rangeLabel}
        aria-current={selected ? "true" : undefined}
        title={`${entry.feature.name} · ${entry.feature.id} · ${entry.rangeLabel}`}
        onClick={() => {
          onSeek({ spans: featureSpans(entry.feature), featureId: entry.feature.id });
        }}
      >
        <span className="sequence-minimap__item-name">{featureLabel(entry)}</span>
        <span className="sequence-minimap__item-meta">{meta}</span>
      </button>
    </li>
  );
}

function OverviewPrimerItem({
  entry,
  onSeek,
}: {
  readonly entry: OverviewPrimerEntry;
  readonly onSeek: (selection: OverviewSeek) => void;
}): JSX.Element {
  const meta = `primer · ${entry.strand} · ${entry.rangeLabel} · lane ${String(entry.lane + 1)}`;
  return (
    <li>
      <button
        type="button"
        className="sequence-minimap__item"
        data-testid="sequence-minimap-primer-item"
        data-primer-id={entry.primer.id}
        data-primer-lane={entry.lane}
        title={`${entry.primer.name} · ${entry.primer.id} · ${entry.rangeLabel}`}
        onClick={() => {
          onSeek({
            spans: [{ kind: "range", start: entry.binding.start, end: entry.binding.end }],
            featureId: null,
          });
        }}
      >
        <span className="sequence-minimap__item-name">{entry.primer.name}</span>
        <span className="sequence-minimap__item-meta">{meta}</span>
      </button>
    </li>
  );
}

function overviewMeasures(
  layout: OverviewLayout,
  viewport: VisibleResidueRange | null,
  selectionCount: number,
  barLabelCount: number,
): Readonly<Record<string, string | number>> {
  return {
    "viewport-start": viewport?.start ?? -1,
    "viewport-end": viewport?.end ?? -1,
    "viewport-bases": viewport === null ? 0 : viewport.end - viewport.start,
    "selection-spans": selectionCount,
    "label-groups": Object.values(MINI_LABEL_VISIBILITY).filter(Boolean).length,
    "feature-count": layout.features.length,
    "primer-count": layout.primers.length,
    "feature-lanes": layout.featureLaneCount,
    "visible-feature-lanes": layout.visibleFeatureLanes,
    "overview-height": layout.height,
    "lane-budget": layout.heightBudget,
    "bar-labels": barLabelCount,
  };
}

export function SequenceMiniMap({
  document,
  preparedProjection = null,
  viewport,
  selectionSpans,
  selectedFeatureId = null,
  onSeek,
  hidden = false,
}: SequenceMiniMapProps): JSX.Element | null {
  useSequenceLabelDecoration(!hidden);
  const budget = useOverviewBudget();
  const layout = useMemo(
    () => overviewLayout(document, budget, preparedProjection),
    [document, budget, preparedProjection],
  );
  const { mapRef, labels: barLabels } = useOverviewBarLabels(layout);
  if (document.molecule !== "dna") return null;
  const selection = selectionRanges(selectionSpans);
  const selected = layout.features.find((entry) => entry.feature.id === selectedFeatureId) ?? null;
  return (
    <section
      className={hidden ? "sequence-minimap sequence-minimap--hidden" : "sequence-minimap"}
      data-testid="sequence-minimap"
      data-feature-count={layout.features.length}
      data-primer-count={layout.primers.length}
      data-feature-lanes={layout.featureLaneCount}
      data-visible-feature-lanes={layout.visibleFeatureLanes}
      data-visible-forward-primer-lanes={layout.visibleForwardPrimerLanes}
      data-visible-reverse-primer-lanes={layout.visibleReversePrimerLanes}
      data-lanes-overflow={layout.lanesOverflow ? "true" : "false"}
      data-overview-height={layout.height}
      data-lane-budget={layout.heightBudget}
      data-selected-feature={selected?.feature.id ?? ""}
      style={overviewLaneStyle(layout)}
      aria-label="Sequence overview: click a feature or position to show it in both views"
      title="Click a feature or position to show it in both views"
    >
      <OverviewHeader layout={layout} selected={selected} />
      <div
        className="sequence-minimap__map"
        ref={mapRef}
        onClickCapture={(event) => {
          const target = seekTarget(event, document.residues.length, document.features);
          if (target !== null) onSeek(target);
        }}
      >
        <StaticMapPreview
          document={document}
          preparedProjection={preparedProjection}
          label="Overview"
          testId="sequence-minimap-map"
          height={layout.height}
          className="sequence-minimap__preview"
          display={MINI_DISPLAY}
          orientation="linear"
          annotationLabelVisibility={MINI_LABEL_VISIBILITY}
          highlightGroups={highlightGroups(viewport, selection)}
          measures={overviewMeasures(layout, viewport, selection.length, barLabels.length)}
        />
        <div
          className="sequence-minimap__bar-labels"
          data-testid="sequence-minimap-bar-labels"
          aria-hidden="true"
        >
          {barLabels.map((label) => {
            const padding = overviewBarLabelPadding(label.width, label.strand);
            return (
              <span
                key={label.key}
                className="sequence-minimap__bar-label"
                data-strand={label.strand}
                {...(label.kind === "feature"
                  ? { "data-feature-id": label.id }
                  : { "data-primer-id": label.id })}
                style={{
                  left: `${String(label.left)}px`,
                  top: `${String(label.top)}px`,
                  width: `${String(label.width)}px`,
                  height: `${String(label.height)}px`,
                  lineHeight: `${String(label.height)}px`,
                  paddingLeft: `${String(padding.left)}px`,
                  paddingRight: `${String(padding.right)}px`,
                  color: label.color,
                }}
              >
                {label.label}
              </span>
            );
          })}
        </div>
      </div>
      <OverviewAnnotationList
        layout={layout}
        selectedFeatureId={selectedFeatureId}
        onSeek={onSeek}
      />
    </section>
  );
}
