/**
 * GP14 acceptance: one mixed direct + PCR Gibson circle, saved and reopened.
 *
 * The unit fixture in `test/unit/gibson-gp6-creation.test.ts` covers the math;
 * the PCR-only and direct-only E2Es cover each preparation on its own. This
 * spec drives the real Electron renderer through a three-part run where a
 * direct row and a PCR-template row share the product, then saves the product
 * as `.sdna`, closes it and reopens it.
 *
 * Every expected residue, feature span and tail comes from `mixedScenario()`
 * in `test/fixtures/gibson-parity/experiment.ts`, which is plain string
 * slicing and concatenation. No production planner or annotation remapper is
 * imported. The designed annealer lengths are the one thing read from the
 * wizard, as allowed by the acceptance contract; they only locate the primer
 * binding rows, never the product or its features.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  MIXED_DIRECT_NAME,
  MIXED_DMID,
  MIXED_HB,
  MIXED_PCR_NAME,
  MIXED_VECTOR_NAME,
  mixedFixtureConflicts,
  mixedScenario,
} from "../fixtures/gibson-parity/experiment";
import { writeParityFixtures } from "../fixtures/gibson-parity/workspace";
import {
  activateDocument,
  captureProduct,
  closeAndCleanup,
  createWorkspaceRoot,
  launchParityApp,
  openThroughSeam,
  optionValueFor,
  saveAs,
  spanText,
} from "./gibson-parity-e2e";

test.describe.configure({ timeout: 360_000 });

const PRODUCT_NAME = "MIXED_CIRCLE";

interface StoredFeature {
  readonly id: string;
  readonly name: string;
  readonly location: {
    readonly segments: readonly { readonly start: number; readonly end: number }[];
  };
}

interface StoredPrimer {
  readonly id: string;
  readonly name: string;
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

function entryBytes(entries: Record<string, Uint8Array>, name: string): Uint8Array {
  const bytes = entries[name];
  if (bytes === undefined) throw new Error(`.sdna has no ${name} entry`);
  return bytes;
}

function entryJson(entries: Record<string, Uint8Array>, name: string): unknown {
  return JSON.parse(new TextDecoder().decode(entryBytes(entries, name))) as unknown;
}

/** Read the product's stored document and History straight from the container. */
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

/** The occurrence key a remapped feature id was scoped under. */
function occurrenceOf(featureId: string): string {
  const parts = featureId.split(":");
  if (parts.length < 4) throw new Error(`not an occurrence-scoped feature id: ${featureId}`);
  return parts[2] ?? "";
}

