/**
 * CU11 remediation-wave independent acceptance. AUTHORING ONLY.
 *
 * The coordinator serialises the Electron build and run after the three lanes
 * integrate; this lane does not launch Electron. Each case asserts a
 * user-visible outcome the independent review named, not a chosen selector
 * implementation:
 *
 *  - the blocked footer reason is not clipped and Cancel/Assemble stay
 *    reachable at 1280x800 and 960x640 in light and dark (CU11 B5/B6);
 *  - the primer glyph label on the hatch is a *text* contrast check at 4.5:1,
 *    not a 3:1 non-text hatch check. The fragments map preview draws the hatch
 *    with `sequence: false`, so it carries no base text to inspect; that pass
 *    is recorded as a manual check in the QA result instead of asserted here
 *    (CU11 B6);
 *  - a linear Fragment workspace cannot claim a Circular drawing for its
 *    horizontal source (CU11 B4);
 *  - the active multi-fragment editor is inside the compact 960x640 viewport in
 *    both themes, not below the fold (CU11 C).
 *
 * The approved product-pending and v2-shared primer-dialog states are not
 * implemented at this head. They are evidence gaps in the QA result, not
 * failures this spec may fabricate: no case here asserts pending copy or
 * shared-overlap wording.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import { VECTOR_NAME, writeTwoPartFixtures } from "../fixtures/gibson-linear/experiment";
import {
  activateDocument,
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
} from "../fixtures/gibson-linear/harness";

test.describe.configure({ timeout: 360_000 });

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

const FOOTER_VIEWPORTS: readonly { readonly label: string; readonly size: ViewportSize }[] = [
  { label: "1280x800", size: { width: 1280, height: 800 } },
  { label: "960x640", size: { width: 960, height: 640 } },
];
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const CAPTURE_DIR = process.env.SLAPGENE_CU11_CAPTURE_DIR;

/** Capture a real wizard surface and its measured state when requested. */
async function captureDialog(name: string, dialog: Locator, facts: unknown): Promise<void> {
  if (CAPTURE_DIR === undefined) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  await dialog.screenshot({ path: path.join(CAPTURE_DIR, `${name}.png`) });
  writeFileSync(
    path.join(CAPTURE_DIR, `${name}.json`),
    `${JSON.stringify(facts, null, 2)}\n`,
    "utf8",
  );
}

/** Resize the Electron content area, not the outer window: layout uses CSS px. */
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

interface ClippedText {
  readonly testId: string | null;
  readonly className: string;
  readonly text: string;
  readonly scrollWidth: number;
  readonly clientWidth: number;
}

interface FooterFacts {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly dialog: {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  };
  readonly footer: {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  };
  readonly reasonVisible: boolean;
  readonly reasonText: string;
  readonly reasonClipped: boolean;
  readonly clipped: readonly ClippedText[];
  readonly horizontalOverflow: boolean;
  readonly action: { readonly height: number; readonly inViewport: boolean };
  readonly cancel: { readonly height: number; readonly inViewport: boolean } | null;
  readonly statusText: string;
  readonly state: string | null;
}

/**
 * Read the footer as the browser laid it out. A reason is clipped when its own
 * box (or a nowrap/ellipsised child) has more content than width; the action
 * geometry is the intersection of the button with the visual viewport, not the
 * DOM presence.
 */
