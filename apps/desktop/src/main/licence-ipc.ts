/**
 * IPC registration for the licence inventory channel.
 *
 * The channel takes no payload. It authorizes the sender first, then delegates
 * to the main-process reader, so an untrusted frame never reaches the bundled
 * resources. The response is path-free by construction.
 */
import { LICENCE_CHANNELS, documentRefusal } from "../shared/ipc";
import type { LicenceInventoryService } from "./licence-inventory";

export interface LicenceIpcOptions {
  readonly handle: (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ) => void;
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly service: LicenceInventoryService;
}

export function registerLicenceIpc(options: LicenceIpcOptions): void {
  options.handle(LICENCE_CHANNELS.read, (event, payload) => {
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
    if (payload !== undefined && payload !== null) {
      return documentRefusal("invalid-payload", "Licence data does not accept a payload");
    }
    return options.service.read();
  });
}
