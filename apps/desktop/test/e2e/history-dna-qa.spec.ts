/**
 * Independent History / presentation acceptance for the Lane D/E wave.
 *
 * The suite drives the real Electron application, the real core authority and
 * the pinned OVE static previews. It is intentionally independent of the lane
 * tests: it opens its own fixtures, writes captures outside the repository and
 * asserts only user-observable behavior. No production code or lane test file
 * is changed by this spec.
 *
 * References: docs/plans/history-dna-parity.md (Visual evidence) and
 * docs/qa/hv/next-wave-acceptance.md. The official HV-R01/R04/R05/R06 images
 * are review references; no native SnapGene 8.x/9.x run or Level 2 claim is
 * made here. The current base implements the HV07 layout prototype and the v1
 * table/text, Copy History and Export History surfaces. Viewer pan/zoom/fit,
 * the History Actions hide/show state and the History print surface arrive with
 * Lane D/E and host integration, so the specific tests below are expected red
 * on the base commit until those surfaces exist.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

import { createProjectFile, writeProjectFile } from "../../../../packages/formats/src/project";
import {
  DEEP_PRODUCT_NAME,
  writeDeepHistoryFixture,
  writeMultiParentHistoryFixture,
} from "../fixtures/history-prototype";
import { forceExit } from "./force-exit";

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "history-dna-qa-e2e";
const CAPTURE_DIR =
  process.env.SLAPGENE_QA_CAPTURE_DIR ?? path.join("/tmp/opencode", "history-dna-qa");
const CAPTURE_MANIFEST = path.join(CAPTURE_DIR, "captures.json");
const CAPTURE_LABEL = process.env.SLAPGENE_QA_LABEL ?? "local";
const CAPTURE_BASE_SHA =
  process.env.SLAPGENE_QA_BASE_SHA ?? "25369e33564c253087f439f73e73d12fbcd5eed3"; // pragma: allowlist secret (Git commit SHA for capture provenance)
const FIXTURE_TIME = "2026-12-21T12:00:00.000Z" as Timestamp;

const THEMES = ["light", "dark"] as const;
const VIEWPORTS = [
  { label: "960x640", width: 960, height: 640 },
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1440x900", width: 1440, height: 900 },
  { label: "1920x1080", width: 1920, height: 1080 },
] as const;

const SHARED_DOCUMENT_ID = "doc-hv-qa-shared-ancestor";
const SHARED_EVENTS = {
  root: "qa-root",
  ancestor: "qa-ancestor",
  selected: "qa-selected",
  independent: "qa-independent",
  product: "qa-product",
} as const;
const SHARED_LABELS = {
  root: "Shared vector root",
  ancestor: "Exclusive ancestor insert",
  selected: "Selected branch edit",
  independent: "Independent branch edit",
  product: "Shared product",
} as const;

/**
 * Independent expected History text for the two-parent fixture. This is
 * derived from the fixture's recorded child order and parameters, not from the
 * renderer's formatter.
 */
const EXPECTED_MULTI_PARENT_TEXT = [
  "1 Initial construct 240 bp",
  "  source: annotated_circular fixture",
  "  primer: Fwd primer (20 nt)",
  "  primer.sequence: ACAGGAAACGCTTCGCTCGC",
  "  primer: Rev primer (20 nt)",
  "  primer.sequence: CCCAGAAAGGTTGCGTCTTA",
  "  1.1 Amplify insert 240 bp",
  "    operation.at.end: 120",
  "    operation.at.kind: caret",
  "    operation.at.start: 120",
  "    operation.kind: insert",
  "    operation.residues: ACGT",
  "    1.1.1 Insert fragments 240 bp",
  "      snapgene.manipulation.action: insert fragments",
  "      snapgene.manipulation.fragment_names: Backbone vector, Amplified insert, Second input",
  "      snapgene.manipulation.overlap: 20",
  "      parent: 1.2 Change methylation",
  "  1.2 Change methylation 240 bp",
  "    snapgene.manipulation.action: change methylation",
].join("\n");

/**
 * Independent expected text for the shared-ancestor fixture. Hiding the
 * selected branch hides its exclusive ancestor while retaining the shared root
 * needed by the independent branch and keeping the product's recorded hidden
 * parent edge explicit without rendering the hidden operation.
 */
const EXPECTED_SHARED_FULL_TEXT = [
  "1 Shared vector root 240 bp",
  "  source: annotated_circular fixture",
  "  primer: Fwd primer (20 nt)",
  "  primer.sequence: ACAGGAAACGCTTCGCTCGC",
  "  primer: Rev primer (20 nt)",
  "  primer.sequence: CCCAGAAAGGTTGCGTCTTA",
  "  1.1 Exclusive ancestor insert 240 bp",
  "    operation.at.end: 120",
  "    operation.at.kind: caret",
  "    operation.at.start: 120",
  "    operation.kind: insert",
  "    operation.residues: ACGT",
  "    1.1.1 Selected branch edit 240 bp",
  "      snapgene.manipulation.action: change methylation",
  "      primer: Fwd primer (20 nt)",
  "      primer.sequence: ACAGGAAACGCTTCGCTCGC",
  "      primer: Rev primer (20 nt)",
  "      primer.sequence: CCCAGAAAGGTTGCGTCTTA",
  "      1.1.1.1 Shared product 240 bp",
  "        snapgene.manipulation.action: insert fragments",
  "        snapgene.manipulation.fragment_names: Selected branch edit, Independent branch edit",
  "        snapgene.manipulation.overlap: 20",
  "        parent: 1.2 Independent branch edit",
  "  1.2 Independent branch edit 240 bp",
  "    operation.at.end: 40",
  "    operation.at.kind: caret",
  "    operation.at.start: 40",
  "    operation.kind: insert",
  "    operation.residues: GCTA",
].join("\n");

const EXPECTED_SHARED_HIDDEN_SELECTED_TEXT = [
  "1 Shared vector root 240 bp",
  "  source: annotated_circular fixture",
  "  primer: Fwd primer (20 nt)",
  "  primer.sequence: ACAGGAAACGCTTCGCTCGC",
  "  primer: Rev primer (20 nt)",
  "  primer.sequence: CCCAGAAAGGTTGCGTCTTA",
  "  1.1 Independent branch edit 240 bp",
  "    operation.at.end: 40",
  "    operation.at.kind: caret",
  "    operation.at.start: 40",
  "    operation.kind: insert",
  "    operation.residues: GCTA",
  "    1.1.1 Shared product 240 bp",
  "      snapgene.manipulation.action: insert fragments",
  "      snapgene.manipulation.fragment_names: Selected branch edit, Independent branch edit",
  "      snapgene.manipulation.overlap: 20",
  "      parent: qa-selected (hidden)",
].join("\n");

const EXPECTED_SHARED_HIDDEN_INDEPENDENT_TEXT = [
  "1 Shared vector root 240 bp",
  "  source: annotated_circular fixture",
  "  primer: Fwd primer (20 nt)",
  "  primer.sequence: ACAGGAAACGCTTCGCTCGC",
  "  primer: Rev primer (20 nt)",
  "  primer.sequence: CCCAGAAAGGTTGCGTCTTA",
  "  1.1 Exclusive ancestor insert 240 bp",
  "    operation.at.end: 120",
  "    operation.at.kind: caret",
  "    operation.at.start: 120",
  "    operation.kind: insert",
  "    operation.residues: ACGT",
  "    1.1.1 Selected branch edit 240 bp",
  "      snapgene.manipulation.action: change methylation",
  "      primer: Fwd primer (20 nt)",
  "      primer.sequence: ACAGGAAACGCTTCGCTCGC",
  "      primer: Rev primer (20 nt)",
  "      primer.sequence: CCCAGAAAGGTTGCGTCTTA",
  "      1.1.1.1 Shared product 240 bp",
  "        snapgene.manipulation.action: insert fragments",
  "        snapgene.manipulation.fragment_names: Selected branch edit, Independent branch edit",
  "        snapgene.manipulation.overlap: 20",
  "        parent: qa-independent (hidden)",
].join("\n");

