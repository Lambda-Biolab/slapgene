/**
 * Sanger trace view model for the desktop renderer.
 *
 * Two responsibilities, both pure apart from the alignment call:
 *
 * 1. Decode the path-free bytes the main process returns with the one
 *    `@slapgene/science` trace reader (`parseTrace`), so a malformed file raises
 *    the reader's stable `science.trace.*` code rather than a second parser's
 *    guess. This module never invents base calls, quality or peak positions.
 * 2. Turn a decoded `Trace` into deterministic chromatogram geometry (sample
 *    window, channel scaling, base-letter placement, quality shading) and run
 *    the existing `pairwise-alignment` operation for a reference comparison.
 *
 * A trace is not a document: nothing here creates a `MoleculeDocument`, a
 * revision, a History graph or a save path.
 */
import type { MoleculeDocument, ScienceEngine, ScienceResult } from "@slapgene/core";
import {
  DEFAULT_ALIGNMENT_SCORING,
  TraceParseError,
  createSlapGeneScienceEngine,
  parseTrace,
  type PairwiseAlignmentOutput,
  type Trace,
  type TraceBase,
} from "@slapgene/science";

/** SVG plot geometry. The viewBox is fixed; CSS scales it to the dialog. */
export const TRACE_PLOT_WIDTH = 900;
export const TRACE_PLOT_HEIGHT = 220;
export const TRACE_CHANNEL_HEIGHT = 168;
export const TRACE_QUALITY_TOP = 180;
export const TRACE_QUALITY_HEIGHT = 10;
export const TRACE_LETTER_TOP = 210;
export const TRACE_LABEL_HEIGHT = 10;

/** Window choices, in samples. The default shows roughly 85 bases per view. */
export const TRACE_WINDOW_DEFAULT = 1000;
export const TRACE_WINDOW_MIN = 200;
export const TRACE_WINDOW_CHOICES: readonly number[] = [500, 1000, 2000, 4000];

/** The alignment primitive needs two non-empty sequences; say so by name. */
export const TRACE_MIN_BASES_TO_ALIGN = 20;

/**
 * End trimming keeps bases whose confidence byte is at or above this value.
 * The byte is the format's own confidence value (PCON2 for ABIF, the SCF
 * probability byte), not a Phred score, so the cutoff is deliberately low: 20
 * of the 0-255 range (about 8%) removes only clear low-confidence ends without
 * pretending the byte has a Phred interpretation.
 */
export const TRACE_TRIM_QUALITY_THRESHOLD = 20;

/** Circular-origin warning: read bases outside the aligned segment. */
export const TRACE_CIRCULAR_GAP_MIN = 25;

/** ABIF PCON2 and SCF probabilities are bytes; the view never relabels them Phred. */
export const TRACE_QUALITY_MAX = 255;

export const TRACE_CHANNEL_ORDER: readonly TraceBase[] = ["A", "C", "G", "T"];

export interface TraceBaseMark {
  /** 0-based index into `Trace.baseCalls`. */
  readonly index: number;
  readonly base: string;
  /** Sample position driving the x coordinate. */
  readonly sample: number;
  readonly x: number;
}

export interface TraceQualityMark {
  readonly index: number;
  readonly base: string;
  readonly value: number;
  /** 0 for no confidence, 1 for the maximum byte value. */
  readonly shade: number;
  readonly x: number;
  readonly width: number;
}

export interface TraceChannelPath {
  readonly channel: TraceBase;
  /** SVG `points` for one channel inside the window. */
  readonly points: string;
}

export interface TraceWindow {
  readonly startSample: number;
  readonly endSample: number;
  readonly span: number;
  readonly totalSamples: number;
  readonly firstBaseIndex: number | null;
  readonly lastBaseIndex: number | null;
  readonly bases: readonly TraceBaseMark[];
  readonly quality: readonly TraceQualityMark[];
  readonly channels: readonly TraceChannelPath[];
}

export interface TraceReadout {
  readonly index: number;
  readonly base: string;
  readonly sample: number;
  readonly quality: number | null;
  readonly text: string;
}

