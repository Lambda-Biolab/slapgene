import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
 * Edit DNA Ends E2E.
 *
 * The flow runs against the real Electron renderer, the real core authority and
 * the real document service. The committed 240 bp linear GenBank fixture is
 * copied into a temporary workspace, so no shipped fixture is modified. The
 * circular pUC19 fixture proves the named refusal.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "dna-ends-e2e";
const LINEAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_linear.gb",
);
const CIRCULAR_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
/** Trimmed from each end, and appended at 5' and 3', by the first test. */
const TRIM = 5;
const ADD_5 = "GGTACC";
const ADD_3 = "AATT";
/** Core clips the CDS and the marker and shifts the promoter by the net delta. */
const EDITED_SPANS = ["6–91", "121–181", "201–236"];

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly linear: string;
  readonly circular: string;
  readonly saved: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-dna-ends-"));
  const linear = path.join(root, "annotated_linear.gb");
  const circular = path.join(root, "pUC19.gb");
  copyFileSync(LINEAR_FIXTURE, linear);
  copyFileSync(CIRCULAR_FIXTURE, circular);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    linear,
    circular,
    saved: path.join(root, "dna_ends_roundtrip.gb"),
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
  tabs: number,
): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(tabs);
}

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  await (await menuItem(page, "File", "Save As…")).click();
  await expect.poll(() => existsSync(target)).toBe(true);
}

/** Save the addressed document to its existing path. */
async function save(page: Page): Promise<void> {
  await chooseMenuItem(page, "File", /^Save$/u);
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
}

