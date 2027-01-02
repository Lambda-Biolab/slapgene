/**
 * R8d accessibility sweep, extended by R8k, R8l, R8n, R8p, R8q, R8r and R8s.
 *
 * Drives the real Electron renderer and runs axe-core against the whole
 * document at every named surface: the empty shell, each view, each menu
 * dropdown, the Info panel sections, both split orientations, the multifile map
 * and every dialog. It then exercises the structural behaviours axe cannot
 * prove: keyboard reachability and visible focus on every focusable control,
 * menu `aria-expanded`/`aria-haspopup`, table grid semantics, dialog focus
 * trapping with `Escape` return, and reduced-motion.
 *
 * The suite runs at the minimum window floor (960x640) and at the large size
 * (1600x1000). Under a smaller Xvfb screen the large request is clamped by the
 * display; the recorded actual size is reported so the run is never claimed as
 * larger than it was.
 *
 * Rule set: every axe 4.14 rule tagged `wcag2a`, `wcag2aa`, `wcag21a`,
 * `wcag21aa`, `wcag22a`, `wcag22aa` or `best-practice`. No rule is disabled and
 * no scope is narrowed: each run targets `document`. The gate is zero
 * `critical` or `serious` violations; `moderate`/`minor` counts are recorded in
 * `docs/rewrite/accessibility.md` as observations.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

const APP_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const AXE_SOURCE = readFileSync(path.join(REPO_ROOT, "node_modules/axe-core/axe.min.js"), "utf8");
const ARTIFACT_DIR =
  process.env.SLAPGENE_ARTIFACTS_DIR ??
  path.resolve(REPO_ROOT, ".opencode/work/rewrite-r2/r8d-artifacts");
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/history_annotated.dna",
);
const GENBANK_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
/** The generated synthetic ABIF trace fixture used by the R6e trace spec. */
const TRACE_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/science/fixtures/traces/synthetic-ab1.ab1",
);
/** The committed pUC19 reference the R6f contig spec aligns reads to. */
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
/** The R8q linear 240 bp fixture the DNA-ends spec trims and extends. */
const LINEAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_linear.gb",
);
/** The R8q circular EMBL whose joined features wrap the origin. */
const WRAP_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/joined_features.embl",
);

/** The 9-base hairpin the R6h RNA-fold spec folds. */
const HAIRPIN = "GGGAAACCC";
/** The R7d guide document: five forward and one reverse SpCas9 guide. */
const GUIDE_RESIDUES =
  "GACGATCGATCGTAGCTAGC" +
  "TGG" +
  "AATTCGATCGATCGA" +
  "CCA" +
  "TTGCACTGATCGTAGCTAGG" +
  "AAAAAAAAAA" +
  "TTTTGCGCGCGCGCGCGCGC" +
  "TGG" +
  "ATATATATATATAATAAATA" +
  "TGG" +
  "GCTAGCTAGCTA";
/** Alternating A/C: no `NGG` on either strand, so no SpCas9 guide exists. */
const NO_PAM_RESIDUES = "AC".repeat(100);
/** The R5h `gc-balanced-300-bp` template for the R7e primer-design dialog. */
const PRIMER_TEMPLATE =
  "GGTAATCCAGCACAATTCGCGTGTGCTGTTAAATCGTACGACCCGCACCCATTTACACGCCCCTTAGAACTTTGAGCTATCGGAGTCAGTCGCGCCCGTTTAGATGGAAGAGTGTTGGGGACCTGACTGCTGAACAGTCGTTTGATAGACGCTTGGTTCGTACCCCAAGGGTTGTATACTTACCGGAAAAGTGACGTTACTCGCCAGGTGTTTCTTCGCGCCGACTATCAGCTGAGGTGAAATCCGGCGATAAATAACTAAACCGCGGCGTGATAATGGTCCCGCGATGAAATGTGGTAG";
/**
 * A GC-free 120 bp template. Every edge candidate misses the legacy 40–60 % GC
 * window, so both directions take the Tm-nearest fallback and the dialog must
 * show its best-effort warning.
 */
const PRIMER_BEST_EFFORT_TEMPLATE = "AT".repeat(60);
/** Ten bases: below the operation's 18-base minimum, so it must refuse by name. */
const PRIMER_TOO_SHORT_TEMPLATE = "ACGTACGTAC";
/** The 300 bp template's first 21 bases: one exact top-strand site at 1–21. */
const MANUAL_UNIQUE_PRIMER = "GGTAATCCAGCACAATTCGCG";
/** A 20-mer kept above the dialog's 18-base annealed policy. */
const MANUAL_TWO_SITE_PRIMER = "GGCATCCAGTTACGTAGCTA";
/**
 * The 300 bp primer template with its last 50 bases replaced by two copies of
 * MANUAL_TWO_SITE_PRIMER around a spacer. The first 21 bases are untouched, so
 * MANUAL_UNIQUE_PRIMER still binds once at 1–21, and the repeated 20-mer gives
 * exactly two sites at the 1-based spans 251–270 and 281–300.
 */
const PRIMER_MANAGEMENT_TEMPLATE =
  `${PRIMER_TEMPLATE.slice(0, 250)}` +
  `${MANUAL_TWO_SITE_PRIMER}TTTTTTTTTT${MANUAL_TWO_SITE_PRIMER}`;
/** The colour field's accepted value in the primer dialogs (normalised lower case). */
const PRIMER_COLOUR = "#3366cc";
/** Leading and trailing bases whose stored quality the low-quality copy zeroes. */
const LOW_QUALITY_END = 100;
/** Confidence byte the rewritten copies store where they are not zeroed. */
const CONFIDENT_QUALITY = 40;
/** Confident bases the refused copy keeps; below the 20-base alignment minimum. */
const TOO_SHORT_CONFIDENT_BASES = 10;

/** The documented pUC19 M13 pair the PCR spec amplifies to 103 bp. */
const PUC19_AMPLIFY_FORWARD = "GTAAAACGACGGCCAGT";
const PUC19_AMPLIFY_REVERSE = "CAGGAAACAGCTATGAC";
const PUC19_M13_PRODUCT =
  "GTAAAACGACGGCCAGTGAATTCGAGCTCGGTACCCGGGGATCCTCTAGAGTCGACCTGCAGGCATGCAAGCTTGGCGTAATCATGGTCATAGCTGTTTCCTG";
/** Twenty thymines: no exact site on pUC19, so the pair cannot anneal. */
const NON_ANNEALING_PRIMER = "T".repeat(20);
/**
 * The assembly spec's fragments: a shared 20 bp terminal overlap at both
 * junctions, so the only circular product is 44 + 46 - 40 = 50 bp.
 */
const ASSEMBLY_FRAGMENT_A = "GGGGAAAACCCCTTTTGGGG" + "CTAG" + "ACGTACGTACGTACGTACGT";
const ASSEMBLY_FRAGMENT_B = "ACGTACGTACGTACGTACGT" + "TCAAGG" + "GGGGAAAACCCCTTTTGGGG";
/** The alignment spec's known pair: one substitution and two deleted bases. */
const ALIGN_PAIR_A = "ATGGCGATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG";
const ALIGN_PAIR_B = "ATGGCGATTGTAATGGGCCGCAGAAAGGGTCCGATAG";
/** A protein sequence pasted into a DNA pair, refused by the input schema. */
const ALIGN_PROTEIN = "MKTAYIAKQRQISFVKSHFSRQLEERLGLIEVQ";
/** The R5o ORF probe: one 81-aa ORF, one 2-aa ORF, no reverse ORF. */
const ORF_RESIDUES = `${"ATG"}${"GCT".repeat(80)}TAA${"ATGAAATAA"}`;
/** Two crystallographic ambiguity codes, so the mass model is Unavailable. */
const AMBIGUITY_RESIDUES = "ACGTNNACGT";

/** axe rules that are genuinely not applicable; intentionally empty. */
const DISABLED_RULES: Readonly<Record<string, { readonly enabled: false }>> = {};

const AXE_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22a",
  "wcag22aa",
  "best-practice",
] as const;

const MENU_LABELS = [
  "File",
  "Edit",
  "View",
  "Enzymes",
  "Features",
  "Primers",
  "Actions",
  "Tools",
  "Window",
  "Help",
] as const;

const VIEW_LABELS = ["Map", "Sequence", "Enzymes", "Features", "Primers", "History"] as const;

interface AxeViolation {
  readonly id: string;
  readonly impact: string | null;
  readonly help: string;
  readonly nodes: ReadonlyArray<{
    readonly target: readonly string[];
    readonly failureSummary?: string;
    readonly any: ReadonlyArray<{ readonly data?: unknown }>;
  }>;
}

interface SurfaceRecord {
  readonly surface: string;
  readonly width: number;
  readonly height: number;
  readonly critical: number;
  readonly serious: number;
  readonly moderate: number;
  readonly minor: number;
  readonly rules: Readonly<Record<string, number>>;
}

interface Size {
  readonly id: "minimum" | "large";
  readonly width: number;
  readonly height: number;
}

interface StructuralRecord {
  readonly size: string;
  readonly focusable: number;
  readonly menus: number;
  readonly grids: number;
  readonly dialogs: number;
}

const SIZES: readonly Size[] = [
  { id: "minimum", width: 960, height: 640 },
  { id: "large", width: 1600, height: 1000 },
];

declare global {
  interface Window {
    axe?: {
      run: (
        context?: unknown,
        options?: unknown,
      ) => Promise<{
        violations: AxeViolation[];
        incomplete: unknown[];
      }>;
    };
  }
}

test.describe.configure({ timeout: 240_000 });

function launchEnvironment(userDataDir: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = "r8d-a11y-e2e";
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

async function launchShell(userDataDir: string): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
}> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(userDataDir),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  await page.evaluate(AXE_SOURCE);
  return { app, page };
}

async function resize(
  app: ElectronApplication,
  page: Page,
  size: Size,
): Promise<{ readonly width: number; readonly height: number }> {
  await app.evaluate(({ BrowserWindow }, requested) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.setSize(requested.width, requested.height);
    window?.center();
  }, size);
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth))
    .toBeGreaterThanOrEqual(size.id === "minimum" ? size.width : 1200);
  return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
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

