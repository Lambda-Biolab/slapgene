import { describe, expect, it } from "vitest";

import {
  BATCH_CHANNELS,
  COLLECTION_CHANNELS,
  DOCUMENT_FORMAT_IDS,
  RECENT_CHANNELS,
  type BatchPlanResponse,
  type BatchRunResponse,
  type HistoryTrimPlanResponse,
  type DocumentOpenResponse,
  type BatchPlanPayload,
  type HistoryTrimPlanPayload,
  type SaveSelectedHistoryTrimPayload,
  type SaveSelectedHistoryTrimResponse,
} from "../../src/shared/ipc";
import type { BatchService } from "../../src/main/batch-service";
import type { DocumentLibrary } from "../../src/main/document-library";
import { registerLibraryIpc } from "../../src/main/library-ipc";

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

const refusal: DocumentOpenResponse = {
  ok: false,
  code: "file-unreadable",
  message: "missing",
  diagnostics: [],
};

function stubBatch(calls: string[]): BatchService {
  return {
    async plan(payload: BatchPlanPayload): Promise<BatchPlanResponse> {
      calls.push(`plan:${payload.sourceFormatId}`);
      return {
        ok: true,
        batchId: "batch-1",
        sourceFormatId: payload.sourceFormatId,
        targetFormatId: payload.targetFormatId,
        collisionPolicy: payload.collisionPolicy,
        entries: [],
        summary: { total: 0, convert: 0, skip: 0, blocked: 0 },
      };
    },
    async run(): Promise<BatchRunResponse> {
      calls.push("run");
      return {
        ok: true,
        entries: [],
        summary: { total: 0, converted: 0, skipped: 0, failed: 0 },
      };
    },
    async planHistoryTrim(payload: HistoryTrimPlanPayload): Promise<HistoryTrimPlanResponse> {
      calls.push(`trim-plan:${String(payload.maxDepth)}`);
      return {
        ok: true,
        batchId: "trim-batch-1",
        maxDepth: payload.maxDepth,
        entries: [],
        summary: { total: 0, trim: 0, skip: 0, blocked: 0 },
      };
    },
    async saveSelectedHistoryTrim(
      payload: SaveSelectedHistoryTrimPayload,
    ): Promise<SaveSelectedHistoryTrimResponse> {
      calls.push(`trim-save:${payload.entryIds.length}`);
      return {
        ok: true,
        entries: [],
        summary: { total: 0, trimmed: 0, skipped: 0, failed: 0 },
      };
    },
  };
}

function stubLibrary(calls: string[]): DocumentLibrary {
  return {
    listCollection: () => {
      calls.push("collection:list");
      return { ok: true, entries: [] };
    },
    addCurrent: () => {
      calls.push("collection:add");
      return { ok: true };
    },
    removeFromCollection: () => {
      calls.push("collection:remove");
      return { ok: true };
    },
    openCollectionEntry: async () => {
      calls.push("collection:open");
      return refusal;
    },
    listRecent: () => {
      calls.push("recent:list");
      return { ok: true, entries: [] };
    },
    openRecentFile: async () => {
      calls.push("recent:open");
      return refusal;
    },
    recordRecent: () => undefined,
  };
}

function setup(options: { readonly batch?: BatchService } = {}): {
  registrar: FakeRegistrar;
  calls: string[];
} {
  const registrar = new FakeRegistrar();
  const calls: string[] = [];
  registerLibraryIpc({
    handle: (channel, listener) => {
      registrar.handle(channel, listener);
    },
    isTrustedSender: (event) => event === TRUSTED_EVENT,
    batch: options.batch ?? stubBatch(calls),
    library: stubLibrary(calls),
  });
  return { registrar, calls };
}

