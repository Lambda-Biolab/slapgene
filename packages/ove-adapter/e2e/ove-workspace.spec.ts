import { expect, test, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

import type { HarnessMountRequest } from "../src/browser/harness-types.js";

const here = import.meta.dirname;
const packageRoot = join(here, "..");
const harnessUrl = pathToFileURL(join(packageRoot, "dist/browser/index.html")).href;

const CIRCULAR = "doc-annotated-circular";
const LINEAR = "doc-annotated-linear";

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

async function mountTwoDocuments(page: Page): Promise<void> {
  await mount(page, {
    containerId: "a-map",
    fixture: "circular",
    panel: "circular",
    documentId: CIRCULAR,
    surfaceId: "a-map",
  });
  await mount(page, {
    containerId: "a-row",
    fixture: "circular",
    panel: "sequence",
    documentId: CIRCULAR,
    surfaceId: "a-row",
  });
  await mount(page, {
    containerId: "b-map",
    fixture: "linear",
    panel: "circular",
    documentId: LINEAR,
    surfaceId: "b-map",
  });
  await mount(page, {
    containerId: "b-row",
    fixture: "linear",
    panel: "sequence",
    documentId: LINEAR,
    surfaceId: "b-row",
  });
  await expect(page.locator("#a-map .veCircularView")).toBeVisible();
  await expect(page.locator("#a-row .veRowView")).toBeVisible();
  await expect(page.locator("#b-map .veCircularView")).toBeVisible();
  await expect(page.locator("#b-row .veRowView")).toBeVisible();
}

async function state(page: Page, containerId: string) {
  return page.evaluate((id) => window.__OVE_ADAPTER_HARNESS__!.state(id), containerId);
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

async function workspaceSnapshot(page: Page) {
  return page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.workspaceSnapshot());
}

async function workspaceSelection(page: Page, documentId: string, surfaceId: string) {
  return page.evaluate(
    ([doc, surface]) => window.__OVE_ADAPTER_HARNESS__!.workspaceSelection(doc, surface),
    [documentId, surfaceId] as const,
  );
}

async function shortcutEvents(page: Page) {
  return page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.shortcutEvents());
}

async function clearShortcutEvents(page: Page): Promise<void> {
  await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.clearShortcutEvents());
}

async function focusHotkeys(page: Page, containerId: string): Promise<void> {
  await page.locator(`#${containerId} .veVectorInteractionWrapper`).focus();
}

async function rowText(page: Page, containerId: string): Promise<string> {
  const text = await page.locator(`#${containerId} .veRowView`).textContent();
  return (text ?? "").replace(/\s+/gu, "");
}

function withoutRevision<T extends { readonly revision: number }>(
  document: T,
): Omit<T, "revision"> {
  const { revision: _revision, ...rest } = document;
  return rest;
}

