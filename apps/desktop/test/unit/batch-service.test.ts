import { readFileSync } from "node:fs";

import type { HistoryGraph, MoleculeDocument, Timestamp } from "@slapgene/core";
import { DocumentAuthority, gelDocumentFromDraft, SCHEMA_VERSION } from "@slapgene/core";
import {
  createDocumentRepository,
  createProjectFile,
  parseFasta,
  parseGenbank,
  parseSnapGeneDna,
  RECOVERY_TEMPORARY_SUFFIX,
  readProjectFile,
  writeProjectFile,
  type ProjectFile,
} from "@slapgene/formats";
import { describe, expect, it } from "vitest";

import {
  DOCUMENT_FORMAT_IDS,
  type BatchPlanResponse,
  type HistoryTrimPlanSuccess,
} from "../../src/shared/ipc";
import { bindingForBytes } from "../../src/main/durable-export";
import {
  BATCH_LIMITS,
  createBatchService,
  type BatchClockPort,
  type BatchDirectoryPort,
  type BatchFilePort,
  type BatchIdPort,
  type BatchService,
} from "../../src/main/batch-service";

const NOW = "2026-01-02T03:04:05.000Z" as Timestamp;
const FIXTURE_URL = new URL(
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
  import.meta.url,
);
const FIXTURE_BYTES = new Uint8Array(readFileSync(FIXTURE_URL));
const GENBANK_FIXTURE_URL = new URL(
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
  import.meta.url,
);
const GENBANK_FIXTURE_BYTES = new Uint8Array(readFileSync(GENBANK_FIXTURE_URL));
const FOLDER = "/virtual/batch";

function parentOf(targetPath: string): string {
  const slash = targetPath.lastIndexOf("/");
  return slash <= 0 ? "/" : targetPath.slice(0, slash);
}

function nameOf(targetPath: string): string {
  return targetPath.slice(targetPath.lastIndexOf("/") + 1);
}

class FakeFiles implements BatchFilePort {
  readonly files = new Map<string, Uint8Array>();
  readonly writes: string[] = [];
  readonly renames: Array<readonly [string, string]> = [];
  readonly links: Array<readonly [string, string]> = [];
  onFsyncDirectory: ((directory: string) => void) | null = null;
  failWrites = false;
  failRename = false;
  failFsyncFile = false;
  failListing = false;

  listFiles(directory: string): readonly string[] {
    if (this.failListing) throw new Error(`EACCES: ${directory}`);
    return [...this.files.keys()]
      .filter((path) => parentOf(path) === directory)
      .map(nameOf)
      .sort();
  }

  readFile(targetPath: string): Uint8Array {
    const bytes = this.files.get(targetPath);
    if (bytes === undefined) throw new Error(`ENOENT: ${targetPath}`);
    return new Uint8Array(bytes);
  }

  captureFile(targetPath: string) {
    const bytes = this.files.get(targetPath);
    if (bytes === undefined) return { status: "missing" as const };
    return {
      status: "captured" as const,
      bytes: new Uint8Array(bytes),
      binding: bindingForBytes(targetPath, `id:${targetPath}`, bytes),
    };
  }

  observeTarget(targetPath: string) {
    const bytes = this.files.get(targetPath);
    if (bytes === undefined) return { status: "absent" as const, canonicalPath: targetPath };
    return {
      status: "present" as const,
      binding: bindingForBytes(targetPath, `id:${targetPath}`, bytes),
    };
  }

  link(from: string, to: string): void {
    if (this.files.has(to)) {
      const error = new Error(`EEXIST: ${to}`);
      (error as Error & { code?: string }).code = "EEXIST";
      throw error;
    }
    const bytes = this.files.get(from);
    if (bytes === undefined) throw new Error(`link source missing: ${from}`);
    this.links.push([from, to]);
    this.files.set(to, new Uint8Array(bytes));
  }

  statSize(targetPath: string): number | null {
    return this.files.get(targetPath)?.byteLength ?? null;
  }

