/**
 * CU05: the compact primer-workbench presentation contract.
 *
 * The desktop unit suite runs without a DOM, so both panels render to static
 * markup. These tests pin the compact row shape: the two tall diagnostic
 * blocks (the template-frame sentence and the per-region split list) are
 * grouped behind one collapsed `details` disclosure per row, every pre-CU05
 * id survives, and the edit fields, the pair state (flags, refusal, amplicon,
 * terminal notice, origin) and the retained last-valid snapshot stay outside
 * the disclosure. No new analysis, copy semantics or controller behavior is
 * under test here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  AssemblyPrimerPairView,
  AssemblyPrimerView,
} from "../../src/renderer/src/assembly-model";
import type { FragmentRow } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  FragmentsStepPanel,
  type FragmentsStepProps,
} from "../../src/renderer/src/components/assembly/fragments-step";
import {
  PrimerWorkbenchRevealBack,
  PrimerWorkbenchRevealButton,
} from "../../src/renderer/src/components/assembly/primer-workbench-reveal";
import type { VectorPrimerFacts } from "../../src/renderer/src/components/wizard/gibson-preview-model";
import { PrimerPairEditor } from "../../src/renderer/src/components/wizard/PrimerPairEditor";
import { VectorPrimerPanel } from "../../src/renderer/src/components/wizard/VectorPrimerPanel";

const noop = (): void => undefined;

const FORWARD_BINDING = "ACGTACGTACGTACGTACGT";
const REVERSE_BINDING = "TGCATGCATGCATGCATGCA";
const FORWARD_TAIL = "GGGG";
const FORWARD_SITE = "CCCGGG";
const REVERSE_TAIL = "TTTT";
const REVERSE_SITE = "GAATTC";

const SUMMARY = "Sequence regions and template frame";

/** Visible text of static markup, with React entity escapes decoded. */
function visibleText(markup: string): string {
  return markup
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;|&apos;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
}

function fieldValue(markup: string, testId: string): string {
  const marker = `data-testid="${testId}"`;
  const at = markup.indexOf(marker);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  const open = markup.lastIndexOf("<textarea", at);
  expect(open, `${testId} is a textarea`).toBeGreaterThan(-1);
  const contentStart = markup.indexOf(">", open) + 1;
  const close = markup.indexOf("</textarea>", contentStart);
  return markup.slice(contentStart, close);
}

function primer(overrides: Partial<AssemblyPrimerView> = {}): AssemblyPrimerView {
  return {
    name: "insert_forward",
    sequence: `${FORWARD_TAIL}${FORWARD_SITE}${FORWARD_BINDING}`,
    bindingRegion: FORWARD_BINDING,
    tail: FORWARD_TAIL,
    siteExtension: FORWARD_SITE,
    overlapLength: FORWARD_TAIL.length,
    tmCelsius: 61.2,
    overlapTmCelsius: 52,
    gcPercent: 55,
    bindingStart: 40,
    bindingEnd: 60,
    ...overrides,
  };
}

function pair(overrides: Partial<AssemblyPrimerPairView> = {}): AssemblyPrimerPairView {
  return {
    forward: primer(),
    reverse: primer({
      name: "insert_reverse",
      sequence: `${REVERSE_TAIL}${REVERSE_SITE}${REVERSE_BINDING}`,
      bindingRegion: REVERSE_BINDING,
      tail: REVERSE_TAIL,
      siteExtension: REVERSE_SITE,
      bindingStart: 120,
      bindingEnd: 140,
    }),
    ...overrides,
  };
}

function design(overrides: Partial<VectorPrimerFacts> = {}): VectorPrimerFacts {
  return {
    forward: {
      name: "vector_forward",
      sequence: "ACGTACGTACGTACGTACGT",
      bindingStart: 12,
      bindingEnd: 32,
      tmCelsius: 63.4,
      gcPercent: 50,
    },
    reverse: {
      name: "vector_reverse",
      sequence: "GCATGCATGCATGCATGCAT",
      bindingStart: 400,
      bindingEnd: 420,
      tmCelsius: 62.9,
      gcPercent: 50,
    },
    amplicon: { residues: "A".repeat(1737), length: 1737 },
    ...overrides,
  };
}

