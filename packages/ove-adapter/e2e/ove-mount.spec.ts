import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { HarnessMountRequest } from "../src/browser/harness-types.js";

const here = import.meta.dirname;
const packageRoot = join(here, "..");
const repoRoot = join(packageRoot, "../..");
const harnessUrl = pathToFileURL(join(packageRoot, "dist/browser/index.html")).href;
const artifactsDir = join(packageRoot, "artifacts");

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

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test.describe("pinned OVE mount and core command sink", () => {
  test("bundle provenance matches the vendored source manifest and committed fixtures", async ({
    page,
  }) => {
    expect(existsSync(join(packageRoot, "dist/browser/conditions-source.json"))).toBe(true);
    const manifest = JSON.parse(
      readFileSync(join(repoRoot, "web/ove/VENDORED-SOURCE.json"), "utf8"),
    ) as { upstreamRepository: string; upstreamRevision: string };
    const source = JSON.parse(
      readFileSync(join(packageRoot, "dist/browser/conditions-source.json"), "utf8"),
    ) as {
      ovePin: string;
      oveRemote: string;
      reactVersion: string;
      fixtures: Record<"circular" | "linear", { path: string; sha256: string }>;
      primerFixture: { path: string; sha256: string };
    };
    const meta = JSON.parse(
      readFileSync(join(packageRoot, "dist/browser/build-meta.json"), "utf8"),
    ) as {
      ovePin: string;
      oveInputModules: number;
      reactRuntimeVersion: string;
    };

    expect(source.ovePin).toBe(manifest.upstreamRevision);
    expect(source.oveRemote).toBe(manifest.upstreamRepository);
    expect(meta.ovePin).toBe(manifest.upstreamRevision);
    expect(manifest.upstreamRepository).toBe("https://github.com/TeselaGen/tg-oss");
    expect(manifest.upstreamRevision).toBe("a72264c8e681c3aa91050abbeafc635c429cbbae");
    expect(manifest.upstreamRevision).toMatch(/^[0-9a-f]{40}$/u);
    expect(meta.oveInputModules).toBeGreaterThan(400);
    expect(source.reactVersion).toBe("18.3.1");
    expect(meta.reactRuntimeVersion).toBe("18.3.1");

    for (const fixture of ["circular", "linear"] as const) {
      const record = source.fixtures[fixture];
      expect(record.sha256).toBe(sha256(join(repoRoot, record.path)));
    }
    expect(source.primerFixture.sha256).toBe(sha256(join(repoRoot, source.primerFixture.path)));

    await openHarness(page);
    const provenance = page.locator("[data-testid=provenance]");
    await expect(provenance).toHaveAttribute("data-ove-pin", manifest.upstreamRevision);
    await expect(provenance).toHaveAttribute(
      "data-circular-sha256",
      source.fixtures.circular.sha256,
    );
    await expect(provenance).toContainText(`pinned OVE ${manifest.upstreamRevision}`);
    await expect(provenance).toContainText("react 18.3.1");
  });

  test("circular map renders actual OVE geometry, labels, primers and stable IDs", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "circular",
      fixture: "circular",
      panel: "circular",
      documentId: "doc-annotated-circular",
      surfaceId: "surface-circular",
    });

    const host = page.locator("#circular");
    await expect(host.locator(".veCircularView")).toBeVisible();
    await expect(host.locator(".circularViewSvg")).toBeVisible();

    // Feature and primer labels come from the real OVE label renderer.
    for (const label of [
      "test CDS",
      "origin spanner",
      "reverse joined CDS",
      "Fwd primer",
      "Rev primer",
    ]) {
      await expect(host.locator(".veLabelText", { hasText: label })).toHaveCount(1);
    }
    expect(await host.locator(".veFeature").count()).toBeGreaterThanOrEqual(3);
    expect(await host.locator(".vePrimer").count()).toBeGreaterThanOrEqual(2);

    // Colours are the canonical annotation colours, and the wrap keeps its
    // start>end envelope while OVE draws both members.
    expect(await host.locator('.veFeature path[fill="#FF0000"]').count()).toBeGreaterThan(0);
    expect(await host.locator('.veFeature path[fill="#FFAA00"]').count()).toBeGreaterThan(0);

    // OVE keeps the core annotation id on the primer path.
    await expect(host.locator("#primer-rev")).toHaveCount(1);

    // The shell owns the menu bar, toolbar and status bar, so the adapter mounts
    // OVE without them (#779). The mount contract is that absence, asserted here
    // and in the desktop surface-chrome spec rather than by OVE's own read-out.
    await expect(host.locator('[data-test="veStatusBar-readOnly"]')).toHaveCount(0);
    await expect(host.locator(".veStatusBar")).toHaveCount(0);
    await expect(host.locator(".veAxisNumber", { hasText: "240" })).toHaveCount(1);

    const identity = page.locator("#identity-circular");
    await expect(identity).toHaveAttribute("data-document-id", "doc-annotated-circular");
    await expect(identity).toHaveAttribute("data-surface-id", "surface-circular");
    await expect(identity).toHaveAttribute("data-revision", "7");
    await expect(identity).toHaveAttribute(
      "data-feature-ids",
      "feat-cds-circular,feat-origin-spanner,feat-reverse-joined",
    );
    await expect(identity).toHaveAttribute("data-primer-ids", "primer-fwd,primer-rev");
    await expect(identity).toContainText("blockedMutations: (none)");

    expect(pageErrors).toEqual([]);
  });

  test("sequence (row) view renders annotated bases with stable IDs", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "row",
      fixture: "circular",
      panel: "sequence",
      documentId: "doc-annotated-circular",
      surfaceId: "surface-row",
    });

    const host = page.locator("#row");
    await expect(host.locator(".veRowView")).toBeVisible();
    await expect(host.locator(".veRowItem").first()).toBeVisible();

    for (const label of [
      "test CDS",
      "origin spanner",
      "reverse joined CDS",
      "Fwd primer",
      "Rev primer",
    ]) {
      await expect(host.locator(".veLabelText", { hasText: label }).first()).toBeVisible();
    }
    expect(await host.locator(".veRowViewFeature").count()).toBeGreaterThanOrEqual(3);
    expect(await host.locator(".veRowViewPrimer").count()).toBeGreaterThanOrEqual(2);

    // Real OVE base rendering: the first row exposes a contiguous residue run.
    const longestRun = await host.evaluate((element) => {
      const sequence = window.__OVE_ADAPTER_HARNESS__?.documents().circular.residues ?? "";
      const text = (element.textContent ?? "").replace(/\s+/gu, "");
      let best = 0;
      for (let start = 0; start < sequence.length; start += 1) {
        let end = start;
        while (end < sequence.length && text.includes(sequence.slice(start, end + 1))) {
          end += 1;
        }
        best = Math.max(best, end - start);
      }
      return best;
    });
    expect(longestRun).toBeGreaterThanOrEqual(100);

    await expect(page.locator("#identity-row")).toHaveAttribute("data-surface-id", "surface-row");
    expect(pageErrors).toEqual([]);
  });

  test("linear (rail) view renders actual OVE annotations", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "rail",
      fixture: "circular",
      panel: "rail",
      documentId: "doc-annotated-circular",
      surfaceId: "surface-rail",
    });

    const host = page.locator("#rail");
    await expect(host.locator(".veLinearView")).toBeVisible();
    for (const label of [
      "test CDS",
      "origin spanner",
      "reverse joined CDS",
      "Fwd primer",
      "Rev primer",
    ]) {
      await expect(host.locator(".veLabelText", { hasText: label }).first()).toBeVisible();
    }
    expect(await host.locator(".veFeature").count()).toBeGreaterThanOrEqual(3);
    expect(await host.locator(".vePrimer").count()).toBeGreaterThanOrEqual(2);
    await expect(page.locator("#identity-rail")).toHaveAttribute("data-surface-id", "surface-rail");
    expect(pageErrors).toEqual([]);
  });

  test("two surfaces keep selection, identity and revision isolated; unmount is clean", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);

    const initialAuthority = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.globalAuthorityPresent(),
    );
    expect(initialAuthority).toEqual({ createVectorEditor: false, externalAuthority: false });

    await mount(page, {
      containerId: "left",
      fixture: "circular",
      panel: "circular",
      documentId: "doc-annotated-circular",
      surfaceId: "surface-left",
    });
    await mount(page, {
      containerId: "right",
      fixture: "linear",
      panel: "sequence",
      documentId: "doc-annotated-linear",
      surfaceId: "surface-right",
    });
    await expect(page.locator("#left .veCircularView")).toBeVisible();
    await expect(page.locator("#right .veRowView")).toBeVisible();

    const left = await state(page, "left");
    const right = await state(page, "right");
    expect(left.editorName).not.toBe(right.editorName);
    expect(left.revision).toBe(7);
    expect(right.revision).toBe(5);
    expect(left.featureIds).toEqual([
      "feat-cds-circular",
      "feat-origin-spanner",
      "feat-reverse-joined",
    ]);
    expect(right.featureIds).toEqual(["feat-cds-test", "feat-rev-promoter", "feat-misc-marker"]);

    // Selection lives on the surface, never in the other store.
    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("left", {
        kind: "ranges",
        spans: [{ kind: "range", start: 10, end: 20 }],
      });
    });
    expect((await state(page, "left")).selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 10, end: 20 }],
    });
    expect((await state(page, "right")).selection).toBeNull();

    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("right", { kind: "caret", position: 3 });
    });
    expect((await state(page, "right")).selection).toEqual({ kind: "caret", position: 3 });
    expect((await state(page, "left")).selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 10, end: 20 }],
    });

    // A biological edit reaches the shared core authority exactly once and is
    // re-projected. The other document keeps its own revision and selection.
    const leftBaseline = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.storeSnapshot("left"),
    );
    const editedSequence = `${leftBaseline.sequence.slice(0, 5)}GG${leftBaseline.sequence.slice(5)}`;
    const edited = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptInsert("left", 5, "GG"),
    );
    expect(edited.sequence).toBe(editedSequence);
    expect(edited.coreRevision).toBe(8);
    expect(edited.coreHistoryEvents).toBe(2);
    expect(edited.historyPast).toBe(0);
    expect(edited.historyFuture).toBe(0);
    expect((await state(page, "left")).featureIds).toEqual(left.featureIds);
    expect((await state(page, "right")).revision).toBe(5);
    await expect(page.locator("#identity-left")).toHaveAttribute("data-revision", "8");
    await expect(page.locator("#identity-right")).toHaveAttribute("data-revision", "5");

    // OVE's own undo affordance stays disabled because OVE's stack is empty;
    // the stray hotkey cannot undo the core-only edit.
    await page.locator("#right .hotkeyHandler").focus();
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    const afterUndo = await state(page, "right");
    expect(afterUndo.revision).toBe(5);
    expect(afterUndo.featureIds).toEqual(right.featureIds);
    expect(afterUndo.selection).toEqual({ kind: "caret", position: 3 });
    expect((await state(page, "left")).revision).toBe(8);

    // Unmount one surface; the other keeps rendering with the same identity.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.unmount("left"));
    await expect(page.locator("#left")).toHaveCount(0);
    await expect(page.locator("#right .veRowView")).toBeVisible();
    expect((await state(page, "right")).surfaceId).toBe("surface-right");

    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.unmount("right"));
    await expect(page.locator(".veEditor")).toHaveCount(0);
    const authority = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.globalAuthorityPresent(),
    );
    expect(authority).toEqual({ createVectorEditor: false, externalAuthority: false });

    // Remount from scratch: fresh store, fresh projection, no leftover DOM.
    await mount(page, {
      containerId: "remount",
      fixture: "circular",
      panel: "circular",
      documentId: "doc-annotated-circular",
      surfaceId: "surface-remount",
    });
    await expect(page.locator("#remount .veCircularView")).toBeVisible();
    expect(await page.locator(".veEditor").count()).toBe(1);
    expect(await state(page, "remount")).toMatchObject({
      documentId: "doc-annotated-circular",
      surfaceId: "surface-remount",
      revision: 8,
      selection: null,
    });
    expect(pageErrors).toEqual([]);
  });

  test("command sink routes raw, thunk and undo actions through core; OVE internals stay inert", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "guard-left",
      fixture: "circular",
      panel: "circular",
      documentId: "doc-annotated-circular",
      surfaceId: "guard-left",
    });
    await mount(page, {
      containerId: "guard-right",
      fixture: "linear",
      panel: "sequence",
      documentId: "doc-annotated-linear",
      surfaceId: "guard-right",
    });
    await expect(page.locator("#guard-left .veCircularView")).toBeVisible();
    await expect(page.locator("#guard-right .veRowView")).toBeVisible();

    const baselineLeft = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.storeSnapshot("guard-left"),
    );
    const baselineRight = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.storeSnapshot("guard-right"),
    );
    expect(baselineLeft.coreRevision).toBe(7);
    expect(baselineLeft.coreHistoryEvents).toBe(1);

    // A raw OVE document action is never applied locally. It is translated and
    // committed once by core, then re-projected.
    const oneBaseRemoved = baselineLeft.sequence.slice(1);
    const raw = await page.evaluate(
      (sequence) =>
        window.__OVE_ADAPTER_HARNESS__!.attemptRawDocumentUpdate("guard-left", sequence),
      oneBaseRemoved,
    );
    expect(raw.sequence).toBe(oneBaseRemoved);
    expect(raw.coreRevision).toBe(8);
    expect(raw.coreHistoryEvents).toBe(2);
    expect(raw.historyPast).toBe(0);
    expect(raw.historyFuture).toBe(0);
    expect(
      (await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.coreDocument("guard-left")))
        .residues,
    ).toBe(oneBaseRemoved);

    // A tokenless projection replacement is refused, including through a thunk.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.resetDiagnostics());
    const vector = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptVectorDocumentUpdate(
        "guard-left",
        "LOCAL-REPLACEMENT",
      ),
    );
    expect(vector.sequence).toBe(oneBaseRemoved);
    expect(vector.coreRevision).toBe(8);
    expect(
      (await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.diagnostics())).map(
        (diagnostic) => diagnostic.code,
      ),
    ).toContain("adapter.projection-token-required");

    const twoBasesRemoved = oneBaseRemoved.slice(1);
    const thunk = await page.evaluate(
      (sequence) =>
        window.__OVE_ADAPTER_HARNESS__!.attemptThunkDocumentUpdate("guard-left", sequence),
      twoBasesRemoved,
    );
    expect(thunk.sequence).toBe(twoBasesRemoved);
    expect(thunk.coreRevision).toBe(9);
    expect(thunk.coreHistoryEvents).toBe(3);
    expect(thunk.historyPast).toBe(0);
    expect(thunk.historyFuture).toBe(0);

    // OVE's undo stack cannot be reached by a raw history payload.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.resetDiagnostics());
    const history = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptHistoryUpdate("guard-left"),
    );
    expect(history.sequence).toBe(twoBasesRemoved);
    expect(history.historyPast).toBe(0);
    expect(history.historyFuture).toBe(0);
    expect(history.blockedMutations).toContain("VECTOR_EDITOR_UPDATE.sequenceDataHistory");
    expect(
      (await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.diagnostics())).map(
        (diagnostic) => diagnostic.code,
      ),
    ).toContain("adapter.ove-authority-blocked");

    // Undo and redo dispatched through the real store restore core biology.
    const undo = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptUndo("guard-left"),
    );
    expect(undo.sequence).toBe(oneBaseRemoved);
    expect(undo.coreCanRedo).toBe(true);
    expect(undo.historyPast).toBe(0);
    const redo = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptRedo("guard-left"),
    );
    expect(redo.sequence).toBe(twoBasesRemoved);
    expect(redo.coreCanRedo).toBe(false);
    expect(redo.historyPast).toBe(0);

    // Undo from inside a thunk is also routed to core, not to OVE's stack.
    const thunkUndo = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptThunkUndo("guard-left"),
    );
    expect(thunkUndo.sequence).toBe(oneBaseRemoved);
    expect(thunkUndo.historyPast).toBe(0);
    expect(thunkUndo.featureIds).toEqual(baselineLeft.featureIds);

    // Unsupported topology origin is a named core refusal with no state change.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.resetDiagnostics());
    const origin = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptOriginRotation("guard-left", 30),
    );
    expect(origin.sequence).toBe(oneBaseRemoved);
    expect(origin.blockedMutations).toContain("SET_ORIGIN");
    expect(
      (await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.diagnostics())).map(
        (diagnostic) => diagnostic.code,
      ),
    ).toContain("authority.origin-unsupported");

    // An annotation-only snapshot is refused, not applied.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.resetDiagnostics());
    const annotationSnapshot = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptAnnotationSnapshot("guard-left"),
    );
    expect(annotationSnapshot.sequence).toBe(oneBaseRemoved);
    expect(
      (await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.diagnostics())).map(
        (diagnostic) => diagnostic.code,
      ),
    ).toContain("adapter.annotation-snapshot-unsupported");

    // An unsupported OVE part is refused with a named diagnostic.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.resetDiagnostics());
    const part = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptPartUpsert("guard-left"),
    );
    expect(part.sequence).toBe(oneBaseRemoved);
    expect(part.blockedMutations).toContain("UPSERT_PART");
    expect(
      (await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.diagnostics())).map(
        (diagnostic) => diagnostic.code,
      ),
    ).toContain("adapter.unsupported-action");

    // A stale command re-projects the authoritative snapshot instead of
    // overwriting it.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.resetDiagnostics());
    const revisionBeforeStale = (
      await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.coreHistory("guard-left"))
    ).revision;
    const stale = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.attemptStaleCommand("guard-left"),
    );
    expect(stale.sequence).toBe(oneBaseRemoved);
    expect(stale.coreRevision).toBe(revisionBeforeStale);
    expect(
      (await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.diagnostics())).map(
        (diagnostic) => diagnostic.code,
      ),
    ).toContain("authority.stale");

    // The untouched document and the other surface never changed.
    const untouchedRight = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.storeSnapshot("guard-right"),
    );
    expect(untouchedRight.sequence).toBe(baselineRight.sequence);
    expect(untouchedRight.coreRevision).toBe(5);
    expect(untouchedRight.featureIds).toEqual(baselineRight.featureIds);

    // Re-projecting the authority is stable and still does not touch OVE's stack.
    const reprojected = await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.reproject("guard-left"),
    );
    expect(reprojected.revision).toBe(revisionBeforeStale);
    expect(
      (await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.storeSnapshot("guard-left")))
        .historyPast,
    ).toBe(0);
    expect(pageErrors).toEqual([]);
  });

  test("unmounted surfaces reject project, selection and state access", async ({ page }) => {
    await openHarness(page);
    await mount(page, {
      containerId: "dispose",
      fixture: "circular",
      panel: "circular",
      documentId: "doc-annotated-circular",
      surfaceId: "dispose",
    });
    await expect(page.locator("#dispose .veCircularView")).toBeVisible();

    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.unmount("dispose");
      window.__OVE_ADAPTER_HARNESS__!.unmount("dispose");
    });
    await expect(page.locator("#dispose")).toHaveCount(0);
    await expect(page.locator(".veEditor")).toHaveCount(0);

    for (const operation of ["project", "setViewSelection", "getState"] as const) {
      const probe = await page.evaluate(
        (op) => window.__OVE_ADAPTER_HARNESS__!.probeAfterUnmount("dispose", op),
        operation,
      );
      expect(probe.error).toBe("SurfaceDisposedError");
      expect(probe.code).toBe("adapter.surface-disposed");
      expect(probe.message).toContain("dispose");
    }
  });

  test("captures circular and row surfaces with recorded conditions", async ({ page }) => {
    await openHarness(page);
    await mount(page, {
      containerId: "capture-circular",
      fixture: "circular",
      panel: "circular",
      documentId: "doc-annotated-circular",
      surfaceId: "capture-circular",
    });
    await mount(page, {
      containerId: "capture-row",
      fixture: "circular",
      panel: "sequence",
      documentId: "doc-annotated-circular",
      surfaceId: "capture-row",
    });
    await expect(page.locator("#capture-circular .veCircularView")).toBeVisible();
    await expect(page.locator("#capture-row .veRowView")).toBeVisible();

    mkdirSync(artifactsDir, { recursive: true });
    await page
      .locator("#card-capture-circular")
      .screenshot({ path: join(artifactsDir, "circular-annotated.png") });
    await page
      .locator("#card-capture-row")
      .screenshot({ path: join(artifactsDir, "row-annotated.png") });

    const source = JSON.parse(
      readFileSync(join(packageRoot, "dist/browser/conditions-source.json"), "utf8"),
    ) as {
      ovePin: string;
      fixtures: Record<"circular" | "linear", { path: string; sha256: string }>;
      reactVersion: string;
    };
    const browserVersion = page.context().browser()?.version() ?? "unknown";
    const conditions = {
      kind: "r4a-mount-capture-conditions",
      note: "Structural mount evidence only. No visual parity verdict is claimed; R0 reference conditions are unrecorded (hard limit).",
      product: "OpenGene 2 rewrite",
      version: "0.1.0-r4a",
      ovePin: source.ovePin,
      reactVersion: source.reactVersion,
      backend: "direct-react-browser-harness",
      platform: process.platform,
      platformVersion: execFileSync("uname", ["-srm"], { encoding: "utf8" }).trim(),
      theme: "light",
      viewportPx: [1400, 900],
      deviceScaleFactor: 1,
      captureMethod: "playwright-element-screenshot",
      browser: `chromium ${browserVersion}`,
      documentFixture: source.fixtures.circular.path,
      documentFixtureSha256: source.fixtures.circular.sha256,
      surfaces: ["circular-annotated", "row-annotated"],
      sourceBaseCommit: "56b787168b681d32ed130a09485481cb64fdfee3",
      scenario: "annotated-circular-240bp-3-features-2-primers",
      captures: {
        circular: {
          path: "artifacts/circular-annotated.png",
          sha256: sha256(join(artifactsDir, "circular-annotated.png")),
        },
        row: {
          path: "artifacts/row-annotated.png",
          sha256: sha256(join(artifactsDir, "row-annotated.png")),
        },
      },
    };
    writeFileSync(
      join(artifactsDir, "capture-conditions.json"),
      `${JSON.stringify(conditions, null, 2)}\n`,
    );
    expect(conditions.documentFixtureSha256).toBe(source.fixtures.circular.sha256);
    expect(conditions.captures.circular.sha256).not.toBe(conditions.captures.row.sha256);
  });
});
