import { describe, expect, it } from "vitest";
import {
  isRetryablePackagedLaunchFailure,
  launchPackagedShellWithRetry,
  PACKAGED_LAUNCH_ATTEMPT_TIMEOUT_MS,
  PACKAGED_LAUNCH_MAX_ATTEMPTS,
} from "../e2e/packaged-launch";

function timeoutError(): Error {
  const error = new Error("electron.launch: Timeout 25000ms exceeded.");
  error.name = "TimeoutError";
  return error;
}

describe("isRetryablePackagedLaunchFailure", () => {
  it("accepts an electron.launch timeout", () => {
    expect(isRetryablePackagedLaunchFailure(timeoutError())).toBe(true);
  });

  it("accepts the X-connection messages seen under Xvfb", () => {
    expect(isRetryablePackagedLaunchFailure(new Error("X connection error received"))).toBe(true);
    expect(isRetryablePackagedLaunchFailure(new Error("session closed"))).toBe(true);
    expect(isRetryablePackagedLaunchFailure(new Error("Missing X server or $DISPLAY"))).toBe(true);
  });

  it("rejects a generic launch error", () => {
    expect(
      isRetryablePackagedLaunchFailure(new Error("Failed to launch electron: spawn ENOENT")),
    ).toBe(false);
    expect(isRetryablePackagedLaunchFailure(new Error("Timeout 5000ms exceeded."))).toBe(false);
  });

  it("rejects a non-Error rejection", () => {
    expect(isRetryablePackagedLaunchFailure("session closed")).toBe(false);
    expect(isRetryablePackagedLaunchFailure(undefined)).toBe(false);
  });
});

describe("launchPackagedShellWithRetry", () => {
  it("retries a retryable failure once and logs the original message", async () => {
    const timeouts: number[] = [];
    const log: string[] = [];
    const application = { pid: 42 };

    const result = await launchPackagedShellWithRetry(
      async (timeoutMs) => {
        timeouts.push(timeoutMs);
        if (timeouts.length === 1) throw timeoutError();
        return application;
      },
      { log: (message) => log.push(message) },
    );

    expect(result).toBe(application);
    expect(timeouts).toEqual([
      PACKAGED_LAUNCH_ATTEMPT_TIMEOUT_MS,
      PACKAGED_LAUNCH_ATTEMPT_TIMEOUT_MS,
    ]);
    expect(PACKAGED_LAUNCH_ATTEMPT_TIMEOUT_MS).toBe(25_000);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("electron.launch: Timeout 25000ms exceeded.");
    expect(log[0]).toContain("retrying once");
  });

  it("stops after one retry and rethrows the second failure", async () => {
    const timeouts: number[] = [];
    const first = timeoutError();
    const second = timeoutError();

    await expect(
      launchPackagedShellWithRetry(
        async (timeoutMs) => {
          timeouts.push(timeoutMs);
          throw timeouts.length === 1 ? first : second;
        },
        { log: () => {} },
      ),
    ).rejects.toBe(second);

    expect(timeouts).toHaveLength(PACKAGED_LAUNCH_MAX_ATTEMPTS);
  });

  it("does not retry a genuine launch failure", async () => {
    const log: string[] = [];
    const failure = new Error("SLAPGENE_PACKAGED_BINARY does not exist: /tmp/missing");
    let attempts = 0;

    await expect(
      launchPackagedShellWithRetry(
        async () => {
          attempts += 1;
          throw failure;
        },
        { log: (message) => log.push(message) },
      ),
    ).rejects.toBe(failure);

    expect(attempts).toBe(1);
    expect(log).toEqual([]);
  });
});
