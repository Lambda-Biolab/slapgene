/**
 * Canonical History text projection shared by the text view, clipboard copy,
 * UTF-8 export and the History print surface.
 *
 * The projection is a numbered, indented tree in recorded child order. Every
 * event, recorded parameter, output length and relevant primer is preserved;
 * nothing is sorted, truncated or summarized away. Unknown legacy blocks,
 * missing or transform output states and trimmed ancestry are named explicitly
 * instead of being omitted silently.
 */
import type {
  HistoryEvent,
  HistoryGraph,
  HistoryState,
  JsonObject,
  JsonValue,
  MoleculeDocument,
} from "@slapgene/core";
import { buildHistoryRows, type HistoryRow } from "./tables";

/** One numbered History tree row, before indentation and line assembly. */
export interface HistoryTextRow {
  readonly id: string;
  /** `1`, `1.1`, `1.2`, `1.1.1`, ... assigned by depth-first traversal. */
  readonly number: string;
  /** Zero for a root; one more than the parent's depth otherwise. */
  readonly depth: number;
  /** The event label, or the event id when the recorded label is empty. */
  readonly label: string;
  /** Output residue count, or null when no snapshot output records a length. */
  readonly length: number | null;
  /** `bp` for DNA and RNA, `aa` for protein; null when `length` is null. */
  readonly unit: "bp" | "aa" | null;
  /** Flattened parameter lines, without their continuation indentation. */
  readonly parameters: readonly string[];
  /** Explicit branch, ancestry, availability, legacy and relevant primer markers. */
  readonly markers: readonly string[];
}

/** Reversible display hiding applied while projecting the recorded graph. */
export interface HistoryTextProjectionOptions {
  /**
   * Event IDs hidden only by session display state. The supplied graph stays
   * the recorded graph; hidden events are skipped without rewriting parents,
   * inputs, branches or persisted data.
   */
  readonly hiddenEventIds?: readonly string[];
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** See `isJsonObject`: `Array.isArray` alone would narrow the elements to `any`. */
function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function isScalar(value: JsonValue): value is string | number | boolean | null {
  return value === null || typeof value !== "object";
}

function formatScalar(value: string | number | boolean | null): string {
  if (typeof value === "string") {
    return value.length === 0 ? '""' : value;
  }
  return value === null ? "null" : String(value);
}

/**
 * Flatten one parameter value into deterministic `path: value` lines.
 *
 * Objects become dotted paths and arrays of objects become indexed paths, so a
 * nested primer or annealing record keeps every field. Arrays of scalars stay
 * on one line. Empty containers are named rather than dropped.
 */
function flattenParameter(path: string, value: JsonValue, lines: string[]): void {
  if (isJsonObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      lines.push(`${path}: {}`);
      return;
    }
    for (const [key, child] of entries) {
      flattenParameter(`${path}.${key}`, child, lines);
    }
    return;
  }
  if (isJsonArray(value)) {
    if (value.length === 0) {
      lines.push(`${path}: []`);
      return;
    }
    if (value.every(isScalar)) {
      lines.push(
        `${path}: ${value.map((item) => formatScalar(isScalar(item) ? item : null)).join(", ")}`,
      );
      return;
    }
    value.forEach((child, index) => {
      flattenParameter(`${path}[${String(index)}]`, child, lines);
    });
    return;
  }
  lines.push(`${path}: ${formatScalar(isScalar(value) ? value : null)}`);
}

function parameterLines(parameters: JsonObject): readonly string[] {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(parameters)) {
    flattenParameter(key, value, lines);
  }
  return lines;
}

function snapshotOf(state: HistoryState): MoleculeDocument | null {
  return state.kind === "snapshot" && state.availability === "available" ? state.document : null;
}

function statesById(history: HistoryGraph): ReadonlyMap<string, HistoryState> {
  return new Map(history.states.map((state) => [state.stateId, state] as const));
}

function outputUnit(document: MoleculeDocument): "bp" | "aa" {
  return document.molecule === "protein" ? "aa" : "bp";
}

function unavailableSnapshotSuffix(
  state: Extract<HistoryState, { readonly kind: "snapshot" }>,
): string {
  return state.availability === "unavailable" && state.reason !== null ? `: ${state.reason}` : "";
}

