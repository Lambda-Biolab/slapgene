import type { MoleculeDocument, ScienceEngine } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  GEL_LABEL_GUTTER,
  GEL_LANE_GAP,
  GEL_LANE_WIDTH,
  GEL_MIGRATION_HEIGHT,
  GEL_MIGRATION_TOP,
  GEL_RIGHT_GUTTER,
  buildGelLayout,
  buildGelCollectionLayout,
  computeGel,
  computeGelCollection,
  defaultGelTopology,
  gelBandThickness,
  gelCollectionLayout,
  pcrAmpliconSpan,
  type GelRequest,
} from "../../src/renderer/src/gel-model";
import { assertDefined, assertOk } from "./helpers/assertions";

const ENGINE = createSlapGeneScienceEngine();

/** 26 bp circular molecule with one EcoRI and one BamHI site. */
const TWO_SITE_RESIDUES = "AAAAGAATTCAAAAAGGATCCAAAAA";

/**
 * 2600 bp circular molecule whose EcoRI/BamHI digest gives 1006 and 1594 bp.
 * Both bands sit inside the 1 kb ladder's shared range, so a buffer change moves
 * them without either position being clamped to the `[0, 1]` endpoints.
 */
const BUFFER_RESIDUES = "A".repeat(1000) + "GAATTC" + "A".repeat(1000) + "GGATCC" + "A".repeat(588);

/** A linear template with one forward site and one reverse site 10 bp apart. */
const PCR_FORWARD = "ACGTACGTACGTACGTACGT";
/** Palindromic, so the template stores the reverse primer's own sequence. */
const PCR_REVERSE = "AAAACCCCGGGGTTTT";
const PCR_TEMPLATE = "AAAA" + PCR_FORWARD + "C".repeat(10) + PCR_REVERSE + "GGGG";
const PCR_PRODUCT_LENGTH = PCR_FORWARD.length + 10 + PCR_REVERSE.length;
/** Twenty thymines: no exact site on the PCR template. */
const NON_ANNEALING_PRIMER = "T".repeat(20);

