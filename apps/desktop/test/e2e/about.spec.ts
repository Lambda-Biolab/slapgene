import { readFileSync } from "node:fs";
import path from "node:path";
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

async function openHelpMenu(window: import("@playwright/test").Page): Promise<void> {
  const trigger = window
    .getByRole("menubar", { name: "Application menu" })
    .getByRole("menuitem", { name: "Help", exact: true });
  await trigger.click();
  await expect(window.getByRole("menu", { name: "Help menu" })).toBeVisible();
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

  await openHelpMenu(appWindow);
  await appWindow.getByRole("menuitem", { name: "About SlapGene", exact: true }).click();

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
});

test("lists every third-party component, its obligation and the owner decisions", async ({
  appWindow,
}) => {
  await openHelpMenu(appWindow);
  await appWindow.getByRole("menuitem", { name: "Third-Party Licences…", exact: true }).click();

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

test("states the data licensing basis and the oracle-only packages", async ({ appWindow }) => {
  await openHelpMenu(appWindow);
  await appWindow.getByRole("menuitem", { name: "About SlapGene", exact: true }).click();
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

test("closes on Escape and returns focus to the Help trigger", async ({ appWindow }) => {
  await openHelpMenu(appWindow);
  const trigger = appWindow
    .getByRole("menubar", { name: "Application menu" })
    .getByRole("menuitem", { name: "Help", exact: true });
  await appWindow.getByRole("menuitem", { name: "About SlapGene", exact: true }).click();
  await expect(appWindow.getByTestId("about-dialog")).toBeVisible();

  await appWindow.keyboard.press("Escape");
  await expect(appWindow.getByTestId("about-dialog")).toBeHidden();
  await expect(trigger).toBeFocused();
});
