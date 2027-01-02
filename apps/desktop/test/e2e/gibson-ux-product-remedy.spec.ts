/**
 * VF06 Product remedy oracle: a blocked Product step must offer exactly one
 * executable remedy, and clicking it must perform the advertised action.
 * SYNTHETIC fixtures only; no private plasmid is used.
 *
 * A replacement vector with no usable restriction site requires inverse PCR.
 * With no vector pair yet and a template row present, the Product step must
 * show one blocker and one operable "Design PCR primers" control that opens
 * the single overlapping primer dialog listing the vector and insert PCR
 * products; choosing once designs both pairs and clears the blockers. The
 * insert-pair remedy uses the same unified action, and long pending names wrap
 * inside their bars and join cards without overlap or horizontal overflow.
 */
import { rmSync } from "node:fs";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";

import {
  activateDocument,
  createDnaDocument,
  createWorkspaceRoot,
  openGibsonAssembly,
} from "./gibson-remediation-e2e";
import {
  NO_SITE_VECTOR_NAME,
  noSiteVectorResidues,
  relayInsertResidues,
} from "./gibson-remediation-fixture";
import { forceExit } from "./force-exit";

test.describe.configure({ timeout: 360_000 });

const APP_ROOT = path.resolve(__dirname, "../..");
const PLACEHOLDER_NAME = "GU7_PLACEHOLDER_VECTOR";
const INSERT_NAME = "GU7_INSERT";
const PLACEHOLDER = "ACGTTGCAAGTCCTAGGCATTGCAG".repeat(8);
const DIRECT_VECTOR_NAME = "GU7_DIRECT_VECTOR";
const DIRECT_INSERT_NAME = "GU7_TEMPLATE_INSERT";
const DIRECT_VECTOR_RESIDUES = PLACEHOLDER;
const DIRECT_INSERT_RESIDUES =
  "TTGACCGTACCTGATCGTACGGCATTAGCGGATCCTTAGCAAGGTTACCAGGGGTTACGC".repeat(4);
const LONG_VECTOR_NAME = "GU7_PENDING_VECTOR_NAME_THAT_IS_LONG_WITHOUT_SPACES_01";
const LONG_INSERT_NAME = "GU7_PENDING_TEMPLATE_INSERT_LONG_NAME_WITHOUT_SPACES_02";

async function resize(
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
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(height);
}

async function launch(root: string): Promise<{ app: ElectronApplication; page: Page }> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = "gibson-ux-qa-e2e";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = path.join(root, "user-data");
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: environment,
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1280, 800);
  });
  await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1280);
  return { app, page };
}

function optionValue(dialog: Locator, testId: string, name: string): Promise<string | null> {
  return dialog
    .getByTestId(testId)
    .locator("option", { hasText: name })
    .first()
    .getAttribute("value");
}

