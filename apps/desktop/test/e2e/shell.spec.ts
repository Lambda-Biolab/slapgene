import type { Locator, Page } from "@playwright/test";
import { TEST_BUILD_ID, expect, test } from "./fixtures";

const MENU_LABELS = [
  "File",
  "Edit",
  "View",
  "Enzymes",
  "Features",
  "Primers",
  "Actions",
  "Tools",
  "Window",
  "Help",
] as const;

const VIEW_LABELS = ["Map", "Sequence", "Enzymes", "Features", "Primers", "History"] as const;

/**
 * The focus-ring colour of the resolved theme, read from the token the ring
 * itself uses. The shell starts in whichever appearance the preference and the
 * operating system resolve, so a fixed light value would fail on a dark start.
 */
async function focusRingColour(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.color = "var(--og-color-focus)";
    probe.style.position = "absolute";
    probe.hidden = true;
    document.body.append(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  });
}

interface RegionRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function expectVisibleFocus(page: Page): Promise<void> {
  const focus = await page.evaluate(() => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) return null;
    const style = getComputedStyle(element);
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
    };
  });
  expect(focus, "an element must own focus").not.toBeNull();
  expect(focus?.outlineStyle).toBe("solid");
  expect(Number.parseFloat(focus?.outlineWidth ?? "0")).toBeGreaterThanOrEqual(2);
  expect(focus?.outlineColor).toBe(await focusRingColour(page));
}

/** A floating view-tab card may inset a few pixels from the document top. */
function viewTabsAtDocumentTop(viewTabsTop: number, documentTop: number): boolean {
  return viewTabsTop >= documentTop - 1 && viewTabsTop - documentTop <= 8;
}

