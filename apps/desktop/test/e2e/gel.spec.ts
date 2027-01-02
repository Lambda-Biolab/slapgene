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
import { assertTabCloseGeometry } from "./fixtures";
import { forceExit } from "./force-exit";

/**
 * G1 gel analysis-document E2E.
 *
 * The whole flow runs against the real Electron renderer, the real core
 * authority and the real `@slapgene/science` operations called in-process by
 * the renderer. The only seams are the documented main-process open/save path
 * providers. The project container round-trip is proven by closing the app and
 * reopening the saved `.sdna` file.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g1-gel-document-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
/** A 240 bp circular SnapGene document carrying a fwd/rev primer pair (amplicon 60 bp). */
const PRIMER_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const PUC19_LENGTH = 2686;
const PCR_AMPLICON_LENGTH = 60;
/** The second open document gets its own LOCUS so lane labels are distinguishable. */
const SECOND_DOCUMENT_NAME = "SYNPUC19CV2";
/** Two readable FASTA records: the multi-record chooser, not a gel row. */
const MULTI_RECORD_FASTA = ">first dna record\nACGTACGTACGT\n>second dna record\nTTTTGGGG\n";
/** Same whole-suite window floor the shared fixture applies. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly firstTarget: string;
  readonly secondTarget: string;
  readonly multiTarget: string;
  readonly gelTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g1-gel-"));
  const firstTarget = path.join(root, "pUC19.gb");
  const secondTarget = path.join(root, "pUC19-copy.gb");
  const multiTarget = path.join(root, "many.fasta");
  copyFileSync(PUC19_FIXTURE, firstTarget);
  const secondGenbank = readFileSync(PUC19_FIXTURE, "utf8").replace(
    /^LOCUS\s+\S+/u,
    `LOCUS       ${SECOND_DOCUMENT_NAME}`,
  );
  writeFileSync(secondTarget, secondGenbank);
  writeFileSync(multiTarget, MULTI_RECORD_FASTA);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    firstTarget,
    secondTarget,
    multiTarget,
    gelTarget: path.join(root, "gel-project.sdna"),
  };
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

async function launchGelApp(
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
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function setNextOpenPath(app: ElectronApplication, next: string | null): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, next);
}

async function setNextSavePath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, savePath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextSavePath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextSavePath(savePath);
  }, next);
}

/** The real system clipboard, read in the main process the shell writes it from. */
async function clipboardText(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ clipboard }) => clipboard.readText());
}

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function chooseGelCommand(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: "Simulate Agarose Gel…" });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
}

function sampleLaneRows(page: Page) {
  return page.locator('[data-testid="gel-lane-row"][data-kind="sample"]');
}

function sampleLanes(page: Page) {
  return page.locator('[data-testid="gel-lane"][data-marker="false"]');
}

