import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
 * R5o open-reading-frame E2E.
 *
 * The whole flow runs against the real Electron renderer, the real core
 * authority and the real `@slapgene/science` `orf-finding` operation called
 * in-process by the renderer. The only seam is the documented main-process
 * open-dialog path provider. The document is a temporary GenBank file, so no
 * shipped fixture is modified and nothing is added under `tests/ove`.
 *
 * The 255 bp document contains:
 * - a forward ORF at 1..246 (0-based 0..246): ATG + 80 GCT + TAA, 81 amino
 *   acids, the default 75-aa minimum's only match;
 * - a forward ORF at 247..255 (0-based 246..255): ATG AAA TAA, 2 amino acids;
 * - no reverse-strand ORF (the reverse complement contains no ATG);
 * - a joined `split probe` feature, used to drive the multi-range refusal
 *   through the product's own search navigation rather than a test hook.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r5o-orf-e2e";

const LONG_ORF = `${"ATG"}${"GCT".repeat(80)}TAA`;
const SHORT_ORF = "ATGAAATAA";
const ORF_RESIDUES = `${LONG_ORF}${SHORT_ORF}`;
const FEATURE_LABEL = "split probe";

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
  readonly target: string;
}

function genbank(name: string, residues: string): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 13-NOV-2026`,
    "DEFINITION  R5o open-reading-frame probe.",
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    R5o.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "COMMENT     Synthetic sequence with a known long and short ORF.",
    "FEATURES             Location/Qualifiers",
    "     misc_feature    join(31..90,151..200)",
    `                     /label="${FEATURE_LABEL}"`,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r5o-"));
  const target = path.join(root, "orf_probe.gb");
  writeFileSync(target, genbank("ORFPROBE", ORF_RESIDUES));
  return { root, userDataDir: path.join(root, "user-data"), target };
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

async function openOrf(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: "Find ORFs…" });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("orf-dialog")).toBeVisible();
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

interface DocumentFacts {
  readonly tabs: number;
  readonly name: string;
  readonly revision: string;
  readonly dirty: string;
  readonly history: string;
}

/** Facts the ORF tool must leave untouched; choosing a row is not an edit. */
async function documentFacts(page: Page): Promise<DocumentFacts> {
  return {
    tabs: await page.getByTestId("document-tab").count(),
    name: await infoText(page, "info-document-name"),
    revision: await infoText(page, "info-document-revision"),
    dirty: await infoText(page, "info-document-dirty"),
    history: await infoText(page, "info-document-history"),
  };
}

async function rowStarts(page: Page): Promise<readonly string[]> {
  return page
    .getByTestId("orf-row")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-start") ?? ""));
}

test("finds both known ORFs, sorts, filters and selects without editing, and refuses a multi-range selection", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    const before = await documentFacts(page);
    expect(before.tabs).toBe(1);
    expect(before.revision).toBe("0");

    await openOrf(page);
    const dialog = page.getByTestId("orf-dialog");
    await expect(dialog.getByRole("heading", { name: "Find Open Reading Frames" })).toBeVisible();
    await expect(dialog.getByTestId("orf-document")).toContainText("whole document");
    await expect(dialog.getByTestId("orf-document")).toContainText("255 bases");
    await expect(dialog.getByTestId("orf-min-amino-acids")).toHaveValue("75");
    await expect(dialog.getByTestId("orf-codon-table")).toHaveValue("1");
    await expect(dialog.getByTestId("orf-require-start")).toBeChecked();

    // The stated 75-aa product default (the legacy stranded finder default)
    // shows only the 81-aa ORF.
    await expect(dialog.getByTestId("orf-row")).toHaveCount(1);
    const long = dialog.locator('[data-testid="orf-row"][data-start="1"]');
    await expect(long).toHaveAttribute("data-end", "246");
    await expect(long).toHaveAttribute("data-length", "81");
    await expect(long).toHaveAttribute("data-strand", "+");
    await expect(long).toHaveAttribute("data-start-codon", "ATG");
    await expect(dialog.getByTestId("orf-count")).toContainText("1 ORF found");

    // Lower the minimum: both the long and the short ORF appear, sorted by
    // length descending by default.
    await dialog.getByTestId("orf-min-amino-acids").fill("1");
    await expect(dialog.getByTestId("orf-row")).toHaveCount(2);
    expect(await rowStarts(page)).toEqual(["1", "247"]);
    const short = dialog.locator('[data-testid="orf-row"][data-start="247"]');
    await expect(short).toHaveAttribute("data-end", "255");
    await expect(short).toHaveAttribute("data-length", "2");
    await expect(short).toHaveAttribute("data-strand", "+");
    await expect(short).toHaveAttribute("data-start-codon", "ATG");

    // Length toggles ascending, then back to descending; position starts
    // ascending and toggles descending; strand groups the plus strand first,
    // tie-broken by position.
    await dialog.getByTestId("orf-sort-length").click();
    expect(await rowStarts(page)).toEqual(["247", "1"]);
    await dialog.getByTestId("orf-sort-length").click();
    expect(await rowStarts(page)).toEqual(["1", "247"]);
    await dialog.getByTestId("orf-sort-position").click();
    expect(await rowStarts(page)).toEqual(["1", "247"]);
    await dialog.getByTestId("orf-sort-position").click();
    expect(await rowStarts(page)).toEqual(["247", "1"]);
    await dialog.getByTestId("orf-sort-strand").click();
    expect(await rowStarts(page)).toEqual(["1", "247"]);
    await dialog.getByTestId("orf-sort-length").click();
    expect(await rowStarts(page)).toEqual(["1", "247"]);

    // Every ORF here is forward, so the reverse filter has its own explicit
    // empty state and the forward filter keeps both.
    await dialog.getByTestId("orf-strand-filter").selectOption("-");
    await expect(dialog.getByTestId("orf-row")).toHaveCount(0);
    await expect(dialog.getByTestId("orf-filtered-empty")).toContainText("No ORF matches");
    await dialog.getByTestId("orf-strand-filter").selectOption("+");
    await expect(dialog.getByTestId("orf-row")).toHaveCount(2);
    await dialog.getByTestId("orf-strand-filter").selectOption("all");

    // Raising the minimum above the short ORF's 2 amino acids hides only the
    // short one; raising it past the long ORF as well renders the explicit
    // empty result instead of a blank table.
    await dialog.getByTestId("orf-min-amino-acids").fill("3");
    await expect(dialog.getByTestId("orf-row")).toHaveCount(1);
    await expect(dialog.locator('[data-testid="orf-row"][data-start="1"]')).toHaveAttribute(
      "data-length",
      "81",
    );
    await expect(dialog.locator('[data-testid="orf-row"][data-start="247"]')).toHaveCount(0);
    await dialog.getByTestId("orf-min-amino-acids").fill("100");
    await expect(dialog.getByTestId("orf-row")).toHaveCount(0);
    await expect(dialog.getByTestId("orf-empty")).toContainText(
      "No ORF of at least 100 amino acids",
    );
    await dialog.getByTestId("orf-min-amino-acids").fill("1");
    await expect(dialog.getByTestId("orf-row")).toHaveCount(2);

    // An invalid minimum is the operation's own schema diagnostic, not a
    // local guess.
    await dialog.getByTestId("orf-min-amino-acids").fill("0");
    await expect(dialog.getByTestId("orf-error-code")).toHaveText("science.invalid-parameters");
    await expect(dialog.getByTestId("orf-parameter-hint")).toContainText("whole number");
    await expect(dialog.getByTestId("orf-table")).toHaveCount(0);
    await dialog.getByTestId("orf-min-amino-acids").fill("1");
    await expect(dialog.getByTestId("orf-row")).toHaveCount(2);

    // Selecting a row writes a core selection only, and never re-scopes the
    // table to the ORF that was just selected.
    await short.getByTestId("orf-select").click();
    await expect(page.getByTestId("info-selection-length")).toHaveText("9");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 246–255");
    await expect(dialog.getByTestId("orf-selected")).toContainText("247–255");
    await expect(dialog.getByTestId("orf-selected")).toContainText("2 amino acids");
    await expect(dialog.getByTestId("orf-selected")).toContainText("start codon ATG");
    await expect(dialog.getByTestId("orf-document")).toContainText("whole document");
    await expect(dialog.getByTestId("orf-row")).toHaveCount(2);

    await long.getByTestId("orf-select").click();
    await expect(page.getByTestId("info-selection-length")).toHaveText("246");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 0–246");
    await expect(dialog.getByTestId("orf-selected")).toContainText("1–246");

    // The position convention is defined once in the UI.
    await expect(dialog.getByTestId("orf-convention")).toContainText("1-based and inclusive");
    await expect(dialog.getByTestId("orf-convention")).toContainText(
      "includes the terminal stop codon",
    );
    await expect(dialog.getByTestId("orf-convention")).toContainText("reverse complement");

    // Honesty: an ORF is not a gene and this slice does not annotate.
    await expect(dialog.getByTestId("orf-unavailable")).toContainText("legacy ORF finder");
    await expect(dialog.getByTestId("orf-unavailable")).toContainText("not a gene prediction");
    await expect(dialog.getByTestId("orf-unavailable")).toContainText("selected genetic code");
    await expect(dialog.getByTestId("orf-unavailable")).toContainText(
      "Nested and overlapping ORFs are reported as the operation returns them",
    );
    await expect(dialog.getByTestId("orf-unavailable")).toContainText("Adding features");
    await expect(dialog.getByTestId("orf-unavailable")).toContainText("read-only");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await documentFacts(page)).toEqual(before);

    // A joined feature is a genuine two-range core selection: navigate to it
    // through the real search surface, then reopen the ORF finder.
    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await page.getByTestId("find-input").fill(FEATURE_LABEL);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    await page.getByTestId("find-close").click();
    await expect(page.getByTestId("find-bar")).toHaveCount(0);

    await openOrf(page);
    const multi = page.getByTestId("orf-dialog");
    await expect(multi.getByTestId("orf-error-code")).toHaveText("orf.multi-range");
    await expect(multi.getByTestId("orf-error")).toContainText("2 ranges");
    await expect(multi.getByTestId("orf-multi-range-hint")).toContainText(
      "Disjoint ranges are never joined",
    );
    await expect(multi.getByTestId("orf-table")).toHaveCount(0);
    expect(await documentFacts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
