/**
 * CU11 narrow visual remediation: the footer Cancel, the dark disabled-Assemble
 * cue and the dark read-only sequence contrast.
 *
 * The unit suite has no DOM or layout engine, so this follows the repo's
 * structure-only pattern: the footer renders to static markup and the two
 * authored stylesheets are read as text. Each assertion pins the user-visible
 * contract the independent review named — a native Cancel that is not a second
 * create path, a disabled Assemble that is distinguishable in the dark theme
 * without touching the light dim, and sequence bases that actually clear AA
 * contrast on the dark canvas (computed from the resolved token values, not
 * from axe, which does not read the fork's SVG bases). Browser-computed layout
 * and the exact-document-count integration rerun stay with the publisher.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WizardFooter } from "../../src/renderer/src/components/wizard/WizardFooter";
import { contrastRatio, tokenValue } from "../../../../packages/ui/src/tokens";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(TEST_DIR, "../..");
const RENDERER_DIR = path.join(APP_ROOT, "src/renderer/src");
const STYLES_CSS = readFileSync(path.join(RENDERER_DIR, "styles.css"), "utf8");
const VISUALIZATIONS_CSS = readFileSync(path.join(RENDERER_DIR, "visualizations.css"), "utf8");

const noop = (): void => undefined;

const DARK_DISABLED_SELECTOR =
  'html[data-theme="dark"] .assembly-modal .modal__footer .primary-button:disabled';
const SEQUENCE_TEXT_SELECTOR =
  'html[data-theme="dark"] .static-sequence-preview .ve-row-item-sequence text';
const FOOTER_REASON_SELECTOR = ".assembly-footer__reason";
const PRIMER_BASES_SELECTOR = 'html[data-theme="dark"] .static-sequence-preview .tg-primer-bases';
const PRIMER_BASES_SURFACE_SELECTOR = 'html[data-theme="dark"] .ove-surface .tg-primer-bases';

/** Comments explain rules; they must not satisfy or trip an assertion. */
function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, "");
}

interface ParsedRule {
  readonly selectors: readonly string[];
  readonly declarations: ReadonlyMap<string, string>;
}

