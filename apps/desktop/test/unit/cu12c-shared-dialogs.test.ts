/**
 * CU12c: the non-cloning sequence-tool dialogs on the shared shell.
 *
 * The unit suite has no layout engine, so this follows the repository's
 * structure-only pattern: each dialog renders to static markup and the scoped
 * stylesheet is read as text. It pins the shared shell (header, "How this step
 * works" disclosure, one panel, footer) without inventing the Vector/Fragment/
 * Product wizard for mutagenesis or digest, keeps PCR's mode tabs on the shared
 * ARIA tab strip with roving focus, and keeps the existing model-limits content
 * inside the shell's technical disclosure.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft } from "@slapgene/core";

import { DigestDialog } from "../../src/renderer/src/components/DigestDialog";
import { MutagenesisDialog } from "../../src/renderer/src/components/MutagenesisDialog";
import { PcrDialog } from "../../src/renderer/src/components/PcrDialog";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const COMPONENTS_DIR = path.resolve(TEST_DIR, "../../src/renderer/src/components");

function scopedCss(): string {
  try {
    return readFileSync(path.join(COMPONENTS_DIR, "sequence-tool-dialog.css"), "utf8");
  } catch {
    return "";
  }
}

const noop = (): void => undefined;
const onCreate = async (): Promise<null> => null;

const TEMPLATE = moleculeDocumentFromDraft({
  documentId: "cu12c-template",
  name: "Template DNA",
  molecule: "dna",
  topology: "circular",
  residues: "ACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGT",
});

type PcrProps = ComponentProps<typeof PcrDialog>;
type MutagenesisProps = ComponentProps<typeof MutagenesisDialog>;
type DigestProps = ComponentProps<typeof DigestDialog>;

function pcrMarkup(): string {
  const props: PcrProps = {
    documents: [TEMPLATE],
    activeDocument: TEMPLATE,
    initialMode: "amplify",
    busy: false,
    onCreate,
    onClose: noop,
  };
  return renderToStaticMarkup(createElement(PcrDialog, props));
}

function mutagenesisMarkup(): string {
  const props: MutagenesisProps = {
    document: TEMPLATE,
    busy: false,
    onCreate,
    onClose: noop,
  };
  return renderToStaticMarkup(createElement(MutagenesisDialog, props));
}

function digestMarkup(): string {
  const props: DigestProps = {
    document: TEMPLATE,
    enzymeNames: ["EcoRI"],
    busy: false,
    onCreate,
    onClose: noop,
  };
  return renderToStaticMarkup(createElement(DigestDialog, props));
}

/** The `<details>` disclosure block in a markup string. */
function disclosureBlock(markup: string): string {
  const start = markup.indexOf("<details");
  expect(start, "the shared shell renders the hint disclosure").toBeGreaterThanOrEqual(0);
  const end = markup.indexOf("</details>", start);
  expect(end, "the hint disclosure is closed").toBeGreaterThan(start);
  return markup.slice(start, end);
}

/** Shared shell chrome and the neutral single-view panel. */
function expectSharedShell(markup: string, dialogClass: string, prefix: string): void {
  expect(markup).toContain(`class="modal modal--wide ${dialogClass}"`);
  expect(markup).toContain('class="assembly-modal__hint"');
  expect(markup).toContain(`data-testid="${prefix}-hint"`);
  expect(markup).toContain("<summary>How this step works</summary>");
  expect(markup).toContain('class="assembly-wizard__panel"');
  expect(markup).toContain(`id="${prefix}-panel"`);
  expect(markup).not.toContain("assembly-quad");
}

