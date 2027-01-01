import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import type {
  HistoryEvent,
  HistoryGraph,
  HistoryState,
  MoleculeDocument,
  Timestamp,
} from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../../../../packages/formats/src/history-snapgene-reader";
import { createProjectFile, writeProjectFile } from "../../../../packages/formats/src/project";
import { parseSnapGeneDna } from "../../../../packages/formats/src/snapgene";
import { forceExit } from "./force-exit";

/**
 * Independent HV03 History reader and desktop acceptance slice.
 *
 * Fixture evidence levels:
 * - Level A synthetic: the multi-output project is built at test time from the
 *   tracked core document fixture. It is not native SnapGene evidence.
 *   The tracked `history_annotated.dna` fixture is deliberately not used here:
 *   it is an OpenGene-generated legacy XZ/XML payload, not the observed native
 *   0x07/0x0B layout handled by the independent native reader.
 * - Level B authorized local copy: opt in with
 *   `SLAPGENE_E2E_NATIVE_HISTORY_FIXTURE=<authorized local .dna path>`. Only
 *   a disposable copy in a temporary workspace is opened. No raw bytes or
 *   private source hash enter Git, and no official-build or interoperability
 *   claim is made; this is an authorized development-run observation only.
 *   Without the env path only this external evidence test skips, explicitly.
 *
 * The spec observes user-facing outcomes through normal Electron UI paths:
 * open into the viewer, History display, explicit output-state selection,
 * independent ancestor recovery, source preservation, feature editing, Save
 * refusal while History persistence is unsupported, and a fresh-process reopen.
 * Layout/visual matrices, project field relaunch, bridge contracts and close
 * recovery stay in their existing suites.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "hv03-history-acceptance-e2e";
const NATIVE_HISTORY_FIXTURE_ENV = "SLAPGENE_E2E_NATIVE_HISTORY_FIXTURE";
const NATIVE_HISTORY_WAVE_MANIFEST_ENV = "SLAPGENE_NATIVE_HISTORY_WAVE_MANIFEST";
const NATIVE_DRIVE_MANIFEST_ENV = "SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST";
const NATIVE_P1302_REFERENCE_MANIFEST_ENV = "SLAPGENE_NATIVE_P1302_REFERENCE_ANCESTOR_MANIFEST";
const NATIVE_P1302_REFERENCE_CASE_ID = "HVDRIVE-P1302-REFERENCE-EVENT-1";
const NATIVE_WAVE_SOURCE_CASE_ID = "HVWAVE-RF01-SYN-LINEAR-NOHISTORY";
const NATIVE_WAVE_DERIVATIVE_CASE_ID = "HVWAVE-HV06-SYN-MANUAL-REPLACE-01";
const TRACKED_CORE_DOCUMENT = path.resolve(
  __dirname,
  "../../../../packages/core/test/fixtures/annotated-circular.document.json",
);
const FIXTURE_TIME = "2026-12-21T12:00:00.000Z" as Timestamp;

const LEVEL_A_PROJECT_ID = "hv03-level-a-acceptance";
const LEVEL_A_DOCUMENT_ID = "doc-hv03-level-a-multi-output";
const LEVEL_A_BRANCH_ID = "level-a-main";
const LEVEL_A_STATES = {
  root: "level-a-root-state",
  alpha: "level-a-alpha-state",
  beta: "level-a-beta-state",
  product: "level-a-product-state",
} as const;
const LEVEL_A_EVENTS = {
  root: "level-a-root",
  multi: "level-a-multi",
  product: "level-a-product",
} as const;

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const VISUAL_CAPTURE_ROOT = "/tmp/opencode/history-dna-post1144-visual";
const VISUAL_CAPTURE_DIR_ENV = "SLAPGENE_HV03_VISUAL_CAPTURE_DIR";
const VISUAL_CAPTURE_MANIFEST = "manifest.json";
const CAPTURE_VIEWPORTS = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "960x640", width: 960, height: 640 },
] as const;
const CAPTURE_THEMES = ["light", "dark"] as const;
type CaptureTheme = (typeof CAPTURE_THEMES)[number];
const LEVEL_B_CAPTION =
  "Level B observation from one patched SnapGene 8.2.2 source family, not an official comparison; authorized disposable local copy, OpenGene development run only.";
const LEVEL_B_LIMITATIONS = [
  "One patched SnapGene 8.2.2 Level B source family only; not an official-build, license-proven or interoperability comparison.",
  "Authorized disposable local copy; source path, raw bytes and screenshots stay outside Git.",
  "OpenGene development-run observation; History persistence is unsupported and saves are refused.",
] as const;

const requestedCaptureDir = process.env[VISUAL_CAPTURE_DIR_ENV]?.trim();
const CAPTURE_DIR =
  requestedCaptureDir === undefined || requestedCaptureDir.length === 0
    ? undefined
    : path.resolve(requestedCaptureDir);
if (CAPTURE_DIR !== undefined) {
  const relativeToRoot = path.relative(VISUAL_CAPTURE_ROOT, CAPTURE_DIR);
  if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
    throw new Error(`${VISUAL_CAPTURE_DIR_ENV} must resolve inside ${VISUAL_CAPTURE_ROOT}`);
  }
}

interface CaptureProvenance {
  readonly commit: string;
  readonly tree: string;
  readonly oveCommit: string;
  readonly buildId: string;
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly platform: string;
}

interface CaptureFixture {
  readonly identity: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly disposableCopySha256: string;
}

interface VisualCaptureRecord {
  readonly id: string;
  readonly state: string;
  readonly caption: string;
  readonly theme: CaptureTheme;
  readonly requestedViewport: { readonly width: number; readonly height: number };
  readonly viewport: { readonly width: number; readonly height: number };
  readonly png: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly width: number;
  readonly height: number;
  readonly capturedAt: string;
  readonly observed: Record<string, unknown>;
}

const CAPTURES: VisualCaptureRecord[] = [];
let CAPTURE_RUNTIME: CaptureProvenance | undefined;
let CAPTURE_FIXTURE: CaptureFixture | undefined;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
}

function createWorkspace(prefix: string): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  return { root, userDataDir: path.join(root, "user-data") };
}

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
}

function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

function gitOutput(args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  if (result.status !== 0 || typeof result.stdout !== "string") {
    throw new Error(`git ${args.join(" ")} failed: ${String(result.stderr)}`);
  }
  return result.stdout.trim();
}

/** PNG native dimensions from the IHDR chunk. */
function pngSize(target: string): { readonly width: number; readonly height: number } {
  const buffer = readFileSync(target);
  const signature = buffer.subarray(0, 8).toString("hex");
  const pngMagic = "89504e470d0a1a0a"; // pragma: allowlist secret (PNG signature bytes)
  if (signature !== pngMagic || buffer.length < 24) {
    throw new Error(`${path.basename(target)} is not a PNG`);
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

async function captureProvenance(app: ElectronApplication): Promise<CaptureProvenance> {
  const identity = await app.evaluate(() => ({
    electron: process.versions.electron ?? "unknown",
    chromium: process.versions.chrome ?? "unknown",
    buildId: process.env.SLAPGENE_BUILD_ID ?? null,
  }));
  const runtimeBuildId = identity.buildId;
  if (runtimeBuildId === null || runtimeBuildId.length === 0) {
    throw new Error("runtime build id is unavailable");
  }
  const manifest = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "web/ove/VENDORED-SOURCE.json"), "utf8"),
  ) as { upstreamRevision?: unknown };
  if (typeof manifest.upstreamRevision !== "string" || manifest.upstreamRevision.length === 0) {
    throw new Error("vendored OVE upstream revision is unavailable");
  }
  const oveCommit = manifest.upstreamRevision;
  return {
    commit: gitOutput(["rev-parse", "HEAD"]),
    tree: gitOutput(["rev-parse", "HEAD^{tree}"]),
    oveCommit,
    buildId: runtimeBuildId,
    electronVersion: identity.electron,
    chromiumVersion: identity.chromium,
    platform: `${process.platform} ${process.arch}`,
  };
}

async function themeState(page: Page): Promise<{
  readonly attribute: string | null;
  readonly darkClass: boolean;
  readonly colorScheme: string;
}> {
  return page.evaluate(() => ({
    attribute: document.documentElement.getAttribute("data-theme"),
    darkClass: document.documentElement.classList.contains("bp3-dark"),
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
  }));
}

async function assertCaptureTheme(page: Page, theme: CaptureTheme): Promise<void> {
  expect(await themeState(page), `capture theme contract must be ${theme}`).toEqual({
    attribute: theme,
    darkClass: theme === "dark",
    colorScheme: theme,
  });
}

async function ensureCaptureTheme(page: Page, theme: CaptureTheme): Promise<void> {
  const current = await themeState(page);
  if (current.attribute === theme && current.darkClass === (theme === "dark")) {
    await assertCaptureTheme(page, theme);
    return;
  }
  await page.getByRole("menuitem", { name: "View", exact: true }).click();
  await page.getByRole("menuitem", { name: "Appearance", exact: true }).click();
  await page
    .getByRole("menuitem", { name: theme === "dark" ? "Dark" : "Light", exact: true })
    .click();
  await expect
    .poll(async () => {
      const state = await themeState(page);
      return { attribute: state.attribute, darkClass: state.darkClass };
    })
    .toEqual({ attribute: theme, darkClass: theme === "dark" });
  await assertCaptureTheme(page, theme);
}

async function currentViewport(
  page: Page,
): Promise<{ readonly width: number; readonly height: number }> {
  return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

async function resizeCaptureWindow(
  app: ElectronApplication,
  page: Page,
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, next) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(next.width, next.height);
    },
    { width: size.width, height: size.height },
  );
  await page.bringToFront();
  await expect
    .poll(
      async () =>
        page.evaluate(
          ({ width, height }) =>
            Math.abs(window.innerWidth - width) <= 1 && Math.abs(window.innerHeight - height) <= 1,
          { width: size.width, height: size.height },
        ),
      { timeout: 15_000 },
    )
    .toBe(true);
}

async function settleCapture(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    });
  });
}

async function trimmedText(locator: Locator): Promise<string> {
  if ((await locator.count()) === 0) return "absent";
  return (await locator.first().textContent())?.trim() ?? "";
}

async function listHistoryLabels(page: Page): Promise<readonly string[]> {
  return (await page.getByTestId("history-label").allTextContents()).map((text) => text.trim());
}

async function selectedHistoryEvents(
  page: Page,
): Promise<readonly Record<string, string | null>[]> {
  const nodes = page.locator('[data-testid="history-event"][aria-selected="true"]');
  const count = await nodes.count();
  const entries: Record<string, string | null>[] = [];
  for (let index = 0; index < count; index += 1) {
    const node = nodes.nth(index);
    entries.push({
      id: await node.getAttribute("data-event-id"),
      label: (await node.getByTestId("history-label").allTextContents())
        .map((text) => text.trim())
        .join(" "),
    });
  }
  return entries;
}

async function activeTabState(
  page: Page,
): Promise<{ readonly name: string; readonly dirty: string | null }> {
  const tab = page.locator('[data-testid="document-tab"][aria-selected="true"]');
  if ((await tab.count()) === 0) return { name: "absent", dirty: null };
  const dirtyMarker = tab.first().getByTestId("document-tab-dirty");
  return {
    name: (await tab.first().textContent())?.trim() ?? "",
    dirty:
      (await dirtyMarker.count()) === 0
        ? null
        : await dirtyMarker.first().getAttribute("data-dirty"),
  };
}

async function historyFacts(page: Page): Promise<Record<string, unknown>> {
  return {
    historyEventCount: await trimmedText(page.getByTestId("history-event-count")),
    historyEvents: await page.getByTestId("history-event").count(),
    historyLabels: await listHistoryLabels(page),
    selectedEvents: await selectedHistoryEvents(page),
    statusMessage: await trimmedText(page.getByTestId("status-message")),
    documentLength: await trimmedText(page.getByTestId("info-document-length")),
    documentHistory: await trimmedText(page.getByTestId("info-document-history")),
    documentDirty: await trimmedText(page.getByTestId("info-document-dirty")),
    activeTab: await activeTabState(page),
  };
}

interface ControlLayoutFacts {
  readonly visible: boolean;
  readonly insideViewport: boolean;
  readonly clippedBy: readonly string[];
  readonly overflowX: number;
  readonly overflowY: number;
  readonly centerHit: boolean;
}

async function controlLayoutFacts(control: Locator): Promise<ControlLayoutFacts> {
  // eslint-disable-next-line complexity -- one renderer-side audit of independent geometry facts
  return control.evaluate((element) => {
    const describe = (node: Element): string => {
      const testId = node.getAttribute("data-testid");
      const className = node.getAttribute("class");
      return `${node.tagName.toLowerCase()}${testId === null ? "" : `[${testId}]`}${className === null || className.length === 0 ? "" : `.${className}`}`;
    };
    const node = element as HTMLElement;
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const visible =
      node.getClientRects().length > 0 &&
      style.display !== "none" &&
      style.visibility === "visible" &&
      Number.parseFloat(style.opacity) > 0 &&
      rect.width > 0 &&
      rect.height > 0;
    const clippedBy: string[] = [];
    for (let parent = node.parentElement; parent !== null; parent = parent.parentElement) {
      const parentStyle = getComputedStyle(parent);
      if (parentStyle.overflowX === "visible" && parentStyle.overflowY === "visible") continue;
      const parentRect = parent.getBoundingClientRect();
      const clipLeft = parentRect.left + parent.clientLeft;
      const clipTop = parentRect.top + parent.clientTop;
      const clipRight = clipLeft + parent.clientWidth;
      const clipBottom = clipTop + parent.clientHeight;
      const clipped =
        rect.left < clipLeft - 0.5 ||
        rect.top < clipTop - 0.5 ||
        rect.right > clipRight + 0.5 ||
        rect.bottom > clipBottom + 0.5;
      if (clipped) clippedBy.push(describe(parent));
    }
    const insideViewport =
      rect.left >= -0.5 &&
      rect.top >= -0.5 &&
      rect.right <= window.innerWidth + 0.5 &&
      rect.bottom <= window.innerHeight + 0.5;
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const centerHit = hit !== null && (hit === node || node.contains(hit));
    return {
      visible,
      insideViewport,
      clippedBy,
      overflowX: Math.max(0, node.scrollWidth - node.clientWidth),
      overflowY: Math.max(0, node.scrollHeight - node.clientHeight),
      centerHit,
    };
  });
}

async function expectControlReadable(
  control: Locator,
  label: string,
  requireCenterHit: boolean,
): Promise<void> {
  const facts = await controlLayoutFacts(control);
  const context = `${label}: ${JSON.stringify(facts)}`;
  expect(facts.visible, `${context} is visibly rendered`).toBe(true);
  expect(facts.insideViewport, `${context} is inside the viewport`).toBe(true);
  expect(facts.clippedBy, `${context} is clipped by ${JSON.stringify(facts.clippedBy)}`).toEqual(
    [],
  );
  expect(facts.overflowX, `${context} has horizontal content overflow`).toBeLessThanOrEqual(1);
  expect(facts.overflowY, `${context} has vertical content overflow`).toBeLessThanOrEqual(1);
  if (requireCenterHit) {
    expect(facts.centerHit, `${context} is the hit target at its center`).toBe(true);
  }
}

async function expectProvenanceActionsReadable(page: Page): Promise<void> {
  const actions = page.getByTestId("history-event-actions");
  const notice = actions.getByTestId("history-snapshot-provenance");
  const openAction = actions.getByTestId("history-open-ancestor");
  await expect(notice).toBeVisible();
  await expect(openAction).toBeEnabled();
  await expectControlReadable(notice, "snapshot provenance notice", false);
  await expectControlReadable(openAction, "open ancestor action", true);
}

