import { describe, expect, it } from "vitest";

import {
  caretSpan,
  parseSpan,
  rangeSpan,
  spanContains,
  spanLength,
  spanWithin,
  spanWithinIssues,
  spansEqual,
  spansIntersect,
  splitCircularRange,
} from "../src/index.js";
import { expectIssue, expectValid, issueCodes } from "./helpers.js";

describe("Span", () => {
  it("treats ranges as 0-based half-open", () => {
    const span = rangeSpan(3, 5);
    expect(spanLength(span)).toBe(2);
    expect(spanContains(span, 2)).toBe(false);
    expect(spanContains(span, 3)).toBe(true);
    expect(spanContains(span, 4)).toBe(true);
    expect(spanContains(span, 5)).toBe(false);
  });

  it("keeps a one-base range distinct from a caret at the same position", () => {
    const oneBase = rangeSpan(4, 5);
    const caret = caretSpan(4);

    expect(spanLength(oneBase)).toBe(1);
    expect(spanLength(caret)).toBe(0);
    expect(spanContains(oneBase, 4)).toBe(true);
    expect(spanContains(caret, 4)).toBe(false);
    expect(spansEqual(oneBase, caret)).toBe(false);
    expect(oneBase).toEqual({ kind: "range", start: 4, end: 5 });
    expect(caret).toEqual({ kind: "caret", start: 4, end: 4 });
    expect(expectValid(parseSpan(oneBase)).kind).toBe("range");
    expect(expectValid(parseSpan(caret)).kind).toBe("caret");
  });

  it("rejects an empty range and a non-zero-width caret", () => {
    const emptyRange = parseSpan({ kind: "range", start: 5, end: 5 });
    const wideCaret = parseSpan({ kind: "caret", start: 4, end: 5 });

    expect(emptyRange.ok).toBe(false);
    if (!emptyRange.ok) {
      expectIssue(emptyRange.diagnostics, "span.range-empty");
    }
    expect(wideCaret.ok).toBe(false);
    if (!wideCaret.ok) {
      expectIssue(wideCaret.diagnostics, "span.caret-not-zero-width");
    }
  });

  it("bounds carets at the molecule end and ranges at the exclusive end", () => {
    expect(spanWithin(caretSpan(10), 10)).toBe(true);
    expect(spanWithin(caretSpan(11), 10)).toBe(false);
    expect(spanWithin(rangeSpan(9, 10), 10)).toBe(true);
    expect(spanWithin(rangeSpan(9, 11), 10)).toBe(false);
    expect(issueCodes(spanWithinIssues(caretSpan(11), 10))).toContain("span.caret-out-of-bounds");
    expect(issueCodes(spanWithinIssues(rangeSpan(9, 11), 10))).toContain(
      "span.range-out-of-bounds",
    );
  });

  it("uses half-open intersection semantics", () => {
    expect(spansIntersect(rangeSpan(0, 5), rangeSpan(5, 10))).toBe(false);
    expect(spansIntersect(rangeSpan(0, 5), rangeSpan(4, 10))).toBe(true);
    expect(spansIntersect(rangeSpan(0, 5), caretSpan(2))).toBe(false);
  });

  it("splits circular ranges explicitly at the origin", () => {
    expect(splitCircularRange(10, 20, 240)).toEqual({
      kind: "single",
      segments: [rangeSpan(10, 20)],
    });
    expect(splitCircularRange(0, 240, 240)).toEqual({
      kind: "single",
      segments: [rangeSpan(0, 240)],
    });
    expect(splitCircularRange(200, 40, 240)).toEqual({
      kind: "wrap",
      segments: [rangeSpan(200, 240), rangeSpan(0, 40)],
    });
  });

  it("rejects circular ranges that are empty or out of bounds", () => {
    expect(() => splitCircularRange(0, 0, 240)).toThrow(RangeError);
    expect(() => splitCircularRange(240, 10, 240)).toThrow(RangeError);
    expect(() => splitCircularRange(0, 10, 0)).toThrow(RangeError);
    expect(() => splitCircularRange(-1, 10, 240)).toThrow(RangeError);
  });

  it("rejects non-finite JSON coordinates before schema parsing", () => {
    const result = parseSpan({ kind: "range", start: Number.NaN, end: 5 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expectIssue(result.diagnostics, "json.non-finite-number");
    }
  });

  it("rejects impossible constructor inputs", () => {
    expect(() => rangeSpan(5, 5)).toThrow(RangeError);
    expect(() => rangeSpan(-1, 5)).toThrow(RangeError);
    expect(() => caretSpan(-1)).toThrow(RangeError);
    expect(() => caretSpan(1.5)).toThrow(RangeError);
  });
});
