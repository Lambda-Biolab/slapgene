/**
 * Interaction helpers for the linear Gibson acceptance lane.
 *
 * These drive the real Electron renderer through its published test ids and
 * user gestures only. Nothing here imports a production planner, primer
 * designer, amplifier or remapper; every expected value comes from
 * `./experiment.ts`.
 *
 * Two controls are still being introduced by the UI lane, so their lookup is
 * deliberately tolerant and named in `docs/qa/gibson-linear/discrepancy-ledger.md`:
 *
 * - the declared product topology accepts a `data-testid` of
 *   `assembly-topology-<circular|linear>`, a radio inside a group labelled
 *   "topology" or "product topology", or a pressed button with the same name;
 * - the linear junction schematic's free ends are any elements whose test id
 *   contains `free-end` (or `data-free-end` children of one container), and
 *   there must be exactly two.
 *
 * A missing control fails with the observed candidates, never with a silent
 * fallback to the legacy "Circular products only" checkbox.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";

import { forceExit } from "../../e2e/force-exit";

export const APP_ROOT = path.resolve(__dirname, "../../..");
export const REPO_ROOT = path.resolve(APP_ROOT, "../..");
export const CAPTURE_DIR = path.join(REPO_ROOT, "docs/qa/gibson-linear/captures/2026-11-21");
const BUILD_ID = "gibson-linear-acceptance-e2e";
export const WINDOW_SIZE = { width: 1400, height: 960 } as const;

export type ProductTopology = "circular" | "linear";

export interface AcceptanceApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly root: string;
}

export function createWorkspaceRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-gibson-linear-qa-"));
}

/** Persist the appearance preference before the first paint. */
export function writeAppearance(workspaceRoot: string, appearance: "light" | "dark"): void {
  const userDataDir = path.join(workspaceRoot, "user-data");
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        settings: {
          general: { openFilesFullScreen: false },
          display: {
            showInfoPanel: true,
            showFeatureLabels: true,
            showCutsiteLabels: true,
            showReverseStrand: true,
            appearance,
          },
          enzymeSets: { userSets: [] },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function launchEnvironment(userDataDir: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

export async function launchApp(
  root: string,
  appearance: "light" | "dark" = "light",
): Promise<AcceptanceApp> {
  writeAppearance(root, appearance);
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(path.join(root, "user-data")),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  await app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
    window?.setSize(size.width, size.height);
  }, WINDOW_SIZE);
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(WINDOW_SIZE.width);
  return { app, page, root };
}

interface DialogSeam {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
}

async function setSeam(
  app: ElectronApplication,
  key: keyof DialogSeam,
  target: string | null,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: DialogSeam })
        .__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.target);
    },
    { key, target },
  );
}

export async function openThroughSeam(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setSeam(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

export async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeam(app, "setNextSavePath", target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: "Save As…", exact: true })
    .click();
  await expect(page.getByTestId("status-document-save")).toContainText("Saved");
}

export async function activateDocument(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).click();
  await expect(page.getByTestId("document-tab").filter({ hasText: name })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

/** Open the Gibson wizard from the Actions menu. */
export async function openGibsonAssembly(
  page: Page,
  entry: "Insert Fragment…" | "Insert Multiple Fragments…" = "Insert Fragment…",
): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const gibson = menu.getByRole("menuitem", { name: "Gibson Assembly®", exact: true });
  await expect(gibson).toHaveAttribute("data-availability", "available");
  await gibson.click();
  await page
    .getByRole("menu", { name: "Gibson Assembly®" })
    .getByRole("menuitem", { name: entry, exact: true })
    .click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function optionValueFor(
  dialog: Locator,
  testId: string,
  name: string,
): Promise<string> {
  const value = await dialog
    .getByTestId(testId)
    .locator("option", { hasText: name })
    .first()
    .getAttribute("value");
  expect(value, `${testId} has no option named ${name}`).not.toBeNull();
  return value!;
}

export async function openView(
  page: Page,
  view: "Map" | "Features" | "History" | "Primers" | "Sequence",
): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: view, exact: true })
    .click();
}

/** Open Find, step to the feature, and leave its span selected. */
export async function selectFeatureThroughFind(page: Page, query: string): Promise<void> {
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await page.getByTestId("find-input").fill(query);
  await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
  await page.getByTestId("find-close").click();
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
}

/* ------------------------------------------------------------------------- *
 * Declared product topology
 * ------------------------------------------------------------------------- */

