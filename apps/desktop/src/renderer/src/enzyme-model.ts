/**
 * Enzyme selection, recognition-site rows and digest fragments for the desktop
 * renderer.
 *
 * The science lives in `@slapgene/science`: this module composes
 * `enzyme-site-search` (sites plus Dam/Dcm/EcoKI methylation-blocked cuts) and
 * `cloning-digest` (fragments with explicit end chemistry), and turns their
 * validated output into table rows. No recognition match, cut position, fragment
 * boundary, length or end sequence is computed here. A circular scan wraps by
 * folding the operation's own coordinates back into the molecule, so an
 * origin-spanning site is one row; it is never a second site search.
 *
 * The enzyme selector is the full 612-record `fullEnzymeDefinitions()` catalog.
 * The map's cut labels, the site table and the digest all read the session's
 * one selection over that catalog; the statement lives in
 * `enzyme-catalog-note.ts` and is rendered by the Enzymes view.
 *
 * Selection is session state in the app shell. Named user sets are persisted
 * through the existing settings service (`enzymeSets.userSets`); this module
 * owns only the pure catalogue, set and row operations.
 */
import type { JsonObject, MoleculeDocument, ScienceEngine, ScienceResult } from "@slapgene/core";
import {
  type EnzymeDefinition,
  type BlockedCut,
  type CloningDigestOutput,
  type DigestFragment,
  type DnaEnd,
  type EnzymeSiteSearchOutput,
  type ExcludedEnzymeRecord,
  type RestrictionSite,
  EXCLUDED_ENZYME_RECORDS,
  createSlapGeneScienceEngine,
  fullEnzymeDefinitions,
  geometryOf,
  openEnzymeDefinitions,
  type MethylationSource,
} from "@slapgene/science";

import { createPayloadFromProduct, type ScienceProduct } from "../../shared/document-creation";
import {
  SETTINGS_ENZYME_SET_LIMITS,
  type CreateDocumentPayload,
  type EnzymeSetEntry,
} from "../../shared/ipc";

export type { EnzymeSetEntry } from "../../shared/ipc";

/** The full shipped digest catalog, in catalog order. */
export const ENZYME_CATALOG: readonly EnzymeDefinition[] = fullEnzymeDefinitions();
export const ENZYME_CATALOG_SIZE = ENZYME_CATALOG.length;

/** The curated 16-record catalog, retained for the surfaces that still use it. */
export const CURATED_ENZYME_CATALOG: readonly EnzymeDefinition[] = openEnzymeDefinitions();

/** The eleven `is_cut_twice` records the science refuses by name. */
export const EXCLUDED_ENZYMES: readonly ExcludedEnzymeRecord[] = EXCLUDED_ENZYME_RECORDS;

/**
 * The built-in default set: the curated catalog's 14 six-base-or-longer
 * cutters, in full-catalog order.
 *
 * A new document must show restriction sites without the user choosing
 * anything (SnapGene opens with a default set), and the map, Enzymes view and
 * digest must agree. The default stays the 14 common six-base cutters rather than
 * every six-base entry in the 612-record database: the database's longer tail of
 * rare and degenerate cutters would flood a small map with labels, so it stays
 * one search away. The set is session state; only named user sets persist, and
 * clearing the selection explicitly draws nothing.
 */
const COMMON_SIX_BASE_NAMES = new Set(
  CURATED_ENZYME_CATALOG.filter((enzyme) => enzyme.site.length >= 6).map((enzyme) => enzyme.name),
);

export const DEFAULT_ENZYME_SELECTION: readonly string[] = ENZYME_CATALOG.filter((enzyme) =>
  COMMON_SIX_BASE_NAMES.has(enzyme.name),
).map((enzyme) => enzyme.name);

export const DEFAULT_ENZYME_SET_NAME = "Common cutters" as const;

const COMMON_ENZYME_SET: EnzymeSetEntry = Object.freeze({
  name: DEFAULT_ENZYME_SET_NAME,
  enzymes: DEFAULT_ENZYME_SELECTION,
});

/** The built-in sets shown in the picker; they are not stored in settings. */
export function builtInEnzymeSets(): readonly EnzymeSetEntry[] {
  return [COMMON_ENZYME_SET];
}

/** Settings bound for a named set; the validator and picker share one object. */
export const ENZYME_SET_LIMITS = SETTINGS_ENZYME_SET_LIMITS;

export type EnzymeSetSaveResult =
  | { readonly ok: true; readonly sets: readonly EnzymeSetEntry[] }
  | EnzymeAnalysisFailure;

/**
 * Replace a same-name set (case-insensitive), otherwise append, and normalise
 * only the saved selection.
 *
 * Existing sets are carried through unchanged: a stored name the catalogue no
 * longer contains (or a now-excluded double cutter) must stay visible to the
 * picker's apply refusal instead of being silently stripped by an unrelated
 * save.
 */
export function saveEnzymeSet(
  userSets: readonly EnzymeSetEntry[],
  name: string,
  selected: readonly string[],
): EnzymeSetSaveResult {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: "enzyme-set.empty-name",
      message: "Give the set a name before saving it",
    };
  }
  if (trimmed.length > ENZYME_SET_LIMITS.maxNameLength) {
    return {
      ok: false,
      code: "enzyme-set.name-too-long",
      message: `A set name must be at most ${String(ENZYME_SET_LIMITS.maxNameLength)} characters`,
    };
  }
  const enzymes = normaliseEnzymeSelection(selected);
  if (enzymes.length === 0) {
    return {
      ok: false,
      code: "enzyme-set.empty-selection",
      message: "Select at least one catalog enzyme before saving a set",
    };
  }
  const existing = userSets.findIndex((set) => set.name.toLowerCase() === trimmed.toLowerCase());
  const saved: EnzymeSetEntry = { name: trimmed, enzymes };
  const next =
    existing === -1
      ? [...userSets, saved]
      : userSets.map((set, index) => (index === existing ? saved : set));
  if (next.length > ENZYME_SET_LIMITS.maxSets) {
    return {
      ok: false,
      code: "enzyme-set.limit",
      message: `At most ${String(ENZYME_SET_LIMITS.maxSets)} named enzyme sets are supported`,
    };
  }
  return { ok: true, sets: next };
}

