/**
 * The shared read-only sequence rows: the row counterpart of the static map
 * preview used by the product inspector and the junction window.
 *
 * The projection guard is observed through the rendered component's named
 * refusals, and the rendered wrapper's published facts (the drawn length, the
 * highlight passes and their exact spans, the point marks' positions) are
 * asserted from the static markup, the way the unit suite covers the other
 * previews: layout effects never run under the server renderer, so the mounted
 * fork's rows are the E2E spec's job. The adapter's own sequence/projection
 * contract (circular flag, size, residues, DNA-only refusal) is asserted in
 * `packages/ove-adapter/test/projection.test.ts`.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { StaticSequencePreview } from "../../src/renderer/src/components/StaticSequencePreview";
import type {
  StaticMapHighlightGroup,
  StaticMapMarker,
} from "../../src/renderer/src/components/StaticMapPreview";

function dna(topology: "linear" | "circular", residues = "ACGTACGT"): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-static-rows",
    name: "Static rows fixture",
    molecule: "dna",
    topology,
    residues,
  });
}

describe("static sequence preview markup", () => {
  it("publishes the drawn length and no selection pass before a choice", () => {
    const html = renderToStaticMarkup(
      createElement(StaticSequencePreview, { document: dna("linear"), testId: "seq-rows" }),
    );

    expect(html).toContain('data-testid="seq-rows"');
    expect(html).toContain('data-preview-length="8"');
    expect(html).toContain('data-group-count="0"');
    expect(html).toContain('data-highlight-spans=""');
    expect(html).toContain('data-marker-count="0"');
    expect(html).toContain('data-marker-positions=""');
  });

  it("publishes the highlight passes' exact spans and the point mark positions", () => {
    const groups: readonly StaticMapHighlightGroup[] = [
      {
        spans: [{ start: 2, end: 6 }],
        token: "--og-color-accent",
        className: "fixture-highlight",
      },
    ];
    const markers: readonly StaticMapMarker[] = [
      { position: 4, token: "--og-color-warning-text", className: "fixture-boundary" },
    ];
    const html = renderToStaticMarkup(
      createElement(StaticSequencePreview, {
        document: dna("linear"),
        testId: "seq-rows",
        highlightGroups: groups,
        markers,
      }),
    );

    expect(html).toContain('data-group-count="1"');
    expect(html).toContain('data-highlight-ranges="1"');
    expect(html).toContain('data-highlight-spans="2-6"');
    expect(html).toContain('data-marker-count="1"');
    expect(html).toContain('data-marker-positions="4"');
  });

  it("drops a point mark outside the molecule from the published facts", () => {
    const markers: readonly StaticMapMarker[] = [
      { position: 8, token: "--og-color-warning-text", className: "fixture-boundary" },
    ];
    const html = renderToStaticMarkup(
      createElement(StaticSequencePreview, {
        document: dna("linear"),
        testId: "seq-rows",
        markers,
      }),
    );

    expect(html).toContain('data-marker-count="0"');
    expect(html).toContain('data-marker-positions=""');
  });

  it("names the refusal instead of drawing rows for a non-DNA document", () => {
    const protein = moleculeDocumentFromDraft({
      documentId: "doc-protein",
      name: "Protein fixture",
      molecule: "protein",
      topology: "linear",
      residues: "MKT",
    });
    const html = renderToStaticMarkup(
      createElement(StaticSequencePreview, { document: protein, testId: "seq-rows" }),
    );

    expect(html).toContain('data-testid="seq-rows-empty"');
    expect(html).toContain('data-refusal-code="static-sequence.non-dna"');
    expect(html).toContain("DNA only");
    expect(html).toContain("protein document");
  });

  it("names the projection failure instead of drawing rows for an invalid DNA document", () => {
    const invalid = dna("linear", "ACGTZ");
    const html = renderToStaticMarkup(
      createElement(StaticSequencePreview, { document: invalid, testId: "seq-rows" }),
    );

    expect(html).toContain('data-testid="seq-rows-empty"');
    expect(html).toContain('data-refusal-code="static-sequence.projection-failed"');
    expect(html).toContain("The sequence cannot be drawn:");
  });
});
