/**
 * CU08: candidate-scoped navigation over the existing junction detail.
 *
 * The SSR suite has no DOM, so this file pins the rendered contract the click
 * and focus path (E2E) drives: the panel opens in the overview of already
 * displayed junctions, each row one native button; the detail opens in place
 * with a heading that can take focus and the bounded Back / Previous / Next
 * controls plus the Focus sequence action; the detail never renders a second
 * junction list; and the bounds hold for a single-junction list and the empty
 * state. Back keeps the selected ID, which the overview renders as the selected
 * row. The selection state machine itself (open, step, back, candidate
 * invalidation) lives in the shared Product-step owner's keyed selection; the
 * panel renders it and delegates, and the E2E specs drive it through native
 * controls.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DnaEnd } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import type { JunctionEvidenceProjection } from "../../src/renderer/src/assembly-contracts";
import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import { JunctionEvidenceView } from "../../src/renderer/src/components/wizard/JunctionEvidenceView";
import { JunctionPanel } from "../../src/renderer/src/components/wizard/JunctionPanel";
import { JunctionPanelSurface } from "../../src/renderer/src/components/wizard/JunctionPanelSurface";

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

/** The selection the owner holds before anything is opened. */
const NO_SELECTION = {
  selectedId: null,
  detailOpen: false,
  selectedItem: null,
  onOpenJunction: () => {},
  onBack: () => {},
  onStep: () => {},
  onSelectItem: () => {},
} as const;

/** The panel's default render: the overview, before anything is opened. */
function renderOverview(
  junctions: readonly GibsonProductJunction[],
  options: {
    readonly topology?: "circular" | "linear";
    readonly productLength?: number | null;
  } = {},
): string {
  return renderToStaticMarkup(
    createElement(JunctionPanel, {
      junctions,
      productDocument: null,
      emptyReason: "choose a product first",
      topology: options.topology ?? "circular",
      productLength: options.productLength ?? 400,
      ...NO_SELECTION,
    }),
  );
}

/** The surface with an explicit selection, as the owner holds it after an open. */
function renderSurface(
  junctions: readonly GibsonProductJunction[],
  selectedId: string | null,
  detailOpen: boolean,
  options: {
    readonly focusSequenceEnabled?: boolean;
  } = {},
): string {
  return renderToStaticMarkup(
    createElement(JunctionPanelSurface, {
      junctions,
      topology: "circular",
      productDocument: null,
      productLength: 400,
      testIdPrefix: "assembly",
      heading: null,
      cdsContext: null,
      schematic: null,
      selectedId,
      detailOpen,
      selectedItem: null,
      onOpenJunction: () => {},
      onBack: () => {},
      onStep: () => {},
      onSelectItem: () => {},
      focusSequenceEnabled: options.focusSequenceEnabled ?? false,
      onFocusSequence: () => {},
    }),
  );
}

