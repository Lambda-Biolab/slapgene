/**
 * GX12 Electron interaction acceptance: atomic range editing and the primer
 * dialog transaction (contract §5-6 and §9 rows 9 and 10).
 *
 * AUTHORING ONLY; coordinator I schedules the exclusive Electron run. The
 * numeric expectations are fixed by `../fixtures/gibson-gx/oracles.ts`; this
 * spec never calls a production planner to obtain them.
 */
import { expect, test, type Locator } from "@playwright/test";

import {
  SINGLE_INSERT_A_NAME,
  SINGLE_VECTOR_NAME,
  fixtureConflicts as singleInsertFixtureConflicts,
  writeSingleInsertFixtures,
} from "../fixtures/gibson2/fixtures";
import {
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
} from "../fixtures/gibson2/harness";
import {
  END_ARM,
  PREPARED_INSERT_119,
  START_ARM,
  fixtureConflicts as gxFixtureConflicts,
} from "../fixtures/gibson-gx/oracles";

test.describe.configure({ timeout: 360_000 });

test.beforeAll(() => {
  expect(gxFixtureConflicts()).toEqual([]);
  expect(singleInsertFixtureConflicts()).toEqual([]);
  expect(END_ARM).toHaveLength(40);
  expect(START_ARM).toHaveLength(40);
  expect(PREPARED_INSERT_119).toHaveLength(119);
});

/** Drive the real wizard inputs: a source and an explicit PCR template row. */
async function configureSingleInsert(dialog: import("@playwright/test").Locator): Promise<void> {
  const choose = async (
    select: import("@playwright/test").Locator,
    name: string,
  ): Promise<void> => {
    const option = select.locator("option").filter({ hasText: name }).first();
    const value = await option.getAttribute("value");
    if (value === null) throw new Error(`no source option named ${name}`);
    await select.selectOption(value);
  };
  await dialog.getByTestId("assembly-tab-vector").click();
  await choose(dialog.getByTestId("assembly-vector-source"), SINGLE_VECTOR_NAME);
  await dialog.getByTestId("assembly-tab-fragments").click();
  await choose(dialog.getByTestId("assembly-row-source-0"), SINGLE_INSERT_A_NAME);
  await dialog.getByRole("radio", { name: "Use as a template for PCR" }).check();
}

/** Read the one applied-range readout the wizard publishes. */
async function appliedRange(editor: Locator): Promise<string> {
  return (await editor.getAttribute("data-applied")) ?? "";
}

test("a two-field range is one atomic draft: Tab and Cancel keep the applied range", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, fixtures.vector, 1);
    await openThroughSeam(page, app, fixtures.insertA, 2);
    await expect(
      page.getByTestId("document-tab").filter({ hasText: SINGLE_VECTOR_NAME }),
    ).toHaveCount(1);
    await expect(
      page.getByTestId("document-tab").filter({ hasText: SINGLE_INSERT_A_NAME }),
    ).toHaveCount(1);
    const dialog = await openGibsonAssembly(page);
    await configureSingleInsert(dialog);
    const editor = dialog.getByTestId("assembly-row-range-0");
    await expect(editor).toBeVisible();

    const before = await appliedRange(editor);
    const from = editor.getByTestId("assembly-row-range-0-from");
    const to = editor.getByTestId("assembly-row-range-0-to");
    const originalFrom = await from.inputValue();
    const originalTo = await to.inputValue();

    // A partial draft: only the first endpoint changed. Tab moves focus but
    // must not publish it; contract §5 forbids a half-commit on blur.
    await from.fill(String(Number(originalFrom) + 2));
    await page.keyboard.press("Tab");
    expect(await appliedRange(editor), "Tab must not publish a one-field draft").toBe(before);

    // Escape restores both draft endpoints; the prior applied range survives.
    await from.fill(String(Number(originalFrom) + 3));
    await page.keyboard.press("Escape");
    expect(await appliedRange(editor)).toBe(before);
    expect(await from.inputValue()).toBe(originalFrom);
    expect(await to.inputValue()).toBe(originalTo);

    // Apply publishes both endpoints together, once.
    await from.fill(String(Number(originalFrom) + 4));
    await to.fill(String(Number(originalTo) + 6));
    await editor.getByTestId("assembly-row-range-0-apply").click();
    expect(await appliedRange(editor)).not.toBe(before);
    expect(await from.inputValue()).toBe(String(Number(originalFrom) + 4));
    expect(await to.inputValue()).toBe(String(Number(originalTo) + 6));
    await expect(page.getByTestId("status-message")).not.toContainText("Applied No range applied");
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("primer dialog keeps per-mode drafts, Cancel publishes nothing, labels stay distinct", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, fixtures.vector, 1);
    await openThroughSeam(page, app, fixtures.insertA, 2);
    await expect(
      page.getByTestId("document-tab").filter({ hasText: SINGLE_VECTOR_NAME }),
    ).toHaveCount(1);
    await expect(
      page.getByTestId("document-tab").filter({ hasText: SINGLE_INSERT_A_NAME }),
    ).toHaveCount(1);
    const dialog = await openGibsonAssembly(page);
    await configureSingleInsert(dialog);
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primer = page.getByTestId("assembly-primer-dialog");
    await expect(primer).toBeVisible();

    // Only required PCR templates may be listed; a direct neighbour is a
    // homology source and never an amplified row (contract §6.2).
    const templates = await primer.getByTestId("assembly-primer-templates").textContent();
    expect(templates).toMatch(/required PCR templates/u);
    expect(templates).toMatch(/never amplified/u);

    // Fixed and ranged modes retain their own entered values across reopen.
    await primer.getByTestId("assembly-primer-overlap-40").check();
    await primer.getByTestId("assembly-primer-overlap-fixed-length").fill("40");
    await primer.getByTestId("assembly-primer-target-tm").fill("60");
    await primer.getByTestId("assembly-primer-choose").click();
    await expect(primer).toHaveCount(0);

    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    await expect(primer).toBeVisible();
    await expect(primer.getByTestId("assembly-primer-overlap-fixed-length")).toHaveValue("40");

    await primer.getByTestId("assembly-primer-overlap-tm").check();
    await primer.getByTestId("assembly-primer-overlap-range-min").fill("15");
    await primer.getByTestId("assembly-primer-overlap-range-max").fill("25");
    await primer.getByTestId("assembly-primer-overlap-tm-target").fill("50");
    await primer.getByRole("button", { name: "Cancel" }).last().click();
    await expect(primer).toHaveCount(0);

    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    await expect(primer).toBeVisible();
    await expect(primer.getByTestId("assembly-primer-overlap-range-min")).toHaveValue("15");

    // Requested arm and achieved shared junction are different numbers; the
    // dialog may not present a 40 bp per-primer arm as a 40 bp shared junction.
    const labels = (await primer.textContent()) ?? "";
    expect(labels).toMatch(/binding|anneal/u);
    expect(labels).not.toMatch(/40\s*bp shared/u);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
