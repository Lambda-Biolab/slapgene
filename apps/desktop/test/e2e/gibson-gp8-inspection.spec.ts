/**
 * GP8 acceptance E2E: the selected product is fully inspectable.
 *
 * One circular Gibson product is built from the verified linear harness (a
 * direct linear vector plus a PCR insert pair with 40-base terminal arms). The
 * product therefore carries mapped source features and the designed pair's
 * placed primers, and it closes into two junctions.
 *
 * The assertions cover the inspector contract only:
 *
 *  - Map / Sequence / Enzymes / Primers exist and each panel is the visible
 *    one for its tab;
 *  - selecting a feature row marks its span in the Sequence view and adds one
 *    highlight pass to the product map;
 *  - the junction summary lists every junction, and choosing a junction draws
 *    that junction's window (only the selected one, by design);
 *  - the map legend's junction action opens the same shared junction detail,
 *    highlights the current junction on the map, and the Focus sequence action
 *    switches the inspector to the Sequence tab scrolled to the junction's
 *    position, with the highlight persisting across tab switches (CU08);
 *  - CU09 keyboard focus: the legend open moves focus to the detail heading, a
 *    repeated Focus for the same junction re-centers the rows after a manual
 *    scroll, and Back returns to the legend launcher while it is reachable;
 *  - at 1280x800 and 1280x900 the inspector tabs, the junction selector and the
 *    footer action stay visible and clickable.
 *
 * Resizing uses `BrowserWindow.setContentSize`, the supported Electron path:
 * Playwright's `page.setViewportSize` is not implemented for Electron pages
 * (its delegate throws "Method not implemented"), so the window itself is
 * resized and the resulting inner size is polled.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  HOMOLOGY_LENGTH,
  INSERT_NAME,
  INSERT_RESIDUES,
  INSERT_SPAN,
  PRODUCT_LENGTH,
  VECTOR_LENGTH,
  VECTOR_NAME,
  VECTOR_RESIDUES,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";
import {
  activateDocument,
  choosePrimers,
  chooseRowSource,
  closeAndCleanup,
  createWorkspaceRoot,
  expectDirectLinearVector,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  selectRowFeature,
  waitForScience,
} from "../fixtures/gibson-linear/harness";
import { audit, axeSource, expectNoSeriousViolations } from "../fixtures/gibson2/harness";

test.describe.configure({ timeout: 300_000 });

const TAB_IDS = ["map", "sequence", "enzymes", "primers", "provenance"] as const;

const PRODUCT_SEQUENCE_DETAIL_BOXES = [
  "assembly-junction-detail-heading",
  "assembly-junction-back",
  "assembly-junction-previous",
  "assembly-junction-next",
  "assembly-junction-focus-sequence",
  "assembly-junction-sequence-0",
  "assembly-junction-features-0-item-0",
  "assembly-junction-primers-0-item-0",
] as const;

const HOMOLOGY_EVIDENCE_DETAIL_BOXES = [
  "assembly-junction-detail-heading",
  "assembly-junction-back",
  "assembly-junction-previous",
  "assembly-junction-next",
  "assembly-junction-focus-sequence",
  "assembly-junction-view-tabs",
  `assembly-junction-view-product-sequence`,
  `assembly-junction-view-join-evidence`,
  "assembly-junction-join-evidence",
  "assembly-junction-join-evidence-summary",
  "assembly-junction-join-evidence-side-left-sequence",
  "assembly-junction-join-evidence-shared-sequence",
] as const;

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** Open both sources and leave the vector active, as the verified specs do. */
async function openDocuments(page: Page, app: ElectronApplication, root: string): Promise<void> {
  const fixtures = writeTwoPartFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, VECTOR_NAME);
}

/** Select the insert source and its annotated kept region, then mark it a template. */
async function configureInsertRow(dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await selectRowFeature(
    dialog,
    0,
    WINDOW_FEATURE,
    `residues ${String(INSERT_SPAN.start + 1)}–${String(INSERT_SPAN.end)}`,
  );
}

/** Resize the Electron window and wait for the renderer to see the new size. */
async function resizeViewport(
  app: ElectronApplication,
  page: Page,
  size: ViewportSize,
): Promise<void> {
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

/** Every inspector tab switchable, its panel visible, nothing pushed off-screen. */
async function expectInspectorReachableAt(dialog: Locator, size: ViewportSize): Promise<void> {
  for (const tab of TAB_IDS) {
    const control = dialog.getByTestId(`assembly-product-inspector-tab-${tab}`);
    await expect(control, `${String(size.height)}px: ${tab} tab is not visible`).toBeVisible();
    await expect(control, `${String(size.height)}px: ${tab} tab is clipped`).toBeInViewport({
      ratio: 1,
    });
    await control.click();
    await expect(
      dialog.getByTestId(`assembly-product-inspector-${panelTestId(tab)}`),
    ).toBeVisible();
  }
  // The junction selector and the one footer action stay reachable at the same
  // viewport; no essential control is clipped behind them.
  await expect(dialog.getByTestId("assembly-junction-select-0")).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByTestId("assembly-junction-select-1")).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByTestId("assembly-product-create")).toBeInViewport({ ratio: 1 });
}

/** The open junction detail's initial cell fit and required-control boxes. */
async function junctionDetailCellFit(
  dialog: Locator,
  required: readonly string[] = PRODUCT_SEQUENCE_DETAIL_BOXES,
): Promise<{
  readonly scrollTop: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
  readonly cellTop: number;
  readonly cellBottom: number;
  readonly boxes: readonly {
    readonly testid: string;
    readonly top: number | null;
    readonly bottom: number | null;
  }[];
} | null> {
  return dialog.getByTestId("assembly-quad-product-schematic").evaluate((cell, requiredTestIds) => {
    const detail = cell.querySelector('[data-testid="assembly-junction-detail"]');
    if (detail === null) return null;
    const cellRect = cell.getBoundingClientRect();
    return {
      scrollTop: cell.scrollTop,
      clientHeight: cell.clientHeight,
      scrollHeight: cell.scrollHeight,
      cellTop: cellRect.top,
      cellBottom: cellRect.bottom,
      boxes: requiredTestIds.map((testid) => {
        const element = cell.querySelector(`[data-testid="${testid}"]`);
        if (element === null) return { testid, top: null, bottom: null };
        const rect = element.getBoundingClientRect();
        return { testid, top: rect.top, bottom: rect.bottom };
      }),
    };
  }, required);
}

