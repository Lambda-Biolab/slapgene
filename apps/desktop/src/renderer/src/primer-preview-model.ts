/**
 * The Add/Edit Primer binding preview: a sequence window around the annealing
 * site, not a map of the molecule.
 *
 * The dialog already ran one exact `primer-binding-sites` search. This module
 * turns the chosen candidate into a short, contiguous window of the template
 * with a fixed flank target on each side, shifts the candidate into window
 * coordinates, and names the true document span. It starts no search and
 * computes no Tm, GC or match.
 *
 * The legacy candidate model below always projects a *linear* document, even
 * when the active document is circular, and refuses a site that wraps the
 * origin because it has no single annealing run. The extension-aware
 * hybridization model at the end of the file supersedes it for the frozen
 * `PrimerPreviewInput`: it keeps the full primer, its 5' extension and the
 * annealed footprint apart, and normalises a wrapped footprint into a
 * contiguous window with a named limitation instead of dropping the site.
 *
 * Neither model mutates the open document: `previewWindowDocument` returns a
 * throwaway copy, the hybridization plan reads only, and no command is
 * submitted.
 */
import type { Feature, MoleculeDocument, Primer } from "@slapgene/core";
import type { PrimerHybridizationOutput, PrimerHybridizationSite } from "@slapgene/science";

import type { PrimerPreviewInput } from "./components/primer/primer-contracts";
import type { PrimerBindingCandidate, PrimerSequenceAnalysis } from "./primer-edit-model";

/** The id of the synthetic primer drawn in the window; never persisted. */
export const PREVIEW_PRIMER_ID = "primer:binding-preview-candidate";

/** Target context on each side of the site, in bases. */
export const PREVIEW_FLANK_BASES = 36;

/**
 * Smallest context kept when the panel cannot hold the target flank. Below
 * this the window drops to the primer itself so the site stays one row.
 */
export const PREVIEW_MIN_FLANK_BASES = 12;

/** The preferred and minimum base width used to fit the window to the panel. */
export const PREVIEW_PREFERRED_CHAR_WIDTH = 10;
export const PREVIEW_MIN_CHAR_WIDTH = 9;
/**
 * The widest base width. A panel wider than the target window allows gets more
 * context at this width rather than letters that keep growing, so a primer
 * preview never shrinks into a narrow strip with empty space beside it.
 */
const PREVIEW_MAX_CHAR_WIDTH = 12;
/** RowView's total horizontal margin: 25 px of padding on each side. */
export const PREVIEW_ROW_MARGIN = 50;

/**
 * Largest window drawn. Typical primers (18-30 bp) show the full site plus
 * 72 bp of context; the 400 bp ceiling keeps the panel to at most a few rows.
 * A longer candidate is refused rather than rendered as an unreadable strip;
 * the binding remains in the table.
 */
export const PREVIEW_MAX_WINDOW_BASES = 400;

const PREVIEW_PRIMER_NAME = "Candidate primer";

/** One selected site and its 1-based ordinal among the exact sites. */
export interface PrimerPreviewSite {
  readonly site: PrimerBindingCandidate;
  readonly ordinal: number;
}

/** A contiguous slice of the template with the candidate shifted into it. */
export interface PrimerPreviewWindow {
  /** The active document's topology; the window itself is always linear. */
  readonly topology: MoleculeDocument["topology"];
  readonly documentLength: number;
  /** Window bases on the top strand, contiguous even across the origin. */
  readonly residues: string;
  /** 0-based document coordinate of the first window base. */
  readonly start: number;
  readonly length: number;
  /** True when a circular window crosses the origin. */
  readonly wraps: boolean;
  /** 1-based inclusive window label, for example `65–157` or `2651–2686 + 1–56`. */
  readonly label: string;
  readonly site: PrimerBindingCandidate;
  readonly ordinal: number;
  readonly total: number;
  /** Candidate 0-based half-open span inside the window. */
  readonly localStart: number;
  readonly localEnd: number;
  /** Context actually available beside the site inside the window. */
  readonly flankLeft: number;
  readonly flankRight: number;
  /** The measured panel width the window was fitted to. */
  readonly availableWidth: number;
  /** Base width chosen so the window fills the panel. */
  readonly charWidth: number;
  /** Bases RowView can draw on one row at this width and character size. */
  readonly bpsPerRow: number;
  /** Rows the window actually needs at this scale. */
  readonly rows: number;
}

export type PrimerPreviewPlan =
  | { readonly kind: "empty"; readonly reason: string }
  | { readonly kind: "window"; readonly window: PrimerPreviewWindow };

export interface PrimerPreviewPlanInput {
  readonly document: MoleculeDocument | null;
  /** False for an edit that leaves the sequence unchanged. */
  readonly sequenceChanged: boolean;
  /** The dialog's current analysis; null while the check is running. */
  readonly analysis: PrimerSequenceAnalysis | null;
  readonly siteIndex: number | null;
  /** The measured width of the preview panel, in CSS pixels. */
  readonly availableWidth: number;
}

