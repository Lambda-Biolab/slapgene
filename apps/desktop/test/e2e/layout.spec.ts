import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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

/**
 * R7a split-pane and multifile-map E2E.
 *
 * Everything runs through the production renderer and the R3c-1 bridge. The only
 * seam is the documented main-process dialog seam that supplies the next open
 * path. Two documents (240 bp circular `.dna` and GenBank fixtures) exercise
 * distinct panes; splitting one document exercises the documented
 * same-sequence-in-two-panes behaviour.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r7a-layout-e2e";
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const GENBANK_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
/** A real linear GenBank document, so a summary tile can be a linear map. */
const LINEAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_linear.gb",
);
const DNA_SHA256 = "47e828fe1b68299de9eceff97873e5c470a14bb82c0a4b84509b37974bb00424";
/** Matches the renderer's documented pane-ratio floor. */
const MIN_PANE_RATIO = 20;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly dnaTarget: string;
  readonly genbankTarget: string;
  readonly linearTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r7a-"));
  const dnaTarget = path.join(root, "plasmid.dna");
  const genbankTarget = path.join(root, "second.gb");
  const linearTarget = path.join(root, "linear.gb");
  copyFileSync(DNA_FIXTURE, dnaTarget);
  copyFileSync(GENBANK_FIXTURE, genbankTarget);
  copyFileSync(LINEAR_FIXTURE, linearTarget);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    dnaTarget,
    genbankTarget,
    linearTarget,
  };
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
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
}

function pane(page: Page, id: "primary" | "secondary"): Locator {
  return page.locator(`[data-testid="workspace-pane"][data-pane-id="${id}"]`);
}

function paneMap(target: Locator): Locator {
  return target.locator('.ove-surface--active[data-panel="map"]');
}

function sequenceRow(target: Locator): Locator {
  return target.locator('.ove-surface--active[data-panel="sequence"] .veRowView').first();
}

async function showSequence(target: Locator): Promise<void> {
  await target.getByRole("tab", { name: "Sequence", exact: true }).click();
  await expect(sequenceRow(target)).toBeVisible();
  await expect(target.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
}

async function clickResidue(target: Locator, x: number): Promise<void> {
  // The OVE toolbar can wrap over the top of the row view in a narrow pane, so
  // click a real residue line rather than a fixed offset from the row's top.
  const line = target
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await target.page().mouse.click(box.x + Math.min(x, box.width - 4), box.y + box.height / 2);
}

async function selectAllResidues(page: Page, target: Locator): Promise<void> {
  await target.getByRole("tab", { name: "Sequence", exact: true }).click();
  await page.keyboard.press("Control+a");
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

async function infoLength(page: Page): Promise<number> {
  const text = await infoText(page, "info-document-length");
  return Number.parseInt(text.replace(/[^0-9]/gu, ""), 10);
}

async function caret(page: Page): Promise<string> {
  return infoText(page, "info-selection-caret");
}

async function viewBox(target: Locator): Promise<string> {
  const value = await target.locator(".circularViewSvg").first().getAttribute("viewBox");
  return value ?? "";
}

async function openMenu(page: Page, label: string): Promise<void> {
  await page.getByRole("menuitem", { name: label, exact: true }).click();
  await expect(page.getByRole("menu", { name: `${label} menu` })).toBeVisible();
}

async function chooseMenuItem(page: Page, menu: string, item: string): Promise<void> {
  await openMenu(page, menu);
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item, exact: true })
    .click();
}

const VIEW_TABS = [
  { label: "Map", id: "map" },
  { label: "Sequence", id: "sequence" },
  { label: "Enzymes", id: "enzymes" },
  { label: "Features", id: "features" },
  { label: "Primers", id: "primers" },
  { label: "History", id: "history" },
] as const;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Strict intersection: boxes that merely share an edge do not overlap. */
function overlaps(first: Box, second: Box): boolean {
  return (
    first.x < second.x + second.width &&
    second.x < first.x + first.width &&
    first.y < second.y + second.height &&
    second.y < first.y + first.height
  );
}

/** The topmost element at the control's centre is the control or inside it. */
async function isTopmost(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return top !== null && (top === element || element.contains(top));
  });
}

/**
 * Every view tab and pane action is painted on top of its own centre and the
 * pane-action region does not intersect the tab strip or any tab. This fails on
 * the R7a layout, where the actions covered the last tabs in a narrow pane.
 */
