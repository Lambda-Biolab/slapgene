/**
 * VF06L: reversed and wrapped PCR intermediate save/reopen acceptance.
 *
 * Drives the real Electron renderer through a circular source whose selected
 * region crosses its origin, first forward and then reverse-orientated. The
 * image is saved as its own `.sdna` document and read straight from the
 * container, proving the prepared residues, remapped annotation, physical
 * primer metadata and PCR History survive save, close and reopen.
 *
 * Every expected residue, span and tail is fixed arithmetic over the R6
 * fixture oracles; no production planner or mapper is imported.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  DIRECT_VECTOR_600,
  VECTOR_END_40,
  VECTOR_START_40,
  WRAPPED_CDS_SPAN,
  WRAPPED_REGION_50,
  WRAPPED_REGION_SPAN,
  fixtureConflicts,
  reverseComplement,
} from "../fixtures/gibson-r/oracles";
import {
  R6_VECTOR_NAME,
  R6_WRAP_SOURCE_NAME,
  writeR6Fixtures,
} from "../fixtures/gibson-r/workspace";
import {
  activateDocument,
  captureProduct,
  closeAndCleanup,
  createWorkspaceRoot,
  launchParityApp,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
  saveAs,
  spanText,
} from "./gibson-parity-e2e";

test.describe.configure({ timeout: 360_000 });

const PRODUCT_NAME = "VF06L_PCR_INTERMEDIATE_PRODUCT";
const PCR_NAME = `${R6_WRAP_SOURCE_NAME} PCR product`;
const WRAPPED_PRODUCT_LENGTH = DIRECT_VECTOR_600.length + WRAPPED_REGION_50.length;
const FEATURE_REGION_START = WRAPPED_CDS_SPAN.start - WRAPPED_REGION_SPAN.start;
const FEATURE_REGION_END = WRAPPED_CDS_SPAN.end - WRAPPED_REGION_SPAN.start;

interface StoredFeature {
  readonly id: string;
  readonly name: string;
  readonly strand: string;
  readonly location: {
    readonly segments: readonly { readonly start: number; readonly end: number }[];
  };
}

interface StoredPrimer {
  readonly id: string;
  readonly name: string;
  readonly sequence: string;
  readonly phosphorylated5Prime?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

interface StoredDocument {
  readonly name: string;
  readonly residues: string;
  readonly features: readonly StoredFeature[];
  readonly primers: readonly StoredPrimer[];
}

interface StoredEvent {
  readonly operation: {
    readonly label: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  };
}

interface StoredHistory {
  readonly events: readonly StoredEvent[];
}

interface ManifestEntry {
  readonly name: string;
  readonly documentPath: string;
  readonly historyPath: string | null;
}

interface StoredProject {
  readonly document: StoredDocument;
  readonly history: StoredHistory;
}

interface StoredGibson {
  readonly role: string;
  readonly tail: string;
  readonly siteExtension: string;
  readonly annealer: string;
  readonly overlapLength: number;
  readonly annealingTmCelsius?: number;
  readonly overlapTmCelsius?: number;
  readonly gcPercent: number;
}

function entryJson(entries: Record<string, Uint8Array>, name: string): unknown {
  const bytes = entries[name];
  if (bytes === undefined) throw new Error(`.sdna has no ${name} entry`);
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

/** Read one stored document and its History straight from the container. */
function readProject(target: string, name: string): StoredProject {
  const entries = unzipSync(new Uint8Array(readFileSync(target)));
  const manifest = entryJson(entries, "manifest.json") as {
    readonly documents: readonly ManifestEntry[];
  };
  const record = manifest.documents.find((entry) => entry.name === name);
  if (record === undefined) throw new Error(`.sdna has no document named ${name}`);
  return {
    document: entryJson(entries, record.documentPath) as StoredDocument,
    history:
      record.historyPath === null
        ? { events: [] }
        : (entryJson(entries, record.historyPath) as StoredHistory),
  };
}

function gibsonOf(primer: StoredPrimer): StoredGibson {
  const gibson = primer.metadata?.["gibson"];
  if (typeof gibson !== "object" || gibson === null) {
    throw new Error(`${primer.name} has no stored gibson metadata`);
  }
  return gibson as StoredGibson;
}

