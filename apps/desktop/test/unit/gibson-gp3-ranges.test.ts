/**
 * GP3: the atomic typed range editor.
 *
 * The suite has no DOM harness, so the draft validation is a pure function and
 * the editor's controlled markup is rendered to static markup. The assertions
 * pin the acceptance contract: an invalid draft never yields a span (so the
 * apply callback is never invoked), one inline reason is shown, and the applied
 * selection stays visible and authoritative until a valid draft replaces it.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  RangeDraftView,
  TypedRangeEditor,
  appliedRangeText,
  validateRangeDraft,
} from "../../src/renderer/src/components/assembly/fragment-row-editor";

const APPLIED = { kind: "range" as const, start: 4, end: 10 };

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("range draft validation", () => {
  it("commits a 1-based inclusive draft as a 0-based half-open span", () => {
    expect(
      validateRangeDraft({
        draft: { from: "5", to: "10" },
        sourceLength: 20,
        topology: "linear",
      }),
    ).toEqual({ span: { kind: "range", start: 4, end: 10 }, error: null });
  });

  it("keeps a single-base range valid", () => {
    expect(
      validateRangeDraft({
        draft: { from: "5", to: "5" },
        sourceLength: 20,
        topology: "linear",
      }).span,
    ).toEqual({ kind: "range", start: 4, end: 5 });
  });

  it("ignores surrounding whitespace", () => {
    expect(
      validateRangeDraft({
        draft: { from: " 5 ", to: " 10 " },
        sourceLength: 20,
        topology: "linear",
      }).span,
    ).toEqual({ kind: "range", start: 4, end: 10 });
  });

  it.each(["", "   ", "abc", "1.5", "1e3", "-3", "0", "21", "999999999999999999999"])(
    "refuses the malformed or out-of-range draft %j with no span",
    (text) => {
      const result = validateRangeDraft({
        draft: { from: text, to: "10" },
        sourceLength: 20,
        topology: "linear",
      });
      expect(result.span).toBeNull();
      expect(result.error).not.toBeNull();
    },
  );

  it("names the wrap on a linear source instead of accepting the old span", () => {
    const result = validateRangeDraft({
      draft: { from: "10", to: "5" },
      sourceLength: 20,
      topology: "linear",
    });
    expect(result.span).toBeNull();
    expect(result.error).toContain("linear source");
  });

  it("accepts a wrapped range on a circular source as the core wrap span", () => {
    const result = validateRangeDraft({
      draft: { from: "10", to: "5" },
      sourceLength: 20,
      topology: "circular",
    });
    expect(result).toEqual({
      span: { kind: "range", start: 9, end: 5 },
      error: null,
    });
  });

  it("names the bounds in the one inline reason", () => {
    const result = validateRangeDraft({
      draft: { from: "1", to: "21" },
      sourceLength: 20,
      topology: "linear",
    });
    expect(result.error).toContain("between 1 and 20");
  });
});

describe("range editor markup", () => {
  it("shows one inline reason, disables Apply, and keeps the applied range", () => {
    const html = renderToStaticMarkup(
      createElement(RangeDraftView, {
        testIdPrefix: "assembly-row-range-0",
        draft: { from: "10", to: "5" },
        applied: APPLIED,
        dirty: true,
        error: "The end must not come before the start.",
        onChangeFrom: (): void => undefined,
        onChangeTo: (): void => undefined,
        onApply: (): void => undefined,
        onCancel: (): void => undefined,
        onBlurCommit: (): void => undefined,
      }),
    );

    expect(html).toContain('data-draft="dirty"');
    expect(html).toContain('data-applied="5–10"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('data-testid="assembly-row-range-0-error"');
    expect(occurrences(html, 'data-testid="assembly-row-range-0-error"')).toBe(1);
    expect(html).toContain("The end must not come before the start.");
    // Apply is the atomic commit and is disabled while the draft is invalid.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="assembly-row-range-0-apply"/u);
    expect(html).not.toMatch(
      /<button[^>]*disabled=""[^>]*data-testid="assembly-row-range-0-cancel"/u,
    );
    expect(html).toContain("Applied 5–10");
  });

  it("shows no reason and both actions disabled when the draft equals the applied span", () => {
    const html = renderToStaticMarkup(
      createElement(RangeDraftView, {
        testIdPrefix: "assembly-row-range-0",
        draft: { from: "5", to: "10" },
        applied: APPLIED,
        dirty: false,
        error: null,
        onChangeFrom: (): void => undefined,
        onChangeTo: (): void => undefined,
        onApply: (): void => undefined,
        onCancel: (): void => undefined,
        onBlurCommit: (): void => undefined,
      }),
    );

    expect(html).toContain('data-draft="applied"');
    expect(html).not.toContain('data-testid="assembly-row-range-0-error"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="assembly-row-range-0-apply"/u);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="assembly-row-range-0-cancel"/u);
  });

  it("renders the stateful editor from the applied selection with Apply and Cancel", () => {
    const html = renderToStaticMarkup(
      createElement(TypedRangeEditor, {
        testIdPrefix: "assembly-vector-range",
        applied: APPLIED,
        sourceLength: 20,
        topology: "circular",
        onApply: (): void => undefined,
      }),
    );

    expect(html).toContain('data-testid="assembly-vector-range"');
    expect(html).toContain('data-testid="assembly-vector-range-from"');
    expect(html).toContain('value="5"');
    expect(html).toContain('data-testid="assembly-vector-range-to"');
    expect(html).toContain('value="10"');
    expect(html).toContain('data-testid="assembly-vector-range-apply"');
    expect(html).toContain('data-testid="assembly-vector-range-cancel"');
    expect(html).toContain('data-draft="applied"');
  });
});

describe("applied range text", () => {
  it("keeps the committed selection readable", () => {
    expect(appliedRangeText(APPLIED)).toBe("5–10");
    expect(appliedRangeText({ kind: "caret", start: 3, end: 3 })).toBe("No range applied");
    expect(appliedRangeText(null)).toBe("No range applied");
  });

  it("names a wrapped selection from its 1-based inclusive positions", () => {
    expect(appliedRangeText({ kind: "range", start: 299, end: 100 })).toBe(
      "300–100 (wraps origin)",
    );
  });
});
