/**
 * CU11 revised primer lane: the approved workbench row actions and the binding
 * workspace, driven in the real Electron app.
 *
 * The independent review at `94ef2a63` recorded that the Fragment workbench had
 * both editable designed rows but no Copy/Inspect row actions and no binding
 * inspector. The first correction pass added the controls but rendered the
 * inspector inline in the lower primer quadrant; the approved asset shows the
 * binding view replacing the Fragment workspace's upper-left Map pane, with the
 * rows still below. This spec asserts the corrected state:
 *
 *  - both rows name their side, print the oligo's 5'/3' ends and its own length,
 *    and expose keyboard-operable Copy and Inspect controls;
 *  - Copy writes the row's published oligo through the one existing system
 *    clipboard bridge, names the outcome, and leaves the field and the document
 *    unchanged;
 *  - Inspect opens the binding view in the upper-left DNA quadrant, over the same
 *    planned template and the existing OVE preview, replacing the Map canvas
 *    while the real workspace tab strip stays mounted with Sequence active;
 *    selecting another view exits the detail and Back returns the Map default,
 *    with the template coordinates explicitly labelled as the template frame;
 *    the row pane no longer hosts the inspector;
 *  - the binding view draws actual OVE binding context (not an unavailable
 *    fallback) and shows the published Tm, annealed length and single designed
 *    site while naming the one analysis this build does not publish;
 *  - focus moves to the binding heading, Back restores it to the opener, a row
 *    or published-snapshot change closes the view, and the Map is the default
 *    state after any close;
 *  - at the approved 1280x800 size the rows and both actions stay reachable and
 *    the panes add no horizontal overflow.
 *
 * Nothing here changes a document, a design or a History node, and no assertion
 * is relaxed to fit the current rendering.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  activateDocument,
  choosePrimers,
  chooseRowSource,
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  selectRowFeature,
} from "../fixtures/gibson-linear/harness";
import {
  INS_EDGE_SPAN,
  INS_REGION_SPAN,
  INSERT_NAME,
  INSERT_SPAN,
  VECTOR_NAME,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";

test.describe.configure({ timeout: 360_000 });

/* ------------------------------------------------------------------------- *
 * Opt-in native-size capture of the two corrected states only
 * ------------------------------------------------------------------------- */

const CAPTURE_DIR = process.env.SLAPGENE_CU11_PRIMER_CAPTURE_DIR;
const COMPACT_CAPTURE_DIR = process.env.SLAPGENE_CU11_PRIMER_COMPACT_CAPTURE_DIR;
const CAPTURE_VIEWPORT = { width: 1280, height: 800 } as const;

interface CaptureEntry {
  readonly state: string;
  readonly theme: string;
  readonly png: string;
  readonly pngSha256: string;
  readonly width: number;
  readonly height: number;
  readonly facts: string;
  readonly factsSha256: string;
  readonly capturedAt: string;
  readonly baselineSha: string;
  readonly oveCommit: string;
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly platform: string;
  readonly buildId: string | null;
}

const CAPTURES: CaptureEntry[] = [];
const REPO_ROOT = path.resolve(__dirname, "../../../..");

