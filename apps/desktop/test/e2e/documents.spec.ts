import { createHash } from "node:crypto";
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

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r3c1-documents-e2e";
const FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
// Hash-gated fixture: the test fails closed if the pinned bytes change.
const FIXTURE_SHA256 = "47e828fe1b68299de9eceff97873e5c470a14bb82c0a4b84509b37974bb00424";
const OPAQUE_HISTORY_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/history_annotated.dna",
);
const OPAQUE_HISTORY_PROVENANCE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/history_annotated.provenance.json",
);
const NO_HISTORY_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_circular.dna",
);
// Hash-gated fixture from the public fixture catalogue; the file fails closed if the bytes change.
const NO_HISTORY_FIXTURE_SHA256 =
  "634fdb3512ee125895ab6f44abd9a69f6e82ded4089ceb6069c469357efab1ba";
const JOURNAL_SUFFIX = ".sdna-journal";

function manifestSha256(manifestPath: string, digest: unknown, label: string): string {
  if (typeof digest !== "string" || digest.length !== 64) {
    throw new Error(`Expected a sha256 digest for ${label} in ${manifestPath}`);
  }
  return digest;
}

function provenanceSha256(manifestPath: string, fixtureName: string): string {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    readonly fixture?: unknown;
    readonly sha256?: unknown;
  };
  if (manifest.fixture !== fixtureName) {
    throw new Error(`Expected provenance for ${fixtureName} in ${manifestPath}`);
  }
  return manifestSha256(manifestPath, manifest.sha256, fixtureName);
}

const OPAQUE_HISTORY_FIXTURE_SHA256 = provenanceSha256(
  OPAQUE_HISTORY_PROVENANCE,
  "history_annotated.dna",
);

const BRIDGE_KEYS = [
  "initialTheme",
  "onThemeChanged",
  "reportThemeApplied",
  "onWindowCloseRequested",
  "confirmWindowClose",
  "getShellInfo",
  "copyText",
  "readClipboardText",
  "exportHistoryText",
  "printHistory",
  "createDocument",
  "openDocument",
  "openDroppedFile",
  "onOsOpenRequested",
  "reportOsOpenReady",
  "openOsFile",
  "inspectRecords",
  "openRecords",
  "registerRecoveredAncestor",
  "importFeatures",
  "createGelDocument",
  "saveGelDocument",
  "saveGelDocumentAs",
  "exportGelFragments",
  "saveDocument",
  "saveDocumentAs",
  "exportDocument",
  "writeFeatureExport",
  "writePrimerExport",
  "exportCrisprTsv",
  "autosaveDocument",
  "listRecoveryEntries",
  "restoreRecoveryEntry",
  "discardRecoveryEntry",
  "closeDocument",
  "setDocumentHybridization",
  "planBatchConversion",
  "runBatchConversion",
  "planBatchHistoryTrim",
  "saveSelectedBatchHistoryTrim",
  "listCollection",
  "addCurrentToCollection",
  "removeFromCollection",
  "openCollectionEntry",
  "listRecentFiles",
  "openRecentFile",
  "listPrimerLibrary",
  "addLibraryPrimer",
  "updateLibraryPrimer",
  "removeLibraryPrimer",
  "importPrimersFromDocument",
  "importPrimerLibraryCsv",
  "exportPrimerLibraryCsv",
  "importTrace",
  "exportEnzymeSets",
  "importEnzymeSets",
  "readLicenceInventory",
  "openExternal",
  "readSettings",
  "updateSettings",
  "platform",
  "updateNativeMenu",
  "onNativeMenuAction",
];

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly target: string;
}

function createWorkspace(fixture = FIXTURE): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r3c1-"));
  const target = path.join(root, "plasmid.dna");
  copyFileSync(fixture, target);
  return { root, userDataDir: path.join(root, "user-data"), target };
}

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
}

function fixtureHash(): string {
  return createHash("sha256").update(readFileSync(FIXTURE)).digest("hex");
}

