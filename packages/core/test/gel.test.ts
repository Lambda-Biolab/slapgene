import { describe, expect, it } from "vitest";

import {
  GEL_LIMITS,
  documentKind,
  gelDocumentFromDraft,
  isGelDocument,
  isMoleculeDocument,
  parseDocument,
  parseGelDocument,
  type GelLane,
} from "../src/index.js";
import { expectIssue, expectValid, minimalDocument } from "./helpers.js";

const markerLane: GelLane = {
  id: "lane-marker",
  kind: "marker",
  label: "1 kb ladder",
  source: null,
  mode: "uncut",
  enzymes: [],
};

const sampleLane: GelLane = {
  id: "lane-sample-1",
  kind: "sample",
  label: "pUC19 (supercoiled)",
  source: { name: "pUC19", residues: "GAATTCGGATCC", topology: "circular" },
  mode: "digest",
  enzymes: ["EcoRI"],
};

function gelIssues(document: unknown) {
  const parsed = parseGelDocument(document);
  return parsed.ok ? [] : parsed.diagnostics;
}

function gel(overrides: Partial<ReturnType<typeof gelDocumentFromDraft>> = {}) {
  return {
    ...gelDocumentFromDraft({
      documentId: "gel-1",
      name: "Test gel",
      lanes: [markerLane, sampleLane],
      markerLadderId: "1 kb ladder",
      agarosePercent: 0.8,
      buffer: "TBE",
    }),
    ...overrides,
  };
}

describe("GelDocument", () => {
  it("validates a marker plus digest lane payload", () => {
    const document = expectValid(parseGelDocument(gel()));
    expect(document.kind).toBe("gel");
    expect(document.lanes).toHaveLength(2);
    expect(document.lanes[1]?.source?.residues).toBe("GAATTCGGATCC");
    expect(Object.isFrozen(document)).toBe(true);
    expect(Object.isFrozen(document.lanes)).toBe(true);
  });

  it("reports a marker lane that carries a source, mode or enzyme", () => {
    const document = gel({
      lanes: [
        {
          ...markerLane,
          source: { name: "pUC19", residues: "ACGT", topology: "linear" },
          mode: "digest",
          enzymes: ["EcoRI"],
        },
        sampleLane,
      ],
    });
    expectIssue(gelIssues(document), "gel.marker-source");
    expectIssue(gelIssues(document), "gel.marker-mode");
    expectIssue(gelIssues(document), "gel.marker-enzymes");
  });

  it("reports a sample lane without a source", () => {
    const document = gel({
      lanes: [markerLane, { ...sampleLane, source: null }],
    });
    expectIssue(gelIssues(document), "gel.sample-source");
  });

  it("accepts a digest lane without enzymes and still refuses enzymes on an uncut lane", () => {
    const digest = gel({
      lanes: [markerLane, { ...sampleLane, enzymes: [] }],
    });
    expect(gelIssues(digest)).toEqual([]);

    const uncut = gel({
      lanes: [markerLane, { ...sampleLane, mode: "uncut", enzymes: ["EcoRI"] }],
    });
    expectIssue(gelIssues(uncut), "gel.uncut-with-enzymes");
  });

  it("rejects duplicate lane ids and duplicate enzymes", () => {
    const duplicateLane = gel({
      lanes: [markerLane, { ...sampleLane, id: "lane-marker" }],
    });
    expectIssue(gelIssues(duplicateLane), "gel.duplicate-lane-id");

    const duplicateEnzyme = gel({
      lanes: [markerLane, { ...sampleLane, enzymes: ["EcoRI", "EcoRI"] }],
    });
    expectIssue(gelIssues(duplicateEnzyme), "gel.duplicate-enzyme");
  });

  it("bounds the enzyme count at four and the agarose percentage at 0.5-2.0", () => {
    const tooMany = gel({
      lanes: [
        markerLane,
        { ...sampleLane, enzymes: ["EcoRI", "BamHI", "HindIII", "XhoI", "SalI"] },
      ],
    });
    expectIssue(gelIssues(tooMany), "schema.too_big");

    expectIssue(gelIssues(gel({ agarosePercent: 0.4 })), "schema.too_small");
    expectIssue(gelIssues(gel({ agarosePercent: 3 })), "schema.too_big");
  });

  it("refuses invalid DNA residues, an empty source and a non-ASCII lane id", () => {
    expectIssue(
      gelIssues(
        gel({
          lanes: [
            markerLane,
            {
              ...sampleLane,
              source: { name: "bad", residues: "ACGTZ", topology: "linear" },
            },
          ],
        }),
      ),
      "gel.invalid-residues",
    );
    expectIssue(
      gelIssues(
        gel({
          lanes: [
            markerLane,
            { ...sampleLane, source: { name: "empty", residues: "", topology: "linear" } },
          ],
        }),
      ),
      "gel.empty-source",
    );
    expectIssue(
      gelIssues(gel({ lanes: [{ ...markerLane, id: "lane marker" }, sampleLane] })),
      "schema.invalid_format",
    );
  });
});

