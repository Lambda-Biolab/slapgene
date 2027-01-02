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
import { forceExit } from "./force-exit";

/**
 * Flip / Reverse Complement E2E.
 *
 * The flow runs against the real Electron renderer, the real core authority and
 * the pinned OVE surfaces. The committed `annotated_preservation.gb` fixture
 * (240 bp, circular, four annotated features) is copied into a temporary
 * workspace; no shipped fixture is modified. The flat GenBank load starts
 * without History; the flip is one whole-document core command that lazily
 * creates the Initial root plus one flip event, one undo, with every feature
 * span mirrored and the strands flipped. The menu advertises Ctrl+Alt+Left, so
 * one test drives that shortcut instead of the item.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "flip-reverse-complement-e2e";
const FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
const LENGTH = 240;

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

function createWorkspace(): {
  readonly root: string;
  readonly userDataDir: string;
  readonly annotated: string;
  readonly flippedSave: string;
  readonly undoneSave: string;
} {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-flip-"));
  const annotated = path.join(root, "annotated_preservation.gb");
  copyFileSync(FIXTURE, annotated);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    annotated,
    flippedSave: path.join(root, "flipped.gb"),
    undoneSave: path.join(root, "undone.gb"),
  };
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

async function launchApp(
  workspace: ReturnType<typeof createWorkspace>,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace.userDataDir),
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

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: {
            setNextOpenPath(path: string | null): void;
            setNextSavePath(path: string | null): void;
          };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  const item = await menuItem(page, "File", /^Save As/);
  await item.click();
  await expect.poll(() => existsSync(target)).toBe(true);
}

async function menuItem(
  page: Page,
  menu: string,
  item: RegExp | string,
): Promise<ReturnType<Page["getByRole"]>> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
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
  readonly history: string;
  readonly features: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      revision: text("info-document-revision"),
      history: text("info-document-history"),
      features: text("info-document-features"),
    };
  });
}

/**
 * The sequence the pinned OVE row view renders, read from its own props.
 * `dna-ends.spec.ts` records that the row view keeps its first-mount sequence
 * prop, so this helper is used only for the state as opened; every post-flip
 * residue assertion goes through a Save As and the file the app wrote.
 */
