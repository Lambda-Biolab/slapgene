import { copyFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import {
  closeAndCleanup,
  createWorkspaceRoot,
  launchParityApp,
  openThroughSeam,
} from "./gibson-parity-e2e";

const FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);

const DEFAULT_WIDTH = 1400;
// The shell enforces a 960 px minimum window width, and 960 still narrows the
// three equal tabs below their 320 px maximum.
const NARROW_WIDTH = 960;
const MIN_TAB_WIDTH = 120;
const MAX_TAB_WIDTH = 320;

async function openDocuments(
  page: Page,
  app: ElectronApplication,
  root: string,
  count: number,
): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const name = `pcDNA3.1(+)-EGFP-C1-long-document-name-${String(index)}.dna`;
    const target = path.join(root, name);
    copyFileSync(FIXTURE, target);
    await openThroughSeam(page, app, target, index + 1);
  }
}

async function tabWidths(page: Page): Promise<number[]> {
  const tabs = page.getByTestId("document-tab");
  const count = await tabs.count();
  const widths: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const box = await tabs.nth(index).boundingBox();
    if (box === null) throw new Error(`tab ${String(index)} has no box`);
    widths.push(box.width);
  }
  return widths;
}

async function expectEqualWidths(page: Page, count: number): Promise<number> {
  await expect.poll(async () => (await tabWidths(page)).length).toBe(count);
  await expect
    .poll(async () => {
      const widths = await tabWidths(page);
      return Math.max(...widths) - Math.min(...widths);
    })
    .toBeLessThanOrEqual(1);
  const widths = await tabWidths(page);
  const width = widths[0];
  if (width === undefined) throw new Error("no tab width");
  return width;
}

async function resizeWindow(
  page: Page,
  app: ElectronApplication,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    },
    { width, height },
  );
  await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(width);
}

test("document tabs share the bar and follow the window width", async () => {
  const root = createWorkspaceRoot();
  const parity = await launchParityApp(root);
  const { page, app } = parity;
  try {
    await openDocuments(page, app, root, 3);

    // The first tab is flush with the document area's left edge.
    const list = page.locator(".document-tabs__list");
    await expect
      .poll(async () => {
        const listBox = await list.boundingBox();
        const firstBox = await page.getByTestId("document-tab").first().boundingBox();
        if (listBox === null || firstBox === null) return false;
        return Math.abs(firstBox.x - listBox.x) <= 1;
      })
      .toBe(true);

    // Three tabs split the available width and stop at the readable maximum.
    const wide = await expectEqualWidths(page, 3);
    expect(wide).toBeGreaterThan(MIN_TAB_WIDTH);
    expect(wide).toBeLessThanOrEqual(MAX_TAB_WIDTH);

    // A narrower window narrows every tab by the same share, still above the
    // minimum, with no scrolling needed.
    await resizeWindow(page, app, NARROW_WIDTH, 700);
    const narrow = await expectEqualWidths(page, 3);
    expect(narrow).toBeLessThan(wide - 10);
    expect(narrow).toBeGreaterThanOrEqual(MIN_TAB_WIDTH);
    const narrowOverflow = await list.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    );
    expect(narrowOverflow, "three tabs fit a narrow window without scrolling").toBe(false);

    // Restoring the window restores the maximum-width tabs.
    await resizeWindow(page, app, DEFAULT_WIDTH, 900);
    await expect.poll(async () => (await tabWidths(page))[0]).toBeGreaterThan(wide - 2);
  } finally {
    await closeAndCleanup(parity);
  }
});

/**
 * The tab strip used to lay every tab out at its natural width, so the strip
 * and its trailing controls ran past the window once enough documents were
 * open. Tabs now share the width the controls leave, stop shrinking at the
 * readable minimum, and the strip scrolls only after that.
 */
test("open documents scroll inside the tab strip instead of running off the window", async () => {
  const root = createWorkspaceRoot();
  const parity = await launchParityApp(root);
  const { page, app } = parity;
  try {
    await openDocuments(page, app, root, 14);

    const list = page.locator(".document-tabs__list");
    const actions = page.locator(".document-tabs__actions");
    const innerWidth = await page.evaluate(() => window.innerWidth);
    const listBox = await list.boundingBox();
    const actionsBox = await actions.boundingBox();
    if (listBox === null || actionsBox === null) throw new Error("the tab strip has no box");

    // The strip and controls stay inside the window; the tabs have reached the
    // minimum and overflow the strip, which is what makes it scrollable.
    expect(listBox.x + listBox.width).toBeLessThanOrEqual(innerWidth);
    expect(actionsBox.x + actionsBox.width).toBeLessThanOrEqual(innerWidth);
    await expect(page.getByTestId("document-close")).toBeVisible();
    await expect
      .poll(async () => (await tabWidths(page)).every((width) => width >= MIN_TAB_WIDTH - 1))
      .toBe(true);
    const overflow = await list.evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(overflow, "the tab strip must scroll rather than widen the window").toBe(true);

    // The document that was just opened is selected and inside the visible part
    // of the strip, not hidden past its right edge.
    const active = page.getByTestId("document-tab").nth(13);
    await expect(active).toHaveAttribute("aria-selected", "true");
    const activeBox = await active.boundingBox();
    if (activeBox === null) throw new Error("the active tab has no box");
    expect(activeBox.x).toBeGreaterThanOrEqual(listBox.x);
    expect(activeBox.x + activeBox.width).toBeLessThanOrEqual(listBox.x + listBox.width + 1);

    // Tabs share the bar, so narrowing the window pushes the active tab past
    // the edge; the strip must reveal it again without a tab change.
    await resizeWindow(page, app, NARROW_WIDTH, 640);
    await expect
      .poll(async () => {
        const narrowList = await list.boundingBox();
        const narrowActive = await active.boundingBox();
        if (narrowList === null || narrowActive === null) return false;
        return (
          narrowActive.x >= narrowList.x &&
          narrowActive.x + narrowActive.width <= narrowList.x + narrowList.width + 1
        );
      })
      .toBe(true);

    // Selecting the first document scrolls back to the strip's start.
    await page.getByTestId("document-tab").first().click();
    await expect(page.getByTestId("document-tab").first()).toHaveAttribute("aria-selected", "true");
    await expect.poll(async () => list.evaluate((element) => element.scrollLeft)).toBe(0);
  } finally {
    await closeAndCleanup(parity);
  }
});

test("opening the same file focuses its tab instead of duplicating it", async () => {
  const root = createWorkspaceRoot();
  const parity = await launchParityApp(root);
  const { page, app } = parity;
  try {
    const target = path.join(root, "same-file.dna");
    copyFileSync(FIXTURE, target);
    await openThroughSeam(page, app, target, 1);
    await openThroughSeam(page, app, target, 1);
    await expect(page.getByTestId("status-message")).toContainText("Focused");
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).toHaveAttribute("aria-selected", "true");
  } finally {
    await closeAndCleanup(parity);
  }
});
