/**
 * Standalone History text view for D1 to mount in a History pane.
 *
 * The rendered `<pre>` is the canonical `formatHistoryText` projection, so it is
 * byte-for-byte the text Copy History, export and print use. Optional toolbar
 * callbacks invoke the host's existing History actions; this view performs no
 * IPC or document mutation itself.
 */
import { createElement, type ReactElement } from "react";

import { buildHistoryTextRows, formatHistoryText } from "../history-text-projection";
import type { HistoryTextViewProps } from "../history-view-contracts";

function toolbar(props: HistoryTextViewProps): ReactElement | null {
  const { onCopy, onExportText, onPrint } = props;
  if (onCopy === undefined && onExportText === undefined && onPrint === undefined) {
    return null;
  }
  return createElement(
    "div",
    { className: "history-text-view__toolbar", "data-testid": "history-text-toolbar" },
    onCopy === undefined
      ? null
      : createElement(
          "button",
          { type: "button", "data-testid": "history-text-copy", onClick: onCopy },
          "Copy History",
        ),
    onExportText === undefined
      ? null
      : createElement(
          "button",
          {
            type: "button",
            "data-testid": "history-text-export",
            onClick: onExportText,
          },
          "Export History Text",
        ),
    onPrint === undefined
      ? null
      : createElement(
          "button",
          { type: "button", "data-testid": "history-text-print", onClick: onPrint },
          "Print History",
        ),
  );
}

export function HistoryTextView(props: HistoryTextViewProps): ReactElement {
  const rows =
    props.rows ??
    buildHistoryTextRows(
      props.history,
      props.hiddenEventIds === undefined ? undefined : { hiddenEventIds: props.hiddenEventIds },
    );
  const text = formatHistoryText(rows);
  return createElement(
    "section",
    {
      className: "history-text-view",
      "data-testid": "history-text-view",
      "aria-label": "History text view",
    },
    toolbar(props),
    createElement(
      "pre",
      {
        className: "history-text-view__text",
        "data-testid": "history-text-view-content",
        "aria-label": "History text",
        style: {
          margin: 0,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          fontFamily: "var(--og-font-mono)",
          fontSize: "var(--og-font-size-xs)",
        },
      },
      text,
    ),
  );
}
