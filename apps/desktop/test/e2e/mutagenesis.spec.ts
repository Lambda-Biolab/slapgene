import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
 * Mutagenesis dialog E2E.
 *
 * The flow runs against the real Electron renderer, the real core authority and
 * the real in-process `@slapgene/science` `mutagenesis-primer-design` and
 * `mutagenesis-apply` operations. The only seam is the documented main-process
 * open-dialog path provider. The committed pUC19 reference is copied into a
 * temporary workspace, so no shipped fixture is modified.
 *
 * The expected product is the operation's own answer for replacing pUC19 bases
 * 61-63 with GCT; the dialog performs no splice of its own, so the literal is
 * built here from the reference itself.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "mutagenesis-dialog-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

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
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-mutagenesis-"));
  const puc19 = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  return { root, userDataDir: path.join(root, "user-data"), puc19 };
}

/** The committed reference's residues, read only to build expectations. */
function puc19Residues(): string {
  const file = readFileSync(PUC19_FIXTURE, "utf8");
  const origin = file.slice(file.indexOf("ORIGIN"));
  const residues: string[] = [];
  for (const line of origin.split("\n").slice(1)) {
    if (line.startsWith("//")) break;
    residues.push(line.replace(/[^A-Za-z]/gu, ""));
  }
  return residues.join("").toUpperCase();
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

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function openMutagenesis(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: "Mutagenesis…", exact: true });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("mutagenesis-dialog")).toBeVisible();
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

/**
 * The first visible sequence row's text. Unlike the row view's mount-time fiber
 * props, the DOM row is repainted on every commit, so this is the reliable read
 * after an edit or undo.
 */
async function firstRowText(page: Page): Promise<string> {
  const text = await page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first()
    .textContent();
  return (text ?? "").replace(/\s+/gu, "");
}

async function openSequenceView(page: Page): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "Sequence", exact: true })
    .click();
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
}

async function clickResidue(page: Page, offset = 40): Promise<void> {
  const line = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(offset, box.width - 4), box.y + box.height / 2);
}

