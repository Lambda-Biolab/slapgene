import type { GelLane, MoleculeDocument } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { describe, expect, it } from "vitest";
import {
  GEL_EMPTY_LANE_BLOCKER_CODE,
  GEL_LANE_COUNT_BLOCKER_CODE,
  GEL_MAX_ENZYME_FIELDS,
  GEL_MAX_PRIMER_FIELDS,
  GEL_PCR_NO_PRIMERS_CODE,
  GEL_SECOND_MARKER_BLOCKER_CODE,
  applyGelEnzymesToAll,
  applyGelPrimersToAll,
  currentGelSourceValue,
  gelEnzymeFields,
  gelLaneFragmentRows,
  gelLaneModePatch,
  gelLanePcrPatch,
  gelLanePrimerChoices,
  gelLaneResultLabel,
  gelLanePreviewDocument,
  gelSequenceChoices,
  gelSourcePrimers,
  gelPrimerPairIssue,
  openSequenceChoices,
  setGelEnzymeSlot,
  setGelPrimerSlot,
} from "../../src/renderer/src/gel-model";

const SOURCE = {
  name: "pGEL",
  residues: "AAAAGAATTCAAAAAGGATCCAAAAA",
  topology: "circular" as const,
};

const OTHER_SOURCE = {
  name: "pOTHER",
  residues: "CCCCGAATTCGGGGG",
  topology: "linear" as const,
};

const FORWARD_PRIMER = { name: "Forward", sequence: "AAAAG" } as const;
const REVERSE_PRIMER = { name: "Reverse", sequence: "GGGAT" } as const;
const PCR_SOURCE = {
  ...SOURCE,
  primers: [FORWARD_PRIMER, REVERSE_PRIMER],
} as const;
const SINGLE_PRIMER_SOURCE = {
  ...SOURCE,
  primers: [FORWARD_PRIMER],
} as const;

const MARKER: GelLane = {
  id: "lane-marker",
  kind: "marker",
  label: "1 kb DNA Ladder",
  source: null,
  mode: "uncut",
  enzymes: [],
};

function sampleLane(id: string, label: string, overrides: Partial<GelLane> = {}): GelLane {
  return {
    id,
    kind: "sample",
    label,
    source: SOURCE,
    mode: "uncut",
    enzymes: [],
    ...overrides,
  };
}

const SAMPLE_A = sampleLane("lane-sample-1", "pGEL");
const SAMPLE_B = sampleLane("lane-sample-2", "pOTHER", { source: OTHER_SOURCE });
const PCR_LANE: GelLane = {
  ...sampleLane("lane-pcr", "pPCR", {
    source: PCR_SOURCE,
    mode: "pcr",
    pcr: { forward: FORWARD_PRIMER, reverse: REVERSE_PRIMER },
  }),
};
const LANES: readonly GelLane[] = [MARKER, SAMPLE_A, SAMPLE_B];

function openDocument(
  documentId: string,
  name: string,
  residues: string,
  options: {
    readonly molecule?: "dna" | "rna" | "protein";
    readonly topology?: "linear" | "circular";
  } = {},
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId,
    name,
    molecule: options.molecule ?? "dna",
    topology: options.topology ?? "circular",
    residues,
    primers: [
      {
        id: "primer-1",
        name: "Forward",
        sequence: "AAAAG",
        notes: "",
        color: null,
        phosphorylated5Prime: false,
        dateAdded: null,
        metadata: {},
      },
      {
        id: "primer-2",
        name: "Reverse",
        sequence: "GGGAT",
        notes: "",
        color: null,
        phosphorylated5Prime: false,
        dateAdded: null,
        metadata: {},
      },
    ],
  });
}

