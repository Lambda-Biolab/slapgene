import type {
  JsonValue,
  MoleculeDocument,
  MutationOperation,
  ScienceEngine,
  ScienceRequest,
  ScienceResult,
  Span,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  CODON_GENETIC_TABLE_LABEL,
  DEFAULT_CODON_FRAME,
  applyCodonOptimisation,
  applyReverseInsert,
  chooseCodonScope,
  codonTrailingPositions,
  computeCodonOptimisation,
  computeCodonUsage,
  computeReverseTranslation,
  formatCai,
  formatCodonFraction,
  reverseCreatePayload,
  reverseTranslatedName,
  splitCodonFrame,
  visibleCodonOptimisation,
  visibleCodonUsage,
  visibleReverseTranslation,
  type CodonEditStore,
  type CodonOptimisationPlan,
  type ReverseInsertPlan,
  type ReverseTranslationRequest,
} from "../../src/renderer/src/codon-model";
import { createSlapGeneScienceEngine } from "@slapgene/science";

const ENGINE = createSlapGeneScienceEngine();

/**
 * A 13 bp DNA whose frame-1 reading is ATG GCC GCA TAA plus one trailing G.
 * Under the shipped uniform table the optimised codons are ATG GCT GCT TAA,
 * so two codons change and the trailing base must survive the replace.
 */
const PROBE = "ATGGCCGCATAAG";

function dnaDocument(residues: string = PROBE): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-codon",
    revision: 0,
    name: "codon_probe.dna",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function rnaDocument(): MoleculeDocument {
  return { ...dnaDocument("AUGGCCGCAUAA"), molecule: "rna" };
}

function range(start: number, end: number): Span {
  return { kind: "range", start, end };
}

function okResult(value: unknown): ScienceResult {
  return {
    status: "ok",
    schemaVersion: 1,
    requestId: "stub",
    outputs: [{ kind: "codon-usage", value: value as JsonValue }],
    diagnostics: [],
  };
}

function errorResult(code: string, message: string): ScienceResult {
  return {
    status: "error",
    schemaVersion: 1,
    requestId: "stub",
    reason: "failed",
    diagnostics: [{ severity: "error", code, message, path: "$" }],
  };
}

function stubEngine(run: (operation: string) => Promise<ScienceResult>): ScienceEngine {
  return {
    id: "stub",
    version: "0",
    capabilities: () => [
      {
        operation: "codon-usage",
        version: "1",
        inputSchema: "science-sequence-v1",
        outputSchema: "science-codon-usage-v1",
        description: "stub",
      },
      {
        operation: "codon-optimisation",
        version: "1",
        inputSchema: "science-protein-sequence-v1",
        outputSchema: "science-codon-usage-v1",
        description: "stub",
      },
      {
        operation: "translation",
        version: "1",
        inputSchema: "science-sequence-v1",
        outputSchema: "science-protein-sequence-v1",
        description: "stub",
      },
    ],
    run: (request) => run(request.operation),
  };
}

describe("chooseCodonScope and splitCodonFrame", () => {
  it("uses one range selection and reports document coordinates", () => {
    const scope = chooseCodonScope(dnaDocument(`TT${PROBE}`), [range(2, 15)]);
    expect(scope.source).toBe("selection");
    expect(scope.documentStart).toBe(2);
    expect(scope.documentEnd).toBe(15);
    expect(scope.residues).toBe(PROBE);
    expect(scope.selectionRanges).toBe(1);
  });

  it("falls back to the whole document for a caret or empty selection", () => {
    const scope = chooseCodonScope(dnaDocument(), []);
    expect(scope.source).toBe("document");
    expect(scope.documentStart).toBe(0);
    expect(scope.documentEnd).toBe(PROBE.length);
  });

  it("counts several ranges so the caller can refuse them", () => {
    const scope = chooseCodonScope(dnaDocument(), [range(0, 3), range(6, 9)]);
    expect(scope.selectionRanges).toBe(2);
  });

  it("splits frame 1 into whole codons and the one trailing base", () => {
    const split = splitCodonFrame(PROBE, 1);
    expect(split.leading).toBe(0);
    expect(split.coding).toBe("ATGGCCGCATAA");
    expect(split.trailing).toBe("G");
    expect(split.trailingStart).toBe(12);
  });

  it("splits frame 2 with one leading base and no trailing base", () => {
    const split = splitCodonFrame(PROBE, 2);
    expect(split.leading).toBe(1);
    expect(split.coding).toBe("TGGCCGCATAAG");
    expect(split.trailing).toBe("");
    expect(split.trailingStart).toBe(13);
  });

  it("splits frame 3 with two leading bases and two trailing bases", () => {
    const split = splitCodonFrame(PROBE, 3);
    expect(split.leading).toBe(2);
    expect(split.coding).toBe("GGCCGCATA");
    expect(split.trailing).toBe("AG");
    expect(split.trailingStart).toBe(11);
  });

  it("normalises RNA residues to DNA for the frame split", () => {
    expect(splitCodonFrame("AUGGCCGCAUAA", 1).coding).toBe("ATGGCCGCATAA");
  });

  it("maps a two-base trailing run to both document positions", () => {
    const scope = chooseCodonScope(dnaDocument(), []);
    expect(codonTrailingPositions(scope, splitCodonFrame(scope.residues, 3))).toEqual({
      first: 12,
      last: 13,
    });
  });

  it("maps trailing positions through a selection's document offset", () => {
    const scope = chooseCodonScope(dnaDocument(`TT${PROBE}`), [range(2, 15)]);
    expect(codonTrailingPositions(scope, splitCodonFrame(scope.residues, 1))).toEqual({
      first: 15,
      last: 15,
    });
  });
});

