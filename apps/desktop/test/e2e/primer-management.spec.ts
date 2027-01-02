import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { unzipSync } from "fflate";
import {
  PRIMER_GOLDEN_SEQUENCE,
  PRIMER_GOLDEN_TEMPLATE,
} from "../fixtures/primer-hybridization-golden";
import { PREVIEW_ROW_MARGIN } from "../../src/renderer/src/primer-preview-model";
import { forceExit } from "./force-exit";

/**
 * Primer management E2E: add, edit, recolour and remove one manual primer, and
 * the SnapGene Add Primer workflow end to end.
 *
 * Everything runs against the real Electron renderer, the real core authority
 * and the real in-process `@slapgene/science` `primer-hybridization` operation.
 * The only seam is the documented main-process open/save-dialog path provider,
 * so no primer row, binding site or revision is mocked.
 *
 * The 300 bp template is the R5h `gc-balanced-300-bp` corpus case. Its first 21
 * bases occur exactly once on the top strand, so they are a manual primer with a
 * single exact site at 1-21; `AAAAAAAAAAAAAAAAAAAA` occurs nowhere and must be
 * refused by name.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "primer-management-e2e";

const TEMPLATE =
  "GGTAATCCAGCACAATTCGCGTGTGCTGTTAAATCGTACGACCCGCACCCATTTACACGCCCCTTAGAACTTTGAGCTATCGGAGTCAGTCGCGCCCGTTTAGATGGAAGAGTGTTGGGGACCTGACTGCTGAACAGTCGTTTGATAGACGCTTGGTTCGTACCCCAAGGGTTGTATACTTACCGGAAAAGTGACGTTACTCGCCAGGTGTTTCTTCGCGCCGACTATCAGCTGAGGTGAAATCCGGCGATAAATAACTAAACCGCGGCGTGATAATGGTCCCGCGATGAAATGTGGTAG";
/**
 * Reverse complement of TEMPLATE, computed once and written as a literal so the
 * assertion is independent of the app's own reverse-complement call.
 */
const TEMPLATE_REVERSE_COMPLEMENT =
  "CTACCACATTTCATCGCGGGACCATTATCACGCCGCGGTTTAGTTATTTATCGCCGGATTTCACCTCAGCTGATAGTCGGCGCGAAGAAACACCTGGCGAGTAACGTCACTTTTCCGGTAAGTATACAACCCTTGGGGTACGAACCAAGCGTCTATCAAACGACTGTTCAGCAGTCAGGTCCCCAACACTCTTCCATCTAAACGGGCGCGACTGACTCCGATAGCTCAAAGTTCTAAGGGGCGTGTAAATGGGTGCGGGTCGTACGATTTAACAGCACACGCGAATTGTGCTGGATTACC";
const UNIQUE_PRIMER = "GGTAATCCAGCACAATTCGCG";
/**
 * One internal mismatch at 0-based primer index 14: the remaining exact 3' tail
 * is six bases, below the 8-base floor, so no exact site exists. The tolerant
 * policy finds the full 21-mer at the stored locus on the top strand.
 */
const MISMATCH_PRIMER = "GGTAATCCAGCACACTTCGCG";
const ABSENT_PRIMER = "CCCCCCCCCCCCCCCCCCCC";
/** A 20-mer long enough for the dialog's 18-base annealed policy. */
const REPEATED_PRIMER = "GGCATCCAGTTACGTAGCTA";
/** Two copies of REPEATED_PRIMER at 0-based 0 and 30, separated by a spacer. */
const TWO_COPY_TEMPLATE = `${REPEATED_PRIMER}TTTTTTTTTT${REPEATED_PRIMER}`;
/** A 500 bp template with 25 exact copies of REPEATED_PRIMER. */
const REPEATED_TEMPLATE = REPEATED_PRIMER.repeat(25);
/** The committed circular pUC19 fixture. */
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
/**
 * A 20-mer whose top-strand footprint wraps the pUC19 origin: the last ten
 * bases followed by the first ten. The science operation reports it with
 * `end < start`, which the preview names as an undrawable arc.
 */
const PUC19_WRAPPED_ORIGIN_PRIMER = "CCCTTTCGTCTCGCGCGTTT";

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly target: string;
}

/** One GenBank feature to author into a test workspace, 0-based half-open. */
interface WorkspaceFeature {
  readonly start: number;
  readonly end: number;
  readonly label: string;
}