describe("CU12c non-cloning dialogs on the shared shell", () => {
  it("keeps PCR's mode tabs on the shared ARIA tab strip with one labelled panel", () => {
    const markup = pcrMarkup();
    expectSharedShell(markup, "pcr-dialog", "pcr");
    expect(markup).toContain('class="assembly-wizard__tabs"');
    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('aria-label="PCR mode"');
    for (const mode of ["amplify", "inverse", "overlap"] as const) {
      expect(markup).toContain(`id="pcr-tab-${mode}"`);
      expect(markup).toContain(`data-testid="pcr-tab-${mode}"`);
    }
    const activeTab = /<button[^>]*id="pcr-tab-amplify"[^>]*>/u.exec(markup)?.[0] ?? "";
    expect(activeTab).toContain('role="tab"');
    expect(activeTab).toContain('aria-selected="true"');
    expect(activeTab).toContain('aria-controls="pcr-panel"');
    expect(activeTab).toContain('tabindex="0"');
    const inactiveTab = /<button[^>]*id="pcr-tab-inverse"[^>]*>/u.exec(markup)?.[0] ?? "";
    expect(inactiveTab).toContain('aria-selected="false"');
    expect(inactiveTab).toContain('tabindex="-1"');
    expect(markup).toContain('role="tabpanel"');
    expect(markup).toContain('aria-labelledby="pcr-tab-amplify"');
    expect(markup).toContain('data-tab="amplify"');
    expect(markup).not.toContain('id="pcr-mode-panel"');
    expect(disclosureBlock(markup)).toContain('data-testid="pcr-unavailable"');
  });

  it("renders mutagenesis without a tab strip and keeps its limits in the hint disclosure", () => {
    const markup = mutagenesisMarkup();
    expectSharedShell(markup, "mutagenesis-dialog", "mutagenesis");
    expect(markup).not.toContain('role="tablist"');
    expect(markup).not.toContain('role="tabpanel"');
    expect(markup).not.toContain("assembly-wizard__tabs");
    expect(disclosureBlock(markup)).toContain('data-testid="mutagenesis-limits"');
    expect(disclosureBlock(markup)).toContain("Model and limits");
  });

  it("renders digest without a tab strip or fabricated limits panel", () => {
    const markup = digestMarkup();
    expectSharedShell(markup, "digest-dialog", "digest");
    expect(markup).not.toContain('role="tablist"');
    expect(markup).not.toContain('role="tabpanel"');
    expect(markup).not.toContain("assembly-wizard__tabs");
    expect(markup).toContain('data-testid="digest-document"');
    expect(markup).not.toContain("Model and limits");
  });
});

describe("CU12c shared-shell scoped geometry guards", () => {
  it("keeps the 24 px pointer-target floor on the non-cloning hint summaries", () => {
    const css = scopedCss();
    for (const selector of [
      ".pcr-dialog .assembly-modal__hint > summary",
      ".mutagenesis-dialog .assembly-modal__hint > summary",
      ".digest-dialog .assembly-modal__hint > summary",
    ]) {
      expect(css).toContain(selector);
    }
    expect(css).toMatch(
      /\.pcr-dialog \.assembly-modal__hint > summary,\s*\.mutagenesis-dialog \.assembly-modal__hint > summary,\s*\.digest-dialog \.assembly-modal__hint > summary\s*\{[^}]*min-height:\s*var\(--og-space-9\)/u,
    );
    const hintSummaryRule =
      /\.pcr-dialog \.assembly-modal__hint > summary,[\s\S]*?\{([^}]*)\}/u.exec(css)?.[1] ?? "";
    expect(hintSummaryRule, "the summary rule stays present").toContain(
      "min-height: var(--og-space-9)",
    );
    expect(
      hintSummaryRule,
      "the summary keeps the native disclosure marker instead of a flex/grid/block override",
    ).not.toMatch(/display:\s*(?:flex|grid|block)/u);
  });

  it("centers PCR's workflow tabs on the shared strip without adopting the quadrant shell", () => {
    const css = scopedCss();
    expect(css).toMatch(
      /\.pcr-dialog \.assembly-wizard__tabs\s*\{[^}]*justify-content:\s*safe center/u,
    );
    expect(css).not.toContain("assembly-quad");
    expect(css).not.toMatch(/\.assembly-modal\s*\{/u);
  });

  it("keeps the scoped module token-only with no color literals", () => {
    expect(scopedCss()).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
  });
});
