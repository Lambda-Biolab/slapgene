/**
 * Readable callout badges for identified map markers.
 *
 * The pinned OVE fork draws a point marker as selection carets with no visible
 * identity, so closely spaced markers paint overlapping handles. This overlay
 * measures those drawn handles, the rendered annotation label boxes and its
 * own rendered badge boxes, then places a small label beside each marker; a
 * leader always starts at the drawn caret and ends at its badge. Pointer
 * activation stays on the adapter's existing marker layer and the legend
 * remains the accessible equivalent.
 */
import { useLayoutEffect, useMemo, useRef, useState, type JSX } from "react";

import {
  layoutMarkerCallouts,
  type CalloutObstacle,
  type MarkerCalloutAnchor,
} from "./map-marker-placement";
import {
  isDenseSiteSet,
  siteCalloutLabel,
  sitePriorityRank,
  type StaticMapMarker,
  type StaticMapSite,
} from "./map-selection-layers";

import "./map-marker-callouts.css";

interface MarkerEntry {
  readonly key: string;
  readonly label: string | null;
  readonly position: number;
  readonly priority: boolean;
  readonly priorityRank: number | undefined;
  readonly kind: "junction" | "site" | "annotation";
  readonly selected: boolean;
}

interface BadgeSize {
  readonly width: number;
  readonly height: number;
}

interface MeasuredCaret {
  readonly centreX: number;
  readonly centreY: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function calloutLabel(marker: StaticMapMarker): string | null {
  const label = marker.label;
  if (label === undefined || label === "") return null;
  return label;
}

function tokenClassOf(element: Element): string | null {
  for (const entry of element.classList) {
    if (entry.startsWith("og-map-marker--") || entry.startsWith("og-map-site-marker--")) {
      return entry;
    }
  }
  return null;
}

function measuredCaret(
  container: HTMLElement,
  layer: Element,
  shape: "circular" | "linear",
  overlay: DOMRect,
): MeasuredCaret | null {
  if (shape === "circular") {
    const handle =
      layer.querySelector<Element>(".vePolygonCaretHandle") ??
      layer.querySelector<Element>(".veCaret");
    if (handle === null) return null;
    return caretBox(handle, overlay);
  }
  const token = tokenClassOf(layer);
  if (token === null) return null;
  const caret = [...container.querySelectorAll<HTMLElement>(".veRowViewCaret")].find((node) =>
    node.classList.contains(token),
  );
  if (caret === undefined) return null;
  return caretBox(caret, overlay);
}

function caretBox(element: Element, overlay: DOMRect): MeasuredCaret {
  const box = element.getBoundingClientRect();
  return {
    centreX: box.left + box.width / 2 - overlay.left,
    centreY: box.top + box.height / 2 - overlay.top,
    left: box.left - overlay.left,
    top: box.top - overlay.top,
    width: box.width,
    height: box.height,
  };
}

function visibleLabelObstacles(
  container: HTMLElement,
  overlay: DOMRect,
): readonly CalloutObstacle[] {
  const scope = container.closest<HTMLElement>(".assembly-preview__stage") ?? container;
  const selectors = [
    ".veLabelText",
    ".veRowViewAxis",
    ".veCircularViewAxisNumber",
    ".sequenceNameText",
    ".veCircularViewMiddleOfVectorText",
    ".veCircularViewTextWrapper",
    ".assembly-preview__controls",
    ".assembly-preview__layer-tools",
    ".assembly-workspace__display",
  ];
  return selectors.flatMap((selector) =>
    [...scope.querySelectorAll<HTMLElement>(selector)].flatMap((node) => {
      const box = node.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return [];
      const style = window.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return [];
      return [
        {
          left: box.left - overlay.left,
          top: box.top - overlay.top,
          width: box.width,
          height: box.height,
          blocksLeader: true,
        },
      ];
    }),
  );
}

function sameCalloutSizes(
  current: Readonly<Record<string, BadgeSize>>,
  next: Readonly<Record<string, BadgeSize>>,
): boolean {
  const currentKeys = Object.keys(current);
  const nextKeys = Object.keys(next);
  if (currentKeys.length !== nextKeys.length) return false;
  return nextKeys.every((key) => {
    const left = current[key];
    const right = next[key];
    return (
      left !== undefined &&
      right !== undefined &&
      Math.abs(left.width - right.width) < 0.5 &&
      Math.abs(left.height - right.height) < 0.5
    );
  });
}

function markerEntries(
  markers: readonly StaticMapMarker[] | undefined,
  siteMarkers: readonly StaticMapMarker[] | undefined,
  length: number,
): readonly MarkerEntry[] {
  const seen = new Map<string, number>();
  return [...(markers ?? []), ...(siteMarkers ?? [])].flatMap((marker) => {
    if (marker.position < 0 || marker.position >= length) return [];
    const label = calloutLabel(marker);
    const baseKey = marker.id ?? `${label ?? "marker"}-${String(marker.position)}`;
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);
    return [
      {
        key: count === 0 ? baseKey : `${baseKey}-${String(count)}`,
        label,
        position: marker.position,
        priority: marker.priority === true,
        priorityRank: marker.priorityRank,
        kind: marker.kind ?? "annotation",
        // An explicit `selected: false` (preparation cuts) wins over priority;
        // legacy priority markers without the flag remain selected.
        selected:
          marker.selected === true || (marker.priority === true && marker.selected !== false),
      },
    ];
  });
}

