/**
 * Machine-readable capture manifest for the Electron evidence harness.
 *
 * Every capture writes one entry into `evidence/rewrite/<run-id>/manifest.json`.
 * The run directory is created exclusively, so an existing run id is never
 * overwritten. The fields below are the fixed capture conditions; the only
 * declared volatile fields are the run id, the capture timestamps and the
 * artifact paths that embed the run id.
 *
 * No Electron or Playwright import lives here so the unit suite can build and
 * validate a manifest without launching the app.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { MaskedPixelDiff, PixelRect } from "./pixels";
import { CHANNEL_TOLERANCE } from "./pixels";
import type { CaptureSpec } from "./spec";

/** A differing pixel outside the explicit volatile masks fails the run. */
export const MAX_DIFFERING_PIXELS = 0;

/** Why a per-channel tolerance exists at all (documented in the run manifest). */
export const TOLERANCE_REASON =
  "Chromium paints through Skia with LCD subpixel antialiasing, so an identical " +
  "frame can differ by one or two channel steps on glyph edges. Volatile regions " +
  "(transient status text, blinking caret) are masked by coordinate instead; no " +
  "unmasked pixel may differ by more than 2 on any BGRA channel, and the differing " +
  "pixel count must be 0.";

export interface ManifestWindow {
  readonly width: number;
  readonly height: number;
}

export interface DeterminismRecord {
  readonly captures: 2;
  readonly first_sha256: string;
  readonly second_sha256: string;
  readonly byte_identical: boolean;
  readonly masked_differing_pixels: number;
  readonly channel_tolerance: number;
  readonly max_differing_pixels: number;
  readonly tolerance_reason: string;
  readonly masks: readonly (PixelRect & { readonly id: string; readonly reason: string })[];
}

export interface CaptureManifestEntry {
  readonly spec_id: string;
  readonly requirement_id: string;
  readonly app_build_id: string;
  readonly head_sha: string;
  readonly head_dirty: boolean;
  readonly fixture_path: string;
  readonly fixture_sha256: string;
  readonly fixture_copy_sha256: string;
  readonly window: ManifestWindow;
  readonly window_requested: ManifestWindow;
  readonly zoom: number;
  readonly theme: string;
  readonly captured_at: string;
  readonly screenshot_path: string;
  readonly screenshot_sha256: string;
  readonly accessibility_path: string;
  readonly accessibility_sha256: string;
  readonly node_version: string;
  readonly electron_version: string;
  readonly steps: readonly string[];
  readonly platform: string;
  readonly arch: string;
  readonly determinism: DeterminismRecord;
}

export interface CaptureManifest {
  readonly schema_version: 1;
  readonly run_id: string;
  readonly head_sha: string;
  readonly head_dirty: boolean;
  readonly generated_at: string;
  readonly evidence_root: string;
  readonly volatile_fields: readonly string[];
  readonly tolerance: {
    readonly channel_tolerance: number;
    readonly max_differing_pixels: number;
    readonly reason: string;
  };
  readonly entries: readonly CaptureManifestEntry[];
}

/** Declared volatile fields: everything else must match between two captures. */
export const VOLATILE_FIELDS = [
  "generated_at",
  "run_id",
  "entries[].captured_at",
  "entries[].screenshot_path",
  "entries[].accessibility_path",
  "entries[].determinism.first_sha256",
  "entries[].determinism.second_sha256",
] as const;

export interface CaptureManifestInput {
  readonly spec: CaptureSpec;
  readonly appBuildId: string;
  readonly headSha: string;
  readonly headDirty: boolean;
  readonly fixturePath: string;
  readonly fixtureSha256: string;
  readonly fixtureCopySha256: string;
  readonly actualWindow: ManifestWindow;
  readonly zoom: number;
  readonly capturedAt: string;
  readonly screenshotPath: string;
  readonly screenshotSha256: string;
  readonly accessibilityPath: string;
  readonly accessibilitySha256: string;
  readonly nodeVersion: string;
  readonly electronVersion: string;
  readonly steps: readonly string[];
  readonly platform: string;
  readonly arch: string;
  readonly masks: DeterminismRecord["masks"];
  readonly firstSha256: string;
  readonly secondSha256: string;
  readonly pixelDiff: MaskedPixelDiff;
}

