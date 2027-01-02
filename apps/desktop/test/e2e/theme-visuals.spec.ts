import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

/**
 * Scientific visualisations in both themes.
 *
 * Every assertion here is a measured contrast ratio, not a screenshot compare:
 * the visualisations paint chrome (axes, ticks, labels, tracks, node strokes)
 * from `var(--og-color-*)`, and the data (band intensities, channel colours,
 * annotation fills) is deliberately unchanged, so a theme regression is a
 * contrast regression on a named element.
 *
 * Thresholds are WCAG 2.2: 4.5:1 for normal text and 3:1 for a non-text
 * indicator that carries meaning (a trace line, a coverage line, a consensus
 * band). The gel imaging canvas is a fixed dark surface in both themes by
 * design, so its own tokens are asserted to be theme-invariant instead.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const TRACE_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/science/fixtures/traces/synthetic-ab1.ab1",
);
const CONFIDENT_QUALITY = 40;
/** A 45 nt primer that matches the committed SnapGene fixture exactly once. */
const PRIMER_SEQUENCE = "ACAGGAAACGCTTCGCTCGC";
/** Two Gibson parts with 20 bp terminal homology, as the assembly spec uses. */
const PART_A = "GGGGAAAACCCCTTTTGGGGCTAGACGTACGTACGTACGTACGT";
const PART_B = "ACGTACGTACGTACGTACGTTCAAGGGGGGAAAACCCCTTTTGGGG";
const FOLD_SEQUENCE = "GGGAAACCCTTT".repeat(10);
/** A pair with one mismatch and one deleted base, so every column kind renders. */
const ALIGN_A = "ATGGCGATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG";
const ALIGN_B = "ATGGCGATTGTAATGGGCCGCAGAAAGGGTCCGATAG";

const TEXT_CONTRAST = 4.5;
const INDICATOR_CONTRAST = 3;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly reference: string;
  readonly second: string;
  readonly primers: string;
  readonly trace: string;
}

/**
 * Copy an ABIF and give its `PCON2` confidence bytes a usable value.
 *
 * The committed fixture stores quality bytes that trim every base away, so a
 * contig or chromatogram built from it would show an empty track. Only the
 * quality payload changes; base calls, peaks and channels stay byte-identical.
 */
function writeTraceCopy(source: string, target: string): void {
  const bytes = Buffer.from(readFileSync(source));
  const count = bytes.readUInt32BE(18);
  const directoryOffset = bytes.readUInt32BE(26);
  const stride = bytes.readUInt16BE(16);
  for (let index = 0; index < count; index += 1) {
    const entry = directoryOffset + index * stride;
    const name = bytes.toString("latin1", entry, entry + 4).replace(/\0+$/u, "");
    if (name !== "PCON" || bytes.readUInt32BE(entry + 4) !== 2) continue;
    const size = bytes.readUInt32BE(entry + 16);
    const start = size <= 4 ? entry + 20 : bytes.readUInt32BE(entry + 20);
    for (let offset = 0; offset < size; offset += 1) bytes[start + offset] = CONFIDENT_QUALITY;
  }
  writeFileSync(target, bytes);
}

function createWorkspace(theme: "light" | "dark"): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), `opengene-visuals-${theme}-`));
  const userDataDir = path.join(root, "user-data");
  mkdirSync(userDataDir, { recursive: true });
  // The preference is the persisted one, so the theme is applied before the
  // first paint and every measurement sees the real token values.
  writeFileSync(
    path.join(userDataDir, "settings.json"),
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
            appearance: theme,
          },
          enzymeSets: { userSets: [] },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const reference = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, reference);
  const second = path.join(root, "pUC19-second.gb");
  writeFileSync(
    second,
    readFileSync(PUC19_FIXTURE, "utf8").replace(/^LOCUS\s+\S+/u, "LOCUS       PUC19SECOND"),
    "utf8",
  );
  const primers = path.join(root, "primers.dna");
  copyFileSync(DNA_FIXTURE, primers);
  const trace = path.join(root, "synthetic-ab1.ab1");
  writeTraceCopy(TRACE_FIXTURE, trace);
  return { root, userDataDir, reference, second, primers, trace };
}

function launchEnvironment(workspace: Workspace, theme: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = `visuals-${theme}-e2e`;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  return environment;
}

