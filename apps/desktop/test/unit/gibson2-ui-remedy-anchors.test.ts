/**
 * GU7/GU8 follow-up: the real, focusable controls a readiness remedy names
 * publish one queryable anchor. The coordinator focuses
 * `[data-remedy-focus="<kind>:<occurrenceId>"]`; these tests pin that the
 * anchors sit on the controls themselves, not on a nearby wrapper.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TypedRangeEditor } from "../../src/renderer/src/components/assembly/fragment-row-editor";
import {
  VectorPcrFieldset,
  VectorSourceField,
} from "../../src/renderer/src/components/assembly/vector-step";

const noop = (): void => undefined;

describe("remedy focus anchors", () => {
  it("anchors the vector primer design button", () => {
    const html = renderToStaticMarkup(
      createElement(VectorPcrFieldset, {
        hint: "Design the vector pair",
        designing: false,
        canDesign: true,
        onDesign: noop,
      }),
    );
    expect(html).toContain('data-remedy-focus="primer-design:vector"');
    expect(html).toContain('data-testid="assembly-gibson-vector-design"');
  });

  it("anchors the vector source picker on its select", () => {
    const html = renderToStaticMarkup(
      createElement(VectorSourceField, {
        documentId: "",
        offerOrder: [],
        recent: [],
        busy: false,
        listOpen: false,
        onDocument: noop,
        onToggleList: noop,
        onBrowse: noop,
        onChooseRecent: noop,
        onDropFile: noop,
        onDropRefusal: noop,
      }),
    );
    const at = html.indexOf('data-testid="assembly-vector-source"');
    expect(at).toBeGreaterThan(-1);
    const tag = html.slice(html.lastIndexOf("<select", at), html.indexOf(">", at) + 1);
    expect(tag).toContain('data-remedy-focus="source-picker:vector"');
  });

  it("anchors the fragment range editor on its focusable input", () => {
    const html = renderToStaticMarkup(
      createElement(TypedRangeEditor, {
        testIdPrefix: "assembly-row-range-0",
        applied: null,
        sourceLength: 400,
        topology: "linear",
        onApply: noop,
        remedyFocus: "range-editor:fragment",
      }),
    );
    const at = html.indexOf('data-testid="assembly-row-range-0-from"');
    expect(at).toBeGreaterThan(-1);
    const tag = html.slice(html.lastIndexOf("<input", at), html.indexOf(">", at) + 1);
    expect(tag).toContain('data-remedy-focus="range-editor:fragment"');
  });
});
