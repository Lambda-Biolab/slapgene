/**
 * Pure lane layout model for the sequence overview strip.
 *
 * `SequenceMiniMap.tsx` owns the rendering and DOM interaction; these
 * value-only types, metrics and lane rules are unit-tested in the node
 * environment, which has no DOM.
 */
import type { Feature, MoleculeDocument, Primer } from "@slapgene/core";
import { resolvePrimerBinding, type DocumentProjectionSnapshot } from "@slapgene/ove-adapter";

import { overviewRangeLabel } from "./sequence-overview-range";

/** The overview strip's lane-pitch metrics and bounded height. */
export const OVERVIEW_METRICS = Object.freeze({
  /** OVE's feature and primer lane pitches (`RowView/estimateRowHeight`). */
  OVERVIEW_FEATURE_LANE_HEIGHT: 15,
  OVERVIEW_PRIMER_LANE_HEIGHT: 18,
  /** The axis is 15 px tall plus its 1 px top margin. */
  OVERVIEW_AXIS_HEIGHT: 16,
  /** The overview CSS gives each rendered lane container a 1 px top margin. */
  OVERVIEW_LANE_MARGIN_TOP: 1,
  /** A bounded overview never swallows the sequence pane. */
  OVERVIEW_MAX_HEIGHT: 192,
  /** Smallest height budget for a very short window; still holds the axis and a lane. */
  OVERVIEW_MIN_BUDGET: 96,
});

/** Horizontal insets for an overview bar label: text edge and arrow reserve. */
const OVERVIEW_BAR_LABEL_INSETS = Object.freeze({
  EDGE: 2,
  ARROW: 14,
});

/** The bounded horizontal padding applied to one overview bar label. */
interface OverviewBarLabelPadding {
  readonly left: number;
  readonly right: number;
}

/**
 * Horizontal padding for a bar label, clamped so the label stays inside its
 * own bar. The full inset only applies when the bar can hold it; narrower bars
 * keep just the small edge inset on the text-start side. `left + right` never
 * exceeds `width`, so `box-sizing: border-box` cannot widen the label past its
 * bar onto a neighbor.
 */
export function overviewBarLabelPadding(
  width: number,
  strand: "forward" | "reverse",
): OverviewBarLabelPadding {
  const boundedWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const edge = Math.min(OVERVIEW_BAR_LABEL_INSETS.EDGE, boundedWidth);
  const arrow =
    boundedWidth >= OVERVIEW_BAR_LABEL_INSETS.EDGE + OVERVIEW_BAR_LABEL_INSETS.ARROW
      ? OVERVIEW_BAR_LABEL_INSETS.ARROW
      : 0;
  return strand === "forward" ? { left: edge, right: arrow } : { left: arrow, right: edge };
}

const MINI_CONTENT_SLACK = 2;
/** Share of the window height the overview may claim before the rows yield. */
const OVERVIEW_HEIGHT_RATIO = 0.19;

interface InclusiveInterval {
  readonly start: number;
  readonly end: number;
}

export interface OverviewFeatureEntry {
  readonly feature: Feature;
  readonly occurrence: number;
  readonly duplicateName: boolean;
  readonly lane: number;
  readonly rangeLabel: string;
}

export interface OverviewPrimerEntry {
  readonly primer: Primer;
  readonly strand: "forward" | "reverse";
  readonly lane: number;
  readonly binding: { readonly start: number; readonly end: number };
  readonly rangeLabel: string;
}

export interface OverviewLayout {
  readonly features: readonly OverviewFeatureEntry[];
  readonly primers: readonly OverviewPrimerEntry[];
  readonly featureLaneCount: number;
  readonly forwardPrimerLaneCount: number;
  readonly reversePrimerLaneCount: number;
  readonly visibleFeatureLanes: number;
  readonly visibleForwardPrimerLanes: number;
  readonly visibleReversePrimerLanes: number;
  readonly lanesOverflow: boolean;
  /** Maximum rendered strip height the viewport allows, in CSS px. */
  readonly heightBudget: number;
  readonly height: number;
}

/**
 * The overview height budget for a window height: roughly a fifth of the
 * window, bounded by the compact floor and the strip's hard maximum. The
 * overview chrome header is hidden in the strip, so the budget is spent on
 * lanes and the axis instead of an unused OVE header allowance.
 */
export function overviewHeightBudget(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return OVERVIEW_METRICS.OVERVIEW_MAX_HEIGHT;
  }
  const scaled = Math.round(viewportHeight * OVERVIEW_HEIGHT_RATIO);
  return Math.max(
    OVERVIEW_METRICS.OVERVIEW_MIN_BUDGET,
    Math.min(OVERVIEW_METRICS.OVERVIEW_MAX_HEIGHT, scaled),
  );
}

function intervalsOverlap(left: InclusiveInterval, right: InclusiveInterval): boolean {
  return left.start <= right.end && right.start <= left.end;
}