/** The scopes a topology control may live in, most specific first. */
function topologyScopes(dialog: Locator): readonly Locator[] {
  return [
    dialog.getByTestId("assembly-topology"),
    dialog.getByTestId("assembly-product-topology"),
    dialog.getByRole("group", { name: /topology/iu }),
    dialog.getByRole("radiogroup", { name: /topology/iu }),
    dialog.getByRole("group", { name: /product/iu }),
  ];
}

/** Every visible control label that could be the topology choice, for a failure. */
export async function topologyCandidates(dialog: Locator): Promise<readonly string[]> {
  const labelled = await dialog
    .locator(
      'input[type="radio"], input[type="checkbox"], button[aria-pressed], [role="radio"], [role="checkbox"]',
    )
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const element = node as HTMLInputElement;
        const label = element.getAttribute("aria-label") ?? "";
        const text = element.closest("label")?.textContent ?? element.textContent ?? "";
        return `${element.getAttribute("data-testid") ?? "(no testid)"} ${label} ${text}`
          .replaceAll(/\s+/gu, " ")
          .trim();
      }),
    );
  return labelled.filter((entry) => /circular|linear/iu.test(entry));
}

/**
 * Click the named topology control if it is mounted, and report whether it was.
 * Anchored names keep the viewer's "Circular map" / "Linear map" radios out.
 */
async function tryChooseTopology(dialog: Locator, topology: ProductTopology): Promise<boolean> {
  const pattern = new RegExp(`^(?:${topology})(?: product)?(?: topology)?$`, "iu");
  // GU9: the closing-junction intent is the compact control in Vector/Fragments.
  const compact = dialog.getByTestId(`assembly-intent-topology-${topology}`);
  if ((await compact.count()) > 0) {
    const input = compact.locator('input[type="radio"]');
    if ((await input.count()) > 0) {
      await input.first().check();
    } else {
      await compact.click();
    }
    return true;
  }
  const direct = dialog.getByTestId(`assembly-topology-${topology}`);
  if ((await direct.count()) > 0) {
    // The UI lane wraps the radio in a labelled element that also carries the
    // test id, so target the input inside it; fall back to the element itself.
    const input = direct.locator('input[type="radio"]');
    if ((await input.count()) > 0) {
      await input.first().check();
    } else {
      await direct.click();
    }
    return true;
  }
  for (const scope of topologyScopes(dialog)) {
    const radio = scope.getByRole("radio", { name: pattern }).first();
    if ((await radio.count()) > 0) {
      await radio.check();
      return true;
    }
    const pressed = scope.getByRole("button", { name: pattern }).first();
    if ((await pressed.count()) > 0) {
      await pressed.click();
      return true;
    }
  }
  const globalRadio = dialog.getByRole("radio", { name: pattern }).first();
  if ((await globalRadio.count()) > 0) {
    await globalRadio.check();
    return true;
  }
  const globalPressed = dialog.getByRole("button", { name: pattern }).first();
  if ((await globalPressed.count()) > 0) {
    await globalPressed.click();
    return true;
  }
  return false;
}

/** Choose the declared product topology through the real control. */
export async function chooseTopology(dialog: Locator, topology: ProductTopology): Promise<void> {
  if (await tryChooseTopology(dialog, topology)) return;
  // The wizard mounts one step at a time. The topology choice belongs beside
  // the product list, so visit Product (then Vector) before giving up.
  for (const tab of ["assembly-tab-product", "assembly-tab-vector"] as const) {
    const control = dialog.getByTestId(tab);
    if ((await control.count()) === 0) continue;
    await control.click();
    if (await tryChooseTopology(dialog, topology)) return;
  }
  const candidates = await topologyCandidates(dialog);
  throw new Error(
    `no declared ${topology} product topology control is reachable; observed controls: ${JSON.stringify(
      candidates,
    )}`,
  );
}

/** The checked topology from an explicit `data-testid` group, or null. */
async function scopedTopology(dialog: Locator): Promise<ProductTopology | null> {
  const fieldset = dialog.getByTestId("assembly-topology");
  if ((await fieldset.count()) > 0) {
    const declared = await fieldset.getAttribute("data-topology");
    if (declared === "linear" || declared === "circular") return declared;
  }
  const checked = dialog.locator(
    '[data-testid="assembly-topology"] input[type="radio"]:checked, [data-testid="assembly-product-topology"] input[type="radio"]:checked',
  );
  if ((await checked.count()) === 0) return null;
  const value = await checked.first().getAttribute("value");
  if (value === "linear" || value === "circular") return value;
  const text = (
    (await checked.first().locator("xpath=ancestor::label").textContent()) ?? ""
  ).toLowerCase();
  if (text.includes("linear")) return "linear";
  if (text.includes("circular")) return "circular";
  return null;
}

