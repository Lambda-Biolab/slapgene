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
 * R7e PCR primer-design dialog E2E.
 *
 * The flow runs against the real Electron renderer, the real core authority and
 * the real `@slapgene/science` `pcr-primer-design` operation called in-process
 * by the renderer. The only seam is the documented main-process open-dialog
 * path provider. The document is a temporary GenBank file in the workspace, so
 * no shipped fixture is modified and nothing is added under `tests/ove`.
 *
 * The 300 bp template is the R5h corpus `gc-balanced-300-bp` case. Its known
 * pair is forward `GGTAATCCAGCACAATTCGCG` at top-strand bases 1-21 and reverse
 * `CTACCACATTTCATCGCGGGA` at bases 280-300 (top-strand site 280-300, minus
 * strand). The test designs from a whole-document selection, adds both primers
 * as one compound command, then undoes and redoes once.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r7e-primer-design-e2e";

const TEMPLATE =
  "GGTAATCCAGCACAATTCGCGTGTGCTGTTAAATCGTACGACCCGCACCCATTTACACGCCCCTTAGAACTTTGAGCTATCGGAGTCAGTCGCGCCCGTTTAGATGGAAGAGTGTTGGGGACCTGACTGCTGAACAGTCGTTTGATAGACGCTTGGTTCGTACCCCAAGGGTTGTATACTTACCGGAAAAGTGACGTTACTCGCCAGGTGTTTCTTCGCGCCGACTATCAGCTGAGGTGAAATCCGGCGATAAATAACTAAACCGCGGCGTGATAATGGTCCCGCGATGAAATGTGGTAG";
