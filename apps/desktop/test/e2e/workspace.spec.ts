import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { assertTabCloseGeometry } from "./fixtures";
import { forceExit } from "./force-exit";

/**
 * R3c-2 document workspace E2E.
 *
 * The whole flow runs through the real renderer controls and the R3c-1 preload
 * bridge. The only test seam is the documented main-process dialog seam, which
 * supplies the next open/save path; the authority, workspace, surfaces and
 * command sink are the production implementations.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r3c2-workspace-e2e";
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const GENBANK_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
const DNA_SHA256 = "47e828fe1b68299de9eceff97873e5c470a14bb82c0a4b84509b37974bb00424";

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly dnaTarget: string;
  readonly genbankTarget: string;
  readonly projectTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r3c2-"));
  const dnaTarget = path.join(root, "plasmid.dna");
  const genbankTarget = path.join(root, "second.gb");
  copyFileSync(DNA_FIXTURE, dnaTarget);
  copyFileSync(GENBANK_FIXTURE, genbankTarget);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    dnaTarget,
    genbankTarget,
    projectTarget: path.join(root, "saved.sdna"),
  };
}

function writeWorkspaceAppearance(workspace: Workspace, appearance: "light" | "dark"): void {
  mkdirSync(workspace.userDataDir, { recursive: true });
  writeFileSync(
    path.join(workspace.userDataDir, "settings.json"),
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

/** A 3,600 bp linear GenBank fixture with features near the start and spaced along the molecule. */
function writeLongSequenceFixture(workspace: Workspace): string {
  const residues = "ACGT".repeat(900);
  const features = [
    { start: 1, end: 180, label: "SEQ_FEATURE_ALPHA" },
    { start: 51, end: 300, label: "SEQ_FEATURE_BETA" },
    { start: 301, end: 900, label: "SEQ_LONG_UNBROKEN_FEATURE_LABEL_FOR_CONTAINMENT" },
    { start: 1201, end: 1600, label: "SEQ_FEATURE_GAMMA" },
    { start: 2401, end: 2800, label: "SEQ_FEATURE_DELTA" },
  ];
  const featureLines = features.flatMap((feature) => [
    `     misc_feature    ${String(feature.start)}..${String(feature.end)}`,
    `                     /label="${feature.label}"`,
  ]);
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    const chunk =
      residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    origin.push(`${String(index + 1).padStart(9)} ${chunk.join(" ")}`);
  }
  const target = path.join(workspace.root, "long-sequence.gb");
  writeFileSync(
    target,
    [
      `LOCUS       LONG_SEQ             ${String(residues.length).padStart(11)} bp    DNA     linear   SYN 20-DEC-2026`,
      "DEFINITION  Compact collapsed-sidebar Sequence layout fixture.",
      "FEATURES             Location/Qualifiers",
      ...featureLines,
      "ORIGIN",
      ...origin,
      "//",
      "",
    ].join("\n"),
    "utf8",
  );
  return target;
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

async function launchWorkspace(
  workspace: Workspace,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  currentApp = app;
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function resizeWindow(
  app: ElectronApplication,
  page: Page,
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await app.evaluate(({ BrowserWindow }, target) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
    window?.setContentSize(target.width, target.height);
  }, size);
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(size.width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(size.height);
}

// OVE's ReflexElement measures its panel through a 50 ms throttled resize
// callback, so sidebar collapse can leave the row view briefly at the previous
// width. Wait for the row view to match the collapsed surface before auditing
// label containment.
async function waitForSequenceRowWidth(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const surfaceElement = document.querySelector<HTMLElement>(
            '.ove-surface--active[data-panel="sequence"]',
          );
          const rowView = surfaceElement?.querySelector<HTMLElement>(".veRowView") ?? null;
          if (surfaceElement === null || rowView === null) return Number.POSITIVE_INFINITY;
          return Math.abs(
            rowView.getBoundingClientRect().width - surfaceElement.getBoundingClientRect().width,
          );
        }),
      { message: "the Sequence row view settles to the collapsed surface width" },
    )
    .toBeLessThanOrEqual(1);
}

async function setNextOpenPath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, next);
}

async function setNextSavePath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, savePath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextSavePath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextSavePath(savePath);
  }, next);
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
}

async function saveFileAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextSavePath(app, target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: "Save As…", exact: true })
    .click();
}

function documentTabs(page: Page) {
  return page.getByTestId("document-tab");
}

async function sequenceRow(page: Page) {
  return page.locator('.ove-surface--active[data-panel="sequence"] .veRowView').first();
}

/**
 * The sequence the pinned OVE row view actually renders. The DOM text is
 * viewport- and scroll-dependent because narrow panes wrap the linear view and
 * interleave annotation labels, so read the row view's own sequence source.
 */
/** The live app, so a helper can read the clipboard through Electron. */
let currentApp: ElectronApplication | null = null;

/**
 * The authoritative sequence: Select All and Copy go through the core
 * selection and clipboard, not through OVE's render props or the viewport.
 */
async function authoritativeSequence(page: Page): Promise<string> {
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  if (currentApp === null) throw new Error("the app is not running");
  const text = await currentApp.evaluate(({ clipboard }) => clipboard.readText());
  return text.replace(/[^ACGTU]/giu, "");
}

async function renderedSequence(page: Page): Promise<string> {
  return page.evaluate(() => {
    const node = document.querySelector('.ove-surface--active[data-panel="sequence"] .veRowView');
    if (node === null) throw new Error("sequence row is not mounted");
    // Read the characters the row actually draws. The fiber props can belong to
    // an ancestor that still holds the pre-edit projection, and a store read
    // can be stale while the row paints the current one; the SVG text is the
    // projection the user sees.
    const text = Array.from(node.querySelectorAll(".rowViewTextContainer text"))
      .map((element) => element.textContent ?? "")
      .join("")
      .replace(/[^ACGTU]/giu, "");
    if (text.length === 0) throw new Error("sequence row has no rendered residues");
    return text;
  });
}