test.describe("foundation shell chrome", () => {
  test("opens a visible desktop window with the foundation shell", async ({
    appWindow,
    electronApp,
  }) => {
    await expect(appWindow.getByRole("heading", { name: "Map view" })).toBeVisible();
    expect(appWindow.url()).toBe("app://bundle/index.html");
    expect(await appWindow.title()).toBe("SlapGene");

    const windowState = await electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return window === undefined
        ? null
        : {
            visible: window.isVisible(),
            bounds: window.getBounds(),
            count: BrowserWindow.getAllWindows().length,
          };
    });
    expect(windowState?.visible).toBe(true);
    expect(windowState?.count).toBe(1);
    expect(windowState?.bounds.width).toBeGreaterThanOrEqual(960);
    expect(windowState?.bounds.height).toBeGreaterThanOrEqual(640);

    const bounds = await appWindow.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      title: document.title,
      lang: document.documentElement.lang,
      theme: document.documentElement.dataset["theme"],
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
    }));
    expect(bounds.width).toBeGreaterThanOrEqual(960);
    expect(bounds.height).toBeGreaterThanOrEqual(600);
    expect(bounds.lang).toBe("en");
    // The shell always resolves a theme; which one depends on the stored
    // preference and the operating system, so assert the contract rather than
    // a fixed light appearance.
    expect(["light", "dark"]).toContain(bounds.theme);
    expect(bounds.colorScheme).toBe(bounds.theme);
  });

  test("renders the reference chrome structure with honest unavailable states", async ({
    appWindow,
  }) => {
    const menubar = appWindow.getByRole("menubar", { name: "Application menu" });
    await expect(menubar.locator(".menubar__brand")).toHaveText("SlapGene");
    await expect(menubar).not.toContainText("Foundation");
    await expect(menubar.getByRole("menuitem")).toHaveCount(10);
    await expect(menubar.getByRole("menuitem")).toHaveText([...MENU_LABELS]);
    for (const label of MENU_LABELS) {
      await expect(menubar.getByRole("menuitem", { name: label, exact: true })).toHaveAttribute(
        "aria-haspopup",
        "menu",
      );
    }

    const project = appWindow.getByRole("complementary", { name: "Project" });
    await expect(project.getByText("No folder opened")).toBeVisible();
    await expect(project.getByRole("button", { name: "Open Folder, unavailable" })).toBeDisabled();
    await expect(project.getByRole("button", { name: "Open File" })).toBeEnabled();
    await expect(project.getByText("No files are open.")).toBeVisible();

    const toolbar = appWindow.getByRole("toolbar", { name: "Document toolbar" });
    await expect(toolbar.getByRole("button")).toHaveCount(9);
    await expect(toolbar.locator(".og-toolbar-button .og-icon")).toHaveCount(9);
    for (const label of ["Save", "Undo", "Redo", "Cut", "Copy", "Paste", "Print"]) {
      const button = toolbar.getByRole("button", { name: `${label}, unavailable` });
      await expect(button).toBeDisabled();
      await expect(button.locator(".og-toolbar-button__label")).toHaveText(label);
    }
    await expect(toolbar.getByText("No document loaded")).toBeVisible();
    await expect(toolbar.getByRole("button", { name: "Project" })).toBeEnabled();
    await expect(toolbar.getByRole("button", { name: "Project" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(toolbar.getByRole("button", { name: "Info" })).toBeEnabled();

    await expect(appWindow.getByTestId("document-tabs-empty")).toContainText("No documents open");
    await expect(appWindow.getByRole("tablist", { name: "Open documents" })).toHaveCount(0);
    await expect(appWindow.getByTestId("document-tab-dirty")).toHaveCount(0);
    await expect(
      appWindow.getByRole("button", { name: "New document, unavailable" }),
    ).toBeDisabled();
    await expect(
      appWindow.getByRole("button", { name: "Document actions, unavailable" }),
    ).toBeDisabled();
    await expect(
      appWindow.getByRole("button", { name: "Close document, unavailable" }),
    ).toBeDisabled();
    await expect(appWindow.getByTestId("document-empty-state")).toContainText("No document open");

    const viewTabs = appWindow.getByRole("tablist", { name: "Document views" });
    await expect(viewTabs.getByRole("tab")).toHaveText([...VIEW_LABELS]);

    const toolStrip = appWindow.getByRole("navigation", { name: "Viewer display tools" });
    await expect(toolStrip.getByRole("button")).toHaveCount(6);
    // With no document, every display toggle is disabled and named.
    for (const label of [
      "Show enzymes",
      "Show features",
      "Show primers",
      "Show translations and ORFs",
      "Show locations",
    ] as const) {
      await expect(toolStrip.getByRole("button", { name: `${label}, unavailable` })).toBeDisabled();
    }
    await expect(
      toolStrip.getByRole("button", { name: "Show alignments, unavailable" }),
    ).toBeDisabled();

    const info = appWindow.getByRole("complementary", { name: "Info" });
    await expect(info).toBeVisible();
    await expect(info.getByRole("tablist", { name: "Info sections" })).toHaveCount(0);
    await expect(info).toContainText("No document is loaded");
    await expect(appWindow.getByTestId("shell-build-id")).toBeHidden();
    await info.getByTestId("info-system").locator("summary").click();
    await expect(appWindow.getByTestId("shell-build-id")).toHaveText(TEST_BUILD_ID);

    const status = appWindow.getByRole("contentinfo");
    await expect(status).toContainText("Document workspace");
    await expect(status).toContainText("Not feature complete");
    await expect(status.getByTestId("status-document-length")).toContainText("No document");
    await expect(status.getByTestId("status-document-topology")).toContainText("Unavailable");
    await expect(status.getByTestId("status-document-save")).toContainText("No document");
    await expect(status.getByTestId("status-enzyme-set")).toContainText("Enzyme set");
    await expect(status.getByTestId("status-enzyme-set")).toContainText("Common cutters");
    await expect(status.getByTestId("status-enzyme-count")).toContainText("Enzymes");
    await expect(status.getByTestId("status-enzyme-count")).toContainText("14 selected");
    await expect(status.getByTestId("status-network")).toContainText("Offline");
    await expect(status.getByTestId("status-build")).toContainText(TEST_BUILD_ID);

    await expect(appWindow.getByRole("separator", { name: "Resize project rail" })).toHaveAttribute(
      "aria-orientation",
      "vertical",
    );
    await expect(appWindow.getByRole("separator", { name: "Resize info panel" })).toHaveAttribute(
      "aria-orientation",
      "vertical",
    );
  });

  test("opens every menu as a real dropdown and marks unimplemented commands unavailable", async ({
    appWindow,
  }) => {
    const menubar = appWindow.getByRole("menubar", { name: "Application menu" });

    for (const label of MENU_LABELS) {
      const trigger = menubar.getByRole("menuitem", { name: label, exact: true });
      await trigger.click();
      const menu = appWindow.getByRole("menu", { name: `${label} menu` });
      await expect(menu).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");

      const itemCount = await menu.getByRole("menuitem").count();
      expect(itemCount, `${label} menu items`).toBeGreaterThanOrEqual(7);

      const unavailable = menu.locator('[data-availability="unavailable"]');
      const available = menu.locator('[data-availability="available"]');
      expect(await unavailable.count(), `${label} unavailable items`).toBeGreaterThan(0);

      const expectedAvailable: Record<string, number> = {
        File: 4,
        Edit: 2,
        // The Appearance submenu is deliberately always available: it needs no
        // document, selection or busy state, so it counts while the rest of the
        // View commands do not.
        View: 8,
        Enzymes: 6,
        Features: 0,
        Primers: 1,
        // All six cloning families are real submenu navigators; their leaf
        // commands carry the no-document refusal, asserted separately below.
        Actions: 6,
        Tools: 2,
        Window: 0,
        Help: 2,
      };
      expect(
        await available.count(),
        `${label} exposes only working commands while no document is open`,
      ).toBe(expectedAvailable[label]);

      const firstUnavailable = unavailable.first();
      await expect(firstUnavailable).toHaveAttribute("aria-disabled", "true");
      await expect(firstUnavailable.locator(".og-menu__state")).toHaveText("Unavailable");
      await expect(firstUnavailable).toHaveAttribute("aria-label", /, unavailable$/);

      await appWindow.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
    }

    const actionNavigators = [
      "Gateway Cloning",
      "Gibson Assembly®",
      "In-Fusion Cloning",
      "NEBuilder HiFi DNA Assembly®",
      "TA or GC Cloning",
      "TOPO Cloning",
    ] as const;
    const actionsTrigger = menubar.getByRole("menuitem", { name: "Actions", exact: true });
    await actionsTrigger.click();
    const actionsMenu = appWindow.getByRole("menu", { name: "Actions menu" });
    await expect(actionsMenu).toBeVisible();

    const availableNavigators = actionsMenu.locator('[data-availability="available"]');
    await expect(availableNavigators).toHaveCount(actionNavigators.length);
    await expect(availableNavigators.locator(".og-menu__item-label")).toHaveText([
      ...actionNavigators,
    ]);
    for (const label of actionNavigators) {
      const navigator = actionsMenu.getByRole("menuitem", { name: label, exact: true });
      await expect(navigator).toHaveAttribute("data-submenu", "true");
      await expect(navigator).toHaveAttribute("aria-haspopup", "menu");
      await expect(navigator).toHaveAttribute("aria-disabled", "false");
    }

    const topLevelCommands = actionsMenu.locator('[data-availability="unavailable"]');
    expect(await topLevelCommands.count()).toBeGreaterThan(0);
    for (const command of await topLevelCommands.all()) {
      await expect(command).toHaveAttribute("aria-disabled", "true");
      await expect(command).not.toHaveAttribute("data-submenu", "true");
    }

    for (const [index, label] of actionNavigators.entries()) {
      if (index > 0) {
        await actionsTrigger.click();
        await expect(actionsMenu).toBeVisible();
      }
      await actionsMenu.getByRole("menuitem", { name: label, exact: true }).click();
      const submenu = appWindow.getByRole("menu", { name: label, exact: true });
      await expect(submenu).toBeVisible();
      const commands = submenu.getByRole("menuitem");
      expect(await commands.count(), `${label} submenu commands`).toBeGreaterThan(0);
      await expect(submenu.locator('[data-availability="available"]')).toHaveCount(0);
      for (const command of await commands.all()) {
        await expect(command).toHaveAttribute("aria-disabled", "true");
        await expect(command).toHaveAttribute("data-availability", "unavailable");
        await expect(command.locator(".og-menu__state")).toHaveText("Unavailable");
      }
      await appWindow.keyboard.press("Escape");
      await expect(actionsMenu).toBeHidden();
    }

    const fileTrigger = menubar.getByRole("menuitem", { name: "File", exact: true });
    await fileTrigger.click();
    await expect(appWindow.getByRole("menu", { name: "File menu" })).toBeVisible();
    const documentView = appWindow.getByRole("main", { name: "Document" });
    const documentBox = await documentView.boundingBox();
    if (documentBox === null) throw new Error("the document view is not laid out");
    // The open File dropdown overhangs the document view's left edge, so click
    // a point on the document clear of the menu.
    await documentView.click({ position: { x: documentBox.width - 20, y: 20 } });
    await expect(appWindow.getByRole("menu", { name: "File menu" })).toBeHidden();
  });

  test("runs available menu actions and never opens a placeholder dialog", async ({
    appWindow,
  }) => {
    const menubar = appWindow.getByRole("menubar", { name: "Application menu" });
    const viewTrigger = menubar.getByRole("menuitem", { name: "View", exact: true });

    await viewTrigger.click();
    await appWindow
      .getByRole("menu", { name: "View menu" })
      .getByRole("menuitem", {
        name: "History",
        exact: true,
      })
      .click();
    await expect(appWindow.getByRole("tab", { name: "History" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(appWindow.getByRole("menu", { name: "View menu" })).toBeHidden();
    await expect(viewTrigger).toBeFocused();

    const infoToggle = appWindow
      .getByRole("toolbar", { name: "Document toolbar" })
      .getByRole("button", { name: "Info" });
    await viewTrigger.click();
    await appWindow
      .getByRole("menu", { name: "View menu" })
      .getByRole("menuitem", {
        name: "Info Panel",
        exact: true,
      })
      .click();
    await expect(infoToggle).toHaveAttribute("aria-pressed", "false");
    await expect(appWindow.getByRole("complementary", { name: "Info" })).toBeHidden();

    await viewTrigger.click();
    await appWindow
      .getByRole("menu", { name: "View menu" })
      .getByRole("menuitem", {
        name: "Map",
        exact: true,
      })
      .click();
    await expect(appWindow.getByRole("tab", { name: "Map" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(appWindow.getByRole("heading", { name: "Map view" })).toBeVisible();

    await viewTrigger.click();
    await appWindow
      .getByRole("menu", { name: "View menu" })
      .getByRole("menuitem", {
        name: "Info Panel",
        exact: true,
      })
      .click();
    await expect(infoToggle).toHaveAttribute("aria-pressed", "true");

    await menubar.getByRole("menuitem", { name: "File", exact: true }).click();
    const fileMenu = appWindow.getByRole("menu", { name: "File menu" });
    const unavailable = fileMenu.getByRole("menuitem", {
      name: /^New Protein File.*, unavailable$/,
    });
    await unavailable.dispatchEvent("click");
    await expect(appWindow.getByRole("dialog")).toHaveCount(0);
    await expect(fileMenu).toBeVisible();
    await appWindow.keyboard.press("Escape");
  });

  test("supports menu-bar and tab roving focus with a visible focus ring", async ({
    appWindow,
  }) => {
    const menubar = appWindow.getByRole("menubar", { name: "Application menu" });
    const fileTrigger = menubar.getByRole("menuitem", { name: "File", exact: true });
    const editTrigger = menubar.getByRole("menuitem", { name: "Edit", exact: true });

    await fileTrigger.focus();
    await appWindow.keyboard.press("ArrowRight");
    await expect(editTrigger).toBeFocused();
    await appWindow.keyboard.press("ArrowLeft");
    await expect(fileTrigger).toBeFocused();

    await appWindow.keyboard.press("Enter");
    const fileMenu = appWindow.getByRole("menu", { name: "File menu" });
    await expect(fileMenu).toBeVisible();
    await expect(fileMenu.getByRole("menuitem").first()).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("ArrowDown");
    await expect(fileMenu.getByRole("menuitem").nth(1)).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("ArrowRight");
    const editMenu = appWindow.getByRole("menu", { name: "Edit menu" });
    await expect(editMenu).toBeVisible();
    await expect(editMenu.getByRole("menuitem").first()).toBeFocused();
    await expect(fileTrigger).toHaveAttribute("aria-expanded", "false");
    await expect(editTrigger).toHaveAttribute("aria-expanded", "true");

    await appWindow.keyboard.press("Escape");
    await expect(editMenu).toBeHidden();
    await expect(editTrigger).toBeFocused();

    const viewTabs = appWindow.getByRole("tablist", { name: "Document views" });
    await viewTabs.getByRole("tab", { name: "Map" }).focus();
    await appWindow.keyboard.press("ArrowRight");
    await expect(viewTabs.getByRole("tab", { name: "Sequence" })).toBeFocused();
    await expect(viewTabs.getByRole("tab", { name: "Sequence" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("End");
    await expect(viewTabs.getByRole("tab", { name: "History" })).toBeFocused();
    await appWindow.keyboard.press("Home");
    await expect(viewTabs.getByRole("tab", { name: "Map" })).toBeFocused();
    await appWindow.keyboard.press("Control+4");
    await expect(viewTabs.getByRole("tab", { name: "Features" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("keeps a predictable keyboard focus order through the chrome", async ({ appWindow }) => {
    await appWindow.keyboard.press("Control+1");
    await expect(appWindow.getByRole("tab", { name: "Map" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const menubar = appWindow.getByRole("menubar", { name: "Application menu" });
    await menubar.getByRole("menuitem", { name: "File", exact: true }).focus();

    const railSplitter = appWindow.getByRole("separator", { name: "Resize project rail" });
    await appWindow.keyboard.press("Tab");
    await expect(appWindow.getByRole("button", { name: "Open File" })).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("Tab");
    await expect(railSplitter).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("Tab");
    await expect(
      appWindow.getByRole("toolbar", { name: "Document toolbar" }).getByRole("button", {
        name: "Project",
      }),
    ).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("Tab");
    await expect(
      appWindow.getByRole("toolbar", { name: "Document toolbar" }).getByRole("button", {
        name: "Info",
      }),
    ).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("Tab");
    await expect(appWindow.getByRole("tab", { name: "Map" })).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("Tab");
    await expect(
      appWindow.getByRole("main", { name: "Document" }).getByRole("tabpanel"),
    ).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("Tab");
    await expect(appWindow.getByRole("separator", { name: "Resize info panel" })).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("Tab");
    await expect(appWindow.getByRole("button", { name: "Close info panel" })).toBeFocused();
    await expectVisibleFocus(appWindow);

    await appWindow.keyboard.press("Tab");
    await expect(appWindow.getByTestId("info-system").locator("summary")).toBeFocused();
    await expectVisibleFocus(appWindow);
  });

  test("resizes the chrome with keyboard and pointer without document state", async ({
    appWindow,
  }) => {
    const rail = appWindow.getByRole("complementary", { name: "Project" });
    const railSplitter = appWindow.getByRole("separator", { name: "Resize project rail" });

    await railSplitter.focus();
    await appWindow.keyboard.press("Home");
    await expect(railSplitter).toHaveAttribute("aria-valuenow", "200");
    await expect(railSplitter).toHaveAttribute("aria-valuetext", "200 pixels");

    for (let step = 0; step < 9; step += 1) {
      await appWindow.keyboard.press("ArrowRight");
    }
    await expect(railSplitter).toHaveAttribute("aria-valuenow", "272");
    const railWidth = await rail.evaluate((element) => element.getBoundingClientRect().width);
    expect(Math.round(railWidth)).toBe(272);

    await appWindow.keyboard.press("End");
    await expect(railSplitter).toHaveAttribute("aria-valuenow", "420");
    const expandedWidth = await rail.evaluate((element) => element.getBoundingClientRect().width);
    expect(Math.round(expandedWidth)).toBe(420);

    await appWindow.keyboard.press("Shift+ArrowLeft");
    await expect(railSplitter).toHaveAttribute("aria-valuenow", "388");

    const box = await railSplitter.boundingBox();
    expect(box).not.toBeNull();
    if (box !== null) {
      const centreX = box.x + box.width / 2;
      const centreY = box.y + box.height / 2;
      await appWindow.mouse.move(centreX, centreY);
      await appWindow.mouse.down();
      await appWindow.mouse.move(centreX + 16, centreY, { steps: 4 });
      await appWindow.mouse.up();
    }
    const afterPointer = Number.parseInt(
      (await railSplitter.getAttribute("aria-valuenow")) ?? "0",
      10,
    );
    expect(afterPointer).toBeGreaterThan(388);

    const infoSplitter = appWindow.getByRole("separator", { name: "Resize info panel" });
    const info = appWindow.getByRole("complementary", { name: "Info" });
    await infoSplitter.focus();
    const infoSplitterBefore = await infoSplitter.boundingBox();
    await appWindow.keyboard.press("ArrowLeft");
    await expect(infoSplitter).toHaveAttribute("aria-valuenow", "290");
    await expect(infoSplitter).toHaveAttribute("aria-valuetext", "290 pixels");
    const widenedWidth = await info.evaluate((element) => element.getBoundingClientRect().width);
    expect(Math.round(widenedWidth)).toBe(290);
    const infoSplitterWidened = await infoSplitter.boundingBox();
    expect(infoSplitterWidened).not.toBeNull();
    if (infoSplitterBefore !== null && infoSplitterWidened !== null) {
      // A pane after the splitter widens when the divider moves left.
      expect(infoSplitterWidened.x).toBeLessThan(infoSplitterBefore.x);
    }

    await appWindow.keyboard.press("ArrowRight");
    await expect(infoSplitter).toHaveAttribute("aria-valuenow", "282");
    const restoredWidth = await info.evaluate((element) => element.getBoundingClientRect().width);
    expect(Math.round(restoredWidth)).toBe(282);

    const infoSplitterRestored = await infoSplitter.boundingBox();
    expect(infoSplitterRestored).not.toBeNull();
    if (infoSplitterRestored !== null) {
      const centreX = infoSplitterRestored.x + infoSplitterRestored.width / 2;
      const centreY = infoSplitterRestored.y + infoSplitterRestored.height / 2;
      await appWindow.mouse.move(centreX, centreY);
      await appWindow.mouse.down();
      await appWindow.mouse.move(centreX + 16, centreY, { steps: 4 });
      await appWindow.mouse.up();
      await expect(infoSplitter).toHaveAttribute("aria-valuenow", "266");
      const draggedWidth = await info.evaluate((element) => element.getBoundingClientRect().width);
      expect(Math.round(draggedWidth)).toBe(266);
      const infoSplitterDragged = await infoSplitter.boundingBox();
      expect(infoSplitterDragged).not.toBeNull();
      if (infoSplitterDragged !== null) {
        // The divider follows the pointer: dragging right narrows the panel.
        expect(infoSplitterDragged.x).toBeGreaterThan(infoSplitterRestored.x);
      }
    }

    await expect(appWindow.getByText("No document loaded")).toBeVisible();
    await expect(appWindow.getByTestId("document-tabs-empty")).toContainText("No documents open");
    await expect(appWindow.getByRole("tablist", { name: "Open documents" })).toHaveCount(0);
  });

  test("toggles the Info panel and its System details from the keyboard", async ({ appWindow }) => {
    const info = appWindow.getByRole("complementary", { name: "Info" });
    await expect(info).toBeVisible();
    await expect(info.getByRole("tablist", { name: "Info sections" })).toHaveCount(0);
    await expect(info).toContainText("No document is loaded");

    const summary = info.getByTestId("info-system").locator("summary");
    await summary.click();
    await expect(appWindow.getByTestId("shell-build-id")).toHaveText(TEST_BUILD_ID);
    await expect(info).toContainText("Renderer sandbox enabled");
    await expect(info).toContainText("Node integration disabled");

    await summary.focus();
    await appWindow.keyboard.press("Enter");
    await expect(appWindow.getByTestId("shell-build-id")).toBeHidden();
    await appWindow.keyboard.press("Space");
    await expect(appWindow.getByTestId("shell-build-id")).toBeVisible();
    await expectVisibleFocus(appWindow);

    await appWindow.getByRole("button", { name: "Close info panel" }).click();
    await expect(info).toBeHidden();
    const toggle = appWindow
      .getByRole("toolbar", { name: "Document toolbar" })
      .getByRole("button", { name: "Info" });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    // Closing from the panel header returns focus to the toolbar toggle that
    // can restore it instead of dropping focus on the document body.
    await expect(toggle).toBeFocused();
    await toggle.click();
    await expect(info).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
  });

  test("lays out accessible shell landmarks in order at a fixed content viewport", async ({
    appWindow,
    electronApp,
  }) => {
    await appWindow.reload();
    await appWindow.waitForLoadState("domcontentloaded");

    const menubar = appWindow.getByRole("menubar", { name: "Application menu" });
    const documentTabs = appWindow.locator(".document-tabs");
    const toolbar = appWindow.getByRole("toolbar", { name: "Document toolbar" });
    const documentView = appWindow.getByRole("main", { name: "Document" });
    const viewTabs = appWindow.getByRole("tablist", { name: "Document views" });
    const projectRail = appWindow.getByRole("complementary", { name: "Project" });
    const infoPanel = appWindow.getByRole("complementary", { name: "Info" });
    const statusBar = appWindow.getByRole("contentinfo");
    const railSplitter = appWindow.getByRole("separator", { name: "Resize project rail" });
    const infoSplitter = appWindow.getByRole("separator", { name: "Resize info panel" });

    await expect(appWindow.getByRole("heading", { name: "Map view" })).toBeVisible();
    await expect(appWindow.getByTestId("shell-build-id")).toHaveText(TEST_BUILD_ID);

    // Put the shell in a SlapGene-owned empty-document state: Map view
    // selected, Info panel open on its System details, no menu open.
    await viewTabs.getByRole("tab", { name: "Map" }).click();
    const infoToggle = toolbar.getByRole("button", { name: "Info" });
    if ((await infoToggle.getAttribute("aria-pressed")) === "false") await infoToggle.click();
    const systemDetails = appWindow.getByTestId("info-system");
    if ((await systemDetails.getAttribute("open")) === null) {
      await systemDetails.locator("summary").click();
    }
    await expect(appWindow.getByTestId("shell-build-id")).toBeVisible();

    await electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
    });
    await appWindow.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800);

    const landmarks = [
      menubar,
      documentTabs,
      toolbar,
      documentView,
      viewTabs,
      projectRail,
      infoPanel,
      statusBar,
      railSplitter,
      infoSplitter,
    ];
    for (const landmark of landmarks) {
      await expect(landmark).toBeVisible();
    }
    await expect(documentTabs).toContainText("No documents open");
    await expect(infoPanel).toContainText("No document is loaded");
    await expect(statusBar).toContainText("SlapGene");
    await expect(statusBar).toContainText("Document workspace");
    await expect(statusBar.getByTestId("status-build")).toContainText(TEST_BUILD_ID);

    const viewport = await appWindow.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      openMenus: document.querySelectorAll('[role="menu"]').length,
    }));
    expect(viewport).toEqual({ width: 1280, height: 800, openMenus: 0 });

    const boxOf = async (locator: Locator): Promise<RegionRect> => {
      const box = await locator.boundingBox();
      if (box === null) throw new Error("shell landmark is not laid out");
      return box;
    };
    const [
      menubarBox,
      documentTabsBox,
      toolbarBox,
      documentBox,
      viewTabsBox,
      railBox,
      infoBox,
      statusBox,
      railSplitterBox,
      infoSplitterBox,
    ] = await Promise.all([
      boxOf(menubar),
      boxOf(documentTabs),
      boxOf(toolbar),
      boxOf(documentView),
      boxOf(viewTabs),
      boxOf(projectRail),
      boxOf(infoPanel),
      boxOf(statusBar),
      boxOf(railSplitter),
      boxOf(infoSplitter),
    ] as const);

    const viewportBox: RegionRect = { x: 0, y: 0, width: viewport.width, height: viewport.height };
    const expectWithin = (inner: RegionRect, outer: RegionRect, name: string): void => {
      expect(inner.x, `${name} left`).toBeGreaterThanOrEqual(outer.x - 1);
      expect(inner.y, `${name} top`).toBeGreaterThanOrEqual(outer.y - 1);
      expect(inner.x + inner.width, `${name} right`).toBeLessThanOrEqual(outer.x + outer.width + 1);
      expect(inner.y + inner.height, `${name} bottom`).toBeLessThanOrEqual(
        outer.y + outer.height + 1,
      );
    };

    for (const [name, box] of [
      ["menubar", menubarBox],
      ["document tabs", documentTabsBox],
      ["toolbar", toolbarBox],
      ["document view", documentBox],
      ["view tabs", viewTabsBox],
      ["project rail", railBox],
      ["info panel", infoBox],
      ["status bar", statusBox],
      ["project rail splitter", railSplitterBox],
      ["info panel splitter", infoSplitterBox],
    ] as const) {
      expect(box.width, `${name} width`).toBeGreaterThan(0);
      expect(box.height, `${name} height`).toBeGreaterThan(0);
      expectWithin(box, viewportBox, name);
    }

    const verticalOrder = {
      menubarAtTop: Math.abs(menubarBox.y) <= 1,
      menubarAboveDocumentTabs: menubarBox.y + menubarBox.height <= documentTabsBox.y + 1,
      documentTabsAboveToolbar: documentTabsBox.y + documentTabsBox.height <= toolbarBox.y + 1,
      toolbarAboveDocument: toolbarBox.y + toolbarBox.height <= documentBox.y + 1,
      documentAboveStatusBar: documentBox.y + documentBox.height <= statusBox.y + 1,
      statusBarAtBottom: Math.abs(statusBox.y + statusBox.height - viewport.height) <= 1,
      chromeSpansViewportWidth:
        Math.abs(menubarBox.x) <= 1 &&
        Math.abs(menubarBox.width - viewport.width) <= 1 &&
        Math.abs(statusBox.x) <= 1 &&
        Math.abs(statusBox.width - viewport.width) <= 1,
      documentTabsAlignedWithToolbar:
        Math.abs(documentTabsBox.x - toolbarBox.x) <= 1 &&
        Math.abs(documentTabsBox.width - toolbarBox.width) <= 1,
    };
    expect(verticalOrder).toEqual({
      menubarAtTop: true,
      menubarAboveDocumentTabs: true,
      documentTabsAboveToolbar: true,
      toolbarAboveDocument: true,
      documentAboveStatusBar: true,
      statusBarAtBottom: true,
      chromeSpansViewportWidth: true,
      documentTabsAlignedWithToolbar: true,
    });

    const horizontalOrder = {
      projectRailAtLeft: Math.abs(railBox.x) <= 1,
      projectRailBeforeDocumentTabs: railBox.x + railBox.width <= documentTabsBox.x + 1,
      railSplitterBetweenRailAndDocument:
        railBox.x + railBox.width <= railSplitterBox.x + 1 &&
        railSplitterBox.x + railSplitterBox.width <= documentTabsBox.x + 1,
      documentBeforeInfoSplitter: documentBox.x + documentBox.width <= infoSplitterBox.x + 1,
      infoSplitterBeforeInfoPanel: infoSplitterBox.x + infoSplitterBox.width <= infoBox.x + 1,
      viewTabsLeftOfInfoPanel: viewTabsBox.x + viewTabsBox.width <= infoSplitterBox.x + 1,
      infoPanelAtRight: Math.abs(infoBox.x + infoBox.width - viewport.width) <= 1,
    };
    expect(horizontalOrder).toEqual({
      projectRailAtLeft: true,
      projectRailBeforeDocumentTabs: true,
      railSplitterBetweenRailAndDocument: true,
      documentBeforeInfoSplitter: true,
      infoSplitterBeforeInfoPanel: true,
      viewTabsLeftOfInfoPanel: true,
      infoPanelAtRight: true,
    });

    expectWithin(viewTabsBox, documentBox, "view tabs inside document view");
    expect(viewTabsAtDocumentTop(viewTabsBox.y, documentBox.y)).toBe(true);
    expect(viewTabsBox.y).toBeGreaterThanOrEqual(toolbarBox.y + toolbarBox.height - 1);
    expect(railBox.y).toBeGreaterThanOrEqual(menubarBox.y + menubarBox.height - 1);
    expect(railBox.y + railBox.height).toBeLessThanOrEqual(statusBox.y + 1);
    expect(infoBox.y).toBeGreaterThanOrEqual(toolbarBox.y + toolbarBox.height - 1);
    expect(infoBox.y + infoBox.height).toBeLessThanOrEqual(statusBox.y + 1);

    // At a known content viewport the document surface stays the widest
    // landmark and takes at least half of the window width.
    expect(documentBox.width).toBeGreaterThan(Math.max(railBox.width, infoBox.width));
    expect(documentBox.width).toBeGreaterThanOrEqual(viewport.width / 2);
    expect(documentBox.height).toBeGreaterThan(viewTabsBox.height);
  });
});
