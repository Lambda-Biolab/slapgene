import { createHash } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";
import { initWasmSync } from "lzma-wasm";

import {
  EMPTY_DOCUMENT_PROPERTIES,
  appendSnapshotEvent,
  createRootHistory,
  moleculeDocumentFromDraft,
  validateHistoryGraph,
  type Feature,
  type HistoryGraph,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";

import {
  FIDELITY_CLASSIFICATIONS,
  FIDELITY_STAGES,
  captureFileStage,
  captureInternalStage,
  compareFidelityStages,
  type FidelityClassificationRule,
  type FidelityComparisonResult,
  type FidelityDifference,
  type FidelityStageId,
  type FidelityStageObservation,
} from "./history-snapgene-fidelity.js";
import { writeSnapgeneNativeHistoryDna } from "./history-snapgene-writer.js";

beforeAll(() => {
  initWasmSync();
});

const DOCUMENT_ID = "fidelity-document";
const PARENT_RESIDUES = "GATCCGTAGATCC";
const CURRENT_RESIDUES = "GATCCGTAGATCG";
const PRIVATE_DESCRIPTION = "PRIVATE DESCRIPTION VALUE";
const PRIVATE_PRIORITY = "PRIVATE PRIORITY VALUE";
const PRIVATE_PRIMER_NAME = "PRIVATE PRIMER NAME";
const PRIVATE_PRIMER_SEQUENCE = "GATCCG";
const PRIVATE_METADATA_NUMBER = 918273645;
const CHANGED_PRIVATE_METADATA_NUMBER = 918273646;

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

function feature(id: string, name: string, start = 0, end = 4): Feature {
  return {
    id,
    name,
    type: "misc_feature",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: "#112233",
    qualifiers: [{ key: "note", value: `${name} qualifier` }],
    originNodeId: null,
    metadata: {
      snapgene: {
        recentId: id.replace(/^.*:/u, ""),
        attributes: { custom: `attribute-${id}` },
      },
    },
  };
}

function primer(id: string, name: string, sequence: string): Primer {
  return {
    id,
    name,
    sequence,
    notes: `${name} notes`,
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {
      snapgene: {
        recentId: id.replace(/^.*:/u, ""),
        attributes: { quality: "good" },
      },
    },
  };
}

function documentFor(
  revision: number,
  options: {
    readonly residues?: string;
    readonly description?: string;
    readonly priority?: string;
    readonly primers?: readonly Primer[];
    readonly features?: readonly Feature[];
  } = {},
): MoleculeDocument {
  const draft = moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: revision === 0 ? "Fidelity parent" : "Fidelity current",
    molecule: "dna",
    topology: "linear",
    residues: options.residues ?? (revision === 0 ? PARENT_RESIDUES : CURRENT_RESIDUES),
    features: options.features ?? [feature("feature:alpha", "Alpha feature")],
    primers: options.primers ?? [
      primer("primer:alpha", PRIVATE_PRIMER_NAME, PRIVATE_PRIMER_SEQUENCE),
    ],
    metadata: {
      properties: {
        ...EMPTY_DOCUMENT_PROPERTIES,
        description: options.description ?? PRIVATE_DESCRIPTION,
        comments: "fidelity comment",
        references: [
          {
            title: "Reference title",
            authors: "Reference authors",
            journal: "Reference journal",
            pubmedId: "123456",
          },
        ],
      },
      fidelity: {
        priority: options.priority ?? PRIVATE_PRIORITY,
        sequenceNumber: PRIVATE_METADATA_NUMBER,
        archived: false,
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
      return `${prefix}:fidelity:${String(counter)}`;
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

function cloneDocument(document: MoleculeDocument): MoleculeDocument {
  return JSON.parse(JSON.stringify(document)) as MoleculeDocument;
}

function cloneHistory(history: HistoryGraph): HistoryGraph {
  return JSON.parse(JSON.stringify(history)) as HistoryGraph;
}

function basePair(): {
  readonly parent: MoleculeDocument;
  readonly current: MoleculeDocument;
  readonly history: HistoryGraph;
} {
  const parent = documentFor(0);
  const current = documentFor(1);
  return { parent, current, history: historyFor(parent, current) };
}

function fileDocumentFor(revision: number): MoleculeDocument {
  const draft = moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: revision === 0 ? "Fidelity parent" : "Fidelity current",
    molecule: "dna",
    topology: "linear",
    residues: revision === 0 ? PARENT_RESIDUES : CURRENT_RESIDUES,
    features: [
      {
        id: "feature:alpha",
        name: "Alpha feature",
        type: "misc_feature",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 0, end: 4 }] },
        color: "#112233",
        qualifiers: [],
        originNodeId: null,
        metadata: {},
      },
    ],
    primers: [
      {
        id: "primer:alpha",
        name: PRIVATE_PRIMER_NAME,
        sequence: PRIVATE_PRIMER_SEQUENCE,
        notes: "",
        color: null,
        phosphorylated5Prime: false,
        dateAdded: null,
        metadata: {},
      },
    ],
    metadata: {
      properties: {
        ...EMPTY_DOCUMENT_PROPERTIES,
        description: PRIVATE_DESCRIPTION,
      },
    },
  });
  return { ...draft, revision };
}

