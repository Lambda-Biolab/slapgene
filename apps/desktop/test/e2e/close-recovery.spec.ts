import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import type { HistoryGraph, MoleculeDocument } from "@slapgene/core";

import { readProjectFile } from "../../../../packages/formats/src/project";

/**
 * Renderer close prompts, automatic recovery journals and the startup recovery
 * modal against the real Electron app, Main document service and guarded
 * journal writes. Only the dialogs are stubbed through the documented test
 * seam; every document byte and journal decision comes from the product paths.
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "hv10-close-recovery-e2e";
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const OTHER_DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/history_annotated.dna",
);
const GENBANK_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
const JOURNAL_SUFFIX = ".sdna-journal";
const NATIVE_DRIVE_MANIFEST_ENV = "SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST";
const NATIVE_DRIVE_CASE_ID = "HVDRIVE-MRUBY";
const NATIVE_DRIVE_INITIAL_EVENTS = 22;
const NATIVE_METADATA_DESCRIPTION = "Metadata-only native History recovery edit";

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly target: string;
}

function createWorkspace(source = DNA_FIXTURE, fileName = "plasmid.dna"): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-close-recovery-"));
  const target = path.join(root, fileName);
  copyFileSync(source, target);
  return { root, userDataDir: path.join(root, "user-data"), target };
}

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
}

function fileHash(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

function journalPath(workspace: Workspace): string {
  return `${workspace.target}${JOURNAL_SUFFIX}`;
}

function requireUnchangedHash(target: string, expected: string, label: string): void {
  if (fileHash(target) !== expected) {
    throw new Error(`${label} changed or did not match the expected hash`);
  }
}

interface NativeDriveFixture {
  readonly caseId: string;
  readonly path: string;
  readonly sha256: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function manifestEntryForCase(manifestPath: string, caseId: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!isRecord(parsed)) {
    throw new Error("Native History drive manifest root must be an object");
  }
  const entries = parsed["entries"];
  if (!Array.isArray(entries)) {
    throw new Error("Native History drive manifest entries must be an array");
  }
  const entry = (entries as readonly unknown[]).find(
    (candidate) => isRecord(candidate) && candidate["case_id"] === caseId,
  );
  if (!isRecord(entry)) {
    throw new Error(`Native History drive manifest is missing case ${caseId}`);
  }
  return entry;
}

function requiredManifestText(
  record: Record<string, unknown>,
  key: string,
  message: string,
): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(message);
  }
  return value;
}

function verifiedFixtureRecord(entry: Record<string, unknown>, caseId: string): NativeDriveFixture {
  const fixture = entry["fixture"];
  if (!isRecord(fixture)) {
    throw new Error(`Native History drive manifest case ${caseId} has no fixture record`);
  }
  const fixturePath = requiredManifestText(
    fixture,
    "path",
    `Native History drive manifest case ${caseId} has no fixture path`,
  );
  const expectedSha256 = requiredManifestText(
    fixture,
    "sha256",
    `Native History drive manifest case ${caseId} has no sha256`,
  );
  const resolved = path.resolve(fixturePath);
  if (!existsSync(resolved)) {
    throw new Error(`Native History drive fixture for ${caseId} does not exist`);
  }
  if (fileHash(resolved) !== expectedSha256) {
    throw new Error(`Native History drive fixture for ${caseId} does not match its manifest hash`);
  }
  return { caseId, path: resolved, sha256: expectedSha256 };
}

function nativeDriveFixtureFromManifest(manifestPath: string, caseId: string): NativeDriveFixture {
  return verifiedFixtureRecord(manifestEntryForCase(manifestPath, caseId), caseId);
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

async function launch(workspace: Workspace): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly process: ReturnType<ElectronApplication["process"]>;
}> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace.userDataDir),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page, process: app.process() };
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item })
    .click();
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function ensureHistoryGraph(page: Page): Promise<void> {
  await openView(page, "History");
  const toggle = page.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("history-graph")).toBeVisible();
}

function nativeDriveFixtureForTest(): NativeDriveFixture | null {
  const manifestEnv = process.env[NATIVE_DRIVE_MANIFEST_ENV]?.trim();
  if (manifestEnv === undefined || manifestEnv.length === 0) return null;
  const manifestPath = path.resolve(manifestEnv);
  if (!existsSync(manifestPath)) {
    throw new Error(`${NATIVE_DRIVE_MANIFEST_ENV} must point to an existing manifest`);
  }
  return nativeDriveFixtureFromManifest(manifestPath, NATIVE_DRIVE_CASE_ID);
}

const METADATA_FIELD_TEST_IDS = [
  "info-properties-name",
  "info-properties-host",
  "info-properties-strain",
  "info-properties-organism",
  "info-properties-class",
  "info-properties-description",
  "info-properties-author",
  "info-properties-comments",
  "info-properties-created",
  "info-properties-modified",
  "info-properties-accession",
  "info-properties-code",
] as const;

type MetadataSnapshot = Readonly<Record<string, string | boolean | readonly string[]>>;

async function readMetadataSnapshot(page: Page): Promise<MetadataSnapshot> {
  const values: Record<string, string | boolean | readonly string[]> = {};
  for (const testId of METADATA_FIELD_TEST_IDS) {
    values[testId] = await page.getByTestId(testId).inputValue();
  }
  values["natural"] = await page.getByTestId("info-properties-natural").isChecked();
  values["references"] = await page
    .getByTestId("info-properties-reference-title")
    .evaluateAll((elements) => elements.map((element) => (element as HTMLInputElement).value));
  return values;
}

function requireMetadataText(snapshot: MetadataSnapshot, key: string): void {
  const value = snapshot[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Native History fixture metadata field ${key} is unexpectedly empty`);
  }
}

function assertMetadataPreserved(before: MetadataSnapshot, after: MetadataSnapshot): void {
  const keys = Object.keys(before);
  for (const key of keys) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      throw new Error(`Document metadata field ${key} changed after native project Save As reopen`);
    }
  }
}

interface NativeHistorySnapshot {
  readonly countText: string;
  readonly events: readonly {
    readonly id: string;
    readonly label: string;
    readonly operation: string;
    readonly current: string | null;
    readonly resolvable: string | null;
  }[];
  readonly edges: readonly string[];
  readonly refusalCodes: readonly string[];
}

async function readHistorySnapshot(page: Page): Promise<NativeHistorySnapshot> {
  const events = await page.getByTestId("history-event").evaluateAll((nodes) =>
    nodes.map((node) => ({
      id: node.getAttribute("data-event-id") ?? "",
      label: node.querySelector('[data-testid="history-label"]')?.textContent?.trim() ?? "",
      operation: node.querySelector('[data-testid="history-operation"]')?.textContent?.trim() ?? "",
      current: node.getAttribute("data-current"),
      resolvable: node.getAttribute("data-resolvable"),
    })),
  );
  const edges = await page
    .getByTestId("history-edge")
    .evaluateAll((nodes) =>
      nodes.map((node) =>
        [
          node.getAttribute("data-parent-id") ?? "",
          node.getAttribute("data-child-id") ?? "",
          node.getAttribute("data-input-index") ?? "",
        ].join(">"),
      ),
    );
  const refusalCodes = await page
    .getByTestId("history-node-unresolved")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-refusal-code") ?? ""));
  const countText = ((await page.getByTestId("history-event-count").textContent()) ?? "").trim();
  return {
    countText,
    events: [...events].sort((left, right) => left.id.localeCompare(right.id)),
    edges: [...edges].sort(),
    refusalCodes: [...refusalCodes].sort(),
  };
}

function assertHistoryPreserved(before: NativeHistorySnapshot, after: NativeHistorySnapshot): void {
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error("Native History identity changed across project Save As and fresh reopen");
  }
}

async function assertNativeDriveDocumentInfo(page: Page): Promise<void> {
  await expect(page.getByTestId("info-document-molecule")).toHaveText("DNA (double-stranded)");
  await expect(page.getByTestId("info-document-topology")).toHaveText("linear");
  await expect(page.getByTestId("info-document-length")).toHaveText("768 bp");
  await expect(page.getByTestId("info-document-history")).toHaveText(
    String(NATIVE_DRIVE_INITIAL_EVENTS),
  );
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
}

async function assertNativeDriveHistory(page: Page): Promise<void> {
  await ensureHistoryGraph(page);
  await expect(page.getByTestId("history-event-count")).toContainText(
    `${String(NATIVE_DRIVE_INITIAL_EVENTS)} recorded events`,
  );
  await expect(page.getByTestId("history-event")).toHaveCount(NATIVE_DRIVE_INITIAL_EVENTS);
  await expect(page.locator('[data-testid="history-event"][data-resolvable="false"]')).toHaveCount(
    20,
  );
  await expect(page.locator('[data-testid="history-event"][data-resolvable="true"]')).toHaveCount(
    2,
  );
  const current = page.locator('[data-testid="history-event"][data-current="true"]');
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute("data-event-id", "snapgene:native:event:21");
  await expect(current.getByTestId("history-label")).toHaveText("insert");
  await expect(current.getByTestId("history-operation")).toHaveText("INSERT");
  await expect(current.getByTestId("history-product-map")).toBeVisible();
  await expect(page.getByTestId("history-product-map")).toHaveCount(1);
  await expect(page.getByTestId("history-node-map")).toHaveCount(1);
  await expect(page.getByTestId("history-edge")).toHaveCount(21);
  await expect(page.getByTestId("history-graph-warning")).toHaveCount(0);
  const unavailable = page.locator(
    '[data-testid="history-event"][data-event-id="snapgene:native:event:20"]',
  );
  await expect(unavailable).toHaveAttribute("data-resolvable", "false");
  const unresolved = unavailable.getByTestId("history-node-unresolved");
  await expect(unresolved).toHaveAttribute("data-refusal-code", "history.snapshot-unavailable");
  await expect(unresolved).toContainText("leading type 29");
  await expect(unresolved).toContainText("validated modifier without a complete document snapshot");
}

interface SavedNativeProjectRecord {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
}

function savedProjectRecord(target: string): SavedNativeProjectRecord {
  const parsed = readProjectFile(new Uint8Array(readFileSync(target)));
  if (!parsed.ok) {
    throw new Error("Saved native History project could not be parsed");
  }
  const record = parsed.value.documents[0];
  if (record === undefined) {
    throw new Error("Saved native History project has no document record");
  }
  if ("kind" in record.document) {
    throw new Error("Saved native History project record is not a molecule document");
  }
  if (record.history === null) {
    throw new Error("Saved native History project has no History graph");
  }
  return { document: record.document, history: record.history };
}

function snapshotCount(history: HistoryGraph, availability: "available" | "unavailable"): number {
  return history.states.filter(
    (state) => state.kind === "snapshot" && state.availability === availability,
  ).length;
}

async function addFeature(page: Page, name: string): Promise<void> {
  await openView(page, "Sequence");
  await menuItem(page, "Edit", /^Select All/);
  await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
  await page.keyboard.press("Control+t");
  const dialog = page.getByTestId("feature-edit-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("feature-edit-name").fill(name);
  await dialog.getByTestId("feature-edit-type").fill("misc_feature");
  await dialog.getByTestId("feature-edit-submit").click();
  await expect(dialog).toHaveCount(0);
}

async function waitForJournal(workspace: Workspace): Promise<void> {
  await expect.poll(() => existsSync(journalPath(workspace))).toBe(true);
}

async function requestWindowClose(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window === undefined) throw new Error("main window is missing");
    window.close();
  });
}

async function waitForWindowClosed(
  page: Page,
  process: ReturnType<ElectronApplication["process"]>,
): Promise<void> {
  await expect.poll(() => page.isClosed(), { timeout: 15_000 }).toBe(true);
  await expect
    .poll(() => process.exitCode !== null || process.signalCode !== null, { timeout: 15_000 })
    .toBe(true);
}

/** Test cleanup only: resolve a dirty prompt or a failed launch without waiting on quit. */
async function forceExit(app: ElectronApplication): Promise<void> {
  let process: ReturnType<ElectronApplication["process"]>;
  try {
    process = app.process();
  } catch {
    return;
  }
  if (process.exitCode !== null || process.signalCode !== null) return;
  await app
    .evaluate(({ app: electronApp }) => {
      electronApp.exit(0);
    })
    .catch(() => undefined);
  await expect
    .poll(() => process.exitCode !== null || process.signalCode !== null, { timeout: 15_000 })
    .toBe(true);
}

