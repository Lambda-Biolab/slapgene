import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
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
 * Cross-view document selection E2E.
 *
 * The document owns one selection. Every mounted view of that document (the
 * circular Map, the Sequence row, both panes of a split) must draw the same
 * selection, and it must survive switching view tabs. Core remains the
 * authority: the assertions read the real OVE selection layer in the second
 * view, not just the Info panel.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "selection-sync-e2e";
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
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-selection-sync-"));
  const dnaTarget = path.join(root, "plasmid.dna");
  copyFileSync(DNA_FIXTURE, dnaTarget);
  return { root, dnaTarget };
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

async function openFileAt(
  page: Page,
  app: ElectronApplication,
  target: string,
  tabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(tabs);
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await openFileAt(page, app, target, 1);
}

async function saveActiveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await app.evaluate((_electron, savePath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextSavePath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextSavePath(savePath);
  }, target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: /^Save As/ })
    .click();
  await expect.poll(() => existsSync(target)).toBe(true);
}

async function clickResidue(target: Locator, x: number): Promise<void> {
  // The OVE toolbar can wrap over the row view in a narrow pane, so click a
  // real residue line rather than a fixed offset from the row's top.
  const line = target
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await target.page().mouse.click(box.x + Math.min(x, box.width - 4), box.y + box.height / 2);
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

function sequenceLayer(target: Locator): Locator {
  return activeSequence(target).locator(
    ".veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)",
  );
}

function mapLayer(target: Locator): Locator {
  return activeMap(target).locator(
    ".veSelectionLayer:not(.veSearchLayer):not(.cutsiteLabelSelectionLayer)",
  );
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

async function selectionSummary(page: Page): Promise<{ spans: number; length: number }> {
  return {
    spans: Number.parseInt(await infoText(page, "info-selection-spans"), 10),
    length: Number.parseInt(await infoText(page, "info-selection-length"), 10),
  };
}

/**
 * Drag across the circular map's ring. The map turns a pointer angle into a
 * residue position, so two points on the ring produce a real range selection
 * through the same gesture path a user takes.
 */
async function dragOnMap(target: Locator): Promise<void> {
  const circle = activeMap(target).locator(".circularViewSvg .veHiddenAxis").first();
  const box = await circle.boundingBox();
  if (box === null) throw new Error("map ring has no box");
  const centreX = box.x + box.width / 2;
  const centreY = box.y + box.height / 2;
  // Stay well inside the circular view: at the 960x640 floor the zoom slider
  // and wrapped toolbar overlap the outer part of the SVG, and a drag there
  // moves a control instead of selecting. The selection angle is independent
  // of the radius, so a point near the sequence ring is equivalent and safe.
  const radius = (Math.min(box.width, box.height) / 2) * 0.4;
  const page = target.page();
  await page.mouse.move(centreX, centreY - radius);
  await page.mouse.down();
  // OVE calls a drag shorter than 200 ms a click and replaces the range with a
  // caret at the release position. Move once to start the drag, hold past that
  // threshold, then finish the arc so the gesture is a real range selection.
  await page.mouse.move(centreX + radius / 2, centreY - radius / 2);
  await page.waitForTimeout(250);
  await page.mouse.move(centreX + radius, centreY, { steps: 12 });
  await page.mouse.up();
}

/**
 * OVE paints with inline styles, so the renderer's strict `style-src 'self'`
 * policy reports a CSP violation on every mount. That noise predates this
 * slice; the assertion is about selection errors and a repeated-command storm,
 * not about the editor's styling. Keep every other console error.
 */
const PRE_EXISTING_CSP_STYLE = /Content Security Policy directive 'style-src 'self''/u;

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !PRE_EXISTING_CSP_STYLE.test(message.text())) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
}

