/**
 * IPC registration for the queued OS-open handshake.
 *
 * Main pushes only an opaque request id to the trusted renderer; the renderer
 * acknowledges that it is subscribed and asks Main to open that request. No
 * filesystem path crosses this bridge and a forged id cannot name a path.
 */
import {
  OS_OPEN_CHANNELS,
  documentRefusal,
  type DocumentOpenAnyResponse,
  type DocumentRefusal,
  type OperationResponse,
} from "../shared/ipc";

export interface OsOpenIpcRegistrar {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
}

export interface OsOpenIpcOptions {
  readonly handle: OsOpenIpcRegistrar["handle"];
  readonly isTrustedSender: (event: unknown) => boolean;
  /** Mark the current renderer subscribed and deliver the next queued request. */
  readonly reportReady: () => void;
  /** Resolve one pending opaque request through the document service. */
  readonly openRequest: (requestId: string) => Promise<DocumentOpenAnyResponse>;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;

function invalidPayload(message: string): DocumentRefusal {
  return documentRefusal("invalid-payload", message);
}

function parseOsOpenRequestPayload(input: unknown): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== "requestId") return null;
  const requestId = (input as { readonly requestId?: unknown }).requestId;
  if (
    typeof requestId !== "string" ||
    requestId.length === 0 ||
    requestId.length > 128 ||
    !REQUEST_ID_PATTERN.test(requestId)
  ) {
    return null;
  }
  return requestId;
}

export function registerOsOpenIpc(options: OsOpenIpcOptions): void {
  const trusted = (event: unknown): boolean => {
    try {
      return options.isTrustedSender(event);
    } catch {
      return false;
    }
  };

  options.handle(OS_OPEN_CHANNELS.ready, (event, payload): OperationResponse => {
    if (!trusted(event)) {
      return documentRefusal(
        "untrusted-sender",
        "The request did not come from the application window",
      );
    }
    if (payload !== undefined && payload !== null) {
      return invalidPayload("The OS open ready signal takes no payload");
    }
    options.reportReady();
    return { ok: true };
  });

  options.handle(
    OS_OPEN_CHANNELS.open,
    async (event, payload): Promise<DocumentOpenAnyResponse> => {
      if (!trusted(event)) {
        return documentRefusal(
          "untrusted-sender",
          "The request did not come from the application window",
        );
      }
      const requestId = parseOsOpenRequestPayload(payload);
      if (requestId === null) {
        return invalidPayload("The OS open request must contain exactly a valid requestId");
      }
      try {
        return await options.openRequest(requestId);
      } catch {
        // Never relay a port error that could contain a filesystem path.
        console.error("slapgene: OS open request failed");
        return documentRefusal("internal-error", "The document operation failed");
      }
    },
  );
}
