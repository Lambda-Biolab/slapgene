import { describe, expect, it, vi } from "vitest";
import { registerTraceIpc } from "../../src/main/trace-ipc";
import {
  TRACE_MAX_BYTES,
  createTraceImportService,
  type TraceDialogPort,
  type TraceFilePort,
} from "../../src/main/trace-service";

const PATH = "/home/tester/reads/sample.ab1";
const BYTES = new Uint8Array([0x41, 0x42, 0x49, 0x46]);

function ports(overrides: {
  readonly pick?: () => Promise<string | null>;
  readonly statSize?: (path: string) => number | null;
  readonly readFile?: (path: string) => Uint8Array;
}): { readonly dialogs: TraceDialogPort; readonly files: TraceFilePort } {
  return {
    dialogs: {
      pickTraceOpenPath: overrides.pick ?? (async () => PATH),
    },
    files: {
      statSize: overrides.statSize ?? (() => BYTES.length),
      readFile: overrides.readFile ?? (() => BYTES),
    },
  };
}

describe("trace import service", () => {
  it("returns bytes and a base name, never a path", async () => {
    const service = createTraceImportService(ports({}));
    const response = await service.import();
    expect(response).toEqual({
      ok: true,
      fileName: "sample.ab1",
      data: Buffer.from(BYTES).toString("base64"),
    });
    expect(JSON.stringify(response)).not.toContain("/home/tester");
  });

  it("reports cancellation without reading a file", async () => {
    const readFile = vi.fn(() => BYTES);
    const service = createTraceImportService(ports({ pick: async () => null, readFile }));
    await expect(service.import()).resolves.toMatchObject({ ok: false, code: "cancelled" });
    expect(readFile).not.toHaveBeenCalled();
  });

  it("refuses a file above the byte ceiling before reading it", async () => {
    const readFile = vi.fn(() => BYTES);
    const service = createTraceImportService(
      ports({ statSize: () => TRACE_MAX_BYTES + 1, readFile }),
    );
    await expect(service.import()).resolves.toMatchObject({ ok: false, code: "file-too-large" });
    expect(readFile).not.toHaveBeenCalled();
  });

  it("refuses a file that grows past the ceiling between stat and read", async () => {
    const service = createTraceImportService(
      ports({ statSize: () => 1, readFile: () => new Uint8Array(TRACE_MAX_BYTES + 1) }),
    );
    const response = await service.import();
    expect(response).toMatchObject({ ok: false, code: "file-too-large" });
    if (response.ok) throw new Error("the grown file was accepted");
    expect(response.message).toContain(String(TRACE_MAX_BYTES));
    expect(JSON.stringify(response)).not.toContain("/home/tester");
  });

  it("refuses a missing or unreadable file by name", async () => {
    const missing = createTraceImportService(ports({ statSize: () => null }));
    await expect(missing.import()).resolves.toMatchObject({
      ok: false,
      code: "file-unreadable",
    });
    const unreadable = createTraceImportService(
      ports({
        readFile: () => {
          throw new Error("EACCES /home/tester/reads/sample.ab1");
        },
      }),
    );
    const response = await unreadable.import();
    expect(response).toMatchObject({ ok: false, code: "file-unreadable" });
    expect(JSON.stringify(response)).not.toContain("/home/tester");
  });
});

describe("trace import ipc", () => {
  function harness(trusted: boolean) {
    const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
    const importTrace = vi.fn(async () => ({ ok: true as const, fileName: "a.ab1", data: "QQ==" }));
    registerTraceIpc({
      handle: (channel, listener) => {
        handlers.set(channel, listener);
      },
      isTrustedSender: () => trusted,
      service: { import: importTrace },
    });
    const handler = handlers.get("slapgene:trace-import");
    if (handler === undefined) throw new Error("channel was not registered");
    return { handler, importTrace };
  }

  it("refuses an untrusted sender without reaching the service", async () => {
    const { handler, importTrace } = harness(false);
    await expect(handler({}, undefined)).resolves.toMatchObject({
      ok: false,
      code: "untrusted-sender",
    });
    expect(importTrace).not.toHaveBeenCalled();
  });

  it("rejects a payload and forwards the trusted call", async () => {
    const { handler, importTrace } = harness(true);
    await expect(handler({}, { path: "/etc/passwd" })).resolves.toMatchObject({
      ok: false,
      code: "invalid-payload",
    });
    await expect(handler({}, undefined)).resolves.toMatchObject({ ok: true });
    expect(importTrace).toHaveBeenCalledTimes(1);
  });
});
