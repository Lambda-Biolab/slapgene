/**
 * Agarose-gel view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module only composes the two
 * implemented, in-process operations and turns their validated output into
 * deterministic lane geometry.
 *
 * 1. `restriction-digest` turns the active DNA document plus the selected
 *    `openEnzymeDefinitions()` entries into top-strand fragment sizes.
 * 2. `gel-simulation` turns those sizes plus the chosen `GEL_LADDERS` entry and
 *    the agarose percentage into band positions on one shared scale, with the
 *    ladder lane included.
 *
 * Neither operation is reimplemented here, and no IPC channel is added. The
 * buffer choice (`TBE` or `TAE`) crosses unchanged to `gel-simulation`, which
 * owns the legacy 1.05/0.95 factors; the model never applies them itself.
 *
 * With no enzyme selected the sample lane is the uncut molecule, exactly the
 * legacy `views/gel.py::digest_sizes` rule (`[len(sequence)]`); the digest
 * operation itself requires at least one enzyme, so it is not called.
 */
import {
  GEL_LIMITS,
  gelPrimerSchema,
  moleculeDocumentFromDraft,
  type GelLane,
  type GelLaneMode,
  type GelPcr,
  type GelPrimer,
  type MoleculeDocument,
  type ScienceEngine,
  type ScienceResult,
} from "@slapgene/core";
import {
  GEL_LADDERS,
  createSlapGeneScienceEngine,
  findGelLadder,
  fullEnzymeDefinitions,
  gelLadderParameter,
  openEnzymeDefinitions,
  type GelBand,
  type GelLadderOutput,
  type GelSimulationOutput,
  type PcrOutput,
  type RestrictionDigestOutput,
} from "@slapgene/science";

/** A band is labelled only at or above this size, so dense small bands stay clean. */
export const GEL_LABEL_MIN_BP = 500;
/** Vertical space a label needs before the next labelled band may place one. */
export const GEL_LABEL_MIN_GAP_PX = 12;
export const GEL_FRAME_WIDTH = 362;
export const GEL_FRAME_HEIGHT = 352;
export const GEL_MIGRATION_TOP = 24;
export const GEL_MIGRATION_HEIGHT = 300;
export const GEL_WELL_Y = 14;
export const GEL_WELL_HEIGHT = 8;
/** Baseline of the sample-lane number row; the marker lane reads `MW` there. */
export const GEL_LANE_NUMBER_Y = 10;
export const GEL_LANE_WIDTH = 84;
export const GEL_LANE_GAP = 26;
export const GEL_LABEL_GUTTER = 76;
export const GEL_RIGHT_GUTTER = 92;

export type GelLaneId = "ladder" | "sample";
export type GelTopologyChoice = "linear" | "supercoiled";

/** The gel's starting topology follows the document, not a fixed default. */
export function defaultGelTopology(document: MoleculeDocument | null): GelTopologyChoice {
  return document?.topology === "circular" ? "supercoiled" : "linear";
}
/** A new gel's SnapGene default file name, always carrying the `.gel` suffix. */
export const DEFAULT_GEL_FILE_NAME = "Experiment 1.gel";
export const GEL_FILE_SUFFIX = ".gel";

/** A gel file name always ends `.gel`; an empty entry falls back to the default. */
export function gelFileName(value: string): string {
  const trimmed = value.trim();
  const base = trimmed.length === 0 ? DEFAULT_GEL_FILE_NAME : trimmed;
  return base.toLowerCase().endsWith(GEL_FILE_SUFFIX) ? base : `${base}${GEL_FILE_SUFFIX}`;
}

/** The two buffers `gel-simulation` accepts, exact uppercase. */
export type GelBufferChoice = "TBE" | "TAE";
export const GEL_BUFFER_CHOICES: readonly GelBufferChoice[] = ["TBE", "TAE"];

/**
 * A band's source span on the lane's map, as the science operation reported it.
 *
 * Half-open like every core span. A PCR amplicon on a circular template may
 * cross the origin, so `end` can exceed the molecule length; the preview splits
 * that one span into the two ranges the pinned OVE fork draws. A band with no
 * span (an uncut supercoiled lane, or a fragment the science operation could
 * not place) carries `null` and is not highlighted.
 */
export interface GelBandSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * Normalize a circular fragment's science span to a non-wrapping half-open
 * pair whose `end` may pass the molecule length. `restriction-digest` reports
 * the origin-crossing fragment with `end < start`; the preview splits the
 * normalized pair, and a caller never has to special-case the wrap.
 */
export function circularBandSpan(start: number, end: number, length: number): GelBandSpan {
  if (length <= 0) return { start: 0, end: 0 };
  const normalizedStart = ((start % length) + length) % length;
  const normalizedEnd = ((end % length) + length) % length;
  return normalizedEnd > normalizedStart
    ? { start: normalizedStart, end: normalizedEnd }
    : { start: normalizedStart, end: normalizedEnd + length };
}

export interface GelBandShape {
  readonly size: number;
  readonly position: number;
  readonly y: number;
  readonly thickness: number;
  readonly label: string | null;
  readonly labelX: number;
  readonly labelY: number;
  readonly labelAnchor: "start" | "end";
  readonly span: GelBandSpan | null;
}

export interface GelLaneShape {
  readonly id: GelLaneId;
  readonly name: string;
  readonly x: number;
  readonly width: number;
  readonly bands: readonly GelBandShape[];
}

export interface GelFragmentRow {
  readonly index: number;
  /** Fragment size in base pairs. */
  readonly size: number;
  /** Whole-percent share of the digest, from the fragment sizes alone. */
  readonly share: number;
}

export interface GelLayout {
  readonly width: number;
  readonly height: number;
  readonly migrationTop: number;
  readonly migrationHeight: number;
  readonly wellY: number;
  readonly wellHeight: number;
  readonly labelThreshold: number;
  /** Ladder first, sample second: the shared scale is the science range. */
  readonly lanes: readonly GelLaneShape[];
  readonly fragments: readonly GelFragmentRow[];
}

