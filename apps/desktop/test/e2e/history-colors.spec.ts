import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
 * G14b History Colors E2E.
 *
 * One real typed `replace` is recorded through Edit ▸ Paste over a selection,
 * then its History event is selected. The graph's product and ancestor maps and
 * the live map are asserted through the OVE fork's own rendered layer classes
 * (`.history-color--replaced` / `.history-color--inserted` inside
 * `.veSelectionLayer` groups), so a custom drawing would fail the test.
 *
 * It also proves the highlight is a view value: the document revision and
 * History count do not move, a document selection stays drawn underneath the
 * highlight, and selecting an imported event without a typed operation names
 * `history.colors-unavailable` instead of guessing spans.
 *
 * The suite runs at the shared minimum (960x640) and large (1600x1000) windows
 * when `SLAPGENE_E2E_WINDOW_SIZE` selects them.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g14b-history-colors-e2e";
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const JOINED_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/joined_features.embl",
);
const RESIDUES = 240;
const AXE_SOURCE = readFileSync(
  path.join(APP_ROOT, "../../node_modules/axe-core/axe.min.js"),
  "utf8",
);
const AXE_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22a",
  "wcag22aa",
  "best-practice",
] as const;
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly target: string;
  readonly joined: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g14b-"));
  const target = path.join(root, "plasmid.dna");
  const joined = path.join(root, "joined_features.embl");
  copyFileSync(DNA_FIXTURE, target);
  copyFileSync(JOINED_FIXTURE, joined);
  return { root, target, joined };
}

function launchEnvironment(workspace: Workspace): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = path.join(workspace.root, "user-data");
  return environment;
}

async function launch(workspace: Workspace): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
}> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(AXE_SOURCE);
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

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function info(page: Page, testId: string): Promise<string> {
  const locator = page.getByTestId(testId);
  if ((await locator.count()) === 0) return "absent";
  return (await locator.first().textContent())?.trim() ?? "";
}

async function writeClipboard(app: ElectronApplication, text: string): Promise<void> {
  await app.evaluate(({ clipboard }, value) => {
    clipboard.writeText(value);
  }, text);
}

async function sequenceLine(page: Page): Promise<Locator> {
  return page.locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer').first();
}

/** Click one base, then shift-click another: OVE's own range gesture. */
async function selectRange(page: Page, from: number, to: number): Promise<void> {
  const line = await sequenceLine(page);
  await expect(line).toBeVisible();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  const y = box.y + box.height / 2;
  await page.mouse.click(box.x + Math.min(from, box.width - 4), y);
  await page.keyboard.down("Shift");
  await page.mouse.click(box.x + Math.min(to, box.width - 4), y);
  await page.keyboard.up("Shift");
  await expect.poll(async () => info(page, "info-selection-spans")).toBe("1");
}

async function pasteOverSelection(page: Page, app: ElectronApplication): Promise<number> {
  const before = Number(await info(page, "info-selection-length"));
  await writeClipboard(app, "AAA");
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Edit menu" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Paste", exact: true }).click();
  // Paste asks for the Insert Bases confirmation; this clipboard is plain text,
  // so there is nothing to transfer and the dialog only confirms the edit.
  const dialog = page.getByTestId("insert-bases-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("insert-bases-transfer")).toBeDisabled();
  await dialog.getByTestId("insert-bases-insert").click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => info(page, "info-document-length"))
    .toBe(`${String(RESIDUES - before + 3)} bp`);
  return before;
}

async function toggleGraph(page: Page): Promise<void> {
  const toggle = page.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(page.getByTestId("history-graph")).toBeVisible();
}

function mapSurface(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="map"]');
}

/** Select one Features-table row, which applies its location as the selection. */
async function selectFeature(page: Page, name: string): Promise<void> {
  await openView(page, "Features");
  const row = page
    .getByTestId("features-table")
    .getByTestId("features-table-row")
    .filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await row.click();
}

