/**
 * IPC registration for application preferences. Every channel authorizes the
 * trusted sender and returns values only; the settings file path never crosses
 * to the renderer. Payload validation lives in the settings service so the same
 * strict shape guards the file and the bridge.
 *
 * A successful update also notifies the main process, which applies the stored
 * appearance to `nativeTheme` and pushes the resolved theme to the renderer.
 * That notification is an effect of a saved value, not part of the response: a
 * failure there is logged and never turns a durable write into a refusal.
 */
import { documentRefusal, SETTINGS_CHANNELS } from "../shared/ipc";
import type { SettingsValues } from "../shared/ipc";
import type { SettingsService } from "./settings";

export interface SettingsIpcOptions {
  readonly handle: (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ) => void;
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly settings: SettingsService;
  /** Called with the validated values after a successful, durable update. */
  readonly onUpdated?: (settings: SettingsValues) => void;
}

export function registerSettingsIpc(options: SettingsIpcOptions): void {
  const register = (channel: string, handler: (payload: unknown) => unknown): void => {
    options.handle(channel, (event, payload) => {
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
        return handler(payload);
      } catch (error) {
        console.error("slapgene: settings operation failed", error);
        return documentRefusal("internal-error", "The settings operation failed");
      }
    });
  };

  register(SETTINGS_CHANNELS.read, () => options.settings.read());
  register(SETTINGS_CHANNELS.update, (payload) => {
    const response = options.settings.update(payload);
    if (response.ok) {
      try {
        options.onUpdated?.(response.settings);
      } catch (error) {
        console.error("slapgene: appearance update failed", error);
      }
    }
    return response;
  });
}