export interface GelLadderChoice {
  readonly name: string;
  readonly sizes: readonly number[];
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function formatBandSize(size: number): string {
  return `${size.toLocaleString("en-US")} bp`;
}

/** SnapGene's ladder rail is labelled in kb with one decimal. */
function formatLadderSize(size: number): string {
  return (size / 1000).toFixed(1);
}

/**
 * Band thickness grows with the log of the fragment size, so a 10 kb band is
 * visibly heavier than a 100 bp band. Bounded and rounded so the SVG is
 * byte-stable for the same fragment.
 */
export function gelBandThickness(size: number): number {
  const thickness = 1.2 + Math.log10(Math.max(size, 1)) * 1.1;
  return round3(Math.min(Math.max(thickness, 1.5), 6.5));
}

function laneX(id: GelLaneId): number {
  return id === "ladder" ? GEL_LABEL_GUTTER : GEL_LABEL_GUTTER + GEL_LANE_WIDTH + GEL_LANE_GAP;
}

/**
 * Label placement for one lane: size threshold first, then collision packing so
 * two bands closer than `GEL_LABEL_MIN_GAP_PX` never overprint each other.
 */
function labelledBands(bands: readonly GelBand[], minimumBp: number): readonly (string | null)[] {
  const labels: (string | null)[] = bands.map(() => null);
  const order = bands
    .map((band, index) => ({ index, y: GEL_MIGRATION_TOP + band.position * GEL_MIGRATION_HEIGHT }))
    .sort((left, right) => left.y - right.y);
  let lastLabelY = Number.NEGATIVE_INFINITY;
  for (const entry of order) {
    const band = bands[entry.index];
    if (band === undefined || band.size < minimumBp) continue;
    if (entry.y - lastLabelY < GEL_LABEL_MIN_GAP_PX) continue;
    labels[entry.index] = formatBandSize(band.size);
    lastLabelY = entry.y;
  }
  return labels;
}

function laneShape(
  id: GelLaneId,
  name: string,
  bands: readonly GelBand[],
  labelThreshold: number,
): GelLaneShape {
  const labels = labelledBands(bands, labelThreshold);
  const x = laneX(id);
  const labelX = id === "ladder" ? x - 6 : x + GEL_LANE_WIDTH + 6;
  const labelAnchor: "start" | "end" = id === "ladder" ? "end" : "start";
  return {
    id,
    name,
    x,
    width: GEL_LANE_WIDTH,
    bands: bands.map((band, index) => {
      const y = round3(GEL_MIGRATION_TOP + band.position * GEL_MIGRATION_HEIGHT);
      return {
        size: band.size,
        position: round3(band.position),
        y,
        thickness: gelBandThickness(band.size),
        label: labels[index] ?? null,
        labelX,
        labelY: round3(y - 4),
        labelAnchor,
        span: null,
      };
    }),
  };
}

export interface GelLayoutOptions {
  readonly sampleName: string;
  readonly ladderName: string | null;
  readonly labelThreshold?: number;
}

/**
 * Turn validated science output into lanes on one vertical scale. The sample
 * and ladder positions already share one size range because they come from a
 * single `gel-simulation` call, so equal positions land on the same y.
 */
export function buildGelLayout(
  sample: readonly GelBand[],
  ladder: GelLadderOutput | null,
  options: GelLayoutOptions,
): GelLayout {
  const labelThreshold = options.labelThreshold ?? GEL_LABEL_MIN_BP;
  const sampleLane = laneShape("sample", options.sampleName, sample, labelThreshold);
  const lanes: GelLaneShape[] =
    ladder === null
      ? [sampleLane]
      : [
          laneShape("ladder", options.ladderName ?? ladder.name, ladder.bands, labelThreshold),
          sampleLane,
        ];
  const total = sample.reduce((sum, band) => sum + band.size, 0);
  const fragments = sample.map((band, index) => ({
    index: index + 1,
    size: band.size,
    share: total === 0 ? 0 : Math.round((band.size / total) * 100),
  }));
  return {
    width: GEL_FRAME_WIDTH,
    height: GEL_FRAME_HEIGHT,
    migrationTop: GEL_MIGRATION_TOP,
    migrationHeight: GEL_MIGRATION_HEIGHT,
    wellY: GEL_WELL_Y,
    wellHeight: GEL_WELL_HEIGHT,
    labelThreshold,
    lanes,
    fragments,
  };
}

export interface GelRequest {
  readonly document: MoleculeDocument;
  readonly enzymeNames: readonly string[];
  readonly ladderName: string;
  readonly agarosePercent: number;
  readonly topology: string;
  readonly buffer: GelBufferChoice;
}

export interface GelSuccess {
  readonly ok: true;
  readonly layout: GelLayout;
  readonly siteCount: number;
  readonly enzymeNames: readonly string[];
  readonly topology: GelTopologyChoice;
  readonly agarosePercent: number;
  readonly buffer: GelBufferChoice;
}

export interface GelFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type GelOutcome = GelSuccess | GelFailure;

export const GEL_LADDER_CHOICES: readonly GelLadderChoice[] = GEL_LADDERS.map((ladder) => ({
  name: ladder.name,
  sizes: ladder.sizes,
}));

export interface GelEnzymeChoice {
  readonly name: string;
  readonly site: string;
}

/** The shipped catalog as checkbox rows; the digest receives only checked names. */
export const GEL_ENZYME_CHOICES: readonly GelEnzymeChoice[] = openEnzymeDefinitions().map(
  ({ name, site }) => ({ name, site }),
);

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function gelScienceEngine(): ScienceEngine {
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

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): GelFailure {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

/**
 * Run the digest and the gel simulation for one document and control set.
 *
 * Every rejection is the science operation's own named diagnostic; this module
 * adds only the UI-level guards a science operation cannot see (a non-DNA
 * document, an empty document, an unknown ladder name).
 */
export async function computeGel(engine: ScienceEngine, request: GelRequest): Promise<GelOutcome> {
  const resolved = resolveGelRequest(request);
  if (!resolved.ok) return resolved.failure;
  const ladder = resolved.ladder;
  const input = {
    kind: "sequence" as const,
    molecule: request.document.molecule,
    topology: request.document.topology,
    strandedness: request.document.strandedness,
    residues: request.document.residues,
  };
  const selected = openEnzymeDefinitions().filter((enzyme) =>
    request.enzymeNames.includes(enzyme.name),
  );
  const digest = await gelDigest(engine, input, selected, request);
  if (!digest.ok) return digest.failure;
  const gem = await engine.run({
    schemaVersion: 1,
    requestId: "gel-simulation",
    operation: "gel-simulation",
    capabilityVersion: capabilityVersion(engine, "gel-simulation"),
    parameters: {
      fragmentSizes: digest.fragmentSizes,
      agarosePercent: request.agarosePercent,
      topology: request.topology,
      ladder: gelLadderParameter(ladder),
      buffer: request.buffer,
    },
    inputs: [input],
  });
  if (gem.status !== "ok") return failureFrom(gem);
  const output = gem.outputs[0]?.value as unknown as GelSimulationOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The gel simulation returned no output",
    };
  }
  return {
    ok: true,
    layout: buildGelLayout(output.bands, output.ladder, {
      sampleName: request.document.name,
      ladderName: ladder.name,
    }),
    siteCount: digest.siteCount,
    enzymeNames: selected.map((enzyme) => enzyme.name),
    topology: output.topology,
    agarosePercent: request.agarosePercent,
    buffer: request.buffer,
  };
}

type GelRequestResolution =
  | { readonly ok: true; readonly ladder: NonNullable<ReturnType<typeof findGelLadder>> }
  | { readonly ok: false; readonly failure: GelFailure };

/** The UI-level guards a science operation cannot see. */
function resolveGelRequest(request: GelRequest): GelRequestResolution {
  const ladder = findGelLadder(request.ladderName);
  if (ladder === undefined) {
    return {
      ok: false,
      failure: {
        ok: false,
        code: "gel.unknown-ladder",
        message: `Ladder ${JSON.stringify(request.ladderName)} is not one of the shipped ladders`,
      },
    };
  }
  if (request.document.molecule !== "dna") {
    return {
      ok: false,
      failure: {
        ok: false,
        code: "gel.unsupported-molecule",
        message: `Agarose-gel simulation needs a DNA document; this document is ${request.document.molecule.toUpperCase()}`,
      },
    };
  }
  if (request.document.residues.length === 0) {
    return {
      ok: false,
      failure: {
        ok: false,
        code: "gel.empty-document",
        message: "The active document has no residues to digest",
      },
    };
  }
  return { ok: true, ladder };
}

type GelDigestResult =
  | {
      readonly ok: true;
      readonly fragmentSizes: readonly number[];
      readonly siteCount: number;
    }
  | { readonly ok: false; readonly failure: GelFailure };

/** One catalogue enzyme definition, as the digest takes it. */
type GelEnzymeDefinition = ReturnType<typeof openEnzymeDefinitions>[number];

/** The fragment sizes the digest answers, or the uncut molecule's one band. */
async function gelDigest(
  engine: ScienceEngine,
  input: {
    readonly kind: "sequence";
    readonly molecule: MoleculeDocument["molecule"];
    readonly topology: "linear" | "circular";
    readonly strandedness: "single" | "double";
    readonly residues: string;
  },
  selected: readonly GelEnzymeDefinition[],
  request: GelRequest,
): Promise<GelDigestResult> {
  if (selected.length === 0) {
    // Legacy `digest_sizes`: no recognised enzyme leaves the molecule uncut.
    return { ok: true, fragmentSizes: [request.document.residues.length], siteCount: 0 };
  }
  const digest = await engine.run({
    schemaVersion: 1,
    requestId: "gel-restriction-digest",
    operation: "restriction-digest",
    capabilityVersion: capabilityVersion(engine, "restriction-digest"),
    parameters: { enzymes: selected },
    inputs: [input],
  });
  if (digest.status !== "ok") return { ok: false, failure: failureFrom(digest) };
  const output = digest.outputs[0]?.value as unknown as RestrictionDigestOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      failure: {
        ok: false,
        code: "science.invalid-output",
        message: "The digest returned no output",
      },
    };
  }
  return {
    ok: true,
    fragmentSizes: output.fragments.map((fragment) => fragment.length),
    siteCount: output.sites.length,
  };
}

/* ------------------------------------------------------------------------- */
/* Analysis-document (gel tab) support                                        */
/* ------------------------------------------------------------------------- */

/** The full catalogue is what a lane enzyme selector may offer. */
export interface GelFullEnzymeChoice {
  readonly name: string;
  readonly site: string;
}

export const GEL_FULL_ENZYME_CHOICES: readonly GelFullEnzymeChoice[] = fullEnzymeDefinitions().map(
  ({ name, site }) => ({ name, site }),
);

/** The sequence snapshot a gel sample lane carries (core `GelSource`). */
export interface GelLaneSource {
  readonly name: string;
  readonly residues: string;
  readonly topology: "linear" | "circular";
  /** Primers snapshotted with the source, so a PCR lane stays self-contained. */
  readonly primers?: readonly GelPrimer[] | undefined;
}

export interface GelLaneBands {
  readonly id: string;
  readonly label: string;
  readonly bands: readonly GelBand[];
  /** One source span per band, in the same order; `null` when unavailable. */
  readonly spans: readonly (GelBandSpan | null)[];
  readonly fragments: readonly GelFragmentRow[];
  readonly siteCount: number;
  readonly topology: GelTopologyChoice;
}

export interface GelCollectionLaneInput {
  readonly id: string;
  readonly label: string;
  readonly source: GelLaneSource;
  readonly mode: GelLaneMode;
  readonly enzymes: readonly string[];
  /** The pair a PCR lane amplifies; absent or null on every other mode. */
  readonly pcr?: GelPcr | null;
}

export interface GelCollectionRequest {
  readonly lanes: readonly GelCollectionLaneInput[];
  readonly ladderName: string;
  readonly agarosePercent: number;
  readonly buffer: GelBufferChoice;
}