export interface TraceLoadSuccess {
  readonly ok: true;
  readonly fileName: string;
  readonly trace: Trace;
}

export interface TraceLoadFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type TraceLoadResult = TraceLoadSuccess | TraceLoadFailure;

export interface TraceAlignmentMismatch {
  /** Column in the gapped alignment, 0-based. */
  readonly column: number;
  readonly referenceBase: string;
  readonly readBase: string;
  /** 0-based index in the reference and read residues. */
  readonly referenceIndex: number;
  readonly readIndex: number;
}

export interface TraceAlignment {
  readonly referenceName: string;
  /** Display name of the read (the imported file name). */
  readonly traceName: string;
  /** The operation's identity, identical columns over gapped length. */
  readonly identity: number;
  readonly score: number;
  readonly gaps: number;
  readonly columns: number;
  /** Non-gap reference residues inside the aligned region. */
  readonly referenceSpan: number;
  /** Non-gap read residues inside the aligned region. */
  readonly readSpan: number;
  /** 0-based half-open reference coordinates of the aligned segment. */
  readonly referenceStart: number;
  readonly referenceEnd: number;
  /** The oriented read that was aligned, after trimming. */
  readonly orientation: TraceAlignmentOrientation;
  readonly readLength: number;
  readonly trimmedStart: number;
  readonly trimmedEnd: number;
  /** The operation's gapped strings, for callers that place per-column values. */
  readonly target: string;
  readonly query: string;
  readonly mismatches: readonly TraceAlignmentMismatch[];
}

export type TraceAlignmentOrientation = "forward" | "reverse-complement";

export interface TraceTrim {
  /** The read after leading and trailing low-confidence bases are removed. */
  readonly residues: string;
  /** Bases removed from the leading end. */
  readonly trimmedStart: number;
  /** Bases removed from the trailing end. */
  readonly trimmedEnd: number;
  readonly length: number;
  /** False when the trace carries no per-base quality to judge. */
  readonly qualityReported: boolean;
}

export interface TraceAlignmentOptions {
  /** Trim low-confidence ends before aligning. Default on. */
  readonly trim?: boolean;
}

export interface TraceCircularWarning {
  readonly code: "trace.circular-origin";
  readonly end: "start" | "end";
  /** Read bases of the trimmed read outside the aligned segment. */
  readonly clippedBases: number;
  readonly message: string;
}

export interface TraceAlignmentSuccess {
  readonly ok: true;
  readonly alignment: TraceAlignment;
}

export interface TraceAlignmentFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type TraceAlignmentOutcome = TraceAlignmentSuccess | TraceAlignmentFailure;

/** The operation's two gapped strings plus its own summary numbers. */
export interface AlignmentBlock {
  /** The reference side of the alignment, gapped. */
  readonly target: string;
  /** The read side of the alignment, gapped. */
  readonly query: string;
  readonly identity: number;
  readonly score: number;
  readonly gaps: number;
}

export interface AlignmentBlockSuccess {
  readonly ok: true;
  readonly block: AlignmentBlock;
}

