/**
 * VR06 readiness/duplicate-control E2E coverage on synthetic fixtures.
 *
 * The coordinator runs this in Electron; these flows assert the real
 * destination/focus outcome (not a tab count): two distinct fragment rows may
 * share a display name and still assemble, with Product and History labels
 * disambiguated by occurrence, and the other refusal flows keep their live
 * controls.
 */
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  activateDocument,
  assembleAttempt,
  choosePrimers,
  chooseRowSource,
  chooseTopology,
  closeAndCleanup,
  createWorkspaceRoot,
  expectDirectLinearVector,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  openView,
  optionValueFor,
  readiness,
  selectFeatureThroughFind,
  settleReadiness,
  showRow,
  waitForScience,
} from "../fixtures/gibson-linear/harness";
import {
  MULTI_B_NAME,
  MULTI_B_WINDOW_FEATURE,
  MULTI_C_NAME,
  MULTI_C_WINDOW_FEATURE,
  MULTI_VECTOR_LENGTH,
  MULTI_VECTOR_NAME,
  ORIENTATION_INSERT_NAME,
  ORIENTATION_VECTOR_NAME,
  writeMultiFixtures,
  writeRefusalFixtures,
} from "../fixtures/gibson-linear/experiment";
import {
  SINGLE_INSERT_A_NAME,
  SINGLE_INSERT_B_NAME,
  writeSingleInsertFixtures,
} from "../fixtures/gibson2/fixtures";
import { VECTOR_LENGTH as PARITY_VECTOR_LENGTH } from "../fixtures/gibson-parity/experiment";
import { writeParityFixtures } from "../fixtures/gibson-parity/workspace";

test.describe.configure({ timeout: 360_000 });

const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

/** Hand-computed BsaI Golden Gate geometry (same fixture shape as assembly.spec). */
const GG_VECTOR = "AAAACCCCGGGGTTTAAGCAGAGACCCCCCCCCCCCCCCCGGTCTCTTTGCTTTTGGGGG";
const GG_VECTOR_NAME = "GG_VECTOR";
const GG_INSERT_A = "GGTCTCTAAGCGGGGCCCCCCATAGAGACC";
const GG_INSERT_B = "GGTCTCTCCATAAAATTTTTTGCAGAGACC";
const GG_INSERT_A_NAME = "GG_INS_A";
const GG_INSERT_B_NAME = "GG_INS_B";
const GOLDEN_GATE_MULTI_MENU = "Golden Gate Assembly — Insert Multiple Fragments…";

