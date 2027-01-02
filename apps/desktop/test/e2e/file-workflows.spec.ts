import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r6b-file-workflows-e2e";
const FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const NO_HISTORY_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_circular.dna",
);

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly source: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r6b-"));
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    source: path.join(root, "plasmid.dna"),
  };
}

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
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
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function chooseMenuItem(
  page: Page,
  menuName: string,
  itemName: string | RegExp,
): Promise<void> {
  await page.getByRole("menuitem", { name: menuName, exact: true }).click();
  await page
    .getByRole("menu", { name: `${menuName} menu` })
    .getByRole("menuitem", { name: itemName, exact: true })
    .click();
}

async function clickSequenceResidue(page: Page): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "Sequence" })
    .click();
  const line = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(40, box.width - 4), box.y + box.height / 2);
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

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

/**
 * Drag half of the circular map. The map turns a pointer angle into a residue
 * position, so this is the same gesture a user makes; the helper deliberately
 * stays inside the ring because the zoom slider overlaps the outer edge at the
 * minimum window size.
 */
async function dragHalfMap(page: Page): Promise<void> {
  const map = page.locator('.ove-surface--active[data-panel="map"]');
  const circle = map.locator(".circularViewSvg .veHiddenAxis").first();
  const box = await circle.boundingBox();
  if (box === null) throw new Error("map ring has no box");
  const centreX = box.x + box.width / 2;
  const centreY = box.y + box.height / 2;
  const radius = (Math.min(box.width, box.height) / 2) * 0.4;
  await page.mouse.move(centreX, centreY - radius);
  await page.mouse.down();
  // OVE treats a drag shorter than 200 ms as a click, so hold the press past
  // that threshold before finishing the arc.
  await page.mouse.move(centreX + radius, centreY, { steps: 12 });
  await page.waitForTimeout(250);
  await page.mouse.move(centreX, centreY + radius, { steps: 12 });
  await page.mouse.up();
}

async function dialogRange(
  dialog: Locator,
): Promise<{ readonly start: number; readonly end: number }> {
  const text = (await dialog.getByTestId("export-selection-summary").textContent())?.trim() ?? "";
  const match = /Bases (\d+)-(\d+) /u.exec(text);
  if (match === null) throw new Error(`the dialog has no single range: ${text}`);
  // The dialog displays 1-based inclusive offsets; core spans are 0-based.
  return { start: Number(match[1]) - 1, end: Number(match[2]) };
}

/** Wait until the dialog's range stops changing, then use that range. */
async function stableDialogRange(
  dialog: Locator,
): Promise<{ readonly start: number; readonly end: number }> {
  let last = await dialogRange(dialog);
  await expect
    .poll(
      async () => {
        const next = await dialogRange(dialog);
        const stable = next.start === last.start && next.end === last.end;
        last = next;
        return stable;
      },
      { intervals: [100, 100, 150, 250, 500] },
    )
    .toBe(true);
  return last;
}

interface SourceFeature {
  readonly name: string;
  readonly type: string;
  readonly strand: "forward" | "reverse";
  readonly location: {
    readonly kind: "single" | "joined" | "circular-wrap";
    readonly segments: readonly { readonly start: number; readonly end: number }[];
  };
}

interface ExpectedFeature {
  readonly name: string;
  readonly type: string;
  readonly strand: "forward" | "reverse";
  readonly kind: "single" | "joined";
  readonly segments: readonly { readonly start: number; readonly end: number }[];
}

/**
 * The same boundary rule the model states: a single-segment feature is clipped
 * at either edge, a multi-segment feature survives only whole, and a wrap
 * location becomes joined because the fragment is linear. This is an assertion
 * oracle for the E2E, not a second implementation in the renderer.
 */
