/**
 * CU07 (corrected): the shared result schematic's rendered structure, its
 * evidence-attached projection, its junction-panel integration, and its
 * authored CSS guards.
 *
 * The unit suite has no layout engine, so this test follows the repo's
 * structure-only pattern: the schematic, the derivation and the junction panel
 * render to static markup, and the scoped stylesheet is read as text. It pins
 * the corrected contract: the closure, placement and occurrence identity come
 * from the attached CU06 evidence projection (the science's own resolved
 * facts), never from an `isClosingJunction` label or a window; a join the
 * result publishes no attachment identity for renders in a separate named
 * marker strip instead of between invented contributions; a marker without a
 * caller handler is an inert, named span, while a consumer that supplies the
 * explicit `onSelectJoin` handler (the junction panel) renders each marker as
 * one native button opening that join's detail, with the identity, facts and
 * test ID unchanged; and the derivation keeps its shipped views-only default
 * output when no candidate key is supplied. Browser-computed geometry (the
 * 65-75% wrap, marker reachability) is the parent's structural Electron
 * capture, not this file.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AssemblyProductView } from "../../src/renderer/src/assembly-model";
import type { JunctionEvidenceProjection } from "../../src/renderer/src/assembly-contracts";
import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import {
  productSchematicView,
  selectedProductJunctionsFor,
} from "../../src/renderer/src/components/assembly/assembly-derivations";
import { JunctionPanel } from "../../src/renderer/src/components/wizard/JunctionPanel";
import {
  ProductCompositionFigure,
  ReactionSchematic,
  type ReactionSchematicView,
} from "../../src/renderer/src/components/wizard/ReactionSchematic";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const COMPONENTS_DIR = path.resolve(TEST_DIR, "../../src/renderer/src/components");
const WIZARD_DIR = path.join(COMPONENTS_DIR, "wizard");
const ASSEMBLY_DIR = path.join(COMPONENTS_DIR, "assembly");
const SCHEMATIC_CSS = readFileSync(path.join(WIZARD_DIR, "reaction-schematic.css"), "utf8");
const GX_CSS = readFileSync(path.join(ASSEMBLY_DIR, "gx-product-ux.css"), "utf8");
const INSERT_CSS = readFileSync(path.join(COMPONENTS_DIR, "insert-ligation-dialog.css"), "utf8");

/** The declaration block of one top-level rule, without a descendant prefix. */
function ruleBody(css: string, selector: string): string {
  const pattern = new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} \\{`, "mu");
  const match = pattern.exec(css);
  expect(match, `no rule for ${selector}`).not.toBeNull();
  if (match === null) return "";
  const start = match.index + match[0].length;
  const end = css.indexOf("\n}", start);
  expect(end, `unterminated rule for ${selector}`).toBeGreaterThan(start);
  return css.slice(start, end);
}

/** A 32 bp A/C/G/T overlap the science's Tm model accepts. */
const HOM = "ACGT".repeat(8);

/**
 * The linear view a terminal-homology wizard composes for the panel: two
 * contributions, one internal join, a published product length. The panel
 * pairs this view with its own coordinate-bearing `LinearJunctionHeader`, so
 * this fixture drives the composition under test.
 */
const LINEAR_VIEW: ReactionSchematicView = {
  state: "ready",
  note: null,
  topology: "linear",
  productLength: 400,
  contributions: [
    {
      key: "part-0",
      name: "Vector",
      length: 360,
      orientation: "+",
      placement: { start: 0, end: 360 },
    },
    {
      key: "part-1",
      name: "Insert",
      length: 40,
      orientation: "+",
      placement: { start: 360, end: 400 },
    },
  ],
  joins: [
    {
      key: "junction-0",
      number: 1,
      status: "resolved",
      closure: false,
      afterKey: "part-0",
      fusionBoundary: 360,
      detail: "40 bp overlap · Tm 52 °C",
    },
  ],
};

const VIEW: ReactionSchematicView = {
  state: "ready",
  note: null,
  topology: "circular",
  productLength: 400,
  contributions: [
    {
      key: "part-0",
      name: "Vector",
      length: 360,
      orientation: "+",
      placement: { start: 0, end: 360 },
    },
    {
      key: "part-1",
      name: "Vector",
      length: 40,
      orientation: "-",
      placement: { start: 360, end: 400 },
    },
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
};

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

/** One CU06 facade projection for the projection tests, built from the fixture facts. */
function evidenceFixture(args: {
  readonly junctionKey: string;
  readonly closure: boolean | null;
  readonly leftOccurrence: string;
  readonly rightOccurrence: string;
  readonly fusionBoundary: number | null;
}): JunctionEvidenceProjection {
  return {
    candidateKey: "product-choice-0",
    junctionKey: args.junctionKey,
    status: "resolved",
    fusionBoundary: args.fusionBoundary,
    closure: args.closure,
    wraps: false,
    evidence: {
      kind: "homology",
      sequence: HOM,
      length: HOM.length,
      interval: { start: 168, end: 200, wraps: false },
    },
    overlapTm: { kind: "computed", celsius: 52 },
    sides: [
      { occurrenceId: args.leftOccurrence, preparedStart: 168, preparedEnd: 200, wraps: false },
      {
        occurrenceId: args.rightOccurrence,
        preparedStart: 0,
        preparedEnd: HOM.length,
        wraps: false,
      },
    ],
    // This literal fixture has no producer authority for oriented terminal
    // sides or a compatibility verdict, so both stay explicitly absent.
    terminalSides: [],
    compatible: null,
  };
}

/** A 400-residue two-part circular product whose science facts are all in bounds. */
const SCIENCE_PRODUCT: AssemblyProductView = {
  residues: "ACGT".repeat(100),
  length: 400,
  topology: "circular",
  composition: [
    { part: 0, name: "Vector", orientation: "+" },
    { part: 1, name: "Insert", orientation: "+" },
  ],
  junctions: [],
  terminalJunctions: [
    {
      left: { fragment: 0, orientation: 1, start: 168, end: 200 },
      right: { fragment: 1, orientation: 1, start: 0, end: HOM.length },
      sequence: HOM,
      length: HOM.length,
      closure: false,
      productWindows: [{ start: 168, end: 200 }],
    },
    {
      left: { fragment: 1, orientation: 1, start: 368, end: 400 },
      right: { fragment: 0, orientation: 1, start: 0, end: HOM.length },
      sequence: HOM,
      length: HOM.length,
      closure: true,
      productWindows: [
        { start: 368, end: 400 },
        { start: 0, end: HOM.length },
      ],
    },
  ],
  contributions: [
    {
      fragment: 0,
      orientation: 1,
      sourceStart: 0,
      sourceEnd: 360,
      productStart: 0,
      productEnd: 360,
    },
    {
      fragment: 1,
      orientation: 1,
      sourceStart: 0,
      sourceEnd: 40,
      productStart: 360,
      productEnd: 400,
    },
  ],
};

function renderSchematic(view: ReactionSchematicView): string {
  return renderToStaticMarkup(createElement(ReactionSchematic, { view, testIdPrefix: "assembly" }));
}

describe("shared result schematic structure", () => {
  it("keys part bars by the supplied occurrence key, never by a repeated name", () => {
    const markup = renderSchematic(VIEW);
    expect(markup).toContain('data-testid="assembly-schematic"');
    expect(markup).toContain('data-state="ready"');
    expect(markup).toContain('data-topology="circular"');
    expect(markup).toContain("Circular · 400 bp");
    // Both contributions are named "Vector"; the keys stay distinct.
    expect(markup).toContain('data-testid="assembly-schematic-part-part-0"');
    expect(markup).toContain('data-testid="assembly-schematic-part-part-1"');
    expect(markup).toContain('data-orientation="-"');
    expect(markup).toContain("360 bp");
    expect(markup).toContain("40 bp");
  });

  it("renders each published join as one inert, named marker, closure symbol included", () => {
    const markup = renderSchematic(VIEW);
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-0"');
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-1"');
    expect(markup).toContain('data-status="resolved"');
    expect(markup).toContain('data-closure="false"');
    expect(markup).toContain('data-closure="true"');
    expect(markup).toContain("↺");
    // The marker's accessible name leads with its short visible label, then
    // carries the identity and the published facts.
    expect(markup).toContain(
      'aria-label="J1 · Junction 1 · fusion boundary at 201 (offset 200) · 40 bp overlap · Tm 52 °C"',
    );
    expect(markup).toContain(
      'aria-label="J2 · Junction 2 · closing join · fusion boundary at origin (base 1) · 40 bp overlap · Tm 52 °C"',
    );
    // The markers are never a control: no button and no pressed state anywhere.
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("aria-pressed");
    // One marker per join: the schematic never lists the same joins twice.
    expect((markup.match(/reaction-schematic__join\b/gu) ?? []).length).toBe(2);
    expect(markup).not.toContain('data-testid="assembly-schematic-free-end');
  });

  // The regression oracle for the 043cad75 Product-view axe failure: both
  // marker buttons were named "Junction N" while their visible text was
  // "JN", so the gate's `label-content-name-mismatch` token containment
  // failed in light and dark. The contract: every marker surface, inert
  // span or button, names the short visible label it shows; the decorative
  // closure/status symbol stays aria-hidden and contributes no visible
  // tokens of its own.
  it("names every marker with its short visible label, in both forms", () => {
    const forms = [
      renderSchematic(VIEW),
      renderToStaticMarkup(
        createElement(ReactionSchematic, {
          view: VIEW,
          testIdPrefix: "assembly",
          onSelectJoin: () => {},
        }),
      ),
    ];
    const surfacePattern =
      /<(span|button)\b[^>]*class="[^"]*reaction-schematic__join\b[^"]*"[^>]*aria-label="([^"]*)"[^>]*>([^<]*)/gu;
    for (const markup of forms) {
      const surfaces = [...markup.matchAll(surfacePattern)];
      expect(surfaces.length).toBe(2);
      for (const surface of surfaces) {
        const [, , ariaLabel, visible] = surface;
        // A full match always carries both capture groups; the guard narrows
        // the strict-indexing types and fails loudly if the pattern ever
        // stops matching that shape.
        if (ariaLabel === undefined || visible === undefined) {
          throw new Error(`schematic marker lost a capture group: ${surface[0]}`);
        }
        expect(visible.trim()).not.toBe("");
        expect(ariaLabel).toContain(visible.trim());
      }
    }
  });

  it("attaches each marker after the contribution the view names", () => {
    const markup = renderSchematic(VIEW);
    const part0 = markup.indexOf('data-testid="assembly-schematic-part-part-0"');
    const join0 = markup.indexOf('data-testid="assembly-schematic-join-junction-0"');
    const part1 = markup.indexOf('data-testid="assembly-schematic-part-part-1"');
    const join1 = markup.indexOf('data-testid="assembly-schematic-join-junction-1"');
    expect(part0).toBeGreaterThan(-1);
    expect(join0).toBeGreaterThan(part0);
    expect(part1).toBeGreaterThan(join0);
    expect(join1).toBeGreaterThan(part1);
    // Every join here has a verifiable attachment, so no separate strip appears.
    expect(markup).not.toContain('data-testid="assembly-schematic-markers"');
  });

  it("renders joins with no published attachment identity in a separate named-marker strip", () => {
    const markup = renderSchematic({
      ...VIEW,
      joins: [
        {
          key: "junction-0",
          number: 1,
          status: "resolved",
          closure: false,
          afterKey: null,
          fusionBoundary: 200,
          detail: "40 bp overlap · Tm 52 °C",
        },
        {
          key: "junction-1",
          number: 2,
          status: "resolved",
          closure: true,
          afterKey: "part-missing",
          fusionBoundary: 0,
          detail: "40 bp overlap · Tm 52 °C",
        },
      ],
    });
    expect(markup).toContain('data-testid="assembly-schematic-markers"');
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-0"');
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-1"');
    // The strip retains the evidence: the status and closure survive the move.
    expect(markup).toContain('data-status="resolved"');
    expect(markup).toContain('data-closure="true"');
    // and the strip is never force-fitted between contributions: the graph
    // itself carries no join markers.
    const graphStart = markup.indexOf('class="reaction-schematic__graph"');
    const stripStart = markup.indexOf('class="reaction-schematic__markers"');
    expect(graphStart).toBeGreaterThan(-1);
    expect(stripStart).toBeGreaterThan(graphStart);
    expect(markup.slice(graphStart, stripStart)).not.toContain("reaction-schematic__join");
  });

  it("draws a linear product's two free ends and only its internal markers", () => {
    const markup = renderSchematic({
      ...VIEW,
      topology: "linear",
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
      ],
    });
    expect(markup).toContain("Linear · 400 bp");
    expect(markup).toContain('data-testid="assembly-schematic-free-end-5prime"');
    expect(markup).toContain('data-testid="assembly-schematic-free-end-3prime"');
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-0"');
    expect(markup).not.toContain('data-testid="assembly-schematic-join-junction-1"');
    expect(markup).not.toContain('data-testid="assembly-schematic-markers"');
  });

  // The non-trigger for the panel's composition seam: `showFreeEnds: false`
  // suppresses exactly the two generic end labels. The test above is the
  // trigger: the default (absent prop) keeps painting them, which is the
  // shipped behavior for headerless consumers such as the restriction summary.
  it("omits only the generic free ends when the caller paints them elsewhere", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: LINEAR_VIEW,
        testIdPrefix: "assembly",
        showFreeEnds: false,
      }),
    );
    expect(markup).not.toContain("assembly-schematic-free-end");
    // Every other fact of the linear graph is unchanged: caption, parts, join.
    expect(markup).toContain("Linear · 400 bp");
    expect(markup).toContain('data-testid="assembly-schematic-part-part-0"');
    expect(markup).toContain('data-testid="assembly-schematic-part-part-1"');
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-0"');
    expect(markup).toContain('data-state="ready"');
  });

  it("states pending and unavailable as the caller's note, never a guessed product", () => {
    const pending = renderSchematic({
      state: "pending",
      note: null,
      topology: "linear",
      productLength: null,
      contributions: [],
      joins: [],
    });
    expect(pending).toContain('data-testid="assembly-schematic-pending"');
    expect(pending).toContain('data-state="pending"');
    expect(pending).not.toContain('data-testid="assembly-schematic"');
    const unavailable = renderSchematic({
      state: "unavailable",
      note: "the science published no junction facts",
      topology: "circular",
      productLength: 400,
      contributions: [],
      joins: [],
    });
    expect(unavailable).toContain('data-testid="assembly-schematic-unavailable"');
    expect(unavailable).toContain("the science published no junction facts");
  });

  // The default is the shipped composition: the new option must not change it.
  it("keeps the compact bar-and-marker composition by default", () => {
    const markup = renderSchematic(VIEW);
    expect(markup).toContain('data-composition="compact"');
    expect(markup).not.toContain('data-testid="assembly-schematic-reaction"');
    expect(markup).toContain('class="reaction-schematic__graph"');
    expect((markup.match(/reaction-schematic__join\b/gu) ?? []).length).toBe(2);
  });

  // Restricted to a caller that asks for it: the reaction composition draws the
  // published sources, arrow and product silhouette, hides only the join
  // *labels* (their evidence and accessible names stay in the document), and
  // never draws a map, coordinate or attribution.
  it("composes the ordered sources and the product silhouette in reaction mode", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
      }),
    );
    expect(markup).toContain('data-composition="reaction"');
    expect(markup).toContain('data-testid="assembly-schematic-reaction"');
    expect(markup).toContain('data-testid="assembly-schematic-part-part-0"');
    expect(markup).toContain('data-testid="assembly-schematic-part-part-1"');
    expect(markup).toContain('data-testid="assembly-schematic-product"');
    expect(markup).toContain('data-shape="circular"');
    expect(markup).toContain("Product");
    expect(markup).toContain("Circular · 400 bp");
    expect(markup).toContain("360 bp");
    expect(markup).toContain("40 bp");
    // The compact graph and the visible marker strip are gone, so no join
    // label is painted twice beside the caller's own summary.
    expect(markup).not.toContain('class="reaction-schematic__graph"');
    expect(markup).not.toContain('class="reaction-schematic__markers"');
    // Every published join is now one positioned marker inside the product
    // figure: its test ID, closure flag, status and accessible name survive.
    const productAt = markup.indexOf('data-testid="assembly-schematic-product"');
    const firstJoinAt = markup.indexOf('data-testid="assembly-schematic-join-junction-0"');
    expect(productAt).toBeGreaterThan(-1);
    expect(firstJoinAt).toBeGreaterThan(productAt);
    expect(markup).toContain('data-closure="false"');
    expect(markup).toContain('data-closure="true"');
    expect(markup).toContain("closing join");
    expect((markup.match(/data-testid="assembly-schematic-join-junction-/gu) ?? []).length).toBe(2);
    expect(markup).toContain("reaction-schematic__join--positioned");
    // The contribution placement is published, not inferred: the two
    // occurrences share their colour class between source and product segment,
    // and their segments carry the published product windows.
    expect(markup).toContain("reaction-schematic__occ--0");
    expect(markup).toContain("reaction-schematic__occ--1");
    expect(markup).toContain('data-placement="published"');
    expect(markup).toContain('data-contribution-key="part-0"');
    expect(markup).toContain('data-start="0"');
    expect(markup).toContain('data-end="360"');
    expect(markup).toContain('data-testid="assembly-schematic-product-contributions"');
    // Close markers at the origin/late boundary get different label positions.
    expect(markup).toMatch(/data-anchor-x="[^"]+"/);
  });

  it("separates close boundary marker labels while keeping each distinct boundary anchor", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: {
          ...VIEW,
          joins: [
            {
              key: "junction-0",
              number: 1,
              status: "resolved",
              closure: false,
              afterKey: "part-0",
              fusionBoundary: 399,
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
        testIdPrefix: "assembly",
        composition: "reaction",
      }),
    );
    const styles = [...markup.matchAll(/style="left:([^;]+);top:([^"]+)"/gu)].map((match) => ({
      left: match[1],
      top: match[2],
    }));
    expect(styles).toHaveLength(2);
    expect(`${styles[0]?.left}:${styles[0]?.top}`).not.toBe(`${styles[1]?.left}:${styles[1]?.top}`);
    expect(markup.match(/data-anchor-x="[^"]+"/gu)).toHaveLength(2);
  });

  it("draws the linear product silhouette for a linear view", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: LINEAR_VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
      }),
    );
    expect(markup).toContain('data-shape="linear"');
    expect(markup).toContain("reaction-schematic__figure--linear");
    expect(markup).toContain("reaction-schematic__product-track");
    expect(markup).toContain("Linear · 400 bp");
  });

  it("never claims a published placement or product coordinate for a pending figure", () => {
    const markup = renderToStaticMarkup(
      createElement(ProductCompositionFigure, {
        topology: "circular",
        productLength: 360,
        contributions: [
          { key: "vector", name: "Backbone", length: 200, placement: { start: 0, end: 200 } },
          { key: "insert", name: "Insert", length: 160, placement: { start: 200, end: 360 } },
        ],
        markers: [],
        pending: true,
        contributionsTestId: "pending-contributions",
      }),
    );
    expect(markup).toContain('data-placement="lengths"');
    expect(markup).not.toContain('data-placement="published"');
    expect(markup).not.toMatch(/data-start=/u);
    expect(markup).not.toMatch(/data-end=/u);
    expect(markup).not.toMatch(/product \d/u);
    // The ordered contributions still name their own published part lengths.
    expect(markup).toContain("Backbone");
    expect(markup).toContain("200 bp");
    expect(markup).toContain("Insert");
    expect(markup).toContain("160 bp");
  });
});

describe("VF06C reaction readability", () => {
  function multiSlotView(count: number): ReactionSchematicView {
    const contributions = Array.from({ length: count }, (_, index) => ({
      key: `part-${String(index)}`,
      name: `Part ${String(index + 1)}`,
      length: 100,
      orientation: "+" as const,
      placement: { start: index * 100, end: (index + 1) * 100 },
    }));
    const joins = Array.from({ length: count }, (_, index) => {
      const closing = index === count - 1;
      return {
        key: `junction-${String(index)}`,
        number: index + 1,
        status: "resolved" as const,
        closure: closing,
        afterKey: `part-${String(index)}`,
        fusionBoundary: closing ? 0 : (index + 1) * 100,
        detail: "20 bp overlap · Tm 58 °C",
      };
    });
    return {
      state: "ready",
      note: null,
      topology: "circular",
      productLength: count * 100,
      contributions,
      joins,
    };
  }

  function positionedLabelStyles(
    markup: string,
  ): readonly { readonly left: number; readonly top: number }[] {
    return [...markup.matchAll(/style="left:([^;]+)px;top:([^"]+)px"/gu)].map((match) => ({
      left: Number.parseFloat(match[1] ?? ""),
      top: Number.parseFloat(match[2] ?? ""),
    }));
  }

  /** The markup inside the product's fixed-height shape band. */
  function shapeBandMarkup(markup: string, productTestId: string): string {
    const open = '<div class="reaction-schematic__shape-band">';
    const productAt = markup.indexOf(`data-testid="${productTestId}"`);
    expect(productAt, "the product renders").toBeGreaterThan(-1);
    const start = markup.indexOf(open, productAt);
    expect(start, "the silhouette renders inside its fixed-height shape band").toBeGreaterThan(-1);
    if (start === -1) return "";
    const tag = /<div\b|<\/div>/gu;
    tag.lastIndex = start;
    let depth = 0;
    for (let match = tag.exec(markup); match !== null; match = tag.exec(markup)) {
      depth += match[0] === "</div>" ? -1 : 1;
      if (depth === 0) return markup.slice(start + open.length, match.index);
    }
    throw new Error("unterminated reaction-schematic__shape-band");
  }

  it("implements joinMarkers hidden as an inert named list and visible as the default launchers", () => {
    const hidden = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
        joinMarkers: "hidden",
        onSelectJoin: () => {},
      }),
    );
    expect(hidden).toContain('data-join-markers="hidden"');
    expect(hidden).toContain('data-marker-layout="none"');
    expect(hidden).toContain(
      'class="visually-hidden reaction-schematic__markers reaction-schematic__markers--hidden"',
    );
    expect(hidden).not.toContain("reaction-schematic__join--positioned");
    expect(hidden).not.toContain("<button");
    expect(hidden).not.toContain("reaction-schematic__junction-anchor");
    for (const [key, label] of [
      ["junction-0", "J1 · Junction 1 · fusion boundary at 201 (offset 200)"],
      ["junction-1", "J2 · Junction 2 · closing join · fusion boundary at origin (base 1)"],
    ] as const) {
      expect(hidden).toContain(`data-testid="assembly-schematic-join-${key}"`);
      expect(hidden).toContain(label);
    }

    const visible = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
        onSelectJoin: () => {},
      }),
    );
    expect(visible).toContain('data-join-markers="visible"');
    expect(visible).toContain('data-marker-layout="positioned"');
    expect(visible).toContain("reaction-schematic__join--positioned");
    expect(visible).not.toContain("reaction-schematic__markers--hidden");
    expect((visible.match(/<button/gu) ?? []).length).toBe(2);
  });

  it("wraps more than six markers into a collision-free labeled list with occurrence legend", () => {
    const view = multiSlotView(7);
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view,
        testIdPrefix: "assembly",
        composition: "reaction",
        onSelectJoin: () => {},
      }),
    );
    expect(markup).toContain('data-marker-layout="list"');
    expect(markup).not.toContain("reaction-schematic__join--positioned");
    expect(markup).not.toMatch(/style="left:/u);
    expect(markup).toContain("reaction-schematic__markers--dense");
    expect(markup).toContain('data-testid="assembly-schematic-product-markers"');
    // Every marker keeps one stable identity, accessible name and native button.
    for (let index = 0; index < 7; index += 1) {
      expect(markup).toContain(`data-testid="assembly-schematic-join-junction-${String(index)}"`);
      expect(markup).toContain(`Junction ${String(index + 1)}`);
    }
    expect((markup.match(/data-testid="assembly-schematic-join-junction-/gu) ?? []).length).toBe(7);
    expect((markup.match(/<button/gu) ?? []).length).toBe(7);
    // The figure still anchors every published boundary without inventing one.
    expect((markup.match(/reaction-schematic__junction-anchor--/gu) ?? []).length).toBe(7);
    // Occurrence ordinals distinguish all seven slots even though the colour
    // classes cycle after six, and the visible legend names each occurrence.
    for (let index = 1; index <= 7; index += 1) {
      expect(markup).toContain(`#${String(index)}`);
    }
    expect(markup).toContain("reaction-schematic__product-legend");
    expect(markup).toContain('data-testid="assembly-schematic-product-contributions-legend"');
    expect(markup).toContain("7 · Part 7");
  });

  it("stacks the dense marker list and legend below the silhouette, outside the fixed shape band", () => {
    const dense = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: multiSlotView(7),
        testIdPrefix: "assembly",
        composition: "reaction",
        onSelectJoin: () => {},
      }),
    );
    const denseBand = shapeBandMarkup(dense, "assembly-schematic-product");
    expect(denseBand).toContain("reaction-schematic__figure");
    expect(denseBand).not.toContain("reaction-schematic__markers--dense");
    expect(denseBand).not.toContain("reaction-schematic__product-legend");
    expect(dense).toContain("reaction-schematic__markers--dense");
    expect(dense).toContain("reaction-schematic__product-legend");

    const repeated = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
      }),
    );
    const repeatedBand = shapeBandMarkup(repeated, "assembly-schematic-product");
    expect(repeatedBand).toContain("reaction-schematic__figure");
    expect(repeatedBand).not.toContain("reaction-schematic__product-legend");
    expect(repeated).toContain("reaction-schematic__product-legend");
  });

  it("keeps repeated boundary marker labels collision-free at compact figure sizes", () => {
    const joins = [0, 1, 2, 3].map((index) => ({
      key: `junction-${String(index)}`,
      number: index + 1,
      status: "resolved" as const,
      closure: false,
      afterKey: index % 2 === 0 ? "part-0" : "part-1",
      fusionBoundary: 200,
      detail: "40 bp overlap · Tm 52 °C",
    }));
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: { ...VIEW, joins },
        testIdPrefix: "assembly",
        composition: "reaction",
        onSelectJoin: () => {},
      }),
    );
    expect(markup).toContain('data-marker-layout="positioned"');
    const labels = positionedLabelStyles(markup);
    expect(labels).toHaveLength(4);
    expect(new Set(labels.map((label) => `${String(label.left)}:${String(label.top)}`)).size).toBe(
      4,
    );
    const points = labels.map((label) => ({ x: label.left, y: label.top }));
    for (let first = 0; first < points.length; first += 1) {
      for (let second = first + 1; second < points.length; second += 1) {
        const a = points[first]!;
        const b = points[second]!;
        expect(
          Math.abs(a.x - b.x) >= 32 || Math.abs(a.y - b.y) >= 24,
          `labels ${String(first)} and ${String(second)} collide: ${JSON.stringify([a, b])}`,
        ).toBe(true);
      }
    }
    expect((markup.match(/data-anchor-x="/gu) ?? []).length).toBe(4);
  });

  it("names repeated source occurrences visibly instead of relying on colour", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
      }),
    );
    expect(markup).toContain("#1");
    expect(markup).toContain("#2");
    expect(markup).toContain("reaction-schematic__product-legend");
    expect(markup).toContain("1 · Vector");
    expect(markup).toContain("2 · Vector");

    const compact = renderSchematic(VIEW);
    expect(compact).toContain("#1");
    expect(compact).toContain("#2");

    const unique = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: { ...LINEAR_VIEW },
        testIdPrefix: "assembly",
        composition: "reaction",
      }),
    );
    expect(unique).not.toContain("reaction-schematic__product-legend");
  });

  it("keeps tiny fragments proportional and never places a pending marker without a position", () => {
    const proportional = renderToStaticMarkup(
      createElement(ProductCompositionFigure, {
        topology: "linear",
        productLength: 1001,
        contributions: [
          { key: "big", name: "Backbone", length: 1000, orientation: "+" },
          { key: "tiny", name: "Tiny", length: 1, orientation: "+" },
        ],
        markers: [],
        contributionsTestId: "tiny-contributions",
      }),
    );
    expect(proportional).toContain('data-placement="lengths"');
    const widths = [
      ...proportional.matchAll(
        /<line class="[^"]*reaction-schematic__product-segment[^"]*"[^>]*\bx1="([^"]+)"[^>]*\bx2="([^"]+)"/gu,
      ),
    ].map((match) => Number.parseFloat(match[2] ?? "") - Number.parseFloat(match[1] ?? ""));
    expect(widths).toHaveLength(2);
    expect(widths[1]).toBeGreaterThan(0);
    expect(widths[1]).toBeLessThan(0.5);
    expect((widths[0] ?? 0) / (widths[1] ?? 1)).toBeCloseTo(1000, 0);

    const pending = renderToStaticMarkup(
      createElement(ProductCompositionFigure, {
        topology: "circular",
        productLength: 360,
        contributions: [
          { key: "vector", name: "Backbone", length: 200 },
          { key: "insert", name: "Insert", length: 160 },
        ],
        markers: [
          {
            key: "pending-1",
            label: "J1",
            accessibleLabel: "J1 · Junction 1 · pending",
            testId: "pending-marker",
            position: null,
            status: "pending",
            closure: false,
            symbol: "…",
          },
        ],
        pending: true,
        contributionsTestId: "pending-contributions",
      }),
    );
    expect(pending).toContain('data-placement="lengths"');
    expect(pending).toContain('data-marker-layout="none"');
    expect(pending).toContain('data-testid="pending-marker"');
    expect(pending).toContain("reaction-schematic__markers--unplaced");
    expect(pending).not.toContain("data-anchor-x=");
    expect(pending).not.toContain("reaction-schematic__junction-anchor");
    expect(pending).not.toContain("reaction-schematic__leader");
  });
});