async function laneRowIds(page: Page): Promise<(string | null)[]> {
  return page
    .locator('[data-testid="gel-lane-row"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-lane-id")));
}

/** The drawn figure's lane order: the marker lane plus the sample lanes. */
async function drawnLaneIds(page: Page): Promise<(string | null)[]> {
  return page
    .locator('[data-testid="gel-lane"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-lane")));
}

/** Only sample lanes are numbered; the marker lane reads `MW`. */
async function laneNumbers(page: Page): Promise<(string | null)[]> {
  return page
    .getByTestId("gel-lane-number")
    .evaluateAll((elements) => elements.map((element) => element.textContent));
}

/** The lane list's fragment rows, in drawn order, as `position. size bp`. */
async function fragmentRowTexts(page: Page, laneId: string): Promise<string[]> {
  return laneRow(page, laneId)
    .getByTestId("gel-fragment-row")
    .evaluateAll((elements) => elements.map((element) => element.textContent ?? ""));
}

async function gelRevision(page: Page): Promise<number> {
  return Number(await page.getByTestId("gel-view").getAttribute("data-revision"));
}

function laneRow(page: Page, laneId: string) {
  return page.locator(`[data-testid="gel-lane-row"][data-lane-id="${laneId}"]`);
}

function selectLane(page: Page, laneId: string) {
  return page.locator(`[data-testid="gel-lane-select"][data-lane-id="${laneId}"]`);
}

/**
 * Choose one entry from a `SearchSelect`: open it, type the filter, click the
 * named option. Mirrors what a user does, rather than poking a `select` value.
 */
async function chooseSearchOption(
  page: Page,
  testId: string,
  query: string,
  optionText: string | RegExp,
): Promise<void> {
  const input = page.getByTestId(testId);
  await input.click();
  await input.fill(query);
  const option = page.getByTestId(`${testId}-option`).filter({ hasText: optionText }).first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(input).not.toHaveAttribute("aria-expanded", "true");
}

/**
 * Choose one `SearchSelect` entry by the option's own value prefix. A recent
 * file and an open document can carry the same label, so the recent-file path
 * is named by `recent:` rather than by the first row whose text matches.
 */
async function chooseSourceValue(
  page: Page,
  testId: string,
  query: string,
  valuePrefix: string,
): Promise<void> {
  const input = page.getByTestId(testId);
  await input.click();
  await input.fill(query);
  const option = page
    .locator(`[data-testid="${testId}-option"][data-value^="${valuePrefix}"]`)
    .first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(input).not.toHaveAttribute("aria-expanded", "true");
}

/** Read one attribute, treating a missing attribute as the empty string. */
async function attributeOf(locator: Locator, name: string): Promise<string> {
  return (await locator.getAttribute(name)) ?? "";
}

async function bandSizes(page: Page, laneId: string): Promise<number[]> {
  const values = await page
    .locator(`[data-testid="gel-band"][data-lane="${laneId}"]`)
    .evaluateAll((elements) =>
      elements.map((element) => Number(element.getAttribute("data-size"))),
    );
  return values.sort((left, right) => left - right);
}

test("creates a gel document, digests a lane, saves the project and reopens the same gel", async () => {
  const workspace = createWorkspace();
  let { app, page } = await launchGelApp(workspace);
  try {
    await openFile(page, app, workspace.firstTarget, 1);
    await openFile(page, app, workspace.secondTarget, 2);

    await chooseGelCommand(page);
    const dialog = page.getByTestId("gel-create-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Simulate Agarose Gel" })).toBeVisible();
    await expect(
      dialog.getByText("Create an agarose gel with the following sequences:"),
    ).toBeVisible();
    // SnapGene defaults: a `.gel` file name, no sequences, no marker/buffer
    // fields in the creation dialog.
    const fileName = dialog.getByTestId("gel-create-name");
    await expect(fileName).toHaveValue("Experiment 1.gel");
    await expect(dialog.getByTestId("gel-create-submit")).toBeDisabled();
    await expect(dialog.getByTestId("gel-create-total")).toHaveText("0 bp");
    await expect(dialog.getByRole("combobox")).toHaveCount(0);

    // Choose both open DNA documents from Choose DNA Sequences.
    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-open").click();
    await expect(dialog.getByTestId("gel-create-open-document")).toHaveCount(2);
    await dialog.getByRole("menuitem", { name: /^SYNPUC19CV \(/u }).click();
    await dialog.getByRole("menuitem", { name: /^SYNPUC19CV2 \(/u }).click();
    const laneOrder = dialog.getByTestId("gel-create-lane");
    await expect(laneOrder).toHaveCount(2);
    await expect(laneOrder.nth(0)).toContainText("SYNPUC19CV");
    await expect(laneOrder.nth(1)).toContainText("SYNPUC19CV2");
    await expect(laneOrder.nth(0)).toContainText("2,686 bp");
    await expect(dialog.getByTestId("gel-create-total")).toHaveText("5,372 bp");

    // Remove needs a selected row, and the removal keeps the list usable.
    await expect(dialog.getByTestId("gel-create-remove")).toBeEnabled();
    await dialog.getByTestId("gel-create-remove").click();
    await expect(laneOrder).toHaveCount(1);
    await expect(dialog.getByTestId("gel-create-total")).toHaveText("2,686 bp");
    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-open").click();
    await dialog.getByRole("menuitem", { name: /^SYNPUC19CV2 \(/u }).click();
    await expect(laneOrder).toHaveCount(2);

    // Four Move arrows, one click each, keep the moved row selected. The final
    // order is the second document first, which must reach the created gel.
    const firstLaneId = await attributeOf(laneOrder.nth(0), "data-document-id");
    const secondLaneId = await attributeOf(laneOrder.nth(1), "data-document-id");
    expect(firstLaneId).not.toBe(secondLaneId);
    await expect(dialog.getByTestId("gel-create-move-up")).toBeEnabled();
    await dialog.getByTestId("gel-create-move-up").click();
    await expect(laneOrder.nth(0)).toHaveAttribute("data-document-id", secondLaneId);
    await expect(laneOrder.nth(1)).toHaveAttribute("data-document-id", firstLaneId);
    await dialog.getByTestId("gel-create-move-down").click();
    await expect(laneOrder.nth(0)).toHaveAttribute("data-document-id", firstLaneId);
    await dialog.getByTestId("gel-create-move-first").click();
    await expect(laneOrder.nth(0)).toHaveAttribute("data-document-id", secondLaneId);
    await dialog.getByTestId("gel-create-move-last").click();
    await expect(laneOrder.nth(1)).toHaveAttribute("data-document-id", secondLaneId);
    await dialog.getByTestId("gel-create-move-up").click();
    await expect(laneOrder.nth(0)).toHaveAttribute("data-document-id", secondLaneId);
    await expect(laneOrder.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(dialog.getByTestId("gel-create-move-up")).toBeDisabled();

    await fileName.fill("Gel 1");
    await dialog.getByTestId("gel-create-submit").click();
    await expect(dialog).toHaveCount(0);

    // A gel tab is a document tab, with a marker lane and two sample lanes.
    await expect(page.getByTestId("gel-tab")).toHaveCount(1);
    await expect(page.getByTestId("gel-tab")).toContainText("Gel 1.gel");
    await assertTabCloseGeometry(page, "gel-tab");
    await expect(page.getByTestId("gel-view")).toBeVisible();
    await expect(page.getByTestId("gel-lane")).toHaveCount(3);
    await expect(sampleLanes(page)).toHaveCount(2);
    await expect(sampleLaneRows(page)).toHaveCount(2);
    await expect(page.getByTestId("gel-figure")).toBeVisible();
    // The dialog's order is the drawn order and the lane ids follow it:
    // lane-sample-1 is the second document (moved first), lane-sample-2 the
    // first. Only the sample lanes are numbered.
    await expect(page.getByTestId("gel-lane-name")).toHaveCount(0);
    await expect(page.getByTestId("gel-lane-marker-label")).toHaveText("MW");
    // Sample lanes carry no band-size label; the ladder keeps its kb labels and
    // the sample numbers stay above the wells.
    await expect(
      page.locator('[data-testid="gel-lane"][data-marker="false"] [data-testid="gel-band-label"]'),
    ).toHaveCount(0);
    await expect(
      page
        .locator('[data-testid="gel-lane"][data-marker="true"] [data-testid="gel-band-label"]')
        .first(),
    ).toHaveText(/^\d+\.\d$/u);
    expect(await drawnLaneIds(page)).toEqual(["marker", "lane-sample-1", "lane-sample-2"]);
    expect(await laneNumbers(page)).toEqual(["1", "2"]);
    // The gel is a document body, not an OVE surface: no workspace pane or
    // OVE view caption is mounted for it.
    await expect(page.getByTestId("workspace-pane")).toHaveCount(0);
    await expect(page.getByTestId("view-caption")).toHaveCount(0);
    // The viewer display rail has no viewer to configure on a gel, so its
    // toggles are disabled instead of editing the hidden molecule tab's map.
    const toolStrip = page.getByRole("navigation", { name: "Viewer display tools" });
    await expect(toolStrip.getByTestId("viewer-tool-features")).toBeDisabled();
    await expect(toolStrip.getByTestId("viewer-tool-locations")).toBeDisabled();

    // An uncut circular source is drawn and labelled supercoiled, one band each.
    await expect(sampleLaneRows(page).nth(0).getByTestId("gel-lane-topology")).toHaveText(
      "Supercoiled",
    );
    await expect(sampleLaneRows(page).nth(1).getByTestId("gel-lane-topology")).toHaveText(
      "Supercoiled",
    );
    expect(await bandSizes(page, "lane-sample-1")).toEqual([PUC19_LENGTH]);
    expect(await bandSizes(page, "lane-sample-2")).toEqual([PUC19_LENGTH]);
    // The lane rows carry the label line; undecomposed uncut lanes get no
    // fragment rows, and the old bottom table is gone.
    await expect(page.getByTestId("gel-fragment-table")).toHaveCount(0);
    await expect(sampleLaneRows(page).nth(0).getByTestId("gel-lane-result")).toHaveText("Uncut");
    await expect(sampleLaneRows(page).nth(0).getByTestId("gel-fragment-row")).toHaveCount(0);

    // The right panel edits the selected lane, and the preview follows both the
    // selected lane and its source snapshot.
    await selectLane(page, "lane-sample-1").click();
    await expect(page.getByTestId("gel-lane-panel-title")).toHaveText("Lane 1:");
    // Panel fields keep their content height; a row-field flex basis would
    // stretch the source field and push the preview far below it.
    const sourceFieldHeight = await page
      .getByTestId("gel-lane-source-select")
      .evaluate((element) => element.parentElement?.getBoundingClientRect().height ?? 0);
    expect(sourceFieldHeight).toBeLessThan(100);
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toHaveAttribute(
      "aria-label",
      /SYNPUC19CV2/u,
    );
    await expect(page.getByTestId("gel-lane-preview")).toHaveAttribute(
      "data-orientation",
      "circular",
    );
    await selectLane(page, "lane-sample-2").click();
    await expect(page.getByTestId("gel-lane-panel-title")).toHaveText("Lane 2:");
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toHaveAttribute(
      "aria-label",
      /Map of SYNPUC19CV:/u,
    );

    // The preview carries the shared circular/linear and Display controls, and
    // the static map follows them. Restore the defaults so the rest of the flow
    // starts from the circled topology.
    const preview = page.getByTestId("gel-lane-preview");
    await expect(preview.getByTestId("plasmid-view-controls")).toBeVisible();
    await page.getByTestId("viewer-orientation-linear").click();
    await expect(preview).toHaveAttribute("data-orientation", "linear");
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toHaveAttribute(
      "data-preview-orientation",
      "linear",
    );
    await page.getByTestId("display-menu-button").click();
    await expect(page.getByTestId("display-menu")).toBeVisible();
    await page.getByTestId("display-item-features").click();
    await expect(preview).toHaveAttribute("data-display-features", "false");
    await page.getByTestId("display-menu-button").click();
    await page.getByTestId("display-item-features").click();
    await expect(preview).toHaveAttribute("data-display-features", "true");
    await page.getByTestId("viewer-orientation-circular").click();
    await expect(preview).toHaveAttribute("data-orientation", "circular");

    // G16h layout. SnapGene has no Info panel beside the gel workspace, so
    // measure the document pane with it closed; the tab still fits one screen
    // with the panel open, but the map gets the width it is meant to have.
    const infoToggle = page.getByRole("button", { name: "Info", exact: true });
    if ((await infoToggle.getAttribute("aria-pressed")) === "true") {
      await infoToggle.click();
    }
    if (WINDOW_SIZE_OVERRIDE === null) {
      const scroll = await page.getByTestId("gel-view").evaluate((element) => ({
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }));
      expect(scroll.scrollHeight).toBeLessThanOrEqual(scroll.clientHeight + 1);
      expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth + 1);
      const gelWidth = await page
        .locator(".gel-view__gel-column")
        .evaluate((element) => element.getBoundingClientRect().width);
      const mapWidth = await page
        .getByTestId("gel-lane-preview-map-canvas")
        .evaluate((element) => element.getBoundingClientRect().width);
      expect(mapWidth).toBeGreaterThan(gelWidth * 1.7);
      expect(mapWidth).toBeGreaterThan(500);
    } else {
      const scroll = await page.getByTestId("gel-view").evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }));
      expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth + 1);
    }

    // Switch lane 1 to the other gel sequence snapshot in one revision; the
    // preview and the lane label follow the new source. Open documents join the
    // same menu when the shell passes them in (see the result's App diff).
    await selectLane(page, "lane-sample-1").click();
    const beforeSource = await gelRevision(page);
    // A keyboard user reaches the closed field and types: the first keystroke
    // starts the filter instead of appending to the selected label, and Escape
    // restores the label with focus still in the field.
    const sourcePicker = page.getByTestId("gel-lane-source-select");
    await sourcePicker.focus();
    await page.keyboard.type("SYN");
    await expect(sourcePicker).toHaveValue("SYN");
    await expect(page.getByTestId("gel-lane-source-select-option").first()).toBeVisible();
    await expect(sourcePicker).toHaveAttribute("aria-activedescendant", /.+/u);
    await page.keyboard.press("Escape");
    await expect(sourcePicker).toHaveValue(/^SYNPUC19CV2 \(2,686 bp\)$/u);
    await expect(sourcePicker).toBeFocused();
    expect(await gelRevision(page)).toBe(beforeSource);
    await chooseSearchOption(
      page,
      "gel-lane-source-select",
      "SYNPUC19CV",
      /^SYNPUC19CV \(2,686 bp\)/u,
    );
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeSource + 1),
    );
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-label")).toHaveValue(
      "SYNPUC19CV",
    );
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toHaveAttribute(
      "aria-label",
      /Map of SYNPUC19CV:/u,
    );
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-result")).toHaveText("Uncut");

    // Cut lane 2 with two enzymes through the right panel. Switching to cut
    // with seeds nothing: the four enzyme fields stay empty, the lane runs
    // uncut (supercoiled) until an enzyme is chosen, and Apply stays disabled.
    await selectLane(page, "lane-sample-2").click();
    const uncutPosition = await attributeOf(
      page.locator('[data-testid="gel-band"][data-lane="lane-sample-2"][data-size="2686"]'),
      "data-position",
    );
    await page.getByTestId("gel-lane-mode").selectOption("digest");
    await expect(page.getByTestId("gel-lane-enzyme-0")).toBeVisible();
    await expect(page.getByTestId("gel-lane-enzyme-0")).toHaveValue("—");
    await expect(page.getByTestId("gel-lane-enzyme-1")).toHaveValue("—");
    await expect(laneRow(page, "lane-sample-2").getByTestId("gel-lane-result")).toHaveText(
      "No enzyme chosen",
    );
    await expect(page.getByTestId("gel-enzyme-hint")).toContainText(
      "until then this lane runs uncut",
    );
    await expect(page.getByTestId("gel-apply-enzymes")).toBeDisabled();
    await expect(laneRow(page, "lane-sample-2").getByTestId("gel-fragment-row")).toHaveCount(0);
    expect(await bandSizes(page, "lane-sample-2")).toEqual([PUC19_LENGTH]);
    await expect(
      page.locator('[data-testid="gel-band"][data-lane="lane-sample-2"]'),
    ).toHaveAttribute("data-band-span", "none");
    await expect(
      page.locator('[data-testid="gel-band"][data-lane="lane-sample-2"]'),
    ).toHaveAttribute("data-position", uncutPosition);

    // Choosing one enzyme makes the lane a linear digest; the picker filters by
    // name and the second field adds the second enzyme. A duplicate is refused
    // by name, and the empty state is named when the typed filter matches
    // nothing.
    await chooseSearchOption(page, "gel-lane-enzyme-0", "Eco", "EcoRI");
    await expect(laneRow(page, "lane-sample-2").getByTestId("gel-lane-result")).toHaveText("EcoRI");
    await expect(page.getByTestId("gel-apply-enzymes")).toBeEnabled();
    await expect(
      page.locator('[data-testid="gel-band"][data-lane="lane-sample-2"]'),
    ).not.toHaveAttribute("data-band-span", "none");
    const firstEnzyme = page.getByTestId("gel-lane-enzyme-1");
    await firstEnzyme.click();
    await firstEnzyme.fill("Xyzzy");
    await expect(page.getByTestId("gel-lane-enzyme-1-empty")).toBeVisible();
    await page.keyboard.press("Escape");
    await chooseSearchOption(page, "gel-lane-enzyme-1", "Eco", "EcoRI");
    await expect(page.getByTestId("gel-lane-message")).toContainText("already in this lane");
    await chooseSearchOption(page, "gel-lane-enzyme-1", "Bam", "BamHI");
    expect(await bandSizes(page, "lane-sample-2")).toEqual([21, 2665]);
    await expect(laneRow(page, "lane-sample-2").getByTestId("gel-lane-result")).toHaveText(
      "EcoRI + BamHI",
    );
    // The fragment rows are numbered by descending size and name the band's
    // own index, so a row and its band select the same fragment.
    const fragmentRows = laneRow(page, "lane-sample-2").getByTestId("gel-fragment-row");
    await expect(fragmentRows).toHaveCount(2);
    expect(await fragmentRowTexts(page, "lane-sample-2")).toEqual(["1. 2,665 bp", "2. 21 bp"]);
    await expect(fragmentRows.nth(0)).toHaveAttribute(
      "aria-label",
      "Select fragment 1 of lane 2, 2,665 bp",
    );
    // Two fields are filled; the other two show the empty marker.
    await expect(page.getByTestId("gel-lane-enzyme-2")).toHaveValue("—");
    await expect(page.getByTestId("gel-lane-enzyme-3")).toHaveValue("—");

    // G16h: the digest band is a button carrying the science fragment span.
    // Clicking it selects the lane and lights that span on the preview without
    // touching the document; a lane-background click clears it.
    const digestBand = page.locator(
      '[data-testid="gel-band"][data-lane="lane-sample-2"][data-size="2665"]',
    );
    const digestSpan = await attributeOf(digestBand, "data-band-span");
    expect(digestSpan).not.toBeNull();
    const previewMap = page.getByTestId("gel-lane-preview-map");
    const beforeBandClick = await gelRevision(page);
    await digestBand.click();
    await expect(previewMap).toHaveAttribute("data-highlight-count", "1");
    await expect(previewMap).toHaveAttribute("data-highlight-spans", digestSpan);
    await expect(fragmentRows.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(fragmentRows.nth(1)).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("gel-fragment-summary")).toHaveText(
      `Lane 2 · Fragment 1 of 2 · 2,665 bp · ${digestSpan}`,
    );
    // The preview is the whole source map: a feature that crosses the selected
    // band's boundary stays drawn. This is the reported defect (a 689 bp band
    // used to render the plasmid with its features stripped).
    await expect
      .poll(async () =>
        page.locator('[data-testid="gel-lane-preview-map"] .veCircularViewFeature').count(),
      )
      .toBeGreaterThan(0);
    await expect
      .poll(async () =>
        page.locator('[data-testid="gel-lane-preview-map"] .veSelectionLayer').count(),
      )
      .toBeGreaterThan(0);
    expect(await gelRevision(page)).toBe(beforeBandClick);
    // The 21 bp row selects its own band, highlight and summary in one click.
    await fragmentRows.nth(1).click();
    await expect(previewMap).toHaveAttribute("data-highlight-count", "1");
    await expect(previewMap).not.toHaveAttribute("data-highlight-spans", digestSpan);
    await expect(fragmentRows.nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("gel-fragment-summary")).toContainText("Fragment 2 of 2 · 21 bp");
    // A lane-background click clears both the band highlight and the row state.
    await page.locator('[data-testid="gel-lane"][data-lane="lane-sample-2"] .gel-lane').click();
    await expect(previewMap).toHaveAttribute("data-highlight-count", "0");
    await expect(fragmentRows.nth(1)).toHaveAttribute("aria-pressed", "false");

    // Apply Enzymes to All Lanes is one revision and every sourced lane follows.
    const beforeApply = await gelRevision(page);
    await page.getByTestId("gel-apply-enzymes").click();
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeApply + 1),
    );
    expect(await bandSizes(page, "lane-sample-1")).toEqual([21, 2665]);
    expect(await bandSizes(page, "lane-sample-2")).toEqual([21, 2665]);
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-result")).toHaveText(
      "EcoRI + BamHI",
    );
    expect(await fragmentRowTexts(page, "lane-sample-1")).toEqual(["1. 2,665 bp", "2. 21 bp"]);

    // amplified by PCR is unavailable for this lane because its pUC19 source
    // snapshot carries no primers; the named reason replaces the old contract
    // blocker now that the core contract supports the mode.
    await expect(page.getByTestId("gel-lane-mode").locator('option[value="pcr"]')).toBeDisabled();
    await expect(page.getByTestId("gel-pcr-reason")).toHaveAttribute(
      "data-blocker-code",
      "gel.pcr-source-primers",
    );
    await expect(page.getByTestId("gel-pcr-reason")).toContainText("two primers");
    await expect(page.getByTestId("gel-primer-1")).toHaveCount(0);
    await expect(page.getByTestId("gel-primer-2")).toHaveCount(0);
    await expect(page.getByTestId("gel-apply-primers")).toHaveCount(0);

    // The gel footer reports the lane count and the migration buffer.
    await expect(page.getByTestId("gel-lane-count")).toHaveText("3 lanes");
    await expect(page.getByTestId("gel-buffer")).toHaveText("TBE");
    await expect(page.getByTestId("gel-buffer-hint")).toContainText(
      "Supercoiled DNA migration simulated using TBE",
    );

    // G16b: the lane list exports and copies the fragment list it computed.
    const fragmentTarget = path.join(workspace.root, "fragments.tsv");
    await setNextSavePath(app, fragmentTarget);
    await expect(page.getByTestId("gel-fragment-export")).toBeEnabled();
    await page.getByTestId("gel-fragment-export").click();
    await expect.poll(() => existsSync(fragmentTarget)).toBe(true);
    const exportedFragments = readFileSync(fragmentTarget, "utf8");
    expect(exportedFragments).toContain("Lane\tSource\tEnzyme(s)\tMode\tFragment (bp)\tTopology\n");
    expect(exportedFragments.endsWith("\n")).toBe(true);
    expect(exportedFragments).not.toContain("\r");
    const fragmentLines = exportedFragments.trimEnd().split("\n");
    expect(fragmentLines.length).toBeGreaterThan(1);
    expect(fragmentLines.every((line) => line.split("\t").length === 6)).toBe(true);
    expect(exportedFragments).toContain("EcoRI, BamHI\tDigest\t2,665\t");
    await expect(page.getByTestId("gel-fragment-reason")).toHaveCount(0);

    // Copy writes the same plan to the real system clipboard.
    await expect(page.getByTestId("gel-fragment-copy")).toBeEnabled();
    await page.getByTestId("gel-fragment-copy").click();
    await expect.poll(async () => clipboardText(app)).toBe(exportedFragments);
    await expect(page.getByTestId("status-message")).toContainText("Copied");

    // Buffer, agarose and marker changes reach the figure and re-render it.
    const largeBand = page.locator(
      '[data-testid="gel-band"][data-lane="lane-sample-2"][data-size="2665"]',
    );
    const tbePosition = await attributeOf(largeBand, "data-position");
    expect(tbePosition).not.toBeNull();
    await page.getByTestId("gel-buffer").click();
    await expect(page.getByTestId("gel-buffer")).toHaveText("TAE");
    await expect(largeBand).not.toHaveAttribute("data-position", tbePosition);
    await page.getByTestId("gel-buffer").click();
    await expect(page.getByTestId("gel-buffer")).toHaveText("TBE");
    await expect(largeBand).toHaveAttribute("data-position", tbePosition);
    await page.getByTestId("gel-agarose").fill("1.5");
    await expect(largeBand).not.toHaveAttribute("data-position", tbePosition);
    await page.getByTestId("gel-agarose").fill("1");
    await expect(largeBand).toHaveAttribute("data-position", tbePosition);
    // The ladder's kb labels are the only band labels the figure draws, and a
    // ladder change reaches the figure without any sample name.
    const markerLadderLabels = page.locator(
      '[data-testid="gel-lane"][data-marker="true"] [data-testid="gel-band-label"]',
    );
    await expect(markerLadderLabels.first()).toHaveText(/^\d+(\.\d)?$/u);
    await expect(page.getByTestId("gel-lane-marker-label")).toHaveText("MW");
    await expect(page.getByTestId("gel-lane-name")).toHaveCount(0);
    const markerSizes = (await bandSizes(page, "marker")).join(",");
    const ladderPicker = page.getByTestId("gel-ladder");
    await ladderPicker.click();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => (await bandSizes(page, "marker")).join(","))
      .not.toBe(markerSizes);
    await chooseSearchOption(page, "gel-ladder", "1 kb", "1 kb DNA Ladder");
    await expect.poll(async () => (await bandSizes(page, "marker")).join(",")).toBe(markerSizes);

    // G16 lane-list gestures. Selecting a lane is a control, not a colour: the
    // number button is pressed and the row carries aria-current.
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-1", "lane-sample-2"]);
    await selectLane(page, "lane-sample-2").click();
    await expect(laneRow(page, "lane-sample-2")).toHaveAttribute("aria-current", "true");
    await expect(laneRow(page, "lane-sample-2").getByTestId("gel-lane-select")).toHaveText("2");

    // Each of the four Move arrows reorders the list and the drawn figure in
    // the same commit, with the moved row staying selected.
    const beforeMove = await gelRevision(page);
    await page.getByTestId("gel-lane-move-left").click();
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeMove + 1),
    );
    await expect(page.getByTestId("gel-view-name")).toContainText("unsaved changes");
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-2", "lane-sample-1"]);
    expect(await drawnLaneIds(page)).toEqual(["marker", "lane-sample-2", "lane-sample-1"]);

    await page.getByTestId("gel-lane-move-first").click();
    expect(await laneRowIds(page)).toEqual(["lane-sample-2", "lane-marker", "lane-sample-1"]);
    expect(await drawnLaneIds(page)).toEqual(["lane-sample-2", "marker", "lane-sample-1"]);
    await expect(laneRow(page, "lane-sample-2")).toHaveAttribute("aria-current", "true");
    expect(await laneNumbers(page)).toEqual(["1", "2"]);

    await page.getByTestId("gel-lane-move-right").click();
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-2", "lane-sample-1"]);
    expect(await drawnLaneIds(page)).toEqual(["marker", "lane-sample-2", "lane-sample-1"]);

    await page.getByTestId("gel-lane-move-last").click();
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-1", "lane-sample-2"]);
    expect(await drawnLaneIds(page)).toEqual(["marker", "lane-sample-1", "lane-sample-2"]);

    await page.getByTestId("gel-lane-move-left").click();
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-2", "lane-sample-1"]);
    expect(await drawnLaneIds(page)).toEqual(["marker", "lane-sample-2", "lane-sample-1"]);
    await expect(page.getByTestId("gel-lane-move-last")).toBeEnabled();

    const beforeKeyboard = await gelRevision(page);
    await page.keyboard.press("Alt+ArrowRight");
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeKeyboard + 1),
    );
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-1", "lane-sample-2"]);
    const beforeKeyboardBack = await gelRevision(page);
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeKeyboardBack + 1),
    );
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-2", "lane-sample-1"]);

    const beforePlainArrow = await gelRevision(page);
    await page.keyboard.press("ArrowRight");
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-2", "lane-sample-1"]);
    expect(await gelRevision(page)).toBe(beforePlainArrow);

    // Alt+Arrow inside a text field stays text navigation: no reorder, no
    // revision. The handler only owns the gesture outside editable controls.
    const labelField = laneRow(page, "lane-sample-2").getByTestId("gel-lane-label");
    await labelField.click();
    await expect(labelField).toBeFocused();
    const beforeFieldAlt = await gelRevision(page);
    await page.keyboard.press("Alt+ArrowLeft");
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-2", "lane-sample-1"]);
    expect(await gelRevision(page)).toBe(beforeFieldAlt);

    // Duplicate inserts the copy directly after its source and selects it. The
    // right panel shows the copy's mode and enzyme fields.
    const sourceLabel = await laneRow(page, "lane-sample-2")
      .getByTestId("gel-lane-label")
      .inputValue();
    const beforeDuplicate = await gelRevision(page);
    await page.getByTestId("gel-lane-duplicate").click();
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeDuplicate + 1),
    );
    expect(await laneRowIds(page)).toEqual([
      "lane-marker",
      "lane-sample-2",
      "lane-sample-2-copy",
      "lane-sample-1",
    ]);
    const copyRow = laneRow(page, "lane-sample-2-copy");
    await expect(copyRow).toHaveAttribute("aria-current", "true");
    await expect(copyRow.getByTestId("gel-lane-label")).toHaveValue(`${sourceLabel} copy`);
    await expect(page.getByTestId("gel-lane-mode")).toHaveValue("digest");
    await expect(page.getByTestId("gel-lane-enzyme-0")).toHaveValue("EcoRI");
    await expect(page.getByTestId("gel-lane-enzyme-1")).toHaveValue("BamHI");
    await expect(page.getByTestId("gel-lane-count")).toHaveText("4 lanes");

    // Clearing every enzyme is allowed and leaves a saved cut-with lane with no
    // enzyme: it runs uncut, reads `No enzyme chosen`, and Apply stays disabled.
    await page.getByTestId("gel-lane-mode").selectOption("uncut");
    await page.getByTestId("gel-lane-mode").selectOption("digest");
    await expect(page.getByTestId("gel-lane-enzyme-0")).toHaveValue("—");
    await expect(copyRow.getByTestId("gel-lane-result")).toHaveText("No enzyme chosen");
    await expect(copyRow.getByTestId("gel-fragment-row")).toHaveCount(0);
    await expect(page.getByTestId("gel-apply-enzymes")).toBeDisabled();

    // Clear removes the selected sample lane and leaves the digest copy alone.
    await selectLane(page, "lane-sample-1").click();
    const beforeClear = await gelRevision(page);
    await page.getByTestId("gel-lane-clear").click();
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeClear + 1),
    );
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-2", "lane-sample-2-copy"]);
    await expect(sampleLanes(page)).toHaveCount(2);
    await expect(page.getByTestId("gel-view-name")).toContainText("unsaved changes");

    // Save writes the .sdna project container.
    await setNextSavePath(app, workspace.gelTarget);
    await page.getByTestId("gel-save").click();
    await expect(page.getByTestId("gel-view-name")).toContainText("saved");
    await expect(page.getByTestId("gel-save-message")).toHaveCount(0);
    // A clean Save is a no-op, not a false stale-revision refusal.
    await expect(page.getByTestId("gel-save")).toBeDisabled();
    // The shell's Ctrl+S closure must see the saved revision too: a stale
    // handler would post the pre-save copy and provoke a stale-revision
    // refusal from the main process.
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("gel-save-message")).toHaveCount(0);
    // An edit after the save makes the point sharper: Ctrl+S must save the
    // current revision, not the document captured when the tab opened.
    await page.getByTestId("gel-buffer").click();
    await expect(page.getByTestId("gel-buffer")).toHaveText("TAE");
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("gel-save-message")).toHaveCount(0);
    await expect(page.getByTestId("gel-view-name")).toContainText("saved");
    await page.getByTestId("gel-buffer").click();
    await expect(page.getByTestId("gel-buffer")).toHaveText("TBE");
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("gel-save-message")).toHaveCount(0);

    // A standalone .gel path is refused by name and points at the project format.
    await setNextSavePath(app, path.join(workspace.root, "standalone.gel"));
    await page.getByTestId("gel-save-as").click();
    const refusal = page.getByTestId("gel-save-message");
    await expect(refusal).toBeVisible();
    await expect(refusal).toContainText("Standalone .gel");
    await expect(refusal).toContainText(".sdna");

    // A molecule command on the gel tab is refused by name, not run.
    await page.keyboard.press("Control+t");
    const gestureRefusal = page.getByTestId("annotation-gesture-refusal");
    await expect(gestureRefusal).toBeVisible();
    await expect(page.getByTestId("annotation-gesture-refusal-message")).toContainText(
      "agarose gel",
    );
    await expect(page.getByTestId("annotation-gesture-refusal-message")).toContainText(
      "Molecule commands",
    );
    await page.getByTestId("annotation-gesture-refusal-dismiss").click();
    await expect(gestureRefusal).toHaveCount(0);

    // Primer, enzyme and edit commands are refused by name too, not silently
    // executed on the last molecule tab.
    for (const [accelerator, command] of [
      ["Control+r", "Add Primer"],
      ["Control+e", "Enzyme commands"],
      ["Control+z", "Undo"],
    ] as const) {
      await page.keyboard.press(accelerator);
      await expect(gestureRefusal).toBeVisible();
      await expect(page.getByTestId("annotation-gesture-refusal-message")).toContainText(command);
      await page.getByTestId("annotation-gesture-refusal-dismiss").click();
      await expect(gestureRefusal).toHaveCount(0);
    }

    // The Flip shortcut is a molecule command too: it is refused by name on the
    // gel tab and must not silently reverse-complement the last molecule tab.
    await page.keyboard.press("Control+Alt+ArrowLeft");
    const flipRefusal = page.getByTestId("annotation-gesture-refusal");
    await expect(flipRefusal).toBeVisible();
    await expect(page.getByTestId("annotation-gesture-refusal-message")).toContainText(
      "Reverse Complement",
    );
    await page.getByTestId("annotation-gesture-refusal-dismiss").click();
    await expect(flipRefusal).toHaveCount(0);
    await expect(page.getByTestId("gel-view")).toBeVisible();
    await expect(page.getByTestId("document-tab-dirty")).toHaveCount(2);
    await expect(page.getByTestId("document-tab-dirty").nth(0)).toHaveAttribute(
      "data-dirty",
      "false",
    );
    await expect(page.getByTestId("document-tab-dirty").nth(1)).toHaveAttribute(
      "data-dirty",
      "false",
    );

    // The molecule tab still behaves: select it and its map is mounted.
    await page.getByTestId("document-tab").first().click();
    await expect(page.getByTestId("gel-view")).toHaveCount(0);
    await expect(page.getByTestId("view-caption")).toContainText("Map view");
    await expect(page.getByTestId("view-caption")).toContainText("SYNPUC19CV");
    await page.getByTestId("gel-tab").click();
    await expect(page.getByTestId("gel-view")).toBeVisible();

    // Lanes are self-contained snapshots: closing every source molecule tab
    // must not change or break the gel, including its digest bands and the
    // snapshot preview.
    await page.getByTestId("document-tab").first().click();
    await expect(page.getByTestId("document-close")).toBeEnabled();
    await page.getByTestId("document-close").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await page.getByTestId("document-close").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await page.getByTestId("gel-tab").click();
    await expect(page.getByTestId("gel-view")).toBeVisible();
    expect(await bandSizes(page, "lane-sample-2")).toEqual([21, 2665]);
    await selectLane(page, "lane-sample-2").click();
    await expect(page.getByTestId("gel-lane-preview-snapshot")).toBeVisible();
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toHaveAttribute(
      "aria-label",
      /Map of SYNPUC19CV:/u,
    );

    await forceExit(app);

    // Reopen the saved project from disk: the same gel tab and lane digest return.
    ({ app, page } = await launchGelApp(workspace));
    await setNextOpenPath(app, workspace.gelTarget);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("gel-tab")).toHaveCount(1);
    await expect(page.getByTestId("gel-tab")).toContainText("Gel 1.gel");
    await expect(page.getByTestId("gel-view")).toBeVisible();
    await expect(page.getByTestId("gel-view-name")).toContainText("saved");
    await expect(sampleLanes(page)).toHaveCount(2);
    // The move, duplicate and clear survived one Save and a reopen.
    expect(await laneRowIds(page)).toEqual(["lane-marker", "lane-sample-2", "lane-sample-2-copy"]);
    expect(await drawnLaneIds(page)).toEqual(["marker", "lane-sample-2", "lane-sample-2-copy"]);
    await expect(laneRow(page, "lane-sample-2-copy").getByTestId("gel-lane-label")).toHaveValue(
      `${sourceLabel} copy`,
    );
    await expect(page.getByTestId("gel-ladder")).toHaveValue("1 kb DNA Ladder");
    await expect(page.getByTestId("gel-buffer")).toHaveText("TBE");
    await expect(page.getByTestId("gel-lane-count")).toHaveText("3 lanes");
    await selectLane(page, "lane-sample-2").click();
    await expect(page.getByTestId("gel-lane-mode")).toHaveValue("digest");
    await expect(page.getByTestId("gel-lane-enzyme-0")).toHaveValue("EcoRI");
    await expect(page.getByTestId("gel-lane-enzyme-1")).toHaveValue("BamHI");
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toHaveAttribute(
      "aria-label",
      /Map of SYNPUC19CV:/u,
    );
    expect(await bandSizes(page, "lane-sample-2")).toEqual([21, 2665]);
    await expect(laneRow(page, "lane-sample-2").getByTestId("gel-lane-result")).toHaveText(
      "EcoRI + BamHI",
    );

    // The cut-with lane saved with no enzyme reopens in that same state.
    await selectLane(page, "lane-sample-2-copy").click();
    await expect(page.getByTestId("gel-lane-mode")).toHaveValue("digest");
    await expect(page.getByTestId("gel-lane-enzyme-0")).toHaveValue("—");
    await expect(laneRow(page, "lane-sample-2-copy").getByTestId("gel-lane-result")).toHaveText(
      "No enzyme chosen",
    );
    await expect(laneRow(page, "lane-sample-2-copy").getByTestId("gel-fragment-row")).toHaveCount(
      0,
    );
    expect(await bandSizes(page, "lane-sample-2-copy")).toEqual([PUC19_LENGTH]);

    // The marker is a lane like any other: moving it reorders the drawn gel,
    // not just the list, and one gesture is one revision.
    const beforeMarkerMove = await gelRevision(page);
    await selectLane(page, "lane-marker").click();
    await expect(page.getByTestId("gel-lane-panel-title")).toHaveText("MW Marker");
    await page.getByTestId("gel-lane-move-last").click();
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeMarkerMove + 1),
    );
    expect(await laneRowIds(page)).toEqual(["lane-sample-2", "lane-sample-2-copy", "lane-marker"]);
    expect(await drawnLaneIds(page)).toEqual(["lane-sample-2", "lane-sample-2-copy", "marker"]);
    await expect(page.getByTestId("gel-lane-name")).toHaveCount(0);
    await expect(page.getByTestId("gel-lane-marker-label")).toHaveText("MW");
    expect(await laneNumbers(page)).toEqual(["1", "2"]);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * G16g: a lane sourced from a document with primers is amplified by PCR. The
 * pair is snapshotted with the lane, the science operation produces exactly one
 * amplicon band, Apply Primers to All copies the pair in one revision, and the
 * saved project reopens with the mode, pair and band intact without the source
 * document being open.
 */
