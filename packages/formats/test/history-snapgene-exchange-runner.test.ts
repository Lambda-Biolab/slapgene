import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { initWasmSync } from "lzma-wasm";

import {
  appendSnapshotEvent,
  createRootHistory,
  EMPTY_DOCUMENT_PROPERTIES,
  moleculeDocumentFromDraft,
  type Feature,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { parseSnapGeneDna } from "../src/snapgene.js";
import { buildControlledNativeHistorySource } from "./history-snapgene-controlled-source.js";
import {
  bindNativeExchangeSource,
  decideNativeHistoryExchange,
  type NativeExchangeSource,
} from "./history-snapgene-exchange.js";
import {
  NO_REFERENCE_APPLICATION,
  documentFingerprint,
  graphCounts,
  graphFingerprint,
  inspectExchangeArtifact,
  officialLevelCContext,
  patchedLevelBContext,
  runtimeTreeSummary,
  snapshotAvailabilitySummary,
  type ExchangeArtifactObservation,
  type ExchangeDifferenceAllowance,
  type ExchangeExpectedWarning,
} from "./history-snapgene-exchange-report.js";
import {
  evaluateExchangeStage,
  runExchangeScenario,
  type ExchangeEarlierDocumentExpectation,
  type ExchangeReferenceSequenceStep,
  type ExchangeStageSpec,
} from "./history-snapgene-exchange-runner.js";
import { emitControlledNativeHistoryCandidate } from "./history-snapgene-positive-emitter.js";
import { writeSnapgeneNativeHistoryDna } from "./history-snapgene-writer.js";

initWasmSync();

const D4_SUMMARY = { manipulation: "insertAt", val1: "10" } as const;
const D5_SUMMARY = { manipulation: "insertAt", val1: "5" } as const;

const EXPECTED_NATIVE_WARNINGS: readonly ExchangeExpectedWarning[] = Object.freeze([
  {
    code: "codec.dna.history-not-imported",
    path: "$.history",
    reason: "the flat .dna parser reports retained History packets while metadata stays opaque",
  },
  {
    code: "codec.history.native-revision-derived",
    path: "$.history.tree",
    reason: "multi-node native History derives ancestor revisions from tree depth",
  },
]);

const PATCHED_CONTEXT = patchedLevelBContext();
const OFFICIAL_CONTEXT = officialLevelCContext();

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

function inspect(
  bytes: Uint8Array,
  role: string,
  source: NativeExchangeSource,
): ExchangeArtifactObservation {
  return inspectWithRevision(
    bytes,
    role,
    source.document.documentId,
    source.document.revision,
    source.document.name,
  );
}

function inspectWithRevision(
  bytes: Uint8Array,
  role: string,
  documentId: string,
  revision: number,
  name: string,
): ExchangeArtifactObservation {
  return inspectExchangeArtifact(bytes, {
    role,
    documentId,
    revision,
    name,
    requireHistory: true,
  });
}

function bindBytes(
  bytes: Uint8Array,
  source: NativeExchangeSource,
  label: string,
): {
  readonly source: NativeExchangeSource;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
} {
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: source.document.documentId,
      revision: source.document.revision + 1,
      name: source.document.name,
    }),
    `${label} parse`,
  );
  const history = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(document), `${label} decode`),
    `${label} expected History`,
  );
  return {
    source: bindNativeExchangeSource(bytes, document, history),
    document,
    history,
  };
}

function replaceDocumentAndCurrentState(
  observation: ExchangeArtifactObservation,
  nextDocument: MoleculeDocument,
): ExchangeArtifactObservation {
  const history = observation.history;
  if (history === null) throw new Error("observation has no History");
  const nextHistory: HistoryGraph = {
    ...history,
    states: history.states.map((state) =>
      state.kind === "snapshot" &&
      state.availability === "available" &&
      state.stateId === history.currentStateId
        ? { ...state, document: nextDocument }
        : state,
    ),
  };
  return rebuildObservation(observation, nextDocument, nextHistory);
}

function replaceHistory(
  observation: ExchangeArtifactObservation,
  mutate: (history: HistoryGraph) => HistoryGraph,
): ExchangeArtifactObservation {
  if (observation.history === null || observation.document === null) {
    throw new Error("observation has no History");
  }
  return rebuildObservation(observation, observation.document, mutate(observation.history));
}

function rebuildObservation(
  observation: ExchangeArtifactObservation,
  document: MoleculeDocument,
  history: HistoryGraph,
): ExchangeArtifactObservation {
  return {
    ...observation,
    document,
    documentFingerprint: documentFingerprint(document),
    history,
    historyFingerprint: graphFingerprint(history),
    counts: graphCounts(history),
    runtimeTree: runtimeTreeSummary(history, observation.runtimeRevision),
    snapshotAvailability: snapshotAvailabilitySummary(history),
  };
}

function metadataDescriptionChanged(document: MoleculeDocument): MoleculeDocument {
  const properties = document.metadata["properties"];
  if (typeof properties !== "object" || properties === null || Array.isArray(properties)) {
    throw new Error("document has no properties metadata object");
  }
  return {
    ...document,
    metadata: {
      ...document.metadata,
      properties: {
        ...(properties as Record<string, unknown>),
        description: "Deliberately changed metadata",
      },
    },
  };
}