/** A temporary GenBank document, byte-for-byte the R7d spec's construction. */
function genbank(name: string, residues: string): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 12-NOV-2026`,
    "DEFINITION  R8l accessibility probe.",
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    R8l.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "COMMENT     Synthetic sequence; the dialog reads it, nothing writes it.",
    "FEATURES             Location/Qualifiers",
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

/**
 * Copy an ABIF and rewrite its stored `PCON2` confidence bytes, exactly as
 * `contig.spec.ts` does: every byte becomes `CONFIDENT_QUALITY` and the first
 * and last `lowQualityEnd` bytes are zeroed, so trimming leaves a different
 * span without changing a base call.
 */
function writeTraceQualityCopy(source: string, target: string, lowQualityEnd: number): void {
  const bytes = Buffer.from(readFileSync(source));
  const count = bytes.readUInt32BE(18);
  const directoryOffset = bytes.readUInt32BE(26);
  const stride = bytes.readUInt16BE(16);
  let patched = false;
  for (let index = 0; index < count; index += 1) {
    const entry = directoryOffset + index * stride;
    const name = bytes.toString("latin1", entry, entry + 4).replace(/\0+$/u, "");
    const number = bytes.readUInt32BE(entry + 4);
    if (name !== "PCON" || number !== 2) continue;
    const size = bytes.readUInt32BE(entry + 16);
    const start = size <= 4 ? entry + 20 : bytes.readUInt32BE(entry + 20);
    for (let offset = 0; offset < size; offset += 1) bytes[start + offset] = CONFIDENT_QUALITY;
    for (let offset = 0; offset < lowQualityEnd; offset += 1) {
      bytes[start + offset] = 0;
      bytes[start + size - 1 - offset] = 0;
    }
    patched = true;
  }
  if (!patched) throw new Error("the ABIF fixture has no PCON2 quality tag");
  writeFileSync(target, bytes);
}

/**
 * Copy an ABIF and zero every confidence byte except a ten-base island in the
 * middle, so the shared trim rule leaves fewer than the alignment minimum and
 * the contig view reports the read's own `trace.too-short-after-trim` failure.
 */
function writeTooShortTraceCopy(source: string, target: string): void {
  const bytes = Buffer.from(readFileSync(source));
  const count = bytes.readUInt32BE(18);
  const directoryOffset = bytes.readUInt32BE(26);
  const stride = bytes.readUInt16BE(16);
  let patched = false;
  for (let index = 0; index < count; index += 1) {
    const entry = directoryOffset + index * stride;
    const name = bytes.toString("latin1", entry, entry + 4).replace(/\0+$/u, "");
    const number = bytes.readUInt32BE(entry + 4);
    if (name !== "PCON" || number !== 2) continue;
    const size = bytes.readUInt32BE(entry + 16);
    const start = size <= 4 ? entry + 20 : bytes.readUInt32BE(entry + 20);
    for (let offset = 0; offset < size; offset += 1) bytes[start + offset] = 0;
    const middle = Math.floor(size / 2);
    for (let offset = 0; offset < TOO_SHORT_CONFIDENT_BASES; offset += 1) {
      bytes[start + middle + offset] = CONFIDENT_QUALITY;
    }
    patched = true;
  }
  if (!patched) throw new Error("the ABIF fixture has no PCON2 quality tag");
  writeFileSync(target, bytes);
}

/** Open one more document; opening it makes it the active document. */
async function openAdditionalDocument(
  page: Page,
  app: ElectronApplication,
  target: string,
  count: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(count);
}

/** Make an already-open document the addressed one, through its own tab. */
async function activateDocument(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).click();
  await expect(page.getByTestId("info-document-name")).toHaveText(name);
}

async function runAxe(page: Page): Promise<AxeViolation[]> {
  const result = await page.evaluate(
    async (options) => {
      if (window.axe === undefined) throw new Error("axe-core is not installed");
      return window.axe.run(document, options);
    },
    {
      runOnly: { type: "tag", values: [...AXE_TAGS] },
      rules: DISABLED_RULES,
      resultTypes: ["violations"],
    },
  );
  return result.violations;
}

async function record(
  page: Page,
  records: SurfaceRecord[],
  surface: string,
  size: { readonly width: number; readonly height: number },
): Promise<AxeViolation[]> {
  const violations = await runAxe(page);
  const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  const rules: Record<string, number> = {};
  for (const violation of violations) {
    const impact = violation.impact;
    if (
      impact === "critical" ||
      impact === "serious" ||
      impact === "moderate" ||
      impact === "minor"
    ) {
      counts[impact] += violation.nodes.length;
    }
    rules[`${violation.id}:${String(impact)}`] = violation.nodes.length;
  }
  records.push({
    surface,
    width: size.width,
    height: size.height,
    ...counts,
    rules,
  });
  const criticalOrSerious = violations.filter(
    (violation) => violation.impact === "critical" || violation.impact === "serious",
  );
  expect(
    criticalOrSerious.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      // The axe summary and its contrast data make a failure diagnosable
      // without a second run: target, ratio, expected and actual colours.
      nodes: violation.nodes.map((node) => ({
        target: node.target.join(" "),
        summary: node.failureSummary,
        contrast: node.any[0]?.data ?? null,
      })),
    })),
    `${surface}: no critical or serious axe violations`,
  ).toEqual([]);
  return violations;
}

async function openView(page: Page, view: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: view, exact: true })
    .click();
}

async function openMenu(page: Page, label: string): Promise<void> {
  await page.getByRole("menuitem", { name: label, exact: true }).click();
  await expect(page.getByRole("menu", { name: `${label} menu` })).toBeVisible();
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp | string): Promise<void> {
  await openMenu(page, menu);
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item })
    .click();
}

/**
 * The focus-ring colour of the theme the shell resolved, read from the token the
 * ring itself uses. The sweep runs under both themes now, so a hardcoded light
 * value would fail on a dark appearance.
 */
async function focusRingColour(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.color = "var(--og-color-focus)";
    probe.style.position = "absolute";
    probe.hidden = true;
    document.body.append(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  });
}

/** The outline actually painted on the focused control. */
async function focusedOutline(target: Locator): Promise<{
  readonly focusVisible: boolean;
  readonly outlineStyle: string;
  readonly outlineWidth: number;
  readonly outlineColor: string;
}> {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      focusVisible: element.matches(":focus-visible"),
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
      outlineColor: style.outlineColor,
    };
  });
}

/** Press Tab until `target` owns focus, starting from a clean focus position. */
async function tabTo(page: Page, target: Locator, description: string): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let step = 0; step < 400; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`Tab never reached ${description}`);
}

/** Keyboard reachability and a visible focus ring on every tab stop. */
async function assertKeyboardReachability(page: Page): Promise<number> {
  const expectedRing = await focusRingColour(page);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    for (const stale of document.querySelectorAll("[data-og-focus-probe]")) {
      stale.removeAttribute("data-og-focus-probe");
    }
  });

  const count = await page.evaluate(() => {
    const selector = "a[href], button, input, select, textarea, [tabindex]";
    const visible = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
      (element) => {
        if (element.tabIndex < 0) return false;
        if (element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true") {
          return false;
        }
        const style = getComputedStyle(element);
        return (
          style.visibility !== "hidden" &&
          style.display !== "none" &&
          element.getClientRects().length > 0
        );
      },
    );
    visible.forEach((element, index) => {
      element.setAttribute("data-og-focus-probe", String(index));
    });
    return visible.length;
  });
  expect(count).toBeGreaterThan(20);

  const visited = new Set<number>();
  let trap: number | null = null;
  for (let step = 0; step < count * 2 + 20; step += 1) {
    await page.keyboard.press("Tab");
    const active = await page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement)) return null;
      const marker = element.getAttribute("data-og-focus-probe");
      const style = getComputedStyle(element);
      return {
        marker: marker === null ? null : Number(marker),
        description: `${element.tagName.toLowerCase()}${
          element.getAttribute("data-testid") === null
            ? ""
            : `[data-testid=${element.getAttribute("data-testid") ?? ""}]`
        }${element.getAttribute("aria-label") === null ? "" : `[aria-label=${element.getAttribute("aria-label") ?? ""}]`}`,
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
        outlineColor: style.outlineColor,
      };
    });
    if (active === null) continue;
    if (active.outlineStyle !== "solid" || active.outlineWidth < 2) {
      throw new Error(`No visible focus ring on ${active.description}`);
    }
    expect(active.outlineColor, `focus ring colour on ${active.description}`).toBe(expectedRing);
    const marker = active.marker;
    if (marker === null) continue;
    if (visited.has(marker)) {
      if (visited.size < count) trap = marker;
      break;
    }
    visited.add(marker);
  }
  expect(trap, "Tab order must not cycle before every control is reachable").toBeNull();
  expect(visited.size, "every focusable control must be reachable by Tab").toBe(count);
  await page.evaluate(() => {
    for (const stale of document.querySelectorAll("[data-og-focus-probe]")) {
      stale.removeAttribute("data-og-focus-probe");
    }
  });
  return count;
}

/** The host-side shim must have applied to the pinned OVE DOM, and the OVE
 * chrome must be gone: the shell owns the menu bar, toolbar and status bar. */
async function assertOveRemediation(page: Page): Promise<void> {
  const state = await page.evaluate(() => {
    const editors = Array.from(document.querySelectorAll<HTMLElement>(".veEditor"));
    const clipboards = Array.from(document.querySelectorAll<HTMLInputElement>("input.clipboard"));
    const rowViews = Array.from(document.querySelectorAll<HTMLElement>(".veRowView"));
    const toolContainers = Array.from(
      document.querySelectorAll<HTMLElement>('[class*="ve-tool-container-"]'),
    );
    const chrome = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".ove-surface .veToolbar-outer, .ove-surface .veToolbar, .ove-surface .veStatusBar",
      ),
    );
    return {
      editors: editors.length,
      undecoratedEditors: editors.filter(
        (editor) =>
          editor.getAttribute("role") !== "group" ||
          (editor.getAttribute("aria-label") ?? "") === "",
      ).length,
      clipboards: clipboards.length,
      badClipboards: clipboards.filter(
        (clipboard) =>
          clipboard.getAttribute("aria-label") !== "Clipboard buffer" || clipboard.tabIndex !== -1,
      ).length,
      rowViews: rowViews.length,
      badRowViews: rowViews.filter(
        (rowView) =>
          rowView.getAttribute("aria-label") !== "Sequence rows" || rowView.tabIndex !== 0,
      ).length,
      hiddenTabStops: document.querySelectorAll('.ove-surface [aria-hidden="true"][tabindex]')
        .length,
      toolContainers: toolContainers.length,
      visibleChrome: chrome.filter(
        (element) =>
          getComputedStyle(element).display !== "none" && element.getClientRects().length > 0,
      ).length,
    };
  });
  expect(state.editors, "mounted OVE editors").toBeGreaterThan(0);
  expect(state.undecoratedEditors, "editor roots named as groups").toBe(0);
  expect(state.clipboards, "pinned clipboard buffers").toBeGreaterThan(0);
  expect(state.badClipboards, "clipboard buffers are named and out of the tab order").toBe(0);
  expect(state.rowViews, "pinned sequence row viewports").toBeGreaterThan(0);
  expect(state.badRowViews, "sequence rows are named and focusable").toBe(0);
  expect(state.hiddenTabStops, "aria-hidden elements are never tab stops").toBe(0);
  // The editor is mounted with an empty tool list, so the pinned command
  // containers are absent; the two wrappers may exist but must never paint.
  expect(state.toolContainers, "pinned toolbar command containers").toBe(0);
  expect(state.visibleChrome, "no visible OVE toolbar, rail or status bar").toBe(0);
}

/** The shell's toolbar is the only chrome, and its toggle publishes both states. */
async function assertOveToggleState(page: Page): Promise<void> {
  const toolbar = page.getByRole("toolbar", { name: "Document toolbar" });
  await expect(toolbar).toHaveCount(1);
  await expect(page.getByRole("toolbar")).toHaveCount(1);
  const info = toolbar.getByRole("button", { name: "Info" });
  const pressed = await info.getAttribute("aria-pressed");
  expect(pressed === "true" || pressed === "false").toBe(true);
  await info.click();
  await expect(info).toHaveAttribute("aria-pressed", pressed === "true" ? "false" : "true");
  await info.click();
  await expect(info).toHaveAttribute("aria-pressed", pressed ?? "true");
}

/** Menu triggers expose correct popup state and own a named dropdown. */
async function assertMenuSemantics(page: Page): Promise<void> {
  const menubar = page.getByRole("menubar", { name: "Application menu" });
  await expect(menubar.getByRole("menuitem")).toHaveCount(MENU_LABELS.length);
  for (const label of MENU_LABELS) {
    const trigger = page.getByRole("menuitem", { name: label, exact: true });
    await expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.focus();
    await trigger.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    const menu = page.getByRole("menu", { name: `${label} menu` });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toBeFocused();
  }
}

/** Every data grid exposes row/column counts and sortable header state. */
async function assertGridSemantics(page: Page): Promise<void> {
  for (const view of ["Features", "Primers", "History"] as const) {
    await openView(page, view);
    if (view === "History") {
      // This sweep opens a flat .dna fixture, which cannot carry the now-retired
      // History v1 schema. Its truthful state is the named no-graph surface, not
      // a fabricated event grid; project-backed v2 History has separate coverage.
      await expect(page.getByTestId("history-no-graph")).toBeVisible();
      await expect(page.getByRole("grid")).toHaveCount(0);
      continue;
    }
    const grid = page.getByRole("grid");
    await expect(grid).toBeVisible();
    const summary = await grid.evaluate((table) => {
      const headers = Array.from(table.querySelectorAll<HTMLElement>('th[role="columnheader"]'));
      const rows = Array.from(table.querySelectorAll<HTMLElement>('tr[role="row"]'));
      const bodyRows = rows.filter((row) => row.parentElement?.tagName.toLowerCase() === "tbody");
      const cells = Array.from(table.querySelectorAll<HTMLElement>('[role="gridcell"]'));
      return {
        rowCount: Number(table.getAttribute("aria-rowcount")),
        colCount: Number(table.getAttribute("aria-colcount")),
        headerCount: headers.length,
        bodyRowCount: bodyRows.length,
        headerIndexes: headers.map((cell) => cell.getAttribute("aria-colindex")),
        cellIndexes: cells.map((cell) => cell.getAttribute("aria-colindex")),
        headerRowIndex: rows[0]?.getAttribute("aria-rowindex") ?? null,
        bodyRowIndexes: bodyRows.map((row) => row.getAttribute("aria-rowindex")),
        sortable: headers.filter(
          (header) =>
            header.getAttribute("aria-sort") !== null &&
            header.getAttribute("aria-sort") !== undefined,
        ).length,
        sortValues: headers.map((header) => header.getAttribute("aria-sort")),
        focused: document.activeElement === table,
        tabIndex: table.tabIndex,
      };
    });
    expect(summary.colCount, `${view} column count`).toBe(summary.headerCount);
    expect(summary.rowCount, `${view} row count includes the header`).toBe(
      summary.bodyRowCount + 1,
    );
    expect(summary.headerCount).toBeGreaterThan(1);
    expect(summary.headerIndexes).toEqual(
      Array.from({ length: summary.headerCount }, (_value, index) => String(index + 1)),
    );
    expect(summary.cellIndexes.every((value) => value !== null)).toBe(true);
    expect(summary.headerRowIndex).toBe("1");
    expect(summary.bodyRowIndexes).toEqual(
      Array.from({ length: summary.bodyRowCount }, (_value, index) => String(index + 2)),
    );
    expect(summary.sortable).toBeGreaterThan(0);
    expect(summary.tabIndex).toBe(0);
    expect(summary.focused).toBe(false);

    const sortButton = grid.getByRole("button").first();
    if ((await sortButton.count()) > 0) {
      const header = sortButton.locator("xpath=ancestor::th[1]");
      await sortButton.click();
      await expect(header).toHaveAttribute("aria-sort", "ascending");
      await sortButton.click();
      await expect(header).toHaveAttribute("aria-sort", "descending");
    }
  }
}

/** Open one dialog from its real menu command and prove focus entered it. */
async function openDialog(
  page: Page,
  surface: string,
  menu: string,
  item: RegExp | string,
  submenuItem?: string,
): Promise<Locator> {
  await chooseMenuItem(page, menu, item);
  if (submenuItem !== undefined) {
    await page
      .getByRole("menu", { name: String(item) })
      .getByRole("menuitem", { name: submenuItem, exact: true })
      .click();
  }
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");

  const focusedInside = await dialog.evaluate((element) =>
    element.contains(document.activeElement),
  );
  expect(focusedInside, `${surface} moves focus inside`).toBe(true);
  return dialog;
}

/** Tab/Shift+Tab stay trapped, a backdrop click cannot escape the modal. */
async function assertDialogFocusTrap(page: Page, surface: string, dialog: Locator): Promise<void> {
  const controlCount = await dialog.evaluate(
    (element) =>
      element.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ).length,
  );
  expect(controlCount).toBeGreaterThan(0);
  for (let step = 0; step < controlCount + 2; step += 1) {
    await page.keyboard.press("Tab");
    expect(
      await dialog.evaluate((element) => element.contains(document.activeElement)),
      `${surface} Tab ${String(step)} stays inside`,
    ).toBe(true);
  }
  await page.keyboard.press("Shift+Tab");
  expect(
    await dialog.evaluate((element) => element.contains(document.activeElement)),
    `${surface} Shift+Tab stays inside`,
  ).toBe(true);

  // A backdrop click must not let focus escape or disable Escape. Without the
  // document-level guard the click focuses the body and Shift+Tab reaches the
  // chrome behind the modal.
  await page.mouse.click(4, 4);
  expect(
    await dialog.evaluate((element) => element.contains(document.activeElement)),
    `${surface} keeps focus after a backdrop click`,
  ).toBe(true);
  await page.keyboard.press("Shift+Tab");
  expect(
    await dialog.evaluate((element) => element.contains(document.activeElement)),
    `${surface} Shift+Tab after a backdrop click stays inside`,
  ).toBe(true);
}

/** Escape closes the dialog and returns focus to the menu trigger that opened it. */
async function closeDialogWithEscape(page: Page, menu: string): Promise<void> {
  await closeDialogWithEscapeTo(page, page.locator(`#menu-trigger-${menu.toLowerCase()}`));
}

/** Escape close with an explicit opener, for a command opened by shortcut. */
async function closeDialogWithEscapeTo(page: Page, opener: Locator): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
}

/** Open, trap, sweep and Escape-return one dialog. */
async function exerciseDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
  surface: string,
  menu: string,
  item: RegExp | string,
): Promise<void> {
  const dialog = await openDialog(page, surface, menu, item);
  await record(page, records, surface, size);
  await assertDialogFocusTrap(page, surface, dialog);
  await closeDialogWithEscape(page, menu);
}

/**
 * Agarose gel creation surface (G1). The old modal grew into a document tab, so
 * the dialog under the Tools command now chooses source documents and a name;
 * the lane editor, figure and band buttons are asserted by `gel.spec.ts`. This
 * sweep checks the creation dialog's labels, helper text, disabled submit state
 * and focus trap without leaving a tab behind for later surface counts.
 */
async function exerciseGelDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  const dialog = await openDialog(page, "dialog-gel", "Tools", /^Simulate Agarose Gel/);
  await expect(dialog.getByRole("textbox", { name: /File Name/u })).toBeVisible();
  await expect(dialog.getByTestId("gel-create-submit")).toBeDisabled();
  await record(page, records, "dialog-gel", size);

  // A populated state adds the chosen-sequence list and the enabled submit
  // that the empty state cannot show.
  await dialog.getByTestId("gel-create-choose").click();
  await dialog.getByTestId("gel-create-choose-open").click();
  await dialog.getByTestId("gel-create-open-document").first().click();
  await expect(dialog.getByTestId("gel-create-lane")).toHaveCount(1);
  await expect(dialog.getByTestId("gel-create-submit")).toBeEnabled();
  await record(page, records, "dialog-gel-sources", size);
  await assertDialogFocusTrap(page, "dialog-gel", dialog);

  // Create the gel and record the document tab surface, then close it so the
  // sweep's later tab counts are unchanged.
  await dialog.getByTestId("gel-create-submit").click();
  await expect(page.getByTestId("gel-view")).toBeVisible();
  const figure = page.getByTestId("gel-figure");
  await expect(figure).toHaveAttribute("role", "group");
  expect((await figure.getAttribute("aria-label")) ?? "").not.toBe("");
  await expect(page.locator('[data-testid="gel-lane-row"][data-kind="sample"]')).toHaveCount(1);
  await record(page, records, "view-gel", size);
  // Select the sample lane so the lane panel, PCR blocker and source preview
  // are part of the audited surface.
  await page.locator('[data-testid="gel-lane-row"][data-kind="sample"]').first().click();
  await expect(page.getByTestId("gel-lane-panel-title")).toHaveText("Lane 1:");
  await record(page, records, "view-gel-lane", size);
  // The selectable fragment rows are buttons and only appear on a configured
  // digest lane, so the figure surface must include them in the sweep.
  await page.getByTestId("gel-lane-mode").selectOption("digest");
  await page.getByTestId("gel-lane-enzyme-0").click();
  await page.getByTestId("gel-lane-enzyme-0").fill("EcoRI");
  await page.getByTestId("gel-lane-enzyme-0-option").filter({ hasText: "EcoRI" }).first().click();
  await expect(page.getByTestId("gel-fragment-row")).toHaveCount(1);
  await record(page, records, "view-gel-fragments", size);
  // The lane source list is the two new source surfaces: the recent files the
  // store knows and the ordinary picker row, both reachable from the field and
  // named by the group they belong to.
  await page.getByTestId("gel-lane-source-select").click();
  const recentRow = page
    .locator('[data-testid="gel-lane-source-select-option"][data-group="Recent DNA files"]')
    .first();
  await expect(recentRow).toBeVisible();
  expect((await recentRow.textContent()) ?? "").not.toBe("");
  await expect(
    page.locator('[data-testid="gel-lane-source-select-option"][data-value="browse"]'),
  ).toBeVisible();
  await record(page, records, "view-gel-lane-sources", size);
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-testid="gel-lane-source-select-option"]')).toHaveCount(0);
  await page.getByTestId("gel-close").click();
  await expect(page.getByTestId("gel-view")).toHaveCount(0);
  await page.getByTestId("document-tab").first().click();
}

/**
 * Sanger trace surface (R6e). The empty state is recorded, then the pinned ABIF
 * fixture loads through the documented dialog seam so the chromatogram, the
 * keyboard readout and the window controls are audited in their real state.
 */
async function exerciseTraceDialog(
  page: Page,
  app: ElectronApplication,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
  traceTarget: string,
): Promise<void> {
  const dialog = await openDialog(page, "dialog-trace", "Tools", /^Open Sanger Trace/);
  await expect(dialog.getByTestId("trace-empty-state")).toBeVisible();
  await record(page, records, "dialog-trace", size);

  await setNextOpenPath(app, traceTarget);
  await dialog.getByTestId("trace-import").click();
  const plot = dialog.getByTestId("chromatogram-plot");
  await expect(plot).toBeVisible();
  await expect(dialog.getByTestId("chromatogram-channel")).toHaveCount(4);
  // The import button is disabled while the read is in flight; axe can sample
  // the previous painted frame, so wait for the enabled repaint to settle.
  await expect(dialog.getByTestId("trace-import")).toBeEnabled();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );

  // The plot has a name and a description, and the live readout is that
  // description rather than an unassociated paragraph.
  await expect(plot).toHaveAttribute("role", "img");
  expect((await plot.getAttribute("aria-label")) ?? "").not.toBe("");
  const describedBy = (await plot.getAttribute("aria-describedby")) ?? "";
  expect(describedBy).not.toBe("");
  const readout = dialog.getByTestId("chromatogram-readout");
  await expect(readout).toHaveAttribute("id", describedBy);
  await expect(readout).toHaveAttribute("aria-live", "polite");

  // Base and quality marks are geometry inside the named image, not graphics of
  // their own with no name.
  const unlabelledMarks = await plot.evaluate(
    (element) =>
      Array.from(
        element.querySelectorAll<SVGElement>(
          '[data-testid="chromatogram-base"], [data-testid="chromatogram-quality"]',
        ),
      ).filter(
        (mark) =>
          mark.getAttribute("role") !== null ||
          mark.getAttribute("aria-label") !== null ||
          mark.getAttribute("tabindex") !== null,
      ).length,
  );
  expect(unlabelledMarks, "base and quality marks are not separate tab stops").toBe(0);

  // The keyboard reaches the readout and announces the stepped base.
  await plot.focus();
  const beforeKey = await readout.textContent();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => readout.textContent()).not.toBe(beforeKey);
  await expect(readout).toContainText("Base ");
  await record(page, records, "dialog-trace-loaded", size);

  // Window controls work from the keyboard alone.
  await expect(plot).toHaveAttribute("data-window-start", "0");
  await expect(plot).toHaveAttribute("data-window-span", "1000");
  const next = dialog.getByTestId("chromatogram-next");
  const previous = dialog.getByTestId("chromatogram-previous");
  await expect(previous).toBeDisabled();
  await next.focus();
  await page.keyboard.press("Enter");
  await expect(plot).toHaveAttribute("data-window-start", "1000");
  await expect(previous).toBeEnabled();
  await previous.focus();
  await page.keyboard.press("Space");
  await expect(plot).toHaveAttribute("data-window-start", "0");
  const span = dialog.getByRole("combobox", { name: "Samples per window" });
  await span.focus();
  await page.keyboard.press("ArrowDown");
  await expect(plot).toHaveAttribute("data-window-span", "2000");
  await page.keyboard.press("ArrowUp");
  await expect(plot).toHaveAttribute("data-window-span", "1000");
  await record(page, records, "dialog-trace-windowed", size);

  // Reference alignment is real science over the open documents. The committed
  // fixture carries only 0/1 confidence bytes, which the default 20 threshold
  // would trim to nothing, so this sweep turns trimming off to reach the
  // alignment surface; the trim control itself is already in the sweep.
  await dialog.getByTestId("chromatogram-trim").uncheck();
  await dialog.getByTestId("chromatogram-reference").selectOption({ index: 1 });
  await expect(dialog.getByTestId("chromatogram-alignment")).toBeVisible();
  await record(page, records, "dialog-trace-alignment", size);

  await assertDialogFocusTrap(page, "dialog-trace", dialog);
  await closeDialogWithEscape(page, "Tools");
}