/** A stored set applied to the session, or the reason it cannot be. */
export type EnzymeSetOutcome =
  | { readonly ok: true; readonly enzymes: readonly string[] }
  | EnzymeAnalysisFailure;

/**
 * Resolve a stored set without silently dropping a name.
 *
 * A double cutter persisted by an older file is refused with the science
 * operation's own wording; an unknown name is refused by this module. Both keep
 * the current selection unchanged rather than applying a partial set.
 */
export function applyEnzymeSet(set: EnzymeSetEntry): EnzymeSetOutcome {
  const excluded = doubleCutterRefusal(set.enzymes);
  if (excluded !== null) return excluded;
  const unknown = unrecognisedEnzymeNames(set.enzymes);
  if (unknown.length > 0) {
    return {
      ok: false,
      code: "enzyme-set.unknown-enzyme",
      message: `The set names ${unknown.map((name) => JSON.stringify(name)).join(", ")}, which ${
        unknown.length === 1 ? "is" : "are"
      } not in the ${String(ENZYME_CATALOG_SIZE)}-enzyme catalog; nothing was applied`,
    };
  }
  const enzymes = normaliseEnzymeSelection(set.enzymes);
  if (enzymes.length === 0) {
    return {
      ok: false,
      code: "enzyme-set.empty-selection",
      message: "The set contains no catalog enzyme; nothing was applied",
    };
  }
  return { ok: true, enzymes };
}

/** The exact science refusal message for a `is_cut_twice` name. */
export function doubleCutterMessage(name: string): string | null {
  const record = EXCLUDED_ENZYMES.find(
    (candidate) => candidate.name.toLowerCase() === name.toLowerCase(),
  );
  if (record === undefined) return null;
  return `${record.name} cuts twice at two recognition-adjacent positions (${record.elucidate}); a single {cutFwd, cutRev} pair cannot represent it`;
}

/** The excluded record matching a typed name exactly, or null. */
export function findExcludedEnzyme(name: string): ExcludedEnzymeRecord | null {
  return (
    EXCLUDED_ENZYMES.find(
      (candidate) => candidate.name.toLowerCase() === name.trim().toLowerCase(),
    ) ?? null
  );
}

/** A named refusal when any requested name is a double cutter. */
export function doubleCutterRefusal(names: readonly string[]): EnzymeAnalysisFailure | null {
  for (const name of names) {
    const message = doubleCutterMessage(name);
    if (message !== null) {
      return { ok: false, code: "enzyme.double-cutter", message };
    }
  }
  return null;
}

/** Names that are neither in the catalog nor a named double-cutter refusal. */
export function unrecognisedEnzymeNames(names: readonly string[]): readonly string[] {
  const known = new Set(ENZYME_CATALOG.map((enzyme) => enzyme.name));
  return names.filter((name) => !known.has(name) && doubleCutterMessage(name) === null);
}

/** Choose the catalog enzymes whose name or recognition site matches `query`. */
export function filterEnzymeChoices(
  query: string,
  enzymes: readonly EnzymeDefinition[] = ENZYME_CATALOG,
): readonly EnzymeDefinition[] {
  const needle = query.trim().toUpperCase();
  if (needle.length === 0) return enzymes;
  return enzymes.filter(
    (enzyme) =>
      enzyme.name.toUpperCase().includes(needle) || enzyme.site.toUpperCase().includes(needle),
  );
}

export function allEnzymeNames(): readonly string[] {
  return ENZYME_CATALOG.map((enzyme) => enzyme.name);
}

/** Keep only catalog names, in catalog order, so request order is stable. */
export function normaliseEnzymeSelection(selected: readonly string[]): readonly string[] {
  const wanted = new Set(selected);
  return ENZYME_CATALOG.filter((enzyme) => wanted.has(enzyme.name)).map((enzyme) => enzyme.name);
}

export function toggleEnzymeSelection(
  selected: readonly string[],
  name: string,
): readonly string[] {
  const wanted = new Set(selected);
  if (wanted.has(name)) wanted.delete(name);
  else wanted.add(name);
  return normaliseEnzymeSelection([...wanted]);
}

export function selectedEnzymeCount(selected: readonly string[]): number {
  return normaliseEnzymeSelection(selected).length;
}

/** The selected catalog definitions a science request receives. */
export function selectedEnzymeDefinitions(
  selected: readonly string[],
): readonly EnzymeDefinition[] {
  const wanted = new Set(normaliseEnzymeSelection(selected));
  return ENZYME_CATALOG.filter((enzyme) => wanted.has(enzyme.name));
}

export function methylationSources(document: MoleculeDocument): readonly MethylationSource[] {
  const sources: MethylationSource[] = [];
  if (document.methylation.dam) sources.push("dam");
  if (document.methylation.dcm) sources.push("dcm");
  if (document.methylation.ecoki) sources.push("ecoki");
  return sources;
}

let sharedEngine: ScienceEngine | null = null;

/** The renderer's one in-process science engine; no IPC boundary. */
export function enzymeScienceEngine(): ScienceEngine {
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

export interface EnzymeAnalysisFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): EnzymeAnalysisFailure {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

function sequenceInput(document: MoleculeDocument) {
  return {
    kind: "sequence" as const,
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
    residues: document.residues,
  };
}

function guardDocument(document: MoleculeDocument): EnzymeAnalysisFailure | null {
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "enzyme.unsupported-molecule",
      message: `Restriction analysis needs a DNA document; this document is ${document.molecule.toUpperCase()}`,
    };
  }
  if (document.residues.length === 0) {
    return {
      ok: false,
      code: "enzyme.empty-document",
      message: "The active document has no residues to analyse",
    };
  }
  return null;
}

