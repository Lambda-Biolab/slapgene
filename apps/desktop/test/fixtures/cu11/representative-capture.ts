/**
 * Reusable, opt-in capture harness for the CU11 representative Electron matrix.
 *
 * The harness records what the real renderer drew, not a chosen selector's
 * implementation: a full-viewport PNG, the dialog geometry and visible control
 * ids, the annotation and step facts, the reference assets it should be
 * compared with, and a measured contrast sample for dark sequence/primer text.
 *
 * It is deliberately independent of the accepted/blocked verdict. A capture is
 * evidence for a reviewer; the spec only fails when a state the head claims to
 * support cannot be reached, or when a measured dark pair falls below AA. A
 * state that the build does not implement is recorded as unmeasurable with the
 * reason, never replaced by a fabricated or light-only stand-in.
 *
 * The whole run is opt-in: the spec does nothing unless
 * `SLAPGENE_CU11_CAPTURE_DIR` names a destination. The contact-sheet step is
 * opt-in independently (`SLAPGENE_CU11_CONTACT_OUT`), so the parent can capture
 * AFTER integration, point it at the BEFORE directory, and publish a portable
 * before/after sheet from the PR.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  collectScrollOutline,
  ensureMeasurement,
  restoreScrollState,
  verifyScrollState,
  withPreservedScroll,
} from "./measurement";

export const REPO_ROOT = path.resolve(__dirname, "../../../../..");
export const REFERENCE_DIR = path.join(REPO_ROOT, "docs/ui/cloning-reference");
export const RETAINED_VISUAL_DIR = path.join(
  REPO_ROOT,
  "docs/qa/gibson-linear/captures/2026-11-21",
);

export type Theme = "light" | "dark";

export interface Viewport {
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export const VIEWPORTS: readonly Viewport[] = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1280x900", width: 1280, height: 900 },
  { label: "960x640", width: 960, height: 640 },
  { label: "1600x1000", width: 1600, height: 1000 },
];

/**
 * The approved reference each state is reviewed against. `svg`/`png` are the
 * approved design target; `retained` is a previously retained Electron or
 * SnapGene image where one exists. `null` means the state has no one-to-one
 * approved mockup and must be compared to the nearest relative, which the
 * reviewer records explicitly rather than silently accepting.
 */
export const REFERENCE_FOR_STATE: Readonly<
  Record<string, { readonly name: string; readonly retained?: string }>
> = {
  "gibson-vector": { name: "vector-gibson" },
  "gibson-vector-initial": { name: "vector-gibson" },
  "gibson-fragment": { name: "fragment-gibson" },
  "gibson-product-overview": { name: "product-gibson" },
  "gibson-product-sequence": { name: "product-gibson" },
  // The in-place detail draws the product sequence around the selected join.
  // It is not the separate oriented join-evidence state, which this head does
  // not implement; the approved evidence asset stays unmapped so a reviewer
  // cannot read the sequence detail as terminal-match evidence.
  "gibson-product-pending": { name: "product-pending" },
  "gibson-junction-overview": { name: "product-gibson" },
  "gibson-junction-detail": { name: "junction-gibson-sequence" },
  "gibson-junction-legend": { name: "junction-gibson-sequence" },
  "gibson-junction-focus": { name: "junction-gibson-sequence" },
  "restriction-vector": { name: "vector-restriction" },
  "restriction-fragment": { name: "fragment-restriction" },
  "restriction-product": { name: "product-restriction" },
  "restriction-annotated-vector": { name: "vector-restriction" },
  "restriction-annotated-fragment": { name: "fragment-restriction" },
  "fragment-restriction-cut": { name: "fragment-restriction" },
  "restriction-annotated-product": { name: "product-restriction" },
  "linear-vector": { name: "vector-gibson", retained: "two-part-vector-light.png" },
  "linear-fragment": { name: "fragment-gibson", retained: "two-part-fragment-light.png" },
  "linear-product": { name: "product-gibson", retained: "two-part-product-light.png" },
  "linear-junction-detail": { name: "junction-gibson-sequence" },
  "multi-fragment-active": { name: "fragment-multi" },
  "multi-fragment-three-row-active": { name: "fragment-multi" },
  "multi-fragment-product": { name: "product-multi" },
  "primer-workbench": { name: "primer-workbench" },
  "primer-binding-inspector": { name: "primer-binding-inspector" },
  // `primer-design-v1` deliberately has no approved asset. The only approved
  // design dialog is the v2-shared state, and the committed dialog renders the
  // truthful v1 per-primer-arm wording; mapping v1 to that asset would claim an
  // equivalence the science does not support.
};

export interface Box {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly bottom: number;
  readonly right: number;
}

export interface ContrastMeasurement {
  readonly label: string;
  readonly selector: string;
  readonly within: string;
  readonly threshold: number;
  readonly found: number;
  readonly foreground: string | null;
  readonly surface: string | null;
  readonly hatchStroke: string | null;
  readonly hatchOpacity: number | null;
  readonly domRatio: number | null;
  readonly hatchRatio: number | null;
  readonly pixel: {
    readonly background: { readonly r: number; readonly g: number; readonly b: number };
    readonly foreground: { readonly r: number; readonly g: number; readonly b: number } | null;
    readonly backgroundShare: number;
    readonly foregroundShare: number;
    readonly sampledPixels: number;
    readonly ratio: number | null;
  } | null;
  readonly measuredRatio: number | null;
  readonly passed: boolean | null;
  readonly limitation: string | null;
}

