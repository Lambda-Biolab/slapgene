/**
 * VF06 owner-defect evidence capture (opt-in).
 *
 * Set SLAPGENE_VF06_DEFECT_CAPTURE_DIR to write real Electron screenshots and
 * facts for the pending long-name overlap and ready Product states. The spec
 * is skipped without the variable. It uses synthetic fixtures only.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import {
  activateDocument,
  choosePrimers,
  chooseRowSource,
  chooseTopology,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  selectRowFeature,
  waitForScience,
} from "../fixtures/gibson-linear/harness";
import {
  INSERT_NAME,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";
import { createDnaDocument } from "../e2e/gibson-remediation-e2e";

const OUT = process.env.SLAPGENE_VF06_DEFECT_CAPTURE_DIR;
test.skip(OUT === undefined, "set SLAPGENE_VF06_DEFECT_CAPTURE_DIR to run");
test.describe.configure({ timeout: 180_000 });

const LONG_VECTOR = "OWNER_DEFECT_LONG_VECTOR_NAME_WITHOUT_SPACES_0001";
const LONG_INSERT = "OWNER_DEFECT_LONG_TEMPLATE_INSERT_NAME_WITHOUT_SPACES_0002";
const VECTOR_RESIDUES =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret
const INSERT_RESIDUES = "TTGACCGTACCTGATCGTACGGCATTAGCGGATCCTTAGCAAGGTTACCAGGGGTTACGC".repeat(4);

async function resize(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(height);
}

for (const theme of ["light", "dark"] as const) {
  for (const viewport of [
    { label: "1280x800", width: 1280, height: 800 },
    { label: "960x640", width: 960, height: 640 },
  ] as const) {
    test(`${theme} ${viewport.label}: pending long-name Product`, async () => {
      const root = createWorkspaceRoot();
      const { app, page } = await launchApp(root, theme);
      try {
        await resize(app, page, viewport.width, viewport.height);
        await createDnaDocument(page, LONG_VECTOR, VECTOR_RESIDUES, "linear", 1);
        await createDnaDocument(page, LONG_INSERT, INSERT_RESIDUES, "linear", 2);
        await activateDocument(page, LONG_VECTOR);
        const dialog = await openGibsonAssembly(page);
        await dialog.getByTestId("assembly-gibson-linearization-direct").check();
        await dialog.getByTestId("assembly-tab-fragments").click();
        await chooseRowSource(dialog, 0, LONG_INSERT);
        await dialog.getByTestId("assembly-row-template-0").check();
        await dialog.getByTestId("assembly-tab-product").click();
        await expect(dialog.getByTestId("assembly-product-planning")).toBeVisible();
        await expect(dialog.getByTestId("assembly-planning-join-0")).toContainText(LONG_VECTOR);
        await dialog.getByTestId("assembly-product-planning").scrollIntoViewIfNeeded();
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => resolve(0))),
        );
        mkdirSync(OUT!, { recursive: true });
        const file = `${theme}-${viewport.label}-pending-long-names`;
        await dialog.screenshot({ path: path.join(OUT!, `${file}.png`) });
        writeFileSync(
          path.join(OUT!, `${file}.json`),
          `${JSON.stringify(
            {
              theme,
              viewport: { width: viewport.width, height: viewport.height },
              fixture: { vector: LONG_VECTOR, insert: LONG_INSERT, synthetic: true },
              state: "Product pending; blocked on insert primer pair; long names wrap",
              build: process.env.SLAPGENE_BUILD_ID ?? null,
            },
            null,
            2,
          )}\n`,
          "utf8",
        );
      } finally {
        await app.close();
        rmSync(root, { recursive: true, force: true });
      }
    });

    test(`${theme} ${viewport.label}: ready linear Product`, async () => {
      const root = createWorkspaceRoot();
      const { app, page } = await launchApp(root, theme);
      try {
        await resize(app, page, viewport.width, viewport.height);
        const fixtures = writeTwoPartFixtures(root);
        await openThroughSeam(page, app, fixtures.vector, 1);
        await openThroughSeam(page, app, fixtures.insert, 2);
        await activateDocument(page, "GLIN_VEC_ann");
        const dialog = await openGibsonAssembly(page);
        await chooseTopology(dialog, "linear");
        await dialog.getByTestId("assembly-tab-fragments").click();
        await chooseRowSource(dialog, 0, INSERT_NAME);
        await selectRowFeature(dialog, 0, WINDOW_FEATURE, "residues 601\u20131400");
        const paired = await choosePrimers(page, dialog);
        expect(paired.ok, `primer design refused: ${JSON.stringify(paired)}`).toBe(true);
        const outcome = await waitForScience(dialog);
        expect(outcome.outcome).toBe("product");
        mkdirSync(OUT!, { recursive: true });
        const file = `${theme}-${viewport.label}-ready-product`;
        await dialog.screenshot({ path: path.join(OUT!, `${file}.png`) });
        writeFileSync(
          path.join(OUT!, `${file}.json`),
          `${JSON.stringify(
            {
              theme,
              viewport: { width: viewport.width, height: viewport.height },
              fixture: { vector: "GLIN_VEC_ann", insert: INSERT_NAME, synthetic: true },
              state: "ready linear Product",
              build: process.env.SLAPGENE_BUILD_ID ?? null,
            },
            null,
            2,
          )}\n`,
          "utf8",
        );
      } finally {
        await app.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
}
