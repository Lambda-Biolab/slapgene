import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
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
 * G05 PCR product depth.
 *
 * The flow runs against the real Electron renderer, the real core authority and
 * the real in-process `@slapgene/science` operations. The only seam is the
 * documented main-process open-dialog path provider. pUC19 is the committed
 * reference copied into a temporary workspace.
 *
 * The reference run is the M13 pair the PCR dialog already documents:
 * `GTAAAACGACGGCCAGT` / `CAGGAAACAGCTATGAC` gives the 103 bp product
 * `PUC19_M13_PRODUCT` below. The tailed case adds the non-annealing 10-base
 * `GCGCGAATTC` (a clamp plus an EcoRI site) to the forward primer, so the
 * product is the same 103 bases prefixed by the tail, 113 bp.
 *
 * The G05 slice landed these cases: the science resolves each primer's exact 3'
 * footprint and keeps a 5' tail, the create channel seeds one History node from
 * the product provenance, the dialog offers the science's polymerases (Taq's 3'
 * A overhang included) and refuses an unsupported id, and the primer design
 * takes a target Tm. The last case is the existing annealing refusal this depth
 * must keep, so it is a plain green guard.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g05-pcr-depth-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

const M13_FORWARD = "GTAAAACGACGGCCAGT";
const M13_REVERSE = "CAGGAAACAGCTATGAC";
const PUC19_M13_PRODUCT =
  "GTAAAACGACGGCCAGTGAATTCGAGCTCGGTACCCGGGGATCCTCTAGAGTCGACCTGCAGGCATGCAAGCTTGGCGTAATCATGGTCATAGCTGTTTCCTG";
/** A clamp plus an EcoRI site, none of which anneals to pUC19. */
const FIVE_PRIME_TAIL = "GCGCGAATTC";
const TAILED_FORWARD = FIVE_PRIME_TAIL + M13_FORWARD;
/** One 3' base changed from the M13 reverse primer: anneals nowhere exactly. */
const MISMATCHED_REVERSE = "CAGGAAACAGCTATGAA";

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
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g05-"));
  const puc19 = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  return { root, userDataDir: path.join(root, "user-data"), puc19 };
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
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
  });
  await page.bringToFront();
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      // setSize takes two numbers; passing one point object throws
      // "Insufficient number of arguments" inside the main process.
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
  expectedTabs = 1,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

interface Facts {
  readonly length: string;
  readonly revision: string;
  readonly history: string;
  readonly topology: string;
  readonly dirty: string;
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

async function openPcr(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: "PCR…", exact: true });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("pcr-dialog")).toBeVisible();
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

