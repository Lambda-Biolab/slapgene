import { expect, test } from "@playwright/test";

import {
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openThroughSeam,
  openView,
} from "../fixtures/gibson-linear/harness";
import { writeVr07StressOverviewFixture } from "../fixtures/vr07/scenario-fixtures";
import { ANNOTATED_LINEAR_FIXTURE, measureRenderedLabels } from "../evidence/lib/vr07-flows";

const nextFrames = async (page: Parameters<typeof openThroughSeam>[0]): Promise<void> => {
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
};

test.describe.configure({ timeout: 180_000 });

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: Sequence RowView external labels carry surface casing and clear AA contrast`, async () => {
    const root = createWorkspaceRoot();
    const source = writeVr07StressOverviewFixture(root);
    const { app, page } = await launchApp(root, theme);
    try {
      await openThroughSeam(page, app, source, 1);
      await openView(page, "Sequence");
      const section = page.getByTestId("sequence-minimap");
      await expect(section).toBeVisible();
      const disclosure = page.getByTestId("sequence-minimap-disclosure");
      if ((await disclosure.getAttribute("open")) === null) {
        await disclosure.locator("summary").click();
      }
      await expect(disclosure).toHaveAttribute("open", "");
      const first = page
        .getByTestId("sequence-minimap-list")
        .getByTestId("sequence-minimap-feature-item")
        .first();
      await first.scrollIntoViewIfNeeded();
      await first.focus();
      await page.keyboard.press("Enter");
      await expect(section).toHaveAttribute("data-selected-feature", "genbank:feature:1");
      // Return the Sequence panel to its top so the main row surface and its
      // external labels are inside the viewport for measurement.
      await page.locator(".view-panel--sequence").evaluate((panel) => {
        panel.scrollTop = 0;
      });
      await nextFrames(page);
      const surface = page.locator('.ove-surface--active[data-panel="sequence"]');
      await expect(surface.locator(".veRowView")).toBeVisible();
      const labels = await measureRenderedLabels(
        surface,
        ".veRowViewLabelsContainer .veLabelText:not(.veCutsiteLabel)",
        { visibleOnly: true },
      );
      expect(labels.length, `${theme}: stress Sequence external labels render`).toBeGreaterThan(0);
      expect(
        labels.some((label) => label.text.startsWith("VeryLongUnbrokenStressFeatureLabel")),
        `${theme}: the selected stress feature label is visible (${JSON.stringify(
          labels.map((label) => label.text),
        )})`,
      ).toBe(true);
      expect(
        labels.some((label) => label.contrast !== null && label.contrast < 4.5),
        `${theme}: the stress fixture places at least one label over a below-AA annotation backdrop`,
      ).toBe(true);
      for (const label of labels) {
        expect(
          label.textShadow,
          `${theme}: ${label.text} carries computed HTML text-shadow casing`,
        ).not.toBeNull();
        expect(
          label.halo,
          `${theme}: ${label.text} casing colour is resolved as the label halo`,
        ).not.toBeNull();
        expect(
          label.haloFillContrast,
          `${theme}: ${label.text} glyph ${label.fill} over casing ${label.halo}`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          label.haloBackdropContrast,
          `${theme}: ${label.text} casing ${label.halo} over backdrop ${JSON.stringify(
            label.backdropLayers,
          )}`,
        ).toBeGreaterThanOrEqual(3);
        expect(
          label.legible,
          `${theme}: ${label.text} is legible with surface casing (raw ${JSON.stringify(
            label.contrast,
          )}, halo ${JSON.stringify({
            halo: label.halo,
            fill: label.haloFillContrast,
            backdrop: label.haloBackdropContrast,
          })})`,
        ).toBe(true);
      }
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });

  test(`${theme}: main-viewer linear cut-site labels clear AA contrast`, async () => {
    const root = createWorkspaceRoot();
    const { app, page } = await launchApp(root, theme);
    try {
      await openThroughSeam(page, app, ANNOTATED_LINEAR_FIXTURE, 1);
      const surface = page.locator('.ove-surface--active[data-panel="map"]');
      const view = surface.locator(".veLinearView");
      await expect(view).toBeVisible();
      const labels = await measureRenderedLabels(view, ".veCutsiteLabel");
      expect(labels.length, `${theme}: linear map cut-site labels render`).toBeGreaterThan(0);
      expect(
        labels.map((label) => label.text),
        `${theme}: the linear map names its KpnI and NdeI cut sites`,
      ).toEqual(expect.arrayContaining(["KpnI", "NdeI"]));
      for (const label of labels) {
        expect(
          label.contrast,
          `${theme}: cut-site ${label.text} fill ${label.fill} on ${JSON.stringify(
            label.backdropLayers,
          )}`,
        ).not.toBeNull();
        expect(
          label.contrast ?? 0,
          `${theme}: cut-site ${label.text} fill ${label.fill} contrast`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(label.legible, `${theme}: cut-site ${label.text} is legible`).toBe(true);
      }
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}
