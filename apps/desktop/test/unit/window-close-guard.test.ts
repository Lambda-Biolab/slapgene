import { describe, expect, it, vi } from "vitest";

import { WINDOW_CLOSE_CHANNELS, type WindowCloseRequest } from "../../src/shared/ipc";
import {
  WindowCloseGuard,
  createDefaultWindowCloseGuard,
  registerWindowCloseIpc,
} from "../../src/main/window-close-guard";

function setupGuard() {
  const requests: WindowCloseRequest[] = [];
  let counter = 0;
  const closeWindow = vi.fn();
  const guard = new WindowCloseGuard({
    requestCloseDecision: (request) => {
      requests.push(request);
    },
    closeWindow,
    nextRequestId: () => `attempt-${String(++counter)}`,
  });
  return { guard, requests, closeWindow, event: { preventDefault: vi.fn<() => void>() } };
}

describe("WindowCloseGuard", () => {
  it("prevents the first close, sends one request and keeps repeated attempts idempotent", () => {
    const { guard, requests, closeWindow, event } = setupGuard();

    guard.onCloseAttempt(event);
    guard.onCloseAttempt(event);
    guard.onCloseAttempt(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(3);
    expect(requests).toEqual([{ requestId: "attempt-1" }]);
    expect(guard.hasPendingRequest()).toBe(true);
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("closes only on a matching allow and rejects a duplicate confirmation", () => {
    const { guard, requests, closeWindow, event } = setupGuard();
    guard.onCloseAttempt(event);
    const requestId = requests[0]?.requestId ?? "";

    expect(guard.confirm({ requestId, decision: "allow" })).toEqual({ ok: true });
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(guard.hasPendingRequest()).toBe(false);

    // Main's own close callback now passes through the guard's close listener.
    guard.onCloseAttempt(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(closeWindow).toHaveBeenCalledTimes(1);

    const duplicate = guard.confirm({ requestId, decision: "allow" });
    expect(duplicate).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it("leaves the window open on cancel and allows a later request with a new id", () => {
    const { guard, requests, closeWindow, event } = setupGuard();
    guard.onCloseAttempt(event);
    const firstId = requests[0]?.requestId ?? "";

    expect(guard.confirm({ requestId: firstId, decision: "cancel" })).toEqual({ ok: true });
    expect(closeWindow).not.toHaveBeenCalled();
    expect(guard.hasPendingRequest()).toBe(false);

    guard.onCloseAttempt(event);
    expect(requests).toEqual([{ requestId: "attempt-1" }, { requestId: "attempt-2" }]);
    const staleAllow = guard.confirm({ requestId: firstId, decision: "allow" });
    expect(staleAllow).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(closeWindow).not.toHaveBeenCalled();
    expect(guard.hasPendingRequest()).toBe(true);
  });

  it("refuses malformed, extra-field and mismatched confirmations without clearing pending", () => {
    const { guard, requests, closeWindow, event } = setupGuard();
    guard.onCloseAttempt(event);
    const requestId = requests[0]?.requestId ?? "";

    const invalidPayloads: readonly unknown[] = [
      null,
      "allow",
      [],
      {},
      { requestId },
      { decision: "allow" },
      { requestId, decision: "close" },
      { requestId, decision: "allow", path: "/tmp/secret.dna" },
      { requestId: "", decision: "allow" },
      { requestId: "bad id", decision: "allow" },
      { requestId: `${"a".repeat(129)}`, decision: "allow" },
      { requestId: 7, decision: "allow" },
      { requestId: "attempt-wrong", decision: "allow" },
    ];
    for (const payload of invalidPayloads) {
      expect(guard.confirm(payload), JSON.stringify(payload)).toMatchObject({
        ok: false,
        code: "invalid-payload",
      });
    }
    expect(closeWindow).not.toHaveBeenCalled();
    expect(guard.hasPendingRequest()).toBe(true);
    expect(guard.confirm({ requestId, decision: "allow" })).toEqual({ ok: true });
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it("refuses a confirmation when no request is pending and clears state on dispose", () => {
    const { guard, requests, closeWindow, event } = setupGuard();
    expect(guard.confirm({ requestId: "attempt-1", decision: "allow" })).toMatchObject({
      ok: false,
      code: "invalid-payload",
    });

    guard.onCloseAttempt(event);
    const requestId = requests[0]?.requestId ?? "";
    guard.dispose();
    expect(guard.hasPendingRequest()).toBe(false);
    expect(guard.confirm({ requestId, decision: "allow" })).toMatchObject({
      ok: false,
      code: "invalid-payload",
    });
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("recovers when sending the request throws and when closing the window throws", () => {
    let sendShouldThrow = true;
    const closeWindow = vi.fn(() => {
      throw new Error("window destroyed");
    });
    const guard = new WindowCloseGuard({
      requestCloseDecision: () => {
        if (sendShouldThrow) throw new Error("send failed");
      },
      closeWindow,
      nextRequestId: () => "attempt-1",
    });
    const event = { preventDefault: vi.fn<() => void>() };

    guard.onCloseAttempt(event);
    expect(guard.hasPendingRequest()).toBe(false);

    sendShouldThrow = false;
    guard.onCloseAttempt(event);
    expect(guard.hasPendingRequest()).toBe(true);
    expect(guard.confirm({ requestId: "attempt-1", decision: "allow" })).toMatchObject({
      ok: false,
      code: "internal-error",
    });
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(guard.hasPendingRequest()).toBe(false);
  });

  it("mints opaque default request ids without path or session token content", () => {
    const requests: WindowCloseRequest[] = [];
    const guard = createDefaultWindowCloseGuard({
      sendRequest: (request) => requests.push(request),
      closeWindow: vi.fn(),
    });
    guard.onCloseAttempt({ preventDefault: vi.fn() });
    const requestId = requests[0]?.requestId ?? "";
    expect(requestId).toMatch(/^window-close-[0-9a-f-]+$/u);
    expect(requestId).not.toContain("/");
  });
});

describe("registerWindowCloseIpc", () => {
  function setup(trusted: boolean, guard: WindowCloseGuard | null) {
    const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
    registerWindowCloseIpc({
      handle: (channel, listener) => {
        handlers.set(channel, listener);
      },
      isTrustedSender: (event) => event === "trusted" && trusted,
      guard: () => guard,
    });
    return handlers;
  }

  it("refuses an untrusted sender before touching the pending request", () => {
    const { guard, requests, closeWindow, event } = setupGuard();
    guard.onCloseAttempt(event);
    const requestId = requests[0]?.requestId ?? "";
    const handlers = setup(false, guard);
    const handler = handlers.get(WINDOW_CLOSE_CHANNELS.confirm);
    expect(handler).toBeDefined();

    const response = handler?.("untrusted", { requestId, decision: "allow" });
    expect(response).toMatchObject({ ok: false, code: "untrusted-sender" });
    expect(closeWindow).not.toHaveBeenCalled();
    expect(guard.hasPendingRequest()).toBe(true);

    const trustedHandlers = setup(true, guard);
    expect(
      trustedHandlers.get(WINDOW_CLOSE_CHANNELS.confirm)?.("trusted", {
        requestId,
        decision: "allow",
      }),
    ).toEqual({ ok: true });
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it("refuses when no main-window guard exists", () => {
    const handlers = setup(true, null);
    expect(
      handlers.get(WINDOW_CLOSE_CHANNELS.confirm)?.("trusted", {
        requestId: "attempt-1",
        decision: "allow",
      }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
  });
});