describe("VR04 review correction: marker lanes, list parity and legend placement", () => {
  interface RenderedMarker {
    readonly lane: string;
    readonly centerX: number;
    readonly centerY: number;
    readonly text: string;
    readonly status: string;
    readonly closure: string;
  }

  function parseMarkers(markup: string): readonly RenderedMarker[] {
    const openings = [
      ...markup.matchAll(
        /<span class="reaction-schematic__marker-position" data-marker-lane="([^"]+)" style="left:([^;]+);top:([^"]+)">/gu,
      ),
    ];
    // eslint-disable-next-line complexity -- one markup parser extracts each positioned marker's lane and status
    return openings.map((opening, index) => {
      const start = opening.index ?? 0;
      const end = openings[index + 1]?.index ?? markup.length;
      const chunk = markup.slice(start, end);
      const text = chunk
        .replace(/<[^>]+>/gu, " ")
        .replace(/\s+/gu, " ")
        .trim();
      const testidMatch =
        /data-testid="[^"]*join-([^"]+)"[^>]*data-status="([^"]+)"[^>]*data-closure="([^"]+)"/u.exec(
          chunk,
        ) ??
        /data-testid="[^"]*join-([^"]+)"[^>]*data-closure="([^"]+)"[^>]*data-status="([^"]+)"/u.exec(
          chunk,
        );
      const status = testidMatch?.[2] ?? "";
      const closure = testidMatch?.[3] ?? "";
      return {
        lane: opening[1] ?? "",
        centerX: Number.parseFloat(opening[2] ?? ""),
        centerY: Number.parseFloat(opening[3] ?? ""),
        text: text.slice(0, 12),
        status,
        closure,
      };
    });
  }

  function figureSize(markup: string): { readonly width: number; readonly height: number } {
    const width = /data-figure-width="([^"]+)"/u.exec(markup)?.[1];
    const height = /data-figure-height="([^"]+)"/u.exec(markup)?.[1];
    expect(width, "the figure publishes its measured width").toBeDefined();
    expect(height, "the figure publishes its measured height").toBeDefined();
    return { width: Number.parseFloat(width ?? ""), height: Number.parseFloat(height ?? "") };
  }

  function viewBoxSize(markup: string): { readonly width: number; readonly height: number } {
    const match =
      /<svg class="reaction-schematic__product-shape" viewBox="0 0 ([0-9.]+) ([0-9.]+)"/u.exec(
        markup,
      );
    if (match === null) throw new Error("product shape viewBox missing");
    return { width: Number.parseFloat(match[1] ?? ""), height: Number.parseFloat(match[2] ?? "") };
  }

  function markerWidth(marker: RenderedMarker): number {
    const labelMatch = /J(\d+)/u.exec(marker.text);
    const label = labelMatch === null ? "J0" : `J${labelMatch[1]}`;
    const symbol = /[↺…×]/u.test(marker.text);
    return Math.max(24, label.length * 7 + (symbol ? 14 : 0) + 10);
  }

  function assertOutsideObstacle(
    markers: readonly RenderedMarker[],
    obstacle: {
      readonly left: number;
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
    },
    context: string,
  ): void {
    for (const marker of markers) {
      const halfWidth = markerWidth(marker) / 2;
      const halfHeight = 12;
      const outside =
        marker.centerX + halfWidth <= obstacle.left + 0.01 ||
        marker.centerX - halfWidth >= obstacle.right - 0.01 ||
        marker.centerY + halfHeight <= obstacle.top + 0.01 ||
        marker.centerY - halfHeight >= obstacle.bottom - 0.01;
      expect(
        outside,
        `${context}: ${marker.text} at ${String(marker.centerX)},${String(marker.centerY)} must not cover the shape or anchors`,
      ).toBe(true);
    }
  }

  it("places circular join labels in side lanes outside the ring and anchor halo", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
        onSelectJoin: () => {},
      }),
    );
    expect(markup).toContain('data-marker-layout="positioned"');
    const size = figureSize(markup);
    const viewBox = viewBoxSize(markup);
    const scale = Math.min(size.width / viewBox.width, size.height / viewBox.height);
    const offsetX = (size.width - viewBox.width * scale) / 2;
    const offsetY = (size.height - viewBox.height * scale) / 2;
    const ring =
      /<circle class="reaction-schematic__product-track" cx="([0-9.]+)" cy="([0-9.]+)" r="([0-9.]+)"/u.exec(
        markup,
      );
    expect(ring, "the circular track renders").not.toBeNull();
    const cx = offsetX + Number.parseFloat(ring?.[1] ?? "") * scale;
    const cy = offsetY + Number.parseFloat(ring?.[2] ?? "") * scale;
    const radius = Number.parseFloat(ring?.[3] ?? "") * scale;
    const stroke = Number.parseFloat(
      /stroke-width:\s*([0-9.]+)/u.exec(
        ruleBody(SCHEMATIC_CSS, ".reaction-schematic__product-track"),
      )?.[1] ?? "0",
    );
    const obstacleRadius = radius + stroke / 2 + 3;
    const markers = parseMarkers(markup);
    expect(markers).toHaveLength(2);
    for (const marker of markers) {
      expect(["left", "right"]).toContain(marker.lane);
    }
    assertOutsideObstacle(
      markers,
      {
        left: cx - obstacleRadius,
        top: cy - obstacleRadius,
        right: cx + obstacleRadius,
        bottom: cy + obstacleRadius,
      },
      "circular product",
    );
  });

  it("places linear join labels above or below the track, never over its segments", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: {
          ...LINEAR_VIEW,
          joins: [
            {
              key: "junction-0",
              number: 1,
              status: "resolved",
              closure: false,
              afterKey: "part-0",
              fusionBoundary: 360,
              detail: "40 bp overlap · Tm 52 °C",
            },
            {
              key: "junction-1",
              number: 2,
              status: "pending",
              closure: false,
              afterKey: "part-1",
              fusionBoundary: 390,
              detail: "pending",
            },
          ],
        },
        testIdPrefix: "assembly",
        composition: "reaction",
        onSelectJoin: () => {},
      }),
    );
    expect(markup).toContain('data-marker-layout="positioned"');
    const size = figureSize(markup);
    const viewBox = viewBoxSize(markup);
    const scale = Math.min(size.width / viewBox.width, size.height / viewBox.height);
    const offsetX = (size.width - viewBox.width * scale) / 2;
    const offsetY = (size.height - viewBox.height * scale) / 2;
    const track =
      /<line class="reaction-schematic__product-track" x1="([0-9.]+)" y1="([0-9.]+)" x2="([0-9.]+)" y2="([0-9.]+)"/u.exec(
        markup,
      );
    expect(track, "the linear track renders").not.toBeNull();
    const stroke = Number.parseFloat(
      /stroke-width:\s*([0-9.]+)/u.exec(
        ruleBody(SCHEMATIC_CSS, ".reaction-schematic__product-track"),
      )?.[1] ?? "0",
    );
    const x1 = offsetX + Number.parseFloat(track?.[1] ?? "") * scale;
    const x2 = offsetX + Number.parseFloat(track?.[3] ?? "") * scale;
    const y = offsetY + Number.parseFloat(track?.[2] ?? "") * scale;
    const half = (stroke / 2) * scale + 3;
    const markers = parseMarkers(markup);
    expect(markers).toHaveLength(2);
    for (const marker of markers) {
      expect(["top", "bottom"]).toContain(marker.lane);
    }
    assertOutsideObstacle(
      markers,
      { left: x1, top: y - half, right: x2, bottom: y + half },
      "linear product",
    );
  });

  it("renders closure, pending and unavailable symbols identically in the dense list and positioned markers", () => {
    const statusJoins: ReactionSchematicView["joins"] = [
      {
        key: "junction-0",
        number: 1,
        status: "pending",
        closure: false,
        afterKey: "part-0",
        fusionBoundary: 100,
        detail: "pending",
      },
      {
        key: "junction-1",
        number: 2,
        status: "unavailable",
        closure: false,
        afterKey: "part-0",
        fusionBoundary: 150,
        detail: "unavailable",
      },
      {
        key: "junction-2",
        number: 3,
        status: "resolved",
        closure: true,
        afterKey: "part-0",
        fusionBoundary: 0,
        detail: "closing",
      },
    ];
    const positioned = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: { ...VIEW, joins: statusJoins },
        testIdPrefix: "assembly",
        composition: "reaction",
        onSelectJoin: () => {},
      }),
    );
    const extra = Array.from({ length: 4 }, (_, index) => ({
      key: `junction-${String(index + 3)}`,
      number: index + 4,
      status: "resolved" as const,
      closure: false,
      afterKey: "part-0",
      fusionBoundary: 200,
      detail: "extra",
    }));
    const listed = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: { ...VIEW, joins: [...statusJoins, ...extra] },
        testIdPrefix: "assembly",
        composition: "reaction",
        onSelectJoin: () => {},
      }),
    );
    expect(listed).toContain('data-marker-layout="list"');
    const extractMarker = (markup: string, key: string): string => {
      const pattern = new RegExp(
        `<button[^>]*data-testid="assembly-schematic-join-${key}"[^>]*>[\\s\\S]*?<\\/button>`,
        "u",
      );
      const match = pattern.exec(markup);
      expect(match, `marker ${key} renders as a button`).not.toBeNull();
      return match?.[0] ?? "";
    };
    const markerContract = (fragment: string): Record<string, string> => {
      const attributes = (name: string): string =>
        new RegExp(`${name}="([^"]*)"`, "u").exec(fragment)?.[1] ?? "";
      return {
        text: fragment
          .replace(/<[^>]+>/gu, " ")
          .replace(/\s+/gu, " ")
          .trim(),
        status: attributes("data-status"),
        closure: attributes("data-closure"),
        ariaLabel: attributes("aria-label"),
      };
    };
    for (const join of statusJoins) {
      const key = join.key;
      const positionedMarker = extractMarker(positioned, key);
      const listedMarker = extractMarker(listed, key);
      expect(markerContract(listedMarker)).toEqual(markerContract(positionedMarker));
    }
    expect(listed).toContain("…");
    expect(listed).toContain("×");
    expect(listed).toContain("↺");
    expect(listed).toContain("Junction 1 · pending");
    expect(listed).toContain("Junction 2 · unavailable");
    expect(listed).toContain("Junction 3 · closing join");
  });

  it("renders the contribution legend outside the reaction row at full width", () => {
    const markup = renderToStaticMarkup(
      createElement(ReactionSchematic, {
        view: VIEW,
        testIdPrefix: "assembly",
        composition: "reaction",
      }),
    );
    expect(markup).toContain('data-testid="assembly-schematic-product-contributions-legend"');
    const legendAt = markup.indexOf(
      'data-testid="assembly-schematic-product-contributions-legend"',
    );
    const reactionAt = markup.indexOf('data-testid="assembly-schematic-reaction"');
    expect(legendAt).toBeGreaterThan(reactionAt);
    const productAt = markup.indexOf('data-testid="assembly-schematic-product"');
    const productEnd = markup.indexOf("reaction-schematic__product-name", productAt);
    expect(productEnd).toBeGreaterThan(productAt);
    expect(markup.slice(productAt, productEnd)).not.toContain("reaction-schematic__product-legend");
  });
});