function renderEditor(
  view: AssemblyPrimerPairView | null,
  flags: Record<string, unknown> = {},
): string {
  return renderToStaticMarkup(
    createElement(PrimerPairEditor, {
      pair: view,
      amplicon: { start: 0, end: 200, length: 200 },
      refusal: null,
      origin: "designed",
      sectionId: "0",
      onChange: noop,
      source: { origin: 0, length: 1000 },
      ...flags,
    }),
  );
}

function renderVector(view: VectorPrimerFacts | null, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(VectorPrimerPanel, {
      design: view,
      origin: 0,
      sourceLength: 2445,
      onEdit: noop,
      ...extra,
    }),
  );
}

/** Every `<details>…</details>` block's [start, end) span in the markup. */
function detailsRanges(markup: string): ReadonlyArray<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const open = /<details\b/gu;
  let match = open.exec(markup);
  while (match !== null) {
    const close = markup.indexOf("</details>", match.index);
    expect(close, "unbalanced details block").toBeGreaterThan(match.index);
    ranges.push({ start: match.index, end: close + "</details>".length });
    match = open.exec(markup);
  }
  return ranges;
}

/** The index of `needle` in the markup, asserting it is present. */
function indexOfNeedle(markup: string, needle: string): number {
  const at = markup.indexOf(needle);
  expect(at, `no ${needle}`).toBeGreaterThanOrEqual(0);
  return at;
}

function isInsideDetails(markup: string, needle: string): boolean {
  const at = indexOfNeedle(markup, needle);
  return detailsRanges(markup).some((range) => at > range.start && at < range.end);
}