function git(args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  return typeof result.stdout === "string" ? result.stdout : "";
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

async function captureProvenance(app: ElectronApplication): Promise<{
  readonly baselineSha: string;
  readonly oveCommit: string;
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly platform: string;
  readonly buildId: string | null;
}> {
  const identity = await app.evaluate(() => ({
    electron: process.versions.electron ?? "unknown",
    chromium: process.versions.chrome ?? "unknown",
  }));
  return {
    baselineSha: git(["rev-parse", "HEAD"]).trim(),
    oveCommit: readOvePin(),
    electronVersion: identity.electron,
    chromiumVersion: identity.chromium,
    platform: `${process.platform} ${process.arch}`,
    buildId: process.env.SLAPGENE_BUILD_ID ?? null,
  };
}

function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

/** PNG native dimensions from the IHDR chunk. */
function pngSize(target: string): { readonly width: number; readonly height: number } {
  const buffer = readFileSync(target);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * One full-viewport Electron screenshot plus its facts.
 *
 * The fingerprint is the native screenshot at 1280x800, the approved asset
 * size, not a scaled dialog crop; the manifest records the PNG's own dimensions
 * and hashes so the bytes are checkable.
 */
async function capture(
  app: ElectronApplication,
  name: string,
  page: Page,
  theme: string,
  facts: Record<string, unknown>,
): Promise<void> {
  if (CAPTURE_DIR === undefined) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  const png = path.join(CAPTURE_DIR, `${name}.png`);
  const factsPath = path.join(CAPTURE_DIR, `${name}.json`);
  await page.screenshot({ path: png, animations: "disabled" });
  const size = pngSize(png);
  expect(size, `${name} is captured at the native viewport`).toEqual(CAPTURE_VIEWPORT);
  const capturedAt = new Date().toISOString();
  const provenance = await captureProvenance(app);
  const record = {
    schema: 1,
    state: name,
    theme,
    viewport: CAPTURE_VIEWPORT,
    nativeSize: size,
    capturedAt,
    ...provenance,
    ...facts,
    png: path.basename(png),
    pngSha256: sha256File(png),
  };
  writeFileSync(factsPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  CAPTURES.push({
    state: name,
    theme,
    png: path.basename(png),
    pngSha256: record.pngSha256,
    width: size.width,
    height: size.height,
    facts: path.basename(factsPath),
    factsSha256: sha256File(factsPath),
    capturedAt,
    ...provenance,
  });
}

test.afterAll(() => {
  if (CAPTURE_DIR === undefined || CAPTURES.length === 0) return;
  const first = CAPTURES[0];
  if (first === undefined) return;
  writeFileSync(
    path.join(CAPTURE_DIR, "manifest-1280x800.json"),
    `${JSON.stringify(
      {
        schema: 1,
        viewport: CAPTURE_VIEWPORT,
        baselineSha: first.baselineSha,
        oveCommit: first.oveCommit,
        electronVersion: first.electronVersion,
        chromiumVersion: first.chromiumVersion,
        platform: first.platform,
        buildId: first.buildId,
        captures: CAPTURES,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
});

/* ------------------------------------------------------------------------- *
 * Shared interaction
 * ------------------------------------------------------------------------- */

async function resize(app: ElectronApplication, page: Page, width: number, height: number) {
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
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(height);
}

/** Open both annotated sources, design the insert pair and stay on Fragments. */
async function openDesignedWorkbench(page: Page, app: ElectronApplication, root: string) {
  const fixtures = writeTwoPartFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, VECTOR_NAME);

  const revisionBefore = await optionalText(page.getByTestId("info-document-revision"));
  const dialog = await openGibsonAssembly(page);
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await selectRowFeature(
    dialog,
    0,
    WINDOW_FEATURE,
    `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
  );
  const designed = await choosePrimers(page, dialog);
  expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-primer-name-0")).toBeVisible();
  await expect(dialog.getByTestId("assembly-primer-name-1")).toBeVisible();
  return { dialog, revisionBefore };
}

async function optionalText(locator: Locator): Promise<string | null> {
  if ((await locator.count()) === 0) return null;
  return (await locator.textContent())?.trim() ?? null;
}

async function clipboardText(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ clipboard }) => clipboard.readText());
}

interface PreviewFeatureFact {
  readonly id: string;
  readonly title: string;
  readonly label: string;
  readonly direction: "forward" | "reverse" | "unknown";
  readonly visible: boolean;
  readonly labelVisible: boolean;
  readonly withinCanvas: boolean;
}

/** The source annotations OVE draws inside the binding window, in draw order. */
async function previewFeatureFacts(preview: Locator): Promise<PreviewFeatureFact[]> {
  const features = preview.locator(".veRowView .veRowViewFeaturesContainer g.veRowViewFeature");
  await expect.poll(async () => features.count(), { timeout: 10_000 }).toBeGreaterThan(0);
  return features.evaluateAll((nodes) => {
    const canvas = nodes[0]?.closest('[data-testid="primer-hybridization-preview-canvas"]') ?? null;
    const canvasRect = canvas?.getBoundingClientRect() ?? null;
    const textOf = (node: Element | null): string => (node?.textContent ?? "").trim();
    const firstLine = (text: string): string => (text.split("\n")[0] ?? "").trim();
    const directionOf = (node: Element): "forward" | "reverse" | "unknown" => {
      if (node.classList.contains("ann-forward")) return "forward";
      if (node.classList.contains("ann-reverse")) return "reverse";
      return "unknown";
    };
    const shown = (style: CSSStyleDeclaration, rect: DOMRect | null): boolean =>
      rect !== null &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      rect.width > 0 &&
      rect.height > 0;
    const withinCanvas = (rect: DOMRect, bounds: DOMRect | null): boolean =>
      bounds !== null &&
      rect.left >= bounds.left - 1 &&
      rect.right <= bounds.right + 1 &&
      rect.top >= bounds.top - 1 &&
      rect.bottom <= bounds.bottom + 1;
    return nodes.map((node) => {
      const labelNode = node.querySelector<SVGTextElement>("text.veLabelText");
      const rect = node.getBoundingClientRect();
      const labelRect = labelNode === null ? null : labelNode.getBoundingClientRect();
      const labelStyle = labelNode === null ? null : getComputedStyle(labelNode);
      return {
        id: node.getAttribute("data-id") ?? "",
        title: firstLine(textOf(node.querySelector("title"))),
        label: textOf(labelNode),
        direction: directionOf(node),
        visible: shown(getComputedStyle(node), rect),
        labelVisible: labelNode !== null && labelStyle !== null && shown(labelStyle, labelRect),
        withinCanvas: withinCanvas(rect, canvasRect),
      };
    });
  });
}

/**
 * The candidate primer annotation OVE draws inside the binding window.
 *
 * The unpaired 5' extension has no template coordinate, so the preview must
 * draw only the annealed footprint: no inserted extension box and a path width
 * equal to the annealed interval, oriented with its template strand.
 */
async function expectPrimerAnnotation(
  preview: Locator,
  side: "forward" | "reverse",
): Promise<void> {
  const windowNode = preview.getByTestId("primer-hybridization-preview-window");
  const annealedLength = Number(await windowNode.getAttribute("data-primer-annealed-length"));
  const extensionLength = Number(await windowNode.getAttribute("data-primer-extension-length"));
  const charWidth = Number(await windowNode.getAttribute("data-preview-char-width"));
  expect(annealedLength, "the window publishes the annealed length").toBeGreaterThan(0);
  expect(extensionLength, "the window publishes the extension length").toBeGreaterThan(0);
  expect(charWidth, "the window publishes its fitted base width").toBeGreaterThan(0);
  const annotation = preview.locator('g[data-id="primer:hybridization-preview-candidate"]');
  await expect(annotation).toHaveCount(1);
  const facts = await annotation.evaluate((node) => {
    // The primer <g> also nests a <pattern> whose first <path> is the hatch
    // stroke pattern, not the drawn primer arrow: read the <g>'s direct path.
    const path =
      [...node.children].find(
        (child): child is SVGPathElement => child.tagName.toLowerCase() === "path",
      ) ?? null;
    if (path === null) throw new Error("primer annotation has no path");
    // OVE's StackedAnnotations renders the primer base text as a sibling of the
    // annotation <g> inside the same positioning <svg>, not inside the <g>.
    const position = node.closest("svg");
    if (position === null) throw new Error("primer annotation has no positioning svg");
    return {
      direction: node.classList.contains("ann-forward")
        ? "forward"
        : node.classList.contains("ann-reverse")
          ? "reverse"
          : "unknown",
      bases: [...position.querySelectorAll("text.tg-primer-bases tspan")]
        .map((span) => span.textContent ?? "")
        .join(""),
      insertBoxes: position.querySelectorAll(
        "text.tg-primer-bases-insert, [data-insert-bases], text.tg-primer-bases-insert tspan",
      ).length,
      pathWidth: path.getBBox().width,
    };
  });
  expect(facts.direction, `${side}: primer annotation keeps its template strand`).toBe(side);
  expect(facts.insertBoxes, `${side}: unpaired extension is not drawn on the template`).toBe(0);
  expect(facts.bases.length, `${side}: primer bases are the annealed footprint`).toBe(
    annealedLength,
  );
  expect(
    facts.pathWidth,
    `${side}: drawn path spans the annealed interval, not footprint plus extension`,
  ).toBeGreaterThan((annealedLength - 1) * charWidth);
  expect(facts.pathWidth).toBeLessThan((annealedLength + 1) * charWidth);
}

async function previewWindowFacts(preview: Locator): Promise<{ start: number; length: number }> {
  const window = preview.getByTestId("primer-hybridization-preview-window");
  const start = Number(await window.getAttribute("data-window-start"));
  const length = Number(await window.getAttribute("data-window-length"));
  expect(Number.isInteger(start), "the preview reports its window start").toBe(true);
  expect(Number.isInteger(length) && length > 0, "the preview reports its window length").toBe(
    true,
  );
  return { start, length };
}

/**
 * The window-local 1-based inclusive range of a source feature after the row's
 * region clipping and the window clipping, from the existing fixture spans.
 */
function expectedFeatureWindowRange(
  featureSpan: { readonly start: number; readonly end: number },
  windowStart: number,
  windowLength: number,
): { readonly start: number; readonly end: number } | null {
  const keptStart = Math.max(featureSpan.start, INSERT_SPAN.start) - INSERT_SPAN.start;
  const keptEnd = Math.min(featureSpan.end, INSERT_SPAN.end) - INSERT_SPAN.start;
  const start = Math.max(keptStart, windowStart);
  const end = Math.min(keptEnd, windowStart + windowLength);
  return end > start ? { start: start - windowStart + 1, end: end - windowStart } : null;
}

function expectFeatureFact(
  facts: readonly PreviewFeatureFact[],
  name: string,
  expected: { readonly start: number; readonly end: number },
): void {
  const fact = facts.find((entry) => entry.label === name || entry.title.includes(` - ${name} - `));
  expect(fact, `${name} is drawn in the binding window`).toBeDefined();
  if (fact === undefined) return;
  expect(fact.id, `${name} keeps its source annotation id`).not.toBe("");
  expect(fact.label, `${name} keeps its source name as the drawn label`).toBe(name);
  expect(fact.direction, `${name} stays on the template top strand`).toBe("forward");
  expect(fact.visible, `${name} geometry is drawn`).toBe(true);
  expect(fact.labelVisible, `${name} label is drawn`).toBe(true);
  expect(fact.withinCanvas, `${name} stays inside the preview canvas`).toBe(true);
  expect(fact.title, `${name} is placed at its window-local clipped span`).toContain(
    ` - ${name} - Start: ${String(expected.start)} End: ${String(expected.end)}`,
  );
}

/** Forward binding: both fixture features intersect and clip to the window. */
async function expectForwardBindingAnnotations(preview: Locator): Promise<void> {
  const window = await previewWindowFacts(preview);
  const features = await previewFeatureFacts(preview);
  expect(
    features
      .filter((entry) => entry.labelVisible)
      .map((entry) => entry.label)
      .sort(),
  ).toEqual(["INS_EDGE", "INS_REGION"]);
  for (const [name, span] of [
    ["INS_EDGE", INS_EDGE_SPAN],
    ["INS_REGION", INS_REGION_SPAN],
  ] as const) {
    const expected = expectedFeatureWindowRange(span, window.start, window.length);
    expect(expected, `${name} intersects the forward binding window`).not.toBeNull();
    if (expected !== null) expectFeatureFact(features, name, expected);
  }
}

/** Reverse binding: only the kept-region feature reaches this window edge. */
async function expectReverseBindingAnnotations(preview: Locator): Promise<void> {
  const window = await previewWindowFacts(preview);
  const features = await previewFeatureFacts(preview);
  expect(features.filter((entry) => entry.labelVisible).map((entry) => entry.label)).toEqual([
    "INS_REGION",
  ]);
  expect(
    expectedFeatureWindowRange(INS_EDGE_SPAN, window.start, window.length),
    "the source-clipped edge does not reach the reverse binding window",
  ).toBeNull();
  const expected = expectedFeatureWindowRange(INS_REGION_SPAN, window.start, window.length);
  expect(expected, "INS_REGION intersects the reverse binding window").not.toBeNull();
  if (expected !== null) expectFeatureFact(features, "INS_REGION", expected);
}

/** The panel is inside the DNA quadrant's box, not merely somewhere on screen. */
async function expectInsideQuadrant(panel: Locator, quadrant: Locator): Promise<void> {
  const panelBox = await panel.boundingBox();
  const quadrantBox = await quadrant.boundingBox();
  expect(panelBox, "the binding view renders").not.toBeNull();
  expect(quadrantBox, "the DNA quadrant renders").not.toBeNull();
  if (panelBox === null || quadrantBox === null) return;
  expect(panelBox.x, "binding view starts inside the DNA quadrant").toBeGreaterThanOrEqual(
    quadrantBox.x - 1,
  );
  expect(panelBox.y, "binding view starts inside the DNA quadrant").toBeGreaterThanOrEqual(
    quadrantBox.y - 1,
  );
  expect(
    panelBox.x + panelBox.width,
    "binding view ends inside the DNA quadrant",
  ).toBeLessThanOrEqual(quadrantBox.x + quadrantBox.width + 1);
  expect(
    panelBox.y + panelBox.height,
    "binding view ends inside the DNA quadrant",
  ).toBeLessThanOrEqual(quadrantBox.y + quadrantBox.height + 1);
}

interface PrimerWorkbenchTargetFit {
  readonly key: string;
  readonly present: boolean;
  readonly insideViewport: boolean;
  readonly clearOfFooter: boolean;
  readonly clippedBy: readonly string[];
  readonly scrolledBy: readonly string[];
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  } | null;
}

interface PrimerWorkbenchFitFacts {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly footerTop: number | null;
  readonly targets: readonly PrimerWorkbenchTargetFit[];
}

/**
 * Measure the designed workbench in its initial unscrolled state.
 *
 * A target has to be inside the viewport, inside every clipping ancestor, and
 * clear of the dialog footer. Any non-zero scroll offset in a clipping ancestor
 * is reported, so a test cannot pass by having scrolled the quadrant first.
 */
