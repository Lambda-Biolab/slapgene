import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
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

/**
 * CU12c: PCR, Mutagenesis and Digest on the shared wizard shell.
 *
 * The dialogs keep their own layout and operations and never grow a fabricated
 * Vector/Fragment/Product wizard; they share the shell's modal chrome, hint
 * disclosure and (for PCR's modes) the ARIA tab strip with roving focus. The
 * pUC19 reference is copied into a temporary workspace, and every assertion
 * checks the real Electron renderer, core authority and in-process science.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "cu12c-shared-dialogs-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const M13_FORWARD = "GTAAAACGACGGCCAGT";
const PUC19_M13_REVERSE = "CAGGAAACAGCTATGAC";
const PUC19_M13_PRODUCT =
  "GTAAAACGACGGCCAGTGAATTCGAGCTCGGTACCCGGGGATCCTCTAGAGTCGACCTGCAGGCATGCAAGCTTGGCGTAATCATGGTCATAGCTGTTTCCTG";

/** Match the shared fixture's documented window sizes. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly puc19: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-cu12c-"));
  const puc19 = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  return { root, userDataDir: path.join(root, "user-data"), puc19 };
}

function launchEnvironment(workspace: Workspace): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  return environment;
}

async function launch(
  workspace: Workspace,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function setNextOpenPath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, next);
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry = page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
}

interface Facts {
  readonly length: string;
  readonly revision: string;
  readonly history: string;
  readonly topology: string;
  readonly dirty: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      revision: text("info-document-revision"),
      history: text("info-document-history"),
      topology: text("info-document-topology"),
      dirty: text("info-document-dirty"),
    };
  });
}

/** Shared shell geometry: one neutral structure, hint disclosure and no quadrants. */
async function expectSharedShellGeometry(dialog: Locator, dialogClass: string): Promise<void> {
  expect(
    await dialog.evaluate(
      (element, className) => element.classList.contains(className),
      dialogClass,
    ),
  ).toBe(true);
  const details = dialog.locator(".assembly-modal__hint");
  await expect(details).toBeVisible();
  const summary = details.locator(":scope > summary");
  await expect(summary).toHaveText("How this step works");
  const summaryHeight = await summary.evaluate((element) => element.getBoundingClientRect().height);
  expect(
    summaryHeight,
    "the hint disclosure summary meets the 24 px pointer-target floor",
  ).toBeGreaterThanOrEqual(24);
  await expect(dialog.locator(".assembly-wizard__panel")).toHaveCount(1);
  await expect(dialog.locator(".assembly-quad")).toHaveCount(0);
  for (const selector of [dialog, dialog.locator(".assembly-wizard__panel")]) {
    const widths = await selector.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(
      widths.scrollWidth - widths.clientWidth,
      "the dialog and its shared panel add no horizontal overflow",
    ).toBeLessThanOrEqual(1);
  }
}

