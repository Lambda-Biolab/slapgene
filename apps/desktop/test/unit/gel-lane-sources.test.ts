import { GEL_LIMITS, moleculeDocumentFromDraft, type GelLane } from "@slapgene/core";
import { describe, expect, it } from "vitest";
import {
  GEL_BROWSE_SOURCE_VALUE,
  GEL_PCR_NO_PRIMERS_MESSAGE,
  GEL_SOURCE_NOT_DNA_CODE,
  GEL_SOURCE_NO_RESIDUES_CODE,
  GEL_SOURCE_TOO_LARGE_CODE,
  gelLaneSource,
  gelLaneSourcePatch,
  gelSourceFromDocument,
  recentSourceId,
  recentSourceValue,
  sameGelLaneSource,
} from "../../src/renderer/src/gel-model";

const RESIDUES = "AAAAGAATTCAAAAAGGATCCAAAAA";

function document(
  options: {
    readonly documentId?: string;
    readonly name?: string;
    readonly molecule?: "dna" | "rna" | "protein";
    readonly topology?: "linear" | "circular";
    readonly residues?: string;
    readonly primers?: readonly { readonly name: string; readonly sequence: string }[];
  } = {},
) {
  const primers = (options.primers ?? []).map((primer, index) => ({
    id: `primer-${String(index + 1)}`,
    name: primer.name,
    sequence: primer.sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  }));
  return moleculeDocumentFromDraft({
    documentId: options.documentId ?? "doc-source",
    name: options.name ?? "pSOURCE",
    molecule: options.molecule ?? "dna",
    topology: options.topology ?? "circular",
    residues: options.residues ?? RESIDUES,
    primers,
  });
}

const FORWARD = { name: "Forward", sequence: "AAAAG" } as const;
const REVERSE = { name: "Reverse", sequence: "GGGAT" } as const;

const SOURCE = {
  name: "pSOURCE",
  residues: RESIDUES,
  topology: "circular" as const,
  primers: [] as const,
};

function lane(
  options: {
    readonly id?: string;
    readonly label?: string;
    readonly source?: GelLane["source"];
    readonly mode?: GelLane["mode"];
    readonly pcr?: GelLane["pcr"];
  } = {},
): GelLane {
  return {
    id: options.id ?? "lane-sample-1",
    kind: "sample",
    label: options.label ?? "pSOURCE",
    source: options.source ?? SOURCE,
    mode: options.mode ?? "uncut",
    enzymes: [],
    pcr: options.pcr ?? null,
  };
}

