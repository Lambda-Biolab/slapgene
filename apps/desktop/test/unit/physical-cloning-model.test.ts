import { describe, expect, it } from "vitest";
import {
  moleculeDocumentFromDraft,
  type MoleculeDocument,
  type ScienceEngine,
} from "@slapgene/core";
import type { DnaEnd } from "@slapgene/science";

import {
  declareSourceEnds,
  modeEndPreset,
  type DeclaredSource,
  type PhysicalCloningRole,
} from "../../src/renderer/src/prepared-end-declaration";
import {
  PHYSICAL_CLONING_MODES,
  buildPhysicalCloningRequest,
  defaultPhysicalCloningProductName,
  physicalCloningInputKey,
  physicalCloningReadiness,
  physicalCloningScienceEngine,
  runPhysicalCloning,
  type PhysicalCloningMode,
  type PhysicalCloningOutcome,
  type PhysicalCloningSourceInput,
} from "../../src/renderer/src/physical-cloning-model";

const BLUNT: DnaEnd = { kind: "blunt", sequence: "" };

function dna(id: string, name: string, residues: string): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: id,
    name,
    molecule: "dna",
    topology: "linear",
    residues,
  });
}

function declared(
  role: PhysicalCloningRole,
  document: MoleculeDocument,
  ends: { readonly leftEnd: DnaEnd; readonly rightEnd: DnaEnd },
): DeclaredSource {
  const outcome = declareSourceEnds({ role, document, ...ends });
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.declaration;
}

interface Fixture {
  readonly mode: PhysicalCloningMode;
  readonly operation: string;
  readonly historyLabel: string;
  readonly vector: MoleculeDocument;
  readonly insert: MoleculeDocument;
  readonly vectorLength: number;
  readonly insertLength: number;
  readonly candidates: readonly { readonly orientation: 1 | -1; readonly residues: string }[];
  readonly directional?: boolean;
}

const TA_VECTOR = "AACCGGTTAGCT";
const TA_INSERT = "GATTACAGTA";
const TA_FORWARD = "AACCGGTTAGCTGATTACAGTA";
const TA_REVERSE = "AACCGGTTAGCTACTGTAATCA";
const GC_VECTOR = "AACCGGTTACGTC";
const GC_INSERT = "GGCATTACAGCG";
const GC_FORWARD = "AACCGGTTACGTCGGCATTACAGCG";
const GC_REVERSE = "AACCGGTTACGTCGCTGTAATGCCG";
const BLUNT_VECTOR = "AACCGGTTAGCG";
const BLUNT_INSERT = "GATTACAGTC";
const BLUNT_FORWARD = "AACCGGTTAGCGGATTACAGTC";
const BLUNT_REVERSE = "AACCGGTTAGCGGACTGTAATC";
const DIRECTIONAL_VECTOR = "AACCGGTTAGCT";
const DIRECTIONAL_INSERT = "CACCGATTAC";
const DIRECTIONAL_FORWARD = "AACCGGTTAGCTCACCGATTAC";

