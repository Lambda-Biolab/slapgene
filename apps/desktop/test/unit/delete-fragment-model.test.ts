import { readFileSync } from "node:fs";
import path from "node:path";
import {
  moleculeDocumentFromDraft,
  parseMoleculeDocument,
  type Feature,
  type MoleculeDocument,
} from "@slapgene/core";
import {
  ScienceHandlerRejection,
  fullEnzymeDefinitions,
  runCloningDigest,
  runCloningLigation,
  type DigestFragment,
  type EnzymeDefinition,
} from "@slapgene/science";
import { describe, expect, it } from "vitest";

import { analyseDeleteFragment } from "../../src/renderer/src/delete-fragment-model";

/**
 * The killed model is the science's, so every expected product below is derived
 * by calling `cloning-digest` and `cloning-ligation` in the test: the wizard
 * cannot disagree with the fixture and no sequence is typed.
 */
function puc19Residues(): string {
  const file = readFileSync(path.resolve(__dirname, "../../../../tests/data/pUC19.gb"), "utf8");
  const origin = file.slice(file.indexOf("ORIGIN"));
  const residues: string[] = [];
  for (const line of origin.split("\n").slice(1)) {
    if (line.startsWith("//")) break;
    residues.push(line.replace(/[^A-Za-z]/gu, ""));
  }
  return residues.join("").toUpperCase();
}

const PUC19 = puc19Residues();

const WHOLE_MOLECULE: Feature = {
  id: "feature-source",
  name: "source",
  type: "source",
  strand: "forward",
  location: { kind: "single", segments: [{ start: 0, end: PUC19.length }] },
  color: null,
  qualifiers: [],
  originNodeId: null,
  metadata: {},
};

/**
 * An 800 bp molecule whose only MboI cuts are exactly 200 and 300, so the
 * enclosing cases can use those exact boundaries. The poly-A filler carries no
 * GATC site; the two inserted sites are the only ones, on either strand.
 */
const ENCLOSING_RESIDUES = "A".repeat(200) + "GATC" + "A".repeat(96) + "GATC" + "A".repeat(496);

/**
 * The same 800 bp filler with its only MboI sites at 100 and 700, so checking
 * 700 first and 100 second deletes the arc that wraps the origin.
 */
const WRAPPING_RESIDUES = "A".repeat(100) + "GATC" + "A".repeat(596) + "GATC" + "A".repeat(96);

/** The annotation whose biology survives the deleted arc: residues 100..500. */
function enclosingFeature(): Feature {
  return {
    ...WHOLE_MOLECULE,
    id: "feature-enclosing",
    name: "enclosing",
    type: "CDS",
    location: { kind: "single", segments: [{ start: 100, end: 500 }] },
  };
}

function document(
  residues = PUC19,
  options: {
    readonly topology?: "linear" | "circular";
    readonly features?: readonly Feature[];
    readonly dam?: boolean;
  } = {},
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-delete",
    revision: 0,
    name: "pUC19",
    molecule: "dna",
    topology: options.topology ?? "circular",
    strandedness: "double",
    residues,
    features: options.features ?? [WHOLE_MOLECULE],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: options.dam ?? false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function enzyme(name: string): EnzymeDefinition {
  const found = fullEnzymeDefinitions().find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`the catalog has no ${name}`);
  return found;
}

function cutId(enzymes: readonly EnzymeDefinition[], cut: number): string {
  const site = digest(enzymes).cuts.find((candidate) => candidate.cut === cut);
  if (site === undefined) throw new Error(`no cut at ${String(cut)}`);
  return `${site.enzyme}:${String(site.cut)}`;
}

/** The cut id for a synthetic molecule and topology, not the pUC19 fixture. */
function cutIdIn(
  enzymes: readonly EnzymeDefinition[],
  cut: number,
  residues: string,
  topology: "linear" | "circular",
): string {
  const site = digest(enzymes, residues, topology).cuts.find((candidate) => candidate.cut === cut);
  if (site === undefined) throw new Error(`no cut at ${String(cut)}`);
  return `${site.enzyme}:${String(site.cut)}`;
}

