import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

/**
 * PCR dialog E2E: amplify, inverse and overlap extension.
 *
 * The flow runs against the real Electron renderer, the real core authority and
 * the real in-process `@slapgene/science` operations. The only seam is the
 * documented main-process open-dialog path provider. pUC19 is the committed
 * reference copied into the temporary workspace; the overlap fragments are two
 * temporary GenBank files holding the R5a corpus templates, so no shipped
 * fixture is modified and nothing is added under `tests/ove`.
 *
 * The pUC19 product is the operation's own answer for the M13 pair
 * (`GTAAAACGACGGCCAGT` / `CAGGAAACAGCTATGAC`): 103 bp spanning bases 379–481
 * on the circular reference. The overlap answer is the corpus golden
 * `two-fragment-overlap-join`: 50 bp with one junction.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "pcr-dialog-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const ANNOTATED_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);

const M13_FORWARD = "GTAAAACGACGGCCAGT";
const PUC19_M13_REVERSE = "CAGGAAACAGCTATGAC";
const PUC19_M13_PRODUCT =
  "GTAAAACGACGGCCAGTGAATTCGAGCTCGGTACCCGGGGATCCTCTAGAGTCGACCTGCAGGCATGCAAGCTTGGCGTAATCATGGTCATAGCTGTTTCCTG";

const INVERSE_FORWARD = "CCGAAAAGTGCCACCT";
const INVERSE_REVERSE = "GCTTACAGACAAGCTG";
const INVERSE_PRODUCT =
  "CCGAAAAGTGCCACCTGACGTCTAAGAAACCATTATTATCATGACATTAACCTATAAAAATAGGCGTATCACGAGGCCCTTTCGTCTCGCGCGTTTCGGTGATGACGGTGAAAACCTCTGACACATGCAGCTCCCGGAGACGGTCACAGCTTGTCTGTAAGC";

const OVERLAP_A = {
  name: "OVERLAPA",
  residues: "GGGGAACCGGTTACGTACCATTGCATGCGGATCCTAA",
  forwardPrimer: "AACCGGTTACGTACCA",
  reversePrimer: "TTAGGATCCGCATGCAA",
} as const;
const OVERLAP_B = {
  name: "OVERLAPB",
  residues: "TTGCATGCGGATCCTAACCGGAATTCCGGTTAAC",
  forwardPrimer: "TTGCATGCGGATCCTAA",
  reversePrimer: "GTTAACCGGAATTCCGG",
} as const;
const OVERLAP_PRODUCT = "AACCGGTTACGTACCATTGCATGCGGATCCTAACCGGAATTCCGGTTAAC";

/** Match the shared fixture's documented window sizes. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly puc19: string;
  readonly annotated: string;
  readonly overlapA: string;
  readonly overlapB: string;
}

function genbank(name: string, residues: string): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 12-NOV-2026`,
    "DEFINITION  PCR dialog overlap-extension fragment.",
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    PCR.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "COMMENT     R5a overlap-extension corpus template.",
    "FEATURES             Location/Qualifiers",
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-pcr-"));
  const puc19 = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  const annotated = path.join(root, "annotated.dna");
  copyFileSync(ANNOTATED_FIXTURE, annotated);
  const overlapA = path.join(root, "overlap_a.gb");
  writeFileSync(overlapA, genbank(OVERLAP_A.name, OVERLAP_A.residues));
  const overlapB = path.join(root, "overlap_b.gb");
  writeFileSync(overlapB, genbank(OVERLAP_B.name, OVERLAP_B.residues));
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    puc19,
    annotated,
    overlapA,
    overlapB,
  };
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

async function launch(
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
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  return { app, page };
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

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function openPcr(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: "PCR…", exact: true });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("pcr-dialog")).toBeVisible();
}

async function openOverlapExtension(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: "Overlap Extension PCR…", exact: true });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("pcr-dialog")).toBeVisible();
}

interface Facts {
  readonly length: string;
  readonly revision: string;
  readonly history: string;
  readonly topology: string;
  readonly dirty: string;
}

async function selectedOption(page: Page, testId: string): Promise<string> {
  return page.getByTestId(testId).evaluate((element) => {
    const select = element as HTMLSelectElement;
    return select.selectedOptions[0]?.textContent?.trim() ?? "";
  });
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      revision: text("info-document-revision"),
      history: text("info-document-history"),
      topology: text("info-document-topology"),
      dirty: text("info-document-dirty"),
    };
  });
}

/** The sequence the pinned OVE row view renders, read from its own props. */
async function renderedSequence(page: Page): Promise<string> {
  return page.evaluate(() => {
    const node = document.querySelector('.ove-surface--active[data-panel="sequence"] .veRowView');
    if (node === null) throw new Error("sequence row is not mounted");
    const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    if (fiberKey === undefined) throw new Error("sequence row has no React fiber");
    interface Fiber {
      readonly memoizedProps?: {
        readonly sequence?: unknown;
        readonly sequenceData?: { readonly sequence?: unknown };
      };
      readonly return?: Fiber | null;
    }
    const sequenceOf = (fiber: Fiber): string | null => {
      const candidate =
        fiber.memoizedProps?.sequence ?? fiber.memoizedProps?.sequenceData?.sequence;
      return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    };
    let fiber = (node as unknown as Record<string, unknown>)[fiberKey] as Fiber | null;
    while (fiber !== null && fiber !== undefined) {
      const sequence = sequenceOf(fiber);
      if (sequence !== null) return sequence;
      fiber = fiber.return ?? null;
    }
    throw new Error("sequence row has no sequence prop");
  });
}