interface FlowExpectations {
  readonly reversed: boolean;
  readonly expectedAmplicon: string;
  readonly expectedFeatureSpan: { readonly start: number; readonly end: number };
  readonly leadingTail: string;
  readonly trailingTail: string;
  readonly expectedRoles: readonly ["forward" | "reverse", "forward" | "reverse"];
}

function expectationsFor(flow: "wrapped" | "reversed"): FlowExpectations {
  const reversed = flow === "reversed";
  const region = reversed ? reverseComplement(WRAPPED_REGION_50) : WRAPPED_REGION_50;
  return {
    reversed,
    expectedAmplicon: `${VECTOR_END_40}${region}${VECTOR_START_40}`,
    expectedFeatureSpan: reversed
      ? {
          start: VECTOR_END_40.length + WRAPPED_REGION_50.length - FEATURE_REGION_END,
          end: VECTOR_END_40.length + WRAPPED_REGION_50.length - FEATURE_REGION_START,
        }
      : {
          start: VECTOR_END_40.length + FEATURE_REGION_START,
          end: VECTOR_END_40.length + FEATURE_REGION_END,
        },
    leadingTail: VECTOR_END_40,
    trailingTail: reverseComplement(VECTOR_START_40),
    expectedRoles: reversed ? ["reverse", "forward"] : ["forward", "reverse"],
  };
}

function expectStoredIntermediate(stored: StoredProject, expected: FlowExpectations): void {
  expect(stored.document.residues).toBe(expected.expectedAmplicon);
  expect(stored.document.features).toHaveLength(1);
  expect(stored.document.features[0]).toMatchObject({
    name: "R6_WRAP_CDS",
    strand: expected.reversed ? "reverse" : "forward",
    location: { kind: "single", segments: [expected.expectedFeatureSpan] },
  });
  expect(stored.document.primers).toHaveLength(2);
  for (const [index, primer] of stored.document.primers.entries()) {
    const gibson = gibsonOf(primer);
    expect(gibson.role).toBe(expected.expectedRoles[index]);
    expect(gibson.tail).toBe(index === 0 ? expected.leadingTail : expected.trailingTail);
    expect(gibson.overlapLength).toBe(40);
    expect(gibson.siteExtension).toBe("");
    expect(primer.sequence.startsWith(gibson.tail)).toBe(true);
    expect(primer.sequence.endsWith(gibson.annealer)).toBe(true);
    expect(primer.sequence.slice(gibson.tail.length, -gibson.annealer.length)).toBe("");
    expect(typeof gibson.annealingTmCelsius).toBe("number");
    expect(typeof gibson.overlapTmCelsius).toBe("number");
    expect(typeof gibson.gcPercent).toBe("number");
    expect(primer.phosphorylated5Prime).toBe(false);
  }
  expect(stored.history.events).toHaveLength(1);
  const event = stored.history.events[0];
  expect(event?.operation.label).toContain("PCR amplification");
  expect(event?.operation.label).toContain(R6_WRAP_SOURCE_NAME);
  expect(event?.operation.label).toContain(`${String(expected.expectedAmplicon.length)} bp`);
  expect(event?.operation.parameters["operation"]).toBe("pcr-amplification");
}

/** Open the circular origin-spanning source and design the PCR row. */
async function designWrappedPcrJourney(
  page: Page,
  app: Parameters<typeof openThroughSeam>[1],
  fixture: ReturnType<typeof writeR6Fixtures>,
  reversed: boolean,
): Promise<{ readonly dialog: Locator; readonly productName: string }> {
  await openThroughSeam(page, app, fixture.vector, 1);
  await openThroughSeam(page, app, fixture.wrapSource, 2);
  await activateDocument(page, R6_VECTOR_NAME);

  const dialog = await openGibsonAssembly(page);
  await dialog.getByTestId("assembly-tab-fragments").click();
  const value = await optionValueFor(dialog, "assembly-row-source-0", R6_WRAP_SOURCE_NAME);
  await dialog.getByTestId("assembly-row-source-0").selectOption(value);
  // UI spans are 1-based inclusive; 291..40 crosses the circular origin.
  await dialog.getByTestId("assembly-row-range-0-from").fill("291");
  await dialog.getByTestId("assembly-row-range-0-to").fill("40");
  await dialog.getByTestId("assembly-row-range-0-apply").click();
  await expect(dialog.getByTestId("assembly-row-range-0-applied")).toHaveText(
    "Applied 291–40 (wraps origin)",
  );
  await dialog.getByTestId("assembly-row-template-0").check();
  if (reversed) {
    const reverse = dialog
      .getByTestId("assembly-row-orientation-0")
      .getByRole("radio", { name: /Reverse complement/ });
    await reverse.click();
    await expect(reverse).toBeChecked();
  }

  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-gibson-choose-primers").click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await primerDialog.getByTestId("assembly-primer-target-tm").fill("50");
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);
  return { dialog, productName: PRODUCT_NAME };
}

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