const FIXTURES: readonly Fixture[] = [
  {
    mode: "ta",
    operation: "ta-cloning",
    historyLabel: "TA CLONING",
    vector: dna("vec-ta", "TA Vector", TA_VECTOR),
    insert: dna("ins-ta", "TA Insert", TA_INSERT),
    vectorLength: 12,
    insertLength: 10,
    candidates: [
      { orientation: 1, residues: TA_FORWARD },
      { orientation: -1, residues: TA_REVERSE },
    ],
  },
  {
    mode: "gc",
    operation: "gc-cloning",
    historyLabel: "GC CLONING",
    vector: dna("vec-gc", "GC Vector", GC_VECTOR),
    insert: dna("ins-gc", "GC Insert", GC_INSERT),
    vectorLength: 13,
    insertLength: 12,
    candidates: [
      { orientation: 1, residues: GC_FORWARD },
      { orientation: -1, residues: GC_REVERSE },
    ],
  },
  {
    mode: "topo-ta",
    operation: "topo-ta-cloning",
    historyLabel: "TOPO TA CLONING",
    vector: dna("vec-topo-ta", "TOPO TA Vector", TA_VECTOR),
    insert: dna("ins-topo-ta", "TOPO TA Insert", TA_INSERT),
    vectorLength: 12,
    insertLength: 10,
    candidates: [
      { orientation: 1, residues: TA_FORWARD },
      { orientation: -1, residues: TA_REVERSE },
    ],
  },
  {
    mode: "topo-blunt",
    operation: "topo-blunt-cloning",
    historyLabel: "TOPO BLUNT CLONING",
    vector: dna("vec-topo-blunt", "TOPO Blunt Vector", BLUNT_VECTOR),
    insert: dna("ins-topo-blunt", "TOPO Blunt Insert", BLUNT_INSERT),
    vectorLength: 12,
    insertLength: 10,
    candidates: [
      { orientation: 1, residues: BLUNT_FORWARD },
      { orientation: -1, residues: BLUNT_REVERSE },
    ],
  },
  {
    mode: "topo-directional",
    operation: "topo-directional-cloning",
    historyLabel: "TOPO DIRECTIONAL CLONING",
    vector: dna("vec-topo-dir", "Directional Vector", DIRECTIONAL_VECTOR),
    insert: dna("ins-topo-dir", "Directional Insert", DIRECTIONAL_INSERT),
    vectorLength: 12,
    insertLength: 10,
    candidates: [{ orientation: 1, residues: DIRECTIONAL_FORWARD }],
    directional: true,
  },
];

function sourceFor(fixture: Fixture, role: PhysicalCloningRole): PhysicalCloningSourceInput {
  const document = role === "vector" ? fixture.vector : fixture.insert;
  const declaration = declared(role, document, modeEndPreset(fixture.mode, role));
  return { document, declaration };
}

function requestInputFor(fixture: Fixture) {
  return {
    mode: fixture.mode,
    vector: sourceFor(fixture, "vector"),
    insert: sourceFor(fixture, "insert"),
  };
}

function rawOutputEngine(output: unknown): ScienceEngine {
  return {
    capabilities: () =>
      FIXTURES.map((fixture) => ({ operation: fixture.operation, version: "1.0" })),
    run: async () => ({ status: "ok", outputs: [{ value: output }] }),
  } as unknown as ScienceEngine;
}

async function normalize(mode: PhysicalCloningMode, output: unknown) {
  const fixture = FIXTURES.find((entry) => entry.mode === mode);
  if (fixture === undefined) throw new Error(`missing fixture ${mode}`);
  const outcome = await runPhysicalCloning(rawOutputEngine(output), requestInputFor(fixture));
  if (!outcome.ok) {
    return { ok: false as const, code: outcome.refusal.code, message: outcome.refusal.message };
  }
  return { ok: true as const, candidates: outcome.candidates };
}

describe("physical-end cloning mode table", () => {
  it("names all five modes, operations and History labels", () => {
    for (const fixture of FIXTURES) {
      const spec = PHYSICAL_CLONING_MODES[fixture.mode];
      expect(spec.operation).toBe(fixture.operation);
      expect(spec.historyLabel).toBe(fixture.historyLabel);
      expect(spec.candidateMode).toBe(fixture.directional === true ? "forward-only" : "both");
    }
  });
});