function filePair(): {
  readonly current: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly bytes: Uint8Array;
} {
  const parent = fileDocumentFor(0);
  const current = fileDocumentFor(1);
  const history = historyFor(parent, current);
  const bytes = requireOk(
    writeSnapgeneNativeHistoryDna(current, history),
    "write fidelity fixture",
  );
  return { current, history, bytes };
}

function internal(
  stage: FidelityStageId,
  document: MoleculeDocument,
  history: HistoryGraph | null,
  outcome?: FidelityStageObservation["outcome"],
): FidelityStageObservation {
  return captureInternalStage(stage, document, history, outcome === undefined ? {} : { outcome });
}

function changedMetadataDocument(current: MoleculeDocument): MoleculeDocument {
  const changed = cloneDocument(current);
  const properties = changed.metadata["properties"] as Record<string, unknown>;
  properties["description"] = "Changed description";
  const primer = changed.primers[0];
  if (primer === undefined) throw new Error("expected primer");
  const snapgene = primer.metadata["snapgene"] as Record<string, unknown>;
  const attributes = snapgene["attributes"] as Record<string, unknown>;
  attributes["quality"] = "changed";
  const fidelity = changed.metadata["fidelity"] as Record<string, unknown>;
  fidelity["sequenceNumber"] = CHANGED_PRIVATE_METADATA_NUMBER;
  fidelity["archived"] = true;
  return changed;
}

function changedHistoricalMetadata(history: HistoryGraph): HistoryGraph {
  const changed = cloneHistory(history);
  const state = changed.states.find(
    (candidate) => candidate.kind === "snapshot" && candidate.availability === "available",
  );
  if (state === undefined || state.kind !== "snapshot" || state.availability !== "available") {
    throw new Error("expected available snapshot state");
  }
  const properties = state.document.metadata["properties"] as Record<string, unknown>;
  properties["description"] = "Changed historical description";
  return changed;
}

function differenceAt(
  differences: readonly { readonly path: string; readonly kind: string; readonly change: string }[],
  path: string,
  kind: string,
  change: string,
): boolean {
  return differences.some(
    (difference) =>
      difference.path === path && difference.kind === kind && difference.change === change,
  );
}

