import { createHash } from "node:crypto";

import {
  DocumentAuthority,
  appendSnapshotEvent,
  createRootHistory,
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  parseLoadResult,
  withoutActiveDocumentMetadata,
  withoutNativePreservationContext,
  type HistoryGraph,
  type HistoryState,
  type LoadResult,
  type MoleculeDocument,
} from "@slapgene/core";
import { unzipSync, zipSync } from "fflate";
import { initWasmSync } from "lzma-wasm";
import { beforeAll, describe, expect, it } from "vitest";

import {
  NATIVE_PRESERVATION_METADATA_FIELD,
  NATIVE_REASON_CODES,
  assessNativePreservation,
  canonicalJsonBytes,
  crc32Hex,
  createDocumentRepository,
  createProjectFile,
  decodeRecoveryJournal,
  encodeRecoveryJournal,
  FORMAT_IDS,
  readPersistedNativePreservationContext,
  readProjectFile,
  upsertProjectDocument,
  writeProjectFile,
  type NativePreservationContext,
  type RecoveryJournalPayload,
} from "../src/index.js";
import { writeSnapgeneNativeHistoryDna } from "./history-snapgene-writer.js";
import { fixedClock, MemoryStore, NOW, replaceEntry, savePointFor } from "./helpers/project.js";

const DOCUMENT_ID = "lifecycle-native-document";
const PROJECT_ID = "lifecycle-project";

function requireOk<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly diagnostics: readonly { readonly message: string }[] },
  label: string,
): T {
  if (!result.ok) {
    throw new Error(`${label}: ${result.diagnostics.map((entry) => entry.message).join("; ")}`);
  }
  return result.value;
}