function sameAnchors(
  current: readonly MarkerCalloutAnchor[],
  next: readonly MarkerCalloutAnchor[],
): boolean {
  return (
    current.length === next.length &&
    current.every((entry, index) => {
      const other = next[index];
      return (
        other !== undefined &&
        entry.key === other.key &&
        entry.label === other.label &&
        entry.priority === other.priority &&
        entry.priorityRank === other.priorityRank &&
        Math.abs(entry.x - other.x) < 0.5 &&
        Math.abs(entry.y - other.y) < 0.5
      );
    })
  );
}

function sameObstacles(
  current: readonly CalloutObstacle[],
  next: readonly CalloutObstacle[],
): boolean {
  return (
    current.length === next.length &&
    current.every((entry, index) => {
      const other = next[index];
      return (
        other !== undefined &&
        Math.abs(entry.left - other.left) < 0.5 &&
        Math.abs(entry.top - other.top) < 0.5 &&
        Math.abs(entry.width - other.width) < 0.5 &&
        Math.abs(entry.height - other.height) < 0.5
      );
    })
  );
}

function calloutClassName(
  priority: boolean,
  crowded: boolean,
  kind: MarkerEntry["kind"],
  selected: boolean,
): string {
  const classes = ["map-marker-callout"];
  if (priority) classes.push("map-marker-callout--priority");
  if (selected) classes.push("map-marker-callout--selected");
  if (kind === "site") classes.push("map-marker-callout--site");
  if (crowded) classes.push("map-marker-callout--crowded");
  return classes.join(" ");
}

