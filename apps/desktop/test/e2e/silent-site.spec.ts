import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
 * G03b silent restriction-site editing E2E.
 *
 * The real Electron renderer drives the real in-process
 * `@slapgene/science` `silent-site-edit` operation; the only seam is the
 * documented main-process open-dialog path provider. Three temporary GenBank
 * files carry the hand-derived cases:
 *
 * - `create_probe.gb` (`ATG GGA TCT TAA`, M G S *): one synonymous T->C at
 *   1-based position 9 creates the BamHI site GGATCC at position 4;
 * - `site_probe.gb` (`ATG GGA TCC TAA`, the same protein with the site):
 *   six single-base synonymous edits remove it, the first an A->C at 1-based
 *   position 6 (GGA -> GGC, glycine);
 * - `locked_probe.gb` (`ATG TGG ATG TGG`, M W M W): no codon has a synonym in
 *   the standard code, so the operation refuses by name.
 *
 * The create and destroy cases assert the candidate list, the marked base, the
 * invariance proof, the applied sequence and exactly one revision, History node
 * and undo. The refusal case asserts the operation's own diagnostic code is
 * rendered. The suite runs at the shared default and minimum (960x640) windows
 * when `SLAPGENE_E2E_WINDOW_SIZE` selects them.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g03b-silent-site-e2e";
const AXE_SOURCE = readFileSync(
  path.join(APP_ROOT, "../../node_modules/axe-core/axe.min.js"),
  "utf8",
);
const AXE_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22a",
  "wcag22aa",
  "best-practice",
] as const;

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

/** `ATG GGA TCT TAA`; one synonymous base away from a BamHI site. */
const CREATE_PROBE = "ATGGGATCTTAA";
/** `ATG GGA TCC TAA`; the site is present. */
const SITE_PROBE = "ATGGGATCCTAA";
/** `ATG TGG ATG TGG`; methionine and tryptophan have no synonyms. */
const LOCKED_PROBE = "ATGTGGATGTGG";

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly create: string;
  readonly site: string;
  readonly locked: string;
}