function outputProjection(
  event: HistoryEvent,
  states: ReadonlyMap<string, HistoryState>,
): {
  readonly length: number | null;
  readonly unit: "bp" | "aa" | null;
  readonly markers: readonly string[];
} {
  const markers: string[] = [];
  let length: number | null = null;
  let unit: "bp" | "aa" | null = null;
  let primarySnapshotSeen = false;

  event.outputStateIds.forEach((stateId, index) => {
    const state = states.get(stateId);
    if (state === undefined) {
      markers.push(`output[${String(index)}]: unavailable (missing state ${stateId})`);
      return;
    }
    if (state.kind === "snapshot") {
      if (state.availability === "unavailable") {
        markers.push(
          `output[${String(index)}]: unavailable (snapshot${unavailableSnapshotSuffix(state)})`,
        );
        return;
      }
      if (!primarySnapshotSeen) {
        primarySnapshotSeen = true;
        length = state.document.residues.length;
        unit = outputUnit(state.document);
        return;
      }
      markers.push(
        `output[${String(index)}]: ${state.document.name} ${String(
          state.document.residues.length,
        )} ${outputUnit(state.document)}`,
      );
      return;
    }
    markers.push(
      `output[${String(index)}]: unavailable (transform rev ${String(state.baseRevision)} to ${String(
        state.revision,
      )})`,
    );
    flattenParameter(
      `output[${String(index)}].operation`,
      state.operation as unknown as JsonValue,
      markers,
    );
  });

  if (event.outputStateIds.length === 0) {
    markers.push("output: unavailable (no recorded output)");
  }
  event.inputs.forEach((occurrence, index) => {
    const state = states.get(occurrence.stateId);
    if (state === undefined) {
      markers.push(`input[${String(index)}]: unavailable (missing state ${occurrence.stateId})`);
      return;
    }
    if (state.kind === "snapshot" && state.availability === "unavailable") {
      markers.push(
        `input[${String(index)}]: unavailable (snapshot${unavailableSnapshotSuffix(state)})`,
      );
      return;
    }
    if (state.kind !== "transform") return;
    markers.push(
      `input[${String(index)}]: unavailable (transform rev ${String(state.baseRevision)} to ${String(
        state.revision,
      )})`,
    );
  });
  // Hiding is applied by skipping events, not by rewriting recorded parents.
  // An event with recorded parents therefore never claims missing ancestry;
  // only a recorded root that still carries inputs is genuinely trimmed.
  if (event.parents.length === 0 && event.inputs.length > 0) {
    markers.push("trimmed: ancestry not recorded for this event");
  }
  return { length, unit, markers };
}

function legacyMarkers(event: HistoryEvent): readonly string[] {
  const markers: string[] = [];
  event.legacyBlocks.forEach((block, index) => {
    const searchable = `${block.blockType} ${block.diagnostic.code} ${block.diagnostic.message}`;
    const kind = /trim/iu.test(searchable) ? "trimmed" : "unknown";
    markers.push(
      `${kind}: ${block.blockType} (${block.diagnostic.code}: ${block.diagnostic.message})`,
    );
    flattenParameter(`legacyBlocks[${String(index)}].payload`, block.payload, markers);
  });
  return markers;
}

function primerKey(primer: MoleculeDocument["primers"][number]): string {
  return `${primer.id}\u0000${primer.name}\u0000${primer.sequence}`;
}

function inputPrimerKeys(
  event: HistoryEvent,
  states: ReadonlyMap<string, HistoryState>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const occurrence of event.inputs) {
    const state = states.get(occurrence.stateId);
    if (state === undefined) continue;
    const document = snapshotOf(state);
    if (document === null) continue;
    for (const primer of document.primers) {
      keys.add(primerKey(primer));
    }
  }
  return keys;
}

function primerMarkers(
  event: HistoryEvent,
  states: ReadonlyMap<string, HistoryState>,
): readonly string[] {
  let output: MoleculeDocument | null = null;
  for (const stateId of event.outputStateIds) {
    const state = states.get(stateId);
    if (state === undefined) continue;
    const document = snapshotOf(state);
    if (document !== null) {
      output = document;
      break;
    }
  }
  if (output === null) return [];
  const known = inputPrimerKeys(event, states);
  const markers: string[] = [];
  for (const primer of output.primers) {
    if (known.has(primerKey(primer))) continue;
    const name = primer.name.trim().length > 0 ? primer.name : primer.id;
    markers.push(`primer: ${name} (${String(primer.sequence.length)} nt)`);
    markers.push(`primer.sequence: ${primer.sequence}`);
  }
  return markers;
}

