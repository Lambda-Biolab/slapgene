/**
 * Gibson parity E2E: insufficient terminal overlap is refused by name.
 *
 * The direct insert shares only 15 bases at each end. Gibson's documented floor
 * is 20, so the science must refuse; the UI must show the refusal and keep
 * Assemble disabled instead of offering an empty or invented product.
 */
import { expect, test } from "@playwright/test";

import { fixtureConflicts, shortOverlapScenario } from "../fixtures/gibson-parity/experiment";
import { writeParityFixtures } from "../fixtures/gibson-parity/workspace";
import {
  activateDocument,
  closeAndCleanup,
  createWorkspaceRoot,
  launchParityApp,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
} from "./gibson-parity-e2e";

const SHORT_VECTOR_NAME = "SHORT_VEC_synth";
const SHORT_INSERT_NAME = "SHORT_INS_synth";

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
  const scenario = shortOverlapScenario();
  // Guard the fixture itself: 15 shared bases at each end, below the floor.
  expect(scenario.vector.slice(-15)).toBe(scenario.insert.slice(0, 15));
  expect(scenario.insert.slice(-15)).toBe(scenario.vector.slice(0, 15));
});

test("a direct insert with only 15-base ends is refused and Assemble stays disabled", async () => {
  const root = createWorkspaceRoot();
  const fixture = writeParityFixtures(root);
  const { app, page } = await launchParityApp(root);
  try {
    await openThroughSeam(page, app, fixture.shortVector, 1);
    await openThroughSeam(page, app, fixture.shortInsert, 2);
    await activateDocument(page, SHORT_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);

    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", SHORT_INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await expect(dialog.getByTestId("assembly-row-direct-0")).toBeChecked();

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-error-code")).toHaveText(
      "science.gibson-assembly.no-product",
    );
    await expect(dialog.getByTestId("assembly-error")).toContainText(
      "terminal homology of at least 20 bases",
    );
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "error",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
    await expect(dialog.getByTestId("assembly-assemble-reason-code")).toContainText("assembly");
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
