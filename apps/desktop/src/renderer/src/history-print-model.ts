/**
 * History-only print projection.
 *
 * The print surface paginates the same text the History text view shows, with
 * no truncation and no second serialization. Each page is a deterministic slice
 * of complete lines, so joining page texts with a newline reproduces the copy
 * text exactly. `historyPrintHtml` only escapes that recorded text for an
 * injected print or PDF renderer; it does not alter History or document state.
 */
import type { HistoryGraph } from "@slapgene/core";
import { historyCopyText, type HistoryTextProjectionOptions } from "./history-text-projection";

const DEFAULT_LINES_PER_PAGE = 45;

export interface HistoryPrintDocument {
  readonly title: string;
  readonly text: string;
  readonly pages: readonly {
    readonly pageNumber: number;
    readonly totalPages: number;
    readonly lines: readonly string[];
    readonly text: string;
  }[];
  readonly html: string;
}

interface HistoryPrintOptions extends HistoryTextProjectionOptions {
  readonly linesPerPage?: number;
  readonly title?: string;
}

function effectiveLinesPerPage(linesPerPage: number | undefined): number {
  if (linesPerPage === undefined || !Number.isFinite(linesPerPage)) {
    return DEFAULT_LINES_PER_PAGE;
  }
  const floored = Math.floor(linesPerPage);
  return floored < 1 ? DEFAULT_LINES_PER_PAGE : floored;
}

/** Split text into pages on line boundaries without losing any line. */
export function paginateHistoryText(
  text: string,
  linesPerPage?: number,
): HistoryPrintDocument["pages"] {
  if (text.length === 0) return [];
  const perPage = effectiveLinesPerPage(linesPerPage);
  const lines = text.split("\n");
  const chunks: string[][] = [];
  for (let index = 0; index < lines.length; index += perPage) {
    chunks.push(lines.slice(index, index + perPage));
  }
  return chunks.map((chunk, index) => ({
    pageNumber: index + 1,
    totalPages: chunks.length,
    lines: chunk,
    text: chunk.join("\n"),
  }));
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/gu, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function pageHtml(page: HistoryPrintDocument["pages"][number]): string {
  return (
    `<section class="history-print-page" data-page="${String(page.pageNumber)}" ` +
    `data-total-pages="${String(page.totalPages)}">` +
    `<pre class="history-print-page__text">${escapeHtml(page.text)}</pre>` +
    "</section>"
  );
}

/** Self-contained printable HTML for the injected History print/PDF port. */
export function historyPrintHtml(document: Omit<HistoryPrintDocument, "html">): string {
  const pages = document.pages.map(pageHtml).join("");
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<title>${escapeHtml(document.title)}</title>` +
    "<style>" +
    "body{margin:0;font-family:sans-serif;color:black;background:white}" +
    ".history-print-page{box-sizing:border-box;padding:12mm}" +
    ".history-print-page+.history-print-page{page-break-before:always;break-before:page}" +
    ".history-print-page__text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:11pt/1.35 monospace}" +
    "</style></head>" +
    `<body>${pages}</body></html>`
  );
}

/** Build the full History print document from the canonical graph. */
export function historyPrintDocument(
  history: HistoryGraph,
  options: HistoryPrintOptions = {},
): HistoryPrintDocument {
  const title = options.title ?? "History";
  const text = historyCopyText(history, options);
  const pages = paginateHistoryText(text, options.linesPerPage);
  const base = { title, text, pages };
  return { ...base, html: historyPrintHtml(base) };
}
