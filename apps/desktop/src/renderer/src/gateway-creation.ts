/**
 * Gateway creation planning: annotation projection, payload/History building
 * and ordered intermediate-first document creation.
 *
 * Every product residue, length, topology, composition, result site and
 * junction is copied from the science result in `gateway-model.ts`. This module
 * only maps source annotations through the science composition onto the exact
 * product coordinates, adds the science result sites as annotations, and
 * refuses unrepresentable locations or duplicate product feature ids by name.
 * Source att-site features replaced by recombination are excluded and reported;
 * source features in retained regions are remapped with occurrence-scoped ids;
 * source primers are carried only when their sequence survives in the product.
 *
 * History creation follows the existing created-history seam: `creation`
 * relabels the new document's root event while `provenance` records with
 * `detail.history` become child events. BP+LR intermediate Entry Clone payloads
 * each carry `GATEWAY BP CLONING`; the final Expression Clone carries
 * `GATEWAY LR CLONING` with `gateway-bp-lr` parameters and one provenance child
 * per BP step.
 */
import {
  featureIssues,
  moleculeDocumentFromDraft,
  parseMoleculeDocument,
  remapProjectedFeature,
  type Diagnostic,
  type Feature,
  type FeatureLocation,
  type FeatureSegment,
  type JsonObject,
  type Primer,
  type ProvenanceRecord,
} from "@slapgene/core";
import {
  reverseComplement,
  type GatewayCompositionRole,
  type GatewayContribution,
  type GatewayProduct,
  type GatewayTopology,
} from "@slapgene/science";

import { createPayloadFromProduct, type ScienceProduct } from "../../shared/document-creation";
import type { CreateDocumentPayload, DocumentCreateResponse } from "../../shared/ipc";
import { gatewayAttSiteLabel } from "./gateway-sites";
import {
  gatewayInputsSignature,
  type GatewayBpLrPairInputs,
  type GatewayCommand,
  type GatewayMode,
  type GatewayPlanInputs,
  type GatewayPlanSuccess,
  type GatewayScienceOperation,
  type GatewaySourceSelection,
} from "./gateway-model";

const GATEWAY_BP_HISTORY_LABEL = "GATEWAY BP CLONING";
const GATEWAY_LR_HISTORY_LABEL = "GATEWAY LR CLONING";

/** One source span whose source att-site annotation was replaced. */
interface GatewayReplacedSiteSpan {
  readonly label: string;
  readonly start: number;
  readonly end: number;
}

/** A source feature/primary collection that contributes to product mapping. */
interface GatewayAnnotationSource {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly documentId: string;
  readonly documentName: string;
  readonly revision: number;
  readonly topology: GatewayTopology;
  readonly length: number;
  readonly features: readonly Feature[];
  readonly primers: readonly Primer[];
  readonly replacedSites: readonly GatewayReplacedSiteSpan[];
}

/** One source feature excluded from the product and why. */
interface GatewayExcludedFeature {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly documentId: string;
  readonly documentName: string;
  readonly featureId: string;
  readonly name: string;
  readonly reason: "replaced-att-site" | "outside-retained";
}

/** One source feature kept clipped because part of it was replaced. */
interface GatewayPartialFeature {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly documentId: string;
  readonly featureId: string;
  readonly productFeatureId: string;
  readonly name: string;
}

/** One source primer not carried onto the product and why. */
interface GatewayExcludedPrimer {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly documentId: string;
  readonly primerId: string;
  readonly name: string;
  readonly reason: "outside-retained";
}

/** Occurrence-scoped identity of one placed source feature. */
interface GatewayFeatureIdentity {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly documentId: string;
  readonly sourceFeatureId: string;
  readonly productFeatureId: string;
  readonly name: string;
}

interface GatewayFeatureProjection {
  /** Result-site annotations followed by remapped source features. */
  readonly features: readonly Feature[];
  readonly resultSiteFeatures: readonly Feature[];
  readonly remappedFeatures: readonly Feature[];
  readonly excluded: readonly GatewayExcludedFeature[];
  readonly partial: readonly GatewayPartialFeature[];
  readonly primers: readonly Primer[];
  readonly excludedPrimers: readonly GatewayExcludedPrimer[];
  readonly identities: readonly GatewayFeatureIdentity[];
}

interface GatewayProjectionRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

type GatewayProjectionOutcome =
  | { readonly ok: true; readonly projection: GatewayFeatureProjection }
  | GatewayProjectionRefusal;

interface MappedPiece {
  readonly start: number;
  readonly end: number;
  readonly orientation: 1 | -1;
}

interface ProjectionSink {
  readonly remappedFeatures: Feature[];
  readonly resultSiteFeatures: Feature[];
  readonly excluded: GatewayExcludedFeature[];
  readonly partial: GatewayPartialFeature[];
  readonly identities: GatewayFeatureIdentity[];
  readonly primers: Primer[];
  readonly excludedPrimers: GatewayExcludedPrimer[];
  readonly seenFeatureIds: Set<string>;
  readonly seenPrimerIds: Set<string>;
}

interface CompositionContext {
  readonly sourceByKey: ReadonlyMap<string, GatewayAnnotationSource>;
  readonly entriesByKey: ReadonlyMap<string, readonly GatewayContribution[]>;
}

function projectionRefusal(code: string, message: string): GatewayProjectionRefusal {
  return { ok: false, code, message };
}

function sourceKey(role: GatewayCompositionRole, index: number): string {
  return `${role}:${String(index)}`;
}

function registerSources(
  sources: readonly GatewayAnnotationSource[],
):
  | { readonly ok: true; readonly map: Map<string, GatewayAnnotationSource> }
  | GatewayProjectionRefusal {
  const map = new Map<string, GatewayAnnotationSource>();
  for (const source of sources) {
    const key = sourceKey(source.role, source.index);
    if (map.has(key)) {
      return projectionRefusal(
        "gateway.creation.source-duplicate",
        `Gateway annotation source ${key} is declared twice`,
      );
    }
    map.set(key, source);
  }
  return { ok: true, map };
}

function compositionEntries(
  product: GatewayProduct,
  sourceByKey: ReadonlyMap<string, GatewayAnnotationSource>,
):
  | { readonly ok: true; readonly map: Map<string, GatewayContribution[]> }
  | GatewayProjectionRefusal {
  const productLength = product.length;
  const map = new Map<string, GatewayContribution[]>();
  for (const entry of product.composition) {
    const key = sourceKey(entry.role, entry.index);
    const source = sourceByKey.get(key);
    if (source === undefined) {
      return projectionRefusal(
        "gateway.creation.source-missing",
        `The science product attributes ${key} residues but no source provides them`,
      );
    }
    const invalid =
      entry.sourceStart < 0 ||
      entry.length <= 0 ||
      entry.sourceStart + entry.length > source.length ||
      entry.start < 0 ||
      entry.end > productLength;
    if (invalid) {
      return projectionRefusal(
        "gateway.creation.invalid-composition",
        `The science product contribution ${key} is outside its source or product bounds`,
      );
    }
    const existing = map.get(key);
    if (existing === undefined) map.set(key, [entry]);
    else existing.push(entry);
  }
  return { ok: true, map };
}

