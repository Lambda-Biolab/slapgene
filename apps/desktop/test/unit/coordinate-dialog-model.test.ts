import { describe, expect, it } from "vitest";
import {
  parseGoToCoordinate,
  parseSelectRangeCoordinates,
} from "../../src/renderer/src/coordinate-dialog-model";

describe("parseGoToCoordinate", () => {
  it("maps 1-based entries at both bounds to 0-based caret offsets", () => {
    expect(parseGoToCoordinate("1", 8)).toEqual({ ok: true, position: 0 });
    expect(parseGoToCoordinate(" 8 ", 8)).toEqual({ ok: true, position: 7 });
  });

  it("refuses zero, out-of-range and non-integer entries by name", () => {
    expect(parseGoToCoordinate("0", 8)).toEqual({
      ok: false,
      message: "Positions are 1-based; the smallest position is 1.",
    });
    expect(parseGoToCoordinate("9", 8)).toEqual({
      ok: false,
      message: "Position 9 is outside the document (8 bp).",
    });
    expect(parseGoToCoordinate("1.5", 8).ok).toBe(false);
    expect(parseGoToCoordinate("", 8).ok).toBe(false);
    expect(parseGoToCoordinate("abc", 8).ok).toBe(false);
  });
});

describe("parseSelectRangeCoordinates", () => {
  it("returns one half-open range for a 1-based inclusive linear range", () => {
    expect(parseSelectRangeCoordinates("2", "5", 12, "linear")).toEqual({
      ok: true,
      spans: [{ kind: "range", start: 1, end: 5 }],
    });
    expect(parseSelectRangeCoordinates("12", "12", 12, "linear")).toEqual({
      ok: true,
      spans: [{ kind: "range", start: 11, end: 12 }],
    });
  });

  it("splits a circular origin-crossing range into its two core spans", () => {
    expect(parseSelectRangeCoordinates("9", "2", 12, "circular")).toEqual({
      ok: true,
      spans: [
        { kind: "range", start: 8, end: 12 },
        { kind: "range", start: 0, end: 2 },
      ],
    });
  });

  it("refuses reversed linear ranges, out-of-range endpoints and non-integers", () => {
    expect(parseSelectRangeCoordinates("5", "2", 12, "linear")).toEqual({
      ok: false,
      message: "The end 2 is before the start 5.",
    });
    expect(parseSelectRangeCoordinates("1", "13", 12, "linear")).toEqual({
      ok: false,
      message: "End 13 is outside the document (12 bp).",
    });
    expect(parseSelectRangeCoordinates("0", "2", 12, "linear").ok).toBe(false);
    expect(parseSelectRangeCoordinates("1", "two", 12, "circular").ok).toBe(false);
  });
});
