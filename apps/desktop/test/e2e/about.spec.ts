import { readFileSync } from "node:fs";
import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test, TEST_BUILD_ID } from "./fixtures";
import { SBOM_SOURCES, buildLicenceData, type SbomInput } from "../../src/renderer/src/licences";

/**
 * R8j About and third-party licences E2E.
 *
 * Drives the production Electron renderer through the real Help menu. Main
 * reads the committed notices document and SBOMs in development and the
 * read-only packaged copies in an artifact, so these assertions exercise the
 * same bytes a packaged build ships; there is no test seam for the dialog.
 */

const REPO_ROOT = path.resolve(__dirname, "../../../..");

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}

const LICENCE_DATA = buildLicenceData(read("THIRD-PARTY-NOTICES.md"), [
  { id: "npm", source: SBOM_SOURCES.npm, text: read("docs/sbom-npm.cdx.json") },
  { id: "ove", source: SBOM_SOURCES.ove, text: read("docs/sbom-ove.cdx.json") },
] satisfies SbomInput[]);

const OVE_PIN = (
  JSON.parse(read("web/ove/VENDORED-SOURCE.json")) as { readonly upstreamRevision: string }
).upstreamRevision;

// The suite shares one Electron window across tests, so a dialog left open
// would sit over the menu bar for the next test.
test.afterEach(async ({ appWindow }) => {
  const dialog = appWindow.getByTestId("about-dialog");
  if (await dialog.isVisible()) {
    await appWindow.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

async function openHelpItem(
  electronApp: ElectronApplication,
  window: Page,
  label: string,
): Promise<void> {
  if (process.platform === "darwin") {
    await expect
      .poll(async () =>
        electronApp.evaluate(({ Menu }, itemLabel) => {
          const menu = Menu.getApplicationMenu();
          const help = menu?.items.find((item) => item.label === "Help");
          const target = help?.submenu?.items.find((item) => item.label === itemLabel) ?? null;
          if (target === null) return false;
          target.click();
          return true;
        }, label),
      )
      .toBe(true);
    return;
  }
  const trigger = window
    .getByRole("menubar", { name: "Application menu" })
    .getByRole("menuitem", { name: "Help", exact: true });
  await trigger.click();
  await expect(window.getByRole("menu", { name: "Help menu" })).toBeVisible();
  await window.getByRole("menuitem", { name: label, exact: true }).click();
}

test("opens About from Help with product, runtime, security and licensing facts", async ({
  appWindow,
  electronApp,
}) => {
  const runtime = await electronApp.evaluate(() => ({
    electron: process.versions.electron ?? "",
    chrome: process.versions.chrome ?? "",
    node: process.versions.node ?? "",
  }));

  await openHelpItem(electronApp, appWindow, "About SlapGene");

  const dialog = appWindow.getByTestId("about-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "About SlapGene" })).toBeVisible();
  await expect(appWindow.getByTestId("about-product")).toHaveText("SlapGene");
  await expect(appWindow.getByTestId("about-version")).toHaveText("0.1.0");
  await expect(appWindow.getByTestId("about-build-id")).toHaveText(TEST_BUILD_ID);
  await expect(appWindow.getByTestId("about-electron")).toHaveText(runtime.electron);
  await expect(appWindow.getByTestId("about-chrome")).toHaveText(runtime.chrome);
  await expect(appWindow.getByTestId("about-node")).toHaveText(runtime.node);

  await expect(appWindow.getByTestId("about-context-isolation")).toHaveText("On");
  await expect(appWindow.getByTestId("about-sandbox")).toHaveText("On");
  await expect(appWindow.getByTestId("about-node-integration")).toHaveText("Off");
  await expect(appWindow.getByTestId("about-network")).toHaveText("Denied (offline)");
  await expect(appWindow.getByTestId("about-telemetry")).toHaveText("None");

  await expect(appWindow.getByTestId("about-not-feature-complete")).toContainText(
    "Not feature complete",
  );
  await expect(appWindow.getByTestId("about-project-licence")).toContainText("Apache-2.0");
  await expect(appWindow.getByTestId("about-licence-text")).toContainText("Apache License");
  await expect(appWindow.getByTestId("about-copyright")).toHaveText(
    "Copyright 2026 Lambda Biolab.",
  );
  await expect(appWindow.getByTestId("about-credits")).toContainText("Antonio Lamb");
  await expect(appWindow.getByTestId("about-acknowledgement")).toContainText("TeselaGen");
  await expect(appWindow.getByTestId("about-acknowledgement")).toContainText(
    "not affiliated with, endorsed or sponsored by SnapGene, Dotmatics or TeselaGen",
  );

  const lambdaBiolab = appWindow.getByTestId("about-lambda-biolab-link");
  await expect(lambdaBiolab).toHaveAttribute("href", "https://github.com/Lambda-Biolab");
  await expect(lambdaBiolab).toHaveAttribute("aria-label", "Lambda Biolab on GitHub");
  await expect(appWindow.getByTestId("about-lambda-biolab-logo")).toHaveAttribute(
    "src",
    "./lambda-biolab.png",
  );
  const lambConsulting = appWindow.getByTestId("about-lamb-consulting-link");
  await expect(lambConsulting).toHaveAttribute("href", "https://www.lambconsulting.bio/");
  await expect(lambConsulting).toHaveText("Lamb Consulting");
  await expect(appWindow.getByTestId("about-contributors-link")).toHaveAttribute(
    "href",
    "https://github.com/Lambda-Biolab/slapgene/graphs/contributors",
  );
  await expect(appWindow.getByTestId("about-source-link")).toHaveAttribute(
    "href",
    "https://github.com/Lambda-Biolab/slapgene",
  );
});

test("refuses About links outside the allowlist", async ({ appWindow }) => {
  const response = await appWindow.evaluate(() =>
    window.slapgene?.openExternal("https://example.com/"),
  );
  expect(response).toMatchObject({ ok: false, code: "invalid-payload" });
});

test("lists every third-party component, its obligation and the owner decisions", async ({
  appWindow,
  electronApp,
}) => {
  await openHelpItem(electronApp, appWindow, "Third-Party Licences…");

  const dialog = appWindow.getByTestId("about-dialog");
  await expect(dialog).toBeVisible();
  await expect(appWindow.getByTestId("about-tab-licences")).toHaveAttribute(
    "aria-selected",
    "true",
  );

  const summary = appWindow.getByTestId("licences-summary");
  await expect(summary).toContainText(`${LICENCE_DATA.totals.packages} third-party packages`);
  await expect(summary).toContainText(`${LICENCE_DATA.totals.allowed} allowed`);
  await expect(summary).toContainText(
    `${LICENCE_DATA.totals.allowedWithAttribution} allowed with attribution`,
  );
  await expect(summary).toContainText(
    `${LICENCE_DATA.totals.buildTimeOnly} build-time-only/not redistributed`,
  );
  await expect(summary).toContainText(
    `${LICENCE_DATA.totals.needsOwnerDecision} need an owner decision`,
  );
  await expect(summary).toContainText(`${LICENCE_DATA.totals.blocked} blocked`);
  await expect(appWindow.getByTestId("licences-build-time-note")).toContainText(
    "not shipped by SlapGene",
  );

  await expect(appWindow.getByTestId("licence-row")).toHaveCount(LICENCE_DATA.components.length);
  await expect(
    appWindow.locator('[data-testid="licence-row"][data-verdict="needs-owner-decision"]'),
  ).toHaveCount(LICENCE_DATA.totals.needsOwnerDecision);
  await expect(
    appWindow.locator('[data-testid="licence-row"][data-verdict="build-time-only"]'),
  ).toHaveCount(LICENCE_DATA.totals.buildTimeOnly);

  await expect(appWindow.getByTestId("licence-group-attribution")).toContainText(
    `Attribution required (${LICENCE_DATA.groupCounts.attribution})`,
  );
  await expect(appWindow.getByTestId("licence-group-notice")).toContainText(
    `Notice required (${LICENCE_DATA.groupCounts.notice})`,
  );
  await expect(appWindow.getByTestId("licence-group-build-time")).toContainText(
    `Build-time only (${LICENCE_DATA.groupCounts["build-time"]})`,
  );
  await expect(appWindow.getByTestId("licence-group-reference")).toContainText(
    `Reference only (${LICENCE_DATA.groupCounts.reference})`,
  );

  const jszipCount = LICENCE_DATA.components.filter(
    (component) => component.name === "jszip",
  ).length;
  const jszip = appWindow.locator('[data-testid="licence-row"]').filter({ hasText: "jszip" });
  await expect(jszip).toHaveCount(jszipCount);
  const oveJszip = jszip.filter({ hasText: SBOM_SOURCES.ove });
  await expect(oveJszip).toHaveAttribute("data-verdict", "allowed-with-attribution");
  await expect(oveJszip).toContainText("MIT");
  await expect(oveJszip).not.toContainText("Open verdict");

  await expect(appWindow.getByTestId("licences-runtime")).toContainText("Electron");
  await expect(appWindow.getByTestId("licences-runtime")).toContainText("LICENSES.chromium.html");
  await expect(appWindow.getByTestId("licences-ove")).toContainText("@teselagen/source");
  await expect(appWindow.getByTestId("licences-ove-upstream-revision")).toHaveText(OVE_PIN);

  // The reference group is the last section; reaching it proves the generated
  // list is complete and scrollable at the current window size.
  const reference = appWindow.getByTestId("licence-group-reference");
  await reference.scrollIntoViewIfNeeded();
  await expect(reference.getByRole("heading", { name: /Reference only/u })).toBeVisible();
});

test("states the data licensing basis and the oracle-only packages", async ({
  appWindow,
  electronApp,
}) => {
  await openHelpItem(electronApp, appWindow, "About SlapGene");
  await appWindow.getByTestId("about-tab-attribution").click();
  await expect(appWindow.getByTestId("about-tab-attribution")).toHaveAttribute(
    "aria-selected",
    "true",
  );

  const basis = appWindow.getByTestId("attribution-basis");
  await expect(basis).toContainText("SlapGene first-party code is Apache-2.0");
  await expect(basis).toContainText("vendored OVE MIT grant");
  await expect(basis).toContainText("curated 16-entry catalog");
  await expect(basis).toContainText("612-record catalog");
  await expect(basis).toContainText("LibreGene");
  await expect(basis).toContainText("caller-supplied");
  await expect(basis).toContainText("no Kazusa TSV is bundled");
  await expect(basis).toContainText("seqfold");
  await expect(basis).toContainText("MIT notice");

  const oracles = appWindow.getByTestId("attribution-oracles");
  await expect(oracles).toContainText("primer3-py");
  await expect(oracles).toContainText("GPL-2.0");
  await expect(oracles).toContainText("ViennaRNA");
  await expect(oracles).toContainText("non-OSI");
  await expect(oracles).toContainText("not bundled");
  await expect(oracles).toContainText("R5g");
});

test("closes on Escape and returns focus to the Help trigger", async ({
  appWindow,
  electronApp,
}) => {
  await openHelpItem(electronApp, appWindow, "About SlapGene");
  await expect(appWindow.getByTestId("about-dialog")).toBeVisible();

  await appWindow.keyboard.press("Escape");
  await expect(appWindow.getByTestId("about-dialog")).toBeHidden();
  if (process.platform !== "darwin") {
    const trigger = appWindow
      .getByRole("menubar", { name: "Application menu" })
      .getByRole("menuitem", { name: "Help", exact: true });
    await expect(trigger).toBeFocused();
  }
});
