/**
 * CU01 adapter-owned read-only OVE boundary, verified in a real browser.
 *
 * The unit suite cannot import the fork (node environment, no `@teselagen/*`
 * resolution), so this spec is the only place the mount, its store lifecycle,
 * its controlled presentation and its gesture reporting are proven. Every test
 * asserts the same invariants the packet names: distinct simultaneous surfaces,
 * selection isolation, controlled selection (including an origin-crossing wrap),
 * annotation clicks that never clobber a selection, valid teardown/remount with
 * disposed errors, and a frozen input whose core document and History stay put.
 */
import { expect, test, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

import type {
  HarnessReadOnlyMountRequest,
  HarnessReadOnlyState,
} from "../src/browser/harness-types.js";
import type { ReadOnlySurfaceUpdate } from "../src/read-only-surface.js";

const here = import.meta.dirname;
const packageRoot = join(here, "..");
const harnessUrl = pathToFileURL(join(packageRoot, "dist/browser/index.html")).href;

const CIRCULAR = "doc-annotated-circular";
const LINEAR = "doc-annotated-linear";

/** Feature ids the circular fixture projects, for the annotation-event check. */
const CIRCULAR_FEATURE_IDS = new Set([
  "feat-cds-circular",
  "feat-origin-spanner",
  "feat-reverse-joined",
]);

/** A display state that draws no annotation underlay, so a row click is clean. */
const CLEAN_DISPLAY = {
  showEnzymes: false,
  showFeatures: false,
  showPrimers: false,
  showTranslationsAndOrfs: false,
  showColors: false,
  showLocations: false,
} as const;

async function openHarness(page: Page): Promise<void> {
  await page.goto(harnessUrl);
  await page.waitForFunction(() => window.__OVE_ADAPTER_HARNESS__?.ready === true);
}

async function mountReadOnly(
  page: Page,
  request: HarnessReadOnlyMountRequest,
): Promise<HarnessReadOnlyState> {
  return page.evaluate((input) => {
    const api = window.__OVE_ADAPTER_HARNESS__;
    if (!api) {
      throw new Error("harness not installed");
    }
    return api.mountReadOnly(input);
  }, request);
}

async function updateReadOnly(
  page: Page,
  containerId: string,
  delta: ReadOnlySurfaceUpdate,
): Promise<HarnessReadOnlyState> {
  return page.evaluate(([id, patch]) => window.__OVE_ADAPTER_HARNESS__!.updateReadOnly(id, patch), [
    containerId,
    delta,
  ] as const);
}

async function readOnlyState(page: Page, containerId: string): Promise<HarnessReadOnlyState> {
  return page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.readOnlyState(id), containerId);
}

async function focusReadOnly(page: Page, containerId: string): Promise<boolean> {
  return page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.focusReadOnly(id), containerId);
}

async function unmountReadOnly(page: Page, containerId: string): Promise<void> {
  await page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.unmountReadOnly(id), containerId);
}

async function probeReadOnlyAfterUnmount(
  page: Page,
  containerId: string,
  operation: "update" | "focus",
): Promise<{ error: string | null; message: string | null }> {
  return page.evaluate(
    ([id, op]) => window.__OVE_ADAPTER_HARNESS__!.probeReadOnlyAfterUnmount(id, op),
    [containerId, operation] as const,
  );
}

async function clearReadOnlyEvents(page: Page, containerId: string): Promise<void> {
  await page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.clearReadOnlyEvents(id), containerId);
}