async function closeActive(page: Page, remaining: number): Promise<void> {
  await page.keyboard.press("Control+w");
  await expect(page.getByTestId("document-tab")).toHaveCount(remaining);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<void> {
  const entry = await menuItem(page, menu, item);
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
}

interface Facts {
  readonly length: string;
  readonly revision: string;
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

async function openSequenceView(page: Page): Promise<void> {
  await openView(page, "Sequence");
  await expect(
    page.locator('.ove-surface--active[data-panel="sequence"] .veRowView'),
  ).toContainText(/[ACGT]/);
}

/** The Features table's location labels, in the table's own order. */
async function featureLocations(page: Page): Promise<readonly string[]> {
  await openView(page, "Features");
  const cells = await page.getByTestId("feature-location").allTextContents();
  return cells.map((text) => text.trim()).sort();
}

async function openDnaEnds(page: Page): Promise<Locator> {
  await chooseMenuItem(page, "Edit", /^Edit DNA Ends/);
  const dialog = page.getByTestId("dna-ends-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

function sorted(locations: readonly string[]): readonly string[] {
  return [...locations].sort();
}

/**
 * The residues the saved GenBank file holds. Undo and redo change the core
 * document while the pinned OVE row view keeps its first-mount sequence prop,
 * so the exact post-undo/redo residues are read back from the file the app
 * wrote, not from that prop.
 */
function savedResidues(file: string): string {
  const text = readFileSync(file, "utf8");
  const origin = text.slice(text.indexOf("ORIGIN"));
  const residues: string[] = [];
  for (const line of origin.split("\n").slice(1)) {
    if (line.startsWith("//")) break;
    residues.push(line.replace(/[^A-Za-z]/gu, ""));
  }
  return residues.join("").toUpperCase();
}

test("trims and extends a linear document with one v2 edit event, then round-trips", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.linear, 1);
    const sourceFacts = await facts(page);
    expect(sourceFacts.length).toBe("240 bp");
    expect(sourceFacts.topology).toBe("linear");
    expect(sourceFacts.revision).toBe("0");

    await openSequenceView(page);
    const source = await renderedSequence(page);
    expect(source).toHaveLength(240);

    const originalSpans = await featureLocations(page);
    expect(sorted(originalSpans)).toEqual(sorted(["0–90", "120–180", "200–240"]));

    // Opening the dialog with no input makes no change: Apply is disabled and
    // the preview quotes the untouched sequence.
    const dialog = await openDnaEnds(page);
    await expect(dialog.getByTestId("dna-ends-document")).toContainText("240 bp");
    await expect(dialog.getByTestId("dna-ends-document")).toContainText("linear");
    await expect(dialog.getByTestId("dna-ends-preview-length")).toHaveText(
      "Result: 240 bp after trimming 0 and adding 0 bases",
    );
    await expect(dialog.getByTestId("dna-ends-unchanged")).toBeVisible();
    await expect(dialog.getByTestId("dna-ends-apply")).toBeDisabled();
    await expect(dialog.getByTestId("dna-ends-rule")).toContainText(
      "one compound command of deletes then inserts",
    );
    await expect(dialog.getByTestId("dna-ends-rule")).toContainText(
      "clipped to the surviving residues",
    );
    await expect(dialog.getByTestId("dna-ends-alphabet")).toContainText("ACGTRYSWKMBDHVN");

    // Lower case and whitespace are normalised; the preview runs core's own
    // edits, so these are the resulting bases, not dialog arithmetic.
    await dialog.getByTestId("dna-ends-trim-5").fill(String(TRIM));
    await dialog.getByTestId("dna-ends-trim-3").fill(String(TRIM));
    await dialog.getByTestId("dna-ends-add-5").fill("ggt acc");
    await dialog.getByTestId("dna-ends-add-3").fill("AAT T");
    await expect(dialog.getByTestId("dna-ends-preview-length")).toHaveText(
      "Result: 240 bp after trimming 10 and adding 10 bases",
    );
    await expect(dialog.getByTestId("dna-ends-preview-first")).toHaveText("GGTACCTATA");
    await expect(dialog.getByTestId("dna-ends-preview-last")).toHaveText("CGCGGAAATT");
    await expect(dialog.getByTestId("dna-ends-preview-annotations")).toHaveText(
      "Core reports: 2 features clipped to the surviving residues.",
    );
    await expect(dialog.getByTestId("dna-ends-apply")).toBeEnabled();

    // Cancel submits nothing.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await facts(page)).revision).toBe(sourceFacts.revision);
    expect((await facts(page)).history).toBe(sourceFacts.history);

    const before = await facts(page);
    const reopened = await openDnaEnds(page);
    await reopened.getByTestId("dna-ends-trim-5").fill(String(TRIM));
    await reopened.getByTestId("dna-ends-trim-3").fill(String(TRIM));
    await reopened.getByTestId("dna-ends-add-5").fill(ADD_5);
    await reopened.getByTestId("dna-ends-add-3").fill(ADD_3);
    await reopened.getByTestId("dna-ends-apply").click();
    await expect(reopened).toHaveCount(0);

    // Flat GenBank opens without History. The first v2 edit seeds one root and
    // records the compound edit as the second event.
    const applied = await facts(page);
    expect(applied.revision).toBe(String(Number(before.revision) + 1));
    expect(before.history).toBe("");
    expect(applied.history).toBe("2");
    expect(applied.length).toBe("240 bp");
    expect(applied.dirty).toBe("unsaved changes");

    // Core clips the CDS and the marker where they cross a trimmed boundary and
    // keeps the promoter; the 3' addition never extends an existing feature.
    expect(sorted(await featureLocations(page))).toEqual(sorted(EDITED_SPANS));

    // The root and the one compound edit are separate v2 events.
    await openView(page, "History");
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    await expect(page.getByTestId("history-label")).toHaveCount(2);
    await expect(
      page.getByTestId("history-table").getByText("Compound edit (4 operations)"),
    ).toBeVisible();

    const expected = `${ADD_5}${source.slice(TRIM, source.length - TRIM)}${ADD_3}`;

    // Save the applied state and read the exact residues back from GenBank.
    await saveAs(page, app, workspace.saved);
    await expect.poll(() => savedResidues(workspace.saved)).toBe(expected);

    // Undo restores the exact residues and spans. Core records the undo itself
    // as a History event, so both counters grow while the content reverts.
    await page.keyboard.press("Control+z");
    expect(sorted(await featureLocations(page))).toEqual(sorted(originalSpans));
    const undone = await facts(page);
    expect(undone.length).toBe("240 bp");
    expect(Number(undone.revision)).toBe(Number(applied.revision) + 1);
    expect(undone.history).toBe("3");
    await openView(page, "History");
    await expect(page.getByTestId("history-event-count")).toContainText("3 recorded events");
    await expect(
      page.getByTestId("history-table").getByText("Undo", { exact: true }),
    ).toBeVisible();
    await save(page);
    await expect.poll(() => savedResidues(workspace.saved)).toBe(source);

    // Redo reapplies the same edit.
    await page.keyboard.press("Control+Shift+z");
    expect(sorted(await featureLocations(page))).toEqual(sorted(EDITED_SPANS));
    expect(Number((await facts(page)).revision)).toBe(Number(undone.revision) + 1);
    await save(page);
    await expect.poll(() => savedResidues(workspace.saved)).toBe(expected);

    // Save and reopen preserves residues and annotation spans.
    await closeActive(page, 0);
    await openFile(page, app, workspace.saved, 1);
    expect((await facts(page)).length).toBe("240 bp");
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(expected);
    expect(sorted(await featureLocations(page))).toEqual(sorted(EDITED_SPANS));
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses a circular document by name and submits nothing", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.circular, 1);
    const before = await facts(page);
    expect(before.topology).toBe("circular");

    const dialog = await openDnaEnds(page);
    await expect(dialog.getByTestId("dna-ends-error-code")).toHaveText(
      "dna-ends.circular-document",
    );
    await expect(dialog.getByTestId("dna-ends-refusal")).toContainText("different operation");
    await expect(dialog.getByTestId("dna-ends-refusal")).toContainText("rotates the origin");
    await expect(dialog.getByTestId("dna-ends-apply")).toBeDisabled();
    // The fields are present but cannot produce an apply.
    await dialog.getByTestId("dna-ends-add-5").fill("ACGT");
    await expect(dialog.getByTestId("dna-ends-error-code")).toHaveText(
      "dna-ends.circular-document",
    );
    await expect(dialog.getByTestId("dna-ends-apply")).toBeDisabled();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const after = await facts(page);
    expect(after.revision).toBe(before.revision);
    expect(after.history).toBe(before.history);
    expect(after.length).toBe(before.length);
    expect(after.dirty).toBe("saved");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
