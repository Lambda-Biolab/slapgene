/**
 * VF06E compact primer-dialog evidence capture (opt-in).
 *
 * Set SLAPGENE_VF06E_CAPTURE_DIR to write real Electron screenshots and facts
 * for the v2 shared-overlap opt-in, compact primer dialog, collapsed Help/
 * Advanced layout, and requested-vs-achieved Product facts. The spec is skipped
 * without the variable and uses synthetic fixtures only.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  activateDocument,
  chooseRowSource,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  selectRowFeature,
  waitForScience,
} from "../fixtures/gibson-linear/harness";
import {
  INSERT_NAME,
  INSERT_SPAN,
  VECTOR_NAME,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";

const OUT = process.env.SLAPGENE_VF06E_CAPTURE_DIR;
test.skip(OUT === undefined, "set SLAPGENE_VF06E_CAPTURE_DIR to run");
test.describe.configure({ timeout: 240_000 });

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

async function openPreferences(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Preferences…" }).click();
  const preferences = page.getByTestId("preferences-dialog");
  await expect(preferences).toBeVisible();
  return preferences;
}

async function enableV2Shared(page: Page): Promise<void> {
  const preferences = await openPreferences(page);
  await preferences.getByTestId("preference-assembly-v2-shared").check();
  await preferences.getByTestId("preferences-save").click();
  await expect(preferences).toHaveCount(0);
}

interface V2DialogFixture {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly root: string;
  readonly dialog: Locator;
  readonly primer: Locator;
}

async function openV2PrimerDialog(theme: "light" | "dark"): Promise<V2DialogFixture> {
  const root = createWorkspaceRoot();
  const fixtures = writeTwoPartFixtures(root);
  const { app, page } = await launchApp(root, theme);
  await enableV2Shared(page);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, VECTOR_NAME);
  const dialog = await openGibsonAssembly(page);
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await selectRowFeature(
    dialog,
    0,
    WINDOW_FEATURE,
    `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
  );
  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-gibson-choose-primers").click();
  const primer = page.getByTestId("assembly-primer-dialog");
  await expect(primer).toBeVisible();
  return { app, page, root, dialog, primer };
}

async function closeFixture(fixture: V2DialogFixture): Promise<void> {
  await fixture.app.close();
  rmSync(fixture.root, { recursive: true, force: true });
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
  for (const viewport of [
    { label: "1280x800", width: 1280, height: 800 },
    { label: "960x640", width: 960, height: 640 },
  ] as const) {
    test(`${theme} ${viewport.label}: compact v2 primer dialog`, async () => {
      const fixture = await openV2PrimerDialog(theme);
      try {
        await resize(fixture.app, fixture.page, viewport.width, viewport.height);
        const { primer } = fixture;
        const box = await primer.boundingBox();
        expect(box).not.toBeNull();
        const help = primer.getByTestId("assembly-primer-help");
        const templatesHelp = primer.getByTestId("assembly-primer-templates-help");
        const advanced = primer.getByTestId("assembly-primer-advanced");
        await expect(templatesHelp).toBeHidden();
        expect(await advanced.evaluate((node) => (node as HTMLDetailsElement).open)).toBe(false);
        expect(box!.width).toBeLessThanOrEqual(620);
        expect(box!.height).toBeLessThanOrEqual(viewport.height - 80);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
        await expect(primer.getByTestId("assembly-primer-overlap-semantics")).toContainText(
          "Shared overlap per junction",
        );
        await expect(
          primer.getByTestId("assembly-primer-overlap-shared-range-unsupported"),
        ).toContainText("assembly.overlap.shared-range-unsupported");
        const file = `${theme}-${viewport.label}-primer-dialog-compact`;
        await writeCapture(fixture.page, file, {
          theme,
          viewport: { width: viewport.width, height: viewport.height },
          fixture: { vector: VECTOR_NAME, insert: INSERT_NAME, synthetic: true },
          state: "v2 shared-overlap opt-in; compact primer dialog with Help and Advanced collapsed",
          dialog: {
            width: Math.round(box!.width),
            height: Math.round(box!.height),
            x: Math.round(box!.x),
            y: Math.round(box!.y),
          },
          helpOpen: await help.evaluate((node) => (node as HTMLDetailsElement).open),
          advancedOpen: await advanced.evaluate((node) => (node as HTMLDetailsElement).open),
        });
      } finally {
        await closeFixture(fixture);
      }
    });
  }
}

test("light 1280x800: primer dialog Help and Preferences evidence", async () => {
  const fixture = await openV2PrimerDialog("light");
  try {
    await resize(fixture.app, fixture.page, 1280, 800);
    const { page, primer } = fixture;
    await primer.getByTestId("assembly-primer-help").locator("summary").click();
    await expect(primer.getByTestId("assembly-primer-templates-help")).toBeVisible();
    const helpBox = await primer.boundingBox();
    expect(helpBox).not.toBeNull();
    await writeCapture(page, "light-1280x800-primer-dialog-help-open", {
      theme: "light",
      viewport: { width: 1280, height: 800 },
      fixture: { vector: VECTOR_NAME, insert: INSERT_NAME, synthetic: true },
      state: "compact primer dialog with Help open; prose stays in the collapsed disclosure",
      dialog: {
        width: Math.round(helpBox!.width),
        height: Math.round(helpBox!.height),
      },
      helpOpen: true,
    });
    await primer.getByTestId("assembly-primer-help").locator("summary").click();
    await expect(primer.getByTestId("assembly-primer-templates-help")).toBeHidden();
    await primer.getByTestId("assembly-primer-close").click();
    await expect(primer).toHaveCount(0);
    await fixture.dialog.getByRole("button", { name: "Cancel", exact: true }).last().click();
    await expect(fixture.dialog).toHaveCount(0);
    const preferences = await openPreferences(page);
    await expect(preferences.getByTestId("preference-assembly-v2-shared")).toBeChecked();
    await writeCapture(page, "light-1280x800-preferences-v2-opt-in", {
      theme: "light",
      viewport: { width: 1280, height: 800 },
      state: "Preferences General with shared overlap per junction explicitly opted in",
      v2Checked: await preferences.getByTestId("preference-assembly-v2-shared").isChecked(),
    });
  } finally {
    await closeFixture(fixture);
  }
});

test("light 1280x800: requested shared overlap vs achieved product facts", async () => {
  const fixture = await openV2PrimerDialog("light");
  try {
    await resize(fixture.app, fixture.page, 1280, 800);
    const { dialog, page, primer } = fixture;
    const fixed = primer.getByTestId("assembly-primer-overlap-fixed-length");
    await fixed.fill("41");
    await primer.getByTestId("assembly-primer-choose").click();
    await expect(primer).toHaveCount(0, { timeout: 90_000 });
    const outcome = await waitForScience(dialog);
    expect(outcome.outcome).toBe("product");
    const details = dialog.getByTestId("assembly-product-preview-details");
    await details.locator("summary").click();
    await expect(details).toHaveAttribute("open", "");
    const facts = dialog.getByTestId("assembly-product-inspector-junction-facts");
    await expect(facts).toContainText("requested shared 41 bp", { timeout: 90_000 });
    await details.scrollIntoViewIfNeeded();
    const factsText = ((await facts.textContent()) ?? "").replace(/\s+/gu, " ").trim();
    await writeCapture(page, "light-1280x800-product-requested-achieved", {
      theme: "light",
      viewport: { width: 1280, height: 800 },
      fixture: { vector: VECTOR_NAME, insert: INSERT_NAME, synthetic: true },
      state: "v2 shared-overlap Product with requested shared 41 bp and achieved junction facts",
      requestedShared: 41,
      factsText,
    });
  } finally {
    await closeFixture(fixture);
  }
});