async function primerWorkbenchFit(
  dialog: Locator,
  includeCopyStatuses = false,
): Promise<PrimerWorkbenchFitFacts> {
  return dialog.evaluate((root, withStatuses) => {
    const describeNode = (node: Element): string => {
      const testId = node.getAttribute("data-testid");
      if (testId !== null && testId !== "") return testId;
      if (node.classList.length > 0) {
        return `${node.tagName.toLowerCase()}.${node.classList[0] ?? ""}`;
      }
      return node.tagName.toLowerCase();
    };
    const footer = root.querySelector<HTMLElement>(".modal__footer");
    const footerBox = footer?.getBoundingClientRect();
    const footerTop = footerBox?.top ?? null;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const selectors: ReadonlyArray<readonly [string, string]> = [
      ["forward-row", '[data-testid="assembly-row-primers-0"] [data-primer-side="forward"]'],
      ["reverse-row", '[data-testid="assembly-row-primers-0"] [data-primer-side="reverse"]'],
      ["name-0", '[data-testid="assembly-primer-name-0"]'],
      ["name-1", '[data-testid="assembly-primer-name-1"]'],
      ["sequence-0", '[data-testid="assembly-primer-sequence-0"]'],
      ["sequence-1", '[data-testid="assembly-primer-sequence-1"]'],
      ["copy-0", '[data-testid="assembly-primer-copy-0-0"]'],
      ["copy-1", '[data-testid="assembly-primer-copy-0-1"]'],
      ["inspect-0", '[data-testid="assembly-primer-inspect-0-0"]'],
      ["inspect-1", '[data-testid="assembly-primer-inspect-0-1"]'],
      ["pair-status", '[data-testid="assembly-row-amplicon-0"]'],
      ["notice", '[data-testid="assembly-primer-0-best-effort"]'],
    ];
    const copyStatusSelectors: ReadonlyArray<readonly [string, string]> = withStatuses
      ? [
          ["copy-status-0", '[data-testid="assembly-primer-copy-status-0-0"]'],
          ["copy-status-1", '[data-testid="assembly-primer-copy-status-0-1"]'],
        ]
      : [];
    // eslint-disable-next-line complexity, project/cognitive-complexity -- one browser-side walker measures every target and clipping ancestor together
    const targets = [...selectors, ...copyStatusSelectors].map(([key, selector]) => {
      const element = root.querySelector<HTMLElement>(selector);
      if (element === null) {
        return {
          key,
          present: false,
          insideViewport: false,
          clearOfFooter: false,
          clippedBy: [],
          scrolledBy: [],
          rect: null,
        };
      }
      const rect = element.getBoundingClientRect();
      const clippedBy: string[] = [];
      const scrolledBy: string[] = [];
      let ancestor = element.parentElement;
      while (ancestor !== null) {
        if (ancestor !== document.documentElement && ancestor !== document.body) {
          const style = getComputedStyle(ancestor);
          const clipsX = style.overflowX !== "visible";
          const clipsY = style.overflowY !== "visible";
          if (clipsX || clipsY) {
            const box = ancestor.getBoundingClientRect();
            const left = box.left + ancestor.clientLeft;
            const top = box.top + ancestor.clientTop;
            const right = left + ancestor.clientWidth;
            const bottom = top + ancestor.clientHeight;
            const clipped =
              (clipsX && (rect.left < left - 0.5 || rect.right > right + 0.5)) ||
              (clipsY && (rect.top < top - 0.5 || rect.bottom > bottom + 0.5));
            if (clipped) clippedBy.push(describeNode(ancestor));
          }
          if (ancestor.scrollTop !== 0 || ancestor.scrollLeft !== 0) {
            scrolledBy.push(
              `${describeNode(ancestor)}(scrollTop=${String(ancestor.scrollTop)},scrollLeft=${String(ancestor.scrollLeft)})`,
            );
          }
        }
        ancestor = ancestor.parentElement;
      }
      // UI contract, Shell: creation sits beside the workbench in the lower
      // right. Check actual intersection, not an imaginary full-width strip.
      const clearOfFooter =
        footerBox === undefined ||
        rect.right <= footerBox.left + 0.5 ||
        rect.bottom <= footerBox.top + 0.5;
      return {
        key,
        present: true,
        insideViewport:
          rect.left >= -0.5 &&
          rect.top >= -0.5 &&
          rect.right <= viewport.width + 0.5 &&
          rect.bottom <= viewport.height + 0.5,
        clearOfFooter,
        clippedBy,
        scrolledBy,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      };
    });
    return { viewport, footerTop, targets };
  }, includeCopyStatuses);
}

async function expectEditableFieldsUnclipped(dialog: Locator, theme: string): Promise<void> {
  for (const testId of [
    "assembly-primer-name-0",
    "assembly-primer-name-1",
    "assembly-primer-sequence-0",
    "assembly-primer-sequence-1",
  ]) {
    const facts = await dialog.getByTestId(testId).evaluate((node) => {
      const field = node as HTMLInputElement | HTMLTextAreaElement;
      const style = getComputedStyle(node);
      return {
        tag: node.tagName,
        valueLength: field.value.length,
        clientWidth: field.clientWidth,
        scrollWidth: field.scrollWidth,
        overflowX: style.overflowX,
        whiteSpace: style.whiteSpace,
        clientHeight: field.clientHeight,
        lineHeight: Number.parseFloat(style.lineHeight),
        paddingTop: Number.parseFloat(style.paddingTop),
        paddingBottom: Number.parseFloat(style.paddingBottom),
      };
    });
    expect(facts.clientWidth, `${theme}: ${testId} has a measurable width`).toBeGreaterThan(0);
    expect(facts.valueLength, `${theme}: ${testId} holds its complete value`).toBeGreaterThan(0);
    if (facts.tag === "TEXTAREA") {
      // The shared PrimerSequenceEditor keeps the whole oligo in a single-line
      // textarea; local horizontal text navigation is the approved long-value
      // affordance, while the decoration layer follows its measured scroll.
      expect(
        ["auto", "scroll"],
        `${theme}: ${testId} exposes local horizontal text navigation`,
      ).toContain(facts.overflowX);
      expect(facts.whiteSpace, `${theme}: ${testId} keeps single-line glyph metrics`).toBe("pre");
      const glyphArea = facts.clientHeight - facts.paddingTop - facts.paddingBottom;
      expect(
        glyphArea,
        `${theme}: ${testId} keeps the glyph line above any horizontal scrollbar (${String(glyphArea)}px >= ${String(facts.lineHeight)}px)`,
      ).toBeGreaterThanOrEqual(facts.lineHeight - 0.5);
    } else {
      expect(
        facts.scrollWidth - facts.clientWidth,
        `${theme}: ${testId} shows its full value`,
      ).toBeLessThanOrEqual(1);
    }
  }
}

