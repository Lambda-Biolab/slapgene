import type {
  Feature,
  FeatureLocation,
  HistoryEvent,
  HistoryGraph,
  MoleculeDocument,
  Primer,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";
import {
  buildFeatureRows,
  buildHistoryRows,
  buildPrimerRows,
  featureSpans,
  formatFeatureLocation,
  formatHistoryState,
  formatPrimerBinding,
  formatPrimerBindingStrand,
  orderRows,
  primerBindingState,
  resolvePrimerRowBinding,
  selectionRange,
  sortByNumbers,
  sortByStrings,
} from "../../src/renderer/src/tables";

/** 20 bp, unique in every fixture below; the same sequence the E2E adds. */
const FORWARD_PRIMER = "ACAGGAAACGCTTCGCTCGC";

function documentWith(
  residues: string,
  topology: MoleculeDocument["topology"] = "linear",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-1",
    revision: 0,
    name: "fixture",
    molecule: "dna",
    topology,
    strandedness: "double",
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function feature(id: string, name: string, location: FeatureLocation): Feature {
  return {
    id,
    name,
    type: "misc_feature",
    strand: "forward",
    location,
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(sequence: string, metadata: Primer["metadata"] = {}): Primer {
  return {
    id: `primer-${sequence}`,
    name: `primer ${sequence}`,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata,
  };
}

function event(id: string, revision: number, label: string): HistoryEvent {
  return {
    id,
    branchId: "branch-1",
    parents: [],
    children: [],
    operation: {
      operationId: `${id}-operation`,
      label,
      parameters: {},
      execution: { kind: "root" },
    },
    author: "Ada",
    timestamp: "2026-01-02T03:04:05.000Z",
    revision,
    inputs: [],
    outputStateIds: [`${id}-state`],
    legacyBlocks: [],
  };
}

function eventState(id: string, revision: number) {
  return {
    kind: "snapshot" as const,
    availability: "available" as const,
    stateId: `${id}-state`,
    sourceId: "source-main",
    documentId: "doc-1",
    revision,
    document: { ...documentWith("ACGT"), revision },
  };
}

describe("document tables", () => {
  it("formats single, joined and circular-wrap feature locations without losing segment order", () => {
    expect(formatFeatureLocation({ kind: "single", segments: [{ start: 0, end: 30 }] })).toBe(
      "0–30",
    );
    expect(
      formatFeatureLocation({
        kind: "joined",
        segments: [
          { start: 60, end: 70 },
          { start: 40, end: 50 },
        ],
      }),
    ).toBe("join(60–70, 40–50)");
    expect(
      formatFeatureLocation({
        kind: "circular-wrap",
        segments: [
          { start: 200, end: 240 },
          { start: 0, end: 10 },
        ],
      }),
    ).toBe("wrap(200–240, 0–10)");
  });

  it("displays a wrap length arm first whichever arm order is stored", () => {
    expect(
      formatFeatureLocation({
        kind: "circular-wrap",
        segments: [
          { start: 0, end: 5 },
          { start: 230, end: 240 },
        ],
      }),
    ).toBe("wrap(230–240, 0–5)");
  });

  it("converts every feature segment into a core half-open span", () => {
    expect(
      featureSpans({
        kind: "joined",
        segments: [
          { start: 60, end: 70 },
          { start: 40, end: 50 },
        ],
      }),
    ).toEqual([
      { kind: "range", start: 60, end: 70 },
      { kind: "range", start: 40, end: 50 },
    ]);
  });

  it("shows the stored span when the recorded site still matches the residues", () => {
    const document = documentWith(`${"T".repeat(10)}${FORWARD_PRIMER}${"A".repeat(50)}`);
    const recorded = primer(FORWARD_PRIMER, {
      snapgene: {
        bindingSite: { location: "10-29", boundStrand: "0", attributes: {} },
      },
    });
    const resolved = resolvePrimerRowBinding(recorded, document);
    expect(resolved.refusal).toBeNull();
    expect(resolved.binding).toEqual({
      span: { kind: "range", start: 10, end: 30 },
      strand: "forward",
      source: "file",
      healed: null,
      matchCount: 1,
    });
    expect(formatPrimerBinding(resolved)).toBe("10–30");
    expect(primerBindingState(resolved)).toBe("stored");

    const row = buildPrimerRows([recorded], document)[0];
    expect(row?.bindingState).toBe("stored");
    expect(row?.bindingHint).toBe("stored");
    expect(row?.strandLabel).toBe("forward strand");
  });

  it("reads a reverse-strand site through the resolver, not a local parser", () => {
    const document = documentWith(
      `${"T".repeat(10)}${FORWARD_PRIMER}${"A".repeat(20)}${"TGGCCCGCATAGTAAATAGG"}${"A".repeat(10)}`,
    );
    const reverse = primer("CCTATTTACTATGCGGGCCA", {
      snapgene: { bindingSite: { location: "50-69", boundStrand: "1" } },
    });
    const resolved = resolvePrimerRowBinding(reverse, document);
    expect(resolved.binding?.span).toEqual({ kind: "range", start: 50, end: 70 });
    expect(resolved.binding?.strand).toBe("reverse");
    expect(formatPrimerBindingStrand(resolved)).toBe("reverse strand");
  });

  it("shows the healed span and the stored record when an edit made the site stale", () => {
    const document = documentWith(
      `${"A".repeat(10)}${"GGGGGGGGGG"}${FORWARD_PRIMER}${"A".repeat(60)}`,
    );
    const stale = primer(FORWARD_PRIMER, {
      snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } },
    });
    const resolved = resolvePrimerRowBinding(stale, document);
    expect(resolved.refusal).toBeNull();
    expect(resolved.binding?.span).toEqual({ kind: "range", start: 20, end: 40 });
    expect(resolved.binding?.source).toBe("sequence");
    expect(resolved.binding?.healed).toEqual({
      path: "metadata.snapgene.bindingSite",
      storedLabel: "10-29",
      derivedLabel: "20-39",
      matchCount: 1,
    });
    expect(primerBindingState(resolved)).toBe("healed");
    expect(formatPrimerBinding(resolved)).toBe("20–40");

    const row = buildPrimerRows([stale], document)[0];
    expect(row?.bindingState).toBe("healed");
    expect(row?.bindingHint).toBe("healed from 10-29");
    expect(row?.bindingTitle).toContain("still stores 10-29");
  });

  it("names the refusal instead of showing a stale span when the site is gone", () => {
    const document = documentWith("A".repeat(100));
    const orphan = primer(FORWARD_PRIMER, {
      snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } },
    });
    const resolved = resolvePrimerRowBinding(orphan, document);
    expect(resolved.binding).toBeNull();
    expect(resolved.refusal?.code).toBe("adapter.primer-binding-stale");
    expect(primerBindingState(resolved)).toBe("refused");
    expect(formatPrimerBinding(resolved)).toBe("not drawn");

    const row = buildPrimerRows([orphan], document)[0];
    expect(row?.bindingState).toBe("refused");
    expect(row?.bindingLabel).toBe("not drawn");
    expect(row?.bindingHint).toBe("adapter.primer-binding-stale");
    expect(row?.strandLabel).toBe("not drawn");
    expect(row?.bindingTitle).toContain("is not drawn");
  });

  it("reports a primer with no stored binding as not recorded, without guessing", () => {
    const document = documentWith("AAAACCCCGGGG");
    const unmapped = primer("CCCC");
    const resolved = resolvePrimerRowBinding(unmapped, document);
    expect(resolved.binding).toBeNull();
    expect(resolved.refusal?.code).toBe("adapter.primer-binding-unavailable");
    expect(primerBindingState(resolved)).toBe("absent");
    expect(formatPrimerBinding(resolved)).toBe("not recorded");

    const row = buildPrimerRows([unmapped], document)[0];
    expect(row?.binding).toBeNull();
    expect(row?.bindingLabel).toBe("not recorded");
    expect(row?.bindingHint).toBe("");
    expect(row?.strandLabel).toBe("unbound");
  });

  it("accepts the adapter's legacy half-open metadata.binding convention", () => {
    const document = documentWith("AAAACCCCGGGG");
    const legacy = primer("CCCC", { binding: { start: 4, end: 8, strand: "forward" } });
    const resolved = resolvePrimerRowBinding(legacy, document);
    expect(resolved.binding?.span).toEqual({ kind: "range", start: 4, end: 8 });
    expect(resolved.binding?.source).toBe("file");
  });

  it("sorts and filters rows stably by the requested column", () => {
    const rows = [
      { id: "b", name: "beta" },
      { id: "a", name: "alpha" },
      { id: "c", name: "alpha" },
    ];
    const ascending = orderRows(
      rows,
      "",
      (row) => row.name,
      (left, right) => sortByStrings(left.name, right.name, "ascending"),
    );
    expect(ascending.map((row) => row.id)).toEqual(["a", "c", "b"]);
    const descending = orderRows(
      rows,
      "",
      (row) => row.name,
      (left, right) => sortByStrings(left.name, right.name, "descending"),
    );
    expect(descending.map((row) => row.id)).toEqual(["b", "a", "c"]);
    const filtered = orderRows(rows, "alp", (row) => row.name, null);
    expect(filtered.map((row) => row.id)).toEqual(["a", "c"]);
  });

  it("sorts numeric columns in both directions", () => {
    expect(sortByNumbers(1, 2, "ascending")).toBeLessThan(0);
    expect(sortByNumbers(1, 2, "descending")).toBeGreaterThan(0);
  });

  it("extends a shift-selection range across the visible row order", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    expect(selectionRange(rows, "b", "d", true)).toEqual(["b", "c", "d"]);
    expect(selectionRange(rows, "d", "b", true)).toEqual(["b", "c", "d"]);
    expect(selectionRange(rows, "b", "c", false)).toEqual(["c"]);
    expect(selectionRange(rows, null, "c", true)).toEqual(["c"]);
  });

  it("builds feature and History rows from the canonical objects", () => {
    const features = [
      feature("f1", "repeat qual", { kind: "single", segments: [{ start: 0, end: 30 }] }),
    ];
    expect(buildFeatureRows(features)[0]).toMatchObject({
      id: "f1",
      name: "repeat qual",
      locationLabel: "0–30",
      locationKind: "single",
      start: 0,
    });

    const history: HistoryGraph = {
      schemaVersion: 2,
      documentId: "doc-1",
      states: [eventState("e2", 2), eventState("e1", 0)],
      events: [event("e2", 2, "Insert AC"), event("e1", 0, "Initial")],
      branches: [{ id: "branch-1", name: "main", headEventId: "e2", createdAt: null }],
      currentBranchId: "branch-1",
      currentEventId: "e2",
      currentStateId: "e2-state",
    };
    expect(buildHistoryRows(history).map((row) => row.revision)).toEqual([2, 0]);
    const output = history.states[0];
    expect(output).toBeDefined();
    if (output !== undefined) {
      expect(formatHistoryState(output)).toContain('snapshot "fixture" rev 2');
    }
  });
});
