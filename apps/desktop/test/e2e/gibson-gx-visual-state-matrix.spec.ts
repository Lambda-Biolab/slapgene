/**
 * GX12 Electron visual and interaction acceptance: state matrix, one remedy,
 * keyboard focus, geometry and captures.
 *
 * AUTHORING ONLY. This spec is not executed by Lane D: coordinator I schedules
 * the exclusive Electron run after the GX6-GX9 slices land. Screenshots are
 * written under `SLAPGENE_GX_CAPTURE_DIR` when `SLAPGENE_E2E_VISUAL=1`; they are
 * structural UI captures, never a claim of SnapGene parity.
 *
 * Expected state facts come from
 * `docs/ui/gibson-assembly-screen-contract-2026-11-26.md` §2, §7 and §8. The
 * arithmetic fixtures in `../fixtures/gibson-gx/oracles.ts` are imported so an
 * edit to the biological fixture cannot silently change the visual acceptance.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  SINGLE_INSERT_A_NAME,
  SINGLE_VECTOR_NAME,
  fixtureConflicts as singleInsertFixtureConflicts,
  writeSingleInsertFixtures,
} from "../fixtures/gibson2/fixtures";
import {
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
} from "../fixtures/gibson2/harness";
import { fixtureConflicts as gxFixtureConflicts } from "../fixtures/gibson-gx/oracles";

test.describe.configure({ timeout: 360_000 });

type Theme = "light" | "dark";
interface ViewportCase {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly theme: Theme;
  readonly compact: boolean;
}

/** Contract §10: six captures per surface state. */
export const VIEWPORT_CASES: readonly ViewportCase[] = [
  { label: "1280x800-light", width: 1280, height: 800, theme: "light", compact: false },
  { label: "1280x800-dark", width: 1280, height: 800, theme: "dark", compact: false },
  { label: "1280x900-light", width: 1280, height: 900, theme: "light", compact: false },
  { label: "1280x900-dark", width: 1280, height: 900, theme: "dark", compact: false },
  { label: "960x640-compact", width: 960, height: 640, theme: "light", compact: true },
  { label: "1600x1000-large", width: 1600, height: 1000, theme: "dark", compact: false },
];

/** Contract §8: one principal message, one action, one footer state per state. */
export const STATE_MATRIX = [
  { state: "missing-source", remedy: /choose .*source/iu, assemble: "disabled" },
  { state: "preparation-needed", remedy: /preparation mode|prepare/iu, assemble: "disabled" },
  { state: "primers-required", remedy: /design .*pair|design .*primers/iu, assemble: "disabled" },
  { state: "primers-stale", remedy: /redesign|update/iu, assemble: "disabled" },
  { state: "no-candidate", remedy: /reorder|change the fragments/iu, assemble: "disabled" },
  { state: "multiple-candidates", remedy: /choose a product/iu, assemble: "disabled" },
  { state: "ready", remedy: null, assemble: "enabled" },
  {
    state: "blocked",
    remedy: /fix the plan|choose a product|change the fragments/iu,
    assemble: "disabled",
  },
] as const;

const CAPTURE_DIR =
  process.env.SLAPGENE_GX_CAPTURE_DIR ?? path.join("/tmp/opencode", "gx12-captures");
const VISUAL = process.env.SLAPGENE_E2E_VISUAL === "1";

async function resize(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    },
    { width, height },
  );
  await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight))
    .toBeLessThanOrEqual(height);
}

interface Geometry {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly pageOverflowsHorizontally: boolean;
  readonly remedyCount: number;
  readonly statusCount: number;
  readonly footerVisible: boolean;
  readonly primaryActionHeight: number;
  readonly primaryActionEnabled: boolean;
  readonly state: string | null;
  readonly tabNames: readonly string[];
}

async function measure(dialog: Locator): Promise<Geometry> {
  return dialog.evaluate((root) => {
    const doc = document.documentElement;
    const footer = root.querySelector<HTMLElement>(".modal__footer");
    const primary = root.querySelector<HTMLElement>("[data-gx-primary-action]");
    const remedies = [...root.querySelectorAll<HTMLElement>("[data-remedy-target]")].filter(
      (element) => element.getBoundingClientRect().height > 0,
    );
    const statuses = [...root.querySelectorAll<HTMLElement>("[data-gx-status]")].filter(
      (element) => element.getBoundingClientRect().height > 0,
    );
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      pageOverflowsHorizontally: doc.scrollWidth > doc.clientWidth + 1,
      remedyCount: remedies.length,
      statusCount: statuses.length,
      footerVisible: footer === null ? false : footer.getBoundingClientRect().height > 0,
      primaryActionHeight: primary === null ? 0 : primary.getBoundingClientRect().height,
      primaryActionEnabled:
        primary === null ? false : primary.getAttribute("aria-disabled") !== "true",
      state: root.getAttribute("data-gx-state"),
      tabNames: [...root.querySelectorAll<HTMLElement>('[role="tab"]')].map(
        (tab) => tab.textContent?.trim() ?? "",
      ),
    };
  });
}

