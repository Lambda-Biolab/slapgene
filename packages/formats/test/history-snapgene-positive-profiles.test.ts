import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import { compress, decompress, initWasmSync } from "lzma-wasm";

import type { HistoryGraph, HistoryState, MoleculeDocument } from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { parseSnapGeneDna } from "../src/snapgene.js";
import {
  CONTROLLED_HISTORY_CANDIDATE_PROFILES,
  type ControlledHistoryCandidateEdit,
  type ControlledHistoryCandidateProfile,
  type ControlledHistoryCandidateVariant,
  type ControlledHistoryOperationProfile,
} from "./history-snapgene-positive-emitter.js";
import {
  CONTROLLED_HISTORY_CARDINALITY,
  CONTROLLED_HISTORY_GRAPH_SHAPE,
  CONTROLLED_HISTORY_PRESERVATION_DEPENDENCIES,
  CONTROLLED_HISTORY_REQUIRED_EVIDENCE,
  CONTROLLED_HISTORY_SNAPSHOT_AVAILABILITY,
  CONTROLLED_HISTORY_UNAVAILABLE_FEATURES,
  NATIVE_HISTORY_PROFILE_REGISTRY,
  CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
  CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION,
  createControlledHistoryOperationProfile,
  controlledHistoryProfileIssue,
} from "./history-snapgene-positive-profiles.js";
import {
  buildControlledNativeHistorySource,
  buildControlledNativeHistorySourceForCases,
  classifyControlledExchangeChange,
  type ControlledSourceCase,
} from "./history-snapgene-controlled-source.js";
import {
  emitControlledHistoryCandidateForProfile,
  emitControlledNativeHistoryCandidate,
} from "./history-snapgene-positive-emitter.js";
import {
  bindNativeExchangeSource,
  decideNativeHistoryExchange,
  type NativeExchangeSource,
} from "./history-snapgene-exchange.js";

initWasmSync();

const LEGACY_SOURCE_SHA256 = "e9ef016b774035d16c39c97e4039f43bead823058ca599cc60bd4243460b7ebc"; // pragma: allowlist secret
const LEGACY_OUTPUT_SHA256: Readonly<Record<ControlledHistoryCandidateVariant, string>> =
  Object.freeze({
    "d1-empty-summary": "83a2a070da548dcf16f5ea975ae5f2650534cbb66c8578c9047975dc909fa1ef", // pragma: allowlist secret
    "d3-replace-operation-info": "287c4758cb28a6076c49cf660b0a777f90fe9ad503a5f1bb3bddb1bc4a8a65ef", // pragma: allowlist secret
    "d4-insert-at-10": "c907e2e05136f4401bd9139bf525dd340d39b0ea540ec3b53cf70744f7b592ca", // pragma: allowlist secret
    "d5-insert-at-5": "f0809083e85cb9710d5aa76836be875af41476902d28759b5eee4ceb134ce8e3", // pragma: allowlist secret
  });

const INDEPENDENT_PARENT_CASE: ControlledSourceCase = Object.freeze({
  name: "Independent control parent",
  residues: "AACGTTCGAGATCC",
  featureName: "Independent parent feature",
  featureRange: Object.freeze([1, 6] as const),
  primerName: "Independent parent primer",
  primerSequence: "TTCGAG",
  description: "Independent parent note",
});

const INDEPENDENT_CURRENT_CASE: ControlledSourceCase = Object.freeze({
  name: "Independent control current",
  residues: "GCTAGCATCGATCG",
  featureName: "Independent current feature",
  featureRange: Object.freeze([2, 9] as const),
  primerName: "Independent current primer",
  primerSequence: "AGCAT",
  description: "Independent current note",
});

const INDEPENDENT_INSERT_PROFILE = createControlledHistoryOperationProfile({
  profile: "snapgene-native-history-synthetic-insert-at-3-g-v1",
  operationLabel: "insert",
  representation: CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
  edit: { kind: "insert", position: 3, base: "G" },
});

