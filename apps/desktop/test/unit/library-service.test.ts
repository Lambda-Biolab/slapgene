import { describe, expect, it } from "vitest";

import { LibraryService, type LibraryServicePorts } from "../../src/renderer/src/library-service";
import {
  type CollectionListResponse,
  type DocumentIdPayload,
  type SlapGeneBridge,
  type OperationResponse,
  type RecentListResponse,
} from "../../src/shared/ipc";

/**
 * The library list/mutation policy extracted from `DocumentStore`. These
 * tests pin the behaviour the extracted service must reproduce exactly: a
 * null bridge returns null for every method without reporting; a thrown list
 * error is reported through the error port unchanged and returns null; a
 * refused mutation publishes `response.message` and still returns the
 * response; a missing addressed token returns null without a bridge call; a
 * successful call passes through and reports nothing, and the add sends the
 * addressed document's runtime token as its payload.
 */

const COLLECTION_OK: CollectionListResponse = { ok: true, entries: [] };
const RECENT_OK: RecentListResponse = { ok: true, entries: [] };
const OPERATION_OK: OperationResponse = { ok: true };
const REFUSED: OperationResponse = {
  ok: false,
  code: "library-failed",
  message: "the library could not change",
  diagnostics: [],
};

type LibraryMethod =
  | "listCollection"
  | "listRecentFiles"
  | "addCurrentToCollection"
  | "removeFromCollection";

/** A bridge whose four library methods record every call and reply via `reply`. */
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
    listCollection: () => record("listCollection"),
    listRecentFiles: () => record("listRecentFiles"),
    addCurrentToCollection: (payload: DocumentIdPayload) =>
      record("addCurrentToCollection", payload),
    removeFromCollection: (payload: unknown) => record("removeFromCollection", payload),
  } as unknown as SlapGeneBridge;
  return { bridge, calls };
}

/** Ports over the given bridge and token, recording what the service reports. */
function makePorts(options: {
  readonly bridge?: SlapGeneBridge | null;
  readonly token?: string | null;
}): {
  readonly ports: LibraryServicePorts;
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
      addressedToken: () => options.token ?? null,
      reportError: (error) => {
        errors.push(error);
      },
      reportRefusal: (message) => {
        refusals.push(message);
      },
    },
  };
}

describe("library service", () => {
  it("returns null for every method when the bridge is absent", async () => {
    const { ports, errors, refusals } = makePorts({ bridge: null, token: "token-1" });
    const service = new LibraryService(ports);

    expect(await service.listCollection()).toBeNull();
    expect(await service.listRecent()).toBeNull();
    expect(await service.addActiveToCollection()).toBeNull();
    expect(await service.removeCollectionEntry("collection-1")).toBeNull();
    expect(errors).toEqual([]);
    expect(refusals).toEqual([]);
  });

  it("reports a thrown list error unchanged and returns null", async () => {
    const boom = new Error("the library list exploded");
    const { bridge } = libraryBridge(() => {
      throw boom;
    });
    const { ports, errors, refusals } = makePorts({ bridge });
    const service = new LibraryService(ports);

    expect(await service.listCollection()).toBeNull();
    expect(await service.listRecent()).toBeNull();
    expect(errors).toHaveLength(2);
    expect(errors[0]).toBe(boom);
    expect(errors[1]).toBe(boom);
    expect(refusals).toEqual([]);
  });

  it("publishes a refused add's message, returns the response, and sends the runtime token", async () => {
    const { bridge, calls } = libraryBridge(() => REFUSED);
    const { ports, errors, refusals } = makePorts({ bridge, token: "runtime-token-9" });
    const service = new LibraryService(ports);

    expect(await service.addActiveToCollection()).toBe(REFUSED);
    expect(calls).toEqual([["addCurrentToCollection", { documentId: "runtime-token-9" }]]);
    expect(refusals).toEqual(["the library could not change"]);
    expect(errors).toEqual([]);
  });

  it("publishes a refused remove's message and returns the response", async () => {
    const { bridge, calls } = libraryBridge(() => REFUSED);
    const { ports, errors, refusals } = makePorts({ bridge });
    const service = new LibraryService(ports);

    expect(await service.removeCollectionEntry("collection-7")).toBe(REFUSED);
    expect(calls).toEqual([["removeFromCollection", { collectionId: "collection-7" }]]);
    expect(refusals).toEqual(["the library could not change"]);
    expect(errors).toEqual([]);
  });

  it("returns null without a bridge call when no document is addressed", async () => {
    const { bridge, calls } = libraryBridge(() => OPERATION_OK);
    const { ports, errors, refusals } = makePorts({ bridge, token: null });
    const service = new LibraryService(ports);

    expect(await service.addActiveToCollection()).toBeNull();
    expect(calls).toEqual([]);
    expect(errors).toEqual([]);
    expect(refusals).toEqual([]);
  });

  it("passes successful lists and mutations through unchanged and reports nothing", async () => {
    const { bridge, calls } = libraryBridge((method) =>
      method === "listCollection"
        ? COLLECTION_OK
        : method === "listRecentFiles"
          ? RECENT_OK
          : OPERATION_OK,
    );
    const { ports, errors, refusals } = makePorts({ bridge, token: "runtime-token-9" });
    const service = new LibraryService(ports);

    expect(await service.listCollection()).toBe(COLLECTION_OK);
    expect(await service.listRecent()).toBe(RECENT_OK);
    expect(await service.addActiveToCollection()).toBe(OPERATION_OK);
    expect(await service.removeCollectionEntry("collection-7")).toBe(OPERATION_OK);
    expect(calls.map(([method]) => method)).toEqual([
      "listCollection",
      "listRecentFiles",
      "addCurrentToCollection",
      "removeFromCollection",
    ]);
    expect(errors).toEqual([]);
    expect(refusals).toEqual([]);
  });
});
