/**
 * VF02: the three-step reference shells opt in to the approved 70/30 by 65/35
 * workspace grid and lower-right creation, while default, tabless and
 * non-three-tab shells keep the external footer.
 *
 * The unit suite has no layout engine, so this follows the repo's
 * structure-only pattern: the shell renders to static markup and the scoped
 * stylesheet is read as text for the desktop and 960x640 guards.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentProps, type JSX, type RefObject } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  WizardQuadrant,
  WizardQuadrants,
} from "../../src/renderer/src/components/wizard/WizardQuadrants";
import { WizardShell } from "../../src/renderer/src/components/wizard/WizardShell";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WIZARD_DIR = path.resolve(TEST_DIR, "../../src/renderer/src/components/wizard");
const REFERENCE_CSS = readFileSync(path.join(WIZARD_DIR, "wizard-shell-reference.css"), "utf8");
const STYLES_CSS = readFileSync(
  path.resolve(TEST_DIR, "../../src/renderer/src/styles.css"),
  "utf8",
);

type ShellProps = ComponentProps<typeof WizardShell>;

const noop = (): void => undefined;
const DIALOG_REF: RefObject<HTMLElement> = { current: null };

const STEPS = [
  { id: "vector", label: "Vector" },
  { id: "fragments", label: "Fragment" },
  { id: "product", label: "Product" },
] as const;

const TWO_STEPS = [
  { id: "fragments", label: "Fragments" },
  { id: "product", label: "Product" },
] as const;

function cell(
  quadrant: "dna" | "config" | "primers" | "validation",
  modifier: "dna" | "config" | "schematic" | "readiness",
  testId: string,
  content: string,
): JSX.Element {
  return createElement(WizardQuadrant, {
    key: quadrant,
    quadrant,
    modifier,
    testId,
    children: content,
  });
}

function quadrants(
  testId: string,
  extra?: JSX.Element,
  layout: "vector" | "fragments" | "product" = "vector",
): JSX.Element {
  return createElement(WizardQuadrants, {
    testId,
    layout,
    children: [
      cell("dna", "dna", `${testId}-dna`, "map"),
      cell("config", "config", `${testId}-config`, "settings"),
      cell("primers", "schematic", `${testId}-schematic`, "schematic"),
      cell("validation", "readiness", `${testId}-readiness`, "readiness"),
      ...(extra === undefined ? [] : [extra]),
    ],
  });
}

interface ShellOptions {
  readonly footer?: JSX.Element;
  readonly steps?: readonly { readonly id: string; readonly label: string }[];
  readonly className?: string;
  readonly lowerRightCreation?: boolean;
  readonly children?: JSX.Element;
  readonly activeStep?: string;
}

function renderShell(options: ShellOptions = {}): string {
  const steps = options.steps ?? STEPS;
  const tabbed = steps.length > 0;
  const common = {
    title: "Gibson Assembly / Insert Fragment",
    dialogRef: DIALOG_REF,
    onClose: noop,
    className: options.className ?? "assembly-modal",
    hint: createElement("p", null, "One sentence of mode copy."),
    footer: options.footer ?? footerSlot(),
    children: options.children ?? quadrants("assembly-quad-vector"),
    ...(options.lowerRightCreation === undefined
      ? {}
      : { lowerRightCreation: options.lowerRightCreation }),
  };
  const props: ShellProps = tabbed
    ? {
        ...common,
        steps,
        activeStep: options.activeStep ?? "vector",
        onStepSelect: noop,
      }
    : common;
  return renderToStaticMarkup(createElement(WizardShell, props));
}

function footerSlot(): JSX.Element {
  return createElement(
    "div",
    { "data-testid": "footer-slot" },
    createElement(
      "label",
      null,
      createElement("span", null, "Product name"),
      createElement("input", { defaultValue: "Assembled.dna" }),
    ),
    createElement("button", { type: "button" }, "Cancel"),
    createElement(
      "button",
      { type: "button", "data-testid": "assembly-product-create" },
      "Assemble",
    ),
  );
}

function customFooter(): JSX.Element {
  return createElement(
    "div",
    { className: "custom-footer" },
    createElement(
      "p",
      {
        className: "modal__hint cloning-footer__reason",
        role: "status",
        "data-testid": "cloning-guidance",
      },
      "Add at least one insert fragment.",
    ),
    createElement(
      "button",
      {
        type: "button",
        className: "link-button",
        onClick: noop,
        "data-testid": "cloning-cancel",
      },
      "Cancel",
    ),
    createElement(
      "button",
      {
        type: "button",
        className: "primary-button",
        "data-testid": "cloning-product-create",
      },
      "Create product",
    ),
  );
}

function isInsideCell(markup: string, cellTestId: string, slotTestId: string): boolean {
  const cellAt = markup.indexOf(`data-testid="${cellTestId}"`);
  const slotAt = markup.indexOf(`data-testid="${slotTestId}"`);
  if (cellAt < 0 || slotAt < 0) return false;
  const cellEnd = markup.indexOf("</section>", cellAt);
  return slotAt > cellAt && slotAt < cellEnd;
}

function isExternalFooter(markup: string, cellTestId: string): boolean {
  const cellAt = markup.indexOf(`data-testid="${cellTestId}"`);
  const cellEnd = markup.indexOf("</section>", cellAt);
  const footerAt = markup.indexOf('class="modal__footer"');
  return cellAt >= 0 && cellEnd > cellAt && footerAt > cellEnd;
}

describe("VF02 three-step reference shell lower-right creation", () => {
  it("opts in through lowerRightCreation, keeps one footer in the readiness cell and preserves keyboard and disclosures", () => {
    const markup = renderShell({ lowerRightCreation: true });

    expect(markup).toMatch(/class="modal modal--wide assembly-modal assembly-modal--reference"/u);
    expect(isInsideCell(markup, "assembly-quad-vector-readiness", "footer-slot")).toBe(true);
    expect(isInsideCell(markup, "assembly-quad-vector-readiness", "assembly-product-create")).toBe(
      true,
    );
    expect(markup).toContain('class="assembly-quad__cell-content"');
    expect((markup.match(/class="modal__footer"/gu) ?? []).length).toBe(1);
    expect((markup.match(/data-testid="footer-slot"/gu) ?? []).length).toBe(1);
    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('role="tabpanel"');
    expect(markup).toContain('data-testid="assembly-tab-product"');
    expect(markup).toContain("<details");
    expect(markup).toContain("<summary>How this step works</summary>");
    expect(markup).not.toContain(">Close</button>");
  });

  it("places InsertLigationDialog's existing custom footer inside the lower-right cell once", () => {
    const markup = renderShell({ lowerRightCreation: true, footer: customFooter() });

    expect(isInsideCell(markup, "assembly-quad-vector-readiness", "cloning-guidance")).toBe(true);
    expect(isInsideCell(markup, "assembly-quad-vector-readiness", "cloning-cancel")).toBe(true);
    expect(isInsideCell(markup, "assembly-quad-vector-readiness", "cloning-product-create")).toBe(
      true,
    );
    expect((markup.match(/data-testid="cloning-product-create"/gu) ?? []).length).toBe(1);
    expect((markup.match(/class="modal__footer"/gu) ?? []).length).toBe(1);
    expect(markup).toContain(">Cancel</button>");
  });

  it("keeps the external footer when the explicit opt-in is omitted", () => {
    const markup = renderShell();

    expect(markup).not.toContain("assembly-modal--reference");
    expect(isInsideCell(markup, "assembly-quad-vector-readiness", "footer-slot")).toBe(false);
    expect(isExternalFooter(markup, "assembly-quad-vector-readiness")).toBe(true);
    expect((markup.match(/class="modal__footer"/gu) ?? []).length).toBe(1);
  });

  it("guards the opt-in on a three-step strip and keeps tabless or two-step shells external", () => {
    for (const options of [
      { lowerRightCreation: true, steps: [] },
      { lowerRightCreation: true, steps: TWO_STEPS, activeStep: "fragments" },
    ] as const) {
      const markup = renderShell({ ...options, children: quadrants("assembly-quad-other") });
      expect(markup).not.toContain("assembly-modal--reference");
      expect(isInsideCell(markup, "assembly-quad-other-readiness", "footer-slot")).toBe(false);
      expect(isExternalFooter(markup, "assembly-quad-other-readiness")).toBe(true);
      expect((markup.match(/class="modal__footer"/gu) ?? []).length).toBe(1);
    }
  });

  it("does not suppress the footer when the grid has additional direct children", () => {
    const markup = renderShell({
      lowerRightCreation: true,
      children: quadrants(
        "assembly-quad-vector",
        createElement("div", { key: "extra", "data-testid": "extra-child" }),
      ),
    });

    expect(isInsideCell(markup, "assembly-quad-vector-readiness", "footer-slot")).toBe(true);
    expect((markup.match(/data-testid="footer-slot"/gu) ?? []).length).toBe(1);
    expect(markup).toContain('data-testid="extra-child"');
  });

  it("opts in for every three-tab layout and active step with one help disclosure and footer", () => {
    for (const layout of ["vector", "fragments", "product"] as const) {
      for (const activeStep of ["vector", "fragments", "product"] as const) {
        const markup = renderShell({
          lowerRightCreation: true,
          activeStep,
          children: quadrants(`assembly-quad-${layout}`, undefined, layout),
        });
        expect(markup).toContain("assembly-modal--reference");
        expect(
          isInsideCell(markup, `assembly-quad-${layout}-readiness`, "footer-slot"),
          `${layout}/${activeStep} keeps creation in the readiness cell`,
        ).toBe(true);
        expect((markup.match(/class="modal__footer"/gu) ?? []).length).toBe(1);
        expect((markup.match(/<details class="assembly-modal__hint"/gu) ?? []).length).toBe(1);
        expect(markup).not.toContain(">Close</button>");
      }
    }
  });

  it("protects tabless shells without the opt-in and keeps the neutral panel", () => {
    const markup = renderShell({ steps: [] });

    expect(markup).not.toContain("assembly-modal--reference");
    expect(markup).not.toContain('role="tablist"');
    expect(markup).not.toContain('role="tabpanel"');
    expect(isInsideCell(markup, "assembly-quad-vector-readiness", "footer-slot")).toBe(false);
    expect(isExternalFooter(markup, "assembly-quad-vector-readiness")).toBe(true);
  });
});

describe("VF02 desktop and 960x640 stylesheet guards", () => {
  it("restores the 70/30 x 65/35 grid with a content-aware lower row above the desktop breakpoint", () => {
    expect(REFERENCE_CSS).toMatch(
      /@media \(min-width: 1100px\) \{[\s\S]*?\.assembly-modal\.assembly-modal--reference \.assembly-quad\s*\{[\s\S]*?grid-template-columns: minmax\(0, 7fr\) minmax\(0, 3fr\);\s*grid-template-rows: minmax\(0, 65fr\) minmax\(min-content, 35fr\);/u,
    );
    const rule =
      /\.assembly-modal\.assembly-modal--reference \.assembly-quad \{([^}]*)\}/u.exec(
        REFERENCE_CSS,
      )?.[1] ?? "";
    expect(rule, "the lower row grows only when its content needs more than 35%").toContain(
      "minmax(min-content, 35fr)",
    );
    expect(
      REFERENCE_CSS,
      "the pending Fragment row keeps its 30% nominal share without clipping content",
    ).toContain("grid-template-rows: minmax(0, 7fr) minmax(min-content, 3fr);");
  });

  it("scrolls readiness content above the footer so long options never overlap creation", () => {
    expect(REFERENCE_CSS).toMatch(
      /\.assembly-modal\.assembly-modal--reference\s+\.assembly-quad__cell--readiness\s+>\s+\.assembly-quad__cell-content\s*\{[\s\S]*?flex: 1 1 auto;[\s\S]*?min-height: 0;[\s\S]*?overflow: auto;/u,
    );
    expect(REFERENCE_CSS).toMatch(
      /@media \(min-width: 1100px\) \{[\s\S]*?\.assembly-modal\.assembly-modal--reference \.assembly-quad__cell--readiness\s*\{[\s\S]*?overflow: hidden;/u,
    );
  });

  it("keeps creation buttons together aligned right below full-width option rows", () => {
    expect(REFERENCE_CSS).toMatch(
      /\.assembly-modal\.assembly-modal--reference\s+\.assembly-quad__cell--readiness\s+>\s+\.modal__footer\s*\{[\s\S]*?flex-wrap: wrap;[\s\S]*?justify-content: flex-end;/u,
    );
    expect(REFERENCE_CSS).toMatch(
      /\.assembly-modal\.assembly-modal--reference\s+\.assembly-quad__cell--readiness\s+>\s+\.modal__footer\s+>\s+:not\(button\)\s*\{[\s\S]*?flex: 1 1 100%;[\s\S]*?overflow-wrap: anywhere;/u,
    );
    expect(REFERENCE_CSS).toMatch(
      /\.assembly-modal\.assembly-modal--reference\s+\.assembly-quad__cell--readiness\s+>\s+\.modal__footer\s+>\s+button\s*\{[\s\S]*?flex: 0 0 auto;/u,
    );
  });

  // Compact reachability is measured in cu11-closure-layout.spec.ts. A sticky
  // footer inside an off-screen quadrant cannot keep its controls in view.

  it("keeps the reference styles token-only", () => {
    expect(REFERENCE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
  });
});

describe("VR03 responsive main workspace stylesheet guards", () => {
  it("gives a collapsed project rail the whole workspace grid column", () => {
    expect(STYLES_CSS).toMatch(
      /\.workspace--rail-closed\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);/u,
    );
  });

  it("lets the toolbar document label shrink instead of overlaying the panel toggles", () => {
    expect(STYLES_CSS).toMatch(
      /\.toolbar__document\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?overflow:\s*hidden;[\s\S]*?text-overflow:\s*ellipsis;/u,
    );
  });

  it("keeps the compact status bar build id at full width instead of clipping it", () => {
    expect(STYLES_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.status-bar \{\s*flex-wrap: wrap;/u,
    );
    expect(STYLES_CSS).not.toMatch(
      /\.og-status-item\[data-testid="status-build"\]\s*\{[^}]*max-width:\s*22ch/u,
    );
    expect(STYLES_CSS).toMatch(
      /\.og-status-item\[data-testid="status-build"\] \.og-status-item__value \{\s*overflow: visible;\s*text-overflow: clip;\s*white-space: nowrap;/u,
    );
  });

  it("wraps compact toolbar controls and compacts view tabs instead of overlaying them", () => {
    expect(STYLES_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.toolbar \{\s*flex-wrap: wrap;/u,
    );
    expect(STYLES_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.document-area \{\s*grid-template-rows:\s*var\(--og-document-tabs-height\)\s*minmax\(var\(--og-toolbar-height\), auto\)\s*minmax\(0, 1fr\);/u,
    );
    expect(STYLES_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.workspace-pane__bar > \.og-tabstrip \{[\s\S]*?padding: 0 var\(--og-space-2\);[\s\S]*?max-width: 100%;/u,
    );
  });
});