for (const flow of ["wrapped", "reversed"] as const) {
  test(`${flow}: saves the wrapped PCR intermediate with physical metadata, annotations and History across reopen`, async () => {
    const expected = expectationsFor(flow);
    const root = createWorkspaceRoot();
    const fixtures = writeR6Fixtures(root);
    const { app, page } = await launchParityApp(root);
    try {
      const { dialog } = await designWrappedPcrJourney(page, app, fixtures, expected.reversed);

      // ---------------------------------------------- Create the PCR document
      await dialog.getByTestId("assembly-tab-product").click();
      await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
      await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
        `${String(WRAPPED_PRODUCT_LENGTH)} bp`,
      );
      const savePcr = dialog.getByTestId("assembly-save-pcr-documents");
      await expect(savePcr).toBeEnabled();
      await savePcr.check();
      await expect(savePcr).toBeChecked();
      await dialog.getByTestId("assembly-product-name").fill(PRODUCT_NAME);
      await dialog.getByTestId("assembly-product-create").click();

      await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
      await expect(page.getByTestId("status-message")).toContainText("two History nodes");
      await expect(dialog).toHaveCount(0);
      // Two sources, the prepared PCR intermediate and the assembled product.
      await expect(page.getByTestId("document-tab")).toHaveCount(4);
      await expect(page.getByTestId("document-tab").filter({ hasText: PCR_NAME })).toHaveCount(1);

      const { expectedAmplicon, expectedFeatureSpan } = expected;

      // ------------------------------------------- The intermediate document
      await activateDocument(page, PCR_NAME);
      const before = await captureProduct(page);
      expect(before.residues).toBe(expectedAmplicon);
      expect(before.facts.length).toBe(`${String(expectedAmplicon.length)} bp`);
      expect(before.facts.topology).toBe("linear");
      expect(before.facts.features).toBe("1");
      expect(before.facts.primers).toBe("2");
      expect(before.facts.history).toBe("1");
      expect(before.features).toEqual([
        {
          name: "R6_WRAP_CDS",
          location: spanText(expectedFeatureSpan),
        },
      ]);
      expect(before.primers.map((entry) => entry.strand)).toEqual([
        "forward strand",
        "reverse strand",
      ]);
      expect(before.history[0]).toContain("PCR amplification");
      expect(before.history[0]).toContain(R6_WRAP_SOURCE_NAME);
      expect(before.history[0]).toContain(`${String(expectedAmplicon.length)} bp`);

      // ------------------------------- Save the PCR document and read storage
      const saved = path.join(root, `${flow}-pcr-intermediate.sdna`);
      await saveAs(page, app, saved);
      expect(existsSync(saved)).toBe(true);
      const storedBefore = readProject(saved, PCR_NAME);
      expectStoredIntermediate(storedBefore, expected);

      // ------------------------------------------------ Close and reopen it
      await page.getByRole("button", { name: `Close ${PCR_NAME}` }).click();
      await expect(page.getByTestId("document-tab")).toHaveCount(3);
      await openThroughSeam(page, app, saved, 4);
      await activateDocument(page, PCR_NAME);
      const after = await captureProduct(page);
      expect(after).toEqual(before);

      const savedAgain = path.join(root, `${flow}-pcr-intermediate-reopen.sdna`);
      await saveAs(page, app, savedAgain);
      const storedAfter = readProject(savedAgain, PCR_NAME);
      expect(storedAfter.document.residues).toBe(storedBefore.document.residues);
      expect(storedAfter.document.features).toEqual(storedBefore.document.features);
      expect(storedAfter.document.primers).toEqual(storedBefore.document.primers);
      expect(storedAfter.history.events).toEqual(storedBefore.history.events);
    } finally {
      await closeAndCleanup({ app, page, root });
    }
  });
}
