import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import { initWasmSync } from "lzma-wasm";

import {
  appendSnapshotEvent,
  commandScopeForOperation,
  createRootHistory,
  DocumentAuthority,
  EMPTY_DOCUMENT_PROPERTIES,
  moleculeDocumentFromDraft,
  type DocumentOperation,
  type Feature,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { historyFingerprint } from "../src/project.js";
import { parseSnapGeneDna } from "../src/snapgene.js";
import {
  NATIVE_HISTORY_C_PROFILE,
  bindNativeExchangeSource,
  decideNativeHistoryExchange,
  type NativeExchangeSource,
} from "./history-snapgene-exchange.js";
import { writeSnapgeneNativeHistoryDna } from "./history-snapgene-writer.js";

initWasmSync();

const DOCUMENT_ID = "exchange-synthetic-document";

interface ExchangeCase {
  readonly name: string;
  readonly residues: string;
  readonly featureName: string;
  readonly featureRange: readonly [number, number];
  readonly primerName: string;
  readonly primerSequence: string;
  readonly description: string;
}

const PARENT_CASE: ExchangeCase = Object.freeze({
  name: "Exchange parent",
  residues: "GATCCGTA",
  featureName: "Parent feature",
  featureRange: Object.freeze([0, 4] as const),
  primerName: "Parent primer",
  primerSequence: "GATCCG",
  description: "Parent synthetic notes",
});

const CURRENT_CASE: ExchangeCase = Object.freeze({
  name: "Exchange current",
  residues: "GATCTAGCGATCTGAC",
  featureName: "Current feature",
  featureRange: Object.freeze([2, 8] as const),
  primerName: "Current primer",
  primerSequence: "TAGCG",
  description: "Current synthetic notes",
});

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

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(label);
  return value;
}

