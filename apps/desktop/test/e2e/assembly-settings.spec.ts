/**
 * GP13-1 E2E: persisted assembly defaults and keep-open after Assemble.
 *
 * The real Electron renderer writes the real main-process settings file. One
 * journey proves the contract the unit tests cannot: a changed default survives
 * a relaunch and takes effect in the wizard, and a successful Assemble with
 * keep-open leaves the dialog open without allowing the same product twice.
 *
 * The assembly itself is the compact direct-fragment journey from the Gibson
 * parity lane: a linear vector and a direct insert with 40-base terminal
 * overlaps, so no primer design is needed and the product is deterministic.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

import { directScenario } from "../fixtures/gibson-parity/experiment";
import { writeParityFixtures } from "../fixtures/gibson-parity/workspace";
import {
  activateDocument,
  createWorkspaceRoot,
  launchParityApp,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
} from "./gibson-parity-e2e";
import { forceExit } from "./force-exit";

const DIRECT_VECTOR_NAME = "DIRECT_VEC_synth";
const DIRECT_INSERT_NAME = "DIRECT_INS_synth";
const PRODUCT_NAME = `Gibson Assembly of ${DIRECT_VECTOR_NAME} + ${DIRECT_INSERT_NAME}`;

/** The one settings group this spec asserts; it has no other writer. */
interface AssemblySettingsFile {
  readonly assembly: {
    readonly targetTmCelsius: number;
    readonly overlapTmTarget: number;
    readonly overlapMode: string;
    readonly phosphorylate5Prime: boolean;
    readonly keepOpenAfterAssemble: boolean;
  };
}

function settingsPath(root: string): string {
  return path.join(root, "user-data", "settings.json");
}

function readAssemblySettings(root: string): AssemblySettingsFile["assembly"] {
  const parsed = JSON.parse(readFileSync(settingsPath(root), "utf8")) as {
    readonly settings: AssemblySettingsFile;
  };
  return parsed.settings.assembly;
}

test("persists keep-open across a relaunch, keeps the dialog open and blocks a duplicate Assemble", async () => {
  const root = createWorkspaceRoot();
  const fixture = writeParityFixtures(root);
  const scenario = directScenario();

  let session = await launchParityApp(root);
  try {
    const page = session.page;
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await page.getByRole("menuitem", { name: "Preferences…" }).click();
    const preferences = page.getByTestId("preferences-dialog");
    await expect(preferences).toBeVisible();
    const keepOpen = preferences.getByTestId("preference-assembly-keep-open");
    await expect(keepOpen).not.toBeChecked();
    await keepOpen.check();
    await preferences.getByTestId("preferences-save").click();
    await expect(preferences).toHaveCount(0);

    // The save wrote the whole narrowed group with the documented parameters.
    await expect.poll(() => existsSync(settingsPath(root))).toBe(true);
    expect(readAssemblySettings(root)).toEqual({
      targetTmCelsius: 60,
      overlapTmTarget: 50,
      overlapMode: "tm",
      phosphorylate5Prime: false,
      keepOpenAfterAssemble: true,
      // GU1: the editable overlap request is additive and written explicitly.
      fixedOverlapLength: 40,
      overlapLengthMin: 15,
      overlapLengthMax: 25,
      overlapLengthTarget: 20,
    });
  } finally {
    await forceExit(session.app);
  }

  session = await launchParityApp(root);
  const { app, page } = session;
  try {
    await openThroughSeam(page, app, fixture.directVector, 1);
    await openThroughSeam(page, app, fixture.directInsert, 2);
    await activateDocument(page, DIRECT_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);

    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", DIRECT_INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await expect(dialog.getByTestId("assembly-row-direct-0")).toBeChecked();

    // The closing-junction intent is the Vector step's compact control, never a
    // stored setting: a fresh dialog after the relaunch still starts circular.
    await dialog.getByTestId("assembly-tab-vector").click();
    await expect(dialog.getByTestId("assembly-intent-topology-circular")).toHaveAttribute(
      "data-checked",
      "true",
    );
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${scenario.product.length.toLocaleString("en-US")} bp`,
    );
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    // The keep-open choice from the first launch survived: the dialog stays.
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");

    // The same plan must not create a second copy of the product.
    const create = dialog.getByTestId("assembly-product-create");
    await expect(create).toBeDisabled();
    await expect(dialog.getByTestId("assembly-assemble-reason-code")).toHaveText(
      "assembly.wizard.product-created",
    );

    // A changed plan re-enables Assemble by itself: the overlap is a request
    // parameter, so the old answer and the spent signature no longer apply.
    await dialog.getByTestId("assembly-overlap").fill("25");
    await expect(dialog.getByTestId("assembly-assemble-reason-code")).not.toHaveText(
      "assembly.wizard.product-created",
    );
    await expect(create).toBeEnabled();
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});
