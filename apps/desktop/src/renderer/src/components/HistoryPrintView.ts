/**
 * Standalone History print/PDF preview view for D1 to mount.
 *
 * Each page shows one deterministic slice of the History print document and
 * keeps its full line content. Print, PDF export and cancellation are injected
 * callbacks; the view never opens a dialog or claims a physical printer ran.
 */
import {
  createElement,
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from "react";

import type { HistoryPrintViewProps } from "../history-view-contracts";

function toolbar(props: HistoryPrintViewProps): ReactElement | null {
  const { busy = false, onPrint, onExportPdf, onCancel } = props;
  if (onPrint === undefined && onExportPdf === undefined && onCancel === undefined) {
    return null;
  }
  return createElement(
    "div",
    { className: "history-print-view__toolbar", "data-testid": "history-print-toolbar" },
    onPrint === undefined
      ? null
      : createElement(
          "button",
          {
            type: "button",
            disabled: busy,
            "data-testid": "history-print-action",
            onClick: onPrint,
          },
          "Print History",
        ),
    onExportPdf === undefined
      ? null
      : createElement(
          "button",
          {
            type: "button",
            disabled: busy,
            "data-testid": "history-print-pdf",
            onClick: onExportPdf,
          },
          "Export History as PDF",
        ),
    onCancel === undefined
      ? null
      : createElement(
          "button",
          {
            type: "button",
            "data-testid": "history-print-cancel",
            onClick: onCancel,
          },
          "Cancel Printing",
        ),
  );
}

export function HistoryPrintView(props: HistoryPrintViewProps): ReactElement {
  const { document, busy = false, onCancel } = props;
  const sectionRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    (sectionRef.current as unknown as { focus(): void } | null)?.focus();
  }, []);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key !== "Escape" || onCancel === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  };
  const pages = document.pages.map((page) =>
    createElement(
      "article",
      {
        key: page.pageNumber,
        className: "history-print-view__page",
        "data-testid": "history-print-page",
        "data-page-number": String(page.pageNumber),
        "data-total-pages": String(page.totalPages),
        "aria-label": `History print page ${String(page.pageNumber)} of ${String(page.totalPages)}`,
      },
      createElement(
        "header",
        { className: "history-print-view__page-header" },
        `Page ${String(page.pageNumber)} of ${String(page.totalPages)}`,
      ),
      createElement(
        "pre",
        {
          className: "history-print-view__page-text",
          "data-testid": "history-print-page-text",
          style: {
            margin: 0,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            fontFamily: "var(--og-font-mono)",
            fontSize: "var(--og-font-size-xs)",
          },
        },
        page.text,
      ),
    ),
  );
  return createElement(
    "section",
    {
      ref: sectionRef,
      tabIndex: -1,
      onKeyDown: handleKeyDown,
      className: "history-print-view",
      "data-testid": "history-print-view",
      "aria-label": "History print view",
      "aria-busy": busy ? "true" : "false",
    },
    toolbar(props),
    createElement("div", { className: "history-print-view__pages" }, pages),
  );
}