interface Facts {
  readonly length: string;
  readonly revision: string;
  readonly features: string;
  readonly primers: string;
  readonly history: string;
  readonly topology: string;
  readonly dirty: string;
  readonly mapRevision: string;
  readonly mapMarkup: number;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    const map = document.querySelector(
      '.document-surfaces__document--active [data-testid="ove-surface-map"]',
    );
    return {
      length: text("info-document-length"),
      revision: text("info-document-revision"),
      features: text("info-document-features"),
      primers: text("info-document-primers"),
      history: text("info-document-history"),
      topology: text("info-document-topology"),
      dirty: text("info-document-dirty"),
      mapRevision: map?.getAttribute("data-revision") ?? "",
      mapMarkup: (map?.querySelector(".veCircularView")?.innerHTML ?? "").length,
    };
  });
}

async function openSequenceView(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "Sequence" }).click();
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
  await expect(await sequenceRow(page)).toBeVisible();
  await expect(
    page.locator('.ove-surface--active[data-panel="sequence"] .veRowView'),
  ).toContainText(/[ACGT]/);
}

async function clickResidue(page: Page, offset = 60): Promise<void> {
  // A narrow pane makes the OVE toolbar wrap over the top of the row view, so
  // click inside a real residue line instead of a fixed offset from the row top.
  const line = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(offset, box.width - 4), box.y + box.height / 2);
}

async function caret(page: Page): Promise<string> {
  return page.evaluate(
    () => document.querySelector('[data-testid="info-selection-caret"]')?.textContent?.trim() ?? "",
  );
}

test.beforeEach(() => {
  const digest = createHash("sha256").update(readFileSync(DNA_FIXTURE)).digest("hex");
  expect(digest).toBe(DNA_SHA256);
});