describe("computeCodonUsage", () => {
  it("plumbs the operation's CAI and reports the frame's trailing base", async () => {
    const outcome = await computeCodonUsage(ENGINE, {
      document: dnaDocument(),
      selection: [],
      frame: 1,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.frame).toBe(1);
    expect(outcome.cai).toBe(1);
    expect(outcome.codonCount).toBe(4);
    expect(outcome.split.trailing).toBe("G");
    expect(outcome.groups.map((group) => group.residue)).toEqual(["M", "A", "*"]);
    expect(outcome.tableName).toBe("uniform");
    expect(CODON_GENETIC_TABLE_LABEL).toBe("1 (Standard)");
    expect(visibleCodonUsage(outcome, 1)).toBe(outcome);
    expect(visibleCodonUsage(outcome, 2)).toBeNull();
  });

  it("uses the operation's CAI rather than recomputing it", async () => {
    const engine = stubEngine(async () => okResult({ cai: 0.4242 }));
    const outcome = await computeCodonUsage(engine, {
      document: dnaDocument(),
      selection: [],
      frame: 1,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.cai).toBe(0.4242);
  });

  it("reads a selection relative to its own first base and keeps document offsets", async () => {
    const outcome = await computeCodonUsage(ENGINE, {
      document: dnaDocument(`TT${PROBE}`),
      selection: [range(2, 15)],
      frame: 1,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.scope.documentStart).toBe(2);
    expect(outcome.split.trailing).toBe("G");
    expect(outcome.codonCount).toBe(4);
  });

  it("changes the reading with the frame", async () => {
    const outcome = await computeCodonUsage(ENGINE, {
      document: dnaDocument(),
      selection: [],
      frame: 2,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.split.trailing).toBe("");
    expect(outcome.groups.map((group) => group.residue)).toEqual(["P", "H", "K", "W"]);
  });

  it("refuses a missing, RNA, empty or multi-range scope by name", async () => {
    const missing = await computeCodonUsage(ENGINE, {
      document: null,
      selection: [],
      frame: 1,
    });
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.code).toBe("codon.no-document");

    const rna = await computeCodonUsage(ENGINE, {
      document: rnaDocument(),
      selection: [],
      frame: 1,
    });
    expect(rna.ok).toBe(false);
    if (rna.ok) return;
    expect(rna.code).toBe("science.codon-usage.unsupported-molecule");

    const empty = await computeCodonUsage(ENGINE, {
      document: dnaDocument(""),
      selection: [],
      frame: 1,
    });
    expect(empty.ok).toBe(false);
    if (empty.ok) return;
    expect(empty.code).toBe("science.codon-usage.empty-sequence");

    const short = await computeCodonUsage(ENGINE, {
      document: dnaDocument("AT"),
      selection: [],
      frame: 1,
    });
    expect(short.ok).toBe(false);
    if (short.ok) return;
    expect(short.code).toBe("science.codon-usage.empty-sequence");

    const multi = await computeCodonUsage(ENGINE, {
      document: dnaDocument(),
      selection: [range(0, 3), range(6, 9)],
      frame: 1,
    });
    expect(multi.ok).toBe(false);
    if (multi.ok) return;
    expect(multi.code).toBe("codon.multi-range");
  });

  it("surfaces the operation's ambiguous-codon rejection", async () => {
    const outcome = await computeCodonUsage(ENGINE, {
      document: dnaDocument("ATNGCCGCATAA"),
      selection: [],
      frame: 1,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.codon-usage.ambiguous-codon");
  });
});

describe("computeCodonOptimisation", () => {
  it("changes the preferred codons, keeps the trailing base and proves the protein", async () => {
    const outcome = await computeCodonOptimisation(ENGINE, {
      document: dnaDocument(),
      selection: [],
      frame: 1,
      target: "uniform",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.protein).toBe("MAA*");
    expect(outcome.invariant).toBe(true);
    expect(outcome.residues).toBe("ATGGCTGCTTAAG");
    expect(outcome.replaceSpan).toEqual({ kind: "range", start: 0, end: 13 });
    expect(outcome.changed).toEqual([
      { index: 2, position: 4, from: "GCC", to: "GCT", aminoAcid: "A" },
      { index: 3, position: 7, from: "GCA", to: "GCT", aminoAcid: "A" },
    ]);
    expect(visibleCodonOptimisation(outcome, 1, "uniform")).toBe(outcome);
    expect(visibleCodonOptimisation(outcome, 1, "document")).toBeNull();
    expect(visibleCodonOptimisation(outcome, 2, "uniform")).toBeNull();
  });

  it("uses the document's own usage when that target is chosen", async () => {
    const outcome = await computeCodonOptimisation(ENGINE, {
      document: dnaDocument(),
      selection: [],
      frame: 1,
      target: "document",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.tableName).toBe("document");
    expect(outcome.changed).toEqual([
      { index: 3, position: 7, from: "GCA", to: "GCC", aminoAcid: "A" },
    ]);
    expect(outcome.protein).toBe("MAA*");
  });

  it("keeps document offsets when the scope is a selection", async () => {
    const outcome = await computeCodonOptimisation(ENGINE, {
      document: dnaDocument(`TT${PROBE}`),
      selection: [range(2, 15)],
      frame: 1,
      target: "uniform",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.changed.map((row) => row.position)).toEqual([6, 9]);
    expect(outcome.replaceSpan).toEqual({ kind: "range", start: 2, end: 15 });
    expect(outcome.residues).toBe("ATGGCTGCTTAAG");
  });

  it("refuses before a plan exists when the science rejects the protein", async () => {
    const unresolved = await computeCodonOptimisation(ENGINE, {
      document: dnaDocument("ATNGCCGCATAA"),
      selection: [],
      frame: 1,
      target: "uniform",
    });
    expect(unresolved.ok).toBe(false);
    if (unresolved.ok) return;
    expect(unresolved.code).toBe("science.codon-optimisation.unknown-residue");

    const empty = await computeCodonOptimisation(ENGINE, {
      document: dnaDocument(""),
      selection: [],
      frame: 1,
      target: "uniform",
    });
    expect(empty.ok).toBe(false);
    if (empty.ok) return;
    expect(empty.code).toBe("science.codon-optimisation.empty-protein");

    const short = await computeCodonOptimisation(ENGINE, {
      document: dnaDocument("AT"),
      selection: [],
      frame: 1,
      target: "uniform",
    });
    expect(short.ok).toBe(false);
    if (short.ok) return;
    expect(short.code).toBe("science.codon-optimisation.empty-protein");

    const rna = await computeCodonOptimisation(ENGINE, {
      document: rnaDocument(),
      selection: [],
      frame: 1,
      target: "uniform",
    });
    expect(rna.ok).toBe(false);
    if (rna.ok) return;
    expect(rna.code).toBe("science.codon-optimisation.unsupported-molecule");
  });

  it("refuses when the recoded DNA does not translate back to the same protein", async () => {
    const engine = stubEngine(async (operation) => {
      if (operation === "translation") return okResult({ residues: "MAA*" });
      return okResult({ residues: "ATGGCTGCTTAA", cai: 1 });
    });
    // The second translation is what the invariant check reads; make it differ.
    let translations = 0;
    const drifting: ScienceEngine = {
      ...engine,
      run: async (request) => {
        if (request.operation === "translation") {
          translations += 1;
          return okResult({ residues: translations === 1 ? "MAA*" : "MAV*" });
        }
        return okResult({ residues: "ATGGCTGCTTAA", cai: 1 });
      },
    };
    const outcome = await computeCodonOptimisation(drifting, {
      document: dnaDocument(),
      selection: [],
      frame: 1,
      target: "uniform",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("codon.optimisation.invariant");
  });

  it("surfaces a science optimisation rejection with its code", async () => {
    const engine = stubEngine(async (operation) => {
      if (operation === "translation") return okResult({ residues: "MAA*" });
      return errorResult(
        "science.codon-optimisation.residue-without-codons",
        "The supplied codon table has no codons for: A (position 2)",
      );
    });
    const outcome = await computeCodonOptimisation(engine, {
      document: dnaDocument(),
      selection: [],
      frame: 1,
      target: "document",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.codon-optimisation.residue-without-codons");
  });
});

describe("applyCodonOptimisation", () => {
  function plan(): CodonOptimisationPlan {
    return {
      ok: true,
      documentId: "doc-codon",
      documentRevision: 0,
      scope: {
        residues: PROBE,
        source: "document",
        documentStart: 0,
        documentEnd: 13,
        selectionRanges: 0,
      },
      frame: 1,
      split: splitCodonFrame(PROBE, 1),
      target: "uniform",
      tableName: "uniform",
      protein: "MAA*",
      cai: 1,
      optimisedCoding: "ATGGCTGCTTAA",
      residues: "ATGGCTGCTTAAG",
      replaceSpan: { kind: "range", start: 0, end: 13 },
      changed: [{ index: 2, position: 4, from: "GCC", to: "GCT", aminoAcid: "A" }],
      invariant: true,
    };
  }

  interface Submission {
    readonly documentId: string;
    readonly surfaceId: string;
    readonly operation: MutationOperation;
  }

  function fakeStore(
    result: { readonly status: "accepted" | "rejected" },
    options: {
      readonly activeDocumentId?: string;
      readonly document?: MoleculeDocument;
    } = {},
  ): {
    readonly store: CodonEditStore;
    readonly submissions: Submission[];
    readonly refreshes: () => number;
    readonly statuses: readonly string[];
  } {
    const submissions: Submission[] = [];
    let refreshes = 0;
    const statuses: string[] = [];
    const store = {
      activeDocumentId: () => options.activeDocumentId ?? "doc-codon",
      addressedSurfaceId: () => "surface-1",
      currentWorkspace: () => ({
        document: () => options.document ?? dnaDocument(),
        submitOperation: (documentId: string, surfaceId: string, operation: MutationOperation) => {
          submissions.push({ documentId, surfaceId, operation });
          return result.status === "accepted"
            ? { status: "accepted", diagnostics: [] }
            : {
                status: "rejected",
                diagnostics: [
                  {
                    severity: "error",
                    code: "authority.test-refusal",
                    message: "refused",
                    path: "$",
                  },
                ],
              };
        },
      }),
      refresh: () => {
        refreshes += 1;
      },
      publishStatus: (message: string | null) => {
        if (message !== null) statuses.push(message);
      },
    } as unknown as CodonEditStore;
    return { store, submissions, refreshes: () => refreshes, statuses };
  }

  it("submits exactly one replace over the captured range and refreshes once", async () => {
    const harness = fakeStore({ status: "accepted" });
    const result = await applyCodonOptimisation(ENGINE, harness.store, plan());
    expect(result.ok).toBe(true);
    expect(harness.submissions).toHaveLength(1);
    expect(harness.submissions[0]?.operation).toEqual({
      kind: "replace",
      span: { kind: "range", start: 0, end: 13 },
      residues: "ATGGCTGCTTAAG",
    });
    expect(harness.refreshes()).toBe(1);
    expect(harness.statuses).toEqual(["Optimised 1 codon"]);
  });

  it("applies a selection plan over exactly the selected range", async () => {
    const selected = `TT${PROBE}`;
    const outcome = await computeCodonOptimisation(ENGINE, {
      document: dnaDocument(selected),
      selection: [range(2, 15)],
      frame: 1,
      target: "uniform",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const harness = fakeStore({ status: "accepted" }, { document: dnaDocument(selected) });
    const result = await applyCodonOptimisation(ENGINE, harness.store, outcome);
    expect(result.ok).toBe(true);
    expect(harness.submissions).toHaveLength(1);
    expect(harness.submissions[0]?.operation).toEqual({
      kind: "replace",
      span: { kind: "range", start: 2, end: 15 },
      residues: "ATGGCTGCTTAAG",
    });
  });

  it("refuses a plan after the active document changed", async () => {
    const harness = fakeStore({ status: "accepted" }, { activeDocumentId: "doc-other" });
    const result = await applyCodonOptimisation(ENGINE, harness.store, plan());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("codon.optimisation.stale");
    expect(harness.submissions).toHaveLength(0);
  });

  it("refuses a plan after the document revision advanced", async () => {
    const harness = fakeStore(
      { status: "accepted" },
      { document: { ...dnaDocument(), revision: 4 } },
    );
    const result = await applyCodonOptimisation(ENGINE, harness.store, plan());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("codon.optimisation.stale");
    expect(harness.submissions).toHaveLength(0);
  });

  it("refuses a plan whose scoped residues changed under the same revision", async () => {
    const harness = fakeStore({ status: "accepted" }, { document: dnaDocument("ATGGCCGCATTAG") });
    const result = await applyCodonOptimisation(ENGINE, harness.store, plan());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("codon.optimisation.stale");
    expect(harness.submissions).toHaveLength(0);
  });

  it("re-translates the scoped codons before the edit and refuses a changed protein", async () => {
    const drifting: ScienceEngine = {
      ...stubEngine(async () => okResult({ residues: "MAV*" })),
    };
    const harness = fakeStore({ status: "accepted" });
    const result = await applyCodonOptimisation(drifting, harness.store, plan());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("codon.optimisation.invariant");
    expect(harness.submissions).toHaveLength(0);
  });

  it("re-translates the replacement payload and refuses a different protein", async () => {
    const harness = fakeStore({ status: "accepted" });
    const changed = {
      ...plan(),
      optimisedCoding: "ATGGCTGCTTAC",
      residues: "ATGGCTGCTTACG",
    } as unknown as CodonOptimisationPlan;
    const result = await applyCodonOptimisation(ENGINE, harness.store, changed);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("codon.optimisation.invariant");
    expect(harness.submissions).toHaveLength(0);
  });

  it("returns the authority's refusal and still made only the one attempted command", async () => {
    const harness = fakeStore({ status: "rejected" });
    const result = await applyCodonOptimisation(ENGINE, harness.store, plan());
    expect(result.ok).toBe(false);
    expect(result.code).toBe("authority.test-refusal");
    expect(harness.submissions).toHaveLength(1);
    expect(harness.statuses).toEqual([]);
  });

  it("refuses a plan whose invariant is not proven, before a command exists", async () => {
    const harness = fakeStore({ status: "accepted" });
    const unproven = { ...plan(), invariant: false } as unknown as CodonOptimisationPlan;
    const result = await applyCodonOptimisation(ENGINE, harness.store, unproven);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("codon.optimisation.invariant");
    expect(harness.submissions).toHaveLength(0);
    expect(harness.refreshes()).toBe(0);
  });
});

describe("display formatting", () => {
  it("formats the operation's numbers without changing them", () => {
    expect(formatCai(0.42424)).toBe("0.4242");
    expect(formatCodonFraction(0.5)).toBe("50.0%");
    expect(formatCodonFraction(1)).toBe("100.0%");
    expect(DEFAULT_CODON_FRAME).toBe(1);
  });
});

/** The probe above read as a protein document. */
function proteinDocument(residues: string = "MAA*"): MoleculeDocument {
  return {
    ...dnaDocument(residues),
    documentId: "doc-protein",
    name: "probe.pro",
    molecule: "protein",
    strandedness: "single",
    translations: [],
  };
}

/** The probe's first twelve bases carrying the translation MAA*. */
function translatedDocument(residues: string = PROBE): MoleculeDocument {
  return {
    ...dnaDocument(residues),
    translations: [
      {
        id: "tr-1",
        residues: "MAA*",
        source: { kind: "range", start: 0, end: 12 },
        frame: 1,
        codonTable: 1,
        sourceStrand: "forward",
        notes: "",
        metadata: {},
      },
    ],
  };
}

/** A stub that also sees the request, for refusals the real science cannot make. */
function requestStubEngine(run: (request: ScienceRequest) => ScienceResult): ScienceEngine {
  return { ...stubEngine(async () => okResult({ cai: 1 })), run: async (request) => run(request) };
}

function reverseRequest(
  overrides: Partial<ReverseTranslationRequest> = {},
): ReverseTranslationRequest {
  return {
    document: proteinDocument(),
    selection: [],
    caret: null,
    source: "protein-document",
    mode: "new-document",
    ...overrides,
  };
}

describe("computeReverseTranslation", () => {
  it("reverse translates the active protein and proves the translation invariant", async () => {
    const outcome = await computeReverseTranslation(ENGINE, reverseRequest());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.protein).toBe("MAA*");
    expect(outcome.tableName).toBe("uniform");
    expect(outcome.residues).toBe("ATGGCTGCTTAA");
    expect(outcome.dnaLength).toBe(12);
    expect(outcome.firstCodon).toBe("ATG");
    expect(outcome.lastCodon).toBe("TAA");
    expect(outcome.cai).toBe(1);
    expect(outcome.insert).toBeNull();
    expect(outcome.codons).toEqual([
      { index: 1, residue: "M", codon: "ATG", frequency: 1 },
      { index: 2, residue: "A", codon: "GCT", frequency: 0.25 },
      { index: 3, residue: "A", codon: "GCT", frequency: 0.25 },
      { index: 4, residue: "*", codon: "TAA", frequency: 1 / 3 },
    ]);
    expect(visibleReverseTranslation(outcome, "new-document", "protein-document")).toBe(outcome);
    expect(visibleReverseTranslation(outcome, "new-document", "pasted")).toBeNull();
    expect(visibleReverseTranslation(outcome, "insert", "protein-document")).toBeNull();
  });

  it("uses a translated region of the active document without reading the document again", async () => {
    const outcome = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: translatedDocument(),
        source: "translation",
        translationId: "tr-1",
      }),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.source).toBe("translation");
    expect(outcome.protein).toBe("MAA*");
    expect(outcome.residues).toBe("ATGGCTGCTTAA");
  });

  it("normalises pasted amino acids and needs no document in new-document mode", async () => {
    const outcome = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: null,
        source: "pasted",
        pastedProtein: " maa*\n",
        mode: "new-document",
      }),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.protein).toBe("MAA*");
    expect(outcome.residues).toBe("ATGGCTGCTTAA");
  });

  it("writes a leading M as ATG and a terminal * as a stop codon", async () => {
    const outcome = await computeReverseTranslation(
      ENGINE,
      reverseRequest({ source: "pasted", pastedProtein: "MA*", document: null }),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.firstCodon).toBe("ATG");
    expect(outcome.lastCodon).toBe("TAA");
    expect(outcome.residues).toBe("ATGGCTTAA");
  });

  it("refuses a stop codon inside the protein by position", async () => {
    const outcome = await computeReverseTranslation(
      ENGINE,
      reverseRequest({ source: "pasted", pastedProtein: "MAA*TA", document: null }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("codon.reverse.internal-stop");
    expect(outcome.message).toContain("position 4");
  });

  it("refuses an empty protein, the wrong document kind and a missing translation", async () => {
    const empty = await computeReverseTranslation(
      ENGINE,
      reverseRequest({ source: "pasted", pastedProtein: "  \n", document: null }),
    );
    expect(empty.ok).toBe(false);
    if (empty.ok) return;
    expect(empty.code).toBe("codon.reverse.empty-protein");

    const emptyDocument = await computeReverseTranslation(
      ENGINE,
      reverseRequest({ document: proteinDocument("") }),
    );
    expect(emptyDocument.ok).toBe(false);
    if (emptyDocument.ok) return;
    expect(emptyDocument.code).toBe("codon.reverse.empty-protein");

    const wrongKind = await computeReverseTranslation(
      ENGINE,
      reverseRequest({ document: dnaDocument() }),
    );
    expect(wrongKind.ok).toBe(false);
    if (wrongKind.ok) return;
    expect(wrongKind.code).toBe("codon.reverse.not-protein");

    const noTranslation = await computeReverseTranslation(
      ENGINE,
      reverseRequest({ document: translatedDocument(), source: "translation" }),
    );
    expect(noTranslation.ok).toBe(false);
    if (noTranslation.ok) return;
    expect(noTranslation.code).toBe("codon.reverse.no-translation");

    const unknown = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: translatedDocument(),
        source: "translation",
        translationId: "tr-missing",
      }),
    );
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.code).toBe("codon.reverse.unknown-translation");
  });

  it("surfaces the science's named refusal for a residue outside the table", async () => {
    const outcome = await computeReverseTranslation(
      ENGINE,
      reverseRequest({ source: "pasted", pastedProtein: "MZ", document: null }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.codon-optimisation.unknown-residue");
  });

  it("refuses an ATG start the table did not write", async () => {
    const engine = requestStubEngine((request) =>
      request.operation === "translation"
        ? okResult({ residues: "MAA*" })
        : okResult({ residues: "GTGGCTGCTTAA", cai: 1 }),
    );
    const outcome = await computeReverseTranslation(engine, reverseRequest());
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("codon.reverse.start-codon");
  });

  it("refuses a terminal residue that is not encoded as a stop", async () => {
    const engine = requestStubEngine((request) =>
      request.operation === "translation"
        ? okResult({ residues: "MAA*" })
        : okResult({ residues: "ATGGCTGCTTAC", cai: 1 }),
    );
    const outcome = await computeReverseTranslation(engine, reverseRequest());
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("codon.reverse.terminal-stop");
  });

  it("refuses DNA that does not translate back to the protein", async () => {
    const engine = requestStubEngine((request) =>
      request.operation === "translation"
        ? okResult({ residues: "MAV*" })
        : okResult({ residues: "ATGGCTGCTTAA", cai: 1 }),
    );
    const outcome = await computeReverseTranslation(engine, reverseRequest());
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("codon.reverse.invariant");
  });

  it("surfaces the science's missing-codon rejection instead of a fallback", async () => {
    const engine = requestStubEngine(() =>
      errorResult(
        "science.codon-optimisation.residue-without-codons",
        "The supplied codon table has no codons for: M (position 1)",
      ),
    );
    const outcome = await computeReverseTranslation(engine, reverseRequest());
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.codon-optimisation.residue-without-codons");
  });

  it("leaves the source document untouched", async () => {
    const document = translatedDocument();
    const before = JSON.stringify(document);
    await computeReverseTranslation(
      ENGINE,
      reverseRequest({ document, source: "translation", translationId: "tr-1" }),
    );
    expect(JSON.stringify(document)).toBe(before);
  });

  it("builds the create payload through the shared product builder", async () => {
    const outcome = await computeReverseTranslation(ENGINE, reverseRequest());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(reverseCreatePayload(outcome, "reverse probe")).toEqual({
      name: "reverse probe",
      molecule: "dna",
      topology: "linear",
      residues: "ATGGCTGCTTAA",
      creation: {
        label: "Reverse Translate",
        parameters: {
          operation: "reverse-translation",
          source: "protein-document",
          table: "uniform",
          proteinLength: 4,
          codonCount: 4,
        },
      },
    });
    expect(reverseTranslatedName(proteinDocument())).toBe("probe (reverse translated)");
    expect(reverseTranslatedName(null)).toBe("Reverse translated DNA");
  });

  it("plans exactly one insert at the 5' end of a single selected range", async () => {
    const document = dnaDocument("ATGGCCGCATAAG");
    const outcome = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document,
        source: "pasted",
        pastedProtein: "MAA*",
        mode: "insert",
        selection: [range(4, 10)],
      }),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.insert).toEqual({
      documentId: document.documentId,
      documentRevision: 0,
      anchor: { kind: "caret", start: 4, end: 4 },
      protein: "MAA*",
      residues: "ATGGCTGCTTAA",
      operation: {
        kind: "insert",
        at: { kind: "caret", start: 4, end: 4 },
        residues: "ATGGCTGCTTAA",
      },
      codonCount: 4,
    });
  });

  it("plans the insert at the caret when the selection carries no range", async () => {
    const outcome = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: dnaDocument("ATGGCCGCATAAG"),
        source: "pasted",
        pastedProtein: "MAA*",
        mode: "insert",
        caret: 7,
      }),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.insert?.anchor).toEqual({ kind: "caret", start: 7, end: 7 });
  });

  it("refuses multi-range, anchorless, non-DNA and replacement inserts by name", async () => {
    const multi = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: dnaDocument("ATGGCCGCATAAG"),
        source: "pasted",
        pastedProtein: "MAA*",
        mode: "insert",
        selection: [range(0, 3), range(6, 9)],
      }),
    );
    expect(multi.ok).toBe(false);
    if (multi.ok) return;
    expect(multi.code).toBe("codon.reverse.multi-range");

    const anchorless = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: dnaDocument("ATGGCCGCATAAG"),
        source: "pasted",
        pastedProtein: "MAA*",
        mode: "insert",
      }),
    );
    expect(anchorless.ok).toBe(false);
    if (anchorless.ok) return;
    expect(anchorless.code).toBe("codon.reverse.no-anchor");

    const nonDna = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: proteinDocument(),
        source: "protein-document",
        mode: "insert",
      }),
    );
    expect(nonDna.ok).toBe(false);
    if (nonDna.ok) return;
    expect(nonDna.code).toBe("codon.reverse.not-dna");

    const noDocument = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: null,
        source: "pasted",
        pastedProtein: "MAA*",
        mode: "insert",
      }),
    );
    expect(noDocument.ok).toBe(false);
    if (noDocument.ok) return;
    expect(noDocument.code).toBe("codon.no-document");

    const replace = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: dnaDocument("ATGGCCGCATAAG"),
        source: "pasted",
        pastedProtein: "MAA*",
        mode: "insert",
        insertMode: "replace",
        selection: [range(4, 7)],
      }),
    );
    expect(replace.ok).toBe(false);
    if (replace.ok) return;
    expect(replace.code).toBe("codon.reverse.replace-unsupported");

    const outOfFrame = await computeReverseTranslation(
      ENGINE,
      reverseRequest({
        document: dnaDocument("ATGGCCGCATAAG"),
        source: "pasted",
        pastedProtein: "MAA*",
        mode: "insert",
        insertMode: "replace",
        selection: [range(4, 8)],
      }),
    );
    expect(outOfFrame.ok).toBe(false);
    if (outOfFrame.ok) return;
    expect(outOfFrame.code).toBe("codon.reverse.not-in-frame");
  });
});

