import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release, tmpdir, totalmem } from "node:os";
import path from "node:path";

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import { forceExit } from "../e2e/force-exit";
import {
  PROTOTYPE_DOCUMENT_ID,
  PROTOTYPE_LABELS,
  PROTOTYPE_PRODUCT_NAME,
  writeMultiParentHistoryFixture,
} from "../fixtures/history-prototype";

/**
 * Opt-in History application performance benchmark.
 *
 * This measures the real unpackaged Electron shell and the existing
 * multi-parent History fixture through the normal UI paths. It is not part of
 * the routine Electron suite and only runs when `SLAPGENE_PERF_HISTORY=1`.
 * Every repeat launches one Electron app; repeats are sequential and there is
 * no budget or baseline comparison.
 *
 * Opt-in command:
 * `SLAPGENE_PERF_HISTORY=1 SLAPGENE_PERF_REPEATS=5 xvfb-run -a npx playwright test --config apps/desktop/test/perf/playwright.config.ts apps/desktop/test/perf/history.bench.ts`
 *
 * The benchmark asserts event/document identities at each step and verifies
 * the source project bytes never change. Honest limits: Linux + Xvfb,
 * unpackaged build, renderer MutationObserver timing including Playwright
 * dispatch time, one small History fixture plus one disposable UI-created
 * project, no large/dense/refusal/10k-event coverage, and no GPU or
 * cold-start claim.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "history-perf-bench";
const OPT_IN_ENV = "SLAPGENE_PERF_HISTORY";
const OPT_IN_ENABLED = process.env[OPT_IN_ENV] === "1";
const ARTIFACT =
  process.env.SLAPGENE_HISTORY_PERF_ARTIFACT ?? path.join(tmpdir(), "opengene-history-perf.json");

const SOURCE_EVENT_IDS = ["hv07-root", "hv07-left", "hv07-right", "hv07-product"] as const;
const SOURCE_EVENT_LABELS = [
  [SOURCE_EVENT_IDS[0], PROTOTYPE_LABELS[0]],
  [SOURCE_EVENT_IDS[1], PROTOTYPE_LABELS[1]],
  [SOURCE_EVENT_IDS[2], PROTOTYPE_LABELS[2]],
  [SOURCE_EVENT_IDS[3], PROTOTYPE_LABELS[3]],
] as const;
const RECOVERED_NAME = "Amplified insert";
const MANAGED_DOCUMENT_NAME = "History performance management source";
const MANAGED_SEQUENCE = "ACGTACGTACGTACGTACGT";
const EXPECTED_SOURCE_TEXT = [
  "1 Initial construct 240 bp",
  "  source: annotated_circular fixture",
  "  primer: Fwd primer (20 nt)",
  "  primer.sequence: ACAGGAAACGCTTCGCTCGC",
  "  primer: Rev primer (20 nt)",
  "  primer.sequence: CCCAGAAAGGTTGCGTCTTA",
  "  1.1 Amplify insert 240 bp",
  "    operation.at.end: 120",
  "    operation.at.kind: caret",
  "    operation.at.start: 120",
  "    operation.kind: insert",
  "    operation.residues: ACGT",
  "    1.1.1 Insert fragments 240 bp",
  "      snapgene.manipulation.action: insert fragments",
  "      snapgene.manipulation.fragment_names: Backbone vector, Amplified insert, Second input",
  "      snapgene.manipulation.overlap: 20",
  "      parent: 1.2 Change methylation",
  "  1.2 Change methylation 240 bp",
  "    snapgene.manipulation.action: change methylation",
].join("\n");

const METRIC_KEYS = [
  "openToUsableMs",
  "graphSwitchMs",
  "eventSelectionMs",
  "textSwitchMs",
  "graphReturnMs",
  "recoveryOpenMs",
  "managementTrimMs",
  "managementUndoMs",
] as const;
type MetricKey = (typeof METRIC_KEYS)[number];

interface MetricSummary {
  readonly samples: number[];
  readonly median: number;
  readonly p95: number;
  readonly min: number;
  readonly max: number;
}

interface MachineInfo {
  readonly key: string;
  readonly cpu: string;
  readonly cpus: number;
  readonly memoryGb: number;
  readonly platform: string;
  readonly arch: string;
  readonly kernel: string;
  readonly node: string;
}

interface Sample extends Record<MetricKey, number> {
  readonly fixtureSha256: string;
  readonly managementFileSha256: string;
}

type WatchSpec =
  | {
      readonly kind: "open";
      readonly expectedIds: readonly string[];
      readonly expectedName: string;
      readonly expectedRevision: string;
      readonly expectedHistoryCount: string;
    }
  | {
      readonly kind: "graph";
      readonly expectedIds: readonly string[];
      readonly expectedEdges: number;
      readonly expectedTopology: "circular" | "linear";
    }
  | {
      readonly kind: "selection";
      readonly expectedEventId: string;
      readonly expectedLabel: string;
    }
  | {
      readonly kind: "text";
      readonly expectedText: string;
    }
  | {
      readonly kind: "recovery";
      readonly expectedName: string;
      readonly expectedRevision: string;
      readonly expectedHistoryCount: string;
      readonly expectedTabs: number;
    }
  | {
      readonly kind: "management";
      readonly expectedEvents: number;
      readonly expectedEdges: number;
      readonly expectedRevision: string;
      readonly expectedDirty: "saved" | "unsaved changes";
    };

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function summarize(samples: readonly number[]): MetricSummary {
  const sorted = [...samples].sort((left, right) => left - right);
  if (sorted.length === 0) throw new Error("no samples for a metric");
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0
      ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
      : (sorted[middle] ?? 0);
  const rank = Math.min(sorted.length, Math.ceil(0.95 * sorted.length));
  return {
    samples: samples.map(round),
    median: round(median),
    p95: round(sorted[rank - 1] ?? 0),
    min: round(sorted[0] ?? 0),
    max: round(sorted[sorted.length - 1] ?? 0),
  };
}

function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

function machineInfo(): MachineInfo {
  const cpu = cpus()[0]?.model.trim() ?? "unknown";
  const count = cpus().length;
  const memoryGb = Math.round(totalmem() / 1024 ** 3);
  return {
    key: `${process.platform}-${process.arch}|${cpu}|${count}|${memoryGb}`,
    cpu,
    cpus: count,
    memoryGb,
    platform: process.platform,
    arch: process.arch,
    kernel: release(),
    node: process.version,
  };
}

function parseRepeats(): number {
  const parsed = Number.parseInt(process.env.SLAPGENE_PERF_REPEATS ?? "5", 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error("SLAPGENE_PERF_REPEATS must be a positive integer");
  }
  return parsed;
}

function launchEnvironment(userDataDir: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

type SeamKey = "setNextOpenPath" | "setNextSavePath";

async function setSeamPath(app: ElectronApplication, key: SeamKey, next: string): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: {
            setNextOpenPath(path: string | null): void;
            setNextSavePath(path: string | null): void;
          };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openView(page: Page, name: "History" | "Sequence"): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function armWatch(page: Page, spec: WatchSpec): Promise<void> {
  await page.evaluate((watchSpec) => {
    const startedAt = performance.now();
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    const all = (selector: string): Element[] => Array.from(document.querySelectorAll(selector));
    const visible = (element: Element | null | undefined): boolean => {
      if (element === null || element === undefined) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const visibleElement = (selector: string): Element | null => {
      const element = document.querySelector(selector);
      return element !== null && visible(element) ? element : null;
    };
    const eventNodes = (): Element[] => all('[data-testid="history-event"]');
    const eventIds = (): string[] =>
      eventNodes().map(
        (node) => node.getAttribute("data-event-id") ?? node.getAttribute("data-row-id") ?? "",
      );
    const hasIds = (expected: readonly string[]): boolean => {
      const actual = eventIds();
      return (
        actual.length === expected.length && expected.every((eventId) => actual.includes(eventId))
      );
    };
    const matches = (pairs: readonly (readonly [string, string])[]): boolean =>
      pairs.every(([testId, expected]) => text(testId) === expected);
    const openReady = (spec: Extract<WatchSpec, { readonly kind: "open" }>): boolean => {
      const rows = eventNodes();
      if (visibleElement('[data-testid="history-table"]') === null) return false;
      if (rows.length !== spec.expectedIds.length || !rows.every((row) => visible(row))) {
        return false;
      }
      if (!hasIds(spec.expectedIds)) return false;
      return (
        matches([
          ["info-document-name", spec.expectedName],
          ["info-document-revision", spec.expectedRevision],
          ["info-document-history", spec.expectedHistoryCount],
        ]) &&
        text("history-event-count").includes(
          `${String(spec.expectedIds.length)} recorded events in the core History graph`,
        )
      );
    };
    const productMapReady = (
      topology: "circular" | "linear",
      productMap: Element | null,
    ): boolean => {
      if (productMap === null) return false;
      const canvas = document.querySelector('[data-testid="history-product-map-canvas"]');
      if (canvas?.getAttribute("data-preview-topology") !== topology) return false;
      const mapClass = topology === "circular" ? ".veCircularView" : ".veLinearView";
      return productMap.querySelector(mapClass) !== null;
    };
    const graphReady = (spec: Extract<WatchSpec, { readonly kind: "graph" }>): boolean => {
      if (visibleElement('[data-testid="history-graph"]') === null) return false;
      const productMap = visibleElement('[data-testid="history-product-map"]');
      if (!productMapReady(spec.expectedTopology, productMap)) return false;
      const nodes = eventNodes();
      if (nodes.length !== spec.expectedIds.length) return false;
      if (!nodes.every((node) => visible(node))) return false;
      if (!hasIds(spec.expectedIds)) return false;
      if (all('[data-testid="history-edge"]').length !== spec.expectedEdges) return false;
      return text("history-event-count").includes(
        `${String(spec.expectedIds.length)} recorded events`,
      );
    };
    const selectionReady = (spec: Extract<WatchSpec, { readonly kind: "selection" }>): boolean => {
      const node = document.querySelector(
        `[data-testid="history-event"][data-event-id="${spec.expectedEventId}"]`,
      );
      const actions = visibleElement('[data-testid="history-event-actions"]');
      const openAncestor = document.querySelector('[data-testid="history-open-ancestor"]');
      return (
        node !== null &&
        visible(node) &&
        node.getAttribute("aria-selected") === "true" &&
        text("inspector-history-label") === spec.expectedLabel &&
        actions !== null &&
        openAncestor instanceof HTMLButtonElement &&
        !openAncestor.disabled
      );
    };
    const textReady = (spec: Extract<WatchSpec, { readonly kind: "text" }>): boolean => {
      const view = visibleElement('[data-testid="history-text"]');
      const content = visibleElement('[data-testid="history-text-view-content"]');
      if (view === null || content === null) return false;
      return (
        view.textContent === spec.expectedText &&
        content.textContent === spec.expectedText &&
        view.getAttribute("data-history-characters") === String(spec.expectedText.length)
      );
    };
    const recoveryReady = (spec: Extract<WatchSpec, { readonly kind: "recovery" }>): boolean => {
      const tabs = all('[data-testid="document-tab"]');
      const active = tabs.find((tab) => tab.getAttribute("aria-selected") === "true") ?? null;
      if (tabs.length !== spec.expectedTabs || active === null) return false;
      const activeName = active.textContent ?? "";
      const hasNamedTab = tabs.some((tab) => (tab.textContent ?? "").includes(spec.expectedName));
      const activeDirty = active
        .querySelector('[data-testid="document-tab-dirty"]')
        ?.getAttribute("data-dirty");
      return (
        activeName.includes(spec.expectedName) &&
        hasNamedTab &&
        activeDirty === "true" &&
        matches([
          ["info-document-name", spec.expectedName],
          ["info-document-revision", spec.expectedRevision],
          ["info-document-history", spec.expectedHistoryCount],
          ["info-document-dirty", "unsaved changes"],
        ])
      );
    };
    const managementReady = (
      spec: Extract<WatchSpec, { readonly kind: "management" }>,
    ): boolean => {
      const nodes = eventNodes();
      if (visibleElement('[data-testid="history-graph"]') === null) return false;
      if (nodes.length !== spec.expectedEvents || !nodes.every((node) => visible(node))) {
        return false;
      }
      if (all('[data-testid="history-edge"]').length !== spec.expectedEdges) return false;
      if (document.querySelector('[data-testid="history-trim-dialog"]') !== null) return false;
      return (
        matches([
          ["info-document-history", String(spec.expectedEvents)],
          ["info-document-revision", spec.expectedRevision],
          ["info-document-dirty", spec.expectedDirty],
        ]) && text("history-event-count").includes(`${String(spec.expectedEvents)} recorded events`)
      );
    };
    const ready = (): boolean => {
      switch (watchSpec.kind) {
        case "open":
          return openReady(watchSpec);
        case "graph":
          return graphReady(watchSpec);
        case "selection":
          return selectionReady(watchSpec);
        case "text":
          return textReady(watchSpec);
        case "recovery":
          return recoveryReady(watchSpec);
        case "management":
          return managementReady(watchSpec);
      }
    };
    const scope = window as unknown as { __historyPerf?: { promise: Promise<number> } };
    scope.__historyPerf = {
      promise: new Promise<number>((resolve, reject) => {
        if (ready()) {
          resolve(performance.now() - startedAt);
          return;
        }
        let timer = 0;
        const observer = new MutationObserver(() => {
          if (!ready()) return;
          observer.disconnect();
          window.clearTimeout(timer);
          resolve(performance.now() - startedAt);
        });
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
        timer = window.setTimeout(() => {
          observer.disconnect();
          reject(new Error(`History watcher ${watchSpec.kind} timed out`));
        }, 120_000);
      }),
    };
  }, spec);
}

async function readWatch(page: Page): Promise<number> {
  return page.evaluate(() => {
    const scope = window as unknown as { __historyPerf?: { promise: Promise<number> } };
    if (scope.__historyPerf === undefined) throw new Error("History watcher is not armed");
    return scope.__historyPerf.promise;
  });
}

async function timedWatch(
  page: Page,
  spec: WatchSpec,
  action: () => Promise<void>,
): Promise<number> {
  await armWatch(page, spec);
  await action();
  return readWatch(page);
}

async function tableEventIds(page: Page): Promise<string[]> {
  return page
    .getByTestId("history-table")
    .locator('[data-testid="history-event"]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id") ?? "").sort());
}

async function graphEventIds(page: Page): Promise<string[]> {
  return page
    .locator('[data-testid="history-event"][data-event-id]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-event-id") ?? "").sort());
}

async function expectSourceFacts(page: Page): Promise<void> {
  await expect(page.getByTestId("info-document-name")).toHaveText(PROTOTYPE_PRODUCT_NAME);
  await expect(page.getByTestId("info-document-revision")).toHaveText("3");
  await expect(page.getByTestId("info-document-history")).toHaveText("4");
}

async function expectGraphIdentity(page: Page, expectedEdges: number): Promise<void> {
  await expect(page.getByTestId("history-graph")).toBeVisible();
  await expect(page.getByTestId("history-event")).toHaveCount(SOURCE_EVENT_IDS.length);
  expect(await graphEventIds(page)).toEqual([...SOURCE_EVENT_IDS].sort());
  for (const [eventId, label] of SOURCE_EVENT_LABELS) {
    await expect(
      page
        .locator(`[data-testid="history-event"][data-event-id="${eventId}"]`)
        .getByTestId("history-label"),
    ).toHaveText(label);
  }
  await expect(page.getByTestId("history-edge")).toHaveCount(expectedEdges);
  await expect(page.getByTestId("history-product-map").locator(".veCircularView")).toBeVisible();
  await expect(page.getByTestId("history-node-map")).toHaveCount(3);
}

async function prepareManagementProject(
  page: Page,
  app: ElectronApplication,
  target: string,
): Promise<void> {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: /^New DNA or RNA File/ })
    .click();
  const creation = page.getByTestId("new-document-dialog");
  await creation.getByTestId("new-document-name").fill(MANAGED_DOCUMENT_NAME);
  await creation.getByTestId("new-document-sequence").fill(MANAGED_SEQUENCE);
  await creation.getByTestId("new-document-create").click();
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
  for (let revision = 1; revision <= 3; revision += 1) {
    await openView(page, "Sequence");
    const row = page
      .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
      .first();
    await expect(row).toBeVisible();
    const box = await row.boundingBox();
    if (box === null) throw new Error("sequence row has no box");
    await page.mouse.click(box.x + Math.min(40, box.width - 4), box.y + box.height / 2);
    await page.keyboard.press("Delete");
    await expect(page.getByTestId("info-document-revision")).toHaveText(String(revision));
  }
  await setSeamPath(app, "setNextSavePath", target);
  await page.keyboard.press("Control+s");
  await expect.poll(() => existsSync(target)).toBe(true);
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  await openView(page, "History");
  const toggle = page.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("history-event")).toHaveCount(4);
  await expect(page.getByTestId("history-edge")).toHaveCount(3);
}

async function measureManagement(
  page: Page,
  target: string,
): Promise<{ readonly trimMs: number; readonly undoMs: number; readonly fileSha256: string }> {
  const beforeIds = await graphEventIds(page);
  expect(beforeIds).toHaveLength(4);
  const currentId = await page
    .locator('[data-testid="history-event"][data-current="true"]')
    .getAttribute("data-event-id");
  if (currentId === null) throw new Error("management graph has no current event");
  const fileSha256 = sha256File(target);

  await page.getByTestId("history-actions-trigger").click();
  await page.getByRole("menuitem", { name: "Trim History to Depth…", exact: true }).click();
  const trim = page.getByTestId("history-trim-dialog");
  await trim.getByTestId("history-trim-depth").fill("1");
  const trimMs = await timedWatch(
    page,
    {
      kind: "management",
      expectedEvents: 2,
      expectedEdges: 1,
      expectedRevision: "3",
      expectedDirty: "unsaved changes",
    },
    async () => {
      await trim.getByRole("button", { name: "Trim History", exact: true }).click();
    },
  );
  await expect(trim).toHaveCount(0);
  const trimmedIds = await graphEventIds(page);
  expect(trimmedIds).toHaveLength(2);
  expect(trimmedIds).toContain(currentId);
  for (const eventId of trimmedIds) expect(beforeIds).toContain(eventId);
  await expect(page.getByTestId("history-edge")).toHaveCount(1);
  await expect(page.getByTestId("info-document-history")).toHaveText("2");
  await expect(page.getByTestId("info-document-revision")).toHaveText("3");
  await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
  expect(sha256File(target)).toBe(fileSha256);

  await page.getByTestId("history-actions-trigger").click();
  const undoMs = await timedWatch(
    page,
    {
      kind: "management",
      expectedEvents: 4,
      expectedEdges: 3,
      expectedRevision: "3",
      expectedDirty: "saved",
    },
    async () => {
      await page.getByRole("menuitem", { name: "Undo History Management", exact: true }).click();
    },
  );
  expect(await graphEventIds(page)).toEqual(beforeIds);
  await expect(page.getByTestId("history-edge")).toHaveCount(3);
  await expect(page.getByTestId("info-document-history")).toHaveText("4");
  await expect(page.getByTestId("info-document-revision")).toHaveText("3");
  await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  expect(sha256File(target)).toBe(fileSha256);
  return { trimMs, undoMs, fileSha256 };
}

async function runScenario(): Promise<Sample> {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-history-perf-"));
  const userDataDir = path.join(root, "user-data");
  const source = path.join(root, "two-parent-history.opengene");
  const managementProject = path.join(root, "history-management.opengene");
  let app: ElectronApplication | undefined;
  try {
    writeMultiParentHistoryFixture(source);
    const fixtureSha256 = sha256File(source);
    app = await electron.launch({
      args: [APP_ROOT],
      cwd: APP_ROOT,
      env: launchEnvironment(userDataDir),
      chromiumSandbox: true,
    });
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();

    await setSeamPath(app, "setNextOpenPath", source);
    const openToUsableMs = await timedWatch(
      page,
      {
        kind: "open",
        expectedIds: SOURCE_EVENT_IDS,
        expectedName: PROTOTYPE_PRODUCT_NAME,
        expectedRevision: "3",
        expectedHistoryCount: "4",
      },
      async () => {
        await page.getByRole("button", { name: "Open File" }).click();
        await openView(page, "History");
      },
    );
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expectSourceFacts(page);
    expect(await tableEventIds(page)).toEqual([...SOURCE_EVENT_IDS].sort());
    expect(
      (await page.getByTestId("history-table").getByTestId("history-label").allTextContents())
        .map((label) => label.trim())
        .sort(),
    ).toEqual([...PROTOTYPE_LABELS].sort());

    const graphSwitchMs = await timedWatch(
      page,
      {
        kind: "graph",
        expectedIds: SOURCE_EVENT_IDS,
        expectedEdges: 4,
        expectedTopology: "circular",
      },
      async () => {
        await page.getByTestId("history-mode-toggle").click();
      },
    );
    await expect(page.getByTestId("history-mode-toggle")).toHaveAttribute("aria-pressed", "true");
    await expectGraphIdentity(page, 4);
    await expectSourceFacts(page);

    const left = page.locator('[data-testid="history-event"][data-event-id="hv07-left"]');
    const eventSelectionMs = await timedWatch(
      page,
      {
        kind: "selection",
        expectedEventId: "hv07-left",
        expectedLabel: PROTOTYPE_LABELS[1],
      },
      async () => {
        await left.getByTestId("history-label").click();
      },
    );
    const inspector = page.getByRole("region", { name: "Inspector details" });
    await expect(left).toHaveAttribute("aria-selected", "true");
    await expect(inspector.getByTestId("inspector-history-label")).toHaveText(PROTOTYPE_LABELS[1]);
    await expect(page.getByTestId("history-open-ancestor")).toBeEnabled();
    await expectSourceFacts(page);

    const textSwitchMs = await timedWatch(
      page,
      { kind: "text", expectedText: EXPECTED_SOURCE_TEXT },
      async () => {
        await page.getByTestId("history-text-mode-toggle").click();
      },
    );
    const historyText = page.getByTestId("history-text");
    await expect(historyText).toBeVisible();
    expect(await historyText.textContent()).toBe(EXPECTED_SOURCE_TEXT);
    expect(await historyText.getAttribute("data-history-characters")).toBe(
      String(EXPECTED_SOURCE_TEXT.length),
    );
    await expect(inspector.getByTestId("inspector-history-label")).toHaveText(PROTOTYPE_LABELS[1]);
    await expectSourceFacts(page);

    const graphReturnMs = await timedWatch(
      page,
      {
        kind: "graph",
        expectedIds: SOURCE_EVENT_IDS,
        expectedEdges: 4,
        expectedTopology: "circular",
      },
      async () => {
        await page.getByTestId("history-mode-toggle").click();
      },
    );
    await expectGraphIdentity(page, 4);
    await expect(left).toHaveAttribute("aria-selected", "true");
    await expect(inspector.getByTestId("inspector-history-label")).toHaveText(PROTOTYPE_LABELS[1]);
    await expectSourceFacts(page);

    const recoveryOpenMs = await timedWatch(
      page,
      {
        kind: "recovery",
        expectedName: RECOVERED_NAME,
        expectedRevision: "1",
        expectedHistoryCount: "2",
        expectedTabs: 2,
      },
      async () => {
        await page.getByTestId("history-open-ancestor").click();
      },
    );
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    const recoveredTab = page.getByTestId("document-tab").filter({ hasText: RECOVERED_NAME });
    await expect(recoveredTab).toHaveAttribute("aria-selected", "true");
    await expect(recoveredTab.getByTestId("document-tab-dirty")).toHaveAttribute(
      "data-dirty",
      "true",
    );
    await expect(page.getByTestId("info-document-name")).toHaveText(RECOVERED_NAME);
    await expect(page.getByTestId("info-document-revision")).toHaveText("1");
    await expect(page.getByTestId("info-document-history")).toHaveText("2");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");
    expect(sha256File(source)).toBe(fixtureSha256);

    await prepareManagementProject(page, app, managementProject);
    const management = await measureManagement(page, managementProject);
    expect(sha256File(source)).toBe(fixtureSha256);

    return {
      openToUsableMs: round(openToUsableMs),
      graphSwitchMs: round(graphSwitchMs),
      eventSelectionMs: round(eventSelectionMs),
      textSwitchMs: round(textSwitchMs),
      graphReturnMs: round(graphReturnMs),
      recoveryOpenMs: round(recoveryOpenMs),
      managementTrimMs: round(management.trimMs),
      managementUndoMs: round(management.undoMs),
      fixtureSha256,
      managementFileSha256: management.fileSha256,
    };
  } finally {
    if (app !== undefined) await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
}

test("History open, selection, graph/text, recovery and management timings are measured without budgets", async () => {
  test.skip(!OPT_IN_ENABLED, `opt in with ${OPT_IN_ENV}=1`);
  test.setTimeout(600_000);
  const repeats = parseRepeats();
  const samples: Sample[] = [];
  for (let index = 0; index < repeats; index += 1) {
    samples.push(await runScenario());
  }
  const metrics = Object.fromEntries(
    METRIC_KEYS.map((key) => [key, summarize(samples.map((sample) => sample[key]))]),
  ) as Record<MetricKey, MetricSummary>;
  const result = {
    schema: 1,
    buildId: BUILD_ID,
    measuredAt: new Date().toISOString(),
    command: `SLAPGENE_PERF_HISTORY=1 SLAPGENE_PERF_REPEATS=${String(repeats)} xvfb-run -a npx playwright test --config apps/desktop/test/perf/playwright.config.ts apps/desktop/test/perf/history.bench.ts`,
    machine: machineInfo(),
    repeats,
    fixture: {
      id: PROTOTYPE_DOCUMENT_ID,
      name: PROTOTYPE_PRODUCT_NAME,
      events: SOURCE_EVENT_IDS,
      sha256: samples[0]?.fixtureSha256 ?? null,
      sourceBytesPreserved: true,
    },
    metrics,
    samples,
    limits: [
      "Linux + Xvfb, unpackaged Electron build; no GPU, compositor or cold-start claim.",
      "Opt-in only; timings include renderer MutationObserver timing and Playwright dispatch round trips; no budget or baseline comparison.",
      "One small multi-parent History fixture plus one UI-created disposable management project; no large/dense/refusal or 10k-event graph.",
      "Recovery measures an available ancestor opening as a dirty pathless tab; management measures trim depth 1 and undo on a saved disposable project; no erase, print or export claim.",
      "One Electron app at a time, repeats sequential; source project bytes are hash-checked after recovery, trim and undo.",
    ],
  };
  writeFileSync(ARTIFACT, `${JSON.stringify(result, null, 2)}\n`);
  for (const key of METRIC_KEYS) {
    const summary = metrics[key];
    process.stdout.write(
      `HISTORY_PERF ${key} median=${String(summary.median)} p95=${String(summary.p95)} ` +
        `min=${String(summary.min)} max=${String(summary.max)} ` +
        `samples=${summary.samples.join(",")}\n`,
    );
  }
  process.stdout.write(`HISTORY_PERF_REPEATS ${String(repeats)}\n`);
  process.stdout.write(`HISTORY_PERF_ARTIFACT ${ARTIFACT}\n`);
});