function empty(reason: string): PrimerPreviewPlan {
  return { kind: "empty", reason };
}

function normalizeStart(start: number, length: number): number {
  return ((start % length) + length) % length;
}

/** Residues from `start` for `length` bases, wrapping once through the origin. */
function circularSlice(residues: string, start: number, length: number): string {
  const end = start + length;
  return end <= residues.length
    ? residues.slice(start, end)
    : residues.slice(start) + residues.slice(0, end - residues.length);
}

function spanLabel(start: number, length: number, documentLength: number, wraps: boolean): string {
  const end = start + length;
  if (wraps) {
    return `${String(start + 1)}–${String(documentLength)} + 1–${String(end - documentLength)}`;
  }
  return `${String(start + 1)}–${String(end)}`;
}

/** The character width and flank a measured panel can hold. */
interface PreviewScale {
  readonly charWidth: number;
  readonly bpsPerRow: number;
  readonly flank: number;
}

function roundedCharWidth(value: number): number {
  return Math.max(
    PREVIEW_MIN_CHAR_WIDTH,
    Math.min(PREVIEW_PREFERRED_CHAR_WIDTH, Math.round(value * 100) / 100),
  );
}

/**
 * Fit the window to the measured panel.
 *
 * The preferred 10 px base width leaves 36 bp of context when it can. If it
 * cannot, the flank is trimmed in 1 bp steps down to 12 bp; if even that does
 * not fit, the type is reduced toward the 9 px floor to keep the primer and its
 * context on one row. Only when the primer itself is wider than a row at the
 * floor does the view wrap, and then it wraps with no flank.
 *
 * A panel wider than the target window would otherwise leave empty space to the
 * right of the rows, so the fit fills the row instead: the bases widen up to
 * {@link PREVIEW_MAX_CHAR_WIDTH}, and beyond that the flank grows until the row
 * is full. The document length still caps the window, so a short template can
 * fill only as far as its bases reach.
 */
function chooseScale(
  primerLength: number,
  availableWidth: number,
  documentLength: number,
): PreviewScale {
  const usable = Math.max(1, Math.floor(availableWidth) - PREVIEW_ROW_MARGIN);
  const preferredCapacity = Math.max(1, Math.floor(usable / PREVIEW_PREFERRED_CHAR_WIDTH));
  const preferredFlank = Math.min(
    PREVIEW_FLANK_BASES,
    Math.max(0, Math.floor((preferredCapacity - primerLength) / 2)),
  );
  if (preferredFlank >= PREVIEW_MIN_FLANK_BASES) {
    // A wide panel holds more than the target flank at the preferred width:
    // widen the bases toward the cap, then add context to fill the rest.
    const cappedCapacity = Math.max(1, Math.floor(usable / PREVIEW_MAX_CHAR_WIDTH));
    const filledFlank = Math.max(0, Math.floor((cappedCapacity - primerLength) / 2));
    const flank = Math.max(preferredFlank, filledFlank);
    const windowLength = Math.min(
      documentLength,
      PREVIEW_MAX_WINDOW_BASES,
      primerLength + flank * 2,
    );
    const fittedWidth = Math.min(
      PREVIEW_MAX_CHAR_WIDTH,
      Math.max(
        PREVIEW_PREFERRED_CHAR_WIDTH,
        Math.floor((usable / Math.max(1, windowLength)) * 100) / 100,
      ),
    );
    // Reason: RowView floors its own bases-per-row from this char width. When
    // the fitted width divides the usable row exactly, binary rounding can make
    // that floor one base short and wrap the last base onto a second row. Shave
    // one 0.01 px fit step only when the floor would fall short.
    const charWidth =
      Math.floor(usable / fittedWidth) >= windowLength
        ? fittedWidth
        : Math.max(PREVIEW_MIN_CHAR_WIDTH, fittedWidth - 0.01);
    const capacity = Math.max(1, Math.floor(usable / charWidth));
    return {
      charWidth,
      bpsPerRow: Math.max(windowLength, capacity),
      flank,
    };
  }
  const minimumWindow = primerLength + PREVIEW_MIN_FLANK_BASES * 2;
  const shrunk = roundedCharWidth(usable / minimumWindow);
  const shrunkCapacity = Math.max(1, Math.floor(usable / shrunk));
  if (shrunkCapacity >= minimumWindow) {
    return { charWidth: shrunk, bpsPerRow: shrunkCapacity, flank: PREVIEW_MIN_FLANK_BASES };
  }
  const primerScale = roundedCharWidth(usable / primerLength);
  const primerCapacity = Math.max(1, Math.floor(usable / primerScale));
  if (primerCapacity >= primerLength) {
    return { charWidth: primerScale, bpsPerRow: primerCapacity, flank: 0 };
  }
  return {
    charWidth: PREVIEW_MIN_CHAR_WIDTH,
    bpsPerRow: Math.max(1, Math.floor(usable / PREVIEW_MIN_CHAR_WIDTH)),
    flank: 0,
  };
}

