/**
 * The CU01 read-only surface's new gesture decisions.
 *
 * `read-only-surface.tsx` imports the pinned OVE fork, so the node unit suite
 * cannot load it; `e2e/ove-readonly-surface.spec.ts` proves the mount and its
 * DOM behaviour. This file pins the code this slice adds in
 * `read-only-gestures.ts`: the editor-name rule, the fork's exact `(-1, -1)`
 * synthetic clear, caret validation through the shared coordinate conversion,
 * single-range shift-extend, and the annotation canonical span. The underlying
 * coordinate, highlight, view-config and projection tables live in their own
 * suites and are deliberately not repeated here.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { OveConversionError, type AdapterSelection } from "../src/coordinates.js";
import {
  annotationGestureFromOve,
  caretGestureFromOve,
  extendSingleRangeForShift,
  isSyntheticClearLayer,
  readOnlyEditorName,
  selectionGestureFromOve,
} from "../src/read-only-gestures.js";

const LENGTH = 240;
const READ_ONLY_SURFACE_SOURCE = readFileSync(
  new URL("../src/read-only-surface.tsx", import.meta.url),
  "utf8",
);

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

describe("read-only surface store seeding", () => {
  it("seeds the snapshot and resolved profile through one updateEditor pass", () => {
    // Every updateEditor call carrying sequenceData tidies every annotation and
    // re-clones the snapshot, so a mount must not reseed the same sequence in a
    // separate bare pass before applying the resolved profile.
    const updates = READ_ONLY_SURFACE_SOURCE.match(/updateEditor\(\s*store,\s*editorName,/gu) ?? [];
    expect(updates).toHaveLength(1);
    const seed =
      /const seedEditor = \(\): void => \{[\s\S]*?\n\s{2}\};/u.exec(
        READ_ONLY_SURFACE_SOURCE,
      )?.[0] ?? "";
    expect(seed).toContain("sequenceData: storeSequenceData()");
    expect(seed).toContain("annotationVisibility: resolved.annotationVisibility");
    expect(seed).toContain("annotationLabelVisibility: resolved.annotationLabelVisibility");
    expect(READ_ONLY_SURFACE_SOURCE).toMatch(/seedEditor\(\);\s*refreshCutsites\(\);/u);
  });
});

describe("readOnlyEditorName", () => {
  it("is stable, namespaced, sanitized and disambiguated by hash", () => {
    expect(readOnlyEditorName("ro-map")).toBe(readOnlyEditorName("ro-map"));
    expect(readOnlyEditorName("ro/map")).toMatch(/^ove_readonly_ro_map_[0-9a-f]{8}$/u);
    expect(readOnlyEditorName("ro-map")).not.toBe(readOnlyEditorName("ro-map-2"));
  });
});

describe("isSyntheticClearLayer", () => {
  it("matches only the exact (-1, -1) sentinel the fork fires with a caret", () => {
    expect(isSyntheticClearLayer({ start: -1, end: -1 })).toBe(true);
    expect(isSyntheticClearLayer({ start: -1, end: 12 })).toBe(false);
    expect(isSyntheticClearLayer({ start: 12, end: -1 })).toBe(false);
    expect(isSyntheticClearLayer({ start: 0, end: 0 })).toBe(false);
    expect(isSyntheticClearLayer(null)).toBe(false);
  });
});

describe("caretGestureFromOve", () => {
  it("reports a real caret position, including the end anchor", () => {
    expect(caretGestureFromOve(7, LENGTH, "linear")).toEqual({ kind: "caret", position: 7 });
    expect(caretGestureFromOve(LENGTH, LENGTH, "linear")).toEqual({
      kind: "caret",
      position: LENGTH,
    });
  });

  it("treats the fork's -1 clear sentinel and a NaN as not-a-gesture", () => {
    expect(caretGestureFromOve(-1, LENGTH, "linear")).toBeNull();
    expect(caretGestureFromOve(Number.NaN, LENGTH, "linear")).toBeNull();
  });

  it("refuses an out-of-range position by the conversion bounds code", () => {
    expectCode(() => caretGestureFromOve(LENGTH + 1, LENGTH, "linear"), "ove.conversion.bounds");
  });
});

describe("selectionGestureFromOve", () => {
  it("converts a gesture range to a core span", () => {
    expect(selectionGestureFromOve({ start: 3, end: 10 }, LENGTH, "linear")).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 3, end: 11 }],
    });
  });

  it("refuses a half sentinel instead of guessing which endpoint died", () => {
    expectCode(
      () => selectionGestureFromOve({ start: -1, end: 12 }, LENGTH, "linear"),
      "ove.conversion.bounds",
    );
  });
});

describe("extendSingleRangeForShift", () => {
  const single: AdapterSelection = {
    kind: "ranges",
    spans: [{ kind: "range", start: 10, end: 20 }],
  };

  it("extends a single controlled range to the clicked position", () => {
    expect(extendSingleRangeForShift(single, 30, LENGTH)).toEqual({
      kind: "range",
      start: 10,
      end: 31,
    });
    expect(extendSingleRangeForShift(single, 5, LENGTH)).toEqual({
      kind: "range",
      start: 5,
      end: 11,
    });
  });

  it("clamps an extension at the end anchor so the reported span stays in bounds", () => {
    expect(extendSingleRangeForShift(single, LENGTH, LENGTH)).toEqual({
      kind: "range",
      start: 10,
      end: LENGTH,
    });
  });

  it("returns null when there is nothing to extend", () => {
    expect(extendSingleRangeForShift(null, 30, LENGTH)).toBeNull();
    expect(extendSingleRangeForShift({ kind: "caret", position: 4 }, 30, LENGTH)).toBeNull();
    expect(extendSingleRangeForShift({ kind: "ranges", spans: [] }, 30, LENGTH)).toBeNull();
    expect(
      extendSingleRangeForShift(
        {
          kind: "ranges",
          spans: [
            { kind: "range", start: 1, end: 2 },
            { kind: "range", start: 5, end: 6 },
          ],
        },
        30,
        LENGTH,
      ),
    ).toBeNull();
    expect(extendSingleRangeForShift(single, -1, LENGTH)).toBeNull();
    expect(extendSingleRangeForShift(single, 2.5, LENGTH)).toBeNull();
    expect(extendSingleRangeForShift(single, LENGTH + 1, LENGTH)).toBeNull();
  });
});

describe("annotationGestureFromOve", () => {
  it("reports the canonical span for one contiguous range", () => {
    expect(
      annotationGestureFromOve({ annotation: { id: "feat-a", start: 10, end: 89 } }, LENGTH),
    ).toEqual({
      annotationId: "feat-a",
      span: { kind: "range", start: 10, end: 90 },
    });
  });

  it("reports id only for joined and origin-crossing annotations", () => {
    expect(
      annotationGestureFromOve(
        {
          annotation: {
            id: "feat-j",
            start: 5,
            end: 50,
            locations: [
              { start: 5, end: 20 },
              { start: 30, end: 50 },
            ],
          },
        },
        LENGTH,
      ),
    ).toEqual({ annotationId: "feat-j", span: null });
    expect(
      annotationGestureFromOve({ annotation: { id: "feat-w", start: 200, end: 9 } }, LENGTH),
    ).toEqual({ annotationId: "feat-w", span: null });
  });

  it("still reports the span when the fork supplied no id", () => {
    expect(annotationGestureFromOve({ annotation: { start: 0, end: 4 } }, LENGTH)).toEqual({
      annotationId: null,
      span: { kind: "range", start: 0, end: 5 },
    });
  });
});
