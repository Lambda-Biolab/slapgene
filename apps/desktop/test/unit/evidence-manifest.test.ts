import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_DIFFERING_PIXELS,
  VOLATILE_FIELDS,
  buildCaptureManifest,
  buildManifestEntry,
  createRunDir,
  repoRelative,
  sha256File,
  writeCaptureManifest,
  type CaptureManifestEntry,
  type CaptureManifestInput,
} from "../evidence/lib/manifest";
import { DEFAULT_FIXTURE, DEFAULT_WINDOW, type CaptureSpec } from "../evidence/lib/spec";

const SPEC: CaptureSpec = {
  id: "main-window-puc19-1600x1000",
  requirementId: "G18 evidence harness",
  fixture: DEFAULT_FIXTURE,
  window: DEFAULT_WINDOW,
  zoom: 1,
  theme: "light",
  readySelector: '[data-testid="ove-surface-map"]',
  volatileRegions: [
    { id: "status-message", selector: ".status", reason: "transient async status" },
  ],
};

const temporary: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "opengene-evidence-unit-"));
  temporary.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function manifestInput(overrides: Partial<CaptureManifestInput> = {}): CaptureManifestInput {
  return {
    spec: SPEC,
    appBuildId: "evidence-bbfeddf",
    headSha: "bbfeddf24dc3f175320eedb84e5aa7e500108a42",
    headDirty: false,
    fixturePath: DEFAULT_FIXTURE,
    fixtureSha256: "a".repeat(64),
    fixtureCopySha256: "a".repeat(64),
    actualWindow: { width: 1600, height: 1000 },
    zoom: 1,
    capturedAt: "2026-11-14T05:00:00.000Z",
    screenshotPath: "evidence/rewrite/run/capture-1.png",
    screenshotSha256: "b".repeat(64),
    accessibilityPath: "evidence/rewrite/run/capture-1.a11y.json",
    accessibilitySha256: "c".repeat(64),
    nodeVersion: "v24.10.1",
    electronVersion: "45.3.1",
    steps: ["launch", "open", "capture"],
    platform: "linux",
    arch: "x64",
    masks: [
      {
        id: "status-message",
        reason: "transient async status",
        x: 10,
        y: 20,
        width: 30,
        height: 10,
      },
    ],
    firstSha256: "b".repeat(64),
    secondSha256: "b".repeat(64),
    pixelDiff: {
      width: 1600,
      height: 1000,
      channelTolerance: 2,
      maskedPixels: 300,
      differingPixels: 0,
    },
    ...overrides,
  };
}

describe("evidence manifest", () => {
  it("records every fixed capture condition and the two capture hashes", () => {
    const entry = buildManifestEntry(manifestInput());
    expect(entry.spec_id).toBe(SPEC.id);
    expect(entry.requirement_id).toBe(SPEC.requirementId);
    expect(entry.app_build_id).toBe("evidence-bbfeddf");
    expect(entry.head_sha).toBe("bbfeddf24dc3f175320eedb84e5aa7e500108a42");
    expect(entry.fixture_path).toBe("tests/data/pUC19.gb");
    expect(entry.window).toEqual({ width: 1600, height: 1000 });
    expect(entry.window_requested).toEqual({ width: 1600, height: 1000 });
    expect(entry.zoom).toBe(1);
    expect(entry.theme).toBe("light");
    expect(entry.determinism).toMatchObject({
      captures: 2,
      byte_identical: true,
      masked_differing_pixels: 0,
      channel_tolerance: 2,
      max_differing_pixels: MAX_DIFFERING_PIXELS,
    });
    expect(entry.determinism.masks).toHaveLength(1);
  });

  it("declares only the run id, timestamps and artifact paths volatile", () => {
    const manifest = buildCaptureManifest({
      runId: "run-1",
      headSha: "bbfeddf",
      headDirty: true,
      generatedAt: "2026-11-14T05:00:00.000Z",
      evidenceRoot: "evidence/rewrite",
      entries: [buildManifestEntry(manifestInput())],
    });
    expect(manifest.volatile_fields).toEqual([...VOLATILE_FIELDS]);
    expect(manifest.volatile_fields).not.toContain("screenshot_sha256");
    expect(manifest.tolerance.max_differing_pixels).toBe(0);
    expect(manifest.entries).toHaveLength(1);
  });

  it("refuses to build a passing manifest when unmatched pixels differ", () => {
    const entry: CaptureManifestEntry = buildManifestEntry(
      manifestInput({
        pixelDiff: {
          width: 1600,
          height: 1000,
          channelTolerance: 2,
          maskedPixels: 300,
          differingPixels: 17,
        },
      }),
    );
    expect(() =>
      buildCaptureManifest({
        runId: "run-1",
        headSha: "bbfeddf",
        headDirty: false,
        generatedAt: "2026-11-14T05:00:00.000Z",
        evidenceRoot: "evidence/rewrite",
        entries: [entry],
      }),
    ).toThrow(/differs by 17 pixels after masking/);
  });

  it("creates a run directory once and refuses an existing run id", () => {
    const root = tempDir();
    const runDir = path.join(root, "run-1");
    createRunDir(runDir, "run-1");
    expect(() => createRunDir(runDir, "run-1")).toThrow(/already exists/);
  });

  it("writes the manifest once and refuses to overwrite it", () => {
    const root = tempDir();
    const runDir = path.join(root, "run-1");
    createRunDir(runDir, "run-1");
    const manifest = buildCaptureManifest({
      runId: "run-1",
      headSha: "bbfeddf",
      headDirty: false,
      generatedAt: "2026-11-14T05:00:00.000Z",
      evidenceRoot: "evidence/rewrite",
      entries: [buildManifestEntry(manifestInput())],
    });
    const manifestPath = writeCaptureManifest(runDir, manifest);
    expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toMatchObject({ schema_version: 1 });
    expect(() => writeCaptureManifest(runDir, manifest)).toThrow(/is written once/);
  });

  it("hashes files and keeps manifest paths repository-relative", () => {
    const root = tempDir();
    const file = path.join(root, "fixture.gb");
    writeFileSync(file, "puc19\n");
    expect(sha256File(file)).toBe(
      "57fa2dc0127e7ffc4a3f9a3ec216b42dedf0285b745b6d6c35d1588eb9d6d4d8",
    );
    expect(repoRelative(root, file)).toBe("fixture.gb");
    expect(() => repoRelative(root, path.join(root, "..", "outside.gb"))).toThrow(
      /is outside the repository/,
    );
  });
});