export interface GelCollectionSuccess {
  readonly ok: true;
  readonly lanes: readonly GelLaneBands[];
  readonly ladder: GelLadderOutput;
}

export type GelCollectionOutcome = GelCollectionSuccess | GelFailure;

interface GelLaneSimulationSuccess {
  readonly ok: true;
  readonly bands: readonly GelBand[];
  readonly spans: readonly (GelBandSpan | null)[];
  readonly ladder: GelLadderOutput;
  readonly siteCount: number;
}

type GelLaneSimulationOutcome = GelLaneSimulationSuccess | GelFailure;

function fragmentsFrom(bands: readonly GelBand[]): readonly GelFragmentRow[] {
  const total = bands.reduce((sum, band) => sum + band.size, 0);
  return bands.map((band, index) => ({
    index: index + 1,
    size: band.size,
    share: total === 0 ? 0 : Math.round((band.size / total) * 100),
  }));
}

/** One selectable fragment row: its band's own index and its size. */
export interface GelLaneFragmentRow {
  /** Zero-based index into the lane's bands, the key the band selects too. */
  readonly bandIndex: number;
  readonly size: number;
}

/**
 * The selectable fragment rows for one lane.
 *
 * Only a lane that ran a digest with at least one enzyme, or a PCR reaction,
 * lists its bands. Rows are sorted by descending size and keep `bandIndex`, so
 * a row and its band select the same highlight. An uncut lane, an enzyme-less
 * digest, a marker lane and a lane whose layout has not settled have no rows.
 */
export function gelLaneFragmentRows(
  lane: GelLane,
  bandSizes: readonly number[] | null,
): readonly GelLaneFragmentRow[] {
  if (lane.kind !== "sample" || lane.source === null) return [];
  const ranDigest = lane.mode === "digest" && lane.enzymes.length > 0;
  const ranPcr = lane.mode === "pcr";
  if (!ranDigest && !ranPcr) return [];
  if (bandSizes === null) return [];
  return bandSizes
    .map((size, bandIndex) => ({ bandIndex, size }))
    .sort((left, right) => right.size - left.size || left.bandIndex - right.bandIndex);
}

async function digestAndSimulate(
  engine: ScienceEngine,
  input: {
    readonly source: GelLaneSource;
    readonly enzymeNames: readonly string[];
    readonly definitions: readonly { readonly name: string; readonly site: string }[];
    /** A PCR amplicon replaces the digest; the lane draws one band. */
    readonly amplicon: {
      readonly length: number;
      readonly span: GelBandSpan | null;
    } | null;
    readonly ladderName: string;
    readonly agarosePercent: number;
    readonly topology: GelTopologyChoice;
    readonly buffer: GelBufferChoice;
  },
): Promise<GelLaneSimulationOutcome> {
  const ladder = findGelLadder(input.ladderName);
  if (ladder === undefined) {
    return {
      ok: false,
      code: "gel.unknown-ladder",
      message: `Ladder ${JSON.stringify(input.ladderName)} is not one of the shipped ladders`,
    };
  }
  const scienceInput = {
    kind: "sequence" as const,
    molecule: "dna" as const,
    topology: input.source.topology,
    strandedness: "double" as const,
    residues: input.source.residues,
  };
  const selected = selectedEnzymes(input);
  const unknownEnzymes = unknownEnzymesFor(input);
  if (unknownEnzymes.length > 0) {
    return {
      ok: false,
      code: "gel.unknown-enzyme",
      message: `Enzyme ${unknownEnzymes.map((name) => JSON.stringify(name)).join(", ")} is not in the shipped enzyme catalogue`,
    };
  }

  const plan = await laneFragmentPlan(engine, input, selected, scienceInput);
  if (!plan.ok) return plan.failure;

  const gem = await engine.run({
    schemaVersion: 1,
    requestId: "gel-lane-simulation",
    operation: "gel-simulation",
    capabilityVersion: capabilityVersion(engine, "gel-simulation"),
    parameters: {
      fragmentSizes: plan.fragmentSizes,
      agarosePercent: input.agarosePercent,
      topology: input.topology,
      ladder: gelLadderParameter(ladder),
      buffer: input.buffer,
    },
    inputs: [scienceInput],
  });
  if (gem.status !== "ok") return failureFrom(gem);
  const output = gem.outputs[0]?.value as unknown as GelSimulationOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The gel simulation returned no output",
    };
  }
  if (output.ladder === null) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The gel simulation returned no ladder for a lane that requested one",
    };
  }
  return {
    ok: true,
    ladder: output.ladder,
    bands: output.bands,
    spans: plan.fragmentSpans,
    siteCount: plan.siteCount,
  };
}

/**
 * A gel lane's starting topology is a label: circular uncut runs supercoiled; a
 * digest or a PCR amplicon is a linear fragment.
 */
export function gelLaneTopology(source: GelLaneSource, mode: GelLaneMode): GelTopologyChoice {
  return mode === "uncut" && source.topology === "circular" ? "supercoiled" : "linear";
}

/**
 * The amplicon span the PCR operation implies, in lane-source coordinates.
 *
 * The operation publishes `annealing` only when a primer carries a 5' tail;
 * otherwise its product is the exact templated core. A tailed pair uses the
 * two reported binding sites directly, including a circular origin crossing.
 * An untailed pair is located by the product string, which is the operation's
 * own output, not a binding model recomputed here. A product that cannot be
 * placed leaves the band unhighlighted rather than guessing a position.
 */
export function pcrAmpliconSpan(
  output: Pick<PcrOutput, "product" | "length" | "annealing">,
  residues: string,
  circular: boolean,
): GelBandSpan | null {
  const size = residues.length;
  if (size === 0) return null;
  const annealing = output.annealing;
  if (annealing !== undefined) return annealingSpan(annealing, size, circular);
  return productSpan(output, residues, size, circular);
}

/** The span of a tailed pair, from the operation's two reported binding sites. */
function annealingSpan(
  annealing: NonNullable<PcrOutput["annealing"]>,
  size: number,
  circular: boolean,
): GelBandSpan | null {
  const start = annealing.forward.bindingStart;
  let end = annealing.reverse.bindingEnd;
  if (circular && end <= start) end += size;
  if (start < 0 || start >= size || end <= start) return null;
  return { start, end };
}

/** The span of an untailed pair, located by the operation's own product string. */
function productSpan(
  output: Pick<PcrOutput, "product" | "length">,
  residues: string,
  size: number,
  circular: boolean,
): GelBandSpan | null {
  if (!Number.isInteger(output.length) || output.length <= 0) return null;
  const haystack = (circular ? residues + residues : residues).toUpperCase();
  const index = haystack.indexOf(output.product.toUpperCase());
  if (index < 0 || index >= size) return null;
  return { start: index, end: index + output.length };
}

/** The enzyme definitions the lane's digest uses; none for an amplicon lane. */
function selectedEnzymes(input: {
  readonly amplicon: unknown;
  readonly enzymeNames: readonly string[];
  readonly definitions: readonly { readonly name: string; readonly site: string }[];
}): readonly { readonly name: string; readonly site: string }[] {
  if (input.amplicon !== null) return [];
  return input.definitions.filter((enzyme) => input.enzymeNames.includes(enzyme.name));
}

/** The lane's named enzymes the catalogue does not carry. */
function unknownEnzymesFor(input: {
  readonly amplicon: unknown;
  readonly enzymeNames: readonly string[];
  readonly definitions: readonly { readonly name: string; readonly site: string }[];
}): readonly string[] {
  if (input.amplicon !== null) return [];
  return input.enzymeNames.filter(
    (name) => !input.definitions.some((enzyme) => enzyme.name === name),
  );
}

type LaneFragmentPlan =
  | {
      readonly ok: true;
      readonly fragmentSizes: readonly number[];
      readonly fragmentSpans: readonly (GelBandSpan | null)[];
      readonly siteCount: number;
    }
  | { readonly ok: false; readonly failure: GelFailure };

