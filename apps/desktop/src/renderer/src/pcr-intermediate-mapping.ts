/**
 * Pure source-to-prepared-amplicon mapping for Gibson PCR intermediates.
 *
 * A PCR design names an oriented product and the source footprint its primers
 * amplified. This module proves that product against the source molecule and
 * publishes the exact facts an intermediate document needs: oriented residues,
 * the origin-span footprint arcs, primer tails and footprints in amplicon
 * coordinates, and every source annotation with an occurrence-scoped identity.
 * It writes nothing and knows nothing about the wizard or document creation.
 *
 * Nothing is guessed. The template must occur exactly once inside the designed
 * residues, every primer's annealer must match its source footprint on the
 * strand it reads, and a supplied source footprint must agree with the derived
 * one. Any contradiction is a named refusal that carries the occurrence id,
 * so a caller can list the unsupported intermediate without blocking the final
 * assembly product.
 *
 * `annotation-remap` owns the clip/CDS policy. A reversed row is passed to it
 * with flipped input strands so its phase is measured from the prepared 5' end;
 * the placed features are flipped back into the prepared strand afterwards.
 */
import type { Feature } from "@slapgene/core";
import { reverseComplement } from "@slapgene/science";

import {
  modulo,
  remapGibsonFeatures,
  type GibsonFeatureRemap,
  type GibsonMappedArc,
} from "./annotation-remap";
import type { NamedRefusal, PlannedAmplicon } from "./assembly-wizard-model";

/** The source molecule as the mapper needs it; a core `MoleculeDocument` fits. */
export interface PcrMappingSource {
  readonly documentId: string;
  readonly name: string;
  readonly residues: string;
  readonly topology: "linear" | "circular";
  readonly features: readonly Feature[];
}

/**
 * One designed primer. `tail` and `siteExtension` are assembly-frame 5' bases;
 * `sequence` stays in the physical primer's own 5'->3' frame. Those frames
 * differ on a reversed row, so spans are derived from the amplicon and the
 * assembly-frame tails, never from the sequence's 5' prefix.
 *
 * `bindingStart`/`bindingEnd`, when supplied, are SOURCE coordinates of the
 * annealer. Callers that only hold part-relative footprints must omit them
 * rather than pass a different frame; the mapper derives the source span from
 * the proven footprint and refuses a conflicting pair by name.
 */
export interface PcrMappingPrimer {
  readonly name: string;
  readonly sequence: string;
  readonly bindingRegion: string;
  readonly tail: string;
  readonly siteExtension?: string | undefined;
  readonly bindingStart?: number | null;
  readonly bindingEnd?: number | null;
  readonly strand?: "+" | "-";
}

/** The PCR design facts carried by one occurrence of a source molecule. */
export interface PcrMappingDesign {
  readonly kind: "insert-pcr" | "inverse-pcr" | "whole-vector-pcr";
  /** The assembly orientation of the prepared amplicon. */
  readonly orientation: "+" | "-";
  readonly pair: { readonly forward: PcrMappingPrimer; readonly reverse: PcrMappingPrimer };
  readonly amplicon: PlannedAmplicon;
  /** The arc a vector PCR removes, when this is inverse PCR. */
  readonly removed?: { readonly start: number; readonly end: number } | null;
  /** The vector's opening position, when known. */
  readonly junction?: number | null;
}

export interface PcrMappingRequest {
  readonly source: PcrMappingSource;
  readonly design: PcrMappingDesign;
  /** Stable occurrence key, so a document used twice stays two identities. */
  readonly occurrenceId: string;
  /** Display name of the prepared amplicon, used in refusal sentences. */
  readonly name: string;
}

/** One amplicon-coordinate half-open window. */
export interface PcrAmpliconSpan {
  readonly start: number;
  readonly end: number;
}