async function captureState(
  app: ElectronApplication,
  page: Page,
  input: {
    readonly id: string;
    readonly state: string;
    readonly verify: (page: Page) => Promise<void>;
    readonly observed: (page: Page) => Promise<Record<string, unknown>>;
  },
): Promise<void> {
  if (CAPTURE_DIR === undefined) return;
  if (CAPTURE_RUNTIME === undefined) {
    CAPTURE_RUNTIME = await captureProvenance(app);
  }
  const originalTheme: CaptureTheme =
    (await themeState(page)).attribute === "dark" ? "dark" : "light";
  const originalViewport = await currentViewport(page);
  try {
    for (const theme of CAPTURE_THEMES) {
      await ensureCaptureTheme(page, theme);
      for (const viewport of CAPTURE_VIEWPORTS) {
        await resizeCaptureWindow(app, page, viewport);
        await ensureCaptureTheme(page, theme);
        await settleCapture(page);
        await input.verify(page);
        const actualViewport = await currentViewport(page);
        expect(
          Math.abs(actualViewport.width - viewport.width),
          "capture viewport width",
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(actualViewport.height - viewport.height),
          "capture viewport height",
        ).toBeLessThanOrEqual(1);
        const observed = await input.observed(page);
        const png = `${input.id}-${theme}-${viewport.label}.png`;
        const pngPath = path.join(CAPTURE_DIR, png);
        mkdirSync(CAPTURE_DIR, { recursive: true });
        await page.screenshot({ path: pngPath, animations: "disabled" });
        const size = pngSize(pngPath);
        expect(size, `${png} matches the captured viewport`).toEqual(actualViewport);
        const bytes = readFileSync(pngPath).byteLength;
        expect(bytes, `${png} is a non-empty PNG`).toBeGreaterThan(0);
        CAPTURES.push({
          id: input.id,
          state: input.state,
          caption: LEVEL_B_CAPTION,
          theme,
          requestedViewport: { width: viewport.width, height: viewport.height },
          viewport: actualViewport,
          png,
          bytes,
          sha256: sha256File(pngPath),
          width: size.width,
          height: size.height,
          capturedAt: new Date().toISOString(),
          observed,
        });
      }
    }
  } finally {
    await ensureCaptureTheme(page, originalTheme);
    await resizeCaptureWindow(app, page, originalViewport);
    await settleCapture(page);
  }
}

