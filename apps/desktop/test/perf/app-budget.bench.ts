import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/**
 * R8h application performance benchmark.
 *
 * This turns R8b's single load-to-visible observation into a repeatable,
 * budgeted measurement of the real unpackaged Electron app:
 *
 * - time from the "Open File" click to a visible document tab, the length
 *   read-out and a laid-out map;
 * - latency of the first residue deletion (first edit apply);
 * - latency of undo;
 * - a map zoom step and a Map -> Sequence view switch.
 *
 * Each scenario is repeated and reported as median and nearest-rank p95. The
 * committed baseline (`app-budget.baseline.json`) records the numbers for one
 * documented machine and the budget multiplier; a run on a different machine
 * fails closed with the re-baseline instructions instead of silently widening.
 *
 * Fixtures are produced by the committed R8b generator invoked through its CLI
 * (this package is CommonJS, so the ESM generator is not statically imported)
 * and every generated file is hashed against the committed manifest.
 *
 * Honest limits: Linux + Xvfb, unpackaged build, no GPU or compositor claim,
 * no cold-start claim (the shell is already up before the measured click), and
 * the timings include the Playwright dispatch round trip.
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const GENERATOR = path.join(REPO_ROOT, "scripts/rewrite/generate-hardening-fixtures.mjs");
const MANIFEST = path.join(REPO_ROOT, "tests/rewrite/performance/fixtures.manifest.json");
const BASELINE_FILE = path.join(__dirname, "app-budget.baseline.json");
const ARTIFACT =
  process.env.SLAPGENE_PERF_ARTIFACT ?? path.join(tmpdir(), "opengene-r8h-app-budget.json");

const REPEATS = Number.parseInt(process.env.SLAPGENE_PERF_REPEATS ?? "5", 10);
/**
 * Verification-only hook: Chromium CPU throttling applied to the app renderer
 * through CDP. It is how the red run proves the budgets fail under a slow
 * machine; it is never needed for a normal run.
 */
const CPU_THROTTLE = Number.parseFloat(process.env.SLAPGENE_PERF_CPU_THROTTLE ?? "1");
const WRITE_BASELINE = process.env.SLAPGENE_PERF_WRITE_BASELINE ?? "";
const BUDGET_MULTIPLIER = 2;
const BUILD_ID = "r8h-app-budget";

interface Tier {
  readonly name: "large" | "annotation-heavy";
  readonly fixture: string;
  readonly residues: number;
  readonly afterEdit: string;
  readonly beforeEdit: string;
}

const TIERS: readonly Tier[] = [
  {
    name: "large",
    fixture: "dna/large.dna",
    residues: 250_000,
    beforeEdit: "250000 bp",
    afterEdit: "249999 bp",
  },
  {
    name: "annotation-heavy",
    fixture: "dna/annotation-heavy.dna",
    residues: 5_000,
    beforeEdit: "5000 bp",
    afterEdit: "4999 bp",
  },
];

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
  // Nearest-rank p95: with five samples this is the maximum, which is stated
  // in the docs rather than hidden.
  const rank = Math.min(sorted.length, Math.ceil(0.95 * sorted.length));
  return {
    samples: samples.map(round),
    median: round(median),
    p95: round(sorted[rank - 1] ?? 0),
    min: round(sorted[0] ?? 0),
    max: round(sorted[sorted.length - 1] ?? 0),
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Generate the molecule tiers once and verify them against the manifest. */
function prepareFixtures(directory: string): void {
  execFileSync(process.execPath, [GENERATOR, "--out", directory], { stdio: "ignore" });
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as {
    readonly files: readonly { readonly path: string; readonly sha256: string }[];
  };
  for (const entry of manifest.files) {
    if (!entry.path.startsWith("dna/")) continue;
    const bytes = readFileSync(path.join(directory, entry.path));
    if (sha256(bytes) !== entry.sha256) {
      throw new Error(`${entry.path} does not match the committed fixture manifest`);
    }
  }
}

function launchEnvironment(workspace: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = path.join(workspace, "user-data");
  return environment;
}

async function setNextOpenPath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, next);
}

type WatchKind = "open" | "edit" | "undo" | "switch" | "zoom";

/**
 * Install a renderer-side watcher: it records the renderer clock at arm time
 * and resolves with the elapsed milliseconds on the first DOM mutation that
 * satisfies `kind`. A MutationObserver is used instead of Playwright polling so
 * sub-100 ms events are measured at DOM-mutation granularity rather than at a
 * 100 ms poll interval.
 */
