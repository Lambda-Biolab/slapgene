/**
 * GP13-2 — a document's optional `strain` property and a primer's
 * `phosphorylated5Prime` flag survive the `.sdna` codec, and `.dna` reports
 * both as omissions rather than dropping them silently.
 *
 * Independent derivation
 * ----------------------
 * The document is hand-built from literal values: a 24-base DNA sequence, one
 * primer whose `phosphorylated5Prime` is true, and a full properties object
 * whose only non-default member is `strain: "K-12 MG1655"`. Nothing is read
 * from a planner or a defaulting helper.
 *
 * The native v2 project is lossless for every canonical field, so a write then
 * read must return the same strain string and the same true flag. SnapGene
 * `.dna` has no strain element and no primer phosphorylation attribute, so its
 * writer must succeed while emitting one warning for each omission:
 * `codec.dna.strain-omitted` and `codec.dna.primer-phosphorylation-omitted`.
 */
import { isGelDocument, moleculeDocumentFromDraft } from "@slapgene/core";
import type { MoleculeDocument, Primer } from "@slapgene/core";
import {
  createProjectFile,
  readProjectFile,
  writeProjectFile,
  writeSnapGeneDna,
  type CodecResult,
} from "@slapgene/formats";
import { describe, expect, it } from "vitest";

const DATE_ADDED = "2026-11-24T00:00:00.000Z";
const STRAIN = "K-12 MG1655";

const PROPERTIES = Object.freeze({
  description: "",
  comments: "",
  author: "",
  organism: "",
  host: "",
  strain: STRAIN,
  sequenceClass: "",
  accession: "",
  code: "",
  natural: null,
  created: "",
  modified: "",
  references: [],
});

const PRIMER: Primer = {
  id: "primer-phosphorylated",
  name: "phospho_fwd",
  sequence: "ACGTACGTACGTACGTACGT",
  notes: "",
  color: null,
  phosphorylated5Prime: true,
  dateAdded: DATE_ADDED,
  metadata: {},
};

function document(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-gp13-2",
    name: "GP13-2 document",
    molecule: "dna",
    topology: "linear",
    residues: "ACGTACGTACGTACGTACGTACGT",
    primers: [PRIMER],
    metadata: { properties: PROPERTIES },
  });
}

const CLOCK = { now: () => DATE_ADDED };

function assertOk<T>(result: CodecResult<T>, label: string): T {
  if (!result.ok) {
    throw new Error(`${label}: ${result.diagnostics.map((entry) => entry.message).join("; ")}`);
  }
  return result.value;
}

describe("GP13-2 .sdna round-trip", () => {
  it("keeps the strain and the phosphorylated primer flag", () => {
    const created = assertOk(
      createProjectFile(
        { projectId: "project-gp13-2", documents: [{ document: document() }] },
        CLOCK,
      ),
      "createProjectFile",
    );
    const written = assertOk(writeProjectFile(created, CLOCK), "writeProjectFile");
    const read = assertOk(readProjectFile(written), "readProjectFile");

    expect(read.documents).toHaveLength(1);
    const record = read.documents[0];
    expect(record).toBeDefined();
    if (record === undefined) return;
    expect(isGelDocument(record.document)).toBe(false);
    if (isGelDocument(record.document)) return;

    const properties = record.document.metadata["properties"] as
      | { readonly strain?: unknown }
      | undefined;
    expect(properties?.strain).toBe(STRAIN);
    expect(record.document.primers).toHaveLength(1);
    expect(record.document.primers[0]?.phosphorylated5Prime).toBe(true);
    expect(record.document.primers[0]?.sequence).toBe(PRIMER.sequence);
  });
});

describe("GP13-2 .dna omissions", () => {
  it("writes the DNA while reporting both unsupported fields", () => {
    const result = writeSnapGeneDna(document());
    expect(
      result.ok,
      result.ok ? "written" : result.diagnostics.map((d) => d.message).join("; "),
    ).toBe(true);
    if (!result.ok) return;

    const codes = result.diagnostics.map((entry) => entry.code);
    expect(codes).toContain("codec.dna.strain-omitted");
    expect(codes).toContain("codec.dna.primer-phosphorylation-omitted");

    const strainWarning = result.diagnostics.find(
      (entry) => entry.code === "codec.dna.strain-omitted",
    );
    expect(strainWarning?.severity).toBe("warning");
    expect(strainWarning?.path).toBe("$.metadata.properties.strain");

    const phosphorylationWarning = result.diagnostics.find(
      (entry) => entry.code === "codec.dna.primer-phosphorylation-omitted",
    );
    expect(phosphorylationWarning?.severity).toBe("warning");
  });
});
