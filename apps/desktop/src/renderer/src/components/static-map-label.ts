import type { MapOrientation } from "@slapgene/ove-adapter";

/**
 * Whether the preview runs the measured fit. A linear sequence minimap pins
 * its strip height and observes no measured linear frame, so its measurement
 * would be discarded.
 */
export function previewFitEnabled(
  projectionOk: boolean,
  containerWidth: number,
  orientation: MapOrientation,
  skipLinearFit: boolean,
  observesLinearFrameHeight: boolean,
): boolean {
  if (!projectionOk || !(containerWidth > 0)) return false;
  return !(skipLinearFit && orientation === "linear" && !observesLinearFrameHeight);
}

/**
 * The preview's caption facts: whether the separate length still adds
 * information, and the accessible label without a repeated document name or
 * length. The old rendering always repeated both.
 */
interface StaticMapLabelPresentation {
  readonly showLength: boolean;
  readonly accessibleLabel: string;
}

const LABEL_LENGTH_PATTERN = /\b\d[\d,]*\s*bp\b/iu;
const LABEL_ORIENTATION_PATTERN = /\b(?:circular|linear)\b/iu;

export function staticMapLabelPresentation(
  label: string,
  length: number,
  orientation: MapOrientation,
): StaticMapLabelPresentation {
  if (LABEL_LENGTH_PATTERN.test(label)) {
    return {
      showLength: false,
      accessibleLabel: LABEL_ORIENTATION_PATTERN.test(label)
        ? `Map of ${label}`
        : `Map of ${label}: ${orientation}`,
    };
  }
  return {
    showLength: true,
    accessibleLabel: `Map of ${label}: ${String(length)} bp ${orientation}`,
  };
}

/** One content box in the map canvas coordinate system, top-left based. */
export interface MapContentRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Integer `offsetWidth` rounding differs from a fractional layout width by under 1 px. */
const LAYOUT_ROUNDING_TOLERANCE = 1;

/**
 * The transform scale between a visual `getBoundingClientRect()` width and the
 * element's untransformed layout width. Integer layout rounding at scale 1 and
 * a zero layout width fall back to 1 so fractional layout sizes survive and a
 * hidden element is never divided by zero.
 */
export function visualTransformScale(visualWidth: number, layoutWidth: number): number {
  if (!(visualWidth > 0) || !(layoutWidth > 0)) return 1;
  if (Math.abs(visualWidth - layoutWidth) < LAYOUT_ROUNDING_TOLERANCE) return 1;
  const scale = visualWidth / layoutWidth;
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/**
 * Convert a visual measurement back to layout pixels using the transform scale
 * of a reference box in the same scaled subtree.
 */
export function unscaledVisualMeasurement(
  visualSize: number,
  visualWidth: number,
  layoutWidth: number,
): number {
  return visualSize / visualTransformScale(visualWidth, layoutWidth);
}

/**
 * Convert one visual box measured inside a transformed ancestor into
 * canvas-local layout coordinates.
 */
export function layoutRectFromVisual(
  rect: MapContentRect,
  origin: { readonly left: number; readonly top: number },
  scale: number,
): MapContentRect {
  const divisor = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    left: (rect.left - origin.left) / divisor,
    top: (rect.top - origin.top) / divisor,
    width: rect.width / divisor,
    height: rect.height / divisor,
  };
}