describe("exact science request construction", () => {
  it("builds the exact operation, parameters and one vector source input for all five modes", () => {
    for (const fixture of FIXTURES) {
      const input = requestInputFor(fixture);
      const built = buildPhysicalCloningRequest(input, "1.0");
      expect(built.ok, fixture.mode).toBe(true);
      if (!built.ok) continue;
      const expectedParameters = {
        vector: {
          residues: fixture.vector.residues,
          topology: "linear",
          leftEnd: input.vector.declaration?.leftEnd,
          rightEnd: input.vector.declaration?.rightEnd,
        },
        insert: {
          residues: fixture.insert.residues,
          topology: "linear",
          leftEnd: input.insert.declaration?.leftEnd,
          rightEnd: input.insert.declaration?.rightEnd,
        },
      };
      expect(built.request, fixture.mode).toEqual({
        schemaVersion: 1,
        requestId: `physical-cloning:${fixture.mode}`,
        operation: fixture.operation,
        capabilityVersion: "1.0",
        parameters: expectedParameters,
        inputs: [
          {
            kind: "sequence",
            molecule: "dna",
            topology: "linear",
            strandedness: "double",
            residues: fixture.vector.residues,
          },
        ],
      });
    }
  });

  it("refuses missing, stale and closed sources before the engine call", () => {
    const fixture = FIXTURES[0];
    if (fixture === undefined) throw new Error("fixture missing");
    const input = requestInputFor(fixture);
    const missing = buildPhysicalCloningRequest({
      ...input,
      insert: { document: null, declaration: null },
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("physical-cloning.insert.source-missing");

    const staleDocument: MoleculeDocument = { ...fixture.vector, revision: 1 };
    const stale = buildPhysicalCloningRequest({
      ...input,
      vector: { document: staleDocument, declaration: input.vector.declaration },
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe("physical-cloning.declaration.stale-revision");

    const closed = buildPhysicalCloningRequest({
      ...input,
      vector: { document: null, declaration: input.vector.declaration },
    });
    expect(closed.ok).toBe(false);
    if (!closed.ok) expect(closed.code).toBe("physical-cloning.source.closed");
  });
});

describe("science call, refusal passthrough and candidate normalization", () => {
  // eslint-disable-next-line complexity -- one table-driven assertions block over the five independent mode fixtures
  it("returns forward then reverse products with normalized physical junctions for each mode", async () => {
    const engine = physicalCloningScienceEngine();
    for (const fixture of FIXTURES) {
      const input = requestInputFor(fixture);
      const before = JSON.stringify([fixture.vector, fixture.insert]);
      const outcome = await runPhysicalCloning(engine, input);
      expect(outcome.ok, fixture.mode).toBe(true);
      if (!outcome.ok) continue;
      expect(outcome.mode).toBe(fixture.mode);
      expect(outcome.candidates.map((candidate) => candidate.orientation)).toEqual(
        fixture.candidates.map((candidate) => candidate.orientation),
      );
      expect(outcome.candidates.map((candidate) => candidate.residues)).toEqual(
        fixture.candidates.map((candidate) => candidate.residues),
      );
      for (const [index, candidate] of outcome.candidates.entries()) {
        const expected = fixture.candidates[index];
        expect(candidate.orientationLabel).toBe(
          expected?.orientation === 1 ? "forward" : "reverse",
        );
        expect(candidate.length).toBe(fixture.vectorLength + fixture.insertLength);
        expect(candidate.topology).toBe("circular");
        expect(candidate.circular).toBe(true);
        expect(candidate.composition).toEqual([
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: expected?.orientation },
        ]);
        const closing = candidate.junctions.find((junction) => junction.closing);
        const insertion = candidate.junctions.find((junction) => !junction.closing);
        expect(closing, `${fixture.mode} closing`).toBeDefined();
        expect(insertion, `${fixture.mode} insertion`).toBeDefined();
        expect(closing?.position).toBe(0);
        expect(insertion?.position).toBe(fixture.vectorLength);
        expect(closing?.leftFragment).toBe(1);
        expect(closing?.rightFragment).toBe(0);
        expect(insertion?.leftFragment).toBe(0);
        expect(insertion?.rightFragment).toBe(1);
        expect(closing?.leftEnd).toEqual(input.insert.declaration?.rightEnd);
        expect(closing?.rightEnd).toEqual(input.vector.declaration?.leftEnd);
        expect(insertion?.leftEnd).toEqual(input.vector.declaration?.rightEnd);
        expect(insertion?.rightEnd).toEqual(
          expected?.orientation === 1
            ? input.insert.declaration?.leftEnd
            : input.insert.declaration?.rightEnd,
        );
      }
      expect(JSON.stringify([fixture.vector, fixture.insert]), fixture.mode).toBe(before);
    }
  });

  it("passes a science refusal code and message through verbatim", async () => {
    const gc = FIXTURES[1];
    if (gc === undefined) throw new Error("GC fixture missing");
    const taEnds = modeEndPreset("ta", "vector");
    const input = {
      mode: "gc" as const,
      vector: {
        document: gc.vector,
        declaration: declared("vector", gc.vector, taEnds),
      },
      insert: {
        document: gc.insert,
        declaration: declared("insert", gc.insert, modeEndPreset("ta", "insert")),
      },
    };
    const outcome = await runPhysicalCloning(physicalCloningScienceEngine(), input);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.origin).toBe("science");
    expect(outcome.refusal.code).toBe("science.gc-cloning.cross-chemistry");
    expect(outcome.refusal.message).toContain("TA cloning ends");
    expect(outcome.refusal.message).toContain("GC cloning ends");
  });

  it("passes a top-strand terminal mismatch through verbatim without inferring ends in the UI", async () => {
    const ta = FIXTURES[0];
    if (ta === undefined) throw new Error("TA fixture missing");
    const mismatchedVector = dna("vec-terminal-mismatch", "Mismatched Vector", "AACCGGTTAGCG");
    const input = {
      mode: "ta" as const,
      vector: {
        document: mismatchedVector,
        declaration: declared("vector", mismatchedVector, modeEndPreset("ta", "vector")),
      },
      insert: {
        document: ta.insert,
        declaration: declared("insert", ta.insert, modeEndPreset("ta", "insert")),
      },
    };
    const outcome = await runPhysicalCloning(physicalCloningScienceEngine(), input);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.origin).toBe("science");
    expect(outcome.refusal.code).toBe("science.ta-cloning.terminal-end-mismatch");
    expect(outcome.refusal.message).toContain('must end with "T"');
    const readiness = physicalCloningReadiness({
      ...input,
      outcome,
      selectedIndex: null,
      running: false,
    });
    expect(readiness.phase).toBe("refused");
    expect(readiness.scienceRefusal).toEqual({
      code: "science.ta-cloning.terminal-end-mismatch",
      message: outcome.refusal.message,
    });
    expect(readiness.blocker?.message).toBe(outcome.refusal.message);
  });

  // eslint-disable-next-line complexity -- one fixture block compares the three independent science junction shapes
  it("normalizes the TA, GC and TOPO junction shapes into one uniform view", async () => {
    const ta = await normalize("ta", {
      products: [1, -1].map((orientation) => ({
        residues: TA_FORWARD,
        length: TA_FORWARD.length,
        topology: "circular",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation },
        ],
        junctions: [
          {
            offset: TA_VECTOR.length,
            leftFragment: 0,
            rightFragment: 1,
            leftEnd: { kind: "3'", sequence: "T" },
            rightEnd: { kind: "3'", sequence: "A" },
            closing: false,
          },
          {
            offset: 0,
            leftFragment: 1,
            rightFragment: 0,
            leftEnd: { kind: "3'", sequence: "A" },
            rightEnd: { kind: "3'", sequence: "T" },
            closing: true,
          },
        ],
      })),
    });
    expect(ta.ok).toBe(true);
    if (ta.ok) {
      expect(ta.candidates[0]?.junctions[0]).toMatchObject({ position: 12, closing: false });
      expect(ta.candidates[0]?.junctions[1]).toMatchObject({ position: 0, closing: true });
      expect(ta.candidates[1]?.orientation).toBe(-1);
    }

    const gc = await normalize("gc", {
      products: [1, -1].map((orientation) => ({
        residues: GC_FORWARD,
        length: GC_FORWARD.length,
        topology: "circular",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation },
        ],
        junctions: [
          {
            position: 0,
            leftEnd: { kind: "3'", sequence: "G" },
            rightEnd: { kind: "3'", sequence: "C" },
            closing: true,
          },
          {
            position: GC_VECTOR.length,
            leftEnd: { kind: "3'", sequence: "C" },
            rightEnd: { kind: "3'", sequence: "G" },
            closing: false,
          },
        ],
      })),
    });
    expect(gc.ok).toBe(true);
    if (gc.ok) {
      expect(gc.candidates[0]?.junctions[0]).toMatchObject({
        position: 0,
        closing: true,
        leftFragment: 1,
        rightFragment: 0,
      });
      expect(gc.candidates[0]?.junctions[1]).toMatchObject({
        position: GC_VECTOR.length,
        closing: false,
        leftFragment: 0,
        rightFragment: 1,
      });
    }

    const topo = await normalize("topo-blunt", {
      products: [1, -1].map((orientation) => ({
        residues: BLUNT_FORWARD,
        length: BLUNT_FORWARD.length,
        topology: "circular",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation },
        ],
        junctions: [
          { position: 0, leftEnd: BLUNT, rightEnd: BLUNT },
          { position: BLUNT_VECTOR.length, leftEnd: BLUNT, rightEnd: BLUNT },
        ],
      })),
    });
    expect(topo.ok).toBe(true);
    if (topo.ok) {
      expect(topo.candidates[0]?.junctions[0]).toMatchObject({
        position: 0,
        closing: true,
        leftFragment: 1,
        rightFragment: 0,
      });
      expect(topo.candidates[0]?.junctions[1]).toMatchObject({
        position: BLUNT_VECTOR.length,
        closing: false,
        leftFragment: 0,
        rightFragment: 1,
      });
    }
  });

  it("requires one forward-only directional product and two for both-orientation modes", async () => {
    const directionalRaw = {
      products: [
        {
          residues: DIRECTIONAL_FORWARD,
          length: DIRECTIONAL_FORWARD.length,
          topology: "circular",
          circular: true,
          composition: [
            { fragment: 0, orientation: 1 },
            { fragment: 1, orientation: 1 },
          ],
          junctions: [
            {
              position: 0,
              leftEnd: BLUNT,
              rightEnd: BLUNT,
            },
            {
              position: DIRECTIONAL_VECTOR.length,
              leftEnd: { kind: "5'", sequence: "GGTG" },
              rightEnd: { kind: "5'", sequence: "CACC" },
            },
          ],
        },
      ],
    };
    const directional = await normalize("topo-directional", directionalRaw);
    expect(directional.ok).toBe(true);
    if (directional.ok) {
      expect(directional.candidates).toHaveLength(1);
      expect(directional.candidates[0]?.orientationLabel).toBe("forward");
    }
    expect((await normalize("ta", directionalRaw)).ok).toBe(false);
    expect(
      (
        await normalize("topo-directional", {
          products: [...directionalRaw.products, ...directionalRaw.products],
        })
      ).ok,
    ).toBe(false);
  });
});

