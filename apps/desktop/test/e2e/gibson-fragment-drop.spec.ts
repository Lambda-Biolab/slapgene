/**
 * Fragment drag/drop Electron acceptance.
 *
 * One OS-backed GenBank file is dropped on the Fragment source port of the real
 * Gibson dialog. The File comes from Playwright `setInputFiles` on a temporary
 * hidden DOM input, so the preload's `webUtils.getPathForFile` resolves a real
 * backing path and the main process opens the document through its ordinary
 * authority. No JS-only File, no mocked preload and no test seam are involved.
 *
 * The assertions cover the user-facing contract: the dropped molecule becomes
 * a normal open document, it is the exact source of the single insert row, the
 * row's honest mode is unchanged, and the port's Browse/Recent controls still
 * render afterwards.
 */
import { expect, test } from "@playwright/test";

import { INSERT_LENGTH, INSERT_NAME } from "../fixtures/gibson-parity/experiment";
import { writeParityFixtures } from "../fixtures/gibson-parity/workspace";
import {
  activateDocument,
  closeAndCleanup,
  createWorkspaceRoot,
  facts,
  launchParityApp,
  openGibsonAssembly,
  openThroughSeam,
} from "./gibson-parity-e2e";

const FIXTURE_INPUT_TEST_ID = "dnd-os-file-input";

test("drops an OS-backed GenBank file on the Fragment port and selects the opened document", async () => {
  const root = createWorkspaceRoot();
  const fixture = writeParityFixtures(root);
  const { app, page } = await launchParityApp(root);
  try {
    // One open DNA document satisfies the Actions menu's Gibson gate.
    await openThroughSeam(page, app, fixture.vector, 1);
    const dialog = await openGibsonAssembly(page);

    await dialog.getByTestId("assembly-tab-fragments").click();
    const port = dialog.getByTestId("assembly-source-ports-fragments");
    await expect(port).toBeVisible();
    await expect(port.getByTestId("assembly-source-browse-fragments")).toBeVisible();
    await expect(port.getByTestId("assembly-source-recent-fragments")).toBeVisible();
    const source = dialog.getByTestId("assembly-row-source-0");
    await expect(source).toHaveCount(1);
    await expect(source).toHaveValue("");

    // A real OS-backed File: setInputFiles writes the fixture path into the
    // input, so input.files[0] keeps the backing path the preload resolves.
    await page.evaluate((testId) => {
      const input = document.createElement("input");
      input.type = "file";
      input.style.display = "none";
      input.setAttribute("data-testid", testId);
      document.body.appendChild(input);
    }, FIXTURE_INPUT_TEST_ID);
    await page.getByTestId(FIXTURE_INPUT_TEST_ID).setInputFiles(fixture.insert);

    const droppedName = await page.evaluate((testId) => {
      const input = document.querySelector(`[data-testid="${testId}"]`);
      if (!(input instanceof HTMLInputElement)) throw new Error("fixture input missing");
      const file = input.files?.[0];
      if (file === undefined) throw new Error("setInputFiles did not provide a File");
      const target = document.querySelector('[data-testid="assembly-source-ports-fragments"]');
      if (target === null) throw new Error("fragment source port is not mounted");
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const options: DragEventInit = {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      };
      target.dispatchEvent(new DragEvent("dragover", options));
      target.dispatchEvent(new DragEvent("drop", options));
      return file.name;
    }, FIXTURE_INPUT_TEST_ID);
    expect(droppedName).toBe("CAGA12-Luc2-synthetic.gb");

    // The drop opened the insert through the main document authority.
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    const insertTab = page.getByTestId("document-tab").filter({ hasText: INSERT_NAME });
    await expect(insertTab).toHaveCount(1);

    // The opened document is the row's exact source, and the row stays honest.
    await expect(source).toHaveJSProperty("tagName", "SELECT");
    const optionValue = await source
      .locator("option", { hasText: INSERT_NAME })
      .first()
      .getAttribute("value");
    expect(optionValue, "the dropped document must be offered as a source").not.toBeNull();
    await expect(source).toHaveValue(optionValue!);
    await expect(source.locator("option:checked")).toHaveText(`${INSERT_NAME} (linear)`);
    await expect(dialog.getByTestId("assembly-row-direct-0")).toBeChecked();
    await expect(dialog.getByTestId("assembly-insert-mode")).toContainText("Used directly");

    // A successful drop leaves the source port usable.
    await expect(port.getByTestId("assembly-source-browse-fragments")).toBeVisible();
    await expect(port.getByTestId("assembly-source-recent-fragments")).toBeVisible();

    // The dropped file is a normal document, not a dialog-only artifact.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await activateDocument(page, INSERT_NAME);
    expect((await facts(page)).length).toBe(`${String(INSERT_LENGTH)} bp`);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