describe("selectedProductJunctionsFor evidence attachment", () => {
  it("keeps the shipped views-only default when no candidate key is supplied", () => {
    const junctions = selectedProductJunctionsFor({
      isTerminalHomology: true,
      product: SCIENCE_PRODUCT,
    });
    expect(junctions.map((entry) => entry.id)).toEqual(["junction-0", "junction-1"]);
    expect(junctions.every((entry) => !("evidence" in entry))).toBe(true);
    expect(junctions[0]?.overlapLength).toBe(HOM.length);
  });

  it("attaches the science's authoritative identity, status and closure per view", () => {
    const junctions = selectedProductJunctionsFor({
      isTerminalHomology: true,
      product: SCIENCE_PRODUCT,
      candidateKey: "product-choice-0",
    });
    expect(junctions.map((entry) => entry.evidence?.junctionKey)).toEqual([
      "junction-0",
      "junction-1",
    ]);
    expect(junctions.every((entry) => entry.evidence?.candidateKey === "product-choice-0")).toBe(
      true,
    );
    expect(junctions.map((entry) => entry.evidence?.status)).toEqual(["resolved", "resolved"]);
    // The closure flags are the science's own per-join facts, not a label.
    expect(junctions.map((entry) => entry.evidence?.closure)).toEqual([false, true]);
    expect(junctions.every((entry) => typeof entry.evidence?.fusionBoundary === "number")).toBe(
      true,
    );
    expect(junctions.map((entry) => entry.evidence?.compatible)).toEqual([true, true]);
    expect(
      junctions.map((entry) =>
        entry.evidence?.terminalSides.map((side) => [
          side.partName,
          side.occurrenceId,
          side.partEnd,
          side.orientation,
          side.sequence,
        ]),
      ),
    ).toEqual([
      [
        ["Vector (forward)", "part-0", "right", "+", HOM],
        ["Insert (forward)", "part-1", "left", "+", HOM],
      ],
      [
        ["Insert (forward)", "part-1", "right", "+", HOM],
        ["Vector (forward)", "part-0", "left", "+", HOM],
      ],
    ]);
  });

  it("attaches the oriented occurrence spans, keyed by the parts' occurrence identity", () => {
    const junctions = selectedProductJunctionsFor({
      isTerminalHomology: true,
      product: SCIENCE_PRODUCT,
      candidateKey: "product-choice-0",
    });
    // The sides are the oriented prepared spans, keyed by the same stable
    // contribution key the result schematic reads.
    expect(junctions.map((entry) => entry.evidence?.sides[0]?.occurrenceId)).toEqual([
      "part-0",
      "part-1",
    ]);
    expect(junctions.map((entry) => entry.evidence?.sides[1]?.occurrenceId)).toEqual([
      "part-1",
      "part-0",
    ]);
  });

  it("attaches the tagged Tm and the homology evidence by identity", () => {
    const junctions = selectedProductJunctionsFor({
      isTerminalHomology: true,
      product: SCIENCE_PRODUCT,
      candidateKey: "product-choice-0",
    });
    const firstEvidence = junctions[0]?.evidence;
    expect(firstEvidence).toBeDefined();
    expect(firstEvidence?.overlapTm).toEqual({
      kind: "model",
      celsius: expect.any(Number),
      model: expect.any(String),
    });
    expect(firstEvidence?.evidence).toEqual({
      kind: "homology",
      sequence: HOM,
      length: HOM.length,
      interval: { start: 168, end: 200, wraps: false },
    });
  });

  it("attaches nothing beyond the evidence: the views-only fields stay the shipped default", () => {
    const plain = selectedProductJunctionsFor({
      isTerminalHomology: true,
      product: SCIENCE_PRODUCT,
    });
    const attached = selectedProductJunctionsFor({
      isTerminalHomology: true,
      product: SCIENCE_PRODUCT,
      candidateKey: "product-choice-0",
    });
    expect(attached.length).toBe(plain.length);
    for (const [index, view] of plain.entries()) {
      const withEvidence = attached[index];
      expect(withEvidence).toBeDefined();
      expect(withEvidence?.id).toBe(view.id);
      expect(withEvidence?.index).toBe(view.index);
      expect(withEvidence?.position).toBe(view.position);
      expect(withEvidence?.positionLabel).toBe(view.positionLabel);
      expect(withEvidence?.overlapLength).toBe(view.overlapLength);
      expect(withEvidence?.tmCelsius).toBe(view.tmCelsius);
      expect(withEvidence?.windows).toEqual(view.windows);
    }
  });

  it("stays empty for a non-terminal-homology mode or an absent product", () => {
    expect(
      selectedProductJunctionsFor({ isTerminalHomology: false, product: SCIENCE_PRODUCT }),
    ).toEqual([]);
    expect(selectedProductJunctionsFor({ isTerminalHomology: true, product: null })).toEqual([]);
  });
});

