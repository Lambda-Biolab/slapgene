import { describe, expect, it } from "vitest";

import {
  SettingsService,
  type SettingsServicePorts,
} from "../../src/renderer/src/settings-service";
import {
  DEFAULT_SETTINGS,
  type SlapGeneBridge,
  type SettingsResponse,
  type SettingsValues,
} from "../../src/shared/ipc";

/**
 * The settings feature policy extracted from `DocumentStore`. These tests pin
 * the behaviour the extracted service must reproduce exactly: a null bridge
 * returns null for both methods without reporting; a thrown error is reported
 * through the error port unchanged and returns null; a refused update
 * publishes `response.message` or the settings default refusal line and
 * returns the response; a successful update reports nothing and returns the
 * response.
 */

const REFUSAL_DEFAULT = "The settings service refused the request";

const READ_OK: SettingsResponse = { ok: true, settings: DEFAULT_SETTINGS };
const REFUSED_WITH_MESSAGE: SettingsResponse = {
  ok: false,
  code: "settings-failed",
  message: "The settings file could not be written",
  diagnostics: [],
};
// Reason: the refusal helper the service replaces accepted an optional
// message, so a runtime refusal without one falls back to the default line.
const MESSAGELESS_REFUSAL = { ok: false } as unknown as SettingsResponse;

type SettingsMethod = "readSettings" | "updateSettings";

/** A bridge whose two settings methods record every call and reply via `reply`. */
function settingsBridge(reply: (method: SettingsMethod, payload?: unknown) => unknown): {
  readonly bridge: SlapGeneBridge;
  readonly calls: readonly (readonly [SettingsMethod, unknown])[];
} {
  const calls: [SettingsMethod, unknown][] = [];
  const record = (method: SettingsMethod, payload?: unknown): unknown => {
    calls.push([method, payload]);
    return reply(method, payload);
  };
  const bridge = {
    readSettings: () => record("readSettings"),
    updateSettings: (payload: SettingsValues) => record("updateSettings", payload),
  } as unknown as SlapGeneBridge;
  return { bridge, calls };
}

/** Ports over the given bridge, recording what the service reports. */
function makePorts(options: { readonly bridge?: SlapGeneBridge | null }): {
  readonly ports: SettingsServicePorts;
  readonly errors: unknown[];
  readonly refusals: string[];
} {
  const errors: unknown[] = [];
  const refusals: string[] = [];
  return {
    errors,
    refusals,
    ports: {
      bridge: () => options.bridge ?? null,
      reportError: (error) => {
        errors.push(error);
      },
      reportRefusal: (message) => {
        refusals.push(message);
      },
    },
  };
}

describe("settings service", () => {
  it("returns null for both methods when the bridge is absent", async () => {
    const { ports, errors, refusals } = makePorts({ bridge: null });
    const service = new SettingsService(ports);

    expect(await service.readSettings()).toBeNull();
    expect(await service.updateSettings(DEFAULT_SETTINGS)).toBeNull();
    expect(errors).toEqual([]);
    expect(refusals).toEqual([]);
  });

  it("reports a thrown read error and returns null", async () => {
    const boom = new Error("the settings file could not be read");
    const { bridge } = settingsBridge(() => {
      throw boom;
    });
    const { ports, errors, refusals } = makePorts({ bridge });
    const service = new SettingsService(ports);

    expect(await service.readSettings()).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(boom);
    expect(refusals).toEqual([]);
  });

  it("publishes a refused update's message and returns the response", async () => {
    const { bridge } = settingsBridge(() => REFUSED_WITH_MESSAGE);
    const { ports, errors, refusals } = makePorts({ bridge });
    const service = new SettingsService(ports);

    expect(await service.updateSettings(DEFAULT_SETTINGS)).toBe(REFUSED_WITH_MESSAGE);
    expect(refusals).toEqual(["The settings file could not be written"]);
    expect(errors).toEqual([]);
  });

  it("publishes the settings default refusal line when a refusal carries no message", async () => {
    const { bridge } = settingsBridge(() => MESSAGELESS_REFUSAL);
    const { ports, refusals } = makePorts({ bridge });
    const service = new SettingsService(ports);

    expect(await service.updateSettings(DEFAULT_SETTINGS)).toBe(MESSAGELESS_REFUSAL);
    expect(refusals).toEqual([REFUSAL_DEFAULT]);
  });

  it("reports a thrown update error and returns null", async () => {
    const boom = new Error("the settings write exploded");
    const { bridge } = settingsBridge(() => {
      throw boom;
    });
    const { ports, errors, refusals } = makePorts({ bridge });
    const service = new SettingsService(ports);

    expect(await service.updateSettings(DEFAULT_SETTINGS)).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(boom);
    expect(refusals).toEqual([]);
  });

  it("passes a successful update through unchanged and reports nothing", async () => {
    const { bridge, calls } = settingsBridge(() => READ_OK);
    const { ports, errors, refusals } = makePorts({ bridge });
    const service = new SettingsService(ports);

    expect(await service.updateSettings(DEFAULT_SETTINGS)).toBe(READ_OK);
    expect(calls).toEqual([["updateSettings", DEFAULT_SETTINGS]]);
    expect(errors).toEqual([]);
    expect(refusals).toEqual([]);
  });
});
