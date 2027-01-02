/**
 * VF06 completion graphical evidence manifest, provenance and capture helper.
 *
 * The opt-in spec records one full-window PNG plus a self-contained JSON
 * sidecar for every state in the fixed matrix below. This module is the pure
 * validation layer over those files: it binds the capture to the committed
 * runtime source tree (`SLAPGENE_BUILD_ID=tree-<tree>`), records the pinned OVE
 * upstream revision, validates the exact matrix, fixture and sidecar provenance, rejects
 * duplicate screenshot hashes and only then writes `manifest.json` and
 * `SHA256SUMS`.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type ElectronApplication, type Page } from "@playwright/test";

export const APP_ROOT = path.resolve(__dirname, "../../..");
export const REPO_ROOT = path.resolve(APP_ROOT, "../..");
export const REQUIREMENT_SYSTEM = "VF06COMPLETION";
export const SIDECAR_SCHEMA = 1;

export const VF06_THEMES = ["light", "dark"] as const;
export type Vf06Theme = (typeof VF06_THEMES)[number];

export interface Vf06Viewport {
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export const VF06_VIEWPORTS: readonly Vf06Viewport[] = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "960x640", width: 960, height: 640 },
];

export interface Vf06CaptureCondition {
  readonly theme: Vf06Theme;
  readonly viewport: Vf06Viewport;
}

export interface Vf06StateDefinition {
  readonly id: string;
  readonly family: "F1" | "physical-cloning" | "gateway" | "quality";
  readonly requirementId: string;
  readonly description: string;
  readonly conditions: readonly Vf06CaptureCondition[];
}

const VIEWPORT = Object.fromEntries(
  VF06_VIEWPORTS.map((viewport) => [viewport.label, viewport]),
) as Record<string, Vf06Viewport>;

function condition(viewportLabel: "1280x800" | "960x640", theme: Vf06Theme): Vf06CaptureCondition {
  const viewport = VIEWPORT[viewportLabel];
  if (viewport === undefined) throw new Error(`unknown viewport ${viewportLabel}`);
  return { theme, viewport };
}

const LD_1280 = [condition("1280x800", "light"), condition("1280x800", "dark")] as const;
const LD_COMPACT = [condition("960x640", "light"), condition("960x640", "dark")] as const;

function state(
  id: string,
  family: Vf06StateDefinition["family"],
  requirementId: string,
  description: string,
  conditions: readonly Vf06CaptureCondition[],
): Vf06StateDefinition {
  return { id, family, requirementId, description, conditions };
}

function physicalStatesFor(
  id: string,
  requirementId: string,
  title: string,
  withCompactPreview: boolean,
): readonly Vf06StateDefinition[] {
  return [
    state(
      `${id}-source-declared`,
      "physical-cloning",
      requirementId,
      `${title} explicit physical-end source declarations before product planning`,
      LD_1280,
    ),
    state(
      `${id}-product-preview`,
      "physical-cloning",
      requirementId,
      `${title} ready product preview with exact candidate(s), ends and annotations`,
      withCompactPreview ? [...LD_1280, condition("960x640", "dark")] : LD_1280,
    ),
    state(
      `${id}-created-history`,
      "physical-cloning",
      requirementId,
      `${title} created circular product with exact sequence, annotations and History parameters`,
      LD_1280,
    ),
  ];
}

export const VF06_STATES: readonly Vf06StateDefinition[] = [
  state(
    "F1-product-preview",
    "F1",
    "VF06-F1",
    "In-Fusion Cloning Insert Multiple Fragments product ready preview with exact 320 bp product, annotations and History label",
    [...LD_1280, condition("960x640", "dark")],
  ),
  state(
    "F1-created-history",
    "F1",
    "VF06-F1",
    "Created In-Fusion multi-fragment product History view showing the IN-FUSION CLONING node and parameters",
    LD_1280,
  ),
  ...physicalStatesFor("TA", "VF06-X2", "TA Cloning", true),
  ...physicalStatesFor("GC", "VF06-X3", "GC Cloning", false),
  ...physicalStatesFor("TOPO-TA", "VF06-X4", "TOPO TA Cloning", true),
  ...physicalStatesFor("TOPO-BLUNT", "VF06-X4", "TOPO Blunt Cloning", false),
  ...physicalStatesFor("TOPO-DIRECTIONAL", "VF06-X4", "Directional TOPO Cloning", false),
  state(
    "Gateway-BP-sources",
    "gateway",
    "VF06-X1",
    "Gateway BP Cloning source selection and extracted att-site declarations",
    LD_1280,
  ),
  state(
    "Gateway-BP-product-preview",
    "gateway",
    "VF06-X1",
    "Gateway BP Cloning exact Entry Clone preview with result sites, att-site joins, annotations and History label",
    LD_1280,
  ),
  state(
    "Gateway-BP-created-history",
    "gateway",
    "VF06-X1",
    "Created Gateway BP Entry Clone with exact sequence, annotations and BP History parameters",
    LD_1280,
  ),
  state(
    "Gateway-LR2-sources",
    "gateway",
    "VF06-X1",
    "Gateway LR Cloning two-fragment source selection and extracted att-site declarations",
    LD_1280,
  ),
  state(
    "Gateway-LR2-product-preview",
    "gateway",
    "VF06-X1",
    "Gateway LR Cloning two-fragment exact Expression Clone preview with result sites, att-site joins and History label",
    LD_1280,
  ),
  state(
    "Gateway-LR2-created-history",
    "gateway",
    "VF06-X1",
    "Created Gateway LR Expression Clone with exact sequence, annotations and LR History parameters",
    LD_1280,
  ),
  state(
    "Gateway-BPLR2-sources",
    "gateway",
    "VF06-X1",
    "Gateway BP + LR two-pair source selection and extracted att-site declarations",
    LD_1280,
  ),
  state(
    "Gateway-BPLR2-product-intermediate",
    "gateway",
    "VF06-X1",
    "Gateway BP + LR two-pair intermediate Entry Clone preview selected in the visible product selector",
    LD_1280,
  ),
  state(
    "Gateway-BPLR2-product-final",
    "gateway",
    "VF06-X1",
    "Gateway BP + LR two-pair final Expression Clone preview with visible selector and creation order",
    [...LD_1280, condition("960x640", "dark")],
  ),
  state(
    "Gateway-BPLR2-created-history-final",
    "gateway",
    "VF06-X1",
    "Created Gateway BP + LR final Expression Clone with LR History label, provenance children and parameters",
    LD_1280,
  ),
  state(
    "Gateway-BPLR2-created-history-intermediate",
    "gateway",
    "VF06-X1",
    "Created Gateway BP + LR intermediate Entry Clone with BP History label and pair parameters",
    LD_1280,
  ),
  state(
    "Quality-product-sticky-strips",
    "quality",
    "VF06-QF",
    "Compact 960x640 Gibson Product modal body scrolled under coupled workflow and inspector sticky strips",
    LD_COMPACT,
  ),
  state(
    "Quality-sequence-focused-labels",
    "quality",
    "VF06-QF",
    "Compact 960x640 focused Sequence annotation labels with surface casing and legible contrast",
    LD_COMPACT,
  ),
];

export const VF06_REQUIRED_STATES = VF06_STATES;

export const VF06_EXPECTED_ENTRY_COUNT = VF06_REQUIRED_STATES.reduce(
  (total, definition) => total + definition.conditions.length,
  0,
);

export function captureIdOf(stateId: string, viewportLabel: string, theme: Vf06Theme): string {
  return `${stateId}-${viewportLabel}-${theme}`;
}

export function expectedCaptureIds(): readonly string[] {
  return VF06_REQUIRED_STATES.flatMap((definition) =>
    definition.conditions.map((entry) =>
      captureIdOf(definition.id, entry.viewport.label, entry.theme),
    ),
  );
}

export interface Vf06RuntimeProvenance {
  readonly runtimeCommit: string;
  readonly runtimeTree: string;
  readonly runtimeDirty: false;
  readonly buildId: string;
  readonly ovePin: string;
}

export interface Vf06FixtureFile {
  readonly name: string;
  readonly role: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface Vf06FixtureRecord {
  readonly id: string;
  readonly source: string;
  readonly synthetic: boolean;
  readonly files: readonly Vf06FixtureFile[];
  readonly note: string | null;
}

export interface Vf06FeatureFact {
  readonly name: string;
  readonly location: string;
}

export interface Vf06ExpectedFacts {
  readonly productResidues: string;
  readonly productLength: number;
  readonly productTopology: string | null;
  readonly productFeatures: readonly Vf06FeatureFact[];
  readonly historyLabel: string | null;
  readonly [key: string]: unknown;
}

export interface Vf06CaptureData {
  readonly fixture: Vf06FixtureRecord;
  readonly expected: Vf06ExpectedFacts;
  readonly workflow: Readonly<Record<string, unknown>>;
  readonly observed: Readonly<Record<string, unknown>>;
  readonly assertions: readonly string[];
}

export interface Vf06CaptureContext {
  readonly root: string;
  readonly outDir: string;
  readonly theme: Vf06Theme;
  readonly viewport: Vf06Viewport;
  readonly runtime: Vf06RuntimeProvenance;
  readonly testName: string;
  readonly app: ElectronApplication;
  readonly page: Page;
}

export interface Vf06AppIdentity {
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly nodeVersion: string;
}

export interface Vf06CaptureEntry {
  readonly schemaVersion: 1;
  readonly requirementSystem: typeof REQUIREMENT_SYSTEM;
  readonly requirementId: string;
  readonly family: Vf06StateDefinition["family"];
  readonly stateId: string;
  readonly state: string;
  readonly captureId: string;
  readonly theme: Vf06Theme;
  readonly viewport: Vf06Viewport;
  readonly deviceScaleFactor: number;
  readonly zoom: number;
  readonly runtime: Vf06RuntimeProvenance;
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly nodeVersion: string;
  readonly fixture: Vf06FixtureRecord;
  readonly expected: Vf06ExpectedFacts;
  readonly workflow: Readonly<Record<string, unknown>>;
  readonly observed: Readonly<Record<string, unknown>>;
  readonly assertions: readonly string[];
  readonly capturedAt: string;
  readonly testName: string;
  readonly screenshotPath: string;
  readonly screenshotSha256: string;
  readonly screenshotWidth: number;
  readonly screenshotHeight: number;
  readonly screenshotBytes: number;
  readonly jsonPath: string;
  readonly review: {
    readonly reviewer: null;
    readonly date: null;
    readonly verdict: "PENDING_INDEPENDENT_REVIEW";
    readonly residual: null;
  };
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

/** Resolve the committed runtime identity and require the build id to name its tree. */
export function readRuntimeProvenance(): Vf06RuntimeProvenance {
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
  const dirty = git(["status", "--porcelain", "--untracked-files=no"]);
  if (dirty !== "") {
    throw new Error(`capture requires a clean committed runtime tree; tracked changes:\n${dirty}`);
  }
  return { runtimeCommit, runtimeTree, runtimeDirty: false, buildId, ovePin };
}