describe("gel lane source snapshot", () => {
  it("copies the name, residues and topology the creation dialog snapshots", () => {
    const source = gelLaneSource(document({ topology: "linear" }));
    expect(source).toEqual({
      name: "pSOURCE",
      residues: RESIDUES,
      topology: "linear",
      primers: [],
    });
  });

  it("keeps at most two distinct, schema-valid primers", () => {
    const source = gelLaneSource(
      document({
        primers: [
          FORWARD,
          // A duplicate sequence is not a second primer for a PCR pair.
          { name: "Forward again", sequence: FORWARD.sequence },
          { name: "Lower case", sequence: "aaaat" },
          REVERSE,
          { name: "Third", sequence: "TTTTC" },
        ],
      }),
    );
    expect(source.primers).toEqual([FORWARD, REVERSE]);
  });

  it("takes a picked DNA file with its primers", () => {
    const result = gelSourceFromDocument(document({ primers: [FORWARD, REVERSE] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.source).toEqual({
      name: "pSOURCE",
      residues: RESIDUES,
      topology: "circular",
      primers: [FORWARD, REVERSE],
    });
  });

  it("refuses a molecule that is not DNA by name", () => {
    for (const molecule of ["rna", "protein"] as const) {
      const result = gelSourceFromDocument(
        document({ molecule, name: "pNOTDNA", residues: "AAAA" }),
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe(GEL_SOURCE_NOT_DNA_CODE);
      expect(result.message).toContain("pNOTDNA");
      expect(result.message).toContain(molecule.toUpperCase());
      expect(result.message).toContain("DNA");
    }
  });

  it("refuses a document with no residues", () => {
    const result = gelSourceFromDocument(document({ residues: "" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe(GEL_SOURCE_NO_RESIDUES_CODE);
    expect(result.message).toContain("pSOURCE");
    expect(result.message).toContain("no residues");
  });

  it("refuses residues over the core lane bound, naming the bound", () => {
    const oversized = "A".repeat(GEL_LIMITS.maxLaneResidues + 1);
    const result = gelSourceFromDocument(document({ residues: oversized }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe(GEL_SOURCE_TOO_LARGE_CODE);
    expect(result.message).toContain("1,000,001 bp");
    expect(result.message).toContain("1,000,000 bp");
  });

  it("accepts residues exactly at the bound", () => {
    const result = gelSourceFromDocument(
      document({ residues: "A".repeat(GEL_LIMITS.maxLaneResidues) }),
    );
    expect(result.ok).toBe(true);
  });
});

describe("gel lane source comparison", () => {
  it("matches by content, primers included", () => {
    expect(sameGelLaneSource(SOURCE, { ...SOURCE })).toBe(true);
    expect(sameGelLaneSource(SOURCE, { ...SOURCE, residues: "AAAA" })).toBe(false);
    expect(sameGelLaneSource(SOURCE, { ...SOURCE, primers: [FORWARD] })).toBe(false);
    expect(
      sameGelLaneSource({ ...SOURCE, primers: [FORWARD] }, { ...SOURCE, primers: [FORWARD] }),
    ).toBe(true);
  });

  it("treats two empty sources as equal and an empty one as different", () => {
    expect(sameGelLaneSource(null, null)).toBe(true);
    expect(sameGelLaneSource(null, SOURCE)).toBe(false);
    expect(sameGelLaneSource(SOURCE, null)).toBe(false);
  });
});

describe("gel lane source patch", () => {
  it("commits nothing when the lane already snapshots the source", () => {
    expect(gelLaneSourcePatch(lane(), SOURCE)).toBeNull();
  });

  it("follows the source name when the label still reads as the old source", () => {
    const result = gelLaneSourcePatch(lane(), { ...SOURCE, name: "pNEW" });
    expect(result).not.toBeNull();
    if (result === null) return;
    expect(result.patch.label).toBe("pNEW");
    expect(result.refusal).toBeNull();
  });

  it("keeps a renamed lane label", () => {
    const result = gelLaneSourcePatch(lane({ label: "Lane A" }), { ...SOURCE, name: "pNEW" });
    expect(result?.patch.label).toBe("Lane A");
  });

  it("carries no mode fields on a non-PCR lane", () => {
    const result = gelLaneSourcePatch(lane(), { ...SOURCE, residues: "AAAA" });
    expect(result?.patch).toEqual({
      source: { ...SOURCE, residues: "AAAA" },
      label: "pSOURCE",
    });
  });

  it("normalizes an absent primer list to an empty one", () => {
    const result = gelLaneSourcePatch(lane(), {
      name: "pSOURCE",
      residues: "CCCCAAAA",
      topology: "circular",
    });
    expect(result?.patch.source.primers).toEqual([]);
    const withPrimers = gelLaneSourcePatch(lane({ source: null }), {
      name: "pFRESH",
      residues: "AAAA",
      topology: "linear",
      primers: [],
    });
    expect(withPrimers?.patch.source).toEqual({
      name: "pFRESH",
      residues: "AAAA",
      topology: "linear",
      primers: [],
    });
  });

  it("keeps a PCR lane's pair when the new source carries one", () => {
    const pcrLane = lane({
      mode: "pcr",
      pcr: { forward: FORWARD, reverse: REVERSE },
    });
    const result = gelLaneSourcePatch(pcrLane, {
      ...SOURCE,
      residues: "CCCCGAATTCGGGGG",
      primers: [FORWARD, REVERSE],
    });
    expect(result?.refusal).toBeNull();
    expect(result?.patch.mode).toBe("pcr");
    expect(result?.patch.enzymes).toEqual([]);
    expect(result?.patch.pcr).toEqual({ forward: FORWARD, reverse: REVERSE });
  });

  it("falls back to Uncut by name when the new source has no pair", () => {
    const pcrLane = lane({
      mode: "pcr",
      pcr: { forward: FORWARD, reverse: REVERSE },
    });
    const result = gelLaneSourcePatch(pcrLane, { ...SOURCE, residues: "CCCC" });
    expect(result?.refusal).toBe(GEL_PCR_NO_PRIMERS_MESSAGE);
    expect(result?.patch.mode).toBe("uncut");
    expect(result?.patch.enzymes).toEqual([]);
    expect(result?.patch.pcr).toBeNull();
  });
});

describe("recent-file source values", () => {
  it("round-trips a recent id", () => {
    expect(recentSourceValue("recent-42")).toBe("recent:recent-42");
    expect(recentSourceId(recentSourceValue("recent-42"))).toBe("recent-42");
  });

  it("does not claim the other source values", () => {
    for (const value of [GEL_BROWSE_SOURCE_VALUE, "open:doc-1", "gel:0", "marker", "clear", ""]) {
      expect(recentSourceId(value)).toBeNull();
    }
    expect(recentSourceId("recent:")).toBeNull();
  });
});