export interface EnzymeSiteRow {
  readonly id: string;
  readonly enzyme: string;
  /** 0-based top-strand nick reported by the science operation, folded into a circle. */
  readonly cut: number;
  /** 1-based cut position for display. */
  readonly cutPosition: number;
  /** 0-based recognition-site start, folded into the molecule. */
  readonly position: number;
  /** 1-based first base of the recognition site. */
  readonly siteStartPosition: number;
  /** 1-based last base of the recognition site, folded across a circular origin. */
  readonly siteEndPosition: number;
  /** True when the recognition site itself crosses a circular origin. */
  readonly wrapsOrigin: boolean;
  readonly recognitionSequence: string;
  readonly strand: 1 | -1;
  readonly strandLabel: "top" | "bottom";
  readonly overhang: EnzymeDefinition["overhang"];
  readonly overhangLabel: string;
  /** True when a documented methylation source covers one of the site's nicks. */
  readonly blocked: boolean;
}

export interface EnzymeSiteAnalysis {
  readonly ok: true;
  readonly rows: readonly EnzymeSiteRow[];
  readonly siteCount: number;
  readonly blockedSiteCount: number;
  readonly enzymeNames: readonly string[];
  /** Sites per enzyme, including sites blocked by methylation. */
  readonly siteCounts: Readonly<Record<string, number>>;
  readonly blockedCuts: readonly BlockedCut[];
  /** Selected enzymes with no recognition site in this document, in catalog order. */
  readonly noncutters: readonly EnzymeNoncutterRow[];
  readonly noncutterCount: number;
  /** One overview row per selected enzyme, including the noncutters. */
  readonly overview: readonly EnzymeOverviewRow[];
  /** Sites whose recognition sequence crosses a circular origin, counted once. */
  readonly wrappedSiteCount: number;
}

export type EnzymeSiteOutcome = EnzymeSiteAnalysis | EnzymeAnalysisFailure;

/** Fold a raw coordinate into `[0, size)` without inventing a second site. */
function foldCircular(value: number, size: number): number {
  const remainder = value % size;
  return remainder < 0 ? remainder + size : remainder;
}

/** The document geometry a site row is folded onto; absent means a raw linear read. */
export interface EnzymeSiteGeometry {
  readonly length: number;
  readonly circular: boolean;
}

/**
 * Build 1-based display rows from science sites without recomputing cuts.
 *
 * A site's `cut` is the operation's own 0-based nick; this function only folds a
 * circular coordinate back into the molecule and labels the site span. The
 * caller must pass sites already reduced to one occurrence per site (see
 * `computeEnzymeSites`), so a site that crosses the origin is one row.
 */
export function buildEnzymeSiteRows(
  sites: readonly RestrictionSite[],
  enzymes: readonly EnzymeDefinition[],
  blockedCuts: readonly BlockedCut[] = [],
  geometry?: EnzymeSiteGeometry,
): readonly EnzymeSiteRow[] {
  const size = geometry === undefined || geometry.length <= 0 ? 0 : geometry.length;
  const context: SiteRowContext = {
    byName: new Map(enzymes.map((enzyme) => [enzyme.name, enzyme])),
    blocked: new Set(blockedCuts.map((cut) => `${cut.enzyme}:${String(cut.cut)}`)),
    size,
    circular: geometry?.circular === true && size > 0,
  };
  return sites.map((site) => enzymeSiteRow(site, context));
}

/** The catalogue lookup, blocked-cut set and geometry one site row folds onto. */
interface SiteRowContext {
  readonly byName: ReadonlyMap<string, EnzymeDefinition>;
  readonly blocked: ReadonlySet<string>;
  readonly size: number;
  readonly circular: boolean;
}

/** Fold a coordinate into the molecule when it is circular, else keep it raw. */
function foldIfCircular(value: number, context: SiteRowContext): number {
  return context.circular ? foldCircular(value, context.size) : value;
}

/** The 1-based last base of the site's recognition sequence. */
function siteEndPositionOf(position: number, siteLength: number, context: SiteRowContext): number {
  if (!context.circular) return position + siteLength;
  return foldCircular(position + siteLength - 1, context.size) + 1;
}

/** True when either strand's nick carries a blocked cut. */
function siteBlocked(
  site: RestrictionSite,
  enzyme: EnzymeDefinition,
  position: number,
  cut: number,
  context: SiteRowContext,
): boolean {
  const foldedSite: RestrictionSite = { ...site, position, cut };
  const nick = geometryOf(foldedSite, enzyme);
  const top = foldIfCircular(nick.top, context);
  const bottom = foldIfCircular(nick.bottom, context);
  return (
    context.blocked.has(`${site.enzyme}:${String(top)}`) ||
    context.blocked.has(`${site.enzyme}:${String(bottom)}`)
  );
}

/** The catalogue-derived display fields, with the blank row a missing enzyme gets. */
function enzymeDefaults(enzyme: EnzymeDefinition | undefined): {
  readonly siteLength: number;
  readonly recognitionSequence: string;
  readonly overhang: EnzymeDefinition["overhang"];
  readonly overhangLabel: string;
} {
  if (enzyme === undefined) {
    return { siteLength: 0, recognitionSequence: "", overhang: "blunt", overhangLabel: "blunt" };
  }
  return {
    siteLength: enzyme.site.length,
    recognitionSequence: enzyme.site,
    overhang: enzyme.overhang,
    overhangLabel: enzyme.overhang,
  };
}

/** One display row for a science site. */
function enzymeSiteRow(site: RestrictionSite, context: SiteRowContext): EnzymeSiteRow {
  const enzyme = context.byName.get(site.enzyme);
  const defaults = enzymeDefaults(enzyme);
  const position = foldIfCircular(site.position, context);
  const cut = foldIfCircular(site.cut, context);
  const siteLength = defaults.siteLength;
  const wrapped = context.circular && siteLength > 0 && position + siteLength > context.size;
  const blockedSite = enzyme !== undefined && siteBlocked(site, enzyme, position, cut, context);
  return {
    id: `${site.enzyme}:${String(site.strand)}:${String(position)}:${String(cut)}`,
    enzyme: site.enzyme,
    cut,
    cutPosition: cut + 1,
    position,
    siteStartPosition: position + 1,
    siteEndPosition:
      siteLength === 0 ? position + 1 : siteEndPositionOf(position, siteLength, context),
    wrapsOrigin: wrapped,
    recognitionSequence: defaults.recognitionSequence,
    strand: site.strand,
    strandLabel: site.strand === 1 ? "top" : "bottom",
    overhang: defaults.overhang,
    overhangLabel: defaults.overhangLabel,
    blocked: blockedSite,
  };
}