test("PCR uses the shared shell with roving tabs, and cancel/create preserve exact authority", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    const sourceFacts = await facts(page);

    await chooseMenuItem(page, "Actions", /^PCR…$/u);
    const dialog = page.getByTestId("pcr-dialog");
    await expect(dialog).toBeVisible();
    await expectSharedShellGeometry(dialog, "pcr-dialog");

    const tabs = dialog.locator(".assembly-wizard__tabs");
    await expect(tabs).toHaveAttribute("role", "tablist");
    await expect(tabs).toHaveAttribute("aria-label", "PCR mode");
    await expect(dialog.getByRole("tab")).toHaveCount(3);
    const justifyContent = await tabs.evaluate(
      (element) => window.getComputedStyle(element).justifyContent,
    );
    expect(["center", "safe center"]).toContain(justifyContent);

    const amplifyTab = dialog.getByRole("tab", { name: "Amplify" });
    const inverseTab = dialog.getByRole("tab", { name: "Inverse PCR" });
    const overlapTab = dialog.getByRole("tab", { name: "Overlap extension" });
    await expect(amplifyTab).toHaveAttribute("aria-selected", "true");
    await expect(amplifyTab).toHaveAttribute("tabindex", "0");
    await expect(inverseTab).toHaveAttribute("tabindex", "-1");
    await amplifyTab.focus();
    await page.keyboard.press("ArrowRight");
    await expect(inverseTab).toHaveAttribute("aria-selected", "true");
    await expect(inverseTab).toBeFocused();
    await expect(amplifyTab).toHaveAttribute("tabindex", "-1");
    await expect(inverseTab).toHaveAttribute("tabindex", "0");
    await page.keyboard.press("End");
    await expect(overlapTab).toHaveAttribute("aria-selected", "true");
    await expect(overlapTab).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(inverseTab).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Home");
    await expect(amplifyTab).toHaveAttribute("aria-selected", "true");
    await expect(amplifyTab).toBeFocused();

    const panel = dialog.locator('[role="tabpanel"]');
    await expect(panel).toHaveCount(1);
    await expect(panel).toHaveAttribute("id", "pcr-panel");
    await expect(panel).toHaveAttribute("aria-labelledby", "pcr-tab-amplify");
    await expect(panel).toHaveAttribute("data-tab", "amplify");

    const details = dialog.locator(".assembly-modal__hint");
    await expect(dialog.getByTestId("pcr-unavailable")).toBeHidden();
    await details.locator(":scope > summary").click();
    await expect(dialog.getByTestId("pcr-unavailable")).toBeVisible();
    await expect(dialog.getByTestId("pcr-unavailable")).toContainText(
      "longest exact terminal overlap",
    );

    // Cancel after a successful run writes nothing: source unchanged, no tab.
    await dialog.getByTestId("pcr-forward-primer").fill(M13_FORWARD);
    await dialog.getByTestId("pcr-reverse-primer").fill(PUC19_M13_REVERSE);
    await dialog.getByTestId("pcr-run").click();
    await expect(dialog.getByTestId("pcr-product-length")).toHaveText("103 bp");
    await expect(dialog.getByTestId("pcr-product-sequence")).toHaveText(PUC19_M13_PRODUCT);
    const footer = dialog.locator(".modal__footer");
    await footer.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(await facts(page)).toEqual(sourceFacts);

    // Reopen and create: the exact 103 bp product and one provenance History entry.
    await chooseMenuItem(page, "Actions", /^PCR…$/u);
    const reopened = page.getByTestId("pcr-dialog");
    await expect(reopened).toBeVisible();
    await reopened.getByTestId("pcr-forward-primer").fill(M13_FORWARD);
    await reopened.getByTestId("pcr-reverse-primer").fill(PUC19_M13_REVERSE);
    await reopened.getByTestId("pcr-run").click();
    await expect(reopened.getByTestId("pcr-product-length")).toHaveText("103 bp");
    await reopened.getByTestId("pcr-product-create").click();
    await expect(reopened.getByTestId("pcr-created")).toContainText(
      "SYNPUC19CV PCR product 103 bp",
    );
    await expect(reopened.getByTestId("pcr-created")).toContainText("The template is unchanged");
    await page.keyboard.press("Escape");
    await expect(reopened).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    const created = await facts(page);
    expect(created.length).toBe("103 bp");
    expect(created.topology).toBe("linear");
    expect(created.revision).toBe("0");
    expect(created.history).toBe("2");
    await page.getByTestId("document-tab").nth(0).click();
    expect(await facts(page)).toEqual(sourceFacts);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("Mutagenesis uses the shared shell without wizard tabs and closes without a write", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    const sourceFacts = await facts(page);

    await chooseMenuItem(page, "Actions", /^Mutagenesis…$/u);
    const dialog = page.getByTestId("mutagenesis-dialog");
    await expect(dialog).toBeVisible();
    await expectSharedShellGeometry(dialog, "mutagenesis-dialog");
    await expect(dialog.getByRole("tablist")).toHaveCount(0);
    await expect(dialog.locator('[role="tabpanel"]')).toHaveCount(0);
    await expect(dialog.locator(".assembly-wizard__tabs")).toHaveCount(0);
    for (const label of ["Vector", "Fragment", "Product"]) {
      await expect(dialog.getByRole("tab", { name: label })).toHaveCount(0);
    }

    const details = dialog.locator(".assembly-modal__hint");
    await expect(dialog.getByTestId("mutagenesis-limits")).toBeHidden();
    await details.locator(":scope > summary").click();
    await expect(dialog.getByTestId("mutagenesis-limits")).toBeVisible();
    await expect(dialog.getByTestId("mutagenesis-limits")).toContainText(
      "performs no splice, no Tm and no GC arithmetic",
    );
    await expect(dialog.getByTestId("mutagenesis-product-length")).toHaveText("2,686 bp");

    const footer = dialog.locator(".modal__footer");
    await footer.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(await facts(page)).toEqual(sourceFacts);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("Digest uses the shared shell without wizard tabs and keeps cancel/create exact", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    const sourceFacts = await facts(page);

    // Select the documented EcoRI + BamHI pair so the digest's two fragments
    // and their exact lengths are deterministic.
    await chooseMenuItem(page, "Enzymes", /^Choose Enzymes/);
    const picker = page.getByTestId("enzyme-picker-dialog");
    await expect(picker).toBeVisible();
    await picker.getByTestId("enzyme-picker-select-none").click();
    await picker.getByTestId("enzyme-picker-search").fill("eco");
    await picker.getByRole("checkbox", { name: "EcoRI (GAATTC)", exact: true }).check();
    await picker.getByTestId("enzyme-picker-search").fill("GGATCC");
    await picker.getByRole("checkbox", { name: "BamHI (GGATCC)", exact: true }).check();
    await picker.getByTestId("enzyme-picker-done").click();
    await expect(picker).toHaveCount(0);

    await chooseMenuItem(page, "Actions", /^Digest into Fragments/u);
    const dialog = page.getByTestId("digest-dialog");
    await expect(dialog).toBeVisible();
    await expectSharedShellGeometry(dialog, "digest-dialog");
    await expect(dialog.getByRole("tablist")).toHaveCount(0);
    await expect(dialog.locator('[role="tabpanel"]')).toHaveCount(0);
    await expect(dialog.locator(".assembly-wizard__tabs")).toHaveCount(0);
    await expect(dialog.getByRole("heading", { name: "Model and limits" })).toHaveCount(0);
    await expect(dialog.getByTestId("digest-summary")).toContainText(
      "2 fragments from the circular document",
    );
    const rows = dialog
      .getByTestId("digest-fragment-table")
      .getByTestId("digest-fragment-table-row");
    await expect(rows).toHaveCount(2);
    await rows.nth(1).click();
    await expect(dialog.getByTestId("digest-create-hint")).toContainText(
      "fragment 2 (418–396, wraps origin)",
    );
    const footer = dialog.locator(".modal__footer");
    await footer.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(await facts(page)).toEqual(sourceFacts);

    // Reopen and create the 21 bp fragment through the same shell.
    await chooseMenuItem(page, "Actions", /^Digest into Fragments/u);
    const reopened = page.getByTestId("digest-dialog");
    await expect(reopened).toBeVisible();
    await expect(reopened.getByTestId("digest-summary")).toContainText(
      "2 fragments from the circular document",
    );
    const reopenedRows = reopened
      .getByTestId("digest-fragment-table")
      .getByTestId("digest-fragment-table-row");
    await reopenedRows.nth(0).click();
    await expect(reopened.getByTestId("digest-create-hint")).toContainText("fragment 1 (397–417)");
    await reopened.getByTestId("digest-create").click();
    await expect(reopened).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    const created = await facts(page);
    expect(created.length).toBe("21 bp");
    expect(created.topology).toBe("linear");
    expect(created.revision).toBe("0");
    expect(created.history).toBe("2");
    await page.getByTestId("document-tab").nth(0).click();
    expect(await facts(page)).toEqual(sourceFacts);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
