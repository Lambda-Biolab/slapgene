import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
import { unzipSync } from "fflate";
import { forceExit } from "./force-exit";

/**
 * R7b primer database E2E.
 *
 * Every assertion drives the real Electron renderer, the real main-process
 * library file and the real core authority. The only seam is the documented
 * main-process dialog path provider for the open/save dialogs.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r7b-primer-database-e2e";
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const DNA_SHA256 = "47e828fe1b68299de9eceff97873e5c470a14bb82c0a4b84509b37974bb00424";
/**
 * The annotated fixture's first 20 bases occur exactly once on the top strand,
 * at 1-based 1–20, so a library primer with this sequence has one exact site.
 */
const UNIQUE_PRIMER = "ATGCTTATACACAGGAAACG";
/** Occurs twice on the top strand of the fixture (0-based 0 and 80). */
const TWO_SITE_PRIMER = "ATGCTT";

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly dnaTarget: string;
  readonly exportTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r7b-"));
  const dnaTarget = path.join(root, "plasmid.dna");
  copyFileSync(DNA_FIXTURE, dnaTarget);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    dnaTarget,
    exportTarget: path.join(root, "primers-export.csv"),
  };
}

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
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

async function setNextCsvPath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, csvPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextCsvPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextCsvPath(csvPath);
  }, next);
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

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

async function showPrimers(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "Primers", exact: true }).click();
  await expect(page.getByTestId("primers-table")).toBeVisible();
}

/** The mounted persistent OVE surfaces; both exist for the active document. */
function mapSurface(page: Page): Locator {
  return page.locator('.ove-surface[data-panel="map"]');
}

function sequenceSurface(page: Page): Locator {
  return page.locator('.ove-surface[data-panel="sequence"]');
}

/**
 * The core primer ids drawn in each view. OVE draws one `<g>` per row a primer
 * spans, so the deduplicated id set is the honest measure of what is drawn.
 */
async function sequencePrimerIds(page: Page): Promise<readonly string[]> {
  return sequenceSurface(page)
    .locator("g.veRowViewPrimer")
    .evaluateAll((elements) => [
      ...new Set(elements.map((element) => element.getAttribute("data-id") ?? "")),
    ]);
}

async function mapPrimerIds(page: Page): Promise<readonly string[]> {
  return mapSurface(page)
    .locator("path.veCircularViewPrimer")
    .evaluateAll((elements) => elements.map((element) => element.id));
}

/**
 * The primer's persisted `snapgene.bindingSite`, read from the project
 * container's own document record, so the assertion is about the bytes the
 * reopen reads rather than the renderer's state.
 */
interface StoredBinding {
  readonly location: string;
  readonly boundStrand: string;
}

interface StoredPrimer {
  readonly id?: string;
  readonly metadata?: {
    readonly snapgene?: {
      readonly bindingSite?: { readonly location?: unknown; readonly boundStrand?: unknown };
    };
  };
}

/** The typed binding, or null when the record stores anything else. */
function storedBinding(primer: StoredPrimer): StoredBinding | null {
  const binding = primer.metadata?.snapgene?.bindingSite;
  if (binding === undefined) return null;
  if (typeof binding.location !== "string" || typeof binding.boundStrand !== "string") {
    return null;
  }
  return { location: binding.location, boundStrand: binding.boundStrand };
}

function storedPrimerBinding(projectPath: string, primerId: string): StoredBinding {
  const entries = unzipSync(new Uint8Array(readFileSync(projectPath)));
  for (const bytes of Object.values(entries)) {
    const text = new TextDecoder().decode(bytes);
    if (!text.includes('"primers"')) continue;
    const parsed = JSON.parse(text) as { readonly primers?: readonly StoredPrimer[] };
    for (const primer of parsed.primers ?? []) {
      if (primer.id !== primerId) continue;
      const binding = storedBinding(primer);
      if (binding !== null) return binding;
    }
  }
  throw new Error(`the project container stores no binding for ${primerId}`);
}

