import {
  moleculeDocumentFromDraft,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
  type Timestamp,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  captionSizeKey,
  graphGeometry,
  STACK_CAPTION_GAP,
  type NodeBox,
} from "../../src/renderer/src/history-graph-geometry";
import { buildHistoryGraphModel } from "../../src/renderer/src/history-graph-model";
import {
  initialMountedPreviewIds,
  visiblePreviewNodeIds,
} from "../../src/renderer/src/history-graph-render";
import { assertDefined } from "./helpers/assertions";

const AT = "2026-01-01T00:00:00Z" as Timestamp;
const LARGE_GRAPH_PREVIEW_BUDGET = 8;

function circularDocument(revision: number, name: string): MoleculeDocument {
  return {
    ...moleculeDocumentFromDraft({
      documentId: "doc-dense",
      name,
      molecule: "dna",
      topology: "circular",
      residues: "ACGT",
    }),
    revision,
  };
}

function denseAnnotatedLinearDocument(revision: number, name: string): MoleculeDocument {
  const features = Array.from({ length: 18 }, (_, index) => ({
    id: `dense-f${String(index)}`,
    name: `Dense annotated feature ${String(index)}`,
    type: "CDS",
    strand: "forward" as const,
    location: {
      kind: "single" as const,
      segments: [{ start: 0, end: 10 }],
    },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  }));
  const primers = Array.from({ length: 4 }, (_, index) => ({
    id: `dense-p${String(index)}`,
    name: `Dense annotated primer ${String(index)}`,
    sequence: "ACGTACGTAC",
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  }));
  return {
    ...moleculeDocumentFromDraft({
      documentId: "doc-dense",
      name,
      molecule: "dna",
      topology: "linear",
      residues: "ACGTACGTAC",
      features,
      primers,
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
    stateId: `dense-state-${String(snapshotCounter)}`,
    sourceId: `source-${value.documentId}`,
    documentId: value.documentId,
    revision: value.revision,
    document: value,
  };
}

const eventStates = new WeakMap<HistoryEvent, readonly HistoryState[]>();

function denseEvent(
  id: string,
  revision: number,
  parents: readonly string[],
  documentFor: (revision: number, name: string) => MoleculeDocument = circularDocument,
): HistoryEvent {
  const output = snapshot(documentFor(revision, `fixture ${String(revision)}`));
  const result: HistoryEvent = {
    id,
    branchId: "branch-main",
    parents,
    children: [],
    operation: {
      operationId: `${id}-operation`,
      label: id,
      parameters: {},
      execution: parents.length === 0 ? { kind: "root" } : { kind: "unavailable", reason: null },
    },
    author: "Author",
    timestamp: AT,
    revision,
    inputs: [],
    outputStateIds: [output.stateId],
    legacyBlocks: [],
  };
  eventStates.set(result, [output]);
  return result;
}

function denseGraph(events: readonly HistoryEvent[], currentEventId: string): HistoryGraph {
  const states: HistoryState[] = [];
  for (const entry of events) states.push(...(eventStates.get(entry) ?? []));
  const current = events.find((entry) => entry.id === currentEventId);
  return {
    schemaVersion: 2,
    documentId: "doc-dense",
    states,
    events,
    branches: [{ id: "branch-main", name: "main", headEventId: currentEventId, createdAt: AT }],
    currentBranchId: "branch-main",
    currentEventId,
    currentStateId: current?.outputStateIds[0] ?? "",
  };
}

// Same branching shape as the dense native P1302 History: ten visual rows
// spanning five columns force captions beneath the maps at this pane width.
const P1302_PARENTS = [
  [],
  [0],
  [],
  [2],
  [3],
  [4],
  [],
  [6],
  [],
  [8],
  [9],
  [10],
  [11],
  [12],
  [13],
  [14],
  [7, 15],
  [1, 5, 16],
] as const;

describe("history graph stacked captions", () => {
  function denseStackedModel() {
    const events = P1302_PARENTS.map((parents, index) =>
      denseEvent(
        `event-${String(index)}`,
        index,
        parents.map((parent) => `event-${String(parent)}`),
      ),
    );
    return buildHistoryGraphModel(denseGraph(events, "event-17"));
  }

  it("expands below-map rows to fit measured captions instead of overlapping them", () => {
    const model = denseStackedModel();
    expect(model.maxRow).toBe(9);
    expect(model.minColumn).toBeCloseTo(-1.25);
    expect(model.maxColumn).toBeCloseTo(1.75);
    const liveDocument = circularDocument(17, "dense product");
    const captionSizes = new Map([
      [captionSizeKey("event-17", false), { width: 125, height: 240 }],
      [captionSizeKey("event-0", false), { width: 125, height: 180 }],
    ]);
    const geometry = graphGeometry(
      model,
      { width: 700, height: 560 },
      liveDocument,
      new Map(),
      captionSizes,
      false,
    );
    const product = assertDefined(geometry.boxes.get("event-17"), "product box");
    const rowTwoNode = assertDefined(geometry.boxes.get("event-0"), "row two node");
    const rowTwoSibling = assertDefined(geometry.boxes.get("event-7"), "row two sibling");
    const rowOneNode = assertDefined(geometry.boxes.get("event-1"), "row one node");
    // Validate the reproduction setup: the pane is dense enough for below captions.
    expect(product.captionMode).toBe("below");
    expect(product.captionWidth).toBe(125);

    expect(product.captionHeight).toBeGreaterThanOrEqual(240);
    expect(rowTwoNode.captionHeight).toBeGreaterThanOrEqual(180);
    // Every node in a row shares the tallest measured caption slot in that row.
    expect(rowTwoSibling.captionHeight).toBeGreaterThanOrEqual(180);
    // The taller product row shifts later rows down without overlapping them.
    expect(rowOneNode.top).toBeGreaterThanOrEqual(product.top + product.height);
  });

  it("gives a three-row tree the wide caption band and reserves its measured captions", () => {
    const events = [0, 1, 2].map((revision) =>
      denseEvent(
        `three-row-${String(revision)}`,
        revision,
        revision === 0 ? [] : [`three-row-${String(revision - 1)}`],
      ),
    );
    const model = buildHistoryGraphModel(denseGraph(events, "three-row-2"));
    expect(model.maxRow).toBe(2);
    const liveDocument = circularDocument(2, "three-row product");
    const area = { width: 338, height: 323 };
    const probe = graphGeometry(model, area, liveDocument, new Map(), new Map(), true);
    const probeRoot = assertDefined(probe.boxes.get("three-row-0"), "three-row probe root");
    // A three-row tree can spend on a wide caption without losing the readable
    // map floor; 960x640 long labels need that width to avoid an extra wrap.
    expect(probeRoot.captionWidth).toBe(220);
    expect(probeRoot.mapWidth).toBeGreaterThanOrEqual(75);
    const measuredHeights = new Map([
      ["three-row-0", 106.4],
      ["three-row-1", 79.2],
      ["three-row-2", 87.7],
    ]);
    const captionSizes = new Map(
      model.nodes.map((node) => [
        captionSizeKey(node.event.id, true),
        { width: probeRoot.captionWidth, height: measuredHeights.get(node.event.id) ?? 0 },
      ]),
    );
    const geometry = graphGeometry(model, area, liveDocument, new Map(), captionSizes, true);
    for (const node of model.nodes) {
      const box = assertDefined(geometry.boxes.get(node.event.id), `${node.event.id} box`);
      expect(
        box.height,
        `${node.event.id} row reserves its measured caption height`,
      ).toBeGreaterThanOrEqual(measuredHeights.get(node.event.id) ?? 0);
    }
  });

  it("reserves measured linear frames and dense annotated captions across ten rows and five columns", () => {
    const events = P1302_PARENTS.map((parents, index) =>
      denseEvent(
        `event-${String(index)}`,
        index,
        parents.map((parent) => `event-${String(parent)}`),
        denseAnnotatedLinearDocument,
      ),
    );
    const model = buildHistoryGraphModel(denseGraph(events, "event-17"));
    expect(model.maxRow).toBe(9);
    expect(model.minColumn).toBeCloseTo(-1.25);
    expect(model.maxColumn).toBeCloseTo(1.75);
    const liveDocument = denseAnnotatedLinearDocument(17, "dense annotated product");
    const frameHeights = new Map(
      model.nodes.map((node) => [node.event.id, node.event.id === "event-17" ? 190.5 : 139.5]),
    );
    const measuredCaption = 262.5;
    const cases = [
      { width: 700, height: 560, captionWidth: 125, mode: "below" as const },
      { width: 1600, height: 560, captionWidth: 150, mode: "side" as const },
    ];
    for (const pane of cases) {
      assertDensePaneFits(model, liveDocument, frameHeights, pane, measuredCaption);
    }
  });

  it("keeps small-tree linear frames on measured or fallback heights", () => {
    const events = P1302_PARENTS.slice(0, 4).map((parents, index) =>
      denseEvent(
        `event-${String(index)}`,
        index,
        parents.map((parent) => `event-${String(parent)}`),
        denseAnnotatedLinearDocument,
      ),
    );
    const model = buildHistoryGraphModel(denseGraph(events, "event-3"));
    expect(model.nodes.length).toBeLessThan(12);
    const liveDocument = denseAnnotatedLinearDocument(3, "small annotated product");
    const deferred = graphGeometry(
      model,
      { width: 700, height: 560 },
      liveDocument,
      new Map(),
      new Map(),
      false,
    );
    for (const node of model.nodes) {
      const box = assertDefined(deferred.boxes.get(node.event.id), `${node.event.id} box`);
      expect(box.mapHeight, `${node.event.id} fallback height`).toBe(45);
    }
  });

  it("keeps deferred and mounted linear previews geometrically identical", () => {
    const events = P1302_PARENTS.map((parents, index) =>
      denseEvent(
        `event-${String(index)}`,
        index,
        parents.map((parent) => `event-${String(parent)}`),
        denseAnnotatedLinearDocument,
      ),
    );
    const model = buildHistoryGraphModel(denseGraph(events, "event-17"));
    const liveDocument = denseAnnotatedLinearDocument(17, "dense annotated product");
    const area = { width: 700, height: 560 };
    // Eighteen overlapping features occupy eighteen OVE lanes: 23 base +
    // 5 margin + 18 years * 15 + 2 canvas border = 300px deterministic reserve.
    const expectedReserve = 300;
    const deferred = graphGeometry(model, area, liveDocument, new Map(), new Map(), false);
    for (const node of model.nodes) {
      const box = assertDefined(deferred.boxes.get(node.event.id), `${node.event.id} box`);
      expect(box.mapHeight, `${node.event.id} deterministic reserve`).toBe(expectedReserve);
    }
    const mountedSubset = new Map([
      ["event-0", expectedReserve],
      ["event-5", expectedReserve],
      ["event-17", expectedReserve],
    ]);
    const remounted = graphGeometry(model, area, liveDocument, mountedSubset, new Map(), false);
    expect(remounted.height).toBeCloseTo(deferred.height, 5);
    for (const node of model.nodes) {
      const deferredBox = assertDefined(deferred.boxes.get(node.event.id), `${node.event.id} box`);
      const remountedBox = assertDefined(
        remounted.boxes.get(node.event.id),
        `${node.event.id} box`,
      );
      expect(remountedBox.top).toBeCloseTo(deferredBox.top, 5);
      expect(remountedBox.height).toBeCloseTo(deferredBox.height, 5);
      expect(remountedBox.mapHeight).toBeCloseTo(deferredBox.mapHeight, 5);
    }
    const oversized = graphGeometry(
      model,
      area,
      liveDocument,
      new Map([["event-0", expectedReserve + 40]]),
      new Map(),
      false,
    );
    const oversizedBox = assertDefined(oversized.boxes.get("event-0"), "event-0 oversized box");
    expect(oversizedBox.mapHeight).toBe(expectedReserve + 40);
    expect(oversized.height).toBeGreaterThan(deferred.height);
  });
});

interface DensePaneCase {
  readonly width: number;
  readonly height: number;
  readonly captionWidth: number;
  readonly mode: "below" | "side";
}

interface RowBox {
  readonly top: number;
  readonly height: number;
}

function assertNodeBoxFits(
  box: NodeBox,
  measuredFrame: number,
  pane: DensePaneCase,
  measuredCaption: number,
): void {
  expect(box.captionMode).toBe(pane.mode);
  expect(box.mapHeight).toBeGreaterThanOrEqual(measuredFrame);
  expect(box.mapTop).toBeGreaterThanOrEqual(box.top - 0.001);
  expect(box.mapBottom).toBeLessThanOrEqual(box.top + box.height + 0.001);
  const minimumCaptionRow =
    pane.mode === "side" ? measuredCaption : box.mapHeight + box.captionHeight + STACK_CAPTION_GAP;
  expect(box.height).toBeGreaterThanOrEqual(minimumCaptionRow);
}

function recordRowBox(rowBoxes: Map<number, RowBox>, row: number, box: NodeBox): void {
  const existing = rowBoxes.get(row);
  if (existing === undefined) {
    rowBoxes.set(row, { top: box.top, height: box.height });
    return;
  }
  expect(box.top).toBe(existing.top);
  expect(box.height).toBe(existing.height);
}

function assertRowsDoNotOverlap(rowBoxes: ReadonlyMap<number, RowBox>): void {
  const ordered = [...rowBoxes.entries()].sort(([left], [right]) => left - right);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = assertDefined(ordered[index - 1], "previous row")[1];
    const current = assertDefined(ordered[index], "current row")[1];
    expect(current.top).toBeGreaterThanOrEqual(previous.top + previous.height);
  }
}

function assertDensePaneFits(
  model: ReturnType<typeof buildHistoryGraphModel>,
  liveDocument: MoleculeDocument,
  frameHeights: ReadonlyMap<string, number>,
  pane: DensePaneCase,
  measuredCaption: number,
): void {
  const captionSizes = new Map(
    model.nodes.map((node) => [
      captionSizeKey(node.event.id, false),
      { width: pane.captionWidth, height: measuredCaption },
    ]),
  );
  const geometry = graphGeometry(
    model,
    { width: pane.width, height: pane.height },
    liveDocument,
    frameHeights,
    captionSizes,
    false,
  );
  const rowBoxes = new Map<number, RowBox>();
  for (const node of model.nodes) {
    const box = assertDefined(geometry.boxes.get(node.event.id), `${node.event.id} box`);
    const measured = assertDefined(frameHeights.get(node.event.id), `${node.event.id} frame`);
    assertNodeBoxFits(box, measured, pane, measuredCaption);
    recordRowBox(rowBoxes, node.row, box);
  }
  assertRowsDoNotOverlap(rowBoxes);
  const maxBottom = Math.max(...[...geometry.boxes.values()].map((box) => box.top + box.height));
  expect(geometry.height).toBeCloseTo(maxBottom, 5);
}
describe("history graph deferred map previews", () => {
  function denseGeometry() {
    const events = P1302_PARENTS.map((parents, index) =>
      denseEvent(
        `event-${String(index)}`,
        index,
        parents.map((parent) => `event-${String(parent)}`),
      ),
    );
    const model = buildHistoryGraphModel(denseGraph(events, "event-17"));
    const geometry = graphGeometry(
      model,
      { width: 700, height: 560 },
      circularDocument(17, "dense product"),
      new Map(),
      new Map(),
      false,
    );
    return { model, geometry };
  }

  it("mounts only the product and selection before the visible budget runs", () => {
    const { model } = denseGeometry();
    expect([...initialMountedPreviewIds(model, null)]).toEqual(["event-17"]);
    expect([...initialMountedPreviewIds(model, "event-0")]).toEqual(["event-17", "event-0"]);
    expect([...initialMountedPreviewIds(model, "missing")]).toEqual(["event-17"]);
  });

  it("culls previews outside a panned viewport and includes the selection", () => {
    const { model, geometry } = denseGeometry();
    const viewport = { zoom: 1, offsetX: 0, offsetY: -geometry.height + 140 };
    const viewportSize = { width: geometry.width, height: 140 };
    const visible = visiblePreviewNodeIds({
      model,
      geometry,
      viewport,
      viewportSize,
      selectedId: null,
    });
    expect(visible[0]).toBe("event-17");
    expect(visible.length).toBeLessThanOrEqual(LARGE_GRAPH_PREVIEW_BUDGET);
    expect(new Set(visible).size).toBe(visible.length);
    const offscreen = model.nodes.find((node) => {
      if (node.event.id === "event-17" || !node.resolvable) return false;
      const box = geometry.boxes.get(node.event.id);
      if (box === undefined) return false;
      const top = box.top + viewport.offsetY;
      return top + box.height <= 0 || top >= viewportSize.height;
    });
    const offscreenId = assertDefined(offscreen, "offscreen node").event.id;
    expect(visible).not.toContain(offscreenId);

    const selectedVisible = visiblePreviewNodeIds({
      model,
      geometry,
      viewport,
      viewportSize,
      selectedId: offscreenId,
    });
    expect(selectedVisible[0]).toBe("event-17");
    expect(selectedVisible[1]).toBe(offscreenId);
    expect(selectedVisible.length).toBeLessThanOrEqual(LARGE_GRAPH_PREVIEW_BUDGET);
  });
});
