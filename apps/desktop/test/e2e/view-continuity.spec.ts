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
 * Owner-reported view continuity and opened-file naming.
 *
 * A selection far from base 1 must stay in the field of view when the shell
 * moves between the circular Map, the Sequence row and the linear Map, and an
 * opened `.dna` file must be named after its file instead of `Untitled`.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "view-continuity-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);

/** Match the shared fixture's documented window sizes for this spec too. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly dnaTarget: string;
  readonly genbankTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-view-continuity-"));
  const dnaTarget = path.join(root, "untitled-plasmid.dna");
  const genbankTarget = path.join(root, "pUC19.gb");
  copyFileSync(DNA_FIXTURE, dnaTarget);
  copyFileSync(PUC19_FIXTURE, genbankTarget);
  return { root, dnaTarget, genbankTarget };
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

async function launchApp(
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
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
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

function pane(page: Page, id: "primary" | "secondary"): Locator {
  return page.locator(`[data-testid="workspace-pane"][data-pane-id="${id}"]`);
}

function activeMap(target: Locator): Locator {
  return target.locator('.ove-surface--active[data-panel="map"]');
}

function activeSequence(target: Locator): Locator {
  return target.locator('.ove-surface--active[data-panel="sequence"]');
}

async function showView(
  target: Locator,
  view: "Map" | "Sequence" | "Features" | "Primers",
): Promise<void> {
  await target.getByRole("tab", { name: view, exact: true }).click();
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function intersects(inner: Box, outer: Box): boolean {
  return (
    inner.x + inner.width > outer.x &&
    inner.x < outer.x + outer.width &&
    inner.y + inner.height > outer.y &&
    inner.y < outer.y + outer.height
  );
}

/**
 * The first box of `selection` that sits inside `viewport`'s visible
 * rectangle. A row view only renders rows near its scroll position, so an
 * unrendered selection is an empty list rather than an off-screen box.
 */
async function selectionInside(selection: Locator, viewport: Locator): Promise<boolean> {
  const viewportBox = await viewport.boundingBox();
  if (viewportBox === null) return false;
  for (const box of await selection.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }),
  )) {
    if (box.width > 0 && box.height > 0 && intersects(box, viewportBox)) return true;
  }
  return false;
}

/**
 * Open the Find bar and step to the first match of `query` whose 1-based start
 * is past `after`. The bar replaces the old global result list, so a test that
 * needs one named site walks the matches instead of clicking a row.
 */
async function selectSearchHit(page: Page, query: string, after: number): Promise<void> {
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await page.getByTestId("find-input").fill(query);
  await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
  const countText = (await page.getByTestId("find-count").textContent()) ?? "";
  const total = Number(countText.split(" of ")[1] ?? "1");
  for (let index = 0; index < total; index += 1) {
    const text = await infoText(page, "info-selection-list");
    const match = /range (\d+)–/u.exec(text);
    if (match !== null && Number(match[1]) > after) break;
    await page.getByTestId("find-next").click();
  }
  await page.getByTestId("find-close").click();
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
}

