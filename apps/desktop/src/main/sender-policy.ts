/**
 * Pure sender-authorization policy. The main process builds these facts from the
 * Electron event; unit tests exercise the predicate without an Electron runtime.
 *
 * A document request is trusted only when it comes from the single application
 * window's own `webContents`, on its top frame, from the privileged
 * `app://bundle` origin. Anything else returns a typed refusal and mutates
 * nothing.
 */
export interface SenderFacts {
  readonly senderIsMainWindow: boolean;
  readonly frameIsTop: boolean;
  readonly frameUrl: string;
}

const TRUSTED_PROTOCOL = "app:";
const TRUSTED_HOST = "bundle";

export function isTrustedIpcSender(facts: SenderFacts): boolean {
  if (!facts.senderIsMainWindow) return false;
  if (!facts.frameIsTop) return false;
  try {
    const url = new URL(facts.frameUrl);
    return url.protocol === TRUSTED_PROTOCOL && url.hostname === TRUSTED_HOST;
  } catch {
    return false;
  }
}
