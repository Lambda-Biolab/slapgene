/**
 * Mission scenario captures (A–G), paired light and dark at both window sizes.
 *
 * Each capture is taken from the same journey that proves the scenario, so a
 * screenshot is context for the report, never the proof: the assertions in
 * `gibson-remediation.spec.ts`, the assembly specs and the unit suites are the
 * evidence, and this file only records what the decisive surface looked like.
 *
 * The scenario list is a reconstruction from the mission's completion gates (see
 * `.opencode/work/rewrite-r4/gibson-remediation.phase0.md`), not the mission's
 * own wording.
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { createWorkspaceRoot, launchApp, openFileThroughSeam } from "./gibson-remediation-e2e";
import {
  FEATURES,
  PLASMID_LENGTH,
  RELAY_VECTOR_NAME,
  relayInsertResidues,
  relayVectorResidues,
  writePlasmid,
} from "./gibson-remediation-fixture";
import {
  activateDocument,
  clickWorkspaceFeature,
  clickWorkspaceLinear,
  createDnaDocument,
  designVectorPrimers,
  openGibsonAssembly,
} from "./gibson-remediation-e2e";
import { setPreference } from "./theme-qa-harness";
import { forceExit } from "./force-exit";

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const SIZE = process.env.SLAPGENE_E2E_WINDOW_SIZE ?? "minimum";
const EVIDENCE = path.resolve(REPO_ROOT, ".opencode/work/rewrite-r4/scenarios", SIZE);

/** The value of the source option whose label starts with `name`. */
async function sourceValue(dialog: Locator, testId: string, name: string): Promise<string> {
  const value = await dialog.getByTestId(testId).evaluate((element, wanted) => {
    const select = element as HTMLSelectElement;
    return [...select.options].find((option) => option.text.startsWith(wanted))?.value ?? null;
  }, name);
  if (value === null) throw new Error(`${testId} has no option starting with ${name}`);
  return value;
}

/**
 * Capture the whole window. A clipped capture of a quadrant is unreliable here:
 * the dialog body scrolls, so a quadrant's page-space box can extend past the
 * viewport and the clipped image lands on its neighbours. The full window always
 * shows the surface and its caption, which is what the report quotes.
 */
async function capture(page: Page, name: string): Promise<void> {
  mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE, name) });
}

for (const theme of ["light", "dark"] as const) {
  test(`captures the scenario surfaces in the ${theme} theme`, async () => {
    const root = createWorkspaceRoot();
    const fixture = writePlasmid(path.join(root, "fixtures"));
    const { app, page } = await launchApp(root);
    try {
      await openFileThroughSeam(page, app, fixture, 1);
      await setPreference(page, app, theme);

      // Scenario A: a range gesture is a replacement, a caret an insertion.
      const dialog = await openGibsonAssembly(page);
      await clickWorkspaceFeature(dialog, FEATURES[0].label);
      await expect(dialog.getByTestId("assembly-vector-facts")).toContainText(
        "6,646 bp · linear · forward · replace the selected region",
      );
      await capture(page, `${theme}-A-vector-intent.png`);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);

      // Scenario B: the vector-PCR pair names the declared junction.
      const pcr = await openGibsonAssembly(page);
      await pcr.getByTestId("assembly-gibson-linearization-pcr").click();
      await clickWorkspaceLinear(page, pcr, 5010, PLASMID_LENGTH);
      await designVectorPrimers(pcr);
      await expect(pcr.getByTestId("assembly-gibson-vector-primers")).toBeVisible();
      await capture(page, `${theme}-B-vector-primers.png`);
      await page.keyboard.press("Escape");
      await expect(pcr).toHaveCount(0);

      // Scenario D/F: one designed insert produces the product the preview
      // describes; changing its source clears the pair and the product.
      await createDnaDocument(page, RELAY_VECTOR_NAME, relayVectorResidues(), "circular", 2);
      await createDnaDocument(page, "RELAY_A", relayInsertResidues(0), "linear", 3);
      await createDnaDocument(page, "RELAY_B", relayInsertResidues(1), "linear", 4);
      await activateDocument(page, RELAY_VECTOR_NAME);
      const relay = await openGibsonAssembly(page);
      await relay.getByTestId("assembly-tab-fragments").click();
      await relay.getByTestId("assembly-add-document").click();
      await relay
        .getByTestId("assembly-row-source-0")
        .selectOption(await sourceValue(relay, "assembly-row-source-0", "RELAY_A"));
      await relay.getByTestId("assembly-row-template-0").check();
      await relay.getByTestId("assembly-tab-product").click();
      await relay.getByTestId("assembly-gibson-choose-primers").click();
      const primerDialog = page.getByTestId("assembly-primer-dialog");
      await primerDialog.getByTestId("assembly-primer-overlap-40").check();
      await primerDialog.getByTestId("assembly-primer-choose").click();
      await expect(primerDialog).toHaveCount(0);
      await expect(relay.getByTestId("assembly-products-summary")).toContainText("1 product");
      await capture(page, `${theme}-F-product-preview.png`);

      await relay.getByTestId("assembly-tab-fragments").click();
      await relay
        .getByTestId("assembly-row-source-0")
        .selectOption(await sourceValue(relay, "assembly-row-source-0", "RELAY_B"));
      await expect(relay.getByTestId("assembly-row-primers-missing-0")).toBeVisible();
      await capture(page, `${theme}-D-invalidation.png`);
      await page.keyboard.press("Escape");
      await expect(relay).toHaveCount(0);
    } finally {
      await forceExit(app);
      rmSync(root, { recursive: true, force: true });
    }
  });
}
