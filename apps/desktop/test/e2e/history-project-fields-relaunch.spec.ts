import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  GelDocument,
  HistoryGraph,
  MoleculeDocument,
  PrimerHybridizationPolicy,
} from "@slapgene/core";
import {
  createProjectFile,
  historyFingerprint,
  readProjectFile,
  writeProjectFile,
} from "../../../../packages/formats/src/project";
import { forceExit } from "./force-exit";

test.describe.configure({ timeout: 120_000 });

/**
 * HV12 field-by-field persistence audit.
 *
 * One Electron process writes a project through the production renderer and
 * service paths, exits, and a second process reloads the exact stored bytes.
 * The fixture carries every supported molecule field with values distinct from
 * new-document defaults, plus non-default primer policy and gel settings that
 * existing fresh-process specs did not cover. Assertions compare the reopened
 * descriptor and UI to the container bytes, not to a recomputed default.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "hv12-project-fields-relaunch-e2e";
const CIRCULAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/core/test/fixtures/annotated-circular.document.json",
);
const DNA_SOURCE_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const FIXTURE_TIME = "2026-12-24T00:00:00.000Z";
const ORIGINAL_POLICY: PrimerHybridizationPolicy = {
  mismatchPolicy: "single-isolated",
  anchoring: "5-prime",
  minimumAnnealedBases: 14,
  minimumTmCelsius: 42,
};
const UPDATED_POLICY: PrimerHybridizationPolicy = {
  mismatchPolicy: "exact",
  anchoring: "3-prime",
  minimumAnnealedBases: 12,
  minimumTmCelsius: null,
};

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-hv12-fields-"));
  return { root, userDataDir: path.join(root, "user-data") };
}

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
}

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

type SeamKey = "setNextOpenPath" | "setNextSavePath";

async function setSeamPath(app: ElectronApplication, key: SeamKey, next: string): Promise<void> {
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

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

async function chooseSearchOption(
  page: Page,
  testId: string,
  query: string,
  valuePrefix: string,
): Promise<void> {
  const input = page.getByTestId(testId);
  await input.click();
  await input.fill(query);
  const option = page
    .locator(`[data-testid="${testId}-option"][data-value^="${valuePrefix}"]`)
    .first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(input).not.toHaveAttribute("aria-expanded", "true");
}

interface OpenedMolecule {
  readonly ok: boolean;
  readonly documentId?: string;
  readonly formatId?: string;
  readonly document?: MoleculeDocument;
  readonly history?: HistoryGraph | null;
  readonly savedRevision?: number | null;
  readonly savedHistoryFingerprint?: string | null;
  readonly recovered?: boolean;
  readonly hybridizationPolicy?: PrimerHybridizationPolicy | null;
  readonly code?: string;
  readonly message?: string;
}

interface OpenedGel {
  readonly ok: boolean;
  readonly kind?: "gel";
  readonly documentId?: string;
  readonly formatId?: string;
  readonly document?: GelDocument;
  readonly savedRevision?: number | null;
  readonly code?: string;
  readonly message?: string;
}

async function bridgeOpenMolecule(
  page: Page,
  app: ElectronApplication,
  target: string,
): Promise<OpenedMolecule> {
  await setSeamPath(app, "setNextOpenPath", target);
  return page.evaluate(() =>
    (
      window as unknown as {
        slapgene: { openDocument(): Promise<OpenedMolecule> };
      }
    ).slapgene.openDocument(),
  );
}

async function bridgeOpenGel(
  page: Page,
  app: ElectronApplication,
  target: string,
): Promise<OpenedGel> {
  await setSeamPath(app, "setNextOpenPath", target);
  return page.evaluate(() =>
    (
      window as unknown as {
        slapgene: { openDocument(): Promise<OpenedGel> };
      }
    ).slapgene.openDocument(),
  );
}

async function bridgeClose(page: Page, documentId: string): Promise<boolean> {
  const response = await page.evaluate(
    (id) =>
      (
        window as unknown as {
          slapgene: {
            closeDocument(payload: { documentId: string }): Promise<{ readonly ok: boolean }>;
          };
        }
      ).slapgene.closeDocument({ documentId: id }),
    documentId,
  );
  return response.ok;
}

/** Read the one project record and require it to be a molecule document. */
function readMoleculeRecord(target: string): {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
  readonly hybridization: PrimerHybridizationPolicy | null;
  readonly savePoint: {
    readonly revision: number;
    readonly historyFingerprint: string | null;
  } | null;
  readonly manifestHybridization: PrimerHybridizationPolicy | null;
} {
  const parsed = readProjectFile(new Uint8Array(readFileSync(target)));
  if (!parsed.ok) {
    throw new Error(parsed.diagnostics.map((entry) => entry.message).join("; "));
  }
  const record = parsed.value.documents[0];
  if (record === undefined) throw new Error("project holds no document record");
  if ("kind" in record.document) throw new Error("project record is not a molecule");
  return {
    document: record.document,
    history: record.history,
    hybridization: record.hybridization ?? null,
    savePoint:
      record.savePoint === null
        ? null
        : {
            revision: record.savePoint.revision,
            historyFingerprint: record.savePoint.historyFingerprint,
          },
    manifestHybridization: parsed.value.manifest.documents[0]?.hybridization ?? null,
  };
}