/** One primer's exact footprint and 5' bases on the prepared amplicon. */
export interface PcrPreparedPrimer {
  readonly side: "forward" | "reverse";
  readonly name: string;
  readonly sequence: string;
  readonly bindingRegion: string;
  readonly tail: string;
  readonly siteExtension: string;
  /** Which strand of the prepared product this primer's annealer matches. */
  readonly strand: "+" | "-";
  readonly position: "leading" | "trailing";
  readonly tailSpan: PcrAmpliconSpan;
  readonly siteExtensionSpan: PcrAmpliconSpan;
  readonly footprintSpan: PcrAmpliconSpan;
  readonly sourceBinding: {
    readonly start: number;
    readonly end: number;
    readonly wraps: boolean;
    readonly strand: "+" | "-";
  };
}

/** The source footprint and its exact arcs in prepared-product order. */
export interface PcrOriginFootprint {
  readonly start: number;
  readonly end: number;
  readonly sourceLength: number;
  readonly wraps: boolean;
  readonly length: number;
  /** Amplicon bases before the first source base (the leading assembly tail). */
  readonly templateOffset: number;
  readonly arcs: readonly GibsonMappedArc[];
}

/** The full mapping of one PCR design onto its prepared amplicon. */
export interface PcrAmpliconMapping {
  readonly occurrenceId: string;
  readonly name: string;
  readonly kind: PcrMappingDesign["kind"];
  readonly orientation: "+" | "-";
  readonly sourceDocumentId: string;
  readonly sourceName: string;
  readonly sourceTopology: "linear" | "circular";
  readonly residues: string;
  readonly length: number;
  readonly footprint: PcrOriginFootprint;
  readonly primers: readonly PcrPreparedPrimer[];
  readonly annotations: Extract<GibsonFeatureRemap, { readonly ok: true }>;
  readonly removed: { readonly start: number; readonly end: number } | null;
  readonly junction: number | null;
}

/** A refusal names the occurrence it belongs to. */
export interface PcrMappingRefusal extends NamedRefusal {
  readonly occurrenceId: string;
  readonly name: string;
}

export type PcrMappingOutcome =
  | { readonly ok: true; readonly mapping: PcrAmpliconMapping }
  | PcrMappingRefusal;

function refuse(request: PcrMappingRequest, code: string, message: string): PcrMappingRefusal {
  return { ok: false, code, message, occurrenceId: request.occurrenceId, name: request.name };
}

function same(a: string, b: string): boolean {
  return a.toUpperCase() === b.toUpperCase();
}

function flipStrand(strand: Feature["strand"]): Feature["strand"] {
  return strand === "forward" ? "reverse" : "forward";
}

/** The PCR intermediate's own feature-id namespace, distinct from the product's. */
function pcrFeatureId(id: string): string {
  return id.startsWith("gibson:") ? `pcr:${id.slice("gibson:".length)}` : id;
}

/**
 * Read `length` forward-source bases from `start`, wrapping a circular source.
 * A linear source has no wrap, so an overrun is null rather than clamped.
 */
function sourceBases(
  residues: string,
  topology: "linear" | "circular",
  start: number,
  length: number,
): string | null {
  if (length < 0) return null;
  if (topology === "linear") {
    if (start < 0 || start + length > residues.length) return null;
    return residues.slice(start, start + length);
  }
  let out = "";
  for (let index = 0; index < length; index += 1) {
    out += residues[modulo(start + index, residues.length)];
  }
  return out;
}

/** The one index of `needle`, or null when absent or present more than once. */
function uniqueIndex(haystack: string, needle: string): number | null {
  if (needle.length === 0) return null;
  const first = haystack.indexOf(needle);
  if (first < 0) return null;
  return haystack.indexOf(needle, first + 1) < 0 ? first : null;
}

interface SourceFootprint {
  readonly start: number;
  readonly end: number;
  readonly wraps: boolean;
  readonly length: number;
}

/**
 * Resolve `start`/`end` into one forward-source arc list. Both encodings of a
 * wrap are accepted: the designed `end <= start` and the edited
 * `end > sourceLength` form; a conflicting `wraps` flag cannot make an invalid
 * span valid.
 */
