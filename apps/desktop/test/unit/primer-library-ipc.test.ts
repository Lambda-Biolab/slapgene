import { describe, expect, it } from "vitest";

import {
  PRIMER_LIBRARY_CHANNELS,
  type PrimerLibraryExportResponse,
  type PrimerLibraryImportResponse,
  type PrimerLibraryListResponse,
  type PrimerLibraryMutationResponse,
} from "../../src/shared/ipc";
import { registerPrimerLibraryIpc } from "../../src/main/primer-library-ipc";
import type { PrimerLibrary } from "../../src/main/primer-library";

const TRUSTED_EVENT = Object.freeze({ kind: "trusted" });
const UNTRUSTED_EVENT = Object.freeze({ kind: "untrusted" });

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

function stubLibrary(calls: string[]): PrimerLibrary {
  const listed: PrimerLibraryListResponse = { ok: true, entries: [] };
  const mutated: PrimerLibraryMutationResponse = { ok: true, entries: [] };
  const imported: PrimerLibraryImportResponse = { ok: true, added: 0, skipped: 0, entries: [] };
  const exported: PrimerLibraryExportResponse = {
    ok: true,
    fileName: "primers.csv",
    entryCount: 0,
  };
  return {
    list: () => {
      calls.push("list");
      return listed;
    },
    add: (payload) => {
      calls.push(`add:${payload.name}`);
      return mutated;
    },
    update: (payload) => {
      calls.push(`update:${payload.primerId}`);
      return mutated;
    },
    remove: (payload) => {
      calls.push(`remove:${payload.primerId}`);
      return mutated;
    },
    importFromDocument: (payload) => {
      calls.push(`import-document:${payload.documentId}`);
      return imported;
    },
    importCsv: async () => {
      calls.push("import-csv");
      return imported;
    },
    exportCsv: async () => {
      calls.push("export-csv");
      return exported;
    },
  };
}

function register(trusted: boolean, calls: string[]): FakeRegistrar {
  const registrar = new FakeRegistrar();
  registerPrimerLibraryIpc({
    handle: (channel, listener) => {
      registrar.handle(channel, listener);
    },
    isTrustedSender: () => trusted,
    library: stubLibrary(calls),
  });
  return registrar;
}

function registerWith(library: PrimerLibrary): FakeRegistrar {
  const registrar = new FakeRegistrar();
  registerPrimerLibraryIpc({
    handle: (channel, listener) => {
      registrar.handle(channel, listener);
    },
    isTrustedSender: () => true,
    library,
  });
  return registrar;
}

function primer(name: string): Record<string, unknown> {
  return {
    id: `id-${name}`,
    name,
    sequence: "ACGT",
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

describe("primer library IPC", () => {
  it("registers every primer-library channel", () => {
    const registrar = register(true, []);
    expect([...registrar.handlers.keys()].sort()).toEqual(
      Object.values(PRIMER_LIBRARY_CHANNELS).sort(),
    );
  });

  it("refuses an untrusted sender before the service runs", async () => {
    const calls: string[] = [];
    const registrar = register(false, calls);
    for (const channel of Object.values(PRIMER_LIBRARY_CHANNELS)) {
      const response = await registrar.invoke(channel, UNTRUSTED_EVENT);
      expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    }
    expect(calls).toEqual([]);
  });

  it("validates payloads strictly and never smuggles a path into the service", async () => {
    const calls: string[] = [];
    const registrar = register(true, calls);
    const smuggled = await registrar.invoke(PRIMER_LIBRARY_CHANNELS.add, TRUSTED_EVENT, {
      name: "primer",
      sequence: "ACGT",
      notes: "",
      path: "/tmp/library",
    });
    expect(smuggled).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);

    const malformed = await registrar.invoke(PRIMER_LIBRARY_CHANNELS.update, TRUSTED_EVENT, {
      primerId: "pl-1",
      name: "primer",
      sequence: "ACGT",
    });
    expect(malformed).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("dispatches trusted requests to the service", async () => {
    const calls: string[] = [];
    const registrar = register(true, calls);
    expect(await registrar.invoke(PRIMER_LIBRARY_CHANNELS.list, TRUSTED_EVENT)).toMatchObject({
      ok: true,
    });
    await registrar.invoke(PRIMER_LIBRARY_CHANNELS.add, TRUSTED_EVENT, {
      name: "primer",
      sequence: "ACGT",
      notes: "",
    });
    await registrar.invoke(PRIMER_LIBRARY_CHANNELS.update, TRUSTED_EVENT, {
      primerId: "pl-1",
      name: "primer",
      sequence: "ACGT",
      notes: "",
    });
    await registrar.invoke(PRIMER_LIBRARY_CHANNELS.remove, TRUSTED_EVENT, {
      primerId: "pl-1",
    });
    await registrar.invoke(PRIMER_LIBRARY_CHANNELS.importDocument, TRUSTED_EVENT, {
      documentId: "doc-1",
      primers: [primer("one")],
    });
    await registrar.invoke(PRIMER_LIBRARY_CHANNELS.importCsv, TRUSTED_EVENT);
    await registrar.invoke(PRIMER_LIBRARY_CHANNELS.exportCsv, TRUSTED_EVENT);
    expect(calls).toEqual([
      "list",
      "add:primer",
      "update:pl-1",
      "remove:pl-1",
      "import-document:doc-1",
      "import-csv",
      "export-csv",
    ]);
  });

  it("rejects a payload on the no-payload channels", async () => {
    const calls: string[] = [];
    const registrar = register(true, calls);
    const response = await registrar.invoke(PRIMER_LIBRARY_CHANNELS.exportCsv, TRUSTED_EVENT, {
      path: "/tmp/out.csv",
    });
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("forwards a cancelled and a failed CSV import unchanged", async () => {
    const cancelled: PrimerLibraryImportResponse = {
      ok: false,
      code: "cancelled",
      message: "No primer CSV was chosen",
      diagnostics: [],
    };
    const failed: PrimerLibraryImportResponse = {
      ok: false,
      code: "file-unreadable",
      message: "The primer CSV could not be read",
      diagnostics: [],
    };

    for (const outcome of [cancelled, failed]) {
      const library: PrimerLibrary = {
        ...stubLibrary([]),
        importCsv: async () => outcome,
      };
      const response = await registerWith(library).invoke(
        PRIMER_LIBRARY_CHANNELS.importCsv,
        TRUSTED_EVENT,
      );
      expect(response).toEqual(outcome);
    }
  });

  it("forwards a cancelled and a failed CSV export unchanged", async () => {
    const cancelled: PrimerLibraryExportResponse = {
      ok: false,
      code: "cancelled",
      message: "No export path was chosen",
      diagnostics: [],
    };
    const failed: PrimerLibraryExportResponse = {
      ok: false,
      code: "library-failed",
      message: "The primer CSV could not be written",
      diagnostics: [],
    };

    for (const outcome of [cancelled, failed]) {
      const library: PrimerLibrary = {
        ...stubLibrary([]),
        exportCsv: async () => outcome,
      };
      const response = await registerWith(library).invoke(
        PRIMER_LIBRARY_CHANNELS.exportCsv,
        TRUSTED_EVENT,
      );
      expect(response).toEqual(outcome);
    }
  });
});
