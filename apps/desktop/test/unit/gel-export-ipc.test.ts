import { describe, expect, it } from "vitest";
import { bindingForBytes } from "../../src/main/durable-export";

import { GEL_EXPORT_CHANNELS, type GelFragmentExportResponse } from "../../src/shared/ipc";
import type { ExportFilePort } from "../../src/main/durable-export";
import { registerGelExportIpc } from "../../src/main/gel-export-ipc";

const TRUSTED_EVENT = Object.freeze({ kind: "trusted" });
const UNTRUSTED_EVENT = Object.freeze({ kind: "untrusted" });
const TARGET = "/tmp/gel fragments.tsv";
const VALID_TEXT = "Lane\tFragment\tSize\n1\tA\t1200\n";
const DURABLE_ORDER = ["writeFile", "fsyncFile", "fsyncDirectory", "rename", "fsyncDirectory"];

class FakeRegistrar {
  readonly handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();

  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void {
    if (this.handlers.has(channel)) throw new Error(`duplicate channel ${channel}`);
    this.handlers.set(channel, listener);
  }

  async invoke(channel: string, event: unknown, payload?: unknown): Promise<unknown> {
    const handler = this.handlers.get(channel);
    if (handler === undefined) throw new Error(`unregistered channel ${channel}`);
    return handler(event, payload);
  }
}

class FakeDialogs {
  readonly suggestedNames: string[] = [];
  savePath: string | null = TARGET;

  async pickGelFragmentSavePath(suggestedName: string): Promise<string | null> {
    this.suggestedNames.push(suggestedName);
    return this.savePath;
  }
}

/**
 * In-memory durable-write port. It records the step order and can fail at a
 * chosen step, so the target's previous bytes can be checked after a failure.
 */
class FakeFiles implements ExportFilePort {
  readonly contents = new Map<string, Uint8Array>();
  readonly writes: Array<{ readonly path: string; readonly bytes: Uint8Array }> = [];
  readonly steps: string[] = [];
  failAt: "writeFile" | "rename" | null = null;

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
    this.writes.push({ path: targetPath, bytes: new Uint8Array(bytes) });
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

function setup(): {
  readonly registrar: FakeRegistrar;
  readonly dialogs: FakeDialogs;
  readonly files: FakeFiles;
} {
  const registrar = new FakeRegistrar();
  const dialogs = new FakeDialogs();
  const files = new FakeFiles();
  registerGelExportIpc({
    handle: (channel, listener) => {
      registrar.handle(channel, listener);
    },
    isTrustedSender: (event) => event === TRUSTED_EVENT,
    dialogs,
    files,
  });
  return { registrar, dialogs, files };
}

async function invoke(
  registrar: FakeRegistrar,
  payload: unknown,
  event: unknown = TRUSTED_EVENT,
): Promise<GelFragmentExportResponse> {
  return (await registrar.invoke(
    GEL_EXPORT_CHANNELS.fragments,
    event,
    payload,
  )) as GelFragmentExportResponse;
}

describe("gel fragment export IPC", () => {
  it("registers exactly the gel fragment export channel", () => {
    const { registrar } = setup();
    expect([...registrar.handlers.keys()]).toEqual([GEL_EXPORT_CHANNELS.fragments]);
  });

  it("refuses an untrusted sender before the save sheet opens", async () => {
    const { registrar, dialogs, files } = setup();
    const response = await invoke(
      registrar,
      { suggestedFileName: "gel fragments.tsv", text: VALID_TEXT },
      UNTRUSTED_EVENT,
    );
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(dialogs.suggestedNames).toEqual([]);
    expect(files.writes).toEqual([]);
  });

  it("writes the exact text through the durable order and returns only its base name", async () => {
    const { registrar, dialogs, files } = setup();
    files.contents.set(TARGET, new TextEncoder().encode("previous fragments\n"));
    const response = await invoke(registrar, {
      suggestedFileName: "gel fragments.tsv",
      text: VALID_TEXT,
    });
    expect(dialogs.suggestedNames).toEqual(["gel fragments.tsv"]);
    expect(response).toEqual({
      ok: true,
      fileName: "gel fragments.tsv",
      bytes: new TextEncoder().encode(VALID_TEXT).byteLength,
    });
    expect(JSON.stringify(response)).not.toContain(TARGET);
    // The target changes only at the rename; the temporary sibling is gone.
    expect(files.steps).toEqual(DURABLE_ORDER);
    expect(files.writes).toHaveLength(1);
    expect(files.textAt(TARGET)).toBe(VALID_TEXT);
    expect([...files.contents.keys()]).toEqual([TARGET]);
  });

  it.each(["writeFile", "rename"] as const)(
    "keeps the destination bytes when the %s step fails",
    async (failurePoint) => {
      const { registrar, files } = setup();
      files.contents.set(TARGET, new TextEncoder().encode("previous fragments\n"));
      files.failAt = failurePoint;

      const response = await invoke(registrar, {
        suggestedFileName: "gel fragments.tsv",
        text: VALID_TEXT,
      });

      expect(response).toMatchObject({
        ok: false,
        code: "export-failed",
        message: "The fragment list could not be written",
      });
      expect(JSON.stringify(response)).not.toContain(TARGET);
      expect(files.textAt(TARGET)).toBe("previous fragments\n");
      expect([...files.contents.keys()]).toEqual([TARGET]);
    },
  );
});