function featureLaneIntervals(feature: Feature): readonly InclusiveInterval[] {
  const segments = feature.location.segments.filter((segment) => segment.end > segment.start);
  if (segments.length === 0) return [];
  // OVE reserves a joined feature's envelope lane, and a circular wrap's two
  // arms share one yOffset; reserving every arm keeps later features from
  // being placed in a lane that would collide with either arm.
  if (feature.location.kind === "joined") {
    const start = Math.min(...segments.map((segment) => segment.start));
    const end = Math.max(...segments.map((segment) => segment.end)) - 1;
    return [{ start, end }];
  }
  return segments.map((segment) => ({ start: segment.start, end: segment.end - 1 }));
}

function assignLanes(itemIntervals: readonly (readonly InclusiveInterval[])[]): {
  readonly lanes: readonly number[];
  readonly laneCount: number;
} {
  const occupied: InclusiveInterval[][] = [];
  const lanes: number[] = [];
  for (const intervals of itemIntervals) {
    let lane = occupied.findIndex(
      (existing) =>
        !intervals.some((interval) => existing.some((other) => intervalsOverlap(interval, other))),
    );
    if (lane === -1) {
      lane = occupied.length;
      occupied.push([]);
    }
    occupied[lane]?.push(...intervals);
    lanes.push(lane);
  }
  return { lanes, laneCount: occupied.length };
}

function primerEntries(
  document: MoleculeDocument,
  preparedProjection: DocumentProjectionSnapshot | null = null,
): {
  readonly entries: readonly Omit<OverviewPrimerEntry, "lane">[];
  readonly forwardIntervals: readonly (readonly InclusiveInterval[])[];
  readonly reverseIntervals: readonly (readonly InclusiveInterval[])[];
  readonly forwardIndexes: readonly number[];
  readonly reverseIndexes: readonly number[];
} {
  const entries: Omit<OverviewPrimerEntry, "lane">[] = [];
  const forwardIntervals: (readonly InclusiveInterval[])[] = [];
  const reverseIntervals: (readonly InclusiveInterval[])[] = [];
  const forwardIndexes: number[] = [];
  const reverseIndexes: number[] = [];
  const preparedBindings =
    preparedProjection !== null && preparedProjection.source === document
      ? preparedProjection.primerBindings
      : null;
  for (const primer of document.primers) {
    const resolution =
      preparedBindings?.get(primer.id) ??
      resolvePrimerBinding(primer, {
        residues: document.residues,
        topology: document.topology,
        strandedness: document.strandedness,
      });
    if (!resolution.ok) continue;
    const { start, end, strand } = resolution.binding;
    if (end <= start) continue;
    const entry: Omit<OverviewPrimerEntry, "lane"> = {
      primer,
      strand,
      binding: { start, end },
      rangeLabel: overviewRangeLabel([{ start, end }]),
    };
    const interval = [{ start, end: end - 1 }];
    if (strand === "forward") {
      forwardIndexes.push(entries.length);
      forwardIntervals.push(interval);
    } else {
      reverseIndexes.push(entries.length);
      reverseIntervals.push(interval);
    }
    entries.push(entry);
  }
  return { entries, forwardIntervals, reverseIntervals, forwardIndexes, reverseIndexes };
}

function featureEntries(
  document: MoleculeDocument,
  lanes: readonly number[],
): readonly OverviewFeatureEntry[] {
  const nameCounts = new Map<string, number>();
  for (const feature of document.features) {
    nameCounts.set(feature.name, (nameCounts.get(feature.name) ?? 0) + 1);
  }
  const seenNames = new Map<string, number>();
  return document.features.map((feature, index) => {
    const occurrence = (seenNames.get(feature.name) ?? 0) + 1;
    seenNames.set(feature.name, occurrence);
    return {
      feature,
      occurrence,
      duplicateName: (nameCounts.get(feature.name) ?? 0) > 1,
      lane: lanes[index] ?? 0,
      rangeLabel: overviewRangeLabel(feature.location.segments),
    };
  });
}

function assignedPrimerEntries(
  document: MoleculeDocument,
  preparedProjection: DocumentProjectionSnapshot | null = null,
): {
  readonly primers: readonly OverviewPrimerEntry[];
  readonly forwardLaneCount: number;
  readonly reverseLaneCount: number;
} {
  const primersByStrand = primerEntries(document, preparedProjection);
  const forwardLanes = assignLanes(primersByStrand.forwardIntervals);
  const reverseLanes = assignLanes(primersByStrand.reverseIntervals);
  const laneByIndex = new Map<number, number>();
  for (const [position, entryIndex] of primersByStrand.forwardIndexes.entries()) {
    laneByIndex.set(entryIndex, forwardLanes.lanes[position] ?? 0);
  }
  for (const [position, entryIndex] of primersByStrand.reverseIndexes.entries()) {
    laneByIndex.set(entryIndex, reverseLanes.lanes[position] ?? 0);
  }
  return {
    primers: primersByStrand.entries.map((entry, index) => ({
      ...entry,
      lane: laneByIndex.get(index) ?? 0,
    })),
    forwardLaneCount: forwardLanes.laneCount,
    reverseLaneCount: reverseLanes.laneCount,
  };
}