export interface AlignmentBlockFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type AlignmentBlockOutcome = AlignmentBlockSuccess | AlignmentBlockFailure;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Decode the base64 payload the main process returns. */
export function decodeTraceData(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Parse a returned trace file. Every malformed input keeps the science reader's
 * own code; the UI shows that code instead of a generic failure.
 */
export function loadTrace(fileName: string, data: string): TraceLoadResult {
  let bytes: Uint8Array;
  try {
    bytes = decodeTraceData(data);
  } catch (error) {
    return {
      ok: false,
      code: "science.trace.invalid-base64",
      message: error instanceof Error ? error.message : "The trace payload is not base64",
    };
  }
  try {
    return { ok: true, fileName, trace: parseTrace(bytes, { name: fileName }) };
  } catch (error) {
    if (error instanceof TraceParseError) {
      return { ok: false, code: error.code, message: error.message };
    }
    return {
      ok: false,
      code: "science.trace.decode-failed",
      message: error instanceof Error ? error.message : "The trace could not be decoded",
    };
  }
}

/**
 * Sample position for every base call. ABIF uses PLOC1 and SCF its peak array;
 * when a format carries none the bases are spread evenly across the samples, so
 * the letters stay on the trace instead of collapsing to one x.
 */
export function baseSamplePositions(trace: Trace): readonly number[] {
  const count = trace.baseCalls.length;
  if (trace.positions.length === count) return trace.positions;
  if (count === 0) return [];
  if (count === 1 || trace.sampleCount <= 1) {
    return new Array<number>(count).fill(0);
  }
  const step = (trace.sampleCount - 1) / (count - 1);
  return Array.from({ length: count }, (_, index) => Math.round(index * step));
}

export function clampTraceWindow(
  trace: Trace,
  startSample: number,
  span: number,
): { readonly startSample: number; readonly endSample: number; readonly span: number } {
  const total = trace.sampleCount;
  if (total <= 0) return { startSample: 0, endSample: 0, span: 0 };
  const boundedSpan = Math.min(total, Math.max(TRACE_WINDOW_MIN, Math.round(span)));
  const boundedStart = Math.min(Math.max(0, Math.round(startSample)), total - boundedSpan);
  return {
    startSample: boundedStart,
    endSample: boundedStart + boundedSpan,
    span: boundedSpan,
  };
}

/** Move one window forward or backward; a move past an edge is a no-op. */
export function moveTraceWindow(
  trace: Trace,
  startSample: number,
  span: number,
  direction: -1 | 1,
): number {
  const current = clampTraceWindow(trace, startSample, span);
  return clampTraceWindow(trace, current.startSample + direction * current.span, current.span)
    .startSample;
}

/** One global scale for all four channels, so peaks keep their relative height. */
export function channelMaximum(trace: Trace): number {
  let maximum = 0;
  for (const channel of TRACE_CHANNEL_ORDER) {
    for (const value of trace.channels[channel]) {
      if (Number.isFinite(value) && value > maximum) maximum = value;
    }
  }
  return maximum;
}

/**
 * One channel as an SVG polyline. Samples are decimated to about one point per
 * horizontal pixel; a pure function of the trace, window and plot size.
 */
export function channelPoints(
  trace: Trace,
  channel: TraceBase,
  window: { readonly startSample: number; readonly endSample: number; readonly span: number },
  maximum: number,
  width = TRACE_PLOT_WIDTH,
  height = TRACE_CHANNEL_HEIGHT,
): string {
  const values = trace.channels[channel];
  if (window.span <= 0 || values.length === 0) return "";
  const step = Math.max(1, Math.ceil(window.span / width));
  const points: string[] = [];
  let lastSample = -1;
  for (let sample = window.startSample; sample < window.endSample; sample += step) {
    points.push(plotPoint(sample, values[sample] ?? 0, window, maximum, width, height));
    lastSample = sample;
  }
  const last = Math.min(window.endSample, values.length) - 1;
  if (last > lastSample) {
    points.push(plotPoint(last, values[last] ?? 0, window, maximum, width, height));
  }
  return points.join(" ");
}

/** One `x,y` polyline point for a sample, in plot coordinates. */
function plotPoint(
  sample: number,
  value: number,
  window: { readonly startSample: number; readonly span: number },
  maximum: number,
  width: number,
  height: number,
): string {
  const x = ((sample - window.startSample) / window.span) * width;
  const y = maximum <= 0 ? height : height - Math.max(0, Math.min(1, value / maximum)) * height;
  return `${String(round2(x))},${String(round2(y))}`;
}

/** Quality byte to a 0-1 shading fraction. Missing quality is not invented. */
export function qualityShade(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value / TRACE_QUALITY_MAX));
}

