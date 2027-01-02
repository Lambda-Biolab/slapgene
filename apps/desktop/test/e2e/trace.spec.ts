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
 * R6e Sanger chromatogram E2E.
 *
 * The whole flow runs against the real Electron renderer, the real preload
 * bridge and the real `@slapgene/science` trace reader and pairwise-alignment
 * operation. The only seam is the documented main-process dialog path provider.
 * Fixtures are the generated synthetic traces under
 * `tests/science/fixtures/traces/` and the committed pUC19 GenBank fixture,
 * copied into a temporary workspace so no shipped file is modified.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r6e-trace-e2e";
const TRACE_DIR = path.resolve(__dirname, "../../../../tests/science/fixtures/traces");
const AB1_FIXTURE = path.join(TRACE_DIR, "synthetic-ab1.ab1");
const SCF_FIXTURE = path.join(TRACE_DIR, "synthetic-scf.scf");
const EXPECTATIONS_FIXTURE = path.join(TRACE_DIR, "expectations.json");
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

/** The committed ABIF/SCF fixtures store only 0/1 quality bytes. */
const PATCHED_LEADING = 3;
const PATCHED_TRAILING = 4;
const PATCHED_INTERIOR_QUALITY = 40;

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
  readonly referenceTarget: string;
  readonly ab1Target: string;
  readonly scfTarget: string;
  readonly circularTarget: string;
  readonly brokenTarget: string;
  readonly truncatedTarget: string;
}

/**
 * Copy an ABIF file and replace PCON2 bytes so end trimming has something real
 * to trim. The shipped fixture carries only 0/1 confidence bytes, which the
 * 20-byte threshold would trim to nothing; the middle is raised to a clearly
 * confident byte and only the designed ends are left low.
 */
function patchAbifQuality(source: Buffer): Buffer {
  const bytes = Buffer.from(source);
  if (bytes.toString("latin1", 0, 4) !== "ABIF") throw new Error("not an ABIF file");
  const directoryElementSize = bytes.readUInt16BE(16);
  const directoryCount = bytes.readUInt32BE(18);
  const directoryOffset = bytes.readUInt32BE(26);
  for (let index = 0; index < directoryCount; index += 1) {
    const entry = directoryOffset + index * directoryElementSize;
    const tagName = bytes.toString("latin1", entry, entry + 4).replace(/\0+$/u, "");
    const tagNumber = bytes.readUInt32BE(entry + 4);
    if (tagName !== "PCON" || tagNumber !== 2) continue;
    const dataSize = bytes.readUInt32BE(entry + 16);
    const dataOffset = dataSize <= 4 ? entry + 20 : bytes.readUInt32BE(entry + 20);
    if (dataSize <= PATCHED_LEADING + PATCHED_TRAILING) {
      throw new Error("PCON2 is too short to patch");
    }
    for (let qualityIndex = 0; qualityIndex < dataSize; qualityIndex += 1) {
      bytes[dataOffset + qualityIndex] =
        qualityIndex < PATCHED_LEADING || qualityIndex >= dataSize - PATCHED_TRAILING
          ? 0
          : PATCHED_INTERIOR_QUALITY;
    }
    return bytes;
  }
  throw new Error("PCON2 tag is absent");
}

function fixtureBaseCalls(): string {
  const parsed = JSON.parse(readFileSync(EXPECTATIONS_FIXTURE, "utf8")) as {
    readonly fixtures: ReadonlyArray<{ readonly baseCalls: string }>;
  };
  const first = parsed.fixtures[0];
  if (first === undefined) throw new Error("trace expectations are empty");
  return first.baseCalls;
}