async function armWatch(page: Page, kind: WatchKind, expected: string): Promise<void> {
  await page.evaluate(
    ({ watchKind, expectedText }) => {
      const startedAt = performance.now();
      const text = (testId: string): string =>
        document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";

      /** The opened document tab, its map and its length are all painted. */
      const isOpen = (): boolean => {
        const tab = document.querySelector('[data-testid="document-tab"]');
        const map = document.querySelector(
          '.ove-surface--active[data-panel="map"] .veCircularView',
        );
        return (
          tab !== null &&
          tab.getBoundingClientRect().width > 0 &&
          text("info-document-length") === expectedText &&
          map !== null &&
          map.getBoundingClientRect().width > 0
        );
      };

      const isEditOrUndo = (): boolean => text("info-document-length") === expectedText;

      /** The sequence surface is active and its row view is painted. */
      const isSwitch = (): boolean => {
        const active = document.querySelector('.ove-surface--active[data-panel="sequence"]');
        const row = active?.querySelector(".veRowView");
        return (
          active !== null &&
          row !== undefined &&
          row !== null &&
          row.getBoundingClientRect().width > 0
        );
      };

      /** The zoom handle's inline style changed from the captured one. */
      const isZoom = (): boolean => {
        const handle = document.querySelector(".veZoomCircularSlider .bp3-slider-handle");
        const style = handle?.getAttribute("style") ?? "";
        return style !== "" && style !== expectedText;
      };

      const test = (): boolean => {
        switch (watchKind) {
          case "open":
            return isOpen();
          case "edit":
          case "undo":
            return isEditOrUndo();
          case "switch":
            return isSwitch();
          case "zoom":
            return isZoom();
        }
      };
      const scope = window as unknown as {
        __r8hPerf?: { promise: Promise<number> };
      };
      scope.__r8hPerf = {
        promise: new Promise<number>((resolve, reject) => {
          if (test()) {
            resolve(performance.now() - startedAt);
            return;
          }
          const observer = new MutationObserver(() => {
            if (test()) {
              observer.disconnect();
              clearTimeout(timer);
              resolve(performance.now() - startedAt);
            }
          });
          observer.observe(document.body, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
          });
          const timer = setTimeout(() => {
            observer.disconnect();
            reject(new Error(`watcher ${watchKind} timed out`));
          }, 120_000);
        }),
      };
    },
    { watchKind: kind, expectedText: expected },
  );
}

async function readWatch(page: Page): Promise<number> {
  return page.evaluate(() => {
    const scope = window as unknown as { __r8hPerf?: { promise: Promise<number> } };
    if (scope.__r8hPerf === undefined) throw new Error("watcher is not armed");
    return scope.__r8hPerf.promise;
  });
}

interface Sample {
  readonly loadToVisibleMs: number;
  readonly firstEditApplyMs: number;
  readonly undoMs: number;
  readonly zoomMs: number;
  readonly viewSwitchMs: number;
  readonly shellReadyMs: number;
  readonly workingSetMb: number;
  readonly mainRssMb: number;
  readonly electronProcesses: number;
}

function activeMap(page: Page) {
  return page.locator('.ove-surface--active[data-panel="map"] .veCircularView');
}

function activeSequenceRow(page: Page) {
  return page.locator('.ove-surface--active[data-panel="sequence"] .veRowView').first();
}

