import type { Span } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  sameSelectionValue,
  sameSpans,
  type DocumentSelectionValue,
} from "../../src/renderer/src/selection-value";

function range(start: number, end: number): Span {
  return { kind: "range", start, end };
}

function value(spans: readonly Span[], caret: number | null = null): DocumentSelectionValue {
  return { spans, caret };
}

describe("selection value equality", () => {
  it("treats separately constructed equal spans as equal", () => {
    expect(sameSelectionValue(value([range(2, 7)]), value([range(2, 7)]))).toBe(true);
  });

  it("distinguishes span order, bounds and count", () => {
    const base = value([range(2, 7), range(9, 11)]);
    expect(sameSelectionValue(base, value([range(9, 11), range(2, 7)]))).toBe(false);
    expect(sameSelectionValue(base, value([range(2, 8), range(9, 11)]))).toBe(false);
    expect(sameSelectionValue(base, value([range(2, 7)]))).toBe(false);
  });

  it("compares caret values and the undefined side", () => {
    expect(sameSelectionValue(value([], 4), value([], 4))).toBe(true);
    expect(sameSelectionValue(value([], 4), value([], 5))).toBe(false);
    expect(sameSelectionValue(undefined, value([]))).toBe(false);
    expect(sameSelectionValue(undefined, undefined)).toBe(true);
  });

  it("sameSpans keeps caret and range kinds distinct", () => {
    expect(sameSpans([], [])).toBe(true);
    expect(
      sameSpans([{ kind: "caret", start: 3, end: 3 }], [{ kind: "caret", start: 3, end: 3 }]),
    ).toBe(true);
    expect(
      sameSpans([{ kind: "caret", start: 3, end: 3 }], [{ kind: "range", start: 3, end: 3 }]),
    ).toBe(false);
  });
});