test("keeps a far selection in view across Map, Sequence, Linear and Map", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.genbankTarget);
    const primary = pane(page, "primary");

    // BtsI cuts pUC19 at 0-based 2100 (top), 2120 (bottom) and 592 (bottom).
    // Pick a far hit; the enzyme hit selects on the Map, so the hidden
    // Sequence and Linear surfaces must catch up when they are shown.
    await selectSearchHit(page, "BtsI", 1900);
    await expect(page.getByTestId("info-selection-length")).toHaveText("6");
    const selectionText = await infoText(page, "info-selection-list");
    const parsedSelection = /range (\d+)–(\d+)/u.exec(selectionText);
    expect(parsedSelection).not.toBeNull();
    expect(Number(parsedSelection?.[1])).toBeGreaterThan(1900);
    expect(Number(parsedSelection?.[2])).toBeGreaterThan(2000);
    const revision = await infoText(page, "info-document-revision");
    const history = await infoText(page, "info-document-history");
    const dirty = await infoText(page, "info-document-dirty");

    // Map: the circular selection arc is inside the visible map.
    await showView(primary, "Map");
    await expect(activeMap(primary).locator(".veCircularView")).toBeVisible();
    await expect
      .poll(async () =>
        selectionInside(
          activeMap(primary).locator(
            ".veSelectionLayer:not(.veSearchLayer):not(.cutsiteLabelSelectionLayer)",
          ),
          activeMap(primary).locator(".veCircularView"),
        ),
      )
      .toBe(true);

    // Sequence: the row view must have scrolled the selected residues into the
    // rendered range instead of opening at base 1.
    await showView(primary, "Sequence");
    await expect(activeSequence(primary).locator(".veRowView")).toBeVisible();
    await expect
      .poll(async () =>
        selectionInside(
          activeSequence(primary).locator(
            ".veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)",
          ),
          activeSequence(primary).locator(".veRowView"),
        ),
      )
      .toBe(true);

    // Linear: the fork's LinearView keeps one long row, so the horizontal
    // scroller must be centred on the selected span.
    await showView(primary, "Map");
    await primary.getByRole("radio", { name: "Linear map" }).click();
    await expect(activeMap(primary)).toHaveAttribute("data-map-orientation", "linear");
    await expect(activeMap(primary).locator(".veLinearView")).toBeVisible();
    await expect
      .poll(async () =>
        selectionInside(
          activeMap(primary).locator(
            ".veLinearView .veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)",
          ),
          activeMap(primary).locator(".veLinearView .veRowItemWrapper"),
        ),
      )
      .toBe(true);

    // Zoom the rail until the row overflows, then pan back to the start so the
    // selected span is outside the scroller. Leaving the map and returning must
    // bring the selection back instead of reopening at base 1.
    const zoomIn = activeMap(primary).locator(".veZoomLinearSlider .bp3-icon-plus");
    for (let step = 0; step < 20; step += 1) {
      await zoomIn.click();
      const size = await page.evaluate(() => {
        const wrapper = document.querySelector<HTMLElement>(
          '.ove-surface--active[data-panel="map"] .veLinearView .veRowItemWrapper',
        );
        return wrapper === null
          ? { overflow: 0, viewport: 1 }
          : {
              overflow: wrapper.scrollWidth - wrapper.clientWidth,
              viewport: wrapper.clientWidth,
            };
      });
      if (size.overflow > size.viewport) break;
    }
    await expect(activeMap(primary).locator(".veLinearView")).toHaveClass(/isLinViewZoomed/u);
    // Let the zoom path's own scroll settlement finish before moving the rail.
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const wrapper = document.querySelector<HTMLElement>(
        '.ove-surface--active[data-panel="map"] .veLinearView .veRowItemWrapper',
      );
      if (wrapper === null) throw new Error("rail scroller missing");
      wrapper.scrollLeft = 0;
    });
    await expect
      .poll(async () =>
        selectionInside(
          activeMap(primary).locator(
            ".veLinearView .veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)",
          ),
          activeMap(primary).locator(".veLinearView .veRowItemWrapper"),
        ),
      )
      .toBe(false);
    await showView(primary, "Sequence");
    await expect(activeSequence(primary).locator(".veRowView")).toBeVisible();
    await showView(primary, "Map");
    await expect(activeMap(primary)).toHaveAttribute("data-map-orientation", "linear");
    await expect
      .poll(async () =>
        selectionInside(
          activeMap(primary).locator(
            ".veLinearView .veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)",
          ),
          activeMap(primary).locator(".veLinearView .veRowItemWrapper"),
        ),
      )
      .toBe(true);

    // Back to the circle: the selection is unchanged and no document state
    // (revision, History, dirty marker) moved during any switch.
    await primary.getByRole("radio", { name: "Circular map" }).click();
    await expect(activeMap(primary)).toHaveAttribute("data-map-orientation", "circular");
    await expect(page.getByTestId("info-selection-length")).toHaveText("6");
    await expect(page.getByTestId("info-selection-list")).toContainText(selectionText);
    await expect(page.getByTestId("info-document-revision")).toHaveText(revision);
    await expect(page.getByTestId("info-document-history")).toHaveText(history);
    await expect(page.getByTestId("info-document-dirty")).toHaveText(dirty);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("names an opened .dna file after the file, not Untitled", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await expect(page.getByTestId("document-tab")).toHaveText("untitled-plasmid.dna");
    await expect(page.getByTestId("info-document-name")).toHaveText("untitled-plasmid.dna");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