/** About tab (R8j): heading/list structure and a reachable scroll region. */
async function exerciseAboutDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  const dialog = await openDialog(page, "dialog-about", "Help", /^About SlapGene$/);
  await expect(dialog.getByRole("heading", { name: "About SlapGene", level: 2 })).toBeVisible();
  await expect(dialog.getByRole("heading", { level: 3 }).first()).toBeVisible();
  await expect(dialog.getByRole("heading", { level: 4 })).toHaveCount(4);
  await expect(dialog.getByTestId("about-licence-text")).toContainText("Apache License");
  await record(page, records, "dialog-about", size);

  // The long licence text lives in the dialog's one scroll region; that region
  // must be keyboard reachable or the text cannot be read without a pointer.
  const content = dialog.locator("#about-content");
  await expect(content).toHaveAttribute("tabindex", "0");
  const aboutOverflows = await content.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  );
  if (aboutOverflows) {
    await content.focus();
    await content.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.keyboard.press("PageDown");
    await expect
      .poll(async () => content.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
  }

  await dialog.getByTestId("about-tab-attribution").click();
  await expect(dialog.getByTestId("about-tab-attribution")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByTestId("about-tab-about")).toHaveAttribute("aria-selected", "false");
  const basis = dialog.getByTestId("attribution-basis");
  await expect(basis.getByRole("listitem")).toHaveCount(4);
  await expect(dialog.getByTestId("attribution-oracles").getByRole("listitem")).toHaveCount(3);
  await record(page, records, "dialog-about-attribution", size);

  await assertDialogFocusTrap(page, "dialog-about", dialog);
  await closeDialogWithEscape(page, "Help");
}

/** Third-party licences tab (R8j): table structure and announced verdicts. */
async function exerciseLicencesDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  const dialog = await openDialog(page, "dialog-about-licences", "Help", /^Third-Party Licences/);
  await expect(dialog.getByTestId("about-tab-licences")).toHaveAttribute("aria-selected", "true");
  await record(page, records, "dialog-about-licences", size);

  const runtime = dialog.getByTestId("licences-runtime");
  await expect(runtime.locator("caption")).toHaveText("Electron and Chromium runtime obligations");
  await expect(runtime.getByRole("columnheader")).toHaveCount(4);
  const groups = dialog.locator('section[data-testid^="licence-group-"]');
  await expect(groups).toHaveCount(4);
  for (const group of await groups.all()) {
    await expect(group.getByRole("heading", { level: 3 })).toBeVisible();
  }

  // Verified build-time-only/not redistributed statuses are announced text,
  // not a colour or a hidden glyph.
  const decisions = dialog.locator('[data-testid="licence-row"][data-verdict="build-time-only"]');
  await expect(decisions.first()).toBeVisible();
  const decisionCount = await decisions.count();
  expect(decisionCount).toBeGreaterThan(0);
  const hiddenDecisions = await decisions.evaluateAll(
    (rows) =>
      rows.filter((row) => {
        const status = row.querySelector(".about-dialog__verdict");
        return (
          status === null ||
          status.textContent?.trim() === "" ||
          status.closest('[aria-hidden="true"]') !== null
        );
      }).length,
  );
  expect(hiddenDecisions, "build-time-only statuses are announced").toBe(0);

  // The generated list is the dialog's scroll region; keyboard users must be
  // able to reach its end without a pointer.
  const content = dialog.locator("#about-content");
  await expect(content).toHaveAttribute("tabindex", "0");
  const licencesOverflow = await content.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  );
  expect(licencesOverflow, "the generated licence list scrolls").toBe(true);
  await content.focus();
  await content.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.keyboard.press("End");
  await expect
    .poll(async () => content.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);

  await assertDialogFocusTrap(page, "dialog-about-licences", dialog);
  await closeDialogWithEscape(page, "Help");
}

/**
 * RNA fold (R6h): a 9-base fold and the >150-base refusal. Both are read-only
 * science results; the fold's SVG is a named image described by the arc
 * paragraph, its base/arc geometry is not a tab stop of its own, and the pair
 * table is captioned and headed.
 */
async function exerciseRnaFoldDialog(
  page: Page,
  app: ElectronApplication,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
  targets: { readonly hairpin: string; readonly long: string },
  startingTabs: number,
): Promise<number> {
  await openAdditionalDocument(page, app, targets.hairpin, startingTabs + 1);
  let dialog = await openDialog(page, "dialog-rna-fold", "Tools", /^Fold RNA Secondary Structure/);
  await expect(dialog.getByTestId("rna-fold-document")).toContainText("9 bases");
  await expect(dialog.getByTestId("rna-fold-dot-bracket")).toHaveText("(((...)))");
  await expect(dialog.getByTestId("rna-fold-energy")).toHaveText("-1.2 kcal/mol");
  await expect(dialog.getByTestId("rna-fold-arc")).toHaveCount(3);

  const figure = dialog.getByTestId("rna-fold-figure");
  await expect(figure).toHaveAttribute("role", "img");
  expect((await figure.getAttribute("aria-label")) ?? "").not.toBe("");
  const describedBy = (await figure.getAttribute("aria-describedby")) ?? "";
  expect(describedBy).not.toBe("");
  await expect(dialog.locator(`#${describedBy}`)).toContainText("Arc diagram");
  const unlabelledMarks = await figure.evaluate(
    (element) =>
      Array.from(
        element.querySelectorAll<SVGElement>(
          '[data-testid="rna-fold-base"], [data-testid="rna-fold-arc"]',
        ),
      ).filter(
        (mark) =>
          mark.getAttribute("role") !== null ||
          mark.getAttribute("aria-label") !== null ||
          mark.getAttribute("tabindex") !== null,
      ).length,
  );
  expect(unlabelledMarks, "fold geometry is not a separate tab stop").toBe(0);

  const pairs = dialog.getByTestId("rna-fold-pair-table");
  await expect(pairs.locator("caption")).toHaveText(
    "Base pairs, 1-based positions in the folded sequence",
  );
  await expect(pairs.getByRole("columnheader")).toHaveCount(5);
  await expect(pairs.getByRole("row")).toHaveCount(
    (await dialog.getByTestId("rna-fold-pair-row").count()) + 1,
  );
  const structure = dialog.getByTestId("rna-fold-dot-bracket-wrapper");
  await expect(structure).toHaveAttribute("role", "region");
  expect((await structure.getAttribute("aria-label")) ?? "").not.toBe("");
  await expect(structure).toHaveAttribute("tabindex", "0");
  await record(page, records, "dialog-rna-fold", size);
  await assertDialogFocusTrap(page, "dialog-rna-fold", dialog);
  await closeDialogWithEscape(page, "Tools");

  // No selection and 200 bases: the operation's refusal, with the hint naming
  // the limit. The folded figure and table do not exist in this state.
  await openAdditionalDocument(page, app, targets.long, startingTabs + 2);
  dialog = await openDialog(
    page,
    "dialog-rna-fold-refusal",
    "Tools",
    /^Fold RNA Secondary Structure/,
  );
  const error = dialog.getByTestId("rna-fold-error");
  await expect(error).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("rna-fold-error-code")).toHaveText(
    "science.rna-fold.sequence-too-long",
  );
  await expect(dialog.getByTestId("rna-fold-select-hint")).toContainText(
    "Select at most 150 bases",
  );
  await expect(dialog.getByTestId("rna-fold-figure")).toHaveCount(0);
  await expect(dialog.getByTestId("rna-fold-pair-table")).toHaveCount(0);
  await record(page, records, "dialog-rna-fold-refusal", size);
  await assertDialogFocusTrap(page, "dialog-rna-fold-refusal", dialog);
  await closeDialogWithEscape(page, "Tools");
  return startingTabs + 2;
}

/**
 * Contig view (R6f): the reference-only state, two aligned reads and a refused
 * read. The reads and flagged-column tables carry captions and column headers,
 * the coverage track is a named image described by the live readout, and the
 * readout is announced as the keyboard moves the cursor.
 */
async function exerciseContigDialog(
  page: Page,
  app: ElectronApplication,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
  targets: {
    readonly reference: string;
    readonly confidentTrace: string;
    readonly lowQualityTrace: string;
    readonly tooShortTrace: string;
  },
  startingTabs: number,
): Promise<number> {
  await openAdditionalDocument(page, app, targets.reference, startingTabs + 1);
  const dialog = await openDialog(page, "dialog-contig", "Tools", /^Contig View/);
  await expect(dialog.getByTestId("contig-reference")).toContainText("SYNPUC19CV");
  await expect(dialog.getByTestId("contig-empty-state")).toContainText(
    /reference-guided alignment only/i,
  );
  await record(page, records, "dialog-contig", size);

  await setNextOpenPath(app, targets.confidentTrace);
  await dialog.getByTestId("contig-import").click();
  await expect(dialog.getByTestId("contig-read")).toHaveCount(1);
  await setNextOpenPath(app, targets.lowQualityTrace);
  await dialog.getByTestId("contig-import").click();
  await expect(dialog.getByTestId("contig-read")).toHaveCount(2);
  await expect(dialog.getByTestId("contig-covered")).toContainText("Covered");

  const reads = dialog.getByTestId("contig-reads");
  await expect(reads.locator("caption")).toContainText(
    "Imported Sanger reads aligned to the reference",
  );
  await expect(reads.getByRole("columnheader")).toHaveCount(7);
  await expect(reads.getByRole("row")).toHaveCount(3);
  await expect(reads.locator('th[scope="row"]')).toHaveCount(2);

  const track = dialog.getByTestId("contig-track");
  await expect(track).toHaveAttribute("role", "img");
  expect((await track.getAttribute("aria-label")) ?? "").not.toBe("");
  await expect(track).toHaveAttribute("aria-describedby", "contig-readout");
  const readout = dialog.getByTestId("contig-readout");
  await expect(readout).toHaveAttribute("aria-live", "polite");
  await track.focus();
  const beforeKey = await readout.textContent();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => readout.textContent()).not.toBe(beforeKey);
  await expect(readout).toContainText("Position ");
  await record(page, records, "dialog-contig-loaded", size);

  // The refused read is a row of its own with the operation's code, not a
  // silent omission or an invented placement.
  await setNextOpenPath(app, targets.tooShortTrace);
  await dialog.getByTestId("contig-import").click();
  const failure = dialog.getByTestId("contig-read-failure");
  await expect(failure).toHaveCount(1);
  await expect(failure).toHaveAttribute("data-code", "trace.too-short-after-trim");
  await expect(failure).toContainText("trace.too-short-after-trim");
  const flagged = dialog.locator(".contig-disagreement-table");
  await expect(flagged.locator("caption")).toContainText(
    "Covered columns that disagree with the reference",
  );
  await expect(flagged.getByRole("columnheader")).toHaveCount(9);
  await record(page, records, "dialog-contig-failure", size);

  await assertDialogFocusTrap(page, "dialog-contig", dialog);
  await closeDialogWithEscape(page, "Tools");
  return startingTabs + 1;
}

/**
 * CRISPR guide design (R7d): the guide table with a forward and a reverse
 * guide, the selected row and cut announcement, the invalid-PAM refusal with
 * its error tied to the PAM field, and the no-PAM empty state.
 */
async function exerciseCrisprDialog(
  page: Page,
  app: ElectronApplication,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
  targets: { readonly guides: string; readonly noPam: string },
  startingTabs: number,
): Promise<number> {
  await openAdditionalDocument(page, app, targets.guides, startingTabs + 1);
  let dialog = await openDialog(page, "dialog-crispr", "Tools", /^CRISPR Guide Design/);
  const rows = dialog.getByTestId("crispr-row");
  await expect(rows).toHaveCount(6);
  const strands = await rows.evaluateAll((elements) =>
    Array.from(new Set(elements.map((row) => row.getAttribute("data-strand") ?? ""))),
  );
  expect(strands.sort(), "guides on both strands").toEqual(["+", "-"]);

  const table = dialog.getByTestId("crispr-table");
  await expect(table.locator("caption")).toContainText("Guides found in the scanned scope");
  await expect(table.getByRole("columnheader")).toHaveCount(13);
  const sorts = await table
    .locator("th[aria-sort]")
    .evaluateAll((headers) => headers.map((header) => header.getAttribute("aria-sort")));
  expect(sorts.length).toBeGreaterThan(0);
  expect(sorts).not.toContain(null);
  await record(page, records, "dialog-crispr", size);

  // Choosing a row writes the core selection and announces the selected spacer
  // and the cut convention in a live region, not only visually.
  await dialog
    .locator('[data-testid="crispr-row"][data-position="42"]')
    .getByTestId("crispr-select")
    .click();
  const selected = dialog.getByTestId("crispr-selected");
  await expect(selected).toHaveAttribute("role", "status");
  await expect(selected).toContainText("CCTAGCTACGATCAGTGCAA");
  await expect(dialog.getByTestId("crispr-cut")).toContainText("Cut after top-strand base 44");
  await record(page, records, "dialog-crispr-selected", size);

  // Invalid PAM: the operation's named diagnostic describes the PAM field only;
  // the guide length is untouched because the PAM is the offending parameter.
  const pam = dialog.getByTestId("crispr-pam");
  const length = dialog.getByTestId("crispr-guide-length");
  await pam.fill("NGGU");
  const error = dialog.getByTestId("crispr-error");
  await expect(error).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("crispr-error-code")).toHaveText("science.crispr.invalid-pam");
  await expect(pam).toHaveAttribute("aria-invalid", "true");
  await expect(pam).toHaveAttribute("aria-describedby", "crispr-error");
  await expect(length).toHaveAttribute("aria-invalid", "false");
  await expect(length).not.toHaveAttribute("aria-describedby", "crispr-error");
  await expect(dialog.getByTestId("crispr-table")).toHaveCount(0);
  await record(page, records, "dialog-crispr-invalid-pam", size);

  // A schema rejection names `$.parameters` only, so both parameter fields
  // describe the same named error rather than a locally guessed culprit.
  await pam.fill("NGG");
  await expect(rows).toHaveCount(6);
  await length.fill("0");
  await expect(dialog.getByTestId("crispr-error-code")).toHaveText("science.invalid-parameters");
  await expect(pam).toHaveAttribute("aria-invalid", "true");
  await expect(pam).toHaveAttribute("aria-describedby", "crispr-error");
  await expect(length).toHaveAttribute("aria-invalid", "true");
  await expect(length).toHaveAttribute("aria-describedby", "crispr-error");
  await length.fill("20");
  await expect(rows).toHaveCount(6);

  await assertDialogFocusTrap(page, "dialog-crispr", dialog);
  await closeDialogWithEscape(page, "Tools");

  await openAdditionalDocument(page, app, targets.noPam, startingTabs + 2);
  dialog = await openDialog(page, "dialog-crispr-empty", "Tools", /^CRISPR Guide Design/);
  await expect(dialog.getByTestId("crispr-empty")).toContainText("no NGG PAM site");
  await expect(dialog.getByTestId("crispr-table")).toHaveCount(0);
  await record(page, records, "dialog-crispr-empty", size);
  await assertDialogFocusTrap(page, "dialog-crispr-empty", dialog);
  await closeDialogWithEscape(page, "Tools");
  return startingTabs + 2;
}

/**
 * R7e/R8n: the PCR primer-design dialog in its designed-pair, best-effort and
 * too-short refusal states, opened from the real Tools command over temporary
 * GenBank documents. The sweep also asserts what axe cannot prove here: the
 * pair table's caption and header semantics, the limits list, copy names that
 * say which strand they copy, the warning and refusal live regions, and the
 * copy controls' target size (they rely on the WCAG 2.2 spacing exception, so
 * axe's `target-size` rule is the authority and the measured boxes are kept).
 */