/** Open one assembly entry through the real Actions menu. */
async function openAssemblyMenu(page: Page, label: string, item?: string): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const entry = menu.getByRole("menuitem", { name: label, exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  if (item !== undefined) {
    await page
      .getByRole("menu", { name: label })
      .getByRole("menuitem", { name: item, exact: true })
      .click();
  }
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function createDnaDocument(
  page: Page,
  name: string,
  residues: string,
  topology: "linear" | "circular",
  expectedTabs: number,
): Promise<void> {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: /^New DNA or RNA File/ })
    .click();
  const dialog = page.getByTestId("new-document-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("new-document-name").fill(name);
  await dialog.getByTestId("new-document-topology").selectOption(topology);
  await dialog.getByTestId("new-document-sequence").fill(residues);
  await dialog.getByTestId("new-document-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function clickAt(page: Page, canvas: Locator, fraction: number): Promise<void> {
  const box = await canvas.boundingBox();
  if (box === null) throw new Error("canvas has no box");
  await page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2);
}

test("duplicate fragment display names assemble and disambiguate Product and History labels", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeMultiFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, fixtures.vector, 1);
    await openThroughSeam(page, app, fixtures.insertB, 2);
    await openThroughSeam(page, app, fixtures.insertC, 3);
    await activateDocument(page, MULTI_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
    await chooseTopology(dialog, "linear");
    await expectDirectLinearVector(dialog, {
      name: MULTI_VECTOR_NAME,
      length: MULTI_VECTOR_LENGTH,
    });
    await dialog.getByTestId("assembly-tab-fragments").click();
    for (const [index, name, feature] of [
      [0, MULTI_B_NAME, MULTI_B_WINDOW_FEATURE],
      [1, MULTI_C_NAME, MULTI_C_WINDOW_FEATURE],
    ] as const) {
      await showRow(dialog, index);
      await chooseRowSource(dialog, index, name);
      const workspace = dialog.getByTestId("assembly-fragment-workspace");
      await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
      await workspace.getByText(feature, { exact: true }).first().click();
      await expect(dialog.getByTestId(`assembly-row-region-${String(index)}`)).toHaveValue(
        "selection",
      );
      await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
    }
    const sharedName = "Shared insert";
    for (const index of [0, 1] as const) {
      await showRow(dialog, index);
      const nameField = dialog.getByTestId(`assembly-row-name-${String(index)}`);
      await nameField.fill(sharedName);
      await expect(nameField).toHaveValue(sharedName);
    }
    const primerOutcome = await choosePrimers(page, dialog);
    expect(primerOutcome.ok, primerOutcome.ok ? "designed" : primerOutcome.text).toBe(true);
    await dialog.getByTestId("assembly-tab-product").click();
    const science = await waitForScience(dialog);
    expect(
      science.outcome,
      `two distinct sources sharing a name must assemble: ${science.text}`,
    ).toBe("product");
    await expect(dialog.locator('[aria-label="Assembly readiness"]')).not.toContainText(
      "duplicate-fragment",
    );
    const ready = await readiness(dialog);
    expect(ready.phase).toBe("ready");
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
    await expect(dialog.getByTestId("assembly-product-composition-0")).toContainText(
      "Shared insert (#1) (forward) then Shared insert (#2) (forward)",
    );
    await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
      `${MULTI_VECTOR_NAME} (forward) → Shared insert (#1) (forward)`,
    );
    await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
      "Shared insert (#1) (forward) → Shared insert (#2) (forward)",
    );

    const attempt = await assembleAttempt(dialog);
    expect(attempt.outcome, attempt.text).toBe("created");
    await expect(page.getByTestId("status-message")).toContainText("Shared insert (#1)");
    await expect(page.getByTestId("document-tab")).toHaveCount(4);
    await openView(page, "History");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels.join(" ")).toContain("Shared insert (#1)");
    expect(labels.join(" ")).toContain("Shared insert (#2)");
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("non-active multi-row source refusal activates and focuses the failing row", async () => {
  const root = createWorkspaceRoot();
  const { insertA, insertB } = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, PUC19_FIXTURE, 1);
    await openThroughSeam(page, app, insertA, 2);
    await openThroughSeam(page, app, insertB, 3);
    await activateDocument(page, "SYNPUC19CV");
    const revisionBefore = await page.getByTestId("info-document-revision").textContent();
    const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
    await dialog.getByTestId("assembly-tab-vector").click();
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await showRow(dialog, 0);
    await chooseRowSource(dialog, 0, SINGLE_INSERT_A_NAME);
    await dialog.getByTestId("assembly-tab-product").click();

    await expect(dialog.getByTestId("assembly-readiness-product-code")).toHaveText(
      "assembly.wizard.empty-fragment",
    );
    const remedy = dialog.getByTestId("assembly-readiness-product-action");
    await expect(remedy).toHaveText("Choose the insert source");
    await remedy.click();
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-row-activate-1")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(dialog.getByTestId("assembly-fragment-inspector")).toHaveAttribute(
      "data-row-key",
      "row-2",
    );
    const source = dialog.getByTestId("assembly-row-source-1");
    await expect(source).toBeFocused();
    await chooseRowSource(dialog, 1, SINGLE_INSERT_B_NAME);
    await dialog.getByTestId("assembly-tab-product").click();
    await settleReadiness(dialog);
    await expect(dialog.locator('[aria-label="Assembly readiness"]')).not.toContainText(
      "empty-fragment",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
    await dialog.getByTestId("assembly-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    expect(await page.getByTestId("info-document-revision").textContent()).toBe(revisionBefore);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("non-active multi-row range refusal activates the failing row's range editor", async () => {
  const root = createWorkspaceRoot();
  const { insertA, insertB } = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, PUC19_FIXTURE, 1);
    await openThroughSeam(page, app, insertA, 2);
    await openThroughSeam(page, app, insertB, 3);
    await activateDocument(page, "SYNPUC19CV");
    const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
    await dialog.getByTestId("assembly-tab-vector").click();
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await showRow(dialog, 0);
    await chooseRowSource(dialog, 0, SINGLE_INSERT_A_NAME);
    await showRow(dialog, 1);
    await chooseRowSource(dialog, 1, SINGLE_INSERT_B_NAME);
    const workspace = dialog.getByTestId("assembly-fragment-workspace");
    await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
    await workspace
      .getByText("SLOT_INS_B", { exact: true })
      .filter({ visible: true })
      .first()
      .click();
    await expect(dialog.getByTestId("assembly-row-region-1")).toHaveValue("selection");
    await dialog.getByTestId("assembly-row-direct-1").check();
    const canvas = dialog.getByTestId("assembly-fragment-workspace-canvas");
    await expect(canvas).toBeVisible();
    await clickAt(page, canvas, 0.3);
    await expect(workspace).toHaveAttribute("data-selected-kind", "caret");
    await expect(dialog.getByTestId("assembly-row-error-code-1")).toHaveText(
      "assembly.wizard.empty-region",
    );
    await showRow(dialog, 0);
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-readiness-product-code")).toHaveText(
      "assembly.wizard.empty-region",
    );
    const remedy = dialog.getByTestId("assembly-readiness-product-action");
    await expect(remedy).toHaveText("Edit the fragment range");
    await remedy.click();
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-row-activate-1")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const rangeFrom = dialog.getByTestId("assembly-row-range-1-from");
    await expect(rangeFrom).toBeFocused();
    await expect(rangeFrom).toBeVisible();
    await rangeFrom.fill("21");
    await dialog.getByTestId("assembly-row-range-1-to").fill("120");
    await dialog.getByTestId("assembly-row-range-1-apply").click();
    // A valid range clears the row refusal: the error notice (and its code)
    // disappears and the row publishes its planned facts instead.
    await expect(dialog.getByTestId("assembly-row-error-code-1")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-row-facts-1")).toBeVisible();
    await dialog.getByTestId("assembly-tab-product").click();
    await settleReadiness(dialog);
    await expect(dialog.locator('[aria-label="Assembly readiness"]')).not.toContainText(
      "empty-region",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
    await dialog.getByTestId("assembly-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("replace-region empty range opens and focuses the editable vector range in Gibson and HiFi", async () => {
  const root = createWorkspaceRoot();
  const parity = writeParityFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, parity.vector, 1);
    for (const [label, item] of [
      ["Gibson Assembly®", "Insert Fragment…"],
      ["NEBuilder HiFi DNA Assembly®", "Insert Fragment…"],
    ] as const) {
      await selectFeatureThroughFind(page, "REMOVED_SPAN");
      const dialog = await openAssemblyMenu(page, label, item);
      await expect(
        dialog.getByTestId("assembly-gibson-linearization-replace-region"),
      ).toBeChecked();
      const details = dialog.getByTestId("assembly-vector-secondary-details");
      const summary = dialog.getByTestId("assembly-vector-secondary-details-summary");
      if ((await details.getAttribute("open")) === null) await summary.click();
      await expect(details).toHaveAttribute("open", "");
      await dialog.getByTestId("assembly-vector-range-from").fill("1");
      await dialog.getByTestId("assembly-vector-range-to").fill(String(PARITY_VECTOR_LENGTH));
      await dialog.getByTestId("assembly-vector-range-apply").click();
      await expect(dialog.getByTestId("assembly-readiness-vector-code")).toHaveText(
        "assembly.wizard.empty-replaced-region",
      );
      const readiness = dialog.getByTestId("assembly-readiness-vector");
      await expect(readiness).not.toContainText("Choose the vector cut site");
      const remedy = dialog.getByTestId("assembly-readiness-vector-action");
      await expect(remedy).toHaveText("Edit the vector range");
      await expect(remedy).toHaveAttribute("data-remedy-target", "range-editor");
      await summary.click();
      await expect(details).not.toHaveAttribute("open", "");
      await remedy.click();
      await expect(details).toHaveAttribute("open", "");
      const rangeFrom = dialog.getByTestId("assembly-vector-range-from");
      await expect(rangeFrom).toBeFocused();
      await expect(rangeFrom).toBeVisible();
      await expect(rangeFrom).toBeEditable();
      await rangeFrom.fill("89");
      await dialog.getByTestId("assembly-vector-range-to").fill("796");
      await dialog.getByTestId("assembly-vector-range-apply").click();
      await expect(dialog.getByTestId("assembly-readiness-vector")).not.toContainText(
        "empty-replaced-region",
      );
      await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
      await dialog.getByTestId("assembly-cancel").click();
      await expect(dialog).toHaveCount(0);
    }
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("Golden Gate incompatible junction focuses a real reorder control and resolves by moving the row", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root, "light");
  try {
    await createDnaDocument(page, GG_VECTOR_NAME, GG_VECTOR, "circular", 1);
    await createDnaDocument(page, GG_INSERT_A_NAME, GG_INSERT_A, "linear", 2);
    await createDnaDocument(page, GG_INSERT_B_NAME, GG_INSERT_B, "linear", 3);
    await activateDocument(page, GG_VECTOR_NAME);
    const dialog = await openAssemblyMenu(page, GOLDEN_GATE_MULTI_MENU);
    await dialog.getByTestId("assembly-tab-vector").click();
    await dialog
      .getByTestId("assembly-vector-source")
      .selectOption(await optionValueFor(dialog, "assembly-vector-source", GG_VECTOR_NAME));
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    await dialog.getByTestId("assembly-add-document").click();
    for (const [index, name] of [
      [0, GG_INSERT_A_NAME],
      [1, GG_INSERT_B_NAME],
    ] as const) {
      await dialog.getByTestId(`assembly-row-activate-${String(index)}`).click();
      await dialog
        .getByTestId(`assembly-row-source-${String(index)}`)
        .selectOption(await optionValueFor(dialog, `assembly-row-source-${String(index)}`, name));
    }
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");

    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-row-activate-1").click();
    await dialog.getByTestId("assembly-row-up-1").click();
    await dialog.getByTestId("assembly-tab-product").click();
    await settleReadiness(dialog);
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "error",
    );
    await expect(dialog.getByTestId("assembly-readiness-product-code")).toHaveText(
      "science.golden-gate-assembly.incompatible-junction",
    );
    const remedy = dialog.getByTestId("assembly-readiness-product-action");
    await expect(remedy).toHaveText("Reorder or reverse the fragment rows");
    await remedy.click();
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-fragment-inspector")).toHaveAttribute(
      "data-row-key",
      "row-2",
    );
    const moveDown = dialog.getByTestId("assembly-row-down-0");
    await expect(moveDown).toBeFocused();
    await expect(moveDown).toHaveAttribute("data-remedy-focus", "action:fragment-order");
    await moveDown.click();
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-error")).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("candidate-not-declarable readiness copy names user rows with no fake control", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeRefusalFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, fixtures.orientationVector, 1);
    await openThroughSeam(page, app, fixtures.orientationInsert, 2);
    await activateDocument(page, ORIENTATION_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await chooseTopology(dialog, "linear");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, ORIENTATION_INSERT_NAME);
    await dialog.getByTestId("assembly-tab-product").click();
    await settleReadiness(dialog);
    const readiness = dialog.getByTestId("assembly-readiness-product");
    await expect(dialog.getByTestId("assembly-readiness-product-code")).toHaveText(
      "assembly.wizard.candidate-not-declarable",
    );
    await expect(readiness).toContainText(ORIENTATION_INSERT_NAME);
    await expect(readiness).not.toContainText("row-1");
    await expect(readiness).not.toContainText("row-2");
    await expect(readiness).not.toContainText("doc_");
    await expect(readiness).not.toContainText("Fix the plan the message names");
    await expect(dialog.getByTestId("assembly-readiness-product-next")).toContainText(
      "fragment order or orientation",
    );
    await expect(dialog.getByTestId("assembly-readiness-product-action")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
    await dialog.getByTestId("assembly-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("HiFi, In-Fusion and Golden Gate desktop shells keep creation in the lower-right cell", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root, "light");
  try {
    await createDnaDocument(page, "SHELL_DOC", "ACGT".repeat(50), "circular", 1);
    await activateDocument(page, "SHELL_DOC");
    for (const [label, item] of [
      ["NEBuilder HiFi DNA Assembly®", "Insert Fragment…"],
      ["In-Fusion Cloning", "Insert Fragment…"],
      ["Golden Gate Assembly — Insert Fragment…", undefined],
    ] as const) {
      const dialog = await openAssemblyMenu(page, label, item);
      for (const step of ["vector", "fragments", "product"] as const) {
        if (step !== "vector") await dialog.getByTestId(`assembly-tab-${step}`).click();
        const facts = await dialog.evaluate((rootEl) => {
          const footer = rootEl.querySelector<HTMLElement>(".modal__footer");
          const cell = footer?.closest<HTMLElement>('[data-quadrant="validation"]') ?? null;
          return {
            reference: rootEl.classList.contains("assembly-modal--reference"),
            footerCount: rootEl.querySelectorAll(".modal__footer").length,
            directChildOfValidation: footer?.parentElement === cell,
            cellTestId: cell?.getAttribute("data-testid") ?? "",
          };
        });
        expect(facts.reference, `${label} ${step}: reference shell`).toBe(true);
        expect(facts.footerCount, `${label} ${step}: one creation footer`).toBe(1);
        expect(facts.directChildOfValidation, `${label} ${step}: footer in lower-right cell`).toBe(
          true,
        );
        expect(facts.cellTestId).toBe(`assembly-quad-${step}-validation`);
        await expect(dialog.getByTestId("assembly-product-create")).toBeInViewport({ ratio: 1 });
      }
      await dialog.getByTestId("assembly-cancel").click();
      await expect(dialog).toHaveCount(0);
    }
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