describe("product naming", () => {
  it("gives both candidate orientations distinct default names", () => {
    const forward = defaultPhysicalCloningProductName({
      mode: "ta",
      vectorName: "pVector",
      insertName: "Insert A",
      orientation: 1,
    });
    const reverse = defaultPhysicalCloningProductName({
      mode: "ta",
      vectorName: "pVector",
      insertName: "Insert A",
      orientation: -1,
    });
    expect(forward).not.toBe(reverse);
    expect(forward).toContain("forward");
    expect(reverse).toContain("reverse");
    expect(forward).toContain("pVector");
    expect(forward).toContain("Insert A");
    expect(
      defaultPhysicalCloningProductName({
        mode: "topo-directional",
        vectorName: "Directional Vector",
        insertName: "Directional Insert",
        orientation: 1,
      }),
    ).toContain("TOPO directional cloning");
  });
});

describe("readiness projection and stale invalidation", () => {
  const fixture = FIXTURES[0];
  if (fixture === undefined) throw new Error("fixture missing");
  const input = requestInputFor(fixture);

  function readyOutcome(mode: PhysicalCloningMode = "ta"): PhysicalCloningOutcome {
    const candidates = [
      {
        index: 0,
        orientation: 1 as const,
        orientationLabel: "forward" as const,
        residues: TA_FORWARD,
        length: TA_FORWARD.length,
        topology: "circular" as const,
        circular: true as const,
        composition: [
          { fragment: 0 as const, orientation: 1 as const },
          { fragment: 1 as const, orientation: 1 as const },
        ],
        junctions: [],
      },
      {
        index: 1,
        orientation: -1 as const,
        orientationLabel: "reverse" as const,
        residues: TA_REVERSE,
        length: TA_REVERSE.length,
        topology: "circular" as const,
        circular: true as const,
        composition: [
          { fragment: 0 as const, orientation: 1 as const },
          { fragment: 1 as const, orientation: -1 as const },
        ],
        junctions: [],
      },
    ];
    return { ok: true, mode, candidates };
  }

  it("reports missing sources and pending ends as pending, not science refusals", () => {
    const missing = physicalCloningReadiness({
      mode: "ta",
      vector: { document: null, declaration: null },
      insert: { document: null, declaration: null },
      outcome: null,
      selectedIndex: null,
      running: false,
    });
    expect(missing.phase).toBe("pending");
    expect(missing.blocker?.code).toBe("physical-cloning.vector.source-missing");
    expect(missing.scienceRefusal).toBeNull();

    const noEnds = physicalCloningReadiness({
      mode: "ta",
      vector: { document: fixture.vector, declaration: null },
      insert: { document: fixture.insert, declaration: null },
      outcome: null,
      selectedIndex: null,
      running: false,
    });
    expect(noEnds.phase).toBe("pending");
    expect(noEnds.blocker?.code).toBe("physical-cloning.vector.ends-pending");
    expect(noEnds.blocker?.origin).toBe("pending");
    expect(noEnds.scienceRefusal).toBeNull();
  });

  it("refuses a circular source and names the explicit linearisation routes", () => {
    const circular: MoleculeDocument = { ...fixture.vector, topology: "circular" };
    const result = physicalCloningReadiness({
      mode: "ta",
      vector: { document: circular, declaration: null },
      insert: input.insert,
      outcome: null,
      selectedIndex: null,
      running: false,
    });
    expect(result.phase).toBe("refused");
    expect(result.blocker?.code).toBe("physical-cloning.source.circular");
    expect(result.blocker?.message).toContain("Digest into Fragments");
    expect(result.blocker?.remedy).toContain("Digest into Fragments");
    expect(result.scienceRefusal).toBeNull();
  });

  it("refuses a stale revision or closed source by name", () => {
    const revised: MoleculeDocument = { ...fixture.vector, revision: 1 };
    const stale = physicalCloningReadiness({
      mode: "ta",
      vector: { document: revised, declaration: input.vector.declaration },
      insert: input.insert,
      outcome: null,
      selectedIndex: null,
      running: false,
    });
    expect(stale.phase).toBe("refused");
    expect(stale.blocker?.code).toBe("physical-cloning.declaration.stale-revision");

    const closed = physicalCloningReadiness({
      mode: "ta",
      vector: { document: null, declaration: input.vector.declaration },
      insert: input.insert,
      outcome: null,
      selectedIndex: null,
      running: false,
    });
    expect(closed.phase).toBe("refused");
    expect(closed.blocker?.code).toBe("physical-cloning.source.closed");
  });

  it("passes a science refusal through verbatim and keeps one remedy", () => {
    const outcome: PhysicalCloningOutcome = {
      ok: false,
      mode: "ta",
      refusal: {
        code: "science.ta-cloning.insert-end-letter",
        message: "Both insert ends must be 3'-A for TA cloning, received 3'-T",
        origin: "science",
      },
    };
    const result = physicalCloningReadiness({
      ...input,
      outcome,
      selectedIndex: null,
      running: false,
    });
    expect(result.phase).toBe("refused");
    expect(result.scienceRefusal).toEqual({
      code: "science.ta-cloning.insert-end-letter",
      message: "Both insert ends must be 3'-A for TA cloning, received 3'-T",
    });
    expect(result.blocker?.code).toBe("science.ta-cloning.insert-end-letter");
    expect(result.blocker?.message).toBe(
      "Both insert ends must be 3'-A for TA cloning, received 3'-T",
    );
    expect(result.blocker?.origin).toBe("science");
    expect(result.blocker?.remedy.length).toBeGreaterThan(10);
  });

  it("requires an explicit candidate choice for both orientations and auto-selects directional", () => {
    const two = readyOutcome("ta");
    const unchosen = physicalCloningReadiness({
      ...input,
      outcome: two,
      selectedIndex: null,
      running: false,
    });
    expect(unchosen.phase).toBe("pending");
    expect(unchosen.blocker?.code).toBe("physical-cloning.candidate.choice-required");
    expect(unchosen.selectedCandidate).toBeNull();

    const chosen = physicalCloningReadiness({
      ...input,
      outcome: two,
      selectedIndex: 1,
      running: false,
    });
    expect(chosen.phase).toBe("ready");
    expect(chosen.selectedCandidate?.orientationLabel).toBe("reverse");
    expect(chosen.selectedIndex).toBe(1);

    const directionalInput = requestInputFor(
      FIXTURES[4] ??
        (() => {
          throw new Error("directional fixture missing");
        })(),
    );
    const directional = physicalCloningReadiness({
      ...directionalInput,
      outcome: {
        ok: true,
        mode: "topo-directional",
        candidates: [
          {
            index: 0,
            orientation: 1,
            orientationLabel: "forward",
            residues: DIRECTIONAL_FORWARD,
            length: DIRECTIONAL_FORWARD.length,
            topology: "circular",
            circular: true,
            composition: [
              { fragment: 0, orientation: 1 },
              { fragment: 1, orientation: 1 },
            ],
            junctions: [],
          },
        ],
      },
      selectedIndex: null,
      running: false,
    });
    expect(directional.phase).toBe("ready");
    expect(directional.selectedCandidate?.orientationLabel).toBe("forward");
  });

  it("refuses a duplicate create once the same product was created", () => {
    const result = physicalCloningReadiness({
      ...input,
      outcome: readyOutcome("ta"),
      selectedIndex: 0,
      running: false,
      createdSame: true,
    });
    expect(result.phase).toBe("refused");
    expect(result.blocker?.code).toBe("physical-cloning.product-created");
    expect(result.scienceRefusal).toBeNull();
  });

  it("changes the input key on a revision, end or source change for stale invalidation", () => {
    const base = physicalCloningInputKey(input);
    const revised = physicalCloningInputKey({
      ...input,
      vector: { ...input.vector, document: { ...fixture.vector, revision: 1 } },
    });
    expect(revised).not.toBe(base);
    const changedEnds = physicalCloningInputKey({
      ...input,
      insert: {
        document: fixture.insert,
        declaration: {
          ...(input.insert.declaration as DeclaredSource),
          rightEnd: { kind: "3'", sequence: "C" },
        },
      },
    });
    expect(changedEnds).not.toBe(base);
  });
});