/** A chosen enzyme the document's site search found no site for. */
export interface EnzymeNoncutterRow {
  readonly id: string;
  readonly enzyme: string;
  readonly recognitionSequence: string;
}

/** One cut inside the per-enzyme site overview. */
export interface EnzymeSitePosition {
  /** The site row this mark selects and highlights. */
  readonly id: string;
  readonly cutPosition: number;
  readonly siteStartPosition: number;
  readonly siteEndPosition: number;
  readonly strandLabel: "top" | "bottom";
  readonly wrapsOrigin: boolean;
  /** Numbers presentation text: the 1-based cut, plus the wrapping site span. */
  readonly positionLabel: string;
  /** Lines presentation tooltip and accessible label. */
  readonly lineLabel: string;
}

/** One selected enzyme in the site overview; a noncutter has no positions. */
export interface EnzymeOverviewRow {
  readonly id: string;
  readonly enzyme: string;
  readonly recognitionSequence: string;
  readonly cutCount: number;
  readonly positions: readonly EnzymeSitePosition[];
  /** Numbers presentation for the whole row: `none` or the 1-based cuts. */
  readonly positionsLabel: string;
}

function positionOf(row: EnzymeSiteRow): EnzymeSitePosition {
  const wrapNote = row.wrapsOrigin
    ? `site ${String(row.siteStartPosition)}–${String(row.siteEndPosition)}, wraps origin`
    : `site ${String(row.siteStartPosition)}–${String(row.siteEndPosition)}`;
  return {
    id: row.id,
    cutPosition: row.cutPosition,
    siteStartPosition: row.siteStartPosition,
    siteEndPosition: row.siteEndPosition,
    strandLabel: row.strandLabel,
    wrapsOrigin: row.wrapsOrigin,
    positionLabel: row.wrapsOrigin
      ? `${String(row.cutPosition)} (${wrapNote})`
      : String(row.cutPosition),
    lineLabel: `cut ${String(row.cutPosition)}, ${row.strandLabel} strand, ${wrapNote}`,
  };
}

/** Group site rows into the per-enzyme overview, in the requested enzyme order. */
export function buildEnzymeOverview(
  enzymes: readonly EnzymeDefinition[],
  rows: readonly EnzymeSiteRow[],
): readonly EnzymeOverviewRow[] {
  const byEnzyme = new Map<string, EnzymeSiteRow[]>();
  for (const row of rows) {
    const list = byEnzyme.get(row.enzyme);
    if (list === undefined) byEnzyme.set(row.enzyme, [row]);
    else list.push(row);
  }
  return enzymes.map((enzyme) => {
    const positions = (byEnzyme.get(enzyme.name) ?? [])
      .slice()
      .sort((left, right) => left.cutPosition - right.cutPosition)
      .map(positionOf);
    return {
      id: `overview:${enzyme.name}`,
      enzyme: enzyme.name,
      recognitionSequence: enzyme.site,
      cutCount: positions.length,
      positions,
      positionsLabel:
        positions.length === 0 ? "none" : positions.map((entry) => entry.positionLabel).join(", "),
    };
  });
}

/** Sortable overview columns; `distance` and `visibility` are popup modes. */
export type EnzymeSortKey = "enzyme" | "sites" | "location";
export type EnzymeSortMode = EnzymeSortKey | "distance" | "visibility";
export type EnzymeSortDirection = "ascending" | "descending";

export interface EnzymeSortState {
  readonly key: EnzymeSortMode;
  readonly direction: EnzymeSortDirection;
}

/** The overview's opening order: enzyme name, ascending. */
export const DEFAULT_ENZYME_SORT: EnzymeSortState = Object.freeze({
  key: "enzyme",
  direction: "ascending",
});

/** A header click: a new column starts ascending, the active one flips. */
export function nextEnzymeSort(current: EnzymeSortState, key: EnzymeSortKey): EnzymeSortState {
  if (current.key !== key) return { key, direction: "ascending" };
  return {
    key,
    direction: current.direction === "ascending" ? "descending" : "ascending",
  };
}

/** The sort popup's commands; expansion is table state, not a sort. */
export type EnzymePopupAction = "expand-all" | "collapse-all" | "sort-distance" | "sort-visibility";

export const ENZYME_POPUP_ACTIONS: readonly EnzymePopupAction[] = Object.freeze([
  "expand-all",
  "collapse-all",
  "sort-distance",
  "sort-visibility",
]);

/** The sort a popup command selects, or null when the command expands rows. */
export function enzymePopupSort(action: EnzymePopupAction): EnzymeSortState | null {
  switch (action) {
    case "sort-distance":
      return { key: "distance", direction: "ascending" };
    case "sort-visibility":
      return { key: "visibility", direction: "ascending" };
    default:
      return null;
  }
}

/** What the ordering needs beyond the rows themselves; both are shell state. */
export interface EnzymeOrderOptions {
  /** 1-based selection start the distance sort measures from. */
  readonly selectionStart?: number | null;
  /** The session's hidden-enzyme set; a hidden enzyme still has a row. */
  readonly hiddenEnzymes?: readonly string[];
}

function enzymeNameCompare(left: string, right: string): number {
  return left.localeCompare(right, undefined, { sensitivity: "base" });
}

/** The 1-based first cut, or null when the enzyme has no site. */
function firstCutPosition(row: EnzymeOverviewRow): number | null {
  const first = row.positions[0];
  return first === undefined ? null : first.cutPosition;
}

/** Distance from the 1-based selection point to the enzyme's nearest cut. */
function nearestCutDistance(row: EnzymeOverviewRow, selectionStart: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const position of row.positions) {
    nearest = Math.min(nearest, Math.abs(position.cutPosition - selectionStart));
  }
  return nearest;
}

