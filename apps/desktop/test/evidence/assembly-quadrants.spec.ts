/**
 * Evidence capture: the G10 Gibson wizard's four-quadrant workspace.
 *
 * Opt-in evidence suite (`npm run evidence:capture` / the evidence config). It
 * drives the real Electron renderer at the two sizes the packet names, creates
 * the Gibson fixtures through the real New command, designs the overlapping
 * pair through the real science operation, and writes four PNGs plus a geometry
 * JSON: the quadrant rectangles and the map size at each viewport. The Product
 * tab's answer is the wizard's own reactive computation (the manual Run command
 * was removed in #874), so the capture waits on the published ready product,
 * never on a command that no longer exists. It asserts no visual parity; the
 * result doc grades the layout and keeps parity `partial` until PR B/C.
 *
 * Outputs go to `SLAPGENE_G10_CAPTURE_DIR` (default `.opencode/work/rewrite-r4`)
 * so the run never depends on the committed evidence manifest.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const APP_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const OUTPUT_DIR =
  process.env.SLAPGENE_G10_CAPTURE_DIR ?? path.resolve(REPO_ROOT, ".opencode/work/rewrite-r4");
const BUILD_ID = "g10-assembly-capture";

/** The assembly E2E's Gibson fixture: one SmaI site (cut 63) and a 60 bp insert. */
const GIBSON_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret (DNA fixture, 20 bp repeats trip the AWS heuristic)
const GIBSON_FRAGMENT = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";
const GIBSON_VECTOR_NAME = "GIBSON_VEC";
const GIBSON_FRAGMENT_NAME = "GIBSON_INS";

const SIZES = [
  { width: 1280, height: 800, label: "1280x800" },
  { width: 960, height: 640, label: "960x640" },
] as const;

interface QuadrantRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface GeometryRecord {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly size: string;
  readonly tab: string;
  readonly layout: string;
  readonly dialog: QuadrantRect | null;
  readonly quadrants: Readonly<Record<string, QuadrantRect | null>>;
  readonly workspaceCanvas: QuadrantRect | null;
}

function createWorkspaceRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-g10-capture-"));
}

async function launch(
  root: string,
  size: { readonly width: number; readonly height: number },
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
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
  await app.evaluate(({ BrowserWindow }, next) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
    window?.setSize(next.width, next.height);
  }, size);
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(size.width);
  return { app, page };
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp | string): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item })
    .click();
}

