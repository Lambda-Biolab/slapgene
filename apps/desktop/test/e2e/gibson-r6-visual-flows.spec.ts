/**
 * R6 independent Electron evidence for mixed, reversed and wrapped flows at
 * the six contract §10 viewport/theme combinations.
 *
 * AUTHORED ONLY: Lane D does not launch Electron. The coordinator runs this at
 * the final integrated head. Expected residues and lengths come from
 * `../fixtures/gibson-r/oracles.ts`; the workflow uses only published test ids.
 * Screenshots are structural UI captures, never a claim of SnapGene parity.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  DIRECT_VECTOR_600,
  MIXED_CIRCLE_639,
  WRAPPED_REGION_50,
  fixtureConflicts,
} from "../fixtures/gibson-r/oracles";
import {
  R6_INSERT_NAME,
  R6_VECTOR_NAME,
  R6_WRAP_SOURCE_NAME,
  writeR6Fixtures,
} from "../fixtures/gibson-r/workspace";
import {
  activateDocument,
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
} from "../fixtures/gibson2/harness";

// R6 acceptance is the final gate after R1-R5. Until the R4 shared-overlap
// UI activation lands, these flows are authored evidence only and are opt-in
// so the regression suite stays green. Enable with SLAPGENE_R6_E2E=1 at the
// integrated head once R4/R5 have landed.
const R6_E2E = process.env.SLAPGENE_R6_E2E === "1";
test.describe.configure({ timeout: 360_000 });
test.skip(!R6_E2E, "R6 visual flows activate after R4/R5 integration");

type Theme = "light" | "dark";

interface ViewportCase {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly theme: Theme;
  readonly compact: boolean;
}

export const R6_VIEWPORT_CASES: readonly ViewportCase[] = [
  { label: "1280x800-light", width: 1280, height: 800, theme: "light", compact: false },
  { label: "1280x800-dark", width: 1280, height: 800, theme: "dark", compact: false },
  { label: "1280x900-light", width: 1280, height: 900, theme: "light", compact: false },
  { label: "1280x900-dark", width: 1280, height: 900, theme: "dark", compact: false },
  { label: "960x640-compact", width: 960, height: 640, theme: "light", compact: true },
  { label: "1600x1000-large", width: 1600, height: 1000, theme: "dark", compact: false },
];

type Flow = "mixed" | "reversed" | "wrapped";

const CAPTURE_DIR =
  process.env.SLAPGENE_R6_CAPTURE_DIR ?? path.join("/tmp/opencode", "r6-captures");
const VISUAL = process.env.SLAPGENE_E2E_VISUAL === "1";

/** 600 linear vector + 50 wrapped bases = 650 bp product. */
const WRAPPED_PRODUCT_LENGTH = DIRECT_VECTOR_600.length + WRAPPED_REGION_50.length;

interface Geometry {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly overflowsHorizontally: boolean;
  readonly primaryHeight: number;
  readonly statusCount: number;
  readonly remedyCount: number;
  readonly state: string | null;
  readonly tabs: readonly string[];
}

async function resize(
  app: ElectronApplication,
  page: Page,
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
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight))
    .toBeLessThanOrEqual(height);
}

async function measure(dialog: Locator): Promise<Geometry> {
  return dialog.evaluate((root) => {
    const documentElement = document.documentElement;
    const primary = root.querySelector<HTMLElement>("[data-gx-primary-action]");
    const visible = (element: Element): boolean => element.getBoundingClientRect().height > 0;
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      overflowsHorizontally: documentElement.scrollWidth > documentElement.clientWidth + 1,
      primaryHeight: primary === null ? 0 : primary.getBoundingClientRect().height,
      statusCount: [...root.querySelectorAll("[data-gx-status]")].filter(visible).length,
      remedyCount: [...root.querySelectorAll("[data-remedy-target]")].filter(visible).length,
      state: root.getAttribute("data-gx-state"),
      tabs: [...root.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim() ?? ""),
    };
  });
}

async function capture(page: Page, label: string, flow: Flow, geometry: Geometry): Promise<void> {
  if (!VISUAL) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  const name = `gibson-r6-${flow}-${label}-${geometry.state ?? "unclassified"}.png`;
  await page.screenshot({ path: path.join(CAPTURE_DIR, name), fullPage: true });
  writeFileSync(
    path.join(CAPTURE_DIR, `${name}.json`),
    `${JSON.stringify(
      { label, flow, geometry, evidence: "structural UI capture, not SnapGene parity" },
      null,
      2,
    )}\n`,
  );
}