function enzymeColumnCompare(
  left: EnzymeOverviewRow,
  right: EnzymeOverviewRow,
  key: Exclude<EnzymeSortMode, "visibility">,
  selectionStart: number | null,
): number {
  switch (key) {
    case "enzyme":
      return enzymeNameCompare(left.enzyme, right.enzyme);
    case "sites":
      return left.cutCount - right.cutCount;
    case "location": {
      // A noncutter has no cut to place, so it sorts after every cutting row
      // and its distance is unbounded rather than invented as position 0.
      const leftCut = firstCutPosition(left);
      const rightCut = firstCutPosition(right);
      return (leftCut ?? Number.POSITIVE_INFINITY) - (rightCut ?? Number.POSITIVE_INFINITY);
    }
    default: {
      if (selectionStart === null) return enzymeNameCompare(left.enzyme, right.enzyme);
      const leftDistance = nearestCutDistance(left, selectionStart);
      const rightDistance = nearestCutDistance(right, selectionStart);
      return leftDistance === rightDistance
        ? enzymeNameCompare(left.enzyme, right.enzyme)
        : leftDistance - rightDistance;
    }
  }
}

/**
 * Order the site overview for the active sort, stably.
 *
 * The science rows supply each enzyme's cuts and cut count; this function only
 * chooses an order. Distance is `min |cut - selectionStart|` across the enzyme's
 * sites and falls back to the enzyme name when the shell reports no selection
 * start. Visibility groups visible enzymes before hidden ones and then orders by
 * name; the direction flips the visible/hidden grouping while the name tie-break
 * stays ascending. Equal site counts and equal first cuts keep the incoming
 * order, so a render never shuffles those rows.
 */
export function orderEnzymeRows(
  rows: readonly EnzymeOverviewRow[],
  sort: EnzymeSortState,
  options: EnzymeOrderOptions = {},
): readonly EnzymeOverviewRow[] {
  const factor = sort.direction === "ascending" ? 1 : -1;
  const selectionStart = options.selectionStart ?? null;
  const hidden = new Set(options.hiddenEnzymes ?? []);
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      let comparison: number;
      if (sort.key === "visibility") {
        const rank = (row: EnzymeOverviewRow): number => (hidden.has(row.enzyme) ? 1 : 0);
        const rankComparison = (rank(left.row) - rank(right.row)) * factor;
        comparison =
          rankComparison !== 0
            ? rankComparison
            : enzymeNameCompare(left.row.enzyme, right.row.enzyme);
      } else {
        comparison = enzymeColumnCompare(left.row, right.row, sort.key, selectionStart) * factor;
      }
      return comparison !== 0 ? comparison : left.index - right.index;
    })
    .map((entry) => entry.row);
}

/** Toggle one enzyme's visibility without disturbing the rest of the set. */
export function toggleHiddenEnzyme(hidden: readonly string[], name: string): readonly string[] {
  if (hidden.includes(name)) return hidden.filter((entry) => entry !== name);
  return [...hidden, name];
}

/** The chosen enzymes with no site, in catalog order, with their recognition site. */
export function buildNoncutterRows(
  enzymes: readonly EnzymeDefinition[],
  rows: readonly EnzymeSiteRow[],
): readonly EnzymeNoncutterRow[] {
  const cutting = new Set(rows.map((row) => row.enzyme));
  return enzymes
    .filter((enzyme) => !cutting.has(enzyme.name))
    .map((enzyme) => ({
      id: `noncutter:${enzyme.name}`,
      enzyme: enzyme.name,
      recognitionSequence: enzyme.site,
    }));
}

/**
 * One persistently highlighted restriction site.
 *
 * The record is a display reference, not a document edit: it carries what the
 * table, History and save paths must never change, and is keyed by the site
 * row's own id so a highlight is per site rather than per enzyme.
 */
export interface EnzymeSiteHighlight {
  readonly id: string;
  readonly enzyme: string;
  readonly cutPosition: number;
  readonly strandLabel: "top" | "bottom";
}

/** Session highlight state, scoped to the document it was recorded on. */
export interface EnzymeHighlightState {
  readonly documentId: string | null;
  readonly sites: readonly EnzymeSiteHighlight[];
}

export const EMPTY_ENZYME_HIGHLIGHTS: EnzymeHighlightState = Object.freeze({
  documentId: null,
  sites: [] as readonly EnzymeSiteHighlight[],
});

/**
 * Clear the whole highlight set when the active document changes.
 *
 * Highlight state belongs to one document; switching away drops it instead of
 * re-attaching the old sites to a new molecule.
 */
export function ensureHighlightDocument(
  state: EnzymeHighlightState,
  documentId: string | null,
): EnzymeHighlightState {
  if (state.documentId === documentId) return state;
  return { documentId, sites: [] };
}

/** Add the given site rows to the document's highlight set, once each. */
export function highlightSiteRows(
  state: EnzymeHighlightState,
  documentId: string | null,
  rows: readonly EnzymeSiteRow[],
): { readonly state: EnzymeHighlightState; readonly added: number } {
  if (documentId === null) return { state, added: 0 };
  const base = ensureHighlightDocument(state, documentId);
  const seen = new Set(base.sites.map((site) => site.id));
  const added: EnzymeSiteHighlight[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    added.push({
      id: row.id,
      enzyme: row.enzyme,
      cutPosition: row.cutPosition,
      strandLabel: row.strandLabel,
    });
  }
  if (added.length === 0) return { state: base, added: 0 };
  return { state: { documentId, sites: [...base.sites, ...added] }, added: added.length };
}

/** Remove the named highlights, leaving every other site highlighted. */
export function clearHighlightedSites(
  state: EnzymeHighlightState,
  ids: readonly string[],
): EnzymeHighlightState {
  if (ids.length === 0) return state;
  const remove = new Set(ids);
  const sites = state.sites.filter((site) => !remove.has(site.id));
  if (sites.length === state.sites.length) return state;
  return { documentId: state.documentId, sites };
}

/** Remove every highlight but keep the document scope. */
export function clearAllHighlights(state: EnzymeHighlightState): EnzymeHighlightState {
  if (state.sites.length === 0) return state;
  return { documentId: state.documentId, sites: [] };
}

/** The highlighted site ids, for marking rows without scanning the list per row. */
export function highlightedSiteIds(state: EnzymeHighlightState): ReadonlySet<string> {
  return new Set(state.sites.map((site) => site.id));
}

