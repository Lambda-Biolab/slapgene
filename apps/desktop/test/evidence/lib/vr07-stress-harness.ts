/**
 * V09 stress-only harness: seven joins/contributions rendered by the real
 * production `ReactionSchematic` in Electron Chromium.
 *
 * The shipped workflows do not assemble seven junctions in one wizard result,
 * so V09 is explicitly labelled a synthetic stress harness in its manifest
 * sidecars instead of being presented as a real available user journey. The
 * component, its CSS and its marker-list fallback are the production ones; no
 * test seam or production change is added.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { build } from "esbuild";

const REPO_ROOT = path.resolve(__dirname, "../../../../..");
const COMPONENT_PATH = path.resolve(
  __dirname,
  "../../../src/renderer/src/components/wizard/ReactionSchematic.tsx",
);
const TOKENS_CSS = path.resolve(REPO_ROOT, "packages/ui/src/tokens.css");
const PRIMITIVES_CSS = path.resolve(REPO_ROOT, "packages/ui/src/primitives.css");
// The application stylesheet contributes the production `.visually-hidden`
// rule so the accessible contribution list is not also painted as a duplicate
// visible list inside the synthetic harness.
const APP_STYLES_CSS = path.resolve(REPO_ROOT, "apps/desktop/src/renderer/src/styles.css");

const HARNESS_ENTRY = `
import ${JSON.stringify(TOKENS_CSS)};
import ${JSON.stringify(PRIMITIVES_CSS)};
import ${JSON.stringify(APP_STYLES_CSS)};
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ReactionSchematic } from ${JSON.stringify(COMPONENT_PATH)};

const query = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = query.get("theme") === "dark" ? "dark" : "light";

function sevenJoinView() {
  const contributions = Array.from({ length: 7 }, (_, index) => ({
    key: "part-" + String(index),
    name: "Fragment " + String(index + 1),
    length: 100,
    orientation: index === 2 ? "-" : "+",
    placement: { start: index * 100, end: (index + 1) * 100 },
  }));
  const joins = Array.from({ length: 7 }, (_, index) => {
    const closing = index === 6;
    return {
      key: "junction-" + String(index),
      number: index + 1,
      status: index === 3 ? "pending" : index === 4 ? "unavailable" : "resolved",
      closure: closing,
      afterKey: "part-" + String(index),
      fusionBoundary: closing ? 0 : (index + 1) * 100,
      detail: index === 3 ? "Awaiting resolved overlap" : index === 4 ? "Evidence unavailable" : "40 bp overlap · Tm 58 °C",
    };
  });
  return {
    state: "ready",
    note: null,
    topology: "circular",
    productLength: 700,
    contributions,
    joins,
  };
}

function Probe() {
  const [selectedKey, setSelectedKey] = useState(null);
  return (
    <main className="harness">
      <section className="harness__panel" data-testid="stress-harness">
        <p className="harness__label">Synthetic stress harness · 7 ordered contributions · 7 joins</p>
        <ReactionSchematic
          view={sevenJoinView()}
          testIdPrefix="assembly"
          composition="reaction"
          onSelectJoin={setSelectedKey}
          selectedKey={selectedKey}
        />
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<Probe />);
`;

function writeHarnessFiles(directory: string): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path.join(directory, "package.json"),
    `${JSON.stringify({ name: "opengene-vr07-stress-harness", version: "0.0.0", private: true, main: "main.cjs" })}\n`,
    "utf8",
  );
  writeFileSync(
    path.join(directory, "main.cjs"),
    `const { app, BrowserWindow } = require("electron");
const path = require("node:path");
app.setPath("userData", path.join(__dirname, "user-data"));
app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.loadFile(path.join(__dirname, "index.html"), {
    query: { theme: process.env.SLAPGENE_VR07_THEME ?? "light" },
  });
});
app.on("window-all-closed", () => { app.quit(); });
`,
    "utf8",
  );
  writeFileSync(
    path.join(directory, "index.html"),
    `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./renderer.css"><style>
html, body, #root { height: 100%; margin: 0; }
body { background: var(--og-color-bg); color: var(--og-color-text); font-family: var(--og-font-sans); font-size: var(--og-font-size-md); overflow: auto; }
.harness { min-height: 100%; display: grid; place-items: center; padding: 24px; box-sizing: border-box; }
.harness__panel { width: min(720px, 100%); padding: 20px; border: 1px solid var(--og-color-border); border-radius: var(--og-radius-md); background: var(--og-color-surface); }
.harness__label { margin: 0 0 12px; color: var(--og-color-text-muted); font-size: var(--og-font-size-sm); }
</style></head><body><div id="root"></div><script src="./renderer.js"></script></body></html>`,
    "utf8",
  );
}

export async function launchVr07StressHarness(
  root: string,
  theme: "light" | "dark",
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const directory = path.join(root, "stress-harness");
  writeHarnessFiles(directory);
  const entry = path.join(directory, "entry.tsx");
  writeFileSync(entry, HARNESS_ENTRY, "utf8");
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome120",
    jsx: "automatic",
    loader: { ".css": "css" },
    define: { "process.env.NODE_ENV": '"production"' },
    nodePaths: [path.join(REPO_ROOT, "node_modules")],
    absWorkingDir: REPO_ROOT,
    outdir: directory,
    entryNames: "renderer",
    logLevel: "silent",
  });
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_VR07_THEME = theme;
  const app = await electron.launch({
    args: [directory],
    cwd: directory,
    env: environment,
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  return { app, page };
}