function fileHash(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

function launchEnvironment(
  userDataDir: string | null,
  seamEnabled: boolean,
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  if (seamEnabled) {
    environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  }
  if (userDataDir !== null) {
    environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  }
  return environment;
}

async function launchDocumentsApp(
  workspace: Workspace,
  options: { readonly seam: boolean },
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace.userDataDir, options.seam),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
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

interface OpenResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly documentId: string;
  readonly formatId: string;
  readonly document: {
    readonly documentId: string;
    readonly revision: number;
    readonly name: string;
    readonly topology: string;
    readonly residues: string;
    readonly features: readonly { readonly name: string }[];
  };
  readonly history: unknown;
  readonly savedRevision: number | null;
  readonly recovered: boolean;
}

/** Edit through the renderer's own copy of the open document, bridge only. */
async function editInRenderer(page: Page, opened: OpenResult): Promise<OpenResult["document"]> {
  return page.evaluate(
    (source) => {
      const document = source as unknown as Record<string, unknown>;
      const features = document["features"] as Array<Record<string, unknown>>;
      const residues = document["residues"] as string;
      const topology = document["topology"] as string;
      const edited = {
        ...document,
        revision: (document["revision"] as number) + 1,
        name: `${document["name"] as string} edited`,
        residues: topology === "linear" ? `${residues}ACGT` : residues,
        features: features.map((feature, index) =>
          index === 0 ? { ...feature, name: "edited feature" } : feature,
        ),
      };
      return edited as unknown as OpenResult["document"];
    },
    opened.document as unknown as Record<string, unknown>,
  );
}

async function openSequenceView(page: Page): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "Sequence", exact: true })
    .click();
  await expect(
    page.locator('.ove-surface--active[data-panel="sequence"] .veRowView').first(),
  ).toBeVisible();
}

async function clickResidue(page: Page, offset = 80): Promise<void> {
  const line = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(offset, box.width - 4), box.y + box.height / 2);
}

test.beforeEach(() => {
  expect(fixtureHash()).toBe(FIXTURE_SHA256);
});

