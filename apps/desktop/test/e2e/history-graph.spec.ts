import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import {
  MIXED_PRODUCT_NAME,
  PROTOTYPE_LABELS,
  writeDeepHistoryFixture,
  writeMixedTopologyHistoryFixture,
  writeMultiParentHistoryFixture,
} from "../fixtures/history-prototype";
import { forceExit } from "./force-exit";

/**
 * G14c graphical History E2E.
 *
 * The real Electron renderer, the real core authority and the pinned OVE
 * static preview are used throughout. The tables stay the default History
 * mode; the toggle is the only new affordance. Every map assertion is on the
 * OVE view class (`.veCircularView` / `.veLinearView`), so a custom drawing
 * would fail the test.
 *
 * The suite runs at the shared minimum (960x640) and large (1600x1000)
 * windows when `SLAPGENE_E2E_WINDOW_SIZE` selects them.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g14c-history-graph-e2e";
const CIRCULAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const LINEAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_linear.gb",
);
const AXE_SOURCE = readFileSync(
  path.join(APP_ROOT, "../../node_modules/axe-core/axe.min.js"),
  "utf8",
);
const AXE_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22a",
  "wcag22aa",
  "best-practice",
] as const;
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly circular: string;
  readonly linear: string;
  readonly multiParent: string;
  readonly mixed: string;
  readonly deep: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g14c-"));
  const circular = path.join(root, "plasmid.dna");
  const linear = path.join(root, "linear.gb");
  const multiParent = path.join(root, "two-parent-history.sdna");
  const mixed = path.join(root, "mixed-topology-history.sdna");
  const deep = path.join(root, "deep-chain-history.sdna");
  copyFileSync(CIRCULAR_FIXTURE, circular);
  copyFileSync(LINEAR_FIXTURE, linear);
  writeMultiParentHistoryFixture(multiParent);
  writeMixedTopologyHistoryFixture(mixed);
  writeDeepHistoryFixture(deep);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    circular,
    linear,
    multiParent,
    mixed,
    deep,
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

async function launch(workspace: Workspace): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
}> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(AXE_SOURCE);
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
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

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs = 1,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function toggleGraph(page: Page): Promise<void> {
  const toggle = page.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("history-graph")).toBeVisible();
  await expect(page.getByTestId("history-table")).toHaveCount(0);
}

/** Delete one base so the History graph has a root and one real edit. */
async function deleteOneBase(page: Page): Promise<void> {
  await openView(page, "Sequence");
  const line = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  await expect(line).toBeVisible();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(40, box.width - 4), box.y + box.height / 2);
  await page.keyboard.press("Delete");
  await expect
    .poll(async () => {
      return page.evaluate(() => {
        const text = (testId: string): string =>
          document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
        return text("info-document-length");
      });
    })
    .toBe("239 bp");
}