/** Assert the open detail fits its registered compact cell without cell scroll. */
async function expectJunctionDetailFitsCell(
  dialog: Locator,
  required: readonly string[] = PRODUCT_SEQUENCE_DETAIL_BOXES,
): Promise<void> {
  const fit = await junctionDetailCellFit(dialog, required);
  expect(fit, "the junction detail is present in its schematic cell").not.toBeNull();
  expect(fit!.scrollTop, "the detail opens at the cell's initial scroll").toBe(0);
  expect(
    fit!.scrollHeight - fit!.clientHeight,
    "the detail fits the compact schematic cell",
  ).toBeLessThanOrEqual(1);
  for (const box of fit!.boxes) {
    expect(box.top, `${box.testid} is rendered`).not.toBeNull();
    expect(box.top!, `${box.testid} starts inside the compact cell`).toBeGreaterThanOrEqual(
      fit!.cellTop - 1,
    );
    expect(box.bottom!, `${box.testid} ends inside the compact cell`).toBeLessThanOrEqual(
      fit!.cellBottom + 1,
    );
  }
}

/** The body test id a tab's panel renders. */
function panelTestId(tab: (typeof TAB_IDS)[number]): string {
  if (tab === "map") return "map";
  if (tab === "sequence") return "sequence";
  if (tab === "enzymes") return "enzymes";
  if (tab === "provenance") return "provenance";
  return "primers-tab";
}