async function runScenario(fixturePath: string, tier: Tier): Promise<Sample> {
  const workspace = mkdtempSync(path.join(tmpdir(), `opengene-r8h-${tier.name}-`));
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  try {
    const launchStarted = Date.now();
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    if (CPU_THROTTLE !== 1) {
      const client = await page.context().newCDPSession(page);
      await client.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE });
    }
    await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
    const shellReadyMs = Date.now() - launchStarted;

    await setNextOpenPath(app, fixturePath);

    await armWatch(page, "open", tier.beforeEdit);
    await page.getByRole("button", { name: "Open File" }).click();
    const loadToVisibleMs = await readWatch(page);

    const memory = await app.evaluate(async ({ app: electronApp }) => {
      const metrics = electronApp.getAppMetrics();
      return {
        processes: metrics.length,
        workingSetMb:
          metrics.reduce((sum, metric) => sum + (metric.memory?.workingSetSize ?? 0), 0) / 1024,
        mainRssMb: process.memoryUsage().rss / (1024 * 1024),
      };
    });

    await page.getByRole("tab", { name: "Sequence", exact: true }).click();
    await expect(activeSequenceRow(page)).toBeVisible();
    // Click the first residue line (not the "Jump to end" header above it) so
    // the real OVE row sets a caret. The caret read-out proves the click landed.
    await page
      .locator('.ove-surface--active[data-panel="sequence"] .ve-row-item-sequence')
      .first()
      .click();
    await expect
      .poll(async () =>
        page.evaluate(
          () => document.querySelector('[data-testid="info-selection-caret"]')?.textContent ?? "",
        ),
      )
      .not.toBe("");

    await armWatch(page, "edit", tier.afterEdit);
    await page.keyboard.press("Delete");
    const firstEditApplyMs = await readWatch(page);

    await armWatch(page, "undo", tier.beforeEdit);
    await page.keyboard.press("Control+z");
    const undoMs = await readWatch(page);

    await page.getByRole("tab", { name: "Map", exact: true }).click();
    await expect(activeMap(page)).toBeVisible();

    const zoomStyle = await page
      .locator(".veZoomCircularSlider .bp3-slider-handle")
      .getAttribute("style");
    if (zoomStyle === null) throw new Error("map zoom handle has no style");
    await armWatch(page, "zoom", zoomStyle);
    await page.locator(".veZoomCircularSlider .bp3-icon-plus").click();
    const zoomMs = await readWatch(page);

    await armWatch(page, "switch", tier.name);
    await page.getByRole("tab", { name: "Sequence", exact: true }).click();
    const viewSwitchMs = await readWatch(page);

    return {
      loadToVisibleMs: round(loadToVisibleMs),
      firstEditApplyMs: round(firstEditApplyMs),
      undoMs: round(undoMs),
      zoomMs: round(zoomMs),
      viewSwitchMs: round(viewSwitchMs),
      shellReadyMs,
      workingSetMb: round(memory.workingSetMb),
      mainRssMb: round(memory.mainRssMb),
      electronProcesses: memory.processes,
    };
  } finally {
    await forceExit(app);
    rmSync(workspace, { recursive: true, force: true });
  }
}

interface ScenarioReport {
  readonly tier: Tier["name"];
  readonly residues: number;
  readonly repeats: number;
  readonly samples: readonly Sample[];
  readonly metrics: Readonly<
    Record<
      "loadToVisibleMs" | "firstEditApplyMs" | "undoMs" | "zoomMs" | "viewSwitchMs",
      MetricSummary
    >
  >;
  readonly memory: {
    readonly workingSetMb: MetricSummary;
    readonly mainRssMb: MetricSummary;
    readonly note: string;
  };
}

const METRIC_KEYS = [
  "loadToVisibleMs",
  "firstEditApplyMs",
  "undoMs",
  "zoomMs",
  "viewSwitchMs",
] as const;

const METRIC_LABELS: Readonly<Record<(typeof METRIC_KEYS)[number], string>> = {
  loadToVisibleMs: "load to visible",
  firstEditApplyMs: "first edit apply",
  undoMs: "undo",
  zoomMs: "map zoom step",
  viewSwitchMs: "Map -> Sequence switch",
};

type BudgetBaseline = Readonly<{
  readonly measurements: Readonly<
    Record<string, Readonly<Record<(typeof METRIC_KEYS)[number], { readonly median: number }>>>
  >;
}>;

/** Compare every run metric with its recorded budget, printing each one. */
function budgetFailures(runs: readonly ScenarioReport[], baseline: BudgetBaseline): string[] {
  const failures: string[] = [];
  for (const run of runs) {
    const recorded = baseline.measurements[run.tier];
    if (recorded === undefined) throw new Error(`baseline has no tier ${run.tier}`);
    for (const key of METRIC_KEYS) {
      const budget = round(recorded[key].median * BUDGET_MULTIPLIER);
      const summary = run.metrics[key];
      process.stdout.write(
        `R8H_BUDGET ${run.tier} ${key} median=${String(summary.median)} p95=${String(summary.p95)} budget=${String(budget)}\n`,
      );
      if (summary.median > budget || summary.p95 > budget) {
        failures.push(
          `${run.tier} ${METRIC_LABELS[key]}: median ${String(summary.median)} ms, ` +
            `p95 ${String(summary.p95)} ms, budget ${String(budget)} ms ` +
            `(baseline median ${String(recorded[key].median)} ms x ${String(BUDGET_MULTIPLIER)}); ` +
            `samples ${summary.samples.join(", ")}`,
        );
      }
    }
  }
  return failures;
}

/**
 * Static teardown guard: the measured scenario leaves its document dirty after
 * edit/undo, so awaiting the whole-window close handshake would block on a
 * confirmation no benchmark can answer. Fail before Electron starts if
 * `runScenario` stops using the shared forced-exit helper.
 */
