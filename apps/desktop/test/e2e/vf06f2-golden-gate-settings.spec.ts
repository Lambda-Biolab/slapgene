/**
 * VF06F2 real-Electron oracle: persisted Golden Gate settings propagate into
 * both wizard entries, the wizard shortcut opens the settings dialog, and a
 * disabled previously chosen enzyme cannot survive as the seed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "vf06f2-golden-gate-settings-e2e";

const GG_VECTOR = "AAAACCCCGGGGTTTAAGCAGAGACCCCCCCCCCCCCCCCGGTCTCTTTGCTTTTGGGGG";
const GG_INSERT = "GGTCTCTAAGCGGGGCCCCTTGCAGAGACC";
const GG_PRODUCT = "TTGCTTTTGGGGGAAAACCCCGGGGTTTAAGCGGGGCCCC";
const GG_VECTOR_NAME = "GG_VECTOR";
const GG_INSERT_NAME = "GG_INSERT";
const GOLDEN_GATE_MENU = "Golden Gate Assembly — Insert Fragment…";
const GOLDEN_GATE_MULTI_MENU = "Golden Gate Assembly — Insert Multiple Fragments…";
const SETTINGS_MENU = "Golden Gate Assembly — Settings…";
const ALL_GOLDEN_GATE_ENZYMES = [
  "BbsI",
  "BfuAI",
  "BsaI",
  "BsmBI",
  "BspQI",
  "BtgZI",
  "Esp3I",
  "PaqCI",
  "SapI",
] as const;

function createWorkspaceRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-f2-"));
}

function launchEnvironment(userDataDir: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

async function launch(
  root: string,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(path.join(root, "user-data")),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry = page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
}

async function createDnaDocument(
  page: Page,
  name: string,
  residues: string,
  topology: "linear" | "circular",
  expectedTabs: number,
): Promise<void> {
  await chooseMenuItem(page, "File", /^New DNA or RNA File/);
  const dialog = page.getByTestId("new-document-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("new-document-name").fill(name);
  await dialog.getByTestId("new-document-topology").selectOption(topology);
  await dialog.getByTestId("new-document-sequence").fill(residues);
  await dialog.getByTestId("new-document-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function activateDocument(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).click();
  await expect(page.getByTestId("document-tab").filter({ hasText: name })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

async function openGoldenGateSettings(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: SETTINGS_MENU, exact: true });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  const dialog = page.getByTestId("golden-gate-settings-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openAssembly(page: Page, label: string): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const entry = page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: label, exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function optionValueFor(dialog: Locator, testId: string, name: string): Promise<string> {
  const value = await dialog
    .getByTestId(testId)
    .locator("option", { hasText: name })
    .first()
    .getAttribute("value");
  expect(value).not.toBeNull();
  return value!;
}

async function enzymeOptions(dialog: Locator): Promise<readonly string[]> {
  return (await dialog.getByTestId("assembly-gg-enzyme-select").locator("option").allTextContents())
    .map((text) => text.trim())
    .filter((text) => text.length > 0);
}

test("Golden Gate settings propagate to both wizard entries and replace a disabled default", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GG_VECTOR_NAME, GG_VECTOR, "circular", 1);
    await createDnaDocument(page, GG_INSERT_NAME, GG_INSERT, "linear", 2);
    await activateDocument(page, GG_VECTOR_NAME);

    // Defaults: all nine enzymes, default BsaI, choose-set when simulating on.
    const defaults = await openGoldenGateSettings(page);
    for (const enzyme of ALL_GOLDEN_GATE_ENZYMES) {
      await expect(defaults.getByTestId(`golden-gate-settings-enzyme-${enzyme}`)).toBeChecked();
    }
    await expect(defaults.getByTestId("golden-gate-settings-default-enzyme")).toHaveValue("BsaI");
    await expect(defaults.getByTestId("golden-gate-settings-choose-set")).toBeChecked();

    // Keep only BsaI + BsmBI enabled; save and verify reopen persistence.
    for (const enzyme of ALL_GOLDEN_GATE_ENZYMES.filter(
      (name) => name !== "BsaI" && name !== "BsmBI",
    )) {
      await defaults.getByTestId(`golden-gate-settings-enzyme-${enzyme}`).uncheck();
    }
    await defaults.getByTestId("golden-gate-settings-save").click();
    await expect(defaults).toHaveCount(0);

    const reopened = await openGoldenGateSettings(page);
    await expect(reopened.getByTestId("golden-gate-settings-enzyme-BsaI")).toBeChecked();
    await expect(reopened.getByTestId("golden-gate-settings-enzyme-BsmBI")).toBeChecked();
    await expect(reopened.getByTestId("golden-gate-settings-enzyme-SapI")).not.toBeChecked();
    await reopened.getByTestId("golden-gate-settings-default-enzyme").selectOption("BsmBI");
    await reopened.getByTestId("golden-gate-settings-save").click();
    await expect(reopened).toHaveCount(0);

    // Single entry: default seed BsmBI, options restricted to enabled set, and
    // its shortcut opens the settings dialog without losing the wizard.
    const single = await openAssembly(page, GOLDEN_GATE_MENU);
    await expect(single.getByTestId("assembly-gg-enzyme-select")).toHaveValue("BsmBI");
    expect(await enzymeOptions(single)).toEqual(["BsaI", "BsmBI"]);
    await single.getByTestId("assembly-gg-settings").click();
    const nested = page.getByTestId("golden-gate-settings-dialog");
    await expect(nested).toBeVisible();
    await nested.getByTestId("golden-gate-settings-cancel").click();
    await expect(nested).toHaveCount(0);
    await expect(single).toBeVisible();

    // Use BsaI for the real single-insert assembly: choose it in the picker.
    await single.getByTestId("assembly-gg-enzyme-select").selectOption("BsaI");
    const vectorValue = await optionValueFor(single, "assembly-vector-source", GG_VECTOR_NAME);
    await single.getByTestId("assembly-vector-source").selectOption(vectorValue);
    await single.getByTestId("assembly-tab-fragments").click();
    await single.getByTestId("assembly-add-document").click();
    const insertValue = await optionValueFor(single, "assembly-row-source-0", GG_INSERT_NAME);
    await single.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await single.getByTestId("assembly-tab-product").click();
    await single.getByTestId("assembly-tab-product").click();
    await expect(single.getByTestId("assembly-product-length-0")).toHaveText("40 bp");
    await expect(single.getByTestId("assembly-product-sequence")).toHaveText(GG_PRODUCT);
    await single.getByRole("button", { name: "Cancel", exact: true }).last().click();
    await expect(single).toHaveCount(0);

    // Multi entry opens on Fragments but its Vector tab carries the same
    // seeded default and restricted picker.
    const multi = await openAssembly(page, GOLDEN_GATE_MULTI_MENU);
    await expect(
      multi.getByRole("heading", { name: "Golden Gate Assembly", exact: true }),
    ).toBeVisible();
    await multi.getByTestId("assembly-tab-vector").click();
    await expect(multi.getByTestId("assembly-gg-enzyme-select")).toHaveValue("BsmBI");
    expect(await enzymeOptions(multi)).toEqual(["BsaI", "BsmBI"]);
    await multi.getByRole("button", { name: "Cancel", exact: true }).last().click();
    await expect(multi).toHaveCount(0);

    // Unchecking the default without choosing a replacement is a named refusal
    // and keeps Save disabled; selecting the remaining enzyme saves.
    const invalid = await openGoldenGateSettings(page);
    await invalid.getByTestId("golden-gate-settings-enzyme-BsmBI").uncheck();
    await expect(invalid.getByTestId("golden-gate-settings-error")).toContainText("default");
    await expect(invalid.getByTestId("golden-gate-settings-save")).toBeDisabled();
    await invalid.getByTestId("golden-gate-settings-default-enzyme").selectOption("BsaI");
    await expect(invalid.getByTestId("golden-gate-settings-error")).toHaveCount(0);
    await invalid.getByTestId("golden-gate-settings-save").click();
    await expect(invalid).toHaveCount(0);

    // A fresh wizard cannot retain the now-disabled former default BsmBI.
    const invalidated = await openAssembly(page, GOLDEN_GATE_MENU);
    await expect(invalidated.getByTestId("assembly-gg-enzyme-select")).toHaveValue("BsaI");
    expect(await enzymeOptions(invalidated)).toEqual(["BsaI"]);
    await invalidated.getByRole("button", { name: "Cancel", exact: true }).last().click();
    await expect(invalidated).toHaveCount(0);

    // chooseSetWhenSimulating=false makes all supported enzymes available for
    // a manual choice while still seeding the saved default.
    const manual = await openGoldenGateSettings(page);
    await manual.getByTestId("golden-gate-settings-choose-set").uncheck();
    await manual.getByTestId("golden-gate-settings-save").click();
    await expect(manual).toHaveCount(0);
    const manualWizard = await openAssembly(page, GOLDEN_GATE_MENU);
    await expect(manualWizard.getByTestId("assembly-gg-enzyme-select")).toHaveValue("BsaI");
    expect(await enzymeOptions(manualWizard)).toEqual([...ALL_GOLDEN_GATE_ENZYMES]);

    // Saving settings through the wizard shortcut reconciles the open wizard:
    // re-enabling the subset and disabling its current enzyme replaces the
    // selection with the saved default instead of leaving stale state behind
    // the narrowed picker.
    await manualWizard.getByTestId("assembly-gg-settings").click();
    const live = page.getByTestId("golden-gate-settings-dialog");
    await expect(live).toBeVisible();
    await live.getByTestId("golden-gate-settings-choose-set").check();
    await live.getByTestId("golden-gate-settings-enzyme-BsmBI").check();
    await live.getByTestId("golden-gate-settings-default-enzyme").selectOption("BsmBI");
    await live.getByTestId("golden-gate-settings-enzyme-BsaI").uncheck();
    await live.getByTestId("golden-gate-settings-save").click();
    await expect(live).toHaveCount(0);
    await expect(manualWizard).toBeVisible();
    await expect(manualWizard.getByTestId("assembly-gg-enzyme-select")).toHaveValue("BsmBI");
    expect(await enzymeOptions(manualWizard)).toEqual(["BsmBI"]);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});