function readGelRecord(target: string): {
  readonly document: GelDocument;
  readonly history: HistoryGraph | null;
  readonly hybridization: PrimerHybridizationPolicy | null;
} {
  const parsed = readProjectFile(new Uint8Array(readFileSync(target)));
  if (!parsed.ok) {
    throw new Error(parsed.diagnostics.map((entry) => entry.message).join("; "));
  }
  const record = parsed.value.documents[0];
  if (record === undefined) throw new Error("project holds no document record");
  if (!("kind" in record.document)) throw new Error("project record is not a gel");
  return {
    document: record.document,
    history: record.history,
    hybridization: record.hybridization ?? null,
  };
}

function richFixtureDocument(): MoleculeDocument {
  const base = JSON.parse(readFileSync(CIRCULAR_FIXTURE, "utf8")) as MoleculeDocument;
  const forward = base.primers[0];
  const reverse = base.primers[1];
  const translation = base.translations[0];
  if (forward === undefined || reverse === undefined || translation === undefined) {
    throw new Error("annotated circular fixture lost its primer or translation records");
  }
  const draft = {
    ...base,
    documentId: "hv12-fields-document",
    revision: 4,
    name: "HV12 Field Audit Vector",
    molecule: "dna",
    topology: "circular",
    strandedness: "double",
    primers: [
      {
        ...forward,
        id: "primer-field-forward",
        name: "Field forward primer",
        notes: "Persisted forward primer notes",
        color: "#123456",
        phosphorylated5Prime: true,
        dateAdded: "2026-02-03T04:05:06.000Z",
        metadata: {
          binding: { start: 10, end: 30, strand: "forward" },
          snapgene: {
            parsedName: "Field forward primer",
            parsedSequence: forward.sequence,
            bindingSite: { location: "10-29", boundStrand: "0" },
          },
          gibson: {
            role: "forward",
            tail: "TT",
            siteExtension: "GG",
            annealer: forward.sequence,
            overlapLength: 20,
            annealingTmCelsius: 58.25,
            overlapTmCelsius: 47.5,
            gcPercent: 55.5,
          },
          occurrenceId: "occ:field-forward",
        },
      },
      {
        ...reverse,
        id: "primer-field-reverse",
        name: "Field reverse primer",
        notes: "Persisted reverse primer notes",
        color: "#654321",
        phosphorylated5Prime: false,
        dateAdded: null,
        metadata: {
          binding: { start: 200, end: 220, strand: "reverse" },
          snapgene: {
            parsedName: "Field reverse primer",
            parsedSequence: reverse.sequence,
            bindingSite: { location: "199-219", boundStrand: "1" },
          },
          gibson: {
            role: "reverse",
            tail: "GGATCC",
            siteExtension: "AA",
            annealer: reverse.sequence,
            overlapLength: 20,
            annealingTmCelsius: 59.5,
            overlapTmCelsius: 48.25,
            gcPercent: 50,
          },
          occurrenceId: "occ:field-reverse",
        },
      },
    ],
    translations: [
      {
        ...translation,
        id: "translation-field-forward",
        notes: "Persisted forward translation",
        metadata: { audit: { direction: "forward", codonTable: 1 } },
      },
      {
        id: "translation-field-reverse",
        residues: "MKT*",
        source: { kind: "range", start: 180, end: 240 },
        frame: -2,
        codonTable: 11,
        sourceStrand: "reverse",
        notes: "Persisted reverse translation",
        metadata: { audit: { direction: "reverse", codonTable: 11 } },
      },
    ],
    editMarkers: [
      { kind: "insertion", span: { kind: "range", start: 12, end: 15 } },
      { kind: "substitution", span: { kind: "range", start: 44, end: 47 } },
      { kind: "deletion", span: { kind: "caret", start: 80, end: 80 } },
    ],
    methylation: { dam: true, dcm: true, ecoki: true },
    metadata: {
      ...base.metadata,
      properties: {
        description: "Persisted description",
        comments: "Persisted comments",
        author: "Field Audit",
        organism: "Escherichia coli",
        host: "DH5alpha",
        strain: "BW25113",
        sequenceClass: "synthetic",
        accession: "ACC-FIELD",
        code: "CODE-FIELD",
        natural: false,
        created: "2026.1.1",
        modified: "2026.1.2",
        references: [
          {
            title: "Field reference",
            authors: "Audit A",
            journal: "J Test",
            pubmedId: "123456",
          },
        ],
      },
      snapgene: {
        format: "snapgene-dna",
        hybridizationParams: {
          minContinuousMatchLen: "10",
          minMeltingTemperature: "40",
        },
        customMetadata: { keep: true },
      },
      audit: { nested: [1, { value: "kept" }] },
    },
    provenance: [
      {
        id: "prov-field-one",
        source: "fixture/annotated_circular.dna",
        timestamp: "2026-01-01T00:00:00Z",
        detail: {
          format: "snapgene-dna",
          nested: { count: 2, tags: ["alpha", "beta"] },
        },
      },
      {
        id: "prov-field-two",
        source: "manual audit note",
        timestamp: null,
        detail: {},
      },
    ],
  };
  return JSON.parse(JSON.stringify(draft)) as MoleculeDocument;
}