async function launch(
  workspace: Workspace,
  theme: string,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace, theme),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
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

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function activateDocument(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).first().click();
  await expect(page.getByTestId("document-tab").filter({ hasText: name }).first()).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

/** Create a DNA document through the real New command. */
async function createDocument(page: Page, name: string, residues: string): Promise<void> {
  await page.keyboard.press("Control+n");
  const dialog = page.getByTestId("new-document-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("new-document-name").fill(name);
  await dialog.getByTestId("new-document-topology").selectOption("linear");
  await dialog.getByTestId("new-document-sequence").fill(residues);
  await dialog.getByTestId("new-document-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab").filter({ hasText: name })).toBeVisible();
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp | string): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item })
    .click();
}

/** The contrast-ratio helpers, evaluated inside the renderer. */
const MEASURE_SOURCE = String.raw`
  const parse = (value) => {
    const match = /rgba?\(([^)]+)\)/.exec(value ?? "");
    if (match === null) return null;
    const parts = match[1].split(/[ ,/]+/).filter((entry) => entry.length > 0).map(Number);
    if (parts.length < 3 || parts.some((entry) => Number.isNaN(entry))) return null;
    return { r: parts[0], g: parts[1], b: parts[2] };
  };
  const channel = (value) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : Math.pow((scaled + 0.055) / 1.055, 2.4);
  };
  const luminance = (colour) =>
    0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
  const ratioOf = (left, right) => {
    const a = luminance(left);
    const b = luminance(right);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
`;

interface Pair {
  /** What the assertion is about, e.g. "gel band label". */
  readonly label: string;
  /** Element whose colour is measured. */
  readonly selector: string;
  /** Colour property read from it: `color`, `fill`, `stroke` or `background`. */
  readonly property: "color" | "fill" | "stroke" | "background";
  /** The surface the colour sits on. */
  readonly surface: string;
  readonly threshold: number;
}

async function measure(page: Page, pairs: readonly Pair[]): Promise<readonly number[]> {
  return page.evaluate(
    ({ source, specs }) => {
      const helpers = new Function(`${source}; return { parse, ratioOf };`)() as {
        parse(value: string): { r: number; g: number; b: number } | null;
        ratioOf(left: unknown, right: unknown): number;
      };
      const background = (element: Element | null): string => {
        let cursor = element;
        while (cursor !== null) {
          const value = getComputedStyle(cursor).backgroundColor;
          const parsed = helpers.parse(value);
          if (parsed !== null && !value.startsWith("rgba(0, 0, 0, 0")) return value;
          cursor = cursor.parentElement;
        }
        return getComputedStyle(document.body).backgroundColor;
      };
      return specs.map((spec) => {
        const element = document.querySelector(spec.selector);
        const surfaceElement = document.querySelector(spec.surface);
        if (element === null || surfaceElement === null) return -1;
        const style = getComputedStyle(element);
        const foreground =
          spec.property === "background"
            ? style.backgroundColor
            : spec.property === "fill"
              ? style.fill
              : spec.property === "stroke"
                ? style.stroke
                : style.color;
        const back =
          spec.property === "background"
            ? background(surfaceElement.parentElement)
            : background(surfaceElement);
        const left = helpers.parse(foreground);
        const right = helpers.parse(back);
        if (left === null || right === null) return -1;
        return helpers.ratioOf(left, right);
      });
    },
    { source: MEASURE_SOURCE, specs: pairs },
  );
}

