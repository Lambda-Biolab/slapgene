import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { circularBaseNumber } from "../src/circular-base.js";
import { attachSequenceOverlay, type SequenceOverlayHandle } from "../src/sequence-overlay.js";

const CHAR_WIDTH = 9;

type FakeListener = (event: unknown) => void;

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({ left, top, width, height, right: left + width, bottom: top + height }),
  };
}

function matchesSimple(element: FakeElement, selector: string): boolean {
  if (selector.startsWith(".")) return element.classes.has(selector.slice(1));
  const attribute = /^\[data-([a-z-]+)\]$/u.exec(selector);
  if (attribute !== null) {
    const raw = attribute[1] ?? "";
    const key = raw.replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());
    return element.dataset[key] !== undefined;
  }
  return element.tagName === selector;
}

function matchesSelector(element: FakeElement, selector: string): boolean {
  const parts = selector.trim().split(/\s+/u);
  const last = parts.at(-1);
  if (last === undefined || !matchesSimple(element, last)) return false;
  let ancestor = element.parent;
  for (let index = parts.length - 2; index >= 0; index -= 1) {
    const part = parts[index];
    while (ancestor !== null && part !== undefined && !matchesSimple(ancestor, part)) {
      ancestor = ancestor.parent;
    }
    if (ancestor === null) return false;
    ancestor = ancestor.parent;
  }
  return true;
}

class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  parent: FakeElement | null = null;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly classes = new Set<string>();
  textContent = "";
  hidden = false;
  private layoutWidth = 0;
  private layoutHeight = 0;
  rect: DOMRect = makeRect(0, 0, 0, 0);

  // A hidden HTML element reports zero offset size in the browser; mirror that
  // so the first-hover placement test cannot read stale measurements.
  get offsetWidth(): number {
    return this.hidden ? 0 : this.layoutWidth;
  }

  set offsetWidth(value: number) {
    this.layoutWidth = value;
  }

  get offsetHeight(): number {
    return this.hidden ? 0 : this.layoutHeight;
  }

  set offsetHeight(value: number) {
    this.layoutHeight = value;
  }
  private readonly listeners = new Map<string, FakeListener[]>();

  constructor(tagName: string, className = "") {
    this.tagName = tagName;
    if (className !== "") this.className = className;
  }

  get className(): string {
    return [...this.classes].join(" ");
  }

  set className(value: string) {
    this.classes.clear();
    for (const token of value.split(/\s+/u)) {
      if (token !== "") this.classes.add(token);
    }
  }

  append(...children: FakeElement[]): void {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
  }

  remove(): void {
    if (this.parent === null) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = null;
  }

  getBoundingClientRect(): DOMRect {
    return this.rect;
  }

  getAttribute(name: string): string | null {
    return name === "class" ? this.className : null;
  }

  addEventListener(type: string, listener: FakeListener): void {
    const current = this.listeners.get(type) ?? [];
    current.push(listener);
    this.listeners.set(type, current);
  }

  removeEventListener(type: string, listener: FakeListener): void {
    const current = this.listeners.get(type);
    if (current === undefined) return;
    this.listeners.set(
      type,
      current.filter((entry) => entry !== listener),
    );
  }

  emitMouse(type: string, event: { target: FakeElement; clientX: number; clientY: number }): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  emitScroll(): void {
    for (const listener of this.listeners.get("scroll") ?? []) {
      listener({ target: this });
    }
  }

  querySelectorAll(selector: string): FakeElement[] {
    const matches: FakeElement[] = [];
    const visit = (element: FakeElement): void => {
      for (const child of element.children) {
        if (matchesSelector(child, selector)) matches.push(child);
        visit(child);
      }
    };
    visit(this);
    return matches;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  closest(selector: string): FakeElement | null {
    return closestFrom(this, selector);
  }
}

function closestFrom(start: FakeElement, selector: string): FakeElement | null {
  let current: FakeElement | null = start;
  while (current !== null) {
    if (matchesSelector(current, selector)) return current;
    current = current.parent;
  }
  return null;
}

class FakeResizeObserver {
  observe(): void {
    // The hover read-out does not depend on resize notifications.
  }