function branchMarker(history: HistoryGraph, event: HistoryEvent): readonly string[] {
  if (history.branches.length <= 1) return [];
  const name = history.branches.find((branch) => branch.id === event.branchId)?.name;
  return [`branch: ${name ?? event.branchId}`];
}

function rowLabel(row: HistoryRow): string {
  return row.label.length > 0 ? row.label : row.id;
}

interface NumberedRow {
  readonly row: HistoryRow;
  readonly number: string;
  readonly depth: number;
  /** Parent edge carried by indentation; remaining recorded parents use markers. */
  readonly primaryParentId: string | null;
}

function ancestryMarkers(
  entry: NumberedRow,
  byNumber: ReadonlyMap<string, NumberedRow>,
  hidden: ReadonlySet<string>,
): readonly string[] {
  const markers: string[] = [];
  for (const parentId of entry.row.event.parents) {
    if (parentId === entry.primaryParentId) continue;
    const parent = byNumber.get(parentId);
    if (parent !== undefined) {
      markers.push(`parent: ${parent.number} ${rowLabel(parent.row)}`);
    } else if (hidden.has(parentId)) {
      // Keep the recorded edge without rendering the hidden operation's label
      // or content, and do not mislabel hiding as destructive trimming.
      markers.push(`parent: ${parentId} (hidden)`);
    } else {
      markers.push(`parent: ${parentId} (unrecorded)`);
    }
  }
  return markers;
}

function textRow(
  entry: NumberedRow,
  history: HistoryGraph,
  states: ReadonlyMap<string, HistoryState>,
  byNumber: ReadonlyMap<string, NumberedRow>,
  hidden: ReadonlySet<string>,
): HistoryTextRow {
  const { row, number, depth } = entry;
  const output = outputProjection(row.event, states);
  return {
    id: row.id,
    number,
    depth,
    label: rowLabel(row),
    length: output.length,
    unit: output.unit,
    parameters: parameterLines(row.event.operation.parameters),
    markers: [
      ...branchMarker(history, row.event),
      ...ancestryMarkers(entry, byNumber, hidden),
      ...output.markers,
      ...legacyMarkers(row.event),
      ...primerMarkers(row.event, states),
    ],
  };
}

interface Frame {
  readonly id: string;
  readonly number: string;
  readonly depth: number;
  /** Position in the event's visible recorded children array. */
  nextChild: number;
  /** Children that were actually numbered, so gaps never appear. */
  numberedChildren: number;
}

interface NumberingState {
  readonly hidden: ReadonlySet<string>;
  readonly rowById: ReadonlyMap<string, HistoryRow>;
  readonly visibleIds: ReadonlySet<string>;
  readonly childrenById: ReadonlyMap<string, readonly string[]>;
  readonly numbered: NumberedRow[];
  readonly visited: Set<string>;
  readonly stack: Frame[];
}

function buildVisibleChildren(
  rows: readonly HistoryRow[],
  visibleIds: ReadonlySet<string>,
  rowById: ReadonlyMap<string, HistoryRow>,
): ReadonlyMap<string, readonly string[]> {
  const childrenById = new Map<string, readonly string[]>();
  for (const row of rows) {
    if (!visibleIds.has(row.id)) continue;
    childrenById.set(
      row.id,
      row.event.children.filter((childId) => visibleIds.has(childId) && rowById.has(childId)),
    );
  }
  return childrenById;
}

function hasVisibleParent(row: HistoryRow, visibleIds: ReadonlySet<string>): boolean {
  return row.event.parents.some((parentId) => visibleIds.has(parentId));
}

function openNumberedRow(
  state: NumberingState,
  row: HistoryRow,
  number: string,
  depth: number,
  primaryParentId: string | null,
): void {
  if (state.visited.has(row.id) || !state.visibleIds.has(row.id)) return;
  state.visited.add(row.id);
  state.numbered.push({ row, number, depth, primaryParentId });
  state.stack.push({ id: row.id, number, depth, nextChild: 0, numberedChildren: 0 });
}

function drainNumberedChildren(state: NumberingState): void {
  while (state.stack.length > 0) {
    const frame = state.stack[state.stack.length - 1];
    if (frame === undefined) break;
    const childId = state.childrenById.get(frame.id)?.[frame.nextChild];
    if (childId === undefined) {
      state.stack.pop();
      continue;
    }
    frame.nextChild += 1;
    if (state.visited.has(childId)) continue;
    const childRow = state.rowById.get(childId);
    if (childRow === undefined || state.hidden.has(childId)) continue;
    frame.numberedChildren += 1;
    openNumberedRow(
      state,
      childRow,
      `${frame.number}.${String(frame.numberedChildren)}`,
      frame.depth + 1,
      frame.id,
    );
  }
}