/**
 * The refusal for a site the window cannot draw, or null when it can.
 *
 * A wrapped span on a circle, a span outside the document, a zero-length span,
 * a span that ends before it starts on a line, and an over-long span are each
 * named, because a window drawn from any of them would misstate the binding.
 */
function siteWindowRefusal(
  document: MoleculeDocument,
  site: PrimerBindingCandidate,
  siteLength: number,
): PrimerPreviewPlan | null {
  const documentLength = document.residues.length;
  if (site.start < 0 || site.end > documentLength) {
    return empty(
      `The chosen site ${site.spanLabel} is outside the ${String(documentLength)} bp ` +
        "document, so no sequence window is drawn.",
    );
  }
  if (siteLength === 0) {
    return empty(
      `The chosen site ${site.spanLabel} has a zero-length span, so no sequence window is drawn.`,
    );
  }
  if (siteLength < 0) {
    if (document.topology === "circular") {
      return empty(
        `adapter.wrapped-primer-unsupported: the chosen site ${site.spanLabel} wraps the ` +
          "circular origin, so it has no single contiguous annealing run to show. The " +
          "binding is still recorded in the binding-site table.",
      );
    }
    return empty(
      `The chosen site ${site.spanLabel} ends before it starts on a linear document, so no ` +
        "sequence window is drawn.",
    );
  }
  if (siteLength > PREVIEW_MAX_WINDOW_BASES) {
    return empty(
      `The chosen site ${site.spanLabel} is ${String(siteLength)} bp; the preview window is ` +
        `at most ${String(PREVIEW_MAX_WINDOW_BASES)} bp, so no window is drawn. The binding ` +
        "is still recorded in the binding-site table.",
    );
  }
  return null;
}

/**
 * Build the window around one chosen site.
 *
 * The window is centred on the site and fitted to the measured panel: it keeps
 * the 36 bp flank target when the space allows, trims toward the 12 bp minimum,
 * then reduces the type toward 9 px, and only wraps when the primer itself is
 * wider than one row. It is also capped at 400 bp and at the molecule length,
 * so a site near either end keeps its full length and loses only the flank that
 * does not exist. Circular coordinates are taken modulo the molecule length,
 * so a window that runs past the origin is one contiguous string of bases.
 */
function buildWindow(
  document: MoleculeDocument,
  site: PrimerBindingCandidate,
  ordinal: number,
  total: number,
  availableWidth: number,
): PrimerPreviewPlan {
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) {
    return empty("The preview panel has no measurable width yet.");
  }
  const documentLength = document.residues.length;
  const siteLength = site.end - site.start;
  const refusal = siteWindowRefusal(document, site, siteLength);
  if (refusal !== null) return refusal;
  const scale = chooseScale(siteLength, availableWidth, documentLength);
  const windowLength = Math.min(
    documentLength,
    Math.min(siteLength + scale.flank * 2, PREVIEW_MAX_WINDOW_BASES),
  );
  if (windowLength <= 0) {
    return empty("The document has no bases to draw in a binding preview.");
  }
  const rows = Math.max(1, Math.ceil(windowLength / scale.bpsPerRow));
  const centre = (site.start + site.end) / 2;
  if (document.topology === "linear") {
    const start = Math.max(
      0,
      Math.min(Math.round(centre - windowLength / 2), documentLength - windowLength),
    );
    const localStart = site.start - start;
    const localEnd = site.end - start;
    return {
      kind: "window",
      window: {
        topology: "linear",
        documentLength,
        residues: document.residues.slice(start, start + windowLength),
        start,
        length: windowLength,
        wraps: false,
        label: spanLabel(start, windowLength, documentLength, false),
        site,
        ordinal,
        total,
        localStart,
        localEnd,
        flankLeft: localStart,
        flankRight: windowLength - localEnd,
        availableWidth,
        charWidth: scale.charWidth,
        bpsPerRow: scale.bpsPerRow,
        rows,
      },
    };
  }
  const start = normalizeStart(Math.round(centre - windowLength / 2), documentLength);
  const localStart = normalizeStart(site.start - start, documentLength);
  const localEnd = localStart + siteLength;
  const wraps = start + windowLength > documentLength;
  return {
    kind: "window",
    window: {
      topology: "circular",
      documentLength,
      residues: circularSlice(document.residues, start, windowLength),
      start,
      length: windowLength,
      wraps,
      label: spanLabel(start, windowLength, documentLength, wraps),
      site,
      ordinal,
      total,
      localStart,
      localEnd,
      flankLeft: localStart,
      flankRight: windowLength - localEnd,
      availableWidth,
      charWidth: scale.charWidth,
      bpsPerRow: scale.bpsPerRow,
      rows,
    },
  };
}

/**
 * Decide what the preview shows for the dialog's current state.
 *
 * Every refusal is stated instead of drawing a guess: an unchanged edit has no
 * new binding, a running check has no answer yet, a multi-site result needs a
 * chosen site, an absent site is the analysis' own named refusal, and a
 * wrapped, zero-length, out-of-range or over-long span is named. A refused
 * state draws no window at all.
 */
