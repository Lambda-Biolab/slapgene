/**
 * Conditioned Electron capture driver.
 *
 * One spec, two captures in the same run:
 *   1. launch the real app with the documented dialog/user-data seams,
 *   2. copy the committed fixture into the temp user-data dir and open it
 *      through the real Open File path (the native dialog is stubbed only by
 *      the documented main-process seam),
 *   3. pin content size, zoom and theme, wait for the renderer to settle,
 *   4. capture the window PNG and the accessibility tree twice,
 *   5. compare the two bitmaps with the spec's explicit volatile masks and
 *      fail on any unmasked differing pixel.
 */
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type ElectronApplication, type Page } from "@playwright/test";

import type { EvidenceApp } from "./launch";
import {
  buildManifestEntry,
  repoRelative,
  sha256File,
  type CaptureManifestEntry,
  type DeterminismRecord,
} from "./manifest";
import { countDifferingPixels, type MaskedPixelDiff, type PixelRect } from "./pixels";
import { waitForRendererSettled } from "./settle";
import type { CaptureSpec } from "./spec";

export interface CaptureContext {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly evidence: EvidenceApp;
  readonly runDir: string;
  readonly repoRoot: string;
  readonly buildId: string;
  readonly headSha: string;
  readonly headDirty: boolean;
}

interface CaptureArtifacts {
  readonly screenshotPath: string;
  readonly screenshotSha256: string;
  readonly accessibilityPath: string;
  readonly accessibilitySha256: string;
}

function setSeamOpenPath(app: ElectronApplication, next: string): Promise<void> {
  return app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, next);
}

/** Resolves a named volatile region to device-pixel coordinates. */
async function resolveMasks(
  page: Page,
  spec: CaptureSpec,
  devicePixelRatio: number,
): Promise<DeterminismRecord["masks"]> {
  const masks: (PixelRect & { readonly id: string; readonly reason: string })[] = [];
  for (const region of spec.volatileRegions) {
    const box = await page.locator(region.selector).first().boundingBox();
    if (box === null) {
      throw new Error(`volatile region ${region.id} (${region.selector}) has no layout box`);
    }
    masks.push({
      id: region.id,
      reason: region.reason,
      x: Math.round(box.x * devicePixelRatio),
      y: Math.round(box.y * devicePixelRatio),
      width: Math.round(box.width * devicePixelRatio),
      height: Math.round(box.height * devicePixelRatio),
    });
  }
  return masks;
}

/** Decodes two screenshots in the main process, where nativeImage exists. */
async function decodeScreenshots(
  app: ElectronApplication,
  paths: readonly string[],
): Promise<{ width: number; height: number; data: Buffer }[]> {
  const decoded = await app.evaluate(
    ({ nativeImage }, screenshotPaths) =>
      screenshotPaths.map((screenshotPath) => {
        const image = nativeImage.createFromPath(screenshotPath);
        if (image.isEmpty()) throw new Error(`could not decode ${screenshotPath}`);
        const size = image.getSize();
        return {
          width: size.width,
          height: size.height,
          data: image.toBitmap().toString("base64"),
        };
      }),
    paths,
  );
  return decoded.map((image) => ({
    width: image.width,
    height: image.height,
    data: Buffer.from(image.data, "base64"),
  }));
}

async function captureOnce(
  page: Page,
  spec: CaptureSpec,
  runDir: string,
  index: 1 | 2,
): Promise<CaptureArtifacts> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await waitForRendererSettled(page, spec.readySelector);

  const screenshotPath = path.join(runDir, spec.id, `capture-${String(index)}.png`);
  mkdirSync(path.dirname(screenshotPath), { recursive: true });
  const png = await page.screenshot({ path: screenshotPath, fullPage: false });
  const screenshotSha256 = createHash("sha256").update(png).digest("hex");
  if (sha256File(screenshotPath) !== screenshotSha256) {
    throw new Error(`written screenshot ${screenshotPath} does not match the returned buffer`);
  }

  // The accessibility tree comes from Chromium itself; Playwright 1.65 no
  // longer exposes `page.accessibility`, and the CDP session is per page.
  const cdp = await page.context().newCDPSession(page);
  const tree = await cdp.send("Accessibility.getFullAXTree");
  await cdp.detach();
  const accessibilityPath = path.join(runDir, spec.id, `capture-${String(index)}.a11y.json`);
  writeFileSync(accessibilityPath, `${JSON.stringify(tree, null, 2)}\n`, "utf8");

  return {
    screenshotPath,
    screenshotSha256,
    accessibilityPath,
    accessibilitySha256: sha256File(accessibilityPath),
  };
}

