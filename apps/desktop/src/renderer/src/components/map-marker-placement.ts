/**
 * Pure callout layout for identified map markers.
 *
 * The anchors are the measured positions of the map's own drawn junction
 * carets, supplied by the component after mount. This module never guesses a
 * map ring or track geometry: it only places a collision-free label beside the
 * measured anchor and keeps the leader ending at that anchor. Rendered callout
 * sizes and OVE label/hit boxes travel in as measured inputs so a dense map
 * separates real boxes rather than assumed ones.
 */
export interface MarkerCalloutAnchor {
  readonly key: string;
  readonly label: string;
  /** Anchor position in pixels relative to the map overlay. */
  readonly x: number;
  readonly y: number;
  /** Selected/current marker claims a free slot before ordinary markers. */
  readonly priority?: boolean | undefined;
  /**
   * Explicit deterministic priority rank; lower claims a free slot first.
   * Preparation cuts sit above the current junction, selected sites and
   * incidental annotations. Absent keeps the historical priority/index order.
   */
  readonly priorityRank?: number | undefined;
  /** Measured rendered badge size; nominal badge size is the fallback. */
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

/** One rendered box (label or hit target) the callout must avoid. Top-left based. */
export interface CalloutObstacle {
  readonly key?: string | undefined;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** A label/ruler box the callout leader must also route clear of. */
  readonly blocksLeader?: boolean | undefined;
}

interface MarkerCalloutLayoutOptions {
  readonly obstacles?: readonly CalloutObstacle[] | undefined;
  readonly gap?: number | undefined;
}

interface MarkerCalloutPosition {
  readonly key: string;
  readonly label: string;
  readonly leftPercent: number;
  readonly topPercent: number;
  readonly anchorLeftPercent: number;
  readonly anchorTopPercent: number;
  readonly widthPixels: number;
  readonly heightPixels: number;
  readonly priority: boolean;
  /** True when every candidate collided and the deterministic least-overlap slot was used. */
  readonly crowded: boolean;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface OffsetCandidate {
  readonly tangent: number;
  readonly radial: number;
}

const DEFAULT_CALLOUT_WIDTH = 34;
const DEFAULT_CALLOUT_HEIGHT = 22;
const CALLOUT_OFFSET = 30;
const EDGE_MARGIN = 2;
/** Deterministic search around the preferred slot; enough for dense 6+ joins. */
const MAX_TANGENT_STEPS = 10;
const MAX_RADIAL_STEPS = 8;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

function boxOf(centerX: number, centerY: number, width: number, height: number): Box {
  return {
    left: centerX - width / 2,
    top: centerY - height / 2,
    right: centerX + width / 2,
    bottom: centerY + height / 2,
  };
}

function expand(box: Box, amount: number): Box {
  return {
    left: box.left - amount,
    top: box.top - amount,
    right: box.right + amount,
    bottom: box.bottom + amount,
  };
}

function intersectionArea(left: Box, right: Box): number {
  const width = Math.min(left.right, right.right) - Math.max(left.left, right.left);
  const height = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top);
  return width > 0 && height > 0 ? width * height : 0;
}

function obstacleBox(obstacle: CalloutObstacle): Box {
  return {
    left: obstacle.left,
    top: obstacle.top,
    right: obstacle.left + obstacle.width,
    bottom: obstacle.top + obstacle.height,
  };
}

/** Preferred slot beside the measured caret, within the smaller map direction. */
function preferredDirection(
  anchor: MarkerCalloutAnchor,
  shape: "circular" | "linear",
  width: number,
  height: number,
): { readonly x: number; readonly y: number } {
  if (shape === "circular") {
    const radial = {
      x: anchor.x - width / 2,
      y: anchor.y - height / 2,
    };
    const length = Math.hypot(radial.x, radial.y);
    if (length > 1) return { x: radial.x / length, y: radial.y / length };
  }
  return { x: 0, y: anchor.y > 28 ? -1 : 1 };
}

function clampCentre(value: number, half: number, extent: number): number {
  if (extent <= half * 2 + EDGE_MARGIN * 2) return extent / 2;
  return clamp(value, half + EDGE_MARGIN, extent - half - EDGE_MARGIN);
}

/** Deterministic candidate order: preferred slot, then nearest free ring slots. */
function offsetCandidates(tangentStep: number, radialStep: number): readonly OffsetCandidate[] {
  const candidates: { readonly tangent: number; readonly radial: number; readonly cost: number }[] =
    [];
  for (let radial = -MAX_RADIAL_STEPS; radial <= MAX_RADIAL_STEPS; radial += 1) {
    for (let tangent = -MAX_TANGENT_STEPS; tangent <= MAX_TANGENT_STEPS; tangent += 1) {
      candidates.push({
        tangent,
        radial,
        // Side-by-side slots are preferred before moving toward or away from
        // the ring, so two close labels keep their measured row when room exists.
        cost: Math.abs(tangent) * tangentStep + Math.abs(radial) * radialStep * 2,
      });
    }
  }
  return candidates
    .sort((left, right) => {
      if (Math.abs(left.cost - right.cost) > 1e-6) return left.cost - right.cost;
      if (left.radial !== right.radial) return left.radial - right.radial;
      return left.tangent - right.tangent;
    })
    .map(({ tangent, radial }) => ({ tangent, radial }));
}

interface PlacedCallout {
  readonly key: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly width: number;
  readonly height: number;
  readonly priority: boolean;
  readonly priorityRank: number;
  readonly crowded: boolean;
}

/** Lower ranks claim a free slot first; boolean priority stays compatible. */
function calloutRank(anchor: MarkerCalloutAnchor): number {
  if (anchor.priorityRank !== undefined && Number.isFinite(anchor.priorityRank)) {
    return anchor.priorityRank;
  }
  return anchor.priority === true ? 0 : 1;
}

function badgeDimensions(anchor: MarkerCalloutAnchor): {
  readonly width: number;
  readonly height: number;
} {
  return {
    width: Math.max(1, anchor.width ?? DEFAULT_CALLOUT_WIDTH),
    height: Math.max(1, anchor.height ?? DEFAULT_CALLOUT_HEIGHT),
  };
}

function candidateOverlap(
  box: Box,
  placed: readonly Box[],
  obstacles: readonly Box[],
  gap: number,
): number {
  const expanded = expand(box, gap / 2);
  let score = 0;
  for (const other of placed) score += intersectionArea(expanded, expand(other, gap / 2));
  for (const obstacle of obstacles) {
    score += intersectionArea(expanded, expand(obstacle, gap / 2));
  }
  return score;
}

/** True when the straight leader from the anchor to a badge crosses a box. */
function segmentIntersectsBox(ax: number, ay: number, bx: number, by: number, box: Box): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  let tMin = 0;
  let tMax = 1;
  for (const [start, delta, min, max] of [
    [ax, dx, box.left, box.right],
    [ay, dy, box.top, box.bottom],
  ] as const) {
    if (Math.abs(delta) < 1e-6) {
      if (start < min || start > max) return false;
      continue;
    }
    const t1 = (min - start) / delta;
    const t2 = (max - start) / delta;
    const low = Math.min(t1, t2);
    const high = Math.max(t1, t2);
    tMin = Math.max(tMin, low);
    tMax = Math.min(tMax, high);
    if (tMin > tMax) return false;
  }
  return tMax > tMin;
}