export interface CaptureEntry {
  readonly state: string;
  readonly label: string;
  readonly theme: Theme;
  readonly viewport: Viewport;
  readonly method: string;
  readonly selectedState: string;
  readonly png: string;
  readonly pngSha256: string;
  readonly facts: string;
  readonly factsSha256: string;
  readonly reference: {
    readonly name: string | null;
    readonly svg: string | null;
    readonly svgSha256: string | null;
    readonly png: string | null;
    readonly pngSha256: string | null;
    readonly retained: string | null;
    readonly retainedSha256: string | null;
  };
  readonly contrast: readonly ContrastMeasurement[];
  readonly capturedAt: string;
}

export interface SessionManifest {
  readonly schema: 1;
  readonly theme: Theme;
  readonly viewport: Viewport;
  readonly baselineSha: string;
  readonly oveCommit: string;
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly platform: string;
  readonly buildId: string | null;
  readonly startedAt: string;
  readonly captures: readonly CaptureEntry[];
}

export interface CaptureSession {
  readonly dir: string;
  readonly theme: Theme;
  readonly viewport: Viewport;
  readonly baselineSha: string;
  readonly oveCommit: string;
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly platform: string;
  readonly buildId: string | null;
  readonly startedAt: string;
  captures: CaptureEntry[];
}

export interface CaptureInput {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly dialog: Locator;
  readonly state: string;
  readonly label: string;
  readonly method: string;
  readonly selectedState: string;
  readonly facts?: Readonly<Record<string, unknown>>;
  readonly contrastWithin?: string;
}

export function sha256Bytes(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sha256File(target: string): string {
  return sha256Bytes(readFileSync(target));
}

export function captureDirectory(): string | null {
  const configured = process.env.SLAPGENE_CU11_CAPTURE_DIR;
  return configured === undefined || configured.trim() === "" ? null : path.resolve(configured);
}

export async function createSession(
  app: ElectronApplication,
  page: Page,
  theme: Theme,
  viewport: Viewport,
  dir: string,
): Promise<CaptureSession> {
  mkdirSync(dir, { recursive: true });
  const identity = await app.evaluate(() => ({
    electron: process.versions.electron ?? "unknown",
    chromium: process.versions.chrome ?? "unknown",
  }));
  return {
    dir,
    theme,
    viewport,
    baselineSha: git(["rev-parse", "HEAD"]).trim(),
    oveCommit: readOvePin(),
    electronVersion: identity.electron,
    chromiumVersion: identity.chromium,
    platform: `${process.platform} ${process.arch}`,
    buildId: process.env.SLAPGENE_BUILD_ID ?? null,
    startedAt: new Date().toISOString(),
    captures: [],
  };
}

function git(args: readonly string[]): string {
  // Reason: a SHA is provenance, not a build gate; an absent git binary must
  // leave the capture marked unknown rather than abort the evidence run.
  const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  return typeof result.stdout === "string" ? result.stdout : "";
}

function readOvePin(): string {
  const manifest = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "web/ove/VENDORED-SOURCE.json"), "utf8"),
  ) as { upstreamRevision?: unknown };
  if (typeof manifest.upstreamRevision !== "string" || manifest.upstreamRevision.length === 0) {
    throw new Error("vendored OVE upstream revision is unavailable");
  }
  return manifest.upstreamRevision;
}

function relative(target: string | null): string | null {
  return target === null ? null : path.relative(REPO_ROOT, target);
}

function referenceAssets(state: string): CaptureEntry["reference"] {
  const reference = REFERENCE_FOR_STATE[state];
  if (reference === undefined) {
    return {
      name: null,
      svg: null,
      svgSha256: null,
      png: null,
      pngSha256: null,
      retained: null,
      retainedSha256: null,
    };
  }
  const svg = path.join(REFERENCE_DIR, `${reference.name}.svg`);
  const png = path.join(REFERENCE_DIR, `${reference.name}.png`);
  const retained =
    reference.retained === undefined ? null : path.join(RETAINED_VISUAL_DIR, reference.retained);
  return {
    name: reference.name,
    svg: relative(svg),
    svgSha256: existsSync(svg) ? sha256File(svg) : null,
    png: relative(png),
    pngSha256: existsSync(png) ? sha256File(png) : null,
    retained: relative(retained),
    retainedSha256: retained !== null && existsSync(retained) ? sha256File(retained) : null,
  };
}

