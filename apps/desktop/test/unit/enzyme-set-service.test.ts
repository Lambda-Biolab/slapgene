import { describe, expect, it } from "vitest";

import {
  EnzymeSetService,
  type EnzymeSetServicePorts,
} from "../../src/renderer/src/enzyme-set-service";
import type {
  EnzymeSetExportPayload,
  EnzymeSetExportResponse,
  EnzymeSetImportResponse,
  SlapGeneBridge,
} from "../../src/shared/ipc";

/**
 * The enzyme-set file channel policy extracted from `DocumentStore`. These
 * tests pin the behaviour the extracted service must reproduce exactly: a null
 * bridge returns null for both methods without reporting; a thrown error is
 * reported through the error port unchanged and returns null; the bridge
 * response is returned unchanged, including refusals, which the service never
 * publishes; a successful call reports nothing.
 */

const EXPORT_PAYLOAD: EnzymeSetExportPayload = {
  fileName: "enzymes.txt",
  text: "EcoRI\tGAATTC\n",
};
const EXPORT_OK: EnzymeSetExportResponse = { ok: true, fileName: "enzymes.txt" };
const EXPORT_REFUSED: EnzymeSetExportResponse = {
  ok: false,
  code: "export-failed",
  message: "The enzyme set file could not be written",
  diagnostics: [],
};
const IMPORT_OK: EnzymeSetImportResponse = {
  ok: true,
  fileName: "enzymes.txt",
  data: "R0lGOg==",
};
const IMPORT_CANCELLED: EnzymeSetImportResponse = {
  ok: false,
  code: "cancelled",
  message: "The user cancelled the import",
  diagnostics: [],
};

type EnzymeSetMethod = "exportEnzymeSets" | "importEnzymeSets";

/** A bridge whose two enzyme-set methods record every call and reply via `reply`. */
function enzymeSetBridge(reply: (method: EnzymeSetMethod, payload?: unknown) => unknown): {
  readonly bridge: SlapGeneBridge;
  readonly calls: readonly (readonly [EnzymeSetMethod, unknown])[];
} {
  const calls: [EnzymeSetMethod, unknown][] = [];
  const record = (method: EnzymeSetMethod, payload?: unknown): unknown => {
    calls.push([method, payload]);
    return reply(method, payload);
  };
  const bridge = {
    exportEnzymeSets: (payload: EnzymeSetExportPayload) => record("exportEnzymeSets", payload),
    importEnzymeSets: () => record("importEnzymeSets"),
  } as unknown as SlapGeneBridge;
  return { bridge, calls };
}

/** Ports over the given bridge, recording what the service reports. */
function makePorts(options: { readonly bridge?: SlapGeneBridge | null }): {
  readonly ports: EnzymeSetServicePorts;
  readonly errors: unknown[];
} {
  const errors: unknown[] = [];
  return {
    errors,
    ports: {
      bridge: () => options.bridge ?? null,
      reportError: (error) => {
        errors.push(error);
      },
    },
  };
}

describe("enzyme-set service", () => {
  it("returns null for both methods when the bridge is absent", async () => {
    const { ports, errors } = makePorts({ bridge: null });
    const service = new EnzymeSetService(ports);

    expect(await service.exportEnzymeSets(EXPORT_PAYLOAD)).toBeNull();
    expect(await service.importEnzymeSets()).toBeNull();
    expect(errors).toEqual([]);
  });

  it("passes the export payload through untouched and returns the response", async () => {
    const { bridge, calls } = enzymeSetBridge(() => EXPORT_OK);
    const { ports, errors } = makePorts({ bridge });
    const service = new EnzymeSetService(ports);

    expect(await service.exportEnzymeSets(EXPORT_PAYLOAD)).toBe(EXPORT_OK);
    expect(calls).toEqual([["exportEnzymeSets", EXPORT_PAYLOAD]]);
    expect(errors).toEqual([]);
  });

  it("returns the import response unchanged, including refusals it does not publish", async () => {
    const { bridge, calls } = enzymeSetBridge(() => IMPORT_OK);
    const { ports, errors } = makePorts({ bridge });
    const service = new EnzymeSetService(ports);

    expect(await service.importEnzymeSets()).toBe(IMPORT_OK);
    expect(calls).toEqual([["importEnzymeSets", undefined]]);
    expect(errors).toEqual([]);
  });

  it("returns a refusal response unchanged and reports nothing", async () => {
    const { bridge } = enzymeSetBridge(() => EXPORT_REFUSED);
    const { ports, errors } = makePorts({ bridge });
    const service = new EnzymeSetService(ports);

    expect(await service.exportEnzymeSets(EXPORT_PAYLOAD)).toBe(EXPORT_REFUSED);
    expect(errors).toEqual([]);
  });

  it("reports a thrown export error and returns null", async () => {
    const boom = new Error("the export channel exploded");
    const { bridge } = enzymeSetBridge(() => {
      throw boom;
    });
    const { ports, errors } = makePorts({ bridge });
    const service = new EnzymeSetService(ports);

    expect(await service.exportEnzymeSets(EXPORT_PAYLOAD)).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(boom);
  });

  it("reports a thrown import error and returns null", async () => {
    const boom = new Error("the import channel exploded");
    const { bridge } = enzymeSetBridge(() => {
      throw boom;
    });
    const { ports, errors } = makePorts({ bridge });
    const service = new EnzymeSetService(ports);

    expect(await service.importEnzymeSets()).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(boom);
  });

  it("reports nothing on a successful call", async () => {
    const { bridge } = enzymeSetBridge(() => IMPORT_CANCELLED);
    const { ports, errors } = makePorts({ bridge });
    const service = new EnzymeSetService(ports);

    expect(await service.importEnzymeSets()).toBe(IMPORT_CANCELLED);
    expect(errors).toEqual([]);
  });
});
