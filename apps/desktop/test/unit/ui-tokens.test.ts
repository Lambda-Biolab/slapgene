import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALL_TOKENS,
  CONTRAST_PAIRS,
  LAYOUT_TOKENS,
  MOTION_TOKENS,
  RADIUS_TOKENS,
  SPACING_TOKENS,
  THEME_NAMES,
  TYPE_SCALE,
  TYPE_TOKENS,
  Z_INDEX_TOKENS,
  contrastRatio,
  parseCssColor,
  tokenValue,
} from "../../../../packages/ui/src/tokens";

/**
 * `@slapgene/ui` design tokens.
 *
 * The typed table in `tokens.ts` is the source of truth and `tokens.css` is the
 * authored mirror the renderer loads, so the contract is the agreement between
 * the two plus the rules the stylesheet has to satisfy: every scale ascends,
 * every documented contrast pair holds in each theme it names, every token in
 * use is defined, and no colour literal escapes the token module. Assertions
 * read the token data and the parsed stylesheet rather than matching the file's
 * text, so a value change is reported as the value that moved.
 */

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(TEST_DIR, "../..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const RENDERER_DIR = path.join(APP_ROOT, "src/renderer");
const UI_DIR = path.join(REPO_ROOT, "packages/ui/src");
const TOKENS_CSS_PATH = path.join(UI_DIR, "tokens.css");

/** The module that is allowed to name a colour literally. */
const TOKEN_MODULE_FILES = new Set([path.join(UI_DIR, "tokens.ts"), TOKENS_CSS_PATH]);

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

function read(filePath: string): string {
  return readFileSync(filePath, "utf8");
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
function customProperties(block: string): Map<string, string> {
  const properties = new Map<string, string>();
  const pattern = /(--og-[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null = pattern.exec(block);
  while (match !== null) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined && !properties.has(name)) {
      properties.set(name, value.trim());
    }
    match = pattern.exec(block);
  }
  return properties;
}

const RENDERER_SOURCES = collectFiles(RENDERER_DIR, [".css", ".ts", ".tsx", ".html"]);
const UI_SOURCES = collectFiles(UI_DIR, [".css", ".ts", ".tsx"]).filter(
  (filePath) => !TOKEN_MODULE_FILES.has(filePath),
);
const ALL_SOURCES = [...RENDERER_SOURCES, ...UI_SOURCES];

const TOKEN_CSS = read(TOKENS_CSS_PATH);
const ROOT_BLOCK = ruleBody(TOKEN_CSS, ":root");
const CSS_PROPERTIES = customProperties(ROOT_BLOCK);

/** The px or ms number a numeric token and its CSS declaration both carry. */
function numericSize(value: string): number {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) throw new Error(`not a numeric token value: ${value}`);
  return parsed;
}

function declaredSizes(tokens: ReadonlyArray<{ readonly name: string }>): number[] {
  return tokens.map((token) => {
    const value = CSS_PROPERTIES.get(token.name);
    if (value === undefined) throw new Error(`${token.name} is missing from tokens.css`);
    return numericSize(value);
  });
}

function assertAscending(values: readonly number[], label: string): void {
  for (let index = 1; index < values.length; index += 1) {
    expect(values[index], `${label} step ${index} ascends`).toBeGreaterThan(
      values[index - 1] as number,
    );
  }
}

/** Every custom property a real stylesheet or component reads. */
function referencedTokens(sources: readonly string[]): Set<string> {
  const referenced = new Set<string>();
  for (const sourceFile of sources) {
    const pattern = /var\((--og-[a-z0-9-]+)/g;
    let match: RegExpExecArray | null = pattern.exec(read(sourceFile));
    while (match !== null) {
      const name = match[1];
      if (name !== undefined) referenced.add(name);
      match = pattern.exec(read(sourceFile));
    }
  }
  return referenced;
}

describe("@slapgene/ui tokens", () => {
  it("mirrors the typed token table and the authored stylesheet exactly", () => {
    for (const token of ALL_TOKENS) {
      expect(CSS_PROPERTIES.get(token.name), `${token.name} in tokens.css`).toBe(token.value);
    }
    const typed = new Set(ALL_TOKENS.map((token) => token.name));
    for (const name of CSS_PROPERTIES.keys()) {
      expect(typed.has(name), `untyped property ${name} in tokens.css`).toBe(true);
    }
    expect(CSS_PROPERTIES.size).toBe(typed.size);
  });

  it("names every token once, inside the --og namespace", () => {
    const names = ALL_TOKENS.map((token) => token.name);
    expect(new Set(names).size, "a duplicate token name would shadow an earlier value").toBe(
      names.length,
    );
    for (const name of names) {
      expect(name).toMatch(/^--og-[a-z0-9-]+$/);
    }
  });

  it("keeps every numeric scale ascending in the data and in the stylesheet", () => {
    assertAscending(declaredSizes(SPACING_TOKENS), "spacing");
    assertAscending(declaredSizes(TYPE_TOKENS), "type");
    assertAscending(declaredSizes(RADIUS_TOKENS), "radius");
    assertAscending(declaredSizes(MOTION_TOKENS), "motion");
    assertAscending(declaredSizes(Z_INDEX_TOKENS), "z-order");

    // The two tables describe the same scale: the type steps are the CSS sizes.
    expect(TYPE_TOKENS.map((token) => token.px)).toEqual(TYPE_SCALE.map((step) => step.px));
    expect(LAYOUT_TOKENS.every((token) => numericSize(token.value) > 0)).toBe(true);
  });

  it("computes every documented contrast pair from the theme's token values", () => {
    const evaluated: string[] = [];
    for (const theme of THEME_NAMES) {
      for (const pair of CONTRAST_PAIRS) {
        if (!pair.themes.includes(theme)) continue;
        const foreground = tokenValue(pair.foregroundToken, theme);
        const background = tokenValue(pair.backgroundToken, theme);
        const ratio = contrastRatio(foreground, background);
        expect(
          ratio,
          `${pair.id} [${theme}] (${foreground} on ${background})`,
        ).toBeGreaterThanOrEqual(pair.minimumRatio);
        evaluated.push(`${pair.id}:${theme}`);
      }
    }
    // Every pair was measured at least once, whatever theme it names.
    expect(new Set(evaluated).size).toBe(evaluated.length);
    expect(evaluated.length).toBeGreaterThanOrEqual(CONTRAST_PAIRS.length);
    // The one pair that is dark-only is the documented light shortfall.
    const lightPairs = CONTRAST_PAIRS.filter((pair) => pair.themes.includes("light"));
    expect(CONTRAST_PAIRS.length - lightPairs.length).toBeLessThanOrEqual(1);
  });

  it("matches the WCAG formula and refuses a colour it cannot composite", () => {
    // Independent reference values: black on white is the 21:1 maximum, and
    // #808080 on white is 1.05 / (0.2158605 + 0.05) = 3.9494:1.
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 6);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 6);
    expect(contrastRatio("#808080", "#ffffff")).toBeCloseTo(3.949, 3);
    expect(contrastRatio(tokenValue("--og-color-accent"), "#ffffff")).toBeCloseTo(5.378, 3);

    expect(parseCssColor("#ffffff")).toEqual({ r: 1, g: 1, b: 1 });
    expect(parseCssColor("rgb(255 255 255)")).toEqual({ r: 1, g: 1, b: 1 });
    // An alpha value has to be composited first, so a ratio for it is a lie.
    expect(parseCssColor("rgb(255 255 255 / 72%)")).toBeNull();
    expect(() => contrastRatio("nonsense", "#ffffff")).toThrow(/Unsupported contrast colour/);
    expect(() => contrastRatio("#ffffff", "rgb(0 0 0 / 50%)")).toThrow(
      /Unsupported contrast colour/,
    );
  });

  it("defines every token a real stylesheet or component reads", () => {
    const referenced = referencedTokens([...ALL_SOURCES, TOKENS_CSS_PATH]);
    expect(referenced.size).toBeGreaterThanOrEqual(25);
    for (const name of referenced) {
      expect(CSS_PROPERTIES.has(name), `undefined token referenced: ${name}`).toBe(true);
    }
  });

  it("has no raw colour literal outside the token module", () => {
    // Guard the guard: these prove the walk read the real renderer tree rather
    // than an empty file list.
    const rendererRelative = RENDERER_SOURCES.map((filePath) => path.relative(APP_ROOT, filePath));
    expect(RENDERER_SOURCES.length).toBeGreaterThanOrEqual(15);
    expect(rendererRelative).toContain(path.join("src/renderer/src", "styles.css"));
    expect(rendererRelative).toContain(path.join("src/renderer/src", "components/MenuBar.tsx"));
    expect(UI_SOURCES.map((filePath) => path.basename(filePath))).toEqual(
      expect.arrayContaining(["primitives.css", "primitives.tsx", "index.ts"]),
    );

    const colourLiteral = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi;
    for (const sourceFile of ALL_SOURCES) {
      const matches = read(sourceFile).match(colourLiteral);
      expect(
        matches,
        `${path.relative(REPO_ROOT, sourceFile)} contains a raw colour literal: ${String(matches)}`,
      ).toBeNull();
    }
  });

  it("zeroes the motion timings inside the reduced-motion block only", () => {
    const mediaIndex = TOKEN_CSS.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(mediaIndex, "reduced-motion block present").toBeGreaterThanOrEqual(0);
    const overrides = customProperties(TOKEN_CSS.slice(mediaIndex));
    expect([...overrides.keys()].sort()).toEqual(
      ["--og-motion-base", "--og-motion-fast", "--og-motion-slow"].sort(),
    );
    for (const token of MOTION_TOKENS) {
      expect(overrides.get(token.name), `${token.name} reduced-motion override`).toBe("0ms");
      // The base declaration keeps its duration; the override is scoped.
      expect(CSS_PROPERTIES.get(token.name), `${token.name} base value`).toBe(token.value);
    }
  });

  it("loads the token and primitive stylesheets from the renderer entry", () => {
    const entry = read(path.join(RENDERER_DIR, "src/main.tsx"));
    const imported = [...entry.matchAll(/^import\s+["']([^"']+)["'];/gmu)].map((match) => match[1]);
    expect(imported).toEqual(
      expect.arrayContaining(["@slapgene/ui/tokens.css", "@slapgene/ui/primitives.css"]),
    );
  });
});