/** The band sizes and map spans the lane's digest, amplicon or uncut state yields. */
async function laneFragmentPlan(
  engine: ScienceEngine,
  input: {
    readonly source: GelLaneSource;
    readonly amplicon: { readonly length: number; readonly span: GelBandSpan | null } | null;
  },
  selected: readonly { readonly name: string; readonly site: string }[],
  scienceInput: {
    readonly kind: "sequence";
    readonly molecule: "dna";
    readonly topology: "linear" | "circular";
    readonly strandedness: "double";
    readonly residues: string;
  },
): Promise<LaneFragmentPlan> {
  const amplicon = input.amplicon;
  if (amplicon !== null) {
    return {
      ok: true,
      fragmentSizes: [amplicon.length],
      fragmentSpans: [amplicon.span],
      siteCount: 0,
    };
  }
  if (selected.length === 0) {
    // An uncut lane, or an enzyme-less digest the user has not finished
    // configuring: the whole molecule is the band, and a supercoiled molecule
    // has no map span at all.
    return {
      ok: true,
      fragmentSizes: [input.source.residues.length],
      fragmentSpans: [null],
      siteCount: 0,
    };
  }
  const digest = await engine.run({
    schemaVersion: 1,
    requestId: "gel-lane-restriction-digest",
    operation: "restriction-digest",
    capabilityVersion: capabilityVersion(engine, "restriction-digest"),
    parameters: { enzymes: selected },
    inputs: [scienceInput],
  });
  if (digest.status !== "ok") return { ok: false, failure: failureFrom(digest) };
  const output = digest.outputs[0]?.value as unknown as RestrictionDigestOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      failure: {
        ok: false,
        code: "science.invalid-output",
        message: "The digest returned no output",
      },
    };
  }
  // A linear cut exactly on a boundary yields a zero-length fragment, which
  // has no band. The legacy gel dropped non-positive sizes; gel-simulation
  // refuses them, so drop them here instead of failing the whole gel. The
  // science spans stay parallel to the surviving sizes.
  const placed = output.fragments.filter((fragment) => fragment.length > 0);
  return {
    ok: true,
    fragmentSizes: placed.map((fragment) => fragment.length),
    fragmentSpans: placed.map((fragment) => laneBandSpan(input.source, fragment)),
    siteCount: output.sites.length,
  };
}

/** One fragment's map span, wrapped when the source is circular. */
function laneBandSpan(
  source: GelLaneSource,
  fragment: { readonly start: number; readonly end: number },
): GelBandSpan {
  if (source.topology !== "circular") {
    return { start: fragment.start, end: fragment.end };
  }
  return circularBandSpan(fragment.start, fragment.end, source.residues.length);
}

/**
 * The amplicon length the science PCR operation returns for one lane snapshot.
 * The renderer never models annealing itself: the lane's primer pair and
 * topology go to `pcr-amplification`, and its named diagnostic is the refusal.
 */
async function pcrAmpliconLength(
  engine: ScienceEngine,
  lane: GelCollectionLaneInput,
): Promise<
  { readonly ok: true; readonly length: number; readonly span: GelBandSpan | null } | GelFailure
> {
  const pair = lane.pcr ?? null;
  if (pair === null) {
    return {
      ok: false,
      code: "gel.pcr-without-primers",
      message: "A PCR lane needs a forward and a reverse primer",
    };
  }
  const pcr = await engine.run({
    schemaVersion: 1,
    requestId: "gel-lane-pcr-amplification",
    operation: "pcr-amplification",
    capabilityVersion: capabilityVersion(engine, "pcr-amplification"),
    parameters: {
      forwardPrimer: pair.forward.sequence,
      reversePrimer: pair.reverse.sequence,
      circular: lane.source.topology === "circular",
    },
    inputs: [
      {
        kind: "sequence",
        molecule: "dna",
        topology: lane.source.topology,
        strandedness: "double",
        residues: lane.source.residues,
      },
    ],
  });
  if (pcr.status !== "ok") return failureFrom(pcr);
  const output = pcr.outputs[0]?.value as unknown as PcrOutput | undefined;
  if (output === undefined || typeof output.length !== "number") {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The PCR operation returned no amplicon length",
    };
  }
  return {
    ok: true,
    length: output.length,
    span: pcrAmpliconSpan(output, lane.source.residues, lane.source.topology === "circular"),
  };
}

/**
 * Simulate every sample lane of a gel document. The ladder bands come from the
 * first successful lane, so all lanes share exactly the same scale; marker
 * lanes are rendered from that ladder and do not need their own simulation.
 */
export async function computeGelCollection(
  engine: ScienceEngine,
  request: GelCollectionRequest,
): Promise<GelCollectionOutcome> {
  const lanes: GelLaneBands[] = [];
  let ladder: GelLadderOutput | null = null;
  for (const lane of request.lanes) {
    const modeFailure = laneModeFailure(lane);
    if (modeFailure !== null) return modeFailure;
    const effectiveMode = effectiveLaneMode(lane);
    const topology = gelLaneTopology(lane.source, effectiveMode);
    const amplicon = await laneAmplicon(engine, lane);
    if (!amplicon.ok) return amplicon.failure;
    const outcome = await digestAndSimulate(engine, {
      source: lane.source,
      enzymeNames: effectiveMode === "digest" ? lane.enzymes : [],
      definitions: fullEnzymeDefinitions(),
      amplicon: amplicon.amplicon,
      ladderName: request.ladderName,
      agarosePercent: request.agarosePercent,
      topology,
      buffer: request.buffer,
    });
    if (!outcome.ok) return outcome;
    ladder ??= outcome.ladder;
    lanes.push({
      id: lane.id,
      label: lane.label,
      bands: outcome.bands,
      spans: outcome.spans,
      fragments: fragmentsFrom(outcome.bands),
      siteCount: outcome.siteCount,
      topology,
    });
  }
  if (ladder === null) {
    return {
      ok: false,
      code: "gel.no-lanes",
      message: "A gel needs at least one sample lane to simulate",
    };
  }
  return { ok: true, lanes, ladder };
}

/**
 * The mode a lane actually runs. An enzyme-less digest is an unfinished lane,
 * not a refusal: it runs uncut, so a circular source is supercoiled and a
 * linear one runs at full length. The lane-band builder sees an empty enzyme
 * list and draws that one uncut band for every caller (layout, export and the
 * lane list).
 */
function effectiveLaneMode(lane: GelCollectionLaneInput): GelLaneMode {
  if (lane.mode === "digest" && lane.enzymes.length === 0) return "uncut";
  return lane.mode;
}

type LaneAmplicon =
  | {
      readonly ok: true;
      readonly amplicon: { readonly length: number; readonly span: GelBandSpan | null } | null;
    }
  | { readonly ok: false; readonly failure: GelFailure };

/** The PCR amplicon a PCR lane runs, or null for every other mode. */
async function laneAmplicon(
  engine: ScienceEngine,
  lane: GelCollectionLaneInput,
): Promise<LaneAmplicon> {
  if (lane.mode !== "pcr") return { ok: true, amplicon: null };
  const result = await pcrAmpliconLength(engine, lane);
  if (!result.ok) return { ok: false, failure: result };
  return { ok: true, amplicon: { length: result.length, span: result.span } };
}

/** The lane-mode refusals the science operations cannot see. */
function laneModeFailure(lane: GelCollectionLaneInput): GelFailure | null {
  if (lane.mode !== "pcr") {
    if (lane.mode !== "uncut" || lane.enzymes.length === 0) return null;
    return {
      ok: false,
      code: "gel.uncut-with-enzymes",
      message: "An uncut lane carries no enzymes",
    };
  }
  if ((lane.pcr ?? null) === null) {
    return {
      ok: false,
      code: "gel.pcr-without-primers",
      message: "A PCR lane needs a forward and a reverse primer",
    };
  }
  if (lane.enzymes.length === 0) return null;
  return {
    ok: false,
    code: "gel.pcr-with-enzymes",
    message: "A PCR lane amplifies; it carries no digest enzymes",
  };
}

export interface GelCollectionLaneShape {
  readonly id: string;
  readonly label: string;
  readonly marker: boolean;
  /** The 1-based sample-lane number SnapGene prints above the lane; null for the marker. */
  readonly number: number | null;
  readonly topology: GelTopologyChoice | null;
  readonly x: number;
  readonly width: number;
  readonly bands: readonly GelBandShape[];
  readonly fragments: readonly GelFragmentRow[];
}

export interface GelCollectionLayout {
  readonly width: number;
  readonly height: number;
  readonly migrationTop: number;
  readonly migrationHeight: number;
  readonly wellY: number;
  readonly wellHeight: number;
  readonly laneNumberY: number;
  readonly labelThreshold: number;
  readonly lanes: readonly GelCollectionLaneShape[];
}

export interface GelCollectionLayoutLane {
  readonly id: string;
  readonly label: string;
  readonly marker: boolean;
  readonly topology: GelTopologyChoice | null;
  readonly bands: readonly GelBand[];
  /** One source span per band, in band order; null when the band has none. */
  readonly spans: readonly (GelBandSpan | null)[];
  readonly fragments: readonly GelFragmentRow[];
}

/**
 * Lay the marker and sample lanes out side by side on one shared scale. The
 * band positions already come from `gel-simulation`, so this only assigns x
 * coordinates and label geometry; no migration is recomputed here.
 */