/** The checked topology from an accessible radio or pressed button, or null. */
async function accessibleTopology(
  dialog: Locator,
  topology: ProductTopology,
): Promise<ProductTopology | null> {
  const name = new RegExp(`^(?:${topology})(?: product)?(?: topology)?$`, "iu");
  const radio = dialog.getByRole("radio", { name });
  if ((await radio.count()) > 0 && (await radio.first().isChecked())) return topology;
  const pressed = dialog.getByRole("button", { name });
  if (
    (await pressed.count()) > 0 &&
    (await pressed.first().getAttribute("aria-pressed")) === "true"
  ) {
    return topology;
  }
  return null;
}

/** The currently declared topology, or null when no control is present. */
/** The compact intent on the mounted step, or null when it is not there. */
async function compactTopology(dialog: Locator): Promise<ProductTopology | null> {
  for (const topology of ["linear", "circular"] as const) {
    const compact = dialog.getByTestId(`assembly-intent-topology-${topology}`);
    if ((await compact.count()) > 0 && (await compact.getAttribute("data-checked")) === "true") {
      return topology;
    }
  }
  return null;
}

/** Visit one step and read the compact intent it mounts. */
async function readTopologyOnStep(
  dialog: Locator,
  tab: "assembly-tab-vector" | "assembly-tab-fragments",
): Promise<ProductTopology | null> {
  const control = dialog.getByTestId(tab);
  if ((await control.count()) === 0) return null;
  await control.click();
  return compactTopology(dialog);
}

export async function readTopology(dialog: Locator): Promise<ProductTopology | null> {
  // GU9: the closing-junction intent is the compact Vector/Fragments control.
  const compact = await compactTopology(dialog);
  if (compact !== null) return compact;
  const scoped = await scopedTopology(dialog);
  if (scoped !== null) return scoped;
  for (const topology of ["linear", "circular"] as const) {
    const accessible = await accessibleTopology(dialog, topology);
    if (accessible !== null) return accessible;
  }
  for (const tab of ["assembly-tab-vector", "assembly-tab-fragments"] as const) {
    const found = await readTopologyOnStep(dialog, tab);
    if (found !== null) return found;
  }
  return null;
}

/* ------------------------------------------------------------------------- *
 * Vector preparation
 * ------------------------------------------------------------------------- */

/**
 * The declared Linear workflow keeps a linear source vector on the direct path:
 * no whole-vector PCR, no vector pair, and a plan whose residues, length and
 * origin are the source molecule's own.
 */
export async function expectDirectLinearVector(
  dialog: Locator,
  expected: { readonly name: string; readonly length: number },
): Promise<void> {
  const vectorTab = dialog.getByTestId("assembly-tab-vector");
  if ((await vectorTab.count()) > 0) await vectorTab.click();
  await expect(dialog.getByTestId("assembly-gibson-linearization")).toHaveAttribute(
    "data-gibson-mode",
    "direct",
  );
  // Whole-vector PCR is a circular-template preparation: there is no vector
  // pair control and no pair requirement on this path.
  await expect(dialog.getByTestId("assembly-gibson-vector-pcr")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-gibson-vector-design")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-vector-error")).toHaveCount(0);
  const plan = ((await dialog.getByTestId("assembly-vector-plan").textContent()) ?? "").trim();
  expect(plan).toContain("Use the linear vector as it is");
  expect(plan).toContain(`${expected.length.toLocaleString("en-US")} bp`);
  const facts = ((await dialog.getByTestId("assembly-vector-facts").textContent()) ?? "").trim();
  // The plan preview's own caption: "whole molecule, used directly".
  expect(facts).toContain("used directly");
  expect(facts).toContain("linear");
  expect(facts).toContain(`${expected.length.toLocaleString("en-US")} bp`);
  // The planned molecule is the source molecule: same length, origin 0.
  const canvas = dialog.getByTestId("assembly-vector-preview-canvas");
  await expect(canvas).toHaveAttribute("data-planned-length", String(expected.length));
  await expect(canvas).toHaveAttribute("data-planned-origin", "0");
  await expect(canvas).toHaveAttribute("data-source-length", String(expected.length));
}

/**
 * The removed silent fallback: declaring PCR on a linear source is refused by
 * name. Restoring the direct choice clears the refusal.
 */
