/**
 * VF06D oriented Join evidence capture (opt-in).
 *
 * Set SLAPGENE_VF06D_CAPTURE_DIR to write real Electron screenshots and facts
 * for the approved `junction-gibson-evidence` and
 * `junction-restriction-evidence` states plus their paired Product sequence
 * states at 1280x800 and 960x640 in light and dark. Uses synthetic gibson
 * fixtures and a temporary copy of the committed pUC19 fixture only.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  fullEnzymeDefinitions,
  runCloningDigest,
  type DigestFragment,
  type EnzymeDefinition,
} from "../../../../packages/science/src/index";
import {
  INSERT_NAME,
  INSERT_SPAN,
  VECTOR_NAME,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";
import {
  activateDocument,
  choosePrimers,
  chooseRowSource,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  selectRowFeature,
  waitForScience,
} from "../fixtures/gibson-linear/harness";

const OUT = process.env.SLAPGENE_VF06D_CAPTURE_DIR;
test.skip(OUT === undefined, "set SLAPGENE_VF06D_CAPTURE_DIR to run");
test.describe.configure({ timeout: 300_000 });

const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const fmt = new Intl.NumberFormat("en-US");

interface CaptureViewport {
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

const VIEWPORTS: readonly CaptureViewport[] = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "960x640", width: 960, height: 640 },
];

async function resize(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(height);
}

async function writeCapture(
  dialog: Locator,
  name: string,
  facts: Record<string, unknown>,
): Promise<string> {
  mkdirSync(OUT!, { recursive: true });
  const fileName = `${name}.png`;
  await dialog.screenshot({ path: path.join(OUT!, fileName) });
  writeFileSync(
    path.join(OUT!, `${name}.json`),
    `${JSON.stringify({ ...facts, build: process.env.SLAPGENE_BUILD_ID ?? null }, null, 2)}\n`,
    "utf8",
  );
  return fileName;
}

async function openGibsonEvidenceFlow(
  theme: "light" | "dark",
  root: string,
): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly dialog: Locator;
}> {
  const fixtures = writeTwoPartFixtures(root);
  const { app, page } = await launchApp(root, theme);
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
  const designed = await choosePrimers(page, dialog);
  expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  expect(science.outcome, science.text).toBe("product");
  await dialog.getByTestId("assembly-junction-select-0").click();
  await expect(dialog.getByTestId("assembly-junction-detail")).toBeVisible();
  await expect(dialog.getByTestId("assembly-junction-view-product-sequence")).toBeVisible();
  return { app, page, dialog };
}

async function captureGibsonPair(
  theme: "light" | "dark",
  viewport: CaptureViewport,
): Promise<void> {
  const root = createWorkspaceRoot();
  const { app, page, dialog } = await openGibsonEvidenceFlow(theme, root);
  try {
    await resize(app, page, viewport.width, viewport.height);
    const detail = dialog.getByTestId("assembly-junction-detail");
    await expect(detail).toHaveAttribute("data-junction-view", "product-sequence");
    const productShot = await writeCapture(
      dialog,
      `${theme}-${viewport.label}-gibson-product-sequence`,
      {
        theme,
        viewport: { width: viewport.width, height: viewport.height },
        fixture: { vector: VECTOR_NAME, insert: INSERT_NAME, synthetic: true },
        state: "Gibson junction detail: Product sequence",
        junctionView: await detail.getAttribute("data-junction-view"),
      },
    );
    await dialog.getByTestId("assembly-junction-view-join-evidence").click();
    await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
    const evidence = dialog.getByTestId("assembly-junction-join-evidence");
    await expect(evidence).toBeVisible();
    await expect(evidence).toHaveAttribute("data-evidence-kind", "homology");
    const evidenceText = (await evidence.innerText()).replace(/\s+/gu, " ").trim();
    const evidenceShot = await writeCapture(
      dialog,
      `${theme}-${viewport.label}-junction-gibson-evidence`,
      {
        theme,
        viewport: { width: viewport.width, height: viewport.height },
        fixture: { vector: VECTOR_NAME, insert: INSERT_NAME, synthetic: true },
        state: "Gibson junction detail: Join evidence, oriented terminal homologous match",
        junctionView: await detail.getAttribute("data-junction-view"),
        evidenceKind: await evidence.getAttribute("data-evidence-kind"),
        compatible: await evidence.getAttribute("data-compatible"),
        evidenceText,
        pairedProductSequence: productShot,
      },
    );
    expect(evidenceShot).toBe(`${theme}-${viewport.label}-junction-gibson-evidence.png`);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
}

// --- restriction flow helpers (mirrors the committed G06 journey) ----------

function fixtureResidues(file: string): string {
  const text = readFileSync(file, "utf8");
  const origin = text.slice(text.indexOf("ORIGIN"));
  const residues: string[] = [];
  for (const line of origin.split("\n").slice(1)) {
    if (line.startsWith("//")) break;
    residues.push(line.replace(/[^A-Za-z]/gu, ""));
  }
  return residues.join("").toUpperCase();
}

function enzymeNamed(name: string): EnzymeDefinition {
  const found = fullEnzymeDefinitions().find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`the shipped catalog has no ${name}`);
  return found;
}

function digestOf(
  residues: string,
  enzymeNames: readonly string[],
): {
  readonly fragments: readonly DigestFragment[];
  readonly cuts: readonly { readonly enzyme: string; readonly cut: number }[];
} {
  const output = runCloningDigest({ enzymes: enzymeNames.map(enzymeNamed) }, [
    {
      kind: "sequence",
      molecule: "dna",
      residues,
      strandedness: "double",
      topology: "circular",
    },
  ]);
  return {
    fragments: output.fragments,
    cuts: output.cuts.map((site) => ({ enzyme: site.enzyme, cut: site.cut })),
  };
}

function fragmentBetween(
  fragments: readonly DigestFragment[],
  start: number,
  end: number,
): DigestFragment {
  const found = fragments.find((candidate) => candidate.start === start && candidate.end === end);
  if (found === undefined)
    throw new Error(`missing digest fragment ${String(start)}-${String(end)}`);
  return found;
}

interface CutChoice {
  readonly enzyme: string;
  readonly position: number;
}

function cutChoices(digest: {
  readonly cuts: readonly { readonly enzyme: string; readonly cut: number }[];
}): readonly CutChoice[] {
  return digest.cuts.map((site) => ({ enzyme: site.enzyme, position: site.cut + 1 }));
}

async function selectTab(page: Page, index: number): Promise<void> {
  await page.getByTestId("document-tab").nth(index).click();
  await expect(page.getByTestId("document-tab").nth(index)).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry = page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
}

async function chooseEnzymes(page: Page, names: readonly string[]): Promise<void> {
  await page.keyboard.press("Control+e");
  const picker = page.getByTestId("enzyme-picker-dialog");
  await expect(picker).toBeVisible();
  await picker.getByTestId("enzyme-picker-select-none").click();
  for (const name of names) {
    await picker.getByTestId("enzyme-picker-search").fill(name);
    await picker.getByRole("checkbox", { name: new RegExp(`^${name} \\(`, "u") }).check();
  }
  await picker.getByTestId("enzyme-picker-search").fill("");
  await picker.getByTestId("enzyme-picker-done").click();
  await expect(picker).toHaveCount(0);
}

async function digestFragmentIndex(page: Page, fragment: DigestFragment): Promise<number> {
  const dialog = page.getByTestId("digest-dialog");
  const rows = dialog.getByTestId("digest-fragment-table").getByTestId("digest-fragment-table-row");
  const starts = (await rows.getByTestId("digest-fragment-start").allInnerTexts()).map((text) =>
    text.trim().replace(/,/gu, ""),
  );
  const lengths = (await rows.getByTestId("digest-fragment-length").allInnerTexts()).map((text) =>
    text.replace(/,/gu, "").replace(/\s.*$/u, "").trim(),
  );
  const wantedStart = String(fragment.start + 1);
  const index = starts.findIndex(
    (start, position) => start === wantedStart && lengths[position] === String(fragment.length),
  );
  if (index < 0) throw new Error(`digest table has no row starting ${wantedStart}`);
  return index;
}

async function createFragmentDocument(
  page: Page,
  fragment: DigestFragment,
  expectedTabs: number,
): Promise<string> {
  await chooseMenuItem(page, "Actions", /^Digest into Fragments/u);
  const dialog = page.getByTestId("digest-dialog");
  await expect(dialog).toBeVisible();
  const rows = dialog.getByTestId("digest-fragment-table").getByTestId("digest-fragment-table-row");
  await rows.nth(await digestFragmentIndex(page, fragment)).click();
  await dialog.getByTestId("digest-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
  return (
    await page
      .getByTestId("document-tab")
      .nth(expectedTabs - 1)
      .innerText()
  ).trim();
}

async function selectCloningVectorCuts(dialog: Locator, cuts: readonly CutChoice[]): Promise<void> {
  const [first, second] = cuts;
  if (first === undefined) throw new Error("the fixture needs a first cut");
  await dialog
    .getByTestId("cloning-vector-first-cut")
    .selectOption({ label: `${first.enzyme} (${fmt.format(first.position)})` });
  if (second !== undefined) {
    await dialog
      .getByTestId("cloning-vector-second-cut")
      .selectOption({ label: `${second.enzyme} (${fmt.format(second.position)})` });
  }
}

async function chooseInsertDocument(dialog: Locator, name: string): Promise<void> {
  const select = dialog.getByTestId("cloning-insert-document").first();
  const value = await select.evaluate((element, wanted) => {
    const options = [...(element as HTMLSelectElement).options];
    return (
      options.find((option) => (option.textContent ?? "").trim().startsWith(`${wanted} (`))
        ?.value ?? ""
    );
  }, name);
  expect(value, `insert document ${name} must be offered`).not.toBe("");
  await select.selectOption(value);
}

async function selectCloningStep(
  dialog: Locator,
  name: "Vector" | "Fragment" | "Product",
): Promise<void> {
  await dialog.getByRole("tab", { name, exact: true }).click();
  await expect(dialog.getByRole("tab", { name, exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

async function openRestrictionEvidenceFlow(
  theme: "light" | "dark",
  root: string,
): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly dialog: Locator;
}> {
  const puc19 = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  const source = fixtureResidues(PUC19_FIXTURE);
  const ecoriBamhi = digestOf(source, ["EcoRI", "BamHI"]);
  const small = fragmentBetween(ecoriBamhi.fragments, 396, 417);
  const { app, page } = await launchApp(root, theme);
  await openThroughSeam(page, app, puc19, 1);
  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  const insertName = await createFragmentDocument(page, small, 2);
  await selectTab(page, 0);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await selectCloningVectorCuts(dialog, cutChoices(ecoriBamhi));
  await selectCloningStep(dialog, "Fragment");
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, insertName);
  await selectCloningStep(dialog, "Product");
  await expect(dialog.getByTestId("cloning-product-workspace")).toBeVisible();
  await dialog.getByTestId("cloning-junction-select-0").click();
  await expect(dialog.getByTestId("cloning-junction-detail")).toBeVisible();
  await expect(dialog.getByTestId("cloning-junction-view-product-sequence")).toBeVisible();
  return { app, page, dialog };
}

async function captureRestrictionPair(
  theme: "light" | "dark",
  viewport: CaptureViewport,
): Promise<void> {
  const root = createWorkspaceRoot();
  let app: ElectronApplication | null = null;
  try {
    const flow = await openRestrictionEvidenceFlow(theme, root);
    app = flow.app;
    const { page, dialog } = flow;
    await resize(app, page, viewport.width, viewport.height);
    const detail = dialog.getByTestId("cloning-junction-detail");
    await expect(detail).toHaveAttribute("data-junction-view", "product-sequence");
    const productShot = await writeCapture(
      dialog,
      `${theme}-${viewport.label}-restriction-product-sequence`,
      {
        theme,
        viewport: { width: viewport.width, height: viewport.height },
        fixture: { vector: "pUC19.gb", insert: "EcoRI/BamHI 21 bp fragment", synthetic: false },
        state: "Restriction junction detail: Product sequence",
        junctionView: await detail.getAttribute("data-junction-view"),
      },
    );
    await dialog.getByTestId("cloning-junction-view-join-evidence").click();
    await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
    const evidence = dialog.getByTestId("cloning-junction-join-evidence");
    await expect(evidence).toBeVisible();
    await expect(evidence).toHaveAttribute("data-evidence-kind", "physical-ends");
    const evidenceText = (await evidence.innerText()).replace(/\s+/gu, " ").trim();
    const evidenceShot = await writeCapture(
      dialog,
      `${theme}-${viewport.label}-junction-restriction-evidence`,
      {
        theme,
        viewport: { width: viewport.width, height: viewport.height },
        fixture: { vector: "pUC19.gb", insert: "EcoRI/BamHI 21 bp fragment", synthetic: false },
        state: "Restriction junction detail: Join evidence, 5-prime cohesive physical ends",
        junctionView: await detail.getAttribute("data-junction-view"),
        evidenceKind: await evidence.getAttribute("data-evidence-kind"),
        compatible: await evidence.getAttribute("data-compatible"),
        evidenceText,
        pairedProductSequence: productShot,
      },
    );
    expect(evidenceShot).toBe(`${theme}-${viewport.label}-junction-restriction-evidence.png`);
  } finally {
    if (app !== null) await app.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
}

for (const theme of ["light", "dark"] as const) {
  for (const viewport of VIEWPORTS) {
    test(`${theme} ${viewport.label}: Gibson Join evidence pair`, async () => {
      await captureGibsonPair(theme, viewport);
    });
    test(`${theme} ${viewport.label}: restriction Join evidence pair`, async () => {
      await captureRestrictionPair(theme, viewport);
    });
  }
}