async function exercisePrimerDesignDialog(
  page: Page,
  app: ElectronApplication,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
  targets: {
    readonly designed: string;
    readonly bestEffort: string;
    readonly tooShort: string;
  },
  startingTabs: number,
): Promise<number> {
  await openAdditionalDocument(page, app, targets.designed, startingTabs + 1);
  await chooseMenuItem(page, "Edit", "Select All");
  await expect(page.getByTestId("info-selection-length")).toHaveText(
    String(PRIMER_TEMPLATE.length),
  );

  let dialog = await openDialog(page, "dialog-primer-design", "Tools", /^Design PCR Primers/);
  await expect(dialog.getByTestId("primer-design-document")).toContainText("selection 1–300");
  await expect(dialog.getByTestId("primer-design-forward")).toHaveAttribute(
    "data-binding-start",
    "1",
  );
  await expect(dialog.getByTestId("primer-design-reverse")).toHaveAttribute(
    "data-binding-start",
    "280",
  );
  await expect(dialog.getByTestId("primer-design-forward-copy")).toBeVisible();
  await expect(dialog.getByTestId("primer-design-reverse-copy")).toBeVisible();
  await expect(dialog.getByTestId("primer-design-amplicon")).toContainText("Amplicon: 300 bp");
  await expect(dialog.getByTestId("primer-design-best-effort")).toHaveCount(0);

  // The pair is a real table: a caption, five column headers, one row header per
  // primer and exactly the header plus two body rows.
  const pairTable = dialog.getByTestId("primer-design-pair");
  await expect(pairTable.locator("caption")).toHaveText(
    "The designed pair. Binding coordinates are 1-based top-strand positions.",
  );
  await expect(pairTable.getByRole("columnheader")).toHaveCount(5);
  await expect(pairTable.getByRole("rowheader")).toHaveCount(2);
  await expect(pairTable.getByRole("row")).toHaveCount(3);

  // The model's limits are a real heading and list, not a run of paragraphs.
  const limits = dialog.getByTestId("primer-design-unavailable");
  await expect(limits.getByRole("heading", { name: "Model and limits", level: 3 })).toBeVisible();
  await expect(limits.getByRole("listitem")).toHaveCount(4);

  // The two identically labelled visual controls must not share an accessible
  // name: each says which primer it copies.
  await expect(dialog.getByTestId("primer-design-forward-copy")).toHaveAccessibleName(
    "Copy forward primer sequence",
  );
  await expect(dialog.getByTestId("primer-design-reverse-copy")).toHaveAccessibleName(
    "Copy reverse primer sequence",
  );

  const violations = await record(page, records, "dialog-primer-design", size);
  const targetSize = violations.filter((violation) => violation.id === "target-size");
  expect(
    targetSize.map((violation) => violation.nodes.map((node) => node.target.join(" "))).flat(),
    "the copy controls meet WCAG 2.2 target size (24px box or the 24px spacing exception)",
  ).toEqual([]);
  const copyBoxes = await dialog.evaluate((element) =>
    ["primer-design-forward-copy", "primer-design-reverse-copy"].map((testId) => {
      const control = element.querySelector(`[data-testid="${testId}"]`);
      if (control === null) throw new Error(`${testId} is missing`);
      const rect = control.getBoundingClientRect();
      return { testId, width: rect.width, height: rect.height };
    }),
  );
  for (const box of copyBoxes) {
    // 17.4px tall but 187px wide: the 24px circle centred on it clears every
    // other control, which is why axe reports no target-size node.
    expect(box.width, `${box.testId} is a wide pointer target`).toBeGreaterThanOrEqual(24);
  }

  // Copying announces which sequence was copied in a polite status region.
  await dialog.getByTestId("primer-design-forward-copy").click();
  const copyStatus = dialog.getByTestId("primer-design-copy-status");
  await expect(copyStatus).toHaveAttribute("role", "status");
  await expect(copyStatus).toContainText("Forward primer sequence copied");

  await assertDialogFocusTrap(page, "dialog-primer-design", dialog);
  await closeDialogWithEscape(page, "Tools");

  // Best effort: a GC-free template forces the Tm-nearest fallback, which must
  // be announced as an alert rather than only coloured.
  await openAdditionalDocument(page, app, targets.bestEffort, startingTabs + 2);
  await chooseMenuItem(page, "Edit", "Select All");
  await expect(page.getByTestId("info-selection-length")).toHaveText(
    String(PRIMER_BEST_EFFORT_TEMPLATE.length),
  );
  dialog = await openDialog(
    page,
    "dialog-primer-design-best-effort",
    "Tools",
    /^Design PCR Primers/,
  );
  const warning = dialog.getByTestId("primer-design-best-effort");
  await expect(warning).toBeVisible();
  await expect(warning).toHaveAttribute("role", "alert");
  await expect(warning).toContainText("Best effort.");
  await expect(warning).toContainText("nearest the 60 °C target");
  await expect(dialog.getByTestId("primer-design-amplicon")).toContainText(
    `Amplicon: ${String(PRIMER_BEST_EFFORT_TEMPLATE.length)} bp`,
  );
  await expect(dialog.getByTestId("primer-design-pair").locator("caption")).toBeVisible();
  await record(page, records, "dialog-primer-design-best-effort", size);
  await assertDialogFocusTrap(page, "dialog-primer-design-best-effort", dialog);
  await closeDialogWithEscape(page, "Tools");

  // Too short: no selection, a ten-base document, so the whole-document template
  // is refused by the operation's own diagnostic and no pair is invented.
  await openAdditionalDocument(page, app, targets.tooShort, startingTabs + 3);
  dialog = await openDialog(page, "dialog-primer-design-refusal", "Tools", /^Design PCR Primers/);
  const error = dialog.getByTestId("primer-design-error");
  await expect(error).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("primer-design-error-code")).toHaveText(
    "science.pcr-primer-design.template-too-short",
  );
  await expect(error).toContainText("below the minimum binding length of 18 bp");
  await expect(dialog.getByTestId("primer-design-document")).toContainText("whole document");
  await expect(dialog.getByTestId("primer-design-pair")).toHaveCount(0);
  await expect(dialog.getByTestId("primer-design-forward-copy")).toHaveCount(0);
  await record(page, records, "dialog-primer-design-refusal", size);
  await assertDialogFocusTrap(page, "dialog-primer-design-refusal", dialog);
  await closeDialogWithEscape(page, "Tools");
  return startingTabs + 3;
}

/**
 * R8p: the three manual-primer dialogs, opened from the real Primers menu over a
 * temporary copy of the 300 bp template the primer-management spec uses. Five
 * states are recorded: add with a unique binding site, add with several sites
 * (the site-choice list), edit an existing primer, the colour-only dialog and the
 * shared removal confirmation. The assertions axe cannot make cover label and
 * error association, the site-choice fieldset/table semantics and selected row,
 * the decorative colour swatch, and the target size of the small controls.
 *
 * The add submit creates the primer the edit, colour and removal states need;
 * no state confirms the removal, so the document keeps its primer at the end.
 */
async function exercisePrimerDialogs(
  page: Page,
  app: ElectronApplication,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
  target: string,
  startingTabs: number,
): Promise<number> {
  await openAdditionalDocument(page, app, target, startingTabs + 1);

  // State 1: add with a unique binding site.
  let dialog = await openDialog(page, "dialog-primer-edit-add", "Primers", /^Add Primer/);
  await expect(
    dialog.getByRole("heading", { level: 2, name: "Add Primer for PRIMERMGMT", exact: true }),
  ).toBeVisible();
  const nameInput = dialog.getByTestId("primer-identity-name");
  const colourInput = dialog.getByTestId("primer-identity-color");
  const sequenceInput = dialog.getByTestId("primer-sequence-input");
  const submit = dialog.getByTestId("primer-edit-submit");
  const error = dialog.getByTestId("primer-edit-error");
  const identityError = dialog.getByTestId("primer-identity-error");

  // Every field has a real label; the colour and sequence fields name their hint.
  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Colour", exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "Primer sequence (5′ → 3′, DNA)", exact: true }),
  ).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Description", exact: true })).toBeVisible();
  // The colour field carries no hint, so it must not name one; only its own
  // error can describe it.
  await expect(colourInput).not.toHaveAttribute("aria-describedby");
  await expect(sequenceInput).toHaveAttribute("aria-describedby", "primer-sequence-editor-hint");

  await nameInput.fill("Manual probe primer");
  await sequenceInput.fill(MANUAL_UNIQUE_PRIMER);
  await expect(dialog.getByTestId("primer-science-site-count")).toHaveText("1 exact site");
  await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
  await expect(dialog.getByTestId("primer-science-summary")).toContainText(
    "Binding site: 1..21 · top strand (+) · 21 bases annealed · 0 bases extension · Tm 58.4 °C",
  );
  await expect(colourInput).toHaveAttribute("aria-invalid", "false");

  // The binding preview is a sequence window rendered by the pinned OVE linear
  // view as one static image. It exposes a single accessible name (site span,
  // strand and window bounds) and adds no focusable node or pointer target.
  const previewCanvas = dialog.getByTestId("primer-hybridization-preview-canvas");
  await expect(previewCanvas).toHaveAttribute("role", "img");
  await expect(previewCanvas).toHaveAccessibleName(
    /^Primer binding preview: \d+ bp sequence window covering document bases \d+–\d+ of the 300 bp linear document\. Selected site \d+ of \d+\. Manual probe primer: 21 bases, 21 annealed, no extension; binds the top strand \(\+\) at document bases 1–21 \(window bases \d+–\d+\); Tm 58\.4 °C\.$/u,
  );
  await expect(dialog.getByTestId("primer-hybridization-preview-window")).toHaveAttribute(
    "data-window-start",
    "0",
  );
  await expect(
    dialog
      .locator(".primer-binding-preview__rows .veLabelText")
      .filter({ hasText: "Manual probe primer" })
      .first(),
  ).toHaveText("Manual probe primer");
  await expect(dialog.locator(".veCircularView")).toHaveCount(0);
  expect(await previewCanvas.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe(
    "none",
  );
  expect(
    await previewCanvas.evaluate(
      (element) =>
        element.querySelectorAll("a, button, input, select, textarea, [tabindex]").length,
    ),
    "the preview adds no focusable or interactive control to the dialog",
  ).toBe(0);
  await expect(dialog.locator(".veRowView g.veRowViewPrimer").first()).toBeVisible();

  const addViolations = await record(page, records, "dialog-primer-edit-add", size);
  expect(
    addViolations
      .filter((violation) => violation.id === "target-size")
      .map((violation) => violation.nodes.map((node) => node.target.join(" ")))
      .flat(),
    "the small primer controls meet WCAG 2.2 target size (24px box or the spacing exception)",
  ).toEqual([]);

  // The colour swatch is a decorative preview, not a control with a target size;
  // the labelled text field is the operative control and is a full-size target.
  const swatch = dialog.locator(".color-swatch");
  await expect(swatch).toHaveAttribute("aria-hidden", "true");
  expect(await swatch.getAttribute("role")).toBeNull();
  expect(await swatch.evaluate((element) => element.tabIndex)).toBe(-1);
  expect((await colourInput.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(24);

  // Error association: the identity error names the identity field that caused
  // it and is the only control described by it; the sequence submit error is the
  // dialog's own alert, and the sequence field is described by its hint and its
  // own draft refusal.
  await nameInput.fill("");
  await submit.click();
  await expect(identityError).toHaveAttribute("role", "alert");
  await expect(identityError).toHaveAttribute("id", "primer-identity-error");
  await expect(identityError).toHaveText("Enter a primer name.");
  await expect(nameInput).toHaveAttribute("aria-invalid", "true");
  await expect(nameInput).toHaveAttribute("aria-describedby", "primer-identity-error");
  await expect(sequenceInput).toHaveAttribute("aria-invalid", "false");

  await nameInput.fill("Manual probe primer");
  await sequenceInput.fill("");
  await submit.click();
  await expect(error).toHaveAttribute("role", "alert");
  await expect(error).toHaveAttribute("id", "primer-edit-error");
  await expect(error).toContainText("Enter a primer sequence before binding it.");
  await expect(identityError).toHaveCount(0);
  await expect(nameInput).toHaveAttribute("aria-invalid", "false");
  await expect(sequenceInput).toHaveAttribute("aria-invalid", "false");
  await expect(sequenceInput).toHaveAttribute("aria-describedby", "primer-sequence-editor-hint");

  // The sequence field's own refusal is associated with the field: a non-DNA
  // character is rejected instead of inserted, and the field names the error.
  await sequenceInput.fill(`${MANUAL_UNIQUE_PRIMER}Z`);
  await expect(sequenceInput).toHaveAttribute("aria-invalid", "true");
  await expect(sequenceInput).toHaveAttribute(
    "aria-describedby",
    "primer-sequence-editor-hint primer-sequence-editor-error",
  );
  const sequenceError = dialog.getByTestId("primer-sequence-error");
  await expect(sequenceError).toHaveAttribute("role", "alert");
  await expect(sequenceError).toHaveAttribute("id", "primer-sequence-editor-error");
  await expect(sequenceError).toContainText('The "Z" character is not a DNA base.');
  await expect(sequenceInput).toHaveValue("");

  await sequenceInput.fill(MANUAL_UNIQUE_PRIMER);
  await expect(sequenceInput).toHaveAttribute("aria-invalid", "false");
  await expect(dialog.getByTestId("primer-science-site-count")).toHaveText("1 exact site");
  await colourInput.fill("#12345");
  await submit.click();
  await expect(identityError).toContainText("Enter a hex colour");
  await expect(colourInput).toHaveAttribute("aria-invalid", "true");
  await expect(colourInput).toHaveAttribute("aria-describedby", "primer-identity-error");
  await expect(nameInput).toHaveAttribute("aria-invalid", "false");
  await expect(sequenceInput).toHaveAttribute("aria-invalid", "false");
  await colourInput.fill(PRIMER_COLOUR);

  // The valid submission is one command and closes the dialog; focus returns to
  // the Primers trigger that opened it.
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("#menu-trigger-primers")).toBeFocused();

  // State 2: add again with several sites, so the site-choice list is present.
  dialog = await openDialog(page, "dialog-primer-edit-sites", "Primers", /^Add Primer/);
  await dialog.getByTestId("primer-identity-name").fill("Multi-site probe primer");
  await dialog.getByTestId("primer-sequence-input").fill(MANUAL_TWO_SITE_PRIMER);
  const sites = dialog.getByTestId("primer-edit-sites");
  await expect(sites).toBeVisible();
  await expect(sites).toHaveAccessibleName(/Binding sites \(2\)/);
  const sitesTable = sites.getByRole("table");
  await expect(sitesTable.locator("caption")).toHaveText(
    "Exact 3′-anchored sites on the active document. Spans are 1-based top-strand coordinates.",
  );
  await expect(sitesTable.getByRole("columnheader")).toHaveCount(5);
  await expect(sitesTable.getByRole("row")).toHaveCount(3);
  const radios = sites.getByRole("radio");
  await expect(radios).toHaveCount(2);
  await expect(radios.first()).toHaveAccessibleName("Bind site 251–270 on the top strand (+)");
  await expect(radios.nth(1)).toHaveAccessibleName("Bind site 281–300 on the top strand (+)");
  expect(
    await radios.evaluateAll((elements) =>
      Array.from(new Set(elements.map((element) => (element as HTMLInputElement).name))),
    ),
  ).toHaveLength(1);
  await expect(radios.first()).not.toBeChecked();
  // Two exact sites, none chosen: no window is drawn and the empty state asks
  // for the choice instead of guessing which site to centre on.
  await expect(dialog.getByTestId("primer-hybridization-preview-notice")).toContainText(
    "Choose one in the binding-site table",
  );
  await expect(dialog.getByTestId("primer-hybridization-preview-canvas")).toHaveCount(0);
  await radios.first().check();
  await expect(radios.first()).toBeChecked();
  await expect(radios.nth(1)).not.toBeChecked();
  // The chosen site is the one the window is centred on and OVE draws.
  await expect(dialog.getByTestId("primer-hybridization-preview-canvas")).toHaveAccessibleName(
    /^Primer binding preview: \d+ bp sequence window covering document bases \d+–\d+ of the 300 bp linear document\. Selected site \d+ of \d+\. Multi-site probe primer: 20 bases, 20 annealed, no extension; binds the top strand \(\+\) at document bases 251–270 \(window bases \d+–\d+\); Tm .+\.$/u,
  );
  await expect(dialog.locator(".veRowView g.veRowViewPrimer").first()).toBeVisible();
  const chosenRow = dialog.getByTestId("primer-edit-site-0").locator("xpath=ancestor::tr[1]");
  await expect(chosenRow.getByRole("radio")).toBeChecked();
  await expect(chosenRow).toContainText("251–270");
  await record(page, records, "dialog-primer-edit-sites", size);
  await assertDialogFocusTrap(page, "dialog-primer-edit-sites", dialog);
  await closeDialogWithEscape(page, "Primers");

  // State 3: edit the primer the first add created. The sequence is unchanged, so
  // the stored binding site stays authoritative and no site list is offered.
  await openView(page, "Primers");
  await page.getByTestId("primers-table").getByTestId("primers-table-row").first().click();
  dialog = await openDialog(page, "dialog-primer-edit-edit", "Primers", /^Edit Primer/);
  await expect(dialog.getByTestId("primer-identity-name")).toHaveValue("Manual probe primer");
  await expect(dialog.getByTestId("primer-sequence-input")).toHaveValue(MANUAL_UNIQUE_PRIMER);
  await expect(dialog.getByTestId("primer-science-site")).toHaveText("1..21 · top strand (+)");
  await expect(dialog.getByTestId("primer-science-annealed")).toHaveText("21 bases");
  await expect(dialog.getByTestId("primer-science-summary")).toContainText(
    "Binding site: 1..21 · top strand (+) · 21 bases annealed",
  );
  await expect(dialog.getByTestId("primer-edit-sites")).toHaveCount(0);
  await record(page, records, "dialog-primer-edit-edit", size);
  await assertDialogFocusTrap(page, "dialog-primer-edit-edit", dialog);
  await closeDialogWithEscape(page, "Primers");

  // State 4: the colour-only dialog.
  dialog = await openDialog(page, "dialog-primer-color", "Primers", /^Primer Color/);
  await expect(dialog.getByTestId("primer-color-primer")).toContainText(
    "Manual probe primer · 21 bases",
  );
  await expect(dialog.getByRole("textbox", { name: "Colour", exact: true })).toBeVisible();
  const colourField = dialog.getByTestId("primer-color-input");
  await expect(colourField).toHaveValue(PRIMER_COLOUR);
  const colourSwatch = dialog.locator(".color-swatch");
  await expect(colourSwatch).toHaveAttribute("aria-hidden", "true");
  expect(await colourSwatch.evaluate((element) => element.tabIndex)).toBe(-1);
  await record(page, records, "dialog-primer-color", size);

  // An invalid colour is an alert that describes the colour field.
  await colourField.fill("#12345");
  await dialog.getByTestId("primer-color-submit").click();
  const colourError = dialog.getByTestId("primer-color-error");
  await expect(colourError).toHaveAttribute("role", "alert");
  await expect(colourError).toHaveAttribute("id", "primer-color-error");
  await expect(colourField).toHaveAttribute("aria-invalid", "true");
  await expect(colourField).toHaveAttribute(
    "aria-describedby",
    "primer-color-hint primer-color-error",
  );
  await colourField.fill(PRIMER_COLOUR);
  await assertDialogFocusTrap(page, "dialog-primer-color", dialog);
  await closeDialogWithEscape(page, "Primers");

  // State 5: the shared removal confirmation. It is named, described by its
  // message, and its button says what it removes; cancel is a real button.
  dialog = await openDialog(page, "dialog-primer-remove", "Primers", "Remove Primer");
  await expect(dialog.getByRole("heading", { name: "Remove Primer", level: 2 })).toBeVisible();
  await expect(dialog).toHaveAccessibleDescription(/Manual probe primer/u);
  await expect(dialog).toHaveAccessibleDescription(/One undo restores it/u);
  await expect(dialog.getByTestId("primer-remove-dialog-confirm")).toHaveAccessibleName(
    "Remove primer",
  );
  await expect(dialog.getByTestId("primer-remove-dialog-cancel")).toHaveAccessibleName("Cancel");
  await record(page, records, "dialog-primer-remove", size);
  await assertDialogFocusTrap(page, "dialog-primer-remove", dialog);
  await closeDialogWithEscape(page, "Primers");
  return startingTabs + 1;
}

/**
 * R8s: the strand prompt `Primers ▸ Add Primer…` now shows over the Add Primer
 * form when a range is selected. Two states are reachable and recorded: one
 * contiguous range on a DNA document, and the multi-range refusal, which the
 * shell reaches by opening the prompt whenever any range span exists.
 *
 * The prompt's other branches are not reachable from the real command and are
 * therefore not invented here: a caret-only selection opens the manual form
 * without a prompt, and a non-DNA document cannot reach it because the menu item
 * is disabled without a DNA document. The template-level `error` line (RNA
 * document or out-of-range span) is unreachable for the same reason.
 *
 * The assertions axe cannot make: the prompt is an alertdialog with its own
 * focus trap inside the editor, Cancel and both strand choices are named, Tab
 * cycles Cancel → Bottom Strand → Top Strand from the initial focus on Top
 * Strand, and Escape cancels the prompt only. Cancel leaves the Add Primer form
 * open and empty; closing that form returns focus to the Primers trigger.
 */
async function exercisePrimerFromSelectionDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  // State 1: one contiguous range over the pUC19 document.
  await activateDocument(page, "SYNPUC19CV");
  await chooseMenuItem(page, "Edit", /^Select All/);
  await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
  const editor = await openDialog(page, "dialog-primer-from-selection", "Primers", /^Add Primer/);
  const prompt = page.getByTestId("primer-from-selection-dialog");
  await expect(editor).toBeVisible();
  await expect(prompt).toHaveRole("alertdialog");
  await expect(prompt).toHaveAttribute("aria-modal", "true");
  await expect(
    prompt.getByRole("heading", { level: 2, name: "Make a primer from the selection?" }),
  ).toBeVisible();
  // The range and its length are the accessible description, so no visible
  // sentence is needed.
  await expect(prompt).toHaveAccessibleDescription(
    "Selected range 1–2686 (2686 bases) on SYNPUC19CV.",
  );

  // Every button carries its visible name. Initial focus is Top Strand, and Tab
  // cycles in DOM order: Cancel, Bottom Strand, Top Strand.
  const top = prompt.getByRole("button", { name: "Top Strand", exact: true });
  const bottom = prompt.getByRole("button", { name: "Bottom Strand", exact: true });
  const cancel = prompt.getByRole("button", { name: "Cancel", exact: true });
  await expect(top).toBeFocused();
  await expect(top).toBeEnabled();
  await expect(bottom).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(bottom).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(top).toBeFocused();

  await record(page, records, "dialog-primer-from-selection", size);
  await assertDialogFocusTrap(page, "dialog-primer-from-selection", prompt);
  // Escape cancels the prompt only; the Add Primer form is still there. A
  // second Escape then closes the form itself.
  await page.keyboard.press("Escape");
  await expect(prompt).toHaveCount(0);
  await expect(editor).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);

  // Cancel, reached by keyboard and activated with Enter, closes the prompt and
  // leaves the form open and empty. Escape then closes the form itself and
  // returns focus to the trigger that opened it.
  const reopened = await openDialog(
    page,
    "dialog-primer-from-selection-cancel",
    "Primers",
    /^Add Primer/,
  );
  const reopenedPrompt = page.getByTestId("primer-from-selection-dialog");
  await expect(reopenedPrompt).toBeVisible();
  await expect(page.getByTestId("primer-sequence-input")).toHaveValue("");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(reopenedPrompt).toHaveCount(0);
  await expect(reopened).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(reopened).toHaveCount(0);
  await expect(page.locator("#menu-trigger-primers")).toBeFocused();

  // State 2: a joined feature's two ranges. The shell opens the prompt because
  // one range span exists, and the prompt refuses the disjoint selection
  // instead of flattening it; both strand choices are disabled.
  await activateDocument(page, "EMBLTEST");
  await openView(page, "Features");
  const joined = page
    .getByTestId("features-table")
    .getByTestId("features-table-row")
    .filter({ has: page.getByTestId("feature-location").filter({ hasText: "join(" }) });
  await joined.first().click();
  await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
  const refusalEditor = await openDialog(
    page,
    "dialog-primer-from-selection-refusal",
    "Primers",
    /^Add Primer/,
  );
  const refusalPrompt = page.getByTestId("primer-from-selection-dialog");
  const refusal = refusalPrompt.getByTestId("primer-from-selection-refusal");
  await expect(refusal).toHaveAttribute("role", "alert");
  await expect(refusal).toContainText("primer-edit.multi-range-selection");
  await expect(refusal).toContainText("The selection has 2 ranges");
  await expect(refusalPrompt.getByTestId("primer-from-selection-top")).toBeDisabled();
  await expect(refusalPrompt.getByTestId("primer-from-selection-bottom")).toBeDisabled();
  await record(page, records, "dialog-primer-from-selection-refusal", size);
  await assertDialogFocusTrap(page, "dialog-primer-from-selection-refusal", refusalPrompt);
  await refusalPrompt.getByTestId("primer-from-selection-cancel").click();
  await expect(refusalPrompt).toHaveCount(0);
  await expect(refusalEditor).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(refusalEditor).toHaveCount(0);
  await expect(page.locator("#menu-trigger-primers")).toBeFocused();
}

