import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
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
 * Restriction digest E2E.
 *
 * The whole flow runs against the real Electron renderer, the real core
 * authority, the real create channel and the real `@slapgene/science`
 * `enzyme-site-search` and `cloning-digest` operations called in-process. The
 * committed pUC19 GenBank fixture is copied into a temporary workspace, so no
 * shipped fixture is modified.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "digest-enzymes-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const PUC19_LENGTH = 2686;
/** pUC19 bases 397..417 (1-based), the EcoRI/BamHI fragment cut from the origin side. */
const ECO_RI_BAM_HI_FRAGMENT = "AATTCGAGCTCGGTACCCGGG";

/** Match the shared fixture's documented window sizes for this spec too. */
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
  const root = mkdtempSync(path.join(tmpdir(), "opengene-digest-"));
  const source = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, source);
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

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry = page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item });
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
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
  await expect(
    page.locator('.ove-surface--active[data-panel="sequence"] .veRowView'),
  ).toContainText(/[ACGT]/);
}

function siteRows(page: Page) {
  return page.getByTestId("enzymes-table").getByTestId("enzymes-table-row");
}

test("chooses catalog enzymes, lists sites, digests a circular document and creates a fragment", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    const sourceFacts = await facts(page);
    expect(sourceFacts.length).toBe(`${PUC19_LENGTH} bp`);
    expect(sourceFacts.topology).toBe("circular");
    expect(sourceFacts.revision).toBe("0");

    // Capture the source sequence before any digest, so its later equality
    // proves the source document was not edited.
    await openSequenceView(page);
    const sourceSequence = await renderedSequence(page);
    expect(sourceSequence).toHaveLength(PUC19_LENGTH);

    // The Enzymes view is real now, and a fresh session already has the
    // default selection (the catalog's six-base cutters).
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzymes-empty-selection")).toHaveCount(0);
    await expect(page.getByTestId("enzymes-summary")).toContainText("for 14 selected enzymes");
    const caveat = page.getByTestId("enzyme-catalog-caveat");
    await expect(caveat).toContainText("612-record");
    await expect(caveat).toContainText("same selection");
    await expect(caveat).toContainText("Common cutters");
    await expect(caveat).toContainText("resets when the app restarts");

    // Choose Enzymes… from the real Enzymes menu.
    await chooseMenuItem(page, "Enzymes", /^Choose Enzymes/);
    const picker = page.getByTestId("enzyme-picker-dialog");
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId("enzyme-picker-count")).toContainText(
      "14 of 612 enzymes selected",
    );
    await expect(picker.getByRole("checkbox")).toHaveCount(612);

    await picker.getByTestId("enzyme-picker-select-all").click();
    await expect(picker.getByTestId("enzyme-picker-count")).toContainText(
      "612 of 612 enzymes selected",
    );
    await picker.getByTestId("enzyme-picker-select-none").click();
    await expect(picker.getByTestId("enzyme-picker-count")).toContainText(
      "0 of 612 enzymes selected",
    );

    // Search by name and by recognition sequence; the count follows checks.
    const search = picker.getByTestId("enzyme-picker-search");
    await search.fill("eco");
    await expect(picker.getByRole("checkbox")).toHaveCount(25);
    await picker.getByRole("checkbox", { name: "EcoRI (GAATTC)", exact: true }).check();
    await search.fill("GGATCC");
    await expect(picker.getByRole("checkbox")).toHaveCount(1);
    await picker.getByRole("checkbox", { name: "BamHI (GGATCC)", exact: true }).check();
    await expect(picker.getByTestId("enzyme-picker-count")).toContainText(
      "2 of 612 enzymes selected",
    );
    await search.fill("");
    await expect(picker.getByRole("checkbox")).toHaveCount(612);
    await picker.getByTestId("enzyme-picker-done").click();
    await expect(picker).toHaveCount(0);

    // Ctrl+E reopens the same session selection.
    await page.keyboard.press("Control+e");
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId("enzyme-picker-count")).toContainText(
      "2 of 612 enzymes selected",
    );
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);

    // The site table uses the science cut positions, shown 1-based.
    await expect(siteRows(page)).toHaveCount(2);
    await expect(page.getByTestId("enzymes-summary")).toContainText(
      "2 sites for 2 selected enzymes",
    );
    await expect(page.getByTestId("enzyme-name")).toHaveText(["EcoRI", "BamHI"]);
    await expect(page.getByTestId("enzyme-cut")).toHaveText(["397", "418"]);
    await expect(page.getByTestId("enzyme-site")).toHaveText(["GAATTC", "GGATCC"]);
    await expect(page.getByTestId("enzyme-strand")).toHaveText(["top", "top"]);
    await expect(page.getByTestId("enzyme-overhang")).toHaveText(["5'", "5'"]);
    await expect(page.getByTestId("enzyme-site-count")).toHaveText(["1", "1"]);

    // Sorting is real: descending cut order then back to ascending.
    await page.getByRole("button", { name: /Cut \(1-based\)/ }).click();
    await expect(page.getByTestId("enzyme-cut")).toHaveText(["418", "397"]);
    await page.getByRole("button", { name: /Cut \(1-based\)/ }).click();
    await expect(page.getByTestId("enzyme-cut")).toHaveText(["397", "418"]);

    // Digest from the real Actions menu.
    await chooseMenuItem(page, "Actions", /^Digest into Fragments/);
    const digest = page.getByTestId("digest-dialog");
    await expect(digest).toBeVisible();
    await expect(digest.getByTestId("digest-document")).toContainText("SYNPUC19CV");
    await expect(digest.getByTestId("digest-document")).toContainText("circular");
    await expect(digest.getByTestId("digest-document")).toContainText("EcoRI + BamHI");
    await expect(digest.getByTestId("digest-summary")).toContainText(
      "2 fragments from the circular document",
    );

    const fragmentRows = digest
      .getByTestId("digest-fragment-table")
      .getByTestId("digest-fragment-table-row");
    await expect(fragmentRows).toHaveCount(2);
    await expect(digest.getByTestId("digest-fragment-start")).toHaveText(["397", "418"]);
    await expect(digest.getByTestId("digest-fragment-length")).toHaveText(["21", "2,665"]);
    await expect(digest.getByTestId("digest-fragment-left-end")).toHaveText(["5' AATT", "5' GATC"]);
    await expect(digest.getByTestId("digest-fragment-right-end")).toHaveText([
      "5' GATC",
      "5' AATT",
    ]);
    // The second fragment spans the origin: it ends before it starts.
    const endCells = digest.getByTestId("digest-fragment-end");
    await expect(endCells.nth(0)).toHaveText("417");
    await expect(endCells.nth(1)).toContainText("396");
    await expect(endCells.nth(1)).toContainText("wraps origin");

    // Selecting the wrap fragment states the provenance-bearing name.
    await fragmentRows.nth(1).click();
    await expect(digest.getByTestId("digest-create-hint")).toContainText(
      "fragment 2 (418–396, wraps origin)",
    );
    await expect(digest.getByTestId("digest-create-hint")).toContainText("2,665 bp");

    // Select the 21 bp fragment and create it as a new document.
    await fragmentRows.nth(0).click();
    await expect(digest.getByTestId("digest-create-hint")).toContainText("fragment 1 (397–417)");
    await expect(digest.getByTestId("digest-create-hint")).toContainText("21 bp");
    await digest.getByTestId("digest-create").click();
    await expect(digest).toHaveCount(0);

    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    const secondTab = page.getByTestId("document-tab").nth(1);
    await expect(secondTab).toHaveAttribute("aria-selected", "true");
    await expect(secondTab).toContainText("EcoRI+BamHI fragment 1 (397–417)");
    const createdFacts = await facts(page);
    expect(createdFacts.length).toBe("21 bp");
    expect(createdFacts.topology).toBe("linear");
    expect(createdFacts.revision).toBe("0");
    expect(createdFacts.history).toBe("2");
    expect(createdFacts.dirty).toBe("unsaved changes");

    // The created document carries exactly the science fragment residues.
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(ECO_RI_BAM_HI_FRAGMENT);

    // The fragment records its digest provenance request as one v2 History
    // event naming the source, enzymes, raw cuts and product facts.
    await openView(page, "History");
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    const labels = (await page.getByTestId("history-label").allTextContents()).map((label) =>
      label.trim(),
    );
    expect(labels).toEqual(["Initial", "Digest EcoRI+BamHI fragment 1 (397–417)"]);
    const digestEvent = page
      .getByTestId("history-event")
      .filter({ hasText: "Digest EcoRI+BamHI fragment 1 (397–417)" });
    await digestEvent.click();
    const parameters = page.getByTestId("inspector-history-parameters");
    await expect(parameters).toContainText('"operation": "cloning-digest"');
    await expect(parameters).toContainText('"sourceDocumentName": "SYNPUC19CV"');
    await expect(parameters).toContainText('"start": 396');
    await expect(parameters).toContainText('"end": 417');
    await expect(parameters).toContainText('"length": 21');
    await expect(page.getByTestId("inspector-history-inputs")).toContainText(
      "SYNPUC19CV · source (recorded source)",
    );

    // The source document is unchanged: same length, revision, History and
    // residues after the digest and the fragment creation.
    await page.getByTestId("document-tab").nth(0).click();
    await expect(page.getByTestId("document-tab").nth(0)).toHaveAttribute("aria-selected", "true");
    const unchanged = await facts(page);
    expect(unchanged.length).toBe(`${PUC19_LENGTH} bp`);
    expect(unchanged.topology).toBe("circular");
    expect(unchanged.revision).toBe(sourceFacts.revision);
    expect(unchanged.history).toBe(sourceFacts.history);
    expect(unchanged.dirty).toBe(sourceFacts.dirty);
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(sourceSequence);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
