import {
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  type MoleculeDocument,
  type ProvenanceRecord,
  type ScienceEngine,
} from "@slapgene/core";
import { createSlapGeneScienceEngine, type EnzymeDefinition } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import { createdDocumentHistory } from "../../src/main/created-history";
import {
  DEFAULT_ENZYME_SELECTION,
  DEFAULT_ENZYME_SET_NAME,
  DEFAULT_ENZYME_SORT,
  ENZYME_CATALOG,
  ENZYME_CATALOG_SIZE,
  ENZYME_POPUP_ACTIONS,
  ENZYME_SET_LIMITS,
  EXCLUDED_ENZYMES,
  allEnzymeNames,
  applyEnzymeSet,
  buildDigestFragmentRows,
  buildEnzymeFragmentBar,
  buildEnzymeSiteRows,
  buildEnzymeTooltipFacts,
  buildFragmentProduct,
  buildNoncutterRows,
  builtInEnzymeSets,
  clearAllHighlights,
  clearHighlightedSites,
  computeDigest,
  computeEnzymeSites,
  doubleCutterMessage,
  doubleCutterRefusal,
  ensureHighlightDocument,
  filterEnzymeChoices,
  findExcludedEnzyme,
  fragmentDocumentName,
  highlightSiteRows,
  highlightedSiteIds,
  nextEnzymeSort,
  normaliseEnzymeSelection,
  orderEnzymeRows,
  saveEnzymeSet,
  selectedEnzymeCount,
  selectedEnzymeDefinitions,
  toggleEnzymeSelection,
  toggleHiddenEnzyme,
  unrecognisedEnzymeNames,
  enzymePopupSort,
  EMPTY_ENZYME_HIGHLIGHTS,
  type EnzymeOverviewRow,
  type EnzymeSetEntry,
} from "../../src/renderer/src/enzyme-model";
import { assertDefined, assertOk } from "./helpers/assertions";

const ENGINE = createSlapGeneScienceEngine();

/**
 * A 2686 bp circular molecule shaped like pUC19's EcoRI/BamHI region: EcoRI
 * cuts at 396 and BamHI at 417, so the fragments are 21 and 2665 bp and the
 * second one spans the origin.
 */
const TWO_SITE_RESIDUES = "A".repeat(395) + "GAATTC" + "A".repeat(15) + "GGATCC" + "A".repeat(2264);

function dnaDocument(
  residues: string,
  topology: "linear" | "circular" = "circular",
  methylation: MoleculeDocument["methylation"] = { dam: false, dcm: false, ecoki: false },
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-enzymes",
    revision: 0,
    name: "pTEST",
    molecule: "dna",
    topology,
    strandedness: "double",
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation,
    metadata: {},
    provenance: [],
  };
}

function enzyme(name: string): EnzymeDefinition {
  const found = ENZYME_CATALOG.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`catalog enzyme ${name} missing`);
  return found;
}

/** The digest provenance record a fragment proposal must carry. */
function fragmentProvenance(product: ReturnType<typeof buildFragmentProduct>): ProvenanceRecord {
  assertOk(product);
  return assertDefined(product.payload.provenance?.[0], "fragment provenance record");
}

describe("enzyme catalog selection", () => {
  it("filters the full catalog by name or recognition sequence, case-insensitively", () => {
    const eco = filterEnzymeChoices("eco").map((entry) => entry.name);
    expect(eco).toHaveLength(25);
    expect(eco).toEqual(expect.arrayContaining(["EcoRI", "EcoRV", "EcoRII", "EcoT14I"]));
    const gatc = filterEnzymeChoices("gatc").map((entry) => entry.name);
    expect(gatc).toHaveLength(29);
    expect(gatc).toEqual(expect.arrayContaining(["BamHI", "MboI", "Sau3AI"]));
    expect(filterEnzymeChoices("  GAATTC  ").map((entry) => entry.name)).toEqual(["EcoRI"]);
    expect(filterEnzymeChoices("")).toHaveLength(ENZYME_CATALOG_SIZE);
    expect(filterEnzymeChoices("nothing-here")).toEqual([]);
  });

  it("toggles and normalises selection to catalog order", () => {
    let selected: readonly string[] = [];
    selected = toggleEnzymeSelection(selected, "BamHI");
    selected = toggleEnzymeSelection(selected, "EcoRI");
    expect(selected).toEqual(["EcoRI", "BamHI"]);
    expect(selectedEnzymeCount(selected)).toBe(2);
    selected = toggleEnzymeSelection(selected, "EcoRI");
    expect(selected).toEqual(["BamHI"]);
    expect(normaliseEnzymeSelection(["unknown", "BamHI", "EcoRI"])).toEqual(["EcoRI", "BamHI"]);
    expect(selectedEnzymeDefinitions(["BamHI"]).map((entry) => entry.name)).toEqual(["BamHI"]);
    expect(allEnzymeNames()).toHaveLength(ENZYME_CATALOG_SIZE);
  });

  it("keeps the full 612-record catalog as the selector and digest source", () => {
    expect(ENZYME_CATALOG_SIZE).toBe(612);
    expect(ENZYME_CATALOG.map((entry) => entry.name)).toEqual(allEnzymeNames());
    expect(new Set(ENZYME_CATALOG.map((entry) => entry.name)).size).toBe(612);
  });

  it("starts a session from the default set's 14 six-base cutters, all digestible", () => {
    expect(DEFAULT_ENZYME_SELECTION.length).toBe(14);
    for (const name of DEFAULT_ENZYME_SELECTION) {
      const enzyme = ENZYME_CATALOG.find((entry) => entry.name === name);
      expect(enzyme, `${name} is in the full catalog`).toBeDefined();
      expect((enzyme?.site.length ?? 0) >= 6, `${name} site is six bases or longer`).toBe(true);
    }
    // The two short curated cutters stay one picker click away, never the default.
    expect(DEFAULT_ENZYME_SELECTION).not.toContain("MboI");
    expect(DEFAULT_ENZYME_SELECTION).not.toContain("EcoRII");
    expect(normaliseEnzymeSelection(DEFAULT_ENZYME_SELECTION)).toEqual(DEFAULT_ENZYME_SELECTION);
    const builtIn = builtInEnzymeSets();
    expect(builtIn).toHaveLength(1);
    expect(builtIn[0]?.name).toBe(DEFAULT_ENZYME_SET_NAME);
    expect(builtIn[0]?.enzymes).toEqual(DEFAULT_ENZYME_SELECTION);
  });
});