async function expectSegmentPresentation(dialog: Locator, theme: string): Promise<void> {
  for (const position of [0, 1]) {
    // Both rows sit under a 5′→3′ oligo field, so both bars and legends read in
    // the primer's own order: 5′ tail / extension first, 3′ annealing last.
    await expect(dialog.getByTestId(`assembly-primer-sequence-${String(position)}`)).toBeVisible();
    const legend = dialog.getByTestId(`assembly-primer-segments-0-${String(position)}`);
    await expect(legend, `${theme}: row ${String(position)} segment legend`).toBeVisible();
    await expect(legend).toHaveAttribute("data-frame", "primer");
    await expect(legend).toContainText("5′ homology tail · 40 nt");
    await expect(legend).toContainText(/3′ annealing · \d+ nt/u);
    const legendText = (await legend.innerText()).replace(/\s+/gu, " ");
    expect(
      legendText.indexOf("5′ homology tail"),
      `${theme}: row ${String(position)} legend leads with the 5′ tail`,
    ).toBeLessThan(legendText.indexOf("3′ annealing"));
    const bar = dialog.getByTestId(`assembly-primer-footprint-0-${String(position)}`);
    await expect(bar).toHaveAttribute("role", "img");
    await expect(bar).toHaveAttribute(
      "aria-label",
      /^Primer \d+ sequence segments in primer order: 5′ homology tail 40 nt/u,
    );
    await expect(bar).not.toHaveAttribute("aria-hidden", "true");
    const barOrder = await bar
      .locator(".gibson-primer__segment")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-segment")));
    expect(barOrder[0], `${theme}: row ${String(position)} bar leads with the 5′ tail`).toBe(
      "tail",
    );
    expect(barOrder.at(-1), `${theme}: row ${String(position)} bar ends with 3′ annealing`).toBe(
      "binding",
    );
  }
  // The visible frame sentence (inside the native disclosure) uses primer
  // order rather than a template top-strand bar beneath a 5′→3′ field.
  for (const position of [0, 1]) {
    const frame = dialog.getByTestId(`assembly-primer-frame-0-${String(position)}`);
    await expect(frame).toHaveText(
      /^Oligo 5′→3′ order \(5′ left · 3′ right\): 5′ homology tail · (?:5′ site extension · )?3′ annealing$/u,
    );
  }
  for (const testId of ["assembly-row-primers-0", "assembly-quad-fragments-schematic"]) {
    const overflow = await dialog
      .getByTestId(testId)
      .evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow, `${theme}: ${testId} adds no horizontal overflow`).toBeLessThanOrEqual(1);
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: 1280x800 shows both rows and one pair status without scrolling`, async () => {
    const root = createWorkspaceRoot();
    const { app, page } = await launchApp(root, theme);
    try {
      const { dialog } = await openDesignedWorkbench(page, app, root);
      await resize(app, page, CAPTURE_VIEWPORT.width, CAPTURE_VIEWPORT.height);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
      );
      // Wait for the debounced science/readiness answer so the initial-state
      // capture is the settled designed workbench, not the transient
      // product-missing block.
      await expect(dialog.getByTestId("assembly-readiness-fragments")).toHaveAttribute(
        "data-phase",
        "ready",
      );
      // Desktop keeps the accepted VF05 layout; the compact reveal does not
      // add a duplicate control where both rows are already visible.
      await expect(dialog.getByTestId("assembly-primer-workbench-reveal")).toBeHidden();
      await expect(dialog.getByTestId("assembly-primer-workbench-back")).toHaveCount(0);

      const status = dialog.getByTestId("assembly-row-amplicon-0");
      await expect(status).toHaveCount(1);
      await expect(status).toBeVisible();
      await expect(status).toHaveText(
        /^(?:Satisfies requested constraints · )?Amplified region \d+\.\.\d+ · [\d,]+ bp with tails$/u,
      );
      const statusText = ((await status.textContent()) ?? "").trim();
      const statusMatch =
        /^(?:Satisfies requested constraints · )?Amplified region (\d+\.\.\d+) · ([\d,]+) bp with tails$/u.exec(
          statusText,
        );
      if (statusMatch === null) throw new Error(`unexpected status text: ${statusText}`);
      const regionText = statusMatch[1];
      const ampliconLengthText = `${statusMatch[2]} bp`;

      const facts = await primerWorkbenchFit(dialog);
      expect(facts.viewport).toEqual(CAPTURE_VIEWPORT);

      // The editable fields show their whole published value at the approved
      // desktop width instead of clipping horizontally.
      await expectEditableFieldsUnclipped(dialog, theme);

      // The already-published 5' extension and template-binding segments are
      // visibly named with their lengths and exposed accessibly, not only as
      // an aria-hidden bar or inside the collapsed disclosure.
      await expectSegmentPresentation(dialog, theme);

      for (const target of facts.targets) {
        expect(target.present, `${theme}: ${target.key} renders`).toBe(true);
        expect(
          target.insideViewport,
          `${theme}: ${target.key} is visible without scrolling (${JSON.stringify(target.rect)}footerTop=${String(facts.footerTop)})`,
        ).toBe(true);
        expect(target.clearOfFooter, `${theme}: ${target.key} clears the footer`).toBe(true);
        expect(target.clippedBy, `${theme}: ${target.key} is not clipped by an ancestor`).toEqual(
          [],
        );
        expect(target.scrolledBy, `${theme}: ${target.key} is measured unscrolled`).toEqual([]);
      }

      // The active row's authoritative status is the one place its amplicon
      // length appears; the lower preparation prose keeps the meaningful source
      // length and the inspector pair summary keeps the pair/region identity
      // without restating that amplicon length.
      const prepPanel = dialog.getByTestId("assembly-fragment-prep-panel-0");
      await expect(prepPanel).toHaveAttribute("data-prep", "pcr-valid");
      const prepLengths = prepPanel.getByTestId("assembly-fragment-prep-panel-0-lengths");
      await expect(prepLengths).toHaveText(/^Source [\d,]+ bp$/u);
      await expect(prepLengths).not.toContainText(ampliconLengthText);
      const forwardName = await dialog.getByTestId("assembly-primer-name-0").inputValue();
      const reverseName = await dialog.getByTestId("assembly-primer-name-1").inputValue();
      const summary = dialog.getByTestId("assembly-row-primers-summary-0");
      // D10: the secondary pair description no longer competes with the rows.
      await expect(summary).toBeHidden();
      await expect(summary).toContainText(forwardName);
      await expect(summary).toContainText(reverseName);
      await expect(summary).toContainText(`amplified ${regionText}`);
      await expect(summary).not.toContainText(ampliconLengthText);

      // The right inspector no longer repeats the amplicon length as an
      // "Expected … bp" line or in its summary prose; the workbench status is
      // the one authoritative pair/amplicon length.
      for (const cellTestId of [
        "assembly-quad-fragments-config",
        "assembly-quad-fragments-validation",
      ]) {
        await expect(
          dialog.getByTestId(cellTestId),
          `${cellTestId} does not repeat the expected length`,
        ).not.toContainText(/Expected\s+[\d,]+\s+bp/u);
        await expect(
          dialog.getByTestId(cellTestId),
          `${cellTestId} does not restate the active amplicon length`,
        ).not.toContainText(ampliconLengthText);
      }

      // Opt-in workbench capture from the initial state before any Copy status
      // exists, so transient clipboard feedback stays out of the visual artifact.
      const workspace = dialog.getByTestId("assembly-fragment-workspace");
      await capture(app, `1280x800-${theme}-primer-workbench`, page, theme, {
        fixture: "gibson-linear two-part annotated fixtures",
        selectedState: "designed-pair-rows",
        forwardName,
        reverseName,
        copyButtons: await dialog.locator('[data-testid^="assembly-primer-copy-0-"]').count(),
        inspectButtons: await dialog.locator('[data-testid^="assembly-primer-inspect-0-"]').count(),
        workspaceView: await workspace.getAttribute("data-view"),
        copyStatuses: await dialog
          .locator('[data-testid^="assembly-primer-copy-status-0-"]')
          .count(),
        ampliconStatus: statusText,
        preparationLengths: ((await prepLengths.textContent()) ?? "").trim(),
        pairSummary: ((await summary.textContent()) ?? "").trim(),
      });

      // Copy feedback must not push the second row or the pair status out of
      // the unscrolled first view.
      await dialog.getByTestId("assembly-primer-copy-0-0").click();
      await expect(dialog.getByTestId("assembly-primer-copy-status-0-0")).toHaveText(
        "Forward primer sequence copied.",
      );
      await dialog.getByTestId("assembly-primer-copy-0-1").click();
      await expect(dialog.getByTestId("assembly-primer-copy-status-0-1")).toHaveText(
        "Reverse primer sequence copied.",
      );
      for (const testId of ["assembly-primer-copy-status-0-0", "assembly-primer-copy-status-0-1"]) {
        await expect(dialog.getByTestId(testId), `${theme}: ${testId} stays visible`).toBeVisible();
      }
      const copiedFacts = await primerWorkbenchFit(dialog, true);
      for (const target of copiedFacts.targets) {
        expect(target.present, `${theme}: ${target.key} still renders after copy`).toBe(true);
        expect(
          target.insideViewport,
          `${theme}: ${target.key} stays visible after copy (${JSON.stringify(target.rect)}footerTop=${String(copiedFacts.footerTop)})`,
        ).toBe(true);
        expect(
          target.clearOfFooter,
          `${theme}: ${target.key} still clears the footer after copy`,
        ).toBe(true);
        expect(target.clippedBy, `${theme}: ${target.key} stays unclipped after copy`).toEqual([]);
        expect(target.scrolledBy, `${theme}: ${target.key} stays unscrolled after copy`).toEqual(
          [],
        );
      }
      await dialog.getByTestId("assembly-row-details-summary-0").click();
      await expect(summary).toBeVisible();
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });

  test(`${theme}: both rows expose side labels, oligo ends, length and keyboard Copy/Inspect`, async () => {
    const root = createWorkspaceRoot();
    const { app, page } = await launchApp(root, theme);
    try {
      const { dialog, revisionBefore } = await openDesignedWorkbench(page, app, root);
      // Clearing the clipboard proves the Copy action writes the row's oligo and
      // that the spec is not reading a value the shell put there earlier.
      await app.evaluate(({ clipboard }) => {
        clipboard.writeText("CU11 primer lane sentinel");
      });

      for (const [position, side, label] of [
        [0, "forward", "Forward"],
        [1, "reverse", "Reverse"],
      ] as const) {
        const row = dialog.locator(
          `[data-testid="assembly-row-primers-0"] [data-primer-side="${side}"]`,
        );
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(label);
        await expect(row).toContainText("5′");
        await expect(row).toContainText("3′");

        const sequence = dialog.getByTestId(`assembly-primer-sequence-${String(position)}`);
        await expect(sequence).toBeEditable();
        await expect(dialog.getByTestId(`assembly-primer-name-${String(position)}`)).toBeEditable();
        const oligo = await sequence.inputValue();
        expect(oligo, `${label} row carries a published oligo`).toMatch(/^[ACGT]+$/u);
        await expect(
          dialog.getByTestId(`assembly-primer-sequence-${String(position)}-length`),
        ).toHaveText(`${String(oligo.length)} nt`);

        await expect(
          dialog.getByTestId(`assembly-primer-copy-0-${String(position)}`),
        ).toBeVisible();
        await expect(
          dialog.getByTestId(`assembly-primer-inspect-0-${String(position)}`),
        ).toBeVisible();
        await expect(
          dialog.getByRole("button", { name: `Copy ${label} primer sequence` }),
        ).toBeVisible();
        await expect(
          dialog.getByRole("button", { name: `Inspect ${label} primer binding` }),
        ).toBeVisible();
      }

      // Copy: the real system clipboard receives the row's own oligo.
      const forwardOligo = await dialog.getByTestId("assembly-primer-sequence-0").inputValue();
      await dialog.getByTestId("assembly-primer-copy-0-0").click();
      await expect(dialog.getByTestId("assembly-primer-copy-status-0-0")).toHaveText(
        "Forward primer sequence copied.",
      );
      await expect(dialog.getByTestId("assembly-primer-copy-status-0-0")).toHaveAttribute(
        "data-state",
        "copied",
      );
      await expect.poll(async () => clipboardText(app)).toBe(forwardOligo);
      // The copy is a read of the published oligo, not an edit of it.
      await expect(dialog.getByTestId("assembly-primer-sequence-0")).toHaveValue(forwardOligo);

      const reverseOligo = await dialog.getByTestId("assembly-primer-sequence-1").inputValue();
      await dialog.getByTestId("assembly-primer-copy-0-1").click();
      await expect(dialog.getByTestId("assembly-primer-copy-status-0-1")).toHaveText(
        "Reverse primer sequence copied.",
      );
      await expect.poll(async () => clipboardText(app)).toBe(reverseOligo);

      const dnaQuadrant = dialog.getByTestId("assembly-quad-fragments-dna");
      const rowsQuadrant = dialog.getByTestId("assembly-quad-fragments-schematic");
      const workspace = dialog.getByTestId("assembly-fragment-workspace");
      const panel = dialog.getByTestId("assembly-primer-inspector");
      // Map is the default upper-left state before any Inspect.
      await expect(workspace).toBeVisible();
      await expect(workspace).toHaveAttribute("data-view", "map");
      await expect(dialog.getByTestId("assembly-fragment-workspace-map")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toBeVisible();
      await expect(panel).toHaveCount(0);

      // Inspect: opened from the keyboard (Enter), the binding view replaces the
      // upper-left Map workspace and focus lands on its heading.
      const inspectForward = dialog.getByTestId("assembly-primer-inspect-0-0");
      await inspectForward.focus();
      await expect(inspectForward).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute("data-side", "forward");
      await expect(inspectForward).toHaveAttribute("aria-expanded", "true");
      await expect(dialog.getByTestId("assembly-binding-workspace")).toBeVisible();
      // The real workspace keeps its shared view strip while the Map canvas is
      // replaced by the read-only binding detail; Sequence is the active tab.
      await expect(workspace).toBeVisible();
      await expect(workspace).toHaveAttribute("data-view", "sequence");
      await expect(dialog.getByTestId("assembly-fragment-workspace-sequence")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(dialog.getByTestId("assembly-fragment-workspace-map")).toHaveAttribute(
        "aria-selected",
        "false",
      );
      const enzymesTab = dialog.getByTestId("assembly-fragment-workspace-enzymes");
      await expect(enzymesTab).toBeDisabled();
      await expect(enzymesTab).toHaveAttribute("title", /no enzyme selection/u);
      await expect(dialog.getByTestId("assembly-fragment-workspace-primers")).toBeEnabled();
      // No competing Map canvas or map-specific controls are mounted here.
      await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toHaveCount(0);
      for (const control of ["fit", "display-circular", "display-horizontal", "display-layers"]) {
        await expect(dialog.getByTestId(`assembly-fragment-workspace-${control}`)).toHaveCount(0);
      }
      // The lower row pane never hosts the binding view.
      await expect(rowsQuadrant.getByTestId("assembly-primer-inspector")).toHaveCount(0);
      await expectInsideQuadrant(panel, dnaQuadrant);

      const heading = dialog.getByTestId("assembly-primer-inspector-heading");
      await expect(heading).toBeFocused();
      const forwardName = await dialog.getByTestId("assembly-primer-name-0").inputValue();
      await expect(heading).toHaveText(`Primer binding · ${forwardName}`);

      await expect(panel).toHaveAttribute("data-coordinate-frame", "template");
      await expect(panel).toHaveAttribute("data-template-strand", "+");
      await expect(panel).toHaveAttribute("data-orientation", "forward");
      await expect(dialog.getByTestId("assembly-primer-inspector-frame")).toContainText(
        "Forward primer read on the template's top strand",
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-frame")).toContainText(
        "only the annealed footprint is drawn on the template",
      );
      await expect(panel.getByText("Template frame", { exact: true })).toBeVisible();
      const contextText =
        (await dialog.getByTestId("assembly-primer-inspector-context").textContent()) ?? "";
      expect(contextText, "the template-frame context names the published span").toMatch(
        /^\d+–\d+ · Forward$/u,
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-direction")).toHaveText(
        "Forward · + strand",
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-tm")).toHaveText(
        /^\d+\.\d °C$/u,
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-length")).toHaveText(
        /^\d+ nt$/u,
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-sites")).toHaveText(
        "1 designed site",
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-gc")).toHaveText(
        /^\d+\.\d%$/u,
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-extension")).toHaveText(
        /^(?:\d+ nt · [ACGT]+|none)$/u,
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-selected")).toHaveText(
        /^Selected binding site \d+–\d+ · \d+ nt$/u,
      );

      // Actual OVE binding context: the shared preview window is drawn over this
      // row's planned template, with the primer's split beside it. No unavailable
      // fallback is accepted for this supported fixture.
      const preview = panel.getByTestId("primer-hybridization-preview");
      await expect(preview).toBeVisible();
      await expect(preview).toHaveAttribute("data-state", "window");
      const canvas = panel.getByTestId("primer-hybridization-preview-canvas");
      await expect(canvas).toBeVisible();
      const canvasBox = await canvas.boundingBox();
      expect(canvasBox?.width ?? 0, "the OVE canvas has a drawn width").toBeGreaterThan(100);
      expect(canvasBox?.height ?? 0, "the OVE canvas has a drawn height").toBeGreaterThan(20);
      await expect(panel.getByTestId("primer-hybridization-preview-window")).toHaveAttribute(
        "data-drawable",
        "true",
      );
      await expectPrimerAnnotation(preview, "forward");
      await expect(panel.getByTestId("primer-hybridization-preview-split")).toContainText(
        /annealed/u,
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-unavailable")).toHaveCount(0);

      // The binding window carries the already-resolved source annotations in
      // the planned template frame. Both fixtures are forward on the template
      // top strand; their renderer placement is the exact intersection of the
      // source span with the displayed window, so the kept region and the
      // source-clipped edge are clipped to the window and outside features are
      // absent.
      await expectForwardBindingAnnotations(preview);

      // Advanced analysis is a native keyboard-operable disclosure carrying the
      // binding GC, mismatch and model conditions.
      const advancedDetails = panel.locator("details.primer-inspector__advanced");
      const advanced = advancedDetails.locator("summary");
      await expect(advanced).toHaveText("Advanced analysis");
      await expect(advanced).toBeVisible();
      await advanced.focus();
      await expect(advanced).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(advancedDetails).toHaveAttribute("open", "");
      await expect(panel).toContainText(/No advanced binding analysis/u);
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-gc")).toBeVisible();
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-gc")).toHaveText(
        /^\d+\.\d%$/u,
      );
      await expect(advancedDetails).toContainText("Binding GC");
      await expect(advancedDetails).not.toContainText("GC GC");
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-mismatch")).toContainText(
        "none",
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-model")).toContainText(
        "DNA_NN4",
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-model")).toContainText(
        /50 mM.*250 nM/u,
      );

      // Back to map: the workspace returns at its Map default and focus returns
      // to the control that opened the view.
      await dialog.getByTestId("assembly-primer-inspector-back").click();
      await expect(panel).toHaveCount(0);
      await expect(workspace).toBeVisible();
      await expect(workspace).toHaveAttribute("data-view", "map");
      await expect(dialog.getByTestId("assembly-fragment-workspace-map")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toBeVisible();
      await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toHaveAttribute(
        "data-workspace-view",
        "map",
      );
      await expect(inspectForward).toBeFocused();
      await expect(inspectForward).toHaveAttribute("aria-expanded", "false");

      // The reverse side opens from the keyboard too (Space), with its own facts.
      const inspectReverse = dialog.getByTestId("assembly-primer-inspect-0-1");
      await inspectReverse.focus();
      await page.keyboard.press(" ");
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute("data-side", "reverse");
      await expect(panel).toHaveAttribute("data-template-strand", "-");
      await expect(panel).toHaveAttribute("data-orientation", "reverse");
      await expect(dialog.getByTestId("assembly-primer-inspector-heading")).toBeFocused();
      await expect(dialog.getByTestId("assembly-primer-inspector-frame")).toContainText(
        "Reverse primer read on the template's top strand",
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-frame")).toContainText(
        "unpaired 5′ extension lies to the right of the 3′ annealing footprint",
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-frame")).toContainText(
        "only the annealed footprint is drawn on the template",
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-context")).toContainText(
        "· Reverse",
      );
      await expect(dialog.getByTestId("assembly-primer-inspector-facts-direction")).toHaveText(
        "Reverse · - strand",
      );
      await expect(panel.getByTestId("primer-hybridization-preview-canvas")).toBeVisible();
      await expectReverseBindingAnnotations(panel.getByTestId("primer-hybridization-preview"));
      await expectPrimerAnnotation(panel.getByTestId("primer-hybridization-preview"), "reverse");
      await expectInsideQuadrant(panel, dnaQuadrant);
      await dialog.getByTestId("assembly-primer-inspector-back").click();
      await expect(panel).toHaveCount(0);
      await expect(workspace).toBeVisible();
      await expect(inspectReverse).toBeFocused();

      // Selecting a different real workspace view exits the binding detail and
      // navigates through the same shared tab strip.
      await inspectForward.focus();
      await page.keyboard.press("Enter");
      await expect(panel).toBeVisible();
      await expect(dialog.getByTestId("assembly-fragment-workspace-sequence")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await dialog.getByTestId("assembly-fragment-workspace-map").click();
      await expect(panel).toHaveCount(0);
      await expect(workspace).toHaveAttribute("data-view", "map");
      await expect(dialog.getByTestId("assembly-fragment-workspace-map")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(dialog.getByTestId("assembly-fragment-workspace-map")).toBeFocused();
      await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toBeVisible();
      await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toHaveAttribute(
        "data-workspace-view",
        "map",
      );
      await expect(inspectForward).toHaveAttribute("aria-expanded", "false");

      // Opt-in paired binding inspector capture at the approved native 1280x800
      // size (the workbench image is captured earlier, before Copy feedback).
      await resize(app, page, CAPTURE_VIEWPORT.width, CAPTURE_VIEWPORT.height);
      await dialog.getByTestId("assembly-primer-inspect-0-0").click();
      await expect(panel).toBeVisible();
      const capturedSourceFeatures = await previewFeatureFacts(
        panel.getByTestId("primer-hybridization-preview"),
      );
      const capturedSourceLabels = capturedSourceFeatures
        .filter((entry) => entry.labelVisible)
        .map((entry) => entry.label);
      expect(capturedSourceLabels).toContain("INS_REGION");
      await capture(app, `1280x800-${theme}-primer-binding-inspector`, page, theme, {
        fixture: "gibson-linear two-part annotated fixtures",
        selectedState: "primer-binding-in-upper-workspace",
        side: "forward",
        quadrant: "assembly-quad-fragments-dna",
        workspaceNavPresent: (await workspace.count()) > 0,
        workspaceView: await workspace.getAttribute("data-view"),
        sequenceTabActive:
          (await dialog
            .getByTestId("assembly-fragment-workspace-sequence")
            .getAttribute("aria-selected")) === "true",
        mapWorkspacePresent:
          (await dialog.getByTestId("assembly-fragment-workspace-canvas").count()) > 0,
        mapControlsPresent:
          (await dialog.getByTestId("assembly-fragment-workspace-fit").count()) > 0,
        templateFrameLabel: await optionalText(
          panel.locator(".primer-inspector__context > span").first(),
        ),
        context: await optionalText(dialog.getByTestId("assembly-primer-inspector-context")),
        tm: await optionalText(dialog.getByTestId("assembly-primer-inspector-facts-tm")),
        length: await optionalText(dialog.getByTestId("assembly-primer-inspector-facts-length")),
        sites: await optionalText(dialog.getByTestId("assembly-primer-inspector-facts-sites")),
        oveWindow: (await panel.getByTestId("primer-hybridization-preview-window").count()) > 0,
        oveCanvas: (await panel.getByTestId("primer-hybridization-preview-canvas").count()) > 0,
        oveMetrics: await panel.evaluate((root) => {
          const measure = (selector: string): Record<string, number | null> => {
            const node = root.querySelector<HTMLElement>(selector);
            if (node === null)
              return {
                clientWidth: null,
                scrollWidth: null,
                clientHeight: null,
                scrollHeight: null,
              };
            return {
              clientWidth: node.clientWidth,
              scrollWidth: node.scrollWidth,
              clientHeight: node.clientHeight,
              scrollHeight: node.scrollHeight,
            };
          };
          return {
            preview: measure('[data-testid="primer-hybridization-preview"]'),
            canvas: measure('[data-testid="primer-hybridization-preview-canvas"]'),
            rows: measure(".veRowView"),
          };
        }),
        selected: await optionalText(dialog.getByTestId("assembly-primer-inspector-selected")),
        sourceAnnotations: {
          context: "planned template frame; source features mapped and clipped into the window",
          labels: capturedSourceLabels,
          rendered: capturedSourceFeatures.map(({ label, direction, title }) => ({
            label,
            direction,
            title,
          })),
        },
        unsupportedFacts: {
          advancedAnalysis: "not published by this build; the view states so",
        },
      });
      await dialog.getByTestId("assembly-primer-inspector-back").click();

      // A published-snapshot change closes the view instead of leaving a stale
      // binding pane on screen; the Map default returns.
      await dialog.getByTestId("assembly-primer-inspect-0-0").click();
      await expect(panel).toBeVisible();
      await dialog.getByTestId("assembly-primer-name-0").fill(`${forwardName}_renamed`);
      await expect(panel).toHaveCount(0);
      await expect(workspace).toBeVisible();
      await expect(workspace).toHaveAttribute("data-view", "map");
      await expect(inspectForward, "the reset returns focus to the row action").toBeFocused();

      // Neither the dialog nor the document changed.
      await dialog.getByTestId("assembly-cancel").click();
      await expect(dialog).toHaveCount(0);
      if (revisionBefore !== null) {
        await expect(page.getByTestId("info-document-revision")).toHaveText(revisionBefore);
      }
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

test("a row edit while the binding view is closed does not steal focus from a workspace tab", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root);
  try {
    const { dialog } = await openDesignedWorkbench(page, app, root);
    const workspace = dialog.getByTestId("assembly-fragment-workspace");
    const panel = dialog.getByTestId("assembly-primer-inspector");
    const inspect = dialog.getByTestId("assembly-primer-inspect-0-0");

    // Open and close once so a row action is the remembered opener.
    await inspect.click();
    await expect(panel).toBeVisible();
    await dialog.getByTestId("assembly-primer-inspector-back").click();
    await expect(panel).toHaveCount(0);
    await expect(inspect).toBeFocused();

    // Editing a row while the detail is closed publishes a new snapshot.
    const name = dialog.getByTestId("assembly-primer-name-0");
    await name.fill(`${await name.inputValue()}_edited`);
    await expect(panel).toHaveCount(0);

    // Reopening and leaving through the shared tab keeps focus on the chosen
    // tab; the closed view must not reclaim focus for its old opener.
    await inspect.click();
    await expect(panel).toBeVisible();
    const mapTab = dialog.getByTestId("assembly-fragment-workspace-map");
    await mapTab.click();
    await expect(panel).toHaveCount(0);
    await expect(workspace).toHaveAttribute("data-view", "map");
    await expect(mapTab).toBeFocused();
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("the approved 1280x800 layout keeps the rows reachable and the binding view in the upper workspace", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root);
  try {
    const { dialog } = await openDesignedWorkbench(page, app, root);
    await resize(app, page, CAPTURE_VIEWPORT.width, CAPTURE_VIEWPORT.height);

    // Each row's field and both actions are reachable at the approved size.
    // The quadrant's own vertical scroll is the compact lane's surface, so the
    // row is brought into view the way a reader would, then measured; nothing
    // here asserts that every row fits one unscrolled screen.
    for (const position of [0, 1]) {
      for (const testId of [
        `assembly-primer-name-${String(position)}`,
        `assembly-primer-sequence-${String(position)}`,
        `assembly-primer-copy-0-${String(position)}`,
        `assembly-primer-inspect-0-${String(position)}`,
      ]) {
        const control = dialog.getByTestId(testId);
        await control.scrollIntoViewIfNeeded();
        await expect(control, `${testId} is reachable on screen`).toBeInViewport({ ratio: 1 });
      }
      await expect(
        dialog.getByTestId(`assembly-primer-sequence-${String(position)}-length`),
        `row ${String(position)} prints its own oligo length`,
      ).toHaveText(/^\d+ nt$/u);
    }

    for (const testId of ["assembly-quad-fragments-schematic", "assembly-row-primers-0"]) {
      const overflow = await dialog
        .getByTestId(testId)
        .evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow, `${testId} adds no horizontal overflow`).toBeLessThanOrEqual(1);
    }

    // The binding view opens in the upper-left workspace, draws there, and keeps
    // both rows below with no sideways growth in either pane.
    const dnaQuadrant = dialog.getByTestId("assembly-quad-fragments-dna");
    const rowsQuadrant = dialog.getByTestId("assembly-quad-fragments-schematic");
    const workspace = dialog.getByTestId("assembly-fragment-workspace");
    const panel = dialog.getByTestId("assembly-primer-inspector");
    await dialog.getByTestId("assembly-primer-inspect-0-0").click();
    await expect(panel).toBeVisible();
    await expect(workspace).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragment-workspace-sequence")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toHaveCount(0);
    await expectInsideQuadrant(panel, dnaQuadrant);
    await expect(panel.getByTestId("primer-hybridization-preview-canvas")).toBeVisible();
    await expect(dialog.getByTestId("assembly-primer-name-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-primer-name-1")).toBeVisible();
    await expect(rowsQuadrant.getByTestId("assembly-primer-inspector")).toHaveCount(0);
    for (const quadrant of [dnaQuadrant, rowsQuadrant]) {
      const overflow = await quadrant.evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow, "the panes add no horizontal overflow").toBeLessThanOrEqual(1);
    }

    await dialog.getByTestId("assembly-primer-inspector-back").click();
    await expect(panel).toHaveCount(0);
    await expect(workspace).toHaveAttribute("data-view", "map");
    await expect(dialog.getByTestId("assembly-fragment-workspace-map")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toBeVisible();
    await dialog.getByTestId("assembly-cancel").click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: 960x640 primer rows, preparation and readiness are a short single-body scroll`, async () => {
    const root = createWorkspaceRoot();
    const { app, page } = await launchApp(root, theme);
    try {
      const { dialog } = await openDesignedWorkbench(page, app, root);
      await resize(app, page, 960, 640);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
      );
      const layout = await dialog.evaluate((rootEl) => {
        const body = rootEl.querySelector<HTMLElement>(".modal__body");
        if (body === null) return null;
        const bodyRect = body.getBoundingClientRect();
        const rect = (selector: string): { top: number; bottom: number } | null => {
          const node = rootEl.querySelector<HTMLElement>(selector);
          if (node === null) return null;
          const box = node.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom };
        };
        const needed = (selector: string): number | null => {
          const box = rect(selector);
          return box === null ? null : Math.max(0, Math.round(box.bottom - bodyRect.bottom));
        };
        const scrollers = [...rootEl.querySelectorAll<HTMLElement>("*")].filter((node) => {
          if (node === body) return false;
          const style = getComputedStyle(node);
          return (
            (style.overflowY === "auto" || style.overflowY === "scroll") &&
            node.scrollHeight - node.clientHeight > 1
          );
        });
        return {
          bodyClientHeight: Math.round(body.clientHeight),
          bodyScrollHeight: body.scrollHeight,
          horizontalOverflow: rootEl.scrollWidth - rootEl.clientWidth,
          preparationScroll: needed('[data-testid="assembly-fragment-prep-panel-0"]'),
          forwardRowScroll: needed('[data-testid="assembly-primer-sequence-0"]'),
          reverseRowScroll: needed('[data-testid="assembly-primer-sequence-1"]'),
          readinessScroll: needed('[data-testid="assembly-readiness-fragments"]'),
          nestedScrollers: scrollers.map(
            (node) => node.getAttribute("data-testid") ?? node.className,
          ),
        };
      });
      expect(layout, "the compact primer workbench layout measures").not.toBeNull();
      expect(
        layout!.horizontalOverflow,
        "the compact workbench has no horizontal overflow",
      ).toBeLessThanOrEqual(1);
      expect(layout!.nestedScrollers, "the compact workbench keeps one scroll surface").toEqual([]);
      for (const [name, value] of [
        ["preparation controls", layout!.preparationScroll],
        ["forward primer row", layout!.forwardRowScroll],
        ["reverse primer row", layout!.reverseRowScroll],
        ["readiness", layout!.readinessScroll],
      ] as const) {
        expect(value, `${name} renders below the map`).not.toBeNull();
        expect(
          value ?? Number.POSITIVE_INFINITY,
          `${name} are reachable within one compact body viewport`,
        ).toBeLessThanOrEqual(layout!.bodyClientHeight);
      }

      // VF06C: one contextual keyboard action from the Fragment task context
      // reveals the primer workbench, moves focus to a real visible control,
      // and Back restores the task scroll and opener focus without a nested
      // scroller or horizontal overflow.
      const reveal = dialog.getByTestId("assembly-primer-workbench-reveal");
      await expect(reveal).toBeVisible();
      await expect(reveal).toBeInViewport({ ratio: 1 });
      await expect(reveal).toHaveAccessibleName("Jump to primer workbench");
      const initialScroll = await dialog
        .locator(".modal__body")
        .evaluate((node) => (node as HTMLElement).scrollTop);
      await reveal.focus();
      await expect(reveal).toBeFocused();
      await page.keyboard.press("Enter");
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
      );
      await expect(dialog.getByTestId("assembly-primer-name-0")).toBeFocused();
      const revealed = await dialog.evaluate((rootEl) => {
        const body = rootEl.querySelector<HTMLElement>(".modal__body");
        const tabs = rootEl.querySelector<HTMLElement>(".assembly-wizard__tabs");
        if (body === null || tabs === null) return null;
        const viewport = { width: window.innerWidth, height: window.innerHeight };
        const bodyBottom = body.getBoundingClientRect().bottom;
        const stickyBottom = tabs.getBoundingClientRect().bottom;
        const controls = [
          "assembly-primer-name-0",
          "assembly-primer-name-1",
          "assembly-primer-sequence-0",
          "assembly-primer-sequence-1",
          // eslint-disable-next-line complexity -- one control box and clipping-ancestor walker
        ].map((testId) => {
          const element = rootEl.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
          if (element === null) return { testId, present: false, visible: false, clipped: true };
          const rect = element.getBoundingClientRect();
          const clips: string[] = [];
          let ancestor = element.parentElement;
          while (ancestor !== null && ancestor !== document.documentElement) {
            if (ancestor !== body) {
              const style = getComputedStyle(ancestor);
              const box = ancestor.getBoundingClientRect();
              if (
                (style.overflowY !== "visible" &&
                  (rect.top < box.top - 1 || rect.bottom > box.bottom + 1)) ||
                (style.overflowX !== "visible" &&
                  (rect.left < box.left - 1 || rect.right > box.right + 1))
              ) {
                clips.push(
                  ancestor.getAttribute("data-testid") ?? ancestor.className ?? ancestor.tagName,
                );
              }
            }
            ancestor = ancestor.parentElement;
          }
          return {
            testId,
            present: true,
            visible:
              rect.width > 0 &&
              rect.height > 0 &&
              rect.left >= -1 &&
              rect.right <= viewport.width + 1 &&
              rect.top >= stickyBottom - 1 &&
              rect.bottom <= Math.min(viewport.height, bodyBottom) + 1,
            clipped: clips.length > 0,
          };
        });
        const nested = [...rootEl.querySelectorAll<HTMLElement>("*")].filter((node) => {
          if (node === body) return false;
          const style = getComputedStyle(node);
          return (
            (style.overflowY === "auto" || style.overflowY === "scroll") &&
            node.scrollHeight - node.clientHeight > 1
          );
        });
        return {
          scrollTop: body.scrollTop,
          stickyBottom,
          bodyBottom,
          horizontalOverflow: rootEl.scrollWidth - rootEl.clientWidth,
          controls,
          nested: nested.map((node) => node.getAttribute("data-testid") ?? node.className),
        };
      });
      expect(revealed, "the revealed compact workbench measures").not.toBeNull();
      expect(
        revealed!.scrollTop,
        "the reveal moves the one body scroll to the workbench",
      ).toBeGreaterThan(initialScroll);
      expect(
        revealed!.horizontalOverflow,
        "the revealed workbench has no horizontal overflow",
      ).toBeLessThanOrEqual(1);
      expect(revealed!.nested, "the reveal adds no nested scroller").toEqual([]);
      for (const control of revealed!.controls) {
        expect(control.present, `${control.testId} renders in the workbench`).toBe(true);
        expect(control.visible, `${control.testId} is visible below the sticky tabs`).toBe(true);
        expect(control.clipped, `${control.testId} is not clipped by an ancestor`).toBe(false);
      }
      await expect(dialog.getByTestId("assembly-primer-workbench-back")).toBeVisible();
      if (COMPACT_CAPTURE_DIR !== undefined) {
        mkdirSync(COMPACT_CAPTURE_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(COMPACT_CAPTURE_DIR, `960x640-${theme}-primer-workbench-revealed.png`),
          animations: "disabled",
        });
        writeFileSync(
          path.join(COMPACT_CAPTURE_DIR, `960x640-${theme}-primer-workbench-revealed.json`),
          `${JSON.stringify({ viewport: { width: 960, height: 640 }, theme, ...revealed }, null, 2)}\n`,
          "utf8",
        );
      }

      // Back returns the single body scroll and moves focus to the opener.
      const back = dialog.getByTestId("assembly-primer-workbench-back");
      await back.focus();
      await expect(back).toBeFocused();
      await page.keyboard.press("Enter");
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
      );
      await expect(dialog.getByTestId("assembly-primer-workbench-back")).toHaveCount(0);
      await expect(reveal).toBeFocused();
      const returnedScroll = await dialog
        .locator(".modal__body")
        .evaluate((node) => (node as HTMLElement).scrollTop);
      expect(returnedScroll, "Back restores the prior task scroll position").toBe(initialScroll);

      // The workbench remains reachable by ordinary scroll after the return.
      await reveal.press("Enter");
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
      );
      await expect(dialog.getByTestId("assembly-primer-sequence-0")).toBeInViewport();
      await expect(dialog.getByTestId("assembly-primer-sequence-1")).toBeInViewport();
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