test("opens a real document into a tab and mounts the map and sequence from the pinned OVE fork", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    expect(await documentTabs(page).count()).toBe(0);
    await expect(page.getByTestId("document-tabs-empty")).toContainText("No documents open");

    await openFile(page, app, workspace.dnaTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    await expect(documentTabs(page).first()).toHaveAttribute("aria-selected", "true");
    await expect(documentTabs(page).first().getByTestId("document-tab-dirty")).toHaveAttribute(
      "data-dirty",
      "false",
    );
    await assertTabCloseGeometry(page, "document-tab");

    await expect(page.locator('.ove-surface--active[data-panel="map"]')).toBeVisible();
    await expect(
      page.locator('.ove-surface--active[data-panel="map"] .veCircularView'),
    ).toBeVisible();
    await expect(page.locator('[data-testid="ove-surface-sequence"]')).toHaveCount(1);

    const opened = await facts(page);
    expect(opened.length).toBe("240 bp");
    expect(opened.topology).toBe("circular");
    expect(Number.parseInt(opened.features, 10)).toBeGreaterThan(0);
    expect(Number.parseInt(opened.primers, 10)).toBeGreaterThan(0);
    expect(opened.revision).toBe("0");
    expect(opened.dirty).toBe("saved");
    expect(opened.history).toBe("");

    const status = page.getByRole("contentinfo");
    await expect(status.getByTestId("status-document-length")).toContainText("240 bp");
    await expect(status.getByTestId("status-document-topology")).toContainText("circular");
    await expect(status.getByTestId("status-document-save")).toContainText("Saved");
    await expect(page.getByTestId("toolbar-document")).toContainText("240 bp");

    // Ctrl+S on an unchanged document is a no-op, not a stale-save error; the
    // open-time opaque History warning remains visible.
    await page.keyboard.press("Control+s");
    await page.waitForTimeout(500);
    await expect(page.locator(".status-bar__note")).toContainText(
      "flat .dna load path retains them as opaque metadata",
    );
    await expect(page.locator(".status-bar__note")).toContainText(
      "does not import a History graph",
    );
    await expect(page.locator(".status-bar__note")).not.toContainText("not newer");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    expect((await facts(page)).revision).toBe("0");

    // The circular map reports the base under the pointer too; aim at the
    // middle of base 2's angular sector on the measured ring so the mapping is
    // tested against the fitted geometry rather than a fixed pixel nudge.
    const mapRing = page.locator('.ove-surface--active[data-panel="map"] .veAxisOuter');
    const ringBox = await mapRing.boundingBox();
    if (ringBox === null) throw new Error("map ring has no box");
    const hoverCenterX = ringBox.x + ringBox.width / 2;
    const hoverCenterY = ringBox.y + ringBox.height / 2;
    const hoverRadius = ringBox.width / 2;
    const baseTwoAngle = (Math.PI * 2 * 1.5) / 240;
    await page.mouse.move(
      hoverCenterX + hoverRadius * Math.sin(baseTwoAngle),
      hoverCenterY - hoverRadius * Math.cos(baseTwoAngle),
    );
    await expect(
      page.locator('.ove-surface--active[data-panel="map"]').getByTestId("sequence-hover-position"),
    ).toHaveText("2");

    // Dragging on the ring shows the range pill while the drag is still in
    // progress. The surface that originated the selection is skipped by the
    // cross-surface fan-out, so the pill follows the store's own selection
    // layer rather than waiting for a write back into this surface. The pointer
    // follows the ring, as OVE's circular drag expects, instead of cutting
    // through the interior.
    const ringCenterX = ringBox.x + ringBox.width / 2;
    const ringCenterY = ringBox.y + ringBox.height / 2;
    const ringRadius = ringBox.width / 2 - 2;
    await page.mouse.down();
    for (let step = 1; step <= 12; step += 1) {
      const angle = (step / 12) * (Math.PI / 2);
      await page.mouse.move(
        ringCenterX + Math.sin(angle) * ringRadius,
        ringCenterY - Math.cos(angle) * ringRadius,
      );
      // OVE's circular drag tracks a gesture, not only an endpoint; a short
      // settle per step keeps the synthetic pointer from outrunning it.
      await page.waitForTimeout(25);
    }
    const mapSelectionPill = page
      .locator('.ove-surface--active[data-panel="map"]')
      .getByTestId("sequence-selection-range");
    await expect(mapSelectionPill).toBeVisible();
    await expect(mapSelectionPill).toHaveText(/^\d+\.\.\d+ = \d+ bp$/u);
    await page.mouse.up();
    await expect(status.getByTestId("status-selection")).toContainText("Selected: 2..");

    await openSequenceView(page);
    const residues = await renderedSequence(page);
    expect(residues.length).toBeGreaterThan(100);
    expect(residues).toMatch(/[ACGT]{20}/);

    // The pointer pill names the 1-based base under the pointer in the active
    // sequence view, and the selection pill plus the status bar name the range.
    const line = page
      .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
      .first();
    const lineBox = await line.boundingBox();
    if (lineBox === null) throw new Error("sequence line has no box");
    await page.mouse.move(lineBox.x + 2, lineBox.y + lineBox.height / 2);
    const surface = page.locator('.ove-surface--active[data-panel="sequence"]');
    await expect(surface.getByTestId("sequence-hover-position")).toHaveText("1");

    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await page
      .getByRole("menu", { name: "Edit menu" })
      .getByRole("menuitem", { name: /^Select All/ })
      .click();
    await expect(surface.getByTestId("sequence-selection-range")).toContainText("1..240 = 240 bp");
    await expect(status.getByTestId("status-selection")).toContainText("Selected: 1..240 = 240 bp");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("edits, undoes and redoes in the sequence view while the map follows the same revision", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    await openSequenceView(page);

    const before = await facts(page);
    const beforeSequence = await authoritativeSequence(page);
    await clickResidue(page, 40);
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await facts(page)).length).toBe("239 bp");

    const edited = await facts(page);
    expect(edited.revision).toBe("1");
    expect(edited.dirty).toBe("unsaved changes");
    expect(edited.mapRevision).toBe("1");
    expect(edited.mapMarkup).not.toBe(before.mapMarkup);
    // Read the core sequence through Select All and Copy, not the row's
    // viewport-dependent DOM text: a wider pane packs more residues per line,
    // and OVE's render props can lag one revision behind the core.
    expect(await authoritativeSequence(page)).toHaveLength(beforeSequence.length - 1);
    await expect(page.getByTestId("status-document-save")).toContainText("Unsaved changes");
    await expect(documentTabs(page).first().getByTestId("document-tab-dirty")).toHaveAttribute(
      "data-dirty",
      "true",
    );

    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).length).toBe("240 bp");
    const undone = await facts(page);
    expect(undone.revision).toBe("2");
    expect(undone.mapRevision).toBe("2");

    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await facts(page)).length).toBe("239 bp");
    const redone = await facts(page);
    expect(redone.revision).toBe("3");
    expect(redone.mapRevision).toBe("3");

    // A shortcut inside a real text field must not edit the molecule. OVE's own
    // find bar went with its toolbar (the shell owns find), so the editable
    // field is the shell's search input: typing there must not reach the
    // document shortcuts.
    await page.keyboard.press("Control+f");
    const findBar = page.getByTestId("find-bar");
    await expect(findBar).toBeVisible();
    const findInput = findBar.getByTestId("find-input");
    await expect(findInput).toBeVisible();
    await findInput.focus();
    const guarded = await facts(page);
    await page.keyboard.type("ATG");
    await page.keyboard.press("Delete");
    // Ctrl+Z performs the input's own undo; the point is that neither it nor
    // Delete reached the document.
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Escape");
    await expect(findBar).toHaveCount(0);
    await expect.poll(async () => (await facts(page)).revision).toBe(guarded.revision);
    expect((await facts(page)).length).toBe(guarded.length);

    // A shortcut while a menu is open must not edit the molecule either.
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await expect(page.getByRole("menu", { name: "File menu" })).toBeVisible();
    await page.keyboard.press("Delete");
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).revision).toBe(guarded.revision);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu", { name: "File menu" })).toBeHidden();
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("saves as a project, closes the tab and reopens with equal residues, features, primers and History", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    await openSequenceView(page);

    await clickResidue(page, 40);
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await facts(page)).length).toBe("239 bp");
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).length).toBe("240 bp");
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await facts(page)).length).toBe("239 bp");

    // The core length updates before OVE repaints the row at the minimum window.
    // Wait for the projection too, otherwise savedResidues can capture the
    // pre-redo 240-base string while the document is already 239 bases.
    const saved = await facts(page);
    const savedResidues = await authoritativeSequence(page);
    expect(saved.revision).toBe("3");
    expect(saved.history).toBe("4");
    expect(saved.dirty).toBe("unsaved changes");

    // A failed save keeps the document dirty and reports the refusal.
    const failedTarget = path.join(workspace.root, "missing-directory", "failed.sdna");
    await setNextSavePath(app, failedTarget);
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page
      .getByRole("menu", { name: "File menu" })
      .getByRole("menuitem", { name: "Save As…", exact: true })
      .click();
    await expect(page.locator(".status-bar__note")).toContainText("no bytes were written");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    expect(existsSync(failedTarget)).toBe(false);
    expect((await facts(page)).revision).toBe(saved.revision);

    await setNextSavePath(app, workspace.projectTarget);
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page
      .getByRole("menu", { name: "File menu" })
      .getByRole("menuitem", { name: "Save As…", exact: true })
      .click();
    await expect.poll(() => existsSync(workspace.projectTarget)).toBe(true);
    expect(statSync(workspace.projectTarget).size).toBeGreaterThan(0);
    await expect(page.getByTestId("status-document-save")).toContainText("Saved");
    await expect(documentTabs(page).first().getByTestId("document-tab-dirty")).toHaveAttribute(
      "data-dirty",
      "false",
    );

    await page.keyboard.press("Control+w");
    await expect(documentTabs(page)).toHaveCount(0);
    await expect(page.getByTestId("document-tabs-empty")).toContainText("No documents open");

    await openFile(page, app, workspace.projectTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    await openSequenceView(page);

    const reopened = await facts(page);
    expect(reopened.length).toBe(saved.length);
    expect(reopened.revision).toBe(saved.revision);
    expect(reopened.features).toBe(saved.features);
    expect(reopened.primers).toBe(saved.primers);
    expect(reopened.history).toBe(saved.history);
    expect(reopened.dirty).toBe("saved");
    expect(reopened.mapRevision).toBe(saved.mapRevision);
    // Reopening can mount the sequence surface a frame before OVE has projected
    // the saved sequence; poll so a slow projection fails only if it never
    // arrives, which would still be a real stale-render defect.
    await expect.poll(async () => authoritativeSequence(page)).toBe(savedResidues);

    await page.getByRole("tab", { name: "History" }).click();
    await expect(page.getByTestId("history-event-count")).toContainText("4 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(4);
    await expect(page.getByTestId("history-event").last()).toContainText("revision 3");
    const historyIsOnTop = await page.getByTestId("history-event-count").evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return top === element || element.contains(top);
    });
    expect(historyIsOnTop, "the History view is not covered by the OVE surface layer").toBe(true);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("saves as from a reopened project without losing the document identity or History", async () => {
  const workspace = createWorkspace();
  const resavedTarget = path.join(workspace.root, "resaved.sdna");
  const sameSessionTarget = path.join(workspace.root, "same-session.sdna");
  const { app, page } = await launchWorkspace(workspace);
  try {
    // Build real History, then Save As in the same session (the common path):
    // the token and the canonical document id coincide here.
    await openFile(page, app, workspace.dnaTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    await openSequenceView(page);
    await clickResidue(page, 40);
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await facts(page)).length).toBe("239 bp");
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await facts(page)).length).toBe("240 bp");
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await facts(page)).length).toBe("239 bp");

    await saveFileAs(page, app, sameSessionTarget);
    await expect.poll(() => existsSync(sameSessionTarget)).toBe(true);
    await expect(page.getByTestId("status-message")).not.toContainText("does not match");
    await expect(page.getByTestId("status-document-save")).toContainText("Saved");
    expect(statSync(sameSessionTarget).size).toBeGreaterThan(0);

    await saveFileAs(page, app, workspace.projectTarget);
    await expect.poll(() => existsSync(workspace.projectTarget)).toBe(true);
    const saved = await facts(page);
    const savedResidues = await authoritativeSequence(page);
    const savedTabId = await documentTabs(page).first().getAttribute("id");
    expect(savedTabId).not.toBeNull();

    // Reopen the saved project: the document keeps its canonical identity.
    await page.keyboard.press("Control+w");
    await expect(documentTabs(page)).toHaveCount(0);
    await openFile(page, app, workspace.projectTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    expect(await documentTabs(page).first().getAttribute("id")).toBe(savedTabId);
    await openSequenceView(page);
    const reopened = await facts(page);
    expect(reopened.length).toBe(saved.length);
    expect(reopened.revision).toBe(saved.revision);
    expect(reopened.features).toBe(saved.features);
    expect(reopened.primers).toBe(saved.primers);
    expect(reopened.history).toBe(saved.history);

    // Save As from the reopened document is the regression: the session token
    // is fresh while the canonical document id comes from the project file.
    await saveFileAs(page, app, resavedTarget);
    // Check the refusal text before polling for the file: on the pre-fix code
    // the failure then names the original boundary error instead of timing out
    // on a file the refused save never wrote.
    await expect(page.getByTestId("status-message")).not.toContainText(
      "documentId does not match document.documentId",
    );
    await expect.poll(() => existsSync(resavedTarget)).toBe(true);
    await expect(page.getByTestId("status-document-save")).toContainText("Saved");
    expect(statSync(resavedTarget).size).toBeGreaterThan(0);
    await expect(documentTabs(page).first().getByTestId("document-tab-dirty")).toHaveAttribute(
      "data-dirty",
      "false",
    );

    // Reopen the re-saved file: identity, residues, features, primers and
    // History all survive the second round trip.
    await page.keyboard.press("Control+w");
    await expect(documentTabs(page)).toHaveCount(0);
    await openFile(page, app, resavedTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    expect(await documentTabs(page).first().getAttribute("id")).toBe(savedTabId);
    await openSequenceView(page);
    const roundTripped = await facts(page);
    expect(roundTripped.length).toBe(saved.length);
    expect(roundTripped.revision).toBe(saved.revision);
    expect(roundTripped.features).toBe(saved.features);
    expect(roundTripped.primers).toBe(saved.primers);
    expect(roundTripped.history).toBe(saved.history);
    expect(roundTripped.dirty).toBe("saved");
    expect(roundTripped.mapRevision).toBe(saved.mapRevision);
    expect(await authoritativeSequence(page)).toBe(savedResidues);

    await page.getByRole("tab", { name: "History" }).click();
    await expect(page.getByTestId("history-event-count")).toContainText("4 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(4);
    await expect(page.getByTestId("history-event").last()).toContainText("revision 3");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("keeps each tab's revision, History and selection while switching between open documents", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    await openFile(page, app, workspace.genbankTarget);
    await expect(documentTabs(page)).toHaveCount(2);
    await expect(documentTabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
    await assertTabCloseGeometry(page, "document-tab");

    await documentTabs(page).nth(0).click();
    await expect(documentTabs(page).nth(0)).toHaveAttribute("aria-selected", "true");
    await openSequenceView(page);
    await clickResidue(page, 40);
    await expect.poll(() => caret(page)).not.toBe("");

    await page.keyboard.press("Delete");
    await expect.poll(async () => (await facts(page)).length).toBe("239 bp");
    const firstEdited = await facts(page);
    expect(firstEdited.revision).toBe("1");
    expect(firstEdited.history).toBe("2");
    const editedCaret = await caret(page);
    expect(editedCaret).not.toBe("");

    await documentTabs(page).nth(1).click();
    await expect(documentTabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
    const second = await facts(page);
    expect(second.revision).toBe("0");
    expect(second.length).not.toBe("239 bp");
    expect(second.mapRevision).toBe("0");

    await documentTabs(page).nth(0).click();
    await expect(documentTabs(page).nth(0)).toHaveAttribute("aria-selected", "true");
    const firstAgain = await facts(page);
    expect(firstAgain.revision).toBe(firstEdited.revision);
    expect(firstAgain.length).toBe(firstEdited.length);
    expect(firstAgain.history).toBe(firstEdited.history);
    await expect.poll(() => caret(page)).toBe(editedCaret);

    // Closing the active tab leaves the other document mounted and selected.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("close-document-dialog")).toBeVisible();
    await page.getByTestId("close-document-dialog-recovery").click();
    await expect(documentTabs(page)).toHaveCount(1);
    await expect(documentTabs(page).first()).toHaveAttribute("aria-selected", "true");
    expect((await facts(page)).revision).toBe("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("select-all and insert move the mounted sequence view, and unavailable views are visible", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    await openSequenceView(page);
    await clickResidue(page, 40);
    await expect.poll(() => caret(page)).not.toBe("");

    const before = await facts(page);
    await page.keyboard.press("Control+a");
    await expect
      .poll(async () => (await page.getByTestId("info-selection-length").textContent()) ?? "")
      .toBe(String(before.length.replace(" bp", "")));
    // The OVE sequence view must show the core selection, not just the readout.
    // Cutsite labels share the class, so only the residue selection layer counts.
    await expect(
      page
        .locator(
          '.ove-surface--active[data-panel="sequence"] .veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)',
        )
        .first(),
    ).toBeVisible();
    expect((await facts(page)).revision).toBe(before.revision);

    await page.keyboard.press("Insert");
    await expect(page.getByTestId("info-selection-caret")).toHaveText("240");
    await expect(page.getByTestId("info-selection-spans")).toHaveText("0");
    expect((await facts(page)).revision).toBe(before.revision);

    await page.getByRole("tab", { name: "Enzymes" }).click();
    await expect(page.getByTestId("view-caption")).toHaveCount(0);
    await expect(page.getByTestId("enzymes-summary")).toContainText("for 14 selected enzymes");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("compact main workspace collapses and restores both sidebars with focus, resize and a usable molecular viewport", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    const before = await facts(page);
    await resizeWindow(app, page, { width: 960, height: 640 });

    const project = page.getByRole("complementary", { name: "Project" });
    const info = page.getByRole("complementary", { name: "Info" });
    const toolbar = page.getByRole("toolbar", { name: "Document toolbar" });
    const projectToggle = toolbar.getByRole("button", { name: "Project" });
    const infoToggle = toolbar.getByRole("button", { name: "Info" });
    await expect(project).toBeVisible();
    await expect(info).toBeVisible();

    // Collapse both sidebars through their existing-state toggles. Focus stays
    // on each toggle and no panel state or document revision is lost.
    await projectToggle.click();
    await expect(project).toHaveCount(0);
    await expect(projectToggle).toHaveAttribute("aria-pressed", "false");
    await expect(projectToggle).toBeFocused();
    await infoToggle.click();
    await expect(info).toHaveCount(0);
    await expect(infoToggle).toHaveAttribute("aria-pressed", "false");
    await expect(infoToggle).toBeFocused();

    const collapsed = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll<HTMLElement>(".toolbar button")].map((button) => {
        const box = button.getBoundingClientRect();
        return {
          label: button.getAttribute("aria-label") ?? button.textContent ?? "",
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
        };
      });
      const overlaps = (first: (typeof boxes)[number], second: (typeof boxes)[number]): boolean =>
        first.x < second.x + second.width &&
        second.x < first.x + first.width &&
        first.y < second.y + second.height &&
        second.y < first.y + first.height;
      let toolbarOverlaps = 0;
      for (let first = 0; first < boxes.length; first += 1) {
        for (let second = first + 1; second < boxes.length; second += 1) {
          if (overlaps(boxes[first]!, boxes[second]!)) toolbarOverlaps += 1;
        }
      }
      const surface = document.querySelector<HTMLElement>('.ove-surface--active[data-panel="map"]');
      const shell = document.querySelector<HTMLElement>(".workspace");
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        shellWidth: shell?.getBoundingClientRect().width ?? 0,
        molecularWidth: surface?.getBoundingClientRect().width ?? 0,
        horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
        toolbarButtons: boxes.length,
        toolbarOverlaps,
        toolbarWithinViewport: boxes.every(
          (box) =>
            box.x >= -1 &&
            box.y >= -1 &&
            box.x + box.width <= window.innerWidth + 1 &&
            box.y + box.height <= window.innerHeight + 1,
        ),
      };
    });
    expect(collapsed.viewport).toEqual({ width: 960, height: 640 });
    expect(collapsed.horizontalOverflow).toBeLessThanOrEqual(1);
    expect(collapsed.toolbarButtons).toBe(9);
    expect(collapsed.toolbarOverlaps).toBe(0);
    expect(collapsed.toolbarWithinViewport).toBe(true);
    // The proposal measures the real molecular viewport, not the shell width.
    expect(collapsed.molecularWidth / collapsed.shellWidth).toBeGreaterThanOrEqual(0.8);
    expect(collapsed.molecularWidth / collapsed.viewport.width).toBeGreaterThanOrEqual(0.8);

    // Restoring the rail keeps its resizable width, and collapsing/reopening
    // leaves focus on the toolbar toggle throughout.
    await projectToggle.click();
    await expect(project).toBeVisible();
    await expect(projectToggle).toBeFocused();
    const railSplitter = page.getByRole("separator", { name: "Resize project rail" });
    await railSplitter.focus();
    const railValue = Number(await railSplitter.getAttribute("aria-valuenow"));
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(async () => Number(await railSplitter.getAttribute("aria-valuenow")))
      .toBeGreaterThan(railValue);
    const resizedRail = Number(await railSplitter.getAttribute("aria-valuenow"));
    await projectToggle.click();
    await expect(project).toHaveCount(0);
    await expect(projectToggle).toBeFocused();
    await projectToggle.click();
    await expect(project).toBeVisible();
    await expect(projectToggle).toBeFocused();
    await expect(page.getByRole("separator", { name: "Resize project rail" })).toHaveAttribute(
      "aria-valuenow",
      String(resizedRail),
    );

    // The Info panel's own Close control returns focus to its toolbar toggle,
    // and reopening keeps its panel state.
    await infoToggle.click();
    await expect(info).toBeVisible();
    await expect(infoToggle).toBeFocused();
    await page.getByRole("button", { name: "Close info panel" }).click();
    await expect(info).toHaveCount(0);
    await expect(infoToggle).toBeFocused();
    await infoToggle.click();
    await expect(info).toBeVisible();

    const after = await facts(page);
    expect(after.revision).toBe(before.revision);
    expect(after.length).toBe(before.length);
    expect(after.features).toBe(before.features);
    expect(after.primers).toBe(before.primers);
    expect(after.dirty).toBe(before.dirty);
    expect(after.mapRevision).toBe(before.mapRevision);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: compact collapsed sidebars keep the focused Sequence view usable`, async () => {
    const workspace = createWorkspace();
    writeWorkspaceAppearance(workspace, theme);
    const longTarget = writeLongSequenceFixture(workspace);
    const { app, page } = await launchWorkspace(workspace);
    try {
      await openFile(page, app, longTarget);
      await expect(documentTabs(page)).toHaveCount(1);
      await resizeWindow(app, page, { width: 960, height: 640 });
      const toolbar = page.getByRole("toolbar", { name: "Document toolbar" });
      await toolbar.getByRole("button", { name: "Project" }).click();
      await expect(page.getByRole("complementary", { name: "Project" })).toHaveCount(0);
      await toolbar.getByRole("button", { name: "Info" }).click();
      await expect(page.getByRole("complementary", { name: "Info" })).toHaveCount(0);
      await page
        .getByRole("tablist", { name: "Document views" })
        .getByRole("tab", { name: "Sequence", exact: true })
        .click();
      const surface = page.locator('.ove-surface--active[data-panel="sequence"]');
      await expect(surface).toBeVisible();
      await expect(surface.locator(".veRowView")).toBeVisible();
      await expect(page.getByTestId("sequence-minimap")).toBeVisible();
      await waitForSequenceRowWidth(page);

      // One DOM geometry pass for the collapsed pane, its rows, labels and
      // chrome. Every visible label must stay inside the active sequence
      // surface without colliding with another label.
      // eslint-disable-next-line complexity -- one layout audit across panel, labels and toolbar
      const layout = await page.evaluate(() => {
        const box = (element: Element | null) => {
          if (element === null) return null;
          const rect = element.getBoundingClientRect();
          return {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          };
        };
        const overlaps = (
          first: { left: number; top: number; right: number; bottom: number },
          second: { left: number; top: number; right: number; bottom: number },
        ): boolean =>
          Math.min(first.right, second.right) > Math.max(first.left, second.left) + 1 &&
          Math.min(first.bottom, second.bottom) > Math.max(first.top, second.top) + 1;
        const surfaceElement = document.querySelector<HTMLElement>(
          '.ove-surface--active[data-panel="sequence"]',
        );
        const panel = document.querySelector<HTMLElement>(".view-panel--sequence");
        const body = panel?.querySelector<HTMLElement>(".view-panel__body") ?? null;
        const surfaceRect = box(surfaceElement);
        const labels = [
          ...(surfaceElement?.querySelectorAll<HTMLElement>(
            ".veRowViewLabelsContainer .veLabelText:not(.veCutsiteLabel)",
          ) ?? []),
        ]
          .flatMap((node) => {
            const style = getComputedStyle(node);
            const rect = box(node);
            if (
              rect === null ||
              style.display === "none" ||
              style.visibility === "hidden" ||
              Number(style.opacity) === 0 ||
              rect.width <= 0 ||
              rect.height <= 0
            ) {
              return [];
            }
            return [{ text: (node.textContent ?? "").trim(), ...rect }];
          })
          .filter(
            (label) =>
              surfaceRect !== null &&
              label.bottom > surfaceRect.top &&
              label.top < surfaceRect.bottom &&
              label.right > surfaceRect.left &&
              label.left < surfaceRect.right,
          );
        let labelOverlaps = 0;
        for (let first = 0; first < labels.length; first += 1) {
          for (let second = first + 1; second < labels.length; second += 1) {
            if (overlaps(labels[first]!, labels[second]!)) labelOverlaps += 1;
          }
        }
        const viewTabs = [
          ...document.querySelectorAll<HTMLElement>('[aria-label="Document views"] [role="tab"]'),
        ]
          .map((tab) => box(tab))
          .filter((rect): rect is NonNullable<typeof rect> => rect !== null);
        const actions = box(document.querySelector(".workspace-pane__actions"));
        const toolbarButtons = [...document.querySelectorAll<HTMLElement>(".toolbar button")]
          .map((button) => box(button))
          .filter((rect): rect is NonNullable<typeof rect> => rect !== null);
        let toolbarOverlaps = 0;
        for (let first = 0; first < toolbarButtons.length; first += 1) {
          for (let second = first + 1; second < toolbarButtons.length; second += 1) {
            if (overlaps(toolbarButtons[first]!, toolbarButtons[second]!)) toolbarOverlaps += 1;
          }
        }
        const rowText = [
          ...(surfaceElement?.querySelectorAll<HTMLElement>(".rowViewTextContainer") ?? []),
        ]
          .map((node) => node.textContent ?? "")
          .join("")
          .replace(/[^ACGTU]/giu, "");
        const rowViewRect = box(surfaceElement?.querySelector<HTMLElement>(".veRowView") ?? null);
        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
          panel: box(panel),
          body: box(body),
          surface: surfaceRect,
          rowView: rowViewRect,
          rowWidthDelta:
            surfaceRect === null || rowViewRect === null
              ? Number.POSITIVE_INFINITY
              : Math.abs(rowViewRect.width - surfaceRect.width),
          rowText,
          labels,
          labelsContained:
            surfaceRect !== null &&
            labels.length > 0 &&
            labels.every(
              (label) =>
                label.left >= surfaceRect.left - 1 &&
                label.right <= surfaceRect.right + 1 &&
                label.top >= surfaceRect.top - 1 &&
                label.bottom <= surfaceRect.bottom + 1,
            ),
          labelOverlaps,
          viewTabsOverlapActions:
            actions === null ? 0 : viewTabs.filter((tab) => overlaps(tab, actions)).length,
          toolbarOverlaps,
          toolbarWithinViewport: toolbarButtons.every(
            (button) =>
              button.left >= -1 &&
              button.top >= -1 &&
              button.right <= window.innerWidth + 1 &&
              button.bottom <= window.innerHeight + 1,
          ),
        };
      });
      expect(layout.viewport).toEqual({ width: 960, height: 640 });
      expect(layout.horizontalOverflow).toBeLessThanOrEqual(1);
      expect(layout.panel, "the Sequence panel renders").not.toBeNull();
      expect(layout.body, "the Sequence panel body renders").not.toBeNull();
      expect(layout.surface, "the active Sequence surface renders").not.toBeNull();
      expect(layout.rowView, "the Sequence row view renders").not.toBeNull();
      if (layout.panel !== null && layout.body !== null && layout.surface !== null) {
        expect(layout.panel.width, "the Sequence panel keeps usable width").toBeGreaterThanOrEqual(
          layout.viewport.width * 0.8,
        );
        expect(
          layout.panel.height,
          "the Sequence panel keeps usable height",
        ).toBeGreaterThanOrEqual(140);
        expect(layout.body.width, "the Sequence body keeps usable width").toBeGreaterThanOrEqual(
          layout.viewport.width * 0.8,
        );
        expect(layout.body.height, "the Sequence body keeps usable height").toBeGreaterThanOrEqual(
          140,
        );
        expect(
          layout.surface.width,
          "the active Sequence surface keeps usable width",
        ).toBeGreaterThanOrEqual(layout.viewport.width * 0.8);
        expect(
          layout.surface.height,
          "the active Sequence surface keeps usable height",
        ).toBeGreaterThanOrEqual(64);
      }
      expect(
        layout.rowWidthDelta,
        "the Sequence row view fills the collapsed surface width",
      ).toBeLessThanOrEqual(1);
      expect(layout.rowText, "a visible row draws a base run").toMatch(/[ACGT]{20}/u);
      expect(layout.labels.length, "external row labels render").toBeGreaterThan(0);
      expect(layout.labelsContained, "external row labels stay inside the sequence surface").toBe(
        true,
      );
      expect(layout.labelOverlaps, "external row labels do not overlap each other").toBe(0);
      expect(layout.toolbarOverlaps, "toolbar controls do not overlap").toBe(0);
      expect(layout.toolbarWithinViewport, "toolbar controls stay on screen").toBe(true);
      expect(layout.viewTabsOverlapActions, "view tabs do not overlap pane actions").toBe(0);

      const disclosure = page.getByTestId("sequence-minimap-disclosure");
      await disclosure.locator("summary").click();
      await expect(disclosure).toHaveAttribute("open", "");
      const list = page.getByTestId("sequence-minimap-list");
      await expect(list).toBeVisible();
      const items = list.getByTestId("sequence-minimap-feature-item");
      await expect(items).toHaveCount(5);
      await list.scrollIntoViewIfNeeded();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              resolve();
            });
          }),
      );
      const listFacts = await page.evaluate(() => {
        const box = (selector: string) => {
          const element = document.querySelector<HTMLElement>(selector);
          if (element === null) return null;
          const rect = element.getBoundingClientRect();
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        };
        const listElement = document.querySelector<HTMLElement>(
          '[data-testid="sequence-minimap-list"]',
        );
        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          panel: box(".view-panel--sequence"),
          list: box('[data-testid="sequence-minimap-list"]'),
          listScrollWidth: listElement?.scrollWidth ?? 0,
          listClientWidth: listElement?.clientWidth ?? 0,
        };
      });
      expect(listFacts.panel, "the panel renders around the expanded list").not.toBeNull();
      expect(listFacts.list, "the expanded overview list renders").not.toBeNull();
      if (listFacts.panel !== null && listFacts.list !== null) {
        expect(
          listFacts.list.left,
          "the expanded list starts inside the panel",
        ).toBeGreaterThanOrEqual(listFacts.panel.left - 1);
        expect(listFacts.list.right, "the expanded list ends inside the panel").toBeLessThanOrEqual(
          listFacts.panel.right + 1,
        );
        expect(
          listFacts.list.top,
          "the expanded list top stays inside the panel",
        ).toBeGreaterThanOrEqual(Math.max(listFacts.panel.top, 0) - 1);
        expect(
          listFacts.list.bottom,
          "the expanded list bottom stays inside the panel",
        ).toBeLessThanOrEqual(Math.min(listFacts.panel.bottom, listFacts.viewport.height) + 1);
        expect(
          listFacts.listScrollWidth,
          "the expanded list has no horizontal overflow",
        ).toBeLessThanOrEqual(listFacts.listClientWidth + 1);
      }

      const firstItem = items.first();
      await firstItem.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("sequence-minimap")).toHaveAttribute(
        "data-selected-feature",
        "genbank:feature:1",
      );
      await expect(firstItem).toHaveAttribute("aria-current", "true");
      await page.locator(".view-panel--sequence").evaluate((panel) => {
        panel.scrollTop = 0;
      });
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
      const pill = surface.getByTestId("sequence-selection-range");
      await expect(pill).toBeVisible();
      await expect(pill).toContainText("1..180 = 180 bp");
      const jump = surface.locator('[data-test="jumpToEndButton"]');
      await expect(jump, "Jump to end renders on the first row").toBeVisible();
      const selectionFacts = await page.evaluate(() => {
        const box = (element: Element | null) => {
          if (element === null) return null;
          const rect = element.getBoundingClientRect();
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        };
        const surfaceElement = document.querySelector<HTMLElement>(
          '.ove-surface--active[data-panel="sequence"]',
        );
        const pillElement = surfaceElement?.querySelector<HTMLElement>(
          '[data-testid="sequence-selection-range"]',
        );
        const jumpElement = surfaceElement?.querySelector<HTMLElement>(
          '[data-test="jumpToEndButton"]',
        );
        return {
          surface: box(surfaceElement),
          pill: box(pillElement ?? null),
          pillHidden: pillElement?.hidden ?? true,
          jump: box(jumpElement ?? null),
        };
      });
      expect(selectionFacts.pillHidden, "the selection pill is visible").toBe(false);
      expect(selectionFacts.pill, "the selection pill has a box").not.toBeNull();
      expect(selectionFacts.jump, "Jump to end has a box").not.toBeNull();
      expect(selectionFacts.surface, "the active sequence surface has a box").not.toBeNull();
      if (
        selectionFacts.surface !== null &&
        selectionFacts.pill !== null &&
        selectionFacts.jump !== null
      ) {
        const pillBox = selectionFacts.pill;
        const jumpBox = selectionFacts.jump;
        expect(
          pillBox.left,
          "the selection pill stays inside the sequence surface",
        ).toBeGreaterThanOrEqual(selectionFacts.surface.left - 1);
        expect(
          pillBox.right,
          "the selection pill stays inside the sequence surface",
        ).toBeLessThanOrEqual(selectionFacts.surface.right + 1);
        expect(
          pillBox.top,
          "the selection pill stays inside the sequence surface",
        ).toBeGreaterThanOrEqual(selectionFacts.surface.top - 1);
        expect(
          pillBox.bottom,
          "the selection pill stays inside the sequence surface",
        ).toBeLessThanOrEqual(selectionFacts.surface.bottom + 1);
        const overlapX =
          Math.min(pillBox.right, jumpBox.right) - Math.max(pillBox.left, jumpBox.left);
        const overlapY =
          Math.min(pillBox.bottom, jumpBox.bottom) - Math.max(pillBox.top, jumpBox.top);
        expect(
          overlapX > 1 && overlapY > 1,
          `the selection pill does not overlap Jump to end (${JSON.stringify({
            pillBox,
            jumpBox,
          })})`,
        ).toBe(false);
      }
    } finally {
      await forceExit(app);
      rmSync(workspace.root, { recursive: true, force: true });
    }
  });
}

test("compact toolbar and view tabs handle long names without overlaying controls", async () => {
  const workspace = createWorkspace();
  const longName = "LONG_CONSTRUCT_NAME_FOR_COMPACT_TOOLBAR_AND_TAB_OVERFLOW_REGRESSION_0123456789";
  const longTarget = path.join(workspace.root, "long-construct-name-for-compact-tab-overflow.gb");
  writeFileSync(
    longTarget,
    readFileSync(GENBANK_FIXTURE, "utf8").replaceAll("annotated_preservation", longName),
    "utf8",
  );
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, longTarget);
    await expect(documentTabs(page)).toHaveCount(1);
    await resizeWindow(app, page, { width: 960, height: 640 });
    await expect(page.getByTestId("info-document-name")).toHaveText(longName);

    const documentLabel = page.getByTestId("toolbar-document");
    await expect(documentLabel).toHaveAttribute("title", `${longName} · 240 bp`);
    // eslint-disable-next-line complexity -- one DOM geometry audit for toolbar, tabs and actions
    const compact = await page.evaluate(() => {
      const rect = (
        selector: string,
      ): { x: number; y: number; width: number; height: number } | null => {
        const element = document.querySelector<HTMLElement>(selector);
        if (element === null) return null;
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      const buttonBoxes = [...document.querySelectorAll<HTMLElement>(".toolbar button")].map(
        (button) => {
          const box = button.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        },
      );
      const overlaps = (
        first: { x: number; y: number; width: number; height: number },
        second: { x: number; y: number; width: number; height: number },
      ): boolean =>
        first.x < second.x + second.width &&
        second.x < first.x + first.width &&
        first.y < second.y + second.height &&
        second.y < first.y + first.height;
      let toolbarOverlaps = 0;
      for (let first = 0; first < buttonBoxes.length; first += 1) {
        for (let second = first + 1; second < buttonBoxes.length; second += 1) {
          if (overlaps(buttonBoxes[first]!, buttonBoxes[second]!)) toolbarOverlaps += 1;
        }
      }
      const tabList = document.querySelector<HTMLElement>(".document-tabs__list");
      const tabLabel = document.querySelector<HTMLElement>(
        '[data-testid="document-tab"] .og-tab__label',
      );
      const actions = document.querySelector<HTMLElement>(".workspace-pane__actions");
      const strips = [...document.querySelectorAll<HTMLElement>('[aria-label="Document views"]')];
      const actionBox = actions?.getBoundingClientRect() ?? null;
      let viewTabsOverlapActions = 0;
      for (const strip of strips) {
        for (const tab of [...strip.querySelectorAll<HTMLElement>('[role="tab"]')]) {
          const box = tab.getBoundingClientRect();
          if (
            actionBox !== null &&
            box.x < actionBox.right &&
            actionBox.x < box.right &&
            box.y < actionBox.bottom &&
            actionBox.y < box.bottom
          ) {
            viewTabsOverlapActions += 1;
          }
        }
      }
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
        documentLabel: rect('[data-testid="toolbar-document"]'),
        toolbarOverlaps,
        toolbarButtonsWithinViewport: buttonBoxes.every(
          (box) => box.x >= -1 && box.y >= -1 && box.x + box.width <= window.innerWidth + 1,
        ),
        tabListOverflow: tabList === null ? 0 : tabList.scrollWidth - tabList.clientWidth,
        tabLabelEllipsized: tabLabel === null ? false : tabLabel.scrollWidth > tabLabel.clientWidth,
        viewTabsOverlapActions,
      };
    });
    expect(compact.viewport).toEqual({ width: 960, height: 640 });
    expect(compact.horizontalOverflow).toBeLessThanOrEqual(1);
    expect(compact.documentLabel).not.toBeNull();
    expect(compact.documentLabel!.x).toBeGreaterThanOrEqual(0);
    expect(compact.documentLabel!.x + compact.documentLabel!.width).toBeLessThanOrEqual(961);
    expect(compact.toolbarOverlaps).toBe(0);
    expect(compact.toolbarButtonsWithinViewport).toBe(true);
    expect(compact.tabListOverflow).toBeLessThanOrEqual(1);
    expect(compact.tabLabelEllipsized).toBe(true);
    expect(compact.viewTabsOverlapActions).toBe(0);
    await assertTabCloseGeometry(page, "document-tab");

    // Collapsing both sidebars keeps every toolbar control and tab reachable
    // with the long name intact.
    const toolbar = page.getByRole("toolbar", { name: "Document toolbar" });
    await toolbar.getByRole("button", { name: "Project" }).click();
    await toolbar.getByRole("button", { name: "Info" }).click();
    await page.getByRole("tab", { name: "Sequence", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("tab", { name: "Sequence", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
