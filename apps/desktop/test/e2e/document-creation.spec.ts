import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

/**
 * Document factory E2E.
 *
 * The only seam is the documented main-process dialog path provider. Every
 * document, revision, History node and byte comes from the real create channel,
 * the real core authority and the real `packages/formats` writers.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "document-factory-e2e";
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);

/**
 * Optional suite-wide window size, read the same way the shared fixture reads
 * it, so this spec also runs at the documented 960x640 floor.
 */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly source: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-doc-create-"));
  const source = path.join(root, "plasmid.dna");
  copyFileSync(DNA_FIXTURE, source);
  return { root, userDataDir: path.join(root, "user-data"), source };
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item })
    .click();
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

interface Facts {
  readonly length: string;
  readonly revision: string;
  readonly features: string;
  readonly primers: string;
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
      features: text("info-document-features"),
      primers: text("info-document-primers"),
      history: text("info-document-history"),
      topology: text("info-document-topology"),
      dirty: text("info-document-dirty"),
    };
  });
}

/** The sequence the pinned OVE row view renders, read from its own props. */
async function renderedSequence(page: Page): Promise<string> {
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

/**
 * The first visible sequence line's text. Unlike the row view's props, this is
 * repainted on every commit, so it is the reliable read after an edit; the
 * full-sequence prop read below is only used right after a fresh mount.
 */
async function firstRowText(page: Page): Promise<string> {
  const text = await page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first()
    .textContent();
  return (text ?? "").replace(/\s+/gu, "");
}

async function openSequenceView(page: Page): Promise<void> {
  await openView(page, "Sequence");
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
  await expect(
    page.locator('.ove-surface--active[data-panel="sequence"] .veRowView'),
  ).toContainText(/[ACGT]/);
}

async function clickResidue(page: Page, offset = 40): Promise<void> {
  const line = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(offset, box.width - 4), box.y + box.height / 2);
}

/** Feature names as the Features table renders them, sorted for comparison. */
async function featureNames(page: Page): Promise<string[]> {
  await openView(page, "Features");
  const table = page.getByTestId("features-table");
  await expect(table.getByTestId("features-table-row").first()).toBeVisible();
  const names = await table.getByTestId("feature-name").allTextContents();
  return [...names].map((name) => name.trim()).sort();
}

interface CreateRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

async function bridgeCreate(
  page: Page,
  payload: Record<string, unknown>,
): Promise<CreateRefusal | { readonly ok: true }> {
  return page.evaluate(
    (request) =>
      (
        window as unknown as {
          slapgene: { createDocument(value: unknown): Promise<unknown> };
        }
      ).slapgene.createDocument(request),
    payload,
  ) as Promise<CreateRefusal | { readonly ok: true }>;
}

