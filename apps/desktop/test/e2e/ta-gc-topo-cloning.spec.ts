/**
 * TA / GC / TOPO physical-end cloning real-Electron flows.
 *
 * The fixtures are synthetic linear GenBank documents with asymmetric flanks
 * and features whose terminal residues never match the declared overhang, so
 * the test fails if the wizard infers an end from a terminal base. Every run
 * drives the real Actions submenus, explicit end declaration, the in-process
 * `ta-cloning`, `gc-cloning`, `topo-ta-cloning`, `topo-blunt-cloning` or
 * `topo-directional-cloning` operation, candidate choice, creation, History,
 * annotations and `.sdna` save/reopen. Refusal, cancel, circular-source,
 * compact and dark states are exercised too.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { forceExit } from "./force-exit";

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "ta-gc-topo-cloning-e2e";
const WINDOW_SIZE = { width: 1280, height: 800 } as const;
const COMPACT_SIZE = { width: 960, height: 640 } as const;

const VECTOR_NAME = "PC_VECTOR";
const INSERT_NAME = "PC_INSERT";
const CIRCULAR_NAME = "PC_CIRCULAR";
const VECTOR_FEATURE = "VEC_MARK";
const INSERT_FEATURE = "INS_CDS";

type PhysicalCloningModeKey = "ta" | "gc" | "topo-ta" | "topo-blunt" | "topo-directional";

interface ModeSequences {
  readonly vector: string;
  readonly insert: string;
  readonly forward: string;
  readonly reverse: string;
}

/**
 * Mode-specific 20 bp vectors and 18 bp inserts. Right-end 3' overhang bases
 * match the prepared top-strand suffix (3'-T/A for TA, 3'-C/G for GC), the
 * directional insert begins with its 5' CACC extension, and blunt ends ignore
 * terminal letters. Expected products are hand-derived from the corrected
 * physical rules: reverse inserts strip the right 3' suffix, reverse-complement
 * the paired region and retain the old left 3' overhang at the new right end;
 * blunt inserts reverse-complement whole; directional returns forward only.
 */
const MODE_SEQUENCES: Readonly<Record<PhysicalCloningModeKey, ModeSequences>> = {
  ta: {
    vector: "AACCGGTTAGCGTAAGCTTT",
    insert: "GATTACAGTCGGCATTAA",
    forward: "AACCGGTTAGCGTAAGCTTTGATTACAGTCGGCATTAA",
    reverse: "AACCGGTTAGCGTAAGCTTTTAATGCCGACTGTAATCA",
  },
  gc: {
    vector: "AACCGGTTAGCGTAAGCTTC",
    insert: "GATTACAGTCGGCATTAG",
    forward: "AACCGGTTAGCGTAAGCTTCGATTACAGTCGGCATTAG",
    reverse: "AACCGGTTAGCGTAAGCTTCTAATGCCGACTGTAATCG",
  },
  "topo-ta": {
    vector: "AACCGGTTAGCGTAAGCTTT",
    insert: "GATTACAGTCGGCATTAA",
    forward: "AACCGGTTAGCGTAAGCTTTGATTACAGTCGGCATTAA",
    reverse: "AACCGGTTAGCGTAAGCTTTTAATGCCGACTGTAATCA",
  },
  "topo-blunt": {
    vector: "AACCGGTTAGCGTAAGCTTA",
    insert: "GATTACAGTCGGCATTAC",
    forward: "AACCGGTTAGCGTAAGCTTAGATTACAGTCGGCATTAC",
    reverse: "AACCGGTTAGCGTAAGCTTAGTAATGCCGACTGTAATC",
  },
  "topo-directional": {
    vector: "AACCGGTTAGCGTAAGCTTG",
    insert: "CACCGATTACAGTCGGCA",
    forward: "AACCGGTTAGCGTAAGCTTGCACCGATTACAGTCGGCA",
    reverse: "AACCGGTTAGCGTAAGCTTGCACCGATTACAGTCGGCA",
  },
};

const VECTOR_LENGTH = 20;
const INSERT_LENGTH = 18;
const PRODUCT_LENGTH = VECTOR_LENGTH + INSERT_LENGTH;
const VECTOR_FEATURE_SPAN = "0–8";
const FORWARD_INSERT_SPAN = "24–32";
const REVERSE_INSERT_SPAN = "26–34";

