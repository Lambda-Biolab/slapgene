/**
 * Delete Restriction Fragment (Actions ▸ Delete Restriction Fragment…) model.
 *
 * The wizard deletes the arc between two chosen cuts and keeps the rest of the
 * molecule. Every number here comes from `@slapgene/science`: `cloning-digest`
 * cuts the document into fragments with explicit end chemistry, and
 * `cloning-ligation` joins the surviving fragments (or refuses the join). This
 * module computes no cut, fragment boundary, product sequence or end: it picks
 * the arc the two cuts bound, hands the surviving fragments to the science and
 * maps the answer to display rows and the create payload.
 *
 * The two cuts are the user's chosen cut rows, in the order they were checked:
 * the arc runs clockwise from the first cut to the second, so checking
 * `MboI (2,378)` then `MboI (277)` deletes the fragment that wraps the origin.
 *
 * A refused join is a named result, never a silent blunt. The dialog keeps the
 * science code and message verbatim and disables creation; when the join is
 * refused the two cut enzymes' sites are reported as destroyed, because the
 * deletion consumes both recognition sites and the refused join cannot restore
 * them. When the join succeeds, destroyed sites are the enzymes whose site count
 * the product loses, measured by digesting the product with the same enzymes.
 *
 * Feature remapping follows the same literal rule as New File from Selection: a
 * whole-molecule feature stays whole-molecule (a rotation must not drop it), a
 * feature wholly inside the surviving arc moves with it, a feature that encloses
 * the deleted arc survives shortened by the removed length (whichever arm of a
 * wrap it spans the arc with), and a feature keeps only the segments the
 * deletion leaves whole: the rest are dropped, and a feature with none left is
 * dropped and counted. Core's `remapProjectedFeature` owns that `clip` policy.
 */
import {
  remapProjectedFeature,
  type Feature,
  type JsonObject,
  type MoleculeDocument,
} from "@slapgene/core";
import {
  ScienceHandlerRejection,
  runCloningDigest,
  runCloningLigation,
  type DigestFragment,
  type EnzymeDefinition,
  type RestrictionSite,
} from "@slapgene/science";

import { createPayloadFromProduct, type ScienceProduct } from "../../shared/document-creation";
import type { CreateDocumentPayload } from "../../shared/ipc";

const NUMBER = new Intl.NumberFormat("en-US");

/** The digest table's 1-based display convention. */
export function formatPosition(value: number): string {
  return NUMBER.format(value);
}

export interface DeleteFragmentCutRow {
  /** Selection identity: the science cut plus the enzyme that made it. */
  readonly id: string;
  readonly enzyme: string;
  /** 0-based science cut, the digest fragment boundary. */
  readonly cut: number;
  /** 1-based display cut. */
  readonly position: number;
}

export interface DeleteFragmentSpan {
  readonly start: number;
  readonly end: number;
  readonly length: number;
  /** The digest table's 1-based span label, with the origin note when it wraps. */
  readonly label: string;
}

export interface DeleteFragmentProduct {
  readonly residues: string;
  readonly length: number;
  readonly topology: "linear" | "circular";
}

export interface DeleteFragmentRefusal {
  readonly code: string;
  readonly message: string;
}

export interface DeleteFragmentAnalysis {
  /** Every science cut of the chosen enzymes, in site order. */
  readonly cuts: readonly DeleteFragmentCutRow[];
  /** The deleted arc; null until exactly two cuts resolve it. */
  readonly removed: DeleteFragmentSpan | null;
  /** Enzymes whose recognition site the deletion destroys. */
  readonly destroyedSites: readonly string[];
  readonly product: DeleteFragmentProduct | null;
  /** The create payload for the product, or null while the analysis is refused. */
  readonly payload: CreateDocumentPayload | null;
  readonly name: string | null;
  /**
   * The creation History node the product must carry: label plus parameters
   * naming the operation, enzymes and cuts. Creation does not yet accept it
   * through the create channel, so the dialog reports the shape instead of
   * pretending the node exists.
   */
  readonly history: {
    readonly label: string;
    readonly parameters: JsonObject;
  } | null;
  readonly features: { readonly kept: number; readonly dropped: number } | null;
  readonly refusal: DeleteFragmentRefusal | null;
}