test("circular History graph draws the product and ancestor with OVE circular maps and keyboard selection", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.circular);
    await deleteOneBase(page);

    await openView(page, "History");
    // The table remains the default; the toggle is the only way into the graph.
    await expect(page.getByTestId("history-table")).toBeVisible();
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    await expect(page.getByTestId("history-graph")).toHaveCount(0);

    await toggleGraph(page);
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");

    const product = page.getByTestId("history-product-map");
    await expect(product).toBeVisible();
    await expect(product.getByTestId("history-product-map-canvas")).toHaveAttribute(
      "data-preview-topology",
      "circular",
    );
    await expect(product.locator(".veCircularView")).toBeVisible();

    // The root's recorded state is the ancestor; the current state is the
    // product above, so the chain draws exactly one state map.
    const ancestor = page.getByTestId("history-node-map").first();
    await expect(ancestor).toBeVisible();
    await expect(ancestor.locator(".veCircularView")).toBeVisible();

    const events = page.getByTestId("history-event");
    await expect(events).toHaveCount(2);
    await expect(events.nth(0).getByTestId("history-label")).toHaveText("Initial");
    await expect(events.nth(1).getByTestId("history-label")).toContainText("Delete 1 bp at");
    await expect(events.nth(1).getByTestId("history-operation")).toHaveText("DELETE");
    await expect(events.nth(1).getByTestId("history-author")).toHaveText("SlapGene Core");

    // Roving tabindex: one stop, arrows move, Enter selects and updates the
    // inspector without touching the document.
    await events.nth(0).focus();
    await expect(events.nth(0)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(events.nth(1)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(events.nth(1)).toHaveAttribute("aria-selected", "true");
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-history-label")).toContainText("Delete 1 bp at");
    await expect(inspector.getByTestId("inspector-history-revision")).toHaveText("1");

    // The graph is a new axe surface: no critical or serious violation at
    // either window size. Wait for the edit's Blueprint toast to dismiss so the
    // audit measures the graph, not a transient notification.
    await expect(page.locator(".bp3-toast-message")).toHaveCount(0, {
      timeout: 15_000,
    });
    const violations = await page.evaluate(
      async (tags) => {
        const scoped = window as unknown as {
          axe?: {
            run: (
              context: unknown,
              options: unknown,
            ) => Promise<{
              violations: readonly {
                readonly id: string;
                readonly impact: string | null;
                readonly nodes: readonly unknown[];
              }[];
            }>;
          };
        };
        if (scoped.axe === undefined) throw new Error("axe-core is not installed");
        const result = await scoped.axe.run(document, {
          runOnly: { type: "tag", values: tags },
          resultTypes: ["violations"],
        });
        return result.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          count: violation.nodes.length,
          nodes: violation.nodes.slice(0, 3).map((node) => {
            const detail = node as unknown as {
              readonly html?: string;
              readonly target?: readonly (string | number)[];
            };
            return { html: detail.html ?? "", target: detail.target ?? [] };
          }),
        }));
      },
      [...AXE_TAGS],
    );
    expect(
      violations.filter(
        (violation) => violation.impact === "critical" || violation.impact === "serious",
      ),
    ).toEqual([]);

    // Toggling back restores the table and keeps the rows.
    await page.getByTestId("history-mode-toggle").click();
    await expect(page.getByTestId("history-table")).toBeVisible();
    await expect(page.getByTestId("history-graph")).toHaveCount(0);
    await expect(page.getByTestId("history-event")).toHaveCount(2);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("two-parent History graph places inputs horizontally below the product with routed connectors", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.multiParent);
    await openView(page, "History");
    await toggleGraph(page);

    await expect(page.getByTestId("history-event-count")).toContainText("4 recorded events");
    const product = page.locator('[data-testid="history-event"][data-event-id="hv07-product"]');
    const left = page.locator('[data-testid="history-event"][data-event-id="hv07-left"]');
    const right = page.locator('[data-testid="history-event"][data-event-id="hv07-right"]');
    const root = page.locator('[data-testid="history-event"][data-event-id="hv07-root"]');

    await expect(product).toHaveCount(1);
    await expect(left).toHaveCount(1);
    await expect(right).toHaveCount(1);
    await expect(root).toHaveCount(1);

    // The current product is row 0; its two inputs share row 1 and the shared
    // root sits one generation lower.
    await expect(product).toHaveAttribute("data-row", "0");
    await expect(product).toHaveAttribute("data-column", "0");
    await expect(left).toHaveAttribute("data-row", "1");
    await expect(right).toHaveAttribute("data-row", "1");
    await expect(root).toHaveAttribute("data-row", "2");

    const productBox = await product.boundingBox();
    const leftBox = await left.boundingBox();
    const rightBox = await right.boundingBox();
    if (productBox === null || leftBox === null || rightBox === null) {
      throw new Error("history nodes have no boxes");
    }
    expect(productBox.y + productBox.height).toBeLessThanOrEqual(Math.min(leftBox.y, rightBox.y));
    expect(leftBox.x + leftBox.width).toBeLessThan(rightBox.x);
    expect(Math.abs(leftBox.y - rightBox.y)).toBeLessThanOrEqual(1);
    const productCenter = productBox.x + productBox.width / 2;
    const pairCenter = (leftBox.x + leftBox.width / 2 + rightBox.x + rightBox.width / 2) / 2;
    expect(Math.abs(productCenter - pairCenter)).toBeLessThanOrEqual(1.5);

    // One product map, three ancestor maps, and every parent edge routed toward
    // the child that consumed it.
    await expect(page.getByTestId("history-product-map")).toHaveCount(1);
    await expect(page.getByTestId("history-node-map")).toHaveCount(3);
    await expect(page.getByTestId("history-edge")).toHaveCount(4);
    await expect(
      page.locator('[data-testid="history-edge"][data-child-id="hv07-product"]'),
    ).toHaveCount(2);
    await expect(
      page.locator('[data-testid="history-edge"][data-parent-id="hv07-root"]'),
    ).toHaveCount(2);

    const productOperation = product.getByTestId("history-operation");
    await expect(productOperation).toHaveText("INSERT FRAGMENTS");
    await expect(product.getByTestId("history-label")).toHaveText(PROTOTYPE_LABELS[3]);
    await expect(product.getByTestId("history-operation-params")).toContainText("3 fragments");
    await expect(product.getByTestId("history-operation-params")).toContainText("overlap 20 bp");
    await expect(left.getByTestId("history-operation")).toHaveText("INSERT");
    await expect(right.getByTestId("history-operation")).toHaveText("CHANGE METHYLATION");

    // Clicking an operation label selects that event and leaves the document
    // state alone.
    await left.getByTestId("history-label").click();
    await expect(left).toHaveAttribute("aria-selected", "true");
    await expect(
      page
        .getByRole("region", { name: "Inspector details" })
        .getByTestId("inspector-history-label"),
    ).toHaveText(PROTOTYPE_LABELS[1]);
    await expect(page.getByTestId("info-document-revision")).toHaveText("3");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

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
  await expect
    .poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight]))
    .toEqual([width, height]);
}

