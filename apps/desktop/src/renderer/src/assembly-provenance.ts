/**
 * Source→prepared→product provenance for every Gibson part method.
 *
 * `gibson-assembly` publishes one kept `contribution` per prepared fragment.
 * That span is expressed on the prepared fragment the science consumed, which
 * for a PCR part is the designed amplicon: it starts with a synthetic 5'
 * homology tail and may be reverse-complemented. A direct part is the source
 * slice itself, and a whole-circle part is a rotation of its source. This
 * module turns those prepared windows into explicit forward-source arcs onto
 * the product, so one composition serves direct, PCR and mixed runs and a
 * direct part never loses its span because a sibling part was amplified.
 *
 * Nothing here searches a product string or subtracts lengths: the kept window
 * is the science's, and the source window is read from the prepared runs.
 */
import type { Feature, Primer } from "@slapgene/core";

import type { GibsonFeatureWindow, GibsonMappedArc } from "./annotation-remap";
import {
  type GibsonPartContribution,
  type ResolvedGibsonContributions,
} from "./assembly-contribution";

export type ProvenanceRole = "vector" | "insert";
export type ProvenanceTopology = "linear" | "circular";
export type ProvenanceOrientation = "+" | "-";

/** A named refusal, shaped like the wizard model's `NamedRefusal`. */
export interface ProvenanceRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

/** A 0-based half-open forward-source window; `end <= start` wraps an origin. */
export interface ProvenanceSourceWindow {
  readonly start: number;
  readonly end: number;
  readonly wraps: boolean;
}

/**
 * One prepared→source run.
 *
 * `source` is null for a synthetic primer tail, which has no source bases and
 * therefore carries no annotation. A real source run is order-preserving in
 * prepared coordinates unless `reversed`, and never wraps: a wrapped selection
 * is split into two runs so the mapper always sees a plain interval.
 */
export interface ProvenancePreparedRun {
  readonly preparedStart: number;
  readonly preparedEnd: number;
  readonly source: ProvenanceSourceWindow | null;
  /** True when this run's prepared bases are the reverse complement of `source`. */
  readonly reversed: boolean;
}

/** One prepared part occurrence as the composition reads it. */
export interface ProvenancePartInput {
  /** The planned-part index, vector first; the science's fragment index. */
  readonly part: number;
  /** Stable occurrence identity; two uses of one document differ here. */
  readonly occurrenceId: string;
  /** Display label only, never identity. */
  readonly name: string;
  readonly role: ProvenanceRole;
  readonly documentId: string;
  readonly sourceLength: number;
  readonly topology: ProvenanceTopology;
  readonly orientation: ProvenanceOrientation;
  /** Length of the prepared residues the assembly consumes. */
  readonly preparedLength: number;
  /** Prepared→source runs tiling `[0, preparedLength)`, in prepared order. */
  readonly runs: readonly ProvenancePreparedRun[];
  /** The source document's annotations for this occurrence. */
  readonly features: readonly Feature[];
}

/** One source window's placement on the product. */
export interface ProvenanceSourceArc {
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly productStart: number;
  readonly reversed: boolean;
}

/** One part's resolved provenance. */
export interface ProvenancePartWindow {
  readonly part: number;
  readonly occurrenceId: string;
  readonly name: string;
  readonly role: ProvenanceRole;
  readonly documentId: string;
  readonly orientation: ProvenanceOrientation;
  /** The science's kept window on the prepared part. */
  readonly prepared: { readonly start: number; readonly end: number };
  /** The same kept bases on the product. */
  readonly product: { readonly start: number; readonly end: number };
  /** Kept source arcs, in product order; empty when the window is all tail. */
  readonly source: readonly ProvenanceSourceArc[];
  /** The feature-remap window, or null when the kept bases hold no source. */
  readonly featureWindow: GibsonFeatureWindow | null;
}

export type ProvenanceOutcome =
  | { readonly ok: true; readonly parts: readonly ProvenancePartWindow[] }
  | ProvenanceRefusal;

