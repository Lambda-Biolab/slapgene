import {
  linkSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileBindingsAlias, fileBindingsEqual } from "@slapgene/formats";
import { bindingForBytes } from "../../src/main/durable-export";

import {
  authorizeDialogTarget,
  authorizeNewTarget,
  authorizeSessionTarget,
  currentWriteEpoch,
  writeExportDurably,
  writeExportDurablyAsync,
  writeGuardedDurably,
  type AsyncDurableWritePort,
  type ExportFilePort,
} from "../../src/main/durable-export";
import { createNodeFilePort } from "../../src/main/node-ports";

const TARGET = "/tmp/opengene-export/table.tsv";
const OLD_TEXT = "old table\n";
const NEW_TEXT = "new table\n";

type FailurePoint = "writeFile" | "rename" | null;

/**
 * In-memory filesystem that implements the durable-write port. It records the
 * order of the calls the export makes and can fail at one chosen step, which is
 * how a truncated target would have happened before the durable write existed.
 */
class MemoryFiles implements ExportFilePort {
  readonly contents: Map<string, Uint8Array>;
  readonly steps: string[] = [];
  readonly writes: string[] = [];
  failAt: FailurePoint = null;

  constructor(initial: Readonly<Record<string, string>> = {}) {
    this.contents = new Map(
      Object.entries(initial).map(([path, text]) => [path, new TextEncoder().encode(text)]),
    );
  }

  captureFile(targetPath: string) {
    const bytes = this.contents.get(targetPath);
    if (bytes === undefined) return { status: "missing" as const };
    return {
      status: "captured" as const,
      bytes: new Uint8Array(bytes),
      binding: bindingForBytes(targetPath, `id:${targetPath}`, bytes),
    };
  }

  observeTarget(targetPath: string) {
    const bytes = this.contents.get(targetPath);
    if (bytes === undefined) {
      return { status: "absent" as const, canonicalPath: targetPath };
    }
    return {
      status: "present" as const,
      binding: bindingForBytes(targetPath, `id:${targetPath}`, bytes),
    };
  }

  link(from: string, to: string): void {
    if (this.contents.has(to)) {
      const error = new Error(`EEXIST: ${to}`);
      (error as Error & { code?: string }).code = "EEXIST";
      throw error;
    }
    const bytes = this.contents.get(from);
    if (bytes === undefined) throw new Error(`link source missing: ${from}`);
    this.contents.set(to, new Uint8Array(bytes));
  }

  statSize(targetPath: string): number | null {
    return this.contents.get(targetPath)?.byteLength ?? null;
  }

  writeFile(targetPath: string, bytes: Uint8Array): void {
    this.record("writeFile");
    this.writes.push(targetPath);
    this.contents.set(targetPath, new Uint8Array(bytes));
  }

  fsyncFile(_targetPath: string): void {
    this.record("fsyncFile");
  }

  fsyncDirectory(_directory: string): void {
    this.record("fsyncDirectory");
  }

  rename(from: string, to: string): void {
    this.record("rename");
    const bytes = this.contents.get(from);
    if (bytes === undefined) throw new Error(`rename source missing: ${from}`);
    this.contents.set(to, bytes);
    this.contents.delete(from);
  }

  remove(targetPath: string): void {
    this.steps.push("remove");
    this.contents.delete(targetPath);
  }

  textAt(targetPath: string): string | null {
    const bytes = this.contents.get(targetPath);
    return bytes === undefined ? null : new TextDecoder().decode(bytes);
  }

  private record(step: string): void {
    this.steps.push(step);
    if (this.failAt === step) throw new Error(`simulated failure at ${step}`);
  }
}

class AsyncMemoryFiles implements AsyncDurableWritePort {
  readonly contents: Map<string, Uint8Array>;
  readonly steps: string[] = [];
  readonly writes: string[] = [];
  failAt: FailurePoint = null;
  failFsyncDirectoryCall: number | null = null;
  failFsyncDirectoryCode: string | null = null;
  private fsyncDirectoryCalls = 0;

  constructor(initial: Readonly<Record<string, string>> = {}) {
    this.contents = new Map(
      Object.entries(initial).map(([path, text]) => [path, new TextEncoder().encode(text)]),
    );
  }

  async writeFile(targetPath: string, bytes: Uint8Array): Promise<void> {
    this.record("writeFile");
    this.writes.push(targetPath);
    this.contents.set(targetPath, new Uint8Array(bytes));
  }