export function planPrimerBindingPreview(input: PrimerPreviewPlanInput): PrimerPreviewPlan {
  const { document, sequenceChanged, analysis, siteIndex, availableWidth } = input;
  if (document === null) {
    return empty("Open a DNA document before previewing a binding site.");
  }
  if (document.molecule !== "dna") {
    return empty(
      `A binding preview needs a DNA document; ${document.name} is ` +
        `${document.molecule.toUpperCase()}.`,
    );
  }
  if (!sequenceChanged) {
    return empty(
      "The sequence is unchanged, so the stored binding site stays authoritative " +
        "and no new binding is previewed. Edit the sequence to preview a site.",
    );
  }
  if (analysis === null) {
    return empty("Checking the sequence against the document…");
  }
  if (!analysis.ok) {
    return empty(`${analysis.code}: ${analysis.message}`);
  }
  const total = analysis.sites.length;
  if (total === 0) {
    return empty("The binding search returned no exact site, so no sequence window is drawn.");
  }
  const index = chosenSiteIndex(total, siteIndex);
  const chosen = chosenSite(analysis, index);
  if (chosen === null) {
    return empty(
      `${String(total)} exact sites. Choose one in the binding-site table to show its ` +
        "sequence window.",
    );
  }
  return buildWindow(document, chosen.site, chosen.index + 1, total, availableWidth);
}

/** The chosen site index, or null while the user has not chosen one. */
function chosenSiteIndex(total: number, siteIndex: number | null): number | null {
  if (total === 1) return 0;
  if (siteIndex === null || siteIndex < 0 || siteIndex >= total) return null;
  return siteIndex;
}

/** The chosen site and its index, or null when the index names no site. */
function chosenSite(
  analysis: { readonly sites: readonly PrimerBindingCandidate[] },
  index: number | null,
): { readonly site: PrimerBindingCandidate; readonly index: number } | null {
  if (index === null) return null;
  const site = analysis.sites[index] ?? null;
  if (site === null) return null;
  return { site, index };
}

/**
 * A linear copy of the window with the candidate primer shifted into local
 * coordinates.
 *
 * Only the candidate is projected: the document's features, primers and
 * translations carry whole-document coordinates, so copying them into a short
 * window would draw them at a lie. The main window's map remains the place for
 * the whole-molecule annotations. The copy is what `projectDocument` receives,
 * so the pinned fork's own `projectPrimer` resolves and draws the candidate;
 * the original document keeps its primer list, revision and metadata.
 */
export function previewWindowDocument(
  document: MoleculeDocument,
  window: PrimerPreviewWindow,
  color: string | null,
): MoleculeDocument {
  const primer: Primer = {
    id: PREVIEW_PRIMER_ID,
    name: PREVIEW_PRIMER_NAME,
    sequence: window.site.primerSequence,
    notes: "",
    color,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {
      snapgene: {
        bindingSite: {
          location: `${String(window.localStart)}-${String(window.localEnd - 1)}`,
          boundStrand: window.site.boundStrand,
        },
      },
    },
  };
  return {
    ...document,
    documentId: `${document.documentId}:preview-window`,
    name: `${document.name} · window ${window.label}`,
    topology: "linear",
    revision: 0,
    residues: window.residues,
    features: [],
    primers: [primer],
    translations: [],
    editMarkers: [],
  };
}

/** The visible window caption: bounds and document context only. */
export function previewSiteLabel(plan: Extract<PrimerPreviewPlan, { kind: "window" }>): string {
  const window = plan.window;
  return (
    `Window bases ${window.label} of the ${String(window.documentLength)} bp ` +
    `${window.topology} document${window.wraps ? " (crosses the origin)" : ""}`
  );
}

/**
 * The image's accessible name: the site span and strand, the primer length and
 * the window's true position in the document. "sequence window" and the window
 * bounds keep it from reading as the whole molecule.
 */
export function previewAriaLabel(plan: Extract<PrimerPreviewPlan, { kind: "window" }>): string {
  const window = plan.window;
  const site = window.site;
  const bases = site.primerSequence.length;
  return (
    `Binding preview: ${String(window.length)} bp sequence window around selected site ` +
    `(${String(window.ordinal)}/${String(window.total)}) ${site.spanLabel} on the ` +
    `${site.strandLabel}, ${site.directionLabel} primer, ${String(bases)} ` +
    `${bases === 1 ? "base" : "bases"}; window bases ${window.label} of the ` +
    `${String(window.documentLength)} bp ${window.topology} document` +
    `${window.wraps ? " (crosses the origin)" : ""}.`
  );
}

// ---------------------------------------------------------------------------
// Extension-aware hybridization preview (frozen Add Primer contracts)
// ---------------------------------------------------------------------------
//
// Everything below consumes the frozen `PrimerPreviewInput` and the science
// `PrimerHybridizationOutput` directly. The old candidate-based model above
// stays because the current dialog and `PrimerBindingPreview` still use it; the
// hybridization model is the one that can show a nonannealing 5' extension,
// because the science result publishes it separately from the annealed region.
//
// The plan never mutates the open document. Coordinates are 0-based half-open.

