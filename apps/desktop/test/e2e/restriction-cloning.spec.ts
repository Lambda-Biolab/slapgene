import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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

import {
  ScienceHandlerRejection,
  fullEnzymeDefinitions,
  runCloningDigest,
  runCloningLigation,
  type DigestFragment,
  type EnzymeDefinition,
  type LigationFragment,
  type LigationOutput,
} from "../../../../packages/science/src/index";
import { openThroughSeam, saveAs } from "../fixtures/gibson-linear/harness";
import { forceExit } from "./force-exit";

/**
 * G06 restriction cloning, written RED before the slice exists.
 *
 * The flow drives the real Electron renderer, the real core authority, the real
 * create channel and the real `@slapgene/science` `cloning-digest` and
 * `cloning-ligation` handlers in-process. The only seam is the documented
 * main-process open-dialog path provider. The committed pUC19 fixture is copied
 * into a temporary workspace, so nothing shipped is modified.
 *
 * The G06 cases in this file are green: delete (cases 1-3), insert one, insert
 * two and linear ligation (cases 4-6), and the digest guard (case 7). They were
 * written RED under `test.fail()` with a `gap` annotation naming `red-g06` and
 * the owning G06 requirement; those markers are removed now that each case
 * drives the real wizard.
 *
 * Protocol (PR #791): `test.fail()` masks any failure in the test body, so when
 * a case is marked RED its prerequisites live in `beforeEach`, outside the
 * marked body. That includes the launch, the document open, the source residues
 * and features, the three Actions menu command states and every
 * science-derived golden. The first assertion of a marked body is a plain value
 * comparison of a state recorded in `beforeEach`; no selector wait, page action
 * or timeout sits inside a marked body before that comparison.
 *
 * Golden sequences are never typed. They are derived by calling
 * `cloning-digest` on the residues the renderer itself displays and then
 * `cloning-ligation` on the resulting fragments, so the test and the wizard
 * cannot disagree about a product.
 *
 * pUC19 EcoRI + BamHI, the pair the packet names for deletion, is not a
 * cohesive junction: EcoRI leaves `5' AATT` and BamHI leaves `5' GATC`, and
 * `runCloningLigation` refuses with `science.ligation.incompatible-ends`. The
 * successful deletion case therefore uses two MboI cuts (both `5' GATC`); the
 * packet-named EcoRI + BamHI pair is locked by the incompatible-ends cases.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g06-restriction-cloning-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const ANNOTATED_VECTOR_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
const ANNOTATED_INSERT_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_linear.gb",
);
const ANNOTATED_VECTOR_FEATURES = ["rev join", "wrap fwd", "wrap rev", "color feature"];
const ANNOTATED_PRODUCT_FEATURES = [
  ...ANNOTATED_VECTOR_FEATURES,
  "test CDS",
  "rev promoter",
  "misc marker",
];

/** Match the shared fixture's documented window sizes. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

const AVAILABLE = { availability: "available", reason: null } as const;
const UNFORMATTED = new Intl.NumberFormat("en-US");
const fmt = (value: number): string => UNFORMATTED.format(value);

/** The exact residues of one tracked GenBank fixture, without typing sequence. */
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

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly puc19: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g06-"));
  const puc19 = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  return { root, userDataDir: path.join(root, "user-data"), puc19 };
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

async function launch(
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
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
  });
  await page.bringToFront();
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      // setSize takes two numbers; a point object throws inside the main process.
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  return { app, page };
}

async function setNextOpenPath(app: ElectronApplication, next: string): Promise<void> {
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

interface Facts {
  readonly length: string;
  readonly revision: string;
  readonly history: string;
  readonly topology: string;
  readonly dirty: string;
  readonly features: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      revision: text("info-document-revision"),
      history: text("info-document-history"),
      topology: text("info-document-topology"),
      dirty: text("info-document-dirty"),
      features: text("info-document-features"),
    };
  });
}

/** The sequence the pinned OVE row view renders, read from its own props. */
async function renderedSequence(page: Page): Promise<string> {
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
      readonly alternate?: Fiber | null;
      readonly stateNode?: unknown;
    }
    const sequenceOf = (fiber: Fiber): string | null => {
      const candidate =
        fiber.memoizedProps?.sequence ?? fiber.memoizedProps?.sequenceData?.sequence;
      return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    };
    const currentFiber = (fiber: Fiber | null): Fiber | null => {
      if (fiber === null || fiber === undefined) return null;
      let root = fiber;
      while (root.return !== null && root.return !== undefined) root = root.return;
      const container = root.stateNode as { readonly current?: Fiber | null } | undefined;
      const currentRoot = container?.current;
      if (currentRoot === undefined || currentRoot === null || currentRoot === root) {
        return fiber;
      }
      return fiber.alternate ?? fiber;
    };
    // React stores the mount-time fiber key on the DOM node. After commits the
    // current fiber may be its alternate, so read the current tree's props.
    let fiber = currentFiber(
      (node as unknown as Record<string, unknown>)[fiberKey] as Fiber | null,
    );
    while (fiber !== null && fiber !== undefined) {
      const sequence = sequenceOf(fiber);
      if (sequence !== null) return sequence;
      fiber = fiber.return ?? null;
    }
    throw new Error("sequence row has no sequence prop");
  });
}

async function openSequenceView(page: Page): Promise<void> {
  await openView(page, "Sequence");
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
  await expect(
    page.locator('.ove-surface--active[data-panel="sequence"] .veRowView'),
  ).toContainText(/[ACGT]/);
}

async function clickSequenceResidue(page: Page, offset = 20): Promise<void> {
  const line = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(offset, box.width - 4), box.y + box.height / 2);
}

async function featureTable(page: Page): Promise<{
  readonly names: readonly string[];
  readonly locations: readonly string[];
}> {
  await openView(page, "Features");
  const rows = page.getByTestId("features-table").getByTestId("features-table-row");
  const count = await rows.count();
  if (count === 0) return { names: [], locations: [] };
  return {
    names: (await rows.getByTestId("feature-name").allInnerTexts()).map((text) => text.trim()),
    locations: (await rows.getByTestId("feature-location").allInnerTexts()).map((text) =>
      text.replace(/\s+/gu, " ").trim(),
    ),
  };
}

interface CommandState {
  readonly availability: string | null;
  readonly reason: string | null;
}

/**
 * Read the three cloning commands from the one Actions menu. This runs in
 * `beforeEach` so an unavailable item is a recorded value, not a wait inside a
 * `test.fail()` body.
 */
async function readCloningCommands(page: Page): Promise<{
  readonly delete: CommandState;
  readonly insert: CommandState;
  readonly linear: CommandState;
}> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const read = async (name: RegExp): Promise<CommandState> => {
    const entry = menu.getByRole("menuitem", { name });
    const availability = await entry.getAttribute("data-availability");
    const title = await entry.getAttribute("title");
    return { availability, reason: availability === "unavailable" ? title : null };
  };
  const commands = {
    delete: await read(/^Delete Restriction Fragment…/u),
    insert: await read(/^Insert Fragment…/u),
    linear: await read(/^Linear Ligation…/u),
  };
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  return commands;
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry = page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
}

/** Replace the session's enzyme selection with exactly `names`. */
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

// --- science derivation -----------------------------------------------------

function enzymeNamed(name: string): EnzymeDefinition {
  const found = fullEnzymeDefinitions().find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`the shipped catalog has no ${name}`);
  return found;
}

function dna(
  residues: string,
  topology: "circular" | "linear",
): {
  readonly kind: "sequence";
  readonly molecule: "dna";
  readonly residues: string;
  readonly strandedness: "double";
  readonly topology: "circular" | "linear";
} {
  return { kind: "sequence", molecule: "dna", residues, strandedness: "double", topology };
}

interface Digest {
  readonly fragments: readonly DigestFragment[];
  readonly cuts: readonly {
    readonly enzyme: string;
    readonly cut: number;
  }[];
}

