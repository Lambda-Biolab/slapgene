/**
 * Main-process whole-window close handshake.
 *
 * Electron's `close` event belongs to the one main window. The first attempt is
 * always prevented and sent to the trusted renderer as one opaque request id;
 * repeated attempts while that request is pending stay prevented without
 * sending another request. Only a matching trusted confirmation can allow the
 * close, and a duplicate or malformed confirmation mutates nothing.
 *
 * No path or document session token crosses this channel: the payload carries
 * only the correlation id and the renderer's allow/cancel decision.
 */
import { randomUUID } from "node:crypto";

import {
  WINDOW_CLOSE_CHANNELS,
  documentRefusal,
  type DocumentRefusal,
  type WindowCloseConfirmationPayload,
  type WindowCloseConfirmationResponse,
  type WindowCloseDecision,
  type WindowCloseRequest,
} from "../shared/ipc";

const REQUEST_ID_LIMIT = 128;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;

interface WindowCloseAttemptEvent {
  preventDefault(): void;
}

interface WindowCloseGuardPorts {
  /** Send one request to the assigned main window's trusted renderer. */
  readonly requestCloseDecision: (request: WindowCloseRequest) => void;
  /** Close the assigned main window after a matching allow confirmation. */
  readonly closeWindow: () => void;
  /** Mint a fresh correlation id; never a path or document session token. */
  readonly nextRequestId: () => string;
}

function invalid(message: string): DocumentRefusal {
  return documentRefusal("invalid-payload", message);
}

function isWindowCloseDecision(value: unknown): value is WindowCloseDecision {
  return value === "allow" || value === "cancel";
}

function isRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= REQUEST_ID_LIMIT &&
    REQUEST_ID_PATTERN.test(value)
  );
}

/**
 * Parse one confirmation with exactly the two contract fields. An extra path
 * or token-smuggling field is malformed and refused before state changes.
 */
function parseConfirmation(
  payload: unknown,
): { readonly ok: true; readonly value: WindowCloseConfirmationPayload } | DocumentRefusal {
  if (typeof payload !== "object" || payload === null) {
    return invalid("The window close confirmation must be an object");
  }
  const keys = Object.keys(payload);
  if (keys.length !== 2 || !keys.includes("requestId") || !keys.includes("decision")) {
    return invalid("The window close confirmation must carry exactly requestId and decision");
  }
  const candidate = payload as { readonly requestId?: unknown; readonly decision?: unknown };
  if (!isRequestId(candidate.requestId)) {
    return invalid("The window close request id is invalid");
  }
  if (!isWindowCloseDecision(candidate.decision)) {
    return invalid("The window close decision must be allow or cancel");
  }
  return {
    ok: true,
    value: { requestId: candidate.requestId, decision: candidate.decision },
  };
}

export class WindowCloseGuard {
  private pendingRequestId: string | null = null;
  private allowNextClose = false;
  private readonly ports: WindowCloseGuardPorts;

  constructor(ports: WindowCloseGuardPorts) {
    this.ports = ports;
  }

  /** True while the renderer still owes one decision for this window. */
  hasPendingRequest(): boolean {
    return this.pendingRequestId !== null;
  }

  /**
   * Electron `close` handler for the assigned main window. It prevents every
   * attempt until Main itself closes the window after an allowed confirmation.
   */
  onCloseAttempt = (event: WindowCloseAttemptEvent): void => {
    if (this.allowNextClose) {
      this.allowNextClose = false;
      return;
    }
    event.preventDefault();
    if (this.pendingRequestId !== null) return;
    const requestId = this.ports.nextRequestId();
    this.pendingRequestId = requestId;
    try {
      this.ports.requestCloseDecision({ requestId });
    } catch {
      // A sender that cannot receive the request must not leave the window
      // stuck with no way to prompt again on the next attempt.
      this.pendingRequestId = null;
    }
  };

  /** Resolve the pending request from a validated, trusted confirmation. */
  confirm(payload: unknown): WindowCloseConfirmationResponse {
    const parsed = parseConfirmation(payload);
    if (!parsed.ok) return parsed;
    const pending = this.pendingRequestId;
    if (pending === null) {
      return invalid("No window close request is pending");
    }
    if (parsed.value.requestId !== pending) {
      return invalid("The window close confirmation does not match the pending request");
    }
    this.pendingRequestId = null;
    if (parsed.value.decision === "cancel") return { ok: true };
    this.allowNextClose = true;
    try {
      this.ports.closeWindow();
    } catch {
      this.allowNextClose = false;
      return documentRefusal("internal-error", "The window could not be closed");
    }
    return { ok: true };
  }

  /** Clear pending and allowed state when the window closes or is replaced. */
  dispose(): void {
    this.pendingRequestId = null;
    this.allowNextClose = false;
  }
}

export function createDefaultWindowCloseGuard(ports: {
  readonly sendRequest: (request: WindowCloseRequest) => void;
  readonly closeWindow: () => void;
}): WindowCloseGuard {
  return new WindowCloseGuard({
    requestCloseDecision: ports.sendRequest,
    closeWindow: ports.closeWindow,
    nextRequestId: () => `window-close-${randomUUID()}`,
  });
}

interface WindowCloseIpcRegistrar {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
}

interface WindowCloseIpcOptions {
  readonly handle: WindowCloseIpcRegistrar["handle"];
  readonly isTrustedSender: (event: unknown) => boolean;
  /** The current main-window guard, or null when no main window exists. */
  readonly guard: () => Pick<WindowCloseGuard, "confirm"> | null;
}

export function registerWindowCloseIpc(options: WindowCloseIpcOptions): void {
  options.handle(WINDOW_CLOSE_CHANNELS.confirm, (event, payload) => {
    let trusted = false;
    try {
      trusted = options.isTrustedSender(event);
    } catch {
      trusted = false;
    }
    if (!trusted) {
      return documentRefusal(
        "untrusted-sender",
        "The window close confirmation did not come from the application window",
      );
    }
    const guard = options.guard();
    if (guard === null) {
      return invalid("No main window close request is pending");
    }
    return guard.confirm(payload);
  });
}
