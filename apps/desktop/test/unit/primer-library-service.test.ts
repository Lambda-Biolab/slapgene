import { describe, expect, it } from "vitest";

import type { Primer } from "@slapgene/core";

import {
  PrimerLibraryService,
  type PrimerLibraryPorts,
} from "../../src/renderer/src/primer-library-service";
import type {
  SlapGeneBridge,
  PrimerLibraryExportResponse,
  PrimerLibraryIdPayload,
  PrimerLibraryImportPayload,
  PrimerLibraryImportResponse,
  PrimerLibraryInput,
  PrimerLibraryListResponse,
  PrimerLibraryMutationResponse,
  PrimerLibraryUpdatePayload,
} from "../../src/shared/ipc";

/**
 * The primer-library feature policy extracted from `DocumentStore`. The store
 * keeps its public method names; these tests pin the behaviour the extracted
 * service must reproduce exactly: a null bridge returns null for every method,
 * a refused response publishes `response.message` or the library's default
 * refusal line, a thrown error is reported and returns null, and
 * `importPrimersFromDocument` addresses the document through its runtime token.
 */

const REFUSAL_DEFAULT = "The primer library refused the request";

const LISTED: PrimerLibraryListResponse = { ok: true, entries: [] };
const MUTATED: PrimerLibraryMutationResponse = { ok: true, entries: [] };
const IMPORTED: PrimerLibraryImportResponse = { ok: true, added: 1, skipped: 0, entries: [] };
const EXPORTED: PrimerLibraryExportResponse = {
  ok: true,
  fileName: "primers.csv",
  entryCount: 1,
};

const REFUSED_WITH_MESSAGE: PrimerLibraryMutationResponse = {
  ok: false,
  code: "cancelled",
  message: "The library edit was cancelled",
  diagnostics: [],
};
const REFUSED_LIST: PrimerLibraryListResponse = {
  ok: false,
  code: "internal-error",
  message: "The primer library could not be read",
  diagnostics: [],
};
// Reason: the refusal helper the service replaces accepted an optional
// message, so a runtime refusal without one falls back to the default line.
const MESSAGELESS_REFUSAL = { ok: false } as unknown as PrimerLibraryMutationResponse;

const ADD_PAYLOAD: PrimerLibraryInput = {
  name: "Library forward",
  sequence: "ACGTACGT",
  notes: "",
};
const UPDATE_PAYLOAD: PrimerLibraryUpdatePayload = { ...ADD_PAYLOAD, primerId: "pl-1" };
const ID_PAYLOAD: PrimerLibraryIdPayload = { primerId: "pl-1" };

const PRIMER: Primer = {
  id: "primer-library-1",
  name: "Library forward",
  sequence: "ACGTACGT",
  notes: "",
  color: null,
  phosphorylated5Prime: false,
  dateAdded: null,
  metadata: {},
};
const ADDRESSED: PrimerLibraryImportPayload = {
  documentId: "runtime-token-7",
  primers: [PRIMER],
};

type LibraryMethod =
  | "listPrimerLibrary"
  | "addLibraryPrimer"
  | "updateLibraryPrimer"
  | "removeLibraryPrimer"
  | "importPrimersFromDocument"
  | "importPrimerLibraryCsv"
  | "exportPrimerLibraryCsv";

/** A bridge whose seven library methods record every call and reply via `reply`. */
function libraryBridge(reply: (method: LibraryMethod, payload?: unknown) => unknown): {
  readonly bridge: SlapGeneBridge;
  readonly calls: readonly (readonly [LibraryMethod, unknown])[];
} {
  const calls: [LibraryMethod, unknown][] = [];
  const record = (method: LibraryMethod, payload?: unknown): unknown => {
    calls.push([method, payload]);
    return reply(method, payload);
  };
  const bridge = {
    listPrimerLibrary: () => record("listPrimerLibrary"),
    addLibraryPrimer: (payload: PrimerLibraryInput) => record("addLibraryPrimer", payload),
    updateLibraryPrimer: (payload: PrimerLibraryUpdatePayload) =>
      record("updateLibraryPrimer", payload),
    removeLibraryPrimer: (payload: PrimerLibraryIdPayload) =>
      record("removeLibraryPrimer", payload),
    importPrimersFromDocument: (payload: PrimerLibraryImportPayload) =>
      record("importPrimersFromDocument", payload),
    importPrimerLibraryCsv: () => record("importPrimerLibraryCsv"),
    exportPrimerLibraryCsv: () => record("exportPrimerLibraryCsv"),
  } as unknown as SlapGeneBridge;
  return { bridge, calls };
}