function buildCompositionContext(
  product: GatewayProduct,
  sources: readonly GatewayAnnotationSource[],
): { readonly ok: true; readonly context: CompositionContext } | GatewayProjectionRefusal {
  const registered = registerSources(sources);
  if (!registered.ok) return registered;
  const entries = compositionEntries(product, registered.map);
  if (!entries.ok) return entries;
  return {
    ok: true,
    context: { sourceByKey: registered.map, entriesByKey: entries.map },
  };
}

function mapFeaturePieces(
  feature: Feature,
  entries: readonly GatewayContribution[],
): {
  readonly pieces: readonly MappedPiece[];
  readonly totalBases: number;
  readonly keptBases: number;
} {
  const pieces: MappedPiece[] = [];
  let totalBases = 0;
  let keptBases = 0;
  for (const segment of feature.location.segments) {
    totalBases += segment.end - segment.start;
    for (const entry of entries) {
      const sourceStart = entry.sourceStart;
      const sourceEnd = entry.sourceStart + entry.length;
      const start = Math.max(segment.start, sourceStart);
      const end = Math.min(segment.end, sourceEnd);
      const kept = end - start;
      if (kept <= 0) continue;
      keptBases += kept;
      if (entry.orientation === 1) {
        pieces.push({
          start: entry.start + (start - sourceStart),
          end: entry.start + (end - sourceStart),
          orientation: 1,
        });
      } else {
        pieces.push({
          start: entry.start + (sourceEnd - end),
          end: entry.start + (sourceEnd - start),
          orientation: -1,
        });
      }
    }
  }
  return { pieces, totalBases, keptBases };
}

function mergePieces(pieces: readonly MappedPiece[]): readonly MappedPiece[] {
  const sorted = [...pieces].sort((left, right) => left.start - right.start);
  const merged: MappedPiece[] = [];
  for (const piece of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.orientation === piece.orientation && piece.start <= last.end) {
      merged[merged.length - 1] = {
        start: last.start,
        end: Math.max(last.end, piece.end),
        orientation: last.orientation,
      };
    } else {
      merged.push(piece);
    }
  }
  return merged;
}

function isReplacedSiteFeature(
  feature: Feature,
  replacedSites: readonly GatewayReplacedSiteSpan[],
): boolean {
  if (feature.location.kind !== "single" || feature.location.segments.length !== 1) return false;
  const segment = feature.location.segments[0];
  if (segment === undefined) return false;
  return replacedSites.some((site) => site.start === segment.start && site.end === segment.end);
}

function partialNoteFeature(feature: Feature): Feature {
  return {
    ...feature,
    qualifiers: [
      ...feature.qualifiers,
      {
        key: "note",
        value:
          "Partial feature: parts of this annotation were replaced by Gateway recombination; only the retained product bases are shown.",
      },
    ],
  };
}

interface MappedLocation {
  readonly ok: true;
  readonly location: FeatureLocation;
  readonly orientation: 1 | -1;
  readonly exact: boolean;
}

function originCrossingPieces(
  merged: readonly MappedPiece[],
  productLength: number,
  circular: boolean,
): readonly FeatureSegment[] | undefined {
  if (!circular) return undefined;
  const low = merged.find(
    (piece) => piece.start === 0 && piece.end > 0 && piece.end < productLength,
  );
  const high = merged.find((piece) => piece.start > 0 && piece.end === productLength);
  if (low === undefined || high === undefined) return undefined;
  return [
    { start: high.start, end: high.end },
    { start: low.start, end: low.end },
  ];
}

function chooseLocation(
  feature: Feature,
  segments: readonly FeatureSegment[],
  exact: boolean,
  product: GatewayProduct,
  originCrossing: readonly FeatureSegment[] | undefined,
): FeatureLocation | null {
  const base = {
    policy: "clip" as const,
    pieces: segments,
    exact,
    ...(originCrossing === undefined ? {} : { originCrossing }),
    productLength: product.length,
  };
  let decision = remapProjectedFeature({ ...base, template: feature.location.kind });
  if (decision.kind === "drop" && segments.length > 0) {
    decision = remapProjectedFeature({ ...base, template: "joined" });
  }
  return decision.kind === "keep" ? decision.location : null;
}

function mapFeatureLocation(
  source: GatewayAnnotationSource,
  feature: Feature,
  product: GatewayProduct,
  entries: readonly GatewayContribution[],
): MappedLocation | null | GatewayProjectionRefusal {
  const mapped = mapFeaturePieces(feature, entries);
  if (mapped.pieces.length === 0) return null;
  const orientations = new Set(mapped.pieces.map((piece) => piece.orientation));
  if (orientations.size > 1) {
    return projectionRefusal(
      "gateway.creation.feature-unrepresentable",
      `Feature ${JSON.stringify(feature.name)} (${JSON.stringify(feature.id)}) on ${source.role} ${String(source.index + 1)} maps to mixed orientations of the product`,
    );
  }
  const merged = mergePieces(mapped.pieces);
  const exact = mapped.keptBases === mapped.totalBases;
  const segments: FeatureSegment[] = merged.map((piece) => ({
    start: piece.start,
    end: piece.end,
  }));
  const location = chooseLocation(
    feature,
    segments,
    exact,
    product,
    originCrossingPieces(merged, product.length, product.topology === "circular"),
  );
  if (location === null) {
    return projectionRefusal(
      "gateway.creation.feature-unrepresentable",
      `Feature ${JSON.stringify(feature.name)} (${JSON.stringify(feature.id)}) on ${source.role} ${String(source.index + 1)} (${JSON.stringify(source.documentName)}) cannot be expressed on the ${String(product.length)} bp product`,
    );
  }
  return { ok: true, location, orientation: merged[0]?.orientation ?? 1, exact };
}

function mappedStrand(feature: Feature, orientation: 1 | -1): Feature["strand"] {
  if (orientation === 1) return feature.strand;
  return feature.strand === "forward" ? "reverse" : "forward";
}

function sourceFeatureIssueRefusal(
  source: GatewayAnnotationSource,
  feature: Feature,
): GatewayProjectionRefusal | null {
  const issues = featureIssues(
    feature,
    source.length,
    source.topology,
    `source[${sourceKey(source.role, source.index)}].feature[${JSON.stringify(feature.id)}]`,
  );
  const first = issues[0];
  if (first === undefined) return null;
  return projectionRefusal(
    "gateway.creation.feature-unrepresentable",
    `Feature ${JSON.stringify(feature.name)} (${JSON.stringify(feature.id)}) on ${source.role} ${String(source.index + 1)} (${JSON.stringify(source.documentName)}) is not representable: ${first.message}`,
  );
}

