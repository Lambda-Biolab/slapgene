import type { FeatureLocation } from "@slapgene/core";
import { caretSpan, rangeSpan } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  OveConversionError,
  locationFromOve,
  locationToOve,
  projectSelection,
  selectionFromOve,
  selectionToOve,
  spanFromOve,
  spanToOve,
  type AdapterSelection,
  type OveAnnotationLocation,
} from "../src/coordinates.js";

const LENGTH = 240;

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(OveConversionError);
    expect((error as OveConversionError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code} to be thrown`);
}

describe("span conversion", () => {
  it("converts a half-open range to inclusive without losing the one-base case", () => {
    expect(spanToOve(rangeSpan(10, 20), LENGTH)).toEqual({
      kind: "range",
      range: { start: 10, end: 19 },
    });
    expect(spanToOve(rangeSpan(5, 6), LENGTH)).toEqual({
      kind: "range",
      range: { start: 5, end: 5 },
    });
  });

  it("keeps the caret discriminator across the inclusive boundary", () => {
    const projected = spanToOve(caretSpan(5), LENGTH);
    expect(projected).toEqual({ kind: "caret", range: { start: 5, end: 5 } });
    // The inclusive pair alone is ambiguous: (5, 5) is also one base.
    expect(spanFromOve({ start: 5, end: 5 }, LENGTH, "range")).toEqual(rangeSpan(5, 6));
    expect(spanFromOve({ start: 5, end: 5 }, LENGTH, "caret")).toEqual(caretSpan(5));
  });

  it("rejects empty ranges and out-of-bounds spans", () => {
    expectCode(
      () => spanFromOve({ start: 4, end: 3 }, LENGTH, "range"),
      "ove.conversion.wrap-shape",
    );
    expectCode(
      () => spanToOve({ kind: "range", start: 5, end: 5 }, LENGTH),
      "ove.conversion.empty-range",
    );
    expectCode(() => spanToOve(rangeSpan(0, LENGTH + 1), LENGTH), "ove.conversion.bounds");
    expectCode(
      () => spanFromOve({ start: 0, end: LENGTH }, LENGTH, "range"),
      "ove.conversion.bounds",
    );
    expectCode(
      () => spanFromOve({ start: 3, end: 4 }, LENGTH, "caret"),
      "ove.conversion.caret-shape",
    );
  });

  it("round-trips every non-empty span and every caret", () => {
    const spans = [
      rangeSpan(0, 1),
      rangeSpan(0, LENGTH),
      rangeSpan(120, 180),
      rangeSpan(239, 240),
      caretSpan(0),
      caretSpan(120),
      caretSpan(LENGTH),
    ];
    for (const span of spans) {
      const projected = spanToOve(span, LENGTH);
      expect(spanFromOve(projected.range, LENGTH, projected.kind)).toEqual(span);
    }
  });
});

describe("feature location conversion", () => {
  it("projects a single segment to one inclusive pair", () => {
    const location: FeatureLocation = { kind: "single", segments: [{ start: 0, end: 90 }] };
    expect(locationToOve(location, LENGTH, "circular")).toEqual({ start: 0, end: 89 });
    expect(locationFromOve({ start: 0, end: 89 }, LENGTH, "circular")).toEqual(location);
  });

  it("keeps forward joined segments in order and envelopes them ascending", () => {
    const location: FeatureLocation = {
      kind: "joined",
      segments: [
        { start: 10, end: 20 },
        { start: 40, end: 50 },
      ],
    };
    const projected = locationToOve(location, LENGTH, "linear");
    expect(projected).toEqual({
      start: 10,
      end: 49,
      locations: [
        { start: 10, end: 19 },
        { start: 40, end: 49 },
      ],
    });
    expect(locationFromOve(projected, LENGTH, "linear")).toEqual(location);
  });

  it("keeps reverse joined transcription order while enveloping by bounds", () => {
    const location: FeatureLocation = {
      kind: "joined",
      segments: [
        { start: 201, end: 240 },
        { start: 121, end: 180 },
      ],
    };
    const projected = locationToOve(location, LENGTH, "circular");
    expect(projected).toEqual({
      start: 121,
      end: 239,
      locations: [
        { start: 201, end: 239 },
        { start: 121, end: 179 },
      ],
    });
    expect(locationFromOve(projected, LENGTH, "circular")).toEqual(location);
  });

  it("projects a circular wrap as an explicit start>end pair plus both members", () => {
    const location: FeatureLocation = {
      kind: "circular-wrap",
      segments: [
        { start: 200, end: LENGTH },
        { start: 0, end: 40 },
      ],
    };
    const projected = locationToOve(location, LENGTH, "circular");
    expect(projected).toEqual({
      start: 200,
      end: 39,
      locations: [
        { start: 200, end: 239 },
        { start: 0, end: 39 },
      ],
    });
    expect(locationFromOve(projected, LENGTH, "circular")).toEqual(location);
    expectCode(
      () => locationToOve(location, LENGTH, "linear"),
      "ove.conversion.wrap-requires-circular",
    );
  });

  it("projects either stored wrap arm order identically and canonicalizes on the way back", () => {
    const lengthFirst: FeatureLocation = {
      kind: "circular-wrap",
      segments: [
        { start: 200, end: LENGTH },
        { start: 0, end: 40 },
      ],
    };
    const originFirst: FeatureLocation = {
      kind: "circular-wrap",
      segments: [
        { start: 0, end: 40 },
        { start: 200, end: LENGTH },
      ],
    };
    const projected = locationToOve(lengthFirst, LENGTH, "circular");
    expect(locationToOve(originFirst, LENGTH, "circular")).toEqual(projected);
    expect(locationFromOve(projected, LENGTH, "circular")).toEqual(lengthFirst);

    // OVE can hand the members back in either order; the result is the store's
    // canonical length-arm-first shape either way.
    const originFirstOve: OveAnnotationLocation = {
      start: 200,
      end: 39,
      locations: [
        { start: 0, end: 39 },
        { start: 200, end: 239 },
      ],
    };
    expect(locationFromOve(originFirstOve, LENGTH, "circular")).toEqual(lengthFirst);
  });

  it("rejects malformed joined and wrap envelopes instead of flattening", () => {
    const malformedJoined: OveAnnotationLocation = {
      start: 10,
      end: 49,
      locations: [
        { start: 10, end: 19 },
        { start: 60, end: 69 },
      ],
    };
    expectCode(
      () => locationFromOve(malformedJoined, LENGTH, "linear"),
      "ove.conversion.joined-shape",
    );

    const unmarkedWrap: OveAnnotationLocation = { start: 200, end: 39 };
    expectCode(
      () => locationFromOve(unmarkedWrap, LENGTH, "circular"),
      "ove.conversion.wrap-shape",
    );

    const badWrap: OveAnnotationLocation = {
      start: 200,
      end: 39,
      locations: [
        { start: 200, end: 230 },
        { start: 0, end: 39 },
      ],
    };
    expectCode(() => locationFromOve(badWrap, LENGTH, "circular"), "ove.conversion.wrap-shape");
  });

  it("rejects inclusive coordinates that have no residue at the molecule end", () => {
    expectCode(
      () => locationFromOve({ start: 0, end: LENGTH }, LENGTH, "linear"),
      "ove.conversion.bounds",
    );

    const joinedWithOutOfBoundsMember: OveAnnotationLocation = {
      start: 10,
      end: LENGTH,
      locations: [
        { start: 10, end: 20 },
        { start: 100, end: LENGTH },
      ],
    };
    expectCode(
      () => locationFromOve(joinedWithOutOfBoundsMember, LENGTH, "linear"),
      "ove.conversion.bounds",
    );

    const wrappedWithOutOfBoundsMember: OveAnnotationLocation = {
      start: 200,
      end: 39,
      locations: [
        { start: 200, end: LENGTH - 1 },
        { start: 0, end: LENGTH },
      ],
    };
    expectCode(
      () => locationFromOve(wrappedWithOutOfBoundsMember, LENGTH, "circular"),
      "ove.conversion.bounds",
    );
  });
});

describe("selection conversion", () => {
  it("round-trips a caret and a single range", () => {
    const caret: AdapterSelection = { kind: "caret", position: 17 };
    expect(selectionToOve(caret, LENGTH, "linear")).toEqual({
      selectionLayer: { start: -1, end: -1 },
      caretPosition: 17,
    });
    expect(selectionFromOve(selectionToOve(caret, LENGTH, "linear"), LENGTH, "linear")).toEqual(
      caret,
    );

    const ranges: AdapterSelection = { kind: "ranges", spans: [rangeSpan(10, 20)] };
    expect(selectionToOve(ranges, LENGTH, "linear")).toEqual({
      selectionLayer: { start: 10, end: 19 },
      caretPosition: -1,
    });
    expect(selectionFromOve(selectionToOve(ranges, LENGTH, "linear"), LENGTH, "linear")).toEqual(
      ranges,
    );
  });

  it("preserves a circular wrapped selection as two spans", () => {
    const wrapped: AdapterSelection = {
      kind: "ranges",
      spans: [rangeSpan(200, LENGTH), rangeSpan(0, 40)],
    };
    expect(selectionToOve(wrapped, LENGTH, "circular")).toEqual({
      selectionLayer: { start: 200, end: 39 },
      caretPosition: -1,
    });
    expect(
      selectionFromOve(selectionToOve(wrapped, LENGTH, "circular"), LENGTH, "circular"),
    ).toEqual(wrapped);
  });

  it("refuses to flatten a joined multi-span selection", () => {
    const joined: AdapterSelection = {
      kind: "ranges",
      spans: [rangeSpan(10, 20), rangeSpan(40, 50), rangeSpan(70, 80)],
    };
    expectCode(
      () => selectionToOve(joined, LENGTH, "linear"),
      "ove.conversion.joined-selection-unsupported",
    );
  });

  it("projects a two-segment joined selection into a primary and one extra layer", () => {
    // G02: the fork's single selection state cannot hold two pairs, but its
    // CircularView and RowItem draw `additionalSelectionLayers` as complete
    // selection layers. `selectionToOve` stays the one-layer converter and
    // refuses; `projectSelection` is what the surface dispatches.
    const joined: AdapterSelection = {
      kind: "ranges",
      spans: [rangeSpan(90, 120), rangeSpan(30, 60)],
    };
    expectCode(
      () => selectionToOve(joined, LENGTH, "circular"),
      "ove.conversion.joined-selection-unsupported",
    );
    expect(projectSelection(joined, LENGTH, "circular")).toEqual({
      // The primary pair keeps the first span; an empty pair would make the
      // row view render a third, blank selection region.
      selectionLayer: { start: 30, end: 59 },
      caretPosition: -1,
      additionalSelectionLayers: [{ start: 90, end: 119 }],
    });
  });

  it("refuses overlapping or caret-bearing joined layers instead of drawing twice", () => {
    const overlapping: AdapterSelection = {
      kind: "ranges",
      spans: [rangeSpan(10, 40), rangeSpan(30, 60)],
    };
    expectCode(
      () => projectSelection(overlapping, LENGTH, "linear"),
      "ove.conversion.joined-selection-unsupported",
    );
    const withCaret = {
      kind: "ranges",
      spans: [rangeSpan(10, 20), caretSpan(40)],
    } as unknown as AdapterSelection;
    expectCode(
      () => projectSelection(withCaret, LENGTH, "linear"),
      "ove.conversion.joined-selection-unsupported",
    );
  });

  it("keeps the single-layer projection for a caret, one range and a circular wrap", () => {
    expect(projectSelection(null, LENGTH, "circular")).toEqual({
      selectionLayer: { start: -1, end: -1 },
      caretPosition: -1,
      additionalSelectionLayers: [],
    });
    expect(projectSelection({ kind: "caret", position: 5 }, LENGTH, "linear")).toMatchObject({
      selectionLayer: { start: -1, end: -1 },
      caretPosition: 5,
    });
    expect(
      projectSelection({ kind: "ranges", spans: [rangeSpan(10, 20)] }, LENGTH, "linear"),
    ).toMatchObject({ selectionLayer: { start: 10, end: 19 } });
    expect(
      projectSelection(
        { kind: "ranges", spans: [rangeSpan(200, LENGTH), rangeSpan(0, 40)] },
        LENGTH,
        "circular",
      ),
    ).toMatchObject({ selectionLayer: { start: 200, end: 39 } });
  });

  it("rejects overlapping two-span selections instead of flattening them", () => {
    const overlapping: AdapterSelection = {
      kind: "ranges",
      spans: [rangeSpan(0, LENGTH), rangeSpan(0, 10)],
    };
    expectCode(
      () => selectionToOve(overlapping, LENGTH, "circular"),
      "ove.conversion.joined-selection-unsupported",
    );
  });

  it("rejects a wrapped selection whose trailing span exceeds the molecule", () => {
    const outOfBounds: AdapterSelection = {
      kind: "ranges",
      spans: [rangeSpan(200, LENGTH), rangeSpan(0, LENGTH + 1)],
    };
    expectCode(() => selectionToOve(outOfBounds, LENGTH, "circular"), "ove.conversion.bounds");
  });

  it("rejects out-of-bounds wrapped selection state from OVE", () => {
    expectCode(
      () =>
        selectionFromOve(
          { selectionLayer: { start: LENGTH, end: 10 }, caretPosition: -1 },
          LENGTH,
          "circular",
        ),
      "ove.conversion.bounds",
    );
    expectCode(
      () =>
        selectionFromOve(
          { selectionLayer: { start: LENGTH - 1, end: LENGTH }, caretPosition: -1 },
          LENGTH,
          "circular",
        ),
      "ove.conversion.bounds",
    );
  });

  it("rejects ambiguous caret plus selection state", () => {
    expectCode(
      () =>
        selectionFromOve(
          { selectionLayer: { start: 1, end: 2 }, caretPosition: 3 },
          LENGTH,
          "linear",
        ),
      "ove.conversion.selection-ambiguous",
    );
  });

  it("maps the sentinel state to no selection", () => {
    expect(
      selectionFromOve(
        { selectionLayer: { start: -1, end: -1 }, caretPosition: -1 },
        LENGTH,
        "linear",
      ),
    ).toBeNull();
    expect(selectionToOve(null, LENGTH, "linear")).toEqual({
      selectionLayer: { start: -1, end: -1 },
      caretPosition: -1,
    });
  });
});
