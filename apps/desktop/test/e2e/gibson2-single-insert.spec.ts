/**
 * Independent acceptance E2E: the one-insert wizard must open with exactly one
 * editable insert slot and keep it while the source is chosen, replaced,
 * re-picked from Recent, or pasted.
 *
 * This spec exercises the acceptance review's P1 finding directly. At the
 * reviewed base (`9ecb11bf`) the dialog opens with no row and appends one row
 * per source gesture, so the assertions marked "expected-to-flip" fail and the
 * failure messages carry the observed row count. They are written as the
 * contract, not as the current behaviour, so they turn green when the
 * single-slot source contract lands; no expectation here should be relaxed.
 */
import { expect, test, type Locator } from "@playwright/test";

import {
  SINGLE_INSERT_A_NAME,
  SINGLE_INSERT_B_NAME,
  SINGLE_PASTE_RESIDUES,
  SINGLE_VECTOR_NAME,
  fixtureConflicts,
  writeSingleInsertFixtures,
} from "../fixtures/gibson2/fixtures";
import {
  activateDocument,
  closeAndCleanup,
  createWorkspaceRoot,
  fragmentTabLabel,
  insertRowCount,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  setNextOpenPath,
} from "../fixtures/gibson2/harness";

test.describe.configure({ timeout: 180_000 });

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

interface SlotObservation {
  readonly stage: string;
  readonly rows: number;
  readonly slots: number;
  readonly emptyHint: number;
  readonly tab: string;
  readonly source: string;
}

/**
 * The currently selected source option's visible name, or the empty string.
 *
 * The empty option is the select's placeholder ("No document"), so its visible
 * text is not a source; the value is the authority for "nothing chosen yet".
 */
async function selectedSourceText(dialog: Locator): Promise<string> {
  return dialog.evaluate((element) => {
    const select = element.querySelector<HTMLSelectElement>(
      '[data-testid="assembly-row-source-0"]',
    );
    if (!(select instanceof HTMLSelectElement)) return "";
    const option = select.options.item(select.selectedIndex);
    const text = option?.textContent?.trim() ?? "";
    return text === "No document" ? "" : text;
  });
}

/** The one-slot contract, asserted at every source gesture. */
async function observeSlot(dialog: Locator, stage: string): Promise<SlotObservation> {
  const observation: SlotObservation = {
    stage,
    rows: await insertRowCount(dialog),
    slots: await dialog.getByTestId("assembly-insert-slot").count(),
    emptyHint: await dialog.getByTestId("assembly-fragments-empty").count(),
    tab: await fragmentTabLabel(dialog),
    source: await selectedSourceText(dialog),
  };
  test.info().annotations.push({
    type: "slot-observation",
    description: JSON.stringify(observation),
  });
  expect
    .soft(
      observation.rows,
      `${stage}: the one-insert flow must keep exactly one insert row; observed ${String(
        observation.rows,
      )} (${JSON.stringify(observation)})`,
    )
    .toBe(1);
  expect
    .soft(
      observation.slots,
      `${stage}: the single insert slot must be the one visible row editor; observed ${String(
        observation.slots,
      )} slots (${JSON.stringify(observation)})`,
    )
    .toBe(1);
  expect
    .soft(
      observation.emptyHint,
      `${stage}: an empty "No fragments yet" hint must not replace the editable slot; observed ${String(
        observation.emptyHint,
      )} hints (${JSON.stringify(observation)})`,
    )
    .toBe(0);
  // The singular label is the flow's identity, not a consequence of the row
  // count: it must stay "Fragment" even while the slot is empty.
  expect(observation.tab, `${stage}: the step must stay singular "Fragment"`).toBe("Fragment");
  return observation;
}

/** Wait until the browse/recent gesture has painted either replacement or append. */
async function waitForSourcePaint(dialog: Locator, name: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const rows = await insertRowCount(dialog);
        if (rows > 1) return true;
        return (await selectedSourceText(dialog)).includes(name);
      },
      { timeout: 15_000 },
    )
    .toBe(true);
}

