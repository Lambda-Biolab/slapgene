import {
  copyFileSync,
  existsSync,
  mkdirSync,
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
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";

/**
 * Shared harness for the independent dark-mode QA lane (Track C2).
 *
 * Every helper here is evidence machinery, not product code. The theme is
 * applied two ways on purpose:
 *
 * - `setPreference` drives the real Preferences dialog, which is the runtime's
 *   own user path (used by the behavioural gates and the first capture of each
 *   pass).
 * - `applyThemeContract` writes the frozen DOM contract directly after a
 *   preference has already been applied once, which is how a modal surface is
 *   flipped without dismissing it (preferences is itself a modal).
 *
 * Every capture asserts `data-theme` and `bp3-dark` immediately before the
 * screenshot, so an image can never be labelled with a theme it does not show.
 */

export const APP_ROOT = path.resolve(__dirname, "../..");
export const REPO_ROOT = path.resolve(APP_ROOT, "../..");
export const EVIDENCE_DIR = path.resolve(REPO_ROOT, ".opencode/work/dark-mode/evidence/qa");
export const CIRCULAR_FIXTURE = path.resolve(
  REPO_ROOT,
  "packages/formats/test/fixtures/annotated_preservation.gb",
);
export const LINEAR_FIXTURE = path.resolve(REPO_ROOT, "tests/ove/fixtures/annotated_linear.gb");
export const AXE_SOURCE = readFileSync(
  path.join(REPO_ROOT, "node_modules/axe-core/axe.min.js"),
  "utf8",
);

export type ThemePreference = "light" | "dark" | "system";
export type Theme = "light" | "dark";

const BUILD_ID = "dark-mode-qa-e2e";

export interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly circular: string;
  readonly linear: string;
}

export function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-theme-qa-"));
  const userDataDir = path.join(root, "user-data");
  mkdirSync(userDataDir, { recursive: true });
  const circular = path.join(root, "circular_vector.gb");
  const linear = path.join(root, "linear_fragment.gb");
  copyFileSync(CIRCULAR_FIXTURE, circular);
  copyFileSync(LINEAR_FIXTURE, linear);
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  return { root, userDataDir, circular, linear };
}

export function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
}

export function settingsPath(workspace: Workspace): string {
  return path.join(workspace.userDataDir, "settings.json");
}

export interface StoredSettings {
  readonly schemaVersion: number;
  readonly settings: {
    readonly display: Record<string, unknown> & { readonly appearance?: string };
    readonly general?: { readonly openFilesFullScreen: boolean };
    readonly enzymeSets?: { readonly userSets: readonly unknown[] };
  };
}

export function readStoredSettings(workspace: Workspace): StoredSettings | null {
  if (!existsSync(settingsPath(workspace))) return null;
  return JSON.parse(readFileSync(settingsPath(workspace), "utf8")) as StoredSettings;
}

export function launchEnvironment(workspace: Workspace): Record<string, string> {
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

export interface LaunchedApp {
  readonly app: ElectronApplication;
  readonly page: Page;
}

/** Launch, then size the window to the matrix viewport (the display may clamp it). */
export async function launch(workspace: Workspace): Promise<LaunchedApp> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.setSize(1600, 1000);
    window?.center();
  });
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

export async function setNextOpenPath(app: ElectronApplication, next: string): Promise<void> {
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

export async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
): Promise<void> {
  const before = await page.getByTestId("document-tab").count();
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(before + 1);
}

export async function activateDocument(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).click();
  await expect(page.getByTestId("document-tab").filter({ hasText: name })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

export function viewTab(page: Page, name: string): Locator {
  return page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true });
}

export async function openView(page: Page, name: string): Promise<void> {
  await viewTab(page, name).click();
}

export async function chooseMenuItem(
  page: Page,
  menu: string,
  item: RegExp | string,
): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item })
    .click();
}