const INDEPENDENT_REPLACE_PROFILE = createControlledHistoryOperationProfile({
  profile: "snapgene-native-history-synthetic-replace-4-v1",
  operationLabel: "replace",
  representation: CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION,
  edit: { kind: "replace", position: 4 },
});

type AvailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;

interface RawBlock {
  readonly type: number;
  readonly payload: Uint8Array;
}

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

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function readBlocks(bytes: Uint8Array): readonly RawBlock[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blocks: RawBlock[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 5 > bytes.length) throw new Error("truncated candidate block header");
    const type = bytes[offset] as number;
    const length = view.getUint32(offset + 1, false);
    const start = offset + 5;
    const end = start + length;
    if (end > bytes.length) throw new Error("truncated candidate block payload");
    blocks.push({ type, payload: bytes.slice(start, end) });
    offset = end;
  }
  return blocks;
}

function concatRawBytes(parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function rawTlvPacket(type: number, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(5);
  header[0] = type;
  new DataView(header.buffer).setUint32(1, payload.length, false);
  return concatRawBytes([header, payload]);
}

function rewriteSourceBlocks(
  bytes: Uint8Array,
  rewrite: (block: RawBlock) => RawBlock | null,
): Uint8Array {
  return concatRawBytes(
    readBlocks(bytes).map((block) => {
      const replacement = rewrite(block) ?? block;
      return rawTlvPacket(replacement.type, replacement.payload);
    }),
  );
}

function mutateTreeXml(bytes: Uint8Array, mutate: (xml: string) => string): Uint8Array {
  let changed = false;
  const output = rewriteSourceBlocks(bytes, (block) => {
    if (block.type !== 0x07) return null;
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(decompress(block.payload));
    const mutated = mutate(xml);
    if (mutated === xml) throw new Error("tree mutation did not change the tree XML");
    changed = true;
    return {
      type: 0x07,
      payload: compress(new TextEncoder().encode(mutated), { format: "xz", level: 6 }),
    };
  });
  if (!changed) throw new Error("source has no tree packet to mutate");
  return output;
}

function candidateTreeXml(bytes: Uint8Array): string {
  const treeBlock = readBlocks(bytes).find((block) => block.type === 0x07);
  if (treeBlock === undefined) throw new Error("candidate tree packet missing");
  return new TextDecoder("utf-8", { fatal: true }).decode(decompress(treeBlock.payload));
}

function nodePacketIds(bytes: Uint8Array): readonly number[] {
  return readBlocks(bytes)
    .filter((block) => block.type === 0x0b)
    .map((block) =>
      new DataView(block.payload.buffer, block.payload.byteOffset).getUint32(0, false),
    );
}

function availableSnapshotState(graph: HistoryGraph, stateId: string): AvailableSnapshotState {
  const state = graph.states.find((candidate) => candidate.stateId === stateId);
  if (state?.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`expected available snapshot state ${stateId}`);
  }
  return state;
}

function eventNodeAttributes(graph: HistoryGraph, eventId: string): Record<string, unknown> {
  const event = graph.events.find((candidate) => candidate.id === eventId);
  if (event === undefined) throw new Error(`missing event ${eventId}`);
  const snapgene = event.operation.parameters["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) {
    throw new Error(`event ${eventId} has no snapgene parameters`);
  }
  const attributes = (snapgene as Record<string, unknown>)["attributes"];
  if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes)) {
    throw new Error(`event ${eventId} has no node attributes`);
  }
  return { ...(attributes as Record<string, unknown>) };
}

function inputSummaryXml(summary: Readonly<Record<string, string>>): string {
  const entries = Object.entries(summary);
  if (entries.length === 0) return "<InputSummary/>";
  return `<InputSummary${entries.map(([key, value]) => ` ${key}="${value}"`).join("")}/>`;
}

function editedResidues(residues: string, edit: ControlledHistoryCandidateEdit): string {
  if (edit.kind === "replace") {
    const index = edit.position - 1;
    const base = residues.charAt(index);
    const complement = { G: "C", A: "T", T: "A", C: "G" }[base] ?? "";
    return `${residues.slice(0, index)}${complement}${residues.slice(index + 1)}`;
  }
  return `${residues.slice(0, edit.position)}${edit.base}${residues.slice(edit.position)}`;
}