describe("gel source options", () => {
  it("lists the distinct snapshotted sources in lane order", () => {
    const choices = gelSequenceChoices([...LANES, sampleLane("lane-sample-3", "copy")]);
    expect(choices.map((choice) => choice.label)).toEqual(["pGEL (26 bp)", "pOTHER (15 bp)"]);
    expect(choices.map((choice) => choice.group)).toEqual(["gel", "gel"]);
  });

  it("skips a lane with no source", () => {
    const empty: GelLane = { ...SAMPLE_A, id: "lane-empty", source: null };
    expect(gelSequenceChoices([empty, SAMPLE_A]).map((choice) => choice.label)).toEqual([
      "pGEL (26 bp)",
    ]);
  });

  it("lists open DNA documents only and snapshots their primers", () => {
    const choices = openSequenceChoices([
      openDocument("doc-dna", "pOPEN", SOURCE.residues),
      openDocument("doc-rna", "rOPEN", "AAAA", { molecule: "rna" }),
    ]);
    expect(choices).toHaveLength(1);
    expect(choices[0]?.label).toBe("pOPEN (26 bp)");
    expect(choices[0]?.value).toBe("open:doc-dna");
    expect(choices[0]?.source.primers).toEqual([
      { name: "Forward", sequence: "AAAAG" },
      { name: "Reverse", sequence: "GGGAT" },
    ]);
  });

  it("treats a source with different primers as a different choice", () => {
    const choices = gelSequenceChoices([PCR_LANE]);
    expect(currentGelSourceValue(PCR_SOURCE, choices)).toBe("gel:0");
    expect(currentGelSourceValue(SOURCE, choices)).toBe("");
  });

  it("matches the current source by content and falls back to the placeholder", () => {
    const choices = gelSequenceChoices(LANES);
    expect(currentGelSourceValue(SOURCE, choices)).toBe("gel:0");
    expect(currentGelSourceValue(OTHER_SOURCE, choices)).toBe("gel:1");
    expect(currentGelSourceValue({ ...SOURCE, residues: "AAAA" }, choices)).toBe("");
  });
});

describe("gel enzyme fields", () => {
  it("pads a lane to four fields", () => {
    expect(GEL_MAX_ENZYME_FIELDS).toBe(4);
    expect(gelEnzymeFields(SAMPLE_A)).toEqual(["", "", "", ""]);
    expect(gelEnzymeFields({ ...SAMPLE_A, enzymes: ["EcoRI", "BamHI"] })).toEqual([
      "EcoRI",
      "BamHI",
      "",
      "",
    ]);
  });

  it("sets, clears and compacts one slot", () => {
    const first = setGelEnzymeSlot(["", "", "", ""], 0, "EcoRI");
    expect(first).toEqual({ ok: true, enzymes: ["EcoRI"] });
    if (!first.ok) return;
    const second = setGelEnzymeSlot([...first.enzymes, "", "", "", ""], 1, "BamHI");
    expect(second).toEqual({ ok: true, enzymes: ["EcoRI", "BamHI"] });
    if (!second.ok) return;
    const cleared = setGelEnzymeSlot([...second.enzymes, "", ""], 0, "");
    expect(cleared).toEqual({ ok: true, enzymes: ["BamHI"] });
  });

  it("refuses a duplicate and a fifth slot", () => {
    expect(setGelEnzymeSlot(["EcoRI", "", "", ""], 1, "EcoRI")).toEqual({
      ok: false,
      code: "gel.enzyme-duplicate",
      message: "EcoRI is already in this lane",
    });
    const beyond = setGelEnzymeSlot(["EcoRI", "", "", ""], 4, "BamHI");
    expect(beyond.ok).toBe(false);
    if (beyond.ok) return;
    expect(beyond.code).toBe("gel.enzyme-slot-out-of-range");
  });
});