/**
 * Reduce a doubled-sequence scan to one occurrence per site on the circle.
 *
 * The science site search scans a residue string linearly, exactly as the legacy
 * service did; it owns every recognition match and cut. A circular document is
 * therefore scanned as `residues + residues`, which is the same circle written
 * twice: a site that crosses the origin is seen in full instead of being missed,
 * and a site wholly inside the molecule is seen twice. Keeping only the first
 * copy (`position < size`) and folding its cut back into the molecule leaves one
 * row per site, origin-spanning included.
 */
function foldCircularScan(
  sites: readonly RestrictionSite[],
  blockedCuts: readonly BlockedCut[],
  size: number,
): { readonly sites: readonly RestrictionSite[]; readonly blockedCuts: readonly BlockedCut[] } {
  const kept: RestrictionSite[] = [];
  const seen = new Set<string>();
  for (const site of sites) {
    if (site.position < 0 || site.position >= size) continue;
    const key = `${site.enzyme}:${String(site.strand)}:${String(site.position)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ ...site, cut: foldCircular(site.cut, size) });
  }
  kept.sort((left, right) => left.cut - right.cut);
  const blocked = new Map<string, BlockedCut>();
  for (const cut of blockedCuts) {
    const folded = foldCircular(cut.cut, size);
    blocked.set(`${cut.enzyme}:${String(folded)}`, { enzyme: cut.enzyme, cut: folded });
  }
  return { sites: kept, blockedCuts: [...blocked.values()] };
}

/**
 * Run `enzyme-site-search` for the selected enzymes.
 *
 * The document's Dam/Dcm/EcoKI flags cross unchanged as `methylationSources`,
 * so the science operation, not this module, decides which cuts are blocked.
 * Its named refusal (including a non-palindromic site under methylation) is
 * returned instead of dropping the enzyme.
 *
 * A circular document is scanned as one full extra turn so an origin-spanning
 * site is one row rather than zero or two; the fold is coordinate arithmetic on
 * the operation's own output, never a second site search. The result also names
 * the selected enzymes with no site and groups the rows into the site overview.
 */
export async function computeEnzymeSites(
  engine: ScienceEngine,
  document: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
): Promise<EnzymeSiteOutcome> {
  const guard = guardDocument(document);
  if (guard !== null) return guard;
  const size = document.residues.length;
  const circular = document.topology === "circular" && size > 1;
  const enzymeNames = enzymes.map((enzyme) => enzyme.name);
  const input = sequenceInput(document);
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "enzyme-site-search",
    operation: "enzyme-site-search",
    capabilityVersion: capabilityVersion(engine, "enzyme-site-search"),
    parameters: { enzymes, methylationSources: methylationSources(document) },
    inputs: [circular ? { ...input, residues: document.residues + document.residues } : input],
  });
  if (result.status !== "ok") return failureFrom(result);
  const output = result.outputs[0]?.value as unknown as EnzymeSiteSearchOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The site search returned no output",
    };
  }
  const scan = circular
    ? foldCircularScan(output.sites, output.blockedCuts, size)
    : { sites: output.sites, blockedCuts: output.blockedCuts };
  const rows = buildEnzymeSiteRows(scan.sites, enzymes, scan.blockedCuts, {
    length: size,
    circular,
  });
  const siteCounts: Record<string, number> = {};
  for (const row of rows) {
    siteCounts[row.enzyme] = (siteCounts[row.enzyme] ?? 0) + 1;
  }
  const noncutters = buildNoncutterRows(enzymes, rows);
  return {
    ok: true,
    rows,
    siteCount: rows.length,
    blockedSiteCount: rows.filter((row) => row.blocked).length,
    enzymeNames,
    siteCounts,
    blockedCuts: scan.blockedCuts,
    noncutters,
    noncutterCount: noncutters.length,
    overview: buildEnzymeOverview(enzymes, rows),
    wrappedSiteCount: rows.filter((row) => row.wrapsOrigin).length,
  };
}

function formatDnaEnd(end: DnaEnd): string {
  if (end.kind === "blunt") return "blunt";
  return `${end.kind} ${end.sequence}`;
}

export interface DigestFragmentRow {
  readonly id: string;
  readonly index: number;
  /** 0-based raw fragment boundaries exactly as the science returned them. */
  readonly start: number;
  readonly end: number;
  /** 1-based display boundaries; circular positions are folded into the molecule. */
  readonly startPosition: number;
  readonly endPosition: number;
  readonly length: number;
  /** The fragment's residues exactly as the science returned them. */
  readonly residues: string;
  /** A circular fragment that spans the origin; ending at it is not a wrap. */
  readonly wrapped: boolean;
  readonly rangeLabel: string;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
  readonly leftEndLabel: string;
  readonly rightEndLabel: string;
  readonly fragment: DigestFragment;
}

/** Fold a raw circular coordinate (possibly negative or one turn past) into [0, size). */
function foldCircularPosition(value: number, size: number): number {
  const remainder = value % size;
  return remainder < 0 ? remainder + size : remainder;
}

/**
 * Map science fragments to display rows from the operation's `length`.
 *
 * A raw `start`/`end` pair is a pair of cut coordinates, not a display range:
 * a Type IIS cut can sit before the origin or more than one turn past it, and a
 * circular fragment can end before it starts. The display range is therefore
 * derived from the raw `start` folded into the molecule plus the returned
 * `length`; `end` is never assumed to be inside `[0, size)` or after `start`.
 * The residues are carried through unchanged.
 */
export function buildDigestFragmentRows(
  fragments: readonly DigestFragment[],
  topology: "linear" | "circular",
  moleculeLength: number,
): readonly DigestFragmentRow[] {
  const size = moleculeLength > 0 ? moleculeLength : 1;
  const circular = topology === "circular";
  return fragments.map((fragment, index) => digestFragmentRow(fragment, index, circular, size));
}

/** True when the fragment's display range runs through the origin. */
function fragmentWrapped(
  fragment: DigestFragment,
  startPosition: number,
  circular: boolean,
  size: number,
): boolean {
  if (!circular || fragment.length === 0) return false;
  return (
    fragment.length >= size ||
    startPosition - 1 + fragment.length - 1 >= size ||
    (fragment.start === 0 && fragment.end === 0 && fragment.length === size)
  );
}

/** One display row for a science digest fragment. */
function digestFragmentRow(
  fragment: DigestFragment,
  index: number,
  circular: boolean,
  size: number,
): DigestFragmentRow {
  const startPosition = circular
    ? foldCircularPosition(fragment.start, size) + 1
    : fragment.start + 1;
  const endPosition =
    fragment.length === 0
      ? startPosition
      : circular
        ? foldCircularPosition(startPosition - 1 + fragment.length - 1, size) + 1
        : startPosition + fragment.length - 1;
  const wrapped = fragmentWrapped(fragment, startPosition, circular, size);
  const rangeLabel = wrapped
    ? `${String(startPosition)}–${String(endPosition)} (wraps origin)`
    : `${String(startPosition)}–${String(endPosition)}`;
  return {
    id: `fragment:${String(index + 1)}:${String(fragment.start)}-${String(fragment.end)}`,
    index: index + 1,
    start: fragment.start,
    end: fragment.end,
    startPosition,
    endPosition,
    length: fragment.length,
    residues: fragment.residues,
    wrapped,
    rangeLabel,
    leftEnd: fragment.leftEnd,
    rightEnd: fragment.rightEnd,
    leftEndLabel: formatDnaEnd(fragment.leftEnd),
    rightEndLabel: formatDnaEnd(fragment.rightEnd),
    fragment,
  };
}

/** One fragment in the overview's segmented bar; the width is presentation only. */
export interface EnzymeFragmentSegment {
  readonly id: string;
  readonly length: number;
  readonly percent: number;
  readonly rangeLabel: string;
}

/** The expanded row's fragment view for one enzyme, built from science lengths. */
export interface EnzymeFragmentBar {
  readonly enzyme: string;
  readonly fragmentCount: number;
  readonly totalLength: number;
  readonly sizes: readonly number[];
  readonly segments: readonly EnzymeFragmentSegment[];
  readonly summary: string;
}

/**
 * Present one enzyme's digest fragments as a segmented bar.
 *
 * Fragment counts, lengths and ranges come from `cloning-digest` rows; this
 * function only converts the lengths into layout percentages and names the
 * empty states. A circular molecule cut once is one fragment (the linearized
 * molecule) and a noncutter has no fragments to show.
 */
export function buildEnzymeFragmentBar(
  enzyme: string,
  rows: readonly DigestFragmentRow[],
  topology: "linear" | "circular",
  siteCount: number,
): EnzymeFragmentBar {
  const sizes = rows.map((row) => row.length);
  const totalLength = sizes.reduce((sum, length) => sum + length, 0);
  const segments = rows.map((row) => ({
    id: row.id,
    length: row.length,
    percent: totalLength > 0 ? (row.length / totalLength) * 100 : 0,
    rangeLabel: row.rangeLabel,
  }));
  let summary: string;
  if (siteCount === 0) {
    summary = `No ${enzyme} recognition site in this document, so there are no fragments.`;
  } else if (rows.length === 0) {
    summary = `cloning-digest returned no fragment for ${enzyme}.`;
  } else if (topology === "circular" && rows.length === 1) {
    summary = `1 fragment: the circular molecule is linearized at the ${enzyme} cut.`;
  } else {
    summary = `${String(rows.length)} fragments for the ${topology} document.`;
  }
  return { enzyme, fragmentCount: rows.length, totalLength, sizes, segments, summary };
}

/**
 * The row tooltip's facts, assembled from the science's own record.
 *
 * Overhang, recognition length, cut offsets and site count are catalog and
 * site-search facts; the methylation warning is derived from the document's
 * declared sources and the row's blocked flag, which `enzyme-site-search`
 * computed. Star activity and site regeneration are not modelled by the catalog,
 * so each is reported as a named absence instead of an invented warning.
 */
export interface EnzymeTooltipFacts {
  readonly enzyme: string;
  readonly overhangLabel: string;
  readonly recognitionSequence: string;
  readonly recognitionLength: number;
  readonly siteCount: number;
  readonly blockedSiteCount: number;
  /** 0-based offsets from the site start where the two nicks fall. */
  readonly topCutOffset: number;
  readonly bottomCutOffset: number;
  readonly warnings: readonly string[];
}

function formatOverhang(overhang: EnzymeDefinition["overhang"]): string {
  return overhang === "blunt" ? "blunt ends" : `${overhang} overhang`;
}

export function buildEnzymeTooltipFacts(
  enzyme: EnzymeDefinition,
  siteRows: readonly EnzymeSiteRow[],
  document: MoleculeDocument | null,
): EnzymeTooltipFacts {
  const sources = document === null ? [] : methylationSources(document);
  const blockedSiteCount = siteRows.filter((row) => row.blocked).length;
  const warnings: string[] = [];
  if (blockedSiteCount > 0) {
    warnings.push(
      `${sources.length === 0 ? "Declared" : sources.join("/")} methylation blocks ` +
        `${String(blockedSiteCount)} of this enzyme's cuts; the site search marks the site and ` +
        "the digest refuses rather than cutting through it.",
    );
  } else if (sources.length > 0) {
    warnings.push(`No ${sources.join("/")} methylation covers this enzyme's cuts here.`);
  } else {
    warnings.push(
      "No Dam/Dcm/EcoKI methylation is declared on this document, so no cut is blocked.",
    );
  }
  warnings.push("The science catalog publishes no star-activity data for this enzyme.");
  warnings.push("The science catalog publishes no non-regenerating-site data for this enzyme.");
  return {
    enzyme: enzyme.name,
    overhangLabel: formatOverhang(enzyme.overhang),
    recognitionSequence: enzyme.site,
    recognitionLength: enzyme.site.length,
    siteCount: siteRows.length,
    blockedSiteCount,
    topCutOffset: enzyme.cutFwd,
    bottomCutOffset: enzyme.cutRev,
    warnings,
  };
}