function reauthorSource(
  bytes: Uint8Array,
  prototype: NativeExchangeSource,
  label: string,
): NativeExchangeSource {
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: prototype.document.documentId,
      revision: prototype.document.revision,
      name: prototype.document.name,
    }),
    `${label} parse`,
  );
  const history = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(document), `${label} decode`),
    `${label} expected decoded native History`,
  );
  return bindNativeExchangeSource(bytes, document, history);
}

function bindCandidateSource(
  bytes: Uint8Array,
  inputSource: NativeExchangeSource,
  label: string,
): NativeExchangeSource {
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: inputSource.document.documentId,
      revision: inputSource.document.revision + 1,
      name: inputSource.document.name,
    }),
    `${label} parse`,
  );
  const history = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(document), `${label} decode`),
    `${label} expected decoded native History`,
  );
  const bound = bindNativeExchangeSource(bytes, document, history);
  expect(bound.binding.bytesSha256).toBe(sha256Hex(bytes));
  return bound;
}

function expectEmitterProfileRefusal(
  source: NativeExchangeSource,
  profile: ControlledHistoryOperationProfile,
  label: string,
  expected: { readonly code: string; readonly path: string; readonly message?: string },
): void {
  const result = emitControlledHistoryCandidateForProfile(source, profile);
  expect(result.ok, label).toBe(false);
  if (result.ok) return;
  expect(result).not.toHaveProperty("value");
  expect(result).not.toHaveProperty("bytes");
  expect(result.diagnostics, label).toContainEqual(
    expect.objectContaining({
      code: expected.code,
      path: expected.path,
      ...(expected.message === undefined ? {} : { message: expected.message }),
    }),
  );
}

function expectIndependentReadback(
  source: NativeExchangeSource,
  profile: ControlledHistoryOperationProfile,
  candidateBytes: Uint8Array,
): {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly residues: string;
} {
  const expectedResidues = editedResidues(source.document.residues, profile.edit);
  const candidateDocument = requireOk(
    parseSnapGeneDna(candidateBytes, {
      documentId: source.document.documentId,
      revision: source.document.revision + 1,
      name: source.document.name,
    }),
    "parse independent controlled candidate",
  );
  expect(candidateDocument.residues).toBe(expectedResidues);
  expect(candidateDocument.documentId).toBe(source.document.documentId);
  expect(candidateDocument.name).toBe(source.document.name);
  expect(candidateDocument.revision).toBe(source.document.revision + 1);
  expect(candidateDocument.molecule).toBe(source.document.molecule);
  expect(candidateDocument.topology).toBe(source.document.topology);
  expect(candidateDocument.features).toEqual(source.document.features);
  expect(candidateDocument.primers).toEqual(source.document.primers);
  expect(candidateDocument.metadata["properties"]).toEqual(source.document.metadata["properties"]);
  const candidateHistory = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(candidateDocument), "decode independent History"),
    "expected independent candidate History graph",
  );
  expect(candidateHistory.events).toHaveLength(source.history.events.length + 1);
  expect(candidateHistory.states).toHaveLength(source.history.states.length + 1);
  const newNodeId = source.history.events.length;
  expect(candidateHistory.currentEventId).toBe(`snapgene:native:event:${String(newNodeId)}`);
  expect(candidateHistory.currentStateId).toBe(`snapgene:native:state:${String(newNodeId)}`);
  const currentEvent = requireValue(
    candidateHistory.events.find((event) => event.id === candidateHistory.currentEventId),
    "candidate current event",
  );
  expect(currentEvent.operation.label).toBe(profile.operation.label);
  expect(currentEvent.parents).toEqual([source.history.currentEventId]);
  expect(currentEvent.children).toEqual([]);
  expect(currentEvent.inputs).toHaveLength(1);
  expect(currentEvent.inputs[0]?.stateId).toBe(source.history.currentStateId);
  expect(currentEvent.inputs[0]?.contribution).toEqual({
    kind: "unknown",
    raw: profile.operationSummary,
  });
  expect(currentEvent.operation.parameters).toMatchObject({
    snapgene: { inputSummaries: [profile.operationSummary] },
  });
  const currentState = availableSnapshotState(candidateHistory, candidateHistory.currentStateId);
  expect(currentState.document.residues).toBe(expectedResidues);
  expect(currentState.document.revision).toBe(source.document.revision + 1);
  expect(eventNodeAttributes(candidateHistory, candidateHistory.currentEventId)).toMatchObject({
    operation: profile.operation.label,
    ID: String(newNodeId),
    seqLen: String(expectedResidues.length),
  });
  expect(eventNodeAttributes(candidateHistory, candidateHistory.currentEventId)).not.toHaveProperty(
    "resurrectable",
  );
  const sourceCurrentEvent = requireValue(
    candidateHistory.events.find((event) => event.id === source.history.currentEventId),
    "retained current source event",
  );
  expect(sourceCurrentEvent.children).toEqual([candidateHistory.currentEventId]);
  expect(eventNodeAttributes(candidateHistory, source.history.currentEventId)).toEqual({
    ...eventNodeAttributes(source.history, source.history.currentEventId),
    resurrectable: "1",
  });
  const expectedNodePacketIds = Array.from(
    { length: source.history.events.length },
    (_, index) => index,
  );
  expect(nodePacketIds(candidateBytes)).toEqual(expectedNodePacketIds);
  expect(candidateTreeXml(candidateBytes)).toContain(
    `operation="${profile.operation.label}">${inputSummaryXml(profile.operationSummary)}`,
  );
  expect(candidateTreeXml(candidateBytes)).toContain(`seqLen="${String(expectedResidues.length)}"`);
  return { document: candidateDocument, history: candidateHistory, residues: expectedResidues };
}