function expectedFragmentFeatures(
  features: readonly SourceFeature[],
  start: number,
  end: number,
): readonly ExpectedFeature[] {
  const expected: ExpectedFeature[] = [];
  for (const feature of features) {
    if (feature.location.kind === "single") {
      const segment = feature.location.segments[0];
      if (segment === undefined || segment.end <= start || segment.start >= end) continue;
      const clippedStart = Math.max(segment.start, start);
      const clippedEnd = Math.min(segment.end, end);
      if (clippedEnd <= clippedStart) continue;
      expected.push({
        name: feature.name,
        type: feature.type,
        strand: feature.strand,
        kind: "single",
        segments: [{ start: clippedStart - start, end: clippedEnd - start }],
      });
      continue;
    }
    const inside = feature.location.segments.every(
      (segment) => segment.start >= start && segment.end <= end,
    );
    if (!inside) continue;
    expected.push({
      name: feature.name,
      type: feature.type,
      strand: feature.strand,
      kind: feature.location.kind === "circular-wrap" ? "joined" : feature.location.kind,
      segments: feature.location.segments.map((segment) => ({
        start: segment.start - start,
        end: segment.end - start,
      })),
    });
  }
  return expected;
}

async function setNextDirectoryPath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, directory) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextDirectoryPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextDirectoryPath(directory);
  }, next);
}

interface OpenResult {
  readonly ok: true;
  readonly documentId: string;
  readonly formatId: string;
  readonly document: {
    readonly documentId: string;
    readonly revision: number;
    readonly name: string;
    readonly topology: string;
    readonly strandedness: string;
    readonly molecule: string;
    readonly residues: string;
    readonly features: readonly { readonly name: string; readonly type: string }[];
    readonly primers: readonly { readonly name: string }[];
  };
  readonly history: { readonly events: readonly unknown[] } | null;
  readonly savedRevision: number | null;
  readonly recovered: boolean;
}

interface Refusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

async function bridgeOpen(page: Page): Promise<OpenResult | Refusal> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          slapgene: { openDocument(): Promise<OpenResult | Refusal> };
        }
      ).slapgene.openDocument() as Promise<OpenResult | Refusal>,
  );
}

async function bridgeExport(
  page: Page,
  payload: Record<string, unknown>,
): Promise<
  | {
      readonly ok: true;
      readonly formatId: string;
      readonly capabilities: {
        readonly preserves: readonly string[];
        readonly omissions: readonly { readonly feature: string }[];
      };
    }
  | Refusal
> {
  return page.evaluate(
    (request) =>
      (
        window as unknown as {
          slapgene: { exportDocument(value: unknown): Promise<unknown> };
        }
      ).slapgene.exportDocument(request),
    payload,
  ) as Promise<
    | {
        readonly ok: true;
        readonly formatId: string;
        readonly capabilities: {
          readonly preserves: readonly string[];
          readonly omissions: readonly { readonly feature: string }[];
        };
      }
    | Refusal
  >;
}