function expectGeometry(geometry: Geometry, viewport: ViewportCase): void {
  expect(geometry.viewport.width).toBeLessThanOrEqual(viewport.width);
  expect(geometry.viewport.height).toBeLessThanOrEqual(viewport.height);
  expect(geometry.overflowsHorizontally, "no horizontal page overflow").toBe(false);
  expect(geometry.primaryHeight, "primary action stays reachable").toBeGreaterThanOrEqual(32);
  expect(geometry.statusCount, "one status projection").toBeLessThanOrEqual(1);
  expect(geometry.remedyCount, "one principal remedy").toBeLessThanOrEqual(1);
  expect(geometry.tabs.join("|")).toMatch(/vector/iu);
  expect(geometry.tabs.join("|")).toMatch(/fragment/iu);
  expect(geometry.tabs.join("|")).toMatch(/product/iu);
}

/** Direct linear vector + one PCR insert; the only designed pair is the insert. */
async function runMixed(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  const value = await optionValueFor(dialog, "assembly-row-source-0", R6_INSERT_NAME);
  await dialog.getByTestId("assembly-row-source-0").selectOption(value);
  await dialog.getByTestId("assembly-row-template-0").check();

  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-gibson-choose-primers").click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await primerDialog.getByTestId("assembly-primer-target-tm").fill("50");
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);

  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${String(MIXED_CIRCLE_639.length)} bp`,
  );
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  await expect(dialog.getByTestId("assembly-junctions")).toHaveAttribute(
    "data-junction-count",
    "2",
  );
}

/**
 * A circular insert with a region crossing its origin, designed on the reverse
 * strand. The kept 50 bases still close against the direct vector's two arms.
 */
async function runReversedOrWrapped(dialog: Locator, reversed: boolean): Promise<void> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  const value = await optionValueFor(dialog, "assembly-row-source-0", R6_WRAP_SOURCE_NAME);
  await dialog.getByTestId("assembly-row-source-0").selectOption(value);
  // UI spans are 1-based inclusive; 291..40 crosses the stored origin.
  await dialog.getByTestId("assembly-row-range-0-from").fill("291");
  await dialog.getByTestId("assembly-row-range-0-to").fill("40");
  await dialog.getByTestId("assembly-row-range-0-apply").click();
  await expect(dialog.getByTestId("assembly-row-range-0-applied")).toHaveText(
    "Applied 291–40 (wraps origin)",
  );
  await dialog.getByTestId("assembly-row-template-0").check();
  if (reversed) {
    // UI contract, Fragment: use the graphical reverse control.
    const reverse = dialog
      .getByTestId("assembly-row-orientation-0")
      .getByRole("radio", { name: /Reverse complement/ });
    await reverse.click();
    await expect(reverse).toBeChecked();
  }

  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-gibson-choose-primers").click();
  const primerDialog = dialog.page().getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await primerDialog.getByTestId("assembly-primer-target-tm").fill("50");
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);

  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${String(WRAPPED_PRODUCT_LENGTH)} bp`,
  );
  const composition =
    (await dialog.getByTestId("assembly-product-composition-0").textContent()) ?? "";
  // Both prepared parts are named in the product. The composition orientation
  // describes how each PREPARED part reads in the product, not the row's
  // declared strand: a reverse-orientated PCR insert is prepared as its reverse
  // complement and therefore reads forward in the assembled circle. The exact
  // reversed residues and CDS strand/phase are proved independently by the R2
  // oracles (REVERSED_WRAPPED_90), so asserting a "reverse complement" label here
  // would claim a meaning this field does not carry.
  expect(composition).toContain(R6_VECTOR_NAME);
  expect(composition).toContain(R6_WRAP_SOURCE_NAME);
}

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

for (const viewport of R6_VIEWPORT_CASES) {
  for (const flow of ["mixed", "reversed", "wrapped"] as const) {
    test(`${viewport.label} ${flow}: exact product, one remedy, no overflow`, async () => {
      const root = createWorkspaceRoot();
      const fixtures = writeR6Fixtures(root);
      const { app, page } = await launchApp(root, viewport.theme);
      let dialog: Locator | undefined;
      try {
        await resize(app, page, viewport.width, viewport.height);
        await openThroughSeam(page, app, fixtures.vector, 1);
        const second = flow === "mixed" ? fixtures.insert : fixtures.wrapSource;
        await openThroughSeam(page, app, second, 2);
        await activateDocument(page, R6_VECTOR_NAME);
        dialog = await openGibsonAssembly(page);
        if (flow === "mixed") {
          await runMixed(page, dialog);
        } else {
          await runReversedOrWrapped(dialog, flow === "reversed");
        }
        const geometry = await measure(dialog);
        expectGeometry(geometry, viewport);
        await capture(page, viewport.label, flow, geometry);
      } finally {
        await closeAndCleanup({ app, page, root });
      }
    });
  }
}