function singleProfileForVariant(
  variant: ControlledHistoryCandidateVariant,
): ControlledHistoryCandidateProfile {
  const profile = CONTROLLED_HISTORY_CANDIDATE_PROFILES.find((entry) => entry.variant === variant);
  if (profile === undefined) throw new Error(`missing legacy profile ${variant}`);
  return profile;
}

function expectProfileMetadata(profile: ControlledHistoryOperationProfile): void {
  expect(profile.operation.label).toBe(profile.edit.kind);
  expect(profile.operation.representation.editKind).toBe(profile.edit.kind);
  expect(profile.operationLabel).toBe(profile.operation.label);
  expect(profile.requiredEvidence).toEqual(CONTROLLED_HISTORY_REQUIRED_EVIDENCE);
  expect(profile.cardinality).toEqual(CONTROLLED_HISTORY_CARDINALITY);
  expect(profile.snapshotAvailability).toEqual(CONTROLLED_HISTORY_SNAPSHOT_AVAILABILITY);
  expect(profile.graphShape).toEqual(CONTROLLED_HISTORY_GRAPH_SHAPE);
  expect(profile.preservationDependencies).toEqual(CONTROLLED_HISTORY_PRESERVATION_DEPENDENCIES);
  expect(profile.unavailableFeatures).toEqual(CONTROLLED_HISTORY_UNAVAILABLE_FEATURES);
  expect(profile.referenceAcceptance.accepted).toBe(false);
  expect(profile.refusalConditions.length).toBeGreaterThan(0);
  expect(
    profile.refusalConditions.some(
      (condition) =>
        condition.stage === "edit-domain" && condition.paths.includes("$.source.document.residues"),
    ),
  ).toBe(true);
  expect(controlledHistoryProfileIssue(profile)).toBeNull();
}

