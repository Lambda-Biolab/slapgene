import { describe, expect, it } from "vitest";
import { bindingForBytes } from "../../src/main/durable-export";

import { PRIMER_EXPORT_CHANNELS, type PrimerExportWriteResponse } from "../../src/shared/ipc";
import type { ExportFilePort } from "../../src/main/durable-export";
import { registerPrimerExportIpc } from "../../src/main/primer-export-ipc";

const TRUSTED_EVENT = Object.freeze({ kind: "trusted" });
const UNTRUSTED_EVENT = Object.freeze({ kind: "untrusted" });
const TARGET = "/tmp/primers.txt";
const VALID_TEXT = "fragment_2_forward\tTTTTTTTTTTAAAAAAAAAA\tForward\t20\t58.0 °C\t10.0%\t1-10\n";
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
  readonly purposes: Array<"primer-export" | undefined> = [];
  savePath: string | null = TARGET;

  async pickSavePath(suggestedName: string, purpose?: "primer-export"): Promise<string | null> {
    this.suggestedNames.push(suggestedName);
    this.purposes.push(purpose);
    return this.savePath;
  }
}

/** In-memory durable-write port that records the step order. */
class FakeFiles implements ExportFilePort {
  readonly contents = new Map<string, Uint8Array>();
  readonly writes: Array<{ readonly path: string; readonly bytes: Uint8Array }> = [];
  readonly steps: string[] = [];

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
    this.steps.push("writeFile");
    this.writes.push({ path: targetPath, bytes: new Uint8Array(bytes) });
    this.contents.set(targetPath, new Uint8Array(bytes));
  }

  fsyncFile(_targetPath: string): void {
    this.steps.push("fsyncFile");
  }

  fsyncDirectory(_directory: string): void {
    this.steps.push("fsyncDirectory");
  }

  rename(from: string, to: string): void {
    this.steps.push("rename");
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
}

function setup(): {
  readonly registrar: FakeRegistrar;
  readonly dialogs: FakeDialogs;
  readonly files: FakeFiles;
} {
  const registrar = new FakeRegistrar();
  const dialogs = new FakeDialogs();
  const files = new FakeFiles();
  registerPrimerExportIpc({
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
): Promise<PrimerExportWriteResponse> {
  return (await registrar.invoke(
    PRIMER_EXPORT_CHANNELS.write,
    event,
    payload,
  )) as PrimerExportWriteResponse;
}

describe("primer export IPC", () => {
  it("registers exactly the primer export channel", () => {
    const { registrar } = setup();
    expect([...registrar.handlers.keys()]).toEqual([PRIMER_EXPORT_CHANNELS.write]);
  });

  it("refuses an untrusted sender before the save sheet opens", async () => {
    const { registrar, dialogs, files } = setup();
    const response = await invoke(
      registrar,
      { suggestedFileName: "primers.txt", text: VALID_TEXT },
      UNTRUSTED_EVENT,
    );
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(dialogs.suggestedNames).toEqual([]);
    expect(files.writes).toEqual([]);
  });

  it("refuses a malformed payload", async () => {
    const { registrar, dialogs, files } = setup();
    const response = await invoke(registrar, {
      suggestedFileName: "../primers.txt",
      text: VALID_TEXT,
    });
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(dialogs.suggestedNames).toEqual([]);
    expect(files.writes).toEqual([]);
  });

  it("refuses an existing target larger than any order can produce", async () => {
    const { registrar, files } = setup();
    files.contents.set(TARGET, new Uint8Array(64 * 1024 * 1024 + 1));
    const response = await invoke(registrar, {
      suggestedFileName: "primers.txt",
      text: VALID_TEXT,
    });
    expect(response).toMatchObject({ ok: false, code: "file-too-large" });
    expect(response.ok).toBe(false);
  });

  it("reports cancellation without writing", async () => {
    const { registrar, dialogs, files } = setup();
    dialogs.savePath = null;
    const response = await invoke(registrar, {
      suggestedFileName: "primers.txt",
      text: VALID_TEXT,
    });
    expect(response).toMatchObject({ ok: false, code: "cancelled" });
    expect(files.writes).toEqual([]);
  });

  it("writes the exact text through the durable order and returns only its base name", async () => {
    const { registrar, dialogs, files } = setup();
    files.contents.set(TARGET, new TextEncoder().encode("previous order\n"));
    const response = await invoke(registrar, {
      suggestedFileName: "primers.txt",
      text: VALID_TEXT,
    });
    expect(dialogs.suggestedNames).toEqual(["primers.txt"]);
    expect(dialogs.purposes).toEqual(["primer-export"]);
    expect(response).toEqual({ ok: true, fileName: "primers.txt" });
    expect(JSON.stringify(response)).not.toContain(TARGET);
    expect(files.steps).toEqual(DURABLE_ORDER);
    expect(files.writes).toHaveLength(1);
    expect(files.textAt(TARGET)).toBe(VALID_TEXT);
    expect([...files.contents.keys()]).toEqual([TARGET]);
  });
});
