/**
 * Standalone History presentation registry.
 *
 * The existing text model delegates its canonical projection here, which keeps
 * one source of truth for text, copy, export, print and the components D1 can
 * mount. Nothing in this module writes History, document or repository state.
 */
import { HistoryActionsMenu } from "./components/HistoryActionsMenu";
import { HistoryPrintView } from "./components/HistoryPrintView";
import { HistoryTextView } from "./components/HistoryTextView";
import { applyHistoryAction } from "./history-actions-model";
import { copyHistoryText, HISTORY_CLIPBOARD_TEXT_LIMIT } from "./history-clipboard";
import {
  emptyHistoryDisplayState,
  hiddenEventIdsFor,
  hideSelectedOperationPlusAncestors,
  historyVisibility,
  historyVisibilityForDisplay,
  showEntireHistory,
} from "./history-display-state";
import { historyPrintDocument, historyPrintHtml, paginateHistoryText } from "./history-print-model";
import {
  buildHistoryTextRows,
  formatHistoryText,
  historyCopyText,
  historyExportText,
} from "./history-text-projection";

export const HISTORY_SURFACES = {
  text: {
    buildRows: buildHistoryTextRows,
    formatText: formatHistoryText,
    copyText: historyCopyText,
    exportText: historyExportText,
    View: HistoryTextView,
  },
  print: {
    paginate: paginateHistoryText,
    document: historyPrintDocument,
    html: historyPrintHtml,
    View: HistoryPrintView,
  },
  actions: {
    apply: applyHistoryAction,
    Menu: HistoryActionsMenu,
  },
  display: {
    empty: emptyHistoryDisplayState,
    hidden: hiddenEventIdsFor,
    hide: hideSelectedOperationPlusAncestors,
    show: showEntireHistory,
    visibility: historyVisibility,
    visibilityFor: historyVisibilityForDisplay,
  },
  clipboard: {
    limit: HISTORY_CLIPBOARD_TEXT_LIMIT,
    copy: copyHistoryText,
  },
} as const;