function feature(spec: ExchangeCase): Feature {
  const [start, end] = spec.featureRange;
  return {
    id: "feature:exchange",
    name: spec.featureName,
    type: "misc_feature",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: "#334455",
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(spec: ExchangeCase): Primer {
  return {
    id: "primer:exchange",
    name: spec.primerName,
    sequence: spec.primerSequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function documentFor(spec: ExchangeCase, revision: number): MoleculeDocument {
  const draft = moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: spec.name,
    molecule: "dna",
    topology: "linear",
    residues: spec.residues,
    features: [feature(spec)],
    primers: [primer(spec)],
    metadata: {
      properties: {
        ...EMPTY_DOCUMENT_PROPERTIES,
        description: spec.description,
      },
    },
  });
  return { ...draft, revision };
}

function historyFor(parent: MoleculeDocument, current: MoleculeDocument): HistoryGraph {
  let counter = 0;
  const clock = {
    nextId: (prefix: string): string => {
      counter += 1;
      return `${prefix}:exchange:${String(counter)}`;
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

function buildNativeSource(branchName?: string): NativeExchangeSource {
  const parent = documentFor(PARENT_CASE, 0);
  const current = documentFor(CURRENT_CASE, 1);
  const history = historyFor(parent, current);
  const bytes = requireOk(writeSnapgeneNativeHistoryDna(current, history), "write native source");
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: DOCUMENT_ID,
      revision: current.revision,
      name: current.name,
    }),
    "parse native source",
  );
  const decoded = requireOk(
    decodeSnapgeneNativeDocumentHistory(document, branchName === undefined ? {} : { branchName }),
    "decode native source",
  );
  const sourceHistory = requireValue(decoded, "expected decoded native History");
  return bindNativeExchangeSource(bytes, document, sourceHistory);
}

function metadataObject(
  metadata: MoleculeDocument["metadata"],
  key: string,
): Record<string, unknown> {
  const value = metadata[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`expected metadata object at ${key}`);
  }
  return value as Record<string, unknown>;
}

describe("native History exchange decision gate", () => {
  it("preserves unchanged native source bytes exactly without reserialization", () => {
    const source = buildNativeSource();
    const originalBytes = source.bytes.slice();

    const decision = decideNativeHistoryExchange({
      source,
      candidate: { document: source.document, history: source.history },
    });

    expect(decision.outcome).toBe("unchanged-preservation");
    if (decision.outcome !== "unchanged-preservation") return;
    expect(decision.bytes).toBe(source.bytes);
    expect(decision.bytes).toEqual(originalBytes);
    expect(decision.historyFingerprint).toBe(source.binding.historyFingerprint);
    expect(source.bytes).toEqual(originalBytes);
  });

  it("preserves unchanged source bytes decoded with an explicit branch label", () => {
    const source = buildNativeSource("Assembly branch");
    expect(source.history.branches[0]?.name).toBe("Assembly branch");
    const originalBytes = source.bytes.slice();

    const decision = decideNativeHistoryExchange({
      source,
      candidate: { document: source.document, history: source.history },
    });

    expect(decision.outcome).toBe("unchanged-preservation");
    if (decision.outcome !== "unchanged-preservation") return;
    expect(decision.bytes).toBe(source.bytes);
    expect(decision.bytes).toEqual(originalBytes);
    expect(decision.historyFingerprint).toBe(source.binding.historyFingerprint);
    expect(source.bytes).toEqual(originalBytes);
  });

  it("regenerates a new bounded C-profile v2 file and reads it back", () => {
    const parent = documentFor(PARENT_CASE, 0);
    const current = documentFor(CURRENT_CASE, 1);
    const history = historyFor(parent, current);
    const expectedBytes = requireOk(
      writeSnapgeneNativeHistoryDna(current, history),
      "direct C writer",
    );

    const decision = decideNativeHistoryExchange({
      source: null,
      candidate: { document: current, history },
    });

    expect(decision.outcome).toBe("verified-regeneration");
    if (decision.outcome !== "verified-regeneration") return;
    expect(decision.profile).toBe(NATIVE_HISTORY_C_PROFILE);
    expect(decision.bytes).toEqual(expectedBytes);
    expect(decision.historyFingerprint).toBe(historyFingerprint(history));

    const parsed = requireOk(
      parseSnapGeneDna(decision.bytes, {
        documentId: DOCUMENT_ID,
        revision: current.revision,
        name: current.name,
      }),
      "parse regenerated file",
    );
    expect(parsed.residues).toBe(CURRENT_CASE.residues);
    expect(parsed.features.map((entry) => entry.name)).toEqual([CURRENT_CASE.featureName]);
    expect(parsed.primers.map((entry) => entry.name)).toEqual([CURRENT_CASE.primerName]);

    const decoded = requireOk(
      decodeSnapgeneNativeDocumentHistory(parsed),
      "decode regenerated History",
    );
    const graph = requireValue(decoded, "expected regenerated History graph");
    expect(graph.events).toHaveLength(2);
    expect(graph.states).toHaveLength(2);
    expect(graph.currentEventId).toBe("snapgene:native:event:1");
    expect(graph.currentStateId).toBe("snapgene:native:state:1");
  });

  it("refuses a real Core-recorded mutation to an existing native History file", () => {
    const source = buildNativeSource();
    const originalBytes = source.bytes.slice();
    let counter = 0;
    const authority = requireOk(
      DocumentAuthority.create([{ document: source.document, history: source.history }], {
        authorityId: "exchange-authority",
        author: "Exchange Test",
        now: () => "2026-01-01T00:00:00Z",
        idFactory: (prefix: string): string => {
          counter += 1;
          return `${prefix}:exchange:${String(counter)}`;
        },
      }),
      "create authority",
    );
    const operation: DocumentOperation = {
      kind: "insert",
      at: {
        kind: "caret",
        start: source.document.residues.length,
        end: source.document.residues.length,
      },
      residues: "GATC",
    };
    const executed = authority.execute({
      schemaVersion: 1,
      commandId: "exchange-command-1",
      documentId: source.document.documentId,
      surfaceId: "exchange-surface",
      transactionId: "exchange-transaction-1",
      baseRevision: source.document.revision,
      scope: commandScopeForOperation(operation),
      operation,
    });
    expect(executed.status).toBe("accepted");
    if (executed.status !== "accepted") return;
    const mutatedDocument = requireValue(
      authority.getDocument(source.document.documentId),
      "expected mutated document",
    );
    const mutatedHistory = requireValue(
      authority.getHistory(source.document.documentId),
      "expected mutated History",
    );
    expect(mutatedHistory.events).toHaveLength(source.history.events.length + 1);
    expect(mutatedHistory.events.at(-1)?.operation.execution.kind).toBe("mutation");

    const decision = decideNativeHistoryExchange({
      source,
      candidate: { document: mutatedDocument, history: mutatedHistory },
    });

    expect(decision.outcome).toBe("unsupported-change-refusal");
    if (decision.outcome !== "unsupported-change-refusal") return;
    expect("bytes" in decision).toBe(false);
    expect(decision.changedPaths).toContain("$.candidate.document.residues");
    expect(
      decision.changedPaths.some((path) => path.startsWith("$.candidate.history.events[")),
    ).toBe(true);
    expect(decision.diagnostics).toContainEqual(
      expect.objectContaining({ code: "codec.history.native-exchange-unsupported-change" }),
    );
    expect(decision.diagnostics.every((entry) => entry.path.startsWith("$.candidate."))).toBe(true);
    expect(decision.historyFingerprint).toBe(historyFingerprint(mutatedHistory));
    expect(source.bytes).toEqual(originalBytes);
  });

  it("refuses changed opaque metadata without emitting bytes", () => {
    const source = buildNativeSource();
    const originalBytes = source.bytes.slice();
    const snapgene = metadataObject(source.document.metadata, "snapgene");
    const changedDocument: MoleculeDocument = {
      ...source.document,
      metadata: {
        ...source.document.metadata,
        snapgene: { ...snapgene, opaqueDependency: "retained" },
      },
    };

    const decision = decideNativeHistoryExchange({
      source,
      candidate: { document: changedDocument, history: source.history },
    });

    expect(decision.outcome).toBe("unsupported-change-refusal");
    if (decision.outcome !== "unsupported-change-refusal") return;
    expect("bytes" in decision).toBe(false);
    expect(decision.changedPaths).toContain(
      "$.candidate.document.metadata.snapgene.opaqueDependency",
    );
    expect(decision.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "codec.history.native-exchange-unsupported-change",
        path: "$.candidate.document.metadata.snapgene.opaqueDependency",
      }),
    );
    expect(decision.historyFingerprint).toBe(source.binding.historyFingerprint);
    expect(source.bytes).toEqual(originalBytes);
  });

  it("refuses a stale source binding whose bytes no longer match", () => {
    const source = buildNativeSource();
    const originalBytes = source.bytes.slice();
    const staleBytes = source.bytes.slice();
    staleBytes[staleBytes.length - 1] = (staleBytes[staleBytes.length - 1] ?? 0) ^ 0xff;
    const staleSource: NativeExchangeSource = { ...source, bytes: staleBytes };

    const decision = decideNativeHistoryExchange({
      source: staleSource,
      candidate: { document: source.document, history: source.history },
    });

    expect(decision.outcome).toBe("unsupported-change-refusal");
    if (decision.outcome !== "unsupported-change-refusal") return;
    expect("bytes" in decision).toBe(false);
    expect(decision.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "codec.history.native-exchange-source-binding",
        path: "$.source.binding.bytesSha256",
      }),
    );
    expect(source.bytes).toEqual(originalBytes);
  });

  it("refuses a source binding whose history fingerprint does not match", () => {
    const source = buildNativeSource();
    const originalBytes = source.bytes.slice();
    const alternateParent = documentFor({ ...PARENT_CASE, residues: "GATCCGTAGATC" }, 0);
    const alternateHistory = historyFor(alternateParent, documentFor(CURRENT_CASE, 1));
    const staleFingerprint = requireValue(
      historyFingerprint(alternateHistory),
      "expected alternate History fingerprint",
    );
    expect(staleFingerprint).not.toBe(source.binding.historyFingerprint);
    const staleSource: NativeExchangeSource = {
      ...source,
      binding: { ...source.binding, historyFingerprint: staleFingerprint },
    };

    const decision = decideNativeHistoryExchange({
      source: staleSource,
      candidate: { document: source.document, history: source.history },
    });

    expect(decision.outcome).toBe("unsupported-change-refusal");
    if (decision.outcome !== "unsupported-change-refusal") return;
    expect("bytes" in decision).toBe(false);
    expect(decision.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "codec.history.native-exchange-source-binding",
        path: "$.source.binding.historyFingerprint",
      }),
    );
    expect(source.bytes).toEqual(originalBytes);
  });
});