export async function expectLinearVectorPcrRefused(dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-gibson-linearization-pcr").click();
  await expect(dialog.getByTestId("assembly-vector-error-code")).toHaveText(
    "assembly.vector.pcr-requires-circular",
  );
  await dialog.getByTestId("assembly-gibson-linearization-direct").click();
  await expect(dialog.getByTestId("assembly-vector-error")).toHaveCount(0);
  // Back on the direct path there is no PCR pair to design.
  await expect(dialog.getByTestId("assembly-gibson-vector-pcr")).toHaveCount(0);
}

/** Declare whole-vector PCR on the original linear or circular molecule. */
export async function chooseWholeVectorPcr(dialog: Locator): Promise<void> {
  const vectorTab = dialog.getByTestId("assembly-tab-vector");
  if ((await vectorTab.count()) > 0) await vectorTab.click();
  const pcr = dialog.getByTestId("assembly-gibson-linearization-pcr");
  await expect(pcr).toHaveCount(1);
  await pcr.click();
}

export interface Binding {
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly strand: string;
}

export interface DesignedPrimer {
  readonly name: string;
  readonly sequence: string;
  readonly binding: Binding | null;
  readonly tail: string;
  /** `1-based start–end` in the source molecule, or null. */
  readonly sourceSpan: string | null;
}

export interface VectorDesign {
  readonly forward: { readonly sequence: string; readonly binding: Binding };
  readonly reverse: { readonly sequence: string; readonly binding: Binding };
  readonly amplicon: string;
}

function parsePrimerArticle(text: string, label: string): { sequence: string; binding: Binding } {
  const sequence = /: ([ACGT]+) · Tm/u.exec(text)?.[1];
  if (sequence === undefined) throw new Error(`${label} has no primer sequence: ${text}`);
  const span = /binding (\d+)\u2013(\d+) in the original molecule \(([+-]) strand, source\)/u.exec(
    text,
  );
  if (span === null) throw new Error(`${label} has no source binding: ${text}`);
  const start = Number(span[1]);
  const end = Number(span[2]);
  return {
    sequence,
    binding: {
      start,
      end,
      length: end - start + 1,
      strand: span[3] === "+" ? "forward" : "reverse",
    },
  };
}

/** Wait for the vector pair or the named refusal after Design vector primers. */
export async function designVectorPair(
  dialog: Locator,
): Promise<
  | { readonly ok: true; readonly design: VectorDesign }
  | { readonly ok: false; readonly text: string }
> {
  await dialog.getByTestId("assembly-gibson-vector-design").click();
  await expect
    .poll(
      async () =>
        (await dialog.getByTestId("assembly-gibson-vector-primers").count()) +
        (await dialog.getByTestId("assembly-vector-error").count()) +
        (await dialog.getByTestId("assembly-gibson-vector-primers-forward").count()),
      { timeout: 90_000 },
    )
    .toBeGreaterThan(0);
  if ((await dialog.getByTestId("assembly-vector-error").count()) > 0) {
    return {
      ok: false,
      text: ((await dialog.getByTestId("assembly-vector-error").textContent()) ?? "").trim(),
    };
  }
  return { ok: true, design: await readVectorDesign(dialog) };
}

/** Read the Vector tab's designed pair and amplified length. */
export async function readVectorDesign(dialog: Locator): Promise<VectorDesign> {
  const panel = dialog.getByTestId("assembly-gibson-vector-primers");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("assembly-gibson-vector-primers-forward")).toBeVisible({
    timeout: 90_000,
  });
  await expect(panel.getByTestId("assembly-gibson-vector-primers-reverse")).toBeVisible();
  const forwardText =
    (await panel.getByTestId("assembly-gibson-vector-primers-forward").textContent()) ?? "";
  const reverseText =
    (await panel.getByTestId("assembly-gibson-vector-primers-reverse").textContent()) ?? "";
  const amplicon =
    (await panel.getByTestId("assembly-gibson-vector-primers-amplicon").textContent()) ?? "";
  return {
    forward: parsePrimerArticle(forwardText, "vector forward primer"),
    reverse: parsePrimerArticle(reverseText, "vector reverse primer"),
    amplicon,
  };
}

/* ------------------------------------------------------------------------- *
 * Fragment rows
 * ------------------------------------------------------------------------- */

