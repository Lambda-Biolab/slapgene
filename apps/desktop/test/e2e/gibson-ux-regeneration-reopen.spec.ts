/**
 * GU4 / UX-03 independent Electron oracle: committed site-regeneration choices
 * must survive reopen. SYNTHETIC fixtures only.
 *
 * The vector carries one split SmaI site. With both regeneration boxes checked
 * the accepted design restores both half-sites. Reopening the primer dialog must
 * show both selections again; accepting unchanged must not change the oligos,
 * the product preview or the created product's History; Cancel must change
 * nothing at all.
 *
 * This spec is authored red-first at 51dc6c39 (both dialog checkboxes start
 * false). It is not a description of current behaviour.
 */
import { rmSync } from "node:fs";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";

import {
  activateDocument,
  createDnaDocument,
  createWorkspaceRoot,
  openGibsonAssembly,
} from "./gibson-remediation-e2e";
import { captureProduct } from "./gibson-parity-e2e";
import { forceExit } from "./force-exit";

test.describe.configure({ timeout: 360_000 });

const APP_ROOT = path.resolve(__dirname, "../..");
const VECTOR_NAME = "GU4_SMAI_VECTOR";
const INSERT_NAME = "GU4_INSERT";
const PRODUCT_NAME = `Gibson Assembly of ${VECTOR_NAME} + ${INSERT_NAME}`;
/** 200 bp circular vector with SmaI CCCGGG at 60, nick at 63. */
const VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret
/** 60 bp insert, kept whole as the PCR template. */
const INSERT = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";

async function launch(root: string): Promise<{ app: ElectronApplication; page: Page }> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = "gibson-ux-qa-e2e";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = path.join(root, "user-data");
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: environment,
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1280, 800);
  });
  await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1280);
  return { app, page };
}

function optionValue(dialog: Locator, testId: string, name: string): Promise<string | null> {
  return dialog
    .getByTestId(testId)
    .locator("option", { hasText: name })
    .first()
    .getAttribute("value");
}

interface WizardView {
  readonly primers: readonly string[];
  readonly productLength: string;
  readonly productSequence: string;
}

async function readWizardView(dialog: Locator): Promise<WizardView> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  const primers = [
    await dialog.getByTestId("assembly-primer-sequence-0").inputValue(),
    await dialog.getByTestId("assembly-primer-sequence-1").inputValue(),
  ];
  await dialog.getByTestId("assembly-tab-product").click();
  return {
    primers,
    productLength:
      (await dialog.getByTestId("assembly-product-length").textContent())?.trim() ?? "",
    productSequence: (await dialog.getByTestId("assembly-product-sequence").textContent()) ?? "",
  };
}

async function openPreparedWizard(page: Page): Promise<Locator> {
  await createDnaDocument(page, VECTOR_NAME, VECTOR, "circular", 1);
  await createDnaDocument(page, INSERT_NAME, INSERT, "linear", 2);
  await activateDocument(page, VECTOR_NAME);
  const dialog = await openGibsonAssembly(page);
  await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
  await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
  await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:63");
  await dialog.getByTestId("assembly-tab-fragments").click();
  const value = await optionValue(dialog, "assembly-row-source-0", INSERT_NAME);
  expect(value, "the insert source must be listed").not.toBeNull();
  await dialog.getByTestId("assembly-row-source-0").selectOption(value!);
  await dialog.getByTestId("assembly-row-template-0").check();
  await dialog.getByTestId("assembly-tab-product").click();
  return dialog;
}

async function designWithBothSites(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-gibson-choose-primers").click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog
    .getByTestId("assembly-primer-advanced")
    .evaluate((element: HTMLDetailsElement) => {
      element.open = true;
    });
  const upstream = primerDialog.getByTestId("assembly-primer-regenerate-upstream");
  const downstream = primerDialog.getByTestId("assembly-primer-regenerate-downstream");
  await expect(upstream).toBeEnabled();
  await expect(downstream).toBeEnabled();
  await upstream.check();
  await downstream.check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);
}

test("both regeneration selections survive reopen; unchanged accept and Cancel are inert", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    const dialog = await openPreparedWizard(page);
    await designWithBothSites(page, dialog);
    const before = await readWizardView(dialog);

    // Reopen the same committed choice. The checkboxes must be seeded from it.
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const reopened = page.getByTestId("assembly-primer-dialog");
    await expect(reopened).toBeVisible();
    await expect(reopened.getByTestId("assembly-primer-regenerate-upstream")).toBeChecked();
    await expect(reopened.getByTestId("assembly-primer-regenerate-downstream")).toBeChecked();

    // Cancel changes nothing.
    await reopened.getByRole("button", { name: "Cancel" }).first().click();
    await expect(reopened).toHaveCount(0);
    expect(await readWizardView(dialog)).toEqual(before);

    // Accepting the very same choice is molecularly inert.
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    await expect(reopened).toBeVisible();
    await expect(reopened.getByTestId("assembly-primer-regenerate-upstream")).toBeChecked();
    await expect(reopened.getByTestId("assembly-primer-regenerate-downstream")).toBeChecked();
    await reopened.getByTestId("assembly-primer-choose").click();
    await expect(reopened).toHaveCount(0);
    expect(await readWizardView(dialog)).toEqual(before);

    // The created product and its History are the exact committed payload.
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
    const created = await captureProduct(page);
    expect(created.facts.topology).toBe("circular");
    expect(created.history).toHaveLength(2);
    // The PCR that made the insert precedes the assembly that used it.
    expect(created.history[0]).toMatch(/PCR/u);
    expect(created.history[1]).toContain("GIBSON ASSEMBLY");
    expect(created.primers.map((primer) => primer.name)).toEqual([
      "fragment_2_forward",
      "fragment_2_reverse",
    ]);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});
