/**
 * The OVE window projection and display text for the hybridization preview.
 *
 * C1's plan already did the geometry: a contiguous window of the template, the
 * primer split into its nonannealing 5' extension and its annealed 3' region,
 * and every intersecting feature clipped to window-local bases. This module
 * only turns that plan into the two things the renderer needs, both pure and
 * testable without a canvas:
 *
 *  - a throwaway linear `MoleculeDocument` for `projectDocument`, carrying the
 *    window residues, one synthetic primer at the local footprint and one
 *    feature per clipped annotation, with touching pieces merged and disjoint
 *    pieces kept as a joined location;
 *  - the text: the window ruler caption, the primer's hover details, the
 *    accessible name and the named notice for every non-drawing state.
 *
 * Local coordinates are window bases. Document coordinates appear only in text
 * that names them as document bases, so a row number is never read as a
 * molecule coordinate. The open document is never mutated: its features,
 * primers, revision and metadata are not copied into the throwaway window.
 */
import type { Feature, MoleculeDocument, Primer } from "@slapgene/core";
import {
  resolvePrimerBinding,
  type PrimerBindingContext,
  type PrimerBindingHealing,
} from "@slapgene/ove-adapter/primer-binding";
import { findSites } from "@slapgene/science";

import { DEFAULT_ENZYME_SELECTION, ENZYME_CATALOG } from "../../enzyme-model";
import {
  windowDocumentBase,
  type PrimerHybridizationPreviewFeature,
  type PrimerHybridizationPreviewPlan,
  type PrimerHybridizationPreviewSite,
  type PrimerHybridizationPreviewWindow,
  type PrimerHybridizationPreviewWindowState,
} from "../../primer-preview-model";

/** The id of the synthetic primer drawn in the window; never persisted. */
export const HYBRIDIZATION_PREVIEW_PRIMER_ID = "primer:hybridization-preview-candidate";

/** The throwaway window document's identity; never persisted. */
const HYBRIDIZATION_PREVIEW_DOCUMENT_ID = "primer-hybridization-preview-window";

/**
 * The enzyme set the window annotations use: the map's own default selection,
 * so the preview names the sites a user already sees on the main map instead of
 * a second, preview-only choice. The whole-document enzyme layers stay off.
 */
const WINDOW_ENZYMES = ENZYME_CATALOG.filter((enzyme) =>
  DEFAULT_ENZYME_SELECTION.includes(enzyme.name),
);

/** One restriction site found in the window residues. */
export interface PrimerHybridizationPreviewEnzyme {
  /** Stable per site: enzyme, strand and window offset, never re-minted. */
  readonly id: string;
  readonly enzyme: string;
  readonly recognitionSequence: string;
  readonly strand: 1 | -1;
  /** 0-based inclusive start of the recognition sequence, in window bases. */
  readonly start: number;
  /** Exclusive end of the recognition sequence, in window bases. */
  readonly end: number;
  /** 1-based inclusive window-base label, for example `5–10`. */
  readonly label: string;
  /** Hover text naming the enzyme, its strand and its window location. */
  readonly title: string;
}

/** A named state or limitation the renderer shows instead of drawing. */
export interface PrimerHybridizationPreviewNotice {
  readonly code: string;
  readonly title: string;
  readonly detail: string;
}

interface FeatureGroup {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly strand: Feature["strand"];
  readonly segments: { start: number; end: number }[];
}

/**
 * Group the plan's clipped spans per feature and merge spans that are adjacent
 * in window coordinates.
 *
 * A circular-wrap feature arrives as two local pieces that touch; inside a
 * linear window that is one contiguous annotation, so drawing two boxes would
 * invent a join. Disjoint pieces stay separate segments and become a joined
 * location.
 */
function featureGroups(
  spans: readonly PrimerHybridizationPreviewFeature[],
): readonly FeatureGroup[] {
  const groups = new Map<string, FeatureGroup>();
  for (const span of spans) {
    const group = groups.get(span.id) ?? {
      id: span.id,
      name: span.name,
      type: span.type,
      strand: span.strand,
      segments: [],
    };
    const last = group.segments[group.segments.length - 1];
    if (last !== undefined && last.end === span.start) {
      last.end = span.end;
    } else {
      group.segments.push({ start: span.start, end: span.end });
    }
    groups.set(span.id, group);
  }
  return [...groups.values()];
}