function rootHistory(document: MoleculeDocument): HistoryGraph {
  return {
    schemaVersion: 2,
    documentId: document.documentId,
    states: [
      {
        kind: "snapshot",
        availability: "available",
        stateId: "hv12-field-state",
        sourceId: "hv12-field-source",
        documentId: document.documentId,
        revision: document.revision,
        document,
      },
    ],
    events: [
      {
        id: "hv12-field-event",
        branchId: "hv12-field-branch",
        parents: [],
        children: [],
        operation: {
          operationId: "hv12-field-operation",
          label: "Imported field audit vector",
          parameters: {
            source: "annotated_circular fixture",
            retaining: { custom: ["list", 3, true] },
          },
          execution: { kind: "root" },
        },
        author: "HV12 Field Audit",
        timestamp: FIXTURE_TIME,
        revision: document.revision,
        inputs: [],
        outputStateIds: ["hv12-field-state"],
        legacyBlocks: [],
      },
    ],
    branches: [
      {
        id: "hv12-field-branch",
        name: "main",
        headEventId: "hv12-field-event",
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "hv12-field-branch",
    currentEventId: "hv12-field-event",
    currentStateId: "hv12-field-state",
  };
}

function writeRichProject(target: string, document: MoleculeDocument): void {
  const created = createProjectFile(
    {
      projectId: "hv12-field-audit-project",
      documents: [
        {
          document,
          history: rootHistory(document),
          hybridization: ORIGINAL_POLICY,
        },
      ],
    },
    { now: () => FIXTURE_TIME },
  );
  if (!created.ok) {
    throw new Error(created.diagnostics.map((entry) => entry.message).join("; "));
  }
  const written = writeProjectFile(created.value, { now: () => FIXTURE_TIME });
  if (!written.ok) {
    throw new Error(written.diagnostics.map((entry) => entry.message).join("; "));
  }
  writeFileSync(target, written.value);
}

// eslint-disable-next-line complexity -- one two-process field audit keeps the stored container, fresh descriptor and UI assertions on one path
test("reloads every persisted molecule field and the per-document primer policy in a fresh process", async () => {
  const workspace = createWorkspace();
  const projectPath = path.join(workspace.root, "field-audit.sdna");
  const fixtureDocument = richFixtureDocument();
  writeRichProject(projectPath, fixtureDocument);

  const first = await launch(workspace);
  try {
    await openFile(first.page, first.app, projectPath);
    await expect(first.page.getByTestId("document-tab")).toHaveCount(1);

    // Process one reads the non-default values from disk, not new-doc defaults.
    await expect(first.page.getByTestId("info-properties-strain")).toHaveValue("BW25113");
    await expect(first.page.getByTestId("info-properties-description")).toHaveValue(
      "Persisted description",
    );
    await expect(first.page.getByTestId("info-document-revision")).toHaveText("4");
    await expect(first.page.getByTestId("info-document-translations")).toHaveText("2");

    // Edit one ordinary document field and save it with the full document.
    await first.page.getByTestId("info-properties-strain").fill("DH10B");
    await first.page
      .getByTestId("info-properties-description")
      .fill("Fresh process edited description");
    await first.page.getByTestId("info-properties-apply").click();
    await expect(first.page.getByTestId("info-document-revision")).toHaveText("5");
    const historyBeforePolicy = await infoText(first.page, "info-document-history");

    // The policy is stored separately from document metadata and revision.
    await (await menuItem(first.page, "Primers", "Hybridization Parameters…")).click();
    const dialog = first.page.getByTestId("hybridization-parameters-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("hybridization-override")).toBeChecked();
    await expect(dialog.getByTestId("preference-document-hybridization-anchoring")).toHaveValue(
      "5-prime",
    );
    await expect(dialog.getByTestId("preference-document-hybridization-mismatch")).toHaveValue(
      "single-isolated",
    );
    await expect(dialog.getByTestId("preference-document-hybridization-bases")).toHaveValue("14");
    await expect(dialog.getByTestId("preference-document-hybridization-tm")).toHaveValue("42");
    await dialog.getByTestId("preference-document-hybridization-anchoring").selectOption("3-prime");
    await dialog.getByTestId("preference-document-hybridization-mismatch").selectOption("exact");
    await dialog.getByTestId("preference-document-hybridization-bases").fill("12");
    await dialog.getByTestId("preference-document-hybridization-tm").fill("");
    await dialog.getByTestId("hybridization-save").click();
    await expect(dialog).toHaveCount(0);
    await expect(first.page.getByTestId("info-document-revision")).toHaveText("5");
    expect(await infoText(first.page, "info-document-history")).toBe(historyBeforePolicy);

    await first.page.keyboard.press("Control+s");
    await expect(first.page.getByTestId("info-document-dirty")).toHaveText("saved");
  } finally {
    await forceExit(first.app);
  }

  const stored = readMoleculeRecord(projectPath);
  const storedDocument = stored.document;
  expect(storedDocument).toMatchObject({
    documentId: "hv12-fields-document",
    revision: 5,
    name: "HV12 Field Audit Vector",
    molecule: "dna",
    topology: "circular",
    strandedness: "double",
    residues: fixtureDocument.residues,
  });
  expect(storedDocument.features).toEqual(fixtureDocument.features);
  expect(storedDocument.primers).toEqual(fixtureDocument.primers);
  expect(storedDocument.translations).toEqual(fixtureDocument.translations);
  expect(storedDocument.editMarkers).toEqual(fixtureDocument.editMarkers);
  expect(storedDocument.methylation).toEqual(fixtureDocument.methylation);
  expect(storedDocument.provenance).toEqual(fixtureDocument.provenance);
  expect(storedDocument.metadata).toEqual({
    ...fixtureDocument.metadata,
    properties: {
      ...(fixtureDocument.metadata["properties"] as Record<string, unknown>),
      strain: "DH10B",
      description: "Fresh process edited description",
    },
  });
  expect(stored.history).not.toBeNull();
  expect(stored.history?.events.map((event) => event.operation.label)).toEqual(
    expect.arrayContaining(["Imported field audit vector"]),
  );
  expect(stored.history?.events.length).toBeGreaterThan(1);
  expect(
    stored.history?.events.find((event) => event.id === stored.history?.currentEventId)?.revision,
  ).toBe(storedDocument.revision);
  expect(stored.hybridization).toEqual(UPDATED_POLICY);
  expect(stored.manifestHybridization).toEqual(UPDATED_POLICY);
  expect(stored.savePoint?.revision).toBe(storedDocument.revision);
  expect(stored.savePoint?.historyFingerprint).toBe(historyFingerprint(stored.history));

  const second = await launch(workspace);
  try {
    const opened = await bridgeOpenMolecule(second.page, second.app, projectPath);
    expect(opened).toMatchObject({
      ok: true,
      formatId: "opengene-project",
      recovered: false,
      savedRevision: storedDocument.revision,
      savedHistoryFingerprint: historyFingerprint(stored.history),
      hybridizationPolicy: UPDATED_POLICY,
    });
    if (!opened.ok || opened.document === undefined) {
      throw new Error(opened.message ?? "fresh process did not open the project");
    }
    expect(opened.document).toEqual(storedDocument);
    expect(opened.history).toEqual(stored.history);
    expect(opened.document.schemaVersion).toBe(1);
    expect(opened.document.editMarkers).toHaveLength(3);
    expect(opened.document.translations).toHaveLength(2);
    expect(opened.document.primers[0]?.metadata["gibson"]).toEqual({
      role: "forward",
      tail: "TT",
      siteExtension: "GG",
      annealer: fixtureDocument.primers[0]?.sequence,
      overlapLength: 20,
      annealingTmCelsius: 58.25,
      overlapTmCelsius: 47.5,
      gcPercent: 55.5,
    });
    expect(opened.document.metadata).toMatchObject({
      snapgene: {
        hybridizationParams: {
          minContinuousMatchLen: "10",
          minMeltingTemperature: "40",
        },
      },
    });

    expect(await bridgeClose(second.page, opened.documentId ?? "")).toBe(true);
    await openFile(second.page, second.app, projectPath);
    await expect(second.page.getByTestId("info-properties-strain")).toHaveValue("DH10B");
    await expect(second.page.getByTestId("info-properties-description")).toHaveValue(
      "Fresh process edited description",
    );
    await expect(second.page.getByTestId("info-document-revision")).toHaveText("5");
    await (await menuItem(second.page, "Primers", "Hybridization Parameters…")).click();
    const reopenedDialog = second.page.getByTestId("hybridization-parameters-dialog");
    await expect(reopenedDialog.getByTestId("hybridization-override")).toBeChecked();
    await expect(
      reopenedDialog.getByTestId("preference-document-hybridization-anchoring"),
    ).toHaveValue("3-prime");
    await expect(
      reopenedDialog.getByTestId("preference-document-hybridization-mismatch"),
    ).toHaveValue("exact");
    await expect(reopenedDialog.getByTestId("preference-document-hybridization-bases")).toHaveValue(
      "12",
    );
    await expect(reopenedDialog.getByTestId("preference-document-hybridization-tm")).toHaveValue(
      "",
    );
  } finally {
    await forceExit(second.app);
    removeWorkspace(workspace);
  }
});

test("reloads non-default gel document fields in a fresh process", async () => {
  const workspace = createWorkspace();
  const source = path.join(workspace.root, "gel-source.dna");
  const projectPath = path.join(workspace.root, "gel-fields.sdna");
  writeFileSync(source, readFileSync(DNA_SOURCE_FIXTURE));

  const first = await launch(workspace);
  try {
    await openFile(first.page, first.app, source);
    await expect(first.page.getByTestId("document-tab")).toHaveCount(1);
    await (await menuItem(first.page, "Tools", "Simulate Agarose Gel…")).click();
    const createDialog = first.page.getByTestId("gel-create-dialog");
    await expect(createDialog).toBeVisible();
    await createDialog.getByTestId("gel-create-name").fill("HV12 Gel Fields");
    await createDialog.getByTestId("gel-create-choose").click();
    await createDialog.getByTestId("gel-create-choose-open").click();
    await createDialog.getByTestId("gel-create-open-document").first().click();
    await createDialog.getByTestId("gel-create-submit").click();
    await expect(createDialog).toHaveCount(0);
    await expect(first.page.getByTestId("gel-tab")).toHaveCount(1);

    await expect(first.page.getByTestId("gel-buffer")).toHaveText("TBE");
    await expect(first.page.getByTestId("gel-agarose")).toHaveValue("1.0");
    await expect(first.page.getByTestId("gel-ladder")).toHaveValue("1 kb DNA Ladder");

    await first.page.getByTestId("gel-buffer").click();
    await expect(first.page.getByTestId("gel-buffer")).toHaveText("TAE");
    await first.page.getByTestId("gel-agarose").fill("1.5");
    await expect(first.page.getByTestId("gel-agarose")).toHaveValue("1.5");
    await chooseSearchOption(first.page, "gel-ladder", "100 bp", "100 bp DNA Ladder");
    await expect(first.page.getByTestId("gel-ladder")).toHaveValue("100 bp DNA Ladder");
    await first.page.getByTestId("gel-lane-label").fill("Non-default sample lane");

    await setSeamPath(first.app, "setNextSavePath", projectPath);
    await first.page.getByTestId("gel-save").click();
    await expect.poll(() => existsSync(projectPath)).toBe(true);
    await expect(first.page.getByTestId("gel-view-name")).toContainText("saved");
  } finally {
    await forceExit(first.app);
  }

  const stored = readGelRecord(projectPath);
  expect(stored.document).toMatchObject({
    kind: "gel",
    name: "HV12 Gel Fields.gel",
    buffer: "TAE",
    agarosePercent: 1.5,
    markerLadderId: "100 bp DNA Ladder",
  });
  expect(stored.document.lanes.map((lane) => lane.kind)).toEqual(["marker", "sample"]);
  expect(stored.document.lanes.find((lane) => lane.kind === "sample")?.label).toBe(
    "Non-default sample lane",
  );
  expect(stored.history).toBeNull();
  expect(stored.hybridization).toBeNull();

  const second = await launch(workspace);
  try {
    const opened = await bridgeOpenGel(second.page, second.app, projectPath);
    expect(opened).toMatchObject({
      ok: true,
      kind: "gel",
      formatId: "opengene-project",
      savedRevision: stored.document.revision,
    });
    if (!opened.ok || opened.document === undefined) {
      throw new Error(opened.message ?? "fresh process did not open the gel project");
    }
    expect(opened.document).toEqual(stored.document);
    expect(await bridgeClose(second.page, opened.documentId ?? "")).toBe(true);

    await openFile(second.page, second.app, projectPath);
    await expect(second.page.getByTestId("gel-tab")).toHaveCount(1);
    await expect(second.page.getByTestId("gel-buffer")).toHaveText("TAE");
    await expect(second.page.getByTestId("gel-agarose")).toHaveValue("1.5");
    await expect(second.page.getByTestId("gel-ladder")).toHaveValue("100 bp DNA Ladder");
    await expect(second.page.getByTestId("gel-lane-label")).toHaveValue("Non-default sample lane");
  } finally {
    await forceExit(second.app);
    removeWorkspace(workspace);
  }
});

test("reloads RNA and plain-text molecule projects in a fresh process", async () => {
  const workspace = createWorkspace();
  const rnaProject = path.join(workspace.root, "rna-fields.sdna");
  const plainSource = path.join(workspace.root, "plain-source.txt");
  const plainProject = path.join(workspace.root, "plain-fields.sdna");
  writeFileSync(plainSource, "MOLECULE: DNA\nACGTACGTACGT\n");
  const rnaSequence = "AUGCAAAUCCGGGUUACGU";

  const first = await launch(workspace);
  try {
    await (await menuItem(first.page, "File", /^New DNA or RNA File/)).click();
    const dialog = first.page.getByTestId("new-document-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("new-document-name").fill("HV12 RNA Fields");
    await dialog.getByTestId("new-document-molecule").selectOption("rna");
    await dialog.getByTestId("new-document-topology").selectOption("linear");
    await dialog.getByTestId("new-document-sequence").fill(rnaSequence);
    await dialog.getByTestId("new-document-create").click();
    await expect(dialog).toHaveCount(0);
    await setSeamPath(first.app, "setNextSavePath", rnaProject);
    await first.page.keyboard.press("Control+Shift+s");
    await expect.poll(() => existsSync(rnaProject)).toBe(true);
    await expect(first.page.getByTestId("info-document-dirty")).toHaveText("saved");
    await first.page.keyboard.press("Control+w");
    await expect(first.page.getByTestId("document-tab")).toHaveCount(0);

    await openFile(first.page, first.app, plainSource);
    await expect(first.page.getByTestId("document-tab")).toHaveCount(1);
    await setSeamPath(first.app, "setNextSavePath", plainProject);
    await first.page.keyboard.press("Control+Shift+s");
    await expect.poll(() => existsSync(plainProject)).toBe(true);
    await expect(first.page.getByTestId("info-document-dirty")).toHaveText("saved");
  } finally {
    await forceExit(first.app);
  }

  const storedRna = readMoleculeRecord(rnaProject);
  expect(storedRna.document).toMatchObject({
    name: "HV12 RNA Fields",
    molecule: "rna",
    topology: "linear",
    strandedness: "single",
    residues: rnaSequence,
    revision: 0,
  });
  expect(storedRna.history).not.toBeNull();
  expect(storedRna.hybridization).toBeNull();

  const storedPlain = readMoleculeRecord(plainProject);
  expect(storedPlain.document).toMatchObject({
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: "ACGTACGTACGT",
    revision: 0,
  });
  expect(storedPlain.hybridization).toBeNull();

  const second = await launch(workspace);
  try {
    const rna = await bridgeOpenMolecule(second.page, second.app, rnaProject);
    expect(rna).toMatchObject({
      ok: true,
      formatId: "opengene-project",
      recovered: false,
      savedRevision: 0,
      savedHistoryFingerprint: historyFingerprint(storedRna.history),
      hybridizationPolicy: null,
    });
    if (!rna.ok || rna.document === undefined) {
      throw new Error(rna.message ?? "fresh process did not open the RNA project");
    }
    expect(rna.document).toEqual(storedRna.document);
    expect(rna.history).toEqual(storedRna.history);
    expect(await bridgeClose(second.page, rna.documentId ?? "")).toBe(true);

    const plain = await bridgeOpenMolecule(second.page, second.app, plainProject);
    expect(plain).toMatchObject({
      ok: true,
      formatId: "opengene-project",
      recovered: false,
      savedRevision: 0,
      savedHistoryFingerprint: historyFingerprint(storedPlain.history),
      hybridizationPolicy: null,
    });
    if (!plain.ok || plain.document === undefined) {
      throw new Error(plain.message ?? "fresh process did not open the plain-text project");
    }
    expect(plain.document).toEqual(storedPlain.document);
    expect(plain.history).toEqual(storedPlain.history);
    expect(await bridgeClose(second.page, plain.documentId ?? "")).toBe(true);

    await openFile(second.page, second.app, rnaProject);
    await expect(second.page.getByTestId("document-tab")).toHaveCount(1);
    await expect(second.page.getByTestId("info-document-length")).toContainText(
      String(rnaSequence.length),
    );
    await expect(second.page.getByTestId("ove-refusal-map")).toContainText(
      "RNA documents have no OVE surface yet",
    );
  } finally {
    await forceExit(second.app);
    removeWorkspace(workspace);
  }
});
