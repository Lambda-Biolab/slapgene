import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
 * R6f reference-guided contig view E2E.
 *
 * The whole flow runs against the real Electron renderer, the real preload
 * bridge, the real `@slapgene/science` trace reader and the real
 * `pairwise-alignment` operation. The reference is the committed pUC19 GenBank
 * fixture opened as a document; the reads are copies of the hash-pinned ABIF
 * fixture whose stored confidence bytes are rewritten (the committed file
 * stores only 0/1, which the 20-byte cutoff would trim to nothing). The first
 * copy carries a confident interior and ends, so nothing is trimmed; the second
 * zeroes 100 bases at each end, so the trimming rule produces a different row
 * without changing any base call.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r6f-contig-e2e";
const TRACE_DIR = path.resolve(__dirname, "../../../../tests/science/fixtures/traces");
const AB1_FIXTURE = path.join(TRACE_DIR, "synthetic-ab1.ab1");
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

/** Match the shared fixture's documented window sizes for this spec too. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

/** Leading and trailing bases whose stored quality the second copy zeroes. */
const LOW_QUALITY_END = 100;

/** Confidence byte the rewritten copies store where they are not zeroed. */
const CONFIDENT_QUALITY = 40;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly referenceTarget: string;
  readonly ab1Target: string;
  readonly lowQualityTarget: string;
}

/**
 * Copy an ABIF and rewrite its stored `PCON2` confidence bytes.
 *
 * The ABIF directory entry is 28 bytes: tag name (4), tag number (4), element
 * type (2), element size (2), element count (4), data size (4), data offset (4)
 * and data handle (4); a payload of 4 bytes or fewer is stored inline at the
 * offset field. Every confidence byte becomes `CONFIDENT_QUALITY` and the first
 * and last `lowQualityEnd` bytes are zeroed. Only the quality payload is
 * touched, so the base calls, peaks and channels stay byte-identical.
 */