describe("batch and library IPC registration", () => {
  it("registers exactly one handler per channel", () => {
    const { registrar } = setup();
    expect([...registrar.handlers.keys()].sort()).toEqual(
      [
        ...Object.values(BATCH_CHANNELS),
        ...Object.values(COLLECTION_CHANNELS),
        ...Object.values(RECENT_CHANNELS),
      ].sort(),
    );
    expect(registrar.handlers.size).toBe(10);
  });

  it("refuses untrusted senders on every new channel without calling a service", async () => {
    const { registrar, calls } = setup();
    const channels = [
      ...Object.values(BATCH_CHANNELS),
      ...Object.values(COLLECTION_CHANNELS),
      ...Object.values(RECENT_CHANNELS),
    ];
    for (const channel of channels) {
      const response = await registrar.invoke(channel, UNTRUSTED_EVENT, {
        sourceFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
        collisionPolicy: "suffix",
      });
      expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    }
    expect(calls).toEqual([]);
  });

  it("rejects smuggled keys and invalid enums before the service runs", async () => {
    const { registrar, calls } = setup();
    const smuggled = await registrar.invoke(BATCH_CHANNELS.plan, TRUSTED_EVENT, {
      sourceFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
      collisionPolicy: "suffix",
      path: "/tmp/out",
    });
    expect(smuggled).toMatchObject({ ok: false, code: "invalid-payload" });

    const badPolicy = await registrar.invoke(BATCH_CHANNELS.plan, TRUSTED_EVENT, {
      sourceFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
      collisionPolicy: "overwrite",
    });
    expect(badPolicy).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("refuses a path field on every new channel before the service runs", async () => {
    const { registrar, calls } = setup();
    const payloads: ReadonlyArray<readonly [string, unknown]> = [
      [
        BATCH_CHANNELS.plan,
        {
          sourceFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
          targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
          collisionPolicy: "suffix",
          path: "/tmp/out",
        },
      ],
      [BATCH_CHANNELS.run, { batchId: "batch-1", path: "/tmp/out" }],
      [BATCH_CHANNELS.planHistoryTrim, { maxDepth: 2, path: "/tmp/out" }],
      [
        BATCH_CHANNELS.saveSelectedHistoryTrim,
        { batchId: "batch-1", entryIds: [], path: "/tmp/out" },
      ],
      [COLLECTION_CHANNELS.list, { path: "/tmp/out" }],
      [COLLECTION_CHANNELS.addCurrent, { documentId: "doc-1", path: "/tmp/out" }],
      [COLLECTION_CHANNELS.remove, { collectionId: "collection-1", path: "/tmp/out" }],
      [COLLECTION_CHANNELS.open, { collectionId: "collection-1", path: "/tmp/out" }],
      [RECENT_CHANNELS.list, { path: "/tmp/out" }],
      [RECENT_CHANNELS.open, { recentId: "recent-1", path: "/tmp/out" }],
    ];
    for (const [channel, payload] of payloads) {
      const response = await registrar.invoke(channel, TRUSTED_EVENT, payload);
      expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
    }
    expect(calls).toEqual([]);
  });

  it("forwards a valid plan and the library calls", async () => {
    const { registrar, calls } = setup();
    const plan = await registrar.invoke(BATCH_CHANNELS.plan, TRUSTED_EVENT, {
      sourceFormatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      targetFormatId: DOCUMENT_FORMAT_IDS.genbank,
      collisionPolicy: "skip",
    });
    expect(plan).toMatchObject({ ok: true, batchId: "batch-1" });

    expect(await registrar.invoke(COLLECTION_CHANNELS.list, TRUSTED_EVENT)).toMatchObject({
      ok: true,
    });
    expect(
      await registrar.invoke(COLLECTION_CHANNELS.addCurrent, TRUSTED_EVENT, {
        documentId: "token",
      }),
    ).toEqual({ ok: true });
    expect(await registrar.invoke(RECENT_CHANNELS.list, TRUSTED_EVENT)).toMatchObject({
      ok: true,
    });
    expect(calls).toEqual([
      "plan:snapgene-dna",
      "collection:list",
      "collection:add",
      "recent:list",
    ]);
  });

  it("validates and forwards History trim preview and Save Selected payloads", async () => {
    const { registrar, calls } = setup();
    const plan = await registrar.invoke(BATCH_CHANNELS.planHistoryTrim, TRUSTED_EVENT, {
      maxDepth: 2,
    });
    expect(plan).toMatchObject({ ok: true, batchId: "trim-batch-1", maxDepth: 2 });

    const saved = await registrar.invoke(BATCH_CHANNELS.saveSelectedHistoryTrim, TRUSTED_EVENT, {
      batchId: "trim-batch-1",
      entryIds: ["trim-batch-1:0"],
    });
    expect(saved).toMatchObject({ ok: true, summary: { total: 0 } });
    expect(calls).toEqual(["trim-plan:2", "trim-save:1"]);

    expect(
      await registrar.invoke(BATCH_CHANNELS.planHistoryTrim, TRUSTED_EVENT, { maxDepth: 1.5 }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(
      await registrar.invoke(BATCH_CHANNELS.saveSelectedHistoryTrim, TRUSTED_EVENT, {
        batchId: "trim-batch-1",
        entryIds: ["same", "same"],
      }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
  });

  it("runs a batch and forwards the per-file outcome the renderer draws", async () => {
    const runResult: BatchRunResponse = {
      ok: true,
      entries: [
        {
          sourceName: "good.dna",
          targetName: "good.gb",
          outcome: "converted",
          diagnostics: [],
        },
        {
          sourceName: "bad.dna",
          targetName: "bad.gb",
          outcome: "failed",
          diagnostics: [
            {
              code: "codec.genbank.invalid",
              path: "$",
              message: "the source could not be read",
              severity: "error",
            },
          ],
        },
      ],
      summary: { total: 2, converted: 1, skipped: 0, failed: 1 },
    };
    let seenBatchId: string | null = null;
    const batch: BatchService = {
      async plan(): Promise<BatchPlanResponse> {
        throw new Error("plan was not part of this run");
      },
      async run(payload): Promise<BatchRunResponse> {
        seenBatchId = payload.batchId;
        return runResult;
      },
      async planHistoryTrim(): Promise<HistoryTrimPlanResponse> {
        throw new Error("trim plan was not part of this run");
      },
      async saveSelectedHistoryTrim(): Promise<SaveSelectedHistoryTrimResponse> {
        throw new Error("trim save was not part of this run");
      },
    };
    const { registrar } = setup({ batch });

    const response = await registrar.invoke(BATCH_CHANNELS.run, TRUSTED_EVENT, {
      batchId: "batch-1",
    });
    expect(response).toEqual(runResult);
    expect(seenBatchId).toBe("batch-1");
  });

  it("forwards the batch run refusal the renderer receives on failure", async () => {
    const refusal: BatchRunResponse = {
      ok: false,
      code: "batch-failed",
      message: "The batch plan is no longer valid",
      diagnostics: [],
    };
    const batch: BatchService = {
      async plan(): Promise<BatchPlanResponse> {
        throw new Error("plan was not part of this run");
      },
      async run(): Promise<BatchRunResponse> {
        return refusal;
      },
      async planHistoryTrim(): Promise<HistoryTrimPlanResponse> {
        throw new Error("trim plan was not part of this run");
      },
      async saveSelectedHistoryTrim(): Promise<SaveSelectedHistoryTrimResponse> {
        throw new Error("trim save was not part of this run");
      },
    };
    const { registrar } = setup({ batch });

    const response = await registrar.invoke(BATCH_CHANNELS.run, TRUSTED_EVENT, {
      batchId: "batch-1",
    });
    expect(response).toEqual(refusal);
  });

  it("maps a batch run that throws to the path-free internal-error payload", async () => {
    const batch: BatchService = {
      async plan(): Promise<BatchPlanResponse> {
        throw new Error("plan was not part of this run");
      },
      async run(): Promise<BatchRunResponse> {
        throw new Error("EACCES: /home/user/secret");
      },
      async planHistoryTrim(): Promise<HistoryTrimPlanResponse> {
        throw new Error("trim plan was not part of this run");
      },
      async saveSelectedHistoryTrim(): Promise<SaveSelectedHistoryTrimResponse> {
        throw new Error("trim save was not part of this run");
      },
    };
    const { registrar } = setup({ batch });

    const response = await registrar.invoke(BATCH_CHANNELS.run, TRUSTED_EVENT, {
      batchId: "batch-1",
    });
    expect(response).toMatchObject({
      ok: false,
      code: "internal-error",
      message: "The operation failed",
      diagnostics: [],
    });
    expect(JSON.stringify(response)).not.toContain("/home/user/secret");
  });
});
