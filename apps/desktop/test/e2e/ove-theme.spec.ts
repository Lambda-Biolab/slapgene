import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
 * Track C: OVE under the frozen `html[data-theme]` + `.bp3-dark` contract.
 *
 * The contract places both attributes on `document.documentElement` and puts
 * every colour decision in CSS, so OVE must follow them with no re-render: the
 * theme is driven here by setting the two attributes directly, which is the
 * exact DOM contract another track implements, and every assertion is read from
 * computed style or from the rendered text, never from a screenshot alone.
 *
 * Covered: the circular map, the linear map, the sequence row (bases, ruler,
 * caret, selection), a body portal (the context menu), a static preview
 * (assembly vector map), and the invariants the contract forbids breaking: the
 * mounted editor node is the same element across the switch, the document keeps
 * its revision and sequence, and no History entry appears.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "c-ove-theme-e2e";
const CIRCULAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
const EVIDENCE_DIR = path.resolve(APP_ROOT, "../../.opencode/work/dark-mode/evidence/ove");
const WINDOW = { width: 1600, height: 1000 };

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly circular: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-ove-theme-"));
  const circular = path.join(root, "annotated_preservation.gb");
  copyFileSync(CIRCULAR_FIXTURE, circular);
  return { root, userDataDir: path.join(root, "user-data"), circular };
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

async function launch(workspace: Workspace): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
}> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
  }, WINDOW);
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

interface StatusFacts {
  readonly length: string;
  readonly revision: string;
  readonly history: string;
}

async function statusFacts(page: Page): Promise<StatusFacts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      revision: text("info-document-revision"),
      history: text("info-document-history"),
    };
  });
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function openView(page: Page, name: "Map" | "Sequence" | "History"): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

/**
 * The frozen contract, applied exactly the way the runtime track applies it:
 * both attributes on one synchronous write. Nothing here is product code.
 */
async function applyTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.evaluate((next) => {
    const root = document.documentElement;
    root.dataset.theme = next;
    root.classList.toggle("bp3-dark", next === "dark");
  }, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  const expectedClass = theme === "dark" ? /\bbp3-dark\b/u : null;
  if (expectedClass === null) {
    await expect(page.locator("html")).not.toHaveClass(/\bbp3-dark\b/u);
  } else {
    await expect(page.locator("html")).toHaveClass(expectedClass);
  }
}

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function parseColour(value: string): Rgb {
  const match = /rgba?\(([^)]+)\)/u.exec(value);
  if (match === null) throw new Error(`unparsed computed colour: ${value}`);
  const parts = (match[1] ?? "")
    .split(/[\s,/]+/u)
    .filter((part) => part.length > 0)
    .map(Number);
  return {
    r: parts[0] ?? 0,
    g: parts[1] ?? 0,
    b: parts[2] ?? 0,
    a: parts[3] ?? 1,
  };
}

function luminance(colour: Rgb): number {
  const channel = (value: number): number => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
}