/** Make a row the active one so its editable primer fields mount. */
export async function showRow(dialog: Locator, index: number): Promise<void> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  const activate = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
  // The single-entry slot renders its one editor directly and has no activate
  // control; there the row is already the active one.
  if ((await activate.count()) === 0) {
    await expect(dialog.getByTestId(`assembly-row-${String(index)}`)).toBeVisible();
    return;
  }
  await expect(activate).toBeVisible();
  if ((await activate.getAttribute("aria-pressed")) !== "true") await activate.click();
  await expect(activate).toHaveAttribute("aria-pressed", "true");
}

/** Select a source document for a row and leave it on the whole molecule. */
export async function chooseRowSource(dialog: Locator, index: number, name: string): Promise<void> {
  const select = dialog.getByTestId(`assembly-row-source-${String(index)}`);
  await expect(select).toBeVisible();
  await select.selectOption(
    await optionValueFor(dialog, `assembly-row-source-${String(index)}`, name),
  );
  await expect(select.locator("option:checked")).toContainText(name);
}

/**
 * Select one of the source document's features in the row workspace, so the
 * row's region is a span the user picked in the real map, not typed text.
 */
export async function selectRowFeature(
  dialog: Locator,
  index: number,
  feature: string,
  expectedText: string,
): Promise<void> {
  await showRow(dialog, index);
  const workspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
  await workspace.getByText(feature, { exact: true }).first().click();
  await expect(dialog.getByTestId(`assembly-row-region-${String(index)}`)).toHaveValue("selection");
  await expect(workspace).toHaveAttribute("data-selected-text", expectedText);
  await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
}

/** Choose the fixed-40 overlap pair for every row (and the vector if needed). */
export async function choosePrimers(
  page: Page,
  dialog: Locator,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly code: string; readonly text: string }
> {
  await dialog.getByTestId("assembly-tab-product").click();
  const choose = dialog.getByTestId("assembly-gibson-choose-primers");
  await expect(choose).toBeEnabled();
  await choose.click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await primerDialog.getByTestId("assembly-primer-target-tm").fill("60");
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect
    .poll(
      async () =>
        (await primerDialog.count()) === 0 ||
        (await primerDialog.getByTestId("assembly-primer-error").count()) > 0,
      { timeout: 90_000 },
    )
    .toBe(true);
  if ((await primerDialog.count()) > 0) {
    const code = (
      (await primerDialog.getByTestId("assembly-primer-error-code").textContent()) ?? ""
    ).trim();
    const text = (
      (await primerDialog.getByTestId("assembly-primer-error").textContent()) ?? ""
    ).trim();
    await page.keyboard.press("Escape");
    await expect(primerDialog).toHaveCount(0);
    return { ok: false, code, text };
  }
  return { ok: true };
}

/** A row's designed pair, read from the active row's editable fields. */
export async function readRowDesign(
  dialog: Locator,
  index: number,
): Promise<{
  readonly forward: DesignedPrimer;
  readonly reverse: DesignedPrimer;
  readonly summary: string;
  readonly amplicon: string;
}> {
  await showRow(dialog, index);
  const forward = await readPrimerField(dialog, index, 0);
  const reverse = await readPrimerField(dialog, index, 1);
  return {
    forward,
    reverse,
    summary: (
      (await dialog.getByTestId(`assembly-row-primers-summary-${String(index)}`).textContent()) ??
      ""
    ).trim(),
    amplicon: (
      (await dialog.getByTestId(`assembly-row-amplicon-${String(index)}`).textContent()) ?? ""
    ).trim(),
  };
}