interface NativeHistoryManifestEntry {
  readonly case_id: string;
  readonly fixture: { readonly path: string; readonly sha256: string };
}

interface NativeHistoryManifest {
  readonly entries: readonly NativeHistoryManifestEntry[];
}

function manifestEntry(
  manifest: NativeHistoryManifest,
  caseId: string,
): NativeHistoryManifestEntry {
  const entry = manifest.entries.find((candidate) => candidate.case_id === caseId);
  if (entry === undefined) throw new Error(`manifest is missing ${caseId}`);
  return entry;
}

function readVerifiedManifestFile(entry: NativeHistoryManifestEntry): Uint8Array {
  const bytes = readFileSync(entry.fixture.path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== entry.fixture.sha256) {
    throw new Error(`${entry.case_id} SHA-256 mismatch`);
  }
  return bytes;
}

interface ReferenceResavedReadback {
  readonly source: MoleculeDocument;
  readonly reopened: MoleculeDocument;
  readonly sourceHistory: HistoryGraph;
  readonly reopenedHistory: HistoryGraph;
  readonly referenceBytes: Uint8Array;
  readonly coldReopenBytes: Uint8Array;
}

function loadReferenceResavedReadback(manifestPath: string): ReferenceResavedReadback {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as NativeHistoryManifest;
  const sourceBytes = readVerifiedManifestFile(manifestEntry(manifest, "HV04-D-SYN-C-BASELINE"));
  const referenceBytes = readVerifiedManifestFile(
    manifestEntry(manifest, "HV04-D-SYN-REFERENCE-EDIT-01"),
  );
  const coldReopenBytes = readVerifiedManifestFile(
    manifestEntry(manifest, "HV04-D-SYN-REFERENCE-EDIT-01-COLD-REOPEN"),
  );
  const source = requireOk(
    parseSnapGeneDna(sourceBytes, { documentId: DOCUMENT_ID, revision: 0, name: "D source" }),
    "parse C-generated D source",
  );
  const reopened = requireOk(
    parseSnapGeneDna(referenceBytes, {
      documentId: DOCUMENT_ID,
      revision: 1,
      name: "D reference-resaved output",
    }),
    "parse reference-resaved D output",
  );
  const sourceHistory = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(source), "decode C-generated D History"),
    "expected C-generated D History",
  );
  const reopenedHistory = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(reopened), "decode reference-resaved D History"),
    "expected reference-resaved D History",
  );
  return { source, reopened, sourceHistory, reopenedHistory, referenceBytes, coldReopenBytes };
}

type AvailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;
type UnavailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "unavailable" }
>;

function availableSnapshotState(graph: HistoryGraph, stateId: string): AvailableSnapshotState {
  const state = graph.states.find((candidate) => candidate.stateId === stateId);
  if (state?.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`expected available snapshot state ${stateId}`);
  }
  return state;
}

function unavailableSnapshotStates(graph: HistoryGraph): readonly UnavailableSnapshotState[] {
  return graph.states.filter(
    (state): state is UnavailableSnapshotState =>
      state.kind === "snapshot" && state.availability === "unavailable",
  );
}

function rootAvailableSnapshotState(graph: HistoryGraph): AvailableSnapshotState {
  const rootEvent = graph.events.find((event) => event.parents.length === 0);
  if (rootEvent === undefined) throw new Error("expected a root History event");
  const stateId = rootEvent.outputStateIds[0];
  if (stateId === undefined) throw new Error("root History event has no output state");
  return availableSnapshotState(graph, stateId);
}

function expectRetainedParentChildLinks(graph: HistoryGraph): void {
  const eventsById = new Map(graph.events.map((event) => [event.id, event]));
  for (const event of graph.events) {
    for (const parentId of event.parents) {
      expect(eventsById.get(parentId)?.children).toContain(event.id);
    }
    for (const childId of event.children) {
      expect(eventsById.get(childId)?.parents).toContain(event.id);
    }
  }
}