async function footerFacts(dialog: Locator): Promise<FooterFacts> {
  // eslint-disable-next-line complexity -- one renderer-side audit of independent geometry facts
  return dialog.evaluate((root) => {
    const dialogBox = root.getBoundingClientRect();
    const footer = root.querySelector<HTMLElement>(".modal__footer");
    if (footer === null) throw new Error("the assembly dialog has no footer");
    const footerBox = footer.getBoundingClientRect();
    const reason = footer.querySelector<HTMLElement>('[data-testid="assembly-assemble-reason"]');
    const paragraph = reason?.querySelector<HTMLElement>("p") ?? null;
    const inViewport = (element: Element | null): boolean => {
      if (element === null) return false;
      const box = element.getBoundingClientRect();
      return (
        box.top >= -1 &&
        box.left >= -1 &&
        box.bottom <= window.innerHeight + 1 &&
        box.right <= window.innerWidth + 1 &&
        box.height > 0
      );
    };
    const overflows = (element: HTMLElement | null): boolean =>
      element !== null && element.scrollWidth > element.clientWidth + 1;
    // eslint-disable-next-line complexity -- each branch is an independent truncation rule
    const clippedOf = (scope: HTMLElement): ClippedText[] => {
      const found: ClippedText[] = [];
      for (const element of [scope, ...scope.querySelectorAll<HTMLElement>("*")]) {
        if (element.closest("input, select, textarea, option") !== null) continue;
        if (element.getClientRects().length === 0 || element.clientWidth < 1) continue;
        const style = getComputedStyle(element);
        const truncates =
          style.overflowX === "hidden" ||
          style.textOverflow === "ellipsis" ||
          style.whiteSpace === "nowrap";
        if (!truncates) continue;
        if (element.scrollWidth <= element.clientWidth + 1) continue;
        found.push({
          testId: element.dataset["testid"] ?? null,
          className: typeof element.className === "string" ? element.className : "",
          text: (element.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 72),
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        });
      }
      return found;
    };
    const action = root.querySelector<HTMLElement>("[data-gx-primary-action]");
    const cancel = footer.querySelector<HTMLElement>('[data-testid="assembly-cancel"]');
    const status = root.querySelector<HTMLElement>("[data-gx-status]");
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      dialog: {
        top: dialogBox.top,
        bottom: dialogBox.bottom,
        left: dialogBox.left,
        right: dialogBox.right,
      },
      footer: {
        top: footerBox.top,
        bottom: footerBox.bottom,
        left: footerBox.left,
        right: footerBox.right,
      },
      reasonVisible: reason !== null && reason.getClientRects().length > 0,
      reasonText: (reason?.textContent ?? "").replace(/\s+/gu, " ").trim(),
      reasonClipped: overflows(reason) || overflows(paragraph),
      clipped: clippedOf(reason ?? footer),
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      action: {
        height: action?.getBoundingClientRect().height ?? 0,
        inViewport: inViewport(action),
      },
      cancel:
        cancel === null
          ? null
          : { height: cancel.getBoundingClientRect().height, inViewport: inViewport(cancel) },
      statusText: (status?.textContent ?? "").replace(/\s+/gu, " ").trim(),
      state: root.getAttribute("data-gx-state"),
    };
  });
}

/** Open the blocked single-insert dialog over the two verified sources. */
async function openBlockedDialog(
  page: Page,
  app: ElectronApplication,
  root: string,
): Promise<Locator> {
  const fixtures = writeTwoPartFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, VECTOR_NAME);
  return openGibsonAssembly(page);
}

for (const theme of ["light", "dark"] as const) {
  for (const viewport of FOOTER_VIEWPORTS) {
    test(`${viewport.label} ${theme}: blocked footer text is readable and both actions stay reachable`, async () => {
      const root = createWorkspaceRoot();
      const { app, page } = await launchApp(root, theme);
      try {
        await resize(app, page, viewport.size);
        const dialog = await openBlockedDialog(page, app, root);
        const facts = await footerFacts(dialog);
        await captureDialog(`${viewport.label}-${theme}-blocked-footer`, dialog, facts);

        expect(facts.viewport).toEqual(viewport.size);
        // The dialog and its footer are on screen, not pushed past the viewport.
        expect(facts.dialog.top, "dialog top is on screen").toBeGreaterThanOrEqual(-1);
        expect(facts.dialog.bottom, "dialog bottom is on screen").toBeLessThanOrEqual(
          facts.viewport.height + 1,
        );
        expect(facts.footer.bottom, "footer bottom is inside the dialog").toBeLessThanOrEqual(
          facts.dialog.bottom + 1,
        );
        expect(facts.footer.top, "footer top is inside the dialog").toBeGreaterThanOrEqual(
          facts.dialog.top - 1,
        );
        expect(facts.horizontalOverflow, "no horizontal page overflow").toBe(false);

        // The review defect: the blocked reason is clipped by nowrap/ellipsis.
        // A removed footer reason is allowed, but if it is present it must be
        // fully readable and not duplicate the readiness status.
        if (facts.reasonVisible) {
          expect(facts.reasonText.length, "the footer reason keeps its text").toBeGreaterThan(0);
          expect(
            facts.reasonClipped,
            `the footer reason is clipped: ${JSON.stringify(facts.clipped)}`,
          ).toBe(false);
        }
        expect(
          facts.clipped,
          `no footer text is truncated: ${JSON.stringify(facts.clipped)}`,
        ).toEqual([]);
        // The one blocker must remain named by the readiness projection.
        expect(facts.statusText, "the readiness projection names the blocker").not.toBe("");
        expect(facts.state, "a blocked dialog is not reported as ready").not.toBe("ready");

        // The primary creation action is visible, at least 32 px high and in
        // the viewport; Cancel, when present, is a real reachable control.
        expect(facts.action.height, "Assemble is at least 32 px high").toBeGreaterThanOrEqual(32);
        expect(facts.action.inViewport, "Assemble is inside the viewport").toBe(true);
        if (facts.cancel !== null) {
          expect(facts.cancel.height, "Cancel is at least 24 px high").toBeGreaterThanOrEqual(24);
          expect(facts.cancel.inViewport, "Cancel is inside the viewport").toBe(true);
        }
        await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
      } finally {
        await closeAndCleanup({ app, page, root });
      }
    });
  }
}