  disconnect(): void {
    // Nothing to release in the fake observer.
  }
}

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];
  private readonly callback: MutationCallback;
  private observing = false;

  constructor(callback: MutationCallback) {
    this.callback = callback;
    FakeMutationObserver.instances.push(this);
  }

  static reset(): void {
    FakeMutationObserver.instances = [];
  }

  static triggerObserved(records: readonly MutationRecord[] = []): void {
    for (const instance of [...FakeMutationObserver.instances]) {
      if (instance.observing) {
        instance.callback([...records], instance as unknown as MutationObserver);
      }
    }
  }

  observe(): void {
    this.observing = true;
  }

  disconnect(): void {
    this.observing = false;
  }
}

function installDom(): void {
  FakeMutationObserver.reset();
  vi.stubGlobal("document", {
    createElement: (tagName: string): FakeElement => new FakeElement(tagName),
  });
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("MutationObserver", FakeMutationObserver);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback): number => {
    callback(0);
    return 1;
  });
}

interface RowSpec {
  readonly rowNumber: number;
  readonly bases: number;
  readonly fullRowBases?: number;
  readonly wrapperWidth?: number;
  readonly left?: number;
  readonly top?: number;
}

interface Harness {
  readonly host: FakeElement;
  readonly rows: readonly FakeElement[];
  readonly hover: FakeElement;
  readonly selection: FakeElement;
  readonly selectionLayer: FakeElement;
  readonly handle: SequenceOverlayHandle;
  hoverAt(rowIndex: number, offsetBases: number): string;
  moveCellX(rowIndex: number, clientX: number): void;
}

function createHarness(specs: readonly RowSpec[], sequenceLength: number): Harness {
  const host = new FakeElement("div");
  const labelHost = new FakeElement("div");
  host.rect = makeRect(0, 0, 800, 600);
  labelHost.rect = makeRect(0, 0, 800, 600);
  const widest = Math.max(1, ...specs.map((spec) => spec.fullRowBases ?? spec.bases));
  const selectionLayer = new FakeElement("div", "veRowViewSelectionLayer");
  selectionLayer.rect = makeRect(120, 80, 90, 15);
  host.append(selectionLayer);
  const rows = specs.map((spec, index) => {
    const row = new FakeElement("div");
    row.dataset["rowNumber"] = String(spec.rowNumber);
    const left = spec.left ?? 0;
    const top = spec.top ?? index * 60;
    const fullRowWidth = widest * CHAR_WIDTH;
    const sequence = new FakeElement("div", "ve-row-item-sequence");
    // The wrapper is the full uniform row width, even on a short trailing row.
    sequence.rect = makeRect(left, top, spec.wrapperWidth ?? fullRowWidth, 24);
    const textContainer = new FakeElement("svg", "rowViewTextContainer");
    textContainer.rect = makeRect(left, top, spec.bases * CHAR_WIDTH, 16);
    const text = new FakeElement("text");
    text.textContent = "A".repeat(spec.bases);
    textContainer.append(text);
    sequence.append(textContainer);
    row.append(sequence);
    row.rect = makeRect(left, top, fullRowWidth, 24);
    host.append(row);
    return row;
  });
  const handle = attachSequenceOverlay(
    host as unknown as HTMLElement,
    labelHost as unknown as HTMLElement,
    () => sequenceLength,
  );
  const hover = labelHost.children.find(
    (child) => child.dataset["testid"] === "sequence-hover-position",
  );
  const selection = labelHost.children.find(
    (child) => child.dataset["testid"] === "sequence-selection-range",
  );
  if (hover === undefined) throw new Error("hover pill was not mounted");
  if (selection === undefined) throw new Error("selection pill was not mounted");
  const moveCellX = (rowIndex: number, clientX: number): void => {
    const row = rows[rowIndex];
    if (row === undefined) throw new Error(`row ${String(rowIndex)} is not mounted`);
    const text = row.querySelector(".rowViewTextContainer");
    if (text === null) throw new Error("row has no sequence text container");
    host.emitMouse("mousemove", {
      target: row,
      clientX,
      clientY: text.rect.top + text.rect.height / 2,
    });
  };
  return {
    host,
    rows,
    hover,
    selection,
    selectionLayer,
    handle,
    moveCellX,
    hoverAt(rowIndex: number, offsetBases: number): string {
      const row = rows[rowIndex];
      if (row === undefined) throw new Error(`row ${String(rowIndex)} is not mounted`);
      const text = row.querySelector(".rowViewTextContainer");
      if (text === null) throw new Error("row has no sequence text container");
      const rect = text.getBoundingClientRect();
      moveCellX(rowIndex, rect.left + offsetBases * CHAR_WIDTH);
      expect(hover.hidden).toBe(false);
      return hover.textContent;
    },
  };
}

