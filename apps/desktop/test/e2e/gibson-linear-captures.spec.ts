/**
 * Light and dark captures of the LINEAR two-part surfaces.
 *
 * Each theme is launched with the appearance preference already persisted, so
 * the first paint carries the resolved tokens. The spec captures the Vector
 * tab after the linear vector pair, the Product tab with the linear candidate,
 * one internal junction and two free ends, and the created document's map.
 *
 * A capture is context, never the proof: every expectation that matters is
 * asserted in `gibson-linear-two-part.spec.ts`.
 */
import { expect, test } from "@playwright/test";

import {
  INSERT_NAME,
  VECTOR_LENGTH,
  VECTOR_NAME,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";
import {
  activateDocument,
  capturePath,
  choosePrimers,
  chooseRowSource,
  chooseTopology,
  closeAndCleanup,
  createWorkspaceRoot,
  expectDirectLinearVector,
  freeEndLabels,
  junctionCount,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  readiness,
  showRow,
  waitForScience,
} from "../fixtures/gibson-linear/harness";

test.describe.configure({ timeout: 480_000 });

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: captures the declared linear topology, pair, junction and product`, async () => {
    const root = createWorkspaceRoot();
    const fixtures = writeTwoPartFixtures(root);
    const { app, page } = await launchApp(root, theme);
    try {
      await openThroughSeam(page, app, fixtures.vector, 1);
      await openThroughSeam(page, app, fixtures.insert, 2);
      await activateDocument(page, VECTOR_NAME);

      const dialog = await openGibsonAssembly(page);
      await chooseTopology(dialog, "linear");
      await dialog.getByTestId("assembly-tab-vector").click();
      await expectDirectLinearVector(dialog, { name: VECTOR_NAME, length: VECTOR_LENGTH });
      await dialog.screenshot({ path: capturePath(`two-part-vector-${theme}.png`) });

      await dialog.getByTestId("assembly-tab-fragments").click();
      await chooseRowSource(dialog, 0, INSERT_NAME);
      await showRow(dialog, 0);
      const workspace = dialog.getByTestId("assembly-fragment-workspace");
      await workspace.getByText(WINDOW_FEATURE, { exact: true }).first().click();
      await dialog.getByTestId("assembly-row-template-0").check();
      const designed = await choosePrimers(page, dialog);
      expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
      if (!designed.ok) return;
      await dialog.screenshot({ path: capturePath(`two-part-fragment-${theme}.png`) });

      await dialog.getByTestId("assembly-tab-product").click();
      const science = await waitForScience(dialog);
      expect(science.outcome, science.text).toBe("product");
      // Product contract: a sole candidate is selected without a radio.
      await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
        "data-selected",
        "true",
      );
      await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
      expect((await readiness(dialog)).phase).toBe("ready");
      expect(await junctionCount(dialog)).toBe(1);
      expect(await freeEndLabels(dialog)).toHaveLength(2);
      await dialog.screenshot({ path: capturePath(`two-part-product-${theme}.png`) });

      await dialog.getByTestId("assembly-product-create").click();
      await expect(page.getByTestId("status-message")).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await page.getByTestId("document-tab").nth(2).click();
      await expect(page.getByTestId("info-document-topology")).toHaveText("linear");
      await page.screenshot({ path: capturePath(`two-part-created-${theme}.png`) });
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}
