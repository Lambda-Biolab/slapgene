import type { MoleculeDocument } from "@slapgene/core";
import { describe, expect, it, vi } from "vitest";

import {
  DOCUMENT_CHANNELS,
  DROPPED_FILE_PATH_CHARACTER_LIMIT,
  FEATURE_CHANNELS,
  GEL_CHANNELS,
  type DocumentAutosaveResponse,
  type DocumentCreateResponse,
  type DocumentOpenResponse,
  type DocumentSaveResponse,
  type OperationResponse,
} from "../../src/shared/ipc";
import { registerDocumentIpc } from "../../src/main/document-ipc";
import type { DocumentService } from "../../src/main/document-service";
import { isTrustedIpcSender } from "../../src/main/sender-policy";

const TRUSTED_EVENT = Object.freeze({ kind: "trusted-event" });
const UNTRUSTED_EVENT = Object.freeze({ kind: "untrusted-event" });

const DOCUMENT: MoleculeDocument = {
  schemaVersion: 1,
  documentId: "doc-1",
  revision: 1,
  name: "test",
  molecule: "dna",
  topology: "linear",
  strandedness: "double",
  residues: "ACGT",
  features: [],
  primers: [],
  translations: [],
  editMarkers: [],
  methylation: { dam: false, dcm: false, ecoki: false },
  metadata: {},
  provenance: [],
};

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

const createdRefused: DocumentCreateResponse = {
  ok: false,
  code: "invalid-document",
  message: "refused",
  diagnostics: [],
};
const cancelled: DocumentOpenResponse = {
  ok: false,
  code: "cancelled",
  message: "cancelled",
  diagnostics: [],
};
const saveRefused: DocumentSaveResponse = {
  ok: false,
  code: "save-failed",
  message: "refused",
  diagnostics: [],
};
const autosaveRefused: DocumentAutosaveResponse = {
  ok: false,
  code: "autosave-failed",
  message: "refused",
  diagnostics: [],
};
const operationRefused: OperationResponse = {
  ok: false,
  code: "recovery-failed",
  message: "refused",
  diagnostics: [],
};

function stubService(calls: string[]): DocumentService {
  return {
    create: async () => {
      calls.push("create");
      return createdRefused;
    },
    open: async () => {
      calls.push("open");
      return cancelled;
    },
    openAny: async () => {
      calls.push("openAny");
      return cancelled;
    },
    openDroppedFile: async () => {
      calls.push("openDroppedFile");
      return cancelled;
    },
    inspectRecords: async () => {
      calls.push("inspectRecords");
      return cancelled;
    },
    openRecords: async () => {
      calls.push("openRecords");
      return {
        ok: false,
        code: "cancelled",
        message: "cancelled",
        diagnostics: [],
      };
    },
    registerRecoveredAncestor: async () => {
      calls.push("registerRecoveredAncestor");
      return cancelled;
    },
    setHybridization: async () => {
      calls.push("setHybridization");
      return { ok: true };
    },
    importFeatures: async () => {
      calls.push("importFeatures");
      return {
        ok: false,
        code: "cancelled",
        message: "cancelled",
        diagnostics: [],
      };
    },
    createGel: async () => {
      calls.push("createGel");
      return {
        ok: false,
        code: "invalid-document",
        message: "refused",
        diagnostics: [],
      };
    },
    saveGel: async () => {
      calls.push("saveGel");
      return saveRefused;
    },
    saveGelAs: async () => {
      calls.push("saveGelAs");
      return saveRefused;
    },
    openPath: async () => {
      calls.push("openPath");
      return cancelled;
    },
    openOsPath: async () => {
      calls.push("openOsPath");
      return cancelled;
    },
    save: async () => {
      calls.push("save");
      return saveRefused;
    },
    saveAs: async () => {
      calls.push("saveAs");
      return saveRefused;
    },
    export: async () => {
      calls.push("export");
      return {
        ok: false,
        code: "export-failed",
        message: "refused",
        diagnostics: [],
      };
    },
    autosave: async () => {
      calls.push("autosave");
      return autosaveRefused;
    },
    listRecoveryEntries: async () => ({ ok: true, entries: [] }),
    restoreRecoveryEntry: async () => {
      calls.push("restore");
      return cancelled;
    },
    discardRecoveryEntry: async () => {
      calls.push("discard");
      return operationRefused;
    },
    close: async () => {
      calls.push("close");
      return operationRefused;
    },
    sessionInfo: () => null,
    sourceBinding: () => null,
    isTargetOpen: () => false,
  };
}