async function expectPaneChromeReachable(target: Locator): Promise<void> {
  const strip = target.getByRole("tablist", { name: "Document views" });
  const actions = target.getByRole("group", { name: "Pane actions" });
  await expect(strip).toBeVisible();
  await expect(actions).toBeVisible();

  const stripBox = await strip.boundingBox();
  const actionsBox = await actions.boundingBox();
  expect(stripBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  if (stripBox === null || actionsBox === null) return;
  expect(overlaps(stripBox, actionsBox)).toBe(false);

  const tabs = target.getByRole("tab");
  await expect(tabs).toHaveCount(VIEW_TABS.length);
  for (let index = 0; index < VIEW_TABS.length; index += 1) {
    const tab = tabs.nth(index);
    await expect(tab).toBeVisible();
    const tabBox = await tab.boundingBox();
    expect(tabBox).not.toBeNull();
    if (tabBox !== null) expect(overlaps(tabBox, actionsBox)).toBe(false);
    expect(await isTopmost(tab)).toBe(true);
  }

  const buttons = actions.getByRole("button");
  const buttonCount = await buttons.count();
  expect(buttonCount).toBeGreaterThanOrEqual(3);
  for (let index = 0; index < buttonCount; index += 1) {
    const button = buttons.nth(index);
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();
    expect(await isTopmost(button)).toBe(true);
  }
}

/** Click every view tab and assert the pane shows that view's panel. */
async function expectEveryViewTabClickable(target: Locator): Promise<void> {
  for (const view of VIEW_TABS) {
    const tab = target.getByRole("tab", { name: view.label, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(target.getByRole("tabpanel")).toHaveAttribute("data-view", view.id);
  }
}

async function expectPaneDividerReachable(
  page: Page,
  orientation: "vertical" | "horizontal",
): Promise<void> {
  const divider = page.getByRole("separator", { name: "Resize document panes" });
  await expect(divider).toBeVisible();
  await expect(divider).toHaveAttribute("aria-orientation", orientation);
  const box = await divider.boundingBox();
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  expect(box).not.toBeNull();
  if (box !== null) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  }
  expect(await isTopmost(divider)).toBe(true);
  await divider.focus();
  await expect(divider).toBeFocused();
}

test.beforeEach(() => {
  const digest = createHash("sha256").update(readFileSync(DNA_FIXTURE)).digest("hex");
  expect(digest).toBe(DNA_SHA256);
});

test("gives a single pane the whole document area instead of an unused split track", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    const primary = pane(page, "primary");
    const single = await primary.boundingBox();
    const area = await page.locator(".document-view").boundingBox();
    expect(single).not.toBeNull();
    expect(area).not.toBeNull();
    // Regression: the two-track split template used to apply with one pane, so
    // the map got half the document area and the view tabs wrapped.
    expect(Math.abs(single!.width - area!.width)).toBeLessThanOrEqual(2);
    const bar = await primary.locator(".workspace-pane__bar").boundingBox();
    expect(bar).not.toBeNull();
    // Six tabs plus the pane actions fit on one row from roughly 600 px of bar
    // width. The documented 960x640 floor leaves a much narrower pane, where
    // wrapping to two rows is the designed behaviour.
    expect(bar!.height).toBeLessThanOrEqual(bar!.width >= 600 ? 40 : 90);

    // Splitting still divides that same area; it must not add a pane beside an
    // already-empty track.
    await primary.getByTestId("pane-split-side-by-side").click();
    const left = await pane(page, "primary").boundingBox();
    const right = await pane(page, "secondary").boundingBox();
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    const used = left!.width + right!.width;
    expect(used).toBeLessThanOrEqual(area!.width);
    expect(used).toBeGreaterThan(area!.width * 0.9);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("splits one document side by side and keeps each pane's zoom independent", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    const primary = pane(page, "primary");
    await primary.getByTestId("pane-split-side-by-side").click();

    await expect(page.getByTestId("workspace-pane")).toHaveCount(2);
    const secondary = pane(page, "secondary");
    await expect(primary).toHaveAttribute("data-active", "true");
    await expect(paneMap(primary).locator(".veCircularView")).toBeVisible();
    await expect(paneMap(secondary).locator(".veCircularView")).toBeVisible();

    const primaryBefore = await viewBox(paneMap(primary));
    const secondaryBefore = await viewBox(paneMap(secondary));
    expect(primaryBefore).toBeTruthy();
    expect(secondaryBefore).toBe(primaryBefore);

    // Zoom only the second pane: its viewBox changes, the first pane's does not.
    await paneMap(secondary).locator(".veZoomCircularSlider .bp3-icon-plus").click();
    await expect.poll(async () => viewBox(paneMap(secondary))).not.toBe(secondaryBefore);
    expect(await viewBox(paneMap(primary))).toBe(primaryBefore);

    // Zoom the first pane: the two panes now hold different zoom levels.
    await paneMap(primary).locator(".veZoomCircularSlider .bp3-icon-plus").click();
    await expect.poll(async () => viewBox(paneMap(primary))).not.toBe(primaryBefore);
    expect(await viewBox(paneMap(primary))).not.toBe(await viewBox(paneMap(secondary)));

    // An edit in the second pane is projected into the first pane's map.
    await showSequence(secondary);
    const beforeRevision = await infoText(page, "info-document-revision");
    const primaryMarkup = await paneMap(primary).locator(".veCircularView").innerHTML();
    await clickResidue(secondary, 80);
    await page.keyboard.press("Delete");
    await expect.poll(() => infoLength(page)).toBe(239);
    await expect.poll(async () => paneMap(primary).getAttribute("data-revision")).toBe("1");
    expect(await paneMap(primary).getAttribute("data-revision")).not.toBe(beforeRevision);
    const editedMarkup = await paneMap(primary).locator(".veCircularView").innerHTML();
    expect(editedMarkup).not.toBe(primaryMarkup);
    await expect
      .poll(async () =>
        secondary.locator('[data-testid="ove-surface-map"]').getAttribute("data-revision"),
      )
      .toBe("1");

    await page.keyboard.press("Control+z");
    await expect.poll(() => infoLength(page)).toBe(240);
    await expect.poll(async () => paneMap(primary).getAttribute("data-revision")).toBe("2");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("shares one document selection between both panes of the same document", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    const primary = pane(page, "primary");
    await primary.getByTestId("pane-split-side-by-side").click();
    const secondary = pane(page, "secondary");
    await showSequence(primary);
    await showSequence(secondary);
    const primaryLayer = primary.locator(
      '.ove-surface--active[data-panel="sequence"] .veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)',
    );
    const secondaryLayer = secondary.locator(
      '.ove-surface--active[data-panel="sequence"] .veRowViewSelectionLayer:not(.cutsiteLabelSelectionLayer)',
    );

    // The first pane writes a full-document range; the document owns it, so the
    // second pane of the same document draws it too.
    await selectAllResidues(page, primary);
    await expect.poll(async () => infoText(page, "info-selection-spans")).toBe("1");
    const firstLength = await infoText(page, "info-selection-length");
    expect(firstLength).toBe("240");
    await expect(primaryLayer.first()).toBeVisible();
    await expect(secondaryLayer.first()).toBeVisible();

    // The second pane moves the document caret; the range is gone from both
    // views because the document has one selection, not one per pane.
    await secondary.getByRole("tab", { name: "Sequence", exact: true }).click();
    await clickResidue(secondary, 90);
    await expect.poll(() => caret(page)).not.toBe("none");
    const secondCaret = await caret(page);
    await expect.poll(async () => infoText(page, "info-selection-spans")).toBe("0");
    expect(await infoText(page, "info-selection-length")).toBe("0");
    await expect(primaryLayer).toHaveCount(0);
    await expect(secondaryLayer).toHaveCount(0);

    // Focusing the first pane reads the same document caret the second wrote.
    await primary.getByRole("tab", { name: "Sequence", exact: true }).click();
    await expect.poll(async () => infoText(page, "info-selection-spans")).toBe("0");
    expect(await infoText(page, "info-selection-caret")).toBe(secondCaret);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("moves a document between panes without losing revision, History or selection", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openFile(page, app, workspace.genbankTarget);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    const primary = pane(page, "primary");
    await primary.getByTestId("pane-split-side-by-side").click();
    const secondary = pane(page, "secondary");
    // A flat-file record opened from disk is named after its file, so the
    // 240 bp SnapGene fixture reads "plasmid.dna", not the parser placeholder.
    const otherName = (await secondary.textContent())?.includes("annotated_preservation")
      ? "annotated_preservation"
      : "plasmid.dna";

    await showSequence(primary);
    await clickResidue(primary, 70);
    await expect.poll(() => caret(page)).not.toBe("");
    await page.keyboard.press("Delete");
    await expect.poll(() => infoLength(page)).toBe(239);
    const movedCaret = await caret(page);
    expect(movedCaret).not.toBe("");
    const edited = {
      name: await infoText(page, "info-document-name"),
      revision: await infoText(page, "info-document-revision"),
      history: await infoText(page, "info-document-history"),
      length: await infoText(page, "info-document-length"),
    };
    expect(edited.revision).toBe("1");
    expect(edited.history).toBe("2");

    // Move the first pane's surface to the second pane (the panes exchange).
    await primary.getByTestId("pane-move").click();
    await expect(secondary).toHaveAttribute("data-active", "true");
    await expect(secondary).toContainText(edited.name);
    expect(await infoText(page, "info-document-name")).toBe(edited.name);
    expect(await infoText(page, "info-document-revision")).toBe(edited.revision);
    expect(await infoText(page, "info-document-history")).toBe(edited.history);
    expect(await infoText(page, "info-document-length")).toBe(edited.length);
    await expect.poll(() => caret(page)).toBe(movedCaret);
    await expect(
      secondary.locator('.ove-surface--active[data-panel="sequence"] .veRowViewCaret'),
    ).toBeVisible();

    // The other document moved to the first pane untouched.
    await expect(primary).toContainText(otherName);
    await expect
      .poll(async () =>
        primary.locator('[data-testid="ove-surface-map"]').getAttribute("data-revision"),
      )
      .toBe("0");
    expect(await page.getByTestId("document-tab").count()).toBe(2);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("closes a pane without closing its document", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openFile(page, app, workspace.genbankTarget);
    const primary = pane(page, "primary");
    await primary.getByTestId("pane-split-side-by-side").click();
    const secondary = pane(page, "secondary");
    await expect(page.getByTestId("workspace-pane")).toHaveCount(2);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    await secondary.getByTestId("pane-close").click();
    await expect(page.getByTestId("workspace-pane")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("pane-close")).toHaveCount(0);

    // The document that was in the closed pane is still open and can be shown
    // again; the remaining document was the active one.
    await expect.poll(() => infoText(page, "info-document-name")).toBe("annotated_preservation");
    await page.getByTestId("document-tab").first().click();
    await expect(page.getByTestId("document-tab").first()).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => infoText(page, "info-document-name")).toBe("plasmid.dna");
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("drags the pane divider in both orientations", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await pane(page, "primary").getByTestId("pane-split-side-by-side").click();
    const secondary = pane(page, "secondary");
    const divider = page.getByRole("separator", { name: "Resize document panes" });
    await expect(divider).toHaveAttribute("aria-orientation", "vertical");
    await expect(divider).toHaveAttribute("aria-valuenow", "50");

    const before = await secondary.boundingBox();
    const dividerBox = await divider.boundingBox();
    if (before === null || dividerBox === null) throw new Error("no pane geometry");
    const mouse = page.mouse;
    await mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + 100);
    await mouse.down();
    await mouse.move(dividerBox.x + dividerBox.width / 2 + 140, dividerBox.y + 100, {
      steps: 10,
    });
    await mouse.up();
    await expect
      .poll(async () => Number(await divider.getAttribute("aria-valuenow")))
      .toBeGreaterThan(50);
    const after = await secondary.boundingBox();
    expect(after?.x ?? 0).toBeGreaterThan(before.x);

    // Switch to a top-and-bottom split through the View menu.
    await chooseMenuItem(page, "View", "Split Window Top and Bottom");
    await expect(divider).toHaveAttribute("aria-orientation", "horizontal");
    // Start from the documented minimum so the upward drag has room at both
    // the minimum and the reference window size.
    await divider.focus();
    await page.keyboard.press("Home");
    await expect
      .poll(async () => Number(await divider.getAttribute("aria-valuenow")))
      .toBe(MIN_PANE_RATIO);
    const beforeVertical = await secondary.boundingBox();
    const verticalBox = await divider.boundingBox();
    if (beforeVertical === null || verticalBox === null) throw new Error("no pane geometry");
    const ratioBefore = Number(await divider.getAttribute("aria-valuenow"));
    await mouse.move(verticalBox.x + 100, verticalBox.y + verticalBox.height / 2);
    await mouse.down();
    await mouse.move(verticalBox.x + 100, verticalBox.y + verticalBox.height / 2 + 80, {
      steps: 10,
    });
    await mouse.up();
    await expect
      .poll(async () => Number(await divider.getAttribute("aria-valuenow")))
      .toBeGreaterThan(ratioBefore);
    const afterVertical = await secondary.boundingBox();
    expect(afterVertical?.y ?? 0).toBeGreaterThan(beforeVertical.y);

    // Keyboard resizing keeps the same documented semantics.
    await divider.focus();
    await page.keyboard.press("Home");
    const keyboardBefore = Number(await divider.getAttribute("aria-valuenow"));
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(async () => Number(await divider.getAttribute("aria-valuenow")))
      .toBeGreaterThan(keyboardBefore);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("shows a multifile map whose active document owns the edit target and inspector", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openFile(page, app, workspace.linearTarget);
    await chooseMenuItem(page, "View", "Multifile Map");

    const region = page.getByRole("region", { name: "Multifile map" });
    await expect(region).toBeVisible();
    const tiles = page.getByTestId("multifile-tile");
    await expect(tiles).toHaveCount(2);

    // Each tile mounts the panel its own document topology needs: the first
    // document is a plasmid and the second is linear, so the two summaries
    // must not share one panel choice.
    const circularMap = tiles.nth(0).locator('[data-testid="ove-surface-map"]');
    const linearMap = tiles.nth(1).locator('[data-testid="ove-surface-map"]');
    await expect(circularMap.locator(".veCircularView")).toBeVisible();
    await expect(circularMap.locator(".veLinearView")).toHaveCount(0);
    await expect(linearMap.locator(".veLinearView")).toBeVisible();
    await expect(linearMap.locator(".veCircularView")).toHaveCount(0);

    const activeTile = page.locator('[data-testid="multifile-tile"][data-active="true"]');
    await expect(activeTile).toContainText("annotated_linear");
    expect(await infoText(page, "info-document-name")).toBe("annotated_linear");

    // Click another map: that document becomes the active edit target.
    await tiles.first().getByTestId("multifile-tile-activate").click();
    await expect(tiles.first()).toHaveAttribute("data-active", "true");
    await expect(tiles.nth(1)).toHaveAttribute("data-active", "false");
    await expect.poll(() => infoText(page, "info-document-name")).toBe("plasmid.dna");
    await expect(page.getByTestId("document-tab").first()).toHaveAttribute("aria-selected", "true");

    const activeMap = tiles.first().locator('[data-testid="ove-surface-map"]');
    const inactiveMap = tiles.nth(1).locator('[data-testid="ove-surface-map"]');
    const linearEditor = inactiveMap.locator(".veEditor").first();
    const linearEditorBefore = await linearEditor.elementHandle();
    expect(linearEditorBefore).not.toBeNull();
    const lengthBefore = await infoLength(page);
    // A feature arc click selects that feature through core (R4a geometry), and
    // Delete then removes its residues through the active document's authority.
    const featurePoint = await page.evaluate(() => {
      const tile = document.querySelector('[data-testid="multifile-tile"][data-active="true"]');
      const group = tile?.querySelector(".veCircularViewFeature");
      const path = group?.querySelector("path");
      if (path === null || path === undefined) return null;
      const local = path.getPointAtLength(path.getTotalLength() * 0.5);
      const svg = path.ownerSVGElement;
      const matrix = path.getScreenCTM();
      if (svg === null || matrix === null) return null;
      const point = svg.createSVGPoint();
      point.x = local.x;
      point.y = local.y;
      const screen = point.matrixTransform(matrix);
      return { x: screen.x, y: screen.y };
    });
    if (featurePoint === null) throw new Error("multifile feature arc missing");
    await page.mouse.click(featurePoint.x, featurePoint.y);
    await expect
      .poll(async () => Number.parseInt(await infoText(page, "info-selection-length"), 10))
      .toBeGreaterThan(0);

    await page.keyboard.press("Delete");
    await expect.poll(() => infoLength(page)).toBeLessThan(lengthBefore);
    const editedLength = await infoLength(page);
    expect(editedLength).toBeGreaterThan(0);
    await expect.poll(async () => activeMap.getAttribute("data-revision")).toBe("1");
    await expect.poll(async () => inactiveMap.getAttribute("data-revision")).toBe("0");
    await expect(page.getByTestId("info-document-revision")).toHaveText("1");
    await expect(tiles.nth(1)).toContainText("revision 0");

    await page.keyboard.press("Control+z");
    await expect.poll(() => infoLength(page)).toBe(lengthBefore);
    await expect(page.getByTestId("info-document-revision")).toHaveText("2");

    // Editing the active plasmid must not remount the untouched linear tile.
    await expect
      .poll(async () =>
        linearEditorBefore === null
          ? true
          : linearEditorBefore.evaluate((node) => node.isConnected),
      )
      .toBe(true);
    await expect(inactiveMap.locator(".veLinearView")).toBeVisible();

    // Closing the active document while several maps are shown keeps the
    // summary and makes the remaining document active.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("close-document-dialog")).toBeVisible();
    await page.getByTestId("close-document-dialog-recovery").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(tiles).toHaveCount(1);
    await expect(tiles.first()).toHaveAttribute("data-active", "true");
    await expect.poll(() => infoText(page, "info-document-name")).toBe("annotated_linear");
    await expect(
      tiles.first().locator('[data-testid="ove-surface-map"] .veLinearView'),
    ).toBeVisible();
    await expect(region).toBeVisible();

    await page.getByTestId("multifile-close").click();
    await expect(region).toHaveCount(0);
    await expect(page.getByTestId("workspace-pane")).toHaveCount(1);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("keeps every view tab, pane action and divider reachable at the minimum window", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchWorkspace(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget);
    await openFile(page, app, workspace.genbankTarget);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    // The window policy clamps to 960x640; run the whole layout at that size.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(960, 640);
    });
    await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(960);
    const viewport = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    expect(viewport.width).toBeGreaterThanOrEqual(900);
    expect(viewport.height).toBeLessThanOrEqual(640);
    expect(viewport.height).toBeGreaterThanOrEqual(600);

    const primary = pane(page, "primary");
    await expectPaneChromeReachable(primary);
    await expectEveryViewTabClickable(primary);

    // The multifile map is its own document-area layout; its control stays
    // reachable and the pane grid returns unchanged.
    await primary.getByTestId("pane-multifile").click();
    const multifile = page.getByRole("region", { name: "Multifile map" });
    await expect(multifile).toBeVisible();
    await expect(page.getByTestId("multifile-tile")).toHaveCount(2);
    await expect(page.getByTestId("multifile-close")).toBeVisible();
    expect(await isTopmost(page.getByTestId("multifile-close"))).toBe(true);
    await page.getByTestId("multifile-close").click();
    await expect(multifile).toHaveCount(0);
    await expect(page.getByTestId("workspace-pane")).toHaveCount(1);

    // Side by side: both panes keep every tab and action reachable.
    await primary.getByTestId("pane-split-side-by-side").click();
    await expect(page.getByTestId("workspace-pane")).toHaveCount(2);
    const secondary = pane(page, "secondary");
    await expectPaneChromeReachable(primary);
    await expectPaneChromeReachable(secondary);
    await expectEveryViewTabClickable(primary);
    await expectEveryViewTabClickable(secondary);
    await expectPaneDividerReachable(page, "vertical");

    // The move action is reachable and still moves the document.
    await primary.getByTestId("pane-move").click();
    await expect(secondary).toHaveAttribute("data-active", "true");
    await expect(page.getByTestId("workspace-pane")).toHaveCount(2);

    // Top and bottom: the same guarantees on the horizontal split.
    await chooseMenuItem(page, "View", "Split Window Top and Bottom");
    await expect(page.getByTestId("workspace-pane")).toHaveCount(2);
    await expectPaneChromeReachable(primary);
    await expectPaneChromeReachable(secondary);
    await expectEveryViewTabClickable(primary);
    await expectEveryViewTabClickable(secondary);
    await expectPaneDividerReachable(page, "horizontal");

    // Multifile from a split, then the close-pane action collapses to one pane.
    await primary.getByTestId("pane-multifile").click();
    await expect(multifile).toBeVisible();
    expect(await isTopmost(page.getByTestId("multifile-close"))).toBe(true);
    await page.getByTestId("multifile-close").click();
    await expect(multifile).toHaveCount(0);
    await expect(page.getByTestId("workspace-pane")).toHaveCount(2);
    await secondary.getByTestId("pane-close").click();
    await expect(page.getByTestId("workspace-pane")).toHaveCount(1);
    await expectPaneChromeReachable(primary);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