function refused(
  code: string,
  message: string,
  cuts: readonly DeleteFragmentCutRow[] = [],
): DeleteFragmentAnalysis {
  return {
    cuts,
    removed: null,
    destroyedSites: [],
    product: null,
    payload: null,
    name: null,
    history: null,
    features: null,
    refusal: { code, message },
  };
}

function refusalFrom(
  error: unknown,
  cuts: readonly DeleteFragmentCutRow[],
): DeleteFragmentAnalysis {
  if (error instanceof ScienceHandlerRejection) {
    return refused(error.code, error.message, cuts);
  }
  throw error;
}

function templateOf(document: MoleculeDocument) {
  return {
    kind: "sequence" as const,
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
    residues: document.residues,
  };
}

function spanLabel(start: number, end: number, wrapped: boolean): string {
  return `${formatPosition(start + 1)}–${formatPosition(end)}${wrapped ? ", wraps origin" : ""}`;
}

function cutIds(sites: readonly RestrictionSite[]): readonly DeleteFragmentCutRow[] {
  return sites.map((site) => ({
    id: `${site.enzyme}:${String(site.cut)}`,
    enzyme: site.enzyme,
    cut: site.cut,
    position: site.cut + 1,
  }));
}

function modulo(value: number, size: number): number {
  const remainder = value % size;
  return remainder < 0 ? remainder + size : remainder;
}

/** The fragments the deletion keeps, in the order the science must join them. */
export function survivingFragments(
  fragments: readonly DigestFragment[],
  start: number,
  end: number,
  topology: "linear" | "circular",
): readonly DigestFragment[] | null {
  if (topology === "linear") {
    const left = fragments.filter((fragment) => fragment.end <= start);
    const right = fragments.filter((fragment) => fragment.start >= end);
    return [...left, ...right];
  }
  const index = fragments.findIndex((fragment) => fragment.start === end);
  if (index < 0) return null;
  const kept: DigestFragment[] = [];
  for (let offset = 0; offset < fragments.length; offset += 1) {
    const fragment = fragments[(index + offset) % fragments.length];
    if (fragment === undefined || fragment.start === start) break;
    kept.push(fragment);
  }
  return kept;
}

function isWholeMolecule(feature: Feature, size: number): boolean {
  return (
    feature.location.segments.length === 1 &&
    feature.location.segments[0]?.start === 0 &&
    feature.location.segments[0]?.end === size
  );
}

function shifted(
  feature: Feature,
  segments: readonly { readonly start: number; readonly end: number }[],
): Feature {
  return { ...feature, location: { ...feature.location, segments } };
}

interface FeatureRemap {
  readonly features: readonly Feature[];
  readonly kept: number;
  readonly dropped: number;
}

/**
 * Move features onto the surviving arc under core's `clip` policy.
 *
 * A whole-molecule annotation survives the rotation as the whole product, a
 * feature enclosing the deleted arc survives shortened by the removed length,
 * and a feature survives by the segments that map whole: its other segments are
 * dropped and, when none survives, the feature is dropped and counted. Nothing
 * is clipped to a partially deleted segment: this wizard either keeps a
 * feature's segment intact (or enclosing) or not at all.
 */
function remapFeatures(
  features: readonly Feature[],
  size: number,
  start: number,
  end: number,
  productLength: number,
  topology: "linear" | "circular",
): FeatureRemap {
  const kept: Feature[] = [];
  for (const feature of features) {
    if (topology === "circular" && isWholeMolecule(feature, size)) {
      kept.push(shifted(feature, [{ start: 0, end: productLength }]));
      continue;
    }
    const projection =
      topology === "circular"
        ? projectCircular(feature, size, start, end, productLength)
        : projectLinear(feature, start, end);
    const decision = remapProjectedFeature({
      policy: "clip",
      template: feature.location.kind,
      pieces: projection.pieces,
      exact: projection.exact,
      originCrossing: projection.originCrossing,
      productLength,
    });
    if (decision.kind === "keep") kept.push({ ...feature, location: decision.location });
  }
  return { features: kept, kept: kept.length, dropped: features.length - kept.length };
}