function setup(): { registrar: FakeRegistrar; calls: string[] } {
  const registrar = new FakeRegistrar();
  const calls: string[] = [];
  registerDocumentIpc({
    handle: (channel, listener) => {
      registrar.handle(channel, listener);
    },
    isTrustedSender: (event) => event === TRUSTED_EVENT,
    service: stubService(calls),
  });
  return { registrar, calls };
}

describe("document IPC registration", () => {
  it("registers exactly one handler per document channel", () => {
    const { registrar } = setup();
    expect([...registrar.handlers.keys()].sort()).toEqual(
      [
        ...Object.values(DOCUMENT_CHANNELS),
        ...Object.values(GEL_CHANNELS),
        ...Object.values(FEATURE_CHANNELS),
      ].sort(),
    );
    expect(registrar.handlers.size).toBe(19);
  });

  it("refuses an untrusted sender without calling the service", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.save, UNTRUSTED_EVENT, {
      documentId: "doc-1",
      document: DOCUMENT,
      history: null,
    });
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(calls).toEqual([]);
  });

  it("refuses a malformed payload without calling the service", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.save, TRUSTED_EVENT, "not-an-object");
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("refuses a path field smuggled into a save payload", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.save, TRUSTED_EVENT, {
      documentId: "doc-1",
      document: DOCUMENT,
      history: null,
      path: "/etc/passwd",
    });
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("refuses a path field smuggled into an export payload", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.export, TRUSTED_EVENT, {
      documentId: "doc-1",
      document: DOCUMENT,
      history: null,
      formatId: "genbank",
      path: "/tmp/out.gb",
    });
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("dispatches a validated export payload to the service", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.export, TRUSTED_EVENT, {
      documentId: "doc-1",
      document: DOCUMENT,
      history: null,
      formatId: "genbank",
    });
    expect(response).toMatchObject({ ok: false, code: "export-failed" });
    expect(calls).toEqual(["export"]);
  });

  it("refuses an open call with a payload", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.open, TRUSTED_EVENT, {
      path: "/tmp/anything.dna",
    });
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("refuses paths and invalid indices on the record and feature payloads", async () => {
    const { registrar, calls } = setup();
    const smuggledRecords = await registrar.invoke(DOCUMENT_CHANNELS.openRecords, TRUSTED_EVENT, {
      inspectionId: "w1",
      indices: [0],
      path: "/tmp/source.fasta",
    });
    expect(smuggledRecords).toMatchObject({ ok: false, code: "invalid-payload" });

    const badIndex = await registrar.invoke(DOCUMENT_CHANNELS.openRecords, TRUSTED_EVENT, {
      inspectionId: "w1",
      indices: [-1],
    });
    expect(badIndex).toMatchObject({ ok: false, code: "invalid-payload" });

    const smuggledFeature = await registrar.invoke(FEATURE_CHANNELS.import, TRUSTED_EVENT, {
      documentId: "doc-1",
      path: "/tmp/track.gff3",
    });
    expect(smuggledFeature).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("dispatches a validated create payload to the service", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.create, TRUSTED_EVENT, {
      name: "New plasmid",
      molecule: "dna",
      topology: "circular",
      residues: "ACGT",
    });
    expect(response).toEqual(createdRefused);
    expect(calls).toEqual(["create"]);
  });

  it("refuses a create payload with a path, a session token or an unknown key", async () => {
    const { registrar, calls } = setup();
    for (const extra of [
      { path: "/tmp/new.dna" },
      { documentId: "session-token" },
      { revision: 4 },
    ]) {
      const response = await registrar.invoke(DOCUMENT_CHANNELS.create, TRUSTED_EVENT, {
        name: "New plasmid",
        molecule: "dna",
        topology: "circular",
        residues: "ACGT",
        ...extra,
      });
      expect(response, JSON.stringify(extra)).toMatchObject({
        ok: false,
        code: "invalid-payload",
      });
    }
    expect(calls).toEqual([]);
  });

  it("refuses a create payload with no residues or an unknown molecule", async () => {
    const { registrar, calls } = setup();
    const missing = await registrar.invoke(DOCUMENT_CHANNELS.create, TRUSTED_EVENT, {
      name: "New plasmid",
      molecule: "dna",
      topology: "circular",
    });
    expect(missing).toMatchObject({ ok: false, code: "invalid-payload" });

    const unknownMolecule = await registrar.invoke(DOCUMENT_CHANNELS.create, TRUSTED_EVENT, {
      name: "New plasmid",
      molecule: "genomic",
      topology: "linear",
      residues: "ACGT",
    });
    expect(unknownMolecule).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("dispatches a session token that differs from the canonical document id", async () => {
    // A project-loaded document keeps the id stored in the container while the
    // session token is fresh per open; the service, not the payload layer,
    // verifies that the two belong together.
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.autosave, TRUSTED_EVENT, {
      documentId: "session-token-1",
      document: { ...DOCUMENT, documentId: "other-doc" },
      history: null,
    });
    expect(response).toEqual(autosaveRefused);
    expect(calls).toEqual(["autosave"]);
  });

  it("dispatches a validated payload to the service", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.save, TRUSTED_EVENT, {
      documentId: "doc-1",
      document: DOCUMENT,
      history: null,
    });
    expect(response).toEqual(saveRefused);
    expect(calls).toEqual(["save"]);
  });

  it("refuses recovery payloads with extra keys", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.recoveryRestore, TRUSTED_EVENT, {
      recoveryId: "recovery-1",
      path: "/tmp/x",
    });
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("does not relay an internal error message that contains a path", async () => {
    const registrar = new FakeRegistrar();
    const calls: string[] = [];
    const service: DocumentService = {
      ...stubService(calls),
      save: async () => {
        throw new Error("EACCES: permission denied, open '/private/secret/plasmid.dna'");
      },
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      registerDocumentIpc({
        handle: (channel, listener) => {
          registrar.handle(channel, listener);
        },
        isTrustedSender: (event) => event === TRUSTED_EVENT,
        service,
      });
      const response = await registrar.invoke(DOCUMENT_CHANNELS.save, TRUSTED_EVENT, {
        documentId: "doc-1",
        document: DOCUMENT,
        history: null,
      });
      expect(response).toMatchObject({ ok: false, code: "internal-error" });
      expect(JSON.stringify(response)).not.toContain("/private/secret");
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });
});

