/**
 * GP8: the compact junction summary with one selected detailed window.
 *
 * A circular product lists every junction, closure included; a linear product
 * lists its n-1 internal joins plus the two free ends and never draws a stale
 * closure. Only the selected junction contributes the annotated window, so the
 * panel is a compact summary instead of one tall card per junction. Since CU08
 * the panel opens in the overview and the detail opens in place from a summary
 * row or a schematic marker: the shell renders the overview, and the surface
 * seam renders the detail state with the selection the shell would hold after
 * that open. The window's highlight pass and fusion-boundary marker are
 * asserted directly because the unit suite has no DOM; the click and focus path
 * is the E2E spec's.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moleculeDocumentFromDraft, type Feature, type Primer } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import { selectedHighlight } from "../../src/renderer/src/components/assembly/junction-summary-model";
import { panelJunctions } from "../../src/renderer/src/components/assembly/linear-junctions";
import { JunctionPanel } from "../../src/renderer/src/components/wizard/JunctionPanel";
import { JunctionPanelSurface } from "../../src/renderer/src/components/wizard/JunctionPanelSurface";
import type { JunctionWindowItem } from "../../src/renderer/src/components/wizard/junction-window";

const RESIDUES = "ACGT".repeat(100); // 400 bp

function junction(
  index: number,
  overrides: Partial<GibsonProductJunction> = {},
): GibsonProductJunction {
  return {
    id: `junction-${String(index)}`,
    index,
    position: 200 + index * 100,
    positionLabel: `at ${String(201 + index * 100)}`,
    overlapLength: 40,
    tmCelsius: 52,
    overlap: "A".repeat(40),
    leftLabel: "Vector (forward)",
    rightLabel: "Insert (forward)",
    windows: [{ start: 180 + index * 100, end: 220 + index * 100 }],
    sequence: "ACGTACGT|ACGTACGT",
    ...overrides,
  };
}

function closingJunction(index: number): GibsonProductJunction {
  return junction(index, {
    position: 0,
    positionLabel: "+0",
    windows: [
      { start: 360, end: 400 },
      { start: 0, end: 40 },
    ],
  });
}

function feature(name: string, start: number, end: number): Feature {
  return {
    id: `feature-${name}`,
    name,
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(name: string, start: number, end: number): Primer {
  return {
    id: `primer-${name}`,
    name,
    sequence: "ACGTACGTACGTACGTACGT",
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: { binding: { start, end, strand: "forward" } },
  };
}

function productDocument(): ReturnType<typeof moleculeDocumentFromDraft> {
  return moleculeDocumentFromDraft({
    documentId: "product",
    name: "Product",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
    features: [feature("AT_JUNCTION", 190, 210)],
    primers: [primer("P_AT_JUNCTION", 195, 205)],
  });
}

function renderPanel(
  junctions: readonly GibsonProductJunction[],
  topology: "circular" | "linear",
  productLength: number | null = 400,
): string {
  return renderToStaticMarkup(
    createElement(JunctionPanel, {
      junctions,
      productDocument: productDocument(),
      emptyReason: null,
      topology,
      productLength,
      // The selection state lives in the shared Product-step owner (CU08); the
      // panel renders the overview until the owner opens the detail.
      selectedId: null,
      detailOpen: false,
      selectedItem: null,
      onOpenJunction: () => {},
      onBack: () => {},
      onStep: () => {},
      onSelectItem: () => {},
    }),
  );
}

/**
 * The detail state the shell renders after a row or marker opens it: the same
 * surface, with the selection the shell's state would hold. The SSR suite has
 * no DOM, so this is the seam that renders the detail without a click.
 */
