import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import type { DocumentProperties, MoleculeDocument } from "@slapgene/core";
// The `@slapgene/formats` barrel also exports the GenBank codec, which vendors
// `web/ove` ESM using `export * as`. Playwright's CJS test transform rejects
// that syntax, so this spec imports the SnapGene writer module directly. It is
// the same shipped writer the barrel re-exports.
import { writeSnapGeneDna } from "../../../../packages/formats/src/snapgene";
import { forceExit } from "./force-exit";

/**
 * The editable Info panel.
 *
 * The panel keeps no document state of its own: the form seeds from
 * `document.metadata.properties`, and Apply commits one
 * `set-document-properties` command. This spec builds a real circular `.dna`
 * with the SnapGene Notes writer, opens it through the production load path,
 * checks the seeded fields, commits a description, undoes it, commits again and
 * reseeds the panel from the authority's document.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "document-properties-e2e";

const PROPERTIES: DocumentProperties = {
  description: "Original description",
  comments: "Original comments",
  author: "Test Author",
  organism: "Pichia pastoris",
  host: "DH5α",
  strain: "",
  sequenceClass: "PLN",
  accession: "",
  code: "",
  natural: false,
  created: "2026.1.1",
  modified: "2026.1.2",
  references: [
    {
      title: "Original reference",
      authors: "Doe J",
      journal: "J Test 2026",
      pubmedId: "123456",
    },
  ],
};

const DOCUMENT: MoleculeDocument = {
  schemaVersion: 1,
  documentId: "properties-doc",
  revision: 0,
  name: "properties_form",
  molecule: "dna",
  topology: "circular",
  strandedness: "double",
  residues: "ATGC".repeat(60),
  features: [],
  primers: [],
  translations: [],
  editMarkers: [],
  methylation: { dam: false, dcm: false, ecoki: false },
  metadata: { properties: PROPERTIES },
  provenance: [],
};

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly document: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-document-properties-"));
  const userDataDir = path.join(root, "user-data");
  mkdirSync(userDataDir, { recursive: true });
  const document = path.join(root, "properties.dna");
  const written = writeSnapGeneDna(DOCUMENT);
  if (!written.ok) {
    throw new Error(
      `the properties fixture did not write: ${written.diagnostics.map((entry) => entry.message).join("; ")}`,
    );
  }
  writeFileSync(document, written.value);
  return { root, userDataDir, document };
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
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function setNextOpenPath(app: ElectronApplication, target: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, target);
}

async function openDocument(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

function infoText(page: Page, testId: string): Promise<string> {
  return page
    .getByTestId(testId)
    .textContent()
    .then((value) => (value ?? "").trim());
}

async function openHistoryView(page: Page): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "History", exact: true })
    .click();
}

test("edits document properties as one command and reseeds from the document", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openDocument(page, app, workspace.document);

    // The panel has no tabs and starts on the form.
    const panel = page.locator(".info-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("tab")).toHaveCount(0);
    await expect(page.getByTestId("info-properties-name")).toHaveValue(
      path.basename(workspace.document),
    );
    await expect(page.getByTestId("info-properties-description")).toHaveValue(
      "Original description",
    );
    await expect(page.getByTestId("info-properties-host")).toHaveValue("DH5α");
    await expect(page.getByTestId("info-properties-strain")).toHaveValue("");
    await expect(page.getByTestId("info-properties-organism")).toHaveValue("Pichia pastoris");
    await expect(page.getByTestId("info-properties-natural")).not.toBeChecked();
    await expect(page.getByTestId("info-properties-created")).toHaveValue("2026.1.1");
    await expect(page.getByTestId("info-properties-modified")).toHaveValue("2026.1.2");
    await expect(page.getByTestId("info-properties-reference-title")).toHaveValue(
      "Original reference",
    );
    await expect(page.getByTestId("info-properties-apply")).toBeDisabled();
    await expect(page.getByTestId("info-properties-revert")).toBeDisabled();

    // The System facts are collapsed behind the disclosure until opened.
    await expect(page.getByTestId("info-system")).toHaveJSProperty("open", false);

    const revisionBefore = Number(await infoText(page, "info-document-revision"));
    // A flat .dna load has no History v2 graph yet, so no History is shown.
    await expect(page.getByTestId("info-document-history")).toHaveText("");

    const description = page.getByTestId("info-properties-description");
    const strain = page.getByTestId("info-properties-strain");
    const apply = page.getByTestId("info-properties-apply");
    await description.fill("Edited & checked");
    // Strain is optional project metadata, so it commits with the properties
    // command like any other note and means nothing to methylation.
    await strain.fill("BW25113");
    await expect(apply).toBeEnabled();
    await apply.click();

    await expect(description).toHaveValue("Edited & checked");
    await expect(page.getByTestId("info-document-revision")).toHaveText(String(revisionBefore + 1));
    // Core v2 lazily creates the Initial root with the first mutation, so the
    // first edit records two events: Initial and the properties command.
    await expect(page.getByTestId("info-document-history")).toHaveText("2");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("unsaved changes");

    // Undo is one step because Apply submitted one command. Core records the
    // undo as its own commit, so the revision and History advance again instead
    // of returning to the pre-Apply numbers; the property value is what reverts.
    await page.locator(".status-bar").click();
    await page.keyboard.press("Control+z");
    await expect(description).toHaveValue("Original description");
    await expect(strain).toHaveValue("");
    await expect(page.getByTestId("info-document-revision")).toHaveText(String(revisionBefore + 2));
    await expect(page.getByTestId("info-document-history")).toHaveText("3");

    // Commit again, then reseed the panel from the authority's document. The
    // file on disk is never written: only the in-memory document survives.
    const revisionAfterUndo = Number(await infoText(page, "info-document-revision"));
    await description.fill("Edited & checked");
    await strain.fill("BW25113");
    await apply.click();
    await expect(description).toHaveValue("Edited & checked");
    await expect(strain).toHaveValue("BW25113");

    await page.getByRole("button", { name: "Close info panel" }).click();
    await expect(panel).toHaveCount(0);
    await page
      .getByRole("toolbar", { name: "Document toolbar" })
      .getByRole("button", { name: "Info" })
      .click();
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("info-properties-description")).toHaveValue("Edited & checked");
    await expect(page.getByTestId("info-properties-strain")).toHaveValue("BW25113");
    await expect(page.getByTestId("info-document-revision")).toHaveText(
      String(revisionAfterUndo + 1),
    );
    await expect(page.getByTestId("info-document-history")).toHaveText("4");
    await expect(panel.getByRole("tab")).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("renames the document through Info Name as one set-document-properties event", async () => {
  const workspace = createWorkspace();
  const sourceBytes = readFileSync(workspace.document);
  const { app, page } = await launchApp(workspace);
  try {
    await openDocument(page, app, workspace.document);
    const originalName = path.basename(workspace.document);
    const renamed = "renamed_properties";
    await expect(page.getByTestId("info-properties-name")).toHaveValue(originalName);
    await expect(page.getByTestId("info-document-name")).toHaveText(originalName);
    const revisionBefore = Number(await infoText(page, "info-document-revision"));

    const name = page.getByTestId("info-properties-name");
    const apply = page.getByTestId("info-properties-apply");
    await name.fill(renamed);
    await expect(apply).toBeEnabled();
    await apply.click();

    // The form reseeds from the authority's renamed document, and the tab and
    // facts both show the committed name.
    await expect(name).toHaveValue(renamed);
    await expect(page.getByTestId("info-document-name")).toHaveText(renamed);
    await expect(page.getByTestId("document-tab")).toContainText(renamed);
    await expect(page.getByTestId("info-document-revision")).toHaveText(String(revisionBefore + 1));
    // The lazy Initial root plus the one M16 properties command.
    await expect(page.getByTestId("info-document-history")).toHaveText("2");

    await openHistoryView(page);
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    await expect(page.getByTestId("history-label")).toHaveCount(2);
    await expect(
      page.getByTestId("history-label").filter({ hasText: /^Set document properties$/u }),
    ).toHaveCount(1);

    // Renaming updates the in-memory document only; the source file is untouched.
    expect(readFileSync(workspace.document).equals(sourceBytes)).toBe(true);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
