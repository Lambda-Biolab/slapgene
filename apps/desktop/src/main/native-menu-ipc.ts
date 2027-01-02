/**
 * IPC registration for the macOS native menu mirror.
 *
 * The renderer owns the command menu model and sends the current tree whenever
 * capabilities change; main validates and rebuilds the native menu. The sender
 * is authorized first and the payload is parsed only on macOS, so a malformed
 * tree or a non-macOS host cannot reach the application menu.
 */
import {
  MENU_CHANNELS,
  documentRefusal,
  type NativeMenuDefinition,
  type OperationResponse,
} from "../shared/ipc";
import { parseNativeMenus } from "./native-menu";

interface NativeMenuIpcOptions {
  readonly handle: (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ) => void;
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly platform: NodeJS.Platform;
  readonly apply: (menus: readonly NativeMenuDefinition[]) => void;
}

export function registerNativeMenuIpc(options: NativeMenuIpcOptions): void {
  options.handle(MENU_CHANNELS.update, (event, payload: unknown): OperationResponse => {
    if (!options.isTrustedSender(event)) {
      return documentRefusal(
        "untrusted-sender",
        "The native menu did not come from the application window",
      );
    }
    if (options.platform !== "darwin") return { ok: true };
    const menus = parseNativeMenus(payload);
    if (menus === null) {
      return documentRefusal("invalid-payload", "The native menu payload is invalid");
    }
    options.apply(menus);
    return { ok: true };
  });
}
