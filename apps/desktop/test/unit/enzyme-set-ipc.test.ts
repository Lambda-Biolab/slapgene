import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bindingForBytes } from "../../src/main/durable-export";
import { registerEnzymeSetIpc } from "../../src/main/enzyme-set-ipc";
import type { AsyncDurableWritePort } from "../../src/main/durable-export";
import {
  ENZYME_SET_FILE_MAX_BYTES,
  createEnzymeSetService,
} from "../../src/main/enzyme-set-service";

const TEMP_ROOTS: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-enzyme-set-"));
  TEMP_ROOTS.push(root);
  return root;
}

afterEach(() => {
  for (const root of TEMP_ROOTS.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * In-memory asynchronous durable-write port. It records the awaited step order
 * and can fail at a chosen step, so the target's previous bytes can be checked
 * after a failure without touching the real filesystem.
 */
class AsyncMemoryFiles implements AsyncDurableWritePort {
  readonly contents = new Map<string, Uint8Array>();
  readonly writes: string[] = [];
  readonly steps: string[] = [];
  failAt: "writeFile" | "rename" | null = null;

  constructor(initial: Readonly<Record<string, string>> = {}) {
    this.contents = new Map(
      Object.entries(initial).map(([targetPath, text]) => [
        targetPath,
        new TextEncoder().encode(text),
      ]),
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
    this.record("fsyncDirectory");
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

describe("enzyme set service", () => {
  it("writes the exported text and returns only the base name", async () => {
    const root = tempRoot();
    const target = path.join(root, "pair.txt");
    const service = createEnzymeSetService({
      dialogs: {
        pickEnzymeSetSavePath: async () => target,
        pickEnzymeSetOpenPath: async () => null,
      },
    });
    const response = await service.exportFile({ fileName: "pair.txt", text: "Mine\tEcoRI\n" });
    expect(response).toEqual({ ok: true, fileName: "pair.txt" });
    expect(readFileSync(target, "utf8")).toBe("Mine\tEcoRI\n");
  });

  it("replaces the target through the async durable order and leaves no temporary file", async () => {
    const target = "/tmp/enzyme sets/pair.txt";
    const files = new AsyncMemoryFiles({ [target]: "previous set\n" });
    const service = createEnzymeSetService({
      dialogs: {
        pickEnzymeSetSavePath: async () => target,
        pickEnzymeSetOpenPath: async () => null,
      },
      files,
    });

    await expect(
      service.exportFile({ fileName: "pair.txt", text: "Mine\tEcoRI\n" }),
    ).resolves.toEqual({ ok: true, fileName: "pair.txt" });

    // The target changes only at the rename; the temporary sibling is gone.
    expect(files.steps).toEqual(DURABLE_ORDER);
    expect(files.writes).toHaveLength(1);
    expect(files.textAt(target)).toBe("Mine\tEcoRI\n");
    expect([...files.contents.keys()]).toEqual([target]);
  });

  it.each(["writeFile", "rename"] as const)(
    "keeps the destination bytes when the %s step fails",
    async (failurePoint) => {
      const target = "/tmp/enzyme sets/pair.txt";
      const files = new AsyncMemoryFiles({ [target]: "previous set\n" });
      files.failAt = failurePoint;
      const service = createEnzymeSetService({
        dialogs: {
          pickEnzymeSetSavePath: async () => target,
          pickEnzymeSetOpenPath: async () => null,
        },
        files,
      });

      const response = await service.exportFile({ fileName: "pair.txt", text: "Mine\tEcoRI\n" });

      expect(response).toMatchObject({
        ok: false,
        code: "export-failed",
        message: "The enzyme set file could not be written",
      });
      expect(JSON.stringify(response)).not.toContain(target);
      expect(files.textAt(target)).toBe("previous set\n");
      expect([...files.contents.keys()]).toEqual([target]);
    },
  );

  it("refuses a path-shaped file name before opening a dialog", async () => {
    const pick = vi.fn(async () => null);
    const service = createEnzymeSetService({
      dialogs: { pickEnzymeSetSavePath: pick, pickEnzymeSetOpenPath: async () => null },
    });
    await expect(
      service.exportFile({ fileName: "../pair.txt", text: "Mine\tEcoRI\n" }),
    ).resolves.toMatchObject({ ok: false, code: "invalid-payload" });
    expect(pick).not.toHaveBeenCalled();
  });

  it("reads a set file and refuses an oversized or cancelled choice", async () => {
    const root = tempRoot();
    const target = path.join(root, "pair.txt");
    const service = createEnzymeSetService({
      dialogs: {
        pickEnzymeSetSavePath: async () => null,
        pickEnzymeSetOpenPath: async () => target,
      },
    });
    await expect(service.importFile()).resolves.toMatchObject({
      ok: false,
      code: "file-unreadable",
    });

    writeFileSync(target, "x".repeat(ENZYME_SET_FILE_MAX_BYTES + 1), "utf8");
    await expect(service.importFile()).resolves.toMatchObject({
      ok: false,
      code: "file-too-large",
    });

    writeFileSync(target, "Mine\tEcoRI\n", "utf8");
    await expect(service.importFile()).resolves.toEqual({
      ok: true,
      fileName: "pair.txt",
      data: "Mine\tEcoRI\n",
    });
    expect(existsSync(target)).toBe(true);
  });

  it("reports cancellation without touching the filesystem", async () => {
    const service = createEnzymeSetService({
      dialogs: {
        pickEnzymeSetSavePath: async () => null,
        pickEnzymeSetOpenPath: async () => null,
      },
    });
    await expect(
      service.exportFile({ fileName: "pair.txt", text: "Mine\tEcoRI\n" }),
    ).resolves.toMatchObject({ ok: false, code: "cancelled" });
    await expect(service.importFile()).resolves.toMatchObject({
      ok: false,
      code: "cancelled",
    });
  });

  it("reports a filesystem write failure and leaves the destination untouched", async () => {
    const root = tempRoot();
    // The chosen destination exists but is a directory, so the write rejects
    // with EISDIR exactly as it would for any file the process cannot replace.
    const target = path.join(root, "pair.txt");
    mkdirSync(target);
    const service = createEnzymeSetService({
      dialogs: {
        pickEnzymeSetSavePath: async () => target,
        pickEnzymeSetOpenPath: async () => null,
      },
    });

    await expect(
      service.exportFile({ fileName: "pair.txt", text: "Mine\tEcoRI\n" }),
    ).resolves.toMatchObject({
      ok: false,
      code: "export-failed",
      message: "The enzyme set file could not be written",
    });
    // The destination is still the untouched empty directory, not a half-written
    // set file and not a replaced path, and no temporary sibling remains.
    expect(statSync(target).isDirectory()).toBe(true);
    expect(readdirSync(target)).toEqual([]);
    expect(readdirSync(root)).toEqual(["pair.txt"]);
  });

  it("bounds the exported text", async () => {
    const service = createEnzymeSetService({
      dialogs: {
        pickEnzymeSetSavePath: async () => null,
        pickEnzymeSetOpenPath: async () => null,
      },
    });
    await expect(
      service.exportFile({ fileName: "pair.txt", text: "x".repeat(ENZYME_SET_FILE_MAX_BYTES + 1) }),
    ).resolves.toMatchObject({ ok: false, code: "invalid-payload" });
  });
});

describe("enzyme set ipc", () => {
  function harness(trusted: boolean) {
    const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
    const exportFile = vi.fn(async () => ({ ok: true as const, fileName: "pair.txt" }));
    const importFile = vi.fn(async () => ({
      ok: true as const,
      fileName: "pair.txt",
      data: "Mine\tEcoRI\n",
    }));
    registerEnzymeSetIpc({
      handle: (channel, listener) => {
        handlers.set(channel, listener);
      },
      isTrustedSender: () => trusted,
      service: { exportFile, importFile },
    });
    return { handlers, exportFile, importFile };
  }

  it("refuses an untrusted sender on both channels", async () => {
    const { handlers, exportFile, importFile } = harness(false);
    for (const channel of ["slapgene:enzyme-set-export", "slapgene:enzyme-set-import"]) {
      const handler = handlers.get(channel);
      if (handler === undefined) throw new Error(`${channel} was not registered`);
      await expect(handler({}, undefined)).resolves.toMatchObject({
        ok: false,
        code: "untrusted-sender",
      });
    }
    expect(exportFile).not.toHaveBeenCalled();
    expect(importFile).not.toHaveBeenCalled();
  });

  it("validates the export payload and forwards trusted calls", async () => {
    const { handlers, exportFile, importFile } = harness(true);
    const exportHandler = handlers.get("slapgene:enzyme-set-export");
    const importHandler = handlers.get("slapgene:enzyme-set-import");
    if (exportHandler === undefined || importHandler === undefined) {
      throw new Error("channels were not registered");
    }
    await expect(exportHandler({}, { fileName: "pair.txt" })).resolves.toMatchObject({
      ok: false,
      code: "invalid-payload",
    });
    await expect(
      exportHandler({}, { fileName: "pair.txt", text: "Mine\tEcoRI\n", extra: true }),
    ).resolves.toMatchObject({ ok: false, code: "invalid-payload" });
    await expect(
      exportHandler({}, { fileName: "../pair.txt", text: "Mine\tEcoRI\n" }),
    ).resolves.toMatchObject({ ok: false, code: "invalid-payload" });
    await expect(
      exportHandler({}, { fileName: "pair.txt", text: "Mine\tEcoRI\n" }),
    ).resolves.toEqual({ ok: true, fileName: "pair.txt" });
    await expect(importHandler({}, { path: "/etc/passwd" })).resolves.toMatchObject({
      ok: false,
      code: "invalid-payload",
    });
    await expect(importHandler({}, undefined)).resolves.toMatchObject({ ok: true });
    expect(exportFile).toHaveBeenCalledTimes(1);
    expect(importFile).toHaveBeenCalledTimes(1);
  });
});
