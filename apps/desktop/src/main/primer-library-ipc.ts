/**
 * IPC registration for the persistent primer database. Every channel follows
 * the document channel contract: authorize the sender, validate the untrusted
 * payload, then call the service. Mutations return path-free entries.
 */
import { documentRefusal, PRIMER_LIBRARY_CHANNELS, type DocumentRefusal } from "../shared/ipc";
import { rejectOpenPayload, type PayloadResult } from "./document-payload";
import type { PrimerLibrary } from "./primer-library";
import {
  parsePrimerLibraryIdPayload,
  parsePrimerLibraryImportPayload,
  parsePrimerLibraryInput,
  parsePrimerLibraryUpdatePayload,
} from "./primer-payload";

export interface PrimerLibraryIpcRegistrar {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
}

export interface PrimerLibraryIpcOptions {
  readonly handle: PrimerLibraryIpcRegistrar["handle"];
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly library: PrimerLibrary;
}

function invalidPayload<T>(result: PayloadResult<T>): DocumentRefusal {
  if (result.ok) throw new Error("invalidPayload called with a successful parse");
  return documentRefusal("invalid-payload", result.message, result.diagnostics);
}

function unexpected(error: unknown): DocumentRefusal {
  console.error("slapgene: primer library operation failed", error);
  return documentRefusal("internal-error", "The primer library operation failed");
}

export function registerPrimerLibraryIpc(options: PrimerLibraryIpcOptions): void {
  const register = (channel: string, handler: (payload: unknown) => unknown): void => {
    options.handle(channel, async (event, payload) => {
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
      try {
        return await handler(payload);
      } catch (error) {
        return unexpected(error);
      }
    });
  };

  register(PRIMER_LIBRARY_CHANNELS.list, (payload) => {
    const parsed = rejectOpenPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.list();
  });

  register(PRIMER_LIBRARY_CHANNELS.add, (payload) => {
    const parsed = parsePrimerLibraryInput(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.add(parsed.value);
  });

  register(PRIMER_LIBRARY_CHANNELS.update, (payload) => {
    const parsed = parsePrimerLibraryUpdatePayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.update(parsed.value);
  });

  register(PRIMER_LIBRARY_CHANNELS.remove, (payload) => {
    const parsed = parsePrimerLibraryIdPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.remove(parsed.value);
  });

  register(PRIMER_LIBRARY_CHANNELS.importDocument, (payload) => {
    const parsed = parsePrimerLibraryImportPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.importFromDocument(parsed.value);
  });

  register(PRIMER_LIBRARY_CHANNELS.importCsv, (payload) => {
    const parsed = rejectOpenPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.importCsv();
  });

  register(PRIMER_LIBRARY_CHANNELS.exportCsv, (payload) => {
    const parsed = rejectOpenPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.exportCsv();
  });
}