function genbank(name: string, residues: string, definition: string): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 14-NOV-2026`,
    `DEFINITION  ${definition}.`,
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    G03b.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "COMMENT     Synthetic sequence for the silent site editing probe.",
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g03b-silent-site-"));
  const create = path.join(root, "create_probe.gb");
  const site = path.join(root, "site_probe.gb");
  const locked = path.join(root, "locked_probe.gb");
  writeFileSync(create, genbank("CREATEPROBE", CREATE_PROBE, "Silent site creation probe"));
  writeFileSync(site, genbank("SITEPROBE", SITE_PROBE, "Silent site removal probe"));
  writeFileSync(locked, genbank("LOCKEDPROBE", LOCKED_PROBE, "Silent site refusal probe"));
  return { root, userDataDir: path.join(root, "user-data"), create, site, locked };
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
  await page.evaluate(AXE_SOURCE);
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

async function info(page: Page, testId: string): Promise<string> {
  const locator = page.getByTestId(testId);
  if ((await locator.count()) === 0) return "absent";
  return (await locator.first().textContent())?.trim() ?? "";
}

async function chooseToolsCommand(page: Page, label: string): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: label });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
}

function pane(page: Page): Locator {
  return page.locator('[data-testid="workspace-pane"][data-pane-id="primary"]');
}

async function openView(page: Page, label: "Sequence" | "History"): Promise<void> {
  await pane(page).getByRole("tab", { name: label, exact: true }).click();
}

async function firstRowText(page: Page): Promise<string> {
  const text = await page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first()
    .textContent();
  return (text ?? "").replace(/\s+/gu, "");
}

async function expectNoSeriousViolations(page: Page, surface: string): Promise<void> {
  const violations = await page.evaluate(
    async (tags) => {
      const scoped = window as unknown as {
        axe?: {
          run: (
            context: unknown,
            options: unknown,
          ) => Promise<{
            violations: readonly {
              readonly id: string;
              readonly impact: string | null;
            }[];
          }>;
        };
      };
      if (scoped.axe === undefined) throw new Error("axe-core is not installed");
      const result = await scoped.axe.run(document, {
        runOnly: { type: "tag", values: tags },
      });
      return result.violations
        .filter((violation) => violation.impact === "critical" || violation.impact === "serious")
        .map((violation) => `${violation.id} (${violation.impact ?? "unknown"})`);
    },
    [...AXE_TAGS],
  );
  expect(violations, `${surface} axe violations`).toEqual([]);
}

test("creates a silent BamHI site with one base, one revision and one undo", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.create);
    await expect(page.getByTestId("info-document-length")).toHaveText("12 bp");
    const revisionBefore = Number(await info(page, "info-document-revision"));
    const historyBefore = Number(await info(page, "info-document-history"));

    await chooseToolsCommand(page, "Silent Site Editing…");
    const dialog = page.getByTestId("silent-site-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("silent-site-mode-create")).toBeChecked();
    await expect(dialog.getByTestId("silent-site-enzyme")).toHaveValue("BamHI");
    await expect(dialog.getByTestId("silent-site-frame")).toHaveValue("1");
    await expect(dialog.getByTestId("silent-site-max-changes")).toHaveValue("2");
    await dialog.getByTestId("silent-site-max-changes").selectOption("1");

    await expect(dialog.getByTestId("silent-site-enzyme-name")).toHaveText("BamHI (GGATCC)");
    await expect(dialog.getByTestId("silent-site-candidate-count")).toHaveText("1");
    const invariant = dialog.getByTestId("silent-site-invariant");
    await expect(invariant).toHaveAttribute("data-protein", "MGS*");
    await expect(invariant).toContainText("Translation is unchanged");

    const candidates = dialog.getByTestId("silent-site-candidate-row");
    await expect(candidates).toHaveCount(1);
    await expect(candidates.nth(0)).toHaveAttribute("data-changes", "1");
    await expect(candidates.nth(0)).toHaveAttribute("data-created", "1");
    await expect(candidates.nth(0)).toHaveAttribute("data-removed", "0");

    // The changed base is 1-based position 9; its codon is TCT -> TCC, both
    // serine, and the context window marks the C.
    const onlyRow = candidates.nth(0);
    const change = onlyRow.getByTestId("silent-site-change");
    await expect(change).toHaveAttribute("data-position", "9");
    await expect(change).toHaveAttribute("data-from", "T");
    await expect(change).toHaveAttribute("data-to", "C");
    await expect(change).toContainText("TCT→TCC");
    await expect(change).toContainText("(S)");
    const marked = onlyRow.getByTestId("silent-site-context").locator("mark");
    await expect(marked).toHaveCount(1);
    await expect(marked).toHaveText("C");
    await expect(dialog.getByTestId("silent-site-candidate-select").first()).toBeChecked();

    // The mounted dialog is a new axe surface: no critical or serious finding.
    await expectNoSeriousViolations(page, "silent-site dialog");

    const apply = dialog.getByTestId("silent-site-apply");
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(dialog).toHaveCount(0);

    // One replace advances one revision. The first mutation creates the Initial
    // History root plus this command's event.
    await expect
      .poll(async () => info(page, "info-document-revision"), { message: "apply revision" })
      .toBe(String(revisionBefore + 1));
    await expect
      .poll(async () => info(page, "info-document-history"), { message: "apply history" })
      .toBe(String(historyBefore + (historyBefore === 0 ? 2 : 1)));
    await openView(page, "Sequence");
    await expect
      .poll(async () => firstRowText(page), { message: "edited sequence" })
      .toBe(SITE_PROBE);
    const appliedSequence = await firstRowText(page);
    expect(appliedSequence).toContain("GGATCC");

    // The same tool proves the site exists and the translation is byte-identical:
    // destroy mode now finds one removable occurrence of the protein MGS*.
    await chooseToolsCommand(page, "Silent Site Editing…");
    const after = page.getByTestId("silent-site-dialog");
    await expect(after).toBeVisible();
    await after.getByTestId("silent-site-mode-destroy").check();
    await after.getByTestId("silent-site-max-changes").selectOption("1");
    await expect(after.getByTestId("silent-site-invariant")).toHaveAttribute(
      "data-protein",
      "MGS*",
    );
    const removable = after.getByTestId("silent-site-candidate-row");
    await expect(removable).toHaveCount(6);
    await expect(removable.nth(0)).toHaveAttribute("data-removed", "1");
    await page.keyboard.press("Escape");
    await expect(after).toHaveCount(0);

    await openView(page, "History");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(
      labels
        .map((label) => label.trim())
        .filter((label) => label === "Replace 12 bp with 12 bp at 0"),
    ).toHaveLength(1);

    // One undo restores the pre-edit sequence and records its own node.
    await page.keyboard.press("Control+z");
    await expect
      .poll(async () => info(page, "info-document-revision"), { message: "undo revision" })
      .toBe(String(revisionBefore + 2));
    await expect
      .poll(async () => info(page, "info-document-history"), { message: "undo history" })
      .toBe(String(historyBefore + (historyBefore === 0 ? 3 : 2)));
    await openView(page, "Sequence");
    await expect
      .poll(async () => firstRowText(page), { message: "undone sequence" })
      .toBe(CREATE_PROBE);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("removes every BamHI occurrence with one base, one revision and one undo", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.site);
    await expect(page.getByTestId("info-document-length")).toHaveText("12 bp");
    const revisionBefore = Number(await info(page, "info-document-revision"));
    const historyBefore = Number(await info(page, "info-document-history"));

    await chooseToolsCommand(page, "Silent Site Editing…");
    const dialog = page.getByTestId("silent-site-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("silent-site-mode-destroy").check();
    await dialog.getByTestId("silent-site-max-changes").selectOption("1");

    await expect(dialog.getByTestId("silent-site-enzyme-name")).toHaveText("BamHI (GGATCC)");
    await expect(dialog.getByTestId("silent-site-candidate-count")).toHaveText("6");
    await expect(dialog.getByTestId("silent-site-invariant")).toHaveAttribute(
      "data-protein",
      "MGS*",
    );
    const candidates = dialog.getByTestId("silent-site-candidate-row");
    await expect(candidates).toHaveCount(6);
    for (let index = 0; index < 6; index += 1) {
      await expect(candidates.nth(index)).toHaveAttribute("data-changes", "1");
      await expect(candidates.nth(index)).toHaveAttribute("data-created", "0");
      await expect(candidates.nth(index)).toHaveAttribute("data-removed", "1");
    }

    // The smallest edit that breaks the site: 1-based position 6, A -> C, so
    // GGA (glycine) becomes GGC (glycine).
    const firstRow = candidates.nth(0);
    const change = firstRow.getByTestId("silent-site-change");
    await expect(change).toHaveAttribute("data-position", "6");
    await expect(change).toHaveAttribute("data-from", "A");
    await expect(change).toHaveAttribute("data-to", "C");
    await expect(change).toContainText("GGA→GGC");
    await expect(change).toContainText("(G)");
    const marked = firstRow.getByTestId("silent-site-context").locator("mark");
    await expect(marked).toHaveCount(1);
    await expect(marked).toHaveText("C");

    await dialog.getByTestId("silent-site-apply").click();
    await expect(dialog).toHaveCount(0);

    await expect
      .poll(async () => info(page, "info-document-revision"), { message: "apply revision" })
      .toBe(String(revisionBefore + 1));
    await expect
      .poll(async () => info(page, "info-document-history"), { message: "apply history" })
      .toBe(String(historyBefore + (historyBefore === 0 ? 2 : 1)));
    await openView(page, "Sequence");
    await expect
      .poll(async () => firstRowText(page), { message: "edited sequence" })
      .toBe("ATGGGCTCCTAA");
    expect(await firstRowText(page)).not.toContain("GGATCC");

    // The site is gone: the same tool now refuses by name.
    await chooseToolsCommand(page, "Silent Site Editing…");
    const after = page.getByTestId("silent-site-dialog");
    await expect(after).toBeVisible();
    await after.getByTestId("silent-site-mode-destroy").check();
    await expect(after.getByTestId("silent-site-error-code")).toHaveText(
      "science.silent-site.no-site",
    );
    await expect(after.getByTestId("silent-site-candidate-table")).toHaveCount(0);
    await expect(after.getByTestId("silent-site-apply")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(after).toHaveCount(0);

    await openView(page, "History");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(
      labels
        .map((label) => label.trim())
        .filter((label) => label === "Replace 12 bp with 12 bp at 0"),
    ).toHaveLength(1);

    await page.keyboard.press("Control+z");
    await expect
      .poll(async () => info(page, "info-document-revision"), { message: "undo revision" })
      .toBe(String(revisionBefore + 2));
    await expect
      .poll(async () => info(page, "info-document-history"), { message: "undo history" })
      .toBe(String(historyBefore + (historyBefore === 0 ? 3 : 2)));
    await openView(page, "Sequence");
    await expect
      .poll(async () => firstRowText(page), { message: "undone sequence" })
      .toBe(SITE_PROBE);
    expect(await firstRowText(page)).toContain("GGATCC");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("renders the operation's named refusal for a region with no synonymous codon", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.locked);
    await expect(page.getByTestId("info-document-length")).toHaveText("12 bp");
    const revisionBefore = await info(page, "info-document-revision");

    await chooseToolsCommand(page, "Silent Site Editing…");
    const dialog = page.getByTestId("silent-site-dialog");
    await expect(dialog).toBeVisible();

    // Every codon is ATG or TGG, so no silent substitution exists.
    await expect(dialog.getByTestId("silent-site-error")).toBeVisible();
    await expect(dialog.getByTestId("silent-site-error-code")).toHaveText(
      "science.silent-site.no-editable-codon",
    );
    await expect(dialog.getByTestId("silent-site-error")).toContainText("synonymous alternative");
    await expect(dialog.getByTestId("silent-site-candidate-table")).toHaveCount(0);
    await expect(dialog.getByTestId("silent-site-invariant")).toHaveCount(0);
    await expect(dialog.getByTestId("silent-site-apply")).toBeDisabled();

    // The refusal changed nothing and Escape returns to the document.
    expect(await info(page, "info-document-revision")).toBe(revisionBefore);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("info-document-length")).toHaveText("12 bp");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
