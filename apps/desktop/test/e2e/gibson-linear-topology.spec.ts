/**
 * Independent Electron acceptance: topology changes in BOTH directions.
 *
 * The same linear vector and linear insert are used throughout.
 *
 *  - Circular first: the insert reverse primer carries the vector's 5' 40
 *    bases as a closing tail; the product is circular with two junctions.
 *  - Switch to Linear: the topology-dependent pair is invalidated, the answer
 *    and selection are cleared, sources and regions remain, and Assemble is
 *    unavailable with a named reason. Redesigning omits the closing tail and
 *    yields a linear product with one junction and two free ends.
 *  - Reverse transition: a fresh dialog declares Linear, designs the pair, then
 *    switches to Circular. The linear pair is invalidated the same way;
 *    redesigning restores the closing tail and the circular product.
 *
 * The expected sequences are plain slices and reverse complements from
 * `test/fixtures/gibson-linear/experiment.ts`.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  HOMOLOGY_LENGTH,
  INSERT_NAME,
  INSERT_SPAN,
  PRODUCT_LENGTH,
  PRODUCT_NAME,
  VECTOR_LENGTH,
  VECTOR_NAME,
  WINDOW_FEATURE,
  fixtureConflicts,
  grouped,
  oracleCircularInsertReverse,
  oracleInsertForward,
  oracleInsertReverse,
  reverseComplement,
  vectorStartArm,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";
import {
  activateDocument,
  assemblyMessages,
  choosePrimers,
  chooseRowSource,
  chooseTopology,
  closeAndCleanup,
  createWorkspaceRoot,
  expectAssembleDisabled,
  expectDirectLinearVector,
  facts,
  junctionCount,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  readRowDesign,
  readTopology,
  readiness,
  settleReadiness,
  showRow,
  waitForScience,
} from "../fixtures/gibson-linear/harness";

test.describe.configure({ timeout: 600_000 });

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

interface RowPair {
  readonly forwardTail: string;
  readonly reverseTail: string;
  readonly forwardLength: number;
  readonly reverseLength: number;
}

/** Open both source documents and leave the vector active. */
async function openDocuments(
  page: Page,
  app: ElectronApplication,
  root: string,
): Promise<{ readonly vector: string; readonly insert: string }> {
  const fixtures = writeTwoPartFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, VECTOR_NAME);
  return fixtures;
}

/** Pick the insert source and its kept interval, then mark it a template. */
async function configureInsertRow(dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await showRow(dialog, 0);
  const workspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
  await workspace.getByText(WINDOW_FEATURE, { exact: true }).first().click();
  await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
  await expect(workspace).toHaveAttribute(
    "data-selected-text",
    `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
  );
  await dialog.getByTestId("assembly-row-template-0").check();
}

/** The vector stays direct; only the insert pair is designed. */
async function designInsertPair(
  page: Page,
  dialog: Locator,
): Promise<{ readonly ok: boolean; readonly row: RowPair | null }> {
  await dialog.getByTestId("assembly-tab-vector").click();
  await expectDirectLinearVector(dialog, { name: VECTOR_NAME, length: VECTOR_LENGTH });
  await configureInsertRow(dialog);
  const designed = await choosePrimers(page, dialog);
  test.info().annotations.push({
    type: "design",
    description: designed.ok ? "designed" : `${designed.code}: ${designed.text}`,
  });
  expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
  if (!designed.ok) return { ok: false, row: null };
  const design = await readRowDesign(dialog, 0);
  return {
    ok: true,
    row: {
      forwardTail: design.forward.tail,
      reverseTail: design.reverse.tail,
      forwardLength: design.forward.binding?.length ?? 0,
      reverseLength: design.reverse.binding?.length ?? 0,
    },
  };
}

/** The topology-dependent pair is gone, not merely hidden. */
async function expectInvalidated(dialog: Locator, direction: string): Promise<void> {
  await expect
    .poll(async () => dialog.getByTestId("assembly-row-primers-summary-0").count(), {
      timeout: 30_000,
    })
    .toBe(0);
  await expect(dialog.getByTestId("assembly-primer-sequence-0")).toHaveCount(0);
  await dialog.getByTestId("assembly-tab-product").click();
  const settled = await settleReadiness(dialog);
  expect(settled?.phase, "the old answer cannot stay Ready").not.toBe("ready");
  await expectAssembleDisabled(dialog);
  const messages = await assemblyMessages(dialog);
  expect(
    messages,
    `${direction}: the dialog must name that the design is topology-dependent`,
  ).toMatch(/redesign|redesigning|topology|linear|circular|stale|invalidat/iu);
  // Sources and regions are kept, so the user can redesign immediately.
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
  await expect(dialog.getByTestId("assembly-row-source-0").locator("option:checked")).toContainText(
    INSERT_NAME,
  );
}

/** Assert the circular candidate: two junctions, the closing one at +0. */
async function expectCircularProduct(dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  expect(science.outcome, science.text).toBe("product");
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  expect(await junctionCount(dialog)).toBe(2);
  await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
    "Junction 2 at 1 (circular offset +0)",
  );
}

/** Assert the linear candidate after redesign: one junction, untailed reverse. */
async function expectLinearProduct(dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  expect(science.outcome, science.text).toBe("product");
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("linear");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${grouped(PRODUCT_LENGTH)} bp`,
  );
  expect(await junctionCount(dialog)).toBe(1);
}

