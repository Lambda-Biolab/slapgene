import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

/**
 * Set Topology dialog E2E.
 *
 * The flow runs against the real Electron renderer, the real core authority and
 * the pinned OVE surfaces. The committed pUC19 GenBank fixture is copied into a
 * temporary workspace; the junction-annotation refusal uses the committed EMBL
 * fixture whose features wrap its origin. No shipped fixture is modified.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "set-topology-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const WRAP_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/joined_features.embl",
);
const PUC19_LENGTH = 2686;

/** Match the shared fixture's documented window sizes for this spec too. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly puc19: string;
  readonly wrap: string;
  readonly linearSave: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-set-topology-"));
  const puc19 = path.join(root, "pUC19.gb");
  const wrap = path.join(root, "joined_features.embl");
  copyFileSync(PUC19_FIXTURE, puc19);
  copyFileSync(WRAP_FIXTURE, wrap);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    puc19,
    wrap,
    linearSave: path.join(root, "pUC19-linear.gb"),
  };
}

function launchEnvironment(workspace: Workspace): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  return environment;
}

async function launchApp(
  workspace: Workspace,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

type Seam = {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
};

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
        .__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  const item = await menuItem(page, "File", /^Save As/);
  await item.click();
  await expect.poll(() => existsSync(target)).toBe(true);
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
}

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function openSetTopology(page: Page): Promise<void> {
  const item = await menuItem(page, "Edit", /^Set Topology/);
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("set-topology-dialog")).toBeVisible();
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

interface Facts {
  readonly length: string;
  readonly revision: string;
  readonly history: string;
  readonly topology: string;
  readonly dirty: string;
  readonly features: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      revision: text("info-document-revision"),
      history: text("info-document-history"),
      topology: text("info-document-topology"),
      dirty: text("info-document-dirty"),
      features: text("info-document-features"),
    };
  });
}

/** The sequence the pinned OVE row view renders, read from its own props. */
async function renderedSequence(page: Page): Promise<string> {
  await openView(page, "Sequence");
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
  await expect(
    page.locator('.ove-surface--active[data-panel="sequence"] .veRowView'),
  ).toContainText(/[ACGT]/);
  return page.evaluate(() => {
    const node = document.querySelector('.ove-surface--active[data-panel="sequence"] .veRowView');
    if (node === null) throw new Error("sequence row is not mounted");
    const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    if (fiberKey === undefined) throw new Error("sequence row has no React fiber");
    interface Fiber {
      readonly memoizedProps?: {
        readonly sequence?: unknown;
        readonly sequenceData?: { readonly sequence?: unknown };
      };
      readonly return?: Fiber | null;
    }
    const sequenceOf = (fiber: Fiber): string | null => {
      const candidate =
        fiber.memoizedProps?.sequence ?? fiber.memoizedProps?.sequenceData?.sequence;
      return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    };
    let fiber = (node as unknown as Record<string, unknown>)[fiberKey] as Fiber | null;
    while (fiber !== null && fiber !== undefined) {
      const sequence = sequenceOf(fiber);
      if (sequence !== null) return sequence;
      fiber = fiber.return ?? null;
    }
    throw new Error("sequence row has no sequence prop");
  });
}

/** Each feature row's visible text plus its own location cell. */
async function featureSignature(page: Page): Promise<string[]> {
  await openView(page, "Features");
  return page
    .getByTestId("features-table")
    .getByTestId("features-table-row")
    .evaluateAll((rows) =>
      rows.map((row) => {
        const location =
          row.querySelector('[data-testid="feature-location"]')?.textContent?.trim() ?? "";
        return `${row.textContent?.trim() ?? ""}|${location}`;
      }),
    );
}

/**
 * The map surface is the pinned OVE panel for the document's topology: the
 * circular panel for a plasmid and OVE's LinearView for a linear molecule, the
 * same switch SnapGene's map view makes. A circle drawn over a linear sequence
 * is not a linear map, so the linear case must mount LinearView.
 */