test("draws one document selection in the Map and Sequence views in both directions", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  const consoleErrors = collectConsoleErrors(page);
  try {
    await openFile(page, app, workspace.dnaTarget);
    const primary = pane(page, "primary");
    await expect(activeMap(primary)).toBeVisible();

    // Map -> Sequence. The drag writes a real core range selection.
    await dragOnMap(primary);
    await expect.poll(async () => (await selectionSummary(page)).length).toBeGreaterThan(0);
    const fromMap = await selectionSummary(page);
    expect(fromMap.spans).toBe(1);

    await showView(primary, "Sequence");
    await expect(activeSequence(primary)).toBeVisible();
    const sequenceSelection = sequenceLayer(primary).first();
    await expect(sequenceSelection).toBeVisible();
    // The rendered layer and the core-backed Info panel must name the same
    // residues, whichever intermediate drag step the first poll observed.
    await expect
      .poll(async () => {
        const title = await sequenceSelection.getAttribute("title");
        const match =
          title === null ? null : /Selecting (\d+) bps from (\d+) to (\d+)/u.exec(title);
        if (match === null) return false;
        const list = await infoText(page, "info-selection-list");
        // OVE's layer is 1-based inclusive; core spans are 0-based half-open,
        // so the Info list shows the same selection as `(oveStart-1)–oveEnd`.
        return list.includes(`range ${String(Number(match[2]) - 1)}–${String(Number(match[3]))}`);
      })
      .toBe(true);
    const reconciled = await selectionSummary(page);
    expect(reconciled.spans).toBe(1);
    expect(reconciled.length).toBeGreaterThan(0);

    // Sequence -> Map. Ctrl+A is a shell gesture on the addressed surface; the
    // map must draw the same document range.
    await page.keyboard.press("Control+a");
    await expect.poll(async () => (await selectionSummary(page)).length).toBe(240);
    await expect(sequenceLayer(primary).first()).toBeVisible();
    await showView(primary, "Map");
    await expect(activeMap(primary)).toBeVisible();
    // The Map already had its own earlier drag selection, so a merely visible
    // layer could be that stale range. Name the full-document value the
    // Sequence gesture wrote to prove the reverse fan-out replaced it.
    const mapSelection = mapLayer(primary).first();
    await expect(mapSelection).toBeVisible();
    // The layer and its two carets each carry a title, so read the first.
    await expect(mapSelection.locator("title").first()).toHaveText(
      "Selecting 240 bps from 1 to 240",
    );

    // Switching back keeps the same selection in both directions.
    await showView(primary, "Sequence");
    await expect(sequenceLayer(primary).first()).toHaveAttribute(
      "title",
      /^Selecting 240 bps from 1 to 240$/u,
    );

    expect(consoleErrors).toEqual([]);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a Features table selection lands in both views and survives a tab switch", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  const consoleErrors = collectConsoleErrors(page);
  try {
    await openFile(page, app, workspace.dnaTarget);
    const primary = pane(page, "primary");

    // The last map/sequence view is the table's target surface.
    await showView(primary, "Sequence");
    await showView(primary, "Features");
    const rows = page.getByTestId("features-table").getByTestId("features-table-row");
    await expect(rows.first()).toBeVisible();
    await rows.first().click();
    await expect.poll(async () => (await selectionSummary(page)).spans).toBeGreaterThan(0);

    await showView(primary, "Sequence");
    await expect(sequenceLayer(primary).first()).toBeVisible();
    await showView(primary, "Map");
    await expect(mapLayer(primary).first()).toBeVisible();
    await showView(primary, "Sequence");
    await expect(sequenceLayer(primary).first()).toBeVisible();

    expect(consoleErrors).toEqual([]);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a document selection survives an authority rebuild without a stale range", async () => {
  const workspace = createWorkspace();
  const secondTarget = path.join(workspace.root, "second.dna");
  const secondProject = path.join(workspace.root, "second.sdna");
  copyFileSync(DNA_FIXTURE, secondTarget);
  const { app, page } = await launchApp(workspace);
  const consoleErrors = collectConsoleErrors(page);
  try {
    await openFile(page, app, workspace.dnaTarget);
    const primary = pane(page, "primary");
    await showView(primary, "Sequence");
    await page.keyboard.press("Control+a");
    await expect.poll(async () => (await selectionSummary(page)).length).toBe(240);
    await expect(sequenceLayer(primary).first()).toHaveAttribute(
      "title",
      /^Selecting 240 bps from 1 to 240$/u,
    );

    // A second open is incremental, so give the second document an id the app
    // restores verbatim, close it, and reopen it as a project to force the
    // rebuild: the remounted surface must re-apply the recorded selection.
    await openFileAt(page, app, secondTarget, 2);
    await saveActiveAs(page, app, secondProject);
    await page.getByTestId("document-tab-close").nth(1).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await openFileAt(page, app, secondProject, 2);
    await page.getByTestId("document-tab").nth(0).click();
    await showView(primary, "Sequence");
    await expect(sequenceLayer(primary).first()).toHaveAttribute(
      "title",
      /^Selecting 240 bps from 1 to 240$/u,
    );

    // Replace the range with a caret, rebuild again, and prove the rebuild
    // re-applies the latest value rather than resurrecting the old range.
    await clickResidue(primary, 90);
    await expect.poll(async () => (await selectionSummary(page)).spans).toBe(0);
    const latestCaret = await infoText(page, "info-selection-caret");
    expect(latestCaret).toMatch(/^\d+$/u);
    await expect(sequenceLayer(primary)).toHaveCount(0);

    await page.getByTestId("document-tab-close").nth(1).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await openFileAt(page, app, secondProject, 2);
    await page.getByTestId("document-tab").nth(0).click();
    await showView(primary, "Sequence");
    await expect.poll(async () => infoText(page, "info-selection-caret")).toBe(latestCaret);
    await expect(sequenceLayer(primary)).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("both panes of one document draw the same document selection", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  const consoleErrors = collectConsoleErrors(page);
  try {
    await openFile(page, app, workspace.dnaTarget);
    const primary = pane(page, "primary");
    await primary.getByTestId("pane-split-side-by-side").click();
    const secondary = pane(page, "secondary");
    await showView(primary, "Sequence");
    await showView(secondary, "Sequence");
    await expect(sequenceLayer(secondary)).toHaveCount(0);

    await primary.getByRole("tab", { name: "Sequence", exact: true }).click();
    await page.keyboard.press("Control+a");
    await expect.poll(async () => (await selectionSummary(page)).length).toBe(240);

    // The second pane of the same document draws the same selection without
    // ever being the addressed pane.
    await expect(sequenceLayer(secondary).first()).toBeVisible();
    await expect(sequenceLayer(secondary).first()).toHaveAttribute("title", /Selecting 240 bps/u);

    expect(consoleErrors).toEqual([]);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