function differenceByPath(result: FidelityComparisonResult, path: string): FidelityDifference {
  const difference = result.current.find((entry) => entry.path === path);
  if (difference === undefined) throw new Error(`missing difference at ${path}`);
  return difference;
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("S0-S8 document fidelity harness", () => {
  it("declares every stage and classification exactly once in the contract order", () => {
    expect(FIDELITY_STAGES.map((stage) => stage.id)).toEqual([
      "S0",
      "S1",
      "S2",
      "S3",
      "S4",
      "S5",
      "S6",
      "S7",
      "S8",
    ]);
    expect(FIDELITY_STAGES.map((stage) => stage.name)).toEqual([
      "original immutable source",
      "OpenGene file-only import",
      "internal document and History representation",
      "experimental emitted file",
      "reference application initial observation",
      "immediate Save As",
      "cold close",
      "fresh-process reopen",
      "OpenGene file-only reimport",
    ]);
    expect([...FIDELITY_CLASSIFICATIONS]).toEqual([
      "EXACT",
      "EQUIVALENT_NORMALIZATION",
      "REFERENCE_GENERATED",
      "SOURCE_INVALID_OR_INCOMPATIBLE",
      "SLAPGENE_IMPORT_LOSS",
      "SLAPGENE_SERIALIZATION_LOSS",
      "REFERENCE_REJECTION",
      "UNKNOWN",
    ]);
  });

  it("captures a file into current document and historical snapshots separately and compares exact stages", () => {
    const { current, bytes } = filePair();
    const options = {
      documentId: DOCUMENT_ID,
      revision: current.revision,
      name: current.name,
    };
    const first = captureFileStage("S0", bytes, options);
    const second = captureFileStage("S1", bytes, options);
    expect(first.origin).toBe("file");
    expect(first.artifact.bytesSha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(first.artifact.byteLength).toBe(bytes.byteLength);
    expect(first.outcome).toBe("observed");
    expect(first.document).not.toBeNull();
    expect(first.history).not.toBeNull();
    expect(first.document?.primers).toHaveLength(1);
    expect(first.history?.events).toHaveLength(2);
    expect(first.diagnostics.some((entry) => entry.severity === "error")).toBe(false);

    const compared = compareFidelityStages(first, second);
    expect(compared.exact).toBe(true);
    expect(compared.classification).toBe("EXACT");
    expect(compared.differences).toEqual([]);
    expect(compared.artifacts.byteIdentical).toBe(true);
    expect(compared.compared.current).toBeGreaterThan(0);
    expect(compared.compared.historical).toBeGreaterThan(0);
    expect(compared.compared.history).toBeGreaterThan(0);
    expect(compared.compared.records).toBeGreaterThan(0);
    expect(compared.compared.references).toBeGreaterThan(0);
    expect(compared.compared.metadata).toBeGreaterThan(0);
  });

  it("compares every S0-S8 stage transition without treating parse success as field equivalence", () => {
    const { current, bytes } = filePair();
    const options = {
      documentId: DOCUMENT_ID,
      revision: current.revision,
      name: current.name,
    };
    const stages = new Map<FidelityStageId, FidelityStageObservation>();
    stages.set("S0", captureFileStage("S0", bytes, options));
    stages.set("S1", captureFileStage("S1", bytes, options));
    const importedDocument = requireValue(stages.get("S1")?.document, "S1 document");
    const importedHistory = requireValue(stages.get("S1")?.history, "S1 history");
    for (const stage of ["S2", "S4", "S5", "S6", "S7"] as const) {
      stages.set(stage, internal(stage, importedDocument, importedHistory));
    }
    for (const stage of ["S3", "S8"] as const) {
      stages.set(stage, captureFileStage(stage, bytes, options));
    }
    const ids = FIDELITY_STAGES.map((stage) => stage.id);
    for (let index = 0; index < ids.length - 1; index += 1) {
      const before = requireValue(stages.get(ids[index] ?? "S0"), "before stage");
      const after = requireValue(stages.get(ids[index + 1] ?? "S1"), "after stage");
      const compared = compareFidelityStages(before, after);
      expect(compared.exact, `${before.stage}->${after.stage}`).toBe(true);
      expect(compared.classification).toBe("EXACT");
    }
  });

  it("detects a lost primer in current state while historical snapshots remain separate", () => {
    const { current, history } = basePair();
    const before = internal("S0", current, history);
    const afterDocument = cloneDocument(current);
    const lostPrimerId = afterDocument.primers[0]?.id ?? "primer:alpha";
    const after = internal("S1", { ...afterDocument, primers: [] }, history);

    const result = compareFidelityStages(before, after);
    expect(result.exact).toBe(false);
    expect(result.classification).toBe("SLAPGENE_IMPORT_LOSS");
    expect(
      differenceAt(result.current, `current.primers[${lostPrimerId}]`, "inventory", "removed"),
    ).toBe(true);
    const primerDifference = result.current.find(
      (difference) => difference.path === `current.primers[${lostPrimerId}]`,
    );
    expect(primerDifference?.classification).toBe("SLAPGENE_IMPORT_LOSS");
    expect(primerDifference?.evidence).toContain("S0->S1");
    expect(primerDifference?.before.present).toBe(true);
    expect(primerDifference?.after.present).toBe(false);
    expect(result.historical).toEqual([]);
    expect(result.history).toEqual([]);
  });

  it("detects a lost feature record at serialization", () => {
    const { current, history } = basePair();
    const before = internal("S2", current, history);
    const afterDocument = cloneDocument(current);
    const lostFeatureId = afterDocument.features[0]?.id ?? "feature:alpha";
    const after = internal("S3", { ...afterDocument, features: [] }, history);

    const result = compareFidelityStages(before, after);
    expect(
      differenceAt(result.current, `current.features[${lostFeatureId}]`, "inventory", "removed"),
    ).toBe(true);
    expect(result.classificationCounts.SLAPGENE_SERIALIZATION_LOSS).toBeGreaterThan(0);
    expect(
      result.current.find((difference) => difference.path === `current.features[${lostFeatureId}]`)
        ?.classification,
    ).toBe("SLAPGENE_SERIALIZATION_LOSS");
  });

  it("detects changed current and historical metadata without ignoring metadata fields", () => {
    const { current, history } = basePair();
    const before = internal("S7", current, history);
    const afterHistory = changedHistoricalMetadata(history);
    const snapshotState = afterHistory.states.find(
      (state) => state.kind === "snapshot" && state.availability === "available",
    );
    if (
      snapshotState === undefined ||
      snapshotState.kind !== "snapshot" ||
      snapshotState.availability !== "available"
    ) {
      throw new Error("expected available snapshot state");
    }
    const after = internal("S8", changedMetadataDocument(current), afterHistory);

    const result = compareFidelityStages(before, after);
    const currentDescriptionPath = "current.metadata.properties.description";
    const currentPrimerMetadataPath =
      "current.primers[primer:alpha].metadata.snapgene.attributes.quality";
    expect(differenceAt(result.current, currentDescriptionPath, "metadata", "changed")).toBe(true);
    expect(differenceAt(result.current, currentPrimerMetadataPath, "metadata", "changed")).toBe(
      true,
    );
    const historicalDescriptionPath = `historical.states[${snapshotState.stateId}].document.metadata.properties.description`;
    expect(differenceAt(result.historical, historicalDescriptionPath, "metadata", "changed")).toBe(
      true,
    );
    expect(
      result.current.find((difference) => difference.path === currentDescriptionPath)
        ?.classification,
    ).toBe("SLAPGENE_IMPORT_LOSS");
    expect(
      result.historical.find((difference) => difference.path === historicalDescriptionPath)
        ?.classification,
    ).toBe("SLAPGENE_IMPORT_LOSS");
  });

  it("detects field value and presence changes even when the document still opens", () => {
    const { current, history } = basePair();
    const before = internal("S0", current, history);
    const afterDocument = cloneDocument(current);
    const afterMetadata = afterDocument.metadata as Record<string, unknown>;
    delete afterMetadata["fidelity"];
    const afterPrimer = afterDocument.primers[0];
    if (afterPrimer === undefined) throw new Error("expected primer");
    const changedPrimer: Primer = {
      ...afterPrimer,
      phosphorylated5Prime: true,
      color: "#ff0000",
    };
    const changedFeature = afterDocument.features[0];
    if (changedFeature === undefined) throw new Error("expected feature");
    const after = internal(
      "S1",
      {
        ...afterDocument,
        documentId: "renamed-document-identity",
        name: "Renamed after open",
        primers: [changedPrimer],
        features: [{ ...changedFeature, originNodeId: "history:missing" }],
      },
      history,
    );

    const result = compareFidelityStages(before, after);
    expect(differenceAt(result.current, "current.metadata.fidelity", "metadata", "removed")).toBe(
      true,
    );
    expect(differenceAt(result.current, "current.documentId", "identity", "changed")).toBe(true);
    expect(differenceAt(result.current, "current.name", "value", "changed")).toBe(true);
    expect(
      differenceAt(
        result.current,
        "current.primers[primer:alpha].phosphorylated5Prime",
        "value",
        "changed",
      ),
    ).toBe(true);
    expect(
      differenceAt(result.current, "current.primers[primer:alpha].color", "value", "changed"),
    ).toBe(true);
    expect(
      differenceAt(
        result.current,
        "current.features[feature:alpha].originNodeId",
        "reference",
        "changed",
      ),
    ).toBe(true);
  });

  it("detects order changes in record inventories", () => {
    const firstPrimer = primer("primer:alpha", PRIVATE_PRIMER_NAME, PRIVATE_PRIMER_SEQUENCE);
    const secondPrimer = primer("primer:beta", "Second primer", "TAGCG");
    const parent = documentFor(0, { primers: [firstPrimer, secondPrimer] });
    const current = documentFor(1, { primers: [firstPrimer, secondPrimer] });
    const history = historyFor(parent, current);
    const before = internal("S2", current, history);
    const after = internal(
      "S3",
      { ...cloneDocument(current), primers: [secondPrimer, firstPrimer] },
      history,
    );

    const result = compareFidelityStages(before, after);
    expect(differenceAt(result.current, "current.primers.order", "order", "reordered")).toBe(true);
    expect(
      result.current.find((difference) => difference.path === "current.primers.order")
        ?.classification,
    ).toBe("SLAPGENE_SERIALIZATION_LOSS");
    expect(result.current.some((difference) => difference.kind === "inventory")).toBe(false);
  });

  it("detects a broken History link and reports structural integrity evidence", () => {
    const { current, history } = basePair();
    const before = internal("S1", current, history);
    const changedHistory = cloneHistory(history);
    const changedEvent = changedHistory.events[1];
    if (changedEvent === undefined) throw new Error("expected child event");
    const brokenEvent: HistoryGraph = {
      ...changedHistory,
      events: changedHistory.events.map((event) =>
        event.id === changedEvent.id ? { ...event, parents: ["history:missing-parent"] } : event,
      ),
    };
    const after = internal("S2", current, brokenEvent);

    const result = compareFidelityStages(before, after);
    const parentsPath = `history.events[${changedEvent.id}].parents[0]`;
    expect(differenceAt(result.history, parentsPath, "reference", "changed")).toBe(true);
    expect(
      result.history.find((difference) => difference.path === parentsPath)?.classification,
    ).toBe("SLAPGENE_IMPORT_LOSS");
    expect(result.integrity.afterIssues.length).toBeGreaterThan(0);
    expect(
      result.history.some(
        (difference) =>
          difference.path.includes(".parents[0]") &&
          difference.kind === "reference" &&
          difference.change === "invalid",
      ),
    ).toBe(true);
  });

  it("detects a missing historical association while the current document is unchanged", () => {
    const { current, history } = basePair();
    const removedState = history.states[0];
    const rootEvent = history.events[0];
    if (removedState === undefined || rootEvent === undefined) {
      throw new Error("expected root state and event");
    }
    const before = internal("S1", current, history);
    const missingAssociation: HistoryGraph = {
      ...history,
      states: history.states.filter((state) => state.stateId !== removedState.stateId),
    };
    const after = internal("S2", current, missingAssociation);

    const result = compareFidelityStages(before, after);
    expect(result.current).toEqual([]);
    expect(
      differenceAt(
        result.historical,
        `historical.states[${removedState.stateId}]`,
        "inventory",
        "removed",
      ),
    ).toBe(true);
    const associationPath = `history.integrity.events[${rootEvent.id}].outputStateIds[0]`;
    expect(differenceAt(result.history, associationPath, "association", "invalid")).toBe(true);
    expect(
      result.history.find((difference) => difference.path === associationPath)?.classification,
    ).toBe("SLAPGENE_IMPORT_LOSS");
    expect(result.integrity.afterIssues).toContainEqual(
      expect.stringContaining(`outputStateIds[0]`),
    );
  });

  it("detects dangling branch, contribution and transform state associations", () => {
    const { current, history } = basePair();
    const rootEvent = history.events[0];
    const rootState = history.states[0];
    if (rootEvent === undefined || rootState === undefined) {
      throw new Error("expected root event and state");
    }

    const missingBranch: HistoryGraph = {
      ...history,
      events: history.events.map((event, index) =>
        index === 0 ? { ...event, branchId: "branch:missing" } : event,
      ),
    };
    const branchResult = compareFidelityStages(
      internal("S1", current, history),
      internal("S2", current, missingBranch),
    );
    expect(
      differenceAt(
        branchResult.history,
        `history.integrity.events[${rootEvent.id}].branchId`,
        "reference",
        "invalid",
      ),
    ).toBe(true);

    const recordEvent = history.events[1];
    const outputState = history.states[1];
    if (recordEvent === undefined || outputState === undefined) {
      throw new Error("expected snapshot event and state");
    }
    type Contribution = NonNullable<
      HistoryGraph["events"][number]["inputs"][number]["contribution"]
    >;
    const recordedContribution: Contribution = {
      kind: "recorded",
      outputStateId: outputState.stateId,
      orientation: "forward",
      inputSpans: [],
      outputSpans: [],
    };
    const recordedHistory: HistoryGraph = {
      ...history,
      events: history.events.map((event) =>
        event.id === recordEvent.id
          ? {
              ...event,
              inputs: event.inputs.map((input) => ({
                ...input,
                contribution: recordedContribution,
              })),
            }
          : event,
      ),
    };
    expect(validateHistoryGraph(recordedHistory)).toEqual([]);
    const brokenContribution: Contribution = {
      ...recordedContribution,
      outputStateId: "state:missing-contribution",
    };
    const brokenContributionHistory: HistoryGraph = {
      ...recordedHistory,
      events: recordedHistory.events.map((event) =>
        event.id === recordEvent.id
          ? {
              ...event,
              inputs: event.inputs.map((input) => ({
                ...input,
                contribution: brokenContribution,
              })),
            }
          : event,
      ),
    };
    const contributionResult = compareFidelityStages(
      internal("S1", current, recordedHistory),
      internal("S2", current, brokenContributionHistory),
    );
    expect(
      differenceAt(
        contributionResult.history,
        `history.integrity.events[${recordEvent.id}].inputs[0].contribution.outputStateId`,
        "association",
        "invalid",
      ),
    ).toBe(true);

    if (rootState.kind !== "snapshot" || rootState.availability !== "available") {
      throw new Error("expected available root snapshot");
    }
    const branch = history.branches[0];
    if (branch === undefined) throw new Error("expected branch");
    const operation = {
      kind: "set-methylation" as const,
      flags: { dam: true, dcm: false, ecoki: false },
    };
    const transformStateId = "state:transform";
    const transformHistory: HistoryGraph = {
      schemaVersion: 2,
      documentId: history.documentId,
      states: [
        rootState,
        {
          kind: "transform",
          stateId: transformStateId,
          sourceId: rootState.sourceId,
          documentId: rootState.documentId,
          revision: rootState.revision + 1,
          baseStateId: rootState.stateId,
          baseRevision: rootState.revision,
          operation,
        },
      ],
      events: [
        { ...rootEvent, children: ["event:transform"] },
        {
          id: "event:transform",
          branchId: rootEvent.branchId,
          parents: [rootEvent.id],
          children: [],
          operation: {
            operationId: "operation:transform",
            label: "Transform",
            parameters: {},
            execution: { kind: "mutation", operation },
          },
          author: null,
          timestamp: null,
          revision: rootState.revision + 1,
          inputs: [
            {
              occurrenceId: "occurrence:transform",
              stateId: rootState.stateId,
              sourceId: rootState.sourceId,
              revision: rootState.revision,
              role: null,
              contribution: null,
            },
          ],
          outputStateIds: [transformStateId],
          legacyBlocks: [],
        },
      ],
      branches: [{ ...branch, headEventId: "event:transform" }],
      currentBranchId: branch.id,
      currentEventId: "event:transform",
      currentStateId: transformStateId,
    };
    expect(validateHistoryGraph(transformHistory)).toEqual([]);
    const brokenTransform: HistoryGraph = {
      ...transformHistory,
      states: transformHistory.states.map((state) =>
        state.kind === "transform" ? { ...state, baseStateId: "state:missing-base" } : state,
      ),
    };
    const transformResult = compareFidelityStages(
      internal("S1", current, transformHistory),
      internal("S2", current, brokenTransform),
    );
    expect(
      differenceAt(
        transformResult.history,
        `history.integrity.states[${transformStateId}].baseStateId`,
        "association",
        "invalid",
      ),
    ).toBe(true);
    expect(
      differenceAt(
        transformResult.historical,
        `historical.states[${transformStateId}].baseStateId`,
        "association",
        "changed",
      ),
    ).toBe(true);
  });

  it("classifies reference rejection, invalid source, generated values and normalization rules with evidence", () => {
    const { current, history } = basePair();

    const rejected = compareFidelityStages(
      internal("S3", current, history),
      internal("S4", { ...cloneDocument(current), primers: [] }, history, "rejected"),
    );
    expect(rejected.classification).toBe("REFERENCE_REJECTION");
    expect(
      rejected.current.every((difference) => difference.classification === "REFERENCE_REJECTION"),
    ).toBe(true);
    expect(rejected.current[0]?.evidence).toContain("reference rejection");

    const incompatible = compareFidelityStages(
      internal("S3", current, history),
      internal(
        "S4",
        { ...cloneDocument(current), residues: "GATCTAGCGATCC" },
        history,
        "invalid-or-incompatible",
      ),
    );
    expect(incompatible.classification).toBe("SOURCE_INVALID_OR_INCOMPATIBLE");
    expect(
      incompatible.current.every(
        (difference) => difference.classification === "SOURCE_INVALID_OR_INCOMPATIBLE",
      ),
    ).toBe(true);

    const added = compareFidelityStages(
      internal("S4", current, history),
      internal(
        "S5",
        {
          ...cloneDocument(current),
          features: [feature("feature:new", "Reference added feature"), ...current.features],
        },
        history,
      ),
    );
    expect(added.classification).toBe("REFERENCE_GENERATED");
    expect(differenceAt(added.current, "current.features[feature:new]", "inventory", "added")).toBe(
      true,
    );

    const changedRevision = { ...cloneDocument(current), revision: 2 };
    const unruled = compareFidelityStages(
      internal("S5", current, history),
      internal("S6", changedRevision, history),
    );
    expect(differenceAt(unruled.current, "current.revision", "value", "changed")).toBe(true);
    expect(unruled.classification).toBe("UNKNOWN");

    const rule: FidelityClassificationRule = {
      id: "cold-close-revision-normalization",
      classification: "EQUIVALENT_NORMALIZATION",
      evidence: "explicit paired-stage revision representation rule",
      match: { from: "S5", to: "S6", kind: "value", path: "current.revision" },
    };
    const normalized = compareFidelityStages(
      internal("S5", current, history),
      internal("S6", changedRevision, history),
      { rules: [rule] },
    );
    expect(normalized.classification).toBe("EQUIVALENT_NORMALIZATION");
    expect(normalized.current[0]?.evidence).toContain("cold-close-revision-normalization");
    expect(normalized.current[0]?.evidence).toContain("S5->S6");

    const scoped = compareFidelityStages(
      internal("S5", current, history),
      internal("S6", { ...changedRevision, name: "Renamed at close" }, history),
      { rules: [rule] },
    );
    expect(
      scoped.current.find((difference) => difference.path === "current.revision")?.classification,
    ).toBe("EQUIVALENT_NORMALIZATION");
    expect(
      scoped.current.find((difference) => difference.path === "current.name")?.classification,
    ).toBe("UNKNOWN");
    expect(scoped.classification).toBe("UNKNOWN");
  });

  it("keeps raw field values out of comparison evidence while retaining digest evidence", () => {
    const { current, history } = basePair();
    const before = internal("S7", current, history);
    const changed = changedMetadataDocument(current);
    const after = internal("S8", changed, history);

    const result = compareFidelityStages(before, after);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(PRIVATE_DESCRIPTION);
    expect(serialized).not.toContain(PRIVATE_PRIORITY);
    expect(serialized).not.toContain(PRIVATE_PRIMER_NAME);
    expect(serialized).not.toContain(PRIVATE_PRIMER_SEQUENCE);
    expect(serialized).not.toContain(PARENT_RESIDUES);
    expect(serialized).not.toContain(CURRENT_RESIDUES);
    expect(serialized).not.toContain("Changed description");
    expect(serialized).not.toContain(String(PRIVATE_METADATA_NUMBER));
    expect(serialized).not.toContain(String(CHANGED_PRIVATE_METADATA_NUMBER));

    const difference = differenceByPath(result, "current.metadata.properties.description");
    expect(difference.before.sha256).toBe(sha256Text(PRIVATE_DESCRIPTION));
    expect(difference.after.sha256).toBe(sha256Text("Changed description"));

    const numberDifference = differenceByPath(result, "current.metadata.fidelity.sequenceNumber");
    expect(numberDifference.before.value).toBeNull();
    expect(numberDifference.after.value).toBeNull();
    expect(numberDifference.before.sha256).toBe(sha256Text(String(PRIVATE_METADATA_NUMBER)));
    expect(numberDifference.after.sha256).toBe(sha256Text(String(CHANGED_PRIVATE_METADATA_NUMBER)));

    const flagDifference = differenceByPath(result, "current.metadata.fidelity.archived");
    expect(flagDifference.before.value).toBeNull();
    expect(flagDifference.after.value).toBeNull();
    expect(flagDifference.before.sha256).toBe(sha256Text("false"));
    expect(flagDifference.after.sha256).toBe(sha256Text("true"));
  });
});