describe("mode switching", () => {
  it("clears enzymes and the pair for uncut, and seeds no enzyme for cut with", () => {
    expect(gelLaneModePatch(PCR_LANE, "uncut")).toEqual({
      mode: "uncut",
      enzymes: [],
      pcr: null,
    });
    expect(gelLaneModePatch(SAMPLE_A, "digest")).toEqual({
      mode: "digest",
      enzymes: [],
      pcr: null,
    });
    // An existing digest list survives a mode round trip; no default is added.
    expect(gelLaneModePatch({ ...SAMPLE_A, enzymes: [] }, "digest").enzymes).toEqual([]);
    expect(
      gelLaneModePatch({ ...SAMPLE_A, enzymes: ["EcoRI", "BamHI"] }, "digest").enzymes,
    ).toEqual(["EcoRI", "BamHI"]);
  });

  it("switches to PCR with the source pair and clears the enzymes", () => {
    const result = gelLanePcrPatch({ ...SAMPLE_A, source: PCR_SOURCE, enzymes: ["EcoRI"] });
    expect(result).toEqual({
      ok: true,
      patch: {
        mode: "pcr",
        enzymes: [],
        pcr: { forward: FORWARD_PRIMER, reverse: REVERSE_PRIMER },
      },
    });
  });

  it("refuses PCR by name when the source carries no pair", () => {
    for (const lane of [SAMPLE_A, { ...SAMPLE_A, source: SINGLE_PRIMER_SOURCE }]) {
      const result = gelLanePcrPatch(lane);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe(GEL_PCR_NO_PRIMERS_CODE);
      expect(result.message).toContain("two primers");
    }
  });

  it("sets one primer and refuses the same primer in both slots", () => {
    const lane = { ...PCR_LANE };
    expect(setGelPrimerSlot(lane, 0, "0")).toEqual({
      ok: true,
      pcr: { forward: FORWARD_PRIMER, reverse: REVERSE_PRIMER },
    });
    const duplicate = setGelPrimerSlot(lane, 0, "1");
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok) return;
    expect(duplicate.code).toBe("gel.primer-duplicate");
    expect(setGelPrimerSlot(lane, 0, "9")).toMatchObject({
      ok: false,
      code: "gel.primer-choice-invalid",
    });
  });
});

describe("apply enzymes to all lanes", () => {
  const selected: GelLane = { ...SAMPLE_A, mode: "digest", enzymes: ["EcoRI", "BamHI"] };

  it("copies the cut-with enzyme list to every sourced sample lane", () => {
    const result = applyGelEnzymesToAll([MARKER, selected, SAMPLE_B], selected.id);
    expect(result.changed).toBe(true);
    expect(result.selectedLaneId).toBe(selected.id);
    const [marker, first, second] = result.lanes;
    expect(marker).toBe(MARKER);
    expect(first).toMatchObject({ mode: "digest", enzymes: ["EcoRI", "BamHI"] });
    expect(second).toMatchObject({ mode: "digest", enzymes: ["EcoRI", "BamHI"] });
    expect(second?.label).toBe("pOTHER");
    expect(second?.source).toEqual(OTHER_SOURCE);
  });

  it("is a no-op when every lane already matches", () => {
    const lanes = [
      MARKER,
      selected,
      { ...SAMPLE_B, mode: "digest" as const, enzymes: ["EcoRI", "BamHI"] },
    ];
    const result = applyGelEnzymesToAll(lanes, selected.id);
    expect(result.changed).toBe(false);
    expect(result.lanes).toEqual(lanes);
  });

  it("refuses without a cut-with selection", () => {
    for (const [lanes, laneId] of [
      [LANES, null],
      [LANES, "lane-marker"],
      [LANES, SAMPLE_B.id],
    ] as const) {
      const result = applyGelEnzymesToAll(lanes, laneId);
      expect(result.changed).toBe(false);
      expect(result.message).toContain("cut-with");
    }
  });

  it("clears a PCR lane's pair when the digest mode replaces it", () => {
    const digestSource = {
      ...SAMPLE_A,
      mode: "digest" as const,
      enzymes: ["EcoRI"],
    };
    const result = applyGelEnzymesToAll([MARKER, digestSource, PCR_LANE], digestSource.id);
    expect(result.changed).toBe(true);
    expect(result.lanes[2]).toMatchObject({
      mode: "digest",
      enzymes: ["EcoRI"],
      pcr: null,
    });
  });
});

