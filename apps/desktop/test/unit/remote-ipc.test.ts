import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createRemoteClient, type RemoteTransport } from "../../src/main/remote-client";
import { registerRemoteIpc, type RemoteIpcRegistrar } from "../../src/main/remote-ipc";
import { REMOTE_CHANNEL } from "../../src/main/remote-protocol";

const TRUSTED_EVENT = Object.freeze({ kind: "trusted" });
const UNTRUSTED_EVENT = Object.freeze({ kind: "untrusted" });
const FASTA = new Uint8Array(
  readFileSync(new URL("../fixtures/remote/ensembl-sequence.fasta", import.meta.url)),
);

class FakeRegistrar implements RemoteIpcRegistrar {
  readonly handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();

  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void {
    if (this.handlers.has(channel)) throw new Error(`duplicate channel ${channel}`);
    this.handlers.set(channel, listener);
  }

  async invoke(event: unknown, payload?: unknown): Promise<unknown> {
    const handler = this.handlers.get(REMOTE_CHANNEL);
    if (handler === undefined) throw new Error("remote channel was not registered");
    return handler(event, payload);
  }
}

function setup(calls: string[]) {
  const transport: RemoteTransport = {
    async send(request) {
      calls.push(request.url);
      return {
        status: 200,
        headers: { "content-type": "text/x-fasta" },
        body: FASTA,
      };
    },
  };
  const registrar = new FakeRegistrar();
  registerRemoteIpc({
    handle: (channel, listener) => registrar.handle(channel, listener),
    isTrustedSender: (event) => event === TRUSTED_EVENT,
    client: createRemoteClient({
      transport,
      ids: { documentId: () => "remote_doc_1" },
    }),
  });
  return registrar;
}

describe("remote IPC channel", () => {
  it("registers only the explicit remote operation channel and sends nothing on registration", async () => {
    const calls: string[] = [];
    const registrar = setup(calls);
    expect([...registrar.handlers.keys()]).toEqual([REMOTE_CHANNEL]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toHaveLength(0);
  });

  it("refuses an untrusted sender before the client or transport runs", async () => {
    const calls: string[] = [];
    const registrar = setup(calls);
    const result = await registrar.invoke(UNTRUSTED_EVENT, {
      operation: "ensembl-sequence",
      stableId: "ENST00000646891",
    });
    expect(result).toMatchObject({ ok: false, code: "untrusted-sender", request: null });
    expect(calls).toHaveLength(0);
  });

  it("returns a typed refusal for an invalid payload without sending", async () => {
    const calls: string[] = [];
    const registrar = setup(calls);
    const result = await registrar.invoke(TRUSTED_EVENT, {
      operation: "addgene-sequence",
      plasmidId: -1,
    });
    expect(result).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toHaveLength(0);
  });

  it("runs the operation for a trusted sender and returns the typed document", async () => {
    const calls: string[] = [];
    const registrar = setup(calls);
    const result = await registrar.invoke(TRUSTED_EVENT, {
      operation: "ensembl-sequence",
      stableId: "ENST00000646891",
    });
    expect(calls).toEqual([
      "https://rest.ensembl.org/sequence/id/ENST00000646891?content-type=text/x-fasta",
    ]);
    expect(result).toMatchObject({ ok: true });
    if (typeof result !== "object" || result === null || !("result" in result)) return;
    expect(result.result).toMatchObject({ kind: "document" });
  });
});
