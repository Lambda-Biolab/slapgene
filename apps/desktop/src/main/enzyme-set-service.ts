/**
 * Main-process enzyme set file export and import.
 *
 * A set file is text, not a document: no `MoleculeDocument`, revision or save
 * path touches the document service. The service picks one path through the
 * same dialog port and test seam the other file operations use, bounds the
 * bytes, and returns path-free responses so the renderer never sees a path.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import {
  documentRefusal,
  type EnzymeSetExportPayload,
  type EnzymeSetExportResponse,
  type EnzymeSetImportResponse,
} from "../shared/ipc";
import {
  currentWriteEpoch,
  writeExportDurablyAsync,
  type AsyncDurableWritePort,
} from "./durable-export";
import { createNodeAsyncDurableWritePort } from "./node-ports";

/** A set file is small; this bound keeps a hand-edited file from growing one. */
export const ENZYME_SET_FILE_MAX_BYTES = 1024 * 1024;

export interface EnzymeSetDialogPort {
  pickEnzymeSetSavePath(suggestedName: string): Promise<string | null>;
  pickEnzymeSetOpenPath(): Promise<string | null>;
}

export interface EnzymeSetService {
  exportFile(payload: EnzymeSetExportPayload): Promise<EnzymeSetExportResponse>;
  importFile(): Promise<EnzymeSetImportResponse>;
}

export interface EnzymeSetServiceOptions {
  readonly dialogs: EnzymeSetDialogPort;
  /**
   * Asynchronous durable-write port. Production uses the Node implementation;
   * tests supply a fake so a failed step can be simulated without touching the
   * real filesystem.
   */
  readonly files?: AsyncDurableWritePort;
}

export function createEnzymeSetService(options: EnzymeSetServiceOptions): EnzymeSetService {
  const files = options.files ?? createNodeAsyncDurableWritePort();
  return {
    async exportFile(payload: EnzymeSetExportPayload): Promise<EnzymeSetExportResponse> {
      if (path.basename(payload.fileName) !== payload.fileName) {
        return documentRefusal("invalid-payload", "The suggested file name must be a base name");
      }
      if (Buffer.byteLength(payload.text, "utf8") > ENZYME_SET_FILE_MAX_BYTES) {
        return documentRefusal(
          "invalid-payload",
          `The set file exceeds ${String(ENZYME_SET_FILE_MAX_BYTES)} bytes`,
        );
      }
      const selectionEpoch = currentWriteEpoch();
      let chosen: string | null;
      try {
        chosen = await options.dialogs.pickEnzymeSetSavePath(payload.fileName);
      } catch (error) {
        console.error("slapgene: enzyme set save dialog failed", error);
        return documentRefusal("export-failed", "The save dialog failed");
      }
      if (chosen === null) {
        return documentRefusal("cancelled", "Enzyme set export was cancelled");
      }
      try {
        await writeExportDurablyAsync(files, chosen, new TextEncoder().encode(payload.text), {
          intent: "export-tabular",
          selectionEpoch,
        });
      } catch (error) {
        console.error("slapgene: enzyme set write failed", error);
        return documentRefusal("export-failed", "The enzyme set file could not be written");
      }
      return { ok: true, fileName: path.basename(chosen) };
    },

    async importFile(): Promise<EnzymeSetImportResponse> {
      let chosen: string | null;
      try {
        chosen = await options.dialogs.pickEnzymeSetOpenPath();
      } catch (error) {
        console.error("slapgene: enzyme set open dialog failed", error);
        return documentRefusal("file-unreadable", "The open dialog failed");
      }
      if (chosen === null) {
        return documentRefusal("cancelled", "Enzyme set import was cancelled");
      }
      let size: number;
      try {
        size = (await stat(chosen)).size;
      } catch (error) {
        console.error("slapgene: enzyme set stat failed", error);
        return documentRefusal("file-unreadable", "The selected set file could not be inspected");
      }
      if (size > ENZYME_SET_FILE_MAX_BYTES) {
        return documentRefusal(
          "file-too-large",
          `The selected set file is ${String(size)} bytes; the limit is ${String(ENZYME_SET_FILE_MAX_BYTES)}`,
        );
      }
      let data: string;
      try {
        data = await readFile(chosen, "utf8");
      } catch (error) {
        console.error("slapgene: enzyme set read failed", error);
        return documentRefusal("file-unreadable", "The selected set file could not be read");
      }
      // Re-check the bytes actually read: the file can change between the stat
      // and the read, and the channel contract is a bounded file, not a bounded
      // pre-read size.
      if (Buffer.byteLength(data, "utf8") > ENZYME_SET_FILE_MAX_BYTES) {
        return documentRefusal(
          "file-too-large",
          `The selected set file exceeds ${String(ENZYME_SET_FILE_MAX_BYTES)} bytes`,
        );
      }
      return { ok: true, fileName: path.basename(chosen), data };
    },
  };
}