describe("primer snapshots", () => {
  it("copies up to two distinct, schema-valid document primers", () => {
    const document = openDocument("doc-1", SOURCE.name, SOURCE.residues);
    expect(gelSourcePrimers(document)).toEqual([
      { name: "Forward", sequence: "AAAAG" },
      { name: "Reverse", sequence: "GGGAT" },
    ]);
  });

  it("skips a duplicate sequence and keeps the core cap", () => {
    const document = openDocument("doc-1", SOURCE.name, SOURCE.residues);
    const first = document.primers[0];
    expect(GEL_MAX_PRIMER_FIELDS).toBe(2);
    expect(first).toBeDefined();
    if (first === undefined) return;
    const duplicated: MoleculeDocument = {
      ...document,
      primers: [...document.primers, { ...first, id: "primer-3", name: "Forward again" }],
    };
    expect(gelSourcePrimers(duplicated).map((primer) => primer.name)).toEqual([
      "Forward",
      "Reverse",
    ]);
    expect(gelSourcePrimers({ ...document, primers: [] })).toEqual([]);
  });
});

describe("apply primers to all lanes", () => {
  it("copies the pair to every lane whose source carries both primers", () => {
    const otherPcr = sampleLane("lane-other-pcr", "pPCR copy", {
      source: PCR_SOURCE,
      mode: "uncut",
    });
    const result = applyGelPrimersToAll([MARKER, PCR_LANE, otherPcr, SAMPLE_B], PCR_LANE.id);
    expect(result.changed).toBe(true);
    expect(result.selectedLaneId).toBe(PCR_LANE.id);
    const [marker, selected, copy, noPrimers] = result.lanes;
    expect(marker).toBe(MARKER);
    expect(selected).toBe(PCR_LANE);
    expect(copy).toMatchObject({
      mode: "pcr",
      enzymes: [],
      pcr: { forward: FORWARD_PRIMER, reverse: REVERSE_PRIMER },
    });
    expect(noPrimers).toBe(SAMPLE_B);
    expect(result.message).toContain("Applied Forward + Reverse to 1 lane");
    expect(result.message).toContain("1 lane has no such primer pair");
  });

  it("is a no-op when no other lane carries the pair", () => {
    const result = applyGelPrimersToAll([MARKER, PCR_LANE, SAMPLE_B], PCR_LANE.id);
    expect(result.changed).toBe(false);
    expect(result.lanes).toEqual([MARKER, PCR_LANE, SAMPLE_B]);
    expect(result.message).toContain("No other lane carries both primers");
    expect(result.message).toContain("left unchanged");
  });

  it("refuses without a PCR selection", () => {
    for (const [lanes, laneId] of [
      [LANES, null],
      [LANES, "lane-marker"],
      [LANES, SAMPLE_B.id],
    ] as const) {
      const result = applyGelPrimersToAll(lanes, laneId);
      expect(result.changed).toBe(false);
      expect(result.message).toContain("PCR lane");
    }
  });
});

