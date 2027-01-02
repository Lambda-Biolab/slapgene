/**
 * CU11 closure lane B: compact workflow tabs and restriction Product composition.
 *
 * The independent review recorded two remaining presentation gaps at the
 * reviewed head: the compact multi-Fragment interaction could scroll the step
 * tabs above the viewport, and the restriction Product overview was simpler
 * than the approved composition. This spec drives the real Electron app and
 * asserts only user-visible outcomes:
 *
 *  - at 960x640 the workflow tab strip stays inside the viewport while the
 *    selected multi-fragment editor is revealed;
 *  - the restriction Product workspace groups the declared parts, the prepared
 *    DNA lengths and the output name the way the approved reference does, and
 *    the published junctions stay readable as one compact list.
 *
 * Every number on screen stays the model's own: the spec never asserts a
 * product, junction, end or state the science did not publish.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  activateDocument,
  choosePrimers,
  chooseRowSource,
  chooseTopology,
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
  selectFeatureThroughFind,
  selectRowFeature,
  waitForScience,
} from "../fixtures/gibson-linear/harness";
import {
  INSERT_NAME,
  INSERT_SPAN,
  VECTOR_NAME,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";
import { SINGLE_INSERT_A_NAME, writeSingleInsertFixtures } from "../fixtures/gibson2/fixtures";
import {
  REMOVED_END_ONE_BASED,
  REMOVED_LENGTH,
  REMOVED_START_ONE_BASED,
  VECTOR_NAME as PARITY_VECTOR_NAME,
} from "../fixtures/gibson-parity/experiment";
import { writeParityFixtures } from "../fixtures/gibson-parity/workspace";

test.describe.configure({ timeout: 360_000 });

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const CAPTURE_DIR = process.env.SLAPGENE_CU11_CLOSURE_CAPTURE_DIR;

async function capture(name: string, dialog: Locator, facts: unknown): Promise<void> {
  if (CAPTURE_DIR === undefined) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  await dialog.screenshot({ path: path.join(CAPTURE_DIR, `${name}.png`) });
  writeFileSync(
    path.join(CAPTURE_DIR, `${name}.json`),
    `${JSON.stringify(facts, null, 2)}\n`,
    "utf8",
  );
}

async function resize(app: ElectronApplication, page: Page, size: ViewportSize): Promise<void> {
  await app.evaluate(({ BrowserWindow }, target) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
    window?.setContentSize(target.width, target.height);
  }, size);
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(size.width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(size.height);
}

/* ------------------------------------------------------------------------- *
 * Multi-fragment fixtures (same synthetic sequences the acceptance wave owns).
 * ------------------------------------------------------------------------- */

const MULTI_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret (synthetic DNA fixture, AWS-key heuristic false positive)
const MULTI_INSERTS = [
  {
    name: "MULTI_A",
    left: "TTGACCGTACCTGATCGTAC",
    right: "GGCATTAGCGGATCCTTAGCAAGGTTACCAGGGGTTACGC",
    cds: "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC",
  },
  {
    name: "MULTI_B",
    left: "GCTAGCTAGCATCGATCGTA",
    right: "TTGGCCAATTGGCCAATTGGCCAATTGGCCAATTGGCCAA",
    cds: "GATGGATAATTCCCCGTATAGCTAAACCAGCTTGTACTTAGCAAATGCGTACTGATGATG", // pragma: allowlist secret (synthetic DNA fixture, AWS-key heuristic false positive)
  },
] as const;

function insertResidues(insert: (typeof MULTI_INSERTS)[number]): string {
  return `${insert.left}${insert.cds}${insert.right}`;
}

function genbank(
  name: string,
  topology: "linear" | "circular",
  residues: string,
  features: readonly {
    readonly type: string;
    readonly start: number;
    readonly end: number;
    readonly label: string;
  }[],
): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    const chunk =
      residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    origin.push(`${String(index + 1).padStart(9)} ${chunk.join(" ")}`);
  }
  const featureLines = features.flatMap((feature) => [
    `     ${feature.type.padEnd(16)}${String(feature.start)}..${String(feature.end)}`,
    `                     /label="${feature.label}"`,
  ]);
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 14-DEC-2026`,
    "DEFINITION  CU11 closure compact-tab fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function writeMultiFixtures(root: string): {
  readonly vector: string;
  readonly inserts: readonly string[];
} {
  const vector = path.join(root, "multi-vector.gb");
  writeFileSync(
    vector,
    genbank("MULTI_VEC", "circular", MULTI_VECTOR, [
      { type: "misc_feature", start: 1, end: 20, label: "VEC_MARKER" },
    ]),
    "utf8",
  );
  const inserts = MULTI_INSERTS.map((insert) => {
    const target = path.join(root, `${insert.name.toLowerCase()}.gb`);
    writeFileSync(
      target,
      genbank(insert.name, "linear", insertResidues(insert), [
        { type: "misc_feature", start: 1, end: 10, label: `${insert.name}_FLANK` },
        { type: "CDS", start: 21, end: 80, label: `${insert.name}_CDS` },
      ]),
      "utf8",
    );
    return target;
  });
  return { vector, inserts };
}

interface StripFacts {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly bodyScrollTop: number;
  readonly strip: {
    readonly top: number;
    readonly bottom: number;
    readonly height: number;
  } | null;
  readonly activeTab: {
    readonly top: number;
    readonly bottom: number;
    readonly height: number;
  } | null;
  readonly inspector: {
    readonly top: number;
    readonly bottom: number;
  } | null;
}

/** Read the tab strip and the selected editor as the browser laid them out. */
async function stripFacts(dialog: Locator): Promise<StripFacts> {
  return dialog.evaluate((root) => {
    const box = (element: Element | null): { top: number; bottom: number } | null => {
      if (element === null) return null;
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    };
    const strip = root.querySelector<HTMLElement>(".assembly-wizard__tabs");
    const active = root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const inspector = root.querySelector<HTMLElement>(
      '[data-testid="assembly-fragment-inspector"]',
    );
    const body = root.querySelector<HTMLElement>(".modal__body");
    const stripBox = box(strip);
    const activeBox = box(active);
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      bodyScrollTop: body?.scrollTop ?? 0,
      strip:
        stripBox === null
          ? null
          : { ...stripBox, height: activeBox === null ? 0 : activeBox.bottom - activeBox.top },
      activeTab:
        activeBox === null || active === null
          ? null
          : { ...activeBox, height: active.getBoundingClientRect().height },
      inspector: box(inspector),
    };
  });
}

/**
 * The typed endpoints are two short numbers and must share one row at the
 * compact fold instead of stacking two full-width fields.
 */
async function expectCompactRangeFields(dialog: Locator, index: number): Promise<void> {
  const from = await dialog.getByTestId(`assembly-row-range-${String(index)}-from`).boundingBox();
  const to = await dialog.getByTestId(`assembly-row-range-${String(index)}-to`).boundingBox();
  expect(from?.height ?? 0, "the from input meets the target floor").toBeGreaterThanOrEqual(24);
  expect(to?.height ?? 0, "the to input meets the target floor").toBeGreaterThanOrEqual(24);
  expect(
    Math.abs((from?.y ?? 0) - (to?.y ?? 1)),
    "the two typed range endpoints share one row",
  ).toBeLessThanOrEqual(1);
}

/**
 * The compact body is the one scroll surface: the selected editor's config cell
 * must not add a second scrollbar around its content.
 */
/** The row's Name and Orientation are two short fields and must share one row. */
async function expectNameAndOrientationOnOneRow(dialog: Locator, index: number): Promise<void> {
  const name = await dialog.getByTestId(`assembly-row-name-${String(index)}`).boundingBox();
  const orientation = await dialog
    .getByTestId(`assembly-row-orientation-${String(index)}`)
    .boundingBox();
  expect(name?.height ?? 0, "the name field renders").toBeGreaterThan(0);
  expect(orientation?.height ?? 0, "the orientation field renders").toBeGreaterThan(0);
  expect(
    Math.abs((name?.y ?? 0) - (orientation?.y ?? 100)),
    "the name and orientation fields share one row",
  ).toBeLessThanOrEqual(6);
}

async function expectNoNestedConfigScroll(dialog: Locator): Promise<void> {
  const overflow = await dialog
    .getByTestId("assembly-quad-fragments-config")
    .evaluate((node) => node.scrollHeight - node.clientHeight);
  expect(overflow, "the compact config cell does not add a nested scrollbar").toBeLessThanOrEqual(
    1,
  );
}

interface MapLabelBox {
  readonly text: string;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly inside: boolean;
}

interface MapSurfaceFacts {
  readonly canvas: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly labels: readonly MapLabelBox[];
  readonly duplicateTexts: readonly string[];
  readonly innerScrollers: readonly string[];
}

/**
 * One map canvas as the browser laid it out: the visible annotation labels,
 * whether each stays inside the canvas, duplicate visible texts, and any
 * descendant that owns an actual inner scrollbar with overflowing content.
 */
async function mapSurfaceFacts(dialog: Locator, canvasTestId: string): Promise<MapSurfaceFacts> {
  return dialog.evaluate((root, testId) => {
    const canvas = root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    if (canvas === null) {
      return { canvas: null, labels: [], duplicateTexts: [], innerScrollers: [] };
    }
    const box = canvas.getBoundingClientRect();
    const isVisible = (element: Element): boolean => {
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const labels = [...canvas.querySelectorAll<HTMLElement>(".veLabelText")]
      // Cut-site enzyme labels repeat per site and sit on the cut lines; the
      // feature/primer annotation-label contract checks the remaining labels.
      .filter(
        (element) =>
          !element.classList.contains("veCutsite") && !element.classList.contains("veCutsiteLabel"),
      )
      .filter(isVisible)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          text: (element.textContent ?? "").trim(),
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          inside:
            rect.left >= box.left - 1 &&
            rect.right <= box.right + 1 &&
            rect.top >= box.top - 1 &&
            rect.bottom <= box.bottom + 1,
        };
      })
      .filter((label) => label.text !== "");
    const seen = new Map<string, number>();
    for (const label of labels) seen.set(label.text, (seen.get(label.text) ?? 0) + 1);
    const duplicateTexts = [...seen.entries()]
      .filter(([, count]) => count > 1)
      .map(([text]) => text);
    const innerScrollers = [...canvas.querySelectorAll<HTMLElement>("*")]
      .filter((element) => {
        const style = getComputedStyle(element);
        const scrollableX = style.overflowX === "auto" || style.overflowX === "scroll";
        const scrollableY = style.overflowY === "auto" || style.overflowY === "scroll";
        const overflows =
          element.scrollHeight - element.clientHeight > 1 ||
          element.scrollWidth - element.clientWidth > 1;
        return overflows && (scrollableX || scrollableY);
      })
      .map((element) => {
        const classes = (element.getAttribute("class") ?? "")
          .trim()
          .split(/\s+/u)
          .filter((name) => name !== "")
          .join(".");
        return `${element.tagName.toLowerCase()}${classes === "" ? "" : `.${classes}`}`;
      });
    return {
      canvas: {
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
      },
      labels,
      duplicateTexts,
      innerScrollers,
    };
  }, canvasTestId);
}

/** One map surface with no internal scrolling, duplicate or clipped labels. */
function expectMapSurfaceClean(
  facts: MapSurfaceFacts,
  context: string,
  expected: readonly string[] = [],
): void {
  expect(facts.canvas, `${context}: the map canvas renders`).not.toBeNull();
  expect(facts.innerScrollers, `${context}: the map owns no inner scrollbar`).toEqual([]);
  expect(facts.duplicateTexts, `${context}: every visible label is unique`).toEqual([]);
  for (const label of facts.labels) {
    expect(label.inside, `${context}: ${label.text} is clipped by the map canvas`).toBe(true);
  }
  for (const name of expected) {
    expect(
      facts.labels.filter((label) => label.text === name),
      `${context}: ${name} has one visible full label`,
    ).toHaveLength(1);
  }
}

interface CalloutLeaderFact {
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly badgeCenter: { readonly x: number; readonly y: number } | null;
  readonly badgeText: string | null;
}

/**
 * Every callout leader starts at a caret OVE actually drew and ends at its
 * badge centre. Measuring the rendered SVG against the browser's caret boxes
 * keeps the overlay honest about geometry it never assumed.
 */
async function expectCalloutLeadersMatchDrawnCarets(
  dialog: Locator,
  canvasTestId: string,
  shape: "circular" | "linear",
): Promise<void> {
  const facts = await dialog.evaluate(
    (
      root,
      args,
    ): {
      readonly error: string | null;
      readonly carets: readonly { readonly x: number; readonly y: number }[];
      readonly leaders: readonly CalloutLeaderFact[];
      readonly badges: readonly string[];
    } => {
      const missing = (
        error: string,
      ): {
        readonly error: string | null;
        readonly carets: readonly { readonly x: number; readonly y: number }[];
        readonly leaders: readonly CalloutLeaderFact[];
        readonly badges: readonly string[];
      } => ({ error, carets: [], leaders: [], badges: [] });
      const canvas = root.querySelector<HTMLElement>(`[data-testid="${args.canvasTestId}"]`);
      if (canvas === null) return missing("missing map canvas");
      const overlay =
        canvas.querySelector<HTMLElement>(".map-marker-callouts") ??
        canvas.parentElement?.querySelector<HTMLElement>(".map-marker-callouts") ??
        null;
      if (overlay === null) return missing("missing callout overlay");
      const container = overlay.parentElement;
      if (container === null) return missing("missing overlay container");
      const layers = [
        ...container.querySelectorAll<HTMLElement>('.veSelectionLayer[class*="og-map-marker--"]'),
      ];
      const tokenOf = (element: Element): string | null => {
        for (const entry of element.classList) {
          if (entry.startsWith("og-map-marker--")) return entry;
        }
        return null;
      };
      const carets = layers.flatMap((layer) => {
        if (args.shape === "circular") {
          const handle =
            layer.querySelector<Element>(".vePolygonCaretHandle") ??
            layer.querySelector<Element>(".veCaret");
          if (handle === null) return [];
          const box = handle.getBoundingClientRect();
          return [{ x: box.left + box.width / 2, y: box.top + box.height / 2 }];
        }
        const token = tokenOf(layer);
        if (token === null) return [];
        const caret = [...container.querySelectorAll<HTMLElement>(".veRowViewCaret")].find((node) =>
          node.classList.contains(token),
        );
        if (caret === undefined) return [];
        const box = caret.getBoundingClientRect();
        return [{ x: box.left + box.width / 2, y: box.top + box.height / 2 }];
      });
      const svg = overlay.querySelector<SVGSVGElement>(".map-marker-callouts__leaders");
      if (svg === null) return missing("missing callout leaders");
      const viewBox = svg.viewBox.baseVal;
      const svgBox = svg.getBoundingClientRect();
      const scaleX = viewBox.width > 0 ? svgBox.width / viewBox.width : 1;
      const scaleY = viewBox.height > 0 ? svgBox.height / viewBox.height : 1;
      const badges = [...overlay.querySelectorAll<HTMLElement>(".map-marker-callout")];
      const leaders = [...svg.querySelectorAll<SVGLineElement>("line")].map((line, index) => {
        const badgeBox = badges[index]?.getBoundingClientRect();
        return {
          start: {
            x: svgBox.left + Number(line.getAttribute("x1") ?? "") * scaleX,
            y: svgBox.top + Number(line.getAttribute("y1") ?? "") * scaleY,
          },
          end: {
            x: svgBox.left + Number(line.getAttribute("x2") ?? "") * scaleX,
            y: svgBox.top + Number(line.getAttribute("y2") ?? "") * scaleY,
          },
          badgeCenter:
            badgeBox === undefined
              ? null
              : { x: badgeBox.left + badgeBox.width / 2, y: badgeBox.top + badgeBox.height / 2 },
          badgeText: badges[index]?.textContent?.trim() ?? null,
        };
      });
      return {
        error: null,
        carets,
        leaders,
        badges: badges.map((node) => node.textContent?.trim() ?? ""),
      };
    },
    { canvasTestId, shape },
  );
  if (facts.error !== null) throw new Error(facts.error);
  expect(facts.leaders.length, "every callout renders a leader").toBeGreaterThan(0);
  expect(facts.leaders.length, "every drawn marker caret has one leader").toBe(facts.carets.length);
  expect(facts.leaders.length, "every leader has one badge").toBe(facts.badges.length);
  const unmatched = facts.leaders.filter((leader) => {
    const startMatches = facts.carets.some(
      (caret) => Math.hypot(caret.x - leader.start.x, caret.y - leader.start.y) <= 1.5,
    );
    const endMatches =
      leader.badgeCenter !== null &&
      Math.hypot(leader.badgeCenter.x - leader.end.x, leader.badgeCenter.y - leader.end.y) <= 1.5;
    return !startMatches || !endMatches;
  });
  expect(
    unmatched,
    `every leader starts at a drawn caret and ends at its badge: ${JSON.stringify(facts)}`,
  ).toEqual([]);
}

/** The compact reveal scrolls the selected editor's own controls on screen. */
async function expectCompactSelectedEditorRevealed(
  dialog: Locator,
  facts: StripFacts,
): Promise<void> {
  expect(
    facts.bodyScrollTop,
    "the reveal scrolls the compact body to the selected editor",
  ).toBeGreaterThan(0);
  expect(facts.inspector, "the selected editor renders").not.toBeNull();
  if (facts.inspector !== null) {
    expect(
      facts.inspector.top,
      "the revealed editor starts below the sticky tabs",
    ).toBeGreaterThanOrEqual((facts.activeTab?.bottom ?? Infinity) - 1);
    expect(
      facts.inspector.bottom,
      "the revealed editor fits the compact viewport",
    ).toBeLessThanOrEqual(facts.viewport.height + 1);
  }
  for (const testId of ["assembly-row-source-1", "assembly-row-region-1", "assembly-row-name-1"]) {
    const box = await dialog.getByTestId(testId).boundingBox();
    expect(box, `${testId} renders in the revealed editor`).not.toBeNull();
    if (box !== null) {
      expect(box.y, `${testId} is below the sticky tabs`).toBeGreaterThanOrEqual(
        (facts.activeTab?.bottom ?? Infinity) - 1,
      );
      expect(box.y + box.height, `${testId} is on screen`).toBeLessThanOrEqual(
        facts.viewport.height + 1,
      );
    }
  }
}

/** Click the legend's junction action at the current size, then return by Back. */
async function expectJunctionLegendOpensAndReturns(dialog: Locator, index = 0): Promise<void> {
  const open = dialog.getByTestId(`assembly-junction-select-${String(index)}`);
  await expect(open).toBeVisible();
  await open.click();
  await expect(dialog.getByTestId("assembly-junction-detail")).toBeVisible();
  await expect(dialog.getByTestId("assembly-junction-detail-heading")).toBeFocused();
  await dialog.getByTestId("assembly-junction-back").click();
  await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
  await expect(open).toBeFocused();
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: compact step tabs stay reachable while the multi-fragment editor is revealed`, async () => {
    const root = createWorkspaceRoot();
    const fixtures = writeMultiFixtures(root);
    const { app, page } = await launchApp(root, theme);
    try {
      await openThroughSeam(page, app, fixtures.vector, 1);
      for (const [index, target] of fixtures.inserts.entries()) {
        await openThroughSeam(page, app, target, index + 2);
      }
      await activateDocument(page, "MULTI_VEC");
      const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
      await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
        "aria-selected",
        "true",
      );

      for (const [index, insert] of MULTI_INSERTS.entries()) {
        await dialog.getByTestId(`assembly-row-activate-${String(index)}`).click();
        const source = dialog.getByTestId(`assembly-row-source-${String(index)}`);
        await source.selectOption(
          await optionValueFor(dialog, `assembly-row-source-${String(index)}`, insert.name),
        );
        await expect(
          dialog.getByTestId("assembly-fragment-workspace"),
          `row ${String(index)} has no source workspace`,
        ).toHaveAttribute("data-document-id", /.+/u);
      }

      await dialog.getByTestId("assembly-row-activate-0").click();
      await resize(app, page, { width: 960, height: 640 });
      const activate = dialog.getByTestId("assembly-row-activate-1");
      await activate.click();
      await expect(activate).toHaveAttribute("aria-pressed", "true");
      await expect(dialog.getByTestId("assembly-fragment-inspector")).toBeVisible();
      // Give the reveal's scrollIntoView a frame to settle before measuring.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(0))));
      const facts = await stripFacts(dialog);
      const workspaceMap = await mapSurfaceFacts(dialog, "assembly-fragment-workspace-canvas");
      // VF06C: the compact linear source map keeps its real drawn canvas and
      // label/selection surface while the empty height below it is trimmed.
      const compactLinearMap = await compactLinearMapFacts(dialog);
      expectCompactLinearMap(compactLinearMap);
      // Fragment contract: measure the initial state before opening inspection.
      await expect(dialog.getByTestId("assembly-row-preview-1-canvas")).not.toBeVisible();
      const activeFeatures = ["MULTI_B_FLANK", "MULTI_B_CDS"] as const;
      await capture(`${theme}-960x640-multi-fragment-tabs`, dialog, {
        ...facts,
        workspaceMap,
        compactLinearMap,
      });

      // The workflow tabs are the only route between the three workspaces, so
      // the active tab must stay wholly inside the viewport at compact size,
      // with the reveal's own scroll as the evidence it could have moved.
      expect(facts.viewport).toEqual({ width: 960, height: 640 });
      await expect(dialog.getByTestId("assembly-tab-fragments")).toBeInViewport({ ratio: 1 });
      expect(facts.activeTab, "the step strip renders an active tab").not.toBeNull();
      expect(facts.activeTab?.top ?? -1, "the active tab top is on screen").toBeGreaterThanOrEqual(
        -1,
      );
      expect(
        facts.activeTab?.bottom ?? Infinity,
        "the active tab bottom is on screen",
      ).toBeLessThanOrEqual((facts.viewport.height ?? 0) + 1);
      expect(facts.activeTab?.height ?? 0, "the active tab keeps its box").toBeGreaterThan(0);
      await expectCompactSelectedEditorRevealed(dialog, facts);

      // The active source's workspace map and its planned-part preview each
      // draw one full label per feature: no duplicated in-arrow copy, no
      // clipped label and no map-owned scrollbar at the compact fold.
      expectMapSurfaceClean(workspaceMap, "compact Fragment workspace map", activeFeatures);
      await dialog.getByTestId("assembly-fragment-prepared-details-summary").click();
      await expect(
        dialog.getByTestId("assembly-row-preview-1-canvas").locator(".veLabelText").first(),
      ).toBeVisible();
      const previewMap = await mapSurfaceFacts(dialog, "assembly-row-preview-1-canvas");
      expectMapSurfaceClean(previewMap, "compact Fragment preview map", activeFeatures);

      // The approved fragment editor names the open-document select "Fragment
      // source" and keeps the PCR/direct choice under "Preparation", so the two
      // decisions no longer share one label.
      await expect(dialog.getByTestId("assembly-row-source-1")).toHaveAccessibleName(
        "Fragment source",
      );
      await expect(dialog.getByRole("group", { name: "Preparation" })).toBeVisible();
      await expect(dialog.getByRole("group", { name: "Fragment source" })).toHaveCount(0);

      // The typed range endpoints and the row's Name/Orientation are short
      // fields: at this fold they share a row instead of stacking, so the
      // selected editor keeps its actions near the range decisions above.
      await expectCompactRangeFields(dialog, 1);
      // One sensible scroll surface: the compact body is the scroller, and the
      // selected editor's own config cell is not a second scrollbar around it.
      await expectNoNestedConfigScroll(dialog);
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

test("960x640 light: the Fragment Sequence view keeps its in-feature feature text visible", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeMultiFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, fixtures.vector, 1);
    for (const [index, target] of fixtures.inserts.entries()) {
      await openThroughSeam(page, app, target, index + 2);
    }
    await activateDocument(page, "MULTI_VEC");
    const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
    await dialog.getByTestId("assembly-row-activate-0").click();
    await dialog
      .getByTestId("assembly-row-source-0")
      .selectOption(await optionValueFor(dialog, "assembly-row-source-0", MULTI_INSERTS[0].name));
    await resize(app, page, { width: 960, height: 640 });
    await dialog.getByTestId("assembly-fragment-workspace-sequence").click();
    await expect(dialog.getByTestId("assembly-fragment-workspace")).toHaveAttribute(
      "data-view",
      "sequence",
    );

    // The Sequence view is OVE's RowView, not the linear map's LinearView.
    // Its in-feature text is the row's annotation label, so the map-only
    // duplicate-label rule must not suppress it.
    const innerLabels = dialog
      .getByTestId("assembly-fragment-workspace-canvas")
      .locator(".veRowView .veRowViewFeaturesContainer text.veLabelText");
    await expect.poll(async () => innerLabels.count(), { timeout: 10_000 }).toBeGreaterThan(0);
    const facts = await innerLabels.evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          text: (node.textContent ?? "").trim(),
          display: style.display,
          visibility: style.visibility,
          width: rect.width,
          height: rect.height,
        };
      }),
    );
    const visible = facts.filter(
      (entry) =>
        entry.display !== "none" &&
        entry.visibility !== "hidden" &&
        entry.width > 0 &&
        entry.height > 0,
    );
    expect(
      visible.length,
      `Sequence inner feature text is drawn: ${JSON.stringify(facts)}`,
    ).toBeGreaterThan(0);
    expect(
      visible.some((entry) => entry.text.startsWith("MULTI_A")),
      `the named feature is drawn in the Sequence view: ${JSON.stringify(visible)}`,
    ).toBe(true);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/* ------------------------------------------------------------------------- *
 * Restriction Product composition
 * ------------------------------------------------------------------------- */

