/**
 * GU9 wave 1: the Product workspace's pre-product planning schematic, its
 * actual topology summary and its single visible blocker/remedy.
 *
 * The unit suite has no DOM, so panels render to static markup. The new props
 * are optional and default to the shipped presentation; these tests drive the
 * supplied props directly and assert user-visible structure, not state wiring.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import type { GibsonAssemblyJunction } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import {
  VECTOR_PRIMERS_REQUIRED_CODE,
  remedyTargetHook,
  type AssemblyReadiness,
  type PreparationReadiness,
  type ReadinessRemedy,
} from "../../src/renderer/src/assembly-readiness";
import type { AssemblyProductView } from "../../src/renderer/src/assembly-model";
import {
  ProductValidationQuadrant,
  ProductsTable,
  SelectedProductPanel,
} from "../../src/renderer/src/components/assembly/product-step";
import {
  GibsonProductSummary,
  HomologyProductOptions,
  PlannedProductOverview,
  ProductPreviewQuadrant,
  type PlanningSchematic,
} from "../../src/renderer/src/components/assembly/product-previews";
import type { PartPlanOutcome } from "../../src/renderer/src/assembly-wizard-model";
import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import { ProductInspector } from "../../src/renderer/src/components/assembly/product-inspector";
import {
  GibsonReadinessPanel,
  readinessStateOf,
  type ReadinessAction,
} from "../../src/renderer/src/components/assembly/gibson-readiness";
import { sharedJunctionText } from "../../src/renderer/src/components/wizard/JunctionPanel";
import { JunctionPanelSurface } from "../../src/renderer/src/components/wizard/JunctionPanelSurface";
import { WizardFooter } from "../../src/renderer/src/components/wizard/WizardFooter";

const noop = (): void => undefined;

function junction(index: number, closure = false): GibsonAssemblyJunction {
  return {
    left: { fragment: index, orientation: 1, start: 0, end: 20 },
    right: { fragment: index + 1, orientation: 1, start: 0, end: 20 },
    sequence: "ACGT".repeat(5),
    length: 20,
    closure,
    productWindows: [{ start: 0, end: 20 }],
  };
}

function product(topology: "circular" | "linear", joins: number): AssemblyProductView {
  return {
    residues: "ACGT".repeat(20),
    length: 80,
    topology,
    // The frozen topology summary reads composition first: an empty composition
    // means "no product", so a joined fixture supplies its parts as well.
    composition: Array.from({ length: joins + 1 }, (_, index) => ({
      part: index,
      name: index === 0 ? "Vector" : `Insert ${String(index)}`,
      orientation: "+" as const,
    })),
    junctions: [],
    terminalJunctions: Array.from({ length: joins }, (_, index) =>
      junction(index, topology === "circular" && index === joins - 1),
    ),
  };
}

const planning: PlanningSchematic = {
  pieces: [
    { name: "Backbone", length: 1500, topology: "circular", role: "vector" },
    { name: "Insert A", length: 400, topology: "linear", role: "insert" },
  ],
  joins: [
    { left: "Backbone", right: "Insert A", label: "requested 40 bp homology", verified: false },
  ],
  freeEnds: ["Insert A 3′ end"],
  intention: "circular",
};

function renderPreview(value?: PlanningSchematic): string {
  return renderToStaticMarkup(
    createElement(ProductPreviewQuadrant, {
      selectedProduct: null,
      junctions: [],
      onSelectionChange: () => {},
      ...(value === undefined ? {} : { planning: value }),
    }),
  );
}

/** The lower-left planned assembly overview, the plan's own presentation. */
function renderPlan(value: PlanningSchematic): string {
  return renderToStaticMarkup(createElement(PlannedProductOverview, { planning: value }));
}

function preparation(): PreparationReadiness {
  return {
    sourceDocumentId: "vector",
    sourceRevision: 1,
    topology: "circular",
    removed: null,
    retainedLength: 1500,
    requiresPcr: true,
    primerDesign: null,
    amplicon: null,
    ampliconIdentity: "missing",
    overlaps: [],
  };
}

function blockedReadiness(): AssemblyReadiness {
  const reason: ReadinessRemedy = {
    code: VECTOR_PRIMERS_REQUIRED_CODE,
    message: "The vector backbone is opened by PCR, but no vector primer pair is designed",
    tab: "vector",
    nextAction: "Design the required vector and template PCR primers",
    target: null,
  };
  return { phase: "blocked", preparation: preparation(), reason };
}

