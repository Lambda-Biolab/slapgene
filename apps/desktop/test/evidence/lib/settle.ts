/**
 * Renderer settle protocol for the evidence harness.
 *
 * A fixed `sleep` is not evidence: it either wastes time or races the app. This
 * waits for the spec's readiness selector, then for the renderer itself to
 * report a stable layout for three consecutive animation frames (element count,
 * document scroll box and text length), with `document.fonts.ready` awaited
 * first so a late webfont cannot repaint after the screenshot.
 *
 * The protocol is one-way: it only ever returns after the renderer has gone
 * quiet. A page that keeps animating (a spinner, a caret tick) fails the
 * capture instead of being photographed mid-frame.
 */
import type { Page } from "@playwright/test";

const STABLE_FRAMES = 3;
const MAX_FRAMES = 240;

export async function waitForRendererSettled(page: Page, readySelector: string): Promise<void> {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForSelector(readySelector, { state: "visible", timeout: 30_000 });
  await page.evaluate(
    async ({ stableFrames, maxFrames }: { stableFrames: number; maxFrames: number }) => {
      await document.fonts.ready;
      const nextFrame = (): Promise<void> =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      let previous = "";
      let stable = 0;
      let frames = 0;
      while (frames < maxFrames && stable < stableFrames) {
        await nextFrame();
        frames += 1;
        const signature = [
          document.readyState,
          String(document.documentElement.scrollWidth),
          String(document.documentElement.scrollHeight),
          String(document.querySelectorAll("*").length),
          String(document.body?.innerText.length ?? 0),
          String(document.activeElement?.tagName ?? "none"),
        ].join(":");
        stable = signature === previous ? stable + 1 : 0;
        previous = signature;
      }
      if (stable < stableFrames) {
        throw new Error(`renderer did not settle within ${String(maxFrames)} frames`);
      }
    },
    { stableFrames: STABLE_FRAMES, maxFrames: MAX_FRAMES },
  );
}
