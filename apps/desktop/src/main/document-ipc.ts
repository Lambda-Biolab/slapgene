/**
 * IPC registration for the document channels.
 *
 * Each channel is registered independently, authorizes the sender first, then
 * validates the payload shape, then calls the service. A refusal is a typed
 * response, never a thrown string: an untrusted frame learns nothing and the
 * service is not called, so nothing can change.
 */
import {
  DOCUMENT_CHANNELS,
  FEATURE_CHANNELS,
  GEL_CHANNELS,
  documentRefusal,
  type DocumentRefusal,
} from "../shared/ipc";
import type { DocumentService } from "./document-service";
import {
  parseCreateGelPayload,
  parseCreatePayload,
  parseDocumentIdPayload,
  parseDroppedFilePayload,
  parseDocumentHybridizationPayload,
  parseExportPayload,
  parseImportFeaturesPayload,
  parseOpenRecordsPayload,
  parseRecoveryIdPayload,
  parseRegisterRecoveredAncestorPayload,
  parseSaveGelPayload,
  parseSavePayload,
  rejectOpenPayload,
  type PayloadResult,
} from "./document-payload";

export interface DocumentIpcRegistrar {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
}

export interface DocumentIpcOptions {
  readonly handle: DocumentIpcRegistrar["handle"];
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly service: DocumentService;
}

function invalidPayload<T>(result: PayloadResult<T>): DocumentRefusal {
  if (result.ok) throw new Error("invalidPayload called with a successful parse");
  return documentRefusal("invalid-payload", result.message, result.diagnostics);
}

function unexpected(error: unknown): DocumentRefusal {
  // The raw message may embed a filesystem path from a port failure. Log it in
  // the main process and return a path-free refusal to the renderer.
  console.error("slapgene: document operation failed", error);
  return documentRefusal("internal-error", "The document operation failed");
}

export function registerDocumentIpc(options: DocumentIpcOptions): void {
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

  register(DOCUMENT_CHANNELS.create, (payload) => {
    const parsed = parseCreatePayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.create(parsed.value);
  });

  register(DOCUMENT_CHANNELS.open, (payload) => {
    const parsed = rejectOpenPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.openAny();
  });

  register(DOCUMENT_CHANNELS.openDroppedFile, (payload) => {
    const parsed = parseDroppedFilePayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.openDroppedFile(parsed.value);
  });

  register(DOCUMENT_CHANNELS.inspect, (payload) => {
    const parsed = rejectOpenPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.inspectRecords();
  });

  register(DOCUMENT_CHANNELS.openRecords, (payload) => {
    const parsed = parseOpenRecordsPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.openRecords(parsed.value);
  });

  register(DOCUMENT_CHANNELS.registerRecoveredAncestor, (payload) => {
    const parsed = parseRegisterRecoveredAncestorPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.registerRecoveredAncestor(parsed.value);
  });

  register(FEATURE_CHANNELS.import, (payload) => {
    const parsed = parseImportFeaturesPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.importFeatures(parsed.value);
  });

  register(DOCUMENT_CHANNELS.save, (payload) => {
    const parsed = parseSavePayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.save(parsed.value);
  });

  register(DOCUMENT_CHANNELS.saveAs, (payload) => {
    const parsed = parseSavePayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.saveAs(parsed.value);
  });

  register(DOCUMENT_CHANNELS.setHybridization, (payload) => {
    const parsed = parseDocumentHybridizationPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.setHybridization(parsed.value);
  });

  register(DOCUMENT_CHANNELS.export, (payload) => {
    const parsed = parseExportPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.export(parsed.value);
  });

  register(DOCUMENT_CHANNELS.autosave, (payload) => {
    const parsed = parseSavePayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.autosave(parsed.value);
  });

  register(DOCUMENT_CHANNELS.recoveryList, (payload) => {
    const parsed = rejectOpenPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.listRecoveryEntries();
  });

  register(DOCUMENT_CHANNELS.recoveryRestore, (payload) => {
    const parsed = parseRecoveryIdPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.restoreRecoveryEntry(parsed.value);
  });

  register(DOCUMENT_CHANNELS.recoveryDiscard, (payload) => {
    const parsed = parseRecoveryIdPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.discardRecoveryEntry(parsed.value);
  });

  register(DOCUMENT_CHANNELS.close, (payload) => {
    const parsed = parseDocumentIdPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.close(parsed.value);
  });

  register(GEL_CHANNELS.create, (payload) => {
    const parsed = parseCreateGelPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.createGel(parsed.value);
  });

  register(GEL_CHANNELS.save, (payload) => {
    const parsed = parseSaveGelPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.saveGel(parsed.value);
  });

  register(GEL_CHANNELS.saveAs, (payload) => {
    const parsed = parseSaveGelPayload(payload);
    if (!parsed.ok) return invalidPayload(parsed);
    return options.service.saveGelAs(parsed.value);
  });
}
