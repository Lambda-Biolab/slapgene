import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindingForBytes, type GuardedWritePort } from "../../src/main/durable-export";

import { HISTORY_CHANNELS, type HistoryExportResponse } from "../../src/shared/ipc";
import { registerHistoryIpc } from "../../src/main/history-ipc";
import { createNodeFilePort } from "../../src/main/node-ports";
import type { FileBinding } from "@slapgene/formats";
import { historyPrintHtml } from "../../src/renderer/src/history-print-model";

const TRUSTED_EVENT = Object.freeze({ kind: "trusted-event" });
const UNTRUSTED_EVENT = Object.freeze({ kind: "untrusted-event" });
const DIALOG_PATH = "/tmp/opengene-history.txt";
const DURABLE_ORDER = ["writeFile", "fsyncFile", "fsyncDirectory", "rename", "fsyncDirectory"];

const TEMP_ROOTS: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-history-"));
  TEMP_ROOTS.push(root);
  return root;
}

afterEach(() => {
  for (const root of TEMP_ROOTS.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * In-memory durable-write port. The previous file is seeded so a failed write
 * can be shown to leave its bytes exactly as they were.
 */
class MemoryFiles implements GuardedWritePort {
  readonly contents: Map<string, Uint8Array>;
  readonly steps: string[] = [];
  readonly writes: string[] = [];
  failAt: "writeFile" | "rename" | null = null;

  constructor(initial: Readonly<Record<string, string>> = {}) {
    this.contents = new Map(
      Object.entries(initial).map(([targetPath, text]) => [
        targetPath,
        new TextEncoder().encode(text),
      ]),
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

function setup(
  input: {
    readonly savePath?: string | null;
    readonly files?: GuardedWritePort;
    readonly print?: Parameters<typeof registerHistoryIpc>[0]["print"];
    readonly sourceBinding?: (documentId: string) => FileBinding | null;
  } = {},
): {
  readonly registrar: FakeRegistrar;
  readonly pickTextSavePath: ReturnType<typeof vi.fn>;
  readonly files: GuardedWritePort;
  readonly handle: ReturnType<typeof registerHistoryIpc>;
} {
  const registrar = new FakeRegistrar();
  const pickTextSavePath = vi.fn(async () =>
    input.savePath === undefined ? DIALOG_PATH : input.savePath,
  );
  const files = input.files ?? new MemoryFiles();
  const handle = registerHistoryIpc({
    handle: (channel, listener) => {
      registrar.handle(channel, listener);
    },
    isTrustedSender: (event) => event === TRUSTED_EVENT,
    dialogs: { pickTextSavePath },
    files,
    ...(input.sourceBinding === undefined ? {} : { sourceBinding: input.sourceBinding }),
    ...(input.print === undefined ? {} : { print: input.print }),
  });
  return { registrar, pickTextSavePath, files, handle };
}

function response(value: unknown): HistoryExportResponse {
  return value as HistoryExportResponse;
}

describe("History export IPC", () => {
  it("registers exactly the export and History-only print channels", () => {
    const { registrar } = setup();
    expect([...registrar.handlers.keys()]).toEqual([
      HISTORY_CHANNELS.exportText,
      HISTORY_CHANNELS.print,
    ]);
  });

  it("returns a History-only print handle without a print port and refuses the channel", async () => {
    const { registrar, handle, files } = setup();
    expect([...registrar.handlers.keys()]).toEqual([
      HISTORY_CHANNELS.exportText,
      HISTORY_CHANNELS.print,
    ]);
    const result = response(
      await handle.printHistory({ html: "<html>history</html>", mode: "print" }),
    );
    expect(result).toMatchObject({ ok: false, code: "history.print-unavailable" });
    await expect(
      registrar.invoke(HISTORY_CHANNELS.print, TRUSTED_EVENT, {
        html: "<html>history</html>",
        mode: "print",
      }),
    ).resolves.toEqual({
      ok: false,
      code: "history.print-unavailable",
      message: "History printing is not wired in this build",
    });
    await expect(
      registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, { text: "1 Initial 4 bp\n" }),
    ).resolves.toEqual({ ok: true, characters: 15 });
    expect((files as MemoryFiles).textAt(DIALOG_PATH)).toBe("1 Initial 4 bp\n");
  });

  it("sender-checks print before any dialog, renderer or write work", async () => {
    const files = new MemoryFiles();
    const printHtml = vi.fn(async () => "printed" as const);
    const renderPdf = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const pickHistoryPdfPath = vi.fn(async () => "/tmp/opengene-history.pdf");
    const { registrar } = setup({
      files,
      print: {
        renderer: { printHtml, renderPdf },
        dialogs: { pickHistoryPdfPath },
        files,
      },
    });
    await expect(
      registrar.invoke(HISTORY_CHANNELS.print, UNTRUSTED_EVENT, {
        html: "<html>history</html>",
        mode: "print",
      }),
    ).rejects.toThrow("untrusted IPC sender");
    await expect(
      registrar.invoke(HISTORY_CHANNELS.print, UNTRUSTED_EVENT, {
        html: "<html>history</html>",
        mode: "pdf",
      }),
    ).rejects.toThrow("untrusted IPC sender");
    expect(printHtml).not.toHaveBeenCalled();
    expect(renderPdf).not.toHaveBeenCalled();
    expect(pickHistoryPdfPath).not.toHaveBeenCalled();
    expect(files.steps).toEqual([]);
  });

  it("keeps print content to the escaped History projection before rendering", async () => {
    const files = new MemoryFiles();
    const printHtml = vi.fn(async () => "printed" as const);
    const pickHistoryPdfPath = vi.fn(async () => "/tmp/opengene-history.pdf");
    const { registrar } = setup({
      files,
      print: {
        renderer: {
          printHtml,
          renderPdf: async () => new Uint8Array([1]),
        },
        dialogs: { pickHistoryPdfPath },
        files,
      },
    });
    for (const html of [
      "<html><script>alert(1)</script></html>",
      '<html><img src="https://example.com/x"></html>',
      '<html><a onclick="x()">history</a></html>',
      "<html><style>body{background:url(https://example.com)}</style></html>",
      "<html><head><style></ style>@import url(https://example.com/x.css)</style></head></html>",
      "<html><head><style></style\u000b>@import url(https://example.com/x.css)</style></head></html>",
      "<html><head><style></style\u00a0>@import url(https://example.com/x.css)</style></head></html>",
      "< style></style>",
    ]) {
      const result = response(
        await registrar.invoke(HISTORY_CHANNELS.print, TRUSTED_EVENT, { html, mode: "print" }),
      );
      expect(result).toMatchObject({ ok: false, code: "history.invalid-print" });
      if (!result.ok) expect(result.message).not.toContain(html);
    }
    expect(printHtml).not.toHaveBeenCalled();
    expect(pickHistoryPdfPath).not.toHaveBeenCalled();
    expect(files.steps).toEqual([]);
  });

  it("passes a trusted escaped History print payload to the injected renderer", async () => {
    const files = new MemoryFiles();
    const printHtml = vi.fn(async () => "printed" as const);
    const { registrar } = setup({
      files,
      print: {
        renderer: {
          printHtml,
          renderPdf: async () => new Uint8Array([1]),
        },
        dialogs: { pickHistoryPdfPath: async () => "/tmp/opengene-history.pdf" },
        files,
      },
    });
    const html =
      '<!doctype html><html><head><meta charset="utf-8"><title>History</title><style>body{margin:0}.history-print-page__text{white-space:pre-wrap}</style></head><body><section class="history-print-page" data-page="1" data-total-pages="1"><pre class="history-print-page__text">1 Initial 4 bp</pre></section></body></html>';
    await expect(
      registrar.invoke(HISTORY_CHANNELS.print, TRUSTED_EVENT, { html, mode: "print" }),
    ).resolves.toEqual({ ok: true, mode: "print", characters: html.length });
    expect(printHtml).toHaveBeenCalledWith(html);
  });

  it("accepts the generated escaped History print document HTML", async () => {
    const files = new MemoryFiles();
    const printHtml = vi.fn(async () => "printed" as const);
    const { registrar } = setup({
      files,
      print: {
        renderer: { printHtml, renderPdf: async () => new Uint8Array([1]) },
        dialogs: { pickHistoryPdfPath: async () => "/tmp/opengene-history.pdf" },
        files,
      },
    });
    const text = "1 Initial <draft> 4 bp\n  1.1 Child 4 bp";
    const html = historyPrintHtml({
      title: "History",
      text,
      pages: [
        {
          pageNumber: 1,
          totalPages: 2,
          lines: ["1 Initial <draft> 4 bp"],
          text: "1 Initial <draft> 4 bp",
        },
        { pageNumber: 2, totalPages: 2, lines: ["  1.1 Child 4 bp"], text: "  1.1 Child 4 bp" },
      ],
    });
    await expect(
      registrar.invoke(HISTORY_CHANNELS.print, TRUSTED_EVENT, { html, mode: "print" }),
    ).resolves.toEqual({ ok: true, mode: "print", characters: html.length });
    expect(printHtml).toHaveBeenCalledWith(html);
    expect(html).toContain("1 Initial &lt;draft&gt; 4 bp");
  });

  it("refuses an untrusted sender before the dialog or the write", async () => {
    const files = new MemoryFiles();
    const { registrar, pickTextSavePath } = setup({ files });
    await expect(
      registrar.invoke(HISTORY_CHANNELS.exportText, UNTRUSTED_EVENT, { text: "1 Initial" }),
    ).rejects.toThrow("untrusted IPC sender");
    expect(pickTextSavePath).not.toHaveBeenCalled();
    expect(files.steps).toEqual([]);
  });

  it("refuses empty, non-string and oversized text without opening the dialog", async () => {
    const files = new MemoryFiles();
    const { registrar, pickTextSavePath } = setup({ files });
    const invalidPayloads: readonly unknown[] = [
      undefined,
      {},
      { text: "" },
      { text: 7 },
      { text: "x".repeat(10_000_001) },
    ];
    for (const payload of invalidPayloads) {
      const refused = response(
        await registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, payload),
      );
      expect(refused.ok).toBe(false);
      if (!refused.ok) {
        expect(refused.code).toBe("history.invalid-text");
        expect(refused.message).not.toContain(DIALOG_PATH);
      }
    }
    expect(pickTextSavePath).not.toHaveBeenCalled();
    expect(files.steps).toEqual([]);
  });

  it("writes UTF-8 through the durable order and reports the text length", async () => {
    const files = new MemoryFiles({ [DIALOG_PATH]: "previous history\n" });
    const { registrar, pickTextSavePath } = setup({ files });
    const text = "1 café 4 bp\n  1.1 café child 2 bp\n";
    const result = response(
      await registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, { text }),
    );
    expect(result).toEqual({ ok: true, characters: text.length });
    expect(pickTextSavePath).toHaveBeenCalledTimes(1);
    // The target changes only at the rename; the temporary sibling is gone.
    expect(files.steps).toEqual(DURABLE_ORDER);
    expect(files.writes).toHaveLength(1);
    expect(files.textAt(DIALOG_PATH)).toBe(text);
    expect([...files.contents.keys()]).toEqual([DIALOG_PATH]);
  });

  it("ignores a path smuggled into the renderer payload", async () => {
    const files = new MemoryFiles({ [DIALOG_PATH]: "previous history\n" });
    const { registrar } = setup({ files });
    const result = response(
      await registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, {
        text: "1 Initial 4 bp\n",
        path: "/etc/passwd",
      }),
    );
    expect(result.ok).toBe(true);
    expect([...files.contents.keys()]).toEqual([DIALOG_PATH]);
  });

  it("reports cancellation without touching the destination", async () => {
    const { registrar } = setup({ savePath: null });
    const cancelledResult = response(
      await registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, {
        text: "1 Initial 4 bp\n",
      }),
    );
    expect(cancelledResult).toMatchObject({ ok: false, code: "history.cancelled" });
    if (!cancelledResult.ok) expect(cancelledResult.message).not.toContain(DIALOG_PATH);
  });

  it.each(["writeFile", "rename"] as const)(
    "keeps the destination bytes when the %s step fails",
    async (failurePoint) => {
      const files = new MemoryFiles({ [DIALOG_PATH]: "previous history\n" });
      files.failAt = failurePoint;
      const { registrar } = setup({ files });

      const failedResult = response(
        await registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, {
          text: "1 Initial 4 bp\n",
        }),
      );

      expect(failedResult).toMatchObject({
        ok: false,
        code: "history.write-failed",
        message: "The History text file could not be written",
      });
      expect(JSON.stringify(failedResult)).not.toContain(DIALOG_PATH);
      expect(files.textAt(DIALOG_PATH)).toBe("previous history\n");
      expect([...files.contents.keys()]).toEqual([DIALOG_PATH]);
    },
  );

  it("replaces a symlink target entry without following it", async () => {
    const root = tempRoot();
    const outside = path.join(root, "outside.txt");
    const target = path.join(root, "history.txt");
    writeFileSync(outside, "outside original\n");
    symlinkSync(outside, target);
    const { registrar } = setup({ savePath: target, files: createNodeFilePort() });

    const result = response(
      await registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, {
        text: "1 Initial 4 bp\n",
      }),
    );

    expect(result).toEqual({ ok: true, characters: 15 });
    expect(lstatSync(target).isSymbolicLink()).toBe(false);
    expect(readFileSync(outside, "utf8")).toBe("outside original\n");
    expect(readFileSync(target, "utf8")).toBe("1 Initial 4 bp\n");
  });

  it("leaves the destination untouched when the real writer cannot replace it", async () => {
    const root = tempRoot();
    // The chosen target is a directory, so the production rename rejects after
    // the temporary file has been written and fsynced.
    const target = path.join(root, "history.txt");
    mkdirSync(target);
    const { registrar } = setup({ savePath: target, files: createNodeFilePort() });

    const result = response(
      await registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, {
        text: "1 Initial 4 bp\n",
      }),
    );
    expect(result).toMatchObject({ ok: false, code: "history.write-failed" });
    // No partial text file replaced the destination, and no temporary remains.
    expect(statSync(target).isDirectory()).toBe(true);
    expect(readdirSync(target)).toEqual([]);
    expect(readdirSync(root)).toEqual(["history.txt"]);
  });
});

