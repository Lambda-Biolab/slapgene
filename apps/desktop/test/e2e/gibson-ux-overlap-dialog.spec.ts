/**
 * UX-01 / UX-05 / UX-10 independent Electron oracle: the overlap dialog must
 * expose editable fixed and ranged values, keep PCR annealing Tm and overlap
 * duplex Tm as two separately labelled measurements, use the persisted 0-100
 * °C bounds, and never propose "lower the Product minimum" as a workaround.
 * SYNTHETIC fixtures only.
 *
 * Authored red-first at 51dc6c39: the modal has fixed 40 / 15-25 labels, inputs
 * with 2 and 30..80 bounds, no editable overlap-length control and a hint that
 * tells the user to lower the Product minimum.
 */
import { mkdirSync, rmSync } from "node:fs";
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
import { forceExit } from "./force-exit";

test.describe.configure({ timeout: 360_000 });

const APP_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const EVIDENCE_DIR = path.resolve(REPO_ROOT, "docs/qa/gibson-ux/2026-11-25");
const VECTOR_NAME = "GU10_SMAI_VECTOR";
const INSERT_NAME = "GU10_INSERT";
const VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret
const INSERT = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";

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
    // Keep the renderer viewport fixed when the native OS menu changes the
    // outer window's client-area height.
    BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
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

test("the primer dialog shows editable overlap values and two distinct Tm measurements", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, VECTOR_NAME, VECTOR, "circular", 1);
    await createDnaDocument(page, INSERT_NAME, INSERT, "linear", 2);
    await activateDocument(page, VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await dialog.getByTestId("assembly-tab-fragments").click();
    const insertId = await optionValue(dialog, "assembly-row-source-0", INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertId!);
    await dialog.getByTestId("assembly-row-template-0").check();
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();

    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    const hint =
      (await primerDialog.getByTestId("assembly-primer-overlap-hint").textContent()) ?? "";
    expect(hint, "the dialog must not tell the user to lower the Product minimum").not.toMatch(
      /lower (that|the) value|lower .*minimum/iu,
    );

    const fixedLength = primerDialog.getByLabel(
      /fixed.*(overlap|length)|(overlap|length).*fixed/iu,
    );
    await expect(fixedLength.first()).toBeVisible();
    const rangeMinimum = primerDialog.getByLabel(
      /minimum.*(overlap|length)|(overlap|length).*minimum/iu,
    );
    await expect(rangeMinimum.first()).toBeVisible();
    const rangeMaximum = primerDialog.getByLabel(
      /maximum.*(overlap|length)|(overlap|length).*maximum/iu,
    );
    await expect(rangeMaximum.first()).toBeVisible();

    await expect(
      primerDialog.getByLabel(/template-binding.*Tm|Tm.*template-binding/iu).first(),
    ).toBeVisible();
    await expect(primerDialog.getByLabel(/overlap.*Tm|Tm.*overlap/iu).first()).toBeVisible();

    await expect(primerDialog.getByTestId("assembly-primer-target-tm")).toHaveAttribute("min", "0");
    await expect(primerDialog.getByTestId("assembly-primer-target-tm")).toHaveAttribute(
      "max",
      "100",
    );
    // The overlap-duplex measurement keeps the science's own 30-80 °C window;
    // only the annealing target uses the persisted 0-100 bound.
    await expect(primerDialog.getByTestId("assembly-primer-overlap-tm-target")).toHaveAttribute(
      "min",
      "30",
    );
    await expect(primerDialog.getByTestId("assembly-primer-overlap-tm-target")).toHaveAttribute(
      "max",
      "80",
    );

    // Every capture names the theme it actually shows and the pinned viewport.
    const theme = await page.locator("html").getAttribute("data-theme");
    expect(theme, "the renderer must publish the frozen theme contract").toMatch(/^(light|dark)$/u);
    expect(await page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1280, 800]);
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `overlap-dialog-${String(theme)}.png`) });
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});
