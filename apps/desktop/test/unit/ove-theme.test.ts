/**
 * Contract guards for the OVE dark theme.
 *
 * The shared dark-mode contract gives OVE one job: read the six bridge tokens
 * under `html.bp3-dark` and never touch scientific colour data. Those are
 * properties of the fork's stylesheets and of the host components, and a unit
 * test can hold all of them without an Electron window. Every assertion below
 * parses the stylesheet into rules and declarations, so it fails on the
 * behaviour a reviewer cares about (a surface that stops following the theme,
 * an annotation fill that gets repainted) rather than on CSS formatting:
 *
 * - a colour rule is either scoped to `.bp3-dark` or a documented light base;
 * - the theme never arrives through `prefers-color-scheme`;
 * - a bridge token is always read with a literal fallback, so the fork's
 *   standalone harness still renders without the shell;
 * - the neutral chrome the map and sequence surfaces draw is actually themed;
 * - no rule repaints a feature, primer or part fill or its label colour;
 * - the host components read no theme state, so a switch cannot re-render them.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(TEST_DIR, "../..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const OVE_SRC = path.join(REPO_ROOT, "web/ove/packages/ove/src");
const RENDERER_SRC = path.join(APP_ROOT, "src/renderer/src");

const DARK_CSS = path.join(OVE_SRC, "Editor/darkmode.css");
const DROP_CSS = path.join(OVE_SRC, "Editor/DropHandler.css");
const ROW_CSS = path.join(OVE_SRC, "RowItem/style.css");

/** The six tokens the frozen contract reserves for OVE. */
const BRIDGE_TOKENS = [
  "--og-color-ove-surface",
  "--og-color-ove-text",
  "--og-color-ove-axis",
  "--og-color-ove-grid",
  "--og-color-ove-selection",
  "--og-color-ove-caret",
];

/**
 * Neutral chrome a dark map/sequence surface has to recolour. Each selector is
 * one visible piece of the fork's own UI: canvas, rulers, ticks, label
 * connectors, caret, selection and neutral text.
 */
const REQUIRED_SELECTORS = [
  ".bp3-dark .veEditor:not(.tg-simple-dna-view)",
  ".bp3-dark .veEditor.tg-simple-dna-view",
  ".bp3-dark .veAxisLine",
  ".bp3-dark .veAxisTick",
  ".bp3-dark .veCircularViewAxisNumber",
  ".bp3-dark .veEditor text",
  ".bp3-dark .veCircularViewMiddleOfVectorText",
  ".bp3-dark .veLabelLine",
  ".bp3-dark .veCaret",
  ".bp3-dark .veEditor .veRowViewCaret",
  ".bp3-dark .veEditor text.veCutsite",
  ".bp3-dark .veEditor .veCutsiteLabel",
  ".bp3-dark .veEditor .veLabels text.veCircularViewLabelText.black",
  ".bp3-dark .veEditor .tg-prime-direction",
  ".bp3-dark .veVectorInteractionWrapper .veSelectionLayer:not(.veCaret)",
  ".bp3-dark .veRowViewSelectionLayer",
  ".bp3-dark .ve-sequence-reverse",
];

/**
 * Rules that paint a colour outside `.bp3-dark` on purpose: the fork's own
 * light defaults and the one light cut-site colour the shell overrides. Any
 * other unscoped colour rule would leak a dark value into the light theme.
 */
const LIGHT_BASE_RULES = [
  ".alignmentViewTrackContainer",
  ".veLabelLine, .aminoAcidNumber",
  "text.veCutsite, .veCutsiteLabel",
];

/** Classes whose fill is scientific data, never chrome. */
const ANNOTATION_CLASSES = [
  "veFeature",
  "vePrimer",
  "vePart",
  "veRowViewFeature",
  "veRowViewPrimer",
];

const COLOUR_PROPERTIES = new Set([
  "fill",
  "stroke",
  "background",
  "background-color",
  "color",
  "border-color",
  "border-top",
  "border-bottom",
  "border-left",
  "border-right",
]);

interface CssRule {
  /** The rule's selector list, whitespace-collapsed. */
  readonly selectors: readonly string[];
  /** Declared properties by lower-case name; later declarations win. */
  readonly declarations: ReadonlyMap<string, string>;
}