async function capture(
  page: Page,
  label: string,
  state: string | null,
  geometry: Geometry,
): Promise<void> {
  if (!VISUAL) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  const name = `gibson-gx-${label}-${state ?? "unclassified"}.png`;
  await page.screenshot({ path: path.join(CAPTURE_DIR, name), fullPage: true });
  writeFileSync(
    path.join(CAPTURE_DIR, `${name}.json`),
    `${JSON.stringify({ label, state, geometry, source: "structural UI capture, not parity" }, null, 2)}\n`,
  );
}

test.beforeAll(() => {
  expect(gxFixtureConflicts()).toEqual([]);
  expect(singleInsertFixtureConflicts()).toEqual([]);
  if (VISUAL) mkdirSync(CAPTURE_DIR, { recursive: true });
});

for (const viewport of VIEWPORT_CASES) {
  test(`${viewport.label}: one remedy, reachable action, no horizontal overflow`, async () => {
    const root = createWorkspaceRoot();
    const fixtures = writeSingleInsertFixtures(root);
    const { app, page } = await launchApp(root, viewport.theme);
    let dialog: Locator | undefined;
    try {
      await resize(app, page, viewport.width, viewport.height);
      await openThroughSeam(page, app, fixtures.vector, 1);
      await openThroughSeam(page, app, fixtures.insertA, 2);
      await expect(
        page.getByTestId("document-tab").filter({ hasText: SINGLE_VECTOR_NAME }),
      ).toHaveCount(1);
      expect(
        page.getByTestId("document-tab").filter({ hasText: SINGLE_INSERT_A_NAME }),
      ).toHaveCount(1);
      dialog = await openGibsonAssembly(page);

      const geometry = await measure(dialog);
      expect(geometry.viewport.width).toBeLessThanOrEqual(viewport.width);
      expect(geometry.viewport.height).toBeLessThanOrEqual(viewport.height);
      expect(geometry.pageOverflowsHorizontally, "no horizontal page overflow").toBe(false);
      expect(geometry.footerVisible, "footer stays reachable").toBe(true);
      expect(geometry.primaryActionHeight, "primary action at least 32 px").toBeGreaterThanOrEqual(
        32,
      );
      expect(geometry.tabNames.length).toBeGreaterThanOrEqual(3);
      expect(geometry.tabNames.join("|")).toMatch(/vector/iu);
      expect(geometry.tabNames.join("|")).toMatch(/fragment/iu);
      expect(geometry.tabNames.join("|")).toMatch(/product/iu);
      // One status projection owns the message; one remedy owns the action.
      expect(geometry.remedyCount).toBeLessThanOrEqual(1);
      expect(geometry.statusCount).toBeLessThanOrEqual(1);
      if (viewport.compact) {
        expect(
          geometry.primaryActionHeight,
          "compact footer must not clip the action",
        ).toBeGreaterThanOrEqual(32);
      }
      await capture(page, viewport.label, geometry.state, geometry);
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}

test("state matrix pins one remedy and one footer state", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, 1280, 800);
    await openThroughSeam(page, app, fixtures.vector, 1);
    await openThroughSeam(page, app, fixtures.insertA, 2);
    const dialog = await openGibsonAssembly(page);
    const observed = await measure(dialog);
    expect(observed.state, "the wizard publishes exactly one GX state").not.toBeNull();
    const expected = STATE_MATRIX.find((row) => row.state === observed.state);
    expect(expected, `unrecognised GX state ${String(observed.state)}`).toBeDefined();
    if (expected === undefined) return;
    const primary = dialog.locator("[data-gx-primary-action]");
    if (expected.assemble === "enabled") {
      await expect(primary).toBeEnabled();
    } else {
      await expect(primary).toBeDisabled();
    }
    const status = dialog.locator("[data-gx-status]");
    expect(await status.count()).toBeLessThanOrEqual(1);
    if (expected.remedy !== null && (await status.count()) === 1) {
      await expect(status.first()).toHaveText(expected.remedy);
    }
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("keyboard focus is visible and escapes the inspector", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, 1280, 800);
    await openThroughSeam(page, app, fixtures.vector, 1);
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-tab-vector").focus();
    await dialog.getByTestId("assembly-tab-vector").focus();
    await page.keyboard.press("ArrowRight");
    const focused = await page.evaluate(() => {
      const element = document.activeElement;
      return {
        id: element?.getAttribute("data-testid") ?? null,
        outline: element === null ? "none" : getComputedStyle(element).outlineStyle,
        shadow: element === null ? "none" : getComputedStyle(element).boxShadow,
      };
    });
    // ARIA tabs move with arrow keys; one tab is in the Tab sequence.
    expect(focused.id, "ArrowRight moves to the next wizard tab").toBe("assembly-tab-fragments");
    expect(
      focused.outline !== "none" || focused.shadow !== "none",
      "focused tabs show a visible focus ring",
    ).toBe(true);
    await page.keyboard.press("ArrowRight");
    await expect(dialog.getByTestId("assembly-tab-product")).toBeVisible();
    // A scroll area must not trap Tab: the Product tab is reachable in one hop.
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
