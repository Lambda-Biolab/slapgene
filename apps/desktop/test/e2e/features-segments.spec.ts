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
 * G02 feature segments and metadata.
 *
 * Every case drives the real Electron renderer, the real core authority and the
 * real `packages/formats` codecs. The only seam is the documented main-process
 * open/save path provider. The committed fixtures are pUC19 (`tests/data`,
 * 2,686 bp circular) and `joined_features.embl` (`packages/formats/test`,
 * 240 bp circular with joins and circular wraps), copied into a temporary
 * workspace so nothing shipped is modified.
 *
 * Harness protocol (PR #791): the workspace, the launch, the document open and
 * the view open happen in `beforeEach`, outside every case body. A case that
 * still needs a marker calls `test.fail()` only after its own preconditions, so
 * a harness error can never be swallowed by the marker. Every case here is now
 * green and carries no marker, which also means Playwright reports a stale
 * marker as "passed unexpectedly" instead of hiding it.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g02-feature-segments-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const JOINED_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/joined_features.embl",
);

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
  readonly joined: string;
}

interface Harness {
  readonly workspace: Workspace;
  readonly app: ElectronApplication;
  readonly page: Page;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g02-"));
  const puc19 = path.join(root, "pUC19.gb");
  const joined = path.join(root, "joined_features.embl");
  copyFileSync(PUC19_FIXTURE, puc19);
  copyFileSync(JOINED_FIXTURE, joined);
  return { root, userDataDir: path.join(root, "user-data"), puc19, joined };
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
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
  });
  await page.bringToFront();
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      // setSize takes two numbers; passing one point object throws
      // "Insufficient number of arguments" inside the main process.
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  return { app, page };
}

let active: Harness | null = null;

/**
 * Launch and open a fixture outside any expected-failure marker.
 *
 * The harness is published before the open, so a failed open still tears the
 * app down in `afterEach` instead of leaking an Electron process.
 */
async function startHarness(fixture: "puc19" | "joined"): Promise<Harness> {
  const workspace = createWorkspace();
  const launched = await launchApp(workspace);
  active = { workspace, app: launched.app, page: launched.page };
  await openFile(launched.page, launched.app, workspace[fixture]);
  return active;
}

function current(): Harness {
  if (active === null) {
    throw new Error("The E2E harness was not started by beforeEach");
  }
  return active;
}