interface LayoutFacts {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly theme: string | null;
  readonly dialog: Box | null;
  readonly documentHorizontalOverflow: boolean;
  readonly quadrants: Readonly<Record<string, Box>>;
  readonly footer: Box | null;
  readonly primaryAction: {
    readonly box: Box;
    readonly disabled: boolean;
    readonly text: string;
  } | null;
  readonly cancel: { readonly box: Box; readonly text: string } | null;
  readonly tabs: readonly {
    readonly testId: string | null;
    readonly text: string;
    readonly selected: boolean;
  }[];
  readonly scrolling: Readonly<
    Record<
      string,
      {
        readonly clientWidth: number;
        readonly scrollWidth: number;
        readonly clientHeight: number;
        readonly scrollHeight: number;
        readonly scrollLeft: number;
        readonly scrollTop: number;
      }
    >
  >;
  readonly annotationDensity: {
    readonly sequenceBaseGlyphs: number;
    readonly primerBaseGlyphs: number;
    readonly primerInsertGlyphs: number;
    readonly mapSvgPaths: number;
    readonly mapSvgTexts: number;
    readonly sequenceRows: number;
    readonly previewFeatures: readonly number[];
    readonly previewPrimers: readonly number[];
  };
  readonly controls: {
    readonly visibleTestIds: readonly string[];
  };
}

/** Renderer-side layout audit; one evaluate keeps every fact on the same frame. */
async function layoutFacts(page: Page, dialog: Locator, within: string): Promise<LayoutFacts> {
  return dialog.evaluate((root, scopeSelector) => {
    const box = (element: Element | null): Box | null => {
      if (element === null) return null;
      const rect = element.getBoundingClientRect();
      return {
        top: Math.round(rect.top * 10) / 10,
        left: Math.round(rect.left * 10) / 10,
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
        bottom: Math.round(rect.bottom * 10) / 10,
        right: Math.round(rect.right * 10) / 10,
      };
    };
    const scroll = (element: HTMLElement | null) =>
      element === null
        ? null
        : {
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
            clientHeight: element.clientHeight,
            scrollHeight: element.scrollHeight,
            scrollLeft: element.scrollLeft,
            scrollTop: element.scrollTop,
          };
    const numberOf = (element: HTMLElement, key: string): number | null => {
      const value = Number(element.dataset[key]);
      return Number.isFinite(value) ? value : null;
    };
    const quadrants: Record<string, Box> = {};
    for (const element of root.querySelectorAll<HTMLElement>(
      '[data-testid^="assembly-quad-"], [data-testid^="cloning-quad-"]',
    )) {
      const testId = element.dataset["testid"];
      const rect = box(element);
      if (testId !== undefined && rect !== null) quadrants[testId] = rect;
    }
    const scope = scopeSelector === "" ? root : (root.querySelector(scopeSelector) ?? root);
    const footer = root.querySelector<HTMLElement>(".modal__footer");
    const previewCanvases = [...scope.querySelectorAll<HTMLElement>(".static-map-preview")].filter(
      (element) => element.getClientRects().length > 0,
    );
    const visibleTestIds = [
      ...new Set(
        [...scope.querySelectorAll<HTMLElement>("[data-testid]")]
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            return (
              rect.width > 0 && rect.height > 0 && element.contains(document.elementFromPoint(x, y))
            );
          })
          .map((element) => element.dataset["testid"] ?? "")
          .filter((value) => value.length > 0),
      ),
    ].sort();
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      theme: document.documentElement.dataset["theme"] ?? null,
      dialog: box(root),
      documentHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      quadrants,
      footer: box(footer),
      primaryAction: (() => {
        const action = root.querySelector<HTMLElement>(
          '[data-gx-primary-action], [data-testid="cloning-product-create"]',
        );
        const actionBox = box(action);
        return action === null || actionBox === null
          ? null
          : {
              box: actionBox,
              disabled: (action as HTMLButtonElement).disabled,
              text: (action.textContent ?? "").trim(),
            };
      })(),
      cancel: (() => {
        const cancel =
          footer?.querySelector<HTMLElement>(
            '[data-testid="assembly-cancel"], button.cloning-footer__action:not(.primary-button)',
          ) ?? null;
        const cancelBox = box(cancel);
        return cancel === null || cancelBox === null
          ? null
          : { box: cancelBox, text: (cancel.textContent ?? "").trim() };
      })(),
      tabs: [...scope.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => ({
        testId: tab.dataset["testid"] ?? null,
        text: (tab.textContent ?? "").trim(),
        selected: tab.getAttribute("aria-selected") === "true",
      })),
      scrolling: Object.fromEntries(
        [
          ["dialog", scroll(root as HTMLElement)],
          ["body", scroll(root.querySelector<HTMLElement>(".modal__body"))],
          ["detail", scroll(scope.querySelector<HTMLElement>(".assembly-junction__detail"))],
          ["inspector", scroll(scope.querySelector<HTMLElement>(".product-inspector"))],
          [
            "vectorConfig",
            scroll(scope.querySelector<HTMLElement>('[data-testid$="-quad-vector-config"]')),
          ],
          [
            "fragmentConfig",
            scroll(scope.querySelector<HTMLElement>('[data-testid$="-quad-fragments-config"]')),
          ],
          [
            "productConfig",
            scroll(scope.querySelector<HTMLElement>('[data-testid$="-quad-product-config"]')),
          ],
        ].filter(
          (entry): entry is [string, NonNullable<ReturnType<typeof scroll>>] => entry[1] !== null,
        ),
      ),
      annotationDensity: {
        sequenceBaseGlyphs: scope.querySelectorAll(
          ".static-sequence-preview .ve-row-item-sequence text",
        ).length,
        primerBaseGlyphs: scope.querySelectorAll(".static-sequence-preview .tg-primer-bases")
          .length,
        primerInsertGlyphs: scope.querySelectorAll(
          ".static-sequence-preview .tg-primer-bases-insert",
        ).length,
        mapSvgPaths: scope.querySelectorAll(".static-map-preview svg path").length,
        mapSvgTexts: scope.querySelectorAll(".static-map-preview svg text").length,
        sequenceRows: scope.querySelectorAll(".static-sequence-preview .veRowView").length,
        previewFeatures: previewCanvases
          .map((element) => numberOf(element, "previewFeatures"))
          .filter((value): value is number => value !== null),
        previewPrimers: previewCanvases
          .map((element) => numberOf(element, "previewPrimers"))
          .filter((value): value is number => value !== null),
      },
      controls: { visibleTestIds },
    };
  }, within);
}