/**
 * The window normalises a wrapped footprint into one contiguous run of bases,
 * so the template, the features and the footprint's document labels are drawn
 * accurately. The primer arc is drawn over that local run; the origin is marked
 * inside the window and every row still states its real document bases, so the
 * arc never claims a document span the projection cannot express. Only a stored
 * document binding that wraps is still refused by the adapter's read authority.
 */

/** A contiguous 0-based half-open span in one coordinate space. */
interface PrimerHybridizationPreviewSpan {
  readonly start: number;
  readonly end: number;
  /** 1-based inclusive label, for example `22–40` or `56–60 + 1–4`. */
  readonly label: string;
  /** True when the span crosses the origin in its own coordinate space. */
  readonly wraps: boolean;
}

/** A contiguous run inside the synthesized primer, 5' to 3' on the primer. */
interface PrimerHybridizationPreviewSegment {
  readonly start: number;
  readonly end: number;
  readonly sequence: string;
}

/**
 * The primer's own layout: the full oligo, its nonannealing extension and the
 * annealed region, each in 0-based half-open primer coordinates. The extension
 * is the 5' prefix (`0..extensionLength`) for a 3'-anchored site and the 3'
 * suffix (`annealedLength..fullLength`) for a 5'-anchored one.
 */
interface PrimerHybridizationPreviewPrimer {
  readonly fullSequence: string;
  readonly fullLength: number;
  /** Which end the extension sits on; the opposite end is the annealed region. */
  readonly extensionEnd: "5-prime" | "3-prime";
  /** Nonannealing extension; an empty span when there is no extension. */
  readonly extension: PrimerHybridizationPreviewSegment;
  /** Annealed region in primer coordinates. */
  readonly annealing: PrimerHybridizationPreviewSegment;
  /** The annealed footprint read 5' to 3' on the template top strand. */
  readonly footprintSequence: string;
  /** The template strand the primer reads: 1 top, -1 bottom. */
  readonly strand: 1 | -1;
  readonly strandLabel: "top strand (+)" | "bottom strand (−)";
  readonly direction: "forward" | "reverse";
  /** Nearest-neighbour Tm of the annealed region, never of the full oligo. */
  readonly tmCelsius: number | null;
  readonly gcPercent: number;
}

/** One chosen binding site, in document and window coordinates. */
export interface PrimerHybridizationPreviewSite {
  /** 0-based index in the published site list. */
  readonly siteIndex: number;
  /** 1-based ordinal shown to the user. */
  readonly ordinal: number;
  readonly total: number;
  /** True when the science result flags this site as the caller's preferred one. */
  readonly preferred: boolean;
  /** Top-strand footprint in original document coordinates; a wrap keeps `end < start`. */
  readonly footprint: PrimerHybridizationPreviewSpan;
  /** The same footprint in window coordinates, always contiguous. */
  readonly localFootprint: PrimerHybridizationPreviewSpan;
  readonly primer: PrimerHybridizationPreviewPrimer;
}

/** A document feature clipped and remapped into window coordinates. */
export interface PrimerHybridizationPreviewFeature {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly strand: Feature["strand"];
  /** Clipped 0-based half-open span in window coordinates. */
  readonly start: number;
  readonly end: number;
  /** True when the window cut at least one edge of the source segment. */
  readonly clipped: boolean;
}

/** The sequence window plus the geometry the renderer fits it with. */
export interface PrimerHybridizationPreviewWindow {
  readonly topology: MoleculeDocument["topology"];
  readonly documentLength: number;
  /** Window bases on the top strand, contiguous even across the origin. */
  readonly residues: string;
  /** 0-based document coordinate of the first window base. */
  readonly start: number;
  readonly length: number;
  /** True when the window crosses the circular origin. */
  readonly wraps: boolean;
  /**
   * Window-local index where the circular origin falls, or null when the window
   * does not cross it. Document base 0 is the base at this index.
   */
  readonly originLocalIndex: number | null;
  readonly label: string;
  readonly flankLeft: number;
  readonly flankRight: number;
  readonly availableWidth: number;
  readonly charWidth: number;
  readonly bpsPerRow: number;
  readonly rows: number;
  /** 0-based document coordinate of each row's first base, in row order. */
  readonly rowStarts: readonly number[];
  /** Features intersecting the window, clipped and remapped to local bases. */
  readonly features: readonly PrimerHybridizationPreviewFeature[];
}

/**
 * The document coordinate of one window-local base.
 *
 * Window-local base 0 is the window's `start`. On a circular document the
 * mapping wraps through the origin, so the base after the molecule's end is
 * document base 0 rather than a number past the molecule. Window-local numbers
 * are never document coordinates: a caller that shows a base to the user must
 * map it here first.
 */
export function windowDocumentBase(
  window: Pick<PrimerHybridizationPreviewWindow, "topology" | "documentLength" | "start">,
  localIndex: number,
): number {
  return window.topology === "circular"
    ? normalizeStart(window.start + localIndex, window.documentLength)
    : window.start + localIndex;
}