function contrastRatio(first: string, second: string): number {
  const a = luminance(parseColour(first));
  const b = luminance(parseColour(second));
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

async function computed(target: Locator, property: string): Promise<string> {
  const value = await target.evaluate(
    (element, prop) => getComputedStyle(element).getPropertyValue(prop),
    property,
  );
  return value.trim();
}

/** True when a computed colour paints something (not `rgba(0,0,0,0)`). */
function isOpaque(value: string): boolean {
  return parseColour(value).a > 0.99;
}

/**
 * The colour a label is actually painted on: the OVE canvas when it paints one
 * (dark), otherwise the host surface behind it (light, where the editor itself
 * is transparent).
 */
async function canvasColour(scope: Locator): Promise<string> {
  const editor = scope.locator(".veEditor").first();
  const background = await computed(editor, "background-color");
  if (isOpaque(background)) return background;
  return computed(scope, "background-color");
}

/**
 * Resolve a `var(...)` expression the way the cascade would for the applied
 * theme: the declared token when one exists, otherwise the literal fallback.
 */
async function resolvedCustomProperty(page: Page, expression: string): Promise<string> {
  return page.evaluate((expr) => {
    const probe = document.createElement("div");
    probe.style.display = "none";
    probe.style.backgroundColor = `var(${expr})`;
    document.body.append(probe);
    const value = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return value;
  }, expression);
}

/**
 * The drop overlay is a card revealed over the canvas by a real drag. It rests
 * at `opacity: 0`, so its colours can only be read from computed style; they
 * must be the OVE surface/text tokens in both themes, and must stay readable
 * when the card appears.
 */
async function expectDropOverlayThemed(
  page: Page,
  scope: Locator,
  theme: "light" | "dark",
): Promise<void> {
  const overlay = scope.locator(".dropzone-dragging-message").first();
  await expect(overlay, `${theme}: the drop overlay is not mounted`).toHaveCount(1);
  const fallback =
    theme === "dark"
      ? { surface: "#26282c", text: "#e8e9ea" }
      : { surface: "rgb(232, 232, 232)", text: "#1f2328" };
  const surface = await resolvedCustomProperty(page, `--og-color-ove-surface, ${fallback.surface}`);
  const text = await resolvedCustomProperty(page, `--og-color-ove-text, ${fallback.text}`);
  // The card carries `transition: 0.5s all`, so a theme flip animates it: wait
  // for the settled value rather than sampling a mid-transition frame.
  await expect
    .poll(async () => computed(overlay, "background-color"), {
      message: `${theme}: overlay surface is not the OVE surface token ${surface}`,
    })
    .toBe(surface);
  await expect
    .poll(async () => computed(overlay, "color"), {
      message: `${theme}: overlay text is not the OVE text token ${text}`,
    })
    .toBe(text);
  if (theme === "dark") {
    const settledSurface = await computed(overlay, "background-color");
    const settledText = await computed(overlay, "color");
    expect(luminance(parseColour(settledSurface))).toBeLessThan(0.2);
    expect(contrastRatio(settledText, settledSurface)).toBeGreaterThanOrEqual(4.5);
  }
}

/**
 * Assert one label class reaches WCAG AA (4.5:1) against the surface it is
 * drawn on, in whichever theme is applied. This is the guard the label colours
 * are held to: the fork's pastel enzyme palette used to sit at 2.5:1 on white
 * and 1.3:1 on the dark cut-site chip.
 */
async function expectLabelContrast(
  scope: Locator,
  selector: string,
  background: string,
  where: string,
  property: "fill" | "color" = "fill",
): Promise<void> {
  const label = scope.locator(selector).first();
  await expect(label, `${where}: ${selector} is not rendered`).toBeVisible();
  const value = await computed(label, property);
  const ratio = contrastRatio(value, background);
  expect(
    ratio,
    `${where}: ${selector} ${property} ${value} on ${background} = ${ratio.toFixed(2)}:1`,
  ).toBeGreaterThanOrEqual(4.5);
}

function activeMap(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="map"]');
}

function activeSequence(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="sequence"]');
}

function mapControls(page: Page): Locator {
  return page.getByTestId("plasmid-view-controls");
}

async function selectFeatureViaSearch(page: Page, name: string): Promise<void> {
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await page.getByTestId("find-input").fill(name);
  await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
  await page.getByTestId("find-close").click();
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
}

/** Click a residue in the sequence row, which places the OVE caret there. */
async function clickResidue(page: Page, x: number): Promise<void> {
  const line = activeSequence(page).locator(".rowViewTextContainer").first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(x, box.width - 4), box.y + box.height / 2);
}

/** The sequence the pinned OVE row view actually renders. */
async function renderedSequence(page: Page): Promise<string> {
  const chunks = await activeSequence(page).locator(".rowViewTextContainer text").allTextContents();
  return chunks
    .join("")
    .replace(/[^A-Za-z]/gu, "")
    .toUpperCase();
}

