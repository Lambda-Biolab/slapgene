/**
 * Pure geometry and legibility helpers for the VR07 evidence harness.
 *
 * The Electron capture harness measures DOM rectangles in the page, then uses
 * these pure functions to apply clipping-ancestor and viewport bounds and to
 * turn rendered colours into WCAG contrast ratios. Keeping the rules pure lets
 * the desktop unit suite verify clipping and accepted bounds without launching
 * Electron, and prevents the sidecars from reporting a false
 * `fullyInViewport`.
 */

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ClippingAncestor {
  readonly tag: string;
  readonly id: string;
  readonly className: string;
  readonly overflowX: string;
  readonly overflowY: string;
  /** Padding-box edge on each axis, or null when that axis does not clip. */
  readonly clipLeft: number | null;
  readonly clipRight: number | null;
  readonly clipTop: number | null;
  readonly clipBottom: number | null;
}

export interface VisibilityResult {
  readonly rect: Rect;
  readonly viewport: Rect;
  /** Intersection of the viewport and every clipping ancestor's padding box. */
  readonly clip: Rect;
  readonly withinViewport: boolean;
  /** True only when the whole box lies inside the viewport AND all clipping ancestors. */
  readonly fullyInViewport: boolean;
  readonly visibleRatio: number;
  readonly clippedBy: readonly ClippingAncestor[];
}

export function rectOf(x: number, y: number, width: number, height: number): Rect {
  return { left: x, top: y, right: x + width, bottom: y + height };
}

export function rectWidth(rect: Rect): number {
  return Math.max(0, rect.right - rect.left);
}

export function rectHeight(rect: Rect): number {
  return Math.max(0, rect.bottom - rect.top);
}

export function intersectRects(first: Rect, second: Rect): Rect {
  return {
    left: Math.max(first.left, second.left),
    top: Math.max(first.top, second.top),
    right: Math.min(first.right, second.right),
    bottom: Math.min(first.bottom, second.bottom),
  };
}

function clampAxis(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

/** Area of the intersection of two rectangles, never negative. */
export function overlapArea(first: Rect, second: Rect): number {
  const overlap = intersectRects(first, second);
  return rectWidth(overlap) * rectHeight(overlap);
}

function applyAncestorClip(
  bounds: Rect,
  ancestor: ClippingAncestor,
): { readonly bounds: Rect; readonly changed: boolean } {
  const left = ancestor.clipLeft === null ? bounds.left : Math.max(bounds.left, ancestor.clipLeft);
  const right =
    ancestor.clipRight === null ? bounds.right : Math.min(bounds.right, ancestor.clipRight);
  const top = ancestor.clipTop === null ? bounds.top : Math.max(bounds.top, ancestor.clipTop);
  const bottom =
    ancestor.clipBottom === null ? bounds.bottom : Math.min(bounds.bottom, ancestor.clipBottom);
  const changed =
    left !== bounds.left ||
    right !== bounds.right ||
    top !== bounds.top ||
    bottom !== bounds.bottom;
  return { bounds: { left, right, top, bottom }, changed };
}

/**
 * Resolve the effective visible rectangle for an element: the viewport bounds
 * intersected with every clipping ancestor (overflow hidden/auto/scroll/clip)
 * on the axes it actually clips. Returns which ancestors reduced the box so a
 * failure names the scroller/cell that hid the subject.
 */
// eslint-disable-next-line complexity -- one clipping loop intersects the viewport, every clipping ancestor and tolerance
export function visibilityOf(
  rect: Rect,
  viewport: Rect,
  ancestors: readonly ClippingAncestor[],
  tolerance = 1,
): VisibilityResult {
  let bounds = intersectRects(rect, viewport);
  const clippedBy: ClippingAncestor[] = [];
  for (const ancestor of ancestors) {
    const applied = applyAncestorClip(bounds, ancestor);
    if (applied.changed) {
      clippedBy.push(ancestor);
      bounds = applied.bounds;
    }
  }
  const clip = bounds;
  const width = rectWidth(rect);
  const height = rectHeight(rect);
  const visible = intersectRects(rect, clip);
  const visibleArea = rectWidth(visible) * rectHeight(visible);
  const visibleRatio = width > 0 && height > 0 ? visibleArea / (width * height) : 0;
  const within =
    rect.left >= viewport.left - tolerance &&
    rect.top >= viewport.top - tolerance &&
    rect.right <= viewport.right + tolerance &&
    rect.bottom <= viewport.bottom + tolerance;
  const fully =
    width > 0 &&
    height > 0 &&
    rect.left >= clip.left - tolerance &&
    rect.top >= clip.top - tolerance &&
    rect.right <= clip.right + tolerance &&
    rect.bottom <= clip.bottom + tolerance;
  return {
    rect,
    viewport,
    clip,
    withinViewport: within,
    fullyInViewport: fully,
    visibleRatio: Math.round(visibleRatio * 10_000) / 10_000,
    clippedBy,
  };
}

/** True when two boxes overlap by more than the allowed tolerance on both axes. */
export function rectsOverlap(first: Rect, second: Rect, tolerance = 1): boolean {
  const overlap = intersectRects(first, second);
  return rectWidth(overlap) > tolerance && rectHeight(overlap) > tolerance;
}

/** True when `inner` lies inside `outer` within the given tolerance. */
export function rectContains(outer: Rect, inner: Rect, tolerance = 1): boolean {
  return (
    inner.left >= outer.left - tolerance &&
    inner.top >= outer.top - tolerance &&
    inner.right <= outer.right + tolerance &&
    inner.bottom <= outer.bottom + tolerance
  );
}

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function clampChannel(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

function channelFromToken(token: string, scale: number): number | null {
  const trimmed = token.trim();
  if (trimmed === "") return null;
  const parsed = trimmed.endsWith("%")
    ? (Number(trimmed.slice(0, -1)) / 100) * scale
    : Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return clampChannel(parsed);
}

function parseAlphaToken(token: string | undefined): number {
  if (token === undefined) return 1;
  const alpha = token.endsWith("%") ? Number(token.slice(0, -1)) / 100 : Number(token);
  return Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
}

function parseRgbColor(input: string): Rgba | null {
  const match = /^rgba?\(([^)]+)\)$/u.exec(input);
  if (match === null) return null;
  const parts = (match[1] ?? "")
    .split(/[\s,/]+/u)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length < 3) return null;
  const r = channelFromToken(parts[0] ?? "", 255);
  const g = channelFromToken(parts[1] ?? "", 255);
  const b = channelFromToken(parts[2] ?? "", 255);
  if (r === null || g === null || b === null) return null;
  return { r, g, b, a: parseAlphaToken(parts[3]) };
}

