import {
  HISTORY_CHANNELS,
  type HistoryExportResponse,
  type HistoryPrintResponse,
} from "../shared/ipc";
import {
  authorizeDialogTarget,
  currentWriteEpoch,
  GuardedWriteError,
  writeExportDurably,
  type FileBinding,
  type GuardedWritePort,
} from "./durable-export";
import { printHistory, type HistoryPrintOptions, type HistoryPrintPayload } from "./history-print";

/**
 * The History text has no 100,000-character clipboard cap: a full tree with
 * parameters is allowed to export. This bound only protects main from an
 * unbounded allocation.
 */
const HISTORY_TEXT_MAXIMUM = 10_000_000;

/** Bound shared with the History print helper; longer payloads fail there. */
const HISTORY_PRINT_MAXIMUM = 10_000_000;

/** Text-only save dialog used by the History export. */
export interface TextSaveDialogPort {
  pickTextSavePath(suggestedName: string): Promise<string | null>;
}

/** Main-owned save dialog used by the History PDF export. */
export interface HistoryPrintDialogPort {
  pickHistoryPdfPath(suggestedName: string): Promise<string | null>;
}

export interface HistoryIpcOptions {
  readonly handle: (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ) => void;
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly dialogs: TextSaveDialogPort;
  /** Guarded durable-write port; the export follows the shared target rules. */
  readonly files: GuardedWritePort;
  /** Main-process lookup of an active document session's source binding. */
  readonly sourceBinding?: (documentId: string) => FileBinding | null;
  /** Optional History-only print/PDF ports; HV12 owns channel registration. */
  readonly print?: HistoryPrintOptions;
}