export interface DigestAnalysis {
  readonly ok: true;
  readonly rows: readonly DigestFragmentRow[];
  readonly topology: "linear" | "circular";
  readonly enzymeNames: readonly string[];
}
export type DigestOutcome = DigestAnalysis | EnzymeAnalysisFailure;

/**
 * The methylation refusal for the selected enzymes, or null when nothing is
 * blocked. Methylation is not a `cloning-digest` parameter, so the document's
 * flags are first sent to `enzyme-site-search`; a search refusal is surfaced.
 */
async function methylationRefusal(
  engine: ScienceEngine,
  document: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
  sources: readonly string[],
): Promise<DigestOutcome | null> {
  if (sources.length === 0) return null;
  const search = await engine.run({
    schemaVersion: 1,
    requestId: "digest-methylation-search",
    operation: "enzyme-site-search",
    capabilityVersion: capabilityVersion(engine, "enzyme-site-search"),
    parameters: { enzymes, methylationSources: sources },
    inputs: [sequenceInput(document)],
  });
  if (search.status !== "ok") return failureFrom(search);
  const output = search.outputs[0]?.value as unknown as EnzymeSiteSearchOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The methylation site search returned no output",
    };
  }
  if (output.blockedCuts.length === 0) return null;
  const enzymesBlocked = [...new Set(output.blockedCuts.map((cut) => cut.enzyme))].join(", ");
  return {
    ok: false,
    code: "digest.methylation-blocked",
    message:
      `${sources.join("/")} methylation blocks ${String(output.blockedCuts.length)} ` +
      `cut(s) for ${enzymesBlocked}; cloning-digest cannot model blocked cuts, so the ` +
      "digest is refused rather than cutting through a methylated site",
  };
}

