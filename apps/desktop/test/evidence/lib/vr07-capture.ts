/**
 * VR07 opt-in Electron capture harness.
 *
 * Every entry is a full-viewport screenshot of the real running application (or
 * the explicitly labelled V09 stress harness) plus one self-contained JSON
 * sidecar with provenance, fixture hashes, expected facts, workflow state,
 * measured geometry and the assertions that failed-safe in the wrong state.
 * The top-level manifest and SHA256SUMS are compiled only after all captures
 * pass the complete-matrix and duplicate-hash audit.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import {
  VR07_STATES,
  VR07_THEMES,
  VR07_VIEWPORTS,
  buildVr07Manifest,
  type Vr07CaptureEntry,
  type Vr07FixtureFile,
  type Vr07FixtureRecord,
  type Vr07RuntimeProvenance,
  type Vr07StateDefinition,
  type Vr07Theme,
  type Vr07Viewport,
} from "./vr07-manifest";

export const APP_ROOT = path.resolve(__dirname, "../../..");
export const REPO_ROOT = path.resolve(APP_ROOT, "../..");

const CAPTURE_FILE_PATTERN = /^V\d{2}-[a-z0-9-]+-\d+x\d+-(?:light|dark)\.(?:png|json)$/u;
const SIDECAR_SCHEMA = 1;

export interface Vr07AppIdentity {
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly nodeVersion: string;
}

export interface Vr07ViewportData {
  readonly fixture: Vr07FixtureRecord;
  readonly expected: Readonly<Record<string, unknown>>;
  readonly workflow: Readonly<Record<string, unknown>>;
  readonly applicationState: Readonly<Record<string, unknown>>;
  readonly measurements: Readonly<Record<string, unknown>>;
  readonly assertions: readonly string[];
}

export interface Vr07CaptureContext {
  readonly root: string;
  readonly outDir: string;
  readonly theme: Vr07Theme;
  readonly runtime: Vr07RuntimeProvenance;
  readonly testName: string;
  readonly app: ElectronApplication;
  readonly page: Page;
}

export function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

export function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Native PNG width/height from the IHDR chunk. */
export function pngDimensions(target: string): { readonly width: number; readonly height: number } {
  const buffer = readFileSync(target);
  if (buffer.length < 24 || buffer.toString("ascii", 1, 4) !== "PNG") {
    throw new Error(`${target} is not a PNG`);
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

export function repoRelativePath(target: string): string {
  const relative = path.relative(REPO_ROOT, path.resolve(target));
  if (relative === "") return path.basename(target);
  return relative.split(path.sep).join("/");
}

function git(args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || "no output"}`);
  }
  return (result.stdout ?? "").trim();
}

function readOvePin(): string {
  const manifest = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "web/ove/VENDORED-SOURCE.json"), "utf8"),
  ) as { upstreamRevision?: unknown };
  if (typeof manifest.upstreamRevision !== "string" || manifest.upstreamRevision.length === 0) {
    throw new Error("vendored OVE upstream revision is unavailable");
  }
  return manifest.upstreamRevision;
}

/**
 * Resolve the frozen runtime identity and require the capture build id to name
 * that exact source tree, so evidence cannot be bound to a stale build.
 */
export function readRuntimeProvenance(): Vr07RuntimeProvenance {
  const runtimeCommit = git(["rev-parse", "HEAD"]);
  const runtimeTree = git(["rev-parse", "HEAD^{tree}"]);
  const ovePin = readOvePin();
  const expectedBuildId = `tree-${runtimeTree}`;
  const buildId = process.env.SLAPGENE_BUILD_ID ?? "";
  if (buildId !== expectedBuildId) {
    throw new Error(
      `SLAPGENE_BUILD_ID must be ${expectedBuildId} for runtime ${runtimeCommit}; observed ${buildId || "(unset)"}`,
    );
  }
  return { runtimeCommit, runtimeTree, buildId, ovePin };
}

function runMarkerPath(outDir: string): string {
  const digest = createHash("sha256").update(outDir).digest("hex").slice(0, 16);
  return path.join(tmpdir(), `opengene-vr07-capture-${digest}.json`);
}

function samePlaywrightRun(outDir: string): boolean {
  try {
    const marker: unknown = JSON.parse(readFileSync(runMarkerPath(outDir), "utf8"));
    return (
      typeof marker === "object" &&
      marker !== null &&
      (marker as { readonly runnerPid?: unknown }).runnerPid === process.ppid
    );
  } catch {
    return false;
  }
}

export function resetVr07Output(outDir: string): string {
  const resolved = path.resolve(outDir);
  mkdirSync(resolved, { recursive: true });
  // Playwright restarts its worker after a failed test; the replacement worker
  // shares the runner parent, so do not wipe earlier captures from that run.
  if (samePlaywrightRun(resolved)) return resolved;
  for (const name of readdirSync(resolved)) {
    if (CAPTURE_FILE_PATTERN.test(name) || name === "manifest.json" || name === "SHA256SUMS") {
      rmSync(path.join(resolved, name), { force: true });
    }
  }
  writeFileSync(
    runMarkerPath(resolved),
    `${JSON.stringify({ runnerPid: process.ppid, outDir: resolved })}\n`,
    "utf8",
  );
  return resolved;
}

function writeAppearance(root: string, appearance: Vr07Theme): void {
  const userDataDir = path.join(root, "user-data");
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        settings: {
          general: { openFilesFullScreen: false },
          display: {
            showInfoPanel: true,
            showFeatureLabels: true,
            showCutsiteLabels: true,
            showReverseStrand: true,
            appearance,
          },
          enzymeSets: { userSets: [] },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function launchEnvironment(userDataDir: string, buildId: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = buildId;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

export async function launchVr07App(
  root: string,
  theme: Vr07Theme,
  buildId: string,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  writeAppearance(root, theme);
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(path.join(root, "user-data"), buildId),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

export async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
}

export async function resizeVr07(
  app: ElectronApplication,
  page: Page,
  viewport: Vr07Viewport,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(size.width, size.height);
    },
    { width: viewport.width, height: viewport.height },
  );
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(viewport.width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(viewport.height);
  await nextFrame(page);
}

export async function readAppIdentity(app: ElectronApplication): Promise<Vr07AppIdentity> {
  const versions = await app.evaluate(() => ({
    electron: process.versions.electron ?? "unknown",
    chromium: process.versions.chrome ?? "unknown",
  }));
  return {
    electronVersion: versions.electron,
    chromiumVersion: versions.chromium,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
  };
}

export function fixtureFile(name: string, role: string, absolutePath: string): Vr07FixtureFile {
  if (!existsSync(absolutePath)) throw new Error(`fixture file does not exist: ${absolutePath}`);
  const bytes = readFileSync(absolutePath);
  return {
    name,
    role,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
}

export function fixtureRecord(input: {
  readonly id: string;
  readonly source: string;
  readonly synthetic: boolean;
  readonly stressHarness: boolean;
  readonly files: readonly Vr07FixtureFile[];
  readonly note?: string;
}): Vr07FixtureRecord {
  return {
    id: input.id,
    source: input.source,
    synthetic: input.synthetic,
    stressHarness: input.stressHarness,
    files: input.files,
    note: input.note ?? null,
  };
}

function stateDefinitionOf(stateId: string): Vr07StateDefinition {
  const definition = VR07_STATES.find((state) => state.id === stateId);
  if (definition === undefined) throw new Error(`unknown VR07 state ${stateId}`);
  return definition;
}

function stateOf(viewport: Vr07Viewport): { readonly width: number; readonly height: number } {
  return { width: viewport.width, height: viewport.height };
}

async function writeCapture(
  context: Vr07CaptureContext,
  stateId: string,
  variant: string,
  viewport: Vr07Viewport,
  data: Vr07ViewportData,
): Promise<void> {
  const definition = stateDefinitionOf(stateId);
  if (!definition.variants.includes(variant)) {
    throw new Error(`${stateId} has no capture variant ${variant}`);
  }
  await nextFrame(context.page);
  const dpr = await context.page.evaluate(() => window.devicePixelRatio);
  expect(dpr, "device pixel ratio").toBeGreaterThan(0);
  const zoom = await context.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window === undefined) throw new Error("no BrowserWindow to read zoom from");
    return window.webContents.getZoomFactor();
  });
  expect(zoom, "renderer zoom").toBe(1);
  const inner = await context.page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  expect(inner, "window content size").toEqual(stateOf(viewport));

  const captureId = `${stateId}-${variant}-${viewport.label}-${context.theme}`;
  const pngAbs = path.join(context.outDir, `${captureId}.png`);
  const png = await context.page.screenshot({
    path: pngAbs,
    animations: "disabled",
    fullPage: false,
  });
  const screenshotSha256 = createHash("sha256").update(png).digest("hex");
  expect(sha256File(pngAbs), "written PNG matches the screenshot buffer").toBe(screenshotSha256);
  const dimensions = pngDimensions(pngAbs);
  expect(dimensions, `${captureId} native dimensions`).toEqual({
    width: Math.round(viewport.width * dpr),
    height: Math.round(viewport.height * dpr),
  });

  const identity = await readAppIdentity(context.app);
  const jsonAbs = path.join(context.outDir, `${captureId}.json`);
  const entry: Vr07CaptureEntry = {
    schemaVersion: SIDECAR_SCHEMA,
    requirementSystem: "VF06VR",
    requirementId: definition.requirementId,
    relatedRequirements: definition.relatedRequirements,
    stateId,
    state: definition.description,
    variant,
    captureId,
    theme: context.theme,
    viewport,
    deviceScaleFactor: dpr,
    zoom,
    runtime: context.runtime,
    ...identity,
    fixture: data.fixture,
    expected: data.expected,
    workflow: data.workflow,
    applicationState: data.applicationState,
    measurements: data.measurements,
    assertions: data.assertions,
    capturedAt: new Date().toISOString(),
    testName: context.testName,
    screenshotPath: repoRelativePath(pngAbs),
    screenshotSha256,
    screenshotWidth: dimensions.width,
    screenshotHeight: dimensions.height,
    screenshotBytes: png.length,
    jsonPath: repoRelativePath(jsonAbs),
    review: {
      reviewer: null,
      date: null,
      verdict: "PENDING_INDEPENDENT_REVIEW",
      residual: null,
    },
  };
  writeFileSync(jsonAbs, `${JSON.stringify(entry, null, 2)}\n`, "utf8");
}

/**
 * Resize through all four required viewports and capture one variant at each
 * condition. `prepare` owns the state-specific assertions and measured facts.
 */
export async function captureVr07Viewports(
  context: Vr07CaptureContext,
  stateId: string,
  variant: string,
  prepare: (viewport: Vr07Viewport) => Promise<Vr07ViewportData>,
): Promise<void> {
  for (const viewport of VR07_VIEWPORTS) {
    await resizeVr07(context.app, context.page, viewport);
    const data = await prepare(viewport);
    await writeCapture(context, stateId, variant, viewport, data);
  }
}

function parseSidecar(target: string): Vr07CaptureEntry | null {
  try {
    const value: unknown = JSON.parse(readFileSync(target, "utf8"));
    if (typeof value !== "object" || value === null) return null;
    const record = value as Record<string, unknown>;
    if (record["requirementSystem"] !== "VF06VR" || record["schemaVersion"] !== 1) return null;
    return value as Vr07CaptureEntry;
  } catch {
    return null;
  }
}

function captureOrder(entry: Vr07CaptureEntry): string {
  const stateIndex = VR07_STATES.findIndex((state) => state.id === entry.stateId);
  const definition = VR07_STATES[stateIndex];
  const variantIndex = definition === undefined ? 0 : definition.variants.indexOf(entry.variant);
  const themeIndex = VR07_THEMES.indexOf(entry.theme);
  const viewportIndex = VR07_VIEWPORTS.findIndex(
    (viewport) => viewport.label === entry.viewport.label,
  );
  return [stateIndex, variantIndex, themeIndex, viewportIndex]
    .map((value) => String(value).padStart(4, "0"))
    .join(":");
}

function readCapturedEntries(outDir: string): readonly Vr07CaptureEntry[] {
  const entries = readdirSync(outDir)
    .filter((name) => name.endsWith(".json") && name !== "manifest.json")
    .flatMap((name) => {
      const entry = parseSidecar(path.join(outDir, name));
      return entry === null ? [] : [entry];
    });
  return entries.sort((left, right) => captureOrder(left).localeCompare(captureOrder(right)));
}

function writeSha256Sums(outDir: string): void {
  const names = readdirSync(outDir)
    .filter((name) => name.endsWith(".png") || name.endsWith(".json"))
    .sort();
  const lines = names.map((name) => {
    const absolute = path.join(outDir, name);
    return `${sha256File(absolute)}  ${repoRelativePath(absolute)}`;
  });
  writeFileSync(path.join(outDir, "SHA256SUMS"), `${lines.join("\n")}\n`, "utf8");
}

export function finalizeVr07Run(
  outDir: string,
  runtime: Vr07RuntimeProvenance,
): { readonly totalEntries: number; readonly uniqueHashes: number } {
  const entries = readCapturedEntries(outDir);
  const mismatched = entries.find(
    (entry) =>
      entry.runtime.runtimeCommit !== runtime.runtimeCommit ||
      entry.runtime.runtimeTree !== runtime.runtimeTree ||
      entry.runtime.buildId !== runtime.buildId ||
      entry.runtime.ovePin !== runtime.ovePin,
  );
  if (mismatched !== undefined) {
    throw new Error(`capture ${mismatched.captureId} is bound to a different runtime`);
  }
  const manifest = buildVr07Manifest({
    generatedAt: new Date().toISOString(),
    entries,
  });
  writeFileSync(
    path.join(outDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  writeSha256Sums(outDir);
  console.log(
    `VR07 manifest: ${String(manifest.coverage.totalEntries)} entries, ${String(manifest.coverage.uniqueScreenshotHashes)} unique hashes, runtime ${manifest.runtime.runtimeCommit}, tree ${manifest.runtime.runtimeTree}`,
  );
  return {
    totalEntries: manifest.coverage.totalEntries,
    uniqueHashes: manifest.coverage.uniqueScreenshotHashes,
  };
}
