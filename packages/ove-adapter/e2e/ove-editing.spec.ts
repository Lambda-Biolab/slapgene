import { expect, test, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

import type { HarnessMountRequest } from "../src/browser/harness-types.js";

const here = import.meta.dirname;
const packageRoot = join(here, "..");
const harnessUrl = pathToFileURL(join(packageRoot, "dist/browser/index.html")).href;

async function openHarness(page: Page): Promise<void> {
  await page.goto(harnessUrl);
  await page.waitForFunction(() => window.__OVE_ADAPTER_HARNESS__?.ready === true);
}

async function mount(page: Page, request: HarnessMountRequest): Promise<void> {
  await page.evaluate((input) => {
    const api = window.__OVE_ADAPTER_HARNESS__;
    if (!api) {
      throw new Error("harness not installed");
    }
    api.mount(input);
  }, request);
}

async function state(page: Page, containerId: string) {
  return page.evaluate((id) => {
    const api = window.__OVE_ADAPTER_HARNESS__;
    if (!api) {
      throw new Error("harness not installed");
    }
    return api.state(id);
  }, containerId);
}

async function snapshot(page: Page, containerId: string) {
  return page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.storeSnapshot(id), containerId);
}

async function coreDocument(page: Page, containerId: string) {
  return page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.coreDocument(id), containerId);
}

async function coreHistory(page: Page, containerId: string) {
  return page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.coreHistory(id), containerId);
}

async function diagnosticCodes(page: Page): Promise<string[]> {
  return (await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.diagnostics())).map(
    (diagnostic) => diagnostic.code,
  );
}

async function rowText(page: Page, containerId: string): Promise<string> {
  const text = await page.locator(`#${containerId} .veRowView`).textContent();
  return (text ?? "").replace(/\s+/gu, "");
}

async function focusHotkeys(page: Page, containerId: string): Promise<void> {
  await page.locator(`#${containerId} .veVectorInteractionWrapper`).focus();
}

function withoutRevision<T extends { readonly revision: number }>(
  document: T,
): Omit<T, "revision"> {
  const { revision: _revision, ...rest } = document;
  return rest;
}