interface FitBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

interface HistoryFitFacts {
  readonly body: FitBox & { readonly scrollHeight: number; readonly clientHeight: number };
  readonly events: readonly FitBox[];
  readonly panels: readonly FitBox[];
  readonly maps: readonly FitBox[];
  readonly circularSurfaceWidths: readonly number[];
  readonly edges: readonly (readonly { readonly x: number; readonly y: number }[])[];
  readonly innerScrollers: number;
  readonly graphScroll: number;
  readonly calloutLists: number;
  readonly calloutLabels: number;
  readonly minCalloutFontSize: number;
}

async function collectHistoryFitFacts(page: Page): Promise<HistoryFitFacts> {
  return page.evaluate(() => {
    const boxes = (selector: string): FitBox[] =>
      [...document.querySelectorAll(selector)].map((element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      });
    const body = document.querySelector(".view-panel__body");
    const canvas = document.querySelector('[data-testid="history-graph-canvas"]');
    if (!(body instanceof HTMLElement) || canvas === null) throw new Error("no graph");
    const bodyRect = body.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    const edges = [...document.querySelectorAll('[data-testid="history-edge"]')].map((element) => {
      if (!(element instanceof SVGPathElement)) return [];
      const length = element.getTotalLength();
      const step = Math.max(4, length / 100);
      const points: { x: number; y: number }[] = [];
      for (let distance = 0; distance <= length; distance += step) {
        const point = element.getPointAtLength(distance);
        points.push({ x: canvasRect.left + point.x, y: canvasRect.top + point.y });
      }
      return points;
    });
    const innerScrollers = [...document.querySelectorAll(".history-graph *")].filter((element) => {
      const style = getComputedStyle(element);
      const scrollable =
        style.overflowX === "auto" ||
        style.overflowX === "scroll" ||
        style.overflowY === "auto" ||
        style.overflowY === "scroll";
      return (
        scrollable &&
        (element.scrollHeight > element.clientHeight + 1 ||
          element.scrollWidth > element.clientWidth + 1)
      );
    }).length;
    const calloutLists = [...document.querySelectorAll('[data-testid="history-map-callouts"]')];
    return {
      body: {
        left: bodyRect.left,
        right: bodyRect.right,
        top: bodyRect.top,
        bottom: bodyRect.bottom,
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
      },
      events: boxes('[data-testid="history-event"]'),
      panels: boxes('[data-testid="history-operation-panel"]'),
      maps: boxes(".history-graph__preview .static-map-preview__canvas"),
      circularSurfaceWidths: [
        ...document.querySelectorAll(
          '.history-graph__preview .static-map-preview__canvas[data-preview-orientation="circular"]',
        ),
      ].map((element) =>
        Number((element as HTMLElement).dataset.previewSurfaceWidth ?? Number.NaN),
      ),
      edges,
      innerScrollers,
      graphScroll: document.querySelectorAll(".history-graph__scroll").length,
      calloutLists: calloutLists.length,
      calloutLabels: document.querySelectorAll('[data-testid="history-map-callouts"] li').length,
      minCalloutFontSize: Math.min(
        ...calloutLists.map((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
      ),
    };
  });
}

function assertHistoryFitsViewport(facts: HistoryFitFacts, width: number): void {
  expect(facts.graphScroll).toBe(0);
  expect(facts.innerScrollers).toBe(0);
  expect(facts.calloutLists).toBe(facts.events.length);
  expect(facts.calloutLabels).toBeGreaterThanOrEqual(facts.events.length);
  expect(facts.minCalloutFontSize, `callout font at ${String(width)}px`).toBeGreaterThanOrEqual(
    8.5,
  );
  expect(facts.body.scrollHeight).toBeLessThanOrEqual(facts.body.clientHeight + 1);
  expect(facts.events).toHaveLength(4);
  expect(facts.circularSurfaceWidths.length).toBeGreaterThan(0);
  for (const surfaceWidth of facts.circularSurfaceWidths) {
    expect(
      surfaceWidth,
      `circular map surface at ${String(width)}px stays readable`,
    ).toBeGreaterThanOrEqual(72);
  }
  for (const event of facts.events) {
    expect(event.left, `event clipped left at ${String(width)}px`).toBeGreaterThanOrEqual(
      facts.body.left - 1,
    );
    expect(event.right, `event clipped right at ${String(width)}px`).toBeLessThanOrEqual(
      facts.body.right + 1,
    );
    expect(event.top, `event clipped top at ${String(width)}px`).toBeGreaterThanOrEqual(
      facts.body.top - 1,
    );
    expect(event.bottom, `event clipped bottom at ${String(width)}px`).toBeLessThanOrEqual(
      facts.body.bottom + 1,
    );
  }
}

function assertEventsDoNotOverlap(events: readonly FitBox[]): void {
  for (let left = 0; left < events.length; left += 1) {
    for (let right = left + 1; right < events.length; right += 1) {
      const first = events[left] as FitBox;
      const second = events[right] as FitBox;
      const overlapX = Math.min(first.right, second.right) - Math.max(first.left, second.left);
      const overlapY = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
      expect(Math.min(overlapX, overlapY)).toBeLessThanOrEqual(1);
    }
  }
}

function pointInsideBox(point: { readonly x: number; readonly y: number }, box: FitBox): boolean {
  return (
    point.x > box.left + 1 &&
    point.x < box.right - 1 &&
    point.y > box.top + 1 &&
    point.y < box.bottom - 1
  );
}

function assertEdgesClear(facts: HistoryFitFacts, width: number): void {
  for (const points of facts.edges) {
    expect(points.length).toBeGreaterThan(0);
    for (const point of points) {
      for (const panel of facts.panels) {
        expect(
          pointInsideBox(point, panel),
          `connector crossed a caption at ${String(width)}px`,
        ).toBe(false);
      }
      for (const map of facts.maps) {
        expect(pointInsideBox(point, map), `connector crossed a map at ${String(width)}px`).toBe(
          false,
        );
      }
    }
  }
}

test("small History trees fit both review viewports without inner scrollers and keep connectors clear of captions", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.multiParent);
    await openView(page, "History");
    await toggleGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(4);

    for (const size of [
      { width: 1280, height: 800 },
      { width: 960, height: 640 },
    ] as const) {
      await resizeWindow(app, page, size.width, size.height);
      // The graph recomputes its viewport area from a ResizeObserver, and each
      // embedded preview then measures its resized map box in a second observer
      // pass. The width attributes from the previous window size can therefore
      // outlive the graph resize; wait for both the graph and its previews to
      // report the current panel width before collecting facts.
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const body = document.querySelector(".view-panel__body");
            const graph = document.querySelector('[data-testid="history-graph"]');
            if (!(body instanceof HTMLElement) || !(graph instanceof HTMLElement)) return false;
            const expectedWidth = Math.max(200, Math.round(Math.max(180, body.clientWidth - 16)));
            if (graph.getAttribute("data-graph-width") !== String(expectedWidth)) return false;
            const previews = [...document.querySelectorAll(".history-graph__preview")];
            if (previews.length === 0) return false;
            return previews.every((preview) => {
              if (!(preview instanceof HTMLElement)) return false;
              const canvas = preview.querySelector(".static-map-preview__canvas");
              if (!(canvas instanceof HTMLElement)) return false;
              const previewWidth = Math.max(
                0,
                Math.floor(preview.getBoundingClientRect().width) - 2,
              );
              return canvas.dataset.previewWidth === String(previewWidth);
            });
          }),
        )
        .toBe(true);
      const facts = await collectHistoryFitFacts(page);
      assertHistoryFitsViewport(facts, size.width);
      assertEventsDoNotOverlap(facts.events);
      assertEdgesClear(facts, size.width);
    }
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

