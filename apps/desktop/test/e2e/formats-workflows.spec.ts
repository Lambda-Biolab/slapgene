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
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r6b2-formats-e2e";
const EMBL_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/joined_features.embl",
);

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r6b2-"));
  return { root, userDataDir: path.join(root, "user-data") };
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
    readonly molecule: string;
    readonly topology: string;
    readonly residues: string;
    readonly metadata: Record<string, unknown>;
    readonly features: readonly {
      readonly name: string;
      readonly type: string;
      readonly location: {
        readonly kind: string;
        readonly segments: readonly { readonly start: number; readonly end: number }[];
      };
    }[];
  };
  readonly history: unknown;
  readonly savedRevision: number | null;
  readonly recovered: boolean;
  readonly diagnostics: readonly unknown[];
}

interface Refusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly diagnostics: readonly { readonly code: string; readonly message: string }[];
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

interface ExportResult {
  readonly ok: true;
  readonly formatId: string;
  readonly diagnostics: readonly { readonly code: string }[];
  readonly capabilities: {
    readonly preserves: readonly string[];
    readonly omissions: readonly { readonly feature: string }[];
  };
}

async function bridgeExport(
  page: Page,
  payload: Record<string, unknown>,
): Promise<ExportResult | Refusal> {
  return page.evaluate(
    (request) =>
      (
        window as unknown as {
          slapgene: { exportDocument(value: unknown): Promise<unknown> };
        }
      ).slapgene.exportDocument(request),
    payload,
  ) as Promise<ExportResult | Refusal>;
}