  writeFile(targetPath: string, bytes: Uint8Array): void {
    if (this.failWrites) throw new Error(`EACCES: ${targetPath}`);
    this.writes.push(targetPath);
    this.files.set(targetPath, new Uint8Array(bytes));
  }

  fsyncFile(targetPath: string): void {
    if (this.failFsyncFile) throw new Error(`EIO: fsync ${targetPath}`);
  }

  fsyncDirectory(directory: string): void {
    if (this.onFsyncDirectory !== null) this.onFsyncDirectory(directory);
  }

  rename(from: string, to: string): void {
    if (this.failRename) throw new Error(`EXDEV: ${from}`);
    const bytes = this.files.get(from);
    if (bytes === undefined) throw new Error(`missing rename source: ${from}`);
    this.renames.push([from, to]);
    this.files.set(to, bytes);
    this.files.delete(from);
  }

  remove(targetPath: string): void {
    this.files.delete(targetPath);
  }

  seed(targetPath: string, bytes: Uint8Array): void {
    this.files.set(targetPath, new Uint8Array(bytes));
  }

  temporaryFiles(): string[] {
    return [...this.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX));
  }
}

class FakeDirectories implements BatchDirectoryPort {
  readonly queue: Array<string | null> = [];
  async pickDirectory(): Promise<string | null> {
    return this.queue.shift() ?? null;
  }
}

class FakeIds implements BatchIdPort {
  private counter = 0;
  batchId(): string {
    return `batch-${String(++this.counter)}`;
  }
  writeToken(): string {
    return `write${String(++this.counter)}`;
  }
  documentId(): string {
    return `doc-${String(++this.counter)}`;
  }
}

interface Harness {
  readonly service: BatchService;
  readonly files: FakeFiles;
  readonly directories: FakeDirectories;
  readonly openTargets: Set<string>;
}

function harness(): Harness {
  const files = new FakeFiles();
  const directories = new FakeDirectories();
  const openTargets = new Set<string>();
  const clock: BatchClockPort = { now: () => NOW };
  return {
    service: createBatchService({
      files,
      dialogs: directories,
      clock,
      ids: new FakeIds(),
      createRepository: createDocumentRepository,
      isTargetOpen: (targetPath) => openTargets.has(targetPath),
    }),
    files,
    directories,
    openTargets,
  };
}

function planFor(
  test: Harness,
  collisionPolicy: "suffix" | "skip" | "fail" = "suffix",
): Promise<BatchPlanResponse> {
  test.directories.queue.push(FOLDER);
  return test.service.plan({
    sourceFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
    collisionPolicy,
  });
}

describe("batch conversion planning", () => {
  it("lists matching sources and writes nothing during the dry run", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    test.files.seed(`${FOLDER}/beta.dna`, FIXTURE_BYTES);
    test.files.seed(`${FOLDER}/notes.txt`, new Uint8Array([1]));

    const plan = await planFor(test);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.entries.map((entry) => entry.sourceName)).toEqual(["alpha.dna", "beta.dna"]);
    expect(plan.entries.map((entry) => entry.targetName)).toEqual(["alpha.gb", "beta.gb"]);
    expect(plan.entries.every((entry) => entry.action === "convert")).toBe(true);
    expect(plan.summary).toEqual({ total: 2, convert: 2, skip: 0, blocked: 0 });
    expect(test.files.writes).toEqual([]);
    expect(JSON.stringify(plan)).not.toContain(FOLDER);
  });

  it("resolves collisions deterministically with a numeric suffix", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    test.files.seed(`${FOLDER}/alpha.gb`, new TextEncoder().encode("keep me"));
    const plan = await planFor(test, "suffix");
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.entries[0]).toMatchObject({
      sourceName: "alpha.dna",
      targetName: "alpha (1).gb",
      action: "convert",
    });
    expect(plan.entries[0]?.diagnostics).toEqual([]);
  });

  it("marks collisions as skipped or blocked according to policy", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    test.files.seed(`${FOLDER}/alpha.gb`, new TextEncoder().encode("keep me"));

    const skipped = await planFor(test, "skip");
    expect(skipped.ok).toBe(true);
    if (!skipped.ok) return;
    expect(skipped.entries[0]?.action).toBe("skip");
    expect(skipped.entries[0]?.diagnostics[0]?.code).toBe("batch.collision");

    test.directories.queue.push(FOLDER);
    const blocked = await test.service.plan({
      sourceFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
      collisionPolicy: "fail",
    });
    expect(blocked.ok).toBe(true);
    if (!blocked.ok) return;
    expect(blocked.entries[0]?.action).toBe("blocked");
    expect(blocked.entries[0]?.diagnostics[0]?.severity).toBe("error");
  });

  it("refuses a cancelled folder dialog", async () => {
    const test = harness();
    test.directories.queue.push(null);
    const cancelled = await test.service.plan({
      sourceFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
      collisionPolicy: "suffix",
    });
    expect(cancelled).toMatchObject({ ok: false, code: "cancelled" });
  });

  it("bounds the number of planned files", async () => {
    const test = harness();
    for (let index = 0; index <= BATCH_LIMITS.maxEntries; index += 1) {
      test.files.seed(`${FOLDER}/f${String(index)}.dna`, FIXTURE_BYTES);
    }
    const plan = await planFor(test);
    expect(plan).toMatchObject({ ok: false, code: "batch-failed" });
  });
});

