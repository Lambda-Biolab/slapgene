/**
 * CU04: the shared source-document selector and orientation control.
 *
 * The Vector step and the Fragment row editor now render their source picker
 * and orientation select through one shared presentation. There is no DOM
 * harness, so the controls are invoked as plain functions and rendered to
 * static markup, pinning the exact callback intent (one picked id with the
 * offer's name, normalized orientation), the unchanged option shape and the
 * remedy anchor placement the wizard and its e2e specs rely on. The three
 * shared production controls are imported directly; consumer call-site
 * behavior stays with the live Electron specs.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { moleculeDocumentFromDraft } from "@slapgene/core";

import {
  DocumentSourceSelect,
  OrientationButtons,
  regionChoiceLabel,
} from "../../src/renderer/src/components/wizard/source-controls";

const noop = (): void => undefined;

function document(documentId: string, name: string, topology: "linear" | "circular") {
  return moleculeDocumentFromDraft({
    documentId,
    name,
    molecule: "dna",
    topology,
    residues: "ACGT".repeat(5),
  });
}

type ChangeHandler = (event: { target: { value: string } }) => void;

const documents = [
  document("vec", "vector.dna", "circular"),
  document("ins", "insert.dna", "linear"),
];

/**
 * The inner select's props. Both shared controls render `label > span +
 * select`, so the handler a test drives sits on the second child, not on the
 * returned root.
 */
function selectPropsOf(element: { props: Record<string, unknown> }): {
  readonly onChange: ChangeHandler;
} {
  const children = element.props.children as readonly {
    readonly props: Record<string, unknown>;
  }[];
  const select = children.find((child) => "onChange" in child.props);
  if (select === undefined) throw new Error("the control rendered no select");
  return select.props as { readonly onChange: ChangeHandler };
}

describe("regionChoiceLabel", () => {
  it("names the uncaptured selection", () => {
    expect(regionChoiceLabel(null)).toBe("Selection (none captured)");
    expect(regionChoiceLabel({ kind: "caret", start: 4, end: 4 })).toBe(
      "Selection (none captured)",
    );
  });

  it("reads an applied range as 1-based inclusive", () => {
    expect(regionChoiceLabel({ kind: "range", start: 4, end: 20 })).toBe("Selection 5–20");
  });
});

// UI contract, Vector/Fragment: the same normalized choice now uses two arrows.
describe("OrientationSelect", () => {
  it("normalizes the pick so only the reverse complement is '-'", () => {
    const onChange = vi.fn();
    const element = OrientationButtons({
      label: "Orientation",
      testId: "assembly-row-orientation-1",
      value: "+",
      onChange,
    });
    const [, group] = element.props.children as [
      unknown,
      { props: { children: { props: { children: [{ props: { onChange: ChangeHandler } }] } }[] } },
    ];
    const change = group.props.children[0]!.props.children[0].props.onChange;
    change({ target: { value: "-" } });
    change({ target: { value: "+" } });
    change({ target: { value: "banana" } });
    change({ target: { value: "" } });
    expect(onChange.mock.calls).toEqual([["-"], ["+"], ["+"], ["+"]]);
  });

  it("keeps the two forward/reverse options and the consumer's label and ID", () => {
    const html = renderToStaticMarkup(
      createElement(OrientationButtons, {
        label: "Vector orientation",
        testId: "assembly-vector-orientation",
        value: "-",
        onChange: noop,
      }),
    );
    expect(html).toContain(">Vector orientation</span>");
    expect(html).toContain('data-testid="assembly-vector-orientation"');
    expect(html).toContain('aria-label="Forward (+)"');
    expect(html).toContain('aria-label="Reverse complement (−)"');
    expect(html).toMatch(/<input [^>]*checked=""[^>]*value="-"/u);
  });
});

describe("DocumentSourceSelect", () => {
  it("hands the pick to the caller with the offer's name, or null", () => {
    const onPick = vi.fn();
    const element = DocumentSourceSelect({
      label: "Source document",
      testId: "assembly-row-source-0",
      value: "",
      documents,
      offerOrder: documents,
      onPick,
    });
    const change = selectPropsOf(element).onChange;
    change({ target: { value: "ins" } });
    change({ target: { value: "gone" } });
    change({ target: { value: "" } });
    expect(onPick.mock.calls).toEqual([
      ["ins", "insert.dna"],
      ["gone", null],
      ["", null],
    ]);
  });

  it("renders one option per offered document and the vector marker only where named", () => {
    const html = renderToStaticMarkup(
      createElement(DocumentSourceSelect, {
        label: "Source document",
        testId: "assembly-row-source-0",
        value: "vec",
        documents,
        offerOrder: documents,
        vectorDocumentId: "vec",
        onPick: noop,
      }),
    );
    expect(html).toContain('<option value="">No document</option>');
    expect(html).toContain("vector.dna (circular) · vector");
    expect(html).toContain("insert.dna (linear)");
    expect(html).not.toContain("insert.dna (linear) · vector");
  });

  it("carries the remedy anchor on the select itself", () => {
    const html = renderToStaticMarkup(
      createElement(DocumentSourceSelect, {
        label: "Source document",
        testId: "assembly-vector-source",
        value: "",
        documents,
        offerOrder: documents,
        remedyFocus: "source-picker:vector",
        onPick: noop,
      }),
    );
    const at = html.indexOf('data-testid="assembly-vector-source"');
    expect(at).toBeGreaterThan(-1);
    const tag = html.slice(html.lastIndexOf("<select", at), html.indexOf(">", at) + 1);
    expect(tag).toContain('data-remedy-focus="source-picker:vector"');
  });
});