async function readPrimerField(
  dialog: Locator,
  index: number,
  position: 0 | 1,
): Promise<DesignedPrimer> {
  // CU05 groups the per-region split list and the template-frame sentence behind
  // one native disclosure (`assembly-primer-regions-<index>-<position>`) that
  // starts closed, so the split below is in the DOM but hidden until the user
  // opens it. The disclosure's user-facing trigger is its summary (a native
  // <summary> is not exposed under a clickable button role), so drive that real
  // control: only while the disclosure is closed, click the summary, which
  // toggles `open` and makes the split genuinely visible. Never force the
  // attribute or bypass visibility.
  const regions = dialog.getByTestId(
    `assembly-primer-regions-${String(index)}-${String(position)}`,
  );
  if ((await regions.getAttribute("open")) === null) {
    await regions.locator("summary").click();
    await expect(regions).toHaveAttribute("open", "");
  }
  const section = dialog.getByTestId(`assembly-primer-split-${String(index)}-${String(position)}`);
  await expect(section).toBeVisible({ timeout: 60_000 });
  // The editable fields are per position on the active row, not per row.
  const sequence = await dialog
    .getByTestId(`assembly-primer-sequence-${String(position)}`)
    .inputValue();
  const name = await dialog.getByTestId(`assembly-primer-name-${String(position)}`).inputValue();
  const tail = (
    (await section
      .locator('[data-segment="tail"] code')
      .textContent()
      .catch(() => "")) ?? ""
  ).trim();
  const inspection =
    (await dialog
      .getByTestId(`assembly-primer-inspection-${String(index)}-${String(position)}`)
      .textContent()) ?? "";
  const sourceMatch = /source ([0-9\u2013+ ]+?)(?:\s|$)/u.exec(inspection);
  // Read the isolated span node, not the concatenated split text: the reverse
  // primer's next segment begins "5′ ...", whose digit would fuse with the end
  // coordinate (483–500 + "5′" must not parse as 483–5005).
  const spanLabel = await dialog
    .getByTestId(`assembly-primer-split-${String(index)}-${String(position)}`)
    .locator('[data-segment="binding"] .gibson-primer__span')
    .textContent()
    .catch(() => null);
  const bindingSpan =
    spanLabel === null ? null : /template bases (\d+)\u2013(\d+)/u.exec(spanLabel);
  return {
    name,
    sequence,
    tail,
    sourceSpan: sourceMatch?.[1]?.trim() ?? null,
    binding:
      bindingSpan === null
        ? null
        : {
            start: Number(bindingSpan[1]) - 1,
            end: Number(bindingSpan[2]),
            length: Number(bindingSpan[2]) - Number(bindingSpan[1]) + 1,
            strand: /[-\u2212] strand/u.test(inspection) ? "reverse" : "forward",
          },
  };
}

export async function rowPrimerFields(dialog: Locator): Promise<number> {
  return dialog.locator('[data-testid="assembly-primer-sequence-0"]').count();
}

/* ------------------------------------------------------------------------- *
 * Science, readiness and junctions
 * ------------------------------------------------------------------------- */

export async function waitForScience(
  dialog: Locator,
): Promise<{ readonly outcome: "product" | "refused"; readonly text: string }> {
  await expect
    .poll(
      async () =>
        (await dialog.getByTestId("assembly-products-summary").count()) +
        (await dialog.getByTestId("assembly-error").count()),
      { timeout: 90_000 },
    )
    .toBeGreaterThan(0);
  if ((await dialog.getByTestId("assembly-error").count()) === 1) {
    return {
      outcome: "refused",
      text: ((await dialog.getByTestId("assembly-error").textContent()) ?? "").trim(),
    };
  }
  return {
    outcome: "product",
    text: ((await dialog.getByTestId("assembly-products-summary").textContent()) ?? "").trim(),
  };
}

export interface ReadinessObservation {
  readonly phase: string | null;
  readonly code: string;
  readonly text: string;
}

/**
 * Read a locator's text only when it is attached.
 *
 * `textContent()` on an absent locator waits out the 30 s action timeout before
 * rejecting, so probing an optional status id cost half a minute per absence.
 * `count()` is immediate and answers the same question.
 */
async function optionalText(locator: Locator): Promise<string> {
  if ((await locator.count()) === 0) return "";
  return (await locator.textContent()) ?? "";
}

export async function readiness(dialog: Locator): Promise<ReadinessObservation> {
  const panel = dialog.locator('[aria-label="Assembly readiness"]');
  await expect(panel).toHaveCount(1);
  // Shell contract: the footer code is now inside the one readiness diagnostic.
  const code = (
    await optionalText(panel.locator('[data-testid^="assembly-readiness-"][data-testid$="-code"]'))
  ).trim();
  return {
    phase: await panel.getAttribute("data-phase"),
    code,
    text: ((await panel.textContent()) ?? "").trim(),
  };
}

/**
 * Wait until readiness has stopped calculating (or the panel is absent).
 *
 * An input change does not enter `calculating` synchronously: the wizard clears
 * the previous answer, renders `assembly.wizard.product-missing`, then runs the
 * science after its 250 ms debounce. That cleared state can outlast one poll
 * interval while a slow run is in flight, so it is never accepted as settled.
 * Every other state must be seen twice, one interval apart, to ride out a
 * transition.
 */
