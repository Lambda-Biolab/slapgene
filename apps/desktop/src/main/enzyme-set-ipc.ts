/**
 * IPC registration for enzyme set files.
 *
 * Both channels authorize the sender first, then validate the untrusted
 * payload before the service touches a dialog or the filesystem. Responses are
 * path-free by construction.
 */
import { ENZYME_SET_CHANNELS, documentRefusal, type EnzymeSetExportPayload } from "../shared/ipc";
import { ENZYME_SET_FILE_MAX_BYTES, type EnzymeSetService } from "./enzyme-set-service";

export interface EnzymeSetIpcOptions {
  readonly handle: (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ) => void;
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly service: EnzymeSetService;
}

const PAYLOAD_KEYS = ["fileName", "text"] as const;
const FILE_NAME_MAX_CHARACTERS = 200;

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

/** A path-free base name: bounded, not a dot entry, no separators or NUL. */
function isPathFreeBaseName(fileName: unknown): fileName is string {
  if (typeof fileName !== "string") return false;
  return (
    fileName.length > 0 &&
    fileName.length <= FILE_NAME_MAX_CHARACTERS &&
    fileName !== "." &&
    fileName !== ".." &&
    // eslint-disable-next-line no-control-regex -- a file name must reject NUL and path separators
    !/[\u0000\\/]/u.test(fileName)
  );
}

function parseExportPayload(payload: unknown): EnzymeSetExportPayload | null {
  if (!isPlainRecord(payload) || !hasExactKeys(payload)) return null;
  const fileName = payload["fileName"];
  const text = payload["text"];
  if (typeof text !== "string") return null;
  if (!isPathFreeBaseName(fileName)) return null;
  if (text.length === 0 || text.length > ENZYME_SET_FILE_MAX_BYTES) return null;
  return { fileName, text };
}

export function registerEnzymeSetIpc(options: EnzymeSetIpcOptions): void {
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
        console.error("slapgene: enzyme set operation failed", error);
        return documentRefusal("internal-error", "The enzyme set operation failed");
      }
    });
  };

  register(ENZYME_SET_CHANNELS.export, (payload) => {
    const parsed = parseExportPayload(payload);
    if (parsed === null) {
      return documentRefusal("invalid-payload", "The export request is not a file name and text");
    }
    return options.service.exportFile(parsed);
  });

  register(ENZYME_SET_CHANNELS.import, (payload) => {
    if (payload !== undefined && payload !== null) {
      return documentRefusal("invalid-payload", "Enzyme set import does not accept a payload");
    }
    return options.service.importFile();
  });
}
