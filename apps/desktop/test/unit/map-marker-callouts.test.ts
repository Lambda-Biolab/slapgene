/**
 * Map marker callout layout: the component measures the map's drawn carets and
 * passes those anchors here; this module keeps each anchor exact, places the
 * badge beside it and separates close badges without guessing map geometry.
 */
import { describe, expect, it } from "vitest";

import {
  layoutMarkerCallouts,
  type MarkerCalloutAnchor,
} from "../../src/renderer/src/components/map-marker-placement";

type MarkerCalloutPosition = ReturnType<typeof layoutMarkerCallouts>[number];

const CLOSE_CIRCULAR_ANCHORS: readonly MarkerCalloutAnchor[] = [
  { key: "junction-0", label: "J1", x: 420, y: 20 },
  { key: "junction-1", label: "J2", x: 424, y: 22 },
];

const CLOSE_LINEAR_ANCHORS: readonly MarkerCalloutAnchor[] = [
  { key: "junction-0", label: "J1", x: 300, y: 120 },
  { key: "junction-1", label: "J2", x: 302, y: 120 },
];

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function boxOf(position: MarkerCalloutPosition, width: number, height: number): Box {
  const centerX = (position.leftPercent / 100) * width;
  const centerY = (position.topPercent / 100) * height;
  return {
    left: centerX - position.widthPixels / 2,
    top: centerY - position.heightPixels / 2,
    right: centerX + position.widthPixels / 2,
    bottom: centerY + position.heightPixels / 2,
  };
}

function overlap(left: Box, right: Box): number {
  const width = Math.min(left.right, right.right) - Math.max(left.left, right.left);
  const height = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top);
  return width > 0 && height > 0 ? width * height : 0;
}

function expectSeparated(
  positions: readonly MarkerCalloutPosition[],
  width: number,
  height: number,
): void {
  const boxes = positions.map((position) => boxOf(position, width, height));
  for (let first = 0; first < boxes.length; first += 1) {
    for (let second = first + 1; second < boxes.length; second += 1) {
      expect(
        overlap(boxes[first]!, boxes[second]!),
        `${positions[first]?.label ?? "?"} and ${positions[second]?.label ?? "?"} overlap`,
      ).toBe(0);
    }
  }
}