/** Open PUC19, choose EcoRI+BamHI, digest one fragment, and open Insert Fragment. */
async function openRestrictionProduct(
  page: Page,
  app: ElectronApplication,
): Promise<{ readonly dialog: Locator; readonly fragmentName: string }> {
  await openThroughSeam(page, app, PUC19_FIXTURE, 1);

  await page.keyboard.press("Control+e");
  const picker = page.getByTestId("enzyme-picker-dialog");
  await expect(picker).toBeVisible();
  await picker.getByTestId("enzyme-picker-select-none").click();
  for (const enzyme of ["EcoRI", "BamHI"]) {
    await picker.getByTestId("enzyme-picker-search").fill(enzyme);
    await picker.getByRole("checkbox", { name: new RegExp(`^${enzyme} \\(`, "u") }).check();
  }
  await picker.getByTestId("enzyme-picker-search").fill("");
  await picker.getByTestId("enzyme-picker-done").click();
  await expect(picker).toHaveCount(0);

  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  await page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: /^Digest into Fragments/u })
    .click();
  const digest = page.getByTestId("digest-dialog");
  await expect(digest).toBeVisible();
  await digest
    .getByTestId("digest-fragment-table")
    .getByTestId("digest-fragment-table-row")
    .first()
    .click();
  await digest.getByTestId("digest-create").click();
  await expect(digest).toHaveCount(0);
  const fragmentName = (await page.getByTestId("document-tab").nth(1).innerText()).trim();
  await page.getByTestId("document-tab").nth(0).click();
  await expect(page.getByTestId("document-tab").nth(0)).toHaveAttribute("aria-selected", "true");

  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  await page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: /^Insert Fragment…/u })
    .click();
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();

  const firstCut = dialog.getByTestId("cloning-vector-first-cut");
  const secondCut = dialog.getByTestId("cloning-vector-second-cut");
  const firstValue = await firstCut.locator("option").nth(1).getAttribute("value");
  if (firstValue === null) throw new Error("the vector has no first cut option");
  await firstCut.selectOption(firstValue);
  const secondValue = await secondCut.locator("option").nth(1).getAttribute("value");
  if (secondValue === null) throw new Error("the vector has no second cut option");
  await secondCut.selectOption(secondValue);
  await dialog.getByRole("tab", { name: "Fragment", exact: true }).click();
  await dialog.getByTestId("cloning-insert-add").click();
  const insertSelect = dialog.getByTestId("cloning-insert-document");
  const insertValue = await insertSelect.evaluate((element, wanted) => {
    const options = [...(element as HTMLSelectElement).options];
    return (
      options.find((option) => (option.textContent ?? "").trim().startsWith(`${wanted} (`))
        ?.value ?? ""
    );
  }, fragmentName);
  if (insertValue === "") throw new Error("the digest fragment is not offered as an insert source");
  await insertSelect.selectOption(insertValue);
  await expect(dialog.getByTestId("cloning-fragment-workspace-canvas")).toBeVisible();
  await dialog.getByRole("tab", { name: "Product", exact: true }).click();
  return { dialog, fragmentName };
}

const SHARED_SCHEMATIC_TARGETS = [
  '[data-testid="cloning-reaction-overview"]',
  ".cloning-cell__title",
  ".reaction-schematic",
  ".reaction-schematic__caption",
  ".reaction-schematic__reaction",
  ".reaction-schematic__product-legend",
  ".reaction-schematic__product-name",
  ".reaction-schematic__product-length",
  ".reaction-schematic__source-name",
  ".reaction-schematic__source-length",
  ".reaction-schematic__source-strand",
  ".cloning-junctions",
  ".cloning-junction",
  ".assembly-junction__overview",
  ".assembly-junction-list",
  ".assembly-junction",
] as const;

const SHARED_READINESS_TARGETS = [
  '[data-testid="cloning-readiness"]',
  '[data-testid="cloning-product-summary"]',
  ".cloning-cell__title",
  ".modal__footer",
  '[data-testid="cloning-product-name"]',
  '[data-testid="cloning-product-create"]',
  ".cloning-footer__action",
] as const;

interface SharedCellFit {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly overflowX: number;
  readonly overflowY: number;
  readonly insideViewport: boolean;
  readonly clipped: readonly string[];
}

/**
 * One shared-shell cell as laid out: its own scroll overflow, whether every
 * required descendant fits inside the cell and its clipping ancestors, and (at
 * desktop) whether the whole cell stays inside the viewport.
 */
async function sharedCellFit(
  dialog: Locator,
  cellTestId: string,
  targets: readonly string[],
): Promise<SharedCellFit> {
  return dialog.getByTestId(cellTestId).evaluate(
    // eslint-disable-next-line complexity, project/cognitive-complexity -- one renderer-side cell and ancestor-clipping audit
    (cell, selectors) => {
      const cellRect = cell.getBoundingClientRect();
      const left = cellRect.left + cell.clientLeft;
      const top = cellRect.top + cell.clientTop;
      const right = left + cell.clientWidth;
      const bottom = top + cell.clientHeight;
      const nameOf = (element: HTMLElement): string => {
        const id = element.getAttribute("data-testid");
        if (id !== null && id !== "") return id;
        const className =
          typeof element.className === "string"
            ? (element.className.trim().split(/\s+/u)[0] ?? "")
            : "";
        return className === "" ? element.tagName.toLowerCase() : className;
      };
      const isVisible = (element: HTMLElement): boolean => {
        if (element.closest(".visually-hidden") !== null) return false;
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const clipped: string[] = [];
      for (const selector of selectors) {
        for (const element of [...cell.querySelectorAll<HTMLElement>(selector)]) {
          if (!isVisible(element)) continue;
          const rect = element.getBoundingClientRect();
          if (
            rect.left < left - 1 ||
            rect.right > right + 1 ||
            rect.top < top - 1 ||
            rect.bottom > bottom + 1
          ) {
            clipped.push(`${nameOf(element)} clipped by ${cellTestId}`);
            continue;
          }
          for (
            let parent = element.parentElement;
            parent !== null && parent !== cell;
            parent = parent.parentElement
          ) {
            const parentStyle = getComputedStyle(parent);
            if (parentStyle.overflowX === "visible" && parentStyle.overflowY === "visible") {
              continue;
            }
            const parentRect = parent.getBoundingClientRect();
            const parentLeft = parentRect.left + parent.clientLeft;
            const parentTop = parentRect.top + parent.clientTop;
            const parentRight = parentLeft + parent.clientWidth;
            const parentBottom = parentTop + parent.clientHeight;
            if (
              rect.left < parentLeft - 1 ||
              rect.right > parentRight + 1 ||
              rect.top < parentTop - 1 ||
              rect.bottom > parentBottom + 1
            ) {
              clipped.push(`${nameOf(element)} clipped by ancestor ${nameOf(parent)}`);
              break;
            }
          }
        }
      }
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        overflowX: cell.scrollWidth - cell.clientWidth,
        overflowY: cell.scrollHeight - cell.clientHeight,
        insideViewport:
          left >= -1 &&
          top >= -1 &&
          right <= window.innerWidth + 1 &&
          bottom <= window.innerHeight + 1,
        clipped,
      };
    },
    [...targets],
  );
}

/** The required lower-left and readiness cells stay wholly contained without nested scroll. */
async function expectSharedCellFits(
  dialog: Locator,
  cellTestId: string,
  targets: readonly string[],
  context: string,
): Promise<void> {
  const facts = await sharedCellFit(dialog, cellTestId, targets);
  expect(
    facts.overflowY,
    `${context}: the cell owns no nested vertical scroll`,
  ).toBeLessThanOrEqual(1);
  expect(facts.overflowX, `${context}: the cell keeps horizontal fit`).toBeLessThanOrEqual(1);
  expect(facts.clipped, `${context}: required evidence is clipped`).toEqual([]);
  if (facts.viewport.width >= 1100) {
    expect(facts.insideViewport, `${context}: the cell stays inside the viewport`).toBe(true);
  }
}

interface SharedShellChrome {
  readonly reference: boolean;
  readonly centeredTabs: boolean;
  readonly helpCount: number;
  readonly helpLabel: string;
}