interface ModeCase {
  readonly mode: PhysicalCloningModeKey;
  readonly parentLabel: string;
  readonly itemLabel: string;
  readonly title: string;
  readonly historyLabel: string;
  readonly operation: string;
  readonly productTag: string;
  readonly orientation: 0 | 1;
  readonly single: boolean;
  readonly customEnds: boolean;
}

const MODES: readonly ModeCase[] = [
  {
    mode: "ta",
    parentLabel: "TA or GC Cloning",
    itemLabel: "TA Cloning…",
    title: "TA Cloning",
    historyLabel: "TA CLONING",
    operation: "ta-cloning",
    productTag: "TA cloning",
    orientation: 0,
    single: false,
    customEnds: false,
  },
  {
    mode: "gc",
    parentLabel: "TA or GC Cloning",
    itemLabel: "GC Cloning…",
    title: "GC Cloning",
    historyLabel: "GC CLONING",
    operation: "gc-cloning",
    productTag: "GC cloning",
    orientation: 1,
    single: false,
    customEnds: true,
  },
  {
    mode: "topo-ta",
    parentLabel: "TOPO Cloning",
    itemLabel: "TA TOPO Cloning…",
    title: "TOPO TA Cloning",
    historyLabel: "TOPO TA CLONING",
    operation: "topo-ta-cloning",
    productTag: "TOPO TA cloning",
    orientation: 0,
    single: false,
    customEnds: false,
  },
  {
    mode: "topo-blunt",
    parentLabel: "TOPO Cloning",
    itemLabel: "Blunt TOPO Cloning…",
    title: "TOPO Blunt Cloning",
    historyLabel: "TOPO BLUNT CLONING",
    operation: "topo-blunt-cloning",
    productTag: "TOPO blunt cloning",
    orientation: 1,
    single: false,
    customEnds: false,
  },
  {
    mode: "topo-directional",
    parentLabel: "TOPO Cloning",
    itemLabel: "Directional TOPO Cloning…",
    title: "Directional TOPO Cloning",
    historyLabel: "TOPO DIRECTIONAL CLONING",
    operation: "topo-directional-cloning",
    productTag: "TOPO directional cloning",
    orientation: 0,
    single: true,
    customEnds: false,
  },
];

interface Workspace {
  readonly root: string;
  readonly vector: string;
  readonly insert: string;
  readonly circular: string;
}

interface GenbankFeature {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly label: string;
}

