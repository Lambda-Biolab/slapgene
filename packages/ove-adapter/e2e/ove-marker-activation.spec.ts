/**
 * CU11: one pointer gesture on an already-drawn marker layer, proven in the
 * pinned fork's real DOM.
 *
 * The hypothesis this spec exists to settle: the pinned `CircularView` and
 * `RowItem` give an ordinary extra selection layer no click callback, and both
 * real caret renderers stop a caret click from bubbling, but both renderers
 * pass the layer's `className` through to the marker group / row `div` and to
 * both caret elements. So the only gesture an app can receive is a
 * capture-phase click at a scoped boundary, and the only identity it can carry
 * is the class token the app minted for the marker it already draws.
 *
 * The spec drives that DOM as a browser user would: real `page.mouse.click` at
 * a point proven by `elementFromPoint` to land on the drawn marker. A small
 * recorder mirrors the production listener's two decisions (capture first,
 * resolve from the current token map) so the ordering and the identity are
 * observable; the production helper's own decisions are pinned by
 * `test/marker-activation.test.ts`.
 */
import { expect, test, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

import type { HarnessReadOnlyMountRequest } from "../src/browser/harness-types.js";
import { activateMarkerLayers } from "../src/marker-activation.js";

const packageRoot = join(import.meta.dirname, "..");
const harnessUrl = pathToFileURL(join(packageRoot, "dist/browser/index.html")).href;

/**
 * The class prefix the production stylesheet selects on. Pinned here as the
 * rendered contract (the module does not export it); the exact per-preview
 * tokens are derived from the real assignment below.
 */
const MARKER_PREFIX = "og-map-marker--";

const CIRCULAR = {
  fixture: "circular",
  documentId: "doc-annotated-circular",
  host: "marker-circular",
} as const;
const LINEAR = {
  fixture: "linear",
  documentId: "doc-annotated-linear",
  host: "marker-linear",
} as const;

const NO_ANNOTATIONS = {
  features: false,
  primers: false,
  cutsites: false,
  translations: false,
  orfs: false,
  warnings: false,
  axis: true,
  axisNumbers: true,
} as const;

interface MarkerCase {
  readonly id: string;
  readonly token: string;
  readonly layer: Readonly<Record<string, unknown>>;
}

/** The token class on one assigned layer, or a loud failure. */
function tokenOf(layer: Readonly<Record<string, unknown>>): string {
  const className = typeof layer["className"] === "string" ? layer["className"] : "";
  const token = className.split(" ").find((entry) => entry.startsWith(MARKER_PREFIX));
  if (token === undefined) throw new Error("the adapter minted no marker token");
  return token;
}

/** The real adapter assignment for two probes under one preview scope. */
function markerCases(scope: string): readonly MarkerCase[] {
  const probes = [
    { id: "probe-a", start: 100 },
    { id: "probe-b", start: 500 },
  ] as const;
  const assigned = activateMarkerLayers(
    probes.map((probe) => ({
      id: probe.id,
      layer: {
        start: probe.start,
        end: probe.start,
        color: probe.id === "probe-a" ? "#ff0000" : "#00ff00",
        className: `probe-marker--${probe.id}`,
        hideCarets: false,
        hideTitle: true,
      },
    })),
    scope,
  );
  return probes.map((probe, index) => ({
    id: probe.id,
    token: tokenOf(assigned.layers[index] ?? {}),
    layer: assigned.layers[index] ?? {},
  }));
}

async function openHarness(page: Page): Promise<void> {
  await page.goto(harnessUrl);
  await page.waitForFunction(() => window.__OVE_ADAPTER_HARNESS__?.ready === true);
}

/**
 * Mirror the production interaction stylesheet: it is scoped to the opted-in
 * preview (`.static-map-preview--markers`) and makes the fork views passive
 * before re-enabling the minted marker subtree.
 */
async function installInteractionStyles(page: Page, host: string): Promise<void> {
  await page.addStyleTag({
    content:
      `#${host}{pointer-events:none;user-select:none}` +
      `#${host}.static-map-preview--markers .veCircularView,` +
      `#${host}.static-map-preview--markers .veLinearView{pointer-events:none}` +
      `#${host}.static-map-preview--markers [class*="${MARKER_PREFIX}"],` +
      `#${host}.static-map-preview--markers [class*="${MARKER_PREFIX}"] *{pointer-events:auto;cursor:pointer}`,
  });
}

async function mountMarkers(
  page: Page,
  target: typeof CIRCULAR | typeof LINEAR,
  cases: readonly MarkerCase[],
): Promise<void> {
  const request: HarnessReadOnlyMountRequest = {
    containerId: target.host,
    fixture: target.fixture,
    documentId: target.documentId,
    surfaceId: `${target.host}-surface`,
    presentation: "map",
    width: 560,
    height: 560,
    passive: true,
    annotationVisibility: NO_ANNOTATIONS,
    selectionLayers: cases.map((entry) => entry.layer),
  };
  await page.evaluate((input) => {
    window.__OVE_ADAPTER_HARNESS__!.mountReadOnly(input);
  }, request);
  await installInteractionStyles(page, target.host);
  await expect(page.locator(`#${target.host} [class*="${MARKER_PREFIX}"]`).first()).toBeVisible();
}

/** Opt the preview into the scoped interaction rules, as the app does. */
async function optIn(page: Page, host: string): Promise<void> {
  await page.evaluate((hostId) => {
    document.getElementById(hostId)?.classList.add("static-map-preview--markers");
  }, host);
}

/** Record capture-phase resolutions and whether anything reaches the document. */
async function installRecorder(
  page: Page,
  host: string,
  cases: readonly MarkerCase[],
  options: { readonly consume: boolean },
): Promise<void> {
  await page.evaluate(
    ([hostId, entries, consume]) => {
      const boundary = document.getElementById(hostId);
      if (boundary === null) throw new Error(`missing host ${hostId}`);
      const state = window as unknown as {
        markerRecorder: { resolutions: string[]; escaped: string[]; current: Map<string, string> };
      };
      state.markerRecorder = {
        resolutions: [],
        escaped: [],
        current: new Map(entries.map((entry) => [entry.token, entry.id])),
      };
      boundary.addEventListener(
        "click",
        (event) => {
          let node: Element | null = event.target instanceof Element ? event.target : null;
          let resolved: string | null = null;
          while (node !== null && node !== boundary) {
            for (const token of node.classList) {
              const id = state.markerRecorder.current.get(token);
              if (id !== undefined) resolved = id;
            }
            if (resolved !== null) break;
            node = node.parentElement;
          }
          if (resolved === null) return;
          state.markerRecorder.resolutions.push(resolved);
          if (consume) {
            event.preventDefault();
            event.stopPropagation();
          }
        },
        true,
      );
      document.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        state.markerRecorder.escaped.push(target?.tagName ?? "unknown");
      });
    },
    [host, cases.map((entry) => ({ id: entry.id, token: entry.token })), options.consume] as const,
  );
}