/** A source window outside whole-base coordinates, or a wrap in one run. */
function sourceWindowRefusal(
  part: ProvenancePartInput,
  window: ProvenanceSourceWindow,
): ProvenanceRefusal | null {
  const coordinates = [window.start, window.end];
  if (
    !coordinates.every((value) => Number.isSafeInteger(value)) ||
    window.start < 0 ||
    window.end < 0 ||
    window.start > part.sourceLength ||
    window.end > part.sourceLength
  ) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `A kept source window of ${JSON.stringify(
        part.name,
      )} leaves its ${String(part.sourceLength)} bp source, so the annotation location is ambiguous`,
    );
  }
  if (window.wraps || window.end <= window.start) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `A kept source window of ${JSON.stringify(
        part.name,
      )} wraps its source origin; split the selection into two prepared runs before remapping`,
    );
  }
  return null;
}

/** The runs tile the prepared part and each source run keeps its own length. */
function runsRefusal(part: ProvenancePartInput): ProvenanceRefusal | null {
  let cursor = 0;
  for (const run of part.runs) {
    if (
      !Number.isSafeInteger(run.preparedStart) ||
      !Number.isSafeInteger(run.preparedEnd) ||
      run.preparedStart !== cursor ||
      run.preparedEnd <= run.preparedStart
    ) {
      return refusal(
        "assembly.gibson.provenance-unrepresentable",
        `The prepared runs of ${JSON.stringify(
          part.name,
        )} do not tile its ${String(part.preparedLength)} bp residues in order`,
      );
    }
    cursor = run.preparedEnd;
    if (run.source === null) continue;
    const sourceFailure = sourceWindowRefusal(part, run.source);
    if (sourceFailure !== null) return sourceFailure;
    if (run.preparedEnd - run.preparedStart !== run.source.end - run.source.start) {
      return refusal(
        "assembly.gibson.provenance-unrepresentable",
        `A prepared run of ${JSON.stringify(
          part.name,
        )} is not the same length as its source window, so the mapping is ambiguous`,
      );
    }
  }
  if (cursor !== part.preparedLength) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The prepared runs of ${JSON.stringify(
        part.name,
      )} cover ${String(cursor)} of ${String(part.preparedLength)} bp`,
    );
  }
  return null;
}

/** The contribution is a positive window inside the prepared residues. */
function contributionBoundsRefusal(
  part: ProvenancePartInput,
  contribution: GibsonPartContribution,
): ProvenanceRefusal | null {
  if (
    !Number.isSafeInteger(contribution.sourceStart) ||
    !Number.isSafeInteger(contribution.sourceEnd)
  ) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The science contribution for ${JSON.stringify(
        part.name,
      )} is not a whole-base window, so its source location is ambiguous`,
    );
  }
  if (
    contribution.sourceStart < 0 ||
    contribution.sourceEnd <= contribution.sourceStart ||
    contribution.sourceEnd > part.preparedLength
  ) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The science kept ${String(contribution.sourceStart)}..${String(
        contribution.sourceEnd,
      )} of ${JSON.stringify(part.name)}, which is only ${String(
        part.preparedLength,
      )} bp long; its source window is ambiguous`,
    );
  }
  return null;
}

/**
 * A source-bearing run must follow its part's declared orientation.
 *
 * A synthetic tail has no source, so it has no orientation to state and
 * `reversed` is not meaningful for it; the check applies only to runs that
 * carry source bases.
 */
function runOrientationRefusal(
  part: ProvenancePartInput,
  run: ProvenancePreparedRun,
): ProvenanceRefusal | null {
  if (run.source === null) return null;
  if (run.reversed === (part.orientation === "-")) return null;
  return refusal(
    "assembly.gibson.provenance-unrepresentable",
    `A prepared run of ${JSON.stringify(
      part.name,
    )} does not follow its declared orientation, so the annotation location is ambiguous`,
  );
}

/** The kept sub-window of one source-bearing run, in forward-source coordinates. */
function keptRunArc(
  run: ProvenancePreparedRun,
  start: number,
  end: number,
  productStart: number,
): ProvenanceSourceArc | null {
  const source = run.source;
  if (source === null) return null;
  const sourceStart = run.reversed
    ? source.end - (end - run.preparedStart)
    : source.start + (start - run.preparedStart);
  const sourceEnd = run.reversed
    ? source.end - (start - run.preparedStart)
    : source.start + (end - run.preparedStart);
  return { sourceStart, sourceEnd, productStart, reversed: run.reversed };
}

/**
 * The kept source arcs of one part.
 *
 * The science contribution is a prepared window in product order. Each prepared
 * run it intersects contributes the same bases' forward-source window and the
 * product offset the run starts at. A synthetic tail contributes no arc.
 */
function partArcs(
  part: ProvenancePartInput,
  contribution: GibsonPartContribution,
): { readonly ok: true; readonly arcs: readonly ProvenanceSourceArc[] } | ProvenanceRefusal {
  const bounds = contributionBoundsRefusal(part, contribution);
  if (bounds !== null) return bounds;
  const arcs: ProvenanceSourceArc[] = [];
  let preparedCursor = contribution.sourceStart;
  for (const run of part.runs) {
    const start = Math.max(run.preparedStart, contribution.sourceStart);
    const end = Math.min(run.preparedEnd, contribution.sourceEnd);
    if (end <= start) continue;
    const orientation = runOrientationRefusal(part, run);
    if (orientation !== null) return orientation;
    if (start !== preparedCursor) {
      return refusal(
        "assembly.gibson.provenance-unrepresentable",
        `The kept window of ${JSON.stringify(part.name)} leaves a gap at prepared base ${String(
          start,
        )}; a source window cannot be stated without guessing`,
      );
    }
    preparedCursor = end;
    const arc = keptRunArc(
      run,
      start,
      end,
      contribution.productStart + (start - contribution.sourceStart),
    );
    if (arc !== null) arcs.push(arc);
  }
  if (preparedCursor !== contribution.sourceEnd) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The kept window of ${JSON.stringify(part.name)} is not covered by its prepared runs`,
    );
  }
  return { ok: true, arcs };
}