function laneHeight(visibleLanes: number, pitch: number): number {
  return visibleLanes === 0 ? 0 : OVERVIEW_METRICS.OVERVIEW_LANE_MARGIN_TOP + visibleLanes * pitch;
}

function overviewHeight(
  visibleFeatureLanes: number,
  visibleForwardPrimerLanes: number,
  visibleReversePrimerLanes: number,
): number {
  return (
    laneHeight(visibleFeatureLanes, OVERVIEW_METRICS.OVERVIEW_FEATURE_LANE_HEIGHT) +
    laneHeight(visibleForwardPrimerLanes, OVERVIEW_METRICS.OVERVIEW_PRIMER_LANE_HEIGHT) +
    laneHeight(visibleReversePrimerLanes, OVERVIEW_METRICS.OVERVIEW_PRIMER_LANE_HEIGHT) +
    OVERVIEW_METRICS.OVERVIEW_AXIS_HEIGHT +
    MINI_CONTENT_SLACK
  );
}

interface VisibleLanePlan {
  readonly features: number;
  readonly forward: number;
  readonly reverse: number;
}

/**
 * Allocate the available height across feature and primer lanes.
 *
 * Every non-empty group keeps at least one lane when the budget allows, so the
 * independent primer track never disappears; remaining height is added in
 * deterministic feature-first rounds until the budget is full. Lanes that do
 * not fit stay disclosed in the accessible annotation list.
 */
// eslint-disable-next-line complexity -- the allocation composes the three bounded lane groups
function visibleLanePlan(
  featureLaneCount: number,
  forwardPrimerLaneCount: number,
  reversePrimerLaneCount: number,
  budget: number,
): VisibleLanePlan {
  let features = 0;
  let forward = 0;
  let reverse = 0;
  const height = (): number => overviewHeight(features, forward, reverse);
  const tryAdd = (group: "features" | "forward" | "reverse"): boolean => {
    const before = group === "features" ? features : group === "forward" ? forward : reverse;
    const nextFeatures = group === "features" ? before + 1 : features;
    const nextForward = group === "forward" ? before + 1 : forward;
    const nextReverse = group === "reverse" ? before + 1 : reverse;
    if (overviewHeight(nextFeatures, nextForward, nextReverse) > budget) return false;
    features = nextFeatures;
    forward = nextForward;
    reverse = nextReverse;
    return true;
  };
  // Keep one lane for each non-empty group before spending height on extras.
  if (featureLaneCount > 0) tryAdd("features");
  if (forwardPrimerLaneCount > 0) tryAdd("forward");
  if (reversePrimerLaneCount > 0) tryAdd("reverse");
  let progressed = true;
  while (progressed && height() <= budget) {
    progressed = false;
    if (features < featureLaneCount) progressed = tryAdd("features") || progressed;
    if (forward < forwardPrimerLaneCount) progressed = tryAdd("forward") || progressed;
    if (reverse < reversePrimerLaneCount) progressed = tryAdd("reverse") || progressed;
  }
  return { features, forward, reverse };
}

/** Bounded lane layout for the overview strip and its accessible annotation list. */
export function overviewLayout(
  document: MoleculeDocument,
  heightBudget: number = OVERVIEW_METRICS.OVERVIEW_MAX_HEIGHT,
  preparedProjection: DocumentProjectionSnapshot | null = null,
): OverviewLayout {
  const normalizedBudget =
    Number.isFinite(heightBudget) && heightBudget > 0
      ? Math.min(OVERVIEW_METRICS.OVERVIEW_MAX_HEIGHT, Math.round(heightBudget))
      : OVERVIEW_METRICS.OVERVIEW_MAX_HEIGHT;
  const featureIntervals = document.features.map(featureLaneIntervals);
  const featureLanes = assignLanes(featureIntervals);
  const features = featureEntries(document, featureLanes.lanes);
  const primerLayout = assignedPrimerEntries(document, preparedProjection);
  const featureLaneCount = featureLanes.laneCount;
  const forwardPrimerLaneCount = primerLayout.forwardLaneCount;
  const reversePrimerLaneCount = primerLayout.reverseLaneCount;
  const visible = visibleLanePlan(
    featureLaneCount,
    forwardPrimerLaneCount,
    reversePrimerLaneCount,
    normalizedBudget,
  );
  return {
    features,
    primers: primerLayout.primers,
    featureLaneCount,
    forwardPrimerLaneCount,
    reversePrimerLaneCount,
    visibleFeatureLanes: visible.features,
    visibleForwardPrimerLanes: visible.forward,
    visibleReversePrimerLanes: visible.reverse,
    lanesOverflow:
      featureLaneCount > visible.features ||
      forwardPrimerLaneCount > visible.forward ||
      reversePrimerLaneCount > visible.reverse,
    heightBudget: normalizedBudget,
    height: overviewHeight(visible.features, visible.forward, visible.reverse),
  };
}
