import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
import { forceExit } from "./force-exit";

/**
 * Feature authoring E2E: add, edit, recolour and remove one feature.
 *
 * Everything runs against the real Electron renderer, the real core authority
 * and the real `packages/formats` codecs. The only seam is the documented
 * main-process open/save-dialog path provider, so no row, location, colour or
 * revision is mocked.
 *
 * pUC19 (`tests/data/pUC19.gb`, 2,686 bp, circular) is the reference: it ships
 * one `source` feature, so an authored feature is the second row and the whole
 * molecule is a valid single-range location. `joined_features.embl` supplies
 * the multi-segment features whose segment rows must not flatten the location.
 *
 * pUC19 starts with `TCGCGCGTTTCGGTGATGACG`, which occurs exactly once on the
 * top strand, so it is also the primer used for the reference-overlap check.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "feature-authoring-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const JOINED_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/joined_features.embl",
);
const UNIQUE_PRIMER = "TCGCGCGTTTCGGTGATGACG";

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly puc19: string;
  readonly joined: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-feature-authoring-"));
  const puc19 = path.join(root, "pUC19.gb");
  const joined = path.join(root, "joined_features.embl");
  copyFileSync(PUC19_FIXTURE, puc19);
  copyFileSync(JOINED_FIXTURE, joined);
  return { root, userDataDir: path.join(root, "user-data"), puc19, joined };
}

function launchEnvironment(workspace: Workspace): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  return environment;
}

async function launchApp(
  workspace: Workspace,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  // The shared machine can run several Electron suites at once on separate X
  // displays. Showing and focusing this window keeps Chromium's animation
  // frames running, so Playwright's actionability stability check does not
  // stall on a window that never received focus.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
  });
  await page.bringToFront();
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  return { app, page };
}

type Seam = {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
};

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
        .__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  const item = await menuItem(page, "File", "Save As…");
  await item.click();
  await expect.poll(() => existsSync(target)).toBe(true);
}

async function closeActive(page: Page): Promise<void> {
  await page.keyboard.press("Control+w");
  await expect(page.getByTestId("document-tab")).toHaveCount(0);
}

async function openView(
  page: Page,
  view: "Map" | "Features" | "History" | "Primers" | "Sequence",
): Promise<void> {
  await page.getByRole("tab", { name: view, exact: true }).click();
}

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function infoCount(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

async function factValue(region: Locator, label: string): Promise<string> {
  return region.evaluate((root, wanted) => {
    const term = [...root.querySelectorAll("dt")].find(
      (node) => node.textContent?.trim() === wanted,
    );
    return (term?.nextElementSibling?.textContent ?? "").trim();
  }, label);
}

function featureRows(page: Page): Locator {
  return page.getByTestId("features-table").getByTestId("features-table-row");
}

function featureRow(page: Page, name: string): Locator {
  return featureRows(page).filter({ hasText: name });
}

test("adds, edits, recolours and removes a feature with undo and a project round-trip", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    expect(await infoCount(page, "info-document-features")).toBe("1");
    expect(await infoCount(page, "info-document-revision")).toBe("0");

    // A whole-molecule selection is one range and therefore a valid location.
    await openView(page, "Sequence");
    const selectAll = await menuItem(page, "Edit", /^Select All/);
    await selectAll.click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");

    // Ctrl+T opens Add Feature… while a document is open.
    await page.keyboard.press("Control+t");
    const addDialog = page.getByTestId("feature-edit-dialog");
    await expect(addDialog).toBeVisible();
    await expect(addDialog.getByTestId("feature-edit-document")).toContainText("2,686 bp");
    await expect(addDialog.getByTestId("feature-edit-location")).toContainText("1–2686");
    await expect(addDialog.getByTestId("feature-edit-limits")).toContainText(
      "a join of disjoint ranges",
    );

    // The name is required before any command is submitted.
    await addDialog.getByTestId("feature-edit-submit").click();
    await expect(addDialog.getByTestId("feature-edit-error")).toHaveText("Enter a feature name.");
    await addDialog.getByTestId("feature-edit-name").fill("pUC19 probe");
    await addDialog.getByTestId("feature-edit-type").fill("misc_feature");
    await addDialog.getByTestId("feature-edit-strand").selectOption("reverse");
    await addDialog.getByTestId("feature-edit-color").fill("#3366CC");
    await expect(addDialog.locator('[data-color="#3366cc"]')).toHaveCount(1);
    await addDialog.getByTestId("feature-edit-qualifier-key-0").fill("note");
    await addDialog.getByTestId("feature-edit-qualifier-value-0").fill("authored in E2E");
    await addDialog.getByTestId("feature-edit-add-qualifier").click();
    await addDialog.getByTestId("feature-edit-qualifier-key-1").fill("gene");
    await addDialog.getByTestId("feature-edit-qualifier-value-1").fill("lacZ");

    // A duplicate qualifier key and an invalid colour are refused by name.
    await addDialog.getByTestId("feature-edit-qualifier-key-1").fill("note");
    await addDialog.getByTestId("feature-edit-submit").click();
    await expect(addDialog.getByTestId("feature-edit-error")).toContainText(
      'Duplicate qualifier key "note"',
    );
    await addDialog.getByTestId("feature-edit-qualifier-key-1").fill("gene");
    await addDialog.getByTestId("feature-edit-color").fill("notacolour");
    await addDialog.getByTestId("feature-edit-submit").click();
    await expect(addDialog.getByTestId("feature-edit-error")).toContainText("hex colour");
    await addDialog.getByTestId("feature-edit-color").fill("#3366CC");
    await addDialog.getByTestId("feature-edit-submit").click();
    await expect(addDialog).toHaveCount(0);

    await openView(page, "Features");
    await expect(featureRows(page)).toHaveCount(2);
    const added = featureRow(page, "pUC19 probe");
    await expect(added.getByTestId("feature-location")).toHaveText("0–2686");
    await expect(added).toContainText("misc_feature");
    await expect(added).toContainText("reverse");
    await expect(added.getByTestId("feature-color")).toHaveText("#3366cc");
    expect(await infoCount(page, "info-document-features")).toBe("2");
    expect(await infoCount(page, "info-document-revision")).toBe("1");
    expect(await infoCount(page, "info-document-history")).toBe("2");

    // The same record is visible through the inspector, with its qualifiers.
    await added.click();
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-feature-name")).toHaveValue("pUC19 probe");
    await expect(inspector.getByTestId("inspector-feature-type")).toHaveValue("misc_feature");
    await expect(inspector.getByTestId("inspector-feature-strand")).toHaveValue("reverse");
    await expect(inspector.getByTestId("inspector-feature-color")).toHaveValue("#3366cc");
    await expect(inspector.getByLabel("Qualifier key 1")).toHaveValue("note");
    await expect(inspector.getByLabel("Qualifier value 1")).toHaveValue("authored in E2E");
    await expect(inspector.getByLabel("Qualifier key 2")).toHaveValue("gene");

    // One add-feature command is one History node.
    await openView(page, "History");
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Add feature pUC19 probe" }),
    ).toHaveCount(1);

    // Undo removes it, redo restores every field.
    await openView(page, "Features");
    await page.keyboard.press("Control+z");
    await expect(featureRows(page)).toHaveCount(1);
    expect(await infoCount(page, "info-document-revision")).toBe("2");
    await page.keyboard.press("Control+Shift+z");
    await expect(featureRows(page)).toHaveCount(2);
    await expect(featureRow(page, "pUC19 probe").getByTestId("feature-location")).toHaveText(
      "0–2686",
    );
    expect(await infoCount(page, "info-document-revision")).toBe("3");

    // Edit the name, colour and location; the dialog edits the 1-based axis.
    const editRow = featureRow(page, "pUC19 probe");
    await editRow.click();
    const editItem = await menuItem(page, "Features", /^Edit Feature/);
    await expect(editItem).toHaveAttribute("data-availability", "available");
    await editItem.click();
    const editDialog = page.getByTestId("feature-edit-dialog");
    await expect(editDialog.getByTestId("feature-edit-name")).toHaveValue("pUC19 probe");
    await expect(editDialog.getByTestId("feature-edit-type")).toHaveValue("misc_feature");
    await expect(editDialog.getByTestId("feature-edit-strand")).toHaveValue("reverse");
    await expect(editDialog.getByTestId("feature-edit-start")).toHaveValue("1");
    await expect(editDialog.getByTestId("feature-edit-end")).toHaveValue("2686");
    await editDialog.getByTestId("feature-edit-name").fill("pUC19 probe edited");
    await editDialog.getByTestId("feature-edit-color").fill("#ff8800");
    await editDialog.getByTestId("feature-edit-start").fill("101");
    await editDialog.getByTestId("feature-edit-end").fill("200");
    await editDialog.getByTestId("feature-edit-submit").click();
    await expect(editDialog).toHaveCount(0);

    const edited = featureRow(page, "pUC19 probe edited");
    await expect(edited.getByTestId("feature-location")).toHaveText("100–200");
    await expect(edited.getByTestId("feature-color")).toHaveText("#ff8800");
    await expect(edited).toContainText("reverse");
    expect(await infoCount(page, "info-document-revision")).toBe("4");
    expect(await infoCount(page, "info-document-history")).toBe("5");
    await openView(page, "History");
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Update feature pUC19 probe edited" }),
    ).toHaveCount(1);
    await openView(page, "Features");

    // Feature Color changes only the colour, through one update-feature.
    await edited.click();
    const colourItem = await menuItem(page, "Features", /^Feature Color/);
    await expect(colourItem).toHaveAttribute("data-availability", "available");
    await colourItem.click();
    const colourDialog = page.getByTestId("feature-color-dialog");
    await expect(colourDialog.getByTestId("feature-color-input")).toHaveValue("#ff8800");
    await colourDialog.getByTestId("feature-color-picker").click();
    await page.getByTestId("feature-color-picker-option-red").click();
    await expect(colourDialog.getByTestId("feature-color-input")).toHaveValue("#ff0000");
    await page.keyboard.press("Escape");
    await colourDialog.getByTestId("feature-color-input").fill("#cc0000");
    await colourDialog.getByTestId("feature-color-submit").click();
    await expect(colourDialog).toHaveCount(0);
    await expect(edited.getByTestId("feature-color")).toHaveText("#cc0000");
    await expect(edited.getByTestId("feature-location")).toHaveText("100–200");
    await expect(edited).toContainText("pUC19 probe edited");
    expect(await infoCount(page, "info-document-revision")).toBe("5");

    // A primer is a coordinate reference into the same document. Editing a
    // feature must not move it, change its sequence or touch the residues.
    // The feature row click left its span selected, so Add Primer opens with the
    // strand question over the form; Top Strand applies the sequence, which the
    // test then replaces.
    await page.keyboard.press("Control+r");
    const primerDialog = page.getByTestId("primer-edit-dialog");
    const strandPrompt = page.getByTestId("primer-from-selection-dialog");
    await expect(primerDialog).toBeVisible();
    await expect(strandPrompt).toBeVisible();
    await strandPrompt.getByTestId("primer-from-selection-top").click();
    await expect(strandPrompt).toHaveCount(0);
    await primerDialog.getByTestId("primer-identity-name").fill("Probe primer");
    await primerDialog.getByTestId("primer-sequence-input").fill(UNIQUE_PRIMER);
    await expect(primerDialog.getByTestId("primer-science-site")).toHaveText(
      "1..21 · top strand (+)",
    );
    await primerDialog.getByTestId("primer-edit-submit").click();
    await expect(primerDialog).toHaveCount(0);
    await openView(page, "Primers");
    const primerRow = page.getByTestId("primers-table").getByTestId("primers-table-row").first();
    await expect(primerRow.getByTestId("primer-binding")).toContainText("0–21");
    await expect(primerRow).toContainText(UNIQUE_PRIMER);

    await openView(page, "Features");
    await featureRow(page, "pUC19 probe edited").click();
    const overlapItem = await menuItem(page, "Features", /^Edit Feature/);
    await overlapItem.click();
    const overlapDialog = page.getByTestId("feature-edit-dialog");
    await overlapDialog.getByTestId("feature-edit-start").fill("1");
    await overlapDialog.getByTestId("feature-edit-end").fill("50");
    await overlapDialog.getByTestId("feature-edit-submit").click();
    await expect(overlapDialog).toHaveCount(0);
    await expect(featureRow(page, "pUC19 probe edited").getByTestId("feature-location")).toHaveText(
      "0–50",
    );
    await openView(page, "Primers");
    await expect(primerRow.getByTestId("primer-binding")).toContainText("0–21");
    await expect(primerRow).toContainText(UNIQUE_PRIMER);
    expect(await infoCount(page, "info-document-length")).toBe("2686 bp");

    // Removal asks for confirmation; one undo restores the whole record.
    await openView(page, "Features");
    await featureRow(page, "pUC19 probe edited").click();
    await expect(inspector.getByTestId("inspector-feature-name")).toHaveValue("pUC19 probe edited");
    const featureId = await factValue(inspector, "Feature ID");
    expect(featureId).not.toBe("");
    const removeItem = await menuItem(page, "Features", "Remove Feature");
    await expect(removeItem).toHaveAttribute("data-availability", "available");
    await removeItem.click();
    const confirm = page.getByTestId("feature-remove-dialog");
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("pUC19 probe edited");
    await expect(confirm).toContainText("One undo restores it");
    await confirm.getByTestId("feature-remove-dialog-confirm").click();
    await expect(confirm).toHaveCount(0);
    await expect(featureRows(page)).toHaveCount(1);
    expect(await infoCount(page, "info-document-revision")).toBe("8");
    await openView(page, "History");
    await expect(page.getByTestId("history-event-count")).toContainText("9 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(9);
    await expect(
      page.getByTestId("history-label").filter({ hasText: `Remove feature ${featureId}` }),
    ).toHaveCount(1);
    await openView(page, "Features");
    await page.keyboard.press("Control+z");
    await expect(featureRows(page)).toHaveCount(2);
    await expect(featureRow(page, "pUC19 probe edited").getByTestId("feature-location")).toHaveText(
      "0–50",
    );
    await expect(featureRow(page, "pUC19 probe edited").getByTestId("feature-color")).toHaveText(
      "#cc0000",
    );
    await openView(page, "History");
    await expect(page.getByTestId("history-event-count")).toContainText("10 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(10);
    await expect(page.getByTestId("history-label").filter({ hasText: /^Undo$/u })).toHaveCount(2);
    await openView(page, "Features");

    // Save as a project container and reopen: every authored field survives.
    const projectPath = path.join(workspace.root, "features_roundtrip.sdna");
    await saveAs(page, app, projectPath);
    await closeActive(page);
    await openFile(page, app, projectPath);
    expect(await infoCount(page, "info-document-features")).toBe("2");
    await openView(page, "Features");
    const reopened = featureRow(page, "pUC19 probe edited");
    await expect(reopened.getByTestId("feature-location")).toHaveText("0–50");
    await expect(reopened.getByTestId("feature-color")).toHaveText("#cc0000");
    await expect(reopened).toContainText("misc_feature");
    await expect(reopened).toContainText("reverse");
    await reopened.click();
    const reopenedInspector = page.getByRole("region", { name: "Inspector details" });
    await expect(reopenedInspector.getByTestId("inspector-feature-name")).toHaveValue(
      "pUC19 probe edited",
    );
    await expect(reopenedInspector.getByLabel("Qualifier key 1")).toHaveValue("note");
    await expect(reopenedInspector.getByLabel("Qualifier value 1")).toHaveValue("authored in E2E");
    await expect(reopenedInspector.getByLabel("Qualifier value 2")).toHaveValue("lacZ");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses the .dna History save without touching its target, then round-trips through .sdna and GenBank", async () => {
  const workspace = createWorkspace();
  const sourceBytes = readFileSync(workspace.puc19);
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    await openView(page, "Sequence");
    await (await menuItem(page, "Edit", /^Select All/)).click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");

    await page.keyboard.press("Control+t");
    const dialog = page.getByTestId("feature-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("feature-edit-name").fill("Round-trip probe");
    await dialog.getByTestId("feature-edit-type").fill("misc_feature");
    await dialog.getByTestId("feature-edit-strand").selectOption("reverse");
    await dialog.getByTestId("feature-edit-color").fill("#FF8800");
    await dialog.getByTestId("feature-edit-qualifier-key-0").fill("note");
    await dialog.getByTestId("feature-edit-qualifier-value-0").fill("matrix");
    await dialog.getByTestId("feature-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    const assertRoundTrip = async (source: string, label: string): Promise<void> => {
      await openFile(page, app, source);
      await expect(page.getByTestId("document-tab")).toHaveCount(1);
      expect(await infoCount(page, "info-document-features"), label).toBe("2");
      await openView(page, "Features");
      const row = featureRow(page, "Round-trip probe");
      await expect(row, label).toHaveCount(1);
      await expect(row.getByTestId("feature-location"), label).toHaveText("0–2686");
      await expect(row, label).toContainText("misc_feature");
      await expect(row, label).toContainText("reverse");
      await expect(row.getByTestId("feature-color"), label).toHaveText("#ff8800");
      await row.click();
      const inspector = page.getByRole("region", { name: "Inspector details" });
      await expect(inspector.getByTestId("inspector-feature-name"), label).toHaveValue(
        "Round-trip probe",
      );
      // GenBank re-imports the writer's /label as an extra qualifier, so assert
      // the authored qualifier is present rather than pinning its row index.
      await expect
        .poll(async () =>
          inspector
            .locator('input[aria-label^="Qualifier value"]')
            .evaluateAll((elements) =>
              elements.map((element) => (element as HTMLInputElement).value),
            ),
        )
        .toContain("matrix");
    };

    const dnaPath = path.join(workspace.root, "features_roundtrip.dna");
    const preservedDnaBytes = Buffer.from("existing .dna target bytes\n");
    writeFileSync(dnaPath, preservedDnaBytes);
    await setSeamPath(app, "setNextSavePath", dnaPath);
    await (await menuItem(page, "File", "Save As…")).click();
    await expect(page.getByTestId("status-message")).toContainText(
      "The save was rejected and no bytes were written",
    );
    await expect(page.getByTestId("status-message")).toContainText(
      "SnapGene .dna saving does not yet support History schema v2",
    );
    expect(readFileSync(dnaPath).equals(preservedDnaBytes)).toBe(true);
    expect(readFileSync(workspace.puc19).equals(sourceBytes)).toBe(true);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    await expect(page.getByTestId("status-document-save")).toContainText("Unsaved changes");

    // The refused Save As leaves the session bound to its opened .gb source.
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    expect(readFileSync(workspace.puc19).equals(sourceBytes)).toBe(false);
    expect(readFileSync(workspace.puc19, "utf8")).toContain("Round-trip probe");

    const projectPath = path.join(workspace.root, "features_roundtrip.sdna");
    await saveAs(page, app, projectPath);
    await closeActive(page);
    await assertRoundTrip(projectPath, ".sdna");

    const genbankPath = path.join(workspace.root, "features_roundtrip.gb");
    await saveAs(page, app, genbankPath);
    await closeActive(page);
    await assertRoundTrip(genbankPath, "GenBank");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses a missing selection, an empty name, a duplicate key, a bad colour, an out-of-range location and a duplicate join, and authors a circular wrap", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    const revision = await infoCount(page, "info-document-revision");

    // With no selection, Add Feature states the refusal and cannot submit.
    await page.keyboard.press("Control+t");
    const noSelection = page.getByTestId("feature-edit-dialog");
    await expect(noSelection.getByTestId("feature-edit-location-refusal")).toContainText(
      "feature-edit.no-range-selection",
    );
    await expect(noSelection.getByTestId("feature-edit-location-refusal")).toContainText(
      "never invents one",
    );
    await expect(noSelection.getByTestId("feature-edit-submit")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(noSelection).toHaveCount(0);
    expect(await infoCount(page, "info-document-revision")).toBe(revision);

    // Add one feature so a two-row selection exists for the multi-range refusal.
    await openView(page, "Sequence");
    await (await menuItem(page, "Edit", /^Select All/)).click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await page.keyboard.press("Control+t");
    const addDialog = page.getByTestId("feature-edit-dialog");
    await addDialog.getByTestId("feature-edit-name").fill("Refusal probe");
    await addDialog.getByTestId("feature-edit-submit").click();
    await expect(addDialog).toHaveCount(0);
    await openView(page, "Features");
    await expect(featureRows(page)).toHaveCount(2);
    expect(await infoCount(page, "info-document-revision")).toBe("1");

    // An out-of-range location and a below-one position are refused by name and
    // leave the document untouched.
    await featureRow(page, "Refusal probe").click();
    const editItem = await menuItem(page, "Features", /^Edit Feature/);
    await editItem.click();
    const editDialog = page.getByTestId("feature-edit-dialog");
    await editDialog.getByTestId("feature-edit-start").fill("2670");
    await editDialog.getByTestId("feature-edit-end").fill("3000");
    await editDialog.getByTestId("feature-edit-submit").click();
    await expect(editDialog.getByTestId("feature-edit-error")).toContainText(
      "outside the document (2686 bp)",
    );
    await editDialog.getByTestId("feature-edit-start").fill("0");
    await editDialog.getByTestId("feature-edit-end").fill("10");
    await editDialog.getByTestId("feature-edit-submit").click();
    await expect(editDialog.getByTestId("feature-edit-error")).toContainText(
      "Positions are 1-based",
    );

    // A reversed range on a circular document is an origin-crossing wrap, not a
    // refusal: it is authored as two segments, then one undo restores the
    // recorded single range.
    await editDialog.getByTestId("feature-edit-start").fill("20");
    await editDialog.getByTestId("feature-edit-end").fill("10");
    await expect(editDialog.getByTestId("feature-edit-location-preview")).toContainText(
      "wrap(20–2686, 1–10)",
    );
    await editDialog.getByTestId("feature-edit-submit").click();
    await expect(editDialog).toHaveCount(0);
    await expect(featureRow(page, "Refusal probe").getByTestId("feature-location")).toHaveText(
      "wrap(19–2686, 0–10)",
    );
    await page.keyboard.press("Control+z");
    await expect(featureRow(page, "Refusal probe").getByTestId("feature-location")).toHaveText(
      "0–2686",
    );
    expect(await infoCount(page, "info-document-revision")).toBe("3");
    expect(await infoCount(page, "info-document-history")).toBe("4");

    // Both rows cover the whole molecule after the undo, so the two selected
    // ranges are duplicates. Add names the repeated segment instead of
    // inventing a join; a genuinely disjoint pair is authored in the
    // features-segments suite.
    await featureRows(page).nth(0).click();
    await featureRows(page)
      .nth(1)
      .click({ modifiers: ["Shift"] });
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    await page.keyboard.press("Control+t");
    const multiDialog = page.getByTestId("feature-edit-dialog");
    await expect(multiDialog.getByTestId("feature-edit-location-refusal")).toContainText(
      "feature-edit.segment-duplicate",
    );
    await expect(multiDialog.getByTestId("feature-edit-location-refusal")).toContainText(
      "same positions",
    );
    await expect(multiDialog.getByTestId("feature-edit-submit")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(multiDialog).toHaveCount(0);
    expect(await infoCount(page, "info-document-revision")).toBe("3");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("edits a joined feature through its segment rows without flattening its location", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.joined);
    await openView(page, "Features");
    const joined = featureRows(page)
      .filter({ has: page.getByTestId("feature-location").filter({ hasText: "join(" }) })
      .first();
    await expect(joined).toHaveCount(1);
    const originalLocation =
      (await joined.getByTestId("feature-location").textContent())?.trim() ?? "";
    expect(originalLocation).toContain("join(");

    await joined.click();
    const editItem = await menuItem(page, "Features", /^Edit Feature/);
    await editItem.click();
    const dialog = page.getByTestId("feature-edit-dialog");
    // The old locked panel is gone; the recorded segments are editable rows.
    await expect(dialog.getByTestId("feature-edit-multi-range")).toHaveCount(0);
    await expect(dialog.getByTestId("feature-edit-segment-row")).toHaveCount(2);
    await expect(dialog.getByTestId("feature-edit-segment-0-start")).toHaveValue("1");
    await expect(dialog.getByTestId("feature-edit-segment-0-end")).toHaveValue("30");
    await expect(dialog.getByTestId("feature-edit-segment-1-start")).toHaveValue("61");
    await expect(dialog.getByTestId("feature-edit-segment-1-end")).toHaveValue("90");
    await expect(dialog.getByTestId("feature-edit-start")).toHaveCount(0);
    await expect(dialog.getByTestId("feature-edit-end")).toHaveCount(0);
    await expect(dialog.getByTestId("feature-edit-location")).toContainText("join(");
    await expect(dialog.getByTestId("feature-edit-location-preview")).toContainText(
      "join(1–30, 61–90)",
    );

    await dialog.getByTestId("feature-edit-name").fill("joined renamed");
    await dialog.getByTestId("feature-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    const renamed = featureRows(page).filter({ hasText: "joined renamed" });
    await expect(renamed).toHaveCount(1);
    await expect(renamed.getByTestId("feature-location")).toHaveText(originalLocation);
    expect(await infoCount(page, "info-document-revision")).toBe("1");
    expect(await infoCount(page, "info-document-history")).toBe("2");
    await openView(page, "History");
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Update feature joined renamed" }),
    ).toHaveCount(1);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
