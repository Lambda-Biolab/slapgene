import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { compress, decompress, initWasmSync } from "lzma-wasm";
import { describe, expect, it } from "vitest";

import {
  parseMoleculeDocument,
  type HistoryGraph,
  type JsonObject,
  type MoleculeDocument,
} from "@slapgene/core";

import {
  NATIVE_REASON_CODES,
  assessNativePreservation,
  createNativePreservationContext,
  planNativeSerialization,
} from "../src/history-native-preservation.js";
import type { NativePreservationCandidateResult } from "../src/history-native-preservation-candidate.js";
import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { nativeHistoryWriter } from "../src/history-snapgene-writer.js";
import { parseSnapGeneDna } from "../src/snapgene.js";
import {
  PRESERVATION_ACCEPTANCE_MANIFEST_ENV,
  loadPrivatePreservationAcceptanceManifest,
  runPreserve2LinearInsertContinuation,
} from "./history-native-preservation-acceptance.js";
import {
  buildControlledNativeHistorySourceForCases,
  type ControlledSourceCase,
} from "./history-snapgene-controlled-source.js";

initWasmSync();

const ACCEPTANCE_MANIFEST_PATH = process.env[PRESERVATION_ACCEPTANCE_MANIFEST_ENV]?.trim() ?? "";

const SYNTHETIC_PARENT: ControlledSourceCase = Object.freeze({
  name: "Synthetic preservation parent",
  residues: "GATCTAGCGATCGTAA",
  featureName: "Synthetic parent feature",
  featureRange: Object.freeze([0, 4] as const),
  primerName: "Synthetic parent primer",
  primerSequence: "GATCTAGCGATC",
  description: "Synthetic parent notes",
});

const SYNTHETIC_CURRENT: ControlledSourceCase = Object.freeze({
  name: "Synthetic preservation current",
  residues: "GATCCTAGCATGCAGT",
  featureName: "Synthetic current feature",
  featureRange: Object.freeze([2, 8] as const),
  primerName: "Synthetic current primer",
  primerSequence: "GATCCTAGCAT",
  description: "Synthetic source notes",
});

const DOCUMENT_ID = "synthetic-preservation-candidate";