/** A named restriction the drawing layer must surface instead of guessing. */
interface PrimerHybridizationPreviewLimitation {
  readonly code: string;
  readonly reason: string;
}

type PrimerHybridizationPreviewEmptyCode =
  | "preview.no-document"
  | "preview.no-sites"
  | "preview.no-site-chosen";

type PrimerHybridizationPreviewRefusalCode =
  | "preview.invalid-width"
  | "preview.empty-document"
  | "preview.site-out-of-range"
  | "preview.site-zero-length"
  | "preview.site-reversed-linear"
  | "preview.site-too-long"
  | "preview.site-index-invalid";

/** No drawing: there is nothing to preview yet. */
interface PrimerHybridizationPreviewEmptyState {
  readonly kind: "empty";
  readonly code: PrimerHybridizationPreviewEmptyCode;
  readonly reason: string;
}

/** The hybridization result is not available yet; never reuse the last site. */
interface PrimerHybridizationPreviewLoadingState {
  readonly kind: "loading";
  readonly code: "preview.analysis-running";
  readonly reason: string;
}

/** The document cannot be previewed at all, for a named reason. */
interface PrimerHybridizationPreviewUnsupportedState {
  readonly kind: "unsupported";
  readonly code: "preview.unsupported-molecule";
  readonly reason: string;
}

/** The chosen site is unusable; the binding stays in the table, drawing does not. */
interface PrimerHybridizationPreviewRefusedState {
  readonly kind: "refused";
  readonly code: PrimerHybridizationPreviewRefusalCode;
  readonly reason: string;
}

/** A drawable site, or a drawable window with a named limitation for the arc. */
export interface PrimerHybridizationPreviewWindowState {
  readonly kind: "window";
  readonly window: PrimerHybridizationPreviewWindow;
  readonly site: PrimerHybridizationPreviewSite;
  /** Empty when the current projection can draw the whole site. */
  readonly limitations: readonly PrimerHybridizationPreviewLimitation[];
  /** False when a limitation blocks the primer arc; the coordinates stay valid. */
  readonly drawable: boolean;
}

export type PrimerHybridizationPreviewPlan =
  | PrimerHybridizationPreviewEmptyState
  | PrimerHybridizationPreviewLoadingState
  | PrimerHybridizationPreviewUnsupportedState
  | PrimerHybridizationPreviewRefusedState
  | PrimerHybridizationPreviewWindowState;

function emptyPreview(
  code: PrimerHybridizationPreviewEmptyCode,
  reason: string,
): PrimerHybridizationPreviewEmptyState {
  return { kind: "empty", code, reason };
}

function refusedPreview(
  code: PrimerHybridizationPreviewRefusalCode,
  reason: string,
): PrimerHybridizationPreviewRefusedState {
  return { kind: "refused", code, reason };
}

/** A validated footprint: its length and original coordinates. */
interface HybridizationFootprint {
  readonly start: number;
  readonly length: number;
  readonly wraps: boolean;
  readonly label: string;
}

type HybridizationFootprintResult =
  | { readonly kind: "ok"; readonly footprint: HybridizationFootprint }
  | PrimerHybridizationPreviewRefusedState;

/**
 * Validate the chosen site's annealed footprint against the template.
 *
 * A wrapped footprint is `end < start` on a circular document; its length is
 * measured through the origin. A reversed or zero-length span on a linear
 * document, an out-of-range bound and an over-long annealed region are each
 * refused by name, because a window drawn from any of them would misstate the
 * binding.
 */
function footprintOutsideDocument(site: PrimerHybridizationSite, documentLength: number): boolean {
  return site.start < 0 || site.start > documentLength || site.end < 0 || site.end > documentLength;
}

function hybridizationFootprint(
  document: MoleculeDocument,
  site: PrimerHybridizationSite,
): HybridizationFootprintResult {
  const documentLength = document.residues.length;
  if (footprintOutsideDocument(site, documentLength)) {
    return refusedPreview(
      "preview.site-out-of-range",
      `The chosen site ${String(site.start + 1)}–${String(site.end)} is outside the ` +
        `${String(documentLength)} bp document, so no sequence window is drawn.`,
    );
  }
  const wraps = document.topology === "circular" && site.end < site.start;
  const length = wraps ? site.end + documentLength - site.start : site.end - site.start;
  if (length === 0) {
    return refusedPreview(
      "preview.site-zero-length",
      `The chosen site ${String(site.start + 1)}–${String(site.end)} has a zero-length ` +
        "annealed footprint, so no sequence window is drawn.",
    );
  }
  if (length < 0) {
    return refusedPreview(
      "preview.site-reversed-linear",
      `The chosen site ${String(site.start + 1)}–${String(site.end)} ends before it starts ` +
        "on a linear document, so no sequence window is drawn.",
    );
  }
  if (length > PREVIEW_MAX_WINDOW_BASES) {
    return refusedPreview(
      "preview.site-too-long",
      `The chosen site is ${String(length)} bp; the preview window is at most ` +
        `${String(PREVIEW_MAX_WINDOW_BASES)} bp, so no window is drawn. The binding is still ` +
        "recorded in the binding-site table.",
    );
  }
  const label = wraps
    ? `${String(site.start + 1)}–${String(documentLength)} + 1–${String(site.end)}`
    : `${String(site.start + 1)}–${String(site.end)}`;
  return { kind: "ok", footprint: { start: site.start, length, wraps, label } };
}