describe("applyReverseInsert", () => {
  interface Submission {
    readonly documentId: string;
    readonly surfaceId: string;
    readonly operation: MutationOperation;
  }

  function plan(): ReverseInsertPlan {
    return {
      documentId: "doc-codon",
      documentRevision: 0,
      anchor: { kind: "caret", start: 4, end: 4 },
      protein: "MAA*",
      residues: "ATGGCTGCTTAA",
      operation: {
        kind: "insert",
        at: { kind: "caret", start: 4, end: 4 },
        residues: "ATGGCTGCTTAA",
      },
      codonCount: 4,
    };
  }

  function harness(
    result: { readonly status: "accepted" | "rejected" },
    options: {
      readonly activeDocumentId?: string;
      readonly document?: MoleculeDocument;
    } = {},
  ): {
    readonly store: CodonEditStore;
    readonly submissions: Submission[];
    readonly refreshes: () => number;
    readonly statuses: readonly string[];
    readonly document: MoleculeDocument;
  } {
    const document = options.document ?? dnaDocument();
    const submissions: Submission[] = [];
    const statuses: string[] = [];
    let refreshes = 0;
    const store = {
      activeDocumentId: () => options.activeDocumentId ?? "doc-codon",
      addressedSurfaceId: () => "surface-1",
      currentWorkspace: () => ({
        document: () => document,
        submitOperation: (documentId: string, surfaceId: string, operation: MutationOperation) => {
          submissions.push({ documentId, surfaceId, operation });
          return result.status === "accepted"
            ? { status: "accepted", diagnostics: [] }
            : {
                status: "rejected",
                diagnostics: [
                  {
                    severity: "error",
                    code: "authority.test-refusal",
                    message: "refused",
                    path: "$",
                  },
                ],
              };
        },
      }),
      refresh: () => {
        refreshes += 1;
      },
      publishStatus: (message: string | null) => {
        if (message !== null) statuses.push(message);
      },
    } as unknown as CodonEditStore;
    return { store, submissions, refreshes: () => refreshes, statuses, document };
  }

  it("submits exactly one insert at the planned caret and refreshes once", async () => {
    const test = harness({ status: "accepted" });
    const before = JSON.stringify(test.document);
    const result = await applyReverseInsert(ENGINE, test.store, plan());
    expect(result.ok).toBe(true);
    expect(test.submissions).toHaveLength(1);
    expect(test.submissions[0]?.operation).toEqual({
      kind: "insert",
      at: { kind: "caret", start: 4, end: 4 },
      residues: "ATGGCTGCTTAA",
    });
    expect(test.refreshes()).toBe(1);
    expect(test.statuses).toEqual(["Inserted 4 codons (12 bp)"]);
    expect(JSON.stringify(test.document)).toBe(before);
  });

  it("refuses a plan after the document revision advanced", async () => {
    const test = harness({ status: "accepted" }, { document: { ...dnaDocument(), revision: 3 } });
    const result = await applyReverseInsert(ENGINE, test.store, plan());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("codon.reverse.stale");
    expect(test.submissions).toHaveLength(0);
  });

  it("refuses a plan for another active document", async () => {
    const test = harness({ status: "accepted" }, { activeDocumentId: "doc-other" });
    const result = await applyReverseInsert(ENGINE, test.store, plan());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("codon.reverse.stale");
    expect(test.submissions).toHaveLength(0);
  });

  it("re-translates the planned DNA and refuses a different protein", async () => {
    const engine = requestStubEngine(() => okResult({ residues: "MAV*" }));
    const test = harness({ status: "accepted" });
    const result = await applyReverseInsert(engine, test.store, plan());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("codon.reverse.invariant");
    expect(test.submissions).toHaveLength(0);
  });

  it("returns the authority's refusal after the one attempted command", async () => {
    const test = harness({ status: "rejected" });
    const result = await applyReverseInsert(ENGINE, test.store, plan());
    expect(result.ok).toBe(false);
    expect(result.code).toBe("authority.test-refusal");
    expect(test.submissions).toHaveLength(1);
    expect(test.statuses).toEqual([]);
  });

  it("refuses an anchor outside the current sequence", async () => {
    const test = harness({ status: "accepted" }, { document: dnaDocument("AT") });
    const result = await applyReverseInsert(ENGINE, test.store, plan());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("codon.reverse.stale");
    expect(test.submissions).toHaveLength(0);
  });
});