async function expectPairs(page: Page, pairs: readonly Pair[]): Promise<void> {
  const ratios = await measure(page, pairs);
  pairs.forEach((pair, index) => {
    const ratio = ratios[index] ?? -1;
    // Opt-in evidence line: `SLAPGENE_VISUAL_RATIOS=1` prints what was measured.
    if (process.env.SLAPGENE_VISUAL_RATIOS === "1") {
      console.log(`${pair.label}: ${ratio.toFixed(2)}:1`);
    }
    expect(
      ratio,
      `${pair.label}: ${pair.selector} measured ${ratio === -1 ? "no usable colour" : ratio.toFixed(2)}:1 against ${pair.surface}, needs ${String(pair.threshold)}:1`,
    ).toBeGreaterThanOrEqual(pair.threshold);
  });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme} theme`, () => {
    test.describe.configure({ mode: "serial" });

    let app: ElectronApplication;
    let page: Page;
    let workspace: Workspace;

    test.beforeAll(async () => {
      workspace = createWorkspace(theme);
      ({ app, page } = await launch(workspace, theme));
      await openFile(page, app, workspace.reference, 1);
      await openFile(page, app, workspace.second, 2);
      await openFile(page, app, workspace.primers, 3);
      await activateDocument(page, "SYNPUC19CV");
    });

    test.afterAll(async () => {
      await forceExit(app);
      rmSync(workspace.root, { recursive: true, force: true });
    });

    test("keeps the gel imaging canvas readable without re-theming its data", async () => {
      await activateDocument(page, "SYNPUC19CV");
      await chooseMenuItem(page, "Tools", "Simulate Agarose Gel…");
      const dialog = page.getByTestId("gel-create-dialog");
      await expect(dialog).toBeVisible();
      await dialog.getByTestId("gel-create-choose").click();
      await dialog.getByTestId("gel-create-choose-open").click();
      await dialog.getByRole("menuitem", { name: /^SYNPUC19CV \(/ }).click();
      await dialog.getByTestId("gel-create-submit").focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("gel-view")).toBeVisible();
      await expect(page.getByTestId("gel-figure")).toBeVisible();

      // The imaging surface is a fixed dark canvas in both themes; the figure
      // must not inherit the shell surface, or the light theme's gel would
      // change. These are the four gel tokens the figure paints with.
      const canvas = await page.getByTestId("gel-figure").evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          background: style.backgroundColor,
          border: style.borderTopColor,
        };
      });
      expect(canvas.background).toBe("rgb(36, 36, 36)");

      await expectPairs(page, [
        {
          label: "gel marker sizes",
          selector: ".gel-kb",
          property: "fill",
          surface: ".gel-figure",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "gel lane number",
          selector: ".gel-lane-number",
          property: "fill",
          surface: ".gel-figure",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "gel band size",
          selector: '.gel-lane-group[data-marker="true"] .gel-band-label',
          property: "fill",
          surface: ".gel-figure",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "gel band against the lane",
          selector: ".gel-band",
          property: "fill",
          surface: ".gel-backdrop",
          threshold: INDICATOR_CONTRAST,
        },
      ]);

      // The imaging canvas is fixed dark, so the selection mark and the focus
      // ring have to be measured against it rather than against the shell.
      await page.locator('[data-testid="gel-lane-select"]').first().click();
      await expect(page.locator(".gel-lane-group--selected")).toHaveCount(1);
      await expectPairs(page, [
        {
          label: "selected gel lane",
          selector: ".gel-lane-group--selected .gel-lane",
          property: "stroke",
          surface: ".gel-figure",
          threshold: INDICATOR_CONTRAST,
        },
      ]);

      await page.keyboard.press("Tab");
      const band = page.getByTestId("gel-band").first();
      await band.focus();
      expect(await band.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
      await expectPairs(page, [
        {
          label: "focused gel band",
          selector: ".gel-band-hit:focus-visible",
          property: "stroke",
          surface: ".gel-figure",
          threshold: INDICATOR_CONTRAST,
        },
      ]);
      await page.getByTestId("gel-close").click();
      await expect(page.getByTestId("gel-view")).toHaveCount(0);
    });

    test("keeps both strands, the base calls and the quality track legible", async () => {
      await activateDocument(page, "SYNPUC19CV");
      await chooseMenuItem(page, "Tools", "Open Sanger Trace…");
      const dialog = page.getByTestId("trace-dialog");
      await expect(dialog).toBeVisible();
      await setNextOpenPath(app, workspace.trace);
      await dialog.getByTestId("trace-import").click();
      await expect(page.getByTestId("chromatogram-base")).not.toHaveCount(0);

      const pairs: Pair[] = [
        {
          label: "chromatogram axis readout",
          selector: ".chromatogram-axis",
          property: "fill",
          surface: ".chromatogram-plot",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "chromatogram A call",
          selector: ".chromatogram-base--a",
          property: "fill",
          surface: ".chromatogram-plot",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "chromatogram C call",
          selector: ".chromatogram-base--c",
          property: "fill",
          surface: ".chromatogram-plot",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "chromatogram G call",
          selector: ".chromatogram-base--g",
          property: "fill",
          surface: ".chromatogram-plot",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "chromatogram T call",
          selector: ".chromatogram-base--t",
          property: "fill",
          surface: ".chromatogram-plot",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "chromatogram A trace",
          selector: ".chromatogram-channel--a",
          property: "stroke",
          surface: ".chromatogram-plot",
          threshold: INDICATOR_CONTRAST,
        },
        {
          label: "chromatogram C trace",
          selector: ".chromatogram-channel--c",
          property: "stroke",
          surface: ".chromatogram-plot",
          threshold: INDICATOR_CONTRAST,
        },
        {
          label: "chromatogram G trace",
          selector: ".chromatogram-channel--g",
          property: "stroke",
          surface: ".chromatogram-plot",
          threshold: INDICATOR_CONTRAST,
        },
        {
          label: "chromatogram T trace",
          selector: ".chromatogram-channel--t",
          property: "stroke",
          surface: ".chromatogram-plot",
          threshold: INDICATOR_CONTRAST,
        },
        {
          label: "chromatogram cursor",
          selector: ".chromatogram-cursor",
          property: "stroke",
          surface: ".chromatogram-plot",
          threshold: INDICATOR_CONTRAST,
        },
      ];
      await expectPairs(page, pairs);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("keeps the pairwise alignment columns and its marker row readable", async () => {
      // A known pair with one mismatch and one deleted base, so every column
      // kind the visualisation paints is present: match, mismatch and indel.
      await createDocument(page, "ALIGN_A", ALIGN_A);
      await createDocument(page, "ALIGN_B", ALIGN_B);
      await activateDocument(page, "ALIGN_A");
      await chooseMenuItem(page, "Tools", "Align Two Sequences…");
      const dialog = page.getByTestId("align-two-dialog");
      await expect(dialog).toBeVisible();
      await dialog.getByTestId("align-two-mode-global").click();
      const options = await dialog
        .getByTestId("align-two-second-source")
        .locator("option")
        .allTextContents();
      const pick = options.find((text) => text.includes("ALIGN_B"));
      expect(pick).toBeDefined();
      await dialog.getByTestId("align-two-second-source").selectOption({ label: pick ?? "" });
      await dialog.getByTestId("align-two-run").click();
      await expect(dialog.getByTestId("align-two-block")).toBeVisible();
      await expect(dialog.locator(".align-two-column--mismatch")).not.toHaveCount(0);
      await expect(dialog.locator(".align-two-column--indel")).not.toHaveCount(0);

      await expectPairs(page, [
        {
          label: "alignment residues",
          selector: ".align-two-column--match",
          property: "color",
          surface: ".align-two-block",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "alignment marker row",
          selector: ".align-two-row--marker .align-two-column",
          property: "color",
          surface: ".align-two-block",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "alignment mismatch column",
          selector: ".align-two-column--mismatch",
          property: "color",
          surface: ".align-two-column--mismatch",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "alignment indel column",
          selector: ".align-two-column--indel",
          property: "color",
          surface: ".align-two-column--indel",
          threshold: TEXT_CONTRAST,
        },
      ]);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("keeps the ORF table and its nested tables on the dialog surface", async () => {
      await activateDocument(page, "SYNPUC19CV");
      await chooseMenuItem(page, "Tools", "Find ORFs…");
      const dialog = page.getByTestId("orf-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId("orf-row")).not.toHaveCount(0);

      await expectPairs(page, [
        {
          label: "ORF start position",
          selector: '[data-testid="orf-row"] td',
          property: "color",
          surface: ".orf-table",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "ORF table caption",
          selector: ".orf-table caption",
          property: "color",
          surface: ".orf-table",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "ORF table header",
          selector: ".orf-table th",
          property: "color",
          surface: ".orf-table",
          threshold: TEXT_CONTRAST,
        },
      ]);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("keeps the RNA secondary structure figure readable", async () => {
      await activateDocument(page, "SYNPUC19CV");
      await createDocument(page, "fold-me", FOLD_SEQUENCE);

      await chooseMenuItem(page, "Tools", "Fold RNA Secondary Structure…");
      const dialog = page.getByTestId("rna-fold-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId("rna-fold-base")).not.toHaveCount(0);

      await expectPairs(page, [
        {
          label: "folded base",
          selector: ".rna-fold-base",
          property: "fill",
          surface: ".rna-fold-figure-scroll",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "base-pair arc",
          selector: ".rna-fold-arc",
          property: "stroke",
          surface: ".rna-fold-figure-scroll",
          threshold: INDICATOR_CONTRAST,
        },
      ]);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("keeps the contig track's coverage line and consensus bands visible", async () => {
      await activateDocument(page, "SYNPUC19CV");
      await chooseMenuItem(page, "Tools", "Contig View…");
      const dialog = page.getByTestId("contig-dialog");
      await expect(dialog).toBeVisible();
      await setNextOpenPath(app, workspace.trace);
      await dialog.getByTestId("contig-import").click();
      await expect(dialog.getByTestId("contig-read")).toHaveCount(1);

      await expectPairs(page, [
        {
          label: "contig track label",
          selector: ".contig-track-axis",
          property: "fill",
          surface: ".contig-track",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "contig coverage line",
          selector: ".contig-coverage-line",
          property: "stroke",
          surface: ".contig-track",
          threshold: INDICATOR_CONTRAST,
        },
        {
          label: "contig covered consensus band",
          selector: ".contig-consensus-bucket--covered",
          property: "fill",
          surface: ".contig-track",
          threshold: INDICATOR_CONTRAST,
        },
      ]);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("keeps the methylation dialog's labels on the dialog surface", async () => {
      await activateDocument(page, "SYNPUC19CV");
      await chooseMenuItem(page, "Enzymes", /^Edit Methylation/);
      const dialog = page.getByTestId("methylation-dialog");
      await expect(dialog).toBeVisible();
      await expectPairs(page, [
        {
          label: "methylation document line",
          selector: '[data-testid="methylation-document"]',
          property: "color",
          surface: ".modal__body",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "methylation preview line",
          selector: '[data-testid="methylation-preview"]',
          property: "color",
          surface: ".modal__body",
          threshold: TEXT_CONTRAST,
        },
      ]);
      await dialog.getByTestId("methylation-cancel").click();
      await expect(dialog).toHaveCount(0);
    });

    test("keeps the History diagram's nodes, chips and map captions readable", async () => {
      await activateDocument(page, "SYNPUC19CV");
      await chooseMenuItem(page, "Enzymes", /^Edit Methylation/);
      const dialog = page.getByTestId("methylation-dialog");
      await dialog.getByTestId("methylation-dam").check();
      await dialog.getByTestId("methylation-apply").click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("info-document-history")).toHaveText("2");
      await page
        .getByRole("tablist", { name: "Document views" })
        .getByRole("tab", { name: "History", exact: true })
        .click();
      await page.getByTestId("history-mode-toggle").click();
      await expect(page.getByTestId("history-graph")).toBeVisible();
      await expect(page.getByTestId("history-product-map")).toBeVisible();

      await expectPairs(page, [
        {
          label: "history operation chip",
          selector: ".history-graph__operation",
          property: "color",
          surface: ".history-graph__operation",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "history event metadata",
          selector: ".history-graph__meta",
          property: "color",
          surface: ".history-graph__node",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "history current-state note",
          selector: ".history-graph__current",
          property: "color",
          surface: ".history-graph__node",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "history map caption",
          selector: ".static-map-preview__label",
          property: "color",
          surface: ".static-map-preview",
          threshold: TEXT_CONTRAST,
        },
      ]);
      await page.getByTestId("history-mode-toggle").click();
      await expect(page.getByTestId("history-graph")).toHaveCount(0);
    });

    test("keeps the multifile summary tiles and their facts readable", async () => {
      await page.getByTestId("pane-multifile").first().click();
      await expect(page.getByTestId("multifile-map-grid")).toBeVisible();
      expect(await page.getByTestId("multifile-tile").count()).toBeGreaterThanOrEqual(3);

      await expectPairs(page, [
        {
          label: "multifile tile name",
          selector: ".multifile-map__name",
          property: "color",
          surface: ".multifile-map__tile",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "multifile tile facts",
          selector: ".multifile-map__facts",
          property: "color",
          surface: ".multifile-map__tile",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "multifile map hint",
          selector: ".multifile-map__hint",
          property: "color",
          surface: ".multifile-map",
          threshold: TEXT_CONTRAST,
        },
      ]);
      await page.getByTestId("multifile-close").click();
      await expect(page.getByTestId("multifile-map")).toHaveCount(0);
    });

    test("keeps the primer binding preview readable on its canvas", async () => {
      await activateDocument(page, "primers");
      await page.keyboard.press("Control+r");
      const dialog = page.getByTestId("primer-edit-dialog");
      await expect(dialog).toBeVisible();
      await dialog.getByTestId("primer-identity-name").fill("Contrast primer");
      await dialog.getByTestId("primer-sequence-input").fill(PRIMER_SEQUENCE);
      const canvas = page.getByTestId("primer-hybridization-preview-canvas");
      await expect(canvas).toBeVisible();
      await expect(canvas.locator(".tg-primer-bases")).not.toHaveCount(0);

      // This preview mounts OVE's row view directly, so no `.veEditor` ancestor
      // hands it the fork's dark neutral-text rules; the residue rows are
      // measured against the preview canvas rather than assumed to inherit.
      await expectPairs(page, [
        {
          label: "preview residue row",
          selector: ".primer-binding-preview .veRowView .ve-row-item-sequence text",
          property: "fill",
          surface: ".primer-binding-preview__canvas",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "preview complement row",
          selector: ".primer-binding-preview .veRowView .ve-sequence-reverse",
          property: "fill",
          surface: ".primer-binding-preview__canvas",
          threshold: TEXT_CONTRAST,
        },
      ]);

      // The bases sit inside the primer's own hatch: the pattern stroke at 40 %
      // over the canvas is the real backdrop, so the pair is derived, not
      // guessed from the element's background.
      const measured = await page.evaluate(() => {
        const text = document.querySelector(".primer-binding-preview .tg-primer-bases");
        const pattern = document.querySelector(".primer-binding-preview pattern path");
        const canvasElement = document.querySelector(".primer-binding-preview__canvas");
        if (text === null || pattern === null || canvasElement === null) return null;
        return {
          text: getComputedStyle(text).fill,
          hatch: (pattern as SVGElement).style.stroke,
          canvas: getComputedStyle(canvasElement).backgroundColor,
        };
      });
      expect(measured).not.toBeNull();
      const hatch = measured?.hatch ?? "";
      expect(hatch).toMatch(/^rgb/u);

      const ratios = await page.evaluate(
        ({ source, sample }) => {
          const helpers = new Function(`${source}; return { parse, ratioOf };`)() as {
            parse(value: string): { r: number; g: number; b: number } | null;
            ratioOf(left: unknown, right: unknown): number;
          };
          const text = helpers.parse(sample.text);
          const ink = helpers.parse(sample.hatch);
          const canvas = helpers.parse(sample.canvas);
          if (text === null || ink === null || canvas === null) return null;
          // The pattern paints its stroke at 40 % opacity over the canvas.
          const blend = {
            r: ink.r * 0.4 + canvas.r * 0.6,
            g: ink.g * 0.4 + canvas.g * 0.6,
            b: ink.b * 0.4 + canvas.b * 0.6,
          };
          return helpers.ratioOf(text, blend);
        },
        { source: MEASURE_SOURCE, sample: measured! },
      );
      if (process.env.SLAPGENE_VISUAL_RATIOS === "1") {
        console.log(`primer bases: ${(ratios ?? -1).toFixed(2)}:1`);
      }
      expect(
        ratios,
        `primer bases measured ${ratios === null ? "no usable colour" : ratios.toFixed(2)}:1 on the primer hatch, needs ${String(TEXT_CONTRAST)}:1`,
      ).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("keeps the assembly preview's axis and labels readable", async () => {
      await createDocument(page, "ASM_A", PART_A);
      await createDocument(page, "ASM_B", PART_B);

      await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
      await page
        .getByRole("menu", { name: "Actions menu" })
        .getByRole("menuitem", { name: "Gibson Assembly®" })
        .click();
      await page
        .getByRole("menu", { name: "Gibson Assembly®" })
        .getByRole("menuitem", { name: "Insert Fragment…" })
        .click();
      const dialog = page.getByTestId("assembly-dialog");
      await expect(dialog).toBeVisible();
      // Vector contract: inspect the prepared map explicitly.
      await dialog.getByTestId("assembly-vector-prepared-details-summary").click();
      const preview = page.getByTestId("assembly-vector-preview");
      await expect(preview).toBeVisible();

      await expectPairs(page, [
        {
          label: "assembly preview label",
          selector: ".static-map-preview__label",
          property: "color",
          surface: ".static-map-preview__canvas",
          threshold: TEXT_CONTRAST,
        },
        {
          label: "assembly preview axis number",
          selector: ".static-map-preview__canvas .veAxis text",
          property: "fill",
          surface: ".static-map-preview__canvas",
          threshold: TEXT_CONTRAST,
        },
      ]);

      // CU11: the blocked fixture's footer Assemble is disabled and must read
      // as disabled in this theme without losing legibility (the disabled lane
      // holds controls to 3:1, as the gel submit does).
      const submit = dialog.getByTestId("assembly-product-create");
      await expect(submit).toBeDisabled();
      await expectPairs(page, [
        {
          label: "disabled assemble label",
          selector: '[data-testid="assembly-product-create"]',
          property: "color",
          surface: '[data-testid="assembly-product-create"]',
          threshold: 3,
        },
      ]);
      const cueOf = (): Promise<{ background: string; opacity: number } | null> =>
        page.evaluate(() => {
          const button = document.querySelector<HTMLElement>(
            '[data-testid="assembly-product-create"]',
          );
          if (button === null) return null;
          const style = getComputedStyle(button);
          return { background: style.backgroundColor, opacity: Number(style.opacity) };
        });
      const blockedCue = await cueOf();
      expect(blockedCue).not.toBeNull();
      if (theme === "dark") {
        // The dark cue is carried by colour, not by the opacity step (which the
        // dark theme keeps at 1 on purpose).
        expect(blockedCue?.opacity).toBe(1);
      } else {
        // Light keeps its long-standing dim: the fill stays, the whole button
        // steps down in opacity.
        expect(blockedCue?.opacity).toBeLessThan(1);
      }

      // The ready fixture: the plan answers, Assemble enables, and the two
      // states must be measurably distinct in this theme.
      const vectorValue = await dialog
        .getByTestId("assembly-vector-source")
        .locator("option", { hasText: "ASM_A" })
        .first()
        .getAttribute("value");
      expect(vectorValue).not.toBeNull();
      await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue!);
      await dialog.getByTestId("assembly-tab-fragments").click();
      const insertValue = await dialog
        .getByTestId("assembly-row-source-0")
        .locator("option", { hasText: "ASM_B" })
        .first()
        .getAttribute("value");
      expect(insertValue).not.toBeNull();
      await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue!);
      await dialog.getByTestId("assembly-tab-product").click();
      await dialog.getByTestId("assembly-tab-product").click();
      await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
      await expect(submit).toBeEnabled();
      const readyCue = await cueOf();
      expect(readyCue).not.toBeNull();
      if (theme === "dark") {
        // The measured distinction the review asked for: the disabled fill is
        // the neutral raised surface, not the enabled accent fill.
        expect(blockedCue?.background).not.toBe(readyCue?.background);
      } else {
        // Light never adopts the dark cue: the enabled and disabled fills are
        // the same accent, told apart only by the opacity dim.
        expect(blockedCue?.background).toBe(readyCue?.background);
      }

      // The ready product's inspector Sequence tab mounts the shared static
      // preview the reviewer flagged: measure the real base glyphs against
      // their own canvas in this theme.
      await dialog.getByTestId("assembly-product-inspector-tab-sequence").click();
      const residues = dialog.getByTestId("assembly-product-inspector-residues");
      await expect(residues).toBeVisible();
      await expect(residues.locator(".ve-row-item-sequence text").first()).toBeVisible();
      await expectPairs(page, [
        {
          label: "product sequence base",
          selector:
            '[data-testid="assembly-product-inspector-residues"] .ve-row-item-sequence text',
          property: "fill",
          surface: '[data-testid="assembly-product-inspector-residues-canvas"]',
          threshold: TEXT_CONTRAST,
        },
      ]);

      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });
  });
}