/** Wait until row 0's selected source is the named document. */
async function waitForSelectedSource(dialog: Locator, name: string): Promise<void> {
  await expect
    .poll(async () => (await selectedSourceText(dialog)).includes(name), { timeout: 15_000 })
    .toBe(true);
}

test("the one-insert wizard opens one editable slot and every source gesture replaces it", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, fixtures.vector, 1);
    await activateDocument(page, SINGLE_VECTOR_NAME);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-tab-fragments").click();

    // 1. Opened with zero other DNA documents: the source-first flow must
    //    already own one empty, editable row.
    const initial = await observeSlot(dialog, "opened with zero other DNA documents");
    expect
      .soft(
        initial.source,
        `opened: the empty slot must not hold a source yet; observed ${JSON.stringify(
          initial.source,
        )}`,
      )
      .toBe("");
    expect
      .soft(
        await dialog.getByTestId("assembly-row-source-0").count(),
        "opened: the empty slot's source control must be present",
      )
      .toBe(1);

    // 2. Browse a source: it replaces the empty slot, never appends a second.
    await setNextOpenPath(app, fixtures.insertA);
    await dialog.getByTestId("assembly-source-browse-fragments").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await waitForSourcePaint(dialog, SINGLE_INSERT_A_NAME);
    const browsed = await observeSlot(dialog, `browse ${SINGLE_INSERT_A_NAME}`);
    expect
      .soft(browsed.source, "browse must place the chosen document in the one slot")
      .toContain(SINGLE_INSERT_A_NAME);

    // 3. Browse a different source: it replaces the slot; the previous source
    //    must not survive as a second insert.
    await setNextOpenPath(app, fixtures.insertB);
    await dialog.getByTestId("assembly-source-browse-fragments").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    await waitForSourcePaint(dialog, SINGLE_INSERT_B_NAME);
    const replaced = await observeSlot(dialog, `replace with ${SINGLE_INSERT_B_NAME}`);
    expect
      .soft(replaced.source, "replacing the source must leave only the second document in the slot")
      .toContain(SINGLE_INSERT_B_NAME);

    // 4. Recent: choose the first insert from the session list. It is already
    //    the slot's history, so a correct flow swaps the slot's source rather
    //    than adding its third row.
    await dialog.getByTestId("assembly-source-recent-fragments").click();
    const recentList = dialog.getByRole("list", { name: "Recent files for the fragment rows" });
    await expect(recentList).toBeVisible();
    await dialog
      .getByTestId(/^assembly-source-recent-fragments-\d+$/u)
      .filter({ hasText: SINGLE_INSERT_A_NAME })
      .click();
    await expect(recentList).toHaveCount(0);
    await waitForSelectedSource(dialog, SINGLE_INSERT_A_NAME);
    const recent = await observeSlot(dialog, `recent ${SINGLE_INSERT_A_NAME}`);
    expect
      .soft(recent.source, "a Recent pick must swap the one slot's source")
      .toContain(SINGLE_INSERT_A_NAME);

    // 5. Paste: a pasted sequence is the slot's source for this open, not a
    //    third insert beside the browsed documents.
    // Fragment contract: expand the secondary paste method.
    await dialog.getByTestId("assembly-paste-summary").click();
    await dialog.getByTestId("assembly-paste-text").fill(SINGLE_PASTE_RESIDUES);
    await dialog.getByTestId("assembly-add-paste").click();
    await expect
      .poll(async () =>
        dialog.evaluate(
          (element) =>
            [...element.querySelectorAll("input")].filter(
              (input) => input.value === "Pasted fragment",
            ).length,
        ),
      )
      .toBe(1);
    const pasted = await observeSlot(dialog, "paste the insert");
    expect
      .soft(
        await dialog.getByTestId("assembly-insert-mode").count(),
        "paste must own the one slot, so the slot's own mode line must be present",
      )
      .toBe(1);
    expect.soft(pasted.source, "the pasted row has no opened document to name").toBe("");

    // The one-insert entry never grows the multi entry's count/order toolbar.
    expect(await dialog.getByTestId("assembly-fragments-count-open").count()).toBe(0);
    expect(await dialog.getByTestId("assembly-fragments-order-open").count()).toBe(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
