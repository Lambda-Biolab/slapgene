import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type {
  HarnessAnnotationGeometry,
  HarnessMountRequest,
} from "../src/browser/harness-types.js";

const here = import.meta.dirname;
const packageRoot = join(here, "..");
const repoRoot = join(packageRoot, "../..");
const harnessUrl = pathToFileURL(join(packageRoot, "dist/browser/index.html")).href;
const artifactsDir = join(packageRoot, "artifacts");

const CIRCULAR_DOC = "doc-annotated-circular";
const LINEAR_DOC = "doc-annotated-linear";

async function openHarness(page: Page): Promise<void> {
  await page.goto(harnessUrl);
  await page.waitForFunction(() => window.__OVE_ADAPTER_HARNESS__?.ready === true);
}

async function mountSurface(page: Page, request: HarnessMountRequest): Promise<void> {
  await page.evaluate((input) => {
    window.__OVE_ADAPTER_HARNESS__!.mount(input);
  }, request);
}

async function geometry(page: Page, containerId: string): Promise<HarnessAnnotationGeometry> {
  return page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.annotationGeometry(id), containerId);
}

async function coreSelection(page: Page, containerId: string) {
  return page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.coreSelection(id), containerId);
}

interface ReadoutDom {
  readonly text: string;
  readonly kind: string | null;
  readonly length: string | null;
  readonly start: string | null;
  readonly end: string | null;
  readonly gcPercent: string | null;
  readonly caret: string | null;
  readonly source: string | null;
}

async function readoutDom(page: Page, containerId: string): Promise<ReadoutDom> {
  return page.evaluate((id) => {
    const element = document.querySelector<HTMLElement>(`#readout-${id}`);
    if (!element) {
      throw new Error(`missing readout for ${id}`);
    }
    const data = element.dataset;
    return {
      text: element.textContent ?? "",
      kind: data["kind"] ?? null,
      length: data["length"] ?? null,
      start: data["start"] ?? null,
      end: data["end"] ?? null,
      gcPercent: data["gcPercent"] ?? null,
      caret: data["caret"] ?? null,
      source: data["source"] ?? null,
    };
  }, containerId);
}

interface CirclePoint {
  readonly centerX: number;
  readonly centerY: number;
  readonly radius: number;
}

async function circlePoint(page: Page, containerId: string): Promise<CirclePoint> {
  const box = await page.locator(`#${containerId} circle.veHiddenAxis`).boundingBox();
  if (!box) {
    throw new Error(`missing circular axis for ${containerId}`);
  }
  return {
    centerX: box.x + box.width / 2,
    centerY: box.y + box.height / 2,
    radius: box.width / 2,
  };
}

/**
 * One primer arc's hatch is defined inside its own surface, named from the core
 * annotation id *and* the editor. Every mounted editor shares the core id, so an
 * unscoped pattern id resolves to another editor's definition and this surface
 * paints no hatch at all.
 */
