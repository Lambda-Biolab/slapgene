/**
 * VR04a: reaction composition, selection and tiny-contribution readability.
 *
 * The schematic is a relationship graphic over published facts: true
 * proportional geometry is preserved, tiny contributions stay discoverable
 * through a visible callout/legend, and the selected marker carries the same
 * stable junction identity as the row/chip/map without becoming a pressed
 * control.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import {
  ProductCompositionFigure,
  ReactionSchematic,
  type ReactionSchematicView,
} from "../../src/renderer/src/components/wizard/ReactionSchematic";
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

const LINEAR_VIEW: ReactionSchematicView = {
  state: "ready",
  note: null,
  topology: "linear",
  productLength: 2686,
  contributions: [
    {
      key: "vector",
      name: "Vector",
      length: 2665,
      orientation: "+",
      placement: { start: 0, end: 2665 },
    },
    {
      key: "insert",
      name: "Tiny insert",
      length: 21,
      orientation: "-",
      placement: { start: 2665, end: 2686 },
    },
  ],
  joins: [
    {
      key: "junction-0",
      number: 1,
      status: "resolved",
      closure: false,
      afterKey: "vector",
      fusionBoundary: 2665,
      detail: "21 bp overlap · Tm 60 °C",
    },
  ],
};

const CIRCULAR_ORIGIN_VIEW: ReactionSchematicView = {
  state: "ready",
  note: null,
  topology: "circular",
  productLength: 400,
  contributions: [
    { key: "part-0", name: "Vector", length: 200, orientation: "+" },
    { key: "part-1", name: "Insert", length: 200, orientation: "+" },
  ],
  joins: [
    {
      key: "junction-0",
      number: 1,
      status: "resolved",
      closure: true,
      afterKey: "part-0",
      fusionBoundary: 0,
      detail: "40 bp overlap · Tm 52 °C",
    },
    {
      key: "junction-1",
      number: 2,
      status: "resolved",
      closure: false,
      afterKey: "part-1",
      fusionBoundary: 1,
      detail: "40 bp overlap · Tm 52 °C",
    },
  ],
};

describe("VR04a reaction readability and true proportional geometry", () => {
  it("keeps a 21 bp insert truly proportional and exposes an identifiable tiny callout", () => {
    const markup = renderToStaticMarkup(
      createElement(ProductCompositionFigure, {
        topology: "linear",
        productLength: 2686,
        contributions: LINEAR_VIEW.contributions,
        markers: [],
        contributionsTestId: "tiny-test",
      }),
    );
    expect(markup).toContain('data-placement="published"');
    expect(markup).toContain('data-start="2665"');
    expect(markup).toContain('data-end="2686"');
    const widths = [
      ...markup.matchAll(
        /<line class="[^"]*reaction-schematic__product-segment[^"]*"[^>]*\bx1="([^"]+)"[^>]*\bx2="([^"]+)"/gu,
      ),
    ].map((match) => Number.parseFloat(match[2] ?? "") - Number.parseFloat(match[1] ?? ""));
    expect(widths).toHaveLength(2);
    expect(widths[1]).toBeGreaterThan(0);
    // The true extent ratio is preserved: 21 bp is ~0.8% of 2,686 bp.
    expect((widths[0] ?? 0) / (widths[1] ?? 1)).toBeCloseTo(2665 / 21, 1);
    // The legend/callout names the sub-visible occurrence instead of inflating it.
    expect(markup).toContain('data-testid="tiny-test-legend"');
    expect(markup).toContain('data-tiny-callout="true"');
    expect(markup).toContain("2 · Tiny insert · 21 bp · - · tiny segment callout");
    expect(markup).toContain("1 · Vector · 2,665 bp");
    // The accessible ordered route still carries both contributions.
    expect(markup).toContain('data-testid="tiny-test"');
    expect(markup).toContain("Tiny insert · 21 bp · -");
  });

  it("keeps adjacent circular-origin joins distinct with exact published anchors", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: CIRCULAR_ORIGIN_VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
        onSelectJoin: () => {},
        selectedKey: "junction-1",
      }),
    );
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-0"');
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-1"');
    const selected = /<button[^>]*data-testid="assembly-schematic-join-junction-1"[^>]*>/u.exec(
      markup,
    )?.[0];
    expect(selected).toContain('aria-current="true"');
    expect(selected).toContain('data-selected="true"');
    const other = /<button[^>]*data-testid="assembly-schematic-join-junction-0"[^>]*>/u.exec(
      markup,
    )?.[0];
    expect(other).not.toContain("aria-current");
    expect(other).not.toContain("data-selected");
    // Both anchors survive at distinct published positions (origin and offset 1).
    const anchors = [...markup.matchAll(/data-anchor-x="([^"]+)" data-anchor-y="([^"]+)"/gu)];
    expect(anchors).toHaveLength(2);
    expect(`${anchors[0]?.[1]}:${anchors[0]?.[2]}`).not.toBe(
      `${anchors[1]?.[1]}:${anchors[1]?.[2]}`,
    );
    expect(markup).toContain("fusion boundary at origin (base 1)");
    expect(markup).toContain("fusion boundary at 2 (offset 1)");
  });

  it("preserves a reversed part's orientation and occurrence identity in both views", () => {
    const reaction = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: LINEAR_VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
      }),
    );
    expect(reaction).toContain('data-orientation="-"');
    expect(reaction).toContain("reverse complement strand");
    expect(reaction).toContain('data-testid="assembly-schematic-part-insert"');
    expect(reaction).toContain("2 · Tiny insert");
    expect(reaction).not.toContain("assembly-schematic-free-end");
    expect(reaction).toContain("Linear · 2,686 bp");

    const compact = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: LINEAR_VIEW,
        testIdPrefix: "assembly",
      }),
    );
    expect(compact).toContain('data-testid="assembly-schematic-part-insert"');
    expect(compact).toContain('data-orientation="-"');
    expect(compact).toContain("Tiny insert");
    expect(compact).toContain("assembly-schematic-free-end-5prime");
    expect(compact).toContain("assembly-schematic-free-end-3prime");
  });

  it("keeps a pending figure unplaced and truthful without selected joins", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: {
          state: "pending",
          note: "waiting for the science answer",
          topology: "circular",
          productLength: null,
          contributions: [],
          joins: [],
        },
        selectedKey: "junction-1",
      }),
    );
    expect(markup).toContain('data-state="pending"');
    expect(markup).toContain("waiting for the science answer");
    expect(markup).not.toContain("reaction-schematic__join");
    expect(markup).not.toContain("aria-current");
  });

  it("marks the same selected junction in the reaction marker, overview row and chip", () => {
    const markup = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [junction(0), junction(1)],
        productDocument: null,
        emptyReason: null,
        topology: "circular",
        productLength: 400,
        schematic: {
          state: "ready",
          note: null,
          topology: "circular",
          productLength: 400,
          contributions: [
            { key: "part-0", name: "Vector", length: 200, orientation: "+" },
            { key: "part-1", name: "Insert", length: 200, orientation: "+" },
          ],
          joins: [
            {
              key: "junction-0",
              number: 1,
              status: "resolved",
              closure: false,
              afterKey: "part-0",
              fusionBoundary: 200,
              detail: "40 bp overlap · Tm 52 °C",
            },
            {
              key: "junction-1",
              number: 2,
              status: "resolved",
              closure: true,
              afterKey: "part-1",
              fusionBoundary: 0,
              detail: "40 bp overlap · Tm 52 °C",
            },
          ],
        },
        selectedId: "junction-1",
        detailOpen: false,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
    const marker = /<button[^>]*data-testid="assembly-schematic-join-junction-1"[^>]*>/u.exec(
      markup,
    )?.[0];
    expect(marker).toContain('aria-current="true"');
    expect(marker).toContain('data-selected="true"');
    expect(marker).not.toContain("aria-pressed");
    const row = /<button[^>]*data-testid="assembly-junction-select-1"[^>]*>/u.exec(markup)?.[0];
    expect(row).toContain('aria-current="true"');
    const chip = /<button[^>]*data-testid="assembly-junction-chip-1"[^>]*>/u.exec(markup)?.[0];
    expect(chip).toContain('aria-current="true"');
    // Back to the overview keeps the selected marker; the detail replaces the
    // overview and never shows a second selected marker or list.
    const detail = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [junction(0), junction(1)],
        productDocument: null,
        emptyReason: null,
        topology: "circular",
        productLength: 400,
        selectedId: "junction-1",
        detailOpen: true,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
    expect(detail).toContain('data-testid="assembly-junction-detail"');
    expect(detail).not.toContain("assembly-schematic-join-junction-1");

    const stale = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [junction(0), junction(1)],
        productDocument: null,
        emptyReason: null,
        topology: "circular",
        productLength: 400,
        selectedId: "junction-removed",
        detailOpen: false,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
    expect(stale).not.toContain('aria-current="true"');
    expect(stale).not.toContain('data-selected="true"');
  });
});
