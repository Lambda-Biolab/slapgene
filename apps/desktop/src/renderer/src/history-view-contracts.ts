/**
 * Frozen narrow props for the standalone History surfaces D1 can mount later.
 *
 * These components only receive canonical History values, display state and
 * injected callbacks. They never import the document store, preload bridge,
 * menus or main-process modules, so mounting them cannot mutate a document.
 */
import type { HistoryGraph } from "@slapgene/core";
import type { HistoryActionContext, HistoryActionItem } from "./history-actions-model";
import type { HistoryPrintDocument } from "./history-print-model";
import type { HistoryTextRow } from "./history-text-projection";

export interface HistoryTextViewProps {
  readonly history: HistoryGraph;
  /** Prebuilt rows from the same projection; the component builds them otherwise. */
  readonly rows?: readonly HistoryTextRow[];
  /** Reversible display hiding applied to the recorded graph when building rows. */
  readonly hiddenEventIds?: readonly string[];
  readonly onCopy?: () => void;
  readonly onExportText?: () => void;
  readonly onPrint?: () => void;
}

export interface HistoryPrintViewProps {
  readonly document: HistoryPrintDocument;
  readonly busy?: boolean;
  readonly onPrint?: () => void;
  readonly onExportPdf?: () => void;
  readonly onCancel?: () => void;
}

export interface HistoryActionsMenuProps {
  readonly context: HistoryActionContext;
  readonly onAction?: (item: HistoryActionItem) => void;
}
