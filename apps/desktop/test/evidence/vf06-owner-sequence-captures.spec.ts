/**
 * Owner-reported Sequence fixes evidence capture (opt-in).
 *
 * Set SLAPGENE_VF06_OWNER_SEQ_CAPTURE_DIR to write real Electron screenshots
 * and facts for the >1,000 bp hover pill fix and the dense-feature overview
 * fix at 1280x800 and 960x640 in light and dark. Uses a temporary copy of the
 * committed synthetic dense vector fixture and a synthetic dense GenBank fixture only.
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { createWorkspaceRoot, launchApp, openThroughSeam } from "../fixtures/gibson-linear/harness";

const OUT = process.env.SLAPGENE_VF06_OWNER_SEQ_CAPTURE_DIR;
test.skip(OUT === undefined, "set SLAPGENE_VF06_OWNER_SEQ_CAPTURE_DIR to run");
test.describe.configure({ timeout: 240_000 });

const DENSE_VECTOR_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/synthetic_dense_vector.dna",
);

const VIEWPORTS = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "960x640", width: 960, height: 640 },
] as const;

async function resize(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(height);
}

async function openSequence(page: Page, app: ElectronApplication, source: string): Promise<void> {
  await openThroughSeam(page, app, source, 1);
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "Sequence", exact: true })
    .click();
  const surface = page.locator('.ove-surface--active[data-panel="sequence"]');
  await expect(surface).toBeVisible();
  await expect(surface.locator(".veRowView")).toBeVisible();
  await expect.poll(async () => surface.locator("[data-row-number]").count()).toBeGreaterThan(0);
}

async function writeCapture(
  page: Page,
  name: string,
  facts: Record<string, unknown>,
): Promise<void> {
  mkdirSync(OUT!, { recursive: true });
  await page.screenshot({ path: path.join(OUT!, `${name}.png`) });
  writeFileSync(
    path.join(OUT!, `${name}.json`),
    `${JSON.stringify({ ...facts, build: process.env.SLAPGENE_BUILD_ID ?? null }, null, 2)}\n`,
    "utf8",
  );
}

function denseGenbank(): string {
  const residues = "ACGT".repeat(900);
  const features = [
    { type: "misc_feature", start: 1, end: 260, label: "UnbrokenDenseFeatureLabelWithoutSpaces" },
    { type: "misc_feature", start: 1, end: 180, label: "tsPurple-DET-F" },
    { type: "misc_feature", start: 6, end: 220, label: "M13-F" },
    { type: "misc_feature", start: 12, end: 240, label: "pIDM-PROM-DET-F" },
    { type: "misc_feature", start: 18, end: 260, label: "DensePromoterVariantOne" },
    { type: "misc_feature", start: 24, end: 280, label: "DensePromoterVariantTwo" },
    { type: "misc_feature", start: 30, end: 290, label: "DenseTerminatorVariantOne" },
    { type: "misc_feature", start: 36, end: 300, label: "DenseTerminatorVariantTwo" },
    { type: "misc_feature", start: 42, end: 290, label: "DenseMarkerVariantOne" },
    { type: "misc_feature", start: 48, end: 280, label: "DenseMarkerVariantTwo" },
    { type: "misc_feature", start: 54, end: 270, label: "DenseReporterVariantOne" },
    { type: "misc_feature", start: 60, end: 260, label: "DenseReporterVariantTwo" },
    { type: "misc_feature", start: 66, end: 250, label: "DenseEnzymeVariantOne" },
    { type: "misc_feature", start: 72, end: 240, label: "DenseEnzymeVariantTwo" },
    { type: "misc_feature", start: 78, end: 230, label: "DenseTagVariantOne" },
    { type: "misc_feature", start: 84, end: 220, label: "DenseTagVariantTwo" },
    { type: "misc_feature", start: 1500, end: 2400, label: "DENSE_TARGET_FEATURE" },
  ];
  const featureLines = features.flatMap((feature) => [
    `     ${feature.type.padEnd(16)}${String(feature.start)}..${String(feature.end)}`,
    `                     /label="${feature.label}"`,
  ]);
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       DENSE_OVERVIEW        ${String(residues.length).padStart(11)} bp    DNA     circular SYN 19-DEC-2026`,
    "DEFINITION  Synthetic dense sequence overview fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

interface RowFacts {
  readonly rowNumber: number;
  readonly bases: number;
  readonly left: number;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
}

interface SequenceFacts {
  readonly view: { readonly left: number; readonly top: number; readonly bottom: number };
  readonly rows: readonly RowFacts[];
}

function chooseHoverTarget(facts: SequenceFacts): {
  readonly rowNumber: number;
  readonly basesPerRow: number;
  readonly x: number;
  readonly y: number;
  readonly expectedBase: number;
} | null {
  const basesPerRow = Math.max(0, ...facts.rows.map((row) => row.bases));
  if (basesPerRow === 0) return null;
  const row = facts.rows.find((candidate) => {
    if (!Number.isInteger(candidate.rowNumber) || candidate.rowNumber <= 0) return false;
    if (candidate.bases !== basesPerRow) return false;
    const y = candidate.top + Math.min(candidate.height / 2, 8);
    return (
      candidate.left >= facts.view.left &&
      candidate.top >= facts.view.top &&
      candidate.bottom <= facts.view.bottom &&
      y >= facts.view.top + 4 &&
      y <= facts.view.bottom - 4
    );
  });
  if (row === undefined) return null;
  return {
    rowNumber: row.rowNumber,
    basesPerRow,
    x: row.left + 2,
    y: row.top + Math.min(row.height / 2, 8),
    expectedBase: row.rowNumber * basesPerRow + 1,
  };
}

for (const theme of ["light", "dark"] as const) {
  for (const viewport of VIEWPORTS) {
    test(`${theme} ${viewport.label}: cursor hover past 1,000 bp`, async () => {
      const root = createWorkspaceRoot();
      const source = path.join(root, "synthetic_dense_vector.dna");
      copyFileSync(DENSE_VECTOR_FIXTURE, source);
      const { app, page } = await launchApp(root, theme);
      try {
        await resize(app, page, viewport.width, viewport.height);
        await openSequence(page, app, source);
        const surface = page.locator('.ove-surface--active[data-panel="sequence"]');
        const rowView = surface.locator(".veRowView");
        await expect
          .poll(async () =>
            rowView.evaluate((element) => element.scrollHeight > element.clientHeight * 2),
          )
          .toBe(true);
        await rowView.evaluate((element) => {
          element.scrollTop = Math.floor(element.scrollHeight * 0.5);
        });
        await expect
          .poll(async () =>
            surface.locator("[data-row-number]").evaluateAll((rows) => {
              const numbers = rows
                .map((row) => Number((row as HTMLElement).dataset["rowNumber"] ?? "NaN"))
                .filter((value) => Number.isFinite(value));
              return numbers.length === 0 ? -1 : Math.min(...numbers);
            }),
          )
          .toBeGreaterThan(0);
        const facts = await surface.evaluate((element): SequenceFacts | null => {
          const view = element.querySelector(".veRowView");
          if (!(view instanceof HTMLElement)) return null;
          const bounds = view.getBoundingClientRect();
          const rowFacts = (row: Element): RowFacts => {
            const sequence = row.querySelector(".ve-row-item-sequence");
            const rect = sequence === null ? null : sequence.getBoundingClientRect();
            const text = row.querySelector(".ve-row-item-sequence text");
            const content = text === null ? "" : (text.textContent ?? "");
            return {
              rowNumber: Number(row.getAttribute("data-row-number")),
              bases: content.replace(/\s/gu, "").length,
              left: rect === null ? -1 : rect.left,
              top: rect === null ? -1 : rect.top,
              bottom: rect === null ? -1 : rect.bottom,
              height: rect === null ? 0 : rect.height,
            };
          };
          return {
            view: { left: bounds.left, top: bounds.top, bottom: bounds.bottom },
            rows: Array.from(element.querySelectorAll("[data-row-number]")).map(rowFacts),
          };
        });
        if (facts === null) throw new Error("sequence row view is not mounted");
        const target = chooseHoverTarget(facts);
        if (target === null) throw new Error("no scrolled full-width sequence row is visible");
        expect(target.expectedBase).toBeGreaterThan(1000);
        await page.mouse.move(target.x, target.y);
        const pill = surface.getByTestId("sequence-hover-position");
        await expect(pill).toBeVisible();
        await expect(pill).toHaveText(String(target.expectedBase));
        await writeCapture(page, `${theme}-${viewport.label}-cursor-position`, {
          theme,
          viewport: { width: viewport.width, height: viewport.height },
          fixture: { file: "synthetic_dense_vector.dna", length: 7235 },
          state: "Sequence view scrolled past 1,000 bp; hover pill reports the true document base",
          rowNumber: target.rowNumber,
          basesPerRow: target.basesPerRow,
          expectedBase: target.expectedBase,
          pillText: ((await pill.textContent()) ?? "").trim(),
          revision: await page.getByTestId("info-document-revision").textContent(),
        });
      } finally {
        await app.close();
        rmSync(root, { recursive: true, force: true });
      }
    });

    test(`${theme} ${viewport.label}: dense feature overview`, async () => {
      const root = createWorkspaceRoot();
      const source = path.join(root, "dense-overview.gb");
      writeFileSync(source, denseGenbank(), "utf8");
      const { app, page } = await launchApp(root, theme);
      try {
        await resize(app, page, viewport.width, viewport.height);
        await openSequence(page, app, source);
        const rowView = page.locator('.ove-surface--active[data-panel="sequence"] .veRowView');
        await rowView.evaluate((element) => {
          element.scrollTop = Math.floor(element.scrollHeight * 0.5);
        });
        const overview = page.getByTestId("sequence-minimap-map");
        await expect(overview).toBeVisible();
        await expect(overview).toHaveAttribute("data-label-groups", "0");
        const geometry = await overview.evaluate((rootElement) => {
          const rectOf = (element: Element): { width: number; height: number } => {
            const rect = element.getBoundingClientRect();
            return { width: rect.width, height: rect.height };
          };
          const canvas = rootElement.querySelector(".static-map-preview__canvas");
          const axis = rootElement.querySelector(".veRowViewAxis");
          const linear = rootElement.querySelector(".veLinearView");
          const bars = [...rootElement.querySelectorAll(".veRowViewAnnotationPosition")].filter(
            (element) => {
              const rect = element.getBoundingClientRect();
              return rect.width > 1 && rect.height > 1;
            },
          ).length;
          const labels = [...rootElement.querySelectorAll("svg text.veLabelText")]
            .map((element) => (element.textContent ?? "").trim())
            .filter((text) => text.length > 0);
          return {
            canvas: canvas === null ? null : rectOf(canvas),
            linear: linear === null ? null : rectOf(linear),
            axis: axis === null ? null : rectOf(axis),
            externalLabelRows: rootElement.querySelectorAll(".veRowViewLabelsContainer").length,
            visibleFeatureBars: bars,
            visibleLabels: labels,
          };
        });
        const prev = page.locator(".sequence-minimap__preview");
        await expect(prev.locator(".veLinearView")).toBeVisible();
        expect(geometry.canvas).not.toBeNull();
        expect(geometry.axis).not.toBeNull();
        expect(geometry.axis!.width).toBeGreaterThan(100);
        expect(geometry.externalLabelRows).toBe(0);
        expect(geometry.visibleFeatureBars).toBeGreaterThanOrEqual(2);
        expect(geometry.visibleLabels.length).toBeGreaterThan(0);
        await writeCapture(page, `${theme}-${viewport.label}-dense-overview`, {
          theme,
          viewport: { width: viewport.width, height: viewport.height },
          fixture: { file: "dense-overview.gb", features: 17, length: 3600, synthetic: true },
          state:
            "Sequence view Overview with many overlapping long-name features; bars and axis visible, external label rows suppressed",
          ...geometry,
          revision: await page.getByTestId("info-document-revision").textContent(),
        });
      } finally {
        await app.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
}