export function MapMarkerCallouts({
  markers,
  siteMarkers,
  length,
  shape,
  measureToken,
}: {
  readonly markers: readonly StaticMapMarker[] | undefined;
  /** Selected/preparation site markers drawn beside the junction markers. */
  readonly siteMarkers?: readonly StaticMapMarker[] | undefined;
  readonly length: number;
  readonly shape: "circular" | "linear";
  /** Changes whenever the map remounts or fits, forcing a fresh measurement. */
  readonly measureToken?: string | number | undefined;
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [anchors, setAnchors] = useState<readonly MarkerCalloutAnchor[]>([]);
  const [obstacles, setObstacles] = useState<readonly CalloutObstacle[]>([]);
  const [badgeSizes, setBadgeSizes] = useState<Readonly<Record<string, BadgeSize>>>({});
  const entries = markerEntries(markers, siteMarkers, length);
  const entrySignature = entries
    .map(
      (entry) =>
        `${entry.key}:${String(entry.position)}:${entry.label ?? ""}:${entry.priority ? "1" : "0"}:${String(entry.priorityRank ?? "")}:${entry.kind}:${entry.selected ? "1" : "0"}`,
    )
    .join("\u0000");
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    const update = (): void => {
      const rect = element.getBoundingClientRect();
      setSize((current) =>
        Math.abs(current.width - rect.width) < 1 && Math.abs(current.height - rect.height) < 1
          ? current
          : { width: rect.width, height: rect.height },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return (): void => {
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const element = ref.current;
    const container = element?.parentElement ?? null;
    const expected = entriesRef.current.flatMap((entry, layerIndex) =>
      entry.label === null
        ? []
        : [
            {
              key: entry.key,
              label: entry.label,
              priority: entry.priority,
              priorityRank: entry.priorityRank,
              layerIndex,
            },
          ],
    );
    if (element === null || container === null || expected.length === 0) {
      setAnchors((current) => (current.length === 0 ? current : []));
      setObstacles((current) => (current.length === 0 ? current : []));
      return undefined;
    }
    let cancelled = false;
    let frame = 0;
    let attempts = 0;

    const measure = (): void => {
      if (cancelled) return;
      const overlay = element.getBoundingClientRect();
      const layers = [
        ...container.querySelectorAll<HTMLElement>(".veSelectionLayer.og-map-overlay-marker"),
      ];
      const measured: MarkerCalloutAnchor[] = [];
      const caretObstacles: CalloutObstacle[] = [];
      for (const entry of expected) {
        const layer = layers[entry.layerIndex];
        if (layer === undefined) continue;
        const caret = measuredCaret(container, layer, shape, overlay);
        if (caret === null) continue;
        measured.push({
          key: entry.key,
          label: entry.label,
          x: caret.centreX,
          y: caret.centreY,
          priority: entry.priority,
          ...(entry.priorityRank === undefined ? {} : { priorityRank: entry.priorityRank }),
        });
        if (caret.width > 0 && caret.height > 0) {
          caretObstacles.push({
            key: entry.key,
            left: caret.left,
            top: caret.top,
            width: caret.width,
            height: caret.height,
          });
        }
      }
      const measuredObstacles = [...visibleLabelObstacles(container, overlay), ...caretObstacles];
      setAnchors((current) => (sameAnchors(current, measured) ? current : measured));
      setObstacles((current) =>
        sameObstacles(current, measuredObstacles) ? current : measuredObstacles,
      );
      if (measured.length === expected.length) return;
      if (attempts < 30) {
        attempts += 1;
        frame = window.requestAnimationFrame(measure);
      }
    };

    const schedule = (): void => {
      if (cancelled || frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const mutations = new MutationObserver((records) => {
      // The overlay sits beside the OVE mount; only OVE-side changes can move
      // a caret or a rendered label.
      if (records.every((record) => element.contains(record.target))) return;
      attempts = 0;
      schedule();
    });
    const resizes = new ResizeObserver(schedule);
    window.addEventListener("resize", schedule);
    measure();
    mutations.observe(container, {
      attributes: true,
      attributeFilter: ["class", "d", "points", "style", "transform"],
      childList: true,
      subtree: true,
    });
    resizes.observe(element);
    return (): void => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      mutations.disconnect();
      resizes.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [entrySignature, length, measureToken, shape, size.height, size.width]);

  const sizedAnchors = useMemo(
    () =>
      anchors.map((anchor) => {
        const measured = badgeSizes[anchor.key];
        return measured === undefined
          ? anchor
          : { ...anchor, width: measured.width, height: measured.height };
      }),
    [anchors, badgeSizes],
  );
  const kindByKey = useMemo(() => {
    const kinds = new Map<string, MarkerEntry>();
    for (const entry of entries) kinds.set(entry.key, entry);
    return kinds;
  }, [entries]);
  const positions = useMemo(
    () =>
      layoutMarkerCallouts(sizedAnchors, shape, size.width, size.height, {
        obstacles,
      }),
    [obstacles, shape, size.height, size.width, sizedAnchors],
  );
  const badgeSignature = positions
    .map((position) => `${position.key}:${position.label}`)
    .join("\u0000");
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const next: Record<string, BadgeSize> = {};
    for (const node of element.querySelectorAll<HTMLElement>(".map-marker-callout")) {
      const key = node.dataset["calloutKey"];
      if (key === undefined) continue;
      const box = node.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      next[key] = { width: box.width, height: box.height };
    }
    setBadgeSizes((current) => (sameCalloutSizes(current, next) ? current : next));
  }, [badgeSignature]);

  const crowded = positions.filter((position) => position.crowded).length;
  if (positions.length === 0)
    return (
      <div
        ref={ref}
        className="map-marker-callouts"
        aria-hidden="true"
        data-callout-count="0"
        data-callout-crowded="0"
      />
    );
  return (
    <div
      ref={ref}
      className="map-marker-callouts"
      aria-hidden="true"
      data-callout-count={positions.length}
      data-callout-crowded={crowded}
    >
      <svg
        className="map-marker-callouts__leaders"
        viewBox={`0 0 ${String(size.width)} ${String(size.height)}`}
        preserveAspectRatio="none"
        focusable="false"
      >
        {positions.map((position) => (
          <line
            key={position.key}
            className={
              position.priority
                ? "map-marker-callouts__leader map-marker-callouts__leader--priority"
                : "map-marker-callouts__leader"
            }
            x1={(position.anchorLeftPercent / 100) * size.width}
            y1={(position.anchorTopPercent / 100) * size.height}
            x2={(position.leftPercent / 100) * size.width}
            y2={(position.topPercent / 100) * size.height}
          />
        ))}
      </svg>
      {positions.map((position) => {
        const entry = kindByKey.get(position.key);
        const kind = entry?.kind ?? "annotation";
        const selected = entry?.selected === true || position.priority;
        return (
          <span
            key={position.key}
            className={calloutClassName(position.priority, position.crowded, kind, selected)}
            data-callout-key={position.key}
            data-callout-kind={kind}
            data-crowded={position.crowded ? "true" : undefined}
            data-priority={position.priority ? "true" : undefined}
            data-selected={selected ? "true" : undefined}
            data-testid={`map-marker-callout-${position.key}`}
            title={position.label}
            style={{
              left: `${String(position.leftPercent)}%`,
              top: `${String(position.topPercent)}%`,
            }}
          >
            {position.label}
          </span>
        );
      })}
    </div>
  );
}

/**
 * The accessible site legend.
 *
 * Dense repeated-enzyme maps cannot show every OVE cut-site label without
 * collisions; this groups all sites by enzyme and lists every occurrence by
 * its stable key and 1-based coordinate, with the selected/preparation state
 * named in text and `aria-current` rather than colour alone.
 */
export function MapSiteLegend({
  sites,
  selectedSiteKeys = [],
  onSiteSelect,
  testId,
}: {
  readonly sites: readonly StaticMapSite[];
  readonly selectedSiteKeys?: readonly string[] | undefined;
  readonly onSiteSelect?: ((key: string) => void) | undefined;
  readonly testId?: string | undefined;
}): JSX.Element | null {
  const selected = new Set(selectedSiteKeys);
  const dense = isDenseSiteSet(sites);
  if (sites.length === 0 || !dense) return null;
  const groups = new Map<string, StaticMapSite[]>();
  for (const site of sites) {
    const group = groups.get(site.enzyme);
    if (group === undefined) groups.set(site.enzyme, [site]);
    else group.push(site);
  }
  return (
    <details
      className="map-site-legend"
      data-testid={testId === undefined ? "map-site-legend" : `${testId}-site-legend`}
      data-site-count={sites.length}
      data-site-groups={groups.size}
      data-site-dense="true"
    >
      <summary>
        Enzyme sites ({sites.length} across {groups.size} enzyme{groups.size === 1 ? "" : "s"})
      </summary>
      <div className="map-site-legend__groups">
        {[...groups.entries()].map(([enzyme, entries]) => (
          <section
            key={enzyme}
            className="map-site-legend__group"
            data-enzyme={enzyme}
            aria-label={`${enzyme}: ${entries.length} site${entries.length === 1 ? "" : "s"}`}
          >
            <h4>
              {enzyme} ({entries.length})
            </h4>
            <ul>
              {entries.map((site) => {
                const isSelected = selected.has(site.key) || site.selected === true;
                const rank = sitePriorityRank(site, selected);
                const text = `${siteCalloutLabel(site)}${rank <= 2 ? (rank === 0 ? " · preparation" : " · selected") : ""}`;
                return (
                  <li
                    key={site.key}
                    className={
                      isSelected
                        ? "map-site-legend__item map-site-legend__item--selected"
                        : "map-site-legend__item"
                    }
                    data-site-key={site.key}
                    data-selected={isSelected ? "true" : undefined}
                    data-priority-rank={rank}
                  >
                    {onSiteSelect === undefined ? (
                      <span aria-current={isSelected ? "true" : undefined}>{text}</span>
                    ) : (
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => {
                          onSiteSelect(site.key);
                        }}
                      >
                        {text}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </details>
  );
}