test("mutagenizes pUC19 through Ctrl+J, creates the product document and leaves the source untouched", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);
    const before = await facts(page);
    expect(before.length).toBe("2686 bp");
    expect(before.topology).toBe("circular");
    expect(before.revision).toBe("0");
    expect(before.history).toBe("");

    // Ctrl+J is the shortcut the Actions menu advertises for mutagenesis.
    await page.keyboard.press("Control+j");
    const dialog = page.getByTestId("mutagenesis-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("mutagenesis-template")).toContainText("SYNPUC19CV");
    await expect(dialog.getByTestId("mutagenesis-template")).toContainText("2,686 bp");
    await expect(dialog.getByTestId("mutagenesis-template")).toContainText("circular");

    // The legacy dialog's opening row: position 10 and the degenerate NNK codon.
    await expect(dialog.getByTestId("mutagenesis-row-0-position")).toHaveValue("10");
    await expect(dialog.getByTestId("mutagenesis-row-0-bases")).toHaveValue("NNK");
    await expect(dialog.getByTestId("mutagenesis-validation")).toHaveAttribute("data-total", "1");

    const residues = puc19Residues();
    await dialog.getByTestId("mutagenesis-row-0-position").fill("60");
    await dialog.getByTestId("mutagenesis-row-0-bases").fill("GCT");
    await expect(dialog.getByTestId("mutagenesis-row-0-current")).toHaveText(
      residues.slice(60, 63),
    );
    await expect(dialog.getByTestId("mutagenesis-validation")).toHaveAttribute("data-valid", "1");
    await expect(dialog.getByTestId("mutagenesis-validation")).toContainText(
      "1 of 1 row(s) valid (site-directed)",
    );
    // The pUC19 answer for replacing bases 61-63 with GCT (35 bp, offset 16).
    await expect(dialog.getByTestId("mutagenesis-preview-forward-0")).toHaveText(
      "CTCCCGGAGACGGTCAGCTCTTGTCTGTAAGCGGA",
    );
    await expect(dialog.getByTestId("mutagenesis-preview-reverse-0")).toHaveText(
      "TCCGCTTACAGACAAGAGCTGACCGTCTCCGGGAG",
    );
    await expect(dialog.getByTestId("mutagenesis-preview-row-0")).toContainText("35 bp");

    // The product block reports the operation's answer and the source topology.
    await expect(dialog.getByTestId("mutagenesis-product-length")).toHaveText("2,686 bp");
    await expect(dialog.getByTestId("mutagenesis-product-summary")).toContainText(
      "3 inserted / 3 deleted",
    );
    await expect(dialog.getByTestId("mutagenesis-product-summary")).toContainText(
      "topology circular, copied from the source",
    );
    await expect(dialog.getByTestId("mutagenesis-product-name")).toHaveValue(
      "SYNPUC19CV mutagenesis 1 mut 2686 bp (site-directed)",
    );
    await dialog.getByTestId("mutagenesis-product-create").click();
    await expect(dialog.getByTestId("mutagenesis-created")).toContainText(
      "History records one site-directed mutagenesis event",
    );
    await expect(dialog.getByTestId("mutagenesis-created")).toContainText(
      "The source document is unchanged",
    );

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("document-tab").nth(1)).toHaveAttribute("aria-selected", "true");
    const created = await facts(page);
    expect(created.length).toBe("2686 bp");
    expect(created.topology).toBe("circular");
    expect(created.revision).toBe("0");
    expect(created.history).toBe("2");
    expect(created.dirty).toBe("unsaved changes");
    await openSequenceView(page);
    const expected = `${residues.slice(0, 60)}GCT${residues.slice(63)}`;
    expect(await renderedSequence(page)).toBe(expected);

    // The product records the mutagenesis event under the lazy v2 root.
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    const labels = (await page.getByTestId("history-label").allTextContents()).map((label) =>
      label.trim(),
    );
    expect(labels).toEqual([
      "Initial",
      "Site-directed mutagenesis: SYNPUC19CV · 60:GCT · site-directed · 2686 bp",
    ]);

    // Editing and undoing the product operates on the created History graph.
    await openSequenceView(page);
    const rowBeforeEdit = await firstRowText(page);
    expect(rowBeforeEdit.length).toBeGreaterThan(0);
    expect(expected.startsWith(rowBeforeEdit)).toBe(true);
    await clickResidue(page);
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await facts(page)).length).toBe("2685 bp");
    const edited = await facts(page);
    expect(edited.revision).toBe("1");
    expect(edited.history).toBe("3");
    // Confirm the repainted row shows the deletion before undoing it, so the
    // restored row below cannot pass on the stale mount-time fiber props.
    await expect.poll(async () => await firstRowText(page)).not.toBe(rowBeforeEdit);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).length).toBe("2686 bp");
    const undone = await facts(page);
    expect(undone.revision).toBe("2");
    expect(undone.history).toBe("4");
    await expect.poll(async () => await firstRowText(page)).toBe(rowBeforeEdit);

    // The source tab still holds the reference it had before the run.
    await page.getByTestId("document-tab").nth(0).click();
    expect(await facts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("names the refusals, offers the Q5 length default and warns about a degenerate codon", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);
    const sourceBefore = await facts(page);
    await openMutagenesis(page);
    const dialog = page.getByTestId("mutagenesis-dialog");

    // A four-base row is not a codon substitution: the operation refuses it.
    await dialog.getByTestId("mutagenesis-row-0-position").fill("60");
    await dialog.getByTestId("mutagenesis-row-0-bases").fill("ACGT");
    await expect(dialog.getByTestId("mutagenesis-invalid-0")).toContainText(
      "science.mutagenesis-primer-design.non-codon-row",
    );
    await expect(dialog.getByTestId("mutagenesis-validation")).toContainText("0 of 1 row(s) valid");
    await expect(dialog.getByTestId("mutagenesis-result")).toHaveCount(0);

    // A row past the template end is named; so is a row with a short flank.
    await dialog.getByTestId("mutagenesis-row-0-bases").fill("GCT");
    await dialog.getByTestId("mutagenesis-row-0-position").fill("2684");
    await expect(dialog.getByTestId("mutagenesis-invalid-0")).toContainText(
      "science.mutagenesis-primer-design.mutation-out-of-range",
    );
    await dialog.getByTestId("mutagenesis-row-0-position").fill("5");
    await expect(dialog.getByTestId("mutagenesis-invalid-0")).toContainText(
      "science.mutagenesis-primer-design.flank-too-short",
    );

    // A valid row brings the product back.
    await dialog.getByTestId("mutagenesis-row-0-position").fill("60");
    await expect(dialog.getByTestId("mutagenesis-result")).toBeVisible();

    // Q5 shortens the pair to 25 bp; site-directed keeps the 35 bp default.
    await dialog.getByTestId("mutagenesis-kit").selectOption("q5");
    await expect(dialog.getByTestId("mutagenesis-validation")).toContainText("(Q5)");
    await expect(dialog.getByTestId("mutagenesis-preview-row-0")).toContainText("25 bp");
    await dialog.getByTestId("mutagenesis-kit").selectOption("site_directed");
    await expect(dialog.getByTestId("mutagenesis-preview-row-0")).toContainText("35 bp");

    // A degenerate codon warns, and the quick insert writes the preferred codon.
    await dialog.getByTestId("mutagenesis-row-0-bases").fill("NNK");
    await expect(dialog.getByTestId("mutagenesis-degenerate-0")).toContainText("Degenerate codon");
    await dialog.getByTestId("mutagenesis-amino-acid").selectOption("A");
    await dialog.getByTestId("mutagenesis-insert-codon").click();
    await expect(dialog.getByTestId("mutagenesis-row-0-bases")).toHaveValue("GCT");
    await expect(dialog.getByTestId("mutagenesis-degenerate-0")).toHaveCount(0);

    // The inert legacy fields are stated rather than given a fake effect.
    const limits = dialog.getByTestId("mutagenesis-limits");
    await expect(limits).toContainText("performs no splice, no Tm and no GC arithmetic");
    await expect(limits).toContainText("order-dependent");
    await expect(limits).toContainText("are inert in the legacy dialog");
    await expect(dialog.getByTestId("mutagenesis-polymerase")).toHaveCount(0);
    await expect(dialog.getByRole("group", { name: "Advanced (Q5 Settings)" })).toHaveCount(0);
    await expect(dialog.getByLabel("Polymerase")).toHaveCount(0);
    await expect(dialog.getByLabel("Extension Tm")).toHaveCount(0);

    // A refused create leaves no document, History event or source change.
    await dialog.getByTestId("mutagenesis-product-name").fill("A".repeat(1025));
    await dialog.getByTestId("mutagenesis-product-create").click();
    await expect(dialog.getByTestId("mutagenesis-create-error")).toContainText("invalid-payload");
    await expect(dialog.getByTestId("mutagenesis-created")).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(await facts(page)).toEqual(sourceBefore);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses the dialog without a DNA document", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const menu = page.getByRole("menuitem", { name: "Actions", exact: true });
    await menu.click();
    // An unavailable item carries the reason and shortcut in its accessible name.
    const item = page
      .getByRole("menu", { name: "Actions menu" })
      .getByRole("menuitem", { name: /^Mutagenesis…/u });
    await expect(item).toHaveAttribute("data-availability", "unavailable");
    await expect(item).toHaveAttribute("aria-disabled", "true");
    // A disabled menu item is guarded against activation; no dialog may appear.
    await item.dispatchEvent("click");
    await expect(page.getByTestId("mutagenesis-dialog")).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
