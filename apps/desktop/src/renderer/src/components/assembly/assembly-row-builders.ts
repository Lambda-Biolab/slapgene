import type { FragmentRow } from "./assembly-helpers";

/**
 * Fill the single-insert slot instead of appending a row.
 *
 * The slot keeps its key so the row identity, the active row and any scroll
 * position survive a source change; only the source fields move.
 */
function fillSingleSlot(rows: readonly FragmentRow[], patch: Partial<FragmentRow>): FragmentRow[] {
  const slot = rows[0];
  if (slot === undefined) return rows as FragmentRow[];
  return rows.map((row, index) => (index === 0 ? { ...row, ...patch } : row));
}

/**
 * A fresh document row: the caller's key and the chosen source, with the
 * untouched defaults every add path starts from (`whole`, no selection,
 * forward, direct, no design). The `Number of Fragments…` growth builds the
 * same shape with an empty `documentId` until a source is chosen.
 */
export function newDocumentRow(args: {
  readonly rowKey: string;
  readonly documentId: string;
  readonly name: string;
}): FragmentRow {
  return {
    rowKey: args.rowKey,
    kind: "document",
    documentId: args.documentId,
    name: args.name,
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "direct",
    design: null,
  };
}

/**
 * A fresh pasted row: the parser's key, name and validated residues, with the
 * same untouched defaults as a document row and no document behind it.
 */
export function newPastedRow(args: {
  readonly rowKey: string;
  readonly name: string;
  readonly pastedResidues: string;
}): FragmentRow {
  return {
    rowKey: args.rowKey,
    kind: "pasted",
    documentId: "",
    name: args.name,
    pastedResidues: args.pastedResidues,
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "direct",
    design: null,
  };
}

/**
 * The single-insert replacement, pure: fill the one slot in place, keeping its
 * key so the row identity, the active row and any scroll position survive a
 * source change, and report the key the active row keeps. The three add paths
 * share this; the hook keeps calling its own state setters.
 */
export function singleSlotReplacement(
  rows: readonly FragmentRow[],
  patch: Partial<FragmentRow>,
): { readonly rows: FragmentRow[]; readonly activeRowKey: string | null } {
  const slot = rows[0];
  return { rows: fillSingleSlot(rows, patch), activeRowKey: slot?.rowKey ?? null };
}