/** A feature window for the kept source arcs, or null when only tails survive. */
function partFeatureWindow(
  part: ProvenancePartInput,
  arcs: readonly ProvenanceSourceArc[],
  productLength: number,
): { readonly ok: true; readonly window: GibsonFeatureWindow | null } | ProvenanceRefusal {
  const first = arcs[0];
  const last = arcs[arcs.length - 1];
  if (first === undefined || last === undefined) return { ok: true, window: null };
  let expected = first.productStart;
  for (const arc of arcs) {
    if (arc.productStart !== expected) {
      return refusal(
        "assembly.gibson.provenance-unrepresentable",
        `The kept source arcs of ${JSON.stringify(
          part.name,
        )} are not contiguous on the product, so a feature window is ambiguous`,
      );
    }
    expected = arc.productStart + (arc.sourceEnd - arc.sourceStart);
  }
  const productStart = first.productStart;
  const windowLength = expected - productStart;
  if (productStart + windowLength > productLength && part.topology === "linear") {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The kept window of ${JSON.stringify(
        part.name,
      )} runs past the ${String(productLength)} bp linear product, so a feature window is ambiguous`,
    );
  }
  const mappedArcs: GibsonMappedArc[] = arcs.map((arc) => ({
    sourceStart: arc.sourceStart,
    sourceEnd: arc.sourceEnd,
    productStart: arc.productStart,
    reversed: arc.reversed,
  }));
  return {
    ok: true,
    window: {
      kind: "mapped",
      role: part.role,
      partName: part.name,
      occurrenceId: part.occurrenceId,
      documentId: part.documentId,
      features: part.features,
      productStart,
      windowLength,
      productLength,
      sourceLength: part.sourceLength,
      reversed: part.orientation === "-",
      arcs: mappedArcs,
    },
  };
}

function refusal(code: string, message: string): ProvenanceRefusal {
  return { ok: false, code, message };
}

/**
 * Compose every part's source→prepared→product window from the science answer.
 *
 * `resolved` is the create path's single resolution of the contribution list;
 * it matched the list to parts by stable index and tiled the science's
 * product. A part whose runs do not tile its prepared residues, a wrapped
 * prepared run, or a kept window the product cannot express refuses by name
 * (`assembly.gibson.provenance-unrepresentable`) instead of dropping a
 * supported annotation.
 */
export function composeGibsonProvenance(args: {
  readonly resolved: ResolvedGibsonContributions;
  readonly parts: readonly ProvenancePartInput[];
  readonly productLength: number;
}): ProvenanceOutcome {
  const { resolved, parts, productLength } = args;
  const indexed = parts.find((part, index) => part.part !== index);
  if (indexed !== undefined) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `Planned part ${String(indexed.part)} is not at its declared position, so the science contribution cannot be matched by index`,
    );
  }

  const windows: ProvenancePartWindow[] = [];
  for (const part of parts) {
    const contribution = resolved.byPart.get(part.part);
    if (contribution === undefined) {
      return refusal(
        "assembly.gibson.provenance-unrepresentable",
        `The science published no contribution span for planned part ${String(part.part)}`,
      );
    }
    const runFailure = runsRefusal(part);
    if (runFailure !== null) return runFailure;
    const arcs = partArcs(part, contribution);
    if (!arcs.ok) return arcs;
    const featureWindow = partFeatureWindow(part, arcs.arcs, productLength);
    if (!featureWindow.ok) return featureWindow;
    windows.push({
      part: part.part,
      occurrenceId: part.occurrenceId,
      name: part.name,
      role: part.role,
      documentId: part.documentId,
      orientation: part.orientation,
      prepared: { start: contribution.sourceStart, end: contribution.sourceEnd },
      product: { start: contribution.productStart, end: contribution.productEnd },
      source: arcs.arcs,
      featureWindow: featureWindow.window,
    });
  }
  return { ok: true, parts: windows };
}

/* ------------------------------------------------------------------------- *
 * Prepared runs for each part method
 * ------------------------------------------------------------------------- */

export type RunsOutcome =
  | { readonly ok: true; readonly runs: readonly ProvenancePreparedRun[] }
  | ProvenanceRefusal;

function wholeRun(
  preparedStart: number,
  preparedEnd: number,
  sourceStart: number,
  sourceEnd: number,
  reversed: boolean,
): ProvenancePreparedRun {
  return {
    preparedStart,
    preparedEnd,
    source: { start: sourceStart, end: sourceEnd, wraps: false },
    reversed,
  };
}

/** True when `value` is a whole, non-negative coordinate candidate. */
function wholeBase(value: number): boolean {
  return Number.isSafeInteger(value);
}

function directInputRefusal(input: {
  readonly origin: number;
  readonly length: number;
  readonly sourceLength: number;
}): ProvenanceRefusal | null {
  const { origin, length, sourceLength } = input;
  if (![origin, length, sourceLength].every(wholeBase)) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The prepared part's origin ${String(origin)}, length ${String(
        length,
      )} and source length ${String(sourceLength)} are not whole bases`,
    );
  }
  if (origin < 0 || length <= 0 || sourceLength <= 0 || origin >= sourceLength) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The prepared part's origin ${String(origin)}, length ${String(
        length,
      )} and source length ${String(sourceLength)} do not describe a slice inside the source`,
    );
  }
  return null;
}

/** The runs of a source slice or circular rotation, without validation. */
function directRuns(input: {
  readonly origin: number;
  readonly length: number;
  readonly sourceLength: number;
  readonly orientation: ProvenanceOrientation;
}): readonly ProvenancePreparedRun[] {
  const { origin, length, sourceLength, orientation } = input;
  if (origin + length <= sourceLength) {
    return [wholeRun(0, length, origin, origin + length, orientation === "-")];
  }
  const highLength = sourceLength - origin;
  const lowLength = origin + length - sourceLength;
  const reversed = orientation === "-";
  if (orientation === "+") {
    return [
      wholeRun(0, highLength, origin, sourceLength, reversed),
      wholeRun(highLength, length, 0, lowLength, reversed),
    ];
  }
  return [
    wholeRun(0, lowLength, 0, lowLength, reversed),
    wholeRun(lowLength, length, origin, sourceLength, reversed),
  ];
}

/**
 * A direct part's prepared runs: a source slice, or a rotation of a circular
 * source. A selection that crosses the origin is split at the origin so each
 * run is a plain forward interval; a reverse-oriented part lists its runs in
 * reverse-complement order.
 */
export function directPartRuns(input: {
  readonly origin: number;
  readonly length: number;
  readonly sourceLength: number;
  readonly topology: ProvenanceTopology;
  readonly orientation: ProvenanceOrientation;
}): RunsOutcome {
  const failure = directInputRefusal(input);
  if (failure !== null) return failure;
  const { origin, length, sourceLength, topology } = input;
  const wraps = origin + length > sourceLength;
  if (wraps && topology !== "circular") {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The prepared part runs ${String(length)} bp from ${String(
        origin,
      )}, past the end of a linear ${String(sourceLength)} bp source`,
    );
  }
  if (length > sourceLength) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The prepared part is ${String(length)} bp but its source is only ${String(
        sourceLength,
      )} bp, so its source window would repeat`,
    );
  }
  return { ok: true, runs: directRuns(input) };
}

function pcrInputRefusal(input: {
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly sourceLength: number;
  readonly forwardFlank: number;
  readonly reverseFlank: number;
}): ProvenanceRefusal | null {
  const { sourceStart, sourceEnd, sourceLength, forwardFlank, reverseFlank } = input;
  const coordinates = [sourceStart, sourceEnd, forwardFlank, reverseFlank];
  if (!coordinates.every(wholeBase)) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The PCR source region ${String(sourceStart)}..${String(
        sourceEnd,
      )} or its tails are not whole bases`,
    );
  }
  if (sourceStart < 0 || sourceStart >= sourceLength || sourceEnd < 0 || sourceEnd > sourceLength) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The PCR source region ${String(sourceStart)}..${String(
        sourceEnd,
      )} is not inside the ${String(sourceLength)} bp source`,
    );
  }
  if (forwardFlank < 0 || reverseFlank < 0) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      "The PCR amplicon's synthetic tails cannot have a negative length",
    );
  }
  return null;
}

/** The source region as plain forward pieces, split at a circular origin. */
function pcrRegionPieces(
  sourceStart: number,
  sourceEnd: number,
  sourceLength: number,
): readonly { readonly start: number; readonly end: number }[] {
  if (sourceEnd > sourceStart) return [{ start: sourceStart, end: sourceEnd }];
  return [
    { start: sourceStart, end: sourceLength },
    ...(sourceEnd === 0 ? [] : [{ start: 0, end: sourceEnd }]),
  ];
}

/** Assemble the amplicon's tail, source and tail runs in prepared order. */
function pcrRuns(
  forwardFlank: number,
  reverseFlank: number,
  preparedLength: number,
  regionPieces: readonly { readonly start: number; readonly end: number }[],
  reversed: boolean,
): readonly ProvenancePreparedRun[] {
  const runs: ProvenancePreparedRun[] = [];
  const preparedPieces = reversed ? [...regionPieces].reverse() : regionPieces;
  let cursor = forwardFlank;
  if (forwardFlank > 0) {
    runs.push({ preparedStart: 0, preparedEnd: forwardFlank, source: null, reversed: false });
  }
  for (const piece of preparedPieces) {
    const length = piece.end - piece.start;
    runs.push(wholeRun(cursor, cursor + length, piece.start, piece.end, reversed));
    cursor += length;
  }
  if (reverseFlank > 0) {
    runs.push({
      preparedStart: cursor,
      preparedEnd: preparedLength,
      source: null,
      reversed: false,
    });
  }
  return runs;
}

/**
 * A PCR part's prepared runs: the designed amplicon begins with the assembly's
 * 5' homology tail, then the amplified source region (reverse-complemented for
 * a reverse row, and split at the source origin when it wraps), then the 3'
 * tail. Tails are source-less runs.
 */
export function pcrPartRuns(input: {
  /** 0-based start of the amplified source region on the top strand. */
  readonly sourceStart: number;
  /** 0-based half-open end; `end <= start` wraps a circular source origin. */
  readonly sourceEnd: number;
  readonly sourceLength: number;
  readonly topology: ProvenanceTopology;
  readonly orientation: ProvenanceOrientation;
  /** Synthetic bases before the source region in the prepared amplicon. */
  readonly forwardFlank: number;
  /** Synthetic bases after the source region in the prepared amplicon. */
  readonly reverseFlank: number;
  readonly preparedLength: number;
}): RunsOutcome {
  const failure = pcrInputRefusal(input);
  if (failure !== null) return failure;
  const {
    sourceStart,
    sourceEnd,
    sourceLength,
    topology,
    orientation,
    forwardFlank,
    reverseFlank,
    preparedLength,
  } = input;
  const wraps = sourceEnd <= sourceStart;
  if (wraps && topology !== "circular") {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The PCR source region ${String(sourceStart)}..${String(
        sourceEnd,
      )} crosses the origin of a linear source; its location is ambiguous`,
    );
  }
  if (wraps && sourceEnd === sourceStart) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      "The PCR source region is empty, so its provenance is ambiguous",
    );
  }
  const regionPieces = pcrRegionPieces(sourceStart, sourceEnd, sourceLength);
  const regionLength = regionPieces.reduce((sum, piece) => sum + (piece.end - piece.start), 0);
  if (forwardFlank + regionLength + reverseFlank !== preparedLength) {
    return refusal(
      "assembly.gibson.provenance-unrepresentable",
      `The PCR amplicon is ${String(preparedLength)} bp but its ${String(
        forwardFlank,
      )} bp 5' tail, ${String(regionLength)} bp source region and ${String(
        reverseFlank,
      )} bp 3' tail do not sum to it`,
    );
  }
  return {
    ok: true,
    runs: pcrRuns(forwardFlank, reverseFlank, preparedLength, regionPieces, orientation === "-"),
  };
}