/**
 * R8q: New DNA or RNA File. Four states: the empty draft (core refuses an empty
 * circular molecule), a valid DNA draft, an invalid residue refused by index,
 * and an RNA draft whose alphabet follows the molecule switch.
 */
async function exerciseNewDocumentDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  const dialog = await openDialog(
    page,
    "dialog-new-document-empty",
    "File",
    /^New DNA or RNA File/,
  );
  const sequence = dialog.getByTestId("new-document-sequence");
  const error = dialog.getByTestId("new-document-error");
  const create = dialog.getByTestId("new-document-create");

  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Molecule" })).toHaveValue("dna");
  await expect(dialog.getByRole("combobox", { name: "Topology" })).toHaveValue("circular");
  await expect(dialog.getByTestId("new-document-summary")).toHaveText("No residues entered");
  await expect(error).toHaveAttribute("role", "alert");
  await expect(error).toContainText("document.empty-circular");
  await expect(sequence).toHaveAttribute("aria-invalid", "true");
  await expect(sequence).toHaveAttribute("aria-errormessage", "new-document-error");
  await expect(create).toBeDisabled();
  await record(page, records, "dialog-new-document-empty", size);

  await sequence.fill("atgcaaacccgggtttacgt");
  await expect(dialog.getByTestId("new-document-summary")).toHaveText("20 residues, DNA, circular");
  await expect(error).toHaveCount(0);
  await expect(sequence).toHaveAttribute("aria-invalid", "false");
  await expect(create).toBeEnabled();
  await record(page, records, "dialog-new-document-dna", size);

  await sequence.fill("ACGTX");
  await expect(error).toContainText("document.invalid-residues");
  await expect(error).toContainText('Residue "X" at index 4');
  await expect(sequence).toHaveAttribute("aria-invalid", "true");
  await expect(create).toBeDisabled();
  await record(page, records, "dialog-new-document-invalid", size);

  await sequence.fill("acguacgu");
  await dialog.getByRole("combobox", { name: "Molecule" }).selectOption("rna");
  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    "Untitled RNA",
  );
  await expect(dialog.getByTestId("new-document-summary")).toHaveText("8 residues, RNA, circular");
  await expect(dialog.getByTestId("new-document-hint")).toContainText("RNA IUPAC alphabet");
  await expect(error).toHaveCount(0);
  await record(page, records, "dialog-new-document-rna", size);

  await assertDialogFocusTrap(page, "dialog-new-document", dialog);
  await closeDialogWithEscape(page, "File");
}

/**
 * R8q: New File from Selection. The empty-selection refusal is reached through
 * the documented Ctrl+Shift+N shortcut, because the menu entry is disabled when
 * nothing is selected; the other two states use the menu over an ordinary range
 * and over a joined feature's two-range selection.
 */
async function exerciseNewFromSelectionDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  const fileTrigger = page.locator("#menu-trigger-file");
  await fileTrigger.focus();
  await page.keyboard.press("Control+Shift+N");
  let dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  const emptyRefusal = dialog.getByTestId("new-from-selection-refusal");
  await expect(emptyRefusal).toHaveAttribute("role", "alert");
  await expect(emptyRefusal).toContainText("empty-selection");
  await expect(emptyRefusal).toContainText("select a contiguous range");
  await expect(dialog.getByTestId("new-from-selection-create")).toBeDisabled();
  await record(page, records, "dialog-new-from-selection-empty", size);
  await assertDialogFocusTrap(page, "dialog-new-from-selection-empty", dialog);
  await closeDialogWithEscapeTo(page, fileTrigger);

  await chooseMenuItem(page, "Edit", /^Select All/);
  await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
  dialog = await openDialog(
    page,
    "dialog-new-from-selection-whole",
    "File",
    /^New File from Selection/,
  );
  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeVisible();
  const summary = dialog.getByTestId("new-from-selection-summary");
  await expect(summary).toHaveAttribute("aria-live", "polite");
  await expect(summary).toContainText("2,686 residues from 0–2686");
  await expect(summary).toContainText("circular");
  await expect(summary).toContainText("0 dropped");
  await expect(dialog.getByTestId("new-from-selection-create")).toBeEnabled();
  await record(page, records, "dialog-new-from-selection-whole", size);
  await assertDialogFocusTrap(page, "dialog-new-from-selection-whole", dialog);
  await closeDialogWithEscape(page, "File");

  await activateDocument(page, "EMBLTEST");
  await openView(page, "Features");
  const joined = page
    .getByTestId("features-table")
    .getByTestId("features-table-row")
    .filter({ has: page.getByTestId("feature-location").filter({ hasText: "join(" }) });
  await joined.first().click();
  await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
  dialog = await openDialog(
    page,
    "dialog-new-from-selection-multi",
    "File",
    /^New File from Selection/,
  );
  const multiRefusal = dialog.getByTestId("new-from-selection-refusal");
  await expect(multiRefusal).toHaveAttribute("role", "alert");
  await expect(multiRefusal).toContainText("multi-range");
  await expect(multiRefusal).toContainText("2 ranges");
  await expect(dialog.getByTestId("new-from-selection-create")).toBeDisabled();
  await record(page, records, "dialog-new-from-selection-multi", size);
  await assertDialogFocusTrap(page, "dialog-new-from-selection-multi", dialog);
  await closeDialogWithEscape(page, "File");
}

/** R8q: the digest's no-enzyme state, reached by explicitly clearing the set. */
async function exerciseDigestNoEnzymes(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  const picker = await openDialog(page, "dialog-enzyme-picker-clear", "Enzymes", /^Choose Enzymes/);
  await picker.getByTestId("enzyme-picker-select-none").click();
  await expect(picker.getByTestId("enzyme-picker-count")).toContainText(
    "0 of 612 enzymes selected",
  );
  await closeDialogWithEscape(page, "Enzymes");
  const dialog = await openDialog(
    page,
    "dialog-digest-no-enzymes",
    "Actions",
    /^Digest into Fragments/,
  );
  await expect(dialog.getByTestId("digest-empty-enzymes")).toContainText(
    "No enzymes are selected for this session",
  );
  await expect(dialog.getByTestId("digest-create")).toBeDisabled();
  await record(page, records, "dialog-digest-no-enzymes", size);
  await assertDialogFocusTrap(page, "dialog-digest-no-enzymes", dialog);
  await closeDialogWithEscape(page, "Actions");
}

/** R8q: Choose Enzymes in its default catalog, search and live-count states. */
async function exerciseEnzymePickerDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  const dialog = await openDialog(
    page,
    "dialog-enzyme-picker-default",
    "Enzymes",
    /^Choose Enzymes/,
  );
  await expect(dialog.getByRole("group", { name: "Catalog enzymes" })).toBeVisible();
  await expect(
    dialog.getByRole("searchbox", { name: "Search name or recognition sequence" }),
  ).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toHaveCount(612);
  // A fresh session starts from the built-in "Common cutters" set (14).
  await expect(dialog.getByTestId("enzyme-picker-count")).toContainText(
    "14 of 612 enzymes selected",
  );
  const pickerViolations = await record(page, records, "dialog-enzyme-picker-default", size);
  // The 612 catalog checkboxes are the small controls this surface adds; axe's
  // WCAG 2.2 target-size rule is the authority and must report no node.
  // The picker's zero state is also real: clear the default, then choose.
  await dialog.getByTestId("enzyme-picker-select-none").click();
  await expect(dialog.getByTestId("enzyme-picker-count")).toContainText(
    "0 of 612 enzymes selected",
  );
  expect(
    pickerViolations
      .filter((violation) => violation.id === "target-size")
      .map((violation) => violation.nodes.map((node) => node.target.join(" ")))
      .flat(),
    "the catalog checkboxes meet WCAG 2.2 target size (24px box or the spacing exception)",
  ).toEqual([]);

  const search = dialog.getByTestId("enzyme-picker-search");
  await search.fill("eco");
  await expect(dialog.getByRole("checkbox")).toHaveCount(25);
  await expect(dialog.getByTestId("enzyme-picker-count")).toContainText("25 matching the search");
  await record(page, records, "dialog-enzyme-picker-search", size);

  await search.fill("");
  const count = dialog.getByTestId("enzyme-picker-count");
  await dialog.getByRole("checkbox", { name: "EcoRI (GAATTC)", exact: true }).check();
  await dialog.getByRole("checkbox", { name: "BamHI (GGATCC)", exact: true }).check();
  await expect(count).toHaveAttribute("aria-live", "polite");
  await expect(count).toContainText("2 of 612 enzymes selected");
  await record(page, records, "dialog-enzyme-picker-count", size);

  await assertDialogFocusTrap(page, "dialog-enzyme-picker", dialog);
  await closeDialogWithEscape(page, "Enzymes");
}

/** R8q: the digest's fragment table and the origin-spanning product proposal. */
async function exerciseDigestDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  const dialog = await openDialog(page, "dialog-digest", "Actions", /^Digest into Fragments/);
  await expect(dialog.getByTestId("digest-summary")).toContainText(
    "2 fragments from the circular document",
  );
  await expect(dialog.getByTestId("digest-summary")).toHaveAttribute("role", "status");
  const grid = dialog.getByRole("grid", { name: "Digest fragments" });
  await expect(grid.getByRole("columnheader")).toHaveCount(7);
  await expect(grid).toHaveAttribute("aria-rowcount", "3");
  const rows = grid.getByTestId("digest-fragment-table-row");
  await expect(rows).toHaveCount(2);
  await expect(dialog.getByTestId("digest-fragment-end").nth(1)).toContainText("wraps origin");
  await record(page, records, "dialog-digest", size);

  await rows.nth(1).click();
  await expect(dialog.getByTestId("digest-create-hint")).toContainText(
    "fragment 2 (418–396, wraps origin)",
  );
  await expect(dialog.getByTestId("digest-create-hint")).toContainText("2,665 bp");
  await expect(dialog.getByTestId("digest-create")).toBeEnabled();
  await record(page, records, "dialog-digest-product", size);

  await assertDialogFocusTrap(page, "dialog-digest", dialog);
  await closeDialogWithEscape(page, "Actions");
}