  async fsyncFile(_targetPath: string): Promise<void> {
    this.record("fsyncFile");
  }

  async fsyncDirectory(_directory: string): Promise<void> {
    this.fsyncDirectoryCalls += 1;
    this.record("fsyncDirectory");
    if (this.failFsyncDirectoryCall === this.fsyncDirectoryCalls) {
      const error = new Error(
        `simulated failure at fsyncDirectory ${String(this.fsyncDirectoryCalls)}`,
      );
      if (this.failFsyncDirectoryCode !== null) {
        (error as Error & { code?: string }).code = this.failFsyncDirectoryCode;
      }
      throw error;
    }
  }

  async rename(from: string, to: string): Promise<void> {
    this.record("rename");
    const bytes = this.contents.get(from);
    if (bytes === undefined) throw new Error(`rename source missing: ${from}`);
    this.contents.set(to, bytes);
    this.contents.delete(from);
  }

  async link(from: string, to: string): Promise<void> {
    if (this.contents.has(to)) {
      const error = new Error(`EEXIST: ${to}`);
      (error as Error & { code?: string }).code = "EEXIST";
      throw error;
    }
    const bytes = this.contents.get(from);
    if (bytes === undefined) throw new Error(`link source missing: ${from}`);
    this.contents.set(to, new Uint8Array(bytes));
  }

  async captureFile(targetPath: string) {
    const bytes = this.contents.get(targetPath);
    if (bytes === undefined) return { status: "missing" as const };
    return {
      status: "captured" as const,
      bytes: new Uint8Array(bytes),
      binding: bindingForBytes(targetPath, `id:${targetPath}`, bytes),
    };
  }

  async observeTarget(targetPath: string) {
    const bytes = this.contents.get(targetPath);
    if (bytes === undefined) {
      return { status: "absent" as const, canonicalPath: targetPath };
    }
    return {
      status: "present" as const,
      binding: bindingForBytes(targetPath, `id:${targetPath}`, bytes),
    };
  }

  async remove(targetPath: string): Promise<void> {
    this.steps.push("remove");
    this.contents.delete(targetPath);
  }

  textAt(targetPath: string): string | null {
    const bytes = this.contents.get(targetPath);
    return bytes === undefined ? null : new TextDecoder().decode(bytes);
  }

  private record(step: string): void {
    this.steps.push(step);
    if (this.failAt === step) throw new Error(`simulated failure at ${step}`);
  }
}

const DURABLE_ORDER = ["writeFile", "fsyncFile", "fsyncDirectory", "rename", "fsyncDirectory"];

function newNodeBytes(): Uint8Array {
  return new TextEncoder().encode(NEW_TEXT);
}

describe("durable export write", () => {
  it("replaces the target through the durable order and leaves no temporary file", () => {
    const files = new MemoryFiles({ [TARGET]: OLD_TEXT });

    writeExportDurably(files, TARGET, newNodeBytes());

    expect(files.steps).toEqual(DURABLE_ORDER);
    expect(files.textAt(TARGET)).toBe(NEW_TEXT);
    expect([...files.contents.keys()]).toEqual([TARGET]);
  });

  it("writes a sibling temporary file named from a random token", () => {
    const files = new MemoryFiles({ [TARGET]: OLD_TEXT });

    writeExportDurably(files, TARGET, newNodeBytes());

    const written = files.writes[0];
    expect(written).toBeDefined();
    if (written === undefined) return;
    expect(path.dirname(written)).toBe(path.dirname(TARGET));
    expect(written.startsWith(`${TARGET}.`)).toBe(true);
    expect(written.endsWith(".tmp")).toBe(true);
    expect(written.slice(TARGET.length + 1, -".tmp".length)).toMatch(/^[0-9a-f]{32}$/u);
  });

  it("gives every export a distinct temporary name", () => {
    const files = new MemoryFiles({ [TARGET]: OLD_TEXT });

    writeExportDurably(files, TARGET, newNodeBytes());
    writeExportDurably(files, TARGET, newNodeBytes());

    expect(files.writes).toHaveLength(2);
    expect(files.writes[0]).not.toBe(files.writes[1]);
  });

  it("keeps the previous bytes when the temporary write fails", () => {
    const files = new MemoryFiles({ [TARGET]: OLD_TEXT });
    files.failAt = "writeFile";

    expect(() => {
      writeExportDurably(files, TARGET, newNodeBytes());
    }).toThrow("simulated failure at writeFile");

    expect(files.textAt(TARGET)).toBe(OLD_TEXT);
    expect([...files.contents.keys()]).toEqual([TARGET]);
  });

  it("keeps the previous bytes and removes the temporary file when the rename fails", () => {
    const files = new MemoryFiles({ [TARGET]: OLD_TEXT });
    files.failAt = "rename";

    expect(() => {
      writeExportDurably(files, TARGET, newNodeBytes());
    }).toThrow("simulated failure at rename");

    expect(files.textAt(TARGET)).toBe(OLD_TEXT);
    // The temporary file was written and then cleaned up; only the target is left.
    expect(files.writes).toHaveLength(1);
    expect([...files.contents.keys()]).toEqual([TARGET]);
    expect(files.steps).toContain("remove");
  });
});