describe("map marker callout layout", () => {
  it("keeps close circular junction badges apart and preserves their measured anchors", () => {
    const positions = layoutMarkerCallouts(CLOSE_CIRCULAR_ANCHORS, "circular", 843, 289);
    expect(positions.map((entry) => entry.label)).toEqual(["J1", "J2"]);
    const [first, second] = positions;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;
    // The leader starts at the measured caret anchor, never a guessed ring.
    expect(first.anchorLeftPercent).toBeCloseTo((420 / 843) * 100, 6);
    expect(first.anchorTopPercent).toBeCloseTo((20 / 289) * 100, 6);
    expect(second.anchorLeftPercent).toBeCloseTo((424 / 843) * 100, 6);
    expect(second.anchorTopPercent).toBeCloseTo((22 / 289) * 100, 6);
    const dx = Math.abs((first.leftPercent - second.leftPercent) * 843 * 0.01);
    const dy = Math.abs((first.topPercent - second.topPercent) * 289 * 0.01);
    expect(dx >= 34 || dy >= 22, "close callout badges do not collide").toBe(true);
    for (const entry of positions) {
      expect(entry.leftPercent).toBeGreaterThan(0);
      expect(entry.leftPercent).toBeLessThan(100);
      expect(entry.topPercent).toBeGreaterThan(0);
      expect(entry.topPercent).toBeLessThan(100);
    }
  });

  it("omits the layout when there are no measured anchors or no surface", () => {
    expect(layoutMarkerCallouts([], "circular", 400, 300)).toEqual([]);
    expect(layoutMarkerCallouts(CLOSE_CIRCULAR_ANCHORS, "circular", 0, 0)).toEqual([]);
  });

  it("lays linear badges beside their measured carets and separates close positions", () => {
    const positions = layoutMarkerCallouts(CLOSE_LINEAR_ANCHORS, "linear", 600, 240);
    expect(positions).toHaveLength(2);
    const [first, second] = positions;
    if (first === undefined || second === undefined) return;
    expect(first.anchorLeftPercent).toBeCloseTo(50, 6);
    expect(first.anchorTopPercent).toBeCloseTo(50, 6);
    expect(second.anchorLeftPercent).toBeCloseTo((302 / 600) * 100, 6);
    expect(first.leftPercent).not.toBe(second.leftPercent);
    expect(Math.abs((first.leftPercent - second.leftPercent) * 6)).toBeGreaterThanOrEqual(34);
  });

  it("keeps six adjacent origin anchors distinct without dropping any identity", () => {
    const anchors: readonly MarkerCalloutAnchor[] = Array.from({ length: 6 }, (_, index) => ({
      key: `junction-${String(index)}`,
      label: `J${String(index + 1)}`,
      // Adjacent origin sites/repeated joins: within a few pixels of each other.
      x: 210 + index * 2,
      y: 22 + (index % 2),
      width: 28 + (index % 3) * 2,
      height: 20,
    }));
    const positions = layoutMarkerCallouts(anchors, "circular", 420, 260);
    expect(positions.map((entry) => entry.key)).toEqual(anchors.map((entry) => entry.key));
    expect(positions).toHaveLength(6);
    expect(positions.every((entry) => entry.crowded === false)).toBe(true);
    expectSeparated(positions, 420, 260);
    for (const [index, position] of positions.entries()) {
      const anchor = anchors[index]!;
      expect(position.anchorLeftPercent).toBeCloseTo((anchor.x / 420) * 100, 6);
      expect(position.anchorTopPercent).toBeCloseTo((anchor.y / 260) * 100, 6);
      const box = boxOf(position, 420, 260);
      expect(box.left).toBeGreaterThanOrEqual(-0.01);
      expect(box.top).toBeGreaterThanOrEqual(-0.01);
      expect(box.right).toBeLessThanOrEqual(420.01);
      expect(box.bottom).toBeLessThanOrEqual(260.01);
    }
  });

  it("uses measured badge boxes so long labels do not collide with short ones", () => {
    const anchors: readonly MarkerCalloutAnchor[] = [
      { key: "junction-0", label: "Long junction identity", x: 200, y: 120, width: 86, height: 22 },
      { key: "junction-1", label: "J2", x: 204, y: 122, width: 26, height: 22 },
      { key: "junction-2", label: "J3", x: 206, y: 123, width: 26, height: 22 },
    ];
    const positions = layoutMarkerCallouts(anchors, "linear", 520, 240);
    expect(positions.find((entry) => entry.key === "junction-0")?.widthPixels).toBe(86);
    expectSeparated(positions, 520, 240);
  });

  it("avoids rendered annotation label and hit-target obstacle boxes", () => {
    const anchors: readonly MarkerCalloutAnchor[] = [
      { key: "junction-0", label: "J1", x: 200, y: 120 },
      { key: "junction-1", label: "J2", x: 204, y: 122 },
    ];
    const obstacle = { left: 160, top: 75, width: 110, height: 40 };
    const positions = layoutMarkerCallouts(anchors, "linear", 500, 240, {
      obstacles: [obstacle],
    });
    expect(positions).toHaveLength(2);
    for (const position of positions) {
      const box = boxOf(position, 500, 240);
      const obstacleBox = {
        left: obstacle.left,
        top: obstacle.top,
        right: obstacle.left + obstacle.width,
        bottom: obstacle.top + obstacle.height,
      };
      expect(overlap(box, obstacleBox)).toBe(0);
    }
  });

  it("routes linear callout leaders clear of label and ruler obstacle boxes", () => {
    const segmentIntersectsBox = (
      ax: number,
      ay: number,
      bx: number,
      by: number,
      box: {
        readonly left: number;
        readonly top: number;
        readonly width: number;
        readonly height: number;
      },
    ): boolean => {
      const steps = 64;
      for (let step = 1; step < steps; step += 1) {
        const t = step / steps;
        const x = ax + (bx - ax) * t;
        const y = ay + (by - ay) * t;
        if (
          x >= box.left &&
          x <= box.left + box.width &&
          y >= box.top &&
          y <= box.top + box.height
        ) {
          return true;
        }
      }
      return false;
    };
    // V06 measured geometry at 960x640 (canvas 893x212, ruler bottom edge
    // ~207.5 local): a junction caret in the middle, a VEC_TAIL label directly
    // above it, INS_EDGE nearby, and the ruler strip along the bottom. The
    // preferred slot would cross VEC_TAIL.
    const anchors: readonly MarkerCalloutAnchor[] = [
      { key: "junction-0", label: "J1", x: 420, y: 108, priorityRank: 0 },
    ];
    const obstacles = [
      { key: "VEC_TAIL", left: 372, top: 56, width: 82, height: 15, blocksLeader: true },
      { key: "INS_EDGE", left: 398, top: 112, width: 68, height: 15, blocksLeader: true },
      { key: "ruler", left: 6, top: 194, width: 880, height: 15, blocksLeader: true },
    ];
    const positions = layoutMarkerCallouts(anchors, "linear", 893, 212, { obstacles });
    expect(positions).toHaveLength(1);
    const position = positions[0];
    expect(position).toBeDefined();
    if (position === undefined) return;
    expect(position.crowded).toBe(false);
    const badge = boxOf(position, 893, 212);
    for (const obstacle of obstacles) {
      expect(
        overlap(badge, {
          left: obstacle.left,
          top: obstacle.top,
          right: obstacle.left + obstacle.width,
          bottom: obstacle.top + obstacle.height,
        }),
        `badge overlaps ${obstacle.key ?? "obstacle"}`,
      ).toBe(0);
      expect(
        segmentIntersectsBox(
          (position.anchorLeftPercent / 100) * 893,
          (position.anchorTopPercent / 100) * 212,
          (position.leftPercent / 100) * 893,
          (position.topPercent / 100) * 212,
          obstacle,
        ),
        `leader crosses ${obstacle.key ?? "obstacle"}`,
      ).toBe(false);
    }
    expect(badge.left).toBeGreaterThanOrEqual(-0.01);
    expect(badge.top).toBeGreaterThanOrEqual(-0.01);
    expect(badge.right).toBeLessThanOrEqual(893.01);
    expect(badge.bottom).toBeLessThanOrEqual(212.01);
  });

  it("gives a selected/priority marker the preferred slot and preserves output order", () => {
    const anchors: readonly MarkerCalloutAnchor[] = [
      { key: "junction-0", label: "J1", x: 200, y: 120 },
      { key: "junction-1", label: "J2", x: 202, y: 120, priority: true },
      { key: "junction-2", label: "J3", x: 204, y: 121 },
    ];
    const positions = layoutMarkerCallouts(anchors, "linear", 520, 240);
    expect(positions.map((entry) => entry.key)).toEqual(anchors.map((entry) => entry.key));
    const priority = positions.find((entry) => entry.key === "junction-1");
    const alone = layoutMarkerCallouts(
      [{ key: "junction-1", label: "J2", x: 202, y: 120, priority: true }],
      "linear",
      520,
      240,
    )[0];
    expect(priority?.priority).toBe(true);
    expect(priority?.leftPercent).toBeCloseTo(alone?.leftPercent ?? -1, 6);
    expect(priority?.topPercent).toBeCloseTo(alone?.topPercent ?? -1, 6);
    expectSeparated(positions, 520, 240);
  });

  it("keeps every badge inside the canvas bounds at edges and corners", () => {
    const anchors: readonly MarkerCalloutAnchor[] = [
      { key: "top-left", label: "J1", x: 2, y: 2 },
      { key: "top-right", label: "J2", x: 398, y: 2 },
      { key: "bottom-left", label: "J3", x: 2, y: 198 },
      { key: "bottom-right", label: "J4", x: 398, y: 198 },
    ];
    const positions = layoutMarkerCallouts(anchors, "circular", 400, 200);
    for (const position of positions) {
      const box = boxOf(position, 400, 200);
      expect(box.left).toBeGreaterThanOrEqual(-0.01);
      expect(box.top).toBeGreaterThanOrEqual(-0.01);
      expect(box.right).toBeLessThanOrEqual(400.01);
      expect(box.bottom).toBeLessThanOrEqual(200.01);
    }
  });

  it("places preparation cuts before the current junction and selected sites before incidental labels", () => {
    const incidental: MarkerCalloutAnchor = {
      key: "incidental",
      label: "EcoRI · 9",
      x: 200,
      y: 120,
      priorityRank: 3,
    };
    const selectedSite: MarkerCalloutAnchor = {
      key: "selected-site",
      label: "EcoRI · 7",
      x: 202,
      y: 120,
      priorityRank: 2,
    };
    const junction: MarkerCalloutAnchor = {
      key: "junction",
      label: "J1",
      x: 204,
      y: 121,
      priority: true,
      priorityRank: 1,
    };
    const preparation: MarkerCalloutAnchor = {
      key: "preparation",
      label: "MboI · 5",
      x: 206,
      y: 122,
      priorityRank: 0,
    };
    const anchors: readonly MarkerCalloutAnchor[] = [
      incidental,
      selectedSite,
      junction,
      preparation,
    ];
    const positions = layoutMarkerCallouts(anchors, "linear", 600, 240);
    expect(positions.map((entry) => entry.key)).toEqual(anchors.map((entry) => entry.key));
    expect(positions.every((entry) => entry.crowded === false)).toBe(true);
    expectSeparated(positions, 600, 240);
    const preparationPosition = positions[3]!;
    const preparationSolo = layoutMarkerCallouts([preparation], "linear", 600, 240)[0]!;
    expect(preparationPosition.leftPercent).toBeCloseTo(preparationSolo.leftPercent, 6);
    expect(preparationPosition.topPercent).toBeCloseTo(preparationSolo.topPercent, 6);
    // Without the preparation anchor the next-ranked junction claims the same
    // preferred slot; lower-ranked anchors move around the claimed badges.
    const junctionAlone = layoutMarkerCallouts([junction], "linear", 600, 240)[0]!;
    const withoutPreparation = layoutMarkerCallouts(
      [incidental, selectedSite, junction],
      "linear",
      600,
      240,
    )[2]!;
    expect(withoutPreparation.leftPercent).toBeCloseTo(junctionAlone.leftPercent, 6);
    expect(withoutPreparation.topPercent).toBeCloseTo(junctionAlone.topPercent, 6);
  });

  it("falls back to a deterministic least-overlap slot instead of dropping crowded labels", () => {
    const anchors: readonly MarkerCalloutAnchor[] = Array.from({ length: 8 }, (_, index) => ({
      key: `junction-${String(index)}`,
      label: `J${String(index + 1)}`,
      x: 30 + index * 0.5,
      y: 20,
    }));
    const first = layoutMarkerCallouts(anchors, "circular", 64, 40);
    const second = layoutMarkerCallouts(anchors, "circular", 64, 40);
    expect(first).toHaveLength(8);
    expect(first.map((entry) => entry.label)).toEqual(anchors.map((entry) => entry.label));
    expect(first).toEqual(second);
    expect(first.some((entry) => entry.crowded)).toBe(true);
    // No identity is silently erased: every marker still carries its label.
    expect(new Set(first.map((entry) => entry.key)).size).toBe(8);
  });
});
