import type { GelLane } from "@slapgene/core";
import { describe, expect, it } from "vitest";
import {
  clearGelLane,
  duplicateGelLane,
  gelCollectionLayout,
  gelFileName,
  moveGelLane,
  moveGelSequence,
  type GelCollectionSuccess,
} from "../../src/renderer/src/gel-model";

const MARKER: GelLane = {
  id: "lane-marker",
  kind: "marker",
  label: "1 kb DNA Ladder",
  source: null,
  mode: "uncut",
  enzymes: [],
};

function sampleLane(id: string, label: string, overrides: Partial<GelLane> = {}): GelLane {
  return {
    id,
    kind: "sample",
    label,
    source: { name: label, residues: "AAAAGAATTCAAAAAGGATCCAAAAA", topology: "circular" },
    mode: "uncut",
    enzymes: [],
    ...overrides,
  };
}

const SAMPLE_A = sampleLane("lane-sample-1", "pGEL");
const SAMPLE_B = sampleLane("lane-sample-2", "pGEL digest", {
  mode: "digest",
  enzymes: ["EcoRI"],
});
const LANES: readonly GelLane[] = [MARKER, SAMPLE_A, SAMPLE_B];

function ids(lanes: readonly GelLane[]): string[] {
  return lanes.map((lane) => lane.id);
}

function labels(lanes: readonly GelLane[]): string[] {
  return lanes.map((lane) => lane.label);
}

describe("moveGelLane", () => {
  it("moves a lane to the first and last position", () => {
    const first = moveGelLane(LANES, "lane-sample-2", "first");
    expect(first.changed).toBe(true);
    expect(first.lanes.map((lane) => lane.id)).toEqual([
      "lane-sample-2",
      "lane-marker",
      "lane-sample-1",
    ]);
    expect(first.selectedLaneId).toBe("lane-sample-2");

    const last = moveGelLane(LANES, "lane-marker", "last");
    expect(last.changed).toBe(true);
    expect(last.selectedLaneId).toBe("lane-marker");
    expect(ids(last.lanes)).toEqual(["lane-sample-1", "lane-sample-2", "lane-marker"]);
    // The marker lane travels as the same object, with its label and geometry.
    expect(last.lanes[2]).toBe(MARKER);
  });

  it("moves a lane one position left and right", () => {
    const left = moveGelLane(LANES, "lane-sample-2", "left");
    expect(left.changed).toBe(true);
    expect(ids(left.lanes)).toEqual(["lane-marker", "lane-sample-2", "lane-sample-1"]);

    const right = moveGelLane(LANES, "lane-marker", "right");
    expect(right.changed).toBe(true);
    expect(ids(right.lanes)).toEqual(["lane-sample-1", "lane-marker", "lane-sample-2"]);
  });

  it("carries the lane object, its label and bands key untouched", () => {
    const moved = moveGelLane(LANES, "lane-sample-2", "first");
    const lane = moved.lanes[0];
    expect(lane).toBe(SAMPLE_B);
    expect(lane?.enzymes).toEqual(["EcoRI"]);
    expect(lane?.source).toEqual(SAMPLE_B.source);
  });

  it("reports boundary moves as no-ops and leaves the order unchanged", () => {
    for (const [laneId, direction] of [
      ["lane-marker", "first"],
      ["lane-sample-2", "last"],
      ["lane-marker", "left"],
      ["lane-sample-2", "right"],
      ["lane-does-not-exist", "left"],
    ] as const) {
      const result = moveGelLane(LANES, laneId, direction);
      expect(result.changed).toBe(false);
      expect(result.lanes).toEqual(LANES);
      expect(result.message).toBeNull();
      expect(result.selectedLaneId).toBe(laneId);
    }
    const noSelection = moveGelLane(LANES, null, "first");
    expect(noSelection.changed).toBe(false);
    expect(noSelection.lanes).toEqual(LANES);
  });
});