/* ------------------------------------------------------------------------- *
 * Contrast
 * ------------------------------------------------------------------------- */

interface ContrastSpec {
  readonly label: string;
  readonly selector: string;
  readonly property: "color" | "fill";
  readonly surface: string;
  readonly threshold: number;
  /**
   * Text painted inside a patterned annotation fill. The screenshot's modal
   * colour is then the canvas around the band, not the band itself, so the
   * conservative gate is the composited hatch ratio; the pixel pair is still
   * recorded beside it.
   */
  readonly preferHatch?: boolean;
}

const DARK_TEXT_CONTRAST: readonly ContrastSpec[] = [
  {
    label: "map label",
    selector: ".static-map-preview__label",
    property: "color",
    surface: ".static-map-preview",
    threshold: 4.5,
  },
  {
    label: "sequence bases",
    selector: ".ve-row-item-sequence text",
    property: "fill",
    surface: ".static-sequence-preview",
    threshold: 4.5,
  },
  {
    label: "reverse-strand bases",
    selector: ".ve-sequence-reverse",
    property: "fill",
    surface: ".static-sequence-preview",
    threshold: 4.5,
  },
  {
    label: "primer bases on hatch",
    selector: ".tg-primer-bases, .tg-primer-bases-insert",
    property: "fill",
    surface: ".static-sequence-preview",
    threshold: 4.5,
    preferHatch: true,
  },
];

interface Probe {
  readonly found: number;
  readonly foreground: string | null;
  readonly surface: string | null;
  readonly hatchStroke: string | null;
  readonly hatchOpacity: number | null;
  readonly rect: Box | null;
  readonly fullyVisible: boolean;
  readonly reveal: {
    readonly attempted: boolean;
    readonly scrolled: boolean;
    readonly allowed: boolean;
    readonly reason: string | null;
  } | null;
}

/**
 * Locate the largest rendered instance and the real surfaces behind it. The
 * shared measurement helper decides visibility and, only when needed, plans a
 * temporary reveal through user-scrollable ancestors; the contrast wrapper
 * restores scroll and focus in finally.
 */
async function probe(page: Page, within: string, spec: ContrastSpec): Promise<Probe> {
  return page.evaluate(
    // eslint-disable-next-line complexity -- one renderer-side glyph probe
    ({ scopeSelector, selector, property, preferHatch }) => {
      const empty = () => ({
        found: 0,
        foreground: null,
        surface: null,
        hatchStroke: null,
        hatchOpacity: null,
        rect: null,
        fullyVisible: false,
        reveal: null,
      });
      const api = (
        window as unknown as {
          __cu11Measure?: {
            prepareSample(node: Element): {
              fullyVisible: boolean;
              reveal: {
                attempted: boolean;
                scrolled: boolean;
                allowed: boolean;
                reason: string | null;
              };
            };
          };
        }
      ).__cu11Measure;
      if (api === undefined) throw new Error("CU11 measurement helper is not installed");
      const scope = document.querySelector(scopeSelector) ?? document.body;
      const matches = [...scope.querySelectorAll<SVGElement | HTMLElement>(selector)].filter(
        (element) => element.getClientRects().length > 0,
      );
      if (matches.length === 0) return empty();
      const area = (element: Element): number => {
        const rect = element.getBoundingClientRect();
        return rect.width * rect.height;
      };
      const probeElement = matches.reduce((best, element) =>
        area(element) > area(best) ? element : best,
      );
      const sample = api.prepareSample(probeElement);
      const style = getComputedStyle(probeElement);
      const foreground = property === "fill" ? style.fill : style.color;
      const opaque = (value: string): boolean => {
        const match = /rgba?\(([^)]+)\)/u.exec(value ?? "");
        if (match === null) return false;
        const parts = (match[1] ?? "").split(/[ ,/]+/u).filter((entry) => entry.length > 0);
        return parts.length < 4 || Number(parts[3]) > 0;
      };
      let surfaceElement: Element | null = probeElement;
      while (surfaceElement !== null && !opaque(getComputedStyle(surfaceElement).backgroundColor)) {
        surfaceElement = surfaceElement.parentElement;
      }
      const surface =
        surfaceElement === null
          ? getComputedStyle(document.body).backgroundColor
          : getComputedStyle(surfaceElement).backgroundColor;
      const pattern =
        preferHatch && probeElement instanceof SVGElement
          ? (probeElement.parentElement?.querySelector<SVGPathElement>("pattern path") ?? null)
          : null;
      const hatchStroke = pattern === null ? null : pattern.style.stroke;
      const hatchOpacity =
        pattern === null
          ? null
          : Number(pattern.style.opacity || pattern.style.strokeOpacity || "0.4");
      const rect = probeElement.getBoundingClientRect();
      return {
        found: matches.length,
        foreground,
        surface,
        hatchStroke,
        hatchOpacity: Number.isFinite(hatchOpacity) ? hatchOpacity : 0.4,
        rect: {
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          bottom: rect.bottom,
          right: rect.right,
        },
        fullyVisible: sample.fullyVisible,
        reveal: sample.reveal,
      };
    },
    {
      scopeSelector: within,
      selector: spec.selector,
      property: spec.property,
      preferHatch: spec.preferHatch === true,
    },
  );
}

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export function parseColor(value: string | null): Rgb | null {
  if (value === null) return null;
  const match = /rgba?\(([^)]+)\)/u.exec(value);
  if (match === null) return null;
  const parts = (match[1] ?? "")
    .split(/[ ,/]+/u)
    .filter((entry) => entry.length > 0)
    .map(Number);
  if (parts.length < 3 || parts.some((entry) => Number.isNaN(entry))) return null;
  if (parts.length >= 4 && parts[3]! <= 0) return null;
  return { r: parts[0]!, g: parts[1]!, b: parts[2]! };
}