function expectLegacyStableHashes(): void {
  const source = buildControlledNativeHistorySource();
  expect(sha256Hex(source.bytes)).toBe(LEGACY_SOURCE_SHA256);
  const d1 = requireOk(
    emitControlledNativeHistoryCandidate(source, "d1-empty-summary"),
    "emit legacy D1",
  );
  const d3 = requireOk(
    emitControlledNativeHistoryCandidate(source, "d3-replace-operation-info"),
    "emit legacy D3",
  );
  const d4 = requireOk(
    emitControlledNativeHistoryCandidate(source, "d4-insert-at-10"),
    "emit legacy D4",
  );
  expect(sha256Hex(d1)).toBe(LEGACY_OUTPUT_SHA256["d1-empty-summary"]);
  expect(sha256Hex(d3)).toBe(LEGACY_OUTPUT_SHA256["d3-replace-operation-info"]);
  expect(sha256Hex(d4)).toBe(LEGACY_OUTPUT_SHA256["d4-insert-at-10"]);
  const d4Source = bindCandidateSource(d4, source, "bind legacy D4 output");
  const d5 = requireOk(
    emitControlledNativeHistoryCandidate(d4Source, "d5-insert-at-5"),
    "emit legacy D5",
  );
  expect(sha256Hex(d5)).toBe(LEGACY_OUTPUT_SHA256["d5-insert-at-5"]);
}

describe("declarative controlled History operation profiles", () => {
  it("declares complete reusable profile metadata and preserves legacy D outputs", () => {
    expect(CONTROLLED_HISTORY_CANDIDATE_PROFILES).toHaveLength(4);
    for (const profile of CONTROLLED_HISTORY_CANDIDATE_PROFILES) {
      expectProfileMetadata(profile);
    }
    expect(singleProfileForVariant("d1-empty-summary").operationSummary).toEqual({});
    expect(singleProfileForVariant("d3-replace-operation-info").operationSummary).toEqual({
      manipulation: "replace",
      val1: "7",
      val2: "7",
    });
    expect(singleProfileForVariant("d4-insert-at-10").operationSummary).toEqual({
      manipulation: "insertAt",
      val1: "10",
    });
    expect(singleProfileForVariant("d5-insert-at-5").operationSummary).toEqual({
      manipulation: "insertAt",
      val1: "5",
    });
    expectLegacyStableHashes();
  });

  it("registers demonstrated linear profile families and keeps unsupported features unavailable", () => {
    const families = new Set(NATIVE_HISTORY_PROFILE_REGISTRY.map((entry) => entry.family));
    expect(families).toEqual(new Set(["replace-complement", "insert-literal-base"]));
    for (const entry of NATIVE_HISTORY_PROFILE_REGISTRY) {
      expect(entry.linearContinuation).toBe(true);
      expect(entry.referenceAcceptance.accepted).toBe(false);
      expect(entry.unavailableFeatures).toEqual(CONTROLLED_HISTORY_UNAVAILABLE_FEATURES);
    }
    const unavailable = new Map(
      CONTROLLED_HISTORY_UNAVAILABLE_FEATURES.map((entry) => [entry.feature, entry]),
    );
    expect(unavailable.get("branching")?.available).toBe(false);
    expect(unavailable.get("modifier-records")?.available).toBe(false);
    expect(unavailable.get("unknown-records")?.available).toBe(false);
  });

  it("rejects malformed declarative profiles before source validation or emission", () => {
    expect(() =>
      createControlledHistoryOperationProfile({
        profile: "mismatched-profile",
        operationLabel: "insert",
        representation: CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION,
        edit: { kind: "replace", position: 4 },
      }),
    ).toThrow(/must agree/u);
    expect(() =>
      createControlledHistoryOperationProfile({
        profile: "zero-replace-position",
        operationLabel: "replace",
        representation: CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION,
        edit: { kind: "replace", position: 0 },
      }),
    ).toThrow(/1-based/u);
    expect(() =>
      createControlledHistoryOperationProfile({
        profile: "invalid-insert-base",
        operationLabel: "insert",
        representation: CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
        edit: { kind: "insert", position: 2, base: "N" },
      }),
    ).toThrow(/G, A, T, C/u);
    expect(() =>
      createControlledHistoryOperationProfile({
        profile: "   ",
        operationLabel: "insert",
        representation: CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
        edit: { kind: "insert", position: 2, base: "A" },
      }),
    ).toThrow(/non-empty/u);
    expect(() =>
      createControlledHistoryOperationProfile({
        profile: "empty-kind-with-range-summary",
        operationLabel: "replace",
        representation: {
          kind: "replace-complement-empty-summary",
          editKind: "replace",
          editEncoding: "complement-base",
          summary: "replace-range",
        },
        edit: { kind: "replace", position: 4 },
      }),
    ).toThrow(/representation/u);
    expect(() =>
      createControlledHistoryOperationProfile({
        profile: "range-kind-with-empty-summary",
        operationLabel: "replace",
        representation: {
          kind: "replace-complement-range-summary",
          editKind: "replace",
          editEncoding: "complement-base",
          summary: "empty",
        },
        edit: { kind: "replace", position: 4 },
      }),
    ).toThrow(/representation/u);

    const source = buildControlledNativeHistorySource();
    const sourceBytes = source.bytes.slice();
    const sourceHash = sha256Hex(source.bytes);
    const validD4 = singleProfileForVariant("d4-insert-at-10");
    const mismatchedLabel: ControlledHistoryOperationProfile = {
      ...validD4,
      operationLabel: "replace",
    };
    expectEmitterProfileRefusal(source, mismatchedLabel, "malformed profile label", {
      code: "codec.history.native-positive-invalid",
      path: "$.candidate.profile",
    });
    const invalidBase: ControlledHistoryOperationProfile = {
      ...validD4,
      edit: { kind: "insert", position: 10, base: "N" },
    };
    expectEmitterProfileRefusal(source, invalidBase, "malformed profile insert base", {
      code: "codec.history.native-positive-invalid",
      path: "$.candidate.profile",
    });
    const claimedAvailable = {
      ...validD4,
      unavailableFeatures: [{ feature: "branching", available: true, reason: "claimed available" }],
    } as unknown as ControlledHistoryOperationProfile;
    expectEmitterProfileRefusal(
      source,
      claimedAvailable,
      "profile claiming an unavailable feature is available",
      {
        code: "codec.history.native-positive-invalid",
        path: "$.candidate.profile",
      },
    );
    const inconsistentRepresentation: ControlledHistoryOperationProfile = {
      ...singleProfileForVariant("d1-empty-summary"),
      operation: {
        label: "replace",
        representation: {
          kind: "replace-complement-empty-summary",
          editKind: "replace",
          editEncoding: "complement-base",
          summary: "replace-range",
        },
      },
      operationSummary: { manipulation: "replace", val1: "7", val2: "7" },
    };
    expect(
      controlledHistoryProfileIssue(inconsistentRepresentation),
      "inconsistent replace representation kind and summary",
    ).not.toBeNull();
    expectEmitterProfileRefusal(
      source,
      inconsistentRepresentation,
      "malformed profile representation",
      {
        code: "codec.history.native-positive-invalid",
        path: "$.candidate.profile",
      },
    );
    const unknownVariant = emitControlledNativeHistoryCandidate(
      source,
      "unknown-variant" as ControlledHistoryCandidateVariant,
    );
    expect(unknownVariant.ok).toBe(false);
    if (!unknownVariant.ok) {
      expect(unknownVariant.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "codec.history.native-positive-invalid",
          path: "$.candidate.variant",
        }),
      );
    }
    expect(source.bytes).toEqual(sourceBytes);
    expect(sha256Hex(source.bytes)).toBe(sourceHash);
  });
});

