/**
 * VF06E real Electron oracle: opt-in v2 shared-overlap semantics, the compact
 * approved dialog wording/controls, refusal of unsupported range mode, and a
 * real design/redesign flow through the existing workbench.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator } from "@playwright/test";

import {
  activateDocument,
  chooseRowSource,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  selectRowFeature,
  waitForScience,
} from "../fixtures/gibson-linear/harness";
import {
  INSERT_NAME,
  INSERT_SPAN,
  VECTOR_NAME,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";
import { forceExit } from "./force-exit";

test.describe.configure({ timeout: 360_000 });

function readAssemblySemantics(root: string): string | undefined {
  const parsed = JSON.parse(
    readFileSync(path.join(root, "user-data", "settings.json"), "utf8"),
  ) as {
    readonly settings?: { readonly assembly?: { readonly overlapSemantics?: string } };
  };
  return parsed.settings?.assembly?.overlapSemantics;
}

async function openPreferences(page: import("@playwright/test").Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Preferences…" }).click();
  const preferences = page.getByTestId("preferences-dialog");
  await expect(preferences).toBeVisible();
  return preferences;
}

test("v2 opt-in persists and drives the fixed shared-overlap design flow", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeTwoPartFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    const preferences = await openPreferences(page);
    const optIn = preferences.getByTestId("preference-assembly-v2-shared");
    await expect(optIn).not.toBeChecked();
    await optIn.check();
    await preferences.getByTestId("preferences-save").click();
    await expect(preferences).toHaveCount(0);
    await expect.poll(() => readAssemblySemantics(root)).toBe("v2-shared");

    await openThroughSeam(page, app, fixtures.vector, 1);
    await openThroughSeam(page, app, fixtures.insert, 2);
    await activateDocument(page, VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, INSERT_NAME);
    await selectRowFeature(
      dialog,
      0,
      WINDOW_FEATURE,
      `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
    );

    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primer = page.getByTestId("assembly-primer-dialog");
    await expect(primer).toBeVisible();
    await expect(primer.getByTestId("assembly-primer-overlap-semantics")).toContainText(
      "Shared overlap per junction",
    );
    await expect(primer.getByTestId("assembly-primer-overlap-40")).toBeChecked();
    await expect(primer.getByTestId("assembly-primer-overlap-tm")).toBeDisabled();
    await expect(
      primer.getByTestId("assembly-primer-overlap-shared-range-unsupported"),
    ).toContainText("assembly.overlap.shared-range-unsupported");
    await expect(primer.getByTestId("assembly-primer-overlap-fixed-length")).toHaveValue("40");

    const fixed = primer.getByTestId("assembly-primer-overlap-fixed-length");
    await fixed.fill("41");
    await primer.getByTestId("assembly-primer-choose").click();
    await expect(primer).toHaveCount(0, { timeout: 90_000 });

    const outcome = await waitForScience(dialog);
    expect(outcome.outcome).toBe("product");
    await dialog.getByTestId("assembly-product-inspector-tab-provenance").click();
    await expect(dialog.getByTestId("assembly-product-inspector-junction-facts")).toContainText(
      "requested shared 41 bp",
      { timeout: 90_000 },
    );

    // Reopening restores the committed shared request.
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    await expect(primer).toBeVisible();
    await expect(primer.getByTestId("assembly-primer-overlap-fixed-length")).toHaveValue("41");
    await primer.getByRole("button", { name: "Cancel" }).last().click();
    await expect(primer).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).last().click();
    await expect(dialog).toHaveCount(0);

    // A fresh v1 design (preference off) keeps per-primer wording and range availability.
    const preferencesAgain = await openPreferences(page);
    await preferencesAgain.getByTestId("preference-assembly-v2-shared").uncheck();
    await preferencesAgain.getByTestId("preferences-save").click();
    await expect(preferencesAgain).toHaveCount(0);
    await expect.poll(() => readAssemblySemantics(root)).toBe("v1-arm");

    const v1Dialog = await openGibsonAssembly(page);
    await v1Dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(v1Dialog, 0, INSERT_NAME);
    await selectRowFeature(
      v1Dialog,
      0,
      WINDOW_FEATURE,
      `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
    );
    await v1Dialog.getByTestId("assembly-tab-product").click();
    await v1Dialog.getByTestId("assembly-gibson-choose-primers").click();
    const v1Primer = page.getByTestId("assembly-primer-dialog");
    await expect(v1Primer).toBeVisible();
    await expect(v1Primer.getByTestId("assembly-primer-overlap-semantics")).toContainText(
      "Homology addition per primer",
    );
    await expect(v1Primer.getByTestId("assembly-primer-overlap-tm")).toBeEnabled();
    await v1Primer.getByTestId("assembly-primer-overlap-40").check();
    await v1Primer.getByTestId("assembly-primer-choose").click();
    await expect(v1Primer).toHaveCount(0, { timeout: 90_000 });
    const v1Outcome = await waitForScience(v1Dialog);
    expect(v1Outcome.outcome).toBe("product");
  } finally {
    await forceExit(app);
  }
});
