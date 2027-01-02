import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import type { BrowserWindow, WebPreferences } from "electron";

import { writeMultiParentHistoryFixture } from "../fixtures/history-prototype";
import { forceExit } from "./force-exit";

/**
 * R4c table, context-menu and inspector E2E.
 *
 * Every assertion runs against the real Electron renderer and the real core
 * authority. The only seam is the documented main-process open-dialog path
 * provider; no renderer function, table row or revision is mocked.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r4c-tables-e2e";
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const HISTORY_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/history_annotated.dna",
);
const DNA_SHA256 = "47e828fe1b68299de9eceff97873e5c470a14bb82c0a4b84509b37974bb00424";
const HISTORY_SHA256 = "987f15021b1c6a25f82e2be25d754dfb01239b1e84420c52b889c0d65d5a4783";

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly dnaTarget: string;
  readonly historyTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r4c-"));
  const dnaTarget = path.join(root, "plasmid.dna");
  const historyTarget = path.join(root, "history.dna");
  copyFileSync(DNA_FIXTURE, dnaTarget);
  copyFileSync(HISTORY_FIXTURE, historyTarget);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    dnaTarget,
    historyTarget,
  };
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

async function launchTablesApp(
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

async function setNextSavePath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, savePath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextSavePath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextSavePath(savePath);
  }, next);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

interface Facts {
  readonly revision: string;
  readonly features: string;
  readonly primers: string;
  readonly history: string;
  readonly length: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      revision: text("info-document-revision"),
      features: text("info-document-features"),
      primers: text("info-document-primers"),
      history: text("info-document-history"),
      length: text("info-document-length"),
    };
  });
}

function featureTable(page: Page) {
  return page.getByTestId("features-table");
}

test.beforeEach(() => {
  expect(createHash("sha256").update(readFileSync(DNA_FIXTURE)).digest("hex")).toBe(DNA_SHA256);
  expect(createHash("sha256").update(readFileSync(HISTORY_FIXTURE)).digest("hex")).toBe(
    HISTORY_SHA256,
  );
});

test("renders real feature rows with joins and wraps, sorted, filtered and keyboard selected", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openView(page, "Features");
    const table = featureTable(page);
    await expect(table).toBeVisible();
    await expect(table.getByTestId("features-table-row")).toHaveCount(4);

    const rows = table.getByTestId("features-table-row");
    await expect(rows.nth(0).getByTestId("feature-name")).toHaveText("repeat qual");
    await expect(rows.nth(0).getByTestId("feature-location")).toHaveText("0–30");
    await expect(rows.nth(1).getByTestId("feature-name")).toHaveText("rev join");
    await expect(rows.nth(1).getByTestId("feature-location")).toHaveText("join(60–70, 40–50)");
    await expect(rows.nth(1).getByTestId("features-table-cell-strand")).toHaveText("reverse");
    await expect(rows.nth(2).getByTestId("feature-name")).toHaveText("wrap fwd");
    await expect(rows.nth(2).getByTestId("feature-location")).toHaveText("wrap(200–240, 0–10)");
    await expect(rows.nth(3).getByTestId("feature-name")).toHaveText("wrap rev");
    await expect(rows.nth(3).getByTestId("feature-location")).toHaveText("wrap(230–240, 0–5)");
    await expect(rows.nth(0).getByTestId("features-table-cell-type")).toHaveText("CDS");
    await expect(rows.nth(0).getByTestId("features-table-cell-qualifiers")).toHaveText("4");

    const nameHeader = table.getByRole("columnheader", { name: "Name" });
    await table.getByRole("button", { name: "Name", exact: true }).click();
    await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
    await expect(rows.nth(0).getByTestId("feature-name")).toHaveText("repeat qual");
    await table.getByRole("button", { name: "Name", exact: true }).click();
    await expect(nameHeader).toHaveAttribute("aria-sort", "descending");
    await expect(rows.nth(0).getByTestId("feature-name")).toHaveText("wrap rev");

    const filter = table.getByRole("searchbox", { name: "Filter Features" });
    await filter.fill("zzz");
    await expect(table.getByTestId("features-table-filtered-empty")).toContainText("No rows match");
    await expect(table.getByTestId("features-table-row")).toHaveCount(0);
    await filter.fill("wrap");
    await expect(table.getByTestId("features-table-row")).toHaveCount(2);
    await filter.fill("");

    // Return the table to ascending name order before selecting a known row.
    await table.getByRole("button", { name: "Name", exact: true }).click();
    await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
    await expect(
      table.getByTestId("features-table-row").nth(1).getByTestId("feature-name"),
    ).toHaveText("rev join");

    await table.getByTestId("features-table-row").nth(1).click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    const selectionText = await page.getByTestId("info-selection-list").textContent();
    expect(selectionText).toContain("range 60–70");
    expect(selectionText).toContain("range 40–50");
    await expect(table.getByTestId("features-table-selection")).toContainText("rev join");

    const grid = table.getByRole("grid", { name: "Features" });
    await grid.focus();
    await page.keyboard.press("Home");
    await expect(table.getByTestId("features-table-row").nth(0)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("End");
    await expect(table.getByTestId("features-table-row").nth(3)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("Shift+ArrowUp");
    await expect(
      table.locator('[data-testid="features-table-row"][aria-selected="true"]'),
    ).toHaveCount(2);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("4");
    await page.keyboard.press("Home");
    await page.keyboard.press("PageDown");
    await expect(table.getByTestId("features-table-row").nth(3)).toHaveAttribute(
      "aria-selected",
      "true",
    );

    const inspector = page.getByRole("region", { name: "Inspector details" });
    await table
      .getByTestId("features-table-row")
      .nth(0)
      .click({ modifiers: ["Control"] });
    await expect(
      table.locator('[data-testid="features-table-row"][aria-selected="true"]'),
    ).toHaveCount(2);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("3");
    await expect(inspector.getByTestId("inspector-feature-location")).toHaveText("0–30");

    await table
      .getByTestId("features-table-row")
      .nth(0)
      .click({ modifiers: ["Control"] });
    await expect(
      table.locator('[data-testid="features-table-row"][aria-selected="true"]'),
    ).toHaveCount(1);
    await expect(inspector.getByTestId("inspector-feature-location")).toHaveText(
      "wrap(230–240, 0–5)",
    );
    expect((await facts(page)).revision).toBe("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("view selection targets the named surface and a joined selection leaves no stale layer", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);

    await openView(page, "Primers");
    const primerRows = page.getByTestId("primers-table").getByTestId("primers-table-row");
    await expect(primerRows).toHaveCount(2);
    await primerRows.nth(0).click({ button: "right" });
    await page
      .getByRole("menu", { name: "Primer row actions" })
      .getByRole("menuitem", { name: "Select binding site in sequence", exact: true })
      .click();

    await expect(
      page
        .getByRole("tablist", { name: "Document views" })
        .getByRole("tab", { name: "Sequence", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 10–30");
    await expect(
      page
        .locator(
          '.ove-surface--active[data-panel="sequence"] .veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)',
        )
        .first(),
    ).toBeVisible();

    // A joined feature row selects both spans in core, and the Sequence view
    // draws one row-view layer per span: the primary pair plus one additional
    // layer. The previous single-range layer must not survive as a third,
    // stale region.
    await openView(page, "Features");
    const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
    await featureRows.nth(1).click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 60–70");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 40–50");
    await openView(page, "Sequence");
    // The forward row draws one layer per span. Reading the titles pins both
    // spans and proves the earlier 11–30 primer layer did not survive.
    const forwardRow = page
      .locator('.ove-surface--active[data-panel="sequence"] .veRowItemWrapper')
      .first();
    const joinedLayers = forwardRow.locator(
      ".veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)",
    );
    await expect(joinedLayers).toHaveCount(2);
    await expect
      .poll(async () =>
        (
          await joinedLayers.evaluateAll((elements) =>
            elements.map((element) => element.getAttribute("title") ?? ""),
          )
        ).sort(),
      )
      .toEqual(["Selecting 10 bps from 41 to 50", "Selecting 10 bps from 61 to 70"]);

    await openView(page, "Primers");
    await primerRows.nth(0).click({ button: "right" });
    await page
      .getByRole("menu", { name: "Primer row actions" })
      .getByRole("menuitem", { name: "Select binding site in map", exact: true })
      .click();
    await expect(
      page
        .getByRole("tablist", { name: "Document views" })
        .getByRole("tab", { name: "Map", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    // The selection read-out is the proof that the map surface, not the
    // previously active sequence surface, received the core selection.
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 10–30");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("context menus edit through the authority, undo and redo, and an unavailable entry does nothing", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openView(page, "Features");
    const table = featureTable(page);
    const rows = table.getByTestId("features-table-row");
    await expect(rows).toHaveCount(4);

    await rows.nth(0).click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Feature row actions" });
    await expect(menu).toBeVisible();
    const unavailableItem = menu.getByRole("menuitem", {
      name: "Design primers (R5b), unavailable",
    });
    await expect(unavailableItem).toHaveAttribute("data-availability", "unavailable");
    await unavailableItem.click({ force: true });
    await expect(menu).toBeVisible();
    await expect(rows).toHaveCount(4);
    expect(await facts(page)).toMatchObject({ revision: "0", features: "4" });
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    await rows.nth(0).click({ button: "right" });
    await page
      .getByRole("menu", { name: "Feature row actions" })
      .getByRole("menuitem", { name: "Remove feature", exact: true })
      .click();
    // Removal is confirmed before the one remove-feature command is submitted.
    const confirm = page.getByTestId("feature-remove-dialog");
    await expect(confirm).toBeVisible();
    await confirm.getByTestId("feature-remove-dialog-confirm").click();
    await expect(rows).toHaveCount(3);
    expect(await facts(page)).toMatchObject({ revision: "1", features: "3" });

    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).revision).toBe("2");
    await expect(rows).toHaveCount(4);
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await facts(page)).revision).toBe("3");
    await expect(rows).toHaveCount(3);

    // Redo may remove the very row whose context menu is open. The menu must
    // close instead of dereferencing a row that no longer exists.
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).revision).toBe("4");
    await expect(rows).toHaveCount(4);
    await rows.nth(0).click({ button: "right" });
    const reopenedMenu = page.getByRole("menu", { name: "Feature row actions" });
    await expect(reopenedMenu).toBeVisible();
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await facts(page)).revision).toBe("5");
    await expect(rows).toHaveCount(3);
    await expect(reopenedMenu).toBeHidden();
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("inspector feature edits commit one core transaction and survive undo and redo", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openView(page, "Features");
    const rows = featureTable(page).getByTestId("features-table-row");
    await rows.nth(0).click();

    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-feature-location")).toHaveText("0–30");
    await expect(inspector.getByTestId("inspector-feature-location-kind")).toHaveText("single");
    await expect(inspector.getByTestId("inspector-feature-recorded-strand")).toHaveText("forward");
    await expect(inspector.getByTestId("inspector-feature-metadata")).toContainText(
      '"recentId": "1"',
    );
    await expect(inspector.getByLabel("Qualifier value 1")).toHaveValue("alpha");
    await expect(inspector.getByLabel("Qualifier key 3")).toHaveValue("gene");

    const nameInput = inspector.getByTestId("inspector-feature-name");
    await nameInput.fill("renamed repeat qual");
    await inspector.getByTestId("inspector-feature-apply").click();
    await expect(page.getByTestId("feature-name").first()).toHaveText("renamed repeat qual");
    await expect.poll(async () => (await facts(page)).revision).toBe("1");

    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).revision).toBe("2");
    await expect(page.getByTestId("feature-name").first()).toHaveText("repeat qual");
    await expect(nameInput).toHaveValue("repeat qual");

    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await facts(page)).revision).toBe("3");
    await expect(page.getByTestId("feature-name").first()).toHaveText("renamed repeat qual");
    await expect(nameInput).toHaveValue("renamed repeat qual");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a rejected inspector edit leaves the document unchanged and surfaces the core diagnostic", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openView(page, "Features");
    const rows = featureTable(page).getByTestId("features-table-row");
    await rows.nth(0).click();
    const inspector = page.getByRole("region", { name: "Inspector details" });
    const originalColor = await rows.nth(0).getByTestId("feature-color").textContent();
    const before = await facts(page);

    // The core rejects a colour longer than 64 characters at the command
    // schema boundary. The renderer must not fabricate a local success.
    await inspector.getByTestId("inspector-feature-color").fill("x".repeat(65));
    await inspector.getByTestId("inspector-feature-apply").click();
    await expect(page.getByTestId("status-message")).toContainText("64");
    await expect(rows.nth(0).getByTestId("feature-color")).toHaveText(originalColor ?? "");

    const after = await facts(page);
    expect(after.revision).toBe(before.revision);
    expect(after.features).toBe(before.features);
    expect(after.history).toBe(before.history);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("primer rows show recorded binding sites and inspector edits undo and redo", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openView(page, "Primers");
    const table = page.getByTestId("primers-table");
    const rows = table.getByTestId("primers-table-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByTestId("primer-name")).toHaveText("fwd primer");
    await expect(rows.nth(0).getByTestId("primer-binding")).toContainText("10–30");
    await expect(rows.nth(0).getByTestId("primer-strand")).toHaveText("forward strand");
    await expect(rows.nth(1).getByTestId("primer-name")).toHaveText("rev primer");
    await expect(rows.nth(1).getByTestId("primer-binding")).toContainText("50–70");
    await expect(rows.nth(1).getByTestId("primer-strand")).toHaveText("reverse strand");
    await expect(rows.nth(0).getByTestId("primer-date")).toHaveText("not recorded");

    await rows.nth(0).click();
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-primer-sequence")).toHaveText(
      "ACAGGAAACGCTTCGCTCGC",
    );
    await expect(inspector.getByTestId("inspector-primer-binding")).toHaveText("10–30");
    await expect(inspector.getByTestId("inspector-primer-source")).toHaveText(
      "stored binding site",
    );
    await expect(inspector.getByTestId("inspector-primer-metadata")).toContainText("bindingSite");

    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 10–30");

    await inspector.getByTestId("inspector-primer-name").fill("fwd primer edited");
    await inspector.getByTestId("inspector-primer-apply").click();
    await expect(page.getByTestId("primer-name").first()).toHaveText("fwd primer edited");
    await expect.poll(async () => (await facts(page)).revision).toBe("1");
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).revision).toBe("2");
    await expect(page.getByTestId("primer-name").first()).toHaveText("fwd primer");
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await facts(page)).revision).toBe("3");
    await expect(page.getByTestId("primer-name").first()).toHaveText("fwd primer edited");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("History rows and the History inspector show real inputs, outputs and provenance without mutating", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openView(page, "Sequence");
    const line = page
      .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
      .first();
    await expect(line).toBeVisible();
    const box = await line.boundingBox();
    if (box === null) throw new Error("sequence line has no box");
    await page.mouse.click(box.x + Math.min(40, box.width - 4), box.y + box.height / 2);
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await facts(page)).length).toBe("239 bp");

    await openView(page, "History");
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    const events = page.getByTestId("history-event");
    await expect(events).toHaveCount(2);
    await expect(events.nth(0).getByTestId("history-label")).toHaveText("Initial");
    await expect(events.nth(1).getByTestId("history-label")).toContainText("Delete 1 bp at");
    await expect(events.nth(1).getByTestId("history-author")).toHaveText("SlapGene Core");
    await expect(events.nth(1).getByTestId("history-revision")).toHaveText("revision 1");

    const before = await facts(page);
    await events.nth(1).click();
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-history-label")).toContainText("Delete 1 bp at");
    await expect(inspector.getByTestId("inspector-history-author")).toHaveText("SlapGene Core");
    await expect(inspector.getByTestId("inspector-history-revision")).toHaveText("1");
    await expect(inspector.getByTestId("inspector-history-inputs")).toContainText("snapshot");
    await expect(inspector.getByTestId("inspector-history-outputs")).toContainText("snapshot");
    await expect(inspector.getByTestId("inspector-history-parameters")).toContainText(
      '"kind": "delete"',
    );
    await expect(inspector.getByTestId("inspector-history-parents")).not.toContainText("root");
    await expect(inspector.getByTestId("inspector-history-legacy")).toContainText(
      "No unknown legacy blocks",
    );

    const toggle = page.getByTestId("history-text-toggle");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect
      .poll(() => page.evaluate(() => window.sessionStorage.getItem("slapgene.history.text-mode")))
      .toBe("true");
    expect(
      await page.evaluate(() => window.sessionStorage.getItem("opengene.history.text-mode")),
    ).toBeNull();
    const historyText = page.getByTestId("history-text");
    await expect(historyText).toBeVisible();
    await expect(historyText).toHaveAttribute("aria-label", "History text");
    await expect(historyText).toContainText("1 Initial");
    await expect(historyText).toContainText("1.1 Delete 1 bp at");
    await expect(page.getByTestId("history-table")).toHaveCount(0);
    // Switching presentation leaves the selected event untouched.
    await expect(inspector.getByTestId("inspector-history-label")).toContainText("Delete 1 bp at");

    // The text mode is remembered for the session when another view unmounts it.
    await openView(page, "Features");
    await openView(page, "History");
    await expect(page.getByTestId("history-text")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect(page.getByTestId("history-text")).toHaveCount(0);
    await expect(page.getByTestId("history-event")).toHaveCount(2);

    // Edit ▸ Copy History writes the same text the view shows and reports it.
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const editMenu = page.getByRole("menu", { name: "Edit menu" });
    await expect(editMenu).toBeVisible();
    await editMenu.getByRole("menuitem", { name: "Copy History", exact: true }).click();
    await expect(page.getByTestId("status-message")).toHaveText(
      /^Copied History text \(\d+ characters\)$/u,
    );

    // File ▸ Export History… uses the seam's save path and writes UTF-8 text.
    const exported = path.join(workspace.root, "history.txt");
    await setNextSavePath(app, exported);
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    const fileMenu = page.getByRole("menu", { name: "File menu" });
    await expect(fileMenu).toBeVisible();
    await fileMenu.getByRole("menuitem", { name: "Export History…", exact: true }).click();
    await expect
      .poll(() => (existsSync(exported) ? readFileSync(exported, "utf8") : ""))
      .toMatch(/^1 Initial \d+ bp\n/u);
    await expect(page.getByTestId("status-message")).toHaveText(
      /^Exported History text \(\d+ characters\)$/u,
    );
    const exportedText = readFileSync(exported, "utf8");
    expect(exportedText).toContain("1.1 Delete 1 bp at");
    expect(exportedText.endsWith("\n")).toBe(true);
    expect(exportedText.endsWith("\n\n")).toBe(false);

    const after = await facts(page);
    expect(after.revision).toBe(before.revision);
    expect(after.history).toBe(before.history);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("History Actions hide/show is memory-only and History print exports a PDF from the visible projection", async () => {
  const workspace = createWorkspace();
  const multiParent = path.join(workspace.root, "multi-parent.sdna");
  writeMultiParentHistoryFixture(multiParent);
  const sourceHash = createHash("sha256").update(readFileSync(multiParent)).digest("hex");
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, multiParent);
    await openView(page, "History");
    const toggle = page.getByTestId("history-mode-toggle");
    await toggle.click();
    await expect(page.getByTestId("history-graph")).toBeVisible();
    await expect(page.getByTestId("history-event")).toHaveCount(4);
    const before = await facts(page);

    const left = page.locator('[data-testid="history-event"][data-event-id="hv07-left"]');
    const right = page.locator('[data-testid="history-event"][data-event-id="hv07-right"]');
    const root = page.locator('[data-testid="history-event"][data-event-id="hv07-root"]');
    const product = page.locator('[data-testid="history-event"][data-event-id="hv07-product"]');
    await left.getByTestId("history-label").click();
    await expect(left).toHaveAttribute("aria-selected", "true");

    const actions = page.getByRole("button", { name: /History Actions/i });
    await expect(actions).toBeVisible();
    await actions.click();
    await page
      .getByRole("menuitem", { name: "Hide Selected Operation Plus Ancestors", exact: true })
      .click();
    await expect(left).toHaveCount(0);
    await expect(right).toBeVisible();
    await expect(root).toBeVisible();
    await expect(product).toBeVisible();
    await expect(
      page.locator('[data-testid="history-edge"][data-parent-id="hv07-left"]'),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-testid="history-edge"][data-child-id="hv07-left"]'),
    ).toHaveCount(0);
    expect(await facts(page)).toEqual(before);

    await actions.click();
    await page.getByRole("menuitem", { name: "Show Entire History", exact: true }).click();
    await expect(page.getByTestId("history-event")).toHaveCount(4);
    await expect(page.getByTestId("history-edge")).toHaveCount(4);
    expect(await facts(page)).toEqual(before);

    // Direct graph/text switch mounts E's text view with the canonical projection.
    await page.getByTestId("history-text-mode-toggle").click();
    await expect(page.getByTestId("history-text-view")).toBeVisible();
    await expect(page.getByTestId("history-text-view-content")).toContainText(
      "1 Initial construct",
    );
    await expect(page.getByTestId("history-text-view-content")).toContainText(
      "1.1.1 Insert fragments",
    );
    expect(await facts(page)).toEqual(before);

    // The History-only print surface opens in the view and exports PDF through main.
    await page.getByTestId("history-text-print").click();
    await expect(page.getByTestId("history-print-view")).toBeVisible();
    await app.evaluate(({ app, session }) => {
      const records: Array<Record<string, unknown>> = [];
      (
        globalThis as typeof globalThis & {
          __slapgenePrintWindows?: Array<Record<string, unknown>>;
        }
      ).__slapgenePrintWindows = records;
      app.on("web-contents-created", (_event, contents) => {
        const preferences = (
          contents as unknown as { getLastWebPreferences(): WebPreferences }
        ).getLastWebPreferences();
        const record: Record<string, unknown> = {
          type: contents.getType(),
          url: "",
          visible: null,
          javascript: preferences.javascript,
          sandbox: preferences.sandbox,
          contextIsolation: preferences.contextIsolation,
          nodeIntegration: preferences.nodeIntegration,
          webviewTag: preferences.webviewTag,
          devTools: preferences.devTools,
          disableDialogs: preferences.disableDialogs,
          preload: preferences.preload ?? null,
          isolatedSession: contents.session !== session.defaultSession,
        };
        records.push(record);
        contents.once("did-finish-load", () => {
          record["url"] = contents.getURL();
          record["visible"] =
            (
              contents as unknown as {
                getOwnerBrowserWindow(): BrowserWindow | null;
              }
            )
              .getOwnerBrowserWindow()
              ?.isVisible() ?? null;
        });
      });
    });
    const pdf = path.join(workspace.root, "history.pdf");
    await setNextSavePath(app, pdf);
    await page.getByTestId("history-print-pdf").click();
    await expect
      .poll(() => (existsSync(pdf) ? readFileSync(pdf).subarray(0, 5).toString() : ""))
      .toBe("%PDF-");
    await expect(page.getByTestId("history-print-status")).toContainText("Exported History PDF");
    const printWindows = await app.evaluate(
      () =>
        (
          globalThis as typeof globalThis & {
            __slapgenePrintWindows?: Array<Record<string, unknown>>;
          }
        ).__slapgenePrintWindows ?? [],
    );
    expect(printWindows).toHaveLength(1);
    expect(printWindows[0]).toMatchObject({
      type: "window",
      visible: false,
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      disableDialogs: true,
      preload: null,
      isolatedSession: true,
    });
    expect(String(printWindows[0]?.["url"])).toMatch(/^data:text\/html/u);
    await page.getByTestId("history-print-cancel").click();
    await expect(page.getByTestId("history-text-view")).toBeVisible();
    expect(createHash("sha256").update(readFileSync(multiParent)).digest("hex")).toBe(sourceHash);
    expect(await facts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("History Actions keyboard opens the menu, navigates enabled items, closes and respects dialogs", async () => {
  const workspace = createWorkspace();
  const multiParent = path.join(workspace.root, "multi-parent.sdna");
  writeMultiParentHistoryFixture(multiParent);
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, multiParent);
    await openView(page, "History");
    await page.getByTestId("history-mode-toggle").click();
    await expect(page.getByTestId("history-graph")).toBeVisible();

    const trigger = page.getByTestId("history-actions-trigger");
    const menu = page.getByTestId("history-actions");
    const hideItem = menu.getByRole("menuitem", {
      name: "Hide Selected Operation Plus Ancestors",
      exact: true,
    });
    const showItem = menu.getByRole("menuitem", { name: "Show Entire History", exact: true });
    const trimItem = menu.getByRole("menuitem", {
      name: "Trim History to Depth…",
      exact: true,
    });
    const eraseAllItem = menu.getByRole("menuitem", {
      name: "Erase All History…",
      exact: true,
    });

    // With no selected operation, Hide and Show are disabled: opening focuses Trim.
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(menu).toBeVisible();
    await expect(hideItem).toBeDisabled();
    await expect(trimItem).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await page.keyboard.press("ArrowDown");
    await expect(menu).toBeVisible();
    await expect(trimItem).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu).toHaveCount(0);

    // Select an operation so Hide is the first enabled item and Show stays disabled.
    const left = page.locator('[data-testid="history-event"][data-event-id="hv07-left"]');
    await left.getByTestId("history-label").click();
    await expect(left).toHaveAttribute("aria-selected", "true");
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(menu).toBeVisible();
    await expect(hideItem).toBeFocused();
    await expect(showItem).toBeDisabled();

    // Arrow navigation and Home/End skip disabled entries, wrapping over the ends.
    await page.keyboard.press("ArrowDown");
    await expect(trimItem).toBeFocused();
    await page.keyboard.press("End");
    await expect(eraseAllItem).toBeFocused();
    await page.keyboard.press("Home");
    await expect(hideItem).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(eraseAllItem).toBeFocused();

    // Keyboard activation of a dialog-opening item moves focus into the dialog.
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await expect(trimItem).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.getByTestId("history-trim-dialog");
    await expect(dialog).toBeVisible();
    await expect(menu).toHaveCount(0);
    await expect(trigger).not.toBeFocused();
    await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // A non-dialog action closes the menu, applies Hide, and returns focus to the trigger.
    await page.keyboard.press("ArrowDown");
    await expect(menu).toBeVisible();
    await expect(hideItem).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(left).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("empty feature and primer documents say why they are empty, and the enzyme view starts from the default selection", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchTablesApp(workspace);
  try {
    await openFile(page, app, workspace.historyTarget);
    await openView(page, "Features");
    await expect(page.getByTestId("features-table-row")).toHaveCount(0);
    await expect(page.getByTestId("features-table-empty")).toContainText(
      "No features in this document",
    );
    await openView(page, "Primers");
    await expect(page.getByTestId("primers-table-row")).toHaveCount(0);
    await expect(page.getByTestId("primers-table-empty")).toContainText(
      "No primers in this document",
    );

    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzymes-view")).toBeVisible();
    // A fresh session has the built-in "Common cutters" set selected, so the
    // view lists sites rather than asking for a selection; the statement names
    // the default and its session scope.
    await expect(page.getByTestId("enzymes-empty-selection")).toHaveCount(0);
    await expect(page.getByTestId("enzymes-summary")).toContainText("for 14 selected enzymes");
    await expect(page.getByTestId("enzyme-catalog-caveat")).toContainText("612-record");
    await expect(page.getByTestId("enzyme-catalog-caveat")).toContainText("same selection");
    await expect(page.getByTestId("enzyme-catalog-caveat")).toContainText("Common cutters");
    await expect(page.getByTestId("enzyme-catalog-caveat")).toContainText("session state");
    await expect(page.getByTestId("view-caption")).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
