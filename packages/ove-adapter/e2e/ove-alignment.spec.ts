import { expect, test, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

import type { HarnessAlignmentRequest, HarnessMountRequest } from "../src/browser/harness-types.js";

/**
 * G11a: the adapter mounts OVE's own AlignmentView for a reference + Sanger
 * trace run. The harness supplies the gapped strings a real pairwise-alignment
 * call returns; the projection and OVE's reducers do the rest.
 */
const here = import.meta.dirname;
const packageRoot = join(here, "..");
const harnessUrl = pathToFileURL(join(packageRoot, "dist/browser/index.html")).href;

const CONTAINER = "alignment";

async function openHarness(page: Page): Promise<void> {
  await page.goto(harnessUrl);
  await page.waitForFunction(() => window.__OVE_ADAPTER_HARNESS__?.ready === true);
}

async function mount(page: Page, request: HarnessMountRequest): Promise<void> {
  await page.evaluate((input) => {
    const api = window.__OVE_ADAPTER_HARNESS__;
    if (!api) throw new Error("harness not installed");
    api.mount(input);
  }, request);
}

async function referenceFacts(page: Page): Promise<{ residues: string; name: string }> {
  return page.evaluate(() => {
    const api = window.__OVE_ADAPTER_HARNESS__;
    if (!api) throw new Error("harness not installed");
    const document = api.documents().circular;
    return { residues: document.residues, name: document.name };
  });
}

async function showAlignment(page: Page, request: HarnessAlignmentRequest) {
  return page.evaluate(
    (input) => {
      const api = window.__OVE_ADAPTER_HARNESS__;
      if (!api) throw new Error("harness not installed");
      return api.showAlignment(input.containerId, input.request);
    },
    { containerId: CONTAINER, request },
  );
}

async function alignmentState(page: Page) {
  return page.evaluate((id) => {
    const api = window.__OVE_ADAPTER_HARNESS__;
    if (!api) throw new Error("harness not installed");
    return api.alignmentState(id);
  }, CONTAINER);
}

test.describe("OVE alignment view mount", () => {
  test("shows a reference and a Sanger read as two alignment tracks with mismatch layers", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: CONTAINER,
      fixture: "circular",
      panel: "circular",
      documentId: "doc-annotated-circular",
      surfaceId: "surface-alignment",
    });
    const host = page.locator(`#${CONTAINER}`);
    await expect(host.locator(".veCircularView")).toBeVisible();
    const baseline = await page.evaluate((id) => {
      const api = window.__OVE_ADAPTER_HARNESS__;
      if (!api) throw new Error("harness not installed");
      const state = api.state(id);
      return { revision: state.revision, historyEvents: state.historyEvents };
    }, CONTAINER);

    const reference = await referenceFacts(page);
    const referenceStart = 100;
    const referenceEnd = 130;
    const target = reference.residues.slice(referenceStart, referenceEnd);
    const replacement = target.charAt(10) === "A" ? "C" : "A";
    const query = `${target.slice(0, 10)}${replacement}${target.slice(11)}`;
    expect(query).toHaveLength(target.length);
    expect(query).not.toBe(target);

    const request: HarnessAlignmentRequest = {
      runId: "sanger-run-1",
      readName: "read-1.ab1",
      reference: "circular",
      read: {
        target,
        query,
        referenceStart,
        referenceEnd,
        orientation: "forward",
        trimmedStart: 0,
        trimmedEnd: 0,
      },
    };
    const result = await showAlignment(page, request);
    expect(result).toEqual({ ok: true, code: null, message: null });

    // The fork's own view, not a second row table.
    await expect(host.locator(".alignmentView")).toBeVisible();
    await expect(host.locator(".alignmentViewTrackContainer")).toHaveCount(2);
    const names = await host
      .locator(".alignmentTrackName")
      .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-title")));
    expect(names).toEqual([reference.name, "read-1.ab1"]);
    expect(await host.locator(".veAlignmentMismatch").count()).toBeGreaterThan(0);

    const state = await alignmentState(page);
    // OVE's own UPSERT_ALIGNMENT_RUN invariant check accepted both rows.
    expect(state.hasError).toBeNull();
    expect(state.alignmentIds).toEqual(["sanger-run-1"]);
    expect(state.trackNames).toEqual([reference.name, "read-1.ab1"]);
    expect(state.gappedLengths).toEqual([reference.residues.length, reference.residues.length]);
    expect(state.panelIds).toContain("sanger-run-1");
    expect(state.panelIds).toContain("circular");
    // A run is a view: no revision, no History.
    expect(state.revision).toBe(baseline.revision);
    expect(state.historyEvents).toBe(baseline.historyEvents);

    // A selection update must not close the alignment tab: the guard keeps
    // every panel entry and only attaches layers to the panel this mount owns.
    await page.evaluate((id) => {
      const api = window.__OVE_ADAPTER_HARNESS__;
      if (!api) throw new Error("harness not installed");
      api.setSelection(id, { kind: "ranges", spans: [{ kind: "range", start: 5, end: 15 }] });
    }, CONTAINER);
    await expect(host.locator(".alignmentView")).toBeVisible();
    const afterSelection = await alignmentState(page);
    expect(afterSelection.panelIds).toEqual(["sanger-run-1", "circular"]);
    expect(afterSelection.activePanelIds).toEqual(["sanger-run-1"]);
    expect(afterSelection.revision).toBe(baseline.revision);
    expect(afterSelection.historyEvents).toBe(baseline.historyEvents);
    expect(pageErrors).toEqual([]);

    // Closing the tab returns to the map and still changes no document state.
    await host.locator(".veTabActive .ve-clickable").click();
    await expect(host.locator(".alignmentView")).toHaveCount(0);
    await expect(host.locator(".veCircularView")).toBeVisible();
    const closed = await alignmentState(page);
    expect(closed.panelIds).toEqual(["circular"]);
    expect(closed.revision).toBe(baseline.revision);
    expect(closed.historyEvents).toBe(baseline.historyEvents);
  });

  test("refuses a run whose aligned segment does not match the reference", async ({ page }) => {
    await openHarness(page);
    await mount(page, {
      containerId: CONTAINER,
      fixture: "circular",
      panel: "circular",
      documentId: "doc-annotated-circular",
      surfaceId: "surface-alignment",
    });
    const reference = await referenceFacts(page);
    const target = reference.residues.slice(0, 12);
    const request: HarnessAlignmentRequest = {
      runId: "sanger-run-wrong",
      readName: "read-2.ab1",
      reference: "circular",
      read: {
        target: "T".repeat(target.length),
        query: "T".repeat(target.length),
        referenceStart: 0,
        referenceEnd: target.length,
        orientation: "forward",
        trimmedStart: 0,
        trimmedEnd: 0,
      },
    };
    const result = await showAlignment(page, request);
    expect(result).toMatchObject({ ok: false, code: "adapter.alignment-reference-mismatch" });
    await expect(page.locator(`#${CONTAINER}`).locator(".alignmentView")).toHaveCount(0);
  });
});
