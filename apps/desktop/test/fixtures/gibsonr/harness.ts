/**
 * Interaction helpers for the annotation-resilience acceptance lane.
 *
 * These drive the real Electron renderer through published test ids and user
 * gestures only. Nothing here imports a production planner or remapper; every
 * expected value comes from `./fixtures.ts`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";

import { forceExit } from "../../e2e/force-exit";

export const APP_ROOT = path.resolve(__dirname, "../../..");
export const REPO_ROOT = path.resolve(APP_ROOT, "../..");

const BUILD_ID = "gibson-annotation-resilience-e2e";
export const WINDOW_SIZE = { width: 1280, height: 900 } as const;

export interface AcceptanceApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly root: string;
}

export function createWorkspaceRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-gibsonr-qa-"));
}

/** Enable the info panel and the default display flags before the first paint. */
function writeSettings(workspaceRoot: string): void {
  const userDataDir = path.join(workspaceRoot, "user-data");
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        settings: {
          general: { openFilesFullScreen: false },
          display: {
            showInfoPanel: true,
            showFeatureLabels: true,
            showCutsiteLabels: true,
            showReverseStrand: true,
            appearance: "light",
          },
          enzymeSets: { userSets: [] },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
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

export async function launchApp(root: string): Promise<AcceptanceApp> {
  writeSettings(root);
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(path.join(root, "user-data")),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  await app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
    window?.setSize(size.width, size.height);
  }, WINDOW_SIZE);
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(WINDOW_SIZE.width);
  return { app, page, root };
}

interface DialogSeam {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
}

async function setSeam(
  app: ElectronApplication,
  key: keyof DialogSeam,
  target: string | null,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: DialogSeam })
        .__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.target);
    },
    { key, target },
  );
}

export async function openThroughSeam(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setSeam(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

export async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeam(app, "setNextSavePath", target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: "Save As…", exact: true })
    .click();
  await expect(page.getByTestId("status-document-save")).toContainText("Saved");
}

export async function activateDocument(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).click();
  await expect(page.getByTestId("document-tab").filter({ hasText: name })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

export async function openGibsonAssembly(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const entry = menu.getByRole("menuitem", { name: "Gibson Assembly®", exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  await page
    .getByRole("menu", { name: "Gibson Assembly®" })
    .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
    .click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function optionValueFor(
  dialog: Locator,
  testId: string,
  name: string,
): Promise<string> {
  const value = await dialog
    .getByTestId(testId)
    .locator("option", { hasText: name })
    .first()
    .getAttribute("value");
  expect(value, `${testId} has no option named ${name}`).not.toBeNull();
  return value!;
}

export async function openView(
  page: Page,
  view: "Map" | "Features" | "History" | "Primers" | "Sequence",
): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: view, exact: true })
    .click();
}

/* ------------------------------------------------------------------------- *
 * The designed single-insert journey
 * ------------------------------------------------------------------------- */

export interface SingleInsertPlan {
  readonly vectorName: string;
  readonly insertName: string;
  /** The feature whose span becomes the row's selected region. */
  readonly windowFeature: string;
  /** 1-based inclusive source span the wizard prints (e.g. "301..1200"). */
  readonly ampliconText: string;
  /** The SmaI cut the wizard publishes (e.g. "SmaI:603"). */
  readonly siteValue: string;
}

/**
 * Drive the whole Gibson journey up to the Product tab's answer: open both
 * documents, linearize the circular vector at SmaI, select the insert window
 * through its feature, declare the row a PCR template and design the pair with
 * the fixed 40-base overlap option.
 */
export async function planDesignedSingleInsert(
  page: Page,
  app: ElectronApplication,
  fixtures: { readonly vector: string; readonly insert: string },
  plan: SingleInsertPlan,
): Promise<Locator> {
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, plan.vectorName);

  const dialog = await openGibsonAssembly(page);

  // Vector step: restriction linearization at the one SmaI site.
  await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
  await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
  await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue(plan.siteValue);
  await dialog.getByTestId("assembly-gibson-site").selectOption(plan.siteValue);

  // Fragment step: the insert document fills the single slot.
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
  const insertValue = await optionValueFor(dialog, "assembly-row-source-0", plan.insertName);
  await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);

  const workspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
  await workspace
    .getByText(plan.windowFeature, { exact: true })
    .filter({ visible: true })
    .first()
    .click();
  await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
  await expect(workspace).toHaveAttribute("data-selected-text", /residues /u);
  await dialog.getByTestId("assembly-row-template-0").check();

  // Product step: design the pair through the real operation at 40 bases.
  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-gibson-choose-primers").click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);

  // The row now names the designed pair and the amplified source span.
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-row-primers-0")).toContainText("fragment_2_forward");
  await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText(plan.ampliconText, {
    timeout: 60_000,
  });
  await dialog.getByTestId("assembly-tab-product").click();
  return dialog;
}

/** Wait until the science has answered with a product or a named refusal. */
export async function waitForScience(
  dialog: Locator,
): Promise<{ readonly outcome: "product" | "refused"; readonly text: string }> {
  await expect
    .poll(
      async () =>
        (await dialog.getByTestId("assembly-products-summary").count()) +
        (await dialog.getByTestId("assembly-error").count()),
      { timeout: 60_000 },
    )
    .toBeGreaterThan(0);
  if ((await dialog.getByTestId("assembly-error").count()) === 1) {
    return {
      outcome: "refused",
      text: ((await dialog.getByTestId("assembly-error").textContent()) ?? "").trim(),
    };
  }
  return {
    outcome: "product",
    text: ((await dialog.getByTestId("assembly-products-summary").textContent()) ?? "").trim(),
  };
}

