/**
 * Pointer and selection read-outs drawn over an OVE surface.
 *
 * OVE's own caret and selection layers carry native `title` strings, but the
 * sequence views need SnapGene's visible pills: the base under the pointer and
 * the selected range. This module owns two absolutely positioned labels inside
 * the surface host; it never reads or writes the document, the store or OVE's
 * selection. The caller supplies the selection text from core's readout.
 *
 * Pointer positions come from the rendered rows: each `[data-row-number]` row's
 * sequence text gives the row's base count and the real character width. The
 * row wrapper `.ve-row-item-sequence` spans the full uniform row, even on a
 * short trailing row, so its rendered width divided by the character width
 * gives the full-row base count. A row starts at its 0-based row number times
 * that count, so a trailing short row stays anchored and rows virtualized out
 * of the DOM do not shift later rows. A pane with no rows (a circular map)
 * shows no hover pill.
 *
 * Hover reports the rendered base cell containing the pointer (floor of the
 * pointer's offset from the sequence start). That is deliberately geometric:
 * OVE's click handler rounds to the nearest caret boundary, while the hover
 * pill names the base cell actually under the pointer. The pill is anchored to
 * that cell's center, not to the pointer's arbitrary position inside it. The
 * selection pill stays centered over the rendered selection layer.
 */

import { circularBaseNumber } from "./circular-base.js";

const ROW_SELECTOR = "[data-row-number]";
const ROW_SEQUENCE_SELECTOR = ".ve-row-item-sequence";
const ROW_TEXT_SELECTOR = ".rowViewTextContainer";
const SELECTION_SELECTORS = [
  ".veRowViewSelectionLayer",
  ".veCircularViewSelectionLayer",
  ".veSelectionLayer",
];
/**
 * Classes OVE places on the document selection layer itself. Every overlay that
 * shares a selection selector (cutsite, search, mismatch, alignment or a
 * persistent highlight) adds its own class, so only layers made of these
 * internal document-selection classes can anchor the pill.
 */
const DOCUMENT_SELECTION_CLASSES = new Set([
  "veSelectionLayer",
  "veRowViewSelectionLayer",
  "veCircularViewSelectionLayer",
  "notCaret",
  "isTrueStart",
  "isTrueEnd",
]);
/** The fork's default row character width (`constants/rowviewContants`). */
const DEFAULT_ROW_CHAR_WIDTH = 9;
/** Gap between the hover pill and its base cell. */
const HOVER_PILL_GAP = 6;

export interface SequenceOverlayHandle {
  /** Show `label` above the current selection, or null to hide it. */
  setSelectionLabel(label: string | null): void;
  dispose(): void;
}

interface RowSequenceGeometry {
  readonly bases: number;
  readonly left: number;
  readonly top: number;
  readonly height: number;
  readonly charWidth: number;
}

