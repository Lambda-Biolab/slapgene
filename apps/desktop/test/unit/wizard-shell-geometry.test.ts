/**
 * CU03: the shared cloning shell's rendered structure and its authored CSS
 * guards.
 *
 * The unit suite has no layout engine, so this test follows the repo's
 * structure-only pattern: the four shell modules render to static markup and
 * the scoped stylesheet is read as text. It pins the ARIA tabs pattern (one
 * tab in the Tab sequence, roving focus, one labelled panel), the optional
 * step strip with a neutral container when there are no tabs, the quadrant
 * cells' keyboard reachability, the single create action without a duplicated
 * readiness status, and the notice shapes. The CSS guards stop the scoped
 * module from being dropped or from outranking the global compact breakpoint;
 * they assert authored declarations, not computed layout. Browser-computed
 * geometry (panel ratios, overflow, reachable actions) is the parent's
 * structural Electron capture, not this file.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentProps, type JSX, type RefObject } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WizardFooter } from "../../src/renderer/src/components/wizard/WizardFooter";
import { WizardNotice } from "../../src/renderer/src/components/wizard/WizardNotice";
import {
  WizardQuadrant,
  WizardQuadrants,
} from "../../src/renderer/src/components/wizard/WizardQuadrants";
import { CompactWorkspaceReveal } from "../../src/renderer/src/components/wizard/compact-workspace-reveal";
import { WizardShell } from "../../src/renderer/src/components/wizard/WizardShell";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WIZARD_DIR = path.resolve(TEST_DIR, "../../src/renderer/src/components/wizard");
const ASSEMBLY_DIR = path.resolve(TEST_DIR, "../../src/renderer/src/components/assembly");
const SHELL_CSS = readFileSync(path.join(WIZARD_DIR, "wizard-shell.css"), "utf8");
const PREP_CSS = readFileSync(path.join(ASSEMBLY_DIR, "assembly-prep-panel.css"), "utf8");

const noop = (): void => undefined;

/**
 * The shell's prop shapes, inferred from the exported components. The prop
 * types stay module-internal; a structural test reads them through React's
 * `ComponentProps` instead of importing internals.
 */
type ShellProps = ComponentProps<typeof WizardShell>;
type FooterProps = ComponentProps<typeof WizardFooter>;

const STEPS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "vector", label: "Vector" },
  { id: "fragments", label: "Fragment" },
  { id: "product", label: "Product" },
];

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

/** Chrome shared by both shell shapes; the step props differ. */
interface ShellChrome {
  title: string;
  dialogRef: RefObject<HTMLElement>;
  onClose: () => void;
  hint: JSX.Element;
  children: JSX.Element;
  footer: JSX.Element;
}

const SHELL_CHROME: ShellChrome = {
  title: "Gibson Assembly / Insert Fragment",
  dialogRef: { current: null },
  onClose: noop,
  hint: createElement("p", null, "One sentence of mode copy."),
  children: createElement("div", { "data-testid": "panel-content" }),
  footer: createElement("div", { "data-testid": "footer-slot" }),
};

function tabbedMarkup(): string {
  const props: ShellProps = {
    ...SHELL_CHROME,
    steps: STEPS,
    activeStep: "vector",
    onStepSelect: noop,
  };
  return renderToStaticMarkup(createElement(WizardShell, props));
}

function plainMarkup(): string {
  const props: ShellProps = { ...SHELL_CHROME };
  return renderToStaticMarkup(createElement(WizardShell, props));
}

