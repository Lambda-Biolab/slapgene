import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";
import type { DnaEnd } from "@slapgene/science";

import {
  declareSourceEnds,
  declarationRefusal,
  formatDnaEnd,
  modeEndPreset,
  validateDnaEnd,
  validateEndPair,
  type PhysicalCloningMode,
  type PhysicalCloningRole,
} from "../../src/renderer/src/prepared-end-declaration";

const THREE_T: DnaEnd = { kind: "3'", sequence: "T" };
const THREE_A: DnaEnd = { kind: "3'", sequence: "A" };
const BLUNT: DnaEnd = { kind: "blunt", sequence: "" };

function dna(
  id: string,
  residues: string,
  topology: "linear" | "circular" = "linear",
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: id,
    name: `Source ${id}`,
    molecule: "dna",
    topology,
    residues,
  });
}

function declared(
  role: PhysicalCloningRole,
  document: MoleculeDocument,
  ends: { readonly leftEnd: DnaEnd; readonly rightEnd: DnaEnd },
) {
  const outcome = declareSourceEnds({ role, document, ...ends });
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.declaration;
}

describe("explicit DnaEnd validation", () => {
  it("accepts only the science DnaEnd shapes and reports each invalid shape by name", () => {
    expect(validateDnaEnd(THREE_T).ok).toBe(true);
    expect(validateDnaEnd(BLUNT)).toEqual({ ok: true, end: BLUNT });
    expect(validateDnaEnd({ kind: "5'", sequence: "GGTG" })).toEqual({
      ok: true,
      end: { kind: "5'", sequence: "GGTG" },
    });

    const invalid: readonly [string, unknown, string][] = [
      ["missing kind", { sequence: "T" }, "physical-cloning.end.invalid"],
      ["extra key", { kind: "3'", sequence: "T", extra: 1 }, "physical-cloning.end.invalid"],
      ["unknown kind", { kind: "sideways", sequence: "T" }, "physical-cloning.end.kind"],
      ["blunt with bases", { kind: "blunt", sequence: "T" }, "physical-cloning.end.blunt-sequence"],
      ["lowercase", { kind: "3'", sequence: "t" }, "physical-cloning.end.sequence"],
      ["ambiguous base", { kind: "5'", sequence: "N" }, "physical-cloning.end.sequence"],
      ["empty cohesive", { kind: "3'", sequence: "" }, "physical-cloning.end.sequence"],
      ["not an object", "T", "physical-cloning.end.invalid"],
    ];
    for (const [label, value, code] of invalid) {
      const result = validateDnaEnd(value, "test end");
      expect(result.ok, label).toBe(false);
      if (!result.ok) {
        expect(result.code, label).toBe(code);
        expect(result.message, label).toContain("test end");
      }
    }
  });

  it("validates both ends as one pair and formats physical ends for display", () => {
    expect(validateEndPair(THREE_T, THREE_A)).toEqual({
      ok: true,
      ends: { leftEnd: THREE_T, rightEnd: THREE_A },
    });
    const badRight = validateEndPair(THREE_T, { kind: "blunt", sequence: "A" });
    expect(badRight.ok).toBe(false);
    if (!badRight.ok) expect(badRight.message).toContain("right end");
    expect(formatDnaEnd(THREE_T)).toBe("3' T");
    expect(formatDnaEnd(BLUNT)).toBe("blunt");
  });
});

describe("mode end presets", () => {
  const expected: readonly {
    readonly mode: PhysicalCloningMode;
    readonly role: PhysicalCloningRole;
    readonly left: DnaEnd;
    readonly right: DnaEnd;
  }[] = [
    { mode: "ta", role: "vector", left: THREE_T, right: THREE_T },
    { mode: "ta", role: "insert", left: THREE_A, right: THREE_A },
    {
      mode: "gc",
      role: "vector",
      left: { kind: "3'", sequence: "C" },
      right: { kind: "3'", sequence: "C" },
    },
    {
      mode: "gc",
      role: "insert",
      left: { kind: "3'", sequence: "G" },
      right: { kind: "3'", sequence: "G" },
    },
    { mode: "topo-ta", role: "vector", left: THREE_T, right: THREE_T },
    { mode: "topo-ta", role: "insert", left: THREE_A, right: THREE_A },
    { mode: "topo-blunt", role: "vector", left: BLUNT, right: BLUNT },
    { mode: "topo-blunt", role: "insert", left: BLUNT, right: BLUNT },
    {
      mode: "topo-directional",
      role: "vector",
      left: BLUNT,
      right: { kind: "5'", sequence: "GGTG" },
    },
    {
      mode: "topo-directional",
      role: "insert",
      left: { kind: "5'", sequence: "CACC" },
      right: BLUNT,
    },
  ];

  it("gives each mode and role the contract's exact explicit ends", () => {
    for (const entry of expected) {
      const preset = modeEndPreset(entry.mode, entry.role);
      expect(preset.leftEnd, `${entry.mode}/${entry.role} left`).toEqual(entry.left);
      expect(preset.rightEnd, `${entry.mode}/${entry.role} right`).toEqual(entry.right);
      expect(preset.label.length).toBeGreaterThan(5);
    }
  });

  it("never reads terminal residues when presets are applied", () => {
    // Both documents end in the opposite letter from the declared preset.
    const vector = dna("preset-vector", "AACCGGTTAGCG");
    const insert = dna("preset-insert", "GATTACAGTC");
    const vectorPreset = modeEndPreset("ta", "vector");
    const insertPreset = modeEndPreset("ta", "insert");
    const vectorDeclaration = declared("vector", vector, vectorPreset);
    const insertDeclaration = declared("insert", insert, insertPreset);
    expect(vectorDeclaration.leftEnd).toEqual(THREE_T);
    expect(insertDeclaration.leftEnd).toEqual(THREE_A);
    expect(vector.residues.endsWith("G")).toBe(true);
    expect(insert.residues.endsWith("C")).toBe(true);
  });
});

