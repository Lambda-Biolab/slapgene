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
 * Track A2: every non-visualisation React surface in both themes.
 *
 * The suite drives the production renderer, opens each surface the way a user
 * does (menu, view tab, row selection, hover) and audits the painted result:
 * no opaque light fill may survive on a dark surface, and every visible text
 * run must keep 4.5:1 against the surface behind it. The theme is switched
 * through the frozen contract (`data-theme` + `bp3-dark` on `<html>`, and the
 * matching `nativeTheme` source in main), so the audit exercises the same CSS
 * the runtime applies.
 *
 * Every visited surface is captured in both themes under
 * `.opencode/work/dark-mode/evidence/components/`. Visualisation surfaces
 * (OVE, gel, chromatogram, graphs, contig, align-two, ORF, RNA fold, binding
 * preview, maps, previews) belong to Track B2: this suite never audits or
 * captures them.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "dark-mode-components-e2e";
const EVIDENCE_DIR = path.resolve(APP_ROOT, "../../.opencode/work/dark-mode/evidence/components");
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const MULTI_RECORD_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/multi_record.embl",
);
const WINDOW = { width: 1600, height: 1000 };

/**
 * Sub-trees owned by another track, data-driven scientific colours, native
 * controls the DOM cannot restyle, and one deliberate warning-coloured status
 * dot. An audit never looks inside them.
 */
const EXCLUSIONS = [
  ".ove-surface",
  ".gel-view",
  ".gel-lane-preview",
  ".multifile-map",
  ".static-map-preview",
  ".assembly-preview",
  ".history-graph",
  ".chromatogram-plot",
  ".chromatogram-window",
  ".contig-track",
  ".align-two-block",
  ".rna-fold-figure",
  ".primer-binding-preview",
  ".visually-hidden",
  ".og-tab__dirty",
  "select",
  "option",
  "input[type=color]",
  ".color-swatch",
  ".data-table__colour",
  ".enzyme-site-highlight__swatch",
  ".about-dialog__sha",
];

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly document: string;
  readonly multiRecord: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-components-theme-"));
  const userDataDir = path.join(root, "user-data");
  mkdirSync(userDataDir, { recursive: true });
  const document = path.join(root, "components_theme.dna");
  copyFileSync(DNA_FIXTURE, document);
  const multiRecord = path.join(root, "components_multi.embl");
  copyFileSync(MULTI_RECORD_FIXTURE, multiRecord);
  return { root, userDataDir, document, multiRecord };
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
  currentApp = app;
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
  }, WINDOW);
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

/**
 * The Electron app under test; `applyTheme` mirrors both halves of the
 * contract, because the main process sets `nativeTheme` from the same
 * preference and native chrome reads it rather than the CSS attribute.
 */
let currentApp: ElectronApplication | null = null;

/** The frozen DOM contract: both attributes, one synchronous update. */
async function applyTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await currentApp?.evaluate(({ nativeTheme }, next) => {
    nativeTheme.themeSource = next;
  }, theme);
  await page.evaluate((next) => {
    const root = document.documentElement;
    root.setAttribute("data-theme", next);
    root.classList.toggle("bp3-dark", next === "dark");
  }, theme);
  await expect
    .poll(() =>
      page.evaluate(() => ({
        attribute: document.documentElement.getAttribute("data-theme"),
        darkClass: document.documentElement.classList.contains("bp3-dark"),
      })),
    )
    .toEqual({ attribute: theme, darkClass: theme === "dark" });
}

async function setNextOpenPath(app: ElectronApplication, target: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, target);
}

async function openDocument(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function chooseMenuItem(
  page: Page,
  menu: string,
  item: string,
  submenuItem?: string,
): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry = page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item, exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  if (submenuItem !== undefined) {
    await page
      .getByRole("menu", { name: item })
      .getByRole("menuitem", { name: submenuItem, exact: true })
      .click();
  }
}

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function parseColour(value: string): Rgb | null {
  const rgba =
    /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/u.exec(value);
  if (rgba !== null) {
    const [, r, g, b, alpha, percent] = rgba;
    return {
      r: Number(r),
      g: Number(g),
      b: Number(b),
      a: alpha === undefined ? 1 : percent === "%" ? Number(alpha) / 100 : Number(alpha),
    };
  }
  const hex = /^#([0-9a-f]{6})$/iu.exec(value);
  if (hex !== null) {
    const digits = hex[1] ?? "";
    return {
      r: Number.parseInt(digits.slice(0, 2), 16),
      g: Number.parseInt(digits.slice(2, 4), 16),
      b: Number.parseInt(digits.slice(4, 6), 16),
      a: 1,
    };
  }
  return null;
}