const ALLOWED_PRINT_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  meta: ["charset"],
  section: ["class", "data-page", "data-total-pages"],
  pre: ["class"],
};
const ALLOWED_PRINT_TAGS = new Set<string>([
  "html",
  "head",
  "meta",
  "title",
  "style",
  "body",
  "section",
  "pre",
]);
const OPEN_PRINT_TAG =
  /^<([a-zA-Z][a-zA-Z0-9-]*)((?:[ \t\n\f\r]+[a-zA-Z_:][a-zA-Z0-9_:.-]*(?:[ \t\n\f\r]*=[ \t\n\f\r]*(?:"[^"<>]*"|'[^'<>]*'|[^ \t\n\f\r"'<>]+))?)*)[ \t\n\f\r]*>$/u;
const CLOSE_PRINT_TAG = /^<\/([a-zA-Z][a-zA-Z0-9-]*)[ \t\n\f\r]*>$/u;
const PRINT_ATTRIBUTE =
  /([a-zA-Z_:][a-zA-Z0-9_:.-]*)(?:[ \t\n\f\r]*=[ \t\n\f\r]*(?:"[^"]*"|'[^']*'|[^ \t\n\f\r"'>]+))?/gu;

function allowedPrintAttributes(tag: string): readonly string[] {
  return ALLOWED_PRINT_ATTRIBUTES[tag] ?? [];
}

function printAttributesAllowed(tag: string, attributes: string): boolean {
  const allowed = new Set(allowedPrintAttributes(tag));
  for (const match of attributes.matchAll(PRINT_ATTRIBUTE)) {
    const name = match[1]?.toLowerCase();
    if (name === undefined || !allowed.has(name)) return false;
  }
  return true;
}

function closingPrintTagAllowed(token: string): boolean {
  const closing = CLOSE_PRINT_TAG.exec(token);
  return closing !== null && ALLOWED_PRINT_TAGS.has(closing[1]?.toLowerCase() ?? "");
}

function openingPrintTagAllowed(token: string): boolean {
  const opening = OPEN_PRINT_TAG.exec(token);
  if (opening === null) return false;
  const tag = opening[1]?.toLowerCase() ?? "";
  if (!ALLOWED_PRINT_TAGS.has(tag)) return false;
  return printAttributesAllowed(tag, opening[2] ?? "");
}

function isAllowedPrintTag(token: string): boolean {
  if (/^<!doctype[ \t\n\f\r]+html[ \t\n\f\r]*>$/iu.test(token)) return true;
  if (/^<\//u.test(token)) return closingPrintTagAllowed(token);
  return openingPrintTagAllowed(token);
}

const FORBIDDEN_STYLE_CONTENT = /@import|url\s*\(|expression\s*\(|behavior\s*:|javascript:/iu;

function printTextAllowed(content: string, inStyle: boolean): boolean {
  if (content.includes("<")) return false;
  return !inStyle || !FORBIDDEN_STYLE_CONTENT.test(content);
}

function nextStyleState(inStyle: boolean, token: string): boolean {
  if (/^<style[ \t\n\f\r]*>$/iu.test(token)) return true;
  if (/^<\/style[ \t\n\f\r]*>$/iu.test(token)) return false;
  return inStyle;
}

/**
 * Renderer HTML is untrusted. The History projection is plain escaped text in
 * a fixed set of elements, so reject any other tag or attribute before the
 * isolated print context ever loads it.
 */
function isAllowedHistoryPrintHtml(html: string): boolean {
  if (html.length === 0 || html.length > HISTORY_PRINT_MAXIMUM) return false;
  let consumed = 0;
  let inStyle = false;
  for (const match of html.matchAll(/<[^>]*>/gu)) {
    const start = match.index ?? 0;
    if (!printTextAllowed(html.slice(consumed, start), inStyle)) return false;
    const token = match[0];
    if (!isAllowedPrintTag(token)) return false;
    inStyle = nextStyleState(inStyle, token);
    consumed = start + token.length;
  }
  if (inStyle) return false;
  return !html.slice(consumed).includes("<");
}

function historyPrintInvalid(message: string): HistoryPrintResponse {
  return { ok: false, code: "history.invalid-print", message };
}

function historyPrintUnavailable(): HistoryPrintResponse {
  return {
    ok: false,
    code: "history.print-unavailable",
    message: "History printing is not wired in this build",
  };
}

function historyWriteRefusal(error: GuardedWriteError): HistoryExportResponse {
  return {
    ok: false,
    code: "history.write-failed",
    message: "The History text file could not be written",
    reason: error.code,
  };
}

/**
 * Validate the renderer's text, choose the path in main, write UTF-8 in main.
 * A refusal never carries the chosen filesystem path.
 */
interface HistoryTextInput {
  readonly text: string;
}

function parseHistoryText(payload: unknown): HistoryTextInput | HistoryExportResponse {
  const text =
    typeof payload === "object" && payload !== null && "text" in payload ? payload.text : undefined;
  if (typeof text !== "string" || text.length === 0 || text.length > HISTORY_TEXT_MAXIMUM) {
    return {
      ok: false,
      code: "history.invalid-text",
      message: `History text must be a non-empty string of at most ${String(HISTORY_TEXT_MAXIMUM)} characters`,
    };
  }
  return { text };
}

function historySourceBinding(
  options: HistoryIpcOptions,
  payload: unknown,
): readonly FileBinding[] {
  const documentId =
    typeof payload === "object" && payload !== null && "documentId" in payload
      ? payload.documentId
      : undefined;
  if (
    options.sourceBinding === undefined ||
    typeof documentId !== "string" ||
    documentId.length === 0 ||
    documentId.length > 256 ||
    /\s/u.test(documentId)
  ) {
    return [];
  }
  const binding = options.sourceBinding(documentId);
  return binding === null ? [] : [binding];
}

async function exportHistoryText(
  options: HistoryIpcOptions,
  payload: unknown,
): Promise<HistoryExportResponse> {
  const parsed = parseHistoryText(payload);
  if ("ok" in parsed) return parsed;
  const forbidden = historySourceBinding(options, payload);
  const selectionEpoch = currentWriteEpoch();
  const target = await options.dialogs.pickTextSavePath("history.txt");
  if (target === null) {
    return {
      ok: false,
      code: "history.cancelled",
      message: "History export was cancelled",
    };
  }
  const authorized = authorizeDialogTarget(options.files, target, "history-text", forbidden, {
    selectionEpoch,
  });
  if (!authorized.ok) return historyWriteRefusal(authorized.error);
  try {
    writeExportDurably(options.files, target, new TextEncoder().encode(parsed.text), {
      authorization: authorized.authorization,
    });
  } catch (error) {
    return historyWriteRefusal(
      error instanceof GuardedWriteError
        ? error
        : new GuardedWriteError("write-failed", "The History text file could not be written"),
    );
  }
  return { ok: true, characters: parsed.text.length };
}

export function registerHistoryIpc(options: HistoryIpcOptions): {
  readonly printHistory: (payload: HistoryPrintPayload) => Promise<HistoryPrintResponse>;
} {
  options.handle(HISTORY_CHANNELS.exportText, async (event, payload) => {
    if (!options.isTrustedSender(event)) {
      throw new Error("slapgene: untrusted IPC sender");
    }
    return exportHistoryText(options, payload);
  });
  options.handle(HISTORY_CHANNELS.print, async (event, payload) => {
    if (!options.isTrustedSender(event)) {
      throw new Error("slapgene: untrusted IPC sender");
    }
    const html =
      typeof payload === "object" && payload !== null && "html" in payload
        ? payload.html
        : undefined;
    if (
      typeof html === "string" &&
      html.length > 0 &&
      html.length <= HISTORY_PRINT_MAXIMUM &&
      !isAllowedHistoryPrintHtml(html)
    ) {
      return historyPrintInvalid(
        "History print HTML contains content outside the escaped History projection",
      );
    }
    if (options.print === undefined) return historyPrintUnavailable();
    return printHistory(options.print, payload);
  });
  return {
    printHistory: async (payload: HistoryPrintPayload): Promise<HistoryPrintResponse> => {
      if (options.print === undefined) return historyPrintUnavailable();
      return printHistory(options.print, payload);
    },
  };
}