function genbank(name: string, residues: string, feature?: WorkspaceFeature): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  const features =
    feature === undefined
      ? ["FEATURES             Location/Qualifiers"]
      : [
          "FEATURES             Location/Qualifiers",
          `     misc_feature    ${String(feature.start + 1)}..${String(feature.end)}`,
          `                     /label="${feature.label}"`,
        ];
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 12-NOV-2026`,
    "DEFINITION  Primer management probe.",
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    primer-management.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "COMMENT     Synthetic primer-management template.",
    ...features,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(residues: string = TEMPLATE, feature?: WorkspaceFeature): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-primer-management-"));
  const target = path.join(root, "primer_management.gb");
  writeFileSync(target, genbank("PRIMERMGMT", residues, feature));
  return { root, userDataDir: path.join(root, "user-data"), target };
}

interface PrimerPolicy {
  readonly mismatchPolicy: "exact" | "single-isolated";
  readonly anchoring?: "3-prime" | "5-prime";
  readonly minimumAnnealedBases: number;
  readonly minimumTmCelsius: number | null;
}

/**
 * Seed the small/large policy in the same settings file the main process reads,
 * so a launch starts with a known analysis policy instead of the built-in
 * default. Both template sizes get the same policy; the 300 bp fixture uses the
 * small slot either way.
 */
function writePrimerPolicySettings(workspace: Workspace, policy: PrimerPolicy): void {
  mkdirSync(workspace.userDataDir, { recursive: true });
  writeFileSync(
    path.join(workspace.userDataDir, "settings.json"),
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
            appearance: "system",
          },
          enzymeSets: { userSets: [] },
          hybridization: {
            smallTemplatePolicy: policy,
            largeTemplatePolicy: policy,
            largeTemplateThresholdBases: 1500,
          },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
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

async function showPrimers(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "Primers", exact: true }).click();
  await expect(page.getByTestId("primers-table")).toBeVisible();
}

async function showHistory(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "History", exact: true }).click();
  await expect(page.getByTestId("history-table")).toBeVisible();
}

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function infoText(page: Page, testId: string): Promise<string> {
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

function primerRows(page: Page): Locator {
  return page.getByTestId("primers-table").getByTestId("primers-table-row");
}

/**
 * The 0-based half-open start the Primers table shows for the first row, or
 * `null` when the row shows no span. Read from the cell text, so a healed span
 * is compared with the canvas the way a user reads it.
 */
async function tableBindingStart(page: Page): Promise<number | null> {
  await showPrimers(page);
  const text = await primerRows(page).first().getByTestId("primer-binding").innerText();
  const match = /^(\d+)\S(\d+)/u.exec(text.trim());
  return match === null ? null : Number(match[1]);
}

/** The mounted persistent OVE surfaces; both exist for the active document. */
function mapSurface(page: Page): Locator {
  return page.locator('.ove-surface[data-panel="map"]');
}

function sequenceSurface(page: Page): Locator {
  return page.locator('.ove-surface[data-panel="sequence"]');
}

/**
 * The single core primer id drawn in the sequence view. OVE draws one `<g>` per
 * row a primer spans, so the element count depends on the row width; the id set
 * is the honest measure of "how many primers are drawn".
 */
async function sequencePrimerIds(page: Page): Promise<readonly string[]> {
  return sequenceSurface(page)
    .locator("g.veRowViewPrimer")
    .evaluateAll((elements) => [
      ...new Set(elements.map((element) => element.getAttribute("data-id") ?? "")),
    ]);
}

/**
 * The primer as the map draws it: OVE's circular arc for a plasmid, or its
 * linear-row group for a linear document. Both carry the same core primer id.
 */
function mapPrimerDrawings(page: Page): Locator {
  return mapSurface(page).locator("path.veCircularViewPrimer, g.veRowViewPrimer");
}

/** The map's drawn primer ids, from the circular arc or the linear row group. */
async function mapPrimerIds(page: Page): Promise<readonly string[]> {
  return mapPrimerDrawings(page).evaluateAll((elements) => [
    ...new Set(elements.map((element) => element.id || element.getAttribute("data-id") || "")),
  ]);
}

/** A chosen hex colour as the browser reports it in a computed `stroke`. */
function cssRgb(hex: string): string {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16));
  return `rgb(${String(channels[0])}, ${String(channels[1])}, ${String(channels[2])})`;
}

/**
 * The primer hatch colour a surface actually paints.
 *
 * Every mounted editor shares the core primer id, so the hatch pattern must be
 * scoped to the editor and defined inside that surface's own `<svg>`: an
 * unscoped pattern id resolves to the first editor's definition and every other
 * view paints no colour at all. Asserting the pattern is present in this
 * surface and carries the primer's own colour covers both halves.
 */
async function expectPrimerHatchColor(surface: Locator, hex: string): Promise<void> {
  const drawing = surface.locator("g.veRowViewPrimer, path.veCircularViewPrimer").first();
  const patternId = await drawing.evaluate((element) => {
    const path = element.matches("path") ? element : element.querySelector("path[fill^='url(#']");
    return /^url\(#(.+)\)$/u.exec(path?.getAttribute("fill") ?? "")?.[1] ?? null;
  });
  expect(patternId).not.toBeNull();
  // The annotation id can contain a colon (`primer:…`), so the id is matched
  // as an attribute rather than a CSS id selector.
  const pattern = surface.locator(`pattern[id="${patternId ?? "missing"}"]`);
  await expect(pattern).toHaveCount(1);
  const style = await pattern.locator("path").getAttribute("style");
  expect(style).toContain(`stroke: ${cssRgb(hex)}`);
}

/**
 * The widest rendered sequence row beside the panel width it was fitted to.
 *
 * OVE writes the drawn row width into the row text's `textLength`, so this
 * measures the pixels the user sees rather than the plan's own arithmetic.
 */
async function previewRowFill(
  dialog: Locator,
): Promise<{ readonly drawn: number; readonly panel: number; readonly charWidth: number }> {
  return dialog.getByTestId("primer-hybridization-preview-canvas").evaluate((canvas) => {
    const lengths = [...canvas.querySelectorAll(".ve-row-item-sequence text")].map((text) =>
      Number(text.getAttribute("textLength") ?? "0"),
    );
    const window = canvas.closest<HTMLElement>("[data-preview-width]");
    return {
      drawn: Math.max(0, ...lengths),
      panel: Number(window?.dataset["previewWidth"] ?? "0"),
      charWidth: Number(window?.dataset["previewCharWidth"] ?? "0"),
    };
  });
}

function viewTab(page: Page, name: string): Locator {
  return page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true });
}

/**
 * A 21-base primer at 0-based 20..41. The template's first 21 bases are already
 * a unique manual primer in this suite, so this one starts 20 bases in and is
 * likewise unique on both strands.
 */
const SHIFTED_PRIMER = TEMPLATE.slice(20, 41);
const INSERTED_BASES = "GGGGGGGGGG";

interface PrimerRowGeometry {
  readonly id: string;
  /** The wrapper's absolute left offset inside the row, in pixels. */
  readonly left: number;
  /** The wrapper's width attribute, `bases * charWidth + 5`. */
  readonly width: number;
}

/**
 * The drawn primer's row-view position.
 *
 * OVE wraps every annotation in `svg.veRowViewAnnotationPosition` with
 * `style.left = start * charWidth` and `width = span * charWidth + 5` (the fixed
 * label pad in the pinned fork's `AnnotationPositioner`). Geometry, not
 * presence, is what proves the projection moved the primer.
 */
async function primerGeometry(page: Page, surfaceSelector: string): Promise<PrimerRowGeometry> {
  return page.evaluate((selector) => {
    const surface = document.querySelector(selector);
    const group = surface?.querySelector("g.veRowViewPrimer");
    const wrapper = group?.closest("svg.veRowViewAnnotationPosition");
    if (!(wrapper instanceof SVGSVGElement)) {
      throw new Error("the view draws no primer position wrapper");
    }
    const left = Number.parseFloat(wrapper.style.left);
    const width = Number.parseFloat(wrapper.getAttribute("width") ?? "");
    if (!Number.isFinite(left) || !Number.isFinite(width)) {
      throw new Error("the primer position has no numeric geometry");
    }
    return { id: group?.getAttribute("data-id") ?? "", left, width };
  }, surfaceSelector);
}

async function primerRowGeometry(page: Page): Promise<PrimerRowGeometry> {
  return primerGeometry(page, '.ove-surface--active[data-panel="sequence"]');
}

/** The active map's primer geometry; a linear document's map is LinearView. */
async function mapPrimerGeometry(page: Page): Promise<PrimerRowGeometry> {
  return primerGeometry(page, '.ove-surface--active[data-panel="map"]');
}

/** The width one rendered base occupies, from the wrapper's own geometry. */
function renderedCharWidth(geometry: PrimerRowGeometry, bases: number): number {
  return (geometry.width - 5) / bases;
}

/**
 * Whether the first drawn primer lane sits above (top strand) or below (bottom
 * strand) the first sequence row of the preview's linear view.
 */
async function primerLaneSide(dialog: Locator): Promise<"above" | "below" | "overlap"> {
  return dialog.evaluate((scope) => {
    const primer = scope.querySelector(".veRowView g.veRowViewPrimer");
    const sequence = scope.querySelector(".veRowView .veRowItemSequenceContainer");
    if (!(primer instanceof SVGGElement) || !(sequence instanceof HTMLElement)) {
      throw new Error("the preview draws no primer lane or sequence row");
    }
    const primerBox = primer.getBoundingClientRect();
    const sequenceBox = sequence.getBoundingClientRect();
    if (primerBox.bottom <= sequenceBox.top + 1) return "above";
    if (primerBox.top >= sequenceBox.bottom - 1) return "below";
    return "overlap";
  });
}

/** The window's rendered sequence letters across every row, letters only. */
async function previewSequenceLetters(dialog: Locator): Promise<string> {
  const text = await dialog
    .locator(".veRowView .veRowItemSequenceContainer")
    .evaluateAll((elements) => elements.map((element) => element.textContent ?? "").join(""));
  return text.replace(/[^A-Za-z]/gu, "").toUpperCase();
}

/** pUC19's ORIGIN residues, for checking the wrapped window's two flanks. */
function puc19Residues(): string {
  const text = readFileSync(PUC19_FIXTURE, "utf8");
  const match = /ORIGIN\s*\n([\s\S]*?)\/\//u.exec(text);
  if (match === null) throw new Error("the pUC19 fixture has no ORIGIN block");
  return (match[1] ?? "").replace(/[^acgtACGT]/gu, "").toUpperCase();
}

/** The 1-based window label the preview window's data attributes imply. */
async function previewWindowLabel(window: Locator): Promise<string> {
  const start = Number(await window.getAttribute("data-window-start"));
  const length = Number(await window.getAttribute("data-window-length"));
  const documentLength = Number(await window.getAttribute("data-document-length"));
  const wraps = (await window.getAttribute("data-window-wraps")) === "true";
  const end = start + length;
  return wraps
    ? `${String(start + 1)}–${String(documentLength)} + 1–${String(end - documentLength)}`
    : `${String(start + 1)}–${String(end)}`;
}

/** Click inside the first sequence line, which puts the caret near `offset` px. */
async function clickResidue(page: Page, offset: number): Promise<void> {
  const line = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(offset, box.width - 4), box.y + box.height / 2);
}

/**
 * Insert bases at the caret through OVE's own insertion bubble, the same path a
 * user takes, and return the 0-based caret the bases were written at.
 */
async function insertBasesAtResidue(page: Page, offset: number, bases: string): Promise<number> {
  await clickResidue(page, offset);
  const caret = Number(await infoText(page, "info-selection-caret"));
  await page.keyboard.press("A");
  const input = page.locator("#sequenceInputBubble input");
  await expect(input).toBeFocused();
  await input.fill(bases);
  await input.press("Enter");
  return caret;
}

/**
 * The primer's persisted `snapgene.bindingSite.location`, read from the project
 * container's own document record.
 *
 * The test unpacks the container instead of importing the formats codec: that
 * package's index pulls the pinned bio-parsers source tree into the Playwright
 * process, which this suite never loads.
 */
function storedPrimerBinding(projectPath: string): string {
  const entries = unzipSync(new Uint8Array(readFileSync(projectPath)));
  for (const bytes of Object.values(entries)) {
    const text = new TextDecoder().decode(bytes);
    if (!text.includes('"primers"')) continue;
    const parsed = JSON.parse(text) as {
      readonly primers?: readonly {
        readonly metadata?: {
          readonly snapgene?: { readonly bindingSite?: { readonly location?: unknown } };
        };
      }[];
    };
    for (const primer of parsed.primers ?? []) {
      const location = primer.metadata?.snapgene?.bindingSite?.location;
      if (typeof location === "string") return location;
    }
  }
  throw new Error("the project container stores no primer binding site");
}

/**
 * The SnapGene metadata keys the saved project actually wrote for its first
 * primer. Insertion decorations are editor state, so a saved primer must carry
 * its binding without inventing `recognition`, `flank` or `annotations` fields.
 */
function storedPrimerSnapgeneKeys(projectPath: string): readonly string[] {
  const entries = unzipSync(new Uint8Array(readFileSync(projectPath)));
  for (const bytes of Object.values(entries)) {
    const text = new TextDecoder().decode(bytes);
    if (!text.includes('"primers"')) continue;
    const parsed = JSON.parse(text) as {
      readonly primers?: readonly {
        readonly metadata?: { readonly snapgene?: Record<string, unknown> };
      }[];
    };
    for (const primer of parsed.primers ?? []) {
      const snapgene = primer.metadata?.snapgene;
      if (snapgene !== undefined) return Object.keys(snapgene);
    }
  }
  throw new Error("the project container stores no primer metadata");
}

/**
 * Enter is the dialog's apply gesture. The sequence field keeps focus through
 * the analysis, so this is the path a keyboard user takes after typing.
 */
test("applies the Add Primer dialog with Enter like the footer action", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Enter probe");
    await dialog.getByTestId("primer-sequence-input").fill(UNIQUE_PRIMER);
    await expect(dialog.getByTestId("primer-science-site-count")).toHaveText("1 exact site");

    await dialog.getByTestId("primer-sequence-input").press("Enter");
    await expect(dialog).toHaveCount(0);
    await showPrimers(page);
    await expect(primerRows(page)).toHaveCount(1);
    await expect(primerRows(page).first().getByTestId("primer-name")).toHaveText("Enter probe");
    expect(await infoText(page, "info-document-primers")).toBe("1");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("adds a manual primer, undoes and redoes, edits it, recolours it, removes it with undo, and round-trips a project", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    expect(await infoText(page, "info-document-revision")).toBe("0");
    expect(await infoText(page, "info-document-primers")).toBe("0");

    // Before any primer exists neither view draws a primer element. Both
    // surfaces are mounted for the active document; the sequence one is visible
    // only when its view tab is active. This 300 bp GenBank document is linear,
    // so its map is OVE's LinearView and draws row primers, not circular arcs.
    await expect(mapSurface(page).locator(".veLinearView")).toBeVisible();
    await expect(mapPrimerDrawings(page)).toHaveCount(0);
    await expect(sequenceSurface(page).locator("g.veRowViewPrimer")).toHaveCount(0);

    // Ctrl+R opens the dialog while a DNA document is open.
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("heading", { level: 2, name: "Add Primer for PRIMERMGMT", exact: true }),
    ).toBeVisible();
    // A new primer starts compact: the insertion cards appear only when the
    // sequence field is edited, matching SnapGene's basic first state.
    await expect(dialog.getByTestId("primer-insertion-tools")).toHaveCount(0);

    // The name is required, and a missing sequence is named before any command.
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog.getByTestId("primer-identity-error")).toHaveText("Enter a primer name.");
    await dialog.getByTestId("primer-identity-name").fill("Manual forward");
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog.getByTestId("primer-edit-error")).toHaveText(
      "Enter a primer sequence before binding it.",
    );

    // The science operation supplies the length, GC, Tm and the single site.
    await dialog.getByTestId("primer-sequence-input").fill(UNIQUE_PRIMER);
    await expect(dialog.getByTestId("primer-insertion-tools")).toBeVisible();
    // Each card previews the bases Insert will add, so the orientation toggle
    // must flip the shown DNA. A ticked Reverse complement that leaves the
    // forward sequence on screen is the defect this covers.
    const featureDna = dialog.getByTestId("primer-short-feature-dna");
    await expect(featureDna).toHaveText("CACCATCACCATCACCAT");
    await dialog.getByTestId("primer-short-feature-reverse-complement").check();
    await expect(featureDna).toHaveText("ATGGTGATGGTGATGGTG");
    await dialog.getByTestId("primer-short-feature-reverse-complement").uncheck();
    await expect(featureDna).toHaveText("CACCATCACCATCACCAT");
    const motif = dialog.getByTestId("primer-enzyme-motif-summary");
    await expect(motif).toContainText("Motif GAATTC");
    await dialog.getByTestId("primer-enzyme-search").fill("BsaI");
    await dialog.getByTestId("primer-enzyme-search").press("Enter");
    await expect(dialog.getByTestId("primer-enzyme-recognition")).toHaveText("GGTCTC");
    await expect(motif).toContainText("Motif GGTCTC");
    await dialog.getByTestId("primer-enzyme-reverse-complement").check();
    await expect(motif).toContainText("Motif GAGACC");
    await dialog.getByTestId("primer-enzyme-reverse-complement").uncheck();
    await expect(motif).toContainText("Motif GGTCTC");
    await expect(dialog.getByTestId("primer-science-length")).toHaveText("21 bases");
    await expect(dialog.getByTestId("primer-science-gc")).toHaveText("52.4%");
    await expect(dialog.getByTestId("primer-science-site-count")).toHaveText("1 exact site");
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
    await expect(dialog.getByTestId("primer-science-annealed")).toHaveText("21 bases");
    await expect(dialog.getByTestId("primer-science-extension")).toHaveText("0 bases");
    await expect(dialog.getByTestId("primer-science-tm")).toHaveText("58.4 °C");
    // A sole site needs no radio choice; the compact metrics row names both
    // halves: the primer totals on the left and the resolved locus on the right.
    await expect(dialog.getByTestId("primer-edit-sites")).toHaveCount(0);
    const summary = dialog.getByTestId("primer-science-summary");
    await expect(summary).toContainText("Primer: 21 bases · 52.4% GC · 1 exact site");
    await expect(summary).toContainText(
      "Binding site: 1..21 · top strand (+) · 21 bases annealed · 0 bases extension · Tm 58.4 °C",
    );
    await expect(dialog.getByTestId("primer-edit-limits")).toHaveText(
      "Exact match, anchored at the 3′ end: at least 8 bases and Tm at least 10 °C.",
    );

    // The preview is a sequence window around the chosen site, drawn by OVE's
    // own rows with one external label on the primer's top strand.
    const previewWindow = dialog.getByTestId("primer-hybridization-preview-window");
    await expect(previewWindow).toBeVisible();
    const windowLabel = await previewWindowLabel(previewWindow);
    await expect(dialog.getByTestId("primer-hybridization-preview-canvas")).toHaveAccessibleName(
      new RegExp(
        `^Primer binding preview: \\d+ bp sequence window covering document bases ${windowLabel}`,
        "u",
      ),
    );
    await expect(previewWindow).toHaveAttribute("data-document-topology", "linear");
    await expect(previewWindow).toHaveAttribute("data-site-strand", "1");
    await expect(previewWindow).toHaveAttribute("data-primer-annealed-length", "21");
    await expect(
      dialog
        .locator(".primer-binding-preview__rows .veLabelText")
        .filter({ hasText: "Manual forward" })
        .first(),
    ).toHaveText("Manual forward");
    await expect(dialog.locator(".veRowView")).toBeVisible();
    await expect(dialog.locator(".veCircularView")).toHaveCount(0);
    await expect(dialog.locator(".veRowView g.veRowViewPrimer").first()).toBeVisible();
    expect(await primerLaneSide(dialog)).toBe("above");
    // The rows fill the measured panel: at most two bases of slack remain to
    // the right of the widest rendered row.
    const fill = await previewRowFill(dialog);
    expect(fill.panel).toBeGreaterThan(0);
    expect(fill.charWidth).toBeGreaterThan(0);
    expect(fill.panel - (fill.drawn + PREVIEW_ROW_MARGIN)).toBeLessThan(2 * fill.charWidth);
    // The preview is the visual evidence for the sequence: the summary names
    // the whole primer as one annealed run and an untailed primer shows no
    // split legend, so the duplicate annotation surfaces stay gone.
    await expect(dialog.getByTestId("primer-science-summary")).toContainText(
      `Binding site: 1..21 · top strand (+) · 21 bases annealed · 0 bases extension`,
    );
    await expect(dialog.getByTestId("primer-hybridization-preview-split")).toHaveCount(0);
    await expect(dialog.getByTestId("primer-sequence-highlight")).toHaveCount(0);
    await expect(dialog.getByTestId("primer-sequence-annotations")).toHaveCount(0);

    // The shell never scrolls: the body is the labelled keyboard scroll region.
    const body = dialog.getByTestId("primer-edit-body");
    await expect(body).toHaveAttribute("tabindex", "0");
    await expect(body).toHaveAttribute("aria-label", "Primer fields");
    await expect(dialog.getByTestId("primer-edit-footer")).toBeVisible();
    const mode = process.env.SLAPGENE_E2E_WINDOW_SIZE;
    if (mode === "minimum") {
      const footerBox = await dialog.getByTestId("primer-edit-footer").boundingBox();
      const viewport = page.viewportSize();
      expect(footerBox).not.toBeNull();
      if (footerBox !== null && viewport !== null) {
        expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(viewport.height);
      }
    }

    // The swatch trigger opens SnapGene's palette; choosing Blue writes the
    // preset hex value and the text field stays available for exact values.
    await dialog.getByTestId("primer-identity-color-picker").click();
    const colourPopover = page.getByRole("dialog", { name: "Select primer colour" });
    await expect(colourPopover).toBeVisible();
    const pickerEvidenceDir = path.resolve(
      APP_ROOT,
      "../..",
      ".opencode/work/add-primer-polish/visual",
    );
    mkdirSync(pickerEvidenceDir, { recursive: true });
    await page.screenshot({
      path: path.join(pickerEvidenceDir, "add-primer-colour-picker.png"),
    });
    await page.getByTestId("primer-identity-color-picker-option-blue").click();
    await expect(dialog.getByTestId("primer-identity-color")).toHaveValue("#0000ff");
    await expect(page.getByTestId("primer-identity-color-picker-option-blue")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(colourPopover).toHaveCount(0);
    await dialog.getByTestId("primer-identity-color").fill("#3366CC");
    await dialog
      .getByTestId("primer-identity-description")
      .fill("Manual primer from the R7 template");
    // The preview is the normalised document value, not the typed text.
    await expect(dialog.locator('[data-color="#3366cc"]')).toHaveCount(1);
    // The preview's own OVE rows paint the same colour, in a hatch defined
    // inside the preview's editor rather than borrowed from the main surface.
    await expectPrimerHatchColor(dialog.locator(".primer-binding-preview__rows"), "#3366cc");

    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    await showPrimers(page);
    await expect(primerRows(page)).toHaveCount(1);
    const added = primerRows(page).first();
    await expect(added.getByTestId("primer-name")).toHaveText("Manual forward");
    await expect(added.getByTestId("primer-binding")).toContainText("0–21");
    await expect(added.getByTestId("primer-strand")).toHaveText("forward strand");
    await expect(added).toContainText(UNIQUE_PRIMER);
    await expect(added).toContainText("Manual primer from the R7 template");
    expect(await infoText(page, "info-document-primers")).toBe("1");
    expect(await infoText(page, "info-document-revision")).toBe("1");
    expect(await infoText(page, "info-document-history")).toBe("2");

    // The same primer is now a real OVE annotation: one row primer on the
    // linear map and one underlay in the sequence view, carrying the core
    // primer id.
    const mapIds = await mapPrimerIds(page);
    expect(mapIds).toHaveLength(1);
    const sequenceIds = await sequencePrimerIds(page);
    expect(sequenceIds).toEqual(mapIds);
    expect(mapIds[0]).not.toBe("");
    await viewTab(page, "Sequence").click();
    await expect(sequenceSurface(page).locator("g.veRowViewPrimer").first()).toBeVisible();
    await expectPrimerHatchColor(sequenceSurface(page), "#3366cc");
    await viewTab(page, "Map").click();
    await expect(mapPrimerDrawings(page).first()).toBeVisible();
    await expectPrimerHatchColor(mapSurface(page), "#3366cc");

    // One add-primer command: one History node with the primer's own name.
    await showHistory(page);
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Add primer Manual forward" }),
    ).toHaveCount(1);

    // Undo removes it, redo restores it with the same binding site.
    await showPrimers(page);
    await page.keyboard.press("Control+z");
    await expect(primerRows(page)).toHaveCount(0);
    expect(await infoText(page, "info-document-primers")).toBe("0");
    expect(await infoText(page, "info-document-revision")).toBe("2");
    expect(await infoText(page, "info-document-history")).toBe("3");
    await page.keyboard.press("Control+Shift+z");
    await expect(primerRows(page)).toHaveCount(1);
    await expect(primerRows(page).first().getByTestId("primer-binding")).toContainText("0–21");
    expect(await infoText(page, "info-document-revision")).toBe("3");

    // The Primers table selection is the source for the row commands.
    await primerRows(page).first().click();
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-primer-color")).toHaveValue("#3366cc");
    const primerId = await factValue(inspector, "Primer ID");
    expect(primerId).not.toBe("");

    // The row menu reaches the same dialog as the menu command.
    await primerRows(page).first().click({ button: "right" });
    const rowMenu = page.getByRole("menu", { name: "Primer row actions" });
    const rowEdit = rowMenu.getByRole("menuitem", { name: "Edit Primer…", exact: true });
    await expect(rowEdit).toBeVisible();
    await rowEdit.click();
    const rowDialog = page.getByTestId("primer-edit-dialog");
    await expect(rowDialog).toBeVisible();
    await expect(rowDialog.getByTestId("primer-identity-name")).toHaveValue("Manual forward");
    await page.keyboard.press("Escape");
    await expect(rowDialog).toHaveCount(0);

    const editItem = await menuItem(page, "Primers", /^Edit Primer/);
    await expect(editItem).toHaveAttribute("data-availability", "available");
    await editItem.click();
    const editDialog = page.getByTestId("primer-edit-dialog");
    await expect(editDialog.getByTestId("primer-identity-name")).toHaveValue("Manual forward");
    await expect(editDialog.getByTestId("primer-sequence-input")).toHaveValue(UNIQUE_PRIMER);
    // Editing an existing primer opens with the detailed cards already shown.
    await expect(editDialog.getByTestId("primer-insertion-tools")).toBeVisible();
    // An unchanged sequence still resolves its stored site, so the summary shows
    // that locus rather than requiring a new one.
    await expect(editDialog.getByTestId("primer-science-site")).toHaveText(
      "1..21 · top strand (+)",
    );
    await expect(editDialog.getByTestId("primer-science-summary")).toContainText(
      "Binding site: 1..21 · top strand (+) · 21 bases annealed",
    );
    await editDialog.getByTestId("primer-identity-name").fill("Manual primer renamed");
    // The preview's primer label follows the name as it is typed.
    await expect(
      editDialog
        .locator(".primer-binding-preview__rows .veLabelText")
        .filter({ hasText: "Manual primer renamed" })
        .first(),
    ).toHaveText("Manual primer renamed");
    await editDialog.getByTestId("primer-identity-color").fill("#ff8800");
    await editDialog.getByTestId("primer-edit-submit").click();
    await expect(editDialog).toHaveCount(0);

    await expect(primerRows(page).first().getByTestId("primer-name")).toHaveText(
      "Manual primer renamed",
    );
    // A name and colour edit never moves the primer.
    await expect(primerRows(page).first().getByTestId("primer-binding")).toContainText("0–21");
    await expect(primerRows(page).first().getByTestId("primer-strand")).toHaveText(
      "forward strand",
    );
    await expect(inspector.getByTestId("inspector-primer-color")).toHaveValue("#ff8800");
    expect(await infoText(page, "info-document-revision")).toBe("4");
    await expectPrimerHatchColor(sequenceSurface(page), "#ff8800");
    await showHistory(page);
    await expect(page.getByTestId("history-event-count")).toContainText("5 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(5);
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Update primer Manual primer renamed" }),
    ).toHaveCount(1);
    await showPrimers(page);

    // Primer Color changes only the colour through one update-primer command.
    const colourItem = await menuItem(page, "Primers", /^Primer Color/);
    await expect(colourItem).toHaveAttribute("data-availability", "available");
    await colourItem.click();
    const colourDialog = page.getByTestId("primer-color-dialog");
    await expect(colourDialog.getByTestId("primer-color-input")).toHaveValue("#ff8800");
    await colourDialog.getByTestId("primer-color-input").fill("#cc0000");
    await colourDialog.getByTestId("primer-color-submit").click();
    await expect(colourDialog).toHaveCount(0);
    await expect(inspector.getByTestId("inspector-primer-color")).toHaveValue("#cc0000");
    await expectPrimerHatchColor(sequenceSurface(page), "#cc0000");
    await expectPrimerHatchColor(mapSurface(page), "#cc0000");
    await expect(primerRows(page).first().getByTestId("primer-name")).toHaveText(
      "Manual primer renamed",
    );
    await expect(primerRows(page).first().getByTestId("primer-binding")).toContainText("0–21");
    expect(await infoText(page, "info-document-revision")).toBe("5");
    await showHistory(page);
    await expect(page.getByTestId("history-event-count")).toContainText("6 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(6);
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Update primer Manual primer renamed" }),
    ).toHaveCount(2);
    await showPrimers(page);

    // Removal asks for confirmation and one undo restores the record.
    const removeItem = await menuItem(page, "Primers", "Remove Primer");
    await expect(removeItem).toHaveAttribute("data-availability", "available");
    await removeItem.click();
    const confirm = page.getByTestId("primer-remove-dialog");
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("Manual primer renamed");
    await expect(confirm).toContainText("One undo restores it");
    await confirm.getByTestId("primer-remove-dialog-confirm").click();
    await expect(confirm).toHaveCount(0);
    await expect(primerRows(page)).toHaveCount(0);
    expect(await infoText(page, "info-document-primers")).toBe("0");
    expect(await infoText(page, "info-document-revision")).toBe("6");
    await showHistory(page);
    await expect(page.getByTestId("history-event-count")).toContainText("7 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(7);
    await expect(
      page.getByTestId("history-label").filter({ hasText: `Remove primer ${primerId}` }),
    ).toHaveCount(1);
    await showPrimers(page);

    await page.keyboard.press("Control+z");
    await expect(primerRows(page)).toHaveCount(1);
    await expect(primerRows(page).first().getByTestId("primer-name")).toHaveText(
      "Manual primer renamed",
    );
    await primerRows(page).first().click();
    await expect(inspector.getByTestId("inspector-primer-color")).toHaveValue("#cc0000");
    await showHistory(page);
    await expect(page.getByTestId("history-event-count")).toContainText("8 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(8);
    await expect(page.getByTestId("history-label").filter({ hasText: /^Undo$/u })).toHaveCount(2);
    await showPrimers(page);

    // Save As a project container, reopen it, and prove the primer survived with
    // its binding site, name, description and colour.
    const projectPath = path.join(workspace.root, "primer_roundtrip.sdna");
    await setSeamPath(app, "setNextSavePath", projectPath);
    const saveAs = await menuItem(page, "File", "Save As…");
    await saveAs.click();
    await expect.poll(() => existsSync(projectPath)).toBe(true);

    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await openFile(page, app, projectPath);

    expect(await infoText(page, "info-document-primers")).toBe("1");
    await showPrimers(page);
    await expect(primerRows(page)).toHaveCount(1);
    // The annotation is still rendered by OVE after the project round-trip.
    expect(await mapPrimerIds(page)).toEqual(mapIds);
    expect(await sequencePrimerIds(page)).toEqual(mapIds);
    const reopened = primerRows(page).first();
    await expect(reopened.getByTestId("primer-name")).toHaveText("Manual primer renamed");
    await expect(reopened.getByTestId("primer-binding")).toContainText("0–21");
    await expect(reopened.getByTestId("primer-strand")).toHaveText("forward strand");
    await expect(reopened).toContainText(UNIQUE_PRIMER);
    await expect(reopened).toContainText("Manual primer from the R7 template");
    await reopened.click();
    await expect(inspector.getByTestId("inspector-primer-name")).toHaveValue(
      "Manual primer renamed",
    );
    await expect(inspector.getByTestId("inspector-primer-notes")).toHaveValue(
      "Manual primer from the R7 template",
    );
    await expect(inspector.getByTestId("inspector-primer-color")).toHaveValue("#cc0000");
    await expect(inspector.getByTestId("inspector-primer-binding")).toHaveText("0–21");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("accepts an 11-base match at SnapGene's 8-base floor", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    const revision = await infoText(page, "info-document-revision");
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Short probe");
    await dialog.getByTestId("primer-sequence-input").fill(TEMPLATE.slice(0, 11));

    // Eight bases is the floor: an 11-mer is a valid exact site, where the old
    // 18-base policy refused it. The dialog must not submit a shorter match.
    await expect(dialog.getByTestId("primer-science-length")).toHaveText("11 bases");
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..11 · top strand (+)");
    await expect(dialog.getByTestId("primer-science-annealed")).toHaveText("11 bases");
    await expect(dialog.getByTestId("primer-edit-limits")).toContainText("at least 8 bases");
    await expect(dialog.getByTestId("primer-edit-submit")).toBeEnabled();
    // Closing without submitting leaves the document untouched.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("anchors the Add Primer analysis on the 5' end", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Five-prime probe");
    await dialog.getByTestId("primer-sequence-input").fill(`${UNIQUE_PRIMER}CCCC`);

    // The 3' suffix is not in the template, so the default 3'-anchored rule has
    // no site. Switching the visible control to the 5' end finds the prefix and
    // reports the suffix as the extension.
    await expect(dialog.getByTestId("primer-science-summary-nonbinding")).toBeVisible();
    await dialog.getByTestId("primer-policy-anchoring").selectOption("5-prime");
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
    await expect(dialog.getByTestId("primer-science-annealed")).toHaveText("21 bases");
    await expect(dialog.getByTestId("primer-science-extension")).toHaveText("4 bases");
    await expect(dialog.getByTestId("primer-edit-limits")).toContainText("anchored at the 5′ end");
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    await showPrimers(page);
    const row = primerRows(page).first();
    await expect(row.getByTestId("primer-name")).toHaveText("Five-prime probe");
    await expect(row.getByTestId("primer-binding")).toContainText("0–21");

    // The deliberate anchor choice is remembered for this template size.
    const storedPolicy = (): PrimerPolicy | null => {
      try {
        const text = readFileSync(path.join(workspace.userDataDir, "settings.json"), "utf8");
        return (
          JSON.parse(text) as {
            readonly settings: {
              readonly hybridization: { readonly smallTemplatePolicy: PrimerPolicy };
            };
          }
        ).settings.hybridization.smallTemplatePolicy;
      } catch {
        return null;
      }
    };
    await expect.poll(() => storedPolicy()?.anchoring ?? null).toBe("5-prime");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("offers the one-mismatch workflow and states the Tm dependency", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Mismatch probe");
    await dialog.getByTestId("primer-sequence-input").fill(MISMATCH_PRIMER);

    // The stored default is exact, and the six-base 3' tail is below the floor.
    await expect(dialog.getByTestId("primer-science-summary-nonbinding")).toBeVisible();
    await expect(dialog.getByTestId("primer-edit-submit")).toBeDisabled();

    await dialog.getByTestId("primer-policy-mismatch").selectOption("single-isolated");
    // A one-mismatch site has no Tm yet, so the numeric default floor drops it.
    const dependency = dialog.getByTestId("primer-policy-mismatch-dependency");
    await expect(dependency).toBeVisible();
    await expect(dependency).toContainText("no Tm yet");
    await expect(dialog.getByTestId("primer-science-summary-nonbinding")).toBeVisible();

    await dialog.getByTestId("primer-policy-clear-tm").click();
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
    await expect(dialog.getByTestId("primer-edit-submit")).toBeEnabled();
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    await showPrimers(page);
    const row = primerRows(page).first();
    await expect(row.getByTestId("primer-name")).toHaveText("Mismatch probe");
    await expect(row.getByTestId("primer-binding")).toContainText("0–21");

    // The deliberate mismatch-mode change is remembered for the small template.
    // The analysis-only Tm clear is not: the stored floor stays at 10 °C.
    const storedPolicy = (): PrimerPolicy | null => {
      try {
        const text = readFileSync(path.join(workspace.userDataDir, "settings.json"), "utf8");
        return (
          JSON.parse(text) as {
            readonly settings: {
              readonly hybridization: { readonly smallTemplatePolicy: PrimerPolicy };
            };
          }
        ).settings.hybridization.smallTemplatePolicy;
      } catch {
        return null;
      }
    };
    await expect.poll(() => storedPolicy()?.mismatchPolicy ?? null).toBe("single-isolated");
    expect(storedPolicy()?.minimumTmCelsius).toBe(10);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("infers the one-mismatch policy for a stored binding after reopening", async () => {
  const workspace = createWorkspace();
  const projectPath = path.join(workspace.root, "mismatch_reopen.sdna");
  // Store the primer under the tolerant policy with no Tm floor, then reopen it
  // under the exact default: only the inference can explain the missing site.
  writePrimerPolicySettings(workspace, {
    mismatchPolicy: "single-isolated",
    minimumAnnealedBases: 8,
    minimumTmCelsius: null,
  });
  const first = await launchApp(workspace);
  try {
    await openFile(first.page, first.app, workspace.target);
    await first.page.keyboard.press("Control+r");
    const dialog = first.page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Stored mismatch");
    await dialog.getByTestId("primer-sequence-input").fill(MISMATCH_PRIMER);
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    await setSeamPath(first.app, "setNextSavePath", projectPath);
    await (await menuItem(first.page, "File", "Save As…")).click();
    await expect.poll(() => existsSync(projectPath)).toBe(true);
  } finally {
    await forceExit(first.app);
  }

  writePrimerPolicySettings(workspace, {
    mismatchPolicy: "exact",
    minimumAnnealedBases: 8,
    minimumTmCelsius: 10,
  });
  const second = await launchApp(workspace);
  try {
    await openFile(second.page, second.app, projectPath);
    await showPrimers(second.page);
    await primerRows(second.page).first().click();
    await (await menuItem(second.page, "Primers", /^Edit Primer/)).click();
    const dialog = second.page.getByTestId("primer-edit-dialog");
    await expect(dialog.getByTestId("primer-policy-inference")).toContainText(
      "one internal mismatch",
    );
    await expect(dialog.getByTestId("primer-policy-mismatch")).toHaveValue("single-isolated");
    // The stored floor is 10 °C, so the inferred policy still needs the
    // analysis-only clear before the stored site can be shown.
    await expect(dialog.getByTestId("primer-policy-mismatch-dependency")).toBeVisible();
    await dialog.getByTestId("primer-policy-clear-tm").click();
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");

    // Closing without submitting leaves the stored locus exactly as it was.
    await second.page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await showPrimers(second.page);
    await expect(primerRows(second.page).first().getByTestId("primer-binding")).toContainText(
      "0–21",
    );
  } finally {
    await forceExit(second.app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("stores a project hybridization override without a revision or History node", async () => {
  const workspace = createWorkspace();
  const projectPath = path.join(workspace.root, "policy_roundtrip.sdna");
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await setSeamPath(app, "setNextSavePath", projectPath);
    await (await menuItem(page, "File", "Save As…")).click();
    await expect.poll(() => existsSync(projectPath)).toBe(true);
    const revision = await infoText(page, "info-document-revision");
    const history = await infoText(page, "info-document-history");

    await (await menuItem(page, "Primers", "Hybridization Parameters…")).click();
    const parameters = page.getByTestId("hybridization-parameters-dialog");
    await expect(parameters).toBeVisible();
    await expect(parameters.getByTestId("hybridization-use-defaults")).toBeChecked();
    await expect(parameters.getByTestId("hybridization-save")).toBeDisabled();

    await parameters.getByTestId("hybridization-override").check();
    await parameters
      .getByTestId("preference-document-hybridization-mismatch")
      .selectOption("single-isolated");
    await parameters.getByTestId("preference-document-hybridization-bases").fill("14");
    await parameters.getByTestId("preference-document-hybridization-tm").fill("");
    await parameters.getByTestId("hybridization-save").click();
    await expect(parameters).toHaveCount(0);

    // The policy is analysis input: no document revision and no History node.
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(history);

    // Reopen the project: the override is what the Add Primer analysis uses.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await openFile(page, app, projectPath);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(history);

    await page.keyboard.press("Control+r");
    const editor = page.getByTestId("primer-edit-dialog");
    await expect(editor).toBeVisible();
    await editor.getByTestId("primer-identity-name").fill("Policy probe");
    await editor.getByTestId("primer-sequence-input").fill(MISMATCH_PRIMER);
    await expect(editor.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);

    await (await menuItem(page, "Primers", "Hybridization Parameters…")).click();
    const reopened = page.getByTestId("hybridization-parameters-dialog");
    await expect(reopened.getByTestId("hybridization-override")).toBeChecked();
    await expect(reopened.getByTestId("preference-document-hybridization-mismatch")).toHaveValue(
      "single-isolated",
    );
    await expect(reopened.getByTestId("preference-document-hybridization-bases")).toHaveValue("14");
    await expect(reopened.getByTestId("preference-document-hybridization-tm")).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(reopened).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("labels a preview feature once, inside its arrow", async () => {
  const workspace = createWorkspace(TEMPLATE, {
    start: 0,
    end: 60,
    label: "GAP promoter",
  });
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Feature probe");
    await dialog.getByTestId("primer-sequence-input").fill(UNIQUE_PRIMER);
    const rows = dialog.locator(".primer-binding-preview__rows");
    // OVE draws the feature name inside the arrow; the preview must not add its
    // external label line on top of that.
    await expect(rows.locator(".veRowViewFeature").filter({ hasText: "GAP promoter" })).toHaveCount(
      1,
    );
    await expect(
      rows.locator(".veRowViewLabelsContainer").filter({ hasText: "GAP promoter" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("shows the document's other primers in the Add Primer preview", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);

    // Store one primer at the first locus, then open Add Primer near the
    // neighbouring locus; the preview must name the stored primer next to its
    // bar while the candidate is being composed.
    await page.keyboard.press("Control+r");
    let dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Neighbour");
    await dialog.getByTestId("primer-sequence-input").fill(UNIQUE_PRIMER);
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    await page.keyboard.press("Control+r");
    dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Candidate");
    await dialog.getByTestId("primer-sequence-input").fill(SHIFTED_PRIMER);
    await dialog.getByTestId("primer-edit-site-0").check();
    await expect(
      dialog
        .locator(".primer-binding-preview__rows .veLabelText")
        .filter({ hasText: "Neighbour" })
        .first(),
    ).toBeVisible();
    await expect(
      dialog
        .locator(".primer-binding-preview__rows .veLabelText")
        .filter({ hasText: "Candidate" })
        .first(),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("excludes the edited primer from its own preview while both neighbours remain", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);

    // Three primers in the same window: one to edit in the middle and a
    // neighbour on each side. They are added through the dialog, not the store.
    const addPrimer = async (name: string, sequence: string): Promise<void> => {
      await page.keyboard.press("Control+r");
      const dialog = page.getByTestId("primer-edit-dialog");
      await expect(dialog).toBeVisible();
      await dialog.getByTestId("primer-identity-name").fill(name);
      await dialog.getByTestId("primer-sequence-input").fill(sequence);
      if ((await dialog.getByTestId("primer-edit-sites").count()) > 0) {
        await dialog.getByTestId("primer-edit-site-0").check();
      }
      await expect(dialog.getByTestId("primer-edit-submit")).toBeEnabled();
      await dialog.getByTestId("primer-edit-submit").click();
      await expect(dialog).toHaveCount(0);
    };
    await addPrimer("Left primer", UNIQUE_PRIMER);
    await addPrimer("Middle primer", SHIFTED_PRIMER);
    await addPrimer("Right primer", TEMPLATE.slice(40, 61));

    await showPrimers(page);
    await expect(primerRows(page)).toHaveCount(3);
    const middleRow = primerRows(page).filter({
      has: page.getByTestId("primer-name").getByText("Middle primer", { exact: true }),
    });
    await expect(middleRow).toHaveCount(1);
    await middleRow.click();
    const revision = await infoText(page, "info-document-revision");
    const editItem = await menuItem(page, "Primers", /^Edit Primer/);
    await editItem.click();
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("21..41 · top strand (+)");

    // The candidate is drawn once by the preview and the two genuine
    // neighbours are drawn too; the edited primer's stored projection is not
    // repeated. Distinct primer ids are the honest measure: three, not four.
    const drawnIds = await dialog
      .locator(".primer-binding-preview__rows g.veRowViewPrimer")
      .evaluateAll((elements) => [
        ...new Set(elements.map((element) => element.getAttribute("data-id") ?? "")),
      ]);
    expect(drawnIds).toHaveLength(3);
    const labels = dialog.locator(".primer-binding-preview__rows .veLabelText");
    await expect(labels.filter({ hasText: "Left primer" }).first()).toBeVisible();
    await expect(labels.filter({ hasText: "Middle primer" }).first()).toBeVisible();
    await expect(labels.filter({ hasText: "Right primer" }).first()).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await infoText(page, "info-document-revision")).toBe(revision);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * The preview ruler is the document's, not the throwaway window's: a primer at
 * 0-based 200 opens a window that starts well past base 1, and every number it
 * shows is still a document coordinate.
 */
test("shows document coordinates at a nonzero template offset", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Offset primer");
    await dialog.getByTestId("primer-sequence-input").fill(TEMPLATE.slice(200, 221));
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("201..221 · top strand (+)");

    const window = dialog.getByTestId("primer-hybridization-preview-window");
    const windowStart = Number(await window.getAttribute("data-window-start"));
    const windowLength = Number(await window.getAttribute("data-window-length"));
    expect(windowStart).toBeGreaterThan(1);
    const rows = dialog.getByTestId("primer-hybridization-preview-ruler-row");
    await expect(rows.first()).toHaveAttribute("data-document-start", String(windowStart));
    await expect(rows.last()).toHaveAttribute(
      "data-document-end",
      String(windowStart + windowLength - 1),
    );
    const ruler = dialog.getByTestId("primer-hybridization-preview-document-ruler");
    await expect(ruler).toContainText(`bases ${String(windowStart + 1)}–`);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await infoText(page, "info-document-revision")).toBe("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * One observable policy: the mismatch control and both floors drive the same
 * request, the site table and summary disclose an imperfect site as not exact,
 * and a positive floor refuses an unknown-Tm candidate while the explicit
 * no-floor state allows it.
 */
test("applies the mismatch policy, discloses the mismatch and enforces the unknown-Tm rule", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Mismatched probe");

    // The primer has one internal unpaired base (G against the template's T)
    // and a five-base paired 3' end, so exact matching finds nothing at all.
    const mismatchPrimer = `${UNIQUE_PRIMER.slice(0, 15)}G${UNIQUE_PRIMER.slice(16)}`;
    await dialog.getByTestId("primer-sequence-input").fill(mismatchPrimer);
    await expect(dialog.getByTestId("primer-science-summary-nonbinding")).toContainText(
      "No exact binding site was found",
    );
    await expect(dialog.getByTestId("primer-edit-submit")).toBeDisabled();

    // The controls carry the dialog's one policy and start on the defaults.
    await expect(dialog.getByTestId("primer-hybridization-settings")).toBeVisible();
    await expect(dialog.getByTestId("primer-policy-mismatch")).toHaveValue("exact");
    await expect(dialog.getByTestId("primer-policy-annealed")).toHaveValue("8");
    await expect(dialog.getByTestId("primer-policy-tm")).toHaveValue("10");
    await expect(dialog.getByTestId("primer-edit-limits")).toHaveText(
      "Exact match, anchored at the 3′ end: at least 8 bases and Tm at least 10 °C.",
    );

    // A malformed floor refuses by name and runs no request under a hidden
    // default; the primary action stays disabled until it is fixed.
    await dialog.getByTestId("primer-policy-annealed").fill("eight");
    await expect(dialog.getByTestId("primer-policy-error")).toContainText(
      "primer-edit.invalid-annealed-bases",
    );
    await expect(dialog.getByTestId("primer-science-summary-blocked")).toBeVisible();
    await expect(dialog.getByTestId("primer-edit-submit")).toBeDisabled();
    await dialog.getByTestId("primer-policy-defaults").click();
    await expect(dialog.getByTestId("primer-policy-annealed")).toHaveValue("8");
    await expect(dialog.getByTestId("primer-policy-error")).toHaveCount(0);

    // A positive Tm floor cannot be applied to the unpaired site, so A2 drops
    // it and names why; the dialog says so and keeps submit disabled.
    await dialog.getByTestId("primer-policy-mismatch").selectOption("single-isolated");
    await expect(dialog.getByTestId("primer-edit-limits")).toHaveText(
      "At most one internal mismatch, anchored at the 3′ end: at least 8 bases and Tm at least 10 °C.",
    );
    await expect(dialog.getByTestId("primer-science-summary-nonbinding")).toBeVisible();
    const exclusion = dialog.locator(
      '[data-testid="primer-edit-warnings"] [data-code="science.primer-hybridization.tm-unknown-excluded"]',
    );
    await expect(exclusion).toContainText("minimum cannot be applied");
    await expect(dialog.getByTestId("primer-edit-submit")).toBeDisabled();

    // The explicit no-Tm-floor state keeps the site: it is not exact, its Tm is
    // unknown and it can now be committed.
    await dialog.getByTestId("primer-policy-tm").fill("");
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
    await expect(dialog.getByTestId("primer-science-tm")).toHaveText("unknown");
    await expect(dialog.getByTestId("primer-science-mismatch")).toContainText(
      "not exact · 1 mismatch: primer base 16 (G→T) at template base 16",
    );
    await expect(dialog.getByTestId("primer-science-site-count")).toHaveText(
      "1 site · 1 not exact",
    );
    await expect(dialog.getByTestId("primer-edit-limits")).toHaveText(
      "At most one internal mismatch, anchored at the 3′ end: at least 8 bases and no Tm floor.",
    );
    await expect(dialog.getByTestId("primer-edit-submit")).toBeEnabled();

    // The preview's own candidate takes the same stored-span path: the window
    // document stores the footprint in snapgene.bindingSite, so a valid
    // single-isolated span now resolves and its arc draws. A refused candidate
    // would replace the canvas with a "not drawn" notice, which is the parity
    // defect this scenario pins.
    const mismatchCanvas = dialog.getByTestId("primer-hybridization-preview-canvas");
    await expect(mismatchCanvas).toBeVisible();
    await expect(dialog.getByTestId("primer-hybridization-preview-notice")).toHaveCount(0);
    await expect(
      dialog
        .locator(
          '.primer-binding-preview__rows g.veRowViewPrimer[data-id="primer:hybridization-preview-candidate"]',
        )
        .first(),
    ).toBeVisible();

    // Evidence: the one policy control row, the not-exact site and its unknown Tm.
    const mismatchEvidenceDir = path.resolve(
      APP_ROOT,
      "../..",
      ".opencode/work/add-primer-parity/visual",
    );
    mkdirSync(mismatchEvidenceDir, { recursive: true });
    await dialog.screenshot({
      path: path.join(mismatchEvidenceDir, "add-primer-mismatch-policy.png"),
    });

    // Switching back to exact is a policy change, not a stale display: the site
    // disappears before any new answer could arrive.
    await dialog.getByTestId("primer-policy-mismatch").selectOption("exact");
    await expect(dialog.getByTestId("primer-science-summary-nonbinding")).toContainText(
      "No exact binding site was found",
    );
    await expect(dialog.getByTestId("primer-edit-submit")).toBeDisabled();

    // Back to the mismatch policy and no floor: the same site returns, and one
    // commit writes one add-primer command at that policy's {start, strand}.
    await dialog.getByTestId("primer-policy-mismatch").selectOption("single-isolated");
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
    await expect(dialog.getByTestId("primer-edit-submit")).toBeEnabled();
    const revision = await infoText(page, "info-document-revision");
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    await showPrimers(page);
    const row = primerRows(page).first();
    await expect(row.getByTestId("primer-name")).toHaveText("Mismatched probe");
    // The one command writes the policy's {start, strand} as the SnapGene
    // binding site. The read-side resolver accepts a stored span with one
    // strictly internal unpaired base, so the row reports the stored span and
    // the map draws the primer instead of naming a stale refusal.
    const bindingCell = row.getByTestId("primer-binding");
    await expect(bindingCell).toHaveAttribute("data-binding-state", "stored");
    await expect(bindingCell).toContainText("0–21");
    await viewTab(page, "Map").click();
    await expect.poll(async () => (await mapPrimerIds(page)).length).toBe(1);
    await expect(mapPrimerDrawings(page).first()).toBeVisible();
    await showPrimers(page);
    const projectPath = path.join(workspace.root, "mismatch.sdna");
    await setSeamPath(app, "setNextSavePath", projectPath);
    await (await menuItem(page, "File", "Save As…")).click();
    await expect.poll(() => existsSync(projectPath)).toBe(true);
    expect(storedPrimerBinding(projectPath)).toBe("0-20");
    // The decoration is editor state, not document metadata: the saved primer
    // carries its binding and none of the invented annotation fields.
    const savedPrimerKeys = storedPrimerSnapgeneKeys(projectPath);
    expect(savedPrimerKeys).not.toContain("recognition");
    expect(savedPrimerKeys).not.toContain("flank");
    expect(savedPrimerKeys).not.toContain("annotations");
    expect(await infoText(page, "info-document-primers")).toBe("1");
    expect(await infoText(page, "info-document-revision")).toBe(String(Number(revision) + 1));
    await showHistory(page);
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Add primer Mismatched probe" }),
    ).toHaveCount(1);

    // The committed locus is the mismatch policy's, not a hidden exact match:
    // forcing exact in the reopened dialog drops it, and the tolerant policy
    // with no floor finds the same stored span again.
    await showPrimers(page);
    await row.click();
    await (await menuItem(page, "Primers", /^Edit Primer/)).click();
    const editDialog = page.getByTestId("primer-edit-dialog");
    await expect(editDialog).toBeVisible();
    await editDialog.getByTestId("primer-policy-mismatch").selectOption("exact");
    await expect(editDialog.getByTestId("primer-science-summary-nonbinding")).toBeVisible();
    await editDialog.getByTestId("primer-policy-mismatch").selectOption("single-isolated");
    await editDialog.getByTestId("primer-policy-tm").fill("");
    await expect(editDialog.getByTestId("primer-science-site")).toHaveText(
      "1..21 · top strand (+)",
    );
    await expect(editDialog.getByTestId("primer-edit-submit")).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(editDialog).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses a non-binding sequence and an unchosen site without changing the document", async () => {
  const workspace = createWorkspace(TWO_COPY_TEMPLATE);
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    const revision = await infoText(page, "info-document-revision");
    const history = await infoText(page, "info-document-history");

    // With no primer row selected, the row commands explain the requirement.
    const editItem = await menuItem(page, "Primers", /^Edit Primer/);
    await expect(editItem).toHaveAttribute("data-availability", "unavailable");
    await expect(editItem).toHaveAttribute(
      "title",
      "Select a primer row in the Primers table first",
    );
    await page.keyboard.press("Escape");

    const addItem = await menuItem(page, "Primers", /^Add Primer/);
    await expect(addItem).toHaveAttribute("data-availability", "available");
    await addItem.click();
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();

    // A sequence with no exact site states its nonbinding result and cannot be
    // submitted; the dialog names the limit rather than implying a near match.
    await dialog.getByTestId("primer-identity-name").fill("Absent primer");
    await dialog.getByTestId("primer-sequence-input").fill(ABSENT_PRIMER);
    await expect(dialog.getByTestId("primer-science-summary-nonbinding")).toContainText(
      "No exact binding site was found in this document",
    );
    await expect(dialog.getByTestId("primer-hybridization-preview-notice")).toContainText(
      "No binding preview",
    );
    await expect(dialog.getByTestId("primer-hybridization-preview-canvas")).toHaveCount(0);
    // No site remains, so the primary action is disabled rather than clicking
    // into a refusal the summary already states.
    await expect(dialog.getByTestId("primer-edit-submit")).toBeDisabled();
    await expect(dialog).toBeVisible();

    // A sequence with two exact sites is offered as a choice the user must make.
    await dialog.getByTestId("primer-sequence-input").fill(REPEATED_PRIMER);
    await expect(dialog.getByTestId("primer-edit-sites")).toBeVisible();
    await expect(dialog.getByTestId("primer-edit-site-0")).not.toBeChecked();
    await expect(dialog.getByTestId("primer-edit-site-1")).not.toBeChecked();
    await expect(dialog.getByTestId("primer-edit-site-span-0")).toHaveText("1–20");
    await expect(dialog.getByTestId("primer-edit-site-span-1")).toHaveText("31–50");
    // Several sites but no choice: the summary asks for the choice and no window
    // is drawn, instead of guessing which site to centre on.
    await expect(dialog.getByTestId("primer-science-summary-choose-site")).toContainText(
      "2 exact sites",
    );
    await expect(dialog.getByTestId("primer-hybridization-preview-notice")).toContainText(
      "Choose one in the binding-site table",
    );
    await expect(dialog.getByTestId("primer-hybridization-preview-canvas")).toHaveCount(0);
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog.getByTestId("primer-edit-error")).toHaveText(
      "Choose which of the 2 binding sites this primer binds.",
    );

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // No command was submitted: the revision, History and primer count are unchanged.
    await showPrimers(page);
    await expect(primerRows(page)).toHaveCount(0);
    expect(await infoText(page, "info-document-primers")).toBe("0");
    expect(await infoText(page, "info-document-revision")).toBe(revision);
    expect(await infoText(page, "info-document-history")).toBe(history);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses a stale binding site when the sequence changes before the check finishes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Stale primer");
    await dialog.getByTestId("primer-sequence-input").fill(UNIQUE_PRIMER);
    await expect(dialog.getByTestId("primer-science-site-count")).toHaveText("1 exact site");
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");

    // Change the sequence and submit in the same task, before the asynchronous
    // binding check can publish the new site. The stale 1-21 site must not be
    // written against the shifted 21-mer; the dialog has to wait for the check.
    await page.evaluate((next) => {
      const input = document.querySelector('[data-testid="primer-sequence-input"]');
      const submit = document.querySelector('[data-testid="primer-edit-submit"]');
      if (!(input instanceof HTMLTextAreaElement) || !(submit instanceof HTMLButtonElement)) {
        throw new Error("primer dialog controls are missing");
      }
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(input, next);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      submit.click();
    }, SHIFTED_PRIMER);

    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("primer-edit-error")).toContainText("still being checked");
    // The lower floor can expose a short secondary site; choose the intended
    // 21-base top-strand locus the stale result would have overwritten.
    await expect(dialog.getByTestId("primer-edit-sites")).toBeVisible();
    await dialog.getByTestId("primer-edit-site-0").check();
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("21..41 · top strand (+)");
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    await showPrimers(page);
    const row = primerRows(page).first();
    await expect(row).toContainText(SHIFTED_PRIMER);
    await expect(row.getByTestId("primer-binding")).toContainText("20–41");
    await expect(row.getByTestId("primer-strand")).toHaveText("forward strand");
    expect(await infoText(page, "info-document-primers")).toBe("1");
    expect(await infoText(page, "info-document-revision")).toBe("1");
    expect(await infoText(page, "info-document-history")).toBe("2");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("makes a primer from the selection and stores the bottom-strand reverse complement", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);

    // Select the whole 300 bp template, then ask for a primer from it.
    await (await menuItem(page, "Edit", /^Select All/)).click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await page.keyboard.press("Control+r");

    const dialog = page.getByTestId("primer-edit-dialog");
    const prompt = page.getByTestId("primer-from-selection-dialog");
    // Add Primer opens immediately; the strand question is a scrim and a
    // centred alertdialog over the form, not a separate modal in front of it.
    await expect(dialog).toBeVisible();
    await expect(prompt).toBeVisible();
    await expect(prompt).toHaveRole("alertdialog");
    await expect(prompt).toHaveAccessibleDescription(
      "Selected range 1–300 (300 bases) on PRIMERMGMT.",
    );
    const promptEvidenceDir = path.resolve(
      APP_ROOT,
      "../..",
      ".opencode/work/add-primer-polish/visual",
    );
    mkdirSync(promptEvidenceDir, { recursive: true });
    await dialog.screenshot({
      path: path.join(promptEvidenceDir, "add-primer-selection-prompt.png"),
    });

    // Cancel closes only the prompt and leaves the Add Primer form open and
    // empty; nothing is submitted.
    await prompt.getByTestId("primer-from-selection-cancel").click();
    await expect(prompt).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await infoText(page, "info-document-revision")).toBe("0");

    // Bottom Strand applies the reverse complement to the open form.
    await page.keyboard.press("Control+r");
    await expect(dialog).toBeVisible();
    await expect(prompt).toBeVisible();
    await prompt.getByTestId("primer-from-selection-bottom").click();
    await expect(prompt).toHaveCount(0);
    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue(
      TEMPLATE_REVERSE_COMPLEMENT,
    );
    await expect(dialog.getByTestId("primer-science-site")).toHaveText(
      "1..300 · bottom strand (−)",
    );
    await expect(dialog.getByTestId("primer-science-annealed")).toHaveText("300 bases");
    await expect(dialog.getByTestId("primer-science-summary")).toContainText(
      "Binding site: 1..300 · bottom strand (−) · 300 bases annealed",
    );
    // Choosing the strand fills the basic form; the detailed cards still wait
    // for the sequence field to be edited.
    await expect(dialog.getByTestId("primer-insertion-tools")).toHaveCount(0);
    await dialog.getByTestId("primer-sequence-input").click();
    await expect(dialog.getByTestId("primer-insertion-tools")).toBeVisible();
    // Add Primer from a selection still runs the dialog's one analysis; the
    // preview shows the selected site's window, not a map, on its own strand.
    const selectionWindow = dialog.getByTestId("primer-hybridization-preview-window");
    await expect(selectionWindow).toHaveAttribute("data-site-strand", "-1");
    await expect(selectionWindow).toHaveAttribute("data-primer-annealed-length", "300");
    await expect(dialog.locator(".veRowView g.veRowViewPrimer").first()).toBeVisible();
    expect(await primerLaneSide(dialog)).toBe("below");

    // A sequence with no exact site removes the drawing and names the reason
    // instead of leaving the previous site on the map.
    await dialog.getByTestId("primer-sequence-input").fill(ABSENT_PRIMER);
    await expect(dialog.getByTestId("primer-science-summary-nonbinding")).toContainText(
      "No exact binding site was found",
    );
    await expect(dialog.getByTestId("primer-hybridization-preview-canvas")).toHaveCount(0);
    await dialog.getByTestId("primer-sequence-input").fill(TEMPLATE_REVERSE_COMPLEMENT);
    await expect(dialog.getByTestId("primer-hybridization-preview-canvas")).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Add Primer to Template", exact: true }),
    ).toBeVisible();

    await dialog.getByTestId("primer-identity-name").fill("Bottom probe");
    await dialog.getByTestId("primer-identity-phosphorylated").check();
    await expect(
      dialog
        .locator(".primer-binding-preview__rows .veLabelText")
        .filter({ hasText: "Bottom probe" })
        .first(),
    ).toHaveText("Bottom probe");
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    // The stored sequence is the reverse complement, the binding is the bottom
    // strand, and the 5' phosphorylation checkbox reached add-primer.
    await showPrimers(page);
    const row = primerRows(page).first();
    await expect(row).toContainText(TEMPLATE_REVERSE_COMPLEMENT);
    await expect(row.getByTestId("primer-strand")).toHaveText("reverse strand");
    await expect(row.getByTestId("primer-binding")).toContainText("0–300");
    await row.click();
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-primer-phosphorylated")).toHaveText("yes");
    expect(await infoText(page, "info-document-primers")).toBe("1");
    expect(await infoText(page, "info-document-revision")).toBe("1");

    // The primer made from the selection is drawn by both OVE views too, under
    // one shared core id.
    const selectionMapIds = await mapPrimerIds(page);
    expect(selectionMapIds).toHaveLength(1);
    expect(await sequencePrimerIds(page)).toEqual(selectionMapIds);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * A document with many repeated 20-mers produces a long exact-site table. The
 * table gets its own labelled, keyboard-reachable scroll region so it cannot
 * stretch the dialog; the shell stays fixed and the footer stays visible.
 */
test("bounds a long binding-site table with its own scroll region", async () => {
  const workspace = createWorkspace(REPEATED_TEMPLATE);
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();

    await dialog.getByTestId("primer-sequence-input").fill(REPEATED_PRIMER);
    await expect(dialog.getByTestId("primer-edit-sites")).toBeVisible();
    const spans = dialog.locator('[data-testid^="primer-edit-site-span-"]');
    expect(await spans.count()).toBeGreaterThan(20);

    const scroller = dialog.getByTestId("primer-edit-sites-scroll");
    await expect(scroller).toHaveAttribute("role", "region");
    await expect(scroller).toHaveAttribute("aria-label", "Binding sites");
    await expect(scroller).toHaveAttribute("tabindex", "0");
    const metrics = await scroller.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

    const shell = await dialog.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    expect(shell.scrollHeight).toBeLessThanOrEqual(shell.clientHeight + 1);
    await expect(dialog.getByTestId("primer-edit-footer")).toBeVisible();
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * The circular half of the window: a primer whose footprint wraps the pUC19
 * origin. The window is cut through the origin and shows contiguous bases, the
 * normalized footprint draws as one arc, and a visible origin marker names where
 * document base 1 falls inside the window. The ruler still labels the wrapped row
 * with both document ranges.
 */
test("draws a wrapped circular primer with an origin marker and document labels", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, PUC19_FIXTURE);
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("heading", { level: 2, name: "Add Primer for SYNPUC19CV", exact: true }),
    ).toBeVisible();

    await dialog.getByTestId("primer-sequence-input").fill(PUC19_WRAPPED_ORIGIN_PRIMER);
    await expect(dialog.getByTestId("primer-science-site-count")).toHaveText("1 exact site");

    const window = dialog.getByTestId("primer-hybridization-preview-window");
    const windowLabel = await previewWindowLabel(window);
    await expect(window).toHaveAttribute("data-document-topology", "circular");
    await expect(window).toHaveAttribute("data-window-wraps", "true");
    await expect(window).toHaveAttribute("data-primer-annealed-length", "20");

    // The summary names both sides of the origin instead of printing an
    // inverted document span. The preview's local footprint and window start
    // recover the original coordinates the science result reported.
    const documentLength = Number(await window.getAttribute("data-document-length"));
    const windowDocumentStart = Number(await window.getAttribute("data-window-start"));
    const localSiteStart = Number(await window.getAttribute("data-site-start"));
    const localSiteEnd = Number(await window.getAttribute("data-site-end"));
    const siteStart = (windowDocumentStart + localSiteStart) % documentLength;
    const siteEnd = (siteStart + (localSiteEnd - localSiteStart)) % documentLength;
    expect(siteEnd).toBeLessThan(siteStart);
    await expect(dialog.getByTestId("primer-science-site")).toHaveText(
      `${String(siteStart + 1)}–${String(documentLength)} + 1–${String(siteEnd)} · top strand (+)`,
    );

    // The window is a sequence window, not the ring the main view already has,
    // and it still renders bases from both sides of the origin.
    await expect(dialog.locator(".veRowView")).toBeVisible();
    await expect(dialog.locator(".veCircularView")).toHaveCount(0);
    const residues = puc19Residues();
    const windowStart = Number(await window.getAttribute("data-window-start"));
    const windowLength = Number(await window.getAttribute("data-window-length"));
    const windowResidues =
      residues.slice(windowStart) + residues.slice(0, windowStart + windowLength - residues.length);
    const rendered = await previewSequenceLetters(dialog);
    expect(rendered).toContain(windowResidues.slice(0, 5));
    expect(rendered).toContain(windowResidues.slice(-5));

    // The normalized wrapped footprint is drawn: the arc covers the contiguous
    // window run and the origin is marked inside the window. The ruler still
    // names the wrapped row's two document ranges, so no label is shifted.
    await expect(window).toHaveAttribute("data-drawable", "true");
    await expect(window).toHaveAttribute("data-window-wraps", "true");
    const originIndex = await window.getAttribute("data-origin-local-index");
    expect(originIndex).not.toBeNull();
    const originMarker = dialog.getByTestId("primer-hybridization-preview-origin");
    await expect(originMarker).toBeVisible();
    await expect(originMarker).toHaveAttribute("data-origin-local-index", originIndex ?? "");
    await expect(
      dialog.locator(
        '[data-testid="primer-hybridization-preview-notice"][data-code="adapter.wrapped-primer-unsupported"]',
      ),
    ).toHaveCount(0);
    const wrappedRow = dialog.locator(
      '[data-testid="primer-hybridization-preview-ruler-row"][data-wraps="true"]',
    );
    await expect(wrappedRow).toHaveCount(1);
    await expect(wrappedRow).toContainText(
      new RegExp(`bases \\d+–${String(documentLength)} \\+ 1–`, "u"),
    );
    await expect(dialog.locator(".veRowView g.veRowViewPrimer").first()).toBeVisible();
    const canvas = dialog.getByTestId("primer-hybridization-preview-canvas");
    expect(await canvas.getAttribute("aria-label")).toContain(
      `covering document bases ${windowLabel}`,
    );
    await expect(canvas).toHaveAttribute("aria-label", /circular origin is marked/u);
    expect(await infoText(page, "info-document-revision")).toBe("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * The SnapGene Add Primer golden case: the article's 30-base mEGFP forward
 * primer on its 60-base template window. A 19-base annealed region at 0-based
 * 21..40 plus an 11-base 5' extension that is part template-adjacent bases and
 * part the EcoRI site, which is why the insertion tool and the analysis must
 * agree about the split.
 */
test("builds the SnapGene golden EcoRI-tailed primer, undoes the insertion, and saves it", async () => {
  const workspace = createWorkspace(PRIMER_GOLDEN_TEMPLATE);
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    expect(await infoText(page, "info-document-length")).toBe("60 bp");

    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("mEGFP Forward");
    await dialog.getByTestId("primer-sequence-input").fill(PRIMER_GOLDEN_SEQUENCE);

    // The split is the golden oracle: 30 bases, 19 annealed, 11 extension, one
    // exact top-strand site, only 53.3% GC and the annealed-region Tm.
    await expect(dialog.getByTestId("primer-science-length")).toHaveText("30 bases");
    await expect(dialog.getByTestId("primer-science-gc")).toHaveText("53.3%");
    await expect(dialog.getByTestId("primer-science-site-count")).toHaveText("1 exact site");
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("22..40 · top strand (+)");
    await expect(dialog.getByTestId("primer-science-annealed")).toHaveText("19 bases");
    await expect(dialog.getByTestId("primer-science-extension")).toHaveText("11 bases");
    await expect(dialog.getByTestId("primer-science-tm")).toHaveText("59.6 °C");
    await expect(dialog.getByTestId("primer-science-summary")).toContainText(
      "Binding site: 22..40 · top strand (+) · 19 bases annealed · 11 bases extension · Tm 59.6 °C",
    );

    // The extension-aware preview splits the tail from the annealing run.
    const previewWindow = dialog.getByTestId("primer-hybridization-preview-window");
    await expect(previewWindow).toBeVisible();
    // The preview is a sequence view too: hovering its first base shows the
    // same 1-based pointer pill as the main sequence pane.
    const previewLine = dialog
      .locator(".primer-binding-preview__rows .rowViewTextContainer")
      .first();
    const previewLineBox = await previewLine.boundingBox();
    if (previewLineBox === null) throw new Error("preview line has no box");
    await page.mouse.move(previewLineBox.x + 2, previewLineBox.y + previewLineBox.height / 2);
    await expect(dialog.getByTestId("sequence-hover-position")).toHaveText("1");
    await expect(dialog.getByTestId("primer-hybridization-preview-split")).toContainText(
      "5' extension CAGTCAGAATT (11)",
    );
    await expect(dialog.getByTestId("primer-hybridization-preview-split")).toContainText(
      "annealed CATGGTGAGCAAGGGCGAG (19)",
    );
    await expect(
      dialog
        .locator(".primer-binding-preview__rows .veLabelText")
        .filter({ hasText: "mEGFP Forward" })
        .first(),
    ).toHaveText("mEGFP Forward");
    await expect(dialog.locator(".veRowView g.veRowViewPrimer").first()).toBeVisible();

    // Capture the two acceptance viewports. The assertions above are the
    // evidence; the screenshots record what the decisive surface looked like.
    const evidenceDir = path.resolve(APP_ROOT, "../..", ".opencode/work/add-primer-parity/visual");
    mkdirSync(evidenceDir, { recursive: true });
    const originalSize = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return window?.getSize() ?? null;
    });
    await dialog.screenshot({ path: path.join(evidenceDir, "add-primer-normal.png") });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(960, 640);
    });
    await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(960);
    await dialog.screenshot({ path: path.join(evidenceDir, "add-primer-small.png") });
    if (originalSize !== null) {
      await app.evaluate(({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0]?.setSize(size[0]!, size[1]!);
      }, originalSize);
    }

    // Build the same primer from the tools: clear the field, then insert EcoRI
    // with the article's six upstream clamp bases at the 5' end.
    await dialog.getByTestId("primer-sequence-input").fill("");
    await expect(dialog.getByTestId("primer-science-summary-pending")).toHaveCount(0);
    await expect(dialog.getByTestId("primer-hybridization-preview")).toHaveCount(0);
    // The three insertion cards are always visible, so no summary is opened.
    await expect(dialog.getByTestId("primer-enzyme-insertion")).toBeVisible();
    await expect(dialog.getByTestId("primer-enzyme-recognition")).toHaveText("GAATTC");
    // The flank line is a sentence, so it wraps instead of ending in an
    // ellipsis that hides why no flank is added yet.
    const flankSummary = dialog.getByTestId("primer-enzyme-flank-summary");
    await expect(flankSummary).toHaveText(
      "No flank added: the insertion is the enzyme site alone.",
    );
    expect(
      await flankSummary.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true);
    await dialog.getByTestId("primer-enzyme-upstream-toggle").check();
    await dialog.getByTestId("primer-enzyme-upstream").fill("CAGTCA");
    await dialog.getByTestId("primer-enzyme-insert").click();
    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue("CAGTCAGAATTC");

    // The one decoration layer is the editor's: the six flank bases and the
    // EcoRI recognition motif only, each run carrying its own hover text.
    const decorations = dialog.getByTestId("primer-sequence-decorations");
    await expect(decorations).toBeVisible();
    const flankRun = decorations.locator('[data-segment="flank"]');
    const motifRun = decorations.locator('[data-segment="recognition"]');
    await expect(flankRun).toHaveText("CAGTCA");
    await expect(flankRun).toHaveAttribute("title", "EcoRI · restriction-site flank · bases 1–6");
    await expect(motifRun).toHaveText("GAATTC");
    await expect(motifRun).toHaveAttribute("title", "EcoRI · recognition motif · bases 7–12");
    await expect(decorations.locator("[data-segment]")).toHaveCount(2);
    // The decoration evidence: red flank run and green recognition motif inside
    // the editable field, at the dialog's normal viewport.
    const parityEvidenceDir = path.resolve(
      APP_ROOT,
      "../..",
      ".opencode/work/add-primer-parity/visual",
    );
    mkdirSync(parityEvidenceDir, { recursive: true });
    await dialog.screenshot({
      path: path.join(parityEvidenceDir, "add-primer-decorations.png"),
    });

    // Two bases typed at the caret after the motif leave the inserted runs
    // confined to their own bases, and the dialog's own undo/redo restores the
    // exact sequence either way.
    await dialog.getByTestId("primer-sequence-input").click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("GG");
    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue("CAGTCAGAATTCGG");
    await expect(flankRun).toHaveText("CAGTCA");
    await expect(motifRun).toHaveText("GAATTC");
    await dialog.getByTestId("primer-draft-undo").click();
    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue("CAGTCAGAATTC");
    await dialog.getByTestId("primer-draft-redo").click();
    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue("CAGTCAGAATTCGG");
    await dialog.getByTestId("primer-draft-undo").click();
    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue("CAGTCAGAATTC");

    // The preview is the evidence for what the primer carries; the removed
    // duplicate highlight and annotation list are gone.
    await expect(dialog.getByTestId("primer-sequence-highlight")).toHaveCount(0);
    await expect(dialog.getByTestId("primer-sequence-annotations")).toHaveCount(0);

    // The dialog's own undo removes the insertion; redo restores it.
    await dialog.getByTestId("primer-draft-undo").click();
    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue("");
    await dialog.getByTestId("primer-draft-redo").click();
    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue("CAGTCAGAATTC");

    // Complete the 3' annealing run. The preview splits the retained EcoRI tail
    // from the annealed run and draws the primer row, so the tool insertion and
    // the analysis still agree about the split.
    await dialog.getByTestId("primer-sequence-input").fill(PRIMER_GOLDEN_SEQUENCE);
    await expect(dialog.getByTestId("primer-hybridization-preview-split")).toContainText(
      "5' extension CAGTCAGAATT (11)",
    );
    await expect(dialog.getByTestId("primer-hybridization-preview-split")).toContainText(
      "annealed CATGGTGAGCAAGGGCGAG (19)",
    );
    await expect(
      dialog
        .locator(".primer-binding-preview__rows .veLabelText")
        .filter({ hasText: "mEGFP Forward" })
        .first(),
    ).toHaveText("mEGFP Forward");
    await expect(dialog.locator(".veRowView g.veRowViewPrimer").first()).toBeVisible();
    await expect(dialog.getByTestId("primer-science-annealed")).toHaveText("19 bases");
    await expect(dialog.getByTestId("primer-science-extension")).toHaveText("11 bases");
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("22..40 · top strand (+)");

    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    await showPrimers(page);
    await expect(primerRows(page)).toHaveCount(1);
    const added = primerRows(page).first();
    await expect(added.getByTestId("primer-name")).toHaveText("mEGFP Forward");
    await expect(added).toContainText(PRIMER_GOLDEN_SEQUENCE);
    await expect(added.getByTestId("primer-binding")).toContainText("21–40");
    await expect(added.getByTestId("primer-strand")).toHaveText("forward strand");
    expect(await infoText(page, "info-document-primers")).toBe("1");
    expect(await infoText(page, "info-document-revision")).toBe("1");

    // One add-primer command: one History node.
    await showHistory(page);
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Add primer mEGFP Forward" }),
    ).toHaveCount(1);

    // Both views draw the primer under one core id.
    const mapIds = await mapPrimerIds(page);
    expect(mapIds).toHaveLength(1);
    expect(await sequencePrimerIds(page)).toEqual(mapIds);

    // A primer click selects the primer itself: the annealed plasmid span is
    // not painted as a base selection, and the primer carries the emphasis
    // class. Copy must yield the oligo, tail included, not the template span.
    await viewTab(page, "Sequence").click();
    const sequencePrimer = sequenceSurface(page).locator("g.veRowViewPrimer").first();
    // The row's own pointer surface sits above the lane, so the click is
    // dispatched on the group that owns the handler a pointer reaches at the
    // lane's edges.
    await sequencePrimer.dispatchEvent("click");
    await expect(sequencePrimer).toHaveClass(/og-primer--selected/u);
    // The primer is the selection: no plasmid span and no moved caret.
    await expect(page.getByTestId("info-selection-spans")).toHaveCount(0);
    // The shell treats the primer as a copy source, never as a cut target.
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const editMenu = page.getByRole("menu", { name: "Edit menu" });
    await expect(editMenu).toBeVisible();
    await expect(editMenu.getByRole("menuitem", { name: "Copy", exact: true })).toHaveAttribute(
      "data-availability",
      "available",
    );
    // An unavailable item's accessible name carries the suffix, so it is
    // matched by prefix rather than as an exact string.
    await expect(editMenu.getByRole("menuitem", { name: /^Cut/u })).toHaveAttribute(
      "data-availability",
      "unavailable",
    );
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+c");
    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(PRIMER_GOLDEN_SEQUENCE);
    await expect(page.getByTestId("status-message")).toHaveText(
      "Copied primer mEGFP Forward (30 bases)",
    );

    // The pair of surfaces speaks with one voice: the map follows the click.
    await viewTab(page, "Map").click();
    await expect(mapPrimerDrawings(page).first()).toHaveClass(/og-primer--selected/u);
    await viewTab(page, "Sequence").click();

    // Selecting template residues is a base selection, so the primer emphasis
    // must not outlive it.
    await sequenceSurface(page)
      .locator(".veRowItemSequenceContainer")
      .first()
      .click({ position: { x: 10, y: 10 } });
    await expect(sequencePrimer).not.toHaveClass(/og-primer--selected/u);
    await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeVisible();

    // The project container preserves the full tailed sequence and its
    // 20-base binding alongside History v2.
    const projectPath = path.join(workspace.root, "megfp_forward.sdna");
    await setSeamPath(app, "setNextSavePath", projectPath);
    await (await menuItem(page, "File", "Save As…")).click();
    await expect.poll(() => existsSync(projectPath)).toBe(true);

    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await openFile(page, app, projectPath);
    expect(await infoText(page, "info-document-primers")).toBe("1");
    await showPrimers(page);
    const reopened = primerRows(page).first();
    await expect(reopened).toContainText(PRIMER_GOLDEN_SEQUENCE);
    await expect(reopened.getByTestId("primer-binding")).toContainText("21–40");
    await expect(reopened.getByTestId("primer-strand")).toHaveText("forward strand");
    await reopened.click();
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-primer-binding")).toHaveText("21–40");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * The multi-site prompt: two copies of a 20-mer. Selecting the second copy must
 * carry that locus into Add Primer, so the dialog keeps site 2 of 2 instead of
 * falling back to the first exact match, and the primer is stored there.
 */
test("keeps the selected locus when the primer sequence occurs twice", async () => {
  const workspace = createWorkspace(TWO_COPY_TEMPLATE, {
    start: 30,
    end: 50,
    label: "second copy",
  });
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);

    // A feature row over the second copy is the deterministic way to select that
    // span through the shell's own selection path.
    await page.getByRole("tab", { name: "Features", exact: true }).click();
    await expect(page.getByTestId("features-table")).toBeVisible();
    const featureRow = page
      .getByTestId("features-table-row")
      .filter({ has: page.getByTestId("feature-name").getByText("second copy", { exact: true }) });
    await expect(featureRow).toHaveCount(1);
    await featureRow.click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");

    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    const prompt = page.getByTestId("primer-from-selection-dialog");
    await expect(dialog).toBeVisible();
    await expect(prompt).toHaveAccessibleDescription(
      "Selected range 31–50 (20 bases) on PRIMERMGMT.",
    );
    await prompt.getByTestId("primer-from-selection-top").click();
    await expect(prompt).toHaveCount(0);

    await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue(REPEATED_PRIMER);
    // Both loci are offered, and the selected one is already chosen.
    await expect(dialog.getByTestId("primer-edit-sites")).toBeVisible();
    await expect(dialog.getByTestId("primer-edit-site-0")).not.toBeChecked();
    await expect(dialog.getByTestId("primer-edit-site-1")).toBeChecked();
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("31..50 · top strand (+)");
    await expect(dialog.getByTestId("primer-science-summary")).toContainText(
      "Binding site: 31..50 · top strand (+) · 20 bases annealed",
    );

    await dialog.getByTestId("primer-identity-name").fill("Second copy probe");
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    await showPrimers(page);
    const row = primerRows(page).first();
    await expect(row).toContainText(REPEATED_PRIMER);
    await expect(row.getByTestId("primer-binding")).toContainText("30–50");
    await expect(row.getByTestId("primer-strand")).toHaveText("forward strand");
    await row.click();
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(inspector.getByTestId("inspector-primer-binding")).toHaveText("30–50");
    expect(await infoText(page, "info-document-revision")).toBe("1");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * The advertised failure: core edits shift features but not primer binding
 * metadata, so after inserting bases upstream the persisted site points at the
 * old coordinates. The projection verifies the stored span against the
 * document and heals it without rewriting the file, so the drawn primer has to
 * move by exactly the inserted length while the saved binding stays stale.
 */
test("heals a shifted primer binding in the editor and keeps the stored binding across a save", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);

    // The dialog runs the science operation, finds one exact site and records
    // the SnapGene 0-based inclusive span 20-40 in snapgene.bindingSite.
    await page.keyboard.press("Control+r");
    const dialog = page.getByTestId("primer-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("primer-identity-name").fill("Shifted probe");
    await dialog.getByTestId("primer-sequence-input").fill(SHIFTED_PRIMER);
    await expect(dialog.getByTestId("primer-edit-sites")).toBeVisible();
    await dialog.getByTestId("primer-edit-site-0").check();
    await expect(dialog.getByTestId("primer-science-site")).toHaveText("21..41 · top strand (+)");
    await dialog.getByTestId("primer-edit-submit").click();
    await expect(dialog).toHaveCount(0);
    expect(await infoText(page, "info-document-primers")).toBe("1");

    // At baseline the stored span verifies against the residues, so the row
    // already agrees with the canvas and says the span is stored.
    expect(await tableBindingStart(page)).toBe(20);
    await expect(primerRows(page).first().getByTestId("primer-binding")).toHaveAttribute(
      "data-binding-state",
      "stored",
    );
    await expect(primerRows(page).first().getByTestId("primer-binding")).toContainText("20–41");

    // Baseline geometry on both surfaces, keyed by the same core primer id.
    // The 300 bp template is linear, so its map is OVE's LinearView and the
    // primer is one row annotation in the same position wrapper the sequence
    // view uses. The table read above left the Primers view active, so open the
    // map before reading its active surface.
    await viewTab(page, "Map").click();
    await expect(mapSurface(page).locator(".veLinearView")).toBeVisible();
    const mapBefore = await mapPrimerGeometry(page);
    expect(mapBefore.id).not.toBe("");
    const mapWidthBefore = renderedCharWidth(mapBefore, SHIFTED_PRIMER.length);
    expect(mapBefore.left / mapWidthBefore).toBeCloseTo(20, 1);

    await viewTab(page, "Sequence").click();
    await expect(sequenceSurface(page).locator("g.veRowViewPrimer").first()).toBeVisible();
    const before = await primerRowGeometry(page);
    expect(before.id).toBe(mapBefore.id);
    // The stored site starts at 0-based 20, so the drawn primer must too.
    const charWidth = renderedCharWidth(before, SHIFTED_PRIMER.length);
    expect(before.left / charWidth).toBeCloseTo(20, 1);

    // Insert ten bases upstream of the primer through the editor's own path.
    const caret = await insertBasesAtResidue(page, 20, INSERTED_BASES);
    expect(caret).toBeLessThan(20);
    await expect.poll(async () => infoText(page, "info-document-length")).toBe("310 bp");
    expect(await infoText(page, "info-document-revision")).toBe("2");
    expect(await infoText(page, "info-document-dirty")).toBe("unsaved changes");

    // The document still stores 20-40, so this can only be the healed binding:
    // the drawn primer moved by exactly the ten inserted bases.
    const after = await primerRowGeometry(page);
    expect(after.id).toBe(before.id);
    const drawnStart = after.left / charWidth;
    expect(drawnStart).toBeCloseTo(30, 1);
    expect((after.left - before.left) / charWidth).toBeCloseTo(10, 1);

    // One screen, one answer: the Primers table resolves the same binding the
    // projection draws, so its row starts at the base the rendered primer starts
    // at, and it says the span was healed rather than stored.
    const rowStart = await tableBindingStart(page);
    expect(rowStart).not.toBeNull();
    expect(rowStart).toBe(Math.round(drawnStart));
    const bindingCell = primerRows(page).first().getByTestId("primer-binding");
    await expect(bindingCell).toHaveAttribute("data-binding-state", "healed");
    await expect(bindingCell).toContainText("30–51");
    await expect(primerRows(page).first().getByTestId("primer-binding-source")).toHaveText(
      "healed from 20-40",
    );

    // The linear map draws the same core primer at the healed position, not
    // merely still there: its 0-based start moves from 20 to 30.
    await viewTab(page, "Map").click();
    const mapAfter = await mapPrimerGeometry(page);
    expect(mapAfter.id).toBe(mapBefore.id);
    const mapWidthAfter = renderedCharWidth(mapAfter, SHIFTED_PRIMER.length);
    expect(mapAfter.left / mapWidthAfter).toBeCloseTo(30, 1);
    expect(mapAfter.left).toBeGreaterThan(mapBefore.left);

    // Healing is projection-only: the saved container keeps the stale span.
    const projectPath = path.join(workspace.root, "primer_heal.sdna");
    await setSeamPath(app, "setNextSavePath", projectPath);
    await (await menuItem(page, "File", "Save As…")).click();
    await expect.poll(() => existsSync(projectPath)).toBe(true);
    await expect(page.getByTestId("status-document-save")).toContainText("Saved");
    expect(storedPrimerBinding(projectPath)).toBe("20-40");

    // Reopening re-projects the stale record at the healed position.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await openFile(page, app, projectPath);
    expect(await infoText(page, "info-document-length")).toBe("310 bp");
    expect(await infoText(page, "info-document-primers")).toBe("1");

    await viewTab(page, "Sequence").click();
    const reopened = await primerRowGeometry(page);
    expect(reopened.id).toBe(before.id);
    const reopenedStart = reopened.left / charWidth;
    expect(reopenedStart).toBeCloseTo(30, 1);

    // The table and the canvas still agree after the reopen, and the container
    // still stores the stale span the edit left behind.
    expect(await tableBindingStart(page)).toBe(Math.round(reopenedStart));
    await expect(primerRows(page).first().getByTestId("primer-binding")).toContainText("30–51");
    await expect(primerRows(page).first().getByTestId("primer-binding-source")).toHaveText(
      "healed from 20-40",
    );
    expect(storedPrimerBinding(projectPath)).toBe("20-40");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