/** One mapped segment of a feature's location. */
interface MappedSegment {
  readonly start: number;
  readonly end: number;
}

/** The product pieces one feature survives as, and how much of it they kept. */
interface FeatureProjection {
  readonly pieces: readonly MappedSegment[];
  /** False when the projection dropped or shortened part of the feature. */
  readonly exact: boolean;
  /** The two pieces that meet across the product origin, when they do. */
  readonly originCrossing: readonly MappedSegment[];
}

/** Residues the feature covered before the deletion. */
function featureLength(feature: Feature): number {
  return feature.location.segments.reduce(
    (total, segment) => total + (segment.end - segment.start),
    0,
  );
}

function exactProjection(feature: Feature, pieces: readonly MappedSegment[]): boolean {
  const kept = pieces.reduce((total, piece) => total + (piece.end - piece.start), 0);
  return kept === featureLength(feature);
}

/**
 * The segment's spans measured from the deleted arc's own start, where the arc
 * is `[0, removed)` and the product is the rest of the frame. A span that runs
 * through the frame's origin is split in two.
 */
function arcSpans(segment: MappedSegment, start: number, size: number): readonly MappedSegment[] {
  const offset = modulo(segment.start - start, size);
  const length = segment.end - segment.start;
  return offset + length <= size
    ? [{ start: offset, end: offset + length }]
    : [
        { start: offset, end: size },
        { start: 0, end: offset + length - size },
      ];
}

/**
 * True when the feature's segments together cover the whole deleted arc.
 *
 * A single segment that spans the arc covers it, and so do two arms either side
 * of an arc that wraps the origin, which neither arm covers on its own. The
 * deleted fragment is the unit of this clip: a feature that covers all of it
 * survives shortened, and one that only partly overlaps it does not survive at
 * all (see `circularPiece`).
 */
function coversArc(spans: readonly MappedSegment[], removedLength: number): boolean {
  const ordered = [...spans].sort((left, right) => left.start - right.start);
  let covered = 0;
  for (const span of ordered) {
    if (span.start > covered) return false;
    covered = Math.max(covered, span.end);
    if (covered >= removedLength) return true;
  }
  return false;
}

/** The pieces of an enclosing feature that survive, in product coordinates. */
function enclosingPieces(
  spans: readonly MappedSegment[],
  removedLength: number,
): readonly MappedSegment[] {
  return spans
    .filter((span) => span.end > removedLength)
    .map((span) => ({
      start: Math.max(span.start, removedLength) - removedLength,
      end: span.end - removedLength,
    }));
}

/**
 * One segment that does not enclose the arc, in product coordinates.
 *
 * A segment that straddles either edge of the arc, or lies inside it, is
 * unmappable. Deleting a restriction fragment removes a whole fragment, and a
 * feature that crosses its boundary is not one the wizard shortens; only the
 * enclosing case keeps a shortened feature. Returning null here drops that
 * segment, and the caller keeps the feature only while another segment survives.
 */
function circularPiece(
  segment: MappedSegment,
  end: number,
  size: number,
  productLength: number,
): MappedSegment | null {
  const mappedStart = modulo(segment.start - end, size);
  const mappedEnd = modulo(segment.end - end, size);
  if (mappedStart >= productLength || mappedEnd > productLength || mappedEnd <= mappedStart) {
    return null;
  }
  return { start: mappedStart, end: mappedEnd };
}