describe("shared wizard shell structure", () => {
  it("keeps the ARIA tabs pattern: one tab stop, roving focus, labelled panel", () => {
    const markup = tabbedMarkup();
    expect(markup).toContain('role="tablist"');
    for (const step of STEPS) {
      expect(markup).toContain(`id="assembly-tab-${step.id}"`);
      expect(markup).toContain(`data-testid="assembly-tab-${step.id}"`);
    }
    expect((markup.match(/aria-selected="true"/gu) ?? []).length).toBe(1);
    const activeTag = /<button[^>]*id="assembly-tab-vector"[^>]*>/u.exec(markup);
    expect(activeTag?.[0]).toContain('tabindex="0"');
    const inactiveTag = /<button[^>]*id="assembly-tab-fragments"[^>]*>/u.exec(markup);
    expect(inactiveTag?.[0]).toContain('tabindex="-1"');
    expect(markup).toContain('role="tabpanel"');
    expect(markup).toContain('aria-labelledby="assembly-tab-vector"');
    expect(markup).toContain('data-tab="vector"');
  });

  it("renders a neutral container, never an orphan tabpanel, without steps", () => {
    const markup = plainMarkup();
    expect(markup).not.toContain('role="tablist"');
    expect(markup).not.toContain("assembly-tab-");
    expect(markup).not.toContain('role="tabpanel"');
    expect(markup).not.toContain('aria-labelledby="assembly-tab-');
    expect(markup).toContain('class="assembly-wizard__panel"');
    expect(markup).toContain('id="assembly-panel"');
    expect(markup).toContain('data-testid="panel-content"');
  });

  it("keeps the hint disclosure and the footer slot as the shell's only chrome", () => {
    const markup = tabbedMarkup();
    expect(markup).toContain('data-testid="assembly-operation"');
    expect(markup).toContain("<summary>How this step works</summary>");
    expect(markup).toContain('data-testid="footer-slot"');
    expect(markup).toContain(">Close</button>");
  });

  it("makes every quadrant cell a tab stop with its slot identity", () => {
    const markup = renderToStaticMarkup(
      createElement(WizardQuadrants, {
        testId: "assembly-quad-product",
        layout: "product",
        children: [
          createElement(WizardQuadrant, {
            quadrant: "dna",
            modifier: "dna",
            testId: "q-dna",
            children: "map",
          }),
          createElement(WizardQuadrant, {
            quadrant: "config",
            modifier: "config",
            testId: "q-config",
            children: "settings",
          }),
          createElement(WizardQuadrant, {
            quadrant: "primers",
            modifier: "schematic",
            testId: "q-primers",
            children: "schematic",
          }),
          createElement(WizardQuadrant, {
            quadrant: "validation",
            modifier: "readiness",
            testId: "q-validation",
            children: "readiness",
          }),
        ],
      }),
    );
    expect(markup).toContain('data-testid="assembly-quad-product"');
    expect(markup).toContain("assembly-quad--product");
    expect((markup.match(/tabindex="0"/gu) ?? []).length).toBe(4);
    for (const slot of ["dna", "config", "primers", "validation"] as const) {
      expect(markup).toContain(`data-quadrant="${slot}"`);
    }
    expect(markup).toContain("assembly-quad__cell--dna");
    expect(markup).toContain("assembly-quad__cell--readiness");
  });

  it("renders the footer's single create action without a second status", () => {
    const footerProps: FooterProps = {
      productName: "Assembled.dna",
      onProductNameChange: noop,
      blocked: { code: "GX_PRIMER_PAIR", message: "overlapping primers required" },
      createDisabled: true,
      onCreate: noop,
      pcrOption: {
        enabled: false,
        reason: "no PCR row can be written",
        checked: false,
        onChange: noop,
      },
      outputFiles: ["Assembled.dna"],
      keepOpen: { checked: false, onChange: noop },
    };
    const markup = renderToStaticMarkup(createElement(WizardFooter, footerProps));
    expect(markup).toContain('data-testid="assembly-product-name"');
    expect(markup).toContain('data-testid="assembly-product-create"');
    expect(markup).toContain("data-gx-primary-action");
    expect(markup).toContain('data-testid="assembly-assemble-reason"');
    expect(markup).toContain('data-testid="assembly-assemble-reason-code"');
    expect(markup).toContain("GX_PRIMER_PAIR");
    expect(markup).toContain('data-testid="assembly-save-pcr-documents"');
    expect(markup).toContain('data-testid="assembly-keep-open"');
    /* The readiness quadrant owns the status authority; the action area must
     * not carry a second live status node. */
    expect(markup).not.toContain("data-gx-status");
  });

  it("keeps the three notice shapes with their roles and code span", () => {
    const facts = renderToStaticMarkup(
      createElement(WizardNotice, { kind: "facts", testId: "n-facts", children: "facts line" }),
    );
    expect(facts).toContain('class="assembly-wizard__facts"');
    expect(facts).not.toContain("role=");
    const alert = renderToStaticMarkup(
      createElement(WizardNotice, {
        kind: "alert",
        testId: "n-alert",
        code: "GX14",
        codeTestId: "n-alert-code",
        children: "blocked",
      }),
    );
    expect(alert).toContain('role="alert"');
    expect(alert).toContain('data-testid="n-alert-code"');
    const notice = renderToStaticMarkup(
      createElement(WizardNotice, { kind: "notice", testId: "n-notice", children: "pending" }),
    );
    expect(notice).toContain('role="status"');
  });
});