describe("session-local source declarations", () => {
  it("binds the document id, revision, molecule, topology and length without mutating the source", () => {
    const document = dna("decl-vector", "AACCGGTTAGCG");
    const before = JSON.stringify(document);
    const outcome = declareSourceEnds({
      role: "vector",
      document,
      leftEnd: THREE_T,
      rightEnd: THREE_T,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.declaration).toEqual({
      role: "vector",
      documentId: "decl-vector",
      documentName: "Source decl-vector",
      revision: 0,
      molecule: "dna",
      topology: "linear",
      length: 12,
      leftEnd: THREE_T,
      rightEnd: THREE_T,
    });
    expect(JSON.stringify(document)).toBe(before);
    expect(declarationRefusal(outcome.declaration, document)).toBeNull();
  });

  it("refuses a raw circular source with explicit linearisation routes", () => {
    const circular = dna("circular-vector", "AACCGGTTAGCG", "circular");
    const outcome = declareSourceEnds({
      role: "vector",
      document: circular,
      leftEnd: THREE_T,
      rightEnd: THREE_T,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("physical-cloning.source.circular");
    expect(outcome.message).toContain("Digest into Fragments");
    expect(outcome.message).toContain("PCR");
    expect(outcome.message).toContain("Set Topology to linear");
    expect(circular.topology).toBe("circular");
  });

  it("refuses a non-DNA source by name", () => {
    const protein = moleculeDocumentFromDraft({
      documentId: "prot",
      name: "Protein",
      molecule: "protein",
      topology: "linear",
      residues: "MKT",
    });
    const outcome = declareSourceEnds({
      role: "insert",
      document: protein,
      leftEnd: THREE_A,
      rightEnd: THREE_A,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("physical-cloning.source.non-dna");
      expect(outcome.message).toContain("protein");
    }
  });

  it("refuses stale, closed, changed and circular current sources by name", () => {
    const document = dna("decl-stale", "AACCGGTTAGCG");
    const declaration = declared("vector", document, { leftEnd: THREE_T, rightEnd: THREE_T });
    const revised: MoleculeDocument = { ...document, revision: 1 };
    const stale = declarationRefusal(declaration, revised);
    expect(stale?.code).toBe("physical-cloning.declaration.stale-revision");
    expect(stale?.message).toContain("revision 0");
    expect(stale?.message).toContain("revision 1");

    const closed = declarationRefusal(declaration, null);
    expect(closed?.code).toBe("physical-cloning.source.closed");
    expect(closed?.message).toContain("Source decl-stale");

    const other = dna("other-document", "AACCGGTTAGCG");
    const changed = declarationRefusal(declaration, other);
    expect(changed?.code).toBe("physical-cloning.declaration.source-changed");

    const circularNow: MoleculeDocument = { ...document, topology: "circular" };
    const circular = declarationRefusal(declaration, circularNow);
    expect(circular?.code).toBe("physical-cloning.source.circular");
    expect(circular?.message).toContain("Digest into Fragments");
  });

  it("keeps both roles distinct when one document is declared for both", () => {
    const shared = dna("shared-source", "AACCGGTTAGCG");
    const vector = declared("vector", shared, { leftEnd: THREE_T, rightEnd: THREE_T });
    const insert = declared("insert", shared, { leftEnd: THREE_A, rightEnd: THREE_A });
    expect(vector.documentId).toBe(insert.documentId);
    expect(vector.role).toBe("vector");
    expect(insert.role).toBe("insert");
    expect(vector.leftEnd).not.toEqual(insert.leftEnd);
  });
});