function renderValidation(
  overrides: Partial<Parameters<typeof ProductValidationQuadrant>[0]> = {},
): string {
  return renderToStaticMarkup(
    createElement(ProductValidationQuadrant, {
      outcome: null,
      planError: null,
      running: false,
      rows: [],
      label: "Gibson Assembly",
      selectedIndex: null,
      selectedProduct: null,
      isGoldenGate: false,
      isTerminalHomology: true,
      historyNodeName: "GIBSON ASSEMBLY",
      enzyme: "",
      operationName: "gibson-assembly",
      createError: null,
      onChoose: noop,
      readiness: blockedReadiness(),
      ...overrides,
    }),
  );
}

/** True when the element with `testId` sits inside a `<details>` disclosure. */
function insideDetails(html: string, testId: string): boolean {
  const at = html.indexOf(`data-testid="${testId}"`);
  if (at < 0) return false;
  const open = html.lastIndexOf("<details", at);
  const close = html.lastIndexOf("</details>", at);
  return open > close;
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("pre-product planning schematic", () => {
  it("labels supplied pieces, joins and free ends without drawing a product map", () => {
    const html = renderPlan(planning);

    expect(html).toContain('data-testid="assembly-product-planning"');
    expect(html).toContain("Assembly overview");
    expect(html).toContain("not a finished product map");
    expect(html).toContain("Backbone");
    expect(html).toContain("Insert A");
    expect(html).toContain("requested 40 bp homology");
    expect(html).toContain("Insert A 3′ end");
    expect(html).toContain('data-testid="assembly-planning-piece-0"');
    expect(html).toContain('data-testid="assembly-planning-join-0"');
    expect(html).toContain('data-testid="assembly-planning-free-end-0"');
    // No finished map and no fabricated product sequence before one exists.
    expect(html).not.toContain('data-testid="assembly-product-inspector"');
    expect(html).not.toContain('data-testid="assembly-product-sequence"');
  });

  it("never claims a published placement or product coordinate for the plan", () => {
    const html = renderPlan(planning);
    expect(html).toContain('data-placement="lengths"');
    expect(html).not.toContain('data-placement="published"');
    expect(html).not.toMatch(/data-start=/u);
    expect(html).not.toMatch(/data-end=/u);
    expect(html).not.toMatch(/product (?:1500|1900)/u);
    // The planned pieces and joins still name their declared lengths and labels.
    expect(html).toContain("Backbone");
    expect(html).toContain("Insert A");
    expect(html).toContain("1,500");
  });

  it("keeps the map cell truthful about the absent product, not the plan", () => {
    const html = renderPreview(planning);

    // The upper-left names the absent product and draws no plan or map; the
    // planned assembly is the lower-left overview, rendered by its own owner.
    expect(html).toContain('data-testid="assembly-product-pending-placeholder"');
    expect(html).toContain('data-testid="assembly-product-pending-heading"');
    expect(html).toContain('data-testid="assembly-product-pending-status"');
    expect(html).not.toContain('data-testid="assembly-product-planning"');
    expect(html).not.toContain('data-testid="assembly-planning-piece-0"');
    expect(html).not.toContain('data-testid="assembly-product-inspector"');
    expect(html).not.toContain('data-testid="assembly-product-sequence"');
  });

  it("keeps the shipped idle hint when no planning data is supplied", () => {
    const html = renderPreview();
    expect(html).toContain('data-testid="assembly-product-preview-idle"');
    expect(html).not.toContain('data-testid="assembly-product-planning"');
  });
});

describe("actual topology summary", () => {
  it("shows the verified-join summary beside the unchanged length line", () => {
    const html = renderToStaticMarkup(
      createElement(SelectedProductPanel, {
        product: product("circular", 3),
        isGoldenGate: false,
        isTerminalHomology: true,
        historyNodeName: "GIBSON ASSEMBLY",
        createError: null,
      }),
    );
    expect(html).toContain('data-testid="assembly-product-topology-summary"');
    expect(html).toContain("Circular · 3 verified joins");
    // The shipped length line stays byte-identical for existing callers.
    expect(html).toContain('data-testid="assembly-product-length"');
    expect(html).toContain("80 bp · circular");
  });

  it("counts two free ends for a line and the singular join for one circle", () => {
    const linear = renderToStaticMarkup(
      createElement(SelectedProductPanel, {
        product: product("linear", 2),
        isGoldenGate: false,
        isTerminalHomology: true,
        historyNodeName: "GIBSON ASSEMBLY",
        createError: null,
      }),
    );
    expect(linear).toContain("Linear · 2 free ends");
    const single = renderToStaticMarkup(
      createElement(SelectedProductPanel, {
        product: product("circular", 1),
        isGoldenGate: false,
        isTerminalHomology: true,
        historyNodeName: "GIBSON ASSEMBLY",
        createError: null,
      }),
    );
    expect(single).toContain("Circular · 1 verified join");
  });
});

describe("one blocker and one remedy", () => {
  it("renders exactly one focusable remedy for a wired Product action", () => {
    const html = renderValidation({
      readinessAction: {
        code: VECTOR_PRIMERS_REQUIRED_CODE,
        label: "Design PCR primers",
        busy: false,
        disabled: false,
        onSelect: noop,
      },
    });
    expect(occurrences(html, "data-remedy-target=")).toBe(1);
    expect(html).toContain('data-testid="assembly-readiness-product-action"');
    expect(html).toContain("Design PCR primers");
  });

  it("keeps raw codes and repeated guidance behind a details disclosure", () => {
    const html = renderValidation({
      readinessAction: {
        code: VECTOR_PRIMERS_REQUIRED_CODE,
        label: "Design PCR primers",
        busy: false,
        disabled: false,
        onSelect: noop,
      },
    });
    expect(insideDetails(html, "assembly-readiness-product-code")).toBe(true);
    expect(insideDetails(html, "assembly-readiness-product-next")).toBe(true);
    // The blocker sentence and the remedy stay visible.
    expect(html).toContain("no vector primer pair is designed");
  });
});

describe("CU11 compact inspector prose", () => {
  it("drops the State line when the headline already names Ready", () => {
    const html = renderToStaticMarkup(
      createElement(GibsonReadinessPanel, {
        readiness: { phase: "ready", preparation: preparation() },
        testId: "cu11-ready",
      }),
    );
    expect(html).toContain("Ready");
    expect(html).not.toContain('data-testid="cu11-ready-state"');
  });

  it("keeps the classified state line when it adds information", () => {
    const html = renderToStaticMarkup(
      createElement(GibsonReadinessPanel, {
        readiness: blockedReadiness(),
        testId: "cu11-blocked",
      }),
    );
    // The headline says Blocked; "PCR primers required" is the distinct state.
    expect(html).toContain('data-testid="cu11-blocked-state"');
    expect(html).toContain("PCR primers required");
  });

  it("places the designed minimum and closing intent behind one disclosure", () => {
    const html = renderToStaticMarkup(
      createElement(HomologyProductOptions, {
        overlapText: "20",
        overlapValid: true,
        productTopology: "circular",
        onOverlapText: noop,
        designedOverlapMinimum: 40,
      }),
    );
    expect(insideDetails(html, "assembly-overlap-derived-minimum")).toBe(true);
    expect(insideDetails(html, "assembly-homology-intent")).toBe(true);
    // The disclosure still states the exact designed minimum.
    expect(html).toContain("Derived minimum from the designed overlaps: 40 bp");
  });
});

describe("detection threshold disclosure", () => {
  it("labels the editable field for direct fragments and hides it behind Advanced", () => {
    const html = renderToStaticMarkup(
      createElement(HomologyProductOptions, {
        overlapText: "20",
        overlapValid: true,
        productTopology: "circular",
        onOverlapText: noop,
      }),
    );
    expect(html).toContain("<summary>Advanced detection threshold</summary>");
    expect(html).toContain("Detection threshold (direct fragments)");
    expect(insideDetails(html, "assembly-overlap")).toBe(true);
    expect(html).toContain('value="20"');
  });

  it("shows the designed minimum read-only when supplied", () => {
    const html = renderToStaticMarkup(
      createElement(HomologyProductOptions, {
        overlapText: "20",
        overlapValid: true,
        productTopology: "circular",
        onOverlapText: noop,
        designedOverlapMinimum: 25,
      }),
    );
    expect(html).toContain('data-testid="assembly-overlap-derived-minimum"');
    expect(html).toContain("Derived minimum from the designed overlaps: 25 bp");
    expect(html).not.toContain('data-testid="assembly-overlap"');
    expect(html).not.toContain("Detection threshold (direct fragments)");
  });
});

describe("remedy focus anchors", () => {
  it("anchors the product list on the selector the coordinator queries", () => {
    const html = renderToStaticMarkup(
      createElement(ProductsTable, {
        outcome: {
          ok: true,
          mode: "gibson",
          products: [product("circular", 1)],
          warnings: [],
        },
        selectedIndex: 0,
        label: "Gibson",
        operationName: "gibson assembly",
        onChoose: noop,
      }),
    );
    const hook = remedyTargetHook({ kind: "product-list" });
    expect(hook).toBe("product-list");
    expect(html).toContain(`data-remedy-focus="${String(hook)}"`);
    // A div only receives programmatic focus with a tab stop.
    expect(html).toContain('tabindex="-1"');
  });

  it("anchors the insert PCR-pair action on the Product step's button", () => {
    const failedVector: PartPlanOutcome = {
      ok: false,
      code: "assembly.wizard.empty-vector",
      message: "No vector",
    };
    const html = renderToStaticMarkup(
      createElement(GibsonProductSummary, {
        primerNotice: null,
        onChoosePrimers: noop,
        vectorFree: false,
        vectorPlan: failedVector,
        rows: [],
        planned: [],
        callouts: [],
      }),
    );
    expect(html).toContain('data-testid="assembly-gibson-choose-primers"');
    expect(html).toContain('data-remedy-focus="primer-design:fragment"');
  });
});

/* ------------------------------------------------------------------------- *
 * GX9 Lane C: graphical plan, canonical inspection, one readiness status and
 * an exact footer output list. Kept in this already-registered renderer test
 * module because the shared desktop tsconfigs list test files explicitly.
 * ------------------------------------------------------------------------- */

/** The markup of the balanced element carrying `testId`, including children. */
function gxByTestId(html: string, testId: string): string {
  const at = html.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  const open = html.lastIndexOf("<", at);
  const tagName = /^<([a-z0-9]+)/iu.exec(html.slice(open))?.[1];
  if (tagName === undefined) throw new Error(`unreadable ${testId}`);
  if (["input", "br", "hr", "img", "meta", "link"].includes(tagName)) {
    return html.slice(open, html.indexOf(">", at) + 1);
  }
  const tag = new RegExp(`</?${tagName}\\b[^>]*>`, "giu");
  tag.lastIndex = open;
  let depth = 0;
  for (let match = tag.exec(html); match !== null; match = tag.exec(html)) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(open, match.index + match[0].length);
  }
  throw new Error(`unbalanced ${testId}`);
}