async function expectMapTopology(page: Page, topology: "linear" | "circular"): Promise<void> {
  const map = page.locator('.ove-surface--active[data-panel="map"]');
  if (topology === "circular") {
    await expect(map.locator(".veCircularView")).toBeVisible();
    await expect(map.locator(".veLinearView")).toHaveCount(0);
  } else {
    await expect(map.locator(".veLinearView")).toBeVisible();
    await expect(map.locator(".veCircularView")).toHaveCount(0);
  }
}

test("linearizes pUC19 with one command, keeps residues and features exact, and saves the new topology", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    const opened = await facts(page);
    expect(opened.length).toBe(`${PUC19_LENGTH} bp`);
    expect(opened.topology).toBe("circular");
    expect(opened.revision).toBe("0");
    expect(opened.history).toBe("");

    const residuesBefore = await renderedSequence(page);
    expect(residuesBefore).toHaveLength(PUC19_LENGTH);
    const featuresBefore = await featureSignature(page);

    // The dialog shows the current topology and how the same value behaves.
    await openSetTopology(page);
    const dialog = page.getByTestId("set-topology-dialog");
    await expect(dialog.getByTestId("set-topology-current")).toContainText("circular");
    await expect(dialog.getByTestId("set-topology-current")).toContainText("2,686 bp");
    await expect(dialog.getByTestId("set-topology-circular")).toBeChecked();
    await expect(dialog.getByTestId("set-topology-warning")).toHaveAttribute("data-tone", "info");
    await expect(dialog.getByTestId("set-topology-warning")).toContainText("already circular");
    await expect(dialog.getByTestId("set-topology-origin-unavailable")).toContainText(
      "not available",
    );

    // Choosing Linear states the junction-annotation refusal before it is submitted.
    await dialog.getByTestId("set-topology-linear").check();
    await expect(dialog.getByTestId("set-topology-warning")).toHaveAttribute(
      "data-tone",
      "caution",
    );
    await expect(dialog.getByTestId("set-topology-warning")).toContainText(
      "feature.wrap-on-linear",
    );
    await expect(dialog.getByTestId("set-topology-command")).toContainText("origin none (linear)");

    await dialog.getByTestId("set-topology-submit").click();
    await expect(dialog).toHaveCount(0);

    // One apply is one revision and one History node.
    const linear = await facts(page);
    expect(linear.topology).toBe("linear");
    expect(linear.revision).toBe("1");
    expect(linear.history).toBe("2");
    expect(linear.dirty).toBe("unsaved changes");
    expect(linear.length).toBe(`${PUC19_LENGTH} bp`);
    expect(linear.features).toBe(opened.features);

    // The map, status bar, History and sequence all follow the new topology.
    await openView(page, "Map");
    await expectMapTopology(page, "linear");
    await expect(
      page.locator('.document-surfaces__document--active [data-testid="ove-surface-map"]'),
    ).toHaveAttribute("data-revision", "1");
    await expect(page.getByTestId("status-document-topology")).toContainText("linear");
    await expect(page.getByTestId("status-document-length")).toContainText("2686 bp");
    await openView(page, "History");
    await expect(
      page.getByTestId("history-label").filter({ hasText: "Set topology linear" }),
    ).toHaveCount(1);

    // Residues are byte-identical and every feature is untouched.
    expect(await renderedSequence(page)).toBe(residuesBefore);
    expect(await featureSignature(page)).toEqual(featuresBefore);

    // A digest and the gel dialog both start from the new document topology.
    await page.keyboard.press("Control+e");
    const picker = page.getByTestId("enzyme-picker-dialog");
    await expect(picker).toBeVisible();
    await picker.getByRole("checkbox", { name: "EcoRI (GAATTC)", exact: true }).check();
    await picker.getByTestId("enzyme-picker-done").click();
    await expect(picker).toHaveCount(0);
    const digestItem = await menuItem(page, "Actions", /^Digest into Fragments/);
    await digestItem.click();
    const digest = page.getByTestId("digest-dialog");
    await expect(digest.getByTestId("digest-document")).toContainText("linear");
    await expect(digest.getByTestId("digest-summary")).toContainText("from the linear document");
    await page.keyboard.press("Escape");
    await expect(digest).toHaveCount(0);

    // A gel document snapshots the new topology: a linear source is a linear
    // lane, not the supercoiled default a circular source would carry.
    const gelItem = await menuItem(page, "Tools", /^Simulate Agarose Gel/);
    await gelItem.click();
    const createGel = page.getByTestId("gel-create-dialog");
    await expect(createGel).toBeVisible();
    await createGel.getByTestId("gel-create-choose").click();
    await createGel.getByTestId("gel-create-choose-open").click();
    await createGel.getByTestId("gel-create-open-document").first().click();
    await createGel.getByTestId("gel-create-submit").click();
    await expect(page.getByTestId("gel-view")).toBeVisible();
    await expect(
      page
        .locator('[data-testid="gel-lane-row"][data-kind="sample"]')
        .first()
        .getByTestId("gel-lane-topology"),
    ).toHaveText("Linear source");
    await page.getByTestId("gel-close").click();
    await page.getByTestId("document-tab").first().click();
    await expect(page.getByTestId("gel-view")).toHaveCount(0);

    // Undo restores circular, redo applies the one command again.
    await page.keyboard.press("Control+z");
    const undone = await facts(page);
    expect(undone.topology).toBe("circular");
    expect(undone.revision).toBe("2");
    await openView(page, "Map");
    await expectMapTopology(page, "circular");
    await page.keyboard.press("Control+Shift+z");
    const redone = await facts(page);
    expect(redone.topology).toBe("linear");
    expect(redone.revision).toBe("3");
    await openView(page, "Map");
    await expectMapTopology(page, "linear");

    // Save and reopen keeps the topology and the residues.
    await saveAs(page, app, workspace.linearSave);
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await openFile(page, app, workspace.linearSave);
    const reopened = await facts(page);
    expect(reopened.topology).toBe("linear");
    expect(reopened.length).toBe(`${PUC19_LENGTH} bp`);
    expect(reopened.features).toBe(opened.features);
    expect(reopened.dirty).toBe("saved");
    expect(await renderedSequence(page)).toBe(residuesBefore);

    // A same-value Apply submits nothing: no revision, no History, no dirty mark.
    await openSetTopology(page);
    await expect(dialog.getByTestId("set-topology-linear")).toBeChecked();
    await expect(dialog.getByTestId("set-topology-warning")).toContainText("already linear");
    await dialog.getByTestId("set-topology-submit").click();
    await expect(dialog).toHaveCount(0);
    expect(await facts(page)).toEqual(reopened);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses linearizing a feature that wraps the origin instead of truncating it", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.wrap);
    const opened = await facts(page);
    expect(opened.topology).toBe("circular");
    expect(opened.revision).toBe("0");
    expect(opened.history).toBe("");
    const featuresBefore = await featureSignature(page);
    expect(featuresBefore.length).toBeGreaterThan(1);

    await openSetTopology(page);
    const dialog = page.getByTestId("set-topology-dialog");
    await dialog.getByTestId("set-topology-linear").check();
    await dialog.getByTestId("set-topology-submit").click();

    // The dialog keeps the authority's named refusal and stays open.
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("set-topology-error-code")).toHaveText(
      "feature.wrap-on-linear",
    );
    await expect(dialog.getByTestId("set-topology-error")).toContainText("circular-wrap");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    // No partial change: topology, revision, History and every feature are as before.
    const after = await facts(page);
    expect(after).toEqual(opened);
    expect(await featureSignature(page)).toEqual(featuresBefore);
    await openView(page, "Map");
    await expectMapTopology(page, "circular");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
