/**
 * History-only print and PDF helper for the main process.
 *
 * This is deliberately not a generic print service and registers no IPC
 * channel. HV12 may wire it into the shared History channel once preload and
 * menu registration are ready. The renderer supplies the already paginated
 * print HTML; this module validates the bounded payload, chooses a PDF target
 * in main, writes PDF bytes through the durable export port and reports named
 * cancellation or failure outcomes without leaking a filesystem path.
 */
import type { HistoryPrintResponse } from "../shared/ipc";
import {
  authorizeDialogTarget,
  currentWriteEpoch,
  GuardedWriteError,
  writeExportDurably,
  type FileBinding,
  type GuardedWritePort,
} from "./durable-export";

const HISTORY_PRINT_MAXIMUM = 10_000_000;

export interface HistoryPrintPayload {
  readonly html: string;
  readonly mode: "print" | "pdf";
  /** Opaque active-session token; protects the source from aliased overwrite. */
  readonly documentId?: string;
}

export interface HistoryPrintOptions {
  /** Injected OS print and PDF renderer owned by the eventual Electron seam. */
  readonly renderer: {
    printHtml(html: string): Promise<"printed" | "cancelled">;
    renderPdf(html: string): Promise<Uint8Array>;
  };
  /** Main-owned save dialog for the PDF target; null means cancellation. */
  readonly dialogs: {
    pickHistoryPdfPath(suggestedName: string): Promise<string | null>;
  };
  /** Guarded replacement port for the rendered PDF bytes. */
  readonly files: GuardedWritePort;
  /** Main-process lookup of an active document session's source binding. */
  readonly sourceBinding?: (documentId: string) => FileBinding | null;
}

function invalidPrint(message: string): HistoryPrintResponse {
  return { ok: false, code: "history.invalid-print", message };
}

function parsePrintMode(value: unknown): "print" | "pdf" | null {
  return value === "print" || value === "pdf" ? value : null;
}

function parsePrintDocumentId(
  value: unknown,
): { readonly ok: true; readonly documentId?: string } | { readonly ok: false } {
  if (value === undefined) return { ok: true };
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || /\s/u.test(value)) {
    return { ok: false };
  }
  return { ok: true, documentId: value };
}

function parsePayload(payload: unknown): HistoryPrintPayload | HistoryPrintResponse {
  if (typeof payload !== "object" || payload === null) {
    return invalidPrint("History print payload must be an object");
  }
  const record = payload as Record<string, unknown>;
  const html = record["html"];
  if (typeof html !== "string" || html.length === 0 || html.length > HISTORY_PRINT_MAXIMUM) {
    return invalidPrint(
      `History print HTML must be a non-empty string of at most ${String(
        HISTORY_PRINT_MAXIMUM,
      )} characters`,
    );
  }
  const mode = parsePrintMode(record["mode"]);
  if (mode === null) return invalidPrint("History print mode must be print or pdf");
  const parsedDocumentId = parsePrintDocumentId(record["documentId"]);
  if (!parsedDocumentId.ok) {
    return invalidPrint("History print documentId must be an opaque session token");
  }
  return parsedDocumentId.documentId === undefined
    ? { html, mode }
    : { html, mode, documentId: parsedDocumentId.documentId };
}

function isRefusal(value: unknown): value is HistoryPrintResponse {
  return typeof value === "object" && value !== null && "ok" in value && value.ok === false;
}

async function printToPrinter(
  options: HistoryPrintOptions,
  html: string,
): Promise<HistoryPrintResponse> {
  try {
    const outcome = await options.renderer.printHtml(html);
    if (outcome === "cancelled") {
      return {
        ok: false,
        code: "history.print-cancelled",
        message: "History printing was cancelled",
      };
    }
    return { ok: true, mode: "print", characters: html.length };
  } catch {
    return {
      ok: false,
      code: "history.print-failed",
      message: "History printing failed",
    };
  }
}

async function printToPdf(
  options: HistoryPrintOptions,
  html: string,
  documentId?: string,
): Promise<HistoryPrintResponse> {
  let target: string | null;
  const selectionEpoch = currentWriteEpoch();
  try {
    target = await options.dialogs.pickHistoryPdfPath("history.pdf");
  } catch {
    return {
      ok: false,
      code: "history.pdf-failed",
      message: "The History PDF target could not be chosen",
    };
  }
  if (target === null) {
    return {
      ok: false,
      code: "history.pdf-cancelled",
      message: "History PDF export was cancelled",
    };
  }
  const source =
    documentId !== undefined && options.sourceBinding !== undefined
      ? options.sourceBinding(documentId)
      : null;
  const authorized = authorizeDialogTarget(
    options.files,
    target,
    "history-pdf",
    source === null ? [] : [source],
    { selectionEpoch },
  );
  if (!authorized.ok) {
    return {
      ok: false,
      code: "history.pdf-write-failed",
      message: "The History PDF target is not safe to write",
      reason: authorized.error.code,
    };
  }
  let bytes: Uint8Array;
  try {
    bytes = await options.renderer.renderPdf(html);
  } catch {
    return {
      ok: false,
      code: "history.pdf-failed",
      message: "The History PDF could not be rendered",
    };
  }
  try {
    writeExportDurably(options.files, target, bytes, {
      authorization: authorized.authorization,
    });
  } catch (error) {
    return {
      ok: false,
      code: "history.pdf-write-failed",
      message: "The History PDF could not be written",
      ...(error instanceof GuardedWriteError ? { reason: error.code } : {}),
    };
  }
  return { ok: true, mode: "pdf", bytes: bytes.length };
}

/** Validate one print or PDF payload and route it through the injected ports. */
export async function printHistory(
  options: HistoryPrintOptions,
  payload: unknown,
): Promise<HistoryPrintResponse> {
  const parsed = parsePayload(payload);
  if (isRefusal(parsed)) return parsed;
  return parsed.mode === "pdf"
    ? printToPdf(options, parsed.html, parsed.documentId)
    : printToPrinter(options, parsed.html);
}