interface LinearFrameFacts {
  readonly canvas: {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
    readonly width: number;
    readonly height: number;
  };
  readonly contentBottom: number;
  readonly blankBelow: number;
  readonly linearContentHeight: number;
  readonly axisLabels: readonly {
    readonly text: string;
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
    readonly width: number;
    readonly height: number;
    readonly visible: boolean;
  }[];
}

async function collectLinearFrameFacts(page: Page): Promise<LinearFrameFacts[]> {
  return page.evaluate(() => {
    const isVisible = (element: Element): boolean => {
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
      const rect = element.getBoundingClientRect();
      return rect.width > 0.01 && rect.height > 0.01;
    };
    return [
      ...document.querySelectorAll(
        '.history-graph__preview .static-map-preview__canvas[data-preview-topology="linear"]',
      ),
    ].map((canvasNode) => {
      const canvas = canvasNode as HTMLElement;
      const box = canvas.getBoundingClientRect();
      let contentBottom = Number.NEGATIVE_INFINITY;
      for (const node of canvas.querySelectorAll(".veLinearView *")) {
        const tag = node.tagName.toLowerCase();
        if (tag === "defs" || tag === "title" || tag === "desc") continue;
        if (!isVisible(node)) continue;
        contentBottom = Math.max(contentBottom, node.getBoundingClientRect().bottom);
      }
      const axisLabels = [
        ...canvas.querySelectorAll<SVGElement>(".veLinearView .veRowViewAxis text"),
      ].map((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          text: element.textContent ?? "",
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
          visible:
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            rect.width > 0.01 &&
            rect.height > 0.01 &&
            element.getAttribute("aria-hidden") !== "true",
        };
      });
      return {
        canvas: {
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
          width: box.width,
          height: box.height,
        },
        contentBottom,
        blankBelow: box.bottom - contentBottom,
        linearContentHeight: Number(canvas.dataset.previewLinearContentHeight ?? Number.NaN),
        axisLabels,
      };
    });
  });
}