function relativeLuminance(colour: Rgb): number {
  const channel = (value: number): number => {
    const normalised = value / 255;
    return normalised <= 0.04045 ? normalised / 12.92 : ((normalised + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const lighter = Math.max(relativeLuminance(a), relativeLuminance(b));
  const darker = Math.min(relativeLuminance(a), relativeLuminance(b));
  return (lighter + 0.05) / (darker + 0.05);
}

function styleIn(page: Page, selector: string, property: string): Promise<string> {
  return page.evaluate(
    ({ target, name }) => {
      const element = document.querySelector(target);
      if (element === null) throw new Error(`element not found: ${target}`);
      return getComputedStyle(element).getPropertyValue(name);
    },
    { target: selector, name: property },
  );
}

interface Finding {
  readonly kind: "light-fill" | "text-contrast";
  readonly selector: string;
  readonly detail: string;
}

/**
 * Audits the painted result of one surface: opaque light backgrounds inside a
 * dark surface and unreadable text runs. Runs in the page because computed
 * style and layout are the only truthful source.
 */
async function audit(
  page: Page,
  rootSelector: string,
  exclusions: readonly string[] = EXCLUSIONS,
): Promise<readonly Finding[]> {
  return page.evaluate(
    ({ selector, excluded }) => {
      interface PageRgb {
        r: number;
        g: number;
        b: number;
        a: number;
      }
      const parse = (value: string): PageRgb | null => {
        const rgba =
          /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/u.exec(
            value,
          );
        if (rgba !== null) {
          const [, r, g, b, alpha, percent] = rgba;
          return {
            r: Number(r),
            g: Number(g),
            b: Number(b),
            a: alpha === undefined ? 1 : percent === "%" ? Number(alpha) / 100 : Number(alpha),
          };
        }
        const hex = /^#([0-9a-f]{6})$/iu.exec(value);
        if (hex !== null) {
          const digits = hex[1] ?? "";
          return {
            r: Number.parseInt(digits.slice(0, 2), 16),
            g: Number.parseInt(digits.slice(2, 4), 16),
            b: Number.parseInt(digits.slice(4, 6), 16),
            a: 1,
          };
        }
        return null;
      };
      const channel = (value: number): number => {
        const normalised = value / 255;
        return normalised <= 0.04045 ? normalised / 12.92 : ((normalised + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (colour: PageRgb): number =>
        0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
      const ratio = (a: PageRgb, b: PageRgb): number => {
        const lighter = Math.max(luminance(a), luminance(b));
        const darker = Math.min(luminance(a), luminance(b));
        return (lighter + 0.05) / (darker + 0.05);
      };
      const over = (front: PageRgb, behind: PageRgb): PageRgb => ({
        r: front.r * front.a + behind.r * (1 - front.a),
        g: front.g * front.a + behind.g * (1 - front.a),
        b: front.b * front.a + behind.b * (1 - front.a),
        a: 1,
      });
      const describe = (element: Element): string => {
        const parts: string[] = [element.tagName.toLowerCase()];
        if (element.id !== "") parts.push(`#${element.id}`);
        const classes = Array.from(element.classList).slice(0, 4);
        if (classes.length > 0) parts.push(`.${classes.join(".")}`);
        const testId = element.getAttribute("data-testid");
        if (testId !== null) parts.push(`[data-testid=${testId}]`);
        const text = (element.textContent ?? "").trim().slice(0, 40);
        if (text !== "") parts.push(`"${text}"`);
        return parts.join("");
      };
      const root = document.querySelector(selector);
      if (root === null) {
        throw new Error(`surface root not found: ${selector}`);
      }
      interface FindingRow {
        kind: "light-fill" | "text-contrast";
        selector: string;
        detail: string;
      }
      const findings: FindingRow[] = [];

      const isExcluded = (element: Element): boolean =>
        excluded.some((candidate) => element.closest(candidate) !== null);
      const isRendered = (element: Element): boolean => {
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") return false;
        if (Number(style.opacity) === 0) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      /**
       * Caret and selection markers are painted as high-luminance fills on
       * purpose: the dark caret token is `#7cc2ff`, so a "light fill" there is
       * the intended indicator, not an unthemed surface. OVE renders them as
       * `.veCaret` / `.veSelectionLayer*` groups whose class names survive
       * downstream, so they are exempt by marker, not by selector path.
       */
      const isMarker = (element: Element): boolean =>
        element.closest('[class*="Caret"], [class*="caret"], [class*="SelectionLayer"]') !== null;
      const isInert = (element: Element): boolean =>
        element.closest(
          '[disabled], [aria-disabled="true"], fieldset:disabled, .visually-hidden',
        ) !== null;

      /** Composite every background from the canvas down to this element. */
      const effectiveBackground = (element: Element): PageRgb => {
        const chain: PageRgb[] = [];
        let current: Element | null = element;
        while (current !== null) {
          const colour = parse(getComputedStyle(current).backgroundColor);
          if (colour !== null && colour.a > 0) {
            chain.push(colour);
            if (colour.a >= 0.999) break;
          }
          current = current.parentElement;
        }
        let result: PageRgb = { r: 255, g: 255, b: 255, a: 1 };
        for (const colour of chain.reverse()) result = over(colour, result);
        return result;
      };

      /** An opaque light fill is an unthemed surface unless it is exempt. */
      const lightFillFinding = (
        element: Element,
        style: CSSStyleDeclaration,
        selector: string,
      ): FindingRow | null => {
        const background = parse(style.backgroundColor);
        if (background === null || background.a < 0.999 || luminance(background) <= 0.5) {
          return null;
        }
        if (element.getAttribute("data-allow-light-fill") !== null || isMarker(element)) {
          return null;
        }
        return { kind: "light-fill", selector, detail: style.backgroundColor };
      };

      /** A text run below the 4.5:1 ratio is a contrast finding. */
      const contrastFinding = (
        element: Element,
        style: CSSStyleDeclaration,
        selector: string,
      ): FindingRow | null => {
        if (isInert(element)) return null;
        const hasOwnText = Array.from(element.childNodes).some(
          (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
        );
        if (!hasOwnText) return null;
        const foreground = parse(style.color);
        if (foreground === null) return null;
        const behind = effectiveBackground(element);
        const resolved = foreground.a >= 0.999 ? foreground : over(foreground, behind);
        const measured = ratio(resolved, behind);
        if (measured >= 4.5) return null;
        return {
          kind: "text-contrast",
          selector,
          detail: `${measured.toFixed(2)}:1 ${style.color} on rgb(${Math.round(behind.r)} ${Math.round(
            behind.g,
          )} ${Math.round(behind.b)}) ${style.fontSize}/${style.fontWeight}`,
        };
      };

      for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
        if (isExcluded(element) || !isRendered(element)) continue;
        const style = getComputedStyle(element);
        const path = describe(element);
        const lightFill = lightFillFinding(element, style, path);
        if (lightFill !== null) findings.push(lightFill);
        const contrast = contrastFinding(element, style, path);
        if (contrast !== null) findings.push(contrast);
      }
      return findings;
    },
    { selector: rootSelector, excluded: [...exclusions] },
  );
}

async function capture(_page: Page, target: Locator, name: string): Promise<void> {
  await target.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`) });
}

interface Visited {
  readonly surface: string;
  readonly findings: readonly Finding[];
}

const visited: Visited[] = [];

function format(findings: readonly Finding[]): string {
  return findings
    .map((finding) => `  ${finding.kind}: ${finding.selector} (${finding.detail})`)
    .join("\n");
}

/**
 * Captures one surface in both themes and audits the dark one. `open` opens the
 * surface, `selector` is its root, `close` returns to the shell and `refresh`
 * re-asserts a transient state (a hover popover) before each measurement.
 */
async function visit(
  page: Page,
  options: {
    readonly name: string;
    readonly selector: string;
    readonly open: () => Promise<void>;
    readonly close: () => Promise<void>;
    readonly refresh?: () => Promise<void>;
  },
): Promise<void> {
  await options.open();
  const target = page.locator(options.selector).first();
  await expect(target).toBeVisible();
  await applyTheme(page, "light");
  await options.refresh?.();
  await capture(page, target, `${options.name}-light`);
  await applyTheme(page, "dark");
  await options.refresh?.();
  const findings = await audit(page, options.selector);
  await options.refresh?.();
  await capture(page, target, `${options.name}-dark`);
  visited.push({ surface: options.name, findings });
  if (findings.length > 0) {
    console.log(`# ${options.name}\n${format(findings)}`);
  }
  await applyTheme(page, "light");
  await options.close();
}

const DIALOG = '[role="dialog"]';

/** Closes the topmost dialog with Escape, then a Cancel/Close button. */
async function closeDialog(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  if ((await page.locator(DIALOG).count()) === 0) return;
  const dismiss = page
    .locator(DIALOG)
    .last()
    .getByRole("button", { name: /^(Cancel|Close|Dismiss)$/u })
    .first();
  if ((await dismiss.count()) > 0) await dismiss.click();
  await expect(page.locator(DIALOG)).toHaveCount(0);
}

interface DialogVisit {
  readonly name: string;
  readonly open: () => Promise<void>;
  /** Root to capture; the modal by default, the alertdialog for a nested prompt. */
  readonly selector: string;
}

/** A dialog whose root carries a test id. */
function testIdDialog(
  page: Page,
  name: string,
  testId: string,
  open: () => Promise<void>,
  selector: string = DIALOG,
): DialogVisit {
  return {
    name,
    open: async () => {
      await open();
      await expect(page.getByTestId(testId)).toBeVisible();
    },
    selector,
  };
}

/** A dialog identified by its `role="dialog"` root alone. */
function plainDialog(page: Page, name: string, open: () => Promise<void>): DialogVisit {
  return {
    name,
    open: async () => {
      await open();
      await expect(page.locator(DIALOG)).toBeVisible();
    },
    selector: DIALOG,
  };
}

test.beforeAll(() => {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
});

test("the dark-theme audit detects a light fill and an unreadable run", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await applyTheme(page, "dark");
    // A deliberate defect inside an audited surface, built from the same
    // primitives a component would use. It proves the audit can fail, so a
    // green sweep means the surfaces are clean rather than the check asleep.
    await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.id = "audit-probe";
      probe.style.cssText =
        "position: absolute; inset: 0 auto auto 0; width: 20px; height: 20px; background: #ffffff;";
      const text = document.createElement("p");
      text.style.cssText = "margin: 0; color: #d0d0d0; font-size: 13px;";
      text.textContent = "unreadable";
      probe.append(text);
      document.body.append(probe);
    });
    const findings = await audit(page, "#audit-probe");
    expect(findings.map((finding) => finding.kind).sort()).toEqual(["light-fill", "text-contrast"]);
    await page.evaluate(() => {
      document.querySelector("#audit-probe")?.remove();
    });
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("every component surface paints a readable dark theme", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await applyTheme(page, "light");

    // ---- shell chrome, empty workspace --------------------------------
    await visit(page, {
      name: "shell-empty",
      selector: ".shell",
      open: async () => undefined,
      close: async () => undefined,
    });

    // ---- shell chrome with a document --------------------------------
    await openDocument(page, app, workspace.document, 1);

    await visit(page, {
      name: "shell-document",
      selector: ".shell",
      open: async () => undefined,
      close: async () => undefined,
    });

    // ---- an open menu dropdown ---------------------------------------
    await visit(page, {
      name: "menu-dropdown",
      selector: '[role="menu"][aria-label="Edit menu"]',
      open: async () => {
        await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
        await expect(page.getByRole("menu", { name: "Edit menu" })).toBeVisible();
      },
      close: async () => {
        await page.keyboard.press("Escape");
      },
    });

    // ---- a submenu flyout (nested menu surface) -----------------------
    await visit(page, {
      name: "menu-submenu",
      selector: '[role="menu"][aria-label="Gibson Assembly®"]',
      open: async () => {
        await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
        await page
          .getByRole("menu", { name: "Actions menu" })
          .getByRole("menuitem", { name: "Gibson Assembly®", exact: true })
          .hover();
        await expect(page.getByRole("menu", { name: "Gibson Assembly®" })).toBeVisible();
      },
      close: async () => {
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
      },
    });

    // ---- document tab preview (hover popover) ------------------------
    await visit(page, {
      name: "document-tab-preview",
      selector: ".document-tabs__preview",
      open: async () => {
        await page.getByTestId("document-tab").hover();
        await expect(page.locator(".document-tabs__preview")).toBeVisible();
      },
      refresh: async () => {
        await page.getByTestId("document-tab").hover();
        await expect(page.locator(".document-tabs__preview")).toBeVisible();
      },
      close: async () => {
        await page.mouse.move(600, 500);
        await expect(page.locator(".document-tabs__preview")).toHaveCount(0);
      },
    });

    // ---- Display menu (viewer controls popover) ----------------------
    await visit(page, {
      name: "display-menu",
      selector: '[data-testid="display-menu"]',
      open: async () => {
        await page.getByTestId("display-menu-button").click();
        await expect(page.getByTestId("display-menu")).toBeVisible();
      },
      close: async () => {
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("display-menu")).toHaveCount(0);
      },
    });

    // ---- document views with real tables -----------------------------
    for (const view of ["Enzymes", "Features", "Primers", "History"]) {
      await visit(page, {
        name: `view-${view.toLowerCase()}`,
        selector: ".document-area",
        open: async () => openView(page, view),
        close: async () => undefined,
      });
    }

    // ---- Info panel: the collapsed System disclosure -----------------
    await visit(page, {
      name: "info-panel-system",
      selector: ".info-panel",
      open: async () => {
        await page.getByTestId("info-system").locator("summary").click();
        await expect(page.getByTestId("shell-build-id")).toBeVisible();
      },
      close: async () => {
        await page.getByTestId("info-system").locator("summary").click();
      },
    });

    await chooseMenuItem(page, "Edit", "Select All");
    await visit(page, {
      name: "info-panel-selection",
      selector: ".info-panel",
      open: async () => {
        await expect(page.getByTestId("info-selection-list")).toBeVisible();
      },
      close: async () => undefined,
    });

    // ---- a selected feature row (zebra + selection) ------------------
    await openView(page, "Features");
    const featureRow = page.getByTestId("features-table-row").first();
    await featureRow.click();
    await expect(featureRow).toHaveAttribute("aria-selected", "true");

    await visit(page, {
      name: "features-selected",
      selector: ".document-area",
      open: async () => undefined,
      close: async () => undefined,
    });

    // ---- feature-scoped dialogs (a feature row is selected) ----------
    const featureDialogs: readonly DialogVisit[] = [
      testIdDialog(page, "dialog-edit-feature", "feature-edit-dialog", () =>
        chooseMenuItem(page, "Features", "Edit Feature…"),
      ),
      testIdDialog(page, "dialog-feature-color", "feature-color-dialog", () =>
        chooseMenuItem(page, "Features", "Feature Color…"),
      ),
      testIdDialog(page, "dialog-remove-feature", "feature-remove-dialog", () =>
        chooseMenuItem(page, "Features", "Remove Feature"),
      ),
      testIdDialog(page, "dialog-feature-export", "feature-export-dialog", () =>
        chooseMenuItem(page, "Features", "Export Feature Data…"),
      ),
      testIdDialog(page, "dialog-add-translation", "translation-edit-dialog", () =>
        chooseMenuItem(page, "Features", "Add Translation…"),
      ),
    ];
    for (const entry of featureDialogs) {
      await visit(page, {
        name: entry.name,
        selector: DIALOG,
        open: entry.open,
        close: async () => closeDialog(page),
      });
    }

    // ---- a selected primer row and its dialogs ----------------------
    await openView(page, "Primers");
    const primerRow = page.getByTestId("primers-table-row").first();
    await primerRow.click();
    await expect(primerRow).toHaveAttribute("aria-selected", "true");

    const primerDialogs: readonly DialogVisit[] = [
      testIdDialog(page, "dialog-edit-primer", "primer-edit-dialog", () =>
        chooseMenuItem(page, "Primers", "Edit Primer…"),
      ),
      testIdDialog(page, "dialog-primer-color", "primer-color-dialog", () =>
        chooseMenuItem(page, "Primers", "Primer Color…"),
      ),
      testIdDialog(page, "dialog-remove-primer", "primer-remove-dialog", () =>
        chooseMenuItem(page, "Primers", "Remove Primer"),
      ),
      // Add Primer now opens the editor immediately; the strand question is an
      // alertdialog inside it, captured from the same editor visit rather than
      // as a separate dialog that opens first. The editor capture cancels the
      // prompt so the form itself is audited.
      plainDialog(page, "dialog-add-primer", async () => {
        await chooseMenuItem(page, "Primers", "Add Primer…");
        await expect(page.getByTestId("primer-edit-dialog")).toBeVisible();
        await page.getByTestId("primer-from-selection-cancel").click();
        await expect(page.getByTestId("primer-from-selection-dialog")).toHaveCount(0);
      }),
      testIdDialog(
        page,
        "dialog-add-primer-prompt",
        "primer-from-selection-dialog",
        () => chooseMenuItem(page, "Primers", "Add Primer…"),
        '[role="alertdialog"]',
      ),
    ];
    for (const entry of primerDialogs) {
      await visit(page, {
        name: entry.name,
        selector: entry.selector,
        open: entry.open,
        close: async () => closeDialog(page),
      });
    }

    // ---- dialogs reachable from the menus ---------------------------
    const dialogs: readonly DialogVisit[] = [
      testIdDialog(page, "dialog-new-document", "new-document-dialog", () =>
        chooseMenuItem(page, "File", "New DNA or RNA File…"),
      ),
      testIdDialog(page, "dialog-preferences", "preferences-dialog", () =>
        chooseMenuItem(page, "Edit", "Preferences…"),
      ),
      testIdDialog(page, "dialog-digest", "digest-dialog", () =>
        chooseMenuItem(page, "Actions", "Digest into Fragments…"),
      ),
      testIdDialog(page, "dialog-pcr", "pcr-dialog", () => chooseMenuItem(page, "Actions", "PCR…")),
      testIdDialog(page, "dialog-mutagenesis", "mutagenesis-dialog", () =>
        chooseMenuItem(page, "Actions", "Mutagenesis…"),
      ),
      testIdDialog(page, "dialog-delete-fragment", "cloning-dialog", () =>
        chooseMenuItem(page, "Actions", "Delete Restriction Fragment…"),
      ),
      testIdDialog(page, "dialog-insert-fragment", "cloning-dialog", () =>
        chooseMenuItem(page, "Actions", "Insert Fragment…"),
      ),
      testIdDialog(page, "dialog-in-fusion", "assembly-dialog", () =>
        chooseMenuItem(page, "Actions", "In-Fusion Cloning", "Insert Fragment…"),
      ),
      testIdDialog(page, "dialog-dna-ends", "dna-ends-dialog", () =>
        chooseMenuItem(page, "Edit", "Edit DNA Ends…"),
      ),
      testIdDialog(page, "dialog-topology", "set-topology-dialog", () =>
        chooseMenuItem(page, "Edit", "Set Topology…"),
      ),
      testIdDialog(page, "dialog-enzyme-picker", "enzyme-picker-dialog", () =>
        chooseMenuItem(page, "Enzymes", "Choose Enzymes…"),
      ),
      testIdDialog(page, "dialog-enzyme-sets", "enzyme-sets-dialog", () =>
        chooseMenuItem(page, "Enzymes", "Manage Enzyme Sets…"),
      ),
      testIdDialog(page, "dialog-primer-database", "primer-database", () =>
        chooseMenuItem(page, "Primers", "Primer Database…"),
      ),
      testIdDialog(page, "dialog-primer-design", "primer-design-dialog", () =>
        chooseMenuItem(page, "Tools", "Design PCR Primers…"),
      ),
      testIdDialog(page, "dialog-dna-calculations", "dna-calculations-dialog", () =>
        chooseMenuItem(page, "Tools", "Show DNA Calculations…"),
      ),
      testIdDialog(page, "dialog-codon-usage", "codon-usage-dialog", () =>
        chooseMenuItem(page, "Tools", "Codon Usage…"),
      ),
      testIdDialog(page, "dialog-codon-optimisation", "codon-optimisation-dialog", () =>
        chooseMenuItem(page, "Tools", "Optimise Codons…"),
      ),
      testIdDialog(page, "dialog-silent-site", "silent-site-dialog", () =>
        chooseMenuItem(page, "Tools", "Silent Site Editing…"),
      ),
      testIdDialog(page, "dialog-reverse-translate", "reverse-translate-dialog", () =>
        chooseMenuItem(page, "Tools", "Reverse Translate…"),
      ),
      testIdDialog(page, "dialog-crispr", "crispr-dialog", () =>
        chooseMenuItem(page, "Tools", "CRISPR Guide Design…"),
      ),
      testIdDialog(page, "dialog-gel-create", "gel-create-dialog", () =>
        chooseMenuItem(page, "Tools", "Simulate Agarose Gel…"),
      ),
      plainDialog(page, "dialog-batch", () =>
        chooseMenuItem(page, "File", "Batch Convert File Format…"),
      ),
      testIdDialog(page, "dialog-about", "about-dialog", () =>
        chooseMenuItem(page, "Help", "About SlapGene"),
      ),
    ];

    for (const entry of dialogs) {
      await visit(page, {
        name: entry.name,
        selector: DIALOG,
        open: entry.open,
        close: async () => closeDialog(page),
      });
    }

    // ---- assembly wizard steps (same dialog, three panels) -----------
    // Reason: the Fragments tab is singular ("Fragment") when the wizard was
    // opened from the vector entry and plural from "Insert Multiple Fragments",
    // so the step is matched by a tolerant pattern rather than one label.
    for (const step of ["Fragment", "Product"] as const) {
      await visit(page, {
        name: `dialog-in-fusion-${step.toLowerCase()}`,
        selector: DIALOG,
        open: async () => {
          await chooseMenuItem(page, "Actions", "In-Fusion Cloning", "Insert Fragment…");
          await page
            .getByRole("tablist", { name: "Assembly steps" })
            .getByRole("tab", { name: step === "Fragment" ? /^Fragments?$/u : step, exact: false })
            .click();
          await expect(page.locator(DIALOG)).toBeVisible();
        },
        close: async () => closeDialog(page),
      });
    }

    // ---- export dialog (submenu path) --------------------------------
    await visit(page, {
      name: "dialog-export",
      selector: DIALOG,
      open: async () => {
        await chooseMenuItem(page, "File", "Export ▸ Selected DNA…");
        await expect(page.locator(DIALOG)).toBeVisible();
      },
      close: async () => closeDialog(page),
    });

    // ---- new file from selection (needs a selection) -----------------
    await chooseMenuItem(page, "Edit", "Select All");
    await visit(page, {
      name: "dialog-new-from-selection",
      selector: DIALOG,
      open: async () => {
        await chooseMenuItem(page, "File", "New File from Selection…");
        await expect(page.locator(DIALOG)).toBeVisible();
      },
      close: async () => closeDialog(page),
    });

    // ---- record chooser (a multi-record file) ------------------------
    // The chooser owns the open: nothing is written to a tab until a record is
    // ticked, so this is a dialog surface, not a second document.
    await setNextOpenPath(app, workspace.multiRecord);
    await page.getByRole("button", { name: "Open File" }).click();
    await visit(page, {
      name: "dialog-record-chooser",
      selector: DIALOG,
      open: async () => {
        await expect(page.getByTestId("record-chooser")).toBeVisible();
      },
      close: async () => closeDialog(page),
    });

    // ---- a gel document (the refusal and combobox surfaces need one) --
    await chooseMenuItem(page, "Tools", "Simulate Agarose Gel…");
    const gelDialog = page.getByTestId("gel-create-dialog");
    await expect(gelDialog).toBeVisible();
    await gelDialog.getByTestId("gel-create-choose").click();
    await gelDialog.getByTestId("gel-create-choose-open").click();
    await gelDialog.getByTestId("gel-create-open-document").first().click();
    await gelDialog.getByTestId("gel-create-submit").click();
    await expect(gelDialog).toHaveCount(0);
    await expect(page.getByTestId("gel-view")).toBeVisible();

    // ---- search-select popover (combobox list surface) ---------------
    await visit(page, {
      name: "search-select-popover",
      selector: ".search-select__popover",
      open: async () => {
        await page.getByTestId("gel-ladder").click();
        await expect(page.locator(".search-select__popover").first()).toBeVisible();
      },
      close: async () => {
        await page.keyboard.press("Escape");
      },
    });

    // ---- annotation gesture refusal (a molecule command on a gel tab) --
    // Move focus off the lane control first: a shortcut pressed while a lane
    // row owns focus stays with the row, which is not what a user's global
    // command does.
    await page.locator(".status-bar").click();
    await page.keyboard.press("Control+t");
    await visit(page, {
      name: "dialog-annotation-refusal",
      selector: '[data-testid="annotation-gesture-refusal"]',
      open: async () => {
        await expect(page.getByTestId("annotation-gesture-refusal")).toBeVisible();
      },
      close: async () => {
        await page.getByTestId("annotation-gesture-refusal-dismiss").click();
        await expect(page.getByTestId("annotation-gesture-refusal")).toHaveCount(0);
      },
    });

    // ---- state variants of the same surfaces -------------------------
    // Preferences: every section paints its own rows and controls.
    for (const section of ["general", "enzymes"] as const) {
      await visit(page, {
        name: `dialog-preferences-${section}`,
        selector: DIALOG,
        open: async () => {
          await chooseMenuItem(page, "Edit", "Preferences…");
          await page.getByTestId(`preference-section-${section}`).click();
          await expect(page.getByTestId("preferences-dialog")).toBeVisible();
        },
        close: async () => closeDialog(page),
      });
    }

    // About: the licence and attribution tabs carry tables and verdict chips.
    for (const tab of ["Third-party licences", "Data and attribution"] as const) {
      await visit(page, {
        name: `dialog-about-${tab.split(" ")[0]?.toLowerCase() ?? "tab"}`,
        selector: DIALOG,
        open: async () => {
          await chooseMenuItem(page, "Help", "About SlapGene");
          await page
            .getByTestId("about-dialog")
            .getByRole("tab", { name: tab, exact: true })
            .click();
          await expect(page.getByTestId("about-dialog")).toBeVisible();
        },
        close: async () => closeDialog(page),
      });
    }

    // Find: the inline bar and its match counter, in both themes.
    await visit(page, {
      name: "find-bar-results",
      selector: '[data-testid="find-bar"]',
      open: async () => {
        await page.getByTestId("document-tab").first().click();
        await chooseMenuItem(page, "Edit", "Find…");
        await page.getByTestId("find-input").fill("gene");
        await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
      },
      close: async () => {
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("find-bar")).toHaveCount(0);
      },
    });

    console.log("VISITED", JSON.stringify(visited.map((entry) => entry.surface)));

    const failures = visited.filter((entry) => entry.findings.length > 0);
    const report = failures
      .map((entry) => `# ${entry.surface}\n${format(entry.findings)}`)
      .join("\n");
    expect(report, `dark-theme component audit:\n${report}`).toBe("");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("native scrollbars follow the dark theme", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await applyTheme(page, "light");
    // Light keeps the platform scrollbar: the palette's own scrollbar is
    // already the light one, and the contract keeps light values unchanged.
    expect(await styleIn(page, "html", "scrollbar-color")).toBe("auto");

    await applyTheme(page, "dark");
    const scrollbar = await styleIn(page, "html", "scrollbar-color");
    const thumb = parseColour(scrollbar.split(" ").slice(0, 3).join(" "));
    const track = parseColour(scrollbar.split(" ").slice(3).join(" "));
    expect(thumb, scrollbar).not.toBeNull();
    expect(track, scrollbar).not.toBeNull();
    if (thumb === null || track === null) return;
    // Chromium paints native scrollbars from the OS theme, so a pale thumb used
    // to survive on the dark modal. The rule restates both in theme tokens.
    expect(relativeLuminance(thumb)).toBeLessThan(0.25);
    expect(relativeLuminance(track)).toBeLessThan(0.1);
    expect(contrastRatio(thumb, track)).toBeGreaterThanOrEqual(3);

    // The value is inherited by every nested scroll container.
    await openDocument(page, app, workspace.document, 1);
    await chooseMenuItem(page, "Enzymes", "Choose Enzymes…");
    const dialog = page.getByTestId("enzyme-picker-dialog");
    expect(await styleIn(page, '[data-testid="enzyme-picker-dialog"]', "scrollbar-color")).toBe(
      scrollbar,
    );
    await expect(dialog).toBeVisible();
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the Background Color preference states who owns the background", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await chooseMenuItem(page, "Edit", "Preferences…");
    const dialog = page.getByTestId("preferences-dialog");
    await dialog.getByTestId("preference-section-display").click();
    const row = dialog
      .getByTestId("preference-unavailable")
      .filter({ hasText: "Background Color" });
    await expect(row).toBeVisible();
    // The row still refuses a custom colour, and it no longer claims the OVE
    // slice owns the background: the application theme does, and it is theme
    // aware in both palettes.
    await expect(row).toContainText("application theme");
    await expect(row).not.toContainText("R4a OVE rendering");
    await expect(row).not.toContainText("pinned OVE surface owns");
    // The preference really is still unavailable, not silently enabled.
    await expect(row.getByRole("checkbox")).toHaveCount(0);
    await expect(row.getByRole("radio")).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

interface Measured {
  readonly color: string;
  readonly background: string;
  readonly outline: string;
  readonly outlineWidth: string;
  readonly outlineStyle: string;
  readonly borderBottom: string;
}

async function measure(page: Page, selector: string): Promise<Measured> {
  return page.evaluate((target) => {
    const element = document.querySelector(target);
    if (element === null) throw new Error(`element not found: ${target}`);
    const style = getComputedStyle(element);
    return {
      color: style.color,
      background: style.backgroundColor,
      outline: `${style.outlineColor}`,
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
      borderBottom: style.borderBottomColor,
    };
  }, selector);
}

/** The composited background behind a selector, from the canvas down. */
async function effectiveBackground(page: Page, selector: string): Promise<Rgb> {
  const value = await page.evaluate((target) => {
    const parse = (input: string): { r: number; g: number; b: number; a: number } | null => {
      const rgba =
        /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/u.exec(
          input,
        );
      if (rgba !== null) {
        const [, r, g, b, alpha, percent] = rgba;
        return {
          r: Number(r),
          g: Number(g),
          b: Number(b),
          a: alpha === undefined ? 1 : percent === "%" ? Number(alpha) / 100 : Number(alpha),
        };
      }
      const hex = /^#([0-9a-f]{6})$/iu.exec(input);
      if (hex !== null) {
        const digits = hex[1] ?? "";
        return {
          r: Number.parseInt(digits.slice(0, 2), 16),
          g: Number.parseInt(digits.slice(2, 4), 16),
          b: Number.parseInt(digits.slice(4, 6), 16),
          a: 1,
        };
      }
      return null;
    };
    const element = document.querySelector(target);
    if (element === null) throw new Error(`element not found: ${target}`);
    const chain: { r: number; g: number; b: number; a: number }[] = [];
    let current: Element | null = element;
    while (current !== null) {
      const colourValue = parse(getComputedStyle(current).backgroundColor);
      if (colourValue !== null && colourValue.a > 0) {
        chain.push(colourValue);
        if (colourValue.a >= 0.999) break;
      }
      current = current.parentElement;
    }
    let result = { r: 255, g: 255, b: 255, a: 1 };
    for (const layer of chain.reverse()) {
      result = {
        r: layer.r * layer.a + result.r * (1 - layer.a),
        g: layer.g * layer.a + result.g * (1 - layer.a),
        b: layer.b * layer.a + result.b * (1 - layer.a),
        a: 1,
      };
    }
    return `rgb(${String(result.r)} ${String(result.g)} ${String(result.b)})`;
  }, selector);
  return colour(value);
}

function colour(value: string): Rgb {
  const parsed = parseColour(value);
  if (parsed === null) throw new Error(`unsupported colour: ${value}`);
  return parsed;
}

test("interactive states stay legible in the dark theme", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openDocument(page, app, workspace.document, 1);
    await applyTheme(page, "dark");

    // ---- data-table row: base, hover and selected --------------------
    await openView(page, "Features");
    const rows = page.getByTestId("features-table-row");
    const base = await measure(page, '[data-testid="features-table-row"]');
    const baseBackground = await effectiveBackground(page, '[data-testid="features-table-row"]');
    const baseText = contrastRatio(colour(base.color), baseBackground);
    expect(baseText, "base row text").toBeGreaterThanOrEqual(4.5);

    const rowStyle = (locator: Locator): Promise<{ color: string; background: string }> =>
      locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return { color: style.color, background: style.backgroundColor };
      });
    await rows.nth(1).hover();
    const hovered = await rowStyle(rows.nth(1));
    expect(
      contrastRatio(
        colour(hovered.color),
        await effectiveBackground(page, '[data-testid="features-table-row"]'),
      ),
      "hovered row text",
    ).toBeGreaterThanOrEqual(4.5);
    expect(hovered.background, "hover must paint a different fill than the base row").not.toBe(
      base.background,
    );

    await rows.nth(1).click();
    await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
    const selected = await rowStyle(rows.nth(1));
    expect(
      contrastRatio(
        colour(selected.color),
        await effectiveBackground(page, '[data-testid="features-table-row"][aria-selected="true"]'),
      ),
      "selected row text",
    ).toBeGreaterThanOrEqual(4.5);
    expect(selected.background, "selection fill must differ from hover").not.toBe(
      hovered.background,
    );

    // ---- menu item hover ---------------------------------------------
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const find = page
      .getByRole("menu", { name: "Edit menu" })
      .getByRole("menuitem", { name: "Find…", exact: true });
    await find.hover();
    const hoveredItem = await page.evaluate(() => {
      const item = document.querySelector('[role="menu"] [role="menuitem"]:hover');
      if (item === null) return null;
      const style = getComputedStyle(item);
      return { background: style.backgroundColor, color: style.color };
    });
    expect(hoveredItem).not.toBeNull();
    if (hoveredItem !== null) {
      expect(
        contrastRatio(colour(hoveredItem.color), colour(hoveredItem.background)),
        "hovered menu item text",
      ).toBeGreaterThanOrEqual(4.5);
      expect(colour(hoveredItem.background).a, "hovered menu item fill").toBeGreaterThan(0);
    }
    await page.keyboard.press("Escape");

    // ---- keyboard focus ring on a toolbar control --------------------
    // The tool strip's icon buttons stay enabled on a clean document, so they
    // are a reliable keyboard stop to measure the ring on.
    const toolButton = page.locator(".tool-strip .og-icon-button").first();
    await toolButton.focus();
    const focused = await page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement)) throw new Error("nothing has focus");
      const style = getComputedStyle(element);
      return {
        tag: element.tagName,
        label: element.getAttribute("aria-label") ?? (element.textContent ?? "").trim(),
        outline: style.outlineColor,
        outlineWidth: style.outlineWidth,
        outlineStyle: style.outlineStyle,
      };
    });
    expect(focused.label).not.toBe("");
    expect(focused.outlineStyle).toBe("solid");
    expect(Number.parseFloat(focused.outlineWidth)).toBeGreaterThanOrEqual(2);
    const stripBackground = colour(await styleIn(page, ".tool-strip", "background-color"));
    expect(
      contrastRatio(colour(focused.outline), stripBackground),
      "focus ring against the tool strip",
    ).toBeGreaterThanOrEqual(3);

    // ---- active document tab and active view tab ---------------------
    const activeTab = await measure(page, ".og-tabstrip--document .og-tab--active");
    expect(
      contrastRatio(
        colour(activeTab.color),
        await effectiveBackground(page, ".og-tabstrip--document .og-tab--active"),
      ),
      "active document tab label",
    ).toBeGreaterThanOrEqual(4.5);
    const activeViewTab = await measure(
      page,
      ".og-tabstrip:not(.og-tabstrip--document) .og-tab--active",
    );
    expect(colour(activeViewTab.borderBottom), "active view tab underline").not.toBe(
      "rgba(0, 0, 0, 0)",
    );

    // ---- a disabled control keeps a readable label --------------------
    // Preferences opens with no dirty row, so Save is genuinely disabled.
    await chooseMenuItem(page, "Edit", "Preferences…");
    const preferences = page.getByTestId("preferences-dialog");
    const disabledSave = preferences.getByTestId("preferences-save");
    await expect(disabledSave).toBeDisabled();
    const disabledLabel = await measure(page, '[data-testid="preferences-save"]');
    expect(
      contrastRatio(
        colour(disabledLabel.color),
        await effectiveBackground(page, '[data-testid="preferences-save"]'),
      ),
      "disabled control label on its own surface",
    ).toBeGreaterThanOrEqual(4.5);
    console.log(
      "MEASURED",
      JSON.stringify({
        baseRow: `${baseText.toFixed(2)}:1`,
        hoveredRow: hovered.background,
        selectedRow: selected.background,
        focusRing: focused.outline,
        activeDocumentTab: activeTab.background,
      }),
    );
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
