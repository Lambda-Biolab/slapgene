/**
 * Silent Site Editing dialog.
 *
 * The desktop unit suite runs in a Node environment, so the dialog is rendered
 * to static markup and the assertions read the DOM a screen reader and the user
 * actually get: the dialog's own semantics, the accessible name of every
 * control, the document summary it will edit, the pending announcement, and the
 * controls it opens with. Rendering the component (rather than reading its
 * source) means removing a label, an aria attribute or a disabled state fails
 * here; the search and apply behaviour behind those controls is the model's,
 * and is covered by `silent-site-model.test.ts`.
 */
import { moleculeDocumentFromDraft, type MoleculeDocument, type Span } from "@slapgene/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SilentSiteDialog } from "../../src/renderer/src/components/SilentSiteDialog";
import { DocumentStore } from "../../src/renderer/src/document-store";
import {
  SILENT_SITE_DEFAULT_ENZYME,
  SILENT_SITE_ENZYME_NAMES,
  SILENT_SITE_MODES,
} from "../../src/renderer/src/silent-site-model";

const RESIDUES = "ATGGGATCTTAA".repeat(10);

function dnaDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-silent-dialog",
    name: "pBR322 probe",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
    features: [],
    primers: [],
  });
}

interface ElementNode {
  readonly tag: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly children: ElementNode[];
  readonly parent: ElementNode | null;
  text: string;
}

const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

const TAG_TOKEN = /<(\/?)([a-z0-9]+)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*(\/?)>/g;
const ATTRIBUTE_TOKEN = /([a-zA-Z-]+)(?:="([^"]*)")?/g;

function parseAttributes(attributeText: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const [, name, value] of attributeText.matchAll(ATTRIBUTE_TOKEN)) {
    if (name !== undefined) attrs.set(name, value ?? "");
  }
  return attrs;
}

function elementNode(tag: string, attributeText: string, parent: ElementNode | null): ElementNode {
  return { tag, attrs: parseAttributes(attributeText), children: [], parent, text: "" };
}

/**
 * A tag-stack reader for the markup React renders. The output is well formed
 * and carries no `<` or `>` in text or attribute values, so a full HTML parser
 * would add nothing here.
 */
function parseMarkup(markup: string): ElementNode {
  const root = elementNode("#root", "", null);
  const stack: ElementNode[] = [root];
  const token = new RegExp(TAG_TOKEN.source, "g");
  let cursor = 0;
  let match: RegExpExecArray | null = token.exec(markup);
  while (match !== null) {
    const current = stack.at(-1) ?? root;
    if (match.index > cursor) current.text += markup.slice(cursor, match.index);
    cursor = token.lastIndex;
    const [, closing, tag, attributeText, selfClosing] = match;
    if (closing === "/") stack.pop();
    else if (tag !== undefined) {
      const node = elementNode(tag, attributeText ?? "", current);
      current.children.push(node);
      if (selfClosing !== "/" && !VOID_TAGS.has(tag)) stack.push(node);
    }
    match = token.exec(markup);
  }
  return root;
}

function textOf(node: ElementNode | undefined): string {
  if (node === undefined) return "";
  const own = `${node.text} ${node.children.map((child) => textOf(child)).join(" ")}`;
  return own.replace(/\s+/gu, " ").trim();
}

function findAll(node: ElementNode, matches: (candidate: ElementNode) => boolean): ElementNode[] {
  return [
    ...(matches(node) ? [node] : []),
    ...node.children.flatMap((child) => findAll(child, matches)),
  ];
}

function byTestId(root: ElementNode, testId: string): ElementNode {
  const found = findAll(root, (node) => node.attrs.get("data-testid") === testId)[0];
  if (found === undefined) throw new Error(`no element with data-testid=${testId}`);
  return found;
}

function attr(node: ElementNode, name: string): string | undefined {
  return node.attrs.get(name);
}

/** Control subtrees contribute their value, not their text, to a label's name. */
const VALUE_BEARING_TAGS = new Set(["input", "select", "option", "textarea", "datalist"]);

/** The text a label contributes to its control's name. */
function labelText(label: ElementNode): string {
  const parts = [
    label.text,
    ...label.children
      .filter((child) => !VALUE_BEARING_TAGS.has(child.tag))
      .map((child) => textOf(child)),
  ];
  return parts.join(" ").replace(/\s+/gu, " ").trim();
}

/** The name a screen reader announces for a button, radio, input or select. */
function accessibleName(control: ElementNode): string {
  const label = attr(control, "aria-label");
  if (label !== undefined && label.length > 0) return label;
  if (control.tag === "button") return textOf(control);
  let ancestor = control.parent;
  while (ancestor !== null) {
    if (ancestor.tag === "label") return labelText(ancestor);
    ancestor = ancestor.parent;
  }
  return "";
}

/** The option a select opens on: React marks it rather than the select. */
function selectedValue(select: ElementNode): string | undefined {
  const chosen = findAll(select, (node) => node.tag === "option").find(
    (option) => attr(option, "selected") !== undefined,
  );
  return chosen === undefined ? undefined : attr(chosen, "value");
}

function renderDialog(document: MoleculeDocument | null): ElementNode {
  const markup = renderToStaticMarkup(
    createElement(SilentSiteDialog, {
      document,
      selection: [] as readonly Span[],
      store: new DocumentStore(),
      onClose: () => undefined,
    }),
  );
  return parseMarkup(markup);
}

function options(select: ElementNode): string[] {
  return findAll(select, (node) => node.tag === "option").map(
    (option) => attr(option, "value") ?? "",
  );
}