function read(filePath: string): string {
  return readFileSync(filePath, "utf8");
}

/** Comments explain rules; they must not satisfy or trip an assertion. */
function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, "");
}

function parseRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null = pattern.exec(withoutComments(css));
  while (match !== null) {
    const [, selectors, body] = match;
    const declarations = new Map<string, string>();
    if (body !== undefined) {
      for (const declaration of body.matchAll(/([a-z-]+)\s*:\s*([^;]+)/g)) {
        const [, property, value] = declaration;
        if (property !== undefined && value !== undefined) {
          declarations.set(property, value.replace(/\s+/gu, " ").trim());
        }
      }
    }
    if (selectors !== undefined) {
      rules.push({
        selectors: selectors
          .replace(/\s+/gu, " ")
          .split(",")
          .map((selector) => selector.trim())
          .filter((selector) => selector.length > 0),
        declarations,
      });
    }
    match = pattern.exec(withoutComments(css));
  }
  return rules;
}

const DARK_RULES = parseRules(read(DARK_CSS));
const DROP_RULES = parseRules(read(DROP_CSS));
const ROW_RULES = parseRules(read(ROW_CSS));
const ALL_OVE_CSS = [DARK_CSS, DROP_CSS, ROW_CSS]
  .map((file) => withoutComments(read(file)))
  .join("\n");

/** The rule whose selector list contains this exact selector. */
function ruleFor(rules: readonly CssRule[], selector: string): CssRule {
  const rule = rules.find((candidate) => candidate.selectors.includes(selector));
  if (rule === undefined) throw new Error(`no rule for selector: ${selector}`);
  return rule;
}

/** The rules with at least one selector that starts with this prefix. */
function rulesFor(rules: readonly CssRule[], prefix: string): CssRule[] {
  return rules.filter((rule) =>
    rule.selectors.some((selector) => selector === prefix || selector.startsWith(`${prefix} `)),
  );
}

/** Every declared value in a rule, for the properties that paint a colour. */
function colourValues(rule: CssRule): string[] {
  return [...rule.declarations]
    .filter(([property]) => COLOUR_PROPERTIES.has(property))
    .map(([, value]) => value);
}

function declaresToken(rule: CssRule, token: string): boolean {
  const reference = `var(${token}`;
  return colourValues(rule).some((value) => value.startsWith(reference));
}