describe("batch conversion execution", () => {
  it("converts the planned files and re-parses the written GenBank bytes", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    const plan = await planFor(test);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 1, converted: 1, skipped: 0, failed: 0 });

    const output = test.files.files.get(`${FOLDER}/alpha.gb`);
    expect(output).toBeDefined();
    const parsed = parseGenbank(new TextDecoder().decode(output), {
      documentId: "check",
      revision: 0,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const source = parseSnapGeneDna(FIXTURE_BYTES, {
      documentId: "source",
      revision: 0,
    });
    expect(source.ok).toBe(true);
    if (!source.ok) return;
    expect(parsed.value.residues).toBe(source.value.residues);
    expect(parsed.value.features.map((feature) => feature.name)).toEqual(
      source.value.features.map((feature) => feature.name),
    );
    expect(test.files.temporaryFiles()).toEqual([]);
  });

  it("converts GenBank sources and re-parses the written .dna bytes", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.gb`, GENBANK_FIXTURE_BYTES);
    test.directories.queue.push(FOLDER);
    const plan = await test.service.plan({
      sourceFormatId: DOCUMENT_FORMAT_IDS.genbank,
      targetFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      collisionPolicy: "suffix",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.entries).toMatchObject([
      { sourceName: "alpha.gb", targetName: "alpha.dna", action: "convert" },
    ]);

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 1, converted: 1, skipped: 0, failed: 0 });

    const output = test.files.files.get(`${FOLDER}/alpha.dna`);
    expect(output).toBeDefined();
    const parsed = parseSnapGeneDna(output ?? new Uint8Array(), {
      documentId: "check",
      revision: 0,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const source = parseGenbank(new TextDecoder().decode(GENBANK_FIXTURE_BYTES), {
      documentId: "source",
      revision: 0,
    });
    expect(source.ok).toBe(true);
    if (!source.ok) return;
    expect(parsed.value.residues).toBe(source.value.residues);
    expect(parsed.value.features.map((feature) => feature.name)).toEqual(
      source.value.features.map((feature) => feature.name),
    );
    expect(test.files.temporaryFiles()).toEqual([]);
  });

  it("keeps converting after one file fails and reports typed diagnostics", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    test.files.seed(`${FOLDER}/broken.dna`, new TextEncoder().encode("not a dna file"));
    const plan = await planFor(test);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 2, converted: 1, skipped: 0, failed: 1 });
    expect(run.entries.find((entry) => entry.sourceName === "alpha.dna")?.outcome).toBe(
      "converted",
    );
    const failed = run.entries.find((entry) => entry.sourceName === "broken.dna");
    expect(failed?.outcome).toBe("failed");
    expect(failed?.diagnostics.length).toBeGreaterThan(0);
    expect(test.files.files.has(`${FOLDER}/broken.gb`)).toBe(false);
    expect(test.files.files.has(`${FOLDER}/alpha.gb`)).toBe(true);
    expect(test.files.temporaryFiles()).toEqual([]);
  });

  it("skips or blocks existing outputs without touching them", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    test.files.seed(`${FOLDER}/alpha.gb`, new TextEncoder().encode("keep me"));
    const plan = await planFor(test, "skip");
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 1, converted: 0, skipped: 1, failed: 0 });
    expect(new TextDecoder().decode(test.files.files.get(`${FOLDER}/alpha.gb`))).toBe("keep me");
  });

  it("fails a missing source instead of writing an empty output", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    const plan = await planFor(test);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    test.files.files.delete(`${FOLDER}/alpha.dna`);

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.entries[0]?.outcome).toBe("failed");
    expect(run.entries[0]?.diagnostics[0]?.code).toBe("batch.missing-file");
    expect(test.files.files.has(`${FOLDER}/alpha.gb`)).toBe(false);
  });

  it("leaves the previous target intact when the atomic write fails", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    test.files.seed(`${FOLDER}/alpha.gb`, new TextEncoder().encode("keep me"));
    const plan = await planFor(test, "suffix");
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    test.files.failWrites = true;

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.entries[0]?.outcome).toBe("failed");
    expect(new TextDecoder().decode(test.files.files.get(`${FOLDER}/alpha.gb`))).toBe("keep me");
    expect(test.files.files.has(`${FOLDER}/alpha (1).gb`)).toBe(false);
    expect(test.files.temporaryFiles()).toEqual([]);
  });

  it("refuses a target that appears after the plan instead of overwriting it", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    const plan = await planFor(test);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    // The target did not exist when the plan was made; another writer creates
    // it before the user confirms. The run must report the new collision and
    // leave that unrelated file untouched.
    test.files.seed(`${FOLDER}/alpha.gb`, new TextEncoder().encode("appeared later"));

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.entries[0]?.outcome).toBe("failed");
    expect(run.entries[0]?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "batch.collision", severity: "error" }),
      ]),
    );
    expect(new TextDecoder().decode(test.files.files.get(`${FOLDER}/alpha.gb`))).toBe(
      "appeared later",
    );
    expect(test.files.temporaryFiles()).toEqual([]);
  });

  it("refuses an unknown or already consumed batch id", async () => {
    const test = harness();
    expect(await test.service.run({ batchId: "missing" })).toMatchObject({
      ok: false,
      code: "unknown-batch",
    });

    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    const plan = await planFor(test);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect((await test.service.run({ batchId: plan.batchId })).ok).toBe(true);
    expect(await test.service.run({ batchId: plan.batchId })).toMatchObject({
      ok: false,
      code: "unknown-batch",
    });
  });

  it("reports an unreadable source folder as a typed refusal", async () => {
    const test = harness();
    test.files.failListing = true;
    const plan = await planFor(test);
    expect(plan).toMatchObject({ ok: false, code: "batch-failed" });
    expect(JSON.stringify(plan)).not.toContain(FOLDER);
  });
});

async function projectBytes(
  documents: readonly MoleculeDocument[],
  histories: ReadonlyMap<string, HistoryGraph> = new Map(),
): Promise<Uint8Array> {
  let bytes: Uint8Array | null = null;
  const repository = createDocumentRepository({
    formatId: "opengene-project",
    store: {
      read: () => bytes,
      write: (next: Uint8Array): void => {
        bytes = next;
      },
    },
    now: () => NOW,
    projectId: "batch-project",
  });
  for (const document of documents) {
    const saved = await repository.save({
      schemaVersion: SCHEMA_VERSION,
      baseRevision: document.revision,
      document,
      history: histories.get(document.documentId) ?? null,
    });
    if (saved.status !== "saved") {
      throw new Error(saved.diagnostics[0]?.message ?? "project fixture save failed");
    }
  }
  if (bytes === null) throw new Error("project fixture produced no bytes");
  return bytes;
}

function fastaDocument(id: string, residues: string): MoleculeDocument {
  const parsed = parseFasta(`>${id}\n${residues}\n`, {
    documentId: id,
    revision: 0,
  });
  if (!parsed.ok) throw new Error(parsed.diagnostics[0]?.message ?? "FASTA fixture failed");
  return parsed.value;
}

function historyProjectDocument(id: string): { document: MoleculeDocument; history: HistoryGraph } {
  const document = fastaDocument(id, "ACGTACGT");
  let idCounter = 0;
  const created = DocumentAuthority.create([{ document }], {
    authorityId: `authority-${id}`,
    author: "batch-test",
    now: () => NOW,
    idFactory: (prefix) => `${prefix}-${id}-${String(++idCounter)}`,
  });
  if (!created.ok) throw new Error("test authority refused its valid project document");
  for (let index = 0; index < 3; index += 1) {
    const current = created.value.getDocument(document.documentId);
    if (current === null) throw new Error("test authority lost its project document");
    const result = created.value.execute({
      schemaVersion: SCHEMA_VERSION,
      commandId: `cmd-${String(index)}`,
      documentId: current.documentId,
      surfaceId: "batch-test",
      transactionId: `tx-${String(index)}`,
      baseRevision: current.revision,
      scope: "mutation",
      operation: {
        kind: "insert",
        at: { kind: "caret", start: current.residues.length, end: current.residues.length },
        residues: "A",
      },
    });
    if (result.status !== "accepted") {
      throw new Error(`test authority refused its History mutation: ${JSON.stringify(result)}`);
    }
  }
  const finalDocument = created.value.getDocument(document.documentId);
  const history = created.value.getHistory(document.documentId);
  if (finalDocument === null || history === null) throw new Error("test History was not created");
  return { document: finalDocument, history };
}

function requireHistoryTrimPlan(
  response: Awaited<ReturnType<BatchService["planHistoryTrim"]>>,
): HistoryTrimPlanSuccess {
  if (!response.ok) throw new Error(response.message);
  return response;
}

function requireProject(bytes: Uint8Array | undefined): ProjectFile {
  if (bytes === undefined) throw new Error("project bytes are missing");
  const parsed = readProjectFile(bytes);
  if (!parsed.ok) throw new Error(parsed.diagnostics.map((entry) => entry.code).join(", "));
  return parsed.value;
}

describe("batch conversion across text formats and projects", () => {
  it("converts a FASTA source to .dna and re-parses the written residues", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.fasta`, new TextEncoder().encode(">alpha\nACGTACGTACGT\n"));
    test.directories.queue.push(FOLDER);
    const plan = await test.service.plan({
      sourceFormatId: DOCUMENT_FORMAT_IDS.fasta,
      targetFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      collisionPolicy: "suffix",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.entries).toMatchObject([
      { sourceName: "alpha.fasta", targetName: "alpha.dna", action: "convert" },
    ]);

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 1, converted: 1, skipped: 0, failed: 0 });

    const output = test.files.files.get(`${FOLDER}/alpha.dna`);
    expect(output).toBeDefined();
    const parsed = parseSnapGeneDna(output ?? new Uint8Array(), {
      documentId: "check",
      revision: 0,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.residues).toBe("ACGTACGTACGT");
    expect(test.files.temporaryFiles()).toEqual([]);
  });

  it("converts a .sdna source one document at a time instead of keeping only the first", async () => {
    const test = harness();
    const project = await projectBytes([
      fastaDocument("p1", "ACGTACGT"),
      fastaDocument("p2", "TTTTGGGG"),
    ]);
    test.files.seed(`${FOLDER}/batch.sdna`, project);
    test.directories.queue.push(FOLDER);
    const plan = await test.service.plan({
      sourceFormatId: DOCUMENT_FORMAT_IDS.opengeneProject,
      targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
      collisionPolicy: "suffix",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.entries).toMatchObject([
      {
        sourceName: "batch.sdna #1",
        targetName: "batch (1).gb",
        action: "convert",
      },
      {
        sourceName: "batch.sdna #2",
        targetName: "batch (2).gb",
        action: "convert",
      },
    ]);
    expect(JSON.stringify(plan)).not.toContain(FOLDER);

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 2, converted: 2, skipped: 0, failed: 0 });
    expect(JSON.stringify(run)).not.toContain(FOLDER);

    const first = parseGenbank(
      new TextDecoder().decode(test.files.files.get(`${FOLDER}/batch (1).gb`)),
      { documentId: "check-1", revision: 0 },
    );
    const second = parseGenbank(
      new TextDecoder().decode(test.files.files.get(`${FOLDER}/batch (2).gb`)),
      { documentId: "check-2", revision: 0 },
    );
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.value.residues).toBe("ACGTACGT");
    expect(second.value.residues).toBe("TTTTGGGG");
    expect(test.files.temporaryFiles()).toEqual([]);
  });

  it("blocks a gel-only project instead of treating a gel as a molecule input", async () => {
    const test = harness();
    const clock = { now: () => NOW };
    const gel = gelDocumentFromDraft({
      documentId: "gel-only",
      name: "Gel only",
      lanes: [
        {
          id: "lane-marker",
          kind: "marker",
          label: "1 kb ladder",
          source: null,
          mode: "uncut",
          enzymes: [],
        },
        {
          id: "lane-sample-1",
          kind: "sample",
          label: "sample",
          source: { name: "sample", residues: "GAATTCGGATCC", topology: "circular" },
          mode: "uncut",
          enzymes: [],
        },
      ],
      markerLadderId: "1 kb ladder",
      agarosePercent: 0.8,
      buffer: "TBE",
    });
    const created = createProjectFile(
      { projectId: "gel-only-project", documents: [{ document: gel }] },
      clock,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const written = writeProjectFile(created.value, clock);
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    test.files.seed(`${FOLDER}/gel-only.sdna`, written.value);
    test.directories.queue.push(FOLDER);
    const plan = await test.service.plan({
      sourceFormatId: DOCUMENT_FORMAT_IDS.opengeneProject,
      targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
      collisionPolicy: "suffix",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({
      sourceName: "gel-only.sdna",
      action: "blocked",
    });
    expect(plan.entries[0]?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "batch.project-no-molecules", severity: "error" }),
      ]),
    );

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 1, converted: 0, skipped: 0, failed: 1 });
    expect(test.files.writes).toEqual([]);
  });

  it("reports an unreadable project as a blocked per-file entry", async () => {
    const test = harness();
    test.files.seed(
      `${FOLDER}/broken.sdna`,
      new TextEncoder().encode("this is not a project container"),
    );
    test.directories.queue.push(FOLDER);
    const plan = await test.service.plan({
      sourceFormatId: DOCUMENT_FORMAT_IDS.opengeneProject,
      targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
      collisionPolicy: "suffix",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({
      sourceName: "broken.sdna",
      action: "blocked",
    });
    expect(plan.entries[0]?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "batch.project-unreadable", severity: "error" }),
      ]),
    );

    const run = await test.service.run({ batchId: plan.batchId });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary).toEqual({ total: 1, converted: 0, skipped: 0, failed: 1 });
    expect(JSON.stringify(run)).not.toContain(FOLDER);
    expect(test.files.files.has(`${FOLDER}/broken.gb`)).toBe(false);
  });
});