describe("independent controlled linear continuation", () => {
  it("continues a differently identified source through reusable insert and replace profiles", () => {
    const source = buildControlledNativeHistorySourceForCases(
      INDEPENDENT_PARENT_CASE,
      INDEPENDENT_CURRENT_CASE,
      "independent-control-document",
    );
    const sourceBytes = source.bytes.slice();
    const sourceHash = sha256Hex(source.bytes);
    expect(source.document.documentId).toBe("independent-control-document");
    expect(source.document.name).toBe(INDEPENDENT_CURRENT_CASE.name);
    expect(source.document.residues).toBe(INDEPENDENT_CURRENT_CASE.residues);
    expectProfileMetadata(INDEPENDENT_INSERT_PROFILE);
    expectProfileMetadata(INDEPENDENT_REPLACE_PROFILE);

    const firstEmission = requireOk(
      emitControlledHistoryCandidateForProfile(source, INDEPENDENT_INSERT_PROFILE),
      "emit independent insert continuation",
    );
    expect(firstEmission.bytes).not.toEqual(source.bytes);
    expect(source.bytes).toEqual(sourceBytes);
    expect(sha256Hex(source.bytes)).toBe(sourceHash);
    expect(firstEmission.evidence).toMatchObject({
      profile: "snapgene-native-history-synthetic-insert-at-3-g-v1",
      operation: "insert",
      representation: "insert-literal-base-position-summary",
      operationSummary: { manipulation: "insertAt", val1: "3" },
      sourceBytesSha256: sourceHash,
      candidateBytesSha256: sha256Hex(firstEmission.bytes),
      candidateByteLength: firstEmission.bytes.length,
      sourceEventCount: 2,
      candidateEventCount: 3,
      snapshotAvailability: "every-event-state",
      internalVerification: "verified",
    });
    expect(firstEmission.evidence.referenceAcceptance).toEqual({
      accepted: false,
      status: "internal-verification-only",
      detail:
        "Emitted bytes are internally verified only; no reference-application acceptance is claimed.",
    });
    expect(firstEmission.evidence.preservationDependencies).toContain(
      "opaque-base-packets-byte-identical",
    );
    const firstReadback = expectIndependentReadback(
      source,
      INDEPENDENT_INSERT_PROFILE,
      firstEmission.bytes,
    );
    expect(firstReadback.residues).toBe("GCTGAGCATCGATCG");
    const firstClassification = classifyControlledExchangeChange(source, firstReadback);
    expect(firstClassification.kind).toBe("changed-existing-source-refusal");
    expect("bytes" in firstClassification).toBe(false);

    const firstSource = bindCandidateSource(
      firstEmission.bytes,
      source,
      "bind independent insert continuation",
    );
    const firstSourceBytes = firstSource.bytes.slice();
    const firstSourceHash = sha256Hex(firstSource.bytes);
    const secondEmission = requireOk(
      emitControlledHistoryCandidateForProfile(firstSource, INDEPENDENT_REPLACE_PROFILE),
      "emit independent replace continuation",
    );
    expect(secondEmission.bytes).not.toEqual(firstEmission.bytes);
    expect(secondEmission.bytes).not.toEqual(source.bytes);
    expect(firstSource.bytes).toEqual(firstSourceBytes);
    expect(sha256Hex(firstSource.bytes)).toBe(firstSourceHash);
    expect(secondEmission.evidence).toMatchObject({
      profile: "snapgene-native-history-synthetic-replace-4-v1",
      operation: "replace",
      representation: "replace-complement-range-summary",
      operationSummary: { manipulation: "replace", val1: "3", val2: "3" },
      sourceBytesSha256: firstSourceHash,
      sourceEventCount: 3,
      candidateEventCount: 4,
      internalVerification: "verified",
    });
    expect(secondEmission.evidence.referenceAcceptance.accepted).toBe(false);
    const secondReadback = expectIndependentReadback(
      firstSource,
      INDEPENDENT_REPLACE_PROFILE,
      secondEmission.bytes,
    );
    expect(secondReadback.residues).toBe("GCTCAGCATCGATCG");
    expect(secondReadback.history.events).toHaveLength(4);
    expect(secondReadback.history.currentEventId).toBe("snapgene:native:event:3");
    expect(nodePacketIds(secondEmission.bytes)).toEqual([0, 1, 2]);
    expect(source.bytes).toEqual(sourceBytes);
    expect(sha256Hex(source.bytes)).toBe(sourceHash);
  });
});