/** R8q: Add/Edit feature in its selection, stored-feature and refusal states. */
async function exerciseFeatureEditDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  await chooseMenuItem(page, "Edit", /^Select All/);
  await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
  let dialog = await openDialog(page, "dialog-feature-edit-add", "Features", /^Add Feature…$/u);
  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Type" })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Strand" })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Colour", exact: true })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Qualifier key 1" })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Qualifier value 1" })).toBeVisible();
  await expect(dialog.getByTestId("feature-edit-location")).toContainText("1–2686");
  await expect(dialog.locator(".color-swatch").first()).toHaveAttribute("aria-hidden", "true");
  await record(page, records, "dialog-feature-edit-add", size);
  await assertDialogFocusTrap(page, "dialog-feature-edit-add", dialog);
  await closeDialogWithEscape(page, "Features");

  await openView(page, "Features");
  const row = page.getByTestId("features-table").getByTestId("features-table-row").first();
  const featureName = (await row.getByTestId("feature-name").textContent())?.trim() ?? "";
  expect(featureName).not.toBe("");
  await row.click();
  dialog = await openDialog(page, "dialog-feature-edit-edit", "Features", /^Edit Feature/);
  await expect(dialog.getByTestId("feature-edit-name")).toHaveValue(featureName);
  await expect(dialog.getByTestId("feature-edit-start")).toHaveValue("1");
  await expect(dialog.getByTestId("feature-edit-end")).toHaveValue("2686");
  await expect(dialog.getByTestId("feature-edit-type")).toHaveAttribute(
    "aria-describedby",
    "feature-edit-type-hint",
  );
  await expect(dialog.getByTestId("feature-edit-color")).toHaveAttribute(
    "aria-describedby",
    "feature-edit-colour-hint",
  );
  await record(page, records, "dialog-feature-edit-edit", size);
  await assertDialogFocusTrap(page, "dialog-feature-edit-edit", dialog);
  await closeDialogWithEscape(page, "Features");

  // Out-of-range: the location fields are the ones marked and described.
  await openView(page, "Features");
  await row.click();
  dialog = await openDialog(page, "dialog-feature-edit-out-of-range", "Features", /^Edit Feature/);
  await dialog.getByTestId("feature-edit-end").fill("99999");
  await dialog.getByTestId("feature-edit-submit").click();
  const locationError = dialog.getByTestId("feature-edit-error");
  await expect(locationError).toHaveAttribute("role", "alert");
  await expect(locationError).toContainText("feature-edit.location-out-of-range");
  await expect(dialog.getByTestId("feature-edit-start")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByTestId("feature-edit-end")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByTestId("feature-edit-end")).toHaveAttribute(
    "aria-describedby",
    "feature-edit-location-hint feature-edit-error",
  );
  await record(page, records, "dialog-feature-edit-out-of-range", size);
  await assertDialogFocusTrap(page, "dialog-feature-edit-out-of-range", dialog);
  await closeDialogWithEscape(page, "Features");

  // A joined feature's two ranges are offered as one ordered join, never
  // flattened to their outer bounds.
  await activateDocument(page, "EMBLTEST");
  await openView(page, "Features");
  const joined = page
    .getByTestId("features-table")
    .getByTestId("features-table-row")
    .filter({ has: page.getByTestId("feature-location").filter({ hasText: "join(" }) });
  await joined.first().click();
  await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
  dialog = await openDialog(page, "dialog-feature-edit-join", "Features", /^Add Feature…$/u);
  await expect(dialog.getByTestId("feature-edit-location-refusal")).toHaveCount(0);
  await expect(dialog.getByTestId("feature-edit-location")).toContainText("join(");
  await expect(dialog.getByTestId("feature-edit-location")).toContainText("60 bp");
  await expect(dialog.getByTestId("feature-edit-submit")).toBeEnabled();
  await record(page, records, "dialog-feature-edit-join", size);
  await assertDialogFocusTrap(page, "dialog-feature-edit-join", dialog);
  await closeDialogWithEscape(page, "Features");
}

/** R8q: the colour-only feature dialog, valid and refused. */
async function exerciseFeatureColorDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  await openView(page, "Features");
  await page.getByTestId("features-table").getByTestId("features-table-row").first().click();
  const dialog = await openDialog(page, "dialog-feature-color", "Features", /^Feature Color/);
  const colourField = dialog.getByTestId("feature-color-input");
  await expect(dialog.getByRole("textbox", { name: "Colour", exact: true })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toHaveCount(0);
  await expect(dialog.locator(".color-swatch")).toHaveAttribute("aria-hidden", "true");
  await colourField.fill("#cc0000");
  await expect(dialog.locator('.color-swatch[data-color="#cc0000"]')).toHaveCount(1);
  await record(page, records, "dialog-feature-color", size);

  await colourField.fill("#12345");
  await dialog.getByTestId("feature-color-submit").click();
  const colourError = dialog.getByTestId("feature-color-error");
  await expect(colourError).toHaveAttribute("role", "alert");
  await expect(colourError).toContainText("hex colour");
  await expect(colourField).toHaveAttribute("aria-invalid", "true");
  await expect(colourField).toHaveAttribute(
    "aria-describedby",
    "feature-color-hint feature-color-error",
  );
  await record(page, records, "dialog-feature-color-invalid", size);

  await assertDialogFocusTrap(page, "dialog-feature-color", dialog);
  await closeDialogWithEscape(page, "Features");
}

/** R8q: PCR amplify with its product, a non-annealing refusal and overlap mode. */
async function exercisePcrDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  const dialog = await openDialog(page, "dialog-pcr", "Actions", /^PCR…$/u);
  await expect(dialog.getByRole("tablist", { name: "PCR mode" })).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "Amplify" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    dialog.getByRole("textbox", { name: "Forward primer (5′ → 3′)", exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: "Forward primer (5′ → 3′) source" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: "Reverse primer (5′ → 3′) source" }),
  ).toBeVisible();

  await dialog.getByTestId("pcr-forward-primer").fill(PUC19_AMPLIFY_FORWARD);
  await dialog.getByTestId("pcr-reverse-primer").fill(PUC19_AMPLIFY_REVERSE);
  await dialog.getByTestId("pcr-run").click();
  await expect(dialog.getByTestId("pcr-product-length")).toHaveText("103 bp");
  await expect(dialog.getByTestId("pcr-result-summary")).toContainText("1 template");
  await expect(dialog.getByTestId("pcr-product-name")).toHaveValue("SYNPUC19CV PCR product 103 bp");
  await expect(dialog.getByTestId("pcr-product-sequence")).toHaveText(PUC19_M13_PRODUCT);
  await expect(dialog.getByTestId("pcr-result-summary")).toHaveAttribute("role", "status");
  await record(page, records, "dialog-pcr", size);

  await dialog.getByTestId("pcr-forward-primer").fill(NON_ANNEALING_PRIMER);
  await dialog.getByTestId("pcr-run").click();
  const refusal = dialog.getByTestId("pcr-error");
  await expect(refusal).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("pcr-error-code")).toHaveText(
    "science.pcr.forward-primer-not-annealed",
  );
  // The diagnostic names the forward primer, so only that field is marked; the
  // reverse primer stays clean instead of being announced as invalid too.
  await expect(dialog.getByTestId("pcr-forward-primer")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByTestId("pcr-forward-primer")).toHaveAttribute(
    "aria-describedby",
    "pcr-error",
  );
  await expect(dialog.getByTestId("pcr-reverse-primer")).toHaveAttribute("aria-invalid", "false");
  await expect(dialog.getByTestId("pcr-reverse-primer")).not.toHaveAttribute("aria-describedby");
  await record(page, records, "dialog-pcr-refusal", size);

  await dialog.getByRole("tab", { name: "Overlap extension" }).click();
  await expect(dialog.getByRole("tab", { name: "Overlap extension" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByRole("group", { name: "Fragment 1" })).toBeVisible();
  await expect(dialog.getByRole("group", { name: "Fragment 2" })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Template" }).first()).toBeVisible();
  await expect(dialog.getByTestId("pcr-fragment-remove-0")).toBeDisabled();
  await record(page, records, "dialog-pcr-overlap", size);

  await assertDialogFocusTrap(page, "dialog-pcr", dialog);
  await closeDialogWithEscape(page, "Actions");
}

/**
 * Slice B: the Gibson assembly wizard in every tab plus its named refusal.
 *
 * A vector document with the assembly fixture's A residues is created through
 * the real New command so the pasted B fragment shares both 20 bp terminal
 * overlaps and the operation returns its 50 bp circular product. Vector,
 * Fragments and Product are recorded in turn, then the fragment row is removed
 * and the product run is refused by `assembly.wizard.too-few-parts`. The
 * dialog creates no document, so only the vector's tab is added to the count.
 */
async function exerciseAssemblyDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
  tabs: number,
): Promise<number> {
  await chooseMenuItem(page, "File", /^New DNA or RNA File/);
  const newDialog = page.getByTestId("new-document-dialog");
  await expect(newDialog).toBeVisible();
  await newDialog.getByTestId("new-document-name").fill("ASMVEC");
  await newDialog.getByTestId("new-document-topology").selectOption("linear");
  await newDialog.getByTestId("new-document-sequence").fill(ASSEMBLY_FRAGMENT_A);
  await newDialog.getByTestId("new-document-create").click();
  await expect(newDialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(tabs + 1);
  const nextTabs = tabs + 1;

  const dialog = await openDialog(
    page,
    "dialog-assembly-vector",
    "Actions",
    "Gibson Assembly®",
    "Insert Fragment…",
  );
  await expect(dialog.getByRole("tablist", { name: "Assembly steps" })).toBeVisible();
  await expect(dialog.getByTestId("assembly-tab-vector")).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByTestId("assembly-vector-source")).toHaveValue(/.+/u);
  await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("44 bp · linear");
  // Vector and Fragment contract: retain accessibility coverage of the expanded inspection.
  await dialog.getByTestId("assembly-vector-prepared-details-summary").click();
  await expect(dialog.getByTestId("assembly-vector-preview-canvas")).toBeVisible();
  await record(page, records, "dialog-assembly-vector", size);

  await dialog.getByTestId("assembly-tab-fragments").click();
  // The one-insert entry opens on its editable slot, not an empty-state hint.
  await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
  await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
  // Fragment contract: secondary input methods are disclosed on demand.
  await dialog.getByTestId("assembly-paste-summary").click();
  await dialog.getByTestId("assembly-paste-text").fill(ASSEMBLY_FRAGMENT_B);
  await dialog.getByTestId("assembly-add-paste").click();
  await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText("46 bp · linear");
  await dialog.getByTestId("assembly-fragment-prepared-details-summary").click();
  await expect(dialog.getByTestId("assembly-row-preview-0-canvas")).toBeVisible();
  await record(page, records, "dialog-assembly-fragments", size);

  // The closing-junction intent moved to the Vector step; the Product tab keeps
  // the derived detection threshold and the products.
  await dialog.getByTestId("assembly-tab-vector").click();
  await expect(dialog.getByTestId("assembly-intent-topology-circular")).toHaveAttribute(
    "data-checked",
    "true",
  );
  await dialog.getByTestId("assembly-tab-product").click();
  await expect(dialog.getByTestId("assembly-overlap")).toHaveValue("20");
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("50 bp");
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  const productsTable = dialog.locator(".assembly-products-table");
  await expect(productsTable.locator("caption")).toContainText(
    "Products of the gibson-assembly operation",
  );
  // Product contract: a sole candidate is selected without a radio.
  await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product")).toBeVisible();
  await expect(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();
  await dialog.getByTestId("assembly-product-inspector-tab-map").evaluate((element) => {
    element.scrollIntoView({ block: "center" });
  });
  await record(page, records, "dialog-assembly-product", size);

  // Removing the only insert leaves the vector alone, which the wizard refuses
  // by name before it calls the operation.
  await dialog.getByTestId("assembly-tab-fragments").click();
  await dialog.getByTestId("assembly-row-remove-0").click();
  await expect(dialog.getByTestId("assembly-row-0")).toHaveCount(0);
  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-tab-product").click();
  const refusal = dialog.getByTestId("assembly-refusal");
  await expect(refusal).toHaveCount(1);
  await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
    "data-phase",
    "error",
  );
  await expect(dialog.getByTestId("assembly-refusal-code").first()).toHaveText(
    "assembly.wizard.too-few-parts",
  );
  await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
  await record(page, records, "dialog-assembly-refusal", size);

  await assertDialogFocusTrap(page, "dialog-assembly-refusal", dialog);
  await closeDialogWithEscape(page, "Actions");

  // The multi entry's two stacked dialogs: each owns focus while open, the
  // wizard shell hides behind it, and closing returns focus to the command that
  // opened it. The primer dialog staying unswept is a pre-existing gap.
  const multiDialog = await openDialog(
    page,
    "dialog-assembly-multi",
    "Actions",
    "Gibson Assembly®",
    "Insert Multiple Fragments…",
  );
  const countOpener = multiDialog.getByTestId("assembly-fragments-count-open");
  await countOpener.click();
  const countDialog = page.getByTestId("assembly-fragments-count-dialog");
  await expect(countDialog).toBeVisible();
  await expect(countDialog.getByTestId("assembly-fragments-count-field")).toHaveValue("2");
  await record(page, records, "dialog-assembly-multi-count", size);
  await assertDialogFocusTrap(page, "dialog-assembly-multi-count", countDialog);
  // Escape closes only the top dialog; the wizard is still the page's dialog.
  await page.keyboard.press("Escape");
  await expect(countDialog).toHaveCount(0);
  await expect(multiDialog).toBeVisible();
  await expect(countOpener).toBeFocused();

  const orderOpener = multiDialog.getByTestId("assembly-fragments-order-open");
  await orderOpener.click();
  const orderDialog = page.getByTestId("assembly-fragments-order-dialog");
  await expect(orderDialog).toBeVisible();
  await record(page, records, "dialog-assembly-multi-order", size);
  await assertDialogFocusTrap(page, "dialog-assembly-multi-order", orderDialog);
  await orderDialog.getByTestId("assembly-fragments-order-cancel").click();
  await expect(orderDialog).toHaveCount(0);
  await expect(orderOpener).toBeFocused();
  await closeDialogWithEscape(page, "Actions");
  return nextTabs;
}

/** R8q: DNA Calculations whole-molecule, selection, Unavailable and refusal. */
async function exerciseDnaCalculationsDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  let dialog = await openDialog(page, "dialog-dna-calculations", "Tools", /^Show DNA Calculations/);
  const table = dialog.getByTestId("dna-calculations-table");
  await expect(table).toBeVisible();
  await expect(table.locator("caption")).toContainText(
    "Values published by the in-process dna-calculations operation",
  );
  await expect(table.locator('th[scope="row"]')).toHaveCount(11);
  await expect(dialog.getByRole("group", { name: "Scope" })).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "Whole molecule" })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Double-stranded" })).toBeChecked();
  await expect(dialog.getByTestId("dna-calculations-length")).toContainText("2,686 bp");
  await record(page, records, "dialog-dna-calculations", size);
  await assertDialogFocusTrap(page, "dialog-dna-calculations", dialog);
  await closeDialogWithEscape(page, "Tools");

  await chooseMenuItem(page, "Edit", /^Select All/);
  await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
  dialog = await openDialog(
    page,
    "dialog-dna-calculations-selection",
    "Tools",
    /^Show DNA Calculations/,
  );
  await dialog.getByTestId("dna-calculations-scope-selection").check();
  const scopeSummary = dialog.getByTestId("dna-calculations-scope-summary");
  await expect(scopeSummary).toContainText("selection 1–2686");
  await expect(scopeSummary).toContainText("linear sub-range");
  await expect(scopeSummary).toHaveAttribute("role", "status");
  await expect(dialog.getByTestId("dna-calculations-length")).toContainText("2,686 bp");
  await record(page, records, "dialog-dna-calculations-selection", size);
  await assertDialogFocusTrap(page, "dialog-dna-calculations-selection", dialog);
  await closeDialogWithEscape(page, "Tools");

  await activateDocument(page, "with_ambiguity");
  dialog = await openDialog(
    page,
    "dialog-dna-calculations-unavailable",
    "Tools",
    /^Show DNA Calculations/,
  );
  const massRow = dialog.getByTestId("dna-calculations-molecular-weight");
  await expect(massRow).toHaveText(/Unavailable/u);
  await expect(massRow).toHaveAttribute("data-unavailable", "true");
  const massNote = dialog.getByTestId("dna-calculations-mass-unavailable");
  await expect(massNote).toHaveAttribute("role", "status");
  await expect(massNote).toContainText("ambiguity");
  await record(page, records, "dialog-dna-calculations-unavailable", size);

  await dialog.getByTestId("dna-calculations-scope-selection").check();
  const selectionError = dialog.getByTestId("dna-calculations-error");
  await expect(selectionError).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("dna-calculations-error-code")).toHaveText(
    "calculations.no-selection",
  );
  await expect(selectionError).toContainText("one range selected");
  // The scope choice caused the refusal, so that radio describes the alert.
  await expect(dialog.getByTestId("dna-calculations-scope-selection")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(dialog.getByTestId("dna-calculations-scope-selection")).toHaveAttribute(
    "aria-describedby",
    "dna-calculations-error",
  );
  await expect(dialog.getByTestId("dna-calculations-table")).toHaveCount(0);
  await record(page, records, "dialog-dna-calculations-no-selection", size);

  await assertDialogFocusTrap(page, "dialog-dna-calculations", dialog);
  await closeDialogWithEscape(page, "Tools");
}

/** R8q: Align Two with a known pair, a blank paste and a non-DNA paste. */
async function exerciseAlignTwoDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "PAIR_A");
  const dialog = await openDialog(page, "dialog-align-two", "Tools", /^Align Two Sequences/);
  await expect(dialog.getByRole("combobox", { name: "Sequence B" })).toBeVisible();
  await expect(dialog.getByRole("group", { name: "Algorithm" })).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "Local" })).toBeChecked();
  // The document list also holds the other R8q documents, so sequence B is
  // chosen by name instead of relying on the first same-molecule default.
  const pairBId = await dialog
    .getByTestId("align-two-second-source")
    .locator("option", { hasText: "PAIR_B" })
    .getAttribute("value");
  expect(pairBId).not.toBeNull();
  await dialog.getByTestId("align-two-second-source").selectOption(pairBId ?? "");
  await dialog.getByTestId("align-two-mode-global").click();
  await dialog.getByTestId("align-two-run").click();
  await expect(dialog.getByTestId("align-two-identity")).toHaveText("92.3%");
  const block = dialog.getByTestId("align-two-block");
  await expect(block).toHaveAttribute("role", "group");
  await expect(block).toHaveAttribute(
    "aria-label",
    "Alignment of PAIR_A and PAIR_B: 39 columns, 1 mismatch columns",
  );
  await expect(dialog.getByTestId("align-two-row-marker")).toHaveAttribute("aria-hidden", "true");
  await expect(dialog.getByTestId("align-two-summary").locator("dt")).toHaveCount(8);
  await expect(dialog.getByTestId("align-two-summary")).toHaveAttribute("aria-live", "polite");
  await record(page, records, "dialog-align-two", size);

  await dialog.getByTestId("align-two-second-source").selectOption("paste");
  await dialog.getByTestId("align-two-paste").fill(" \n\t ");
  await dialog.getByTestId("align-two-run").click();
  const emptyError = dialog.getByTestId("align-two-error");
  await expect(emptyError).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("align-two-error-code")).toHaveText("align.empty-input");
  await expect(dialog.getByTestId("align-two-summary")).toHaveCount(0);
  // The pasted sequence is the offending input, so it describes the refusal.
  await expect(dialog.getByTestId("align-two-paste")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByTestId("align-two-paste")).toHaveAttribute(
    "aria-describedby",
    "align-two-error",
  );
  await record(page, records, "dialog-align-two-empty", size);

  await dialog.getByTestId("align-two-paste").fill(ALIGN_PROTEIN);
  await dialog.getByTestId("align-two-run").click();
  await expect(dialog.getByTestId("align-two-error-code")).toHaveText("science.invalid-residues");
  await expect(dialog.getByTestId("align-two-error")).toContainText(
    "is not in the dna IUPAC alphabet",
  );
  await expect(dialog.getByTestId("align-two-paste")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByTestId("align-two-paste")).toHaveAttribute(
    "aria-describedby",
    "align-two-error",
  );
  await record(page, records, "dialog-align-two-unsupported", size);

  await assertDialogFocusTrap(page, "dialog-align-two", dialog);
  await closeDialogWithEscape(page, "Tools");
}

