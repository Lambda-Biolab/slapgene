import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALL_TOKENS,
  COLOR_TOKENS,
  DARK_COLOR_TOKENS,
  DARK_OVERRIDE_TOKENS,
  tokenValue,
  tokensForTheme,
} from "../../../../packages/ui/src/tokens";

/**
 * Dark theme palette.
 *
 * A theme switch must repaint the whole shell from the typed token data, so the
 * contract is between the two data tables and the authored stylesheet: every
 * colour token has a dark counterpart, the stylesheet's dark block declares
 * exactly the overriding set, and a theme switch cannot leave a light surface
 * behind. Everything here is read through the token tables and the parsed
 * stylesheet, so a value change is caught at the value, not as a CSS text diff.
 */

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(TEST_DIR, "../..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const RENDERER_DIR = path.join(APP_ROOT, "src/renderer");
const UI_DIR = path.join(REPO_ROOT, "packages/ui/src");
const TOKENS_CSS_PATH = path.join(UI_DIR, "tokens.css");
const DARK_BLOCK_SELECTOR = 'html[data-theme="dark"]';

/**
 * Colour tokens that intentionally keep their light value: the agarose gel
 * paints a fixed imaging canvas and its bands, which describe a scientific
 * exposure rather than a theme surface.
 */
const THEME_INVARIANT_COLOURS = [
  "--og-color-gel-backdrop",
  "--og-color-gel-band",
  "--og-color-gel-label",
  "--og-color-gel-well",
];

/** The six tokens the shared dark-mode contract reserves for OVE. */
const OVE_BRIDGE_TOKENS = [
  "--og-color-ove-surface",
  "--og-color-ove-text",
  "--og-color-ove-axis",
  "--og-color-ove-grid",
  "--og-color-ove-selection",
  "--og-color-ove-caret",
];

function read(filePath: string): string {
  return readFileSync(filePath, "utf8");
}

function collectFiles(directory: string, extensions: readonly string[]): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath, extensions));
    } else if (extensions.some((extension) => entry.name.endsWith(extension))) {
      files.push(fullPath);
    }
  }
  return files;
}

/** The body of the first rule whose selector text starts the match. */
function ruleBody(css: string, selector: string): string {
  const selectorIndex = css.indexOf(selector);
  if (selectorIndex < 0) throw new Error(`no rule for ${selector}`);
  const open = css.indexOf("{", selectorIndex);
  if (open < 0) throw new Error(`unterminated rule for ${selector}`);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    const character = css[index];
    if (character === "{") depth += 1;
    if (character === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, index);
    }
  }
  throw new Error(`unterminated rule for ${selector}`);
}

/** Custom properties of a block, in declaration order. */
function customProperties(block: string): Array<readonly [string, string]> {
  const properties: Array<readonly [string, string]> = [];
  const pattern = /(--og-[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null = pattern.exec(block);
  while (match !== null) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) properties.push([name, value.trim()]);
    match = pattern.exec(block);
  }
  return properties;
}

const TOKEN_CSS = read(TOKENS_CSS_PATH);
const LIGHT_PROPERTIES = customProperties(ruleBody(TOKEN_CSS, ":root"));
const DARK_PROPERTIES = customProperties(ruleBody(TOKEN_CSS, DARK_BLOCK_SELECTOR));

function names(properties: ReadonlyArray<readonly [string, string]>): string[] {
  return properties.map(([name]) => name);
}

function valuesByName(properties: ReadonlyArray<readonly [string, string]>): Map<string, string> {
  return new Map(properties);
}