const FORWARD = "GGTAATCCAGCACAATTCGCG";
const REVERSE = "CTACCACATTTCATCGCGGGA";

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
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 12-NOV-2026`,
    "DEFINITION  R7e PCR primer-design probe.",
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    R7e.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "COMMENT     Synthetic 300 bp template with the R5h corpus pair.",
    "FEATURES             Location/Qualifiers",
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r7e-"));
  const target = path.join(root, "pcr_primer_design.gb");
  writeFileSync(target, genbank("PCRPRIMER", TEMPLATE));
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

async function selectAll(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page
    .getByRole("menu", { name: "Edit menu" })
    .getByRole("menuitem", { name: "Select All" })
    .click();
  await expect(page.getByTestId("info-selection-length")).toHaveText(String(TEMPLATE.length));
}

async function openPrimerDesign(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: "Design PCR Primers…" });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("primer-design-dialog")).toBeVisible();
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

async function showPrimers(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "Primers", exact: true }).click();
  await expect(page.getByTestId("primers-table")).toBeVisible();
}

async function showHistory(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "History", exact: true }).click();
  await expect(page.getByTestId("history-table")).toBeVisible();
}

test("designs the corpus pair from a selection, adds both primers, then undoes and redoes once", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    expect(await infoText(page, "info-document-revision")).toBe("0");
    expect(await infoText(page, "info-document-history")).toBe("");
    expect(await infoText(page, "info-document-primers")).toBe("0");

    await selectAll(page);
    await openPrimerDesign(page);
    const dialog = page.getByTestId("primer-design-dialog");

    // The selection is the template, and the pair is the corpus answer.
    await expect(dialog.getByTestId("primer-design-document")).toContainText("selection 1–300");
    await expect(dialog.getByTestId("primer-design-document")).toContainText("300 bases");
    await expect(dialog.getByTestId("primer-design-amplicon")).toContainText("Amplicon: 300 bp");
    // The target Tm control starts at the science's own default, not a copy.
    await expect(dialog.getByTestId("primer-design-target-tm")).toHaveValue("60");

    const forward = dialog.getByTestId("primer-design-forward");
    await expect(forward).toHaveAttribute("data-strand", "forward");
    await expect(forward).toHaveAttribute("data-binding-start", "1");
    await expect(forward).toHaveAttribute("data-binding-end", "21");
    await expect(dialog.getByTestId("primer-design-forward-sequence")).toHaveText(FORWARD);
    await expect(dialog.getByTestId("primer-design-forward-binding")).toContainText(
      "1–21 · forward strand (top strand 5′ end)",
    );
    await expect(dialog.getByTestId("primer-design-forward-tm")).toHaveText("58.4 °C");
    await expect(dialog.getByTestId("primer-design-forward-gc")).toHaveText("52.4%");

    const reverse = dialog.getByTestId("primer-design-reverse");
    await expect(reverse).toHaveAttribute("data-strand", "reverse");
    await expect(reverse).toHaveAttribute("data-binding-start", "280");
    await expect(reverse).toHaveAttribute("data-binding-end", "300");
    await expect(dialog.getByTestId("primer-design-reverse-sequence")).toHaveText(REVERSE);
    await expect(dialog.getByTestId("primer-design-reverse-binding")).toContainText(
      "280–300 · reverse strand (top strand 3′ end)",
    );
    await expect(dialog.getByTestId("primer-design-reverse-tm")).toHaveText("58.5 °C");
    await expect(dialog.getByTestId("primer-design-reverse-gc")).toHaveText("52.4%");

    // The constrained scan qualified both edges, so no fallback warning.
    await expect(dialog.getByTestId("primer-design-best-effort")).toHaveCount(0);

    // Copy is offered for each sequence, and the model states its limits.
    await expect(dialog.getByTestId("primer-design-forward-copy")).toBeVisible();
    await expect(dialog.getByTestId("primer-design-reverse-copy")).toBeVisible();
    await dialog.getByTestId("primer-design-forward-copy").click();
    await expect(dialog.getByTestId("primer-design-copy-status")).toContainText(
      "Forward primer sequence copied",
    );
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(FORWARD);
    await dialog.getByTestId("primer-design-reverse-copy").click();
    await expect(dialog.getByTestId("primer-design-copy-status")).toContainText(
      "Reverse primer sequence copied",
    );
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(REVERSE);
    await expect(dialog.getByTestId("primer-design-unavailable")).toContainText(
      "legacy edge-binding heuristic",
    );
    await expect(dialog.getByTestId("primer-design-unavailable")).toContainText("not primer3");
    await expect(dialog.getByTestId("primer-design-unavailable")).toContainText(
      "only to amplify the template",
    );
    await expect(dialog.getByTestId("primer-design-unavailable")).toContainText(
      "off-target binding",
    );
    await expect(dialog.getByTestId("primer-design-unavailable")).toContainText("hairpins");
    await expect(dialog.getByTestId("primer-design-unavailable")).toContainText("target Tm");
    await expect(dialog.getByTestId("primer-design-unavailable")).toContainText("read-only");
    await expect(dialog.getByTestId("primer-design-unavailable")).toContainText("oligo-homodimer");

    // Add: one command, both primers, named from the document.
    await dialog.getByTestId("primer-design-add").click();
    await expect(dialog.getByTestId("primer-design-added")).toContainText("PCR forward (1–21)");
    await expect(dialog.getByTestId("primer-design-added")).toContainText("PCR reverse (280–300)");
    await expect(dialog.getByTestId("primer-design-added")).toContainText("one undoable edit");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await showPrimers(page);
    await expect(page.getByTestId("primers-table-row")).toHaveCount(2);
    const forwardRow = page.getByTestId("primers-table-row").filter({ hasText: "PCR forward" });
    await expect(forwardRow.getByTestId("primer-name")).toHaveText("PCR forward");
    await expect(forwardRow.getByTestId("primer-binding")).toContainText("0–21");
    await expect(forwardRow.getByTestId("primer-strand")).toHaveText("forward strand");
    await expect(forwardRow).toContainText(FORWARD);

    const reverseRow = page.getByTestId("primers-table-row").filter({ hasText: "PCR reverse" });
    await expect(reverseRow.getByTestId("primer-name")).toHaveText("PCR reverse");
    await expect(reverseRow.getByTestId("primer-binding")).toContainText("279–300");
    await expect(reverseRow.getByTestId("primer-strand")).toHaveText("reverse strand");
    await expect(reverseRow).toContainText(REVERSE);

    expect(await infoText(page, "info-document-primers")).toBe("2");
    expect(await infoText(page, "info-document-revision")).toBe("1");
    expect(await infoText(page, "info-document-history")).toBe("2");

    // History records one compound node for the pair, not two primer nodes.
    await showHistory(page);
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(2);
    await expect(
      page.getByTestId("history-event").filter({ hasText: "Compound edit (2 operations)" }),
    ).toHaveCount(1);

    // One undo removes both primers; the undo is its own History node.
    await showPrimers(page);
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("primers-table-row")).toHaveCount(0);
    expect(await infoText(page, "info-document-primers")).toBe("0");
    expect(await infoText(page, "info-document-revision")).toBe("2");
    expect(await infoText(page, "info-document-history")).toBe("3");
    await showHistory(page);
    await expect(page.getByTestId("history-event-count")).toContainText("3 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(3);
    await expect(page.getByTestId("history-label").filter({ hasText: "Undo" })).toHaveCount(1);

    // Redo restores both primers and the same spans.
    await page.keyboard.press("Control+Shift+z");
    await showPrimers(page);
    await expect(page.getByTestId("primers-table-row")).toHaveCount(2);
    await expect(
      page
        .getByTestId("primers-table-row")
        .filter({ hasText: "PCR forward" })
        .getByTestId("primer-binding"),
    ).toContainText("0–21");
    await expect(
      page
        .getByTestId("primers-table-row")
        .filter({ hasText: "PCR reverse" })
        .getByTestId("primer-binding"),
    ).toContainText("279–300");
    expect(await infoText(page, "info-document-primers")).toBe("2");
    expect(await infoText(page, "info-document-revision")).toBe("3");
    expect(await infoText(page, "info-document-history")).toBe("4");
    await showHistory(page);
    await expect(page.getByTestId("history-event")).toHaveCount(4);
    await expect(page.getByTestId("history-label").filter({ hasText: "Redo" })).toHaveCount(1);
    await expect(
      page.getByTestId("history-event").filter({ hasText: "Compound edit (2 operations)" }),
    ).toHaveCount(1);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
