import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  applyThemeContract,
  auditTextContrast,
  chooseMenuItem,
  computedStyle,
  contrastRatio,
  createWorkspace,
  focusRing,
  injectAxe,
  launch,
  luminance,
  openFile,
  openPreferences,
  openView,
  parseColour,
  removeWorkspace,
  runAxe,
  setPreference,
  svgFillContrast,
  svgLabelSweep,
  textColourSample,
  writeEvidenceJson,
  type AxeRecord,
  type FocusRing,
  type TextAudit,
} from "./theme-qa-harness";
import { forceExit } from "./force-exit";

/**
 * Track C2: accessibility and contrast audit on rendered dark and light states.
 *
 * axe runs on the whole document for the main shell, Preferences and two
 * dialogs in both themes, with the same rule set the committed a11y sweep uses
 * (every wcag2a/aa, wcag21a/aa, wcag22a/aa and best-practice rule; none
 * disabled). The gate is zero critical or serious violations; moderate and
 * minor counts are recorded, not hidden.
 *
 * Contrast is measured from computed paint (colour, fill, outline, background),
 * never from a screenshot's appearance: text against its first opaque ancestor
 * surface, SVG labels against the OVE canvas, focus rings against the control's
 * surface, tooltips against their own panel, and the disabled submit control.
 */
test.describe.configure({ timeout: 600_000 });

const FRESH = "none — new install, no document";
const CIRCULAR = "annotated_preservation.gb (2686 bp, circular, annotated)";

function activeMap(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="map"]');
}

function activeSequence(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="sequence"]');
}

/** The OVE canvas colour, or the host surface when the editor is transparent. */
async function canvasColour(scope: Locator): Promise<string> {
  const editor = scope.locator(".veEditor").first();
  const background = await computedStyle(editor, "background-color");
  if (parseColour(background).a >= 0.99) return background;
  return computedStyle(scope, "background-color");
}

const axeRecords: AxeRecord[] = [];
const contrastRecords: {
  scope: string;
  theme: string;
  audit: TextAudit;
}[] = [];
const indicatorRecords: {
  theme: string;
  kind: string;
  name: string;
  value: string;
  background: string;
  ratio: number;
  threshold: number;
}[] = [];

function gateAxe(record: AxeRecord): void {
  const blocking = record.violations.filter(
    (violation) => violation.impact === "critical" || violation.impact === "serious",
  );
  expect(
    blocking.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.target.join(" ")),
    })),
    `${record.surface} (${record.theme}): no critical or serious axe violations`,
  ).toEqual([]);
}

async function sweepLabels(
  scope: Locator,
  selector: string,
  background: string,
  theme: string,
  kind: string,
): Promise<void> {
  const samples = await svgLabelSweep(scope, selector, background);
  expect(samples.length, `${kind}: labels are rendered`).toBeGreaterThan(0);
  const worst = samples.reduce((a, b) => (a.ratio <= b.ratio ? a : b));
  indicatorRecords.push({
    theme,
    kind: "svg-label",
    name: `${kind} (all ${String(samples.length)})`,
    value: worst.fill,
    background,
    ratio: worst.ratio,
    threshold: 4.5,
  });
  expect(
    samples.filter((sample) => sample.ratio < 4.5),
    `${kind} (${theme}): every instance meets 4.5:1`,
  ).toEqual([]);
}

function gateContrast(label: string, audit: TextAudit): void {
  expect(
    audit.failures.map((sample) => ({
      selector: sample.selector,
      text: sample.text,
      colour: sample.colour,
      background: sample.background,
      ratio: sample.ratio,
      threshold: sample.threshold,
      disabled: sample.disabled,
    })),
    `${label}: every rendered text sample meets its WCAG 2.2 AA target`,
  ).toEqual([]);
}