test("OVE follows the dark contract with no remount, no edit and no History entry", async () => {
  const workspace = createWorkspace();
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.circular);
    const map = activeMap(page);
    await expect(map.locator(".veCircularView")).toBeVisible();
    const mapEditor = map.locator(".veEditor").first();
    await expect(mapEditor).toBeVisible();

    // ---- light baseline -------------------------------------------------
    await applyTheme(page, "light");
    const mapSurface = page.locator('.ove-surface[data-panel="map"]').first();
    const lightSurface = await computed(mapSurface, "background-color");
    expect(luminance(parseColour(lightSurface))).toBeGreaterThan(0.5);
    // Enzyme names and feature labels are normal-size text: AA in light too.
    await expectLabelContrast(map, "text.veCircularViewLabelText.black", lightSurface, "light map");
    await expectLabelContrast(map, "text.veCutsite", lightSurface, "light map");
    await expectDropOverlayThemed(page, map, "light");
    const factsBefore = await statusFacts(page);

    // Mark the mounted editor: a re-render that recreated OVE would lose it.
    const probe = `probe-${String(Date.now())}`;
    await mapEditor.evaluate((element, value) => {
      element.setAttribute("data-theme-probe", value);
    }, probe);
    await map.screenshot({ path: path.join(EVIDENCE_DIR, "map-light.png") });

    // ---- dark circular map ----------------------------------------------
    await applyTheme(page, "dark");
    await expect
      .poll(async () => luminance(parseColour(await computed(mapEditor, "background-color"))))
      .toBeLessThan(0.2);
    const darkBackground = await computed(mapEditor, "background-color");
    await expectDropOverlayThemed(page, map, "dark");

    // The fork reads the bridge token, not only its literal fallback.
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--og-color-ove-surface", "rgb(1, 2, 3)");
    });
    await expect.poll(async () => computed(mapEditor, "background-color")).toBe("rgb(1, 2, 3)");
    await page.evaluate(() => {
      document.documentElement.style.removeProperty("--og-color-ove-surface");
    });
    await expect.poll(async () => computed(mapEditor, "background-color")).toBe(darkBackground);

    // Ruler and coordinate text are readable, not black on charcoal.
    const axisLine = map.locator(".veCircularView .veAxisLine").first();
    expect(
      contrastRatio(await computed(axisLine, "stroke"), darkBackground),
    ).toBeGreaterThanOrEqual(3);
    const axisNumber = map.locator(".veCircularViewAxisNumber text").first();
    expect(
      contrastRatio(await computed(axisNumber, "fill"), darkBackground),
    ).toBeGreaterThanOrEqual(4.5);

    // Feature labels carry no colour of their own here, so they take the label
    // token; a label with an annotation colour keeps that colour. Enzyme names
    // take the same token in dark (the light danger hue has no dark value).
    await expectLabelContrast(
      map,
      "text.veCircularViewLabelText.black",
      darkBackground,
      "dark map",
    );
    await expectLabelContrast(map, "text.veCutsite", darkBackground, "dark map");
    // The molecule name in the middle of the circle is HTML, not SVG paint, so
    // it needs the text token on its `color` rather than its `fill`.
    const mapName = map.locator(".veCircularViewMiddleOfVectorText").first();
    expect(contrastRatio(await computed(mapName, "color"), darkBackground)).toBeGreaterThanOrEqual(
      4.5,
    );

    // The same editor element is still mounted.
    await expect(map.locator(`.veEditor[data-theme-probe="${probe}"]`)).toHaveCount(1);

    // A selection draws a visible arc and caret on the dark map.
    await selectFeatureViaSearch(page, "rev join");
    const selectionLayer = map.locator(".veSelectionLayer path.selectionLayer").first();
    await expect(selectionLayer).toBeVisible();
    expect(
      contrastRatio(await computed(selectionLayer, "fill"), darkBackground),
    ).toBeGreaterThanOrEqual(3);
    const circularCaret = map.locator(".veSelectionLayer .veCaret line").first();
    expect(
      contrastRatio(await computed(circularCaret, "stroke"), darkBackground),
    ).toBeGreaterThanOrEqual(3);

    await map.screenshot({ path: path.join(EVIDENCE_DIR, "map-dark.png") });

    // ---- dark linear map ------------------------------------------------
    await mapControls(page).getByRole("radio", { name: "Linear map" }).click();
    const linearMap = activeMap(page);
    await expect(linearMap.locator(".veLinearView")).toBeVisible();
    const linearEditor = linearMap.locator(".veEditor").first();
    await expect
      .poll(async () => luminance(parseColour(await computed(linearEditor, "background-color"))))
      .toBeLessThan(0.2);
    const linearAxis = linearMap.locator(".veRowViewAxis text").first();
    expect(
      contrastRatio(
        await computed(linearAxis, "fill"),
        await computed(linearEditor, "background-color"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    await mapControls(page).getByRole("radio", { name: "Circular map" }).click();
    await expect(activeMap(page).locator(".veCircularView")).toBeVisible();

    // ---- a body portal opened in dark -----------------------------------
    const circular = activeMap(page).locator(".veCircularView");
    const circularBox = await circular.boundingBox();
    if (circularBox === null) throw new Error("circular map has no box");
    await page.mouse.click(circularBox.x + circularBox.width / 2, circularBox.y + 12, {
      button: "right",
    });
    const contextMenu = page.locator(".bp3-menu").first();
    await expect(contextMenu).toBeVisible();
    const menuBackground = await computed(contextMenu, "background-color");
    expect(luminance(parseColour(menuBackground))).toBeLessThan(0.2);
    const menuItem = contextMenu.locator(".bp3-menu-item").first();
    expect(contrastRatio(await computed(menuItem, "color"), menuBackground)).toBeGreaterThanOrEqual(
      4.5,
    );
    await page.keyboard.press("Escape");
    await expect(contextMenu).toHaveCount(0);

    // ---- sequence row ---------------------------------------------------
    await applyTheme(page, "light");
    await openView(page, "Sequence");
    const sequence = activeSequence(page);
    await expect(sequence.locator(".veRowView")).toBeVisible();
    const sequenceEditor = sequence.locator(".veEditor").first();
    const sequenceText = sequence.locator(".ve-row-item-sequence text").first();
    await expect(sequenceText).toBeVisible();
    const lightCanvas = await canvasColour(sequence);
    expect(luminance(parseColour(lightCanvas))).toBeGreaterThan(0.5);
    await expectLabelContrast(sequence, ".veFeatureLabel", lightCanvas, "light sequence", "color");
    // A cut-site label sits on its own chip, so that chip is the background its
    // contrast has to clear (the chip used to be a 1.3:1 pair in dark).
    const lightChip = await computed(
      sequence.locator(".cutsiteLabelSelectionLayer").first(),
      "background-color",
    );
    await expectLabelContrast(
      sequence,
      ".veCutsiteLabel",
      lightChip,
      "light sequence chip",
      "color",
    );
    await expectLabelContrast(
      sequence,
      ".tg-prime-direction",
      lightCanvas,
      "light sequence",
      "color",
    );
    const renderedLight = await renderedSequence(page);
    expect(renderedLight.length).toBeGreaterThan(0);
    await clickResidue(page, 40);
    const caret = sequence.locator(".veRowViewCaret").first();
    await expect(caret).toBeVisible();
    await sequence.screenshot({ path: path.join(EVIDENCE_DIR, "sequence-light.png") });

    await applyTheme(page, "dark");
    await expect
      .poll(async () => luminance(parseColour(await computed(sequenceEditor, "background-color"))))
      .toBeLessThan(0.2);
    const sequenceBackground = await computed(sequenceEditor, "background-color");
    expect(
      contrastRatio(await computed(sequenceText, "fill"), sequenceBackground),
    ).toBeGreaterThanOrEqual(4.5);
    const sequenceAxis = sequence.locator(".veRowViewAxis text").first();
    expect(
      contrastRatio(await computed(sequenceAxis, "fill"), sequenceBackground),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(await computed(caret, "background-color"), sequenceBackground),
    ).toBeGreaterThanOrEqual(3);
    await expectLabelContrast(
      sequence,
      ".veFeatureLabel",
      sequenceBackground,
      "dark sequence",
      "color",
    );
    const darkChip = await computed(
      sequence.locator(".cutsiteLabelSelectionLayer").first(),
      "background-color",
    );
    await expectLabelContrast(sequence, ".veCutsiteLabel", darkChip, "dark sequence chip", "color");
    await expectLabelContrast(
      sequence,
      ".tg-prime-direction",
      sequenceBackground,
      "dark sequence",
      "color",
    );
    // No opaque light patch may be painted inside a dark surface: every fill is
    // either the canvas, a token surface/lane, or the caret/selection channel.
    // The caret and selection marks are deliberately the bright theme colours,
    // so they are the only elements allowed to be light.
    const brightPatches = await sequence.evaluate((root) =>
      [...root.querySelectorAll("*")].flatMap((element) => {
        if (element.closest(".veCaret, .veSelectionLayer, .selectionLayer") !== null) {
          return [];
        }
        const style = getComputedStyle(element);
        if (Number(style.opacity) < 0.01) return [];
        const match = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/u.exec(style.backgroundColor);
        if (match === null) return [];
        const alpha = match[4] === undefined ? 1 : Number(match[4]);
        if (alpha < 0.99) return [];
        const channels = [Number(match[1]), Number(match[2]), Number(match[3])];
        const box = element.getBoundingClientRect();
        if (box.width < 2 || box.height < 2) return [];
        if (Math.min(...channels) <= 150) return [];
        return [
          `${element.tagName}.${element.getAttribute("class") ?? ""} ${style.backgroundColor}`,
        ];
      }),
    );
    expect(brightPatches, "opaque light patches inside the dark sequence surface").toEqual([]);
    // Theming is not an edit: the rendered residues are identical.
    expect(await renderedSequence(page)).toBe(renderedLight);
    await sequence.screenshot({ path: path.join(EVIDENCE_DIR, "sequence-dark.png") });

    // ---- static preview (assembly vector map) in dark -------------------
    // The contract is applied to <html> before this capture, not simulated
    // inside the preview: the preview is dark because it is an OVE canvas under
    // `html[data-theme="dark"].bp3-dark`. The dialog chrome around it belongs to
    // the design system and stays light until its dark tokens land (reported).
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("html")).toHaveClass(/\bbp3-dark\b/u);
    await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
    const actions = page.getByRole("menu", { name: "Actions menu" });
    await expect(actions).toBeVisible();
    await actions.getByRole("menuitem", { name: "In-Fusion Cloning", exact: true }).click();
    await page
      .getByRole("menu", { name: "In-Fusion Cloning" })
      .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
      .click();
    const dialog = page.getByTestId("assembly-dialog");
    await expect(dialog).toBeVisible();
    const previewCanvas = dialog.getByTestId("assembly-vector-preview-canvas");
    await expect(previewCanvas).toBeVisible();
    const previewEditor = previewCanvas.locator(".veEditor").first();
    const previewBackground = await computed(previewEditor, "background-color");
    expect(luminance(parseColour(previewBackground))).toBeLessThan(0.2);
    const previewAxis = previewCanvas.locator(".veCircularViewAxisNumber text").first();
    expect(
      contrastRatio(await computed(previewAxis, "fill"), previewBackground),
    ).toBeGreaterThanOrEqual(4.5);
    await dialog.screenshot({ path: path.join(EVIDENCE_DIR, "preview-dark.png") });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // ---- no document mutation, no History entry -------------------------
    expect(await statusFacts(page)).toEqual(factsBefore);
    await openView(page, "History");
    await expect(page.getByTestId("info-document-history")).toHaveText("");
    await expect(page.getByTestId("history-no-graph")).toBeVisible();
    const mapAfter = page.locator('.ove-surface[data-panel="map"]').first();
    await expect(mapAfter).toHaveAttribute("data-revision", factsBefore.revision);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