export async function openPreferences(page: Page): Promise<Locator> {
  await chooseMenuItem(page, "Edit", /^Preferences/);
  const dialog = page.getByTestId("preferences-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("preference-section-display").click();
  await expect(dialog.getByTestId("preference-appearance")).toBeVisible();
  return dialog;
}

/** The preference radio this build ships (frozen contract: three options). */
export async function choosePreference(page: Page, preference: ThemePreference): Promise<void> {
  const dialog = page.getByTestId("preferences-dialog");
  await dialog.getByTestId(`preference-appearance-${preference}`).check();
  await expect(dialog.getByTestId(`preference-appearance-${preference}`)).toBeChecked();
}

export interface ThemeState {
  readonly attribute: string | null;
  readonly darkClass: boolean;
  readonly colorScheme: string;
  readonly resolvedTheme: Theme;
}

export async function themeState(page: Page): Promise<ThemeState> {
  const state = await page.evaluate(() => ({
    attribute: document.documentElement.getAttribute("data-theme"),
    darkClass: document.documentElement.classList.contains("bp3-dark"),
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
  }));
  const resolvedTheme: Theme = state.attribute === "dark" ? "dark" : "light";
  return { ...state, resolvedTheme };
}

/** The frozen DOM contract, written in one synchronous update. */
export async function applyThemeContract(page: Page, theme: Theme): Promise<void> {
  await page.evaluate((next) => {
    const root = document.documentElement;
    root.dataset["theme"] = next;
    root.classList.toggle("bp3-dark", next === "dark");
  }, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

/**
 * Assert both contract attributes and that the document actually repainted with
 * the theme's own colour scheme. Used immediately before every screenshot.
 */
export async function assertTheme(page: Page, theme: Theme): Promise<ThemeState> {
  const state = await themeState(page);
  expect(state, `root theme contract must be ${theme}`).toMatchObject({
    attribute: theme,
    darkClass: theme === "dark",
    colorScheme: theme,
  });
  return state;
}

/** Drive the real preference UI and wait for the resolved theme to arrive. */
export async function setPreference(
  page: Page,
  app: ElectronApplication,
  preference: ThemePreference,
): Promise<void> {
  const dialog = await openPreferences(page);
  await choosePreference(page, preference);
  const expected: Theme = preference === "system" ? await settleSystemTheme(page, app) : preference;
  await expect.poll(async () => (await themeState(page)).resolvedTheme).toBe(expected);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByTestId("preferences-dialog")).toHaveCount(0);
  await assertTheme(page, expected);
}

export async function emulateOsAppearance(
  app: ElectronApplication,
  source: ThemePreference,
): Promise<void> {
  await app.evaluate(({ nativeTheme }, next) => {
    nativeTheme.themeSource = next;
  }, source);
}

export async function osResolvedTheme(app: ElectronApplication): Promise<Theme> {
  return (await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors))
    ? "dark"
    : "light";
}

/**
 * Wait until the renderer and the main process agree on the OS appearance for
 * two consecutive readings. Linux/GTK can report its appearance a moment after
 * launch (the runtime spec documents that first-push correction), so a single
 * reading is not evidence.
 */
export async function settleSystemTheme(page: Page, app: ElectronApplication): Promise<Theme> {
  let previous: string | null = null;
  await expect
    .poll(async () => {
      const os = await osResolvedTheme(app);
      const dom = (await themeState(page)).resolvedTheme;
      const key = `${os}:${dom}`;
      const stable = os === dom && previous === key;
      previous = key;
      return stable;
    })
    .toBe(true);
  return osResolvedTheme(app);
}

/* ------------------------------------------------------------------ *
 * Evidence: conditions and screenshots
 * ------------------------------------------------------------------ */

export interface Condition {
  readonly surface: string;
  readonly label: string;
  readonly theme: Theme;
  readonly file: string;
  readonly fixture: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly devicePixelRatio: number;
  readonly zoomFactor: number;
  readonly colorScheme: string;
  readonly darkClass: boolean;
  readonly bodyBackground: string;
  readonly capturedAt: string;
}

const conditionsPath = path.join(EVIDENCE_DIR, "conditions.json");
const captured: Condition[] = [];

/** Start a fresh conditions file for this run (the evidence directory is regenerated). */
export function resetConditions(): void {
  captured.length = 0;
  flushConditions();
}

function flushConditions(): void {
  writeFileSync(conditionsPath, `${JSON.stringify(captured, null, 2)}\n`, "utf8");
  const lines = [
    "# Capture conditions",
    "",
    "Produced by `apps/desktop/test/e2e/theme-matrix.spec.ts` (Track C2).",
    "Every capture was preceded by an assertion of `document.documentElement.dataset.theme`",
    "and the `bp3-dark` class; the recorded `theme` is the asserted value.",
    "",
    "| File | Surface | Theme | Viewport | DPR | Zoom | Fixture |",
    "|---|---|---|---|---|---|---|",
    ...captured.map(
      (entry) =>
        `| ${entry.file} | ${entry.surface} | ${entry.theme} | ${String(entry.viewport.width)}x${String(entry.viewport.height)} | ${String(entry.devicePixelRatio)} | ${String(entry.zoomFactor)} | ${entry.fixture} |`,
    ),
    "",
  ];
  writeFileSync(path.join(EVIDENCE_DIR, "conditions.md"), lines.join("\n"), "utf8");
}

/** Start a fresh conditions file for this run (the evidence directory is regenerated). */
export async function windowFacts(
  app: ElectronApplication,
  page: Page,
): Promise<{
  viewport: { width: number; height: number };
  devicePixelRatio: number;
  zoomFactor: number;
}> {
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio);
  const zoomFactor = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return window === undefined ? 0 : window.webContents.getZoomFactor();
  });
  return { viewport, devicePixelRatio, zoomFactor };
}

