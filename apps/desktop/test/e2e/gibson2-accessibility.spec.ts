/**
 * Accessibility and theme evidence for the new one-insert and primer states.
 *
 * Two themes are launched with the appearance preference already persisted, so
 * the first paint carries the resolved tokens. Each state is audited with the
 * repository's axe rule set (`wcag2a`…`wcag22aa` plus `best-practice`) and
 * captured at the measured viewport. The gate is zero critical or serious
 * violations; moderate and minor counts are recorded, not silenced.
 *
 * The spec does not assert that the single slot exists at open: at the
 * reviewed base it does not, and that finding belongs to
 * `gibson2-single-insert.spec.ts`. Instead it audits whichever Fragment state
 * the build paints, then audits a populated slot, so this file passes on both
 * sides of the single-slot fix while still covering the new surfaces.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

import {
  SINGLE_INSERT_A_NAME,
  SINGLE_VECTOR_NAME,
  fixtureConflicts,
  writeSingleInsertFixtures,
} from "../fixtures/gibson2/fixtures";
import {
  CAPTURE_DIR,
  activateDocument,
  audit,
  axeSource,
  closeAndCleanup,
  createWorkspaceRoot,
  expectNoSeriousViolations,
  fragmentTabLabel,
  insertRowCount,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
  type AxeSummary,
} from "../fixtures/gibson2/harness";

test.describe.configure({ timeout: 240_000 });

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
  mkdirSync(CAPTURE_DIR, { recursive: true });
});

interface StateMeasurement {
  readonly theme: "light" | "dark";
  readonly state: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly insertSlot: number;
  readonly insertRows: number;
  readonly emptyHint: number;
  readonly tabLabel: string;
  readonly boxes: Readonly<Record<string, unknown>>;
  readonly scrolling: Readonly<Record<string, unknown>>;
  readonly sourceControls: Readonly<Record<string, boolean | null>>;
  readonly primerFields: number;
  readonly hybridizationViews: number;
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: axe sweep and captures for the single-slot and primer states`, async () => {
    const root = createWorkspaceRoot();
    const fixtures = writeSingleInsertFixtures(root);
    const { app, page } = await launchApp(root, theme);
    const audits: AxeSummary[] = [];
    const measurements: StateMeasurement[] = [];
    try {
      await page.evaluate(axeSource());
      await openThroughSeam(page, app, fixtures.vector, 1);
      await openThroughSeam(page, app, fixtures.insertA, 2);
      await activateDocument(page, SINGLE_VECTOR_NAME);

      const dialog = await openGibsonAssembly(page);
      await dialog.getByTestId("assembly-tab-fragments").click();

      const measure = async (state: string): Promise<void> => {
        const measured = await page.evaluate(
          ({ themeName, stateName }) => {
            const box = (selector: string): Record<string, number> | null => {
              const element = document.querySelector<HTMLElement>(selector);
              if (element === null) return null;
              const rect = element.getBoundingClientRect();
              return {
                x: Math.round(rect.x),
                y: Math.round(rect.y),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              };
            };
            const scroll = (selector: string): Record<string, unknown> | null => {
              const element = document.querySelector<HTMLElement>(selector);
              if (element === null) return null;
              return {
                clientWidth: element.clientWidth,
                scrollWidth: element.scrollWidth,
                clientHeight: element.clientHeight,
                scrollHeight: element.scrollHeight,
                overflowsHorizontally: element.scrollWidth > element.clientWidth + 1,
                overflowsVertically: element.scrollHeight > element.clientHeight + 1,
              };
            };
            const footer = document.querySelector<HTMLElement>(".modal__footer");
            const configRect = document
              .querySelector<HTMLElement>('[data-testid="assembly-quad-fragments-config"]')
              ?.getBoundingClientRect();
            const visibleInConfig = (selector: string): boolean | null => {
              const element = document.querySelector<HTMLElement>(selector);
              if (element === null || configRect === undefined) return null;
              const rect = element.getBoundingClientRect();
              return rect.top >= configRect.top && rect.bottom <= configRect.bottom;
            };
            return {
              theme: themeName,
              state: stateName,
              viewport: { width: window.innerWidth, height: window.innerHeight },
              insertSlot: document.querySelectorAll('[data-testid="assembly-insert-slot"]').length,
              insertRows: [
                ...document.querySelectorAll<HTMLElement>('[data-testid^="assembly-row-"]'),
              ].filter((node) => /^assembly-row-\d+$/u.test(node.getAttribute("data-testid") ?? ""))
                .length,
              emptyHint: document.querySelectorAll('[data-testid="assembly-fragments-empty"]')
                .length,
              tabLabel:
                document
                  .querySelector<HTMLElement>('[data-testid="assembly-tab-fragments"]')
                  ?.textContent?.trim() ?? "",
              boxes: {
                dialog: box('[data-testid="assembly-dialog"]'),
                workspace: box('[data-testid="assembly-quad-fragments-dna"]'),
                config: box('[data-testid="assembly-quad-fragments-config"]'),
                schematic: box('[data-testid="assembly-quad-fragments-schematic"]'),
                validation: box('[data-testid="assembly-quad-fragments-validation"]'),
                footer: box(".modal__footer"),
                primerDialog: box('[data-testid="assembly-primer-dialog"]'),
                productPanel: box('[data-testid="assembly-product"]'),
                productReadiness: box('[data-testid="assembly-readiness-product"]'),
                productJunctions: box('[data-testid="assembly-junctions"]'),
                productConfigQuadrant: box('[data-testid="assembly-quad-product-config"]'),
                productSchematicQuadrant: box('[data-testid="assembly-quad-product-schematic"]'),
              },
              sourceControls: {
                addDocumentVisible: visibleInConfig('[data-testid="assembly-add-document"]'),
                browseVisible: visibleInConfig('[data-testid="assembly-source-browse-fragments"]'),
                pasteFieldVisible: visibleInConfig('[data-testid="assembly-paste-text"]'),
              },
              scrolling: {
                modalBody: scroll(".modal__body"),
                panel: scroll('[role="tabpanel"]'),
                config: scroll('[data-testid="assembly-quad-fragments-config"]'),
                dialog: scroll('[data-testid="assembly-dialog"]'),
                primerDialog: scroll('[data-testid="assembly-primer-dialog"]'),
                productConfig: scroll('[data-testid="assembly-quad-product-config"]'),
                productSchematic: scroll('[data-testid="assembly-quad-product-schematic"]'),
              },
              footerText: (footer?.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 400),
              primerFields: document.querySelectorAll('[data-testid^="assembly-primer-"]').length,
              hybridizationViews: document.querySelectorAll(
                '[data-testid*="hybrid"], [class*="hybrid"]',
              ).length,
            };
          },
          { themeName: theme, stateName: state },
        );
        measurements.push(measured as StateMeasurement);
        audits.push(await audit(page, `${theme}:${state}`));
        await page.screenshot({ path: path.join(CAPTURE_DIR, `${theme}-${state}.png`) });
      };

      // 1. Whichever Fragment state this build opens with.
      await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveText("Fragment");
      await measure("01-fragment-initial");

      // 2. A populated slot. At the reviewed base the dialog starts empty, so
      //    Add Document supplies the row; after the single-slot fix the row is
      //    already there and only its source is chosen.
      if ((await insertRowCount(dialog)) === 0) {
        await dialog.getByTestId("assembly-add-document").click();
      }
      await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
      const insertValue = await optionValueFor(
        dialog,
        "assembly-row-source-0",
        SINGLE_INSERT_A_NAME,
      );
      await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
      await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText("300 bp");
      await measure("02-fragment-source");

      // 3. The designed-primer dialog, reached by the row's template mode.
      await dialog.getByTestId("assembly-row-template-0").check();
      await dialog.getByTestId("assembly-tab-product").click();
      const choose = dialog.getByTestId("assembly-gibson-choose-primers");
      await expect(choose).toBeEnabled({ timeout: 90_000 });
      await choose.click();
      const primerDialog = page.getByTestId("assembly-primer-dialog");
      await expect(primerDialog).toBeVisible();
      await measure("03-primer-dialog");
      await primerDialog.getByTestId("assembly-primer-overlap-40").check();
      await primerDialog.getByTestId("assembly-primer-choose").click();
      await expect(primerDialog).toHaveCount(0);

      // 4. The designed product state: junction callouts and readiness.
      await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product", {
        timeout: 90_000,
      });
      await measure("04-product");

      for (const summary of audits) expectNoSeriousViolations(summary);
      expect(await fragmentTabLabel(dialog)).toBe("Fragment");

      const blockers = audits.flatMap((summary) =>
        summary.violations.filter(
          (violation) => violation.includes("(critical)") || violation.includes("(serious)"),
        ),
      );
      expect(blockers, "no critical or serious axe violations in any audited state").toEqual([]);
      test.info().annotations.push({
        type: "axe-counts",
        description: audits
          .map(
            (summary) =>
              `${summary.surface} critical=${String(summary.critical)} serious=${String(
                summary.serious,
              )} moderate=${String(summary.moderate)} minor=${String(summary.minor)}`,
          )
          .join(" | "),
      });
    } finally {
      writeFileSync(
        path.join(CAPTURE_DIR, `measurements-${theme}.json`),
        `${JSON.stringify({ theme, measurements, audits }, null, 2)}\n`,
        "utf8",
      );
      await closeAndCleanup({ app, page, root });
    }
  });
}