test.afterEach(async () => {
  if (active === null) return;
  const { app, workspace } = active;
  active = null;
  try {
    await forceExit(app);
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

type Seam = {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
};

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
        .__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs = 1,
): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  const item = await menuItem(page, "File", "Save As…");
  await item.click();
  await expect.poll(() => existsSync(target)).toBe(true);
}

async function closeActive(page: Page): Promise<void> {
  await page.keyboard.press("Control+w");
  await expect(page.getByTestId("document-tab")).toHaveCount(0);
}

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function infoCount(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

function featureRows(page: Page): Locator {
  return page.getByTestId("features-table").getByTestId("features-table-row");
}

function featureRow(page: Page, name: string): Locator {
  return featureRows(page).filter({ hasText: name });
}

async function openView(
  page: Page,
  view: "Map" | "Features" | "History" | "Sequence",
): Promise<void> {
  await page.getByRole("tab", { name: view, exact: true }).click();
}

/** One compact readout so a failure prints the app's own words. */
function tidy(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/**
 * Drag across the circular map ring, the same gesture `selection-sync` uses.
 * OVE treats a drag shorter than 200 ms as a click, so the pointer pauses.
 */
async function dragOnMap(page: Page): Promise<void> {
  const circle = page
    .locator('.ove-surface--active[data-panel="map"] .circularViewSvg .veHiddenAxis')
    .first();
  const box = await circle.boundingBox();
  if (box === null) throw new Error("the map ring has no box");
  const centreX = box.x + box.width / 2;
  const centreY = box.y + box.height / 2;
  const radius = (Math.min(box.width, box.height) / 2) * 0.4;
  await page.mouse.move(centreX, centreY + radius);
  await page.mouse.down();
  await page.mouse.move(centreX + radius * 0.7, centreY + radius * 0.7);
  await page.waitForTimeout(250);
  await page.mouse.move(centreX + radius, centreY, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(300);
}

/**
 * Author two single-range features on pUC19 so the Features table can supply
 * two disjoint ranges: the first from Select All then a start/end edit, the
 * second from a real map drag. Returns the two features' location labels.
 */
async function authorTwoSingleFeatures(
  page: Page,
): Promise<{ readonly left: string; readonly right: string }> {
  await openView(page, "Sequence");
  await (await menuItem(page, "Edit", /^Select All/)).click();
  await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
  await page.keyboard.press("Control+t");
  const addDialog = page.getByTestId("feature-edit-dialog");
  await expect(addDialog).toBeVisible();
  await addDialog.getByTestId("feature-edit-name").fill("Left probe");
  await addDialog.getByTestId("feature-edit-submit").click();
  await expect(addDialog).toHaveCount(0);

  await openView(page, "Features");
  await featureRow(page, "Left probe").click();
  await (await menuItem(page, "Features", /^Edit Feature/)).click();
  const editDialog = page.getByTestId("feature-edit-dialog");
  await editDialog.getByTestId("feature-edit-start").fill("1");
  await editDialog.getByTestId("feature-edit-end").fill("100");
  await editDialog.getByTestId("feature-edit-submit").click();
  await expect(editDialog).toHaveCount(0);

  await openView(page, "Map");
  await page.locator('.ove-surface--active[data-panel="map"] .veCircularView').waitFor();
  await dragOnMap(page);
  await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
  await page.keyboard.press("Control+t");
  const secondDialog = page.getByTestId("feature-edit-dialog");
  await expect(secondDialog).toBeVisible();
  await secondDialog.getByTestId("feature-edit-name").fill("Right probe");
  await secondDialog.getByTestId("feature-edit-submit").click();
  await expect(secondDialog).toHaveCount(0);

  await openView(page, "Features");
  return {
    left: tidy(await featureRow(page, "Left probe").getByTestId("feature-location").innerText()),
    right: tidy(await featureRow(page, "Right probe").getByTestId("feature-location").innerText()),
  };
}

test.describe("a joined circular document", () => {
  test.beforeEach(async () => {
    const { page } = await startHarness("joined");
    await openView(page, "Features");
  });

  test("draws and highlights both segments of a joined feature in the map and table", async () => {
    const { page } = current();
    const row = featureRow(page, "alpha");
    await expect(row).toHaveCount(1);
    const table = {
      location: tidy(await row.getByTestId("feature-location").innerText()),
      rowText: tidy(await row.innerText()),
    };
    await row.click();
    const segments = tidy(await page.getByTestId("inspector-feature-segments").innerText());
    console.log("G02-joined-table", JSON.stringify({ ...table, segments }));
    // The table already shows one row, the join and both segments.
    expect(table.location).toBe("join(0–30, 60–90)");
    expect(table.rowText).toContain("joined");
    expect(segments).toBe("0–30, 60–90");

    await openView(page, "Map");
    await page.locator('.ove-surface--active[data-panel="map"] .veCircularView').waitFor();
    // The Info panel reads the selection of the active *surface*; the
    // Features table does not expose one, so the Map is the first view that
    // can report the two spans the table selected.
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    await page.waitForTimeout(500);
    const drawing = await page.evaluate(() => {
      const surface = document.querySelector('.ove-surface--active[data-panel="map"]');
      const groups = [...(surface?.querySelectorAll("g.veCircularViewFeature") ?? [])].filter(
        (element) => (element.getAttribute("data-title") ?? "").includes(" - alpha - "),
      );
      return {
        featureGroups: groups.length,
        selectionLayers: surface?.querySelectorAll(".veSelectionLayer").length ?? 0,
      };
    });
    console.log("G02-joined-map", JSON.stringify(drawing));
    // The pinned OVE fork draws one connector group plus one arc per
    // location, so a two-segment feature is two arcs after the connector.
    expect(drawing.featureGroups - 1, "one map arc per segment").toBe(2);
    // The adapter projects a joined selection as one additional selection
    // layer per span, which CircularView draws as complete layers.
    expect(drawing.selectionLayers, "both segments light up on the map").toBe(2);
  });

  test("adds and removes a segment of an existing joined feature as one undo", async () => {
    const { page } = current();
    const row = featureRow(page, "alpha");
    await expect(row).toHaveCount(1);
    await row.click();
    await (await menuItem(page, "Features", /^Edit Feature/)).click();
    const dialog = page.getByTestId("feature-edit-dialog");
    await expect(dialog).toBeVisible();

    const lockCount = await dialog.getByTestId("feature-edit-multi-range").count();
    const state = {
      lockedReason:
        lockCount === 0
          ? null
          : tidy(await dialog.getByTestId("feature-edit-multi-range").innerText()),
      segmentControls: await dialog.getByTestId("feature-edit-segment-row").count(),
    };
    console.log("G02-edit-segments", JSON.stringify(state));
    expect(
      state,
      "a joined feature must expose its segments for editing, not lock the location",
    ).toEqual({ lockedReason: null, segmentControls: 2 });

    // Add a third segment, remove the middle one, Apply, then one undo
    // restores the recorded location.
    await dialog.getByTestId("feature-edit-segment-add").click();
    await dialog.getByTestId("feature-edit-segment-2-start").fill("150");
    await dialog.getByTestId("feature-edit-segment-2-end").fill("170");
    await dialog.getByTestId("feature-edit-segment-remove-1").click();
    await expect(dialog.getByTestId("feature-edit-location-preview")).toContainText(
      "join(1–30, 150–170)",
    );
    await dialog.getByTestId("feature-edit-submit").click();
    await expect(dialog).toHaveCount(0);
    const edited = tidy(
      await featureRow(page, "alpha").getByTestId("feature-location").innerText(),
    );
    expect(edited).toBe("join(0–30, 149–170)");
    await page.keyboard.press("Control+z");
    await expect(featureRow(page, "alpha").getByTestId("feature-location")).toHaveText(
      "join(0–30, 60–90)",
    );
  });

  test("refuses the .dna History save and keeps frameshift and cleavage controls through .sdna", async () => {
    const { app, page, workspace } = current();
    await featureRow(page, "alpha").click();
    await (await menuItem(page, "Features", /^Edit Feature/)).click();
    const dialog = page.getByTestId("feature-edit-dialog");
    await expect(dialog).toBeVisible();

    const labels = await dialog
      .locator("input, select, button")
      .evaluateAll((elements) =>
        elements.map((element) =>
          [
            element.getAttribute("aria-label") ?? "",
            element.textContent ?? "",
            element.getAttribute("data-testid") ?? "",
          ].join(" "),
        ),
      );
    const slippage = labels.filter((label) => /slippage|frameshift/iu.test(label)).length;
    const cleavage = labels.filter((label) => /cleavage/iu.test(label)).length;
    console.log("G02-metadata-controls", JSON.stringify({ slippage, cleavage }));
    expect(slippage, "a ribosomal-slippage (frameshift) control must exist").toBeGreaterThanOrEqual(
      1,
    );
    expect(cleavage, "a cleavage-site control must exist").toBeGreaterThanOrEqual(1);

    // Author a -1 slippage at residue 40 and a cleavage arrow after residue 60.
    await dialog.getByTestId("feature-edit-slippage").check();
    await dialog.getByTestId("feature-edit-slippage-position").fill("40");
    await dialog.getByTestId("feature-edit-slippage-shift").selectOption("-1");
    await dialog.getByTestId("feature-edit-cleavage").fill("60");
    await dialog.getByTestId("feature-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    const assertMetadata = async (source: string, label: string): Promise<void> => {
      await openFile(page, app, source);
      await openView(page, "Features");
      await featureRow(page, "alpha").click();
      const inspector = page.getByRole("region", { name: "Inspector details" });
      await expect
        .poll(
          async () =>
            inspector
              .locator('input[aria-label^="Qualifier value"]')
              .evaluateAll((elements) =>
                elements.map((element) => (element as HTMLInputElement).value),
              ),
          { message: `slippage qualifier after ${label}` },
        )
        .toContain("position 40, shift -1");
      await expect
        .poll(
          async () =>
            inspector
              .locator('input[aria-label^="Qualifier value"]')
              .evaluateAll((elements) =>
                elements.map((element) => (element as HTMLInputElement).value),
              ),
          { message: `cleavage qualifier after ${label}` },
        )
        .toContain("60");

      // Reopening the editor restores the same controls from the qualifiers.
      await (await menuItem(page, "Features", /^Edit Feature/)).click();
      const reopened = page.getByTestId("feature-edit-dialog");
      await expect(reopened.getByTestId("feature-edit-slippage"), label).toBeChecked();
      await expect(reopened.getByTestId("feature-edit-slippage-position"), label).toHaveValue("40");
      await expect(reopened.getByTestId("feature-edit-slippage-shift"), label).toHaveValue("-1");
      await expect(reopened.getByTestId("feature-edit-cleavage"), label).toHaveValue("60");
      await page.keyboard.press("Escape");
      await expect(reopened).toHaveCount(0);
    };

    const dnaPath = path.join(workspace.root, "metadata.dna");
    await setSeamPath(app, "setNextSavePath", dnaPath);
    await (await menuItem(page, "File", "Save As…")).click();
    await expect(page.getByTestId("status-message")).toContainText(
      "The save was rejected and no bytes were written",
    );
    await expect(page.getByTestId("status-message")).toContainText(
      "SnapGene .dna saving does not yet support History schema v2",
    );
    expect(existsSync(dnaPath)).toBe(false);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    await expect(page.getByTestId("status-document-save")).toContainText("Unsaved changes");

    const projectPath = path.join(workspace.root, "metadata.sdna");
    await saveAs(page, app, projectPath);
    await closeActive(page);
    await assertMetadata(projectPath, ".sdna");
  });

  test("keeps both segments and a translated qualifier through an .sdna round trip and refuses .dna with History", async () => {
    const { app, page, workspace } = current();
    // GREEN guard on the committed joined fixture: the History-preserving
    // project keeps join and circular-wrap segments verbatim; flat .dna
    // History writes stay refused.
    await featureRow(page, "alpha").click();
    await (await menuItem(page, "Features", /^Edit Feature/)).click();
    const dialog = page.getByTestId("feature-edit-dialog");
    await dialog.getByTestId("feature-edit-add-qualifier").click();
    await dialog.getByTestId("feature-edit-qualifier-key-3").fill("translation");
    await dialog.getByTestId("feature-edit-qualifier-value-3").fill("MKV");
    await dialog.getByTestId("feature-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    const assertRoundTrip = async (source: string, label: string): Promise<void> => {
      await openFile(page, app, source);
      expect(await infoCount(page, "info-document-length"), label).toBe("240 bp");
      await openView(page, "Features");
      await expect(featureRow(page, "alpha"), label).toHaveCount(1);
      await expect(featureRow(page, "alpha").getByTestId("feature-location"), label).toHaveText(
        "join(0–30, 60–90)",
      );
      await expect(
        featureRow(page, "wrap forward").getByTestId("feature-location"),
        label,
      ).toHaveText("wrap(229–240, 0–10)");
      await featureRow(page, "alpha").click();
      const inspector = page.getByRole("region", { name: "Inspector details" });
      await expect
        .poll(
          async () =>
            inspector
              .locator('input[aria-label^="Qualifier value"]')
              .evaluateAll((elements) =>
                elements.map((element) => (element as HTMLInputElement).value),
              ),
          { message: `translation qualifier after ${label}` },
        )
        .toContain("MKV");
    };

    const dnaPath = path.join(workspace.root, "segments.dna");
    await setSeamPath(app, "setNextSavePath", dnaPath);
    await (await menuItem(page, "File", "Save As…")).click();
    await expect(page.getByTestId("status-message")).toContainText(
      "The save was rejected and no bytes were written",
    );
    await expect(page.getByTestId("status-message")).toContainText(
      "SnapGene .dna saving does not yet support History schema v2",
    );
    expect(existsSync(dnaPath)).toBe(false);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    await expect(page.getByTestId("status-document-save")).toContainText("Unsaved changes");

    const projectPath = path.join(workspace.root, "segments.sdna");
    await saveAs(page, app, projectPath);
    await closeActive(page);
    await assertRoundTrip(projectPath, ".sdna");
  });
});

test.describe("pUC19", () => {
  test.beforeEach(async () => {
    await startHarness("puc19");
  });

  test("authors one feature from two disjoint ranges and one undo reverses the addition", async () => {
    const { page } = current();
    const lengthBefore = await infoCount(page, "info-document-length");
    const segments = await authorTwoSingleFeatures(page);
    // Baseline after the two probe features were authored, not before them.
    const authoredFeatures = await infoCount(page, "info-document-features");

    // Two feature rows, each a single range, select two disjoint ranges.
    await featureRow(page, "Left probe").click();
    await featureRow(page, "Right probe").click({ modifiers: ["Shift"] });
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    await page.keyboard.press("Control+t");
    const dialog = page.getByTestId("feature-edit-dialog");
    await expect(dialog).toBeVisible();

    const refusalCount = await dialog.getByTestId("feature-edit-location-refusal").count();
    const dialogState = {
      refusal:
        refusalCount === 0
          ? null
          : tidy(await dialog.getByTestId("feature-edit-location-refusal").innerText()),
      submitDisabled: await dialog.getByTestId("feature-edit-submit").isDisabled(),
    };
    console.log("G02-segments-dialog", JSON.stringify(dialogState));
    expect(
      dialogState,
      "a two-range selection must be offered as a two-segment location and be submittable",
    ).toEqual({ refusal: null, submitDisabled: false });
    await expect(dialog.getByTestId("feature-edit-location")).toContainText("join(");

    await dialog.getByTestId("feature-edit-name").fill("Joined probe");
    await dialog.getByTestId("feature-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    const created = featureRow(page, "Joined probe");
    await expect(created).toHaveCount(1);
    const createdLocation = tidy(await created.getByTestId("feature-location").innerText());
    expect(createdLocation).toContain(segments.left);
    expect(createdLocation).toContain(segments.right);
    expect(await infoCount(page, "info-document-features")).toBe(
      String(Number(authoredFeatures) + 1),
    );
    await openView(page, "History");
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Add feature Joined probe" }),
    ).toHaveCount(1);

    // One undo: the joined feature is gone, the residues are untouched, and
    // the undo is itself one recorded event (the app's History model, so the
    // packet's "same revision count" is not reproducible: undo adds a node).
    await openView(page, "Features");
    await page.keyboard.press("Control+z");
    await expect(featureRow(page, "Joined probe")).toHaveCount(0);
    await expect(featureRows(page)).toHaveCount(Number(authoredFeatures));
    expect(await infoCount(page, "info-document-length")).toBe(lengthBefore);
    await openView(page, "History");
    await expect(page.getByTestId("history-label").filter({ hasText: "Undo" })).toHaveCount(1);
  });

  test("authors a circular wrap across the origin without duplicating residues", async () => {
    const { page } = current();
    const length = await infoCount(page, "info-document-length");
    await openView(page, "Sequence");
    await (await menuItem(page, "Edit", /^Select All/)).click();
    await page.keyboard.press("Control+t");
    const addDialog = page.getByTestId("feature-edit-dialog");
    await addDialog.getByTestId("feature-edit-name").fill("Wrap probe");
    await addDialog.getByTestId("feature-edit-submit").click();
    await expect(addDialog).toHaveCount(0);

    await openView(page, "Features");
    await featureRow(page, "Wrap probe").click();
    await (await menuItem(page, "Features", /^Edit Feature/)).click();
    const dialog = page.getByTestId("feature-edit-dialog");
    await dialog.getByTestId("feature-edit-start").fill("2650");
    await dialog.getByTestId("feature-edit-end").fill("20");
    await expect(dialog.getByTestId("feature-edit-location-preview")).toContainText(
      "wrap(2650–2686, 1–20)",
    );
    await dialog.getByTestId("feature-edit-submit").click();

    const errorCount = await dialog.getByTestId("feature-edit-error").count();
    const error =
      errorCount === 0 ? null : tidy(await dialog.getByTestId("feature-edit-error").innerText());
    console.log("G02-wrap-dialog", JSON.stringify({ error, stillOpen: await dialog.count() }));
    expect(
      error,
      "a wrap across the origin must be authored, not refused before the write",
    ).toBeNull();

    await expect(dialog).toHaveCount(0);
    const wrap = tidy(
      await featureRow(page, "Wrap probe").getByTestId("feature-location").innerText(),
    );
    expect(wrap).toBe("wrap(2649–2686, 0–20)");
    expect(await infoCount(page, "info-document-length")).toBe(length);
  });
});
