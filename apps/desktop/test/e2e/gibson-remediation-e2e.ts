/**
 * Shared interaction helpers for the Gibson remediation QA lane.
 *
 * These drive the real renderer only through user gestures and the app's own
 * published test ids. Two geometry helpers are here because the pinned OVE row
 * view is a virtualised, monospaced canvas whose base width is not exposed as a
 * prop: they read the rendered row rectangles and click a character centre.
 * Nothing here imports the planning code under test.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";

export const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "gibson-remediation-qa-e2e";

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

export function createWorkspaceRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-gibson-qa-"));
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

export async function launchApp(
  root: string,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(path.join(root, "user-data")),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  return { app, page };
}

interface DialogSeam {
  setNextOpenPath(path: string | null): void;
}

export async function openFileThroughSeam(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await app.evaluate((_electron, next) => {
    const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: DialogSeam })
      .__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(next);
  }, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

export async function chooseMenuItem(
  page: Page,
  menu: string,
  item: RegExp | string,
): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item })
    .click();
}

export async function createDnaDocument(
  page: Page,
  name: string,
  residues: string,
  topology: "linear" | "circular",
  expectedTabs: number,
): Promise<void> {
  await chooseMenuItem(page, "File", /^New DNA or RNA File/);
  const dialog = page.getByTestId("new-document-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("new-document-name").fill(name);
  await dialog.getByTestId("new-document-topology").selectOption(topology);
  await dialog.getByTestId("new-document-sequence").fill(residues);
  await dialog.getByTestId("new-document-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

export async function activateDocument(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).click();
  await expect(page.getByTestId("document-tab").filter({ hasText: name })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

export async function openGibsonAssembly(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  await page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: "Gibson Assembly®", exact: true })
    .click();
  await page
    .getByRole("menu", { name: "Gibson Assembly®" })
    .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
    .click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

export function infoText(page: Page, testId: string): Promise<string> {
  return page
    .getByTestId(testId)
    .textContent()
    .then((text) => (text ?? "").trim());
}

/** The Vector tab's own sentence. */
export async function vectorFacts(dialog: Locator): Promise<string> {
  // The resolved plan sentence is its own line; fall back to the older facts
  // notice for a build that has not adopted it yet.
  const plan = dialog.getByTestId("assembly-vector-plan");
  if ((await plan.count()) > 0) return ((await plan.textContent()) ?? "").trim();
  return ((await dialog.getByTestId("assembly-vector-facts").textContent()) ?? "").trim();
}

/**
 * The planned vector's length, from the resolve preview's own measure. The
 * canvas's `data-preview-length` is the source now (the preview draws the source
 * and the plan on top of it), so the planned length is its own attribute.
 */
export async function plannedVectorLength(dialog: Locator): Promise<number> {
  const canvas = dialog.getByTestId("assembly-vector-preview-canvas");
  const planned = await canvas.getAttribute("data-planned-length");
  if (planned !== null) return Number(planned);
  return Number(await canvas.getAttribute("data-preview-length"));
}