interface HoverCell {
  readonly baseNumber: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function baseCountOf(row: HTMLElement): number {
  const text = row.querySelector<SVGTextElement>(`${ROW_SEQUENCE_SELECTOR} text`);
  return text?.textContent?.replace(/\s/gu, "").length ?? 0;
}

function positiveRect(rect: DOMRect | null): DOMRect | null {
  if (rect === null) return null;
  return rect.width > 0 && rect.height > 0 ? rect : null;
}

function textRectOf(row: HTMLElement): DOMRect | null {
  return positiveRect(
    row.querySelector<SVGElement>(ROW_TEXT_SELECTOR)?.getBoundingClientRect() ?? null,
  );
}

function wrapperRectOf(row: HTMLElement): DOMRect | null {
  return positiveRect(
    row.querySelector<HTMLElement>(ROW_SEQUENCE_SELECTOR)?.getBoundingClientRect() ?? null,
  );
}

function referenceCharWidth(host: HTMLElement): number {
  for (const row of host.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
    const bases = baseCountOf(row);
    const rect = textRectOf(row);
    if (bases > 0 && rect !== null) return rect.width / bases;
  }
  return 0;
}

function charWidthFor(host: HTMLElement, bases: number, textRect: DOMRect | null): number {
  if (textRect !== null) return textRect.width / bases;
  const reference = referenceCharWidth(host);
  return reference > 0 ? reference : DEFAULT_ROW_CHAR_WIDTH;
}

function rectCoordinate(
  textRect: DOMRect | null,
  wrapperRect: DOMRect | null,
  rowRect: DOMRect,
  key: "left" | "top" | "height",
): number {
  if (textRect !== null) return textRect[key];
  if (wrapperRect !== null) return wrapperRect[key];
  return rowRect[key];
}

/**
 * The rendered sequence geometry of one row. The sequence text SVG is sized
 * from the row's actual residues, so a short trailing row's real width is not
 * confused with the full-row wrapper width.
 */
function geometryOf(host: HTMLElement, row: HTMLElement): RowSequenceGeometry | null {
  const bases = baseCountOf(row);
  if (bases <= 0) return null;
  const textRect = textRectOf(row);
  const wrapperRect = wrapperRectOf(row);
  const rowRect = row.getBoundingClientRect();
  return {
    bases,
    left: rectCoordinate(textRect, wrapperRect, rowRect, "left"),
    top: rectCoordinate(textRect, wrapperRect, rowRect, "top"),
    height: rectCoordinate(textRect, wrapperRect, rowRect, "height"),
    charWidth: charWidthFor(host, bases, textRect),
  };
}

function wrapperBases(wrapperRect: DOMRect | null, geometry: RowSequenceGeometry): number {
  if (wrapperRect === null || geometry.charWidth <= 0) return 0;
  return Math.max(1, Math.round(wrapperRect.width / geometry.charWidth));
}

function lengthDerivedBases(
  row: HTMLElement,
  geometry: RowSequenceGeometry,
  sequenceLength: () => number,
): number {
  const rowNumber = Number(row.dataset["rowNumber"]);
  const length = sequenceLength();
  if (!Number.isInteger(rowNumber) || rowNumber <= 0 || length < geometry.bases) return 0;
  const derived = (length - geometry.bases) / rowNumber;
  if (!Number.isInteger(derived) || derived < geometry.bases) return 0;
  return derived;
}

function maxMountedBases(host: HTMLElement): number {
  let basesPerRow = 0;
  for (const candidate of host.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
    basesPerRow = Math.max(basesPerRow, baseCountOf(candidate));
  }
  return basesPerRow;
}

function fullRowBasesOf(
  host: HTMLElement,
  row: HTMLElement,
  geometry: RowSequenceGeometry,
  sequenceLength: () => number,
): number {
  const fromWrapper = wrapperBases(wrapperRectOf(row), geometry);
  if (fromWrapper >= geometry.bases && fromWrapper > 0) return fromWrapper;
  // Reason: a short trailing row can be the only row mounted. Its full-row
  // width normally comes from the wrapper; if that measurement is unavailable,
  // the authoritative molecule length and the row's short base count still
  // locate the row exactly when it is the final row.
  return lengthDerivedBases(row, geometry, sequenceLength) || maxMountedBases(host);
}

function rowStartOf(
  host: HTMLElement,
  row: HTMLElement,
  geometry: RowSequenceGeometry,
  sequenceLength: () => number,
): number {
  const rowNumber = Number(row.dataset["rowNumber"]);
  if (Number.isInteger(rowNumber) && rowNumber >= 0) {
    if (rowNumber === 0) return 0;
    const basesPerRow = fullRowBasesOf(host, row, geometry, sequenceLength);
    if (basesPerRow > 0) return rowNumber * basesPerRow;
  }
  let start = 0;
  for (const candidate of host.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
    if (candidate === row) break;
    start += baseCountOf(candidate);
  }
  return start;
}

/** The row under a pointer, including when OVE marks its content non-interactive. */
function rowAt(host: HTMLElement, clientX: number, clientY: number): HTMLElement | null {
  for (const row of host.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
    const rect = row.getBoundingClientRect();
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      return row;
    }
  }
  return null;
}

function isDocumentSelectionLayer(layer: Element): boolean {
  const classes = (layer.getAttribute("class") ?? "")
    .split(/\s+/u)
    .filter((name) => name.length > 0);
  return classes.length > 0 && classes.every((name) => DOCUMENT_SELECTION_CLASSES.has(name));
}

function firstSelectionRect(host: HTMLElement): DOMRect | null {
  for (const selector of SELECTION_SELECTORS) {
    for (const layer of host.querySelectorAll<HTMLElement>(selector)) {
      if (!isDocumentSelectionLayer(layer)) continue;
      const rect = layer.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return rect;
    }
  }
  return null;
}

/**
 * Attach the hover and selection pills to one mounted OVE host.
 *
 * `labelHost` is the positioned element that receives the pills; it defaults to
 * `host`, and callers that render OVE into a React root pass its parent so the
 * pills are not children of the root React manages. `host` is always the
 * element that contains the rows and receives the pointer events.
 */
/** The SVG-space point on the circular ring, or null away from the ring. */
function ringPoint(
  svg: SVGSVGElement,
  ring: SVGCircleElement,
  clientX: number,
  clientY: number,
): DOMPoint | null {
  const matrix = svg.getScreenCTM();
  if (matrix === null) return null;
  const point = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
  const radius = ring.r.baseVal.value;
  if (Math.abs(Math.hypot(point.x, point.y) - radius) > 24) return null;
  return point;
}

