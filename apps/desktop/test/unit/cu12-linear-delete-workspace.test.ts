/**
 * CU12b: the linear ligation and Delete Restriction Fragment workspaces.
 *
 * Both dialogs share the cloning shell, the four-cell grid, the footer pattern
 * and the passive product map controls. Linear ligation has no vector step, so
 * its shell stays tabless; deletion is one workspace too, so it must not
 * fabricate a Vector/Fragment/Product strip. These structural assertions render
 * the real components; the scientific product, free ends and create payload
 * stay with the existing model/Electron oracles.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";

import { DeleteFragmentDialog } from "../../src/renderer/src/components/DeleteFragmentDialog";
import { InsertLigationDialog } from "../../src/renderer/src/components/InsertLigationDialog";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SHARED_CSS = readFileSync(
  path.resolve(TEST_DIR, "../../src/renderer/src/components/insert-ligation-dialog.css"),
  "utf8",
);

const noop = (): void => undefined;

function dna(topology: "circular" | "linear", name: string): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: `doc-${name}`,
    name,
    molecule: "dna",
    topology,
    // Two MboI sites so the delete dialog renders its native cut rows even
    // before any cut is checked.
    residues: "A".repeat(20) + "GATC" + "A".repeat(32) + "GATC" + "A".repeat(20),
  });
}

function openingTag(markup: string, testId: string): string {
  const at = markup.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  const open = markup.lastIndexOf("<", at);
  const close = markup.indexOf(">", at);
  expect(close, `unterminated ${testId}`).toBeGreaterThan(open);
  return markup.slice(open, close + 1);
}

function afterFooter(markup: string, testId: string): boolean {
  const footer = markup.indexOf('class="modal__footer"');
  expect(footer, "no modal footer").toBeGreaterThan(-1);
  return markup.indexOf(`data-testid="${testId}"`) > footer;
}

function renderDelete(
  document: MoleculeDocument | null,
  enzymeNames: readonly string[] = ["MboI"],
): string {
  return renderToStaticMarkup(
    createElement(DeleteFragmentDialog, {
      document,
      enzymeNames,
      busy: false,
      onCreate: async () => null,
      onClose: noop,
    }),
  );
}

function renderLinear(document: MoleculeDocument): string {
  return renderToStaticMarkup(
    createElement(InsertLigationDialog, {
      mode: "linear-ligation",
      document,
      documents: [document],
      enzymeNames: [],
      busy: false,
      onCreate: async () => null,
      onClose: noop,
    }),
  );
}

describe("CU12b Delete Restriction Fragment shared workspace", () => {
  it("uses the shared shell and quadrants without fabricating tabs", () => {
    const html = renderDelete(dna("circular", "pUC19"));

    expect(html).toContain("Delete Restriction Fragment");
    expect(html).toContain('data-testid="cloning-dialog"');
    expect(html).toContain('data-testid="cloning-hint"');
    expect(html).toContain("<summary>How this step works</summary>");
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain('role="tab"');
    expect(html).not.toContain('data-testid="cloning-tab-vector"');

    expect(html).toContain('data-testid="cloning-quad-delete"');
    expect((html.match(/data-quadrant=/gu) ?? []).length).toBe(4);
    for (const cell of ["dna", "config", "schematic", "readiness"]) {
      expect(html).toContain(`data-testid="cloning-quad-delete-${cell}"`);
    }

    const documentLine = html.slice(html.indexOf('data-testid="cloning-document"'), -1);
    expect(documentLine).toContain("pUC19");
    expect(html).toContain('data-testid="cloning-vector-cut"');
    expect(html).toContain('data-testid="cloning-destroyed-sites"');
    expect(html).toContain('data-testid="cloning-product-preview-empty"');
    expect(html).toContain('data-testid="cloning-product-summary"');
    expect(openingTag(html, "cloning-readiness")).toContain('data-state="pending"');
  });

  it("keeps the one guidance reason, Cancel and Create product in the shared footer", () => {
    const html = renderDelete(dna("circular", "pUC19"));

    expect(afterFooter(html, "cloning-guidance")).toBe(true);
    expect(afterFooter(html, "cloning-product-create")).toBe(true);
    const footer = html.slice(html.indexOf('class="modal__footer"'));
    expect(footer).toContain(">Cancel</button>");
    expect(openingTag(html, "cloning-product-create")).toContain("disabled");
    expect(html).not.toContain('data-testid="cloning-refusal"');
  });

  it("keeps the empty-document state in the shell without a fabricated workspace", () => {
    const html = renderDelete(null);

    expect(html).toContain('data-testid="cloning-empty-state"');
    expect(html).not.toContain('data-testid="cloning-quad-delete"');
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain('data-testid="cloning-refusal"');
    expect(html).toContain('data-testid="cloning-product-create"');
  });

  it("keeps the cut row at the 24 px pointer-target floor", () => {
    expect(SHARED_CSS).toMatch(
      /\.cloning-cut__label[^{}]*\{[^}]*min-height:\s*var\(--og-space-9\)/su,
    );
    expect(SHARED_CSS).toMatch(
      /\.cloning-cut__label input\[type="checkbox"\][^{}]*\{[^}]*width:\s*var\(--og-space-9\)/su,
    );
  });
});

describe("CU12b linear ligation shared workspace", () => {
  it("keeps linear ligation tabless but uses the shared quadrants and product controls", () => {
    const html = renderLinear(dna("linear", "linear source"));

    expect(html).toContain("Linear Ligation");
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain('role="tab"');
    expect(html).not.toContain('data-testid="cloning-tab-vector"');
    expect(html).not.toContain('class="cloning-linear"');

    expect(html).toContain('data-testid="cloning-quad-linear"');
    expect((html.match(/data-quadrant=/gu) ?? []).length).toBe(4);
    for (const cell of ["dna", "config", "schematic", "readiness"]) {
      expect(html).toContain(`data-testid="cloning-quad-linear-${cell}"`);
    }

    expect(html).toContain('data-testid="cloning-product-preview-empty"');
    expect(html).toContain('data-testid="cloning-insert-add"');
    expect(html).toContain('data-testid="cloning-reaction-overview"');
    expect(openingTag(html, "cloning-readiness")).toContain('data-state="pending"');
    expect(html).toContain('data-testid="cloning-hint"');
    expect(afterFooter(html, "cloning-product-create")).toBe(true);
  });
});