/** Ports over the given bridge and addressed primers, recording what is reported. */
function makePorts(options: {
  readonly bridge?: SlapGeneBridge | null;
  readonly addressedPrimers?: () => PrimerLibraryImportPayload | null;
}): {
  readonly ports: PrimerLibraryPorts;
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
      addressedPrimers: options.addressedPrimers ?? (() => null),
    },
  };
}

describe("primer library service", () => {
  it("returns null for every method when the bridge is absent", async () => {
    const { ports, errors, refusals } = makePorts({ bridge: null });
    const service = new PrimerLibraryService(ports);

    expect(await service.listPrimerLibrary()).toBeNull();
    expect(await service.addLibraryPrimer(ADD_PAYLOAD)).toBeNull();
    expect(await service.updateLibraryPrimer(UPDATE_PAYLOAD)).toBeNull();
    expect(await service.removeLibraryPrimer(ID_PAYLOAD)).toBeNull();
    expect(await service.importPrimersFromDocument()).toBeNull();
    expect(await service.importPrimerLibraryCsv()).toBeNull();
    expect(await service.exportPrimerLibraryCsv()).toBeNull();
    expect(errors).toEqual([]);
    expect(refusals).toEqual([]);
  });

  it("passes every successful response through unchanged", async () => {
    const replies: Record<LibraryMethod, unknown> = {
      listPrimerLibrary: LISTED,
      addLibraryPrimer: MUTATED,
      updateLibraryPrimer: MUTATED,
      removeLibraryPrimer: MUTATED,
      importPrimersFromDocument: IMPORTED,
      importPrimerLibraryCsv: IMPORTED,
      exportPrimerLibraryCsv: EXPORTED,
    };
    const { bridge, calls } = libraryBridge((method) => replies[method]);
    const { ports, errors, refusals } = makePorts({ bridge, addressedPrimers: () => ADDRESSED });
    const service = new PrimerLibraryService(ports);

    expect(await service.listPrimerLibrary()).toBe(LISTED);
    expect(await service.addLibraryPrimer(ADD_PAYLOAD)).toBe(MUTATED);
    expect(await service.updateLibraryPrimer(UPDATE_PAYLOAD)).toBe(MUTATED);
    expect(await service.removeLibraryPrimer(ID_PAYLOAD)).toBe(MUTATED);
    expect(await service.importPrimersFromDocument()).toBe(IMPORTED);
    expect(await service.importPrimerLibraryCsv()).toBe(IMPORTED);
    expect(await service.exportPrimerLibraryCsv()).toBe(EXPORTED);
    expect(calls.map(([method]) => method)).toEqual([
      "listPrimerLibrary",
      "addLibraryPrimer",
      "updateLibraryPrimer",
      "removeLibraryPrimer",
      "importPrimersFromDocument",
      "importPrimerLibraryCsv",
      "exportPrimerLibraryCsv",
    ]);
    expect(errors).toEqual([]);
    expect(refusals).toEqual([]);
  });

  it("returns a refused list response without publishing a refusal", async () => {
    const { bridge } = libraryBridge(() => REFUSED_LIST);
    const { ports, refusals } = makePorts({ bridge });
    const service = new PrimerLibraryService(ports);

    expect(await service.listPrimerLibrary()).toBe(REFUSED_LIST);
    expect(refusals).toEqual([]);
  });

  it("publishes a refused response's message and returns the response", async () => {
    const { bridge } = libraryBridge((method) =>
      method === "exportPrimerLibraryCsv"
        ? {
            ok: false,
            code: "cancelled",
            message: "No export path was chosen",
            diagnostics: [],
          }
        : REFUSED_WITH_MESSAGE,
    );
    const { ports, errors, refusals } = makePorts({ bridge, addressedPrimers: () => ADDRESSED });
    const service = new PrimerLibraryService(ports);

    expect(await service.addLibraryPrimer(ADD_PAYLOAD)).toBe(REFUSED_WITH_MESSAGE);
    expect(refusals).toEqual(["The library edit was cancelled"]);
    refusals.length = 0;

    expect(await service.updateLibraryPrimer(UPDATE_PAYLOAD)).toBe(REFUSED_WITH_MESSAGE);
    expect(refusals).toEqual(["The library edit was cancelled"]);
    refusals.length = 0;

    expect(await service.removeLibraryPrimer(ID_PAYLOAD)).toBe(REFUSED_WITH_MESSAGE);
    expect(refusals).toEqual(["The library edit was cancelled"]);
    refusals.length = 0;

    expect(await service.importPrimersFromDocument()).toBe(REFUSED_WITH_MESSAGE);
    expect(refusals).toEqual(["The library edit was cancelled"]);
    refusals.length = 0;

    const { bridge: csvBridge } = libraryBridge(() => ({
      ok: false,
      code: "cancelled",
      message: "No primer CSV was chosen",
      diagnostics: [],
    }));
    const csvPorts = makePorts({ bridge: csvBridge });
    const csvService = new PrimerLibraryService(csvPorts.ports);
    expect(await csvService.importPrimerLibraryCsv()).toMatchObject({ ok: false });
    expect(csvPorts.refusals).toEqual(["No primer CSV was chosen"]);

    expect(await service.exportPrimerLibraryCsv()).toMatchObject({ ok: false });
    expect(refusals).toEqual(["No export path was chosen"]);
    expect(errors).toEqual([]);
  });

  it("publishes the default refusal line when a refusal carries no message", async () => {
    const { bridge } = libraryBridge(() => MESSAGELESS_REFUSAL);
    const { ports, refusals } = makePorts({ bridge });
    const service = new PrimerLibraryService(ports);

    expect(await service.addLibraryPrimer(ADD_PAYLOAD)).toBe(MESSAGELESS_REFUSAL);
    expect(refusals).toEqual([REFUSAL_DEFAULT]);
  });

  it("reports a thrown error and returns null for every method", async () => {
    const boom = new Error("bridge exploded");
    const { bridge } = libraryBridge(() => {
      throw boom;
    });
    const { ports, errors, refusals } = makePorts({ bridge, addressedPrimers: () => ADDRESSED });
    const service = new PrimerLibraryService(ports);

    expect(await service.listPrimerLibrary()).toBeNull();
    expect(await service.addLibraryPrimer(ADD_PAYLOAD)).toBeNull();
    expect(await service.updateLibraryPrimer(UPDATE_PAYLOAD)).toBeNull();
    expect(await service.removeLibraryPrimer(ID_PAYLOAD)).toBeNull();
    expect(await service.importPrimersFromDocument()).toBeNull();
    expect(await service.importPrimerLibraryCsv()).toBeNull();
    expect(await service.exportPrimerLibraryCsv()).toBeNull();
    expect(errors).toHaveLength(7);
    for (const reported of errors) expect(reported).toBe(boom);
    expect(refusals).toEqual([]);
  });

  it("returns null and does not call the bridge when no document is addressed", async () => {
    const { bridge, calls } = libraryBridge(() => IMPORTED);
    const { ports } = makePorts({ bridge, addressedPrimers: () => null });
    const service = new PrimerLibraryService(ports);

    expect(await service.importPrimersFromDocument()).toBeNull();
    expect(calls).toEqual([]);
  });

  it("sends the addressed document's runtime token and primers", async () => {
    const { bridge, calls } = libraryBridge(() => IMPORTED);
    const { ports } = makePorts({ bridge, addressedPrimers: () => ADDRESSED });
    const service = new PrimerLibraryService(ports);

    expect(await service.importPrimersFromDocument()).toBe(IMPORTED);
    expect(calls).toEqual([["importPrimersFromDocument", ADDRESSED]]);
  });

  it("reports a thrown error when reading the addressed document fails", async () => {
    const disposed = new Error("the workspace was disposed");
    const { bridge, calls } = libraryBridge(() => IMPORTED);
    const { ports, errors } = makePorts({
      bridge,
      addressedPrimers: () => {
        throw disposed;
      },
    });
    const service = new PrimerLibraryService(ports);

    expect(await service.importPrimersFromDocument()).toBeNull();
    expect(calls).toEqual([]);
    expect(errors).toEqual([disposed]);
  });
});