function digestOf(residues: string, enzymeNames: readonly string[]): Digest {
  const output = runCloningDigest({ enzymes: enzymeNames.map(enzymeNamed) }, [
    dna(residues, "circular"),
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
  if (found === undefined) {
    throw new Error(
      `the digest has no fragment ${String(start)}-${String(end)}; got ${fragments
        .map((candidate) => `${String(candidate.start)}-${String(candidate.end)}`)
        .join(", ")}`,
    );
  }
  return found;
}

/** The fragments left after removing one, in the circle's own order. */
function circularRest(
  fragments: readonly DigestFragment[],
  removed: DigestFragment,
): readonly DigestFragment[] {
  const index = fragments.indexOf(removed);
  if (index < 0) throw new Error("the removed fragment is not in the digest");
  return [...fragments.slice(index + 1), ...fragments.slice(0, index)];
}

type LigationOutcome =
  | { readonly ok: true; readonly output: LigationOutput }
  | { readonly ok: false; readonly code: string; readonly message: string };

function ligate(fragments: readonly LigationFragment[], circular: boolean): LigationOutcome {
  try {
    return { ok: true, output: runCloningLigation({ fragments, circular }) };
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) {
      return { ok: false, code: error.code, message: error.message };
    }
    throw error;
  }
}

function mustLigate(fragments: readonly LigationFragment[], circular: boolean): LigationOutput {
  const outcome = ligate(fragments, circular);
  if (!outcome.ok) {
    throw new Error(`the science refused a required ligation: ${outcome.code} ${outcome.message}`);
  }
  return outcome.output;
}

function mustRefuse(
  fragments: readonly LigationFragment[],
  circular: boolean,
): {
  readonly code: string;
  readonly message: string;
} {
  const outcome = ligate(fragments, circular);
  if (outcome.ok) {
    throw new Error("the science joined ends the case expects to be refused");
  }
  return { code: outcome.code, message: outcome.message };
}

/** 1-based inclusive label the digest dialog prints (no thousands separator). */
function digestSpanLabel(fragment: DigestFragment): string {
  const wrap = fragment.end <= fragment.start;
  return `${String(fragment.start + 1)}–${String(fragment.end)}${wrap ? ", wraps origin" : ""}`;
}

/** 1-based inclusive label the digest table and the wizard use. */
function spanLabel(fragment: DigestFragment): string {
  const wrap = fragment.end <= fragment.start;
  return `${fmt(fragment.start + 1)}–${fmt(fragment.end)}${wrap ? ", wraps origin" : ""}`;
}

function describe(fragment: DigestFragment): {
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly leftEnd: string;
  readonly rightEnd: string;
} {
  return {
    start: fragment.start,
    end: fragment.end,
    length: fragment.length,
    leftEnd: `${fragment.leftEnd.kind} ${fragment.leftEnd.sequence}`,
    rightEnd: `${fragment.rightEnd.kind} ${fragment.rightEnd.sequence}`,
  };
}

interface CutChoice {
  /** Enzyme name as the wizard shows it. */
  readonly enzyme: string;
  /** 1-based cut position, the digest table's convention. */
  readonly position: number;
}

function cutChoices(digest: Digest): readonly CutChoice[] {
  return digest.cuts.map((site) => ({ enzyme: site.enzyme, position: site.cut + 1 }));
}

/**
 * The two cuts that bound one fragment. A delete or insert wizard selects a
 * pair, not every cut in the digest: MboI cuts pUC19 fifteen times, so passing
 * every row would describe the whole molecule instead of one fragment.
 */
function cutPair(digest: Digest, fragment: DigestFragment): readonly CutChoice[] {
  const all = cutChoices(digest);
  const start = all.find((cut) => cut.position === fragment.start + 1);
  const end = all.find((cut) => cut.position === fragment.end + 1);
  if (start === undefined || end === undefined) {
    throw new Error(
      `the digest has no cut pair bounding ${String(fragment.start)}-${String(fragment.end)}`,
    );
  }
  return [start, end];
}

interface Goldens {
  /** Case 1: delete two MboI cuts, both ends 5' GATC. */
  readonly deleteCompatible: {
    readonly removed: DigestFragment;
    readonly surviving: DigestFragment;
    readonly product: string;
    readonly topology: "linear" | "circular";
    readonly length: number;
    readonly vectorCuts: readonly CutChoice[];
  };
  /** Case 2: EcoRI + BamHI, the packet's pair; join needs polishing. */
  readonly destroySite: {
    readonly removed: DigestFragment;
    readonly surviving: DigestFragment;
    readonly refusal: { readonly code: string; readonly message: string };
    readonly vectorCuts: readonly CutChoice[];
  };
  /** Case 3: KpnI + PstI, non-compatible 3' ends. */
  readonly incompatibleKpnPst: {
    readonly removed: DigestFragment;
    readonly surviving: DigestFragment;
    readonly refusal: { readonly code: string; readonly message: string };
    readonly vectorCuts: readonly CutChoice[];
  };
  /** Case 4: insert the 21 bp EcoRI/BamHI fragment into the 2,665 bp backbone. */
  readonly insertOne: {
    readonly backbone: DigestFragment;
    readonly insert: DigestFragment;
    readonly product: string;
    readonly length: number;
    readonly junctions: readonly number[];
    readonly vectorCuts: readonly CutChoice[];
  };
  /** Case 5: two MboI inserts after the 2,611 bp MboI backbone. */
  readonly insertTwo: {
    readonly backbone: DigestFragment;
    readonly first: DigestFragment;
    readonly second: DigestFragment;
    readonly product: string;
    readonly length: number;
    readonly junctions: readonly number[];
    readonly vectorCuts: readonly CutChoice[];
  };
  /** Case 5 refusal: the same vector, insert A then the 21 bp fragment. */
  readonly insertTwoRefusal: {
    readonly refusal: { readonly code: string; readonly message: string };
  };
  /** Case 6: two MboI linear fragments ligated end to end. */
  readonly linearLigation: {
    readonly first: DigestFragment;
    readonly second: DigestFragment;
    readonly product: string;
    readonly junctions: readonly number[];
  };
  /** Case 6 refusal: fragment A then the 21 bp EcoRI/BamHI fragment. */
  readonly linearRefusal: {
    readonly refusal: { readonly code: string; readonly message: string };
  };
  /** Case 7 guard: the 21 bp pUC19 EcoRI/BamHI fragment. */
  readonly digestGuard: {
    readonly fragment: DigestFragment;
  };
}

function deriveGoldens(source: string): Goldens {
  const mboi = digestOf(source, ["MboI"]);
  const mboiRemoved = fragmentBetween(mboi.fragments, 1372, 1447);
  const mboiFirstInsert = fragmentBetween(mboi.fragments, 1447, 1458);
  const mboiSecondInsert = fragmentBetween(mboi.fragments, 1458, 1466);
  const mboiLinearSecond = fragmentBetween(mboi.fragments, 2002, 2020);
  // Deleting one MboI fragment leaves the other fourteen in circle order; the
  // science joins them into the surviving molecule. Its ends are the removed
  // fragment's own 5' GATC ends, so the insertion cases can use the same
  // backbone as a declared fragment.
  const deleteProduct = mustLigate(circularRest(mboi.fragments, mboiRemoved), true);
  const mboiBackbone: DigestFragment = {
    ...mboiRemoved,
    start: mboiRemoved.end,
    end: mboiRemoved.start,
    length: deleteProduct.length,
    residues: deleteProduct.product,
  };

  const ecoriBamhi = digestOf(source, ["EcoRI", "BamHI"]);
  const small = fragmentBetween(ecoriBamhi.fragments, 396, 417);
  const large = fragmentBetween(ecoriBamhi.fragments, 417, 396);
  const destroyRefusal = mustRefuse([large], true);

  const kpnPst = digestOf(source, ["KpnI", "PstI"]);
  const kpnPstRemoved = fragmentBetween(kpnPst.fragments, 412, 439);
  const kpnPstKept = fragmentBetween(kpnPst.fragments, 439, 412);
  const kpnPstRefusal = mustRefuse([kpnPstKept], true);

  const insertOne = mustLigate([large, small], true);
  if (insertOne.product !== source.slice(large.start) + source.slice(0, large.start)) {
    throw new Error("the insert-one product is not the source rotated to the backbone start");
  }
  const insertTwo = mustLigate([mboiBackbone, mboiFirstInsert, mboiSecondInsert], true);
  const insertTwoRefusal = mustRefuse([mboiBackbone, mboiFirstInsert, small], true);
  const linear = mustLigate([mboiFirstInsert, mboiLinearSecond], false);
  const linearRefusal = mustRefuse([mboiFirstInsert, small], false);

  // The digest guard reads its fragment from the packet-named pair.
  return {
    deleteCompatible: {
      removed: mboiRemoved,
      surviving: mboiBackbone,
      product: deleteProduct.product,
      topology: deleteProduct.topology,
      length: deleteProduct.length,
      vectorCuts: cutPair(mboi, mboiRemoved),
    },
    destroySite: {
      removed: small,
      surviving: large,
      refusal: destroyRefusal,
      vectorCuts: cutPair(ecoriBamhi, small),
    },
    incompatibleKpnPst: {
      removed: kpnPstRemoved,
      surviving: kpnPstKept,
      refusal: kpnPstRefusal,
      vectorCuts: cutPair(kpnPst, kpnPstRemoved),
    },
    insertOne: {
      backbone: large,
      insert: small,
      product: insertOne.product,
      length: insertOne.length,
      junctions: insertOne.junctions,
      vectorCuts: cutChoices(ecoriBamhi),
    },
    insertTwo: {
      backbone: mboiBackbone,
      first: mboiFirstInsert,
      second: mboiSecondInsert,
      product: insertTwo.product,
      length: insertTwo.length,
      junctions: insertTwo.junctions,
      vectorCuts: cutPair(mboi, mboiRemoved),
    },
    insertTwoRefusal: { refusal: insertTwoRefusal },
    linearLigation: {
      first: mboiFirstInsert,
      second: mboiLinearSecond,
      product: linear.product,
      junctions: linear.junctions,
    },
    linearRefusal: { refusal: linearRefusal },
    digestGuard: { fragment: small },
  };
}

// --- digest-driven fixture documents ---------------------------------------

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
  if (index < 0) {
    throw new Error(
      `the digest table has no row for ${spanLabel(fragment)}; starts ${starts.join(", ")}`,
    );
  }
  return index;
}

interface OpenedFragment {
  readonly name: string;
}