/** Strip grouping and dash variants so a sentence can be compared by number. */
export function normalise(text: string): string {
  return text
    .replaceAll(",", "")
    .replace(/[\u2013\u2014]/gu, "-")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Open the Find bar, type `query`, and settle on its first match. */
export async function clickSearchHit(page: Page, query: string): Promise<void> {
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await page.getByTestId("find-input").fill(query);
  await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
  await page.getByTestId("find-close").click();
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
  // These journeys click a sequence row next; the old modal navigated to the
  // sequence view, so keep the same starting point.
  await page.getByRole("tab", { name: "Sequence", exact: true }).click();
}

interface RowGeometry {
  readonly row: number;
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly charWidth: number;
}

interface RowReadout {
  readonly bps: number;
  readonly rows: readonly RowGeometry[];
}

/**
 * The rendered rows of the active document sequence view. `bps` is the modal
 * row length: the last row can be short and a per-row feature axis can add
 * shorter text nodes, so the first row is not a safe denominator.
 */
async function readSequenceRows(page: Page): Promise<RowReadout | null> {
  return page.evaluate(() => {
    const scope = document.querySelector('.ove-surface--active[data-panel="sequence"]');
    if (scope === null) return null;
    const geometry = [...scope.querySelectorAll<HTMLElement>("[data-row-number]")].map((row) => {
      const svg = row.querySelector("svg.rowViewTextContainer");
      const box = (svg ?? row).getBoundingClientRect();
      const text = svg?.querySelector("text")?.textContent?.length ?? 0;
      return {
        row: Number(row.getAttribute("data-row-number")),
        x: box.x,
        y: box.y,
        height: box.height,
        charWidth: text === 0 ? 0 : box.width / text,
        textLength: text,
      };
    });
    const counts = new Map<number, number>();
    for (const entry of geometry) {
      counts.set(entry.textLength, (counts.get(entry.textLength) ?? 0) + 1);
    }
    const bps = [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? 0;
    return {
      bps,
      rows: geometry.map(({ textLength: _textLength, ...rest }) => rest),
    };
  });
}

/**
 * Click the character centre for one 0-based residue in the active sequence
 * view, paced past the pinned view's 200 ms click-vs-drag threshold.
 */
async function clickSequenceBase(page: Page, base: number): Promise<RowGeometry | null> {
  const readout = await readSequenceRows(page);
  if (readout === null || readout.bps === 0) return null;
  const rowNumber = Math.floor(base / readout.bps);
  const row = readout.rows.find((entry) => entry.row === rowNumber);
  if (row === undefined) return null;
  const x = row.x + (base - rowNumber * readout.bps + 0.5) * row.charWidth;
  const y = row.y + row.height / 2;
  await page.mouse.click(x, y);
  await page.waitForTimeout(350);
  return { ...row, x, y };
}

/**
 * Place the document caret on the boundary before 0-based `base`, the way a
 * user does. A motif search first scrolls the target row into view; a click
 * outside the search's own range clears it, because the pinned view keeps an
 * existing selection when the click lands inside it. The final click is
 * calibrated against the Info panel's own caret readout, so a one-pixel row
 * geometry difference cannot silently move the expectation.
 */
export async function placeDocumentCaret(
  page: Page,
  base: number,
  clearBase: number,
): Promise<number> {
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
  await page.waitForTimeout(500);
  const cleared = await clickSequenceBase(page, clearBase);
  expect(cleared, `the clearing row for base ${String(clearBase)} is not rendered`).not.toBeNull();
  let anchor = await clickSequenceBase(page, base);
  expect(anchor, `the row for base ${String(base)} is not rendered`).not.toBeNull();
  let caret = Number(await infoText(page, "info-selection-caret"));
  for (let attempt = 0; attempt < 4 && caret !== base; attempt += 1) {
    const delta = base - caret;
    if (!Number.isFinite(caret)) break;
    await page.mouse.click(anchor!.x + delta * anchor!.charWidth, anchor!.y);
    await page.waitForTimeout(350);
    anchor = {
      ...anchor!,
      x: anchor!.x + delta * anchor!.charWidth,
    };
    caret = Number(await infoText(page, "info-selection-caret"));
  }
  expect(
    caret,
    `document caret must land before 0-based ${String(base)} (UI position ${String(base + 1)}); the Info panel reports ${String(caret)}`,
  ).toBe(base);
  return caret;
}

export interface WorkspaceSelection {
  readonly kind: string;
  readonly start: number | null;
  readonly end: number | null;
  readonly text: string;
}

export async function workspaceSelection(dialog: Locator): Promise<WorkspaceSelection> {
  const workspace = dialog.getByTestId("assembly-vector-workspace");
  const start = await workspace.getAttribute("data-selected-start");
  const end = await workspace.getAttribute("data-selected-end");
  return {
    kind: (await workspace.getAttribute("data-selected-kind")) ?? "none",
    start: start === null || start === "" ? null : Number(start),
    end: end === null || end === "" ? null : Number(end),
    text: (await workspace.getAttribute("data-selected-text")) ?? "",
  };
}

/** Click one annotated feature's label in the wizard's own map. */
export async function clickWorkspaceFeature(dialog: Locator, label: string): Promise<void> {
  const workspace = dialog.getByTestId("assembly-vector-workspace");
  if ((await workspace.getAttribute("data-view")) !== "map") {
    await dialog.getByTestId("assembly-vector-workspace-map").click();
  }
  const target = workspace.getByText(label, { exact: true }).first();
  await expect(target).toBeVisible();
  await target.click();
}

/**
 * Click at a given base fraction in the wizard's wrapped sequence view.
 *
 * The view draws readable bases across wrapped rows, so the fraction picks a
 * column in the first rendered row rather than that base in the molecule;
 * callers read the app's own selection back and derive expectations from that,
 * never from the requested value.
 */
export async function clickWorkspaceLinear(
  page: Page,
  dialog: Locator,
  base: number,
  length: number,
): Promise<void> {
  const workspace = dialog.getByTestId("assembly-vector-workspace");
  if ((await workspace.getAttribute("data-view")) !== "sequence") {
    await dialog.getByTestId("assembly-vector-workspace-sequence").click();
  }
  const rowView = workspace.locator(".veRowView").first();
  await expect(rowView).toBeVisible();
  // The row view scrolls itself to the current selection on mount and earlier
  // actions can leave outer dialog scroll containers scrolled; reset every
  // scrollable ancestor (and the row view itself) so the measured base band is
  // the one actually hit-tested.
  await page.waitForTimeout(200);
  await rowView.evaluate((element) => {
    let node: HTMLElement | null = element as HTMLElement;
    while (node !== null && node !== document.documentElement) {
      if (node.scrollTop !== 0) node.scrollTop = 0;
      if (node.scrollLeft !== 0) node.scrollLeft = 0;
      node = node.parentElement;
    }
  });
  await page.waitForTimeout(100);
  const fraction = base / length;
  // Click the base band of the first fully visible row, not a feature lane:
  // the wrap means the requested base is not on a rendered row, and a lane's
  // own click handler stops the event without moving the selection. Require
  // the row to lie inside its clipping ancestors and be the hit target.
  // eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one hit test checks row bounds, clipping ancestors and element hit
  const point = await rowView.evaluate((element, f) => {
    const scope = element.getBoundingClientRect();
    const svgFor = (row: HTMLElement): SVGSVGElement | null =>
      row.querySelector<SVGSVGElement>("svg.rowViewTextContainer");
    for (const row of element.querySelectorAll<HTMLElement>("[data-row-number]")) {
      const svg = svgFor(row);
      if (svg === null) continue;
      const box = svg.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      const x = box.left + f * box.width;
      const y = box.top + box.height / 2;
      if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
      const hit = document.elementFromPoint(x, y);
      if (hit === null || (hit !== svg && !svg.contains(hit))) continue;
      // Reject rows clipped by an ancestor's box even when hit testing passes
      // through an overlapping element.
      let clipped = false;
      let ancestor: Element | null = svg.parentElement;
      while (ancestor !== null && ancestor !== document.documentElement) {
        const style = getComputedStyle(ancestor);
        if (style.overflowX !== "visible" || style.overflowY !== "visible") {
          const clip = ancestor.getBoundingClientRect();
          if (box.top < clip.top - 1 || box.bottom > clip.bottom + 1) {
            clipped = true;
            break;
          }
        }
        ancestor = ancestor.parentElement;
      }
      if (clipped) continue;
      if (box.top < scope.top || box.bottom > scope.bottom) continue;
      return { x, y };
    }
    return null;
  }, fraction);
  expect(point, "the workspace sequence view has no visible base row").not.toBeNull();
  await page.mouse.click(point!.x, point!.y);
  await page.waitForTimeout(350);
}

/**
 * The planned vector's residues. The preview draws the source with the plan on
 * top, so the planned molecule is the source rotated to the plan's origin and
 * cut to its kept length - the same construction `planVector` applies.
 */
export async function plannedVectorSequence(page: Page, dialog: Locator): Promise<string> {
  // Vector contract: an earlier inspection may already have opened the plan.
  const details = dialog.getByTestId("assembly-vector-prepared-details");
  if ((await details.getAttribute("open")) === null) {
    await dialog.getByTestId("assembly-vector-prepared-details-summary").click();
  }
  const canvas = dialog.getByTestId("assembly-vector-preview-canvas");
  await expect(canvas).toBeVisible();
  const planned = Number(await canvas.getAttribute("data-planned-length"));
  const originText = await canvas.getAttribute("data-planned-origin");
  const origin = originText === null || originText === "" ? 0 : Number(originText);
  const source = await page.evaluate(() => {
    const node = document.querySelector('[data-testid="assembly-vector-preview-canvas"]');
    if (node === null) throw new Error("the planned-vector preview is not mounted");
    const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    if (fiberKey === undefined) throw new Error("the preview has no fiber");
    interface Fiber {
      readonly memoizedProps?: Record<string, unknown>;
      readonly return?: Fiber | null;
    }
    let fiber = (node as unknown as Record<string, unknown>)[fiberKey] as Fiber | null;
    while (fiber !== null && fiber !== undefined) {
      const props = fiber.memoizedProps;
      const document = props?.["document"] as { residues?: string } | undefined;
      if (typeof document?.residues === "string" && document.residues.length > 0) {
        return document.residues;
      }
      fiber = fiber.return ?? null;
    }
    throw new Error("the preview has no source document");
  });
  const rotated = `${source.slice(origin)}${source.slice(0, origin)}`;
  return rotated.slice(0, planned);
}

export interface VectorPrimerPanel {
  readonly forward: string;
  readonly reverse: string;
  readonly forwardBinding: string;
  readonly reverseBinding: string;
  readonly ampliconLength: number;
  readonly text: string;
}

/** Parse the Vector tab's designed primer panel into its published numbers. */
export async function vectorPrimerPanel(dialog: Locator): Promise<VectorPrimerPanel> {
  const panel = dialog.getByTestId("assembly-gibson-vector-primers");
  await expect(panel).toBeVisible();
  const text = ((await panel.textContent()) ?? "").replace(/\s+/gu, " ").trim();
  const forwardRow = panel.getByTestId("assembly-gibson-vector-primers-forward");
  const reverseRow = panel.getByTestId("assembly-gibson-vector-primers-reverse");
  const forward = await forwardRow
    .getByTestId("assembly-gibson-vector-primers-sequence-forward")
    .inputValue();
  const reverse = await reverseRow
    .getByTestId("assembly-gibson-vector-primers-sequence-reverse")
    .inputValue();
  const forwardText = ((await forwardRow.textContent()) ?? "").replace(/\s+/gu, " ").trim();
  const reverseText = ((await reverseRow.textContent()) ?? "").replace(/\s+/gu, " ").trim();
  const forwardBinding = /binding (\d+)\u2013(\d+) in the original molecule/u.exec(forwardText);
  const reverseBinding = /binding (\d+)\u2013(\d+) in the original molecule/u.exec(reverseText);
  const amplified = /Amplified vector: ([\d,]+) bp/u.exec(text);
  expect(forward, `the forward primer sequence is not published: ${forwardText}`).not.toBe("");
  expect(reverse, `the reverse primer sequence is not published: ${reverseText}`).not.toBe("");
  expect(forwardBinding, `the forward primer line is not published: ${forwardText}`).not.toBeNull();
  expect(reverseBinding, `the reverse primer line is not published: ${reverseText}`).not.toBeNull();
  expect(amplified, `the amplicon length is not published: ${text}`).not.toBeNull();
  return {
    forward,
    reverse,
    forwardBinding: `${forwardBinding![1]!}\u2013${forwardBinding![2]!}`,
    reverseBinding: `${reverseBinding![1]!}\u2013${reverseBinding![2]!}`,
    ampliconLength: Number(amplified![1]!.replaceAll(",", "")),
    text,
  };
}

export async function designVectorPrimers(dialog: Locator): Promise<VectorPrimerPanel> {
  await dialog.getByTestId("assembly-gibson-vector-design").click();
  await expect(dialog.getByTestId("assembly-gibson-vector-primers")).toBeVisible({
    timeout: 30_000,
  });
  return vectorPrimerPanel(dialog);
}