function visibleAxisLabels(frame: LinearFrameFacts): LinearFrameFacts["axisLabels"][number][] {
  return frame.axisLabels.filter((label) => label.visible).sort((a, b) => a.left - b.left);
}

function assertLinearFrameFacts(frames: readonly LinearFrameFacts[], width: number): void {
  expect(frames.length, `linear maps at ${String(width)}px`).toBeGreaterThan(0);
  for (const frame of frames) {
    expect(frame.contentBottom, `linear content measured at ${String(width)}px`).toBeGreaterThan(
      frame.canvas.top,
    );
    expect(
      frame.blankBelow,
      `linear map frame blank below content at ${String(width)}px`,
    ).toBeGreaterThanOrEqual(0);
    expect(
      frame.blankBelow,
      `linear map frame blank below content at ${String(width)}px`,
    ).toBeLessThanOrEqual(4);
    expect(
      frame.canvas.height - frame.linearContentHeight,
      `linear map frame height tracks measured content at ${String(width)}px`,
    ).toBeLessThanOrEqual(4);
    const visible = visibleAxisLabels(frame);
    expect(visible.length, `visible axis labels at ${String(width)}px`).toBeGreaterThanOrEqual(2);
    expect(visible[0]?.text, `first axis label at ${String(width)}px`).toBe("1");
    for (const label of visible) {
      expect(label.left, `axis label left edge at ${String(width)}px`).toBeGreaterThanOrEqual(
        frame.canvas.left - 0.5,
      );
      expect(label.right, `axis label right edge at ${String(width)}px`).toBeLessThanOrEqual(
        frame.canvas.right + 0.5,
      );
    }
    for (let index = 1; index < visible.length; index += 1) {
      const previous = visible[index - 1] as LinearFrameFacts["axisLabels"][number];
      const current = visible[index] as LinearFrameFacts["axisLabels"][number];
      expect(
        current.left - previous.right,
        `axis labels ${previous.text}/${current.text} collide at ${String(width)}px`,
      ).toBeGreaterThanOrEqual(1.5);
    }
  }
}

async function waitForLinearFrames(page: Page, expectedLabels?: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const frames = await collectLinearFrameFacts(page);
        if (frames.length === 0) return false;
        return frames.every((frame) => {
          if (!(frame.contentBottom > frame.canvas.top)) return false;
          if (frame.blankBelow < 0 || frame.blankBelow > 4) return false;
          const visible = visibleAxisLabels(frame);
          if (visible.length < 2) return false;
          if (expectedLabels !== undefined && visible.length !== expectedLabels) return false;
          return visible.every((label, index) => {
            if (label.left < frame.canvas.left - 0.5 || label.right > frame.canvas.right + 0.5) {
              return false;
            }
            if (index === 0) return true;
            const previous = visible[index - 1] as LinearFrameFacts["axisLabels"][number];
            return label.left - previous.right >= 1.5;
          });
        });
      },
      { timeout: 10_000 },
    )
    .toBe(true);
}

async function ensureHistoryGraph(page: Page): Promise<void> {
  const toggle = page.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("history-graph")).toBeVisible();
}