/** Create one digest fragment as a document, as `digest.spec.ts` already does. */
async function createFragmentDocument(
  page: Page,
  fragment: DigestFragment,
  expectedTabs: number,
): Promise<OpenedFragment> {
  await chooseMenuItem(page, "Actions", /^Digest into Fragments/u);
  const dialog = page.getByTestId("digest-dialog");
  await expect(dialog).toBeVisible();
  const rows = dialog.getByTestId("digest-fragment-table").getByTestId("digest-fragment-table-row");
  await rows.nth(await digestFragmentIndex(page, fragment)).click();
  await expect(dialog.getByTestId("digest-create-hint")).toContainText(digestSpanLabel(fragment));
  await dialog.getByTestId("digest-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
  const name = (
    await page
      .getByTestId("document-tab")
      .nth(expectedTabs - 1)
      .innerText()
  ).trim();
  return { name };
}

async function selectTab(page: Page, index: number): Promise<void> {
  await page.getByTestId("document-tab").nth(index).click();
  await expect(page.getByTestId("document-tab").nth(index)).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

/** Check the declared cut rows in the restriction deletion wizard. */
async function selectVectorCuts(dialog: Locator, cuts: readonly CutChoice[]): Promise<void> {
  for (const cut of cuts) {
    await dialog
      .getByTestId("cloning-vector-cut")
      .filter({ hasText: fmt(cut.position) })
      .getByRole("checkbox")
      .check();
  }
}

/** Choose one ordered cut option in the Insert Fragment vector site selects. */
async function selectCloningCut(
  dialog: Locator,
  field: "first" | "second",
  cut: CutChoice,
): Promise<void> {
  await dialog
    .getByTestId(`cloning-vector-${field}-cut`)
    .selectOption({ label: `${cut.enzyme} (${fmt(cut.position)})` });
}

/** Choose the two ordered vector cuts through the shared site selects. */
async function selectCloningVectorCuts(dialog: Locator, cuts: readonly CutChoice[]): Promise<void> {
  const [first, second] = cuts;
  if (first === undefined) throw new Error("the fixture needs a first cut");
  await selectCloningCut(dialog, "first", first);
  if (second !== undefined) await selectCloningCut(dialog, "second", second);
}

/** Pick an insert source from the shared document selector by its visible name. */
async function chooseInsertDocument(dialog: Locator, index: number, name: string): Promise<void> {
  const select = dialog.getByTestId("cloning-insert-document").nth(index);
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

/** Move to one Insert Fragment workspace by its shared shell tab. */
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

/**
 * The ready reaction overview must fit the fixed-height lower-left quadrant:
 * no cell-owned scrollbar and no shape or label painted outside the cell.
 */
async function expectReactionOverviewFitsQuadrant(
  dialog: Locator,
  quadrantTestId = "cloning-quad-fragment-schematic",
): Promise<void> {
  const facts = await dialog.evaluate((root, testId) => {
    const cell = root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    const figure = cell?.querySelector<HTMLElement>(".cloning-overview .reaction-schematic");
    if (cell === null || figure === null || figure === undefined) return null;
    const cellRect = cell.getBoundingClientRect();
    const nodes = [
      ...figure.querySelectorAll<HTMLElement>(
        ".reaction-schematic__caption, .reaction-schematic__source, .reaction-schematic__product, .reaction-schematic__shape, .reaction-schematic__figure, .reaction-schematic__source-name, .reaction-schematic__source-length, .reaction-schematic__source-strand, .reaction-schematic__product-name, .reaction-schematic__product-length",
      ),
    ];
    const clipped = nodes.flatMap((node) => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return [];
      const inside =
        rect.left >= cellRect.left - 1 &&
        rect.right <= cellRect.right + 1 &&
        rect.top >= cellRect.top - 1 &&
        rect.bottom <= cellRect.bottom + 1;
      return inside
        ? []
        : [
            {
              className: node.className,
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
            },
          ];
    });
    return {
      scrollY: cell.scrollHeight - cell.clientHeight,
      scrollX: cell.scrollWidth - cell.clientWidth,
      clipped,
    };
  }, quadrantTestId);
  expect(facts, "the ready Fragment reaction overview renders").not.toBeNull();
  if (facts === null) return;
  expect(facts.scrollY, "the reaction overview needs no vertical cell scroll").toBeLessThanOrEqual(
    1,
  );
  expect(
    facts.scrollX,
    "the reaction overview needs no horizontal cell scroll",
  ).toBeLessThanOrEqual(1);
  expect(facts.clipped, "every reaction shape and label stays inside the cell").toEqual([]);
}

/** Select one view in a restriction step's shared workspace tabs. */
async function selectWorkspaceView(
  dialog: Locator,
  workspaceTestId: string,
  name: "Map" | "Sequence" | "Enzymes" | "Primers",
): Promise<void> {
  const tab = dialog
    .getByTestId(workspaceTestId)
    .getByTestId(`${workspaceTestId}-${name.toLowerCase()}`);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Assert the shared cloning grid geometry and the no-overflow contract. */
async function expectCloningWorkspaceGeometry(
  page: Page,
  dialog: Locator,
  prefix: string,
): Promise<void> {
  const viewportWidth = await page.evaluate(() => window.innerWidth);
  if (viewportWidth >= 1100) {
    const dna = await dialog.getByTestId(`${prefix}-dna`).boundingBox();
    const config = await dialog.getByTestId(`${prefix}-config`).boundingBox();
    expect(dna, `${prefix} DNA cell must render`).not.toBeNull();
    expect(config, `${prefix} config cell must render`).not.toBeNull();
    expect((dna?.x ?? 0) + (dna?.width ?? 0)).toBeLessThanOrEqual((config?.x ?? 0) + 1);
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    `${prefix} must not overflow horizontally`,
  ).toBeLessThanOrEqual(1);
}

/** Assert one native control clears the 24 px pointer-target floor. */
async function expectPointerTarget24(locator: Locator, label: string): Promise<void> {
  const box = await locator.boundingBox();
  expect(box, `${label} must render`).not.toBeNull();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(24);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(24);
}

// --- opened context ---------------------------------------------------------

interface Opened {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly workspace: Workspace;
  readonly sourceFacts: Facts;
  readonly sourceSequence: string;
  readonly sourceFeatures: {
    readonly names: readonly string[];
    readonly locations: readonly string[];
  };
  readonly commands: {
    readonly delete: CommandState;
    readonly insert: CommandState;
    readonly linear: CommandState;
  };
  readonly goldens: Goldens;
}

let opened: Opened | null = null;

function shell(): Opened {
  if (opened === null) throw new Error("beforeEach did not open the workspace");
  return opened;
}

test.beforeEach(async () => {
  const workspace = createWorkspace();
  const application = await launch(workspace);
  const { app, page } = application;
  try {
    await openFile(page, app, workspace.puc19);
    const sourceFacts = await facts(page);
    expect(sourceFacts.topology).toBe("circular");
    expect(sourceFacts.revision).toBe("0");
    await openSequenceView(page);
    const sourceSequence = await renderedSequence(page);
    // Cross-check the renderer's own residue count against its Info fact so a
    // changed fixture fails here, outside every marked body.
    expect(`${sourceSequence.length} bp`).toBe(sourceFacts.length);
    const sourceFeatures = await featureTable(page);
    const commands = await readCloningCommands(page);
    const goldens = deriveGoldens(sourceSequence);
    opened = {
      app,
      page,
      workspace,
      sourceFacts,
      sourceSequence,
      sourceFeatures,
      commands,
      goldens,
    };
  } catch (error) {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
    throw error;
  }
});

test.afterEach(async () => {
  const current = opened;
  opened = null;
  if (current === null) return;
  await forceExit(current.app);
  rmSync(current.workspace.root, { recursive: true, force: true });
});

// --- cases ------------------------------------------------------------------

test("deletes the fragment between two compatible MboI sites and creates the product", async () => {
  const { page, sourceFacts, sourceSequence, sourceFeatures, commands, goldens } = shell();
  const golden = goldens.deleteCompatible;
  console.log(
    "G06-delete-compatible",
    JSON.stringify({
      command: commands.delete,
      removed: describe(golden.removed),
      surviving: describe(golden.surviving),
      productLength: golden.product.length,
    }),
  );
  expect(
    commands.delete,
    "Actions ▸ Delete Restriction Fragment… must be an available command",
  ).toEqual(AVAILABLE);

  await chooseMenuItem(page, "Actions", /^Delete Restriction Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("data-mode", "delete-fragment");
  // CU12b: deletion is one shared workspace, so it uses the shell, grid and
  // footer but fabricates no Vector/Fragment/Product step strip.
  await expect(dialog.getByRole("tablist")).toHaveCount(0);
  await expect(dialog.getByTestId("cloning-hint")).toBeVisible();
  await expect(dialog.getByTestId("cloning-quad-delete")).toBeVisible();
  await expect(dialog.locator("[data-quadrant]")).toHaveCount(4);
  await chooseEnzymes(page, ["MboI"]);
  await expectPointerTarget24(
    dialog.getByTestId("cloning-vector-cut").first().getByRole("checkbox"),
    "native cut checkbox",
  );
  await selectVectorCuts(dialog, golden.vectorCuts);
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "ready");
  await expect(dialog.getByTestId("cloning-product-preview-canvas")).toBeVisible();
  await expectCloningWorkspaceGeometry(page, dialog, "cloning-quad-delete");
  await expect(dialog.getByTestId("cloning-removed-fragment")).toContainText(
    `${fmt(golden.removed.length)} bp`,
  );
  await expect(dialog.getByTestId("cloning-removed-fragment")).toContainText(
    spanLabel(golden.removed),
  );
  await expect(dialog.getByTestId("cloning-product-length")).toHaveText(`${fmt(golden.length)} bp`);
  await expect(dialog.getByTestId("cloning-product-topology")).toHaveText(golden.topology);

  await dialog.getByTestId("cloning-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(2);

  const productFacts = await facts(page);
  expect(productFacts.length).toBe(`${golden.length} bp`);
  expect(productFacts.topology).toBe(golden.topology);
  expect(productFacts.revision).toBe("0");
  expect(productFacts.history).toBe("1");
  expect(productFacts.dirty).toBe("unsaved changes");

  await openSequenceView(page);
  expect(await renderedSequence(page)).toBe(golden.product);

  await openView(page, "History");
  await expect(page.getByTestId("history-label").filter({ hasText: /delete/iu })).toHaveCount(1);

  // One undo on the product must not edit the source.
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("document-tab")).toHaveCount(2);
  await selectTab(page, 0);
  const sourceAfter = await facts(page);
  expect(sourceAfter).toEqual(sourceFacts);
  await openSequenceView(page);
  expect(await renderedSequence(page)).toBe(sourceSequence);
  expect((await featureTable(page)).names).toEqual(sourceFeatures.names);
});

test("refuses to destroy the EcoRI/BamHI sites by deleting with unpolished ends", async () => {
  const { page, commands, goldens } = shell();
  const golden = goldens.destroySite;
  console.log(
    "G06-destroy-site",
    JSON.stringify({
      command: commands.delete,
      removed: describe(golden.removed),
      surviving: describe(golden.surviving),
      refusal: golden.refusal,
    }),
  );
  expect(
    commands.delete,
    "Actions ▸ Delete Restriction Fragment… must be an available command",
  ).toEqual(AVAILABLE);

  await chooseMenuItem(page, "Actions", /^Delete Restriction Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  await selectVectorCuts(dialog, golden.vectorCuts);
  await expect(dialog.getByTestId("cloning-removed-fragment")).toContainText(
    spanLabel(golden.removed),
  );
  await expect(dialog.getByTestId("cloning-destroyed-sites")).toContainText("EcoRI");
  await expect(dialog.getByTestId("cloning-destroyed-sites")).toContainText("BamHI");
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "refused");
  await expect(dialog.getByTestId("cloning-refusal")).toContainText(golden.refusal.code);
  await expect(dialog.getByTestId("cloning-refusal")).toContainText(golden.refusal.message);
  await expect(dialog.getByTestId("cloning-product-create")).toBeDisabled();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
});

test("refuses a deletion between non-compatible KpnI and PstI 3' ends", async () => {
  const { page, commands, goldens } = shell();
  const golden = goldens.incompatibleKpnPst;
  console.log(
    "G06-incompatible-kpn-pst",
    JSON.stringify({
      command: commands.delete,
      removed: describe(golden.removed),
      surviving: describe(golden.surviving),
      refusal: golden.refusal,
    }),
  );
  expect(
    commands.delete,
    "Actions ▸ Delete Restriction Fragment… must be an available command",
  ).toEqual(AVAILABLE);

  await chooseMenuItem(page, "Actions", /^Delete Restriction Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await chooseEnzymes(page, ["KpnI", "PstI"]);
  await selectVectorCuts(dialog, golden.vectorCuts);
  await expect(dialog.getByTestId("cloning-removed-fragment")).toContainText(
    spanLabel(golden.removed),
  );
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "refused");
  await expect(dialog.getByTestId("cloning-refusal")).toContainText(golden.refusal.code);
  await expect(dialog.getByTestId("cloning-refusal")).toContainText(golden.refusal.message);
  await expect(dialog.getByTestId("cloning-product-create")).toBeDisabled();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
});

test("offers the Choose fragment remedy, shared source selector and orientation control", async () => {
  const { page, app } = shell();
  await openThroughSeam(page, app, ANNOTATED_VECTOR_FIXTURE, 2);
  await page.getByTestId("document-tab").first().click();
  await expect(page.getByTestId("document-tab").first()).toHaveAttribute("aria-selected", "true");
  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  const firstCut = dialog.getByTestId("cloning-vector-first-cut");
  const secondCut = dialog.getByTestId("cloning-vector-second-cut");
  const selectFirstTwoCuts = async (): Promise<void> => {
    const firstValue = await firstCut.locator("option").nth(1).getAttribute("value");
    if (firstValue === null) throw new Error("the vector has no first cut");
    await firstCut.selectOption(firstValue);
    const secondValue = await secondCut.locator("option").nth(1).getAttribute("value");
    if (secondValue === null) throw new Error("the vector has no second cut");
    await secondCut.selectOption(secondValue);
  };
  await selectFirstTwoCuts();
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "pending");
  const choose = dialog.getByTestId("cloning-choose-fragment");
  await expect(choose).toBeVisible();
  await expect(choose).toHaveText("Choose fragment");
  await expectPointerTarget24(choose, "Choose fragment remedy");
  await choose.click();
  await expect(dialog.getByRole("tab", { name: "Fragment", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByTestId("cloning-insert-row")).toHaveCount(1);
  await expect(dialog.getByTestId("cloning-insert-document")).toBeFocused();

  await selectCloningStep(dialog, "Vector");
  await expect(firstCut).toHaveValue(/.+/u);
  await expect(secondCut).toHaveValue(/.+/u);
  const orientation = dialog.getByTestId("cloning-vector-orientation");
  await orientation.getByRole("radio", { name: /Reverse complement/ }).check();
  await expect(orientation.getByRole("radio", { name: /Reverse complement/ })).toBeChecked();
  await expect(firstCut).toHaveValue("");
  await expect(secondCut).toHaveValue("");
  await orientation.getByRole("radio", { name: /Forward/ }).check();
  await expect(orientation.getByRole("radio", { name: /Forward/ })).toBeChecked();
  await selectFirstTwoCuts();

  const sourceSelect = dialog.getByTestId("cloning-vector-source");
  const annotatedValue = await sourceSelect.evaluate((element) => {
    const option = [...(element as HTMLSelectElement).options].find((candidate) =>
      (candidate.textContent ?? "").trim().startsWith("annotated_preservation ("),
    );
    return option?.value ?? "";
  });
  expect(annotatedValue, "another open DNA document is offered as vector source").not.toBe("");
  await sourceSelect.selectOption(annotatedValue);
  await expect(firstCut).toHaveValue("");
  await expect(secondCut).toHaveValue("");
  await expect(dialog.getByTestId("cloning-source-workspace-title")).toContainText(
    "annotated_preservation",
  );
  await expect(dialog.getByTestId("cloning-source-workspace-canvas")).toHaveAttribute(
    "data-workspace-length",
    "240",
  );
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("inspects every restriction product junction from map, schematic and summary and focuses sequence", async () => {
  const { page, goldens } = shell();
  const golden = goldens.insertOne;

  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  const insert = await createFragmentDocument(page, golden.insert, 2);
  await selectTab(page, 0);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await selectCloningVectorCuts(dialog, golden.vectorCuts);
  await selectCloningStep(dialog, "Fragment");
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 0, insert.name);
  await selectCloningStep(dialog, "Product");

  const workspace = dialog.getByTestId("cloning-product-workspace");
  const canvas = dialog.getByTestId("cloning-product-workspace-canvas");
  await expect(canvas).toHaveAttribute("data-marker-count", "2");
  await expect(workspace).toHaveAttribute("data-group-count", "1");
  await expect(dialog.getByTestId("cloning-junction-overlap-1")).toContainText(
    "circular closing join",
  );

  // The map's drawn junction markers are identified pointer targets.
  const mapMarkers = canvas.locator('[class*="og-map-marker--"]');
  await expect.poll(async () => mapMarkers.count()).toBeGreaterThan(0);
  await mapMarkers.first().click();
  const detail = dialog.getByTestId("cloning-junction-detail");
  await expect(detail).toBeVisible();
  const openedIndex = Number(await detail.getAttribute("data-junction-index"));
  expect([0, 1]).toContain(openedIndex);
  await dialog.getByTestId("cloning-junction-back").click();
  await expect(detail).toHaveCount(0);
  await expect(dialog.getByTestId(`cloning-junction-select-${String(openedIndex)}`)).toBeFocused();

  // The schematic join control and summary row open the same detail identity.
  await dialog.getByTestId("cloning-schematic-join-junction-0").click();
  await expect(detail).toHaveAttribute("data-junction-index", "0");
  await expect(dialog.getByTestId("cloning-junction-detail-heading")).toContainText("Junction 1");
  await dialog.getByTestId("cloning-junction-back").click();
  await expect(dialog.getByTestId("cloning-schematic-join-junction-0")).toBeFocused();

  await dialog.getByTestId("cloning-junction-select-1").click();
  await expect(detail).toHaveAttribute("data-junction-index", "1");
  await expect(dialog.getByTestId("cloning-junction-detail-heading")).toContainText("Junction 2");
  await expect(detail).toContainText("circular closing join");
  await dialog.getByTestId("cloning-junction-previous").click();
  await expect(detail).toHaveAttribute("data-junction-index", "0");
  await expect(dialog.getByTestId("cloning-junction-detail-heading")).toBeFocused();

  // VF06D: the in-place Join evidence view reads the prepared physical ends
  // and never invents homology, Tm or enzyme attribution.
  await expect(detail).toHaveAttribute("data-junction-view", "product-sequence");
  await dialog.getByTestId("cloning-junction-view-join-evidence").click();
  await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
  const restrictionEvidence = dialog.getByTestId("cloning-junction-join-evidence");
  await expect(restrictionEvidence).toBeVisible();
  await expect(restrictionEvidence).toHaveAttribute("data-evidence-kind", "physical-ends");
  await expect(restrictionEvidence).toHaveAttribute("data-compatible", "true");
  await expect(dialog.getByTestId("cloning-junction-join-evidence-chemistry")).toHaveText(
    "5′ cohesive ends",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-overhang")).toHaveText(
    "Overhang length: 4 nt",
  );
  const vectorEnd = dialog.getByTestId("cloning-junction-join-evidence-side-left-end");
  await expect(vectorEnd).toContainText("SYNPUC19CV");
  await expect(vectorEnd).toContainText("join left side · part right end");
  const insertEnd = dialog.getByTestId("cloning-junction-join-evidence-side-right-end");
  await expect(insertEnd).toContainText("join right side · part left end");
  await expect(insertEnd).not.toContainText("Part name unavailable");
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-left-sequence")).toHaveText(
    "5′ overhang AATT",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-right-sequence")).toHaveText(
    "5′ overhang AATT",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-pair")).toHaveText(
    "Complementary 5′ overhangs · 4 nt",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-origin")).toHaveText(
    "Physical ends from prepared fragments",
  );
  const physicalEvidenceText = await restrictionEvidence.innerText();
  expect(physicalEvidenceText).not.toMatch(/homology|shared|Tm|°C/u);
  expect(physicalEvidenceText).not.toMatch(/position 0|base 1/u);
  // The chemistry, pair fact and origin copy attribute no enzyme; the prepared
  // fragment's own document name is the user's name and is not rewritten.
  await expect(dialog.getByTestId("cloning-junction-join-evidence-chemistry")).not.toContainText(
    /EcoRI|BamHI/u,
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-pair")).not.toContainText(
    /EcoRI|BamHI/u,
  );
  await expect(dialog.getByTestId("cloning-junction-sequence-0")).toHaveCount(0);

  // The closing join preserves the chosen evidence view and keeps its part
  // order and BamHI-side overhang truthful.
  await dialog.getByTestId("cloning-junction-next").click();
  await expect(detail).toHaveAttribute("data-junction-index", "1");
  await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
  await expect(dialog.getByTestId("cloning-junction-join-evidence-closure")).toContainText(
    "Circular closing join",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-left-sequence")).toHaveText(
    "5′ overhang GATC",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-right-sequence")).toHaveText(
    "5′ overhang GATC",
  );
  await dialog.getByTestId("cloning-junction-previous").click();
  await expect(detail).toHaveAttribute("data-junction-index", "0");
  await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
  await dialog.getByTestId("cloning-junction-view-product-sequence").click();
  await expect(detail).toHaveAttribute("data-junction-view", "product-sequence");
  await expect(dialog.getByTestId("cloning-junction-sequence-0")).toBeVisible();

  // Focus sequence switches the shared Product workspace to Sequence while the
  // selected junction's accent highlight and markers remain.
  await dialog.getByTestId("cloning-junction-focus-sequence").click();
  await expect(dialog.getByTestId("cloning-product-workspace-sequence")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(workspace).toHaveAttribute("data-view", "sequence");
  await expect(canvas).toHaveAttribute("data-workspace-view", "sequence");
  await expect(workspace).toHaveAttribute("data-group-count", "2");
  await expect(canvas).toHaveAttribute("data-marker-count", "2");
  await expect(detail).toBeVisible();
  await expect(workspace).toHaveAttribute("data-selected-kind", "range");
  await expect(workspace).toHaveAttribute("data-selected-start", "2665");
  await expect(workspace).toHaveAttribute("data-selected-end", "2666");
  await expect(workspace).toHaveAttribute("data-selected-text", "residues 2666–2666");
  const productSequenceRows = canvas.locator(".veRowView");
  await expect(productSequenceRows).toBeVisible();
  await expect
    .poll(async () => await productSequenceRows.evaluate((row) => row.scrollTop), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  // A repeated Focus request remounts the sequence surface with the same exact
  // selection so it recentres instead of keeping the previous scroll position.
  await productSequenceRows.evaluate((row) => {
    row.scrollTop = 0;
  });
  await dialog.getByTestId("cloning-junction-focus-sequence").click();
  await expect
    .poll(
      async () =>
        await dialog
          .getByTestId("cloning-product-workspace-canvas")
          .locator(".veRowView")
          .evaluate((row) => row.scrollTop),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(0);

  // The product name defaults to the model's derived name, edits the grouped
  // Output value, and keep-open creates once without duplicating a write.
  const nameInput = dialog.getByTestId("cloning-product-name");
  const defaultName = await nameInput.inputValue();
  expect(defaultName.length).toBeGreaterThan(0);
  await expect(dialog.getByTestId("cloning-output").locator("dd")).toHaveText(defaultName);
  await nameInput.fill("Edited restriction product");
  await expect(dialog.getByTestId("cloning-output")).toContainText("Edited restriction product");
  await dialog.getByTestId("cloning-close-on-create").uncheck();
  await dialog.getByTestId("cloning-product-create").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("cloning-created-status")).toContainText(
    "Edited restriction product",
  );
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
  await expect(dialog.getByTestId("cloning-product-create")).toBeDisabled();
  await expect(page.getByTestId("document-tab").nth(2)).toContainText("Edited restriction product");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("shows 3-prime cohesive physical ends for a BstKTI ligation join", async () => {
  const { page, sourceSequence } = shell();
  const bst = digestOf(sourceSequence, ["BstKTI"]);
  const nonWrapping = bst.fragments.filter(
    (fragment) => fragment.start < fragment.end && fragment.start > 0,
  );
  const insertFragment = nonWrapping.find(
    (fragment) => fragment.length >= 8 && fragment.length <= 30,
  );
  const removedFragment = nonWrapping.find(
    (fragment) =>
      fragment !== insertFragment &&
      fragment.length >= 20 &&
      fragment.length <= 300 &&
      fragment.start !== insertFragment?.start,
  );
  if (insertFragment === undefined || removedFragment === undefined) {
    throw new Error("the BstKTI digest must have an insert fragment and a removable fragment");
  }
  expect(insertFragment.leftEnd.kind).toBe("3'");
  expect(insertFragment.rightEnd.kind).toBe("3'");
  expect(insertFragment.leftEnd.sequence).toBe("AT");
  expect(insertFragment.rightEnd.sequence).toBe("AT");

  await chooseEnzymes(page, ["BstKTI"]);
  const insert = await createFragmentDocument(page, insertFragment, 2);
  await selectTab(page, 0);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await selectCloningVectorCuts(dialog, cutPair(bst, removedFragment));
  await selectCloningStep(dialog, "Fragment");
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 0, insert.name);
  await selectCloningStep(dialog, "Product");
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "ready");
  await expect(dialog.getByTestId("cloning-product-topology")).toHaveText("circular");
  await expect(dialog.getByTestId("cloning-product-length")).toHaveText(
    `${fmt(sourceSequence.length - removedFragment.length + insertFragment.length)} bp`,
  );

  await dialog.getByTestId("cloning-junction-select-0").click();
  const detail = dialog.getByTestId("cloning-junction-detail");
  await expect(detail).toHaveAttribute("data-junction-view", "product-sequence");
  await dialog.getByTestId("cloning-junction-view-join-evidence").click();
  await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
  const evidence = dialog.getByTestId("cloning-junction-join-evidence");
  await expect(evidence).toHaveAttribute("data-evidence-kind", "physical-ends");
  await expect(evidence).toHaveAttribute("data-compatible", "true");
  await expect(dialog.getByTestId("cloning-junction-join-evidence-chemistry")).toHaveText(
    "3′ cohesive ends",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-overhang")).toHaveText(
    "Overhang length: 2 nt",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-left-end")).toContainText(
    "join left side · part right end",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-right-end")).toContainText(
    "join right side · part left end",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-left-sequence")).toHaveText(
    "3′ overhang AT",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-right-sequence")).toHaveText(
    "3′ overhang AT",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-pair")).toHaveText(
    "Complementary 3′ overhangs · 2 nt",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-origin")).toHaveText(
    "Physical ends from prepared fragments",
  );
  const evidenceText = await evidence.innerText();
  expect(evidenceText).not.toMatch(/homology|shared|Tm|°C/u);
  expect(evidenceText).not.toMatch(/position 0|base 1/u);
  await expect(dialog.getByTestId("cloning-junction-join-evidence-chemistry")).not.toContainText(
    "BstKTI",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-pair")).not.toContainText(
    "BstKTI",
  );
  await expect(dialog.getByTestId("cloning-junction-sequence-0")).toHaveCount(0);

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("cancels Delete Restriction Fragment from its shared workspace without writes", async () => {
  const { page, sourceFacts } = shell();

  await chooseMenuItem(page, "Actions", /^Delete Restriction Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tablist")).toHaveCount(0);
  await expect(dialog.getByRole("tab", { name: "Vector", exact: true })).toHaveCount(0);
  const hint = dialog.getByTestId("cloning-hint");
  await expect(hint).toBeVisible();
  await hint.locator("summary").click();
  await expect(dialog.getByTestId("cloning-enzyme-hint")).toBeVisible();
  await expect(dialog.locator("[data-quadrant]")).toHaveCount(4);
  await expect(dialog.getByTestId("cloning-product-create")).toBeDisabled();

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
  expect(await facts(page)).toEqual(sourceFacts);
});

// eslint-disable-next-line complexity -- one end-to-end insert journey covers workspace views, settings and creation
test("inserts one fragment into a cut vector with explicit order and orientation", async () => {
  const { page, sourceFacts, sourceFeatures, commands, goldens } = shell();
  const golden = goldens.insertOne;
  const rotation = golden.backbone.start;
  // The product is the source rotated to the backbone start; the derivation
  // in beforeEach refuses to open the app if that stops being true.
  const source = shell().sourceSequence;
  const rotated = source.slice(rotation) + source.slice(0, rotation);
  console.log(
    "G06-insert-one",
    JSON.stringify({
      command: commands.insert,
      backbone: describe(golden.backbone),
      insert: describe(golden.insert),
      productLength: golden.product.length,
      junctions: golden.junctions,
      equalsSourceRotation: golden.product === rotated,
    }),
  );
  expect(commands.insert, "Actions ▸ Insert Fragment… must be an available command").toEqual(
    AVAILABLE,
  );

  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  const insert = await createFragmentDocument(page, golden.insert, 2);
  await selectTab(page, 0);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Insert Fragment", level: 2 })).toBeVisible();
  // CU11 lane B: Insert Fragment presents the approved Vector/Fragment/Product
  // workspaces in the shared shell. The Vector step draws the source document
  // with the digest's own cuts beside the cut rows that open it.
  await expect(dialog.getByRole("tablist", { name: "Insert Fragment steps" })).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "Vector", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const vectorWorkspace = dialog.getByTestId("cloning-source-workspace");
  await expect(vectorWorkspace).toBeVisible();
  await expect(dialog.getByTestId("cloning-source-workspace-canvas")).toBeVisible();
  await expect(dialog.getByTestId("cloning-vector-source")).toHaveValue(/.+/u);
  await expect(
    dialog.getByTestId("cloning-vector-orientation").getByRole("radio", { name: /Forward/ }),
  ).toBeChecked();
  await selectCloningVectorCuts(dialog, golden.vectorCuts);
  await expect(dialog.getByTestId("cloning-vector-region")).toContainText(
    golden.vectorCuts.map((cut) => `${cut.enzyme} (${fmt(cut.position)})`).join(" → "),
  );
  await expect(dialog.getByTestId("cloning-vector-region")).toContainText("21 bp");
  await expect(dialog.getByTestId("cloning-vector-fragment")).toContainText(
    `${fmt(golden.backbone.length)} bp kept`,
  );
  // Restriction workspace views: Map keeps the shared OVE surface with the
  // digest markers and replaced-arc highlight; Sequence reads the same
  // document and passes, and the keyboard strip moves between all four views.
  const vectorTabs = vectorWorkspace.getByRole("tablist", { name: "Assembly DNA views" });
  await expect(vectorTabs).toBeVisible();
  const vectorMapTab = vectorWorkspace.getByTestId("cloning-source-workspace-map");
  const vectorSequenceTab = vectorWorkspace.getByTestId("cloning-source-workspace-sequence");
  await expect(vectorMapTab).toHaveAttribute("aria-selected", "true");
  const vectorCanvas = dialog.getByTestId("cloning-source-workspace-canvas");
  const vectorMapMarkers = await vectorCanvas.getAttribute("data-marker-count");
  const vectorMapGroups = await vectorCanvas.getAttribute("data-group-count");
  expect(vectorMapMarkers).toBe("2");
  expect(vectorMapGroups).toBe("1");
  await dialog.getByTestId("cloning-source-workspace-display-horizontal").click();
  await expect(dialog.getByTestId("cloning-source-workspace-display-horizontal")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(vectorWorkspace).toHaveAttribute("data-display-style", "horizontal");
  await vectorMapTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(vectorSequenceTab).toHaveAttribute("aria-selected", "true");
  await expect(vectorSequenceTab).toBeFocused();
  await expect(vectorCanvas).toBeVisible();
  await expect(vectorCanvas).toHaveAttribute("data-workspace-view", "sequence");
  await expect(vectorCanvas).toHaveAttribute("data-workspace-length", "2686");
  await expect(vectorCanvas).toHaveAttribute("data-marker-count", vectorMapMarkers ?? "");
  await expect(vectorCanvas).toHaveAttribute("data-group-count", vectorMapGroups ?? "");
  await expect(vectorCanvas).toHaveAttribute("data-highlight-ranges", "1");
  await expect(vectorCanvas.locator(".ve-row-item-sequence").first()).toBeVisible();
  await page.keyboard.press("ArrowRight");
  const vectorEnzymesTab = vectorWorkspace.getByTestId("cloning-source-workspace-enzymes");
  await expect(vectorEnzymesTab).toBeFocused();
  await expect(vectorEnzymesTab).toHaveAttribute("aria-selected", "true");
  const vectorEnzymes = dialog.getByTestId("cloning-source-workspace-enzyme-list");
  await expect(vectorEnzymes).toBeVisible();
  await expect(vectorEnzymes).toContainText("EcoRI");
  await expect(vectorEnzymes).toContainText("BamHI");
  await page.keyboard.press("End");
  const vectorPrimersTab = vectorWorkspace.getByTestId("cloning-source-workspace-primers");
  await expect(vectorPrimersTab).toBeFocused();
  await expect(dialog.getByTestId("cloning-source-workspace-primers-empty")).toContainText(
    "This document has no primers",
  );
  await page.keyboard.press("ArrowRight");
  await expect(vectorMapTab).toBeFocused();
  await expect(vectorCanvas).toHaveAttribute("data-workspace-view", "map");
  await expect(dialog.getByTestId("cloning-source-workspace-display-horizontal")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // The map workspace takes the wide column and the operative controls the
  // compact one at the desktop width; at the compact breakpoint the shared grid
  // stacks into one scroll surface with no horizontal overflow.
  const viewportWidth = await page.evaluate(() => window.innerWidth);
  if (viewportWidth >= 1100) {
    const dna = await dialog.getByTestId("cloning-quad-vector-dna").boundingBox();
    const config = await dialog.getByTestId("cloning-quad-vector-config").boundingBox();
    expect(dna, "the Vector DNA cell must render").not.toBeNull();
    expect(config, "the Vector config cell must render").not.toBeNull();
    expect((dna?.x ?? 0) + (dna?.width ?? 0)).toBeLessThanOrEqual((config?.x ?? 0) + 1);
  }
  const horizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(horizontalOverflow, "the workspace must not overflow horizontally").toBeLessThanOrEqual(1);

  await selectCloningStep(dialog, "Fragment");
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 0, insert.name);
  await expect(dialog.getByTestId("cloning-insert-order")).toHaveText("1");
  // Fragment contract: use the shared arrows and restore the declared forward state.
  const orientation = dialog.getByRole("radiogroup", { name: "Insert 1 orientation" });
  const reverse = orientation.getByRole("radio", { name: /Reverse complement/ });
  await reverse.check();
  await expect(reverse).toBeChecked();
  const forward = orientation.getByRole("radio", { name: /Forward/ });
  await forward.check();
  await expect(forward).toBeChecked();
  // The Fragment step previews the inspected insert's own document, as stored;
  // the wizard inserts its whole residues without re-cutting it.
  const fragmentWorkspace = dialog.getByTestId("cloning-fragment-workspace");
  await expect(
    fragmentWorkspace.getByRole("tablist", { name: "Assembly DNA views" }),
  ).toBeVisible();
  const fragmentCanvas = dialog.getByTestId("cloning-fragment-workspace-canvas");
  await expect(fragmentCanvas).toBeVisible();
  const fragmentMapMarkers = await fragmentCanvas.getAttribute("data-marker-count");
  const fragmentMapGroups = await fragmentCanvas.getAttribute("data-group-count");
  await selectWorkspaceView(dialog, "cloning-fragment-workspace", "Sequence");
  await expect(fragmentCanvas).toHaveAttribute("data-workspace-view", "sequence");
  await expect(fragmentCanvas).toHaveAttribute(
    "data-workspace-length",
    String(golden.insert.length),
  );
  await expect(fragmentCanvas).toHaveAttribute("data-marker-count", fragmentMapMarkers ?? "");
  await expect(fragmentCanvas).toHaveAttribute("data-group-count", fragmentMapGroups ?? "");
  // A real workspace selection belongs to the inspected occurrence; changing
  // that occurrence's orientation clears it instead of leaking the span.
  await fragmentCanvas.locator(".ve-row-item-sequence").first().click();
  await expect(fragmentWorkspace).toHaveAttribute("data-selected-kind", "caret");
  await reverse.check();
  await expect(fragmentWorkspace).toHaveAttribute("data-selected-kind", "none");
  await forward.check();
  await expect(forward).toBeChecked();
  await expect(dialog.getByTestId("cloning-product-length")).toHaveText(`${fmt(golden.length)} bp`);
  await expect(dialog.getByTestId("cloning-product-topology")).toHaveText("circular");
  await expect(dialog.getByTestId("cloning-product-junctions")).toContainText(
    fmt(golden.junctions[0] ?? 0),
  );
  // CU10: the ready product shows its shared OVE workspace on the Product step,
  // drawn from the same payload the create channel receives.
  await selectCloningStep(dialog, "Product");
  const productWorkspace = dialog.getByTestId("cloning-product-workspace");
  await expect(productWorkspace.getByRole("tablist", { name: "Assembly DNA views" })).toBeVisible();
  const productCanvas = dialog.getByTestId("cloning-product-workspace-canvas");
  await expect(productCanvas).toBeVisible();
  await expect(productCanvas).toHaveAttribute("data-marker-count", "2");
  await expect(productCanvas).toHaveAttribute("data-group-count", "1");
  await selectWorkspaceView(dialog, "cloning-product-workspace", "Sequence");
  await expect(productCanvas).toHaveAttribute("data-workspace-view", "sequence");
  await expect(productCanvas).toHaveAttribute("data-workspace-length", String(golden.length));
  await expect(productCanvas.locator(".ve-row-item-sequence").first()).toBeVisible();
  await selectWorkspaceView(dialog, "cloning-product-workspace", "Enzymes");
  await expect(dialog.getByTestId("cloning-product-workspace-enzyme-list")).toBeVisible();
  await selectWorkspaceView(dialog, "cloning-product-workspace", "Primers");
  await expect(dialog.getByTestId("cloning-product-workspace-primers-empty")).toContainText(
    "The payload carries no primer",
  );
  // View-only Display toggles on the ready Product workspace never alter the
  // effective create payload: the product facts and markers stay identical and
  // the created document below still matches the golden product and features.
  await selectWorkspaceView(dialog, "cloning-product-workspace", "Map");
  const productTrigger = productWorkspace.getByTestId("cloning-product-workspace-display-layers");
  await productTrigger.click();
  await dialog.getByTestId("cloning-product-workspace-display-item-features").click();
  await expect(productWorkspace).toHaveAttribute("data-display-features", "false");
  await productTrigger.click();
  await dialog.getByTestId("cloning-product-workspace-display-item-colors").click();
  await expect(productWorkspace).toHaveAttribute("data-display-colors", "true");
  await expect(dialog.getByTestId("cloning-product-length")).toHaveText(`${fmt(golden.length)} bp`);
  await expect(productCanvas).toHaveAttribute("data-marker-count", "2");
  await expect(productCanvas).toHaveAttribute("data-group-count", "1");
  // The declared controls stay reachable on their own step, and the single
  // footer creation action stays reachable from every step. Returning to the
  // Fragment step keeps the view that step was left on.
  await selectCloningStep(dialog, "Fragment");
  await expect(dialog.getByTestId("cloning-fragment-workspace-sequence")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByTestId("cloning-fragment-workspace-canvas")).toHaveAttribute(
    "data-workspace-view",
    "sequence",
  );
  await expect(dialog.getByTestId("cloning-insert-add")).toBeVisible();
  await expect(dialog.getByTestId("cloning-product-create")).toBeVisible();

  await dialog.getByTestId("cloning-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
  const productFacts = await facts(page);
  expect(productFacts.length).toBe(`${golden.length} bp`);
  expect(productFacts.topology).toBe("circular");
  expect(productFacts.history).toBe("1");
  await openSequenceView(page);
  expect(await renderedSequence(page)).toBe(golden.product);
  // The source carries one whole-plasmid feature; a rotation must not drop it
  // or move its full-span location.
  const productFeatures = await featureTable(page);
  expect(productFeatures.names).toEqual(sourceFeatures.names);
  expect(productFeatures.locations).toEqual(sourceFeatures.locations);

  await openView(page, "History");
  const label = page.getByTestId("history-label").filter({ hasText: /insert/iu });
  await expect(label).toHaveCount(1);
  await expect(label).toContainText(insert.name);
  await page.getByTestId("history-event").first().click();
  await expect(page.getByTestId("inspector-history-parameters")).toContainText("EcoRI");
  await expect(page.getByTestId("inspector-history-parameters")).toContainText("BamHI");

  await selectTab(page, 0);
  expect(await facts(page)).toEqual(sourceFacts);
});

test("creates a reverse-oriented vector product with orientation provenance and History", async () => {
  const { page, goldens } = shell();
  const golden = goldens.insertOne;
  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  const insert = await createFragmentDocument(page, golden.insert, 2);
  await selectTab(page, 0);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await selectCloningStep(dialog, "Vector");
  const orientation = dialog.getByTestId("cloning-vector-orientation");
  await orientation.getByRole("radio", { name: /Reverse complement/ }).check();
  await expect(orientation.getByRole("radio", { name: /Reverse complement/ })).toBeChecked();
  const firstCut = dialog.getByTestId("cloning-vector-first-cut");
  const secondCut = dialog.getByTestId("cloning-vector-second-cut");
  const pickCut = async (select: Locator): Promise<void> => {
    const value = await select.locator("option").nth(1).getAttribute("value");
    if (value === null || value === "") throw new Error("no cut option for reverse vector");
    await select.selectOption(value);
  };
  await pickCut(firstCut);
  await pickCut(secondCut);
  await selectCloningStep(dialog, "Fragment");
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 0, insert.name);
  const insertOrientation = dialog.getByRole("radiogroup", { name: "Insert 1 orientation" });
  await insertOrientation.getByRole("radio", { name: /Forward/ }).check();
  if ((await dialog.getByTestId("cloning-readiness").getAttribute("data-state")) !== "ready") {
    await insertOrientation.getByRole("radio", { name: /Reverse complement/ }).check();
  }
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "ready");
  await selectCloningStep(dialog, "Product");
  await expect(dialog.getByTestId("cloning-product-create")).toBeEnabled();
  await dialog.getByTestId("cloning-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
  const productFacts = await facts(page);
  expect(productFacts.length).toBe(`${golden.length} bp`);
  expect(productFacts.history).toBe("1");
  await openView(page, "History");
  const label = page.getByTestId("history-label").filter({ hasText: /insert/iu });
  await expect(label).toHaveCount(1);
  await expect(label).toContainText("SYNPUC19CV (reverse)");
  await page.getByTestId("history-event").first().click();
  const parameters = page.getByTestId("inspector-history-parameters");
  await expect(parameters).toContainText("sourceOrientation");
  await expect(parameters).toContainText('"-"');
});

test("inserts two fragments in the declared order and refuses an incompatible junction by name", async () => {
  const { page, commands, goldens } = shell();
  const golden = goldens.insertTwo;
  console.log(
    "G06-insert-two",
    JSON.stringify({
      command: commands.insert,
      backbone: describe(golden.backbone),
      first: describe(golden.first),
      second: describe(golden.second),
      productLength: golden.length,
      junctions: golden.junctions,
      refusal: goldens.insertTwoRefusal.refusal,
    }),
  );
  expect(commands.insert, "Actions ▸ Insert Fragment… must be an available command").toEqual(
    AVAILABLE,
  );

  await chooseEnzymes(page, ["MboI"]);
  const first = await createFragmentDocument(page, golden.first, 2);
  await selectTab(page, 0);
  const second = await createFragmentDocument(page, golden.second, 3);
  await selectTab(page, 0);
  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  const small = await createFragmentDocument(page, goldens.destroySite.removed, 4);
  await chooseEnzymes(page, ["MboI"]);
  await selectTab(page, 0);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await selectCloningVectorCuts(dialog, golden.vectorCuts);
  await selectCloningStep(dialog, "Fragment");
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 0, first.name);
  await selectWorkspaceView(dialog, "cloning-fragment-workspace", "Sequence");
  const twoFragmentSequence = dialog.getByTestId("cloning-fragment-workspace-canvas");
  const twoFragmentTitle = dialog.getByTestId("cloning-fragment-workspace-title");
  await expect(twoFragmentSequence).toBeVisible();
  await expect(twoFragmentSequence).toHaveAttribute(
    "data-workspace-length",
    String(golden.first.length),
  );
  await expect(twoFragmentTitle).toContainText(first.name);
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 1, second.name);
  await expect(twoFragmentSequence).toHaveAttribute(
    "data-workspace-length",
    String(golden.second.length),
  );
  await expect(twoFragmentTitle).toContainText(second.name);
  await expect(dialog.getByTestId("cloning-insert-order")).toHaveText(["1", "2"]);
  await expect(dialog.getByTestId("cloning-product-length")).toHaveText(`${fmt(golden.length)} bp`);
  await expect(dialog.getByTestId("cloning-product-topology")).toHaveText("circular");
  await expect(dialog.getByTestId("cloning-product-junctions")).toContainText(
    fmt(golden.junctions[1] ?? 0),
  );
  // The ready two-insert product carries the same shared OVE workspace.
  await selectCloningStep(dialog, "Product");
  const twoProductCanvas = dialog.getByTestId("cloning-product-workspace-canvas");
  await expect(twoProductCanvas).toBeVisible();
  await expect(twoProductCanvas).toHaveAttribute("data-marker-count", "3");
  await dialog.getByTestId("cloning-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(5);
  await openSequenceView(page);
  expect(await renderedSequence(page)).toBe(golden.product);

  const twoInsertLabel = `Insert ${first.name} + ${second.name} into SYNPUC19CV`;
  await openView(page, "History");
  await expect(page.getByTestId("history-event-count")).toContainText("1 recorded event");
  const labels = (await page.getByTestId("history-label").allTextContents()).map((label) =>
    label.trim(),
  );
  expect(labels).toEqual([twoInsertLabel]);
  const insertEvent = page.getByTestId("history-event").filter({ hasText: twoInsertLabel });
  await expect(insertEvent).toHaveCount(1);
  await insertEvent.click();
  const historyParameters = page.getByTestId("inspector-history-parameters");
  await expect(historyParameters).toContainText('"operation": "insert-restriction-fragment"');
  await expect(historyParameters).toContainText('"sourceDocumentName": "SYNPUC19CV"');
  await expect(historyParameters).toContainText('"MboI"');
  await expect(historyParameters).toContainText(`"documentName": "${first.name}"`);
  await expect(historyParameters).toContainText(`"documentName": "${second.name}"`);
  await expect(historyParameters).toContainText(`"productLength": ${String(golden.length)}`);

  // A second reaction with the same vector and the 21 bp fragment second is
  // refused at Junction 1, with both ends and the junction named.
  await selectTab(page, 0);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const refused = page.getByTestId("cloning-dialog");
  await expect(refused).toBeVisible();
  await selectCloningVectorCuts(refused, golden.vectorCuts);
  await selectCloningStep(refused, "Fragment");
  await refused.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(refused, 0, first.name);
  await refused.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(refused, 1, small.name);
  await expect(refused.getByTestId("cloning-refusal")).toContainText(
    goldens.insertTwoRefusal.refusal.code,
  );
  await expect(refused.getByTestId("cloning-refusal")).toContainText(
    goldens.insertTwoRefusal.refusal.message,
  );
  // The refused analysis publishes no payload, so the Product step has no
  // review map and the concise refusal status carries the state instead.
  await selectCloningStep(refused, "Product");
  await expect(refused.getByTestId("cloning-product-workspace-canvas")).toHaveCount(0);
  await selectWorkspaceView(refused, "cloning-product-workspace", "Sequence");
  await expect(refused.getByTestId("cloning-product-workspace-empty")).toBeVisible();
  await expect(refused.getByTestId("cloning-product-workspace-empty")).toContainText(
    "The product preview appears once the plan is ready",
  );
  await expect(refused.getByTestId("cloning-product-workspace-canvas")).toHaveCount(0);
  await expect(refused.getByTestId("cloning-product-create")).toBeDisabled();
  await expect(page.getByTestId("document-tab")).toHaveCount(5);
});

test("ligates two linear fragments end to end and refuses a non-compatible junction", async () => {
  const { page, commands, goldens } = shell();
  const golden = goldens.linearLigation;
  console.log(
    "G06-linear-ligation",
    JSON.stringify({
      command: commands.linear,
      first: describe(golden.first),
      second: describe(golden.second),
      productLength: golden.product.length,
      junctions: golden.junctions,
      refusal: goldens.linearRefusal.refusal,
    }),
  );
  expect(commands.linear, "Actions ▸ Linear Ligation… must be an available command").toEqual(
    AVAILABLE,
  );

  await chooseEnzymes(page, ["MboI"]);
  const first = await createFragmentDocument(page, golden.first, 2);
  await selectTab(page, 0);
  const second = await createFragmentDocument(page, golden.second, 3);
  await selectTab(page, 0);
  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  const small = await createFragmentDocument(page, goldens.destroySite.removed, 4);
  await selectTab(page, 0);
  await chooseMenuItem(page, "Actions", /^Linear Ligation…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Linear Ligation", level: 2 })).toBeVisible();
  // CU12b: linear ligation uses the shared four-cell workspace but keeps its
  // plain tabless shell, so no Vector step is fabricated.
  await expect(dialog.getByRole("tablist")).toHaveCount(0);
  await expect(dialog.getByTestId("cloning-quad-linear")).toBeVisible();
  await expect(dialog.locator("[data-quadrant]")).toHaveCount(4);
  // The blocked empty state offers Add fragment; activating it adds the first
  // row and focuses that row's document selector.
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "pending");
  const addFragment = dialog.getByTestId("cloning-add-fragment");
  await expect(addFragment).toHaveText("Add fragment");
  await addFragment.click();
  await expect(dialog.getByTestId("cloning-insert-row")).toHaveCount(1);
  await expect(dialog.getByTestId("cloning-insert-document")).toBeFocused();
  await chooseInsertDocument(dialog, 0, first.name);
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 1, second.name);
  await expect(dialog.getByTestId("cloning-insert-ends").nth(0)).toContainText(
    `${fmt(golden.first.length)} bp · forward · ${describe(golden.first).leftEnd} → ${describe(golden.first).rightEnd}`,
  );
  await expect(dialog.getByTestId("cloning-insert-ends").nth(1)).toContainText(
    `${fmt(golden.second.length)} bp · forward · ${describe(golden.second).leftEnd} → ${describe(golden.second).rightEnd}`,
  );
  await expect(dialog.getByTestId("cloning-product-length")).toHaveText(
    `${fmt(golden.product.length)} bp`,
  );
  await expect(dialog.getByTestId("cloning-product-topology")).toHaveText("linear");
  await expect(dialog.getByTestId("cloning-junction-overview")).toContainText(
    `Junction 1 at ${fmt((golden.junctions[0] ?? 0) + 1)}`,
  );
  // The ready linear product previews the exact create payload through OVE and
  // reports its two real free ends; the shared schematic also labels both ends.
  await expect(dialog.getByTestId("cloning-product-preview-canvas")).toBeVisible();
  await expect(dialog.getByTestId("cloning-product-preview-canvas")).toHaveAttribute(
    "data-preview-topology",
    "linear",
  );
  await expect(dialog.getByTestId("cloning-product-preview-canvas")).toHaveAttribute(
    "data-free-ends",
    "2",
  );
  await expect(dialog.getByTestId("cloning-product-preview-canvas")).toHaveAttribute(
    "data-marker-count",
    "1",
  );
  await expect(dialog.getByTestId("cloning-free-end-5prime")).toHaveText("5′ free end · base 1");
  await expect(dialog.getByTestId("cloning-free-end-3prime")).toContainText("3′ free end · base");
  await expectCloningWorkspaceGeometry(page, dialog, "cloning-quad-linear");
  await dialog.getByTestId("cloning-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(5);
  await openSequenceView(page);
  expect(await renderedSequence(page)).toBe(golden.product);
  await openView(page, "History");
  await expect(page.getByTestId("history-label").filter({ hasText: /ligat/iu })).toHaveCount(1);

  await selectTab(page, 0);
  await chooseMenuItem(page, "Actions", /^Linear Ligation…/u);
  const refused = page.getByTestId("cloning-dialog");
  await refused.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(refused, 0, first.name);
  await refused.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(refused, 1, small.name);
  await expect(refused.getByTestId("cloning-refusal")).toContainText(
    goldens.linearRefusal.refusal.code,
  );
  await expect(refused.getByTestId("cloning-refusal")).toContainText(
    goldens.linearRefusal.refusal.message,
  );
  await expect(refused.getByTestId("cloning-product-create")).toBeDisabled();
  await expect(refused.getByTestId("cloning-product-preview-frame")).toHaveCount(0);
  await refused.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(refused).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(5);
});

test("opens Insert Fragment from the advertised Ctrl+Alt+I shortcut", async () => {
  // The Actions entry advertises Ctrl+Alt+I. A displayed shortcut with no key
  // branch is a lie, so the shell consumes the chord and opens the same wizard.
  const { page, sourceFacts } = shell();

  await page.keyboard.press("Control+Alt+i");
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Insert Fragment", level: 2 })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await facts(page)).toEqual(sourceFacts);
});

async function expectInsideSchematic(page: Page, dialog: Locator, element: Locator): Promise<void> {
  const cell = dialog.getByTestId("cloning-quad-vector-schematic");
  const cellBox = await cell.boundingBox();
  const elementBox = await element.boundingBox();
  expect(cellBox, "the Vector schematic cell must render").not.toBeNull();
  expect(elementBox, "the pending reaction composition must render").not.toBeNull();
  if (cellBox === null || elementBox === null) return;
  expect(await cell.evaluate((node) => node.scrollTop)).toBe(0);
  expect(elementBox.x).toBeGreaterThanOrEqual(cellBox.x - 1);
  expect(elementBox.y).toBeGreaterThanOrEqual(cellBox.y - 1);
  expect(elementBox.x + elementBox.width).toBeLessThanOrEqual(cellBox.x + cellBox.width + 1);
  expect(elementBox.y + elementBox.height).toBeLessThanOrEqual(cellBox.y + cellBox.height + 1);
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  expect(elementBox.y + elementBox.height).toBeLessThanOrEqual(viewport.height + 1);
  expect(elementBox.x + elementBox.width).toBeLessThanOrEqual(viewport.width + 1);
}

async function openAnnotationIndex(
  dialog: Locator,
  testId: string,
  expected: readonly string[],
): Promise<void> {
  const index = dialog.getByTestId(testId);
  await expect(index).toBeVisible();
  await index.locator("summary").click();
  await expect(index).toHaveAttribute("open", "");
  const names = (await dialog.getByTestId(`${testId}-item`).allInnerTexts()).map((text) =>
    text.trim(),
  );
  expect(names).toHaveLength(expected.length);
  expect(names).toEqual(expect.arrayContaining([...expected]));
}

interface PaintedMapLabel {
  readonly text: string;
  readonly title: string;
}

async function paintedMapLabels(canvas: Locator): Promise<readonly PaintedMapLabel[]> {
  return canvas.locator(".veLabelText").evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden";
      if (!visible) return [];
      return [
        {
          text: (node.textContent ?? "").replace(/\s+/gu, " ").trim(),
          title: (node.getAttribute("data-title") ?? "").replace(/\s+/gu, " ").trim(),
        },
      ];
    }),
  );
}

async function expectCircularMapFeatureLabels(
  canvas: Locator,
  expected: readonly string[],
  context: string,
): Promise<void> {
  expect(
    await canvas.locator(".veCircularViewInternalLabelText").count(),
    `${context} uses outer labels with titles rather than clamped inside text`,
  ).toBe(0);
  await expect
    .poll(async () => (await paintedMapLabels(canvas)).length, {
      message: `${context} paints labels`,
    })
    .toBeGreaterThan(0);
  const labels = await paintedMapLabels(canvas);
  for (const name of expected) {
    expect(
      labels.some((label) => label.title.includes(name)),
      `${context} paints ${name} with a truthful title: ${JSON.stringify(labels)}`,
    ).toBe(true);
  }
}

async function expectPendingVectorReaction(
  page: Page,
  dialog: Locator,
  options: { readonly resolved: boolean },
): Promise<void> {
  await expect(dialog.getByTestId("cloning-reaction-overview")).toHaveAttribute(
    "data-state",
    "pending",
  );
  const pendingReaction = dialog.getByTestId("cloning-pending-reaction");
  await expect(pendingReaction).toBeVisible();
  await expect(pendingReaction).toHaveAttribute("data-state", "pending");
  await expect(dialog.getByTestId("cloning-pending-product")).toContainText("Product: pending");
  await expect(dialog.getByTestId("cloning-schematic-product")).toHaveCount(0);
  await expect(dialog.getByTestId("cloning-product-length")).toHaveCount(0);
  await expect(dialog.getByTestId("cloning-product-preview-canvas")).toHaveCount(0);
  if (options.resolved) {
    await expect(dialog.getByTestId("cloning-pending-part-vector")).toContainText(
      "annotated_preservation",
    );
    const endsText = (await dialog.getByTestId("cloning-pending-ends-vector").innerText()).trim();
    expect(endsText).toMatch(
      /^Prepared ends: (?:blunt|(?:5'|3') [ACGT]+) → (?:blunt|(?:5'|3') [ACGT]+)$/u,
    );
    expect(endsText).not.toContain("HpyCH4V");
  } else {
    await expect(dialog.getByTestId("cloning-pending-part-vector")).toContainText("Not opened yet");
    await expect(dialog.getByTestId("cloning-pending-ends-vector")).toHaveCount(0);
    await expect(dialog.getByTestId("cloning-pending-part-insert-none")).toContainText(
      "Not selected yet",
    );
  }
  await expectInsideSchematic(page, dialog, pendingReaction);
  const geometry = await dialog.evaluate((root) => {
    const reaction = root.querySelector('[data-testid="cloning-pending-reaction"]');
    if (reaction === null) return null;
    const centerOf = (node: Element | null): number | null => {
      if (node === null) return null;
      const box = node.getBoundingClientRect();
      return box.height <= 0 ? null : box.top + box.height / 2;
    };
    const shapeCenter = (part: Element): number | null => {
      const shape = part.querySelector(
        "svg.reaction-schematic__shape, .cloning-pending-placeholder, .reaction-schematic__figure",
      );
      return centerOf(shape);
    };
    const parts = [
      ...reaction.querySelectorAll(
        '[data-testid="cloning-pending-part-vector"], [data-testid="cloning-pending-part-insert-none"]',
      ),
    ];
    const product = reaction.querySelector('[data-testid="cloning-pending-product"]');
    const shapes = [...parts.map(shapeCenter), ...(product === null ? [] : [shapeCenter(product)])];
    const operators = [
      ...reaction.querySelectorAll(
        ":scope > .reaction-schematic__plus, :scope > .reaction-schematic__arrow",
      ),
    ].map(centerOf);
    const labelTop = (part: Element): number | null => {
      const label = part.querySelector(
        ".reaction-schematic__source-name, .reaction-schematic__product-name",
      );
      return label === null ? null : label.getBoundingClientRect().top;
    };
    const labelTops = [...parts.map(labelTop), ...(product === null ? [] : [labelTop(product)])];
    return { shapes, operators, labelTops };
  });
  expect(geometry, "the pending reaction geometry measures").not.toBeNull();
  const centers = [...(geometry?.shapes ?? []), ...(geometry?.operators ?? [])].filter(
    (value): value is number => value !== null,
  );
  expect(centers.length, "the pending shapes and operators render").toBeGreaterThanOrEqual(4);
  expect(
    Math.max(...centers) - Math.min(...centers),
    `the pending shapes and operators share one horizontal axis: ${JSON.stringify(centers)}`,
  ).toBeLessThanOrEqual(1);
  const labelTops = (geometry?.labelTops ?? []).filter((value): value is number => value !== null);
  expect(labelTops.length, "the pending labels render").toBeGreaterThanOrEqual(3);
  expect(
    Math.max(...labelTops) - Math.min(...labelTops),
    `the pending labels start on one row: ${JSON.stringify(labelTops)}`,
  ).toBeLessThanOrEqual(1);
  // The planned product silhouette contains the ordered declared contributions
  // with the same occurrence colours as the source shapes, and the unresolved
  // slot stays visibly dashed rather than claimed as a product segment.
  const product = pendingReaction.locator(".reaction-schematic__figure");
  await expect(product).toHaveAttribute("data-placement", "equal");
  // A pending product never claims published placement or coordinates.
  await expect(product.locator("[data-start], [data-end]")).toHaveCount(0);
  const contributionText = await dialog
    .getByTestId("cloning-pending-product-contributions")
    .textContent();
  expect(contributionText).not.toMatch(/product\s+\d/u);
  const segments = product.locator(".reaction-schematic__product-segment");
  await expect(segments).toHaveCount(2);
  await expect(segments.first()).toHaveClass(/reaction-schematic__occ--0/u);
  await expect(segments.nth(1)).toHaveClass(/reaction-schematic__occ--1/u);
  if (options.resolved) {
    await expect(product.locator(".reaction-schematic__product-segment--unresolved")).toHaveCount(
      1,
    );
  } else {
    await expect(product.locator(".reaction-schematic__product-segment--unresolved")).toHaveCount(
      2,
    );
  }
  await expectPendingOccurrenceColours(dialog);
}

/** Each declared source slot and its planned product segment share one colour. */
async function expectPendingOccurrenceColours(dialog: Locator): Promise<void> {
  const occurrenceColors = await dialog.evaluate((root) => {
    const reaction = root.querySelector('[data-testid="cloning-pending-reaction"]');
    if (reaction === null) return null;
    const sourceColor = (part: Element): string | null => {
      const placeholder = part.querySelector(".cloning-pending-placeholder");
      if (placeholder !== null) return getComputedStyle(placeholder).borderTopColor;
      const shape = part.querySelector(".reaction-schematic__shape");
      return shape === null ? null : getComputedStyle(shape).color;
    };
    return {
      sources: [...reaction.querySelectorAll(".reaction-schematic__source")].map(sourceColor),
      segments: [...reaction.querySelectorAll(".reaction-schematic__product-segment")].map(
        (segment) => getComputedStyle(segment).stroke,
      ),
    };
  });
  if (occurrenceColors === null) {
    expect(occurrenceColors, "the pending occurrence colours measure").not.toBeNull();
    return;
  }
  expect(occurrenceColors.sources).toHaveLength(2);
  expect(occurrenceColors.segments).toHaveLength(2);
  expect(occurrenceColors.sources[0], "the vector placeholder matches its segment").toBe(
    occurrenceColors.segments[0],
  );
  expect(occurrenceColors.sources[1], "the insert placeholder matches its segment").toBe(
    occurrenceColors.segments[1],
  );
  expect(occurrenceColors.sources[0], "distinct occurrences keep distinct colours").not.toBe(
    occurrenceColors.sources[1],
  );
}

async function openAnnotatedVector(page: Page, app: ElectronApplication): Promise<Locator> {
  await openThroughSeam(page, app, ANNOTATED_VECTOR_FIXTURE, 2);
  const vectorTab = page.getByTestId("document-tab").filter({ hasText: "annotated_preservation" });
  await vectorTab.click();
  await expect(vectorTab).toHaveAttribute("aria-selected", "true");
  return vectorTab;
}

async function prepareAnnotatedInsert(
  page: Page,
  app: ElectronApplication,
  workspace: Workspace,
): Promise<string> {
  const vectorTab = await openAnnotatedVector(page, app);
  await openThroughSeam(page, app, ANNOTATED_INSERT_FIXTURE, 3);
  const insertDna = path.join(workspace.root, "annotated_linear.dna");
  await saveAs(page, app, insertDna);
  await page.keyboard.press("Control+w");
  await expect(page.getByTestId("document-tab")).toHaveCount(2);
  await openThroughSeam(page, app, insertDna, 3);
  const fragmentName = (await page.getByTestId("document-tab").last().innerText()).trim();
  expect(fragmentName).toContain("annotated_linear");
  await vectorTab.click();
  await expect(vectorTab).toHaveAttribute("aria-selected", "true");
  return fragmentName;
}

async function openInsertFragmentWithHpyCH4V(page: Page): Promise<Locator> {
  await chooseEnzymes(page, ["HpyCH4V"]);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function checkVectorCuts(dialog: Locator): Promise<void> {
  await dialog.getByTestId("cloning-vector-first-cut").selectOption({ label: "HpyCH4V (97)" });
  await dialog.getByTestId("cloning-vector-second-cut").selectOption({ label: "HpyCH4V (148)" });
}

test("shows the pending Vector reaction composition and resolved ends", async () => {
  const { page, app } = shell();
  await openAnnotatedVector(page, app);
  const dialog = await openInsertFragmentWithHpyCH4V(page);

  // The blocked Vector state offers the direct corrective action for the
  // missing cuts; activating it focuses the existing first-cut control.
  const chooseCuts = dialog.getByTestId("cloning-choose-vector-cuts");
  await expect(chooseCuts).toBeVisible();
  await expect(chooseCuts).toHaveText("Choose vector cuts");
  await chooseCuts.click();
  await expect(dialog.getByTestId("cloning-vector-first-cut")).toBeFocused();

  await expectPendingVectorReaction(page, dialog, { resolved: false });
  await checkVectorCuts(dialog);
  await expectPendingVectorReaction(page, dialog, { resolved: true });

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(2);
});

test("blocked Vector and Fragment remedies focus the control each names", async () => {
  const { page, app, workspace } = shell();
  const fragmentName = await prepareAnnotatedInsert(page, app, workspace);
  const dialog = await openInsertFragmentWithHpyCH4V(page);
  await checkVectorCuts(dialog);

  // With vector cuts ready and no insert row, Choose fragment moves to the
  // Fragment step and adds the row.
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "pending");
  const chooseFragment = dialog.getByTestId("cloning-choose-fragment");
  await expect(chooseFragment).toHaveText("Choose fragment");
  await chooseFragment.click();
  await expect(dialog.getByRole("tab", { name: "Fragment", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByTestId("cloning-insert-row")).toHaveCount(1);

  // The new row has no document yet: Choose insert document returns from the
  // Vector step and focuses its select.
  await expect(dialog.getByTestId("cloning-choose-insert-document")).toHaveText(
    "Choose insert document",
  );
  await selectCloningStep(dialog, "Vector");
  await dialog.getByTestId("cloning-choose-insert-document").click();
  await expect(dialog.getByRole("tab", { name: "Fragment", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByTestId("cloning-insert-document")).toBeFocused();

  await chooseInsertDocument(dialog, 0, fragmentName);
  // Selecting one cut leaves the pair incomplete: Choose insert cuts returns
  // to the Fragment step and focuses the first-cut control.
  await dialog.getByTestId("cloning-insert-first-cut").selectOption({ label: "HpyCH4V (97)" });
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "pending");
  const chooseCuts = dialog.getByTestId("cloning-choose-insert-cuts");
  await expect(chooseCuts).toHaveText("Choose insert cuts");
  await selectCloningStep(dialog, "Vector");
  await dialog.getByTestId("cloning-choose-insert-cuts").click();
  await expect(dialog.getByRole("tab", { name: "Fragment", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByTestId("cloning-insert-first-cut")).toBeFocused();

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("exposes full existing annotation names in the Vector and Product views", async () => {
  const { page, app, workspace } = shell();
  const fragmentName = await prepareAnnotatedInsert(page, app, workspace);
  const dialog = await openInsertFragmentWithHpyCH4V(page);
  await openAnnotationIndex(dialog, "cloning-vector-annotations", ANNOTATED_VECTOR_FEATURES);
  await checkVectorCuts(dialog);
  await expectCircularMapFeatureLabels(
    dialog.getByTestId("cloning-source-workspace-canvas"),
    ANNOTATED_VECTOR_FEATURES,
    "the vector source map",
  );

  await selectCloningStep(dialog, "Fragment");
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 0, fragmentName);
  await expect(dialog.getByTestId("cloning-insert-ends")).toContainText("blunt → blunt");
  // The Fragment step shares the ordered reaction composition rather than the
  // old compact bar-and-marker graph.
  await expect(dialog.getByTestId("cloning-schematic")).toHaveAttribute(
    "data-composition",
    "reaction",
  );
  await expect(dialog.getByTestId("cloning-schematic-reaction")).toBeVisible();
  await expect(dialog.getByTestId("cloning-schematic-product")).toBeVisible();
  await expectReactionOverviewFitsQuadrant(dialog);

  await selectCloningStep(dialog, "Product");
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "ready");
  await expect(dialog.getByTestId("cloning-product-length")).toHaveText("429 bp");
  await openAnnotationIndex(dialog, "cloning-product-annotations", ANNOTATED_PRODUCT_FEATURES);
  await expect(dialog.getByTestId("cloning-product-workspace-canvas")).toBeVisible();
  await expectCircularMapFeatureLabels(
    dialog.getByTestId("cloning-product-workspace-canvas"),
    ANNOTATED_PRODUCT_FEATURES,
    "the ready product map",
  );

  await selectCloningStep(dialog, "Vector");
  await expect(dialog.getByTestId("cloning-schematic")).toHaveAttribute(
    "data-composition",
    "reaction",
  );
  await expect(dialog.getByTestId("cloning-schematic-product")).toBeVisible();
  await expect(dialog.getByTestId("cloning-pending-reaction")).toHaveCount(0);
  await expectReactionOverviewFitsQuadrant(dialog, "cloning-quad-vector-schematic");

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
});

test("inserts a selected HpyCH4V fragment from an annotated source with its cut ends", async () => {
  const { page, app, workspace } = shell();
  const fragmentName = await prepareAnnotatedInsert(page, app, workspace);
  const dialog = await openInsertFragmentWithHpyCH4V(page);
  await checkVectorCuts(dialog);

  await selectCloningStep(dialog, "Fragment");
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 0, fragmentName);

  // The whole source remains the default and its original blunt insertion is
  // still published before any cut is chosen.
  await expect(dialog.getByTestId("cloning-insert-fragment-summary")).toContainText(
    "whole source · 240 bp",
  );
  await expect(dialog.getByTestId("cloning-insert-ends")).toContainText(
    "240 bp · forward · blunt → blunt",
  );

  // The source's own HpyCH4V digest offers both cuts and the one two-cut
  // fragment of this linear source. The controls fit the narrow Fragment
  // config column without a horizontal scrollbar.
  const controls = dialog.getByTestId("cloning-insert-cut-controls");
  await expect(controls).toBeVisible();
  const fragmentConfig = dialog.getByTestId("cloning-quad-fragment-config");
  await expect
    .poll(() => fragmentConfig.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  const firstCut = dialog.getByTestId("cloning-insert-first-cut");
  const secondCut = dialog.getByTestId("cloning-insert-second-cut");
  await expect(firstCut).toBeVisible();
  await expect(secondCut).toBeVisible();
  await expect(dialog.getByTestId("cloning-insert-fragment")).toBeVisible();
  await expect
    .poll(() => fragmentConfig.evaluate((node) => node.scrollHeight - node.clientHeight))
    .toBeLessThanOrEqual(1);
  expect(await fragmentConfig.evaluate((node) => node.scrollTop)).toBe(0);
  const controlsBox = await controls.boundingBox();
  const configBox = await fragmentConfig.boundingBox();
  expect(controlsBox, "the cut controls must render").not.toBeNull();
  expect(configBox, "the Fragment config cell must render").not.toBeNull();
  if (controlsBox !== null && configBox !== null) {
    expect(controlsBox.x).toBeGreaterThanOrEqual(configBox.x - 1);
    expect(controlsBox.x + controlsBox.width).toBeLessThanOrEqual(
      configBox.x + configBox.width + 1,
    );
  }

  await firstCut.selectOption({ label: "HpyCH4V (97)" });
  await expect(dialog.getByTestId("cloning-insert-fragment-summary")).toContainText(
    "Choose the second cut",
  );
  await secondCut.selectOption({ label: "HpyCH4V (148)" });
  await expect(dialog.getByTestId("cloning-insert-fragment")).toHaveValue("HpyCH4V:96>HpyCH4V:147");
  await expect(dialog.getByTestId("cloning-insert-fragment-summary")).toContainText(
    "Prepared fragment: 51 bp",
  );
  await expect(dialog.getByTestId("cloning-insert-fragment-summary")).toContainText(
    "blunt → blunt",
  );
  await expect(dialog.getByTestId("cloning-insert-ends")).toContainText(
    "51 bp · forward · blunt → blunt",
  );

  // The product is derived independently from the two source digests; the
  // selected insert is the science's 96..147 fragment, not a typed span.
  const annotated = fixtureResidues(ANNOTATED_INSERT_FIXTURE);
  const hpy = enzymeNamed("HpyCH4V");
  const vectorDigest = runCloningDigest({ enzymes: [hpy] }, [dna(annotated, "circular")]);
  const insertDigest = runCloningDigest({ enzymes: [hpy] }, [dna(annotated, "linear")]);
  const removed = vectorDigest.fragments.find(
    (fragment) => fragment.start === 96 && fragment.end === 147,
  );
  const insertFragment = insertDigest.fragments.find(
    (fragment) => fragment.start === 96 && fragment.end === 147,
  );
  if (removed === undefined || insertFragment === undefined) {
    throw new Error("the HpyCH4V digests must publish the 96-147 fragment");
  }
  const kept = circularRest(vectorDigest.fragments, removed);
  const keptFirst = kept[0];
  const keptLast = kept[kept.length - 1];
  if (keptFirst === undefined || keptLast === undefined) {
    throw new Error("the vector digest must keep a backbone");
  }
  const expected = mustLigate(
    [
      {
        residues: kept.map((fragment) => fragment.residues).join(""),
        leftEnd: keptFirst.leftEnd,
        rightEnd: keptLast.rightEnd,
      },
      insertFragment,
    ],
    true,
  );

  await selectCloningStep(dialog, "Product");
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "ready");
  await expect(dialog.getByTestId("cloning-product-length")).toHaveText(
    `${fmt(expected.length)} bp`,
  );
  await expect(dialog.getByTestId("cloning-product-topology")).toHaveText("circular");
  await expect(dialog.getByTestId("cloning-product-summary")).toContainText("5 features kept");
  await expect(dialog.getByTestId("cloning-product-workspace-canvas")).toBeVisible();

  // VF06D: the blunt-end product publishes physical blunt ends only.
  await dialog.getByTestId("cloning-junction-select-0").click();
  const bluntDetail = dialog.getByTestId("cloning-junction-detail");
  await expect(bluntDetail).toHaveAttribute("data-junction-view", "product-sequence");
  await dialog.getByTestId("cloning-junction-view-join-evidence").click();
  await expect(bluntDetail).toHaveAttribute("data-junction-view", "join-evidence");
  const bluntEvidence = dialog.getByTestId("cloning-junction-join-evidence");
  await expect(bluntEvidence).toHaveAttribute("data-evidence-kind", "physical-ends");
  await expect(bluntEvidence).toHaveAttribute("data-compatible", "true");
  await expect(dialog.getByTestId("cloning-junction-join-evidence-chemistry")).toHaveText(
    "Blunt ends",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-overhang")).toHaveText(
    "Overhang length: none (blunt ends)",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-left-end")).toContainText(
    "annotated_preservation",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-left-end")).toContainText(
    "join left side · part right end",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-right-end")).toContainText(
    "annotated_linear",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-right-end")).toContainText(
    "join right side · part left end",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-left-sequence")).toHaveText(
    "Blunt end · no overhang",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-side-right-sequence")).toHaveText(
    "Blunt end · no overhang",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-pair")).toContainText(
    "Both prepared ends are blunt",
  );
  await expect(dialog.getByTestId("cloning-junction-join-evidence-origin")).toHaveText(
    "Physical ends from prepared fragments",
  );
  const bluntEvidenceText = await bluntEvidence.innerText();
  expect(bluntEvidenceText).not.toMatch(/homology|shared|Tm|°C|HpyCH4V/u);
  await dialog.getByTestId("cloning-junction-back").click();
  await expect(bluntDetail).toHaveCount(0);

  await dialog.getByTestId("cloning-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(4);
  const productFacts = await facts(page);
  expect(productFacts.length).toBe(`${expected.length} bp`);
  expect(productFacts.topology).toBe("circular");
  expect(productFacts.history).toBe("1");
  await openSequenceView(page);
  expect(await renderedSequence(page)).toBe(expected.product);

  const productFeatures = await featureTable(page);
  expect(productFeatures.names).toHaveLength(5);
  expect(productFeatures.names).toEqual(
    expect.arrayContaining([...ANNOTATED_VECTOR_FEATURES, "rev promoter"]),
  );
  expect(productFeatures.names).not.toContain("test CDS");
  expect(productFeatures.names).not.toContain("misc marker");

  await openView(page, "History");
  const label = page.getByTestId("history-label").filter({ hasText: /insert/iu });
  await expect(label).toHaveCount(1);
  await expect(label).toContainText(fragmentName);
  await expect(label).toContainText("HpyCH4V (97) → HpyCH4V (148)");
  await page.getByTestId("history-event").first().click();
  await expect(page.getByTestId("inspector-history-parameters")).toContainText("fragment");
  await expect(page.getByTestId("inspector-history-parameters")).toContainText("96");
});

test("reports an invalid source cut pair honestly and clears a stale fragment selection", async () => {
  const { page, app, workspace } = shell();
  await openThroughSeam(page, app, ANNOTATED_INSERT_FIXTURE, 2);
  const insertDna = path.join(workspace.root, "annotated_linear.dna");
  await saveAs(page, app, insertDna);
  await page.keyboard.press("Control+w");
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
  await openThroughSeam(page, app, insertDna, 2);
  const fragmentName = (await page.getByTestId("document-tab").last().innerText()).trim();
  expect(fragmentName).toContain("annotated_linear");
  await page.getByTestId("document-tab").first().click();
  await expect(page.getByTestId("document-tab").first()).toHaveAttribute("aria-selected", "true");

  await chooseEnzymes(page, ["HpyCH4V"]);
  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  await selectCloningStep(dialog, "Fragment");
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocument(dialog, 0, fragmentName);
  const firstCut = dialog.getByTestId("cloning-insert-first-cut");
  const secondCut = dialog.getByTestId("cloning-insert-second-cut");
  await firstCut.selectOption({ label: "HpyCH4V (148)" });
  await secondCut.selectOption({ label: "HpyCH4V (97)" });
  const summary = dialog.getByTestId("cloning-insert-fragment-summary");
  await expect(summary).toContainText("do not bound one current source fragment");
  await expect(summary).not.toContainText("Choose the second cut");
  const reset = dialog.getByTestId("cloning-insert-use-whole-source");
  await expect(reset).toBeVisible();
  await reset.click();
  await expect(summary).toContainText("whole source · 240 bp");

  await firstCut.selectOption({ label: "HpyCH4V (97)" });
  await secondCut.selectOption({ label: "HpyCH4V (148)" });
  await expect(summary).toContainText("Prepared fragment: 51 bp");

  // Changing the session enzymes while a source cut pair is selected leaves
  // the row stale. The source offers no cut fragment for EcoRI+BamHI, so the
  // dialog must still offer a way back to the whole source instead of hiding
  // the stale selection behind the hint.
  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  await expect(dialog.getByTestId("cloning-insert-cut-hint")).toContainText(
    "whole source is inserted",
  );
  await expect(dialog.getByTestId("cloning-insert-use-whole-source")).toBeVisible();
  await selectCloningStep(dialog, "Vector");
  await selectCloningVectorCuts(dialog, shell().goldens.destroySite.vectorCuts);
  await expect(dialog.getByTestId("cloning-vector-first-cut")).toHaveValue(/.+/u);
  await expect(dialog.getByTestId("cloning-vector-second-cut")).toHaveValue(/.+/u);
  await expect(dialog.getByTestId("cloning-guidance")).toContainText(
    "One of insert 1's selected source cuts is no longer in the digest",
  );
  await selectCloningStep(dialog, "Fragment");
  await expect(dialog.getByTestId("cloning-insert-ends")).toHaveCount(0);
  await dialog.getByTestId("cloning-insert-use-whole-source").click();
  await expect(dialog.getByTestId("cloning-insert-use-whole-source")).toHaveCount(0);
  await expect(dialog.getByTestId("cloning-insert-ends")).toContainText(
    "240 bp · forward · blunt → blunt",
  );
});

test("keeps the digest-to-document 21 bp pUC19 fragment green", async () => {
  // Guard, not a reproduction: the existing digest dialog already creates the
  // 21 bp EcoRI/BamHI fragment. The G06 wizard must not regress it.
  const { page, sourceFacts, sourceSequence, goldens } = shell();
  const golden = goldens.digestGuard;

  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  await openView(page, "Enzymes");
  const siteRows = page.getByTestId("enzymes-table").getByTestId("enzymes-table-row");
  await expect(siteRows).toHaveCount(2);

  await createFragmentDocument(page, golden.fragment, 2);
  const createdFacts = await facts(page);
  expect(createdFacts.length).toBe(`${golden.fragment.length} bp`);
  expect(createdFacts.topology).toBe("linear");
  expect(createdFacts.revision).toBe("0");
  expect(createdFacts.history).toBe("2");
  expect(createdFacts.dirty).toBe("unsaved changes");
  await openSequenceView(page);
  expect(await renderedSequence(page)).toBe(golden.fragment.residues);

  // The fragment document records the digest provenance request as one v2
  // Event after the lazy Initial root. Its raw cut boundaries and product
  // facts come from the digest row, while the source is a recorded logical
  // source only: no input contribution mapping is invented for a fragment.
  await openView(page, "History");
  await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
  const labels = (await page.getByTestId("history-label").allTextContents()).map((label) =>
    label.trim(),
  );
  expect(labels).toEqual(["Initial", "Digest EcoRI+BamHI fragment 1 (397–417)"]);
  const digestEvent = page
    .getByTestId("history-event")
    .filter({ hasText: "Digest EcoRI+BamHI fragment 1 (397–417)" });
  await expect(digestEvent).toHaveCount(1);
  await digestEvent.click();
  const historyParameters = page.getByTestId("inspector-history-parameters");
  await expect(historyParameters).toContainText('"operation": "cloning-digest"');
  await expect(historyParameters).toContainText('"sourceDocumentName": "SYNPUC19CV"');
  await expect(historyParameters).toContainText('"EcoRI"');
  await expect(historyParameters).toContainText('"BamHI"');
  await expect(historyParameters).toContainText('"start": 396');
  await expect(historyParameters).toContainText('"end": 417');
  await expect(historyParameters).toContainText('"length": 21');
  await expect(historyParameters).toContainText('"wrap": false');
  await expect(page.getByTestId("inspector-history-inputs")).toContainText(
    "SYNPUC19CV · source (recorded source)",
  );
  await expect(page.getByTestId("inspector-history-source")).toHaveCount(1);

  // Editing and undoing the product operate on the created History graph and
  // never rewrite the digest source.
  await openSequenceView(page);
  await clickSequenceResidue(page);
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await facts(page)).length).toBe("20 bp");
  const edited = await facts(page);
  expect(edited.revision).toBe("1");
  expect(edited.history).toBe("3");
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await facts(page)).length).toBe("21 bp");
  const undone = await facts(page);
  expect(undone.revision).toBe("2");
  expect(undone.history).toBe("4");
  expect(await renderedSequence(page)).toBe(golden.fragment.residues);

  await selectTab(page, 0);
  expect(await facts(page)).toEqual(sourceFacts);
  await openSequenceView(page);
  expect(await renderedSequence(page)).toBe(sourceSequence);
});