/** Build everything one window needs. Pure function of the trace and window. */
export function buildTraceWindow(
  trace: Trace,
  startSample: number,
  span: number,
  width = TRACE_PLOT_WIDTH,
  height = TRACE_CHANNEL_HEIGHT,
): TraceWindow {
  const bounds = clampTraceWindow(trace, startSample, span);
  const positions = baseSamplePositions(trace);
  const maximum = channelMaximum(trace);
  const bases = baseMarks(trace, positions, bounds, width);
  const markWidth = Math.max(1.5, Math.min(6, (width / Math.max(bases.length, 1)) * 0.7));
  const quality = qualityMarks(trace, bases, markWidth);
  return {
    ...bounds,
    totalSamples: trace.sampleCount,
    firstBaseIndex: bases[0]?.index ?? null,
    lastBaseIndex: bases[bases.length - 1]?.index ?? null,
    bases,
    quality,
    channels: TRACE_CHANNEL_ORDER.map((channel) => ({
      channel,
      points: channelPoints(trace, channel, bounds, maximum, width, height),
    })),
  };
}

/** Base calls inside the window, with their plot x. */
function baseMarks(
  trace: Trace,
  positions: readonly number[],
  bounds: { readonly startSample: number; readonly endSample: number; readonly span: number },
  width: number,
): TraceBaseMark[] {
  const marks: TraceBaseMark[] = [];
  for (let index = 0; index < trace.baseCalls.length; index += 1) {
    const sample = positions[index] ?? 0;
    if (sample < bounds.startSample || sample >= bounds.endSample) continue;
    const x = round2(((sample - bounds.startSample) / bounds.span) * width);
    marks.push({ index, base: trace.baseCalls.charAt(index), sample, x });
  }
  return marks;
}

/** One quality mark per visible base that carries a quality byte. */
function qualityMarks(
  trace: Trace,
  bases: readonly TraceBaseMark[],
  markWidth: number,
): TraceQualityMark[] {
  const quality: TraceQualityMark[] = [];
  for (const mark of bases) {
    const value = trace.quality[mark.index];
    if (value === undefined) continue;
    quality.push({
      index: mark.index,
      base: mark.base,
      value,
      shade: qualityShade(value),
      x: mark.x,
      width: round2(markWidth),
    });
  }
  return quality;
}

/** Nearest base call to a sample position; null when the trace has no bases. */
export function nearestBaseIndex(trace: Trace, sample: number): number | null {
  const positions = baseSamplePositions(trace);
  if (positions.length === 0) return null;
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < positions.length; index += 1) {
    const distance = Math.abs((positions[index] as number) - sample);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return bestIndex;
}

function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

/** Base-position readout used by both pointer and keyboard navigation. */
export function traceReadout(trace: Trace, index: number): TraceReadout | null {
  if (index < 0 || index >= trace.baseCalls.length) return null;
  const base = trace.baseCalls.charAt(index);
  const sample = baseSamplePositions(trace)[index] ?? 0;
  const quality = trace.quality[index];
  const suffix = quality === undefined ? "quality not reported" : `quality ${String(quality)}`;
  return {
    index,
    base,
    sample,
    quality: quality ?? null,
    text: `Base ${grouped(index + 1)} · ${base} · sample ${grouped(sample)} · ${suffix}`,
  };
}

let sharedEngine: ScienceEngine | null = null;

/** The renderer's in-process science engine; no IPC boundary for alignment. */
export function traceScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = createSlapGeneScienceEngine();
  }
  return sharedEngine;
}