async function recorder(page: Page): Promise<{ resolutions: string[]; escaped: string[] }> {
  return page.evaluate(() => {
    const state = window as unknown as {
      markerRecorder: { resolutions: string[]; escaped: string[] };
    };
    return {
      resolutions: [...state.markerRecorder.resolutions],
      escaped: [...state.markerRecorder.escaped],
    };
  });
}

/** A point proven by the browser to hit the drawn marker node. */
async function markerPoint(
  page: Page,
  host: string,
  selector: string,
  token: string,
): Promise<{ x: number; y: number; hitInside: boolean }> {
  return page.evaluate(
    ([hostId, targetSelector, tokenClass]) => {
      const host = document.getElementById(hostId);
      if (host === null) throw new Error(`missing host ${hostId}`);
      const element = host.querySelector(targetSelector);
      if (element === null) throw new Error(`missing marker ${targetSelector}`);
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        x,
        y,
        hitInside: hit !== null && hit.closest(`[class~="${tokenClass}"]`) !== null,
      };
    },
    [host, selector, token] as const,
  );
}

test.describe("capture-phase marker activation in the pinned fork DOM", () => {
  test("circular: token reaches the marker and both carets, and a real caret click is capture-only", async ({
    page,
  }) => {
    const cases = markerCases("preview:mount-a");
    await openHarness(page);
    await mountMarkers(page, CIRCULAR, cases);
    await optIn(page, CIRCULAR.host);

    const host = page.locator(`#${CIRCULAR.host}`);
    await expect(host.locator(`g.veSelectionLayer[class*="${MARKER_PREFIX}"]`)).toHaveCount(2);
    await expect(host.locator(`g.veCaret[class*="${MARKER_PREFIX}"]`)).toHaveCount(4);

    // A passive recorder: it never consumes, so the fork's caret handler still
    // decides whether the click bubbles any further.
    await installRecorder(page, CIRCULAR.host, cases, { consume: false });
    const first = await markerPoint(
      page,
      CIRCULAR.host,
      `g.veCaret[class~="${cases[0]!.token}"] line`,
      cases[0]!.token,
    );
    expect(first.hitInside, "the browser hit-tests a drawn caret as the marker").toBe(true);
    await page.mouse.click(first.x, first.y);
    const afterFirst = await recorder(page);
    expect(afterFirst.resolutions).toEqual(["probe-a"]);
    expect(
      afterFirst.escaped,
      "the fork's caret handler stops the bubbling click, so only the capture phase saw it",
    ).toEqual([]);

    const second = await markerPoint(
      page,
      CIRCULAR.host,
      `g.veCaret[class~="${cases[1]!.token}"] line`,
      cases[1]!.token,
    );
    await page.mouse.click(second.x, second.y);
    expect((await recorder(page)).resolutions).toEqual(["probe-a", "probe-b"]);
  });

  test("circular: the interaction rules are opt-in, and an old-scope token with the same local id stays inert", async ({
    page,
  }) => {
    const oldCases = markerCases("preview:mount-old");
    await openHarness(page);
    await mountMarkers(page, CIRCULAR, oldCases);
    const host = page.locator(`#${CIRCULAR.host}`);

    // An unopted preview keeps the shipped behavior: the fork's own
    // `.veCircularView { pointer-events: initial }` still applies.
    await expect(host.locator(".veCircularView")).toHaveCSS("pointer-events", "auto");

    await optIn(page, CIRCULAR.host);
    await expect(host.locator(".veCircularView")).toHaveCSS("pointer-events", "none");
    await installRecorder(page, CIRCULAR.host, oldCases, { consume: true });

    const oldPoint = await markerPoint(
      page,
      CIRCULAR.host,
      `g.veCaret[class~="${oldCases[0]!.token}"] line`,
      oldCases[0]!.token,
    );
    await page.mouse.click(oldPoint.x, oldPoint.y);
    expect((await recorder(page)).resolutions).toEqual(["probe-a"]);

    // The next candidate reuses the exact local id `probe-a`; its lookup names
    // a new token, so the layer drawn for the old preview no longer resolves.
    const newCases = markerCases("preview:mount-new");
    expect(newCases[0]!.token).not.toBe(oldCases[0]!.token);
    await page.evaluate(
      ([entries]) => {
        const state = window as unknown as { markerRecorder: { current: Map<string, string> } };
        state.markerRecorder.current = new Map(entries);
      },
      [newCases.map((entry) => [entry.token, entry.id] as const)] as const,
    );
    await page.mouse.click(oldPoint.x, oldPoint.y);
    expect(
      (await recorder(page)).resolutions,
      "the old drawn marker is inert under the new candidate's map even though the id is reused",
    ).toEqual(["probe-a"]);

    // Re-rendering the preview with the new scope mints its own token, which
    // resolves the reused id.
    await page.evaluate(
      ([layers]) => {
        window.__OVE_ADAPTER_HARNESS__!.updateReadOnly("marker-circular", {
          selectionLayers: layers,
        });
      },
      [newCases.map((entry) => entry.layer)] as const,
    );
    await expect(host.locator(`g.veCaret[class~="${newCases[0]!.token}"]`)).toHaveCount(2);
    const newPoint = await markerPoint(
      page,
      CIRCULAR.host,
      `g.veCaret[class~="${newCases[0]!.token}"] line`,
      newCases[0]!.token,
    );
    await page.mouse.click(newPoint.x, newPoint.y);
    expect((await recorder(page)).resolutions).toEqual(["probe-a", "probe-a"]);

    // Strict passivity: an empty part of the opted-in canvas is not
    // hit-testable, so the click never even enters the boundary.
    const empty = await page.evaluate(
      ([hostId]) => {
        const boundary = document.getElementById(hostId);
        if (boundary === null) throw new Error("missing host");
        const rect = boundary.getBoundingClientRect();
        const x = rect.left + 12;
        const y = rect.top + 12;
        const hit = document.elementFromPoint(x, y);
        return { x, y, insideHost: hit !== null && boundary.contains(hit) };
      },
      [CIRCULAR.host] as const,
    );
    expect(empty.insideHost, "the passive canvas does not capture a click").toBe(false);
    await page.mouse.click(empty.x, empty.y);
    expect((await recorder(page)).resolutions).toEqual(["probe-a", "probe-a"]);
  });

  test("linear: token reaches the row selection div and its carets, and the row marker is a real pointer target", async ({
    page,
  }) => {
    const cases = markerCases("preview:mount-linear");
    await openHarness(page);
    await mountMarkers(page, LINEAR, cases);
    await optIn(page, LINEAR.host);

    const host = page.locator(`#${LINEAR.host}`);
    await expect(host.locator(".veRowItem")).toHaveCount(1);
    await expect(
      host.locator(`div.veRowViewSelectionLayer[class~="${cases[0]!.token}"]`),
    ).toHaveCount(1);
    await expect(host.locator(`div.veRowViewCaret[class~="${cases[0]!.token}"]`)).toHaveCount(2);

    await installRecorder(page, LINEAR.host, cases, { consume: false });
    const body = await markerPoint(
      page,
      LINEAR.host,
      `div.veRowViewSelectionLayer[class~="${cases[0]!.token}"]`,
      cases[0]!.token,
    );
    expect(body.hitInside, "the row marker block is hit-tested at its own point").toBe(true);
    await page.mouse.click(body.x, body.y);
    const afterBody = await recorder(page);
    expect(afterBody.resolutions).toEqual(["probe-a"]);
    expect(afterBody.escaped, "the row caret keeps its own click to itself").toEqual([]);

    const caret = await markerPoint(
      page,
      LINEAR.host,
      `div.veRowViewCaret[class~="${cases[0]!.token}"]`,
      cases[0]!.token,
    );
    expect(caret.hitInside).toBe(true);
    await page.mouse.click(caret.x, caret.y);
    expect((await recorder(page)).resolutions).toEqual(["probe-a", "probe-a"]);
  });
});