function extractPdfText(pdfPath: string): string | null {
  try {
    return execFileSync("pdftotext", [pdfPath, "-"], {
      encoding: "utf8",
      timeout: 15_000,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly multiParent: string;
  readonly multiParentSha256: string;
  readonly deep: string;
  readonly deepSha256: string;
  readonly sharedAncestor: string;
  readonly sharedAncestorSha256: string;
}

interface CaptureRecord {
  readonly id: string;
  readonly reference: "HV-R01" | "HV-R04" | "HV-R05" | "HV-R06";
  readonly state: string;
  readonly label: string;
  readonly theme: "light" | "dark";
  readonly viewport: { readonly width: number; readonly height: number };
  readonly fixture: string;
  readonly fixtureSha256: string;
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly capturedAt: string;
}

function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

function fixtureDocument(relative: string): MoleculeDocument {
  return JSON.parse(
    readFileSync(path.resolve(__dirname, "../../../../", relative), "utf8"),
  ) as MoleculeDocument;
}

function snapshotState(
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

function occurrence(occurrenceId: string, state: HistoryState): HistoryEvent["inputs"][number] {
  return {
    occurrenceId,
    stateId: state.stateId,
    sourceId: state.sourceId,
    revision: state.revision,
    role: null,
    contribution: null,
  };
}

function fixtureEvent(input: {
  readonly id: string;
  readonly branchId: string;
  readonly parents: readonly string[];
  readonly children: readonly string[];
  readonly label: string;
  readonly author: string;
  readonly parameters: HistoryEvent["operation"]["parameters"];
  readonly execution: HistoryEvent["operation"]["execution"];
  readonly revision: number;
  readonly inputs?: readonly HistoryEvent["inputs"][number][];
  readonly output: HistoryState;
}): HistoryEvent {
  return {
    id: input.id,
    branchId: input.branchId,
    parents: input.parents,
    children: input.children,
    operation: {
      operationId: `${input.id}-operation`,
      label: input.label,
      parameters: input.parameters,
      execution: input.execution,
    },
    author: input.author,
    timestamp: FIXTURE_TIME,
    revision: input.revision,
    inputs: input.inputs ?? [],
    outputStateIds: [input.output.stateId],
    legacyBlocks: [],
  };
}

function variant(
  base: MoleculeDocument,
  revision: number,
  name: string,
  topology: MoleculeDocument["topology"],
  documentId = SHARED_DOCUMENT_ID,
): MoleculeDocument {
  return {
    ...base,
    documentId,
    revision,
    name,
    topology,
  };
}

/**
 * A graph with a shared root, an exclusive ancestor chain, a selected leaf and
 * an independent branch converging on the current product. Hiding the selected
 * operation plus its ancestors must hide the exclusive chain while keeping the
 * shared root needed by the independent branch and the product intact.
 */
function writeSharedAncestorHistoryFixture(target: string): void {
  const circular = fixtureDocument("packages/core/test/fixtures/annotated-circular.document.json");
  const linear = fixtureDocument("packages/core/test/fixtures/annotated-linear.document.json");
  const rootDocument = variant(circular, 0, SHARED_LABELS.root, "circular");
  const ancestorDocument = variant(linear, 1, SHARED_LABELS.ancestor, "linear");
  const selectedDocument = variant(circular, 2, SHARED_LABELS.selected, "circular");
  const independentDocument = variant(linear, 3, SHARED_LABELS.independent, "linear");
  const productDocument = variant(circular, 4, SHARED_LABELS.product, "circular");
  const rootState = snapshotState("qa-root-state", "qa-source-root", rootDocument);
  const ancestorState = snapshotState("qa-ancestor-state", "qa-source-ancestor", ancestorDocument);
  const selectedState = snapshotState("qa-selected-state", "qa-source-selected", selectedDocument);
  const independentState = snapshotState(
    "qa-independent-state",
    "qa-source-independent",
    independentDocument,
  );
  const productState = snapshotState("qa-product-state", "qa-source-product", productDocument);
  const insert = {
    kind: "insert" as const,
    at: { kind: "caret" as const, start: 120, end: 120 },
    residues: "ACGT",
  };
  const independentInsert = {
    kind: "insert" as const,
    at: { kind: "caret" as const, start: 40, end: 40 },
    residues: "GCTA",
  };

  const events: HistoryEvent[] = [
    fixtureEvent({
      id: SHARED_EVENTS.root,
      branchId: "qa-main",
      parents: [],
      children: [SHARED_EVENTS.ancestor, SHARED_EVENTS.independent],
      label: SHARED_LABELS.root,
      author: "Ada Lovelace",
      parameters: { source: "annotated_circular fixture" },
      execution: { kind: "root" },
      revision: 0,
      output: rootState,
    }),
    fixtureEvent({
      id: SHARED_EVENTS.ancestor,
      branchId: "qa-main",
      parents: [SHARED_EVENTS.root],
      children: [SHARED_EVENTS.selected],
      label: SHARED_LABELS.ancestor,
      author: "Ada Lovelace",
      parameters: { operation: insert },
      execution: { kind: "mutation", operation: insert },
      revision: 1,
      inputs: [occurrence("qa-occ-ancestor", rootState)],
      output: ancestorState,
    }),
    fixtureEvent({
      id: SHARED_EVENTS.selected,
      branchId: "qa-main",
      parents: [SHARED_EVENTS.ancestor],
      children: [SHARED_EVENTS.product],
      label: SHARED_LABELS.selected,
      author: "Grace Hopper",
      parameters: { snapgene: { manipulation: { action: "change methylation" } } },
      execution: { kind: "unavailable", reason: null },
      revision: 2,
      inputs: [occurrence("qa-occ-selected", ancestorState)],
      output: selectedState,
    }),
    fixtureEvent({
      id: SHARED_EVENTS.independent,
      branchId: "qa-main",
      parents: [SHARED_EVENTS.root],
      children: [SHARED_EVENTS.product],
      label: SHARED_LABELS.independent,
      author: "Ada Lovelace",
      parameters: { operation: independentInsert },
      execution: { kind: "mutation", operation: independentInsert },
      revision: 3,
      inputs: [occurrence("qa-occ-independent", rootState)],
      output: independentState,
    }),
    fixtureEvent({
      id: SHARED_EVENTS.product,
      branchId: "qa-main",
      parents: [SHARED_EVENTS.selected, SHARED_EVENTS.independent],
      children: [],
      label: SHARED_LABELS.product,
      author: "SlapGene Core",
      parameters: {
        snapgene: {
          manipulation: {
            action: "insert fragments",
            fragment_names: [SHARED_LABELS.selected, SHARED_LABELS.independent],
            overlap: 20,
          },
        },
      },
      execution: { kind: "unavailable", reason: null },
      revision: 4,
      inputs: [
        occurrence("qa-occ-product-selected", selectedState),
        occurrence("qa-occ-product-independent", independentState),
      ],
      output: productState,
    }),
  ];

  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: SHARED_DOCUMENT_ID,
    states: [rootState, ancestorState, selectedState, independentState, productState],
    events,
    branches: [
      {
        id: "qa-main",
        name: "main",
        headEventId: SHARED_EVENTS.product,
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "qa-main",
    currentEventId: SHARED_EVENTS.product,
    currentStateId: productState.stateId,
  };

  const clock = { now: () => FIXTURE_TIME };
  const created = createProjectFile(
    {
      projectId: "qa-shared-ancestor-prototype",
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
}

function writeThemeSettings(userDataDir: string, theme: "light" | "dark"): void {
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
            appearance: theme,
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

function createWorkspace(theme: "light" | "dark"): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-history-dna-qa-"));
  const userDataDir = path.join(root, "user-data");
  writeThemeSettings(userDataDir, theme);
  const multiParent = path.join(root, "two-parent-history.sdna");
  const deep = path.join(root, "deep-chain-history.sdna");
  const sharedAncestor = path.join(root, "shared-ancestor-history.sdna");
  writeMultiParentHistoryFixture(multiParent);
  writeDeepHistoryFixture(deep);
  writeSharedAncestorHistoryFixture(sharedAncestor);
  return {
    root,
    userDataDir,
    multiParent,
    multiParentSha256: sha256File(multiParent),
    deep,
    deepSha256: sha256File(deep),
    sharedAncestor,
    sharedAncestorSha256: sha256File(sharedAncestor),
  };
}

function launchEnvironment(workspace: Workspace, theme: "light" | "dark"): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = `${BUILD_ID}-${theme}`;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  return environment;
}

async function launch(
  workspace: Workspace,
  theme: "light" | "dark",
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace, theme),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function resizeWindow(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await page.bringToFront();
  // The Linux window frame can clamp the maximum content viewport by one CSS
  // pixel in each dimension even when Xvfb is larger than the requested size.
  await expect
    .poll(async () =>
      page.evaluate(
        ({ expectedWidth, expectedHeight }) =>
          Math.abs(window.innerWidth - expectedWidth) <= 1 &&
          Math.abs(window.innerHeight - expectedHeight) <= 1,
        { expectedWidth: width, expectedHeight: height },
      ),
    )
    .toBe(true);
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

async function clickSequenceResidue(page: Page, offset = 40): Promise<void> {
  await openView(page, "Sequence");
  const row = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await row.boundingBox();
  if (box === null) throw new Error("sequence row has no box");
  await page.mouse.click(box.x + Math.min(offset, box.width - 4), box.y + box.height / 2);
}

async function activateDocument(page: Page, name: string): Promise<void> {
  const tab = page.getByTestId("document-tab").filter({ hasText: name });
  await expect(tab).toHaveCount(1);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

function pane(page: Page, id: "primary" | "secondary"): Locator {
  return page.locator(`[data-testid="workspace-pane"][data-pane-id="${id}"]`);
}

async function selectAndHideHistoryEvent(target: Page | Locator, eventId: string): Promise<void> {
  const event = target.locator(`[data-testid="history-event"][data-event-id="${eventId}"]`);
  await expect(event).toBeVisible();
  await event.getByTestId("history-label").click();
  await expect(event).toHaveAttribute("aria-selected", "true");
  await target.getByRole("button", { name: /History Actions/i }).click();
  const menu = target.getByTestId("history-actions");
  await expect(menu).toBeVisible();
  await menu
    .getByRole("menuitem", { name: "Hide Selected Operation Plus Ancestors", exact: true })
    .click();
}

async function showEntireHistoryIn(target: Page | Locator): Promise<void> {
  await target.getByRole("button", { name: /History Actions/i }).click();
  const menu = target.getByTestId("history-actions");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Show Entire History", exact: true }).click();
}

async function menuCopyHistory(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Edit menu" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Copy History", exact: true }).click();
}

async function menuExportHistory(
  page: Page,
  app: ElectronApplication,
  target: string,
): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  const menu = page.getByRole("menu", { name: "File menu" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Export History…", exact: true }).click();
}

async function infoText(page: Page, testId: string): Promise<string> {
  const locator = page.getByTestId(testId);
  if ((await locator.count()) === 0) return "absent";
  return (await locator.first().textContent())?.trim() ?? "";
}

async function ensureGraph(page: Page): Promise<void> {
  const toggle = page.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("history-graph")).toBeVisible();
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  });
}

async function capture(
  page: Page,
  input: {
    readonly id: string;
    readonly reference: CaptureRecord["reference"];
    readonly state: string;
    readonly theme: "light" | "dark";
    readonly fixture: string;
    readonly fixtureSha256: string;
  },
): Promise<void> {
  await settle(page);
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  mkdirSync(CAPTURE_DIR, { recursive: true });
  const file = `${input.id}-${input.theme}-${String(viewport.width)}x${String(viewport.height)}.png`;
  const target = path.join(CAPTURE_DIR, file);
  await page.screenshot({ path: target });
  const existing = existsSync(CAPTURE_MANIFEST)
    ? ((
        JSON.parse(readFileSync(CAPTURE_MANIFEST, "utf8")) as {
          readonly captures?: readonly CaptureRecord[];
        }
      ).captures ?? [])
    : [];
  const record: CaptureRecord = {
    id: input.id,
    reference: input.reference,
    state: input.state,
    label: CAPTURE_LABEL,
    theme: input.theme,
    viewport,
    fixture: input.fixture,
    fixtureSha256: input.fixtureSha256,
    file: target,
    bytes: readFileSync(target).byteLength,
    sha256: sha256File(target),
    capturedAt: new Date().toISOString(),
  };
  const records = [...existing.filter((entry) => entry.file !== target), record].sort(
    (left, right) => left.file.localeCompare(right.file),
  );
  writeFileSync(
    CAPTURE_MANIFEST,
    `${JSON.stringify(
      {
        slice: "history-dna-parity Lane D/E independent QA",
        base: CAPTURE_BASE_SHA,
        label: CAPTURE_LABEL,
        captures: records,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface ViewportLayoutFacts {
  readonly body: Box & {
    readonly scrollHeight: number;
    readonly clientHeight: number;
    readonly scrollWidth: number;
    readonly clientWidth: number;
  };
  readonly graph: Box;
  readonly events: readonly { readonly id: string; readonly box: Box }[];
  readonly productMapWidth: number;
}

async function layoutFacts(page: Page): Promise<ViewportLayoutFacts> {
  return page.evaluate(() => {
    const asBox = (rect: DOMRect): Box => ({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    });
    const body = document.querySelector(".view-panel__body");
    const graph = document.querySelector('[data-testid="history-graph"]');
    const productCanvas = document.querySelector(
      '[data-testid="history-product-map"] .static-map-preview__canvas, [data-testid="history-product-map"] canvas',
    );
    if (!(body instanceof HTMLElement) || !(graph instanceof HTMLElement)) {
      throw new Error("History graph or view panel body is missing");
    }
    if (!(productCanvas instanceof Element)) {
      throw new Error("History product map canvas is missing");
    }
    return {
      body: {
        ...asBox(body.getBoundingClientRect()),
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
        scrollWidth: body.scrollWidth,
        clientWidth: body.clientWidth,
      },
      graph: asBox(graph.getBoundingClientRect()),
      events: [...document.querySelectorAll('[data-testid="history-event"]')].map((element) => ({
        id: element.getAttribute("data-event-id") ?? "",
        box: asBox(element.getBoundingClientRect()),
      })),
      productMapWidth: asBox(productCanvas.getBoundingClientRect()).width,
    };
  });
}

function expectInsideViewport(inner: Box, outer: Box, description: string): void {
  expect(inner.left, `${description} clipped left`).toBeGreaterThanOrEqual(outer.left - 1);
  expect(inner.right, `${description} clipped right`).toBeLessThanOrEqual(outer.right + 1);
  expect(inner.top, `${description} clipped top`).toBeGreaterThanOrEqual(outer.top - 1);
  expect(inner.bottom, `${description} clipped bottom`).toBeLessThanOrEqual(outer.bottom + 1);
}

async function overlapAreaBetween(
  page: Page,
  selectorA: string,
  selectorB: string,
): Promise<number> {
  return page.evaluate(
    ({ firstSelector, secondSelector }) => {
      const first = document.querySelector(firstSelector);
      const second = document.querySelector(secondSelector);
      if (!(first instanceof Element) || !(second instanceof Element)) {
        throw new Error(`Missing ${firstSelector} or ${secondSelector}`);
      }
      const a = first.getBoundingClientRect();
      const b = second.getBoundingClientRect();
      const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return width * height;
    },
    { firstSelector: selectorA, secondSelector: selectorB },
  );
}

async function emptyGraphPoint(page: Page): Promise<{ readonly x: number; readonly y: number }> {
  return page.evaluate(() => {
    const viewport = document.querySelector('[data-testid="history-graph-viewport"]');
    const graph = document.querySelector('[data-testid="history-graph"]');
    const target =
      viewport instanceof HTMLElement ? viewport : graph instanceof HTMLElement ? graph : null;
    if (target === null) throw new Error("History graph viewport is missing");
    const rect = target.getBoundingClientRect();
    const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const element = document.elementFromPoint(point.x, point.y);
    if (element === null || !target.contains(element)) {
      throw new Error("History graph viewport centre is not hittable");
    }
    return point;
  });
}

function eventBox(facts: ViewportLayoutFacts, id: string): Box {
  const box = facts.events.find((event) => event.id === id)?.box;
  if (box === undefined) throw new Error(`${id} event box is missing`);
  return box;
}

function boxMovement(before: Box, after: Box): number {
  return Math.abs(after.left - before.left) + Math.abs(after.top - before.top);
}

function scaleChangeRatio(before: number, after: number): number {
  return Math.abs(after - before) / Math.max(before, 1);
}

async function modifierWheel(
  page: Page,
  modifier: "Control" | "Meta",
  deltaY: number,
): Promise<void> {
  await page.keyboard.down(modifier);
  await page.mouse.wheel(0, deltaY);
  await page.keyboard.up(modifier);
  await settle(page);
}

for (const theme of THEMES) {
  test(`HV-R01/R04/R05 documented viewports and ${theme} theme keep the branching History layout, selection and text`, async () => {
    for (const viewport of VIEWPORTS) {
      const workspace = createWorkspace(theme);
      const { app, page } = await launch(workspace, theme);
      try {
        await resizeWindow(app, page, viewport.width, viewport.height);
        await openFile(page, app, workspace.multiParent);
        await openView(page, "History");
        await ensureGraph(page);
        await expect(page.getByTestId("history-event")).toHaveCount(4);

        expect(
          await overlapAreaBetween(
            page,
            ".view-panel__history-toolbar",
            '[data-testid="history-event-count"]',
          ),
          `${viewport.label} toolbar must not cover the History event heading`,
        ).toBe(0);

        const revision = await infoText(page, "info-document-revision");
        const historyCount = await infoText(page, "info-document-history");
        const layout = await layoutFacts(page);
        expect(layout.body.scrollHeight, `${viewport.label} body height`).toBeLessThanOrEqual(
          layout.body.clientHeight + 1,
        );
        expect(layout.body.scrollWidth, `${viewport.label} body width`).toBeLessThanOrEqual(
          layout.body.clientWidth + 1,
        );
        expect(layout.events.map((event) => event.id).sort()).toEqual([
          "hv07-left",
          "hv07-product",
          "hv07-right",
          "hv07-root",
        ]);
        for (const event of layout.events) {
          expectInsideViewport(event.box, layout.body, `${event.id} at ${viewport.label}`);
        }

        const product = page.locator('[data-testid="history-event"][data-event-id="hv07-product"]');
        const left = page.locator('[data-testid="history-event"][data-event-id="hv07-left"]');
        const right = page.locator('[data-testid="history-event"][data-event-id="hv07-right"]');
        const root = page.locator('[data-testid="history-event"][data-event-id="hv07-root"]');
        const productBox = await product.boundingBox();
        const leftBox = await left.boundingBox();
        const rightBox = await right.boundingBox();
        const rootBox = await root.boundingBox();
        if (productBox === null || leftBox === null || rightBox === null || rootBox === null) {
          throw new Error(`History node boxes missing at ${viewport.label}`);
        }
        expect(productBox.y + productBox.height).toBeLessThanOrEqual(
          Math.min(leftBox.y, rightBox.y) + 1,
        );
        expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(rightBox.x + 1);
        expect(
          Math.min(leftBox.y + leftBox.height, rightBox.y + rightBox.height),
        ).toBeLessThanOrEqual(rootBox.y + 1);

        await capture(page, {
          id: "hv-r01-two-parent-graph",
          reference: "HV-R01",
          state: "Two-parent, three-generation branching History graph",
          theme,
          fixture: "history-prototype multi-parent .sdna",
          fixtureSha256: workspace.multiParentSha256,
        });

        // Capture the existing text surface before selecting an ancestor; the
        // selected-operation state is captured last at each viewport.
        await page.getByTestId("history-mode-toggle").click();
        await expect(page.getByTestId("history-table")).toBeVisible();
        const textToggle = page.getByTestId("history-text-toggle");
        await expect(textToggle).toHaveAttribute("aria-pressed", "false");
        await textToggle.click();
        await expect(textToggle).toHaveAttribute("aria-pressed", "true");
        const text = page.getByTestId("history-text");
        await expect(text).toBeVisible();
        expect(await text.textContent()).toBe(EXPECTED_MULTI_PARENT_TEXT);
        const textWrap = await text.evaluate((element) => ({
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
        }));
        expect(
          textWrap.scrollWidth,
          `${viewport.label} History text must wrap instead of clipping long lines`,
        ).toBeLessThanOrEqual(textWrap.clientWidth + 1);
        await capture(page, {
          id: "hv-r05-history-text",
          reference: "HV-R05",
          state: "Indented History text view with branches, lengths and parameters",
          theme,
          fixture: "history-prototype multi-parent .sdna",
          fixtureSha256: workspace.multiParentSha256,
        });
        await textToggle.click();
        await expect(page.getByTestId("history-table")).toBeVisible();
        await page.getByTestId("history-mode-toggle").click();
        await expect(page.getByTestId("history-graph")).toBeVisible();

        await left.getByTestId("history-label").click();
        await expect(left).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("history-colors-legend")).toBeVisible();
        expect(
          await overlapAreaBetween(
            page,
            ".view-panel__history-toolbar",
            '[data-testid="history-colors-legend"]',
          ),
          `${viewport.label} toolbar must not cover the History Colors legend`,
        ).toBe(0);
        expect(await infoText(page, "info-document-revision")).toBe(revision);
        await capture(page, {
          id: "hv-r04-selected-operation",
          reference: "HV-R04",
          state: "Selected typed insert operation with History Colors layers and legend",
          theme,
          fixture: "history-prototype multi-parent .sdna",
          fixtureSha256: workspace.multiParentSha256,
        });

        expect(await infoText(page, "info-document-revision")).toBe(revision);
        expect(await infoText(page, "info-document-history")).toBe(historyCount);
      } finally {
        await forceExit(app);
        rmSync(workspace.root, { recursive: true, force: true });
      }
    }
  });
}

test("HV-R01 deep History tree exposes accessible Fit Entire History and fits every event", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const { app, page } = await launch(workspace, theme);
  try {
    await resizeWindow(app, page, 960, 640);
    await openFile(page, app, workspace.deep);
    await openView(page, "History");
    await ensureGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(8);
    await expect(
      page.locator('[data-testid="history-event"][data-event-id="deep-7"]'),
    ).toContainText(DEEP_PRODUCT_NAME);

    await capture(page, {
      id: "hv-r01-deep-chain-before-fit",
      reference: "HV-R01",
      state: "Eight-generation chain before Fit Entire History at 960x640",
      theme,
      fixture: "history-prototype deep chain .sdna",
      fixtureSha256: workspace.deepSha256,
    });

    const fit = page.getByRole("button", { name: /fit entire history/i });
    await expect(
      fit,
      "History viewport expansion must expose an accessible Fit Entire History control (HV07/Lane D)",
    ).toBeVisible();
    await fit.focus();
    await expect(fit).toBeFocused();
    await page.keyboard.press("Enter");
    await settle(page);

    const layout = await layoutFacts(page);
    expect(layout.events).toHaveLength(8);
    for (const event of layout.events) {
      expectInsideViewport(event.box, layout.body, `${event.id} after Fit Entire History`);
    }
    const product = page.locator('[data-testid="history-event"][data-event-id="deep-7"]');
    await expect(product).toBeVisible();
    await capture(page, {
      id: "hv-r01-deep-chain-fitted",
      reference: "HV-R01",
      state: "Eight-generation chain after Fit Entire History at 960x640",
      theme,
      fixture: "history-prototype deep chain .sdna",
      fixtureSha256: workspace.deepSha256,
    });
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("HV-R01 large History graph supports wheel pan, Ctrl/Meta wheel zoom, pointer pan and viewport retention per pane", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const { app, page } = await launch(workspace, theme);
  try {
    await resizeWindow(app, page, 960, 640);
    await openFile(page, app, workspace.deep);
    await openView(page, "History");
    await ensureGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(8);

    const productEvent = page.locator('[data-testid="history-event"][data-event-id="deep-7"]');
    await productEvent.getByTestId("history-label").click();
    await expect(productEvent).toHaveAttribute("aria-selected", "true");
    const revision = await infoText(page, "info-document-revision");
    const historyCount = await infoText(page, "info-document-history");
    const initial = await layoutFacts(page);
    const point = await emptyGraphPoint(page);

    // Reviewed D contract: plain wheel pans the viewport and does not zoom it.
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, 80);
    await settle(page);
    const afterPlainWheel = await layoutFacts(page);
    expect(
      Math.abs(afterPlainWheel.productMapWidth - initial.productMapWidth),
      "plain wheel over a large History graph must pan without changing rendered scale",
    ).toBeLessThanOrEqual(1);
    expect(
      boxMovement(eventBox(initial, "deep-7"), eventBox(afterPlainWheel, "deep-7")),
      "plain wheel over a large History graph must pan its rendered maps",
    ).toBeGreaterThan(10);

    // Ctrl+wheel zooms in around the pointer without a browser zoom default.
    await page.mouse.move(point.x, point.y);
    const beforeCtrlZoom = afterPlainWheel.productMapWidth;
    await modifierWheel(page, "Control", -240);
    const afterCtrlZoom = await layoutFacts(page);
    expect(
      scaleChangeRatio(beforeCtrlZoom, afterCtrlZoom.productMapWidth),
      "Ctrl+wheel over a large History graph must zoom its rendered maps",
    ).toBeGreaterThan(0.05);

    // Meta+wheel follows the same reviewed zoom contract.
    const beforeMetaZoom = afterCtrlZoom.productMapWidth;
    await modifierWheel(page, "Meta", 240);
    const afterMetaZoom = await layoutFacts(page);
    expect(
      scaleChangeRatio(beforeMetaZoom, afterMetaZoom.productMapWidth),
      "Meta+wheel over a large History graph must zoom its rendered maps",
    ).toBeGreaterThan(0.05);

    // Pointer drag pans the viewport without changing the document.
    const panAnchorBefore = eventBox(afterMetaZoom, "deep-7");
    const panPoint = await emptyGraphPoint(page);
    await page.mouse.move(panPoint.x, panPoint.y);
    await page.mouse.down();
    await page.mouse.move(panPoint.x - 70, panPoint.y + 40, { steps: 8 });
    await page.mouse.up();
    await settle(page);
    const afterPan = await layoutFacts(page);
    expect(
      boxMovement(panAnchorBefore, eventBox(afterPan, "deep-7")),
      "pointer drag on the large History graph must pan its maps",
    ).toBeGreaterThan(20);

    await expect(productEvent).toHaveAttribute("aria-selected", "true");
    const beforeSwitch = await layoutFacts(page);
    const selectedBefore = eventBox(beforeSwitch, "deep-7");

    await openView(page, "Map");
    await expect(
      page
        .getByRole("tablist", { name: "Document views" })
        .getByRole("tab", { name: "Map", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("history-graph")).toHaveCount(0);
    await openView(page, "History");
    await ensureGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(8);
    await expect(productEvent).toHaveAttribute("aria-selected", "true");
    await expect(productEvent).toBeVisible();

    const restored = await layoutFacts(page);
    expect(
      Math.abs(restored.productMapWidth - beforeSwitch.productMapWidth),
      "History zoom scale must survive a Map view switch (HV07/Lane D)",
    ).toBeLessThanOrEqual(2);
    expect(
      boxMovement(selectedBefore, eventBox(restored, "deep-7")),
      "History viewport offset must survive a Map view switch (HV07/Lane D)",
    ).toBeLessThanOrEqual(4);

    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("History graph and text interaction preserves branching content, selection and document state", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const { app, page } = await launch(workspace, theme);
  try {
    await openFile(page, app, workspace.multiParent);
    await openView(page, "History");
    await ensureGraph(page);
    const left = page.locator('[data-testid="history-event"][data-event-id="hv07-left"]');
    await left.getByTestId("history-label").click();
    await expect(left).toHaveAttribute("aria-selected", "true");
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-history-label")).toHaveText("Amplify insert");
    const revision = await infoText(page, "info-document-revision");
    const historyCount = await infoText(page, "info-document-history");

    await page.getByTestId("history-mode-toggle").click();
    await expect(page.getByTestId("history-table")).toBeVisible();
    const textToggle = page.getByTestId("history-text-toggle");
    await expect(textToggle).toHaveAttribute("aria-pressed", "false");
    await textToggle.click();
    await expect(textToggle).toHaveAttribute("aria-pressed", "true");
    const text = page.getByTestId("history-text");
    await expect(text).toBeVisible();
    expect(await text.textContent()).toBe(EXPECTED_MULTI_PARENT_TEXT);
    const interactionWrap = await text.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(
      interactionWrap.scrollWidth,
      "History text must wrap instead of clipping long lines",
    ).toBeLessThanOrEqual(interactionWrap.clientWidth + 1);
    await expect(inspector.getByTestId("inspector-history-label")).toHaveText("Amplify insert");

    await textToggle.click();
    await expect(text).toHaveCount(0);
    await page.getByTestId("history-mode-toggle").click();
    await ensureGraph(page);
    await expect(
      page.locator('[data-testid="history-event"][data-event-id="hv07-left"]'),
    ).toHaveAttribute("aria-selected", "true");
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("Copy History and Export History emit the same branching text without mutating the document", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const sourceHash = sha256File(workspace.multiParent);
  const { app, page } = await launch(workspace, theme);
  try {
    await openFile(page, app, workspace.multiParent);
    await openView(page, "History");
    const revision = await infoText(page, "info-document-revision");
    const historyCount = await infoText(page, "info-document-history");

    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const editMenu = page.getByRole("menu", { name: "Edit menu" });
    await expect(editMenu).toBeVisible();
    await editMenu.getByRole("menuitem", { name: "Copy History", exact: true }).click();
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_MULTI_PARENT_TEXT);
    await expect(page.getByTestId("status-message")).toContainText("Copied History text");

    const exported = path.join(workspace.root, "history-export.txt");
    await setSeamPath(app, "setNextSavePath", exported);
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    const fileMenu = page.getByRole("menu", { name: "File menu" });
    await expect(fileMenu).toBeVisible();
    await fileMenu.getByRole("menuitem", { name: "Export History…", exact: true }).click();
    await expect
      .poll(() => (existsSync(exported) ? readFileSync(exported, "utf8") : ""))
      .toBe(`${EXPECTED_MULTI_PARENT_TEXT}\n`);
    expect(readFileSync(exported, "utf8").endsWith("\n\n")).toBe(false);
    await expect(page.getByTestId("status-message")).toContainText("Exported History text");

    expect(sha256File(workspace.multiParent)).toBe(sourceHash);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("table-mode Copy History and Export History controls work without mutating the document", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const sourceHash = sha256File(workspace.multiParent);
  const { app, page } = await launch(workspace, theme);
  try {
    await openFile(page, app, workspace.multiParent);
    await openView(page, "History");
    await expect(page.getByTestId("history-table")).toBeVisible();
    await expect(page.getByTestId("history-table-toolbar")).toBeVisible();
    const revision = await infoText(page, "info-document-revision");
    const dirty = await infoText(page, "info-document-dirty");
    const historyCount = await infoText(page, "info-document-history");
    expect(dirty).toBe("saved");

    const copyButton = page.getByRole("button", { name: "Copy History", exact: true });
    const exportButton = page.getByRole("button", { name: "Export History", exact: true });
    await expect(copyButton).toBeVisible();
    await expect(copyButton).toBeEnabled();
    await expect(exportButton).toBeVisible();
    await expect(exportButton).toBeEnabled();

    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await copyButton.click();
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_MULTI_PARENT_TEXT);
    await expect(page.getByTestId("status-message")).toContainText("Copied History text");

    const exported = path.join(workspace.root, "table-history-export.txt");
    await setSeamPath(app, "setNextSavePath", exported);
    await exportButton.click();
    await expect
      .poll(() => (existsSync(exported) ? readFileSync(exported, "utf8") : ""))
      .toBe(`${EXPECTED_MULTI_PARENT_TEXT}\n`);
    await expect(page.getByTestId("status-message")).toContainText("Exported History text");

    expect(sha256File(workspace.multiParent)).toBe(sourceHash);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-dirty")).toBe(dirty);
    expect(await infoText(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("HV-R05 History print preview and PDF export match the independent text oracle without mutating the document", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const sourceHash = sha256File(workspace.multiParent);
  const { app, page } = await launch(workspace, theme);
  try {
    await openFile(page, app, workspace.multiParent);
    await openView(page, "History");
    const revision = await infoText(page, "info-document-revision");
    const historyCount = await infoText(page, "info-document-history");

    const openPrint = page.getByRole("button", { name: "Print History…" });
    await expect(openPrint).toBeVisible();
    await openPrint.click();
    const printView = page.getByTestId("history-print-view");
    await expect(printView).toBeVisible();
    await expect(
      printView.getByRole("button", { name: "Print History", exact: true }),
    ).toBeVisible();
    await expect(
      printView.getByRole("button", { name: "Export History as PDF", exact: true }),
    ).toBeVisible();

    // The visible print preview is the canonical text projection, not a
    // separate or truncated rendering. A physical printer is not exercised.
    const pageTexts = await page.getByTestId("history-print-page-text").allTextContents();
    expect(pageTexts.length).toBeGreaterThan(0);
    expect(pageTexts.join("\n")).toBe(EXPECTED_MULTI_PARENT_TEXT);
    const printWrap = await page
      .getByTestId("history-print-page-text")
      .first()
      .evaluate((element) => ({
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      }));
    expect(
      printWrap.scrollWidth,
      "History print preview must wrap instead of clipping long lines",
    ).toBeLessThanOrEqual(printWrap.clientWidth + 1);
    await capture(page, {
      id: "hv-r05-history-print-preview",
      reference: "HV-R05",
      state: "History print/PDF preview showing the canonical History text",
      theme,
      fixture: "history-prototype multi-parent .sdna",
      fixtureSha256: workspace.multiParentSha256,
    });

    const pdf = path.join(workspace.root, "history-print.pdf");
    await setSeamPath(app, "setNextSavePath", pdf);
    await page.getByTestId("history-print-pdf").click();
    await expect
      .poll(() => (existsSync(pdf) ? readFileSync(pdf).byteLength : 0))
      .toBeGreaterThan(5);
    const pdfBytes = readFileSync(pdf);
    expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(pdfBytes.byteLength).toBeGreaterThan(100);
    await expect(page.getByTestId("history-print-status")).toContainText("Exported History PDF");

    await page.getByTestId("history-print-cancel").click();
    await expect(printView).toHaveCount(0);
    await expect(page.getByTestId("history-table")).toBeVisible();
    expect(sha256File(workspace.multiParent)).toBe(sourceHash);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("HV-R06 hide/show is reversible, keeps the shared ancestor and independent branch, and never mutates History", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const { app, page } = await launch(workspace, theme);
  try {
    await resizeWindow(app, page, 1280, 800);
    await openFile(page, app, workspace.sharedAncestor);
    await openView(page, "History");
    await ensureGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(5);

    const selected = page.locator(
      `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.selected}"]`,
    );
    const ancestor = page.locator(
      `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.ancestor}"]`,
    );
    const root = page.locator(
      `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.root}"]`,
    );
    const independent = page.locator(
      `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.independent}"]`,
    );
    const product = page.locator(
      `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.product}"]`,
    );

    await selected.getByTestId("history-label").click();
    await expect(selected).toHaveAttribute("aria-selected", "true");
    const revision = await infoText(page, "info-document-revision");
    const historyCount = await infoText(page, "info-document-history");

    await capture(page, {
      id: "hv-r06-shared-ancestor-before-hide",
      reference: "HV-R06",
      state: "Five-event shared-ancestor graph before hide/show",
      theme,
      fixture: "inline shared-ancestor .sdna",
      fixtureSha256: workspace.sharedAncestorSha256,
    });

    const actions = page.getByRole("button", { name: /History Actions/i });
    await expect(
      actions,
      "History Actions (HV10 reversible hide/show) must be mounted in the History view (Lane E/HV12 integration)",
    ).toBeVisible();
    await actions.click();
    const hideItem = page.getByRole("menuitem", {
      name: "Hide Selected Operation Plus Ancestors",
      exact: true,
    });
    await expect(hideItem).toBeVisible();
    await hideItem.click();

    await expect(
      selected,
      "the selected operation is hidden by Hide Selected Operation Plus Ancestors",
    ).not.toBeVisible();
    await expect(
      ancestor,
      "the exclusive ancestor of the hidden operation is hidden with it",
    ).not.toBeVisible();
    await expect(
      root,
      "the shared root remains visible because the independent branch still needs it",
    ).toBeVisible();
    await expect(
      independent,
      "the independent branch is unaffected by hiding the selected branch",
    ).toBeVisible();
    await expect(product, "the current product stays visible").toBeVisible();
    await expect(
      page.locator(`[data-testid="history-edge"][data-child-id="${SHARED_EVENTS.selected}"]`),
    ).toHaveCount(0);
    await expect(
      page.locator(`[data-testid="history-edge"][data-parent-id="${SHARED_EVENTS.ancestor}"]`),
    ).toHaveCount(0);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(historyCount);

    await capture(page, {
      id: "hv-r06-shared-ancestor-hidden",
      reference: "HV-R06",
      state: "Shared-ancestor graph after Hide Selected Operation Plus Ancestors",
      theme,
      fixture: "inline shared-ancestor .sdna",
      fixtureSha256: workspace.sharedAncestorSha256,
    });

    await actions.click();
    const showItem = page.getByRole("menuitem", { name: "Show Entire History", exact: true });
    await expect(showItem).toBeVisible();
    await showItem.click();
    await expect(page.getByTestId("history-event")).toHaveCount(5);
    await expect(selected).toBeVisible();
    await expect(ancestor).toBeVisible();
    await expect(root).toBeVisible();
    await expect(independent).toBeVisible();
    await expect(product).toBeVisible();
    await expect(page.getByTestId("history-edge")).toHaveCount(5);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("HV10 trim and erase are project-only management actions with a separate undo path", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const projectPath = path.join(workspace.root, "history-management.sdna");
  const { app, page } = await launch(workspace, theme);
  try {
    await resizeWindow(app, page, 1280, 800);

    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page
      .getByRole("menu", { name: "File menu" })
      .getByRole("menuitem", { name: /^New DNA or RNA File/ })
      .click();
    const creation = page.getByTestId("new-document-dialog");
    await creation.getByTestId("new-document-name").fill("History management source");
    await creation.getByTestId("new-document-sequence").fill("ACGTACGTACGTACGTACGT");
    await creation.getByTestId("new-document-create").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    for (let revision = 1; revision <= 3; revision += 1) {
      await clickSequenceResidue(page);
      await page.keyboard.press("Delete");
      await expect(page.getByTestId("info-document-revision")).toHaveText(String(revision));
    }
    await setSeamPath(app, "setNextSavePath", projectPath);
    await page.keyboard.press("Control+s");
    await expect.poll(() => existsSync(projectPath)).toBe(true);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    const originalFileHash = sha256File(projectPath);

    await openView(page, "History");
    await ensureGraph(page);
    const originalRevision = await infoText(page, "info-document-revision");
    const originalCount = Number(await infoText(page, "info-document-history"));
    expect(originalCount).toBe(4);

    await page.getByTestId("history-actions-trigger").click();
    await page.getByRole("menuitem", { name: "Trim History to Depth…", exact: true }).click();
    const trim = page.getByTestId("history-trim-dialog");
    await trim.getByTestId("history-trim-depth").fill("1");
    await trim.getByRole("button", { name: "Trim History", exact: true }).click();
    await expect(trim).toHaveCount(0);
    await expect
      .poll(async () => Number(await infoText(page, "info-document-history")))
      .toBeLessThan(originalCount);
    expect(await infoText(page, "info-document-revision")).toBe(originalRevision);
    expect(await infoText(page, "info-document-dirty")).toContain("unsaved");

    await page.getByTestId("history-actions-trigger").click();
    await page.getByRole("menuitem", { name: "Undo History Management", exact: true }).click();
    await expect
      .poll(async () => Number(await infoText(page, "info-document-history")))
      .toBe(originalCount);
    expect(await infoText(page, "info-document-revision")).toBe(originalRevision);
    expect(await infoText(page, "info-document-dirty")).toContain("saved");

    const selectedEdit = page.getByTestId("history-event").nth(1);
    await selectedEdit.getByTestId("history-label").click();
    await page.getByTestId("history-actions-trigger").click();
    await page
      .getByRole("menuitem", { name: "Erase Selected Operation Plus Ancestors…", exact: true })
      .click();
    await page
      .getByTestId("history-management-erase-confirm")
      .getByTestId("history-management-erase-confirm-confirm")
      .click();
    await expect
      .poll(async () => Number(await infoText(page, "info-document-history")))
      .toBeLessThan(originalCount);
    expect(await infoText(page, "info-document-revision")).toBe(originalRevision);
    await page.getByTestId("history-actions-trigger").click();
    await page.getByRole("menuitem", { name: "Undo History Management", exact: true }).click();
    await expect
      .poll(async () => Number(await infoText(page, "info-document-history")))
      .toBe(originalCount);
    expect(await infoText(page, "info-document-revision")).toBe(originalRevision);

    await page.getByTestId("history-actions-trigger").click();
    await page.getByRole("menuitem", { name: "Erase All History…", exact: true }).click();
    const confirmation = page.getByTestId("history-management-erase-confirm");
    await confirmation.getByTestId("history-management-erase-confirm-cancel").click();
    await expect(confirmation).toHaveCount(0);
    await expect(page.getByTestId("history-event")).toHaveCount(originalCount);
    expect(await infoText(page, "info-document-revision")).toBe(originalRevision);
    expect(sha256File(projectPath)).toBe(originalFileHash);

    await page.getByTestId("history-actions-trigger").click();
    await page.getByRole("menuitem", { name: "Erase All History…", exact: true }).click();
    await page
      .getByTestId("history-management-erase-confirm")
      .getByTestId("history-management-erase-confirm-confirm")
      .click();
    await expect(page.getByTestId("history-no-graph")).toBeVisible();
    await expect(page.getByTestId("history-actions-trigger")).toBeVisible();
    expect(await infoText(page, "info-document-revision")).toBe(originalRevision);
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    expect(sha256File(projectPath)).not.toBe(originalFileHash);

    await page.getByTestId("history-actions-trigger").click();
    await page.getByRole("menuitem", { name: "Undo History Management", exact: true }).click();
    await expect(page.getByTestId("history-no-graph")).toHaveCount(0);
    await expect(page.getByTestId("history-event")).toHaveCount(originalCount);
    expect(await infoText(page, "info-document-revision")).toBe(originalRevision);
    await expect(page.getByTestId("info-document-dirty")).toContainText("unsaved");

    await page.getByTestId("history-actions-trigger").click();
    await page.getByRole("menuitem", { name: "Redo History Management", exact: true }).click();
    await expect(page.getByTestId("history-no-graph")).toBeVisible();
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("hidden shared ancestry reaches live text, toolbar, menu and Chromium PDF without mutation", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const sourceHash = sha256File(workspace.sharedAncestor);
  const { app, page } = await launch(workspace, theme);
  try {
    await resizeWindow(app, page, 1280, 800);
    await openFile(page, app, workspace.sharedAncestor);
    await openView(page, "History");
    await ensureGraph(page);
    const revision = await infoText(page, "info-document-revision");
    const historyCount = await infoText(page, "info-document-history");

    await selectAndHideHistoryEvent(page, SHARED_EVENTS.selected);
    await expect(page.getByTestId("history-event")).toHaveCount(3);
    await expect(
      page.locator(`[data-testid="history-event"][data-event-id="${SHARED_EVENTS.root}"]`),
    ).toBeVisible();
    await expect(
      page.locator(`[data-testid="history-event"][data-event-id="${SHARED_EVENTS.independent}"]`),
    ).toBeVisible();
    await expect(
      page.locator(`[data-testid="history-event"][data-event-id="${SHARED_EVENTS.product}"]`),
    ).toBeVisible();

    await page.getByTestId("history-text-mode-toggle").click();
    const textView = page.getByTestId("history-text-view-content");
    await expect(textView).toHaveText(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT);
    await expect(page.getByTestId("history-text")).toHaveAttribute(
      "data-history-characters",
      String(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT.length),
    );

    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await page.getByTestId("history-text-copy").click();
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT);
    await expect(page.getByTestId("status-message")).toContainText("Copied History text");

    const toolbarExport = path.join(workspace.root, "toolbar-hidden-history.txt");
    await setSeamPath(app, "setNextSavePath", toolbarExport);
    await page.getByTestId("history-text-export").click();
    await expect
      .poll(() => (existsSync(toolbarExport) ? readFileSync(toolbarExport, "utf8") : ""))
      .toBe(`${EXPECTED_SHARED_HIDDEN_SELECTED_TEXT}\n`);

    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await menuCopyHistory(page);
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT);

    const menuExport = path.join(workspace.root, "menu-hidden-history.txt");
    await menuExportHistory(page, app, menuExport);
    await expect
      .poll(() => (existsSync(menuExport) ? readFileSync(menuExport, "utf8") : ""))
      .toBe(`${EXPECTED_SHARED_HIDDEN_SELECTED_TEXT}\n`);

    await page.getByTestId("history-text-print").click();
    const printView = page.getByTestId("history-print-view");
    await expect(printView).toBeVisible();
    const pageTexts = await page.getByTestId("history-print-page-text").allTextContents();
    expect(pageTexts.join("\n")).toBe(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT);

    const pdf = path.join(workspace.root, "history-hidden.pdf");
    await setSeamPath(app, "setNextSavePath", pdf);
    await page.getByTestId("history-print-pdf").click();
    await expect
      .poll(() => (existsSync(pdf) ? readFileSync(pdf).byteLength : 0))
      .toBeGreaterThan(100);
    const pdfBytes = readFileSync(pdf);
    expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    await expect(page.getByTestId("history-print-status")).toContainText("Exported History PDF");
    const extracted = extractPdfText(pdf);
    if (extracted !== null) {
      const collapse = (value: string): string => value.replace(/\s+/gu, " ").trim();
      expect(collapse(extracted)).toBe(collapse(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT));
      expect(extracted).not.toContain("Exclusive ancestor insert");
    } else {
      test.info().annotations.push({
        type: "pdf-text-unverified",
        description: "pdftotext was not available; only the Chromium PDF header was verified",
      });
    }
    await page.getByTestId("history-print-cancel").click();

    await page.getByTestId("history-text-mode-toggle").click();
    await ensureGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(3);
    await showEntireHistoryIn(page);
    await expect(page.getByTestId("history-event")).toHaveCount(5);
    await expect(
      page.locator(`[data-testid="history-event"][data-event-id="${SHARED_EVENTS.selected}"]`),
    ).toBeVisible();
    await page.getByTestId("history-text-mode-toggle").click();
    await expect(page.getByTestId("history-text-view-content")).toHaveText(
      EXPECTED_SHARED_FULL_TEXT,
    );
    await expect(page.getByTestId("history-text")).not.toContainText("(hidden)");

    expect(sha256File(workspace.sharedAncestor)).toBe(sourceHash);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("same document in two panes keeps independent hidden state for text, toolbar and active-pane menu", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const sourceHash = sha256File(workspace.sharedAncestor);
  const { app, page } = await launch(workspace, theme);
  try {
    await resizeWindow(app, page, 1280, 800);
    await openFile(page, app, workspace.sharedAncestor);
    await openView(page, "History");
    await ensureGraph(page);
    const revision = await infoText(page, "info-document-revision");
    const historyCount = await infoText(page, "info-document-history");

    await selectAndHideHistoryEvent(page, SHARED_EVENTS.selected);
    await page.getByTestId("pane-split-side-by-side").click();
    const panes = page.getByTestId("workspace-pane");
    await expect(panes).toHaveCount(2);
    const primary = pane(page, "primary");
    const secondary = pane(page, "secondary");
    await expect(primary.getByTestId("history-graph")).toBeVisible();
    await expect(secondary.getByTestId("history-table")).toBeVisible();

    await secondary.getByTestId("history-mode-toggle").click();
    await expect(secondary.getByTestId("history-graph")).toBeVisible();
    await selectAndHideHistoryEvent(secondary, SHARED_EVENTS.independent);
    await expect(primary.getByTestId("history-event")).toHaveCount(3);
    await expect(secondary.getByTestId("history-event")).toHaveCount(4);

    await primary.getByTestId("history-text-mode-toggle").click();
    await secondary.getByTestId("history-text-mode-toggle").click();
    const primaryText = primary.getByTestId("history-text-view-content");
    const secondaryText = secondary.getByTestId("history-text-view-content");
    await expect(primaryText).toHaveText(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT);
    await expect(secondaryText).toHaveText(EXPECTED_SHARED_HIDDEN_INDEPENDENT_TEXT);

    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await primary.getByTestId("history-text-copy").click();
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT);
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await secondary.getByTestId("history-text-copy").click();
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_SHARED_HIDDEN_INDEPENDENT_TEXT);

    const primaryExport = path.join(workspace.root, "primary-pane-history.txt");
    await setSeamPath(app, "setNextSavePath", primaryExport);
    await primary.getByTestId("history-text-export").click();
    await expect
      .poll(() => (existsSync(primaryExport) ? readFileSync(primaryExport, "utf8") : ""))
      .toBe(`${EXPECTED_SHARED_HIDDEN_SELECTED_TEXT}\n`);
    const secondaryExport = path.join(workspace.root, "secondary-pane-history.txt");
    await setSeamPath(app, "setNextSavePath", secondaryExport);
    await secondary.getByTestId("history-text-export").click();
    await expect
      .poll(() => (existsSync(secondaryExport) ? readFileSync(secondaryExport, "utf8") : ""))
      .toBe(`${EXPECTED_SHARED_HIDDEN_INDEPENDENT_TEXT}\n`);

    await secondary.getByTestId("history-text-view").click();
    await expect(secondary).toHaveAttribute("data-active", "true");
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await menuCopyHistory(page);
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_SHARED_HIDDEN_INDEPENDENT_TEXT);
    const secondaryMenuExport = path.join(workspace.root, "secondary-menu-history.txt");
    await menuExportHistory(page, app, secondaryMenuExport);
    await expect
      .poll(() =>
        existsSync(secondaryMenuExport) ? readFileSync(secondaryMenuExport, "utf8") : "",
      )
      .toBe(`${EXPECTED_SHARED_HIDDEN_INDEPENDENT_TEXT}\n`);

    await primary.getByTestId("history-text-view").click();
    await expect(primary).toHaveAttribute("data-active", "true");
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await menuCopyHistory(page);
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT);

    await showEntireHistoryIn(primary);
    await expect(primaryText).toHaveText(EXPECTED_SHARED_FULL_TEXT);
    await expect(secondaryText).toHaveText(EXPECTED_SHARED_HIDDEN_INDEPENDENT_TEXT);
    await showEntireHistoryIn(secondary);
    await expect(primaryText).toHaveText(EXPECTED_SHARED_FULL_TEXT);
    await expect(secondaryText).toHaveText(EXPECTED_SHARED_FULL_TEXT);

    expect(sha256File(workspace.sharedAncestor)).toBe(sourceHash);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(historyCount);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("two documents keep independent History hidden state and menu scope", async () => {
  const theme = "light" as const;
  const workspace = createWorkspace(theme);
  const firstHash = sha256File(workspace.sharedAncestor);
  const secondHash = sha256File(workspace.multiParent);
  const { app, page } = await launch(workspace, theme);
  try {
    await resizeWindow(app, page, 1280, 800);
    await openFile(page, app, workspace.sharedAncestor);
    await openView(page, "History");
    await ensureGraph(page);
    await selectAndHideHistoryEvent(page, SHARED_EVENTS.selected);

    await openFile(page, app, workspace.multiParent, 2);
    await openView(page, "History");
    await ensureGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(4);

    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await menuCopyHistory(page);
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_MULTI_PARENT_TEXT);
    const doc2Export = path.join(workspace.root, "doc2-menu-history.txt");
    await menuExportHistory(page, app, doc2Export);
    await expect
      .poll(() => (existsSync(doc2Export) ? readFileSync(doc2Export, "utf8") : ""))
      .toBe(`${EXPECTED_MULTI_PARENT_TEXT}\n`);

    await selectAndHideHistoryEvent(page, "hv07-left");
    await expect(page.getByTestId("history-event")).toHaveCount(3);
    await page.getByTestId("history-text-mode-toggle").click();
    const doc2HiddenText = await page.getByTestId("history-text-view-content").textContent();
    expect(doc2HiddenText).toContain("parent: hv07-left (hidden)");
    expect(doc2HiddenText).not.toContain("1.1 Amplify insert");

    await activateDocument(page, "Shared product");
    await expect(page.getByTestId("history-text-view-content")).toHaveText(
      EXPECTED_SHARED_HIDDEN_SELECTED_TEXT,
    );
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText("history-dna-qa-sentinel");
    });
    await menuCopyHistory(page);
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(EXPECTED_SHARED_HIDDEN_SELECTED_TEXT);

    await activateDocument(page, "Two-input product");
    await expect(page.getByTestId("history-text-view-content")).toContainText(
      "parent: hv07-left (hidden)",
    );
    await expect(page.getByTestId("history-text-view-content")).not.toContainText(
      "1.1 Amplify insert",
    );

    expect(sha256File(workspace.sharedAncestor)).toBe(firstHash);
    expect(sha256File(workspace.multiParent)).toBe(secondHash);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