/** One shared shell's centered workflow navigation and single help disclosure. */
async function sharedShellChrome(dialog: Locator): Promise<SharedShellChrome> {
  // eslint-disable-next-line complexity -- one renderer-side chrome audit for tabs and help disclosure
  return dialog.evaluate((root) => {
    const tabs = root.querySelector<HTMLElement>(".assembly-wizard__tabs");
    const tabButtons = [...(tabs?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const strip = tabs?.getBoundingClientRect() ?? null;
    const stripLeft = strip === null ? null : strip.left + (tabs?.clientLeft ?? 0);
    const stripRight =
      strip === null || stripLeft === null ? null : stripLeft + (tabs?.clientWidth ?? 0);
    const groupLeft =
      tabButtons.length === 0
        ? null
        : Math.min(...tabButtons.map((button) => button.getBoundingClientRect().left));
    const groupRight =
      tabButtons.length === 0
        ? null
        : Math.max(...tabButtons.map((button) => button.getBoundingClientRect().right));
    const details = [...root.querySelectorAll<HTMLDetailsElement>(".assembly-modal__hint")];
    return {
      reference: root.classList.contains("assembly-modal--reference"),
      centeredTabs:
        stripLeft !== null &&
        stripRight !== null &&
        groupLeft !== null &&
        groupRight !== null &&
        groupLeft >= stripLeft - 1 &&
        groupRight <= stripRight + 1 &&
        Math.abs((stripLeft + stripRight) / 2 - (groupLeft + groupRight) / 2) <= 4,
      helpCount: details.length,
      helpLabel: details[0]?.querySelector("summary")?.textContent?.trim() ?? "",
    };
  });
}

/** The one help disclosure, centered tabs and reference-shell opt-in per viewport. */
async function expectSharedShellChrome(dialog: Locator, context: string): Promise<void> {
  const facts = await sharedShellChrome(dialog);
  expect(facts.centeredTabs, `${context}: the workflow tabs stay centered`).toBe(true);
  expect(facts.helpCount, `${context}: one help disclosure renders`).toBe(1);
  expect(facts.helpLabel, `${context}: the help disclosure keeps its label`).toBe(
    "How this step works",
  );
  const width = await dialog.evaluate(() => window.innerWidth);
  expect(facts.reference, `${context}: reference shell applies above 1100 px`).toBe(width >= 1100);
}

interface SharedCreationFooter {
  readonly footerCount: number;
  readonly directFooter: boolean;
  readonly inValidationCell: boolean;
  readonly footerInViewport: boolean;
  readonly controls: readonly {
    readonly label: string;
    readonly insideFooter: boolean;
    readonly inViewport: boolean;
  }[];
  readonly actionsOverlap: boolean;
}

/** The product name, Cancel and Create controls in the shared creation footer. */
async function sharedCreationFooter(dialog: Locator): Promise<SharedCreationFooter> {
  // eslint-disable-next-line complexity -- one renderer-side creation footer audit
  return dialog.evaluate((root) => {
    const footers = [...root.querySelectorAll<HTMLElement>(".modal__footer")];
    const footer = footers[0] ?? null;
    const footerRect = footer?.getBoundingClientRect() ?? null;
    const direct = footer !== null && footer.parentElement === root;
    const inValidation =
      footer !== null && footer.closest<HTMLElement>('[data-quadrant="validation"]') !== null;
    const creation =
      footer?.querySelector<HTMLElement>('[data-testid="cloning-product-name"]') ?? null;
    const create =
      footer?.querySelector<HTMLElement>('[data-testid="cloning-product-create"]') ?? null;
    const cancel =
      footer === null
        ? null
        : ([...footer.querySelectorAll<HTMLButtonElement>("button")].find(
            (button) => (button.textContent ?? "").trim() === "Cancel",
          ) ?? null);
    const controls = [
      ["Product name", creation],
      ["Cancel", cancel],
      ["Create product", create],
    ] as const;
    const boxes = controls.map(([label, element]) => {
      if (element === null || footerRect === null) {
        return { label, insideFooter: false, inViewport: false, box: null };
      }
      const box = element.getBoundingClientRect();
      return {
        label,
        insideFooter:
          box.left >= footerRect.left - 1 &&
          box.right <= footerRect.right + 1 &&
          box.top >= footerRect.top - 1 &&
          box.bottom <= footerRect.bottom + 1,
        inViewport:
          box.left >= -1 &&
          box.top >= -1 &&
          box.right <= window.innerWidth + 1 &&
          box.bottom <= window.innerHeight + 1,
        box,
      };
    });
    const cancelBox = boxes[1]?.box ?? null;
    const createBox = boxes[2]?.box ?? null;
    return {
      footerCount: footers.length,
      directFooter: direct,
      inValidationCell: inValidation,
      footerInViewport:
        footerRect !== null &&
        footerRect.left >= -1 &&
        footerRect.top >= -1 &&
        footerRect.right <= window.innerWidth + 1 &&
        footerRect.bottom <= window.innerHeight + 1,
      controls: boxes.map(({ label, insideFooter, inViewport }) => ({
        label,
        insideFooter,
        inViewport,
      })),
      actionsOverlap:
        cancelBox !== null &&
        createBox !== null &&
        cancelBox.left < createBox.right &&
        createBox.left < cancelBox.right &&
        cancelBox.top < createBox.bottom &&
        createBox.top < cancelBox.bottom,
    };
  });
}

/** Creation stays in the lower-right cell at desktop and pinned in the compact footer. */
async function expectSharedCreationFooter(dialog: Locator, context: string): Promise<void> {
  const facts = await sharedCreationFooter(dialog);
  const width = await dialog.evaluate(() => window.innerWidth);
  expect(facts.footerCount, `${context}: one creation footer renders`).toBe(1);
  expect(facts.footerInViewport, `${context}: the creation footer stays on screen`).toBe(true);
  if (width >= 1100) {
    expect(facts.inValidationCell, `${context}: creation sits in the lower-right cell`).toBe(true);
    expect(facts.directFooter, `${context}: no full-width external footer renders`).toBe(false);
  } else {
    expect(facts.directFooter, `${context}: compact creation is the pinned modal footer`).toBe(
      true,
    );
  }
  for (const control of facts.controls) {
    expect(control.insideFooter, `${context}: ${control.label} stays inside the footer`).toBe(true);
    expect(control.inViewport, `${context}: ${control.label} stays on screen`).toBe(true);
  }
  expect(facts.actionsOverlap, `${context}: Cancel and Create do not overlap`).toBe(false);
}

/** The label/value pairs one FactList rendered, in reading order. */
async function factRows(
  dialog: Locator,
  testId: string,
): Promise<readonly (readonly [string, string])[]> {
  const rows = dialog.getByTestId(testId).locator(".cloning-fact");
  return rows.evaluateAll((nodes) =>
    nodes.map((node) => [
      (node.querySelector("dt")?.textContent ?? "").trim(),
      (node.querySelector("dd")?.textContent ?? "").trim(),
    ]),
  );
}

interface PickerFacts {
  readonly cell: {
    readonly clientWidth: number;
    readonly scrollWidth: number;
    readonly overflowPx: number;
    readonly right: number;
  };
  readonly select: {
    readonly width: number;
    readonly clientWidth: number;
    readonly scrollWidth: number;
    readonly rightInCell: boolean;
    readonly optionCount: number;
    readonly value: string;
    readonly selectedLabel: string;
  } | null;
  readonly maxChildRight: number;
  readonly actionsRightInCell: boolean | null;
}

/** One assembly config cell and its source picker, as the browser laid them out. */
async function configPickerFacts(
  dialog: Locator,
  cellTestId: string,
  selectTestId: string,
): Promise<PickerFacts> {
  return dialog.getByTestId(cellTestId).evaluate((cell, sourceTestId) => {
    const cellRect = cell.getBoundingClientRect();
    const select = cell.querySelector<HTMLSelectElement>(`select[data-testid="${sourceTestId}"]`);
    const selectRect = select?.getBoundingClientRect();
    const children = [...cell.querySelectorAll<HTMLElement>("*")];
    const maxChildRight = Math.max(
      cellRect.right,
      ...children.map((element) => element.getBoundingClientRect().right),
    );
    const actions = cell.querySelector<HTMLElement>('[data-testid^="assembly-source-ports"]');
    const actionsRect = actions?.getBoundingClientRect();
    const selectedOption = select?.selectedOptions[0];
    return {
      cell: {
        clientWidth: cell.clientWidth,
        scrollWidth: cell.scrollWidth,
        overflowPx: cell.scrollWidth - cell.clientWidth,
        right: cellRect.right,
      },
      select:
        select === undefined || selectRect === undefined
          ? null
          : {
              width: selectRect.width,
              clientWidth: select.clientWidth,
              scrollWidth: select.scrollWidth,
              rightInCell: selectRect.right <= cellRect.right + 1,
              optionCount: select.options.length,
              value: select.value,
              selectedLabel: (selectedOption?.textContent ?? "").trim(),
            },
      maxChildRight,
      actionsRightInCell:
        actionsRect === undefined ? null : actionsRect.right <= cellRect.right + 1,
    };
  }, selectTestId);
}

/** The first number in a published length or position label. */
function lengthOf(text: string): number {
  return Number(text.replace(/[^0-9]/gu, ""));
}

interface CompactLinearMapFacts {
  readonly topology: string | null;
  readonly view: string | null;
  readonly cellHeight: number;
  readonly workspaceHeight: number;
  readonly canvasHeight: number;
  readonly canvasWidth: number;
}

/** VF06C compact linear source map bounds, including its real drawn canvas. */
async function compactLinearMapFacts(dialog: Locator): Promise<CompactLinearMapFacts | null> {
  return dialog.evaluate((root) => {
    const cell = root.querySelector<HTMLElement>('[data-testid="assembly-quad-fragments-dna"]');
    const workspace = root.querySelector<HTMLElement>(
      '[data-testid="assembly-fragment-workspace"]',
    );
    const canvas = root.querySelector<HTMLElement>(
      '[data-testid="assembly-fragment-workspace-canvas"]',
    );
    if (cell === null || workspace === null || canvas === null) return null;
    const canvasBox = canvas.getBoundingClientRect();
    const workspaceBox = workspace.getBoundingClientRect();
    return {
      topology: canvas.getAttribute("data-workspace-topology"),
      view: canvas.getAttribute("data-workspace-view"),
      cellHeight: cell.getBoundingClientRect().height,
      workspaceHeight: workspaceBox.height,
      canvasHeight: canvasBox.height,
      canvasWidth: canvasBox.width,
    };
  });
}

function expectCompactLinearMap(facts: CompactLinearMapFacts | null): void {
  expect(facts, "the compact linear source map measures").not.toBeNull();
  if (facts === null) return;
  expect(facts.topology, "the source map is linear").toBe("linear");
  expect(facts.view, "the Map view is active").toBe("map");
  expect(
    facts.cellHeight,
    "the compact linear map cell trims its excess height",
  ).toBeLessThanOrEqual(170);
  expect(
    facts.canvasHeight,
    "the compact linear map keeps a real drawn canvas",
  ).toBeGreaterThanOrEqual(100);
  expect(facts.canvasWidth, "the compact linear map keeps its full width").toBeGreaterThan(300);
}

/**
 * The ready Product overview's reaction composition: the published sources and
 * product silhouette are real graphics, and the join labels are not repeated
 * beside the caller's summary rows while their evidence stays in the document.
 */
// eslint-disable-next-line complexity -- one end-to-end composition assertion measures silhouette and marker geometry
async function expectReactionComposition(dialog: Locator): Promise<void> {
  const reaction = dialog.getByTestId("cloning-schematic-reaction");
  await expect(reaction).toBeVisible();
  const product = dialog.getByTestId("cloning-schematic-product");
  await expect(product).toBeVisible();
  await expect(product.locator(".reaction-schematic__figure")).toHaveAttribute(
    "data-placement",
    "published",
  );
  const productShape = await product
    .locator(".reaction-schematic__product-shape")
    .first()
    .boundingBox();
  expect(productShape?.width ?? 0, "the product silhouette is a real graphic").toBeGreaterThan(60);
  const reactionBox = await reaction.boundingBox();
  expect(reactionBox?.height ?? 0, "the composition fills the cell").toBeGreaterThan(100);
  // Both occurrences are present in source and product order with the shared
  // occurrence classes; the product segments carry their published windows.
  await expect(reaction.locator(".reaction-schematic__occ--0").first()).toBeVisible();
  await expect(reaction.locator(".reaction-schematic__occ--1").first()).toBeVisible();
  await expect(product.locator(".reaction-schematic__product-segment").first()).toBeVisible();
  await expect(dialog.getByTestId("cloning-schematic-product-contributions")).toContainText(
    /PUC19|SYNPUC19|fragment/i,
  );
  // Positioned join markers are the visible schematic controls; close boundary
  // labels stay distinct instead of sharing one colliding box.
  const firstMarker = dialog.getByTestId("cloning-schematic-join-junction-0");
  const secondMarker = dialog.getByTestId("cloning-schematic-join-junction-1");
  await expect(firstMarker).toBeVisible();
  await expect(secondMarker).toBeVisible();
  const firstBox = await firstMarker.boundingBox();
  const secondBox = await secondMarker.boundingBox();
  expect(firstBox, "the first positioned join marker renders").not.toBeNull();
  expect(secondBox, "the second positioned join marker renders").not.toBeNull();
  if (firstBox !== null && secondBox !== null) {
    const overlapX =
      firstBox.x < secondBox.x + secondBox.width && secondBox.x < firstBox.x + firstBox.width;
    const overlapY =
      firstBox.y < secondBox.y + secondBox.height && secondBox.y < firstBox.y + firstBox.height;
    expect(overlapX && overlapY, "closely spaced join labels do not collide").toBe(false);
    for (const [label, box] of [
      ["first", firstBox],
      ["second", secondBox],
    ] as const) {
      expect(box.x, `the ${label} join label stays inside the reaction row`).toBeGreaterThanOrEqual(
        (reactionBox?.x ?? Number.POSITIVE_INFINITY) - 1,
      );
      expect(
        box.x + box.width,
        `the ${label} join label stays inside the reaction row`,
      ).toBeLessThanOrEqual((reactionBox?.x ?? 0) + (reactionBox?.width ?? 0) + 1);
      expect(box.y, `the ${label} join label stays inside the reaction row`).toBeGreaterThanOrEqual(
        (reactionBox?.y ?? Number.POSITIVE_INFINITY) - 1,
      );
      expect(
        box.y + box.height,
        `the ${label} join label stays inside the reaction row`,
      ).toBeLessThanOrEqual((reactionBox?.y ?? 0) + (reactionBox?.height ?? 0) + 1);
    }
  }
  await expect(dialog.getByTestId("cloning-schematic-markers")).toHaveCount(0);
}

async function expectRestrictionProductMapAndReadiness(
  dialog: Locator,
  productLength: number,
): Promise<void> {
  const productLengthText = `${productLength.toLocaleString("en-US")} bp`;
  await expect(dialog.getByTestId("cloning-product-summary")).toContainText(productLengthText);
  await expect(dialog.getByTestId("cloning-junction-compatibility")).toHaveText(
    "2 compatible junctions",
  );
  await expect(dialog.getByTestId("cloning-product-workspace-title")).toContainText(
    productLengthText,
  );
  const mapCallouts = dialog
    .getByTestId("cloning-product-workspace-canvas")
    .locator(".map-marker-callout");
  await expect(mapCallouts).toHaveCount(2);
  const calloutBoxes = await mapCallouts.evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height, text: node.textContent };
    }),
  );
  expect(calloutBoxes.map((box) => box.text?.trim()).sort()).toEqual(["J1", "J2"]);
  const [firstCallout, secondCallout] = calloutBoxes;
  if (firstCallout !== undefined && secondCallout !== undefined) {
    const overlapX =
      firstCallout.x < secondCallout.x + secondCallout.width &&
      secondCallout.x < firstCallout.x + firstCallout.width;
    const overlapY =
      firstCallout.y < secondCallout.y + secondCallout.height &&
      secondCallout.y < firstCallout.y + firstCallout.height;
    expect(overlapX && overlapY, "closely spaced map junction callouts stay legible").toBe(false);
  }
  await expectCalloutLeadersMatchDrawnCarets(
    dialog,
    "cloning-product-workspace-canvas",
    "circular",
  );
}