// eslint-disable-next-line complexity -- R2: pure mapping proves exact oriented residues, wrapped spans, primer footprints and feature/CDS phase in one authority
function footprintOf(request: PcrMappingRequest): SourceFootprint | PcrMappingRefusal {
  const { source, design } = request;
  const size = source.residues.length;
  const amplicon = design.amplicon;
  const start = amplicon.start;
  const rawEnd = amplicon.end;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(rawEnd) ||
    start < 0 ||
    start >= size ||
    rawEnd < 0 ||
    rawEnd > size * 2
  ) {
    return refuse(
      request,
      "pcr-mapping.source-span",
      `The amplicon names source coordinates ${String(start)}..${String(rawEnd)} outside the ${String(size)} bp source`,
    );
  }
  const wraps = amplicon.wraps === true || start >= rawEnd || rawEnd > size;
  if (wraps && source.topology !== "circular") {
    return refuse(
      request,
      "pcr-mapping.source-topology",
      `The amplicon crosses the source origin, but ${JSON.stringify(source.name)} is linear, so it has no second arc`,
    );
  }
  const end = rawEnd > size ? rawEnd - size : rawEnd;
  if (end < 0 || end > size) {
    return refuse(
      request,
      "pcr-mapping.source-span",
      `The amplicon's wrapped end ${String(rawEnd)} does not name a base of the ${String(size)} bp source`,
    );
  }
  const length = wraps ? size - start + end : end - start;
  if (length <= 0 || length > size) {
    return refuse(
      request,
      "pcr-mapping.source-span",
      `The source footprint ${String(start)}..${String(end)} does not name a non-empty arc of the ${String(size)} bp source`,
    );
  }
  if (amplicon.sourceLength !== length) {
    return refuse(
      request,
      "pcr-mapping.source-length",
      `The amplicon says its source region is ${String(amplicon.sourceLength)} bp, but its footprint holds ${String(length)} bp`,
    );
  }
  return { start, end, wraps, length };
}

/** The source span covered by an annealer anchored at a footprint edge. */
function edgeBinding(
  size: number,
  edge: number,
  length: number,
  side: "low" | "high",
): { readonly start: number; readonly end: number; readonly wraps: boolean } {
  if (side === "low") {
    const finish = edge + length;
    return {
      start: modulo(edge, size),
      end: finish > size ? finish - size : finish,
      wraps: finish > size,
    };
  }
  const begin = edge - length;
  return { start: modulo(begin, size), end: edge, wraps: begin < 0 };
}

/**
 * Normalize a half-open source end for comparison. A value at `size` is the
 * boundary after the last base, the encoding the planner publishes for a
 * footprint ending at the molecule's end; `modulo(size, size)` would wrongly
 * turn it into 0. Only ends strictly past `size` are wrapped encodings.
 */
function normalizedSourceEnd(end: number, size: number): number {
  return end === size ? size : modulo(end, size);
}

/**
 * Verify the designer's optional source footprint. A mismatched pair is a
 * contradiction between two authorities, not something to average or clamp.
 */
function bindingAgrees(
  request: PcrMappingRequest,
  primer: PcrMappingPrimer,
  derived: { readonly start: number; readonly end: number },
  side: "forward" | "reverse",
): PcrMappingRefusal | null {
  const { bindingStart, bindingEnd } = primer;
  if (bindingStart == null && bindingEnd == null) return null;
  if (
    !Number.isInteger(bindingStart) ||
    !Number.isInteger(bindingEnd) ||
    bindingStart == null ||
    bindingEnd == null
  ) {
    return refuse(
      request,
      "pcr-mapping.primer-source-binding",
      `The ${side} primer ${JSON.stringify(primer.name)} names a partial source footprint`,
    );
  }
  const size = request.source.residues.length;
  if (
    modulo(bindingStart, size) !== derived.start ||
    normalizedSourceEnd(bindingEnd, size) !== normalizedSourceEnd(derived.end, size)
  ) {
    return refuse(
      request,
      "pcr-mapping.primer-source-binding",
      `The ${side} primer ${JSON.stringify(primer.name)} claims source ${String(bindingStart)}..${String(bindingEnd)}, but the proven footprint puts it at ${String(derived.start)}..${String(derived.end)}`,
    );
  }
  return null;
}

interface ProvenPrimers {
  readonly leading: PcrPreparedPrimer;
  readonly trailing: PcrPreparedPrimer;
}