/** One rendered `<button>` tag, so its disabled state can be read directly. */
function buttonTag(html: string, testId: string): string {
  const pattern = new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`, "u");
  const match = pattern.exec(html);
  expect(match, `no button rendered for ${testId}`).not.toBeNull();
  return match?.[0] ?? "";
}

describe("junction panel overview", () => {
  it("opens in the overview: every displayed junction, no detail, no navigation", () => {
    const html = renderOverview([junction(0), junction(1)]);

    expect(html).toContain('data-testid="assembly-junctions"');
    expect(html).toContain('data-junction-count="2"');
    expect(html).toContain('data-testid="assembly-junction-0"');
    expect(html).toContain('data-testid="assembly-junction-1"');
    expect(html).toContain('data-testid="assembly-junction-select-0"');
    expect(html).toContain('data-testid="assembly-junction-select-1"');
    // Nothing is inspected before a row or marker opens it.
    expect(html).not.toContain('data-testid="assembly-junction-detail"');
    expect(html).not.toContain('data-testid="assembly-junction-detail-heading"');
    expect(html).not.toContain('data-testid="assembly-junction-back"');
    expect(html).not.toContain('data-testid="assembly-junction-previous"');
    expect(html).not.toContain('data-testid="assembly-junction-next"');
  });

  it("renders each overview row as one native button, not a form field", () => {
    const html = renderOverview([junction(0), junction(1)]);

    // The row's selection test ID sits on one native button, so click, Enter
    // and Space are the row's only action path: no radio, no label, and no
    // hidden click target behind the button.
    expect(buttonTag(html, "assembly-junction-select-0")).toContain("assembly-junction__facts");
    expect(buttonTag(html, "assembly-junction-select-1")).toContain("assembly-junction__facts");
    expect(html).not.toContain('type="radio"');
    expect(html).not.toContain("<label");
    // The wrapper keeps the row's shipped facts and test ID.
    expect(html).toContain('data-testid="assembly-junction-0"');
    expect(html).toContain('data-selected="false"');
    expect(html).toContain('data-closing="false"');
  });

  it("exposes one compact inspect control per junction beside the overview heading", () => {
    const html = renderOverview([junction(0), junction(1), junction(2)]);

    // CU11: every displayed junction has one chip in the overview header, so
    // the last join is reachable without scrolling the summary list.
    expect(html).toContain('aria-label="Inspect a junction"');
    for (const index of [0, 1, 2]) {
      const tag = buttonTag(html, `assembly-junction-chip-${String(index)}`);
      expect(tag).toContain(
        `aria-label="J${String(index + 1)}: inspect Junction ${String(index + 1)}`,
      );
      expect(html).toMatch(
        new RegExp(
          `data-testid="assembly-junction-chip-${String(index)}"[^>]*>J${String(index + 1)}</button>`,
          "u",
        ),
      );
    }
    // A chip is a selection control, not a second facts row: the row buttons
    // and their facts stay exactly as shipped.
    expect(html).toContain('data-testid="assembly-junction-select-0"');
    expect(html).toContain('data-testid="assembly-junction-select-2"');
  });

  it("keeps a single-junction overview free of redundant chip controls", () => {
    const html = renderOverview([junction(0)]);

    expect(html).not.toContain('aria-label="Inspect a junction"');
    expect(html).not.toContain('data-testid="assembly-junction-chip-0"');
    expect(html).toContain('data-testid="assembly-junction-select-0"');
  });

  it("marks the selected junction's chip without adding a chip to the detail", () => {
    const overview = renderSurface([junction(0), junction(1)], "junction-1", false);
    expect(buttonTag(overview, "assembly-junction-chip-1")).toContain('aria-current="true"');
    expect(buttonTag(overview, "assembly-junction-chip-0")).not.toContain("aria-current");

    const detail = renderSurface([junction(0), junction(1)], "junction-1", true);
    expect(detail).not.toContain('data-testid="assembly-junction-chip-0"');
    expect(detail).not.toContain('aria-label="Inspect a junction"');
  });

  it("keeps the caller's empty state and offers no navigation for zero junctions", () => {
    const html = renderOverview([], { topology: "circular" });

    expect(html).toContain('data-testid="assembly-junctions-empty"');
    expect(html).toContain("choose a product first");
    expect(html).not.toContain('data-testid="assembly-junction-detail"');
    expect(html).not.toContain('data-testid="assembly-junction-back"');
    expect(html).not.toContain('data-testid="assembly-junction-previous"');
    expect(html).not.toContain('data-testid="assembly-junction-next"');
  });
});