function expandHexPair(pair: string): number {
  return Number.parseInt(pair.length === 1 ? `${pair}${pair}` : pair, 16);
}

// eslint-disable-next-line complexity -- one hex parser handles 3/4/6/8 digit forms
function parseHexColor(input: string): Rgba | null {
  const match = /^#([0-9a-f]{3,8})$/u.exec(input);
  if (match === null) return null;
  const digits = match[1] ?? "";
  if (digits.length === 3 || digits.length === 4) {
    return {
      r: expandHexPair(digits[0] ?? ""),
      g: expandHexPair(digits[1] ?? ""),
      b: expandHexPair(digits[2] ?? ""),
      a: digits.length === 4 ? expandHexPair(digits[3] ?? "") / 255 : 1,
    };
  }
  if (digits.length === 6 || digits.length === 8) {
    return {
      r: expandHexPair(digits.slice(0, 2)),
      g: expandHexPair(digits.slice(2, 4)),
      b: expandHexPair(digits.slice(4, 6)),
      a: digits.length === 8 ? expandHexPair(digits.slice(6, 8)) / 255 : 1,
    };
  }
  return null;
}

/** Parse the CSS colour forms Chromium returns from computed styles. */
export function parseCssColor(value: string): Rgba | null {
  const input = value.trim().toLowerCase();
  if (input === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (input === "" || input === "none") return null;
  return parseRgbColor(input) ?? parseHexColor(input);
}

/** Composite a possibly translucent foreground over an opaque background. */
export function compositeColor(foreground: Rgba, background: Rgba): Rgba {
  const alpha = foreground.a;
  return {
    r: clampChannel(foreground.r * alpha + background.r * (1 - alpha)),
    g: clampChannel(foreground.g * alpha + background.g * (1 - alpha)),
    b: clampChannel(foreground.b * alpha + background.b * (1 - alpha)),
    a: 1,
  };
}

/**
 * Resolve a top-to-bottom stack of painted colours into one opaque colour.
 * The bottom entry is the page surface; translucent entries above blend down.
 */
export function resolveBackdrop(layers: readonly string[]): Rgba | null {
  const parsed = layers
    .map((layer) => parseCssColor(layer))
    .filter((layer): layer is Rgba => layer !== null && layer.a > 0);
  if (parsed.length === 0) return null;
  let result: Rgba = parsed[parsed.length - 1]!;
  if (result.a < 1) result = compositeColor(result, { r: 255, g: 255, b: 255, a: 1 });
  for (let index = parsed.length - 2; index >= 0; index -= 1) {
    result = compositeColor(parsed[index]!, result);
  }
  return result;
}

function linearizeChannel(channel: number): number {
  const srgb = channel / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: Rgba): number {
  return (
    0.2126 * linearizeChannel(color.r) +
    0.7152 * linearizeChannel(color.g) +
    0.0722 * linearizeChannel(color.b)
  );
}

/** WCAG contrast ratio between two opaque colours, in [1, 21]. */
export function contrastRatio(foreground: Rgba, background: Rgba): number {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Contrast ratio between a CSS paint colour and a resolved backdrop stack. */
export function cssContrastRatio(foreground: string, backdrop: readonly string[]): number | null {
  const fg = parseCssColor(foreground);
  const bg = resolveBackdrop(backdrop);
  if (fg === null || bg === null) return null;
  return contrastRatio(fg.a < 1 ? compositeColor(fg, bg) : fg, bg);
}

/** Clamp a rectangle inside a scrollport for visibility math in unit tests. */
export function clampRectToViewport(rect: Rect, viewport: Rect): Rect {
  return {
    left: clampAxis(rect.left, viewport.left, viewport.right),
    top: clampAxis(rect.top, viewport.top, viewport.bottom),
    right: clampAxis(rect.right, viewport.left, viewport.right),
    bottom: clampAxis(rect.bottom, viewport.top, viewport.bottom),
  };
}
