/**
 * IPC registration for the opt-in remote operation channel.
 *
 * This is the only entry point into the remote client. It refuses an untrusted
 * frame before the client (and therefore the transport) is touched, then lets
 * the client validate the payload. Nothing else in the main process imports the
 * client: document load, autosave, startup and timers never reach it.
 */
import type { RemoteClient, RemoteRefusal, RemoteResponse } from "./remote-client";
import { REMOTE_CHANNEL } from "./remote-protocol";

export interface RemoteIpcRegistrar {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
}

export interface RemoteIpcOptions {
  readonly handle: RemoteIpcRegistrar["handle"];
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly client: RemoteClient;
}

function refusal(code: RemoteRefusal["code"], message: string): RemoteRefusal {
  return { ok: false, code, message, request: null, diagnostics: [] };
}

export function registerRemoteIpc(options: RemoteIpcOptions): void {
  options.handle(REMOTE_CHANNEL, async (event, payload): Promise<RemoteResponse> => {
    let trusted = false;
    try {
      trusted = options.isTrustedSender(event);
    } catch {
      trusted = false;
    }
    if (!trusted) {
      return refusal("untrusted-sender", "The request did not come from the application window");
    }
    try {
      return await options.client.lookup(payload);
    } catch (error) {
      // The request URL and identifiers are not secrets, but the raw error can
      // carry a transport internals message. Log it in main and return a
      // generic named refusal.
      console.error("slapgene: remote operation failed", error);
      return refusal("internal-error", "The remote operation failed");
    }
  });
}