function channel(value: number): number {
  const scaled = value / 255;
  return scaled <= 0.03928 ? scaled / 12.92 : Math.pow((scaled + 0.055) / 1.055, 2.4);
}

export function contrastRatio(left: Rgb, right: Rgb): number {
  const a = 0.2126 * channel(left.r) + 0.7152 * channel(left.g) + 0.0722 * channel(left.b);
  const b = 0.2126 * channel(right.r) + 0.7152 * channel(right.g) + 0.0722 * channel(right.b);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function blend(ink: Rgb, canvas: Rgb, opacity: number): Rgb {
  return {
    r: Math.round(ink.r * opacity + canvas.r * (1 - opacity)),
    g: Math.round(ink.g * opacity + canvas.g * (1 - opacity)),
    b: Math.round(ink.b * opacity + canvas.b * (1 - opacity)),
  };
}

interface PixelSample {
  readonly background: Rgb;
  readonly foreground: Rgb | null;
  readonly backgroundShare: number;
  readonly foregroundShare: number;
  readonly sampledPixels: number;
  readonly ratio?: number | null;
}

/**
 * Decode the real screenshot pixels in the renderer and separate the glyph core
 * from its actual backdrop (canvas or composited hatch). The modal colour in the
 * crop is the backdrop; the most frequent colour close to the computed fill is
 * the rendered glyph. This is a measurement of what shipped, not of a token.
 */
async function samplePixels(
  page: Page,
  rect: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
  target: Rgb,
): Promise<PixelSample | null> {
  if (rect.right - rect.left < 12 || rect.bottom - rect.top < 6) return null;
  // Reason: a clipped page screenshot is rejected when a dialog scrolls a glyph
  // partly outside the viewport. One unclipped viewport capture is decoded in
  // the renderer and the CSS rect is mapped into its pixel grid, so the crop is
  // never outside the produced image.
  const buffer = await page.screenshot({ animations: "disabled" });
  const result = await page.evaluate(
    // eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one histogram pass over the crop
    async ({ base64, red, green, blue, box }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (context === null || canvas.width * canvas.height < 40) return null;
      context.drawImage(image, 0, 0);
      const scaleX = canvas.width / window.innerWidth;
      const scaleY = canvas.height / window.innerHeight;
      const x0 = Math.max(0, Math.min(Math.floor(box.left * scaleX) - 3, canvas.width - 1));
      const y0 = Math.max(0, Math.min(Math.floor(box.top * scaleY) - 2, canvas.height - 1));
      const x1 = Math.max(x0 + 1, Math.min(Math.ceil(box.right * scaleX) + 3, canvas.width));
      const y1 = Math.max(y0 + 1, Math.min(Math.ceil(box.bottom * scaleY) + 2, canvas.height));
      if (x1 - x0 < 12 || y1 - y0 < 6) return null;
      const data = context.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      const counts = new Map<number, number>();
      for (let index = 0; index < data.length; index += 4) {
        if ((data[index + 3] ?? 0) < 200) continue;
        const key =
          ((data[index] ?? 0) << 16) | ((data[index + 1] ?? 0) << 8) | (data[index + 2] ?? 0);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const decode = (key: number) => ({
        r: (key >> 16) & 0xff,
        g: (key >> 8) & 0xff,
        b: key & 0xff,
      });
      const distance = (key: number): number => {
        const r = (key >> 16) & 0xff;
        const g = (key >> 8) & 0xff;
        const b = key & 0xff;
        return Math.sqrt((r - red) ** 2 + (g - green) ** 2 + (b - blue) ** 2);
      };
      const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
      let backgroundKey = 0;
      let backgroundCount = 0;
      for (const [key, count] of counts) {
        if (distance(key) < 48) continue;
        if (count > backgroundCount) {
          backgroundKey = key;
          backgroundCount = count;
        }
      }
      let foregroundKey = 0;
      let foregroundCount = 0;
      for (const [key, count] of counts) {
        if (distance(key) > 48) continue;
        if (count > foregroundCount) {
          foregroundKey = key;
          foregroundCount = count;
        }
      }
      if (total === 0 || backgroundCount === 0) return null;
      return {
        background: decode(backgroundKey),
        foreground: foregroundCount === 0 ? null : decode(foregroundKey),
        backgroundShare: backgroundCount / total,
        foregroundShare: foregroundCount / total,
        sampledPixels: total,
      };
    },
    {
      base64: buffer.toString("base64"),
      red: target.r,
      green: target.g,
      blue: target.b,
      box: rect,
    },
  );
  return result as PixelSample | null;
}

function limitationOf(found: Probe, pixel: PixelSample | null): string | null {
  if (found.found === 0) {
    return "no rendered element matched; this state does not draw the text at this head";
  }
  if (!found.fullyVisible) {
    return `glyph is clipped or outside the visible viewport; pixel sample skipped without forcing hidden scroll${
      found.reveal?.reason === null || found.reveal?.reason === undefined
        ? ""
        : ` (${found.reveal.reason})`
    }`;
  }
  if (pixel === null) {
    return "screenshot crop too small to sample; ratio derived from computed colours";
  }
  return pixel.foreground === null
    ? "no pixel close to the computed fill; glyph may be hidden or fully blended"
    : null;
}

async function sampleFor(
  page: Page,
  found: Probe,
  foreground: Rgb | null,
): Promise<PixelSample | null> {
  if (found.rect === null || foreground === null) return null;
  const viewport = page.viewportSize() ?? { width: 1280, height: 900 };
  const { left, top, right, bottom } = found.rect;
  if (right <= 0 || bottom <= 0 || left >= viewport.width || top >= viewport.height) return null;
  // A single glyph run can be only a few CSS pixels wide at this zoom. Expand
  // around it so the crop always contains real backing pixels as well as ink;
  // otherwise the sample is empty and no actual pair can be measured.
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;
  const width = Math.max(right - left, 56);
  const height = Math.max(bottom - top, 28);
  return samplePixels(
    page,
    {
      left: centerX - width / 2,
      top: centerY - height / 2,
      right: centerX + width / 2,
      bottom: centerY + height / 2,
    },
    foreground,
  );
}

async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      }),
  );
}

