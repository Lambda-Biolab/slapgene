import { describe, expect, it } from "vitest";
import {
  createLicenceInventory,
  LICENCE_MAX_BYTES,
  type LicenceFilePort,
  type LicenceInventoryPaths,
} from "../../src/main/licence-inventory";
import { registerLicenceIpc } from "../../src/main/licence-ipc";
import { LICENCE_CHANNELS, LICENCE_SOURCE_LABELS } from "../../src/shared/ipc";

const PATHS: LicenceInventoryPaths = {
  notices: "/artifact/resources/licences/third-party-notices.md",
  projectLicence: "/artifact/resources/licences/LICENSE",
  npm: "/artifact/resources/licences/sbom-npm.cdx.json",
  ove: "/artifact/resources/licences/sbom-ove.cdx.json",
};

const FILES: Readonly<Record<string, string>> = {
  [PATHS.notices]: "# Third-party notices\n",
  [PATHS.projectLicence]: "Apache License\nVersion 2.0\n",
  [PATHS.npm]: '{"npm":true}',
  [PATHS.ove]: '{"ove":true}',
};

function port(overrides: Readonly<Record<string, string | undefined>> = {}): LicenceFilePort {
  return {
    readText(targetPath: string): string {
      const text = Object.hasOwn(overrides, targetPath) ? overrides[targetPath] : FILES[targetPath];
      if (text === undefined) throw new Error(`ENOENT: ${targetPath}`);
      return text;
    },
  };
}

describe("licence inventory service", () => {
  it("returns every committed inventory with its source label", () => {
    const response = createLicenceInventory({ paths: PATHS, files: port() }).read();
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.notices).toBe("# Third-party notices\n");
    expect(response.projectLicence).toBe("Apache License\nVersion 2.0\n");
    expect(response.sources.map((source) => [source.id, source.source])).toEqual([
      ["npm", LICENCE_SOURCE_LABELS.npm],
      ["ove", LICENCE_SOURCE_LABELS.ove],
    ]);
    expect(response.sources.map((source) => source.text)).toEqual(['{"npm":true}', '{"ove":true}']);
  });

  it("refuses a missing file without returning its path", () => {
    const response = createLicenceInventory({
      paths: PATHS,
      files: port({ [PATHS.notices]: undefined }),
    }).read();
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.code).toBe("licence-unreadable");
    expect(response.message).not.toContain("/");
    expect(response.message).not.toContain("resources");
  });

  it("refuses an oversized inventory", () => {
    const response = createLicenceInventory({
      paths: PATHS,
      files: port({ [PATHS.ove]: "x".repeat(LICENCE_MAX_BYTES + 1) }),
    }).read();
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.code).toBe("licence-unreadable");
  });
});

interface Capture {
  listener: ((event: unknown, payload: unknown) => unknown) | null;
  channel: string | null;
}

function capture(): Capture {
  return { listener: null, channel: null };
}

function register(captureState: Capture, isTrustedSender: (event: unknown) => boolean): void {
  registerLicenceIpc({
    handle: (channel, listener) => {
      captureState.channel = channel;
      captureState.listener = listener;
    },
    isTrustedSender,
    service: createLicenceInventory({ paths: PATHS, files: port() }),
  });
}

describe("licence inventory IPC", () => {
  it("registers the licence channel", () => {
    const state = capture();
    register(state, () => true);
    expect(state.channel).toBe(LICENCE_CHANNELS.read);
    expect(state.listener).not.toBeNull();
  });

  it("refuses an untrusted sender", () => {
    const state = capture();
    register(state, () => false);
    const response = state.listener?.({}, undefined);
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
  });

  it("refuses a payload", () => {
    const state = capture();
    register(state, () => true);
    const response = state.listener?.({}, { path: "/etc/passwd" });
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
  });

  it("serves a trusted request with no payload", () => {
    const state = capture();
    register(state, () => true);
    const response = state.listener?.({}, undefined);
    expect(response).toMatchObject({ ok: true });
  });
});