export async function captureSpec(
  context: CaptureContext,
  spec: CaptureSpec,
  steps: string[],
): Promise<CaptureManifestEntry> {
  const { app, page, runDir, repoRoot } = context;
  const fixtureSource = path.join(repoRoot, spec.fixture);

  steps.push(`apply opengene_evidence_spec=${spec.id}`);
  await app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window === undefined) throw new Error("no BrowserWindow to size");
    window.setContentSize(size.width, size.height);
    window.webContents.setZoomFactor(1);
  }, spec.window);
  await expect
    .poll(() => page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })))
    .toEqual(spec.window);
  const zoom = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window === undefined) throw new Error("no BrowserWindow to read zoom from");
    return window.webContents.getZoomFactor();
  });
  if (zoom !== spec.zoom) {
    throw new Error(`renderer zoom is ${String(zoom)}, expected ${String(spec.zoom)}`);
  }

  const fixtureSha256 = sha256File(fixtureSource);
  const fixtureDir = path.join(context.evidence.userDataDir, "fixtures");
  mkdirSync(fixtureDir, { recursive: true });
  const fixtureCopy = path.join(fixtureDir, path.basename(spec.fixture));
  copyFileSync(fixtureSource, fixtureCopy);
  const fixtureCopySha256 = sha256File(fixtureCopy);
  if (fixtureCopySha256 !== fixtureSha256) {
    throw new Error(`fixture copy ${fixtureCopy} does not match ${fixtureSource}`);
  }
  steps.push(`copy ${spec.fixture} to the temp user-data dir`);

  await setSeamOpenPath(app, fixtureCopy);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
  steps.push("open the fixture through the real Open File path and the documented dialog seam");

  await waitForRendererSettled(page, spec.readySelector);
  const theme = await page.evaluate(() => document.documentElement.dataset["theme"] ?? null);
  if (theme !== spec.theme) {
    throw new Error(`renderer theme is ${String(theme)}, expected ${spec.theme}`);
  }
  const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio);
  const masks = await resolveMasks(page, spec, devicePixelRatio);
  steps.push("wait for the renderer settle signal");
  steps.push("resolve the explicit volatile-region masks");

  const first = await captureOnce(page, spec, runDir, 1);
  steps.push("capture window PNG and accessibility tree (capture 1)");
  const second = await captureOnce(page, spec, runDir, 2);
  steps.push("capture window PNG and accessibility tree (capture 2)");

  const [firstBitmap, secondBitmap] = await decodeScreenshots(app, [
    first.screenshotPath,
    second.screenshotPath,
  ]);
  const actualWindow = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  if (firstBitmap.width !== actualWindow.width || firstBitmap.height !== actualWindow.height) {
    throw new Error(
      `screenshot is ${String(firstBitmap.width)}x${String(firstBitmap.height)}, viewport is ${String(actualWindow.width)}x${String(actualWindow.height)}`,
    );
  }
  if (secondBitmap.width !== firstBitmap.width || secondBitmap.height !== firstBitmap.height) {
    throw new Error("the two captures have different dimensions");
  }
  const pixelDiff: MaskedPixelDiff = countDifferingPixels(
    new Uint8Array(firstBitmap.data),
    new Uint8Array(secondBitmap.data),
    firstBitmap.width,
    firstBitmap.height,
    masks,
  );
  if (pixelDiff.differingPixels > 0) {
    throw new Error(
      `determinism check failed for ${spec.id}: ${String(pixelDiff.differingPixels)} differing pixels outside the ${String(pixelDiff.maskedPixels)} masked pixels`,
    );
  }
  steps.push(
    `compare the two captures: ${String(pixelDiff.differingPixels)} differing pixels outside ${String(pixelDiff.maskedPixels)} masked pixels`,
  );

  const electronVersion = await app.evaluate(() => process.versions.electron);

  return buildManifestEntry({
    spec,
    appBuildId: context.buildId,
    headSha: context.headSha,
    headDirty: context.headDirty,
    fixturePath: spec.fixture,
    fixtureSha256,
    fixtureCopySha256,
    actualWindow,
    zoom,
    capturedAt: new Date().toISOString(),
    screenshotPath: repoRelative(repoRoot, first.screenshotPath),
    screenshotSha256: first.screenshotSha256,
    accessibilityPath: repoRelative(repoRoot, first.accessibilityPath),
    accessibilitySha256: first.accessibilitySha256,
    nodeVersion: process.version,
    electronVersion,
    steps,
    platform: process.platform,
    arch: process.arch,
    masks,
    firstSha256: first.screenshotSha256,
    secondSha256: second.screenshotSha256,
    pixelDiff,
  });
}
