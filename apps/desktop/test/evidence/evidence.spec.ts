/**
 * Electron evidence capture suite (Wave A groundwork for G18).
 *
 * Runs only under `playwright.evidence.config.ts` (npm run evidence:capture);
 * `playwright.config.ts` points at `./test/e2e`, so nothing here can run as
 * part of `npm run test:e2e`.
 *
 * The suite launches the real app once per spec, opens the committed pUC19
 * fixture through the real Open File path (native dialog replaced only by the
 * documented main-process seam), and captures each spec twice so the two
 * bitmaps prove determinism before a manifest is written. A blank or partial
 * window fails the pixel comparison instead of being stored as evidence.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

import { captureSpec } from "./lib/capture";
import { removeEvidenceUserDataDir, launchEvidenceApp, REPO_ROOT } from "./lib/launch";
import {
  buildCaptureManifest,
  createRunDir,
  writeCaptureManifest,
  type CaptureManifestEntry,
} from "./lib/manifest";
import { CAPTURE_SPECS } from "./lib/specs";
import { validateCaptureSpecs } from "./lib/spec";

function gitOutput(args: readonly string[]): string {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

function utcStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

const specErrors = validateCaptureSpecs(CAPTURE_SPECS);
if (specErrors.length > 0) {
  throw new Error(`invalid evidence capture specs:\n${specErrors.join("\n")}`);
}

const HEAD_SHA = gitOutput(["rev-parse", "HEAD"]);
const HEAD_DIRTY = gitOutput(["status", "--porcelain"]).length > 0;
const BUILD_ID = `evidence-${HEAD_SHA.slice(0, 7)}`;
const EVIDENCE_ROOT = path.join(REPO_ROOT, "evidence", "rewrite");
const RUN_ID = process.env["SLAPGENE_EVIDENCE_RUN_ID"] ?? `${HEAD_SHA.slice(0, 7)}-${utcStamp()}`;
const RUN_DIR = path.join(EVIDENCE_ROOT, RUN_ID);

test("captures every evidence spec twice and writes a deterministic manifest", async () => {
  mkdirSync(EVIDENCE_ROOT, { recursive: true });
  // Refuses to overwrite an existing run id.
  createRunDir(RUN_DIR, RUN_ID);

  const entries: CaptureManifestEntry[] = [];
  for (const spec of CAPTURE_SPECS) {
    // One app per spec: a second open of the same fixture in one window would
    // leave two tabs and change the layout under the second spec.
    const evidence = await launchEvidenceApp(BUILD_ID);
    try {
      const page = await evidence.app.firstWindow();
      await page.waitForLoadState("domcontentloaded");
      const steps: string[] = [
        `launch Electron with SLAPGENE_E2E_DIALOG_SEAM=1 and a temp user-data dir (build ${BUILD_ID})`,
      ];
      entries.push(
        await captureSpec(
          {
            app: evidence.app,
            page,
            evidence,
            runDir: RUN_DIR,
            repoRoot: REPO_ROOT,
            buildId: BUILD_ID,
            headSha: HEAD_SHA,
            headDirty: HEAD_DIRTY,
          },
          spec,
          steps,
        ),
      );
    } finally {
      await evidence.app.close().catch(() => undefined);
      removeEvidenceUserDataDir(evidence.userDataDir);
    }
  }

  expect(entries).toHaveLength(CAPTURE_SPECS.length);
  expect(new Set(entries.map((entry) => entry.screenshot_path)).size).toBe(entries.length);
  for (const entry of entries) {
    expect(entry.determinism.masked_differing_pixels).toBe(0);
    expect(entry.fixture_copy_sha256).toBe(entry.fixture_sha256);
    expect(entry.window).toEqual(entry.window_requested);
    expect(entry.head_sha).toBe(HEAD_SHA);
  }

  const manifest = buildCaptureManifest({
    runId: RUN_ID,
    headSha: HEAD_SHA,
    headDirty: HEAD_DIRTY,
    generatedAt: new Date().toISOString(),
    evidenceRoot: "evidence/rewrite",
    entries,
  });
  const manifestPath = writeCaptureManifest(RUN_DIR, manifest);
  expect(manifestPath).toBe(path.join(RUN_DIR, "manifest.json"));
  // The run is local evidence; print the two paths a reviewer needs.
  process.stdout.write(`evidence manifest: ${manifestPath}\n`);
  for (const entry of entries) {
    process.stdout.write(
      `evidence capture ${entry.spec_id}: ${entry.screenshot_path} (${entry.screenshot_sha256.slice(0, 12)})\n`,
    );
  }
});