interface RawBlock {
  readonly type: number;
  readonly payload: Uint8Array;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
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

function requireFailure(
  result:
    | { readonly ok: true; readonly value: unknown }
    | {
        readonly ok: false;
        readonly diagnostics: readonly { readonly code: string; readonly message: string }[];
      },
  label: string,
  expectedCode: string,
): readonly { readonly code: string; readonly message: string }[] {
  expect(result.ok, label).toBe(false);
  if (result.ok) return [];
  expect(result).not.toHaveProperty("value");
  expect(result).not.toHaveProperty("bytes");
  expect(result.diagnostics, label).toContainEqual(expect.objectContaining({ code: expectedCode }));
  return result.diagnostics;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function encodeTlv(type: number, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(5);
  header[0] = type;
  new DataView(header.buffer).setUint32(1, payload.length, false);
  return concatBytes([header, payload]);
}

function readBlocks(bytes: Uint8Array): readonly RawBlock[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blocks: RawBlock[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const type = bytes[offset] as number;
    const length = view.getUint32(offset + 1, false);
    const start = offset + 5;
    const end = start + length;
    if (end > bytes.length) throw new Error("truncated TLV block");
    blocks.push({ type, payload: bytes.subarray(start, end) });
    offset = end;
  }
  return blocks;
}

function rewriteBlocks(
  bytes: Uint8Array,
  rewrite: (block: RawBlock, index: number) => RawBlock | RawBlock[],
): Uint8Array {
  const output: Uint8Array[] = [];
  for (const [index, block] of readBlocks(bytes).entries()) {
    const replacement = rewrite(block, index);
    if (Array.isArray(replacement)) {
      for (const entry of replacement) output.push(encodeTlv(entry.type, entry.payload));
    } else {
      output.push(encodeTlv(replacement.type, replacement.payload));
    }
  }
  return concatBytes(output);
}

function withoutNotes(bytes: Uint8Array): Uint8Array {
  let removed = false;
  const output = rewriteBlocks(bytes, (block) => {
    if (block.type === 0x06) {
      removed = true;
      return [];
    }
    return block;
  });
  if (!removed) throw new Error("synthetic source has no notes block to remove");
  return output;
}

function withDuplicateNotes(bytes: Uint8Array): Uint8Array {
  let duplicated = false;
  const output = rewriteBlocks(bytes, (block) => {
    if (block.type === 0x06) {
      duplicated = true;
      return [block, block];
    }
    return block;
  });
  if (!duplicated) throw new Error("synthetic source has no notes block to duplicate");
  return output;
}

function withMutatedPacket(
  bytes: Uint8Array,
  type: number,
  transform: (payload: Uint8Array) => Uint8Array,
): Uint8Array {
  let changed = false;
  const output = rewriteBlocks(bytes, (block) => {
    if (block.type !== type) return block;
    changed = true;
    return { type: block.type, payload: transform(block.payload) };
  });
  if (!changed) throw new Error(`synthetic source has no packet 0x${type.toString(16)}`);
  return output;
}

function withUnknownHistoryElement(bytes: Uint8Array): Uint8Array {
  return withMutatedPacket(bytes, 0x07, (payload) => {
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(decompress(payload));
    const mutated = xml.replace(
      /<\/Node><\/HistoryTree>$/u,
      "<UnknownDependency/></Node></HistoryTree>",
    );
    if (mutated === xml) throw new Error("synthetic History tree root was not found");
    return compress(new TextEncoder().encode(mutated), { format: "xz", level: 6 });
  });
}

function withUnmappedPrimer(bytes: Uint8Array): Uint8Array {
  return withMutatedPacket(bytes, 0x05, (payload) => {
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    const mutated = xml.replace(
      "</Primers>",
      '<Primer name="Unmapped synthetic primer"/></Primers>',
    );
    if (mutated === xml) throw new Error("synthetic primer XML closing tag was not found");
    return new TextEncoder().encode(mutated);
  });
}

interface SyntheticSource {
  readonly bytes: Uint8Array;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
}

function syntheticSource(): SyntheticSource {
  const source = buildControlledNativeHistorySourceForCases(
    SYNTHETIC_PARENT,
    SYNTHETIC_CURRENT,
    DOCUMENT_ID,
  );
  return { bytes: source.bytes, document: source.document, history: source.history };
}

function parseSourceBytes(bytes: Uint8Array, name = SYNTHETIC_CURRENT.name): SyntheticSource {
  const document = requireOk(
    parseSnapGeneDna(bytes, { documentId: DOCUMENT_ID, revision: 1, name }),
    "parse synthetic source bytes",
  );
  const history = requireOk(
    decodeSnapgeneNativeDocumentHistory(document),
    "decode synthetic source History",
  );
  if (history === null) throw new Error("synthetic source has no native History");
  return { bytes, document, history };
}

function contextFor(source: SyntheticSource) {
  return requireOk(
    createNativePreservationContext({
      bytes: source.bytes,
      document: source.document,
      history: source.history,
    }),
    "create synthetic preservation context",
  );
}

function withDescription(
  document: MoleculeDocument,
  propertiesPatch: Readonly<Record<string, unknown>> = {},
  name = document.name,
): MoleculeDocument {
  const properties = (document.metadata["properties"] ?? {}) as Record<string, unknown>;
  const next: MoleculeDocument = {
    ...document,
    name,
    metadata: {
      ...document.metadata,
      properties: { ...properties, ...propertiesPatch } as JsonObject,
    },
  };
  return requireOk(parseMoleculeDocument(next), "parse changed synthetic document");
}

function changedPair(
  source: SyntheticSource,
  document: MoleculeDocument,
): { readonly document: MoleculeDocument; readonly history: HistoryGraph } {
  const branchName = source.history.branches[0]?.name;
  const history = requireOk(
    decodeSnapgeneNativeDocumentHistory(document, branchName === undefined ? {} : { branchName }),
    "decode changed synthetic History",
  );
  if (history === null) throw new Error("changed synthetic document has no History");
  return { document, history };
}

function expectCandidateRefusal(
  result: Parameters<typeof requireFailure>[0],
  label: string,
  expectedCode: string,
): void {
  requireFailure(result, label, expectedCode);
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(label);
  return value;
}

function expectPreserve1Evidence(
  assertion: NativePreservationCandidateResult["evidence"],
  source: SyntheticSource,
): void {
  expect(assertion.level).toBe("PRESERVE-1");
  expect(assertion.byteIdentity).toBe(false);
  expect(assertion.digest).toMatchObject({
    algorithm: "sha256",
    source: sha256Hex(source.bytes),
    candidate: assertion.candidate.bytesSha256,
    equal: false,
  });
  expect(assertion.candidate.bytesSha256).not.toBe(assertion.source.bytesSha256);
  expect(assertion.contextFreshness.fresh).toBe(true);
  expect(assertion.packetInventory.orderMatches).toBe(true);
  expect(assertion.packetInventory.sourceCount).toBe(assertion.packetInventory.candidateCount);
  expect(assertion.packetInventory.allPayloadsEqual).toBe(false);
  expect(assertion.packetInventory.changedRecords).toHaveLength(1);
  const changed = requireValue(assertion.packetInventory.changedRecords[0], "changed record");
  expect(changed).toMatchObject({ typeHex: "0x06" });
  const changedIndex = changed.ordinal;
  expect(assertion.packetInventory.sourceRecords[changedIndex]?.typeHex).toBe("0x06");
  expect(assertion.packetInventory.candidateRecords[changedIndex]?.typeHex).toBe("0x06");
  expect(assertion.packetInventory.candidateRecords[changedIndex]?.payloadSha256).not.toBe(
    assertion.packetInventory.sourceRecords[changedIndex]?.payloadSha256,
  );
  const notes = requireValue(assertion.notes, "notes evidence");
  expect(notes).toMatchObject({ ordinal: changedIndex, onlyNotesRecordChanged: true });
  expect(notes.candidatePayloadSha256).toBe(
    assertion.packetInventory.candidateRecords[changedIndex]?.payloadSha256,
  );
  expect(notes.sourcePayloadSha256).toBe(
    assertion.packetInventory.sourceRecords[changedIndex]?.payloadSha256,
  );
  expect(notes.sourcePayloadSha256).not.toBe(notes.candidatePayloadSha256);
  expect(assertion.fieldComparison.importedVsCurrent).toMatchObject({
    changedPaths: ["$.metadata.properties.description"],
    nonTargetFieldsEqual: true,
    description: {
      source: SYNTHETIC_CURRENT.description,
      current: "Synthetic updated notes",
      changed: true,
    },
  });
  expect(assertion.fieldComparison.candidateVsCurrent).toMatchObject({
    semanticFieldsEqual: true,
    snapgeneNotesRetained: true,
    description: {
      current: "Synthetic updated notes",
      candidate: "Synthetic updated notes",
      matches: true,
    },
  });
  expect(assertion.fieldComparison.candidateDescriptionMatches).toBe(true);
  expect(assertion.historyComparison).toMatchObject({
    idsEqual: true,
    eventsEqual: true,
    branchesEqual: true,
    relationshipsEqual: true,
    snapshotsPreserved: true,
    activeCurrentMetadataOnlyAllowedChange: true,
  });
  expect(assertion.historyComparison.sourceCurrentEventId).toBe(
    assertion.historyComparison.candidateCurrentEventId,
  );
  expect(assertion.historyComparison.sourceCurrentStateId).toBe(
    assertion.historyComparison.candidateCurrentStateId,
  );
  expect(assertion.recoveryComparison).toMatchObject({
    availableAncestorsEqual: true,
    unavailableStatesEqual: true,
    recoverableSnapshotsEqual: true,
  });
  expect(assertion.writeDiagnostics).toEqual([]);
  expect(assertion.internalReadback).toBe("verified");
  expect(assertion.referenceAcceptance).toMatchObject({
    accepted: false,
    status: "internal-readback-only",
  });
}

function expectOnlyNotesBlockChanged(sourceBytes: Uint8Array, candidateBytes: Uint8Array): void {
  const sourceBlocks = readBlocks(sourceBytes);
  const candidateBlocks = readBlocks(candidateBytes);
  expect(candidateBlocks.map((block) => block.type)).toEqual(
    sourceBlocks.map((block) => block.type),
  );
  const notesIndex = sourceBlocks.findIndex((block) => block.type === 0x06);
  expect(notesIndex).toBeGreaterThanOrEqual(0);
  sourceBlocks.forEach((sourceBlock, index) => {
    const candidateBlock = candidateBlocks[index];
    expect(candidateBlock?.type).toBe(sourceBlock.type);
    if (index === notesIndex) {
      expect(candidateBlock?.payload).not.toEqual(sourceBlock.payload);
      return;
    }
    expect(candidateBlock?.payload).toEqual(sourceBlock.payload);
  });
}

function expectPreserve1ParsedCandidate(source: SyntheticSource, candidateBytes: Uint8Array): void {
  const parsed = requireOk(
    parseSnapGeneDna(candidateBytes, {
      documentId: source.document.documentId,
      revision: source.document.revision,
      name: source.document.name,
    }),
    "parse PRESERVE-1 candidate",
  );
  expect(parsed.metadata["properties"]).toMatchObject({ description: "Synthetic updated notes" });
  const parsedProperties = parsed.metadata["properties"] as Record<string, unknown>;
  const sourceProperties = source.document.metadata["properties"] as Record<string, unknown>;
  expect(parsedProperties).toEqual({ ...sourceProperties, description: "Synthetic updated notes" });
  expect(parsed.residues).toBe(source.document.residues);
  expect(parsed.features).toEqual(source.document.features);
  expect(parsed.primers).toEqual(source.document.primers);
  expect(parsed.topology).toBe(source.document.topology);
  expect(parsed.strandedness).toBe(source.document.strandedness);
  const parsedHistory = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(parsed), "decode PRESERVE-1 candidate History"),
    "candidate History",
  );
  expect(parsedHistory.events).toEqual(source.history.events);
  expect(parsedHistory.branches).toEqual(source.history.branches);
  expect(parsedHistory.currentEventId).toBe(source.history.currentEventId);
  expect(parsedHistory.currentStateId).toBe(source.history.currentStateId);
  expect(parsedHistory.states.map((state) => state.stateId)).toEqual(
    source.history.states.map((state) => state.stateId),
  );
  const parsedCurrentState = requireValue(
    parsedHistory.states.find((state) => state.stateId === parsedHistory.currentStateId),
    "candidate current state",
  );
  expect(parsedCurrentState.kind).toBe("snapshot");
  if (parsedCurrentState.kind === "snapshot" && parsedCurrentState.availability === "available") {
    expect(parsedCurrentState.document.metadata["properties"]).toMatchObject({
      description: "Synthetic updated notes",
    });
  }
  for (const sourceState of source.history.states) {
    if (sourceState.stateId === source.history.currentStateId) continue;
    expect(parsedHistory.states.find((state) => state.stateId === sourceState.stateId)).toEqual(
      sourceState,
    );
  }
}

