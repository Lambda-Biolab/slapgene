/**
 * SnapGene-style History text view.
 *
 * The text view is the numbered, indented tree the History tab's `T` toggle
 * shows. `buildHistoryTextRows` is the single source of the numbering: the
 * graphical History graph in G14c must reuse these row numbers instead of
 * inventing a second scheme.
 *
 * The model is pure and DOM-free. It takes the canonical `HistoryGraph` and
 * renders every event, every recorded parameter and the output length. Nothing
 * is truncated or sorted by label: children follow the graph's recorded child
 * order so the same graph always produces the same text. The standalone text,
 * print and actions surfaces share this projection through `history-surfaces`.
 */
import type { HistoryGraph } from "@slapgene/core";

import type { HistoryTextProjectionOptions, HistoryTextRow } from "./history-text-projection";
import { HISTORY_SURFACES } from "./history-surfaces";

export type { HistoryTextRow } from "./history-text-projection";

/**
 * Number the graph depth-first in recorded child order.
 *
 * `buildHistoryRows` supplies the event rows. This function owns the numbering
 * contract (`1`, `1.1`, `1.2`, ...), which is what the graphical History view
 * reuses. The walk is iterative so a 10,000-event chain cannot overflow the
 * JavaScript stack.
 */
export function buildHistoryTextRows(
  history: HistoryGraph,
  options?: HistoryTextProjectionOptions,
): readonly HistoryTextRow[] {
  return HISTORY_SURFACES.text.buildRows(history, options);
}

/** The exact text the History text view shows and `Copy History` copies. */
export function formatHistoryText(rows: readonly HistoryTextRow[]): string {
  return HISTORY_SURFACES.text.formatText(rows);
}

/** Export text: the copy text plus exactly one final newline. */
export function historyExportText(
  history: HistoryGraph,
  options?: HistoryTextProjectionOptions,
): string {
  return HISTORY_SURFACES.text.exportText(history, options);
}
