/**
 * VF06F2 Golden Gate Settings evidence capture (opt-in).
 *
 * Set SLAPGENE_VF06F2_CAPTURE_DIR to write real Electron screenshots and facts
 * for the Golden Gate Settings dialog and its propagation into the Golden Gate
 * wizard at 1280x800 and 960x640 in light and dark. Uses synthetic DNA
 * documents only.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import { createWorkspaceRoot, launchApp } from "../fixtures/gibson-linear/harness";

const OUT = process.env.SLAPGENE_VF06F2_CAPTURE_DIR;
test.skip(OUT === undefined, "set SLAPGENE_VF06F2_CAPTURE_DIR to run");
test.describe.configure({ timeout: 240_000 });

const GG_VECTOR = "AAAACCCCGGGGTTTAAGCAGAGACCCCCCCCCCCCCCCCGGTCTCTTTGCTTTTGGGGG";
const GG_INSERT = "GGTCTCTAAGCGGGGCCCCTTGCAGAGACC";
const GG_VECTOR_NAME = "GG_VECTOR";
const GG_INSERT_NAME = "GG_INSERT";
const GOLDEN_GATE_MENU = "Golden Gate Assembly — Insert Fragment…";
const SETTINGS_MENU = "Golden Gate Assembly — Settings…";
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

async function openGoldenGateWizard(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: GOLDEN_GATE_MENU, exact: true });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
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

for (const theme of ["light", "dark"] as const) {
  for (const viewport of VIEWPORTS) {
    test(`${theme} ${viewport.label}: Golden Gate Settings dialog`, async () => {
      const root = createWorkspaceRoot();
      const { app, page } = await launchApp(root, theme);
      try {
        await resize(app, page, viewport.width, viewport.height);
        await createDnaDocument(page, GG_VECTOR_NAME, GG_VECTOR, "circular", 1);
        const dialog = await openGoldenGateSettings(page);
        const box = await dialog.boundingBox();
        expect(box).not.toBeNull();
        const enzymes = await dialog
          .locator('[data-testid^="golden-gate-settings-enzyme-"]')
          .count();
        const defaultEnzyme = await dialog
          .getByTestId("golden-gate-settings-default-enzyme")
          .inputValue();
        const chooseSet = await dialog.getByTestId("golden-gate-settings-choose-set").isChecked();
        await writeCapture(page, `${theme}-${viewport.label}-golden-gate-settings`, {
          theme,
          viewport: { width: viewport.width, height: viewport.height },
          state: "Golden Gate Settings dialog with documented defaults",
          enzymes,
          defaultEnzyme,
          chooseSetWhenSimulating: chooseSet,
          dialog: {
            width: Math.round(box!.width),
            height: Math.round(box!.height),
          },
        });
      } finally {
        await app.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  test(`${theme} 1280x800: Golden Gate settings propagated to the wizard`, async () => {
    const root = createWorkspaceRoot();
    const { app, page } = await launchApp(root, theme);
    try {
      await resize(app, page, 1280, 800);
      await createDnaDocument(page, GG_VECTOR_NAME, GG_VECTOR, "circular", 1);
      await createDnaDocument(page, GG_INSERT_NAME, GG_INSERT, "linear", 2);
      const settings = await openGoldenGateSettings(page);
      for (const name of ["BbsI", "BfuAI", "BspQI", "BtgZI", "Esp3I", "PaqCI", "SapI"] as const) {
        await settings.getByTestId(`golden-gate-settings-enzyme-${name}`).uncheck();
      }
      await settings.getByTestId("golden-gate-settings-save").click();
      await expect(settings).toHaveCount(0);
      await page.getByTestId("document-tab").filter({ hasText: GG_VECTOR_NAME }).click();
      const wizard = await openGoldenGateWizard(page);
      const options = (
        await wizard.getByTestId("assembly-gg-enzyme-select").locator("option").allTextContents()
      )
        .map((text) => text.trim())
        .filter((text) => text.length > 0);
      const seededEnzyme = await wizard.getByTestId("assembly-gg-enzyme-select").inputValue();
      await writeCapture(page, `${theme}-1280x800-golden-gate-wizard-settings`, {
        theme,
        viewport: { width: 1280, height: 800 },
        state:
          "Golden Gate wizard seeded from saved default with picker restricted to the enabled subset",
        options,
        seededEnzyme,
        shortcutVisible: await wizard.getByTestId("assembly-gg-settings").isVisible(),
      });
      if (theme === "light") {
        await wizard.getByTestId("assembly-gg-settings").click();
        const layered = page.getByTestId("golden-gate-settings-dialog");
        await expect(layered).toBeVisible();
        await writeCapture(page, "light-1280x800-golden-gate-settings-from-wizard", {
          theme,
          viewport: { width: 1280, height: 800 },
          state:
            "Golden Gate Settings opened from the wizard; settings dialog layered above the suspended wizard",
          wizardSuspended: await page.locator(".assembly-modal").evaluate((element) => {
            const backdrop = element.closest(".modal-backdrop");
            return backdrop instanceof HTMLElement ? backdrop.hidden : false;
          }),
        });
      }
    } finally {
      await app.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
