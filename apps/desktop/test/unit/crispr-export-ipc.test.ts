import { describe, expect, it } from "vitest";
import { bindingForBytes } from "../../src/main/durable-export";

import {
  CRISPR_CHANNELS,
  CRISPR_EXPORT_BYTE_LIMIT,
  type CrisprTsvExportResponse,
} from "../../src/shared/ipc";
import { registerCrisprExportIpc } from "../../src/main/crispr-export-ipc";
import type { ExportFilePort } from "../../src/main/durable-export";

const TRUSTED_EVENT = Object.freeze({ kind: "trusted" });
const UNTRUSTED_EVENT = Object.freeze({ kind: "untrusted" });
const TARGET = "/tmp/crispr guides.tsv";
const VALID_TEXT = "Spacer\tPAM\nACGTACGTACGTACGTACGT\tTGG\n";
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

  async pickTsvSavePath(suggestedName: string): Promise<string | null> {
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
  registerCrisprExportIpc({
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
): Promise<CrisprTsvExportResponse> {
  return (await registrar.invoke(
    CRISPR_CHANNELS.exportTsv,
    event,
    payload,
  )) as CrisprTsvExportResponse;
}

describe("CRISPR TSV export IPC", () => {
  it("registers exactly the CRISPR export channel", () => {
    const { registrar } = setup();
    expect([...registrar.handlers.keys()]).toEqual([CRISPR_CHANNELS.exportTsv]);
  });

  it("refuses an untrusted sender before the save sheet opens", async () => {
    const { registrar, dialogs, files } = setup();
    const response = await invoke(
      registrar,
      { suggestedFileName: "pGUIDE guides.tsv", text: VALID_TEXT },
      UNTRUSTED_EVENT,
    );
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(dialogs.suggestedNames).toEqual([]);
    expect(files.writes).toEqual([]);
  });

  it("refuses extra payload keys instead of accepting a smuggled path", async () => {
    const { registrar, dialogs, files } = setup();
    const response = await invoke(registrar, {
      suggestedFileName: "pGUIDE guides.tsv",
      text: VALID_TEXT,
      path: "/etc/passwd",
    });
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(dialogs.suggestedNames).toEqual([]);
    expect(files.writes).toEqual([]);
  });

  it("refuses a path-shaped suggested name on every platform", async () => {
    const { registrar, dialogs, files } = setup();
    for (const suggestedFileName of [
      "../pGUIDE guides.tsv",
      "folder/pGUIDE guides.tsv",
      "folder\\pGUIDE guides.tsv",
      "C:pGUIDE guides.tsv",
      "pGUIDE\u0000guides.tsv",
    ]) {
      const response = await invoke(registrar, { suggestedFileName, text: VALID_TEXT });
      expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    }
    expect(dialogs.suggestedNames).toEqual([]);
    expect(files.writes).toEqual([]);
  });

  it("writes the exact text through the durable order and returns only its base name", async () => {
    const { registrar, dialogs, files } = setup();
    files.contents.set(TARGET, new TextEncoder().encode("previous table\n"));
    const response = await invoke(registrar, {
      suggestedFileName: "pGUIDE guides.tsv",
      text: VALID_TEXT,
    });
    expect(dialogs.suggestedNames).toEqual(["pGUIDE guides.tsv"]);
    expect(response).toEqual({
      ok: true,
      fileName: "crispr guides.tsv",
      bytes: new TextEncoder().encode(VALID_TEXT).byteLength,
    });
    expect(JSON.stringify(response)).not.toContain("/tmp");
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
      files.contents.set(TARGET, new TextEncoder().encode("previous table\n"));
      files.failAt = failurePoint;

      const response = await invoke(registrar, {
        suggestedFileName: "pGUIDE guides.tsv",
        text: VALID_TEXT,
      });

      expect(response).toMatchObject({
        ok: false,
        code: "export-failed",
        message: "The guide table could not be written",
      });
      expect(JSON.stringify(response)).not.toContain(TARGET);
      expect(files.textAt(TARGET)).toBe("previous table\n");
      expect([...files.contents.keys()]).toEqual([TARGET]);
    },
  );

  it("refuses a non-.tsv target without writing", async () => {
    const { registrar, dialogs, files } = setup();
    dialogs.savePath = "/tmp/crispr guides.txt";
    const response = await invoke(registrar, {
      suggestedFileName: "pGUIDE guides.tsv",
      text: VALID_TEXT,
    });
    expect(response).toMatchObject({ ok: false, code: "format-mismatch" });
    expect(files.writes).toEqual([]);
  });

  it("refuses to overwrite a target above the byte limit", async () => {
    const { registrar, files } = setup();
    files.contents.set(TARGET, new Uint8Array(CRISPR_EXPORT_BYTE_LIMIT + 1));
    const response = await invoke(registrar, {
      suggestedFileName: "pGUIDE guides.tsv",
      text: VALID_TEXT,
    });
    expect(response).toMatchObject({ ok: false, code: "file-too-large" });
    expect(files.writes).toEqual([]);
  });

  it("refuses a UTF-8 body above the byte limit before writing", async () => {
    const { registrar, dialogs, files } = setup();
    // Three-byte code points keep the character count under the text bound.
    const text = "\u0800".repeat(Math.ceil((CRISPR_EXPORT_BYTE_LIMIT + 1) / 3));
    expect(text.length).toBeLessThanOrEqual(CRISPR_EXPORT_BYTE_LIMIT);
    const response = await invoke(registrar, {
      suggestedFileName: "pGUIDE guides.tsv",
      text,
    });
    expect(response).toMatchObject({ ok: false, code: "file-too-large" });
    expect(dialogs.suggestedNames).toHaveLength(1);
    expect(files.writes).toEqual([]);
  });

  it("accepts a maximum-scope table larger than four million characters", async () => {
    const { registrar, files } = setup();
    // A 50,000-base scope can find a guide at every position on both strands.
    const row = "ACGT\tTGG\t1\t+\t50.0%\tno\t1.400\t1.000\t0.000\t0.200\t0.200\t0.000\t0.000\n";
    const text = `${"Spacer\tPAM\tPosition\tStrand\tGC %\tPoly-T\tEfficacy\tGC score\tPoly-T penalty\tSeed\tPAM-proximal\tSelf-complement\tHomopolymer\n"}${row.repeat(100_000)}`;
    expect(text.length).toBeGreaterThan(4_000_000);
    const response = await invoke(registrar, {
      suggestedFileName: "pGUIDE guides.tsv",
      text,
    });
    expect(response).toMatchObject({ ok: true, fileName: "crispr guides.tsv" });
    expect(files.writes).toHaveLength(1);
    expect(files.textAt(TARGET)).toBe(text);
  });
});