async function expectPrimerHatchScoped(
  host: Locator,
  editorName: string | null,
  primerId: string,
): Promise<void> {
  const fill = await host.locator(`#${primerId}`).getAttribute("fill");
  const patternId = /^url\(#(.+)\)$/u.exec(fill ?? "")?.[1];
  expect(editorName).not.toBeNull();
  expect(patternId).toBe(`diagonalHatch-${editorName ?? ""}-${primerId}`);
  await expect(host.locator(`pattern[id="${patternId ?? ""}"]`)).toHaveCount(1);
}

/** Midpoint of a real SVG path, so a feature click is a genuine hit test. */
async function pathMidpoint(
  page: Page,
  containerId: string,
  titleFragment: string,
): Promise<{ readonly x: number; readonly y: number }> {
  const point = await page.evaluate(
    ([id, fragment]) => {
      const groups = [...document.querySelectorAll(`#${id} .veCircularViewFeature`)];
      const group = groups.find((element) =>
        (element.getAttribute("data-title") ?? "").includes(fragment),
      );
      const path = group?.querySelector("path");
      if (!path) {
        return null;
      }
      const local = path.getPointAtLength(path.getTotalLength() * 0.5);
      const svg = path.ownerSVGElement;
      if (!svg) {
        return null;
      }
      const point = svg.createSVGPoint();
      point.x = local.x;
      point.y = local.y;
      const matrix = path.getScreenCTM();
      if (!matrix) {
        return null;
      }
      const screen = point.matrixTransform(matrix);
      return { x: screen.x, y: screen.y };
    },
    [containerId, titleFragment] as const,
  );
  if (!point) {
    throw new Error(`no feature path matching ${titleFragment}`);
  }
  return point;
}

async function labelBoxes(
  page: Page,
  containerId: string,
): Promise<
  readonly {
    readonly text: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }[]
> {
  return page.evaluate((id) => {
    return [...document.querySelectorAll(`#${id} .veLabelText`)].map((element) => {
      const box = element.getBoundingClientRect();
      return {
        text: element.textContent ?? "",
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
      };
    });
  }, containerId);
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test.describe("R4a map and sequence geometry", () => {
  test("circular map renders the ruler, strand-aware arrows, wrap, primers and restriction labels", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mountSurface(page, {
      containerId: "map",
      fixture: "circular",
      panel: "circular",
      documentId: CIRCULAR_DOC,
      surfaceId: "geometry-map",
    });

    const host = page.locator("#map");
    await expect(host.locator(".veCircularView")).toBeVisible();
    await expect(host.locator(".circularViewSvg")).toBeVisible();

    // The circular ruler carries numbered ticks around the map.
    const axisNumbers = await host.locator(".veAxisNumber").allTextContents();
    expect(axisNumbers).toEqual(expect.arrayContaining(["60", "120", "180", "240"]));

    // Restriction sites: ticks plus named labels from OVE's own cutsite layer.
    expect(await host.locator(".veCutsite").count()).toBeGreaterThanOrEqual(3);
    const cutsiteLabels = await host.locator(".veLabelText.veCutsite").allTextContents();
    expect(cutsiteLabels).toEqual(expect.arrayContaining(["KpnI", "NdeI", "SacII"]));

    // Feature arrows: reverse locations are mirrored, forward/wrap locations are not.
    const featureTransforms = await host
      .locator(".veCircularViewFeature")
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("transform") ?? ""),
      );
    const mirrored = featureTransforms.filter((transform) => transform.includes("scale(-1,1)"));
    const forward = featureTransforms.filter(
      (transform) => transform.length > 0 && !transform.includes("scale(-1,1)"),
    );
    expect(mirrored.length).toBeGreaterThanOrEqual(2);
    expect(forward.length).toBeGreaterThanOrEqual(2);

    // The rendered OVE state keeps Core's wrap envelope and location members.
    const rendered = await geometry(page, "map");
    const wrap = rendered.features.find((feature) => feature.id === "feat-origin-spanner");
    expect(wrap).toMatchObject({
      start: 200,
      end: 39,
      forward: true,
      strand: 1,
      locations: [
        { start: 200, end: 239 },
        { start: 0, end: 39 },
      ],
    });
    const joined = rendered.features.find((feature) => feature.id === "feat-reverse-joined");
    expect(joined).toMatchObject({
      start: 121,
      end: 239,
      forward: false,
      strand: -1,
    });
    expect(joined?.locations).toEqual([
      { start: 201, end: 239 },
      { start: 121, end: 179 },
    ]);

    // Primer arcs: real hatched paths with the core IDs and opposite directions.
    // The hatch id carries the editor scope: every mounted surface shares the
    // core primer id, so an unscoped pattern id would resolve to another
    // editor's definition and the arc would paint no colour at all.
    const primers = rendered.primers;
    expect(primers.map((primer) => primer.id).sort()).toEqual(["primer-fwd", "primer-rev"]);
    expect(primers.find((primer) => primer.id === "primer-fwd")).toMatchObject({
      forward: true,
      strand: 1,
      start: 10,
      end: 29,
    });
    expect(primers.find((primer) => primer.id === "primer-rev")).toMatchObject({
      forward: false,
      strand: -1,
      start: 200,
      end: 219,
    });
    const editorName = await host.getAttribute("data-ove-editor-name");
    await expectPrimerHatchScoped(host, editorName, "primer-fwd");
    await expectPrimerHatchScoped(host, editorName, "primer-rev");

    // A primer click selects the primer annotation, not the plasmid span: the
    // arc carries the emphasis class and no base selection is drawn.
    await host.locator("#primer-fwd").dispatchEvent("click");
    await expect(host.locator("g.og-primer--selected #primer-fwd")).toHaveCount(1);
    await expect(host.locator(".veSelectionLayer")).toHaveCount(0);

    // Labels from features and primers keep their names exactly once.
    for (const name of [
      "test CDS",
      "origin spanner",
      "reverse joined CDS",
      "Fwd primer",
      "Rev primer",
    ]) {
      await expect(host.locator(".veLabelText", { hasText: name })).toHaveCount(1);
    }

    // OVE's label relaxer places every visible label without overlap.
    const boxes = await labelBoxes(page, "map");
    expect(boxes.length).toBeGreaterThanOrEqual(8);
    for (let left = 0; left < boxes.length; left += 1) {
      for (let right = left + 1; right < boxes.length; right += 1) {
        const a = boxes[left]!;
        const b = boxes[right]!;
        const overlapX = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
        const overlapY = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
        expect(overlapX > 0.5 && overlapY > 0.5, `labels ${a.text} and ${b.text} overlap`).toBe(
          false,
        );
      }
    }

    expect(pageErrors).toEqual([]);
  });

  test("map interactions drive core: caret, wrapped drag, feature click, zoom, rotation and read-out", async ({
    page,
  }) => {
    await openHarness(page);
    await mountSurface(page, {
      containerId: "map",
      fixture: "circular",
      panel: "circular",
      documentId: CIRCULAR_DOC,
      surfaceId: "interaction-map",
    });
    const host = page.locator("#map");
    await expect(host.locator(".veCircularView")).toBeVisible();

    // Click the empty interior at 12 o'clock: a caret, not a selection.
    const circle = await circlePoint(page, "map");
    await page.mouse.click(circle.centerX, circle.centerY - circle.radius * 0.4);
    await page.waitForTimeout(250);
    expect(await coreSelection(page, "map")).toMatchObject({
      documentId: CIRCULAR_DOC,
      surfaceId: "interaction-map",
      spans: [],
      caret: 0,
    });
    const caretReadout = await readoutDom(page, "map");
    expect(caretReadout).toMatchObject({ kind: "caret", caret: "0", source: "core-selection" });
    expect(caretReadout.text).toBe("Caret 1 = 0 bp");

    // Drag across the origin: the view reports two half-open spans and core owns them.
    await page.mouse.move(circle.centerX + circle.radius * 0.4, circle.centerY);
    await page.mouse.down();
    await page.waitForTimeout(50);
    await page.mouse.move(circle.centerX - circle.radius * 0.4, circle.centerY, { steps: 10 });
    await page.waitForTimeout(50);
    await page.mouse.up();
    await page.waitForTimeout(350);
    const wrapped = await coreSelection(page, "map");
    expect(wrapped.caret).toBeNull();
    expect(wrapped.spans).toHaveLength(2);
    expect(wrapped.spans[0]).toMatchObject({ kind: "range" });
    expect(wrapped.spans[1]).toMatchObject({ kind: "range" });
    const wrappedLength = wrapped.spans.reduce((total, span) => total + (span.end - span.start), 0);
    expect(wrappedLength).toBeGreaterThan(100);
    const wrappedReadout = await readoutDom(page, "map");
    expect(wrappedReadout.kind).toBe("wrapped");
    expect(Number(wrappedReadout.length)).toBe(wrappedLength);
    expect(wrappedReadout.text).toBe(
      `Wrapped ${wrapped.spans[0]!.start + 1}..${wrapped.spans[0]!.end} + ${wrapped.spans[1]!.start + 1}..${wrapped.spans[1]!.end} = ${wrappedLength} bp [${Number(wrappedReadout.gcPercent).toFixed(1)}% GC]`,
    );
    expect(await host.locator(".veSelectionLayer").count()).toBeGreaterThanOrEqual(1);

    // A real click on the CDS arc selects the whole feature through core.
    const midpoint = await pathMidpoint(page, "map", "test CDS");
    await page.mouse.click(midpoint.x, midpoint.y);
    await page.waitForTimeout(300);
    expect(await coreSelection(page, "map")).toMatchObject({
      spans: [{ kind: "range", start: 0, end: 90 }],
      caret: null,
    });
    const featureReadout = await readoutDom(page, "map");
    expect(featureReadout.kind).toBe("range");
    expect(featureReadout.length).toBe("90");
    // A single contiguous range also reports its selection Tm (#950); this
    // assertion owns the span, length and GC half of the read-out.
    expect(featureReadout.text).toMatch(
      /^1\.\.90 = 90 bp \[\d+\.\d% GC\](?: · Tm = \d+\.\d °C)?$/u,
    );

    // Zoom through the fork's real plus button changes the viewBox and the
    // visible label set; wheel over the map rotates the geometry.
    const viewBoxBefore = await host.locator(".circularViewSvg").getAttribute("viewBox");
    const labelsBefore = await host.locator(".veLabelText").count();
    await host.locator(".veZoomCircularSlider .bp3-icon-plus").click();
    await page.waitForTimeout(400);
    const viewBoxAfter = await host.locator(".circularViewSvg").getAttribute("viewBox");
    expect(viewBoxAfter).not.toBe(viewBoxBefore);
    expect(await host.locator(".veLabelText").count()).toBeLessThan(labelsBefore);

    const rotationBefore = await host
      .locator(".circularViewSvg > g")
      .evaluate((element) => element.getAttribute("style"));
    await page.mouse.move(circle.centerX, circle.centerY);
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(400);
    const rotationAfter = await host
      .locator(".circularViewSvg > g")
      .evaluate((element) => element.getAttribute("style"));
    expect(rotationAfter).not.toBe(rotationBefore);
    expect(rotationAfter).toContain("rotate(");
  });

  test("zoom and rotation survive an edit, undo, panel switch and document activation", async ({
    page,
  }) => {
    await openHarness(page);
    await mountSurface(page, {
      containerId: "map",
      fixture: "circular",
      panel: "circular",
      documentId: CIRCULAR_DOC,
      surfaceId: "state-map",
    });
    await mountSurface(page, {
      containerId: "other",
      fixture: "linear",
      panel: "sequence",
      documentId: LINEAR_DOC,
      surfaceId: "state-other",
    });
    const host = page.locator("#map");
    await expect(host.locator(".veCircularView")).toBeVisible();

    // Set a non-default zoom and rotation.
    await host.locator(".veZoomCircularSlider .bp3-icon-plus").click();
    const circle = await circlePoint(page, "map");
    await page.mouse.move(circle.centerX, circle.centerY);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(400);
    const viewBox = await host.locator(".circularViewSvg").getAttribute("viewBox");
    const rotation = await host
      .locator(".circularViewSvg > g")
      .evaluate((element) => element.getAttribute("style"));
    expect(viewBox).toBeTruthy();
    expect(rotation).toContain("rotate(");

    // An accepted core edit and its undo re-project the biology but not the view.
    const edited = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptInsert("map", 5, "GG"),
    );
    expect(edited.coreRevision).toBe(8);
    await page.waitForTimeout(300);
    expect(await host.locator(".circularViewSvg").getAttribute("viewBox")).toBe(viewBox);
    expect(
      await host
        .locator(".circularViewSvg > g")
        .evaluate((element) => element.getAttribute("style")),
    ).toBe(rotation);

    const undone = await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.attemptUndo("map"));
    expect(undone.coreRevision).toBe(9);
    await page.waitForTimeout(300);
    expect(await host.locator(".circularViewSvg").getAttribute("viewBox")).toBe(viewBox);
    expect(
      await host
        .locator(".circularViewSvg > g")
        .evaluate((element) => element.getAttribute("style")),
    ).toBe(rotation);

    // Switch this surface to the sequence panel and back: the Editor's retained
    // rotation/zoom state must come back unchanged.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.setPanel("map", "sequence"));
    await expect(host.locator(".veRowView")).toBeVisible();
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.setPanel("map", "circular"));
    await expect(host.locator(".veCircularView")).toBeVisible();
    expect(await host.locator(".circularViewSvg").getAttribute("viewBox")).toBe(viewBox);
    expect(
      await host
        .locator(".circularViewSvg > g")
        .evaluate((element) => element.getAttribute("style")),
    ).toBe(rotation);

    // Activating another document does not touch the mounted surface's view.
    await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.activateDocument("doc-annotated-linear"),
    );
    await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.activateDocument("doc-annotated-circular"),
    );
    expect(await host.locator(".circularViewSvg").getAttribute("viewBox")).toBe(viewBox);
    expect(
      await host
        .locator(".circularViewSvg > g")
        .evaluate((element) => element.getAttribute("style")),
    ).toBe(rotation);
  });

  test("sequence view renders ruler, both strands, core translation, strand-aware underlays and core read-out", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mountSurface(page, {
      containerId: "seq",
      fixture: "circular",
      panel: "sequence",
      documentId: CIRCULAR_DOC,
      surfaceId: "geometry-sequence",
    });
    const host = page.locator("#seq");
    await expect(host.locator(".veRowView")).toBeVisible();
    await expect(host.locator(".translationLayer")).toHaveCount(1);

    // Both strands with 5'/3' hints and a numbered ruler on each row.
    expect(await host.locator(".rowViewTextContainer").count()).toBeGreaterThanOrEqual(4);
    expect(await host.locator(".tg-prime-direction").count()).toBeGreaterThanOrEqual(2);
    const tickLabels = await host.locator("text[data-tick-mark]").allTextContents();
    expect(tickLabels.length).toBeGreaterThanOrEqual(8);
    expect(tickLabels).toEqual(expect.arrayContaining(["10", "100"]));
    expect(await host.locator(".veAxisTick").count()).toBe(tickLabels.length);

    // Restriction labels sit above the top strand.
    const cutsiteLabels = await host.locator(".veLabelText.veCutsiteLabel").allTextContents();
    expect(cutsiteLabels).toEqual(expect.arrayContaining(["KpnI", "NdeI", "SacII"]));

    // The translation is the single core translation, not a CDS-derived lane.
    const rendered = await geometry(page, "seq");
    expect(rendered.translations).toHaveLength(1);
    expect(rendered.translations[0]).toMatchObject({
      id: "trans-cds-circular",
      start: 0,
      end: 89,
      forward: true,
      strand: 1,
      aminoAcidSlots: 90,
      codonCount: 30,
    });
    const translationLetters = (
      await host.locator(".translationLayer text").allTextContents()
    ).join("");
    expect(translationLetters).toContain("MLIHR");
    expect(translationLetters).toContain("KLCFT");

    // Underlay geometry: each segment width is its base count times char width.
    const metrics = await page.evaluate(() => {
      const text = document.querySelector("#seq .rowViewTextContainer text");
      return {
        textWidth:
          document.querySelector("#seq .rowViewTextContainer")?.getBoundingClientRect().width ?? 0,
        bases: (text?.textContent ?? "").replace(/\s+/gu, "").length,
      };
    });
    expect(metrics.bases).toBeGreaterThan(0);
    const charWidth = metrics.textWidth / metrics.bases;
    const positioners = await page.evaluate(() =>
      [...document.querySelectorAll("#seq svg.veRowViewAnnotationPosition")].map((element) => {
        const svg = element as SVGElement;
        return {
          text: svg.querySelector("title")?.textContent ?? svg.textContent ?? "",
          left: parseFloat((svg as unknown as HTMLElement).style.left),
          width: parseFloat(svg.getAttribute("width") ?? "0"),
        };
      }),
    );
    const cdsSegments = positioners.filter((entry) => entry.text.includes("test CDS"));
    expect(cdsSegments).toHaveLength(1);
    expect(cdsSegments[0]!.left).toBeCloseTo(0, 0);
    expect(cdsSegments[0]!.width).toBeGreaterThan(88 * charWidth);
    expect(cdsSegments[0]!.width).toBeLessThan(92 * charWidth);
    const wrapSegments = [
      ...new Map(
        positioners
          .filter((entry) => entry.text.includes("origin spanner"))
          .map((entry) => [`${String(entry.left)}:${String(entry.width)}`, entry]),
      ).values(),
    ];
    expect(wrapSegments).toHaveLength(2);
    for (const segment of wrapSegments) {
      expect(segment.width).toBeGreaterThan(38 * charWidth);
      expect(segment.width).toBeLessThan(42 * charWidth);
    }

    // Forward and reverse underlays carry OVE's resolved direction classes.
    expect(await host.locator(".veRowViewFeature.ann-forward").count()).toBeGreaterThanOrEqual(2);
    expect(await host.locator(".veRowViewFeature.ann-reverse").count()).toBeGreaterThanOrEqual(2);
    expect(await host.locator(".veRowViewPrimer").count()).toBe(2);

    // Caret placement at a computed base position.
    const rowBox = await host.locator(".rowViewTextContainer").first().boundingBox();
    if (!rowBox) {
      throw new Error("missing row text container");
    }
    const baseY = rowBox.y + rowBox.height / 2;
    await page.mouse.click(rowBox.x + 5.5 * charWidth, baseY);
    await page.waitForTimeout(300);
    const caret = await coreSelection(page, "seq");
    expect(caret.spans).toEqual([]);
    expect(caret.caret).not.toBeNull();
    expect(caret.caret!).toBeGreaterThanOrEqual(5);
    expect(caret.caret!).toBeLessThanOrEqual(6);
    expect((await readoutDom(page, "seq")).kind).toBe("caret");

    // Drag-select residues 20..40 and read the result from core.
    await page.mouse.move(rowBox.x + 20.5 * charWidth, baseY);
    await page.mouse.down();
    await page.waitForTimeout(50);
    await page.mouse.move(rowBox.x + 40.5 * charWidth, baseY, { steps: 10 });
    await page.waitForTimeout(50);
    await page.mouse.up();
    await page.waitForTimeout(350);
    const selection = await coreSelection(page, "seq");
    expect(selection.spans).toHaveLength(1);
    expect(selection.spans[0]).toMatchObject({ kind: "range", start: 20 });
    expect(selection.spans[0]!.end).toBeGreaterThanOrEqual(40);
    expect(selection.spans[0]!.end).toBeLessThanOrEqual(41);
    const selectionReadout = await readoutDom(page, "seq");
    expect(selectionReadout.kind).toBe("range");
    expect(Number(selectionReadout.length)).toBe(
      selection.spans[0]!.end - selection.spans[0]!.start,
    );
    expect(await host.locator(".veSelectionLayer").count()).toBeGreaterThanOrEqual(1);

    expect(pageErrors).toEqual([]);
  });

  test("linear rail keeps feature/primer geometry, zoom and horizontal scroll across edit and undo", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mountSurface(page, {
      containerId: "rail",
      fixture: "circular",
      panel: "rail",
      documentId: CIRCULAR_DOC,
      surfaceId: "geometry-rail",
    });
    const host = page.locator("#rail");
    await expect(host.locator(".veLinearView")).toBeVisible();
    await expect(host.locator(".veZoomLinearSlider")).toBeVisible();

    // Same annotation geometry rules as the map.
    const rendered = await geometry(page, "rail");
    expect(
      rendered.features.find((feature) => feature.id === "feat-origin-spanner")?.locations,
    ).toEqual([
      { start: 200, end: 239 },
      { start: 0, end: 39 },
    ]);
    expect(rendered.features.find((feature) => feature.id === "feat-reverse-joined")?.forward).toBe(
      false,
    );
    expect(rendered.primers).toHaveLength(2);
    expect(await host.locator(".veRowViewFeature.ann-forward").count()).toBeGreaterThanOrEqual(2);
    expect(await host.locator(".veRowViewFeature.ann-reverse").count()).toBeGreaterThanOrEqual(2);
    expect(await host.locator(".veRowViewPrimer").count()).toBe(2);
    const cutsiteLabels = await host.locator(".veLabelText.veCutsiteLabel").allTextContents();
    expect(cutsiteLabels).toEqual(expect.arrayContaining(["KpnI", "NdeI", "SacII"]));

    // Zoom through the real plus button until the row overflows, then scroll.
    for (let step = 0; step < 6; step += 1) {
      await host.locator(".veZoomLinearSlider .bp3-icon-plus").click();
    }
    await page.waitForTimeout(500);
    await expect(host.locator(".veLinearView")).toHaveClass(/isLinViewZoomed/u);
    const before = await page.evaluate(() => {
      const wrapper = document.querySelector<HTMLElement>("#rail .veRowItemWrapper");
      const row = document.querySelector<HTMLElement>("#rail .veRowItem");
      if (!wrapper || !row) {
        throw new Error("rail row missing");
      }
      wrapper.scrollLeft = wrapper.scrollWidth - wrapper.clientWidth;
      return {
        scrollWidth: wrapper.scrollWidth,
        clientWidth: wrapper.clientWidth,
        scrollLeft: wrapper.scrollLeft,
        rowWidth: row.getBoundingClientRect().width,
      };
    });
    expect(before.scrollWidth).toBeGreaterThan(before.clientWidth);
    expect(before.scrollLeft).toBeGreaterThan(0);

    const edited = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptInsert("rail", 5, "GG"),
    );
    expect(edited.coreRevision).toBe(8);
    await page.waitForTimeout(400);
    const afterEdit = await page.evaluate(() => {
      const wrapper = document.querySelector<HTMLElement>("#rail .veRowItemWrapper");
      const row = document.querySelector<HTMLElement>("#rail .veRowItem");
      return {
        scrollLeft: wrapper?.scrollLeft ?? -1,
        rowWidth: row?.getBoundingClientRect().width ?? 0,
        zoomed: document
          .querySelector("#rail .veLinearView")
          ?.classList.contains("isLinViewZoomed"),
      };
    });
    expect(afterEdit.scrollLeft).toBe(before.scrollLeft);
    expect(afterEdit.rowWidth).toBeGreaterThan(before.rowWidth);
    expect(afterEdit.zoomed).toBe(true);

    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.attemptUndo("rail"));
    await page.waitForTimeout(400);
    const afterUndo = await page.evaluate(() => {
      const wrapper = document.querySelector<HTMLElement>("#rail .veRowItemWrapper");
      const row = document.querySelector<HTMLElement>("#rail .veRowItem");
      return {
        scrollLeft: wrapper?.scrollLeft ?? -1,
        rowWidth: row?.getBoundingClientRect().width ?? 0,
        zoomed: document
          .querySelector("#rail .veLinearView")
          ?.classList.contains("isLinViewZoomed"),
      };
    });
    expect(afterUndo.scrollLeft).toBe(before.scrollLeft);
    expect(afterUndo.rowWidth).toBeCloseTo(before.rowWidth, 1);
    expect(afterUndo.zoomed).toBe(true);

    expect(pageErrors).toEqual([]);
  });

  test("captures map, sequence and linear geometry with recorded conditions", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 1100 });
    await openHarness(page);

    await mountSurface(page, {
      containerId: "capture-map",
      fixture: "circular",
      panel: "circular",
      documentId: CIRCULAR_DOC,
      surfaceId: "capture-map",
    });
    await mountSurface(page, {
      containerId: "capture-sequence",
      fixture: "circular",
      panel: "sequence",
      documentId: CIRCULAR_DOC,
      surfaceId: "capture-sequence",
    });
    await mountSurface(page, {
      containerId: "capture-rail",
      fixture: "circular",
      panel: "rail",
      documentId: CIRCULAR_DOC,
      surfaceId: "capture-rail",
    });
    await expect(page.locator("#capture-map .veCircularView")).toBeVisible();
    await expect(page.locator("#capture-sequence .veRowView")).toBeVisible();
    await expect(page.locator("#capture-rail .veLinearView")).toBeVisible();
    await expect(page.locator("#capture-sequence .translationLayer")).toHaveCount(1);
    await page.waitForTimeout(500);

    mkdirSync(artifactsDir, { recursive: true });

    // Sequence capture: a core-owned range selection and its read-out.
    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("capture-sequence", {
        kind: "ranges",
        spans: [{ kind: "range", start: 10, end: 20 }],
      });
    });
    await page.waitForTimeout(300);
    expect((await readoutDom(page, "capture-sequence")).text).toMatch(
      /^11\.\.20 = 10 bp \[50\.0% GC\](?: · Tm = \d+\.\d °C)?$/u,
    );

    // Rail capture: zoomed and scrolled through the real controls.
    for (let step = 0; step < 6; step += 1) {
      await page.locator("#capture-rail .veZoomLinearSlider .bp3-icon-plus").click();
    }
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      const wrapper = document.querySelector<HTMLElement>("#capture-rail .veRowItemWrapper");
      if (wrapper) {
        wrapper.scrollLeft = Math.round((wrapper.scrollWidth - wrapper.clientWidth) / 2);
      }
    });
    await page.waitForTimeout(200);

    // Rotated map: the wrap, arrows and labels follow the rotation.
    const mapDefaultState = await page.evaluate(() => {
      const svg = document.querySelector("#capture-map .circularViewSvg");
      const group = document.querySelector("#capture-map .circularViewSvg > g");
      return {
        viewBox: svg?.getAttribute("viewBox") ?? null,
        rotationStyle: group?.getAttribute("style") ?? null,
        labelCount: document.querySelectorAll("#capture-map .veLabelText").length,
      };
    });
    await page
      .locator("#card-capture-map")
      .screenshot({ path: join(artifactsDir, "r4a-map-circular.png") });

    const circle = await circlePoint(page, "capture-map");
    await page.mouse.move(circle.centerX, circle.centerY);
    await page.mouse.wheel(0, 160);
    await page.waitForTimeout(400);
    const mapRotatedState = await page.evaluate(() => {
      const svg = document.querySelector("#capture-map .circularViewSvg");
      const group = document.querySelector("#capture-map .circularViewSvg > g");
      return {
        viewBox: svg?.getAttribute("viewBox") ?? null,
        rotationStyle: group?.getAttribute("style") ?? null,
        labelCount: document.querySelectorAll("#capture-map .veLabelText").length,
      };
    });

    await page
      .locator("#card-capture-map")
      .screenshot({ path: join(artifactsDir, "r4a-map-rotated.png") });
    await page
      .locator("#card-capture-sequence")
      .screenshot({ path: join(artifactsDir, "r4a-sequence.png") });
    await page
      .locator("#card-capture-rail")
      .screenshot({ path: join(artifactsDir, "r4a-linear-rail.png") });

    const captures = {
      map: {
        path: "artifacts/r4a-map-circular.png",
        scenario: "circular-240bp-3-features-2-primers-3-restriction-labels",
      },
      mapRotated: {
        path: "artifacts/r4a-map-rotated.png",
        scenario: "circular map after a wheel rotation",
      },
      sequence: {
        path: "artifacts/r4a-sequence.png",
        scenario: "graphical sequence, core translation lane, 11..20 core selection",
      },
      rail: {
        path: "artifacts/r4a-linear-rail.png",
        scenario: "linear row after six zoom steps and a horizontal scroll",
      },
    } as const;

    const buildMeta = JSON.parse(
      readFileSync(join(packageRoot, "dist/browser/build-meta.json"), "utf8"),
    ) as { ovePin: string; reactRuntimeVersion: string; oveInputModules: number };
    const source = JSON.parse(
      readFileSync(join(packageRoot, "dist/browser/conditions-source.json"), "utf8"),
    ) as { fixtures: Record<"circular" | "linear", { path: string; sha256: string }> };
    const mainBundle = readFileSync(join(packageRoot, "dist/browser/main.js"));
    const browserVersion = page.context().browser()?.version() ?? "unknown";
    const railState = await page.evaluate(() => {
      const wrapper = document.querySelector<HTMLElement>("#capture-rail .veRowItemWrapper");
      return {
        zoomed: document
          .querySelector("#capture-rail .veLinearView")
          ?.classList.contains("isLinViewZoomed"),
        scrollLeft: wrapper?.scrollLeft ?? null,
        scrollWidth: wrapper?.scrollWidth ?? null,
        clientWidth: wrapper?.clientWidth ?? null,
      };
    });
    const conditions = {
      kind: "r4a-geometry-capture-conditions",
      note: "Structural geometry evidence only. None of the 92 approved SnapGene 8.2.2 captures has recorded comparison conditions, so no pixel or STRONG parity claim is made.",
      product: "OpenGene 2 rewrite",
      slice: "R4a",
      adapterVersion: JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"))
        .version as string,
      buildId: createHash("sha256").update(mainBundle).digest("hex").slice(0, 16),
      ovePin: buildMeta.ovePin,
      oveInputModules: buildMeta.oveInputModules,
      reactVersion: buildMeta.reactRuntimeVersion,
      backend: "direct-react-browser-harness",
      platform: process.platform,
      platformVersion: execFileSync("uname", ["-srm"], { encoding: "utf8" }).trim(),
      browser: `chromium ${browserVersion}`,
      theme: "light",
      viewportPx: [1400, 1100],
      deviceScaleFactor: await page.evaluate(() => window.devicePixelRatio),
      captureMethod: "playwright-element-screenshot",
      documentFixture: source.fixtures.circular.path,
      documentFixtureSha256: source.fixtures.circular.sha256,
      surfaces: ["map", "sequence", "rail"],
      captures: {
        map: {
          path: captures.map.path,
          sha256: sha256(join(packageRoot, captures.map.path)),
          panel: "circular",
          scenario: captures.map.scenario,
          state: mapDefaultState,
        },
        mapRotated: {
          path: captures.mapRotated.path,
          sha256: sha256(join(packageRoot, captures.mapRotated.path)),
          panel: "circular",
          scenario: captures.mapRotated.scenario,
          state: mapRotatedState,
        },
        sequence: {
          path: captures.sequence.path,
          sha256: sha256(join(packageRoot, captures.sequence.path)),
          panel: "sequence",
          scenario: captures.sequence.scenario,
          state: await page.evaluate(() =>
            window.__OVE_ADAPTER_HARNESS__!.annotationGeometry("capture-sequence"),
          ),
        },
        rail: {
          path: captures.rail.path,
          sha256: sha256(join(packageRoot, captures.rail.path)),
          panel: "rail",
          scenario: captures.rail.scenario,
          state: railState,
        },
      },
    };
    writeFileSync(
      join(artifactsDir, "capture-conditions-r4a.json"),
      `${JSON.stringify(conditions, null, 2)}\n`,
    );

    for (const value of Object.values(captures)) {
      expect(existsSync(join(packageRoot, value.path))).toBe(true);
    }
    expect(conditions.buildId).toMatch(/^[0-9a-f]{16}$/u);
    expect(conditions.documentFixtureSha256).toBe(
      sha256(join(repoRoot, conditions.documentFixture)),
    );
    expect(conditions.captures.map.sha256).not.toBe(conditions.captures.sequence.sha256);
    expect(conditions.captures.rail.state.zoomed).toBe(true);
    expect(conditions.captures.rail.state.scrollLeft).toBeGreaterThan(0);
    expect(conditions.captures.mapRotated.state.rotationStyle).not.toBe(
      conditions.captures.map.state.rotationStyle,
    );
    expect(conditions.captures.mapRotated.state.labelCount).toBe(
      conditions.captures.map.state.labelCount,
    );
    expect(conditions.captures.map.state.rotationStyle).toMatch(/rotate\(360deg\)/u);
  });
});