describe("lane result label and fragment rows", () => {
  it("names the enzymes, the PCR pair, the empty digest and uncut", () => {
    expect(gelLaneResultLabel({ ...SAMPLE_A, mode: "digest", enzymes: ["EcoRI", "BamHI"] })).toBe(
      "EcoRI + BamHI",
    );
    expect(gelLaneResultLabel(PCR_LANE)).toBe("Forward + Reverse");
    expect(gelLaneResultLabel({ ...SAMPLE_A, mode: "digest", enzymes: [] })).toBe(
      "No enzyme chosen",
    );
    expect(gelLaneResultLabel(SAMPLE_A)).toBe("Uncut");
    expect(gelLaneResultLabel(MARKER)).toBe("1 kb DNA Ladder");
    expect(gelLaneResultLabel({ ...SAMPLE_A, source: null })).toBe("No source");
  });

  it("numbers fragment rows by descending size and keeps the band index", () => {
    const digest = { ...SAMPLE_A, mode: "digest" as const, enzymes: ["EcoRI", "BamHI"] };
    expect(gelLaneFragmentRows(digest, [2665, 21])).toEqual([
      { bandIndex: 0, size: 2665 },
      { bandIndex: 1, size: 21 },
    ]);
    expect(gelLaneFragmentRows(digest, [21, 2665])).toEqual([
      { bandIndex: 1, size: 2665 },
      { bandIndex: 0, size: 21 },
    ]);
    expect(gelLaneFragmentRows(PCR_LANE, [60])).toEqual([{ bandIndex: 0, size: 60 }]);
  });

  it("has no rows for an uncut, empty-digest or marker lane or a pending layout", () => {
    expect(gelLaneFragmentRows(SAMPLE_A, [2686])).toEqual([]);
    expect(gelLaneFragmentRows({ ...SAMPLE_A, mode: "digest", enzymes: [] }, [2686])).toEqual([]);
    expect(gelLaneFragmentRows(MARKER, [1000])).toEqual([]);
    expect(gelLaneFragmentRows({ ...SAMPLE_A, mode: "digest", enzymes: ["EcoRI"] }, null)).toEqual(
      [],
    );
  });
});

describe("lane preview", () => {
  it("uses the open document when the snapshot matches it", () => {
    const document = openDocument("doc-1", SOURCE.name, SOURCE.residues);
    const preview = gelLanePreviewDocument(SAMPLE_A, [document]);
    expect(preview?.fromOpenDocument).toBe(true);
    expect(preview?.document).toBe(document);
  });

  it("projects the snapshot when the source document is closed", () => {
    const preview = gelLanePreviewDocument(SAMPLE_A, []);
    expect(preview?.fromOpenDocument).toBe(false);
    expect(preview?.document.residues).toBe(SOURCE.residues);
    expect(preview?.document.topology).toBe(SOURCE.topology);
    expect(preview?.document.features).toEqual([]);
    expect(preview?.document.primers).toEqual([]);
  });

  it("has no preview for the marker or a lane without a source", () => {
    expect(gelLanePreviewDocument(MARKER, [])).toBeNull();
    expect(gelLanePreviewDocument({ ...SAMPLE_A, source: null }, [])).toBeNull();
  });

  it("lists the primers snapshotted with the lane, with or without an open document", () => {
    expect(gelLanePrimerChoices(PCR_LANE).map((primer) => primer.name)).toEqual([
      "Forward",
      "Reverse",
    ]);
    expect(gelLanePrimerChoices(PCR_LANE)).toEqual([
      { id: "0", name: "Forward", sequence: "AAAAG" },
      { id: "1", name: "Reverse", sequence: "GGGAT" },
    ]);
    expect(gelLanePrimerChoices(SAMPLE_A)).toEqual([]);
    expect(gelLanePrimerChoices(MARKER)).toEqual([]);
  });
});

describe("PCR seam", () => {
  it("validates the pair the science operation would receive", () => {
    expect(gelPrimerPairIssue("", "Reverse")).toContain("both primers");
    expect(gelPrimerPairIssue("Forward", "Forward")).toContain("different");
    expect(gelPrimerPairIssue("Forward", "Reverse")).toBeNull();
  });

  it("names the no-primer reason instead of inventing a band", () => {
    expect(GEL_PCR_NO_PRIMERS_CODE).toBe("gel.pcr-source-primers");
    expect(GEL_EMPTY_LANE_BLOCKER_CODE).toBe("gel.empty-lane-contract");
    expect(GEL_LANE_COUNT_BLOCKER_CODE).toBe("gel.lane-count-contract");
    expect(GEL_SECOND_MARKER_BLOCKER_CODE).toBe("gel.second-marker-contract");
  });
});