function placeMappedFeature(
  source: GatewayAnnotationSource,
  feature: Feature,
  product: GatewayProduct,
  mapped: MappedLocation,
  exact: boolean,
  sink: ProjectionSink,
): GatewayProjectionRefusal | null {
  const productFeatureId = `gateway:${source.role}:${String(source.index)}:${feature.id}`;
  if (sink.seenFeatureIds.has(productFeatureId)) {
    return projectionRefusal(
      "gateway.creation.duplicate-feature-id",
      `Two source features map to duplicate product feature id ${JSON.stringify(productFeatureId)} (${JSON.stringify(feature.name)} on ${source.role} ${String(source.index + 1)})`,
    );
  }
  sink.seenFeatureIds.add(productFeatureId);
  const baseFeature: Feature = {
    ...feature,
    id: productFeatureId,
    location: mapped.location,
    strand: mappedStrand(feature, mapped.orientation),
  };
  const mappedFeature = exact ? baseFeature : partialNoteFeature(baseFeature);
  const issues = featureIssues(
    mappedFeature,
    product.length,
    product.topology,
    `gateway:${productFeatureId}`,
  );
  const first = issues[0];
  if (first !== undefined) {
    return projectionRefusal(
      "gateway.creation.feature-unrepresentable",
      `Feature ${JSON.stringify(feature.name)} maps to a location the product cannot represent: ${first.message}`,
    );
  }
  sink.remappedFeatures.push(mappedFeature);
  sink.identities.push({
    role: source.role,
    index: source.index,
    documentId: source.documentId,
    sourceFeatureId: feature.id,
    productFeatureId,
    name: feature.name,
  });
  if (!exact) {
    sink.partial.push({
      role: source.role,
      index: source.index,
      documentId: source.documentId,
      featureId: feature.id,
      productFeatureId,
      name: feature.name,
    });
  }
  return null;
}

function projectSourceFeature(
  source: GatewayAnnotationSource,
  feature: Feature,
  product: GatewayProduct,
  entries: readonly GatewayContribution[],
  sink: ProjectionSink,
): GatewayProjectionRefusal | null {
  const sourceIssue = sourceFeatureIssueRefusal(source, feature);
  if (sourceIssue !== null) return sourceIssue;
  if (isReplacedSiteFeature(feature, source.replacedSites)) {
    sink.excluded.push({
      role: source.role,
      index: source.index,
      documentId: source.documentId,
      documentName: source.documentName,
      featureId: feature.id,
      name: feature.name,
      reason: "replaced-att-site",
    });
    return null;
  }
  const mapped = mapFeatureLocation(source, feature, product, entries);
  if (mapped === null) {
    sink.excluded.push({
      role: source.role,
      index: source.index,
      documentId: source.documentId,
      documentName: source.documentName,
      featureId: feature.id,
      name: feature.name,
      reason: "outside-retained",
    });
    return null;
  }
  if (!mapped.ok) return mapped;
  return placeMappedFeature(source, feature, product, mapped, mapped.exact, sink);
}

function sourceFeatures(
  source: GatewayAnnotationSource,
  product: GatewayProduct,
  entries: readonly GatewayContribution[],
  sink: ProjectionSink,
): GatewayProjectionRefusal | null {
  for (const feature of source.features) {
    const refusal = projectSourceFeature(source, feature, product, entries, sink);
    if (refusal !== null) return refusal;
  }
  return null;
}

