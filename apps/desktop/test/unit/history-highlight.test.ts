import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  moleculeDocumentFromDraft,
  mutationOperationSchema,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type JsonValue,
  type MoleculeDocument,
  type Timestamp,
} from "@slapgene/core";
import { contrastRatio, tokenValue } from "@slapgene/ui";
import { beforeEach, describe, expect, it } from "vitest";

import {
  HISTORY_INSERTED_COLOR,
  HISTORY_REPLACED_COLOR,
  historyContributionHighlightForSelection,
  historyContributionLayersByState,
  historyHighlightForSelection,
  historyHighlights,
} from "../../src/renderer/src/history-highlight";
import { HistoryGraphView } from "../../src/renderer/src/components/HistoryGraphView";
import { HistorySourceLegend } from "../../src/renderer/src/components/HistorySourceLegend";
import { ViewPanel } from "../../src/renderer/src/components/ViewPanel";
import type { DocumentSummary } from "../../src/renderer/src/document-store";
import { SELECTION_OVERLAY_RESERVED_HEIGHT } from "../../src/renderer/src/history-graph-render";
import {
  historyContributionSpanListText,
  projectHistoryContributionEvent,
} from "../../src/renderer/src/history-contributions";
import type { EntityRef } from "../../src/renderer/src/tables";
import { assertDefined } from "./helpers/assertions";

const AT = "2026-01-01T00:00:00Z" as Timestamp;
const LARGE_GRAPH_PREVIEW_THRESHOLD = 12;

function document(revision: number, residues: string): MoleculeDocument {
  return {
    ...moleculeDocumentFromDraft({
      documentId: "doc-1",
      name: "fixture",
      molecule: "dna",
      topology: "circular",
      residues,
    }),
    revision,
  };
}

let snapshotCounter = 0;

function snapshot(value: MoleculeDocument): HistoryState {
  snapshotCounter += 1;
  return {
    kind: "snapshot",
    availability: "available",
    stateId: `state-${String(snapshotCounter)}`,
    sourceId: `source-${value.documentId}`,
    documentId: value.documentId,
    revision: value.revision,
    document: value,
  };
}

const eventStates = new WeakMap<HistoryEvent, readonly HistoryState[]>();

function executionFor(
  candidate: ReturnType<typeof mutationOperationSchema.safeParse> | null,
  parents: readonly string[],
): HistoryEvent["operation"]["execution"] {
  if (candidate?.success === true) return { kind: "mutation", operation: candidate.data };
  return parents.length === 0 ? { kind: "root" } : { kind: "unavailable", reason: null };
}

function event(
  id: string,
  revision: number,
  options: {
    readonly parents?: readonly string[];
    readonly children?: readonly string[];
    readonly inputs?: readonly HistoryState[];
    readonly outputs?: readonly HistoryState[];
    readonly parameters?: HistoryEvent["operation"]["parameters"];
  } = {},
): HistoryEvent {
  const parents = options.parents ?? [];
  const outputs = options.outputs ?? [snapshot(document(revision, "ACGTACGT"))];
  const parameters = options.parameters ?? {};
  const candidate =
    "operation" in parameters ? mutationOperationSchema.safeParse(parameters["operation"]) : null;
  const execution = executionFor(candidate, parents);
  const result: HistoryEvent = {
    id,
    branchId: "branch-main",
    parents,
    children: options.children ?? [],
    operation: {
      operationId: `${id}-operation`,
      label: id,
      parameters,
      execution,
    },
    author: "Author",
    timestamp: AT,
    revision,
    inputs: (options.inputs ?? []).map((state, index) => ({
      occurrenceId: `${id}-occurrence-${String(index)}`,
      stateId: state.stateId,
      sourceId: state.sourceId,
      revision: state.revision,
      role: null,
      contribution: null,
    })),
    outputStateIds: outputs.map((state) => state.stateId),
    legacyBlocks: [],
  };
  eventStates.set(result, [...(options.inputs ?? []), ...outputs]);
  return result;
}

function graph(events: readonly HistoryEvent[], currentEventId: string): HistoryGraph {
  const states = new Map<string, HistoryState>();
  for (const entry of events) {
    for (const state of eventStates.get(entry) ?? []) states.set(state.stateId, state);
  }
  const current = events.find((entry) => entry.id === currentEventId);
  return {
    schemaVersion: 2,
    documentId: "doc-1",
    states: [...states.values()],
    events,
    branches: [{ id: "branch-main", name: "main", headEventId: currentEventId, createdAt: AT }],
    currentBranchId: "branch-main",
    currentEventId,
    currentStateId: current?.outputStateIds[0] ?? "",
  };
}

const replaceParameters = {
  operation: {
    kind: "replace",
    span: { kind: "range", start: 2, end: 4 },
    residues: "AAA",
  },
} as const;

