import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  isGelDocument,
  moleculeDocumentFromDraft,
  parseMoleculeDocument,
  type Feature,
} from "@slapgene/core";

import { createProjectFile, readProjectFile, writeProjectFile } from "../src/index.js";
import { fixedClock } from "./helpers/project.js";

const DNA_ALPHABET = ["A", "C", "G", "T", "R", "Y", "S", "W", "K", "M", "B", "D", "H", "V", "N"];

function dna(minLength: number, maxLength: number): fc.Arbitrary<string> {
  return fc
    .array(fc.constantFrom(...DNA_ALPHABET), { minLength, maxLength })
    .map((residues) => residues.join(""));
}

/** A project document ID: the URL-safe subset the container path encodes. */
function identifier(minLength: number, maxLength: number): fc.Arbitrary<string> {
  return fc
    .stringMatching(/^[A-Za-z0-9_-]+$/)
    .filter((value) => value.length >= minLength && value.length <= maxLength);
}

interface GeneratedFeature {
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

function featureLayout(residueLength: number): fc.Arbitrary<readonly GeneratedFeature[]> {
  const feature = identifier(1, 16).chain((id) =>
    fc
      .integer({ min: 1, max: residueLength })
      .chain((end) => fc.integer({ min: 0, max: end - 1 }).map((start) => ({ id, start, end }))),
  );

  return fc.uniqueArray(feature, {
    maxLength: 3,
    selector: (candidate) => candidate.id,
  });
}

function toFeature(generated: GeneratedFeature): Feature {
  return {
    id: generated.id,
    name: generated.id,
    type: "misc_feature",
    strand: "forward",
    location: {
      kind: "single",
      segments: [{ start: generated.start, end: generated.end }],
    },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

describe("project container: property invariants", () => {
  it("round-trips residues, identity and feature locations through a .sdna file", () => {
    fc.assert(
      fc.property(
        dna(1, 120).chain((residues) =>
          fc.tuple(
            fc.constant(residues),
            identifier(1, 16),
            fc.string({ minLength: 1, maxLength: 24 }),
            featureLayout(residues.length),
          ),
        ),
        ([residues, documentId, name, generatedFeatures]) => {
          const draft = moleculeDocumentFromDraft({
            documentId,
            name,
            molecule: "dna",
            topology: "linear",
            residues,
            features: generatedFeatures.map(toFeature),
          });
          const parsed = parseMoleculeDocument(draft);
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) {
            throw new Error(parsed.diagnostics.map((entry) => entry.code).join(", "));
          }

          const created = createProjectFile(
            {
              projectId: "project-property",
              documents: [{ document: parsed.value }],
            },
            fixedClock(),
          );
          expect(created.diagnostics).toEqual([]);
          expect(created.ok).toBe(true);
          if (!created.ok) {
            throw new Error("Project creation rejected a valid document");
          }

          const written = writeProjectFile(created.value, fixedClock());
          expect(written.diagnostics).toEqual([]);
          expect(written.ok).toBe(true);
          if (!written.ok) {
            throw new Error("Project write rejected a valid project");
          }

          const read = readProjectFile(written.value);
          expect(read.diagnostics).toEqual([]);
          expect(read.ok).toBe(true);
          if (!read.ok) {
            throw new Error("Project read rejected a written project");
          }

          const stored = read.value.documents[0]?.document;
          if (stored === undefined) {
            throw new Error("Expected one stored document");
          }
          expect(isGelDocument(stored)).toBe(false);
          if (isGelDocument(stored)) {
            throw new Error("Expected a molecule document");
          }

          expect(stored.residues).toBe(residues);
          expect(stored.name).toBe(name);
          expect(stored.documentId).toBe(documentId);
          expect(
            stored.features.map((feature) => ({ id: feature.id, location: feature.location })),
          ).toEqual(
            parsed.value.features.map((feature) => ({
              id: feature.id,
              location: feature.location,
            })),
          );
        },
      ),
    );
  });
});
