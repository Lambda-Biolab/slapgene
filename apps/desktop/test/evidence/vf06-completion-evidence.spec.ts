/**
 * VF06 completion graphical evidence capture (opt-in).
 *
 * Set SLAPGENE_VF06_COMPLETION_CAPTURE_DIR to write real Electron screenshots
 * and self-contained JSON sidecars for In-Fusion multi-fragment, TA, GC and
 * TOPO (TA/Blunt/Directional), Gateway BP/LR/BP+LR and the bounded compact
 * quality follow-up states. Synthetic fixtures only.
 *
 * Run against a committed spec/helper tree with the matching build id:
 *
 *   SLAPGENE_VF06_COMPLETION_CAPTURE_DIR=../../docs/qa/vf/vf06-completion \
 *   SLAPGENE_BUILD_ID="tree-$(git rev-parse HEAD^{tree})" \
 *   xvfb-run -a npx playwright test --config playwright.evidence.config.ts \
 *     test/evidence/vf06-completion-evidence.spec.ts
 *
 * The afterAll hook validates the complete matrix, runtime provenance, fixture
 * identity and unique screenshot hashes before writing manifest.json and
 * SHA256SUMS.
 */
import path from "node:path";
import { expect, test } from "@playwright/test";

import { createWorkspaceRoot } from "../fixtures/gibson-linear/harness";
import {
  REPO_ROOT,
  VF06_EXPECTED_ENTRY_COUNT,
  VF06_THEMES,
  VF06_VIEWPORTS,
  finalizeVf06CompletionRun,
  readRuntimeProvenance,
  resetVf06CompletionOutput,
  type Vf06CaptureContext,
  type Vf06RuntimeProvenance,
  type Vf06Theme,
} from "./lib/vf06-completion-evidence";
import {
  PHYSICAL_MODES,
  cleanupRoot,
  physicalModeByPrefix,
  runF1Capture,
  runGatewayBpCapture,
  runGatewayBpLr2Capture,
  runGatewayLr2Capture,
  runPhysicalCapture,
  runQualityProductStickyCapture,
  runQualitySequenceLabelsCapture,
  withCaptureApp,
} from "./lib/vf06-completion-flows";

const OUT = process.env.SLAPGENE_VF06_COMPLETION_CAPTURE_DIR;
test.skip(
  OUT === undefined || OUT.trim() === "",
  "set SLAPGENE_VF06_COMPLETION_CAPTURE_DIR to run",
);
test.describe.configure({ timeout: 300_000 });

let runtime: Vf06RuntimeProvenance | null = null;
let outDir = "";

test.beforeAll(() => {
  if (OUT === undefined || OUT.trim() === "") return;
  runtime = readRuntimeProvenance();
  const resolvedOut = path.isAbsolute(OUT) ? OUT : path.resolve(REPO_ROOT, OUT);
  outDir = resetVf06CompletionOutput(resolvedOut);
});

test.afterAll(() => {
  if (OUT === undefined || OUT.trim() === "" || runtime === null) return;
  const result = finalizeVf06CompletionRun(outDir, runtime);
  expect(result.expectedEntries).toBe(VF06_EXPECTED_ENTRY_COUNT);
  expect(result.totalEntries).toBe(VF06_EXPECTED_ENTRY_COUNT);
  expect(result.uniqueScreenshotHashes).toBe(result.totalEntries);
});

function activeRuntime(): Vf06RuntimeProvenance {
  if (runtime === null) throw new Error("VF06 completion capture runtime was not initialized");
  return runtime;
}

async function withRoot(
  theme: Vf06Theme,
  viewportLabel: "1280x800" | "960x640",
  testName: string,
  run: (context: Vf06CaptureContext) => Promise<void>,
): Promise<void> {
  const frozen = activeRuntime();
  const viewport = VF06_VIEWPORTS.find((entry) => entry.label === viewportLabel);
  if (viewport === undefined) throw new Error(`unknown viewport ${viewportLabel}`);
  const root = createWorkspaceRoot();
  try {
    await withCaptureApp(root, outDir, theme, viewport, frozen, testName, run);
  } finally {
    cleanupRoot(root);
  }
}

for (const theme of VF06_THEMES) {
  test(`${theme} 1280x800: F1 In-Fusion multi preview and created History`, async () => {
    await withRoot(theme, "1280x800", test.info().title, (context) =>
      runF1Capture(context, { includeHistory: true }),
    );
  });
}

test("dark 960x640: F1 In-Fusion multi compact product preview", async () => {
  await withRoot("dark", "960x640", test.info().title, (context) =>
    runF1Capture(context, { includeHistory: false }),
  );
});

for (const theme of VF06_THEMES) {
  for (const mode of PHYSICAL_MODES) {
    test(`${theme} 1280x800: ${mode.statePrefix} explicit-end source, preview and History`, async () => {
      await withRoot(theme, "1280x800", test.info().title, (context) =>
        runPhysicalCapture(context, physicalModeByPrefix(mode.statePrefix), {
          includeSourceAndHistory: true,
        }),
      );
    });
  }
}

for (const prefix of ["TA", "TOPO-TA"] as const) {
  test(`dark 960x640: ${prefix} compact ready product preview`, async () => {
    await withRoot("dark", "960x640", test.info().title, (context) =>
      runPhysicalCapture(context, physicalModeByPrefix(prefix), {
        includeSourceAndHistory: false,
      }),
    );
  });
}

for (const theme of VF06_THEMES) {
  test(`${theme} 1280x800: Gateway BP source declarations, Entry Clone preview and History`, async () => {
    await withRoot(theme, "1280x800", test.info().title, (context) => runGatewayBpCapture(context));
  });

  test(`${theme} 1280x800: Gateway LR two-fragment sources, Expression Clone preview and History`, async () => {
    await withRoot(theme, "1280x800", test.info().title, (context) =>
      runGatewayLr2Capture(context),
    );
  });

  test(`${theme} 1280x800: Gateway BP + LR two-pair intermediate and final previews with History`, async () => {
    await withRoot(theme, "1280x800", test.info().title, (context) =>
      runGatewayBpLr2Capture(context, { compactFinalOnly: false }),
    );
  });
}

test("dark 960x640: Gateway BP + LR compact final Expression Clone preview", async () => {
  await withRoot("dark", "960x640", test.info().title, (context) =>
    runGatewayBpLr2Capture(context, { compactFinalOnly: true }),
  );
});

for (const theme of VF06_THEMES) {
  test(`${theme} 960x640: compact Gibson Product sticky workflow and inspector strips`, async () => {
    await withRoot(theme, "960x640", test.info().title, (context) =>
      runQualityProductStickyCapture(context),
    );
  });

  test(`${theme} 960x640: compact focused Sequence annotation labels with surface casing`, async () => {
    await withRoot(theme, "960x640", test.info().title, (context) =>
      runQualitySequenceLabelsCapture(context),
    );
  });
}