describe("shared wizard shell scoped CSS guards", () => {
  it("keeps the ordinary-grid override above the global compact breakpoint", () => {
    /* The global `@media (max-width: 1099px)` rule collapses every layout to
     * one column. An unguarded descendant selector here would outrank it and
     * leave the Product tab two columns at 960x640, so the override lives
     * inside the matching min-width guard and appears exactly once. A rule
     * on the DNA cell measures the child, not the Product grid. */
    expect(SHELL_CSS).toMatch(
      /@media \(min-width: 1100px\) \{\s*\.assembly-modal \.assembly-quad--product\s*\{\s*grid-template-columns:/u,
    );
    expect((SHELL_CSS.match(/grid-template-columns\s*:/gu) ?? []).length).toBe(1);
  });

  it("keeps the authored tab-centering declaration on the strip", () => {
    expect(ruleBody(SHELL_CSS, ".assembly-modal .assembly-wizard__tabs")).toContain(
      "justify-content: safe center",
    );
  });

  it("keeps the 24 px target floor and native marker on the hint disclosure summary", () => {
    /* axe `target-size` (serious) flagged the summary inheriting the 11 px
     * hint type. The floor is the canonical token and the element stays a
     * `<summary>` with its native list-item marker; a flex display removes the
     * marker and the line height carries the vertical target instead. */
    const rule = ruleBody(SHELL_CSS, ".assembly-modal .assembly-modal__hint > summary");
    expect(rule).toContain("min-height: var(--og-space-9)");
    expect(rule).toContain("line-height: var(--og-space-9)");
    expect(rule).toContain("display: list-item");
    expect(rule).not.toMatch(/display:\s*(?:flex|grid|block)/u);
  });

  it("keeps the scoped module token-only with no color literals", () => {
    expect(SHELL_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
  });

  it("stops the wizard's linear map row from owning an inner scrollbar", () => {
    /* OVE's LinearView gives `.veRowItemWrapper` an inline reduced height and
     * `overflow: auto`; the Product map's label lanes then clipped and grew a
     * second scrollbar. The scoped rule returns the wrapper to its natural
     * height and leaves scrolling to the dialog's one surface, without
     * touching the Sequence tab's `.veRowView` scroller. */
    const rule = ruleBody(
      SHELL_CSS,
      ".assembly-modal .static-map-preview__canvas .veLinearView .veRowItemWrapper",
    );
    expect(rule).toContain("height: auto !important");
    expect(rule).toContain("overflow: visible");
    const workspaceRule = ruleBody(
      SHELL_CSS,
      ".assembly-modal .assembly-workspace__canvas .veLinearView .veRowItemWrapper",
    );
    expect(workspaceRule).toContain("height: auto !important");
    expect(workspaceRule).toContain("overflow: visible");
    expect(SHELL_CSS).not.toMatch(/\.veRowView\s*\{[^}]*overflow:\s*visible/u);
  });

  it("removes only the duplicate in-feature label on linear maps and keeps the outer labels", () => {
    /* OVE draws a linear map feature's name twice: inside the arrow and in
     * the full label row above it. Only the inner `.veRowViewFeaturesContainer`
     * copy inside the map's `.veLinearView` is hidden; the outer label container
     * keeps every identity and the Sequence view's `.veRowView` rows keep their
     * in-feature annotation text. */
    const rule = ruleBody(
      SHELL_CSS,
      ".assembly-modal .assembly-quad .veLinearView .veRowViewFeaturesContainer text.veLabelText",
    );
    expect(rule).toContain("display: none");
    expect(SHELL_CSS).not.toContain(".veRowViewLabelsContainer");
    expect(SHELL_CSS).not.toContain(".assembly-quad .veRowViewFeaturesContainer");
  });

  it("keeps the compact one-body scroll layout while trimming only excess linear-map height", () => {
    /* VF05's compact floors stay for circular maps and the one body scroll;
     * VF06C lowers the floor only for a linear map in the compact Map view so
     * the real map and selection controls remain while excess empty height is
     * removed before the stacked editor and primer workbench. */
    expect(SHELL_CSS).toContain("min-height: 192px");
    expect(SHELL_CSS).toContain("min-height: 176px !important");
    expect(SHELL_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.assembly-quad__cell--dna:has\(\s*\.assembly-workspace__canvas\[data-workspace-view="map"\]\[data-workspace-topology="linear"\]\s*\)\s*\{\s*min-height:\s*168px;/u,
    );
    expect(SHELL_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.assembly-workspace:has\(\s*\.assembly-workspace__canvas\[data-workspace-view="map"\]\[data-workspace-topology="linear"\]\s*\)\s*\{\s*min-height:\s*152px !important;/u,
    );
  });

  it("covers the background status bar with a full-height compact wizard dialog", () => {
    expect(SHELL_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.modal-backdrop \.assembly-modal \{\s*height: 100vh;/u,
    );
  });

  it("lets the compact Product map cell grow to its caption instead of clipping it behind hidden overflow", () => {
    /* The 960x640 Product map previously kept a fixed 340 px DNA cell and
     * `product-inspector__panel--map { overflow: hidden }`, which clipped the
     * linear free-end labels, junction legend and Details disclosure below the
     * map. Compact panels take their natural height; the preview stage keeps a
     * readable canvas and the single modal body scrolls any remaining length. */
    expect(SHELL_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.assembly-quad--product\s*>\s*\.assembly-quad__cell--dna:has\(\s*\.product-inspector__panel--map\s*\)\s*\{\s*min-height: 0;/u,
    );
    expect(SHELL_CSS).toMatch(
      /\.assembly-modal \.assembly-quad--product \.product-inspector:has\(\.product-inspector__panel--map\) \{\s*flex: 0 0 auto;[\s\S]*?max-height: none;/u,
    );
    expect(SHELL_CSS).toMatch(
      /\.assembly-modal \.assembly-quad--product \.product-inspector__panel--map \{\s*overflow: visible;/u,
    );
    expect(SHELL_CSS).toMatch(
      /\.assembly-modal\s+\.assembly-quad--product\s+\.product-inspector__map\s*>\s*\.assembly-preview\s+\.assembly-preview__stage\s*\{\s*flex: 0 0 236px;\s*height: 236px;/u,
    );
    expect(SHELL_CSS).not.toMatch(
      /\.assembly-quad--product \.product-inspector__panel--map \{\s*overflow: hidden;/u,
    );
  });

  it("keeps the compact Product join and readiness reveal inside the 960x640 layout", () => {
    expect(SHELL_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.assembly-modal \.modal__footer \{\s*flex-wrap: wrap;/u,
    );
    expect(SHELL_CSS).toMatch(
      /\.assembly-modal \.compact-workspace-reveal \{[\s\S]*?display: flex;[\s\S]*?flex-wrap: wrap;[\s\S]*?max-width: 100%;/u,
    );
    expect(SHELL_CSS).toMatch(
      /\.assembly-modal \.compact-workspace-reveal__button \{[\s\S]*?min-height: var\(--og-space-9\);/u,
    );
    const revealRule =
      /\.assembly-modal \.compact-workspace-reveal__button \{([^}]*)\}/u.exec(SHELL_CSS)?.[1] ?? "";
    expect(revealRule).toContain("width: auto");
    expect(revealRule).toContain("white-space: normal");
    expect(revealRule).not.toMatch(/overflow:\s*hidden/u);
  });

  it("lets the compact wizard panel take its natural content height inside the body scroller", () => {
    expect(SHELL_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.assembly-modal \.assembly-wizard__panel \{\s*isolation: isolate;[\s\S]*?flex: 0 0 auto;/u,
    );
  });

  it("keeps the compact workbench reveal off desktop and inside the compact media layout", () => {
    expect(SHELL_CSS).toMatch(
      /\.assembly-modal \.primer-workbench-reveal,\s*\.assembly-modal \.primer-workbench-back \{\s*display: none;/u,
    );
    expect(SHELL_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.assembly-modal \.primer-workbench-reveal \{[\s\S]*?display: flex;[\s\S]*?max-width: 100%;/u,
    );
    expect(SHELL_CSS).toMatch(
      /\.assembly-modal \.primer-workbench-back \{[\s\S]*?display: flex;[\s\S]*?max-width: 100%;/u,
    );
    expect(SHELL_CSS).toMatch(
      /\.assembly-modal \.primer-workbench-reveal__button,\s*\.assembly-modal \.primer-workbench-back__button \{[\s\S]*?min-height: var\(--og-space-9\);/u,
    );
    const revealRule =
      /\.assembly-modal \.primer-workbench-reveal \{([^}]*)\}/u.exec(SHELL_CSS)?.[1] ?? "";
    expect(revealRule).not.toMatch(/overflow/u);
  });
});

describe("shared wizard shell compact workspace reveal markup", () => {
  it("renders native join and readiness route buttons without a second status node", () => {
    const markup = renderToStaticMarkup(
      createElement(CompactWorkspaceReveal, {
        activeKey: "product",
        showJoins: true,
        testIdPrefix: "assembly",
      }),
    );
    expect(markup).toContain('data-testid="assembly-compact-reveal-bar"');
    expect(markup).toContain('data-testid="assembly-compact-joins-reveal"');
    expect(markup).toContain('data-testid="assembly-compact-readiness-reveal"');
    expect(markup).toContain(">Jump to reaction overview</button>");
    expect(markup).toContain(">Jump to readiness</button>");
    expect(markup).not.toContain("compact-reveal-back");
    expect(markup).not.toContain('role="status"');
    expect(markup).not.toContain("data-gx-status");
    for (const button of markup.match(/<button\b[^>]*>/gu) ?? []) {
      expect(button).toContain('type="button"');
      expect(button).toContain("compact-workspace-reveal__button");
    }
  });

  it("offers only the readiness route on non-Product steps", () => {
    const markup = renderToStaticMarkup(
      createElement(CompactWorkspaceReveal, {
        activeKey: "fragments",
        showJoins: false,
        testIdPrefix: "assembly",
      }),
    );
    expect(markup).toContain('data-testid="assembly-compact-readiness-reveal"');
    expect(markup).not.toContain("compact-joins-reveal");
  });

  it("keeps the compact reveal off the desktop static shell", () => {
    const markup = renderToStaticMarkup(
      createElement(WizardShell, {
        title: "Gibson Assembly / Insert Fragment",
        dialogRef: { current: null },
        onClose: noop,
        hint: createElement("p", null, "copy"),
        className: "assembly-modal",
        steps: STEPS,
        activeStep: "product",
        onStepSelect: noop,
        children: createElement("div", { "data-testid": "panel-content" }),
        footer: createElement("div", { "data-testid": "footer-slot" }),
      }),
    );
    expect(markup).not.toContain("compact-workspace-reveal");
  });
});

describe("Fragment row geometry CSS guards", () => {
  it("keeps the Region, Range from and Range to fields in one three-column row", () => {
    expect(PREP_CSS).toMatch(
      /\.assembly-fragment\s+\.assembly-config__section\[data-hierarchy="range"\]\s+\.assembly-range-editor\s*\{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1\.2fr\) minmax\(0, 1fr\) minmax\(0, 1fr\);/u,
    );
  });

  it("spans the range actions and error across the full row", () => {
    expect(PREP_CSS).toMatch(
      /> \.assembly-range-editor__actions,[\s\S]*?\.assembly-range-editor__error\s*\{\s*grid-column: 1 \/ -1;/u,
    );
  });

  it("keeps the Fragment row scoped so the Vector range editor is unchanged", () => {
    expect(PREP_CSS).not.toMatch(
      /\.assembly-config__section\[data-hierarchy="range"\]\s*\{\s*display: grid/u,
    );
  });
});