function renderSurface(
  junctions: readonly GibsonProductJunction[],
  selectedId: string | null,
  options: { readonly detailOpen?: boolean; readonly topology?: "circular" | "linear" } = {},
): string {
  return renderToStaticMarkup(
    createElement(JunctionPanelSurface, {
      junctions,
      topology: options.topology ?? "circular",
      productDocument: productDocument(),
      productLength: 400,
      testIdPrefix: "assembly",
      heading: null,
      cdsContext: null,
      schematic: null,
      selectedId,
      detailOpen: options.detailOpen ?? true,
      selectedItem: null,
      onOpenJunction: () => {},
      onBack: () => {},
      onStep: () => {},
      onSelectItem: () => {},
    }),
  );
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("panel junction selection", () => {
  it("keeps every circular junction including the closure", () => {
    const visible = panelJunctions([junction(0), closingJunction(1)], "circular");

    expect(visible).toHaveLength(2);
    expect(visible[1]?.positionLabel).toBe("+0");
  });

  it("keeps only the n-1 internal boundaries on a linear product", () => {
    const visible = panelJunctions([junction(0), junction(1), closingJunction(2)], "linear");

    expect(visible.map((entry) => entry.index)).toEqual([0, 1]);
  });
});

describe("compact junction summary", () => {
  it("lists every circular row in the overview and draws no window before a choice", () => {
    const html = renderPanel([junction(0), closingJunction(1)], "circular");

    expect(html).toContain('data-junction-count="2"');
    expect(html).toContain('data-testid="assembly-junction-0"');
    expect(html).toContain('data-testid="assembly-junction-1"');
    expect(html).toContain("Junction 1 at 201");
    expect(html).toContain("Junction 2 at 1 (circular offset +0)");
    expect(html).toContain('data-closing="true"');
    // Both compact rows keep their facts.
    expect(html).toContain('data-testid="assembly-junction-overlap-0"');
    expect(html).toContain('data-testid="assembly-junction-overlap-1"');
    // CU08: the panel opens in the overview; the detail opens in place from a
    // summary row or a schematic marker, so nothing is drawn before that open.
    expect(occurrences(html, 'data-testid="assembly-junction-detail"')).toBe(0);
    expect(html).not.toContain('data-testid="assembly-junction-preview-0"');
    expect(html).not.toContain('data-testid="assembly-junction-sequence-0"');
  });

  it("draws only the selected junction's window once the detail is open", () => {
    const html = renderSurface([junction(0), closingJunction(1)], "junction-0");

    expect(occurrences(html, 'data-testid="assembly-junction-detail"')).toBe(1);
    // The second row contributes no window: only the selected junction does.
    expect(html).toContain('data-testid="assembly-junction-preview-0"');
    expect(html).not.toContain('data-testid="assembly-junction-preview-1"');
    expect(html).not.toContain('data-testid="assembly-junction-sequence-1"');
    // The selected window's sequence rows are the adapter surface over the
    // compact display window: junction 1 sits at product 201 on the 400 bp
    // product, and the placed shared interval needs the 40-base window around
    // the boundary (20 bases each side), marking the fusion at offset 20.
    expect(html).toContain('data-testid="assembly-junction-sequence-0"');
    expect(html).toContain('data-preview-length="40"');
    expect(html).toContain('data-marker-count="1"');
    expect(html).toContain('data-marker-positions="20"');
  });

  it("draws the closing junction's window across the origin when it is selected", () => {
    const html = renderSurface([closingJunction(0)], "junction-0");

    expect(html).toContain("Window product 361–400 + 1–40 · fusion at origin (base 1)");
    expect(html).not.toContain("361–440");
    expect(html).toContain('data-testid="assembly-junction-preview-0"');
    // The compact closure window is 40 tail + 40 head bases and its origin
    // boundary sits at window offset 40, marked exactly like an internal fusion.
    expect(html).toContain('data-preview-length="80"');
    expect(html).toContain('data-marker-count="1"');
    expect(html).toContain('data-marker-positions="40"');
  });

  it("lists the linear internals and both free ends without a stale closure", () => {
    const html = renderPanel([junction(0), junction(1), closingJunction(2)], "linear");

    expect(html).toContain('data-topology="linear"');
    expect(html).toContain('data-junction-count="2"');
    expect(html).toContain("2 internal junctions and two free ends");
    expect(html).toContain('data-testid="assembly-junction-0"');
    expect(html).toContain('data-testid="assembly-junction-1"');
    expect(html).not.toContain('data-testid="assembly-junction-2"');
    expect(html).toContain("5′ free end · base 1");
    expect(html).toContain("3′ free end · base 400");
  });

  it("marks the window's features and primers as selectable rows", () => {
    const html = renderSurface([junction(0)], "junction-0");

    expect(html).toContain('data-testid="assembly-junction-features-0"');
    expect(html).toContain('data-testid="assembly-junction-features-0-item-0"');
    expect(html).toContain('data-testid="assembly-junction-primers-0"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("AT_JUNCTION");
    expect(html).toContain("P_AT_JUNCTION");
  });
});

describe("selected window highlights", () => {
  const chosenFeature: JunctionWindowItem = {
    kind: "feature",
    name: "AT_JUNCTION",
    sourceId: "feature-AT_JUNCTION",
    start: 80,
    end: 100,
    strand: "+",
    productStart: 190,
    productEnd: 210,
  };

  it("draws a feature selection in the accent token", () => {
    expect(selectedHighlight(null)).toEqual([]);
    expect(selectedHighlight(chosenFeature)).toEqual([
      {
        spans: [{ start: 80, end: 100 }],
        token: "--og-color-accent",
        className: "gibson-preview--junction-selected",
      },
    ]);
  });

  it("draws a primer selection in the primer token", () => {
    const primerItem: JunctionWindowItem = {
      ...chosenFeature,
      kind: "primer",
      name: "P_AT_JUNCTION",
      start: 85,
      end: 95,
    };

    expect(selectedHighlight(primerItem)[0]?.token).toBe("--og-color-success");
    expect(selectedHighlight(primerItem)[0]?.spans).toEqual([{ start: 85, end: 95 }]);
  });
});