test("the required-PCR vector blocker opens the unified primer dialog and designs both pairs", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, PLACEHOLDER_NAME, PLACEHOLDER, "circular", 1);
    await createDnaDocument(page, NO_SITE_VECTOR_NAME, noSiteVectorResidues(), "circular", 2);
    await createDnaDocument(page, INSERT_NAME, relayInsertResidues(0), "linear", 3);
    await activateDocument(page, PLACEHOLDER_NAME);

    const dialog = await openGibsonAssembly(page);
    const vectorId = await optionValue(dialog, "assembly-vector-source", NO_SITE_VECTOR_NAME);
    expect(vectorId, "the no-site replacement must be selectable").not.toBeNull();
    await dialog.getByTestId("assembly-vector-source").selectOption(vectorId!);
    // The preparation fact, not the optional extra-amplification checkbox, is
    // what makes PCR mandatory here.
    await expect(dialog.getByTestId("assembly-gibson-linearization-pcr")).toBeChecked();
    await expect(dialog.getByTestId("assembly-gibson-vector-pcr-hint")).toContainText(
      /required PCR/iu,
    );

    await dialog.getByTestId("assembly-tab-fragments").click();
    const insertId = await optionValue(dialog, "assembly-row-source-0", INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertId!);
    await dialog.getByTestId("assembly-row-template-0").check();
    await dialog.getByTestId("assembly-tab-product").click();

    const panel = dialog.getByTestId("assembly-readiness-product");
    await expect(panel).toHaveAttribute("data-phase", "blocked");
    await expect(dialog.getByTestId("assembly-assemble-reason-code")).toHaveText(
      "assembly.wizard.vector-primers-required",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();

    // Exactly one principal blocker and one remedy in the Product quadrant.
    // The raw code stays behind the Details disclosure rather than in the
    // normal view.
    // Shell contract: target the product diagnostic rather than its nested code.
    const readinessCode = panel.getByTestId("assembly-readiness-product-code");
    await expect(readinessCode).toHaveCount(1);
    await expect(readinessCode).toBeHidden();
    const remedy = panel.getByTestId("assembly-readiness-product-action");
    await expect(remedy).toHaveCount(1);
    await expect(remedy).toHaveText("Design PCR primers");
    await expect(remedy).toHaveAttribute("data-remedy-target", "primer-design");
    await remedy.click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible({ timeout: 30_000 });
    const pcrProducts = primerDialog.getByTestId("assembly-gibson-regions").locator("li");
    await expect(pcrProducts).toHaveCount(2);
    await expect(primerDialog.getByTestId("assembly-gibson-regions")).toContainText(
      NO_SITE_VECTOR_NAME,
    );
    await expect(primerDialog.getByTestId("assembly-gibson-regions")).toContainText(INSERT_NAME);
    await expect(dialog.getByTestId("assembly-tab-product")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0, { timeout: 60_000 });
    // One Choose primers transaction designs the vector pair and the insert
    // pair, leaving no second Product blocker.
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "ready",
      { timeout: 60_000 },
    );
    await expect(dialog.getByTestId("assembly-readiness-product-action")).toHaveCount(0);
    await dialog.getByTestId("assembly-tab-vector").click();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers")).toBeVisible({
      timeout: 30_000,
    });
    await expect(dialog.getByTestId("assembly-readiness-vector-amplicon")).not.toHaveText(
      "Not designed yet",
      { timeout: 30_000 },
    );
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-row-primers-0")).toBeVisible();
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the insert-pair Product remedy opens the overlapping primer dialog", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, DIRECT_VECTOR_NAME, DIRECT_VECTOR_RESIDUES, "linear", 1);
    await createDnaDocument(page, DIRECT_INSERT_NAME, DIRECT_INSERT_RESIDUES, "linear", 2);
    await activateDocument(page, DIRECT_VECTOR_NAME);

    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-gibson-linearization-direct").check();
    await dialog.getByTestId("assembly-tab-fragments").click();
    const insertId = await optionValue(dialog, "assembly-row-source-0", DIRECT_INSERT_NAME);
    expect(insertId, "the synthetic insert must be selectable").not.toBeNull();
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertId!);
    await dialog.getByTestId("assembly-row-template-0").check();
    await dialog.getByTestId("assembly-tab-product").click();

    const panel = dialog.getByTestId("assembly-readiness-product");
    await expect(panel).toHaveAttribute("data-phase", "blocked");
    await expect(dialog.getByTestId("assembly-assemble-reason-code")).toHaveText(
      "assembly.wizard.primers-required",
    );
    const remedy = panel.getByTestId("assembly-readiness-product-action");
    await expect(remedy).toHaveCount(1);
    await expect(remedy).toHaveText("Design PCR primers");
    await expect(remedy).toHaveAttribute("data-remedy-target", "primer-design");

    await remedy.click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible({
      timeout: 30_000,
    });
    await expect(primerDialog.getByTestId("assembly-gibson-regions")).toContainText(
      DIRECT_INSERT_NAME,
    );
    await expect(primerDialog.getByTestId("assembly-primer-direct-rows")).toContainText(
      DIRECT_VECTOR_NAME,
    );
    await expect(dialog.getByTestId("assembly-tab-product")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

interface PendingOverviewGeometry {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly dialogOverflowX: number;
  readonly bodyOverflowX: number;
  readonly cell: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly clientWidth: number;
    readonly scrollWidth: number;
    readonly clientHeight: number;
    readonly scrollHeight: number;
  } | null;
  readonly planning: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  } | null;
  readonly bars: readonly {
    readonly testId: string;
    readonly insideCell: boolean;
    readonly nameInsideBar: boolean;
    readonly metaInsideBar: boolean;
    readonly badgeInsideBar: boolean;
    readonly overflowX: number;
  }[];
  readonly product: {
    readonly insideCell: boolean;
    readonly overflowX: number;
  } | null;
  readonly joins: readonly {
    readonly testId: string;
    readonly cardInsideList: boolean;
    readonly joinInsideCard: boolean;
    readonly overflowX: number;
  }[];
  readonly joinsOverflowX: number | null;
  readonly overlaps: readonly string[];
}