/**
 * Prove both primers from the oriented template and the assembly-frame tails.
 * The physical forward primer reads the top strand; the physical reverse reads
 * the bottom one. Reversing the row swaps which of them leads the prepared
 * product but not which strand each annealer matches.
 */
// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- R2: branch count mirrors documented preparation facts, not incidental nesting
function provePrimers(
  request: PcrMappingRequest,
  footprint: SourceFootprint,
  template: string,
  leadingBases: string,
  trailingBases: string,
): ProvenPrimers | PcrMappingRefusal {
  const { design, source } = request;
  const { pair } = design;
  const size = source.residues.length;
  const reversed = design.orientation === "-";
  const leading = reversed ? pair.reverse : pair.forward;
  const trailing = reversed ? pair.forward : pair.reverse;

  for (const primer of [pair.forward, pair.reverse]) {
    if (
      !same(
        primer.sequence.slice(primer.sequence.length - primer.bindingRegion.length),
        primer.bindingRegion,
      )
    ) {
      return refuse(
        request,
        "pcr-mapping.primer-sequence",
        `The primer ${JSON.stringify(primer.name)} does not end with its own annealing region, so its footprint on the amplicon cannot be proven`,
      );
    }
    if (primer.bindingRegion.length === 0) {
      return refuse(
        request,
        "pcr-mapping.primer-binding",
        `The primer ${JSON.stringify(primer.name)} has no annealing region; none is guessed`,
      );
    }
  }

  const forwardBinding = edgeBinding(
    size,
    footprint.start,
    pair.forward.bindingRegion.length,
    "low",
  );
  const reverseBinding = edgeBinding(
    size,
    footprint.end,
    pair.reverse.bindingRegion.length,
    "high",
  );
  const bindings = {
    forward: forwardBinding,
    reverse: reverseBinding,
  };
  for (const side of ["forward", "reverse"] as const) {
    const primer = pair[side];
    const disagreement = bindingAgrees(request, primer, bindings[side], side);
    if (disagreement !== null) return disagreement;
    const bases = sourceBases(
      source.residues,
      source.topology,
      bindings[side].start,
      primer.bindingRegion.length,
    );
    // The forward primer reads the top strand; the reverse reads the bottom one.
    const annealed = side === "forward" ? bases : bases === null ? null : reverseComplement(bases);
    if (annealed === null || !same(annealed, primer.bindingRegion)) {
      return refuse(
        request,
        "pcr-mapping.primer-binding",
        `The ${side} primer ${JSON.stringify(primer.name)} is not the annealer of the proven source footprint ${String(bindings[side].start)}..${String(bindings[side].end)}`,
      );
    }
  }

  // The assembly-frame forward extension always leads the prepared product and
  // the reverse one always closes it, whichever way the row is oriented. On a
  // reversed row the physical primer carrying each extension is the opposite
  // side, so the physical tail fields swap with the assembly-frame ones.
  const assemblyForward = {
    tail: pair.forward.tail,
    siteExtension: pair.forward.siteExtension ?? "",
  };
  const assemblyReverse = {
    tail: pair.reverse.tail,
    siteExtension: pair.reverse.siteExtension ?? "",
  };
  const forwardExtension = `${assemblyForward.tail}${assemblyForward.siteExtension}`;
  const reverseExtension = `${assemblyReverse.tail}${assemblyReverse.siteExtension}`;
  if (!same(leadingBases, forwardExtension)) {
    return refuse(
      request,
      "pcr-mapping.tail-mismatch",
      `The leading ${String(leadingBases.length)} bases of the amplicon are not the assembly-frame forward 5' extension`,
    );
  }
  if (!same(trailingBases, reverseComplement(reverseExtension))) {
    return refuse(
      request,
      "pcr-mapping.tail-mismatch",
      `The closing ${String(trailingBases.length)} bases of the amplicon are not the reverse complement of the assembly-frame reverse 5' extension`,
    );
  }
  if (!same(template.slice(0, leading.bindingRegion.length), leading.bindingRegion)) {
    return refuse(
      request,
      "pcr-mapping.primer-binding",
      `The leading primer ${JSON.stringify(leading.name)} does not match the first bases of the oriented template`,
    );
  }
  const closingTemplate = template.slice(template.length - trailing.bindingRegion.length);
  if (!same(reverseComplement(closingTemplate), trailing.bindingRegion)) {
    return refuse(
      request,
      "pcr-mapping.primer-binding",
      `The closing primer ${JSON.stringify(trailing.name)} does not match the last bases of the oriented template`,
    );
  }

  const length = design.amplicon.residues.length;
  const prepared = (side: "forward" | "reverse"): PcrPreparedPrimer | PcrMappingRefusal => {
    const primer = pair[side];
    const isLeading = side === (reversed ? "reverse" : "forward");
    const physical =
      side === (reversed ? "reverse" : "forward") ? assemblyForward : assemblyReverse;
    const extensionLength = physical.tail.length + physical.siteExtension.length;
    if (
      !same(`${physical.tail}${physical.siteExtension}${primer.bindingRegion}`, primer.sequence)
    ) {
      return refuse(
        request,
        "pcr-mapping.primer-sequence",
        `The ${side} primer ${JSON.stringify(primer.name)} does not equal its physical 5' extension plus its annealer`,
      );
    }
    const binding = bindings[side];
    const sourceStrand: "+" | "-" = side === "forward" ? "+" : "-";
    const common = {
      side,
      name: primer.name,
      sequence: primer.sequence,
      bindingRegion: primer.bindingRegion,
      tail: physical.tail,
      siteExtension: physical.siteExtension,
      sourceBinding: { ...binding, strand: sourceStrand },
    };
    if (isLeading) {
      return {
        ...common,
        strand: "+",
        position: "leading",
        tailSpan: { start: 0, end: physical.tail.length },
        siteExtensionSpan: { start: physical.tail.length, end: extensionLength },
        footprintSpan: {
          start: extensionLength,
          end: extensionLength + primer.bindingRegion.length,
        },
      };
    }
    return {
      ...common,
      strand: "-",
      position: "trailing",
      tailSpan: { start: length - physical.tail.length, end: length },
      siteExtensionSpan: { start: length - extensionLength, end: length - physical.tail.length },
      footprintSpan: {
        start: length - extensionLength - primer.bindingRegion.length,
        end: length - extensionLength,
      },
    };
  };
  const leadingPrepared = prepared(reversed ? "reverse" : "forward");
  if ("ok" in leadingPrepared) return leadingPrepared;
  const trailingPrepared = prepared(reversed ? "forward" : "reverse");
  if ("ok" in trailingPrepared) return trailingPrepared;
  return { leading: leadingPrepared, trailing: trailingPrepared };
}