// eslint-disable-next-line complexity -- independent DOM, hatch and pixel ratios for one pair
async function measureOne(
  page: Page,
  within: string,
  spec: ContrastSpec,
): Promise<ContrastMeasurement> {
  const found = await probe(page, within, spec);
  if (found.reveal?.scrolled === true) await nextFrame(page);
  const foreground = parseColor(found.foreground);
  const surface = parseColor(found.surface);
  const ink = parseColor(found.hatchStroke);
  const domRatio =
    foreground !== null && surface !== null ? contrastRatio(foreground, surface) : null;
  const hatchRatio =
    foreground !== null && ink !== null && surface !== null && found.hatchOpacity !== null
      ? contrastRatio(foreground, blend(ink, surface, found.hatchOpacity))
      : null;
  const pixel =
    found.fullyVisible && found.found > 0 ? await sampleFor(page, found, foreground) : null;
  const pixelRatio =
    pixel?.foreground != null ? contrastRatio(pixel.foreground, pixel.background) : null;
  const pixelRatioIsReal = pixelRatio !== null && pixel !== null && pixel.foregroundShare >= 0.002;
  const measuredRatio =
    spec.preferHatch === true && hatchRatio !== null
      ? hatchRatio
      : pixelRatioIsReal
        ? pixelRatio
        : (hatchRatio ?? domRatio);
  return {
    label: spec.label,
    selector: spec.selector,
    within,
    threshold: spec.threshold,
    found: found.found,
    foreground: found.foreground,
    surface: found.surface,
    hatchStroke: found.hatchStroke,
    hatchOpacity: found.hatchOpacity,
    domRatio,
    hatchRatio,
    pixel: pixel === null ? null : { ...pixel, ratio: pixelRatio },
    measuredRatio,
    passed: measuredRatio === null ? null : measuredRatio >= spec.threshold,
    limitation: limitationOf(found, pixel),
  };
}

export async function measureContrast(
  page: Page,
  within: string,
  specs: readonly ContrastSpec[] = DARK_TEXT_CONTRAST,
): Promise<ContrastMeasurement[]> {
  await ensureMeasurement(page);
  const results: ContrastMeasurement[] = [];
  let index = 0;
  for (const spec of specs) {
    index += 1;
    const key = `contrast:${String(index)}:${spec.label}`;
    const preserved = await withPreservedScroll(page, key, () => measureOne(page, within, spec));
    results.push(preserved.value);
  }
  return results;
}

