import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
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
import { forceExit } from "./force-exit";

/**
 * Real host flow for HV09 ancestor recovery and event-time primer inspection on
 * the current desktop shell. The fixture is a v2 `.sdna` project whose root
 * carries recorded primers, an ancestor copies that record, and the current
 * product has removed them. The test asserts the source file, document and
 * History stay untouched while a separate dirty pathless tab opens.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "history-ancestor-host-e2e";
const FIXTURE_TIME = "2026-12-21T12:00:00.000Z" as Timestamp;
const SOURCE_DOCUMENT_ID = "doc-ancestor-host";
const EVENTS = {
  root: "ance-root",
  ancestor: "ance-ancestor",
  unavailable: "ance-unavailable",
  product: "ance-product",
} as const;
const MULTI_EVENTS = {
  root: "mout-root",
  multi: "mout-multi",
  product: "mout-product",
} as const;
const MULTI_STATES = {
  root: "mout-root-state",
  duplicateA: "mout-dup-a",
  duplicateB: "mout-dup-b",
  distinct: "mout-distinct",
  product: "mout-product-state",
} as const;

function fixtureDocument(): MoleculeDocument {
  return JSON.parse(
    readFileSync(
      path.resolve(
        __dirname,
        "../../../../packages/core/test/fixtures/annotated-circular.document.json",
      ),
      "utf8",
    ),
  ) as MoleculeDocument;
}

function variant(
  base: MoleculeDocument,
  revision: number,
  name: string,
  primers: MoleculeDocument["primers"],
): MoleculeDocument {
  return {
    ...base,
    documentId: SOURCE_DOCUMENT_ID,
    revision,
    name,
    primers,
  };
}

function availableState(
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
  readonly branchId: string;
  readonly parents: readonly string[];
  readonly children: readonly string[];
  readonly label: string;
  readonly revision: number;
  readonly inputs: readonly HistoryEvent["inputs"][number][];
  readonly outputStateIds: readonly string[];
}): HistoryEvent {
  return {
    id: input.id,
    branchId: input.branchId,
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

function writeAncestorHostFixture(target: string): void {
  const base = fixtureDocument();
  const rootDocument = variant(base, 0, "Root vector", base.primers);
  const ancestorDocument = variant(base, 1, "Primer ancestor", base.primers);
  const productDocument = variant(base, 2, "Product without primers", []);
  const rootState = availableState("ance-root-state", "ance-source-root", rootDocument);
  const ancestorState = availableState(
    "ance-ancestor-state",
    "ance-source-ancestor",
    ancestorDocument,
  );
  const productState = availableState("ance-product-state", "ance-source-product", productDocument);
  const unavailableState: HistoryState = {
    kind: "snapshot",
    availability: "unavailable",
    stateId: "ance-unavailable-state",
    sourceId: "ance-source-unavailable",
    documentId: SOURCE_DOCUMENT_ID,
    revision: 1,
    reason: "snapshot was trimmed from the source file",
  };
  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: SOURCE_DOCUMENT_ID,
    states: [rootState, ancestorState, productState, unavailableState],
    events: [
      eventRecord({
        id: EVENTS.root,
        branchId: "ance-main",
        parents: [],
        children: [EVENTS.ancestor, EVENTS.unavailable],
        label: "Initial construct",
        revision: 0,
        inputs: [],
        outputStateIds: [rootState.stateId],
      }),
      eventRecord({
        id: EVENTS.ancestor,
        branchId: "ance-main",
        parents: [EVENTS.root],
        children: [EVENTS.product],
        label: "Keep recorded primers",
        revision: 1,
        inputs: [occurrence("ance-occ-ancestor", rootState)],
        outputStateIds: [ancestorState.stateId],
      }),
      eventRecord({
        id: EVENTS.product,
        branchId: "ance-main",
        parents: [EVENTS.ancestor],
        children: [],
        label: "Remove primers",
        revision: 2,
        inputs: [occurrence("ance-occ-product", ancestorState)],
        outputStateIds: [productState.stateId],
      }),
      eventRecord({
        id: EVENTS.unavailable,
        branchId: "ance-side",
        parents: [EVENTS.root],
        children: [],
        label: "Trimmed branch",
        revision: 1,
        inputs: [occurrence("ance-occ-unavailable", rootState)],
        outputStateIds: [unavailableState.stateId],
      }),
    ],
    branches: [
      {
        id: "ance-main",
        name: "main",
        headEventId: EVENTS.product,
        createdAt: FIXTURE_TIME,
      },
      {
        id: "ance-side",
        name: "side",
        headEventId: EVENTS.unavailable,
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "ance-main",
    currentEventId: EVENTS.product,
    currentStateId: productState.stateId,
  };
  const clock = { now: () => FIXTURE_TIME };
  const created = createProjectFile(
    {
      projectId: "ancestor-host-prototype",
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

function writeMultiOutputHostFixture(target: string): void {
  const base = fixtureDocument();
  const rootDocument = variant(base, 0, "Root vector", base.primers);
  const duplicateDocument = variant(base, 1, "Duplicate output", base.primers);
  const duplicateDocumentCopy = variant(base, 1, "Duplicate output", base.primers);
  const distinctDocument = variant(base, 1, "Distinct output", base.primers);
  const productDocument = variant(base, 2, "Product after multi output", []);
  const rootState = availableState(MULTI_STATES.root, "mout-source-root", rootDocument);
  const duplicateAState = availableState(
    MULTI_STATES.duplicateA,
    "mout-source-dup-a",
    duplicateDocument,
  );
  const duplicateBState = availableState(
    MULTI_STATES.duplicateB,
    "mout-source-dup-b",
    duplicateDocumentCopy,
  );
  const distinctState = availableState(
    MULTI_STATES.distinct,
    "mout-source-distinct",
    distinctDocument,
  );
  const productState = availableState(MULTI_STATES.product, "mout-source-product", productDocument);
  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: SOURCE_DOCUMENT_ID,
    states: [rootState, duplicateAState, duplicateBState, distinctState, productState],
    events: [
      eventRecord({
        id: MULTI_EVENTS.root,
        branchId: "mout-main",
        parents: [],
        children: [MULTI_EVENTS.multi],
        label: "Initial construct",
        revision: 0,
        inputs: [],
        outputStateIds: [rootState.stateId],
      }),
      eventRecord({
        id: MULTI_EVENTS.multi,
        branchId: "mout-main",
        parents: [MULTI_EVENTS.root],
        children: [MULTI_EVENTS.product],
        label: "Multi-output ancestor",
        revision: 1,
        inputs: [occurrence("mout-occ-multi", rootState)],
        outputStateIds: [duplicateAState.stateId, duplicateBState.stateId, distinctState.stateId],
      }),
      eventRecord({
        id: MULTI_EVENTS.product,
        branchId: "mout-main",
        parents: [MULTI_EVENTS.multi],
        children: [],
        label: "Product after multi output",
        revision: 2,
        inputs: [occurrence("mout-occ-product", duplicateAState)],
        outputStateIds: [productState.stateId],
      }),
    ],
    branches: [
      {
        id: "mout-main",
        name: "main",
        headEventId: MULTI_EVENTS.product,
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "mout-main",
    currentEventId: MULTI_EVENTS.product,
    currentStateId: productState.stateId,
  };
  const clock = { now: () => FIXTURE_TIME };
  const created = createProjectFile(
    {
      projectId: "multi-output-host-prototype",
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

function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly source: string;
  readonly sourceSha256: string;
}

function createWorkspace(
  writeFixture: (target: string) => void = writeAncestorHostFixture,
): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-history-ancestor-host-"));
  const source = path.join(root, "ancestor-host.sdna");
  writeFixture(source);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    source,
    sourceSha256: sha256File(source),
  };
}

async function launch(
  workspace: Workspace,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: environment,
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function setNextOpenPath(app: ElectronApplication, target: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, target);
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function openHistoryGraph(page: Page): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "History", exact: true })
    .click();
  await page.getByTestId("history-mode-toggle").click();
  await expect(page.getByTestId("history-graph")).toBeVisible();
}

async function openHistoryTable(page: Page): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "History", exact: true })
    .click();
  await expect(page.getByTestId("history-table")).toBeVisible();
}

test("HV09/HV12 ancestor recovery and event-time primer links stay independent of the source", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await openHistoryGraph(page);

    await expect(page.getByTestId("info-document-name")).toHaveText("Product without primers");
    await expect(page.getByTestId("info-document-primers")).toHaveText("0");
    await expect(page.getByTestId("info-document-history")).toHaveText("4");
    await expect(page.getByTestId("info-document-revision")).toHaveText("2");

    const root = page.locator(`[data-testid="history-event"][data-event-id="${EVENTS.root}"]`);
    await root.getByTestId("history-label").click();
    await expect(root).toHaveAttribute("aria-selected", "true");
    await page
      .getByTestId("history-event-actions")
      .locator('[data-testid="history-primer-link"][data-primer-id="primer-fwd"]')
      .click();
    const primerPanel = page.getByTestId("history-primer-inspection");
    await expect(primerPanel).toBeVisible();
    await expect(primerPanel).toHaveAttribute("data-ok", "true");
    await expect(primerPanel).toHaveAttribute("data-primer-id", "primer-fwd");
    await expect(primerPanel).toHaveAttribute("data-event-id", EVENTS.root);
    await expect(primerPanel.getByTestId("history-primer-name")).toHaveText("Fwd primer");
    await expect(primerPanel.getByTestId("history-primer-sequence")).toHaveText(
      "ACAGGAAACGCTTCGCTCGC",
    );
    await expect(primerPanel.getByTestId("history-primer-notes")).toContainText(
      "Binds the forward strand",
    );
    await expect(primerPanel.getByTestId("history-primer-color")).toContainText("#00CC00");
    await expect(primerPanel.getByTestId("history-primer-metadata")).toContainText(
      "annotated_primers",
    );
    // The live product has no primers; the panel came from the event snapshot.
    await expect(page.getByTestId("info-document-primers")).toHaveText("0");
    await expect(page.getByTestId("info-document-revision")).toHaveText("2");
    expect(sha256File(workspace.source)).toBe(workspace.sourceSha256);
    await primerPanel.getByTestId("history-primer-close").click();
    await expect(primerPanel).toHaveCount(0);

    const ancestor = page.locator(
      `[data-testid="history-event"][data-event-id="${EVENTS.ancestor}"]`,
    );
    await ancestor.getByTestId("history-label").click();
    await expect(ancestor).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("history-event-actions").getByTestId("history-open-ancestor").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("info-document-name")).toHaveText("Primer ancestor");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    await expect(page.getByTestId("info-document-history")).toHaveText("2");
    await expect(page.getByTestId("info-document-primers")).toHaveText("2");
    await expect(page.getByTestId("info-document-revision")).toHaveText("1");
    const recoveredTab = page.getByTestId("document-tab").filter({ hasText: "Primer ancestor" });
    await expect(recoveredTab).toHaveAttribute("aria-selected", "true");
    await expect(recoveredTab.getByTestId("document-tab-dirty")).toHaveAttribute(
      "data-dirty",
      "true",
    );
    await expect(page.getByTestId("history-event")).toHaveCount(2);
    await expect(page.getByTestId("history-label")).toHaveText([
      "Initial construct",
      "Keep recorded primers",
    ]);
    await expect(page.getByTestId("history-label")).not.toContainText(["Remove primers"]);
    await expect(
      page.locator(`[data-testid="history-event"][data-event-id="${EVENTS.product}"]`),
    ).toHaveCount(0);
    expect(sha256File(workspace.source)).toBe(workspace.sourceSha256);

    // Dirty/pathless close safeguard: recovery cannot journal a tab with no
    // saved target, so it is not offered and Cancel keeps the tab open.
    await page.getByRole("button", { name: "Close Primer ancestor" }).click();
    const closeDialog = page.getByTestId("close-document-dialog");
    await expect(closeDialog).toBeVisible();
    await expect(closeDialog.getByTestId("close-document-dialog-recovery")).toHaveCount(0);
    await expect(closeDialog).toContainText("no saved file location");
    await expect(closeDialog.getByTestId("close-document-dialog-dont-save")).toBeVisible();
    await closeDialog.getByTestId("close-document-dialog-cancel").click();
    await expect(closeDialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    await page.getByTestId("document-tab").filter({ hasText: "Product without primers" }).click();
    await expect(page.getByTestId("info-document-name")).toHaveText("Product without primers");
    await expect(page.getByTestId("info-document-history")).toHaveText("4");
    await expect(page.getByTestId("info-document-primers")).toHaveText("0");
    await expect(page.getByTestId("info-document-revision")).toHaveText("2");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    expect(sha256File(workspace.source)).toBe(workspace.sourceSha256);

    const unavailableNode = page.locator(
      `[data-testid="history-event"][data-event-id="${EVENTS.unavailable}"]`,
    );
    await unavailableNode.getByTestId("history-label").click();
    await expect(unavailableNode).toHaveAttribute("aria-selected", "true");
    await expect(unavailableNode).toHaveAttribute("data-resolvable", "false");
    const unresolved = unavailableNode.getByTestId("history-node-unresolved");
    await expect(unresolved).toBeVisible();
    await expect(unresolved).toHaveAttribute("data-refusal-code", "history.snapshot-unavailable");
    await expect(unresolved).toContainText("history.snapshot-unavailable");
    await expect(unresolved).toContainText("snapshot was trimmed from the source file");
    await expect(unresolved).toContainText("This slice does not reconstruct the document.");
    const openUnavailable = page
      .getByTestId("history-event-actions")
      .getByTestId("history-open-ancestor");
    await expect(openUnavailable).toBeDisabled();
    await expect(openUnavailable).toHaveAttribute("data-event-id", EVENTS.unavailable);
    await expect(openUnavailable).toHaveAttribute(
      "title",
      "This History snapshot is unavailable and cannot be recovered",
    );
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("info-document-name")).toHaveText("Product without primers");
    await expect(page.getByTestId("info-document-history")).toHaveText("4");
    expect(sha256File(workspace.source)).toBe(workspace.sourceSha256);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("History table mode exposes the same selected-event recovery and primer actions", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await openHistoryTable(page);

    const root = page.locator(`[data-testid="history-event"][data-row-id="${EVENTS.root}"]`);
    await root.getByTestId("history-label").click();
    const actions = page.getByTestId("history-event-actions");
    await expect(actions).toBeVisible();
    await expect(actions.getByTestId("history-open-ancestor")).toHaveAttribute(
      "data-event-id",
      EVENTS.root,
    );
    await actions
      .locator('[data-testid="history-primer-link"][data-primer-id="primer-fwd"]')
      .click();
    const primerPanel = page.getByTestId("history-primer-inspection");
    await expect(primerPanel).toBeVisible();
    await expect(primerPanel).toHaveAttribute("data-event-id", EVENTS.root);
    await primerPanel.getByTestId("history-primer-close").click();

    const ancestor = page.locator(
      `[data-testid="history-event"][data-row-id="${EVENTS.ancestor}"]`,
    );
    await ancestor.getByTestId("history-label").click();
    await expect(actions.getByTestId("history-open-ancestor")).toHaveAttribute(
      "data-event-id",
      EVENTS.ancestor,
    );
    await actions.getByTestId("history-open-ancestor").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("info-document-name")).toHaveText("Primer ancestor");
    await expect(page.getByTestId("info-document-history")).toHaveText("2");
    expect(sha256File(workspace.source)).toBe(workspace.sourceSha256);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("History table requires an explicit stateId for multi-output recovery", async () => {
  const workspace = createWorkspace(writeMultiOutputHostFixture);
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await openHistoryTable(page);
    const multi = page.locator(
      `[data-testid="history-event"][data-row-id="${MULTI_EVENTS.multi}"]`,
    );
    await multi.getByTestId("history-label").click();
    const actions = page.getByTestId("history-event-actions");
    const selector = actions.getByTestId("history-output-state-selector");
    const openButton = actions.getByTestId("history-open-ancestor");
    await expect(selector).toBeVisible();
    await expect(selector).toHaveValue("");
    await expect(openButton).toBeDisabled();

    await selector.selectOption(MULTI_STATES.distinct);
    await expect(openButton).toBeEnabled();
    await openButton.click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("info-document-name")).toHaveText("Distinct output");
    await expect(page.getByTestId("info-document-history")).toHaveText("2");

    await page.getByTestId("document-tab").first().click();
    await multi.getByTestId("history-label").click();
    await expect(selector).toHaveValue("");
    await expect(openButton).toBeDisabled();
    expect(sha256File(workspace.source)).toBe(workspace.sourceSha256);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("HV09/HV12 explicit output selection carries stateId to primer inspection and recovery", async () => {
  const workspace = createWorkspace(writeMultiOutputHostFixture);
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await openHistoryGraph(page);

    const root = page.locator(
      `[data-testid="history-event"][data-event-id="${MULTI_EVENTS.root}"]`,
    );
    await root.getByTestId("history-label").click();
    await expect(root).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("history-output-state-selector")).toHaveCount(0);

    const multi = page.locator(
      `[data-testid="history-event"][data-event-id="${MULTI_EVENTS.multi}"]`,
    );
    await multi.getByTestId("history-label").click();
    await expect(multi).toHaveAttribute("aria-selected", "true");
    const actions = page.getByTestId("history-event-actions");
    const selector = actions.getByTestId("history-output-state-selector");
    await expect(selector).toBeVisible();
    await expect(selector).toHaveValue("");
    await expect(selector.locator("option")).toHaveCount(4);
    for (const stateId of [
      MULTI_STATES.duplicateA,
      MULTI_STATES.duplicateB,
      MULTI_STATES.distinct,
    ]) {
      const option = selector.locator(`option[data-state-id="${stateId}"]`);
      await expect(option).toHaveCount(1);
      await expect(option).toContainText(stateId);
    }
    const duplicateAText = await selector
      .locator(`option[data-state-id="${MULTI_STATES.duplicateA}"]`)
      .textContent();
    const duplicateBText = await selector
      .locator(`option[data-state-id="${MULTI_STATES.duplicateB}"]`)
      .textContent();
    expect(duplicateAText).not.toBe(duplicateBText);

    const openButton = actions.getByTestId("history-open-ancestor");
    await expect(openButton).toBeDisabled();
    await expect(actions.getByTestId("history-primer-link")).toHaveCount(0);

    await selector.selectOption(MULTI_STATES.duplicateB);
    await expect(selector).toHaveValue(MULTI_STATES.duplicateB);
    await expect(openButton).toBeEnabled();
    await actions
      .locator('[data-testid="history-primer-link"][data-primer-id="primer-fwd"]')
      .click();
    const primerPanel = page.getByTestId("history-primer-inspection");
    await expect(primerPanel).toBeVisible();
    await expect(primerPanel).toHaveAttribute("data-ok", "true");
    await expect(primerPanel).toHaveAttribute("data-state-id", MULTI_STATES.duplicateB);
    await expect(primerPanel).toHaveAttribute("data-event-id", MULTI_EVENTS.multi);
    await expect(primerPanel.getByTestId("history-primer-name")).toHaveText("Fwd primer");
    await primerPanel.getByTestId("history-primer-close").click();

    // Changing the selected event clears the output selection; returning to
    // the multi-output event requires an explicit selection again.
    await root.getByTestId("history-label").click();
    await expect(root).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("history-output-state-selector")).toHaveCount(0);
    await multi.getByTestId("history-label").click();
    await expect(multi).toHaveAttribute("aria-selected", "true");
    await expect(selector).toBeVisible();
    await expect(selector).toHaveValue("");
    await expect(openButton).toBeDisabled();
    await expect(actions.getByTestId("history-primer-link")).toHaveCount(0);

    await selector.selectOption(MULTI_STATES.distinct);
    await expect(selector).toHaveValue(MULTI_STATES.distinct);
    await openButton.click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("info-document-name")).toHaveText("Distinct output");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    await expect(page.getByTestId("info-document-revision")).toHaveText("1");
    await expect(page.getByTestId("info-document-history")).toHaveText("2");
    const recoveredTab = page.getByTestId("document-tab").filter({ hasText: "Distinct output" });
    await expect(recoveredTab).toHaveAttribute("aria-selected", "true");
    expect(sha256File(workspace.source)).toBe(workspace.sourceSha256);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