describe("CU05 compact rows: one disclosure per primer row", () => {
  it("renders one collapsed disclosure per row with the naming summary", () => {
    const html = renderEditor(pair());

    expect(detailsRanges(html)).toHaveLength(2);
    expect(html).toContain('class="primer-row__regions" data-testid="assembly-primer-regions-0-0"');
    expect(html).toContain('class="primer-row__regions" data-testid="assembly-primer-regions-0-1"');
    expect(html.match(new RegExp(SUMMARY, "gu"))).toHaveLength(2);
    expect(html).toContain(`<summary>${SUMMARY}</summary>`);
    // Collapsed by default: no row ships pre-expanded, and nothing is hidden
    // with the `hidden` attribute instead.
    expect(html).not.toContain("open=");
    expect(html).not.toContain('hidden=""');
  });

  it("holds the frame sentence and the split list inside and the compact facts outside", () => {
    const html = renderEditor(pair());

    for (const testId of [
      "assembly-primer-frame-0-0",
      "assembly-primer-split-0-0",
      "assembly-primer-frame-0-1",
      "assembly-primer-split-0-1",
    ]) {
      expect(isInsideDetails(html, testId), `${testId} inside`).toBe(true);
    }
    for (const testId of [
      "assembly-primer-footprint-0-0",
      "assembly-primer-inspection-0-0",
      "assembly-primer-footprint-0-1",
      "assembly-primer-inspection-0-1",
    ]) {
      expect(isInsideDetails(html, testId), `${testId} outside`).toBe(false);
    }
    // The visible facts line still carries the oligo and the binding Tm.
    expect(
      indexOfNeedle(html, FORWARD_TAIL + FORWARD_SITE + FORWARD_BINDING),
    ).toBeGreaterThanOrEqual(0);
    expect(visibleText(html)).toContain("binding Tm 61.2 °C");
  });

  it("keeps the binding Tm distinct from the overlap Tm and the tail length", () => {
    const html = renderEditor(pair());

    expect(visibleText(html)).toContain("binding Tm 61.2 °C");
    expect(visibleText(html)).toContain("overlap Tm 52.0 °C");
    expect(visibleText(html)).toContain("5' tail 4 nt");
    // No merged or borrowed value: the overlap line never reuses the binding Tm.
    expect(visibleText(html)).not.toContain("overlap Tm 61.2");
  });

  it("never buries the edit fields, the pair state or the retained snapshot", () => {
    const html = renderEditor(
      pair({ forward: primer({ sequence: "ACGTACGT", bindingStart: null, bindingEnd: null }) }),
      {
        amplicon: null,
        refusal: { code: "assembly.primer.no-amplicon", message: "no product" },
        origin: "edited",
        staleReason: "The Fragment region moved.",
        lastValid: { pair: pair(), amplicon: { start: 40, end: 240, length: 200 } },
      },
    );

    for (const testId of [
      "assembly-primer-name-0",
      "assembly-primer-sequence-0",
      "assembly-primer-sequence-1",
      "assembly-primer-reverse-complement-0-0",
      "assembly-primer-reverse-complement-0-1",
      "assembly-primer-0-stale",
      "assembly-primer-edit-error-0",
      "assembly-primer-origin-0",
      "assembly-primer-0-last-valid",
      "assembly-primer-0-last-valid-amplicon",
    ]) {
      expect(isInsideDetails(html, `data-testid="${testId}"`), `${testId} stays visible`).toBe(
        false,
      );
    }
    expect(html).not.toContain('hidden=""');
  });

  it("keeps the linear product's terminal-tail notice outside the disclosure", () => {
    const html = renderToStaticMarkup(
      createElement(PrimerPairEditor, {
        pair: pair(),
        amplicon: { start: 0, end: 200, length: 200 },
        refusal: null,
        origin: "designed",
        sectionId: "0",
        onChange: noop,
        productTopology: "linear",
        terminalReverse: true,
      }),
    );

    expect(isInsideDetails(html, "assembly-primer-terminal-tail-0-1")).toBe(false);
  });

  it("shows the already-published segments visibly and accessibly beside the disclosure", () => {
    const html = renderEditor(pair());

    const barTestId = "assembly-primer-footprint-0-0";
    const barAt = indexOfNeedle(html, `data-testid="${barTestId}"`);
    const barOpen = html.lastIndexOf("<div", barAt);
    const barTag = html.slice(barOpen, html.indexOf(">", barAt));
    expect(barTag).toContain('role="img"');
    expect(barTag).toContain(
      'aria-label="Primer 1 sequence segments in primer order: 5′ homology tail 4 nt, 5′ site extension 6 nt, 3′ annealing 20 nt"',
    );
    expect(barTag).not.toContain("aria-hidden");

    const legendTestId = "assembly-primer-segments-0-0";
    expect(isInsideDetails(html, `data-testid="${legendTestId}"`)).toBe(false);
    for (const text of [
      "5′ homology tail · 4 nt",
      "5′ site extension · 6 nt",
      "3′ annealing · 20 nt",
    ]) {
      expect(html).toContain(text);
    }
    expect(html).toContain(
      `<ul class="gibson-primer__segments" id="assembly-primer-sequence-0-segment-summary" data-testid="${legendTestId}" data-frame="primer" aria-label="Primer 1 sequence segments">`,
    );
    // The visible legend swatches are decorative; the text beside each one
    // carries the segment's name and length for every reader.
    expect(html.match(/class="gibson-primer__swatch /gu)).toHaveLength(6);
    const reverseLegend = html.slice(indexOfNeedle(html, "assembly-primer-segments-0-1"));
    expect(reverseLegend).toContain('data-frame="primer"');
    expect(reverseLegend).toContain("5′ homology tail · 4 nt");
    expect(reverseLegend).toContain("3′ annealing · 20 nt");
    expect(reverseLegend.indexOf("5′ homology tail · 4 nt")).toBeLessThan(
      reverseLegend.indexOf("3′ annealing · 20 nt"),
    );
  });

  it("keeps the row, segment and field identities in a refused stale state", () => {
    const html = renderEditor(
      pair({ forward: primer({ sequence: "ACGTACGT", bindingStart: null, bindingEnd: null }) }),
      {
        amplicon: null,
        refusal: { code: "assembly.primer.no-amplicon", message: "no product" },
        origin: "edited",
        staleReason: "The Fragment region moved.",
        lastValid: { pair: pair(), amplicon: { start: 40, end: 240, length: 200 } },
      },
    );

    for (const testId of [
      "assembly-row-primers-0",
      "assembly-primer-name-0",
      "assembly-primer-sequence-0",
      "assembly-primer-segments-0-0",
      "assembly-primer-footprint-0-0",
      "assembly-primer-regions-0-0",
      "assembly-primer-0-stale",
      "assembly-primer-0-last-valid",
    ]) {
      expect(html).toContain(`data-testid="${testId}"`);
    }
    expect(html).toContain('<span class="visually-hidden">Name</span>');
    expect(html).toContain('<span class="visually-hidden">Sequence (5′→3′)</span>');
  });

  it("keeps every pre-CU05 row id in the markup", () => {
    const html = renderEditor(pair());

    for (const testId of [
      "assembly-row-primers-0",
      "assembly-primer-split-0-0",
      "assembly-primer-split-0-1",
      "assembly-primer-footprint-0-0",
      "assembly-primer-footprint-0-1",
      "assembly-primer-inspection-0-0",
      "assembly-primer-inspection-0-1",
      "assembly-primer-frame-0-0",
      "assembly-primer-frame-0-1",
      "assembly-primer-name-0",
      "assembly-primer-name-1",
      "assembly-primer-sequence-0",
      "assembly-primer-sequence-1",
      "assembly-primer-reverse-complement-0-0",
      "assembly-primer-reverse-complement-0-1",
      "assembly-row-amplicon-0",
    ]) {
      expect(html).toContain(`data-testid="${testId}"`);
    }
  });
});

describe("CU05 compact rows: vector panel", () => {
  it("gives each vector row its own disclosure id and keeps the fields visible", () => {
    const html = renderVector(design());

    expect(html).toContain('data-testid="assembly-gibson-vector-primers-regions-forward"');
    expect(html).toContain('data-testid="assembly-gibson-vector-primers-regions-reverse"');
    expect(isInsideDetails(html, "assembly-gibson-vector-primers-split-forward")).toBe(true);
    expect(isInsideDetails(html, "assembly-gibson-vector-primers-split-reverse")).toBe(true);
    for (const testId of [
      "assembly-gibson-vector-primers-sequence-forward",
      "assembly-gibson-vector-primers-sequence-reverse",
      "assembly-gibson-vector-primers-amplicon",
    ]) {
      expect(isInsideDetails(html, testId), `${testId} stays visible`).toBe(false);
    }
    expect(html).not.toContain('hidden=""');
  });

  it("discloses the retained pair's regions too and keeps its snapshot visible", () => {
    const html = renderVector(design({ forward: { ...design().forward, sequence: "ACGTACGT" } }), {
      editRefusal: { code: "assembly.primer.vector-nonbinding", message: "does not bind" },
      edited: true,
      lastValid: design(),
    });

    expect(html).toContain(
      'data-testid="assembly-gibson-vector-primers-last-valid-regions-forward"',
    );
    expect(isInsideDetails(html, "assembly-gibson-vector-primers-last-valid-split-forward")).toBe(
      true,
    );
    for (const testId of [
      "assembly-gibson-vector-primers-last-valid",
      "assembly-gibson-vector-primers-edit-error",
    ]) {
      expect(isInsideDetails(html, `data-testid="${testId}"`), `${testId} stays visible`).toBe(
        false,
      );
    }
  });
});

const STYLES = readFileSync(path.resolve(__dirname, "../../src/renderer/src/styles.css"), "utf8");
const WORKBENCH_CSS = readFileSync(
  path.resolve(__dirname, "../../src/renderer/src/components/wizard/primer-workbench.css"),
  "utf8",
);
const FIELD_CSS = readFileSync(
  path.resolve(__dirname, "../../src/renderer/src/components/primer/primer-insertion.css"),
  "utf8",
);
const EDITOR_SOURCE = readFileSync(
  path.resolve(__dirname, "../../src/renderer/src/components/wizard/PrimerPairEditor.tsx"),
  "utf8",
);
const TOKENS_CSS = readFileSync(
  path.resolve(__dirname, "../../../../packages/ui/src/tokens.css"),
  "utf8",
);

/** One token's px value from `packages/ui/src/tokens.css`. */
function tokenPx(name: string): number {
  const value = new RegExp(`${name}:\\s*([0-9.]+)px`, "u").exec(TOKENS_CSS)?.[1];
  expect(value, `token ${name}`).toBeDefined();
  return Number(value);
}

/** One rule's declaration block from a stylesheet. */
function cssRuleBlock(css: string, selectorPattern: string): string {
  const match = new RegExp(`${selectorPattern}\\s*\\{([^}]*)\\}`, "u").exec(css);
  expect(match, `rule ${selectorPattern}`).not.toBeNull();
  return match?.[1] ?? "";
}

/** The px height of a `.primer-sequence-field__input` rem rule. */
function inputHeightPx(rule: string, rootPx: number): number {
  const rem = /height:\s*([0-9.]+)rem/u.exec(rule)?.[1];
  expect(rem, "input height in rem").toBeDefined();
  return Number(rem) * rootPx;
}

describe("CU05 compact rows: one dense shared row per primer", () => {
  it("groups the measured facts and the GC/strand/source line in one wrapping meta row", () => {
    const html = renderEditor(pair());

    // Each primer row carries its own meta line, so the needle's own row is
    // the nearest `primer-row__meta` opening before it.
    for (const needle of [
      "assembly-primer-inspection-0-0",
      "assembly-primer-inspection-0-1",
      "assembly-primer-metric-0-0-binding-tm",
      "assembly-primer-metric-0-0-gc",
    ]) {
      const at = indexOfNeedle(html, needle);
      const metaStart = html.lastIndexOf('class="primer-row__meta"', at);
      const metaEnd = html.indexOf('<div class="gibson-primer__fields"', metaStart);
      expect(metaStart, `${needle} has a meta row`).toBeGreaterThan(-1);
      expect(metaEnd, `${needle} has a closed meta row`).toBeGreaterThan(metaStart);
      expect(at, `${needle} starts inside the meta row`).toBeGreaterThan(metaStart);
      expect(at, `${needle} ends inside the meta row`).toBeLessThan(metaEnd);
      expect(isInsideDetails(html, needle), `${needle} stays outside the disclosure`).toBe(false);
    }
  });

  it("names the row group through the fieldset label instead of a repeated visible legend", () => {
    const html = renderEditor(pair());

    expect(html).toContain('aria-label="Primer 1"');
    expect(html).toContain('aria-label="Primer 2"');
    expect(html).not.toContain("<legend>");
    // The name is the editable field value and the side label; no prose prefix
    // repeats it beside the facts.
    expect(html).toContain('data-testid="assembly-primer-name-0"');
    expect(html).toContain('value="insert_forward"');
    expect(visibleText(html)).toContain("Forward");
  });

  it("keeps the editable field the single readout and drops the duplicated binding span", () => {
    const html = renderEditor(pair());
    const metaStart = indexOfNeedle(html, 'class="primer-row__meta"');
    const metaEnd = indexOfNeedle(html, '<div class="gibson-primer__fields"');
    const facts = html.slice(metaStart, metaEnd);
    expect(facts).not.toContain("<code>");
    expect(visibleText(facts)).toContain("binding Tm 61.2 °C");
    expect(visibleText(facts)).toContain("5' tail 4 nt");
    expect(visibleText(facts)).toContain("overlap Tm 52.0 °C");
    expect(visibleText(facts)).toContain("site extension +CCCGGG");
    // The binding span and coordinates stay in the split disclosure; the
    // template coordinate metric is not duplicated as prose in the meta row.
    expect(facts).not.toContain("binding 41–60");
    expect(facts).not.toContain("template bases 41–60");
    // The oligo itself stays in the one editable shared field (whose decoration
    // layer is aria-hidden); no second input carries a duplicated value.
    expect(fieldValue(html, "assembly-primer-sequence-0")).toBe(
      `${FORWARD_TAIL}${FORWARD_SITE}${FORWARD_BINDING}`,
    );
    expect(html).not.toContain(`value="${FORWARD_TAIL}${FORWARD_SITE}${FORWARD_BINDING}"`);
    expect(html.match(/<textarea[^>]*data-testid="assembly-primer-sequence-0"/gu)).toHaveLength(1);
  });

  it("puts both editable fields and the reverse-complement action on one grid row", () => {
    const fields = /(^|\n)\.gibson-primer__fields \{([^}]*)\}/u.exec(STYLES)?.[2] ?? "";
    expect(fields).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto");
    // The label sits inline beside its input in both row cards.
    expect(STYLES).toMatch(/\.assembly-primer \.modal__field \{[^}]*flex-direction: row/u);
    expect(STYLES).toMatch(/\.gibson-primer \.modal__field \{[^}]*flex-direction: row/u);
    // The shared meta line wraps instead of stacking two paragraphs.
    expect(WORKBENCH_CSS).toContain(".primer-row__meta");
    expect(WORKBENCH_CSS).toContain("flex-wrap: wrap");
  });

  it("gives the desktop sequence field the row's remaining width without clipping", () => {
    expect(WORKBENCH_CSS).toContain("grid-template-columns: minmax(0, 10rem) minmax(0, 1fr) auto");
    expect(WORKBENCH_CSS).toContain(".primer-field--sequence");
    expect(WORKBENCH_CSS).toContain(".primer-sequence-field__input");
    expect(WORKBENCH_CSS).toContain(".primer-row__metrics");
    expect(WORKBENCH_CSS).toContain("font-family: var(--og-font-mono)");
    expect(WORKBENCH_CSS).toContain(".gibson-primer__segments");
  });

  it("places copy feedback on the row's occupied legend line instead of adding a block row", () => {
    const copyAt = EDITOR_SOURCE.indexOf("<PrimerCopyStatus");
    expect(copyAt, "the row renders a copy status").toBeGreaterThan(-1);
    expect(EDITOR_SOURCE.match(/<PrimerCopyStatus\b/gu)).toHaveLength(1);

    const regionsLineAt = EDITOR_SOURCE.lastIndexOf(
      '<div className="primer-row__regions-line">',
      copyAt,
    );
    const detailsCloseAt = EDITOR_SOURCE.lastIndexOf("</details>", copyAt);
    const terminalAt = EDITOR_SOURCE.indexOf("<PrimerTerminalNotice");
    expect(regionsLineAt, "the status is inside the row's legend line").toBeGreaterThan(-1);
    expect(detailsCloseAt, "the status follows the disclosure in that line").toBeGreaterThan(
      regionsLineAt,
    );
    expect(copyAt, "no status block follows the terminal notice").toBeLessThan(terminalAt);
    expect(EDITOR_SOURCE).toContain("primer-row__copy-status");

    const copyRule = cssRuleBlock(WORKBENCH_CSS, "\\.primer-row__copy-status");
    expect(copyRule).toContain("font-size: var(--og-font-size-xs)");
    expect(copyRule).toContain("line-height: var(--og-line-height-tight)");
    expect(copyRule).toContain("overflow-wrap: anywhere");
    expect(WORKBENCH_CSS).toMatch(
      /\.primer-row__regions-line\s*\{[^}]*display: flex;[^}]*align-items: center;/u,
    );
  });

  it("reserves the glyph line above the horizontal scrollbar at desktop and compact sizes", () => {
    const rootPx = tokenPx("--og-font-size-md");
    const fontPx = tokenPx("--og-font-size-xs");
    const lineHeightPx = fontPx * 1.6;
    expect(FIELD_CSS).toContain("line-height: 1.6;");
    const scrollbarHeight = Number(
      /::-webkit-scrollbar\s*\{[^}]*height:\s*([0-9.]+)px/u.exec(WORKBENCH_CSS)?.[1],
    );
    expect(scrollbarHeight, "explicit horizontal scrollbar height").toBeGreaterThan(0);
    const borderPx = 2;
    const blockPaddingPx = tokenPx("--og-space-1");
    const baseRule = cssRuleBlock(
      WORKBENCH_CSS,
      "\\.assembly-primer \\.primer-sequence-row \\.primer-sequence-field__input",
    );
    expect(baseRule).toContain("overflow-x: auto");
    expect(baseRule).toContain("overflow-y: hidden");
    const baseHeight = inputHeightPx(baseRule, rootPx);
    const baseGlyphVisible = baseHeight - borderPx - blockPaddingPx - scrollbarHeight;
    expect(
      baseGlyphVisible,
      `desktop glyph line ${String(lineHeightPx)}px is clear of the ${String(scrollbarHeight)}px scrollbar (${String(baseGlyphVisible)}px available)`,
    ).toBeGreaterThanOrEqual(lineHeightPx);

    // The compact media query keeps a shorter field but drops the block
    // padding, still leaving the full 17.6 px line above the 6 px scrollbar.
    const compactHeightMatch =
      /@media \(max-width: 1099px\)[\s\S]*?\.assembly-primer \.primer-sequence-row \.primer-sequence-field__input\s*\{[^}]*height:\s*([0-9.]+)rem/u.exec(
        WORKBENCH_CSS,
      );
    expect(compactHeightMatch, "compact input height").not.toBeNull();
    const compactHeight = Number(compactHeightMatch?.[1]) * rootPx;
    const compactPaddingMatch =
      /@media \(max-width: 1099px\)[\s\S]*?\.assembly-primer \.primer-sequence-row \.primer-sequence-field__input,\s*\.assembly-primer \.primer-sequence-field__decorations\s*\{[^}]*padding-block:\s*0;/u.exec(
        WORKBENCH_CSS,
      );
    expect(compactPaddingMatch, "compact block padding cleared").not.toBeNull();
    const compactGlyphVisible = compactHeight - borderPx - scrollbarHeight;
    expect(
      compactGlyphVisible,
      `compact glyph line ${String(lineHeightPx)}px is clear of the ${String(scrollbarHeight)}px scrollbar (${String(compactGlyphVisible)}px available)`,
    ).toBeGreaterThanOrEqual(lineHeightPx);
    // The decoration layer shares the same block padding as the textarea.
    expect(WORKBENCH_CSS).toMatch(
      /\.primer-sequence-row \.primer-sequence-field__input,\s*\.assembly-primer \.primer-sequence-field__decorations\s*\{[^}]*padding-block:/u,
    );
  });
});