/** The outward extents of drawn content around the circular view's centre. */
export interface CircularContentExtents {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** The safe box the complete circular content must stay inside. */
interface CircularFitViewport {
  readonly width: number;
  readonly height: number;
  readonly topInset?: number | undefined;
  readonly bottomInset?: number | undefined;
  readonly leftInset?: number | undefined;
  readonly rightInset?: number | undefined;
  readonly margin?: number | undefined;
}

const CIRCULAR_MIN_SCALE = 0.25;
const CIRCULAR_MAX_SCALE = 3;
const CIRCULAR_SCALE_TOLERANCE = 0.005;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

/**
 * The extents of the union of visible content boxes around a centre point.
 *
 * The circular fit uses measured DOM boxes (ring, labels, leaders and marker
 * hit boxes), never a guessed ring radius. Empty boxes are ignored.
 */
export function circularContentExtents(
  rects: readonly MapContentRect[],
  centerX: number,
  centerY: number,
): CircularContentExtents {
  let left = 0;
  let right = 0;
  let top = 0;
  let bottom = 0;
  for (const rect of rects) {
    if (!(rect.width > 0 && rect.height > 0)) continue;
    left = Math.max(left, centerX - rect.left);
    right = Math.max(right, rect.left + rect.width - centerX);
    top = Math.max(top, centerY - rect.top);
    bottom = Math.max(bottom, rect.top + rect.height - centerY);
  }
  return { left, right, top, bottom };
}

/**
 * Fit measured circular content to both available axes.
 *
 * `extents` are measured in pixels after `appliedScale` was applied around the
 * canvas centre; dividing by that scale recovers the unscaled content extent.
 * The result is clamped and only changes when the fit moves beyond tolerance,
 * so a measured layout converges instead of oscillating between renders.
 */
function normalizedScale(appliedScale: number): number {
  const finite = Number.isFinite(appliedScale) && appliedScale > 0 ? appliedScale : 1;
  return clamp(finite, CIRCULAR_MIN_SCALE, CIRCULAR_MAX_SCALE);
}

function safeHalfExtent(total: number, inset: number | undefined, margin: number): number {
  return total / 2 - Math.max(0, inset ?? 0) - margin;
}

function scaleLimit(extent: number, safe: number, current: number): number {
  return extent > 0.01 ? safe / (extent / current) : Number.POSITIVE_INFINITY;
}

export function computeCircularFitScale(
  extents: CircularContentExtents,
  viewport: CircularFitViewport,
  appliedScale: number,
): number {
  const current = normalizedScale(appliedScale);
  if (!(viewport.width > 0 && viewport.height > 0)) return current;
  const margin = Math.max(0, viewport.margin ?? 4);
  const safe = {
    left: safeHalfExtent(viewport.width, viewport.leftInset, margin),
    right: safeHalfExtent(viewport.width, viewport.rightInset, margin),
    top: safeHalfExtent(viewport.height, viewport.topInset, margin),
    bottom: safeHalfExtent(viewport.height, viewport.bottomInset, margin),
  };
  if (Math.min(safe.left, safe.right, safe.top, safe.bottom) <= 0) return current;
  const desired = Math.min(
    scaleLimit(extents.left, safe.left, current),
    scaleLimit(extents.right, safe.right, current),
    scaleLimit(extents.top, safe.top, current),
    scaleLimit(extents.bottom, safe.bottom, current),
  );
  if (!Number.isFinite(desired)) return current;
  const next = clamp(desired, CIRCULAR_MIN_SCALE, CIRCULAR_MAX_SCALE);
  return Math.abs(next - current) < CIRCULAR_SCALE_TOLERANCE ? current : next;
}

/**
 * True when a DOM mutation is part of OVE's circular-map rotation feedback.
 *
 * The fork rotates the drawing group inline and hides its label groups with
 * `veHideLabels` while the rotation slider moves. Fitting the map from those
 * transient boxes would shrink the measured content and scale the whole map up
 * until the labels returned, so the fit observers ignore this chrome.
 */
export function mutationTargetElement(record: MutationRecord): Partial<Element> | null {
  const probe = record.target as unknown as Partial<Element>;
  if (typeof probe.closest === "function" && typeof probe.matches === "function") {
    return probe;
  }
  return probe.parentElement ?? null;
}

function rotationTransformDegrees(element: Partial<Element>): number | null {
  if (typeof element.getAttribute !== "function") return null;
  const style = element.getAttribute("style") ?? "";
  const transform = element.getAttribute("transform") ?? "";
  const match =
    /rotate\(\s*(-?[0-9]+(?:\.[0-9]+)?)deg\s*\)/u.exec(style) ??
    /rotate\(\s*(-?[0-9]+(?:\.[0-9]+)?)\s*\)/u.exec(transform);
  if (match === null) return null;
  const degrees = Number(match[1]);
  return Number.isFinite(degrees) ? degrees : null;
}

/**
 * True when a rotation transform mutation only renders the neutral angle
 * (0/360 degrees). OVE's rotation slider emits that on mount before any
 * gesture, so it must not open the rotation quiet window.
 */
export function isNeutralRotationMutation(record: MutationRecord): boolean {
  if (record.type !== "attributes") return false;
  if (record.attributeName !== "style" && record.attributeName !== "transform") return false;
  const element = mutationTargetElement(record);
  if (element === null || typeof element.matches !== "function") return false;
  if (
    !element.matches(".circularViewSvg") &&
    !element.matches(".circularViewSvg g") &&
    !element.matches("foreignObject")
  ) {
    return false;
  }
  const degrees = rotationTransformDegrees(element);
  return degrees !== null && Math.abs(degrees % 360) < 0.001;
}

/** True when the circular drawing group currently shows the neutral angle. */
export function currentCircularRotationIsNeutral(host: Element | null): boolean {
  if (host === null || typeof host.querySelector !== "function") return false;
  const group = host.querySelector(".circularViewSvg g");
  if (group === null) return false;
  const degrees = rotationTransformDegrees(group);
  return degrees !== null && Math.abs(degrees % 360) < 0.001;
}

function isRotationControlElement(element: Partial<Element>): boolean {
  if (typeof element.closest !== "function") return false;
  return (
    element.closest(
      ".ove-slider, .veTopRightContainer, .veRotateCircularSlider, .veZoomCircularSlider",
    ) !== null ||
    element.closest(".veLabels, .veCircularViewMiddleOfVectorText, .veAnnotations-axisNumbers") !==
      null
  );
}

function isRotationAttributeMutation(
  element: Partial<Element>,
  attributeName: string | null,
): boolean {
  if (typeof element.matches !== "function") return false;
  if (element.matches(".circularViewSvg")) {
    return attributeName === "class" || attributeName === "style" || attributeName === "transform";
  }
  if (element.matches(".circularViewSvg g")) {
    return attributeName === "style" || attributeName === "transform";
  }
  if (attributeName === "points" && element.matches("polyline.veLabelLine, .veLabelLine")) {
    return true;
  }
  return attributeName === "transform" && element.matches("foreignObject");
}

export function isCircularRotationMutation(record: MutationRecord): boolean {
  const element = mutationTargetElement(record);
  if (element === null) return false;
  if (isRotationControlElement(element)) return true;
  if (record.type !== "attributes") return false;
  return isRotationAttributeMutation(element, record.attributeName);
}

/**
 * True when a mutation target lives inside the circular view or its drawing SVG.
 *
 * During a rotation gesture OVE reflows labels and leaders inside this SVG and
 * updates wrappers in the surrounding circular view, including markup the
 * classifier does not know by attribute; the rotation guard suppresses those
 * transient boxes for the gesture's quiet window.
 */
export function isInsideCircularSvg(record: MutationRecord): boolean {
  const element = mutationTargetElement(record);
  if (element === null || typeof element.closest !== "function") return false;
  return element.closest(".circularViewSvg, .veCircularView") !== null;
}

/**
 * True for a host's own fit-scale style write, not map content.
 *
 * Every fit hook publishes its scale by mutating the host's style; observing
 * that write back would schedule a pointless re-fit.
 */
export function isHostStyleMutation(record: MutationRecord, host: Element | null): boolean {
  return (
    record.type === "attributes" &&
    record.attributeName === "style" &&
    host !== null &&
    record.target === host
  );
}

/** The height a linear map canvas needs to contain its measured content. */
export function fittedLinearHeight(
  baseHeight: number,
  measuredContentHeight: number,
  options: { readonly minimum?: number | undefined; readonly padding?: number | undefined } = {},
): number {
  const base = Math.max(0, Math.ceil(baseHeight));
  const measured = Math.max(0, Math.ceil(measuredContentHeight + (options.padding ?? 0)));
  return Math.max(base, measured, Math.max(0, Math.ceil(options.minimum ?? 0)));
}

/** The vertical span of a set of content boxes, or 0 when none are visible. */
export function verticalContentSpan(rects: readonly MapContentRect[]): number {
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    if (!(rect.width > 0.01 && rect.height > 0.01)) continue;
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.top + rect.height);
  }
  return bottom > top ? bottom - top : 0;
}