/**
 * Click Assemble and wait for the dialog to close (created) or stay open with a
 * named refusal. The created summary is the shell's status line, because the
 * dialog closes on success so the created product is the visible document.
 * The caller asserts which outcome the contract requires.
 */
export async function assembleAttempt(
  dialog: Locator,
): Promise<{ readonly outcome: "created" | "refused"; readonly text: string }> {
  const page = dialog.page();
  await dialog.getByTestId("assembly-product-create").click();
  await expect
    .poll(
      async () =>
        (await dialog.count()) === 0 ||
        (await dialog.getByTestId("assembly-create-error").count()) > 0,
      { timeout: 60_000 },
    )
    .toBe(true);
  if ((await dialog.getByTestId("assembly-create-error").count()) === 1) {
    return {
      outcome: "refused",
      text: ((await dialog.getByTestId("assembly-create-error").textContent()) ?? "").trim(),
    };
  }
  const status = page.getByTestId("status-message");
  await expect(status).toContainText("Created");
  return { outcome: "created", text: ((await status.textContent()) ?? "").trim() };
}

/* ------------------------------------------------------------------------- *
 * Document observations
 * ------------------------------------------------------------------------- */

export interface DocumentFacts {
  readonly length: string;
  readonly topology: string;
  readonly features: string;
  readonly primers: string;
  readonly history: string;
  readonly revision: string;
}

export async function facts(page: Page): Promise<DocumentFacts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      topology: text("info-document-topology"),
      features: text("info-document-features"),
      primers: text("info-document-primers"),
      history: text("info-document-history"),
      revision: text("info-document-revision"),
    };
  });
}

/** The active sequence view's residues, read from the row component's props. */
export async function renderedSequence(page: Page): Promise<string> {
  return page.evaluate(() => {
    const node = document.querySelector('.ove-surface--active[data-panel="sequence"] .veRowView');
    if (node === null) throw new Error("sequence row is not mounted");
    const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    if (fiberKey === undefined) throw new Error("sequence row has no React fiber");
    interface Fiber {
      readonly memoizedProps?: {
        readonly sequence?: unknown;
        readonly sequenceData?: { readonly sequence?: unknown };
      };
      readonly return?: Fiber | null;
    }
    const sequenceOf = (fiber: Fiber): string | null => {
      const candidate =
        fiber.memoizedProps?.sequence ?? fiber.memoizedProps?.sequenceData?.sequence;
      return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    };
    let fiber = (node as unknown as Record<string, unknown>)[fiberKey] as Fiber | null;
    while (fiber !== null && fiber !== undefined) {
      const sequence = sequenceOf(fiber);
      if (sequence !== null) return sequence;
      fiber = fiber.return ?? null;
    }
    throw new Error("sequence row has no sequence prop");
  });
}

export interface DocumentSnapshot {
  readonly residues: string;
  readonly facts: DocumentFacts;
  readonly features: readonly { readonly name: string; readonly location: string }[];
  readonly primers: readonly {
    readonly name: string;
    readonly binding: string;
    readonly strand: string;
  }[];
  readonly history: readonly string[];
}

export async function captureDocument(page: Page): Promise<DocumentSnapshot> {
  await openView(page, "Sequence");
  const residues = await renderedSequence(page);

  await openView(page, "Features");
  const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
  const featureCount = await featureRows.count();
  const features: { name: string; location: string }[] = [];
  for (let index = 0; index < featureCount; index += 1) {
    const row = featureRows.nth(index);
    features.push({
      name: ((await row.getByTestId("feature-name").textContent()) ?? "").trim(),
      location: ((await row.getByTestId("feature-location").textContent()) ?? "").trim(),
    });
  }

  await openView(page, "Primers");
  const primerRows = page.getByTestId("primers-table").getByTestId("primers-table-row");
  const primerCount = await primerRows.count();
  const primers: { name: string; binding: string; strand: string }[] = [];
  for (let index = 0; index < primerCount; index += 1) {
    const row = primerRows.nth(index);
    primers.push({
      name: ((await row.getByTestId("primer-name").textContent()) ?? "").trim(),
      binding: ((await row.getByTestId("primer-binding").textContent()) ?? "").trim(),
      strand: ((await row.getByTestId("primer-strand").textContent()) ?? "").trim(),
    });
  }
  await openView(page, "History");
  const history = await page.getByTestId("history-label").allTextContents();
  return { residues, facts: await facts(page), features, primers, history };
}

export function featureRow(page: Page, name: string): Locator {
  return page
    .getByTestId("features-table")
    .getByTestId("features-table-row")
    .filter({ hasText: name });
}

/**
 * Select a feature row and return every qualifier key and value the inspector
 * shows. The inspector renders qualifiers as inputs, so the text comes from
 * their values rather than their (empty) text content.
 */
export async function featureQualifierText(page: Page, name: string): Promise<string> {
  await openView(page, "Features");
  const row = featureRow(page, name);
  await expect(row).toHaveCount(1);
  await row.click();
  const qualifiers = page.getByTestId("inspector-feature-qualifiers");
  await expect(qualifiers).toBeVisible();
  return page.evaluate(() => {
    const list = document.querySelector('[data-testid="inspector-feature-qualifiers"]');
    if (list === null) return "";
    return [...list.querySelectorAll("input")]
      .map((input) => (input as HTMLInputElement).value)
      .join(" ");
  });
}

export async function closeAndCleanup(context: AcceptanceApp): Promise<void> {
  await forceExit(context.app);
  rmSync(context.root, { recursive: true, force: true });
}
