import { readFileSync } from "node:fs";
import path from "node:path";
import type { MethylationFlags, MoleculeDocument } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import {
  METHYLATION_FLAGS,
  buildSetMethylationOperation,
  computeMethylationPreview,
  methylationFlagsEqual,
  methylationFlagsFromDocument,
  methylationGuard,
  methylationSourcesFromFlags,
  toggleMethylationFlag,
} from "../../src/renderer/src/methylation-model";
import { CURATED_ENZYME_CATALOG } from "../../src/renderer/src/enzyme-model";

const ENGINE = createSlapGeneScienceEngine();

const NO_FLAGS: MethylationFlags = { dam: false, dcm: false, ecoki: false };

/** The committed pUC19 reference, read without modifying the fixture. */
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

function document(
  residues: string,
  methylation: MethylationFlags = NO_FLAGS,
  molecule: MoleculeDocument["molecule"] = "dna",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-methylation",
    revision: 0,
    name: "pUC19",
    molecule,
    topology: "circular",
    strandedness: molecule === "dna" ? "double" : "single",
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

describe("methylation flag mapping", () => {
  it("names the science sources in core flag order", () => {
    expect(METHYLATION_FLAGS.map((entry) => entry.key)).toEqual(["dam", "dcm", "ecoki"]);
    expect(METHYLATION_FLAGS.map((entry) => entry.source)).toEqual(["dam", "dcm", "ecoki"]);
    expect(methylationSourcesFromFlags(NO_FLAGS)).toEqual([]);
    expect(methylationSourcesFromFlags({ dam: true, dcm: false, ecoki: false })).toEqual(["dam"]);
    expect(methylationSourcesFromFlags({ dam: true, dcm: true, ecoki: true })).toEqual([
      "dam",
      "dcm",
      "ecoki",
    ]);
    expect(methylationSourcesFromFlags({ dam: false, dcm: false, ecoki: true })).toEqual(["ecoki"]);
  });

  it("copies document flags and toggles one flag without touching the others", () => {
    const source = document(PUC19, { dam: true, dcm: false, ecoki: true });
    expect(methylationFlagsFromDocument(source)).toEqual({
      dam: true,
      dcm: false,
      ecoki: true,
    });
    const toggled = toggleMethylationFlag(source.methylation, "dcm");
    expect(toggled).toEqual({ dam: true, dcm: true, ecoki: true });
    expect(source.methylation).toEqual({ dam: true, dcm: false, ecoki: true });
    expect(toggleMethylationFlag(toggled, "dam")).toEqual({
      dam: false,
      dcm: true,
      ecoki: true,
    });
  });

  it("compares exactly the three modelled flags", () => {
    expect(methylationFlagsEqual(NO_FLAGS, { dam: false, dcm: false, ecoki: false })).toBe(true);
    expect(methylationFlagsEqual(NO_FLAGS, { dam: false, dcm: false, ecoki: true })).toBe(false);
    expect(
      methylationFlagsEqual(
        { dam: true, dcm: true, ecoki: true },
        {
          dam: true,
          dcm: true,
          ecoki: true,
        },
      ),
    ).toBe(true);
  });

  it("builds exactly one set-methylation operation with the new flags", () => {
    const operation = buildSetMethylationOperation({ dam: true, dcm: false, ecoki: true });
    expect(operation).toEqual({
      kind: "set-methylation",
      flags: { dam: true, dcm: false, ecoki: true },
    });
    expect(operation.kind).toBe("set-methylation");
  });

  it("refuses a missing document and a non-DNA document by name", () => {
    expect(methylationGuard(null)).toEqual({
      ok: false,
      code: "no-document",
      message: "Open a DNA document before editing methylation",
    });
    expect(methylationGuard(document("ACGU", NO_FLAGS, "rna"))).toEqual({
      ok: false,
      code: "unsupported-molecule",
      message: "Methylation flags apply to DNA documents; this document is RNA",
    });
    expect(methylationGuard(document(PUC19))).toBeNull();
  });
});

describe("methylation blocked-site preview", () => {
  it("reports no blocked catalog sites when no source is set", async () => {
    const preview = await computeMethylationPreview(ENGINE, document(PUC19), NO_FLAGS);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.catalogSize).toBe(CURATED_ENZYME_CATALOG.length);
    expect(preview.sources).toEqual([]);
    expect(preview.siteCount).toBe(30);
    expect(preview.blockedSiteCount).toBe(0);
    expect(preview.blockedCutCount).toBe(0);
    expect(preview.blockedEnzymes).toEqual([]);
  });

  it("counts the pUC19 sites Dam blocks and names the enzymes", async () => {
    const preview = await computeMethylationPreview(ENGINE, document(PUC19), {
      dam: true,
      dcm: false,
      ecoki: false,
    });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.sources).toEqual(["dam"]);
    expect(preview.siteCount).toBe(30);
    expect(preview.blockedSiteCount).toBe(16);
    expect(preview.blockedCutCount).toBe(16);
    expect(preview.blockedEnzymes).toEqual(["BamHI", "MboI"]);
  });

  it("counts the pUC19 sites Dcm blocks and names the enzyme", async () => {
    const preview = await computeMethylationPreview(ENGINE, document(PUC19), {
      dam: false,
      dcm: true,
      ecoki: false,
    });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.blockedSiteCount).toBe(5);
    expect(preview.blockedCutCount).toBe(5);
    expect(preview.blockedEnzymes).toEqual(["EcoRII"]);
  });

  it("reports no EcoKI-blocked catalog site on pUC19", async () => {
    const preview = await computeMethylationPreview(ENGINE, document(PUC19), {
      dam: false,
      dcm: false,
      ecoki: true,
    });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.blockedSiteCount).toBe(0);
    expect(preview.blockedCutCount).toBe(0);
    expect(preview.blockedEnzymes).toEqual([]);
  });

  it("counts the union of Dam and Dcm blocked sites once", async () => {
    const preview = await computeMethylationPreview(ENGINE, document(PUC19), {
      dam: true,
      dcm: true,
      ecoki: false,
    });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.sources).toEqual(["dam", "dcm"]);
    expect(preview.blockedSiteCount).toBe(21);
    expect(preview.blockedCutCount).toBe(21);
    expect(preview.blockedEnzymes).toEqual(["BamHI", "MboI", "EcoRII"]);
  });

  it("refuses a non-DNA document instead of counting", async () => {
    const preview = await computeMethylationPreview(
      ENGINE,
      document("ACGU", NO_FLAGS, "rna"),
      NO_FLAGS,
    );
    expect(preview).toEqual({
      ok: false,
      code: "unsupported-molecule",
      message: "Methylation flags apply to DNA documents; this document is RNA",
    });
  });
});