for (const viewport of [
  { label: "1280x800", size: { width: 1280, height: 800 } },
  { label: "1280x900", size: { width: 1280, height: 900 } },
  { label: "1600x1000", size: { width: 1600, height: 1000 } },
  { label: "960x640", size: { width: 960, height: 640 } },
] as const) {
  test(`${viewport.label} light: restriction Product groups the published parts and junctions`, async () => {
    const root = createWorkspaceRoot();
    const { app, page } = await launchApp(root, "light");
    try {
      await resize(app, page, viewport.size);
      const { dialog, fragmentName } = await openRestrictionProduct(page, app);
      await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "ready");

      const configuration = await factRows(dialog, "cloning-configuration");
      expect(configuration.map(([label]) => label)).toEqual(["Vector", "Fragment 1"]);
      expect(configuration[0]?.[1], "the vector keeps its own document name").toContain("PUC19");
      expect(configuration[1]?.[1], "the insert keeps its own document name").toBe(fragmentName);

      const prepared = await factRows(dialog, "cloning-prepared-dna");
      expect(prepared.map(([label]) => label)).toEqual(["Retained backbone", "Insert"]);
      const backbone = lengthOf(prepared[0]?.[1] ?? "");
      const insertLength = lengthOf(prepared[1]?.[1] ?? "");
      const productLength = lengthOf(
        (await dialog.getByTestId("cloning-product-length").innerText()).trim(),
      );
      expect(backbone, "the retained backbone is a published length").toBeGreaterThan(0);
      expect(insertLength, "the insert is a published length").toBeGreaterThan(0);
      expect(backbone + insertLength, "prepared lengths add up to the product length").toBe(
        productLength,
      );

      const output = await factRows(dialog, "cloning-output");
      expect(output.map(([label]) => label)).toEqual(["New DNA document"]);
      expect(output[0]?.[1], "the output names the product document").toContain(fragmentName);

      const junctions = dialog
        .getByTestId("cloning-junction-overview")
        .locator("article.assembly-junction");
      await expect(
        junctions,
        "a single circular insert publishes one internal and one closing join",
      ).toHaveCount(2);
      await expect(junctions.nth(0)).toContainText("Junction 1");
      await expect(junctions.nth(0)).toContainText("→");
      await expect(junctions.nth(1)).toContainText("Junction 2");
      await expect(junctions.nth(1)).toContainText("circular closing join");

      await expectReactionComposition(dialog);
      await expectRestrictionProductMapAndReadiness(dialog, productLength);
      await expectSharedShellChrome(dialog, `${viewport.label} restriction Product`);
      await expectSharedCreationFooter(dialog, `${viewport.label} restriction Product`);
      await expectSharedCellFits(
        dialog,
        "cloning-quad-product-schematic",
        SHARED_SCHEMATIC_TARGETS,
        `${viewport.label} restriction Product schematic`,
      );
      await expectSharedCellFits(
        dialog,
        "cloning-quad-product-readiness",
        SHARED_READINESS_TARGETS,
        `${viewport.label} restriction Product readiness`,
      );

      const config = dialog.getByTestId("cloning-quad-product-config");
      await expect
        .poll(() => config.evaluate((node) => node.scrollWidth - node.clientWidth))
        .toBeLessThanOrEqual(1);
      const productCanvas = dialog.getByTestId("cloning-product-workspace-canvas");
      await expect(productCanvas).toBeVisible();
      await expect(productCanvas).toHaveAttribute("data-marker-count", "2");
      await expect(productCanvas).toHaveAttribute("data-highlight-ranges", "3");
      await expect(dialog.getByTestId("cloning-product-create")).toBeEnabled();

      const facts = {
        viewport: viewport.size,
        configuration,
        prepared,
        output,
        junctions: await junctions.evaluateAll((nodes) =>
          nodes.map((node) => (node.textContent ?? "").replace(/\s+/gu, " ").trim()),
        ),
        productLength,
      };
      await capture(`${viewport.label}-light-restriction-product`, dialog, facts);

      // V08: the same shared shell hosts the Fragment step's reaction overview
      // with the tiny contribution callout and both junction rows contained.
      await dialog.getByRole("tab", { name: "Fragment", exact: true }).click();
      await expect(dialog.getByTestId("cloning-reaction-overview")).toBeVisible();
      await expectSharedShellChrome(dialog, `${viewport.label} restriction Fragment`);
      await expectSharedCreationFooter(dialog, `${viewport.label} restriction Fragment`);
      await expectSharedCellFits(
        dialog,
        "cloning-quad-fragment-schematic",
        SHARED_SCHEMATIC_TARGETS,
        `${viewport.label} restriction Fragment schematic`,
      );
      await expectSharedCellFits(
        dialog,
        "cloning-quad-fragment-readiness",
        SHARED_READINESS_TARGETS,
        `${viewport.label} restriction Fragment readiness`,
      );
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

test("1280x800 dark: restriction Product keeps the grouped facts readable", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root, "dark");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    const { dialog, fragmentName } = await openRestrictionProduct(page, app);
    await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "ready");
    // The same rows as the light pass, in the dark theme's own tokens.
    await expect(dialog.getByTestId("cloning-prepared-dna")).toContainText("Retained backbone");
    await expect(dialog.getByTestId("cloning-output")).toContainText(fragmentName);
    await expect(
      dialog.getByTestId("cloning-junction-overview").locator("article.assembly-junction"),
    ).toHaveCount(2);
    await expectReactionComposition(dialog);
    const facts = {
      viewport: { width: 1280, height: 800 },
      config: (await dialog.getByTestId("cloning-quad-product-config").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      overview: (await dialog.getByTestId("cloning-reaction-overview").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
    };
    await capture("1280x800-dark-restriction-product", dialog, facts);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/* ------------------------------------------------------------------------- *
 * Assembly source pickers with a long-named document open
 * ------------------------------------------------------------------------- */

test("1280x800 light: a long open document name keeps the assembly source pickers inside their column", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeMultiFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    // The restriction fixture leaves its long-named digest product open.
    const { dialog: cloning, fragmentName } = await openRestrictionProduct(page, app);
    expect(fragmentName.length, "the open digest product has the long name").toBeGreaterThan(24);
    await page.keyboard.press("Escape");
    await expect(cloning).toHaveCount(0);
    // A short-named Gibson source shares the same open-document set.
    await openThroughSeam(page, app, fixtures.inserts[0], 3);
    await page.getByTestId("document-tab").nth(0).click();

    const dialog = await openGibsonAssembly(page);
    await expect(dialog.getByTestId("assembly-vector-source")).toHaveValue(/.+/u);
    const vector = await configPickerFacts(
      dialog,
      "assembly-quad-vector-config",
      "assembly-vector-source",
    );
    await capture("1280x800-light-long-source-vector", dialog, vector);

    await dialog.getByTestId("assembly-tab-fragments").click();
    if ((await dialog.getByTestId("assembly-row-source-0").count()) === 0) {
      await dialog.getByTestId("assembly-add-document").click();
    }
    await chooseRowSource(dialog, 0, "MULTI_A");
    const fragment = await configPickerFacts(
      dialog,
      "assembly-quad-fragments-config",
      "assembly-row-source-0",
    );
    const rangeFrom = await dialog.getByTestId("assembly-row-range-0-from").boundingBox();
    await capture("1280x800-light-long-source-fragment", dialog, { vector, fragment, rangeFrom });

    // The compact config padding left this range input 23.4 px tall, below the
    // 24 px pointer-target floor the axe sweep flags; keep it at the floor in
    // the same real editor.
    expect(
      rangeFrom?.height ?? 0,
      "the range input meets the 24 px target floor",
    ).toBeGreaterThanOrEqual(24);

    // The closed native picker is sized by its longest open option; it must
    // not widen the config column or push the source actions out of it.
    for (const [step, facts] of [
      ["Vector", vector],
      ["Fragment", fragment],
    ] as const) {
      expect(facts.select, `${step} renders a source picker`).not.toBeNull();
      expect(
        facts.cell.overflowPx,
        `${step} config overflow: ${JSON.stringify(facts)}`,
      ).toBeLessThanOrEqual(1);
      expect(facts.maxChildRight - facts.cell.right, `${step} child overflow`).toBeLessThanOrEqual(
        1,
      );
      expect(facts.select?.rightInCell, `${step} closed select fits`).toBe(true);
      expect(facts.select?.optionCount ?? 0, `${step} options stay available`).toBeGreaterThan(1);
      expect(facts.select?.value, `${step} selection is preserved`).not.toBe("");
      expect(facts.actionsRightInCell ?? true, `${step} source actions stay in the cell`).toBe(
        true,
      );
    }
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/* ------------------------------------------------------------------------- *
 * Gibson Vector first-view configuration controls
 * ------------------------------------------------------------------------- */

interface VectorConfigControlFacts {
  readonly testId: string;
  readonly present: boolean;
  readonly height: number;
  readonly insideCell: boolean;
  readonly insideViewport: boolean;
  readonly hit: boolean;
}

interface VectorConfigFacts {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly cell: {
    readonly clientWidth: number;
    readonly scrollWidth: number;
    readonly clientHeight: number;
    readonly scrollHeight: number;
    readonly overflowX: string;
    readonly overflowY: string;
    readonly rect: {
      readonly left: number;
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
    };
  };
  readonly body: {
    readonly clientHeight: number;
    readonly scrollHeight: number;
    readonly overflowY: string;
  };
  readonly documentHorizontalOverflow: boolean;
  readonly controls: readonly VectorConfigControlFacts[];
}

/** Measure the Vector configuration cell and named controls as first painted. */
async function vectorConfigFacts(
  dialog: Locator,
  controlIds: readonly string[],
): Promise<VectorConfigFacts> {
  return dialog.evaluate((root, ids) => {
    const cell = root.querySelector<HTMLElement>('[data-testid="assembly-quad-vector-config"]');
    if (cell === null) throw new Error("the Vector configuration cell is not mounted");
    const body = root.querySelector<HTMLElement>(".modal__body");
    if (body === null) throw new Error("the assembly modal body is not mounted");
    const cellStyle = getComputedStyle(cell);
    const bodyStyle = getComputedStyle(body);
    const cellRect = cell.getBoundingClientRect();
    // eslint-disable-next-line complexity -- one DOM geometry audit for the named controls
    const controls = ids.map((testId) => {
      const element = root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      if (element === null) {
        return {
          testId,
          present: false,
          height: 0,
          insideCell: false,
          insideViewport: false,
          hit: false,
        };
      }
      const rect = element.getBoundingClientRect();
      const center = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return {
        testId,
        present: true,
        height: rect.height,
        insideCell:
          rect.width > 0 &&
          rect.height > 0 &&
          rect.left >= cellRect.left - 1 &&
          rect.right <= cellRect.right + 1 &&
          rect.top >= cellRect.top - 1 &&
          rect.bottom <= cellRect.bottom + 1,
        insideViewport:
          rect.width > 0 &&
          rect.height > 0 &&
          rect.left >= -1 &&
          rect.right <= window.innerWidth + 1 &&
          rect.top >= -1 &&
          rect.bottom <= window.innerHeight + 1,
        hit:
          center !== null &&
          (center === element || element.contains(center) || center.contains(element)),
      };
    });
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      cell: {
        clientWidth: cell.clientWidth,
        scrollWidth: cell.scrollWidth,
        clientHeight: cell.clientHeight,
        scrollHeight: cell.scrollHeight,
        overflowX: cellStyle.overflowX,
        overflowY: cellStyle.overflowY,
        rect: {
          left: cellRect.left,
          top: cellRect.top,
          right: cellRect.right,
          bottom: cellRect.bottom,
        },
      },
      body: {
        clientHeight: body.clientHeight,
        scrollHeight: body.scrollHeight,
        overflowY: bodyStyle.overflowY,
      },
      documentHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      controls,
    };
  }, controlIds);
}

const VECTOR_FIRST_VIEW_CONTROLS = [
  "assembly-vector-source",
  "assembly-gibson-linearization-restriction",
  "assembly-gibson-linearization-pcr",
  "assembly-gibson-linearization-direct",
  "assembly-gibson-enzyme",
  "assembly-gibson-enzyme-2",
  "assembly-gibson-site",
  "assembly-vector-orientation",
  "assembly-intent-topology-circular",
  "assembly-intent-topology-linear",
  "assembly-vector-source-details-summary",
  "assembly-vector-plan-details-summary",
  "assembly-vector-secondary-details-summary",
] as const;

/** A native disclosure summary keeps its visible marker, 24 px box and focus ring. */
async function expectNativeDisclosureSummary(summary: Locator, label: string): Promise<void> {
  const facts = await summary.evaluate((element) => {
    const style = getComputedStyle(element);
    const marker = getComputedStyle(element, "::marker");
    return {
      display: style.display,
      listStyleType: style.listStyleType,
      markerContent: marker.content,
      height: element.getBoundingClientRect().height,
    };
  });
  expect(facts.height, `${label} meets the 24 px target floor`).toBeGreaterThanOrEqual(24);
  expect(facts.display, `${label} keeps its native disclosure marker`).toBe("list-item");
  expect(facts.listStyleType, `${label} does not suppress the marker`).not.toBe("none");
  expect(facts.markerContent, `${label} has a generated marker`).not.toBe("none");
}

function expectVectorControlsInFirstView(facts: VectorConfigFacts): void {
  expect(
    facts.cell.scrollHeight - facts.cell.clientHeight,
    "the Vector config cell owns no nested vertical scroll",
  ).toBeLessThanOrEqual(1);
  expect(
    facts.cell.scrollWidth - facts.cell.clientWidth,
    "the Vector config cell keeps its horizontal fit",
  ).toBeLessThanOrEqual(1);
  expect(facts.documentHorizontalOverflow, "the dialog has no horizontal overflow").toBe(false);
  for (const control of facts.controls) {
    expect(control.present, `${control.testId} renders`).toBe(true);
    expect(control.height, `${control.testId} meets the 24 px target floor`).toBeGreaterThanOrEqual(
      24,
    );
    expect(
      control.insideCell,
      `${control.testId} stays inside the initial config cell (${JSON.stringify(control)})`,
    ).toBe(true);
    expect(control.insideViewport, `${control.testId} stays on screen`).toBe(true);
    expect(control.hit, `${control.testId} is under the pointer`).toBe(true);
  }
}

// UI contract, Shell and Vector: measure initial placement before any gesture
// can scroll a clipped control into view. Intersection includes overflow ancestors.
test("Gibson Vector opens with one map and creation inside the lower right", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    await openThroughSeam(page, app, PUC19_FIXTURE, 1);
    const dialog = await openGibsonAssembly(page);
    const config = dialog.getByTestId("assembly-quad-vector-config");
    await expect(dialog.getByTestId("assembly-vector-workspace-canvas")).toBeVisible();
    await nextFrame(page);
    const bounds = await config.evaluate((node) => {
      const { left, bottom, right } = node.getBoundingClientRect();
      return { left, bottom, right };
    });
    for (const id of ["assembly-product-name", "assembly-cancel", "assembly-product-create"]) {
      const control = dialog.getByTestId(id);
      await expect(control).toBeInViewport({ ratio: 1 });
      const rect = await control.evaluate((node) => {
        const { left, top, right } = node.getBoundingClientRect();
        return { left, top, right };
      });
      expect(rect.left, `${id} starts in the inspector column`).toBeGreaterThanOrEqual(
        bounds.left - 1,
      );
      expect(rect.right, `${id} stays inside the inspector`).toBeLessThanOrEqual(bounds.right + 1);
      expect(rect.top, `${id} sits below configuration`).toBeGreaterThanOrEqual(bounds.bottom - 1);
    }
    await expect(dialog.getByTestId("assembly-vector-preview")).not.toBeVisible();
    await expect(
      dialog.getByTestId("assembly-quad-vector-validation").getByRole("status"),
    ).toHaveCount(1);
    await dialog.getByTestId("assembly-cancel").click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("1280x800 light: Gibson Vector keeps source, method, site, orientation and intent in the first config view", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    await openThroughSeam(page, app, PUC19_FIXTURE, 1);
    await activateDocument(page, "SYNPUC19CV");
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue(/^SmaI:/u);
    await nextFrame(page);

    const facts = await vectorConfigFacts(dialog, VECTOR_FIRST_VIEW_CONTROLS);
    await capture("1280x800-light-gibson-vector-config", dialog, facts);
    expectVectorControlsInFirstView(facts);

    // Every published fact and control id remains reachable, with the
    // secondary source/plan/preparation facts behind native disclosures.
    await expect(dialog.getByTestId("assembly-gibson-enzyme")).toHaveValue("SmaI");
    await expect(dialog.getByTestId("assembly-vector-plan")).toContainText("Open at SmaI (415)");
    await expect(dialog.getByTestId("assembly-vector-source-inspector")).toContainText(
      "SYNPUC19CV",
    );
    await expect(dialog.getByTestId("assembly-vector-source-inspector")).toContainText("2,686 bp");
    await expect(dialog.getByTestId("assembly-vector-preparation")).toContainText(
      "Retained backbone",
    );
    await expect(dialog.getByTestId("assembly-vector-range-from")).toHaveCount(1);

    const sourceDetails = dialog.getByTestId("assembly-vector-source-details");
    const sourceSummary = dialog.getByTestId("assembly-vector-source-details-summary");
    const planDetails = dialog.getByTestId("assembly-vector-plan-details");
    const planSummary = dialog.getByTestId("assembly-vector-plan-details-summary");
    const secondaryDetails = dialog.getByTestId("assembly-vector-secondary-details");
    const secondarySummary = dialog.getByTestId("assembly-vector-secondary-details-summary");
    for (const [summary, label] of [
      [sourceSummary, "Source details"],
      [planSummary, "Preparation details"],
      [secondarySummary, "Range and preparation details"],
    ] as const) {
      await expectNativeDisclosureSummary(summary, label);
    }

    // Real pointer: the visible marker and label open and close the disclosure.
    await sourceSummary.click();
    await expect(sourceDetails).toHaveAttribute("open", "");
    await expect(dialog.getByTestId("assembly-vector-source-inspector")).toBeVisible();
    await sourceSummary.click();
    await expect(sourceDetails).not.toHaveAttribute("open", "");
    await expect(dialog.getByTestId("assembly-vector-source-inspector")).toBeHidden();

    // Keyboard: Tab lands on the summary with a visible focus ring, Space opens
    // and Enter closes.
    await dialog.getByTestId("assembly-gibson-linearization-direct").focus();
    await page.keyboard.press("Tab");
    await expect(planSummary).toBeFocused();
    const planFocus = await planSummary.evaluate((element) => {
      const style = getComputedStyle(element);
      return { outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) };
    });
    expect(planFocus.outlineStyle, "the focused disclosure shows a focus ring").not.toBe("none");
    expect(planFocus.outlineWidth, "the focus ring is visible").toBeGreaterThanOrEqual(2);
    await page.keyboard.press("Space");
    await expect(planDetails).toHaveAttribute("open", "");
    await expect(dialog.getByTestId("assembly-vector-plan")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(planDetails).not.toHaveAttribute("open", "");

    await secondarySummary.focus();
    await page.keyboard.press("Enter");
    await expect(secondaryDetails).toHaveAttribute("open", "");
    const rangeFrom = dialog.getByTestId("assembly-vector-range-from");
    await expect(rangeFrom).toBeVisible();
    await rangeFrom.focus();
    await expect(rangeFrom).toBeFocused();
    await expect(dialog.getByTestId("assembly-vector-preparation")).toContainText("Source");
    await secondarySummary.focus();
    await page.keyboard.press("Enter");
    await expect(secondaryDetails).not.toHaveAttribute("open", "");

    // PCR and direct modes keep their own controls and keyboard access even
    // though the selected capture is the restriction mode.
    await dialog.getByTestId("assembly-gibson-linearization-pcr").check();
    await expect(dialog.getByTestId("assembly-gibson-vector-pcr")).toBeVisible();
    const pcrFacts = await vectorConfigFacts(dialog, [
      "assembly-gibson-linearization-restriction",
      "assembly-gibson-linearization-pcr",
      "assembly-gibson-linearization-direct",
      "assembly-vector-plan-details-summary",
      "assembly-vector-orientation",
      "assembly-intent-topology-linear",
    ]);
    expectVectorControlsInFirstView(pcrFacts);
    // Shell contract: the sole blocker action is now in readiness, not config.
    await expect(dialog.getByTestId("assembly-gibson-vector-design")).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByTestId("assembly-gibson-vector-pcr-hint")).toContainText(
      "Amplify the vector",
    );

    await dialog.getByTestId("assembly-gibson-linearization-direct").click();
    await expect(dialog.getByTestId("assembly-gibson-direct-refusal")).toBeVisible();
    const directFacts = await vectorConfigFacts(dialog, [
      "assembly-gibson-linearization-restriction",
      "assembly-gibson-linearization-pcr",
      "assembly-gibson-linearization-direct",
      "assembly-vector-orientation",
      "assembly-intent-topology-circular",
    ]);
    expectVectorControlsInFirstView(directFacts);

    await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
    await expect(dialog.getByTestId("assembly-gibson-enzyme")).toHaveValue("SmaI");
    await resize(app, page, { width: 960, height: 640 });
    await nextFrame(page);
    const compact = await vectorConfigFacts(dialog, VECTOR_FIRST_VIEW_CONTROLS);
    expect(
      compact.cell.scrollHeight - compact.cell.clientHeight,
      "the compact Vector cell leaves scrolling to the body",
    ).toBeLessThanOrEqual(1);
    expect(compact.cell.overflowY, "the compact config cell does not clip its content").toBe(
      "visible",
    );
    expect(compact.cell.scrollWidth - compact.cell.clientWidth).toBeLessThanOrEqual(1);
    expect(compact.documentHorizontalOverflow).toBe(false);
    expect(compact.body.overflowY, "the compact body is the one scroll surface").toBe("auto");
    const body = dialog.locator(".modal__body");
    await ensureReachable(page, body, dialog.getByTestId("assembly-vector-orientation"), "wheel");
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

interface SupplementalPanelFacts {
  readonly testId: string;
  readonly visible: boolean;
  readonly insideViewport: boolean;
  readonly height: number;
  readonly text: string;
}

/** One lower-left workbench or required action as painted beside the first view. */
async function supplementalPanelFacts(
  dialog: Locator,
  testIds: readonly string[],
): Promise<readonly SupplementalPanelFacts[]> {
  return dialog.evaluate((root, ids) => {
    return ids.map((testId) => {
      const element = root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      if (element === null) {
        return { testId, visible: false, insideViewport: false, height: 0, text: "" };
      }
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        testId,
        visible:
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden",
        insideViewport:
          rect.top >= -1 &&
          rect.left >= -1 &&
          rect.bottom <= window.innerHeight + 1 &&
          rect.right <= window.innerWidth + 1,
        height: rect.height,
        text: (element.textContent ?? "").replace(/\s+/gu, " ").trim(),
      };
    });
  }, testIds);
}

test("1280x800 light: Gibson Vector replace-region first view keeps PCR and the required action reachable", async () => {
  const root = createWorkspaceRoot();
  const parity = writeParityFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    await openThroughSeam(page, app, parity.vector, 1);
    await activateDocument(page, PARITY_VECTOR_NAME);
    await selectFeatureThroughFind(page, "REMOVED_SPAN");
    const dialog = await openGibsonAssembly(page);
    await expect(dialog.getByTestId("assembly-gibson-linearization")).toHaveAttribute(
      "data-gibson-mode",
      "replace-region",
    );
    await expect(dialog.getByTestId("assembly-gibson-linearization-replace-region")).toBeChecked();
    await expect(dialog.getByTestId("assembly-vector-plan")).toContainText(
      `Replace ${String(REMOVED_START_ONE_BASED)}-${String(REMOVED_END_ONE_BASED)} (${String(
        REMOVED_LENGTH,
      )} bp)`,
    );
    await expect(dialog.getByTestId("assembly-gibson-vector-pcr")).toBeVisible();
    await expect(dialog.getByTestId("assembly-gibson-vector-design")).toBeVisible();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers-empty")).toBeVisible();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers-empty")).toContainText(
      "No vector pair is designed yet",
    );
    // D10: a missing pair keeps the same two visible workbench positions,
    // without enabling an editor or synthesizing any scientific values.
    const lowerLeft = dialog.getByTestId("assembly-quad-vector-schematic");
    for (const side of ["forward", "reverse"]) {
      const row = lowerLeft.locator(`[data-primer-side="${side}"]`);
      await expect(row).toBeInViewport({ ratio: 1 });
      await expect(row).toContainText(new RegExp(side, "iu"));
      await expect(row.getByRole("textbox")).toHaveCount(0);
    }
    await expect(dialog.getByTestId("assembly-vector-preview")).not.toBeVisible();
    // One design control in readiness, with the original keyboard focus hook.
    const remedy = dialog.getByRole("button", { name: "Design PCR primers", exact: true });
    await expect(remedy).toHaveCount(1);
    await expect(
      dialog
        .getByTestId("assembly-readiness-vector")
        .getByRole("button", { name: "Design PCR primers" }),
    ).toBeVisible();
    await nextFrame(page);

    const regionControls = [
      "assembly-vector-source",
      "assembly-gibson-linearization-restriction",
      "assembly-gibson-linearization-pcr",
      "assembly-gibson-linearization-replace-region",
      "assembly-gibson-linearization-direct",
      "assembly-vector-secondary-details-summary",
      "assembly-vector-orientation",
      "assembly-intent-topology-circular",
      "assembly-intent-topology-linear",
      "assembly-vector-plan-details-summary",
      "assembly-vector-source-details-summary",
    ] as const;
    const configFacts = await vectorConfigFacts(dialog, regionControls);
    const panelFacts = await supplementalPanelFacts(dialog, [
      "assembly-gibson-vector-primers-empty",
      "assembly-gibson-vector-design",
    ]);
    await capture("1280x800-light-gibson-vector-replace-region", dialog, {
      ...configFacts,
      panels: panelFacts,
      fixture: "synthetic gibson-parity pIDMv5K_synth, selected REMOVED_SPAN",
      mode: "replace-region",
    });
    expectVectorControlsInFirstView(configFacts);
    const rangeDetails = dialog.getByTestId("assembly-vector-secondary-details");
    const rangeSummary = dialog.getByTestId("assembly-vector-secondary-details-summary");
    await expect(rangeSummary).toContainText("Replace 89–796 · 708 bp");
    await expectNativeDisclosureSummary(rangeSummary, "Replace-region range details");
    await rangeSummary.click();
    await expect(rangeDetails).toHaveAttribute("open", "");
    await expect(dialog.getByTestId("assembly-vector-range-from")).toHaveValue("89");
    await expect(dialog.getByTestId("assembly-vector-range-to")).toHaveValue("796");
    await expect(dialog.getByTestId("assembly-vector-preparation")).toContainText(
      "Retained backbone",
    );
    await rangeSummary.click();
    await expect(rangeDetails).not.toHaveAttribute("open", "");
    for (const panel of panelFacts) {
      expect(panel.visible, `${panel.testId} is visible in the first view`).toBe(true);
      expect(panel.insideViewport, `${panel.testId} stays on screen`).toBe(true);
      expect(panel.text).not.toBe("");
    }
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/* ------------------------------------------------------------------------- *
 * Compact Product map and inspector strips
 * ------------------------------------------------------------------------- */

interface ProductStripFacts {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly bodyScrollTop: number;
  readonly bodyScrollable: boolean;
  readonly body: { readonly top: number; readonly bottom: number } | null;
  readonly workflowTabs: { readonly top: number; readonly bottom: number } | null;
  readonly inspectorTabs: { readonly top: number; readonly bottom: number } | null;
  readonly workflowTabHeight: number | null;
  readonly inspectorTabHeight: number | null;
  readonly previewFrame: {
    readonly clientHeight: number;
    readonly scrollHeight: number;
  } | null;
  readonly canvas: { readonly top: number; readonly bottom: number } | null;
  readonly horizontalOverflow: boolean;
}

/** The compact Product strips and the map's own frame, as laid out on screen. */
async function productStripFacts(dialog: Locator): Promise<ProductStripFacts> {
  return dialog.evaluate((root) => {
    const box = (element: Element | null): { top: number; bottom: number } | null => {
      if (element === null) return null;
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    };
    const frame = root.querySelector<HTMLElement>('[data-testid="assembly-product-preview-frame"]');
    const body = root.querySelector<HTMLElement>(".modal__body");
    const workflowTab = root.querySelector<HTMLElement>(
      ".assembly-wizard__tabs .og-tab, .assembly-wizard__tabs .assembly-wizard__tab",
    );
    const inspectorTab = root.querySelector<HTMLElement>(
      ".product-inspector .assembly-workspace__strip .og-tab",
    );
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      bodyScrollTop: body?.scrollTop ?? 0,
      bodyScrollable: body === null ? false : body.scrollHeight > body.clientHeight + 1,
      body: box(body),
      workflowTabs: box(root.querySelector(".assembly-wizard__tabs")),
      inspectorTabs: box(root.querySelector(".product-inspector .assembly-workspace__strip")),
      workflowTabHeight: workflowTab?.getBoundingClientRect().height ?? null,
      inspectorTabHeight: inspectorTab?.getBoundingClientRect().height ?? null,
      previewFrame:
        frame === null
          ? null
          : { clientHeight: frame.clientHeight, scrollHeight: frame.scrollHeight },
      canvas: box(root.querySelector('[data-testid="assembly-product-preview-canvas"]')),
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
}

/** The compact Product has one scroll surface and two strips that must not share a band. */
function expectCompactProductStrips(facts: ProductStripFacts): void {
  expect(facts.horizontalOverflow, "the compact Product has no horizontal overflow").toBe(false);
  expect(facts.bodyScrollable, "the compact Product uses the one body scroll surface").toBe(true);
  expect(facts.workflowTabs, "the step tabs render").not.toBeNull();
  expect(facts.inspectorTabs, "the Product inspector tabs render").not.toBeNull();
  expect(facts.body, "the compact scroll body renders").not.toBeNull();
  if (facts.workflowTabs === null || facts.inspectorTabs === null || facts.body === null) return;
  // Both sticky strips stay wholly on screen inside the visible body, the
  // workflow strip never starts above the body edge, and the inspector strip
  // pins below the real workflow strip height with no shared band.
  expect(
    facts.workflowTabs.top,
    "the workflow strip top stays on screen inside the body",
  ).toBeGreaterThanOrEqual(facts.body.top - 1);
  expect(facts.workflowTabs.top, "the workflow strip top is on screen").toBeGreaterThanOrEqual(-1);
  expect(
    facts.workflowTabs.bottom,
    "the workflow strip bottom stays on screen",
  ).toBeLessThanOrEqual(facts.viewport.height + 1);
  const inspectorBandGap = facts.inspectorTabs.top - facts.workflowTabs.bottom;
  expect(
    inspectorBandGap,
    "the inspector tabs pin below the workflow step tabs without overlapping",
  ).toBeGreaterThanOrEqual(-0.5);
  expect(
    inspectorBandGap,
    "the inspector tabs pin at the real workflow band edge without a gap",
  ).toBeLessThanOrEqual(0.5);
  expect(
    facts.inspectorTabs.bottom,
    "the inspector tabs bottom stays inside the body",
  ).toBeLessThanOrEqual(facts.body.bottom + 1);
  expect(
    facts.inspectorTabs.bottom,
    "the inspector tabs bottom stays on screen",
  ).toBeLessThanOrEqual(facts.viewport.height + 1);
  expect(
    facts.workflowTabs.bottom - facts.workflowTabs.top,
    "the workflow strip keeps a 24 px hit height",
  ).toBeGreaterThanOrEqual(24);
  expect(
    facts.inspectorTabs.bottom - facts.inspectorTabs.top,
    "the inspector strip keeps a 24 px hit height",
  ).toBeGreaterThanOrEqual(24);
  expect(
    facts.workflowTabHeight ?? 0,
    "the workflow tab keeps a 24 px hit height",
  ).toBeGreaterThanOrEqual(24);
  expect(
    facts.inspectorTabHeight ?? 0,
    "the inspector tab keeps a 24 px hit height",
  ).toBeGreaterThanOrEqual(24);
}

/** The Product map keeps its own frame and fills it without clipping. */
function expectCompactProductMapFrame(facts: ProductStripFacts): void {
  expect(facts.previewFrame, "the Product preview frame renders").not.toBeNull();
  expect(facts.canvas, "the Product map canvas renders").not.toBeNull();
  if (facts.previewFrame === null || facts.canvas === null) return;
  expect(
    facts.previewFrame.scrollHeight - facts.previewFrame.clientHeight,
    "the Product map fits the frame it presents",
  ).toBeLessThanOrEqual(1);
}

/** Both ordered primer rows, their own oligo length and the 5'->3' field label. */
async function expectPrimerWorkbenchConforms(dialog: Locator): Promise<void> {
  const workbench = dialog.getByTestId("assembly-row-primers-0");
  await expect(workbench).toBeVisible();
  await expect(dialog.getByTestId("assembly-primer-name-0")).toBeVisible();
  await expect(dialog.getByTestId("assembly-primer-name-1")).toBeVisible();
  const forward = dialog.getByTestId("assembly-primer-sequence-0");
  const forwardValue = await forward.inputValue();
  await expect(workbench).toContainText(`${String(forwardValue.length)} nt`);
  await expect(workbench).toContainText("Sequence (5′→3′)");
  await expect(dialog.getByTestId("assembly-row-amplicon-0")).toHaveCount(1);
  await expect(dialog.getByTestId("assembly-row-amplicon-0")).toBeVisible();
}

/** The Product vector workspace and canvas must occupy the same box as Fragment. */
async function expectProductWorkspaceMatchesFragment(
  dialog: Locator,
  workspace: Locator,
  canvas: Locator,
): Promise<void> {
  await expect(dialog.getByTestId("assembly-product-preview-caption")).toHaveCount(0);
  const productBox = await workspace.boundingBox();
  const productCanvasBox = await canvas.boundingBox();
  await dialog.getByTestId("assembly-tab-fragments").click();
  const fragmentWorkspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(fragmentWorkspace).toBeVisible();
  const fragmentCanvas = dialog.getByTestId("assembly-fragment-workspace-canvas");
  const fragmentBox = await fragmentWorkspace.boundingBox();
  const fragmentCanvasBox = await fragmentCanvas.boundingBox();
  expect(productBox, "the Product workspace has a box").not.toBeNull();
  expect(fragmentBox, "the Fragment workspace has a box").not.toBeNull();
  expect(productCanvasBox, "the Product canvas has a box").not.toBeNull();
  expect(fragmentCanvasBox, "the Fragment canvas has a box").not.toBeNull();
  if (
    productBox === null ||
    fragmentBox === null ||
    productCanvasBox === null ||
    fragmentCanvasBox === null
  ) {
    return;
  }
  expect(Math.abs(productBox.width - fragmentBox.width)).toBeLessThanOrEqual(4);
  expect(Math.abs(productBox.height - fragmentBox.height)).toBeLessThanOrEqual(4);
  expect(Math.abs(productCanvasBox.height - fragmentCanvasBox.height)).toBeLessThanOrEqual(4);
}

test("1280x800 light: the Product map shares the viewer toolbar and states product readiness facts", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root, "light");
  try {
    const dialog = await openReadySingleInsertProduct(page, app, root);
    const frame = dialog.getByTestId("assembly-product-preview-frame");
    const canvas = dialog.getByTestId("assembly-product-preview-canvas");
    const workspace = dialog.getByTestId("assembly-product-preview");

    // The shared toolbar carries Fit, the shape pill and the Display menu; the
    // removed duplicate feature/primer icon tools no longer repeat the menu.
    await expect(frame.getByTestId("assembly-product-preview-fit")).toBeVisible();
    await expect(frame.getByTestId("assembly-product-preview-display-circular")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(frame.getByTestId("assembly-product-preview-display-horizontal")).toBeVisible();
    await expect(frame.getByTestId("assembly-product-preview-display-layers")).toBeVisible();
    await expect(frame.getByTestId("assembly-product-preview-tool-features")).toHaveCount(0);
    await expect(frame.getByTestId("assembly-product-preview-tool-primers")).toHaveCount(0);
    const fitBefore = await workspace.getAttribute("data-fit-count");
    await frame.getByTestId("assembly-product-preview-fit").click();
    await expect.poll(async () => workspace.getAttribute("data-fit-count")).not.toBe(fitBefore);

    await frame.getByTestId("assembly-product-preview-display-horizontal").click();
    await expect(frame).toHaveAttribute("data-display-style", "horizontal");
    await expect(canvas).toHaveAttribute("data-workspace-view", "map");
    await frame.getByTestId("assembly-product-preview-display-circular").click();
    await expect(frame).toHaveAttribute("data-display-style", "circular");
    // The Product map shares the interactive workspace OVE surface: real
    // rotate/zoom controls exist and rotating keeps its fitted scale and
    // drawing box stable.
    await expect(canvas.locator(".veRotateCircularSlider")).toHaveCount(1);
    await expect(canvas.locator(".veZoomCircularSlider")).toHaveCount(1);
    const productHost = workspace.locator(".assembly-workspace__host");
    const productScale = await productHost.getAttribute("data-workspace-fit-scale");
    expect(productScale).not.toBeNull();
    const svgBefore = await canvas.locator(".circularViewSvg").boundingBox();
    const viewBoxBefore = await canvas.locator(".circularViewSvg").getAttribute("viewBox");
    const rotationBefore = await canvas.locator(".circularViewSvg g").first().getAttribute("style");
    await canvas.locator('.veRotateCircularSlider span[class*="bp3-icon-arrow-right"]').click();
    await expect
      .poll(async () => canvas.locator(".circularViewSvg g").first().getAttribute("style"))
      .not.toBe(rotationBefore);
    await page.waitForTimeout(450);
    expect(await productHost.getAttribute("data-workspace-fit-scale")).toBe(productScale);
    expect(await canvas.locator(".circularViewSvg").getAttribute("viewBox")).toBe(viewBoxBefore);
    const svgAfter = await canvas.locator(".circularViewSvg").boundingBox();
    expect(svgBefore).not.toBeNull();
    expect(svgAfter).not.toBeNull();
    if (svgBefore !== null && svgAfter !== null) {
      expect(Math.abs(svgAfter.width - svgBefore.width)).toBeLessThan(1);
      expect(Math.abs(svgAfter.height - svgBefore.height)).toBeLessThan(1);
      expect(Math.abs(svgAfter.x - svgBefore.x)).toBeLessThan(1);
      expect(Math.abs(svgAfter.y - svgBefore.y)).toBeLessThan(1);
    }
    await frame.getByTestId("assembly-product-preview-display-layers").click();
    await expect(frame.getByTestId("assembly-product-preview-display-menu")).toBeVisible();
    await frame.getByTestId("assembly-product-preview-display-item-primers").click();
    await expect(frame).toHaveAttribute("data-display-primers", "false");
    await frame.getByTestId("assembly-product-preview-display-layers").click();
    await frame.getByTestId("assembly-product-preview-display-item-primers").click();
    await expect(frame).toHaveAttribute("data-display-primers", "true");
    await frame.getByTestId("assembly-product-preview-display-layers").click();
    await frame.getByTestId("assembly-product-preview-display-item-features").click();
    await expect(frame).toHaveAttribute("data-display-features", "false");
    await frame.getByTestId("assembly-product-preview-display-layers").click();
    await frame.getByTestId("assembly-product-preview-display-item-features").click();
    await expect(frame).toHaveAttribute("data-display-features", "true");
    await frame.getByTestId("assembly-product-preview-display-layers").click();
    await expect(frame.getByTestId("assembly-product-preview-display-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(frame.getByTestId("assembly-product-preview-display-menu")).toHaveCount(0);

    // Full molecular identity is readable in the shared workspace strip like
    // the Vector/Fragment maps, and the close join markers get distinct
    // callouts rather than overlapping carets.
    const label = workspace.getByTestId("assembly-product-preview-title");
    await expect(label).toContainText("Product · Gibson Assembly of SYNPUC19CV + SLOT_INS_A_syn");
    await expect(label).toContainText(/2,986 bp · circular/u);
    await expect(frame.getByTestId("assembly-product-inspector-tab-map")).toBeVisible();
    await expect(canvas.locator(".veCircularViewMiddleOfVectorText")).toBeVisible();
    const callouts = frame.locator(".map-marker-callout");
    await expect(callouts).toHaveCount(2);
    const calloutBoxes = await callouts.evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, text: node.textContent };
      }),
    );
    const [firstCallout, secondCallout] = calloutBoxes;
    expect(firstCallout, "the first map callout renders").toBeDefined();
    expect(secondCallout, "the second map callout renders").toBeDefined();
    if (firstCallout !== undefined && secondCallout !== undefined) {
      const overlapX =
        firstCallout.x < secondCallout.x + secondCallout.width &&
        secondCallout.x < firstCallout.x + firstCallout.width;
      const overlapY =
        firstCallout.y < secondCallout.y + secondCallout.height &&
        secondCallout.y < firstCallout.y + firstCallout.height;
      expect(overlapX && overlapY, "close map junction callouts do not overlap").toBe(false);
    }
    await expectCalloutLeadersMatchDrawnCarets(
      dialog,
      "assembly-product-preview-canvas",
      "circular",
    );

    // The ready cell prominently states the published length, topology and
    // compatible junction count before Details.
    const readiness = dialog.getByTestId("assembly-readiness-product");
    await expect(readiness).toHaveAttribute("data-phase", "ready");
    await expect(readiness.getByTestId("assembly-readiness-product-length")).toHaveText("2,986 bp");
    await expect(readiness.getByTestId("assembly-readiness-product-junctions")).toHaveText(
      "Circular · 2 compatible junctions",
    );

    const fittedViewBox = await canvas.locator(".circularViewSvg").getAttribute("viewBox");
    await expectPinchOutZoomsCircularMap(page, canvas);
    await frame.getByTestId("assembly-product-preview-fit").click();
    await expect
      .poll(async () => canvas.locator(".circularViewSvg").getAttribute("viewBox"))
      .toBe(fittedViewBox);

    await expectProductWorkspaceMatchesFragment(dialog, workspace, canvas);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: 960x640 the Product map keeps its space and the inspector tabs pin below the step tabs`, async () => {
    const root = createWorkspaceRoot();
    const { insertA } = writeSingleInsertFixtures(root);
    const { app, page } = await launchApp(root, theme);
    try {
      await openThroughSeam(page, app, PUC19_FIXTURE, 1);
      await openThroughSeam(page, app, insertA, 2);
      await activateDocument(page, "SYNPUC19CV");
      const dialog = await openGibsonAssembly(page);
      await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
      await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue(/^SmaI:/u);

      await dialog.getByTestId("assembly-tab-fragments").click();
      if ((await dialog.getByTestId("assembly-row-source-0").count()) === 0) {
        await dialog.getByTestId("assembly-add-document").click();
      }
      await chooseRowSource(dialog, 0, SINGLE_INSERT_A_NAME);
      await dialog.getByTestId("assembly-row-template-0").check();
      const primerOutcome = await choosePrimers(page, dialog);
      expect(primerOutcome.ok, "the circular insert pair designs").toBe(true);
      // The designed pair's shared workbench: both ordered rows, each oligo's own
      // length and the 5'->3' field label, then one pair status.
      await dialog.getByTestId("assembly-tab-fragments").click();
      await expectPrimerWorkbenchConforms(dialog);
      await dialog.getByTestId("assembly-tab-product").click();
      await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
      const choose = dialog.getByTestId("assembly-product-select-0");
      if ((await choose.count()) > 0 && !(await choose.isChecked())) await choose.check();
      await expect(dialog.getByTestId("assembly-product-inspector-map")).toBeVisible();
      await resize(app, page, { width: 960, height: 640 });

      // Put both sticky strips under tension: scroll the Product map up so each
      // strip pins at its own top instead of sharing one band. The offset keeps
      // the inspector's own containing block on screen, which is what a sticky
      // child needs to stay pinned at all.
      await dialog.evaluate((section) => {
        const body = section.querySelector<HTMLElement>(".modal__body");
        if (body !== null) body.scrollTop = 160;
      });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(0))));
      const facts = await productStripFacts(dialog);
      const mapFacts = await mapSurfaceFacts(dialog, "assembly-product-preview-canvas");
      await capture(`960x640-${theme}-gibson-product-compact`, dialog, { ...facts, mapFacts });

      expect(facts.viewport).toEqual({ width: 960, height: 640 });
      expectCompactProductStrips(facts);
      await expect(dialog.locator(".product-inspector .assembly-workspace__strip")).toBeInViewport({
        ratio: 1,
      });
      expectCompactProductMapFrame(facts);
      // The circular view keeps its explicit circular drawing and its own label
      // renderer: one visible label per annotation, none clipped, no inner scroll.
      await expect(
        dialog.getByTestId("assembly-product-preview-canvas").locator(".veCircularView"),
      ).toHaveCount(1);
      expectMapSurfaceClean(mapFacts, "compact circular Product map");

      await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();

      await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: 960x640 Product readiness and junction inspection are one short single-surface scroll from the map`, async () => {
    const root = createWorkspaceRoot();
    const { app, page } = await launchApp(root, theme);
    try {
      const dialog = await openReadySingleInsertProduct(page, app, root);
      await resize(app, page, { width: 960, height: 640 });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
      );
      const layout = await dialog.evaluate((rootEl) => {
        const body = rootEl.querySelector<HTMLElement>(".modal__body");
        if (body === null) return null;
        const bodyRect = body.getBoundingClientRect();
        const rect = (selector: string): { top: number; bottom: number; height: number } | null => {
          const node = rootEl.querySelector<HTMLElement>(selector);
          if (node === null) return null;
          const box = node.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, height: box.height };
        };
        const needed = (selector: string): number | null => {
          const box = rect(selector);
          return box === null ? null : Math.max(0, Math.round(box.bottom - bodyRect.bottom));
        };
        const scrollers = [...rootEl.querySelectorAll<HTMLElement>("*")].filter((node) => {
          if (node === body) return false;
          const style = getComputedStyle(node);
          return (
            (style.overflowY === "auto" || style.overflowY === "scroll") &&
            node.scrollHeight - node.clientHeight > 1
          );
        });
        return {
          bodyClientHeight: Math.round(body.clientHeight),
          bodyScrollHeight: body.scrollHeight,
          horizontalOverflow: rootEl.scrollWidth - rootEl.clientWidth,
          configScroll: needed('[data-testid="assembly-quad-product-config"]'),
          schematicScroll: needed('[data-testid="assembly-quad-product-schematic"]'),
          readinessScroll: needed('[data-testid="assembly-readiness-product"]'),
          prepareControlScroll: needed('[data-testid="assembly-gibson-choose-primers"]'),
          nestedScrollers: scrollers.map(
            (node) => node.getAttribute("data-testid") ?? node.className,
          ),
        };
      });
      expect(layout, "the compact Product layout measures").not.toBeNull();
      expect(
        layout!.horizontalOverflow,
        "the compact Product has no horizontal overflow",
      ).toBeLessThanOrEqual(1);
      expect(layout!.nestedScrollers, "the compact Product keeps one scroll surface").toEqual([]);
      for (const [name, value] of [
        ["preparation controls", layout!.prepareControlScroll],
        ["configuration", layout!.configScroll],
        ["junction inspection", layout!.schematicScroll],
        ["readiness", layout!.readinessScroll],
      ] as const) {
        expect(value, `${name} render below the map`).not.toBeNull();
        expect(
          value ?? Number.POSITIVE_INFINITY,
          `${name} are reachable within one compact body viewport`,
        ).toBeLessThanOrEqual(layout!.bodyClientHeight);
      }
      // The actual single body scroll brings readiness to the viewport and
      // back without touching the map or creating a nested scroller.
      const readiness = dialog.getByTestId("assembly-readiness-product");
      await readiness.scrollIntoViewIfNeeded();
      await expect(readiness).toBeInViewport();
      await expect(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();
      const scrolled = await dialog.locator(".modal__body").evaluate((body) => body.scrollTop);
      expect(scrolled, "the compact body owns the scroll to readiness").toBeGreaterThan(0);
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: 960x640 compact Product offers one-action joins and readiness reveal with Back restore`, async () => {
    const root = createWorkspaceRoot();
    const { app, page } = await launchApp(root, theme);
    try {
      const dialog = await openReadySingleInsertProduct(page, app, root);
      await resize(app, page, { width: 960, height: 640 });
      await nextFrame(page);

      const joinsReveal = dialog.getByTestId("assembly-compact-joins-reveal");
      const readinessReveal = dialog.getByTestId("assembly-compact-readiness-reveal");
      const revealBack = dialog.getByTestId("assembly-compact-reveal-back");
      await expect(joinsReveal).toBeVisible();
      await expect(joinsReveal).toBeInViewport({ ratio: 1 });
      await expect(joinsReveal).toHaveAccessibleName("Jump to reaction overview");
      await expect(readinessReveal).toBeVisible();
      await expect(readinessReveal).toBeInViewport({ ratio: 1 });
      await expect(readinessReveal).toHaveAccessibleName("Jump to readiness");
      await expect(dialog.locator('.compact-workspace-reveal [role="status"]')).toHaveCount(0);
      await expect(dialog.locator(".compact-workspace-reveal [data-gx-status]")).toHaveCount(0);
      await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
      await expect(dialog.getByTestId("assembly-product-create")).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByTestId("assembly-cancel")).toBeInViewport({ ratio: 1 });

      const revisionBefore = await page.getByTestId("info-document-revision").textContent();
      const documentCountBefore = await page.getByTestId("document-tab").count();
      const body = dialog.locator(".modal__body");
      const initialScroll = await body.evaluate((node) => (node as HTMLElement).scrollTop);

      // One keyboard action reveals the Product joins, moves focus to a real
      // visible control below the sticky tabs, and keeps the single body scroll.
      await joinsReveal.focus();
      await expect(joinsReveal).toBeFocused();
      await page.keyboard.press("Enter");
      await nextFrame(page);
      const joins = await dialog.evaluate((rootEl) => {
        const active = document.activeElement;
        const bodyNode = rootEl.querySelector<HTMLElement>(".modal__body");
        const tabs = rootEl.querySelector<HTMLElement>(".assembly-wizard__tabs");
        if (!(active instanceof HTMLElement) || bodyNode === null || tabs === null) return null;
        const activeBox = active.getBoundingClientRect();
        const nested = [...rootEl.querySelectorAll<HTMLElement>("*")].filter((node) => {
          if (node === bodyNode) return false;
          const style = getComputedStyle(node);
          return (
            (style.overflowY === "auto" || style.overflowY === "scroll") &&
            node.scrollHeight - node.clientHeight > 1
          );
        });
        return {
          activeTestId: active.getAttribute("data-testid"),
          inSchematic: active.closest('[data-quadrant="primers"]') !== null,
          activeTop: activeBox.top,
          activeBottom: activeBox.bottom,
          tabsBottom: tabs.getBoundingClientRect().bottom,
          scrollTop: bodyNode.scrollTop,
          horizontalOverflow: rootEl.scrollWidth - rootEl.clientWidth,
          nested: nested.map((node) => node.getAttribute("data-testid") ?? node.className),
        };
      });
      expect(joins, "the compact joins reveal measures").not.toBeNull();
      expect(joins!.inSchematic, "focus lands in the lower-left join overview").toBe(true);
      expect(joins!.activeTestId, "focus lands on a real join control").toMatch(
        /(?:junction-select-\d+|schematic-join-|junction-overview|assembly-quad-product-schematic)/u,
      );
      expect(joins!.scrollTop, "the single body scroll moves to the joins").toBeGreaterThan(
        initialScroll,
      );
      expect(joins!.horizontalOverflow).toBeLessThanOrEqual(1);
      expect(joins!.nested, "the joins reveal adds no nested scroller").toEqual([]);
      expect(joins!.activeTop).toBeGreaterThanOrEqual(joins!.tabsBottom - 1);
      expect(joins!.activeBottom).toBeLessThanOrEqual(641);
      await expect(revealBack).toBeVisible();
      await expect(revealBack).toHaveAccessibleName("Back to product settings");

      // Back restores the prior body scroll and the opener's focus.
      await revealBack.focus();
      await expect(revealBack).toBeFocused();
      await page.keyboard.press("Enter");
      await nextFrame(page);
      await expect(revealBack).toHaveCount(0);
      await expect(joinsReveal).toBeFocused();
      expect(await body.evaluate((node) => (node as HTMLElement).scrollTop)).toBe(initialScroll);

      // The same route reaches the one readiness decision from creation.
      await readinessReveal.focus();
      await expect(readinessReveal).toBeFocused();
      await page.keyboard.press("Enter");
      await nextFrame(page);
      const readiness = await dialog.evaluate((rootEl) => {
        const active = document.activeElement;
        const bodyNode = rootEl.querySelector<HTMLElement>(".modal__body");
        const tabs = rootEl.querySelector<HTMLElement>(".assembly-wizard__tabs");
        const readinessNode = rootEl.querySelector<HTMLElement>(
          '[data-testid="assembly-readiness-product"]',
        );
        if (
          !(active instanceof HTMLElement) ||
          bodyNode === null ||
          tabs === null ||
          readinessNode === null
        ) {
          return null;
        }
        const activeBox = active.getBoundingClientRect();
        const readinessBox = readinessNode.getBoundingClientRect();
        const nested = [...rootEl.querySelectorAll<HTMLElement>("*")].filter((node) => {
          if (node === bodyNode) return false;
          const style = getComputedStyle(node);
          return (
            (style.overflowY === "auto" || style.overflowY === "scroll") &&
            node.scrollHeight - node.clientHeight > 1
          );
        });
        return {
          activeTestId: active.getAttribute("data-testid"),
          inValidation: active.closest('[data-quadrant="validation"]') !== null,
          activeTop: activeBox.top,
          activeBottom: activeBox.bottom,
          tabsBottom: tabs.getBoundingClientRect().bottom,
          readinessTop: readinessBox.top,
          readinessBottom: readinessBox.bottom,
          scrollTop: bodyNode.scrollTop,
          horizontalOverflow: rootEl.scrollWidth - rootEl.clientWidth,
          nested: nested.map((node) => node.getAttribute("data-testid") ?? node.className),
        };
      });
      expect(readiness, "the compact readiness reveal measures").not.toBeNull();
      expect(readiness!.inValidation, "focus lands in the readiness quadrant").toBe(true);
      expect(readiness!.scrollTop, "the single body scroll moves to readiness").toBeGreaterThan(
        initialScroll,
      );
      expect(readiness!.readinessTop).toBeLessThanOrEqual(641);
      expect(readiness!.readinessBottom).toBeGreaterThanOrEqual(0);
      expect(readiness!.horizontalOverflow).toBeLessThanOrEqual(1);
      expect(readiness!.nested, "the readiness reveal adds no nested scroller").toEqual([]);
      expect(readiness!.activeTop).toBeGreaterThanOrEqual(readiness!.tabsBottom - 1);
      expect(readiness!.activeBottom).toBeLessThanOrEqual(641);
      await expect(dialog.getByTestId("assembly-readiness-product")).toBeInViewport();
      await expect(revealBack).toBeVisible();
      await expect(revealBack).toHaveAccessibleName("Back to product settings");

      await revealBack.focus();
      await expect(revealBack).toBeFocused();
      await page.keyboard.press("Enter");
      await nextFrame(page);
      await expect(revealBack).toHaveCount(0);
      await expect(readinessReveal).toBeFocused();
      expect(await body.evaluate((node) => (node as HTMLElement).scrollTop)).toBe(initialScroll);

      await expect(page.getByTestId("info-document-revision")).toHaveText(revisionBefore ?? "");
      await expect(page.getByTestId("document-tab")).toHaveCount(documentCountBefore);
      await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

test("1280x800 light: the selected fragment inspector keeps its short fields on one row", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeMultiFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    await openThroughSeam(page, app, fixtures.vector, 1);
    for (const [index, target] of fixtures.inserts.entries()) {
      await openThroughSeam(page, app, target, index + 2);
    }
    await activateDocument(page, "MULTI_VEC");
    const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
    for (const [index, insert] of MULTI_INSERTS.entries()) {
      await dialog.getByTestId(`assembly-row-activate-${String(index)}`).click();
      await dialog
        .getByTestId(`assembly-row-source-${String(index)}`)
        .selectOption(
          await optionValueFor(dialog, `assembly-row-source-${String(index)}`, insert.name),
        );
    }
    await dialog.getByTestId("assembly-row-activate-1").click();
    await expect(dialog.getByTestId("assembly-fragment-inspector")).toBeVisible();

    // The config column is ~330 px wide at this size. The typed endpoints and
    // the Name/Orientation pair must each share one row instead of stacking
    // four full-width fields, so the row actions stay near the decisions above.
    await expectCompactRangeFields(dialog, 1);
    await expectNameAndOrientationOnOneRow(dialog, 1);
    // At 1280x800 the config cell is only 384 px tall: the row's source,
    // range, summary and option controls (including Move/Reverse/Remove) must
    // all sit inside its visible box without scrolling the nested cell.
    const editorControls = await dialog.evaluate((root) => {
      const cell = root.querySelector<HTMLElement>(
        '[data-testid="assembly-quad-fragments-config"]',
      );
      if (cell === null) throw new Error("the Fragment config cell is not mounted");
      const cellRect = cell.getBoundingClientRect();
      const clip = { top: cellRect.top + 1, bottom: cellRect.top + 1 + cell.clientHeight };
      const ids = [
        "assembly-row-source-1",
        "assembly-row-region-1",
        "assembly-row-range-1-from",
        "assembly-row-range-1-to",
        "assembly-row-range-1-apply",
        "assembly-row-range-1-cancel",
        "assembly-row-name-1",
        "assembly-row-orientation-1",
        "assembly-row-up-1",
        "assembly-row-down-1",
        "assembly-row-reverse-1",
        "assembly-row-remove-1",
      ] as const;
      return ids.map((testId) => {
        const element = root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
        if (element === null) return { testId, present: false, inside: false, top: 0, bottom: 0 };
        const rect = element.getBoundingClientRect();
        return {
          testId,
          present: true,
          inside: rect.top >= clip.top - 1 && rect.bottom <= clip.bottom + 1,
          top: rect.top,
          bottom: rect.bottom,
        };
      });
    });
    for (const control of editorControls) {
      expect(control.present, `${control.testId} renders`).toBe(true);
      expect(
        control.inside,
        `${control.testId} is wholly inside the 1280x800 config cell (${JSON.stringify(control)})`,
      ).toBe(true);
    }
    // A real user-reachable action from the previously hidden action row.
    await dialog.getByTestId("assembly-row-reverse-1").click();
    // UI contract, Fragment: verify the orientation arrow and keyboard return.
    const orientation = dialog.getByTestId("assembly-row-orientation-1");
    const reverse = orientation.getByRole("radio", { name: /Reverse complement/ });
    await expect(reverse).toBeChecked();
    await reverse.press("ArrowLeft");
    const forward = orientation.getByRole("radio", { name: /Forward/ });
    await expect(forward).toBeChecked();
    await expect(forward).toBeFocused();
    await forward.press("ArrowRight");
    await expect(reverse).toBeChecked();
    await expect(reverse).toBeFocused();

    const overflow = await dialog
      .getByTestId("assembly-quad-fragments-config")
      .evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow, "the config column has no horizontal overflow").toBeLessThanOrEqual(1);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/* ------------------------------------------------------------------------- *
 * Fragment first-view editor and truthful preparation labels
 * ------------------------------------------------------------------------- */

interface FragmentConfigControlFacts {
  readonly testId: string;
  readonly present: boolean;
  readonly height: number;
  readonly insideCell: boolean;
  readonly insideViewport: boolean;
  readonly hit: boolean;
}

interface FragmentConfigGeometryFacts {
  readonly cell: {
    readonly clientWidth: number;
    readonly scrollWidth: number;
    readonly clientHeight: number;
    readonly scrollHeight: number;
    readonly scrollTop: number;
    readonly scrollLeft: number;
  };
  readonly documentHorizontalOverflow: boolean;
  readonly controls: readonly FragmentConfigControlFacts[];
}

/** Measure named Fragment configuration controls as first painted. */
async function fragmentConfigGeometry(
  dialog: Locator,
  controlIds: readonly string[],
): Promise<FragmentConfigGeometryFacts> {
  return dialog.evaluate((root, ids) => {
    const cell = root.querySelector<HTMLElement>('[data-testid="assembly-quad-fragments-config"]');
    if (cell === null) throw new Error("the Fragment configuration cell is not mounted");
    const cellRect = cell.getBoundingClientRect();
    // eslint-disable-next-line complexity -- one DOM geometry audit for the named controls
    const controls = ids.map((testId) => {
      const element = root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      if (element === null) {
        return {
          testId,
          present: false,
          height: 0,
          insideCell: false,
          insideViewport: false,
          hit: false,
        };
      }
      const rect = element.getBoundingClientRect();
      const center = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return {
        testId,
        present: true,
        height: rect.height,
        insideCell:
          rect.width > 0 &&
          rect.height > 0 &&
          rect.left >= cellRect.left - 1 &&
          rect.right <= cellRect.right + 1 &&
          rect.top >= cellRect.top - 1 &&
          rect.bottom <= cellRect.bottom + 1,
        insideViewport:
          rect.width > 0 &&
          rect.height > 0 &&
          rect.left >= -1 &&
          rect.right <= window.innerWidth + 1 &&
          rect.top >= -1 &&
          rect.bottom <= window.innerHeight + 1,
        hit:
          center !== null &&
          (center === element || element.contains(center) || center.contains(element)),
      };
    });
    return {
      cell: {
        clientWidth: cell.clientWidth,
        scrollWidth: cell.scrollWidth,
        clientHeight: cell.clientHeight,
        scrollHeight: cell.scrollHeight,
        scrollTop: cell.scrollTop,
        scrollLeft: cell.scrollLeft,
      },
      documentHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      controls,
    };
  }, controlIds);
}

function expectFragmentFirstViewControls(facts: FragmentConfigGeometryFacts): void {
  expect(facts.cell.scrollTop, "the config cell starts unscrolled").toBe(0);
  expect(facts.cell.scrollLeft, "the config cell starts horizontally unscrolled").toBe(0);
  expect(
    facts.cell.scrollWidth - facts.cell.clientWidth,
    "no horizontal config overflow",
  ).toBeLessThanOrEqual(1);
  expect(facts.documentHorizontalOverflow, "the dialog has no horizontal overflow").toBe(false);
  for (const control of facts.controls) {
    expect(control.present, `${control.testId} renders`).toBe(true);
    expect(control.height, `${control.testId} meets the 24 px target floor`).toBeGreaterThanOrEqual(
      24,
    );
    expect(control.insideCell, `${control.testId} stays inside the first config view`).toBe(true);
    expect(control.insideViewport, `${control.testId} stays on screen`).toBe(true);
    expect(control.hit, `${control.testId} is under the pointer`).toBe(true);
  }
}

test("readiness routes keyboard users to the existing Product actions without creating anything", async () => {
  const root = createWorkspaceRoot();
  const { insertA } = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, PUC19_FIXTURE, 1);
    await openThroughSeam(page, app, insertA, 2);
    await activateDocument(page, "SYNPUC19CV");
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    const vectorAction = dialog.getByTestId("assembly-readiness-vector-action");
    await expect(vectorAction).toHaveAccessibleName("Choose the insert source");
    await vectorAction.press("Enter");
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-row-source-0")).toBeFocused();
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, SINGLE_INSERT_A_NAME);
    await dialog.getByTestId("assembly-row-template-0").check();
    const action = dialog.getByTestId("assembly-readiness-fragments-action");
    await expect(action).toHaveCount(1);
    await action.press("Space");
    // VF06: the insert-pair action executes the advertised Product action: it
    // opens the overlapping primer dialog and lands on the Product step.
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByTestId("assembly-tab-product")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.getByTestId("assembly-primer-close").click();
    await expect(primerDialog).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
    const name = dialog.getByTestId("assembly-product-name");
    await name.fill("Draft for review");
    for (const size of [
      { width: 960, height: 640 },
      { width: 1280, height: 800 },
    ]) {
      await resize(app, page, size);
      await expect(name).toHaveValue("Draft for review");
      await expect(dialog.getByTestId("assembly-cancel")).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByTestId("assembly-product-create")).toHaveCount(1);
      await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
    }
    await dialog.getByTestId("assembly-cancel").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("1280x800 light: Gibson Fragment keeps its first-view controls and truthful pending/direct labels", async () => {
  const root = createWorkspaceRoot();
  const { insertA } = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    await openThroughSeam(page, app, PUC19_FIXTURE, 1);
    await openThroughSeam(page, app, insertA, 2);
    await activateDocument(page, "SYNPUC19CV");
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue(/^SmaI:/u);
    await dialog.getByTestId("assembly-tab-fragments").click();
    if ((await dialog.getByTestId("assembly-row-source-0").count()) === 0) {
      await dialog.getByTestId("assembly-add-document").click();
    }
    await chooseRowSource(dialog, 0, SINGLE_INSERT_A_NAME);
    await dialog.getByTestId("assembly-row-template-0").check();
    await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText("300 bp");
    await nextFrame(page);

    const facts = await fragmentConfigGeometry(dialog, [
      "assembly-intent-topology-circular",
      "assembly-intent-topology-linear",
      "assembly-row-source-0",
      "assembly-row-template-0",
      "assembly-row-direct-0",
      "assembly-row-region-0",
      "assembly-row-range-0-from",
      "assembly-row-range-0-to",
      "assembly-row-range-0-apply",
      "assembly-row-range-0-cancel",
      "assembly-row-name-0",
      "assembly-row-orientation-0",
      "assembly-row-reverse-0",
      "assembly-row-remove-0",
      "assembly-row-details-summary-0",
    ]);
    expectFragmentFirstViewControls(facts);

    // Native disclosure stays visibly actionable and opens by keyboard.
    const details = dialog.getByTestId("assembly-row-details-0");
    const summary = dialog.getByTestId("assembly-row-details-summary-0");
    const summaryFacts = await summary.evaluate((element) => {
      const style = getComputedStyle(element);
      const marker = getComputedStyle(element, "::marker");
      return {
        display: style.display,
        listStyleType: style.listStyleType,
        markerContent: marker.content,
        height: element.getBoundingClientRect().height,
      };
    });
    expect(
      summaryFacts.height,
      "the disclosure summary meets the 24 px floor",
    ).toBeGreaterThanOrEqual(24);
    expect(summaryFacts.display, "the disclosure keeps its native marker").toBe("list-item");
    expect(summaryFacts.listStyleType).not.toBe("none");
    expect(summaryFacts.markerContent).not.toBe("none");
    await expect(details).not.toHaveAttribute("open", "");
    await expect(dialog.getByTestId("assembly-row-prep-mode-0")).toBeHidden();
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(details).toHaveAttribute("open", "");
    await expect(dialog.getByTestId("assembly-row-prep-mode-0")).toBeVisible();

    // Pending template: no fabricated prepared length; direct keeps its real part length.
    const prep = dialog.getByTestId("assembly-fragment-prep-panel-0");
    const lengths = prep.getByTestId("assembly-fragment-prep-panel-0-lengths");
    await expect(prep).toHaveAttribute("data-prep", "pcr-pending");
    await expect(lengths).toHaveText("Source 300 bp · Pending primer design");
    await expect(prep).not.toContainText("Prepared 300 bp");
    // The whole-source pending map is the workspace map only; no second copy below.
    await expect(dialog.getByTestId("assembly-row-preview-0-canvas")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toBeVisible();

    await dialog.getByTestId("assembly-row-direct-0").check();
    await expect(prep).toHaveAttribute("data-prep", "direct");
    await expect(lengths).toHaveText("Source 300 bp · Prepared 300 bp");
    await expect(prep.getByTestId("assembly-fragment-prep-panel-0-detail")).toContainText(
      "PCR not required",
    );
    await dialog.getByTestId("assembly-row-template-0").check();
    await expect(prep).toHaveAttribute("data-prep", "pcr-pending");
    await expect(lengths).toHaveText("Source 300 bp · Pending primer design");
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

// eslint-disable-next-line complexity -- one end-to-end Fragment editor and geometry assertion
test("1280x900 light: multi-fragment active editor keeps list semantics, compact actions and truthful pending preparation", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeMultiFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await openThroughSeam(page, app, fixtures.vector, 1);
    for (const [index, target] of fixtures.inserts.entries()) {
      await openThroughSeam(page, app, target, index + 2);
    }
    await activateDocument(page, "MULTI_VEC");
    const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
    for (const [index, insert] of MULTI_INSERTS.entries()) {
      await dialog.getByTestId(`assembly-row-activate-${String(index)}`).click();
      await dialog
        .getByTestId(`assembly-row-source-${String(index)}`)
        .selectOption(
          await optionValueFor(dialog, `assembly-row-source-${String(index)}`, insert.name),
        );
      const workspace = dialog.getByTestId("assembly-fragment-workspace");
      await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
      await workspace.getByText(`${insert.name}_CDS`).filter({ visible: true }).first().click();
      await expect(dialog.getByTestId(`assembly-row-region-${String(index)}`)).toHaveValue(
        "selection",
      );
      await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
      await expect(dialog.getByTestId(`assembly-row-facts-${String(index)}`)).toContainText(
        "residues 21–80",
      );
    }
    await dialog.getByTestId("assembly-row-activate-0").click();
    await resize(app, page, { width: 1280, height: 900 });
    await nextFrame(page);

    // Ordered list semantics and one active occurrence.
    const list = dialog.getByTestId("assembly-fragment-list");
    await expect(list).toHaveJSProperty("tagName", "OL");
    const rows = list.locator(":scope > li");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute("data-row-key", /.+/u);
    await expect(rows.nth(1)).toHaveAttribute("data-row-key", /.+/u);
    expect(await rows.nth(0).getAttribute("data-row-key")).not.toBe(
      await rows.nth(1).getAttribute("data-row-key"),
    );
    await expect(dialog.getByTestId("assembly-row-activate-0")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(dialog.getByTestId("assembly-row-activate-1")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    const facts = await fragmentConfigGeometry(dialog, [
      "assembly-row-activate-0",
      "assembly-row-activate-1",
      "assembly-row-source-0",
      "assembly-row-template-0",
      "assembly-row-direct-0",
      "assembly-row-region-0",
      "assembly-row-range-0-from",
      "assembly-row-range-0-to",
      "assembly-row-range-0-apply",
      "assembly-row-range-0-cancel",
      "assembly-row-name-0",
      "assembly-row-orientation-0",
      "assembly-row-down-0",
      "assembly-row-reverse-0",
      "assembly-row-remove-0",
      "assembly-row-details-summary-0",
    ]);
    expectFragmentFirstViewControls(facts);

    // Compact ordered actions share one row instead of wrapping into two lines.
    const actionBoxes = await Promise.all(
      ["assembly-row-down-0", "assembly-row-reverse-0", "assembly-row-remove-0"].map(
        async (testId) => await dialog.getByTestId(testId).boundingBox(),
      ),
    );
    for (const box of actionBoxes) expect(box).not.toBeNull();
    expect(
      Math.abs((actionBoxes[0]?.y ?? 0) - (actionBoxes[1]?.y ?? 100)),
      "row actions share one compact line",
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs((actionBoxes[1]?.y ?? 0) - (actionBoxes[2]?.y ?? 100)),
      "row actions share one compact line",
    ).toBeLessThanOrEqual(1);

    const prep = dialog.getByTestId("assembly-fragment-prep-panel-0");
    const lengths = prep.getByTestId("assembly-fragment-prep-panel-0-lengths");
    await expect(prep).toHaveAttribute("data-prep", "pcr-pending");
    await expect(lengths).toHaveText("Source 120 bp · Pending primer design");
    await expect(prep).not.toContainText("Prepared 60 bp");
    await expect(prep.getByTestId("assembly-fragment-prep-panel-0-detail")).toContainText(
      "amplicon is pending",
    );
    // The selected 60 bp region is a distinct planned part, so its preview stays
    // and names itself as the source region rather than a prepared PCR result.
    // Fragment contract: secondary inspection is explicit.
    await dialog.getByTestId("assembly-fragment-prepared-details-summary").click();
    await expect(dialog.getByTestId("assembly-row-preview-0-canvas")).toBeVisible();
    await expect(dialog.getByTestId("assembly-row-preview-0")).toContainText(
      "Selected source region · residues 21–80",
    );
    await expect(dialog.getByTestId("assembly-row-preview-0")).not.toContainText(
      "Fragment 1 preview",
    );
    await expect(dialog.getByTestId("assembly-row-primers-missing-0")).toBeVisible();

    await dialog.getByTestId("assembly-row-direct-0").check();
    await expect(prep).toHaveAttribute("data-prep", "direct");
    await expect(lengths).toHaveText("Source 120 bp · Prepared 60 bp");
    await dialog.getByTestId("assembly-row-template-0").check();
    await expect(prep).toHaveAttribute("data-prep", "pcr-pending");
    await expect(lengths).toHaveText("Source 120 bp · Pending primer design");
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/* ------------------------------------------------------------------------- *
 * Product map annotation labels
 * ------------------------------------------------------------------------- */

interface ProductMapLabels {
  readonly overlaps: number;
  readonly texts: readonly string[];
}

/** The six feature labels and both primer labels the linear product publishes. */
const MAP_LABELS = [
  "VEC_HEAD",
  "VEC_CORE",
  "VEC_TAIL",
  "INS_EDGE",
  "INS_INSIDE",
  "INS_REGION",
  "fragment_2_forward",
  "fragment_2_reverse",
] as const;

interface ProductLinearMapFit {
  readonly measuredContentHeight: number;
  readonly canvasHeight: number;
  readonly fitScale: number;
  readonly axisInside: boolean;
  readonly axisHeight: number;
}

/** VR01: measured linear height, ruler containment and the fit scale fact. */
async function productLinearMapFit(dialog: Locator): Promise<ProductLinearMapFit> {
  return dialog.evaluate((root) => {
    const canvas = root.querySelector<HTMLElement>(
      '[data-testid="assembly-product-preview-canvas"]',
    );
    if (canvas === null) throw new Error("the Product map canvas is not mounted");
    const host = canvas.querySelector<HTMLElement>(".assembly-workspace__host");
    if (host === null) throw new Error("the Product map workspace host is not mounted");
    const canvasBox = canvas.getBoundingClientRect();
    const axis = canvas.querySelector<HTMLElement>(".veRowViewAxis");
    const axisBox = axis === null ? null : axis.getBoundingClientRect();
    return {
      measuredContentHeight: Number(host.getAttribute("data-workspace-linear-content-height")),
      canvasHeight: canvasBox.height,
      fitScale: Number(host.getAttribute("data-workspace-fit-scale")),
      axisInside:
        axisBox !== null &&
        axisBox.left >= canvasBox.left - 1 &&
        axisBox.right <= canvasBox.right + 1 &&
        axisBox.top >= canvasBox.top - 1 &&
        axisBox.bottom <= canvasBox.bottom + 1,
      axisHeight: axisBox?.height ?? 0,
    };
  });
}

/** The Product map's visible feature and primer labels, and how many overlap. */
async function productMapLabels(dialog: Locator): Promise<ProductMapLabels> {
  return dialog.evaluate((root) => {
    const map = root.querySelector('[data-testid="assembly-product-preview-canvas"]');
    if (map === null) throw new Error("the Product map canvas is not mounted");
    const labels = [...map.querySelectorAll<HTMLElement>(".veLabelText")]
      .map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          text: (node.textContent ?? "").trim(),
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        };
      })
      .filter((label) => label.text !== "" && label.width > 0 && label.height > 0);
    let overlaps = 0;
    for (let first = 0; first < labels.length; first += 1) {
      for (let second = first + 1; second < labels.length; second += 1) {
        const a = labels[first]!;
        const b = labels[second]!;
        const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        if (width > 0 && height > 0) overlaps += 1;
      }
    }
    return { overlaps, texts: labels.map((label) => label.text) };
  });
}

test("960x640 and 1280x800 light: the linear Product map keeps every annotation label separate", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeTwoPartFixtures(createWorkspaceRoot());
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 960, height: 640 });
    await openThroughSeam(page, app, fixtures.vector, 1);
    await openThroughSeam(page, app, fixtures.insert, 2);
    await activateDocument(page, VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await chooseTopology(dialog, "linear");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, INSERT_NAME);
    await selectRowFeature(
      dialog,
      0,
      WINDOW_FEATURE,
      `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
    );
    const outcome = await choosePrimers(page, dialog);
    expect(outcome.ok, "the linear insert pair designs").toBe(true);
    await waitForScience(dialog);
    const choose = dialog.getByTestId("assembly-product-select-0");
    if ((await choose.count()) > 0 && !(await choose.isChecked())) await choose.check();
    await expect(dialog.getByTestId("assembly-product-inspector-map")).toBeVisible();
    await dialog.evaluate((section) => {
      const body = section.querySelector<HTMLElement>(".modal__body");
      if (body !== null) body.scrollTop = 0;
    });

    // The compact map's 15 px label-row pitch is shorter than a 14 px label
    // line, so the labels used to cross each other and the caption. The map
    // labels now use the preview's own 11 px type token: every feature and
    // primer label stays visible and no two boxes intersect.
    await expect.poll(async () => (await productMapLabels(dialog)).overlaps).toBe(0);
    const compact = await productMapLabels(dialog);
    expect(compact.texts).toEqual(expect.arrayContaining(MAP_LABELS));
    expect(compact.overlaps, "the compact labels do not intersect").toBe(0);
    // Both map-owned scrollbars and label clipping are gone at the compact
    // fold; the full labels are unique and stay inside the preview canvas.
    const compactMap = await mapSurfaceFacts(dialog, "assembly-product-preview-canvas");
    expectMapSurfaceClean(compactMap, "compact linear Product map", MAP_LABELS);
    await expectCalloutLeadersMatchDrawnCarets(dialog, "assembly-product-preview-canvas", "linear");
    const compactFit = await productLinearMapFit(dialog);
    expect(compactFit.measuredContentHeight, "the compact linear content measures").toBeGreaterThan(
      0,
    );
    expect(compactFit.canvasHeight).toBeGreaterThanOrEqual(
      Math.ceil(compactFit.measuredContentHeight),
    );
    expect(compactFit.fitScale, "the fit scale is published").toBeGreaterThan(0);
    expect(compactFit.axisInside, "the compatible linear ruler stays inside the canvas").toBe(true);
    expect(compactFit.axisHeight).toBeGreaterThanOrEqual(10);
    await capture("960x640-light-linear-product-map", dialog, {
      viewport: { width: 960, height: 640 },
      labels: compactMap.labels,
      overlaps: compact.overlaps,
      innerScrollers: compactMap.innerScrollers,
      fit: compactFit,
    });
    // A user-reachable action at the compact fold: the legend opens the
    // shared junction detail and Back returns focus to the same legend action.
    await expectJunctionLegendOpensAndReturns(dialog, 0);

    await resize(app, page, { width: 1280, height: 800 });
    await expect.poll(async () => (await productMapLabels(dialog)).overlaps).toBe(0);
    const desktop = await productMapLabels(dialog);
    expect(desktop.texts, "the resize keeps every label").toEqual(
      expect.arrayContaining(MAP_LABELS),
    );
    expect(desktop.overlaps, "the desktop labels do not intersect").toBe(0);
    const desktopMap = await mapSurfaceFacts(dialog, "assembly-product-preview-canvas");
    expectMapSurfaceClean(desktopMap, "1280x800 linear Product map", MAP_LABELS);
    const desktopFit = await productLinearMapFit(dialog);
    expect(desktopFit.measuredContentHeight).toBeGreaterThan(0);
    expect(desktopFit.canvasHeight).toBeGreaterThanOrEqual(
      Math.ceil(desktopFit.measuredContentHeight),
    );
    expect(desktopFit.axisInside, "the resized ruler stays inside the canvas").toBe(true);
    expect(desktopFit.axisHeight).toBeGreaterThanOrEqual(10);
    // Fit restores an unclipped default after resize and the outer labels stay
    // complete; the map itself owns no vertical scroller.
    await dialog.getByTestId("assembly-product-preview-fit").click();
    await expect.poll(async () => (await productMapLabels(dialog)).overlaps).toBe(0);
    expectMapSurfaceClean(
      await mapSurfaceFacts(dialog, "assembly-product-preview-canvas"),
      "linear Product map after Fit",
      MAP_LABELS,
    );
    await capture("1280x800-light-linear-product-map", dialog, {
      viewport: { width: 1280, height: 800 },
      labels: desktopMap.labels,
      overlaps: desktop.overlaps,
      innerScrollers: desktopMap.innerScrollers,
      fit: desktopFit,
    });
    await expectJunctionLegendOpensAndReturns(dialog, 0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/* ------------------------------------------------------------------------- *
 * Shared quadrant clipping and compact scroll ownership
 * ------------------------------------------------------------------------- */

/**
 * A trackpad pinch-out arrives as a trusted ctrl+wheel at the point under the
 * pointer. It must reach OVE's pinch target (the circular draggable wrapper)
 * and change the zoom viewBox instead of only rotating the map.
 */
async function expectPinchOutZoomsCircularMap(page: Page, canvas: Locator): Promise<void> {
  const svg = canvas.locator(".circularViewSvg");
  const viewBoxBefore = await svg.getAttribute("viewBox");
  const box = await canvas.boundingBox();
  expect(box, "the map canvas has a box").not.toBeNull();
  if (box === null) return;
  const targetInsidePinch = await page.evaluate(
    ([x, y]) => {
      const target = document.elementFromPoint(x, y);
      if (target === null) return null;
      target.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -24,
          clientX: x,
          clientY: y,
        }),
      );
      return target.closest(".react-draggable") !== null;
    },
    [box.x + box.width / 2, box.y + box.height / 2] as const,
  );
  expect(targetInsidePinch, "the map hit-test lands on the circular pinch target").toBe(true);
  await expect.poll(async () => svg.getAttribute("viewBox")).not.toBe(viewBoxBefore);
}

async function openReadySingleInsertProduct(
  page: Page,
  app: ElectronApplication,
  root: string,
): Promise<Locator> {
  const { insertA } = writeSingleInsertFixtures(root);
  await openThroughSeam(page, app, PUC19_FIXTURE, 1);
  await openThroughSeam(page, app, insertA, 2);
  await activateDocument(page, "SYNPUC19CV");
  const dialog = await openGibsonAssembly(page);
  await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
  await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue(/^SmaI:/u);
  await dialog.getByTestId("assembly-tab-fragments").click();
  if ((await dialog.getByTestId("assembly-row-source-0").count()) === 0) {
    await dialog.getByTestId("assembly-add-document").click();
  }
  await chooseRowSource(dialog, 0, SINGLE_INSERT_A_NAME);
  await dialog.getByTestId("assembly-row-template-0").check();
  await dialog.getByTestId("assembly-tab-product").click();
  const outcome = await choosePrimers(page, dialog);
  expect(outcome.ok, "the SmaI vector and template insert design a pair").toBe(true);
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  const choose = dialog.getByTestId("assembly-product-select-0");
  if ((await choose.count()) > 0 && !(await choose.isChecked())) await choose.check();
  await expect(dialog.getByTestId("assembly-product")).toBeVisible();
  return dialog;
}

interface ReachGeometry {
  readonly inViewport: boolean;
  readonly hiddenClips: readonly string[];
  readonly scrollerClass: string | null;
}

/** Whether the target is in the viewport, clipped by hidden overflow, and its nearest actual vertical scroller. */
async function reachGeometry(target: Locator): Promise<ReachGeometry> {
  // eslint-disable-next-line complexity, project/cognitive-complexity -- one renderer-side ancestor geometry audit
  return target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hiddenClips: string[] = [];
    let scroller: HTMLElement | null = null;
    let node = element.parentElement;
    while (node !== null && node !== document.documentElement) {
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      const border = (side: string): number => Number.parseFloat(style.getPropertyValue(side)) || 0;
      const top = box.top + border("border-top-width");
      const bottom = box.bottom - border("border-bottom-width");
      const left = box.left + border("border-left-width");
      const right = box.right - border("border-right-width");
      // Shell contract: a control below the scrollport is not reachable yet,
      // even when its coordinates are inside the window behind pinned actions.
      const clipsY = style.overflowY !== "visible";
      const clipsX = style.overflowX !== "visible";
      if (
        (clipsY && (rect.top < top - 1 || rect.bottom > bottom + 1)) ||
        (clipsX && (rect.left < left - 1 || rect.right > right + 1))
      ) {
        hiddenClips.push(typeof node.className === "string" ? node.className : node.tagName);
      }
      if (
        scroller === null &&
        node instanceof HTMLElement &&
        (style.overflowY === "auto" || style.overflowY === "scroll") &&
        node.scrollHeight > node.clientHeight + 1
      ) {
        scroller = node;
      }
      node = node.parentElement;
    }
    return {
      inViewport:
        rect.width > 0 &&
        rect.height > 0 &&
        rect.top >= -1 &&
        rect.left >= -1 &&
        rect.bottom <= window.innerHeight + 1 &&
        rect.right <= window.innerWidth + 1,
      hiddenClips,
      scrollerClass:
        scroller === null
          ? null
          : typeof scroller.className === "string"
            ? scroller.className
            : scroller.tagName,
    };
  });
}

async function hitReachable(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && (hit === element || element.contains(hit) || hit.contains(element));
  });
}