function capabilityVersion(engine: ScienceEngine, operation: string): string {
  const capability = engine.capabilities().find((entry) => entry.operation === operation);
  if (capability === undefined) {
    throw new Error(`The science engine does not advertise ${operation}`);
  }
  return capability.version;
}

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): TraceAlignmentFailure {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

/** Column-by-column mismatch extraction from the operation's gapped strings. */
export function alignmentMismatches(
  target: string,
  query: string,
): readonly TraceAlignmentMismatch[] {
  const mismatches: TraceAlignmentMismatch[] = [];
  let referenceIndex = 0;
  let readIndex = 0;
  const columns = Math.max(target.length, query.length);
  for (let column = 0; column < columns; column += 1) {
    const referenceBase = target.charAt(column);
    const readBase = query.charAt(column);
    if (referenceBase === "-" || referenceBase === "") {
      if (readBase !== "-" && readBase !== "") readIndex += 1;
      continue;
    }
    if (readBase === "-" || readBase === "") {
      referenceIndex += 1;
      continue;
    }
    if (referenceBase !== readBase) {
      mismatches.push({
        column,
        referenceBase,
        readBase,
        referenceIndex,
        readIndex,
      });
    }
    referenceIndex += 1;
    readIndex += 1;
  }
  return mismatches;
}

/**
 * Trim leading and trailing bases whose stored confidence byte is below the
 * threshold. A byte exactly at the threshold is kept; a trace with no quality
 * array is not trimmed, because there is nothing to judge. All-low-quality
 * input trims to an empty read, which the caller refuses by name.
 */
export function trimTraceEnds(trace: Trace, threshold = TRACE_TRIM_QUALITY_THRESHOLD): TraceTrim {
  const count = trace.baseCalls.length;
  const quality = trace.quality;
  const qualityReported = count > 0 && quality.length === count;
  if (!qualityReported) {
    return {
      residues: trace.baseCalls,
      trimmedStart: 0,
      trimmedEnd: 0,
      length: count,
      qualityReported: false,
    };
  }
  let start = 0;
  while (start < count && (quality[start] as number) < threshold) start += 1;
  let end = count;
  while (end > start && (quality[end - 1] as number) < threshold) end -= 1;
  return {
    residues: trace.baseCalls.slice(start, end),
    trimmedStart: start,
    trimmedEnd: count - end,
    length: end - start,
    qualityReported: true,
  };
}

/** The reference-side guards shared by every alignment entry point. */
function referenceGuard(reference: MoleculeDocument): AlignmentBlockFailure | null {
  if (reference.molecule !== "dna") {
    return {
      ok: false,
      code: "trace.alignment-unsupported-molecule",
      message: `Reference alignment needs a DNA document; ${reference.name} is ${reference.molecule.toUpperCase()}`,
    };
  }
  if (reference.residues.length === 0) {
    return {
      ok: false,
      code: "trace.alignment-empty-reference",
      message: `${reference.name} has no residues to align against`,
    };
  }
  return null;
}

/**
 * One `pairwise-alignment` call; the only aligner this app uses.
 *
 * The single-trace comparison (R6e/R6g) and the reference-guided contig view
 * (R6f) both reach the operation through this function, so there is no second
 * scoring model or engine instance. The reference guards live here as well as
 * in `alignTraceToReference`, so a direct caller cannot align against a
 * non-DNA or empty reference.
 */
export async function alignResiduesToReference(
  engine: ScienceEngine,
  residues: string,
  reference: MoleculeDocument,
  requestId = "trace-reference-alignment",
): Promise<AlignmentBlockOutcome> {
  const refused = referenceGuard(reference);
  if (refused !== null) return refused;
  const result = await engine.run({
    schemaVersion: 1,
    requestId,
    operation: "pairwise-alignment",
    capabilityVersion: capabilityVersion(engine, "pairwise-alignment"),
    parameters: { ...DEFAULT_ALIGNMENT_SCORING, mode: "local" },
    inputs: [
      {
        kind: "sequence",
        molecule: "dna",
        topology: reference.topology,
        strandedness: "single",
        residues: reference.residues,
      },
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "single",
        residues,
      },
    ],
  });
  if (result.status !== "ok") return failureFrom(result);
  const output = result.outputs[0]?.value as unknown as PairwiseAlignmentOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The alignment returned no output",
    };
  }
  return {
    ok: true,
    block: {
      target: output.target,
      query: output.query,
      identity: output.identity,
      score: output.score,
      gaps: output.gaps,
    },
  };
}