/** The chosen site index, or why the plan cannot window one. */
type HybridizationSiteSelection =
  | { readonly kind: "chosen"; readonly index: number }
  | { readonly kind: "unchosen" }
  | { readonly kind: "invalid"; readonly index: number };

function selectHybridizationSite(
  total: number,
  siteIndex: number | null,
): HybridizationSiteSelection {
  if (total === 1) return { kind: "chosen", index: 0 };
  if (siteIndex === null) return { kind: "unchosen" };
  if (siteIndex < 0 || siteIndex >= total) return { kind: "invalid", index: siteIndex };
  return { kind: "chosen", index: siteIndex };
}

/** The primer's extension and annealed region, in primer coordinates. */
function hybridizationPrimer(
  hybridization: PrimerHybridizationOutput,
  site: PrimerHybridizationSite,
): PrimerHybridizationPreviewPrimer {
  const forward = site.strand === 1;
  const fivePrime = site.anchoring === "5-prime";
  const annealedEnd = fivePrime ? site.annealedLength : site.extensionLength + site.annealedLength;
  return {
    fullSequence: hybridization.primer,
    fullLength: hybridization.length,
    extensionEnd: fivePrime ? "3-prime" : "5-prime",
    extension: fivePrime
      ? {
          start: site.annealedLength,
          end: hybridization.length,
          sequence: site.extensionSequence,
        }
      : { start: 0, end: site.extensionLength, sequence: site.extensionSequence },
    annealing: {
      start: fivePrime ? 0 : site.extensionLength,
      end: annealedEnd,
      sequence: site.annealedSequence,
    },
    footprintSequence: site.footprint,
    strand: site.strand,
    strandLabel: forward ? "top strand (+)" : "bottom strand (−)",
    direction: forward ? "forward" : "reverse",
    tmCelsius: site.tmCelsius,
    gcPercent: hybridization.gcPercent,
  };
}

/** The document ranges a window covers; two ranges when it crosses the origin. */
function windowRanges(
  documentLength: number,
  start: number,
  length: number,
  wraps: boolean,
): readonly { readonly start: number; readonly end: number }[] {
  return wraps
    ? [
        { start, end: documentLength },
        { start: 0, end: start + length - documentLength },
      ]
    : [{ start, end: start + length }];
}

/**
 * Clip every intersecting feature segment to the window and remap it to local
 * coordinates. Whole-document feature coordinates are never copied into the
 * short window; a circular-wrap feature yields one clipped span per piece.
 */
function clippedWindowFeatures(
  document: MoleculeDocument,
  start: number,
  length: number,
  wraps: boolean,
): readonly PrimerHybridizationPreviewFeature[] {
  const documentLength = document.residues.length;
  const ranges = windowRanges(documentLength, start, length, wraps);
  const spans: PrimerHybridizationPreviewFeature[] = [];
  for (const feature of document.features) {
    for (const segment of feature.location.segments) {
      for (const range of ranges) {
        const segmentStart = Math.max(segment.start, range.start);
        const segmentEnd = Math.min(segment.end, range.end);
        if (segmentEnd <= segmentStart) continue;
        const localStart = normalizeStart(segmentStart - start, documentLength);
        spans.push({
          id: feature.id,
          name: feature.name,
          type: feature.type,
          strand: feature.strand,
          start: localStart,
          end: localStart + (segmentEnd - segmentStart),
          clipped: segmentStart !== segment.start || segmentEnd !== segment.end,
        });
      }
    }
  }
  return spans;
}

interface HybridizationWindowSlice {
  readonly start: number;
  readonly wraps: boolean;
  readonly residues: string;
}

/**
 * Cut the contiguous window around the footprint. The window always holds the
 * whole footprint: on a circle it is one run of bases through the origin, and
 * the footprint's local offset stays inside the window.
 */
function hybridizationWindowSlice(
  document: MoleculeDocument,
  footprintStart: number,
  leftFlank: number,
  windowLength: number,
): HybridizationWindowSlice {
  const documentLength = document.residues.length;
  if (document.topology === "linear") {
    const start = Math.max(0, Math.min(footprintStart - leftFlank, documentLength - windowLength));
    return { start, wraps: false, residues: document.residues.slice(start, start + windowLength) };
  }
  const start = normalizeStart(footprintStart - leftFlank, documentLength);
  return {
    start,
    wraps: start + windowLength > documentLength,
    residues: circularSlice(document.residues, start, windowLength),
  };
}