describe("native preservation candidate builders", () => {
  it("returns exact unchanged source bytes with explicit internal readback evidence for PRESERVE-0", () => {
    const source = syntheticSource();
    const context = contextFor(source);
    const imported = { document: source.document, history: source.history };
    const candidate = requireOk(
      nativeHistoryWriter.preservationCandidates.buildPreserve0Candidate({
        context,
        sourceBytes: source.bytes,
        imported,
        current: imported,
      }),
      "PRESERVE-0 synthetic source",
    );
    expect(candidate.bytes).not.toBe(source.bytes);
    expect(bytesEqual(candidate.bytes, source.bytes)).toBe(true);
    expect(sha256Hex(candidate.bytes)).toBe(sha256Hex(source.bytes));
    const assertion = candidate.evidence;
    expect(assertion.level).toBe("PRESERVE-0");
    expect(assertion.byteIdentity).toBe(true);
    expect(assertion.digest).toMatchObject({
      algorithm: "sha256",
      source: sha256Hex(source.bytes),
      candidate: sha256Hex(source.bytes),
      equal: true,
    });
    expect(assertion.contextFreshness).toMatchObject({
      status: "fresh",
      fresh: true,
      reasonCodes: [],
      observedSourceDigest: sha256Hex(source.bytes),
    });
    expect(assertion.packetInventory).toMatchObject({
      sourceCount: assertion.packetInventory.sourceRecords.length,
      candidateCount: assertion.packetInventory.sourceRecords.length,
      orderMatches: true,
      allPayloadsEqual: true,
      changedRecords: [],
    });
    expect(assertion.historyComparison).toMatchObject({
      sourcePresent: true,
      candidatePresent: true,
      idsEqual: true,
      eventsEqual: true,
      branchesEqual: true,
      relationshipsEqual: true,
      snapshotsPreserved: true,
    });
    expect(assertion.historyComparison.sourceEventIds).toEqual(
      source.history.events.map((event) => event.id),
    );
    expect(assertion.historyComparison.candidateEventIds).toEqual(
      source.history.events.map((event) => event.id),
    );
    expect(assertion.recoveryComparison).toMatchObject({
      availableAncestorsEqual: true,
      unavailableStatesEqual: true,
      recoverableSnapshotsEqual: true,
    });
    expect(assertion.recoveryComparison.sourceAvailableAncestorStateIds).toEqual(
      assertion.recoveryComparison.candidateAvailableAncestorStateIds,
    );
    expect(assertion.fieldComparison).toMatchObject({
      candidateDescriptionMatches: true,
      candidateVsCurrent: {
        changedPaths: [],
        allowedDerivedPaths: [],
        semanticFieldsEqual: true,
        snapgeneNotesRetained: true,
      },
    });
    expect(assertion.internalReadback).toBe("verified");
    expect(assertion.referenceAcceptance).toMatchObject({
      accepted: false,
      status: "internal-readback-only",
    });

    const reparsed = parseSourceBytes(candidate.bytes);
    expect(reparsed.document).toEqual(source.document);
    expect(reparsed.history).toEqual(source.history);

    const sourceBeforeMutation = source.bytes.slice();
    candidate.bytes[0] = (candidate.bytes[0] ?? 0) ^ 0xff;
    expect(bytesEqual(source.bytes, sourceBeforeMutation)).toBe(true);
  });

  it("returns PRESERVE-0 bytes isolated from a Buffer source view", () => {
    const source = syntheticSource();
    const buffer = Buffer.from(source.bytes);
    const parsed = parseSourceBytes(buffer);
    const context = contextFor(parsed);
    const imported = { document: parsed.document, history: parsed.history };
    const candidate = requireOk(
      nativeHistoryWriter.preservationCandidates.buildPreserve0Candidate({
        context,
        sourceBytes: parsed.bytes,
        imported,
        current: imported,
      }),
      "PRESERVE-0 Buffer source",
    );
    expect(candidate.bytes).not.toBe(parsed.bytes);
    const sourceBeforeMutation = Buffer.from(parsed.bytes);
    candidate.bytes[0] = (candidate.bytes[0] ?? 0) ^ 0xff;
    expect(Buffer.from(parsed.bytes).equals(sourceBeforeMutation)).toBe(true);
  });

  it("refuses PRESERVE-0 when source bytes, context, or imported/current pairs are stale or unequal", () => {
    const source = syntheticSource();
    const context = contextFor(source);
    const imported = { document: source.document, history: source.history };
    const builder = nativeHistoryWriter.preservationCandidates.buildPreserve0Candidate;

    const staleBytes = source.bytes.slice();
    staleBytes[0] = (staleBytes[0] ?? 0) ^ 0xff;
    expectCandidateRefusal(
      builder({ context, sourceBytes: staleBytes, imported, current: imported }),
      "stale source bytes",
      "native.preservation.candidate.context-not-fresh",
    );
    expectCandidateRefusal(
      builder({ context, sourceBytes: null, imported, current: imported }),
      "missing source bytes",
      "native.preservation.candidate.context-not-fresh",
    );

    const changedDocument = withDescription(source.document, {
      description: "Different synthetic notes",
    });
    expectCandidateRefusal(
      builder({
        context,
        sourceBytes: source.bytes,
        imported,
        current: changedPair(source, changedDocument),
      }),
      "changed current pair",
      "native.preservation.candidate.pair-mismatch",
    );

    const rewrittenHistory: HistoryGraph = {
      ...source.history,
      events: source.history.events.map((event, index) =>
        index === 0
          ? { ...event, operation: { ...event.operation, label: "Synthetic rewritten label" } }
          : event,
      ),
    };
    expectCandidateRefusal(
      builder({
        context,
        sourceBytes: source.bytes,
        imported: { document: source.document, history: source.history },
        current: { document: source.document, history: rewrittenHistory },
      }),
      "changed current history",
      "native.preservation.candidate.pair-mismatch",
    );

    const changedImported = withDescription(source.document, { description: "Imported changed" });
    expectCandidateRefusal(
      builder({
        context,
        sourceBytes: source.bytes,
        imported: { document: changedImported, history: source.history },
        current: imported,
      }),
      "context imported mismatch",
      "native.preservation.candidate.context-not-fresh",
    );
  });

  it("builds the narrow PRESERVE-1 Notes candidate outside the source without changing other records or History", () => {
    const source = syntheticSource();
    const sourceBytesBefore = source.bytes.slice();
    const context = contextFor(source);
    const currentDocument = withDescription(source.document, {
      description: "Synthetic updated notes",
    });
    const current = changedPair(source, currentDocument);
    const candidate = requireOk(
      nativeHistoryWriter.preservationCandidates.buildPreserve1NotesCandidate({
        context,
        sourceBytes: source.bytes,
        imported: { document: source.document, history: source.history },
        current,
      }),
      "PRESERVE-1 synthetic metadata update",
    );
    expect(source.bytes).toEqual(sourceBytesBefore);
    expect(candidate.bytes).not.toEqual(source.bytes);
    expect(sha256Hex(candidate.bytes)).not.toBe(sha256Hex(source.bytes));
    expectPreserve1Evidence(candidate.evidence, source);
    expectOnlyNotesBlockChanged(source.bytes, candidate.bytes);
    expectPreserve1ParsedCandidate(source, candidate.bytes);
  });

  it("aligns PRESERVE-1 assessment and planning with the candidate builder on one shared Description-only change", () => {
    const source = syntheticSource();
    const context = contextFor(source);
    const currentDocument = withDescription(source.document, {
      description: "Synthetic shared assessment update",
    });
    const current = changedPair(source, currentDocument);
    const imported = { document: source.document, history: source.history };

    const candidate = requireOk(
      nativeHistoryWriter.preservationCandidates.buildPreserve1NotesCandidate({
        context,
        sourceBytes: source.bytes,
        imported,
        current,
      }),
      "shared PRESERVE-1 candidate",
    );
    expect(candidate.evidence.level).toBe("PRESERVE-1");

    const assessment = assessNativePreservation(context, {
      sourceBytes: source.bytes,
      imported,
      current,
    });
    expect(assessment.contextFreshness).toMatchObject({ status: "fresh", fresh: true });
    const preserve1 = assessment.levels.find((level) => level.level === "PRESERVE-1");
    expect(preserve1).toMatchObject({ status: "SUPPORTED", eligible: true });
    expect(preserve1?.reasonCodes).toContain(NATIVE_REASON_CODES.historyNeutral);

    const plan = requireOk(
      planNativeSerialization({
        context,
        sourceBytes: source.bytes,
        imported,
        current,
      }),
      "shared PRESERVE-1 plan",
    );
    expect(plan.status).toBe("planned");
    expect(plan.diagnostics).toEqual([]);
  });

  it("refuses PRESERVE-1 for any non-target field change or unchanged Description", () => {
    const source = syntheticSource();
    const context = contextFor(source);
    const builder = nativeHistoryWriter.preservationCandidates.buildPreserve1NotesCandidate;
    const imported = { document: source.document, history: source.history };

    const commentsChanged = withDescription(source.document, {
      description: "Synthetic updated notes",
      comments: "Synthetic comment change",
    });
    expectCandidateRefusal(
      builder({
        context,
        sourceBytes: source.bytes,
        imported,
        current: changedPair(source, commentsChanged),
      }),
      "non-target metadata change",
      "native.preservation.candidate.unsupported-change",
    );

    const renamed = withDescription(
      source.document,
      { description: "Synthetic updated notes" },
      "Synthetic renamed document",
    );
    expectCandidateRefusal(
      builder({
        context,
        sourceBytes: source.bytes,
        imported,
        current: changedPair(source, renamed),
      }),
      "non-target document name change",
      "native.preservation.candidate.unsupported-change",
    );

    expectCandidateRefusal(
      builder({
        context,
        sourceBytes: source.bytes,
        imported,
        current: imported,
      }),
      "unchanged description",
      "native.preservation.candidate.unsupported-change",
    );
  });

  it("refuses PRESERVE-1 for duplicate, missing Notes, absent History and unknown History dependencies", () => {
    const source = syntheticSource();
    const builder = nativeHistoryWriter.preservationCandidates.buildPreserve1NotesCandidate;

    const duplicateSource = parseSourceBytes(withDuplicateNotes(source.bytes));
    const duplicateContext = contextFor(duplicateSource);
    expectCandidateRefusal(
      builder({
        context: duplicateContext,
        sourceBytes: duplicateSource.bytes,
        imported: { document: duplicateSource.document, history: duplicateSource.history },
        current: changedPair(
          duplicateSource,
          withDescription(duplicateSource.document, { description: "Synthetic updated notes" }),
        ),
      }),
      "duplicate Notes packet",
      "native.preservation.candidate.notes-count",
    );

    const missingSource = parseSourceBytes(withoutNotes(source.bytes));
    const missingContext = contextFor(missingSource);
    expectCandidateRefusal(
      builder({
        context: missingContext,
        sourceBytes: missingSource.bytes,
        imported: { document: missingSource.document, history: missingSource.history },
        current: { document: missingSource.document, history: missingSource.history },
      }),
      "missing Notes packet",
      "native.preservation.candidate.notes-count",
    );

    // A source without History packets is represented by removing every 0x07
    // and 0x0b packet from the synthetic container while keeping base bytes.
    const noHistorySourceBytes = rewriteBlocks(source.bytes, (block) =>
      block.type === 0x07 || block.type === 0x0b ? [] : block,
    );
    const noHistoryDocument = requireOk(
      parseSnapGeneDna(noHistorySourceBytes, {
        documentId: DOCUMENT_ID,
        revision: 1,
        name: source.document.name,
      }),
      "parse no-history synthetic source",
    );
    const noHistoryContext = requireOk(
      createNativePreservationContext({
        bytes: noHistorySourceBytes,
        document: noHistoryDocument,
      }),
      "create no-history synthetic context",
    );
    expectCandidateRefusal(
      builder({
        context: noHistoryContext,
        sourceBytes: noHistorySourceBytes,
        imported: { document: noHistoryDocument, history: null },
        current: {
          document: withDescription(noHistoryDocument, {
            description: "Synthetic updated notes",
          }),
          history: null,
        },
      }),
      "source without native History",
      "native.preservation.candidate.unsupported-history",
    );

    const unknownHistoryBytes = withUnknownHistoryElement(source.bytes);
    const unknownSource = parseSourceBytes(unknownHistoryBytes);
    expect(
      unknownSource.history.events.some((event) => event.legacyBlocks.length > 0),
      "setup: unknown tree element must become a retained legacy block",
    ).toBe(true);
    const unknownContext = contextFor(unknownSource);
    expectCandidateRefusal(
      builder({
        context: unknownContext,
        sourceBytes: unknownSource.bytes,
        imported: { document: unknownSource.document, history: unknownSource.history },
        current: changedPair(
          unknownSource,
          withDescription(unknownSource.document, { description: "Synthetic updated notes" }),
        ),
      }),
      "unknown History dependency",
      "native.preservation.candidate.unsupported-dependency",
    );
  });

  it("refuses PRESERVE-1 when Notes serialization emits a write warning", () => {
    const source = parseSourceBytes(withUnmappedPrimer(syntheticSource().bytes));
    const snapgene = (source.document.metadata["snapgene"] ?? {}) as Record<string, unknown>;
    expect(snapgene["unmappedPrimers"]).toHaveLength(1);
    const context = contextFor(source);
    const current = changedPair(
      source,
      withDescription(source.document, { description: "Synthetic updated notes" }),
    );
    expectCandidateRefusal(
      nativeHistoryWriter.preservationCandidates.buildPreserve1NotesCandidate({
        context,
        sourceBytes: source.bytes,
        imported: { document: source.document, history: source.history },
        current,
      }),
      "write warning refusal",
      "native.preservation.candidate.write-warning",
    );
  });

  it("keeps preservation candidate dispatch disabled and external to the package entry point", () => {
    expect(nativeHistoryWriter.dispatch).toMatchObject({
      enabled: false,
      emitsNativeBytes: false,
      reasonCode: "native.writer.dispatch-disabled",
    });
    expect(nativeHistoryWriter.preservationCandidates.dispatch).toBe(nativeHistoryWriter.dispatch);
    const entrySource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(entrySource).not.toContain("history-native-preservation-candidate");
    expect(entrySource).not.toContain("nativePreservationCandidateWriter");
    expect(entrySource).not.toContain("nativeHistoryWriter");
  });
});