test("axe-core sweep: main shell, Preferences and two dialogs in both themes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await setPreference(page, app, "light");
    await injectAxe(page);

    // ---- main shell ----------------------------------------------------
    for (const theme of ["light", "dark"] as const) {
      await applyThemeContract(page, theme);
      const record = await runAxe(page, app, "main-shell", theme);
      gateAxe(record);
      axeRecords.push(record);
    }
    await applyThemeContract(page, "light");

    // ---- document + feature editor dialog ------------------------------
    await openFile(page, app, workspace.circular);
    await chooseMenuItem(page, "Edit", /^Select All/);
    await chooseMenuItem(page, "Features", "Add Feature…");
    const featureDialog = page.getByTestId("feature-edit-dialog");
    await expect(featureDialog).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      await applyThemeContract(page, theme);
      await expect(featureDialog).toBeVisible();
      const record = await runAxe(page, app, "dialog-feature-editor", theme);
      gateAxe(record);
      axeRecords.push(record);
    }
    await applyThemeContract(page, "light");
    await page.keyboard.press("Escape");
    await expect(featureDialog).toHaveCount(0);

    // ---- gel creation dialog -------------------------------------------
    await chooseMenuItem(page, "Tools", /^Simulate Agarose Gel/);
    const gelDialog = page.getByTestId("gel-create-dialog");
    await expect(gelDialog).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      await applyThemeContract(page, theme);
      await expect(gelDialog).toBeVisible();
      const record = await runAxe(page, app, "dialog-gel-create", theme);
      gateAxe(record);
      axeRecords.push(record);
    }
    await applyThemeContract(page, "light");
    await page.keyboard.press("Escape");
    await expect(gelDialog).toHaveCount(0);

    // ---- Preferences ----------------------------------------------------
    await openPreferences(page);
    const preferences = page.getByTestId("preferences-dialog");
    for (const theme of ["light", "dark"] as const) {
      await applyThemeContract(page, theme);
      await expect(preferences).toBeVisible();
      const record = await runAxe(page, app, "dialog-preferences", theme);
      gateAxe(record);
      axeRecords.push(record);
    }
    await applyThemeContract(page, "light");
    await preferences.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(preferences).toHaveCount(0);

    expect(axeRecords).toHaveLength(8);
    writeEvidenceJson("axe.json", axeRecords);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("contrast: rendered text, SVG labels, focus rings, tooltips and disabled controls", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await setPreference(page, app, "light");
    await openFile(page, app, workspace.circular);

    // ---- shell + OVE map + SVG labels ----------------------------------
    for (const theme of ["light", "dark"] as const) {
      await applyThemeContract(page, theme);
      const shellAudit = await auditTextContrast(page, "body");
      contrastRecords.push({ scope: "main-shell+map", theme, audit: shellAudit });
      gateContrast(`main shell + map (${theme})`, shellAudit);

      const map = activeMap(page);
      const background = await canvasColour(map);
      const backgroundLuminance = luminance(parseColour(background));
      if (theme === "dark") {
        expect(backgroundLuminance, `map canvas ${background} must be dark`).toBeLessThan(0.2);
      } else {
        expect(backgroundLuminance, `map canvas ${background} must be light`).toBeGreaterThan(0.5);
      }

      const featureLabel = await svgFillContrast(map, "text.veCircularViewLabelText", background);
      indicatorRecords.push({
        theme,
        kind: "svg-label",
        name: "circular feature label fill",
        value: featureLabel.value,
        background,
        ratio: Math.round(featureLabel.ratio * 100) / 100,
        threshold: 4.5,
      });
      expect(
        featureLabel.ratio,
        `circular feature label ${featureLabel.value} on ${background} (${theme})`,
      ).toBeGreaterThanOrEqual(4.5);

      const axisNumber = await svgFillContrast(map, ".veCircularViewAxisNumber text", background);
      indicatorRecords.push({
        theme,
        kind: "svg-label",
        name: "circular axis number fill",
        value: axisNumber.value,
        background,
        ratio: Math.round(axisNumber.ratio * 100) / 100,
        threshold: 4.5,
      });
      expect(
        axisNumber.ratio,
        `circular axis number ${axisNumber.value} on ${background} (${theme})`,
      ).toBeGreaterThanOrEqual(4.5);

      const cutsite = await svgFillContrast(map, "text.veCutsite", background);
      indicatorRecords.push({
        theme,
        kind: "svg-label",
        name: "cut-site label fill",
        value: cutsite.value,
        background,
        ratio: Math.round(cutsite.ratio * 100) / 100,
        threshold: 4.5,
      });
      expect(
        cutsite.ratio,
        `cut-site label ${cutsite.value} on ${background} (${theme})`,
      ).toBeGreaterThanOrEqual(4.5);

      await sweepLabels(map, "text.veCircularViewLabelText", background, theme, "circular labels");
      await sweepLabels(map, "text.veCutsite", background, theme, "cut-site labels");

      // A selection is a non-text indicator: its arc and caret must clear 3:1.
      await page.keyboard.press("Control+f");
      await expect(page.getByTestId("find-bar")).toBeVisible();
      await page.getByTestId("find-input").fill("rev join");
      await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
      await page.getByTestId("find-close").click();
      await expect(page.getByTestId("find-bar")).toHaveCount(0);
      const selectionLayer = map.locator(".veSelectionLayer path.selectionLayer").first();
      await expect(selectionLayer).toBeVisible();
      const selectionFill = await computedStyle(selectionLayer, "fill");
      const selectionRatio = contrastRatio(selectionFill, background);
      indicatorRecords.push({
        theme,
        kind: "non-text",
        name: "selection arc fill",
        value: selectionFill,
        background,
        ratio: Math.round(selectionRatio * 100) / 100,
        threshold: 3,
      });
      expect(
        selectionRatio,
        `selection fill ${selectionFill} on ${background} (${theme})`,
      ).toBeGreaterThanOrEqual(3);
      const caret = map.locator(".veSelectionLayer .veCaret line").first();
      const caretStroke = await computedStyle(caret, "stroke");
      const caretRatio = contrastRatio(caretStroke, background);
      indicatorRecords.push({
        theme,
        kind: "non-text",
        name: "selection caret stroke",
        value: caretStroke,
        background,
        ratio: Math.round(caretRatio * 100) / 100,
        threshold: 3,
      });
      expect(
        caretRatio,
        `caret stroke ${caretStroke} on ${background} (${theme})`,
      ).toBeGreaterThanOrEqual(3);

      // Focus rings on the chrome: visible, 2 px and 3:1 against the surface.
      const rings: FocusRing[] = [
        await focusRing(
          page,
          page.getByRole("menuitem", { name: "File", exact: true }),
          "menu trigger",
        ),
        await focusRing(page, page.getByRole("button", { name: "Open File" }), "Open File"),
      ];
      for (const ring of rings) {
        expect(ring.outlineStyle, `${ring.description} outline style (${theme})`).toBe("solid");
        expect(
          ring.outlineWidth,
          `${ring.description} outline width (${theme})`,
        ).toBeGreaterThanOrEqual(2);
        indicatorRecords.push({
          theme,
          kind: "focus-ring",
          name: ring.description,
          value: ring.outlineColor,
          background: ring.background,
          ratio: ring.ratio,
          threshold: 3,
        });
        expect(
          ring.ratio,
          `${ring.description} focus ring ${ring.outlineColor} on ${ring.background} (${theme})`,
        ).toBeGreaterThanOrEqual(3);
      }

      // The document tab tooltip is a portal-style popover with its own panel.
      await page.getByTestId("document-tab").first().hover();
      const tooltip = page.getByTestId("document-tab-preview");
      await expect(tooltip).toBeVisible();
      const tooltipSample = await textColourSample(tooltip.locator(".document-tabs__preview-name"));
      indicatorRecords.push({
        theme,
        kind: "tooltip",
        name: "document tab tooltip title",
        value: tooltipSample.colour,
        background: tooltipSample.background,
        ratio: tooltipSample.ratio,
        threshold: 4.5,
      });
      expect(
        tooltipSample.ratio,
        `tooltip title ${tooltipSample.colour} on ${tooltipSample.background} (${theme})`,
      ).toBeGreaterThanOrEqual(4.5);
      await page.mouse.move(5, 5);
      await expect(tooltip).toHaveCount(0);

      // ---- Preferences text (its own modal scope) ----------------------
      await openPreferences(page);
      const prefsAudit = await auditTextContrast(page, '[data-testid="preferences-dialog"]');
      contrastRecords.push({ scope: "preferences", theme, audit: prefsAudit });
      gateContrast(`Preferences (${theme})`, prefsAudit);
      await page
        .getByTestId("preferences-dialog")
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
      await expect(page.getByTestId("preferences-dialog")).toHaveCount(0);
      await applyThemeContract(page, "light");
    }

    // ---- sequence labels ----------------------------------------------
    await openView(page, "Sequence");
    await expect(activeSequence(page).locator(".veRowView")).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      await applyThemeContract(page, theme);
      const sequence = activeSequence(page);
      const background = await canvasColour(sequence);
      const residues = await svgFillContrast(sequence, ".ve-row-item-sequence text", background);
      indicatorRecords.push({
        theme,
        kind: "svg-label",
        name: "sequence residue fill",
        value: residues.value,
        background,
        ratio: Math.round(residues.ratio * 100) / 100,
        threshold: 4.5,
      });
      expect(
        residues.ratio,
        `sequence residues ${residues.value} on ${background} (${theme})`,
      ).toBeGreaterThanOrEqual(4.5);
      const axis = await svgFillContrast(sequence, ".veRowViewAxis text", background);
      indicatorRecords.push({
        theme,
        kind: "svg-label",
        name: "sequence ruler fill",
        value: axis.value,
        background,
        ratio: Math.round(axis.ratio * 100) / 100,
        threshold: 4.5,
      });
      expect(
        axis.ratio,
        `sequence ruler ${axis.value} on ${background} (${theme})`,
      ).toBeGreaterThanOrEqual(4.5);

      await sweepLabels(
        sequence,
        ".ve-row-item-sequence text",
        background,
        theme,
        "sequence residues",
      );
      await sweepLabels(sequence, ".veRowViewAxis text", background, theme, "sequence rulers");
    }
    await applyThemeContract(page, "light");

    // ---- disabled control ---------------------------------------------
    await chooseMenuItem(page, "Tools", /^Simulate Agarose Gel/);
    const gelDialog = page.getByTestId("gel-create-dialog");
    await expect(gelDialog).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      await applyThemeContract(page, theme);
      const submit = gelDialog.getByTestId("gel-create-submit");
      await expect(submit).toBeDisabled();
      const sample = await textColourSample(submit);
      indicatorRecords.push({
        theme,
        kind: "disabled",
        name: "gel create submit (disabled)",
        value: sample.colour,
        background: sample.background,
        ratio: sample.ratio,
        threshold: 3,
      });
      // WCAG 1.4.3 exempts inactive controls; this lane holds them to 3:1 so a
      // disabled control is still legible, and reports a miss rather than
      // hiding it.
      expect(
        sample.ratio,
        `disabled submit ${sample.colour} on ${sample.background} (${theme})`,
      ).toBeGreaterThanOrEqual(3);
    }
    await applyThemeContract(page, "light");
    await page.keyboard.press("Escape");
    await expect(gelDialog).toHaveCount(0);

    writeEvidenceJson("contrast.json", {
      audits: contrastRecords,
      indicators: indicatorRecords,
      fixtures: { circular: CIRCULAR, shell: FRESH },
      generatedAt: new Date().toISOString(),
    });
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});
