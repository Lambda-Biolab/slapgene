/**
 * The SnapGene one-insert replacement, selected by typed coordinates.
 *
 * SnapGene's Fragment tab states the chosen interval (`Selected: 76..610`) and
 * lets it be set without dragging across a zoomed map. The wizard's typed range
 * fields are that path: a 5,428 bp circular vector loses 2,136..2,930 (795 bp),
 * a 720 bp linear insert keeps 76..610 (535 bp), and the circular product is
 * 5,428 - 795 + 535 = 5,168 bp. The expected values are plain arithmetic; no
 * production planner is used to derive them.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

import {
  activateDocument,
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
} from "../fixtures/gibson2/harness";
import { genbank, generatedResidues } from "../fixtures/gibson2/fixtures";

const VECTOR_NAME = "RANGE_VEC_syn";
const INSERT_NAME = "RANGE_INS_syn";
const VECTOR_LENGTH = 5428;
const INSERT_LENGTH = 720;
const REMOVE = { start: 2136, end: 2930 } as const; // 1-based inclusive
const KEEP = { start: 76, end: 610 } as const;
const PRODUCT_LENGTH =
  VECTOR_LENGTH - (REMOVE.end - REMOVE.start + 1) + (KEEP.end - KEEP.start + 1);

function writeFixtures(root: string): { vector: string; insert: string } {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  const vector = path.join(directory, "range-vector.gb");
  const insert = path.join(directory, "range-insert.gb");
  writeFileSync(
    vector,
    genbank(VECTOR_NAME, "circular", generatedResidues(VECTOR_LENGTH, 0x5a17_0001), [
      { label: "NEO_MARK", type: "CDS", start: REMOVE.start, end: REMOVE.end },
      { label: "BACKBONE_MARK", type: "misc_feature", start: 500, end: 700 },
    ]),
  );
  writeFileSync(
    insert,
    genbank(INSERT_NAME, "linear", generatedResidues(INSERT_LENGTH, 0x5a17_0002), [
      { label: "INSERT_MARK", type: "CDS", start: 1, end: INSERT_LENGTH },
    ]),
  );
  return { vector, insert };
}

test("a typed insert range reproduces the one-insert replacement product", async () => {
  test.setTimeout(240_000);
  const root = createWorkspaceRoot();
  const fixtures = writeFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, fixtures.vector, 1);
    await openThroughSeam(page, app, fixtures.insert, 2);
    await activateDocument(page, VECTOR_NAME);

    // Select the replaced feature through Find: 2,136..2,930, 1-based.
    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await page.getByTestId("find-input").fill("NEO_MARK");
    await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
    await page.getByTestId("find-close").click();
    await expect(page.getByTestId("find-bar")).toHaveCount(0);

    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-gibson-linearization-replace-region").click();
    await expect(dialog.getByTestId("assembly-vector-facts")).toContainText(
      `${(VECTOR_LENGTH - (REMOVE.end - REMOVE.start + 1)).toLocaleString("en-US")} bp`,
    );
    await dialog.getByTestId("assembly-gibson-vector-design").click();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers-amplicon")).toContainText(
      `${(VECTOR_LENGTH - (REMOVE.end - REMOVE.start + 1)).toLocaleString("en-US")} bp`,
    );

    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const value = await optionValueFor(dialog, "assembly-row-source-0", INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(value);
    // GP3 made the range one atomic draft: `<prefix>-from`/`-to` and the
    // explicit Apply that publishes the span.
    await dialog.getByTestId("assembly-row-range-0-from").fill(String(KEEP.start));
    await dialog.getByTestId("assembly-row-range-0-to").fill(String(KEEP.end));
    await dialog.getByTestId("assembly-row-range-0-apply").click();
    await expect(dialog.getByTestId("assembly-row-range-0-applied")).toHaveText(
      `Applied ${String(KEEP.start)}–${String(KEEP.end)}`,
    );
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
    await expect(dialog.getByTestId("assembly-row-region-0")).toContainText(
      `Selection ${String(KEEP.start)}–${String(KEEP.end)}`,
    );
    await dialog.getByTestId("assembly-row-template-0").check();

    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);

    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${PRODUCT_LENGTH.toLocaleString("en-US")} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText(
      `${PRODUCT_LENGTH.toLocaleString("en-US")} bp`,
    );
    // The wizard closes itself; the created product is the visible document.
    await expect(dialog).toHaveCount(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