async function createAndClose(page: Page, dialog: Locator): Promise<void> {
  // Product contract: a sole candidate is selected without a radio.
  await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
  expect((await readiness(dialog)).phase).toBe("ready");
  await dialog.getByTestId("assembly-product-create").click();
  await expect(page.getByTestId("status-message")).toContainText("Gibson Assembly of");
  await expect(dialog).toHaveCount(0);
}

test("circular designs are invalidated when Linear is declared, then redesign creates the linear product and the reverse transition behaves the same way", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root);
  try {
    await openDocuments(page, app, root);

    // ------------------------------------------------ Circular design first
    const circularDialog = await openGibsonAssembly(page);
    // GU9: the closing-junction intent lives in the Vector step.
    await circularDialog.getByTestId("assembly-tab-vector").click();
    expect(await readTopology(circularDialog), "circular is the default").toBe("circular");
    await chooseTopology(circularDialog, "circular");
    const closed = await designInsertPair(page, circularDialog);
    expect(closed.ok, "the circular pair must design").toBe(true);
    if (closed.row === null) return;
    test.info().annotations.push({
      type: "circular-pair",
      description: JSON.stringify(closed.row),
    });
    expect(closed.row.forwardTail).toHaveLength(HOMOLOGY_LENGTH);
    expect(closed.row.reverseTail).toHaveLength(HOMOLOGY_LENGTH);
    expect(closed.row.reverseTail).toBe(reverseComplement(vectorStartArm()));
    expect(oracleCircularInsertReverse(closed.row.reverseLength).tail).toBe(
      reverseComplement(vectorStartArm()),
    );
    await expectCircularProduct(circularDialog);

    // ------------------------------------- Switch to Linear: invalidate
    await chooseTopology(circularDialog, "linear");
    expect(await readTopology(circularDialog)).toBe("linear");
    await expectInvalidated(circularDialog, "circular to linear");

    // Redesign on the declared linear topology: no closing tail.
    const linear = await designInsertPair(page, circularDialog);
    expect(linear.ok, "the linear pair must redesign").toBe(true);
    if (linear.row === null) return;
    expect(linear.row.forwardTail).toHaveLength(HOMOLOGY_LENGTH);
    expect(linear.row.reverseTail, "the closing tail is gone after redesign").toBe("");
    expect(oracleInsertForward(linear.row.forwardLength).tail).toBe(linear.row.forwardTail);
    expect(oracleInsertReverse(linear.row.reverseLength).tail).toBe("");
    await expectLinearProduct(circularDialog);
    await createAndClose(page, circularDialog);
    // The linear product is a new, pathless, dirty document: closing it prompts,
    // and Cancel retains the tab instead of silently discarding it.
    await page.getByRole("button", { name: `Close ${PRODUCT_NAME}` }).click();
    const closePrompt = page.getByTestId("close-document-dialog");
    await expect(closePrompt).toBeVisible();
    await expect(closePrompt).toContainText(PRODUCT_NAME);
    await closePrompt.getByTestId("close-document-dialog-cancel").click();
    await expect(closePrompt).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    // The product label contains the vector name, so match the original vector
    // tab by exact accessible name instead of a substring filter.
    const vectorTab = page.getByRole("tab", { name: VECTOR_NAME, exact: true });
    await expect(vectorTab).toHaveCount(1);
    await vectorTab.click();
    await expect(vectorTab).toHaveAttribute("aria-selected", "true");

    // ----------------------------------------- Reverse transition: linear → circular
    const linearDialog = await openGibsonAssembly(page);
    await linearDialog.getByTestId("assembly-tab-product").click();
    expect(await readTopology(linearDialog), "a fresh dialog starts circular").toBe("circular");
    await chooseTopology(linearDialog, "linear");
    const fresh = await designInsertPair(page, linearDialog);
    expect(fresh.ok, "the fresh linear pair must design").toBe(true);
    if (fresh.row === null) return;
    expect(fresh.row.reverseTail).toBe("");

    await chooseTopology(linearDialog, "circular");
    expect(await readTopology(linearDialog)).toBe("circular");
    await expectInvalidated(linearDialog, "linear to circular");

    const reclosed = await designInsertPair(page, linearDialog);
    expect(reclosed.ok, "the circular pair must be redesigned").toBe(true);
    if (reclosed.row === null) return;
    expect(reclosed.row.reverseTail).toBe(reverseComplement(vectorStartArm()));
    expect(oracleCircularInsertReverse(reclosed.row.reverseLength).sequence).toBeDefined();
    await expectCircularProduct(linearDialog);
    await createAndClose(page, linearDialog);

    // The retained linear product stays open beside the new circular product.
    const createdTabs = page.getByTestId("document-tab");
    await expect(createdTabs).toHaveCount(4);
    const lastTab = createdTabs.nth(3);
    await lastTab.click();
    await expect(lastTab).toHaveAttribute("aria-selected", "true");
    // The created document is circular, as declared after the reverse switch.
    await expect(page.getByTestId("info-document-topology")).toHaveText("circular");
    await expect(page.getByTestId("info-document-length")).toHaveText(
      `${String(PRODUCT_LENGTH)} bp`,
    );
    expect((await facts(page)).topology).toBe("circular");
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