/* ------------------------------------------------------------------------- *
 * Capture
 * ------------------------------------------------------------------------- */

export async function captureState(
  session: CaptureSession,
  input: CaptureInput,
): Promise<CaptureEntry> {
  const stateDir = path.join(session.dir, "png");
  const factsDir = path.join(session.dir, "facts");
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(factsDir, { recursive: true });
  const stem = `${session.viewport.label}-${session.theme}-${input.state}`;
  const pngPath = path.join(stateDir, `${stem}.png`);
  const factsPath = path.join(factsDir, `${stem}.json`);
  const within = input.contrastWithin ?? "";
  const scrollKey = `capture:${input.state}`;
  const captured = await withPreservedScroll(input.page, scrollKey, async () => {
    let contrast: ContrastMeasurement[] = [];
    let measurementError: string | null = null;
    try {
      contrast = await measureContrast(input.page, within);
    } catch (error) {
      measurementError = error instanceof Error ? error.message : String(error);
      await restoreScrollState(input.page, scrollKey);
    }
    await nextFrame(input.page);
    let beforeScreenshot = await verifyScrollState(input.page, scrollKey);
    if (!beforeScreenshot.matches || !beforeScreenshot.focusPreserved) {
      await restoreScrollState(input.page, scrollKey);
      await nextFrame(input.page);
      beforeScreenshot = await verifyScrollState(input.page, scrollKey);
    }
    const layout = await layoutFacts(input.page, input.dialog, within);
    const scrollOwnership = await collectScrollOutline(input.page, within);
    await input.page.screenshot({ path: pngPath, animations: "disabled" });
    const afterScreenshot = await verifyScrollState(input.page, scrollKey);
    return {
      contrast,
      measurementError,
      layout,
      scrollOwnership,
      beforeScreenshot,
      afterScreenshot,
    };
  });
  const { contrast, measurementError, layout, scrollOwnership, beforeScreenshot, afterScreenshot } =
    captured.value;
  const geometry = {
    ...layout,
    scrollOwnership,
    measurement: {
      initialScroll: captured.initial,
      restoration: captured.restoration,
      beforeScreenshot,
      afterScreenshot,
      measurementError,
    },
  };
  const facts = {
    state: input.state,
    label: input.label,
    theme: session.theme,
    viewport: session.viewport,
    baselineSha: session.baselineSha,
    oveCommit: session.oveCommit,
    electronVersion: session.electronVersion,
    chromiumVersion: session.chromiumVersion,
    platform: session.platform,
    buildId: session.buildId,
    method: input.method,
    selectedState: input.selectedState,
    capturedAt: new Date().toISOString(),
    geometry,
    contrast,
    facts: input.facts ?? {},
  };
  writeFileSync(factsPath, `${JSON.stringify(facts, null, 2)}\n`, "utf8");
  const entry: CaptureEntry = {
    state: input.state,
    label: input.label,
    theme: session.theme,
    viewport: session.viewport,
    method: input.method,
    selectedState: input.selectedState,
    png: path.relative(session.dir, pngPath),
    pngSha256: sha256File(pngPath),
    facts: path.relative(session.dir, factsPath),
    factsSha256: sha256File(factsPath),
    reference: referenceAssets(input.state),
    contrast,
    capturedAt: facts.capturedAt,
  };
  session.captures.push(entry);
  writeManifest(session);
  if (measurementError !== null) {
    throw new Error(`capture ${input.state} measurement failed: ${measurementError}`);
  }
  return entry;
}

