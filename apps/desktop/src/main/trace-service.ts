/**
 * Main-process import of a Sanger trace file.
 *
 * A trace is not a document: it has no `MoleculeDocument`, no repository
 * format, no revision and no save path. This service therefore does not touch
 * the document service or the documentId map. It picks one file through the
 * same documented dialog seam the document service uses, bounds it, and returns
 * the bytes with the base name. The renderer decodes them with the
 * `@slapgene/science` trace reader, so the named `science.trace.*` diagnostic
 * comes from the one decoder rather than a second implementation here.
 */
import path from "node:path";

import { documentRefusal, type TraceImportResponse } from "../shared/ipc";

/**
 * Byte ceiling applied before the file is read. The decoder's own limits cap
 * samples, bases and directory entries; the largest legal ABIF payload is about
 * 40 MB (5,000,000 samples x 4 channels x 2 bytes) before tag overhead, so 64 MiB
 * bounds memory without rejecting a trace the decoder would accept.
 */
export const TRACE_MAX_BYTES = 64 * 1024 * 1024;

export interface TraceDialogPort {
  pickTraceOpenPath(): Promise<string | null>;
}

export interface TraceFilePort {
  /** Byte size, or null when the path does not exist or is not a file. */
  statSize(targetPath: string): number | null;
  readFile(targetPath: string): Uint8Array;
}

export interface TraceImportService {
  import(): Promise<TraceImportResponse>;
}

export interface TraceImportServiceOptions {
  readonly dialogs: TraceDialogPort;
  readonly files: TraceFilePort;
}

export function createTraceImportService(options: TraceImportServiceOptions): TraceImportService {
  return {
    async import(): Promise<TraceImportResponse> {
      let chosen: string | null;
      try {
        chosen = await options.dialogs.pickTraceOpenPath();
      } catch (error) {
        console.error("slapgene: trace dialog failed", error);
        return documentRefusal("file-unreadable", "The trace dialog failed");
      }
      if (chosen === null) return documentRefusal("cancelled", "Trace import was cancelled");

      let size: number | null;
      try {
        size = options.files.statSize(chosen);
      } catch (error) {
        console.error("slapgene: trace stat failed", error);
        return documentRefusal("file-unreadable", "The selected trace could not be inspected");
      }
      if (size === null) {
        return documentRefusal("file-unreadable", "The selected trace does not exist");
      }
      if (size > TRACE_MAX_BYTES) {
        return documentRefusal(
          "file-too-large",
          `The selected trace is ${String(size)} bytes; the limit is ${String(TRACE_MAX_BYTES)}`,
        );
      }

      let bytes: Uint8Array;
      try {
        bytes = options.files.readFile(chosen);
      } catch (error) {
        console.error("slapgene: trace read failed", error);
        return documentRefusal("file-unreadable", "The selected trace could not be read");
      }
      if (bytes.length > TRACE_MAX_BYTES) {
        return documentRefusal(
          "file-too-large",
          `The selected trace is ${String(bytes.length)} bytes; the limit is ${String(TRACE_MAX_BYTES)}`,
        );
      }

      return {
        ok: true,
        fileName: path.basename(chosen),
        data: Buffer.from(bytes).toString("base64"),
      };
    },
  };
}