function projectCircular(
  feature: Feature,
  size: number,
  start: number,
  end: number,
  productLength: number,
): FeatureProjection {
  const removedLength = modulo(end - start, size);
  const spans = feature.location.segments.flatMap((segment) => arcSpans(segment, start, size));
  if (coversArc(spans, removedLength)) {
    const pieces = enclosingPieces(spans, removedLength);
    return {
      pieces,
      exact: exactProjection(feature, pieces),
      originCrossing: pieces.length === 2 ? pieces : [],
    };
  }
  const pieces: MappedSegment[] = [];
  for (const segment of feature.location.segments) {
    const piece = circularPiece(segment, end, size, productLength);
    if (piece !== null) pieces.push(piece);
  }
  return { pieces, exact: exactProjection(feature, pieces), originCrossing: [] };
}

/**
 * One segment on the linear product. A segment enclosing the arc keeps both
 * flanks, which become the one contiguous interval between them; a segment
 * entirely left or right of the arc moves with its side; anything else is
 * unmappable and dropped, leaving the feature's other segments to carry it.
 */
function linearPieces(
  segment: MappedSegment,
  start: number,
  end: number,
): readonly MappedSegment[] {
  if (segment.start <= start && segment.end >= end) {
    const shortened = { start: segment.start, end: segment.end - (end - start) };
    return shortened.end > shortened.start ? [shortened] : [];
  }
  if (segment.end <= start) return [segment];
  if (segment.start >= end) {
    const shift = start - end;
    return [{ start: segment.start + shift, end: segment.end + shift }];
  }
  return [];
}

function projectLinear(feature: Feature, start: number, end: number): FeatureProjection {
  const pieces = feature.location.segments.flatMap((segment) => linearPieces(segment, start, end));
  return { pieces, exact: exactProjection(feature, pieces), originCrossing: [] };
}

/**
 * Per-enzyme recognition-site starts for a sequence, in that sequence's
 * coordinates.
 *
 * The science's `findSites` scans a linear string, so a site that spans a
 * circle's origin is not reported unless the circle is read from another
 * starting point. A circular reading is therefore digested twice, half a turn
 * apart, and the two result sets are unioned by the site's own position mapped
 * back into the sequence's coordinates. A site hidden at one origin is internal
 * in the other reading, so the union sees every site exactly once. Linear
 * templates are read once.
 */
function sitePositions(
  residues: string,
  topology: "linear" | "circular",
  enzymes: readonly EnzymeDefinition[],
  template: ReturnType<typeof templateOf>,
): ReadonlyMap<string, readonly number[]> {
  interface Reading {
    readonly residues: string;
    readonly offset: number;
  }
  const size = residues.length;
  const half = Math.floor(size / 2);
  const readings: readonly Reading[] =
    topology === "circular" && half > 0
      ? [
          { residues, offset: 0 },
          { residues: residues.slice(half) + residues.slice(0, half), offset: half },
        ]
      : [{ residues, offset: 0 }];
  const positions = new Map<string, Set<number>>();
  for (const reading of readings) {
    const output = runCloningDigest({ enzymes }, [
      { ...template, topology, residues: reading.residues },
    ]);
    for (const site of output.cuts) {
      const position = size === 0 ? 0 : (site.position + reading.offset) % size;
      const entries = positions.get(site.enzyme) ?? new Set<number>();
      entries.add(position);
      positions.set(site.enzyme, entries);
    }
  }
  const result = new Map<string, readonly number[]>();
  for (const [enzyme, entries] of positions) {
    result.set(
      enzyme,
      [...entries].sort((left, right) => left - right),
    );
  }
  return result;
}

/** A site at the junction either starts on it or, on a circle, runs through the origin. */
function atJunction(
  position: number,
  siteLength: number,
  size: number,
  circular: boolean,
): boolean {
  return position === 0 || (circular && position + siteLength > size);
}

/** True when a 0-based cut sits strictly inside the deleted arc. */
function insideArc(
  cut: number,
  start: number,
  end: number,
  size: number,
  circular: boolean,
): boolean {
  if (!circular) return cut > start && cut < end;
  const arc = modulo(end - start, size);
  const offset = modulo(cut - start, size);
  return offset > 0 && offset < arc;
}

/** The two checked cuts the deletion runs between. */
interface CutPair {
  readonly first: DeleteFragmentCutRow;
  readonly second: DeleteFragmentCutRow;
}