export function buildGelCollectionLayout(
  lanes: readonly GelCollectionLayoutLane[],
  options: { readonly labelThreshold?: number } = {},
): GelCollectionLayout {
  const labelThreshold = options.labelThreshold ?? GEL_LABEL_MIN_BP;
  let sampleNumber = 0;
  const shapes: GelCollectionLaneShape[] = lanes.map((lane, index) => {
    const x = GEL_LABEL_GUTTER + index * (GEL_LANE_WIDTH + GEL_LANE_GAP);
    // Only the marker rail is annotated: its kb ladder sizes sit in the left
    // gutter, right-aligned. Sample sizes live in the lane list, so the figure
    // never draws a sample name or a sample band-size label.
    const labels = lane.marker ? labelledBands(lane.bands, labelThreshold) : [];
    const labelX = lane.marker ? x - 8 : x + GEL_LANE_WIDTH + 6;
    if (!lane.marker) sampleNumber += 1;
    return {
      id: lane.id,
      label: lane.label,
      marker: lane.marker,
      number: lane.marker ? null : sampleNumber,
      topology: lane.topology,
      x,
      width: GEL_LANE_WIDTH,
      fragments: lane.fragments,
      bands: lane.bands.map((band, bandIndex) => {
        const y = round3(GEL_MIGRATION_TOP + band.position * GEL_MIGRATION_HEIGHT);
        const bpLabel: string | null = lane.marker ? (labels[bandIndex] ?? null) : null;
        return {
          size: band.size,
          position: round3(band.position),
          y,
          thickness: gelBandThickness(band.size),
          label: bpLabel === null ? null : formatLadderSize(band.size),
          labelX,
          labelY: round3(y - 4),
          labelAnchor: lane.marker ? ("end" as const) : ("start" as const),
          span: lane.spans[bandIndex] ?? null,
        };
      }),
    };
  });
  const width = Math.max(
    GEL_FRAME_WIDTH,
    GEL_LABEL_GUTTER +
      lanes.length * GEL_LANE_WIDTH +
      Math.max(0, lanes.length - 1) * GEL_LANE_GAP +
      GEL_RIGHT_GUTTER,
  );
  return {
    width,
    height: GEL_FRAME_HEIGHT,
    migrationTop: GEL_MIGRATION_TOP,
    migrationHeight: GEL_MIGRATION_HEIGHT,
    wellY: GEL_WELL_Y,
    wellHeight: GEL_WELL_HEIGHT,
    laneNumberY: GEL_LANE_NUMBER_Y,
    labelThreshold,
    lanes: shapes,
  };
}

/** One drawn lane in document order: its stable id, live label and lane kind. */
export interface GelCollectionOrderLane {
  readonly id: string;
  readonly label: string;
  readonly marker: boolean;
}

const MARKER_LAYOUT_ID = "marker";

/**
 * The implicit order older callers use: the marker lane at `markerPosition`
 * among the sample lanes, which stay in the order the outcome returned.
 */
function markerPositionOrder(
  outcome: GelCollectionSuccess,
  markerPosition: number,
): readonly GelCollectionOrderLane[] {
  const samples: GelCollectionOrderLane[] = outcome.lanes.map((lane) => ({
    id: lane.id,
    label: lane.label,
    marker: false,
  }));
  const position = Number.isFinite(markerPosition)
    ? Math.min(Math.max(Math.trunc(markerPosition), 0), samples.length)
    : 0;
  const order = [...samples];
  order.splice(position, 0, {
    id: MARKER_LAYOUT_ID,
    label: outcome.ladder.name,
    marker: true,
  });
  return order;
}

/**
 * Build the render model from a completed collection outcome.
 *
 * `order` is the lane order the gel document shows, so the drawn lane order is
 * the document order and not a cached simulation order: a move is visible in
 * the figure in the same commit, before the re-simulation finishes. A sample
 * lane that is newer than the outcome (a duplicate, or a just-created lane)
 * still gets its well and label; its bands arrive with the next outcome. A
 * number is accepted for older callers and means "marker at this position,
 * samples in outcome order". Out-of-range numbers clamp to the ends; the
 * default keeps the marker first so existing documents are unchanged.
 */
export function gelCollectionLayout(
  outcome: GelCollectionSuccess,
  order: readonly GelCollectionOrderLane[] | number = 0,
): GelCollectionLayout {
  const ordered = typeof order === "number" ? markerPositionOrder(outcome, order) : order;
  const samplesById = new Map(outcome.lanes.map((lane) => [lane.id, lane]));
  const markerBands = outcome.ladder.bands;
  const markerShape: GelCollectionLayoutLane = {
    id: MARKER_LAYOUT_ID,
    label: outcome.ladder.name,
    marker: true,
    topology: null,
    bands: markerBands,
    spans: markerBands.map(() => null),
    fragments: fragmentsFrom(markerBands),
  };
  const lanes: GelCollectionLayoutLane[] = ordered.map((entry) => {
    if (entry.marker) {
      return markerShape;
    }
    const sample = samplesById.get(entry.id);
    return {
      id: entry.id,
      label: entry.label,
      marker: false,
      topology: sample?.topology ?? null,
      bands: sample?.bands ?? [],
      spans: sample?.spans ?? [],
      fragments: sample?.fragments ?? [],
    };
  });
  return buildGelCollectionLayout(lanes, {});
}

/* ------------------------------------------------------------------------- */
/* Lane-list gestures: move, duplicate and clear                              */
/* ------------------------------------------------------------------------- */

/** The four lane-list Move buttons, in footer order. */
export type GelLaneMove = "first" | "left" | "right" | "last";

/**
 * One lane-list gesture outcome.
 *
 * `changed` is false for a boundary no-op or a refusal, so the caller commits no
 * document revision. Every outcome carries a fresh lane array; the input array
 * and its lanes are never mutated. `selectedLaneId` is the selection the gesture
 * leaves behind (the copy, the neighbour of a cleared lane, or the moved lane).
 */
export interface GelLaneGestureResult {
  readonly lanes: readonly GelLane[];
  readonly changed: boolean;
  readonly selectedLaneId: string | null;
  readonly message: string | null;
}

function laneGestureNoOp(
  lanes: readonly GelLane[],
  selectedLaneId: string | null,
  message: string | null = null,
): GelLaneGestureResult {
  return { lanes: [...lanes], changed: false, selectedLaneId, message };
}

function withLabelSuffix(label: string, suffix: string): string {
  const room = GEL_LIMITS.maxLaneLabelLength - suffix.length;
  return `${label.slice(0, Math.max(room, 0))}${suffix}`;
}

/** `"<label> copy"`, then `" copy 2"` when that name is already taken. */
function uniqueGelLaneLabel(label: string, labels: Iterable<string>): string {
  const taken = new Set(labels);
  const base = withLabelSuffix(label, " copy");
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(withLabelSuffix(label, ` copy ${String(index)}`))) index += 1;
  return withLabelSuffix(label, ` copy ${String(index)}`);
}