/**
 * R8q: Edit Methylation with the flags off and with Dam blocking catalog cuts.
 *
 * The dialog's non-DNA state is not recorded and cannot be: the pinned adapter
 * projects DNA only (`packages/ove-adapter/src/projection.ts`), so an RNA or
 * protein document cannot be mounted, and Enzymes ▸ Edit Methylation… is
 * enabled only for a DNA document (`menu/enzymes.ts`). The guard itself is
 * covered by `methylation-model.test.ts`; the gap is recorded in
 * `docs/rewrite/accessibility.md`.
 */
async function exerciseMethylationDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  const dialog = await openDialog(page, "dialog-methylation", "Enzymes", /^Edit Methylation/);
  const preview = dialog.getByTestId("methylation-preview");
  await expect(dialog.getByRole("group", { name: "Host methylation" })).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: /^Dam methylation/u })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /^Dcm methylation/u })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /^EcoKI methylation/u })).not.toBeChecked();
  await expect(preview).toHaveAttribute("aria-live", "polite");
  await expect(preview).toHaveText(
    "No catalog-enzyme site is blocked by this combination, across 30 sites for the 16-enzyme catalog.",
  );
  await expect(dialog.getByTestId("methylation-apply")).toBeDisabled();
  await record(page, records, "dialog-methylation", size);

  await dialog.getByTestId("methylation-dam").check();
  await expect(preview).toHaveText(
    "16 blocked sites of 30 catalog sites for the 16-enzyme catalog (BamHI, MboI).",
  );
  await expect(dialog.getByTestId("methylation-apply")).toBeEnabled();
  await record(page, records, "dialog-methylation-dam", size);

  await assertDialogFocusTrap(page, "dialog-methylation", dialog);
  await closeDialogWithEscape(page, "Enzymes");
}

/** R8q: Set Topology in its current, changed, same-value and refused states. */
async function exerciseSetTopologyDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  let dialog = await openDialog(page, "dialog-set-topology", "Edit", /^Set Topology/);
  const warning = dialog.getByTestId("set-topology-warning");
  await expect(dialog.getByRole("group", { name: "New topology" })).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "Circular" })).toBeChecked();
  await expect(warning).toHaveAttribute("data-tone", "info");
  await expect(warning).toContainText("already circular");
  await record(page, records, "dialog-set-topology", size);

  await dialog.getByTestId("set-topology-linear").check();
  await expect(warning).toHaveAttribute("data-tone", "caution");
  await expect(warning).toContainText("feature.wrap-on-linear");
  await expect(dialog.getByTestId("set-topology-command")).toContainText("origin none (linear)");
  await record(page, records, "dialog-set-topology-changed", size);

  await dialog.getByTestId("set-topology-circular").check();
  await expect(warning).toHaveAttribute("data-tone", "info");
  await expect(warning).toContainText("already circular");
  await expect(dialog.getByTestId("set-topology-command")).toContainText("origin 0");
  await record(page, records, "dialog-set-topology-noop", size);
  await assertDialogFocusTrap(page, "dialog-set-topology", dialog);
  await closeDialogWithEscape(page, "Edit");

  await activateDocument(page, "EMBLTEST");
  dialog = await openDialog(page, "dialog-set-topology-refusal", "Edit", /^Set Topology/);
  await dialog.getByTestId("set-topology-linear").check();
  await dialog.getByTestId("set-topology-submit").click();
  await expect(dialog).toBeVisible();
  const refusal = dialog.getByTestId("set-topology-error");
  await expect(refusal).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("set-topology-error-code")).toHaveText("feature.wrap-on-linear");
  await expect(refusal).toContainText("circular-wrap");
  // The topology choice is the input that caused the refusal, so the group
  // names and describes the authority's diagnostic.
  await expect(dialog.getByRole("group", { name: "New topology" })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(dialog.getByRole("group", { name: "New topology" })).toHaveAttribute(
    "aria-describedby",
    "set-topology-error",
  );
  await record(page, records, "dialog-set-topology-refusal", size);
  await assertDialogFocusTrap(page, "dialog-set-topology-refusal", dialog);
  await closeDialogWithEscape(page, "Edit");
}

/** R8q: Edit DNA Ends trim preview, additions, invalid addition and circular refusal. */
async function exerciseDnaEndsDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "annotated_linear");
  let dialog = await openDialog(page, "dialog-dna-ends-trim", "Edit", /^Edit DNA Ends/);
  await expect(dialog.getByRole("spinbutton", { name: "Trim from 5′ end (bases)" })).toBeVisible();
  await expect(dialog.getByRole("spinbutton", { name: "Trim from 3′ end (bases)" })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Add to 5′ end" })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Add to 3′ end" })).toBeVisible();
  const previewLength = dialog.getByTestId("dna-ends-preview-length");
  await dialog.getByTestId("dna-ends-trim-5").fill("5");
  await expect(previewLength).toHaveAttribute("aria-live", "polite");
  await expect(previewLength).toHaveText("Result: 235 bp after trimming 5 and adding 0 bases");
  await record(page, records, "dialog-dna-ends-trim", size);

  // A single invalid trim names its own field; the other trim stays clean.
  await dialog.getByTestId("dna-ends-trim-3").fill("1.5");
  await expect(dialog.getByTestId("dna-ends-error-code")).toHaveText("dna-ends.invalid-trim");
  await expect(dialog.getByTestId("dna-ends-trim-3")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByTestId("dna-ends-trim-3")).toHaveAttribute(
    "aria-describedby",
    "dna-ends-refusal",
  );
  await expect(dialog.getByTestId("dna-ends-trim-5")).toHaveAttribute("aria-invalid", "false");
  await dialog.getByTestId("dna-ends-trim-3").fill("0");
  await expect(previewLength).toHaveText("Result: 235 bp after trimming 5 and adding 0 bases");

  await dialog.getByTestId("dna-ends-add-5").fill("GGTACC");
  await dialog.getByTestId("dna-ends-add-3").fill("AATT");
  await expect(previewLength).toHaveText("Result: 245 bp after trimming 5 and adding 10 bases");
  await expect(dialog.getByTestId("dna-ends-preview-first")).toBeVisible();
  await expect(dialog.getByTestId("dna-ends-preview-last")).toBeVisible();
  await record(page, records, "dialog-dna-ends-add", size);

  await dialog.getByTestId("dna-ends-add-3").fill("ZZZ");
  const refusal = dialog.getByTestId("dna-ends-refusal");
  await expect(refusal).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("dna-ends-error-code")).toHaveText("dna-ends.invalid-addition");
  // The diagnostic names the 3' addition, so only that field is marked; the 5'
  // addition and the trim fields keep their clean state.
  await expect(dialog.getByTestId("dna-ends-add-5")).toHaveAttribute("aria-invalid", "false");
  await expect(dialog.getByTestId("dna-ends-add-5")).toHaveAttribute(
    "aria-describedby",
    "dna-ends-alphabet",
  );
  await expect(dialog.getByTestId("dna-ends-add-3")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByTestId("dna-ends-add-3")).toHaveAttribute(
    "aria-describedby",
    "dna-ends-alphabet dna-ends-refusal",
  );
  await expect(dialog.getByTestId("dna-ends-trim-5")).toHaveAttribute("aria-invalid", "false");
  await record(page, records, "dialog-dna-ends-invalid", size);
  await assertDialogFocusTrap(page, "dialog-dna-ends-invalid", dialog);
  await closeDialogWithEscape(page, "Edit");

  await activateDocument(page, "SYNPUC19CV");
  dialog = await openDialog(page, "dialog-dna-ends-circular", "Edit", /^Edit DNA Ends/);
  const circular = dialog.getByTestId("dna-ends-refusal");
  await expect(circular).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("dna-ends-error-code")).toHaveText("dna-ends.circular-document");
  await expect(circular).toContainText("trimming or extending a circle");
  await expect(dialog.getByTestId("dna-ends-apply")).toBeDisabled();
  // A document-level refusal marks no field, because no field caused it.
  await expect(dialog.getByTestId("dna-ends-trim-5")).toHaveAttribute("aria-invalid", "false");
  await record(page, records, "dialog-dna-ends-circular", size);
  await assertDialogFocusTrap(page, "dialog-dna-ends-circular", dialog);
  await closeDialogWithEscape(page, "Edit");
}

/**
 * R8q: Find ORFs with the whole-document result, the filtered-empty state and
 * the operation's only too-short refusal, an empty document. The empty linear
 * document is created through the New DNA or RNA File dialog: an empty molecule
 * is valid only as a linear one, so the finder's empty-document guard is the
 * reachable state and the dialog says why it found nothing to scan.
 */
async function exerciseOrfDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "ORFPROBE");
  let dialog = await openDialog(page, "dialog-orf", "Tools", /^Find ORFs/);
  await expect(
    dialog.getByRole("spinbutton", { name: "Minimum length (amino acids)" }),
  ).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Genetic code" })).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: "Require a start codon" })).toBeChecked();
  await expect(dialog.getByRole("combobox", { name: "Strand" })).toBeVisible();
  const table = dialog.getByTestId("orf-table");
  await expect(table.locator("caption")).toContainText("Open reading frames in whole document");
  await expect(table.getByRole("columnheader")).toHaveCount(5);
  await expect(dialog.getByTestId("orf-row")).toHaveCount(1);
  await expect(dialog.getByTestId("orf-count")).toHaveAttribute("aria-live", "polite");
  await record(page, records, "dialog-orf", size);

  await dialog.getByTestId("orf-strand-filter").selectOption("-");
  await expect(dialog.getByTestId("orf-row")).toHaveCount(0);
  await expect(dialog.getByTestId("orf-filtered-empty")).toContainText(
    "No ORF matches the current strand filter",
  );
  await record(page, records, "dialog-orf-filtered-empty", size);
  await assertDialogFocusTrap(page, "dialog-orf", dialog);
  await closeDialogWithEscape(page, "Tools");

  dialog = await openDialog(page, "dialog-orf-create-empty", "File", /^New DNA or RNA File/);
  await dialog.getByRole("combobox", { name: "Topology" }).selectOption("linear");
  await expect(dialog.getByTestId("new-document-summary")).toHaveText("No residues entered");
  await expect(dialog.getByTestId("new-document-error")).toHaveCount(0);
  await dialog.getByTestId("new-document-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab").filter({ hasText: "Untitled DNA" })).toHaveCount(1);

  dialog = await openDialog(page, "dialog-orf-too-short", "Tools", /^Find ORFs/);
  const emptyError = dialog.getByTestId("orf-error");
  await expect(emptyError).toHaveAttribute("role", "alert");
  await expect(dialog.getByTestId("orf-error-code")).toHaveText("orf.empty-document");
  await expect(emptyError).toContainText("no residues to scan");
  await expect(dialog.getByTestId("orf-table")).toHaveCount(0);
  await record(page, records, "dialog-orf-too-short", size);
  await assertDialogFocusTrap(page, "dialog-orf-too-short", dialog);
  await closeDialogWithEscape(page, "Tools");
}

/**
 * R8r: Mutagenesis in its opening row, a valid substitution, the operation's
 * flank refusal, a degenerate codon and the product-created state.
 *
 * The opening row is the legacy `min(10, len - 3)` plus `NNK`, which is already
 * a degenerate codon, so the first record carries the degenerate warning and the
 * product block. The refusal is the operation's own flank rule at position 5
 * (fewer than its ten upstream bases). Creating the product is one real new DNA
 * document through the create channel, so the sweep counts one further tab. The
 * dialog has no always-present Apply control: the product block, and with it the
 * Create document button, is absent until every row designs, so there is no
 * disabled-apply state to record and the absent-product state is the validity
 * state itself.
 */
async function exerciseMutagenesisDialog(
  page: Page,
  records: SurfaceRecord[],
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await activateDocument(page, "SYNPUC19CV");
  const dialog = await openDialog(page, "dialog-mutagenesis", "Actions", /^Mutagenesis/);
  const template = dialog.getByTestId("mutagenesis-template");
  await expect(template).toContainText("SYNPUC19CV");
  await expect(template).toContainText("2,686 bp");
  await expect(template).toContainText("circular");

  // The row inputs are labelled by their visible field names, and the rows are
  // a real list so the count is exposed, not just a run of divs.
  const position = dialog.getByTestId("mutagenesis-row-0-position");
  const bases = dialog.getByTestId("mutagenesis-row-0-bases");
  await expect(dialog.getByRole("spinbutton", { name: "Position (0-based)" })).toHaveValue("10");
  // The `list` preset datalist makes the new-bases input a combobox, not a
  // plain textbox; its accessible name is still the visible field label.
  await expect(dialog.getByRole("combobox", { name: "New bases (three)" })).toHaveValue("NNK");
  const rowList = dialog.getByTestId("mutagenesis-row-list");
  await expect(rowList.getByRole("listitem")).toHaveCount(1);
  const validation = dialog.getByTestId("mutagenesis-validation");
  await expect(validation).toHaveRole("status");
  await expect(validation).toHaveText("1 of 1 row(s) valid (site-directed).");
  await expect(dialog.getByTestId("mutagenesis-degenerate-0")).toContainText("Degenerate codon");
  await expect(dialog.getByTestId("mutagenesis-product-length")).toHaveText("2,686 bp");
  await record(page, records, "dialog-mutagenesis", size);

  // A concrete substitution populates the pair; the pUC19 answer for replacing
  // bases 61-63 with GCT is the functional spec's own literal.
  await position.fill("60");
  await bases.fill("GCT");
  await expect(validation).toHaveText("1 of 1 row(s) valid (site-directed).");
  await expect(dialog.getByTestId("mutagenesis-preview-forward-0")).toHaveText(
    "CTCCCGGAGACGGTCAGCTCTTGTCTGTAAGCGGA",
  );
  await expect(dialog.getByTestId("mutagenesis-preview-reverse-0")).toHaveText(
    "TCCGCTTACAGACAAGAGCTGACCGTCTCCGGGAG",
  );
  await expect(dialog.getByTestId("mutagenesis-degenerate-0")).toHaveCount(0);
  await record(page, records, "dialog-mutagenesis-valid", size);

  // Position 5 leaves five upstream bases, below the operation's ten-base
  // flank. The diagnostic names the position, so only that input is marked and
  // described; the new-bases input stays clean.
  await position.fill("5");
  const refusal = dialog.getByTestId("mutagenesis-invalid-0");
  await expect(refusal).toContainText("science.mutagenesis-primer-design.flank-too-short");
  await expect(validation).toContainText("0 of 1 row(s) valid");
  await expect(position).toHaveAttribute("aria-invalid", "true");
  await expect(position).toHaveAttribute("aria-describedby", "mutagenesis-row-0-error");
  await expect(bases).toHaveAttribute("aria-invalid", "false");
  await expect(bases).not.toHaveAttribute("aria-describedby", /.+/u);
  await expect(dialog.getByTestId("mutagenesis-result")).toHaveCount(0);
  await record(page, records, "dialog-mutagenesis-refusal", size);

  // The other reachable attribution: a character outside the IUPAC DNA letters
  // is refused against the new-bases field, so the position input stays clean.
  await bases.fill("ZZZ");
  await expect(dialog.getByTestId("mutagenesis-invalid-0")).toContainText(
    "mutagenesis.invalid-bases",
  );
  await expect(bases).toHaveAttribute("aria-invalid", "true");
  await expect(bases).toHaveAttribute("aria-describedby", "mutagenesis-row-0-error");
  await expect(position).toHaveAttribute("aria-invalid", "false");
  await expect(position).not.toHaveAttribute("aria-describedby", /.+/u);

  // A degenerate codon still designs, warns that its Tm is the annealed-duplex
  // value, and keeps the row valid.
  await position.fill("60");
  await bases.fill("NNK");
  await expect(validation).toHaveText("1 of 1 row(s) valid (site-directed).");
  await expect(dialog.getByTestId("mutagenesis-degenerate-0")).toContainText(
    "template-annealed duplex value",
  );
  await expect(dialog.getByTestId("mutagenesis-preview-forward-0")).toContainText("NNK");
  await record(page, records, "dialog-mutagenesis-degenerate", size);

  // Creating the product is the reachable created state; it makes one new
  // document behind the dialog and records the event without changing the
  // source.
  await dialog.getByTestId("mutagenesis-product-create").click();
  const created = dialog.getByTestId("mutagenesis-created");
  await expect(created).toHaveRole("status");
  await expect(created).toContainText("History records one site-directed mutagenesis event");
  await expect(created).toContainText("The source document is unchanged");
  await record(page, records, "dialog-mutagenesis-created", size);

  await assertDialogFocusTrap(page, "dialog-mutagenesis", dialog);
  await closeDialogWithEscape(page, "Actions");
}