test.describe("R2a OVE gestures through the core command sink", () => {
  test("deleting a base in the sequence view changes real DOM and one core revision", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "edit-row",
      fixture: "circular",
      panel: "sequence",
      documentId: "doc-annotated-circular",
      surfaceId: "edit-row",
    });
    await expect(page.locator("#edit-row .veRowView")).toBeVisible();
    // Editability is proven by the mutation below, not by OVE's status-bar
    // read-out: the shell owns the chrome, so the adapter hides that bar (#779)
    // and only its absence can be asserted here.
    await expect(page.locator("#edit-row .veStatusBar")).toHaveCount(0);

    const before = await coreDocument(page, "edit-row");
    const beforeText = await rowText(page, "edit-row");
    expect(beforeText).toContain(before.residues.slice(0, 80));
    expect((await coreHistory(page, "edit-row")).eventCount).toBe(1);

    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("edit-row", { kind: "caret", position: 5 });
    });
    await focusHotkeys(page, "edit-row");
    await page.keyboard.press("Delete");

    const after = await snapshot(page, "edit-row");
    const expected = `${before.residues.slice(0, 4)}${before.residues.slice(5)}`;
    expect(after.sequence).toBe(expected);
    expect(after.size).toBe(before.residues.length - 1);
    expect(after.coreRevision).toBe(before.revision + 1);
    expect(after.coreHistoryEvents).toBe(2);
    expect(after.historyPast).toBe(0);
    expect(after.historyFuture).toBe(0);

    // The biological state is read back from core, not from the local payload.
    const core = await coreDocument(page, "edit-row");
    expect(core.residues).toBe(expected);
    expect(core.editMarkers).toEqual([
      { kind: "deletion", span: { kind: "caret", start: 4, end: 4 } },
    ]);
    // Real DOM: the first row's residue run changed with the edit.
    const afterText = await rowText(page, "edit-row");
    expect(afterText).toContain(expected.slice(0, 80));
    expect(afterText).not.toContain(before.residues.slice(0, 80));
    expect(pageErrors).toEqual([]);
  });

  test("deleting a range across a feature surfaces the core remap diagnostics", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "remap-row",
      fixture: "circular",
      panel: "sequence",
      documentId: "doc-annotated-circular",
      surfaceId: "remap-row",
    });
    await expect(page.locator("#remap-row .veRowView")).toBeVisible();
    const deletedFeatureLabel = page.locator("#remap-row .veLabelText", { hasText: "test CDS" });
    await expect(deletedFeatureLabel.first()).toBeVisible();
    const featuresBefore = await page.locator("#remap-row .veRowViewFeature").count();
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.resetDiagnostics());

    // feat-cds-circular occupies [0, 90); deleting it must not silently move it.
    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("remap-row", {
        kind: "ranges",
        spans: [{ kind: "range", start: 0, end: 90 }],
      });
    });
    await focusHotkeys(page, "remap-row");
    await page.keyboard.press("Delete");

    const after = await snapshot(page, "remap-row");
    expect(after.coreRevision).toBe(8);
    expect(after.coreHistoryEvents).toBe(2);
    expect(after.size).toBe(150);
    const codes = await diagnosticCodes(page);
    expect(codes).toContain("editing.feature-dropped");
    expect(codes).toContain("editing.location-degraded");

    const core = await coreDocument(page, "remap-row");
    expect(core.features.map((feature) => feature.id)).not.toContain("feat-cds-circular");
    expect(core.features.map((feature) => feature.id)).toContain("feat-origin-spanner");
    const spanner = core.features.find((feature) => feature.id === "feat-origin-spanner");
    expect(spanner?.location.kind).toBe("single");

    await expect(page.locator("#remap-row .veLabelText", { hasText: "test CDS" })).toHaveCount(0);
    expect(await page.locator("#remap-row .veRowViewFeature").count()).toBeLessThan(featuresBefore);
    expect(pageErrors).toEqual([]);
  });

  test("inserting at an explicit caret anchor on a circular document keeps one revision", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "insert-row",
      fixture: "circular",
      panel: "sequence",
      documentId: "doc-annotated-circular",
      surfaceId: "insert-row",
    });
    await expect(page.locator("#insert-row .veRowView")).toBeVisible();

    const before = await coreDocument(page, "insert-row");
    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("insert-row", { kind: "caret", position: 30 });
    });
    await focusHotkeys(page, "insert-row");
    await page.keyboard.press("A");
    const input = page.locator("#sequenceInputBubble input");
    await expect(input).toBeFocused();
    await input.fill("GG");
    await input.press("Enter");

    const expected = `${before.residues.slice(0, 30)}GG${before.residues.slice(30)}`;
    const after = await snapshot(page, "insert-row");
    expect(after.sequence).toBe(expected);
    expect(after.size).toBe(before.residues.length + 2);
    expect(after.coreRevision).toBe(before.revision + 1);
    expect(after.coreHistoryEvents).toBe(2);
    expect(after.historyPast).toBe(0);
    expect(after.circular).toBe(true);

    const core = await coreDocument(page, "insert-row");
    expect(core.residues).toBe(expected);
    expect(core.editMarkers).toEqual([
      { kind: "insertion", span: { kind: "range", start: 30, end: 32 } },
    ]);
    const row = await rowText(page, "insert-row");
    expect(row).toContain(expected.slice(0, 80));
    expect(row).not.toContain(before.residues.slice(0, 80));
    expect(pageErrors).toEqual([]);
  });

  test("undo restores complete biology, redo restores it, and a new edit invalidates redo", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "undo-row",
      fixture: "circular",
      panel: "sequence",
      documentId: "doc-annotated-circular",
      surfaceId: "undo-row",
    });
    await expect(page.locator("#undo-row .veRowView")).toBeVisible();

    const before = await coreDocument(page, "undo-row");
    const beforeText = await rowText(page, "undo-row");
    const historyBefore = await coreHistory(page, "undo-row");

    const edited = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptInsert("undo-row", 12, "GG"),
    );
    const afterEdit = await coreDocument(page, "undo-row");
    expect(edited.coreRevision).toBe(before.revision + 1);
    expect(edited.coreHistoryEvents).toBe(historyBefore.eventCount + 1);
    const afterEditText = await rowText(page, "undo-row");
    expect(afterEditText).not.toBe(beforeText);

    const undo = await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.attemptUndo("undo-row"));
    const afterUndo = await coreDocument(page, "undo-row");
    expect(withoutRevision(afterUndo)).toEqual(withoutRevision(before));
    expect(undo.sequence).toBe(before.residues);
    expect(undo.coreCanRedo).toBe(true);
    expect(undo.coreHistoryEvents).toBe(historyBefore.eventCount + 2);
    expect(undo.historyPast).toBe(0);
    expect(await rowText(page, "undo-row")).toBe(beforeText);

    const redo = await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.attemptRedo("undo-row"));
    const afterRedo = await coreDocument(page, "undo-row");
    expect(withoutRevision(afterRedo)).toEqual(withoutRevision(afterEdit));
    expect(redo.sequence).toBe(afterEdit.residues);
    expect(redo.coreCanRedo).toBe(false);
    expect(await rowText(page, "undo-row")).toBe(afterEditText);

    // Undo again, then branch with a new edit: redo must be gone.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.attemptUndo("undo-row"));
    const undone = await coreHistory(page, "undo-row");
    expect(undone.canRedo).toBe(true);
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.attemptInsert("undo-row", 0, "TT"));
    const branched = await coreHistory(page, "undo-row");
    expect(branched.canRedo).toBe(false);
    expect(branched.revision).toBe(undone.revision + 1);
    const redoRejected = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptRedo("undo-row"),
    );
    expect(redoRejected.coreCanRedo).toBe(false);
    expect(redoRejected.sequence).toBe(`TT${before.residues}`);
    expect(redoRejected.historyPast).toBe(0);
    expect(await diagnosticCodes(page)).toContain("authority.redo-empty");

    // History grew by one event per edit/undo/redo, never by a local OVE stack.
    const historyAfter = await coreHistory(page, "undo-row");
    expect(historyAfter.eventCount).toBeGreaterThan(historyBefore.eventCount);
    expect(historyAfter.branchCount).toBe(1);
    expect(pageErrors).toEqual([]);
  });

  test("two surfaces of one document agree after an edit while selection stays independent", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "pair-map",
      fixture: "circular",
      panel: "circular",
      documentId: "doc-annotated-circular",
      surfaceId: "pair-map",
    });
    await mount(page, {
      containerId: "pair-row",
      fixture: "circular",
      panel: "sequence",
      documentId: "doc-annotated-circular",
      surfaceId: "pair-row",
    });
    await expect(page.locator("#pair-map .veCircularView")).toBeVisible();
    await expect(page.locator("#pair-row .veRowView")).toBeVisible();

    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("pair-map", {
        kind: "ranges",
        spans: [{ kind: "range", start: 10, end: 20 }],
      });
      window.__OVE_ADAPTER_HARNESS__!.setSelection("pair-row", { kind: "caret", position: 3 });
    });
    expect((await state(page, "pair-map")).selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 10, end: 20 }],
    });
    expect((await state(page, "pair-row")).selection).toEqual({ kind: "caret", position: 3 });
    const mapCoreSelection = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.coreSelection("pair-map"),
    );
    const rowCoreSelection = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.coreSelection("pair-row"),
    );
    expect(mapCoreSelection.spans).toEqual([{ kind: "range", start: 10, end: 20 }]);
    expect(rowCoreSelection.caret).toBe(3);

    const mapBefore = await snapshot(page, "pair-map");
    const rowBefore = await snapshot(page, "pair-row");
    expect(mapBefore.sequence).toBe(rowBefore.sequence);

    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.attemptInsert("pair-row", 6, "GG"));

    const mapAfter = await snapshot(page, "pair-map");
    const rowAfter = await snapshot(page, "pair-row");
    expect(mapAfter.sequence).toBe(rowAfter.sequence);
    expect(mapAfter.featureIds).toEqual(rowAfter.featureIds);
    expect(mapAfter.primerIds).toEqual(rowAfter.primerIds);
    expect(mapAfter.coreRevision).toBe(8);
    expect(rowAfter.coreRevision).toBe(8);
    expect((await coreHistory(page, "pair-map")).eventCount).toBe(2);

    // Both real views changed and the independent view selections survived.
    await expect(page.locator("#pair-map .veCircularView")).toContainText("End: 242");
    expect(await rowText(page, "pair-row")).toContain(rowAfter.sequence.slice(0, 80));
    expect((await state(page, "pair-map")).selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 10, end: 20 }],
    });
    expect((await state(page, "pair-row")).selection).toEqual({ kind: "caret", position: 3 });
    expect(pageErrors).toEqual([]);
  });
});