/* ------------------------------------------------------------------------- *
 * Primer occurrence identity
 * ------------------------------------------------------------------------- */

/** One part's designed pair, as the primer identity reads it. */
export interface PrimerOccurrencePart {
  readonly part: number;
  readonly occurrenceId: string;
  readonly role: ProvenanceRole;
  readonly documentId: string;
  readonly pair: {
    readonly forward: { readonly name: string };
    readonly reverse: { readonly name: string };
  } | null;
}

/** One product primer's occurrence-scoped identity. */
export interface PrimerOccurrenceIdentity {
  readonly occurrenceId: string;
  readonly part: number;
  readonly role: ProvenanceRole;
  readonly documentId: string;
  readonly side: "forward" | "reverse";
  /** The product primer id, which embeds the occurrence. */
  readonly productPrimerId: string;
  /** Display label only. */
  readonly name: string;
}

/** The occurrence-scoped id a product primer must carry. */
export function gibsonPrimerProductId(occurrenceId: string, side: "forward" | "reverse"): string {
  return `gibson:${occurrenceId}:${side}`;
}

/**
 * The two primer identities of every part that has a pair.
 *
 * The same document used twice yields two occurrence ids, so its primers stay
 * distinct even though their display names are identical.
 */
export function gibsonPrimerIdentities(
  parts: readonly PrimerOccurrencePart[],
): readonly PrimerOccurrenceIdentity[] {
  return parts.flatMap((part) => {
    if (part.pair === null) return [];
    return (["forward", "reverse"] as const).map((side) => ({
      occurrenceId: part.occurrenceId,
      part: part.part,
      role: part.role,
      documentId: part.documentId,
      side,
      productPrimerId: gibsonPrimerProductId(part.occurrenceId, side),
      name: part.pair?.[side].name ?? side,
    }));
  });
}

/** Stamp a primer record with its part occurrence, leaving the display name alone. */
export function withOccurrenceIdentity(primer: Primer, occurrenceId: string): Primer {
  return { ...primer, metadata: { ...primer.metadata, occurrenceId } };
}
