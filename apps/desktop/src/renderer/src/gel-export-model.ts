/**
 * Fragment-list export for the gel view: the pure text and the suggested name.
 *
 * `Copy Fragment List` and `Export Fragment List…` write the same list, so both
 * read this one plan. The rows come from the collection outcome the gel view
 * already computed and the layout it already draws: no lane is digested again,
 * no band is re-simulated and no fragment is re-ordered from raw science output.
 * Each cell reuses the label or formatter the view shows, so the file cannot
 * disagree with the screen.
 *
 * Order is the drawn lane order (`gelCollectionLayout`: the marker at its
 * document position, then the sample lanes in document order) and, within one
 * lane, descending fragment size. A TSV cell cannot hold a tab or a line break,
 * so each one becomes a single space instead of a quoted cell; every row
 * therefore has exactly the six declared columns.
 */
import type { GelDocument, GelLane, GelLaneMode } from "@slapgene/core";
import { FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT } from "../../shared/ipc";
import { sanitiseExportFileStem } from "./feature-export-model";
import type { GelCollectionLayout, GelCollectionLaneShape } from "./gel-model";

/** The columns, in the order they are written. */
export const GEL_FRAGMENT_LIST_COLUMNS = Object.freeze([
  "Lane",
  "Source",
  "Enzyme(s)",
  "Mode",
  "Fragment (bp)",
  "Topology",
] as const);

export const GEL_FRAGMENT_FILE_SUFFIX = " fragments.tsv";

/** The named refusal for a gel that has not produced a layout yet. */
export const GEL_FRAGMENT_LIST_NO_OUTCOME_CODE = "gel-export.no-outcome" as const;

/** The named refusal for a settled gel whose lanes carry no bands. */
export const GEL_FRAGMENT_LIST_EMPTY_CODE = "gel-export.no-fragments" as const;

export type GelFragmentListRefusalCode =
  | typeof GEL_FRAGMENT_LIST_NO_OUTCOME_CODE
  | typeof GEL_FRAGMENT_LIST_EMPTY_CODE;

export interface GelFragmentExportPlan {
  /** The written columns; equal to `GEL_FRAGMENT_LIST_COLUMNS`. */
  readonly columns: readonly string[];
  /** One row per lane and band, without the header. */
  readonly rows: readonly (readonly string[])[];
  /** Header plus one line per row, newline-terminated, no quoting. */
  readonly text: string;
  readonly rowCount: number;
  readonly suggestedFileName: string;
}

export type GelFragmentExportResult =
  | { readonly ok: true; readonly plan: GelFragmentExportPlan }
  | {
      readonly ok: false;
      readonly code: GelFragmentListRefusalCode;
      readonly message: string;
    };

const NO_OUTCOME_MESSAGE =
  "The gel has no computed fragment list yet. Fix any gel error, then copy or export again.";
const EMPTY_MESSAGE = "The gel has no fragments to list.";

/**
 * The label the lane rows show for a lane's recorded topology. A marker lane is
 * the ladder itself, so it has none.
 */
export function gelLaneTopologyLabel(lane: GelLane): string | null {
  if (lane.kind !== "sample" || lane.source === null) return null;
  if (lane.mode === "uncut" && lane.source.topology === "circular") return "Supercoiled";
  return lane.source.topology === "circular" ? "Circular source" : "Linear source";
}

/**
 * The mode select's option labels. A marker lane is always uncut by the core gel
 * contract, and an unused mode stays empty rather than guessing.
 */
const GEL_MODE_LABELS: Readonly<Record<GelLaneMode, string>> = Object.freeze({
  uncut: "Uncut",
  digest: "Digest",
  pcr: "PCR",
});

/** One cell, with every character that would break the TSV shape replaced. */
function cell(value: string): string {
  return value.replace(/[\t\r\n]/gu, " ");
}

/**
 * Suggest `<gel name> fragments.tsv` with the document naming rule every
 * save/export path already applies. An empty or all-underscore sanitised name
 * falls back to `gel`; the stem is bounded to leave the suffix inside the save
 * channel's base-name limit.
 */
export function suggestedGelFragmentFileName(gelName: string): string {
  const sanitised = sanitiseExportFileStem(gelName);
  const base = sanitised.length === 0 || /^_+$/u.test(sanitised) ? "gel" : sanitised;
  const maximumStemLength =
    FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT - GEL_FRAGMENT_FILE_SUFFIX.length;
  return `${base.slice(0, Math.max(0, maximumStemLength))}${GEL_FRAGMENT_FILE_SUFFIX}`;
}

/** One lane's fixed cells: the values shared by every band row of that lane. */
interface LaneColumns {
  readonly lane: string;
  readonly source: string;
  readonly enzymes: string;
  readonly mode: string;
  readonly topology: string;
}

function laneColumns(layoutLane: GelCollectionLaneShape, lane: GelLane | undefined): LaneColumns {
  if (layoutLane.marker) {
    // The drawn marker is the ladder, so it has no source snapshot, no digest
    // and no topology label on screen.
    return {
      lane: cell(layoutLane.label),
      source: "",
      enzymes: "",
      mode: GEL_MODE_LABELS.uncut,
      topology: "",
    };
  }
  if (lane === undefined) {
    // The layout is built from the same document, so this is unreachable in a
    // settled view. An empty cell is honest where a guess would not be.
    return { lane: cell(layoutLane.label), source: "", enzymes: "", mode: "", topology: "" };
  }
  return {
    lane: cell(layoutLane.label),
    source: cell(lane.source?.name ?? ""),
    enzymes: cell(lane.mode === "digest" ? lane.enzymes.join(", ") : ""),
    mode: cell(GEL_MODE_LABELS[lane.mode]),
    topology: cell(gelLaneTopologyLabel(lane) ?? ""),
  };
}

/**
 * Build the fragment-list plan from the gel document and its drawn layout.
 *
 * `layout` is null until `computeGelCollection` returns and stays null for a
 * named gel error; either way the actions refuse by name instead of writing a
 * partial or empty file. A settled layout with no bands refuses too. The
 * document and the layout are read only.
 */
export function buildGelFragmentList(
  document: GelDocument,
  layout: GelCollectionLayout | null,
): GelFragmentExportResult {
  if (layout === null) {
    return { ok: false, code: GEL_FRAGMENT_LIST_NO_OUTCOME_CODE, message: NO_OUTCOME_MESSAGE };
  }
  const lanesById = new Map(document.lanes.map((lane) => [lane.id, lane]));
  const rows: string[][] = [];
  for (const layoutLane of layout.lanes) {
    const columns = laneColumns(layoutLane, lanesById.get(layoutLane.id));
    // Descending size inside one lane; equal sizes keep the simulation order so
    // the plan is deterministic.
    const bands = [...layoutLane.bands].sort((left, right) => right.size - left.size);
    for (const band of bands) {
      rows.push([
        columns.lane,
        columns.source,
        columns.enzymes,
        columns.mode,
        cell(band.size.toLocaleString("en-US")),
        columns.topology,
      ]);
    }
  }
  if (rows.length === 0) {
    return { ok: false, code: GEL_FRAGMENT_LIST_EMPTY_CODE, message: EMPTY_MESSAGE };
  }
  const lines = [GEL_FRAGMENT_LIST_COLUMNS.join("\t"), ...rows.map((row) => row.join("\t"))];
  return {
    ok: true,
    plan: {
      columns: GEL_FRAGMENT_LIST_COLUMNS,
      rows,
      text: `${lines.join("\n")}\n`,
      rowCount: rows.length,
      suggestedFileName: suggestedGelFragmentFileName(document.name),
    },
  };
}