describe("Silent Site Editing dialog", () => {
  it("names itself as a modal dialog with the heading the user reads", () => {
    const root = renderDialog(null);
    const dialogs = findAll(root, (node) => attr(node, "role") === "dialog");
    expect(dialogs).toHaveLength(1);
    const dialog = dialogs[0] as ElementNode;
    expect(attr(dialog, "aria-modal")).toBe("true");
    // The container is a focus fallback for the shared trap, never a tab stop.
    expect(attr(dialog, "tabindex")).toBe("-1");
    const labelledBy = attr(dialog, "aria-labelledby");
    expect(labelledBy).toBeDefined();
    const heading = findAll(root, (node) => attr(node, "id") === labelledBy)[0];
    expect(textOf(heading)).toBe("Silent Site Editing");
  });

  it("asks for a DNA document and offers no search controls when none is open", () => {
    const root = renderDialog(null);
    expect(textOf(byTestId(root, "silent-site-empty-state"))).toContain(
      "Open a DNA document first",
    );
    const controls = findAll(
      root,
      (node) => (node.tag === "input" || node.tag === "select") && attr(node, "type") !== "radio",
    );
    expect(controls).toHaveLength(0);
    expect(findAll(root, (node) => node.tag === "table")).toHaveLength(0);
    expect(attr(byTestId(root, "silent-site-apply"), "disabled")).toBeDefined();
  });

  it("gives every control it renders an accessible name", () => {
    const root = renderDialog(dnaDocument());
    const controls = findAll(
      root,
      (node) => node.tag === "button" || node.tag === "input" || node.tag === "select",
    );
    expect(controls.length).toBeGreaterThanOrEqual(6);
    const names = controls.map(accessibleName);
    expect(
      names.some((name) => name.length === 0),
      `unnamed control in ${names.join(", ")}`,
    ).toBe(false);
    expect([...names].sort()).toEqual(
      [
        "Add a site",
        "Apply",
        "Cancel",
        "Close",
        "Enzyme or recognition sequence",
        "Maximum substituted bases",
        "Reading frame",
        "Remove a site",
      ].sort(),
    );
  });

  it("shows which document and scope it is searching", () => {
    const root = renderDialog(dnaDocument());
    const summary = textOf(byTestId(root, "silent-site-document"));
    expect(summary).toContain("pBR322 probe");
    expect(summary).toContain(`${String(RESIDUES.length)} bp`);
    expect(summary).toContain("DNA");
    expect(summary).toContain("circular");
    expect(summary).toContain("Searching the active scope with the standard genetic code");
  });

  it("announces the pending search in a polite live region", () => {
    const root = renderDialog(dnaDocument());
    const pending = byTestId(root, "silent-site-pending");
    expect(attr(pending, "aria-live")).toBe("polite");
    expect(textOf(pending)).toContain("Searching synonymous codons");
    // Nothing can be applied until the search returns a candidate.
    expect(attr(byTestId(root, "silent-site-apply"), "disabled")).toBeDefined();
  });

  it("shows no candidate, result or error before the search completes", () => {
    const root = renderDialog(dnaDocument());
    for (const testId of [
      "silent-site-candidate-table",
      "silent-site-summary",
      "silent-site-invariant",
      "silent-site-error",
    ]) {
      expect(
        findAll(root, (node) => node.attrs.get("data-testid") === testId),
        `${testId} is not rendered while the search runs`,
      ).toHaveLength(0);
    }
    expect(findAll(root, (node) => attr(node, "role") === "alert")).toHaveLength(0);
  });

  it("groups the edit modes in a named fieldset and selects the create mode", () => {
    const root = renderDialog(dnaDocument());
    const fieldset = byTestId(root, "silent-site-mode-fieldset");
    expect(fieldset.tag).toBe("fieldset");
    const legend = findAll(fieldset, (node) => node.tag === "legend")[0];
    expect(textOf(legend)).toBe("Edit");

    const radios = findAll(fieldset, (node) => node.tag === "input");
    expect(radios.map((radio) => attr(radio, "value"))).toEqual(
      SILENT_SITE_MODES.map((mode) => mode.id),
    );
    expect(radios.map(accessibleName)).toEqual(SILENT_SITE_MODES.map((mode) => mode.label));
    expect(radios.filter((radio) => attr(radio, "checked") !== undefined)).toHaveLength(1);
    expect(radios[0] === undefined ? undefined : attr(radios[0], "value")).toBe("create");
  });

  it("opens on the default enzyme, reading frame and substitution bound", () => {
    const root = renderDialog(dnaDocument());
    expect(attr(byTestId(root, "silent-site-enzyme"), "value")).toBe(SILENT_SITE_DEFAULT_ENZYME);
    const datalist = findAll(root, (node) => node.tag === "datalist")[0];
    if (datalist === undefined) throw new Error("the enzyme field has no completion list");
    const offered = findAll(datalist, (node) => node.tag === "option").map(
      (option) => attr(option, "value") ?? "",
    );
    expect(offered).toHaveLength(SILENT_SITE_ENZYME_NAMES.length);
    expect(offered).toContain(SILENT_SITE_DEFAULT_ENZYME);

    expect(selectedValue(byTestId(root, "silent-site-frame"))).toBe("1");
    expect(options(byTestId(root, "silent-site-frame"))).toEqual(["1", "2", "3"]);
    expect(selectedValue(byTestId(root, "silent-site-max-changes"))).toBe("2");
    expect(options(byTestId(root, "silent-site-max-changes"))).toEqual(["1", "2", "3", "4"]);
  });
});