/** The existing `reverse-complement` operation, not a local base table. */
async function runTraceReverseComplement(
  engine: ScienceEngine,
  residues: string,
): Promise<{ readonly ok: true; readonly residues: string } | TraceAlignmentFailure> {
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "trace-reverse-complement",
    operation: "reverse-complement",
    capabilityVersion: capabilityVersion(engine, "reverse-complement"),
    parameters: {},
    inputs: [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "single",
        residues,
      },
    ],
  });
  if (result.status !== "ok") return failureFrom(result);
  const output = result.outputs[0]?.value as unknown as { readonly residues?: string } | undefined;
  if (output === undefined || typeof output.residues !== "string") {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The reverse complement returned no sequence",
    };
  }
  return { ok: true, residues: output.residues };
}

/** 0-based half-open reference coordinates of the local aligned segment. */
function alignedReferenceBounds(
  reference: MoleculeDocument,
  target: string,
): { readonly start: number; readonly end: number } {
  const residues = target.replace(/-/gu, "");
  if (residues === "") return { start: 0, end: 0 };
  const start = reference.residues.indexOf(residues);
  if (start < 0) return { start: 0, end: residues.length };
  return { start, end: start + residues.length };
}

/**
 * Warn, without blocking, when a read may span the origin of a circular
 * reference.
 *
 * Local alignment clips unaligned read flanks for free, so the gap is measured
 * as read bases of the trimmed read outside the aligned segment. The warning
 * fires only when that gap is at least `TRACE_CIRCULAR_GAP_MIN`, the aligned segment
 * touches the reference start or end, and the reference is circular. It is a
 * heuristic: the fix is to rotate the reference, never to rotate it here.
 */
export function circularOriginWarning(
  reference: MoleculeDocument,
  alignment: TraceAlignment,
  minGap = TRACE_CIRCULAR_GAP_MIN,
): TraceCircularWarning | null {
  if (reference.topology !== "circular") return null;
  if (reference.residues.length === 0 || alignment.referenceSpan === 0) return null;
  const touchesStart = alignment.referenceStart === 0;
  const touchesEnd = alignment.referenceEnd === reference.residues.length;
  if (!touchesStart && !touchesEnd) return null;
  const clippedBases = alignment.readLength - alignment.readSpan;
  if (clippedBases < minGap) return null;
  const end = touchesStart ? "start" : "end";
  return {
    code: "trace.circular-origin",
    end,
    clippedBases,
    message: `The reference is circular and the aligned read touches its ${end} with ${String(clippedBases)} read bases outside the aligned segment. A read that spans the origin aligns as a linear molecule and may show a large gap; rotate the reference before aligning to place the whole read in one segment. This is a heuristic, not proof that the read crosses the origin.`,
  };
}

type AlignmentResult = Awaited<ReturnType<typeof alignResiduesToReference>>;
type ReverseComplementResult = Awaited<ReturnType<typeof runTraceReverseComplement>>;

/** The alignment the trace uses, its orientation and the read bases it covered. */
interface ChosenAlignment {
  readonly chosen: AlignmentBlockOutcome;
  readonly orientation: TraceAlignmentOrientation;
  readonly readResidues: string;
}

type AlignmentChoice =
  | { readonly ok: true; readonly value: ChosenAlignment }
  | { readonly ok: false; readonly outcome: TraceAlignmentOutcome };

/** The trimmed read when trimming is on, else the read unchanged. */
function trimmedRead(trace: Trace, trim: boolean): TraceTrim {
  if (trim) return trimTraceEnds(trace);
  return {
    residues: trace.baseCalls,
    trimmedStart: 0,
    trimmedEnd: 0,
    length: trace.baseCalls.length,
    qualityReported: trace.quality.length === trace.baseCalls.length,
  };
}

/** Align the reverse complement when it differs from the read; null when it cannot. */
async function reversedAlignment(
  engine: ScienceEngine,
  complement: ReverseComplementResult,
  residues: string,
  reference: MoleculeDocument,
  forward: AlignmentResult,
): Promise<AlignmentResult | null> {
  if (!complement.ok) return null;
  if (complement.residues === residues) return forward;
  return alignResiduesToReference(engine, complement.residues, reference);
}