describe("duplicateGelLane", () => {
  it("inserts the copy directly after its source with a fresh id and label", () => {
    const result = duplicateGelLane(LANES, "lane-sample-1");
    expect(result.changed).toBe(true);
    expect(ids(result.lanes)).toEqual([
      "lane-marker",
      "lane-sample-1",
      "lane-sample-1-copy",
      "lane-sample-2",
    ]);
    expect(result.selectedLaneId).toBe("lane-sample-1-copy");

    const copy = result.lanes[2];
    expect(copy?.label).toBe("pGEL copy");
    expect(copy?.source).toEqual(SAMPLE_A.source);
    expect(copy?.mode).toBe(SAMPLE_A.mode);
    expect(copy?.enzymes).toEqual(SAMPLE_A.enzymes);
  });

  it("keeps ids and labels unique when the same lane is duplicated twice", () => {
    const once = duplicateGelLane(LANES, "lane-sample-1");
    const twice = duplicateGelLane(once.lanes, "lane-sample-1");
    // Each duplicate lands directly after the source, so the second copy sits
    // between the source and the first copy.
    expect(ids(twice.lanes)).toEqual([
      "lane-marker",
      "lane-sample-1",
      "lane-sample-1-copy-2",
      "lane-sample-1-copy",
      "lane-sample-2",
    ]);
    expect(labels(twice.lanes)).toEqual([
      "1 kb DNA Ladder",
      "pGEL",
      "pGEL copy 2",
      "pGEL copy",
      "pGEL digest",
    ]);
  });

  it("refuses the marker lane by name", () => {
    const result = duplicateGelLane(LANES, "lane-marker");
    expect(result.changed).toBe(false);
    expect(result.lanes).toEqual(LANES);
    expect(result.selectedLaneId).toBe("lane-marker");
    expect(result.message).toContain("marker lane");
  });

  it("refuses a thirteenth lane by name", () => {
    const full: GelLane[] = [
      MARKER,
      ...Array.from({ length: 11 }, (_, index) =>
        sampleLane(`lane-sample-${String(index + 1)}`, `sample ${String(index + 1)}`),
      ),
    ];
    expect(full).toHaveLength(12);
    const result = duplicateGelLane(full, "lane-sample-1");
    expect(result.changed).toBe(false);
    expect(result.lanes).toEqual(full);
    expect(result.message).toContain("12 lanes");
  });

  it("does not mutate the input lanes", () => {
    const before = structuredClone(LANES);
    const result = duplicateGelLane(LANES, "lane-sample-1");
    expect(result.lanes).not.toBe(LANES);
    expect(LANES).toEqual(before);
    expect(before).toEqual(LANES);
  });
});

describe("clearGelLane", () => {
  it("removes a sample lane by id and selects its neighbour", () => {
    const first = clearGelLane(LANES, "lane-sample-1");
    expect(first.changed).toBe(true);
    expect(ids(first.lanes)).toEqual(["lane-marker", "lane-sample-2"]);
    expect(first.selectedLaneId).toBe("lane-sample-2");

    const last = clearGelLane(LANES, "lane-sample-2");
    expect(last.changed).toBe(true);
    expect(ids(last.lanes)).toEqual(["lane-marker", "lane-sample-1"]);
    expect(last.selectedLaneId).toBe("lane-sample-1");
  });

  it("refuses the marker lane by name", () => {
    const result = clearGelLane(LANES, "lane-marker");
    expect(result.changed).toBe(false);
    expect(result.lanes).toEqual(LANES);
    expect(result.message).toContain("marker lane");
  });

  it("refuses the last sample lane because the gel contract needs one", () => {
    const result = clearGelLane([MARKER, SAMPLE_A], "lane-sample-1");
    expect(result.changed).toBe(false);
    expect(result.lanes).toEqual([MARKER, SAMPLE_A]);
    expect(result.message).toContain("at least one sample lane");
  });

  it("does not mutate the input lanes", () => {
    const before = structuredClone(LANES);
    const result = clearGelLane(LANES, "lane-sample-1");
    expect(result.lanes).not.toBe(LANES);
    expect(LANES).toEqual(before);
  });
});