test("amplifies a PCR lane, applies the pair to all lanes and reopens the band", async () => {
  const workspace = createWorkspace();
  let { app, page } = await launchGelApp(workspace);
  try {
    await openFile(page, app, PRIMER_FIXTURE, 1);
    await openFile(page, app, workspace.firstTarget, 2);
    await chooseGelCommand(page);
    const dialog = page.getByTestId("gel-create-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-open").click();
    await dialog.getByRole("menuitem", { name: /240 bp/u }).click();
    await dialog.getByRole("menuitem", { name: /^SYNPUC19CV \(/u }).click();
    await dialog.getByTestId("gel-create-submit").click();
    await expect(dialog).toHaveCount(0);
    await expect(sampleLanes(page)).toHaveCount(2);

    // The primer fixture lane offers PCR; the pUC19 lane has no primer snapshot
    // and says why by name instead of offering an unusable mode.
    await selectLane(page, "lane-sample-1").click();
    await expect(page.getByTestId("gel-lane-mode").locator('option[value="pcr"]')).toBeEnabled();
    await expect(page.getByTestId("gel-pcr-reason")).toHaveCount(0);
    await selectLane(page, "lane-sample-2").click();
    await expect(page.getByTestId("gel-lane-mode").locator('option[value="pcr"]')).toBeDisabled();
    await expect(page.getByTestId("gel-pcr-reason")).toHaveAttribute(
      "data-blocker-code",
      "gel.pcr-source-primers",
    );
    await expect(page.getByTestId("gel-pcr-reason")).toContainText("two primers");

    // Switching to amplified by PCR seeds the snapshotted pair, clears the
    // enzymes and draws exactly one band: the 60 bp amplicon, not the 240 bp
    // template.
    await selectLane(page, "lane-sample-1").click();
    const beforePcr = await gelRevision(page);
    await page.getByTestId("gel-lane-mode").selectOption("pcr");
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforePcr + 1),
    );
    await expect(page.getByTestId("gel-pcr")).toBeVisible();
    await expect(page.getByTestId("gel-primer-1")).toHaveValue("fwd primer");
    await expect(page.getByTestId("gel-primer-2")).toHaveValue("rev primer");
    await expect.poll(async () => bandSizes(page, "lane-sample-1")).toEqual([PCR_AMPLICON_LENGTH]);
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-result")).toHaveText(
      "fwd primer + rev primer",
    );
    expect(await fragmentRowTexts(page, "lane-sample-1")).toEqual(["1. 60 bp"]);
    // A PCR lane has no topology badge and no digestion fragment list of its own
    // beyond the single amplicon row.
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-topology")).toHaveCount(0);

    // G16h: the PCR band carries the amplicon span between the two binding
    // sites and lights it on the lane map; selecting another lane moves the
    // preview and clears the highlight.
    const pcrBand = page.locator(
      '[data-testid="gel-band"][data-lane="lane-sample-1"][data-size="60"]',
    );
    await expect(pcrBand).toHaveAttribute("data-band-span", "10-70");
    const pcrPreviewMap = page.getByTestId("gel-lane-preview-map");
    const beforePcrBandClick = await gelRevision(page);
    await pcrBand.click();
    await expect(pcrPreviewMap).toHaveAttribute("data-highlight-count", "1");
    await expect(pcrPreviewMap).toHaveAttribute("data-highlight-spans", "10-70");
    await expect
      .poll(async () =>
        page.locator('[data-testid="gel-lane-preview-map"] .veSelectionLayer').count(),
      )
      .toBeGreaterThan(0);
    expect(await gelRevision(page)).toBe(beforePcrBandClick);
    await selectLane(page, "lane-sample-2").click();
    await expect(page.getByTestId("gel-lane-panel-title")).toHaveText("Lane 2:");
    await expect(pcrPreviewMap).toHaveAttribute("data-highlight-count", "0");
    await selectLane(page, "lane-sample-1").click();
    await expect(page.getByTestId("gel-lane-panel-title")).toHaveText("Lane 1:");

    // The primer picker filters by name and shows the primer sequence.
    const primerOne = page.getByTestId("gel-primer-1");
    await primerOne.click();
    await primerOne.fill("rev");
    await expect(page.getByTestId("gel-primer-1-option")).toHaveCount(1);
    await expect(page.getByTestId("gel-primer-1-option")).toContainText("CCTATTTACTATGCGGGCCA");
    await page.keyboard.press("Escape");

    // The same primer cannot fill both slots; the refusal names the pair, and
    // the committed pair and band stay unchanged.
    const beforeDuplicatePair = await gelRevision(page);
    await chooseSearchOption(page, "gel-primer-2", "fwd", "fwd primer");
    await expect(page.getByTestId("gel-lane-message")).toContainText("already the other primer");
    await expect(page.getByTestId("gel-primer-2")).toHaveValue("rev primer");
    expect(await gelRevision(page)).toBe(beforeDuplicatePair);
    await expect.poll(async () => bandSizes(page, "lane-sample-1")).toEqual([PCR_AMPLICON_LENGTH]);
    // A choosable search result does commit: pick the current Primer 1 again.
    await chooseSearchOption(page, "gel-primer-1", "fwd", "fwd primer");
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeDuplicatePair + 1),
    );
    await expect(page.getByTestId("gel-primer-1")).toHaveValue("fwd primer");

    // Duplicate the PCR lane, take the copy back to Uncut, then apply the pair
    // to all: the copy receives it in one revision and the pUC19 lane without
    // primers is left untouched and counted.
    await page.getByTestId("gel-lane-duplicate").click();
    const copyRow = laneRow(page, "lane-sample-1-copy");
    await expect(copyRow).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("gel-lane-mode")).toHaveValue("pcr");
    await page.getByTestId("gel-lane-mode").selectOption("uncut");
    await expect(page.getByTestId("gel-pcr")).toHaveCount(0);
    await expect.poll(async () => bandSizes(page, "lane-sample-1-copy")).toEqual([240]);

    await selectLane(page, "lane-sample-1").click();
    const beforeApply = await gelRevision(page);
    await page.getByTestId("gel-apply-primers").click();
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeApply + 1),
    );
    await expect(page.getByTestId("gel-lane-message")).toContainText("Applied");
    await expect(page.getByTestId("gel-lane-message")).toContainText(
      "1 lane has no such primer pair",
    );
    await expect
      .poll(async () => bandSizes(page, "lane-sample-1-copy"))
      .toEqual([PCR_AMPLICON_LENGTH]);
    await expect.poll(async () => bandSizes(page, "lane-sample-2")).toEqual([PUC19_LENGTH]);
    await expect(laneRow(page, "lane-sample-1-copy").getByTestId("gel-lane-result")).toHaveText(
      "fwd primer + rev primer",
    );
    expect(await fragmentRowTexts(page, "lane-sample-1-copy")).toEqual(["1. 60 bp"]);

    // Save and reopen the project: the pcr mode, pair and one band come back
    // from the lane snapshot, with no source molecule tab open.
    await setNextSavePath(app, workspace.gelTarget);
    await page.getByTestId("gel-save").click();
    await expect(page.getByTestId("gel-view-name")).toContainText("saved");
    await forceExit(app);

    ({ app, page } = await launchGelApp(workspace));
    await setNextOpenPath(app, workspace.gelTarget);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("gel-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await expect(sampleLanes(page)).toHaveCount(3);
    await selectLane(page, "lane-sample-1").click();
    await expect(page.getByTestId("gel-lane-mode")).toHaveValue("pcr");
    await expect(page.getByTestId("gel-primer-1")).toHaveValue("fwd primer");
    await expect(page.getByTestId("gel-primer-2")).toHaveValue("rev primer");
    // The two primer options come from the lane snapshot.
    const reopenedPrimer = page.getByTestId("gel-primer-1");
    await reopenedPrimer.click();
    await expect(page.getByTestId("gel-primer-1-option")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect.poll(async () => bandSizes(page, "lane-sample-1")).toEqual([PCR_AMPLICON_LENGTH]);
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-result")).toHaveText(
      "fwd primer + rev primer",
    );
    expect(await fragmentRowTexts(page, "lane-sample-1")).toEqual(["1. 60 bp"]);
    await expect
      .poll(async () => bandSizes(page, "lane-sample-1-copy"))
      .toEqual([PCR_AMPLICON_LENGTH]);
    await expect.poll(async () => bandSizes(page, "lane-sample-2")).toEqual([PUC19_LENGTH]);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the gel layout stays on one screen at 1600x1000", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchGelApp(workspace);
  try {
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1600, 1000);
    });
    await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeGreaterThan(1500);

    await openFile(page, app, workspace.firstTarget, 1);
    await chooseGelCommand(page);
    const dialog = page.getByTestId("gel-create-dialog");
    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-open").click();
    await dialog.getByTestId("gel-create-open-document").first().click();
    await dialog.getByTestId("gel-create-submit").click();
    await expect(page.getByTestId("gel-view")).toBeVisible();
    await page.locator('[data-testid="gel-lane-row"][data-kind="sample"]').first().click();
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toBeVisible();

    const layout = await page.evaluate(() => {
      const view = document.querySelector('[data-testid="gel-view"]');
      const gel = document.querySelector(".gel-view__gel-column");
      const map = document.querySelector('[data-testid="gel-lane-preview-map-canvas"]');
      if (view === null || gel === null || map === null) return null;
      return {
        scrollHeight: view.scrollHeight,
        clientHeight: view.clientHeight,
        scrollWidth: view.scrollWidth,
        clientWidth: view.clientWidth,
        gelWidth: gel.getBoundingClientRect().width,
        mapWidth: map.getBoundingClientRect().width,
      };
    });
    expect(layout).not.toBeNull();
    if (layout === null) return;
    expect(layout.scrollHeight).toBeLessThanOrEqual(layout.clientHeight + 1);
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
    expect(layout.mapWidth).toBeGreaterThan(layout.gelWidth * 1.7);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("Choose Sequence Files opens DNA and adds it to the gel sequence list", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchGelApp(workspace);
  try {
    await openFile(page, app, workspace.firstTarget, 1);
    await chooseGelCommand(page);
    const dialog = page.getByTestId("gel-create-dialog");
    await expect(dialog).toBeVisible();

    // Choose one row so the list has state that an open must not disturb.
    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-open").click();
    await dialog.getByTestId("gel-create-open-document").first().click();
    const laneOrder = dialog.getByTestId("gel-create-lane");
    await expect(laneOrder).toHaveCount(1);

    // Choose Sequence Files… opens the file and adds that document to the list
    // automatically; the dialog stays open and the first row is untouched.
    await setNextOpenPath(app, workspace.secondTarget);
    await dialog.getByTestId("gel-create-choose-files").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(dialog).toBeVisible();
    await expect(laneOrder).toHaveCount(2);
    await expect(laneOrder.nth(0)).toContainText("SYNPUC19CV");
    await expect(laneOrder.nth(1)).toContainText("SYNPUC19CV2");
    await expect(laneOrder.nth(1)).toHaveAttribute("aria-pressed", "true");

    // Cancelling the picker is a no-op for the dialog and its list. The open
    // closed the chooser menu, so reopen it for the second Choose Sequence Files.
    await setNextOpenPath(app, null);
    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-files").click();
    await expect(dialog).toBeVisible();
    await expect(laneOrder).toHaveCount(2);
    await expect(laneOrder.nth(0)).toContainText("SYNPUC19CV");
    await expect(laneOrder.nth(1)).toContainText("SYNPUC19CV2");

    // A multi-record file opens the record chooser above the gel dialog. The
    // chooser must be usable, and its records become candidates, not gel rows.
    await setNextOpenPath(app, workspace.multiTarget);
    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-files").click();
    const chooser = page.getByTestId("record-chooser");
    await expect(chooser).toBeVisible();
    await expect(chooser).toContainText("many.fasta");
    // The gel dialog is parked: it keeps its state but yields the screen and
    // focus to the chooser until the records are opened.
    await expect(dialog).toBeHidden();
    expect(await chooser.evaluate((element) => element.contains(document.activeElement))).toBe(
      true,
    );
    await page.getByTestId("record-chooser-open").click();
    await expect(chooser).toHaveCount(0);
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await expect(laneOrder).toHaveCount(2);
    await expect(laneOrder.nth(1)).toContainText("SYNPUC19CV2");

    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-open").click();
    await expect(dialog.getByTestId("gel-create-open-document")).toHaveCount(2);
    await expect(
      dialog.getByTestId("gel-create-open-document").filter({ hasText: /^first \(/u }),
    ).toHaveCount(1);
    await expect(
      dialog.getByTestId("gel-create-open-document").filter({ hasText: /^second \(/u }),
    ).toHaveCount(1);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("closes a gel from its own close control and returns to the molecule", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchGelApp(workspace);
  try {
    await openFile(page, app, workspace.firstTarget, 1);
    await chooseGelCommand(page);
    const dialog = page.getByTestId("gel-create-dialog");
    await dialog.getByTestId("gel-create-name").fill("Gel close");
    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-open").click();
    await dialog.getByTestId("gel-create-open-document").first().click();
    await dialog.getByTestId("gel-create-submit").click();
    await expect(page.getByTestId("gel-view")).toBeVisible();

    // The gel carries its own named close control, next to the molecule's.
    const gelClose = page.getByTestId("gel-tab-close");
    await expect(gelClose).toHaveCount(1);
    await expect(gelClose).toHaveAccessibleName("Close Gel close.gel");
    await expect(gelClose).toHaveAttribute("tabindex", "-1");
    await expect(page.getByTestId("document-tab-close")).toHaveCount(1);
    await assertTabCloseGeometry(page, "gel-tab");
    await assertTabCloseGeometry(page, "document-tab");

    // Closing the active gel clears it and leaves the molecule active.
    await gelClose.click();
    await expect(page.getByTestId("gel-tab")).toHaveCount(0);
    await expect(page.getByTestId("gel-view")).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).toHaveAttribute("aria-selected", "true");

    // Ctrl+W still closes the active molecule and shows the empty state.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await expect(page.getByTestId("document-tabs-empty")).toContainText("No documents open");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a lane source opens from the recent list and from the ordinary picker", async () => {
  const workspace = createWorkspace();
  // A third file is on disk but not open, so Browse has something new to open.
  const thirdTarget = path.join(workspace.root, "third-file.gb");
  writeFileSync(
    thirdTarget,
    readFileSync(PUC19_FIXTURE, "utf8").replace(/^LOCUS\s+\S+/u, "LOCUS       THIRDFILE"),
  );
  const { app, page } = await launchGelApp(workspace);
  try {
    // Two open molecules give the recent list a second entry to choose.
    await openFile(page, app, workspace.firstTarget, 1);
    await openFile(page, app, workspace.secondTarget, 2);
    await chooseGelCommand(page);
    const dialog = page.getByTestId("gel-create-dialog");
    await dialog.getByTestId("gel-create-choose").click();
    await dialog.getByTestId("gel-create-choose-open").click();
    await dialog
      .getByTestId("gel-create-open-document")
      .filter({ hasText: /^SYNPUC19CV \(/u })
      .click();
    await dialog.getByTestId("gel-create-submit").click();
    await expect(page.getByTestId("gel-view")).toBeVisible();
    await selectLane(page, "lane-sample-1").click();
    await expect(page.getByTestId("gel-lane-panel-title")).toHaveText("Lane 1:");

    // The recent files are rows of the source field, named after the file and
    // described by the format the store recorded, not one disabled placeholder.
    const source = page.getByTestId("gel-lane-source-select");
    await source.click();
    const recentRows = page.locator(
      '[data-testid="gel-lane-source-select-option"][data-group="Recent DNA files"]',
    );
    await expect(recentRows).toHaveCount(2);
    const secondRecentRow = recentRows.filter({ hasText: "SYNPUC19CV2" });
    await expect(secondRecentRow).toHaveCount(1);
    await expect(secondRecentRow).toContainText("GenBank (.gb)");
    await page.keyboard.press("Escape");

    const beforeRecent = await gelRevision(page);
    // The store's ordinary recent path opens the document tab; the lane takes
    // that document's snapshot. This file is already open, so the open focuses
    // that tab instead of adding a duplicate.
    await chooseSourceValue(page, "gel-lane-source-select", "SYNPUC19CV2", "recent:");
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    // One recent choice is one revision; the lane takes the snapshot.
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeRecent + 1),
    );
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-label")).toHaveValue(
      "SYNPUC19CV2",
    );
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toHaveAttribute(
      "aria-label",
      /SYNPUC19CV2/u,
    );
    // The gel tab keeps its selected lane and stays on screen across the open.
    await expect(page.getByTestId("gel-view")).toBeVisible();
    await expect(page.getByTestId("gel-lane-panel-title")).toHaveText("Lane 1:");
    await expect(page.locator('[data-testid="gel-lane-row"][data-kind="marker"]')).toHaveCount(1);
    await expect(sampleLaneRows(page)).toHaveCount(1);

    // Browse… is the ordinary file picker: it opens the file and snapshots it.
    const beforeBrowse = await gelRevision(page);
    await setNextOpenPath(app, thirdTarget);
    await chooseSearchOption(page, "gel-lane-source-select", "Browse", "Browse…");
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeBrowse + 1),
    );
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-label")).toHaveValue(
      "THIRDFILE",
    );
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toHaveAttribute(
      "aria-label",
      /THIRDFILE/u,
    );

    // The recent list is live: the file the picker just opened is offered by
    // name and format, so the menu follows the store without a restart.
    await source.click();
    await expect(recentRows).toHaveCount(3);
    const thirdRecentRow = recentRows.filter({ hasText: "THIRDFILE" });
    await expect(thirdRecentRow).toHaveCount(1);
    await expect(thirdRecentRow).toContainText("GenBank (.gb)");
    await page.keyboard.press("Escape");

    // A recent entry whose file is gone refuses by name and leaves the lane,
    // the revision and the tab strip exactly as they were. Close the still-open
    // source first: an already-open file is focused, not re-read, so the
    // missing-file refusal is only reachable once no session holds the path.
    await page.getByRole("button", { name: "Close THIRDFILE" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    rmSync(thirdTarget, { force: true });
    const beforeMissing = await gelRevision(page);
    await chooseSourceValue(page, "gel-lane-source-select", "THIRDFILE", "recent:");
    await expect(page.getByTestId("status-message")).toContainText(
      "The selected file does not exist",
    );
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeMissing),
    );
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-label")).toHaveValue(
      "THIRDFILE",
    );

    // A cancelled picker changes nothing: no revision, no tab.
    const beforeCancel = await gelRevision(page);
    await setNextOpenPath(app, null);
    await chooseSearchOption(page, "gel-lane-source-select", "Browse", "Browse…");
    await page.waitForTimeout(250);
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeCancel),
    );
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-label")).toHaveValue(
      "THIRDFILE",
    );

    // A multi-record file keeps the record chooser; the record the user opens
    // is the one the lane takes.
    const beforeRecords = await gelRevision(page);
    await setNextOpenPath(app, workspace.multiTarget);
    await chooseSearchOption(page, "gel-lane-source-select", "Browse", "Browse…");
    const chooser = page.getByTestId("record-chooser");
    await expect(chooser).toBeVisible();
    await expect(chooser).toContainText("many.fasta");
    // The chooser starts with every readable record ticked. Keep only the
    // second record, so the lane proves it takes the record the user chose
    // instead of the file's first record.
    await expect(page.getByTestId("record-checkbox-0")).toBeChecked();
    await expect(page.getByTestId("record-checkbox-1")).toBeChecked();
    await page.getByTestId("record-checkbox-0").click();
    await expect(page.getByTestId("record-checkbox-0")).not.toBeChecked();
    await page.getByTestId("record-chooser-open").click();
    await expect(chooser).toHaveCount(0);
    await expect(page.getByTestId("gel-view")).toHaveAttribute(
      "data-revision",
      String(beforeRecords + 1),
    );
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-label")).toHaveValue(
      "second",
    );
    // The chosen record's own length, topology and name are what the lane
    // snapshotted, not the first record's.
    await expect(laneRow(page, "lane-sample-1").getByTestId("gel-lane-topology")).toHaveText(
      "Linear source",
    );
    await expect(page.getByTestId("gel-lane-preview-map-canvas")).toHaveAttribute(
      "aria-label",
      /second: 8 bp linear/u,
    );
    // One record opened: one new tab, and the gel stays selected.
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    await expect(page.getByTestId("gel-lane-panel-title")).toHaveText("Lane 1:");
    await expect(sampleLaneRows(page)).toHaveCount(1);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