function snapgeneMetadataChanged(document: MoleculeDocument): MoleculeDocument {
  const snapgene = document.metadata["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) {
    throw new Error("document has no snapgene metadata object");
  }
  const record = snapgene as Record<string, unknown>;
  const blockOrder = Array.isArray(record["blockOrder"]) ? record["blockOrder"] : [];
  return {
    ...document,
    metadata: {
      ...document.metadata,
      snapgene: {
        ...record,
        blockOrder: [
          ...blockOrder,
          { role: "raw", type: 0x23, label: "negative-regression", payloadBase64: "AA==" },
        ],
        snapshotProvenance: {
          ...(isRecord(record["snapshotProvenance"]) ? record["snapshotProvenance"] : {}),
          cookie: { fileType: "deliberately changed provenance" },
        },
      },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutHistory(observation: ExchangeArtifactObservation): ExchangeArtifactObservation {
  return {
    ...observation,
    history: null,
    historyFingerprint: null,
    counts: null,
    runtimeTree: null,
    snapshotAvailability: null,
  };
}

function withExtraBranch(
  observation: ExchangeArtifactObservation,
  headEventId: string,
): ExchangeArtifactObservation {
  const history = requireValue(observation.history, "observation History");
  return rebuildObservation(
    observation,
    requireValue(observation.document, "observation document"),
    {
      ...history,
      branches: [
        ...history.branches,
        { id: "branch:negative-retained", name: "Negative retained", headEventId, createdAt: null },
      ],
    },
  );
}

function withoutPrimer(document: MoleculeDocument): MoleculeDocument {
  if (document.primers.length === 0) throw new Error("setup: expected a primer to remove");
  return { ...document, primers: document.primers.slice(0, -1) };
}

function makeDocument(
  name: string,
  residues: string,
  revision: number,
  primer: Primer | null,
): MoleculeDocument {
  const feature: Feature = {
    id: "feature:primer-loss",
    name: "Primer loss feature",
    type: "misc_feature",
    strand: "forward",
    location: { kind: "single", segments: [{ start: 0, end: 4 }] },
    color: "#334455",
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
  const draft = moleculeDocumentFromDraft({
    documentId: "primer-loss-document",
    name,
    molecule: "dna",
    topology: "linear",
    residues,
    features: [feature],
    primers: primer === null ? [] : [primer],
    metadata: {
      properties: { ...EMPTY_DOCUMENT_PROPERTIES, description: "primer loss source" },
    },
  });
  return { ...draft, revision };
}

function makePrimer(): Primer {
  return {
    id: "primer:primer-loss",
    name: "Primer loss primer",
    sequence: "GATCCGTA",
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function buildTwoStateBytes(withPrimer: boolean): Uint8Array {
  let counter = 0;
  const clock = {
    nextId: (prefix: string): string => {
      counter += 1;
      return `${prefix}:primer-loss:${String(counter)}`;
    },
  };
  const primer = withPrimer ? makePrimer() : null;
  const parent = makeDocument("Primer loss parent", "GATCCGTA", 0, primer);
  const current = makeDocument("Primer loss current", "GATCCGTAGATCTAGC", 1, primer);
  const root = createRootHistory(parent, clock);
  const relabeled: HistoryGraph = {
    ...root,
    events: root.events.map((event) => ({
      ...event,
      operation: { ...event.operation, label: parent.name },
    })),
  };
  const history = appendSnapshotEvent(relabeled, {
    inputDocument: parent,
    outputDocument: current,
    label: "newFileFromSelection",
    parameters: {},
    clock,
  });
  return requireOk(writeSnapgeneNativeHistoryDna(current, history), "write primer-loss source");
}

function baseSourceAndObservation(): {
  readonly native: NativeExchangeSource;
  readonly observation: ExchangeArtifactObservation;
} {
  const native = buildControlledNativeHistorySource();
  return { native, observation: inspect(native.bytes, "source", native) };
}

function emittedCandidate(
  source: NativeExchangeSource,
  variant: "d1-empty-summary" | "d3-replace-operation-info" | "d4-insert-at-10" | "d5-insert-at-5",
  role: string,
): {
  readonly bytes: Uint8Array;
  readonly bound: ReturnType<typeof bindBytes>;
  readonly observation: ExchangeArtifactObservation;
} {
  const bytes = requireOk(emitControlledNativeHistoryCandidate(source, variant), `emit ${variant}`);
  const bound = bindBytes(bytes, source, variant);
  return {
    bytes,
    bound,
    observation: inspect(bytes, role, bound.source),
  };
}

function stageSpec(
  stage: ExchangeStageSpec["stage"],
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation | null,
  extras: Partial<ExchangeStageSpec> = {},
): ExchangeStageSpec {
  return {
    stage,
    context: PATCHED_CONTEXT,
    source,
    output,
    expectedWarnings: EXPECTED_NATIVE_WARNINGS,
    ...extras,
  };
}

function allowance(
  kind: ExchangeDifferenceAllowance["kind"],
  paths: readonly string[],
): ExchangeDifferenceAllowance {
  return {
    kind,
    paths,
    description: "declared comparison allowance",
    evidence: "regression fixture",
  };
}

function expectFailedCheck(result: ReturnType<typeof evaluateExchangeStage>, idPart: string): void {
  expect(
    result.checks.some((check) => check.id.includes(idPart) && check.status === "FAIL"),
    `expected a failing check containing ${idPart}`,
  ).toBe(true);
}

describe("X0-X8 exchange scenario framework", () => {
  it("runs a full passing X0-X8 chain and records all required evidence fields", () => {
    const master = baseSourceAndObservation();
    const masterObs = master.observation;
    expect(masterObs.warnings.map((entry) => entry.code)).toContain(
      "codec.history.native-revision-derived",
    );

    const preserved = decideNativeHistoryExchange({
      source: master.native,
      candidate: { document: master.native.document, history: master.native.history },
    });
    expect(preserved.outcome).toBe("unchanged-preservation");
    if (preserved.outcome !== "unchanged-preservation") return;
    expect(preserved.bytes).toBe(master.native.bytes);
    const preservedObs = inspect(preserved.bytes, "preserved", master.native);
    const reopenedObs = inspect(master.native.bytes.slice(), "reopened", master.native);

    const d4 = emittedCandidate(master.native, "d4-insert-at-10", "d4-candidate");
    const d4Obs = d4.observation;
    const d4Source = d4.bound.source;
    const d4Bytes = d4.bytes;
    const independentObs = inspect(d4Bytes.slice(), "independent-inspection", d4Source);

    const referenceSteps: readonly ExchangeReferenceSequenceStep[] = [
      { role: "immediate-save", observation: inspect(d4Bytes.slice(), "ref-save", d4Source) },
      {
        role: "immediate-copy",
        observation: inspect(d4Bytes.slice(), "ref-copy", d4Source),
        requireByteIdentity: true,
      },
      { role: "cold-close", observation: inspect(d4Bytes.slice(), "ref-cold-close", d4Source) },
      {
        role: "fresh-reopen",
        observation: inspect(d4Bytes.slice(), "ref-fresh", d4Source),
        requireByteIdentity: true,
      },
    ];
    const coldCloseObs = referenceSteps[2]?.observation;
    if (coldCloseObs === undefined) throw new Error("missing cold-close observation");
    const reimportObs = inspect(d4Bytes.slice(), "reimport", d4Source);

    const d5 = emittedCandidate(d4Source, "d5-insert-at-5", "d5-candidate");
    const d5Obs = d5.observation;
    const d5Source = d5.bound.source;
    const verifiedObs = inspect(d5.bytes.slice(), "x7-verification", d5Source);
    const x7ReopenObs = inspect(d5.bytes.slice(), "x7-reopen", d5Source);

    const stages: readonly ExchangeStageSpec[] = [
      stageSpec("X0", masterObs, masterObs, { dependsOn: [] }),
      stageSpec("X1", masterObs, preservedObs, {
        reopen: reopenedObs,
        dependsOn: ["X0"],
      }),
      stageSpec("X2", d4Obs, independentObs, { dependsOn: ["X1"] }),
      stageSpec("X3", masterObs, d4Obs, {
        expectedExtension: {
          addedEvents: 1,
          addedStates: 1,
          expectedOperationLabel: "insert",
          expectedInputSummary: D4_SUMMARY,
        },
        dependsOn: ["X2"],
      }),
      stageSpec("X4", d4Obs, coldCloseObs, {
        referenceSequence: referenceSteps,
        dependsOn: ["X3"],
      }),
      stageSpec("X5", coldCloseObs, reimportObs, {
        expectedPredecessor: { sha256: coldCloseObs.digest.sha256, label: "X4 returned bytes" },
        requireLineageSourceMatch: true,
        lineageBaseline: masterObs,
        dependsOn: ["X4"],
      }),
      stageSpec("X6", reimportObs, d5Obs, {
        expectedExtension: {
          addedEvents: 1,
          addedStates: 1,
          expectedOperationLabel: "insert",
          expectedInputSummary: D5_SUMMARY,
        },
        lineageBaseline: masterObs,
        dependsOn: ["X5"],
      }),
      stageSpec("X7", d5Obs, verifiedObs, {
        reopen: x7ReopenObs,
        dependsOn: ["X6"],
      }),
      stageSpec("X8", verifiedObs, verifiedObs, {
        earlierDocuments: earlierDocumentsFor(d5Obs, masterObs, d4Obs),
        dependsOn: ["X7"],
      }),
    ];

    const report = runExchangeScenario({
      context: PATCHED_CONTEXT,
      stages,
      lineageBaseline: masterObs,
    });
    expect(report.results.map((result) => [result.stage, result.status])).toEqual([
      ["X0", "PASS"],
      ["X1", "PASS"],
      ["X2", "PASS"],
      ["X3", "PASS"],
      ["X4", "PASS"],
      ["X5", "PASS"],
      ["X6", "PASS"],
      ["X7", "PASS"],
      ["X8", "PASS"],
    ]);
    expect(report.status).toBe("PASS");
    verifyRequiredResultFields(report.results);
    const x3 = requireValue(
      report.results.find((result) => result.stage === "X3"),
      "X3 result",
    );
    expect(x3.acceptedChanges.some((entry) => entry.kind === "intended-extension")).toBe(true);
    expect(
      x3.normalizations.some((entry) => entry.path.includes("metadata.snapgene.blockOrder")),
    ).toBe(true);
    expect(x3.informationLoss).toEqual([]);
    expect(x3.eventRelationshipCounts.output?.events).toBe(3);
    const x6 = requireValue(
      report.results.find((result) => result.stage === "X6"),
      "X6 result",
    );
    expect(x6.eventRelationshipCounts.output?.events).toBe(4);
    expect(x6.snapshotAvailability.output?.availableCount).toBe(4);
    const x4 = requireValue(
      report.results.find((result) => result.stage === "X4"),
      "X4 result",
    );
    expect(x4.reopen.performed).toBe(true);
    expect(x4.reopen.status).toBe("PASS");
    expect(x4.reopen.digestMatched).toBe(true);
    expect(report.unverifiedFields).toContain("official-reference-build");
  });
});

function earlierDocumentsFor(
  finalObservation: ExchangeArtifactObservation,
  masterObs: ExchangeArtifactObservation,
  d4Obs: ExchangeArtifactObservation,
): readonly ExchangeEarlierDocumentExpectation[] {
  const finalHistory = requireValue(finalObservation.history, "final History");
  const masterHistory = requireValue(masterObs.history, "master History");
  const d4History = requireValue(d4Obs.history, "D4 History");
  const masterRootState = requireValue(
    masterHistory.states.find(
      (state): state is Extract<HistoryState, { kind: "snapshot"; availability: "available" }> =>
        state.kind === "snapshot" &&
        state.availability === "available" &&
        state.stateId === masterHistory.currentStateId,
    ),
    "master current snapshot",
  );
  return [
    {
      label: "master current",
      stateId: masterHistory.currentStateId,
      expected: masterRootState.document,
    },
    {
      label: "master state zero retained",
      stateId:
        finalHistory.states.find((state) => state.stateId === "snapgene:native:state:0")?.stateId ??
        "snapgene:native:state:0",
      expected: requireValue(
        masterHistory.states.find(
          (
            state,
          ): state is Extract<HistoryState, { kind: "snapshot"; availability: "available" }> =>
            state.kind === "snapshot" &&
            state.availability === "available" &&
            state.stateId === "snapgene:native:state:0",
        ),
        "master root snapshot",
      ).document,
    },
    {
      label: "D4 current retained",
      stateId: d4History.currentStateId,
      expected: d4Obs,
    },
  ];
}

function verifyRequiredResultFields(
  results: readonly ReturnType<typeof evaluateExchangeStage>[],
): void {
  for (const result of results) {
    expect(result.sourceDigest).not.toBeNull();
    expect(result.outputDigest).not.toBeNull();
    expect(result.runtimeRevision.source).not.toBeNull();
    expect(result.runtimeRevision.output).not.toBeNull();
    expect(result.runtimeTree.source).not.toBeNull();
    expect(result.runtimeTree.output).not.toBeNull();
    expect(result.referenceApplication.application).toBe("SnapGene");
    expect(result.referenceApplication.registration).toBe("patched-unregistered");
    expect(result.environment.platform).toBe(process.platform);
    expect(result.evidenceLevel).toBe("B");
    expect(result.officialVerified).toBe(false);
    expect(result.inputLineage.length).toBeGreaterThan(0);
    expect(result.nativeRecordInventory.source?.recordCount).toBeGreaterThan(0);
    expect(result.nativeRecordInventory.output?.recordCount).toBeGreaterThan(0);
    expect(result.eventRelationshipCounts.output?.events).toBeGreaterThan(0);
    expect(result.snapshotAvailability.output?.availableCount).toBeGreaterThan(0);
    expect(result.currentComparison.status).not.toBe("NOT_AVAILABLE");
    expect(result.historicalComparison.status).not.toBe("NOT_AVAILABLE");
    expect(result.warnings.unexpected).toEqual([]);
    expect(Array.isArray(result.normalizations)).toBe(true);
    expect(result.informationLoss).toEqual([]);
    expect(result.status).toBe("PASS");
    expect(result.unverifiedFields).toContain("official-reference-build");
  }
}

describe("preserved D1/D3/D4/D5 supported extension scopes", () => {
  it("keeps D1, D3, D4 and D5 extension stages passing with retained prefix and graph counts", () => {
    const base = baseSourceAndObservation();
    const variants = [
      { variant: "d1-empty-summary" as const, label: "replace", summary: {} },
      {
        variant: "d3-replace-operation-info" as const,
        label: "replace",
        summary: { manipulation: "replace", val1: "7", val2: "7" },
      },
      { variant: "d4-insert-at-10" as const, label: "insert", summary: D4_SUMMARY },
    ];
    for (const entry of variants) {
      const candidate = emittedCandidate(base.native, entry.variant, entry.variant);
      const result = evaluateExchangeStage(
        stageSpec("X3", base.observation, candidate.observation, {
          expectedExtension: {
            addedEvents: 1,
            addedStates: 1,
            expectedOperationLabel: entry.label,
            expectedInputSummary: entry.summary,
            expectedResidues: requireValue(candidate.bound.document, "candidate document").residues,
          },
        }),
      );
      expect(result.status, entry.variant).toBe("PASS");
      expect(result.eventRelationshipCounts.output?.events, entry.variant).toBe(3);
      expect(
        result.nativeRecordInventory.output?.records.filter((record) => record.type === 0x0b),
      ).toHaveLength(2);
    }
    const d4 = emittedCandidate(base.native, "d4-insert-at-10", "d4");
    const d5 = emittedCandidate(d4.bound.source, "d5-insert-at-5", "d5");
    const d5Result = evaluateExchangeStage(
      stageSpec("X6", d4.observation, d5.observation, {
        expectedExtension: {
          addedEvents: 1,
          addedStates: 1,
          expectedOperationLabel: "insert",
          expectedInputSummary: D5_SUMMARY,
          expectedResidues: requireValue(d5.bound.document, "D5 document").residues,
        },
      }),
    );
    expect(d5Result.status).toBe("PASS");
    expect(d5Result.eventRelationshipCounts.output?.events).toBe(4);
    expect(d5Result.snapshotAvailability.output?.availableCount).toBe(4);
  });
});

describe("deliberate software-level evidence failure detection", () => {
  it("fails on a lost record and reports information loss", () => {
    const base = baseSourceAndObservation();
    const mutated = replaceDocumentAndCurrentState(
      base.observation,
      withoutPrimer(requireValue(base.observation.document, "document")),
    );
    const result = evaluateExchangeStage(stageSpec("X2", base.observation, mutated));
    expect(result.status).toBe("FAIL");
    expect(result.informationLoss.some((entry) => entry.path.includes(".primers"))).toBe(true);
    expect(result.currentComparison.status).toBe("DIFFERENT");
    expect(
      result.checks.some((check) => check.id === "preservation" && check.status === "FAIL"),
    ).toBe(true);
  });

  it("fails when the retained native History graph is dropped with unchanged bytes", () => {
    const base = baseSourceAndObservation();
    const dropped = withoutHistory(base.observation);
    const result = evaluateExchangeStage(stageSpec("X2", base.observation, dropped));
    expect(result.status).toBe("FAIL");
    expect(result.historicalComparison.status).toBe("DIFFERENT");
    expect(result.informationLoss.some((entry) => entry.path === "history")).toBe(true);
    expect(
      result.checks.some((check) => check.id === "preservation" && check.status === "FAIL"),
    ).toBe(true);
  });

  it("fails on snapgene block-order and snapshot-provenance metadata changes", () => {
    const base = baseSourceAndObservation();
    const changed = replaceDocumentAndCurrentState(
      base.observation,
      snapgeneMetadataChanged(requireValue(base.observation.document, "document")),
    );
    const result = evaluateExchangeStage(stageSpec("X2", base.observation, changed));
    expect(result.status).toBe("FAIL");
    expect(
      result.discrepancies.some((entry) =>
        entry.path.startsWith("current.document.metadata.snapgene.blockOrder"),
      ),
    ).toBe(true);
    expect(
      result.discrepancies.some(
        (entry) => entry.path === "current.document.metadata.snapgene.snapshotProvenance",
      ),
    ).toBe(true);
  });

  it("fails on broken event/state links and current-snapshot association", () => {
    const base = baseSourceAndObservation();
    const broken = replaceHistory(base.observation, (history) => {
      const firstWithChildren = history.events.find((event) => event.children.length > 0);
      if (firstWithChildren === undefined) throw new Error("setup: no linked event");
      return {
        ...history,
        events: history.events.map((event) =>
          event.id === firstWithChildren.id
            ? { ...event, children: event.children.slice(1) }
            : event,
        ),
      };
    });
    const result = evaluateExchangeStage(stageSpec("X2", base.observation, broken));
    expect(result.status).toBe("FAIL");
    expectFailedCheck(result, "history-links");
    expect(result.differences.length).toBeGreaterThan(0);
    expect(result.differences.some((entry) => entry.path.includes(".children"))).toBe(true);
  });

  it("fails on changed metadata unless the exact field is explicitly normalized", () => {
    const base = baseSourceAndObservation();
    const changed = replaceDocumentAndCurrentState(
      base.observation,
      metadataDescriptionChanged(requireValue(base.observation.document, "document")),
    );
    const failed = evaluateExchangeStage(stageSpec("X2", base.observation, changed));
    expect(failed.status).toBe("FAIL");
    expect(
      failed.discrepancies.some(
        (entry) =>
          entry.path === "current.document.metadata.properties.description" &&
          entry.classification === "UNEXPECTED",
      ),
    ).toBe(true);
    const history = requireValue(changed.history, "changed history");
    const normalized = evaluateExchangeStage(
      stageSpec("X2", base.observation, changed, {
        allowedDifferences: [
          allowance("reference-normalized-identifier", [
            "current.document.metadata.properties.description",
            `history.states[id:${history.currentStateId}].document.metadata.properties.description`,
          ]),
        ],
      }),
    );
    expect(normalized.status).toBe("PASS");
    expect(normalized.normalizations.length).toBe(2);
    expect(normalized.currentComparison.status).toBe("NORMALIZED");
    expect(normalized.historicalComparison.status).toBe("NORMALIZED");
  });

  it("fails on a missing historical association and on a newly unavailable snapshot", () => {
    const base = baseSourceAndObservation();
    const missingState = replaceHistory(base.observation, (history) => {
      const rootStateId = "snapgene:native:state:0";
      return {
        ...history,
        states: history.states.filter((state) => state.stateId !== rootStateId),
      };
    });
    const missingResult = evaluateExchangeStage(stageSpec("X2", base.observation, missingState));
    expect(missingResult.status).toBe("FAIL");
    expect(
      missingResult.informationLoss.some((entry) => entry.path.includes("history.states")),
    ).toBe(true);
    expect(missingResult.historicalComparison.status).toBe("DIFFERENT");

    const unavailable = replaceHistory(base.observation, (history) => ({
      ...history,
      states: history.states.map((state) => {
        if (state.stateId !== "snapgene:native:state:0") return state;
        if (state.kind !== "snapshot" || state.availability !== "available") return state;
        return {
          kind: "snapshot" as const,
          availability: "unavailable" as const,
          stateId: state.stateId,
          sourceId: state.sourceId,
          documentId: state.documentId,
          revision: state.revision,
          reason: "deliberately unavailable in negative regression",
        };
      }),
    }));
    const unavailableResult = evaluateExchangeStage(stageSpec("X2", base.observation, unavailable));
    expect(unavailableResult.status).toBe("FAIL");
    expect(
      unavailableResult.informationLoss.some((entry) => entry.path.endsWith(".availability")),
    ).toBe(true);
    expect(unavailableResult.historicalComparison.status).toBe("DIFFERENT");
  });

  it("fails an extension that changes a non-current branch head", () => {
    const base = baseSourceAndObservation();
    const d4 = emittedCandidate(base.native, "d4-insert-at-10", "d4");
    const source = withExtraBranch(base.observation, "snapgene:native:event:0");
    const output = withExtraBranch(d4.observation, "snapgene:native:event:1");
    const result = evaluateExchangeStage(
      stageSpec("X3", source, output, {
        expectedExtension: {
          addedEvents: 1,
          addedStates: 1,
          expectedOperationLabel: "insert",
          expectedInputSummary: D4_SUMMARY,
        },
      }),
    );
    expect(result.status).toBe("FAIL");
    expect(
      result.discrepancies.some(
        (entry) => entry.path === "history.branches[id:branch:negative-retained].headEventId",
      ),
    ).toBe(true);
  });

  it("fails on a stale or wrong predecessor digest and on a mismatched lineage source", () => {
    const base = baseSourceAndObservation();
    const d4 = emittedCandidate(base.native, "d4-insert-at-10", "d4");
    const returned = inspect(d4.bytes.slice(), "returned", d4.bound.source);
    const stale = evaluateExchangeStage(
      stageSpec("X5", returned, returned, {
        expectedPredecessor: {
          sha256: base.observation.digest.sha256,
          label: "wrong D1 master instead of actual returned bytes",
        },
      }),
    );
    expect(stale.status).toBe("FAIL");
    expect(
      stale.checks.some(
        (check) =>
          check.id === "predecessor" &&
          check.status === "FAIL" &&
          check.detail.includes("stale or wrong predecessor"),
      ),
    ).toBe(true);
    const lineageMismatch = evaluateExchangeStage(
      stageSpec("X5", returned, returned, {
        requireLineageSourceMatch: true,
        lineage: [
          {
            role: "prior",
            stage: "X3",
            digest: base.observation.digest,
            documentFingerprint: base.observation.documentFingerprint,
            historyFingerprint: base.observation.historyFingerprint,
            revision: base.observation.runtimeRevision,
          },
        ],
      }),
    );
    expect(lineageMismatch.status).toBe("FAIL");
    expect(
      lineageMismatch.checks.some(
        (check) => check.id === "lineage-source" && check.status === "FAIL",
      ),
    ).toBe(true);
  });

  it("records X4 reference normalizations and fails an undeclared reference metadata change", () => {
    const base = baseSourceAndObservation();
    const normalized = replaceDocumentAndCurrentState(
      base.observation,
      metadataDescriptionChanged(requireValue(base.observation.document, "document")),
    );
    const freshReopen = replaceDocumentAndCurrentState(
      inspect(base.observation.bytes.slice(), "reference-reopen", base.native),
      metadataDescriptionChanged(requireValue(base.observation.document, "document")),
    );
    const history = requireValue(normalized.history, "normalized history");
    const steps: readonly ExchangeReferenceSequenceStep[] = [
      { role: "immediate-save", observation: normalized },
      { role: "cold-close", observation: normalized },
      { role: "fresh-reopen", observation: freshReopen },
    ];
    const undeclared = evaluateExchangeStage(
      stageSpec("X4", base.observation, normalized, { referenceSequence: steps }),
    );
    expect(undeclared.status).toBe("FAIL");
    expect(
      undeclared.discrepancies.some(
        (entry) => entry.path === "current.document.metadata.properties.description",
      ),
    ).toBe(true);
    const declared = evaluateExchangeStage(
      stageSpec("X4", base.observation, normalized, {
        referenceSequence: steps,
        allowedDifferences: [
          allowance("reference-normalized-identifier", [
            "current.document.metadata.properties.description",
            `history.states[id:${history.currentStateId}].document.metadata.properties.description`,
          ]),
        ],
      }),
    );
    expect(declared.status).toBe("PASS");
    expect(declared.normalizations.length).toBeGreaterThan(0);
    expect(declared.reopen.status).toBe("PASS");
    expect(declared.currentComparison.status).toBe("NORMALIZED");
  });

  it("fails on unexpected warnings and passes once the warning is explicitly expected", () => {
    const base = baseSourceAndObservation();
    const d4 = emittedCandidate(base.native, "d4-insert-at-10", "d4");
    const unexpected = evaluateExchangeStage(
      stageSpec("X2", d4.observation, d4.observation, { expectedWarnings: [] }),
    );
    expect(unexpected.status).toBe("FAIL");
    expect(
      unexpected.warnings.unexpected.some(
        (entry) => entry.diagnostic.code === "codec.history.native-revision-derived",
      ),
    ).toBe(true);
    const expected = evaluateExchangeStage(stageSpec("X2", d4.observation, d4.observation));
    expect(expected.status).toBe("PASS");
    expect(expected.warnings.unexpected).toEqual([]);
  });

  it("keeps D5b-like zero-primer loss as a prior preservation failure, not success", () => {
    const originNativeBytes = buildTwoStateBytes(true);
    const returnedNativeBytes = buildTwoStateBytes(false);
    const originObs = inspectWithRevision(
      originNativeBytes,
      "origin",
      "primer-loss-document",
      1,
      "Primer loss current",
    );
    const returnedObs = inspectWithRevision(
      returnedNativeBytes,
      "returned",
      "primer-loss-document",
      1,
      "Primer loss current",
    );
    expect(originObs.document?.primers).toHaveLength(1);
    expect(returnedObs.document?.primers).toHaveLength(0);
    const reimportObs = inspectWithRevision(
      returnedNativeBytes.slice(),
      "reimport",
      "primer-loss-document",
      1,
      "Primer loss current",
    );
    const result = evaluateExchangeStage(
      stageSpec("X5", returnedObs, reimportObs, {
        lineageBaseline: originObs,
        expectedPredecessor: {
          sha256: returnedObs.digest.sha256,
          label: "actual zero-primer return",
        },
      }),
    );
    expect(result.status).toBe("FAIL");
    expect(result.informationLoss.length).toBeGreaterThan(0);
    expect(result.informationLoss.some((entry) => entry.origin === "prior")).toBe(true);
    expect(result.informationLoss.some((entry) => entry.path.includes(".primers"))).toBe(true);
    expect(
      result.checks.some((check) => check.id === "preservation" && check.status === "FAIL"),
    ).toBe(true);
    expect(result.currentComparison.status).toBe("DIFFERENT");
  });

  it("fails X8 recovery when an earlier association is missing or an earlier document differs", () => {
    const base = baseSourceAndObservation();
    const d4 = emittedCandidate(base.native, "d4-insert-at-10", "d4");
    const d5 = emittedCandidate(d4.bound.source, "d5-insert-at-5", "d5");
    const missing = evaluateExchangeStage(
      stageSpec("X8", d5.observation, d5.observation, {
        earlierDocuments: [
          {
            label: "missing historical state",
            stateId: "snapgene:native:state:99",
            expected: base.observation,
          },
        ],
      }),
    );
    expect(missing.status).toBe("FAIL");
    expect(missing.informationLoss.some((entry) => entry.path.includes("state:99"))).toBe(true);
    expectFailedCheck(missing, "earlier-document");

    const changedExpected = replaceDocumentAndCurrentState(
      base.observation,
      metadataDescriptionChanged(requireValue(base.observation.document, "document")),
    );
    const mismatched = evaluateExchangeStage(
      stageSpec("X8", d5.observation, d5.observation, {
        earlierDocuments: [
          {
            label: "master current altered",
            stateId: requireValue(base.observation.history, "history").currentStateId,
            expected: changedExpected,
          },
        ],
      }),
    );
    expect(mismatched.status).toBe("FAIL");
    expect(mismatched.historicalComparison.status).toBe("DIFFERENT");
    expectFailedCheck(mismatched, "earlier-document");
  });
});

describe("status and evidence boundaries", () => {
  it("marks unavailable external evidence BLOCKED or NOT_RUN without false failure", () => {
    const base = baseSourceAndObservation();
    const blocked = evaluateExchangeStage(
      stageSpec("X0", base.observation, base.observation, {
        availability: "blocked",
        blockedReason: "authorized reference evidence not configured",
      }),
    );
    expect(blocked.status).toBe("BLOCKED");
    expect(blocked.unverifiedFields).toContain("X0.blocked");
    expect(blocked.discrepancies).toEqual([]);
    const notRun = evaluateExchangeStage(
      stageSpec("X2", base.observation, base.observation, {
        availability: "not-run",
        notRunReason: "stage not requested",
      }),
    );
    expect(notRun.status).toBe("NOT_RUN");
    expect(notRun.unverifiedFields).toContain("X2.not-run");
    const missing = evaluateExchangeStage(
      stageSpec("X1", base.observation, base.observation, { reopen: null }),
    );
    expect(missing.status).toBe("BLOCKED");
    expect(missing.unverifiedFields).toContain("X1.fresh-reopen");
    const missingOutput = evaluateExchangeStage(stageSpec("X0", base.observation, null));
    expect(missingOutput.status).toBe("BLOCKED");
    expect(missingOutput.unverifiedFields).toContain("X0.output");
    expect(missingOutput.discrepancies).toEqual([]);
    const noReferenceApp = evaluateExchangeStage(
      stageSpec("X4", base.observation, base.observation, {
        context: { ...PATCHED_CONTEXT, referenceApplication: NO_REFERENCE_APPLICATION },
        reopen: inspect(base.observation.bytes.slice(), "reopen", base.native),
      }),
    );
    expect(noReferenceApp.status).toBe("BLOCKED");
    expect(
      noReferenceApp.checks.some(
        (check) => check.id === "reference-application" && check.status === "BLOCKED",
      ),
    ).toBe(true);
  });

  it("blocks reference stages with unknown, mismatched or incomplete reference identity", () => {
    const base = baseSourceAndObservation();
    const reopen = inspect(base.observation.bytes.slice(), "reopen", base.native);
    const contexts = [
      {
        label: "unknown registration",
        context: {
          ...PATCHED_CONTEXT,
          referenceApplication: {
            application: "SnapGene",
            version: "8.2.2",
            build: null,
            registration: "unknown" as const,
            label: "SnapGene identity unknown",
          },
        },
      },
      {
        label: "patched registration at Level C",
        context: {
          ...OFFICIAL_CONTEXT,
          referenceApplication: PATCHED_CONTEXT.referenceApplication,
        },
      },
      {
        label: "official registration without a build",
        context: {
          ...OFFICIAL_CONTEXT,
          referenceApplication: { ...OFFICIAL_CONTEXT.referenceApplication, build: null },
        },
      },
    ];
    for (const entry of contexts) {
      const result = evaluateExchangeStage(
        stageSpec("X4", base.observation, base.observation, {
          context: entry.context,
          reopen,
        }),
      );
      expect(result.status, entry.label).toBe("BLOCKED");
      expect(
        result.checks.some(
          (check) => check.id === "reference-application" && check.status === "BLOCKED",
        ),
        entry.label,
      ).toBe(true);
      expect(result.unverifiedFields, entry.label).toContain("X4.reference-application");
    }
  });

  it("marks an empty exchange scenario NOT_RUN rather than PASS", () => {
    const report = runExchangeScenario({ context: PATCHED_CONTEXT, stages: [] });
    expect(report.status).toBe("NOT_RUN");
    expect(report.results).toEqual([]);
    expect(report.unverifiedFields).toContain("scenario.empty");
    expect(report.unverifiedFields).toContain("official-reference-build");
  });

  it("blocks dependent stages when an upstream stage is not PASS and skips missing outputs", () => {
    const base = baseSourceAndObservation();
    const report = runExchangeScenario({
      context: PATCHED_CONTEXT,
      stages: [
        stageSpec("X0", base.observation, null, {
          availability: "not-run",
          notRunReason: "no SnapGene source configured",
        }),
        stageSpec("X1", base.observation, base.observation, {
          reopen: inspect(base.observation.bytes.slice(), "reopen", base.native),
          dependsOn: ["X0"],
        }),
      ],
    });
    expect(report.results.map((result) => result.status)).toEqual(["NOT_RUN", "BLOCKED"]);
    expect(report.results[1]?.statusReasons.some((reason) => reason.includes("upstream X0"))).toBe(
      true,
    );
    expect(report.status).toBe("BLOCKED");
  });

  it("distinguishes patched Level B evidence from official verification", () => {
    const base = baseSourceAndObservation();
    const patchedStage = evaluateExchangeStage(
      stageSpec("X0", base.observation, base.observation, { context: PATCHED_CONTEXT }),
    );
    expect(patchedStage.status).toBe("PASS");
    expect(patchedStage.evidenceLevel).toBe("B");
    expect(patchedStage.referenceApplication.registration).toBe("patched-unregistered");
    expect(patchedStage.officialVerified).toBe(false);
    expect(patchedStage.unverifiedFields).toContain("official-reference-build");

    const officialStage = evaluateExchangeStage(
      stageSpec("X0", base.observation, base.observation, { context: OFFICIAL_CONTEXT }),
    );
    expect(officialStage.status).toBe("PASS");
    expect(officialStage.evidenceLevel).toBe("C");
    expect(officialStage.referenceApplication.registration).toBe("official");
    expect(officialStage.officialVerified).toBe(true);
    expect(officialStage.unverifiedFields).not.toContain("official-reference-build");
    expect(officialStage.unverifiedFields).toContain("production-acceptance");

    const mislabeledPatched = evaluateExchangeStage(
      stageSpec("X0", base.observation, base.observation, {
        context: {
          ...OFFICIAL_CONTEXT,
          referenceApplication: PATCHED_CONTEXT.referenceApplication,
        },
      }),
    );
    expect(mislabeledPatched.officialVerified).toBe(false);
    expect(mislabeledPatched.unverifiedFields).toContain("official-reference-build");
  });

  it("keeps the new test-only modules out of the package entry point", () => {
    const entry = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(entry).not.toContain("history-snapgene-exchange-report");
    expect(entry).not.toContain("history-snapgene-exchange-runner");
    expect(entry).not.toContain("evaluateExchangeStage");
  });
});
