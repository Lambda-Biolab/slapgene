/**
 * CU11 restriction overview state honesty.
 *
 * The lower-left overview and the readiness cell must use the same vocabulary:
 * an incomplete plan is pending, a plan the science refused is not. The dialog
 * owns this wiring, so render the real dialog rather than a copied helper.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";

import { InsertLigationDialog } from "../../src/renderer/src/components/InsertLigationDialog";

function dna(topology: "linear" | "circular", name: string): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: `doc-${name}`,
    name,
    molecule: "dna",
    topology,
    residues: "ACGT".repeat(20),
  });
}

function renderDialog(document: MoleculeDocument): string {
  return renderToStaticMarkup(
    createElement(InsertLigationDialog, {
      mode: "insert-fragment",
      document,
      documents: [document],
      enzymeNames: [],
      busy: false,
      onCreate: async () => null,
      onClose: () => undefined,
    }),
  );
}

/** The opening tag carrying `data-testid`, for attribute reads. */
function openingTag(markup: string, testId: string): string {
  const at = markup.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  const open = markup.lastIndexOf("<", at);
  const close = markup.indexOf(">", at);
  expect(close, `unterminated ${testId}`).toBeGreaterThan(open);
  return markup.slice(open, close + 1);
}

describe("restriction overview non-ready state", () => {
  it("keeps an incomplete plan pending in both the overview and readiness", () => {
    const html = renderDialog(dna("circular", "circular source"));

    expect(openingTag(html, "cloning-reaction-overview")).toContain('data-state="pending"');
    expect(openingTag(html, "cloning-readiness")).toContain('data-state="pending"');
    expect(html).toContain("Product: pending");
    // The Vector step draws the shared reaction composition while pending: the
    // declared sources and a truthful pending product placeholder, never a
    // ready product silhouette or published product length.
    expect(html).toContain('data-testid="cloning-pending-reaction"');
    expect(openingTag(html, "cloning-pending-product")).toContain('data-state="pending"');
    expect(html).not.toContain('data-testid="cloning-schematic-product"');
    expect(html).not.toContain('data-testid="cloning-product-length"');
  });

  it("never calls a refused plan pending in the overview", () => {
    // Insert Fragment refuses a linear vector before any digest, so this is a
    // real refused analysis with no product and no schematic.
    const html = renderDialog(dna("linear", "linear source"));

    expect(openingTag(html, "cloning-reaction-overview")).toContain('data-state="refused"');
    expect(openingTag(html, "cloning-readiness")).toContain('data-state="refused"');
    expect(html).toContain("Product: unavailable");
    expect(html).not.toContain("Product: pending");
    expect(html).toContain('data-testid="cloning-pending-reaction"');
    expect(openingTag(html, "cloning-pending-product")).toContain('data-state="refused"');
    expect(html).not.toContain('data-testid="cloning-schematic-product"');
  });
});