function expectRetainedPrefixAndNewCurrentEvent(
  sourceHistory: HistoryGraph,
  reopenedHistory: HistoryGraph,
): void {
  const sourceEventIds = new Set(sourceHistory.events.map((event) => event.id));
  const retainedIds = reopenedHistory.events
    .filter((event) => sourceEventIds.has(event.id))
    .map((event) => event.id);
  expect(retainedIds).toEqual(sourceHistory.events.map((event) => event.id));
  const reopenedById = new Map(reopenedHistory.events.map((event) => [event.id, event]));
  for (const sourceEvent of sourceHistory.events) {
    const retained = reopenedById.get(sourceEvent.id);
    expect(retained, `source event ${sourceEvent.id} was not retained`).toBeDefined();
    if (retained === undefined) continue;
    expect(retained.operation.label).toBe(sourceEvent.operation.label);
    expect(retained.parents).toEqual(sourceEvent.parents);
    expect(retained.inputs).toEqual(sourceEvent.inputs);
    expect(retained.outputStateIds).toEqual(sourceEvent.outputStateIds);
    expect(retained.revision).toBe(sourceEvent.revision);
  }
  const newEvents = reopenedHistory.events.filter((event) => !sourceEventIds.has(event.id));
  expect(newEvents).toHaveLength(1);
  const newEvent = newEvents[0];
  if (newEvent === undefined) return;
  expect(newEvent.id).toBe(reopenedHistory.currentEventId);
  expect(newEvent.parents).toEqual([sourceHistory.currentEventId]);
  expect(newEvent.children).toEqual([]);
  expect(newEvent.outputStateIds).toEqual([reopenedHistory.currentStateId]);
}

describe("reference-resaved D file-only History readback", () => {
  const manifestPath = process.env.SLAPGENE_NATIVE_HISTORY_D_REFERENCE_MANIFEST?.trim() ?? "";
  const enabled = manifestPath.length > 0;

  it.skipIf(!enabled)(
    "reads the hash-bound reference output without claiming writer support",
    () => {
      if (manifestPath.length === 0) throw new Error("D reference manifest is not configured");
      const { source, reopened, sourceHistory, reopenedHistory, referenceBytes, coldReopenBytes } =
        loadReferenceResavedReadback(manifestPath);
      expect(referenceBytes).toEqual(coldReopenBytes);

      expect(reopenedHistory.events).toHaveLength(3);
      expect(reopenedHistory.states).toHaveLength(3);
      expect(reopenedHistory.events.filter((event) => event.parents.length === 1)).toHaveLength(2);
      expect(reopenedHistory.branches).toHaveLength(1);
      expect(reopenedHistory.branches[0]?.headEventId).toBe(reopenedHistory.currentEventId);
      expectRetainedParentChildLinks(reopenedHistory);
      expectRetainedPrefixAndNewCurrentEvent(sourceHistory, reopenedHistory);

      const sourceCurrentState = availableSnapshotState(
        sourceHistory,
        sourceHistory.currentStateId,
      );
      expect(sourceCurrentState.document.residues).toBe(source.residues);
      const currentState = availableSnapshotState(reopenedHistory, reopenedHistory.currentStateId);
      expect(currentState.document.residues === reopened.residues).toBe(true);
      expect(currentState.document.topology).toBe(reopened.topology);
      expect(currentState.document.features).toHaveLength(reopened.features.length);
      expect(currentState.document.primers).toHaveLength(reopened.primers.length);

      const unavailableStates = unavailableSnapshotStates(reopenedHistory);
      expect(unavailableStates).toHaveLength(1);
      expect(unavailableStates[0]?.stateId).toBe(sourceHistory.currentStateId);
      expect(unavailableStates[0]?.reason).toContain("leading type 29");

      const sourceRootState = rootAvailableSnapshotState(sourceHistory);
      const reopenedRootState = rootAvailableSnapshotState(reopenedHistory);
      expect(reopenedRootState.document.residues).toBe(sourceRootState.document.residues);
      expect(reopenedRootState.document.topology).toBe(sourceRootState.document.topology);

      expect(reopened.residues).toHaveLength(source.residues.length);
      const changedBases = Array.from(reopened.residues).filter(
        (base, index) => base !== source.residues[index],
      );
      expect(changedBases).toHaveLength(1);
      expect(reopened.topology).toBe(source.topology);
    },
  );

  it.skipIf(!enabled)("reports reference-resaved primer loss as a fidelity failure", () => {
    if (manifestPath.length === 0) throw new Error("D reference manifest is not configured");
    const { source, reopened } = loadReferenceResavedReadback(manifestPath);
    expect(source.primers.length, "setup: C baseline should retain source primers").toBeGreaterThan(
      0,
    );
    expect(
      reopened.primers.length,
      "fidelity failure: reference-resaved output lost source primers",
    ).toBe(source.primers.length);
  });
});

describe("test-only exchange decision export boundary", () => {
  it("is not re-exported by the formats package entry point", () => {
    const entry = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(entry).not.toContain("history-snapgene-exchange");
    expect(entry).not.toContain("decideNativeHistoryExchange");
    expect(entry).not.toContain("bindNativeExchangeSource");
  });
});