/**
 * Run `cloning-digest` for the selected enzymes.
 *
 * A blocked cut makes the digest a named refusal instead of silently digesting
 * through a methylated site.
 */
export async function computeDigest(
  engine: ScienceEngine,
  document: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
): Promise<DigestOutcome> {
  const guard = guardDocument(document);
  if (guard !== null) return guard;
  if (enzymes.length === 0) {
    return {
      ok: false,
      code: "digest.no-enzymes",
      message: "Choose at least one enzyme before digesting the document",
    };
  }
  const methylation = await methylationRefusal(
    engine,
    document,
    enzymes,
    methylationSources(document),
  );
  if (methylation !== null) return methylation;

  const digest = await engine.run({
    schemaVersion: 1,
    requestId: "digest-fragments",
    operation: "cloning-digest",
    capabilityVersion: capabilityVersion(engine, "cloning-digest"),
    parameters: { enzymes },
    inputs: [sequenceInput(document)],
  });
  if (digest.status !== "ok") return failureFrom(digest);
  const output = digest.outputs[0]?.value as unknown as CloningDigestOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The digest returned no output",
    };
  }
  return {
    ok: true,
    rows: buildDigestFragmentRows(output.fragments, output.topology, document.residues.length),
    topology: output.topology,
    enzymeNames: enzymes.map((enzyme) => enzyme.name),
  };
}

export type FragmentProductResult =
  | {
      readonly ok: true;
      readonly name: string;
      readonly payload: CreateDocumentPayload;
    }
  | EnzymeAnalysisFailure;

/** The 1-based display span a fragment name and History label both print. */
function digestSpanLabel(row: DigestFragmentRow): string {
  return row.wrapped
    ? `${String(row.startPosition)}–${String(row.endPosition)}, wraps origin`
    : `${String(row.startPosition)}–${String(row.endPosition)}`;
}

/** The provenance-bearing name a fragment document receives. */
export function fragmentDocumentName(
  document: MoleculeDocument,
  row: DigestFragmentRow,
  enzymeNames: readonly string[],
): string {
  const enzymeLabel = enzymeNames.length === 0 ? "digest" : enzymeNames.join("+");
  return `${document.name} ${enzymeLabel} fragment ${String(row.index)} (${digestSpanLabel(row)})`;
}

/** The creation History label for one digest fragment. */
function fragmentHistoryLabel(row: DigestFragmentRow, enzymeNames: readonly string[]): string {
  const enzymeLabel = enzymeNames.length === 0 ? "" : ` ${enzymeNames.join("+")}`;
  return `Digest${enzymeLabel} fragment ${String(row.index)} (${digestSpanLabel(row)})`;
}

/**
 * Turn one science fragment into a create payload through the document factory.
 *
 * A zero-length fragment is refused by name: it is not a molecule, and the
 * create channel must never see an empty residue string from this path.
 */
export function buildFragmentProduct(
  document: MoleculeDocument,
  row: DigestFragmentRow,
  enzymeNames: readonly string[],
): FragmentProductResult {
  if (row.length === 0) {
    return {
      ok: false,
      code: "digest.zero-length-fragment",
      message:
        `Fragment ${String(row.index)} (${row.rangeLabel}) has zero length; ` +
        "a zero-length fragment cannot become a document",
    };
  }
  if (row.fragment.residues.length !== row.length) {
    return {
      ok: false,
      code: "digest.fragment-length-mismatch",
      message:
        `Fragment ${String(row.index)} reports ${String(row.length)} bp but carries ` +
        `${String(row.fragment.residues.length)} residues; the science output is inconsistent`,
    };
  }
  const name = fragmentDocumentName(document, row, enzymeNames);
  const facts: JsonObject = {
    sourceDocumentId: document.documentId,
    sourceDocumentName: document.name,
    operation: "cloning-digest",
    enzymes: enzymeNames,
    start: row.start,
    end: row.end,
    length: row.length,
    wrap: row.wrapped,
  };
  const history = {
    label: fragmentHistoryLabel(row, enzymeNames),
    parameters: {
      ...facts,
      sourceTopology: document.topology,
      sourceLength: document.residues.length,
      fragmentIndex: row.index,
      topology: "linear",
      sources: [{ name: document.name, role: "source", documentId: document.documentId }],
    } satisfies JsonObject,
  };
  const product: ScienceProduct = {
    product: row.fragment.residues,
    name,
    topology: "linear",
    molecule: "dna",
    provenance: [
      {
        id: `digest:${document.documentId}:${String(row.index)}:${String(row.start)}-${String(row.end)}`,
        source: "cloning-digest",
        timestamp: null,
        detail: { ...facts, history },
      },
    ],
  };
  return { ok: true, name, payload: createPayloadFromProduct(product) };
}