describe("configured private preservation acceptance manifest", () => {
  const skipWithoutManifest = ACCEPTANCE_MANIFEST_PATH.length === 0;

  it.skipIf(skipWithoutManifest)(
    "returns exact bytes and readback for the configured actual returned cold-close source (requires SLAPGENE_NATIVE_PRESERVATION_ACCEPTANCE_MANIFEST)",
    () => {
      const manifest = loadPrivatePreservationAcceptanceManifest(ACCEPTANCE_MANIFEST_PATH);
      const artifact = manifest.actualReturnedColdClose;
      const bytes = artifact.bytes;
      const source = parseSourceBytes(bytes, "Configured returned cold-close source");
      const context = contextFor(source);
      const imported = { document: source.document, history: source.history };
      const candidate = requireOk(
        nativeHistoryWriter.preservationCandidates.buildPreserve0Candidate({
          context,
          sourceBytes: bytes,
          imported,
          current: imported,
        }),
        "configured PRESERVE-0 candidate",
      );
      expect(candidate.bytes).not.toBe(bytes);
      expect(sha256Hex(candidate.bytes)).toBe(artifact.sha256);
      expect(candidate.evidence.byteIdentity).toBe(true);
      expect(candidate.evidence.digest.equal).toBe(true);
      expect(candidate.evidence.contextFreshness.fresh).toBe(true);
      expect(candidate.evidence.packetInventory.allPayloadsEqual).toBe(true);
      expect(candidate.evidence.historyComparison.relationshipsEqual).toBe(true);
      expect(candidate.evidence.recoveryComparison.recoverableSnapshotsEqual).toBe(true);
      expect(candidate.evidence.referenceAcceptance.accepted).toBe(false);
    },
  );

  it.skipIf(skipWithoutManifest)(
    "compares the configured source, no-op control, Description action, cold-close and reimport stages and builds only the Notes candidate (requires SLAPGENE_NATIVE_PRESERVATION_ACCEPTANCE_MANIFEST)",
    () => {
      const manifest = loadPrivatePreservationAcceptanceManifest(ACCEPTANCE_MANIFEST_PATH);
      const stages = [
        manifest.metadataAction.input,
        manifest.metadataAction.control.noopImmediateSave,
        manifest.metadataAction.control.coldClose,
        manifest.metadataAction.control.reopenCopyAfterExitRewrite,
        manifest.metadataAction.action.immediateSave,
        manifest.metadataAction.action.coldClose,
        manifest.metadataAction.action.reopenCopyAfterExitRewrite,
      ];
      const parsedStages = stages.map((artifact) => {
        const source = parseSourceBytes(artifact.bytes, "Configured acceptance stage");
        const history = source.history;
        return {
          artifact,
          source,
          description: (source.document.metadata["properties"] as Record<string, unknown>)[
            "description"
          ],
          eventShape: history.events.map((event) => ({
            id: event.id,
            label: event.operation.label,
            parents: event.parents,
            children: event.children,
            inputStateIds: event.inputs.map((input) => input.stateId),
            outputStateIds: event.outputStateIds,
          })),
          currentEventId: history.currentEventId,
          currentStateId: history.currentStateId,
        };
      });
      const sourceStage = parsedStages[0];
      const controlStages = parsedStages.slice(1, 4);
      const actionStages = parsedStages.slice(4);
      expect(sourceStage).toBeDefined();
      if (sourceStage === undefined) return;
      for (const stage of parsedStages) {
        expect(
          stage.eventShape,
          "all configured stages retain the same event relationships",
        ).toEqual(sourceStage.eventShape);
        expect(stage.currentEventId).toBe(sourceStage.currentEventId);
        expect(stage.currentStateId).toBe(sourceStage.currentStateId);
        expect(stage.source.history.events).toHaveLength(4);
      }
      for (const control of controlStages) {
        expect(control.description).toBe(sourceStage.description);
        expect(control.artifact.bytes).not.toEqual(sourceStage.artifact.bytes);
      }
      const actionDescription = actionStages[0]?.description;
      expect(actionDescription).not.toBe(sourceStage.description);
      for (const action of actionStages) {
        expect(action.description).toBe(actionDescription);
        expect(action.artifact.bytes).not.toEqual(sourceStage.artifact.bytes);
      }

      const source = sourceStage.source;
      const context = contextFor(source);
      const currentDocument = withDescription(source.document, {
        description: actionDescription as string,
      });
      const current = changedPair(source, currentDocument);
      const candidate = requireOk(
        nativeHistoryWriter.preservationCandidates.buildPreserve1NotesCandidate({
          context,
          sourceBytes: source.bytes,
          imported: { document: source.document, history: source.history },
          current,
        }),
        "configured PRESERVE-1 candidate",
      );
      expect(candidate.evidence.packetInventory.changedRecords).toHaveLength(1);
      expect(candidate.evidence.packetInventory.changedRecords[0]?.typeHex).toBe("0x06");
      expect(candidate.evidence.fieldComparison.candidateDescriptionMatches).toBe(true);
      expect(candidate.evidence.historyComparison.relationshipsEqual).toBe(true);
      expect(candidate.evidence.recoveryComparison.recoverableSnapshotsEqual).toBe(true);
      expect(candidate.evidence.referenceAcceptance.accepted).toBe(false);
      const parsedCandidate = parseSourceBytes(candidate.bytes, "Configured PRESERVE-1 candidate");
      expect(
        (parsedCandidate.document.metadata["properties"] as Record<string, unknown>)["description"],
      ).toBe(actionDescription);
      expect(
        (parsedCandidate.document.metadata["properties"] as Record<string, unknown>)["comments"],
      ).toBe((source.document.metadata["properties"] as Record<string, unknown>)["comments"]);
      expect(parsedCandidate.history.events.map((event) => event.id)).toEqual(
        source.history.events.map((event) => event.id),
      );
      expect(
        readBlocks(candidate.bytes)
          .filter((block) => block.type !== 0x06)
          .every((block, index) => {
            const sourceBlock = readBlocks(source.bytes).filter((entry) => entry.type !== 0x06)[
              index
            ];
            return sourceBlock !== undefined && bytesEqual(block.payload, sourceBlock.payload);
          }),
      ).toBe(true);
    },
  );

  it.skipIf(skipWithoutManifest)(
    "runs PRESERVE-2 continuation from the configured actual Notes-return bytes with internal readback only (requires SLAPGENE_NATIVE_PRESERVATION_ACCEPTANCE_MANIFEST)",
    () => {
      const manifest = loadPrivatePreservationAcceptanceManifest(ACCEPTANCE_MANIFEST_PATH);
      for (const artifact of [
        manifest.metadataAction.action.coldClose,
        manifest.metadataAction.action.reopenCopyAfterExitRewrite,
      ]) {
        const result = requireOk(
          runPreserve2LinearInsertContinuation({
            bytes: artifact.bytes,
            documentId: "configured-acceptance-continuation",
            revision: 0,
            name: "Configured continuation source",
            position: 5,
            base: "C",
          }),
          "configured PRESERVE-2 continuation",
        );
        expect(result.evidence.level).toBe("PRESERVE-2");
        expect(result.evidence.profile).toBe(
          "snapgene-native-history-insert-literal-base-linear-v1",
        );
        expect(result.evidence.retainedEventsPreserved).toBe(true);
        expect(result.evidence.priorSnapshotsPreserved).toBe(true);
        expect(result.evidence.packetObligationsPreserved).toBe(true);
        expect(result.evidence.notesPacketPreserved).toBe(true);
        const sourceEventCount = result.evidence.source.eventIds.length;
        expect(sourceEventCount).toBeGreaterThan(0);
        expect(result.evidence.candidate.eventIds).toHaveLength(sourceEventCount + 1);
        const expectedEventId = `snapgene:native:event:${String(sourceEventCount)}`;
        const expectedStateId = `snapgene:native:state:${String(sourceEventCount)}`;
        expect(result.evidence.newEvent).toMatchObject({
          id: expectedEventId,
          stateId: expectedStateId,
          label: "insert",
          parentEventId: result.evidence.source.currentEventId,
          inputStateId: result.evidence.source.currentStateId,
          operationSummary: { manipulation: "insertAt", val1: "5" },
        });
        const sourceResidues = result.evidence.source.residues;
        expect(result.evidence.newState.residues).toBe(
          `${sourceResidues.slice(0, 5)}C${sourceResidues.slice(5)}`,
        );
        expect(result.evidence.productionBuilderEvidence.referenceAcceptance.accepted).toBe(false);
        expect(result.evidence.internalReadback).toBe("verified");
        expect(result.evidence.referenceAcceptance).toMatchObject({
          accepted: false,
          status: "internal-readback-only",
        });
      }
    },
  );
});