/* ------------------------------------------------------------------------- *
 * Multi-fragment fixture
 *
 * Two ordered inserts over the multi spec's 200 bp circular vector. Only the
 * selected-editor geometry is asserted here; the junction overview needs the
 * full primer design and remains a case-matrix item.
 * ------------------------------------------------------------------------- */

const MULTI_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret (synthetic DNA fixture, AWS-key heuristic false positive)
const MULTI_INSERTS = [
  {
    name: "MULTI_A",
    feature: "A_CDS",
    left: "TTGACCGTACCTGATCGTAC",
    right: "GGCATTAGCGGATCCTTAGCAAGGTTACCAGGGGTTACGC",
    cds: "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC",
  },
  {
    name: "MULTI_B",
    feature: "B_CDS",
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
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 13-DEC-2026`,
    "DEFINITION  CU11 multi-fragment acceptance fixture.",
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
        { type: "CDS", start: 21, end: 80, label: insert.feature },
      ]),
      "utf8",
    );
    return target;
  });
  return { vector, inserts };
}

const GIBSON_VECTOR_NAME = "GIBSON_VEC";
const GIBSON_INSERT_NAME = "GIBSON_INS";
const GIBSON_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret (synthetic DNA fixture, AWS-key heuristic false positive)
const GIBSON_INSERT = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";

function writeGibsonFixtures(root: string): { readonly vector: string; readonly insert: string } {
  const vector = path.join(root, "gibson-vector.gb");
  const insert = path.join(root, "gibson-insert.gb");
  writeFileSync(vector, genbank(GIBSON_VECTOR_NAME, "circular", GIBSON_VECTOR, []), "utf8");
  writeFileSync(insert, genbank(GIBSON_INSERT_NAME, "linear", GIBSON_INSERT, []), "utf8");
  return { vector, insert };
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: the active multi-fragment editor is visible at 960x640`, async () => {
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
      await expect(dialog.getByTestId("assembly-fragments-count")).toContainText("2 fragments");

      for (const [index, insert] of MULTI_INSERTS.entries()) {
        await dialog.getByTestId(`assembly-row-activate-${String(index)}`).click();
        const source = dialog.getByTestId(`assembly-row-source-${String(index)}`);
        await source.selectOption(
          await optionValueFor(dialog, `assembly-row-source-${String(index)}`, insert.name),
        );
        const workspace = dialog.getByTestId("assembly-fragment-workspace");
        await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
        await expect(workspace).toHaveAttribute("data-display-style", "horizontal");
        const circular = workspace.getByTestId("assembly-fragment-workspace-display-circular");
        await expect(circular).toBeDisabled();
        await expect(circular).toHaveAttribute("aria-pressed", "false");
        await expect(
          workspace.getByTestId("assembly-fragment-workspace-display-horizontal"),
        ).toHaveAttribute("aria-pressed", "true");
        await workspace.getByText(insert.feature).filter({ visible: true }).first().click();
        await expect(dialog.getByTestId(`assembly-row-region-${String(index)}`)).toHaveValue(
          "selection",
        );
      }

      // The lane's layout correction runs when the selected editor changes.
      // Move away from row 1 before resizing so activating it again at compact
      // size exercises the actual selection-to-editor reveal path.
      await dialog.getByTestId("assembly-row-activate-0").click();
      await expect(dialog.getByTestId("assembly-row-activate-0")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await resize(app, page, { width: 960, height: 640 });
      const activate = dialog.getByTestId("assembly-row-activate-1");
      await activate.click();
      await expect(activate).toHaveAttribute("aria-pressed", "true");
      await expect(dialog.getByTestId("assembly-fragment-inspector")).toBeVisible();
      // The active row's source, name, and region controls are the editor; a
      // compact layout that starts them below the fold fails the journey.
      for (const testId of [
        "assembly-row-source-1",
        "assembly-row-name-1",
        "assembly-row-region-1",
      ]) {
        await expect(dialog.getByTestId(testId), `${testId} is below the fold`).toBeInViewport({
          ratio: 1,
        });
      }
      await expect(dialog.getByTestId("assembly-product-create")).toBeInViewport({ ratio: 1 });
      await captureDialog(`${theme}-960x640-multi-fragment`, dialog, {
        viewport: { width: 960, height: 640 },
        dialog: await dialog.boundingBox(),
        activeRow: 1,
        source: await dialog.getByTestId("assembly-row-source-1").boundingBox(),
        name: await dialog.getByTestId("assembly-row-name-1").boundingBox(),
        region: await dialog.getByTestId("assembly-row-region-1").boundingBox(),
        create: await dialog.getByTestId("assembly-product-create").boundingBox(),
      });
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

for (const viewport of FOOTER_VIEWPORTS) {
  test(`${viewport.label} light: capture the ready Gibson Product workspace`, async () => {
    const root = createWorkspaceRoot();
    const fixtures = writeGibsonFixtures(root);
    const { app, page } = await launchApp(root, "light");
    try {
      await resize(app, page, viewport.size);
      await openThroughSeam(page, app, fixtures.vector, 1);
      await openThroughSeam(page, app, fixtures.insert, 2);
      await activateDocument(page, GIBSON_VECTOR_NAME);
      const dialog = await openGibsonAssembly(page, "Insert Fragment…");
      await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
      await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:63");

      await dialog.getByTestId("assembly-tab-fragments").click();
      await dialog.getByTestId("assembly-add-document").click();
      await dialog
        .getByTestId("assembly-row-source-0")
        .selectOption(await optionValueFor(dialog, "assembly-row-source-0", GIBSON_INSERT_NAME));
      await dialog.getByTestId("assembly-row-template-0").check();

      await dialog.getByTestId("assembly-tab-product").click();
      await dialog.getByTestId("assembly-gibson-choose-primers").click();
      const primerDialog = page.getByTestId("assembly-primer-dialog");
      await expect(primerDialog).toBeVisible();
      await primerDialog.getByTestId("assembly-primer-overlap-40").check();
      await primerDialog.getByTestId("assembly-primer-choose").click();
      await expect(primerDialog).toHaveCount(0);
      await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
      await expect(dialog.getByTestId("assembly-junctions")).toBeVisible();
      await captureDialog(`${viewport.label}-light-gibson-product`, dialog, {
        viewport: viewport.size,
        dialog: await dialog.boundingBox(),
        map: await dialog.getByTestId("assembly-product-preview-canvas").boundingBox(),
        products: await dialog.getByTestId("assembly-products-summary").innerText(),
        junctions: await dialog.getByTestId("assembly-junctions").boundingBox(),
      });
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

async function expectRestrictionLayout(dialog: Locator, desktop: boolean): Promise<void> {
  const footer = dialog.locator(".modal__footer");
  await expect(footer).toHaveCount(1);
  for (const button of ["Cancel", "Create product"]) {
    await expect(footer.getByRole("button", { name: button, exact: true })).toBeInViewport({
      ratio: 1,
    });
  }
  if (!desktop) return;
  const geometry = await dialog.evaluate((root) => {
    const box = (selector: string) => {
      const node = root.querySelector(selector);
      if (!node) throw new Error(`Missing ${selector}`);
      return node.getBoundingClientRect();
    };
    const map = box('[data-quadrant="dna"]');
    const config = box('[data-quadrant="config"]');
    const lower = box('[data-quadrant="primers"]');
    const actions = box(".modal__footer");
    return {
      width: map.width / (config.right - map.left),
      height: map.height / (lower.bottom - map.top),
      below: actions.top >= config.bottom - 1,
      aligned: actions.left >= config.left - 1 && actions.right <= config.right + 1,
    };
  });
  expect(geometry.width).toBeGreaterThanOrEqual(0.65);
  expect(geometry.width).toBeLessThanOrEqual(0.75);
  expect(geometry.height).toBeGreaterThanOrEqual(0.6);
  expect(geometry.height).toBeLessThanOrEqual(0.7);
  expect(geometry.aligned && geometry.below).toBe(true);
}

/** Choose the first two offered vector cuts through the shared site selects. */
async function chooseFirstTwoVectorCuts(dialog: Locator): Promise<readonly string[]> {
  const first = dialog.getByTestId("cloning-vector-first-cut");
  const second = dialog.getByTestId("cloning-vector-second-cut");
  const firstValue = await first.locator("option").nth(1).getAttribute("value");
  if (firstValue === null) throw new Error("missing vector cuts");
  await first.selectOption(firstValue);
  const secondValue = await second.locator("option").nth(1).getAttribute("value");
  if (secondValue === null) throw new Error("missing second vector cut");
  await second.selectOption(secondValue);
  return [firstValue, secondValue];
}

/** Pick an insert source from the shared document selector by visible name. */
async function chooseInsertSource(dialog: Locator, name: string): Promise<void> {
  const select = dialog.getByTestId("cloning-insert-document");
  const value = await select.evaluate((element, wanted) => {
    const options = [...(element as HTMLSelectElement).options];
    return (
      options.find((option) => (option.textContent ?? "").trim().startsWith(`${wanted} (`))
        ?.value ?? ""
    );
  }, name);
  if (value === "") throw new Error(`insert source ${name} is not offered`);
  await select.selectOption(value);
}

for (const theme of ["light", "dark"] as const) {
  for (const viewport of FOOTER_VIEWPORTS) {
    test(`${viewport.label} ${theme}: restriction cloning uses the shared Vector/Fragment/Product shell`, async () => {
      const root = createWorkspaceRoot();
      const { app, page } = await launchApp(root, theme);
      try {
        await resize(app, page, viewport.size);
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

        // Use a real restriction digest product as the insert source so the
        // Fragment workspace can inspect its published prepared ends.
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
        await expect(page.getByTestId("document-tab").nth(0)).toHaveAttribute(
          "aria-selected",
          "true",
        );

        await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
        await page
          .getByRole("menu", { name: "Actions menu" })
          .getByRole("menuitem", { name: /^Insert Fragment…/u })
          .click();
        const dialog = page.getByTestId("cloning-dialog");
        await expect(dialog).toBeVisible();
        const sourceMap = dialog.getByTestId("cloning-source-workspace-canvas");
        await expect(sourceMap).toBeVisible();
        await expectRestrictionLayout(dialog, viewport.size.width >= 1100);
        const selectedCutIds = await chooseFirstTwoVectorCuts(dialog);
        await expect(dialog.getByTestId("cloning-vector-first-cut")).toHaveValue(/.+/u);
        await expect(dialog.getByTestId("cloning-vector-second-cut")).toHaveValue(/.+/u);
        await captureDialog(`${viewport.label}-${theme}-restriction-vector`, dialog, {
          viewport: viewport.size,
          dialog: await dialog.boundingBox(),
          sourceMap: await sourceMap.boundingBox(),
          selectedCuts: selectedCutIds.length,
        });

        await dialog.getByRole("tab", { name: "Fragment", exact: true }).click();
        await dialog.getByTestId("cloning-insert-add").click();
        await chooseInsertSource(dialog, fragmentName);
        const fragmentMap = dialog.getByTestId("cloning-fragment-workspace-canvas");
        await expect(fragmentMap).toBeVisible();
        await expectRestrictionLayout(dialog, viewport.size.width >= 1100);
        // The desktop grid gives the Fragment config a narrow column. The insert
        // row must fit it without a horizontal scrollbar that hides the document
        // picker; the compact layout is already full width.
        const fragmentConfig = dialog.getByTestId("cloning-quad-fragment-config");
        await expect
          .poll(() => fragmentConfig.evaluate((node) => node.scrollWidth - node.clientWidth))
          .toBeLessThanOrEqual(1);
        await captureDialog(`${viewport.label}-${theme}-restriction-fragment`, dialog, {
          viewport: viewport.size,
          dialog: await dialog.boundingBox(),
          fragmentMap: await fragmentMap.boundingBox(),
          selectedDocument: fragmentName,
        });

        await dialog.getByRole("tab", { name: "Product", exact: true }).click();
        const readiness = dialog.getByTestId("cloning-readiness");
        await expect(readiness).toHaveAttribute("data-state", "ready");
        const productCanvas = dialog.getByTestId("cloning-product-workspace-canvas");
        await expect(productCanvas).toBeVisible();
        await expect(productCanvas).toHaveAttribute("data-marker-count", "2");
        await expect(dialog.getByTestId("cloning-product-create")).toBeEnabled();
        await expectRestrictionLayout(dialog, viewport.size.width >= 1100);
        await captureDialog(`${viewport.label}-${theme}-restriction-product-ready`, dialog, {
          viewport: viewport.size,
          dialog: await dialog.boundingBox(),
          readiness: await readiness.getAttribute("data-state"),
          preview: await productCanvas.boundingBox(),
        });
      } finally {
        await closeAndCleanup({ app, page, root });
      }
    });
  }
}