function resultSiteFeature(site: GatewayProduct["sites"][number], index: number): Feature {
  const label = gatewayAttSiteLabel(site.kind, site.variant, site.strand);
  const id = `gateway:site:${String(index)}:${label}`;
  return {
    id,
    name: label,
    type: "misc_feature",
    strand: site.strand === 1 ? "forward" : "reverse",
    location: { kind: "single", segments: [{ start: site.start, end: site.end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function projectResultSites(
  product: GatewayProduct,
  sink: ProjectionSink,
): GatewayProjectionRefusal | null {
  for (const [index, site] of product.sites.entries()) {
    const feature = resultSiteFeature(site, index);
    if (sink.seenFeatureIds.has(feature.id)) {
      return projectionRefusal(
        "gateway.creation.duplicate-feature-id",
        `Result site ${feature.name} maps to duplicate product feature id ${JSON.stringify(feature.id)}`,
      );
    }
    const issues = featureIssues(
      feature,
      product.length,
      product.topology,
      `gateway:${feature.id}`,
    );
    const first = issues[0];
    if (first !== undefined) {
      return projectionRefusal(
        "gateway.creation.feature-unrepresentable",
        `Result site ${feature.name} cannot be represented on the product: ${first.message}`,
      );
    }
    sink.seenFeatureIds.add(feature.id);
    sink.resultSiteFeatures.push(feature);
  }
  return null;
}

function reverseComplementOrEmpty(sequence: string): string {
  try {
    return reverseComplement(sequence);
  } catch {
    return "";
  }
}

function primerRepresentable(sequence: string, residues: string): boolean {
  const complement = reverseComplementOrEmpty(sequence);
  return residues.includes(sequence) || (complement.length > 0 && residues.includes(complement));
}

function uniquePrimerId(
  primer: Primer,
  source: GatewayAnnotationSource,
  seen: Set<string>,
): string {
  if (!seen.has(primer.id)) return primer.id;
  let id = `gateway:primer:${source.role}:${String(source.index)}:${primer.id}`;
  let attempt = 1;
  while (seen.has(id)) {
    id = `gateway:primer:${source.role}:${String(source.index)}:${primer.id}:${String(attempt)}`;
    attempt += 1;
  }
  return id;
}

function projectSourcePrimers(
  sources: readonly GatewayAnnotationSource[],
  product: GatewayProduct,
  contributingKeys: ReadonlySet<string>,
  sink: ProjectionSink,
): void {
  const residues = product.residues.toUpperCase();
  for (const source of sources) {
    const contributes = contributingKeys.has(sourceKey(source.role, source.index));
    for (const primer of source.primers) {
      const sequence = primer.sequence.toUpperCase();
      if (!contributes || !primerRepresentable(sequence, residues)) {
        sink.excludedPrimers.push({
          role: source.role,
          index: source.index,
          documentId: source.documentId,
          primerId: primer.id,
          name: primer.name,
          reason: "outside-retained",
        });
        continue;
      }
      const id = uniquePrimerId(primer, source, sink.seenPrimerIds);
      sink.seenPrimerIds.add(id);
      sink.primers.push({ ...primer, id });
    }
  }
}

/**
 * Project source annotations and science result sites onto one science
 * product. Source att-site features replaced by recombination are excluded and
 * reported; retained non-site features are mapped through the science
 * composition with occurrence-scoped product ids. Duplicate product feature ids
 * or unrepresentable locations refuse by name.
 */
function projectGatewayProductAnnotations(args: {
  readonly product: GatewayProduct;
  readonly sources: readonly GatewayAnnotationSource[];
}): GatewayProjectionOutcome {
  const contextResult = buildCompositionContext(args.product, args.sources);
  if (!contextResult.ok) return contextResult;
  const { context } = contextResult;
  const sink: ProjectionSink = {
    remappedFeatures: [],
    resultSiteFeatures: [],
    excluded: [],
    partial: [],
    identities: [],
    primers: [],
    excludedPrimers: [],
    seenFeatureIds: new Set<string>(),
    seenPrimerIds: new Set<string>(),
  };
  for (const source of args.sources) {
    const entries = context.entriesByKey.get(sourceKey(source.role, source.index)) ?? [];
    const refusal = sourceFeatures(source, args.product, entries, sink);
    if (refusal !== null) return refusal;
  }
  const siteRefusal = projectResultSites(args.product, sink);
  if (siteRefusal !== null) return siteRefusal;
  projectSourcePrimers(args.sources, args.product, new Set(context.entriesByKey.keys()), sink);
  return {
    ok: true,
    projection: {
      features: [...sink.remappedFeatures, ...sink.resultSiteFeatures],
      resultSiteFeatures: sink.resultSiteFeatures,
      remappedFeatures: sink.remappedFeatures,
      excluded: sink.excluded,
      partial: sink.partial,
      primers: sink.primers,
      excludedPrimers: sink.excludedPrimers,
      identities: sink.identities,
    },
  };
}

/* ------------------------------------------------------------------------- *
 * Creation parameters, History and payloads
 * ------------------------------------------------------------------------- */

/** A History creation node shared by a payload and its planned document. */
interface GatewayHistoryCreation {
  readonly label: string;
  readonly parameters: JsonObject;
}

interface CreationSourceFact {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly pairIndex?: number;
  readonly selection: GatewaySourceSelection;
}

function siteDeclarationJson(
  site: GatewaySourceSelection["declaration"]["sites"][number],
): JsonObject {
  return {
    kind: site.kind,
    variant: site.variant,
    strand: site.strand,
    start: site.start,
    end: site.end,
    coreStart: site.coreStart,
    coreEnd: site.coreEnd,
  };
}

function sourceFactParameter(fact: CreationSourceFact): JsonObject {
  const snapshot = fact.selection.snapshot;
  const declaration = fact.selection.declaration;
  const base: JsonObject = {
    role: fact.role,
    index: fact.index,
    documentId: snapshot.documentId,
    documentName: snapshot.name,
    revision: snapshot.revision,
    topology: snapshot.topology,
    sites: declaration.sites.map(siteDeclarationJson),
    siteLabels: [...declaration.labels],
  };
  const withPair: JsonObject =
    fact.pairIndex === undefined ? base : { ...base, pairIndex: fact.pairIndex };
  return snapshot.range === null
    ? withPair
    : { ...withPair, range: { start: snapshot.range.start, end: snapshot.range.end } };
}

function productProvenance(product: GatewayProduct): JsonObject {
  const composition = product.composition.map(
    (entry): JsonObject => ({
      role: entry.role,
      index: entry.index,
      orientation: entry.orientation,
      start: entry.start,
      end: entry.end,
      length: entry.length,
      sourceStart: entry.sourceStart,
    }),
  );
  const junctions = product.junctions.map(
    (junction): JsonObject => ({
      position: junction.position,
      variant: junction.variant,
      kind: junction.kind,
      strand: junction.strand,
      leftRole: junction.leftRole,
      leftIndex: junction.leftIndex,
      rightRole: junction.rightRole,
      rightIndex: junction.rightIndex,
    }),
  );
  const resultSites = product.sites.map(
    (site): JsonObject => ({
      name: gatewayAttSiteLabel(site.kind, site.variant, site.strand),
      kind: site.kind,
      variant: site.variant,
      strand: site.strand,
      start: site.start,
      end: site.end,
      coreStart: site.coreStart,
      coreEnd: site.coreEnd,
    }),
  );
  return {
    topology: product.topology,
    composition,
    junctions,
    resultSites,
  };
}

function buildCreationParameters(args: {
  readonly operation: GatewayScienceOperation;
  readonly mode: GatewayMode;
  readonly arity: number;
  readonly sources: readonly CreationSourceFact[];
  readonly product: GatewayProduct;
  readonly extras?: JsonObject;
}): JsonObject {
  const base: JsonObject = {
    operation: args.operation,
    mode: args.mode,
    arity: args.arity,
    sourceDocumentIds: args.sources.map((fact) => fact.selection.snapshot.documentId),
    sourceRevisions: args.sources.map((fact) => fact.selection.snapshot.revision),
    sources: args.sources.map(sourceFactParameter),
    productLength: args.product.length,
    provenance: productProvenance(args.product),
  };
  return args.extras === undefined ? base : { ...base, ...args.extras };
}

function provenanceSourceSummary(fact: CreationSourceFact): JsonObject {
  return {
    role: fact.role,
    index: fact.index,
    ...(fact.pairIndex === undefined ? {} : { pairIndex: fact.pairIndex }),
    documentId: fact.selection.snapshot.documentId,
    documentName: fact.selection.snapshot.name,
    revision: fact.selection.snapshot.revision,
    topology: fact.selection.snapshot.topology,
    siteLabels: [...fact.selection.declaration.labels],
  };
}

function compactProvenanceRecord(args: {
  readonly id: string;
  readonly operation: GatewayScienceOperation;
  readonly mode: GatewayMode;
  readonly arity: number;
  readonly sources: readonly CreationSourceFact[];
  readonly productLength: number;
  readonly history?: GatewayHistoryCreation;
  readonly stepIndex?: number;
}): ProvenanceRecord {
  const detail: JsonObject = {
    operation: args.operation,
    mode: args.mode,
    arity: args.arity,
    sources: args.sources.map(provenanceSourceSummary),
    productLength: args.productLength,
    ...(args.stepIndex === undefined ? {} : { stepIndex: args.stepIndex }),
    ...(args.history === undefined
      ? {}
      : {
          history: {
            label: args.history.label,
            parameters: args.history.parameters,
          },
        }),
  };
  return {
    id: args.id,
    source: args.operation,
    timestamp: null,
    detail,
  };
}

function replacementSites(selection: GatewaySourceSelection): readonly GatewayReplacedSiteSpan[] {
  const declaration = selection.declaration;
  return declaration.sites.map((site, index) => ({
    label: declaration.labels[index] ?? gatewayAttSiteLabel(site.kind, site.variant, site.strand),
    start: site.start,
    end: site.end,
  }));
}

function annotationSource(
  selection: GatewaySourceSelection,
  role: GatewayCompositionRole,
  index: number,
): GatewayAnnotationSource {
  const snapshot = selection.snapshot;
  return {
    role,
    index,
    documentId: snapshot.documentId,
    documentName: snapshot.name,
    revision: snapshot.revision,
    topology: snapshot.topology,
    length: snapshot.length,
    features: snapshot.features,
    primers: snapshot.primers,
    replacedSites: replacementSites(selection),
  };
}

function productAnnotationSource(args: {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly documentId: string;
  readonly documentName: string;
  readonly topology: GatewayTopology;
  readonly length: number;
  readonly features: readonly Feature[];
  readonly primers: readonly Primer[];
  readonly replacedSites: readonly GatewayReplacedSiteSpan[];
}): GatewayAnnotationSource {
  return {
    role: args.role,
    index: args.index,
    documentId: args.documentId,
    documentName: args.documentName,
    revision: 0,
    topology: args.topology,
    length: args.length,
    features: args.features,
    primers: args.primers,
    replacedSites: args.replacedSites,
  };
}

function productResultSiteSpans(product: GatewayProduct): readonly GatewayReplacedSiteSpan[] {
  return product.sites.map((site) => ({
    label: gatewayAttSiteLabel(site.kind, site.variant, site.strand),
    start: site.start,
    end: site.end,
  }));
}

function buildPayload(args: {
  readonly product: GatewayProduct;
  readonly productName: string;
  readonly projection: GatewayFeatureProjection;
  readonly creation: GatewayHistoryCreation;
  readonly provenance: readonly ProvenanceRecord[];
}): CreateDocumentPayload {
  const scienceProduct: ScienceProduct = {
    product: args.product.residues,
    name: args.productName,
    molecule: "dna",
    topology: args.product.topology,
    features: args.projection.features,
    ...(args.projection.primers.length === 0 ? {} : { primers: args.projection.primers }),
    provenance: args.provenance,
    creation: args.creation,
  };
  return createPayloadFromProduct(scienceProduct);
}

function payloadShapeRefusal(
  payload: CreateDocumentPayload,
  expected: { readonly product: GatewayProduct; readonly name: string },
): { readonly ok: false; readonly code: string; readonly message: string } | null {
  const matches =
    payload.molecule === "dna" &&
    payload.topology === expected.product.topology &&
    payload.residues === expected.product.residues &&
    payload.residues.length === expected.product.length;
  if (matches) return null;
  return {
    ok: false,
    code: "gateway.creation.invalid-payload",
    message: `The ${JSON.stringify(expected.name)} payload does not match its science product`,
  };
}

function preflightDocumentRefusal(
  payload: CreateDocumentPayload,
  name: string,
): { readonly ok: false; readonly code: string; readonly message: string } | null {
  const draft = moleculeDocumentFromDraft({
    documentId: "gateway-preflight",
    name: payload.name,
    molecule: payload.molecule,
    topology: payload.topology,
    residues: payload.residues,
    ...(payload.features === undefined ? {} : { features: payload.features }),
    ...(payload.primers === undefined ? {} : { primers: payload.primers }),
    ...(payload.provenance === undefined ? {} : { provenance: payload.provenance }),
  });
  const parsed = parseMoleculeDocument(draft);
  if (parsed.ok) return null;
  const first =
    parsed.diagnostics.find((entry) => entry.severity === "error") ?? parsed.diagnostics[0];
  return {
    ok: false,
    code: "gateway.creation.invalid-payload",
    message: `The ${JSON.stringify(name)} payload failed document validation: ${first?.message ?? "invalid document"}`,
  };
}

function preflightPayload(
  payload: CreateDocumentPayload,
  expected: { readonly product: GatewayProduct; readonly name: string },
): { readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string } {
  const shape = payloadShapeRefusal(payload, expected);
  if (shape !== null) return shape;
  const document = preflightDocumentRefusal(payload, expected.name);
  if (document !== null) return document;
  return { ok: true };
}

interface GatewayCreateStep {
  readonly payload: CreateDocumentPayload;
  readonly summary: string;
}

interface GatewayCreationStep extends GatewayCreateStep {
  readonly kind: "entry-clone" | "expression-clone";
  readonly index: number;
}

interface GatewayPlannedDocument {
  readonly kind: "entry-clone" | "expression-clone";
  readonly index: number;
  readonly productName: string;
  readonly length: number;
  readonly label: string;
  readonly creation: GatewayHistoryCreation;
  readonly payload: CreateDocumentPayload;
  readonly projection: GatewayFeatureProjection;
}

export interface GatewayCreationPlanSuccess {
  readonly ok: true;
  readonly actionId: string;
  readonly command: GatewayCommand;
  readonly operation: GatewayScienceOperation;
  readonly inputSignature: string;
  readonly planKey: string;
  /** BP+LR intermediate Entry Clones in order; empty for BP and LR. */
  readonly intermediateEntryClones: readonly GatewayPlannedDocument[];
  /** The final/sole product document (BP Entry Clone, LR/BP+LR Expression Clone). */
  readonly productDocument: GatewayPlannedDocument;
  /** Ordered create steps, intermediates first and the product last. */
  readonly steps: readonly GatewayCreationStep[];
  readonly summary: string;
}

interface GatewayCreationFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly inputSignature: string;
  readonly diagnostics: readonly Diagnostic[];
}

export type GatewayCreationPlanOutcome = GatewayCreationPlanSuccess | GatewayCreationFailure;

function creationFailure(
  code: string,
  message: string,
  inputSignature: string,
  diagnostics: readonly Diagnostic[] = [],
): GatewayCreationFailure {
  return { ok: false, code, message, inputSignature, diagnostics };
}

function stepSummary(name: string, length: number, label: string): string {
  return `Created ${name} as a new circular DNA document with ${String(length)} bp and a ${label} History node.`;
}

function plannedDocumentStep(document: GatewayPlannedDocument): GatewayCreationStep {
  return {
    kind: document.kind,
    index: document.index,
    payload: document.payload,
    summary: stepSummary(document.productName, document.length, document.label),
  };
}

function makePlanSuccess(args: {
  readonly run: GatewayPlanSuccess;
  readonly intermediateEntryClones: readonly GatewayPlannedDocument[];
  readonly productDocument: GatewayPlannedDocument;
}): GatewayCreationPlanSuccess {
  const steps: GatewayCreationStep[] = [
    ...args.intermediateEntryClones.map(plannedDocumentStep),
    plannedDocumentStep(args.productDocument),
  ];
  const intermediates = args.intermediateEntryClones.length;
  return {
    ok: true,
    actionId: args.run.actionId,
    command: args.run.command,
    operation: args.run.operation,
    inputSignature: args.run.inputSignature,
    planKey: args.run.inputSignature,
    intermediateEntryClones: args.intermediateEntryClones,
    productDocument: args.productDocument,
    steps,
    summary:
      intermediates === 0
        ? stepSummary(
            args.productDocument.productName,
            args.productDocument.length,
            args.productDocument.label,
          )
        : `Create ${String(intermediates)} Entry Clone document${intermediates === 1 ? "" : "s"}, then ${args.productDocument.productName}.`,
  };
}

function planBpCreation(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "bp" }>,
  run: GatewayPlanSuccess,
): GatewayCreationPlanOutcome {
  if (run.entryClones.length > 0) {
    return creationFailure(
      "gateway.creation.invalid-plan",
      "A BP plan must not carry intermediate entry clones",
      run.inputSignature,
    );
  }
  const projectionOutcome = projectGatewayProductAnnotations({
    product: run.product,
    sources: [
      annotationSource(inputs.donor, "donor", 0),
      annotationSource(inputs.insert, "insert", 0),
    ],
  });
  if (!projectionOutcome.ok) {
    return creationFailure(projectionOutcome.code, projectionOutcome.message, run.inputSignature);
  }
  const { projection } = projectionOutcome;
  const facts: readonly CreationSourceFact[] = [
    { role: "donor", index: 0, selection: inputs.donor },
    { role: "insert", index: 0, selection: inputs.insert },
  ];
  const parameters = buildCreationParameters({
    operation: "gateway-bp",
    mode: "bp",
    arity: 1,
    sources: facts,
    product: run.product,
  });
  const creation: GatewayHistoryCreation = { label: GATEWAY_BP_HISTORY_LABEL, parameters };
  const provenance: readonly ProvenanceRecord[] = [
    compactProvenanceRecord({
      id: `gateway:provenance:${run.operation}:${String(run.product.length)}`,
      operation: "gateway-bp",
      mode: "bp",
      arity: 1,
      sources: facts,
      productLength: run.product.length,
    }),
  ];
  const payload = buildPayload({
    product: run.product,
    productName: run.productName,
    projection,
    creation,
    provenance,
  });
  const check = preflightPayload(payload, { product: run.product, name: run.productName });
  if (!check.ok) return creationFailure(check.code, check.message, run.inputSignature);
  const productDocument: GatewayPlannedDocument = {
    kind: "entry-clone",
    index: 0,
    productName: run.productName,
    length: run.product.length,
    label: GATEWAY_BP_HISTORY_LABEL,
    creation,
    payload,
    projection,
  };
  return makePlanSuccess({ run, intermediateEntryClones: [], productDocument });
}

function planLrCreation(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "lr" }>,
  run: GatewayPlanSuccess,
): GatewayCreationPlanOutcome {
  if (inputs.entryClones.length < 1 || inputs.entryClones.length > 4) {
    return creationFailure(
      "gateway.model.arity",
      `Gateway LR accepts 1 to 4 ordered entry clones, received ${String(inputs.entryClones.length)}`,
      run.inputSignature,
    );
  }
  const annotationSources: GatewayAnnotationSource[] = [
    annotationSource(inputs.destination, "destination", 0),
    ...inputs.entryClones.map((entry, index) => annotationSource(entry, "entry", index)),
  ];
  const projectionOutcome = projectGatewayProductAnnotations({
    product: run.product,
    sources: annotationSources,
  });
  if (!projectionOutcome.ok) {
    return creationFailure(projectionOutcome.code, projectionOutcome.message, run.inputSignature);
  }
  const { projection } = projectionOutcome;
  const facts: readonly CreationSourceFact[] = [
    { role: "destination", index: 0, selection: inputs.destination },
    ...inputs.entryClones.map(
      (entry, index): CreationSourceFact => ({ role: "entry", index, selection: entry }),
    ),
  ];
  const parameters = buildCreationParameters({
    operation: "gateway-lr",
    mode: "lr",
    arity: inputs.entryClones.length,
    sources: facts,
    product: run.product,
  });
  const creation: GatewayHistoryCreation = { label: GATEWAY_LR_HISTORY_LABEL, parameters };
  const provenance: readonly ProvenanceRecord[] = [
    compactProvenanceRecord({
      id: `gateway:provenance:${run.operation}:${String(run.product.length)}`,
      operation: "gateway-lr",
      mode: "lr",
      arity: inputs.entryClones.length,
      sources: facts,
      productLength: run.product.length,
    }),
  ];
  const payload = buildPayload({
    product: run.product,
    productName: run.productName,
    projection,
    creation,
    provenance,
  });
  const check = preflightPayload(payload, { product: run.product, name: run.productName });
  if (!check.ok) return creationFailure(check.code, check.message, run.inputSignature);
  const productDocument: GatewayPlannedDocument = {
    kind: "expression-clone",
    index: 0,
    productName: run.productName,
    length: run.product.length,
    label: GATEWAY_LR_HISTORY_LABEL,
    creation,
    payload,
    projection,
  };
  return makePlanSuccess({ run, intermediateEntryClones: [], productDocument });
}

function defaultEntryCloneName(pair: GatewayBpLrPairInputs): string {
  return `${pair.insert.snapshot.name} + ${pair.donor.snapshot.name} Entry Clone`;
}

function planOneIntermediate(args: {
  readonly pair: GatewayBpLrPairInputs;
  readonly product: GatewayProduct;
  readonly index: number;
  readonly arity: number;
  readonly name: string;
  readonly inputSignature: string;
}): { readonly ok: true; readonly document: GatewayPlannedDocument } | GatewayCreationFailure {
  const projectionOutcome = projectGatewayProductAnnotations({
    product: args.product,
    sources: [
      annotationSource(args.pair.donor, "donor", 0),
      annotationSource(args.pair.insert, "insert", 0),
    ],
  });
  if (!projectionOutcome.ok) {
    return creationFailure(projectionOutcome.code, projectionOutcome.message, args.inputSignature);
  }
  const { projection } = projectionOutcome;
  const facts: readonly CreationSourceFact[] = [
    { role: "donor", index: 0, pairIndex: args.index, selection: args.pair.donor },
    { role: "insert", index: 0, pairIndex: args.index, selection: args.pair.insert },
  ];
  const parameters = buildCreationParameters({
    operation: "gateway-bp",
    mode: "bp",
    arity: 1,
    sources: facts,
    product: args.product,
    extras: {
      workflowOperation: "gateway-bp-lr",
      workflowMode: "bp-lr",
      workflowArity: args.arity,
      pairIndex: args.index,
    },
  });
  const creation: GatewayHistoryCreation = { label: GATEWAY_BP_HISTORY_LABEL, parameters };
  const provenance: readonly ProvenanceRecord[] = [
    compactProvenanceRecord({
      id: `gateway:provenance:gateway-bp:${String(args.index)}:${String(args.product.length)}`,
      operation: "gateway-bp",
      mode: "bp",
      arity: 1,
      sources: facts,
      productLength: args.product.length,
      stepIndex: args.index,
    }),
  ];
  const payload = buildPayload({
    product: args.product,
    productName: args.name,
    projection,
    creation,
    provenance,
  });
  const check = preflightPayload(payload, { product: args.product, name: args.name });
  if (!check.ok) return creationFailure(check.code, check.message, args.inputSignature);
  return {
    ok: true,
    document: {
      kind: "entry-clone",
      index: args.index,
      productName: args.name,
      length: args.product.length,
      label: GATEWAY_BP_HISTORY_LABEL,
      creation,
      payload,
      projection,
    },
  };
}

function planIntermediates(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "bp-lr" }>,
  run: GatewayPlanSuccess,
):
  | { readonly ok: true; readonly documents: readonly GatewayPlannedDocument[] }
  | GatewayCreationFailure {
  const documents: GatewayPlannedDocument[] = [];
  for (const [index, pair] of inputs.fragments.entries()) {
    const product = run.entryClones[index];
    if (product === undefined) {
      return creationFailure(
        "gateway.creation.invalid-plan",
        `The BP + LR plan is missing entry clone ${String(index + 1)}`,
        run.inputSignature,
      );
    }
    const name = run.entryCloneNames[index] ?? defaultEntryCloneName(pair);
    const planned = planOneIntermediate({
      pair,
      product,
      index,
      arity: inputs.fragments.length,
      name,
      inputSignature: run.inputSignature,
    });
    if (!planned.ok) return planned;
    documents.push(planned.document);
  }
  return { ok: true, documents };
}

function finalAnnotationSources(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "bp-lr" }>,
  run: GatewayPlanSuccess,
  intermediates: readonly GatewayPlannedDocument[],
): readonly GatewayAnnotationSource[] {
  return [
    annotationSource(inputs.destination, "destination", 0),
    ...intermediates.map((entryPlan, index) => {
      const product = run.entryClones[index];
      if (product === undefined) {
        throw new Error("entry clone plan is missing its product");
      }
      return productAnnotationSource({
        role: "entry",
        index,
        documentId: `gateway:entry-clone:${String(index)}`,
        documentName: entryPlan.productName,
        topology: product.topology,
        length: product.length,
        features: entryPlan.projection.features,
        primers: entryPlan.projection.primers,
        replacedSites: productResultSiteSpans(product),
      });
    }),
  ];
}