async function readOnlyRestoredHost(
  page: Page,
  containerId: string,
): Promise<{
  tabindex: string | null;
  surfaceId: string | undefined;
  editorName: string | undefined;
  presentation: string | undefined;
}> {
  return page.evaluate(
    (id) => window.__OVE_ADAPTER_HARNESS__!.readOnlyRestoredHost(id),
    containerId,
  );
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

test.describe("CU01 read-only OVE surface", () => {
  test("two distinct surfaces render independently and keep their own selection", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    const map = await mountReadOnly(page, {
      containerId: "ro-map",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "ro-map",
      presentation: "map",
      width: 640,
      height: 480,
      selection: { kind: "ranges", spans: [{ kind: "range", start: 10, end: 20 }] },
    });
    const rows = await mountReadOnly(page, {
      containerId: "ro-rows",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "ro-rows",
      presentation: "rows",
      width: 640,
      height: 200,
      selection: { kind: "ranges", spans: [{ kind: "range", start: 30, end: 40 }] },
    });

    await expect(page.locator("#ro-map .veCircularView")).toBeVisible();
    await expect(page.locator("#ro-rows .veRowView")).toBeVisible();

    // Distinct identity per mount, derived from the surface id.
    expect(map.editorName).not.toBe(rows.editorName);
    expect(map.editorName).toMatch(/^ove_readonly_/u);
    expect(rows.editorName).toMatch(/^ove_readonly_/u);
    expect(map.presentation).toBe("map");
    expect(rows.presentation).toBe("rows");

    // Each surface renders exactly the controlled selection it was given. The
    // controlled value is known at mount; the painted layers need a poll past
    // React's first commit.
    expect(map.selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 10, end: 20 }],
    });
    expect(rows.selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 30, end: 40 }],
    });
    await expect
      .poll(async () => (await readOnlyState(page, "ro-map")).renderedSelectionLayers)
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await readOnlyState(page, "ro-rows")).renderedSelectionLayers)
      .toBeGreaterThanOrEqual(1);

    // Updating one surface leaves the other's selection and render untouched.
    const rowsLayersBefore = (await readOnlyState(page, "ro-rows")).renderedSelectionLayers;
    const updated = await updateReadOnly(page, "ro-map", {
      selection: { kind: "ranges", spans: [{ kind: "range", start: 50, end: 60 }] },
    });
    expect(updated.selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 50, end: 60 }],
    });
    const rowsAfter = await readOnlyState(page, "ro-rows");
    expect(rowsAfter.selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 30, end: 40 }],
    });
    expect(rowsAfter.renderedSelectionLayers).toBe(rowsLayersBefore);

    // The frozen input snapshot survived every update.
    expect(map.inputSnapshotUnchanged).toBe(true);
    expect(rowsAfter.inputSnapshotUnchanged).toBe(true);
    expect(errors).toEqual([]);
  });

  test("a row gesture reports a caret on its own surface and never on the other", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    await mountReadOnly(page, {
      containerId: "gest-a",
      fixture: "linear",
      documentId: LINEAR,
      surfaceId: "gest-a",
      presentation: "rows",
      width: 700,
      height: 160,
      display: CLEAN_DISPLAY,
    });
    await mountReadOnly(page, {
      containerId: "gest-b",
      fixture: "linear",
      documentId: LINEAR,
      surfaceId: "gest-b",
      presentation: "rows",
      width: 700,
      height: 160,
      display: CLEAN_DISPLAY,
    });
    await expect(page.locator("#gest-a .veRowView")).toBeVisible();
    await expect(page.locator("#gest-b .veRowView")).toBeVisible();
    await expect(page.locator("#gest-a [data-row-number='0']")).toBeVisible();

    // A real click on the first row of surface A is a caret gesture.
    await page.locator("#gest-a [data-row-number='0']").click();

    await expect
      .poll(async () => (await readOnlyState(page, "gest-a")).selectionEvents.length)
      .toBe(1);
    const afterA = await readOnlyState(page, "gest-a");
    expect(afterA.selectionEvents[0]).toMatchObject({ kind: "caret" });
    expect((afterA.selectionEvents[0] as { position: number }).position).toBeGreaterThanOrEqual(0);

    // Surface B saw nothing: the two mounts do not share an event channel.
    const afterB = await readOnlyState(page, "gest-b");
    expect(afterB.selectionEvents).toEqual([]);
    expect(afterB.annotationEvents).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("an annotation click reports the id and never clobbers the selection", async ({ page }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    const mounted = await mountReadOnly(page, {
      containerId: "annot",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "annot",
      presentation: "rows",
      width: 700,
      height: 220,
      selection: { kind: "ranges", spans: [{ kind: "range", start: 10, end: 20 }] },
    });
    await expect(page.locator("#annot .veRowView")).toBeVisible();
    const feature = page.locator("#annot .veRowViewFeature").first();
    await expect(feature).toBeVisible();
    await clearReadOnlyEvents(page, "annot");

    await feature.click();

    await expect
      .poll(async () => (await readOnlyState(page, "annot")).annotationEvents.length)
      .toBe(1);
    const after = await readOnlyState(page, "annot");
    // The click reported a real fixture feature id and nothing else.
    expect(after.annotationEvents).toHaveLength(1);
    const gesture = after.annotationEvents[0];
    expect(gesture).toBeDefined();
    expect(CIRCULAR_FEATURE_IDS.has(gesture?.annotationId ?? "")).toBe(true);
    // A contiguous feature carries its canonical span; a joined or origin-
    // crossing feature carries the id only (span null) for the caller to resolve.
    if (gesture?.span !== null && gesture?.span !== undefined) {
      expect(gesture.span.kind).toBe("range");
      expect(gesture.span.start).toBeGreaterThanOrEqual(0);
      expect(gesture.span.end).toBeLessThanOrEqual(240);
    }
    // The selection channel stayed silent and the controlled selection is intact.
    expect(after.selectionEvents).toEqual([]);
    expect(after.selection).toEqual(mounted.selection);
    expect(after.selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 10, end: 20 }],
    });
    expect(errors).toEqual([]);
  });

  test("circular maps keep inside labels by default and opt into full outer labels", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    await mountReadOnly(page, {
      containerId: "labels-default",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "labels-default",
      presentation: "map",
      width: 640,
      height: 480,
    });
    await mountReadOnly(page, {
      containerId: "labels-outer",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "labels-outer",
      presentation: "map",
      width: 640,
      height: 480,
      fullOuterAnnotationLabels: true,
    });
    await expect(page.locator("#labels-default .veCircularView")).toBeVisible();
    await expect(page.locator("#labels-outer .veCircularView")).toBeVisible();

    // Default keeps the fork's existing clamped inside text (no opt-in).
    expect(
      await page.locator("#labels-default .veCircularViewInternalLabelText").count(),
    ).toBeGreaterThan(0);

    // The opt-in uses the circular profile's full outer labels with titles.
    expect(await page.locator("#labels-outer .veCircularViewInternalLabelText").count()).toBe(0);
    const labels = await page.locator("#labels-outer .veLabelText").evaluateAll((nodes) =>
      nodes.map((node) => ({
        text: (node.textContent ?? "").replace(/\s+/gu, " ").trim(),
        title: (node.getAttribute("data-title") ?? "").replace(/\s+/gu, " ").trim(),
      })),
    );
    for (const name of ["test CDS", "origin spanner", "reverse joined CDS"]) {
      expect(
        labels.some((label) => label.title.includes(name)),
        `full feature ${name} has a truthful painted title: ${JSON.stringify(labels)}`,
      ).toBe(true);
    }
    expect(errors).toEqual([]);
  });

  test("an origin-crossing selection renders on the circular map and flattens on linear", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    const wrapped = {
      kind: "ranges",
      spans: [
        { kind: "range", start: 200, end: 240 },
        { kind: "range", start: 0, end: 40 },
      ],
    } as const;

    const circular = await mountReadOnly(page, {
      containerId: "wrap-circ",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "wrap-circ",
      presentation: "map",
      width: 560,
      height: 560,
      selection: wrapped,
    });
    await expect(page.locator("#wrap-circ .veCircularView")).toBeVisible();
    // The wrap travels as one origin-crossing layer on a circular molecule.
    expect(circular.selection).toEqual(wrapped);
    await expect
      .poll(async () => (await readOnlyState(page, "wrap-circ")).renderedSelectionLayers)
      .toBeGreaterThanOrEqual(1);

    const linear = await mountReadOnly(page, {
      containerId: "wrap-lin",
      fixture: "linear",
      documentId: LINEAR,
      surfaceId: "wrap-lin",
      presentation: "map",
      width: 560,
      height: 320,
      selection: wrapped,
    });
    await expect(page.locator("#wrap-lin .veLinearView, #wrap-lin .veRowView")).toBeVisible();
    // On a linear molecule the same spans flatten into primary + extra layers
    // instead of wrapping; the surface still renders them and keeps the input.
    expect(linear.selection).toEqual(wrapped);
    await expect
      .poll(async () => (await readOnlyState(page, "wrap-lin")).renderedSelectionLayers)
      .toBeGreaterThanOrEqual(1);
    expect(linear.inputSnapshotUnchanged).toBe(true);
    expect(errors).toEqual([]);
  });

  test("teardown disposes the mount, rejects later use, and a remount is valid", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    await mountReadOnly(page, {
      containerId: "doomed",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "doomed",
      presentation: "rows",
      width: 640,
      height: 160,
    });
    await expect(page.locator("#doomed .veRowView")).toBeVisible();
    // The host carries the read-only markers while mounted.
    expect(
      await page.locator("#doomed").evaluate((el) => el.dataset["oveReadOnlyPresentation"]),
    ).toBe("rows");

    await unmountReadOnly(page, "doomed");
    await expect(page.locator("#doomed")).toHaveCount(0);

    // Every later use of the disposed handle is an explicit disposed error.
    const updateProbe = await probeReadOnlyAfterUnmount(page, "doomed", "update");
    expect(updateProbe.error).toBe("ReadOnlySurfaceDisposedError");
    const focusProbe = await probeReadOnlyAfterUnmount(page, "doomed", "focus");
    expect(focusProbe.error).toBe("ReadOnlySurfaceDisposedError");

    // A fresh mount under the same identity is valid and renders again.
    const remounted = await mountReadOnly(page, {
      containerId: "doomed",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "doomed",
      presentation: "rows",
      width: 640,
      height: 160,
    });
    await expect(page.locator("#doomed .veRowView")).toBeVisible();
    expect(remounted.mounted).toBe(true);
    expect(remounted.inputSnapshotUnchanged).toBe(true);
    expect(await focusReadOnly(page, "doomed")).toBe(true);
    expect(errors).toEqual([]);
  });

  test("a read-only mount never touches the core document or History", async ({ page }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    const before = await page.evaluate((doc) => {
      const document =
        window.__OVE_ADAPTER_HARNESS__!.documents()[doc === "c" ? "circular" : "linear"];
      return {
        revision: document.revision,
        residues: document.residues,
        featureIds: document.features.map((feature) => feature.id),
      };
    }, "c");
    const historyBefore = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.workspaceSnapshot(),
    );

    await mountReadOnly(page, {
      containerId: "frozen",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "frozen",
      presentation: "rows",
      width: 640,
      height: 160,
      selection: { kind: "ranges", spans: [{ kind: "range", start: 5, end: 15 }] },
      highlightLayers: [
        {
          start: 20,
          end: 30,
          color: "#abc",
          className: "history-color--replaced",
          hideCarets: true,
          hideTitle: true,
        },
      ],
    });
    await expect(page.locator("#frozen .veRowView")).toBeVisible();

    // Drive the presentation through updates; none of it may reach core.
    await updateReadOnly(page, "frozen", {
      selection: { kind: "caret", position: 42 },
    });
    await updateReadOnly(page, "frozen", {
      highlightLayers: [
        {
          start: 60,
          end: 70,
          color: "#fff",
          className: "history-color--inserted",
          hideCarets: true,
          hideTitle: true,
        },
      ],
    });
    const after = await readOnlyState(page, "frozen");
    expect(after.selection).toEqual({ kind: "caret", position: 42 });
    expect(after.inputSnapshotUnchanged).toBe(true);

    const afterDoc = await page.evaluate((doc) => {
      const document =
        window.__OVE_ADAPTER_HARNESS__!.documents()[doc === "c" ? "circular" : "linear"];
      return {
        revision: document.revision,
        residues: document.residues,
        featureIds: document.features.map((feature) => feature.id),
      };
    }, "c");
    const historyAfter = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.workspaceSnapshot(),
    );

    expect(afterDoc).toEqual(before);
    expect(historyAfter).toEqual(historyBefore);
    expect(errors).toEqual([]);
  });

  test("a passive mount renders, stays untracked, and takes no gesture", async ({ page }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    await mountReadOnly(page, {
      containerId: "passive",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "passive",
      presentation: "rows",
      width: 700,
      height: 160,
      passive: true,
    });
    await expect(page.locator("#passive .veRowView")).toBeVisible();

    // A passive mount is not a focus target and wires no gesture handlers.
    expect(await page.locator("#passive").getAttribute("tabindex")).toBeNull();
    await page.locator("#passive [data-row-number='0']").click();
    await page.waitForTimeout(120);
    const after = await readOnlyState(page, "passive");
    expect(after.selectionEvents).toEqual([]);
    expect(after.annotationEvents).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("dispose restores the host's previous tabindex and drops its markers", async ({ page }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    await mountReadOnly(page, {
      containerId: "restore",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "restore",
      presentation: "rows",
      width: 640,
      height: 160,
      hostTabIndex: "0",
    });
    await expect(page.locator("#restore .veRowView")).toBeVisible();
    // While mounted, the interactive surface makes the host the focus target.
    expect(await page.locator("#restore").getAttribute("tabindex")).toBe("-1");

    await unmountReadOnly(page, "restore");
    const restored = await readOnlyRestoredHost(page, "restore");
    // The host's prior tabindex is back and the read-only markers are gone.
    expect(restored.tabindex).toBe("0");
    expect(restored.surfaceId).toBeUndefined();
    expect(restored.editorName).toBeUndefined();
    expect(restored.presentation).toBeUndefined();
    expect(errors).toEqual([]);
  });

  test("a map caret click reports the caret without a synthetic clear first", async ({ page }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    await mountReadOnly(page, {
      containerId: "synth",
      fixture: "linear",
      documentId: LINEAR,
      surfaceId: "synth",
      presentation: "map",
      width: 700,
      height: 160,
      display: CLEAN_DISPLAY,
    });
    await expect(page.locator("#synth .veLinearView")).toBeVisible();

    // A click on the linear map places a caret. The fork pairs it with a
    // synthetic (-1, -1) clear; the surface must not report that clear, so the
    // just-reported caret is never wiped by it.
    await page.locator("#synth .veLinearView").click();
    await expect
      .poll(async () => (await readOnlyState(page, "synth")).selectionEvents.length)
      .toBeGreaterThanOrEqual(1);
    const after = await readOnlyState(page, "synth");
    expect(after.selectionEvents).not.toContain(null);
    expect(after.selectionEvents[after.selectionEvents.length - 1]).toMatchObject({
      kind: "caret",
    });
    expect(errors).toEqual([]);
  });

  test("a visibility override merges over the panel profile and updates in place", async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    // The panel profile draws the fixture's features; a partial override turns
    // that one layer off and leaves every other key at the profile's value.
    await mountReadOnly(page, {
      containerId: "vis",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "vis",
      presentation: "rows",
      width: 700,
      height: 160,
      passive: true,
      annotationVisibility: { features: false },
    });
    await expect(page.locator("#vis .veRowView")).toBeVisible();
    const overridden = await readOnlyState(page, "vis");
    expect(overridden.renderedFeatures).toBe(0);
    // The primer layer the profile keeps on is untouched by the partial record.
    expect(overridden.inputSnapshotUnchanged).toBe(true);

    // The same record through the update channel re-merges without a remount.
    await updateReadOnly(page, "vis", { annotationVisibility: { features: true } });
    await expect
      .poll(async () => (await readOnlyState(page, "vis")).renderedFeatures)
      .toBeGreaterThan(0);
    const restored = await readOnlyState(page, "vis");
    expect(restored.renderedFeatures).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test("verbatim selection layers ride the selection channel unchanged", async ({ page }) => {
    const errors = trackErrors(page);
    await openHarness(page);

    await mountReadOnly(page, {
      containerId: "layers",
      fixture: "circular",
      documentId: CIRCULAR,
      surfaceId: "layers",
      presentation: "rows",
      width: 700,
      height: 160,
      passive: true,
      // A marker-style layer: `hideCarets: false` and a style the adapter's
      // own highlight type cannot express, so it rides the verbatim channel.
      selectionLayers: [
        {
          start: 2,
          end: 4,
          color: "red",
          className: "cu02-verbatim-layer",
          hideCarets: false,
          hideTitle: true,
        },
      ],
      searchLayers: [],
    });
    await expect(page.locator("#layers .veRowView")).toBeVisible();
    const state = await readOnlyState(page, "layers");
    // The verbatim layer drew in the selection channel with its own class.
    expect(state.renderedSelectionLayers).toBeGreaterThanOrEqual(1);
    expect(await page.locator("#layers .cu02-verbatim-layer").count()).toBeGreaterThanOrEqual(1);
    // The mount stayed a frozen read-only view of its input snapshot.
    expect(state.inputSnapshotUnchanged).toBe(true);
    expect(state.selectionEvents).toEqual([]);
    expect(errors).toEqual([]);
  });
});