async function openSequenceView(page: Page): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "Sequence", exact: true })
    .click();
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
}

async function openHistoryView(page: Page): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "History", exact: true })
    .click();
  await expect(page.getByTestId("history-table")).toBeVisible();
}

test("amplifies the pUC19 M13 pair, creates the product document and leaves the template untouched", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);
    const before = await facts(page);
    expect(before.length).toBe("2686 bp");
    expect(before.topology).toBe("circular");
    expect(before.revision).toBe("0");
    expect(before.history).toBe("");

    // Ctrl+D is the shortcut the Actions menu advertises for PCR.
    await page.keyboard.press("Control+d");
    const dialog = page.getByTestId("pcr-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("tab", { name: "Amplify" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("pcr-template")).toContainText("SYNPUC19CV");
    await expect(dialog.getByTestId("pcr-template")).toContainText("2,686 bp");
    await expect(dialog.getByTestId("pcr-template")).toContainText("circular");
    await expect(dialog.getByTestId("pcr-forward-annotation")).toContainText(
      "No primers in this document",
    );

    await dialog.getByTestId("pcr-forward-primer").fill(M13_FORWARD);
    await dialog.getByTestId("pcr-reverse-primer").fill(PUC19_M13_REVERSE);
    await dialog.getByTestId("pcr-run").click();

    await expect(dialog.getByTestId("pcr-result-summary")).toContainText("103 bp");
    await expect(dialog.getByTestId("pcr-result-summary")).toContainText("1 template");
    await expect(dialog.getByTestId("pcr-product-length")).toHaveText("103 bp");
    await expect(dialog.getByTestId("pcr-product-sequence")).toHaveText(PUC19_M13_PRODUCT);
    await expect(dialog.getByTestId("pcr-result-summary")).toContainText(
      "Both primers anneal over their whole length",
    );
    await expect(dialog.getByTestId("pcr-result-summary")).toContainText(
      "Taq polymerase adds a non-templated 3' overhang A",
    );
    await expect(dialog.getByTestId("pcr-unavailable")).toContainText("exact over each primer");
    await expect(dialog.getByTestId("pcr-unavailable")).toContainText("5′ tail");
    await expect(dialog.getByTestId("pcr-unavailable")).toContainText(
      "longest exact terminal overlap",
    );

    // The product name and topology are the caller's; the default is linear.
    await expect(dialog.getByTestId("pcr-product-name")).toHaveValue(
      "SYNPUC19CV PCR product 103 bp",
    );
    await expect(dialog.getByTestId("pcr-product-topology")).toHaveValue("linear");
    await dialog.getByTestId("pcr-product-create").click();
    await expect(dialog.getByTestId("pcr-created")).toContainText("SYNPUC19CV PCR product 103 bp");
    await expect(dialog.getByTestId("pcr-created")).toContainText(
      "History records one event naming the template, both primers and the Taq polymerase",
    );
    await expect(dialog.getByTestId("pcr-created")).toContainText("The template is unchanged");

    // Escape closes the dialog and the new document is the active one.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("document-tab").nth(1)).toHaveAttribute("aria-selected", "true");
    const created = await facts(page);
    expect(created.length).toBe("103 bp");
    expect(created.topology).toBe("linear");
    expect(created.revision).toBe("0");
    // The create seeds Initial plus the one PCR event the provenance names.
    expect(created.history).toBe("2");
    expect(created.dirty).toBe("unsaved changes");
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(PUC19_M13_PRODUCT);

    // The template tab still holds the reference it had before the run.
    await page.getByTestId("document-tab").nth(0).click();
    const template = await facts(page);
    expect(template).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("maps document primer annotations to their strand and span and names the annealing strand", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.annotated, 1);
    await openPcr(page);
    const dialog = page.getByTestId("pcr-dialog");
    const forwardSelect = dialog.getByTestId("pcr-forward-annotation");
    await expect(forwardSelect).toContainText("fwd primer · forward strand · bases 11–30");
    await expect(forwardSelect).toContainText("rev primer · reverse strand · bases 51–70");

    const reverseId = await forwardSelect
      .locator("option", { hasText: "rev primer" })
      .getAttribute("value");
    expect(reverseId).not.toBeNull();
    await forwardSelect.selectOption(reverseId!);
    await expect(dialog.getByTestId("pcr-forward-primer")).toHaveValue("CCTATTTACTATGCGGGCCA");
    const forwardWarning = dialog.getByTestId("pcr-forward-strand-warning");
    await expect(forwardWarning).toContainText("reverse primer");
    await expect(forwardWarning).toContainText("must anneal to the bottom strand");

    const forwardId = await dialog
      .getByTestId("pcr-reverse-annotation")
      .locator("option", { hasText: "fwd primer" })
      .getAttribute("value");
    expect(forwardId).not.toBeNull();
    await dialog.getByTestId("pcr-reverse-annotation").selectOption(forwardId!);
    const reverseWarning = dialog.getByTestId("pcr-reverse-strand-warning");
    await expect(reverseWarning).toContainText("forward primer");
    await expect(reverseWarning).toContainText("must anneal to the top strand");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("runs inverse PCR across the circular origin and keeps the product linear", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);
    await openPcr(page);
    const dialog = page.getByTestId("pcr-dialog");
    await dialog.getByRole("tab", { name: "Inverse PCR" }).click();
    await expect(dialog.getByRole("tab", { name: "Inverse PCR" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("pcr-inverse-linear")).toHaveCount(0);

    await dialog.getByTestId("pcr-forward-primer").fill(INVERSE_FORWARD);
    await dialog.getByTestId("pcr-reverse-primer").fill(INVERSE_REVERSE);
    await dialog.getByTestId("pcr-run").click();

    await expect(dialog.getByTestId("pcr-result-summary")).toContainText("162 bp");
    await expect(dialog.getByTestId("pcr-product-length")).toHaveText("162 bp");
    // The 120-base preview is the operation's product, truncated for display;
    // the full 162-base literal is asserted in the pcr-model unit test.
    await expect(dialog.getByTestId("pcr-product-sequence")).toHaveText(
      INVERSE_PRODUCT.slice(0, 120),
    );
    await expect(dialog.getByTestId("pcr-product-truncated")).toContainText(
      "Showing the first 120 of 162 bases",
    );
    // A successful product can always be kept as a new document.
    await expect(dialog.getByTestId("pcr-product-create")).toBeVisible();
    await expect(dialog.getByTestId("pcr-product-name")).toHaveValue(
      "SYNPUC19CV inverse PCR product 162 bp",
    );
    await dialog.getByTestId("pcr-product-create").click();
    await expect(dialog.getByTestId("pcr-created")).toContainText(
      "Created SYNPUC19CV inverse PCR product 162 bp as a new linear DNA document with 162 bp.",
    );
    await expect(dialog.getByTestId("pcr-created")).toContainText(
      "History records one event naming the template and both primers.",
    );

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("document-tab").nth(1)).toHaveAttribute("aria-selected", "true");
    const created = await facts(page);
    expect(created.length).toBe("162 bp");
    expect(created.topology).toBe("linear");
    expect(created.revision).toBe("0");
    expect(created.history).toBe("2");
    expect(created.dirty).toBe("unsaved changes");
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(INVERSE_PRODUCT);

    const inverseLabel = `Inverse PCR: SYNPUC19CV · ${INVERSE_FORWARD} / ${INVERSE_REVERSE} · 162 bp`;
    await openHistoryView(page);
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    const labels = (await page.getByTestId("history-label").allTextContents()).map((label) =>
      label.trim(),
    );
    expect(labels).toEqual(["Initial", inverseLabel]);
    const inverseEvent = page.getByTestId("history-event").filter({ hasText: inverseLabel });
    await expect(inverseEvent).toHaveCount(1);
    await inverseEvent.click();
    const parameters = page.getByTestId("inspector-history-parameters");
    await expect(parameters).toContainText('"operation": "pcr-inverse"');
    await expect(parameters).toContainText('"SYNPUC19CV"');
    await expect(parameters).toContainText(`"forward": "${INVERSE_FORWARD}"`);
    await expect(parameters).toContainText(`"reverse": "${INVERSE_REVERSE}"`);
    await expect(parameters).toContainText('"polymerase": null');
    await expect(parameters).toContainText('"length": 162');
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("fuses two overlap-extension fragments at the corpus junction and creates the product", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.overlapA, 1);
    await openFile(page, app, workspace.overlapB, 2);
    await openOverlapExtension(page);
    const dialog = page.getByTestId("pcr-dialog");
    await expect(dialog.getByRole("tab", { name: "Overlap extension" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("pcr-fragment-0")).toBeVisible();
    await expect(dialog.getByTestId("pcr-fragment-1")).toBeVisible();
    await expect(dialog.getByTestId("pcr-fragment-2")).toHaveCount(0);

    // Each row defaults to one open document; both templates are explicit.
    expect(await selectedOption(page, "pcr-fragment-template-0")).toBe("OVERLAPA (linear)");
    expect(await selectedOption(page, "pcr-fragment-template-1")).toBe("OVERLAPB (linear)");

    await dialog.getByTestId("pcr-fragment-forward-0").fill(OVERLAP_A.forwardPrimer);
    await dialog.getByTestId("pcr-fragment-reverse-0").fill(OVERLAP_A.reversePrimer);
    await dialog.getByTestId("pcr-fragment-forward-1").fill(OVERLAP_B.forwardPrimer);
    await dialog.getByTestId("pcr-fragment-reverse-1").fill(OVERLAP_B.reversePrimer);
    await dialog.getByTestId("pcr-run").click();

    await expect(dialog.getByTestId("pcr-result-summary")).toContainText("50 bp");
    await expect(dialog.getByTestId("pcr-result-summary")).toContainText("2 templates");
    await expect(dialog.getByTestId("pcr-result-summary")).toContainText("1 junction");
    await expect(dialog.getByTestId("pcr-result-summary")).toContainText("Each fragment's primers");
    await expect(dialog.getByTestId("pcr-product-sequence")).toHaveText(OVERLAP_PRODUCT);
    await expect(dialog.getByTestId("pcr-unavailable")).toContainText(
      "zero-length overlap is a plain concatenation",
    );

    await expect(dialog.getByTestId("pcr-product-name")).toHaveValue(/overlap product 50 bp$/u);
    await dialog.getByTestId("pcr-product-create").click();
    await expect(dialog.getByTestId("pcr-created")).toContainText(
      "History records one event naming the templates and their primers",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    await expect(page.getByTestId("document-tab").nth(2)).toHaveAttribute("aria-selected", "true");
    const created = await facts(page);
    expect(created.length).toBe("50 bp");
    expect(created.topology).toBe("linear");
    expect(created.history).toBe("2");
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(OVERLAP_PRODUCT);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses a non-annealing primer and an empty fragment with the operation's named diagnostics", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);
    await openPcr(page);
    const dialog = page.getByTestId("pcr-dialog");

    await dialog.getByTestId("pcr-forward-primer").fill(M13_FORWARD);
    await dialog.getByTestId("pcr-reverse-primer").fill("AAAAAAAAAAAAAAAAAAAA");
    await dialog.getByTestId("pcr-run").click();
    await expect(dialog.getByTestId("pcr-error-code")).toHaveText(
      "science.pcr.reverse-primer-not-annealed",
    );
    await expect(dialog.getByTestId("pcr-error")).toContainText(
      "no exact binding site on the template bottom strand",
    );
    await expect(dialog.getByTestId("pcr-result")).toHaveCount(0);
    await expect(dialog.getByTestId("pcr-product")).toHaveCount(0);

    // A fragment definition with no primers is sent unchanged, so the refusal
    // is the science boundary's named diagnostic, never a blank product.
    await dialog.getByRole("tab", { name: "Overlap extension" }).click();
    await expect(dialog.getByTestId("pcr-result")).toHaveCount(0);
    await dialog.getByTestId("pcr-fragment-forward-1").fill(OVERLAP_A.forwardPrimer);
    await dialog.getByTestId("pcr-fragment-reverse-1").fill(OVERLAP_A.reversePrimer);
    await dialog.getByTestId("pcr-run").click();
    await expect(dialog.getByTestId("pcr-error-code")).toHaveText("science.invalid-parameters");
    await expect(dialog.getByTestId("pcr-result")).toHaveCount(0);
    await expect(dialog.getByTestId("pcr-product")).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