function leaderCrossesObstacle(
  anchor: MarkerCalloutAnchor,
  centreX: number,
  centreY: number,
  obstacles: readonly Box[],
): boolean {
  return obstacles.some((box) => segmentIntersectsBox(anchor.x, anchor.y, centreX, centreY, box));
}

function withinCanvas(box: Box, width: number, height: number): boolean {
  return (
    box.left >= -0.01 &&
    box.top >= -0.01 &&
    box.right <= width + 0.01 &&
    box.bottom <= height + 0.01
  );
}

function placeCallout(
  anchor: MarkerCalloutAnchor,
  shape: "circular" | "linear",
  width: number,
  height: number,
  placed: readonly Box[],
  obstacles: readonly Box[],
  leaderObstacles: readonly Box[],
  gap: number,
): { readonly x: number; readonly y: number; readonly box: Box; readonly crowded: boolean } {
  const badge = badgeDimensions(anchor);
  const direction = preferredDirection(anchor, shape, width, height);
  const tangent = { x: -direction.y, y: direction.x };
  const base = {
    x: anchor.x + direction.x * CALLOUT_OFFSET,
    y: anchor.y + direction.y * CALLOUT_OFFSET,
  };
  const tangentStep = Math.max(badge.width, 28) + gap;
  const radialStep = Math.max(badge.height, 20) + gap;
  const candidates = offsetCandidates(tangentStep, radialStep);
  let best = { x: base.x, y: base.y, box: boxOf(base.x, base.y, badge.width, badge.height) };
  let bestScore = Number.POSITIVE_INFINITY;
  let bestCrowded = true;
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const centreX = clampCentre(
      base.x +
        tangent.x * candidate.tangent * tangentStep +
        direction.x * candidate.radial * radialStep,
      badge.width / 2,
      width,
    );
    const centreY = clampCentre(
      base.y +
        tangent.y * candidate.tangent * tangentStep +
        direction.y * candidate.radial * radialStep,
      badge.height / 2,
      height,
    );
    const signature = `${String(Math.round(centreX * 10))}:${String(Math.round(centreY * 10))}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    const box = boxOf(centreX, centreY, badge.width, badge.height);
    const overlapScore = candidateOverlap(box, placed, obstacles, gap);
    const leaderPenalty = leaderCrossesObstacle(anchor, centreX, centreY, leaderObstacles)
      ? 200
      : 0;
    const score = overlapScore + leaderPenalty + (withinCanvas(box, width, height) ? 0 : 1_000_000);
    if (score < bestScore) {
      bestScore = score;
      best = { x: centreX, y: centreY, box };
      bestCrowded = overlapScore > 0;
      if (score === 0) break;
    }
  }
  return { ...best, crowded: bestCrowded };
}

/** Place one badge beside its measured anchor, avoiding already placed badges and measured boxes. */
export function layoutMarkerCallouts(
  anchors: readonly MarkerCalloutAnchor[],
  shape: "circular" | "linear",
  width: number,
  height: number,
  options: MarkerCalloutLayoutOptions = {},
): readonly MarkerCalloutPosition[] {
  if (width <= 0 || height <= 0 || anchors.length === 0) return [];
  const gap = Math.max(0, options.gap ?? 4);
  const obstacles = (options.obstacles ?? []).map(obstacleBox);
  const leaderObstacles = (options.obstacles ?? [])
    .filter((obstacle) => obstacle.blocksLeader === true)
    .map(obstacleBox);
  const placedBoxes: Box[] = [];
  const placed = new Array<PlacedCallout | undefined>(anchors.length);
  const order = anchors
    .map((anchor, index) => ({ anchor, index, rank: calloutRank(anchor) }))
    .sort((left, right) => {
      const priorityDifference = left.rank - right.rank;
      return priorityDifference !== 0 ? priorityDifference : left.index - right.index;
    });

  for (const { anchor, index, rank } of order) {
    const badge = badgeDimensions(anchor);
    const slot = placeCallout(
      anchor,
      shape,
      width,
      height,
      placedBoxes,
      obstacles,
      leaderObstacles,
      gap,
    );
    placedBoxes.push(slot.box);
    placed[index] = {
      key: anchor.key,
      label: anchor.label,
      x: slot.x,
      y: slot.y,
      anchorX: anchor.x,
      anchorY: anchor.y,
      width: badge.width,
      height: badge.height,
      priority: anchor.priority === true,
      priorityRank: rank,
      crowded: slot.crowded,
    };
  }

  return placed.flatMap((entry) =>
    entry === undefined
      ? []
      : [
          {
            key: entry.key,
            label: entry.label,
            leftPercent: (entry.x / width) * 100,
            topPercent: (entry.y / height) * 100,
            anchorLeftPercent: (entry.anchorX / width) * 100,
            anchorTopPercent: (entry.anchorY / height) * 100,
            widthPixels: entry.width,
            heightPixels: entry.height,
            priority: entry.priority,
            crowded: entry.crowded,
          },
        ],
  );
}