describe("durable export write (async)", () => {
  it("awaits the durable order, replaces the target and leaves no temporary file", async () => {
    const files = new AsyncMemoryFiles({ [TARGET]: OLD_TEXT });

    await writeExportDurablyAsync(files, TARGET, newNodeBytes());

    expect(files.steps).toEqual(DURABLE_ORDER);
    expect(files.textAt(TARGET)).toBe(NEW_TEXT);
    expect([...files.contents.keys()]).toEqual([TARGET]);
  });

  it("keeps the previous bytes when the temporary write fails", async () => {
    const files = new AsyncMemoryFiles({ [TARGET]: OLD_TEXT });
    files.failAt = "writeFile";

    await expect(writeExportDurablyAsync(files, TARGET, newNodeBytes())).rejects.toThrow(
      "simulated failure at writeFile",
    );

    expect(files.textAt(TARGET)).toBe(OLD_TEXT);
    expect([...files.contents.keys()]).toEqual([TARGET]);
  });

  it("keeps the previous bytes and removes the temporary file when the rename fails", async () => {
    const files = new AsyncMemoryFiles({ [TARGET]: OLD_TEXT });
    files.failAt = "rename";

    await expect(writeExportDurablyAsync(files, TARGET, newNodeBytes())).rejects.toThrow(
      "simulated failure at rename",
    );

    expect(files.textAt(TARGET)).toBe(OLD_TEXT);
    expect(files.writes).toHaveLength(1);
    expect([...files.contents.keys()]).toEqual([TARGET]);
    expect(files.steps).toContain("remove");
  });

  it("reports commit-uncertain when a post-link async directory sync fails", async () => {
    const files = new AsyncMemoryFiles();
    files.failFsyncDirectoryCall = 2;
    files.failFsyncDirectoryCode = "EPERM";

    await expect(writeExportDurablyAsync(files, TARGET, newNodeBytes())).rejects.toMatchObject({
      code: "commit-uncertain",
      uncertain: true,
    });
    expect(files.textAt(TARGET)).toBe(NEW_TEXT);
    expect(files.steps).not.toContain("rename");
  });
});

/**
 * Guarded in-memory filesystem with observable stable identities. Every
 * write/rename/link can be interrupted or can expose a hook where a test
 * injects a non-cooperating external change between preflight and commit.
 */
class GuardedMemoryFiles implements ExportFilePort {
  readonly contents = new Map<string, Uint8Array>();
  readonly identities = new Map<string, string>();
  readonly steps: string[] = [];
  readonly writes: string[] = [];
  private nextIdentity = 1;
  failAt: string | null = null;
  failFsyncDirectoryCall: number | null = null;
  failFsyncDirectoryCode: string | null = null;
  failLinkCode: string | null = null;
  failObserveAtCall: number | null = null;
  observeCalls = 0;
  onStep: ((step: string, path: string) => void) | null = null;
  private fsyncDirectoryCalls = 0;

  seed(targetPath: string, text: string, identity?: string): void {
    const bytes = new TextEncoder().encode(text);
    this.contents.set(targetPath, bytes);
    this.identities.set(targetPath, identity ?? `id-${String(this.nextIdentity++)}`);
    void bytes;
  }

  externalEdit(targetPath: string, text: string, newIdentity = false): void {
    this.contents.set(targetPath, new TextEncoder().encode(text));
    if (newIdentity || !this.identities.has(targetPath)) {
      this.identities.set(targetPath, `id-${String(this.nextIdentity++)}`);
    }
  }

