/**
 * Circular ruler label declutter: only presentation attributes change, and
 * only the later numeral of an overlapping pair is hidden.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyCircularAxisLabelDeclutter } from "../src/axis-label-declutter.js";

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

function makeRect(left: number, top: number, width: number, height: number): Rect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

class FakeText {
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  constructor(readonly rect: Rect) {}

  getBoundingClientRect(): Rect {
    return this.rect;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
}

class FakeWrapper {
  constructor(readonly text: FakeText) {}

  querySelector(selector: string): FakeText | null {
    return selector === ".veCircularViewAxisNumber text" ? this.text : null;
  }
}

class FakeView {
  constructor(readonly wrappers: readonly FakeWrapper[]) {}

  querySelectorAll(selector: string): readonly FakeWrapper[] {
    return selector === ".veAnnotations-axisNumbers > g" ? this.wrappers : [];
  }
}

class FakeHost {
  constructor(readonly texts: readonly FakeText[]) {}

  querySelectorAll(selector: string): readonly unknown[] {
    if (selector === ".veCircularView") {
      return [new FakeView(this.texts.map((text) => new FakeWrapper(text)))];
    }
    if (selector === '[data-og-axis-overlap-hidden="true"]') {
      return this.texts.filter(
        (text) => text.getAttribute("data-og-axis-overlap-hidden") === "true",
      );
    }
    return [];
  }
}

class FakeObserver {
  observe(): void {
    // The initial pass and dispose are enough for these unit cases.
  }

  disconnect(): void {
    // Nothing to release.
  }
}

function installDom(): void {
  vi.stubGlobal("MutationObserver", FakeObserver);
  vi.stubGlobal("ResizeObserver", FakeObserver);
  vi.stubGlobal("window", {
    requestAnimationFrame: (callback: FrameRequestCallback): number => {
      callback(0);
      return 1;
    },
    cancelAnimationFrame: (): void => undefined,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
  });
}

describe("applyCircularAxisLabelDeclutter", () => {
  beforeEach(() => {
    installDom();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hides the later colliding numeral and keeps the first", () => {
    const origin = new FakeText(makeRect(100, 100, 24, 12));
    const final = new FakeText(makeRect(100, 100, 24, 12));
    const far = new FakeText(makeRect(180, 100, 24, 12));
    const dispose = applyCircularAxisLabelDeclutter(
      new FakeHost([origin, final, far]) as unknown as HTMLElement,
    );

    expect(origin.getAttribute("data-og-axis-overlap-hidden")).toBeNull();
    expect(origin.style.visibility).toBeUndefined();
    expect(final.getAttribute("data-og-axis-overlap-hidden")).toBe("true");
    expect(final.getAttribute("aria-hidden")).toBe("true");
    expect(final.style.visibility).toBe("hidden");
    expect(far.getAttribute("data-og-axis-overlap-hidden")).toBeNull();

    dispose();
    expect(final.getAttribute("data-og-axis-overlap-hidden")).toBeNull();
    expect(final.getAttribute("aria-hidden")).toBeNull();
    expect(final.style.visibility).toBe("");
  });

  it("keeps numerals that only touch at a sliver visible", () => {
    const first = new FakeText(makeRect(100, 100, 24, 12));
    const sliver = new FakeText(makeRect(123.5, 100, 24, 12));
    applyCircularAxisLabelDeclutter(new FakeHost([first, sliver]) as unknown as HTMLElement);

    expect(first.getAttribute("data-og-axis-overlap-hidden")).toBeNull();
    expect(sliver.getAttribute("data-og-axis-overlap-hidden")).toBeNull();
  });
});