/** `<source>-copy`, then `<source>-copy-2`, and so on. */
function uniqueGelLaneId(sourceId: string, ids: Iterable<string>): string {
  const taken = new Set(ids);
  const base = `${sourceId}-copy`;
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${String(index)}`)) index += 1;
  return `${base}-${String(index)}`;
}

function laneIndex(lanes: readonly GelLane[], laneId: string | null): number {
  return laneId === null ? -1 : lanes.findIndex((lane) => lane.id === laneId);
}

/**
 * Move one lane one position, or to either end. A position change only: the
 * marker lane moves like any other, bands and label travelling with its object.
 */
export function moveGelLane(
  lanes: readonly GelLane[],
  laneId: string | null,
  direction: GelLaneMove,
): GelLaneGestureResult {
  const from = laneIndex(lanes, laneId);
  if (from < 0) return laneGestureNoOp(lanes, laneId);
  const target =
    direction === "first"
      ? 0
      : direction === "last"
        ? lanes.length - 1
        : direction === "left"
          ? from - 1
          : from + 1;
  if (target < 0 || target >= lanes.length || target === from) {
    return laneGestureNoOp(lanes, laneId);
  }
  const next = [...lanes];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return laneGestureNoOp(lanes, laneId);
  next.splice(target, 0, moved);
  return { lanes: next, changed: true, selectedLaneId: moved.id, message: null };
}

/**
 * The creation dialog's move: the same four operations over document ids,
 * before any gel exists. The selected id is unchanged, so the moved sequence
 * stays selected; a boundary move returns the same ids and `changed: false`.
 */
export function moveGelSequence(
  ids: readonly string[],
  selectedId: string | null,
  direction: GelLaneMove,
): { readonly ids: readonly string[]; readonly changed: boolean } {
  const from = selectedId === null ? -1 : ids.indexOf(selectedId);
  if (from < 0) return { ids, changed: false };
  const target =
    direction === "first"
      ? 0
      : direction === "last"
        ? ids.length - 1
        : direction === "left"
          ? from - 1
          : from + 1;
  if (target < 0 || target >= ids.length || target === from) {
    return { ids, changed: false };
  }
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return { ids, changed: false };
  next.splice(target, 0, moved);
  return { ids: next, changed: true };
}

/**
 * Copy the selected sample lane directly after itself. The copy keeps the
 * source snapshot, mode and enzymes verbatim; only id and label are new. The
 * marker lane is refused because the renderer draws exactly one ladder lane
 * from the document's marker setting, not from a marker row.
 */
export function duplicateGelLane(
  lanes: readonly GelLane[],
  laneId: string | null,
): GelLaneGestureResult {
  const index = laneIndex(lanes, laneId);
  const source = index < 0 ? undefined : lanes[index];
  if (source === undefined) return laneGestureNoOp(lanes, laneId);
  if (source.kind === "marker") {
    return laneGestureNoOp(
      lanes,
      laneId,
      "The marker lane is the ladder itself and cannot be duplicated",
    );
  }
  if (lanes.length >= GEL_LIMITS.maxLanes) {
    return laneGestureNoOp(
      lanes,
      laneId,
      `A gel carries at most ${String(GEL_LIMITS.maxLanes)} lanes`,
    );
  }
  const copy: GelLane = {
    ...source,
    id: uniqueGelLaneId(
      source.id,
      lanes.map((lane) => lane.id),
    ),
    label: uniqueGelLaneLabel(
      source.label,
      lanes.map((lane) => lane.label),
    ),
    enzymes: [...source.enzymes],
  };
  const next = [...lanes];
  next.splice(index + 1, 0, copy);
  return { lanes: next, changed: true, selectedLaneId: copy.id, message: null };
}

/**
 * Remove the selected sample lane. The marker lane is refused by name, and so
 * is the last sample lane: the core gel contract requires at least one sample
 * lane, so clearing it would produce a document that cannot be saved.
 */
export function clearGelLane(
  lanes: readonly GelLane[],
  laneId: string | null,
): GelLaneGestureResult {
  const index = laneIndex(lanes, laneId);
  const lane = index < 0 ? undefined : lanes[index];
  if (lane === undefined) return laneGestureNoOp(lanes, laneId);
  const refusal = clearRefusal(lanes, lane);
  if (refusal !== null) return refusal;
  const next = lanes.filter((entry) => entry.id !== lane.id);
  const selectedLaneId = next[index]?.id ?? next[index - 1]?.id ?? next[0]?.id ?? null;
  return { lanes: next, changed: true, selectedLaneId, message: null };
}

/** The marker-lane and last-sample refusals of a clear. */
function clearRefusal(lanes: readonly GelLane[], lane: GelLane): GelLaneGestureResult | null {
  if (lane.kind === "marker") {
    return laneGestureNoOp(
      lanes,
      lane.id,
      "The marker lane is the ladder itself and cannot be cleared",
    );
  }
  const remaining = lanes.filter((entry) => entry.id !== lane.id);
  if (remaining.some((entry) => entry.kind === "sample")) return null;
  return laneGestureNoOp(
    lanes,
    lane.id,
    "A gel needs at least one sample lane; the last sample lane cannot be cleared",
  );
}

/* ------------------------------------------------------------------------- */
/* Gel tab lane settings: source, mode, enzymes, primers and preview          */
/* ------------------------------------------------------------------------- */

/** Four dropdowns are the SnapGene lane limit; core also caps enzymes at four. */
export const GEL_MAX_ENZYME_FIELDS = GEL_LIMITS.maxEnzymesPerLane;
/** Two primer slots, as SnapGene shows; core caps a lane source at two primers. */
export const GEL_MAX_PRIMER_FIELDS = GEL_LIMITS.maxPrimersPerLane;

/**
 * The named refusal when a lane source carries no primer pair. A lane can only
 * be amplified by PCR when its own snapshot has two usable primers, so a source
 * without them says why it cannot offer the mode instead of faking an amplicon.
 */
export const GEL_PCR_NO_PRIMERS_CODE = "gel.pcr-source-primers" as const;
export const GEL_PCR_NO_PRIMERS_MESSAGE =
  "Amplified by PCR needs two primers in the lane source snapshot. Choose a source sequence that carries at least two primers; this lane offers none.";
export const GEL_EMPTY_LANE_BLOCKER_CODE = "gel.empty-lane-contract" as const;
export const GEL_EMPTY_LANE_BLOCKER_MESSAGE =
  "A sample lane must snapshot a source sequence, so a stored '< Please choose >' lane is refused by the core gel contract. Clear removes the lane instead.";
export const GEL_LANE_COUNT_BLOCKER_CODE = "gel.lane-count-contract" as const;
export const GEL_LANE_COUNT_BLOCKER_MESSAGE =
  "The lane count is the number of lanes in the document. A 10-slot gel whose extra lanes are empty needs a lane-count field in the core gel contract.";
export const GEL_SECOND_MARKER_BLOCKER_CODE = "gel.second-marker-contract" as const;
export const GEL_SECOND_MARKER_BLOCKER_MESSAGE =
  "One MW marker lane is drawn from the marker ladder setting. A second marker lane needs a multi-marker core contract; move the existing marker lane instead.";

/** One option the selected lane's source dropdown can apply. */
export interface GelSourceChoice {
  /** `<group>:<stable key>`; the value the select submits. */
  readonly value: string;
  readonly label: string;
  readonly source: GelLaneSource;
  readonly group: "gel" | "open";
}

/**
 * The primers a lane source may snapshot from a document. Core caps a lane
 * source at two primers and refuses duplicate sequences, so the snapshot keeps
 * the first two distinct, schema-valid primers; a source with none offers no
 * PCR pair.
 */
export function gelSourcePrimers(document: MoleculeDocument): readonly GelPrimer[] {
  const seen = new Set<string>();
  const primers: GelPrimer[] = [];
  for (const primer of document.primers) {
    if (primers.length >= GEL_MAX_PRIMER_FIELDS) break;
    const parsed = gelPrimerSchema.safeParse({
      name: primer.name,
      sequence: primer.sequence,
    });
    if (!parsed.success) continue;
    if (seen.has(parsed.data.sequence)) continue;
    seen.add(parsed.data.sequence);
    primers.push(parsed.data);
  }
  return primers;
}

function primerSignature(source: GelLaneSource): string {
  return (source.primers ?? [])
    .map((primer) => `${primer.name}\u0000${primer.sequence}`)
    .join("\u0001");
}

function sourceSignature(source: GelLaneSource): string {
  return `${source.name}\u0000${source.topology}\u0000${source.residues}\u0000${primerSignature(source)}`;
}

function sourceLabel(source: GelLaneSource): string {
  return `${source.name} (${source.residues.length.toLocaleString("en-US")} bp)`;
}

/**
 * The sources already snapshotted on the gel, deduplicated in lane order. A
 * lane can reuse another lane's source without the source document being open,
 * which is the only self-contained source list the gel document carries.
 */
export function gelSequenceChoices(lanes: readonly GelLane[]): readonly GelSourceChoice[] {
  const seen = new Set<string>();
  const choices: GelSourceChoice[] = [];
  for (const lane of lanes) {
    if (lane.source === null) continue;
    const signature = sourceSignature(lane.source);
    if (seen.has(signature)) continue;
    seen.add(signature);
    choices.push({
      value: `gel:${String(choices.length)}`,
      label: sourceLabel(lane.source),
      source: lane.source,
      group: "gel",
    });
  }
  return choices;
}

/** The open DNA documents the source dropdown can snapshot, in tab order. */
export function openSequenceChoices(
  documents: readonly MoleculeDocument[],
): readonly GelSourceChoice[] {
  return documents
    .filter((document) => document.molecule === "dna")
    .map((document) => ({
      value: `open:${document.documentId}`,
      label: `${document.name} (${document.residues.length.toLocaleString("en-US")} bp)`,
      // The same snapshot function the creation dialog and the recent/Browse
      // lane sources use, so the four frozen fields cannot drift per path.
      source: gelLaneSource(document),
      group: "open" as const,
    }));
}

/** The source's option value, matched by content (lanes carry no document id). */
export function currentGelSourceValue(
  source: GelLaneSource,
  choices: readonly GelSourceChoice[],
): string {
  const signature = sourceSignature(source);
  return choices.find((choice) => sourceSignature(choice.source) === signature)?.value ?? "";
}

/* ------------------------------------------------------------------------- */
/* Lane sources from the recent list and the ordinary file picker             */
/* ------------------------------------------------------------------------- */

/** Namespace of a source value that addresses one store recent entry. */
export const GEL_RECENT_SOURCE_PREFIX = "recent:";

/** The source value of the `Browse…` row, which opens the ordinary picker. */
export const GEL_BROWSE_SOURCE_VALUE = "browse";

/**
 * The source value one store recent entry is offered under. A lane carries no
 * document id of its own, so the entry is addressed by its recent id and the
 * open path resolves the document when the user chooses it.
 */
export function recentSourceValue(recentId: string): string {
  return `${GEL_RECENT_SOURCE_PREFIX}${recentId}`;
}

/** The recent id behind a source value, or null when the value is not one. */
export function recentSourceId(value: string): string | null {
  if (!value.startsWith(GEL_RECENT_SOURCE_PREFIX)) return null;
  const recentId = value.slice(GEL_RECENT_SOURCE_PREFIX.length);
  return recentId.length === 0 ? null : recentId;
}

/** The named refusals a chosen file can raise before the lane takes it. */
export const GEL_SOURCE_NOT_DNA_CODE = "gel.source-not-dna" as const;
export const GEL_SOURCE_NO_RESIDUES_CODE = "gel.source-no-residues" as const;
export const GEL_SOURCE_TOO_LARGE_CODE = "gel.source-too-large" as const;

export type GelSourceRefusalCode =
  | typeof GEL_SOURCE_NOT_DNA_CODE
  | typeof GEL_SOURCE_NO_RESIDUES_CODE
  | typeof GEL_SOURCE_TOO_LARGE_CODE;

export type GelSourceSnapshotResult =
  | { readonly ok: true; readonly source: GelLaneSource }
  | {
      readonly ok: false;
      readonly code: GelSourceRefusalCode;
      readonly message: string;
    };

/**
 * The source snapshot a lane takes from a document: name, residues, topology
 * and up to two primers. This is the creation dialog's own snapshot, shared so
 * every path that fills a lane copies exactly the same fields; it validates
 * nothing, because its caller has already decided the document may be used.
 */
export function gelLaneSource(document: MoleculeDocument): GelLaneSource {
  return {
    name: document.name,
    residues: document.residues,
    topology: document.topology,
    // Core caps a lane source at two primers, so a lane keeps two and a PCR
    // lane stays self-contained after the source tab closes.
    primers: gelSourcePrimers(document),
  };
}

/**
 * The same snapshot with the refusals a file the user picked can raise: the gel
 * simulates DNA only, a lane needs residues to run, and core bounds the
 * snapshot length. Each refusal names its cause instead of silently leaving the
 * lane unchanged.
 */
export function gelSourceFromDocument(document: MoleculeDocument): GelSourceSnapshotResult {
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: GEL_SOURCE_NOT_DNA_CODE,
      message: `${document.name} is ${document.molecule.toUpperCase()}; a gel lane simulates a DNA molecule`,
    };
  }
  if (document.residues.length === 0) {
    return {
      ok: false,
      code: GEL_SOURCE_NO_RESIDUES_CODE,
      message: `${document.name} has no residues to run on a gel`,
    };
  }
  if (document.residues.length > GEL_LIMITS.maxLaneResidues) {
    return {
      ok: false,
      code: GEL_SOURCE_TOO_LARGE_CODE,
      message: `${document.name} is ${document.residues.length.toLocaleString("en-US")} bp; a lane source holds at most ${GEL_LIMITS.maxLaneResidues.toLocaleString("en-US")} bp`,
    };
  }
  return { ok: true, source: gelLaneSource(document) };
}

/** Two lane sources snapshot the same molecules, primers included. */
export function sameGelLaneSource(left: GelLane["source"], right: GelLane["source"]): boolean {
  if (left === null || right === null) return left === right;
  return sourceSignature(left) === sourceSignature(right);
}

export interface GelLaneSourcePatch {
  /** The patch the lane takes; committing it is exactly one revision. */
  readonly patch: {
    readonly source: GelLaneSource;
    readonly label: string;
    readonly mode?: GelLane["mode"];
    readonly enzymes?: readonly string[];
    readonly pcr?: GelLane["pcr"];
  };
  /** A mode fallback the chosen source forced, named for the lane message. */
  readonly refusal: string | null;
}

/**
 * The lane change one chosen source implies, or null when the lane already
 * snapshots it (a repeated choice commits no revision). The label follows the
 * source only while it still reads as the old source's name. A PCR lane keeps
 * its pair when the new source carries one, and falls back to Uncut by name
 * when it does not, because core refuses a PCR lane without a pair.
 */
export function gelLaneSourcePatch(
  lane: GelLane,
  source: GelLaneSource,
): GelLaneSourcePatch | null {
  if (sameGelLaneSource(lane.source, source)) return null;
  const snapshot: GelLaneSource = { ...source, primers: source.primers ?? [] };
  const label =
    lane.source !== null && lane.label === lane.source.name ? snapshot.name : lane.label;
  if (lane.mode !== "pcr") {
    return { patch: { source: snapshot, label }, refusal: null };
  }
  const next = gelLanePcrPatch({ ...lane, source: snapshot });
  if (next.ok) {
    return {
      patch: {
        source: snapshot,
        label,
        mode: next.patch.mode,
        enzymes: next.patch.enzymes,
        pcr: next.patch.pcr,
      },
      refusal: null,
    };
  }
  return {
    patch: { source: snapshot, label, mode: "uncut", enzymes: [], pcr: null },
    refusal: next.message,
  };
}

/** The display slots of a lane: the enzymes, padded with empty fields to four. */
export function gelEnzymeFields(lane: GelLane): readonly string[] {
  return Array.from({ length: GEL_MAX_ENZYME_FIELDS }, (_, index) => lane.enzymes[index] ?? "");
}

export type GelEnzymeSlotResult =
  | { readonly ok: true; readonly enzymes: readonly string[] }
  | {
      readonly ok: false;
      readonly code: "gel.enzyme-duplicate" | "gel.enzyme-slot-out-of-range";
      readonly message: string;
    };

/**
 * Set one of the four enzyme fields. Empty clears the slot; the result is the
 * compact list the lane stores. A duplicate is refused by name because core
 * refuses it, and a fifth field cannot be addressed.
 */
export function setGelEnzymeSlot(
  fields: readonly string[],
  slot: number,
  name: string,
): GelEnzymeSlotResult {
  const slots = Array.from({ length: GEL_MAX_ENZYME_FIELDS }, (_, index) => fields[index] ?? "");
  if (slot < 0 || slot >= GEL_MAX_ENZYME_FIELDS) {
    return {
      ok: false,
      code: "gel.enzyme-slot-out-of-range",
      message: `A lane has ${String(GEL_MAX_ENZYME_FIELDS)} enzyme fields`,
    };
  }
  const chosen = name.trim();
  if (chosen.length > 0 && slots.some((entry, index) => index !== slot && entry === chosen)) {
    return {
      ok: false,
      code: "gel.enzyme-duplicate",
      message: `${chosen} is already in this lane`,
    };
  }
  slots[slot] = chosen;
  return { ok: true, enzymes: slots.filter((entry) => entry.length > 0) };
}

/**
 * The mode patch for a lane: uncut clears enzymes and any pair; cut with keeps
 * the lane's enzymes (an existing digest list) and seeds nothing, so a new lane
 * has no enzyme until the user chooses one. A PCR switch is `gelLanePcrPatch`,
 * because the pair must come from the source snapshot.
 */
export function gelLaneModePatch(
  lane: GelLane,
  mode: "uncut" | "digest",
): Pick<GelLane, "mode" | "enzymes" | "pcr"> {
  if (mode === "uncut") return { mode, enzymes: [], pcr: null };
  return {
    mode,
    enzymes: [...lane.enzymes],
    pcr: null,
  };
}

export type GelLanePcrPatchResult =
  | {
      readonly ok: true;
      readonly patch: Pick<GelLane, "mode" | "enzymes" | "pcr">;
    }
  | {
      readonly ok: false;
      readonly code: typeof GEL_PCR_NO_PRIMERS_CODE;
      readonly message: string;
    };

/**
 * Switch a lane to `amplified by PCR`: the pair is taken from the source
 * snapshot and the digest enzymes are cleared, because core refuses a PCR lane
 * with enzymes. A source without two distinct primers is a named refusal.
 */
export function gelLanePcrPatch(lane: GelLane): GelLanePcrPatchResult {
  const primers = lane.source?.primers ?? [];
  const forward = primers[0];
  const reverse = primers[1];
  if (forward === undefined || reverse === undefined || forward.sequence === reverse.sequence) {
    return {
      ok: false,
      code: GEL_PCR_NO_PRIMERS_CODE,
      message: GEL_PCR_NO_PRIMERS_MESSAGE,
    };
  }
  return {
    ok: true,
    patch: {
      mode: "pcr",
      enzymes: [],
      pcr: { forward, reverse },
    },
  };
}

/** One primer the lane source offers for the PCR fields. */
export interface GelPrimerChoice {
  /** The zero-based snapshot position, the value the select submits. */
  readonly id: string;
  readonly name: string;
  readonly sequence: string;
}

/** The primers snapshotted with the lane source; no open document needed. */
export function gelLanePrimerChoices(lane: GelLane | null): readonly GelPrimerChoice[] {
  if (lane === null || lane.kind !== "sample" || lane.source === null) return [];
  return (lane.source.primers ?? []).map((primer, index) => ({
    id: String(index),
    name: primer.name,
    sequence: primer.sequence,
  }));
}

function primerFromChoice(choice: { readonly name: string; readonly sequence: string }): GelPrimer {
  return { name: choice.name, sequence: choice.sequence };
}

export type GelPrimerSlotResult =
  | { readonly ok: true; readonly pcr: GelPcr }
  | {
      readonly ok: false;
      readonly code: "gel.primer-choice-invalid" | "gel.primer-duplicate";
      readonly message: string;
    };

/**
 * Set Primer 1 or Primer 2 from the source snapshot. Core refuses the same
 * primer in both slots, so a duplicate is refused by name before it reaches the
 * document; an empty or unknown value is refused too.
 */
export function setGelPrimerSlot(
  lane: GelLane,
  slot: 0 | 1,
  primerId: string,
): GelPrimerSlotResult {
  const choices = gelLanePrimerChoices(lane);
  const chosen = choices.find((choice) => choice.id === primerId);
  if (chosen === undefined) {
    return {
      ok: false,
      code: "gel.primer-choice-invalid",
      message: "Choose one of the primers snapshotted with this lane's source",
    };
  }
  const current = lane.pcr ?? null;
  const forward = slotForward(current, choices, slot, chosen);
  const reverse = slotReverse(current, choices, slot, chosen);
  if (forward === undefined || reverse === undefined) {
    return {
      ok: false,
      code: "gel.primer-choice-invalid",
      message: GEL_PCR_NO_PRIMERS_MESSAGE,
    };
  }
  if (forward.sequence === reverse.sequence) {
    return {
      ok: false,
      code: "gel.primer-duplicate",
      message: `${chosen.name} is already the other primer in this pair`,
    };
  }
  return {
    ok: true,
    pcr: { forward: primerFromChoice(forward), reverse: primerFromChoice(reverse) },
  };
}

/** The forward slot's primer: the chosen one, or the lane's current/first. */
function slotForward(
  current: GelPcr | null,
  choices: readonly GelPrimerChoice[],
  slot: 0 | 1,
  chosen: GelPrimerChoice,
): { readonly name: string; readonly sequence: string } | undefined {
  if (slot === 0) return chosen;
  return current?.forward ?? choices[0];
}

/** The reverse slot's primer: the chosen one, or the lane's current/second. */
function slotReverse(
  current: GelPcr | null,
  choices: readonly GelPrimerChoice[],
  slot: 0 | 1,
  chosen: GelPrimerChoice,
): { readonly name: string; readonly sequence: string } | undefined {
  if (slot === 1) return chosen;
  return current?.reverse ?? choices[1];
}

/**
 * Apply the selected PCR lane's pair to every sample lane whose source carries
 * both primers, as one lane-array change. Lanes without the pair are left
 * untouched and counted in the message; the marker lane is never touched.
 */
export function applyGelPrimersToAll(
  lanes: readonly GelLane[],
  laneId: string | null,
): GelLaneGestureResult {
  const source = lanes.find((lane) => lane.id === laneId);
  const pair = lanePcrPair(source);
  if (pair === null) {
    return laneGestureNoOp(
      lanes,
      laneId,
      "Select an amplified-by-PCR lane with a primer pair first",
    );
  }
  let applied = 0;
  let skipped = 0;
  const next = lanes.map((lane) => {
    const result = applyPairToLane(lane, pair);
    if (result.applied) applied += 1;
    else if (result.skipped) skipped += 1;
    return result.lane;
  });
  if (applied === 0) {
    return laneGestureNoOp(
      lanes,
      laneId,
      skipped === 0
        ? "Every lane already carries this primer pair"
        : `No other lane carries both primers; ${String(skipped)} lane${skipped === 1 ? " was" : "s were"} left unchanged`,
    );
  }
  return {
    lanes: next,
    changed: true,
    selectedLaneId: laneId,
    message: `Applied ${pair.forward.name} + ${pair.reverse.name} to ${String(applied)} lane${applied === 1 ? "" : "s"}${skipped === 0 ? "" : `; ${String(skipped)} lane${skipped === 1 ? " has" : "s have"} no such primer pair and ${skipped === 1 ? "was" : "were"} left unchanged`}.`,
  };
}

/** The pair a selected lane applies, or null when the lane offers none. */
function lanePcrPair(source: GelLane | undefined): GelPcr | null {
  if (source === undefined || source.kind !== "sample" || source.mode !== "pcr") return null;
  return source.pcr ?? null;
}

/** One lane's outcome when a pair is applied to it. */
interface LanePairApplication {
  readonly lane: GelLane;
  readonly applied: boolean;
  readonly skipped: boolean;
}

/** Apply the pair to one sourced sample lane, reporting what happened to it. */
function applyPairToLane(lane: GelLane, pair: GelPcr): LanePairApplication {
  const primers =
    lane.kind === "sample" && lane.source !== null ? (lane.source.primers ?? []) : null;
  if (primers === null) return { lane, applied: false, skipped: false };
  const forward = primers.find((primer) => primer.sequence === pair.forward.sequence);
  const reverse = primers.find((primer) => primer.sequence === pair.reverse.sequence);
  if (forward === undefined || reverse === undefined || forward.sequence === reverse.sequence) {
    return { lane, applied: false, skipped: true };
  }
  if (samePairAlready(lane, forward, reverse)) return { lane, applied: false, skipped: false };
  return {
    lane: { ...lane, mode: "pcr", enzymes: [], pcr: { forward, reverse } },
    applied: true,
    skipped: false,
  };
}

/** True when the lane already runs PCR with exactly this pair and no enzymes. */
function samePairAlready(
  lane: GelLane,
  forward: { readonly name: string; readonly sequence: string },
  reverse: { readonly name: string; readonly sequence: string },
): boolean {
  if (lane.mode !== "pcr" || lane.enzymes.length > 0) return false;
  const pcr = lane.pcr ?? null;
  if (pcr === null) return false;
  return pcr.forward.sequence === forward.sequence && pcr.reverse.sequence === reverse.sequence;
}

/**
 * Apply the selected cut-with lane's enzyme list to every sourced sample lane
 * as one lane-array change, which the caller commits as one revision. The
 * marker lane and labels are untouched.
 */
export function applyGelEnzymesToAll(
  lanes: readonly GelLane[],
  laneId: string | null,
): GelLaneGestureResult {
  const source = lanes.find((lane) => lane.id === laneId);
  if (
    source === undefined ||
    source.kind !== "sample" ||
    source.mode !== "digest" ||
    source.enzymes.length === 0
  ) {
    return laneGestureNoOp(
      lanes,
      laneId,
      "Select a cut-with lane that has at least one enzyme first",
    );
  }
  let changed = false;
  const next = lanes.map((lane) => {
    if (lane.kind !== "sample" || lane.source === null) return lane;
    const same =
      lane.mode === "digest" &&
      lane.enzymes.length === source.enzymes.length &&
      lane.enzymes.every((enzyme, index) => enzyme === source.enzymes[index]);
    if (same) return lane;
    changed = true;
    return {
      ...lane,
      mode: "digest" as const,
      enzymes: [...source.enzymes],
      // Core refuses a pair on a non-PCR lane; the digest mode replaces it.
      pcr: null,
    };
  });
  if (!changed) return laneGestureNoOp(lanes, laneId, null);
  return { lanes: next, changed: true, selectedLaneId: laneId, message: null };
}

/**
 * The label line the lane list shows: what the lane ran with, never its sizes.
 * Fragment sizes are the numbered rows beneath it, so a digest names its
 * enzymes, a PCR lane its primer pair, an unfinished digest says no enzyme was
 * chosen, and every other sample lane reads `Uncut`.
 */
export function gelLaneResultLabel(lane: GelLane): string {
  if (lane.kind === "marker") return lane.label;
  if (lane.source === null) return "No source";
  if (lane.mode === "digest") {
    return lane.enzymes.length === 0 ? "No enzyme chosen" : lane.enzymes.join(" + ");
  }
  if (lane.mode === "pcr") {
    const pair = lane.pcr ?? null;
    return pair === null ? "amplified by PCR" : `${pair.forward.name} + ${pair.reverse.name}`;
  }
  return "Uncut";
}

/** The preview of one lane source: the open document when it matches. */
export interface GelLanePreviewSource {
  readonly document: MoleculeDocument;
  readonly fromOpenDocument: boolean;
}

function sameSource(document: MoleculeDocument, source: GelLaneSource): boolean {
  return (
    document.molecule === "dna" &&
    document.name === source.name &&
    document.topology === source.topology &&
    document.residues === source.residues
  );
}

/**
 * Draw the selected lane's source map. An open source document supplies its
 * real annotations; a closed one is projected from the lane snapshot with no
 * annotations, which is honest because the snapshot is all the gel keeps.
 */
export function gelLanePreviewDocument(
  lane: GelLane | null,
  documents: readonly MoleculeDocument[],
): GelLanePreviewSource | null {
  if (lane === null || lane.kind !== "sample" || lane.source === null) return null;
  const open = documents.find((document) => sameSource(document, lane.source as GelLaneSource));
  if (open !== undefined) return { document: open, fromOpenDocument: true };
  return {
    document: moleculeDocumentFromDraft({
      documentId: `gel-preview-${lane.id}`,
      name: lane.source.name,
      molecule: "dna",
      topology: lane.source.topology,
      residues: lane.source.residues,
    }),
    fromOpenDocument: false,
  };
}

/** Pair validation the PCR form would submit to the science operation. */
export function gelPrimerPairIssue(first: string, second: string): string | null {
  if (first.length === 0 || second.length === 0) {
    return "Choose both primers for the amplicon";
  }
  if (first === second) return "Primer 1 and Primer 2 must be different primers";
  return null;
}