describe("VF06C compact primer-workbench reveal", () => {
  function templateRow(): FragmentRow {
    return {
      rowKey: "row-1",
      kind: "pasted",
      documentId: "",
      name: "Insert template",
      pastedResidues: "ACGT".repeat(30),
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "template",
      design: null,
    };
  }

  function stepProps(overrides: Partial<FragmentsStepProps> = {}): FragmentsStepProps {
    const row = templateRow();
    return {
      rows: [row],
      planned: [],
      documents: [],
      pastedDocument: null,
      offerOrder: [],
      vectorDocumentId: "vec",
      activeRowKey: row.rowKey,
      isGoldenGate: false,
      enzyme: "BsaI",
      entry: "single",
      isTerminalHomology: true,
      canAddDocument: false,
      workspaceNotice: null,
      nestedOpenerRef: { current: null },
      selectionFor: () => null,
      fragmentReportFor: () => null,
      pasteText: "",
      setPasteText: noop,
      pasteError: null,
      addPastedFragment: noop,
      recent: [],
      sourceBusy: false,
      sourceListOpen: null,
      setSourceListOpen: noop,
      pickSource: async () => undefined,
      onSelectFile: async () => null,
      onOpenRecent: async () => null,
      onDropSource: async () => null,
      changeRowSelection: noop,
      noteWorkspaceRefusal: noop,
      addDocumentFragment: noop,
      removeRow: noop,
      moveRow: noop,
      updateRow: noop,
      setCountDialogOpen: noop,
      setOrderDialogOpen: noop,
      editPrimer: noop,
      setActiveRowKey: noop,
      ...overrides,
    };
  }

  it("offers one contextual reveal from the Fragment task context to the workbench cell", () => {
    const html = renderToStaticMarkup(createElement(FragmentsStepPanel, stepProps()));
    expect(html).toContain('data-testid="assembly-primer-workbench-reveal"');
    expect(html).toContain("Jump to primer workbench");
    expect(html).toContain('data-testid="assembly-primer-workbench-reveal-bar"');
    expect(html).toContain('data-testid="assembly-quad-fragments-schematic"');
    expect(html).toContain('data-testid="assembly-row-primers-0"');
    // No return action exists until the reveal opens it.
    expect(html).not.toContain('data-testid="assembly-primer-workbench-back"');
    const revealAt = html.indexOf('data-testid="assembly-primer-workbench-reveal"');
    const workbenchAt = html.indexOf('data-testid="assembly-quad-fragments-schematic"');
    expect(revealAt).toBeGreaterThan(-1);
    expect(workbenchAt).toBeGreaterThan(revealAt);

    const direct = renderToStaticMarkup(
      createElement(
        FragmentsStepPanel,
        stepProps({ rows: [{ ...templateRow(), sourceMode: "direct" }] }),
      ),
    );
    expect(direct).not.toContain('data-testid="assembly-primer-workbench-reveal"');
  });

  it("renders native keyboard reveal and back controls with the 24 px target class contract", () => {
    const reveal = renderToStaticMarkup(
      createElement(PrimerWorkbenchRevealButton, { onReveal: noop }),
    );
    expect(reveal).toContain("<button");
    expect(reveal).toContain('type="button"');
    expect(reveal).toContain('data-testid="assembly-primer-workbench-reveal"');
    expect(reveal).toContain("Jump to primer workbench");
    const back = renderToStaticMarkup(createElement(PrimerWorkbenchRevealBack, { onBack: noop }));
    expect(back).toContain("<button");
    expect(back).toContain('type="button"');
    expect(back).toContain('data-testid="assembly-primer-workbench-back"');
    expect(back).toContain("Back to fragment settings");
  });
});