describe("dark theme colour palette", () => {
  it("gives every colour token a dark counterpart with the same meaning", () => {
    // Same names in the same order: a token added to the light table without a
    // dark value would otherwise keep its light surface in the dark theme.
    expect(DARK_COLOR_TOKENS.map((token) => token.name)).toEqual(
      COLOR_TOKENS.map((token) => token.name),
    );
    const dark = new Map(tokensForTheme("dark").map((token) => [token.name, token.value]));
    for (const token of COLOR_TOKENS) {
      expect(dark.get(token.name), `${token.name} resolves in dark`).toBeDefined();
      expect(dark.get(token.name)?.length, `${token.name} has a value`).toBeGreaterThan(0);
    }
  });

  it("declares the six OVE bridge tokens in both themes", () => {
    const lightNames = new Set(COLOR_TOKENS.map((token) => token.name));
    const darkNames = new Set(DARK_COLOR_TOKENS.map((token) => token.name));
    for (const name of OVE_BRIDGE_TOKENS) {
      expect(lightNames.has(name), `${name} declared in the light theme`).toBe(true);
      expect(darkNames.has(name), `${name} declared in the dark theme`).toBe(true);
    }
  });

  it("keeps exactly the gel tokens identical between the themes", () => {
    const light = new Map(COLOR_TOKENS.map((token) => [token.name, token.value]));
    const identical = DARK_COLOR_TOKENS.filter(
      (token) => light.get(token.name) === token.value,
    ).map((token) => token.name);
    // A surface that keeps its light value reads as a white flash in dark mode,
    // so only the documented imaging constants may match.
    expect(identical.sort()).toEqual([...THEME_INVARIANT_COLOURS].sort());
  });

  it("keeps the dark block in tokens.css in step with the typed dark palette", () => {
    expect(names(DARK_PROPERTIES)).toEqual(DARK_OVERRIDE_TOKENS.map((token) => token.name));
    const declared = valuesByName(DARK_PROPERTIES);
    for (const token of DARK_OVERRIDE_TOKENS) {
      expect(declared.get(token.name), `${token.name} in the dark block`).toBe(token.value);
    }
    // The two blocks together are the whole token set: a property in one block
    // but not the other would either never be overridden or never have a base.
    const typed = new Set(ALL_TOKENS.map((token) => token.name));
    const authored = [...names(LIGHT_PROPERTIES), ...names(DARK_PROPERTIES)];
    for (const name of authored) {
      expect(typed.has(name), `untyped property ${name}`).toBe(true);
    }
    expect(new Set(names(LIGHT_PROPERTIES))).toEqual(typed);
  });

  it("scopes each theme with its own color-scheme so native controls follow", () => {
    const lightBody = ruleBody(TOKEN_CSS, ":root");
    const darkBody = ruleBody(TOKEN_CSS, DARK_BLOCK_SELECTOR);
    expect(lightBody).toMatch(/color-scheme:\s*light;/);
    expect(darkBody).toMatch(/color-scheme:\s*dark;/);
  });

  it("keeps disabled opacity readable by not dimming it in the dark theme", () => {
    const darkBody = ruleBody(TOKEN_CSS, DARK_BLOCK_SELECTOR);
    const dark = valuesByName(customProperties(darkBody));
    // A disabled label on charcoal is distinguished by its colour token, so the
    // opacity step that reads as a gentle grey-out in light would only muddy it.
    expect(dark.get("--og-opacity-disabled")).toBe("1");
    expect(dark.get("--og-opacity-disabled-icon")).toBe("1");
  });

  it("never gates a stylesheet on the operating-system colour scheme", () => {
    const stylesheets = [
      ...collectFiles(RENDERER_DIR, [".css"]),
      ...collectFiles(UI_DIR, [".css"]),
    ];
    expect(stylesheets.length).toBeGreaterThanOrEqual(2);
    for (const stylesheet of stylesheets) {
      expect(
        read(stylesheet),
        `${path.relative(REPO_ROOT, stylesheet)} must not gate theme on prefers-color-scheme`,
      ).not.toMatch(/prefers-color-scheme/);
    }
  });

  it("resolves every token in both themes and refuses an unknown name", () => {
    const dark = tokensForTheme("dark").map((token) => token.name);
    expect(dark).toEqual(ALL_TOKENS.map((token) => token.name));
    expect(tokenValue("--og-color-surface-raised", "dark")).toBe("#26282c");
    expect(tokenValue("--og-color-surface-raised", "light")).toBe("#ffffff");
    expect(() => tokenValue("--og-color-not-a-token", "dark")).toThrow(/Unknown design token/);
  });
});