async function createDnaDocument(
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

async function optionValueFor(dialog: Locator, testId: string, text: string): Promise<string> {
  const select = dialog.getByTestId(testId);
  const value = await select.locator("option", { hasText: text }).first().getAttribute("value");
  if (value === null) throw new Error(`${testId} has no option named ${text}`);
  return value;
}

async function openAssembly(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const entry = menu.getByRole("menuitem", { name: "Gibson Assembly®", exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  await page
    .getByRole("menu", { name: "Gibson Assembly®" })
    .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
    .click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function rectOf(page: Page, selector: string): Promise<QuadrantRect | null> {
  return page.evaluate((target) => {
    const element = document.querySelector(target);
    if (element === null) return null;
    const box = element.getBoundingClientRect();
    return {
      x: Math.round(box.x * 10) / 10,
      y: Math.round(box.y * 10) / 10,
      width: Math.round(box.width * 10) / 10,
      height: Math.round(box.height * 10) / 10,
    };
  }, selector);
}

async function recordGeometry(page: Page, size: string, tab: string): Promise<GeometryRecord> {
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const cell = (quadrant: string): Promise<QuadrantRect | null> =>
    rectOf(page, `[data-testid="assembly-quad-${tab}-${quadrant}"]`);
  const quadrants = {
    dna: await cell("dna"),
    config: await cell("config"),
    schematic: await cell("schematic"),
    validation: await cell("validation"),
  };
  // The Vector and Fragments tabs draw their workspace in a SelectableWorkspace;
  // the Product tab has no workspace at all, its map is the inspector's preview
  // canvas (the surface the GP8 acceptance spec reads).
  const canvasTestId =
    tab === "product"
      ? "assembly-product-preview-canvas"
      : `assembly-${tab === "fragments" ? "fragment" : tab}-workspace-canvas`;
  const workspaceCanvas = await rectOf(page, `[data-testid="${canvasTestId}"]`);
  const dialogRect = await rectOf(page, '[data-testid="assembly-dialog"]');
  // Every measure this record promises must be a visible surface: a silent
  // null would grade an absent cell as if it had been captured.
  const measures: Readonly<Record<string, QuadrantRect | null>> = {
    ...quadrants,
    workspaceCanvas,
    dialog: dialogRect,
  };
  for (const [name, rect] of Object.entries(measures)) {
    expect(rect, `${tab} tab at ${size}: the ${name} measure is not visible`).not.toBeNull();
  }
  return {
    viewport,
    size,
    tab,
    layout: viewport.width >= 1100 ? "two-by-two" : "stacked",
    dialog: dialogRect,
    quadrants,
    workspaceCanvas,
  };
}

test("captures the four-quadrant Gibson wizard at 1280x800 and 960x640", async () => {
  test.setTimeout(300_000);
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const geometry: GeometryRecord[] = [];

  for (const size of SIZES) {
    const root = createWorkspaceRoot();
    const { app, page } = await launch(root, size);
    try {
      await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
      await createDnaDocument(page, GIBSON_FRAGMENT_NAME, GIBSON_FRAGMENT, "linear", 2);
      await page.getByTestId("document-tab").filter({ hasText: GIBSON_VECTOR_NAME }).click();

      const dialog = await openAssembly(page);
      await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
      await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:63");

      await dialog.screenshot({
        path: path.join(OUTPUT_DIR, `g10-gibson-vector-${size.label}.png`),
      });
      geometry.push(await recordGeometry(page, size.label, "vector"));

      await dialog.getByTestId("assembly-tab-fragments").click();
      await dialog.getByTestId("assembly-add-document").click();
      const insertValue = await optionValueFor(
        dialog,
        "assembly-row-source-0",
        GIBSON_FRAGMENT_NAME,
      );
      await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
      await dialog.getByTestId("assembly-row-template-0").check();

      await dialog.getByTestId("assembly-tab-product").click();
      await dialog.getByTestId("assembly-gibson-choose-primers").click();
      const primerDialog = page.getByTestId("assembly-primer-dialog");
      await expect(primerDialog).toBeVisible();
      await primerDialog.getByTestId("assembly-primer-overlap-40").check();
      await primerDialog.getByTestId("assembly-primer-choose").click();
      await expect(primerDialog).toHaveCount(0);

      await dialog.getByTestId("assembly-tab-fragments").click();
      await expect(dialog.getByTestId("assembly-row-primers-0")).toBeVisible();
      await dialog.screenshot({
        path: path.join(OUTPUT_DIR, `g10-gibson-fragment-${size.label}.png`),
      });
      geometry.push(await recordGeometry(page, size.label, "fragments"));

      await dialog.getByTestId("assembly-tab-product").click();
      // The wizard computes the plan's product by itself once the plan is
      // complete; the manual Run command this capture once clicked was removed
      // in #874. Wait on the published ready product instead, with the same
      // 90 s science budget the acceptance harness's waitForScience uses.
      await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product", {
        timeout: 90_000,
      });
      // Product contract: a sole candidate is selected without a radio.
      await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
        "data-selected",
        "true",
      );
      await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
      await expect(dialog.getByTestId("assembly-junctions")).toBeVisible();
      await dialog.screenshot({
        path: path.join(OUTPUT_DIR, `g10-gibson-product-${size.label}.png`),
      });
      geometry.push(await recordGeometry(page, size.label, "product"));

      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    } finally {
      await app.close();
      rmSync(root, { recursive: true, force: true });
    }
  }

  writeFileSync(
    path.join(OUTPUT_DIR, "g10-gibson-quadrants.json"),
    `${JSON.stringify(geometry, null, 2)}\n`,
    "utf8",
  );
});