function aliasTarget(
  root: string,
  source: string,
  aliasKind: "source" | "symlink" | "hardlink",
): string {
  if (aliasKind === "source") return source;
  return path.join(root, aliasKind === "symlink" ? "alias.txt" : "hard.txt");
}

describe("History export guarded target safety", () => {
  it.each(["source", "symlink", "hardlink"] as const)(
    "refuses to overwrite its active source through a %s alias",
    async (aliasKind) => {
      const root = tempRoot();
      const source = path.join(root, "source.txt");
      writeFileSync(source, "active source\n");
      const target = aliasTarget(root, source, aliasKind);
      if (aliasKind === "symlink") symlinkSync(source, target);
      if (aliasKind === "hardlink") linkSync(source, target);
      const files = createNodeFilePort();
      const captured = files.captureFile(source);
      expect(captured.status).toBe("captured");
      if (captured.status !== "captured") return;
      const { registrar } = setup({
        savePath: target,
        files,
        sourceBinding: (documentId) => (documentId === "session-active" ? captured.binding : null),
      });

      const result = response(
        await registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, {
          text: "1 Initial 4 bp\n",
          documentId: "session-active",
        }),
      );

      expect(result).toMatchObject({
        ok: false,
        code: "history.write-failed",
        reason: "target-aliased",
      });
      expect(readFileSync(source, "utf8")).toBe("active source\n");
      expect(JSON.stringify(result)).not.toContain(root);
      if (aliasKind === "symlink") expect(lstatSync(target).isSymbolicLink()).toBe(true);
      const expectedFiles =
        aliasKind === "source"
          ? ["source.txt"]
          : aliasKind === "symlink"
            ? ["alias.txt", "source.txt"]
            : ["hard.txt", "source.txt"];
      expect(readdirSync(root).sort()).toEqual(expectedFiles);
    },
  );

  it("refuses a target edited between the dialog selection and commit", async () => {
    const root = tempRoot();
    const target = path.join(root, "history.txt");
    writeFileSync(target, "previous history\n");
    const nodeFiles = createNodeFilePort();
    let mutated = false;
    const files: GuardedWritePort = {
      ...nodeFiles,
      fsyncDirectory(directory: string): void {
        if (!mutated) {
          mutated = true;
          writeFileSync(target, "external edit\n");
        }
        nodeFiles.fsyncDirectory(directory);
      },
    };
    const { registrar } = setup({ savePath: target, files });

    const result = response(
      await registrar.invoke(HISTORY_CHANNELS.exportText, TRUSTED_EVENT, {
        text: "1 Initial 4 bp\n",
      }),
    );

    expect(result).toMatchObject({
      ok: false,
      code: "history.write-failed",
      reason: "target-changed",
    });
    expect(readFileSync(target, "utf8")).toBe("external edit\n");
    expect(readdirSync(root)).toEqual(["history.txt"]);
  });
});