export function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

export function repoRelativePath(target: string): string {
  const relative = path.relative(REPO_ROOT, path.resolve(target));
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${target} is outside the repository ${REPO_ROOT}`);
  }
  return relative.split(path.sep).join("/");
}

export function pngDimensions(target: string): {
  readonly width: number;
  readonly height: number;
} {
  const buffer = readFileSync(target);
  if (buffer.length < 24 || buffer.toString("ascii", 1, 4) !== "PNG") {
    throw new Error(`${target} is not a PNG`);
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

export function fixtureRecord(input: {
  readonly id: string;
  readonly files: readonly {
    readonly name: string;
    readonly role: string;
    readonly path: string;
  }[];
  readonly note?: string;
}): Vf06FixtureRecord {
  if (input.files.length === 0) throw new Error("fixture record needs at least one file");
  const files = input.files.map((file) => {
    if (!existsSync(file.path)) throw new Error(`fixture file does not exist: ${file.path}`);
    const bytes = readFileSync(file.path);
    return {
      name: file.name,
      role: file.role,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
    };
  });
  return {
    id: input.id,
    source: "synthetic GenBank fixture generated in a temporary workspace",
    synthetic: true,
    files,
    note: input.note ?? null,
  };
}

function captureOrder(entry: Vf06CaptureEntry): string {
  const stateIndex = VF06_REQUIRED_STATES.findIndex(
    (definition) => definition.id === entry.stateId,
  );
  const definition = VF06_REQUIRED_STATES[stateIndex];
  const conditionIndex =
    definition === undefined
      ? 0
      : definition.conditions.findIndex(
          (condition) =>
            condition.theme === entry.theme && condition.viewport.label === entry.viewport.label,
        );
  return `${String(stateIndex).padStart(4, "0")}:${String(conditionIndex).padStart(4, "0")}`;
}

function runMarkerPath(outDir: string): string {
  const digest = createHash("sha256").update(outDir).digest("hex").slice(0, 16);
  return path.join(tmpdir(), `opengene-vf06-completion-capture-${digest}.json`);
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

const CAPTURE_FILE_PATTERN =
  /^(?:F1|TA|GC|TOPO|Gateway|Quality)-[A-Za-z0-9-]+-(?:1280x800|960x640)-(?:light|dark)\.(?:png|json)$/u;

export function resetVf06CompletionOutput(outDir: string): string {
  const resolved = path.resolve(outDir);
  mkdirSync(resolved, { recursive: true });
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

async function readAppIdentity(app: ElectronApplication): Promise<Vf06AppIdentity> {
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

function assertMatrixCondition(context: Vf06CaptureContext, stateId: string): Vf06StateDefinition {
  const definition = VF06_REQUIRED_STATES.find((entry) => entry.id === stateId);
  if (definition === undefined) throw new Error(`unknown VF06 completion state ${stateId}`);
  const conditionExists = definition.conditions.some(
    (condition) =>
      condition.theme === context.theme && condition.viewport.label === context.viewport.label,
  );
  if (!conditionExists) {
    throw new Error(
      `state ${stateId} has no ${context.theme} ${context.viewport.label} capture condition`,
    );
  }
  return definition;
}

export async function writeVf06Capture(
  context: Vf06CaptureContext,
  stateId: string,
  data: Vf06CaptureData,
): Promise<void> {
  const definition = assertMatrixCondition(context, stateId);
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
  expect(inner, "window content size").toEqual({
    width: context.viewport.width,
    height: context.viewport.height,
  });
  const theme = await context.page.evaluate(
    () => document.documentElement.dataset["theme"] ?? null,
  );
  expect(theme, "renderer theme").toBe(context.theme);

  const captureId = captureIdOf(stateId, context.viewport.label, context.theme);
  const pngAbs = path.join(context.outDir, `${captureId}.png`);
  const jsonAbs = path.join(context.outDir, `${captureId}.json`);
  if (existsSync(pngAbs) || existsSync(jsonAbs)) {
    throw new Error(`capture ${captureId} already exists in this run`);
  }
  const png = await context.page.screenshot({
    path: pngAbs,
    animations: "disabled",
    fullPage: false,
  });
  const screenshotSha256 = createHash("sha256").update(png).digest("hex");
  expect(sha256File(pngAbs), "written PNG matches the screenshot buffer").toBe(screenshotSha256);
  const dimensions = pngDimensions(pngAbs);
  expect(dimensions, `${captureId} native dimensions`).toEqual({
    width: Math.round(context.viewport.width * dpr),
    height: Math.round(context.viewport.height * dpr),
  });

  const identity = await readAppIdentity(context.app);
  const entry: Vf06CaptureEntry = {
    schemaVersion: SIDECAR_SCHEMA,
    requirementSystem: REQUIREMENT_SYSTEM,
    requirementId: definition.requirementId,
    family: definition.family,
    stateId,
    state: definition.description,
    captureId,
    theme: context.theme,
    viewport: context.viewport,
    deviceScaleFactor: dpr,
    zoom,
    runtime: context.runtime,
    ...identity,
    fixture: data.fixture,
    expected: data.expected,
    workflow: data.workflow,
    observed: data.observed,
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSidecar(target: string): Vf06CaptureEntry | null {
  try {
    const value: unknown = JSON.parse(readFileSync(target, "utf8"));
    if (!isRecord(value)) return null;
    if (
      value["requirementSystem"] !== REQUIREMENT_SYSTEM ||
      value["schemaVersion"] !== SIDECAR_SCHEMA
    ) {
      return null;
    }
    return value as unknown as Vf06CaptureEntry;
  } catch {
    return null;
  }
}

// eslint-disable-next-line complexity -- one explicit provenance validator mirrors the fixture record shape
function validateFixture(fixture: Vf06FixtureRecord, label: string, errors: string[]): void {
  if (fixture.synthetic !== true) errors.push(`${label}: fixture must be synthetic`);
  if (!Array.isArray(fixture.files) || fixture.files.length === 0) {
    errors.push(`${label}: fixture files are missing`);
    return;
  }
  for (const file of fixture.files) {
    if (typeof file.name !== "string" || file.name.trim() === "") {
      errors.push(`${label}: fixture file name is missing`);
    }
    if (typeof file.role !== "string" || file.role.trim() === "") {
      errors.push(`${label}: fixture file role is missing`);
    }
    if (!/^[0-9a-f]{64}$/u.test(String(file.sha256))) {
      errors.push(`${label}: fixture ${String(file.name)} has no sha256`);
    }
    if (!Number.isInteger(file.bytes) || file.bytes <= 0) {
      errors.push(`${label}: fixture ${String(file.name)} has no byte count`);
    }
  }
}

// eslint-disable-next-line complexity -- one explicit validator keeps every expected-fact failure named
function validateExpected(expected: Vf06ExpectedFacts, label: string, errors: string[]): void {
  if (typeof expected.productResidues !== "string" || expected.productResidues.length === 0) {
    errors.push(`${label}: expected product residues are missing`);
  }
  if (
    typeof expected.productLength !== "number" ||
    !Number.isInteger(expected.productLength) ||
    expected.productLength <= 0
  ) {
    errors.push(`${label}: expected product length is missing`);
  }
  if (expected.productLength !== String(expected.productResidues).length) {
    errors.push(`${label}: expected product length does not match residue length`);
  }
  if (!Array.isArray(expected.productFeatures)) {
    errors.push(`${label}: expected product features are missing`);
  } else {
    for (const feature of expected.productFeatures) {
      if (
        typeof feature.name !== "string" ||
        feature.name.trim() === "" ||
        typeof feature.location !== "string" ||
        feature.location.trim() === ""
      ) {
        errors.push(`${label}: expected product feature name/location is incomplete`);
      }
    }
  }
  if (!Object.hasOwn(expected, "historyLabel")) {
    errors.push(`${label}: expected historyLabel key is missing`);
  } else if (expected.historyLabel !== null && typeof expected.historyLabel !== "string") {
    errors.push(`${label}: expected historyLabel must be a string or null`);
  }
}

function validateObserved(
  observed: Readonly<Record<string, unknown>>,
  label: string,
  errors: string[],
): void {
  if (!isRecord(observed) || Object.keys(observed).length === 0) {
    errors.push(`${label}: observed facts are missing`);
    return;
  }
  const selectors = observed["selectors"];
  if (
    !Array.isArray(selectors) ||
    selectors.length === 0 ||
    selectors.some((selector) => typeof selector !== "string" || selector.trim() === "")
  ) {
    errors.push(`${label}: observed selectors are missing`);
  }
}

// eslint-disable-next-line complexity, project/cognitive-complexity -- one explicit validator reports every sidecar provenance failure
function validateEntry(
  entry: Vf06CaptureEntry,
  runtime: Vf06RuntimeProvenance,
  outDir: string,
  errors: string[],
): void {
  const label = entry.captureId ?? "(missing captureId)";
  const definition = VF06_REQUIRED_STATES.find((candidate) => candidate.id === entry.stateId);
  if (definition === undefined) {
    errors.push(`${label}: unknown stateId ${String(entry.stateId)}`);
    return;
  }
  if (entry.requirementId !== definition.requirementId) {
    errors.push(`${label}: requirementId ${String(entry.requirementId)} does not match the matrix`);
  }
  if (entry.family !== definition.family) {
    errors.push(`${label}: family ${String(entry.family)} does not match the matrix`);
  }
  if (entry.state !== definition.description) {
    errors.push(`${label}: state description does not match the matrix`);
  }
  const expectedId = captureIdOf(definition.id, entry.viewport?.label ?? "", entry.theme);
  if (entry.captureId !== expectedId) {
    errors.push(`${label}: captureId should be ${expectedId}`);
  }
  const conditionExists = definition.conditions.some(
    (condition) =>
      condition.theme === entry.theme &&
      condition.viewport.label === entry.viewport?.label &&
      condition.viewport.width === entry.viewport?.width &&
      condition.viewport.height === entry.viewport?.height,
  );
  if (!conditionExists) {
    errors.push(`${label}: theme/viewport is outside the required matrix`);
  }
  for (const field of ["runtimeCommit", "runtimeTree", "buildId", "ovePin"] as const) {
    if (entry.runtime?.[field] !== runtime[field]) {
      errors.push(`${label}: runtime.${field} is not bound to the frozen runtime`);
    }
  }
  if (entry.runtime?.runtimeDirty !== false) {
    errors.push(`${label}: runtime must be clean`);
  }
  if (entry.zoom !== 1) errors.push(`${label}: renderer zoom is not 1`);
  if (!Number.isFinite(entry.deviceScaleFactor) || entry.deviceScaleFactor <= 0) {
    errors.push(`${label}: deviceScaleFactor is invalid`);
  }
  for (const field of [
    "electronVersion",
    "chromiumVersion",
    "platform",
    "arch",
    "nodeVersion",
    "testName",
    "capturedAt",
  ] as const) {
    if (typeof entry[field] !== "string" || entry[field].trim() === "") {
      errors.push(`${label}: ${field} is missing`);
    }
  }
  validateFixture(entry.fixture, label, errors);
  validateExpected(entry.expected, label, errors);
  validateObserved(entry.observed, label, errors);
  if (
    !Array.isArray(entry.assertions) ||
    entry.assertions.length === 0 ||
    entry.assertions.some((assertion) => typeof assertion !== "string" || assertion.trim() === "")
  ) {
    errors.push(`${label}: capture assertions are missing`);
  }

  const pngAbs = path.join(outDir, `${entry.captureId}.png`);
  const jsonAbs = path.join(outDir, `${entry.captureId}.json`);
  if (!existsSync(pngAbs)) {
    errors.push(`${label}: screenshot file is missing`);
  } else {
    if (sha256File(pngAbs) !== entry.screenshotSha256) {
      errors.push(`${label}: screenshot sha256 does not match the file`);
    }
    const dimensions = pngDimensions(pngAbs);
    if (
      dimensions.width !== entry.screenshotWidth ||
      dimensions.height !== entry.screenshotHeight
    ) {
      errors.push(`${label}: screenshot dimensions do not match the sidecar`);
    }
    const expectedDimensions = {
      width: Math.round(entry.viewport.width * entry.deviceScaleFactor),
      height: Math.round(entry.viewport.height * entry.deviceScaleFactor),
    };
    if (
      dimensions.width !== expectedDimensions.width ||
      dimensions.height !== expectedDimensions.height
    ) {
      errors.push(`${label}: screenshot dimensions do not match the viewport`);
    }
    if (readFileSync(pngAbs).length !== entry.screenshotBytes) {
      errors.push(`${label}: screenshot byte count does not match the sidecar`);
    }
    if (entry.screenshotPath !== repoRelativePath(pngAbs)) {
      errors.push(`${label}: screenshot path is not repository-relative`);
    }
  }
  if (!existsSync(jsonAbs)) {
    errors.push(`${label}: sidecar file is missing`);
  } else if (entry.jsonPath !== repoRelativePath(jsonAbs)) {
    errors.push(`${label}: sidecar path is not repository-relative`);
  }
}

function readCapturedEntries(outDir: string): readonly Vf06CaptureEntry[] {
  return readdirSync(outDir)
    .filter((name) => name.endsWith(".json") && name !== "manifest.json")
    .flatMap((name) => {
      const entry = parseSidecar(path.join(outDir, name));
      return entry === null ? [] : [entry];
    })
    .sort((left, right) => captureOrder(left).localeCompare(captureOrder(right)));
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

// eslint-disable-next-line complexity -- one finalizer checks coverage, hashes and provenance before writing
export function finalizeVf06CompletionRun(
  outDir: string,
  runtime: Vf06RuntimeProvenance,
): {
  readonly totalEntries: number;
  readonly uniqueScreenshotHashes: number;
  readonly expectedEntries: number;
} {
  const entries = readCapturedEntries(outDir);
  const errors: string[] = [];
  const expectedIds = expectedCaptureIds();
  const actualIds = new Set(entries.map((entry) => entry.captureId));
  for (const expectedId of expectedIds) {
    if (!actualIds.has(expectedId)) errors.push(`missing capture ${expectedId}`);
  }
  for (const entry of entries) {
    if (!expectedIds.includes(entry.captureId)) {
      errors.push(`unexpected capture ${entry.captureId}`);
    }
    validateEntry(entry, runtime, outDir, errors);
  }
  const hashOwners = new Map<string, string[]>();
  for (const entry of entries) {
    const owners = hashOwners.get(entry.screenshotSha256) ?? [];
    owners.push(entry.captureId);
    hashOwners.set(entry.screenshotSha256, owners);
  }
  for (const [hash, owners] of hashOwners) {
    if (owners.length > 1) {
      errors.push(`duplicate screenshot sha256 ${hash} used by ${owners.join(", ")}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`VF06 completion evidence validation failed:\n${errors.join("\n")}`);
  }
  const first = entries[0];
  if (first === undefined) throw new Error("VF06 completion evidence has no entries");
  const countBy = (key: "theme" | "family"): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const entry of entries) {
      const value = String(entry[key]);
      counts[value] = (counts[value] ?? 0) + 1;
    }
    return counts;
  };
  const manifest = {
    schemaVersion: 1,
    requirementSystem: REQUIREMENT_SYSTEM,
    generatedAt: new Date().toISOString(),
    runtime: {
      ...runtime,
      electronVersion: first.electronVersion,
      chromiumVersion: first.chromiumVersion,
      platform: first.platform,
      arch: first.arch,
      nodeVersion: first.nodeVersion,
    },
    requiredMatrix: {
      themes: VF06_THEMES,
      viewports: VF06_VIEWPORTS,
      states: VF06_REQUIRED_STATES,
      expectedEntries: VF06_EXPECTED_ENTRY_COUNT,
    },
    coverage: {
      totalEntries: entries.length,
      uniqueScreenshotHashes: hashOwners.size,
      themes: countBy("theme"),
      families: countBy("family"),
    },
    entries,
  };
  writeFileSync(
    path.join(outDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  writeSha256Sums(outDir);
  console.log(
    `VF06 completion manifest: ${String(entries.length)} entries, ${String(hashOwners.size)} unique hashes, runtime ${runtime.runtimeCommit}, tree ${runtime.runtimeTree}`,
  );
  return {
    totalEntries: entries.length,
    uniqueScreenshotHashes: hashOwners.size,
    expectedEntries: VF06_EXPECTED_ENTRY_COUNT,
  };
}