test("autosaves active edits, offers close choices, and Cancel preserves the tab and journal", async () => {
  const workspace = createWorkspace();
  const originalHash = fileHash(workspace.target);
  const { app, page } = await launch(workspace);
  try {
    await expect(page.getByTestId("recovery-dialog")).toHaveCount(0);
    await openFile(page, app, workspace.target);
    await addFeature(page, "Recovery edit");
    await expect(page.getByTestId("document-tab-dirty")).toHaveCount(1);

    // The active app journals the edit without touching the saved target.
    await waitForJournal(workspace);
    expect(fileHash(workspace.target)).toBe(originalHash);

    await page.getByTestId("document-close").click();
    const dialog = page.getByTestId("close-document-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("close-document-dialog-save")).toHaveText("Save");
    await expect(dialog.getByTestId("close-document-dialog-dont-save")).toHaveText("Don't Save");
    await expect(dialog.getByTestId("close-document-dialog-recovery")).toHaveText(
      "Close with Recovery",
    );
    await expect(dialog.getByTestId("close-document-dialog-cancel")).toHaveText("Cancel");
    expect(await dialog.textContent()).not.toContain(workspace.root);

    await dialog.getByTestId("close-document-dialog-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab-dirty")).toHaveCount(1);
    expect(existsSync(journalPath(workspace))).toBe(true);
    expect(fileHash(workspace.target)).toBe(originalHash);

    // Close with Recovery confirms the journal write and then closes the tab.
    await page.getByTestId("document-close").click();
    await page.getByTestId("close-document-dialog-recovery").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    expect(existsSync(journalPath(workspace))).toBe(true);
    expect(fileHash(workspace.target)).toBe(originalHash);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("closes a clean opened .dna fixture silently without changing its bytes", async () => {
  const workspace = createWorkspace(DNA_FIXTURE, "clean-open.dna");
  const originalHash = fileHash(workspace.target);
  const sourceHash = fileHash(DNA_FIXTURE);
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    await expect(page.locator('[data-testid="document-tab-dirty"][data-dirty="true"]')).toHaveCount(
      0,
    );

    await page.getByTestId("document-close").click();

    await expect(page.getByTestId("close-document-dialog")).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    expect(fileHash(workspace.target)).toBe(originalHash);
    expect(fileHash(DNA_FIXTURE)).toBe(sourceHash);
    expect(existsSync(journalPath(workspace))).toBe(false);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("Save closes only after writing the saved file durably", async () => {
  // GenBank saves carry History v2; the SnapGene .dna History gate stays intact.
  const workspace = createWorkspace(GENBANK_FIXTURE, "plasmid.gb");
  const originalHash = fileHash(workspace.target);
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);
    await addFeature(page, "Durable save edit");
    await page.getByTestId("document-close").click();
    await expect(page.getByTestId("close-document-dialog")).toBeVisible();

    await page.getByTestId("close-document-dialog-save").click();
    await expect(page.getByTestId("close-document-dialog")).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    expect(fileHash(workspace.target)).not.toBe(originalHash);
    expect(existsSync(journalPath(workspace))).toBe(false);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("startup recovery lists entries without paths, honors Cancel, and restores a promote entry", async () => {
  const workspace = createWorkspace();
  const originalHash = fileHash(workspace.target);
  const first = await launch(workspace);
  try {
    await openFile(first.page, first.app, workspace.target);
    await addFeature(first.page, "Recovered feature");
    await waitForJournal(workspace);
  } finally {
    await forceExit(first.app);
  }

  const second = await launch(workspace);
  try {
    const dialog = second.page.getByTestId("recovery-dialog");
    await expect(dialog).toBeVisible();
    const entry = second.page.getByTestId("recovery-entry");
    await expect(entry).toHaveCount(1);
    await expect(entry).toHaveAttribute("data-recovery-action", "promote");
    await expect(entry).toHaveAttribute("data-recovery-reason", "newer-unsaved");
    expect(await dialog.textContent()).not.toContain(workspace.root);

    await second.page.getByTestId("recovery-dialog-dismiss").click();
    await expect(dialog).toHaveCount(0);
    await expect(second.page.getByTestId("document-tab")).toHaveCount(0);
    expect(existsSync(journalPath(workspace))).toBe(true);
  } finally {
    await forceExit(second.app);
  }

  const third = await launch(workspace);
  try {
    const dialog = third.page.getByTestId("recovery-dialog");
    await expect(dialog).toBeVisible();
    await expect(third.page.getByTestId("recovery-entry")).toHaveCount(1);
    await third.page.getByTestId("recovery-entry-restore").click();
    await expect(dialog).toHaveCount(0);
    await expect(third.page.getByTestId("document-tab")).toHaveCount(1);
    expect(fileHash(workspace.target)).toBe(originalHash);

    await openView(third.page, "Features");
    await expect(
      third.page
        .getByTestId("features-table")
        .getByTestId("features-table-row")
        .filter({ hasText: "Recovered feature" }),
    ).toHaveCount(1);
  } finally {
    await forceExit(third.app);
    removeWorkspace(workspace);
  }
});

test("keeps a refused recovery entry untouched and reports a restore refusal per entry", async () => {
  const workspace = createWorkspace();
  const first = await launch(workspace);
  try {
    await openFile(first.page, first.app, workspace.target);
    await addFeature(first.page, "Stale target edit");
    await waitForJournal(workspace);
  } finally {
    await forceExit(first.app);
  }

  // The journal was bound to the original saved target; replacing the target
  // makes it stale without touching the journal.
  copyFileSync(OTHER_DNA_FIXTURE, workspace.target);
  const changedHash = fileHash(workspace.target);

  const second = await launch(workspace);
  try {
    const dialog = second.page.getByTestId("recovery-dialog");
    await expect(dialog).toBeVisible();
    const entry = second.page.getByTestId("recovery-entry");
    await expect(entry).toHaveCount(1);
    await expect(entry).toHaveAttribute("data-recovery-action", "refuse");
    await expect(entry).toHaveAttribute("data-recovery-reason", "target-changed");
    await expect(second.page.getByTestId("recovery-entry-reason")).toContainText("target-changed");
    await expect(second.page.getByTestId("recovery-entry-restore")).toHaveCount(0);
    await expect(second.page.getByTestId("recovery-entry-discard")).toHaveCount(0);
    await expect(second.page.getByTestId("recovery-entry-preserved")).toBeVisible();
    expect(existsSync(journalPath(workspace))).toBe(true);

    await second.page.getByTestId("recovery-dialog-dismiss").click();
    await expect(dialog).toHaveCount(0);
    expect(existsSync(journalPath(workspace))).toBe(true);
    expect(fileHash(workspace.target)).toBe(changedHash);
  } finally {
    await forceExit(second.app);
  }

  // A promote entry listed at startup can still fail at restore time when the
  // target changes; the per-entry error stays with the untouched entry.
  copyFileSync(DNA_FIXTURE, workspace.target);
  const third = await launch(workspace);
  try {
    const dialog = third.page.getByTestId("recovery-dialog");
    await expect(dialog).toBeVisible();
    await expect(third.page.getByTestId("recovery-entry")).toHaveAttribute(
      "data-recovery-action",
      "promote",
    );

    copyFileSync(OTHER_DNA_FIXTURE, workspace.target);
    await third.page.getByTestId("recovery-entry-restore").click();
    await expect(dialog).toBeVisible();
    await expect(third.page.getByTestId("recovery-entry-error")).toContainText(
      /refused|target-changed/i,
    );
    await expect(third.page.getByTestId("recovery-entry")).toHaveCount(1);
    await expect(third.page.getByTestId("document-tab")).toHaveCount(0);
    expect(existsSync(journalPath(workspace))).toBe(true);
  } finally {
    await forceExit(third.app);
    removeWorkspace(workspace);
  }
});

test("discards only the service-approved corrupt journal", async () => {
  const workspace = createWorkspace();
  const originalHash = fileHash(workspace.target);
  const first = await launch(workspace);
  try {
    await openFile(first.page, first.app, workspace.target);
    await addFeature(first.page, "Corrupt journal edit");
    await waitForJournal(workspace);
  } finally {
    await forceExit(first.app);
  }
  writeFileSync(journalPath(workspace), "not a recovery journal");

  const second = await launch(workspace);
  try {
    const dialog = second.page.getByTestId("recovery-dialog");
    await expect(dialog).toBeVisible();
    const entry = second.page.getByTestId("recovery-entry");
    await expect(entry).toHaveAttribute("data-recovery-action", "discard");
    await expect(entry).toHaveAttribute("data-recovery-reason", "invalid-journal");
    await expect(second.page.getByTestId("recovery-entry-discard")).toBeVisible();

    await second.page.getByTestId("recovery-entry-discard").click();
    await expect(dialog).toHaveCount(0);
    expect(existsSync(journalPath(workspace))).toBe(false);
    await expect(second.page.getByTestId("document-tab")).toHaveCount(0);
    expect(fileHash(workspace.target)).toBe(originalHash);
  } finally {
    await forceExit(second.app);
    removeWorkspace(workspace);
  }
});

test("closes a dirty pathless document only through explicit Don't Save and keeps unrelated tabs safe", async () => {
  const workspace = createWorkspace(DNA_FIXTURE, "pathless-close-owner.dna");
  const originalHash = fileHash(workspace.target);
  const sourceHash = fileHash(DNA_FIXTURE);
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);
    await menuItem(page, "File", /^New DNA or RNA File/);
    const create = page.getByTestId("new-document-dialog");
    await expect(create).toBeVisible();
    await create.getByTestId("new-document-name").fill("Pathless recovery check");
    await create.getByTestId("new-document-sequence").fill("ACGTACGTACGT");
    await create.getByTestId("new-document-create").click();
    await expect(create).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    await page.getByTestId("document-close").click();
    const dialog = page.getByTestId("close-document-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("close-document-dialog-save")).toHaveText("Save");
    await expect(dialog.getByTestId("close-document-dialog-dont-save")).toHaveText("Don't Save");
    await expect(dialog.getByTestId("close-document-dialog-cancel")).toHaveText("Cancel");
    await expect(dialog.getByTestId("close-document-dialog-recovery")).toHaveCount(0);
    await expect(dialog).toContainText("no saved file location");

    await dialog.getByTestId("close-document-dialog-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    await page.getByTestId("document-close").click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    await page.getByTestId("document-close").click();
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("close-document-dialog-dont-save").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).not.toContainText("Pathless recovery check");
    expect(fileHash(workspace.target)).toBe(originalHash);
    expect(fileHash(DNA_FIXTURE)).toBe(sourceHash);
    expect(existsSync(journalPath(workspace))).toBe(false);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("closes a clean window immediately without a dirty prompt", async () => {
  const workspace = createWorkspace();
  const { app, page, process } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);
    await requestWindowClose(app);
    await waitForWindowClosed(page, process);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("prevents a dirty window close, keeps repeated attempts idempotent and honors Cancel", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);
    await addFeature(page, "Window close interrupt");
    await requestWindowClose(app);
    const dialog = page.getByTestId("window-close-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("window-close-dialog-save-all")).toHaveText("Save All");
    await expect(dialog.getByTestId("window-close-dialog-recovery")).toHaveText(
      "Close with Recovery",
    );
    await expect(dialog.getByTestId("window-close-dialog-cancel")).toHaveText("Cancel");
    expect(await dialog.textContent()).not.toContain(workspace.root);

    // Repeated close attempts while the handshake is pending do not stack dialogs.
    await requestWindowClose(app);
    await requestWindowClose(app);
    await expect(page.getByTestId("window-close-dialog")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    await dialog.getByTestId("window-close-dialog-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab-dirty")).toHaveCount(1);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("Save All writes every dirty document before closing the window", async () => {
  const workspace = createWorkspace(GENBANK_FIXTURE, "window-save-one.gb");
  const secondTarget = path.join(workspace.root, "window-save-two.gb");
  copyFileSync(GENBANK_FIXTURE, secondTarget);
  const firstHash = fileHash(workspace.target);
  const secondHash = fileHash(secondTarget);
  const { app, page, process } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);
    await addFeature(page, "Window Save All first");
    await setNextOpenPath(app, secondTarget);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await addFeature(page, "Window Save All second");

    await requestWindowClose(app);
    const dialog = page.getByTestId("window-close-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("window-close-dialog-save-all").click();
    await waitForWindowClosed(page, process);

    expect(fileHash(workspace.target)).not.toBe(firstHash);
    expect(fileHash(secondTarget)).not.toBe(secondHash);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("Close with Recovery journals the dirty document before closing the window", async () => {
  const workspace = createWorkspace();
  const originalHash = fileHash(workspace.target);
  const { app, page, process } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);
    await addFeature(page, "Window recovery edit");
    await waitForJournal(workspace);
    await requestWindowClose(app);
    const dialog = page.getByTestId("window-close-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("window-close-dialog-recovery").click();
    await waitForWindowClosed(page, process);

    expect(existsSync(journalPath(workspace))).toBe(true);
    expect(fileHash(workspace.target)).toBe(originalHash);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("keeps the window open when a changed saved target refuses the recovery journal", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);
    await addFeature(page, "Changed target edit");
    await waitForJournal(workspace);
    rmSync(journalPath(workspace), { force: true });

    // Same-size external edit: the saved target remains present but has new bytes.
    const changed = Buffer.from(readFileSync(workspace.target));
    changed[changed.length - 1] = (changed[changed.length - 1] ?? 0) ^ 0x01;
    writeFileSync(workspace.target, changed);
    const changedHash = fileHash(workspace.target);

    await requestWindowClose(app);
    const dialog = page.getByTestId("window-close-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("window-close-dialog-recovery").click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("window-close-dialog-error")).toContainText(
      /saved target changed/i,
    );
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(existsSync(journalPath(workspace))).toBe(false);
    expect(fileHash(workspace.target)).toBe(changedHash);

    await dialog.getByTestId("window-close-dialog-cancel").click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("hides impossible recovery and closes a pathless dirty window only through explicit Don't Save", async () => {
  const workspace = createWorkspace();
  const { app, page, process } = await launch(workspace);
  try {
    await menuItem(page, "File", /^New DNA or RNA File/);
    const create = page.getByTestId("new-document-dialog");
    await expect(create).toBeVisible();
    await create.getByTestId("new-document-name").fill("Pathless window close");
    await create.getByTestId("new-document-sequence").fill("ACGTACGTACGT");
    await create.getByTestId("new-document-create").click();
    await expect(create).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    await requestWindowClose(app);
    const dialog = page.getByTestId("window-close-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("window-close-dialog-save-all")).toHaveText("Save All");
    await expect(dialog.getByTestId("window-close-dialog-dont-save")).toHaveText("Don't Save");
    await expect(dialog.getByTestId("window-close-dialog-cancel")).toHaveText("Cancel");
    await expect(dialog.getByTestId("window-close-dialog-recovery")).toHaveCount(0);
    await expect(dialog).toContainText("no saved file location");
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(existsSync(journalPath(workspace))).toBe(false);

    await dialog.getByTestId("window-close-dialog-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    await requestWindowClose(app);
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    await requestWindowClose(app);
    await expect(dialog).toBeVisible();
    const closed = page.waitForEvent("close");
    await dialog
      .getByTestId("window-close-dialog-dont-save")
      .click()
      .catch(() => undefined);
    await closed;
    await waitForWindowClosed(page, process);
    expect(existsSync(journalPath(workspace))).toBe(false);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("Don't Save closes a dirty saved window without writing bytes or deleting its journal", async () => {
  const workspace = createWorkspace();
  const originalHash = fileHash(workspace.target);
  const { app, page, process } = await launch(workspace);
  try {
    await openFile(page, app, workspace.target);
    await addFeature(page, "Window don't save edit");
    await waitForJournal(workspace);
    const journalHash = fileHash(journalPath(workspace));

    await requestWindowClose(app);
    const dialog = page.getByTestId("window-close-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("window-close-dialog-recovery")).toBeVisible();
    const closed = page.waitForEvent("close");
    await dialog
      .getByTestId("window-close-dialog-dont-save")
      .click()
      .catch(() => undefined);
    await closed;
    await waitForWindowClosed(page, process);

    expect(fileHash(workspace.target)).toBe(originalHash);
    expect(existsSync(journalPath(workspace))).toBe(true);
    expect(fileHash(journalPath(workspace))).toBe(journalHash);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("journals metadata-only edits on a native History source and restores History after restart", async () => {
  const manifestEnv = process.env[NATIVE_DRIVE_MANIFEST_ENV]?.trim();
  if (manifestEnv === undefined || manifestEnv.length === 0) {
    test.skip(
      true,
      `Native History journal recovery requires ${NATIVE_DRIVE_MANIFEST_ENV} naming the authorized local drive fixture manifest.`,
    );
    return;
  }
  const manifestPath = path.resolve(manifestEnv);
  if (!existsSync(manifestPath)) {
    throw new Error(`${NATIVE_DRIVE_MANIFEST_ENV} must point to an existing manifest`);
  }
  const fixture = nativeDriveFixtureFromManifest(manifestPath, NATIVE_DRIVE_CASE_ID);
  const workspace = createWorkspace(fixture.path, "native-history-copy.dna");
  const originalCopyHash = fileHash(workspace.target);
  if (originalCopyHash !== fixture.sha256) {
    throw new Error("disposable native History copy does not match the manifest hash");
  }
  try {
    const first = await launch(workspace);
    try {
      await expect(first.page.getByTestId("recovery-dialog")).toHaveCount(0);
      await openFile(first.page, first.app, workspace.target);
      await expect(first.page.getByTestId("status-message")).toContainText(
        "History loaded with limitations",
      );
      await expect(first.page.getByTestId("info-document-length")).toHaveText("768 bp");
      await expect(first.page.getByTestId("info-document-history")).toHaveText(
        String(NATIVE_DRIVE_INITIAL_EVENTS),
      );
      await expect(first.page.getByTestId("info-document-dirty")).toHaveText("saved");

      await ensureHistoryGraph(first.page);
      await expect(first.page.getByTestId("history-event")).toHaveCount(
        NATIVE_DRIVE_INITIAL_EVENTS,
      );
      const initialCurrent = first.page.locator(
        '[data-testid="history-event"][data-current="true"]',
      );
      await expect(initialCurrent).toHaveCount(1);
      await expect(initialCurrent.getByTestId("history-label")).toHaveText("insert");

      const description = first.page.getByTestId("info-properties-description");
      await description.fill(NATIVE_METADATA_DESCRIPTION);
      await first.page.getByTestId("info-properties-apply").click();
      await expect(description).toHaveValue(NATIVE_METADATA_DESCRIPTION);
      await expect(first.page.getByTestId("info-document-history")).toHaveText(
        String(NATIVE_DRIVE_INITIAL_EVENTS + 1),
      );
      await expect(first.page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
      await expect(
        first.page.getByTestId("history-label").filter({ hasText: "Set document properties" }),
      ).toHaveCount(1);

      await waitForJournal(workspace);
      requireUnchangedHash(workspace.target, originalCopyHash, "saved native History bytes");
    } finally {
      await forceExit(first.app);
    }
    requireUnchangedHash(fixture.path, fixture.sha256, "authorized source fixture");

    const second = await launch(workspace);
    try {
      const dialog = second.page.getByTestId("recovery-dialog");
      await expect(dialog).toBeVisible();
      const entry = second.page.getByTestId("recovery-entry");
      await expect(entry).toHaveCount(1);
      await expect(entry).toHaveAttribute("data-recovery-action", "promote");
      await expect(entry).toHaveAttribute("data-recovery-reason", "newer-unsaved");
      expect(await dialog.textContent()).not.toContain(workspace.root);

      await entry.getByTestId("recovery-entry-restore").click();
      await expect(dialog).toHaveCount(0);
      await expect(second.page.getByTestId("document-tab")).toHaveCount(1);
      await expect(second.page.getByTestId("info-document-name")).toHaveText(
        path.basename(workspace.target),
      );
      await expect(second.page.getByTestId("info-properties-description")).toHaveValue(
        NATIVE_METADATA_DESCRIPTION,
      );
      await expect(second.page.getByTestId("info-document-history")).toHaveText(
        String(NATIVE_DRIVE_INITIAL_EVENTS + 1),
      );
      await expect(second.page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");

      await ensureHistoryGraph(second.page);
      await expect(second.page.getByTestId("history-event-count")).toContainText(
        `${String(NATIVE_DRIVE_INITIAL_EVENTS + 1)} recorded events`,
      );
      await expect(second.page.getByTestId("history-event")).toHaveCount(
        NATIVE_DRIVE_INITIAL_EVENTS + 1,
      );
      const restoredCurrent = second.page.locator(
        '[data-testid="history-event"][data-current="true"]',
      );
      await expect(restoredCurrent).toHaveCount(1);
      await expect(restoredCurrent.getByTestId("history-label")).toHaveText(
        "Set document properties",
      );
      const nativeCurrent = second.page.locator(
        '[data-testid="history-event"][data-event-id="snapgene:native:event:21"]',
      );
      await expect(nativeCurrent).toHaveCount(1);
      await expect(nativeCurrent.getByTestId("history-label")).toHaveText("insert");

      requireUnchangedHash(workspace.target, originalCopyHash, "saved native History bytes");
      requireUnchangedHash(fixture.path, fixture.sha256, "authorized source fixture");

      await second.page.keyboard.press("Control+s");
      await expect(second.page.getByTestId("status-message")).toContainText(
        "The save was rejected and no bytes were written",
      );
      await expect(second.page.getByTestId("status-message")).toContainText(
        "SnapGene .dna saving does not yet support History schema v2",
      );
      await expect(second.page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
      requireUnchangedHash(workspace.target, originalCopyHash, "saved native History bytes");
      requireUnchangedHash(fixture.path, fixture.sha256, "authorized source fixture");
    } finally {
      await forceExit(second.app);
    }
  } finally {
    removeWorkspace(workspace);
  }
  requireUnchangedHash(fixture.path, fixture.sha256, "authorized source fixture");
});

test("saves a native History document to an OpenGene project and reopens it in a fresh process", async () => {
  const fixture = nativeDriveFixtureForTest();
  if (fixture === null) {
    test.skip(
      true,
      `Native History project Save As requires ${NATIVE_DRIVE_MANIFEST_ENV} naming the authorized local drive fixture manifest.`,
    );
    return;
  }
  const workspace = createWorkspace(fixture.path, "native-history-copy.dna");
  const projectTarget = path.join(workspace.root, "native-history-project.sdna");
  const originalCopyHash = fileHash(workspace.target);
  if (originalCopyHash !== fixture.sha256) {
    throw new Error("disposable native History copy does not match the manifest hash");
  }
  try {
    const first = await launch(workspace);
    let before:
      | { readonly metadata: MetadataSnapshot; readonly history: NativeHistorySnapshot }
      | undefined;
    try {
      await expect(first.page.getByTestId("recovery-dialog")).toHaveCount(0);
      await openFile(first.page, first.app, workspace.target);
      await expect(first.page.getByTestId("status-message")).toContainText(
        "History loaded with limitations",
      );
      await assertNativeDriveDocumentInfo(first.page);
      const metadata = await readMetadataSnapshot(first.page);
      requireMetadataText(metadata, "info-properties-description");

      await assertNativeDriveHistory(first.page);
      before = { metadata, history: await readHistorySnapshot(first.page) };

      await setNextSavePath(first.app, projectTarget);
      await menuItem(first.page, "File", "Save As…");
      await expect.poll(() => existsSync(projectTarget)).toBe(true);
      await expect(first.page.getByTestId("status-document-save")).toContainText("Saved");
      await expect(first.page.getByTestId("info-document-dirty")).toHaveText("saved");
      expect(existsSync(journalPath(workspace))).toBe(false);
      expect(existsSync(`${projectTarget}${JOURNAL_SUFFIX}`)).toBe(false);
      requireUnchangedHash(fixture.path, fixture.sha256, "authorized native History source master");
      requireUnchangedHash(workspace.target, originalCopyHash, "disposable native History copy");
    } finally {
      await forceExit(first.app);
    }
    if (before === undefined) {
      throw new Error("Native History snapshot was not captured before Save As");
    }

    const projectHash = fileHash(projectTarget);
    const stored = savedProjectRecord(projectTarget);
    if (stored.history.documentId !== stored.document.documentId) {
      throw new Error("Saved project History identity does not match its document identity");
    }
    expect(stored.document.documentId.length).toBeGreaterThan(0);
    expect(stored.document.residues.length).toBe(768);
    expect(stored.history.events).toHaveLength(NATIVE_DRIVE_INITIAL_EVENTS);
    expect(stored.history.currentEventId).toBe("snapgene:native:event:21");
    expect(stored.history.currentStateId).toBe("snapgene:native:state:21");
    expect(snapshotCount(stored.history, "unavailable")).toBe(20);
    expect(snapshotCount(stored.history, "available")).toBe(2);
    const storedCurrent = stored.history.events.find(
      (event) => event.id === stored.history.currentEventId,
    );
    expect(storedCurrent?.operation.label).toBe("insert");
    requireUnchangedHash(workspace.target, originalCopyHash, "disposable native History copy");
    requireUnchangedHash(fixture.path, fixture.sha256, "authorized native History source master");

    const second = await launch(workspace);
    try {
      await expect(second.page.getByTestId("recovery-dialog")).toHaveCount(0);
      await openFile(second.page, second.app, projectTarget);
      await assertNativeDriveDocumentInfo(second.page);
      assertMetadataPreserved(before.metadata, await readMetadataSnapshot(second.page));

      await assertNativeDriveHistory(second.page);
      assertHistoryPreserved(before.history, await readHistorySnapshot(second.page));

      requireUnchangedHash(projectTarget, projectHash, "saved OpenGene project bytes");
      requireUnchangedHash(workspace.target, originalCopyHash, "disposable native History copy");
      requireUnchangedHash(fixture.path, fixture.sha256, "authorized native History source master");
    } finally {
      await forceExit(second.app);
    }
  } finally {
    removeWorkspace(workspace);
  }
  requireUnchangedHash(fixture.path, fixture.sha256, "authorized native History source master");
});