interface PlanResult {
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

interface RunResult {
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

async function bridgePlan(
  page: Page,
  payload: Record<string, unknown>,
): Promise<PlanResult | Refusal> {
  return page.evaluate(
    (request) =>
      (
        window as unknown as {
          slapgene: { planBatchConversion(value: unknown): Promise<unknown> };
        }
      ).slapgene.planBatchConversion(request),
    payload,
  ) as Promise<PlanResult | Refusal>;
}

async function bridgeRun(page: Page, batchId: string): Promise<RunResult | Refusal> {
  return page.evaluate(
    (payload) =>
      (
        window as unknown as {
          slapgene: { runBatchConversion(value: unknown): Promise<unknown> };
        }
      ).slapgene.runBatchConversion(payload),
    { batchId },
  ) as Promise<RunResult | Refusal>;
}

test("imports single-record FASTA, refuses multi-record FASTA, and round-trips FASTA bytes", async () => {
  const workspace = createWorkspace();
  const single = path.join(workspace.root, "single.fasta");
  const multi = path.join(workspace.root, "multi.fasta");
  writeFileSync(single, ">single example DNA\nACGTACGTACGTACGT\n");
  writeFileSync(multi, ">first\nACGT\n>second\nTTTT\n");
  const { app, page } = await launch(workspace);
  try {
    await setNextOpenPath(app, single);
    const opened = await bridgeOpen(page);
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.message);
    expect(opened.formatId).toBe("fasta");
    expect(opened.document.residues).toBe("ACGTACGTACGTACGT");

    await setNextOpenPath(app, multi);
    const refused = await bridgeOpen(page);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("multiple-records");
    expect(refused.message).toContain("one document per file");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "codec.fasta.multiple-records",
    );

    const exportedPath = path.join(workspace.root, "roundtrip.fasta");
    await setNextSavePath(app, exportedPath);
    const exported = await bridgeExport(page, {
      documentId: opened.documentId,
      document: opened.document,
      history: opened.history,
      formatId: "fasta",
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.capabilities.omissions.map((entry) => entry.feature)).toEqual(
      expect.arrayContaining(["history", "primer-ids", "methylation", "edit-markers"]),
    );

    const written = readFileSync(exportedPath, "utf8");
    const writtenLines = written.trimEnd().split("\n");
    expect(writtenLines[0]?.startsWith(">")).toBe(true);
    expect(writtenLines.slice(1).join("")).toBe(opened.document.residues);

    await setNextOpenPath(app, exportedPath);
    const reopened = await bridgeOpen(page);
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.formatId).toBe("fasta");
    expect(reopened.document.residues).toBe(opened.document.residues);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("imports EMBL joins and wraps, then round-trips EMBL and GenBank from the parsed bytes", async () => {
  const workspace = createWorkspace();
  const source = path.join(workspace.root, "joined.embl");
  copyFileSync(EMBL_FIXTURE, source);
  const { app, page } = await launch(workspace);
  try {
    await setNextOpenPath(app, source);
    const opened = await bridgeOpen(page);
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.message);
    expect(opened.formatId).toBe("embl");
    const kinds = opened.document.features.map((feature) => feature.location.kind);
    expect(kinds).toEqual(expect.arrayContaining(["joined", "circular-wrap"]));

    for (const [formatId, extension] of [
      ["embl", ".embl"],
      ["genbank", ".gb"],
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

      const text = readFileSync(exportedPath, "utf8");
      expect(text.startsWith(formatId === "embl" ? "ID   " : "LOCUS")).toBe(true);
      expect(text.replace(/[^A-Za-z]/gu, "").toUpperCase()).toContain(opened.document.residues);

      await setNextOpenPath(app, exportedPath);
      const reopened = await bridgeOpen(page);
      expect(reopened.ok).toBe(true);
      if (!reopened.ok) continue;
      expect(reopened.formatId).toBe(formatId);
      expect(reopened.document.residues).toBe(opened.document.residues);
      if (formatId === "embl") {
        expect(reopened.document.features.map((feature) => feature.location.kind)).toEqual(kinds);
      }
    }
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("refuses FASTQ quality mismatches on import and on an edited save, then round-trips aligned FASTQ", async () => {
  const workspace = createWorkspace();
  const bad = path.join(workspace.root, "bad.fastq");
  const good = path.join(workspace.root, "reads.fastq");
  writeFileSync(bad, "@r1\nACGT\n+\n!!!!!\n");
  writeFileSync(good, "@r1 sample\nACGTACGT\n+\nIIIIIIII\n");
  const { app, page } = await launch(workspace);
  try {
    await setNextOpenPath(app, bad);
    const refused = await bridgeOpen(page);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "codec.fastq.quality-length-mismatch",
    );

    await setNextOpenPath(app, good);
    const opened = await bridgeOpen(page);
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.message);
    expect(opened.formatId).toBe("fastq");

    const mismatchPath = path.join(workspace.root, "mismatched.fastq");
    await setNextSavePath(app, mismatchPath);
    const edited = {
      ...opened.document,
      revision: opened.document.revision + 1,
      residues: opened.document.residues.slice(0, 6),
    };
    const refusedSave = await bridgeExport(page, {
      documentId: opened.documentId,
      document: edited,
      history: opened.history,
      formatId: "fastq",
    });
    expect(refusedSave.ok).toBe(false);
    if (refusedSave.ok) return;
    expect(refusedSave.code).toBe("export-failed");
    expect(refusedSave.diagnostics.map((entry) => entry.code)).toContain(
      "codec.fastq.quality-length-mismatch",
    );
    expect(existsSync(mismatchPath)).toBe(false);

    const exportedPath = path.join(workspace.root, "roundtrip.fastq");
    await setNextSavePath(app, exportedPath);
    const exported = await bridgeExport(page, {
      documentId: opened.documentId,
      document: opened.document,
      history: opened.history,
      formatId: "fastq",
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.capabilities.omissions.map((entry) => entry.feature)).toEqual(
      expect.arrayContaining(["history", "primer-ids", "methylation", "edit-markers"]),
    );

    const written = readFileSync(exportedPath, "utf8");
    const lines = written.trimEnd().split("\n");
    expect(lines[0]?.startsWith("@")).toBe(true);
    expect(lines[1]).toBe(opened.document.residues);
    expect(lines[3]).toBe("IIIIIIII");
    expect(statSync(exportedPath).size).toBeGreaterThan(0);

    await setNextOpenPath(app, exportedPath);
    const reopened = await bridgeOpen(page);
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.formatId).toBe("fastq");
    expect(reopened.document.residues).toBe(opened.document.residues);
    const reopenedFastq = reopened.document.metadata["fastq"] as
      | { readonly quality?: string }
      | undefined;
    expect(reopenedFastq?.quality).toBe("IIIIIIII");
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

/** Export both FASTA sources into one project container through the real path. */
async function exportSourcesIntoProject(
  app: ElectronApplication,
  page: Page,
  folder: string,
  projectPath: string,
): Promise<void> {
  for (const sourceName of ["alpha.fasta", "beta.fa"]) {
    await setNextOpenPath(app, path.join(folder, sourceName));
    const opened = await bridgeOpen(page);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    await setNextSavePath(app, projectPath);
    const exported = await bridgeExport(page, {
      documentId: opened.documentId,
      document: opened.document,
      history: opened.history,
      formatId: "opengene-project",
    });
    expect(exported.ok).toBe(true);
  }
}

/** Open each converted target and collect its residues, in entry order. */
async function convertedResidues(
  app: ElectronApplication,
  page: Page,
  folder: string,
  entries: readonly { readonly targetName: string }[],
): Promise<string[]> {
  const residues: string[] = [];
  for (const entry of entries) {
    const targetPath = path.join(folder, entry.targetName);
    expect(statSync(targetPath).size).toBeGreaterThan(0);
    await setNextOpenPath(app, targetPath);
    const converted = await bridgeOpen(page);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return residues;
    expect(converted.formatId).toBe("genbank");
    residues.push(converted.document.residues);
  }
  return residues;
}

test("batch converts FASTA to .dna and expands a multi-document .sdna source per document", async () => {
  const workspace = createWorkspace();
  const folder = path.join(workspace.root, "batch");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "alpha.fasta"), ">alpha\nACGTACGTACGT\n");
  writeFileSync(path.join(folder, "beta.fa"), ">beta\nTTTTGGGGCCCC\n");

  const { app, page } = await launch(workspace);
  try {
    await setNextDirectoryPath(app, folder);
    const plan = await bridgePlan(page, {
      sourceFormatId: "fasta",
      targetFormatId: "snapgene-dna",
      collisionPolicy: "suffix",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.summary).toEqual({ total: 2, convert: 2, skip: 0, blocked: 0 });
    expect(plan.entries.map((entry) => entry.targetName)).toEqual(["alpha.dna", "beta.dna"]);
    expect(existsSync(path.join(folder, "alpha.dna"))).toBe(false);

    const run = await bridgeRun(page, plan.batchId);
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 2, converted: 2, skipped: 0, failed: 0 });

    for (const [name, residues] of [
      ["alpha.dna", "ACGTACGTACGT"],
      ["beta.dna", "TTTTGGGGCCCC"],
    ] as const) {
      const targetPath = path.join(folder, name);
      expect(statSync(targetPath).size).toBeGreaterThan(0);
      await setNextOpenPath(app, targetPath);
      const converted = await bridgeOpen(page);
      expect(converted.ok).toBe(true);
      if (!converted.ok) return;
      expect(converted.formatId).toBe("snapgene-dna");
      expect(converted.document.residues).toBe(residues);
    }

    // Build a two-document project through the real export path, then convert
    // it one document at a time. The first record must not hide the second.
    const projectPath = path.join(folder, "multi.sdna");
    await exportSourcesIntoProject(app, page, folder, projectPath);

    await setNextDirectoryPath(app, folder);
    const projectPlan = await bridgePlan(page, {
      sourceFormatId: "opengene-project",
      targetFormatId: "genbank",
      collisionPolicy: "suffix",
    });
    expect(projectPlan.ok).toBe(true);
    if (!projectPlan.ok) return;
    expect(projectPlan.entries).toHaveLength(2);
    expect(projectPlan.entries.map((entry) => entry.targetName)).toEqual([
      "multi (1).gb",
      "multi (2).gb",
    ]);

    const projectRun = await bridgeRun(page, projectPlan.batchId);
    expect(projectRun.ok).toBe(true);
    if (!projectRun.ok) return;
    expect(projectRun.summary).toEqual({
      total: 2,
      converted: 2,
      skipped: 0,
      failed: 0,
    });
    expect(await convertedResidues(app, page, folder, projectRun.entries)).toEqual([
      "ACGTACGTACGT",
      "TTTTGGGGCCCC",
    ]);
    expect(readdirSync(folder).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});