/**
 * Screenshot one surface after asserting the live theme. `fixture` names the
 * document/data state the surface shows so the image is reproducible.
 */
export async function capture(
  page: Page,
  app: ElectronApplication,
  surface: string,
  theme: Theme,
  fixture: string,
): Promise<Condition> {
  const state = await assertTheme(page, theme);
  const facts = await windowFacts(app, page);
  const bodyBackground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const file = `${surface}-${theme}.png`;
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(EVIDENCE_DIR, file),
    animations: "disabled",
  });
  const condition: Condition = {
    surface,
    label: `${surface} (${theme})`,
    theme,
    file,
    fixture,
    viewport: facts.viewport,
    devicePixelRatio: facts.devicePixelRatio,
    zoomFactor: facts.zoomFactor,
    colorScheme: state.colorScheme,
    darkClass: state.darkClass,
    bodyBackground,
    capturedAt: new Date().toISOString(),
  };
  captured.push(condition);
  flushConditions();
  return condition;
}

/* ------------------------------------------------------------------ *
 * Dark-surface coverage: no opaque light patch on a dark theme
 * ------------------------------------------------------------------ */

export interface LightPatch {
  readonly selector: string;
  readonly background: string;
  readonly width: number;
  readonly height: number;
}

/**
 * Every visibly painted element whose background is opaque and light. Excluded:
 * scientifically meaningful data colours (feature/primer swatches, including
 * History map callout swatches, and gel bands), OVE selection/caret channels,
 * and SVG geometry (which paints fills, not CSS backgrounds). The check mirrors
 * the OVE lane's bright-patch scan.
 */
export async function lightPatches(page: Page): Promise<LightPatch[]> {
  await assertTheme(page, "dark");
  return page.evaluate(() => {
    const excluded =
      ".color-swatch, [data-testid*='swatch'], [data-testid='history-map-callouts'] li > span[aria-hidden='true'], [data-testid='gel-band'], .veSelectionLayer, .veCaret, .selectionLayer, .cutsiteLabelSelectionLayer";

    /** The element's box when it is visible at all, else null. */
    const visibleBox = (element: HTMLElement, style: CSSStyleDeclaration): DOMRect | null => {
      if (element.closest(excluded) !== null) return null;
      if (Number(style.opacity) < 0.05) return null;
      if (style.visibility === "hidden" || style.display === "none") return null;
      const box = element.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) return null;
      return box;
    };

    /** The parsed channels and alpha of an opaque `rgb()`/`rgba()` background. */
    const opaqueBackground = (
      value: string,
    ): { channels: readonly number[]; alpha: number } | null => {
      const match = /rgba?\((?<r>\d+), (?<g>\d+), (?<b>\d+)(?:, (?<a>[\d.]+))?\)/u.exec(value);
      if (match?.groups === undefined) return null;
      const groups = match.groups;
      const alpha = groups["a"] === undefined ? 1 : Number(groups["a"]);
      return {
        channels: [Number(groups["r"]), Number(groups["g"]), Number(groups["b"])],
        alpha,
      };
    };

    // Only a patch the user can actually see counts: skip elements fully
    // occluded by a modal backdrop or an overlying surface.
    const isUnoccluded = (element: HTMLElement, box: DOMRect): boolean => {
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      if (top === null) return false;
      return top === element || element.contains(top) || top.contains(element);
    };

    const selectorOf = (element: HTMLElement): string => {
      const testId = element.dataset["testid"];
      const tag = element.tagName.toLowerCase();
      return testId === undefined
        ? `${tag}.${element.className}`
        : `${tag}[data-testid=${testId}].${element.className}`;
    };

    /** "Light" means every channel is high: a mid-tone data colour is not a leak. */
    const patchOf = (element: HTMLElement): LightPatch | null => {
      const style = getComputedStyle(element);
      const box = visibleBox(element, style);
      if (box === null) return null;
      const fill = opaqueBackground(style.backgroundColor);
      if (fill === null || fill.alpha < 0.99) return null;
      if (Math.min(...fill.channels) <= 150) return null;
      if (!isUnoccluded(element, box)) return null;
      return {
        selector: selectorOf(element),
        background: style.backgroundColor,
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
    };

    return [...document.querySelectorAll("body *")]
      .filter((element): element is HTMLElement => element instanceof HTMLElement)
      .map((element) => patchOf(element))
      .filter((patch): patch is LightPatch => patch !== null);
  });
}