function finalSourceFacts(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "bp-lr" }>,
): readonly CreationSourceFact[] {
  return [
    { role: "destination", index: 0, selection: inputs.destination },
    ...inputs.fragments.flatMap((pair, index): readonly CreationSourceFact[] => [
      { role: "donor", index: 0, pairIndex: index, selection: pair.donor },
      { role: "insert", index: 0, pairIndex: index, selection: pair.insert },
    ]),
  ];
}

function finalProvenance(args: {
  readonly inputs: Extract<GatewayPlanInputs, { readonly mode: "bp-lr" }>;
  readonly run: GatewayPlanSuccess;
  readonly intermediates: readonly GatewayPlannedDocument[];
}): readonly ProvenanceRecord[] {
  return args.inputs.fragments.map((pair, index) => {
    const intermediate = args.intermediates[index];
    const entryProduct = args.run.entryClones[index];
    if (intermediate === undefined || entryProduct === undefined) {
      throw new Error("BP step provenance is missing its entry clone");
    }
    const stepFacts: readonly CreationSourceFact[] = [
      { role: "donor", index: 0, pairIndex: index, selection: pair.donor },
      { role: "insert", index: 0, pairIndex: index, selection: pair.insert },
    ];
    return compactProvenanceRecord({
      id: `gateway:provenance:gateway-bp-lr:bp:${String(index)}:${String(entryProduct.length)}`,
      operation: "gateway-bp",
      mode: "bp",
      arity: 1,
      sources: stepFacts,
      productLength: entryProduct.length,
      stepIndex: index,
      history: intermediate.creation,
    });
  });
}