type CutResolution =
  | { readonly ok: true; readonly pair: CutPair }
  | { readonly ok: false; readonly analysis: DeleteFragmentAnalysis };

/** Resolve the two checked cuts, or refuse with the reason they do not resolve. */
function resolveCutPair(
  cuts: readonly DeleteFragmentCutRow[],
  selectedCutIds: readonly string[],
): CutResolution {
  if (selectedCutIds.length !== 2) {
    return {
      ok: false,
      analysis: refused(
        "cloning.delete.cut-count",
        `Select exactly two cuts: the fragment between the first and second cut is deleted. ${String(
          selectedCutIds.length,
        )} ${selectedCutIds.length === 1 ? "cut is" : "cuts are"} selected`,
        cuts,
      ),
    };
  }
  const first = cuts.find((row) => row.id === selectedCutIds[0]);
  const second = cuts.find((row) => row.id === selectedCutIds[1]);
  if (first === undefined || second === undefined) {
    return {
      ok: false,
      analysis: refused(
        "cloning.delete.cut-missing",
        "One of the selected cuts is no longer in the digest for this enzyme selection; reselect the two cuts",
        cuts,
      ),
    };
  }
  if (first.cut === second.cut) {
    return {
      ok: false,
      analysis: refused(
        "cloning.delete.zero-length",
        `Both selected cuts are at position ${formatPosition(first.position)}; there is no fragment between them`,
        cuts,
      ),
    };
  }
  return { ok: true, pair: { first, second } };
}

/** The deleted arc and the coordinates every later phase reads. */
interface RemovalGeometry {
  readonly size: number;
  readonly circular: boolean;
  readonly start: number;
  readonly end: number;
  readonly removed: DeleteFragmentSpan;
}

type GeometryResolution =
  | { readonly ok: true; readonly geometry: RemovalGeometry }
  | { readonly ok: false; readonly analysis: DeleteFragmentAnalysis };

/** Resolve the deleted arc from the two cuts, or refuse an empty or reversed one. */
function resolveRemoval(
  document: MoleculeDocument,
  digestTopology: "linear" | "circular",
  pair: CutPair,
  cuts: readonly DeleteFragmentCutRow[],
): GeometryResolution {
  const size = document.residues.length;
  const circular = digestTopology === "circular";
  const start = pair.first.cut;
  const end = pair.second.cut;
  if (!circular && end < start) {
    return {
      ok: false,
      analysis: refused(
        "cloning.delete.cut-order",
        "On a linear document the first checked cut must come before the second; the deleted arc runs from the first cut to the second",
        cuts,
      ),
    };
  }
  const removedLength = circular ? modulo(end - start, size) : end - start;
  if (removedLength === 0) {
    return {
      ok: false,
      analysis: refused(
        "cloning.delete.zero-length",
        "The selected cuts bound no residues; there is no fragment to delete",
        cuts,
      ),
    };
  }
  return {
    ok: true,
    geometry: {
      size,
      circular,
      start,
      end,
      removed: {
        start,
        end,
        length: removedLength,
        label: spanLabel(start, end, circular && end <= start),
      },
    },
  };
}

type LigationResolution =
  | { readonly ok: true; readonly ligation: ReturnType<typeof runCloningLigation> }
  | { readonly ok: false; readonly analysis: DeleteFragmentAnalysis };

/** Join the surviving fragments, reporting a refused join as a named refusal. */
function ligateSurvivors(
  keptFragments: readonly DigestFragment[],
  geometry: RemovalGeometry,
  cuts: readonly DeleteFragmentCutRow[],
  pair: CutPair,
): LigationResolution {
  try {
    return {
      ok: true,
      ligation: runCloningLigation({ fragments: keptFragments, circular: geometry.circular }),
    };
  } catch (error) {
    if (!(error instanceof ScienceHandlerRejection)) throw error;
    return {
      ok: false,
      analysis: {
        ...refused(error.code, error.message, cuts),
        removed: geometry.removed,
        destroyedSites: uniqueEnzymes([pair.first.enzyme, pair.second.enzyme]),
      },
    };
  }
}