describe("GX9 pre-product assembly plan", () => {
  const oriented: PlanningSchematic = {
    pieces: [
      {
        name: "Backbone",
        length: 1500,
        topology: "circular",
        role: "vector",
        orientation: "+",
        preparation: "PCR-opened",
      },
      {
        name: "Insert A",
        length: 400,
        topology: "linear",
        role: "insert",
        orientation: "-",
        preparation: "direct",
      },
    ],
    joins: [
      { left: "Backbone", right: "Insert A", label: "requested 40 bp homology", verified: false },
    ],
    freeEnds: ["Insert A 3′ end"],
    intention: "circular",
  };

  it("gx-C-product-plan-draws-oriented-part-bars-and-ordered-joins", () => {
    const html = renderPlan(oriented);

    expect(html).toContain('data-testid="assembly-planning-map"');
    expect(gxByTestId(html, "assembly-planning-piece-0")).toContain('data-orientation="+"');
    expect(gxByTestId(html, "assembly-planning-piece-1")).toContain('data-orientation="-"');
    expect(html).toContain("forward →");
    expect(html).toContain("← reverse complement");
    expect(html).toContain("PCR-opened");
    expect(html).toContain("direct");
    expect(html).toContain('data-testid="assembly-planning-arrow-1"');
    expect(html).toContain('data-testid="assembly-planning-closing-join"');
    expect(html).toContain("not a verified join");
    expect(gxByTestId(html, "assembly-planning-join-0")).toContain("requested 40 bp homology");
    expect(html).not.toContain('data-testid="assembly-product-inspector"');
  });

  it("gx-C-product-plan-drops-the-free-ends-heading-when-none-are-reported", () => {
    const html = renderPlan({ ...oriented, freeEnds: [], intention: "linear" });

    expect(html).not.toContain("Free ends");
    expect(html).not.toContain('data-testid="assembly-planning-free-end-0"');
    expect(html).not.toContain('data-testid="assembly-planning-closing-join"');
    expect(html).toContain('data-testid="assembly-planning-map"');
  });
});

