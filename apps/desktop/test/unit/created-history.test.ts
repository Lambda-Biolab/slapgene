import {
  createRootHistory,
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  type ProvenanceRecord,
  type Timestamp,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { appendCreatedHistory, createdDocumentHistory } from "../../src/main/created-history";
import { assertDefined } from "./helpers/assertions";

const NOW = "2026-01-02T03:04:05.000Z" as Timestamp;

function document() {
  return moleculeDocumentFromDraft({
    documentId: "doc-pcr",
    name: "PCR product",
    molecule: "dna",
    topology: "linear",
    residues: "ACGTACGT",
  });
}

function record(
  detail: ProvenanceRecord["detail"],
  timestamp: Timestamp | null = null,
): ProvenanceRecord {
  return {
    id: "pcr:1",
    source: "PCR amplification: T · F / R, Taq polymerase · 8 bp",
    timestamp,
    detail,
  };
}

const REQUEST = {
  history: {
    label: "PCR amplification: T · F / R, Taq polymerase · 8 bp",
    parameters: { template: "T", forwardPrimer: "F", reversePrimer: "R", polymerase: "Taq" },
  },
};

describe("created document history", () => {
  it("appends the provenance's History node after the Initial root", () => {
    const graph = assertDefined(
      createdDocumentHistory(document(), [record(REQUEST)], NOW),
      "created history",
    );

    expect(graph.events.map((event) => event.operation.label)).toEqual([
      "Initial",
      "PCR amplification: T · F / R, Taq polymerase · 8 bp",
    ]);
    const root = assertDefined(graph.events[0], "root event");
    const node = assertDefined(graph.events[1], "provenance node");
    expect(root.parents).toEqual([]);
    expect(root.children).toEqual([node.id]);
    expect(root.operation.execution).toEqual({ kind: "root" });
    expect(node.parents).toEqual([root.id]);
    expect(node.operation.parameters).toEqual(REQUEST.history.parameters);
    expect(node.author).toBe("SlapGene Core");
    expect(node.revision).toBe(0);
    const stateById = new Map(graph.states.map((state) => [state.stateId, state] as const));
    const nodeStateId = assertDefined(node.outputStateIds[0], "node output state");
    expect(stateById.get(nodeStateId)).toMatchObject({
      kind: "snapshot",
      availability: "available",
      document: document(),
    });
    expect(node.inputs.map((occurrence) => occurrence.stateId)).toEqual(root.outputStateIds);
    expect(graph.currentEventId).toBe(node.id);
    expect(graph.currentStateId).toBe(nodeStateId);
    expect(graph.branches.map((branch) => branch.name)).toEqual(["main"]);
    // The frozen contract accepts it.
    expect(parseHistoryGraph(graph).ok).toBe(true);
  });

  it("uses the provenance timestamp when it has one", () => {
    const at = "2026-02-03T04:05:06.000Z" as Timestamp;
    const graph = createdDocumentHistory(document(), [record(REQUEST, at)], NOW);
    expect(graph?.events[1]?.timestamp).toBe(at);
    expect(graph?.events[0]?.timestamp).toBe(NOW);
  });

  it("returns null when no provenance record asks for a node", () => {
    expect(createdDocumentHistory(document(), [], NOW)).toBeNull();
    expect(
      createdDocumentHistory(
        document(),
        [
          record({ operation: "cloning-digest", template: "T" }),
          record({ history: { label: "", parameters: {} } }),
          record({ history: { label: "missing parameters" } }),
        ],
        NOW,
      ),
    ).toBeNull();
  });

  it("chains several requested nodes in provenance order", () => {
    const graph = createdDocumentHistory(
      document(),
      [record(REQUEST), record({ ...REQUEST, history: { ...REQUEST.history, label: "second" } })],
      NOW,
    );
    expect(graph?.events.map((event) => event.operation.label)).toEqual([
      "Initial",
      REQUEST.history.label,
      "second",
    ]);
    expect(graph?.currentEventId).toBe(graph?.events[2]?.id);
    expect(parseHistoryGraph(graph ?? {}).ok).toBe(true);
  });
});

describe("append a provenance node under a creation root", () => {
  function creationRoot(label: string) {
    const roots = createRootHistory(document(), {
      now: () => NOW,
      nextId: (prefix: string) => `${prefix}_root`,
      author: "SlapGene",
    });
    const root = roots.events[0];
    if (root === undefined) throw new Error("no root event");
    return {
      ...roots,
      events: [
        {
          ...root,
          operation: { ...root.operation, label, parameters: { operation: "pcr-amplification" } },
        },
      ],
    };
  }

  const GIBSON = {
    history: {
      label: "GIBSON ASSEMBLY: Insert at SmaI (64), Overlap and insert 1..60 · 260 bp",
      parameters: {
        operation: "gibson-assembly",
        sources: [
          { name: "GIBSON_VEC", role: "vector", productSpan: { start: 0, end: 200 } },
          { name: "GIBSON_INS", role: "insert", productSpan: { start: 200, end: 260 } },
        ],
      },
    },
  };

  it("chains the PCR root to the GIBSON child on the same branch", () => {
    const rootLabel = "PCR amplification: GIBSON_INS · F / R · 140 bp";
    const graph = appendCreatedHistory(creationRoot(rootLabel), document(), [record(GIBSON)], NOW);
    const created = assertDefined(graph, "chained history");
    expect(created.events.map((event) => event.operation.label)).toEqual([
      rootLabel,
      GIBSON.history.label,
    ]);
    const root = assertDefined(created.events[0], "root event");
    const child = assertDefined(created.events[1], "GIBSON child");
    expect(root.parents).toEqual([]);
    expect(root.children).toEqual([child.id]);
    expect(child.parents).toEqual([root.id]);
    expect(child.children).toEqual([]);
    // Core forbids one event mixing document ids, so the vector and insert
    // stay in parameters.sources; the one input occurrence names the creation
    // root's state and the output is the revision-0 snapshot.
    expect(child.inputs.map((occurrence) => occurrence.stateId)).toEqual(root.outputStateIds);
    const stateById = new Map(created.states.map((state) => [state.stateId, state] as const));
    const childStateId = assertDefined(child.outputStateIds[0], "child output state");
    expect(stateById.get(childStateId)).toMatchObject({
      kind: "snapshot",
      availability: "available",
      document: document(),
    });
    expect(child.operation.parameters).toEqual(GIBSON.history.parameters);
    expect(child.revision).toBe(0);
    expect(assertDefined(created.branches[0], "main branch").headEventId).toBe(child.id);
    expect(created.currentEventId).toBe(child.id);
    expect(created.currentStateId).toBe(childStateId);
    expect(parseHistoryGraph(created).ok).toBe(true);
  });

  it("returns the creation root unchanged when no record asks for a node", () => {
    const root = creationRoot("Initial");
    const graph = appendCreatedHistory(root, document(), [], NOW);
    expect(graph).toBe(root);
    expect(
      appendCreatedHistory(root, document(), [record({ operation: "cloning-digest" })], NOW),
    ).toBe(root);
  });

  it("returns null when the root cannot be extended, leaving the caller's valid graph", () => {
    const root = creationRoot("Initial");
    const broken = {
      ...root,
      branches: root.branches.map((branch) => ({ ...branch, headEventId: "missing" })),
    };
    expect(appendCreatedHistory(broken, document(), [record(GIBSON)], NOW)).toBeNull();
  });
});