test("refuses to overwrite opaque History in a flat .dna file after an edit", async () => {
  const workspace = createWorkspace();
  const originalHash = fileHash(workspace.target);
  const journalPath = `${workspace.target}${JOURNAL_SUFFIX}`;
  const cleanCopy = path.join(workspace.root, "clean-opaque-copy.dna");
  const { app, page } = await launchDocumentsApp(workspace, { seam: true });
  try {
    await setNextOpenPath(app, workspace.target);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    // The parser's history-not-imported warning is visible before any edit.
    await expect(page.getByTestId("status-message")).toContainText(
      "flat .dna load path retains them as opaque metadata",
    );
    await expect(page.getByTestId("status-message")).toContainText(
      "does not import a History graph",
    );
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await expect(page.getByTestId("history-no-graph")).toContainText(
      "History packet is present but was not imported",
    );

    // Clean Save is a no-op and clean Save As to a new target is refused;
    // both leave the source bytes and journal state unchanged.
    await page.keyboard.press("Control+s");
    expect(fileHash(workspace.target)).toBe(originalHash);
    expect(existsSync(journalPath)).toBe(false);
    await setNextSavePath(app, cleanCopy);
    await page.keyboard.press("Control+Shift+s");
    await expect(page.getByTestId("status-message")).toContainText("no bytes were written");
    expect(existsSync(cleanCopy)).toBe(false);
    expect(fileHash(workspace.target)).toBe(originalHash);
    expect(existsSync(journalPath)).toBe(false);
    await expect(page.getByTestId("status-document-save")).toContainText("Saved");
    await expect(page.getByTestId("document-tab-dirty")).toHaveAttribute("data-dirty", "false");

    await openSequenceView(page);
    await clickResidue(page);
    await page.keyboard.press("Delete");
    await expect(page.getByTestId("status-document-save")).toContainText("Unsaved changes");
    await expect(page.getByTestId("document-tab-dirty")).toHaveAttribute("data-dirty", "true");
    await expect.poll(() => existsSync(journalPath)).toBe(true);

    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("status-message")).toContainText("no bytes were written");
    await expect(page.getByTestId("status-document-save")).toContainText("Unsaved changes");
    await expect(page.getByTestId("document-tab-dirty")).toHaveAttribute("data-dirty", "true");
    expect(fileHash(workspace.target)).toBe(originalHash);
    expect(existsSync(journalPath)).toBe(true);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("saves and reopens an annotated .dna file when History is genuinely absent", async () => {
  expect(createHash("sha256").update(readFileSync(NO_HISTORY_FIXTURE)).digest("hex")).toBe(
    NO_HISTORY_FIXTURE_SHA256,
  );
  const workspace = createWorkspace(NO_HISTORY_FIXTURE);
  const originalHash = fileHash(workspace.target);
  const { app, page } = await launchDocumentsApp(workspace, { seam: true });
  try {
    await setNextOpenPath(app, workspace.target);
    const opened = (await page.evaluate(() =>
      (
        window as unknown as { slapgene: { openDocument(): Promise<unknown> } }
      ).slapgene.openDocument(),
    )) as OpenResult;
    expect(opened.ok).toBe(true);
    expect(opened.formatId).toBe("snapgene-dna");
    expect(opened.recovered).toBe(false);
    expect(opened.history).toBeNull();
    expect(opened.document.residues.length).toBeGreaterThan(0);
    expect(opened.document.features.length).toBeGreaterThan(0);
    expect(JSON.stringify(opened)).not.toContain(workspace.root);
    const edited = await editInRenderer(page, opened);
    const saved = (await page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { saveDocument(payload: unknown): Promise<unknown> };
          }
        ).slapgene.saveDocument(payload),
      { documentId: opened.documentId, document: edited, history: opened.history },
    )) as { readonly ok: boolean; readonly revision?: number; readonly formatId?: string };

    expect(saved.ok).toBe(true);
    expect(saved.revision).toBe(1);
    expect(saved.formatId).toBe("snapgene-dna");
    expect(JSON.stringify(saved)).not.toContain(workspace.root);
    expect(fileHash(workspace.target)).not.toBe(originalHash);
    expect(existsSync(`${workspace.target}${JOURNAL_SUFFIX}`)).toBe(false);

    // An open session is focused on the next Open, so close it first: this test
    // round-trips the written bytes through the parser.
    const closed = (await page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { closeDocument(payload: unknown): Promise<unknown> };
          }
        ).slapgene.closeDocument(payload),
      { documentId: opened.documentId },
    )) as { readonly ok: boolean };
    expect(closed.ok).toBe(true);

    await setNextOpenPath(app, workspace.target);
    const reopened = (await page.evaluate(() =>
      (
        window as unknown as { slapgene: { openDocument(): Promise<unknown> } }
      ).slapgene.openDocument(),
    )) as OpenResult;
    expect(reopened.ok).toBe(true);
    expect(reopened.document.residues).toBe(edited.residues);
    expect(reopened.document.features.map((feature) => feature.name)).toEqual(
      edited.features.map((feature) => feature.name),
    );
    expect(reopened.history).toBeNull();
    expect(reopened.savedRevision).toBe(0);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("reports genuinely absent History when no packet is in the .dna file", async () => {
  const workspace = createWorkspace(NO_HISTORY_FIXTURE);
  const { app, page } = await launchDocumentsApp(workspace, { seam: true });
  try {
    await setNextOpenPath(app, workspace.target);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();

    await expect(page.getByTestId("history-no-graph")).toContainText(
      "No History graph is present for this document",
    );
    await expect(page.getByTestId("history-no-graph")).not.toContainText(
      "History packet is present",
    );
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("distinguishes retained opaque .dna History from genuinely absent History", async () => {
  expect(createHash("sha256").update(readFileSync(OPAQUE_HISTORY_FIXTURE)).digest("hex")).toBe(
    OPAQUE_HISTORY_FIXTURE_SHA256,
  );
  const workspace = createWorkspace(OPAQUE_HISTORY_FIXTURE);
  const { app, page } = await launchDocumentsApp(workspace, { seam: true });
  try {
    await setNextOpenPath(app, workspace.target);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();

    await expect(page.getByTestId("history-no-graph")).toContainText(
      "History packet is present but was not imported",
    );
    await expect(page.getByTestId("history-no-graph")).toContainText(
      "refuses saving this .dna file",
    );
    await expect(page.getByTestId("history-graph")).toHaveCount(0);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("hash-checks clean unchanged no-History Save and Save As", async () => {
  expect(createHash("sha256").update(readFileSync(NO_HISTORY_FIXTURE)).digest("hex")).toBe(
    NO_HISTORY_FIXTURE_SHA256,
  );
  const workspace = createWorkspace(NO_HISTORY_FIXTURE);
  const copy = path.join(workspace.root, "clean-no-history-copy.dna");
  const { app, page } = await launchDocumentsApp(workspace, { seam: true });
  try {
    await setNextOpenPath(app, workspace.target);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("status-message")).not.toContainText("History packet is present");
    await expect(page.getByTestId("status-document-save")).toContainText("Saved");

    await page.keyboard.press("Control+s");
    expect(fileHash(workspace.target)).toBe(NO_HISTORY_FIXTURE_SHA256);
    await expect(page.getByTestId("document-tab-dirty")).toHaveAttribute("data-dirty", "false");

    await setNextSavePath(app, copy);
    await page.keyboard.press("Control+Shift+s");
    await expect.poll(() => existsSync(copy)).toBe(true);
    expect(fileHash(copy)).toBe(NO_HISTORY_FIXTURE_SHA256);
    expect(fileHash(workspace.target)).toBe(NO_HISTORY_FIXTURE_SHA256);
    await expect(page.getByTestId("status-document-save")).toContainText("Saved");
    await expect(page.getByTestId("document-tab-dirty")).toHaveAttribute("data-dirty", "false");
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("restores an opaque History recovery journal and still refuses Save with visible status", async () => {
  const workspace = createWorkspace(OPAQUE_HISTORY_FIXTURE);
  const originalHash = fileHash(workspace.target);
  const journalPath = `${workspace.target}${JOURNAL_SUFFIX}`;
  const first = await launchDocumentsApp(workspace, { seam: true });
  try {
    await setNextOpenPath(first.app, workspace.target);
    await first.page.getByRole("button", { name: "Open File" }).click();
    await expect(first.page.getByTestId("document-tab")).toHaveCount(1);
    await openSequenceView(first.page);
    await clickResidue(first.page);
    await first.page.keyboard.press("Delete");
    await expect(first.page.getByTestId("status-document-save")).toContainText("Unsaved changes");
    await expect.poll(() => existsSync(journalPath)).toBe(true);
    expect(fileHash(workspace.target)).toBe(originalHash);
  } finally {
    await forceExit(first.app);
  }

  const second = await launchDocumentsApp(workspace, { seam: true });
  try {
    const dialog = second.page.getByTestId("recovery-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("recovery-entry")).toHaveCount(1);
    await expect(dialog.getByTestId("recovery-entry")).toHaveAttribute(
      "data-recovery-action",
      "promote",
    );
    await dialog.getByTestId("recovery-entry-restore").click();
    await expect(dialog).toHaveCount(0);
    await expect(second.page.getByTestId("document-tab")).toHaveCount(1);
    await expect(second.page.getByTestId("status-message")).toContainText(
      "flat .dna load path retains them as opaque metadata",
    );

    await second.page.keyboard.press("Control+s");
    await expect(second.page.getByTestId("status-message")).toContainText("no bytes were written");
    await expect(second.page.getByTestId("status-document-save")).toContainText("Unsaved changes");
    expect(fileHash(workspace.target)).toBe(originalHash);
    expect(existsSync(journalPath)).toBe(true);
  } finally {
    await forceExit(second.app);
    removeWorkspace(workspace);
  }
});

test("recovers unsaved work after a simulated crash and discards it on request", async () => {
  const workspace = createWorkspace();
  const originalHash = fileHash(workspace.target);
  const journalPath = `${workspace.target}${JOURNAL_SUFFIX}`;
  let editedRevision: number;

  const first = await launchDocumentsApp(workspace, { seam: true });
  try {
    await setNextOpenPath(first.app, workspace.target);
    const opened = (await first.page.evaluate(() =>
      (
        window as unknown as { slapgene: { openDocument(): Promise<unknown> } }
      ).slapgene.openDocument(),
    )) as OpenResult;
    expect(opened.ok).toBe(true);

    const edited = await editInRenderer(first.page, opened);
    editedRevision = edited.revision;
    const autosave = (await first.page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: {
              autosaveDocument(payload: unknown): Promise<unknown>;
            };
          }
        ).slapgene.autosaveDocument(payload),
      { documentId: opened.documentId, document: edited, history: opened.history },
    )) as { readonly ok: boolean; readonly journaled?: boolean; readonly revision?: number };
    expect(autosave.ok).toBe(true);
    expect(autosave.journaled).toBe(true);
    expect(autosave.revision).toBe(editedRevision);
    expect(fileHash(workspace.target)).toBe(originalHash);
    expect(existsSync(journalPath)).toBe(true);
  } finally {
    // Close without saving: the journal and the index must survive the restart.
    await forceExit(first.app);
  }

  const second = await launchDocumentsApp(workspace, { seam: true });
  try {
    const list = (await second.page.evaluate(() =>
      (
        window as unknown as {
          slapgene: { listRecoveryEntries(): Promise<unknown> };
        }
      ).slapgene.listRecoveryEntries(),
    )) as {
      readonly ok: boolean;
      readonly entries: readonly {
        readonly recoveryId: string;
        readonly documentName: string;
        readonly journalRevision: number;
        readonly savedRevision: number | null;
        readonly action: string;
        readonly reason: string;
      }[];
    };
    expect(list.ok).toBe(true);
    expect(list.entries).toHaveLength(1);
    expect(list.entries[0]).toMatchObject({
      documentName: expect.stringContaining("edited"),
      journalRevision: editedRevision,
      savedRevision: 0,
      action: "promote",
      reason: "newer-unsaved",
    });
    expect(JSON.stringify(list)).not.toContain(workspace.root);

    const entry = list.entries[0];
    if (entry === undefined) throw new Error("recovery entry missing");
    const restored = (await second.page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { restoreRecoveryEntry(payload: unknown): Promise<unknown> };
          }
        ).slapgene.restoreRecoveryEntry(payload),
      { recoveryId: entry.recoveryId },
    )) as OpenResult;
    expect(restored.ok).toBe(true);
    expect(restored.recovered).toBe(true);
    expect(restored.document.revision).toBe(editedRevision);
    expect(restored.document.name).toContain("edited");
    expect(fileHash(workspace.target)).toBe(originalHash);

    const discarded = (await second.page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { discardRecoveryEntry(payload: unknown): Promise<unknown> };
          }
        ).slapgene.discardRecoveryEntry(payload),
      { recoveryId: entry.recoveryId },
    )) as { readonly ok: boolean };
    expect(discarded.ok).toBe(true);
    expect(existsSync(journalPath)).toBe(false);

    const after = (await second.page.evaluate(() =>
      (
        window as unknown as {
          slapgene: { listRecoveryEntries(): Promise<unknown> };
        }
      ).slapgene.listRecoveryEntries(),
    )) as { readonly ok: boolean; readonly entries: readonly unknown[] };
    expect(after.ok).toBe(true);
    expect(after.entries).toEqual([]);
    expect(fileHash(workspace.target)).toBe(originalHash);
  } finally {
    await forceExit(second.app);
    removeWorkspace(workspace);
  }
});