test("at 960x640 the binding view expands into the modal body's one scroll surface", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root);
  try {
    const { dialog } = await openDesignedWorkbench(page, app, root);
    await resize(app, page, 960, 640);
    await dialog.getByTestId("assembly-primer-inspect-0-0").click();
    const panel = dialog.getByTestId("assembly-primer-inspector");
    await expect(panel).toBeVisible();
    const layout = await dialog.evaluate((root) => {
      const body = root.querySelector<HTMLElement>(".modal__body");
      const binding = root.querySelector<HTMLElement>('[data-testid="assembly-binding-workspace"]');
      if (body === null || binding === null) return null;
      const nested = [...root.querySelectorAll<HTMLElement>("*")].filter((node) => {
        if (node === body) return false;
        const style = getComputedStyle(node);
        const scrolls = style.overflowY === "auto" || style.overflowY === "scroll";
        return scrolls && node.scrollHeight - node.clientHeight > 1;
      });
      return {
        bodyMax: body.scrollHeight - body.clientHeight,
        bindingOverflowY: getComputedStyle(binding).overflowY,
        bindingMax: binding.scrollHeight - binding.clientHeight,
        bindingHeight: binding.getBoundingClientRect().height,
        bindingScrollHeight: binding.scrollHeight,
        nested: nested.map((node) => node.getAttribute("data-testid") ?? node.className),
      };
    });
    expect(layout, "the compact binding layout measures").not.toBeNull();
    expect(layout!.bodyMax, "the modal body owns the compact scroll range").toBeGreaterThan(1);
    expect(layout!.bindingOverflowY, "the binding wrapper does not own overflow").toBe("visible");
    expect(layout!.bindingMax, "the binding wrapper expands to its content").toBeLessThanOrEqual(1);
    expect(
      layout!.bindingHeight,
      "the compact binding wrapper is content-sized",
    ).toBeGreaterThanOrEqual(layout!.bindingScrollHeight - 1);
    expect(layout!.nested, "no inner surface nests a vertical scrollbar").toEqual([]);
    const selectedSite = panel.getByText(/^Selected binding site \d+–\d+ · \d+ nt$/u);
    await selectedSite.scrollIntoViewIfNeeded();
    await expect(selectedSite).toBeVisible();
    await dialog.getByTestId("assembly-primer-inspector-back").click();
    await expect(panel).toHaveCount(0);
    await dialog.getByTestId("assembly-cancel").click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("960x640 long primer keeps local horizontal navigation and a synchronized nucleotide overlay", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root);
  try {
    const { dialog } = await openDesignedWorkbench(page, app, root);
    await resize(app, page, 960, 640);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
    const field = dialog.getByTestId("assembly-primer-sequence-0");
    const editor = dialog.getByTestId("assembly-primer-sequence-0-editor");
    const track = editor.locator(".primer-sequence-field__track");
    const original = await field.inputValue();
    expect(original, "the designed forward primer is published").toMatch(/^[ACGT]+$/u);

    // Extend only the 5' non-annealing tail to the 150 nt stress length. The 3'
    // binding suffix is unchanged, so the science revalidates the pair and the
    // authoritative split paints the new tail; no UI limit is widened.
    const paddingLength = Math.max(0, 150 - original.length);
    const padding = "ACGT".repeat(Math.ceil(paddingLength / 4)).slice(0, paddingLength);
    const longOligo = `${padding}${original}`;
    expect(longOligo).toHaveLength(150);
    await field.fill(longOligo);
    await expect
      .poll(
        async () =>
          await track.evaluate((root) =>
            [...root.querySelectorAll("[data-primer-segment]")]
              .map((node) => node.textContent ?? "")
              .join(""),
          ),
        { timeout: 30_000 },
      )
      .toBe(longOligo);

    const segments = await track.locator("[data-primer-segment]").evaluateAll((nodes) =>
      nodes.map((node) => ({
        kind: node.getAttribute("data-primer-segment") ?? "",
        start: Number(node.getAttribute("data-primer-start")),
        end: Number(node.getAttribute("data-primer-end")),
        text: node.textContent ?? "",
      })),
    );
    expect(segments.map((segment) => segment.kind)).toContain("binding");
    for (const segment of segments) {
      expect(segment.end - segment.start, "the segment length is authoritative").toBe(
        segment.text.length,
      );
      expect(longOligo.slice(segment.start, segment.end)).toBe(segment.text);
    }
    expect(await field.inputValue()).toBe(longOligo);

    const geometry = await field.evaluate((node) => {
      const input = node as HTMLTextAreaElement;
      return {
        clientWidth: input.clientWidth,
        scrollWidth: input.scrollWidth,
        scrollLeft: input.scrollLeft,
        overflowX: getComputedStyle(input).overflowX,
        metrics: {
          fontFamily: getComputedStyle(input).fontFamily,
          fontSize: getComputedStyle(input).fontSize,
          letterSpacing: getComputedStyle(input).letterSpacing,
          lineHeight: getComputedStyle(input).lineHeight,
          paddingLeft: getComputedStyle(input).paddingLeft,
        },
      };
    });
    expect(geometry.scrollWidth, "the 150 nt sequence overflows locally").toBeGreaterThan(
      geometry.clientWidth + 1,
    );
    expect(geometry.overflowX).toBe("auto");
    const glyphArea = await field.evaluate((node) => {
      const input = node as HTMLTextAreaElement;
      const style = getComputedStyle(input);
      const borderTop = Number.parseFloat(style.borderTopWidth);
      const borderBottom = Number.parseFloat(style.borderBottomWidth);
      return {
        clientHeight: input.clientHeight,
        lineHeight: Number.parseFloat(style.lineHeight),
        paddingTop: Number.parseFloat(style.paddingTop),
        paddingBottom: Number.parseFloat(style.paddingBottom),
        scrollbarHeight: input.offsetHeight - input.clientHeight - borderTop - borderBottom,
      };
    });
    expect(glyphArea.scrollbarHeight, "the native horizontal scrollbar is present").toBeGreaterThan(
      0,
    );
    const visibleGlyphHeight =
      glyphArea.clientHeight - glyphArea.paddingTop - glyphArea.paddingBottom;
    expect(
      visibleGlyphHeight,
      `the 150 nt glyph line is readable above the scrollbar (${String(visibleGlyphHeight)}px >= ${String(glyphArea.lineHeight)}px)`,
    ).toBeGreaterThanOrEqual(glyphArea.lineHeight);
    const layerMetrics = await editor
      .locator(".primer-sequence-field__decorations")
      .evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          letterSpacing: style.letterSpacing,
          lineHeight: style.lineHeight,
          paddingLeft: style.paddingLeft,
        };
      });
    expect(layerMetrics, "the decoration layer shares the measured glyph metrics").toEqual(
      geometry.metrics,
    );

    // The field, its decoration layer and the accessible summary all stay in
    // sync while the textarea scrolls and selection moves.
    await field.focus();
    await page.keyboard.press("Home");
    await expect
      .poll(async () => await field.evaluate((node) => (node as HTMLTextAreaElement).scrollLeft))
      .toBe(0);
    await expect
      .poll(
        async () =>
          await track.evaluate((node) =>
            Math.round(new DOMMatrixReadOnly(getComputedStyle(node).transform).m41),
          ),
      )
      .toBe(0);
    const scrolled = await field.evaluate((node) => {
      const input = node as HTMLTextAreaElement;
      input.scrollLeft = Math.max(1, Math.round((input.scrollWidth - input.clientWidth) * 0.5));
      input.dispatchEvent(new Event("scroll", { bubbles: true }));
      return input.scrollLeft;
    });
    expect(scrolled).toBeGreaterThan(0);
    await expect
      .poll(
        async () =>
          await track.evaluate((node) =>
            Math.round(new DOMMatrixReadOnly(getComputedStyle(node).transform).m41),
          ),
      )
      .toBe(-scrolled);
    await page.keyboard.press("End");
    const endScroll = await field.evaluate((node) => (node as HTMLTextAreaElement).scrollLeft);
    expect(endScroll).toBeGreaterThan(0);
    await expect
      .poll(
        async () =>
          await track.evaluate((node) =>
            Math.round(new DOMMatrixReadOnly(getComputedStyle(node).transform).m41),
          ),
      )
      .toBe(-endScroll);
    const readoutText = await dialog
      .getByTestId("assembly-primer-sequence-0-readout")
      .evaluate((node) => node.textContent ?? "");
    expect(readoutText).toContain("cursor 151/151");
    const describedBy = await field.getAttribute("aria-describedby");
    expect(describedBy).toContain("assembly-primer-sequence-0-segment-summary");
    const legendText = await dialog
      .getByTestId("assembly-primer-segments-0-0")
      .evaluate((node) => node.textContent ?? "");
    expect(legendText).toContain("bases 1–");

    // Resize keeps the overlay synchronized to the browser's remembered scroll.
    await resize(app, page, 1280, 800);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
    const afterResize = await field.evaluate((node) => (node as HTMLTextAreaElement).scrollLeft);
    await expect
      .poll(
        async () =>
          await track.evaluate((node) =>
            Math.round(new DOMMatrixReadOnly(getComputedStyle(node).transform).m41),
          ),
      )
      .toBe(Math.round(-afterResize));

    // The full 150 nt oligo remains copyable and selectable.
    await field.focus();
    await page.keyboard.press("Control+A");
    await expect
      .poll(
        async () =>
          await field.evaluate((node) => {
            const input = node as HTMLTextAreaElement;
            return input.selectionEnd - input.selectionStart;
          }),
      )
      .toBe(150);
    await dialog.getByTestId("assembly-primer-copy-0-0").click();
    await expect(dialog.getByTestId("assembly-primer-copy-status-0-0")).toHaveText(
      "Forward primer sequence copied.",
    );
    await expect.poll(async () => clipboardText(app)).toBe(longOligo);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