/** Pick the higher-scoring alignment, keeping forward on a tie. */
function chooseAlignment(
  forward: AlignmentResult,
  reversed: AlignmentResult | null,
  complement: ReverseComplementResult,
  trimmedResidues: string,
): AlignmentChoice {
  const forwardWins =
    forward.ok &&
    (reversed === null || !reversed.ok || forward.block.score >= reversed.block.score);
  if (forwardWins && forward.ok) {
    return {
      ok: true,
      value: { chosen: forward, orientation: "forward", readResidues: trimmedResidues },
    };
  }
  if (reversed !== null && reversed.ok) {
    return {
      ok: true,
      value: {
        chosen: reversed,
        orientation: "reverse-complement",
        readResidues: complement.ok ? complement.residues : trimmedResidues,
      },
    };
  }
  if (!forward.ok) return { ok: false, outcome: forward };
  return {
    ok: false,
    outcome: {
      ok: false,
      code: "trace.alignment-failed",
      message: "No usable alignment was returned",
    },
  };
}

/**
 * Align the trace's base calls to a selected reference document with the
 * existing `pairwise-alignment` operation in local mode.
 *
 * Low-confidence ends are trimmed first (default on). The trimmed read and its
 * reverse complement, produced by the existing `reverse-complement` operation,
 * are both aligned; the higher operation score wins and a tie keeps forward.
 * Local mode clips unshared flanks, so the covered span is read from the
 * returned gapped strings (non-gap residues per side), not from the reference
 * length. The scoring is the legacy-compatible `DEFAULT_ALIGNMENT_SCORING`.
 */
export async function alignTraceToReference(
  engine: ScienceEngine,
  trace: Trace,
  reference: MoleculeDocument,
  options: TraceAlignmentOptions = {},
): Promise<TraceAlignmentOutcome> {
  if (trace.baseCalls.length < TRACE_MIN_BASES_TO_ALIGN) {
    return {
      ok: false,
      code: "trace.too-short-to-align",
      message: `A trace needs at least ${String(TRACE_MIN_BASES_TO_ALIGN)} base calls to align; this one has ${String(trace.baseCalls.length)}`,
    };
  }
  const refused = referenceGuard(reference);
  if (refused !== null) return refused;

  const trimmed = trimmedRead(trace, options.trim ?? true);
  if (trimmed.length < TRACE_MIN_BASES_TO_ALIGN) {
    return {
      ok: false,
      code: "trace.too-short-after-trim",
      message: `Trimming confidence bytes below ${String(TRACE_TRIM_QUALITY_THRESHOLD)} removed ${String(trimmed.trimmedStart)} leading and ${String(trimmed.trimmedEnd)} trailing bases, leaving ${String(trimmed.length)} of ${String(trace.baseCalls.length)}; at least ${String(TRACE_MIN_BASES_TO_ALIGN)} are needed to align`,
    };
  }

  const forward = await alignResiduesToReference(engine, trimmed.residues, reference);
  const complement = await runTraceReverseComplement(engine, trimmed.residues);
  const reversed = await reversedAlignment(
    engine,
    complement,
    trimmed.residues,
    reference,
    forward,
  );
  const choice = chooseAlignment(forward, reversed, complement, trimmed.residues);
  if (!choice.ok) return choice.outcome;
  const { chosen, orientation, readResidues } = choice.value;
  if (!chosen.ok) return chosen;

  const block = chosen.block;
  const referenceSpan = block.target.replace(/-/gu, "").length;
  const readSpan = block.query.replace(/-/gu, "").length;
  const bounds = alignedReferenceBounds(reference, block.target);
  return {
    ok: true,
    alignment: {
      referenceName: reference.name,
      traceName: trace.name,
      identity: block.identity,
      score: block.score,
      gaps: block.gaps,
      columns: Math.max(block.target.length, block.query.length),
      referenceSpan,
      readSpan,
      referenceStart: bounds.start,
      referenceEnd: bounds.end,
      orientation,
      readLength: readResidues.length,
      trimmedStart: trimmed.trimmedStart,
      trimmedEnd: trimmed.trimmedEnd,
      target: block.target,
      query: block.query,
      mismatches: alignmentMismatches(block.target, block.query),
    },
  };
}