test("default-panel 960x640 linear History maps track content and keep readable axis labels", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await resizeWindow(app, page, 960, 640);
    await openFile(page, app, workspace.multiParent);
    await openView(page, "History");
    await ensureHistoryGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(4);
    await waitForLinearFrames(page);
    assertLinearFrameFacts(await collectLinearFrameFacts(page), 960);

    await openFile(page, app, workspace.mixed, 2);
    await page.getByTestId("document-tab").filter({ hasText: MIXED_PRODUCT_NAME }).click();
    await expect(
      page.getByTestId("document-tab").filter({ hasText: MIXED_PRODUCT_NAME }),
    ).toHaveAttribute("aria-selected", "true");
    await openView(page, "History");
    await ensureHistoryGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(4);
    await waitForLinearFrames(page);
    const mixedFrames = await collectLinearFrameFacts(page);
    assertLinearFrameFacts(mixedFrames, 960);
    expect(mixedFrames).toHaveLength(2);
    const facts = await collectHistoryFitFacts(page);
    assertHistoryFitsViewport(facts, 960);
    assertEventsDoNotOverlap(facts.events);
    assertEdgesClear(facts, 960);

    await resizeWindow(app, page, 1280, 800);
    await waitForLinearFrames(page, 5);
    assertLinearFrameFacts(await collectLinearFrameFacts(page), 1280);
    const largeFacts = await collectHistoryFitFacts(page);
    assertHistoryFitsViewport(largeFacts, 1280);
    assertEventsDoNotOverlap(largeFacts.events);
    assertEdgesClear(largeFacts, 1280);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("deep-chain History rows do not surround the ring with hundreds of pixels of frame width", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await resizeWindow(app, page, 960, 640);
    await openFile(page, app, workspace.deep);
    await openView(page, "History");
    await ensureHistoryGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(8);
    await page.getByRole("button", { name: "Info", exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Info" })).toHaveCount(0);
    await expect
      .poll(async () =>
        page.evaluate(() => document.querySelectorAll('[data-testid="history-event"]').length),
      )
      .toBe(8);
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const rows = [...document.querySelectorAll('[data-testid="history-event"]')];
            return rows.every((row) => {
              const frame = row.querySelector(
                ".history-graph__preview .static-map-preview__canvas",
              );
              const ring = row.querySelector(".veCircularView");
              if (!(frame instanceof HTMLElement) || ring === null) return false;
              const frameBox = frame.getBoundingClientRect();
              const ringBox = ring.getBoundingClientRect();
              return (
                ringBox.width > 40 &&
                frameBox.width <= ringBox.width * 2 &&
                frameBox.width - ringBox.width <= 150
              );
            });
          }),
        { timeout: 10_000 },
      )
      .toBe(true);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("single-parent Info-collapsed History keeps using the wider pane", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await resizeWindow(app, page, 960, 640);
    await openFile(page, app, workspace.circular);
    await deleteOneBase(page);
    await openView(page, "History");
    await ensureHistoryGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(2);
    await page.getByRole("button", { name: "Info", exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Info" })).toHaveCount(0);
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const graph = document.querySelector('[data-testid="history-graph"]');
          const frame = document.querySelector(
            ".history-graph__preview .static-map-preview__canvas",
          );
          if (!(graph instanceof HTMLElement) || frame === null) return 0;
          const graphWidth = Number(graph.getAttribute("data-graph-width") ?? 0);
          const frameWidth = frame.getBoundingClientRect().width;
          return graphWidth > 0 ? frameWidth / graphWidth : 0;
        }),
      )
      .toBeGreaterThanOrEqual(0.65);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

function writeThemeSettings(workspace: Workspace, theme: "light" | "dark"): void {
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

test("selected History operation outline keeps 3:1 contrast in both themes", async () => {
  for (const theme of ["light", "dark"] as const) {
    const workspace = createWorkspace();
    writeThemeSettings(workspace, theme);
    const { app, page } = await launch(workspace);
    try {
      await openFile(page, app, workspace.multiParent);
      await openView(page, "History");
      await toggleGraph(page);
      const event = page.locator('[data-testid="history-event"][data-event-id="hv07-left"]');
      await event.getByTestId("history-label").click();
      await expect(event).toHaveAttribute("aria-selected", "true");
      const measured = await page.evaluate(() => {
        const selected = document.querySelector(
          '[data-testid="history-event"][aria-selected="true"]',
        );
        if (!(selected instanceof HTMLElement)) throw new Error("no selected history event");
        const parseColour = (value: string): [number, number, number] | null => {
          const match =
            /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/u.exec(value);
          if (match === null) return null;
          const alpha = match[4] === undefined ? 1 : Number(match[4]);
          if (alpha === 0) return null;
          return [Number(match[1]) / 255, Number(match[2]) / 255, Number(match[3]) / 255];
        };
        const luminance = (rgb: readonly [number, number, number]): number => {
          const f = (channel: number): number =>
            channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
        };
        const ratio = (
          left: readonly [number, number, number],
          right: readonly [number, number, number],
        ): number => {
          const a = luminance(left);
          const b = luminance(right);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        };
        const surfaceColour = (start: Element | null): [number, number, number] => {
          let cursor = start;
          while (cursor !== null) {
            const parsed = parseColour(getComputedStyle(cursor).backgroundColor);
            if (parsed !== null) return parsed;
            cursor = cursor.parentElement;
          }
          return [1, 1, 1];
        };
        const style = getComputedStyle(selected);
        const surface = surfaceColour(selected.parentElement ?? selected);
        const border = parseColour(style.borderTopColor);
        const shadowSource = /rgba?\([^)]+\)/u.exec(style.boxShadow)?.[0] ?? "";
        const shadow = parseColour(shadowSource);
        return {
          borderRatio: border === null ? 0 : ratio(border, surface),
          shadowRatio: shadow === null ? 0 : ratio(shadow, surface),
          borderColor: style.borderTopColor,
          boxShadow: style.boxShadow,
          borderStyle: style.borderTopStyle,
        };
      });
      expect(measured.borderStyle, theme).toBe("solid");
      expect(
        measured.borderRatio,
        `${theme} border ${measured.borderColor}`,
      ).toBeGreaterThanOrEqual(3);
      expect(measured.shadowRatio, `${theme} shadow ${measured.boxShadow}`).toBeGreaterThanOrEqual(
        3,
      );
    } finally {
      await forceExit(app);
      rmSync(workspace.root, { recursive: true, force: true });
    }
  }
});

test("linear History graph uses OVE LinearView for the product map", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    // The flat .gb fixture has no v2 History. Use the project fixture whose
    // current product is linear so this test exercises an actual graph.
    await openFile(page, app, workspace.mixed);
    await openView(page, "History");
    await toggleGraph(page);

    const product = page.getByTestId("history-product-map");
    await expect(product.getByTestId("history-product-map-canvas")).toHaveAttribute(
      "data-preview-topology",
      "linear",
    );
    await expect(product.locator(".veLinearView")).toBeVisible();
    await expect(product.locator(".veCircularView")).toHaveCount(0);

    await expect(page.getByTestId("history-event")).toHaveCount(4);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("large History graph pans, zooms, fits entire history and preserves its viewport across view switches", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  const passiveWheelWarnings: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Unable to preventDefault inside passive event listener")) {
      passiveWheelWarnings.push(message.text());
    }
  });
  try {
    await resizeWindow(app, page, 960, 640);
    await openFile(page, app, workspace.deep);
    await openView(page, "History");
    await ensureHistoryGraph(page);
    await expect(page.getByTestId("history-event")).toHaveCount(8);

    const graph = page.getByTestId("history-graph");
    const viewport = page.getByTestId("history-graph-viewport");
    await expect(graph).toHaveAttribute("data-graph-pannable", "true");
    await expect(page.getByRole("button", { name: "Zoom out" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Fit Entire History" })).toBeVisible();

    // The initial large-tree view centres the readable product inside the clipped pane.
    await expect(viewport).toHaveAttribute("data-viewport-zoom", "1");
    const initial = await page.evaluate(() => {
      const pane = document.querySelector('[data-testid="history-graph-viewport"]');
      const product = document.querySelector('[data-testid="history-product-map"]');
      if (!(pane instanceof HTMLElement) || product === null) return null;
      const paneBox = pane.getBoundingClientRect();
      const productBox = product.getBoundingClientRect();
      return {
        paneLeft: paneBox.left,
        paneRight: paneBox.right,
        paneTop: paneBox.top,
        paneBottom: paneBox.bottom,
        productLeft: productBox.left,
        productRight: productBox.right,
        productTop: productBox.top,
        productBottom: productBox.bottom,
      };
    });
    if (initial === null) throw new Error("missing large history viewport");
    expect(initial.productLeft).toBeGreaterThanOrEqual(initial.paneLeft - 1);
    expect(initial.productRight).toBeLessThanOrEqual(initial.paneRight + 1);
    expect(initial.productTop).toBeGreaterThanOrEqual(initial.paneTop - 1);

    await page.getByTestId("history-zoom-in").click();
    await expect(page.getByTestId("history-zoom-level")).toHaveText("125%");
    await expect(viewport).toHaveAttribute("data-viewport-zoom", "1.25");

    // Drag the viewport so pointer capture pans the graph; dragging selects nothing.
    const dragStart = await page.evaluate(() => {
      const pane = document.querySelector('[data-testid="history-graph-viewport"]');
      if (!(pane instanceof HTMLElement)) return null;
      const rect = pane.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    if (dragStart === null) throw new Error("missing viewport to drag");
    const offsetBeforePan = await viewport.getAttribute("data-viewport-offset-x");
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragStart.x - 60, dragStart.y, { steps: 6 });
    await page.mouse.up();
    await expect
      .poll(async () => viewport.getAttribute("data-viewport-offset-x"))
      .not.toBe(offsetBeforePan);

    const retainedZoom = await viewport.getAttribute("data-viewport-zoom");
    const retainedOffsetX = await viewport.getAttribute("data-viewport-offset-x");
    const retainedOffsetY = await viewport.getAttribute("data-viewport-offset-y");
    await openView(page, "Map");
    await expect(page.getByTestId("history-graph")).toHaveCount(0);
    await openView(page, "History");
    await ensureHistoryGraph(page);
    const retainedViewport = page.getByTestId("history-graph-viewport");
    await expect(retainedViewport).toHaveAttribute("data-viewport-zoom", retainedZoom ?? "");
    await expect(retainedViewport).toHaveAttribute("data-viewport-offset-x", retainedOffsetX ?? "");
    await expect(retainedViewport).toHaveAttribute("data-viewport-offset-y", retainedOffsetY ?? "");

    // Wheel pans the viewport and ctrl+wheel zooms it without the browser default action.
    const viewportBox = await retainedViewport.boundingBox();
    if (viewportBox === null) throw new Error("missing retained viewport to wheel");
    await page.mouse.move(
      viewportBox.x + viewportBox.width / 2,
      viewportBox.y + viewportBox.height / 2,
    );
    const offsetBeforeWheel = await retainedViewport.getAttribute("data-viewport-offset-y");
    await page.mouse.wheel(0, 80);
    await expect
      .poll(async () => retainedViewport.getAttribute("data-viewport-offset-y"))
      .not.toBe(offsetBeforeWheel);
    const zoomBeforeWheel = await retainedViewport.getAttribute("data-viewport-zoom");
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -80);
    await page.keyboard.up("Control");
    await expect
      .poll(async () => retainedViewport.getAttribute("data-viewport-zoom"))
      .not.toBe(zoomBeforeWheel);
    await expect(page.getByTestId("history-zoom-level")).toHaveText("156%");
    expect(passiveWheelWarnings).toEqual([]);

    // Fit Entire History brings every generation into the viewport at a reduced scale.
    await page.getByTestId("history-fit-history").click();
    await expect
      .poll(async () => Number(await retainedViewport.getAttribute("data-viewport-zoom")))
      .toBeLessThan(1);
    const fitted = await page.evaluate(() => {
      const pane = document.querySelector('[data-testid="history-graph-viewport"]');
      if (!(pane instanceof HTMLElement)) return null;
      const paneBox = pane.getBoundingClientRect();
      const events = [...document.querySelectorAll('[data-testid="history-event"]')].map((node) => {
        const box = node.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
      });
      return {
        zoom: Number(pane.dataset.viewportZoom ?? Number.NaN),
        paneLeft: paneBox.left,
        paneRight: paneBox.right,
        paneTop: paneBox.top,
        paneBottom: paneBox.bottom,
        events,
      };
    });
    if (fitted === null) throw new Error("missing fitted history viewport");
    expect(fitted.events).toHaveLength(8);
    for (const event of fitted.events) {
      expect(event.left).toBeGreaterThanOrEqual(fitted.paneLeft - 1);
      expect(event.right).toBeLessThanOrEqual(fitted.paneRight + 1);
      expect(event.top).toBeGreaterThanOrEqual(fitted.paneTop - 1);
      expect(event.bottom).toBeLessThanOrEqual(fitted.paneBottom + 1);
    }
    await expect(page.getByTestId("history-product-map")).toBeVisible();

    // Pointer selection still works inside the pan/zoom viewport and focuses the event.
    const events = page.getByTestId("history-event");
    const ancestor = events.nth(1);
    await ancestor.getByTestId("history-label").click();
    await expect(ancestor).toHaveAttribute("aria-selected", "true");
    await expect(ancestor).toBeFocused();

    // Keyboard traversal still reaches every generation and selects it without mutation.
    await events.first().focus();
    await page.keyboard.press("End");
    await expect(events.last()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(events.last()).toHaveAttribute("aria-selected", "true");
    await expect(ancestor).toHaveAttribute("aria-selected", "false");

    // Ordinary 1280x800 keeps the same large-graph controls and accessibility names.
    await resizeWindow(app, page, 1280, 800);
    await expect(page.getByRole("button", { name: "Fit Entire History" })).toBeVisible();
    await expect(page.getByTestId("history-graph")).toHaveAttribute("data-graph-pannable", "true");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the History display mode belongs to each pane, not the shell", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.circular);
    await deleteOneBase(page);
    await openView(page, "History");
    await toggleGraph(page);

    const panes = page.getByTestId("workspace-pane");
    await page.getByTestId("pane-split-side-by-side").click();
    await expect(panes).toHaveCount(2);
    const primary = panes.nth(0);
    const secondary = panes.nth(1);

    // Primary keeps the graph; the new pane starts at the table default.
    await expect(primary.getByTestId("history-graph")).toBeVisible();
    await expect(secondary.getByTestId("history-table")).toBeVisible();
    await expect(secondary.getByTestId("history-graph")).toHaveCount(0);

    // Switching the secondary pane's mode does not change the primary.
    await secondary.getByTestId("history-mode-toggle").click();
    await expect(secondary.getByTestId("history-graph")).toBeVisible();
    await expect(secondary.getByTestId("history-event")).toHaveCount(2);
    await expect(primary.getByTestId("history-graph")).toBeVisible();
    await expect(primary.getByTestId("history-mode-toggle")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await secondary.getByTestId("history-mode-toggle").click();
    await expect(secondary.getByTestId("history-table")).toBeVisible();
    await expect(primary.getByTestId("history-graph")).toBeVisible();

    // Closing the graph pane leaves the surviving table pane in its own mode.
    await primary.getByTestId("pane-close").click();
    await expect(panes).toHaveCount(1);
    await expect(page.getByTestId("history-table")).toBeVisible();
    await expect(page.getByTestId("history-graph")).toHaveCount(0);
    await expect(page.getByTestId("history-mode-toggle")).toHaveAttribute("aria-pressed", "false");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