describe("sequence overlay linear row read-out", () => {
  beforeEach(() => {
    installDom();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports the document position when earlier rows are virtualized away", () => {
    const harness = createHarness(
      [
        { rowNumber: 12, bases: 100 },
        { rowNumber: 13, bases: 100 },
      ],
      2427,
    );
    try {
      expect(harness.hoverAt(1, 0)).toBe("1301");
      expect(harness.hoverAt(1, 13)).toBe("1314");
      expect(harness.hoverAt(1, 99)).toBe("1400");
    } finally {
      harness.handle.dispose();
    }
  });

  it("starts a trailing short row at the full row width, not the rendered sum", () => {
    const harness = createHarness(
      [
        { rowNumber: 13, bases: 100 },
        { rowNumber: 14, bases: 27 },
      ],
      1427,
    );
    try {
      expect(harness.hoverAt(1, 0)).toBe("1401");
      expect(harness.hoverAt(1, 8)).toBe("1409");
      expect(harness.hoverAt(1, 26)).toBe("1427");
    } finally {
      harness.handle.dispose();
    }
  });

  it("maps a sole short trailing row without any full row in the DOM", () => {
    const harness = createHarness([{ rowNumber: 72, bases: 35, fullRowBases: 100 }], 7235);
    try {
      expect(harness.hoverAt(0, 0)).toBe("7201");
      expect(harness.hoverAt(0, 34)).toBe("7235");
    } finally {
      harness.handle.dispose();
    }
  });

  it("derives the row width from the molecule length when a sole short wrapper is absent", () => {
    const harness = createHarness(
      [{ rowNumber: 72, bases: 35, fullRowBases: 100, wrapperWidth: 0 }],
      7235,
    );
    try {
      expect(harness.hoverAt(0, 0)).toBe("7201");
      expect(harness.hoverAt(0, 34)).toBe("7235");
    } finally {
      harness.handle.dispose();
    }
  });

  it("rejects pointers past a short trailing row's rendered text width", () => {
    const harness = createHarness([{ rowNumber: 72, bases: 35, fullRowBases: 100 }], 7235);
    try {
      const row = harness.rows[0];
      const text = row?.querySelector(".rowViewTextContainer");
      if (row === undefined || text === null || text === undefined) {
        throw new Error("missing short row geometry");
      }
      const rect = text.getBoundingClientRect();
      harness.host.emitMouse("mousemove", {
        target: row,
        clientX: rect.left + rect.width + 1,
        clientY: rect.top + rect.height / 2,
      });
      expect(harness.hover.hidden).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps a single-row document anchored at base 1 and final base", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 57 }], 57);
    try {
      expect(harness.hoverAt(0, 0)).toBe("1");
      expect(harness.hoverAt(0, 56)).toBe("57");
    } finally {
      harness.handle.dispose();
    }
  });

  it("maps row boundaries and resize-width wrapping from geometry", () => {
    const narrow = createHarness(
      [
        { rowNumber: 0, bases: 80, fullRowBases: 80 },
        { rowNumber: 1, bases: 80, fullRowBases: 80 },
      ],
      160,
    );
    try {
      expect(narrow.hoverAt(0, 0)).toBe("1");
      expect(narrow.hoverAt(0, 79)).toBe("80");
      expect(narrow.hoverAt(1, 0)).toBe("81");
      expect(narrow.hoverAt(1, 79)).toBe("160");
    } finally {
      narrow.handle.dispose();
    }
    const wider = createHarness(
      [
        { rowNumber: 0, bases: 120, fullRowBases: 120 },
        { rowNumber: 1, bases: 120, fullRowBases: 120 },
        { rowNumber: 2, bases: 120, fullRowBases: 120 },
      ],
      360,
    );
    try {
      expect(wider.hoverAt(2, 0)).toBe("241");
      expect(wider.hoverAt(2, 119)).toBe("360");
    } finally {
      wider.handle.dispose();
    }
  });

  it("anchors the hover pill to the base cell, not the pointer position", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 100, top: 80 }], 100);
    try {
      harness.hover.offsetWidth = 24;
      harness.hover.offsetHeight = 18;
      const text = harness.rows[0]?.querySelector(".rowViewTextContainer");
      if (text === null || text === undefined) throw new Error("missing text geometry");
      const left = text.rect.left;
      // A cell near the left edge still keeps the pill fully inside the host.
      harness.moveCellX(0, left + 1);
      expect(harness.hover.textContent).toBe("1");
      expect(harness.hover.style["left"]).toBe("12px");

      const cellStart = left + 10 * CHAR_WIDTH;
      harness.moveCellX(0, cellStart + 1);
      expect(harness.hover.textContent).toBe("11");
      const firstLeft = harness.hover.style["left"];
      const firstTop = harness.hover.style["top"];
      expect(firstLeft).toBe("94.5px");
      expect(firstTop).toBe("74px");
      expect(harness.hover.style["transform"]).toBe("translate(-50%, -100%)");

      // Moving inside the same cell keeps the anchor and only changes the base
      // when the pointer crosses into the next rendered base cell.
      harness.moveCellX(0, cellStart + CHAR_WIDTH - 1);
      expect(harness.hover.textContent).toBe("11");
      expect(harness.hover.style["left"]).toBe(firstLeft);
      harness.moveCellX(0, cellStart + CHAR_WIDTH + 1);
      expect(harness.hover.textContent).toBe("12");
      expect(harness.hover.style["left"]).toBe("103.5px");
    } finally {
      harness.handle.dispose();
    }
  });

  it("anchors the selection pill over the rendered selection layer", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 20 }], 20);
    try {
      harness.selection.offsetWidth = 90;
      harness.handle.setSelectionLabel("1..10 = 10 bp");
      expect(harness.selection.hidden).toBe(false);
      expect(harness.selection.textContent).toBe("1..10 = 10 bp");
      // Selection layer spans 120..210; its center is 165.
      expect(harness.selection.style["left"]).toBe("165px");
      expect(harness.selection.style["top"]).toBe("54px");
    } finally {
      harness.handle.dispose();
    }
  });

  it("clamps the selection pill inside the host using its visible width", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 20 }], 20);
    try {
      harness.selection.offsetWidth = 90;
      harness.selectionLayer.rect = makeRect(0, 80, 10, 15);
      harness.handle.setSelectionLabel("1..2 = 2 bp");
      expect(harness.selection.hidden).toBe(false);
      expect(harness.selection.style["left"]).toBe("45px");
    } finally {
      harness.handle.dispose();
    }
  });

  it("repositioning the selection pill when the selection layer mounts after its label update", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 20 }], 20);
    try {
      harness.selection.offsetWidth = 90;
      // OVE clears the layer while re-applying a selection; the label update's
      // placement frame sees no layer and hides the pill.
      harness.selectionLayer.rect = makeRect(0, 0, 0, 0);
      harness.handle.setSelectionLabel("1..10 = 10 bp");
      expect(harness.selection.hidden).toBe(true);

      // The re-applied selection layer mounts visibly without another selection
      // label change or row scroll; the pill must still appear over it.
      harness.selectionLayer.rect = makeRect(120, 80, 90, 15);
      FakeMutationObserver.triggerObserved();
      expect(harness.selection.hidden).toBe(false);
      expect(harness.selection.textContent).toBe("1..10 = 10 bp");
      expect(harness.selection.style["left"]).toBe("165px");
    } finally {
      harness.handle.dispose();
    }
  });

  it("ignores cutsite overlay layers when anchoring the selection pill", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 20 }], 20);
    try {
      harness.selection.offsetWidth = 90;
      // The real selection layer is off-screen; a visible cutsite label overlay
      // shares the row-view selection class but is not the document selection.
      harness.selectionLayer.remove();
      const cutsiteLayer = new FakeElement(
        "div",
        "cutsiteLabelSelectionLayer veSelectionLayer veRowViewSelectionLayer notCaret",
      );
      cutsiteLayer.rect = makeRect(120, 80, 90, 15);
      harness.host.append(cutsiteLayer);

      harness.handle.setSelectionLabel("1..10 = 10 bp");
      expect(harness.selection.hidden).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("anchors the selection pill to the document selection rather than a highlight overlay", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 20 }], 20);
    try {
      harness.selection.offsetWidth = 90;
      // OVE renders highlight layers before the document selection in the same
      // selection channel. A History Color or Find match is not a selection.
      harness.selectionLayer.remove();
      for (const className of ["history-color--replaced", "find-color--match"]) {
        const highlight = new FakeElement(
          "div",
          `${className} veSelectionLayer veRowViewSelectionLayer notCaret`,
        );
        highlight.rect = makeRect(10, 80, 20, 15);
        harness.host.append(highlight);
      }
      harness.host.append(harness.selectionLayer);

      harness.handle.setSelectionLabel("1..10 = 10 bp");
      expect(harness.selection.hidden).toBe(false);
      expect(harness.selection.style["left"]).toBe("165px");
    } finally {
      harness.handle.dispose();
    }
  });

  it("ignores the overlay pill's own mutations when observing the host", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 20 }], 20);
    try {
      harness.selection.offsetWidth = 90;
      harness.handle.setSelectionLabel("1..10 = 10 bp");
      const raf = vi.fn((callback: FrameRequestCallback): number => {
        callback(0);
        return 1;
      });
      vi.stubGlobal("requestAnimationFrame", raf);

      FakeMutationObserver.triggerObserved([
        { type: "childList", target: harness.selection } as unknown as MutationRecord,
        { type: "attributes", target: harness.hover } as unknown as MutationRecord,
      ]);
      expect(raf).not.toHaveBeenCalled();

      FakeMutationObserver.triggerObserved([
        { type: "childList", target: harness.host } as unknown as MutationRecord,
      ]);
      expect(raf).toHaveBeenCalledTimes(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("repositions the selection pill when the row view scrolls and hides it off-screen", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 20 }], 20);
    try {
      harness.selection.offsetWidth = 90;
      harness.handle.setSelectionLabel("1..10 = 10 bp");
      harness.selectionLayer.rect = makeRect(300, 200, 90, 15);
      harness.hover.hidden = false;

      harness.host.emitScroll();

      expect(harness.selection.hidden).toBe(false);
      expect(harness.selection.style["left"]).toBe("345px");
      expect(harness.selection.style["top"]).toBe("174px");
      expect(harness.hover.hidden).toBe(true);

      // Scrolling the selection layer above the rendered host hides the pill
      // instead of clamping it to the top edge as a stale readout.
      harness.selectionLayer.rect = makeRect(120, -40, 90, 15);
      harness.host.emitScroll();
      expect(harness.selection.hidden).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("flips the hover pill below a base cell when the upper placement covers an axis digit", () => {
    const harness = createHarness([{ rowNumber: 0, bases: 100, top: 80 }], 100);
    try {
      harness.hover.offsetWidth = 24;
      harness.hover.offsetHeight = 18;
      // A previous row's ruler tick sits in the upper pill's box (top 56..74).
      const axis = new FakeElement("div", "veRowViewAxis");
      const tick = new FakeElement("text");
      tick.rect = makeRect(0, 60, 20, 10);
      axis.append(tick);
      harness.host.append(axis);

      const text = harness.rows[0]?.querySelector(".rowViewTextContainer");
      if (text === null || text === undefined) throw new Error("missing text geometry");
      harness.moveCellX(0, text.rect.left + 1);

      expect(harness.hover.hidden).toBe(false);
      expect(harness.hover.textContent).toBe("1");
      expect(harness.hover.style["left"]).toBe("12px");
      expect(harness.hover.style["top"]).toBe("102px");
      expect(harness.hover.style["transform"]).toBe("translate(-50%, 0)");
    } finally {
      harness.handle.dispose();
    }
  });

  it("maps circular origin and rotation angles to 1-based bases", () => {
    expect(circularBaseNumber(0, 0, 100)).toBe(1);
    expect(circularBaseNumber(Math.PI / 2, 0, 100)).toBe(26);
    expect(circularBaseNumber(Math.PI * 2 - 0.001, 0, 100)).toBe(100);
    expect(circularBaseNumber(Math.PI / 2, Math.PI / 2, 100)).toBe(1);
    expect(circularBaseNumber(0, 0, 0)).toBeNull();
  });
});