test("History Colors draw the replaced and inserted regions on the graph maps and the live map", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);

    // One typed `replace`: select a real range and paste a shorter sequence.
    await openView(page, "Sequence");
    await selectRange(page, 40, 140);
    await pasteOverSelection(page, app);

    // A document selection that must survive the highlight.
    await selectRange(page, 20, 80);
    await openView(page, "Map");
    const map = mapSurface(page);
    await expect(map.locator(".veSelectionLayer")).toHaveCount(1);

    const revision = await info(page, "info-document-revision");
    const historyCount = await info(page, "info-document-history");

    await openView(page, "History");
    await toggleGraph(page);
    const events = page.getByTestId("history-event");
    await expect(events).toHaveCount(2);
    // The current event is the replace; selecting it is the only control.
    await events.nth(1).click();
    await expect(events.nth(1)).toHaveAttribute("aria-selected", "true");

    // The legend names both colours, so colour is not the only carrier.
    const legend = page.getByTestId("history-colors-legend");
    await expect(legend).toBeVisible();
    await expect(legend).toContainText("Replaced or removed");
    await expect(legend).toContainText("Inserted");
    await expect(page.getByTestId("history-colors-count")).not.toBeEmpty();

    // Product map: the replaced extent in red and the new residues in blue.
    const product = page.getByTestId("history-product-map");
    await expect(product.locator(".history-color--replaced").first()).toBeVisible();
    await expect(product.locator(".history-color--inserted").first()).toBeVisible();

    // Ancestor map: the removal only. The inserted residues do not exist there.
    const ancestor = page.getByTestId("history-node-map").first();
    await expect(ancestor).toBeVisible();
    await expect(ancestor.locator(".history-color--replaced").first()).toBeVisible();
    await expect(ancestor.locator(".history-color--inserted")).toHaveCount(0);

    // The graph surface is axe-clean with the legend and layers on screen.
    await expect(page.locator(".bp3-toast-message")).toHaveCount(0, {
      timeout: 15_000,
    });
    const violations = await page.evaluate(
      async (tags) => {
        const scoped = window as unknown as {
          axe?: {
            run: (
              context: unknown,
              options: unknown,
            ) => Promise<{
              violations: readonly {
                readonly id: string;
                readonly impact: string | null;
                readonly nodes: readonly unknown[];
              }[];
            }>;
          };
        };
        if (scoped.axe === undefined) throw new Error("axe-core is not installed");
        const result = await scoped.axe.run(document, {
          runOnly: { type: "tag", values: tags },
          resultTypes: ["violations"],
        });
        return result.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          count: violation.nodes.length,
          nodes: violation.nodes.slice(0, 3).map((node) => {
            const detail = node as unknown as {
              readonly html?: string;
              readonly target?: readonly (string | number)[];
            };
            return { html: detail.html ?? "", target: detail.target ?? [] };
          }),
        }));
      },
      [...AXE_TAGS],
    );
    expect(
      violations.filter(
        (violation) => violation.impact === "critical" || violation.impact === "serious",
      ),
    ).toEqual([]);

    // The live map shows the same two colours. The document selection keeps its
    // own layer, so the highlight merges instead of replacing it.
    await openView(page, "Map");
    await expect(map.locator(".history-color--replaced").first()).toBeVisible();
    await expect(map.locator(".history-color--inserted").first()).toBeVisible();
    await expect(map.locator(".veSelectionLayer")).toHaveCount(3);

    // Selecting the imported root event has no typed operation to colour: the
    // named refusal replaces the legend, and the live map drops the highlight.
    await openView(page, "History");
    await events.nth(0).click();
    await expect(events.nth(0)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("history-colors-unavailable")).toHaveAttribute(
      "data-refusal-code",
      "history.colors-unavailable",
    );
    await expect(page.getByTestId("history-colors-legend")).toHaveCount(0);

    await openView(page, "Map");
    await expect(map.locator(".history-color--replaced")).toHaveCount(0);
    await expect(map.locator(".history-color--inserted")).toHaveCount(0);
    await expect(map.locator(".veSelectionLayer")).toHaveCount(1);

    // Selecting an event is a view value: the revision and History are untouched.
    expect(await info(page, "info-document-revision")).toBe(revision);
    expect(await info(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a joined selection keeps both layers beside the two History Colors", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.joined);

    // A deterministic typed `replace`: the single-range feature names the span,
    // so the paste edits exactly 150..170 and leaves the joined features intact.
    await selectFeature(page, "reverse single");
    await openView(page, "Sequence");
    await expect.poll(async () => info(page, "info-selection-spans")).toBe("1");
    await pasteOverSelection(page, app);

    // The imported joined CDS selects two disjoint spans on the map.
    await selectFeature(page, "alpha");
    await openView(page, "Map");
    const map = mapSurface(page);
    await expect.poll(async () => info(page, "info-selection-spans")).toBe("2");
    await expect(map.locator(".veSelectionLayer")).toHaveCount(2);
    const historyCount = await info(page, "info-document-history");

    await openView(page, "History");
    await toggleGraph(page);
    const events = page.getByTestId("history-event");
    await expect(events).toHaveCount(2);
    await events.nth(1).click();
    await expect(page.getByTestId("history-colors-legend")).toBeVisible();

    // Two joined-selection layers plus the replaced and inserted highlight: the
    // persistent channel merges, it never replaces the selection.
    await openView(page, "Map");
    await expect(map.locator(".veSelectionLayer")).toHaveCount(4);
    await expect(map.locator(".history-color--replaced").first()).toBeVisible();
    await expect(map.locator(".history-color--inserted").first()).toBeVisible();

    // A different joined selection clears the highlight and keeps its own pair.
    await selectFeature(page, "reverse join");
    await openView(page, "Map");
    await expect.poll(async () => info(page, "info-selection-spans")).toBe("2");
    await expect(map.locator(".history-color--replaced")).toHaveCount(0);
    await expect(map.locator(".history-color--inserted")).toHaveCount(0);
    await expect(map.locator(".veSelectionLayer")).toHaveCount(2);
    expect(await info(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
