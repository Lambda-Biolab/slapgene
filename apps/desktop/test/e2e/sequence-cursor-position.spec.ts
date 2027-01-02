import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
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
 * Sequence hover read-out on a long molecule.
 *
 * OVE virtualizes the row list, so after scrolling only a window of
 * `[data-row-number]` rows exists in the DOM. The hover pill must still report
 * the document base derived from the row's number and the full-row width rather
 * than summing the few rendered rows.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "vf06-sequence-cursor-position-e2e";
const LONG_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/synthetic_dense_vector.dna",
);

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly source: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-vf06-cursor-"));
  const source = path.join(root, "long.dna");
  copyFileSync(LONG_FIXTURE, source);
  return { root, userDataDir: path.join(root, "user-data"), source };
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

interface RowFacts {
  readonly rowNumber: number;
  readonly bases: number;
  readonly left: number;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly textLeft: number;
  readonly textTop: number;
  readonly textWidth: number;
  readonly textHeight: number;
}

interface SequenceFacts {
  readonly view: { readonly left: number; readonly top: number; readonly bottom: number };
  readonly rows: readonly RowFacts[];
}

async function readSequenceFacts(surface: Locator): Promise<SequenceFacts | null> {
  return surface.evaluate((element): SequenceFacts | null => {
    const view = element.querySelector(".veRowView");
    if (!(view instanceof HTMLElement)) return null;
    const bounds = view.getBoundingClientRect();
    const value = (
      rect: DOMRect | undefined,
      key: "left" | "right" | "top" | "bottom" | "width" | "height",
      fallback: number,
    ): number => (rect === undefined ? fallback : rect[key]);
    const rowFacts = (row: Element): RowFacts => {
      const wrapper = row.querySelector(".ve-row-item-sequence")?.getBoundingClientRect();
      const textRect = row.querySelector(".rowViewTextContainer")?.getBoundingClientRect();
      const content = row.querySelector(".ve-row-item-sequence text")?.textContent ?? "";
      return {
        rowNumber: Number(row.getAttribute("data-row-number")),
        bases: content.replace(/\s/gu, "").length,
        left: value(wrapper, "left", -1),
        top: value(wrapper, "top", -1),
        bottom: value(wrapper, "bottom", -1),
        height: value(wrapper, "height", 0),
        textLeft: value(textRect, "left", -1),
        textTop: value(textRect, "top", -1),
        textWidth: value(textRect, "width", 0),
        textHeight: value(textRect, "height", 0),
      };
    };
    return {
      view: { left: bounds.left, top: bounds.top, bottom: bounds.bottom },
      rows: Array.from(element.querySelectorAll("[data-row-number]")).map(rowFacts),
    };
  });
}

interface HoverTarget {
  readonly rowNumber: number;
  readonly basesPerRow: number;
  readonly x: number;
  readonly y: number;
  readonly expectedBase: number;
}

function chooseHoverTarget(facts: SequenceFacts): HoverTarget | null {
  const basesPerRow = Math.max(0, ...facts.rows.map((row) => row.bases));
  if (basesPerRow === 0) return null;
  const row = facts.rows.find((candidate) => {
    if (!Number.isInteger(candidate.rowNumber) || candidate.rowNumber <= 0) return false;
    if (candidate.bases !== basesPerRow) return false;
    const y = candidate.top + Math.min(candidate.height / 2, 8);
    return (
      candidate.left >= facts.view.left &&
      candidate.top >= facts.view.top &&
      candidate.bottom <= facts.view.bottom &&
      y >= facts.view.top + 4 &&
      y <= facts.view.bottom - 4
    );
  });
  if (row === undefined) return null;
  const y = row.top + Math.min(row.height / 2, 8);
  return {
    rowNumber: row.rowNumber,
    basesPerRow,
    x: (row.textLeft >= 0 ? row.textLeft : row.left) + 2,
    y,
    expectedBase: row.rowNumber * basesPerRow + 1,
  };
}