function genbank(
  name: string,
  topology: "linear" | "circular",
  residues: string,
  features: readonly GenbankFeature[],
): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    const chunk =
      residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    origin.push(`${String(index + 1).padStart(9)} ${chunk.join(" ")}`);
  }
  const featureLines = features.flatMap((feature) => [
    `     ${feature.type.padEnd(16)}${String(feature.start)}..${String(feature.end)}`,
    `                     /label="${feature.label}"`,
  ]);
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 20-DEC-2026`,
    "DEFINITION  Physical-end cloning synthetic fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(mode: PhysicalCloningModeKey = "ta"): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-physical-cloning-"));
  const vector = path.join(root, "pc-vector.gb");
  const insert = path.join(root, "pc-insert.gb");
  const circular = path.join(root, "pc-circular.gb");
  const sequences = MODE_SEQUENCES[mode];
  writeFileSync(
    vector,
    genbank(VECTOR_NAME, "linear", sequences.vector, [
      { type: "misc_feature", start: 1, end: 8, label: VECTOR_FEATURE },
    ]),
    "utf8",
  );
  writeFileSync(
    insert,
    genbank(INSERT_NAME, "linear", sequences.insert, [
      { type: "CDS", start: 5, end: 12, label: INSERT_FEATURE },
    ]),
    "utf8",
  );
  writeFileSync(
    circular,
    genbank(CIRCULAR_NAME, "circular", MODE_SEQUENCES.ta.vector, [
      { type: "misc_feature", start: 1, end: 8, label: VECTOR_FEATURE },
    ]),
    "utf8",
  );
  return { root, vector, insert, circular };
}

function launchEnvironment(userDataDir: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

async function launch(
  workspace: Workspace,
  size: { readonly width: number; readonly height: number } = WINDOW_SIZE,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(path.join(workspace.root, "user-data")),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  await app.evaluate(({ BrowserWindow }, nextSize) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
    window?.setSize(nextSize.width, nextSize.height);
  }, size);
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(size.width);
  return { app, page };
}

type Seam = {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
};

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
        .__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFileThroughSeam(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: "Save As…", exact: true })
    .click();
  await expect.poll(() => existsSync(target)).toBe(true);
  await expect(page.getByTestId("status-document-save")).toContainText("Saved");
}

async function activateDocument(page: Page, name: string): Promise<void> {
  const tab = page.getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

async function openView(
  page: Page,
  view: "Map" | "Features" | "History" | "Primers" | "Sequence",
): Promise<void> {
  await page.getByRole("tab", { name: view, exact: true }).click();
}

async function openPhysicalCloning(
  page: Page,
  parentLabel: string,
  itemLabel: string,
): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const entry = menu.getByRole("menuitem", { name: parentLabel, exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  await page
    .getByRole("menu", { name: parentLabel })
    .getByRole("menuitem", { name: itemLabel, exact: true })
    .click();
  const dialog = page.getByTestId("physical-cloning-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function optionValueFor(dialog: Locator, testId: string, name: string): Promise<string> {
  const value = await dialog
    .getByTestId(testId)
    .locator("option", { hasText: name })
    .first()
    .getAttribute("value");
  expect(value).not.toBeNull();
  return value!;
}

async function declareCustom(
  dialog: Locator,
  role: "vector" | "insert",
  leftKind: "3'" | "5'" | "blunt",
  leftSequence: string,
  rightKind: "3'" | "5'" | "blunt",
  rightSequence: string,
): Promise<void> {
  await dialog.getByTestId(`physical-cloning-${role}-left-end-kind`).selectOption(leftKind);
  if (leftKind !== "blunt") {
    await dialog.getByTestId(`physical-cloning-${role}-left-end-sequence`).fill(leftSequence);
  }
  await dialog.getByTestId(`physical-cloning-${role}-right-end-kind`).selectOption(rightKind);
  if (rightKind !== "blunt") {
    await dialog.getByTestId(`physical-cloning-${role}-right-end-sequence`).fill(rightSequence);
  }
  await dialog.getByTestId(`physical-cloning-${role}-declare`).click();
  await expect(dialog.getByTestId(`physical-cloning-${role}-declared-status`)).toContainText(
    "Declared ends:",
  );
}

async function declareByPreset(dialog: Locator, role: "vector" | "insert"): Promise<void> {
  await dialog.getByTestId(`physical-cloning-${role}-preset`).click();
  await expect(dialog.getByTestId(`physical-cloning-${role}-declared-status`)).toContainText(
    "Declared ends:",
  );
}

async function renderedSequence(page: Page): Promise<string> {
  return page.evaluate(() => {
    const node = document.querySelector('.ove-surface--active[data-panel="sequence"] .veRowView');
    if (node === null) throw new Error("sequence row is not mounted");
    const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    if (fiberKey === undefined) throw new Error("sequence row has no React fiber");
    interface Fiber {
      readonly memoizedProps?: {
        readonly sequence?: unknown;
        readonly sequenceData?: { readonly sequence?: unknown };
      };
      readonly return?: Fiber | null;
    }
    const sequenceOf = (fiber: Fiber): string | null => {
      const candidate =
        fiber.memoizedProps?.sequence ?? fiber.memoizedProps?.sequenceData?.sequence;
      return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    };
    let fiber = (node as unknown as Record<string, unknown>)[fiberKey] as Fiber | null;
    while (fiber !== null && fiber !== undefined) {
      const sequence = sequenceOf(fiber);
      if (sequence !== null) return sequence;
      fiber = fiber.return ?? null;
    }
    throw new Error("sequence row has no sequence prop");
  });
}

interface Facts {
  readonly length: string;
  readonly topology: string;
  readonly features: string;
  readonly primers: string;
  readonly history: string;
  readonly revision: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      topology: text("info-document-topology"),
      features: text("info-document-features"),
      primers: text("info-document-primers"),
      history: text("info-document-history"),
      revision: text("info-document-revision"),
    };
  });
}

interface Snapshot {
  readonly residues: string;
  readonly facts: Facts;
  readonly features: readonly {
    readonly name: string;
    readonly location: string;
    readonly row: string;
  }[];
  readonly history: readonly string[];
}

async function captureProduct(page: Page): Promise<Snapshot> {
  const base = await facts(page);
  await openView(page, "Sequence");
  const residues = await renderedSequence(page);
  await openView(page, "Features");
  const rows = page.getByTestId("features-table").getByTestId("features-table-row");
  const count = await rows.count();
  const features: { name: string; location: string; row: string }[] = [];
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    features.push({
      name: ((await row.getByTestId("feature-name").textContent()) ?? "").trim(),
      location: ((await row.getByTestId("feature-location").textContent()) ?? "").trim(),
      row: ((await row.textContent()) ?? "").trim(),
    });
  }
  await openView(page, "History");
  const history = await page.getByTestId("history-label").allTextContents();
  return { residues, facts: base, features, history };
}

async function selectHistoryNode(page: Page, pattern: RegExp): Promise<void> {
  const labels = await page.getByTestId("history-label").allTextContents();
  const index = labels.findIndex((label) => pattern.test(label));
  expect(index, `no History node matching ${String(pattern)}`).toBeGreaterThanOrEqual(0);
  await page.getByTestId("history-event").nth(index).click();
}

async function prepareMode(dialog: Locator, spec: ModeCase): Promise<void> {
  if (spec.customEnds) {
    await declareCustom(dialog, "vector", "3'", "C", "3'", "C");
  } else {
    await declareByPreset(dialog, "vector");
  }
  await dialog.getByTestId("physical-cloning-tab-fragment").click();
  const insertValue = await optionValueFor(dialog, "physical-cloning-insert-source", INSERT_NAME);
  await dialog.getByTestId("physical-cloning-insert-source").selectOption(insertValue);
  await expect(dialog.getByTestId("physical-cloning-insert-document")).toContainText(INSERT_NAME);
  if (spec.customEnds) {
    await declareCustom(dialog, "insert", "3'", "G", "3'", "G");
  } else {
    await declareByPreset(dialog, "insert");
  }
}

async function selectCandidate(dialog: Locator, spec: ModeCase): Promise<string> {
  await dialog.getByTestId("physical-cloning-tab-product").click();
  if (spec.single) {
    await expect(dialog.getByTestId("physical-cloning-single-candidate")).toBeVisible();
    await expect(dialog.getByTestId("physical-cloning-candidate-0")).toHaveCount(0);
    await expect(dialog.getByTestId("physical-cloning-orientation")).toHaveCount(0);
  } else {
    await expect(dialog.getByTestId("physical-cloning-candidate-0")).toBeVisible();
    await expect(dialog.getByTestId("physical-cloning-candidate-1")).toBeVisible();
    await expect(dialog.getByTestId("physical-cloning-product-create")).toBeDisabled();
    await dialog.getByTestId(`physical-cloning-candidate-${String(spec.orientation)}`).click();
    if (spec.orientation === 1) {
      await expect(dialog.getByTestId("physical-cloning-orientation")).toHaveAttribute(
        "data-orientation",
        "-",
      );
    }
  }
  const orientationLabel = spec.orientation === 1 ? "reverse" : "forward";
  const defaultName = `${INSERT_NAME} in ${VECTOR_NAME} (${spec.productTag}, ${orientationLabel})`;
  await expect(dialog.getByTestId("physical-cloning-product-name")).toHaveValue(defaultName);
  return defaultName;
}

for (const spec of MODES) {
  test(`${spec.title} creates the exact product, annotations, History and survives .sdna save/reopen`, async () => {
    const workspace = createWorkspace(spec.mode);
    const sequences = MODE_SEQUENCES[spec.mode];
    const { app, page } = await launch(workspace);
    try {
      await openFileThroughSeam(page, app, workspace.vector, 1);
      await openFileThroughSeam(page, app, workspace.insert, 2);
      await activateDocument(page, VECTOR_NAME);
      const sourceFacts = { vector: await facts(page) };

      const dialog = await openPhysicalCloning(page, spec.parentLabel, spec.itemLabel);
      await expect(dialog).toContainText(spec.title);
      await prepareMode(dialog, spec);
      const defaultName = await selectCandidate(dialog, spec);
      const productName = spec.mode === "ta" ? "TA forward clone" : defaultName;
      if (spec.mode === "ta") {
        await dialog.getByTestId("physical-cloning-product-name").fill(productName);
      }

      await expect(dialog.getByTestId("physical-cloning-candidate-summary")).toContainText(
        `${String(PRODUCT_LENGTH)} bp`,
      );
      await expect(dialog.getByTestId("physical-cloning-annotation-summary")).toContainText(
        "2 mapped",
      );
      await expect(dialog.getByTestId("physical-cloning-product-create")).toBeEnabled();
      await dialog.getByTestId("physical-cloning-product-create").click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("document-tab")).toHaveCount(3);
      await expect(page.getByRole("tab", { name: productName, exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );

      const expectedResidues = spec.orientation === 1 ? sequences.reverse : sequences.forward;
      const created = await facts(page);
      expect(created.length).toBe(`${String(PRODUCT_LENGTH)} bp`);
      expect(created.topology).toBe("circular");
      expect(created.features).toBe("2");
      expect(created.primers).toBe("0");
      expect(created.history).toBe("1");
      expect(created.revision).toBe("0");

      await openView(page, "Sequence");
      expect(await renderedSequence(page)).toBe(expectedResidues);

      await openView(page, "Features");
      const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
      await expect(featureRows).toHaveCount(2);
      const vectorRow = featureRows.filter({ hasText: VECTOR_FEATURE });
      await expect(vectorRow.getByTestId("feature-location")).toHaveText(VECTOR_FEATURE_SPAN);
      const insertRow = featureRows.filter({ hasText: INSERT_FEATURE });
      await expect(insertRow.getByTestId("feature-location")).toHaveText(
        spec.orientation === 1 ? REVERSE_INSERT_SPAN : FORWARD_INSERT_SPAN,
      );
      await expect(insertRow).toContainText(spec.orientation === 1 ? "reverse" : "forward");

      await openView(page, "History");
      const labels = await page.getByTestId("history-label").allTextContents();
      expect(labels).toEqual([spec.historyLabel]);
      await selectHistoryNode(page, new RegExp(`^${spec.historyLabel}$`, "u"));
      const parameters = page.getByTestId("inspector-history-parameters");
      await expect(parameters).toContainText(spec.operation);
      await expect(parameters).toContainText(spec.mode);
      await expect(parameters).toContainText(VECTOR_NAME);
      await expect(parameters).toContainText(INSERT_NAME);
      await expect(parameters).toContainText(spec.orientation === 1 ? "reverse" : "forward");
      await expect(parameters).toContainText(String(PRODUCT_LENGTH));

      const before = await captureProduct(page);
      const savedPath = path.join(workspace.root, `${spec.mode}-product.sdna`);
      await saveAs(page, app, savedPath);
      await page.getByRole("button", { name: `Close ${productName}` }).click();
      await expect(page.getByTestId("document-tab")).toHaveCount(2);
      await openFileThroughSeam(page, app, savedPath, 3);
      await activateDocument(page, productName);
      const after = await captureProduct(page);
      expect(after).toEqual(before);
      expect(after.residues).toBe(expectedResidues);
      expect(after.facts.history).toBe("1");
      expect(after.features.map((feature) => feature.location)).toEqual([
        VECTOR_FEATURE_SPAN,
        spec.orientation === 1 ? REVERSE_INSERT_SPAN : FORWARD_INSERT_SPAN,
      ]);

      // Source documents remain unchanged at their original revision.
      await activateDocument(page, VECTOR_NAME);
      expect((await facts(page)).revision).toBe(sourceFacts.vector.revision);
    } finally {
      await forceExit(app);
      rmSync(workspace.root, { recursive: true, force: true });
    }
  });
}

test("refuses a raw circular source with explicit linearisation routes and cancels without creation", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFileThroughSeam(page, app, workspace.circular, 1);
    await openFileThroughSeam(page, app, workspace.insert, 2);
    await activateDocument(page, CIRCULAR_NAME);
    const before = await facts(page);
    const dialog = await openPhysicalCloning(page, "TA or GC Cloning", "TA Cloning…");
    const refusal = dialog.getByTestId("physical-cloning-vector-source-refusal");
    await expect(refusal).toBeVisible();
    await expect(refusal).toContainText("physical-cloning.source.circular");
    await expect(refusal).toContainText("Digest into Fragments");
    await expect(refusal).toContainText("PCR");
    await expect(refusal).toContainText("Set Topology to linear");
    await expect(dialog.getByTestId("physical-cloning-vector-declare")).toHaveCount(0);
    await expect(dialog.getByTestId("physical-cloning-product-create")).toBeDisabled();
    await dialog.getByTestId("physical-cloning-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    expect(await facts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("passes a science end refusal through verbatim and recovers after declaring the right ends", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFileThroughSeam(page, app, workspace.vector, 1);
    await openFileThroughSeam(page, app, workspace.insert, 2);
    await activateDocument(page, VECTOR_NAME);
    const dialog = await openPhysicalCloning(page, "TA or GC Cloning", "TA Cloning…");
    await declareByPreset(dialog, "vector");
    await dialog.getByTestId("physical-cloning-tab-fragment").click();
    const insertValue = await optionValueFor(dialog, "physical-cloning-insert-source", INSERT_NAME);
    await dialog.getByTestId("physical-cloning-insert-source").selectOption(insertValue);
    // Explicitly declare 3'-T on the insert instead of the TA 3'-A end.
    await declareCustom(dialog, "insert", "3'", "T", "3'", "T");

    await dialog.getByTestId("physical-cloning-tab-product").click();
    const blocker = dialog.getByTestId("physical-cloning-blocker");
    await expect(blocker).toBeVisible();
    await expect(blocker).toHaveAttribute("data-science-refusal", "true");
    await expect(dialog.getByTestId("physical-cloning-blocker-code")).toHaveText(
      "science.ta-cloning.insert-end-letter",
    );
    await expect(blocker).toContainText(
      "Both insert ends must be 3'-A for TA cloning, received 3'-T",
    );
    await expect(dialog.getByTestId("physical-cloning-product-create")).toBeDisabled();

    await dialog.getByTestId("physical-cloning-tab-fragment").click();
    await declareByPreset(dialog, "insert");
    await dialog.getByTestId("physical-cloning-tab-product").click();
    await expect(dialog.getByTestId("physical-cloning-candidate-0")).toBeVisible();
    await dialog.getByTestId("physical-cloning-candidate-0").click();
    await expect(dialog.getByTestId("physical-cloning-blocker")).toHaveCount(0);
    await expect(dialog.getByTestId("physical-cloning-product-create")).toBeEnabled();
    await dialog.getByTestId("physical-cloning-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("keeps the physical-cloning workspace usable at the compact 960x640 dark layout", async () => {
  const workspace = createWorkspace("topo-ta");
  const { app, page } = await launch(workspace, COMPACT_SIZE);
  try {
    await openFileThroughSeam(page, app, workspace.vector, 1);
    await openFileThroughSeam(page, app, workspace.insert, 2);
    await activateDocument(page, VECTOR_NAME);
    await page.getByRole("menuitem", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: "Appearance", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Dark/u }).click();
    await expect
      .poll(async () =>
        page.evaluate(() => ({
          theme: document.documentElement.getAttribute("data-theme"),
          dark: document.documentElement.classList.contains("bp3-dark"),
        })),
      )
      .toEqual({ theme: "dark", dark: true });

    const dialog = await openPhysicalCloning(page, "TOPO Cloning", "TA TOPO Cloning…");
    const topoTa = MODES[2];
    if (topoTa === undefined) throw new Error("TOPO TA mode fixture missing");
    await prepareMode(dialog, topoTa);
    await selectCandidate(dialog, topoTa);
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("physical-cloning-product-create")).toBeVisible();
    await expect(dialog.getByTestId("physical-cloning-readiness")).toHaveAttribute(
      "data-state",
      "ready",
    );
    const overflow = await dialog.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        width: element.getBoundingClientRect().width,
        viewport: window.innerWidth,
        overflowX: style.overflowX,
      };
    });
    expect(overflow.width).toBeLessThanOrEqual(overflow.viewport + 1);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