describe("junction detail view", () => {
  it("names the inspected junction, carries the controls and adds no second list", () => {
    const html = renderSurface([junction(0), junction(1)], "junction-1", true);

    // The heading is the focus target: focusable programmatically, and it
    // carries the same junction identity the summary row shows.
    expect(html).toContain('data-testid="assembly-junction-detail-heading"');
    expect(html).toContain("Junction 2 at 301");
    expect(detailHeadingIsFocusable(html)).toBe(true);
    // The one detail container tracks the selected junction.
    expect(html).toContain('data-testid="assembly-junction-detail"');
    expect(html).toContain('data-junction-index="1"');
    // Back, Previous and Next are native buttons in one navigation group.
    expect(html).toContain('aria-label="Junction detail navigation"');
    expect(html).toContain(">Back</button>");
    expect(buttonTag(html, "assembly-junction-back")).not.toContain("disabled");
    // The detail replaces the overview: no summary row and no schematic are
    // rendered next to it, so there is no second junction list.
    expect(html).not.toContain('data-testid="assembly-junction-0"');
    expect(html).not.toContain('data-testid="assembly-junction-1"');
    expect(html).not.toContain('data-testid="assembly-junction-select-0"');
    expect(html).not.toContain('data-testid="assembly-schematic"');
    // With no product document the window falls back to its named absence,
    // inside the same detail view.
    expect(html).toContain('data-testid="assembly-junction-window-unavailable-1"');
  });

  it("bounds Previous and Next at the ends of a two-junction list", () => {
    const junctions = [junction(0), junction(1)];

    const atFirst = renderSurface(junctions, "junction-0", true);
    expect(buttonTag(atFirst, "assembly-junction-previous")).toContain("disabled");
    expect(buttonTag(atFirst, "assembly-junction-next")).not.toContain("disabled");

    const atLast = renderSurface(junctions, "junction-1", true);
    expect(buttonTag(atLast, "assembly-junction-next")).toContain("disabled");
    expect(buttonTag(atLast, "assembly-junction-previous")).not.toContain("disabled");
  });

  it("disables both steps for a single-junction list", () => {
    const html = renderSurface([junction(0)], "junction-0", true);

    expect(buttonTag(html, "assembly-junction-previous")).toContain("disabled");
    expect(buttonTag(html, "assembly-junction-next")).toContain("disabled");
    expect(buttonTag(html, "assembly-junction-back")).not.toContain("disabled");
  });

  it("keeps the selection in the overview when the detail is closed again", () => {
    // Back keeps the selected ID: the overview renders that row selected and
    // draws no detail, so the next open continues from the same junction.
    const html = renderSurface([junction(0), junction(1)], "junction-1", false);

    expect(html).not.toContain('data-testid="assembly-junction-detail"');
    expect(html).toContain('data-testid="assembly-junction-1"');
    expect(html).toContain('data-selected="true"');
    expect(buttonTag(html, "assembly-junction-select-1")).toContain('aria-current="true"');
    expect(buttonTag(html, "assembly-junction-select-0")).not.toContain("aria-current");
  });

  it("carries the Focus sequence action in the detail navigation group", () => {
    // CU08: the owner gates the action from published facts. Enabled, it is one
    // native button beside Back/Previous/Next; not enabled, it stays rendered
    // disabled and names the absence in its title instead of hiding.
    const enabled = renderSurface([junction(0)], "junction-0", true, {
      focusSequenceEnabled: true,
    });
    const enabledTag = buttonTag(enabled, "assembly-junction-focus-sequence");
    expect(enabledTag).not.toContain("disabled");
    expect(enabledTag).toContain("title=");
    expect(enabled).toContain(">Focus sequence</button>");
    // It lives in the same navigation group as Back/Previous/Next.
    const navIndex = enabled.indexOf('aria-label="Junction detail navigation"');
    const focusIndex = enabled.indexOf('data-testid="assembly-junction-focus-sequence"');
    expect(navIndex).toBeGreaterThanOrEqual(0);
    expect(focusIndex).toBeGreaterThan(navIndex);

    const disabled = renderSurface([junction(0)], "junction-0", true, {
      focusSequenceEnabled: false,
    });
    expect(buttonTag(disabled, "assembly-junction-focus-sequence")).toContain("disabled");
    expect(buttonTag(disabled, "assembly-junction-focus-sequence")).toContain(
      "published junction position",
    );
  });

  it("renders the controlled detail state the owner holds after an open", () => {
    // The panel no longer stores the selection: the overview render and the
    // detail render are both the owner's state, drawn through the same panel.
    const overview = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [junction(0), junction(1)],
        productDocument: null,
        emptyReason: null,
        topology: "circular",
        productLength: 400,
        ...NO_SELECTION,
      }),
    );
    expect(overview).not.toContain('data-testid="assembly-junction-detail"');

    const detail = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [junction(0), junction(1)],
        productDocument: null,
        emptyReason: null,
        topology: "circular",
        productLength: 400,
        ...NO_SELECTION,
        selectedId: "junction-1",
        detailOpen: true,
      }),
    );
    expect(detail).toContain('data-testid="assembly-junction-detail"');
    expect(detail).toContain('data-junction-index="1"');
  });

  it("carries the owner's opener request (CU09) without changing the rendered contract", () => {
    // The owner records the control that opened the detail — including the map
    // legend's action, which lives outside this panel. The panel reads it only
    // for its focus moves, so the rendered detail is exactly the one the
    // selection alone draws; the focus contract itself is the E2E spec's job.
    const html = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions: [junction(0), junction(1)],
        productDocument: null,
        emptyReason: null,
        topology: "circular",
        productLength: 400,
        ...NO_SELECTION,
        selectedId: "junction-1",
        detailOpen: true,
        openerRequest: { testid: "assembly-product-preview-junction-open-1" },
      }),
    );
    expect(html).toContain('data-testid="assembly-junction-detail"');
    expect(html).toContain('data-testid="assembly-junction-detail-heading"');
    expect(html).not.toContain("assembly-product-preview-junction-open-1");
  });
});