async function expectPillAnchoredToFirstCell(
  pill: Locator,
  facts: SequenceFacts,
  target: HoverTarget,
): Promise<void> {
  const row = facts.rows.find((candidate) => candidate.rowNumber === target.rowNumber);
  if (row === undefined) throw new Error("the hovered sequence row is not mounted");
  const charWidth = row.textWidth / row.bases;
  const anchorX = row.textLeft + charWidth / 2;
  const pillBox = await pill.boundingBox();
  if (pillBox === null) throw new Error("the hover pill has no box");
  expect(Math.abs(pillBox.x + pillBox.width / 2 - anchorX)).toBeLessThanOrEqual(2);
  const cellTop = row.textTop;
  const cellBottom = row.textTop + row.textHeight;
  expect(
    pillBox.y + pillBox.height <= cellTop + 1 || pillBox.y >= cellBottom - 1,
    "the hover pill stays outside the middle base cell row",
  ).toBe(true);
}

interface SelectionFacts {
  readonly layer: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly pill: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly pillHidden: boolean;
}

async function readSelectionFacts(surface: Locator): Promise<SelectionFacts> {
  return surface.evaluate((element): SelectionFacts => {
    const box = (node: Element | null): SelectionFacts["layer"] => {
      if (node === null) return null;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0
        ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        : null;
    };
    const layers = [...element.querySelectorAll(".veRowViewSelectionLayer")];
    const layer = layers.map((node) => box(node)).find((value) => value !== null) ?? null;
    const pill = element.querySelector('[data-testid="sequence-selection-range"]');
    return {
      layer,
      pill: box(pill),
      pillHidden: pill instanceof HTMLElement ? pill.hidden : true,
    };
  });
}