describe("dropped-file IPC", () => {
  const DNA_PATH = "/tmp/fragments/source.dna";

  it("passes a valid absolute path to the service and returns its response", async () => {
    const { registrar } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.openDroppedFile, TRUSTED_EVENT, {
      path: DNA_PATH,
    });
    expect(response).toMatchObject({ ok: false, code: "cancelled" });
  });

  it("refuses an untrusted sender without opening the file", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(DOCUMENT_CHANNELS.openDroppedFile, UNTRUSTED_EVENT, {
      path: DNA_PATH,
    });
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(calls).toEqual([]);
  });

  it.each([
    ["a non-object payload", "not-an-object"],
    ["an extra smuggled field", { path: DNA_PATH, extra: true }],
    ["a relative path", { path: "fragments/source.dna" }],
    ["an empty path", { path: "" }],
    ["a NUL byte in the path", { path: "/tmp/source\u0000.dna" }],
    ["an over-long path", { path: `/tmp/${"a".repeat(DROPPED_FILE_PATH_CHARACTER_LIMIT)}` }],
  ])("refuses %s without calling the service", async (_label, payload) => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(
      DOCUMENT_CHANNELS.openDroppedFile,
      TRUSTED_EVENT,
      payload,
    );
    expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("forwards a named service refusal unchanged", async () => {
    const registrar = new FakeRegistrar();
    registerDocumentIpc({
      handle: (channel, listener) => registrar.handle(channel, listener),
      isTrustedSender: (event) => event === TRUSTED_EVENT,
      service: {
        ...stubService([]),
        openDroppedFile: async () => ({
          ok: false,
          code: "unsupported-format",
          message: "This file type is not a DNA source",
          diagnostics: [],
        }),
      },
    });
    const response = await registrar.invoke(DOCUMENT_CHANNELS.openDroppedFile, TRUSTED_EVENT, {
      path: DNA_PATH,
    });
    expect(response).toMatchObject({
      ok: false,
      code: "unsupported-format",
      message: "This file type is not a DNA source",
    });
  });
});