function requirePresent<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`missing ${label}`);
  }
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string`);
  }
  return value;
}

function requireLoaded(result: LoadResult): Extract<LoadResult, { readonly status: "loaded" }> {
  expect(result.status).toBe("loaded");
  if (result.status !== "loaded") {
    throw new Error(`load failed with ${result.reason}`);
  }
  return result;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function moleculeDocument(name: string, residues: string, revision: number): MoleculeDocument {
  return {
    ...moleculeDocumentFromDraft({
      documentId: DOCUMENT_ID,
      name,
      molecule: "dna",
      topology: "linear",
      residues,
    }),
    revision,
  };
}

function historyFor(parent: MoleculeDocument, current: MoleculeDocument): HistoryGraph {
  let sequence = 0;
  const clock = {
    nextId: (prefix: string): string => {
      sequence += 1;
      return `${prefix}:lifecycle:${String(sequence)}`;
    },
  };
  const root = createRootHistory(parent, clock);
  const relabeled: HistoryGraph = {
    ...root,
    events: root.events.map((event) => ({
      ...event,
      operation: { ...event.operation, label: parent.name },
    })),
  };
  return appendSnapshotEvent(relabeled, {
    inputDocument: parent,
    outputDocument: current,
    label: "newFileFromSelection",
    parameters: {},
    clock,
  });
}

interface NativeSource {
  readonly bytes: Uint8Array;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly context: NativePreservationContext;
}

async function loadNativeSource(): Promise<NativeSource> {
  const parent = moleculeDocument("Parent source.dna", "GATCCGTA", 0);
  const current = moleculeDocument("Current product.dna", "GATCTAGCGATCTGAC", 1);
  const history = historyFor(parent, current);
  const bytes = requireOk(writeSnapgeneNativeHistoryDna(current, history), "write native source");
  const store = new MemoryStore();
  store.bytes = new Uint8Array(bytes);
  const repository = createDocumentRepository({
    formatId: FORMAT_IDS.snapgeneDna,
    store,
    now: () => NOW,
    documentId: DOCUMENT_ID,
    displayName: "Current product.dna",
  });
  const loaded = await repository.load(DOCUMENT_ID);
  expect(loaded.status).toBe("loaded");
  if (loaded.status !== "loaded" || loaded.history === null) {
    throw new Error("native source did not load with History");
  }
  const context = requireOk(
    readPersistedNativePreservationContext(loaded.document),
    "read loaded native context",
  );
  if (context === null) throw new Error("loaded native document has no preservation context");
  return { bytes, document: loaded.document, history: loaded.history, context };
}

function rawHistoryBlocks(document: MoleculeDocument): readonly Record<string, unknown>[] {
  const metadata = document.metadata as Record<string, unknown>;
  const snapgene = metadata["snapgene"] as Record<string, unknown> | undefined;
  const blockOrder = snapgene?.["blockOrder"];
  if (!Array.isArray(blockOrder)) return [];
  return blockOrder.filter((entry): entry is Record<string, unknown> => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
    const record = entry as Record<string, unknown>;
    const type = record["type"];
    return record["role"] === "raw" && (type === 0x07 || type === 0x0b);
  });
}

function rawHistoryPayloads(document: MoleculeDocument): readonly string[] {
  return rawHistoryBlocks(document)
    .map((block) => block["payloadBase64"])
    .filter((payload): payload is string => typeof payload === "string");
}

function expectCurrentSnapshotDocument(
  history: HistoryGraph | null,
  document: MoleculeDocument,
): void {
  const presentHistory = requirePresent(history, "History");
  const state = presentHistory.states.find(
    (candidate) => candidate.stateId === presentHistory.currentStateId,
  );
  expect(state).toMatchObject({
    kind: "snapshot",
    availability: "available",
    document,
  });
}

function expectDowngradedContext(context: NativePreservationContext): void {
  expect(
    context.eligibility.levels.every((level) => !level.eligible && level.status === "UNSUPPORTED"),
  ).toBe(true);
}

function entryTexts(bytes: Uint8Array): string {
  return Object.values(unzipSync(bytes))
    .map((entry) => new TextDecoder().decode(entry))
    .join("\n");
}

function replaceProjectNativeContext(
  bytes: Uint8Array,
  mutateDocument: (document: Record<string, unknown>) => Record<string, unknown>,
): Uint8Array {
  const entries = unzipSync(bytes);
  const manifestText = entries["manifest.json"];
  if (manifestText === undefined) throw new Error("project manifest is missing");
  const manifest = JSON.parse(new TextDecoder().decode(manifestText)) as {
    documents: readonly { documentPath: string; historyPath: string | null }[];
  };
  for (const entry of manifest.documents) {
    const documentBytes = entries[entry.documentPath];
    if (documentBytes === undefined) throw new Error("project document entry is missing");
    const document = JSON.parse(new TextDecoder().decode(documentBytes)) as Record<string, unknown>;
    const mutatedDocument = mutateDocument(document);
    entries[entry.documentPath] = new TextEncoder().encode(JSON.stringify(mutatedDocument));
    if (entry.historyPath === null) continue;
    const historyBytes = entries[entry.historyPath];
    if (historyBytes === undefined) throw new Error("project History entry is missing");
    const history = JSON.parse(new TextDecoder().decode(historyBytes)) as {
      currentStateId: string;
      states: readonly Record<string, unknown>[];
    };
    entries[entry.historyPath] = new TextEncoder().encode(
      JSON.stringify({
        ...history,
        states: history.states.map((state) =>
          state["stateId"] === history.currentStateId &&
          state["kind"] === "snapshot" &&
          state["availability"] === "available"
            ? { ...state, document: mutatedDocument }
            : state,
        ),
      }),
    );
  }
  const zippable = Object.create(null) as Record<string, [Uint8Array, { mtime: Date }]>;
  for (const [name, content] of Object.entries(entries)) {
    zippable[name] = [content, { mtime: new Date(NOW) }];
  }
  return zipSync(zippable, { level: 6 });
}

function tamperPreservationContext(document: Record<string, unknown>): Record<string, unknown> {
  const metadata = document["metadata"] as Record<string, unknown>;
  const context = metadata[NATIVE_PRESERVATION_METADATA_FIELD] as Record<string, unknown>;
  const source = context["source"] as Record<string, unknown>;
  return {
    ...document,
    metadata: {
      ...metadata,
      [NATIVE_PRESERVATION_METADATA_FIELD]: {
        ...context,
        source: { ...source, arbitraryPath: "/tmp/forbidden" },
      },
    },
  };
}

function currentSnapshot(history: HistoryGraph): HistoryState & {
  readonly kind: "snapshot";
  readonly availability: "available";
} {
  const state = history.states.find((candidate) => candidate.stateId === history.currentStateId);
  if (state === undefined || state.kind !== "snapshot" || state.availability !== "available") {
    throw new Error("history has no available current snapshot");
  }
  return state;
}

describe("native preservation lifecycle policy", () => {
  beforeAll(() => {
    initWasmSync();
  });

  it("does not repeat raw History metadata per snapshot and removes stale native data on project trim", async () => {
    const source = await loadNativeSource();
    expect(rawHistoryBlocks(source.document).length).toBeGreaterThan(0);

    const nextDocument: MoleculeDocument = {
      ...source.document,
      revision: source.document.revision + 1,
      residues: `${source.document.residues}A`,
      methylation: { dam: true, dcm: false, ecoki: false },
    };
    const extended = requireOk(
      parseHistoryGraph(
        appendSnapshotEvent(source.history, {
          inputDocument: source.document,
          outputDocument: nextDocument,
          label: "Insert",
          parameters: {},
          operation: {
            kind: "set-methylation",
            flags: { dam: true, dcm: false, ecoki: false },
          },
          clock: {
            nextId: (() => {
              let sequence = 200;
              return (prefix: string): string => {
                sequence += 1;
                return `${prefix}:lifecycle-extend:${String(sequence)}`;
              };
            })(),
          },
        }),
      ),
      "extend native history",
    );
    const extendedStates = extended.states.filter(
      (state) => state.kind === "snapshot" && state.availability === "available",
    );
    const extendedSerialized = JSON.stringify(extended);
    for (const state of extendedStates.slice(0, -1)) {
      expect(state.document.metadata[NATIVE_PRESERVATION_METADATA_FIELD]).toBeUndefined();
      expect(rawHistoryBlocks(state.document)).toHaveLength(0);
    }
    const current = currentSnapshot(extended);
    expect(current.document).toEqual(nextDocument);
    expect(current.document.metadata[NATIVE_PRESERVATION_METADATA_FIELD]).toBeDefined();
    for (const payload of rawHistoryPayloads(source.document)) {
      expect(extendedSerialized.split(payload).length - 1).toBe(1);
    }

    const created = requireOk(
      createProjectFile(
        {
          projectId: PROJECT_ID,
          documents: [
            {
              document: nextDocument,
              history: extended,
              savePoint: savePointFor(nextDocument, NOW, extended),
            },
          ],
        },
        fixedClock(),
      ),
      "create native project",
    );
    const record = requirePresent(created.documents[0], "project record");
    const document = record.document as MoleculeDocument;
    const history = requirePresent(record.history, "project History");
    expect(rawHistoryBlocks(document).length).toBeGreaterThan(0);
    const removedNode = requirePresent(
      source.context.nativeHistory.nodes.find((node) => node.snapshotPacketRecordId !== null),
      "native node snapshot",
    );
    const snapshotPacketId = requirePresent(
      removedNode.snapshotPacketRecordId,
      "node snapshot packet ID",
    );
    const packet = requirePresent(
      source.context.packetInventory.find((entry) => entry.recordId === snapshotPacketId),
      "native node packet",
    );
    const retainedBlockIndex = requirePresent(
      packet.retainedBlockIndex,
      "retained node packet index",
    );
    const metadata = document.metadata as Record<string, unknown>;
    const snapgene = metadata["snapgene"] as Record<string, unknown>;
    const fullBlockOrder = snapgene["blockOrder"] as readonly Record<string, unknown>[];
    const removedBlock = requirePresent(fullBlockOrder[retainedBlockIndex], "removed raw block");
    const removedPayload = requireString(removedBlock["payloadBase64"], "removed raw payload");

    const preJournalPayload: RecoveryJournalPayload = {
      documentId: DOCUMENT_ID,
      baseRevision: 0,
      revision: document.revision,
      formatId: "opengene-project",
      createdAt: NOW,
      document,
      history,
      targetBinding: {
        canonicalPath: "/tmp/lifecycle-project.sdna",
        fileId: "1:2",
        byteLength: 4,
        sha256: "a".repeat(64),
      },
    };
    const preJournal = requireOk(
      encodeRecoveryJournal(preJournalPayload),
      "encode pre-trim journal",
    );
    expect(new TextDecoder().decode(preJournal)).toContain(removedPayload);

    const authority = requireOk(
      DocumentAuthority.create([{ document, history }]),
      "create lifecycle authority",
    );
    const trimmedHistory = requirePresent(
      requireOk(authority.trimHistoryByDepth(DOCUMENT_ID, 0), "trim native project history"),
      "trimmed History",
    );
    const removedEvent = requirePresent(
      history.events.find((event) => !trimmedHistory.events.some((kept) => kept.id === event.id)),
      "removed native event",
    );

    const upserted = requireOk(
      upsertProjectDocument(
        created,
        { document, history: trimmedHistory },
        PROJECT_ID,
        fixedClock("2026-01-03T00:00:00.000Z"),
      ),
      "upsert trimmed native project",
    );
    const postBytes = requireOk(
      writeProjectFile(upserted, fixedClock("2026-01-03T00:00:00.000Z")),
      "write trimmed project",
    );
    const postText = entryTexts(postBytes);
    expect(postText).not.toContain(removedPayload);
    expect(postText).not.toContain(NATIVE_PRESERVATION_METADATA_FIELD);
    expect(postText).not.toContain(removedEvent.id);
    expect(postText).not.toContain(source.context.source.sourceId);
    const postRead = requireOk(readProjectFile(postBytes), "read trimmed project");
    const postRecord = requirePresent(postRead.documents[0], "trimmed project record");
    const postDocument = postRecord.document as MoleculeDocument;
    expect(postDocument.metadata[NATIVE_PRESERVATION_METADATA_FIELD]).toBeUndefined();
    expect(rawHistoryBlocks(postDocument)).toHaveLength(0);
    const postHistory = requirePresent(postRecord.history, "trimmed project History");
    expectCurrentSnapshotDocument(postHistory, postDocument);
    expect(postHistory.events.some((event) => event.id === removedEvent.id)).toBe(false);

    const trimmedJournalPayload: RecoveryJournalPayload = {
      ...preJournalPayload,
      revision: document.revision,
      document,
      history: trimmedHistory,
    };
    const trimmedJournal = requireOk(
      encodeRecoveryJournal(trimmedJournalPayload),
      "encode trimmed journal",
    );
    const trimmedJournalText = new TextDecoder().decode(trimmedJournal);
    expect(trimmedJournalText).not.toContain(removedPayload);
    expect(trimmedJournalText).not.toContain(NATIVE_PRESERVATION_METADATA_FIELD);
    expect(trimmedJournalText).not.toContain(removedEvent.id);
    expect(trimmedJournalText).not.toContain(source.context.source.sourceId);
    const decodedJournal = requireOk(
      decodeRecoveryJournal(trimmedJournal),
      "decode trimmed journal",
    );
    expect(
      decodedJournal.payload.document.metadata[NATIVE_PRESERVATION_METADATA_FIELD],
    ).toBeUndefined();
    expect(rawHistoryBlocks(decodedJournal.payload.document)).toHaveLength(0);
    expectCurrentSnapshotDocument(decodedJournal.payload.history, decodedJournal.payload.document);
  });

  it("removes stale raw native History when a context-free legacy project erases History", async () => {
    const source = await loadNativeSource();
    const legacyDocument = withoutNativePreservationContext(source.document);
    const legacyHistory = requireOk(
      parseHistoryGraph({
        ...source.history,
        states: source.history.states.map((state) =>
          state.kind === "snapshot" && state.availability === "available"
            ? { ...state, document: withoutNativePreservationContext(state.document) }
            : state,
        ),
      }),
      "strip legacy preservation context",
    );
    const payloads = rawHistoryPayloads(legacyDocument);
    expect(payloads.length).toBeGreaterThan(0);

    const created = requireOk(
      createProjectFile(
        {
          projectId: PROJECT_ID,
          documents: [
            {
              document: legacyDocument,
              history: legacyHistory,
              savePoint: savePointFor(legacyDocument, NOW, legacyHistory),
            },
          ],
        },
        fixedClock(),
      ),
      "create context-free legacy project",
    );
    const erased = requireOk(
      upsertProjectDocument(
        created,
        { document: legacyDocument, history: null },
        PROJECT_ID,
        fixedClock(),
      ),
      "erase legacy project History",
    );
    const erasedBytes = requireOk(writeProjectFile(erased, fixedClock()), "write erased project");
    const erasedText = entryTexts(erasedBytes);
    for (const payload of payloads) expect(erasedText).not.toContain(payload);
    const erasedRead = requireOk(readProjectFile(erasedBytes), "read erased project");
    const erasedDocument = requirePresent(erasedRead.documents[0], "erased record")
      .document as MoleculeDocument;
    expect(erasedRead.documents[0]?.history).toBeNull();
    expect(rawHistoryBlocks(erasedDocument)).toHaveLength(0);

    const editedDocument: MoleculeDocument = {
      ...legacyDocument,
      revision: legacyDocument.revision + 1,
      residues: `${legacyDocument.residues}A`,
    };
    const editedHistory = requireOk(
      parseHistoryGraph(
        appendSnapshotEvent(legacyHistory, {
          inputDocument: legacyDocument,
          outputDocument: editedDocument,
          label: "Insert",
          parameters: {},
          clock: {
            nextId: (prefix: string): string => `${prefix}:legacy-erase:1`,
          },
        }),
      ),
      "extend legacy History",
    );
    const editedCreated = requireOk(
      createProjectFile(
        {
          projectId: PROJECT_ID,
          documents: [
            {
              document: editedDocument,
              history: editedHistory,
              savePoint: savePointFor(editedDocument, NOW, editedHistory),
            },
          ],
        },
        fixedClock(),
      ),
      "create edited context-free legacy project",
    );
    const editedErased = requireOk(
      upsertProjectDocument(
        editedCreated,
        { document: editedDocument, history: null },
        PROJECT_ID,
        fixedClock(),
      ),
      "erase edited legacy project History",
    );
    const editedBytes = requireOk(
      writeProjectFile(editedErased, fixedClock()),
      "write edited erased project",
    );
    expect(entryTexts(editedBytes)).not.toContain(payloads[0] ?? "");
    const editedRead = requireOk(readProjectFile(editedBytes), "read edited erased project");
    const editedDocumentAfter = requirePresent(editedRead.documents[0], "edited erased record")
      .document as MoleculeDocument;
    expect(rawHistoryBlocks(editedDocumentAfter)).toHaveLength(0);

    const opaqueDocument: MoleculeDocument = {
      ...legacyDocument,
      metadata: {
        ...legacyDocument.metadata,
        snapgene: {
          ...(legacyDocument.metadata["snapgene"] as Record<string, unknown>),
          blockOrder: [
            {
              role: "raw",
              type: 0x07,
              label: "history-tree",
              payloadBase64: "b3BhcXVl",
            },
          ],
        },
      },
    };
    const opaqueCreated = requireOk(
      createProjectFile(
        { projectId: PROJECT_ID, documents: [{ document: opaqueDocument, history: null }] },
        fixedClock(),
      ),
      "create opaque raw-only project",
    );
    const opaqueBytes = requireOk(
      writeProjectFile(opaqueCreated, fixedClock()),
      "write opaque raw-only project",
    );
    const opaqueRead = requireOk(readProjectFile(opaqueBytes), "read opaque raw-only project");
    const opaqueAfter = requirePresent(opaqueRead.documents[0], "opaque record")
      .document as MoleculeDocument;
    expect(rawHistoryBlocks(opaqueAfter)).toHaveLength(1);
  });

  it("downgrades persisted context eligibility and isolates invalid context on project and journal load", async () => {
    const source = await loadNativeSource();
    const created = requireOk(
      createProjectFile(
        {
          projectId: PROJECT_ID,
          documents: [
            {
              document: source.document,
              history: source.history,
              savePoint: savePointFor(source.document, NOW, source.history),
            },
          ],
        },
        fixedClock(),
      ),
      "create validation project",
    );
    const projectBytes = requireOk(
      writeProjectFile(created, fixedClock()),
      "write validation project",
    );
    const read = requireOk(readProjectFile(projectBytes), "read validation project");
    const record = requirePresent(read.documents[0], "validation record");
    const loadedDocument = record.document as MoleculeDocument;
    const loadedHistory = requirePresent(record.history, "validation History");
    const loadedContext = requirePresent(
      requireOk(
        readPersistedNativePreservationContext(loadedDocument),
        "read downgraded project context",
      ),
      "downgraded project context",
    );
    expectDowngradedContext(loadedContext);
    expect(
      loadedContext.eligibility.levels.every((level) =>
        level.reasonCodes.includes(NATIVE_REASON_CODES.sourceMissing),
      ),
    ).toBe(true);
    expectCurrentSnapshotDocument(loadedHistory, loadedDocument);
    const fresh = assessNativePreservation(loadedContext, {
      sourceBytes: source.bytes,
      imported: { document: loadedDocument, history: loadedHistory },
      current: { document: loadedDocument, history: loadedHistory },
    });
    expect(fresh.contextFreshness.fresh).toBe(true);

    const tamperedBytes = replaceProjectNativeContext(projectBytes, tamperPreservationContext);
    const tamperedRead = requireOk(readProjectFile(tamperedBytes), "read tampered project");
    const tamperedRecord = requirePresent(tamperedRead.documents[0], "tampered record");
    const tamperedDocument = tamperedRecord.document as MoleculeDocument;
    expect(tamperedDocument.documentId).toBe(DOCUMENT_ID);
    expect(tamperedDocument.metadata[NATIVE_PRESERVATION_METADATA_FIELD]).toBeUndefined();
    expectCurrentSnapshotDocument(tamperedRecord.history, tamperedDocument);
    const projectStore = new MemoryStore();
    projectStore.bytes = tamperedBytes;
    const projectRepository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store: projectStore,
      now: () => NOW,
    });
    const repositoryLoaded = requireLoaded(await projectRepository.load(DOCUMENT_ID));
    expect(repositoryLoaded.document).toEqual(tamperedDocument);
    expect(parseLoadResult(repositoryLoaded).ok).toBe(true);

    const binding = {
      canonicalPath: "/tmp/lifecycle-native.dna",
      fileId: "1:2",
      byteLength: source.bytes.length,
      sha256: sha256Hex(source.bytes),
    };
    const journalPayload: RecoveryJournalPayload = {
      documentId: DOCUMENT_ID,
      baseRevision: 0,
      revision: source.document.revision,
      formatId: "snapgene-dna",
      createdAt: NOW,
      document: source.document,
      history: source.history,
      targetBinding: binding,
    };
    const journalBytes = requireOk(
      encodeRecoveryJournal(journalPayload),
      "encode validation journal",
    );
    const decoded = requireOk(decodeRecoveryJournal(journalBytes), "decode validation journal");
    const decodedContext = requirePresent(
      requireOk(
        readPersistedNativePreservationContext(decoded.payload.document),
        "read decoded journal context",
      ),
      "decoded journal context",
    );
    expectDowngradedContext(decodedContext);
    expect(decodedContext.eligibility.levels[0]?.reasonCodes).toContain(
      NATIVE_REASON_CODES.sourceMissing,
    );
    expectCurrentSnapshotDocument(decoded.payload.history, decoded.payload.document);

    const validJournalRecord = JSON.parse(new TextDecoder().decode(journalBytes)) as {
      payload: RecoveryJournalPayload;
      checksum: string;
    } & Record<string, unknown>;
    const staleBindingJournal = requireOk(
      encodeRecoveryJournal({
        ...journalPayload,
        targetBinding: { ...binding, sha256: "b".repeat(64) },
      }),
      "encode stale binding journal",
    );
    const staleDecoded = requireOk(
      decodeRecoveryJournal(staleBindingJournal),
      "decode stale binding journal",
    );
    const staleContext = requirePresent(
      requireOk(
        readPersistedNativePreservationContext(staleDecoded.payload.document),
        "read stale journal context",
      ),
      "stale journal context",
    );
    expect(
      staleContext.eligibility.levels.some((level) =>
        level.reasonCodes.includes(NATIVE_REASON_CODES.sourceStale),
      ),
    ).toBe(true);
    expect(validJournalRecord.payload.documentId).toBe(DOCUMENT_ID);

    const sourceDocumentJson = JSON.parse(JSON.stringify(source.document)) as Record<
      string,
      unknown
    >;
    const tamperedDocumentJson = tamperPreservationContext(sourceDocumentJson);
    const tamperedHistory = {
      ...source.history,
      states: source.history.states.map((state) =>
        state.stateId === source.history.currentStateId &&
        state.kind === "snapshot" &&
        state.availability === "available"
          ? { ...state, document: tamperedDocumentJson }
          : state,
      ),
    };
    const tamperedPayload: RecoveryJournalPayload = {
      ...validJournalRecord.payload,
      document: tamperedDocumentJson as unknown as MoleculeDocument,
      history: tamperedHistory as unknown as HistoryGraph,
    };
    const tamperedJournalRecord = {
      ...validJournalRecord,
      payload: tamperedPayload,
      checksum: crc32Hex(canonicalJsonBytes(tamperedPayload)),
    };
    const tamperedLog = new TextDecoder().decode(
      new TextEncoder().encode(JSON.stringify(tamperedJournalRecord)),
    );
    expect(tamperedLog).toContain("arbitraryPath");
    const tamperedDecoded = requireOk(
      decodeRecoveryJournal(new TextEncoder().encode(JSON.stringify(tamperedJournalRecord))),
      "decode tampered journal",
    );
    expect(
      tamperedDecoded.payload.document.metadata[NATIVE_PRESERVATION_METADATA_FIELD],
    ).toBeUndefined();
    expect(JSON.stringify(tamperedDecoded)).not.toContain("arbitraryPath");
    expect(parseHistoryGraph(tamperedDecoded.payload.history).ok).toBe(true);
    expectCurrentSnapshotDocument(
      tamperedDecoded.payload.history,
      tamperedDecoded.payload.document,
    );
  });

  it("strips active native metadata through the shared metadata policy without mutation", async () => {
    const source = await loadNativeSource();
    const stripped = withoutActiveDocumentMetadata(source.document);
    expect(stripped.metadata[NATIVE_PRESERVATION_METADATA_FIELD]).toBeUndefined();
    expect(rawHistoryBlocks(stripped)).toHaveLength(0);
    expect(source.document.metadata[NATIVE_PRESERVATION_METADATA_FIELD]).toBeDefined();
    expect(rawHistoryBlocks(source.document).length).toBeGreaterThan(0);
  });

  it("refuses a project whose History belongs to another document instead of throwing", () => {
    const document = moleculeDocument("Project source.dna", "GATCCGTA", 0);
    let sequence = 0;
    const history = createRootHistory(document, {
      nextId: (prefix: string): string => {
        sequence += 1;
        return `${prefix}:foreign:${String(sequence)}`;
      },
    });
    const created = requireOk(
      createProjectFile(
        {
          projectId: PROJECT_ID,
          documents: [{ document, history, savePoint: savePointFor(document, NOW, history) }],
        },
        fixedClock(),
      ),
      "create foreign-history project",
    );
    const historyEntry = requirePresent(
      requirePresent(created.manifest.documents[0], "manifest entry").historyPath,
      "history path",
    );
    const written = requireOk(
      writeProjectFile(created, fixedClock()),
      "write foreign-history project",
    );
    const patchedHistory = {
      ...history,
      documentId: "foreign-document",
      states: history.states.map((state) => ({
        ...state,
        documentId: "foreign-document",
        ...(state.kind === "snapshot" && state.availability === "available"
          ? { document: { ...state.document, documentId: "foreign-document" } }
          : {}),
      })),
    };
    const patched = replaceEntry(
      written,
      historyEntry,
      new TextEncoder().encode(JSON.stringify(patchedHistory)),
    );
    const result = readProjectFile(patched);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(
      result.diagnostics.some((entry) => entry.code === "codec.project.history-document-mismatch"),
    ).toBe(true);
  });

  it("reports an invalid History graph on project write without throwing", () => {
    const document = moleculeDocument("Invalid history source.dna", "GATCCGTA", 0);
    let sequence = 0;
    const history = createRootHistory(document, {
      nextId: (prefix: string): string => {
        sequence += 1;
        return `${prefix}:invalid-write:${String(sequence)}`;
      },
    });
    const created = requireOk(
      createProjectFile(
        {
          projectId: PROJECT_ID,
          documents: [{ document, history, savePoint: savePointFor(document, NOW, history) }],
        },
        fixedClock(),
      ),
      "create invalid-history project",
    );
    const brokenHistory = { ...history, events: [] } as unknown as HistoryGraph;
    const broken = {
      ...created,
      documents: created.documents.map((record) => ({ ...record, history: brokenHistory })),
    };
    const result = writeProjectFile(broken, fixedClock());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });

  it("keeps equal-revision stale refusal and trim save semantics for native project History", async () => {
    const source = await loadNativeSource();
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: PROJECT_ID,
    });
    const request = {
      schemaVersion: 1 as const,
      baseRevision: source.document.revision,
      document: source.document,
      history: source.history,
    };
    const first = await repository.save(request);
    expect(first.status).toBe("saved");
    const retry = await repository.save(request);
    expect(retry).toMatchObject({ status: "rejected", reason: "stale" });

    const editedDocument: MoleculeDocument = {
      ...source.document,
      revision: source.document.revision + 1,
      residues: `${source.document.residues}A`,
      methylation: { dam: true, dcm: false, ecoki: false },
    };
    let sequence = 300;
    const editedHistory = requireOk(
      parseHistoryGraph(
        appendSnapshotEvent(source.history, {
          inputDocument: source.document,
          outputDocument: editedDocument,
          label: "Insert",
          parameters: {},
          operation: {
            kind: "set-methylation",
            flags: { dam: true, dcm: false, ecoki: false },
          },
          clock: {
            nextId: (prefix: string): string => {
              sequence += 1;
              return `${prefix}:lifecycle-trim:${String(sequence)}`;
            },
          },
        }),
      ),
      "extend native project History",
    );
    const editedRequest = {
      schemaVersion: 1 as const,
      baseRevision: editedDocument.revision,
      document: editedDocument,
      history: editedHistory,
    };
    const editedSave = await repository.save(editedRequest);
    expect(editedSave.status).toBe("saved");
    const editedRetry = await repository.save(editedRequest);
    expect(editedRetry).toMatchObject({ status: "rejected", reason: "stale" });

    const authority = requireOk(
      DocumentAuthority.create([{ document: editedDocument, history: editedHistory }]),
      "create native project authority",
    );
    const trimmedHistory = requirePresent(
      requireOk(authority.trimHistoryByDepth(DOCUMENT_ID, 0), "trim native project History"),
      "trimmed native project History",
    );
    const trimmedRequest = {
      schemaVersion: 1 as const,
      baseRevision: editedDocument.revision,
      document: editedDocument,
      history: trimmedHistory,
    };
    const trimmedSave = await repository.save(trimmedRequest);
    expect(trimmedSave.status).toBe("saved");
    const trimmedRetry = await repository.save(trimmedRequest);
    expect(trimmedRetry).toMatchObject({ status: "rejected", reason: "stale" });
  });

  it("rejects malformed document metadata during project upsert without throwing", () => {
    const document = moleculeDocument("Upsert base.dna", "GATCCGTA", 0);
    const created = requireOk(
      createProjectFile({ projectId: PROJECT_ID, documents: [{ document }] }, fixedClock()),
      "create upsert base project",
    );
    const malformed = {
      ...document,
      documentId: "malformed-document",
      metadata: undefined,
    } as unknown as MoleculeDocument;
    const result = upsertProjectDocument(
      created,
      { document: malformed },
      PROJECT_ID,
      fixedClock(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });
});
