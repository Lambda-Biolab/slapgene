import { expect, type ElectronApplication } from "@playwright/test";

/**
 * Test cleanup only: exit the Electron process without running the
 * whole-window close handshake. That handshake intentionally prompts for dirty
 * documents, so a generic test teardown would wait for a user decision that no
 * test will make. Dedicated close-path specs (`close.spec.ts` and
 * `close-recovery.spec.ts`) keep exercising the real close flow.
 */
export async function forceExit(app: ElectronApplication): Promise<void> {
  let process: ReturnType<ElectronApplication["process"]>;
  try {
    process = app.process();
  } catch {
    return;
  }
  if (process.exitCode !== null || process.signalCode !== null) return;
  await app
    .evaluate(({ app: electronApp }) => {
      electronApp.exit(0);
    })
    .catch(() => undefined);
  await expect
    .poll(() => process.exitCode !== null || process.signalCode !== null, { timeout: 15_000 })
    .toBe(true);
}