describe("named enzyme sets", () => {
  it("saves, normalises and replaces a same-name set", () => {
    const first = saveEnzymeSet([], "  Mine  ", ["BamHI", "EcoRI", "EcoRI"]);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.sets).toEqual([{ name: "Mine", enzymes: ["EcoRI", "BamHI"] }]);

    const replaced = saveEnzymeSet(first.sets, "mine", ["HindIII"]);
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.sets).toEqual([{ name: "mine", enzymes: ["HindIII"] }]);
  });

  it("leaves other saved sets untouched when saving, including an excluded name", () => {
    const existing: readonly EnzymeSetEntry[] = [
      { name: "Bad cutter", enzymes: ["AloI"] },
      { name: "Stale", enzymes: ["NopeI", "EcoRI"] },
    ];
    const saved = saveEnzymeSet(existing, "Mine", ["BamHI"]);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.sets).toContainEqual({ name: "Bad cutter", enzymes: ["AloI"] });
    expect(saved.sets).toContainEqual({ name: "Stale", enzymes: ["NopeI", "EcoRI"] });
  });

  it("refuses an empty name, an empty selection and more than the set limit", () => {
    expect(saveEnzymeSet([], "  ", ["EcoRI"])).toMatchObject({
      ok: false,
      code: "enzyme-set.empty-name",
    });
    expect(saveEnzymeSet([], "Mine", [])).toMatchObject({
      ok: false,
      code: "enzyme-set.empty-selection",
    });
    expect(
      saveEnzymeSet([], "x".repeat(ENZYME_SET_LIMITS.maxNameLength + 1), ["EcoRI"]),
    ).toMatchObject({
      ok: false,
      code: "enzyme-set.name-too-long",
    });
    const full: EnzymeSetEntry[] = Array.from(
      { length: ENZYME_SET_LIMITS.maxSets },
      (_unused, index) => ({ name: `Set ${String(index)}`, enzymes: ["EcoRI"] }),
    );
    expect(saveEnzymeSet(full, "One more", ["EcoRI"])).toMatchObject({
      ok: false,
      code: "enzyme-set.limit",
    });
  });

  it("applies a stored set or refuses a double cutter and an unknown name by name", () => {
    const defaultSet = builtInEnzymeSets()[0];
    expect(defaultSet).toBeDefined();
    if (defaultSet === undefined) return;
    expect(applyEnzymeSet(defaultSet)).toEqual({
      ok: true,
      enzymes: DEFAULT_ENZYME_SELECTION,
    });

    const double = applyEnzymeSet({ name: "Bad", enzymes: ["AloI"] });
    expect(double.ok).toBe(false);
    if (double.ok) return;
    expect(double.code).toBe("enzyme.double-cutter");
    expect(double.message).toContain("AloI cuts twice");

    const unknown = applyEnzymeSet({ name: "Stale", enzymes: ["EcoRI", "NopeI"] });
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.code).toBe("enzyme-set.unknown-enzyme");
    expect(unknown.message).toContain("NopeI");
  });

  it("lists the 11 excluded double cutters and finds one typed by name", () => {
    expect(EXCLUDED_ENZYMES).toHaveLength(11);
    expect(findExcludedEnzyme("aloi")?.name).toBe("AloI");
    expect(findExcludedEnzyme("EcoRI")).toBeNull();
    expect(doubleCutterMessage("AloI")).toBe(
      "AloI cuts twice at two recognition-adjacent positions (cut twice, not yet implemented sorry.); a single {cutFwd, cutRev} pair cannot represent it",
    );
    expect(filterEnzymeChoices("AloI")).toEqual([]);
    expect(doubleCutterRefusal(["EcoRI", "BcgI"])?.code).toBe("enzyme.double-cutter");
    expect(unrecognisedEnzymeNames(["EcoRI", "NopeI", "AloI"])).toEqual(["NopeI"]);
  });
});