function viewRotation(svg: SVGSVGElement): number {
  const rotated = svg.querySelector<SVGGElement>('g[style*="rotate"]');
  const match = /rotate\(([-\d.]+)deg\)/u.exec(rotated?.getAttribute("style") ?? "");
  return match === null ? 0 : (Number(match[1]) * Math.PI) / 180;
}

/** The screen point's angle on the circular ring, and the view's rotation. */
function circularGeometry(
  host: HTMLElement,
  clientX: number,
  clientY: number,
): { readonly angle: number; readonly rotation: number } | null {
  const svg = host.querySelector<SVGSVGElement>(".circularViewSvg");
  const ring = svg?.querySelector<SVGCircleElement>(".veAxisOuter");
  if (svg === null || svg === undefined || ring === null || ring === undefined) return null;
  const point = ringPoint(svg, ring, clientX, clientY);
  if (point === null) return null;
  return { angle: Math.atan2(point.x, -point.y), rotation: viewRotation(svg) };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function elementSize(element: HTMLElement, property: "offsetWidth" | "offsetHeight"): number {
  const value = element[property];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** How many rendered ruler tick digits a pill box would cover. */
function countAxisTextOverlaps(host: HTMLElement, box: Box): number {
  let count = 0;
  for (const tick of host.querySelectorAll<SVGTextElement>(".veRowViewAxis text")) {
    const rect = tick.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (
      rect.left < box.right &&
      rect.right > box.left &&
      rect.top < box.bottom &&
      rect.bottom > box.top
    ) {
      count += 1;
    }
  }
  return count;
}

export function attachSequenceOverlay(
  host: HTMLElement,
  labelHost: HTMLElement = host,
  sequenceLength?: () => number,
): SequenceOverlayHandle {
  const hover = document.createElement("div");
  hover.className = "sequence-overlay-pill sequence-overlay-pill--hover";
  hover.dataset["testid"] = "sequence-hover-position";
  hover.hidden = true;
  const selection = document.createElement("div");
  selection.className = "sequence-overlay-pill sequence-overlay-pill--selection";
  selection.dataset["testid"] = "sequence-selection-range";
  selection.hidden = true;
  labelHost.append(hover, selection);

  let selectionLabel: string | null = null;
  let disposed = false;
  let selectionFrame = 0;
  let selectionPending = false;
  const length = (): number => sequenceLength?.() ?? 0;

  const positionSelection = (): void => {
    if (disposed) return;
    if (selectionLabel === null) {
      selection.hidden = true;
      return;
    }
    selection.textContent = selectionLabel;
    const rect = firstSelectionRect(host);
    const hostBounds = host.getBoundingClientRect();
    if (
      rect === null ||
      rect.right <= hostBounds.left ||
      rect.left >= hostBounds.right ||
      rect.bottom <= hostBounds.top ||
      rect.top >= hostBounds.bottom
    ) {
      selection.hidden = true;
      return;
    }
    const hostRect = labelHost.getBoundingClientRect();
    // Reveal before measuring: a hidden element reports zero offset size, so
    // the clamp and vertical offset would use a stale 0 width/height.
    selection.hidden = false;
    const width = elementSize(selection, "offsetWidth");
    let left = rect.left - hostRect.left + rect.width / 2;
    if (width > 0 && hostRect.width > width) {
      left = clamp(left, width / 2, hostRect.width - width / 2);
    }
    selection.style.left = `${String(left)}px`;
    selection.style.top = `${String(Math.max(0, rect.top - hostRect.top - 26))}px`;
  };

  const schedulePositionSelection = (): void => {
    if (disposed || selectionPending) return;
    selectionPending = true;
    selectionFrame = requestAnimationFrame(() => {
      selectionFrame = 0;
      selectionPending = false;
      positionSelection();
    });
  };

  const hideHover = (): void => {
    hover.hidden = true;
  };

  const positionHover = (label: string, cell: HoverCell): void => {
    const hostRect = labelHost.getBoundingClientRect();
    // Measure after the pill is no longer hidden; otherwise offsetHeight is 0
    // on the first hover and the pill is placed above the surface top.
    hover.hidden = false;
    hover.textContent = label;
    const pillWidth = elementSize(hover, "offsetWidth");
    const pillBoxHeight = elementSize(hover, "offsetHeight");
    let left = cell.left + cell.width / 2 - hostRect.left;
    if (pillWidth > 0 && hostRect.width > pillWidth) {
      left = clamp(left, pillWidth / 2, hostRect.width - pillWidth / 2);
    }
    const aboveTop = cell.top - hostRect.top - HOVER_PILL_GAP - pillBoxHeight;
    const belowTop = cell.top + cell.height - hostRect.top + HOVER_PILL_GAP;
    let useAbove = aboveTop >= 0;
    if (useAbove) {
      const pillLeft = hostRect.left + left - pillWidth / 2;
      const pillRight = pillLeft + pillWidth;
      const aboveBox: Box = {
        left: pillLeft,
        right: pillRight,
        top: hostRect.top + aboveTop,
        bottom: hostRect.top + aboveTop + pillBoxHeight,
      };
      const belowBox: Box = {
        left: pillLeft,
        right: pillRight,
        top: hostRect.top + belowTop,
        bottom: hostRect.top + belowTop + pillBoxHeight,
      };
      const belowFits = belowTop + pillBoxHeight <= hostRect.height;
      if (
        belowFits &&
        countAxisTextOverlaps(host, aboveBox) > countAxisTextOverlaps(host, belowBox)
      ) {
        useAbove = false;
      }
    }
    hover.style.left = `${String(left)}px`;
    hover.style.top = `${String(useAbove ? cell.top - hostRect.top - HOVER_PILL_GAP : belowTop)}px`;
    hover.style.transform = useAbove ? "translate(-50%, -100%)" : "translate(-50%, 0)";
  };

  /** The base cell under a linear row pointer, exact across wrapping/resize. */
  const rowCellAt = (row: HTMLElement, clientX: number): HoverCell | null => {
    const geometry = geometryOf(host, row);
    if (geometry === null) return null;
    const rawIndex = Math.floor((clientX - geometry.left) / geometry.charWidth);
    if (rawIndex < 0 || rawIndex >= geometry.bases) return null;
    const start = rowStartOf(host, row, geometry, length);
    return {
      baseNumber: start + rawIndex + 1,
      left: geometry.left + rawIndex * geometry.charWidth,
      top: geometry.top,
      width: geometry.charWidth,
      height: geometry.height,
    };
  };

  /** The base under a circular map pointer, from the ring angle and rotation. */
  const circularBaseAt = (clientX: number, clientY: number): string | null => {
    const geometry = circularGeometry(host, clientX, clientY);
    if (geometry === null) return null;
    const base = circularBaseNumber(geometry.angle, geometry.rotation, length());
    return base === null ? null : String(base);
  };

  const showCircularHover = (label: string, clientX: number, clientY: number): void => {
    const hostRect = labelHost.getBoundingClientRect();
    hover.textContent = label;
    hover.style.left = `${String(clientX - hostRect.left + 8)}px`;
    hover.style.top = `${String(Math.max(0, clientY - hostRect.top - 24))}px`;
    hover.style.transform = "none";
    hover.hidden = false;
  };

  const onMove = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) {
      hideHover();
      return;
    }
    const row =
      target.closest<HTMLElement>(ROW_SELECTOR) ?? rowAt(host, event.clientX, event.clientY);
    if (row === null) {
      const label = circularBaseAt(event.clientX, event.clientY);
      if (label === null) hideHover();
      else showCircularHover(label, event.clientX, event.clientY);
      return;
    }
    const cell = rowCellAt(row, event.clientX);
    if (cell === null) hideHover();
    else positionHover(String(cell.baseNumber), cell);
  };

  const onLeave = (): void => {
    hideHover();
    positionSelection();
  };

  const onScroll = (): void => {
    hideHover();
    positionSelection();
    if (selectionLabel !== null) schedulePositionSelection();
  };

  host.addEventListener("mousemove", onMove);
  host.addEventListener("mouseleave", onLeave);
  host.addEventListener("scroll", onScroll, true);
  const observer = new ResizeObserver(() => {
    hideHover();
    positionSelection();
  });
  observer.observe(labelHost);
  // OVE clears and re-applies the selection layer a frame or more after the
  // selection label changes, and virtualized rows remount while scrolling.
  // Re-place the pill whenever the selection layer mounts or moves so a frame
  // that saw the temporary cleared or off-screen state cannot leave it hidden.
  const selectionObserver = new MutationObserver((records) => {
    if (selectionLabel === null) return;
    // The pills live inside `host` when no separate labelHost was supplied;
    // their own text/style changes must not feed back into the observer.
    if (
      records.length > 0 &&
      records.every((record) => record.target === selection || record.target === hover)
    ) {
      return;
    }
    schedulePositionSelection();
  });
  selectionObserver.observe(host, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class"],
  });

  return {
    setSelectionLabel(label: string | null): void {
      selectionLabel = label;
      if (label === null) {
        selection.hidden = true;
        return;
      }
      // The selection layer is painted after the store update; a frame lets
      // that layout land before the pill is placed.
      schedulePositionSelection();
    },
    dispose(): void {
      disposed = true;
      if (selectionFrame !== 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(selectionFrame);
      }
      selectionFrame = 0;
      selectionPending = false;
      host.removeEventListener("mousemove", onMove);
      host.removeEventListener("mouseleave", onLeave);
      host.removeEventListener("scroll", onScroll, true);
      observer.disconnect();
      selectionObserver.disconnect();
      hover.remove();
      selection.remove();
    },
  };
}
