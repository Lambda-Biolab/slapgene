import { describe, expect, it, vi } from "vitest";

import {
  OS_OPEN_CHANNELS,
  type DocumentOpenAnyResponse,
  type OperationResponse,
} from "../../src/shared/ipc";
import { registerOsOpenIpc } from "../../src/main/os-open-ipc";

const TRUSTED_EVENT = Object.freeze({ kind: "trusted-event" });
const UNTRUSTED_EVENT = Object.freeze({ kind: "untrusted-event" });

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

const cancelled: DocumentOpenAnyResponse = {
  ok: false,
  code: "cancelled",
  message: "cancelled",
  diagnostics: [],
};

function setup(openRequest?: (requestId: string) => Promise<DocumentOpenAnyResponse>) {
  const registrar = new FakeRegistrar();
  const ready: string[] = [];
  const opened: string[] = [];
  registerOsOpenIpc({
    handle: (channel, listener) => {
      registrar.handle(channel, listener);
    },
    isTrustedSender: (event) => event === TRUSTED_EVENT,
    reportReady: () => ready.push("ready"),
    openRequest: async (requestId) => {
      opened.push(requestId);
      return openRequest === undefined ? cancelled : openRequest(requestId);
    },
  });
  return { registrar, ready, opened };
}

describe("OS open IPC", () => {
  it("registers the ready and open channels only", () => {
    const { registrar } = setup();
    expect([...registrar.handlers.keys()].sort()).toEqual(
      [OS_OPEN_CHANNELS.ready, OS_OPEN_CHANNELS.open].sort(),
    );
  });

  it("accepts the trusted ready acknowledgement without a payload", async () => {
    const { registrar, ready } = setup();
    const response = (await registrar.invoke(
      OS_OPEN_CHANNELS.ready,
      TRUSTED_EVENT,
    )) as OperationResponse;
    expect(response).toEqual({ ok: true });
    expect(ready).toEqual(["ready"]);
  });

  it("refuses an untrusted ready acknowledgement", async () => {
    const { registrar, ready } = setup();
    const response = await registrar.invoke(OS_OPEN_CHANNELS.ready, UNTRUSTED_EVENT);
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(ready).toEqual([]);
  });

  it("forwards only a valid opaque request id and returns the service response", async () => {
    const { registrar, opened } = setup();
    const response = await registrar.invoke(OS_OPEN_CHANNELS.open, TRUSTED_EVENT, {
      requestId: "os_open_1",
    });
    expect(response).toEqual(cancelled);
    expect(opened).toEqual(["os_open_1"]);
  });

  it("refuses an untrusted open without calling the service", async () => {
    const { registrar, opened } = setup();
    const response = await registrar.invoke(OS_OPEN_CHANNELS.open, UNTRUSTED_EVENT, {
      requestId: "os_open_1",
    });
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(opened).toEqual([]);
  });

  it.each([
    ["a non-object payload", "not-an-object"],
    ["an empty request id", { requestId: "" }],
    ["an over-long request id", { requestId: "a".repeat(129) }],
    ["a request id with whitespace", { requestId: "os open" }],
    ["a smuggled path field", { requestId: "os_open_1", path: "/tmp/secret.sdna" }],
    ["a path-only payload", { path: "/tmp/secret.sdna" }],
  ])("refuses %s without calling the service", async (_label, payload) => {
    const { registrar, opened } = setup();
    const response = await registrar.invoke(OS_OPEN_CHANNELS.open, TRUSTED_EVENT, payload);
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(opened).toEqual([]);
  });

  it("does not relay an internal error that could contain a path", async () => {
    const { registrar } = setup(async () => {
      throw new Error("EACCES: permission denied, open '/private/secret/plasmid.sdna'");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await registrar.invoke(OS_OPEN_CHANNELS.open, TRUSTED_EVENT, {
        requestId: "os_open_1",
      });
      expect(response).toMatchObject({ ok: false, code: "internal-error" });
      expect(JSON.stringify(response)).not.toContain("/private/secret");
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });
});