const RECOVERED_HISTORY = {
  schemaVersion: 2,
  documentId: DOCUMENT.documentId,
  states: [
    {
      kind: "snapshot",
      availability: "available",
      stateId: "state-1",
      sourceId: "source-1",
      documentId: DOCUMENT.documentId,
      revision: DOCUMENT.revision,
      document: DOCUMENT,
    },
  ],
  events: [
    {
      id: "event-1",
      branchId: "branch-1",
      parents: [],
      children: [],
      operation: {
        operationId: "operation-1",
        label: "Initial",
        parameters: {},
        execution: { kind: "root" },
      },
      author: "Ada",
      timestamp: "2026-01-02T03:04:05.000Z",
      revision: DOCUMENT.revision,
      inputs: [],
      outputStateIds: ["state-1"],
      legacyBlocks: [],
    },
  ],
  branches: [
    {
      id: "branch-1",
      name: "main",
      headEventId: "event-1",
      createdAt: "2026-01-02T03:04:05.000Z",
    },
  ],
  currentBranchId: "branch-1",
  currentEventId: "event-1",
  currentStateId: "state-1",
} as const;

describe("recovered ancestor IPC registration", () => {
  it("refuses smuggled fields and inconsistent documents with no service call", async () => {
    const { registrar, calls } = setup();
    const smuggled = await registrar.invoke(
      DOCUMENT_CHANNELS.registerRecoveredAncestor,
      TRUSTED_EVENT,
      { document: DOCUMENT, history: RECOVERED_HISTORY, path: "/tmp/recovered.dna" },
    );
    expect(smuggled).toMatchObject({ ok: false, code: "invalid-payload" });

    const mismatched = await registrar.invoke(
      DOCUMENT_CHANNELS.registerRecoveredAncestor,
      TRUSTED_EVENT,
      { document: DOCUMENT, history: { ...RECOVERED_HISTORY, documentId: "other-doc" } },
    );
    expect(mismatched).toMatchObject({ ok: false, code: "invalid-payload" });

    const untrusted = await registrar.invoke(
      DOCUMENT_CHANNELS.registerRecoveredAncestor,
      UNTRUSTED_EVENT,
      { document: DOCUMENT, history: RECOVERED_HISTORY },
    );
    expect(untrusted).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(calls).toEqual([]);
  });

  it("forwards a validated recovered document and History to the service", async () => {
    const { registrar, calls } = setup();
    const response = await registrar.invoke(
      DOCUMENT_CHANNELS.registerRecoveredAncestor,
      TRUSTED_EVENT,
      { document: DOCUMENT, history: RECOVERED_HISTORY },
    );
    expect(response).toEqual(cancelled);
    expect(calls).toEqual(["registerRecoveredAncestor"]);
  });
});

describe("sender policy", () => {
  it("accepts only the main window's top frame on the app bundle origin", () => {
    expect(
      isTrustedIpcSender({
        senderIsMainWindow: true,
        frameIsTop: true,
        frameUrl: "app://bundle/index.html",
      }),
    ).toBe(true);
  });

  it("rejects another sender, a subframe, and a foreign origin", () => {
    expect(
      isTrustedIpcSender({
        senderIsMainWindow: false,
        frameIsTop: true,
        frameUrl: "app://bundle/index.html",
      }),
    ).toBe(false);
    expect(
      isTrustedIpcSender({
        senderIsMainWindow: true,
        frameIsTop: false,
        frameUrl: "app://bundle/index.html",
      }),
    ).toBe(false);
    expect(
      isTrustedIpcSender({
        senderIsMainWindow: true,
        frameIsTop: true,
        frameUrl: "https://example.com/",
      }),
    ).toBe(false);
    expect(
      isTrustedIpcSender({
        senderIsMainWindow: true,
        frameIsTop: true,
        frameUrl: "not a url",
      }),
    ).toBe(false);
  });
});