export function writeEvidenceJson(name: string, value: unknown): void {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(path.join(EVIDENCE_DIR, name), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/* ------------------------------------------------------------------ *
 * Colour maths
 * ------------------------------------------------------------------ */

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export function parseColour(value: string): Rgb {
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
    a: parts[3] === undefined ? 1 : parts[3],
  };
}

export function luminance(colour: Rgb): number {
  const channel = (value: number): number => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
}

export function contrastRatio(first: string, second: string): number {
  const a = luminance(parseColour(first));
  const b = luminance(parseColour(second));
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

export async function computedStyle(target: Locator, property: string): Promise<string> {
  return (
    await target.evaluate(
      (element, prop) => getComputedStyle(element).getPropertyValue(prop),
      property,
    )
  ).trim();
}

/* ------------------------------------------------------------------ *
 * Rendered-text contrast audit
 * ------------------------------------------------------------------ */

export interface TextSample {
  readonly selector: string;
  readonly text: string;
  readonly colour: string;
  readonly background: string;
  readonly ratio: number | null;
  readonly threshold: number;
  readonly fontSize: string;
  readonly bold: boolean;
  readonly disabled: boolean;
  readonly unresolvedBackground: boolean;
  readonly passes: boolean;
}

export interface TextAudit {
  readonly scope: string;
  readonly total: number;
  readonly passing: number;
  readonly failing: number;
  readonly unresolved: number;
  readonly failures: readonly TextSample[];
  readonly lowest: readonly TextSample[];
  readonly disabledSamples: readonly TextSample[];
}

/**
 * Audit every element that paints its own text: computed `color` against the
 * first opaque ancestor background, with the WCAG 2.2 AA threshold chosen from
 * the rendered font size/weight (4.5:1 normal, 3:1 large). Disabled controls
 * are measured against the same 3:1 floor as a QA policy; WCAG exempts them.
 */
export async function auditTextContrast(page: Page, scope: string): Promise<TextAudit> {
  const samples = await page.evaluate((scopeSelector) => {
    const root = document.querySelector(scopeSelector);
    if (root === null) throw new Error(`contrast scope not found: ${scopeSelector}`);
    const parse = (value: string): { r: number; g: number; b: number; a: number } | null => {
      const match = /rgba?\((?<r>\d+), (?<g>\d+), (?<b>\d+)(?:, (?<a>[\d.]+))?\)/u.exec(value);
      if (match?.groups === undefined) return null;
      return {
        r: Number(match.groups["r"]),
        g: Number(match.groups["g"]),
        b: Number(match.groups["b"]),
        a: match.groups["a"] === undefined ? 1 : Number(match.groups["a"]),
      };
    };
    const channel = (value: number): number => {
      const scaled = value / 255;
      return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    const lum = (colour: { r: number; g: number; b: number }): number =>
      0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
    const ratio = (first: string, second: string): number | null => {
      const a = parse(first);
      const b = parse(second);
      if (a === null || b === null) return null;
      const l1 = lum(a);
      const l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const describe = (element: HTMLElement): string => {
      const testId = element.dataset["testid"];
      const className =
        typeof element.className === "string" && element.className !== ""
          ? `.${element.className.trim().split(/\s+/u).slice(0, 2).join(".")}`
          : "";
      return `${element.tagName.toLowerCase()}${testId === undefined ? "" : `[data-testid=${testId}]`}${className}`;
    };

    const tagOf = (element: HTMLElement): string => element.tagName.toLowerCase();

    const directTextOf = (element: HTMLElement): string =>
      [...element.childNodes]
        .filter((node) => node.nodeType === 3)
        .map((node) => node.textContent ?? "")
        .join("")
        .trim();

    /** A field renders its value; any other element renders its own text. */
    const renderedTextOf = (element: HTMLElement): string => {
      const tag = tagOf(element);
      if (tag === "input" || tag === "textarea") {
        return ((element as HTMLInputElement).value ?? "").trim();
      }
      return directTextOf(element);
    };

    const isAuditableText = (element: HTMLElement, text: string): boolean => {
      // SVG text paints with `fill`, not `color`; it is audited separately.
      if (element.namespaceURI !== "http://www.w3.org/1999/xhtml") return false;
      if (tagOf(element) === "option") return false;
      if (text === "") return false;
      const box = element.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) return false;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || style.display === "none") return false;
      return Number(style.opacity) >= 0.1;
    };

    /** The first opaque ancestor background painted under this element. */
    const resolveBackground = (
      element: HTMLElement,
    ): { readonly background: string | null; readonly unresolved: boolean } => {
      let node: Element | null = element;
      while (node !== null) {
        const nodeStyle = getComputedStyle(node);
        const parsed = parse(nodeStyle.backgroundColor);
        if (parsed !== null && parsed.a >= 0.99) {
          return { background: nodeStyle.backgroundColor, unresolved: false };
        }
        if (node !== element && nodeStyle.backgroundImage !== "none") {
          return { background: null, unresolved: true };
        }
        node = node.parentElement;
      }
      return { background: "rgb(255, 255, 255)", unresolved: false };
    };

    /** WCAG large-text size and its threshold, from the rendered font. */
    const thresholdOf = (
      style: CSSStyleDeclaration,
    ): { readonly bold: boolean; readonly threshold: number } => {
      const size = Number.parseFloat(style.fontSize);
      const weight = Number.parseInt(style.fontWeight, 10);
      const bold = Number.isFinite(weight) && weight >= 700;
      const large = size >= 24 || (size >= 18.66 && bold);
      return { bold, threshold: large ? 3 : 4.5 };
    };

    const disabledOf = (element: HTMLElement): boolean =>
      (element as HTMLButtonElement).disabled === true ||
      element.getAttribute("aria-disabled") === "true" ||
      element.closest("[disabled], [aria-disabled='true']") !== null;

    const sampleOf = (element: HTMLElement): TextSample | null => {
      const text = renderedTextOf(element);
      if (!isAuditableText(element, text)) return null;
      const style = getComputedStyle(element);
      const resolved = resolveBackground(element);
      const { bold, threshold } = thresholdOf(style);
      const disabled = disabledOf(element);
      const measured =
        resolved.background === null ? null : ratio(style.color, resolved.background);
      const effectiveThreshold = disabled ? Math.min(threshold, 3) : threshold;
      return {
        selector: describe(element),
        text: text.length > 48 ? `${text.slice(0, 48)}…` : text,
        colour: style.color,
        background: resolved.background ?? "unresolved",
        ratio: measured === null ? null : Math.round(measured * 100) / 100,
        threshold: effectiveThreshold,
        fontSize: style.fontSize,
        bold,
        disabled,
        unresolvedBackground: resolved.unresolved,
        passes: measured !== null && measured >= effectiveThreshold,
      };
    };

    const elements = [...root.querySelectorAll<HTMLElement>("*")];
    const output: TextSample[] = [];
    for (const element of elements) {
      const sample = sampleOf(element);
      if (sample !== null) output.push(sample);
    }
    return output;
  }, scope);

  const measuredSamples = samples.filter((sample) => sample.ratio !== null);
  const failures = measuredSamples.filter((sample) => !sample.passes);
  const lowest = [...measuredSamples].sort((a, b) => (a.ratio ?? 0) - (b.ratio ?? 0)).slice(0, 10);
  return {
    scope,
    total: samples.length,
    passing: samples.filter((sample) => sample.passes).length,
    failing: failures.length,
    unresolved: samples.filter((sample) => sample.ratio === null).length,
    failures,
    lowest,
    disabledSamples: samples.filter((sample) => sample.disabled),
  };
}

/* ------------------------------------------------------------------ *
 * SVG label and focus-ring contrast
 * ------------------------------------------------------------------ */

/** The colour a text node paints with and the opaque surface behind it. */
export async function textColourSample(
  target: Locator,
): Promise<{ colour: string; background: string; ratio: number }> {
  const sample = await target.evaluate((element) => {
    const style = getComputedStyle(element);
    let node: Element | null = element;
    let background = "rgb(255, 255, 255)";
    while (node !== null) {
      const candidate = getComputedStyle(node).backgroundColor;
      const match = /rgba?\((?<r>\d+), (?<g>\d+), (?<b>\d+)(?:, (?<a>[\d.]+))?\)/u.exec(candidate);
      if (match?.groups !== undefined) {
        const alpha = match.groups["a"] === undefined ? 1 : Number(match.groups["a"]);
        if (alpha >= 0.99) {
          background = candidate;
          break;
        }
      }
      node = node.parentElement;
    }
    return { colour: style.color, background };
  });
  return {
    ...sample,
    ratio: Math.round(contrastRatio(sample.colour, sample.background) * 100) / 100,
  };
}

export async function svgFillContrast(
  scope: Locator,
  selector: string,
  background: string,
): Promise<{ value: string; ratio: number }> {
  const label = scope.locator(selector).first();
  await expect(label, `${selector} must be rendered`).toBeVisible();
  const value = await computedStyle(label, "fill");
  return { value, ratio: contrastRatio(value, background) };
}

export interface SvgLabelSample {
  readonly text: string;
  readonly fill: string;
  readonly ratio: number;
}

/** Every instance of a label class, measured against the canvas behind it. */
export async function svgLabelSweep(
  scope: Locator,
  selector: string,
  background: string,
): Promise<readonly SvgLabelSample[]> {
  const fills = await scope.evaluate(
    (root, args) => {
      const parse = (value: string): { r: number; g: number; b: number } | null => {
        const match = /rgba?\((?<r>\d+), (?<g>\d+), (?<b>\d+)(?:, (?<a>[\d.]+))?\)/u.exec(value);
        if (match?.groups === undefined) return null;
        return {
          r: Number(match.groups["r"]),
          g: Number(match.groups["g"]),
          b: Number(match.groups["b"]),
        };
      };
      const channel = (value: number): number => {
        const scaled = value / 255;
        return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (colour: { r: number; g: number; b: number }): number =>
        0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
      const ratio = (first: string, second: string): number | null => {
        const a = parse(first);
        const b = parse(second);
        if (a === null || b === null) return null;
        const l1 = luminance(a);
        const l2 = luminance(b);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      return [...root.querySelectorAll<SVGElement>(args.selector)].map((element) => {
        const fill = getComputedStyle(element).fill;
        return {
          text: (element.textContent ?? "").trim().slice(0, 24),
          fill,
          ratio: ratio(fill, args.background) ?? 0,
        };
      });
    },
    { selector, background },
  );
  return fills.map((sample) => ({
    ...sample,
    ratio: Math.round(sample.ratio * 100) / 100,
  }));
}

export interface FocusRing {
  readonly description: string;
  readonly outlineStyle: string;
  readonly outlineWidth: number;
  readonly outlineColor: string;
  readonly background: string;
  readonly ratio: number;
}

/** Focus one control and measure its visible focus indicator against its surface. */
export async function focusRing(
  page: Page,
  target: Locator,
  description: string,
): Promise<FocusRing> {
  // The ring is painted by `:focus-visible`, which Chromium does not match for
  // script focus that follows a pointer interaction. One Tab puts the document
  // in keyboard modality, so this measures the ring a keyboard user gets on the
  // control instead of asserting a state only a script could produce.
  await page.keyboard.press("Tab");
  await target.focus();
  const sample = await target.evaluate((element) => {
    const style = getComputedStyle(element);
    // A focus ring is painted outside the border box, so the colour it must
    // contrast with is the surface *behind* the element, not its own fill
    // (a primary button's fill is the same blue as its outline).
    let node: Element | null = element.parentElement;
    let background = "rgb(255, 255, 255)";
    while (node !== null) {
      const candidate = getComputedStyle(node).backgroundColor;
      const match = /rgba?\((?<r>\d+), (?<g>\d+), (?<b>\d+)(?:, (?<a>[\d.]+))?\)/u.exec(candidate);
      if (match?.groups !== undefined) {
        const alpha = match.groups["a"] === undefined ? 1 : Number(match.groups["a"]);
        if (alpha >= 0.99) {
          background = candidate;
          break;
        }
      }
      node = node.parentElement;
    }
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
      background,
    };
  });
  return {
    description,
    outlineStyle: sample.outlineStyle,
    outlineWidth: Number.parseFloat(sample.outlineWidth),
    outlineColor: sample.outlineColor,
    background: sample.background,
    ratio: Math.round(contrastRatio(sample.outlineColor, sample.background) * 100) / 100,
  };
}

/* ------------------------------------------------------------------ *
 * axe-core
 * ------------------------------------------------------------------ */

export interface AxeViolation {
  readonly id: string;
  readonly impact: string | null;
  readonly help: string;
  readonly nodes: readonly {
    readonly target: readonly string[];
    readonly failureSummary?: string;
  }[];
}

export interface AxeRecord {
  readonly surface: string;
  readonly theme: Theme;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly critical: number;
  readonly serious: number;
  readonly moderate: number;
  readonly minor: number;
  readonly nodeCount: number;
  readonly rules: Readonly<Record<string, readonly string[]>>;
  readonly violations: readonly AxeViolation[];
}

const AXE_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22a",
  "wcag22aa",
  "best-practice",
] as const;

export async function injectAxe(page: Page): Promise<void> {
  await page.evaluate(AXE_SOURCE);
}

export async function runAxe(
  page: Page,
  app: ElectronApplication,
  surface: string,
  theme: Theme,
): Promise<AxeRecord> {
  await assertTheme(page, theme);
  const result = await page.evaluate(
    async (options) => {
      const axe = (
        window as unknown as {
          axe?: {
            run(context: unknown, options: unknown): Promise<{ violations: AxeViolation[] }>;
          };
        }
      ).axe;
      if (axe === undefined) throw new Error("axe-core is not installed");
      return axe.run(document, options);
    },
    {
      runOnly: { type: "tag", values: [...AXE_TAGS] },
      resultTypes: ["violations"],
    },
  );
  const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  const rules: Record<string, string[]> = {};
  let nodeCount = 0;
  for (const violation of result.violations) {
    const impact = violation.impact;
    if (
      impact === "critical" ||
      impact === "serious" ||
      impact === "moderate" ||
      impact === "minor"
    ) {
      counts[impact] += violation.nodes.length;
    }
    nodeCount += violation.nodes.length;
    const key = `${violation.id} (${impact ?? "unknown"})`;
    rules[key] = violation.nodes.map((node) => node.target.join(" "));
  }
  const facts = await windowFacts(app, page);
  return {
    surface,
    theme,
    viewport: facts.viewport,
    ...counts,
    nodeCount,
    rules,
    violations: result.violations,
  };
}

/* ------------------------------------------------------------------ *
 * Document facts
 * ------------------------------------------------------------------ */

export interface DocumentFacts {
  readonly name: string;
  readonly revision: string;
  readonly length: string;
  readonly features: string;
  readonly primers: string;
  readonly history: string;
  readonly topology: string;
}

export async function documentFacts(page: Page): Promise<DocumentFacts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      name: text("info-document-name"),
      revision: text("info-document-revision"),
      length: text("info-document-length"),
      features: text("info-document-features"),
      primers: text("info-document-primers"),
      history: text("info-document-history"),
      topology: text("info-document-topology"),
    };
  });
}

/** Scroll position of the active view: the element the wheel actually moved. */
export async function viewScrollState(page: Page): Promise<{
  testId: string | null;
  top: number;
  left: number;
} | null> {
  return page.evaluate(() => {
    const candidates = [
      ...document.querySelectorAll<HTMLElement>(".view-panel * , .ove-surface *"),
    ];
    const scrolled = candidates.find((element) => element.scrollTop > 0 || element.scrollLeft > 0);
    if (scrolled !== undefined) {
      return {
        testId: scrolled.dataset["testid"] ?? null,
        top: scrolled.scrollTop,
        left: scrolled.scrollLeft,
      };
    }
    const root = document.scrollingElement;
    if (root !== null && (root.scrollTop > 0 || root.scrollLeft > 0)) {
      return { testId: null, top: root.scrollTop, left: root.scrollLeft };
    }
    return null;
  });
}