describe("GX9 canonical product inspection", () => {
  const payload = {
    name: "Inspected product",
    molecule: "dna" as const,
    topology: "linear" as const,
    residues: "ACGT".repeat(30),
    features: [],
    primers: [],
  };

  it("gx-C-product-inspector-states-coding-context-unavailable-without-a-claim", () => {
    const html = renderToStaticMarkup(
      createElement(ProductInspector, {
        payload,
        junctions: [],
        initialTab: "sequence",
        selection: null,
        onSelectionChange: () => {},
      }),
    );
    expect(gxByTestId(html, "assembly-product-inspector-cds-context")).toContain(
      "Coding context unavailable",
    );

    const supplied = renderToStaticMarkup(
      createElement(ProductInspector, {
        payload,
        junctions: [],
        initialTab: "sequence",
        selection: null,
        onSelectionChange: () => {},
        cdsContext: "In frame at this junction, phase 0, supplied by the science projection.",
      }),
    );
    expect(gxByTestId(supplied, "assembly-product-inspector-cds-context")).toContain(
      "supplied by the science projection",
    );
  });

  it("gx-C-product-inspector-keeps-instructional-prose-behind-one-disclosure", () => {
    // CU11 density: each inspector tab keeps its state and counts visible but
    // folds the permanent "how to read this view" prose behind the same one
    // Details disclosure pattern the Map caption uses. No fact is removed and
    // the disclosure stays keyboard-accessible.
    const sequence = renderToStaticMarkup(
      createElement(ProductInspector, {
        payload,
        junctions: [],
        initialTab: "sequence",
        selection: null,
        onSelectionChange: () => {},
      }),
    );
    expect(insideDetails(sequence, "assembly-product-inspector-notes-sequence")).toBe(true);
    expect(gxByTestId(sequence, "assembly-product-inspector-notes-sequence")).toContain(
      "choosing a row marks its span here",
    );
    // The payload count stays visible above the disclosure.
    expect(sequence).toContain("120 bases as stored in the create payload.");

    const enzymes = renderToStaticMarkup(
      createElement(ProductInspector, {
        payload,
        junctions: [],
        initialTab: "enzymes",
        selection: null,
        onSelectionChange: () => {},
      }),
    );
    expect(insideDetails(enzymes, "assembly-product-inspector-notes-enzymes")).toBe(true);
    expect(gxByTestId(enzymes, "assembly-product-inspector-notes-enzymes")).toContain(
      "Positions are 1-based; the cut is the top-strand nick.",
    );

    const primers = renderToStaticMarkup(
      createElement(ProductInspector, {
        payload,
        junctions: [],
        initialTab: "primers",
        selection: null,
        onSelectionChange: () => {},
      }),
    );
    expect(insideDetails(primers, "assembly-product-inspector-notes-primers")).toBe(true);

    const provenance = renderToStaticMarkup(
      createElement(ProductInspector, {
        payload,
        junctions: [],
        initialTab: "provenance",
        selection: null,
        onSelectionChange: () => {},
      }),
    );
    expect(insideDetails(provenance, "assembly-product-inspector-notes-provenance")).toBe(true);
  });

  it("gx-C-product-map-says-topology-is-verified-and-display-is-view-only", () => {
    const html = renderToStaticMarkup(
      createElement(ProductInspector, {
        payload,
        junctions: [],
        initialTab: "provenance",
        selection: null,
        onSelectionChange: () => {},
      }),
    );
    expect(gxByTestId(html, "assembly-product-inspector-topology-source")).toContain(
      "verified joins",
    );
    expect(html).toContain("view-only");
  });

  it("gx-C-product-junction-shows-shared-sequence-length-tm-and-position", () => {
    const junction: GibsonProductJunction = {
      id: "junction-1",
      index: 0,
      position: 20,
      positionLabel: "at 21",
      overlapLength: 20,
      tmCelsius: 52.4,
      overlap: "ACGT".repeat(5),
      leftLabel: "Vector",
      rightLabel: "Insert A",
      windows: [{ start: 0, end: 20 }],
      sequence: "",
    };
    const facts = sharedJunctionText(junction);
    expect(facts).toContain(junction.overlap);
    expect(facts).toContain("20 bp");
    expect(facts).toContain("Tm 52 °C");
    expect(facts).toContain("product position 21");

    const document = moleculeDocumentFromDraft({
      documentId: "product",
      name: "Product",
      molecule: "dna",
      topology: "linear",
      residues: "ACGT".repeat(60),
      features: [],
      primers: [],
    });
    // The shared/Tm/position facts and the coding-context note render in the
    // detail view, which is opened in place over the existing detail (CU08).
    const html = renderToStaticMarkup(
      createElement(JunctionPanelSurface, {
        junctions: [junction],
        topology: "linear",
        productDocument: document,
        productLength: 240,
        testIdPrefix: "assembly",
        heading: null,
        cdsContext: null,
        schematic: null,
        selectedId: junction.id,
        detailOpen: true,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
    expect(gxByTestId(html, "assembly-junction-shared-0")).toBe(
      `<p class="assembly-wizard__facts" data-testid="assembly-junction-shared-0">${facts}</p>`,
    );
    expect(gxByTestId(html, "assembly-junction-cds-0")).toContain("Coding context unavailable");
  });
});

describe("GX9 one readiness status and exact footer output", () => {
  const BLOCKED_MESSAGE =
    "The vector backbone is opened by PCR, but no vector primer pair is designed";

  function readinessWithCode(code: string): AssemblyReadiness {
    const reason: ReadinessRemedy = {
      code,
      message: BLOCKED_MESSAGE,
      tab: "vector",
      nextAction: "Design the required vector and template PCR primers",
      target: null,
    };
    return { phase: "blocked", preparation: preparation(), reason };
  }

  it("gx-C-readiness-keeps-distinct-states-with-one-message-and-one-remedy", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["assembly.wizard.vector-source-missing", "missing-source"],
      ["assembly.pcr.preparation-required", "preparation-needed"],
      ["assembly.wizard.primers-required", "primers-required"],
      ["assembly.wizard.stale-design", "changed-stale"],
      ["assembly.gibson.feature-remap-unsupported", "unsupported"],
      ["assembly.gibson.no-join", "no-candidate"],
      ["assembly.product.choice-required", "multiple-candidates"],
    ];
    for (const [code, expected] of cases) {
      expect(readinessStateOf(readinessWithCode(code)), code).toBe(expected);
    }
    expect(readinessStateOf({ phase: "ready", preparation: preparation() })).toBe("ready");
    const calculating: AssemblyReadiness = {
      phase: "calculating",
      preparation: preparation(),
      reason: {
        code: "assembly.wizard.calculating",
        message: "The current assembly plan is still being validated",
        tab: "product",
        nextAction: "Wait for the product calculation to finish",
        target: null,
      },
    };
    expect(readinessStateOf(calculating)).toBe("calculating");

    const action: ReadinessAction = {
      code: VECTOR_PRIMERS_REQUIRED_CODE,
      label: "Design PCR primers",
      busy: false,
      disabled: false,
      onSelect: noop,
    };
    const html = renderToStaticMarkup(
      createElement(GibsonReadinessPanel, {
        readiness: blockedReadiness(),
        testId: "gx-state",
        currentTab: "product",
        action,
      }),
    );
    expect(html).toContain('data-state="primers-required"');
    expect(gxByTestId(html, "gx-state-state")).toContain("PCR primers required");
    expect(occurrences(html, BLOCKED_MESSAGE)).toBe(1);
    expect(occurrences(html, "data-remedy-target=")).toBe(1);
  });

  it("gx-C-footer-shows-no-duplicate-diagnostic-and-the-exact-output-list", () => {
    const message = "Fragment 2 needs PCR primers";
    const html = renderToStaticMarkup(
      createElement(WizardFooter, {
        productName: "Built product",
        onProductNameChange: noop,
        blocked: { code: "assembly.wizard.primers-required", message },
        createDisabled: true,
        onCreate: noop,
        outputFiles: ["vector_pcr.dna", "insert_2_pcr.dna"],
        keepOpen: { checked: false, onChange: noop },
      }),
    );

    expect(html).not.toContain(message);
    expect(insideDetails(html, "assembly-assemble-reason-code")).toBe(true);
    expect(gxByTestId(html, "assembly-output-files")).toBe(
      '<ul class="assembly-footer__outputs" data-testid="assembly-output-files"><li data-testid="assembly-output-file-0">vector_pcr.dna</li><li data-testid="assembly-output-file-1">insert_2_pcr.dna</li></ul>',
    );
    expect(gxByTestId(html, "assembly-keep-open")).toContain('type="checkbox"');
    expect(gxByTestId(html, "assembly-product-create")).toContain("disabled");
  });
});