function buildHybridizationWindow(
  document: MoleculeDocument,
  hybridization: PrimerHybridizationOutput,
  site: PrimerHybridizationSite,
  index: number,
  availableWidth: number,
): PrimerHybridizationPreviewPlan {
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) {
    return refusedPreview(
      "preview.invalid-width",
      "The preview panel has no measurable width yet.",
    );
  }
  const documentLength = document.residues.length;
  if (documentLength === 0) {
    return refusedPreview(
      "preview.empty-document",
      "The document has no bases to draw in a binding preview.",
    );
  }
  const result = hybridizationFootprint(document, site);
  if (result.kind === "refused") return result;
  const footprint = result.footprint;
  const scale = chooseScale(footprint.length, availableWidth, documentLength);
  const windowLength = Math.min(
    documentLength,
    Math.min(footprint.length + scale.flank * 2, PREVIEW_MAX_WINDOW_BASES),
  );
  const leftFlank = Math.floor((windowLength - footprint.length) / 2);
  const slice = hybridizationWindowSlice(document, footprint.start, leftFlank, windowLength);
  const localStart = normalizeStart(footprint.start - slice.start, documentLength);
  const localEnd = localStart + footprint.length;
  const rows = Math.max(1, Math.ceil(windowLength / scale.bpsPerRow));
  // Reason: the OVE rows number window-local bases, so every row carries the
  // document coordinate its first base maps to and the preview can show a
  // truthful ruler instead of those local numbers.
  const rulerBase = { topology: document.topology, documentLength, start: slice.start };
  const rowStarts = Array.from({ length: rows }, (_entry, row) =>
    windowDocumentBase(rulerBase, Math.min(row * scale.bpsPerRow, windowLength - 1)),
  );
  const originLocalIndex =
    document.topology === "circular" && slice.wraps
      ? normalizeStart(documentLength - slice.start, documentLength)
      : null;
  return {
    kind: "window",
    window: {
      topology: document.topology,
      documentLength,
      residues: slice.residues,
      start: slice.start,
      length: windowLength,
      wraps: slice.wraps,
      originLocalIndex,
      label: spanLabel(slice.start, windowLength, documentLength, slice.wraps),
      flankLeft: localStart,
      flankRight: windowLength - localEnd,
      availableWidth,
      charWidth: scale.charWidth,
      bpsPerRow: scale.bpsPerRow,
      rows,
      rowStarts,
      features: clippedWindowFeatures(document, slice.start, windowLength, slice.wraps),
    },
    site: {
      siteIndex: index,
      ordinal: index + 1,
      total: hybridization.sites.length,
      preferred: site.preferred,
      footprint: {
        start: footprint.start,
        end: site.end,
        label: footprint.label,
        wraps: footprint.wraps,
      },
      localFootprint: {
        start: localStart,
        end: localEnd,
        label: `${String(localStart + 1)}–${String(localEnd)}`,
        wraps: false,
      },
      primer: hybridizationPrimer(hybridization, site),
    },
    limitations: [],
    drawable: true,
  };
}

/**
 * Decide what the extension-aware binding preview shows for the frozen input.
 *
 * The full primer, its 5' extension and the annealed region are reported
 * separately; the template strand, the top-strand footprint, its original
 * coordinates and its window coordinates are all explicit. A missing result is
 * `loading`, never the previous drawing. An unchosen or absent site, a
 * non-DNA document and every unusable span are named states with a reason.
 * A footprint that wraps the circular origin is normalised into a contiguous
 * window and carried with a named limitation instead of being dropped.
 */
export function planPrimerHybridizationPreview(
  input: PrimerPreviewInput,
): PrimerHybridizationPreviewPlan {
  const { document, hybridization, siteIndex, availableWidth } = input;
  if (document === null) {
    return emptyPreview(
      "preview.no-document",
      "Open a DNA document before previewing a binding site.",
    );
  }
  if (document.molecule !== "dna") {
    return {
      kind: "unsupported",
      code: "preview.unsupported-molecule",
      reason:
        `A binding preview needs a DNA document; ${document.name} is ` +
        `${document.molecule.toUpperCase()}.`,
    };
  }
  if (hybridization === null) {
    return {
      kind: "loading",
      code: "preview.analysis-running",
      reason: "Checking the primer against the template…",
    };
  }
  const total = hybridization.sites.length;
  if (total === 0) {
    return emptyPreview(
      "preview.no-sites",
      "The hybridization search returned no exact site for this primer, so no binding is previewed.",
    );
  }
  const selection = selectHybridizationSite(total, siteIndex);
  if (selection.kind === "unchosen") {
    return emptyPreview(
      "preview.no-site-chosen",
      `${String(total)} exact sites. Choose one in the binding-site table to show its ` +
        "sequence window.",
    );
  }
  if (selection.kind === "invalid") {
    return refusedPreview(
      "preview.site-index-invalid",
      `The chosen binding site index ${String(selection.index)} does not name one of the ` +
        `${String(total)} published sites.`,
    );
  }
  const site = hybridization.sites[selection.index];
  if (site === undefined) {
    return refusedPreview(
      "preview.site-index-invalid",
      `The published site at index ${String(selection.index)} is missing from the result.`,
    );
  }
  return buildHybridizationWindow(document, hybridization, site, selection.index, availableWidth);
}