describe("controlled profile fail-closed refusals", () => {
  it("refuses unsupported edits, stale bindings and inconsistent graph refusals before emission", () => {
    const source = buildControlledNativeHistorySourceForCases(
      INDEPENDENT_PARENT_CASE,
      INDEPENDENT_CURRENT_CASE,
      "independent-control-document",
    );
    const sourceBytes = source.bytes.slice();
    const sourceHash = sha256Hex(source.bytes);
    const outOfRangeInsert = createControlledHistoryOperationProfile({
      profile: "snapgene-native-history-synthetic-insert-out-of-range-v1",
      operationLabel: "insert",
      representation: CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
      edit: { kind: "insert", position: 20, base: "A" },
    });
    expectEmitterProfileRefusal(source, outOfRangeInsert, "out-of-range insert", {
      code: "codec.history.native-positive-unsupported",
      path: "$.source.document.residues",
    });
    const outOfRangeReplace = createControlledHistoryOperationProfile({
      profile: "snapgene-native-history-synthetic-replace-out-of-range-v1",
      operationLabel: "replace",
      representation: CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION,
      edit: { kind: "replace", position: 20 },
    });
    expectEmitterProfileRefusal(source, outOfRangeReplace, "out-of-range replace", {
      code: "codec.history.native-positive-unsupported",
      path: "$.source.document.residues",
    });
    const staleSource: NativeExchangeSource = {
      ...source,
      binding: { ...source.binding, bytesSha256: "0".repeat(64) },
    };
    expectEmitterProfileRefusal(staleSource, INDEPENDENT_INSERT_PROFILE, "stale binding", {
      code: "codec.history.native-positive-unverified",
      path: "$.source.binding",
    });
    expect(source.bytes).toEqual(sourceBytes);
    expect(sha256Hex(source.bytes)).toBe(sourceHash);

    const duplicateInputBytes = mutateTreeXml(source.bytes, (xml) => {
      const child = /<Node\b[^>]*\bID="0"[^>]*\/>/u.exec(xml)?.[0];
      if (child === undefined) throw new Error("controlled source tree child node was not found");
      return xml.replace(child, `${child}${child}`);
    });
    const duplicateInputSource = reauthorSource(
      duplicateInputBytes,
      source,
      "duplicate input source",
    );
    expectEmitterProfileRefusal(
      duplicateInputSource,
      INDEPENDENT_INSERT_PROFILE,
      "duplicate graph input",
      {
        code: "codec.history.native-positive-unsupported",
        path: "$.source.history",
        message: "Source event must reference only its linear predecessor snapshot input",
      },
    );
    const danglingBytes = mutateTreeXml(source.bytes, (xml) => xml.replace('ID="0"', 'ID="9"'));
    const danglingDocument = requireOk(
      parseSnapGeneDna(danglingBytes, {
        documentId: source.document.documentId,
        revision: source.document.revision,
        name: source.document.name,
      }),
      "parse dangling source",
    );
    const danglingSource = bindNativeExchangeSource(
      danglingBytes,
      danglingDocument,
      source.history,
    );
    expectEmitterProfileRefusal(danglingSource, INDEPENDENT_INSERT_PROFILE, "dangling input", {
      code: "codec.history.native-positive-unsupported",
      path: "$.source.history",
      message: "Source bytes do not retain a decodable native History graph",
    });
    expect(duplicateInputSource.bytes).toEqual(duplicateInputBytes);
    expect(danglingSource.bytes).toEqual(danglingBytes);
    expect(source.bytes).toEqual(sourceBytes);
    expect(sha256Hex(source.bytes)).toBe(sourceHash);
  });

  it("refuses a changed existing source through the exchange gate without emitting bytes", () => {
    const source = buildControlledNativeHistorySource();
    const emission = requireOk(
      emitControlledHistoryCandidateForProfile(source, INDEPENDENT_INSERT_PROFILE),
      "emit independent profile on standard source",
    );
    const candidateDocument = requireOk(
      parseSnapGeneDna(emission.bytes, {
        documentId: source.document.documentId,
        revision: source.document.revision + 1,
        name: source.document.name,
      }),
      "parse independent candidate",
    );
    const candidateHistory = requireValue(
      requireOk(
        decodeSnapgeneNativeDocumentHistory(candidateDocument),
        "decode independent candidate",
      ),
      "expected candidate History graph",
    );
    const decision = decideNativeHistoryExchange({
      source,
      candidate: { document: candidateDocument, history: candidateHistory },
    });
    expect(decision.outcome).toBe("unsupported-change-refusal");
    if (decision.outcome !== "unsupported-change-refusal") return;
    expect("bytes" in decision).toBe(false);
  });
});
