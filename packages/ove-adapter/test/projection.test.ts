import type { MoleculeDocument } from "@slapgene/core";
import { caretSpan, editInsert, parseMoleculeDocument } from "@slapgene/core";
import { runPrimerBindingSites } from "@slapgene/science";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  AdapterDocumentError,
  prepareDocumentProjection,
  projectDocument,
  projectedAnnotationIds,
} from "../src/projection.js";

vi.mock("@slapgene/science", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@slapgene/science")>();
  return {
    ...actual,
    runPrimerBindingSites: vi.fn(actual.runPrimerBindingSites),
  };
});

function loadFixture(name: "annotated-circular" | "annotated-linear"): MoleculeDocument {
  const raw: unknown = JSON.parse(
    readFileSync(
      new URL(`../../core/test/fixtures/${name}.document.json`, import.meta.url),
      "utf8",
    ),
  );
  const parsed = parseMoleculeDocument(raw);
  if (!parsed.ok) {
    throw new Error(
      `fixture ${name} failed core validation: ${JSON.stringify(parsed.diagnostics)}`,
    );
  }
  return parsed.value;
}

/** A real core splice edit: residues/features/translations shift, primers do not. */
function insertedDocument(document: MoleculeDocument): MoleculeDocument {
  const outcome = editInsert(document, caretSpan(0), "GGGGGGGGGG");
  return {
    ...document,
    residues: outcome.residues,
    features: outcome.features,
    translations: outcome.translations,
    editMarkers: outcome.editMarkers,
  };
}