  statSize(targetPath: string): number | null {
    return this.contents.get(targetPath)?.byteLength ?? null;
  }

  captureFile(targetPath: string) {
    const bytes = this.contents.get(targetPath);
    if (bytes === undefined) return { status: "missing" as const };
    return {
      status: "captured" as const,
      bytes: new Uint8Array(bytes),
      binding: this.bindingAt(targetPath, bytes),
    };
  }

  observeTarget(targetPath: string) {
    this.observeCalls += 1;
    if (this.failObserveAtCall === this.observeCalls) {
      throw new Error("simulated observation failure");
    }
    const bytes = this.contents.get(targetPath);
    if (bytes === undefined) {
      return { status: "absent" as const, canonicalPath: targetPath };
    }
    return { status: "present" as const, binding: this.bindingAt(targetPath, bytes) };
  }

  writeFile(targetPath: string, bytes: Uint8Array): void {
    this.record("writeFile", targetPath);
    this.writes.push(targetPath);
    this.contents.set(targetPath, new Uint8Array(bytes));
    this.identities.set(targetPath, `id-${String(this.nextIdentity++)}`);
  }

  fsyncFile(targetPath: string): void {
    this.record("fsyncFile", targetPath);
  }

  fsyncDirectory(directory: string): void {
    this.fsyncDirectoryCalls += 1;
    const call = this.fsyncDirectoryCalls;
    this.record("fsyncDirectory", directory);
    if (this.failFsyncDirectoryCall === call) {
      const error = new Error(`simulated failure at fsyncDirectory ${String(call)}`);
      if (this.failFsyncDirectoryCode !== null) {
        (error as Error & { code?: string }).code = this.failFsyncDirectoryCode;
      }
      throw error;
    }
  }

  rename(from: string, to: string): void {
    this.record("rename", from);
    const bytes = this.contents.get(from);
    if (bytes === undefined) throw new Error(`rename source missing: ${from}`);
    const identity = this.identities.get(from);
    this.contents.set(to, bytes);
    this.contents.delete(from);
    this.identities.delete(from);
    this.identities.set(to, identity ?? `id-${String(this.nextIdentity++)}`);
  }

  link(from: string, to: string): void {
    this.record("link", from);
    if (this.failLinkCode !== null) {
      const error = new Error(`simulated link failure ${this.failLinkCode}`);
      (error as Error & { code?: string }).code = this.failLinkCode;
      throw error;
    }
    if (this.contents.has(to)) {
      const error = new Error(`EEXIST: ${to}`);
      (error as Error & { code?: string }).code = "EEXIST";
      throw error;
    }
    const bytes = this.contents.get(from);
    if (bytes === undefined) throw new Error(`link source missing: ${from}`);
    this.contents.set(to, bytes);
    this.identities.set(to, this.identities.get(from) ?? `id-${String(this.nextIdentity++)}`);
  }

  remove(targetPath: string): void {
    this.record("remove", targetPath);
    this.contents.delete(targetPath);
    this.identities.delete(targetPath);
  }

  textAt(targetPath: string): string | null {
    const bytes = this.contents.get(targetPath);
    return bytes === undefined ? null : new TextDecoder().decode(bytes);
  }

  temporaryFiles(): string[] {
    return [...this.contents.keys()].filter((entry) => entry.endsWith(".tmp"));
  }

  private bindingAt(targetPath: string, bytes: Uint8Array) {
    return bindingForBytes(targetPath, this.identities.get(targetPath) ?? null, bytes);
  }

  private record(step: string, targetPath: string): void {
    this.steps.push(step);
    if (this.onStep !== null) this.onStep(step, targetPath);
    if (this.failAt === step) throw new Error(`simulated failure at ${step}`);
  }
}