test("refuses injected paths, malformed payloads and oversized documents without writing", async () => {
  const workspace = createWorkspace();
  const originalHash = fileHash(workspace.target);
  const { app, page } = await launchDocumentsApp(workspace, { seam: true });
  try {
    const boundary = await page.evaluate(() => {
      const scope = window as unknown as Record<string, unknown>;
      const bridge = (scope["slapgene"] as { readonly [key: string]: unknown } | undefined) ?? {};
      return {
        keys: Object.keys(bridge),
        seamType: typeof scope["__slapgeneTestSeam"],
        pathType: typeof scope["path"],
        fsType: typeof scope["fs"],
      };
    });
    expect(boundary).toEqual({
      keys: BRIDGE_KEYS,
      seamType: "undefined",
      pathType: "undefined",
      fsType: "undefined",
    });

    await setNextOpenPath(app, workspace.target);
    const opened = (await page.evaluate(() =>
      (
        window as unknown as { slapgene: { openDocument(): Promise<unknown> } }
      ).slapgene.openDocument(),
    )) as OpenResult;
    expect(opened.ok).toBe(true);

    const smuggled = (await page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { saveDocument(payload: unknown): Promise<unknown> };
          }
        ).slapgene.saveDocument(payload),
      {
        documentId: opened.documentId,
        document: opened.document,
        history: null,
        path: "/tmp/opengene-smuggled.dna",
      },
    )) as { readonly ok: boolean; readonly code?: string };
    expect(smuggled).toMatchObject({ ok: false, code: "invalid-payload" });

    const mismatched = (await page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { saveDocument(payload: unknown): Promise<unknown> };
          }
        ).slapgene.saveDocument(payload),
      {
        documentId: opened.documentId,
        document: { ...opened.document, documentId: "foreign-document" },
        history: null,
      },
    )) as { readonly ok: boolean; readonly code?: string };
    // The payload layer accepts the two distinct identities; the service still
    // refuses a canonical document id that does not belong to the session.
    expect(mismatched).toMatchObject({ ok: false, code: "document-id-mismatch" });

    const unknown = (await page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { closeDocument(payload: unknown): Promise<unknown> };
          }
        ).slapgene.closeDocument(payload),
      { documentId: "not-a-session" },
    )) as { readonly ok: boolean; readonly code?: string };
    expect(unknown).toMatchObject({ ok: false, code: "unknown-document" });

    const oversized = (await page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: { autosaveDocument(payload: unknown): Promise<unknown> };
          }
        ).slapgene.autosaveDocument(payload),
      {
        documentId: opened.documentId,
        document: {
          ...opened.document,
          revision: opened.document.revision + 1,
          residues: "A".repeat(1_000_001),
        },
        history: null,
      },
    )) as { readonly ok: boolean; readonly code?: string };
    expect(oversized).toMatchObject({ ok: false, code: "invalid-payload" });

    expect(fileHash(workspace.target)).toBe(originalHash);
    expect(existsSync(`${workspace.target}${JOURNAL_SUFFIX}`)).toBe(false);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("does not publish the test seam without its dedicated environment variable", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchDocumentsApp(workspace, { seam: false });
  try {
    const outcome = await app.evaluate(() => ({
      seamPresent:
        (globalThis as typeof globalThis & { __slapgeneTestSeam?: unknown }).__slapgeneTestSeam !==
        undefined,
    }));
    expect(outcome.seamPresent).toBe(false);
    const rendererOutcome = await page.evaluate(
      () =>
        (window as unknown as { __slapgeneTestSeam?: unknown }).__slapgeneTestSeam === undefined,
    );
    expect(rendererOutcome).toBe(true);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});
