import { describe, expect, it, vi } from "vitest";

import { EXTERNAL_LINK_CHANNEL, EXTERNAL_LINKS } from "../../src/shared/external-links";
import { registerExternalLinkIpc } from "../../src/main/external-link-ipc";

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

function setup(openExternal?: (url: string) => Promise<void>) {
  const registrar = new FakeRegistrar();
  const opened: string[] = [];
  registerExternalLinkIpc({
    handle: (channel, listener) => {
      registrar.handle(channel, listener);
    },
    isTrustedSender: (event) => event === TRUSTED_EVENT,
    openExternal: async (url) => {
      opened.push(url);
      if (openExternal !== undefined) await openExternal(url);
    },
  });
  return { registrar, opened };
}

describe("external link IPC", () => {
  it("registers the open-external channel only", () => {
    const { registrar } = setup();
    expect([...registrar.handlers.keys()]).toEqual([EXTERNAL_LINK_CHANNEL]);
  });

  it.each(Object.values(EXTERNAL_LINKS))(
    "opens the allowlisted URL %s in the system browser",
    async (url) => {
      const { registrar, opened } = setup();
      const response = await registrar.invoke(EXTERNAL_LINK_CHANNEL, TRUSTED_EVENT, { url });
      expect(response).toEqual({ ok: true });
      expect(opened).toEqual([url]);
    },
  );

  it("refuses an untrusted sender without opening the browser", async () => {
    const { registrar, opened } = setup();
    const response = await registrar.invoke(EXTERNAL_LINK_CHANNEL, UNTRUSTED_EVENT, {
      url: EXTERNAL_LINKS.slapgeneRepository,
    });
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(opened).toEqual([]);
  });

  it.each([
    ["a non-object payload", EXTERNAL_LINKS.slapgeneRepository],
    ["an empty URL", { url: "" }],
    ["an unlisted HTTPS URL", { url: "https://example.com/" }],
    ["a lookalike GitHub URL", { url: "https://github.com/Lambda-Biolab/slapgene?tab=readme" }],
    ["an HTTP downgrade", { url: "http://github.com/Lambda-Biolab/slapgene" }],
    ["a non-web scheme", { url: "file:///etc/passwd" }],
    ["a smuggled extra field", { url: EXTERNAL_LINKS.slapgeneRepository, target: "_blank" }],
  ])("refuses %s without opening the browser", async (_label, payload) => {
    const { registrar, opened } = setup();
    const response = await registrar.invoke(EXTERNAL_LINK_CHANNEL, TRUSTED_EVENT, payload);
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(opened).toEqual([]);
  });

  it("reports a browser launch failure without leaking details", async () => {
    const { registrar } = setup(async () => {
      throw new Error("command failed: /usr/bin/xdg-open https://example.com/");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await registrar.invoke(EXTERNAL_LINK_CHANNEL, TRUSTED_EVENT, {
        url: EXTERNAL_LINKS.lambConsulting,
      });
      expect(response).toEqual({
        ok: false,
        code: "internal-error",
        message: "The system browser could not open the link",
        diagnostics: [],
      });
      expect(JSON.stringify(response)).not.toContain("xdg-open");
      expect(JSON.stringify(response)).not.toContain("example.com");
    } finally {
      logged.mockRestore();
    }
  });
});