test("exports .dna and .sdna, then re-imports the saved bytes to the same canonical document", async () => {
  const workspace = createWorkspace();
  copyFileSync(NO_HISTORY_FIXTURE, workspace.source);
  const { app, page } = await launch(workspace);
  try {
    await setNextOpenPath(app, workspace.source);
    const opened = await bridgeOpen(page);
    if (!opened.ok) throw new Error(opened.message);
    expect(opened.formatId).toBe("snapgene-dna");

    for (const [formatId, extension, expectedFormat] of [
      ["snapgene-dna", ".dna", "snapgene-dna"],
      ["opengene-project", ".sdna", "opengene-project"],
    ] as const) {
      const exportedPath = path.join(workspace.root, `roundtrip${extension}`);
      await setNextSavePath(app, exportedPath);
      const exported = await bridgeExport(page, {
        documentId: opened.documentId,
        document: opened.document,
        history: opened.history,
        formatId,
      });
      expect(exported.ok).toBe(true);
      if (!exported.ok) continue;
      expect(exported.formatId).toBe(formatId);
      expect(exported.capabilities.preserves.length).toBeGreaterThan(0);
      expect(existsSync(exportedPath)).toBe(true);
      expect(statSync(exportedPath).size).toBeGreaterThan(100);

      // Re-import through the real service: the descriptor is built by parsing
      // the bytes that were just written, not by copying the in-memory document.
      await setNextOpenPath(app, exportedPath);
      const reopened = await bridgeOpen(page);
      expect(reopened.ok).toBe(true);
      if (!reopened.ok) continue;
      expect(reopened.formatId).toBe(expectedFormat);
      expect(reopened.document.residues).toBe(opened.document.residues);
      expect(reopened.document.topology).toBe(opened.document.topology);
      expect(reopened.document.strandedness).toBe(opened.document.strandedness);
      expect(reopened.document.features.map((feature) => feature.name)).toEqual(
        opened.document.features.map((feature) => feature.name),
      );
      expect(reopened.document.features.map((feature) => feature.type)).toEqual(
        opened.document.features.map((feature) => feature.type),
      );
      expect(reopened.document.primers.map((primer) => primer.name)).toEqual(
        opened.document.primers.map((primer) => primer.name),
      );
    }
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("reports per-format omissions instead of silently dropping data", async () => {
  const workspace = createWorkspace();
  copyFileSync(FIXTURE, workspace.source);
  const { app, page } = await launch(workspace);
  try {
    await setNextOpenPath(app, workspace.source);
    const opened = await bridgeOpen(page);
    if (!opened.ok) throw new Error(opened.message);

    await setNextSavePath(app, path.join(workspace.root, "omissions.gb"));
    const exported = await bridgeExport(page, {
      documentId: opened.documentId,
      document: opened.document,
      history: opened.history,
      formatId: "genbank",
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const omitted = exported.capabilities.omissions.map((entry) => entry.feature);
    expect(omitted).toEqual(expect.arrayContaining(["primer-ids", "history", "methylation"]));
    expect(exported.capabilities.preserves).toEqual(
      expect.arrayContaining(["feature-ids", "qualifiers"]),
    );
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("exports a selected sub-document through the existing document export channel", async () => {
  const workspace = createWorkspace();
  copyFileSync(FIXTURE, workspace.source);
  const { app, page } = await launch(workspace);
  try {
    await setNextOpenPath(app, workspace.source);
    const opened = await bridgeOpen(page);
    if (!opened.ok) throw new Error(opened.message);

    const start = 10;
    const end = Math.min(start + 24, opened.document.residues.length);
    expect(end).toBeGreaterThan(start);
    const fragment = opened.document.residues.slice(start, end);
    const fullDocument = opened.document as unknown as Record<string, unknown>;

    // The renderer model builds this document; the E2E asserts the existing
    // channel accepts it unchanged. The name uses the guide's one-based
    // inclusive suffix while the stored coordinates stay 0-based half-open.
    const selectedDocument: Record<string, unknown> = {
      ...fullDocument,
      revision: 0,
      name: `${opened.document.name} - ${String(start + 1)}-${String(end)}`,
      topology: "linear",
      residues: fragment,
      features: [],
      primers: [],
      translations: [],
      editMarkers: [],
      methylation: { dam: false, dcm: false, ecoki: false },
    };

    for (const [formatId, extension] of [
      ["fasta", ".fasta"],
      ["genbank", ".gb"],
      ["embl", ".embl"],
    ] as const) {
      const targetPath = path.join(workspace.root, `selected${extension}`);
      await setNextSavePath(app, targetPath);
      const exported = await bridgeExport(page, {
        documentId: opened.documentId,
        document: selectedDocument,
        history: null,
        formatId,
      });
      expect(exported.ok).toBe(true);
      expect(existsSync(targetPath)).toBe(true);
      expect(statSync(targetPath).size).toBeGreaterThan(40);
      if (formatId === "fasta") {
        const sequence = readFileSync(targetPath, "utf8")
          .split(/\r?\n/u)
          .filter((line) => !line.startsWith(">"))
          .join("")
          .trim();
        expect(sequence).toBe(fragment);
      }
    }
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("shows the selected-region target in the export chooser and disables it without a selection", async () => {
  const workspace = createWorkspace();
  copyFileSync(FIXTURE, workspace.source);
  const { app, page } = await launch(workspace);
  try {
    await setNextOpenPath(app, workspace.source);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export ▸", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Export Document" })).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "Range" })).toBeVisible();
    await expect(dialog.getByRole("option", { name: "Whole document" })).toBeAttached();
    await expect(dialog.getByRole("option", { name: "Selection only" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("exports Selected DNA from the menu, reopens the fragment, and leaves the source unchanged", async () => {
  const workspace = createWorkspace();
  copyFileSync(FIXTURE, workspace.source);
  const { app, page } = await launch(workspace);
  try {
    // Read the canonical source through the real service so the expected
    // feature map is derived from the file, not from a copied fixture list.
    await setNextOpenPath(app, workspace.source);
    const source = await bridgeOpen(page);
    if (!source.ok) throw new Error(source.message);
    const sourceFeatures = (source.document as unknown as { features: readonly SourceFeature[] })
      .features;

    await setNextOpenPath(app, workspace.source);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    const revisionBefore = await infoText(page, "info-document-revision");
    const historyBefore = await infoText(page, "info-document-history");

    await dragHalfMap(page);
    // The map emits intermediate selections during the arc. Wait for the
    // half-molecule result before reading the range the dialog will use.
    await expect
      .poll(async () => Number(await infoText(page, "info-selection-length")))
      .toBeGreaterThan(100);
    await expect.poll(async () => Number(await infoText(page, "info-selection-spans"))).toBe(1);

    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    const selectedDna = page.getByRole("menuitem", {
      name: "Export ▸ Selected DNA…",
      exact: true,
    });
    await expect(selectedDna).toBeEnabled();
    await selectedDna.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Export Selected DNA" })).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "Range" })).toHaveValue("selection");
    const range = await stableDialogRange(dialog);
    expect(range.end).toBeGreaterThan(range.start);
    expect(range.end - range.start).toBeLessThan(source.document.residues.length);
    await dialog
      .getByRole("combobox", { name: "Target format" })
      .selectOption({ label: "GenBank (.gb)" });

    const targetPath = path.join(workspace.root, "selected.gb");
    await setNextSavePath(app, targetPath);
    await dialog.getByRole("button", { name: "Export", exact: true }).click();
    await expect(dialog.getByTestId("export-report")).toContainText(
      "Exported GenBank (.gb) at revision 0",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Exporting a fragment must not mutate the source revision or History.
    expect(await infoText(page, "info-document-revision")).toBe(revisionBefore);
    expect(await infoText(page, "info-document-history")).toBe(historyBefore);

    expect(existsSync(targetPath)).toBe(true);
    await setNextOpenPath(app, targetPath);
    const reopened = await bridgeOpen(page);
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;

    const fragment = source.document.residues.slice(range.start, range.end);
    expect(reopened.document.residues).toBe(fragment);
    expect(reopened.document.topology).toBe("linear");
    expect(reopened.document.name).toContain(`${range.start + 1}-${range.end}`);

    const expected = expectedFragmentFeatures(sourceFeatures, range.start, range.end);
    const actual = (reopened.document as unknown as { features: readonly SourceFeature[] })
      .features;
    expect(actual.map((feature) => feature.name).sort()).toEqual(
      expected.map((feature) => feature.name).sort(),
    );
    for (const expectedFeature of expected) {
      const found = actual.find((feature) => feature.name === expectedFeature.name);
      expect(found).toBeDefined();
      expect(found?.type).toBe(expectedFeature.type);
      expect(found?.strand).toBe(expectedFeature.strand);
      expect(found?.location.kind).toBe(expectedFeature.kind);
      expect(found?.location.segments).toEqual(expectedFeature.segments);
    }
    for (const feature of actual) {
      for (const segment of feature.location.segments) {
        expect(segment.start).toBeGreaterThanOrEqual(0);
        expect(segment.end).toBeLessThanOrEqual(fragment.length);
      }
    }
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("batch converts a folder with a dry-run listing, one failing file, a collision policy and atomic outputs", async () => {
  const workspace = createWorkspace();
  copyFileSync(FIXTURE, workspace.source);
  const folder = path.join(workspace.root, "batch");
  mkdirSync(folder, { recursive: true });
  copyFileSync(FIXTURE, path.join(folder, "good.dna"));
  writeFileSync(path.join(folder, "bad.dna"), "this is not a dna file");
  writeFileSync(path.join(folder, "good.gb"), "keep me");

  const { app, page } = await launch(workspace);
  try {
    await setNextDirectoryPath(app, folder);
    const plan = (await page.evaluate(() =>
      (
        window as unknown as {
          slapgene: { planBatchConversion(payload: unknown): Promise<unknown> };
        }
      ).slapgene.planBatchConversion({
        sourceFormatId: "snapgene-dna",
        targetFormatId: "genbank",
        collisionPolicy: "suffix",
      }),
    )) as
      | {
          readonly ok: true;
          readonly batchId: string;
          readonly entries: readonly {
            readonly sourceName: string;
            readonly targetName: string;
            readonly action: string;
          }[];
          readonly summary: {
            readonly total: number;
            readonly convert: number;
            readonly skip: number;
            readonly blocked: number;
          };
        }
      | Refusal;
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.summary).toEqual({ total: 2, convert: 2, skip: 0, blocked: 0 });
    expect(plan.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceName: "bad.dna", targetName: "bad.gb" }),
        expect.objectContaining({
          sourceName: "good.dna",
          targetName: "good (1).gb",
        }),
      ]),
    );
    expect(JSON.stringify(plan)).not.toContain(workspace.root);
    // The dry run wrote nothing.
    expect(existsSync(path.join(folder, "bad.gb"))).toBe(false);
    expect(existsSync(path.join(folder, "good (1).gb"))).toBe(false);
    expect(readFileSync(path.join(folder, "good.gb"), "utf8")).toBe("keep me");

    const run = (await page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { runBatchConversion(payload: unknown): Promise<unknown> };
          }
        ).slapgene.runBatchConversion(payload),
      { batchId: plan.batchId },
    )) as
      | {
          readonly ok: true;
          readonly entries: readonly {
            readonly sourceName: string;
            readonly targetName: string;
            readonly outcome: string;
            readonly diagnostics: readonly { readonly code: string }[];
          }[];
          readonly summary: {
            readonly total: number;
            readonly converted: number;
            readonly skipped: number;
            readonly failed: number;
          };
        }
      | Refusal;
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 2, converted: 1, skipped: 0, failed: 1 });
    expect(run.entries.find((entry) => entry.sourceName === "good.dna")?.outcome).toBe("converted");
    const failed = run.entries.find((entry) => entry.sourceName === "bad.dna");
    expect(failed?.outcome).toBe("failed");
    expect(failed?.diagnostics.length).toBeGreaterThan(0);
    expect(JSON.stringify(run)).not.toContain(workspace.root);

    // The existing target is untouched, the failed file produced no output, and
    // no temporary file survives.
    expect(readFileSync(path.join(folder, "good.gb"), "utf8")).toBe("keep me");
    expect(existsSync(path.join(folder, "bad.gb"))).toBe(false);
    const temporary = readdirSync(folder).filter((name) => name.endsWith(".tmp"));
    expect(temporary).toEqual([]);

    // Re-import the converted bytes and compare the parsed document to the source.
    await setNextOpenPath(app, workspace.source);
    const source = await bridgeOpen(page);
    if (!source.ok) throw new Error(source.message);
    await setNextOpenPath(app, path.join(folder, "good (1).gb"));
    const converted = await bridgeOpen(page);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    expect(converted.formatId).toBe("genbank");
    expect(converted.document.residues).toBe(source.document.residues);
    expect(converted.document.features.map((feature) => feature.name)).toEqual(
      source.document.features.map((feature) => feature.name),
    );
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("batch History trim previews validated projects and saves only checked entries", async () => {
  const workspace = createWorkspace();
  const folder = path.join(workspace.root, "history-batch");
  mkdirSync(folder, { recursive: true });
  const firstPath = path.join(folder, "first.sdna");
  const secondPath = path.join(folder, "second.sdna");
  copyFileSync(FIXTURE, path.join(folder, "native.dna"));

  const { app, page } = await launch(workspace);
  try {
    await chooseMenuItem(page, "File", /^New DNA or RNA File/);
    const creation = page.getByTestId("new-document-dialog");
    await creation.getByTestId("new-document-name").fill("Batch History source");
    await creation.getByTestId("new-document-sequence").fill("ACGTACGTACGTACGTACGT");
    await creation.getByTestId("new-document-create").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    for (let revision = 1; revision <= 3; revision += 1) {
      await clickSequenceResidue(page);
      await page.keyboard.press("Delete");
      await expect(page.getByTestId("info-document-revision")).toHaveText(String(revision));
    }
    await setNextSavePath(app, firstPath);
    await page.keyboard.press("Control+s");
    await expect.poll(() => existsSync(firstPath)).toBe(true);
    const firstBytes = readFileSync(firstPath);
    copyFileSync(firstPath, secondPath);
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);

    await chooseMenuItem(page, "File", "Batch Convert File Format…");
    await page.getByTestId("batch-action-mode").selectOption("trim");
    await page.getByTestId("batch-history-trim-depth").fill("1");
    await setNextDirectoryPath(app, folder);
    await page.getByTestId("batch-history-trim-preview").click();

    const plan = page.getByTestId("batch-history-trim-plan");
    await expect(plan).toContainText("2 project files: 2 eligible");
    const firstRow = plan.getByRole("listitem").filter({ hasText: "first.sdna" });
    await firstRow.getByRole("checkbox").check();
    await page.getByTestId("batch-history-trim-save-selected").click();
    await expect(page.getByTestId("batch-history-trim-result")).toContainText(
      "1 trimmed, 0 skipped, 0 failed",
    );

    expect(readFileSync(firstPath)).not.toEqual(firstBytes);
    expect(readFileSync(secondPath)).toEqual(firstBytes);
    expect(existsSync(path.join(folder, "native.dna"))).toBe(true);

    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await setNextOpenPath(app, firstPath);
    const reopened = await bridgeOpen(page);
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.history?.events.length).toBeLessThan(4);
    expect(reopened.document.revision).toBe(3);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("cancelling a batch History trim after preview leaves project bytes unchanged", async () => {
  const workspace = createWorkspace();
  const folder = path.join(workspace.root, "history-cancel");
  mkdirSync(folder, { recursive: true });
  const firstPath = path.join(folder, "first.sdna");
  const secondPath = path.join(folder, "second.sdna");
  const nativePath = path.join(folder, "native.dna");
  copyFileSync(FIXTURE, nativePath);
  const nativeBytes = readFileSync(nativePath);

  const { app, page } = await launch(workspace);
  try {
    await chooseMenuItem(page, "File", /^New DNA or RNA File/);
    const creation = page.getByTestId("new-document-dialog");
    await creation.getByTestId("new-document-name").fill("Batch History cancellation source");
    await creation.getByTestId("new-document-sequence").fill("ACGTACGTACGTACGTACGT");
    await creation.getByTestId("new-document-create").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    for (let revision = 1; revision <= 3; revision += 1) {
      await clickSequenceResidue(page);
      await page.keyboard.press("Delete");
      await expect(page.getByTestId("info-document-revision")).toHaveText(String(revision));
    }
    await setNextSavePath(app, firstPath);
    await page.keyboard.press("Control+s");
    await expect.poll(() => existsSync(firstPath)).toBe(true);
    const firstBytes = readFileSync(firstPath);
    copyFileSync(firstPath, secondPath);
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);

    await chooseMenuItem(page, "File", "Batch Convert File Format…");
    await page.getByTestId("batch-action-mode").selectOption("trim");
    await page.getByTestId("batch-history-trim-depth").fill("1");
    await setNextDirectoryPath(app, folder);
    await page.getByTestId("batch-history-trim-preview").click();

    const plan = page.getByTestId("batch-history-trim-plan");
    await expect(plan).toContainText("2 project files: 2 eligible");
    const firstRow = plan.getByRole("listitem").filter({ hasText: "first.sdna" });
    await firstRow.getByRole("checkbox").check();
    await expect(page.getByTestId("batch-history-trim-save-selected")).toBeEnabled();
    await expect(page.getByTestId("batch-history-trim-result")).toHaveCount(0);

    // Preview and row selection alone write nothing.
    expect(readFileSync(firstPath)).toEqual(firstBytes);
    expect(readFileSync(secondPath)).toEqual(firstBytes);
    expect(readFileSync(nativePath)).toEqual(nativeBytes);

    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Batch Trim File Histories" })).not.toBeVisible();
    await expect(page.getByTestId("batch-history-trim-result")).toHaveCount(0);
    expect(readFileSync(firstPath)).toEqual(firstBytes);
    expect(readFileSync(secondPath)).toEqual(firstBytes);
    expect(readFileSync(nativePath)).toEqual(nativeBytes);

    await setNextOpenPath(app, firstPath);
    const reopened = await bridgeOpen(page);
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.history?.events.length).toBe(4);
    expect(reopened.document.revision).toBe(3);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("persists the collection and a separate recent list across a relaunch and reopens through the service", async () => {
  const workspace = createWorkspace();
  copyFileSync(FIXTURE, workspace.source);
  let collectionId: string;
  let residues: string;

  const first = await launch(workspace);
  try {
    await setNextOpenPath(first.app, workspace.source);
    const opened = await bridgeOpen(first.page);
    if (!opened.ok) throw new Error(opened.message);
    residues = opened.document.residues;

    const added = (await first.page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { addCurrentToCollection(value: unknown): Promise<unknown> };
          }
        ).slapgene.addCurrentToCollection(payload),
      { documentId: opened.documentId },
    )) as { readonly ok: boolean };
    expect(added.ok).toBe(true);

    const collection = (await first.page.evaluate(() =>
      (
        window as unknown as {
          slapgene: { listCollection(): Promise<unknown> };
        }
      ).slapgene.listCollection(),
    )) as {
      readonly ok: true;
      readonly entries: readonly {
        readonly collectionId: string;
        readonly name: string;
        readonly formatId: string;
      }[];
    };
    expect(collection.ok).toBe(true);
    expect(collection.entries).toHaveLength(1);
    collectionId = collection.entries[0]?.collectionId ?? "";
    expect(JSON.stringify(collection)).not.toContain(workspace.root);

    const recent = (await first.page.evaluate(() =>
      (
        window as unknown as {
          slapgene: { listRecentFiles(): Promise<unknown> };
        }
      ).slapgene.listRecentFiles(),
    )) as { readonly ok: true; readonly entries: readonly unknown[] };
    expect(recent.ok).toBe(true);
    expect(recent.entries).toHaveLength(1);

    const collectionFile = path.join(workspace.userDataDir, "collection.json");
    const recentFile = path.join(workspace.userDataDir, "recent-files.json");
    expect(existsSync(collectionFile)).toBe(true);
    expect(existsSync(recentFile)).toBe(true);
    const collectionText = readFileSync(collectionFile, "utf8");
    expect(collectionText).toContain(workspace.source);
    expect(collectionText).not.toMatch(/password|secret|credential/i);
    expect(JSON.stringify(collection)).not.toContain("path");
  } finally {
    await forceExit(first.app);
  }

  const second = await launch(workspace);
  try {
    const collection = (await second.page.evaluate(() =>
      (
        window as unknown as {
          slapgene: { listCollection(): Promise<unknown> };
        }
      ).slapgene.listCollection(),
    )) as {
      readonly ok: true;
      readonly entries: readonly { readonly collectionId: string }[];
    };
    expect(collection.ok).toBe(true);
    expect(collection.entries).toHaveLength(1);
    expect(collection.entries[0]?.collectionId).toBe(collectionId);

    const recent = (await second.page.evaluate(() =>
      (
        window as unknown as {
          slapgene: { listRecentFiles(): Promise<unknown> };
        }
      ).slapgene.listRecentFiles(),
    )) as { readonly ok: true; readonly entries: readonly unknown[] };
    expect(recent.ok).toBe(true);
    expect(recent.entries).toHaveLength(1);

    const opened = (await second.page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { openCollectionEntry(value: unknown): Promise<unknown> };
          }
        ).slapgene.openCollectionEntry(payload),
      { collectionId },
    )) as OpenResult | Refusal;
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.document.residues).toBe(residues);
    expect(JSON.stringify(opened)).not.toContain(workspace.root);

    const removed = (await second.page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { removeFromCollection(value: unknown): Promise<unknown> };
          }
        ).slapgene.removeFromCollection(payload),
      { collectionId },
    )) as { readonly ok: boolean };
    expect(removed.ok).toBe(true);
    const after = (await second.page.evaluate(() =>
      (
        window as unknown as {
          slapgene: { listCollection(): Promise<unknown> };
        }
      ).slapgene.listCollection(),
    )) as { readonly ok: true; readonly entries: readonly unknown[] };
    expect(after.entries).toEqual([]);
  } finally {
    await forceExit(second.app);
    removeWorkspace(workspace);
  }
});
