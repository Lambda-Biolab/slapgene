/**
 * The junction schematic's declared topology.
 *
 * A linear product has n-1 internal junctions and two free ends; the closing
 * junction belongs only to a circular product. The staged list deliberately
 * keeps a stale closure to prove the guard: a topology change cannot make a
 * circular fusion point appear on a linear schematic.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import {
  internalJunctions,
  isClosingJunction,
} from "../../src/renderer/src/components/assembly/linear-junctions";
import { JunctionPanel } from "../../src/renderer/src/components/wizard/JunctionPanel";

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

function renderPanel(
  junctions: readonly GibsonProductJunction[],
  topology: "circular" | "linear",
  productLength: number | null,
): string {
  return renderToStaticMarkup(
    createElement(JunctionPanel, {
      junctions,
      productDocument: null,
      emptyReason: null,
      topology,
      productLength,
      // The keyed selection lives in the shared Product-step owner (CU08).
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

describe("linear junction facts", () => {
  it("recognises the circular origin closure and keeps only internal boundaries", () => {
    const internal = junction(0);
    const closure = junction(1, {
      position: 0,
      positionLabel: "+0",
      windows: [
        { start: 360, end: 400 },
        { start: 0, end: 40 },
      ],
    });

    expect(isClosingJunction(internal)).toBe(false);
    expect(isClosingJunction(closure)).toBe(true);
    expect(internalJunctions([internal, closure])).toEqual([internal]);
  });

  it("labels two free ends with product coordinates when the length is known", () => {
    const html = renderPanel([junction(0)], "linear", 400);
    expect(html).toContain("5′ free end · base 1");
    expect(html).toContain("3′ free end · base 400");
    const unknown = renderPanel([junction(0)], "linear", null);
    expect(unknown).toContain("5′ free end");
    expect(unknown).toContain("3′ free end");
  });
});

describe("linear junction schematic", () => {
  it("draws n-1 internal junctions, two free ends and no stale closing homology", () => {
    const html = renderPanel(
      [
        junction(0),
        junction(1),
        junction(2, {
          position: 0,
          positionLabel: "+0",
          windows: [
            { start: 360, end: 400 },
            { start: 0, end: 40 },
          ],
        }),
      ],
      "linear",
      400,
    );

    expect(html).toContain('data-topology="linear"');
    expect(html).toContain('data-junction-count="2"');
    expect(html).toContain("2 internal junctions and two free ends");
    expect(html).toContain('data-testid="assembly-junction-0"');
    expect(html).toContain('data-testid="assembly-junction-1"');
    expect(html).not.toContain('data-testid="assembly-junction-2"');
    expect(html).not.toContain("Junction 3 at 1 (circular offset +0)");

    expect(html).toContain('data-testid="assembly-free-ends"');
    expect(html).toContain('data-testid="assembly-free-end-5prime"');
    expect(html).toContain('data-testid="assembly-free-end-3prime"');
    expect(html).toContain("5′ free end · base 1");
    expect(html).toContain("3′ free end · base 400");
  });

  it("keeps the free ends when a single-part linear product has no internal junction", () => {
    const html = renderPanel([], "linear", 120);

    expect(html).toContain('data-junction-count="0"');
    expect(html).toContain("0 internal junctions and two free ends");
    expect(html).toContain('data-testid="assembly-free-ends"');
    expect(html).toContain('data-testid="assembly-junctions-empty"');
  });

  it("shows the caller's empty state before a product is chosen", () => {
    const html = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [],
        productDocument: null,
        emptyReason: "A designed pair shows every fusion point here once its product is chosen.",
        topology: "linear",
        productLength: null,
        selectedId: null,
        detailOpen: false,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );

    expect(html).toContain('data-testid="assembly-junctions-empty"');
    expect(html).toContain("once its product is chosen");
    expect(html).not.toContain('data-testid="assembly-free-ends"');
    expect(html).not.toContain("single-part linear product");
  });
});

describe("circular junction schematic", () => {
  it("keeps the closing junction and draws no free ends", () => {
    const html = renderPanel(
      [
        junction(0),
        junction(1, {
          position: 0,
          positionLabel: "+0",
          windows: [
            { start: 360, end: 400 },
            { start: 0, end: 40 },
          ],
        }),
      ],
      "circular",
      400,
    );

    expect(html).toContain('data-topology="circular"');
    expect(html).toContain('data-junction-count="2"');
    expect(html).toContain("Junction 2 at 1 (circular offset +0)");
    expect(html).toContain('data-closing="true"');
    expect(html).not.toContain('data-testid="assembly-free-ends"');
  });

  it("shows the caller's empty state before a circular product is chosen", () => {
    const html = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [],
        productDocument: null,
        emptyReason: "A designed pair shows every fusion point here once its product is chosen.",
        topology: "circular",
        productLength: null,
        selectedId: null,
        detailOpen: false,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );

    expect(html).toContain('data-testid="assembly-junctions-empty"');
    expect(html).toContain("once its product is chosen");
    expect(html).not.toContain('data-topology="circular"');
  });
});
