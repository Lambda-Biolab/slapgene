/**
 * IPC registration for the trace import channel.
 *
 * The channel takes no payload. It authorizes the sender first, then delegates
 * to the main-process service, so an untrusted frame never reaches the dialog
 * or the filesystem. The response is path-free by construction.
 */
import { TRACE_CHANNELS, documentRefusal } from "../shared/ipc";
import type { TraceImportService } from "./trace-service";

export interface TraceIpcOptions {
  readonly handle: (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ) => void;
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly service: TraceImportService;
}

export function registerTraceIpc(options: TraceIpcOptions): void {
  options.handle(TRACE_CHANNELS.import, async (event, payload) => {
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
      return documentRefusal("invalid-payload", "Trace import does not accept a payload");
    }
    try {
      return await options.service.import();
    } catch (error) {
      // A port failure may embed a path; log it in main and return a path-free
      // refusal to the renderer.
      console.error("slapgene: trace import failed", error);
      return documentRefusal("internal-error", "The trace import failed");
    }
  });
}