describe("shared guarded write boundary", () => {
  const TARGET = "/virtual/output/result.txt";

  function authorizeExisting(files: GuardedMemoryFiles, path = TARGET) {
    const result = authorizeDialogTarget(files, path, "export-tabular");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("authorization failed");
    return result.authorization;
  }

  it("commits a new target through a no-replace link and removes the temporary", () => {
    const files = new GuardedMemoryFiles();
    const authorized = authorizeNewTarget(files, TARGET, "batch");
    expect(authorized.ok).toBe(true);
    if (!authorized.ok) return;

    const result = writeGuardedDurably(
      files,
      authorized.authorization,
      new TextEncoder().encode("created\n"),
    );

    expect(result.ok).toBe(true);
    expect(files.textAt(TARGET)).toBe("created\n");
    expect([...files.contents.keys()]).toEqual([TARGET]);
    expect(files.steps).toContain("link");
    expect(files.steps).not.toContain("rename");
  });

  it("refuses an absent target that appears between selection and commit", () => {
    const files = new GuardedMemoryFiles();
    const authorized = authorizeNewTarget(files, TARGET, "batch");
    if (!authorized.ok) throw new Error("authorization failed");
    files.onStep = (step) => {
      if (step === "fsyncDirectory" && !files.contents.has(TARGET)) {
        files.seed(TARGET, "external winner");
      }
    };

    const result = writeGuardedDurably(
      files,
      authorized.authorization,
      new TextEncoder().encode("new bytes"),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("target-present");
    expect(files.textAt(TARGET)).toBe("external winner");
    expect(files.temporaryFiles()).toEqual([]);
  });

  it("refuses a same-size external edit injected between preflight and commit", () => {
    const files = new GuardedMemoryFiles();
    files.seed(TARGET, "old content", "inode-1");
    const authorization = authorizeExisting(files);
    files.onStep = (step) => {
      if (step === "fsyncDirectory" && files.textAt(TARGET) === "old content") {
        // Same size, same inode, different content.
        files.externalEdit(TARGET, "new content");
      }
    };

    const result = writeGuardedDurably(files, authorization, new TextEncoder().encode("updated"));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("target-changed");
    expect(files.textAt(TARGET)).toBe("new content");
    expect(files.temporaryFiles()).toEqual([]);
  });

  it("refuses a deleted or replaced target before commit and keeps its current bytes", () => {
    for (const mode of ["delete", "replace"] as const) {
      const files = new GuardedMemoryFiles();
      files.seed(TARGET, "old content", "inode-1");
      const authorization = authorizeExisting(files);
      files.onStep = (step) => {
        if (step === "fsyncDirectory" && files.contents.has(TARGET)) {
          if (mode === "delete") {
            files.contents.delete(TARGET);
            files.identities.delete(TARGET);
          } else {
            files.externalEdit(TARGET, "old content", true);
          }
        }
      };

      const result = writeGuardedDurably(files, authorization, new TextEncoder().encode("updated"));

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe(mode === "delete" ? "target-missing" : "target-changed");
      if (mode === "replace") expect(files.textAt(TARGET)).toBe("old content");
      else expect(files.contents.has(TARGET)).toBe(false);
      expect(files.temporaryFiles()).toEqual([]);
    }
  });

  it("invalidates an authorization when the selected target changes before the write starts", () => {
    const files = new GuardedMemoryFiles();
    files.seed(TARGET, "old content", "inode-1");
    const authorization = authorizeExisting(files);
    files.externalEdit(TARGET, "other bytes");

    const result = writeGuardedDurably(files, authorization, new TextEncoder().encode("updated"));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("target-changed");
    expect(files.textAt(TARGET)).toBe("other bytes");
    expect(files.temporaryFiles()).toEqual([]);
  });

  it("refuses to replace an existing target without explicit dialog authorization", () => {
    const files = new GuardedMemoryFiles();
    files.seed(TARGET, "keep me");
    const result = authorizeNewTarget(files, TARGET, "batch");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("target-present");
    expect(files.textAt(TARGET)).toBe("keep me");
  });

  it("serializes conflicting writes to the same canonical target", () => {
    const files = new GuardedMemoryFiles();
    files.seed(TARGET, "old", "inode-1");
    const firstBinding = files.captureFile(TARGET);
    if (firstBinding.status !== "captured") throw new Error("capture failed");
    const first = authorizeSessionTarget(TARGET, firstBinding.binding);
    const second = authorizeSessionTarget(TARGET, firstBinding.binding);
    let nestedCode: string | null = null;
    files.onStep = (step) => {
      if (step === "fsyncDirectory" && nestedCode === null) {
        const nested = writeGuardedDurably(files, second, new TextEncoder().encode("second"));
        nestedCode = nested.ok ? null : nested.error.code;
      }
    };

    const outer = writeGuardedDurably(files, first, new TextEncoder().encode("first"));
    expect(outer.ok).toBe(true);
    expect(nestedCode).toBe("write-busy");
    expect(files.textAt(TARGET)).toBe("first");
    // A later write using the stale old binding is refused after the first commit.
    const stale = writeGuardedDurably(files, second, new TextEncoder().encode("second"));
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("target-changed");
    expect(files.textAt(TARGET)).toBe("first");
    expect(files.temporaryFiles()).toEqual([]);
  });

  it("serializes writes to hard-link aliases that share one stable file identity", () => {
    const aliasTarget = "/virtual/output/alias.txt";
    const files = new GuardedMemoryFiles();
    files.seed(TARGET, "old", "shared-inode");
    files.seed(aliasTarget, "old", "shared-inode");
    const firstBinding = files.captureFile(TARGET);
    const aliasBinding = files.captureFile(aliasTarget);
    if (firstBinding.status !== "captured" || aliasBinding.status !== "captured") {
      throw new Error("capture failed");
    }
    expect(aliasBinding.binding.fileId).toBe(firstBinding.binding.fileId);
    const first = authorizeSessionTarget(TARGET, firstBinding.binding);
    const alias = authorizeSessionTarget(aliasTarget, aliasBinding.binding);
    let nestedCode: string | null = null;
    let injecting = false;
    files.onStep = (step) => {
      if (step === "fsyncDirectory" && !injecting) {
        injecting = true;
        const nested = writeGuardedDurably(files, alias, new TextEncoder().encode("alias"));
        nestedCode = nested.ok ? "ok" : nested.error.code;
      }
    };

    const outer = writeGuardedDurably(files, first, new TextEncoder().encode("first"));
    expect(outer.ok).toBe(true);
    expect(nestedCode).toBe("write-busy");
    expect(files.textAt(TARGET)).toBe("first");
    expect(files.textAt(aliasTarget)).toBe("old");
    expect(files.temporaryFiles()).toEqual([]);
  });

  it("refuses a synchronous write while an asynchronous write is still pending", async () => {
    const base = new AsyncMemoryFiles({ [TARGET]: OLD_TEXT });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const observe = base.observeTarget.bind(base);
    const asyncFiles: AsyncDurableWritePort = {
      captureFile: (path) => base.captureFile(path),
      observeTarget: async (path) => {
        markStarted();
        await gate;
        return observe(path);
      },
      writeFile: (path, bytes) => base.writeFile(path, bytes),
      fsyncFile: (path) => base.fsyncFile(path),
      fsyncDirectory: (directory) => base.fsyncDirectory(directory),
      rename: (from, to) => base.rename(from, to),
      link: (from, to) => base.link(from, to),
      remove: (path) => base.remove(path),
    };
    const oldBytes = new TextEncoder().encode(OLD_TEXT);
    const authorization = authorizeSessionTarget(
      TARGET,
      bindingForBytes(TARGET, `id:${TARGET}`, oldBytes),
    );
    const pending = writeExportDurablyAsync(asyncFiles, TARGET, newNodeBytes(), { authorization });
    await started;

    const syncFiles = new GuardedMemoryFiles();
    syncFiles.seed(TARGET, OLD_TEXT, `id:${TARGET}`);
    const syncBinding = syncFiles.captureFile(TARGET);
    if (syncBinding.status !== "captured") throw new Error("capture failed");
    const syncResult = writeGuardedDurably(
      syncFiles,
      authorizeSessionTarget(TARGET, syncBinding.binding),
      newNodeBytes(),
    );
    release();
    const asyncBinding = await pending;

    expect(syncResult.ok).toBe(false);
    if (!syncResult.ok) expect(syncResult.error.code).toBe("write-busy");
    expect(syncFiles.textAt(TARGET)).toBe(OLD_TEXT);
    expect(asyncBinding.byteLength).toBe(newNodeBytes().byteLength);
    expect(base.textAt(TARGET)).toBe(NEW_TEXT);
  });

  it("refuses a dialog authorization completed by a concurrent Main commit", () => {
    const files = new GuardedMemoryFiles();
    files.seed(TARGET, "old", "inode-1");
    const selectionEpoch = currentWriteEpoch();
    const firstBinding = files.captureFile(TARGET);
    if (firstBinding.status !== "captured") throw new Error("capture failed");
    const first = writeGuardedDurably(
      files,
      authorizeSessionTarget(TARGET, firstBinding.binding),
      new TextEncoder().encode("winner"),
    );
    expect(first.ok).toBe(true);

    const later = authorizeDialogTarget(files, TARGET, "save-as", [], { selectionEpoch });
    expect(later.ok).toBe(false);
    if (later.ok) return;
    expect(later.error.code).toBe("target-changed");
    expect(files.textAt(TARGET)).toBe("winner");
  });

  it("preserves the original bytes and removes the temporary at each pre-rename failure", () => {
    for (const failure of ["writeFile", "fsyncFile", "fsyncDirectory", "rename"] as const) {
      const files = new GuardedMemoryFiles();
      files.seed(TARGET, "old bytes", "inode-1");
      const authorization = authorizeExisting(files);
      files.failAt = failure;

      const result = writeGuardedDurably(
        files,
        authorization,
        new TextEncoder().encode("new bytes"),
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe("write-failed");
      expect(files.textAt(TARGET)).toBe("old bytes");
      expect(files.temporaryFiles()).toEqual([]);
    }
  });

  it("keeps the original bytes when the create commit is unsupported or cleanup is refused", () => {
    const files = new GuardedMemoryFiles();
    const authorized = authorizeNewTarget(files, TARGET, "batch");
    if (!authorized.ok) throw new Error("authorization failed");
    files.failLinkCode = "EPERM";

    const result = writeGuardedDurably(
      files,
      authorized.authorization,
      new TextEncoder().encode("new bytes"),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("unsupported-commit");
    expect(files.contents.has(TARGET)).toBe(false);
    expect(files.temporaryFiles()).toEqual([]);
  });

  it("reports an uncertain post-rename directory sync without claiming success", () => {
    const files = new GuardedMemoryFiles();
    files.seed(TARGET, "old bytes", "inode-1");
    const authorization = authorizeExisting(files);
    files.failFsyncDirectoryCall = 2;

    const result = writeGuardedDurably(files, authorization, new TextEncoder().encode("new bytes"));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("commit-uncertain");
    expect(result.error.uncertain).toBe(true);
    expect(files.textAt(TARGET)).toBe("new bytes");
    expect(files.temporaryFiles()).toEqual([]);
  });

  it("keeps post-link directory sync failures uncertain for unsupported-looking codes", () => {
    const files = new GuardedMemoryFiles();
    const authorized = authorizeNewTarget(files, TARGET, "batch");
    if (!authorized.ok) throw new Error("authorization failed");
    files.failFsyncDirectoryCall = 2;
    files.failFsyncDirectoryCode = "EPERM";

    const result = writeGuardedDurably(
      files,
      authorized.authorization,
      new TextEncoder().encode("new bytes"),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("commit-uncertain");
    expect(result.error.uncertain).toBe(true);
    expect(files.textAt(TARGET)).toBe("new bytes");
    expect(files.temporaryFiles()).toEqual([]);
  });

  it("reports commit-uncertain when verifying the committed target cannot be observed", () => {
    const files = new GuardedMemoryFiles();
    files.seed(TARGET, "old bytes", "inode-1");
    const authorization = authorizeExisting(files);
    files.failObserveAtCall = files.observeCalls + 3;

    const result = writeGuardedDurably(files, authorization, new TextEncoder().encode("new bytes"));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("commit-uncertain");
    expect(result.error.uncertain).toBe(true);
    expect(files.textAt(TARGET)).toBe("new bytes");
    expect(files.temporaryFiles()).toEqual([]);
  });
});

describe("Node guarded-write identity behavior", () => {
  const roots: string[] = [];

  function root(): string {
    const created = mkdtempSync(path.join(tmpdir(), "opengene-guard-"));
    roots.push(created);
    return created;
  }

  afterEach(() => {
    for (const directory of roots.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("observes metadata identity for a real path without reading bytes", () => {
    const directory = root();
    const source = path.join(directory, "source.txt");
    const hard = path.join(directory, "hard.txt");
    const link = path.join(directory, "link.txt");
    writeFileSync(source, "source bytes\n");
    linkSync(source, hard);
    symlinkSync(source, link);
    const files = createNodeFilePort();
    const observeIdentity = (targetPath: string) => {
      if (files.observeIdentity === undefined) throw new Error("identity observation unavailable");
      return files.observeIdentity(targetPath);
    };
    const sourceIdentity = observeIdentity(source);
    const hardIdentity = observeIdentity(hard);
    const linkIdentity = observeIdentity(link);
    expect(sourceIdentity).toMatchObject({
      status: "present",
      canonicalPath: realpathSync(source),
    });
    expect(hardIdentity).toMatchObject({
      status: "present",
      canonicalPath: realpathSync(hard),
    });
    expect(linkIdentity).toMatchObject({
      status: "present",
      canonicalPath: realpathSync(source),
    });
    if (
      sourceIdentity.status !== "present" ||
      hardIdentity.status !== "present" ||
      linkIdentity.status !== "present"
    ) {
      return;
    }
    expect(sourceIdentity.fileId).not.toBeNull();
    expect(hardIdentity.fileId).toBe(sourceIdentity.fileId);
    expect(linkIdentity.fileId).toBe(sourceIdentity.fileId);
    expect(observeIdentity(path.join(directory, "missing.txt"))).toMatchObject({
      status: "absent",
    });
  });

  it("treats symlink and hard-link aliases by canonical path and stable file identity", () => {
    const directory = root();
    const source = path.join(directory, "source.dna");
    const hard = path.join(directory, "hard.dna");
    const link = path.join(directory, "link.dna");
    writeFileSync(source, "source bytes\n");
    linkSync(source, hard);
    symlinkSync(source, link);
    const files = createNodeFilePort();

    const sourceCapture = files.captureFile(source);
    const hardCapture = files.captureFile(hard);
    const linkCapture = files.captureFile(link);
    expect(sourceCapture.status).toBe("captured");
    expect(hardCapture.status).toBe("captured");
    expect(linkCapture.status).toBe("captured");
    if (
      sourceCapture.status !== "captured" ||
      hardCapture.status !== "captured" ||
      linkCapture.status !== "captured"
    ) {
      return;
    }
    expect(sourceCapture.binding.fileId).not.toBeNull();
    expect(hardCapture.binding.fileId).toBe(sourceCapture.binding.fileId);
    expect(linkCapture.binding.fileId).toBe(sourceCapture.binding.fileId);
    expect(fileBindingsAlias(hardCapture.binding, sourceCapture.binding)).toBe(true);
    expect(fileBindingsAlias(linkCapture.binding, sourceCapture.binding)).toBe(true);
    expect(fileBindingsEqual(hardCapture.binding, sourceCapture.binding)).toBe(false);
  });

  it("refuses an export target aliasing the active source and leaves both aliases untouched", () => {
    const directory = root();
    const source = path.join(directory, "source.txt");
    const hard = path.join(directory, "alias-hard.txt");
    const link = path.join(directory, "alias-link.txt");
    writeFileSync(source, "source history\n");
    linkSync(source, hard);
    symlinkSync(source, link);
    const files = createNodeFilePort();
    const captured = files.captureFile(source);
    if (captured.status !== "captured") throw new Error("capture failed");

    for (const alias of [hard, link]) {
      const result = authorizeDialogTarget(files, alias, "history-text", [captured.binding]);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe("target-aliased");
    }
    expect(readFileSync(source, "utf8")).toBe("source history\n");
  });

  it("refuses an export target aliasing an active source path whose file is missing", () => {
    const files = new GuardedMemoryFiles();
    const binding = bindingForBytes(TARGET, "inode-missing", new TextEncoder().encode("gone"));
    const result = authorizeDialogTarget(files, TARGET, "history-pdf", [binding]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("target-aliased");
  });

  it("detects a real in-place same-size edit between preflight and commit", () => {
    const directory = root();
    const target = path.join(directory, "target.txt");
    writeFileSync(target, "old content");
    const nodeFiles = createNodeFilePort();
    let mutated = false;
    const files: ExportFilePort = {
      ...nodeFiles,
      fsyncDirectory(directoryPath: string): void {
        if (!mutated) {
          mutated = true;
          writeFileSync(target, "new content");
        }
        nodeFiles.fsyncDirectory(directoryPath);
      },
    };
    const authorized = authorizeDialogTarget(files, target, "export-tabular");
    if (!authorized.ok) throw new Error("authorization failed");

    const result = writeGuardedDurably(
      files,
      authorized.authorization,
      new TextEncoder().encode("attempted"),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("target-changed");
    expect(readFileSync(target, "utf8")).toBe("new content");
    expect(readdirSync(directory)).toEqual(["target.txt"]);
  });
});
