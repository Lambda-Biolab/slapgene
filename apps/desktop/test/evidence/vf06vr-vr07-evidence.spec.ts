/**
 * VF06VR VR07 integrated visual-closure evidence capture (opt-in).
 *
 * Set SLAPGENE_VF06VR_CAPTURE_DIR to an output directory and run against the
 * built Electron app on the frozen runtime tree with
 * `SLAPGENE_BUILD_ID="tree-$(git rev-parse HEAD^{tree})"`:
 *
 *   cd apps/desktop
 *   SLAPGENE_VF06VR_CAPTURE_DIR=../../docs/qa/vf/vr07 \
 *   SLAPGENE_BUILD_ID="tree-$(git rev-parse HEAD^{tree})" \
 *   xvfb-run -a npx playwright test --config playwright.evidence.config.ts \
 *     test/evidence/vf06vr-vr07-evidence.spec.ts
 *
 * The spec writes 24 states x 4 viewports x 2 themes plus V19 forward/reverse,
 * V24 blocked/destination/resolved, V11 final-row and V22/V23 map/preparation
 * split-pair variants (240 entries minimum), then compiles manifest.json and
 * SHA256SUMS only after validating complete matrix coverage, runtime binding
 * and screenshot-hash uniqueness. V09 is the explicitly labelled synthetic
 * seven-join stress harness, not a real available workflow. This evidence does
 * not claim visual acceptance: the independent reviewer verdict stays pending
 * until review.
 */
import { rmSync } from "node:fs";
import { expect, test } from "@playwright/test";

import { createWorkspaceRoot } from "../fixtures/gibson-linear/harness";
import {
  finalizeVr07Run,
  launchVr07App,
  readRuntimeProvenance,
  resetVr07Output,
  type Vr07CaptureContext,
} from "./lib/vr07-capture";
import {
  VR07_EXPECTED_ENTRY_COUNT,
  VR07_STATES,
  VR07_THEMES,
  type Vr07RuntimeProvenance,
} from "./lib/vr07-manifest";
import { runVr07Scenario } from "./lib/vr07-scenarios";
import { launchVr07StressHarness } from "./lib/vr07-stress-harness";

const OUT = process.env.SLAPGENE_VF06VR_CAPTURE_DIR;
test.skip(OUT === undefined || OUT.trim() === "", "set SLAPGENE_VF06VR_CAPTURE_DIR to run");
test.describe.configure({ timeout: 900_000 });

let runtime: Vr07RuntimeProvenance | null = null;
let outDir = "";

test.beforeAll(() => {
  if (OUT === undefined || OUT.trim() === "") return;
  runtime = readRuntimeProvenance();
  outDir = resetVr07Output(OUT);
});

test.afterAll(() => {
  if (OUT === undefined || OUT.trim() === "" || runtime === null) return;
  if (process.env.SLAPGENE_VF06VR_ALLOW_PARTIAL === "1") return;
  const result = finalizeVr07Run(outDir, runtime);
  expect(result.totalEntries).toBeGreaterThanOrEqual(VR07_EXPECTED_ENTRY_COUNT);
});

async function captureStateTest(
  stateId: string,
  variants: readonly string[],
  theme: (typeof VR07_THEMES)[number],
  frozenRuntime: Vr07RuntimeProvenance,
  testName: string,
): Promise<void> {
  if (stateId === "V09") {
    const root = createWorkspaceRoot();
    const { app, page } = await launchVr07StressHarness(root, theme);
    try {
      const context: Vr07CaptureContext = {
        root,
        outDir,
        theme,
        runtime: frozenRuntime,
        testName,
        app,
        page,
      };
      await runVr07Scenario(stateId, context, "default");
    } finally {
      await app.close().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
    return;
  }
  // V24 captures its blocked/destination/resolved links inside one scenario;
  // every other state's variants are separate launches/captures.
  const activeVariants = stateId === "V24" ? ["default"] : variants;
  for (const variant of activeVariants) {
    const root = createWorkspaceRoot();
    const { app, page } = await launchVr07App(root, theme, frozenRuntime.buildId);
    try {
      const context: Vr07CaptureContext = {
        root,
        outDir,
        theme,
        runtime: frozenRuntime,
        testName,
        app,
        page,
      };
      await runVr07Scenario(stateId, context, variant);
    } finally {
      await app.close().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  }
}

for (const theme of VR07_THEMES) {
  for (const state of VR07_STATES) {
    test(`${theme} ${state.id}: ${state.description}`, async () => {
      const frozenRuntime = runtime;
      if (frozenRuntime === null) {
        throw new Error("VR07 capture runtime was not initialized");
      }
      await captureStateTest(state.id, state.variants, theme, frozenRuntime, test.info().title);
    });
  }
}
