import { describe, expect, it } from "vitest";

import {
  highlightLayersFromSpans,
  inclusiveRangesForSpans,
  mergeSelectionLayers,
  sanitizeHighlightLayers,
  strictHighlightLayersFromSpans,
  type OveHighlightLayer,
} from "../src/highlight-layers.js";

const REPLACED = { color: "#c62828", className: "history-color--replaced" };
const INSERTED = { color: "#1565c0", className: "history-color--inserted" };

describe("highlight layer conversion", () => {
  it("turns a half-open core span into one inclusive layer", () => {
    expect(inclusiveRangesForSpans([{ start: 2, end: 5 }], 10)).toEqual([{ start: 2, end: 4 }]);
  });

  it("splits a circular wrap into the molecule head and tail", () => {
    expect(inclusiveRangesForSpans([{ start: 8, end: 12 }], 10)).toEqual([
      { start: 8, end: 9 },
      { start: 0, end: 1 },
    ]);
  });

  it("drops empty, reversed and out-of-bounds spans instead of guessing", () => {
    expect(
      inclusiveRangesForSpans(
        [
          { start: 4, end: 4 },
          { start: 6, end: 3 },
          { start: 12, end: 14 },
        ],
        10,
      ),
    ).toEqual([]);
    expect(inclusiveRangesForSpans([{ start: 0, end: 3 }], 0)).toEqual([]);
    expect(inclusiveRangesForSpans([{ start: Number.NaN, end: 3 }], 10)).toEqual([]);
  });

  it("carries the caller's colour and class and hides carets and tooltips", () => {
    const replaced = highlightLayersFromSpans([{ start: 0, end: 2 }], 10, REPLACED);
    const inserted = highlightLayersFromSpans([{ start: 0, end: 2 }], 10, INSERTED);
    expect(replaced).toEqual([
      {
        start: 0,
        end: 1,
        color: "#c62828",
        className: "history-color--replaced",
        hideCarets: true,
        hideTitle: true,
      },
    ]);
    expect(inserted[0]?.color).toBe("#1565c0");
  });

  it("sanitises a layer that names no residue on this molecule", () => {
    const layers: readonly OveHighlightLayer[] = [
      {
        start: 0,
        end: 9,
        color: "#c62828",
        className: "history-color--replaced",
        hideCarets: true,
        hideTitle: true,
      },
      {
        start: 4,
        end: 10,
        color: "#c62828",
        className: "history-color--replaced",
        hideCarets: true,
        hideTitle: true,
      },
    ];
    expect(sanitizeHighlightLayers(layers, 10)).toHaveLength(1);
    expect(sanitizeHighlightLayers(layers, 0)).toEqual([]);
  });
});

function strictRanges(
  spans: readonly { readonly start: number; readonly end: number }[],
  length: number,
): readonly { readonly start: number; readonly end: number }[] {
  return strictHighlightLayersFromSpans(spans, length, REPLACED).map((layer) => ({
    start: layer.start,
    end: layer.end,
  }));
}

describe("strict recorded contribution spans", () => {
  it("keeps recorded order and overlaps without sorting, merging or wrapping", () => {
    expect(
      strictRanges(
        [
          { start: 5, end: 8 },
          { start: 2, end: 4 },
          { start: 3, end: 6 },
        ],
        10,
      ),
    ).toEqual([
      { start: 5, end: 7 },
      { start: 2, end: 3 },
      { start: 3, end: 5 },
    ]);
    expect(
      strictRanges(
        [
          { start: 8, end: 10 },
          { start: 0, end: 2 },
        ],
        10,
      ),
    ).toEqual([
      { start: 8, end: 9 },
      { start: 0, end: 1 },
    ]);
  });

  it("drops a wrapped, reversed or invalid v2 span instead of repairing it", () => {
    expect(strictRanges([{ start: 8, end: 12 }], 10)).toEqual([]);
    expect(strictRanges([{ start: 5, end: 5 }], 10)).toEqual([]);
    expect(strictRanges([{ start: 6, end: 4 }], 10)).toEqual([]);
    expect(strictRanges([{ start: 0, end: 3 }], 0)).toEqual([]);
    expect(strictRanges([{ start: Number.NaN, end: 3 }], 10)).toEqual([]);
  });

  it("styles strict layers with the caller's colour and class", () => {
    expect(strictHighlightLayersFromSpans([{ start: 1, end: 4 }], 10, INSERTED)).toEqual([
      {
        start: 1,
        end: 3,
        color: "#1565c0",
        className: "history-color--inserted",
        hideCarets: true,
        hideTitle: true,
      },
    ]);
  });
});

describe("merging a highlight with the document selection", () => {
  it("keeps every selection layer first and appends the highlight", () => {
    const selection = [
      { start: 0, end: 3 },
      { start: 7, end: 9 },
    ] as const;
    const highlight = highlightLayersFromSpans([{ start: 4, end: 6 }], 10, INSERTED);
    const merged = mergeSelectionLayers(selection, highlight);
    expect(merged).toHaveLength(3);
    expect(merged.slice(0, 2)).toEqual(selection);
    expect(merged[2]).toMatchObject({ start: 4, end: 5, className: "history-color--inserted" });
  });

  it("returns the same selection array when there is no highlight", () => {
    const selection = [{ start: 0, end: 3 }] as const;
    expect(mergeSelectionLayers(selection, [])).toBe(selection);
  });

  it("returns the highlight when the document selection is empty", () => {
    const highlight = highlightLayersFromSpans([{ start: 0, end: 2 }], 10, REPLACED);
    expect(mergeSelectionLayers([], highlight)).toBe(highlight);
  });
});