/** One compact readout so a failure prints the app's own words. */
function tidy(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

test("amplifies a primer pair with 5' tails and keeps the tails in the product", async () => {
  // G05 landed: annealing resolves the exact 3' footprint of each primer and
  // the non-annealing 5' tail is carried into the amplicon.
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    await openPcr(page);
    const dialog = page.getByTestId("pcr-dialog");
    await dialog.getByTestId("pcr-forward-primer").fill(TAILED_FORWARD);
    await dialog.getByTestId("pcr-reverse-primer").fill(M13_REVERSE);
    await dialog.getByTestId("pcr-run").click();
    await page.waitForTimeout(400);

    const errorCount = await dialog.getByTestId("pcr-error").count();
    const state = {
      errorCode:
        errorCount === 0 ? null : tidy(await dialog.getByTestId("pcr-error-code").innerText()),
      resultVisible: (await dialog.getByTestId("pcr-result").count()) === 1,
    };
    console.log("G05-tails", JSON.stringify(state));
    expect(state, "a 5' tail must be part of the amplicon, not a failed exact match").toEqual({
      errorCode: null,
      resultVisible: true,
    });

    await expect(dialog.getByTestId("pcr-product-length")).toHaveText("113 bp");
    await expect(dialog.getByTestId("pcr-product-sequence")).toHaveText(
      FIVE_PRIME_TAIL + PUC19_M13_PRODUCT,
    );
    const summary = tidy(await dialog.getByTestId("pcr-result-summary").innerText());
    // The annealed portion must be recorded, so the current "no binding
    // positions" wording has to go.
    expect(summary).not.toContain("reports no primer binding positions");
    await dialog.getByTestId("pcr-product-create").click();
    await expect(dialog.getByTestId("pcr-created")).toContainText("113 bp");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await openSequenceView(page);
    expect(await renderedSequence(page)).toBe(FIVE_PRIME_TAIL + PUC19_M13_PRODUCT);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("records template, primer and polymerase provenance in the product History", async () => {
  // G05 landed: the create channel seeds one History node from the product's
  // provenance, and the template keeps its own revision and History.
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    const templateBefore = await facts(page);
    await openPcr(page);
    const dialog = page.getByTestId("pcr-dialog");
    await dialog.getByTestId("pcr-forward-primer").fill(M13_FORWARD);
    await dialog.getByTestId("pcr-reverse-primer").fill(M13_REVERSE);
    await dialog.getByTestId("pcr-run").click();
    await expect(dialog.getByTestId("pcr-result")).toBeVisible();
    // The primer fields stay editable after a run. Change one before creating
    // the product: the History must name the inputs the run actually used.
    await dialog.getByTestId("pcr-forward-primer").fill("ACGTACGTACGTACGT");
    await dialog.getByTestId("pcr-product-create").click();
    await expect(dialog.getByTestId("pcr-created")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    const productBefore = await facts(page);
    await page.keyboard.press("Control+z");
    const productAfter = await facts(page);
    console.log("G05-provenance", JSON.stringify({ templateBefore, productBefore, productAfter }));
    // The product undo is isolated from the template even today.
    await page.getByTestId("document-tab").nth(0).click();
    expect(await facts(page), "undo in the product must not touch the template").toEqual(
      templateBefore,
    );
    await page.getByTestId("document-tab").nth(1).click();
    expect(productAfter.length).toBe(productBefore.length);

    // Desired: one provenance event beyond the initial history node.
    expect(productBefore.history, "the product must record the PCR run as one History entry").toBe(
      "2",
    );
    await page.getByRole("tab", { name: "History", exact: true }).click();
    const labels = await page.getByTestId("history-label").allInnerTexts();
    console.log("G05-provenance-labels", JSON.stringify(labels));
    const provenance = labels.find(
      (label) =>
        label.includes("SYNPUC19CV") &&
        label.includes(M13_FORWARD) &&
        label.includes(M13_REVERSE) &&
        /polymerase/iu.test(label),
    );
    expect(
      provenance ?? null,
      "one History entry must name the template, both primers and the polymerase",
    ).not.toBeNull();
    expect(
      labels.join(" "),
      "the History must name the primers the run used, not a later edit",
    ).not.toContain("ACGTACGTACGTACGT");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("offers a polymerase choice that changes the product ends and names an unsupported one", async () => {
  // G05 landed: the dialog offers the science's polymerase set (Taq's 3' A
  // overhang included) and an unsupported id is refused by name.
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    await openPcr(page);
    const dialog = page.getByTestId("pcr-dialog");
    const controls = await dialog
      .locator("input, select, button")
      .evaluateAll((elements) =>
        elements.map((element) =>
          [
            element.getAttribute("aria-label") ?? "",
            element.textContent ?? "",
            element.getAttribute("data-testid") ?? "",
          ].join(" "),
        ),
      );
    const polymeraseControls = controls.filter((label) => /polymerase/iu.test(label)).length;
    const limits = tidy(await dialog.getByTestId("pcr-unavailable").innerText());
    console.log(
      "G05-polymerase",
      JSON.stringify({ polymeraseControls, limits: limits.slice(0, 240) }),
    );
    expect(
      polymeraseControls,
      "the dialog must offer a polymerase choice with a 3' overhang",
    ).toBeGreaterThanOrEqual(1);

    // Choose Taq (3' A overhang), run the M13 pair and assert the summary
    // reports the end change, then request an unsupported polymerase and
    // assert it is refused by name.
    await dialog.getByTestId("pcr-polymerase").selectOption("taq");
    await dialog.getByTestId("pcr-forward-primer").fill(M13_FORWARD);
    await dialog.getByTestId("pcr-reverse-primer").fill(M13_REVERSE);
    await dialog.getByTestId("pcr-run").click();
    await expect(dialog.getByTestId("pcr-result-summary")).toContainText("3' overhang");
    await dialog.getByTestId("pcr-polymerase").selectOption("not-a-polymerase");
    await dialog.getByTestId("pcr-run").click();
    await expect(dialog.getByTestId("pcr-error-code")).toHaveText(
      "science.pcr.unsupported-polymerase",
    );
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("designs the primer pair from a target Tm instead of fixed dialog constants", async () => {
  // G05 landed: the dialog sends its target Tm to the science operation, which
  // recentres its window on it.
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    await page.getByRole("tab", { name: "Sequence", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await page
      .getByRole("menu", { name: "Edit menu" })
      .getByRole("menuitem", { name: "Select All" })
      .click();
    await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
    await page
      .getByRole("menu", { name: "Tools menu" })
      .getByRole("menuitem", { name: "Design PCR Primers…" })
      .click();
    const design = page.getByTestId("primer-design-dialog");
    await expect(design).toBeVisible();

    const controls = await design
      .locator("input, select, button")
      .evaluateAll((elements) =>
        elements.map((element) =>
          [
            element.getAttribute("aria-label") ?? "",
            element.textContent ?? "",
            element.getAttribute("data-testid") ?? "",
          ].join(" "),
        ),
      );
    const targetTmControls = controls.filter((label) =>
      /target.{0,20}(tm|melting)|(tm|melting).{0,20}target/iu.test(label),
    ).length;
    const limits = tidy(await design.getByTestId("primer-design-unavailable").innerText());
    console.log(
      "G05-designed-tm",
      JSON.stringify({ targetTmControls, limits: limits.slice(0, 240) }),
    );
    expect(
      targetTmControls,
      "Design PCR Primers must expose a target Tm control",
    ).toBeGreaterThanOrEqual(1);
    expect(limits, "custom primer parameters must not be reported as absent").not.toContain(
      "Custom primer parameters are absent",
    );

    // Set the target Tm, add the science's pair, then reopen the PCR dialog
    // on the same document; the unit and science tests cover the pair's
    // product identity.
    await design.getByTestId("primer-design-target-tm").fill("62");
    // The field starts at the 60 °C default. A 62 °C request must recentre
    // the science window, which moves the reverse primer's Tm into 60–64 °C;
    // the default pair's reverse Tm is 58.3 °C, so this fails if the dialog
    // ignores the field.
    await expect(design.getByTestId("primer-design-reverse-tm")).toHaveText(/^6[0-4]\.\d °C$/u);
    await design.getByTestId("primer-design-add").click();
    await page.keyboard.press("Escape");
    await openPcr(page);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test(
  "still refuses a mismatch primer by its existing named diagnostic",
  {
    annotation: {
      type: "guard",
      description:
        "red-g02-g05 G05 regression guard: a primer that does not anneal exactly is refused by science.pcr.reverse-primer-not-annealed",
    },
  },
  async () => {
    // GREEN today: this is the existing diagnostic the deeper implementation
    // must keep, not a reproduction of a defect.
    const workspace = createWorkspace();
    const { app, page } = await launch(workspace);
    try {
      await openFile(page, app, workspace.puc19);
      await openPcr(page);
      const dialog = page.getByTestId("pcr-dialog");
      await dialog.getByTestId("pcr-forward-primer").fill(M13_FORWARD);
      await dialog.getByTestId("pcr-reverse-primer").fill(MISMATCHED_REVERSE);
      await dialog.getByTestId("pcr-run").click();

      await expect(dialog.getByTestId("pcr-error-code")).toHaveText(
        "science.pcr.reverse-primer-not-annealed",
      );
      await expect(dialog.getByTestId("pcr-error")).toContainText(
        "no exact binding site on the template bottom strand",
      );
      await expect(dialog.getByTestId("pcr-result")).toHaveCount(0);
      await expect(dialog.getByTestId("pcr-product")).toHaveCount(0);
    } finally {
      await forceExit(app);
      rmSync(workspace.root, { recursive: true, force: true });
    }
  },
);