export function writeManifest(session: CaptureSession): void {
  const manifest: SessionManifest = {
    schema: 1,
    theme: session.theme,
    viewport: session.viewport,
    baselineSha: session.baselineSha,
    oveCommit: session.oveCommit,
    electronVersion: session.electronVersion,
    chromiumVersion: session.chromiumVersion,
    platform: session.platform,
    buildId: session.buildId,
    startedAt: session.startedAt,
    captures: session.captures,
  };
  writeFileSync(
    path.join(session.dir, `manifest-${session.viewport.label}-${session.theme}.json`),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
}

/* ------------------------------------------------------------------------- *
 * Contact sheets
 * ------------------------------------------------------------------------- */

interface SheetCell {
  readonly dirLabel: string;
  readonly sha: string;
  readonly png: string | null;
  readonly label: string;
}

interface SheetSource {
  readonly label: string;
  readonly dir: string;
}

function sessionsIn(dir: string): readonly SessionManifest[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^manifest-.+\.json$/u.test(name))
    .map((name) => JSON.parse(readFileSync(path.join(dir, name), "utf8")) as SessionManifest);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

function sheetHtml(
  title: string,
  columns: readonly string[],
  rows: readonly { readonly state: string; readonly cells: readonly SheetCell[] }[],
): string {
  const body = rows
    .map(
      (row) =>
        `<section class="row"><h2>${escapeHtml(row.state)}</h2><div class="cells">${row.cells
          .map(
            (cell) =>
              `<figure><figcaption>${escapeHtml(cell.dirLabel)} · ${escapeHtml(
                cell.sha.slice(0, 12),
              )}</figcaption>${
                cell.png === null
                  ? `<div class="missing">AFTER capture pending integration</div>`
                  : `<img src="data:image/png;base64,${cell.png}" alt="${escapeHtml(
                      `${cell.dirLabel} ${row.state}`,
                    )}">`
              }<p>${escapeHtml(cell.label)}</p></figure>`,
          )
          .join("")}</div></section>`,
    )
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:16px;background:#161719;color:#eceef0;font:12px/1.35 system-ui,sans-serif}
    h1{font-size:16px;margin:0 0 12px}
    .row{margin:0 0 14px;padding:10px;border:1px solid #34373d;border-radius:6px;background:#1e1f22}
    h2{font-size:12px;margin:0 0 8px;color:#9aa3ad;font-weight:600}
    .cells{display:grid;grid-template-columns:repeat(${String(columns.length)},minmax(0,1fr));gap:10px}
    figure{margin:0;min-width:0}
    figcaption{font-weight:600;margin:0 0 4px;color:#d7dbe0}
    img{display:block;width:100%;height:auto;border:1px solid #3b3f46;background:#fff}
    .missing{display:flex;align-items:center;justify-content:center;min-height:150px;border:1px dashed #5b616a;color:#9aa3ad}
    p{margin:4px 0 0;color:#aeb5bd}
  </style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

/**
 * Build a small, portable before/after contact sheet per theme and viewport.
 *
 * Each cell is labeled with the directory role and the exact SHA, so a reviewer
 * can never confuse a BEFORE baseline image with an AFTER integrated image. A
 * missing AFTER directory leaves an explicit placeholder instead of repeating
 * the BEFORE image.
 */
/**
 * Playwright's bundled browser revision can lag the shared cache on a CI host.
 * Prefer the newest installed full Chromium when the exact revision is absent,
 * and fall back to Playwright's own resolution otherwise.
 */
function installedChromium(): string | undefined {
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(os.homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return undefined;
  for (const name of readdirSync(cache)
    .filter((entry) => /^chromium-\d+$/u.test(entry))
    .sort()
    .reverse()) {
    const candidate = path.join(cache, name, "chrome-linux64", "chrome");
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

export async function buildContactSheets(options: {
  readonly before: SheetSource | null;
  readonly after: SheetSource | null;
  readonly outDir: string;
  readonly title: string;
}): Promise<readonly string[]> {
  const sources = [options.before, options.after].filter(
    (source): source is SheetSource => source !== null,
  );
  if (sources.length === 0) return [];
  mkdirSync(options.outDir, { recursive: true });
  const byGroup = new Map<
    string,
    { theme: string; viewport: string; rows: Map<string, SheetCell[]> }
  >();
  for (const source of sources) {
    for (const session of sessionsIn(source.dir)) {
      const groupKey = `${session.viewport.label}|${session.theme}`;
      const group = byGroup.get(groupKey) ?? {
        theme: session.theme,
        viewport: session.viewport.label,
        rows: new Map<string, SheetCell[]>(),
      };
      for (const capture of session.captures) {
        const rows = group.rows.get(capture.state) ?? [];
        rows.push({
          dirLabel: source.label,
          sha: session.baselineSha,
          png: existsSync(path.join(source.dir, capture.png))
            ? readFileSync(path.join(source.dir, capture.png)).toString("base64")
            : null,
          label: capture.label,
        });
        group.rows.set(capture.state, rows);
      }
      byGroup.set(groupKey, group);
    }
  }
  const executablePath = installedChromium();
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
    ...(executablePath === undefined ? {} : { executablePath }),
  });
  const written: string[] = [];
  try {
    for (const group of [...byGroup.values()].sort((left, right) =>
      `${left.viewport}-${left.theme}`.localeCompare(`${right.viewport}-${right.theme}`),
    )) {
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      // Always show the two roles so a BEFORE-only run visibly states that the
      // AFTER half is pending integration, rather than looking like a one-sided
      // acceptance sheet.
      const columns = ["BEFORE", "AFTER"];
      const rows = [...group.rows.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([state, cells]) => ({
          state,
          cells: columns.map(
            (column) =>
              cells.find((cell) => cell.dirLabel === column) ?? {
                dirLabel: column,
                sha: "",
                png: null,
                label: column === "AFTER" ? "capture pending integration" : "not captured",
              },
          ),
        }));
      await page.setContent(
        sheetHtml(`${options.title} · ${group.viewport} · ${group.theme}`, columns, rows),
        { waitUntil: "load" },
      );
      const target = path.join(options.outDir, `contact-${group.viewport}-${group.theme}.jpg`);
      // Reason: a contact sheet is a review index, not evidence. JPEG keeps the
      // six sheets small enough to publish beside the PR; the full-resolution
      // PNGs stay in the local evidence directory.
      await page.screenshot({ path: target, fullPage: true, type: "jpeg", quality: 82 });
      written.push(target);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return written;
}