describe("projected ready view", () => {
  const PRODUCT: AssemblyProductView = {
    residues: "ACGT".repeat(100),
    length: 400,
    topology: "circular",
    composition: [
      { part: 0, name: "Vector", orientation: "+" },
      { part: 1, name: "Insert", orientation: "+" },
    ],
    junctions: [],
    contributions: [
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 360,
        productStart: 0,
        productEnd: 360,
      },
      {
        fragment: 1,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 40,
        productStart: 360,
        productEnd: 400,
      },
    ],
  };

  it("projects the selected candidate from the composition and the one derived junction list", () => {
    const view = productSchematicView({
      product: PRODUCT,
      junctions: [junction(0), junction(1)],
    });
    expect(view).not.toBeNull();
    expect(view?.state).toBe("ready");
    expect(view?.topology).toBe("circular");
    expect(view?.productLength).toBe(400);
    expect(view?.contributions).toEqual([
      {
        key: "part-0",
        name: "Vector",
        length: 360,
        orientation: "+",
        placement: { start: 0, end: 360 },
      },
      {
        key: "part-1",
        name: "Insert",
        length: 40,
        orientation: "+",
        placement: { start: 360, end: 400 },
      },
    ]);
    // The joins are the very junctions the panel derives: same ids, no second pipeline.
    expect(view?.joins.map((join) => join.key)).toEqual(["junction-0", "junction-1"]);
    expect(view?.joins[0]?.detail).toBe("40 bp overlap · Tm 52 °C");
  });

  it("reads attachment, closure and fusion boundary from the attached evidence", () => {
    const view = productSchematicView({
      product: PRODUCT,
      junctions: [
        junction(0, {
          evidence: evidenceFixture({
            junctionKey: "junction-0",
            closure: false,
            leftOccurrence: "part-0",
            rightOccurrence: "part-1",
            fusionBoundary: 200,
          }),
        }),
        junction(1, {
          position: 0,
          positionLabel: "+0",
          evidence: evidenceFixture({
            junctionKey: "junction-1",
            closure: true,
            leftOccurrence: "part-1",
            rightOccurrence: "part-0",
            fusionBoundary: 0,
          }),
        }),
      ],
    });
    // The marker attaches after the contribution the evidence names as the
    // join's left side; nothing here parses a name or guesses an occurrence.
    expect(view?.joins.map((join) => join.afterKey)).toEqual(["part-0", "part-1"]);
    expect(view?.joins.map((join) => join.closure)).toEqual([false, true]);
    expect(view?.joins.map((join) => join.status)).toEqual(["resolved", "resolved"]);
    expect(view?.joins.map((join) => join.fusionBoundary)).toEqual([200, 0]);
  });

  it("passes truthful absence for fields the published facts do not carry", () => {
    const product: AssemblyProductView = {
      residues: PRODUCT.residues,
      length: PRODUCT.length,
      topology: PRODUCT.topology,
      composition: PRODUCT.composition,
      junctions: PRODUCT.junctions,
    };
    const view = productSchematicView({
      product,
      junctions: [junction(0, { tmCelsius: null })],
    });
    expect(view?.contributions[0]?.length).toBeNull();
    // A join with no attached evidence reports the reserved `unavailable`
    // status, an unknown closure, and no attachment, with the view's own
    // position as the fusion-boundary fallback.
    expect(view?.joins[0]).toMatchObject({
      key: "junction-0",
      status: "unavailable",
      closure: null,
      afterKey: null,
      fusionBoundary: 200,
      detail: "40 bp overlap · Tm unavailable",
    });
    expect(productSchematicView({ product: null, junctions: [] })).toBeNull();
  });

  it("drops a science-proven closing join from a linear product, keeps the unproven one", () => {
    const view = productSchematicView({
      product: { ...PRODUCT, topology: "linear" },
      junctions: [
        junction(0, {
          evidence: evidenceFixture({
            junctionKey: "junction-0",
            closure: false,
            leftOccurrence: "part-0",
            rightOccurrence: "part-1",
            fusionBoundary: 200,
          }),
        }),
        junction(1, {
          evidence: evidenceFixture({
            junctionKey: "junction-1",
            closure: true,
            leftOccurrence: "part-1",
            rightOccurrence: "part-0",
            fusionBoundary: 0,
          }),
        }),
        // No attached evidence: the closure is unproven, so the join stays and
        // renders without a closure claim instead of being dropped or kept as
        // a closing join.
        junction(2),
      ],
    });
    expect(view?.topology).toBe("linear");
    expect(view?.joins.map((join) => join.key)).toEqual(["junction-0", "junction-2"]);
    expect(view?.joins[1]?.closure).toBeNull();
    expect(view?.joins[1]?.status).toBe("unavailable");
    expect(view?.joins[1]?.afterKey).toBeNull();
  });

  it("projects the derived evidence onto the schematic in one pass", () => {
    const junctions = selectedProductJunctionsFor({
      isTerminalHomology: true,
      product: SCIENCE_PRODUCT,
      candidateKey: "product-choice-0",
    });
    const view = productSchematicView({ product: SCIENCE_PRODUCT, junctions });
    expect(view?.joins.map((join) => join.afterKey)).toEqual(["part-0", "part-1"]);
    expect(view?.joins.map((join) => join.closure)).toEqual([false, true]);
    expect(view?.joins.map((join) => join.status)).toEqual(["resolved", "resolved"]);
    expect(view?.joins.every((join) => join.fusionBoundary !== null)).toBe(true);
  });
});