function dnaDocument(
  residues: string,
  topology: "linear" | "circular" = "circular",
  molecule: "dna" | "rna" | "protein" = "dna",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-gel",
    revision: 0,
    name: "pGEL",
    molecule,
    topology,
    strandedness: "double",
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function request(overrides: Partial<GelRequest> = {}): GelRequest {
  return {
    document: dnaDocument(TWO_SITE_RESIDUES),
    enzymeNames: [],
    ladderName: "1 kb DNA Ladder",
    agarosePercent: 0.8,
    topology: "linear",
    buffer: "TBE",
    ...overrides,
  };
}

function band(size: number, position: number) {
  return { size, position, topology: "linear" as const };
}

describe("defaultGelTopology", () => {
  it("follows the document topology and falls back to linear without one", () => {
    expect(defaultGelTopology(dnaDocument("AAAAGAATTCAAAAAGGATCCAAAAA"))).toBe("supercoiled");
    expect(defaultGelTopology(dnaDocument("AAAAGAATTCAAAAAGGATCCAAAAA", "linear"))).toBe("linear");
    expect(defaultGelTopology(null)).toBe("linear");
  });
});

describe("gel view model geometry", () => {
  it("marks the well then migrates downward with the science position", () => {
    const layout = buildGelLayout([band(2000, 0), band(1000, 0.25), band(500, 0.5)], null, {
      sampleName: "sample",
      ladderName: null,
    });
    const sample = layout.lanes[0];
    expect(sample?.id).toBe("sample");
    expect(sample?.bands.map((entry) => entry.position)).toEqual([0, 0.25, 0.5]);
    expect(sample?.bands.map((entry) => entry.y)).toEqual([
      GEL_MIGRATION_TOP,
      GEL_MIGRATION_TOP + 0.25 * GEL_MIGRATION_HEIGHT,
      GEL_MIGRATION_TOP + 0.5 * GEL_MIGRATION_HEIGHT,
    ]);
  });

  it("places the ladder and the sample on one shared scale", () => {
    const layout = buildGelLayout(
      [band(1000, 0.4)],
      { name: "1 kb DNA Ladder", bands: [band(1000, 0.4), band(500, 0.7)] },
      { sampleName: "sample", ladderName: "1 kb DNA Ladder" },
    );
    const ladder = assertDefined(layout.lanes[0], "ladder lane");
    const sample = assertDefined(layout.lanes[1], "sample lane");
    expect(ladder.id).toBe("ladder");
    expect(ladder.x).toBe(GEL_LABEL_GUTTER);
    expect(sample.x).toBe(GEL_LABEL_GUTTER + GEL_LANE_WIDTH + GEL_LANE_GAP);
    const ladderBand = assertDefined(ladder.bands[0], "ladder band");
    const sampleBand = assertDefined(sample.bands[0], "sample band");
    expect(ladderBand.y).toBe(sampleBand.y);
    expect(ladderBand.label).toBe("1,000 bp");
    expect(assertDefined(ladder.bands[1], "second ladder band").label).toBe("500 bp");
  });

  it("labels only bands at or above the readable threshold", () => {
    const layout = buildGelLayout([band(10000, 0.05), band(500, 0.2), band(499, 0.6)], null, {
      sampleName: "sample",
      ladderName: null,
    });
    expect(layout.labelThreshold).toBe(500);
    expect(layout.lanes[0]?.bands.map((entry) => entry.label)).toEqual([
      "10,000 bp",
      "500 bp",
      null,
    ]);
  });

  it("packs labels so neighbours closer than the minimum gap are not overprinted", () => {
    const layout = buildGelLayout([band(2000, 0.2), band(1900, 0.21), band(1000, 0.4)], null, {
      sampleName: "sample",
      ladderName: null,
      labelThreshold: 0,
    });
    expect(layout.lanes[0]?.bands.map((entry) => entry.label)).toEqual([
      "2,000 bp",
      null,
      "1,000 bp",
    ]);
  });

  it("thickens larger fragments within fixed bounds", () => {
    expect(gelBandThickness(50)).toBeLessThan(gelBandThickness(5000));
    expect(gelBandThickness(1)).toBeGreaterThanOrEqual(1.5);
    expect(gelBandThickness(1_000_000_000)).toBeLessThanOrEqual(6.5);
  });

  it("lists sample fragments in digest order with their whole-percent share", () => {
    const layout = buildGelLayout([band(25, 0.9), band(75, 0.3)], null, {
      sampleName: "sample",
      ladderName: null,
    });
    expect(layout.fragments).toEqual([
      { index: 1, size: 25, share: 25 },
      { index: 2, size: 75, share: 75 },
    ]);
  });
});

describe("gel science composition", () => {
  it("leaves an unselected document uncut instead of calling the digest", async () => {
    const outcome = await computeGel(ENGINE, request());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.siteCount).toBe(0);
    expect(outcome.layout.fragments.map((row) => row.size)).toEqual([TWO_SITE_RESIDUES.length]);
  });

  it("digests the document with the real science operation", async () => {
    const outcome = await computeGel(ENGINE, request({ enzymeNames: ["EcoRI", "BamHI"] }));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.enzymeNames).toEqual(["EcoRI", "BamHI"]);
    expect(outcome.siteCount).toBe(2);
    expect(outcome.layout.fragments.map((row) => row.size)).toEqual([11, 15]);
    expect(outcome.layout.lanes.map((lane) => lane.id)).toEqual(["ladder", "sample"]);
    expect(outcome.layout.lanes[1]?.bands).toHaveLength(2);
    expect(outcome.layout.lanes[0]?.bands).toHaveLength(10);
  });

  it("forwards the chosen buffer unchanged to gel-simulation", async () => {
    const base = createSlapGeneScienceEngine();
    const sent: (string | undefined)[] = [];
    const engine: ScienceEngine = {
      id: base.id,
      version: base.version,
      capabilities: () => base.capabilities(),
      run: async (scienceRequest) => {
        if (scienceRequest.operation === "gel-simulation") {
          sent.push((scienceRequest.parameters as { buffer?: string }).buffer);
        }
        return base.run(scienceRequest);
      },
    };
    const outcome = await computeGel(engine, request({ buffer: "TAE" }));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.buffer).toBe("TAE");
    expect(sent).toEqual(["TAE"]);
  });

  it("keeps TBE band positions unchanged from the pre-buffer model", async () => {
    const outcome = await computeGel(
      ENGINE,
      request({
        document: dnaDocument(BUFFER_RESIDUES),
        enzymeNames: ["EcoRI", "BamHI"],
      }),
    );
    assertOk(outcome);
    expect(
      assertDefined(outcome.layout.lanes[1], "sample lane").bands.map((band) => [
        band.size,
        band.position,
        band.y,
      ]),
    ).toEqual([
      [1006, 0.934, 304.125],
      [1594, 0.747, 247.985],
    ]);
  });

  it("moves band positions with TAE while the band count stays the same", async () => {
    const enzymes = ["EcoRI", "BamHI"];
    const document = dnaDocument(BUFFER_RESIDUES);
    const tbe = await computeGel(ENGINE, request({ document, enzymeNames: enzymes }));
    const tae = await computeGel(
      ENGINE,
      request({ document, enzymeNames: enzymes, buffer: "TAE" }),
    );
    assertOk(tbe);
    assertOk(tae);
    const tbeBands = assertDefined(tbe.layout.lanes[1], "TBE sample lane").bands;
    const taeBands = assertDefined(tae.layout.lanes[1], "TAE sample lane").bands;
    expect(taeBands.map((band) => band.size)).toEqual(tbeBands.map((band) => band.size));
    expect(taeBands).toHaveLength(tbeBands.length);
    tbeBands.forEach((band, index) => {
      expect(assertDefined(taeBands[index], "TAE band").position).toBeLessThan(band.position);
    });
    const tbeLarge = assertDefined(
      tbeBands.find((band) => band.size === 1594),
      "TBE 1594 bp band",
    );
    const taeLarge = assertDefined(
      taeBands.find((band) => band.size === 1594),
      "TAE 1594 bp band",
    );
    expect(tbeLarge.position).toBeCloseTo(0.747, 3);
    expect(taeLarge.position).toBeCloseTo(0.676, 3);
    expect(tbeLarge.position - taeLarge.position).toBeGreaterThan(0.05);
  });

  it("moves band positions when the agarose percentage changes", async () => {
    const loose = await computeGel(ENGINE, request({ enzymeNames: ["EcoRI", "BamHI"] }));
    const tight = await computeGel(
      ENGINE,
      request({ enzymeNames: ["EcoRI", "BamHI"], agarosePercent: 1.5 }),
    );
    assertOk(loose);
    assertOk(tight);
    const looseLarge = assertDefined(loose.layout.fragments[1], "loose large fragment");
    const tightLarge = assertDefined(tight.layout.fragments[1], "tight large fragment");
    expect(tightLarge.size).toBe(looseLarge.size);
    const looseBand = assertDefined(
      assertDefined(loose.layout.lanes[1], "loose sample lane").bands[1],
      "loose band",
    );
    const tightBand = assertDefined(
      assertDefined(tight.layout.lanes[1], "tight sample lane").bands[1],
      "tight band",
    );
    expect(tightBand.position).toBeLessThan(looseBand.position);
    expect(tightBand.y).toBeLessThan(looseBand.y);
  });

  it("refuses an agarose percentage outside the model range by name", async () => {
    const tooHigh = await computeGel(ENGINE, request({ agarosePercent: 3 }));
    expect(tooHigh.ok).toBe(false);
    if (tooHigh.ok) return;
    expect(tooHigh.code).toBe("science.gel.agarose-out-of-range");
    expect(tooHigh.message).toContain("0.5-2");

    const tooLow = await computeGel(ENGINE, request({ agarosePercent: 0.4 }));
    expect(tooLow.ok).toBe(false);
    if (tooLow.ok) return;
    expect(tooLow.code).toBe("science.gel.agarose-out-of-range");
  });

  it("refuses a topology the gel model does not implement", async () => {
    const outcome = await computeGel(ENGINE, request({ topology: "circular" }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gel.unknown-topology");
  });

  it("refuses a non-DNA document instead of simulating it", async () => {
    const outcome = await computeGel(
      ENGINE,
      request({ document: dnaDocument("ACGU", "linear", "rna") }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("gel.unsupported-molecule");
  });

  it("refuses an unknown ladder by name", async () => {
    const outcome = await computeGel(ENGINE, request({ ladderName: "Imaginary Marker" }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("gel.unknown-ladder");
  });
});

describe("gel collection layout (analysis document)", () => {
  const source = {
    name: "pGEL",
    residues: TWO_SITE_RESIDUES,
    topology: "circular" as const,
  };

  it("labels only the marker lane in kb and drops the removed name baseline", () => {
    const layout = buildGelCollectionLayout([
      {
        id: "marker",
        label: "1 kb DNA Ladder",
        marker: true,
        topology: null,
        bands: [band(1000, 0.2), band(500, 0.6)],
        spans: [null, null],
        fragments: [],
      },
      {
        id: "lane-1",
        label: "sample",
        marker: false,
        topology: "linear",
        bands: [band(1000, 0.2), band(500, 0.6)],
        spans: [null, null],
        fragments: [],
      },
    ]);
    expect(layout.lanes[0]?.bands.map((entry) => entry.label)).toEqual(["1.0", "0.5"]);
    expect(layout.lanes[1]?.bands.map((entry) => entry.label)).toEqual([null, null]);
    expect(layout).not.toHaveProperty("laneLabelY");
  });

  it("simulates each sample lane and labels an uncut circular lane supercoiled", async () => {
    const outcome = await computeGelCollection(ENGINE, {
      lanes: [
        { id: "lane-1", label: "uncut", source, mode: "uncut", enzymes: [] },
        {
          id: "lane-2",
          label: "EcoRI + BamHI",
          source,
          mode: "digest",
          enzymes: ["EcoRI", "BamHI"],
        },
      ],
      ladderName: "1 kb DNA Ladder",
      agarosePercent: 0.8,
      buffer: "TBE",
    });
    assertOk(outcome);
    expect(outcome.lanes).toHaveLength(2);
    const uncut = assertDefined(outcome.lanes[0], "uncut lane");
    const digest = assertDefined(outcome.lanes[1], "digest lane");
    expect(uncut.topology).toBe("supercoiled");
    expect(uncut.bands.map((entry) => entry.size)).toEqual([TWO_SITE_RESIDUES.length]);
    expect(digest.topology).toBe("linear");
    expect(digest.siteCount).toBe(2);
    expect(digest.fragments.reduce((sum, row) => sum + row.size, 0)).toBe(TWO_SITE_RESIDUES.length);
    // A band keeps the science digest span it came from; an uncut band has no
    // fragment boundary to draw.
    expect(uncut.spans).toEqual([null]);
    expect(digest.spans).toHaveLength(2);
    for (const span of digest.spans) {
      const resolved = assertDefined(span, "digest split span");
      expect(resolved.end).toBeGreaterThan(resolved.start);
    }
    expect(
      digest.spans.reduce((sum, span) => {
        const resolved = assertDefined(span, "digest split span");
        return sum + (resolved.end - resolved.start);
      }, 0),
    ).toBe(TWO_SITE_RESIDUES.length);

    const layout = gelCollectionLayout(outcome);
    expect(layout.lanes).toHaveLength(3);
    const marker = assertDefined(layout.lanes[0], "marker lane");
    const firstSample = assertDefined(layout.lanes[1], "first sample lane");
    const secondSample = assertDefined(layout.lanes[2], "second sample lane");
    expect(marker.marker).toBe(true);
    expect(assertDefined(firstSample.bands[0], "uncut band").span).toBeNull();
    expect(assertDefined(secondSample.bands[0], "digest band").span).toEqual(digest.spans[0]);
    expect(firstSample.x).toBeLessThan(secondSample.x);
    expect(layout.width).toBe(
      GEL_LABEL_GUTTER + 3 * GEL_LANE_WIDTH + 2 * GEL_LANE_GAP + GEL_RIGHT_GUTTER,
    );
  });

  it("refuses an unknown ladder by its documented name", async () => {
    const outcome = await computeGelCollection(ENGINE, {
      lanes: [{ id: "lane-1", label: "sample", source, mode: "uncut", enzymes: [] }],
      ladderName: "Imaginary Marker",
      agarosePercent: 0.8,
      buffer: "TBE",
    });
    expect(outcome).toMatchObject({ ok: false, code: "gel.unknown-ladder" });
  });

  it("refuses an enzyme outside the catalogue instead of drawing the lane uncut", async () => {
    const outcome = await computeGelCollection(ENGINE, {
      lanes: [
        {
          id: "lane-1",
          label: "unknown enzyme",
          source,
          mode: "digest",
          enzymes: ["NotAnEnzyme"],
        },
      ],
      ladderName: "1 kb DNA Ladder",
      agarosePercent: 0.8,
      buffer: "TBE",
    });
    expect(outcome).toMatchObject({ ok: false, code: "gel.unknown-enzyme" });
  });

  it("runs a digest lane with no enzyme as uncut instead of refusing it", async () => {
    const outcome = await computeGelCollection(ENGINE, {
      lanes: [
        {
          id: "lane-1",
          label: "digest without enzyme",
          source,
          mode: "digest",
          enzymes: [],
        },
      ],
      ladderName: "1 kb DNA Ladder",
      agarosePercent: 0.8,
      buffer: "TBE",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // The circular source is uncut, so it is supercoiled with one full-length
    // band and no fragment boundary to highlight.
    expect(outcome.lanes[0]?.topology).toBe("supercoiled");
    expect(outcome.lanes[0]?.bands.map((entry) => entry.size)).toEqual([TWO_SITE_RESIDUES.length]);
    expect(outcome.lanes[0]?.spans).toEqual([null]);
    expect(outcome.lanes[0]?.siteCount).toBe(0);
  });

  it("refuses a PCR lane with no pair instead of drawing it as an uncut band", async () => {
    const outcome = await computeGelCollection(ENGINE, {
      lanes: [{ id: "lane-1", label: "PCR", source, mode: "pcr", enzymes: [] }],
      ladderName: "1 kb DNA Ladder",
      agarosePercent: 0.8,
      buffer: "TBE",
    });
    expect(outcome).toMatchObject({ ok: false, code: "gel.pcr-without-primers" });
  });

  it("draws one amplicon band from the science PCR operation", async () => {
    const forward = { name: "Forward", sequence: PCR_FORWARD };
    const reverse = { name: "Reverse", sequence: PCR_REVERSE };
    const outcome = await computeGelCollection(ENGINE, {
      lanes: [
        {
          id: "lane-1",
          label: "PCR",
          source: {
            name: "template",
            residues: PCR_TEMPLATE,
            topology: "linear",
            primers: [forward, reverse],
          },
          mode: "pcr",
          enzymes: [],
          pcr: { forward, reverse },
        },
      ],
      ladderName: "1 kb DNA Ladder",
      agarosePercent: 0.8,
      buffer: "TBE",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.lanes).toHaveLength(1);
    expect(outcome.lanes[0]?.bands.map((entry) => entry.size)).toEqual([PCR_PRODUCT_LENGTH]);
    expect(outcome.lanes[0]?.fragments).toEqual([
      { index: 1, size: PCR_PRODUCT_LENGTH, share: 100 },
    ]);
    // An amplicon is a linear fragment; it never runs supercoiled.
    expect(outcome.lanes[0]?.topology).toBe("linear");
    expect(outcome.lanes[0]?.siteCount).toBe(0);
    // The one band carries the templated amplicon span, not the whole template.
    expect(outcome.lanes[0]?.spans).toEqual([{ start: 4, end: 4 + PCR_PRODUCT_LENGTH }]);
  });

  it("refuses a pair the science rejects, never drawing a band", async () => {
    const forward = { name: "Forward", sequence: PCR_FORWARD };
    const reverse = { name: "Reverse", sequence: NON_ANNEALING_PRIMER };
    const outcome = await computeGelCollection(ENGINE, {
      lanes: [
        {
          id: "lane-1",
          label: "PCR refusal",
          source: {
            name: "template",
            residues: PCR_TEMPLATE,
            topology: "linear",
            primers: [forward, reverse],
          },
          mode: "pcr",
          enzymes: [],
          pcr: { forward, reverse },
        },
      ],
      ladderName: "1 kb DNA Ladder",
      agarosePercent: 0.8,
      buffer: "TBE",
    });
    expect(outcome).toMatchObject({
      ok: false,
      code: "science.pcr.reverse-primer-not-annealed",
    });
    expect(outcome.ok).toBe(false);
  });

  it("drops a zero-length boundary fragment instead of failing the whole gel", async () => {
    const outcome = await computeGelCollection(ENGINE, {
      lanes: [
        {
          id: "lane-1",
          label: "MboI boundary",
          source: {
            name: "boundary",
            residues: "GATC" + "A".repeat(10) + "GATC" + "A".repeat(10),
            topology: "linear",
          },
          mode: "digest",
          enzymes: ["MboI"],
        },
      ],
      ladderName: "1 kb DNA Ladder",
      agarosePercent: 0.8,
      buffer: "TBE",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.lanes[0]?.bands.map((entry) => entry.size)).toEqual([14, 14]);
  });
});

describe("PCR band spans", () => {
  const residues = "A".repeat(20) + "T".repeat(20);

  it("uses the two binding sites the PCR operation reports for a tailed pair", () => {
    expect(
      pcrAmpliconSpan(
        {
          product: "ACGT",
          length: 4,
          annealing: {
            forward: {
              primerLength: 4,
              annealedLength: 2,
              tailLength: 2,
              bindingStart: 3,
              bindingEnd: 5,
            },
            reverse: {
              primerLength: 4,
              annealedLength: 2,
              tailLength: 2,
              bindingStart: 15,
              bindingEnd: 17,
            },
          },
        },
        residues,
        false,
      ),
    ).toEqual({ start: 3, end: 17 });
  });

  it("carries a circular origin-crossing amplicon past the molecule length", () => {
    expect(
      pcrAmpliconSpan(
        {
          product: "ACGT",
          length: 4,
          annealing: {
            forward: {
              primerLength: 4,
              annealedLength: 2,
              tailLength: 2,
              bindingStart: 36,
              bindingEnd: 38,
            },
            reverse: {
              primerLength: 4,
              annealedLength: 2,
              tailLength: 2,
              bindingStart: 5,
              bindingEnd: 7,
            },
          },
        },
        residues,
        true,
      ),
    ).toEqual({ start: 36, end: 47 });
  });

  it("leaves the band unhighlighted when the product cannot be placed", () => {
    expect(pcrAmpliconSpan({ product: "GGGG", length: 4 }, residues, false)).toBeNull();
  });
});
