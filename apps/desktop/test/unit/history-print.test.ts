import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindingForBytes, type GuardedWritePort } from "../../src/main/durable-export";

import { printHistory, type HistoryPrintOptions } from "../../src/main/history-print";
import { createNodeFilePort } from "../../src/main/node-ports";
import { historyPrintHtml } from "../../src/renderer/src/history-print-model";
import type { HistoryPrintResponse } from "../../src/shared/ipc";

const TEMP_ROOTS: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-history-print-"));
  TEMP_ROOTS.push(root);
  return root;
}

afterEach(() => {
  for (const root of TEMP_ROOTS.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

class MemoryFiles implements GuardedWritePort {
  readonly contents = new Map<string, Uint8Array>();
  readonly steps: string[] = [];
  failAt: "writeFile" | "rename" | null = null;

  constructor(initial: Readonly<Record<string, string>> = {}) {
    for (const [target, text] of Object.entries(initial)) {
      this.contents.set(target, new TextEncoder().encode(text));
    }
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
    this.contents.delete(targetPath);
  }

  private record(step: string): void {
    this.steps.push(step);
    if (this.failAt === step) throw new Error(`simulated failure at ${step}`);
  }
}

function setup(
  overrides: {
    readonly renderOutcome?: "printed" | "cancelled";
    readonly renderError?: boolean;
    readonly pdfBytes?: Uint8Array;
    readonly pdfError?: boolean;
    readonly path?: string | null;
    readonly dialogError?: boolean;
    readonly files?: MemoryFiles;
  } = {},
): {
  readonly options: HistoryPrintOptions;
  readonly printHtml: ReturnType<typeof vi.fn>;
  readonly renderPdf: ReturnType<typeof vi.fn>;
  readonly pickHistoryPdfPath: ReturnType<typeof vi.fn>;
  readonly files: MemoryFiles;
} {
  const files = overrides.files ?? new MemoryFiles();
  const pdfBytes = overrides.pdfBytes ?? new TextEncoder().encode("%PDF-1.7 fixture");
  const printHtml = vi.fn(async () => {
    if (overrides.renderError === true) throw new Error("printer failed");
    return overrides.renderOutcome ?? "printed";
  });
  const renderPdf = vi.fn(async () => {
    if (overrides.pdfError === true) throw new Error("renderer failed");
    return pdfBytes;
  });
  const pickHistoryPdfPath = vi.fn(async () => {
    if (overrides.dialogError === true) throw new Error("dialog failed");
    return overrides.path === undefined ? "/tmp/opengene-history.pdf" : overrides.path;
  });
  const options: HistoryPrintOptions = {
    renderer: { printHtml, renderPdf },
    dialogs: { pickHistoryPdfPath },
    files,
  };
  return { options, printHtml, renderPdf, pickHistoryPdfPath, files };
}

function response(value: HistoryPrintResponse): HistoryPrintResponse {
  return value;
}

describe("History-only print and PDF helper", () => {
  it("prints the paginated HTML through the injected printer port", async () => {
    const { options, printHtml } = setup();
    const result = response(
      await printHistory(options, { html: "<html>history</html>", mode: "print" }),
    );
    expect(result).toEqual({
      ok: true,
      mode: "print",
      characters: "<html>history</html>".length,
    });
    expect(printHtml).toHaveBeenCalledWith("<html>history</html>");
  });

  it("reports print cancellation and printer errors by name", async () => {
    const cancelled = setup({ renderOutcome: "cancelled" });
    expect(
      response(
        await printHistory(cancelled.options, { html: "<html>history</html>", mode: "print" }),
      ),
    ).toMatchObject({ ok: false, code: "history.print-cancelled" });

    const failed = setup({ renderError: true });
    expect(
      response(await printHistory(failed.options, { html: "<html>history</html>", mode: "print" })),
    ).toMatchObject({ ok: false, code: "history.print-failed" });
  });

  it("refuses invalid payloads before opening a dialog or printer", async () => {
    const { options, printHtml, renderPdf, pickHistoryPdfPath } = setup();
    const invalidPayloads: readonly unknown[] = [
      undefined,
      null,
      {},
      { html: "", mode: "print" },
      { html: "x".repeat(10_000_001), mode: "print" },
      { html: "<html></html>", mode: "preview" },
    ];
    for (const payload of invalidPayloads) {
      const result = response(await printHistory(options, payload));
      expect(result).toMatchObject({ ok: false, code: "history.invalid-print" });
    }
    expect(printHtml).not.toHaveBeenCalled();
    expect(renderPdf).not.toHaveBeenCalled();
    expect(pickHistoryPdfPath).not.toHaveBeenCalled();
  });

  it("writes PDF bytes through the durable port after choosing the path", async () => {
    const files = new MemoryFiles({ "/tmp/opengene-history.pdf": "old pdf" });
    const pdfBytes = new TextEncoder().encode("%PDF-1.7 new");
    const { options, renderPdf, pickHistoryPdfPath } = setup({ files, pdfBytes });
    const html = "<html>history</html>";
    const result = response(await printHistory(options, { html, mode: "pdf" }));
    expect(result).toEqual({ ok: true, mode: "pdf", bytes: pdfBytes.length });
    expect(pickHistoryPdfPath).toHaveBeenCalledWith("history.pdf");
    expect(renderPdf).toHaveBeenCalledWith(html);
    expect(files.steps).toEqual([
      "writeFile",
      "fsyncFile",
      "fsyncDirectory",
      "rename",
      "fsyncDirectory",
    ]);
    expect(new TextDecoder().decode(files.contents.get("/tmp/opengene-history.pdf"))).toBe(
      "%PDF-1.7 new",
    );
    expect([...files.contents.keys()]).toEqual(["/tmp/opengene-history.pdf"]);
  });

  it("reports PDF cancellation and renderer errors without writing a file", async () => {
    const cancelledFiles = new MemoryFiles();
    const cancelled = setup({ files: cancelledFiles, path: null });
    const cancelledResult = response(
      await printHistory(cancelled.options, { html: "<html></html>", mode: "pdf" }),
    );
    expect(cancelledResult).toMatchObject({ ok: false, code: "history.pdf-cancelled" });
    expect(cancelledResult.ok ? "" : cancelledResult.message).not.toContain("opengene-history");
    expect(cancelledFiles.steps).toEqual([]);

    const failedFiles = new MemoryFiles();
    const failed = setup({ files: failedFiles, pdfError: true });
    expect(
      response(await printHistory(failed.options, { html: "<html></html>", mode: "pdf" })),
    ).toMatchObject({ ok: false, code: "history.pdf-failed" });
    expect(failedFiles.steps).toEqual([]);

    const dialogFailed = setup({ dialogError: true });
    expect(
      response(await printHistory(dialogFailed.options, { html: "<html></html>", mode: "pdf" })),
    ).toMatchObject({ ok: false, code: "history.pdf-failed" });
  });

  it("preserves the previous PDF when the durable write fails", async () => {
    const files = new MemoryFiles({ "/tmp/opengene-history.pdf": "old pdf" });
    files.failAt = "rename";
    const { options } = setup({ files });
    const failedResult = response(
      await printHistory(options, { html: "<html></html>", mode: "pdf" }),
    );
    expect(failedResult).toMatchObject({ ok: false, code: "history.pdf-write-failed" });
    expect(JSON.stringify(failedResult)).not.toContain("/tmp/opengene-history.pdf");
    expect(new TextDecoder().decode(files.contents.get("/tmp/opengene-history.pdf"))).toBe(
      "old pdf",
    );
    expect([...files.contents.keys()]).toEqual(["/tmp/opengene-history.pdf"]);
  });

  it("writes the exact rendered PDF bytes for escaped paginated History HTML", async () => {
    const pages = [
      {
        pageNumber: 1,
        totalPages: 2,
        lines: ["1 Initial <draft> 4 bp"],
        text: "1 Initial <draft> 4 bp",
      },
      { pageNumber: 2, totalPages: 2, lines: ["  1.1 Child 4 bp"], text: "  1.1 Child 4 bp" },
    ];
    const html = historyPrintHtml({
      title: "History <x>",
      text: pages.map((page) => page.text).join("\n"),
      pages,
    });
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x00, 0xff]);
    const { options, renderPdf, files } = setup({ pdfBytes });

    const result = response(await printHistory(options, { html, mode: "pdf" }));

    expect(result).toEqual({ ok: true, mode: "pdf", bytes: pdfBytes.length });
    expect(renderPdf).toHaveBeenCalledWith(html);
    expect(html).toContain("1 Initial &lt;draft&gt; 4 bp");
    expect(html).toContain("<title>History &lt;x&gt;</title>");
    expect(
      new Uint8Array(files.contents.get("/tmp/opengene-history.pdf") ?? new Uint8Array()),
    ).toEqual(pdfBytes);
  });

  it("works with the real durable file port in a temporary directory", async () => {
    const root = tempRoot();
    const target = path.join(root, "history.pdf");
    writeFileSync(target, "old");
    const bytes = new TextEncoder().encode("%PDF-1.7 real");
    const renderer = {
      printHtml: async (): Promise<"printed"> => "printed",
      renderPdf: async (): Promise<Uint8Array> => bytes,
    };
    // Imported lazily so the test exercises the same node port the export uses.
    const { createNodeFilePort } = await import("../../src/main/node-ports");
    const result = response(
      await printHistory(
        {
          renderer,
          dialogs: { pickHistoryPdfPath: async () => target },
          files: createNodeFilePort(),
        },
        { html: "<html></html>", mode: "pdf" },
      ),
    );
    expect(result).toEqual({ ok: true, mode: "pdf", bytes: bytes.length });
    expect(new Uint8Array(readFileSync(target))).toEqual(bytes);
    expect(readdirSync(root)).toEqual(["history.pdf"]);
  });
});

describe("History PDF guarded target safety", () => {
  it("refuses a source alias before rendering", async () => {
    const root = tempRoot();
    const source = path.join(root, "source.txt");
    const alias = path.join(root, "alias.pdf");
    writeFileSync(source, "source bytes");
    symlinkSync(source, alias);
    const files = createNodeFilePort();
    const captured = files.captureFile(source);
    if (captured.status !== "captured") throw new Error("capture failed");
    const renderPdf = vi.fn(async () => new TextEncoder().encode("%PDF-1.7 new"));
    const options: HistoryPrintOptions = {
      files,
      sourceBinding: (documentId) => (documentId === "history-session" ? captured.binding : null),
      dialogs: { pickHistoryPdfPath: async () => alias },
      renderer: { printHtml: async () => "printed", renderPdf },
    };

    const result = response(
      await printHistory(options, {
        html: "<html>history</html>",
        mode: "pdf",
        documentId: "history-session",
      }),
    );

    expect(result).toMatchObject({
      ok: false,
      code: "history.pdf-write-failed",
      reason: "target-aliased",
    });
    expect(renderPdf).not.toHaveBeenCalled();
    expect(readFileSync(source, "utf8")).toBe("source bytes");
    expect(readdirSync(root).sort()).toEqual(["alias.pdf", "source.txt"]);
  });

  it("refuses a missing active source path before rendering", async () => {
    const root = tempRoot();
    const source = path.join(root, "source.txt");
    writeFileSync(source, "source bytes");
    const files = createNodeFilePort();
    const captured = files.captureFile(source);
    if (captured.status !== "captured") throw new Error("capture failed");
    rmSync(source);
    const renderPdf = vi.fn(async () => new TextEncoder().encode("%PDF-1.7 new"));
    const options: HistoryPrintOptions = {
      files,
      sourceBinding: (documentId) => (documentId === "history-session" ? captured.binding : null),
      dialogs: { pickHistoryPdfPath: async () => source },
      renderer: { printHtml: async () => "printed", renderPdf },
    };

    const result = response(
      await printHistory(options, {
        html: "<html>history</html>",
        mode: "pdf",
        documentId: "history-session",
      }),
    );

    expect(result).toMatchObject({
      ok: false,
      code: "history.pdf-write-failed",
      reason: "target-aliased",
    });
    expect(renderPdf).not.toHaveBeenCalled();
    expect(readdirSync(root)).toEqual([]);
  });

  it("refuses a target edited while the PDF renders and keeps the external bytes", async () => {
    const root = tempRoot();
    const target = path.join(root, "history.pdf");
    writeFileSync(target, "old pdf");
    const files = createNodeFilePort();
    const renderPdf = vi.fn(async () => {
      writeFileSync(target, "external pdf");
      return new TextEncoder().encode("%PDF-1.7 new");
    });
    const options: HistoryPrintOptions = {
      files,
      dialogs: { pickHistoryPdfPath: async () => target },
      renderer: { printHtml: async () => "printed", renderPdf },
    };

    const result = response(
      await printHistory(options, { html: "<html>history</html>", mode: "pdf" }),
    );

    expect(result).toMatchObject({
      ok: false,
      code: "history.pdf-write-failed",
      reason: "target-changed",
    });
    expect(readFileSync(target, "utf8")).toBe("external pdf");
    expect(readdirSync(root)).toEqual(["history.pdf"]);
  });

  it("refuses a new PDF target that appears while rendering", async () => {
    const root = tempRoot();
    const target = path.join(root, "history.pdf");
    const files = createNodeFilePort();
    const renderPdf = vi.fn(async () => {
      writeFileSync(target, "external pdf");
      return new TextEncoder().encode("%PDF-1.7 new");
    });
    const options: HistoryPrintOptions = {
      files,
      dialogs: { pickHistoryPdfPath: async () => target },
      renderer: { printHtml: async () => "printed", renderPdf },
    };

    const result = response(
      await printHistory(options, { html: "<html>history</html>", mode: "pdf" }),
    );

    expect(result).toMatchObject({
      ok: false,
      code: "history.pdf-write-failed",
      reason: "target-present",
    });
    expect(readFileSync(target, "utf8")).toBe("external pdf");
    expect(readdirSync(root)).toEqual(["history.pdf"]);
  });
});