describe("junction panel integration", () => {
  const PANEL_JUNCTIONS = [
    junction(0),
    junction(1, {
      position: 0,
      positionLabel: "+0",
      windows: [
        { start: 360, end: 400 },
        { start: 0, end: 40 },
      ],
    }),
  ];

  function renderPanel(schematic: ReactionSchematicView | null): string {
    return renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: PANEL_JUNCTIONS,
        productDocument: null,
        emptyReason: null,
        topology: "circular",
        productLength: 400,
        schematic,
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

  it("renders the schematic above the list without touching the shipped rows", () => {
    const markup = renderPanel(VIEW);
    expect(markup).toContain('data-testid="assembly-schematic"');
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-0"');
    expect(markup).toContain('data-testid="assembly-junctions"');
    expect(markup).toContain('data-testid="assembly-junction-0"');
    expect(markup).toContain('data-testid="assembly-junction-1"');
    expect(markup).toContain('data-testid="assembly-junction-select-0"');
    // The schematic sits above the junction rows it summarizes.
    expect(markup.indexOf('data-testid="assembly-schematic"')).toBeLessThan(
      markup.indexOf('data-testid="assembly-junction-0"'),
    );
  });

  it("opens the detail from markers: the panel's schematic markers are native buttons", () => {
    const markup = renderPanel(VIEW);
    // CU08: the panel is a schematic consumer with the explicit open handler,
    // so every marker is one native button. It keeps the marker's identity,
    // published facts and test ID, and the panel's row buttons stay the
    // selection controls: a marker is never a pressed or list state, and no
    // marker is rendered twice.
    const markers = [...markup.matchAll(/<(span|button)[^>]*reaction-schematic__join\b/gu)];
    expect(markers.length).toBe(2);
    for (const marker of markers) {
      expect(marker[1]).toBe("button");
    }
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-0"');
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-1"');
    expect(markup).toContain(
      'aria-label="J1 · Junction 1 · fusion boundary at 201 (offset 200) · 40 bp overlap · Tm 52 °C"',
    );
    expect(markup).toContain('data-status="resolved"');
    expect(markup).not.toContain("aria-pressed");
    expect(markup).toContain('data-testid="assembly-junction-select-0"');
    expect(markup).toContain('data-testid="assembly-junction-select-1"');
  });

  it("keeps the caller's empty state when there is nothing to summarize", () => {
    const markup = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [],
        productDocument: null,
        emptyReason: "choose a product first",
        topology: "circular",
        schematic: VIEW,
        selectedId: null,
        detailOpen: false,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
    expect(markup).toContain('data-testid="assembly-junctions-empty"');
    expect(markup).toContain("choose a product first");
    expect(markup).not.toContain('data-testid="assembly-schematic"');
  });

  // The regression oracle for the duplicated-end defect: a linear panel
  // composes the caller's schematic above its own coordinate-bearing
  // LinearJunctionHeader, and both surfaces used to paint the product's two
  // free ends, so the overview showed four end labels for two ends. The
  // E2E contract (test/fixtures/gibson-linear/harness.ts `freeEndLabels`)
  // counts exactly two distinct free-end labels per linear product.
  it("paints exactly one free-end pair when its linear schematic and header compose", () => {
    const markup = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [junction(0)],
        productDocument: null,
        emptyReason: null,
        topology: "linear",
        productLength: 400,
        schematic: LINEAR_VIEW,
        selectedId: null,
        detailOpen: false,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
    // The composition under test is real: the schematic, its parts and its
    // join all render, so the absence below is suppression, not a dropped
    // schematic.
    expect(markup).toContain('data-testid="assembly-schematic"');
    expect(markup).toContain('data-testid="assembly-schematic-part-part-0"');
    expect(markup).toContain('data-testid="assembly-schematic-part-part-1"');
    expect(markup).toContain('data-testid="assembly-schematic-join-junction-0"');
    // The coordinate-bearing header pair survives with its named base
    // positions and the count sentence.
    expect(markup).toContain("5′ free end · base 1");
    expect(markup).toContain("3′ free end · base 400");
    expect(markup).toContain("1 internal junction and two free ends");
    expect(markup).toContain('data-junction-count="1"');
    // Exactly one visible pair: the panel's free-end surfaces are the header's
    // container plus its two named ends. No second generic pair rides the
    // schematic the same panel composes.
    const freeEndSurfaces = [...markup.matchAll(/data-testid="([^"]*free-end[^"]*)"/gu)].map(
      (match) => match[1],
    );
    expect(freeEndSurfaces.sort()).toEqual([
      "assembly-free-end-3prime",
      "assembly-free-end-5prime",
      "assembly-free-ends",
    ]);
  });
});

describe("shared result schematic scoped CSS guards", () => {
  it("keeps the module token-only with no color literals", () => {
    expect(SCHEMATIC_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
  });

  it("keeps the graph compact and wrapping inside the caller's column", () => {
    const body = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__graph");
    expect(body).toContain("flex-wrap: wrap");
    expect(body).toContain("max-width: 100%");
    expect(body).toContain("min-width: 0");
  });

  it("keeps the separate marker strip compact and wrapping", () => {
    const body = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__markers");
    expect(body).toContain("flex-wrap: wrap");
    expect(body).toContain("max-width: 100%");
    expect(body).toContain("min-width: 0");
  });

  it("keeps the 24 px target floor on the join marker", () => {
    expect(ruleBody(SCHEMATIC_CSS, ".reaction-schematic__join")).toContain(
      "min-height: var(--og-space-9)",
    );
  });

  it("never styles a marker as a control", () => {
    expect(SCHEMATIC_CSS).not.toMatch(/button\.reaction-schematic__join/u);
    expect(SCHEMATIC_CSS).not.toMatch(/aria-pressed/u);
    expect(SCHEMATIC_CSS).not.toMatch(/cursor:\s*pointer/u);
  });

  it("wraps the dense marker list and contribution legend inside the column", () => {
    const dense = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__markers--dense");
    expect(dense).toContain("justify-content: center");
    const legend = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__product-legend");
    expect(legend).toContain("flex-wrap: wrap");
    expect(legend).toContain("max-width: 100%");
    expect(legend).toContain("min-width: 0");
    const swatch = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__legend-swatch");
    expect(swatch).toContain("var(--reaction-occurrence-color");
  });

  it("gives the product figure a full-height band box and non-scaling leaders", () => {
    const figure = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__figure");
    expect(figure).toContain("height: 100%");
    expect(figure).toContain("max-width: 176px");
    const shape = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__product-shape");
    expect(shape).toContain("height: 100%");
    const leader = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__leader");
    expect(leader).toContain("non-scaling-stroke");
  });

  it("binds retained and excluded roles to the source map accent and danger tokens", () => {
    const retained = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__role--retained");
    expect(retained).toContain("--reaction-occurrence-color");
    expect(retained).toContain("--og-color-accent");
    const excluded = ruleBody(SCHEMATIC_CSS, ".reaction-schematic__role--excluded");
    expect(excluded).toContain("--reaction-occurrence-color");
    expect(excluded).toContain("--og-color-danger");
  });

  it("compacts the Golden Gate preparation figure and keys its legend below the ring", () => {
    expect(GX_CSS).toMatch(/\.golden-gate-prep__figure\s*\{[^}]*flex-direction:\s*column;/su);
    expect(GX_CSS).toMatch(
      /\.golden-gate-prep__figure\s+\.reaction-schematic__shape-band\s*\{[^}]*height:\s*64px;/su,
    );
    expect(GX_CSS).toMatch(
      /\.golden-gate-prep__figure\s+\.reaction-schematic__product-legend\s*\{[^}]*width:\s*100%;/su,
    );
    expect(GX_CSS).toMatch(/\.golden-gate-prep__ends\s*\{[^}]*flex-direction:\s*row;/su);
    expect(GX_CSS).toMatch(
      /\.assembly-planning__map\s+\.reaction-schematic__figure\s*\{[^}]*max-width:\s*144px;/su,
    );
  });

  it("compacts the restriction Product/Fragment reaction overview to fit its lower-left cell", () => {
    expect(INSERT_CSS).toMatch(
      /\.assembly-modal\s+\.cloning-overview\s+\.reaction-schematic\s+\.reaction-schematic__shape-band\s*\{[^}]*height:\s*80px;/su,
    );
    expect(INSERT_CSS).toMatch(
      /\.assembly-modal\s+\.cloning-overview\s+\.reaction-schematic\s+\.reaction-schematic__figure\s*\{[^}]*max-width:\s*144px;/su,
    );
    expect(INSERT_CSS).toMatch(
      /\.assembly-modal\s+\.cloning-overview\s+\.reaction-schematic\s+\.reaction-schematic__product\s*\{[^}]*max-width:\s*148px;/su,
    );
  });
});