function planFinalBpLrProduct(args: {
  readonly inputs: Extract<GatewayPlanInputs, { readonly mode: "bp-lr" }>;
  readonly run: GatewayPlanSuccess;
  readonly intermediates: readonly GatewayPlannedDocument[];
}): GatewayCreationPlanOutcome {
  const { inputs, run, intermediates } = args;
  const projectionOutcome = projectGatewayProductAnnotations({
    product: run.product,
    sources: finalAnnotationSources(inputs, run, intermediates),
  });
  if (!projectionOutcome.ok) {
    return creationFailure(projectionOutcome.code, projectionOutcome.message, run.inputSignature);
  }
  const { projection } = projectionOutcome;
  const finalFacts = finalSourceFacts(inputs);
  const arity = inputs.fragments.length;
  const finalParameters = buildCreationParameters({
    operation: "gateway-bp-lr",
    mode: "bp-lr",
    arity,
    sources: finalFacts,
    product: run.product,
    extras: {
      provenanceChildren: inputs.fragments.map((_pair, index) => ({
        index,
        label: GATEWAY_BP_HISTORY_LABEL,
      })),
    },
  });
  const finalCreation: GatewayHistoryCreation = {
    label: GATEWAY_LR_HISTORY_LABEL,
    parameters: finalParameters,
  };
  const finalPayload = buildPayload({
    product: run.product,
    productName: run.productName,
    projection,
    creation: finalCreation,
    provenance: finalProvenance({ inputs, run, intermediates }),
  });
  const finalCheck = preflightPayload(finalPayload, {
    product: run.product,
    name: run.productName,
  });
  if (!finalCheck.ok) {
    return creationFailure(finalCheck.code, finalCheck.message, run.inputSignature);
  }
  const productDocument: GatewayPlannedDocument = {
    kind: "expression-clone",
    index: arity,
    productName: run.productName,
    length: run.product.length,
    label: GATEWAY_LR_HISTORY_LABEL,
    creation: finalCreation,
    payload: finalPayload,
    projection,
  };
  return makePlanSuccess({ run, intermediateEntryClones: intermediates, productDocument });
}