function numberHistoryRows(
  rows: readonly HistoryRow[],
  hidden: ReadonlySet<string>,
): {
  readonly numbered: readonly NumberedRow[];
  readonly byNumber: ReadonlyMap<string, NumberedRow>;
} {
  const rowById = new Map(rows.map((row) => [row.id, row] as const));
  const visibleIds = new Set(rows.filter((row) => !hidden.has(row.id)).map((row) => row.id));
  const state: NumberingState = {
    hidden,
    rowById,
    visibleIds,
    childrenById: buildVisibleChildren(rows, visibleIds, rowById),
    numbered: [],
    visited: new Set<string>(),
    stack: [],
  };

  let rootNumber = 0;
  for (const row of rows) {
    if (hidden.has(row.id) || state.visited.has(row.id)) continue;
    if (hasVisibleParent(row, visibleIds)) continue;
    rootNumber += 1;
    openNumberedRow(state, row, String(rootNumber), 0, null);
    drainNumberedChildren(state);
  }
  // A validated graph has exactly one root, but text is still produced without
  // dropping events if a caller renders a malformed or partially linked graph.
  for (const row of rows) {
    if (hidden.has(row.id) || state.visited.has(row.id)) continue;
    rootNumber += 1;
    openNumberedRow(state, row, String(rootNumber), 0, null);
    drainNumberedChildren(state);
  }
  const byNumber = new Map(state.numbered.map((entry) => [entry.row.id, entry] as const));
  return { numbered: state.numbered, byNumber };
}

/**
 * Number the graph depth-first in recorded child order.
 *
 * `buildHistoryRows` supplies the event rows. This function owns the numbering
 * contract (`1`, `1.1`, `1.2`, ...), which is what the graphical History view
 * reuses. The walk is iterative so a 10,000-event chain cannot overflow the
 * JavaScript stack. Every recorded parent edge of a visible event is retained:
 * the primary edge is carried by indentation, and each remaining parent is an
 * explicit `parent:` marker. Hidden recorded parents stay explicit as
 * `parent: <id> (hidden)` without rendering hidden labels or content. The
 * shared subtree is still numbered only once.
 *
 * When `hiddenEventIds` are supplied they are skipped for traversal while the
 * recorded graph remains the authority. A visible event whose parent was
 * hidden is displayed as a root but keeps its recorded `parents` array, so the
 * projection never mislabels reversible hiding as destructive trimming.
 */
export function buildHistoryTextRows(
  history: HistoryGraph,
  options: HistoryTextProjectionOptions = {},
): readonly HistoryTextRow[] {
  const rows = buildHistoryRows(history);
  const states = statesById(history);
  const hidden = new Set(options.hiddenEventIds ?? []);
  const { numbered, byNumber } = numberHistoryRows(rows, hidden);
  return numbered.map((entry) => textRow(entry, history, states, byNumber, hidden));
}

function rowLines(row: HistoryTextRow): readonly string[] {
  const indent = "  ".repeat(row.depth);
  const length =
    row.length === null || row.unit === null ? "" : ` ${String(row.length)} ${row.unit}`;
  const lines = [`${indent}${row.number} ${row.label}${length}`];
  const continuation = "  ".repeat(row.depth + 1);
  for (const parameter of row.parameters) {
    lines.push(`${continuation}${parameter}`);
  }
  for (const marker of row.markers) {
    lines.push(`${continuation}${marker}`);
  }
  return lines;
}

/** The exact text the History text view shows and `Copy History` copies. */
export function formatHistoryText(rows: readonly HistoryTextRow[]): string {
  return rows.flatMap(rowLines).join("\n");
}

/** Copy text: the view text without a trailing newline. */
export function historyCopyText(
  history: HistoryGraph,
  options?: HistoryTextProjectionOptions,
): string {
  return formatHistoryText(buildHistoryTextRows(history, options));
}

/** Export text: the copy text plus exactly one final newline. */
export function historyExportText(
  history: HistoryGraph,
  options?: HistoryTextProjectionOptions,
): string {
  return `${historyCopyText(history, options)}\n`;
}