describe("Document union", () => {
  it("narrows a gel and leaves a molecule document unchanged", () => {
    const molecule = expectValid(parseDocument(minimalDocument()));
    expect(documentKind(molecule)).toBe("molecule");
    expect(isMoleculeDocument(molecule)).toBe(true);
    expect(isGelDocument(molecule)).toBe(false);

    const parsedGel = expectValid(parseDocument(gel()));
    expect(documentKind(parsedGel)).toBe("gel");
    expect(isGelDocument(parsedGel)).toBe(true);
    expect(isMoleculeDocument(parsedGel)).toBe(false);
  });

  it("parses an explicit molecule discriminator without writing it back", () => {
    const input = { ...minimalDocument(), kind: "molecule" };
    const parsed = expectValid(parseDocument(input));
    expect(parsed).not.toHaveProperty("kind");
  });

  it("exposes the documented gel bounds", () => {
    expect(GEL_LIMITS.maxEnzymesPerLane).toBe(4);
    expect(GEL_LIMITS.maxLanes).toBe(12);
  });
});

describe("GelDocument PCR lanes", () => {
  const source = {
    name: "pUC19",
    residues: "AAAGAATTCGGGCCCTTT",
    topology: "circular" as const,
    primers: [
      { name: "F", sequence: "GAATTC" },
      { name: "R", sequence: "GGGCCC" },
    ],
  };
  const pcrLane: GelLane = {
    id: "lane-sample-pcr",
    kind: "sample",
    label: "pUC19 (PCR)",
    source,
    mode: "pcr",
    enzymes: [],
    pcr: {
      forward: { name: "F", sequence: "GAATTC" },
      reverse: { name: "R", sequence: "GGGCCC" },
    },
  };

  it("validates a PCR lane whose primers bind the source", () => {
    const document = expectValid(parseGelDocument(gel({ lanes: [markerLane, pcrLane] })));
    expect(document.lanes[1]?.mode).toBe("pcr");
    expect(document.lanes[1]?.pcr?.forward.name).toBe("F");
    expect(document.lanes[1]?.source?.primers?.map((primer) => primer.sequence)).toEqual([
      "GAATTC",
      "GGGCCC",
    ]);
  });

  it("validates a primer pair that spans the origin of a circular source", () => {
    const originSpanning: GelLane = {
      ...pcrLane,
      id: "lane-sample-origin",
      source: {
        name: "origin",
        residues: "GAATTCAAAGGGCCC",
        topology: "circular",
        primers: [
          { name: "F", sequence: "GGGCCC" },
          { name: "R", sequence: "GAATTC" },
        ],
      },
      pcr: {
        forward: { name: "F", sequence: "GGGCCC" },
        reverse: { name: "R", sequence: "GAATTC" },
      },
    };
    expectValid(parseGelDocument(gel({ lanes: [markerLane, originSpanning] })));
  });

  it("validates a primer site that crosses the origin of a circular source", () => {
    const crossing: GelLane = {
      ...pcrLane,
      id: "lane-sample-crossing",
      source: {
        name: "crossing",
        residues: "AAAGAATTCGGGCCCTTT",
        topology: "circular",
        primers: [
          { name: "F", sequence: "TTTAAA" },
          { name: "R", sequence: "GGGCCC" },
        ],
      },
      pcr: {
        forward: { name: "F", sequence: "TTTAAA" },
        reverse: { name: "R", sequence: "GGGCCC" },
      },
    };
    expectValid(parseGelDocument(gel({ lanes: [markerLane, crossing] })));
  });

  it("refuses a PCR lane without a primer pair", () => {
    const document = gel({
      lanes: [markerLane, { ...pcrLane, pcr: null }],
    });
    expectIssue(gelIssues(document), "gel.pcr-without-primers");
  });

  it("refuses a PCR lane carrying digest enzymes", () => {
    const document = gel({
      lanes: [markerLane, { ...pcrLane, enzymes: ["EcoRI"] }],
    });
    expectIssue(gelIssues(document), "gel.pcr-with-enzymes");
  });

  it("refuses a primer pair that is absent or inverted on the source", () => {
    const absent = gel({
      lanes: [
        markerLane,
        {
          ...pcrLane,
          pcr: {
            forward: { name: "F", sequence: "AAGCTT" },
            reverse: { name: "R", sequence: "GGGCCC" },
          },
        },
      ],
    });
    expectIssue(gelIssues(absent), "gel.primer-not-in-source");

    const inverted = gel({
      lanes: [
        markerLane,
        {
          ...pcrLane,
          source: { ...source, topology: "linear" as const },
          pcr: {
            forward: { name: "F", sequence: "GGGCCC" },
            reverse: { name: "R", sequence: "GAATTC" },
          },
        },
      ],
    });
    expectIssue(gelIssues(inverted), "gel.pcr-pair-inverted");
  });

  it("refuses the same sequence as both primers", () => {
    const document = gel({
      lanes: [
        markerLane,
        {
          ...pcrLane,
          pcr: {
            forward: { name: "F", sequence: "GAATTC" },
            reverse: { name: "R", sequence: "GAATTC" },
          },
        },
      ],
    });
    expectIssue(gelIssues(document), "gel.duplicate-primer");
  });

  it("refuses a duplicate primer in the source snapshot", () => {
    const document = gel({
      lanes: [
        markerLane,
        {
          ...pcrLane,
          source: {
            ...source,
            primers: [
              { name: "F", sequence: "GAATTC" },
              { name: "F2", sequence: "GAATTC" },
            ],
          },
        },
      ],
    });
    expectIssue(gelIssues(document), "gel.duplicate-primer");
  });

  it("refuses a PCR lane whose pair is omitted rather than null", () => {
    const withoutPair: GelLane = {
      id: pcrLane.id,
      kind: pcrLane.kind,
      label: pcrLane.label,
      source: pcrLane.source,
      mode: pcrLane.mode,
      enzymes: pcrLane.enzymes,
    };
    expectIssue(gelIssues(gel({ lanes: [markerLane, withoutPair] })), "gel.pcr-without-primers");
  });

  it("bounds and alphabet-checks primer sequences", () => {
    const withForward = (sequence: string): GelLane => ({
      ...pcrLane,
      pcr: {
        forward: { name: "F", sequence },
        reverse: { name: "R", sequence: "GGGCCC" },
      },
    });
    expectIssue(
      gelIssues(gel({ lanes: [markerLane, withForward("gaattc")] })),
      "schema.invalid_format",
    );
    expectIssue(
      gelIssues(gel({ lanes: [markerLane, withForward("GAATTZ")] })),
      "schema.invalid_format",
    );
    expectIssue(
      gelIssues(
        gel({
          lanes: [markerLane, withForward("A".repeat(GEL_LIMITS.maxPrimerLength + 1))],
        }),
      ),
      "schema.too_big",
    );
  });

  it("refuses a primer pair on a marker or a non-PCR lane", () => {
    const marker = gel({
      lanes: [{ ...markerLane, pcr: pcrLane.pcr ?? null }, sampleLane],
    });
    expectIssue(gelIssues(marker), "gel.marker-pcr");

    const digest = gel({
      lanes: [markerLane, { ...sampleLane, pcr: pcrLane.pcr ?? null }],
    });
    expectIssue(gelIssues(digest), "gel.pcr-on-non-pcr-lane");
  });

  it("keeps a source without the primers field readable", () => {
    const parsed = expectValid(
      parseGelDocument(
        gel({
          lanes: [
            markerLane,
            {
              id: "lane-old",
              kind: "sample",
              label: "old",
              source: { name: "old", residues: "ACGT", topology: "linear" },
              mode: "uncut",
              enzymes: [],
            },
          ],
        }),
      ),
    );
    expect(parsed.lanes[1]?.source?.primers).toBeUndefined();
    expect(parsed.lanes[1]?.pcr).toBeUndefined();
  });

  it("bounds the source's primer snapshot at two", () => {
    const document = gel({
      lanes: [
        markerLane,
        {
          ...pcrLane,
          source: {
            ...source,
            primers: [
              { name: "F", sequence: "GAATTC" },
              { name: "R", sequence: "GGGCCC" },
              { name: "X", sequence: "AAGCTT" },
            ],
          },
        },
      ],
    });
    expectIssue(gelIssues(document), "schema.too_big");
  });
});