export function sha256File(absolutePath: string): string {
  return createHash("sha256").update(readFileSync(absolutePath)).digest("hex");
}

/** Paths in the manifest are repository-relative so no absolute temp path leaks. */
export function repoRelative(repoRoot: string, absolutePath: string): string {
  const relative = path.relative(repoRoot, absolutePath);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${absolutePath} is outside the repository ${repoRoot}`);
  }
  return relative.split(path.sep).join("/");
}

export function buildManifestEntry(input: CaptureManifestInput): CaptureManifestEntry {
  return {
    spec_id: input.spec.id,
    requirement_id: input.spec.requirementId,
    app_build_id: input.appBuildId,
    head_sha: input.headSha,
    head_dirty: input.headDirty,
    fixture_path: input.fixturePath,
    fixture_sha256: input.fixtureSha256,
    fixture_copy_sha256: input.fixtureCopySha256,
    window: input.actualWindow,
    window_requested: input.spec.window,
    zoom: input.zoom,
    theme: input.spec.theme,
    captured_at: input.capturedAt,
    screenshot_path: input.screenshotPath,
    screenshot_sha256: input.screenshotSha256,
    accessibility_path: input.accessibilityPath,
    accessibility_sha256: input.accessibilitySha256,
    node_version: input.nodeVersion,
    electron_version: input.electronVersion,
    steps: input.steps,
    platform: input.platform,
    arch: input.arch,
    determinism: {
      captures: 2,
      first_sha256: input.firstSha256,
      second_sha256: input.secondSha256,
      byte_identical: input.firstSha256 === input.secondSha256,
      masked_differing_pixels: input.pixelDiff.differingPixels,
      channel_tolerance: input.pixelDiff.channelTolerance,
      max_differing_pixels: MAX_DIFFERING_PIXELS,
      tolerance_reason: TOLERANCE_REASON,
      masks: input.masks,
    },
  };
}

/**
 * Creates the run directory without overwriting an existing one.
 * `mkdirSync` is not recursive on purpose: an existing run id is an error.
 */
export function createRunDir(runDir: string, runId: string): void {
  try {
    mkdirSync(runDir, { recursive: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(
        `Evidence run "${runId}" already exists at ${runDir}; run ids are never overwritten. Set SLAPGENE_EVIDENCE_RUN_ID to a fresh value.`,
        { cause: error },
      );
    }
    throw error;
  }
}

export function buildCaptureManifest(input: {
  readonly runId: string;
  readonly headSha: string;
  readonly headDirty: boolean;
  readonly generatedAt: string;
  readonly evidenceRoot: string;
  readonly entries: readonly CaptureManifestEntry[];
}): CaptureManifest {
  if (input.entries.length === 0) throw new Error("a capture manifest needs at least one entry");
  const specIds = new Set<string>();
  for (const entry of input.entries) {
    if (specIds.has(entry.spec_id)) throw new Error(`duplicate spec id ${entry.spec_id}`);
    specIds.add(entry.spec_id);
    if (entry.determinism.masked_differing_pixels > MAX_DIFFERING_PIXELS) {
      throw new Error(
        `spec ${entry.spec_id} differs by ${String(entry.determinism.masked_differing_pixels)} pixels after masking; refusing to write a passing manifest`,
      );
    }
  }
  return {
    schema_version: 1,
    run_id: input.runId,
    head_sha: input.headSha,
    head_dirty: input.headDirty,
    generated_at: input.generatedAt,
    evidence_root: input.evidenceRoot,
    volatile_fields: VOLATILE_FIELDS,
    tolerance: {
      channel_tolerance: CHANNEL_TOLERANCE,
      max_differing_pixels: MAX_DIFFERING_PIXELS,
      reason: TOLERANCE_REASON,
    },
    entries: input.entries,
  };
}

export function writeCaptureManifest(runDir: string, manifest: CaptureManifest): string {
  const manifestPath = path.join(runDir, "manifest.json");
  if (existsSync(manifestPath)) {
    throw new Error(`${manifestPath} already exists; a run manifest is written once`);
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifestPath;
}