function writeQualityCopy(source: string, target: string, lowQualityEnd: number): void {
  const bytes = Buffer.from(readFileSync(source));
  const count = bytes.readUInt32BE(18);
  const directoryOffset = bytes.readUInt32BE(26);
  const stride = bytes.readUInt16BE(16);
  let patched = false;
  for (let index = 0; index < count; index += 1) {
    const entry = directoryOffset + index * stride;
    const name = bytes.toString("latin1", entry, entry + 4).replace(/\0+$/u, "");
    const number = bytes.readUInt32BE(entry + 4);
    if (name !== "PCON" || number !== 2) continue;
    const size = bytes.readUInt32BE(entry + 16);
    const start = size <= 4 ? entry + 20 : bytes.readUInt32BE(entry + 20);
    for (let offset = 0; offset < size; offset += 1) bytes[start + offset] = CONFIDENT_QUALITY;
    for (let offset = 0; offset < lowQualityEnd; offset += 1) {
      bytes[start + offset] = 0;
      bytes[start + size - 1 - offset] = 0;
    }
    patched = true;
  }
  if (!patched) throw new Error("the ABIF fixture has no PCON2 quality tag");
  writeFileSync(target, bytes);
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r6f-"));
  const referenceTarget = path.join(root, "pUC19.gb");
  const ab1Target = path.join(root, "synthetic-ab1.ab1");
  const lowQualityTarget = path.join(root, "synthetic-ab1-low.ab1");
  copyFileSync(PUC19_FIXTURE, referenceTarget);
  writeQualityCopy(AB1_FIXTURE, ab1Target, 0);
  writeQualityCopy(AB1_FIXTURE, lowQualityTarget, LOW_QUALITY_END);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    referenceTarget,
    ab1Target,
    lowQualityTarget,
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

async function launchContigApp(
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

interface DocumentFacts {
  readonly tabs: number;
  readonly name: string;
  readonly revision: string;
  readonly dirty: string;
  readonly history: string;
}

/** Facts the contig view must leave untouched; reads are not documents. */
async function documentFacts(page: Page): Promise<DocumentFacts> {
  return {
    tabs: await page.getByTestId("document-tab").count(),
    name: (await page.getByTestId("info-document-name").textContent())?.trim() ?? "",
    revision: (await page.getByTestId("info-document-revision").textContent())?.trim() ?? "",
    dirty: (await page.getByTestId("info-document-dirty").textContent())?.trim() ?? "",
    history: (await page.getByTestId("info-document-history").textContent())?.trim() ?? "",
  };
}

test("compares two Sanger reads against a reference without changing the document", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchContigApp(workspace);
  try {
    await openFile(page, app, workspace.referenceTarget);
    const documentBefore = await documentFacts(page);
    expect(documentBefore.tabs).toBe(1);
    expect(documentBefore.revision).toBe("0");
    expect(documentBefore.dirty).toBe("saved");

    // The command is enabled only because a DNA document is open.
    await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
    const contigItem = page
      .getByRole("menu", { name: "Tools menu" })
      .getByRole("menuitem", { name: "Contig View…" });
    await expect(contigItem).toHaveAttribute("data-availability", "available");
    await contigItem.click();

    const dialog = page.getByTestId("contig-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Contig View" })).toBeVisible();
    await expect(dialog.getByTestId("contig-reference")).toContainText("SYNPUC19CV");
    await expect(dialog.getByTestId("contig-reference")).toContainText("2,686 bp");
    await expect(dialog.getByTestId("contig-reference")).toContainText("circular");
    await expect(dialog.getByTestId("contig-empty-state")).toContainText(
      /reference-guided alignment only/i,
    );

    // Honesty: the surface states what it does and what it does not do.
    const honesty = dialog.getByTestId("contig-unavailable");
    await expect(honesty).toContainText("alignment only");
    await expect(honesty).toContainText("not assembled de novo");
    await expect(honesty).toContainText("never written");
    await expect(honesty).toContainText("reverse complement");
    await expect(honesty).toContainText("tied base");
    await expect(honesty).toContainText("quality-weighted consensus");
    await expect(honesty).toContainText("contig document kind");
    await expect(dialog.getByTestId("contig-origin-warning")).toContainText("spans the origin");

    // Import the committed ABIF through the documented dialog seam.
    await setNextOpenPath(app, workspace.ab1Target);
    await dialog.getByTestId("contig-import").click();
    await expect(dialog.getByTestId("contig-read")).toHaveCount(1);
    const firstRead = dialog.getByTestId("contig-read").first();
    await expect(firstRead.getByTestId("contig-read-name")).toHaveText("synthetic-ab1.ab1");
    await expect(firstRead.getByTestId("contig-read-bases")).toHaveText("1,345");
    await expect(firstRead.getByTestId("contig-read-trimmed")).toHaveText("1,345");
    await expect(firstRead.getByTestId("contig-read-identity")).toHaveText("99.3%");
    await expect(firstRead.getByTestId("contig-read-span")).toHaveText("201–1,545");
    await expect(firstRead.getByTestId("contig-read-orientation")).toHaveText("forward");
    expect(await documentFacts(page)).toEqual(documentBefore);

    // The second read is a temporary copy with different stored quality: its
    // low-confidence ends are trimmed before alignment.
    await setNextOpenPath(app, workspace.lowQualityTarget);
    await dialog.getByTestId("contig-import").click();
    await expect(dialog.getByTestId("contig-read")).toHaveCount(2);
    const secondRead = dialog.getByTestId("contig-read").nth(1);
    await expect(secondRead.getByTestId("contig-read-name")).toHaveText("synthetic-ab1-low.ab1");
    await expect(secondRead.getByTestId("contig-read-bases")).toHaveText("1,345");
    await expect(secondRead.getByTestId("contig-read-trimmed")).toHaveText("1,145");
    await expect(secondRead.getByTestId("contig-read-identity")).toHaveText("100.0%");
    await expect(secondRead.getByTestId("contig-read-span")).toHaveText("301–1,445");
    await expect(secondRead.getByTestId("contig-read-orientation")).toHaveText("forward");
    // Swapping the reference would re-run the same one aligner; alignment is read-only.
    expect(await documentFacts(page)).toEqual(documentBefore);

    // Coverage over the reference positions, with the covered fraction stated.
    await expect(dialog.getByTestId("contig-covered")).toContainText(
      "Covered 1,345 of 2,686 reference positions (50.1%)",
    );
    await expect(dialog.getByTestId("contig-max-coverage")).toHaveText("2");
    const coverage = dialog.getByTestId("contig-coverage-track");
    await expect(coverage).toBeVisible();
    const coveragePoints = (await coverage.getAttribute("points")) ?? "";
    expect(coveragePoints.split(" ")).toHaveLength(900);
    await expect(dialog.getByTestId("contig-consensus-bucket")).toHaveCount(900);

    // The consensus flags disagreements against the reference per column.
    await expect(dialog.getByTestId("contig-flagged-count")).toHaveText("9");
    const disagreements = dialog.getByTestId("contig-disagreement");
    await expect(disagreements).toHaveCount(9);
    const firstDisagreement = disagreements.first();
    const flaggedPosition = await firstDisagreement.getAttribute("data-position");
    expect(flaggedPosition).not.toBeNull();
    expect(await firstDisagreement.getAttribute("data-reference")).not.toBe(
      await firstDisagreement.getAttribute("data-consensus"),
    );
    expect(await documentFacts(page)).toEqual(documentBefore);

    // Navigation: clicking a flagged column moves the readout to that column.
    await firstDisagreement.getByTestId("contig-disagreement-jump").click();
    const readout = dialog.getByTestId("contig-readout");
    await expect(readout).toHaveAttribute("data-position", flaggedPosition ?? "");
    await expect(readout).toContainText("disagrees with the reference");
    await expect(readout).toContainText("consensus");

    // Keyboard equivalents on the focused track.
    const track = dialog.getByTestId("contig-track");
    await track.focus();
    const beforeKey = Number(await track.getAttribute("data-position"));
    await page.keyboard.press("ArrowRight");
    await expect(track).toHaveAttribute("data-position", String(beforeKey + 1));
    await page.keyboard.press("Shift+ArrowRight");
    await expect(track).toHaveAttribute("data-position", String(beforeKey + 11));
    await page.keyboard.press("End");
    await expect(track).toHaveAttribute("data-position", "2685");
    await expect(readout).toContainText("Position 2,686 of 2,686");
    await page.keyboard.press("Home");
    await expect(track).toHaveAttribute("data-position", "0");

    // Clicking a read row jumps to the start of its aligned block.
    await secondRead.getByTestId("contig-read-name").click();
    await expect(readout).toHaveAttribute("data-position", "300");
    expect(await documentFacts(page)).toEqual(documentBefore);

    // A pointer move over the track moves the same cursor.
    const box = await track.boundingBox();
    if (box === null) throw new Error("the contig track has no layout box");
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await expect
      .poll(async () => Number(await track.getAttribute("data-position")))
      .toBeGreaterThan(1300);
    await expect
      .poll(async () => Number(await track.getAttribute("data-position")))
      .toBeLessThan(1390);

    // Removing a read updates only this surface.
    await secondRead.getByTestId("contig-read-remove").click();
    await expect(dialog.getByTestId("contig-read")).toHaveCount(1);
    await expect(dialog.getByTestId("contig-read-name")).toHaveText("synthetic-ab1.ab1");
    await expect(dialog.getByTestId("contig-placed")).toHaveText("1");
    expect(await documentFacts(page)).toEqual(documentBefore);

    // Escape closes the surface and the document is still untouched.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await documentFacts(page)).toEqual(documentBefore);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