/** A name list with repeats removed, in first-seen order. */
function uniqueEnzymes(names: readonly string[]): readonly string[] {
  return names.filter((name, index, all) => all.indexOf(name) === index);
}

/** The whole-molecule refusal for a deletion that would leave nothing behind. */
function noSurvivorAnalysis(
  cuts: readonly DeleteFragmentCutRow[],
  removed: DeleteFragmentSpan,
): DeleteFragmentAnalysis {
  return {
    ...refused(
      "cloning.delete.no-survivor",
      "The deletion would remove the whole molecule; choose two cuts that leave a fragment to keep",
      cuts,
    ),
    removed,
  };
}

/** True when the product carries the enzyme's site at the join. */
function siteRecreated(
  positions: ReadonlyMap<string, readonly number[]>,
  enzyme: string,
  siteLength: number,
  productLength: number,
  circular: boolean,
): boolean {
  const starts = positions.get(enzyme) ?? [];
  return starts.some((position) => atJunction(position, siteLength, productLength, circular));
}

/** Enzymes whose recognition site the deletion destroys, measured on the product. */
function junctionDestroyedSites(
  document: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
  digest: ReturnType<typeof runCloningDigest>,
  ligation: ReturnType<typeof runCloningLigation>,
  geometry: RemovalGeometry,
  pair: CutPair,
): readonly string[] {
  const sizeOf = new Map(enzymes.map((enzyme) => [enzyme.name, enzyme.site.length]));
  const positions = sitePositions(
    ligation.product,
    ligation.topology,
    enzymes,
    templateOf(document),
  );
  const destroyed = new Set<string>();
  for (const site of digest.cuts) {
    if (insideArc(site.cut, geometry.start, geometry.end, geometry.size, geometry.circular)) {
      destroyed.add(site.enzyme);
    }
  }
  for (const row of [pair.first, pair.second]) {
    const recreated = siteRecreated(
      positions,
      row.enzyme,
      sizeOf.get(row.enzyme) ?? 0,
      ligation.product.length,
      ligation.topology === "circular",
    );
    if (!recreated) destroyed.add(row.enzyme);
  }
  return enzymes.map((enzyme) => enzyme.name).filter((name) => destroyed.has(name));
}

/**
 * The destroyed recognition sites of the product, falling back to the two cut
 * enzymes when the product cannot be re-digested.
 */
function destroyedRecognitionSites(
  document: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
  digest: ReturnType<typeof runCloningDigest>,
  ligation: ReturnType<typeof runCloningLigation>,
  geometry: RemovalGeometry,
  pair: CutPair,
): readonly string[] {
  try {
    return junctionDestroyedSites(document, enzymes, digest, ligation, geometry, pair);
  } catch {
    return uniqueEnzymes([pair.first.enzyme, pair.second.enzyme]);
  }
}

/** The document-level refusals that come before any digest runs. */
function documentRequestFailure(
  document: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
): DeleteFragmentAnalysis | null {
  if (document.molecule !== "dna") {
    return refused(
      "cloning.delete.unsupported-molecule",
      `Delete Restriction Fragment needs a DNA document; this document is ${document.molecule.toUpperCase()}`,
    );
  }
  if (document.residues.length === 0) {
    return refused("cloning.delete.empty-document", "The active document has no residues to cut");
  }
  const methylation = document.methylation;
  if (methylation.dam || methylation.dcm || methylation.ecoki) {
    return refused(
      "cloning.delete.methylation",
      "cloning-digest cannot model Dam/Dcm/EcoKI blocked cuts, so this document's declared methylation cannot be honoured; clear the flags before deleting a fragment",
    );
  }
  if (enzymes.length === 0) {
    return refused(
      "cloning.delete.no-enzymes",
      "Choose at least one enzyme for this session (Ctrl+E), then select the two cuts that bound the fragment to delete",
    );
  }
  return null;
}

/**
 * Analyse one delete-fragment request.
 *
 * `selectedCutIds` are the checked rows in check order: the arc runs from the
 * first cut to the second. Exactly two cuts are required; anything else is a
 * named refusal that the dialog shows without disabling the whole wizard.
 */