test.afterAll(() => {
  if (CAPTURE_DIR === undefined || CAPTURES.length === 0) return;
  if (CAPTURE_RUNTIME === undefined || CAPTURE_FIXTURE === undefined) {
    throw new Error("visual capture metadata is incomplete");
  }
  mkdirSync(CAPTURE_DIR, { recursive: true });
  writeFileSync(
    path.join(CAPTURE_DIR, VISUAL_CAPTURE_MANIFEST),
    `${JSON.stringify(
      {
        schema: 1,
        slice: "HV03 native History visual capture",
        caption: LEVEL_B_CAPTION,
        limitations: LEVEL_B_LIMITATIONS,
        fixture: CAPTURE_FIXTURE,
        runtime: CAPTURE_RUNTIME,
        build: {
          id: CAPTURE_RUNTIME.buildId,
          commit: CAPTURE_RUNTIME.commit,
          tree: CAPTURE_RUNTIME.tree,
          oveCommit: CAPTURE_RUNTIME.oveCommit,
        },
        captures: CAPTURES,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
});

function launchEnvironment(workspace: Workspace): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  return environment;
}

async function launch(
  workspace: Workspace,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: {
            setNextOpenPath(path: string | null): void;
            setNextSavePath(path: string | null): void;
          };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs = 1,
): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function ensureHistoryGraph(page: Page): Promise<void> {
  await openView(page, "History");
  const toggle = page.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("history-graph")).toBeVisible();
}

async function expectHistoryLabels(
  page: Page,
  expected: readonly string[],
  absent: readonly string[] = [],
): Promise<void> {
  await expect(page.getByTestId("history-event")).toHaveCount(expected.length);
  for (const label of expected) {
    await expect(page.getByTestId("history-label").filter({ hasText: label })).toHaveCount(1);
  }
  for (const label of absent) {
    await expect(page.getByTestId("history-label").filter({ hasText: label })).toHaveCount(0);
  }
}

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item })
    .click();
}

async function addFeature(page: Page, name: string): Promise<void> {
  await openView(page, "Sequence");
  await menuItem(page, "Edit", /^Select All/);
  await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
  await page.keyboard.press("Control+t");
  const dialog = page.getByTestId("feature-edit-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("feature-edit-name").fill(name);
  await dialog.getByTestId("feature-edit-type").fill("misc_feature");
  await dialog.getByTestId("feature-edit-submit").click();
  await expect(dialog).toHaveCount(0);
}

function levelACoreDocument(): MoleculeDocument {
  return JSON.parse(readFileSync(TRACKED_CORE_DOCUMENT, "utf8")) as MoleculeDocument;
}

function variantDocument(
  base: MoleculeDocument,
  revision: number,
  name: string,
  firstFeatureName: string,
): MoleculeDocument {
  const document = JSON.parse(JSON.stringify(base)) as MoleculeDocument;
  const firstFeature = document.features[0];
  if (firstFeature === undefined) {
    throw new Error("tracked core document fixture has no feature to label");
  }
  return {
    ...document,
    documentId: LEVEL_A_DOCUMENT_ID,
    revision,
    name,
    features: [{ ...firstFeature, name: firstFeatureName }, ...document.features.slice(1)],
  };
}

function availableSnapshot(
  stateId: string,
  sourceId: string,
  document: MoleculeDocument,
): Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "available" }> {
  return {
    kind: "snapshot",
    availability: "available",
    stateId,
    sourceId,
    documentId: document.documentId,
    revision: document.revision,
    document,
  };
}

function occurrence(
  occurrenceId: string,
  state: Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "available" }>,
): HistoryEvent["inputs"][number] {
  return {
    occurrenceId,
    stateId: state.stateId,
    sourceId: state.sourceId,
    revision: state.revision,
    role: null,
    contribution: null,
  };
}

function eventRecord(input: {
  readonly id: string;
  readonly parents: readonly string[];
  readonly children: readonly string[];
  readonly label: string;
  readonly revision: number;
  readonly inputs: readonly HistoryEvent["inputs"][number][];
  readonly outputStateIds: readonly string[];
}): HistoryEvent {
  return {
    id: input.id,
    branchId: LEVEL_A_BRANCH_ID,
    parents: input.parents,
    children: input.children,
    operation: {
      operationId: `${input.id}-operation`,
      label: input.label,
      parameters: {},
      execution:
        input.parents.length === 0 ? { kind: "root" } : { kind: "unavailable", reason: null },
    },
    author: "Ada Lovelace",
    timestamp: FIXTURE_TIME,
    revision: input.revision,
    inputs: input.inputs,
    outputStateIds: input.outputStateIds,
    legacyBlocks: [],
  };
}

function writeLevelAMultiOutputProject(target: string): {
  readonly alphaStateId: string;
  readonly betaStateId: string;
} {
  const base = levelACoreDocument();
  const rootDocument = variantDocument(base, 0, "Level A root", "Root output marker");
  const alphaDocument = variantDocument(base, 1, "Shared output", "Alpha output marker");
  const betaDocument = variantDocument(base, 1, "Shared output", "Beta output marker");
  const productDocument = variantDocument(base, 2, "Level A product", "Product output marker");
  const rootState = availableSnapshot(LEVEL_A_STATES.root, "level-a-source-root", rootDocument);
  const alphaState = availableSnapshot(LEVEL_A_STATES.alpha, "level-a-source-alpha", alphaDocument);
  const betaState = availableSnapshot(LEVEL_A_STATES.beta, "level-a-source-beta", betaDocument);
  const productState = availableSnapshot(
    LEVEL_A_STATES.product,
    "level-a-source-product",
    productDocument,
  );

  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: LEVEL_A_DOCUMENT_ID,
    states: [rootState, alphaState, betaState, productState],
    events: [
      eventRecord({
        id: LEVEL_A_EVENTS.root,
        parents: [],
        children: [LEVEL_A_EVENTS.multi],
        label: "Initial construct",
        revision: 0,
        inputs: [],
        outputStateIds: [rootState.stateId],
      }),
      eventRecord({
        id: LEVEL_A_EVENTS.multi,
        parents: [LEVEL_A_EVENTS.root],
        children: [LEVEL_A_EVENTS.product],
        label: "Shared output operation",
        revision: 1,
        inputs: [occurrence("level-a-occ-multi", rootState)],
        outputStateIds: [alphaState.stateId, betaState.stateId],
      }),
      eventRecord({
        id: LEVEL_A_EVENTS.product,
        parents: [LEVEL_A_EVENTS.multi],
        children: [],
        label: "Product assembly",
        revision: 2,
        inputs: [occurrence("level-a-occ-product", alphaState)],
        outputStateIds: [productState.stateId],
      }),
    ],
    branches: [
      {
        id: LEVEL_A_BRANCH_ID,
        name: "main",
        headEventId: LEVEL_A_EVENTS.product,
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: LEVEL_A_BRANCH_ID,
    currentEventId: LEVEL_A_EVENTS.product,
    currentStateId: productState.stateId,
  };

  const clock = { now: () => FIXTURE_TIME };
  const created = createProjectFile(
    {
      projectId: LEVEL_A_PROJECT_ID,
      documents: [{ document: productDocument, history }],
    },
    clock,
  );
  if (!created.ok) {
    throw new Error(created.diagnostics.map((entry) => entry.message).join("; "));
  }
  const written = writeProjectFile(created.value, clock);
  if (!written.ok) {
    throw new Error(written.diagnostics.map((entry) => entry.message).join("; "));
  }
  writeFileSync(target, written.value);
  return { alphaStateId: alphaState.stateId, betaStateId: betaState.stateId };
}

test.describe.configure({ timeout: 120_000 });

const NATIVE_FIXTURE_PATH = process.env[NATIVE_HISTORY_FIXTURE_ENV]?.trim();
const NATIVE_WAVE_MANIFEST_PATH = process.env[NATIVE_HISTORY_WAVE_MANIFEST_ENV]?.trim();
const NATIVE_DRIVE_MANIFEST_PATH = process.env[NATIVE_DRIVE_MANIFEST_ENV]?.trim();
const NATIVE_P1302_REFERENCE_MANIFEST_PATH =
  process.env[NATIVE_P1302_REFERENCE_MANIFEST_ENV]?.trim();

interface NativeWaveFixture {
  readonly caseId: string;
  readonly path: string;
  readonly sha256: string;
}

function manifestEntriesOf(value: unknown): readonly Record<string, unknown>[] {
  if (typeof value !== "object" || value === null) {
    throw new Error("Native history wave manifest root must be an object");
  }
  const entries = (value as { readonly entries?: unknown }).entries;
  if (!Array.isArray(entries)) {
    throw new Error("Native history wave manifest entries must be an array");
  }
  return entries as readonly Record<string, unknown>[];
}

function verifyManifestHashRecord(
  record: Record<string, unknown>,
  expectedSha256: string,
  caseId: string,
  allowMissingFields: boolean,
): void {
  if (allowMissingFields) {
    if (record["hash_status"] !== undefined) {
      expect(record["hash_status"], `${caseId} manifest hash status`).toBe("verified");
    }
    if (record["computed_sha256"] !== undefined) {
      expect(record["computed_sha256"], `${caseId} manifest computed hash`).toBe(expectedSha256);
    }
    return;
  }
  expect(record["hash_status"], `${caseId} manifest hash status`).toBe("verified");
  expect(record["computed_sha256"], `${caseId} manifest computed hash`).toBe(expectedSha256);
}

function nativeWaveFixtureFromManifest(
  manifestPath: string,
  caseId: string,
  options: { readonly allowMissingHashEvidence?: boolean } = {},
): NativeWaveFixture {
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  const entry = manifestEntriesOf(parsed).find((candidate) => candidate["case_id"] === caseId);
  if (entry === undefined) {
    throw new Error(`Native history wave manifest is missing case ${caseId}`);
  }
  const fixture = entry["fixture"];
  if (typeof fixture !== "object" || fixture === null) {
    throw new Error(`Native history wave manifest case ${caseId} has no fixture record`);
  }
  const record = fixture as Record<string, unknown>;
  const fixturePath = record["path"];
  const expectedSha256 = record["sha256"];
  if (typeof fixturePath !== "string" || fixturePath.length === 0) {
    throw new Error(`Native history wave manifest case ${caseId} has no fixture path`);
  }
  if (typeof expectedSha256 !== "string" || expectedSha256.length === 0) {
    throw new Error(`Native history wave manifest case ${caseId} has no sha256`);
  }
  verifyManifestHashRecord(
    record,
    expectedSha256,
    caseId,
    options.allowMissingHashEvidence === true,
  );
  const resolved = path.resolve(fixturePath);
  if (!existsSync(resolved)) {
    throw new Error(`Native history wave fixture for ${caseId} does not exist`);
  }
  expect(sha256File(resolved), `${caseId} fixture sha256`).toBe(expectedSha256);
  return { caseId, path: resolved, sha256: expectedSha256 };
}

async function assertManualDerivativeDocumentInfo(page: Page): Promise<void> {
  await expect(page.getByTestId("info-document-length")).toHaveText("24 bp");
  await expect(page.getByTestId("info-document-topology")).toHaveText("linear");
  await expect(page.getByTestId("info-document-history")).toHaveText("2");
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  const derivativeStatus = page.getByTestId("status-message");
  await expect(derivativeStatus).toContainText("History loaded with limitations");
  await expect(derivativeStatus).toContainText(
    "validated modifier without a complete document snapshot",
  );
}

async function assertManualDerivativeHistory(page: Page): Promise<void> {
  await ensureHistoryGraph(page);
  await expect(page.getByTestId("history-event")).toHaveCount(2);
  const labels = page.getByTestId("history-label");
  await expect(labels.filter({ hasText: "replace" })).toHaveCount(1);
  await expect(labels.filter({ hasText: "hv-wave-synthetic-linear-24bp-edit.dna" })).toHaveCount(1);
  const currentNodes = page.locator('[data-testid="history-event"][data-current="true"]');
  await expect(currentNodes).toHaveCount(1);
  await expect(currentNodes).toHaveAttribute("data-event-id", "snapgene:native:event:1");
  await expect(currentNodes.getByTestId("history-label")).toHaveText("replace");
  const edges = page.getByTestId("history-edge");
  await expect(edges).toHaveCount(1);
  await expect(edges).toHaveAttribute("data-parent-id", "snapgene:native:event:0");
  await expect(edges).toHaveAttribute("data-child-id", "snapgene:native:event:1");
  await expect(edges).toHaveAttribute("data-input-index", "0");
  await expect(page.getByTestId("history-edge-arrow")).toHaveCount(1);
  await labels.filter({ hasText: "hv-wave-synthetic-linear-24bp-edit.dna" }).click();
  const unavailableRecovery = page.getByTestId("history-open-ancestor");
  await expect(unavailableRecovery).toBeDisabled();
  await page.getByTestId("history-text-mode-toggle").click();
  const derivativeText = page.getByTestId("history-text-view-content");
  await expect(derivativeText).toContainText("replace");
  await expect(derivativeText).toContainText("hv-wave-synthetic-linear-24bp-edit.dna");
  await expect(derivativeText).toContainText("unavailable");
  await ensureHistoryGraph(page);
}

async function assertManualDerivativeSaveRefusal(
  app: ElectronApplication,
  page: Page,
  refusedTarget: string,
): Promise<void> {
  expect(existsSync(refusedTarget)).toBe(false);
  await setSeamPath(app, "setNextSavePath", refusedTarget);
  await page.keyboard.press("Control+Shift+s");
  await expect(page.getByTestId("status-message")).toContainText(
    "The save was rejected and no bytes were written",
  );
  await expect(page.getByTestId("status-message")).toContainText(
    "SnapGene .dna saving does not yet support History schema v2",
  );
  expect(existsSync(refusedTarget)).toBe(false);
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
}

test("[Wave 20261226 native fixture] source no-History and modifier-only derivative History", async () => {
  if (NATIVE_WAVE_MANIFEST_PATH === undefined || NATIVE_WAVE_MANIFEST_PATH.length === 0) {
    test.skip(
      true,
      `Native History wave fixture acceptance only runs when ${NATIVE_HISTORY_WAVE_MANIFEST_ENV} names the private fixture manifest.`,
    );
    return;
  }
  const manifestPath = path.resolve(NATIVE_WAVE_MANIFEST_PATH);
  if (!existsSync(manifestPath)) {
    throw new Error(`${NATIVE_HISTORY_WAVE_MANIFEST_ENV} must point to an existing manifest`);
  }
  const source = nativeWaveFixtureFromManifest(manifestPath, NATIVE_WAVE_SOURCE_CASE_ID);
  const derivative = nativeWaveFixtureFromManifest(manifestPath, NATIVE_WAVE_DERIVATIVE_CASE_ID);
  const workspace = createWorkspace("opengene-hv03-wave-native-");
  const sourceCopy = path.join(workspace.root, "source-no-history-copy.dna");
  const derivativeCopy = path.join(workspace.root, "derivative-modifier-copy.dna");
  const refusedTarget = path.join(workspace.root, "derivative-refused-copy.dna");
  copyFileSync(source.path, sourceCopy);
  copyFileSync(derivative.path, derivativeCopy);
  const sourceCopyHash = sha256File(sourceCopy);
  const derivativeCopyHash = sha256File(derivativeCopy);
  expect(sourceCopyHash).toBe(source.sha256);
  expect(derivativeCopyHash).toBe(derivative.sha256);
  try {
    const sourceApp = await launch(workspace);
    try {
      await openFile(sourceApp.page, sourceApp.app, sourceCopy);
      await expect(sourceApp.page.getByTestId("info-document-length")).toHaveText("24 bp");
      await expect(sourceApp.page.getByTestId("info-document-topology")).toHaveText("linear");
      await expect(sourceApp.page.getByTestId("info-document-history")).toHaveText("");
      await expect(sourceApp.page.getByTestId("info-document-dirty")).toHaveText("saved");
      await expect(sourceApp.page.getByTestId("status-message")).not.toContainText(
        "History packet is present",
      );
      await expect(sourceApp.page.getByTestId("status-message")).not.toContainText(
        "History loaded with limitations",
      );
      await expect(sourceApp.page.getByTestId("status-message")).not.toContainText("unsupported");
      await openView(sourceApp.page, "History");
      const noHistory = sourceApp.page.getByTestId("history-no-graph");
      await expect(noHistory).toBeVisible();
      await expect(noHistory).toContainText("No History graph is present for this document");
      await expect(noHistory).not.toContainText("History packet is present");
      await expect(sourceApp.page.getByTestId("history-graph")).toHaveCount(0);
      await expect(sourceApp.page.getByTestId("history-event")).toHaveCount(0);
      expect(sha256File(source.path)).toBe(source.sha256);
      expect(sha256File(sourceCopy)).toBe(sourceCopyHash);
    } finally {
      await forceExit(sourceApp.app);
    }

    const derivativeApp = await launch(workspace);
    try {
      await openFile(derivativeApp.page, derivativeApp.app, derivativeCopy);
      await assertManualDerivativeDocumentInfo(derivativeApp.page);
      await assertManualDerivativeHistory(derivativeApp.page);
      await assertManualDerivativeSaveRefusal(derivativeApp.app, derivativeApp.page, refusedTarget);
      expect(sha256File(derivative.path)).toBe(derivative.sha256);
      expect(sha256File(derivativeCopy)).toBe(derivativeCopyHash);
      expect(sha256File(source.path)).toBe(source.sha256);
      expect(sha256File(sourceCopy)).toBe(sourceCopyHash);
    } finally {
      await forceExit(derivativeApp.app);
    }
    expect(sha256File(derivative.path)).toBe(derivative.sha256);
    expect(sha256File(derivativeCopy)).toBe(derivativeCopyHash);

    const derivativeSecond = await launch(workspace);
    try {
      await openFile(derivativeSecond.page, derivativeSecond.app, derivativeCopy);
      await assertManualDerivativeDocumentInfo(derivativeSecond.page);
      await assertManualDerivativeHistory(derivativeSecond.page);
      await assertManualDerivativeSaveRefusal(
        derivativeSecond.app,
        derivativeSecond.page,
        refusedTarget,
      );
      expect(sha256File(derivative.path)).toBe(derivative.sha256);
      expect(sha256File(derivativeCopy)).toBe(derivativeCopyHash);
      expect(sha256File(source.path)).toBe(source.sha256);
      expect(sha256File(sourceCopy)).toBe(sourceCopyHash);
    } finally {
      await forceExit(derivativeSecond.app);
    }
    expect(sha256File(derivative.path)).toBe(derivative.sha256);
    expect(sha256File(derivativeCopy)).toBe(derivativeCopyHash);
  } finally {
    removeWorkspace(workspace);
  }
  expect(sha256File(source.path)).toBe(source.sha256);
  expect(sha256File(derivative.path)).toBe(derivative.sha256);
});

for (const name of ["control", "annotated", "selection"]) {
  test(`[Level B import family] ${name} History and source integrity`, async () => {
    const manifest = process.env.SLAPGENE_NATIVE_IMPORT_MANIFEST?.trim();
    if (!manifest) {
      test.skip(true, "Requires the private SLAPGENE_NATIVE_IMPORT_MANIFEST");
      return;
    }
    const fixture = nativeWaveFixtureFromManifest(manifest, `HV1150-${name}`);
    const workspace = createWorkspace("opengene-hv03-import-");
    const copy = path.join(workspace.root, `${name}.dna`);
    try {
      copyFileSync(fixture.path, copy);
      expect(sha256File(copy)).toBe(fixture.sha256);
      const { app, page } = await launch(workspace);
      try {
        await openFile(page, app, copy);
        await expect(page.getByTestId("info-document-length")).toHaveText("32 bp");
        if (name !== "selection") {
          await openView(page, "History");
          await expect(page.getByTestId("history-no-graph")).toContainText(
            "No History graph is present for this document",
          );
          await expect(page.getByTestId("history-event")).toHaveCount(0);
        } else {
          await ensureHistoryGraph(page);
          await expect(page.getByTestId("history-event")).toHaveCount(2);
          const labels = page.getByTestId("history-label");
          await expect(labels.filter({ hasText: "newFileFromSelection" })).toHaveCount(1);
          await expect(labels.filter({ hasText: "annotated.dna" })).toHaveCount(1);
          await expect(page.getByTestId("status-message")).toContainText(
            "History loaded with limitations",
          );
          await page.getByTestId("history-text-mode-toggle").click();
          const text = page.getByTestId("history-text-view-content");
          await expect(text).toContainText("newFileFromSelection");
          await expect(text).toContainText("annotated.dna");
          await ensureHistoryGraph(page);
          const target = path.join(workspace.root, "refused.dna");
          await setSeamPath(app, "setNextSavePath", target);
          await page.keyboard.press("Control+Shift+s");
          await expect(page.getByTestId("status-message")).toContainText(
            "The save was rejected and no bytes were written",
          );
          expect(existsSync(target)).toBe(false);
          await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
          await page.getByTestId("history-label").filter({ hasText: "annotated.dna" }).click();
          await page.getByTestId("history-open-ancestor").click();
          await expect(page.getByTestId("document-tab")).toHaveCount(2);
          await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
          await expect(page.getByTestId("info-document-history")).toHaveText("1");
          await expect(page.getByTestId("info-document-length")).toHaveText("32 bp");
        }
      } finally {
        await forceExit(app);
      }
      expect(sha256File(copy)).toBe(fixture.sha256);
      expect(sha256File(fixture.path)).toBe(fixture.sha256);
    } finally {
      removeWorkspace(workspace);
    }
  });
}

function nativeEventId(index: number): string {
  return `snapgene:native:event:${String(index)}`;
}

interface DriveFixtureCase {
  readonly caseId: "HVDRIVE-MRUBY" | "HVDRIVE-MRR" | "HVDRIVE-P1302";
  readonly expectedBp: number;
  readonly expectedTopology: "linear" | "circular";
  readonly expectedEventCount: number;
  readonly expectedEdgeCount: number;
  readonly currentEventId: string;
  readonly currentParentId?: string;
  readonly currentStateId: string;
  readonly currentLabel: string;
  readonly currentOperation: string;
  readonly rootEventIds: readonly string[];
  readonly expectedParentIndexes: readonly (readonly number[])[];
  readonly unavailableEventIds: readonly string[];
  readonly unavailableReasonFragments: readonly string[];
  readonly unavailableReasonFragmentsByEvent?: Readonly<Record<string, readonly string[]>>;
  readonly keyOperationLabels: readonly string[];
  readonly selectedUnavailableEventId: string;
  readonly multipleRoots: boolean;
}

const DRIVE_FIXTURE_CASES: readonly DriveFixtureCase[] = [
  {
    caseId: "HVDRIVE-MRUBY",
    expectedBp: 768,
    expectedTopology: "linear",
    expectedEventCount: 22,
    expectedEdgeCount: 21,
    currentEventId: nativeEventId(21),
    currentStateId: "snapgene:native:state:21",
    currentLabel: "insert",
    currentOperation: "INSERT",
    rootEventIds: [nativeEventId(0)],
    expectedParentIndexes: Array.from({ length: 22 }, (_, index) =>
      index === 0 ? [] : [index - 1],
    ),
    unavailableEventIds: Array.from({ length: 20 }, (_, index) => nativeEventId(index + 1)),
    unavailableReasonFragments: [
      "leading type 29",
      "validated modifier without a complete document snapshot",
    ],
    keyOperationLabels: ["mRuby3", "chooseCodons", "insertCodons", "replace", "remove", "insert"],
    selectedUnavailableEventId: nativeEventId(20),
    multipleRoots: false,
  },
  {
    caseId: "HVDRIVE-MRR",
    expectedBp: 7784,
    expectedTopology: "circular",
    expectedEventCount: 41,
    expectedEdgeCount: 40,
    currentEventId: nativeEventId(40),
    currentParentId: nativeEventId(39),
    currentStateId: "snapgene:native:state:40",
    currentLabel: "circularize",
    currentOperation: "CIRCULARIZE",
    rootEventIds: [0, 1, 2, 4, 5, 8, 9, 12, 23, 31, 33, 34].map(nativeEventId),
    expectedParentIndexes: [
      [],
      [],
      [],
      [2],
      [],
      [],
      [5],
      [4, 6],
      [],
      [],
      [9],
      [10],
      [],
      [11, 12],
      [13],
      [14],
      [15],
      [16],
      [17],
      [18],
      [19],
      [20],
      [21],
      [],
      [23],
      [24],
      [25],
      [26],
      [22, 27],
      [28],
      [8, 29],
      [],
      [3, 7, 30, 31],
      [],
      [],
      [0, 1, 32, 33, 34],
      [35],
      [36],
      [37],
      [38],
      [39],
    ],
    unavailableEventIds: [2, 9, 13, 14, 15, 16, 17, 18, 19, 20, 23, 24, 25, 36, 37, 39].map(
      nativeEventId,
    ),
    unavailableReasonFragments: [
      "leading type 29",
      "validated modifier without a complete document snapshot",
    ],
    unavailableReasonFragmentsByEvent: {
      [nativeEventId(9)]: [
        "History node 9 snapshot could not be decoded",
        "History node snapshot could not be validated",
        "Invalid circular half-open range [961, 961) on length 6020",
      ],
    },
    keyOperationLabels: [
      "circularize",
      "editDNAEnds",
      "remove",
      "amplifyFragment",
      "insertFragments",
      "insertFragment",
      "flip",
      "hifiAssembly",
      "replace",
      "insert",
      "gibsonAssembly",
    ],
    selectedUnavailableEventId: nativeEventId(9),
    multipleRoots: true,
  },
  {
    caseId: "HVDRIVE-P1302",
    expectedBp: 11087,
    expectedTopology: "circular",
    expectedEventCount: 18,
    expectedEdgeCount: 17,
    currentEventId: nativeEventId(17),
    currentStateId: "snapgene:native:state:17",
    currentLabel: "insertFragments",
    currentOperation: "INSERTFRAGMENTS",
    rootEventIds: [nativeEventId(0), nativeEventId(2), nativeEventId(6), nativeEventId(8)],
    expectedParentIndexes: [
      [],
      [0],
      [],
      [2],
      [3],
      [4],
      [],
      [6],
      [],
      [8],
      [9],
      [10],
      [11],
      [12],
      [13],
      [14],
      [7, 15],
      [1, 5, 16],
    ],
    unavailableEventIds: [
      nativeEventId(11),
      nativeEventId(12),
      nativeEventId(13),
      nativeEventId(14),
    ],
    unavailableReasonFragments: ["trailing lowercase range tail", "expected whole 8-byte pairs"],
    keyOperationLabels: [
      "setOrigin",
      "replace",
      "amplifyFragment",
      "insertRestrictionSite",
      "insertFragment",
      "insertFragments",
      "insert",
    ],
    selectedUnavailableEventId: nativeEventId(14),
    multipleRoots: true,
  },
];

function requireDriveMatch(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function verifyDecodedDriveDocument(caseSpec: DriveFixtureCase, document: MoleculeDocument): void {
  requireDriveMatch(
    document.molecule === "dna" &&
      document.strandedness === "double" &&
      document.topology === caseSpec.expectedTopology &&
      document.residues.length === caseSpec.expectedBp,
    `${caseSpec.caseId} private fixture current document facts differ from the accepted contract`,
  );
}

function verifyDecodedDriveCurrentParent(
  caseSpec: DriveFixtureCase,
  currentEvent: HistoryEvent | undefined,
): void {
  if (caseSpec.currentParentId === undefined) return;
  requireDriveMatch(
    currentEvent?.parents.length === 1 && currentEvent.parents[0] === caseSpec.currentParentId,
    `${caseSpec.caseId} decoded current event parent differs from the accepted contract`,
  );
}

function verifyDecodedDriveShape(
  caseSpec: DriveFixtureCase,
  document: MoleculeDocument,
  history: HistoryGraph,
): void {
  requireDriveMatch(
    history.events.length === caseSpec.expectedEventCount &&
      history.states.length === caseSpec.expectedEventCount &&
      history.currentEventId === caseSpec.currentEventId &&
      history.currentStateId === caseSpec.currentStateId,
    `${caseSpec.caseId} decoded History shape differs from the accepted contract`,
  );
  const currentEvent = history.events.find((event) => event.id === caseSpec.currentEventId);
  requireDriveMatch(
    currentEvent?.operation.label === caseSpec.currentLabel,
    `${caseSpec.caseId} decoded current event label differs from the accepted contract`,
  );
  verifyDecodedDriveCurrentParent(caseSpec, currentEvent);
  const currentState = history.states.find((state) => state.stateId === caseSpec.currentStateId);
  requireDriveMatch(
    currentState?.kind === "snapshot" &&
      currentState.availability === "available" &&
      currentState.document.residues === document.residues,
    `${caseSpec.caseId} decoded current state is not the live available snapshot`,
  );
  const rootEventIds = history.events
    .filter((event) => event.parents.length === 0)
    .map((event) => event.id)
    .sort();
  requireDriveMatch(
    rootEventIds.join("|") === [...caseSpec.rootEventIds].sort().join("|"),
    `${caseSpec.caseId} decoded History roots differ from the accepted contract`,
  );
}

function decodedUnavailableEventIds(history: HistoryGraph): readonly string[] {
  const statesById = new Map(history.states.map((state) => [state.stateId, state] as const));
  return history.events
    .filter((event) =>
      event.outputStateIds.some((stateId) => {
        const state = statesById.get(stateId);
        return state?.kind === "snapshot" && state.availability === "unavailable";
      }),
    )
    .map((event) => event.id)
    .sort();
}

function driveUnavailableReasonFragments(
  caseSpec: DriveFixtureCase,
  eventId: string,
): readonly string[] {
  return (
    caseSpec.unavailableReasonFragmentsByEvent?.[eventId] ?? caseSpec.unavailableReasonFragments
  );
}

function driveAllUnavailableReasonFragments(caseSpec: DriveFixtureCase): readonly string[] {
  const fragments = new Set(caseSpec.unavailableReasonFragments);
  for (const eventFragments of Object.values(caseSpec.unavailableReasonFragmentsByEvent ?? {})) {
    for (const fragment of eventFragments) fragments.add(fragment);
  }
  return [...fragments];
}

function verifyDecodedDriveUnavailableStates(
  caseSpec: DriveFixtureCase,
  history: HistoryGraph,
): void {
  requireDriveMatch(
    decodedUnavailableEventIds(history).join("|") ===
      [...caseSpec.unavailableEventIds].sort().join("|"),
    `${caseSpec.caseId} decoded unavailable events differ from the accepted contract`,
  );
  let unavailableStateCount = 0;
  for (const state of history.states) {
    if (state.kind !== "snapshot" || state.availability !== "unavailable") continue;
    unavailableStateCount += 1;
    const eventId = history.events.find((event) =>
      event.outputStateIds.includes(state.stateId),
    )?.id;
    requireDriveMatch(
      eventId !== undefined,
      `${caseSpec.caseId} decoded unavailable state has no owning event`,
    );
    const reason = state.reason ?? "";
    requireDriveMatch(
      driveUnavailableReasonFragments(caseSpec, eventId ?? "").every((fragment) =>
        reason.includes(fragment),
      ),
      `${caseSpec.caseId} decoded unavailable state reason differs from the accepted contract`,
    );
  }
  requireDriveMatch(
    unavailableStateCount === caseSpec.unavailableEventIds.length,
    `${caseSpec.caseId} decoded unavailable state count differs from the accepted contract`,
  );
}

function verifyDecodedDriveLinks(caseSpec: DriveFixtureCase, history: HistoryGraph): void {
  const expectedParentEdgeCount = caseSpec.expectedParentIndexes.reduce(
    (total, parents) => total + parents.length,
    0,
  );
  requireDriveMatch(
    caseSpec.expectedParentIndexes.length === caseSpec.expectedEventCount &&
      expectedParentEdgeCount === caseSpec.expectedEdgeCount &&
      history.events.reduce((total, event) => total + event.parents.length, 0) ===
        caseSpec.expectedEdgeCount,
    `${caseSpec.caseId} decoded History link count differs from the accepted contract`,
  );
}

function verifyDecodedDriveFixture(
  caseSpec: DriveFixtureCase,
  fixture: NativeWaveFixture,
): { readonly document: MoleculeDocument; readonly history: HistoryGraph } {
  const bytes = new Uint8Array(readFileSync(fixture.path));
  const parsed = parseSnapGeneDna(bytes, {
    documentId: caseSpec.caseId,
    revision: 0,
    name: caseSpec.caseId,
  });
  if (!parsed.ok) throw new Error(`${caseSpec.caseId} private fixture document did not parse`);
  const document = parsed.value;
  verifyDecodedDriveDocument(caseSpec, document);
  const decoded = decodeSnapgeneNativeDocumentHistory(document);
  if (!decoded.ok || decoded.value === null) {
    throw new Error(`${caseSpec.caseId} private fixture History did not decode`);
  }
  const history = decoded.value;
  verifyDecodedDriveShape(caseSpec, document, history);
  verifyDecodedDriveUnavailableStates(caseSpec, history);
  verifyDecodedDriveLinks(caseSpec, history);
  return { document, history };
}

async function assertDriveDocumentInfo(page: Page, caseSpec: DriveFixtureCase): Promise<void> {
  await expect(page.getByTestId("info-document-molecule")).toHaveText("DNA (double-stranded)");
  await expect(page.getByTestId("info-document-topology")).toHaveText(caseSpec.expectedTopology);
  await expect(page.getByTestId("info-document-length")).toHaveText(
    `${String(caseSpec.expectedBp)} bp`,
  );
  await expect(page.getByTestId("info-document-history")).toHaveText(
    String(caseSpec.expectedEventCount),
  );
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  const statusMessage = page.getByTestId("status-message");
  await expect(statusMessage).toContainText("History loaded with limitations");
  await expect(statusMessage).toContainText("Some history snapshots are unavailable or mismatched");
}

async function assertDriveStatusDetails(page: Page, caseSpec: DriveFixtureCase): Promise<void> {
  const toggle = page.getByTestId("status-details-toggle");
  await expect(toggle).toBeVisible();
  await toggle.click();
  const details = page.getByTestId("status-details");
  await expect(details).toBeVisible();
  await expect(details).toContainText("History loaded with limitations");
  for (const fragment of driveAllUnavailableReasonFragments(caseSpec)) {
    await expect(details).toContainText(fragment);
  }
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
}

async function historyGraphEventLabels(page: Page): Promise<Map<string, string>> {
  const entries = await page.getByTestId("history-event").evaluateAll((nodes) =>
    nodes.map((node) => ({
      id: node.getAttribute("data-event-id"),
      label: node.querySelector('[data-testid="history-label"]')?.textContent?.trim() ?? "",
    })),
  );
  const labels = new Map<string, string>();
  for (const entry of entries) {
    if (entry.id === null || labels.has(entry.id)) {
      throw new Error("History graph event ids are missing or duplicated");
    }
    labels.set(entry.id, entry.label);
  }
  return labels;
}

async function historyGraphEdges(page: Page): Promise<readonly string[]> {
  return page
    .getByTestId("history-edge")
    .evaluateAll((nodes) =>
      nodes.map((node) =>
        [
          node.getAttribute("data-parent-id") ?? "",
          node.getAttribute("data-child-id") ?? "",
          node.getAttribute("data-input-index") ?? "",
        ].join(">"),
      ),
    );
}

function expectedDriveEdges(caseSpec: DriveFixtureCase): readonly string[] {
  return caseSpec.expectedParentIndexes
    .flatMap((parents, childIndex) =>
      parents.map(
        (parentIndex, inputIndex) =>
          `${nativeEventId(parentIndex)}>${nativeEventId(childIndex)}>${String(inputIndex)}`,
      ),
    )
    .sort();
}

async function assertDriveGraphState(
  page: Page,
  caseSpec: DriveFixtureCase,
  history: HistoryGraph,
): Promise<void> {
  await expect(page.getByTestId("history-event-count")).toContainText(
    `${String(caseSpec.expectedEventCount)} recorded events`,
  );
  await expect(page.getByTestId("history-event")).toHaveCount(caseSpec.expectedEventCount);
  await expect(page.locator('[data-testid="history-event"][data-resolvable="false"]')).toHaveCount(
    caseSpec.unavailableEventIds.length,
  );
  await expect(page.locator('[data-testid="history-event"][data-resolvable="true"]')).toHaveCount(
    caseSpec.expectedEventCount - caseSpec.unavailableEventIds.length,
  );

  const currentNodes = page.locator('[data-testid="history-event"][data-current="true"]');
  await expect(currentNodes).toHaveCount(1);
  await expect(currentNodes).toHaveAttribute("data-event-id", caseSpec.currentEventId);
  const currentNode = currentNodes.first();
  await expect(currentNode.getByTestId("history-label")).toHaveText(caseSpec.currentLabel);
  await expect(currentNode.getByTestId("history-operation")).toHaveText(caseSpec.currentOperation);
  await expect(currentNode.getByTestId("history-product-map")).toBeVisible();
  await expect(page.getByTestId("history-product-map")).toHaveCount(1);
  await expect(page.getByTestId("history-node-map")).toHaveCount(
    caseSpec.expectedEventCount - caseSpec.unavailableEventIds.length - 1,
  );

  if (caseSpec.multipleRoots) {
    const warning = page.getByTestId("history-graph-warning");
    await expect(warning).toBeVisible();
    await expect(warning).toContainText(
      "The graph has more than one root event; all recorded branches are shown.",
    );
  } else {
    await expect(page.getByTestId("history-graph-warning")).toHaveCount(0);
  }

  const labels = await historyGraphEventLabels(page);
  requireDriveMatch(
    labels.size === history.events.length,
    `${caseSpec.caseId} History graph event set does not match the decoded fixture`,
  );
  for (const event of history.events) {
    requireDriveMatch(
      labels.get(event.id) === event.operation.label,
      `${caseSpec.caseId} History graph label does not match event ${event.id}`,
    );
  }

  const expectedEdges = expectedDriveEdges(caseSpec);
  const decodedEdges = history.events
    .flatMap((event) =>
      event.parents.map((parentId, inputIndex) => `${parentId}>${event.id}>${String(inputIndex)}`),
    )
    .sort();
  requireDriveMatch(
    decodedEdges.join("|") === expectedEdges.join("|"),
    `${caseSpec.caseId} decoded History links differ from the accepted contract`,
  );
  const actualEdges = [...(await historyGraphEdges(page))].sort();
  expect(actualEdges).toEqual([...expectedEdges]);
  await expect(page.getByTestId("history-edge-arrow")).toHaveCount(caseSpec.expectedEdgeCount);

  const unresolvedNodes = page.getByTestId("history-node-unresolved");
  await expect(unresolvedNodes).toHaveCount(caseSpec.unavailableEventIds.length);
  for (const eventId of caseSpec.unavailableEventIds) {
    const eventNode = page.locator(`[data-testid="history-event"][data-event-id="${eventId}"]`);
    await expect(eventNode).toHaveAttribute("data-resolvable", "false");
    const unresolved = eventNode.getByTestId("history-node-unresolved");
    await expect(unresolved).toHaveCount(1);
    await expect(unresolved).toHaveAttribute("data-refusal-code", "history.snapshot-unavailable");
    await expect(unresolved).toContainText("history.snapshot-unavailable");
    await expect(unresolved).toContainText("This slice does not reconstruct the document.");
    for (const fragment of driveUnavailableReasonFragments(caseSpec, eventId)) {
      await expect(unresolved).toContainText(fragment);
    }
  }
}

async function readDriveHistoryText(page: Page): Promise<string> {
  const toggle = page.getByTestId("history-text-mode-toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const content = page.getByTestId("history-text-view-content");
  await expect(content).toBeVisible();
  return (await content.textContent()) ?? "";
}

async function leaveDriveHistoryText(page: Page): Promise<void> {
  const toggle = page.getByTestId("history-text-mode-toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("history-text-view-content")).toHaveCount(0);
  await ensureHistoryGraph(page);
}

function assertDriveHistoryText(
  caseSpec: DriveFixtureCase,
  history: HistoryGraph,
  text: string,
): void {
  const rootLabels = history.events
    .filter((event) => event.parents.length === 0)
    .map((event) => event.operation.label);
  const requiredFragments = [
    ...caseSpec.keyOperationLabels,
    ...rootLabels,
    ...driveAllUnavailableReasonFragments(caseSpec),
  ];
  for (const fragment of requiredFragments) {
    requireDriveMatch(
      fragment.length > 0 && text.includes(fragment),
      `${caseSpec.caseId} History Text is missing an expected operation, root label, or unavailable reason`,
    );
  }
  const lines = text.split("\n");
  const numberedRows = lines.filter((line) => /^\s*\d+(?:\.\d+)* \S/u.test(line));
  requireDriveMatch(
    numberedRows.length === caseSpec.expectedEventCount,
    `${caseSpec.caseId} History Text event row count differs from the accepted contract`,
  );
  const rootRows = lines.filter((line) => /^\d+(?:\.\d+)* \S/u.test(line));
  requireDriveMatch(
    rootRows.length === caseSpec.rootEventIds.length,
    `${caseSpec.caseId} History Text root row count differs from the accepted contract`,
  );
  const unavailableOutputRows = lines.filter((line) =>
    line.trim().startsWith("output[0]: unavailable (snapshot"),
  );
  requireDriveMatch(
    unavailableOutputRows.length === caseSpec.unavailableEventIds.length,
    `${caseSpec.caseId} History Text unavailable output marker count differs from the accepted contract`,
  );
}

async function assertDriveUnavailableSelection(
  page: Page,
  caseSpec: DriveFixtureCase,
  history: HistoryGraph,
): Promise<void> {
  const selectedEvent = history.events.find(
    (event) => event.id === caseSpec.selectedUnavailableEventId,
  );
  if (selectedEvent === undefined) {
    throw new Error(`${caseSpec.caseId} selected unavailable event is missing from the decode`);
  }
  if (caseSpec.rootEventIds.includes(caseSpec.selectedUnavailableEventId)) {
    requireDriveMatch(
      selectedEvent.parents.length === 0,
      `${caseSpec.caseId} selected root event must have no parent`,
    );
  }
  const eventNode = page.locator(
    `[data-testid="history-event"][data-event-id="${caseSpec.selectedUnavailableEventId}"]`,
  );
  // The unavailable card's refusal text can sit over its label in a dense
  // multi-root graph; the treeitem's documented Enter selection is the
  // keyboard path through the same selection state.
  await eventNode.focus();
  await page.keyboard.press("Enter");
  await expect(eventNode).toHaveAttribute("aria-selected", "true");
  await expect(eventNode).toHaveAttribute("data-current", "false");
  await expect(eventNode).toHaveAttribute("data-resolvable", "false");
  await expect(eventNode.getByTestId("history-label")).toHaveText(selectedEvent.operation.label);
  const unresolved = eventNode.getByTestId("history-node-unresolved");
  await expect(unresolved).toBeVisible();
  await expect(unresolved).toHaveAttribute("data-refusal-code", "history.snapshot-unavailable");
  for (const fragment of driveUnavailableReasonFragments(
    caseSpec,
    caseSpec.selectedUnavailableEventId,
  )) {
    await expect(unresolved).toContainText(fragment);
  }
  const actions = page.getByTestId("history-event-actions");
  await expect(actions).toBeVisible();
  await expect(actions.getByTestId("history-output-state-selector")).toHaveCount(0);
  const openAncestor = actions.getByTestId("history-open-ancestor");
  await expect(openAncestor).toBeDisabled();
  await expect(openAncestor).toHaveAttribute("data-event-id", caseSpec.selectedUnavailableEventId);
  await expect(openAncestor).toHaveAttribute(
    "title",
    "This History snapshot is unavailable and cannot be recovered",
  );
  const colors = page.getByTestId("history-colors-unavailable");
  await expect(colors).toBeVisible();
  await expect(colors).toHaveAttribute("data-refusal-code", "history.colors-unavailable");
  await expect(colors).toContainText("no available output snapshot");
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

for (const caseSpec of DRIVE_FIXTURE_CASES) {
  test(`[HV03 drive ${caseSpec.caseId}] History graph, text, unavailable recovery and cold reopen`, async () => {
    if (NATIVE_DRIVE_MANIFEST_PATH === undefined || NATIVE_DRIVE_MANIFEST_PATH.length === 0) {
      test.skip(
        true,
        `Drive fixture acceptance only runs when ${NATIVE_DRIVE_MANIFEST_ENV} names the private fixture manifest.`,
      );
      return;
    }
    const manifestPath = path.resolve(NATIVE_DRIVE_MANIFEST_PATH);
    if (!existsSync(manifestPath)) {
      throw new Error(`${NATIVE_DRIVE_MANIFEST_ENV} must point to an existing manifest`);
    }
    const fixture = nativeWaveFixtureFromManifest(manifestPath, caseSpec.caseId, {
      allowMissingHashEvidence: true,
    });
    const decoded = verifyDecodedDriveFixture(caseSpec, fixture);
    const workspace = createWorkspace("opengene-hv03-drive-");
    const disposableCopy = path.join(workspace.root, `${caseSpec.caseId}.dna`);
    copyFileSync(fixture.path, disposableCopy);
    const copyHash = sha256File(disposableCopy);
    expect(copyHash).toBe(fixture.sha256);
    expect(sha256File(fixture.path)).toBe(fixture.sha256);
    let firstHistoryText: string | undefined;
    try {
      const first = await launch(workspace);
      try {
        await openFile(first.page, first.app, disposableCopy);
        await assertDriveDocumentInfo(first.page, caseSpec);
        await ensureHistoryGraph(first.page);
        await assertDriveGraphState(first.page, caseSpec, decoded.history);
        await assertDriveStatusDetails(first.page, caseSpec);
        const text = await readDriveHistoryText(first.page);
        assertDriveHistoryText(caseSpec, decoded.history, text);
        firstHistoryText = text;
        await leaveDriveHistoryText(first.page);
        await assertDriveUnavailableSelection(first.page, caseSpec, decoded.history);
        expect(sha256File(fixture.path)).toBe(fixture.sha256);
        expect(sha256File(disposableCopy)).toBe(copyHash);
      } finally {
        await forceExit(first.app);
      }
      expect(sha256File(fixture.path)).toBe(fixture.sha256);
      expect(sha256File(disposableCopy)).toBe(copyHash);

      const second = await launch(workspace);
      try {
        await openFile(second.page, second.app, disposableCopy);
        await assertDriveDocumentInfo(second.page, caseSpec);
        await ensureHistoryGraph(second.page);
        await assertDriveGraphState(second.page, caseSpec, decoded.history);
        await assertDriveUnavailableSelection(second.page, caseSpec, decoded.history);
        const reopenedText = await readDriveHistoryText(second.page);
        assertDriveHistoryText(caseSpec, decoded.history, reopenedText);
        requireDriveMatch(
          firstHistoryText !== undefined && reopenedText === firstHistoryText,
          `${caseSpec.caseId} History Text changed after cold reopen`,
        );
        await leaveDriveHistoryText(second.page);
        expect(sha256File(fixture.path)).toBe(fixture.sha256);
        expect(sha256File(disposableCopy)).toBe(copyHash);
      } finally {
        await forceExit(second.app);
      }
      expect(sha256File(fixture.path)).toBe(fixture.sha256);
      expect(sha256File(disposableCopy)).toBe(copyHash);
    } finally {
      removeWorkspace(workspace);
    }
    expect(sha256File(fixture.path)).toBe(fixture.sha256);
  });
}

type P1302AvailableSnapshot = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;

interface P1302ReferenceEvidence {
  readonly fixture: NativeWaveFixture;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly state0: P1302AvailableSnapshot;
  readonly state1: P1302AvailableSnapshot;
}

interface P1302SourceEvidence {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly state1: P1302AvailableSnapshot;
}

interface HistoryAncestryView {
  readonly eventIds: readonly string[];
  readonly currentEventId: string;
  readonly edge: string;
  readonly labels: ReadonlyMap<string, string>;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function snapgeneRecordOf(value: { readonly metadata: unknown }): Record<string, unknown> {
  return recordOf(recordOf(value.metadata)?.["snapgene"]) ?? {};
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function requireAvailableSnapshot(
  history: HistoryGraph,
  stateId: string,
  caseId: string,
): P1302AvailableSnapshot {
  const state = history.states.find((candidate) => candidate.stateId === stateId);
  if (state === undefined || state.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`${caseId} expected available snapshot ${stateId}`);
  }
  return state;
}

function loadP1302SourceEvidence(fixture: NativeWaveFixture): P1302SourceEvidence {
  const caseSpec = DRIVE_FIXTURE_CASES.find((candidate) => candidate.caseId === "HVDRIVE-P1302");
  if (caseSpec === undefined) throw new Error("HVDRIVE-P1302 drive case is missing");
  const decoded = verifyDecodedDriveFixture(caseSpec, fixture);
  const state1 = requireAvailableSnapshot(
    decoded.history,
    "snapgene:native:state:1",
    caseSpec.caseId,
  );
  requireDriveMatch(
    state1.document.molecule === "dna" &&
      state1.document.strandedness === "double" &&
      state1.document.topology === "circular" &&
      state1.document.residues.length === 10_550 &&
      state1.document.features.length === 26 &&
      state1.document.primers.length === 5,
    "HVDRIVE-P1302 source event 1 state shape differs from the accepted contract",
  );
  return { document: decoded.document, history: decoded.history, state1 };
}

function verifyP1302ReferenceEventLinks(
  history: HistoryGraph,
  event0: HistoryEvent,
  event1: HistoryEvent,
): void {
  requireDriveMatch(
    event0.parents.length === 0 && event0.children.length === 1 && event0.children[0] === event1.id,
    `${NATIVE_P1302_REFERENCE_CASE_ID} root event links differ from the accepted contract`,
  );
  requireDriveMatch(
    event1.parents.length === 1 && event1.parents[0] === event0.id && event1.children.length === 0,
    `${NATIVE_P1302_REFERENCE_CASE_ID} setOrigin event links differ from the accepted contract`,
  );
  requireDriveMatch(
    event1.operation.label === "setOrigin" &&
      history.currentEventId === event1.id &&
      history.currentStateId === "snapgene:native:state:1",
    `${NATIVE_P1302_REFERENCE_CASE_ID} current event or state differs from the accepted contract`,
  );
}

function verifyP1302ReferenceLineage(history: HistoryGraph): void {
  requireDriveMatch(
    history.events.length === 2 && history.states.length === 2,
    `${NATIVE_P1302_REFERENCE_CASE_ID} History shape differs from the accepted contract`,
  );
  const event0 = history.events.find((event) => event.id === nativeEventId(0));
  const event1 = history.events.find((event) => event.id === nativeEventId(1));
  if (event0 === undefined || event1 === undefined) {
    throw new Error(`${NATIVE_P1302_REFERENCE_CASE_ID} root to setOrigin events are missing`);
  }
  verifyP1302ReferenceEventLinks(history, event0, event1);
}

function verifyP1302ReferenceSnapshots(
  state0: P1302AvailableSnapshot,
  state1: P1302AvailableSnapshot,
): void {
  const state1Shape = [
    state1.document.molecule === "dna",
    state1.document.strandedness === "double",
    state1.document.topology === "circular",
    state1.document.residues.length === 10_550,
    state1.document.features.length === 26,
    state1.document.primers.length === 5,
  ].every(Boolean);
  const state0Shape = [
    state0.document.molecule === "dna",
    state0.document.topology === "circular",
    state0.document.residues.length === 10_550,
    state0.document.features.length === 22,
    state0.document.primers.length === 0,
  ].every(Boolean);
  requireDriveMatch(
    state1Shape && state0Shape,
    `${NATIVE_P1302_REFERENCE_CASE_ID} snapshot shape differs from the accepted contract`,
  );
}

function loadP1302ReferenceEvidence(manifestPath: string): P1302ReferenceEvidence {
  const fixture = nativeWaveFixtureFromManifest(manifestPath, NATIVE_P1302_REFERENCE_CASE_ID);
  const parsed = parseSnapGeneDna(new Uint8Array(readFileSync(fixture.path)), {
    documentId: NATIVE_P1302_REFERENCE_CASE_ID,
    revision: 0,
    name: NATIVE_P1302_REFERENCE_CASE_ID,
  });
  if (!parsed.ok) {
    throw new Error(`${NATIVE_P1302_REFERENCE_CASE_ID} reference document did not parse`);
  }
  const decoded = decodeSnapgeneNativeDocumentHistory(parsed.value);
  if (!decoded.ok || decoded.value === null) {
    throw new Error(`${NATIVE_P1302_REFERENCE_CASE_ID} reference History did not decode`);
  }
  const history = decoded.value;
  verifyP1302ReferenceLineage(history);
  const state0 = requireAvailableSnapshot(
    history,
    "snapgene:native:state:0",
    NATIVE_P1302_REFERENCE_CASE_ID,
  );
  const state1 = requireAvailableSnapshot(
    history,
    "snapgene:native:state:1",
    NATIVE_P1302_REFERENCE_CASE_ID,
  );
  verifyP1302ReferenceSnapshots(state0, state1);
  return { fixture, document: parsed.value, history, state0, state1 };
}

function stableFeatureFields(
  feature: MoleculeDocument["features"][number],
): Record<string, unknown> {
  const snapgene = snapgeneRecordOf(feature);
  return {
    name: feature.name,
    type: feature.type,
    strand: feature.strand,
    location: feature.location,
    color: feature.color,
    originNodeId: feature.originNodeId,
    segments: snapgene["segments"] ?? null,
    rawChildren: snapgene["rawChildren"] ?? null,
  };
}

function featureRecentId(feature: MoleculeDocument["features"][number]): unknown {
  return snapgeneRecordOf(feature)["recentId"];
}

function featureAttribute(feature: MoleculeDocument["features"][number], key: string): unknown {
  const attributes = recordOf(snapgeneRecordOf(feature)["attributes"]);
  return attributes?.[key];
}

function qualifierPairsWithoutTranslation(
  feature: MoleculeDocument["features"][number],
): readonly (readonly [string, string])[] {
  return feature.qualifiers
    .filter((qualifier) => qualifier.key !== "translation")
    .map((qualifier) => [qualifier.key, qualifier.value] as const)
    .sort((left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]));
}

function verifyP1302MatchingDocumentFields(
  sourceDoc: MoleculeDocument,
  referenceDoc: MoleculeDocument,
): void {
  requireDriveMatch(
    sourceDoc.molecule === "dna" &&
      referenceDoc.molecule === "dna" &&
      sourceDoc.strandedness === "double" &&
      referenceDoc.strandedness === "double" &&
      sourceDoc.topology === "circular" &&
      referenceDoc.topology === "circular",
    "HVDRIVE-P1302 source and reference molecule facts differ",
  );
  requireDriveMatch(
    sourceDoc.residues.length === 10_550 &&
      referenceDoc.residues.length === 10_550 &&
      sourceDoc.residues === referenceDoc.residues,
    "HVDRIVE-P1302 source and reference residues differ",
  );
  expect(sourceDoc.features.length).toBe(26);
  expect(referenceDoc.features.length).toBe(26);
  expect(sourceDoc.primers.length).toBe(5);
  expect(referenceDoc.primers.length).toBe(5);
}

function translationQualifierDiffCounts(
  sourceDoc: MoleculeDocument,
  referenceDoc: MoleculeDocument,
): { readonly gains: number; readonly removals: number } {
  let gains = 0;
  let removals = 0;
  for (const [index, feature] of sourceDoc.features.entries()) {
    const reference = referenceDoc.features[index];
    if (reference === undefined) continue;
    const sourceQualifier = feature.qualifiers.find((qualifier) => qualifier.key === "translation");
    const referenceQualifier = reference.qualifiers.find(
      (qualifier) => qualifier.key === "translation",
    );
    if (sourceQualifier === undefined) {
      if (referenceQualifier !== undefined && referenceQualifier.value.length > 0) gains += 1;
    } else if (referenceQualifier === undefined) {
      removals += 1;
    }
  }
  return { gains, removals };
}

function qualifierOrderDiffCount(
  sourceDoc: MoleculeDocument,
  referenceDoc: MoleculeDocument,
): number {
  let count = 0;
  for (const [index, feature] of sourceDoc.features.entries()) {
    const reference = referenceDoc.features[index];
    if (reference === undefined) continue;
    const sourceKeys = feature.qualifiers.map((qualifier) => qualifier.key);
    const referenceKeys = reference.qualifiers.map((qualifier) => qualifier.key);
    if (!sameJson(sourceKeys, referenceKeys)) count += 1;
  }
  return count;
}

function verifyTranslationMwDiffs(
  sourceDoc: MoleculeDocument,
  referenceDoc: MoleculeDocument,
): void {
  const diffs = [];
  for (const [index, feature] of sourceDoc.features.entries()) {
    const reference = referenceDoc.features[index];
    if (reference === undefined) continue;
    const sourceValue = featureAttribute(feature, "translationMW");
    const referenceValue = featureAttribute(reference, "translationMW");
    if (sourceValue !== referenceValue) diffs.push({ sourceValue, referenceValue });
  }
  const populated = diffs.every(
    (entry) =>
      typeof entry.sourceValue === "string" &&
      entry.sourceValue.length > 0 &&
      typeof entry.referenceValue === "string" &&
      entry.referenceValue.length > 0 &&
      entry.sourceValue !== entry.referenceValue,
  );
  requireDriveMatch(
    diffs.length === 6 && populated,
    "HVDRIVE-P1302 expected 6 populated translationMW differences",
  );
}

function verifyP1302FeatureDifferences(
  sourceDoc: MoleculeDocument,
  referenceDoc: MoleculeDocument,
): void {
  requireDriveMatch(
    sameJson(
      sourceDoc.features.map(stableFeatureFields),
      referenceDoc.features.map(stableFeatureFields),
    ),
    "HVDRIVE-P1302 source and reference stable feature fields differ",
  );
  const sourceIds = sourceDoc.features.map((feature) => feature.id);
  const referenceIds = referenceDoc.features.map((feature) => feature.id);
  requireDriveMatch(
    sameJson(sourceIds, [...referenceIds].reverse()) && !sameJson(sourceIds, referenceIds),
    "HVDRIVE-P1302 feature identity numbering direction differs from the red category",
  );
  const sourceRecentIds = sourceDoc.features.map(featureRecentId);
  const referenceRecentIds = referenceDoc.features.map(featureRecentId);
  requireDriveMatch(
    sameJson(sourceRecentIds, [...referenceRecentIds].reverse()) &&
      !sameJson(sourceRecentIds, referenceRecentIds),
    "HVDRIVE-P1302 feature recentID direction differs from the red category",
  );
  const translationCounts = translationQualifierDiffCounts(sourceDoc, referenceDoc);
  requireDriveMatch(
    translationCounts.gains === 7 && translationCounts.removals === 0,
    "HVDRIVE-P1302 expected 7 added translation qualifiers and no removed translation qualifiers",
  );
  requireDriveMatch(
    qualifierOrderDiffCount(sourceDoc, referenceDoc) === 9,
    "HVDRIVE-P1302 expected 9 qualifier key order differences",
  );
  requireDriveMatch(
    sameJson(
      sourceDoc.features.map(qualifierPairsWithoutTranslation),
      referenceDoc.features.map(qualifierPairsWithoutTranslation),
    ),
    "HVDRIVE-P1302 non-translation feature qualifiers differ",
  );
  verifyTranslationMwDiffs(sourceDoc, referenceDoc);
}

interface PrimerBindingFact {
  readonly location: string;
  readonly tm: string;
  readonly siteCount: number;
  readonly siteTms: readonly string[];
}

function bindingSiteTm(value: unknown): string {
  const bindingSite = recordOf(value);
  if (bindingSite === null) return "";
  const attributes = recordOf(bindingSite["attributes"]);
  const tm = attributes?.["meltingTemperature"];
  return typeof tm === "string" ? tm : "";
}

function rawSiteTm(value: unknown): string {
  if (typeof value !== "string") return "";
  const match = /meltingTemperature="([^"]+)"/u.exec(value);
  return match?.[1] ?? "";
}

function primerBindingFact(primer: MoleculeDocument["primers"][number]): PrimerBindingFact {
  const snapgene = snapgeneRecordOf(primer);
  const bindingSite = recordOf(snapgene["bindingSite"]);
  const location = bindingSite?.["location"];
  const rawSites = Array.isArray(snapgene["bindingSites"]) ? snapgene["bindingSites"] : [];
  return {
    location: typeof location === "string" ? location : "",
    tm: bindingSiteTm(bindingSite),
    siteCount: rawSites.length,
    siteTms: rawSites.map(rawSiteTm),
  };
}

function stablePrimerFields(primer: MoleculeDocument["primers"][number]): Record<string, unknown> {
  return {
    id: primer.id,
    name: primer.name,
    notes: primer.notes,
    color: primer.color,
    phosphorylated5Prime: primer.phosphorylated5Prime,
    dateAdded: primer.dateAdded,
    attributes: snapgeneRecordOf(primer)["attributes"] ?? null,
  };
}

const P1302_PRIMER_ROW_ORDER = [
  "GOI Seq R",
  "35S Seq Primer F",
  "35S Seq Primer R",
  "HygR Seq Primer F",
  "HygR sequencing primer R",
] as const;

interface P1302StoredPrimerBindingLocation {
  readonly source: string;
  readonly reference: string;
}

/**
 * Independent first stored binding locations from the hash-bound P1302 debug
 * report and reference-ancestor record. SnapGene stores these as 0-based
 * inclusive spans; the Primers table displays the stored span via
 * `formatSegment` as a 0-based half-open range without Tm or alternate sites.
 */
const P1302_INDEPENDENT_PRIMER_BINDINGS: Readonly<
  Record<string, P1302StoredPrimerBindingLocation>
> = {
  "35S Seq Primer F": { source: "3338-3376", reference: "1565-1575" },
  "HygR Seq Primer F": { source: "180-213", reference: "180-213" },
};

function expectedPrimerTableSpan(location: string): string {
  const match = /^(\d+)-(\d+)$/u.exec(location);
  if (match === null) {
    throw new Error("HVDRIVE-P1302 primer binding location is not a 0-based inclusive span");
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  requireDriveMatch(
    Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start,
    "HVDRIVE-P1302 primer binding location is outside the accepted inclusive range",
  );
  return `${String(start)}–${String(end + 1)}`;
}

function verifyP1302PrimerDifferences(
  sourceDoc: MoleculeDocument,
  referenceDoc: MoleculeDocument,
): void {
  requireDriveMatch(
    sourceDoc.primers.length === 5 && referenceDoc.primers.length === 5,
    "HVDRIVE-P1302 source and reference primer counts differ from the accepted shape",
  );
  requireDriveMatch(
    sameJson(
      sourceDoc.primers.map((primer) => primer.name),
      [...P1302_PRIMER_ROW_ORDER],
    ) &&
      sameJson(
        referenceDoc.primers.map((primer) => primer.name),
        [...P1302_PRIMER_ROW_ORDER],
      ),
    "HVDRIVE-P1302 source and reference primer order differs from the accepted stable order",
  );
  const sourceFactsByName = new Map(
    sourceDoc.primers.map((primer) => [primer.name, primerBindingFact(primer)] as const),
  );
  const referenceFactsByName = new Map(
    referenceDoc.primers.map((primer) => [primer.name, primerBindingFact(primer)] as const),
  );
  for (const [name, expected] of Object.entries(P1302_INDEPENDENT_PRIMER_BINDINGS)) {
    requireDriveMatch(
      sourceFactsByName.get(name)?.location === expected.source &&
        referenceFactsByName.get(name)?.location === expected.reference,
      `HVDRIVE-P1302 ${name} parsed binding location differs from the independent observation`,
    );
  }
  requireDriveMatch(
    sameJson(
      sourceDoc.primers.map((primer) => primer.sequence),
      referenceDoc.primers.map((primer) => primer.sequence),
    ),
    "HVDRIVE-P1302 source and reference primer sequences differ",
  );
  requireDriveMatch(
    sameJson(
      sourceDoc.primers.map(stablePrimerFields),
      referenceDoc.primers.map(stablePrimerFields),
    ),
    "HVDRIVE-P1302 source and reference stable primer fields differ",
  );
  const bindingMatches = sourceDoc.primers.map((primer, index) => {
    const reference = referenceDoc.primers[index];
    if (reference === undefined) {
      throw new Error("HVDRIVE-P1302 reference primer row is missing");
    }
    return sameJson(primerBindingFact(primer), primerBindingFact(reference));
  });
  const equalBindings = bindingMatches.filter(Boolean).length;
  const differingBindings = bindingMatches.length - equalBindings;
  requireDriveMatch(
    differingBindings === 2 && equalBindings === 3,
    "HVDRIVE-P1302 expected 2 primer binding metadata discrepancies and 3 equal primer bindings",
  );
  const differingFactsPopulated = sourceDoc.primers.every((primer, index) => {
    const reference = referenceDoc.primers[index];
    if (reference === undefined) return false;
    const sourceFact = primerBindingFact(primer);
    const referenceFact = primerBindingFact(reference);
    if (sameJson(sourceFact, referenceFact)) return true;
    return (
      sourceFact.location.length > 0 &&
      referenceFact.location.length > 0 &&
      sourceFact.tm.length > 0 &&
      referenceFact.tm.length > 0 &&
      sourceFact.siteCount > 0 &&
      referenceFact.siteCount > 0 &&
      sourceFact.siteTms.length === sourceFact.siteCount &&
      referenceFact.siteTms.length === referenceFact.siteCount
    );
  });
  requireDriveMatch(
    differingFactsPopulated,
    "HVDRIVE-P1302 primer binding discrepancy facts were not populated",
  );
}

function verifyP1302HeaderAndHybridizationDifferences(
  sourceDoc: MoleculeDocument,
  referenceDoc: MoleculeDocument,
): void {
  const sourceSnapgene = snapgeneRecordOf(sourceDoc);
  const referenceSnapgene = snapgeneRecordOf(referenceDoc);
  const headerChecks = [
    sourceSnapgene["exportVersion"] !== undefined,
    referenceSnapgene["exportVersion"] !== undefined,
    sourceSnapgene["importVersion"] !== undefined,
    referenceSnapgene["importVersion"] !== undefined,
    sourceSnapgene["exportVersion"] !== referenceSnapgene["exportVersion"],
    sourceSnapgene["importVersion"] !== referenceSnapgene["importVersion"],
  ];
  requireDriveMatch(
    headerChecks.every(Boolean),
    "HVDRIVE-P1302 document header version fields do not differ from the red category",
  );
  const sourceKeys = Object.keys(recordOf(sourceSnapgene["hybridizationParams"]) ?? {}).sort();
  const referenceKeys = Object.keys(
    recordOf(referenceSnapgene["hybridizationParams"]) ?? {},
  ).sort();
  const hybridizationChecks = [
    sourceKeys.length === 3,
    referenceKeys.length === 5,
    sourceKeys.every((key) => referenceKeys.includes(key)),
  ];
  requireDriveMatch(
    hybridizationChecks.every(Boolean),
    "HVDRIVE-P1302 expected hybridization metadata expansion from 3 to 5 keys",
  );
}

function verifyP1302DocumentMetadataDifferences(
  sourceDoc: MoleculeDocument,
  referenceDoc: MoleculeDocument,
): void {
  const sourceMetadata = recordOf(sourceDoc.metadata);
  const referenceMetadata = recordOf(referenceDoc.metadata);
  const sourceProperties = recordOf(sourceMetadata?.["properties"]);
  const referenceProperties = recordOf(referenceMetadata?.["properties"]);
  requireDriveMatch(
    sourceProperties !== null &&
      referenceProperties !== null &&
      sameJson(sourceProperties, referenceProperties),
    "HVDRIVE-P1302 source and reference document notes/properties differ",
  );
  const sourceSnapgene = snapgeneRecordOf(sourceDoc);
  const referenceSnapgene = snapgeneRecordOf(referenceDoc);
  requireDriveMatch(
    sameJson(sourceSnapgene["notes"], referenceSnapgene["notes"]),
    "HVDRIVE-P1302 source and reference raw notes record differs",
  );
  verifyP1302HeaderAndHybridizationDifferences(sourceDoc, referenceDoc);
}

async function tabDocumentIdAt(page: Page, index: number): Promise<string> {
  const id = await page.getByTestId("document-tab").nth(index).getAttribute("id");
  if (id === null || !id.startsWith("document-tab-")) {
    throw new Error("Document tab identity is missing");
  }
  const documentId = id.slice("document-tab-".length);
  requireDriveMatch(documentId.length > 0, "Document tab identity is empty");
  return documentId;
}

async function readFeatureQualifierCounts(page: Page): Promise<readonly number[]> {
  await openView(page, "Features");
  await expect(page.getByTestId("features-table")).toBeVisible();
  await expect(page.getByTestId("features-table-row")).toHaveCount(26);
  return page
    .getByTestId("features-table-cell-qualifiers")
    .evaluateAll((nodes) => nodes.map((node) => Number(node.textContent?.trim() ?? "NaN")));
}

async function readFeatureStableTableRows(page: Page): Promise<readonly string[]> {
  await openView(page, "Features");
  const rows = page.getByTestId("features-table-row");
  await expect(rows).toHaveCount(26);
  return rows.evaluateAll((nodes) =>
    nodes.map((row) =>
      ["name", "type", "strand", "location", "color"]
        .map(
          (column) =>
            row
              .querySelector(`[data-testid="features-table-cell-${column}"]`)
              ?.textContent?.trim() ?? "",
        )
        .join("|"),
    ),
  );
}

interface P1302PrimerTableRow {
  readonly name: string;
  readonly bindingLabel: string;
  readonly bindingHint: string;
  readonly bindingState: string;
  readonly bindingCellText: string;
}

async function readPrimerTableRows(page: Page): Promise<readonly P1302PrimerTableRow[]> {
  await openView(page, "Primers");
  await expect(page.getByTestId("primers-table")).toBeVisible();
  const rows = page.getByTestId("primers-table-row");
  await expect(rows).toHaveCount(5);
  const names = (await rows.getByTestId("primer-name").allTextContents()).map((text) =>
    text.trim(),
  );
  const bindingLabels = await rows
    .getByTestId("primer-binding")
    .evaluateAll((nodes) => nodes.map((node) => node.firstChild?.textContent?.trim() ?? ""));
  const bindingHints = (await rows.getByTestId("primer-binding-source").allTextContents()).map(
    (text) => text.trim(),
  );
  const bindingStates = await rows
    .getByTestId("primer-binding")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-binding-state") ?? ""));
  const bindingCellTexts = (
    await rows.getByTestId("primers-table-cell-binding").allTextContents()
  ).map((text) => text.trim());
  return names.map((name, index) => ({
    name,
    bindingLabel: bindingLabels[index] ?? "",
    bindingHint: bindingHints[index] ?? "",
    bindingState: bindingStates[index] ?? "",
    bindingCellText: bindingCellTexts[index] ?? "",
  }));
}

function assertP1302VisiblePrimerRow(
  side: "source" | "reference",
  row: P1302PrimerTableRow,
  primer: MoleculeDocument["primers"][number] | undefined,
): void {
  if (primer === undefined) {
    throw new Error(`HVDRIVE-P1302 ${side} primer row is missing`);
  }
  const location = primerBindingFact(primer).location;
  const independentLocation = P1302_INDEPENDENT_PRIMER_BINDINGS[row.name]?.[side];
  if (independentLocation !== undefined) {
    requireDriveMatch(
      location === independentLocation,
      `HVDRIVE-P1302 ${side} ${row.name} parsed binding location differs from the independent observation`,
    );
  }
  const expectedLabel = expectedPrimerTableSpan(independentLocation ?? location);
  requireDriveMatch(
    row.bindingState === "stored",
    `Visible Primers table ${side} ${row.name} binding is not displayed as stored`,
  );
  requireDriveMatch(
    row.bindingHint === "stored",
    `Visible Primers table ${side} ${row.name} binding hint differs from stored`,
  );
  requireDriveMatch(
    row.bindingLabel === expectedLabel,
    `Visible Primers table ${side} ${row.name} binding span differs from its expected stored span`,
  );
  requireDriveMatch(
    row.bindingCellText === `${expectedLabel}stored`,
    `Visible Primers table ${side} ${row.name} binding cell does not display only its stored span`,
  );
}

function assertP1302VisiblePrimerTableRows(
  side: "source" | "reference",
  rows: readonly P1302PrimerTableRow[],
  primers: readonly MoleculeDocument["primers"][number][],
): void {
  requireDriveMatch(
    rows.length === 5,
    `Visible Primers table ${side} does not show the accepted five primer rows`,
  );
  requireDriveMatch(
    sameJson(
      rows.map((row) => row.name),
      [...P1302_PRIMER_ROW_ORDER],
    ),
    `Visible Primers table ${side} row order differs from the accepted stable order`,
  );
  requireDriveMatch(
    sameJson(
      primers.map((primer) => primer.name),
      [...P1302_PRIMER_ROW_ORDER],
    ),
    `Decoded ${side} primer order differs from the accepted stable order`,
  );
  for (const [index, row] of rows.entries()) {
    assertP1302VisiblePrimerRow(side, row, primers[index]);
  }
}

async function readDocumentPropertyFacts(page: Page): Promise<Record<string, unknown>> {
  return {
    description: await page.getByTestId("info-properties-description").inputValue(),
    comments: await page.getByTestId("info-properties-comments").inputValue(),
    author: await page.getByTestId("info-properties-author").inputValue(),
    organism: await page.getByTestId("info-properties-organism").inputValue(),
    host: await page.getByTestId("info-properties-host").inputValue(),
    strain: await page.getByTestId("info-properties-strain").inputValue(),
    sequenceClass: await page.getByTestId("info-properties-class").inputValue(),
    accession: await page.getByTestId("info-properties-accession").inputValue(),
    code: await page.getByTestId("info-properties-code").inputValue(),
    created: await page.getByTestId("info-properties-created").inputValue(),
    modified: await page.getByTestId("info-properties-modified").inputValue(),
    natural: await page.getByTestId("info-properties-natural").isChecked(),
  };
}

async function readSetOriginAncestry(
  page: Page,
  expectedRootLabel: string,
): Promise<HistoryAncestryView> {
  await ensureHistoryGraph(page);
  await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
  await expect(page.getByTestId("history-event")).toHaveCount(2);
  await expect(page.getByTestId("history-edge")).toHaveCount(1);
  await expect(page.getByTestId("history-edge-arrow")).toHaveCount(1);
  await expect(page.getByTestId("history-node-unresolved")).toHaveCount(0);
  const current = page.locator('[data-testid="history-event"][data-current="true"]');
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute("data-resolvable", "true");
  const nonCurrent = page.locator('[data-testid="history-event"][data-current="false"]');
  await expect(nonCurrent).toHaveCount(1);
  await expect(nonCurrent).toHaveAttribute("data-resolvable", "true");
  const currentId = await current.getAttribute("data-event-id");
  const parentId = await nonCurrent.getAttribute("data-event-id");
  if (currentId === null || parentId === null) {
    throw new Error("History event identity is missing");
  }
  const labels = await historyGraphEventLabels(page);
  requireDriveMatch(
    labels.size === 2 &&
      labels.get(currentId) === "setOrigin" &&
      labels.get(parentId) === expectedRootLabel,
    "Set-origin History ancestry differs from the decoded contract",
  );
  const edge = page.getByTestId("history-edge");
  await expect(edge).toHaveAttribute("data-parent-id", parentId);
  await expect(edge).toHaveAttribute("data-child-id", currentId);
  await expect(edge).toHaveAttribute("data-input-index", "0");
  return {
    eventIds: [parentId, currentId],
    currentEventId: currentId,
    edge: `${parentId}>${currentId}>0`,
    labels,
  };
}

async function assertSourceDocumentShape(
  page: Page,
  caseSpec: DriveFixtureCase,
  sourceDocument: MoleculeDocument,
): Promise<void> {
  await expect(page.getByTestId("info-document-molecule")).toHaveText("DNA (double-stranded)");
  await expect(page.getByTestId("info-document-topology")).toHaveText(caseSpec.expectedTopology);
  await expect(page.getByTestId("info-document-length")).toHaveText(
    `${String(caseSpec.expectedBp)} bp`,
  );
  await expect(page.getByTestId("info-document-features")).toHaveText(
    String(sourceDocument.features.length),
  );
  await expect(page.getByTestId("info-document-primers")).toHaveText(
    String(sourceDocument.primers.length),
  );
  await expect(page.getByTestId("info-document-history")).toHaveText(
    String(caseSpec.expectedEventCount),
  );
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
}

async function assertRecoveredInitialShape(page: Page, expectedRevision: number): Promise<void> {
  await expect(page.getByTestId("info-document-molecule")).toHaveText("DNA (double-stranded)");
  await expect(page.getByTestId("info-document-topology")).toHaveText("circular");
  await expect(page.getByTestId("info-document-length")).toHaveText("10550 bp");
  await expect(page.getByTestId("info-document-features")).toHaveText("26");
  await expect(page.getByTestId("info-document-primers")).toHaveText("5");
  await expect(page.getByTestId("info-document-history")).toHaveText("2");
  await expect(page.getByTestId("info-document-revision")).toHaveText(String(expectedRevision));
  await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
  await expect(
    page.getByText("Saved revision", { exact: true }).locator("xpath=following-sibling::dd[1]"),
  ).toHaveText("not saved");
}

async function assertRecoveredHistoryAfterEdit(
  page: Page,
  before: HistoryAncestryView,
  editedRevision: number,
): Promise<void> {
  await ensureHistoryGraph(page);
  await expect(page.getByTestId("history-event-count")).toContainText("3 recorded events");
  await expect(page.getByTestId("history-event")).toHaveCount(3);
  await expect(page.getByTestId("history-edge")).toHaveCount(2);
  const current = page.locator('[data-testid="history-event"][data-current="true"]');
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute("data-resolvable", "true");
  const currentId = await current.getAttribute("data-event-id");
  if (currentId === null) throw new Error("Edited History event identity is missing");
  requireDriveMatch(
    !before.eventIds.includes(currentId),
    "Edited recovered document reused a preceding event identity",
  );
  const labels = await historyGraphEventLabels(page);
  requireDriveMatch(
    labels.size === 3 && labels.get(currentId) === "Add feature Recovered acceptance marker",
    "Edited recovered current event label differs from the accepted edit",
  );
  for (const eventId of before.eventIds) {
    requireDriveMatch(
      labels.get(eventId) === before.labels.get(eventId),
      "Edited recovered document dropped or changed its preceding History prefix",
    );
  }
  await expect(current.getByTestId("history-revision")).toHaveText(
    `revision ${String(editedRevision)}`,
  );
  const edges = [...(await historyGraphEdges(page))].sort();
  requireDriveMatch(
    edges.includes(before.edge) && edges.includes(`${before.currentEventId}>${currentId}>0`),
    "Edited recovered History edges do not retain the prefix and append the edit",
  );
}

async function assertReferenceShape(
  page: Page,
  expectedRootLabel: string,
  expectedRevision: number,
): Promise<void> {
  await expect(page.getByTestId("info-document-molecule")).toHaveText("DNA (double-stranded)");
  await expect(page.getByTestId("info-document-topology")).toHaveText("circular");
  await expect(page.getByTestId("info-document-length")).toHaveText("10550 bp");
  await expect(page.getByTestId("info-document-features")).toHaveText("26");
  await expect(page.getByTestId("info-document-primers")).toHaveText("5");
  await expect(page.getByTestId("info-document-history")).toHaveText("2");
  await expect(page.getByTestId("info-document-revision")).toHaveText(String(expectedRevision));
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  await readSetOriginAncestry(page, expectedRootLabel);
}

interface P1302FirstProcessInput {
  readonly workspace: Workspace;
  readonly sourceCopy: string;
  readonly referenceCopy: string;
  readonly p1302Case: DriveFixtureCase;
  readonly sourceEvidence: P1302SourceEvidence;
  readonly referenceEvidence: P1302ReferenceEvidence;
  readonly sourceRootLabel: string;
  readonly referenceRootLabel: string;
  readonly expectedInitialRevision: number;
  readonly expectedEditedRevision: number;
  readonly assertHashes: () => void;
}

interface P1302ColdReopenInput {
  readonly workspace: Workspace;
  readonly sourceCopy: string;
  readonly referenceCopy: string;
  readonly p1302Case: DriveFixtureCase;
  readonly sourceEvidence: P1302SourceEvidence;
  readonly referenceEvidence: P1302ReferenceEvidence;
  readonly referenceRootLabel: string;
  readonly assertHashes: () => void;
}

async function runP1302FirstProcess(input: P1302FirstProcessInput): Promise<void> {
  const { page, app } = await launch(input.workspace);
  try {
    const tabs = page.getByTestId("document-tab");
    await openFile(page, app, input.sourceCopy);
    const sourceTabId = await tabDocumentIdAt(page, 0);
    await assertDriveDocumentInfo(page, input.p1302Case);
    await ensureHistoryGraph(page);
    await assertDriveGraphState(page, input.p1302Case, input.sourceEvidence.history);

    const event1Node = page.locator(
      `[data-testid="history-event"][data-event-id="${nativeEventId(1)}"]`,
    );
    await event1Node.getByTestId("history-label").click();
    await expect(event1Node).toHaveAttribute("aria-selected", "true");
    const sourceActions = page.getByTestId("history-event-actions");
    const openAncestor = sourceActions.getByTestId("history-open-ancestor");
    await expect(sourceActions.getByTestId("history-output-state-selector")).toHaveCount(0);
    const provenanceNotice = sourceActions.getByTestId("history-snapshot-provenance");
    await expect(provenanceNotice).toBeVisible();
    await expect(provenanceNotice).toContainText(
      "Methylation flags were inherited from the current document because this snapshot has no recorded flags of its own. The historical methylation flags are unknown.",
    );
    await expect(openAncestor).toBeEnabled();
    await captureState(app, page, {
      id: "p1302-snapshot-provenance",
      state:
        "Selected P1302 historical snapshot with inherited methylation provenance notice and enabled Open ancestor action",
      verify: async (candidate) => {
        await expectProvenanceActionsReadable(candidate);
      },
      observed: historyFacts,
    });
    await openAncestor.click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    const recoveredTabId = await tabDocumentIdAt(page, 1);
    requireDriveMatch(
      sourceTabId.length > 0 && recoveredTabId.length > 0 && recoveredTabId !== sourceTabId,
      "Recovered document identity is not a fresh non-empty identity",
    );
    await expect(tabs.nth(1).getByTestId("document-tab-dirty")).toHaveAttribute(
      "data-dirty",
      "true",
    );
    await assertRecoveredInitialShape(page, input.expectedInitialRevision);

    await page.getByTestId("document-close").click();
    const closeDialog = page.getByTestId("close-document-dialog");
    await expect(closeDialog).toBeVisible();
    await expect(closeDialog.getByTestId("close-document-dialog-recovery")).toHaveCount(0);
    await expect(closeDialog).toContainText("no saved file location");
    await expect(closeDialog.getByTestId("close-document-dialog-dont-save")).toBeVisible();
    await closeDialog.getByTestId("close-document-dialog-cancel").click();
    await expect(closeDialog).toHaveCount(0);
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");

    const recoveredAncestry = await readSetOriginAncestry(page, input.sourceRootLabel);
    const recoveredFeatureRows = await readFeatureStableTableRows(page);
    const recoveredQualifierCounts = await readFeatureQualifierCounts(page);
    const recoveredPrimerRows = await readPrimerTableRows(page);
    const recoveredPropertyFacts = await readDocumentPropertyFacts(page);

    await openFile(page, app, input.referenceCopy, 3);
    await expect(tabs).toHaveCount(3);
    await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
    const referenceTabId = await tabDocumentIdAt(page, 2);
    requireDriveMatch(
      referenceTabId.length > 0 &&
        referenceTabId !== sourceTabId &&
        referenceTabId !== recoveredTabId,
      "Reference tab identity is missing or reused another document identity",
    );
    await assertReferenceShape(
      page,
      input.referenceRootLabel,
      input.referenceEvidence.state1.document.revision,
    );
    const referenceFeatureRows = await readFeatureStableTableRows(page);
    requireDriveMatch(
      sameJson(referenceFeatureRows, recoveredFeatureRows),
      "Visible Features table stable fields differ between recovered and reference tabs",
    );
    const referenceQualifierCounts = await readFeatureQualifierCounts(page);
    const qualifierCountDiffs = recoveredQualifierCounts.flatMap((count, index) => {
      const referenceCount = referenceQualifierCounts[index];
      return referenceCount === undefined || count === referenceCount
        ? []
        : [{ source: count, reference: referenceCount }];
    });
    requireDriveMatch(
      recoveredQualifierCounts.length === 26 &&
        referenceQualifierCounts.length === 26 &&
        qualifierCountDiffs.length === 7 &&
        qualifierCountDiffs.every((entry) => entry.reference === entry.source + 1),
      "Visible Features table does not show 7 added-qualifier mismatch markers",
    );
    const referencePrimerRows = await readPrimerTableRows(page);
    // Visible Binding cells render only the stored bindingSite span via
    // formatSegment plus its "stored" hint; they do not expose Tm or the
    // alternate bindingSites list. These row checks are narrower display
    // evidence and never full primer fidelity: the two parsed binding metadata
    // discrepancies above remain a separate unresolved Partial gap.
    assertP1302VisiblePrimerTableRows(
      "source",
      recoveredPrimerRows,
      input.sourceEvidence.state1.document.primers,
    );
    assertP1302VisiblePrimerTableRows(
      "reference",
      referencePrimerRows,
      input.referenceEvidence.state1.document.primers,
    );
    const visibleBindingMismatchRows = recoveredPrimerRows.flatMap((row, index) => {
      const referenceRow = referencePrimerRows[index];
      return referenceRow === undefined || row.bindingCellText === referenceRow.bindingCellText
        ? []
        : [row.name];
    });
    requireDriveMatch(
      sameJson(visibleBindingMismatchRows, ["35S Seq Primer F"]),
      "Visible Primers table binding mismatch row differs from the accepted single-row marker",
    );
    const referencePropertyFacts = await readDocumentPropertyFacts(page);
    requireDriveMatch(
      sameJson(recoveredPropertyFacts, referencePropertyFacts),
      "Visible document notes/properties differ between recovered and reference tabs",
    );

    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    await addFeature(page, "Recovered acceptance marker");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    await expect(page.getByTestId("info-document-features")).toHaveText("27");
    await expect(page.getByTestId("info-document-revision")).toHaveText(
      String(input.expectedEditedRevision),
    );
    await expect(page.getByTestId("info-document-history")).toHaveText("3");
    await expect(tabs.nth(1).getByTestId("document-tab-dirty")).toHaveAttribute(
      "data-dirty",
      "true",
    );
    requireDriveMatch(
      (await tabDocumentIdAt(page, 1)) === recoveredTabId,
      "Editing the recovered document changed its independent document identity",
    );
    await openView(page, "Features");
    await expect(
      page
        .getByTestId("features-table")
        .getByTestId("features-table-row")
        .filter({ hasText: "Recovered acceptance marker" }),
    ).toHaveCount(1);
    await assertRecoveredHistoryAfterEdit(page, recoveredAncestry, input.expectedEditedRevision);
    input.assertHashes();

    await tabs.nth(0).click();
    await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
    await assertSourceDocumentShape(page, input.p1302Case, input.sourceEvidence.document);
    await ensureHistoryGraph(page);
    await expect(page.getByTestId("history-event-count")).toContainText(
      `${String(input.p1302Case.expectedEventCount)} recorded events`,
    );
    await expect(page.getByTestId("history-event")).toHaveCount(input.p1302Case.expectedEventCount);
    const sourceCurrent = page.locator('[data-testid="history-event"][data-current="true"]');
    await expect(sourceCurrent).toHaveCount(1);
    await expect(sourceCurrent).toHaveAttribute("data-event-id", nativeEventId(17));
    await expect(sourceCurrent.getByTestId("history-label")).toHaveText("insertFragments");

    await tabs.nth(2).click();
    await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
    await assertReferenceShape(
      page,
      input.referenceRootLabel,
      input.referenceEvidence.state1.document.revision,
    );
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("info-document-history")).toHaveText("3");
    await expect(page.getByTestId("info-document-features")).toHaveText("27");
    await expect(page.getByTestId("info-document-revision")).toHaveText(
      String(input.expectedEditedRevision),
    );
    input.assertHashes();
  } finally {
    await forceExit(app);
  }
}

async function runP1302ColdReopen(input: P1302ColdReopenInput): Promise<void> {
  const { page, app } = await launch(input.workspace);
  try {
    const tabs = page.getByTestId("document-tab");
    await openFile(page, app, input.sourceCopy);
    await expect(tabs).toHaveCount(1);
    await assertDriveDocumentInfo(page, input.p1302Case);
    await ensureHistoryGraph(page);
    await assertDriveGraphState(page, input.p1302Case, input.sourceEvidence.history);
    const sourceCurrent = page.locator('[data-testid="history-event"][data-current="true"]');
    await expect(sourceCurrent).toHaveAttribute("data-event-id", nativeEventId(17));
    await expect(sourceCurrent.getByTestId("history-label")).toHaveText("insertFragments");
    input.assertHashes();

    await openFile(page, app, input.referenceCopy, 2);
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await assertReferenceShape(
      page,
      input.referenceRootLabel,
      input.referenceEvidence.state1.document.revision,
    );
    await openView(page, "Features");
    await expect(page.getByTestId("features-table-row")).toHaveCount(26);
    await openView(page, "Primers");
    await expect(page.getByTestId("primers-table-row")).toHaveCount(5);
    input.assertHashes();
  } finally {
    await forceExit(app);
  }
}

interface P1302ReferenceScenario {
  readonly workspace: Workspace;
  readonly sourceCopy: string;
  readonly referenceCopy: string;
  readonly sourceFixture: NativeWaveFixture;
  readonly sourceEvidence: P1302SourceEvidence;
  readonly referenceEvidence: P1302ReferenceEvidence;
  readonly p1302Case: DriveFixtureCase;
  readonly sourceRootLabel: string;
  readonly referenceRootLabel: string;
  readonly expectedInitialRevision: number;
  readonly assertHashes: () => void;
}

function rootEventLabelOf(history: HistoryGraph, caseId: string): string {
  const rootEvent = history.events.find((event) => event.id === nativeEventId(0));
  if (rootEvent === undefined || rootEvent.operation.label.length === 0) {
    throw new Error(`${caseId} root event label is missing from the decoded History`);
  }
  return rootEvent.operation.label;
}

function prepareP1302ReferenceScenario(
  driveManifestPathInput: string,
  referenceManifestPathInput: string,
): P1302ReferenceScenario {
  const driveManifestPath = path.resolve(driveManifestPathInput);
  const referenceManifestPath = path.resolve(referenceManifestPathInput);
  if (!existsSync(driveManifestPath)) {
    throw new Error(`${NATIVE_DRIVE_MANIFEST_ENV} must point to an existing manifest`);
  }
  if (!existsSync(referenceManifestPath)) {
    throw new Error(`${NATIVE_P1302_REFERENCE_MANIFEST_ENV} must point to an existing manifest`);
  }
  const p1302Case = DRIVE_FIXTURE_CASES.find((candidate) => candidate.caseId === "HVDRIVE-P1302");
  if (p1302Case === undefined) throw new Error("HVDRIVE-P1302 drive case is missing");
  const sourceFixture = nativeWaveFixtureFromManifest(driveManifestPath, "HVDRIVE-P1302", {
    allowMissingHashEvidence: true,
  });
  const sourceEvidence = loadP1302SourceEvidence(sourceFixture);
  const referenceEvidence = loadP1302ReferenceEvidence(referenceManifestPath);
  const sourceState1 = sourceEvidence.state1.document;
  const referenceState1 = referenceEvidence.state1.document;
  verifyP1302MatchingDocumentFields(sourceState1, referenceState1);
  verifyP1302FeatureDifferences(sourceState1, referenceState1);
  verifyP1302PrimerDifferences(sourceState1, referenceState1);
  verifyP1302DocumentMetadataDifferences(sourceState1, referenceState1);
  const sourceRootLabel = rootEventLabelOf(sourceEvidence.history, "HVDRIVE-P1302");
  const referenceRootLabel = rootEventLabelOf(
    referenceEvidence.history,
    NATIVE_P1302_REFERENCE_CASE_ID,
  );
  const workspace = createWorkspace("opengene-hv03-p1302-reference-");
  const sourceCopy = path.join(workspace.root, "HVDRIVE-P1302-source-copy.dna");
  const referenceCopy = path.join(
    workspace.root,
    `${NATIVE_P1302_REFERENCE_CASE_ID}-reference-copy.dna`,
  );
  copyFileSync(sourceFixture.path, sourceCopy);
  copyFileSync(referenceEvidence.fixture.path, referenceCopy);
  const sourceCopyHash = sha256File(sourceCopy);
  const referenceCopyHash = sha256File(referenceCopy);
  expect(sourceCopyHash).toBe(sourceFixture.sha256);
  expect(referenceCopyHash).toBe(referenceEvidence.fixture.sha256);
  const assertHashes = (): void => {
    expect(sha256File(sourceFixture.path)).toBe(sourceFixture.sha256);
    expect(sha256File(sourceCopy)).toBe(sourceCopyHash);
    expect(sha256File(referenceEvidence.fixture.path)).toBe(referenceEvidence.fixture.sha256);
    expect(sha256File(referenceCopy)).toBe(referenceCopyHash);
  };
  assertHashes();
  return {
    workspace,
    sourceCopy,
    referenceCopy,
    sourceFixture,
    sourceEvidence,
    referenceEvidence,
    p1302Case,
    sourceRootLabel,
    referenceRootLabel,
    expectedInitialRevision: sourceEvidence.state1.document.revision,
    assertHashes,
  };
}

test("[HV03 drive HVDRIVE-P1302 reference] partial fidelity comparison, independent edit and cold reopen", async () => {
  const driveManifestPath = NATIVE_DRIVE_MANIFEST_PATH;
  const referenceManifestPath = NATIVE_P1302_REFERENCE_MANIFEST_PATH;
  if (
    driveManifestPath === undefined ||
    driveManifestPath.length === 0 ||
    referenceManifestPath === undefined ||
    referenceManifestPath.length === 0
  ) {
    test.skip(
      true,
      `P1302 reference acceptance only runs when ${NATIVE_DRIVE_MANIFEST_ENV} and ${NATIVE_P1302_REFERENCE_MANIFEST_ENV} name both private manifests.`,
    );
    return;
  }
  const scenario = prepareP1302ReferenceScenario(driveManifestPath, referenceManifestPath);
  if (CAPTURE_DIR !== undefined) {
    CAPTURE_FIXTURE = {
      identity: path.basename(scenario.sourceFixture.path),
      bytes: readFileSync(scenario.sourceFixture.path).byteLength,
      sha256: scenario.sourceFixture.sha256,
      disposableCopySha256: sha256File(scenario.sourceCopy),
    };
  }
  try {
    await runP1302FirstProcess({
      workspace: scenario.workspace,
      sourceCopy: scenario.sourceCopy,
      referenceCopy: scenario.referenceCopy,
      p1302Case: scenario.p1302Case,
      sourceEvidence: scenario.sourceEvidence,
      referenceEvidence: scenario.referenceEvidence,
      sourceRootLabel: scenario.sourceRootLabel,
      referenceRootLabel: scenario.referenceRootLabel,
      expectedInitialRevision: scenario.expectedInitialRevision,
      expectedEditedRevision: scenario.expectedInitialRevision + 1,
      assertHashes: scenario.assertHashes,
    });
    scenario.assertHashes();
    await runP1302ColdReopen({
      workspace: scenario.workspace,
      sourceCopy: scenario.sourceCopy,
      referenceCopy: scenario.referenceCopy,
      p1302Case: scenario.p1302Case,
      sourceEvidence: scenario.sourceEvidence,
      referenceEvidence: scenario.referenceEvidence,
      referenceRootLabel: scenario.referenceRootLabel,
      assertHashes: scenario.assertHashes,
    });
    scenario.assertHashes();
  } finally {
    removeWorkspace(scenario.workspace);
  }
  expect(sha256File(scenario.sourceFixture.path)).toBe(scenario.sourceFixture.sha256);
  expect(sha256File(scenario.referenceEvidence.fixture.path)).toBe(
    scenario.referenceEvidence.fixture.sha256,
  );
});

test("[Level B authorized local copy] native History .dna read, display, recovery and refusal", async () => {
  if (NATIVE_FIXTURE_PATH === undefined || NATIVE_FIXTURE_PATH.length === 0) {
    test.skip(
      true,
      `Level B authorized native History evidence only runs when ${NATIVE_HISTORY_FIXTURE_ENV} names an authorized local .dna copy (development run: /tmp/opencode/snapgene-test/gibson-golden-disposable.dna). No raw bytes or private source hash are committed; all Level A synthetic tests still run.`,
    );
    return;
  }
  const workspace = createWorkspace("opengene-hv03-acceptance-native-");
  const authorizedSource = path.resolve(NATIVE_FIXTURE_PATH);
  if (!existsSync(authorizedSource)) {
    throw new Error(
      `${NATIVE_HISTORY_FIXTURE_ENV} must point to an existing authorized local .dna copy`,
    );
  }
  const originalSourceHash = sha256File(authorizedSource);
  const disposableCopy = path.join(workspace.root, "authorized-native-copy.dna");
  copyFileSync(authorizedSource, disposableCopy);
  const originalCopyHash = sha256File(disposableCopy);
  if (CAPTURE_DIR !== undefined) {
    CAPTURE_FIXTURE = {
      identity: path.basename(authorizedSource),
      bytes: readFileSync(authorizedSource).byteLength,
      sha256: originalSourceHash,
      disposableCopySha256: originalCopyHash,
    };
  }
  try {
    expect(originalCopyHash).toBe(originalSourceHash);
    const first = await launch(workspace);
    try {
      await openFile(first.page, first.app, disposableCopy);
      await expect(first.page.getByTestId("status-message")).toContainText(
        "History loaded with limitations",
      );
      await expect(first.page.getByTestId("info-document-length")).toHaveText("5168 bp");
      await expect(first.page.getByTestId("info-document-history")).toHaveText("5");
      await expect(first.page.getByTestId("info-document-dirty")).toHaveText("saved");

      await openView(first.page, "History");
      await expect(first.page.getByTestId("history-no-graph")).toHaveCount(0);
      await ensureHistoryGraph(first.page);
      await expect(first.page.getByTestId("history-event-count")).toContainText(
        "5 recorded events",
      );
      await expect(first.page.getByTestId("history-event")).toHaveCount(5);
      const statusDetailsToggle = first.page.getByTestId("status-details-toggle");
      await expect(statusDetailsToggle).toBeVisible();
      await statusDetailsToggle.click();
      const statusDetails = first.page.getByTestId("status-details");
      await expect(statusDetails).toBeVisible();
      await expect(statusDetails).toContainText("History loaded with limitations");
      await expect(statusDetails).toContainText(
        "ancestor state revisions were derived from tree depth",
      );
      await first.page.keyboard.press("Escape");
      await expect(statusDetails).toHaveCount(0);
      await expect(statusDetailsToggle).toBeFocused();
      const labels = first.page.getByTestId("history-label");
      await expect(labels.filter({ hasText: "gibsonAssembly" })).toHaveCount(1);
      await expect(labels.filter({ hasText: "amplifyFragment" })).toHaveCount(2);
      await expect(labels.filter({ hasText: "pcDNA3.1" })).toHaveCount(1);
      await expect(labels.filter({ hasText: "EGFP" })).toHaveCount(1);
      await expect(
        first.page.locator(
          '[data-testid="history-event"][data-event-id="snapgene:native:event:4"]',
        ),
      ).toHaveAttribute("data-current", "true");
      await expect(
        first.page.getByTestId("history-product-map").locator(".veCircularView"),
      ).toBeVisible();

      // Recover one recorded historical PCR node into an independent dirty tab.
      const ancestorEvent = first.page.locator(
        '[data-testid="history-event"][data-event-id="snapgene:native:event:1"]',
      );
      await ancestorEvent.getByTestId("history-label").click();
      await expect(ancestorEvent).toHaveAttribute("aria-selected", "true");
      await captureState(first.app, first.page, {
        id: "native-5-event-graph",
        state:
          "Imported 5-event History graph with limitation status and the amplifyFragment event selected",
        verify: async (page) => {
          await expect(page.getByTestId("status-message")).toContainText(
            "History loaded with limitations",
          );
          await expect(page.getByTestId("history-event-count")).toContainText("5 recorded events");
          await expect(page.getByTestId("history-event")).toHaveCount(5);
          const selected = page.locator(
            '[data-testid="history-event"][data-event-id="snapgene:native:event:1"]',
          );
          await expect(selected).toHaveAttribute("aria-selected", "true");
          await expect(
            selected.getByTestId("history-label").filter({ hasText: "amplifyFragment" }),
          ).toHaveCount(1);
        },
        observed: historyFacts,
      });
      const actions = first.page.getByTestId("history-event-actions");
      const openAncestor = actions.getByTestId("history-open-ancestor");
      await expect(openAncestor).toBeEnabled();
      await openAncestor.click();
      await expect(first.page.getByTestId("document-tab")).toHaveCount(2);
      const tabs = first.page.getByTestId("document-tab");
      await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
      await expect(tabs.nth(1).getByTestId("document-tab-dirty")).toHaveAttribute(
        "data-dirty",
        "true",
      );
      await expect(first.page.getByTestId("info-document-length")).toHaveText("4673 bp");
      await expect(first.page.getByTestId("info-document-history")).toHaveText("2");
      await expect(first.page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
      await ensureHistoryGraph(first.page);
      await expect(first.page.getByTestId("history-event-count")).toContainText(
        "2 recorded events",
      );
      await expect(
        first.page.getByTestId("history-label").filter({ hasText: "amplifyFragment" }),
      ).toHaveCount(1);
      await expect(
        first.page.getByTestId("history-label").filter({ hasText: "gibsonAssembly" }),
      ).toHaveCount(0);
      expect(sha256File(authorizedSource)).toBe(originalSourceHash);
      expect(sha256File(disposableCopy)).toBe(originalCopyHash);
      await captureState(first.app, first.page, {
        id: "native-recovered-ancestor",
        state: "Independent recovered ancestor tab with 2 recorded events and unsaved changes",
        verify: async (page) => {
          await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
          await expect(page.getByTestId("info-document-length")).toHaveText("4673 bp");
          await expect(page.getByTestId("info-document-history")).toHaveText("2");
          await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
          const tab = page.locator('[data-testid="document-tab"][aria-selected="true"]');
          await expect(tab.getByTestId("document-tab-dirty")).toHaveAttribute("data-dirty", "true");
          await expect(
            page.getByTestId("history-label").filter({ hasText: "gibsonAssembly" }),
          ).toHaveCount(0);
        },
        observed: historyFacts,
      });

      // Edit the recovered native ancestor only; saved bytes stay untouched.
      await addFeature(first.page, "Native recovered acceptance edit");
      await expect(first.page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
      await openView(first.page, "Features");
      const featureRows = first.page
        .getByTestId("features-table")
        .getByTestId("features-table-row");
      await expect(featureRows.filter({ hasText: "Native recovered acceptance edit" })).toHaveCount(
        1,
      );
      expect(sha256File(authorizedSource)).toBe(originalSourceHash);
      expect(sha256File(disposableCopy)).toBe(originalCopyHash);

      const refusedTarget = path.join(workspace.root, "recovered-native-copy.dna");
      await setSeamPath(first.app, "setNextSavePath", refusedTarget);
      await first.page.keyboard.press("Control+s");
      await expect(first.page.getByTestId("status-message")).toContainText(
        "The save was rejected and no bytes were written",
      );
      await expect(first.page.getByTestId("status-message")).toContainText(
        "SnapGene .dna saving does not yet support History schema v2",
      );
      expect(existsSync(refusedTarget)).toBe(false);
      await expect(first.page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
      expect(sha256File(authorizedSource)).toBe(originalSourceHash);
      expect(sha256File(disposableCopy)).toBe(originalCopyHash);
      await captureState(first.app, first.page, {
        id: "native-save-refusal",
        state: "Save refusal with unsaved changes protection on the recovered ancestor",
        verify: async (page) => {
          await expect(page.getByTestId("status-message")).toContainText(
            "The save was rejected and no bytes were written",
          );
          await expect(page.getByTestId("status-message")).toContainText(
            "SnapGene .dna saving does not yet support History schema v2",
          );
          await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
          const tab = page.locator('[data-testid="document-tab"][aria-selected="true"]');
          await expect(tab.getByTestId("document-tab-dirty")).toHaveAttribute("data-dirty", "true");
          expect(existsSync(refusedTarget)).toBe(false);
        },
        observed: async (page) => ({
          ...(await historyFacts(page)),
          refusedTargetExists: existsSync(refusedTarget),
          sourceBytesUnchanged: sha256File(authorizedSource) === originalSourceHash,
          disposableCopyBytesUnchanged: sha256File(disposableCopy) === originalCopyHash,
          editedFeatureRows: await page
            .getByTestId("features-table")
            .getByTestId("features-table-row")
            .filter({ hasText: "Native recovered acceptance edit" })
            .count(),
        }),
      });

      // The source document tab remains the recorded current product.
      await tabs.nth(0).click();
      await expect(first.page.getByTestId("info-document-length")).toHaveText("5168 bp");
      await expect(first.page.getByTestId("info-document-history")).toHaveText("5");
      await expect(first.page.getByTestId("info-document-dirty")).toHaveText("saved");
      await ensureHistoryGraph(first.page);
      await expect(first.page.getByTestId("history-event-count")).toContainText(
        "5 recorded events",
      );
      await expect(
        first.page.getByTestId("history-label").filter({ hasText: "gibsonAssembly" }),
      ).toHaveCount(1);
      await expect(
        first.page.getByTestId("history-label").filter({ hasText: "amplifyFragment" }),
      ).toHaveCount(2);
      expect(sha256File(authorizedSource)).toBe(originalSourceHash);
      expect(sha256File(disposableCopy)).toBe(originalCopyHash);
    } finally {
      await forceExit(first.app);
    }

    // Reopen the untouched disposable bytes in a fresh process.
    const second = await launch(workspace);
    try {
      await openFile(second.page, second.app, disposableCopy);
      await expect(second.page.getByTestId("status-message")).toContainText(
        "History loaded with limitations",
      );
      await expect(second.page.getByTestId("info-document-length")).toHaveText("5168 bp");
      await expect(second.page.getByTestId("info-document-history")).toHaveText("5");
      await expect(second.page.getByTestId("info-document-dirty")).toHaveText("saved");
      await openView(second.page, "History");
      await expect(second.page.getByTestId("history-no-graph")).toHaveCount(0);
      await ensureHistoryGraph(second.page);
      await expect(second.page.getByTestId("history-event-count")).toContainText(
        "5 recorded events",
      );
      await expect(second.page.getByTestId("history-event")).toHaveCount(5);
      expect(sha256File(authorizedSource)).toBe(originalSourceHash);
      expect(sha256File(disposableCopy)).toBe(originalCopyHash);
    } finally {
      await forceExit(second.app);
    }
  } finally {
    removeWorkspace(workspace);
  }
});

test("[Level A synthetic] explicit multi-output selection recovers the chosen snapshot", async () => {
  const workspace = createWorkspace("opengene-hv03-acceptance-multi-");
  const project = path.join(workspace.root, "level-a-multi-output.sdna");
  const fixture = writeLevelAMultiOutputProject(project);
  const originalHash = sha256File(project);
  try {
    const { app, page } = await launch(workspace);
    try {
      await openFile(page, app, project);
      await expect(page.getByTestId("info-document-name")).toHaveText("Level A product");
      await expect(page.getByTestId("info-document-length")).toHaveText("240 bp");
      await expect(page.getByTestId("info-document-history")).toHaveText("3");
      await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");

      await ensureHistoryGraph(page);
      await expect(page.getByTestId("history-event-count")).toContainText("3 recorded events");
      await expectHistoryLabels(page, [
        "Initial construct",
        "Shared output operation",
        "Product assembly",
      ]);

      const multiEvent = page
        .getByTestId("history-event")
        .filter({ hasText: "Shared output operation" });
      await multiEvent.getByTestId("history-label").click();
      await expect(multiEvent).toHaveAttribute("aria-selected", "true");
      const actions = page.getByTestId("history-event-actions");
      const selector = actions.getByTestId("history-output-state-selector");
      await expect(selector).toBeVisible();
      await expect(selector).toHaveValue("");
      await expect(selector.locator(`option[data-state-id="${fixture.alphaStateId}"]`)).toHaveCount(
        1,
      );
      await expect(selector.locator(`option[data-state-id="${fixture.betaStateId}"]`)).toHaveCount(
        1,
      );
      const alphaLabel = await selector
        .locator(`option[data-state-id="${fixture.alphaStateId}"]`)
        .textContent();
      const betaLabel = await selector
        .locator(`option[data-state-id="${fixture.betaStateId}"]`)
        .textContent();
      expect(alphaLabel).not.toBe(betaLabel);

      const openAncestor = actions.getByTestId("history-open-ancestor");
      await expect(openAncestor).toBeDisabled();
      await selector.selectOption(fixture.betaStateId);
      await expect(selector).toHaveValue(fixture.betaStateId);
      await expect(openAncestor).toBeEnabled();
      await openAncestor.click();

      await expect(page.getByTestId("document-tab")).toHaveCount(2);
      const tabs = page.getByTestId("document-tab");
      await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
      await expect(tabs.nth(1).getByTestId("document-tab-dirty")).toHaveAttribute(
        "data-dirty",
        "true",
      );
      await expect(page.getByTestId("info-document-name")).toHaveText("Shared output");
      await expect(page.getByTestId("info-document-length")).toHaveText("240 bp");
      await expect(page.getByTestId("info-document-history")).toHaveText("2");
      await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");

      // The two outputs share name, sequence and revision; only the chosen
      // state's recorded feature distinguishes the recovered snapshot.
      await openView(page, "Features");
      const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
      await expect(featureRows.filter({ hasText: "Beta output marker" })).toHaveCount(1);
      await expect(featureRows.filter({ hasText: "Alpha output marker" })).toHaveCount(0);
      await expect(featureRows.filter({ hasText: "Product output marker" })).toHaveCount(0);

      await ensureHistoryGraph(page);
      await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
      await expectHistoryLabels(
        page,
        ["Initial construct", "Shared output operation"],
        ["Product assembly"],
      );
      expect(sha256File(project)).toBe(originalHash);

      await tabs.nth(0).click();
      await expect(page.getByTestId("info-document-name")).toHaveText("Level A product");
      await expect(page.getByTestId("info-document-history")).toHaveText("3");
      await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
      await openView(page, "Features");
      await expect(featureRows.filter({ hasText: "Product output marker" })).toHaveCount(1);
      await expect(featureRows.filter({ hasText: "Beta output marker" })).toHaveCount(0);
      expect(sha256File(project)).toBe(originalHash);
    } finally {
      await forceExit(app);
    }
  } finally {
    removeWorkspace(workspace);
  }
});