describe("gelCollectionLayout marker position", () => {
  const outcome: GelCollectionSuccess = {
    ok: true,
    lanes: [
      {
        id: "lane-sample-1",
        label: "pGEL",
        bands: [],
        spans: [],
        fragments: [],
        siteCount: 0,
        topology: "linear",
      },
      {
        id: "lane-sample-2",
        label: "pGEL copy",
        bands: [],
        spans: [],
        fragments: [],
        siteCount: 0,
        topology: "linear",
      },
    ],
    ladder: { name: "1 kb DNA Ladder", bands: [] },
  };

  it("draws the marker where the document places it", () => {
    const layout = gelCollectionLayout(outcome, 1);
    expect(layout.lanes.map((lane) => lane.id)).toEqual([
      "lane-sample-1",
      "marker",
      "lane-sample-2",
    ]);
    expect(layout.lanes[1]?.marker).toBe(true);
  });

  it("keeps the marker first by default", () => {
    const layout = gelCollectionLayout(outcome);
    expect(layout.lanes.map((lane) => lane.id)).toEqual([
      "marker",
      "lane-sample-1",
      "lane-sample-2",
    ]);
  });

  it("numbers only the sample lanes, in drawn order", () => {
    const layout = gelCollectionLayout(outcome, 1);
    expect(layout.lanes.map((lane) => lane.number)).toEqual([1, null, 2]);
  });

  it("draws the document order and labels, ahead of the simulation order", () => {
    const layout = gelCollectionLayout(outcome, [
      { id: "lane-sample-2", label: "renamed copy", marker: false },
      { id: "marker", label: "1 kb DNA Ladder", marker: true },
      { id: "lane-sample-1", label: "pGEL", marker: false },
    ]);
    expect(layout.lanes.map((lane) => lane.id)).toEqual([
      "lane-sample-2",
      "marker",
      "lane-sample-1",
    ]);
    expect(layout.lanes.map((lane) => lane.label)).toEqual([
      "renamed copy",
      "1 kb DNA Ladder",
      "pGEL",
    ]);
    expect(layout.lanes.map((lane) => lane.number)).toEqual([1, null, 2]);
    // Bands attach by stable lane id, so the reordered lane keeps its own data.
    expect(layout.lanes[0]?.topology).toBe(outcome.lanes[1]?.topology);
    expect(layout.lanes[0]?.bands).toEqual(outcome.lanes[1]?.bands);
  });

  it("draws a lane the outcome has not simulated yet instead of dropping it", () => {
    const layout = gelCollectionLayout(outcome, [
      { id: "marker", label: "1 kb DNA Ladder", marker: true },
      { id: "lane-sample-new", label: "fresh duplicate", marker: false },
      { id: "lane-sample-1", label: "pGEL", marker: false },
    ]);
    expect(layout.lanes.map((lane) => lane.id)).toEqual([
      "marker",
      "lane-sample-new",
      "lane-sample-1",
    ]);
    expect(layout.lanes[1]?.bands).toEqual([]);
    expect(layout.lanes[1]?.label).toBe("fresh duplicate");
  });
});

describe("moveGelSequence", () => {
  const IDS = ["seq-a", "seq-b", "seq-c"] as const;

  it("moves one id to the first and last position and one step either way", () => {
    expect(moveGelSequence(IDS, "seq-b", "first")).toEqual({
      ids: ["seq-b", "seq-a", "seq-c"],
      changed: true,
    });
    expect(moveGelSequence(IDS, "seq-b", "last")).toEqual({
      ids: ["seq-a", "seq-c", "seq-b"],
      changed: true,
    });
    expect(moveGelSequence(IDS, "seq-c", "left")).toEqual({
      ids: ["seq-a", "seq-c", "seq-b"],
      changed: true,
    });
    expect(moveGelSequence(IDS, "seq-a", "right")).toEqual({
      ids: ["seq-b", "seq-a", "seq-c"],
      changed: true,
    });
  });

  it("keeps the moved id selected by leaving the id list untouched", () => {
    const moved = moveGelSequence(IDS, "seq-c", "first");
    expect(moved.ids[0]).toBe("seq-c");
  });

  it("reports boundary moves and a missing selection as no-ops", () => {
    for (const [id, direction] of [
      ["seq-a", "first"],
      ["seq-a", "left"],
      ["seq-c", "last"],
      ["seq-c", "right"],
      ["seq-missing", "left"],
    ] as const) {
      const result = moveGelSequence(IDS, id, direction);
      expect(result.changed).toBe(false);
      expect(result.ids).toBe(IDS);
    }
    expect(moveGelSequence(IDS, null, "first")).toEqual({ ids: IDS, changed: false });
  });
});

describe("gelFileName", () => {
  it("appends the .gel suffix once and keeps an existing one", () => {
    expect(gelFileName("Gel 1")).toBe("Gel 1.gel");
    expect(gelFileName("Experiment 1.gel")).toBe("Experiment 1.gel");
    expect(gelFileName("  Probe.GEL  ")).toBe("Probe.GEL");
  });

  it("falls back to the SnapGene default for an empty name", () => {
    expect(gelFileName("")).toBe("Experiment 1.gel");
    expect(gelFileName("   ")).toBe("Experiment 1.gel");
  });
});