async function pendingOverviewGeometry(dialog: Locator): Promise<PendingOverviewGeometry> {
  // Reason: one browser-context measurement collects every geometry assertion for the pending overview; splitting would lose the shared rect scope.
  // eslint-disable-next-line complexity, project/cognitive-complexity
  return dialog.evaluate((root) => {
    const rectOf = (element: Element): DOMRect => element.getBoundingClientRect();
    const inside = (inner: DOMRect, outer: DOMRect): boolean =>
      inner.left >= outer.left - 1 &&
      inner.top >= outer.top - 1 &&
      inner.right <= outer.right + 1 &&
      inner.bottom <= outer.bottom + 1;
    const box = (rect: DOMRect): { left: number; top: number; right: number; bottom: number } => ({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    });
    const cell = root.querySelector<HTMLElement>('[data-testid="assembly-quad-product-schematic"]');
    const planning = root.querySelector<HTMLElement>('[data-testid="assembly-product-planning"]');
    const cellRect = cell === null ? null : rectOf(cell);
    const planningRect = planning === null ? null : rectOf(planning);
    const bars = [
      ...root.querySelectorAll<HTMLElement>('[data-testid^="assembly-planning-piece-"]'),
    ];
    const product = root.querySelector<HTMLElement>('[data-testid="assembly-planning-product"]');
    const joinItems = [
      ...root.querySelectorAll<HTMLElement>('[data-testid^="assembly-planning-join-"]'),
    ].filter((element) => element.tagName === "LI");
    const joinList = root.querySelector<HTMLElement>(".assembly-planning__joins");
    const mainPieces: HTMLElement[] = product === null ? bars : [...bars, product];
    const overlaps: string[] = [];
    for (let left = 0; left < mainPieces.length; left += 1) {
      for (let right = left + 1; right < mainPieces.length; right += 1) {
        const a = mainPieces[left]!;
        const b = mainPieces[right]!;
        const ar = rectOf(a);
        const br = rectOf(b);
        if (
          ar.left < br.right - 1 &&
          br.left < ar.right - 1 &&
          ar.top < br.bottom - 1 &&
          br.top < ar.bottom - 1
        ) {
          overlaps.push(`${a.dataset.testid ?? "piece"}:${b.dataset.testid ?? "piece"}`);
        }
      }
    }
    for (let left = 0; left < joinItems.length; left += 1) {
      for (let right = left + 1; right < joinItems.length; right += 1) {
        const a = joinItems[left]!;
        const b = joinItems[right]!;
        const ar = rectOf(a);
        const br = rectOf(b);
        if (
          ar.left < br.right - 1 &&
          br.left < ar.right - 1 &&
          ar.top < br.bottom - 1 &&
          br.top < ar.bottom - 1
        ) {
          overlaps.push(`${a.dataset.testid ?? "join"}:${b.dataset.testid ?? "join"}`);
        }
      }
    }
    const body = root.querySelector<HTMLElement>(".modal__body");
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      dialogOverflowX: root.scrollWidth - root.clientWidth,
      bodyOverflowX: body === null ? 0 : body.scrollWidth - body.clientWidth,
      cell:
        cell === null || cellRect === null
          ? null
          : {
              ...box(cellRect),
              clientWidth: cell.clientWidth,
              scrollWidth: cell.scrollWidth,
              clientHeight: cell.clientHeight,
              scrollHeight: cell.scrollHeight,
            },
      planning: planningRect === null ? null : box(planningRect),
      bars: bars.map((bar) => {
        const barRect = rectOf(bar);
        const name = bar.querySelector<HTMLElement>(".assembly-planning__bar-name");
        const meta = bar.querySelector<HTMLElement>(".assembly-planning__bar-meta");
        const badge = bar.querySelector<HTMLElement>(".assembly-planning__badge");
        return {
          testId: bar.dataset.testid ?? "bar",
          insideCell: cellRect === null ? false : inside(barRect, cellRect),
          nameInsideBar: name === null ? false : inside(rectOf(name), barRect),
          metaInsideBar: meta === null ? false : inside(rectOf(meta), barRect),
          badgeInsideBar: badge === null ? false : inside(rectOf(badge), barRect),
          overflowX: bar.scrollWidth - bar.clientWidth,
        };
      }),
      product:
        product === null || cellRect === null
          ? null
          : {
              insideCell: inside(rectOf(product), cellRect),
              overflowX: product.scrollWidth - product.clientWidth,
            },
      joins: joinItems.map((item) => {
        const cardRect = rectOf(item);
        const join = item.querySelector<HTMLElement>(".assembly-planning__join");
        const listRect = joinList === null ? null : rectOf(joinList);
        return {
          testId: item.dataset.testid ?? "join",
          cardInsideList: listRect === null ? false : inside(cardRect, listRect),
          joinInsideCard: join === null ? false : inside(rectOf(join), cardRect),
          overflowX: item.scrollWidth - item.clientWidth,
        };
      }),
      joinsOverflowX: joinList === null ? null : joinList.scrollWidth - joinList.clientWidth,
      overlaps,
    };
  });
}