test("benchmark teardown force-exits the dirty application", () => {
  const source = readFileSync(__filename, "utf8");
  expect(source).toMatch(/^import \{ forceExit \} from "\.\.\/e2e\/force-exit";$/mu);
  const runScenarioStart = source.search(/^async function runScenario\(/mu);
  expect(runScenarioStart, "runScenario must exist in the benchmark source").toBeGreaterThanOrEqual(
    0,
  );
  const runScenarioEnd = source.indexOf("\ninterface ", runScenarioStart);
  const teardown = source.slice(
    runScenarioStart,
    runScenarioEnd === -1 ? source.length : runScenarioEnd,
  );
  const finallyIndex = teardown.lastIndexOf("finally {");
  expect(finallyIndex, "runScenario must have a finally block").toBeGreaterThanOrEqual(0);
  expect(teardown.slice(finallyIndex)).toContain("await forceExit(app);");
  expect(source).not.toMatch(/\bapp\.close\(/u);
});

test("app load, edit, undo, zoom and view switch stay within the recorded budgets", async () => {
  test.setTimeout(600_000);
  const fixtureDir = mkdtempSync(path.join(tmpdir(), "opengene-r8h-fixtures-"));
  const machine = machineInfo();
  const runs: ScenarioReport[] = [];
  try {
    prepareFixtures(fixtureDir);

    for (const tier of TIERS) {
      const samples: Sample[] = [];
      for (let index = 0; index < REPEATS; index += 1) {
        samples.push(await runScenario(path.join(fixtureDir, tier.fixture), tier));
      }
      const metrics = Object.fromEntries(
        METRIC_KEYS.map((key) => [key, summarize(samples.map((sample) => sample[key]))]),
      ) as ScenarioReport["metrics"];
      runs.push({
        tier: tier.name,
        residues: tier.residues,
        repeats: REPEATS,
        samples,
        metrics,
        memory: {
          workingSetMb: summarize(samples.map((sample) => sample.workingSetMb)),
          mainRssMb: summarize(samples.map((sample) => sample.mainRssMb)),
          note: "observation only: Chromium working set summed over Electron processes, not private RSS",
        },
      });
    }

    const result = {
      schema: 1,
      buildId: BUILD_ID,
      measuredAt: new Date().toISOString(),
      command: `SLAPGENE_PERF_REPEATS=${String(REPEATS)} npx playwright test --config apps/desktop/test/perf/playwright.config.ts`,
      machine,
      repeats: REPEATS,
      budgetMultiplier: BUDGET_MULTIPLIER,
      cpuThrottle: CPU_THROTTLE,
      runs,
    };
    mkdirSync(path.dirname(ARTIFACT), { recursive: true });
    writeFileSync(ARTIFACT, `${JSON.stringify(result, null, 2)}\n`);
    for (const run of runs) {
      process.stdout.write(
        `R8H_APP_BUDGET ${JSON.stringify({
          tier: run.tier,
          ...Object.fromEntries(
            METRIC_KEYS.map((key) => [
              key,
              { median: run.metrics[key].median, p95: run.metrics[key].p95 },
            ]),
          ),
          workingSetMb: run.memory.workingSetMb.median,
        })}\n`,
      );
    }

    if (WRITE_BASELINE !== "") {
      // Deliberate re-baseline: writes a candidate, never the gate's own file.
      const candidate = {
        schema: 1,
        recordedAt: result.measuredAt,
        command: result.command,
        machine,
        repeats: REPEATS,
        budgetMultiplier: BUDGET_MULTIPLIER,
        measurements: Object.fromEntries(
          runs.map((run) => [
            run.tier,
            Object.fromEntries(METRIC_KEYS.map((key) => [key, run.metrics[key]])),
          ]),
        ),
      };
      writeFileSync(WRITE_BASELINE, `${JSON.stringify(candidate, null, 2)}\n`);
      process.stdout.write(`R8H_REBASELINE wrote ${WRITE_BASELINE}\n`);
      return;
    }

    const baseline = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as {
      readonly machine: { readonly key: string };
      readonly budgetMultiplier: number;
      readonly measurements: Readonly<
        Record<string, Readonly<Record<(typeof METRIC_KEYS)[number], { readonly median: number }>>>
      >;
    };

    expect(
      machine.key,
      `baseline machine is "${baseline.machine.key}" but this run is on "${machine.key}"; ` +
        "record a deliberate re-baseline with SLAPGENE_PERF_WRITE_BASELINE on the documented machine",
    ).toBe(baseline.machine.key);

    expect(baseline.budgetMultiplier).toBe(BUDGET_MULTIPLIER);
    const failures = budgetFailures(runs, baseline);
    if (failures.length > 0) {
      throw new Error(
        `application performance budget missed on ${machine.cpu}:\n${failures.join("\n")}\n` +
          `artifact: ${ARTIFACT}`,
      );
    }
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});