function digest(
  enzymes: readonly EnzymeDefinition[],
  residues = PUC19,
  topology: "linear" | "circular" = "circular",
) {
  return runCloningDigest({ enzymes }, [
    {
      kind: "sequence",
      molecule: "dna",
      topology,
      strandedness: "double",
      residues,
    },
  ]);
}

/** The fragments left after removing one, in the circle's own order. */
function circularRest(
  fragments: readonly DigestFragment[],
  removed: DigestFragment,
): readonly DigestFragment[] {
  const index = fragments.indexOf(removed);
  if (index < 0) throw new Error("the removed fragment is not in the digest");
  return [...fragments.slice(index + 1), ...fragments.slice(0, index)];
}

function fragmentBetween(
  fragments: readonly DigestFragment[],
  start: number,
  end: number,
): DigestFragment {
  const found = fragments.find((candidate) => candidate.start === start && candidate.end === end);
  if (found === undefined) throw new Error(`no fragment ${String(start)}-${String(end)}`);
  return found;
}

function scienceProduct(
  enzymes: readonly EnzymeDefinition[],
  start: number,
  end: number,
  residues = PUC19,
  topology: "linear" | "circular" = "circular",
) {
  const output = digest(enzymes, residues, topology);
  const removed = fragmentBetween(output.fragments, start, end);
  return runCloningLigation({
    fragments: circularRest(output.fragments, removed),
    circular: true,
  });
}