/** One core feature from a group, at window-local single/joined segments. */
function windowFeature(group: FeatureGroup): Feature {
  const location: Feature["location"] =
    group.segments.length === 1
      ? { kind: "single", segments: group.segments }
      : { kind: "joined", segments: group.segments };
  return {
    id: group.id,
    name: group.name,
    type: group.type,
    strand: group.strand,
    location,
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

/**
 * One core primer whose stored binding is the window-local footprint.
 *
 * `sequence` is normally the full oligo, 5' to 3' in primer orientation, and the
 * stored `snapgene.bindingSite` is only the annealed span: the adapter's
 * resolver verifies it against the primer's 3' suffix or, for a 5'-anchored
 * analysis, its 5' prefix, so the nonannealing extension is projected as a tail
 * rather than as annealing bases.
 *
 * When `showExtensionTail` is false the annotation carries only the annealed
 * region. The unpaired extension has no template coordinate, and OVE's row
 * renderer clamps a tail box over the template bases/footprint when the
 * footprint sits at the window edge (the binding inspector's designed primers
 * at the planned-template ends). The extension stays published in
 * `site.primer` for the split legend, facts and hover detail instead of being
 * painted onto template bases it does not occupy. `boundStrand` follows the
 * SnapGene convention, `"0"` for the top strand and `"1"` for the bottom.
 */
function windowPrimer(
  site: PrimerHybridizationPreviewSite,
  color: string | null,
  primerName: string,
  showExtensionTail: boolean,
): Primer {
  const footprint = site.localFootprint;
  return {
    id: HYBRIDIZATION_PREVIEW_PRIMER_ID,
    name: primerName,
    sequence: showExtensionTail ? site.primer.fullSequence : site.primer.annealing.sequence,
    notes: "",
    color,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {
      snapgene: {
        bindingSite: {
          location: `${String(footprint.start)}-${String(footprint.end - 1)}`,
          boundStrand: site.primer.strand === 1 ? "0" : "1",
        },
      },
    },
  };
}

/** A primer's user-facing name: its label plus the id that names it in data. */
function primerLabel(primer: Primer): string {
  const name = primer.name.trim();
  return name === "" || name === primer.id ? primer.id : `${name} (${primer.id})`;
}

/** A half-open range in document coordinates. */
interface DocumentRange {
  readonly start: number;
  readonly end: number;
}

/** The window's document ranges; two ranges when it crosses the origin. */
function windowDocumentRanges(window: PrimerHybridizationPreviewWindow): readonly DocumentRange[] {
  const end = window.start + window.length;
  if (window.topology === "linear" || end <= window.documentLength) {
    return [{ start: window.start, end }];
  }
  return [
    { start: window.start, end: window.documentLength },
    { start: 0, end: end - window.documentLength },
  ];
}

/** The window-local position of a document start, in the window's own space. */
function windowLocalStart(window: PrimerHybridizationPreviewWindow, documentStart: number): number {
  if (window.topology === "linear") return documentStart - window.start;
  const length = window.documentLength;
  return (((documentStart - window.start) % length) + length) % length;
}

/** The neighbours to draw, and one named diagnostic per neighbour not drawn. */
interface NeighbourProjection {
  readonly primers: readonly Primer[];
  readonly notices: readonly PrimerHybridizationPreviewNotice[];
}

/** One neighbour's placement, a named reason not to draw it, or nothing to show. */
type NeighbourPlacement =
  | {
      readonly kind: "draw";
      readonly start: number;
      readonly length: number;
      readonly strand: "forward" | "reverse";
      /** Names the stale record the resolution replaced, when it healed. */
      readonly notice: PrimerHybridizationPreviewNotice | null;
    }
  | { readonly kind: "notice"; readonly notice: PrimerHybridizationPreviewNotice }
  | { readonly kind: "outside" };

function clippedNotice(
  primer: Primer,
  start: number,
  end: number,
): PrimerHybridizationPreviewNotice {
  return {
    code: "preview.neighbour-clipped",
    title: "Neighbour primer not drawn",
    detail:
      `${primerLabel(primer)} binds document bases ${String(start + 1)}–${String(end)} and ` +
      "only part of that span lies in this window, so no shortened primer arc is drawn.",
  };
}

function healedNotice(
  primer: Primer,
  healing: PrimerBindingHealing,
): PrimerHybridizationPreviewNotice {
  return {
    code: "preview.neighbour-healed",
    title: "Neighbour primer healed",
    detail:
      `${primerLabel(primer)} was stored at ${healing.path} ${healing.storedLabel}, but its ` +
      `exact sequence occurs ${String(healing.matchCount)} ` +
      `${healing.matchCount === 1 ? "time" : "times"}; it is drawn at the resolved span ` +
      `${healing.derivedLabel}.`,
  };
}

/**
 * Resolve one neighbour and place it in the window, or name why it is absent.
 *
 * The adapter's resolver is the only read authority: a stored span is verified
 * against the document and healed or refused, never trusted as written.
 */
function neighbourPlacement(
  primer: Primer,
  context: PrimerBindingContext,
  window: PrimerHybridizationPreviewWindow,
  ranges: readonly DocumentRange[],
): NeighbourPlacement {
  const resolution = resolvePrimerBinding(primer, context);
  if (!resolution.ok) {
    return {
      kind: "notice",
      notice: {
        code: resolution.code,
        title: "Neighbour primer not drawn",
        detail: resolution.message,
      },
    };
  }
  const binding = resolution.binding;
  const length = binding.end - binding.start;
  if (length <= 0) return { kind: "outside" };
  const intersects = ranges.some((range) => binding.start < range.end && binding.end > range.start);
  if (!intersects) return { kind: "outside" };
  const start = windowLocalStart(window, binding.start);
  if (start < 0 || start + length > window.length) {
    return { kind: "notice", notice: clippedNotice(primer, binding.start, binding.end) };
  }
  return {
    kind: "draw",
    start,
    length,
    strand: binding.strand,
    notice: resolution.healed === null ? null : healedNotice(primer, resolution.healed),
  };
}

/** One neighbour whose stored binding was replaced by its window-local span. */
function windowNeighbourPrimer(
  primer: Primer,
  placement: Extract<NeighbourPlacement, { kind: "draw" }>,
): Primer {
  const metadata = primer.metadata as { readonly snapgene?: Record<string, unknown> };
  return {
    ...primer,
    metadata: {
      ...primer.metadata,
      snapgene: {
        ...metadata.snapgene,
        bindingSite: {
          location: `${String(placement.start)}-${String(placement.start + placement.length - 1)}`,
          boundStrand: placement.strand === "reverse" ? "1" : "0",
        },
      },
    },
  };
}

/**
 * Neighbour labels that stay distinct from the candidate and from each other.
 *
 * OVE draws one external label per primer and takes it from the primer's name
 * alone, so two records with the same name would produce two identical labels and
 * the candidate would be indistinguishable from its neighbour. The candidate's
 * name is reserved as typed; a neighbour that would repeat it, or repeat an
 * earlier neighbour, gains its id in the label. A name that is already unique is
 * left byte-for-byte unchanged, so the common case reads exactly as stored.
 */
function labelledNeighbours(primers: readonly Primer[], candidateName: string): readonly Primer[] {
  const taken = new Set<string>([candidateName.trim()]);
  return primers.map((primer) => {
    const name = primer.name.trim();
    if (name === "" || !taken.has(name)) {
      taken.add(name);
      return primer;
    }
    const labelled = `${name} (${primer.id})`;
    taken.add(labelled);
    return { ...primer, name: labelled };
  });
}

/**
 * The document's other primers, resolved by the adapter's one read authority.
 *
 * A stored `snapgene.bindingSite` is never trusted on its own: an edit shifts
 * features without touching the record, so `resolvePrimerBinding` verifies it
 * and heals or refuses. A refusal is reported by its own code and names the
 * primer, so the canvas never silently hides one. A healed binding is drawn at
 * its resolved span and names the stale record it replaced. A binding that only
 * clips the window edge is reported rather than drawn as a shortened, false
 * arc. Notices stay in document primer order, so the same document always
 * produces the same list.
 */
function existingWindowPrimers(
  document: MoleculeDocument,
  window: PrimerHybridizationPreviewWindow,
  excludePrimerId: string | null,
): NeighbourProjection {
  const context: PrimerBindingContext = {
    residues: document.residues,
    topology: document.topology,
    strandedness: document.strandedness,
  };
  const ranges = windowDocumentRanges(window);
  const primers: Primer[] = [];
  const notices: PrimerHybridizationPreviewNotice[] = [];
  for (const primer of document.primers) {
    if (primer.id === excludePrimerId) continue;
    const placement = neighbourPlacement(primer, context, window, ranges);
    if (placement.kind === "outside") continue;
    if (placement.kind === "notice") {
      notices.push(placement.notice);
      continue;
    }
    if (placement.notice !== null) notices.push(placement.notice);
    primers.push(windowNeighbourPrimer(primer, placement));
  }
  return { primers, notices };
}

/** The throwaway window document plus every neighbour diagnostic it carries. */
export interface PrimerHybridizationPreviewWindowProjection {
  readonly document: MoleculeDocument;
  readonly notices: readonly PrimerHybridizationPreviewNotice[];
}

/** Presentation choices for the synthetic window primer annotation. */
interface PrimerHybridizationPreviewWindowOptions {
  /**
   * Whether the unpaired extension is drawn as an OVE primer tail (default
   * true, the Add/Edit dialog's tied-to-template schematic). The binding
   * inspector sets false: the extension has no template coordinate and OVE
   * clamps the tail box over the footprint at the window edge.
   */
  readonly showExtensionTail?: boolean;
}

/**
 * Build the throwaway linear document the renderer projects.
 *
 * The window is always linear even when the template is circular: the plan has
 * already normalised a wrapped footprint into one contiguous run of bases. A
 * plan that says the footprint cannot be drawn keeps its features but carries
 * no primer, because a primer arc would claim an annealing position the plan
 * refused. Neighbours are resolved against the real document first, so the
 * returned notices name every neighbour the window could not draw.
 */
export function previewHybridizationWindow(
  state: PrimerHybridizationPreviewWindowState,
  color: string | null,
  primerName: string,
  document?: MoleculeDocument | null,
  excludePrimerId?: string | null,
  options: PrimerHybridizationPreviewWindowOptions = {},
): PrimerHybridizationPreviewWindowProjection {
  const window = state.window;
  const showExtensionTail = options.showExtensionTail ?? true;
  const neighbours: NeighbourProjection =
    document === undefined || document === null
      ? { primers: [], notices: [] }
      : existingWindowPrimers(document, window, excludePrimerId ?? null);
  return {
    document: {
      schemaVersion: 1,
      documentId: HYBRIDIZATION_PREVIEW_DOCUMENT_ID,
      revision: 0,
      name: `Primer preview · window ${window.label}`,
      molecule: "dna",
      topology: "linear",
      strandedness: "double",
      residues: window.residues,
      features: featureGroups(window.features).map(windowFeature),
      primers: [
        ...labelledNeighbours(neighbours.primers, primerName),
        ...(state.drawable ? [windowPrimer(state.site, color, primerName, showExtensionTail)] : []),
      ],
      translations: [],
      editMarkers: [],
      methylation: { dam: false, dcm: false, ecoki: false },
      metadata: {},
      provenance: [],
    },
    notices: neighbours.notices,
  };
}

/** One row of the document ruler: a sequence row's real document span. */
interface PrimerHybridizationPreviewRulerRow {
  /** 1-based row ordinal, the same row OVE draws. */
  readonly row: number;
  /** 0-based document coordinate of the row's first base. */
  readonly documentStart: number;
  /** 0-based document coordinate of the row's last base. */
  readonly documentEnd: number;
  /** True when the row crosses the circular origin. */
  readonly wraps: boolean;
  /** 1-based inclusive label, for example `31–60` or `51–60 + 1–4`. */
  readonly label: string;
}

/**
 * The document ruler: one row per sequence row, in real document coordinates.
 *
 * OVE's own axis numbers count window-local bases, so the preview suppresses
 * them and shows these instead. A row's label increases left to right; the only
 * decrease is a row that wraps through the circular origin, and that row names
 * both of its document ranges instead of a single decreasing span.
 */
export function hybridizationWindowRulerRows(
  window: PrimerHybridizationPreviewWindow,
): readonly PrimerHybridizationPreviewRulerRow[] {
  return window.rowStarts.map((documentStart, index) => {
    const localEnd = Math.min((index + 1) * window.bpsPerRow, window.length) - 1;
    const documentEnd = windowDocumentBase(window, localEnd);
    const wraps = documentEnd < documentStart;
    const label = wraps
      ? `${String(documentStart + 1)}–${String(window.documentLength)} + 1–` +
        `${String(documentEnd + 1)}`
      : `${String(documentStart + 1)}–${String(documentEnd + 1)}`;
    return { row: index + 1, documentStart, documentEnd, wraps, label };
  });
}

/**
 * Restriction sites inside the window, from the window bases only.
 *
 * The scan is the map's default six-base selection over the window residues, so
 * every name is one the main map would also show. A recognition sequence that
 * the window edge cuts cannot match the window string and is not drawn; the
 * window is at most 400 bp, so that is a named property of the drawing rather
 * than a second whole-document scan.
 */
export function windowEnzymeSites(
  window: PrimerHybridizationPreviewWindow,
): readonly PrimerHybridizationPreviewEnzyme[] {
  const byName = new Map(WINDOW_ENZYMES.map((enzyme) => [enzyme.name, enzyme]));
  return findSites(window.residues, WINDOW_ENZYMES).flatMap((site) => {
    const enzyme = byName.get(site.enzyme);
    if (enzyme === undefined) return [];
    const start = site.position;
    const end = start + enzyme.site.length;
    const label = `${String(start + 1)}–${String(end)}`;
    return [
      {
        id: `${site.enzyme}:${String(site.strand)}:${String(start)}`,
        enzyme: site.enzyme,
        recognitionSequence: enzyme.site,
        strand: site.strand,
        start,
        end,
        label,
        title:
          `${site.enzyme} ${enzyme.site} on the ` +
          `${site.strand === 1 ? "top" : "bottom"} strand at window bases ${label}`,
      },
    ];
  });
}

/**
 * The named notice for each state that draws no primer, in the plan's own words.
 *
 * A drawable window has no notices; a window carrying a limitation keeps its
 * template drawing and gains the limitation notice. Every other state is one
 * notice with the plan's code and reason, so a loading state can never be
 * mistaken for a drawing.
 */
export function hybridizationPreviewNotices(
  plan: PrimerHybridizationPreviewPlan,
): readonly PrimerHybridizationPreviewNotice[] {
  switch (plan.kind) {
    case "empty":
      return [{ code: plan.code, title: "No binding preview", detail: plan.reason }];
    case "loading":
      return [{ code: plan.code, title: "Checking the primer", detail: plan.reason }];
    case "unsupported":
      return [{ code: plan.code, title: "Document not previewable", detail: plan.reason }];
    case "refused":
      return [{ code: plan.code, title: "Site not drawn", detail: plan.reason }];
    case "window":
      return plan.limitations.map((limitation) => ({
        code: limitation.code,
        title: "Primer arc not drawn",
        detail: limitation.reason,
      }));
  }
}

/** The primer's hover text: length split, binding span, strand and Tm. */
export function hybridizationPrimerDetail(
  state: PrimerHybridizationPreviewWindowState,
  primerName: string,
): string {
  const { primer, footprint, localFootprint } = state.site;
  const extensionLength = primer.extension.end - primer.extension.start;
  const extensionName = primer.extensionEnd === "5-prime" ? "5'" : "3'";
  const tail =
    extensionLength === 0
      ? "no extension"
      : `${String(extensionLength)}-base ${extensionName} extension`;
  const tm = primer.tmCelsius === null ? "Tm not reported" : `Tm ${primer.tmCelsius.toFixed(1)} °C`;
  return (
    `${primerName}: ${String(primer.fullLength)} bases, ` +
    `${String(primer.annealing.end - primer.annealing.start)} annealed, ${tail}; ` +
    `binds the ${primer.strandLabel} at document bases ${footprint.label} ` +
    `(window bases ${localFootprint.label}); ${tm}.`
  );
}

/**
 * The image's accessible name: the window, the chosen site, the primer split and
 * the limitation.
 *
 * The ordinals are the plan's own counts, so at many sites the drawing says which
 * one of how many it is showing rather than leaving the reader to guess.
 */
export function hybridizationPreviewAriaLabel(
  state: PrimerHybridizationPreviewWindowState,
  primerName: string,
): string {
  const window = state.window;
  const arc = state.drawable ? "" : " The primer arc is not drawn; its limitation is named below.";
  const origin =
    window.originLocalIndex === null
      ? ""
      : ` The circular origin is marked at window base ${String(window.originLocalIndex + 1)}.`;
  return (
    `Primer binding preview: ${String(window.length)} bp sequence window covering document ` +
    `bases ${window.label} of the ${String(window.documentLength)} bp ${window.topology} ` +
    `document${window.wraps ? " (crosses the origin)" : ""}. ` +
    `Selected site ${String(state.site.ordinal)} of ${String(state.site.total)}. ` +
    `${hybridizationPrimerDetail(state, primerName)}${origin}${arc}`
  );
}