describe("batch guarded output safety", () => {
  it("commits new outputs through the shared no-replace link", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    const plan = await planFor(test);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    const run = await test.service.run({ batchId: plan.batchId });

    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.summary.converted).toBe(1);
    expect(test.files.links).toHaveLength(1);
    expect(test.files.renames).toEqual([]);
    expect(test.files.temporaryFiles()).toEqual([]);
  });

  it("refuses an output that appears between authorization and commit", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    const plan = await planFor(test);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    let injected = false;
    test.files.onFsyncDirectory = () => {
      if (!injected && !test.files.files.has(`${FOLDER}/alpha.gb`)) {
        injected = true;
        test.files.seed(`${FOLDER}/alpha.gb`, new TextEncoder().encode("appeared later"));
      }
    };

    const run = await test.service.run({ batchId: plan.batchId });

    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.entries[0]?.outcome).toBe("failed");
    expect(run.entries[0]?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "batch.collision", severity: "error" }),
      ]),
    );
    expect(new TextDecoder().decode(test.files.files.get(`${FOLDER}/alpha.gb`))).toBe(
      "appeared later",
    );
    expect(test.files.temporaryFiles()).toEqual([]);
  });

  it("preserves sources and removes the temporary when the file sync fails", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/alpha.dna`, FIXTURE_BYTES);
    const plan = await planFor(test);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    test.files.failFsyncFile = true;

    const run = await test.service.run({ batchId: plan.batchId });

    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.entries[0]?.outcome).toBe("failed");
    expect(run.entries[0]?.diagnostics.some((entry) => entry.code === "batch.write-failed")).toBe(
      true,
    );
    expect(test.files.files.has(`${FOLDER}/alpha.gb`)).toBe(false);
    expect(test.files.files.get(`${FOLDER}/alpha.dna`)).toEqual(FIXTURE_BYTES);
    expect(test.files.temporaryFiles()).toEqual([]);
  });
});

describe("batch History trim planning and Save Selected", () => {
  it("trims only selected project files and preserves molecule revisions", async () => {
    const test = harness();
    const first = historyProjectDocument("trim-first");
    const second = historyProjectDocument("trim-second");
    const firstPath = `${FOLDER}/first.sdna`;
    const secondPath = `${FOLDER}/second.sdna`;
    const firstBytes = await projectBytes(
      [first.document],
      new Map([[first.document.documentId, first.history]]),
    );
    const secondBytes = await projectBytes(
      [second.document],
      new Map([[second.document.documentId, second.history]]),
    );
    test.files.seed(firstPath, firstBytes);
    test.files.seed(secondPath, secondBytes);
    test.directories.queue.push(FOLDER);

    const plan = requireHistoryTrimPlan(await test.service.planHistoryTrim({ maxDepth: 1 }));
    expect(plan.summary, JSON.stringify(plan.entries)).toEqual({
      total: 2,
      trim: 2,
      skip: 0,
      blocked: 0,
    });
    expect(plan.entries.map((entry) => entry.action)).toEqual(["trim", "trim"]);
    expect(plan.entries[0]?.beforeEvents).toBe(4);
    expect(plan.entries[0]?.afterEvents).toBeLessThan(4);
    expect(test.files.writes).toEqual([]);
    expect(JSON.stringify(plan)).not.toContain(FOLDER);

    const selectedId = plan.entries[0]?.entryId;
    if (selectedId === undefined) throw new Error("trim plan has no first entry");
    const saved = await test.service.saveSelectedHistoryTrim({
      batchId: plan.batchId,
      entryIds: [selectedId],
    });
    expect(saved).toMatchObject({
      ok: true,
      summary: { total: 1, trimmed: 1, skipped: 0, failed: 0 },
    });
    expect(test.files.files.get(firstPath)).not.toEqual(firstBytes);
    expect(test.files.files.get(secondPath)).toEqual(secondBytes);

    const reopened = requireProject(test.files.files.get(firstPath));
    const record = reopened.documents.find(
      (entry) => entry.document.documentId === first.document.documentId,
    );
    expect(record?.document.revision).toBe(first.document.revision);
    expect(record?.history?.events.length).toBe(plan.entries[0]?.afterEvents);
  });

  it("blocks open sessions and refuses a source changed after planning", async () => {
    const test = harness();
    const project = historyProjectDocument("trim-open");
    const path = `${FOLDER}/open.sdna`;
    const bytes = await projectBytes(
      [project.document],
      new Map([[project.document.documentId, project.history]]),
    );
    test.files.seed(path, bytes);
    test.openTargets.add(path);
    test.directories.queue.push(FOLDER);
    const blocked = await test.service.planHistoryTrim({ maxDepth: 1 });
    expect(blocked.ok).toBe(true);
    if (!blocked.ok) return;
    expect(blocked.entries[0]).toMatchObject({ action: "blocked" });
    expect(test.files.writes).toEqual([]);

    test.openTargets.delete(path);
    test.directories.queue.push(FOLDER);
    const plan = await test.service.planHistoryTrim({ maxDepth: 1 });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const changedBytes = new Uint8Array(bytes);
    changedBytes[0] = (changedBytes[0] ?? 0) ^ 1;
    test.files.seed(path, changedBytes);
    const refused = await test.service.saveSelectedHistoryTrim({
      batchId: plan.batchId,
      entryIds: [plan.entries[0]?.entryId ?? ""],
    });
    expect(refused).toMatchObject({ ok: true, summary: { failed: 1 } });
    expect(test.files.files.get(path)).toEqual(changedBytes);
  });

  it("keeps processing selected entries when one target opens after planning", async () => {
    const test = harness();
    const first = historyProjectDocument("trim-race-first");
    const second = historyProjectDocument("trim-race-second");
    const firstPath = `${FOLDER}/first.sdna`;
    const secondPath = `${FOLDER}/second.sdna`;
    const firstBytes = await projectBytes(
      [first.document],
      new Map([[first.document.documentId, first.history]]),
    );
    const secondBytes = await projectBytes(
      [second.document],
      new Map([[second.document.documentId, second.history]]),
    );
    test.files.seed(firstPath, firstBytes);
    test.files.seed(secondPath, secondBytes);
    test.directories.queue.push(FOLDER);
    const plan = requireHistoryTrimPlan(await test.service.planHistoryTrim({ maxDepth: 1 }));
    const selectedIds = plan.entries.map((entry) => entry.entryId);
    test.openTargets.add(secondPath);

    const result = await test.service.saveSelectedHistoryTrim({
      batchId: plan.batchId,
      entryIds: selectedIds,
    });

    expect(result).toMatchObject({
      ok: true,
      summary: { total: 2, trimmed: 1, skipped: 0, failed: 1 },
    });
    expect(test.files.files.get(firstPath)).not.toEqual(firstBytes);
    expect(test.files.files.get(secondPath)).toEqual(secondBytes);
  });

  it("refuses invalid depth before opening a directory", async () => {
    const test = harness();
    const refused = await test.service.planHistoryTrim({ maxDepth: 0 });
    expect(refused).toMatchObject({ ok: false, code: "batch-failed" });
    expect(test.directories.queue).toEqual([]);
  });

  it("reports malformed and no-History projects without including native files", async () => {
    const test = harness();
    test.files.seed(`${FOLDER}/broken.sdna`, new TextEncoder().encode("not a project"));
    test.files.seed(
      `${FOLDER}/no-history.sdna`,
      await projectBytes([fastaDocument("no-history", "ACGT")]),
    );
    test.files.seed(`${FOLDER}/native.dna`, FIXTURE_BYTES);
    test.directories.queue.push(FOLDER);

    const plan = requireHistoryTrimPlan(await test.service.planHistoryTrim({ maxDepth: 1 }));

    expect(plan.entries.map((entry) => entry.sourceName)).toEqual([
      "broken.sdna",
      "no-history.sdna",
    ]);
    expect(plan.entries.map((entry) => entry.action)).toEqual(["blocked", "skip"]);
    expect(plan.entries[0]?.diagnostics.length).toBeGreaterThan(0);
    expect(plan.entries[1]?.beforeEvents).toBe(0);
    expect(plan.summary).toEqual({ total: 2, trim: 0, skip: 1, blocked: 1 });
    expect(test.files.writes).toEqual([]);
  });
});