async function renderedSequence(page: Page): Promise<string> {
  await openView(page, "Sequence");
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
  await expect(
    page.locator('.ove-surface--active[data-panel="sequence"] .veRowView'),
  ).toContainText(/[acgtACGT]/);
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

/** Case-preserving IUPAC-free DNA reverse complement for the assertion. */
function reverseComplement(sequence: string): string {
  const complement: Record<string, string> = {
    A: "T",
    C: "G",
    G: "C",
    T: "A",
    a: "t",
    c: "g",
    g: "c",
    t: "a",
  };
  return [...sequence]
    .reverse()
    .map((base) => complement[base] ?? "")
    .join("");
}

/**
 * The residues a saved GenBank file holds, upper-cased. Undo and redo change
 * the core document while the pinned OVE row view keeps its first-mount
 * sequence prop, so exact post-flip residues are read from the file the app
 * wrote, exactly as `dna-ends.spec.ts` does.
 */
function savedResidues(file: string): string {
  const text = readFileSync(file, "utf8");
  const origin = text.slice(text.indexOf("ORIGIN"));
  return origin
    .replace(/^ORIGIN/, "")
    .split("\n")
    .map((line) => line.replace(/\d+/g, "").replace(/[^A-Za-z]/g, ""))
    .join("")
    .toUpperCase();
}

/** The location cell of the named feature row, as the table shows it. */
async function featureLocation(page: Page, name: string): Promise<string> {
  await openView(page, "Features");
  const location = await page
    .getByTestId("features-table-row")
    .filter({ hasText: name })
    .locator('[data-testid="feature-location"]')
    .textContent();
  if (location === null) throw new Error(`feature row ${name} has no location`);
  return location.trim();
}

async function flipAvailability(page: Page): Promise<string | null> {
  const item = await menuItem(page, "View", "Flip / Reverse Complement");
  const availability = await item.getAttribute("data-availability");
  await page.keyboard.press("Escape");
  return availability;
}

// The packet asks for the RNA/protein refusal only "if one is reachable". An
// RNA document is not reachable in the built shell today: the pinned OVE
// adapter projection is DNA-only and throws `AdapterDocumentError: R1c
// projection only supports DNA documents, received rna` while mounting, which
// blanks the renderer. That is a pre-existing defect outside this slice (the
// adapter is not owned here), so the availability test covers the empty shell
// only; the store's `not-dna` refusal is unit-tested headlessly.
test("the entry is unavailable with no document open", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    expect(await flipAvailability(page)).toBe("unavailable");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("flips the annotated fixture with one command and undoes it in one step", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.annotated);
    const opened = await facts(page);
    expect(opened.length).toBe(`${LENGTH} bp`);
    expect(opened.revision).toBe("0");
    expect(opened.history).toBe("");

    const residuesBefore = await renderedSequence(page);
    expect(residuesBefore).toHaveLength(LENGTH);
    const locationBefore = await featureLocation(page, "color feature");

    // With a DNA document open the entry tells the truth.
    const item = await menuItem(page, "View", "Flip / Reverse Complement");
    await expect(item).toHaveAttribute("data-availability", "available");
    await item.click();

    // One apply: one revision, the lazily created Initial root plus one flip
    // event (two History events), and one status message that states the
    // length and the core's annotation warning count.
    const flipped = await facts(page);
    expect(flipped.revision).toBe("1");
    expect(flipped.history).toBe("2");
    expect(flipped.length).toBe(`${LENGTH} bp`);
    await expect(page.getByTestId("status-message")).toContainText(
      "Reversed complement of annotated_preservation",
    );
    await expect(page.getByTestId("status-message")).toContainText(`${LENGTH} bp`);
    await expect(page.getByTestId("status-message")).toContainText("0 annotation warnings");

    // The sequence is the reverse complement, read from the file the app
    // wrote: the first residues now match the complement of the original last
    // residues. The pinned OVE row view keeps its first-mount prop, so it is
    // not the evidence here.
    await saveAs(page, app, workspace.flippedSave);
    const savedFlipped = savedResidues(workspace.flippedSave);
    const expectedFlipped = reverseComplement(residuesBefore.toUpperCase());
    expect(savedFlipped).toBe(expectedFlipped);
    expect(savedFlipped.slice(0, 30)).toBe(expectedFlipped.slice(0, 30));

    // The single-segment forward span mirrors and the strand flips: the
    // half-open segment [s, e) becomes [L-e, L-s).
    const [start, end] = (locationBefore.match(/(\d+)–(\d+)/) ?? []).slice(1, 3).map(Number);
    expect(start).toBeDefined();
    expect(end).toBeDefined();
    const mirrored = `${String(LENGTH - end!)}–${String(LENGTH - start!)}`;
    await expect.poll(async () => await featureLocation(page, "color feature")).toBe(mirrored);

    // The History holds the Initial root and exactly the one whole-molecule
    // flip node.
    await openView(page, "History");
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Reverse complement whole molecule" }),
    ).toHaveCount(1);

    // One undo returns sequence and span exactly, adding one History event.
    await page.keyboard.press("Control+z");
    const undone = await facts(page);
    expect(undone.revision).toBe("2");
    expect(undone.history).toBe("3");
    await saveAs(page, app, workspace.undoneSave);
    expect(savedResidues(workspace.undoneSave)).toBe(residuesBefore.toUpperCase());
    await expect
      .poll(async () => await featureLocation(page, "color feature"))
      .toBe(locationBefore);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("does not flip while a modal dialog is open", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.annotated);
    const opened = await facts(page);
    expect(opened.revision).toBe("0");
    expect(opened.history).toBe("");

    // The Preferences dialog's first focus is its non-editable Close button, so
    // the editable-target guard alone does not keep the document shortcut out.
    await page.keyboard.press("Control+,");
    await expect(page.getByTestId("preferences-dialog")).toBeVisible();
    await page.keyboard.press("Control+Alt+ArrowLeft");

    const unchanged = await facts(page);
    expect(unchanged.revision).toBe("0");
    expect(unchanged.history).toBe("");
    await expect(page.getByTestId("preferences-dialog")).toBeVisible();
    await expect(page.getByTestId("status-message")).not.toContainText("Reversed complement");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("Ctrl+Alt+Left runs the flip through the advertised shortcut", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.annotated);
    await saveAs(page, app, workspace.undoneSave);
    const residuesBefore = savedResidues(workspace.undoneSave);
    expect(residuesBefore).toHaveLength(LENGTH);

    await page.keyboard.press("Control+Alt+ArrowLeft");

    await expect(page.getByTestId("status-message")).toContainText(
      "Reversed complement of annotated_preservation",
    );
    const flipped = await facts(page);
    expect(flipped.revision).toBe("1");
    expect(flipped.history).toBe("2");
    // The row view keeps its first-mount prop, so the shortcut evidence is the
    // file the app wrote after the flip, not the rendered row.
    await saveAs(page, app, workspace.flippedSave);
    expect(savedResidues(workspace.flippedSave)).toBe(reverseComplement(residuesBefore));
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