/** The multi entry keeps the active vector and seeds two ordered fragment rows. */
async function openMixedAssembly(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const actions = page.getByRole("menu", { name: "Actions menu" });
  const gibson = actions.getByRole("menuitem", { name: "Gibson Assembly®", exact: true });
  await expect(gibson).toHaveAttribute("data-availability", "available");
  await gibson.click();
  const entry = page
    .getByRole("menu", { name: "Gibson Assembly®" })
    .getByRole("menuitem", { name: "Insert Multiple Fragments…", exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Only the active row mounts its source picker and primer editor. */
async function activateRow(dialog: Locator, index: number): Promise<void> {
  const control = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
  await expect(control).toBeVisible();
  if ((await control.getAttribute("aria-pressed")) !== "true") await control.click();
  await expect(control).toHaveAttribute("aria-pressed", "true");
}

test.beforeAll(() => {
  expect(mixedFixtureConflicts()).toEqual([]);
});

test("creates a mixed direct + PCR circle and preserves every annotation across .sdna reopen", async () => {
  const fixtureOracle = mixedScenario();
  const root = createWorkspaceRoot();
  const fixture = writeParityFixtures(root);
  const { app, page } = await launchParityApp(root);
  try {
    await openThroughSeam(page, app, fixture.mixedVector, 1);
    await openThroughSeam(page, app, fixture.mixedDirect, 2);
    await openThroughSeam(page, app, fixture.mixedPcr, 3);
    await activateDocument(page, MIXED_VECTOR_NAME);

    const dialog = await openMixedAssembly(page);

    // The gate is an already-prepared linear document, so the wizard uses it
    // whole in its default direct mode: no cut, no vector PCR, no rotation.

    // ----------------------------------------------- Direct D, then template P
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-fragments-count")).toContainText("2 fragments");
    await activateRow(dialog, 0);
    const directValue = await optionValueFor(dialog, "assembly-row-source-0", MIXED_DIRECT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(directValue);
    await expect(dialog.getByTestId("assembly-row-direct-0")).toBeChecked();
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("whole");

    await activateRow(dialog, 1);
    const pcrValue = await optionValueFor(dialog, "assembly-row-source-1", MIXED_PCR_NAME);
    await dialog.getByTestId("assembly-row-source-1").selectOption(pcrValue);
    await dialog.getByTestId("assembly-row-template-1").check();
    await expect(dialog.getByTestId("assembly-row-region-1")).toHaveValue("whole");

    // ------------------------------------- Ask for the 25-base terminal overlaps
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    await primerDialog.getByTestId("assembly-primer-target-tm").fill("60");
    // The tm-mode search runs over 15..25 bases; a high overlap target selects
    // the longest exact arm, which is the fixture's whole 25-base HB / HC.
    await primerDialog.getByTestId("assembly-primer-overlap-tm-target").fill("80");
    await primerDialog.getByTestId("assembly-primer-overlap-tm").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    // A prepared linear gate needs no vector preparation, so design succeeds.
    await expect(primerDialog).toHaveCount(0);

    // The tails are the requested terminal overlaps; only the annealer lengths
    // are read from the wizard, and they locate the product's primer rows.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await activateRow(dialog, 1);
    const forwardSequence = await dialog.getByTestId("assembly-primer-sequence-0").inputValue();
    const reverseSequence = await dialog.getByTestId("assembly-primer-sequence-1").inputValue();
    expect(forwardSequence.startsWith(MIXED_HB), "forward tail must be HB").toBe(true);
    expect(
      reverseSequence.slice(0, fixtureOracle.reverseTail.length),
      "reverse tail must be reverseComplement(HC)",
    ).toBe(fixtureOracle.reverseTail);
    const forwardBinding = forwardSequence.slice(MIXED_HB.length);
    const reverseBinding = reverseSequence.slice(MIXED_HB.length);
    expect(forwardBinding.length, "the forward annealer is non-empty").toBeGreaterThan(0);
    expect(reverseBinding.length, "the reverse annealer is non-empty").toBeGreaterThan(0);

    // --------------------------------------------- Inspect and create the circle
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${String(fixtureOracle.product.length)} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toContainText(
      MIXED_VECTOR_NAME,
    );
    await expect(dialog.getByTestId("assembly-product-composition-0")).toContainText(
      MIXED_DIRECT_NAME,
    );
    await expect(dialog.getByTestId("assembly-product-composition-0")).toContainText(
      MIXED_PCR_NAME,
    );
    // Three parts in a circle: two internal junctions and the closing one.
    await expect(dialog.getByTestId("assembly-junctions")).toHaveAttribute(
      "data-junction-count",
      "3",
    );
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await dialog.getByTestId("assembly-product-name").fill(PRODUCT_NAME);
    await dialog.getByTestId("assembly-product-create").click();

    await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(4);

    // ------------------------------------------------- The created product in UI
    const created = await captureProduct(page);
    expect(created.residues).toBe(fixtureOracle.product);
    expect(created.facts.length).toBe(`${String(fixtureOracle.product.length)} bp`);
    expect(created.facts.topology).toBe("circular");
    expect(created.facts.features).toBe("3");
    // Only the PCR row designed primers; the direct row contributes none.
    expect(created.facts.primers).toBe("2");
    expect(created.facts.history).toBe("2");
    expect(created.features).toEqual(
      fixtureOracle.featureSpans.map((span) => ({
        name: span.name,
        location: spanText({ start: span.start, end: span.end }),
      })),
    );
    const pcrStart = fixtureOracle.vector.length + MIXED_DMID.length + MIXED_HB.length;
    expect(created.primers[0]?.binding).toContain(
      spanText({ start: pcrStart, end: pcrStart + forwardBinding.length }),
    );
    expect(created.primers[0]?.strand).toBe("forward strand");
    expect(created.primers[1]?.binding).toContain(
      spanText({
        start: fixtureOracle.product.length - reverseBinding.length,
        end: fixtureOracle.product.length,
      }),
    );
    expect(created.primers[1]?.strand).toBe("reverse strand");
    expect(created.history).toHaveLength(2);
    expect(created.history.some((label) => label.includes("PCR amplification"))).toBe(true);
    expect(created.history.some((label) => label.includes("GIBSON ASSEMBLY"))).toBe(true);

    // ------------------------------------------------- Save, close and reopen
    const saved = path.join(root, "mixed-direct-pcr.sdna");
    await saveAs(page, app, saved);
    expect(existsSync(saved)).toBe(true);
    const before = readProject(saved, PRODUCT_NAME);
    expect(before.document.residues).toBe(fixtureOracle.product);
    expect(before.document.features).toHaveLength(3);
    const beforeIds = before.document.features.map((feature) => feature.id);
    expect(new Set(beforeIds).size).toBe(3);
    const occurrences = beforeIds.map(occurrenceOf);
    expect(new Set(occurrences).size).toBe(3);
    expect(occurrences).toContain("vector");
    const pcrOccurrence = before.document.primers[0]?.metadata?.["occurrenceId"];
    expect(typeof pcrOccurrence).toBe("string");
    expect(occurrences).toContain(pcrOccurrence);
    expect(before.document.primers).toHaveLength(2);
    expect(before.history.events).toHaveLength(2);
    const assembly = before.history.events.find((event) =>
      event.operation.label.includes("GIBSON ASSEMBLY"),
    );
    expect(assembly).toBeDefined();
    const identities = assembly?.operation.parameters["featureIdentities"];
    expect(Array.isArray(identities)).toBe(true);
    const recorded = (identities ?? []) as readonly { readonly occurrenceId: string }[];
    expect(recorded).toHaveLength(3);
    expect(new Set(recorded.map((entry) => entry.occurrenceId)).size).toBe(3);

    await page.getByRole("button", { name: `Close ${PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    await openThroughSeam(page, app, saved, 4);
    await activateDocument(page, PRODUCT_NAME);
    const reopened = await captureProduct(page);
    expect(reopened).toEqual(created);

    // A second save proves the occurrence ids in memory survived the reopen;
    // reading only the first file would say nothing about the reopened document.
    const savedAgain = path.join(root, "mixed-direct-pcr-reopen.sdna");
    await saveAs(page, app, savedAgain);
    const after = readProject(savedAgain, PRODUCT_NAME);
    expect(after.document.residues).toBe(before.document.residues);
    expect(after.document.features.map((feature) => feature.id)).toEqual(beforeIds);
    expect(after.document.primers).toEqual(before.document.primers);
    expect(after.history.events.map((event) => event.operation.label)).toEqual(
      before.history.events.map((event) => event.operation.label),
    );
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