/** True when the detail heading carries `tabindex="-1"`. */
function detailHeadingIsFocusable(html: string): boolean {
  const pattern = /<h4[^>]*data-testid="assembly-junction-detail-heading"[^>]*>/u;
  const match = pattern.exec(html);
  return match !== null && match[0].includes('tabindex="-1"');
}

const FIVE_AATT: DnaEnd = { kind: "5'", sequence: "AATT" };
const FIVE_GATC: DnaEnd = { kind: "5'", sequence: "GATC" };
const THREE_GATC: DnaEnd = { kind: "3'", sequence: "GATC" };
const BLUNT_END: DnaEnd = { kind: "blunt", sequence: "" };

/** A literal resolved homology projection carrying oriented terminal sides. */
function homologyEvidence(
  overrides: Partial<JunctionEvidenceProjection> = {},
): JunctionEvidenceProjection {
  return {
    candidateKey: "candidate-gibson",
    junctionKey: "junction-0",
    status: "resolved",
    fusionBoundary: 100,
    closure: false,
    wraps: false,
    evidence: {
      kind: "homology",
      sequence: "GGTGCCGG",
      length: 8,
      interval: { start: 92, end: 100, wraps: false },
    },
    overlapTm: { kind: "model", celsius: 61.5, model: "SantaLucia nearest-neighbour fixture" },
    sides: [],
    terminalSides: [
      {
        occurrenceId: "occ-vector",
        partName: "pVector",
        junctionSide: "left",
        partEnd: "right",
        orientation: "+",
        sequence: "GGTGCCGG",
        physicalEnd: null,
        preparedStart: 54,
        preparedEnd: 62,
        wraps: false,
      },
      {
        occurrenceId: "occ-insert",
        partName: "Insert A",
        junctionSide: "right",
        partEnd: "left",
        orientation: "-",
        sequence: "GGTGCCGG",
        physicalEnd: null,
        preparedStart: 7,
        preparedEnd: 15,
        wraps: false,
      },
    ],
    compatible: true,
    ...overrides,
  };
}