export async function settleReadiness(dialog: Locator): Promise<ReadinessObservation | null> {
  let previous: string | null = null;
  await expect
    .poll(
      async () => {
        const panel = dialog.locator('[aria-label="Assembly readiness"]');
        if ((await panel.count()) === 0) return "absent";
        const observation = await readiness(dialog);
        if (observation.phase === "calculating") {
          previous = null;
          return "calculating";
        }
        if (
          observation.phase === "blocked" &&
          observation.code === "assembly.wizard.product-missing"
        ) {
          // The plan changed and the debounced run has not published its answer
          // yet; the real answer is still coming, so this cleared state is not
          // a settle point.
          previous = null;
          return "waiting";
        }
        const key = `${observation.phase ?? "none"}|${observation.code}|${observation.text}`;
        const settled = previous === key;
        previous = key;
        return settled ? "settled" : "watching";
      },
      { timeout: 90_000, intervals: [350] },
    )
    .toMatch(/settled|absent/u);
  const panel = dialog.locator('[aria-label="Assembly readiness"]');
  if ((await panel.count()) === 0) return null;
  return readiness(dialog);
}

/** Every refusal or error sentence the dialog currently paints. */
export async function assemblyMessages(dialog: Locator): Promise<string> {
  const parts: string[] = [];
  for (const testId of [
    "assembly-error",
    "assembly-refusal",
    "assembly-primer-error",
    "assembly-topology-change-hint",
    "assembly-topology-change-notice",
  ]) {
    const text = (await optionalText(dialog.getByTestId(testId))).trim();
    if (text !== "") parts.push(text);
  }
  const panel = dialog.locator('[aria-label="Assembly readiness"]');
  if ((await panel.count()) > 0) parts.push(((await panel.textContent()) ?? "").trim());
  return parts.join(" \u00b7 ");
}

export async function expectAssembleDisabled(dialog: Locator): Promise<void> {
  await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
}

export async function assembleAttempt(
  dialog: Locator,
): Promise<{ readonly outcome: "created" | "refused"; readonly text: string }> {
  const page = dialog.page();
  await dialog.getByTestId("assembly-product-create").click();
  await expect
    .poll(
      async () =>
        (await dialog.count()) === 0 ||
        (await dialog.getByTestId("assembly-create-error").count()) > 0,
      { timeout: 90_000 },
    )
    .toBe(true);
  if ((await dialog.getByTestId("assembly-create-error").count()) === 1) {
    return {
      outcome: "refused",
      text: ((await dialog.getByTestId("assembly-create-error").textContent()) ?? "").trim(),
    };
  }
  const status = page.getByTestId("status-message");
  await expect(status).toContainText("Created");
  return { outcome: "created", text: ((await status.textContent()) ?? "").trim() };
}

/** The numbered junction callouts exactly, not their `-overlap` children. */
export function numberedJunctions(dialog: Locator): Locator {
  return dialog.locator('[data-testid^="assembly-junction-"]');
}

export async function junctionCount(dialog: Locator): Promise<number> {
  return dialog.evaluate((element) => {
    return [...element.querySelectorAll<HTMLElement>('[data-testid^="assembly-junction-"]')].filter(
      (node) => /^assembly-junction-\d+$/u.test(node.getAttribute("data-testid") ?? ""),
    ).length;
  });
}

/** Every free-end label the linear schematic paints, however it names them. */
export async function freeEndLabels(dialog: Locator): Promise<readonly string[]> {
  const direct = await dialog
    .locator('[data-testid*="free-end" i], [data-free-end]')
    .evaluateAll((nodes) => {
      const matches = '[data-testid*="free-end" i], [data-free-end]';
      return nodes
        .filter((node) => node.querySelector(matches) === null)
        .map((node) => {
          const element = node as HTMLElement;
          return (element.textContent ?? element.getAttribute("aria-label") ?? "")
            .replaceAll(/\s+/gu, " ")
            .trim();
        });
    });
  // The tab can mount two previews (detail and compact); the schematic still
  // has exactly two ends, so compare the distinct labels rather than nodes.
  const labels = [...new Set(direct.filter((text) => text.length > 0))];
  if (labels.length >= 2) return labels;
  // A single container may own two `data-free-end` children; the direct query
  // already picked those up. Last resort: visible sentences naming free ends.
  const sentences = await dialog.evaluate((element) => {
    const found: string[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null) {
      const text = node.textContent?.replaceAll(/\s+/gu, " ").trim() ?? "";
      if (/free end/iu.test(text)) found.push(text);
      node = walker.nextNode();
    }
    return found;
  });
  return sentences;
}

/* ------------------------------------------------------------------------- *
 * Document observations
 * ------------------------------------------------------------------------- */