function planBpLrCreation(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "bp-lr" }>,
  run: GatewayPlanSuccess,
): GatewayCreationPlanOutcome {
  const arity = inputs.fragments.length;
  if (arity < 1 || arity > 4) {
    return creationFailure(
      "gateway.model.arity",
      `Gateway BP + LR accepts 1 to 4 ordered fragment pairs, received ${String(arity)}`,
      run.inputSignature,
    );
  }
  if (run.entryClones.length !== arity) {
    return creationFailure(
      "gateway.creation.invalid-plan",
      `A ${String(arity)}-fragment BP + LR plan must carry ${String(arity)} entry clone product${arity === 1 ? "" : "s"}; received ${String(run.entryClones.length)}`,
      run.inputSignature,
    );
  }
  const intermediates = planIntermediates(inputs, run);
  if (!intermediates.ok) return intermediates;
  return planFinalBpLrProduct({ inputs, run, intermediates: intermediates.documents });
}

/**
 * Build ordered payloads, History parameters and preflighted create steps from
 * an already-successful Gateway plan. A plan from different inputs is refused
 * instead of being combined with mismatched sources.
 */
export function buildGatewayCreationPlan(
  inputs: GatewayPlanInputs,
  run: GatewayPlanSuccess,
): GatewayCreationPlanOutcome {
  if (run.inputSignature !== gatewayInputsSignature(inputs)) {
    return creationFailure(
      "gateway.creation.stale-plan",
      "The Gateway plan was computed from different sources, site declarations, order or arity; plan again before creating documents",
      run.inputSignature,
    );
  }
  if (run.command.mode !== inputs.mode) {
    return creationFailure(
      "gateway.creation.invalid-plan",
      `The Gateway plan command mode ${run.command.mode} does not match the ${inputs.mode} inputs`,
      run.inputSignature,
    );
  }
  switch (inputs.mode) {
    case "bp":
      return planBpCreation(inputs, run);
    case "lr":
      return planLrCreation(inputs, run);
    case "bp-lr":
      return planBpLrCreation(inputs, run);
  }
}