async function openDocument(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function openPrimerDatabase(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Primers", exact: true }).click();
  await page.getByRole("menuitem", { name: "Primer Database…" }).click();
  await expect(page.getByTestId("primer-database")).toBeVisible();
}

async function closePrimerDatabase(page: Page): Promise<void> {
  await page
    .getByTestId("primer-database")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(page.getByTestId("primer-database")).toHaveCount(0);
}

function libraryPath(workspace: Workspace): string {
  return path.join(workspace.userDataDir, "primer-library.json");
}

interface LibraryFile {
  readonly schemaVersion: number;
  readonly entries: readonly {
    readonly primerId: string;
    readonly name: string;
    readonly sequence: string;
    readonly notes: string;
    readonly createdAt: string;
    readonly updatedAt: string;
  }[];
}

function readLibrary(workspace: Workspace): LibraryFile {
  return JSON.parse(readFileSync(libraryPath(workspace), "utf8")) as LibraryFile;
}

function csvField(value: string): string {
  return /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function expectedCsv(library: LibraryFile): string {
  const lines = ["Name,Sequence,Notes,Added"];
  for (const entry of library.entries) {
    lines.push(
      [csvField(entry.name), csvField(entry.sequence), csvField(entry.notes), entry.createdAt].join(
        ",",
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}

async function primerCount(page: Page): Promise<string> {
  return (await page.getByTestId("info-document-primers").textContent())?.trim() ?? "";
}

test.beforeEach(() => {
  expect(createHash("sha256").update(readFileSync(DNA_FIXTURE)).digest("hex")).toBe(DNA_SHA256);
});

test("adds, edits, searches, uses and undoes a library primer, imports the document and exports exact CSV bytes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openDocument(page, app, workspace.dnaTarget);
    expect(await primerCount(page)).toBe("2");

    await openPrimerDatabase(page);
    const dialog = page.getByTestId("primer-database");
    await expect(dialog.getByTestId("primer-database-row")).toHaveCount(0);

    // Add.
    await dialog.getByTestId("primer-database-name").fill("E2E forward");
    await dialog.getByTestId("primer-database-sequence").fill(UNIQUE_PRIMER);
    await dialog.getByTestId("primer-database-notes").fill("created by E2E");
    await dialog.getByRole("button", { name: "Add primer", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-notice")).toContainText(
      "E2E forward added to the primer library",
    );
    await expect(dialog.getByTestId("primer-database-row")).toHaveCount(1);
    let library = readLibrary(workspace);
    expect(library.schemaVersion).toBe(1);
    expect(library.entries).toHaveLength(1);
    expect(library.entries[0]).toMatchObject({
      name: "E2E forward",
      sequence: UNIQUE_PRIMER,
      notes: "created by E2E",
    });

    // A duplicate name and an invalid sequence are refused by name.
    await dialog.getByTestId("primer-database-name").fill("e2e FORWARD");
    await dialog.getByTestId("primer-database-sequence").fill("ACGT");
    await dialog.getByRole("button", { name: "Add primer", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-error")).toContainText(
      "duplicate-primer-name",
    );
    await dialog.getByTestId("primer-database-name").fill("Bad sequence");
    await dialog.getByTestId("primer-database-sequence").fill("acgt");
    await dialog.getByRole("button", { name: "Add primer", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-error")).toContainText(
      "invalid-primer-sequence",
    );

    // Edit the existing row.
    await dialog.getByTestId("primer-database-row").first().click();
    await dialog.getByTestId("primer-database-name").fill("E2E forward edited");
    await dialog.getByTestId("primer-database-notes").fill("edited by E2E");
    await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-notice")).toContainText(
      "E2E forward edited updated",
    );
    await expect(dialog.getByTestId("primer-database-name-cell")).toHaveText("E2E forward edited");

    // Search and sort.
    const filter = dialog.getByRole("searchbox", { name: "Filter primers" });
    await filter.fill("edited");
    await expect(dialog.getByTestId("primer-database-row")).toHaveCount(1);
    await filter.fill("missing");
    await expect(dialog.getByTestId("primer-database-table-filtered-empty")).toBeVisible();
    await filter.fill("");
    await dialog.getByRole("button", { name: "Name", exact: true }).click();
    await expect(dialog.getByRole("columnheader", { name: "Name" })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );

    // Use the library primer in the document through the authority.
    await dialog.getByTestId("primer-database-row").first().click();
    await dialog.getByRole("button", { name: "Use in document", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-notice")).toContainText(
      "E2E forward edited added to the active document",
    );

    // Import the document's primers, then import again to prove de-duplication.
    await dialog.getByRole("button", { name: "Import from document", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-notice")).toContainText(
      "Imported 2 primers from the document (1 already present)",
    );
    await dialog.getByTestId("primer-database-row").first().click();
    await expect(dialog.getByTestId("primer-database-row")).toHaveCount(3);
    await dialog.getByRole("button", { name: "Import from document", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-notice")).toContainText(
      "Imported 0 primers from the document (3 already present)",
    );

    // Export exact bytes derived from the saved library file.
    library = readLibrary(workspace);
    expect(library.entries).toHaveLength(3);
    await setNextCsvPath(app, workspace.exportTarget);
    await dialog.getByRole("button", { name: "Export CSV…", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-notice")).toContainText(
      "Exported 3 primers to primers-export.csv",
    );
    expect(readFileSync(workspace.exportTarget, "utf8")).toBe(expectedCsv(library));

    // The used primer is a normal command: visible in the Primers table and count,
    // then undone.
    await closePrimerDatabase(page);
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "Primers", exact: true })
      .click();
    await expect(page.getByTestId("primers-table-row")).toHaveCount(3);
    await expect(page.getByTestId("primers-table").getByTestId("primer-name").last()).toHaveText(
      "E2E forward edited",
    );
    expect(await primerCount(page)).toBe("3");

    await page.getByTestId("primers-table").getByRole("grid", { name: "Primers" }).focus();
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("primers-table-row")).toHaveCount(2);
    await expect(page.getByTestId("primers-table").getByText("E2E forward edited")).toHaveCount(0);
    expect(await primerCount(page)).toBe("2");
    await page.keyboard.press("Control+Shift+z");
    await expect(page.getByTestId("primers-table-row")).toHaveCount(3);
    expect(await primerCount(page)).toBe("3");
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("primers-table-row")).toHaveCount(2);

    // The library itself is untouched by the document undo.
    expect(readLibrary(workspace).entries).toHaveLength(3);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("binds a library primer, draws it in both views and keeps the span across a project reopen", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openDocument(page, app, workspace.dnaTarget);
    await openPrimerDatabase(page);
    const dialog = page.getByTestId("primer-database");
    await dialog.getByTestId("primer-database-name").fill("Library bound primer");
    await dialog.getByTestId("primer-database-sequence").fill(UNIQUE_PRIMER);
    await dialog.getByTestId("primer-database-notes").fill("binding from the library");
    await dialog.getByRole("button", { name: "Add primer", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-row")).toHaveCount(1);
    const stored = readLibrary(workspace).entries[0];
    if (stored === undefined) throw new Error("the library stored no entry");

    // The library add derives the unique exact site; the status line names the
    // 1-based span and strand instead of claiming an unbound add.
    await dialog.getByTestId("primer-database-row").first().click();
    await dialog.getByRole("button", { name: "Use in document", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-notice")).toContainText(
      "Library bound primer added to the active document at 1–20 (top strand (+), undoable)",
    );
    await closePrimerDatabase(page);

    // The row and the canvas read the same binding.
    await showPrimers(page);
    const row = page.getByTestId("primers-table-row").filter({ hasText: "Library bound primer" });
    await expect(row).toHaveCount(1);
    // The Primers table reads the same core span in its 0-based half-open form;
    // the dialog's status line above is the 1-based molecular-biology form.
    await expect(row.getByTestId("primer-binding")).toContainText("0–20");
    await expect(row.getByTestId("primer-strand")).toHaveText("forward strand");
    expect(await primerCount(page)).toBe("3");
    expect(await sequencePrimerIds(page)).toContain(stored.primerId);
    expect(await mapPrimerIds(page)).toContain(stored.primerId);

    // Save the document as a project, reopen it, and prove the span survived in
    // the container bytes and in both rendered views.
    const projectPath = path.join(workspace.root, "library-primer.sdna");
    await setNextSavePath(app, projectPath);
    const saveAs = await menuItem(page, "File", /^Save As/);
    await saveAs.click();
    await expect.poll(() => existsSync(projectPath)).toBe(true);
    expect(storedPrimerBinding(projectPath, stored.primerId)).toEqual({
      location: "0-19",
      boundStrand: "0",
    });

    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await openDocument(page, app, projectPath);
    expect(await primerCount(page)).toBe("3");
    await showPrimers(page);
    const reopened = page
      .getByTestId("primers-table-row")
      .filter({ hasText: "Library bound primer" });
    await expect(reopened).toHaveCount(1);
    await expect(reopened.getByTestId("primer-binding")).toContainText("0–20");
    await expect(reopened.getByTestId("primer-strand")).toHaveText("forward strand");
    expect(await sequencePrimerIds(page)).toContain(stored.primerId);
    expect(await mapPrimerIds(page)).toContain(stored.primerId);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("refuses a library primer with several exact sites without changing the document", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openDocument(page, app, workspace.dnaTarget);
    const revision = await infoText(page, "info-document-revision");
    const history = await infoText(page, "info-document-history");
    expect(await primerCount(page)).toBe("2");

    await openPrimerDatabase(page);
    const dialog = page.getByTestId("primer-database");
    await dialog.getByTestId("primer-database-name").fill("Two site library primer");
    await dialog.getByTestId("primer-database-sequence").fill(TWO_SITE_PRIMER);
    await dialog.getByRole("button", { name: "Add primer", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-row")).toHaveCount(1);
    const stored = readLibrary(workspace).entries[0];
    if (stored === undefined) throw new Error("the library stored no entry");

    await dialog.getByTestId("primer-database-row").first().click();
    await dialog.getByRole("button", { name: "Use in document", exact: true }).click();
    const error = dialog.getByTestId("primer-database-error");
    await expect(error).toContainText("primer-edit.multiple-exact-sites");
    await expect(error).toContainText("2 exact sites");
    await expect(error).toContainText("use Add Primer");
    await expect(dialog.getByTestId("primer-database-notice")).toHaveCount(0);
    await closePrimerDatabase(page);

    // Nothing was submitted: revision, History, primer count and the canvas are
    // exactly as they were.
    await showPrimers(page);
    await expect(page.getByTestId("primers-table-row")).toHaveCount(2);
    expect(await primerCount(page)).toBe("2");
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(history);
    expect(await sequencePrimerIds(page)).not.toContain(stored.primerId);
    expect(await mapPrimerIds(page)).not.toContain(stored.primerId);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("persists the primer library across a relaunch", async () => {
  const workspace = createWorkspace();
  let first = await launch(workspace);
  try {
    await openPrimerDatabase(first.page);
    const dialog = first.page.getByTestId("primer-database");
    await dialog.getByTestId("primer-database-name").fill("Persisted primer");
    await dialog.getByTestId("primer-database-sequence").fill("GATTACAGATTACA");
    await dialog.getByTestId("primer-database-notes").fill("survives relaunch");
    await dialog.getByRole("button", { name: "Add primer", exact: true }).click();
    await expect(dialog.getByTestId("primer-database-row")).toHaveCount(1);
    expect(existsSync(libraryPath(workspace))).toBe(true);
  } finally {
    await forceExit(first.app);
  }

  first = await launch(workspace);
  try {
    await openPrimerDatabase(first.page);
    const dialog = first.page.getByTestId("primer-database");
    await expect(dialog.getByTestId("primer-database-row")).toHaveCount(1);
    await expect(dialog.getByTestId("primer-database-name-cell")).toHaveText("Persisted primer");
    const library = readLibrary(workspace);
    expect(library.entries[0]).toMatchObject({
      name: "Persisted primer",
      sequence: "GATTACAGATTACA",
      notes: "survives relaunch",
    });
  } finally {
    await forceExit(first.app);
    removeWorkspace(workspace);
  }
});

test("refuses a corrupt library file and never overwrites it", async () => {
  const workspace = createWorkspace();
  const corrupt = '{"schemaVersion":1,"entries":[{"name":';
  mkdirSync(workspace.userDataDir, { recursive: true });
  writeFileSync(libraryPath(workspace), corrupt, "utf8");
  const { app, page } = await launch(workspace);
  try {
    await openPrimerDatabase(page);
    const dialog = page.getByTestId("primer-database");
    await expect(dialog).toHaveAttribute("data-refused", "true");
    await expect(dialog.getByTestId("primer-database-error")).toContainText("invalid-library");
    await expect(dialog.getByTestId("primer-database-row")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Add primer", exact: true })).toBeDisabled();

    // The rest of the application still works, and the corrupt bytes survive.
    await closePrimerDatabase(page);
    await openDocument(page, app, workspace.dnaTarget);
    expect(await primerCount(page)).toBe("2");
    expect(readFileSync(libraryPath(workspace), "utf8")).toBe(corrupt);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});
