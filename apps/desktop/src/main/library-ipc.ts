/**
 * IPC registration for batch conversion and the document library (collection
 * and recent files). Every channel follows the document channel contract:
 * authorize the sender, validate the untrusted payload, then call the service.
 */
import {
  BATCH_CHANNELS,
  COLLECTION_CHANNELS,
  RECENT_CHANNELS,
  documentRefusal,
  type DocumentRefusal,
} from "../shared/ipc";
import type { BatchService } from "./batch-service";
import type { DocumentLibrary } from "./document-library";
import {
  parseBatchPlanPayload,
  parseBatchRunPayload,
  parseHistoryTrimPlanPayload,
  parseSaveSelectedHistoryTrimPayload,
  parseCollectionIdPayload,
  parseDocumentIdPayload,
  parseRecentIdPayload,
  rejectOpenPayload,
  type PayloadResult,
} from "./document-payload";

export interface LibraryIpcRegistrar {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
}

export interface LibraryIpcOptions {
  readonly handle: LibraryIpcRegistrar["handle"];
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly batch: BatchService;
  readonly library: DocumentLibrary;
}

function invalidPayload<T>(result: PayloadResult<T>): DocumentRefusal {
  if (result.ok) throw new Error("invalidPayload called with a successful parse");
  return documentRefusal("invalid-payload", result.message, result.diagnostics);
}

function unexpected(error: unknown): DocumentRefusal {
  console.error("slapgene: library operation failed", error);
  return documentRefusal("internal-error", "The operation failed");
}

export function registerLibraryIpc(options: LibraryIpcOptions): void {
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

  register(BATCH_CHANNELS.plan, (payload) => {
    const parsed = parseBatchPlanPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.batch.plan(parsed.value);
  });

  register(BATCH_CHANNELS.run, (payload) => {
    const parsed = parseBatchRunPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.batch.run(parsed.value);
  });

  register(BATCH_CHANNELS.planHistoryTrim, (payload) => {
    const parsed = parseHistoryTrimPlanPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.batch.planHistoryTrim(parsed.value);
  });

  register(BATCH_CHANNELS.saveSelectedHistoryTrim, (payload) => {
    const parsed = parseSaveSelectedHistoryTrimPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.batch.saveSelectedHistoryTrim(parsed.value);
  });

  register(COLLECTION_CHANNELS.list, (payload) => {
    const parsed = rejectOpenPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.listCollection();
  });

  register(COLLECTION_CHANNELS.addCurrent, (payload) => {
    const parsed = parseDocumentIdPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.addCurrent(parsed.value);
  });

  register(COLLECTION_CHANNELS.remove, (payload) => {
    const parsed = parseCollectionIdPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.removeFromCollection(parsed.value);
  });

  register(COLLECTION_CHANNELS.open, (payload) => {
    const parsed = parseCollectionIdPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.openCollectionEntry(parsed.value);
  });

  register(RECENT_CHANNELS.list, (payload) => {
    const parsed = rejectOpenPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.listRecent();
  });

  register(RECENT_CHANNELS.open, (payload) => {
    const parsed = parseRecentIdPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.library.openRecentFile(parsed.value);
  });
}