async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(0))));
}

function isReachable(facts: ReachGeometry): boolean {
  return facts.inViewport && facts.hiddenClips.length === 0;
}

async function wheelReach(page: Page, scroller: Locator, target: Locator): Promise<ReachGeometry> {
  const box = await scroller.boundingBox();
  expect(box, "the intended scroll surface has a layout box").not.toBeNull();
  let facts = await reachGeometry(target);
  if (box === null) return facts;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let step = 0; step < 16 && !isReachable(facts); step += 1) {
    await page.mouse.wheel(0, 160);
    await nextFrame(page);
    facts = await reachGeometry(target);
  }
  return facts;
}

async function keyboardReach(
  page: Page,
  focusTarget: Locator,
  target: Locator,
): Promise<ReachGeometry> {
  await focusTarget.focus();
  await page.keyboard.press("End");
  await nextFrame(page);
  let facts = await reachGeometry(target);
  for (let step = 0; step < 12 && !facts.inViewport; step += 1) {
    await page.keyboard.press("PageDown");
    await nextFrame(page);
    facts = await reachGeometry(target);
  }
  return facts;
}

/** Reach a target with real wheel/keyboard input only when it is not already visible. */
async function ensureReachable(
  page: Page,
  scroller: Locator,
  target: Locator,
  mode: "wheel" | "keyboard",
  focusTarget: Locator = scroller,
): Promise<ReachGeometry> {
  let facts = await reachGeometry(target);
  if (!isReachable(facts)) {
    facts =
      mode === "wheel"
        ? await wheelReach(page, scroller, target)
        : await keyboardReach(page, focusTarget, target);
  }
  expect(facts.hiddenClips, "no hidden-overflow ancestor clips the target").toEqual([]);
  expect(facts.inViewport, "the target is visibly reachable in the viewport").toBe(true);
  expect(await hitReachable(target), "the visible target is under the pointer").toBe(true);
  return facts;
}

