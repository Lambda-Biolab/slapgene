/**
 * IPC registration for tabular feature export.
 *
 * The renderer computes the exact text with the pure export model; this handler
 * is the only place that chooses and writes a path. The payload is untrusted:
 * the base file name and the text bound are validated before the save sheet
 * opens, and no path crosses IPC in either direction.
 */
import path from "node:path";

import {
  documentRefusal,
  FEATURE_EXPORT_CHANNELS,
  type DocumentRefusal,
  type FeatureExportWriteResponse,
} from "../shared/ipc";
import { parseFeatureExportWritePayload } from "./document-payload";
import type { DocumentDialogPort } from "./document-service";
import { currentWriteEpoch, writeExportDurably, type ExportFilePort } from "./durable-export";

export interface FeatureExportIpcRegistrar {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
}

export interface FeatureExportIpcOptions {
  readonly handle: FeatureExportIpcRegistrar["handle"];
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly dialogs: Pick<DocumentDialogPort, "pickSavePath">;
  readonly files: ExportFilePort;
}

/** Refuse an export, or an overwrite, larger than any export can produce. */
const FEATURE_EXPORT_BYTE_LIMIT = 64 * 1024 * 1024;

function invalidPayload(message: string): DocumentRefusal {
  return documentRefusal("invalid-payload", message);
}

function unexpected(error: unknown): DocumentRefusal {
  console.error("slapgene: feature export failed", error);
  return documentRefusal("export-failed", "The feature export failed");
}

/** The fail-closed sender check this channel runs first. */
function refuseUntrusted(
  options: FeatureExportIpcOptions,
  event: unknown,
): FeatureExportWriteResponse | null {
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

async function pickTarget(
  options: FeatureExportIpcOptions,
  suggestedFileName: string,
): Promise<
  | { readonly ok: true; readonly chosen: string }
  | { readonly ok: false; readonly response: DocumentRefusal }
> {
  let chosen: string | null;
  try {
    chosen = await options.dialogs.pickSavePath(suggestedFileName);
  } catch (error) {
    return {
      ok: false,
      response: documentRefusal(
        "export-failed",
        `The save dialog failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    };
  }
  if (chosen === null) {
    return { ok: false, response: documentRefusal("cancelled", "Export was cancelled") };
  }
  return { ok: true, chosen };
}

/** Refuse an export, or an overwrite, larger than any export can produce. */
function checkSizes(
  options: FeatureExportIpcOptions,
  chosen: string,
  byteLength: number,
): DocumentRefusal | null {
  if (byteLength > FEATURE_EXPORT_BYTE_LIMIT) {
    return documentRefusal("file-too-large", `The export is ${String(byteLength)} bytes`);
  }
  let existingSize: number | null;
  try {
    existingSize = options.files.statSize(chosen);
  } catch {
    return documentRefusal("export-failed", "The target file could not be inspected");
  }
  if (existingSize !== null && existingSize > FEATURE_EXPORT_BYTE_LIMIT) {
    return documentRefusal("file-too-large", `The target file is ${String(existingSize)} bytes`);
  }
  return null;
}

export function registerFeatureExportIpc(options: FeatureExportIpcOptions): void {
  options.handle(
    FEATURE_EXPORT_CHANNELS.write,
    async (event, payload): Promise<FeatureExportWriteResponse> => {
      const untrusted = refuseUntrusted(options, event);
      if (untrusted !== null) return untrusted;

      const parsed = parseFeatureExportWritePayload(payload);
      if (!parsed.ok) return invalidPayload(parsed.message);
      const { suggestedFileName, text } = parsed.value;

      const selectionEpoch = currentWriteEpoch();
      const target = await pickTarget(options, suggestedFileName);
      if (!target.ok) return target.response;

      const bytes = new TextEncoder().encode(text);
      const sizeRefusal = checkSizes(options, target.chosen, bytes.byteLength);
      if (sizeRefusal !== null) return sizeRefusal;

      try {
        writeExportDurably(options.files, target.chosen, bytes, {
          intent: "export-tabular",
          selectionEpoch,
        });
      } catch (error) {
        return unexpected(error);
      }
      return { ok: true, fileName: path.basename(target.chosen) };
    },
  );
}