/**
 * Map one PCR design onto its prepared amplicon, or name the reason it cannot
 * be mapped. Independent of creation, React and document persistence.
 */
// eslint-disable-next-line complexity -- R2: pure mapping proves exact oriented residues, wrapped spans, primer footprints and feature/CDS phase in one authority
export function mapPcrIntermediate(request: PcrMappingRequest): PcrMappingOutcome {
  const { source, design } = request;
  const amplicon = design.amplicon;
  if (
    !Number.isInteger(amplicon.length) ||
    amplicon.length !== amplicon.residues.length ||
    amplicon.length === 0
  ) {
    return refuse(
      request,
      "pcr-mapping.amplicon-length",
      `The amplicon is described as ${String(amplicon.length)} bp but carries ${String(amplicon.residues.length)} residues`,
    );
  }
  if (source.residues.length === 0) {
    return refuse(
      request,
      "pcr-mapping.source-length",
      `The source ${JSON.stringify(source.name)} has no residues to amplify`,
    );
  }

  const footprint = footprintOf(request);
  if ("ok" in footprint) return footprint;

  const forwardBases = sourceBases(
    source.residues,
    source.topology,
    footprint.start,
    footprint.length,
  );
  if (forwardBases === null) {
    return refuse(
      request,
      "pcr-mapping.source-span",
      `The source footprint cannot be read from ${JSON.stringify(source.name)}`,
    );
  }
  const orientedBases = design.orientation === "+" ? forwardBases : reverseComplement(forwardBases);
  const templateIndex = uniqueIndex(amplicon.residues.toUpperCase(), orientedBases.toUpperCase());
  if (templateIndex === null) {
    return refuse(
      request,
      "pcr-mapping.template-not-found",
      `The designed residues do not contain the proven ${String(orientedBases.length)} bp template exactly once, so no source span can be placed`,
    );
  }
  const leadingBases = amplicon.residues.slice(0, templateIndex);
  const trailingBases = amplicon.residues.slice(templateIndex + orientedBases.length);
  const primers = provePrimers(request, footprint, orientedBases, leadingBases, trailingBases);
  if ("ok" in primers) return primers;

  const reversed = design.orientation === "-";
  const arcsInSource = footprint.wraps
    ? [
        { start: footprint.start, end: source.residues.length },
        { start: 0, end: footprint.end },
      ]
    : [{ start: footprint.start, end: footprint.end }];
  const arcsInProduct = reversed ? [...arcsInSource].reverse() : arcsInSource;
  let cursor = leadingBases.length;
  const arcs: GibsonMappedArc[] = arcsInProduct.map((arc) => {
    const mapped = {
      sourceStart: arc.start,
      sourceEnd: arc.end,
      productStart: cursor,
      reversed,
    };
    cursor += arc.end - arc.start;
    return mapped;
  });
  if (cursor !== leadingBases.length + footprint.length) {
    return refuse(
      request,
      "pcr-mapping.source-span",
      `The source arcs cover ${String(cursor - leadingBases.length)} bp, but the proven template holds ${String(footprint.length)} bp`,
    );
  }

  // The shared remap measures a CDS phase from the feature's own 5' end. A
  // reversed product puts that end at the high source coordinate, so the input
  // strand is flipped for the measurement and the placed strand is flipped back
  // into the prepared product's frame.
  const inputFeatures = reversed
    ? source.features.map((entry) => ({ ...entry, strand: flipStrand(entry.strand) }))
    : source.features;
  const role = design.kind === "insert-pcr" ? "insert" : "vector";
  const remap = remapGibsonFeatures(
    [
      {
        kind: "mapped",
        role,
        partName: request.name,
        occurrenceId: request.occurrenceId,
        documentId: source.documentId,
        features: inputFeatures,
        productStart: 0,
        windowLength: amplicon.residues.length,
        productLength: amplicon.residues.length,
        sourceLength: source.residues.length,
        reversed,
        arcs,
      },
    ],
    amplicon.residues.length,
    "linear",
  );
  if (!remap.ok) return refuse(request, remap.code, remap.message);

  const annotations: Extract<GibsonFeatureRemap, { readonly ok: true }> = {
    ok: true,
    features: remap.features.map((entry) => ({
      ...entry,
      id: pcrFeatureId(entry.id),
      strand: reversed ? flipStrand(entry.strand) : entry.strand,
    })),
    excluded: remap.excluded,
    partial: remap.partial,
    clipped: remap.clipped.map((entry) => ({
      ...entry,
      productFeatureId: pcrFeatureId(entry.productFeatureId),
    })),
    identities: remap.identities.map((entry) => ({
      ...entry,
      productFeatureId: pcrFeatureId(entry.productFeatureId),
    })),
    cdsFlags: remap.cdsFlags.map((entry) => ({
      ...entry,
      productFeatureId: pcrFeatureId(entry.productFeatureId),
    })),
  };

  return {
    ok: true,
    mapping: {
      occurrenceId: request.occurrenceId,
      name: request.name,
      kind: design.kind,
      orientation: design.orientation,
      sourceDocumentId: source.documentId,
      sourceName: source.name,
      sourceTopology: source.topology,
      residues: amplicon.residues,
      length: amplicon.residues.length,
      footprint: {
        start: footprint.start,
        end: footprint.end,
        sourceLength: source.residues.length,
        wraps: footprint.wraps,
        length: footprint.length,
        templateOffset: leadingBases.length,
        arcs,
      },
      primers: [primers.leading, primers.trailing],
      annotations,
      removed: design.removed ?? null,
      junction: design.junction ?? null,
    },
  };
}