/**
 * The bottom extent of visible content relative to the canvas top.
 *
 * A linear panel places its own name/chrome above the drawn rows, so the span
 * alone understates the height the canvas must reserve: the furthest bottom
 * edge is what must stay inside the framed box.
 */
export function verticalContentBottom(rects: readonly MapContentRect[]): number {
  let bottom = 0;
  for (const rect of rects) {
    if (!(rect.width > 0.01 && rect.height > 0.01)) continue;
    bottom = Math.max(bottom, rect.top + rect.height);
  }
  return bottom;
}

/**
 * Pick the readable labels from left-to-right measured ruler boxes.
 *
 * Later labels that collide with a kept label, or sit closer than
 * `minimumGap` horizontally while sharing vertical space, are omitted. Empty
 * boxes are kept so an unmeasured or deliberately collapsed label is never
 * mistaken for a collision. This is presentation-only: the labels stay in the
 * DOM and the drawn ticks/annotations are never changed.
 */
export function visibleAxisLabelIndices(
  rects: readonly MapContentRect[],
  minimumGap = 2,
): ReadonlySet<number> {
  const ordered = rects
    .map((rect, index) => ({ rect, index }))
    .sort((left, right) => left.rect.left - right.rect.left || left.index - right.index);
  const kept: MapContentRect[] = [];
  const visible = new Set<number>();
  for (const { rect, index } of ordered) {
    if (!(rect.width > 0.01 && rect.height > 0.01)) {
      visible.add(index);
      continue;
    }
    const conflicts = kept.some((other) => {
      const sharesRow = rect.top < other.top + other.height && other.top < rect.top + rect.height;
      if (!sharesRow) return false;
      const gap =
        Math.max(rect.left, other.left) -
        Math.min(rect.left + rect.width, other.left + other.width);
      return gap < minimumGap;
    });
    if (conflicts) continue;
    kept.push(rect);
    visible.add(index);
  }
  return visible;
}