/** A literal resolved physical-ends projection with prepared part identities. */
function physicalEvidence(
  ends: { readonly left: DnaEnd; readonly right: DnaEnd },
  overrides: Partial<JunctionEvidenceProjection> = {},
): JunctionEvidenceProjection {
  return {
    candidateKey: "candidate-restriction",
    junctionKey: "junction-0",
    status: "resolved",
    fusionBoundary: 2665,
    closure: false,
    wraps: null,
    evidence: { kind: "physical-ends", left: ends.left, right: ends.right },
    overlapTm: {
      kind: "unavailable",
      reason: "No overlap Tm is published for restriction ligation joins.",
    },
    sides: [],
    terminalSides: [
      {
        occurrenceId: "vector",
        partName: "pVector",
        junctionSide: "left",
        partEnd: "right",
        orientation: null,
        sequence: ends.left.kind === "blunt" ? "" : ends.left.sequence,
        physicalEnd: ends.left,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
      {
        occurrenceId: "insert-1",
        partName: "pInsert",
        junctionSide: "right",
        partEnd: "left",
        orientation: "-",
        sequence: ends.right.kind === "blunt" ? "" : ends.right.sequence,
        physicalEnd: ends.right,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
    ],
    compatible: true,
    ...overrides,
  };
}

function renderEvidence(evidence: JunctionEvidenceProjection | undefined): string {
  return renderToStaticMarkup(
    createElement(JunctionEvidenceView, {
      evidence,
      testIdPrefix: "assembly",
    }),
  );
}

function textContentOf(html: string, testId: string): string {
  const marker = `data-testid="${testId}"`;
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return "";
  const tagStart = html.lastIndexOf("<", markerIndex);
  const tagMatch = /^<([a-zA-Z0-9]+)/u.exec(html.slice(tagStart));
  const tagName = tagMatch?.[1] ?? "";
  const openEnd = html.indexOf(">", markerIndex);
  const tagPattern = new RegExp(`<(/?)${tagName}\\b[^>]*>`, "gu");
  tagPattern.lastIndex = openEnd + 1;
  let depth = 1;
  let closeIndex = -1;
  for (let match = tagPattern.exec(html); match !== null; match = tagPattern.exec(html)) {
    depth += match[1] === "/" ? -1 : 1;
    if (depth === 0) {
      closeIndex = match.index;
      break;
    }
  }
  const inner = html.slice(openEnd + 1, closeIndex < 0 ? html.length : closeIndex);
  return inner.replace(/<[^>]*>/gu, "");
}

function compatibilityText(html: string): string {
  return textContentOf(html, "assembly-junction-join-evidence-compatible");
}

describe("junction detail view toggle (VF06D)", () => {
  it("defaults to the Product sequence view and exposes the in-place toggle", () => {
    const html = renderSurface([junction(0), junction(1)], "junction-1", true);

    expect(html).toContain('data-testid="assembly-junction-detail"');
    expect(html).toContain('data-junction-view="product-sequence"');
    expect(html).toContain('data-testid="assembly-junction-view-tabs"');
    expect(html).toContain('aria-label="Junction detail view"');
    expect(buttonTag(html, "assembly-junction-view-product-sequence")).toContain(
      'aria-pressed="true"',
    );
    expect(html).toContain(">Product sequence</button>");
    expect(buttonTag(html, "assembly-junction-view-join-evidence")).toContain(
      'aria-pressed="false"',
    );
    expect(html).toContain(">Join evidence</button>");
    // The default view is unchanged: the window (or its named absence) renders,
    // and the evidence root is not mounted until the toggle asks for it.
    expect(html).toContain('data-testid="assembly-junction-window-unavailable-1"');
    expect(html).not.toContain('data-testid="assembly-junction-join-evidence"');
  });
});

describe("join evidence view: Gibson homology", () => {
  it("renders the shared length, tagged Tm, compatibility, oriented sides and exact sequence", () => {
    const html = renderEvidence(homologyEvidence());

    expect(html).toContain('data-testid="assembly-junction-join-evidence"');
    expect(html).toContain('data-evidence-kind="homology"');
    expect(html).toContain('data-compatible="true"');
    expect(textContentOf(html, "assembly-junction-join-evidence-summary")).toBe(
      "8 bp shared · Tm 62 °C",
    );
    expect(compatibilityText(html)).toContain("Compatible");
    expect(compatibilityText(html)).not.toContain("Compatibility unavailable");
    expect(textContentOf(html, "assembly-junction-join-evidence-side-left-end")).toContain(
      "pVector",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-left-end")).toContain(
      "right end",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-left-end")).toContain(
      "join left side",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-right-end")).toContain(
      "Insert A",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-right-end")).toContain(
      "left end",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-left-sequence")).toBe(
      "GGTGCCGG",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-right-sequence")).toBe(
      "GGTGCCGG",
    );
    // Prepared interval and orientation are carried from the oriented side facts.
    expect(html).toContain("forward (+) · prepared interval 54–62 · no wrap");
    expect(html).toContain("reverse (−) · prepared interval 7–15 · no wrap");
    expect(textContentOf(html, "assembly-junction-join-evidence-shared-sequence")).toBe("GGTGCCGG");
    expect(html).toContain("Actual shared sequence · 8 bp");
    expect(html).toContain("Model and conditions");
    expect(textContentOf(html, "assembly-junction-join-evidence-model")).toBe(
      "SantaLucia nearest-neighbour fixture",
    );
    // The shared interval is distinct from the fusion coordinate; no invented
    // product position is printed here.
    expect(html).not.toContain("position 0");
  });

  it("reports unavailable overlap Tm with its reason, never a fabricated Tm", () => {
    const html = renderEvidence(
      homologyEvidence({
        overlapTm: {
          kind: "unavailable",
          reason: "the nearest-neighbour model needs at least two A/C/G/T bases, received 1",
        },
        compatible: null,
      }),
    );

    expect(html).toContain('data-compatible="unknown"');
    expect(textContentOf(html, "assembly-junction-join-evidence-summary")).toBe(
      "8 bp shared · Tm unavailable",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-tm-reason")).toContain(
      "the nearest-neighbour model needs at least two A/C/G/T bases",
    );
    expect(html).not.toContain("°C");
    expect(compatibilityText(html)).toBe("– Compatibility unavailable");
    expect(textContentOf(html, "assembly-junction-join-evidence-model")).toBe("");
    expect(html).not.toContain("Model and conditions");
  });

  it("marks an absent terminal side sequence and missing side as explicitly unavailable", () => {
    const projection = homologyEvidence();
    const [left, right] = projection.terminalSides;
    expect(left).toBeDefined();
    expect(right).toBeDefined();
    const html = renderEvidence({
      ...projection,
      terminalSides: [
        {
          ...(left as NonNullable<typeof left>),
          sequence: null,
        },
      ],
    });

    expect(textContentOf(html, "assembly-junction-join-evidence-side-left-sequence")).toBe(
      "Terminal sequence unavailable",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-right-end")).toContain(
      "Right part unavailable",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-right-sequence")).toBe(
      "Terminal sequence unavailable",
    );
  });

  it("describes a circular closing join from closure and side names", () => {
    const html = renderEvidence(
      homologyEvidence({
        closure: true,
        wraps: true,
        fusionBoundary: 0,
        evidence: {
          kind: "homology",
          sequence: "TTGC",
          length: 4,
          interval: { start: 36, end: 2, wraps: true },
        },
      }),
    );

    expect(html).toContain('data-closure="true"');
    expect(textContentOf(html, "assembly-junction-join-evidence-closure")).toContain(
      "Circular closing join: pVector (right end) → Insert A (left end)",
    );
  });
});

describe("join evidence view: restriction physical ends", () => {
  it("renders 5-prime cohesive physical ends without homology, Tm or enzyme attribution", () => {
    const html = renderEvidence(physicalEvidence({ left: FIVE_AATT, right: FIVE_AATT }));

    expect(html).toContain('data-evidence-kind="physical-ends"');
    expect(html).toContain('data-compatible="true"');
    expect(textContentOf(html, "assembly-junction-join-evidence-chemistry")).toBe(
      "5′ cohesive ends",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-overhang")).toBe(
      "Overhang length: 4 nt",
    );
    expect(compatibilityText(html)).toBe("✓ Compatible");
    expect(textContentOf(html, "assembly-junction-join-evidence-side-left-end")).toContain(
      "pVector",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-left-end")).toContain(
      "right end",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-right-end")).toContain(
      "pInsert",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-right-end")).toContain(
      "left end",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-left-sequence")).toBe(
      "5′ overhang AATT",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-side-right-sequence")).toBe(
      "5′ overhang AATT",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-pair")).toBe(
      "Complementary 5′ overhangs · 4 nt",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-origin")).toBe(
      "Physical ends from prepared fragments",
    );
    // No homology, shared sequence, Tm or enzyme name is invented for a
    // restriction ligation join.
    expect(html).not.toContain("homology");
    expect(html).not.toContain("shared");
    expect(html).not.toContain("Tm");
    expect(html).not.toContain("°C");
    expect(html).not.toContain("EcoRI");
    expect(html).not.toContain('data-testid="assembly-junction-join-evidence-shared-sequence"');
  });

  it("labels 3-prime cohesive ends and blunt ends truthfully", () => {
    const threePrime = renderEvidence(physicalEvidence({ left: THREE_GATC, right: THREE_GATC }));
    expect(textContentOf(threePrime, "assembly-junction-join-evidence-chemistry")).toBe(
      "3′ cohesive ends",
    );
    expect(textContentOf(threePrime, "assembly-junction-join-evidence-overhang")).toBe(
      "Overhang length: 4 nt",
    );
    expect(textContentOf(threePrime, "assembly-junction-join-evidence-side-left-sequence")).toBe(
      "3′ overhang GATC",
    );
    expect(textContentOf(threePrime, "assembly-junction-join-evidence-pair")).toBe(
      "Complementary 3′ overhangs · 4 nt",
    );

    const blunt = renderEvidence(physicalEvidence({ left: BLUNT_END, right: BLUNT_END }));
    expect(textContentOf(blunt, "assembly-junction-join-evidence-chemistry")).toBe("Blunt ends");
    expect(textContentOf(blunt, "assembly-junction-join-evidence-overhang")).toBe(
      "Overhang length: none (blunt ends)",
    );
    expect(textContentOf(blunt, "assembly-junction-join-evidence-side-left-sequence")).toBe(
      "Blunt end · no overhang",
    );
    expect(textContentOf(blunt, "assembly-junction-join-evidence-side-right-sequence")).toBe(
      "Blunt end · no overhang",
    );
    expect(textContentOf(blunt, "assembly-junction-join-evidence-pair")).toContain(
      "Both prepared ends are blunt",
    );
  });

  it("uses compatible only for the compatibility badge and never infers it from ends", () => {
    const unknown = renderEvidence(
      physicalEvidence({ left: FIVE_AATT, right: FIVE_AATT }, { compatible: null }),
    );
    expect(unknown).toContain('data-compatible="unknown"');
    expect(compatibilityText(unknown)).toBe("– Compatibility unavailable");
    expect(compatibilityText(unknown)).not.toMatch(/\bCompatible\b/u);
    // The pair fact states the prepared ends only; complementarity is not
    // re-derived from their sequences when the projection carries no verdict.
    const unknownPair = textContentOf(unknown, "assembly-junction-join-evidence-pair");
    expect(unknownPair).not.toContain("Complementary");
    expect(unknownPair).toContain("left AATT ↔ right AATT");

    const rejected = renderEvidence(
      physicalEvidence({ left: FIVE_AATT, right: FIVE_GATC }, { compatible: false }),
    );
    expect(rejected).toContain('data-compatible="false"');
    expect(compatibilityText(rejected)).toBe("× Incompatible");
    expect(compatibilityText(rejected)).not.toMatch(/\bCompatible\b/u);
    const rejectedPair = textContentOf(rejected, "assembly-junction-join-evidence-pair");
    expect(rejectedPair).not.toContain("Complementary");
    expect(rejectedPair).not.toContain("reverse complements");
    expect(rejectedPair).toContain("left AATT ↔ right GATC");
  });

  it("describes a circular closing join from closure and side order without a fake position", () => {
    const html = renderEvidence(
      physicalEvidence(
        { left: THREE_GATC, right: THREE_GATC },
        { closure: true, fusionBoundary: null },
      ),
    );

    expect(html).toContain('data-closure="true"');
    expect(textContentOf(html, "assembly-junction-join-evidence-closure")).toBe(
      "Circular closing join: pVector (right end) → pInsert (left end)",
    );
    expect(html).not.toContain("position 0");
    expect(html).not.toContain("base 1");
  });
});

describe("join evidence view: pending and unavailable evidence", () => {
  it("renders explicit pending evidence without sequence, sides or a compatible badge", () => {
    const html = renderEvidence({
      candidateKey: "pending-candidate",
      junctionKey: "junction-0",
      status: "pending",
      fusionBoundary: null,
      closure: null,
      wraps: null,
      evidence: { kind: "unavailable", reason: "the join has no science result yet" },
      overlapTm: { kind: "unavailable", reason: "no science result" },
      sides: [],
      terminalSides: [],
      compatible: null,
    });

    expect(html).toContain('data-evidence-kind="pending"');
    expect(html).toContain('data-compatible="unknown"');
    expect(textContentOf(html, "assembly-junction-join-evidence-status")).toBe(
      "Join evidence pending",
    );
    expect(textContentOf(html, "assembly-junction-join-evidence-reason")).toBe(
      "the join has no science result yet",
    );
    expect(compatibilityText(html)).toBe("… Compatibility pending");
    expect(compatibilityText(html)).not.toMatch(/\bCompatible\b/u);
    expect(html).not.toContain('data-testid="assembly-junction-join-evidence-shared-sequence"');
    expect(html).not.toContain('data-testid="assembly-junction-join-evidence-side-left-sequence"');
    expect(html).not.toContain("°C");
  });

  it("renders explicit unavailable status or absent evidence without invented facts", () => {
    const absent = renderEvidence(undefined);
    expect(absent).toContain('data-evidence-kind="unavailable"');
    expect(absent).toContain('data-compatible="unknown"');
    expect(textContentOf(absent, "assembly-junction-join-evidence-status")).toBe(
      "Join evidence unavailable",
    );
    expect(textContentOf(absent, "assembly-junction-join-evidence-reason")).toBe(
      "No junction evidence was published for this join.",
    );
    expect(compatibilityText(absent)).toBe("– Compatibility unavailable");
    expect(compatibilityText(absent)).not.toMatch(/\bCompatible\b/u);
    expect(absent).not.toContain("position 0");
    expect(absent).not.toContain(
      'data-testid="assembly-junction-join-evidence-side-left-sequence"',
    );

    const unavailable = renderEvidence({
      candidateKey: "unavailable-candidate",
      junctionKey: "junction-0",
      status: "unavailable",
      fusionBoundary: null,
      closure: null,
      wraps: null,
      evidence: { kind: "unavailable", reason: "the science refused this join" },
      overlapTm: { kind: "unavailable", reason: "no science result" },
      sides: [],
      terminalSides: [],
      compatible: null,
    });
    expect(unavailable).toContain('data-evidence-kind="unavailable"');
    expect(textContentOf(unavailable, "assembly-junction-join-evidence-reason")).toBe(
      "the science refused this join",
    );
  });
});
