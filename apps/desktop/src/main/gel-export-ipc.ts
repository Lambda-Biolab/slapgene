/**
 * IPC registration for the gel fragment-list TSV export.
 *
 * The renderer owns the lane outcome and its formatting; the main process owns
 * the save dialog, the `.tsv` extension check and the write. The payload is
 * untrusted: exact keys, a path-free base name, and text and overwrite bounds
 * are checked before the save sheet opens. A refusal is typed and path-free, so
 * the renderer learns the outcome without learning the path.
 */
import path from "node:path";

import {
  GEL_EXPORT_CHANNELS,
  GEL_FRAGMENT_EXPORT_BYTE_LIMIT,
  GEL_FRAGMENT_EXPORT_FILE_NAME_CHARACTER_LIMIT,
  GEL_FRAGMENT_EXPORT_TEXT_CHARACTER_LIMIT,
  documentRefusal,
  type GelFragmentExportPayload,
  type GelFragmentExportResponse,
} from "../shared/ipc";
import type { DocumentDialogPort } from "./document-service";
import { currentWriteEpoch, writeExportDurably, type ExportFilePort } from "./durable-export";

export interface GelExportIpcRegistrar {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
}

export interface GelExportIpcOptions {
  readonly handle: GelExportIpcRegistrar["handle"];
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly dialogs: Pick<DocumentDialogPort, "pickGelFragmentSavePath">;
  readonly files: ExportFilePort;
}

const PAYLOAD_KEYS = ["suggestedFileName", "text"] as const;

type ParsedPayload =
  | { readonly ok: true; readonly value: GelFragmentExportPayload }
  | { readonly ok: false; readonly message: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(record: Record<string, unknown>): boolean {
  const own = Object.keys(record);
  return (
    own.length === PAYLOAD_KEYS.length &&
    PAYLOAD_KEYS.every((key) => Object.prototype.hasOwnProperty.call(record, key))
  );
}

function parsePayload(input: unknown): ParsedPayload {
  if (!isPlainRecord(input)) {
    return { ok: false, message: "export payload must be an object" };
  }
  if (!hasExactKeys(input)) {
    return {
      ok: false,
      message: "export payload must contain exactly suggestedFileName and text",
    };
  }
  const suggestedFileName = input["suggestedFileName"];
  const text = input["text"];
  if (
    typeof suggestedFileName !== "string" ||
    suggestedFileName.length === 0 ||
    suggestedFileName.length > GEL_FRAGMENT_EXPORT_FILE_NAME_CHARACTER_LIMIT ||
    // eslint-disable-next-line no-control-regex -- a base file name must reject NUL and path separators
    /[\u0000\\/:]/u.test(suggestedFileName)
  ) {
    return { ok: false, message: "suggestedFileName must be a base file name" };
  }
  if (
    typeof text !== "string" ||
    text.length === 0 ||
    text.length > GEL_FRAGMENT_EXPORT_TEXT_CHARACTER_LIMIT
  ) {
    return {
      ok: false,
      message: `text must be 1-${String(GEL_FRAGMENT_EXPORT_TEXT_CHARACTER_LIMIT)} characters`,
    };
  }
  return { ok: true, value: { suggestedFileName, text } };
}

/** The fail-closed sender check every export channel runs first. */
function refuseUntrusted(
  options: GelExportIpcOptions,
  event: unknown,
): GelFragmentExportResponse | null {
  let trusted = false;
  try {
    trusted = options.isTrustedSender(event);
  } catch {
    trusted = false;
  }
  if (!trusted) {
    return documentRefusal(
      "untrusted-sender",
      "The request did not come from the application window",
    );
  }
  return null;
}

/** The save sheet, then the extension gate on whatever path it returned. */
async function pickTarget(
  options: GelExportIpcOptions,
  suggestedFileName: string,
): Promise<
  | { readonly ok: true; readonly chosen: string }
  | { readonly ok: false; readonly response: GelFragmentExportResponse }
> {
  let chosen: string | null;
  try {
    chosen = await options.dialogs.pickGelFragmentSavePath(suggestedFileName);
  } catch (error) {
    console.error("slapgene: gel fragment export dialog failed", error);
    return {
      ok: false,
      response: documentRefusal("export-failed", "The export dialog failed"),
    };
  }
  if (chosen === null) {
    return { ok: false, response: documentRefusal("cancelled", "Export was cancelled") };
  }
  if (!chosen.toLowerCase().endsWith(".tsv")) {
    return {
      ok: false,
      response: documentRefusal("format-mismatch", "The chosen path must use the .tsv extension"),
    };
  }
  return { ok: true, chosen };
}

/** Refuse an export, or an overwrite, larger than any fragment list can produce. */
function checkSizes(
  options: GelExportIpcOptions,
  chosen: string,
  byteLength: number,
): GelFragmentExportResponse | null {
  if (byteLength > GEL_FRAGMENT_EXPORT_BYTE_LIMIT) {
    return documentRefusal("file-too-large", `The export is ${String(byteLength)} bytes`);
  }
  let existingSize: number | null;
  try {
    existingSize = options.files.statSize(chosen);
  } catch {
    return documentRefusal("export-failed", "The target file could not be inspected");
  }
  if (existingSize !== null && existingSize > GEL_FRAGMENT_EXPORT_BYTE_LIMIT) {
    return documentRefusal("file-too-large", `The target file is ${String(existingSize)} bytes`);
  }
  return null;
}

function writeTarget(
  options: GelExportIpcOptions,
  chosen: string,
  bytes: Uint8Array,
  selectionEpoch: number,
): GelFragmentExportResponse | null {
  try {
    writeExportDurably(options.files, chosen, bytes, {
      intent: "export-tabular",
      selectionEpoch,
    });
    return null;
  } catch (error) {
    console.error("slapgene: gel fragment export write failed", error);
    return documentRefusal("export-failed", "The fragment list could not be written");
  }
}

export function registerGelExportIpc(options: GelExportIpcOptions): void {
  options.handle(
    GEL_EXPORT_CHANNELS.fragments,
    async (event, payload): Promise<GelFragmentExportResponse> => {
      const untrusted = refuseUntrusted(options, event);
      if (untrusted !== null) return untrusted;

      const parsed = parsePayload(payload);
      if (!parsed.ok) {
        return documentRefusal("invalid-payload", parsed.message);
      }
      const selectionEpoch = currentWriteEpoch();
      const target = await pickTarget(options, parsed.value.suggestedFileName);
      if (!target.ok) return target.response;

      const bytes = new TextEncoder().encode(parsed.value.text);
      const sizeRefusal = checkSizes(options, target.chosen, bytes.byteLength);
      if (sizeRefusal !== null) return sizeRefusal;

      const writeRefusal = writeTarget(options, target.chosen, bytes, selectionEpoch);
      if (writeRefusal !== null) return writeRefusal;
      return { ok: true, fileName: path.basename(target.chosen), bytes: bytes.byteLength };
    },
  );
}
