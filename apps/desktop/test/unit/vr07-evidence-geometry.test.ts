import { describe, expect, it } from "vitest";

import {
  clampRectToViewport,
  compositeColor,
  contrastRatio,
  cssContrastRatio,
  overlapArea,
  parseCssColor,
  rectContains,
  rectHeight,
  rectOf,
  rectsOverlap,
  rectWidth,
  resolveBackdrop,
  visibilityOf,
  type ClippingAncestor,
} from "../evidence/lib/vr07-geometry";

function ancestor(overrides: Partial<ClippingAncestor>): ClippingAncestor {
  return {
    tag: "div",
    id: "",
    className: "clip",
    overflowX: "hidden",
    overflowY: "hidden",
    clipLeft: null,
    clipRight: null,
    clipTop: null,
    clipBottom: null,
    ...overrides,
  };
}

describe("VR07 visibility geometry", () => {
  const viewport = rectOf(0, 0, 1000, 800);

  it("accepts an element fully inside the viewport but rejects a clipping ancestor", () => {
    const element = rectOf(100, 100, 200, 80);
    const open = visibilityOf(element, viewport, []);
    expect(open.withinViewport).toBe(true);
    expect(open.fullyInViewport).toBe(true);
    expect(open.visibleRatio).toBe(1);

    const scroller = ancestor({
      className: "modal__cell",
      clipLeft: 50,
      clipRight: 250,
      clipTop: 60,
      clipBottom: 150,
    });
    const clipped = visibilityOf(element, viewport, [scroller]);
    expect(clipped.withinViewport).toBe(true);
    expect(clipped.fullyInViewport).toBe(false);
    expect(clipped.clippedBy).toEqual([scroller]);
    expect(clipped.clip).toEqual({ left: 100, top: 100, right: 250, bottom: 150 });
    expect(clipped.visibleRatio).toBeLessThan(1);
  });

  it("intersects every clipping ancestor and respects clipping axes", () => {
    const element = rectOf(100, 100, 200, 80);
    const horizontalOnly = ancestor({
      id: "x-only",
      overflowX: "auto",
      overflowY: "visible",
      clipLeft: 120,
      clipRight: 260,
    });
    const verticalOnly = ancestor({
      id: "y-only",
      overflowX: "visible",
      overflowY: "scroll",
      clipTop: 110,
      clipBottom: 170,
    });
    const result = visibilityOf(element, viewport, [horizontalOnly, verticalOnly]);
    expect(result.clip).toEqual({ left: 120, top: 110, right: 260, bottom: 170 });
    expect(result.fullyInViewport).toBe(false);
    expect(result.clippedBy.map((entry) => entry.id)).toEqual(["x-only", "y-only"]);
    expect(result.visibleRatio).toBeCloseTo((140 * 60) / (200 * 80), 4);
  });

  it("treats an off-viewport element as not fully visible and counts visible area", () => {
    const element = rectOf(-100, 700, 140, 200);
    const result = visibilityOf(element, viewport, []);
    expect(result.withinViewport).toBe(false);
    expect(result.fullyInViewport).toBe(false);
    expect(result.visibleRatio).toBeGreaterThan(0);
    expect(result.visibleRatio).toBeLessThan(1);
    expect(result.visibleRatio).toBeCloseTo((40 * 100) / (140 * 200), 3);
  });

  it("accepts a one-pixel rounding tolerance at clipped edges", () => {
    const element = rectOf(59, 59, 100, 50);
    const scroller = ancestor({ clipLeft: 60, clipTop: 60, clipRight: 300, clipBottom: 300 });
    expect(visibilityOf(element, viewport, [scroller], 1).fullyInViewport).toBe(true);
    expect(visibilityOf(element, viewport, [scroller], 0).fullyInViewport).toBe(false);
  });

  it("detects overlap, containment and area helpers for label/ruler checks", () => {
    const a = rectOf(0, 0, 50, 20);
    const b = rectOf(40, 10, 30, 20);
    expect(rectsOverlap(a, b)).toBe(true);
    expect(rectsOverlap(a, rectOf(52, 0, 10, 10))).toBe(false);
    expect(overlapArea(a, b)).toBe(10 * 10);
    expect(rectContains(rectOf(0, 0, 100, 100), a)).toBe(true);
    expect(rectContains(a, rectOf(-3, 0, 10, 10), 0)).toBe(false);
    expect(rectWidth(a)).toBe(50);
    expect(rectHeight(a)).toBe(20);
    expect(clampRectToViewport(rectOf(-10, -10, 50, 50), a)).toEqual(rectOf(0, 0, 40, 20));
  });
});

describe("VR07 contrast helpers", () => {
  it("parses rgb/rgba and hex computed style colours", () => {
    expect(parseCssColor("rgb(255, 255, 255)")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor("rgba(17, 34, 51, 0.5)")).toEqual({ r: 17, g: 34, b: 51, a: 0.5 });
    expect(parseCssColor("#ffffff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor("none")).toBeNull();
  });

  it("computes black/white 21:1, identical colours 1:1 and translucent backdrop stacking", () => {
    const black = parseCssColor("rgb(0, 0, 0)")!;
    const white = parseCssColor("rgb(255, 255, 255)")!;
    expect(contrastRatio(black, white)).toBeCloseTo(21, 4);
    expect(contrastRatio(white, white)).toBeCloseTo(1, 4);
    const blended = compositeColor({ r: 0, g: 0, b: 0, a: 0.5 }, white);
    expect(blended).toEqual({ r: 128, g: 128, b: 128, a: 1 });
    expect(resolveBackdrop(["rgba(0, 0, 0, 0.5)", "rgb(255, 255, 255)"])).toEqual(blended);
  });

  it("resolves CSS paint/backdrop contrast for map label and highlight checks", () => {
    expect(cssContrastRatio("rgb(17, 34, 51)", ["rgb(255, 255, 255)"])).toBeGreaterThanOrEqual(4.5);
    expect(cssContrastRatio("rgb(153, 170, 187)", ["rgb(255, 255, 255)"])).toBeLessThan(3);
    expect(cssContrastRatio("none", ["rgb(255, 255, 255)"])).toBeNull();
  });
});
