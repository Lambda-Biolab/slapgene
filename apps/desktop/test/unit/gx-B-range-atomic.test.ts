/**
 * GX6 (Lane B) — atomic range editing.
 *
 * No DOM harness runs in this suite, so the draft lifecycle is exercised through
 * the pure transition the rendered editor delegates to. The contract under test:
 * a blur (Tab away from one of the two endpoints) never publishes a range,
 * Enter/Apply publish one whole validated range, and Escape/Cancel restore the
 * previously applied span. A partial draft must leave both the applied range and
 * the caller's primers untouched because no apply callback is reached.
 *
 * The module is loaded with `vi.importActual` and a plain path: the renderer
 * `.tsx` import would otherwise be compiled by tsconfig.test.json, which has no
 * JSX setting. This runs the real code; only the static type resolution is
 * deferred to the renderer tsconfig.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Span } from "@slapgene/core";

interface RangeDraft {
  readonly from: string;
  readonly to: string;
}
interface EditorModule {
  rangeDraftOfSpan(span: Span | null): RangeDraft;
  rangeEventTransition(
    applied: Span | null,
    draft: RangeDraft,
    event: "blur" | "enter" | "apply" | "cancel",
    args: { readonly sourceLength: number; readonly topology: "linear" | "circular" },
  ): { readonly applied: Span | null; readonly draft: RangeDraft };
  RangeDraftView: (props: {
    readonly testIdPrefix: string;
    readonly draft: RangeDraft;
    readonly applied: Span | null;
    readonly dirty: boolean;
    readonly error: string | null;
    readonly onChangeFrom: (value: string) => void;
    readonly onChangeTo: (value: string) => void;
    readonly onApply: () => void;
    readonly onCancel: () => void;
    readonly onBlurCommit: () => void;
  }) => ReactNode;
  CircularSourceGuidance: (props: {
    readonly topology: "linear" | "circular";
    readonly mode: "template" | "direct";
    readonly index: number;
  }) => ReactNode;
}

const EDITOR_PATH = "../../src/renderer/src/components/assembly/fragment-row-editor";
let editor: EditorModule;

beforeAll(async () => {
  editor = (await vi.importActual(EDITOR_PATH)) as unknown as EditorModule;
});

const APPLIED: Span = { kind: "range", start: 4, end: 10 };
const ARGS = { sourceLength: 1000, topology: "circular" as const };

describe("GX6 atomic range lifecycle", () => {
  it("keeps the applied range and a partial draft unchanged on blur of the first endpoint", () => {
    const partial = { from: "151", to: "" };
    const next = editor.rangeEventTransition(APPLIED, partial, "blur", ARGS);
    expect(next.applied).toEqual(APPLIED);
    expect(next.draft).toEqual(partial);
  });

  it("keeps the applied range unchanged when Tab moves between two filled endpoints", () => {
    const full = { from: "151", to: "770" };
    const afterFirstBlur = editor.rangeEventTransition(APPLIED, full, "blur", ARGS);
    const afterSecondBlur = editor.rangeEventTransition(afterFirstBlur.applied, full, "blur", ARGS);
    expect(afterSecondBlur.applied).toEqual(APPLIED);
    expect(afterSecondBlur.draft).toEqual(full);
  });

  it("publishes the whole range on Apply and normalises the draft to it", () => {
    const next = editor.rangeEventTransition(APPLIED, { from: "151", to: "770" }, "apply", ARGS);
    expect(next.applied).toEqual({ kind: "range", start: 150, end: 770 });
    expect(next.draft).toEqual({ from: "151", to: "770" });
  });

  it("treats Enter as the same atomic commit as Apply", () => {
    const fromApply = editor.rangeEventTransition(
      APPLIED,
      { from: "151", to: "770" },
      "apply",
      ARGS,
    );
    const fromEnter = editor.rangeEventTransition(
      APPLIED,
      { from: "151", to: "770" },
      "enter",
      ARGS,
    );
    expect(fromEnter).toEqual(fromApply);
  });

  it("never publishes an invalid draft, so the prior applied range stays authoritative", () => {
    for (const draft of [
      { from: "151", to: "" },
      { from: "1001", to: "770" },
      { from: "abc", to: "770" },
    ]) {
      const next = editor.rangeEventTransition(APPLIED, draft, "apply", ARGS);
      expect(next.applied).toEqual(APPLIED);
      expect(next.draft).toEqual(draft);
    }
  });

  it("restores the applied range on Cancel without publishing", () => {
    const next = editor.rangeEventTransition(APPLIED, { from: "151", to: "" }, "cancel", ARGS);
    expect(next.applied).toEqual(APPLIED);
    expect(next.draft).toEqual(editor.rangeDraftOfSpan(APPLIED));
  });

  it("keeps the wrapped applied range distinct from a linear refusal", () => {
    const wrapped: Span = { kind: "range", start: 299, end: 100 };
    const next = editor.rangeEventTransition(wrapped, { from: "300", to: "100" }, "apply", {
      ...ARGS,
      topology: "linear",
    });
    expect(next.applied).toEqual(wrapped);
  });
});

describe("GX6 circular-source guidance", () => {
  it("names the preparation requirement for a direct circular fragment only", () => {
    const circularDirect = renderToStaticMarkup(
      createElement(editor.CircularSourceGuidance, {
        topology: "circular",
        mode: "direct",
        index: 0,
      }),
    );
    expect(circularDirect).toContain("Circular source needs PCR or supported preparation");
    expect(circularDirect).toContain('data-testid="assembly-row-circular-guidance-0"');

    for (const props of [
      { topology: "linear" as const, mode: "direct" as const, index: 0 },
      { topology: "circular" as const, mode: "template" as const, index: 0 },
    ]) {
      expect(renderToStaticMarkup(createElement(editor.CircularSourceGuidance, props))).toBe("");
    }
  });
});

describe("GX6 range editor markup keeps the prior applied range visible", () => {
  it("shows the applied range beside a dirty partial draft", () => {
    const html = renderToStaticMarkup(
      createElement(editor.RangeDraftView, {
        testIdPrefix: "assembly-vector-range",
        draft: { from: "151", to: "" },
        applied: APPLIED,
        dirty: true,
        error: null,
        onChangeFrom: (): void => undefined,
        onChangeTo: (): void => undefined,
        onApply: (): void => undefined,
        onCancel: (): void => undefined,
        onBlurCommit: (): void => undefined,
      }),
    );
    expect(html).toContain('data-draft="dirty"');
    expect(html).toContain('data-applied="5–10"');
    expect(html).toContain("Applied 5–10");
  });
});