test.describe("R2c multi-document workspace and shortcut routing", () => {
  test("an edit in document A never changes document B residues, revision or History", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mountTwoDocuments(page);

    const initial = await workspaceSnapshot(page);
    expect(initial.documents).toHaveLength(2);
    expect(
      initial.documents
        .find((entry) => entry.documentId === CIRCULAR)
        ?.surfaceIds.slice()
        .sort(),
    ).toEqual(["a-map", "a-row"]);
    expect(
      initial.documents
        .find((entry) => entry.documentId === LINEAR)
        ?.surfaceIds.slice()
        .sort(),
    ).toEqual(["b-map", "b-row"]);

    const circularBefore = await coreDocument(page, "a-row");
    const linearBefore = await coreDocument(page, "b-row");
    const linearHistoryBefore = await coreHistory(page, "b-row");
    const linearRowBefore = await rowText(page, "b-row");
    const linearMapBefore = await state(page, "b-map");

    await page.evaluate(
      (surface) =>
        window.__OVE_ADAPTER_HARNESS__!.setSelection(surface, {
          kind: "ranges",
          spans: [{ kind: "range", start: 10, end: 20 }],
        }),
      "a-row",
    );
    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Delete");

    const expected = `${circularBefore.residues.slice(0, 10)}${circularBefore.residues.slice(20)}`;
    const circularAfter = await coreDocument(page, "a-row");
    const circularMapAfter = await state(page, "a-map");
    const linearAfter = await coreDocument(page, "b-row");
    const linearHistoryAfter = await coreHistory(page, "b-row");
    const linearMapAfter = await state(page, "b-map");

    expect(circularAfter.residues).toBe(expected);
    expect(circularAfter.revision).toBe(circularBefore.revision + 1);
    expect(circularMapAfter.revision).toBe(circularAfter.revision);
    expect(circularAfter.features.map((feature) => feature.id)).toEqual(
      circularBefore.features.map((feature) => feature.id),
    );
    expect(await rowText(page, "a-row")).toContain(expected.slice(0, 80));

    expect(withoutRevision(linearAfter)).toEqual(withoutRevision(linearBefore));
    expect(linearHistoryAfter.eventCount).toBe(linearHistoryBefore.eventCount);
    expect(linearHistoryAfter.revision).toBe(linearBefore.revision);
    expect(linearMapAfter.revision).toBe(linearMapBefore.revision);
    expect(linearMapAfter.featureIds).toEqual(linearMapBefore.featureIds);
    expect(linearMapAfter.primerIds).toEqual(linearMapBefore.primerIds);
    expect(await rowText(page, "b-row")).toBe(linearRowBefore);

    const events = await shortcutEvents(page);
    expect(events.at(-1)).toMatchObject({
      kind: "command",
      command: "delete",
      documentId: CIRCULAR,
      surfaceId: "a-row",
      executed: "delete",
      status: "accepted",
    });
    expect(pageErrors).toEqual([]);
  });

  test("two surfaces of A agree after edit and undo while keeping independent selections", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "a-map",
      fixture: "circular",
      panel: "circular",
      documentId: CIRCULAR,
      surfaceId: "a-map",
    });
    await mount(page, {
      containerId: "a-row",
      fixture: "circular",
      panel: "sequence",
      documentId: CIRCULAR,
      surfaceId: "a-row",
    });
    await expect(page.locator("#a-map .veCircularView")).toBeVisible();
    await expect(page.locator("#a-row .veRowView")).toBeVisible();

    const before = await coreDocument(page, "a-row");
    const beforeRowText = await rowText(page, "a-row");
    await page.evaluate(() => {
      const api = window.__OVE_ADAPTER_HARNESS__!;
      api.setSelection("a-map", {
        kind: "ranges",
        spans: [{ kind: "range", start: 10, end: 20 }],
      });
      api.setSelection("a-row", {
        kind: "ranges",
        spans: [{ kind: "range", start: 30, end: 40 }],
      });
    });

    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Delete");

    const edited = await coreDocument(page, "a-row");
    const editedRowText = await rowText(page, "a-row");
    expect(edited.revision).toBe(before.revision + 1);
    expect(edited.residues).toBe(`${before.residues.slice(0, 30)}${before.residues.slice(40)}`);
    expect(editedRowText).toContain(edited.residues.slice(0, 80));
    expect((await state(page, "a-map")).revision).toBe(edited.revision);
    expect((await snapshot(page, "a-map")).sequence).toBe(edited.residues);

    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Control+z");

    const undone = await coreDocument(page, "a-row");
    expect(withoutRevision(undone)).toEqual(withoutRevision(before));
    expect(undone.revision).toBe(edited.revision + 1);
    // The restored translation lane mounts after the undo re-projection; poll
    // so this comparison does not race the fork's 5 ms translation mount.
    await expect.poll(() => rowText(page, "a-row")).toBe(beforeRowText);
    expect((await state(page, "a-map")).revision).toBe(undone.revision);
    expect((await state(page, "a-map")).canRedo).toBe(true);

    // Selections are core-owned per surface and survive the edit and undo.
    expect(await workspaceSelection(page, CIRCULAR, "a-map")).toEqual({
      documentId: CIRCULAR,
      surfaceId: "a-map",
      spans: [{ kind: "range", start: 10, end: 20 }],
      caret: null,
    });
    expect(await workspaceSelection(page, CIRCULAR, "a-row")).toEqual({
      documentId: CIRCULAR,
      surfaceId: "a-row",
      spans: [{ kind: "range", start: 30, end: 40 }],
      caret: null,
    });
    expect((await state(page, "a-map")).selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 10, end: 20 }],
    });
    expect((await state(page, "a-row")).selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 30, end: 40 }],
    });
    expect(pageErrors).toEqual([]);
  });

  test("undo and redo from the policy restore full biology on the addressed document only", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "a-row",
      fixture: "circular",
      panel: "sequence",
      documentId: CIRCULAR,
      surfaceId: "a-row",
    });
    await mount(page, {
      containerId: "b-row",
      fixture: "linear",
      panel: "sequence",
      documentId: LINEAR,
      surfaceId: "b-row",
    });
    await expect(page.locator("#a-row .veRowView")).toBeVisible();
    await expect(page.locator("#b-row .veRowView")).toBeVisible();

    const aBefore = await coreDocument(page, "a-row");
    const bBefore = await coreDocument(page, "b-row");

    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("a-row", {
        kind: "ranges",
        spans: [{ kind: "range", start: 50, end: 56 }],
      });
    });
    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Delete");
    const aEdited = await coreDocument(page, "a-row");
    expect(aEdited.revision).toBe(aBefore.revision + 1);
    expect(withoutRevision(await coreDocument(page, "b-row"))).toEqual(withoutRevision(bBefore));

    await page.keyboard.press("Control+z");
    const aUndone = await coreDocument(page, "a-row");
    expect(withoutRevision(aUndone)).toEqual(withoutRevision(aBefore));
    expect(aUndone.revision).toBe(aEdited.revision + 1);
    expect(withoutRevision(await coreDocument(page, "b-row"))).toEqual(withoutRevision(bBefore));

    await page.keyboard.press("Control+Shift+z");
    const aRedone = await coreDocument(page, "a-row");
    expect(withoutRevision(aRedone)).toEqual(withoutRevision(aEdited));
    expect(aRedone.revision).toBe(aUndone.revision + 1);
    expect(withoutRevision(await coreDocument(page, "b-row"))).toEqual(withoutRevision(bBefore));

    // Leave A with redo available, then edit B: A's redo must survive.
    await page.keyboard.press("Control+z");
    let workspace = await workspaceSnapshot(page);
    expect(workspace.documents.find((entry) => entry.documentId === CIRCULAR)?.canRedo).toBe(true);
    expect(workspace.documents.find((entry) => entry.documentId === LINEAR)?.canRedo).toBe(false);

    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.activateDocument("doc-annotated-linear");
      window.__OVE_ADAPTER_HARNESS__!.setSelection("b-row", {
        kind: "ranges",
        spans: [{ kind: "range", start: 0, end: 3 }],
      });
    });
    await focusHotkeys(page, "b-row");
    await page.keyboard.press("Delete");
    const bEdited = await coreDocument(page, "b-row");
    expect(bEdited.revision).toBe(bBefore.revision + 1);

    workspace = await workspaceSnapshot(page);
    expect(workspace.activeDocumentId).toBe(LINEAR);
    expect(workspace.documents.find((entry) => entry.documentId === CIRCULAR)?.canRedo).toBe(true);
    expect(withoutRevision(await coreDocument(page, "a-row"))).toEqual(withoutRevision(aBefore));
    expect(withoutRevision(await coreDocument(page, "b-row"))).toEqual(withoutRevision(bEdited));

    // Redo A from the routing policy after the B edit.
    await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.activateDocument("doc-annotated-circular"),
    );
    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Control+Shift+z");
    expect(withoutRevision(await coreDocument(page, "a-row"))).toEqual(withoutRevision(aEdited));
    expect(withoutRevision(await coreDocument(page, "b-row"))).toEqual(withoutRevision(bEdited));

    const events = await shortcutEvents(page);
    expect(events.filter((entry) => entry.command === "undo")).toHaveLength(2);
    expect(events.filter((entry) => entry.command === "redo")).toHaveLength(2);
    expect(pageErrors).toEqual([]);
  });

  test("closing A disposes its surfaces, leaves B operable and rejects later A commands", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "a-row",
      fixture: "circular",
      panel: "sequence",
      documentId: CIRCULAR,
      surfaceId: "a-row",
    });
    await mount(page, {
      containerId: "b-row",
      fixture: "linear",
      panel: "sequence",
      documentId: LINEAR,
      surfaceId: "b-row",
    });
    await expect(page.locator("#a-row .veRowView")).toBeVisible();
    await expect(page.locator("#b-row .veRowView")).toBeVisible();
    const bBefore = await coreDocument(page, "b-row");

    await page.evaluate(() =>
      window.__OVE_ADAPTER_HARNESS__!.closeDocument("doc-annotated-circular"),
    );

    await expect(page.locator("#a-row")).toHaveCount(0);
    await expect(page.locator("#b-row .veRowView")).toBeVisible();
    const workspace = await workspaceSnapshot(page);
    expect(workspace.activeDocumentId).toBe(LINEAR);
    expect(workspace.closedDocumentIds).toEqual([CIRCULAR]);
    expect(workspace.documents.map((entry) => entry.documentId)).toEqual([LINEAR]);

    // B stays fully editable after A closes.
    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("b-row", {
        kind: "ranges",
        spans: [{ kind: "range", start: 0, end: 2 }],
      });
    });
    await focusHotkeys(page, "b-row");
    await page.keyboard.press("Delete");
    const bAfter = await coreDocument(page, "b-row");
    expect(bAfter.revision).toBe(bBefore.revision + 1);
    expect(bAfter.residues).toBe(bBefore.residues.slice(2));

    // Every later A command is an explicit closed-document error.
    await expect(
      page.evaluate(() =>
        window.__OVE_ADAPTER_HARNESS__!.activateDocument("doc-annotated-circular"),
      ),
    ).rejects.toThrow(/closed/u);
    await expect(
      page.evaluate(() =>
        window.__OVE_ADAPTER_HARNESS__!.workspaceSelection("doc-annotated-circular", "a-row"),
      ),
    ).rejects.toThrow(/closed/u);
    await expect(
      page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.closeDocument("doc-annotated-circular")),
    ).rejects.toThrow(/closed/u);
    expect(pageErrors).toEqual([]);
  });

  test("shortcuts inside an editable field or an open menu never edit the document", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "a-row",
      fixture: "circular",
      panel: "sequence",
      documentId: CIRCULAR,
      surfaceId: "a-row",
    });
    await expect(page.locator("#a-row .veRowView")).toBeVisible();
    const before = await coreDocument(page, "a-row");

    const input = page.locator("[data-testid=editable-probe]");
    await input.fill("editable");
    await input.press("End");
    await input.press("Backspace");
    expect(await input.inputValue()).toBe("editabl");
    await input.press("Control+z");
    const afterField = await coreDocument(page, "a-row");
    expect(afterField.revision).toBe(before.revision);
    expect(afterField.residues).toBe(before.residues);
    let events = await shortcutEvents(page);
    expect(events.some((entry) => entry.reason === "shortcut.editable-target")).toBe(true);
    expect(events.every((entry) => entry.kind === "refused")).toBe(true);

    // An open menu owns the keystroke even with a document selection present.
    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setSelection("a-row", {
        kind: "ranges",
        spans: [{ kind: "range", start: 0, end: 4 }],
      });
      window.__OVE_ADAPTER_HARNESS__!.clearShortcutEvents();
      window.__OVE_ADAPTER_HARNESS__!.setMenuOpen(true);
    });
    await page.locator("[data-testid=menu-item]").focus();
    await page.keyboard.press("Delete");
    await page.keyboard.press("Control+z");
    expect((await coreDocument(page, "a-row")).revision).toBe(before.revision);
    events = await shortcutEvents(page);
    expect(
      events.some((entry) => entry.reason === "shortcut.menu-open" && entry.key === "Delete"),
    ).toBe(true);
    expect(events.some((entry) => entry.reason === "shortcut.menu-open" && entry.key === "z")).toBe(
      true,
    );

    // The same guard applies to an open dialog.
    await page.evaluate(() => {
      window.__OVE_ADAPTER_HARNESS__!.setMenuOpen(false);
      window.__OVE_ADAPTER_HARNESS__!.clearShortcutEvents();
      window.__OVE_ADAPTER_HARNESS__!.setDialogOpen(true);
    });
    await page.locator("[data-testid=dialog-item]").focus();
    await page.keyboard.press("Delete");
    expect((await coreDocument(page, "a-row")).revision).toBe(before.revision);
    events = await shortcutEvents(page);
    expect(events.at(-1)?.reason).toBe("shortcut.dialog-open");

    // With both overlays closed the policy edits again.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.setDialogOpen(false));
    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Delete");
    expect((await coreDocument(page, "a-row")).revision).toBe(before.revision + 1);
    expect(pageErrors).toEqual([]);
  });

  test("repeat and overlay guards hold while the OVE editor keeps focus", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mount(page, {
      containerId: "a-row",
      fixture: "circular",
      panel: "sequence",
      documentId: CIRCULAR,
      surfaceId: "a-row",
    });
    await expect(page.locator("#a-row .veRowView")).toBeVisible();
    const before = await coreDocument(page, "a-row");
    const expected = `${before.residues.slice(0, 10)}${before.residues.slice(20)}`;

    // A real repeated keydown is refused by the policy. The binding must also
    // consume it, otherwise OVE's native delete binding edits through the sink.
    await page.evaluate(() => {
      const api = window.__OVE_ADAPTER_HARNESS__!;
      api.setSelection("a-row", {
        kind: "ranges",
        spans: [{ kind: "range", start: 10, end: 20 }],
      });
      api.clearShortcutEvents();
    });
    await focusHotkeys(page, "a-row");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Delete",
      code: "Delete",
      windowsVirtualKeyCode: 46,
      nativeVirtualKeyCode: 46,
      autoRepeat: true,
    });
    await expect.poll(async () => (await shortcutEvents(page)).length).toBe(1);
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Delete",
      code: "Delete",
      windowsVirtualKeyCode: 46,
      nativeVirtualKeyCode: 46,
    });
    let after = await coreDocument(page, "a-row");
    expect(after.revision).toBe(before.revision);
    expect(after.residues).toBe(before.residues);
    expect((await shortcutEvents(page)).at(-1)).toMatchObject({
      kind: "refused",
      reason: "shortcut.repeat",
    });

    // The menu guard holds even when the editor retains keyboard focus.
    await page.evaluate(() => {
      const api = window.__OVE_ADAPTER_HARNESS__!;
      api.clearShortcutEvents();
      api.setMenuOpen(true);
    });
    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Delete");
    after = await coreDocument(page, "a-row");
    expect(after.revision).toBe(before.revision);
    expect(after.residues).toBe(before.residues);
    expect((await shortcutEvents(page)).at(-1)).toMatchObject({
      kind: "refused",
      reason: "shortcut.menu-open",
    });

    // The dialog guard holds under the same focus condition.
    await page.evaluate(() => {
      const api = window.__OVE_ADAPTER_HARNESS__!;
      api.setMenuOpen(false);
      api.clearShortcutEvents();
      api.setDialogOpen(true);
    });
    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Delete");
    after = await coreDocument(page, "a-row");
    expect(after.revision).toBe(before.revision);
    expect(after.residues).toBe(before.residues);
    expect((await shortcutEvents(page)).at(-1)).toMatchObject({
      kind: "refused",
      reason: "shortcut.dialog-open",
    });

    // With the overlays closed the same key really edits, so the guard is not
    // just an inert keyboard.
    await page.evaluate(() => window.__OVE_ADAPTER_HARNESS__!.setDialogOpen(false));
    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Delete");
    after = await coreDocument(page, "a-row");
    expect(after.revision).toBe(before.revision + 1);
    expect(after.residues).toBe(expected);
    expect((await shortcutEvents(page)).at(-1)).toMatchObject({
      kind: "command",
      command: "delete",
      status: "accepted",
    });
    expect(pageErrors).toEqual([]);
  });

  test("per-surface selection survives a document switch and is reported from core", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await openHarness(page);
    await mountTwoDocuments(page);

    await page.evaluate(() => {
      const api = window.__OVE_ADAPTER_HARNESS__!;
      api.setSelection("a-row", {
        kind: "ranges",
        spans: [{ kind: "range", start: 40, end: 50 }],
      });
      api.setSelection("b-row", { kind: "caret", position: 7 });
    });
    const aSelectionBefore = await workspaceSelection(page, CIRCULAR, "a-row");
    const bSelectionBefore = await workspaceSelection(page, LINEAR, "b-row");

    await page.evaluate(() => {
      const api = window.__OVE_ADAPTER_HARNESS__!;
      api.activateDocument("doc-annotated-linear");
      api.activateDocument("doc-annotated-circular");
    });

    expect(await workspaceSelection(page, CIRCULAR, "a-row")).toEqual(aSelectionBefore);
    expect(await workspaceSelection(page, LINEAR, "b-row")).toEqual(bSelectionBefore);
    expect(aSelectionBefore).toEqual({
      documentId: CIRCULAR,
      surfaceId: "a-row",
      spans: [{ kind: "range", start: 40, end: 50 }],
      caret: null,
    });
    expect(bSelectionBefore).toEqual({
      documentId: LINEAR,
      surfaceId: "b-row",
      spans: [],
      caret: 7,
    });
    // The OVE view mirrors the same selection independently per surface.
    expect((await state(page, "a-row")).selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 40, end: 50 }],
    });
    expect((await state(page, "b-row")).selection).toEqual({ kind: "caret", position: 7 });

    // Select-all is routed through the policy and is visible in core and in
    // the mounted OVE view.
    await clearShortcutEvents(page);
    await focusHotkeys(page, "a-row");
    await page.keyboard.press("Control+a");
    const length = (await coreDocument(page, "a-row")).residues.length;
    const selectAll = await workspaceSelection(page, CIRCULAR, "a-row");
    expect(selectAll.spans).toEqual([{ kind: "range", start: 0, end: length }]);
    expect((await state(page, "a-row")).selection).toEqual({
      kind: "ranges",
      spans: [{ kind: "range", start: 0, end: length }],
    });
    expect((await shortcutEvents(page)).at(-1)).toMatchObject({
      kind: "command",
      command: "select-all",
      executed: "select-all",
    });
    expect(pageErrors).toEqual([]);
  });
});