export function analyseDeleteFragment(
  document: MoleculeDocument | null,
  enzymes: readonly EnzymeDefinition[],
  selectedCutIds: readonly string[],
): DeleteFragmentAnalysis {
  if (document === null) {
    return refused(
      "cloning.delete.no-document",
      "Open a DNA document first; the wizard reads the active document from the core authority",
    );
  }
  const documentFailure = documentRequestFailure(document, enzymes);
  if (documentFailure !== null) return documentFailure;

  let digest;
  try {
    digest = runCloningDigest({ enzymes }, [templateOf(document)]);
  } catch (error) {
    return refusalFrom(error, []);
  }
  const cuts = cutIds(digest.cuts);

  const resolution = resolveCutPair(cuts, selectedCutIds);
  if (!resolution.ok) return resolution.analysis;
  const pair = resolution.pair;

  const geometryResolution = resolveRemoval(document, digest.topology, pair, cuts);
  if (!geometryResolution.ok) return geometryResolution.analysis;
  const geometry = geometryResolution.geometry;

  const survivors = survivingFragments(
    digest.fragments,
    geometry.start,
    geometry.end,
    digest.topology,
  );
  if (survivors === null || survivors.length === 0) {
    return noSurvivorAnalysis(cuts, geometry.removed);
  }

  const ligationResolution = ligateSurvivors(survivors, geometry, cuts, pair);
  if (!ligationResolution.ok) return ligationResolution.analysis;
  const ligation = ligationResolution.ligation;

  // A successful join recreates a cut site only when the ends are cohesive, and
  // two different enzymes can share an overhang without either recognition
  // sequence surviving. The science answers both halves of "destroyed": a
  // recognition site whose cut lies strictly inside the deleted arc is gone,
  // and a cut enzyme's site is recreated only when the product carries one at
  // the junction (the product starts at the junction, so such a site either
  // starts at 0 or runs through the origin).
  const destroyedSites = destroyedRecognitionSites(
    document,
    enzymes,
    digest,
    ligation,
    geometry,
    pair,
  );

  const enzymeLabel = enzymes.map((enzyme) => enzyme.name).join("+");
  const name = `${document.name} minus ${NUMBER.format(geometry.removed.length)} bp (${enzymeLabel} ${geometry.removed.label})`;
  const remap = remapFeatures(
    document.features,
    geometry.size,
    geometry.start,
    geometry.end,
    ligation.length,
    ligation.topology,
  );
  const product: ScienceProduct = {
    product: ligation.product,
    name,
    topology: ligation.topology,
    molecule: "dna",
    features: remap.features,
    provenance: [
      {
        id: `cloning-ligation:${document.documentId}:${String(geometry.start)}-${String(geometry.end)}`,
        source: "cloning-ligation",
        timestamp: null,
        detail: {
          sourceDocumentId: document.documentId,
          sourceDocumentName: document.name,
          operation: "cloning-ligation",
          enzymes: enzymes.map((enzyme) => enzyme.name),
          cuts: [geometry.start, geometry.end],
          removedLength: geometry.removed.length,
          productLength: ligation.length,
          topology: ligation.topology,
        },
      },
    ],
  };
  const parameters: JsonObject = {
    operation: "delete-restriction-fragment",
    enzymes: enzymes.map((enzyme) => enzyme.name),
    cuts: [geometry.start, geometry.end],
    removedLength: geometry.removed.length,
    productLength: ligation.length,
    topology: ligation.topology,
  };
  return {
    cuts,
    removed: geometry.removed,
    destroyedSites,
    product: {
      residues: ligation.product,
      length: ligation.length,
      topology: ligation.topology,
    },
    payload: createPayloadFromProduct(product),
    name,
    history: {
      label: `Delete ${enzymeLabel} fragment ${geometry.removed.label}`,
      parameters,
    },
    features: { kept: remap.kept, dropped: remap.dropped },
    refusal: null,
  };
}
