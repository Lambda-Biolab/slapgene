/**
 * Cold-launch retry policy for the packaged-artifact smoke test.
 *
 * The first `packaged.spec.ts` run after `npm run package` has failed six times
 * with `Fixture "packagedApp" timeout of 60000ms exceeded` and passed on an
 * immediate rerun with no code change. A direct probe found `X connection error
 * received` / `session closed` on the failing run and a 0.2-0.4 s warm launch on
 * the next one, so the hang is a dead X connection in the worker, not app
 * startup.
 *
 * Playwright's `electron.launch` does not reject when that connection dies, so
 * the fixture timeout is what expires. Giving each attempt its own launch
 * timeout turns the hang into a bounded `TimeoutError` that can be retried once.
 * Any other launch error still propagates unchanged.
 */
export const PACKAGED_LAUNCH_ATTEMPT_TIMEOUT_MS = 25_000;
export const PACKAGED_LAUNCH_MAX_ATTEMPTS = 2;

/** X-connection failures observed under Xvfb, plus the messages Electron relays for them. */
const X_CONNECTION_FAILURE = /X connection|session closed|Missing X server/i;
const LAUNCH_TIMEOUT = /electron\.launch: Timeout \d+ms exceeded/i;

export function isRetryablePackagedLaunchFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return LAUNCH_TIMEOUT.test(error.message) || X_CONNECTION_FAILURE.test(error.message);
}

export interface PackagedLaunchRetryOptions {
  /** Receives the first failure so a retry is visible in the gate log. */
  readonly log?: (message: string) => void;
}

function failureMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Runs `launch` with at most {@link PACKAGED_LAUNCH_MAX_ATTEMPTS} attempts and
 * rethrows the last error. Two 25 s attempts plus the suite overhead stay inside
 * the 60 s worker-fixture timeout, so a persistent hang still fails the test.
 */
export async function launchPackagedShellWithRetry<T>(
  launch: (timeoutMs: number) => Promise<T>,
  options: PackagedLaunchRetryOptions = {},
): Promise<T> {
  const log = options.log ?? ((message: string) => console.warn(message));
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await launch(PACKAGED_LAUNCH_ATTEMPT_TIMEOUT_MS);
    } catch (error) {
      const retryable = isRetryablePackagedLaunchFailure(error);
      if (!retryable || attempt >= PACKAGED_LAUNCH_MAX_ATTEMPTS) throw error;
      log(
        `packaged launch attempt ${attempt}/${PACKAGED_LAUNCH_MAX_ATTEMPTS} failed: ` +
          `${failureMessage(error)}; retrying once after a fresh launch`,
      );
    }
  }
}