function scienceRefusal(fragments: readonly DigestFragment[]): {
  readonly code: string;
  readonly message: string;
} {
  try {
    runCloningLigation({ fragments, circular: true });
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("the science joined ends the case expects to be refused");
}

describe("delete fragment model", () => {
  it("deletes the two-cut MboI arc with the science's product", () => {
    const enzymes = [enzyme("MboI")];
    const expected = scienceProduct(enzymes, 1372, 1447);
    const analysis = analyseDeleteFragment(document(), enzymes, [
      cutId(enzymes, 1372),
      cutId(enzymes, 1447),
    ]);

    expect(analysis.refusal).toBeNull();
    expect(analysis.cuts).toHaveLength(15);
    expect(analysis.cuts.map((cut) => cut.position)).toContain(1_373);
    expect(analysis.removed).toEqual({
      start: 1372,
      end: 1447,
      length: 75,
      label: "1,373–1,447",
    });
    expect(analysis.product).toEqual({
      residues: expected.product,
      length: expected.length,
      topology: "circular",
    });
    expect(analysis.destroyedSites).toEqual([]);
    expect(analysis.payload?.residues).toBe(expected.product);
    expect(analysis.payload?.topology).toBe("circular");
    expect(analysis.payload?.features).toHaveLength(1);
    expect(analysis.payload?.features?.[0]?.location.segments).toEqual([
      { start: 0, end: expected.length },
    ]);
    expect(analysis.name).toContain("MboI");
    expect(analysis.name).toContain("1,373–1,447");
    expect(analysis.history?.label).toContain("Delete");
    expect(analysis.history?.label).toContain("1,373–1,447");
    expect(analysis.history?.parameters).toMatchObject({
      operation: "delete-restriction-fragment",
      enzymes: ["MboI"],
      cuts: [1372, 1447],
      removedLength: 75,
      productLength: expected.length,
      topology: "circular",
    });
  });

  it("deletes the fragment that wraps the origin when the second cut is behind the first", () => {
    const enzymes = [enzyme("MboI")];
    const expected = scienceProduct(enzymes, 2377, 276);
    const analysis = analyseDeleteFragment(document(), enzymes, [
      cutId(enzymes, 2377),
      cutId(enzymes, 276),
    ]);

    expect(analysis.refusal).toBeNull();
    expect(analysis.removed).toEqual({
      start: 2377,
      end: 276,
      length: 585,
      label: "2,378–276, wraps origin",
    });
    expect(analysis.product?.length).toBe(expected.length);
    expect(analysis.product?.residues).toBe(expected.product);
  });

  it("keeps the EcoRI/BamHI destroyed-site refusal verbatim and creates nothing", () => {
    const enzymes = [enzyme("EcoRI"), enzyme("BamHI")];
    const output = digest(enzymes);
    const removed = fragmentBetween(output.fragments, 396, 417);
    const surviving = fragmentBetween(output.fragments, 417, 396);
    const refusal = scienceRefusal([surviving]);
    const analysis = analyseDeleteFragment(document(), enzymes, [
      cutId(enzymes, 396),
      cutId(enzymes, 417),
    ]);

    expect(analysis.removed?.length).toBe(removed.length);
    expect(analysis.removed?.label).toBe("397–417");
    expect(analysis.destroyedSites).toEqual(["EcoRI", "BamHI"]);
    expect(analysis.refusal).toEqual(refusal);
    expect(analysis.payload).toBeNull();
    expect(analysis.product).toBeNull();
    expect(analysis.history).toBeNull();
  });

  it("keeps the KpnI/PstI incompatible-3'-end refusal verbatim", () => {
    const enzymes = [enzyme("KpnI"), enzyme("PstI")];
    const output = digest(enzymes);
    const refusal = scienceRefusal([fragmentBetween(output.fragments, 439, 412)]);
    const analysis = analyseDeleteFragment(document(), enzymes, [
      cutId(enzymes, 412),
      cutId(enzymes, 439),
    ]);

    expect(analysis.removed?.length).toBe(27);
    expect(analysis.destroyedSites).toEqual(["KpnI", "PstI"]);
    expect(analysis.refusal).toEqual(refusal);
    expect(analysis.refusal?.code).toBe("science.ligation.incompatible-ends");
    expect(analysis.payload).toBeNull();
  });

  it("asks for exactly two cuts", () => {
    const enzymes = [enzyme("MboI")];
    const first = cutId(enzymes, 1372);
    const second = cutId(enzymes, 1447);
    const third = cutId(enzymes, 1458);

    for (const selection of [[], [first], [first, second, third]]) {
      const analysis = analyseDeleteFragment(document(), enzymes, selection);
      expect(analysis.refusal?.code).toBe("cloning.delete.cut-count");
      expect(analysis.payload).toBeNull();
      expect(analysis.cuts.length).toBe(15);
    }
  });

  it("reports both sites destroyed when two different enzymes leave the same overhang", () => {
    // BamHI (G^GATCC) and BglII (A^GATCT) both leave a 5' GATC overhang, so the
    // join is accepted, but it recreates neither recognition sequence.
    const residues = "AAAAGGATCCAAAGATCTAAA";
    const enzymes = [enzyme("BamHI"), enzyme("BglII")];
    const output = digest(enzymes, residues);
    expect(output.cuts).toHaveLength(2);
    const [firstCut, secondCut] = output.cuts;
    if (firstCut === undefined || secondCut === undefined) throw new Error("no cuts");
    const analysis = analyseDeleteFragment(document(residues, { features: [] }), enzymes, [
      `${firstCut.enzyme}:${String(firstCut.cut)}`,
      `${secondCut.enzyme}:${String(secondCut.cut)}`,
    ]);

    expect(analysis.refusal).toBeNull();
    expect(analysis.destroyedSites).toEqual(["BamHI", "BglII"]);
  });

  it("refuses a linear deletion with incompatible ends by the science's name", () => {
    const linear = document(PUC19, { topology: "linear" });
    const enzymes = [enzyme("EcoRI"), enzyme("BamHI")];
    const output = digest(enzymes, PUC19, "linear");
    const middle = fragmentBetween(output.fragments, 396, 417);
    const left = fragmentBetween(output.fragments, 0, 396);
    const right = fragmentBetween(output.fragments, 417, PUC19.length);
    expect(middle.length).toBe(21);
    let refusal: { readonly code: string; readonly message: string } | null = null;
    try {
      runCloningLigation({ fragments: [left, right], circular: false });
    } catch (error) {
      if (!(error instanceof ScienceHandlerRejection)) throw error;
      refusal = { code: error.code, message: error.message };
    }
    expect(refusal).not.toBeNull();
    const analysis = analyseDeleteFragment(linear, enzymes, [
      cutId(enzymes, 396),
      cutId(enzymes, 417),
    ]);
    expect(analysis.refusal).toEqual(refusal);
    expect(analysis.product).toBeNull();
  });

  it("joins a linear deletion between two compatible MboI cuts linearly", () => {
    const linear = document(PUC19, { topology: "linear" });
    const enzymes = [enzyme("MboI")];
    const output = digest(enzymes, PUC19, "linear");
    const kept = output.fragments.filter(
      (fragment) => fragment.end <= 1372 || fragment.start >= 1447,
    );
    const expected = runCloningLigation({ fragments: kept, circular: false });
    const analysis = analyseDeleteFragment(linear, enzymes, [
      cutId(enzymes, 1372),
      cutId(enzymes, 1447),
    ]);

    expect(analysis.refusal).toBeNull();
    expect(analysis.product?.topology).toBe("linear");
    expect(analysis.product?.residues).toBe(expected.product);
    expect(analysis.product?.length).toBe(expected.length);
    expect(analysis.removed?.label).toBe("1,373–1,447");
  });

  it("refuses a linear deletion whose second checked cut is behind the first", () => {
    const linear = document(PUC19, { topology: "linear" });
    const enzymes = [enzyme("MboI")];
    const analysis = analyseDeleteFragment(linear, enzymes, [
      cutId(enzymes, 1447),
      cutId(enzymes, 1372),
    ]);

    expect(analysis.refusal?.code).toBe("cloning.delete.cut-order");
    expect(analysis.payload).toBeNull();
    expect(analysis.product).toBeNull();
    expect(analysis.removed).toBeNull();
  });

  it("refuses a document whose methylation cloning-digest cannot model", () => {
    const analysis = analyseDeleteFragment(document(PUC19, { dam: true }), [enzyme("MboI")], []);
    expect(analysis.refusal?.code).toBe("cloning.delete.methylation");
    expect(analysis.refusal?.message).toContain("Dam/Dcm/EcoKI");
  });

  it("maps features onto the surviving arc and drops the ones the cut crosses", () => {
    const feature = (id: string, start: number, end: number): Feature => ({
      ...WHOLE_MOLECULE,
      id,
      name: id,
      type: "misc_feature",
      location: { kind: "single", segments: [{ start, end }] },
    });
    const enzymes = [enzyme("MboI")];
    const analysis = analyseDeleteFragment(
      document(PUC19, {
        features: [
          WHOLE_MOLECULE,
          feature("surviving", 1500, 1600),
          feature("inside", 1380, 1440),
          feature("crossing", 1400, 1500),
        ],
      }),
      enzymes,
      [cutId(enzymes, 1372), cutId(enzymes, 1447)],
    );

    expect(analysis.refusal).toBeNull();
    expect(analysis.features).toEqual({ kept: 2, dropped: 2 });
    const payload = analysis.payload?.features ?? [];
    expect(payload.map((entry) => entry.id)).toEqual(["feature-source", "surviving"]);
    expect(payload[0]?.location.segments).toEqual([{ start: 0, end: PUC19.length - 75 }]);
    expect(payload[1]?.location.segments).toEqual([{ start: 53, end: 153 }]);
  });

  it("remaps an origin-spanning feature onto a valid product location", () => {
    const wrap: Feature = {
      ...WHOLE_MOLECULE,
      id: "feature-wrap",
      name: "wrap",
      type: "misc_feature",
      location: {
        kind: "circular-wrap",
        segments: [
          { start: 2500, end: PUC19.length },
          { start: 0, end: 100 },
        ],
      },
    };
    const enzymes = [enzyme("MboI")];
    const analysis = analyseDeleteFragment(document(PUC19, { features: [wrap] }), enzymes, [
      cutId(enzymes, 1372),
      cutId(enzymes, 1447),
    ]);
    const payload = analysis.payload;
    expect(analysis.refusal).toBeNull();
    expect(payload?.features).toHaveLength(1);
    expect(payload?.features?.[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 1053, end: 1339 }],
    });
    if (payload === null) throw new Error("the analysis has no payload");
    const product = moleculeDocumentFromDraft({
      documentId: "doc-product",
      name: payload.name,
      molecule: "dna",
      topology: payload.topology,
      residues: payload.residues,
      ...(payload.features === undefined ? {} : { features: payload.features }),
    });
    expect(parseMoleculeDocument(product).ok).toBe(true);
  });

  it("keeps a circular feature that encloses the deleted arc, shortened by its length", () => {
    const enzymes = [enzyme("MboI")];
    const analysis = analyseDeleteFragment(
      document(ENCLOSING_RESIDUES, { topology: "circular", features: [enclosingFeature()] }),
      enzymes,
      [
        cutIdIn(enzymes, 200, ENCLOSING_RESIDUES, "circular"),
        cutIdIn(enzymes, 300, ENCLOSING_RESIDUES, "circular"),
      ],
    );

    expect(analysis.refusal).toBeNull();
    expect(analysis.removed).toMatchObject({ start: 200, end: 300, length: 100 });
    expect(analysis.features).toEqual({ kept: 1, dropped: 0 });
    const location = analysis.payload?.features?.[0]?.location;
    // The product starts at cut 300, so the residues the feature keeps before
    // the arc (100..200) land at the product's high end and the residues after
    // it (300..500) at the low end: a circular-wrap over the product origin.
    expect(location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 600, end: 700 },
        { start: 0, end: 200 },
      ],
    });
    const product = analysis.payload?.residues ?? "";
    const covered =
      location?.segments.reduce(
        (text, segment) => text + product.slice(segment.start, segment.end),
        "",
      ) ?? "";
    expect(covered).toBe(ENCLOSING_RESIDUES.slice(100, 200) + ENCLOSING_RESIDUES.slice(300, 500));
    expect(covered).toHaveLength(300);
  });

  it("keeps a linear feature that encloses the deleted arc, shortened by its length", () => {
    const enzymes = [enzyme("MboI")];
    const output = digest(enzymes, ENCLOSING_RESIDUES, "linear");
    const expected = runCloningLigation({
      fragments: output.fragments.filter(
        (fragment) => fragment.end <= 200 || fragment.start >= 300,
      ),
      circular: false,
    });
    const analysis = analyseDeleteFragment(
      document(ENCLOSING_RESIDUES, { topology: "linear", features: [enclosingFeature()] }),
      enzymes,
      [
        cutIdIn(enzymes, 200, ENCLOSING_RESIDUES, "linear"),
        cutIdIn(enzymes, 300, ENCLOSING_RESIDUES, "linear"),
      ],
    );

    expect(analysis.refusal).toBeNull();
    expect(analysis.product?.residues).toBe(expected.product);
    expect(analysis.product?.residues).toBe(
      ENCLOSING_RESIDUES.slice(0, 200) + ENCLOSING_RESIDUES.slice(300),
    );
    expect(analysis.features).toEqual({ kept: 1, dropped: 0 });
    expect(analysis.payload?.features?.[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 100, end: 400 }],
    });
    const product = analysis.product?.residues ?? "";
    expect(product.slice(100, 400)).toBe(
      ENCLOSING_RESIDUES.slice(100, 200) + ENCLOSING_RESIDUES.slice(300, 500),
    );
  });

  it("keeps a joined feature's surviving segments when one segment overlaps the arc", () => {
    // The first segment straddles the arc start, so it survives only in part and
    // this site does not clip a straddling segment (see the crossing case below).
    // The feature must still keep the two segments that survive whole.
    const joined: Feature = {
      ...enclosingFeature(),
      id: "feature-joined",
      name: "joined",
      location: {
        kind: "joined",
        segments: [
          { start: 150, end: 250 },
          { start: 400, end: 450 },
          { start: 500, end: 550 },
        ],
      },
    };
    const enzymes = [enzyme("MboI")];
    const analysis = analyseDeleteFragment(
      document(ENCLOSING_RESIDUES, { topology: "circular", features: [joined] }),
      enzymes,
      [
        cutIdIn(enzymes, 200, ENCLOSING_RESIDUES, "circular"),
        cutIdIn(enzymes, 300, ENCLOSING_RESIDUES, "circular"),
      ],
    );

    expect(analysis.refusal).toBeNull();
    expect(analysis.features).toEqual({ kept: 1, dropped: 0 });
    const location = analysis.payload?.features?.[0]?.location;
    expect(location).toEqual({
      kind: "joined",
      segments: [
        { start: 100, end: 150 },
        { start: 200, end: 250 },
      ],
    });
    const product = analysis.payload?.residues ?? "";
    expect(product.slice(100, 150)).toBe(ENCLOSING_RESIDUES.slice(400, 450));
    expect(product.slice(200, 250)).toBe(ENCLOSING_RESIDUES.slice(500, 550));
  });

  it("keeps a circular-wrap feature that encloses an arc wrapping the origin", () => {
    // Neither arm covers the deleted arc on its own; the two arms together do.
    const wrap: Feature = {
      ...WHOLE_MOLECULE,
      id: "feature-wrap",
      name: "wrap",
      type: "misc_feature",
      location: {
        kind: "circular-wrap",
        segments: [
          { start: 600, end: WRAPPING_RESIDUES.length },
          { start: 0, end: 200 },
        ],
      },
    };
    const enzymes = [enzyme("MboI")];
    const analysis = analyseDeleteFragment(
      document(WRAPPING_RESIDUES, { topology: "circular", features: [wrap] }),
      enzymes,
      [
        cutIdIn(enzymes, 700, WRAPPING_RESIDUES, "circular"),
        cutIdIn(enzymes, 100, WRAPPING_RESIDUES, "circular"),
      ],
    );

    expect(analysis.refusal).toBeNull();
    expect(analysis.removed).toMatchObject({ start: 700, end: 100, length: 200 });
    expect(analysis.features).toEqual({ kept: 1, dropped: 0 });
    const location = analysis.payload?.features?.[0]?.location;
    // The product starts at cut 100, so the residues before the arc (600..700)
    // land at the product's high end and the residues after it (100..200) at
    // its low end: a circular-wrap over the product origin, shortened by 200.
    expect(location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 500, end: 600 },
        { start: 0, end: 100 },
      ],
    });
    const product = analysis.payload?.residues ?? "";
    const covered =
      location?.segments.reduce(
        (text, segment) => text + product.slice(segment.start, segment.end),
        "",
      ) ?? "";
    expect(covered).toBe(WRAPPING_RESIDUES.slice(600, 700) + WRAPPING_RESIDUES.slice(100, 200));
    expect(covered).toHaveLength(200);
  });

  it("still drops a feature that crosses the deleted arc's edge at the join", () => {
    const crossing: Feature = {
      ...enclosingFeature(),
      id: "feature-crossing",
      name: "crossing",
      location: { kind: "single", segments: [{ start: 150, end: 250 }] },
    };
    const enzymes = [enzyme("MboI")];
    const analysis = analyseDeleteFragment(
      document(ENCLOSING_RESIDUES, {
        topology: "circular",
        features: [enclosingFeature(), crossing],
      }),
      enzymes,
      [
        cutIdIn(enzymes, 200, ENCLOSING_RESIDUES, "circular"),
        cutIdIn(enzymes, 300, ENCLOSING_RESIDUES, "circular"),
      ],
    );

    expect(analysis.refusal).toBeNull();
    expect(analysis.features).toEqual({ kept: 1, dropped: 1 });
    expect(analysis.payload?.features?.map((feature) => feature.id)).toEqual(["feature-enclosing"]);
  });
});