test("creates a DNA document in the dialog, renders map and sequence, edits, undoes, refuses .dna with History, saves .sdna and reopens it", async () => {
  const workspace = createWorkspace();
  const dnaTarget = path.join(workspace.root, "created.dna");
  const projectTarget = path.join(workspace.root, "created.sdna");
  const pageSequence = "atgcaaacccgggtttacgt".toUpperCase();
  const { app, page } = await launch(workspace);
  try {
    expect(await page.getByTestId("document-tab").count()).toBe(0);

    await chooseMenuItem(page, "File", /^New DNA or RNA File/);
    const dialog = page.getByTestId("new-document-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("new-document-name").fill("E2E created plasmid");
    await dialog.getByTestId("new-document-topology").selectOption("circular");
    // Lower case and whitespace are formatting, not sequence.
    await dialog.getByTestId("new-document-sequence").fill("atgcaaac ccggg\n tttacgt");
    await expect(dialog.getByTestId("new-document-summary")).toContainText(
      `${pageSequence.length} residues, DNA, circular`,
    );
    await expect(dialog.getByTestId("new-document-hint")).toContainText("snapgene-dna");
    await dialog.getByTestId("new-document-create").click();
    await expect(dialog).toHaveCount(0);

    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab").first()).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("document-tab").first()).toContainText("E2E created plasmid");
    const created = await facts(page);
    expect(created.length).toBe(`${pageSequence.length} bp`);
    expect(created.topology).toBe("circular");
    expect(created.revision).toBe("0");
    // Every seeded document gets a root History event; a created one has no
    // edit nodes until the first commit, so the count starts at the root.
    expect(created.history).toBe("1");
    expect(created.dirty).toBe("unsaved changes");
    expect(Number.parseInt(created.features, 10)).toBe(0);

    // The same surfaces an opened file gets, mounted from the created document.
    await expect(page.locator('.ove-surface--active[data-panel="map"]')).toBeVisible();
    await expect(
      page.locator('.ove-surface--active[data-panel="map"] .veCircularView'),
    ).toBeVisible();
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(pageSequence);

    // Edit through the real OVE surface, then undo through the core authority.
    await clickResidue(page);
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await facts(page)).length).toBe(`${pageSequence.length - 1} bp`);
    const edited = await facts(page);
    expect(edited.revision).toBe("1");
    expect(edited.history).toBe("2");
    expect(edited.dirty).toBe("unsaved changes");
    const editedRow = await firstRowText(page);
    expect(editedRow).toHaveLength(pageSequence.length - 1);
    expect(editedRow).not.toBe(pageSequence);

    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).length).toBe(`${pageSequence.length} bp`);
    const undone = await facts(page);
    expect(undone.revision).toBe("2");
    // Undo commits at a new revision and records its own node.
    expect(undone.history).toBe("3");
    expect(await firstRowText(page)).toBe(pageSequence);

    // Save: a new document has no target, so Save asks for one and the seam
    // supplies it. V2 History cannot be written to a flat .dna target yet, so
    // that Save As is refused without bytes and leaves the document dirty.
    await setNextSavePath(app, dnaTarget);
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("status-message")).toContainText(
      "The save was rejected and no bytes were written",
    );
    await expect(page.getByTestId("status-message")).toContainText(
      "SnapGene .dna saving does not yet support History schema v2",
    );
    expect(existsSync(dnaTarget)).toBe(false);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    await expect(page.getByTestId("status-document-save")).toContainText("Unsaved changes");

    // The History-preserving project save accepts the same document.
    await setNextSavePath(app, projectTarget);
    await page.keyboard.press("Control+s");
    await expect.poll(() => existsSync(projectTarget)).toBe(true);
    expect(statSync(projectTarget).size).toBeGreaterThan(0);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    await expect(page.getByTestId("status-document-save")).toContainText("Saved");

    // Reopening an open file focuses it, so close the created tab first: the
    // proof that the write is real is the bytes the parser reads back.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);

    // Reopen the bytes that were written and compare them with the created one.
    await openFile(page, app, projectTarget);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    const reopened = await facts(page);
    expect(reopened.length).toBe(`${pageSequence.length} bp`);
    expect(reopened.topology).toBe("circular");
    expect(reopened.history).toBe("3");
    expect(reopened.dirty).toBe("saved");
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(pageSequence);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("creates a document from a whole-molecule selection, refuses .dna with History and keeps every annotation across a project save", async () => {
  const workspace = createWorkspace();
  const dnaTarget = path.join(workspace.root, "selection.dna");
  const projectTarget = path.join(workspace.root, "selection.sdna");
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    const source = await facts(page);
    const sourceNames = await featureNames(page);
    expect(sourceNames.length).toBeGreaterThan(0);

    await openSequenceView(page);
    const sourceSequence = await renderedSequence(page);
    await chooseMenuItem(page, "Edit", /^Select All/);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");

    await chooseMenuItem(page, "File", /^New File from Selection/);
    const dialog = page.getByTestId("new-from-selection-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("new-from-selection-rule")).toContainText(
      "one that crosses either boundary is dropped",
    );
    await expect(dialog.getByTestId("new-from-selection-summary")).toContainText(
      `${sourceSequence.length} residues from 0–${sourceSequence.length}`,
    );
    await expect(dialog.getByTestId("new-from-selection-summary")).toContainText("0 dropped");
    await dialog.getByTestId("new-from-selection-name").fill("Selection copy");
    await dialog.getByTestId("new-from-selection-create").click();
    await expect(dialog).toHaveCount(0);

    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("document-tab").nth(1)).toHaveAttribute("aria-selected", "true");
    const created = await facts(page);
    // The whole molecule was selected, so the fragment stays circular and keeps
    // every feature and primer the source had.
    expect(created.length).toBe(source.length);
    expect(created.topology).toBe(source.topology);
    expect(created.features).toBe(source.features);
    expect(created.primers).toBe(source.primers);
    expect(created.revision).toBe("0");
    expect(created.history).toBe("1");
    expect(created.dirty).toBe("unsaved changes");
    expect(await featureNames(page)).toEqual(sourceNames);
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(sourceSequence);

    await openView(page, "History");
    await expect(page.getByTestId("history-table")).toBeVisible();
    await expect(page.getByTestId("history-event")).toHaveCount(1);
    await expect(
      page.getByTestId("history-table").getByText("New File from Selection", { exact: true }),
    ).toBeVisible();

    // The creation root is a real authority event: edits append to it and undo
    // restores the product while recording its own event.
    await openSequenceView(page);
    const sourceRow = await firstRowText(page);
    await clickResidue(page);
    await page.keyboard.press("Delete");
    await expect
      .poll(async () => (await facts(page)).length)
      .toBe(`${sourceSequence.length - 1} bp`);
    const editedCopy = await facts(page);
    expect(editedCopy.revision).toBe("1");
    expect(editedCopy.history).toBe("2");
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).length).toBe(`${sourceSequence.length} bp`);
    const undoneCopy = await facts(page);
    expect(undoneCopy.revision).toBe("2");
    expect(undoneCopy.history).toBe("3");
    expect(await firstRowText(page)).toBe(sourceRow);
    expect(await featureNames(page)).toEqual(sourceNames);

    await setNextSavePath(app, dnaTarget);
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("status-message")).toContainText(
      "The save was rejected and no bytes were written",
    );
    await expect(page.getByTestId("status-message")).toContainText(
      "SnapGene .dna saving does not yet support History schema v2",
    );
    expect(existsSync(dnaTarget)).toBe(false);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    await expect(page.getByTestId("status-document-save")).toContainText("Unsaved changes");

    await setNextSavePath(app, projectTarget);
    await page.keyboard.press("Control+s");
    await expect.poll(() => existsSync(projectTarget)).toBe(true);
    expect(statSync(projectTarget).size).toBeGreaterThan(0);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");

    // Reopening an open file focuses it, so close the created copy first: the
    // source tab stays open and the reopened copy reads the written bytes.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    await openFile(page, app, projectTarget);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    const reopened = await facts(page);
    expect(reopened.length).toBe(source.length);
    expect(reopened.features).toBe(source.features);
    expect(reopened.primers).toBe(source.primers);
    expect(reopened.history).toBe("3");
    expect(await featureNames(page)).toEqual(sourceNames);
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(sourceSequence);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses an invalid residue in the dialog and in the create channel, and a multi-range selection by name", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await chooseMenuItem(page, "File", /^New DNA or RNA File/);
    const dialog = page.getByTestId("new-document-dialog");
    await dialog.getByTestId("new-document-sequence").fill("ACGTX");
    const error = dialog.getByTestId("new-document-error");
    await expect(error).toContainText("document.invalid-residues");
    await expect(error).toContainText('Residue "X" at index 4');
    await expect(dialog.getByTestId("new-document-create")).toBeDisabled();
    // The dialog never created a session or a tab.
    expect(await page.getByTestId("document-tab").count()).toBe(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The same refusal in the main process, for a renderer that bypasses the
    // dialog: no session is registered, so nothing can be saved afterwards.
    const refused = await bridgeCreate(page, {
      name: "Bad base",
      molecule: "dna",
      topology: "linear",
      residues: "ACGTX",
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.code).toBe("invalid-document");
      expect(refused.message).toContain('"X"');
      expect(refused.message).toContain("index 4");
    }

    // An empty circular molecule is the topology rule core owns.
    const emptyCircular = await bridgeCreate(page, {
      name: "Empty",
      molecule: "dna",
      topology: "circular",
      residues: "",
    });
    expect(emptyCircular.ok).toBe(false);
    if (!emptyCircular.ok) {
      expect(emptyCircular.code).toBe("invalid-document");
      expect(emptyCircular.message).toContain("empty circular molecule is invalid");
    }

    // Protein is out of scope and refused by name, not silently coerced.
    const protein = await bridgeCreate(page, {
      name: "Protein",
      molecule: "protein",
      topology: "linear",
      residues: "MKT",
    });
    expect(protein.ok).toBe(false);
    if (!protein.ok) {
      expect(protein.code).toBe("unsupported-molecule");
      expect(protein.message).toContain("protein document");
    }

    // A multi-range selection (a joined feature) is refused instead of folding
    // the two ranges into one.
    await openFile(page, app, workspace.source);
    await openView(page, "Features");
    const joined = page
      .getByTestId("features-table")
      .getByTestId("features-table-row")
      .filter({ has: page.getByTestId("feature-location").filter({ hasText: "join(" }) });
    await joined.first().click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");

    await chooseMenuItem(page, "File", /^New File from Selection/);
    const selectionDialog = page.getByTestId("new-from-selection-dialog");
    await expect(selectionDialog).toBeVisible();
    const refusal = selectionDialog.getByTestId("new-from-selection-refusal");
    await expect(refusal).toContainText("multi-range");
    await expect(refusal).toContainText("2 ranges");
    await expect(selectionDialog.getByTestId("new-from-selection-create")).toBeDisabled();
    // The open source document was not replaced or duplicated by the refusal.
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("shows a named refusal instead of a blank window for an RNA document, keeps the tables usable, and survives save and reopen", async () => {
  const workspace = createWorkspace();
  // The create channel registers RNA with the EMBL writer (the only shipped
  // annotation format that persists RNA), so Save lands on a `.embl` path.
  const target = path.join(workspace.root, "created-rna.embl");
  const projectTarget = path.join(workspace.root, "created-rna.sdna");
  const rnaSequence = "AUGCAAAUCCGGGUUACGU";
  const { app, page } = await launch(workspace);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  /** The refusal of the document the pane is showing, unique across tabs. */
  const refusal = (panel: "map" | "sequence") =>
    page.locator(
      `.document-surfaces__document--active .ove-surface--visible [data-testid="ove-refusal-${panel}"]`,
    );

  try {
    await chooseMenuItem(page, "File", /^New DNA or RNA File/);
    const dialog = page.getByTestId("new-document-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("new-document-name").fill("E2E RNA transcript");
    await dialog.getByTestId("new-document-molecule").selectOption("rna");
    await dialog.getByTestId("new-document-topology").selectOption("linear");
    await dialog.getByTestId("new-document-sequence").fill("augcaaa uccggg\n uuacgu");
    await expect(dialog.getByTestId("new-document-summary")).toContainText(
      `${rnaSequence.length} residues, RNA, linear`,
    );
    await dialog.getByTestId("new-document-create").click();
    await expect(dialog).toHaveCount(0);

    // The window is alive: tab, status bar and pane heading are all there.
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab").first()).toContainText("E2E RNA transcript");
    const created = await facts(page);
    expect(created.length).toBe(`${rnaSequence.length} bp`);
    expect(created.revision).toBe("0");
    expect(created.dirty).toBe("unsaved changes");
    await expect(page.getByTestId("view-caption")).toContainText("Map view");

    // The refusal panel replaces the map surface: it names the molecule and
    // the real reason, and no OVE canvas mounted anywhere.
    await expect(refusal("map")).toBeVisible();
    await expect(refusal("map")).toContainText("RNA documents have no OVE surface yet");
    await expect(refusal("map")).toContainText(
      "The pinned OVE adapter projects DNA documents only",
    );
    await expect(refusal("map")).toContainText("intact, not empty");
    await expect(page.locator(".veCircularView")).toHaveCount(0);

    await openView(page, "Sequence");
    await expect(refusal("sequence")).toBeVisible();
    await expect(refusal("sequence")).toContainText("RNA documents have no OVE surface yet");
    await expect(page.locator(".veRowView")).toHaveCount(0);

    // The tables render the document: real empty tables, never the
    // "unavailable" or no-document state.
    await openView(page, "Features");
    await expect(page.getByTestId("features-table")).toBeVisible();
    await expect(page.getByTestId("features-summary")).toContainText("0 features");
    await openView(page, "Primers");
    await expect(page.getByTestId("primers-table")).toBeVisible();
    await expect(page.getByTestId("primers-summary")).toContainText("0 primers");
    await openView(page, "History");
    await expect(page.getByTestId("history-table")).toBeVisible();
    await expect(page.getByTestId("document-empty-state")).toHaveCount(0);

    // Save through the real channel and reopen the written bytes.
    await setNextSavePath(app, target);
    await page.keyboard.press("Control+s");
    await expect.poll(() => existsSync(target)).toBe(true);
    expect(statSync(target).size).toBeGreaterThan(0);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");

    // Reopening an open file focuses it, so close the created tab first: the
    // reopened copy must come from the written bytes.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);

    await openFile(page, app, target);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    // The reopened tab is the active one; the EMBL codec round-trips the name
    // with spaces normalised to underscores (pre-existing formats behaviour).
    await expect(page.getByTestId("document-tab").first()).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("document-tab").first()).toContainText(
      /E2E[ _]RNA[ _]transcript/,
    );
    const reopened = await facts(page);
    expect(reopened.length).toBe(`${rnaSequence.length} bp`);
    expect(reopened.dirty).toBe("saved");
    await openView(page, "Map");
    await expect(refusal("map")).toBeVisible();
    await expect(refusal("map")).toContainText("RNA documents have no OVE surface yet");

    // The lossless `.sdna` project is the native save; save the reopened
    // copy, close it, and prove the project container round-trips RNA too.
    await setNextSavePath(app, projectTarget);
    await page.keyboard.press("Control+Shift+s");
    await expect.poll(() => existsSync(projectTarget)).toBe(true);
    expect(statSync(projectTarget).size).toBeGreaterThan(0);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);

    await openFile(page, app, projectTarget);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab").first()).toHaveAttribute("aria-selected", "true");
    const projectReopened = await facts(page);
    expect(projectReopened.length).toBe(`${rnaSequence.length} bp`);
    expect(projectReopened.dirty).toBe("saved");
    await openView(page, "Map");
    await expect(refusal("map")).toBeVisible();
    await expect(refusal("map")).toContainText("RNA documents have no OVE surface yet");

    // Nothing like an uncaught projection error reached the page at any point.
    expect(pageErrors.filter((message) => message.includes("only supports DNA"))).toEqual([]);
    expect(consoleErrors.filter((message) => message.includes("only supports DNA"))).toEqual([]);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