test("the selection pill follows the selection layer across row scroll", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await page.getByRole("tab", { name: "Sequence", exact: true }).click();
    const surface = page.locator('.ove-surface--active[data-panel="sequence"]');
    await expect(surface.locator(".veRowView")).toBeVisible();
    await expect.poll(async () => surface.locator("[data-row-number]").count()).toBeGreaterThan(2);

    const line = surface.locator(".rowViewTextContainer").nth(2);
    await expect(line).toBeVisible();
    const lineBox = await line.boundingBox();
    if (lineBox === null) throw new Error("the sequence line has no box");
    const y = lineBox.y + lineBox.height / 2;
    await page.mouse.click(lineBox.x + lineBox.width * 0.2, y);
    await page.keyboard.down("Shift");
    await page.mouse.click(lineBox.x + lineBox.width * 0.45, y);
    await page.keyboard.up("Shift");

    const pill = surface.getByTestId("sequence-selection-range");
    await expect(pill).toBeVisible();
    const initial = await readSelectionFacts(surface);
    if (initial.layer === null || initial.pill === null) {
      throw new Error("the selection layer or pill is missing");
    }
    expect(
      Math.abs(
        initial.pill.x + initial.pill.width / 2 - (initial.layer.x + initial.layer.width / 2),
      ),
    ).toBeLessThanOrEqual(2);

    const rowView = surface.locator(".veRowView");
    const rowHeight = await surface
      .locator("[data-row-number]")
      .first()
      .evaluate((row) => row.getBoundingClientRect().height);
    await rowView.evaluate(
      (element, scrollBy) => {
        element.scrollTop = scrollBy;
      },
      Math.max(8, Math.floor(rowHeight / 2)),
    );
    await expect
      .poll(async () => {
        const facts = await readSelectionFacts(surface);
        if (facts.layer === null || facts.pill === null || facts.pillHidden) return false;
        return (
          Math.abs(facts.pill.x + facts.pill.width / 2 - (facts.layer.x + facts.layer.width / 2)) <=
          2
        );
      })
      .toBe(true);
    const moved = await readSelectionFacts(surface);
    expect(moved.layer?.y ?? initial.layer.y).not.toBe(initial.layer.y);

    // Scrolling far past the selected row hides the stale pill instead of
    // leaving it clamped to the top edge.
    await rowView.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(async () => {
        const facts = await readSelectionFacts(surface);
        return facts.pillHidden || facts.pill === null;
      })
      .toBe(true);

    // The hover read-out still reports the exact base at the scrolled window.
    const facts = await readSequenceFacts(surface);
    if (facts === null) throw new Error("the scrolled sequence rows are not mounted");
    const target = chooseHoverTarget(facts);
    if (target === null) throw new Error("no scrolled full-width row is visible");
    await page.mouse.move(target.x, target.y);
    const hover = surface.getByTestId("sequence-hover-position");
    await expect(hover).toBeVisible();
    await expect(hover).toHaveText(String(target.expectedBase));
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the hover pill reports the document base after the row list virtualizes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await page.getByRole("tab", { name: "Sequence", exact: true }).click();
    const surface = page.locator('.ove-surface--active[data-panel="sequence"]');
    await expect(surface).toBeVisible();
    await expect(surface.locator(".veRowView")).toBeVisible();
    await expect.poll(async () => surface.locator("[data-row-number]").count()).toBeGreaterThan(0);

    // Scroll into the middle of the molecule so the first rows leave the
    // virtualized window. Then wait until row 0 is gone from the DOM.
    const rowView = surface.locator(".veRowView");
    await expect
      .poll(async () =>
        rowView.evaluate((element) => element.scrollHeight > element.clientHeight * 2),
      )
      .toBe(true);
    const expectVirtualizedMiddle = async (): Promise<void> => {
      await expect
        .poll(async () =>
          surface.locator("[data-row-number]").evaluateAll((rows) => {
            const numbers = rows
              .map((row) => Number((row as HTMLElement).dataset["rowNumber"] ?? "NaN"))
              .filter((value) => Number.isFinite(value));
            return numbers.length === 0 ? -1 : Math.min(...numbers);
          }),
        )
        .toBeGreaterThan(0);
      await expect(surface.locator('[data-row-number="0"]')).toHaveCount(0);
    };
    const scrollToMiddle = async (): Promise<void> => {
      await rowView.evaluate((element) => {
        element.scrollTop = Math.floor(element.scrollHeight * 0.5);
      });
      await expectVirtualizedMiddle();
    };
    await scrollToMiddle();

    // Before scrolling, base 1, the row boundary and the pill cell anchor
    // are checked from rendered geometry rather than from the expected text.
    await rowView.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect
      .poll(async () => {
        const top = await readSequenceFacts(surface);
        return top?.rows.some((row) => row.rowNumber === 0) ?? false;
      })
      .toBe(true);
    const topFacts = await readSequenceFacts(surface);
    if (topFacts === null) throw new Error("sequence row view is not mounted at the top");
    const fullBases = Math.max(0, ...topFacts.rows.map((row) => row.bases));
    const firstRow = topFacts.rows.find((row) => row.rowNumber === 0);
    const secondRow = topFacts.rows.find((row) => row.rowNumber === 1);
    if (firstRow === undefined || secondRow === undefined) {
      throw new Error("the first two sequence rows are not mounted at the top");
    }
    const charWidth = firstRow.textWidth / firstRow.bases;
    const pill = surface.getByTestId("sequence-hover-position");

    await page.mouse.move(firstRow.textLeft + 1, firstRow.textTop + firstRow.textHeight / 2);
    await expect(pill).toHaveText("1");
    await page.mouse.move(
      firstRow.textLeft + charWidth * 0.5,
      firstRow.textTop + firstRow.textHeight / 2,
    );
    await expect(pill).toHaveText("1");
    await page.mouse.move(
      firstRow.textLeft + charWidth + 0.5,
      firstRow.textTop + firstRow.textHeight / 2,
    );
    await expect(pill).toHaveText("2");

    // Row boundary: the next row starts at rowNumber * full-row width + 1.
    const secondStart = secondRow.rowNumber * fullBases + 1;
    await page.mouse.move(secondRow.textLeft + 0.5, secondRow.textTop + secondRow.textHeight / 2);
    await expect(pill).toHaveText(String(secondStart));
    await page.mouse.move(
      secondRow.textLeft + (secondRow.bases - 1) * charWidth + charWidth * 0.5,
      secondRow.textTop + secondRow.textHeight / 2,
    );
    await expect(pill).toHaveText(String(secondStart + secondRow.bases - 1));

    // The pill is anchored to the middle of the base cell, not to the pointer
    // or a fixed pointer offset.
    const anchorIndex = 10;
    const anchorX = secondRow.textLeft + (anchorIndex + 0.5) * charWidth;
    const anchorY = secondRow.textTop + secondRow.textHeight / 2;
    await page.mouse.move(anchorX + 1, anchorY);
    await expect(pill).toHaveText(String(secondStart + anchorIndex));
    const pillBox = await pill.boundingBox();
    if (pillBox === null) throw new Error("the hover pill has no box");
    expect(Math.abs(pillBox.x + pillBox.width / 2 - anchorX)).toBeLessThanOrEqual(2);
    const cellTop = secondRow.textTop;
    const cellBottom = secondRow.textTop + secondRow.textHeight;
    expect(
      pillBox.y + pillBox.height <= cellTop + 1 || pillBox.y >= cellBottom - 1,
      "the hover pill stays outside the base cell row",
    ).toBe(true);

    // Scroll back into the middle so the virtualized window again starts
    // beyond the top rows, then wait for a visible full-width row whose
    // absolute base is above 1000 before deriving its geometry.
    await scrollToMiddle();
    await expect
      .poll(async () => {
        const facts = await readSequenceFacts(surface);
        const target = facts === null ? null : chooseHoverTarget(facts);
        return target?.expectedBase ?? 0;
      })
      .toBeGreaterThan(1000);
    const facts = await readSequenceFacts(surface);
    if (facts === null) throw new Error("sequence row view is not mounted");
    const target = chooseHoverTarget(facts);
    if (target === null) throw new Error("no scrolled full-width sequence row is visible");
    expect(target.rowNumber).toBeGreaterThan(0);
    expect(target.expectedBase).toBeGreaterThan(1000);

    await page.mouse.move(target.x, target.y);
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText(String(target.expectedBase));
    await expectPillAnchoredToFirstCell(pill, facts, target);
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");

    // Scroll to the final short row: even when it is the only short row in the
    // DOM, its absolute start and final base come from the full-row geometry.
    await rowView.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(async () => {
        const bottom = await readSequenceFacts(surface);
        if (bottom === null || bottom.rows.length === 0) return false;
        const widest = Math.max(0, ...bottom.rows.map((row) => row.bases));
        const latest = bottom.rows.reduce((last, row) =>
          row.rowNumber > last.rowNumber ? row : last,
        );
        if (latest.rowNumber <= 0 || latest.bases >= widest) return false;
        const y = latest.textTop + latest.textHeight / 2;
        return (
          latest.left >= bottom.view.left && y >= bottom.view.top + 4 && y <= bottom.view.bottom - 4
        );
      })
      .toBe(true);
    const bottomFacts = await readSequenceFacts(surface);
    if (bottomFacts === null) throw new Error("sequence row view is not mounted at the end");
    const bottomFullBases = Math.max(0, ...bottomFacts.rows.map((row) => row.bases));
    const lastRow = bottomFacts.rows.reduce((latest, row) =>
      row.rowNumber > latest.rowNumber ? row : latest,
    );
    expect(lastRow.bases).toBeLessThan(bottomFullBases);
    const lastStart = lastRow.rowNumber * bottomFullBases + 1;
    expect(lastStart).toBe(7235 - lastRow.bases + 1);
    const lastCharWidth = lastRow.textWidth / lastRow.bases;
    await page.mouse.move(lastRow.textLeft + 0.5, lastRow.textTop + lastRow.textHeight / 2);
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText(String(lastStart));
    await page.mouse.move(
      lastRow.textLeft + (lastRow.bases - 1) * lastCharWidth + lastCharWidth * 0.5,
      lastRow.textTop + lastRow.textHeight / 2,
    );
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText("7235");
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