export interface DocumentFacts {
  readonly length: string;
  readonly topology: string;
  readonly features: string;
  readonly primers: string;
  readonly history: string;
  readonly revision: string;
}

export async function facts(page: Page): Promise<DocumentFacts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      topology: text("info-document-topology"),
      features: text("info-document-features"),
      primers: text("info-document-primers"),
      history: text("info-document-history"),
      revision: text("info-document-revision"),
    };
  });
}

export async function renderedSequence(page: Page): Promise<string> {
  return page.evaluate(() => {
    const node = document.querySelector('.ove-surface--active[data-panel="sequence"] .veRowView');
    if (node === null) throw new Error("sequence row is not mounted");
    const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    if (fiberKey === undefined) throw new Error("sequence row has no React fiber");
    interface Fiber {
      readonly memoizedProps?: {
        readonly sequence?: unknown;
        readonly sequenceData?: { readonly sequence?: unknown };
      };
      readonly return?: Fiber | null;
    }
    const sequenceOf = (fiber: Fiber): string | null => {
      const candidate =
        fiber.memoizedProps?.sequence ?? fiber.memoizedProps?.sequenceData?.sequence;
      return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    };
    let fiber = (node as unknown as Record<string, unknown>)[fiberKey] as Fiber | null;
    while (fiber !== null && fiber !== undefined) {
      const sequence = sequenceOf(fiber);
      if (sequence !== null) return sequence;
      fiber = fiber.return ?? null;
    }
    throw new Error("sequence row has no sequence prop");
  });
}

export interface DocumentSnapshot {
  readonly residues: string;
  readonly facts: DocumentFacts;
  readonly features: readonly { readonly name: string; readonly location: string }[];
  readonly primers: readonly {
    readonly name: string;
    readonly binding: string;
    readonly strand: string;
  }[];
  readonly history: readonly string[];
}

export async function captureDocument(page: Page): Promise<DocumentSnapshot> {
  await openView(page, "Sequence");
  const residues = await renderedSequence(page);

  await openView(page, "Features");
  const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
  const featureCount = await featureRows.count();
  const features: { name: string; location: string }[] = [];
  for (let index = 0; index < featureCount; index += 1) {
    const row = featureRows.nth(index);
    features.push({
      name: ((await row.getByTestId("feature-name").textContent()) ?? "").trim(),
      location: ((await row.getByTestId("feature-location").textContent()) ?? "").trim(),
    });
  }

  await openView(page, "Primers");
  const primerRows = page.getByTestId("primers-table").getByTestId("primers-table-row");
  const primerCount = await primerRows.count();
  const primers: { name: string; binding: string; strand: string }[] = [];
  for (let index = 0; index < primerCount; index += 1) {
    const row = primerRows.nth(index);
    primers.push({
      name: ((await row.getByTestId("primer-name").textContent()) ?? "").trim(),
      binding: ((await row.getByTestId("primer-binding").textContent()) ?? "").trim(),
      strand: ((await row.getByTestId("primer-strand").textContent()) ?? "").trim(),
    });
  }

  await openView(page, "History");
  const history = await page.getByTestId("history-label").allTextContents();
  return { residues, facts: await facts(page), features, primers, history };
}

export function featureRow(page: Page, name: string): Locator {
  return page
    .getByTestId("features-table")
    .getByTestId("features-table-row")
    .filter({ hasText: name });
}

export async function featureQualifierText(page: Page, name: string): Promise<string> {
  await openView(page, "Features");
  const row = featureRow(page, name);
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(page.getByTestId("inspector-feature-qualifiers")).toBeVisible();
  return page.evaluate(() => {
    const list = document.querySelector('[data-testid="inspector-feature-qualifiers"]');
    if (list === null) return "";
    return [...list.querySelectorAll("input")]
      .map((input) => (input as HTMLInputElement).value)
      .join(" ");
  });
}

export async function selectHistoryNode(page: Page, pattern: RegExp): Promise<void> {
  await openView(page, "History");
  const labels = await page.getByTestId("history-label").allTextContents();
  const index = labels.findIndex((label) => pattern.test(label));
  expect(index, `no History node matching ${String(pattern)}`).toBeGreaterThanOrEqual(0);
  await page.getByTestId("history-event").nth(index).click();
}

export async function closeAndCleanup(context: AcceptanceApp): Promise<void> {
  await forceExit(context.app);
  rmSync(context.root, { recursive: true, force: true });
}

export function capturePath(name: string): string {
  mkdirSync(CAPTURE_DIR, { recursive: true });
  return path.join(CAPTURE_DIR, name);
}