// eslint-disable-next-line complexity -- one end-to-end inspection flow covers every inspector panel and compact geometry
test("the selected product is fully inspectable and every junction is selectable", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root);
  try {
    await openDocuments(page, app, root);
    const dialog = await openGibsonAssembly(page);

    // ------------------------------------------------------ Build the product
    await dialog.getByTestId("assembly-tab-vector").click();
    await expectDirectLinearVector(dialog, { name: VECTOR_NAME, length: VECTOR_LENGTH });
    await configureInsertRow(dialog);
    const designed = await choosePrimers(page, dialog);
    expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
    if (!designed.ok) return;

    await dialog.getByTestId("assembly-tab-product").click();
    const science = await waitForScience(dialog);
    expect(science.outcome, science.text).toBe("product");
    if (science.outcome !== "product") return;
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");

    // The sole candidate has no selector; its exact candidate facts stay
    // visible once while the unnecessary summary and duplicate selected length
    // and join count are visually hidden but remain accessible.
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-products-summary")).toHaveClass(/visually-hidden/u);
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${PRODUCT_LENGTH.toLocaleString("en-US")} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-composition-0")).toBeVisible();
    const selectedFacts = await dialog.evaluate((root) => {
      const facts = root.querySelector(".assembly-product__summary > .visually-hidden");
      const length = root.querySelector('[data-testid="assembly-product-length"]');
      const summary = root.querySelector('[data-testid="assembly-products-summary"]');
      if (facts === null || length === null || summary === null) return null;
      return {
        lengthText: length.textContent ?? "",
        factsPosition: getComputedStyle(facts).position,
        summaryPosition: getComputedStyle(summary).position,
      };
    });
    expect(selectedFacts, "the selected product facts render").not.toBeNull();
    expect(selectedFacts?.lengthText).toContain(`${PRODUCT_LENGTH.toLocaleString("en-US")} bp`);
    expect(selectedFacts?.factsPosition).toBe("absolute");
    expect(selectedFacts?.summaryPosition).toBe("absolute");

    // ---------------------------------------------------------- Inspector tabs
    await expect(dialog.getByTestId("assembly-product-inspector-tab-map")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-inspector-tab-sequence")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-inspector-tab-enzymes")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-inspector-tab-primers")).toBeVisible();

    const mapCanvas = dialog.getByTestId("assembly-product-preview-canvas");
    await expect(mapCanvas).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-inspector-map")).toBeVisible();
    const groupsBefore = Number(await mapCanvas.getAttribute("data-group-count"));

    // Sequence: the payload residues, one mapped feature and the placed pair.
    await dialog.getByTestId("assembly-product-inspector-tab-sequence").click();
    await expect(dialog.getByTestId("assembly-product-inspector-sequence")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-inspector-residues")).toBeVisible();
    // The rows really mount and draw: the fork's forward-row sequence text
    // carries the product's own bases (the vector head and the kept insert),
    // and the mapped source features draw their lane, the way the adapter
    // browser tests assert a mounted row surface. The row container's text
    // alone also carries the drawn annotations' own label text (the fork's
    // SVG <title> strings and name labels), which would split a contiguous
    // residue run, so the bases come from the forward rows' sequence elements
    // (`.ve-row-item-sequence`) and nothing else.
    const residuesCanvas = dialog.locator(
      '[data-testid="assembly-product-inspector-residues-canvas"]',
    );
    const productRows = residuesCanvas.locator(".veRowView");
    await expect(productRows).toBeVisible();
    const readProductRowText = async (): Promise<string> =>
      (await productRows.locator(".ve-row-item-sequence").allTextContents())
        .join("")
        .replace(/\s+/gu, "");
    // The rows really mount and draw. The viewport is fixed-height and the rows
    // are virtualized, so the bases come from the forward rows' sequence
    // elements (`.ve-row-item-sequence`) alone; the row container's own text
    // would mix the drawn annotations' label text into the residues. The first
    // viewport draws the product's head and the mapped source features' lane.
    expect(await readProductRowText(), "the sequence rows draw the vector head").toContain(
      VECTOR_RESIDUES.slice(0, 40),
    );
    expect(
      await residuesCanvas.locator(".veRowViewFeature").count(),
      "the mapped source features draw their row lane",
    ).toBeGreaterThan(0);
    // Product contract: open the secondary index without nesting another
    // scrollport around the main OVE Sequence viewport on entry.
    const inspector = dialog.getByTestId("assembly-product-inspector-content");
    expect(
      await inspector.evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(1);
    await dialog.getByTestId("assembly-product-annotation-summary").click();
    const featureRow = dialog.getByTestId("assembly-product-inspector-feature-0");
    await expect(featureRow).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-inspector-primer-0")).toBeVisible();

    // Selecting the feature marks its span in the sequence rows...
    await featureRow.click();
    await expect(dialog.getByTestId("assembly-product-inspector-residues")).toHaveAttribute(
      "data-group-count",
      "1",
    );
    // ...as a rendered highlight pass on the rows themselves, carrying the
    // highlight's owned class.
    expect(
      await residuesCanvas.locator(".product-inspector__selection-highlight").count(),
      "the chosen feature's span draws as a highlight pass on the rows",
    ).toBeGreaterThanOrEqual(1);
    await expect(dialog.getByTestId("assembly-product-inspector-selection")).toContainText(
      "Selected feature",
    );

    // The viewport is virtualized, so the product's final base is not in the
    // first viewport. Scrolling the rows to the product's end must bring it
    // into view: that proves the whole product is reachable through the scroll,
    // not merely its first viewport.
    await productRows.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect
      .poll(async () => (await readProductRowText()).includes(INSERT_RESIDUES.slice(1360, 1400)), {
        timeout: 10_000,
      })
      .toBe(true);
    expect(
      await readProductRowText(),
      "the sequence rows reach the product's final base",
    ).toContain(INSERT_RESIDUES.slice(1360, 1400));

    // ...and the Map tab draws one more highlight pass for the same span.
    await dialog.getByTestId("assembly-product-inspector-tab-map").click();
    await expect(dialog.getByTestId("assembly-product-inspector-map-selection")).toContainText(
      "marked on this map",
    );
    await expect(mapCanvas).toBeVisible();
    await expect
      .poll(async () =>
        Number(
          await dialog
            .getByTestId("assembly-product-preview-canvas")
            .getAttribute("data-group-count"),
        ),
      )
      .toBeGreaterThan(groupsBefore);

    // Enzymes: a science lookup on the payload residues, never a second product.
    await dialog.getByTestId("assembly-product-inspector-tab-enzymes").click();
    await expect(dialog.getByTestId("assembly-product-inspector-enzymes")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-inspector-enzymes")).toContainText(
      /recognition site/u,
    );

    // Primers: the same placed pair the map draws, with spans and strands.
    await dialog.getByTestId("assembly-product-inspector-tab-primers").click();
    await expect(dialog.getByTestId("assembly-product-inspector-primers-tab")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-inspector-primer-0")).toContainText("strand");

    // ----------------------------------------------------- Junction summary
    await expect(dialog.getByTestId("assembly-junctions")).toHaveAttribute(
      "data-junction-count",
      "2",
    );
    await expect(dialog.locator('[data-testid^="assembly-junction-select-"]')).toHaveCount(2);

    // The panel opens in the overview: one summary row per junction and no
    // window drawn until a row or marker opens the detail in place (CU08).
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-junction-sequence-1")).toHaveCount(0);

    // Open junction 1's detail from its summary row's button (a native
    // control). The detail draws that junction's window only; junction 2's is
    // not drawn.
    await dialog.getByTestId("assembly-junction-select-0").click();
    const junctionDetail = dialog.getByTestId("assembly-junction-detail");
    await expect(junctionDetail).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-preview-0-canvas")).toBeVisible();
    // CU11: a preview no host opted in keeps the shipped passive behavior: no
    // interaction modifier and no marker token is minted for its marker.
    await expect(dialog.getByTestId("assembly-junction-preview-0")).not.toHaveClass(
      /static-map-preview--markers/u,
    );
    await expect(
      dialog.getByTestId("assembly-junction-preview-0").locator('[class*="og-map-marker--"]'),
    ).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-junction-sequence-1")).toHaveCount(0);

    // CU11 state closure: the selected sequence window is the visible detail,
    // not stacked under a redundant map and prose, and it fits the 240 px
    // schematic cell at the initial scroll position with every primary
    // control and item reachable.
    await expectJunctionDetailFitsCell(dialog);
    await expect(junctionDetail.locator(".static-map-preview")).toHaveCount(0);
    await expect(junctionDetail.locator(".veLinearView")).toHaveCount(0);

    // The passive pinned row view draws both strands and OVE's own local tick
    // axis. The whole-window product-coordinate strip states the real product
    // intervals separately; no per-row product alignment is claimed.
    const firstWindowCanvas = dialog.getByTestId("assembly-junction-sequence-0-canvas");
    await expect(firstWindowCanvas.locator(".ve-sequence-reverse").first()).toBeVisible();
    const firstWindowAxis = firstWindowCanvas.locator(".veRowViewAxis").first();
    await expect(firstWindowAxis).toBeVisible();
    const firstAxisLabel = firstWindowAxis.locator("text").first();
    await expect(firstAxisLabel).toBeVisible();
    await expect(firstAxisLabel).toHaveAttribute("data-tick-mark", "1");
    const firstProductStrip = dialog.getByTestId("assembly-junction-product-strip-0");
    await expect(firstProductStrip).toBeVisible();
    await expect(firstProductStrip).toHaveAttribute("data-window-product", "2561–2640");
    await expect(firstProductStrip).toHaveAttribute("data-fusion", "2601");
    await expect(firstProductStrip).toHaveAttribute("data-closure", "false");
    await expect(dialog.getByTestId("assembly-junction-window-0")).toContainText(
      "Window product 2561–2640 · fusion at 2601",
    );
    await expect(dialog.getByTestId("assembly-junction-product-strip-shared-0")).toContainText(
      "Shared interval 2561–2600",
    );
    await expect(dialog.getByTestId("assembly-junction-product-strip-axis-0")).toHaveText(
      "Row axis: local",
    );
    await expect(
      firstProductStrip.locator(".assembly-junction__product-strip-shared").first(),
    ).toBeVisible();
    await expect(
      firstProductStrip.locator(".assembly-junction__product-strip-boundary"),
    ).toHaveCount(1);

    // The already-projected shared interval is highlighted on the rows
    // distinctly from the boundary marker and the clicked item selection.
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toHaveAttribute(
      "data-highlight-spans",
      /.+/u,
    );
    await expect(
      firstWindowCanvas.locator(".gibson-preview--junction-homology").first(),
    ).toBeVisible();
    // The window really mounts and draws: its row text carries the vector
    // tail and the kept insert head, and the boundary marker renders with
    // its owned class through the selection channel.
    const firstWindowRows = dialog.locator(
      '[data-testid="assembly-junction-sequence-0-canvas"] .veRowView',
    );
    await expect(firstWindowRows).toBeVisible();
    // Reason: the forward rows' sequence elements carry the bases alone; each
    // row also mounts a reverse `.ve-row-item-sequence` between the forward
    // rows, and the container's own text mixes annotation label text into the
    // residues.
    const firstWindowText = (
      await firstWindowRows
        .locator(".ve-row-item-sequence:not(:has(.ve-sequence-reverse))")
        .allTextContents()
    )
      .join("")
      .replace(/\s+/gu, "");
    expect(firstWindowText, "the junction window draws the vector tail").toContain(
      VECTOR_RESIDUES.slice(2560, 2600),
    );
    expect(firstWindowText, "the junction window draws the kept insert head").toContain(
      INSERT_RESIDUES.slice(600, 640),
    );
    expect(
      await dialog.locator(".gibson-preview--junction").count(),
      "the boundary marker draws through the fork's selection channel",
    ).toBeGreaterThanOrEqual(1);
    // The compact whole-window display keeps the full primer bases string
    // inside the single passive row with no horizontal DOM overflow.
    const primerFit = await firstWindowCanvas.evaluate((canvas) => {
      const row = canvas.querySelector<HTMLElement>(".veRowView");
      const primer = canvas.querySelector<SVGTextElement>(".tg-primer-bases");
      if (row === null || primer === null) return null;
      const rowRect = row.getBoundingClientRect();
      const primerRect = primer.getBoundingClientRect();
      const contentLeft = rowRect.left + row.clientLeft;
      const contentRight = contentLeft + row.clientWidth;
      return {
        primerChars: (primer.textContent ?? "").replace(/\s+/gu, "").length,
        primerLeft: primerRect.left,
        primerRight: primerRect.right,
        rowTop: rowRect.top,
        rowBottom: rowRect.bottom,
        primerTop: primerRect.top,
        primerBottom: primerRect.bottom,
        contentLeft,
        contentRight,
        horizontalOverflow: row.scrollWidth - row.clientWidth,
        verticalOverflow: row.scrollHeight - row.clientHeight,
      };
    });
    expect(primerFit, "the primer bases text and row scroller render").not.toBeNull();
    const primerItemText = (
      await dialog.getByTestId("assembly-junction-primers-0-item-0").innerText()
    ).replace(/\s+/gu, " ");
    const primerSpan = /product (\d+)–(\d+)/u.exec(primerItemText);
    expect(primerSpan, "the primer item publishes its product span").not.toBeNull();
    const primerBindingLength = Number(primerSpan![2]) - Number(primerSpan![1]) + 1;
    expect(primerFit!.primerChars, "the full primer bases string is present").toBe(
      HOMOLOGY_LENGTH + primerBindingLength,
    );
    expect(
      primerFit!.primerLeft,
      "the primer bases start inside the row content",
    ).toBeGreaterThanOrEqual(primerFit!.contentLeft - 1);
    expect(
      primerFit!.primerRight,
      "the last primer glyph ends inside the row content",
    ).toBeLessThanOrEqual(primerFit!.contentRight + 1);
    expect(primerFit!.primerTop).toBeGreaterThanOrEqual(primerFit!.rowTop - 1);
    expect(primerFit!.primerBottom).toBeLessThanOrEqual(primerFit!.rowBottom + 1);
    expect(
      primerFit!.horizontalOverflow,
      "the compact window row has no horizontal DOM overflow",
    ).toBeLessThanOrEqual(1);
    expect(
      primerFit!.verticalOverflow,
      "the compact window fits one passive row without vertical overflow",
    ).toBeLessThanOrEqual(1);

    // Selecting a listed feature or primer item highlights its span in its
    // own pass without replacing the shared-interval highlight.
    const featureItem = dialog.getByTestId("assembly-junction-features-0-item-0");
    await featureItem.click();
    await expect(featureItem).toHaveAttribute("aria-pressed", "true");
    await expect(dialog.getByTestId("assembly-junction-marked")).toBeVisible();
    await expect(
      firstWindowCanvas.locator(".gibson-preview--junction-selected").first(),
    ).toBeVisible();
    await expect(
      firstWindowCanvas.locator(".gibson-preview--junction-homology").first(),
    ).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toHaveAttribute(
      "data-group-count",
      "2",
    );
    const highlightStyles = await firstWindowCanvas.evaluate((canvas) => {
      const homology = canvas.querySelector<HTMLElement>(".gibson-preview--junction-homology");
      const selected = canvas.querySelector<HTMLElement>(".gibson-preview--junction-selected");
      if (homology === null || selected === null) return null;
      const homologyStyle = getComputedStyle(homology);
      const selectedStyle = getComputedStyle(selected);
      return {
        homologyOutline: homologyStyle.outlineColor,
        selectedOutline: selectedStyle.outlineColor,
        homologyOpacity: homologyStyle.opacity,
        selectedOpacity: selectedStyle.opacity,
      };
    });
    expect(highlightStyles, "both the shared and item highlight passes render").not.toBeNull();
    expect(
      highlightStyles!.selectedOutline,
      "the item selection is visually distinct from the shared interval",
    ).not.toBe(highlightStyles!.homologyOutline);
    expect(highlightStyles!.selectedOpacity).not.toBe(highlightStyles!.homologyOpacity);
    const primerItem = dialog.getByTestId("assembly-junction-primers-0-item-0");
    await primerItem.click();
    await expect(primerItem).toHaveAttribute("aria-pressed", "true");
    await expect(featureItem).toHaveAttribute("aria-pressed", "false");
    await expect(
      firstWindowCanvas.locator(".gibson-preview--junction-selected").first(),
    ).toBeVisible();
    await expect(
      firstWindowCanvas.locator(".gibson-preview--junction-homology").first(),
    ).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toHaveAttribute(
      "data-group-count",
      "2",
    );

    // Next moves the same selected ID to junction 2; the detail stays open and
    // now draws junction 2's closure window instead of junction 1's.
    await dialog.getByTestId("assembly-junction-next").click();
    await expect(dialog.getByTestId("assembly-junction-sequence-1")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-sequence-1")).toHaveAttribute(
      "data-marker-count",
      "1",
    );
    await expect(dialog.getByTestId("assembly-junction-preview-1-canvas")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toHaveCount(0);
    // The closure window labels the product end plus start explicitly and keeps
    // the fusion at origin rather than printing one out-of-range interval.
    const secondProductStrip = dialog.getByTestId("assembly-junction-product-strip-1");
    await expect(secondProductStrip).toHaveAttribute("data-closure", "true");
    await expect(secondProductStrip).toHaveAttribute("data-fusion", "origin");
    await expect(secondProductStrip).toHaveAttribute("data-window-product", "3361–3400 + 1–40");
    await expect(dialog.getByTestId("assembly-junction-window-1")).toContainText(
      "Window product 3361–3400 + 1–40 · fusion at origin (base 1)",
    );
    await expect(dialog.getByTestId("assembly-junction-product-strip-shared-1")).toContainText(
      "Shared interval 1–40",
    );
    // The closure window runs across the origin: the insert tail and the
    // vector head, with the boundary marker drawn beside them.
    const secondWindowRows = dialog.locator(
      '[data-testid="assembly-junction-sequence-1-canvas"] .veRowView',
    );
    await expect(secondWindowRows).toBeVisible();
    // Reason: the same forward-row sequence read as the first window; the
    // reverse `.ve-row-item-sequence` rows and the container's annotation label
    // text would split the contiguous forward residues.
    const secondWindowText = (
      await secondWindowRows
        .locator(".ve-row-item-sequence:not(:has(.ve-sequence-reverse))")
        .allTextContents()
    )
      .join("")
      .replace(/\s+/gu, "");
    expect(secondWindowText, "the closure window draws the insert tail").toContain(
      INSERT_RESIDUES.slice(1360, 1400),
    );
    expect(secondWindowText, "the closure window draws the vector head").toContain(
      VECTOR_RESIDUES.slice(0, 40),
    );
    expect(
      await dialog.locator(".gibson-preview--junction").count(),
      "the closure window's boundary marker draws too",
    ).toBeGreaterThanOrEqual(1);

    // The bounded navigation: Next is disabled at the last junction, Previous
    // returns to junction 1 and is then disabled at the first.
    await expect(dialog.getByTestId("assembly-junction-next")).toBeDisabled();
    await dialog.getByTestId("assembly-junction-previous").click();
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-sequence-1")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-junction-previous")).toBeDisabled();

    // VF06D: the in-place Product sequence / Join evidence toggle keeps the
    // real Gibson homology projection visible without leaving the detail.
    await expect(junctionDetail).toHaveAttribute("data-junction-view", "product-sequence");
    const joinEvidenceButton = dialog.getByTestId("assembly-junction-view-join-evidence");
    const productSequenceButton = dialog.getByTestId("assembly-junction-view-product-sequence");
    await expect(productSequenceButton).toHaveAttribute("aria-pressed", "true");
    await expect(joinEvidenceButton).toHaveAttribute("aria-pressed", "false");
    await expect(dialog.getByTestId("assembly-junction-join-evidence")).toHaveCount(0);
    // Keyboard activation drives the same toggle as a pointer.
    await joinEvidenceButton.focus();
    await page.keyboard.press("Enter");
    await expect(junctionDetail).toHaveAttribute("data-junction-view", "join-evidence");
    await expect(joinEvidenceButton).toHaveAttribute("aria-pressed", "true");
    await expect(productSequenceButton).toHaveAttribute("aria-pressed", "false");
    const homologyEvidence = dialog.getByTestId("assembly-junction-join-evidence");
    await expect(homologyEvidence).toBeVisible();
    await expect(homologyEvidence).toHaveAttribute("data-evidence-kind", "homology");
    await expect(homologyEvidence).toHaveAttribute("data-compatible", "true");
    await expect(homologyEvidence).toContainText("Compatible");
    await expect(homologyEvidence).toContainText(`${String(HOMOLOGY_LENGTH)} bp shared · Tm `);
    await expect(homologyEvidence).toContainText("°C");
    await expect(dialog.getByTestId("assembly-junction-join-evidence-summary")).toHaveText(
      new RegExp(`^${String(HOMOLOGY_LENGTH)} bp shared · Tm \\d+ °C$`, "u"),
    );
    await expect(homologyEvidence).toContainText("Model and conditions");
    await homologyEvidence.locator("details summary").click();
    await expect(dialog.getByTestId("assembly-junction-join-evidence-model")).toContainText(
      "SantaLucia",
    );
    // Oriented prepared sides name the two parts and their meeting ends.
    const sharedMatch = VECTOR_RESIDUES.slice(-HOMOLOGY_LENGTH);
    const leftEnd = dialog.getByTestId("assembly-junction-join-evidence-side-left-end");
    const rightEnd = dialog.getByTestId("assembly-junction-join-evidence-side-right-end");
    await expect(leftEnd).toContainText(VECTOR_NAME);
    await expect(leftEnd).toContainText("join left side · part right end");
    await expect(rightEnd).toContainText(INSERT_NAME);
    await expect(rightEnd).toContainText("join right side · part left end");
    await expect(
      dialog.getByTestId("assembly-junction-join-evidence-side-left-sequence"),
    ).toHaveText(sharedMatch);
    await expect(
      dialog.getByTestId("assembly-junction-join-evidence-side-right-sequence"),
    ).toHaveText(sharedMatch);
    await expect(homologyEvidence).toContainText("Oriented 5′→3′ terminal sequence");
    await expect(homologyEvidence).toContainText("prepared interval");
    await expect(homologyEvidence).toContainText("no wrap");
    // The exact shared sequence is identified separately from the product
    // sequence window, which is not rendered in this view.
    await expect(dialog.getByTestId("assembly-junction-join-evidence-shared-sequence")).toHaveText(
      sharedMatch,
    );
    await expect(homologyEvidence).toContainText(
      `Actual shared sequence · ${String(HOMOLOGY_LENGTH)} bp`,
    );
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toHaveCount(0);
    await expectJunctionDetailFitsCell(dialog, HOMOLOGY_EVIDENCE_DETAIL_BOXES);

    // Next and Previous preserve the chosen evidence view within the same
    // candidate and swap the oriented sides to the closing join.
    await dialog.getByTestId("assembly-junction-next").click();
    await expect(junctionDetail).toHaveAttribute("data-junction-index", "1");
    await expect(junctionDetail).toHaveAttribute("data-junction-view", "join-evidence");
    await expect(homologyEvidence).toHaveAttribute("data-evidence-kind", "homology");
    await expect(dialog.getByTestId("assembly-junction-join-evidence-shared-sequence")).toHaveText(
      VECTOR_RESIDUES.slice(0, HOMOLOGY_LENGTH),
    );
    await expect(dialog.getByTestId("assembly-junction-join-evidence-side-left-end")).toContainText(
      INSERT_NAME,
    );
    await expect(
      dialog.getByTestId("assembly-junction-join-evidence-side-right-end"),
    ).toContainText(VECTOR_NAME);
    await expect(dialog.getByTestId("assembly-junction-join-evidence-closure")).toContainText(
      "Circular closing join",
    );
    await dialog.getByTestId("assembly-junction-previous").click();
    await expect(junctionDetail).toHaveAttribute("data-junction-index", "0");
    await expect(junctionDetail).toHaveAttribute("data-junction-view", "join-evidence");
    await expect(dialog.getByTestId("assembly-junction-join-evidence-shared-sequence")).toHaveText(
      sharedMatch,
    );

    // Focus sequence still switches the shared inspector to Sequence while the
    // open evidence view stays on the selected junction; toggling back restores
    // the Product sequence window.
    await dialog.getByTestId("assembly-junction-focus-sequence").click();
    await expect(dialog.getByTestId("assembly-product-inspector-sequence")).toBeVisible();
    await expect(junctionDetail).toBeVisible();
    await expect(junctionDetail).toHaveAttribute("data-junction-view", "join-evidence");
    await productSequenceButton.click();
    await expect(junctionDetail).toHaveAttribute("data-junction-view", "product-sequence");
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-join-evidence")).toHaveCount(0);

    // Back returns to the overview keeping the selection: the detail is gone,
    // the summary row buttons are back, junction 1's row stays selected, and
    // focus returns to the very control that opened the detail — its row
    // button.
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(dialog.locator('[data-testid^="assembly-junction-select-"]')).toHaveCount(2);
    await expect(dialog.getByTestId("assembly-junction-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-junction-select-0")).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(dialog.getByTestId("assembly-junction-select-0")).toBeFocused();

    // ------------------------------------------------- Shared selection + Focus
    // The panel's visible junction row opens the same shared detail and the
    // opened junction is highlighted on the map as the current junction
    // through its owned class (CU08).
    await dialog.getByTestId("assembly-product-inspector-tab-map").click();
    const legendOpen = dialog.getByTestId("assembly-junction-select-0");
    await expect(legendOpen).toBeVisible();
    await legendOpen.click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-detail-heading")).toBeFocused();
    await expect(dialog.getByTestId("assembly-junction-detail-heading")).toBeFocused();
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toBeVisible();
    await expect
      .poll(async () => mapCanvas.locator(".assembly-product-preview__current-junction").count(), {
        timeout: 10_000,
      })
      .toBeGreaterThanOrEqual(1);

    // The Focus sequence action is enabled for a valid product whose junction
    // publishes its position. One click switches the inspector to the Sequence
    // tab and scrolls the rows to the junction's position: junction 1 sits at
    // the vector length, so the kept insert head is the run at the focus.
    const focusButton = dialog.getByTestId("assembly-junction-focus-sequence");
    await expect(focusButton).toBeEnabled();
    await focusButton.click();
    await expect(dialog.getByTestId("assembly-product-inspector-sequence")).toBeVisible();
    await expect
      .poll(async () => (await readProductRowText()).includes(INSERT_RESIDUES.slice(610, 640)), {
        timeout: 10_000,
      })
      .toBe(true);
    // The current junction also draws its boundary marker on the sequence rows
    // through the fork's selection channel.
    await expect(dialog.getByTestId("assembly-product-inspector-residues")).toHaveAttribute(
      "data-marker-count",
      "1",
    );
    expect(
      await residuesCanvas.locator(".gibson-preview--junction").count(),
      "the current junction's marker draws on the sequence rows",
    ).toBeGreaterThanOrEqual(1);

    // CU09: repeating Focus for the same junction after a manual scroll
    // re-centers the rows. The request's sequence number versions the passive
    // surface's mount, and the mount-time selection is what scrolls — no
    // private DOM scroller mechanics.
    await productRows.evaluate((element) => element.scrollTo(0, 0));
    await focusButton.click();
    await expect
      .poll(async () => (await readProductRowText()).includes(INSERT_RESIDUES.slice(610, 640)), {
        timeout: 10_000,
      })
      .toBe(true);

    // Returning to the Map tab keeps the shared current-junction highlight:
    // the selection is owned by the shared state, not by the active tab.
    await dialog.getByTestId("assembly-product-inspector-tab-map").click();
    await expect
      .poll(async () => mapCanvas.locator(".assembly-product-preview__current-junction").count(), {
        timeout: 10_000,
      })
      .toBeGreaterThanOrEqual(1);

    // Back closes the shared detail again, restoring the overview state the
    // reachability checks below expect.
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    // CU09: Back returns to the exact launcher while it is still reachable —
    // the map legend's action, on the still-active Map tab.
    await expect(legendOpen).toBeFocused();

    // ------------------------------------------------ CU11 map pointer gesture
    // The drawn junction marker is already-rendered OVE artwork; it is the
    // pointer target for the same shared detail its legend action opens. Each
    // marker's two carets carry the adapter's token on the circular view, and
    // the canvas outside that subtree stays passive.
    const markerCarets = mapCanvas.locator('g.veCaret[class*="og-map-marker--"]');
    await expect(markerCarets).toHaveCount(4);
    // Only the opted-in product workspace carries the marker interaction
    // modifier; the passive Product artwork stays out of the pointer path while
    // the circular pinch target stays hit-testable and the root receives wheel
    // rotation.
    const productWorkspace = dialog.getByTestId("assembly-product-preview");
    await expect(productWorkspace).toHaveClass(/assembly-workspace/u);
    await expect(productWorkspace.locator(".assembly-workspace__host--markers")).toHaveCount(1);
    await expect(markerCarets.first()).toHaveCSS("pointer-events", "auto");
    await expect(mapCanvas.locator(".circularViewSvg")).toHaveCSS("pointer-events", "none");
    await expect(mapCanvas.locator(".veCircularView > .react-draggable")).toHaveCSS(
      "pointer-events",
      "auto",
    );
    await expect(mapCanvas.locator(".veCircularView")).not.toHaveCSS("pointer-events", "none");

    /** Click one drawn caret at a point the browser hit-tests on the marker. */
    async function clickMarker(caretIndex: number): Promise<void> {
      const box = await markerCarets.nth(caretIndex).locator("line").boundingBox();
      expect(box, "the drawn caret has a measurable box").not.toBeNull();
      const x = box!.x + box!.width / 2;
      const y = box!.y + box!.height / 2;
      const hit = await page.evaluate(
        ([px, py]) =>
          document.elementFromPoint(px!, py!)?.closest('[class*="og-map-marker--"]') !== null,
        [x, y] as const,
      );
      expect(hit, "the pointer lands on the drawn marker").toBe(true);
      await page.mouse.click(x, y);
    }

    // Junction 1's marker opens junction 1's existing detail; focus follows the
    // open to the detail heading, exactly as the legend action does.
    await clickMarker(0);
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveAttribute(
      "data-junction-index",
      "0",
    );
    await expect(dialog.getByTestId("assembly-junction-detail-heading")).toBeFocused();
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(legendOpen).toBeFocused();

    // Junction 2's marker resolves through the same current token lookup and
    // opens the second candidate junction; Back restores focus to that
    // junction's legend action, its accessible opener.
    await clickMarker(2);
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveAttribute(
      "data-junction-index",
      "1",
    );
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-select-1")).toBeFocused();

    // Strict passivity outside the marker subtree: a canvas-corner click opens
    // nothing.
    const canvasBox = await mapCanvas.boundingBox();
    expect(canvasBox, "the canvas has a measurable box").not.toBeNull();
    await page.mouse.click(canvasBox!.x + 6, canvasBox!.y + 6);
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);

    // ------------------------------------------- Reachability at both viewports
    for (const size of [
      { width: 1280, height: 800 },
      { width: 1280, height: 900 },
    ] as const) {
      await resizeViewport(app, page, size);
      await dialog.getByTestId("assembly-tab-product").click();
      await dialog.getByTestId("assembly-junction-select-0").click();
      await expectJunctionDetailFitsCell(dialog);
      await expect(dialog.getByTestId("assembly-junction-sequence-0-canvas")).toBeVisible();
      // The whole-window strip does not change with viewport wrapping or row
      // scrolling; the OVE row view reaches its second row through its own
      // intended vertical scroll.
      await expect(dialog.getByTestId("assembly-junction-product-strip-0")).toHaveAttribute(
        "data-window-product",
        "2561–2640",
      );
      await expect(dialog.getByTestId("assembly-junction-window-0")).toContainText(
        "Window product 2561–2640 · fusion at 2601",
      );
      const resizedRows = dialog.locator(
        '[data-testid="assembly-junction-sequence-0-canvas"] .veRowView',
      );
      const rowMetrics = await resizedRows.evaluate((element) => ({
        top: element.scrollTop,
        max: element.scrollHeight - element.clientHeight,
        rows: element.querySelectorAll(".ve-row-item-sequence").length,
      }));
      expect(rowMetrics.top, "the passive row view starts at its top row").toBe(0);
      expect(rowMetrics.max, "the compact 80-base window fits one passive row").toBeLessThanOrEqual(
        1,
      );
      await expect(dialog.getByTestId("assembly-junction-sequence-0")).toHaveAttribute(
        "data-preview-length",
        "80",
      );
      await expect(dialog.getByTestId("assembly-junction-product-strip-0")).toBeVisible();
      if (size.width === 1280 && size.height === 800) {
        await page.evaluate(axeSource());
        const axeSummary = await audit(page, "gibson-junction-detail-1280x800");
        expectNoSeriousViolations(axeSummary);
        test.info().annotations.push({
          type: "junction-detail-axe",
          description: `${axeSummary.surface} critical=${String(axeSummary.critical)} serious=${String(
            axeSummary.serious,
          )} moderate=${String(axeSummary.moderate)} minor=${String(axeSummary.minor)}`,
        });
      }
      await dialog.getByTestId("assembly-junction-back").click();
      await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
      await expectInspectorReachableAt(dialog, size);
    }

    // ------------------------------------- Compact 960x640 one scroll surface
    // The compact modal body is the one scroll surface: the passive OVE
    // sequence rows expand into it instead of nesting a second vertical
    // scrollbar, and Focus sequence reaches the target through that body.
    const compactSize = { width: 960, height: 640 } as const;
    await resizeViewport(app, page, compactSize);
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-product-inspector-tab-sequence").click();
    await expect(dialog.getByTestId("assembly-product-inspector-sequence")).toBeVisible();
    const compactScroll = await dialog.evaluate((root) => {
      const body = root.querySelector<HTMLElement>(".modal__body");
      const row = root.querySelector<HTMLElement>(".product-inspector__panel--sequence .veRowView");
      const effectiveScrollers = [...root.querySelectorAll<HTMLElement>("*")].filter((node) => {
        if (node === body) return false;
        const style = getComputedStyle(node);
        const scrolls = style.overflowY === "auto" || style.overflowY === "scroll";
        return scrolls && node.scrollHeight - node.clientHeight > 1;
      });
      return {
        bodyMax: body === null ? 0 : body.scrollHeight - body.clientHeight,
        rowMax: row === null ? null : row.scrollHeight - row.clientHeight,
        rowOverflow: row === null ? null : getComputedStyle(row).overflowY,
        nestedCount: effectiveScrollers.length,
      };
    });
    expect(compactScroll.bodyMax, "the compact body owns the scroll range").toBeGreaterThan(1);
    expect(
      compactScroll.rowMax,
      "the passive OVE rows do not own a nested scroll",
    ).toBeLessThanOrEqual(1);
    expect(compactScroll.rowOverflow, "the compact row view stays expanded").toBe("visible");
    expect(compactScroll.nestedCount, "the compact view has no nested vertical scroller").toBe(0);

    // Focus sequence switches the inspector to Sequence and brings the
    // selected junction's row into view through the body scroll; Back then
    // restores focus to the summary row that opened the detail.
    await dialog.getByTestId("assembly-junction-select-0").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveAttribute(
      "data-junction-view",
      "product-sequence",
    );
    await expectJunctionDetailFitsCell(dialog);
    await dialog.getByTestId("assembly-junction-view-join-evidence").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveAttribute(
      "data-junction-view",
      "join-evidence",
    );
    await expect(dialog.getByTestId("assembly-junction-join-evidence")).toHaveAttribute(
      "data-evidence-kind",
      "homology",
    );
    await expectJunctionDetailFitsCell(dialog, HOMOLOGY_EVIDENCE_DETAIL_BOXES);
    await expect
      .poll(
        async () =>
          await dialog
            .getByTestId("assembly-junction-join-evidence")
            .evaluate((node) => node.scrollHeight - node.clientHeight),
        { timeout: 10_000 },
      )
      .toBeLessThanOrEqual(1);
    const compactEvidenceNestedScrollers = await dialog.evaluate((root) => {
      const body = root.querySelector<HTMLElement>(".modal__body");
      return [...root.querySelectorAll<HTMLElement>("*")].filter((node) => {
        if (node === body) return false;
        const style = getComputedStyle(node);
        const scrolls = style.overflowY === "auto" || style.overflowY === "scroll";
        return scrolls && node.scrollHeight - node.clientHeight > 1;
      }).length;
    });
    expect(
      compactEvidenceNestedScrollers,
      "the compact evidence view introduces no nested vertical scroller",
    ).toBe(0);
    await dialog.getByTestId("assembly-junction-view-product-sequence").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveAttribute(
      "data-junction-view",
      "product-sequence",
    );
    // Keep content below the sequence rows open while Focus remounts the
    // passive row view: the compact modal body is the virtualized list's scroll
    // parent, so a user scrolling down to the Focus button must still have the
    // focused junction row mounted and brought into view.
    await dialog.getByTestId("assembly-product-annotation-summary").click();
    await expect(dialog.getByTestId("assembly-product-inspector-feature-list")).toBeVisible();
    const compactFocus = dialog.getByTestId("assembly-junction-focus-sequence");
    await expect(compactFocus).toBeEnabled();
    await compactFocus.click();
    await expect(dialog.getByTestId("assembly-product-inspector-sequence")).toBeVisible();
    await expect
      .poll(
        async () =>
          await dialog.evaluate((root) => {
            const body = root.querySelector<HTMLElement>(".modal__body");
            return body !== null && body.scrollTop > 0;
          }),
        { timeout: 10_000 },
      )
      .toBe(true);
    await expect(dialog.getByTestId("assembly-product-inspector-residues")).toHaveAttribute(
      "data-marker-count",
      "1",
    );
    const compactRow = dialog.locator(".product-inspector__panel--sequence .veRowView");
    // The focused remount re-measures rows in the fork's virtualized list; its
    // auto height catches up to the last measured row on the following frames.
    // Wait for that settled geometry before asserting no inner overflow.
    await expect
      .poll(async () => await compactRow.evaluate((row) => row.scrollHeight - row.clientHeight), {
        timeout: 10_000,
      })
      .toBeLessThanOrEqual(1);
    const compactRowScroll = await compactRow.evaluate((row) => ({
      scrollTop: row.scrollTop,
      max: row.scrollHeight - row.clientHeight,
    }));
    expect(compactRowScroll.scrollTop, "Focus scrolls the body, not the row view").toBe(0);
    expect(
      compactRowScroll.max,
      "the focused row view keeps no inner overflow",
    ).toBeLessThanOrEqual(1);
    // A compact width change re-renders the focused row surface after the
    // remount. Its measured row heights must still settle into the expanded
    // auto-height view without stale estimate overflow.
    for (const width of [970, compactSize.width] as const) {
      await resizeViewport(app, page, { width, height: compactSize.height });
      await expect
        .poll(async () => await compactRow.evaluate((row) => row.scrollHeight - row.clientHeight), {
          timeout: 10_000,
        })
        .toBeLessThanOrEqual(1);
    }
    // Focus must leave the whole target row clear of the two sticky compact
    // strips and inside the visible body, not merely scroll the body at all.
    // The fork's virtualized list mounts the focused row on a later pass, so
    // wait for the junction marker/caret row before measuring its box.
    const focusedRow = dialog.locator(
      ".product-inspector__panel--sequence .veRowView [data-row-number]:has(.gibson-preview--junction, .veRowViewCaret, .veCaret)",
    );
    await expect(focusedRow.first(), "the focused junction row renders").toBeVisible({
      timeout: 10_000,
    });
    const focusGeometry = await dialog.evaluate((root) => {
      const box = (node: Element | null): { top: number; bottom: number } | null => {
        if (node === null) return null;
        const rect = node.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      };
      const targetRow = root.querySelector<HTMLElement>(
        ".product-inspector__panel--sequence .veRowView [data-row-number]:has(.gibson-preview--junction, .veRowViewCaret, .veCaret)",
      );
      return {
        body: box(root.querySelector<HTMLElement>(".modal__body")),
        workflow: box(root.querySelector<HTMLElement>(".assembly-wizard__tabs")),
        inspector: box(root.querySelector<HTMLElement>(".product-inspector > .og-tabstrip")),
        targetRow: box(targetRow),
      };
    });
    expect(focusGeometry.body, "the compact body renders").not.toBeNull();
    expect(focusGeometry.workflow, "the compact workflow strip renders").not.toBeNull();
    expect(focusGeometry.inspector, "the compact inspector strip renders").not.toBeNull();
    expect(focusGeometry.targetRow, "the focused junction row renders").not.toBeNull();
    if (
      focusGeometry.body !== null &&
      focusGeometry.workflow !== null &&
      focusGeometry.inspector !== null &&
      focusGeometry.targetRow !== null
    ) {
      const stickyBottom = Math.max(focusGeometry.workflow.bottom, focusGeometry.inspector.bottom);
      expect(
        focusGeometry.targetRow.top,
        `the focused junction row sits fully below the compact sticky band (${JSON.stringify(
          focusGeometry,
        )})`,
      ).toBeGreaterThanOrEqual(stickyBottom - 1);
      expect(
        focusGeometry.targetRow.bottom,
        `the focused junction row sits fully above the compact body bottom (${JSON.stringify(
          focusGeometry,
        )})`,
      ).toBeLessThanOrEqual(focusGeometry.body.bottom + 1);
    }
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-junction-select-0")).toBeFocused();
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-product-inspector-tab-map").click();
    await expect(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