async function sweepSize(
  size: Size,
  records: SurfaceRecord[],
  structural: StructuralRecord[],
): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), `opengene-r8d-${size.id}-`));
  const dnaTarget = path.join(root, "history.dna");
  const genbankTarget = path.join(root, "second.gb");
  const traceTarget = path.join(root, "synthetic-ab1.ab1");
  const contigReferenceTarget = path.join(root, "pUC19.gb");
  const foldHairpinTarget = path.join(root, "fold_hairpin.fasta");
  const foldLongTarget = path.join(root, "fold_long.fasta");
  const crisprGuideTarget = path.join(root, "crispr_guides.gb");
  const crisprNoPamTarget = path.join(root, "crispr_no_pam.gb");
  const primerTemplateTarget = path.join(root, "pcr_template.gb");
  const primerBestEffortTarget = path.join(root, "pcr_best_effort.gb");
  const primerTooShortTarget = path.join(root, "pcr_too_short.gb");
  const primerManagementTarget = path.join(root, "primer_management.gb");
  const wrapTarget = path.join(root, "joined_features.embl");
  const linearTarget = path.join(root, "annotated_linear.gb");
  const ambiguityTarget = path.join(root, "with_ambiguity.fasta");
  const pairATarget = path.join(root, "pair_a.gb");
  const pairBTarget = path.join(root, "pair_b.gb");
  const orfProbeTarget = path.join(root, "orf_probe.gb");
  const confidentTraceTarget = path.join(root, "synthetic-ab1-confident.ab1");
  const lowQualityTraceTarget = path.join(root, "synthetic-ab1-low.ab1");
  const tooShortTraceTarget = path.join(root, "synthetic-ab1-short.ab1");
  copyFileSync(DNA_FIXTURE, dnaTarget);
  copyFileSync(GENBANK_FIXTURE, genbankTarget);
  copyFileSync(TRACE_FIXTURE, traceTarget);
  copyFileSync(PUC19_FIXTURE, contigReferenceTarget);
  writeFileSync(foldHairpinTarget, `>rna_fold_hairpin\n${HAIRPIN}\n`);
  writeFileSync(
    foldLongTarget,
    `>rna_fold_long\n${"A".repeat(20)}${HAIRPIN}${"T".repeat(200 - 20 - HAIRPIN.length)}\n`,
  );
  writeFileSync(crisprGuideTarget, genbank("CRISPRGUIDE", GUIDE_RESIDUES));
  writeFileSync(crisprNoPamTarget, genbank("NOPAM", NO_PAM_RESIDUES));
  writeFileSync(primerTemplateTarget, genbank("PCRPRIMER", PRIMER_TEMPLATE));
  writeFileSync(primerBestEffortTarget, genbank("PCRBESTEFFORT", PRIMER_BEST_EFFORT_TEMPLATE));
  writeFileSync(primerTooShortTarget, genbank("PCRSHORT", PRIMER_TOO_SHORT_TEMPLATE));
  writeFileSync(primerManagementTarget, genbank("PRIMERMGMT", PRIMER_MANAGEMENT_TEMPLATE));
  copyFileSync(WRAP_FIXTURE, wrapTarget);
  copyFileSync(LINEAR_FIXTURE, linearTarget);
  writeFileSync(ambiguityTarget, `>with_ambiguity\n${AMBIGUITY_RESIDUES}\n`);
  writeFileSync(pairATarget, genbank("PAIR_A", ALIGN_PAIR_A));
  writeFileSync(pairBTarget, genbank("PAIR_B", ALIGN_PAIR_B));
  writeFileSync(orfProbeTarget, genbank("ORFPROBE", ORF_RESIDUES));
  writeTraceQualityCopy(TRACE_FIXTURE, confidentTraceTarget, 0);
  writeTraceQualityCopy(TRACE_FIXTURE, lowQualityTraceTarget, LOW_QUALITY_END);
  writeTooShortTraceCopy(TRACE_FIXTURE, tooShortTraceTarget);

  const { app, page } = await launchShell(path.join(root, "user-data"));
  const shimErrors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message.includes("OVE accessibility shim")) shimErrors.push(error.message);
  });
  try {
    const actual = await resize(app, page, size);
    const measured = { width: actual.width, height: actual.height };

    await record(page, records, "shell-empty", measured);

    await setNextOpenPath(app, dnaTarget);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await setNextOpenPath(app, genbankTarget);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await page.getByTestId("document-tab").first().click();
    await expect(page.locator(".ove-surface--visible")).toHaveCount(1);

    // The compact rail links drop padding, so pin their real pointer box at the
    // WCAG 2.2 24px floor before the sweep records axe results around them.
    const railTargets = await page
      .locator(".project-rail__files .link-button")
      .evaluateAll((elements) =>
        elements.map((element) => {
          const box = element.getBoundingClientRect();
          return {
            label: element.textContent?.trim() ?? "",
            width: box.width,
            height: box.height,
          };
        }),
      );
    expect(railTargets.length).toBeGreaterThan(0);
    for (const target of railTargets) {
      expect(target.width, `rail target ${target.label} width`).toBeGreaterThanOrEqual(24);
      expect(target.height, `rail target ${target.label} height`).toBeGreaterThanOrEqual(24);
    }

    // The host shim must have repaired the pinned OVE DOM, not silently
    // no-opped because a fork bump renamed the selectors.
    await assertOveRemediation(page);
    await assertOveToggleState(page);
    expect(shimErrors, "OVE accessibility shim applies to the pinned OVE DOM").toEqual([]);

    // Focus, menu and grid invariants are independent of surface state; the
    // sweep below records axe results for each named surface.
    const focusable = await assertKeyboardReachability(page);
    await assertMenuSemantics(page);
    await assertGridSemantics(page);

    for (const view of VIEW_LABELS) {
      await openView(page, view);
      await page.waitForTimeout(150);
      await record(page, records, `view-${view}`, measured);
    }

    for (const label of MENU_LABELS) {
      await openMenu(page, label);
      await record(page, records, `menu-${label}`, measured);
      await page.keyboard.press("Escape");
    }

    await record(page, records, "info-panel", measured);
    await page.getByTestId("info-system").locator("summary").click();
    await record(page, records, "info-system", measured);
    await page.getByTestId("info-system").locator("summary").click();

    await openView(page, "Map");
    await page.getByRole("button", { name: "Split side by side", exact: true }).first().click();
    await page.waitForTimeout(250);
    await record(page, records, "split-side-by-side", measured);
    await page.getByTestId("pane-close").first().click();
    await page.getByRole("button", { name: "Split top and bottom", exact: true }).first().click();
    await page.waitForTimeout(250);
    await record(page, records, "split-top-and-bottom", measured);
    await page.getByTestId("pane-close").first().click();

    await page.getByTestId("pane-multifile").first().click();
    await page.waitForTimeout(250);
    await expect(page.getByTestId("multifile-tile")).toHaveCount(2);
    await record(page, records, "multifile-map", measured);
    await page.getByTestId("multifile-close").click();

    await exerciseDialog(page, records, measured, "dialog-export", "File", /^Export ▸$/u);
    await exerciseDialog(page, records, measured, "dialog-batch", "File", /^Batch Convert/);
    await exerciseDialog(page, records, measured, "dialog-preferences", "Edit", /Preferences/);
    // Find is an inline bar now, not a modal: audit its controls where they
    // dock and close it with Escape from its own input. No query is typed here:
    // a match would select a range and the OVE axis label contrast is already
    // covered by the document surfaces above.
    await chooseMenuItem(page, "Edit", /^Find…$/u);
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await expect(page.getByTestId("find-input")).toBeFocused();
    await record(page, records, "find-bar", measured);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    await exerciseDialog(
      page,
      records,
      measured,
      "dialog-primer-database",
      "Primers",
      /Primer Database/,
    );
    await exerciseGelDialog(page, records, measured);
    await exerciseTraceDialog(page, app, records, measured, traceTarget);
    await exerciseAboutDialog(page, records, measured);
    await exerciseLicencesDialog(page, records, measured);

    // R8l/R8n: the dialogs added after R8k. Each opens from its own command
    // over a real temporary document; the tabs accumulate because these run
    // last in the sweep, after every surface that counts open documents.
    let tabs = 2;
    tabs = await exerciseContigDialog(
      page,
      app,
      records,
      measured,
      {
        reference: contigReferenceTarget,
        confidentTrace: confidentTraceTarget,
        lowQualityTrace: lowQualityTraceTarget,
        tooShortTrace: tooShortTraceTarget,
      },
      tabs,
    );
    tabs = await exerciseRnaFoldDialog(
      page,
      app,
      records,
      measured,
      { hairpin: foldHairpinTarget, long: foldLongTarget },
      tabs,
    );
    tabs = await exerciseCrisprDialog(
      page,
      app,
      records,
      measured,
      { guides: crisprGuideTarget, noPam: crisprNoPamTarget },
      tabs,
    );
    tabs = await exercisePrimerDesignDialog(
      page,
      app,
      records,
      measured,
      {
        designed: primerTemplateTarget,
        bestEffort: primerBestEffortTarget,
        tooShort: primerTooShortTarget,
      },
      tabs,
    );
    tabs = await exercisePrimerDialogs(page, app, records, measured, primerManagementTarget, tabs);

    // R8q: the functional-dialog batch. The junction, linear, ambiguity, pair
    // and ORF documents are opened from the real Open File command; the pUC19
    // reference opened by the contig exercise stays read-only and is reused.
    tabs += 1;
    await openAdditionalDocument(page, app, wrapTarget, tabs);
    tabs += 1;
    await openAdditionalDocument(page, app, linearTarget, tabs);
    tabs += 1;
    await openAdditionalDocument(page, app, ambiguityTarget, tabs);
    tabs += 1;
    await openAdditionalDocument(page, app, pairBTarget, tabs);
    tabs += 1;
    await openAdditionalDocument(page, app, pairATarget, tabs);
    tabs += 1;
    await openAdditionalDocument(page, app, orfProbeTarget, tabs);

    await exerciseNewDocumentDialog(page, records, measured);
    await exerciseNewFromSelectionDialog(page, records, measured);
    await exerciseEnzymePickerDialog(page, records, measured);
    await exerciseDigestDialog(page, records, measured);
    await exerciseDigestNoEnzymes(page, records, measured);
    await exerciseFeatureEditDialog(page, records, measured);
    await exerciseFeatureColorDialog(page, records, measured);
    await exercisePcrDialog(page, records, measured);
    tabs = await exerciseAssemblyDialog(page, records, measured, tabs);
    await exerciseDnaCalculationsDialog(page, records, measured);
    await exerciseAlignTwoDialog(page, records, measured);
    await exerciseMethylationDialog(page, records, measured);
    await exerciseSetTopologyDialog(page, records, measured);
    await exerciseDnaEndsDialog(page, records, measured);
    await exerciseOrfDialog(page, records, measured);
    // R8s: the Add Primer strand prompt, which opens only when a range is
    // selected. It makes no document, so the tab count below is unchanged.
    await exercisePrimerFromSelectionDialog(page, records, measured);
    // The ORF exercise's too-short state creates one empty linear DNA document.
    tabs += 1;
    await exerciseMutagenesisDialog(page, records, measured);
    // The mutagenesis created state makes one new DNA document.
    tabs += 1;
    await expect(page.getByTestId("document-tab")).toHaveCount(tabs);

    // The RNA guard: an RNA document created through the real New command
    // replaces the OVE surface with the named refusal panel in the same host
    // slot, so both refusal views are swept; the panel is text only.
    await chooseMenuItem(page, "File", /^New DNA or RNA File/);
    const rnaDialog = page.getByTestId("new-document-dialog");
    await rnaDialog.getByTestId("new-document-molecule").selectOption("rna");
    await rnaDialog.getByTestId("new-document-sequence").fill("AUGCAAAUCCGGGUUACGU");
    await rnaDialog.getByTestId("new-document-create").click();
    await expect(page.getByTestId("new-document-dialog")).toHaveCount(0);
    tabs += 1;
    await expect(page.getByTestId("document-tab")).toHaveCount(tabs);
    await openView(page, "Map");
    await expect(page.getByTestId("ove-refusal-map")).toBeVisible();
    await record(page, records, "pane-rna-refusal-map", measured);
    await openView(page, "Sequence");
    await expect(page.getByTestId("ove-refusal-sequence")).toBeVisible();
    await record(page, records, "pane-rna-refusal-sequence", measured);

    // Reduced motion must zero both the motion tokens and rendered durations.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const reduced = await page.evaluate(() => {
      const toMilliseconds = (value: string): number =>
        value
          .split(",")
          .map((part) => part.trim())
          .map((part) =>
            part.endsWith("ms")
              ? Number.parseFloat(part)
              : part.endsWith("s")
                ? Number.parseFloat(part) * 1000
                : 0,
          )
          .reduce((longest, current) => Math.max(longest, current), 0);
      let longest = 0;
      let offender = "";
      for (const element of Array.from(document.querySelectorAll("*"))) {
        const style = getComputedStyle(element);
        for (const duration of [style.transitionDuration, style.animationDuration]) {
          const milliseconds = toMilliseconds(duration);
          if (milliseconds > longest) {
            longest = milliseconds;
            offender = element.className;
          }
        }
      }
      return {
        matches: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        fast: getComputedStyle(document.documentElement)
          .getPropertyValue("--og-motion-fast")
          .trim(),
        base: getComputedStyle(document.documentElement)
          .getPropertyValue("--og-motion-base")
          .trim(),
        slow: getComputedStyle(document.documentElement)
          .getPropertyValue("--og-motion-slow")
          .trim(),
        longest,
        offender,
      };
    });
    expect(reduced.matches).toBe(true);
    expect([reduced.fast, reduced.base, reduced.slow]).toEqual(["0ms", "0ms", "0ms"]);
    expect(
      reduced.longest,
      `longest reduced-motion duration on ${String(reduced.offender)}`,
    ).toBeLessThanOrEqual(0.02);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(shimErrors, "OVE accessibility shim applies to every mounted surface").toEqual([]);

    const dialogs = records.filter(
      (entry) =>
        entry.width === measured.width &&
        entry.height === measured.height &&
        entry.surface.startsWith("dialog-") &&
        !entry.surface.endsWith("-results"),
    ).length;
    structural.push({
      size: `${String(measured.width)}x${String(measured.height)}`,
      focusable,
      menus: MENU_LABELS.length,
      grids: 3,
      dialogs,
    });
  } finally {
    await forceExit(app);
  }
}

test.describe("accessibility", () => {
  test("axe sweep and structural assertions at minimum and large window sizes", async () => {
    const records: SurfaceRecord[] = [];
    const structural: StructuralRecord[] = [];
    for (const size of SIZES) await sweepSize(size, records, structural);

    mkdirSync(ARTIFACT_DIR, { recursive: true });
    writeFileSync(
      path.join(ARTIFACT_DIR, "axe-after.json"),
      `${JSON.stringify({ tags: AXE_TAGS, disabled: DISABLED_RULES, structural, records }, null, 2)}\n`,
    );

    const criticalOrSerious = records.filter((entry) => entry.critical > 0 || entry.serious > 0);
    expect(criticalOrSerious, JSON.stringify(criticalOrSerious, null, 2)).toEqual([]);
    // 226, four above the previous floor, for the multi entry's count and order
    // dialogs at both sizes: a stacked surface that stops recording now shrinks
    // the sweep below its floor instead of passing silently.
    expect(records.length).toBeGreaterThanOrEqual(226);
    expect(new Set(records.map((entry) => entry.width))).toContain(960);
  });

  /**
   * The ring is a keyboard affordance. `:focus` also matched a mouse click, so
   * a click on a pane, a toolbar button or an annotation left a persistent blue
   * box that reads as a selection, and Blueprint's own `:focus` reset kept
   * painting one on the pinned fork's tabindex stops. This pins both
   * directions: pointer focus paints no ring, keyboard focus paints the shell's
   * token ring.
   */
  test("pointer focus paints no ring while keyboard focus paints one", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "opengene-a11y-focus-"));
    const { app, page } = await launchShell(path.join(root, "user-data"));
    try {
      await setNextOpenPath(app, DNA_FIXTURE);
      await page.getByRole("button", { name: "Open File" }).click();
      await expect(page.getByTestId("document-tab")).toHaveCount(1);
      await expect(page.locator(".ove-surface--visible")).toHaveCount(1);

      const expectedRing = await focusRingColour(page);
      const pane = page.locator('.view-panel[data-view="map"]').first();
      const toolbarButton = page.getByRole("button", { name: "Info", exact: true });
      // The sequence surface is the OVE interaction wrapper. It owns focus after
      // a click on the pane or on an annotation inside it, so it is the element
      // the click-ring complaint is about.
      const surface = page.locator(".ove-surface--visible .veVectorInteractionWrapper").first();

      const controls = [
        { name: "map pane", click: pane, owner: surface, container: pane },
        {
          name: "Info toolbar button",
          click: toolbarButton,
          owner: toolbarButton,
          container: null,
        },
      ] as const;

      for (const control of controls) {
        await control.click.click();
        await expect(control.owner, `${control.name} owns focus after a click`).toBeFocused();
        if (control.container !== null) {
          expect(
            await control.container.evaluate((element) => element.contains(document.activeElement)),
            `a click on the ${control.name} focuses a control inside it`,
          ).toBe(true);
        }
        const clicked = await focusedOutline(control.owner);
        expect(clicked.focusVisible, `${control.name} must not match :focus-visible`).toBe(false);
        expect(
          clicked.outlineStyle !== "none" && clicked.outlineWidth > 0,
          `${control.name} paints no outline after a click`,
        ).toBe(false);
      }

      for (const control of controls) {
        await tabTo(page, control.owner, control.name);
        const tabbed = await focusedOutline(control.owner);
        expect(tabbed.focusVisible, `${control.name} matches :focus-visible after Tab`).toBe(true);
        expect(tabbed.outlineStyle, `${control.name} paints a solid ring after Tab`).toBe("solid");
        expect(tabbed.outlineWidth, `${control.name} ring width after Tab`).toBeGreaterThanOrEqual(
          2,
        );
        expect(tabbed.outlineColor, `${control.name} ring colour after Tab`).toBe(expectedRing);
      }
    } finally {
      await app.close();
    }
  });
});