/** Flat CSS rules: innermost `{...}` blocks, which is every rule asserted here. */
function parseRules(css: string): readonly ParsedRule[] {
  const rules: ParsedRule[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/gu;
  const source = withoutComments(css);
  let match = pattern.exec(source);
  while (match !== null) {
    const selectors =
      match[1]
        ?.replace(/\s+/gu, " ")
        .split(",")
        .map((selector) => selector.trim())
        .filter((selector) => selector.length > 0) ?? [];
    const declarations = new Map<string, string>();
    for (const declaration of match[2]?.matchAll(/([a-z-]+)\s*:\s*([^;]+)/gu) ?? []) {
      const property = declaration[1];
      const value = declaration[2];
      if (property !== undefined && value !== undefined) {
        declarations.set(property, value.replace(/\s+/gu, " ").trim());
      }
    }
    rules.push({ selectors, declarations });
    match = pattern.exec(source);
  }
  return rules;
}

/** The rule whose selector list carries this exact selector. */
function ruleFor(css: string, selector: string): ParsedRule {
  const rule = parseRules(css).find((candidate) => candidate.selectors.includes(selector));
  expect(rule, `no rule for ${selector}`).toBeDefined();
  return rule as ParsedRule;
}

/** True when `data-testid` sits inside the nearest preceding `<details>`. */
function insideDetails(markup: string, testId: string): boolean {
  const at = markup.indexOf(`data-testid="${testId}"`);
  if (at < 0) return false;
  const open = markup.lastIndexOf("<details", at);
  const close = markup.lastIndexOf("</details>", at);
  return open > close;
}

/** The opening tag of the element carrying `data-testid`, for attribute reads. */
function openingTag(markup: string, testId: string): string {
  const at = markup.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  const open = markup.lastIndexOf("<", at);
  const close = markup.indexOf(">", at);
  expect(close, `unterminated ${testId}`).toBeGreaterThan(open);
  return markup.slice(open, close + 1);
}

// Reason: the prop shape is inferred, so a local alias keeps the override map
// honest without importing the module-internal interface.
type FooterProps = ComponentProps<typeof WizardFooter>;

function footerMarkup(overrides: Partial<FooterProps> = {}): string {
  return renderToStaticMarkup(
    createElement(WizardFooter, {
      productName: "Gibson Assembly of GIBSON_VEC + GIBSON_INS",
      onProductNameChange: noop,
      blocked: null,
      createDisabled: false,
      onCreate: noop,
      ...overrides,
    }),
  );
}

describe("CU11 footer Cancel", () => {
  it("renders a native, keyboard-accessible Cancel beside the create action", () => {
    const markup = footerMarkup({ onCancel: noop });
    const cancel = openingTag(markup, "assembly-cancel");
    // A native button is in the tab order and fires on Enter/Space: keyboard
    // accessible by construction, and its text is the accessible name.
    expect(cancel).toContain("<button");
    expect(cancel).toContain('type="button"');
    expect(markup).toContain(">Cancel</button>");
    // The create action is untouched and still the footer's one primary action.
    expect(markup).toContain('data-testid="assembly-product-create"');
    expect(openingTag(markup, "assembly-product-create")).toContain("data-gx-primary-action");
  });

  it("keeps Cancel out of the create path, so leaving mutates no document", () => {
    const markup = footerMarkup({ onCancel: noop });
    // Cancel carries no primary-action marker and is not the create control, so
    // it cannot publish a second answer or create a document: the document count
    // is unchanged by leaving through it.
    const cancel = openingTag(markup, "assembly-cancel");
    expect(cancel).not.toContain("data-gx-primary-action");
    expect(cancel).not.toContain("assembly-product-create");
    expect(markup.match(/data-gx-primary-action/gu) ?? []).toHaveLength(1);
  });

  it("renders no Cancel when the host supplies no close handler", () => {
    // The optional prop keeps the control from becoming a dead button in a flow
    // that offers no way to leave; the assembly wizard always wires it.
    const markup = footerMarkup();
    expect(markup).not.toContain("assembly-cancel");
  });

  it("keeps the native disabled attribute on a blocked Assemble", () => {
    const markup = footerMarkup({
      blocked: { code: "assembly.wizard.primers-required", message: "primers required" },
      createDisabled: true,
      onCancel: noop,
    });
    expect(openingTag(markup, "assembly-product-create")).toContain("disabled");
  });
});

describe("CU11 dark disabled-Assemble cue", () => {
  it("scopes a dark footer rule that drops the accent for neutral tokens", () => {
    const rule = ruleFor(STYLES_CSS, DARK_DISABLED_SELECTOR);
    // The dark theme keeps `--og-opacity-disabled` at 1, so the disabled state
    // must be carried by colour, not by the opacity step alone.
    expect(rule.declarations.get("background")).toBe("var(--og-color-surface-raised)");
    expect(rule.declarations.get("border-color")).toBe("var(--og-color-border)");
    expect(rule.declarations.get("color")).toBe("var(--og-color-text-disabled)");
    // The cue is scoped to the assembly modal's footer, so no other modal
    // workflow's disabled primary action changes appearance.
    expect(DARK_DISABLED_SELECTOR).toContain(".assembly-modal");
    expect(DARK_DISABLED_SELECTOR).toContain(".modal__footer");
  });

  it("keeps the light dim and makes the dark disabled fill distinct from enabled", () => {
    // Light still dims through the opacity step: the base disabled rule is
    // unchanged, so the light theme keeps its long-standing grey-out.
    const base = ruleFor(STYLES_CSS, ".primary-button:disabled");
    expect(base.declarations.get("opacity")).toBe("var(--og-opacity-disabled)");
    // In dark the disabled fill is the neutral raised surface, a different token
    // from the enabled accent, so blocked and ready Assembles are distinguishable.
    expect(tokenValue("--og-color-surface-raised", "dark")).not.toBe(
      tokenValue("--og-color-accent", "dark"),
    );
    // The disabled label stays readable on its own fill (supplementary: disabled
    // controls are WCAG-exempt, but the chosen tokens clear the bar anyway).
    expect(
      contrastRatio(
        tokenValue("--og-color-text-disabled", "dark"),
        tokenValue("--og-color-surface-raised", "dark"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe("CU11 blocked footer message", () => {
  it("keeps the single readiness status and drops the duplicated footer sentence", () => {
    const message = "Fragment 2 needs PCR primers. Design vector primers.";
    const markup = footerMarkup({
      blocked: {
        code: "assembly.wizard.primers-required",
        message,
      },
      createDisabled: true,
      onCancel: noop,
    });
    // The readiness quadrant names the one blocker and its remedy. The footer
    // neither repeats that message nor carries the old permanent "see above"
    // sentence; both would be a second status authority.
    expect(markup).not.toContain(message);
    expect(markup).not.toContain("unavailable until the readiness status above is cleared");
    // The developer code stays available on demand, behind the existing
    // keyboard-accessible disclosure.
    expect(insideDetails(markup, "assembly-assemble-reason-code")).toBe(true);
    expect(markup).toContain("assembly.wizard.primers-required");
  });

  it("lets the blocked area wrap, so nothing is cut mid-sentence", () => {
    // The reviewed 1280x800 capture cut a nowrap reason to "...is cle" with an
    // ellipsis that never rendered. The rule now lets its content wrap; the
    // footer may grow a line instead of hiding text it exists to show.
    const rule = ruleFor(STYLES_CSS, FOOTER_REASON_SELECTOR);
    expect(rule.declarations.get("white-space")).toBeUndefined();
    expect(rule.declarations.get("text-overflow")).toBeUndefined();
    expect(rule.declarations.get("overflow")).toBeUndefined();
  });
});

describe("CU11 dark primer-highlight base contrast", () => {
  it("themes the primer base glyphs on both sequence surfaces, dark only", () => {
    // The fork draws primer bases with a black fill that is legible on the pale
    // light hatch but only ~2.6:1 on the dark theme's composited green hatch.
    // Both the Product inspector sequence and the main OVE surface take the OVE
    // text token; the primer data colour and the hatch fill stay untouched.
    for (const selector of [PRIMER_BASES_SELECTOR, PRIMER_BASES_SURFACE_SELECTOR]) {
      const rule = ruleFor(VISUALIZATIONS_CSS, selector);
      expect(rule.declarations.get("fill"), selector).toBe("var(--og-color-ove-text)");
      expect([...rule.declarations.keys()], selector).toEqual(["fill"]);
      expect(selector).toContain('html[data-theme="dark"]');
    }
  });

  it("clears AA on the reviewed composited hatch, not only on the canvas", () => {
    // The independent review sampled the dark primer band at about #346a3e
    // (the 40% green hatch over the dark canvas) with a 2.6:1 black glyph.
    // The token must clear normal-text AA on that measured band, not merely on
    // the canvas. Same fixture and theme as the CU11 remediation capture.
    const capturedHatch = "rgb(52, 106, 62)";
    expect(
      contrastRatio(tokenValue("--og-color-ove-text", "dark"), capturedHatch),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe("CU11 dark sequence base contrast", () => {
  it("themes the static sequence bases with the OVE text token, scoped and dark-only", () => {
    const rule = ruleFor(VISUALIZATIONS_CSS, SEQUENCE_TEXT_SELECTOR);
    expect(rule.declarations.get("fill")).toBe("var(--og-color-ove-text)");
    // Scoped to the static sequence preview and the dark attribute only: the
    // map preview, the light theme and every annotation/selection fill are left
    // byte-identical.
    const selector = SEQUENCE_TEXT_SELECTOR;
    expect(selector).toContain(".static-sequence-preview");
    expect(selector).toContain('html[data-theme="dark"]');
    // The fork pins the row bases (both strands) inside `.ve-row-item-sequence`,
    // so the rule themes the actual base glyphs and not every RowView text node:
    // rulers, cut-site glyphs and annotation layers keep their own fills.
    expect(selector).toContain(".ve-row-item-sequence");
    expect(selector).not.toContain(".veRowView");
    // Only the neutral text fill is restated; no stroke or background is touched.
    expect([...rule.declarations.keys()]).toEqual(["fill"]);
  });

  it("renders the bases above AA contrast on the dark canvas", () => {
    // The real rendered pair: the OVE text token on the preview canvas surface,
    // computed from the resolved dark values rather than from axe (which does
    // not read the fork's SVG bases). The pre-fix black fill measured 1.27:1.
    const ratio = contrastRatio(
      tokenValue("--og-color-ove-text", "dark"),
      tokenValue("--og-color-surface", "dark"),
    );
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
});
