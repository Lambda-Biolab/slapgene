/**
 * Gibson parity E2E: a direct fragment with adequate terminal overlap.
 *
 * The linear vector's 40-base ends are the insert's opposite ends, so no PCR
 * preparation is needed. The expected product is computed in
 * `test/fixtures/gibson-parity/experiment.ts`, never by the planner under test.
 */
import { expect, test } from "@playwright/test";

import { directScenario, fixtureConflicts } from "../fixtures/gibson-parity/experiment";
import { writeParityFixtures } from "../fixtures/gibson-parity/workspace";
import {
  activateDocument,
  closeAndCleanup,
  createWorkspaceRoot,
  facts,
  launchParityApp,
  openGibsonAssembly,
  openThroughSeam,
  openView,
  optionValueFor,
  renderedSequence,
} from "./gibson-parity-e2e";

const DIRECT_VECTOR_NAME = "DIRECT_VEC_synth";
const DIRECT_INSERT_NAME = "DIRECT_INS_synth";
const PRODUCT_NAME = `Gibson Assembly of ${DIRECT_VECTOR_NAME} + ${DIRECT_INSERT_NAME}`;

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

test("a direct insert with 40-base terminal overlaps assembles into the expected circle", async () => {
  const scenario = directScenario();
  const root = createWorkspaceRoot();
  const fixture = writeParityFixtures(root);
  const { app, page } = await launchParityApp(root);
  try {
    await openThroughSeam(page, app, fixture.directVector, 1);
    await openThroughSeam(page, app, fixture.directInsert, 2);
    await activateDocument(page, DIRECT_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);

    // A linear vector uses the direct path; its whole length is the part.
    await expect(dialog.getByTestId("assembly-gibson-direct-refusal")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-vector-preview-canvas")).toHaveAttribute(
      "data-planned-length",
      String(scenario.vector.length),
    );

    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", DIRECT_INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await expect(dialog.getByTestId("assembly-row-direct-0")).toBeChecked();

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${scenario.product.length.toLocaleString("en-US")} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      scenario.product.slice(0, 120),
    );

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
    // The wizard closes itself; the created product is the visible document.
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);

    await activateDocument(page, PRODUCT_NAME);
    const created = await facts(page);
    expect(created.length).toBe(`${String(scenario.product.length)} bp`);
    expect(created.topology).toBe("circular");
    expect(created.history).toBe("1");
    await openView(page, "Sequence");
    expect(await renderedSequence(page)).toBe(scenario.product);

    // The synthetic direct sources carry no annotations: at this base a
    // direct insert's kept length is not published, so a source feature would
    // make the annotation provenance refuse by name. That limitation is
    // recorded in the ledger, not smuggled into this success case.
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("the minimum-overlap remedy focuses the threshold field", async () => {
  const root = createWorkspaceRoot();
  const fixture = writeParityFixtures(root);
  const { app, page } = await launchParityApp(root);
  try {
    await openThroughSeam(page, app, fixture.directVector, 1);
    await openThroughSeam(page, app, fixture.directInsert, 2);
    await activateDocument(page, DIRECT_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);

    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", DIRECT_INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await expect(dialog.getByTestId("assembly-row-direct-0")).toBeChecked();
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");

    const threshold = dialog.getByTestId("assembly-overlap");
    await expect(threshold).toHaveValue("20");
    await threshold.fill("0");
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "blocked",
    );
    const remedy = dialog.getByTestId("assembly-readiness-product-action");
    await expect(remedy).toHaveText("Fix the minimum overlap");
    await remedy.click();
    await expect(threshold).toBeFocused();
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