/** The class names a selector targets, without the leading dot. */
function selectorClasses(selector: string): string[] {
  return [...selector.matchAll(/\.([A-Za-z][\w-]*)/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

describe("OVE dark theme", () => {
  it("scopes every colour rule to .bp3-dark or a documented light base rule", () => {
    const unscoped: string[] = [];
    for (const rule of DARK_RULES) {
      if (colourValues(rule).length === 0) continue;
      if (rule.selectors.some((selector) => selector.includes(".bp3-dark"))) continue;
      unscoped.push(rule.selectors.join(", "));
    }
    // A rule that paints outside the attribute would churn the light theme or
    // need a JS theme read, so the only exceptions are the documented ones.
    expect(unscoped.sort()).toEqual([...LIGHT_BASE_RULES].sort());
  });

  it("never gates a fork stylesheet on the operating-system colour scheme", () => {
    const stylesheets = readdirSync(OVE_SRC, { recursive: true, encoding: "utf8" })
      .filter((entry) => entry.endsWith(".css"))
      .map((entry) => path.join(OVE_SRC, entry));
    expect(stylesheets.length).toBeGreaterThanOrEqual(3);
    for (const stylesheet of stylesheets) {
      expect(
        read(stylesheet),
        `${path.relative(REPO_ROOT, stylesheet)} must not gate the theme on a media query`,
      ).not.toMatch(/prefers-color-scheme/u);
    }
  });

  it("reads every bridge token with a literal fallback", () => {
    const references = ALL_OVE_CSS.match(/var\(\s*(--og-color-ove-[a-z-]+)[^)]*\)/gu) ?? [];
    expect(references.length).toBeGreaterThan(10);
    for (const reference of references) {
      // `var(--token)` without a fallback would blank the standalone harness.
      expect(reference, `${reference} has a fallback`).toMatch(/,\s*[^)]+\)$/u);
    }
    for (const token of BRIDGE_TOKENS) {
      expect(ALL_OVE_CSS, `${token} is unused by the fork`).toContain(token);
    }
  });

  it("themes the canvas and editor chrome with the surface token", () => {
    for (const [selector, token] of [
      [".bp3-dark .veEditor:not(.tg-simple-dna-view)", "--og-color-ove-surface"],
      [".bp3-dark .veEditor.tg-simple-dna-view", "--og-color-ove-surface"],
      [".bp3-dark .veWhiteBackground", "--og-color-ove-surface"],
      [".bp3-dark .veToolbar-outer", "--og-color-ove-surface"],
    ] as const) {
      expect(declaresToken(ruleFor(DARK_RULES, selector), token), `${selector}`).toBe(true);
    }
  });

  it("themes the rulers, ticks and coordinate text with the axis token", () => {
    for (const selector of [
      ".bp3-dark .veAxisLine",
      ".bp3-dark .veAxisTick",
      ".bp3-dark .veCircularViewAxisNumber text",
      ".bp3-dark [data-tick-mark]",
    ]) {
      expect(
        declaresToken(ruleFor(DARK_RULES, selector), "--og-color-ove-axis"),
        `${selector}`,
      ).toBe(true);
    }
  });

  it("themes neutral text and the reverse strand with the text token", () => {
    expect(
      declaresToken(ruleFor(DARK_RULES, ".bp3-dark .veEditor text"), "--og-color-ove-text"),
    ).toBe(true);
    const reverse = ruleFor(DARK_RULES, ".bp3-dark .ve-sequence-reverse");
    expect(declaresToken(reverse, "--og-color-ove-text")).toBe(true);
    // The complement strand stays distinguishable from the forward strand.
    expect(reverse.declarations.get("opacity")).toBe("0.65");
  });

  it("themes the caret and selection layers with their own tokens", () => {
    expect(declaresToken(ruleFor(DARK_RULES, ".bp3-dark .veCaret"), "--og-color-ove-caret")).toBe(
      true,
    );
    expect(
      declaresToken(
        ruleFor(DARK_RULES, ".bp3-dark .veEditor .veRowViewCaret"),
        "--og-color-ove-caret",
      ),
    ).toBe(true);
    expect(
      declaresToken(
        ruleFor(
          DARK_RULES,
          ".bp3-dark .veVectorInteractionWrapper .veSelectionLayer:not(.veCaret)",
        ),
        "--og-color-ove-selection",
      ),
    ).toBe(true);
    expect(
      declaresToken(
        ruleFor(DARK_RULES, ".bp3-dark .veRowViewSelectionLayer"),
        "--og-color-ove-selection",
      ),
    ).toBe(true);
  });

  it("themes label connectors and the grouped label background", () => {
    expect(
      declaresToken(ruleFor(DARK_RULES, ".bp3-dark .veLabelLine"), "--og-color-ove-axis"),
    ).toBe(true);
    const group = ruleFor(DARK_RULES, ".bp3-dark .veLabelGroupBackground");
    expect(declaresToken(group, "--og-color-ove-surface")).toBe(true);
    expect(declaresToken(group, "--og-color-ove-axis")).toBe(true);
  });

  it("covers every documented piece of neutral chrome with a themed declaration", () => {
    for (const selector of REQUIRED_SELECTORS) {
      const matched = rulesFor(DARK_RULES, selector);
      expect(matched.length, `${selector} is not themed`).toBeGreaterThan(0);
      const themed = matched.some((rule) =>
        BRIDGE_TOKENS.some((token) => declaresToken(rule, token)),
      );
      expect(themed, `${selector} is not themed by a bridge token`).toBe(true);
    }
  });

  it("never repaints a scientific annotation fill or its label colour", () => {
    for (const rule of DARK_RULES) {
      const annotation = rule.selectors.some((selector) =>
        selectorClasses(selector).some((name) => ANNOTATION_CLASSES.includes(name)),
      );
      if (!annotation) continue;
      // An annotation's fill is the document's data: the dark theme may change
      // chrome around it, never the fill or stroke that carries the meaning.
      expect(
        [...rule.declarations.keys()],
        `${rule.selectors.join(", ")} repaints an annotation`,
      ).not.toContain("fill");
      expect(
        [...rule.declarations.keys()],
        `${rule.selectors.join(", ")} repaints an annotation`,
      ).not.toContain("stroke");
    }
  });

  it("paints cut-site labels with a readable theme colour, not the enzyme palette", () => {
    // Enzyme names are chrome, not annotation data: the fork's pastel palette
    // reaches 2.5:1 on white, so a theme colour replaces it on both canvases.
    const light = ruleFor(DARK_RULES, "text.veCutsite");
    expect(light.declarations.get("fill")).toMatch(/^var\(--og-color-danger,/u);
    const dark = ruleFor(DARK_RULES, ".bp3-dark .veEditor text.veCutsite");
    expect(dark.declarations.get("fill")).toMatch(/^var\(--og-color-ove-text,/u);
    expect(dark.declarations.get("color")).toMatch(/^var\(--og-color-ove-text,/u);

    // The chip behind a row-view label is the background its contrast is
    // measured against, so it is tokenised in dark and light in light.
    const chip = ruleFor(ROW_RULES, ".bp3-dark .cutsiteLabelSelectionLayer");
    expect(chip.declarations.get("background")).toMatch(/^var\(--og-color-ove-grid,/u);
    expect(ruleFor(ROW_RULES, ".cutsiteLabelSelectionLayer").declarations.get("background")).toBe(
      "#d8e1e8 !important",
    );
  });

  it("themes the drag-and-drop overlay card in both themes", () => {
    // A real drag reveals this card over the canvas, so its surface and text
    // must follow the theme; a light literal would flash a white card in dark.
    const base = ruleFor(DROP_RULES, ".dropzone-dragging-message");
    expect(base.declarations.get("background")).toMatch(/^var\(--og-color-ove-surface,/u);
    expect(base.declarations.get("color")).toMatch(/^var\(--og-color-ove-text,/u);

    const dark = ruleFor(DROP_RULES, ".bp3-dark .dropzone-dragging-message");
    expect(colourValues(dark).every((value) => value.startsWith("var(--og-color-ove-"))).toBe(true);
    expect(dark.declarations.get("background")).not.toMatch(/rgb\(232, 232, 232\)/u);
  });

  it("takes a map label's colour from the token or the annotation, never a black default", () => {
    const labels = read(path.join(OVE_SRC, "CircularView/Labels/index.js")).replace(
      /^\s*\/\/.*$/gmu,
      "",
    );
    // Both label kinds (outside and path labels) fall back to the theme token.
    expect(labels.match(/var\(--og-color-ove-text, black\)/gu) ?? []).toHaveLength(2);
    expect(labels).not.toMatch(/label\.color\s*\|\|\s*"black"/u);
    expect(labels).not.toMatch(/label\.color\s*\?\s*label\.color\s*:\s*"black"/u);

    const internal = read(path.join(OVE_SRC, "CircularView/getInternalLabel.js"));
    // An internal label sits on the annotation fill, so its colour is derived
    // from that fill and must win over the neutral `.veEditor text` rule.
    expect(internal).toMatch(/style=\{\{\s*fill:/u);
    expect(internal).toContain("Color(colorToUse).isDark()");
    expect(internal).not.toMatch(/fill=\{\s*isPart/u);
  });

  it("has no host component that reads theme state", () => {
    const components = [
      path.join(RENDERER_SRC, "components/OveSurface.tsx"),
      path.join(RENDERER_SRC, "components/StaticMapPreview.tsx"),
      // Reason: the standalone assembly preview was folded into the assembly
      // dialog's workspace, so the wizard is the host that must not read theme
      // state now. Its files are split by step, and every one renders part of
      // that surface.
      ...readdirSync(path.join(RENDERER_SRC, "components/assembly")).map((name) =>
        path.join(RENDERER_SRC, "components/assembly", name),
      ),
      path.join(RENDERER_SRC, "ove-a11y.ts"),
    ];
    for (const file of components) {
      const source = read(file);
      for (const forbidden of [
        "prefers-color-scheme",
        "data-theme",
        "matchMedia",
        "bp3-dark",
        "useTheme",
        "themePreference",
      ]) {
        expect(source, `${path.basename(file)} reads ${forbidden}`).not.toContain(forbidden);
      }
    }
  });
});
