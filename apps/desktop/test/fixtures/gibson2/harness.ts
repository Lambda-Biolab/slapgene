/**
 * Interaction helpers for the independent Gibson acceptance-QA lane.
 *
 * These drive the real Electron renderer through its published test ids and
 * user gestures only. Nothing here imports a production planner; expected
 * values come from `./fixtures.ts`.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/**
 * Capture destination for this lane's screenshots and measurement JSON.
 *
 * The historical directory under `docs/qa/gibson-parity/captures/` is tracked
 * preserved evidence; a rerun must not overwrite it. The default is therefore
 * an ignored work directory (the repo convention for desktop test outputs);
 * set `SLAPGENE_GIBSON2_CAPTURE_DIR` to write captures into a caller-chosen
 * diagnostic directory instead. The names the specs write are unchanged, so a
 * diagnostic directory mirrors the historical layout byte for byte.
 */
export const CAPTURE_DIR =
  process.env.SLAPGENE_GIBSON2_CAPTURE_DIR ??
  path.resolve(REPO_ROOT, ".opencode/work/gibson2-captures");

const BUILD_ID = "gibson2-acceptance-qa-e2e";
export const WINDOW_SIZE = { width: 1280, height: 900 } as const;

export interface AcceptanceApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly root: string;
}

export function createWorkspaceRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-gibson2-qa-"));
}

/**
 * Persist the appearance preference before the first paint, so a theme capture
 * measures the real token values rather than a post-launch repaint.
 */
export function writeAppearance(workspaceRoot: string, appearance: "light" | "dark"): void {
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
            appearance,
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

export async function launchApp(
  root: string,
  appearance: "light" | "dark" | null = null,
): Promise<AcceptanceApp> {
  if (appearance !== null) writeAppearance(root, appearance);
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

/** Arm the next shell open picker; the wizard's Browse ports use the same seam. */
export async function setNextOpenPath(app: ElectronApplication, target: string): Promise<void> {
  await setSeam(app, "setNextOpenPath", target);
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

/**
 * The wizard's numbered insert rows. A row editor's own test id is exactly
 * `assembly-row-<n>`; the many `assembly-row-*-<n>` controls are not rows.
 */
export async function insertRowCount(dialog: Locator): Promise<number> {
  return dialog.evaluate(
    (element) =>
      [...element.querySelectorAll<HTMLElement>('[data-testid^="assembly-row-"]')].filter((node) =>
        /^assembly-row-\d+$/u.test(node.getAttribute("data-testid") ?? ""),
      ).length,
  );
}

/** The Fragment step's tab label exactly as painted. */
export async function fragmentTabLabel(dialog: Locator): Promise<string> {
  return ((await dialog.getByTestId("assembly-tab-fragments").textContent()) ?? "").trim();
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

/** Index of a History node found by label, so a click never depends on order. */
export async function selectHistoryNode(page: Page, pattern: RegExp): Promise<void> {
  const labels = await page.getByTestId("history-label").allTextContents();
  const index = labels.findIndex((label) => pattern.test(label));
  expect(index, `no History node matching ${String(pattern)}`).toBeGreaterThanOrEqual(0);
  await page.getByTestId("history-event").nth(index).click();
}

export async function closeAndCleanup(context: AcceptanceApp): Promise<void> {
  await forceExit(context.app);
  rmSync(context.root, { recursive: true, force: true });
}

/* ------------------------------------------------------------------------- *
 * Accessibility
 * ------------------------------------------------------------------------- */

export const AXE_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22a",
  "wcag22aa",
  "best-practice",
] as const;

export function axeSource(): string {
  return readFileSync(path.join(REPO_ROOT, "node_modules/axe-core/axe.min.js"), "utf8");
}

export interface AxeSummary {
  readonly surface: string;
  readonly critical: number;
  readonly serious: number;
  readonly moderate: number;
  readonly minor: number;
  readonly violations: readonly string[];
}

interface AxeViolation {
  readonly id: string;
  readonly impact: string | null;
  readonly help: string;
  readonly nodes: ReadonlyArray<{ readonly target: readonly string[] }>;
}

export async function audit(page: Page, surface: string): Promise<AxeSummary> {
  const violations = await page.evaluate(
    async (tags) => {
      const axe = (
        window as unknown as {
          axe?: {
            run: (context: unknown, options: unknown) => Promise<{ violations: AxeViolation[] }>;
          };
        }
      ).axe;
      if (axe === undefined) throw new Error("axe-core is not installed");
      const result = await axe.run(document, {
        runOnly: { type: "tag", values: tags },
        resultTypes: ["violations"],
      });
      return result.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        nodes: violation.nodes.map((node) => ({ target: node.target })),
      }));
    },
    [...AXE_TAGS],
  );
  const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  for (const violation of violations) {
    if (violation.impact === null) continue;
    if (violation.impact in counts) {
      counts[violation.impact as keyof typeof counts] += violation.nodes.length;
    }
  }
  return {
    surface,
    ...counts,
    violations: violations.map(
      (violation) =>
        `${violation.id} (${violation.impact ?? "unknown"}): ${violation.nodes
          .map((node) => node.target.join(" "))
          .join(", ")}`,
    ),
  };
}

export function expectNoSeriousViolations(summary: AxeSummary): void {
  const blocking = summary.violations.filter(
    (violation) => violation.includes("(critical)") || violation.includes("(serious)"),
  );
  expect(
    blocking,
    `${summary.surface}: no critical or serious axe violations (moderate ${String(
      summary.moderate,
    )}, minor ${String(summary.minor)})`,
  ).toEqual([]);
}