for (const viewport of [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "960x640", width: 960, height: 640 },
] as const) {
  test(`${viewport.label} light: long pending names wrap inside bars and join cards`, async () => {
    expect(LONG_VECTOR_NAME.length).toBeGreaterThan(40);
    expect(LONG_INSERT_NAME.length).toBeGreaterThan(40);
    const root = createWorkspaceRoot();
    const { app, page } = await launch(root);
    try {
      await resize(app, page, viewport.width, viewport.height);
      await createDnaDocument(page, LONG_VECTOR_NAME, DIRECT_VECTOR_RESIDUES, "linear", 1);
      await createDnaDocument(page, LONG_INSERT_NAME, DIRECT_INSERT_RESIDUES, "linear", 2);
      await activateDocument(page, LONG_VECTOR_NAME);

      const dialog = await openGibsonAssembly(page);
      await dialog.getByTestId("assembly-gibson-linearization-direct").check();
      await dialog.getByTestId("assembly-tab-fragments").click();
      const insertId = await optionValue(dialog, "assembly-row-source-0", LONG_INSERT_NAME);
      expect(insertId, "the long-named insert must be selectable").not.toBeNull();
      await dialog.getByTestId("assembly-row-source-0").selectOption(insertId!);
      await dialog.getByTestId("assembly-row-template-0").check();
      await dialog.getByTestId("assembly-tab-product").click();

      await expect(dialog.getByTestId("assembly-product-planning")).toBeVisible();
      await expect(dialog.getByTestId("assembly-planning-piece-0")).toContainText(LONG_VECTOR_NAME);
      await expect(dialog.getByTestId("assembly-planning-piece-1")).toContainText(LONG_INSERT_NAME);
      await expect(dialog.getByTestId("assembly-planning-join-0")).toContainText(LONG_VECTOR_NAME);
      await expect(dialog.getByTestId("assembly-planning-join-0")).toContainText(LONG_INSERT_NAME);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(0))));

      const facts = await pendingOverviewGeometry(dialog);
      expect(facts.viewport, "the measured viewport matches").toEqual({
        width: viewport.width,
        height: viewport.height,
      });
      expect(
        facts.dialogOverflowX,
        `the dialog has no horizontal overflow: ${JSON.stringify(facts)}`,
      ).toBeLessThanOrEqual(1);
      expect(
        facts.bodyOverflowX,
        `the dialog body has no horizontal overflow: ${JSON.stringify(facts)}`,
      ).toBeLessThanOrEqual(1);
      expect(facts.cell, "the Product schematic cell renders").not.toBeNull();
      expect(facts.planning, "the pending planning overview renders").not.toBeNull();
      if (facts.cell === null || facts.planning === null) return;
      if (viewport.width < 1100) {
        // The compact body is the single scroll surface; its auto-height grid
        // must not add a nested scrollbar when the long names wrap.
        expect(
          facts.cell.scrollHeight - facts.cell.clientHeight,
          `the compact schematic cell keeps no nested vertical scroll: ${JSON.stringify(facts.cell)}`,
        ).toBeLessThanOrEqual(1);
      }
      expect(
        facts.cell.scrollWidth - facts.cell.clientWidth,
        `the schematic cell has no horizontal overflow: ${JSON.stringify(facts)}`,
      ).toBeLessThanOrEqual(1);
      expect(facts.planning.left, "the planning overview stays in its cell").toBeGreaterThanOrEqual(
        facts.cell.left - 1,
      );
      expect(facts.planning.right, "the planning overview stays in its cell").toBeLessThanOrEqual(
        facts.cell.right + 1,
      );
      expect(facts.bars.length, "both planned pieces render").toBeGreaterThanOrEqual(2);
      expect(facts.joins.length, "the pending joins render").toBeGreaterThanOrEqual(1);
      for (const bar of facts.bars) {
        expect(bar.insideCell, `${bar.testId} stays inside the cell`).toBe(true);
        expect(bar.nameInsideBar, `${bar.testId} name stays inside its bar`).toBe(true);
        expect(bar.metaInsideBar, `${bar.testId} meta stays inside its bar`).toBe(true);
        expect(bar.badgeInsideBar, `${bar.testId} badge stays inside its bar`).toBe(true);
        expect(bar.overflowX, `${bar.testId} has no horizontal overflow`).toBeLessThanOrEqual(1);
      }
      expect(facts.product, "the planned product renders").not.toBeNull();
      if (facts.product !== null) {
        expect(facts.product.insideCell, "the planned product stays inside the cell").toBe(true);
        expect(
          facts.product.overflowX,
          "the planned product has no horizontal overflow",
        ).toBeLessThanOrEqual(1);
      }
      expect(
        facts.joinsOverflowX ?? 0,
        "the join grid has no horizontal overflow",
      ).toBeLessThanOrEqual(1);
      for (const join of facts.joins) {
        expect(join.cardInsideList, `${join.testId} stays inside the join grid`).toBe(true);
        expect(join.joinInsideCard, `${join.testId} join text stays inside its card`).toBe(true);
        expect(join.overflowX, `${join.testId} has no horizontal overflow`).toBeLessThanOrEqual(1);
      }
      expect(
        facts.overlaps,
        `planned pieces and join cards do not overlap: ${JSON.stringify(facts.overlaps)}`,
      ).toEqual([]);
    } finally {
      await forceExit(app);
      rmSync(root, { recursive: true, force: true });
    }
  });
}