describe("site row mapping", () => {
  it("shows the science cut as a 1-based position with catalog details", async () => {
    const outcome = await computeEnzymeSites(ENGINE, dnaDocument(TWO_SITE_RESIDUES), [
      enzyme("EcoRI"),
      enzyme("BamHI"),
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.siteCount).toBe(2);
    expect(outcome.blockedSiteCount).toBe(0);
    expect(outcome.siteCounts).toEqual({ EcoRI: 1, BamHI: 1 });
    expect(
      outcome.rows.map((row) => [row.enzyme, row.cutPosition, row.recognitionSequence]),
    ).toEqual([
      ["EcoRI", 397, "GAATTC"],
      ["BamHI", 418, "GGATCC"],
    ]);
    expect(outcome.rows.map((row) => row.strandLabel)).toEqual(["top", "top"]);
    expect(outcome.rows.map((row) => row.overhang)).toEqual(["5'", "5'"]);
  });

  it("maps a reverse-strand site without recomputing its cut", () => {
    const testI: EnzymeDefinition = {
      name: "TestI",
      site: "AAGAC",
      cutFwd: 1,
      cutRev: 4,
      overhang: "5'",
    };
    const rows = buildEnzymeSiteRows(
      [{ enzyme: "TestI", position: 10, strand: -1, cut: 11 }],
      [testI],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.cutPosition).toBe(12);
    expect(rows[0]?.strandLabel).toBe("bottom");
    expect(rows[0]?.recognitionSequence).toBe("AAGAC");
  });

  it("passes the document's methylation flags to enzyme-site-search", async () => {
    const base = createSlapGeneScienceEngine();
    const seen: unknown[] = [];
    const engine: ScienceEngine = {
      id: base.id,
      version: base.version,
      capabilities: () => base.capabilities(),
      run: async (request) => {
        if (request.operation === "enzyme-site-search") {
          seen.push((request.parameters as { methylationSources?: unknown }).methylationSources);
        }
        return base.run(request);
      },
    };
    const document = dnaDocument(TWO_SITE_RESIDUES, "circular", {
      dam: true,
      dcm: true,
      ecoki: false,
    });
    await computeEnzymeSites(engine, document, [enzyme("EcoRI")]);
    expect(seen).toEqual([["dam", "dcm"]]);
  });

  it("marks a Dam-blocked MboI site instead of dropping it", async () => {
    const document = dnaDocument("AAGATCAAAA", "linear", {
      dam: true,
      dcm: false,
      ecoki: false,
    });
    const outcome = await computeEnzymeSites(ENGINE, document, [enzyme("MboI")]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.siteCount).toBe(1);
    expect(outcome.blockedSiteCount).toBe(1);
    expect(outcome.rows[0]?.blocked).toBe(true);
    expect(outcome.blockedCuts.length).toBeGreaterThan(0);
  });

  it("surfaces the science refusal for a non-palindromic enzyme under methylation", async () => {
    const testI: EnzymeDefinition = {
      name: "TestI",
      site: "AAGAC",
      cutFwd: 1,
      cutRev: 4,
      overhang: "5'",
    };
    const document = dnaDocument("AAGACAAAAA", "linear", {
      dam: true,
      dcm: false,
      ecoki: false,
    });
    const outcome = await computeEnzymeSites(ENGINE, document, [testI]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.enzyme-search.unsupported-methylation-enzyme");
  });
});

describe("digest fragment mapping", () => {
  it("maps linear fragments with science boundaries and blunt document ends", async () => {
    const document = dnaDocument(TWO_SITE_RESIDUES, "linear");
    const outcome = await computeDigest(ENGINE, document, [enzyme("EcoRI"), enzyme("BamHI")]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.topology).toBe("linear");
    expect(outcome.rows.map((row) => [row.startPosition, row.endPosition, row.length])).toEqual([
      [1, 396, 396],
      [397, 417, 21],
      [418, 2686, 2269],
    ]);
    expect(outcome.rows.map((row) => row.wrapped)).toEqual([false, false, false]);
    expect(outcome.rows[0]?.leftEndLabel).toBe("blunt");
    expect(outcome.rows[1]?.leftEndLabel).toBe("5' AATT");
    expect(outcome.rows[1]?.rightEndLabel).toBe("5' GATC");
    expect(outcome.rows[2]?.rightEndLabel).toBe("blunt");
  });

  it("maps the circular origin-spanning fragment with its displayed range", async () => {
    const document = dnaDocument(TWO_SITE_RESIDUES, "circular");
    const outcome = await computeDigest(ENGINE, document, [enzyme("EcoRI"), enzyme("BamHI")]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.topology).toBe("circular");
    expect(outcome.rows).toHaveLength(2);
    expect(outcome.rows.map((row) => row.length)).toEqual([21, 2665]);
    const wrap = outcome.rows[1];
    expect(wrap?.wrapped).toBe(true);
    expect(wrap?.startPosition).toBe(418);
    expect(wrap?.endPosition).toBe(396);
    expect(wrap?.rangeLabel).toBe("418–396 (wraps origin)");
    expect(wrap?.leftEndLabel).toBe("5' GATC");
    expect(wrap?.rightEndLabel).toBe("5' AATT");
    expect(outcome.rows.reduce((sum, row) => sum + row.length, 0)).toBe(document.residues.length);
  });

  it("renders a Type IIS cut before and past the origin from length and residues", async () => {
    // Two BsaI sites on a 40 bp circle: the first cut is raw 41 (one turn past
    // the origin) and the second is raw 9, so the science returns 8 bp
    // (41 -> 9) and 32 bp (9 -> 41) fragments. Display positions must be folded
    // into the molecule and derived from `length`, never from `end <= size`.
    const residues = "AA" + "GGTCTC" + "A".repeat(26) + "GGTCTC";
    expect(residues).toHaveLength(40);
    const document = dnaDocument(residues, "circular");
    const outcome = await computeDigest(ENGINE, document, [enzyme("BsaI")]);
    assertOk(outcome);
    expect(outcome.rows.map((row) => [row.start, row.end, row.length])).toEqual([
      [41, 9, 8],
      [9, 41, 32],
    ]);
    const beforeOrigin = assertDefined(outcome.rows[0], "fragment before the origin");
    const pastOrigin = assertDefined(outcome.rows[1], "fragment past the origin");
    expect(beforeOrigin.startPosition).toBe(2);
    expect(beforeOrigin.endPosition).toBe(9);
    expect(beforeOrigin.wrapped).toBe(false);
    expect(beforeOrigin.rangeLabel).toBe("2–9");
    expect(beforeOrigin.residues).toBe("AGGTCTCA");
    expect(pastOrigin.startPosition).toBe(10);
    expect(pastOrigin.endPosition).toBe(1);
    expect(pastOrigin.wrapped).toBe(true);
    expect(pastOrigin.rangeLabel).toBe("10–1 (wraps origin)");
    expect(pastOrigin.residues).toBe("AAAAAAAAAAAAAAAAAAAAAAAAAGGTCTCA");
    expect(pastOrigin.residues).toHaveLength(pastOrigin.length);
    expect(outcome.rows.every((row) => row.startPosition <= 40 && row.endPosition <= 40)).toBe(
      true,
    );
    expect(outcome.rows.reduce((sum, row) => sum + row.length, 0)).toBe(40);

    // The creation History request keeps the science's raw cuts; display
    // folding changes only the label span, never the recorded provenance.
    const beforeProduct = buildFragmentProduct(document, beforeOrigin, ["BsaI"]);
    assertOk(beforeProduct);
    expect(beforeProduct.payload.provenance?.[0]?.detail["history"]).toEqual({
      label: "Digest BsaI fragment 1 (2–9)",
      parameters: {
        operation: "cloning-digest",
        sourceDocumentId: "doc-enzymes",
        sourceDocumentName: "pTEST",
        sourceTopology: "circular",
        sourceLength: 40,
        enzymes: ["BsaI"],
        fragmentIndex: 1,
        start: 41,
        end: 9,
        length: 8,
        wrap: false,
        topology: "linear",
        sources: [{ name: "pTEST", role: "source", documentId: "doc-enzymes" }],
      },
    });
    const pastProduct = buildFragmentProduct(document, pastOrigin, ["BsaI"]);
    assertOk(pastProduct);
    expect(pastProduct.payload.provenance?.[0]?.detail["history"]).toEqual({
      label: "Digest BsaI fragment 2 (10–1, wraps origin)",
      parameters: {
        operation: "cloning-digest",
        sourceDocumentId: "doc-enzymes",
        sourceDocumentName: "pTEST",
        sourceTopology: "circular",
        sourceLength: 40,
        enzymes: ["BsaI"],
        fragmentIndex: 2,
        start: 9,
        end: 41,
        length: 32,
        wrap: true,
        topology: "linear",
        sources: [{ name: "pTEST", role: "source", documentId: "doc-enzymes" }],
      },
    });
  });

  it("renders a nick exactly on the origin as the whole molecule", async () => {
    // MboI's forward cut offset is 0, so a GATC at base 0 cuts at raw 0/0 on a
    // 24 bp circle: a whole-molecule fragment whose start and end are both the
    // origin, not a fragment that "ends at" it.
    const outcome = await computeDigest(ENGINE, dnaDocument("GATC" + "A".repeat(20), "circular"), [
      enzyme("MboI"),
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.rows).toHaveLength(1);
    const row = outcome.rows[0];
    expect(row).toBeDefined();
    if (row === undefined) return;
    expect(row.start).toBe(0);
    expect(row.end).toBe(0);
    expect(row.startPosition).toBe(1);
    expect(row.endPosition).toBe(24);
    expect(row.length).toBe(24);
    expect(row.residues).toBe("GATC" + "A".repeat(20));
    expect(row.wrapped).toBe(true);
    expect(row.rangeLabel).toBe("1–24 (wraps origin)");
  });

  it("does not label a fragment that merely ends at the origin as wrapping", async () => {
    // Two MboI sites on an 8 bp circle cut at 0 and 4. The second fragment
    // runs from base 5 to base 8 and stops at the origin without crossing it.
    const document = dnaDocument("GATCGATC", "circular");
    const outcome = await computeDigest(ENGINE, document, [enzyme("MboI")]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const endingAtOrigin = outcome.rows[1];
    expect(endingAtOrigin).toBeDefined();
    if (endingAtOrigin === undefined) return;
    expect(endingAtOrigin.startPosition).toBe(5);
    expect(endingAtOrigin.endPosition).toBe(8);
    expect(endingAtOrigin.wrapped).toBe(false);
    expect(endingAtOrigin.rangeLabel).toBe("5–8");
    expect(fragmentDocumentName(document, endingAtOrigin, ["MboI"])).toBe(
      "pTEST MboI fragment 2 (5–8)",
    );
  });

  it("refuses a zero-length fragment before it can become a document", async () => {
    // MboI's forward cut offset is 0, so a site at the first base of a linear
    // molecule yields a zero-length leading fragment.
    const document = dnaDocument("GATCAAAA", "linear");
    const outcome = await computeDigest(ENGINE, document, [enzyme("MboI")]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const zero = outcome.rows.find((row) => row.length === 0);
    expect(zero).toBeDefined();
    if (zero === undefined) return;
    const product = buildFragmentProduct(document, zero, ["MboI"]);
    expect(product.ok).toBe(false);
    if (product.ok) return;
    expect(product.code).toBe("digest.zero-length-fragment");
    expect(product.message).toContain("zero length");
    expect(product).not.toHaveProperty("payload");
  });

  it("refuses a fragment whose declared length disagrees with its residues", () => {
    const document = dnaDocument("GATCAAAA", "linear");
    const rows = buildDigestFragmentRows(
      [
        {
          start: 0,
          end: 4,
          length: 5,
          residues: "GATC",
          leftEnd: { kind: "blunt", sequence: "" },
          rightEnd: { kind: "blunt", sequence: "" },
        },
      ],
      "linear",
      8,
    );
    const row = rows[0];
    expect(row).toBeDefined();
    if (row === undefined) return;
    const product = buildFragmentProduct(document, row, ["MboI"]);
    expect(product.ok).toBe(false);
    if (product.ok) return;
    expect(product.code).toBe("digest.fragment-length-mismatch");
    expect(product.message).toContain("5 bp");
    expect(product.message).toContain("4 residues");
    expect(product).not.toHaveProperty("payload");
  });

  it("builds the fragment payload through the document factory with provenance", async () => {
    const document = dnaDocument(TWO_SITE_RESIDUES, "circular");
    const outcome = await computeDigest(ENGINE, document, [enzyme("EcoRI"), enzyme("BamHI")]);
    assertOk(outcome);
    const first = assertDefined(outcome.rows[0], "first fragment");
    const wrap = assertDefined(outcome.rows[1], "wrap fragment");

    expect(fragmentDocumentName(document, first, ["EcoRI", "BamHI"])).toBe(
      "pTEST EcoRI+BamHI fragment 1 (397–417)",
    );
    expect(fragmentDocumentName(document, wrap, ["EcoRI", "BamHI"])).toBe(
      "pTEST EcoRI+BamHI fragment 2 (418–396, wraps origin)",
    );

    const product = buildFragmentProduct(document, first, ["EcoRI", "BamHI"]);
    assertOk(product);
    const firstRecord = fragmentProvenance(product);
    expect(product.payload.name).toBe("pTEST EcoRI+BamHI fragment 1 (397–417)");
    expect(product.payload.residues).toBe(TWO_SITE_RESIDUES.slice(396, 417));
    expect(product.payload.topology).toBe("linear");
    expect(product.payload.molecule).toBe("dna");
    expect(firstRecord).toMatchObject({
      source: "cloning-digest",
      detail: {
        sourceDocumentId: "doc-enzymes",
        operation: "cloning-digest",
        enzymes: ["EcoRI", "BamHI"],
        start: 396,
        end: 417,
        length: 21,
        wrap: false,
      },
    });
    expect(firstRecord.detail["history"]).toEqual({
      label: "Digest EcoRI+BamHI fragment 1 (397–417)",
      parameters: {
        operation: "cloning-digest",
        sourceDocumentId: "doc-enzymes",
        sourceDocumentName: "pTEST",
        sourceTopology: "circular",
        sourceLength: 2686,
        enzymes: ["EcoRI", "BamHI"],
        fragmentIndex: 1,
        start: 396,
        end: 417,
        length: 21,
        wrap: false,
        topology: "linear",
        sources: [{ name: "pTEST", role: "source", documentId: "doc-enzymes" }],
      },
    });

    const wrapped = buildFragmentProduct(document, wrap, ["EcoRI", "BamHI"]);
    assertOk(wrapped);
    const wrappedRecord = fragmentProvenance(wrapped);
    // The wrap fragment is the origin-spanning molecule, still linear DNA.
    expect(wrapped.payload.residues).toBe(
      TWO_SITE_RESIDUES.slice(417) + TWO_SITE_RESIDUES.slice(0, 396),
    );
    expect(wrapped.payload.topology).toBe("linear");
    expect(wrappedRecord.detail["wrap"]).toBe(true);
    expect(wrappedRecord.detail["history"]).toEqual({
      label: "Digest EcoRI+BamHI fragment 2 (418–396, wraps origin)",
      parameters: {
        operation: "cloning-digest",
        sourceDocumentId: "doc-enzymes",
        sourceDocumentName: "pTEST",
        sourceTopology: "circular",
        sourceLength: 2686,
        enzymes: ["EcoRI", "BamHI"],
        fragmentIndex: 2,
        start: 417,
        end: 396,
        length: 2665,
        wrap: true,
        topology: "linear",
        sources: [{ name: "pTEST", role: "source", documentId: "doc-enzymes" }],
      },
    });
  });

  it("turns the digest provenance request into one v2 event with null contribution", async () => {
    const source = dnaDocument(TWO_SITE_RESIDUES, "circular");
    const outcome = await computeDigest(ENGINE, source, [enzyme("EcoRI"), enzyme("BamHI")]);
    assertOk(outcome);
    const wrap = assertDefined(outcome.rows[1], "wrap fragment");
    const product = buildFragmentProduct(source, wrap, ["EcoRI", "BamHI"]);
    assertOk(product);
    const productDocument = moleculeDocumentFromDraft({
      documentId: "doc-digest-product",
      name: product.name,
      molecule: "dna",
      topology: "linear",
      residues: product.payload.residues,
      ...(product.payload.provenance === undefined
        ? {}
        : { provenance: product.payload.provenance }),
    });
    const graph = createdDocumentHistory(
      productDocument,
      product.payload.provenance ?? [],
      "2026-01-02T03:04:05.000Z",
    );
    if (graph === null) throw new Error("expected a created History graph");
    expect(parseHistoryGraph(graph).ok).toBe(true);
    expect(graph.events.map((event) => event.operation.label)).toEqual([
      "Initial",
      "Digest EcoRI+BamHI fragment 2 (418–396, wraps origin)",
    ]);
    const node = graph.events[1];
    if (node === undefined) throw new Error("expected the digest event");
    expect(node.operation).toMatchObject({
      label: "Digest EcoRI+BamHI fragment 2 (418–396, wraps origin)",
      parameters: {
        operation: "cloning-digest",
        sourceDocumentId: "doc-enzymes",
        sourceDocumentName: "pTEST",
        sourceTopology: "circular",
        sourceLength: 2686,
        enzymes: ["EcoRI", "BamHI"],
        fragmentIndex: 2,
        start: 417,
        end: 396,
        length: 2665,
        wrap: true,
        topology: "linear",
        sources: [{ name: "pTEST", role: "source", documentId: "doc-enzymes" }],
      },
      execution: { kind: "unavailable", reason: null },
    });
    // The digest row carries no source-to-product contribution mapping, so the
    // existing product-history path records its one input contribution as null.
    expect(node.inputs).toHaveLength(1);
    expect(node.inputs[0]?.contribution).toBeNull();
    expect(graph.states.find((state) => state.stateId === graph.currentStateId)).toMatchObject({
      kind: "snapshot",
      availability: "available",
      document: productDocument,
    });
    // Building the payload never modifies the source document.
    expect(source).toEqual(dnaDocument(TWO_SITE_RESIDUES, "circular"));
  });

  it("refuses an enzyme-free digest and a methylated digest by name", async () => {
    const noEnzymes = await computeDigest(ENGINE, dnaDocument(TWO_SITE_RESIDUES), []);
    expect(noEnzymes.ok).toBe(false);
    if (!noEnzymes.ok) expect(noEnzymes.code).toBe("digest.no-enzymes");

    const methylated = await computeDigest(
      ENGINE,
      dnaDocument("AAGATCAAAA", "linear", { dam: true, dcm: false, ecoki: false }),
      [enzyme("MboI")],
    );
    expect(methylated.ok).toBe(false);
    if (methylated.ok) return;
    expect(methylated.code).toBe("digest.methylation-blocked");
    expect(methylated.message).toContain("dam methylation");
  });

  it("treats an end at coordinate 0 with a non-empty fragment as the molecule length", () => {
    const rows = buildDigestFragmentRows(
      [
        {
          start: 0,
          end: 0,
          length: 10,
          residues: "ACGTACGTAA",
          leftEnd: { kind: "blunt", sequence: "" },
          rightEnd: { kind: "blunt", sequence: "" },
        },
      ],
      "circular",
      10,
    );
    expect(rows[0]?.endPosition).toBe(10);
    expect(rows[0]?.wrapped).toBe(true);
  });
});

describe("noncutters and the site overview", () => {
  it("names the chosen enzymes with no site and their recognition sequence", async () => {
    const enzymes = [enzyme("EcoRI"), enzyme("NotI"), enzyme("BamHI"), enzyme("EcoRV")];
    const outcome = await computeEnzymeSites(ENGINE, dnaDocument(TWO_SITE_RESIDUES), enzymes);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.noncutters.map((row) => [row.enzyme, row.recognitionSequence])).toEqual([
      ["NotI", "GCGGCCGC"],
      ["EcoRV", "GATATC"],
    ]);
    expect(outcome.noncutters.map((row) => row.enzyme)).toEqual(
      buildNoncutterRows(enzymes, outcome.rows).map((row) => row.enzyme),
    );
    expect(outcome.noncutterCount).toBe(2);
    // Every enzyme cuts: the noncutter list is named-empty, not a missing row.
    const all = await computeEnzymeSites(ENGINE, dnaDocument(TWO_SITE_RESIDUES), [
      enzyme("EcoRI"),
      enzyme("BamHI"),
    ]);
    expect(all.ok).toBe(true);
    if (!all.ok) return;
    expect(all.noncutters).toEqual([]);
    expect(all.noncutterCount).toBe(0);
  });

  it("counts an origin-spanning circular site once, with folded 1-based positions", async () => {
    // The EcoRI recognition site GAATTC straddles the origin: G closes the
    // molecule and AATTC opens it. A linear scan misses it entirely.
    const wrapped = "AATTC" + "A".repeat(94) + "G";
    expect(wrapped).toHaveLength(100);
    const circular = await computeEnzymeSites(ENGINE, dnaDocument(wrapped, "circular"), [
      enzyme("EcoRI"),
    ]);
    assertOk(circular);
    expect(circular.siteCount).toBe(1);
    expect(circular.wrappedSiteCount).toBe(1);
    expect(circular.noncutters).toEqual([]);
    const row = assertDefined(circular.rows[0], "wrapped site row");
    expect(row.wrapsOrigin).toBe(true);
    expect(row.siteStartPosition).toBe(100);
    expect(row.siteEndPosition).toBe(5);
    // The science nick is position 99 + 1; folding one turn gives position 1.
    expect(row.cutPosition).toBe(1);
    const overview = assertDefined(circular.overview[0], "EcoRI overview row");
    expect(overview.cutCount).toBe(1);
    expect(overview.positions).toHaveLength(1);
    expect(overview.positionsLabel).toBe("1 (site 100–5, wraps origin)");
    expect(assertDefined(overview.positions[0], "overview position").lineLabel).toBe(
      "cut 1, top strand, site 100–5, wraps origin",
    );

    // The same residues read linearly hold no site, so EcoRI is a noncutter.
    const linear = await computeEnzymeSites(ENGINE, dnaDocument(wrapped, "linear"), [
      enzyme("EcoRI"),
    ]);
    assertOk(linear);
    expect(linear.siteCount).toBe(0);
    expect(linear.noncutters.map((entry) => entry.enzyme)).toEqual(["EcoRI"]);
  });

  it("groups the numbers and lines presentations from one per-enzyme overview", async () => {
    const outcome = await computeEnzymeSites(ENGINE, dnaDocument(TWO_SITE_RESIDUES), [
      enzyme("EcoRI"),
      enzyme("BamHI"),
      enzyme("NotI"),
    ]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const overview = outcome.overview;
    expect(overview.map((row) => row.enzyme)).toEqual(["EcoRI", "BamHI", "NotI"]);
    expect(overview.map((row) => row.cutCount)).toEqual([1, 1, 0]);
    expect(overview.map((row) => row.positionsLabel)).toEqual(["397", "418", "none"]);
    expect(overview[0]?.positions[0]?.lineLabel).toBe("cut 397, top strand, site 396–401");
    // Both presentations read the same positions: the Numbers cell joins them,
    // the Lines cell draws exactly one mark per entry.
    for (const row of overview) {
      expect(row.positions).toHaveLength(row.cutCount);
      expect(row.cutCount).toBe(outcome.rows.filter((site) => site.enzyme === row.enzyme).length);
    }
    // The overview folds a circular coordinate without dropping the site.
    const folded = buildEnzymeSiteRows(
      [{ enzyme: "EcoRI", position: 2684, strand: 1, cut: 2685 }],
      [enzyme("EcoRI")],
      [],
      { length: 2686, circular: true },
    );
    expect(folded[0]?.wrapsOrigin).toBe(true);
    expect(folded[0]?.siteStartPosition).toBe(2685);
    expect(folded[0]?.siteEndPosition).toBe(4);
    expect(folded[0]?.cutPosition).toBe(2686);
  });
});

describe("site overview ordering", () => {
  function overviewRow(enzymeName: string, cuts: readonly number[]): EnzymeOverviewRow {
    return {
      id: `overview:${enzymeName}`,
      enzyme: enzymeName,
      recognitionSequence: "GAATTC",
      cutCount: cuts.length,
      positions: cuts.map((cut) => ({
        id: `${enzymeName}:${String(cut)}`,
        cutPosition: cut,
        siteStartPosition: cut - 1,
        siteEndPosition: cut + 5,
        strandLabel: "top" as const,
        wrapsOrigin: false,
        positionLabel: String(cut),
        lineLabel: `cut ${String(cut)}, top strand`,
      })),
      positionsLabel: cuts.length === 0 ? "none" : cuts.join(", "),
    };
  }

  const ROWS: readonly EnzymeOverviewRow[] = [
    overviewRow("EcoRI", [397]),
    overviewRow("BamHI", [418]),
    overviewRow("NotI", []),
    overviewRow("XbaI", [100, 2000]),
  ];

  const names = (rows: readonly EnzymeOverviewRow[]): readonly string[] =>
    rows.map((row) => row.enzyme);

  it("starts from the enzyme-name default and flips direction on a repeat header click", () => {
    expect(DEFAULT_ENZYME_SORT).toEqual({ key: "enzyme", direction: "ascending" });
    expect(names(orderEnzymeRows(ROWS, DEFAULT_ENZYME_SORT))).toEqual([
      "BamHI",
      "EcoRI",
      "NotI",
      "XbaI",
    ]);
    const descending = nextEnzymeSort(DEFAULT_ENZYME_SORT, "enzyme");
    expect(descending).toEqual({ key: "enzyme", direction: "descending" });
    expect(nextEnzymeSort(descending, "enzyme")).toEqual(DEFAULT_ENZYME_SORT);
    // A different column starts ascending rather than inheriting the direction.
    expect(nextEnzymeSort(descending, "sites")).toEqual({
      key: "sites",
      direction: "ascending",
    });
  });

  it("sorts by sites in both directions and keeps equal counts stable", () => {
    const ascending = orderEnzymeRows(ROWS, { key: "sites", direction: "ascending" });
    // NotI has no site; EcoRI and BamHI each have one and keep their incoming
    // order, so a render never shuffles equal rows.
    expect(names(ascending)).toEqual(["NotI", "EcoRI", "BamHI", "XbaI"]);
    expect(names(orderEnzymeRows(ROWS, { key: "sites", direction: "descending" }))).toEqual([
      "XbaI",
      "EcoRI",
      "BamHI",
      "NotI",
    ]);
  });

  it("sorts by location and places a noncutter after every cutting row", () => {
    expect(names(orderEnzymeRows(ROWS, { key: "location", direction: "ascending" }))).toEqual([
      "XbaI",
      "EcoRI",
      "BamHI",
      "NotI",
    ]);
    expect(names(orderEnzymeRows(ROWS, { key: "location", direction: "descending" }))).toEqual([
      "NotI",
      "BamHI",
      "EcoRI",
      "XbaI",
    ]);
  });

  it("sorts by distance from the selection and falls back to the enzyme name", () => {
    expect(
      names(
        orderEnzymeRows(
          ROWS,
          { key: "distance", direction: "ascending" },
          {
            selectionStart: 400,
          },
        ),
      ),
    ).toEqual(["EcoRI", "BamHI", "XbaI", "NotI"]);
    expect(
      names(
        orderEnzymeRows(
          ROWS,
          { key: "distance", direction: "descending" },
          {
            selectionStart: 400,
          },
        ),
      ),
    ).toEqual(["NotI", "XbaI", "BamHI", "EcoRI"]);
    // No selection start: the same rows as the enzyme-name sort, not an
    // invented position 0.
    expect(names(orderEnzymeRows(ROWS, { key: "distance", direction: "ascending" }))).toEqual([
      "BamHI",
      "EcoRI",
      "NotI",
      "XbaI",
    ]);
  });

  it("uses the nearest cut rather than the first, and names a noncutter tie", () => {
    const rows = [
      overviewRow("MultiSiteI", [100, 510]),
      overviewRow("SingleSiteI", [200]),
      overviewRow("ZetaI", []),
      overviewRow("AlphaI", []),
    ];
    expect(
      names(
        orderEnzymeRows(
          rows,
          { key: "distance", direction: "ascending" },
          {
            selectionStart: 400,
          },
        ),
      ),
    ).toEqual(["MultiSiteI", "SingleSiteI", "AlphaI", "ZetaI"]);
  });

  it("sorts visible enzymes before hidden ones, then by name", () => {
    expect(
      names(
        orderEnzymeRows(
          ROWS,
          { key: "visibility", direction: "ascending" },
          {
            hiddenEnzymes: ["BamHI", "NotI"],
          },
        ),
      ),
    ).toEqual(["EcoRI", "XbaI", "BamHI", "NotI"]);
    // The direction flips the visible/hidden grouping; names stay ascending.
    expect(
      names(
        orderEnzymeRows(
          ROWS,
          { key: "visibility", direction: "descending" },
          {
            hiddenEnzymes: ["BamHI", "NotI"],
          },
        ),
      ),
    ).toEqual(["BamHI", "NotI", "EcoRI", "XbaI"]);
  });

  it("maps the four popup commands, with expansion left to table state", () => {
    expect(ENZYME_POPUP_ACTIONS).toEqual([
      "expand-all",
      "collapse-all",
      "sort-distance",
      "sort-visibility",
    ]);
    expect(enzymePopupSort("sort-distance")).toEqual({
      key: "distance",
      direction: "ascending",
    });
    expect(enzymePopupSort("sort-visibility")).toEqual({
      key: "visibility",
      direction: "ascending",
    });
    expect(enzymePopupSort("expand-all")).toBeNull();
    expect(enzymePopupSort("collapse-all")).toBeNull();
  });

  it("toggles one enzyme's visibility and leaves the rest of the set in order", () => {
    const hidden = toggleHiddenEnzyme([], "BamHI");
    expect(hidden).toEqual(["BamHI"]);
    expect(toggleHiddenEnzyme(hidden, "XbaI")).toEqual(["BamHI", "XbaI"]);
    expect(toggleHiddenEnzyme(["BamHI", "XbaI"], "BamHI")).toEqual(["XbaI"]);
  });
});

describe("enzyme fragment bar", () => {
  it("shows a single circular cut as one linearizing fragment", async () => {
    const document = dnaDocument(TWO_SITE_RESIDUES, "circular");
    const outcome = await computeDigest(ENGINE, document, [enzyme("EcoRI")]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const bar = buildEnzymeFragmentBar("EcoRI", outcome.rows, outcome.topology, 1);
    expect(bar.fragmentCount).toBe(1);
    expect(bar.sizes).toEqual([2686]);
    expect(bar.totalLength).toBe(2686);
    expect(bar.segments.map((segment) => segment.percent)).toEqual([100]);
    expect(bar.summary).toBe("1 fragment: the circular molecule is linearized at the EcoRI cut.");
  });

  it("maps linear fragment sizes in science order and sums to the molecule", async () => {
    const document = dnaDocument(TWO_SITE_RESIDUES, "linear");
    const outcome = await computeDigest(ENGINE, document, [enzyme("EcoRI")]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const bar = buildEnzymeFragmentBar("EcoRI", outcome.rows, outcome.topology, 1);
    expect(bar.sizes).toEqual([396, 2290]);
    expect(bar.totalLength).toBe(document.residues.length);
    expect(bar.segments).toHaveLength(2);
    expect(bar.segments[0]?.percent).toBeCloseTo((396 / 2686) * 100, 6);
    expect(bar.summary).toBe("2 fragments for the linear document.");
  });

  it("names a noncutter and a science-empty result instead of inventing a fragment", async () => {
    const noncutter = buildEnzymeFragmentBar("NotI", [], "circular", 0);
    expect(noncutter.fragmentCount).toBe(0);
    expect(noncutter.segments).toEqual([]);
    expect(noncutter.summary).toBe(
      "No NotI recognition site in this document, so there are no fragments.",
    );
    const refused = buildEnzymeFragmentBar("EcoRI", [], "circular", 1);
    expect(refused.summary).toBe("cloning-digest returned no fragment for EcoRI.");
  });
});

describe("enzyme tooltip facts", () => {
  it("reports overhang, site count and recognition facts from the science rows", async () => {
    const document = dnaDocument(TWO_SITE_RESIDUES);
    const outcome = await computeEnzymeSites(ENGINE, document, [enzyme("EcoRI")]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const facts = buildEnzymeTooltipFacts(enzyme("EcoRI"), outcome.rows, document);
    expect(facts).toMatchObject({
      enzyme: "EcoRI",
      overhangLabel: "5' overhang",
      recognitionSequence: "GAATTC",
      recognitionLength: 6,
      siteCount: 1,
      blockedSiteCount: 0,
      topCutOffset: 1,
      bottomCutOffset: 5,
    });
    expect(facts.warnings).toEqual([
      "No Dam/Dcm/EcoKI methylation is declared on this document, so no cut is blocked.",
      "The science catalog publishes no star-activity data for this enzyme.",
      "The science catalog publishes no non-regenerating-site data for this enzyme.",
    ]);
  });

  it("warns with the declared source when a site is methylation-blocked", async () => {
    const document = dnaDocument("AAGATCAAAA", "linear", {
      dam: true,
      dcm: false,
      ecoki: false,
    });
    const outcome = await computeEnzymeSites(ENGINE, document, [enzyme("MboI")]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const facts = buildEnzymeTooltipFacts(enzyme("MboI"), outcome.rows, document);
    expect(facts.blockedSiteCount).toBe(1);
    expect(facts.warnings).toEqual([
      "dam methylation blocks 1 of this enzyme's cuts; the site search marks the site and the digest refuses rather than cutting through it.",
      "The science catalog publishes no star-activity data for this enzyme.",
      "The science catalog publishes no non-regenerating-site data for this enzyme.",
    ]);
    // A declared source that does not cover the cut is a named absence too.
    const eco = await computeEnzymeSites(ENGINE, document, [enzyme("EcoRI")]);
    expect(eco.ok).toBe(true);
    if (!eco.ok) return;
    const ecoFacts = buildEnzymeTooltipFacts(enzyme("EcoRI"), eco.rows, document);
    expect(ecoFacts.warnings[0]).toBe("No dam methylation covers this enzyme's cuts here.");
  });

  it("names a blunt end from the catalog", () => {
    const facts = buildEnzymeTooltipFacts(enzyme("SmaI"), [], null);
    expect(facts.overhangLabel).toBe("blunt ends");
    expect(facts.siteCount).toBe(0);
  });
});

describe("persistent per-site highlighting", () => {
  const ROW = {
    id: "EcoRI:1:396:397",
    enzyme: "EcoRI",
    cut: 396,
    cutPosition: 397,
    position: 396,
    siteStartPosition: 396,
    siteEndPosition: 401,
    wrapsOrigin: false,
    recognitionSequence: "GAATTC",
    strand: 1 as const,
    strandLabel: "top" as const,
    overhang: "5'" as const,
    overhangLabel: "5'",
    blocked: false,
  };

  it("adds a site once, clears per site and clears entirely", () => {
    const scoped = ensureHighlightDocument(EMPTY_ENZYME_HIGHLIGHTS, "doc-a");
    const first = highlightSiteRows(scoped, "doc-a", [ROW]);
    expect(first.added).toBe(1);
    const again = highlightSiteRows(first.state, "doc-a", [ROW]);
    expect(again.added).toBe(0);
    expect(again.state.sites).toHaveLength(1);
    expect([...highlightedSiteIds(again.state)]).toEqual([ROW.id]);
    const cleared = clearHighlightedSites(again.state, [ROW.id]);
    expect(cleared.sites).toEqual([]);
    const all = clearAllHighlights(first.state);
    expect(all.sites).toEqual([]);
    expect(all.documentId).toBe("doc-a");
  });

  it("drops every highlight when the active document changes", () => {
    const highlighted = highlightSiteRows(
      ensureHighlightDocument(EMPTY_ENZYME_HIGHLIGHTS, "doc-a"),
      "doc-a",
      [ROW],
    ).state;
    expect(highlighted.sites).toHaveLength(1);
    const switched = ensureHighlightDocument(highlighted, "doc-b");
    expect(switched.sites).toEqual([]);
    expect(switched.documentId).toBe("doc-b");
    // Re-selecting the same document keeps the same reference, so a subscription
    // does not re-render on every effect run.
    expect(ensureHighlightDocument(switched, "doc-b")).toBe(switched);
  });
});
