/**
 * Declutter circular ruler numerals that the pinned fork paints on top of one
 * another at the origin.
 *
 * OVE's circular axis numbers use `tickPosition + 1`; when a molecule length is
 * an exact multiple of the tick spacing, the final tick sits next to the origin
 * tick and its label box contains the origin label box. The DOM cannot express
 * the overlap in CSS, so this presentation-only pass marks the later colliding
 * numeral hidden (keeping its tick and the first numeral). It never changes
 * coordinates, sequence data or the pinned fork.
 */

const HIDDEN_ATTRIBUTE = "data-og-axis-overlap-hidden";

interface AxisLabelBox {
  readonly text: SVGElement;
  readonly rect: DOMRect;
  readonly area: number;
}

function overlapsEarlier(entry: AxisLabelBox, earlier: readonly AxisLabelBox[]): boolean {
  for (const previous of earlier) {
    const width =
      Math.min(entry.rect.right, previous.rect.right) -
      Math.max(entry.rect.left, previous.rect.left);
    const height =
      Math.min(entry.rect.bottom, previous.rect.bottom) -
      Math.max(entry.rect.top, previous.rect.top);
    if (width <= 1 || height <= 1) continue;
    const smaller = Math.min(entry.area, previous.area);
    if (smaller > 0 && (width * height) / smaller > 0.35) return true;
  }
  return false;
}

function hideLabel(text: SVGElement): void {
  if (text.getAttribute(HIDDEN_ATTRIBUTE) !== "true") {
    text.setAttribute(HIDDEN_ATTRIBUTE, "true");
    text.setAttribute("aria-hidden", "true");
    text.style.visibility = "hidden";
  }
}

function showLabel(text: SVGElement): void {
  if (text.getAttribute(HIDDEN_ATTRIBUTE) === "true") {
    text.removeAttribute(HIDDEN_ATTRIBUTE);
    text.removeAttribute("aria-hidden");
    text.style.visibility = "";
  }
}

function declutterHost(host: HTMLElement): void {
  for (const view of host.querySelectorAll(".veCircularView")) {
    const kept: AxisLabelBox[] = [];
    for (const wrapper of view.querySelectorAll(".veAnnotations-axisNumbers > g")) {
      const text = wrapper.querySelector<SVGElement>(".veCircularViewAxisNumber text");
      if (text === null || text === undefined) continue;
      const rect = text.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (!(rect.width > 0 && rect.height > 0) || !Number.isFinite(area)) continue;
      const entry: AxisLabelBox = { text, rect, area };
      if (overlapsEarlier(entry, kept)) {
        hideLabel(text);
      } else {
        showLabel(text);
        kept.push(entry);
      }
    }
  }
}

/** Keep at most one visible numeral where circular ruler labels collide. */
export function applyCircularAxisLabelDeclutter(host: HTMLElement): () => void {
  let frame = 0;
  let disposed = false;
  const schedule = (): void => {
    if (disposed || frame !== 0) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (!disposed) declutterHost(host);
    });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(host, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style", "transform", "d", "points"],
  });
  const resize = new ResizeObserver(schedule);
  resize.observe(host);
  window.addEventListener("resize", schedule);
  declutterHost(host);
  return (): void => {
    disposed = true;
    if (frame !== 0) window.cancelAnimationFrame(frame);
    observer.disconnect();
    resize.disconnect();
    window.removeEventListener("resize", schedule);
    for (const text of host.querySelectorAll<SVGElement>(`[${HIDDEN_ATTRIBUTE}="true"]`)) {
      showLabel(text);
    }
  };
}