describe("canonical projection", () => {
  it("projects the circular 240 bp fixture with stable core identity", () => {
    const document = loadFixture("annotated-circular");
    const { sequenceData, diagnostics } = projectDocument(document, { surfaceId: "surface-a" });

    expect(sequenceData.id).toBe("doc-annotated-circular");
    expect(sequenceData.size).toBe(240);
    expect(sequenceData.sequence).toHaveLength(240);
    expect(sequenceData.circular).toBe(true);
    expect(sequenceData.isProtein).toBe(false);
    expect(sequenceData.features.map((feature) => feature.id)).toEqual([
      "feat-cds-circular",
      "feat-origin-spanner",
      "feat-reverse-joined",
    ]);
    expect(sequenceData.primers.map((primer) => primer.id)).toEqual(["primer-fwd", "primer-rev"]);
    expect(sequenceData.primers[0]).toEqual({
      id: "primer-fwd",
      name: "Fwd primer",
      bases: "ACAGGAAACGCTTCGCTCGC",
      type: "primer_bind",
      start: 10,
      end: 29,
      strand: 1,
      forward: true,
      color: "#00CC00",
      annotationTypePlural: "primers",
    });
    expect(diagnostics).toEqual([]);
  });

  it("preserves the circular wrap as OVE's start>end envelope plus locations", () => {
    const document = loadFixture("annotated-circular");
    const { sequenceData } = projectDocument(document, { surfaceId: "surface-a" });
    const wrap = sequenceData.features.find((feature) => feature.id === "feat-origin-spanner");

    expect(wrap).toMatchObject({
      start: 200,
      end: 39,
      strand: 1,
      color: "#FFAA00",
      locations: [
        { start: 200, end: 239 },
        { start: 0, end: 39 },
      ],
    });
    expect(wrap?.start).toBeGreaterThan(wrap?.end as number);
  });

  it("preserves reverse joined order and a bounding envelope", () => {
    const document = loadFixture("annotated-circular");
    const { sequenceData } = projectDocument(document, { surfaceId: "surface-a" });
    const joined = sequenceData.features.find((feature) => feature.id === "feat-reverse-joined");

    expect(joined).toMatchObject({
      start: 121,
      end: 239,
      strand: -1,
      locations: [
        { start: 201, end: 239 },
        { start: 121, end: 179 },
      ],
    });
  });

  it("marks only the viewer-selected primer with the emphasis class", () => {
    const document = loadFixture("annotated-circular");
    const plain = projectDocument(document, { surfaceId: "surface-a" });
    expect(plain.sequenceData.primers.every((primer) => primer.className === undefined)).toBe(true);

    const selected = projectDocument(document, {
      surfaceId: "surface-a",
      selectedPrimerId: "primer-rev",
    });
    const forward = selected.sequenceData.primers.find((primer) => primer.id === "primer-fwd");
    const reverse = selected.sequenceData.primers.find((primer) => primer.id === "primer-rev");
    expect(forward?.className).toBeUndefined();
    expect(reverse?.className).toBe("og-primer--selected");
    // Selection is view state: the document itself is untouched.
    expect(document.primers.every((primer) => primer.metadata !== undefined)).toBe(true);
    expect(selected.sequenceData.primers[1]?.bases).toBe(reverse?.bases);
  });

  it("projects the linear fixture without a wrap or primers", () => {
    const document = loadFixture("annotated-linear");
    const { sequenceData } = projectDocument(document, { surfaceId: "surface-b" });

    expect(sequenceData.circular).toBe(false);
    expect(sequenceData.size).toBe(240);
    expect(sequenceData.features.map((feature) => feature.id)).toEqual([
      "feat-cds-test",
      "feat-rev-promoter",
      "feat-misc-marker",
    ]);
    expect(sequenceData.features[1]).toMatchObject({ strand: -1, start: 120, end: 179 });
    expect(sequenceData.primers).toEqual([]);
  });

  it("projects core translations into the fork's inclusive coding window", () => {
    const document = loadFixture("annotated-circular");
    const { sequenceData, diagnostics } = projectDocument(document, { surfaceId: "surface-a" });

    expect(diagnostics).toEqual([]);
    expect(sequenceData.translations).toEqual([
      {
        id: "trans-cds-circular",
        name: "trans-cds-circular",
        type: "CDS",
        start: 0,
        end: 89,
        strand: 1,
        forward: true,
        annotationTypePlural: "translations",
      },
    ]);
    expect(projectedAnnotationIds(sequenceData).translationIds).toEqual(["trans-cds-circular"]);
  });

  it("applies a reverse frame from the high end and skips an empty translation", () => {
    const base = loadFixture("annotated-circular");
    const source = base.translations[0];
    if (!source) {
      throw new Error("fixture is missing its translation");
    }
    const reverse: MoleculeDocument = {
      ...base,
      translations: [
        {
          ...source,
          id: "trans-reverse",
          residues: "MKVLAAGIVG",
          source: { kind: "range", start: 100, end: 160 },
          frame: -2,
          sourceStrand: "reverse",
        },
      ],
    };
    const projected = projectDocument(reverse, { surfaceId: "surface-a" });
    expect(projected.sequenceData.translations[0]).toMatchObject({
      id: "trans-reverse",
      start: 129,
      end: 158,
      strand: -1,
      forward: false,
    });

    const empty: MoleculeDocument = {
      ...base,
      translations: [
        {
          ...source,
          id: "trans-empty",
          residues: "",
        },
      ],
    };
    const refused = projectDocument(empty, { surfaceId: "surface-a" });
    expect(refused.sequenceData.translations).toEqual([]);
    expect(refused.diagnostics).toEqual([
      expect.objectContaining({
        code: "adapter.translation-projection-unavailable",
        documentId: "doc-annotated-circular",
        surfaceId: "surface-a",
      }),
    ]);
  });

  it("never draws a partial codon when the frame offset leaves an incomplete tail", () => {
    const base = loadFixture("annotated-circular");
    const source = base.translations[0];
    if (!source) {
      throw new Error("fixture is missing its translation");
    }
    const overrun: MoleculeDocument = {
      ...base,
      translations: [
        {
          ...source,
          id: "trans-frame-2-overrun",
          residues: "MKVLAAGIVG".repeat(3),
          source: { kind: "range", start: 0, end: 90 },
          frame: 2,
          sourceStrand: "forward",
        },
      ],
    };
    const projected = projectDocument(overrun, { surfaceId: "surface-a" });
    // Frame 2 leaves 89 bases inside the source; 30 residues need 90, so the
    // lane must stop at the 29 complete codons (87 bases) the span can hold.
    expect(projected.sequenceData.translations[0]).toMatchObject({
      id: "trans-frame-2-overrun",
      start: 1,
      end: 87,
      forward: true,
      strand: 1,
    });
    expect(projected.diagnostics).toEqual([]);
  });

  it("rejects a non-canonical snapshot", () => {
    const document = loadFixture("annotated-circular");
    const tampered = { ...document, residues: document.residues.toLowerCase() };
    expect(() => projectDocument(tampered, { surfaceId: "surface-a" })).toThrow(
      AdapterDocumentError,
    );
  });

  it("rejects unsupported molecules instead of guessing OVE defaults", () => {
    const document = loadFixture("annotated-circular");
    const rna: MoleculeDocument = {
      ...document,
      molecule: "rna",
      residues: document.residues.replaceAll("T", "U"),
    };
    expect(() => projectDocument(rna, { surfaceId: "surface-a" })).toThrow(/only supports DNA/);
  });

  it("omits a primer without an explicit binding and reports it", () => {
    const document = loadFixture("annotated-circular");
    const withoutBinding: MoleculeDocument = {
      ...document,
      primers: [
        {
          ...(document.primers[0] as MoleculeDocument["primers"][number]),
          metadata: {},
        },
      ],
    };
    const { sequenceData, diagnostics } = projectDocument(withoutBinding, {
      surfaceId: "surface-a",
    });
    expect(sequenceData.primers).toEqual([]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: "adapter.primer-binding-unavailable",
      documentId: "doc-annotated-circular",
      surfaceId: "surface-a",
    });
  });

  it("draws a primer whose only binding is the SnapGene convention", () => {
    const document = loadFixture("annotated-circular");
    const source = document.primers[0] as MoleculeDocument["primers"][number];
    const snapgene: MoleculeDocument = {
      ...document,
      primers: [
        {
          ...source,
          metadata: {
            snapgene: {
              bindingSite: { location: "10-29", boundStrand: "0" },
            },
          },
        },
      ],
    };
    const { sequenceData, diagnostics } = projectDocument(snapgene, { surfaceId: "surface-a" });
    expect(diagnostics).toEqual([]);
    expect(sequenceData.primers[0]).toMatchObject({
      id: "primer-fwd",
      bases: source.sequence,
      type: "primer_bind",
      start: 10,
      end: 29,
      strand: 1,
    });

    // The bottom-strand record on the reverse primer verifies against its own
    // residues, so a boundStrand of "1" projects without healing.
    const reverseSource = document.primers[1] as MoleculeDocument["primers"][number];
    const reverseSnapgene: MoleculeDocument = {
      ...document,
      primers: [
        {
          ...reverseSource,
          metadata: {
            snapgene: {
              bindingSite: { location: "200-219", boundStrand: "1" },
            },
          },
        },
      ],
    };
    const reverseResult = projectDocument(reverseSnapgene, { surfaceId: "surface-a" });
    expect(reverseResult.diagnostics).toEqual([]);
    expect(reverseResult.sequenceData.primers[0]).toMatchObject({
      id: "primer-rev",
      bases: reverseSource.sequence,
      start: 200,
      end: 219,
      strand: -1,
    });
  });

  it("names the annealed end only for a primer longer than its binding", () => {
    const document = loadFixture("annotated-circular");
    const source = document.primers[0] as MoleculeDocument["primers"][number];
    const tailed: MoleculeDocument = {
      ...document,
      primers: [
        {
          ...source,
          sequence: `GGGG${source.sequence}`,
          metadata: {
            snapgene: {
              bindingSite: { location: "10-29", boundStrand: "0" },
            },
          },
        },
      ],
    };
    const tailedResult = projectDocument(tailed, { surfaceId: "surface-tail" });
    expect(tailedResult.diagnostics).toEqual([]);
    expect(tailedResult.sequenceData.primers[0]).toMatchObject({
      id: "primer-fwd",
      bases: `GGGG${source.sequence}`,
      start: 10,
      end: 29,
      strand: 1,
      // The leading four bases are the 5' tail, not annealing bases.
      primerBindsOn: "3prime",
    });

    // The normal untailed primer keeps its binding equal to its length, so the
    // field is absent rather than saying something it cannot mean.
    const untailed = projectDocument(document, { surfaceId: "surface-untailed" });
    expect(untailed.sequenceData.primers).toHaveLength(2);
    for (const primer of untailed.sequenceData.primers) {
      expect(primer).not.toHaveProperty("primerBindsOn");
    }
  });

  it("heals a primer binding after a core insert upstream and never edits the document", () => {
    const document = loadFixture("annotated-circular");
    const inserted = "GGGGGGGGGG";
    // A real core splice edit: features and translations shift, primers do not.
    const outcome = editInsert(document, caretSpan(0), inserted);
    const edited: MoleculeDocument = {
      ...document,
      residues: outcome.residues,
      features: outcome.features,
      translations: outcome.translations,
      editMarkers: outcome.editMarkers,
    };
    expect(edited.residues).toBe(`${inserted}${document.residues}`);
    expect(JSON.stringify(edited.primers)).toBe(JSON.stringify(document.primers));

    const projected = projectDocument(edited, { surfaceId: "surface-a" });
    // The stored 10..30 is now stale; the same sequence sits ten bases later.
    expect(projected.sequenceData.primers[0]).toMatchObject({
      id: "primer-fwd",
      bases: "ACAGGAAACGCTTCGCTCGC",
      start: 20,
      end: 39,
      strand: 1,
    });
    const healed = projected.diagnostics.filter(
      (diagnostic) => diagnostic.code === "adapter.primer-binding-healed",
    );
    expect(healed).toHaveLength(2);
    expect(healed[0]).toMatchObject({
      severity: "warning",
      documentId: "doc-annotated-circular",
      surfaceId: "surface-a",
      path: "$.primers[primer-fwd].metadata.binding",
    });
    expect(healed[0]?.message).toContain('Primer "Fwd primer" (primer-fwd)');
    expect(healed[0]?.message).toContain("10..30");
    expect(healed[0]?.message).toContain("20..40");
    expect(healed[0]?.message).toContain("projection-only");

    // Healing is read-side only: the projected snapshot still carries the stale
    // record, so a save writes the coordinates the file already had.
    expect(JSON.stringify(projected.document.primers)).toBe(JSON.stringify(document.primers));
    expect(projected.document.revision).toBe(document.revision);
  });

  it("refuses a wrapped primer binding and heals a clipped one by name", () => {
    const document = loadFixture("annotated-circular");
    const source = document.primers[0] as MoleculeDocument["primers"][number];
    const wrapped: MoleculeDocument = {
      ...document,
      primers: [
        {
          ...source,
          metadata: { snapgene: { bindingSite: { location: "238-4", boundStrand: "0" } } },
        },
      ],
    };
    const wrappedResult = projectDocument(wrapped, { surfaceId: "surface-a" });
    expect(wrappedResult.sequenceData.primers).toEqual([]);
    expect(wrappedResult.diagnostics).toEqual([
      expect.objectContaining({
        code: "adapter.wrapped-primer-unsupported",
        documentId: "doc-annotated-circular",
        path: "$.primers[primer-fwd].metadata.snapgene.bindingSite",
      }),
    ]);

    // A stored span an edit pushed past the end of the molecule is stale, not
    // malformed: the exact search re-derives it and says what it replaced.
    const clipped: MoleculeDocument = {
      ...document,
      primers: [
        {
          ...source,
          metadata: { snapgene: { bindingSite: { location: "230-240", boundStrand: "0" } } },
        },
      ],
    };
    const clippedResult = projectDocument(clipped, { surfaceId: "surface-a" });
    expect(clippedResult.sequenceData.primers[0]).toMatchObject({ start: 10, end: 29 });
    expect(clippedResult.diagnostics).toEqual([
      expect.objectContaining({
        code: "adapter.primer-binding-healed",
        path: "$.primers[primer-fwd].metadata.snapgene.bindingSite",
        message: expect.stringContaining("230-240") as string,
      }),
    ]);
  });

  it("omits a primer whose stored site was deleted from the sequence", () => {
    const document = loadFixture("annotated-circular");
    const source = document.primers[0] as MoleculeDocument["primers"][number];
    const deletedSite: MoleculeDocument = {
      ...document,
      residues: "G".repeat(document.residues.length),
      primers: [source],
      features: [],
      translations: [],
    };
    const projected = projectDocument(deletedSite, { surfaceId: "surface-a" });
    expect(projected.sequenceData.primers).toEqual([]);
    expect(projected.diagnostics).toEqual([
      expect.objectContaining({
        code: "adapter.primer-binding-stale",
        path: "$.primers[primer-fwd].metadata.binding",
        message: expect.stringContaining("no longer occurs exactly") as string,
      }),
    ]);
  });

  it("reuses one parsed/binding pass for the same document object", () => {
    const document = loadFixture("annotated-circular");
    const inserted = insertedDocument(document);
    const calls = vi.mocked(runPrimerBindingSites);
    calls.mockClear();

    const prepared = prepareDocumentProjection(inserted);
    expect(calls).toHaveBeenCalledTimes(2);

    const first = projectDocument(inserted, { surfaceId: "surface-a" }, prepared);
    const second = projectDocument(
      inserted,
      { surfaceId: "surface-b", selectedPrimerId: "primer-rev" },
      prepared,
    );
    expect(calls).toHaveBeenCalledTimes(2);
    expect(second.sequenceData.primers.map((primer) => primer.start)).toEqual([20, 210]);
    expect(second.sequenceData.primers[1]?.className).toBe("og-primer--selected");

    const directFirst = projectDocument(inserted, { surfaceId: "surface-a" });
    const directSecond = projectDocument(inserted, { surfaceId: "surface-b" });
    expect(first).toEqual({ ...directFirst });
    expect(second.sequenceData.primers).toEqual(
      directSecond.sequenceData.primers.map((primer) =>
        primer.id === "primer-rev" ? { ...primer, className: "og-primer--selected" } : primer,
      ),
    );
  });

  it("matches direct projection for binding and refusal outcomes", () => {
    const document = loadFixture("annotated-circular");
    const source = document.primers[0] as MoleculeDocument["primers"][number];
    const reverse = document.primers[1] as MoleculeDocument["primers"][number];
    const cases: readonly MoleculeDocument[] = [
      document,
      {
        ...document,
        primers: [{ ...source, metadata: {} }],
      },
      {
        ...document,
        primers: [
          {
            ...source,
            metadata: { snapgene: { bindingSite: { location: "238-4", boundStrand: "0" } } },
          },
        ],
      },
      {
        ...document,
        primers: [
          {
            ...source,
            metadata: { snapgene: { bindingSite: { location: "230-240", boundStrand: "0" } } },
          },
        ],
      },
      {
        ...document,
        residues: "G".repeat(document.residues.length),
        primers: [source],
        features: [],
        translations: [],
      },
      {
        ...document,
        primers: [
          {
            ...reverse,
            metadata: { snapgene: { bindingSite: { location: "not-a-span" } } },
          },
        ],
      },
    ];
    for (const input of cases) {
      const direct = projectDocument(input, {
        surfaceId: "surface-case",
        selectedPrimerId: "primer-rev",
      });
      const prepared = prepareDocumentProjection(input);
      const shared = projectDocument(
        input,
        { surfaceId: "surface-case", selectedPrimerId: "primer-rev" },
        prepared,
      );
      expect(shared).toEqual(direct);
    }
  });

  it("never reuses a snapshot for different content with the same id and revision", () => {
    const base = loadFixture("annotated-circular");
    const edited = insertedDocument(base);
    expect(edited.documentId).toBe(base.documentId);
    expect(edited.revision).toBe(base.revision);

    const preparedBase = prepareDocumentProjection(base);
    const mismatched = projectDocument(edited, { surfaceId: "surface-a" }, preparedBase);
    const direct = projectDocument(edited, { surfaceId: "surface-a" });
    expect(mismatched).toEqual(direct);
    expect(mismatched.sequenceData.primers[0]).toMatchObject({ start: 20, end: 39 });
    expect(mismatched.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "adapter.primer-binding-healed",
      "adapter.primer-binding-healed",
    ]);
  });

  it("does not mutate the canonical snapshot", () => {
    const document = loadFixture("annotated-circular");
    const before = JSON.stringify(document);
    projectDocument(document, { surfaceId: "surface-a" });
    expect(JSON.stringify(document)).toBe(before);
  });
});

describe("fixture provenance", () => {
  it("derives the core goldens from the committed public fixtures", () => {
    const circular = loadFixture("annotated-circular");
    const linear = loadFixture("annotated-linear");
    const circularSources = circular.provenance.map((record) => record.source);
    expect(circularSources).toContain("tests/ove/fixtures/annotated_circular.dna");
    expect(circular.residues).toHaveLength(240);
    expect(circular.features).toHaveLength(3);
    expect(circular.features.every((feature) => feature.metadata["publicFixture"])).toBe(true);

    expect(linear.provenance.map((record) => record.source)).toContain(
      "tests/ove/fixtures/annotated_linear.gb",
    );
    expect(linear.residues).toHaveLength(240);
    expect(linear.features).toHaveLength(3);

    for (const primer of circular.primers) {
      expect(primer.metadata["publicFixture"]).toBe("tests/ove/fixtures/annotated_primers.sdna");
    }
  });
});
