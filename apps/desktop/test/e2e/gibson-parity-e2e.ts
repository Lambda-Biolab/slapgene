/**
 * Interaction helpers for the independent Gibson-parity E2E lane.
 *
 * These drive the real Electron renderer through the app's published test ids
 * and user gestures only. Nothing imports the production planners; the expected
 * values come from `test/fixtures/gibson-parity/experiment.ts`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

export const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "gibson-parity-qa-e2e";
const WINDOW_SIZE = { width: 1400, height: 900 } as const;

export interface ParityApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly root: string;
}

export function createWorkspaceRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-gibson-parity-"));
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

export async function launchParityApp(root: string): Promise<ParityApp> {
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

interface Seam {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
}

async function setSeam(app: ElectronApplication, key: keyof Seam, target: string): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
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

/** Arm the next save picker without opening a File menu command. */
export async function setNextSavePath(app: ElectronApplication, target: string): Promise<void> {
  await setSeam(app, "setNextSavePath", target);
}

export async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextSavePath(app, target);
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

export async function openView(
  page: Page,
  view: "Map" | "Features" | "History" | "Primers" | "Sequence",
): Promise<void> {
  await page
    .locator(".workspace-pane")
    .getByRole("tab", { name: view, exact: true })
    .first()
    .click();
}

/** Open Find, step to the feature, and leave its span selected. */
export async function selectFeatureThroughFind(page: Page, query: string): Promise<void> {
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await page.getByTestId("find-input").fill(query);
  await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
  await page.getByTestId("find-close").click();
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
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

export interface ProductSnapshot {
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

export async function captureProduct(page: Page): Promise<ProductSnapshot> {
  const base = await facts(page);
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
  return { residues, facts: base, features, primers, history };
}

export async function closeAndCleanup(context: ParityApp): Promise<void> {
  await forceExit(context.app);
  rmSync(context.root, { recursive: true, force: true });
}

export function spanText(span: { readonly start: number; readonly end: number }): string {
  return `${String(span.start)}–${String(span.end)}`;
}
