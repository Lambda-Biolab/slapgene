import { describe, expect, it } from "vitest";

import {
  parseRepositoryCapabilities,
  PRESERVATION_FEATURES,
  type RepositoryCapabilities,
} from "@slapgene/core";

import {
  EMBL_CAPABILITIES,
  FASTA_CAPABILITIES,
  FASTQ_CAPABILITIES,
  GENBANK_CAPABILITIES,
  SNAPGENE_CAPABILITIES,
} from "../src/capabilities.js";

function declared(capabilities: RepositoryCapabilities): string[] {
  return [...capabilities.preserves, ...capabilities.omissions.map((omission) => omission.feature)];
}

describe("format preservation contracts", () => {
  it("declares every core preservation category for SnapGene", () => {
    const parsed = parseRepositoryCapabilities(SNAPGENE_CAPABILITIES);
    expect(parsed.ok).toBe(true);
    expect(new Set(declared(SNAPGENE_CAPABILITIES))).toEqual(new Set(PRESERVATION_FEATURES));
    expect(declared(SNAPGENE_CAPABILITIES)).toHaveLength(PRESERVATION_FEATURES.length);
  });

  it("declares every core preservation category for GenBank", () => {
    const parsed = parseRepositoryCapabilities(GENBANK_CAPABILITIES);
    expect(parsed.ok).toBe(true);
    expect(new Set(declared(GENBANK_CAPABILITIES))).toEqual(new Set(PRESERVATION_FEATURES));
    expect(declared(GENBANK_CAPABILITIES)).toHaveLength(PRESERVATION_FEATURES.length);
  });

  it("declares native History read-only and keeps write refusal explicit", () => {
    const snapgeneHistory = SNAPGENE_CAPABILITIES.omissions.find(
      (omission) => omission.feature === "history",
    );
    const genbankHistory = GENBANK_CAPABILITIES.omissions.find(
      (omission) => omission.feature === "history",
    );
    expect(SNAPGENE_CAPABILITIES.preserves).not.toContain("history");
    expect(snapgeneHistory?.reason).toContain("decoded read-only");
    expect(snapgeneHistory?.reason).toContain("0x07");
    expect(snapgeneHistory?.reason).toContain("0x0B");
    expect(snapgeneHistory?.reason).toContain("intermediate snapshots become unavailable");
    expect(snapgeneHistory?.reason).toContain("missing or corrupt source snapshot");
    expect(snapgeneHistory?.reason).toContain("derived from tree depth");
    expect(snapgeneHistory?.reason).toContain("history-write-unsupported");
    expect(snapgeneHistory?.reason).not.toContain("never imported");
    expect(genbankHistory?.reason).toContain("R3b");
  });

  it("does not overclaim methylation or primer round-trip for GenBank", () => {
    expect(
      GENBANK_CAPABILITIES.omissions.some((omission) => omission.feature === "methylation"),
    ).toBe(true);
    expect(
      GENBANK_CAPABILITIES.omissions.some((omission) => omission.feature === "primer-ids"),
    ).toBe(true);
  });

  it("declares every core preservation category for FASTA, FASTQ and EMBL", () => {
    for (const capabilities of [FASTA_CAPABILITIES, FASTQ_CAPABILITIES, EMBL_CAPABILITIES]) {
      const parsed = parseRepositoryCapabilities(capabilities);
      expect(parsed.ok).toBe(true);
      expect(new Set(declared(capabilities))).toEqual(new Set(PRESERVATION_FEATURES));
      expect(declared(capabilities)).toHaveLength(PRESERVATION_FEATURES.length);
    }
  });

  it("names the expected flat-file omissions explicitly", () => {
    for (const capabilities of [FASTA_CAPABILITIES, FASTQ_CAPABILITIES, EMBL_CAPABILITIES]) {
      for (const feature of ["history", "primer-ids", "methylation", "edit-markers"]) {
        const omission = capabilities.omissions.find((entry) => entry.feature === feature);
        expect(omission?.reason.length ?? 0).toBeGreaterThan(10);
      }
    }
  });

  it("preserves the FASTA/FASTQ metadata and EMBL qualifier and feature identity", () => {
    expect(FASTA_CAPABILITIES.preserves).toContain("unknown-metadata");
    expect(FASTQ_CAPABILITIES.preserves).toContain("unknown-metadata");
    expect(EMBL_CAPABILITIES.preserves).toEqual(
      expect.arrayContaining(["feature-ids", "qualifiers", "unknown-metadata"]),
    );
  });
});