/* ------------------------------------------------------------------------- *
 * Ordered create steps, resume progress and cancellation
 * ------------------------------------------------------------------------- */

/** One document a successful create step created, with content identity. */
export interface GatewayCreatedStep {
  readonly index: number;
  readonly name: string;
  readonly documentId: string;
  /** Content identity of the step, so a changed step list cannot reuse an index. */
  readonly signature: string;
}

/** Partial create progress retained for one plan key. */
export interface GatewayCreateProgress {
  readonly planKey: string;
  readonly createdSteps: readonly GatewayCreatedStep[];
}

export interface GatewayCreateRunFailure {
  readonly ok: false;
  readonly createdSteps: readonly GatewayCreatedStep[];
  readonly failedStep: number;
  readonly failedName: string;
  readonly canResume: boolean;
  readonly cancelled: boolean;
  readonly message: string;
}

export type GatewayCreateRunResult =
  | { readonly ok: true; readonly createdSteps: readonly GatewayCreatedStep[] }
  | GatewayCreateRunFailure;

interface GatewayCreateRunOptions {
  readonly isCancelled?: () => boolean;
}

function gatewayStepSignature(step: GatewayCreateStep): string {
  return JSON.stringify(step.payload);
}

function orderedCreatedSteps(
  completed: ReadonlyMap<number, GatewayCreatedStep>,
): readonly GatewayCreatedStep[] {
  return [...completed.values()].sort((left, right) => left.index - right.index);
}

function isMatchingCreatedStep(
  steps: readonly GatewayCreateStep[],
  entry: GatewayCreatedStep,
): boolean {
  if (!Number.isInteger(entry.index) || entry.index < 0 || entry.index >= steps.length)
    return false;
  const step = steps[entry.index];
  if (step === undefined) return false;
  return entry.name === step.payload.name && entry.signature === gatewayStepSignature(step);
}

function retainedCreatedSteps(
  steps: readonly GatewayCreateStep[],
  alreadyCreated: readonly GatewayCreatedStep[],
): Map<number, GatewayCreatedStep> {
  const completed = new Map<number, GatewayCreatedStep>();
  for (const entry of alreadyCreated) {
    if (isMatchingCreatedStep(steps, entry)) completed.set(entry.index, entry);
  }
  return completed;
}

/** The message for a failed create response, preserving its own code and text. */
function createGatewayFailureMessage(
  response: Extract<DocumentCreateResponse, { readonly ok: false }> | null,
): string {
  return response === null
    ? "The document service did not respond"
    : `${response.code}: ${response.message}`;
}

function createPartialFailureMessage(args: {
  readonly failure: string;
  readonly createdSteps: readonly GatewayCreatedStep[];
  readonly remainingCount: number;
}): string {
  const listed = args.createdSteps.map((step) => `${step.name} (${step.documentId})`).join(", ");
  const remaining =
    args.remainingCount === 1 ? "1 document" : `${String(args.remainingCount)} documents`;
  return `${args.failure}. Already created and left open: ${listed}. Retry Create to create the remaining ${remaining} without recreating these documents.`;
}

function failedRunResult(args: {
  readonly steps: readonly GatewayCreateStep[];
  readonly completed: ReadonlyMap<number, GatewayCreatedStep>;
  readonly index: number;
  readonly step: GatewayCreateStep;
  readonly response: Extract<DocumentCreateResponse, { readonly ok: false }> | null;
}): GatewayCreateRunFailure {
  const createdSteps = orderedCreatedSteps(args.completed);
  const failure = createGatewayFailureMessage(args.response);
  const message =
    createdSteps.length === 0
      ? failure
      : createPartialFailureMessage({
          failure,
          createdSteps,
          remainingCount: args.steps.length - createdSteps.length,
        });
  return {
    ok: false,
    createdSteps,
    failedStep: args.index,
    failedName: args.step.payload.name,
    canResume: true,
    cancelled: false,
    message,
  };
}

function cancelledRunResult(
  completed: ReadonlyMap<number, GatewayCreatedStep>,
  index: number,
  step: GatewayCreateStep,
): GatewayCreateRunFailure {
  const createdSteps = orderedCreatedSteps(completed);
  const message =
    createdSteps.length === 0
      ? `Creation cancelled before ${JSON.stringify(step.payload.name)}; no documents were written.`
      : `Creation cancelled before ${JSON.stringify(step.payload.name)}; ${String(createdSteps.length)} earlier document${createdSteps.length === 1 ? "" : "s"} remain open and no further documents were written.`;
  return {
    ok: false,
    createdSteps,
    failedStep: index,
    failedName: step.payload.name,
    canResume: true,
    cancelled: true,
    message,
  };
}

/**
 * Run preflighted create steps in order, skipping documents already created
 * for the same plan and content signature. A failure stops at the first failed
 * step and records the document ids already open so a retry resumes without
 * duplicating intermediates. Cancellation is checked before every write and
 * writes nothing for the cancelled step.
 */
export async function runGatewayCreateSteps(
  steps: readonly GatewayCreateStep[],
  create: (
    payload: CreateDocumentPayload,
    summary: string,
  ) => Promise<DocumentCreateResponse | null>,
  alreadyCreated: readonly GatewayCreatedStep[] = [],
  options: GatewayCreateRunOptions = {},
): Promise<GatewayCreateRunResult> {
  const completed = retainedCreatedSteps(steps, alreadyCreated);
  for (let index = 0; index < steps.length; index += 1) {
    if (completed.has(index)) continue;
    const step = steps[index];
    if (step === undefined) continue;
    if (options.isCancelled?.() === true) return cancelledRunResult(completed, index, step);
    const response = await create(step.payload, step.summary);
    if (response === null || !response.ok) {
      return failedRunResult({ steps, completed, index, step, response });
    }
    completed.set(index, {
      index,
      name: step.payload.name,
      documentId: response.documentId,
      signature: gatewayStepSignature(step),
    });
  }
  return { ok: true, createdSteps: orderedCreatedSteps(completed) };
}

/** The partial progress that belongs to the current plan key. */
export function createdGatewayStepsForPlan(
  progress: GatewayCreateProgress | null,
  planKey: string | null,
): readonly GatewayCreatedStep[] {
  if (progress === null || planKey === null || progress.planKey !== planKey) return [];
  return progress.createdSteps;
}

/** Record completed steps after a failed run, or null when nothing exists. */
export function gatewayCreateProgressAfterFailure(args: {
  readonly planKey: string | null;
  readonly result: GatewayCreateRunFailure;
}): GatewayCreateProgress | null {
  if (args.planKey === null || args.result.createdSteps.length === 0) return null;
  return { planKey: args.planKey, createdSteps: args.result.createdSteps };
}