function genbank(name: string, topology: "linear" | "circular", residues: string): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 12-NOV-2026`,
    `DEFINITION  R6g circular-origin heuristic probe.`,
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    R6g.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "COMMENT     Read segment used to exercise the trace circular-origin warning.",
    "FEATURES             Location/Qualifiers",
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r6e-"));
  const referenceTarget = path.join(root, "pUC19.gb");
  const ab1Target = path.join(root, "synthetic-ab1.ab1");
  const scfTarget = path.join(root, "synthetic-scf.scf");
  const circularTarget = path.join(root, "circular-origin.gb");
  const brokenTarget = path.join(root, "broken.ab1");
  const truncatedTarget = path.join(root, "truncated.ab1");
  copyFileSync(PUC19_FIXTURE, referenceTarget);
  writeFileSync(ab1Target, patchAbifQuality(readFileSync(AB1_FIXTURE)));
  copyFileSync(SCF_FIXTURE, scfTarget);
  writeFileSync(
    circularTarget,
    genbank("CIRCORIGIN", "circular", fixtureBaseCalls().slice(3, 103)),
  );
  writeFileSync(brokenTarget, "not a Sanger trace");
  // A real ABIF whose declared tag regions run past the end of the file; the
  // name still looks valid, so the science reader must be the one to refuse it.
  writeFileSync(truncatedTarget, readFileSync(AB1_FIXTURE).subarray(0, 1000));
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    referenceTarget,
    ab1Target,
    scfTarget,
    circularTarget,
    brokenTarget,
    truncatedTarget,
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

async function launchTraceApp(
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

/** Facts the trace tool must leave untouched; a trace is not a document. */
async function documentFacts(page: Page): Promise<DocumentFacts> {
  return {
    tabs: await page.getByTestId("document-tab").count(),
    name: await infoText(page, "info-document-name"),
    revision: await infoText(page, "info-document-revision"),
    dirty: await infoText(page, "info-document-dirty"),
    history: await infoText(page, "info-document-history"),
  };
}

test("imports ABI and SCF traces, renders peaks and bases, moves the window and aligns to a reference", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchTraceApp(workspace);
  try {
    // The reference is a real open document; the trace is not. A second,
    // circular 100 bp document is opened here because the trace dialog is modal.
    await openFile(page, app, workspace.referenceTarget);
    await setNextOpenPath(app, workspace.circularTarget);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    const documentBefore = await documentFacts(page);
    expect(documentBefore.tabs).toBe(2);
    expect(documentBefore.revision).toBe("0");
    expect(documentBefore.dirty).toBe("saved");

    await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
    const traceItem = page
      .getByRole("menu", { name: "Tools menu" })
      .getByRole("menuitem", { name: "Open Sanger Trace…" });
    await expect(traceItem).toHaveAttribute("data-availability", "available");
    await traceItem.click();

    const dialog = page.getByTestId("trace-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Sanger Trace" })).toBeVisible();
    await expect(dialog.getByTestId("trace-empty-state")).toBeVisible();
    await expect(dialog.getByTestId("trace-unavailable")).toContainText("read-only");
    await expect(dialog.getByTestId("trace-unavailable")).toContainText("SCF version 2");
    await expect(dialog.getByTestId("trace-unavailable")).toContainText("unverified");
    await expect(dialog.getByTestId("trace-unavailable")).toContainText("separate decision");

    // Escape closes it. Ctrl+Shift+T belongs to Duplicate Feature now, so the
    // Tools menu command is the path that reopens the trace dialog.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("Control+Shift+T");
    await expect(dialog).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
    await traceItem.click();
    await expect(dialog).toBeVisible();

    // Import the pinned ABI fixture through the documented dialog seam.
    await setNextOpenPath(app, workspace.ab1Target);
    await dialog.getByTestId("trace-import").click();
    await expect(dialog.getByTestId("trace-summary")).toContainText("synthetic-ab1.ab1");
    await expect(dialog.getByTestId("trace-summary")).toContainText("ABI/ABIF");
    await expect(dialog.getByTestId("trace-summary")).toContainText("1,345 base calls");
    await expect(dialog.getByTestId("trace-summary")).toContainText("15,920 samples");
    // Import is read-only: the open document is not replaced, edited or versioned.
    expect(await documentFacts(page)).toEqual(documentBefore);

    // Four channel traces with real sample geometry.
    const channels = dialog.getByTestId("chromatogram-channel");
    await expect(channels).toHaveCount(4);
    const points = await channels.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("points") ?? ""),
    );
    expect(points).toHaveLength(4);
    for (const value of points) expect(value.split(" ").length).toBeGreaterThan(100);

    // Base letters and the quality strip cover exactly the first window.
    await expect(dialog.getByTestId("chromatogram-base")).toHaveCount(81);
    await expect(dialog.getByTestId("chromatogram-quality")).toHaveCount(81);
    const firstBase = dialog.getByTestId("chromatogram-base").first();
    const lastBase = dialog.getByTestId("chromatogram-base").last();
    expect(Number(await firstBase.getAttribute("data-sample"))).toBeLessThan(
      Number(await lastBase.getAttribute("data-sample")),
    );
    await expect(firstBase).toHaveText("C");

    // The base readout follows the pointer.
    const plot = dialog.getByTestId("chromatogram-plot");
    const readout = dialog.getByTestId("chromatogram-readout");
    await expect(readout).toContainText("Base 1 · C · sample 46");
    await plot.scrollIntoViewIfNeeded();
    const box = await plot.boundingBox();
    if (box === null) throw new Error("the chromatogram has no layout box");
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await expect.poll(async () => readout.textContent()).toContain("Base ");
    await expect.poll(async () => readout.textContent()).not.toContain("Base 1 · C");

    // ... and the keyboard: focus the plot and step one base right.
    await plot.focus();
    const beforeKey = await readout.textContent();
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => readout.textContent()).not.toBe(beforeKey);
    await expect(dialog.getByTestId("chromatogram-cursor")).toHaveCount(1);

    // Windowing: Next moves the sample window and the base range with it.
    await expect(plot).toHaveAttribute("data-window-start", "0");
    await expect(dialog.getByTestId("chromatogram-window-readout")).toContainText(
      "Samples 1–1,000 of 15,920",
    );
    const firstIndexBefore = Number(
      await dialog.getByTestId("chromatogram-base").first().getAttribute("data-index"),
    );
    await dialog.getByTestId("chromatogram-next").click();
    await expect(plot).toHaveAttribute("data-window-start", "1000");
    await expect(dialog.getByTestId("chromatogram-window-readout")).toContainText(
      "Samples 1,001–2,000 of 15,920",
    );
    await expect(dialog.getByTestId("chromatogram-base")).toHaveCount(85);
    expect(
      Number(await dialog.getByTestId("chromatogram-base").first().getAttribute("data-index")),
    ).toBeGreaterThan(firstIndexBefore);
    // Windowing is a view change only; the document keeps its revision/History.
    expect(await documentFacts(page)).toEqual(documentBefore);

    // Reference alignment runs the real pairwise-alignment operation. Trimming
    // is on by default, so the three leading and four trailing synthetic
    // low-confidence bytes are removed before both orientations are aligned.
    await dialog.getByTestId("chromatogram-reference").selectOption({ label: "SYNPUC19CV" });
    const alignment = dialog.getByTestId("chromatogram-alignment");
    await expect(alignment).toBeVisible();
    await expect(dialog.getByTestId("chromatogram-identity")).toHaveText("99.4%");
    await expect(dialog.getByTestId("chromatogram-span")).toHaveText(
      "reference 1,338 bp · read 1,338 bp",
    );
    await expect(dialog.getByTestId("chromatogram-orientation")).toHaveText("forward");
    await expect(dialog.getByTestId("chromatogram-trim-counts")).toHaveText(
      "3 leading · 4 trailing · 1,338 bases aligned",
    );
    await expect(dialog.getByTestId("chromatogram-mismatch-count")).toHaveText("8");
    await expect(dialog.getByTestId("chromatogram-mismatch")).toHaveCount(8);
    // pUC19 is circular, but this read aligns internally: no origin warning.
    await expect(dialog.getByTestId("chromatogram-circular-warning")).toHaveCount(0);
    const trimToggle = dialog.getByTestId("chromatogram-trim");
    await expect(trimToggle).toBeChecked();

    // Turning trimming off aligns the untrimmed read and changes every count.
    await trimToggle.uncheck();
    await expect(dialog.getByTestId("chromatogram-identity")).toHaveText("99.3%");
    await expect(dialog.getByTestId("chromatogram-span")).toHaveText(
      "reference 1,345 bp · read 1,345 bp",
    );
    await expect(dialog.getByTestId("chromatogram-trim-counts")).toHaveText(
      "not trimmed · 1,345 bases aligned",
    );
    await expect(dialog.getByTestId("chromatogram-mismatch-count")).toHaveText("9");
    await expect(dialog.getByTestId("chromatogram-mismatch")).toHaveCount(9);
    const firstMismatch = dialog.getByTestId("chromatogram-mismatch").first();
    await expect(firstMismatch).toBeVisible();
    expect(await firstMismatch.getAttribute("data-reference")).toBeTruthy();
    expect(await firstMismatch.getAttribute("data-read")).toBeTruthy();
    expect(await firstMismatch.getAttribute("data-reference")).not.toBe(
      await firstMismatch.getAttribute("data-read"),
    );

    // Back on, the trimmed counts and alignment return.
    await trimToggle.check();
    await expect(dialog.getByTestId("chromatogram-identity")).toHaveText("99.4%");
    await expect(dialog.getByTestId("chromatogram-trim-counts")).toHaveText(
      "3 leading · 4 trailing · 1,338 bases aligned",
    );
    // Aligning reads the open documents; it never edits, revises or versions them.
    expect(await documentFacts(page)).toEqual(documentBefore);

    // The v3 SCF fixture decodes through the same reader and view.
    await setNextOpenPath(app, workspace.scfTarget);
    await dialog.getByTestId("trace-import").click();
    await expect(dialog.getByTestId("trace-summary")).toContainText("synthetic-scf.scf");
    await expect(dialog.getByTestId("trace-summary")).toContainText("SCF 3.00");
    await expect(dialog.getByTestId("trace-summary")).toContainText("1,309 base calls");
    expect(await documentFacts(page)).toEqual(documentBefore);

    // A malformed trace is refused by the reader's named diagnostic.
    await setNextOpenPath(app, workspace.brokenTarget);
    await dialog.getByTestId("trace-import").click();
    await expect(dialog.getByTestId("trace-error")).toBeVisible();
    await expect(dialog.getByTestId("trace-error-code")).toHaveText("science.trace.unknown-format");
    await expect(dialog.getByTestId("trace-error")).toContainText("ABIF");

    // A truncated ABIF with a valid-looking name is refused by the same reader,
    // not by an extension guess, and still leaves the document untouched.
    await setNextOpenPath(app, workspace.truncatedTarget);
    await dialog.getByTestId("trace-import").click();
    await expect(dialog.getByTestId("trace-error-code")).toHaveText("science.trace.truncated-body");
    await expect(dialog.getByTestId("trace-error")).toContainText("1000-byte input");
    expect(await documentFacts(page)).toEqual(documentBefore);

    // A circular 100 bp reference made from the trimmed read start makes the
    // read touch an end with a large clipped flank. The warning is a
    // non-blocking status; the alignment and the open document stay intact.
    await setNextOpenPath(app, workspace.ab1Target);
    await dialog.getByTestId("trace-import").click();
    await expect(dialog.getByTestId("trace-summary")).toContainText("synthetic-ab1.ab1");
    await dialog.getByTestId("chromatogram-reference").selectOption({ label: "CIRCORIGIN" });
    await expect(dialog.getByTestId("chromatogram-alignment")).toBeVisible();
    await expect(dialog.getByTestId("chromatogram-trim-counts")).toHaveText(
      "3 leading · 4 trailing · 1,338 bases aligned",
    );
    const warning = dialog.getByTestId("chromatogram-circular-warning");
    await expect(warning).toBeVisible();
    await expect(warning).toHaveAttribute("role", "status");
    await expect(warning).toContainText("rotate the reference");
    await expect(warning).toContainText("heuristic");
    // Selecting a circular reference rotates nothing and edits no document.
    expect(await documentFacts(page)).toEqual(documentBefore);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
