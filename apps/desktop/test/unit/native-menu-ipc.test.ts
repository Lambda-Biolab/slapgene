import { describe, expect, it } from "vitest";

import { registerNativeMenuIpc } from "../../src/main/native-menu-ipc";
import { MENU_CHANNELS, documentRefusal, type NativeMenuDefinition } from "../../src/shared/ipc";

const TRUSTED_EVENT = Object.freeze({ kind: "trusted-event" });
const UNTRUSTED_EVENT = Object.freeze({ kind: "untrusted-event" });

const SAMPLE_MENUS: readonly NativeMenuDefinition[] = [
  {
    id: "file",
    label: "File",
    items: [
      {
        kind: "command",
        id: "open-files",
        label: "Open Files…",
        action: "file:open",
        enabled: true,
      },
    ],
  },
];

class FakeRegistrar {
  readonly handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();

  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void {
    if (this.handlers.has(channel)) throw new Error(`duplicate channel ${channel}`);
    this.handlers.set(channel, listener);
  }

  invoke(channel: string, event: unknown, payload?: unknown): unknown {
    const handler = this.handlers.get(channel);
    if (handler === undefined) throw new Error(`unregistered channel ${channel}`);
    return handler(event, payload);
  }
}

function setup(platform: NodeJS.Platform = "darwin") {
  const registrar = new FakeRegistrar();
  const applied: (readonly NativeMenuDefinition[])[] = [];
  const senderChecks: unknown[] = [];
  registerNativeMenuIpc({
    handle: (channel, listener) => {
      registrar.handle(channel, listener);
    },
    isTrustedSender: (event) => {
      senderChecks.push(event);
      return event === TRUSTED_EVENT;
    },
    platform,
    apply: (menus) => {
      applied.push(menus);
    },
  });
  return { registrar, applied, senderChecks };
}

function menuWithAction(action: string): readonly NativeMenuDefinition[] {
  return [
    {
      id: "file",
      label: "File",
      items: [
        {
          kind: "command",
          id: "open-files",
          label: "Open Files…",
          action,
          enabled: true,
        },
      ],
    },
  ];
}

function actionOfLength(length: number): string {
  const prefix = "file:";
  return `${prefix}${"a".repeat(length - prefix.length)}`;
}

describe("native menu IPC", () => {
  it("registers only the menu update channel", () => {
    const { registrar } = setup();
    expect([...registrar.handlers.keys()]).toEqual([MENU_CHANNELS.update]);
  });

  it("refuses an untrusted sender synchronously before reading the payload", () => {
    const { registrar, applied, senderChecks } = setup();

    const response = registrar.invoke(MENU_CHANNELS.update, UNTRUSTED_EVENT, "not menus");

    expect(response).toEqual(
      documentRefusal(
        "untrusted-sender",
        "The native menu did not come from the application window",
      ),
    );
    expect(response instanceof Promise).toBe(false);
    expect(senderChecks).toEqual([UNTRUSTED_EVENT]);
    expect(applied).toEqual([]);
  });

  it.each(["win32", "linux"] as const)(
    "does nothing on %s even for a trusted payload",
    (platform) => {
      const { registrar, applied } = setup(platform);

      for (const payload of ["not menus", SAMPLE_MENUS]) {
        const response = registrar.invoke(MENU_CHANNELS.update, TRUSTED_EVENT, payload);
        expect(response).toEqual({ ok: true });
        expect(response instanceof Promise).toBe(false);
      }
      expect(applied).toEqual([]);
    },
  );

  it.each([
    ["a non-object payload", "not menus"],
    ["an empty menu list", []],
    ["a malformed command action", menuWithAction("not an action")],
    ["a smuggled extra field", [{ ...SAMPLE_MENUS[0], extra: true }]],
  ])("refuses %s on darwin without applying", (_label, payload) => {
    const { registrar, applied } = setup();

    const response = registrar.invoke(MENU_CHANNELS.update, TRUSTED_EVENT, payload);

    expect(response).toEqual(
      documentRefusal("invalid-payload", "The native menu payload is invalid"),
    );
    expect(applied).toEqual([]);
  });

  it("applies a valid mirrored menu tree on darwin and returns ok", () => {
    const { registrar, applied } = setup();

    const response = registrar.invoke(MENU_CHANNELS.update, TRUSTED_EVENT, SAMPLE_MENUS);

    expect(response).toEqual({ ok: true });
    expect(response instanceof Promise).toBe(false);
    expect(applied).toEqual([SAMPLE_MENUS]);
  });

  it("accepts a 160-character action and refuses 161 characters", () => {
    const accepted = setup();
    const acceptedResponse = accepted.registrar.invoke(
      MENU_CHANNELS.update,
      TRUSTED_EVENT,
      menuWithAction(actionOfLength(160)),
    );
    expect(acceptedResponse).toEqual({ ok: true });
    expect(accepted.applied).toEqual([menuWithAction(actionOfLength(160))]);

    const refused = setup();
    const refusedResponse = refused.registrar.invoke(
      MENU_CHANNELS.update,
      TRUSTED_EVENT,
      menuWithAction(actionOfLength(161)),
    );
    expect(refusedResponse).toEqual(
      documentRefusal("invalid-payload", "The native menu payload is invalid"),
    );
    expect(refused.applied).toEqual([]);
  });

  it.each([
    ["NUL", "file:op\u0000en"],
    ["bell", "file:open\u0007"],
    ["newline", "file:open\n"],
    ["DEL", "file:open\u007f"],
  ])("refuses a %s control character in an action without applying", (_label, action) => {
    const { registrar, applied } = setup();

    const response = registrar.invoke(MENU_CHANNELS.update, TRUSTED_EVENT, menuWithAction(action));

    expect(response).toEqual(
      documentRefusal("invalid-payload", "The native menu payload is invalid"),
    );
    expect(applied).toEqual([]);
  });
});