describe("typed v2 contribution projection", () => {
  const V2_AT = "2026-12-21T00:00:00Z";

  function v2Document(
    documentId: string,
    revision: number,
    name: string,
    residues: string,
  ): MoleculeDocument {
    return {
      ...moleculeDocumentFromDraft({
        documentId,
        name,
        molecule: "dna",
        topology: "circular",
        residues,
      }),
      revision,
    };
  }

  function availableV2(
    stateId: string,
    sourceId: string,
    document: MoleculeDocument,
  ): HistoryState {
    return {
      kind: "snapshot",
      availability: "available",
      stateId,
      sourceId,
      documentId: document.documentId,
      revision: document.revision,
      document,
    };
  }

  function unavailableV2(
    stateId: string,
    sourceId: string,
    documentId: string,
    revision: number,
    reason: string | null,
  ): HistoryState {
    return {
      kind: "snapshot",
      availability: "unavailable",
      stateId,
      sourceId,
      documentId,
      revision,
      reason,
    };
  }

  function rootV2Event(
    id: string,
    operationId: string,
    label: string,
    stateId: string,
    revision: number,
    children: readonly string[],
  ): HistoryGraph["events"][number] {
    return {
      id,
      branchId: "branch-main",
      parents: [],
      children,
      operation: {
        operationId,
        label,
        parameters: {},
        execution: { kind: "unavailable", reason: null },
      },
      author: null,
      timestamp: null,
      revision,
      inputs: [],
      outputStateIds: [stateId],
      legacyBlocks: [],
    };
  }

  function contributionGraph(): HistoryGraph {
    const vector = availableV2(
      "state-source",
      "source-vector",
      v2Document("doc-vector", 0, "vector", "ACGTACGT"),
    );
    const insert = availableV2(
      "state-insert",
      "source-insert",
      v2Document("doc-insert", 2, "insert", "TTTTTTTT"),
    );
    const productDocument = v2Document("doc-product", 1, "product", "ACGTACGTTTTT");
    const product = availableV2("state-product", "source-product", productDocument);
    const productAlt = availableV2("state-product-alt", "source-product", {
      ...productDocument,
      metadata: { annotation: "same document revision, different state identity" },
    });
    const productEvent: HistoryGraph["events"][number] = {
      id: "event-product",
      branchId: "branch-main",
      parents: ["event-vector-root", "event-insert-root"],
      children: [],
      operation: {
        operationId: "op-product",
        label: "Ligate contributions",
        parameters: { method: "recorded-fixture" },
        execution: {
          kind: "mutation",
          operation: {
            kind: "insert",
            at: { kind: "caret", start: 8, end: 8 },
            residues: "TTTT",
          },
        },
      },
      author: "OpenGene Test",
      timestamp: V2_AT,
      revision: 1,
      inputs: [
        {
          occurrenceId: "occ-vector",
          stateId: "state-source",
          sourceId: "source-vector",
          revision: 0,
          role: "vector",
          contribution: {
            kind: "recorded",
            outputStateId: "state-product",
            orientation: "forward",
            inputSpans: [{ kind: "range", start: 0, end: 4 }],
            outputSpans: [{ kind: "range", start: 0, end: 4 }],
          },
        },
        {
          occurrenceId: "occ-insert",
          stateId: "state-insert",
          sourceId: "source-insert",
          revision: 2,
          role: "insert",
          contribution: {
            kind: "recorded",
            outputStateId: "state-product",
            orientation: "reverse",
            inputSpans: [{ kind: "range", start: 0, end: 4 }],
            outputSpans: [{ kind: "range", start: 4, end: 8 }],
          },
        },
        {
          occurrenceId: "occ-repeat",
          stateId: "state-source",
          sourceId: "source-vector",
          revision: 0,
          role: "repeat",
          contribution: {
            kind: "recorded",
            outputStateId: "state-product",
            orientation: "forward",
            inputSpans: [
              { kind: "range", start: 2, end: 4 },
              { kind: "range", start: 1, end: 3 },
            ],
            outputSpans: [
              { kind: "range", start: 8, end: 10 },
              { kind: "range", start: 8, end: 12 },
            ],
          },
        },
        {
          occurrenceId: "occ-split-wrap",
          stateId: "state-source",
          sourceId: "source-vector",
          revision: 0,
          role: "split",
          contribution: {
            kind: "recorded",
            outputStateId: "state-product",
            orientation: "reverse",
            inputSpans: [
              { kind: "range", start: 7, end: 8 },
              { kind: "range", start: 0, end: 2 },
            ],
            outputSpans: [{ kind: "caret", start: 11, end: 11 }],
          },
        },
        {
          occurrenceId: "occ-insertion-caret",
          stateId: "state-insert",
          sourceId: "source-insert",
          revision: 2,
          role: "caret-insert",
          contribution: {
            kind: "recorded",
            outputStateId: "state-product",
            orientation: "forward",
            inputSpans: [{ kind: "caret", start: 4, end: 4 }],
            outputSpans: [{ kind: "range", start: 4, end: 8 }],
          },
        },
        {
          occurrenceId: "occ-deletion",
          stateId: "state-source",
          sourceId: "source-vector",
          revision: 0,
          role: "delete",
          contribution: {
            kind: "recorded",
            outputStateId: "state-product",
            orientation: "forward",
            inputSpans: [{ kind: "range", start: 5, end: 7 }],
            outputSpans: [],
          },
        },
        {
          occurrenceId: "occ-unavailable",
          stateId: "state-source",
          sourceId: "source-vector",
          revision: 0,
          role: "unavailable",
          contribution: { kind: "unavailable", reason: "producer omitted span" },
        },
        {
          occurrenceId: "occ-unknown",
          stateId: "state-source",
          sourceId: "source-vector",
          revision: 0,
          role: "unknown",
          contribution: {
            kind: "unknown",
            raw: { slot: 9, nested: { note: "remain opaque" } },
          },
        },
        {
          occurrenceId: "occ-null",
          stateId: "state-source",
          sourceId: "source-vector",
          revision: 0,
          role: "null",
          contribution: null,
        },
      ],
      outputStateIds: ["state-product", "state-product-alt"],
      legacyBlocks: [],
    };
    return {
      schemaVersion: 2,
      documentId: "doc-product",
      states: [vector, insert, product, productAlt],
      events: [
        rootV2Event(
          "event-vector-root",
          "op-vector-root",
          "Imported vector source",
          "state-source",
          0,
          ["event-product"],
        ),
        rootV2Event(
          "event-insert-root",
          "op-insert-root",
          "Imported insert source",
          "state-insert",
          2,
          ["event-product"],
        ),
        productEvent,
      ],
      branches: [
        {
          id: "branch-main",
          name: "main",
          headEventId: "event-product",
          createdAt: V2_AT,
        },
      ],
      currentBranchId: "branch-main",
      currentEventId: "event-product",
      currentStateId: "state-product",
    };
  }

  function unavailableOutputGraph(): HistoryGraph {
    const source = availableV2(
      "state-source",
      "source-vector",
      v2Document("doc-vector", 0, "vector", "ACGTACGT"),
    );
    const output = unavailableV2(
      "state-unavailable",
      "source-product",
      "doc-product",
      1,
      "sequence unavailable",
    );
    const event: HistoryGraph["events"][number] = {
      id: "event-product",
      branchId: "branch-main",
      parents: ["event-vector-root"],
      children: [],
      operation: {
        operationId: "op-product",
        label: "Ligate unavailable product",
        parameters: {},
        execution: { kind: "unavailable", reason: "no executor" },
      },
      author: null,
      timestamp: null,
      revision: 1,
      inputs: [
        {
          occurrenceId: "occ-vector",
          stateId: "state-source",
          sourceId: "source-vector",
          revision: 0,
          role: "vector",
          contribution: {
            kind: "recorded",
            outputStateId: "state-unavailable",
            orientation: "forward",
            inputSpans: [{ kind: "range", start: 0, end: 4 }],
            outputSpans: [{ kind: "range", start: 0, end: 2 }],
          },
        },
      ],
      outputStateIds: ["state-unavailable"],
      legacyBlocks: [],
    };
    return {
      schemaVersion: 2,
      documentId: "doc-product",
      states: [source, output],
      events: [
        rootV2Event(
          "event-vector-root",
          "op-vector-root",
          "Imported vector source",
          "state-source",
          0,
          ["event-product"],
        ),
        event,
      ],
      branches: [
        {
          id: "branch-main",
          name: "main",
          headEventId: "event-product",
          createdAt: V2_AT,
        },
      ],
      currentBranchId: "branch-main",
      currentEventId: "event-product",
      currentStateId: "state-unavailable",
    };
  }

  it("projects ordered occurrences with typed state identity and exact recorded arrays", () => {
    const projected = assertDefined(
      projectHistoryContributionEvent(contributionGraph(), "event-product"),
      "projected event",
    );
    expect(projected.currentEvent).toBe(true);
    expect(projected.currentStateId).toBe("state-product");
    expect(projected.operationExecution).toBe("mutation");
    expect(projected.outputStates.map((state) => state.stateId)).toEqual([
      "state-product",
      "state-product-alt",
    ]);
    expect(projected.occurrences.map((entry) => entry.occurrenceId)).toEqual([
      "occ-vector",
      "occ-insert",
      "occ-repeat",
      "occ-split-wrap",
      "occ-insertion-caret",
      "occ-deletion",
      "occ-unavailable",
      "occ-unknown",
      "occ-null",
    ]);

    const occurrence = (id: string) =>
      assertDefined(
        projected.occurrences.find((entry) => entry.occurrenceId === id),
        `occurrence ${id}`,
      );
    const vector = occurrence("occ-vector");
    expect(vector.stateId).toBe("state-source");
    expect(vector.sourceId).toBe("source-vector");
    expect(vector.role).toBe("vector");
    expect(vector.state.availability).toBe("available");
    expect(vector.contribution).toEqual({
      kind: "recorded",
      outputStateId: "state-product",
      outputState: expect.objectContaining({ stateId: "state-product", availability: "available" }),
      orientation: "forward",
      inputSpans: [{ kind: "range", start: 0, end: 4 }],
      outputSpans: [{ kind: "range", start: 0, end: 4 }],
    });
    const vectorDocument =
      vector.state.availability === "available" ? vector.state.document.name : null;
    expect(vectorDocument).toBe("vector");

    // Reverse orientation is a recorded fact; the spans stay on their forward axes.
    expect(occurrence("occ-insert").contribution).toMatchObject({
      kind: "recorded",
      orientation: "reverse",
      inputSpans: [{ kind: "range", start: 0, end: 4 }],
      outputSpans: [{ kind: "range", start: 4, end: 8 }],
    });

    // One shared source used repeatedly keeps distinct occurrence identities and order.
    const repeat = occurrence("occ-repeat");
    expect(repeat.stateId).toBe(vector.stateId);
    expect(repeat.contribution).toMatchObject({
      kind: "recorded",
      inputSpans: [
        { kind: "range", start: 2, end: 4 },
        { kind: "range", start: 1, end: 3 },
      ],
      outputSpans: [
        { kind: "range", start: 8, end: 10 },
        { kind: "range", start: 8, end: 12 },
      ],
    });

    expect(occurrence("occ-split-wrap").contribution).toMatchObject({
      kind: "recorded",
      orientation: "reverse",
      inputSpans: [
        { kind: "range", start: 7, end: 8 },
        { kind: "range", start: 0, end: 2 },
      ],
      outputSpans: [{ kind: "caret", start: 11, end: 11 }],
    });
    expect(occurrence("occ-insertion-caret").contribution).toMatchObject({
      kind: "recorded",
      inputSpans: [{ kind: "caret", start: 4, end: 4 }],
      outputSpans: [{ kind: "range", start: 4, end: 8 }],
    });
    expect(occurrence("occ-deletion").contribution).toMatchObject({
      kind: "recorded",
      inputSpans: [{ kind: "range", start: 5, end: 7 }],
      outputSpans: [],
    });

    // Null, unavailable and unknown stay distinct and never become inferred spans.
    expect(occurrence("occ-unavailable").contribution).toEqual({
      kind: "unavailable",
      reason: "producer omitted span",
    });
    expect(occurrence("occ-unknown").contribution).toEqual({
      kind: "unknown",
      raw: { slot: 9, nested: { note: "remain opaque" } },
    });
    expect(occurrence("occ-null").contribution).toEqual({ kind: "null" });
    expect(historyContributionSpanListText([])).toBe("none");
    expect(historyContributionSpanListText([{ kind: "caret", start: 4, end: 4 }])).toBe("caret@4");
  });

  it("projects strict layers in recorded order by state identity, never by document revision", () => {
    const graph = contributionGraph();
    const entries = historyContributionLayersByState(graph, "event-product");
    const byState = new Map(entries.map((entry) => [entry.stateId, entry.layers] as const));

    expect(
      byState.get("state-source")?.map((layer) => [layer.start, layer.end, layer.className]),
    ).toEqual([
      [0, 3, "history-color--replaced"],
      [2, 3, "history-color--replaced"],
      [1, 2, "history-color--replaced"],
      [7, 7, "history-color--replaced"],
      [0, 1, "history-color--replaced"],
      [5, 6, "history-color--replaced"],
    ]);
    expect(byState.get("state-insert")?.map((layer) => [layer.start, layer.end])).toEqual([[0, 3]]);
    expect(
      byState.get("state-product")?.map((layer) => [layer.start, layer.end, layer.className]),
    ).toEqual([
      [0, 3, "history-color--inserted"],
      [4, 7, "history-color--inserted"],
      [8, 9, "history-color--inserted"],
      [8, 11, "history-color--inserted"],
      [4, 7, "history-color--inserted"],
    ]);
    expect(byState.has("state-product-alt")).toBe(false);

    const live = historyContributionHighlightForSelection(
      { kind: "history", id: "event-product" },
      "state-product",
      graph,
    );
    expect(live?.eventId).toBe("event-product");
    expect(live?.layers.map((layer) => [layer.start, layer.end])).toEqual([
      [0, 3],
      [4, 7],
      [8, 9],
      [8, 11],
      [4, 7],
    ]);

    // Same documentId/revision but a different stateId must not borrow the highlight.
    expect(
      historyContributionHighlightForSelection(
        { kind: "history", id: "event-product" },
        "state-product-alt",
        graph,
      )?.layers,
    ).toEqual([]);
    // An input state is not a product live state; an ancestor event is not current.
    expect(
      historyContributionHighlightForSelection(
        { kind: "history", id: "event-product" },
        "state-source",
        graph,
      )?.layers,
    ).toEqual([]);
    expect(
      historyContributionHighlightForSelection(
        { kind: "history", id: "event-vector-root" },
        "state-product",
        graph,
      )?.layers,
    ).toEqual([]);
    expect(
      historyContributionHighlightForSelection(
        { kind: "feature", id: "f1" },
        "state-product",
        graph,
      ),
    ).toBeNull();
  });

  it("preserves recorded spans on an unavailable product state but projects no layers", () => {
    const graph = unavailableOutputGraph();
    const projected = projectHistoryContributionEvent(graph, "event-product");
    expect(projected?.operationExecution).toBe("unavailable");
    expect(projected?.operationUnavailableReason).toBe("no executor");
    expect(projected?.outputStates[0]).toMatchObject({
      stateId: "state-unavailable",
      availability: "unavailable",
      reason: "sequence unavailable",
      document: null,
      residueLength: null,
    });
    expect(projected?.occurrences[0]?.contribution).toMatchObject({
      kind: "recorded",
      outputStateId: "state-unavailable",
      outputState: expect.objectContaining({ availability: "unavailable" }),
      inputSpans: [{ kind: "range", start: 0, end: 4 }],
      outputSpans: [{ kind: "range", start: 0, end: 2 }],
    });
    const entries = historyContributionLayersByState(graph, "event-product");
    expect(entries.map((entry) => entry.stateId)).toEqual(["state-source"]);
    expect(
      historyContributionHighlightForSelection(
        { kind: "history", id: "event-product" },
        "state-unavailable",
        graph,
      )?.layers,
    ).toEqual([]);
  });

  it("renders the contribution legend alongside the typed source legend", () => {
    const graph = contributionGraph();
    const html = renderToStaticMarkup(
      createElement(HistorySourceLegend, {
        history: null,
        contributionGraph: graph,
        selectedEventId: "event-product",
      }),
    );
    expect(html).toContain('data-testid="history-contribution-legend"');
    expect(html).toContain("Event contributions · Ligate contributions");
    expect(html).toContain('data-testid="history-contribution-occurrence"');
    expect(html).toContain('data-contribution-kind="recorded"');
    expect(html).toContain('data-contribution-kind="unavailable"');
    expect(html).toContain('data-contribution-kind="unknown"');
    expect(html).toContain('data-contribution-kind="null"');
    expect(html).toContain("orientation reverse");
    expect(html).toContain("[caret@4]");
    expect(html).toContain("not recorded (null)");
    expect(html).toContain("producer omitted span");
    expect(html).toContain("remain opaque");
    expect(renderToStaticMarkup(createElement(HistorySourceLegend, { history: null }))).toBe("");
  });

  it("mounts typed contributions for the selected History event in ViewPanel", () => {
    const graph = contributionGraph();
    const product = graph.states.find((state) => state.stateId === "state-product");
    if (
      product === undefined ||
      product.kind !== "snapshot" ||
      product.availability !== "available"
    ) {
      throw new Error("fixture product state must be available");
    }
    const productDocument = product.document;
    const summary: DocumentSummary = {
      documentId: productDocument.documentId,
      formatId: "opengene-project",
      name: productDocument.name,
      molecule: productDocument.molecule,
      topology: productDocument.topology,
      strandedness: productDocument.strandedness,
      length: productDocument.residues.length,
      featureCount: productDocument.features.length,
      primerCount: productDocument.primers.length,
      translationCount: productDocument.translations.length,
      revision: productDocument.revision,
      savedRevision: productDocument.revision,
      hybridizationPolicy: null,
      dirty: false,
      canUndo: false,
      canRedo: false,
      historyEvents: graph.events.length,
    };
    const noop = (): void => undefined;
    const html = renderToStaticMarkup(
      createElement(ViewPanel, {
        activeView: "history",
        workspace: null,
        generation: 0,
        documents: [summary],
        mounts: [],
        activeDocumentId: productDocument.documentId,
        activeDocumentModel: productDocument,
        history: graph,
        enzymeNames: [],
        selectionSpans: [],
        onSeekOverview: noop,
        selectedEntity: { kind: "history", id: "event-product" },
        onSelectEntity: noop,
        onInspectEntity: noop,
        onShowEntity: noop,
        onEditEntity: noop,
        onRemoveFeature: noop,
        onAddFeature: noop,
        onEditFeature: noop,
        onColorFeature: noop,
        onRemovePrimer: noop,
        onEditPrimer: noop,
      }),
    );

    expect(html).toContain('data-testid="history-contribution-legend"');
    expect(html).toContain('data-event-id="event-product"');
    expect(html).toContain('data-current-event="true"');
    expect(html).toContain('data-testid="history-contribution-input-spans"');
    expect(html).toContain('data-spans="0..4"');
    expect(html).toContain("not recorded (null)");
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="History display mode"');
    expect(html).toContain('aria-label="Print History…"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
  });
});

describe("History Colors theme tokens", () => {
  it("resolves replaced and inserted colors from the active theme tokens with contrast", () => {
    const lightDanger = tokenValue("--og-color-danger", "light");
    const lightAccent = tokenValue("--og-color-accent", "light");
    expect(HISTORY_REPLACED_COLOR).toBe(`var(--og-color-danger, ${lightDanger})`);
    expect(HISTORY_INSERTED_COLOR).toBe(`var(--og-color-accent, ${lightAccent})`);
    expect(HISTORY_REPLACED_COLOR).not.toBe(lightDanger);
    expect(HISTORY_INSERTED_COLOR).not.toBe(lightAccent);

    for (const theme of ["light", "dark"] as const) {
      for (const surface of ["--og-color-ove-surface", "--og-color-surface-raised"] as const) {
        for (const token of ["--og-color-danger", "--og-color-accent"] as const) {
          expect(
            contrastRatio(tokenValue(token, theme), tokenValue(surface, theme)),
            `${token} on ${surface} in ${theme}`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    }
    expect(tokenValue("--og-color-danger", "dark")).not.toBe(lightDanger);
    expect(tokenValue("--og-color-accent", "dark")).not.toBe(lightAccent);

    const styles = readFileSync(
      new URL("../../src/renderer/src/styles.css", import.meta.url),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const replacedRule =
      /\.history-color--replaced path\.selectionLayer,\s*\.history-color--replaced\.veRowViewSelectionLayer\s*\{([^}]*)\}/u.exec(
        styles,
      )?.[1];
    expect(replacedRule).toContain("fill: var(--og-color-danger) !important");
    expect(replacedRule).toContain("opacity: 1 !important");
    const insertedRule =
      /\.history-color--inserted path\.selectionLayer,\s*\.history-color--inserted\.veRowViewSelectionLayer\s*\{([^}]*)\}/u.exec(
        styles,
      )?.[1];
    expect(insertedRule).toContain("fill: var(--og-color-accent) !important");
    expect(insertedRule).toContain("opacity: 1 !important");

    const live = document(1, "ACAAAACGT");
    const history = graph(
      [
        event("root", 0, { children: ["edit"], outputs: [snapshot(document(0, "ACGTACGT"))] }),
        event("edit", 1, {
          parents: ["root"],
          outputs: [snapshot(live)],
          parameters: replaceParameters,
        }),
      ],
      "edit",
    );
    const legend = renderHistoryGraphActions(history, "edit");
    expect(legend).toContain("var(--og-color-danger");
    expect(legend).toContain("var(--og-color-accent");
  });
});

function withSnapshotProvenance(value: MoleculeDocument, provenance: JsonValue): MoleculeDocument {
  return {
    ...value,
    metadata: {
      ...value.metadata,
      snapgene: { snapshotProvenance: provenance },
    },
  };
}

function twoEventHistory(rootState: HistoryState, liveState: HistoryState): HistoryGraph {
  return graph(
    [
      event("root", 0, { children: ["current"], outputs: [rootState] }),
      event("current", 1, {
        parents: ["root"],
        inputs: [rootState],
        outputs: [liveState],
      }),
    ],
    "current",
  );
}

function provenanceGraph(provenance: JsonValue): HistoryGraph {
  const root = snapshot(withSnapshotProvenance(document(0, "ACGTACGT"), provenance));
  return twoEventHistory(root, snapshot(document(1, "ACGTACGT")));
}

function renderHistoryGraphActions(history: HistoryGraph, selectedId: string): string {
  return renderHistoryGraphMarkup(history, selectedId, document(1, "ACGTACGT"));
}

function renderHistoryGraphMarkup(
  history: HistoryGraph,
  selectedId: string | null,
  liveDocument: MoleculeDocument = document(1, "ACGTACGT"),
): string {
  return renderToStaticMarkup(
    createElement(HistoryGraphView, {
      document: liveDocument,
      history,
      selected: selectedId === null ? null : { kind: "history", id: selectedId },
      onSelect: () => undefined,
      onOpenAncestor: () => undefined,
    }),
  );
}

function largeChainHistory(count: number): HistoryGraph {
  const unavailableRoot: HistoryState = {
    kind: "snapshot",
    availability: "unavailable",
    stateId: "unavailable-root",
    sourceId: "source-doc-1",
    documentId: "doc-1",
    revision: 0,
    reason: "sequence withheld",
  };
  const events: HistoryEvent[] = [
    event("event-0", 0, { children: ["event-1"], outputs: [unavailableRoot] }),
  ];
  for (let index = 1; index < count; index += 1) {
    const id = `event-${String(index)}`;
    const previous = `event-${String(index - 1)}`;
    const next = index + 1 < count ? `event-${String(index + 1)}` : undefined;
    events.push(
      event(id, index, {
        parents: [previous],
        children: next === undefined ? [] : [next],
        inputs: index === 1 ? [unavailableRoot] : [],
      }),
    );
  }
  return graph(events, `event-${String(count - 1)}`);
}

function noticeOpenTag(html: string): string {
  const marker = html.indexOf('data-testid="history-snapshot-provenance"');
  expect(marker).toBeGreaterThanOrEqual(0);
  return html.slice(html.lastIndexOf("<", marker), html.indexOf(">", marker) + 1);
}

describe("History snapshot provenance disclosure", () => {
  it("shows inherited methylation flags visibly before opening an ancestor", () => {
    const html = renderHistoryGraphActions(
      provenanceGraph({
        cookie: {
          fileType: "enclosing-document",
          exportVersion: "enclosing-document",
          importVersion: "enclosing-document",
        },
        methylation: "inherited-current-document",
      }),
      "root",
    );
    expect(html).toContain("Methylation flags were inherited from the current document");
    expect(html).toContain("historical methylation flags are unknown");
    expect(html).not.toContain("Snapshot header values");
    const noticeIndex = html.indexOf('data-testid="history-snapshot-provenance"');
    const buttonIndex = html.indexOf('data-testid="history-open-ancestor"');
    expect(buttonIndex).toBeGreaterThan(noticeIndex);
    const tag = noticeOpenTag(html);
    expect(tag).toContain('role="note"');
    expect(tag).not.toContain("visually-hidden");
    expect(tag).not.toContain("aria-hidden");
  });

  it("names synthetic cookie defaults in plain language and ignores untrusted metadata", () => {
    const html = renderHistoryGraphActions(
      provenanceGraph({
        cookie: {
          fileType: "synthetic-default",
          exportVersion: "synthetic-default",
          importVersion: "enclosing-document",
          note: "untrusted-marker-9f3",
        },
        methylation: "nested-historical",
        detail: "untrusted-marker-9f3",
      }),
      "root",
    );
    expect(html).toContain("Snapshot header values for file type and export version are defaults");
    expect(html).toContain("original header values are unknown");
    expect(html).not.toContain("Methylation flags");
    expect(html).not.toContain("synthetic-default");
    expect(html).not.toContain("untrusted-marker-9f3");
  });

  it("shows both notices without interpreting raw values", () => {
    const html = renderHistoryGraphActions(
      provenanceGraph({
        cookie: {
          fileType: "synthetic-default",
          exportVersion: "enclosing-document",
          importVersion: "enclosing-document",
        },
        methylation: "inherited-current-document",
        raw: "<script>alert(1)</script>",
      }),
      "root",
    );
    expect(html).toContain("Methylation flags were inherited from the current document");
    expect(html).toContain("Snapshot header values for file type are defaults");
    expect(html).not.toContain("alert(1)");
    expect(html).not.toContain("synthetic-default");
  });

  it("does not disclose provenance for unmarked, nested-only or invalid metadata", () => {
    const unmarked = twoEventHistory(
      snapshot(document(0, "ACGTACGT")),
      snapshot(document(1, "ACGTACGT")),
    );
    expect(renderHistoryGraphActions(unmarked, "root")).not.toContain(
      'data-testid="history-snapshot-provenance"',
    );

    const nestedOnly = provenanceGraph({
      cookie: {
        fileType: "enclosing-document",
        exportVersion: "enclosing-document",
        importVersion: "enclosing-document",
      },
      methylation: "nested-historical",
    });
    expect(renderHistoryGraphActions(nestedOnly, "root")).not.toContain(
      'data-testid="history-snapshot-provenance"',
    );

    const invalidValues: readonly JsonValue[] = [
      "inherited-current-document",
      null,
      { methylation: "inherited-current-documentation" },
      { methylation: 1, cookie: [] },
      { methylation: "nested-historical", cookie: { fileType: "unknown-provenance" } },
    ];
    for (const provenance of invalidValues) {
      expect(renderHistoryGraphActions(provenanceGraph(provenance), "root")).not.toContain(
        'data-testid="history-snapshot-provenance"',
      );
    }
  });

  it("does not disclose another node's provenance, an unselected output or unavailable state", () => {
    const withProvenance = provenanceGraph({
      cookie: {
        fileType: "synthetic-default",
        exportVersion: "enclosing-document",
        importVersion: "enclosing-document",
      },
      methylation: "inherited-current-document",
    });
    expect(renderHistoryGraphActions(withProvenance, "current")).not.toContain(
      'data-testid="history-snapshot-provenance"',
    );

    const outputA = snapshot(
      withSnapshotProvenance(document(0, "ACGTACGT"), {
        methylation: "inherited-current-document",
      }),
    );
    const outputB = snapshot(
      withSnapshotProvenance(document(0, "ACGTACGT"), {
        methylation: "inherited-current-document",
      }),
    );
    const multiOutput = graph(
      [
        event("root", 0, { children: ["current"], outputs: [outputA, outputB] }),
        event("current", 1, {
          parents: ["root"],
          inputs: [outputA],
          outputs: [snapshot(document(1, "ACGTACGT"))],
        }),
      ],
      "current",
    );
    // Without an explicit output selection the multi-output ancestor has no
    // selected available output, so there is nothing to disclose yet.
    expect(renderHistoryGraphActions(multiOutput, "root")).not.toContain(
      'data-testid="history-snapshot-provenance"',
    );

    const unavailable: HistoryState = {
      kind: "snapshot",
      availability: "unavailable",
      stateId: "unavailable-root-state",
      sourceId: "source-doc-1",
      documentId: "doc-1",
      revision: 0,
      reason: "snapshot unavailable",
    };
    const unavailableHistory = twoEventHistory(unavailable, snapshot(document(1, "ACGTACGT")));
    const unavailableHtml = renderHistoryGraphActions(unavailableHistory, "root");
    expect(unavailableHtml).not.toContain('data-testid="history-snapshot-provenance"');
    expect(unavailableHtml).toContain('data-testid="history-open-ancestor"');
  });
});

describe("History graph render stability", () => {
  it("reserves the same selection overlay slot before and during large-graph selection", () => {
    const history = largeChainHistory(LARGE_GRAPH_PREVIEW_THRESHOLD + 2);
    const unselected = renderHistoryGraphMarkup(history, null);
    const selected = renderHistoryGraphMarkup(history, "event-1");
    for (const html of [unselected, selected]) {
      expect(html).toContain('data-testid="history-selection-overlay-slot"');
      expect(html).toContain(
        `data-selection-overlay-reserved-height="${String(SELECTION_OVERLAY_RESERVED_HEIGHT)}"`,
      );
      expect(html).toContain(`min-height:${String(SELECTION_OVERLAY_RESERVED_HEIGHT)}px`);
    }
    const slot = selected.indexOf('data-testid="history-selection-overlay-slot"');
    const legend = selected.indexOf('data-testid="history-colors-unavailable"');
    const actions = selected.indexOf('data-testid="history-event-actions"');
    const viewport = selected.indexOf('data-testid="history-graph-viewport"');
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(legend).toBeGreaterThan(slot);
    expect(actions).toBeGreaterThan(legend);
    expect(viewport).toBeGreaterThan(actions);
    expect(unselected).not.toContain('data-testid="history-event-actions"');
  });

  it("uses natural small-tree overlay height and reserves no unselected slot", () => {
    const history = twoEventHistory(
      snapshot(document(0, "ACGTACGT")),
      snapshot(document(1, "ACGTACGT")),
    );
    const unselected = renderHistoryGraphMarkup(history, null);
    expect(unselected).not.toContain('data-testid="history-selection-overlay-slot"');
    const selected = renderHistoryGraphMarkup(history, "root");
    const slotStart = selected.indexOf('data-testid="history-selection-overlay-slot"');
    expect(slotStart).toBeGreaterThanOrEqual(0);
    const slotTagEnd = selected.indexOf(">", slotStart);
    const slotTag = selected.slice(slotStart, slotTagEnd);
    expect(slotTag).not.toContain(`min-height:${String(SELECTION_OVERLAY_RESERVED_HEIGHT)}px`);
    expect(slotTag).not.toContain(`height:${String(SELECTION_OVERLAY_RESERVED_HEIGHT)}px`);
  });

  it("fixes the large-graph selection overlay slot height when no primer inspection is open", () => {
    const history = largeChainHistory(LARGE_GRAPH_PREVIEW_THRESHOLD + 2);
    const selected = renderHistoryGraphMarkup(history, "event-1");
    const slotStart = selected.indexOf('data-testid="history-selection-overlay-slot"');
    expect(slotStart).toBeGreaterThanOrEqual(0);
    const slotTagEnd = selected.indexOf(">", slotStart);
    expect(slotTagEnd).toBeGreaterThan(slotStart);
    const slotTag = selected.slice(slotStart, slotTagEnd);
    expect(slotTag).toContain(`min-height:${String(SELECTION_OVERLAY_RESERVED_HEIGHT)}px`);
    expect(slotTag).toMatch(
      new RegExp(`(?:^|;)height:${String(SELECTION_OVERLAY_RESERVED_HEIGHT)}px`),
    );
    const unselected = renderHistoryGraphMarkup(history, null);
    const unselectedSlotStart = unselected.indexOf('data-testid="history-selection-overlay-slot"');
    const unselectedSlotEnd = unselected.indexOf(">", unselectedSlotStart);
    expect(unselected.slice(unselectedSlotStart, unselectedSlotEnd)).toMatch(
      new RegExp(`(?:^|;)height:${String(SELECTION_OVERLAY_RESERVED_HEIGHT)}px`),
    );
  });

  it("omits 0 bp for an unavailable snapshot while keeping the refusal disclosure", () => {
    const unavailable: HistoryState = {
      kind: "snapshot",
      availability: "unavailable",
      stateId: "unavailable-root-state",
      sourceId: "source-doc-1",
      documentId: "doc-1",
      revision: 0,
      reason: "snapshot unavailable",
    };
    const history = twoEventHistory(unavailable, snapshot(document(1, "ACGTACGT")));
    const html = renderHistoryGraphMarkup(history, null);
    expect(html).toContain('data-testid="history-node-unresolved"');
    expect(html).toContain('data-refusal-code="history.snapshot-unavailable"');
    expect(html).toContain("recorded snapshot is unavailable");
    expect(html).not.toContain(">0 bp<");
    expect(html).toContain(">8 bp<");
  });

  it("defers most large-graph maps while keeping every treeitem and caption", () => {
    const history = largeChainHistory(LARGE_GRAPH_PREVIEW_THRESHOLD + 2);
    const html = renderHistoryGraphMarkup(history, null);
    expect((html.match(/data-testid="history-event"/g) ?? []).length).toBe(
      LARGE_GRAPH_PREVIEW_THRESHOLD + 2,
    );
    expect((html.match(/data-testid="history-operation-panel"/g) ?? []).length).toBe(
      LARGE_GRAPH_PREVIEW_THRESHOLD + 2,
    );
    expect((html.match(/role="treeitem"/g) ?? []).length).toBe(LARGE_GRAPH_PREVIEW_THRESHOLD + 2);
    expect((html.match(/tabindex="0"/g) ?? []).length).toBe(1);
    expect(html).toContain('data-testid="history-product-map"');
    expect((html.match(/data-testid="history-node-map"/g) ?? []).length).toBe(
      LARGE_GRAPH_PREVIEW_THRESHOLD,
    );
    expect((html.match(/data-testid="history-map-deferred"/g) ?? []).length).toBe(
      LARGE_GRAPH_PREVIEW_THRESHOLD,
    );
    expect((html.match(/data-map-deferred="true"/g) ?? []).length).toBe(
      LARGE_GRAPH_PREVIEW_THRESHOLD,
    );
    // An unavailable output keeps its explicit refusal instead of a deferred map.
    expect((html.match(/data-testid="history-node-unresolved"/g) ?? []).length).toBe(1);
    expect(html).toContain("Map deferred");
  });

  it("mounts the selected large-graph map and keeps its action and selection state", () => {
    const history = largeChainHistory(LARGE_GRAPH_PREVIEW_THRESHOLD + 2);
    const html = renderHistoryGraphMarkup(history, "event-1");
    expect((html.match(/data-testid="history-node-map"/g) ?? []).length).toBe(
      LARGE_GRAPH_PREVIEW_THRESHOLD,
    );
    expect((html.match(/data-testid="history-map-deferred"/g) ?? []).length).toBe(
      LARGE_GRAPH_PREVIEW_THRESHOLD - 1,
    );
    const selectedIndex = html.indexOf('data-event-id="event-1"');
    expect(selectedIndex).toBeGreaterThanOrEqual(0);
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('data-testid="history-event-actions"');
    expect(html).toContain('data-testid="history-open-ancestor"');
    expect((html.match(/data-testid="history-event"/g) ?? []).length).toBe(
      LARGE_GRAPH_PREVIEW_THRESHOLD + 2,
    );
  });
});

describe("History Colors on the live map", () => {
  beforeEach(() => {
    historyHighlights.reset();
  });

  it("maps the current event's product spans to red and blue layers", () => {
    const live = document(1, "ACAAAACGT");
    const history = graph(
      [
        event("root", 0, { children: ["edit"], outputs: [snapshot(document(0, "ACGTACGT"))] }),
        event("edit", 1, {
          parents: ["root"],
          outputs: [snapshot(live)],
          parameters: replaceParameters,
        }),
      ],
      "edit",
    );
    const entry = historyHighlightForSelection({ kind: "history", id: "edit" }, live, history);
    expect(entry?.eventId).toBe("edit");
    expect(entry?.layers).toEqual([
      {
        start: 2,
        end: 3,
        color: HISTORY_REPLACED_COLOR,
        className: "history-color--replaced",
        hideCarets: true,
        hideTitle: true,
      },
      {
        start: 2,
        end: 4,
        color: HISTORY_INSERTED_COLOR,
        className: "history-color--inserted",
        hideCarets: true,
        hideTitle: true,
      },
    ]);
  });

  it("does not paint an ancestor's coordinates on the live product", () => {
    const live = document(1, "ACAAAACGT");
    const history = graph(
      [
        event("root", 0, { children: ["edit"] }),
        event("edit", 1, {
          parents: ["root"],
          outputs: [snapshot(live)],
          parameters: replaceParameters,
        }),
      ],
      "edit",
    );
    const entry = historyHighlightForSelection({ kind: "history", id: "root" }, live, history);
    expect(entry?.layers).toEqual([]);
  });

  it("does not paint an ancestor that only shares the live document revision", () => {
    const rootState = snapshot(document(0, "ACGTACGTAC"));
    const ancestorState = snapshot(document(1, "ACGTACGTAA"));
    const live = document(1, "ACAAAACGTAC");
    const liveState = snapshot(live);
    const history = graph(
      [
        event("root", 0, { children: ["ancestor"], outputs: [rootState] }),
        event("ancestor", 1, {
          parents: ["root"],
          children: ["current"],
          inputs: [rootState],
          outputs: [ancestorState],
          parameters: replaceParameters,
        }),
        event("current", 1, {
          parents: ["ancestor"],
          inputs: [ancestorState],
          outputs: [liveState],
        }),
      ],
      "current",
    );
    const entry = historyHighlightForSelection({ kind: "history", id: "ancestor" }, live, history);
    expect(entry?.eventId).toBe("ancestor");
    expect(entry?.layers).toEqual([]);
  });

  it("returns null for a non-history selection so the caller clears the entry", () => {
    const live = document(1, "ACAAAACGT");
    const history = graph([event("root", 0)], "root");
    const feature: EntityRef = { kind: "feature", id: "f1" };
    expect(historyHighlightForSelection(feature, live, history)).toBeNull();
    expect(historyHighlightForSelection(null, live, history)).toBeNull();
  });

  it("scopes entries per document and notifies only the changed document", () => {
    const seen: string[] = [];
    const unsubscribe = historyHighlights.subscribe((documentId) => seen.push(documentId));
    historyHighlights.apply("doc-1", "edit", []);
    historyHighlights.apply("doc-2", "other", []);
    expect(historyHighlights.eventIdFor("doc-1")).toBe("edit");
    expect(historyHighlights.eventIdFor("doc-2")).toBe("other");
    historyHighlights.clear("doc-1");
    expect(historyHighlights.layersFor("doc-1")).toEqual([]);
    expect(historyHighlights.eventIdFor("doc-2")).toBe("other");
    expect(seen).toEqual(["doc-1", "doc-2", "doc-1"]);
    unsubscribe();
  });
});