test("1280x800 and 1600x1000 light: ready Product off-fold facts are reachable without hidden clipping", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root, "light");
  try {
    const dialog = await openReadySingleInsertProduct(page, app, root);
    const validation = dialog.getByTestId("assembly-quad-product-validation");
    const readiness = dialog.getByTestId("assembly-readiness-product");
    const selectedFact = dialog.getByTestId("assembly-product-truncated");
    const newDocument = dialog.getByTestId("assembly-new-document");

    for (const size of [
      { width: 1280, height: 800 },
      { width: 1600, height: 1000 },
    ] as const) {
      await resize(app, page, size);
      await nextFrame(page);
      const context = `${size.width}x${size.height} Product`;
      await validation.evaluate((element) => {
        if (element instanceof HTMLElement) element.scrollTop = 0;
      });
      const lead = await reachGeometry(readiness);
      expect(
        lead.inViewport && lead.hiddenClips.length === 0,
        `${context}: readiness stays visible at the top of the validation cell`,
      ).toBe(true);
      await ensureReachable(page, validation, selectedFact, "wheel");
      await ensureReachable(page, validation, newDocument, "keyboard");
    }
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("960x640 light: compact cells do not own scroll and the body keeps tabs and footer visible", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root, "light");
  try {
    const dialog = await openReadySingleInsertProduct(page, app, root);
    await resize(app, page, { width: 960, height: 640 });
    await nextFrame(page);

    const cells = await dialog.evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>("[data-quadrant]")].map((cell) => {
        const style = getComputedStyle(cell);
        return {
          testId: cell.dataset["testid"] ?? cell.dataset["quadrant"] ?? "cell",
          overflowY: style.overflowY,
          clipped:
            (style.overflowY === "hidden" || style.overflowY === "clip") &&
            cell.scrollHeight > cell.clientHeight + 1,
        };
      }),
    );
    for (const cell of cells) {
      expect(
        ["auto", "scroll"],
        `${cell.testId} must not own a nested compact scrollport`,
      ).not.toContain(cell.overflowY);
      expect(cell.clipped, `${cell.testId} must not clip overflowing content`).toBe(false);
    }

    const body = dialog.locator(".modal__body");
    const facts = await ensureReachable(
      page,
      body,
      dialog.getByTestId("assembly-product-truncated"),
      "wheel",
    );
    expect(
      facts.scrollerClass ?? "",
      "the compact modal body owns the route to the off-fold Product fact",
    ).toContain("modal__body");

    const activeTab = dialog.locator('.assembly-wizard__tabs [role="tab"][aria-selected="true"]');
    await expect(activeTab).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByTestId("assembly-product-create")).toBeInViewport({ ratio: 1 });
    const chrome = await dialog.evaluate((root) => {
      const rect = (selector: string) => {
        const element = root.querySelector<HTMLElement>(selector);
        if (element === null) return null;
        const box = element.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom };
      };
      return {
        viewport: window.innerHeight,
        tabs: rect(".assembly-wizard__tabs"),
        footer: rect(".modal__footer"),
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
    expect(chrome.horizontalOverflow, "the compact layout has no horizontal page overflow").toBe(
      false,
    );
    for (const [name, box] of [
      ["step tabs", chrome.tabs],
      ["footer", chrome.footer],
    ] as const) {
      expect(box, `compact ${name} render`).not.toBeNull();
      if (box === null) continue;
      expect(box.top, `compact ${name} top stays on screen`).toBeGreaterThanOrEqual(-1);
      expect(box.bottom, `compact ${name} bottom stays on screen`).toBeLessThanOrEqual(
        chrome.viewport + 1,
      );
    }
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
