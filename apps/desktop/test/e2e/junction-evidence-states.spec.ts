/**
 * VF06D Electron coverage for pending, unavailable and absent junction
 * evidence.
 *
 * The frozen science producers currently publish only resolved projections,
 * so the real product journeys in `gibson-gp8-inspection.spec.ts`,
 * `restriction-cloning.spec.ts` and `gibson-linear-refusals.spec.ts` exercise
 * the resolved homology, physical-end and candidate-reset states. The
 * defensive pending/unavailable/absent branches of the production
 * `JunctionPanelSurface` and `JunctionEvidenceView` remain reachable only
 * through their published props; this spec renders the real production
 * component in Electron Chromium with a tiny local entry and drives the real
 * toggle with clicks. No production test seam or science override is added.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { build } from "esbuild";
import { forceExit } from "./force-exit";

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const COMPONENT_PATH = path.resolve(
  __dirname,
  "../../src/renderer/src/components/wizard/JunctionPanelSurface.tsx",
);

const HARNESS_ENTRY = `
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { JunctionPanelSurface } from ${JSON.stringify(COMPONENT_PATH)};

function makeProjection(variant, candidate) {
  if (variant === "absent") return undefined;
  const pending = variant === "pending";
  return {
    candidateKey: candidate,
    junctionKey: "junction-0",
    status: pending ? "pending" : "unavailable",
    fusionBoundary: null,
    closure: null,
    wraps: null,
    evidence: {
      kind: "unavailable",
      reason: pending
        ? "the join has no science result yet"
        : "the science refused this join",
    },
    overlapTm: { kind: "unavailable", reason: "no science result" },
    sides: [],
    terminalSides: [],
    compatible: null,
  };
}

function makeJunction(variant, candidate) {
  const evidence = makeProjection(variant, candidate);
  return {
    id: "junction-0",
    index: 0,
    position: null,
    positionLabel: "",
    overlapLength: null,
    tmCelsius: null,
    overlap: "",
    leftLabel: "Vector",
    rightLabel: "Insert",
    windows: [],
    sequence: "",
    ...(evidence === undefined ? {} : { evidence }),
  };
}

function Probe() {
  const [variant, setVariant] = useState("pending");
  const [candidate, setCandidate] = useState("candidate-a");
  const [selectedId, setSelectedId] = useState("junction-0");
  const [detailOpen, setDetailOpen] = useState(true);
  const [selectedItem, setSelectedItem] = useState(null);
  const junction = makeJunction(variant, candidate);
  return (
    <div className="assembly-modal">
      <div>
        <button data-testid="harness-pending" onClick={() => setVariant("pending")}>pending</button>
        <button data-testid="harness-unavailable" onClick={() => setVariant("unavailable")}>unavailable</button>
        <button data-testid="harness-absent" onClick={() => setVariant("absent")}>absent</button>
        <button data-testid="harness-candidate-b" onClick={() => setCandidate("candidate-b")}>candidate-b</button>
      </div>
      <JunctionPanelSurface
        junctions={[junction]}
        topology="circular"
        productDocument={null}
        productLength={null}
        testIdPrefix="probe"
        heading={null}
        cdsContext={null}
        schematic={null}
        selectedId={selectedId}
        detailOpen={detailOpen}
        selectedItem={selectedItem}
        onOpenJunction={(id) => { setSelectedId(id); setDetailOpen(true); }}
        onBack={() => { setDetailOpen(false); }}
        onStep={() => {}}
        onSelectItem={setSelectedItem}
        focusSequenceEnabled={false}
        onFocusSequence={() => {}}
      />
    </div>
  );
}

createRoot(document.getElementById("root")).render(<Probe />);
`;

interface Harness {
  readonly directory: string;
  readonly app: ElectronApplication;
}

async function launchHarness(): Promise<Harness> {
  const directory = mkdtempSync(path.join(tmpdir(), "opengene-junction-evidence-"));
  const entry = path.join(directory, "entry.tsx");
  writeFileSync(entry, HARNESS_ENTRY, "utf8");
  // The evidence states never mount an OVE surface; this stub keeps the real
  // component graph out of the pinned fork's browser-only dependencies.
  const adapterStub = path.join(directory, "ove-adapter-stub.ts");
  writeFileSync(
    adapterStub,
    `export class AdapterDocumentError extends Error {}
export const DEFAULT_MAP_DISPLAY = {};
export function activateMarkerLayers() { return []; }
export function attachMarkerActivation() { return () => {}; }
export function inclusiveRangesForSpans() { return []; }
export function mountReadOnlySurface() {
  return { unmount() {}, update() {}, setSelection() {}, setVisibleRange() {} };
}
export function oveSnapshotKey() { return "harness"; }
export function projectDocument() { return {}; }
export function resolvePrimerBinding() { return null; }
`,
    "utf8",
  );
  writeFileSync(
    path.join(directory, "package.json"),
    `${JSON.stringify({
      name: "opengene-junction-evidence-harness",
      version: "0.0.0",
      private: true,
      main: "main.cjs",
    })}\n`,
    "utf8",
  );
  writeFileSync(
    path.join(directory, "main.cjs"),
    `const { app, BrowserWindow } = require("electron");
const path = require("node:path");
app.setPath("userData", path.join(__dirname, "user-data"));
app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 960,
    height: 640,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.loadFile(path.join(__dirname, "index.html"));
});
app.on("window-all-closed", () => { app.quit(); });
`,
    "utf8",
  );
  writeFileSync(
    path.join(directory, "index.html"),
    `<!doctype html><html><body><div id="root"></div><script src="./renderer.js"></script></body></html>`,
    "utf8",
  );
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome120",
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
    alias: { "@slapgene/ove-adapter": adapterStub },
    nodePaths: [path.join(REPO_ROOT, "node_modules")],
    absWorkingDir: REPO_ROOT,
    outfile: path.join(directory, "renderer.js"),
    logLevel: "silent",
  });
  const app = await electron.launch({
    args: [directory],
    cwd: directory,
    chromiumSandbox: true,
  });
  return { directory, app };
}

async function closeHarness(harness: Harness | null): Promise<void> {
  if (harness === null) return;
  await forceExit(harness.app);
  rmSync(harness.directory, { recursive: true, force: true });
}

test("renders pending, unavailable and absent evidence truthfully in Electron", async () => {
  let harness: Harness | null = null;
  try {
    harness = await launchHarness();
    const page = await harness.app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const detail = page.getByTestId("probe-junction-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toHaveAttribute("data-junction-view", "product-sequence");
    const joinEvidence = page.getByTestId("probe-junction-view-join-evidence");
    await expect(joinEvidence).toHaveAttribute("aria-pressed", "false");

    await joinEvidence.click();
    await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
    await expect(joinEvidence).toHaveAttribute("aria-pressed", "true");
    const evidenceRoot = page.getByTestId("probe-junction-join-evidence");
    await expect(evidenceRoot).toBeVisible();
    await expect(evidenceRoot).toHaveAttribute("data-evidence-kind", "pending");
    await expect(evidenceRoot).toHaveAttribute("data-compatible", "unknown");
    await expect(page.getByTestId("probe-junction-join-evidence-status")).toHaveText(
      "Join evidence pending",
    );
    await expect(page.getByTestId("probe-junction-join-evidence-reason")).toHaveText(
      "the join has no science result yet",
    );
    await expect(page.getByTestId("probe-junction-join-evidence-compatible")).toHaveText(
      "… Compatibility pending",
    );
    await expect(page.getByTestId("probe-junction-join-evidence-side-left-sequence")).toHaveCount(
      0,
    );
    await expect(page.getByTestId("probe-junction-join-evidence-shared-sequence")).toHaveCount(0);
    const pendingText = await evidenceRoot.innerText();
    expect(pendingText).not.toMatch(/\bCompatible\b|°C|position 0|base 1/u);

    await page.getByTestId("harness-unavailable").click();
    await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
    await expect(evidenceRoot).toHaveAttribute("data-evidence-kind", "unavailable");
    await expect(evidenceRoot).toHaveAttribute("data-compatible", "unknown");
    await expect(page.getByTestId("probe-junction-join-evidence-status")).toHaveText(
      "Join evidence unavailable",
    );
    await expect(page.getByTestId("probe-junction-join-evidence-reason")).toHaveText(
      "the science refused this join",
    );
    await expect(page.getByTestId("probe-junction-join-evidence-compatible")).toHaveText(
      "– Compatibility unavailable",
    );
    const unavailableText = await evidenceRoot.innerText();
    expect(unavailableText).not.toMatch(/\bCompatible\b|°C|position 0|base 1/u);
    await expect(page.getByTestId("probe-junction-join-evidence-side-left-sequence")).toHaveCount(
      0,
    );

    await page.getByTestId("harness-absent").click();
    // Replacing the evidence with an absent projection changes the candidate
    // identity: the detail resets to Product sequence and mounts no evidence.
    await expect(detail).toHaveAttribute("data-junction-view", "product-sequence");
    await expect(joinEvidence).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("probe-junction-join-evidence")).toHaveCount(0);
    await joinEvidence.click();
    await expect(evidenceRoot).toHaveAttribute("data-evidence-kind", "unavailable");
    await expect(evidenceRoot).toHaveAttribute("data-compatible", "unknown");
    await expect(page.getByTestId("probe-junction-join-evidence-reason")).toHaveText(
      "No junction evidence was published for this join.",
    );
    await expect(page.getByTestId("probe-junction-join-evidence-compatible")).toHaveText(
      "– Compatibility unavailable",
    );
    const absentText = await evidenceRoot.innerText();
    expect(absentText).not.toMatch(/\bCompatible\b|°C|position 0|base 1/u);
    await expect(page.getByTestId("probe-junction-join-evidence-side-left-sequence")).toHaveCount(
      0,
    );
    await expect(page.getByTestId("probe-junction-join-evidence-shared-sequence")).toHaveCount(0);

    // Back still returns to the overview and Previous/Next stay bounded on the
    // single probe junction.
    await page.getByTestId("probe-junction-back").click();
    await expect(detail).toHaveCount(0);
    await expect(page.getByTestId("probe-junction-overview")).toBeVisible();
    await expect(page.getByTestId("probe-junction-select-0")).toHaveAttribute(
      "aria-current",
      "true",
    );
  } finally {
    await closeHarness(harness);
  }
});
