/**
 * Silent-site renderer model.
 *
 * These tests drive the real science engine through the model: a plan is only a
 * plan when the region translates to the operation's protein, and apply only
 * submits when the chosen candidate is a length-preserving silent edit of the
 * current document. The expected sequences are the handbook BamHI case
 * (`GGATCC`), hand-derived from the standard code.
 */
import type { MoleculeDocument, MutationOperation, ScienceEngine, Span } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import type { CodonEditStore } from "../../src/renderer/src/codon-model";
import {
  SILENT_SITE_CONTEXT_BASES,
  SILENT_SITE_ROW_LIMIT,
  applySilentSite,
  computeSilentSites,
  silentSiteStatus,
  visibleSilentSite,
  type SilentSiteCandidateView,
  type SilentSitePlan,
  type SilentSiteRequest,
} from "../../src/renderer/src/silent-site-model";

const ENGINE: ScienceEngine = createSlapGeneScienceEngine();

/** `ATG GGA TCT TAA`: M G S *, one substitution away from a BamHI site. */
const CDS = "ATGGGATCTTAA";
/** `ATG GGA TCC TAA`: the same protein with a BamHI site at position 3. */
const WITH_SITE = "ATGGGATCCTAA";

function dnaDocument(residues: string = CDS, revision = 0): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-silent-site",
    revision,
    name: "silent_probe.dna",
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

function range(start: number, end: number): Span {
  return { kind: "range", start, end };
}

function request(overrides: Partial<SilentSiteRequest> = {}): SilentSiteRequest {
  return {
    document: dnaDocument(),
    selection: [],
    mode: "create",
    enzyme: "BamHI",
    frame: 1,
    maxChanges: 1,
    ...overrides,
  };
}

async function plan(overrides: Partial<SilentSiteRequest> = {}): Promise<SilentSitePlan> {
  const outcome = await computeSilentSites(ENGINE, request(overrides));
  if (!outcome.ok) {
    throw new Error(`expected a plan, got ${outcome.code}: ${outcome.message}`);
  }
  return outcome;
}

async function translationOf(residues: string, frame: 0 | 1 | 2 = 0): Promise<string> {
  const result = await ENGINE.run({
    schemaVersion: 1,
    requestId: "silent-site-model-translation",
    operation: "translation",
    capabilityVersion: "1.0",
    parameters: { frame, codonTable: 1 },
    inputs: [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "double",
        residues,
      },
    ],
  });
  if (result.status !== "ok") {
    throw new Error("the translation probe failed");
  }
  return (result.outputs[0]?.value as unknown as { readonly residues: string }).residues;
}

function candidate(
  residues: string,
  overrides: Partial<SilentSiteCandidateView> = {},
): SilentSiteCandidateView {
  return {
    index: 1,
    changeCount: 0,
    changes: [],
    residues,
    createdSites: [],
    removedSites: [],
    preview: [],
    ...overrides,
  };
}

interface Submission {
  readonly documentId: string;
  readonly surfaceId: string;
  readonly operation: MutationOperation;
}

function fakeStore(
  options: {
    readonly result?: {
      readonly status: "accepted" | "rejected";
      readonly diagnostics: readonly {
        readonly severity: string;
        readonly code: string;
        readonly message: string;
      }[];
    };
    readonly document?: MoleculeDocument;
    readonly activeDocumentId?: string;
  } = {},
): {
  readonly store: CodonEditStore;
  readonly submissions: Submission[];
  readonly refreshes: () => number;
  readonly statuses: () => readonly string[];
} {
  const submissions: Submission[] = [];
  const statuses: string[] = [];
  let refreshes = 0;
  const store: CodonEditStore = {
    activeDocumentId: () => options.activeDocumentId ?? "doc-silent-site",
    addressedSurfaceId: () => "surface-1",
    currentWorkspace: () => ({
      document: () => options.document ?? dnaDocument(),
      submitOperation: (documentId, surfaceId, operation) => {
        submissions.push({ documentId, surfaceId, operation });
        return options.result ?? { status: "accepted", diagnostics: [] };
      },
    }),
    refresh: () => {
      refreshes += 1;
    },
    publishStatus: (message) => {
      if (message !== null) statuses.push(message);
    },
  };
  return {
    store,
    submissions,
    refreshes: () => refreshes,
    statuses: () => statuses,
  };
}

describe("computeSilentSites", () => {
  it("plans a one-base BamHI creation and proves the protein", async () => {
    const result = await plan();
    expect(result.protein).toBe("MGS*");
    expect(result.enzyme).toEqual({
      name: "BamHI",
      site: "GGATCC",
      requested: "BAMHI",
    });
    expect(result.candidates).toHaveLength(1);
    const only = result.candidates[0];
    expect(only?.changeCount).toBe(1);
    expect(only?.changes).toEqual([
      {
        position: 9,
        from: "T",
        to: "C",
        originalCodon: "TCT",
        codon: "TCC",
        aminoAcid: "S",
      },
    ]);
    expect(only?.residues).toBe(WITH_SITE);
    expect(only?.createdSites).toEqual([{ position: 3, strand: 1 }]);
    expect(only?.removedSites).toEqual([]);
    expect(result.replaceSpan).toEqual({ kind: "range", start: 0, end: 12 });
    expect(await translationOf(WITH_SITE)).toBe(result.protein);
  });

  it("marks only the changed base inside a short context window", async () => {
    const result = await plan();
    const preview = result.candidates[0]?.preview ?? [];
    expect(preview.filter((segment) => segment.changed).map((segment) => segment.text)).toEqual([
      "C",
    ]);
    const total = preview.reduce((length, segment) => length + segment.text.length, 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(SILENT_SITE_CONTEXT_BASES * 2 + 1);
  });

  it("plans a removal of every occurrence and lists the smallest edits first", async () => {
    const result = await plan({
      document: dnaDocument(WITH_SITE),
      mode: "destroy",
      maxChanges: 2,
    });
    expect(result.protein).toBe("MGS*");
    expect(result.candidates[0]?.changes[0]).toEqual({
      position: 6,
      from: "A",
      to: "C",
      originalCodon: "GGA",
      codon: "GGC",
      aminoAcid: "G",
    });
    expect(result.candidates[0]?.removedSites).toEqual([{ position: 3, strand: 1 }]);
    for (const entry of result.candidates) {
      expect(entry.removedSites).toEqual([{ position: 3, strand: 1 }]);
      expect(entry.createdSites).toEqual([]);
    }
  });

  it("scopes the search to one contiguous selection", async () => {
    const document = dnaDocument("TTTT" + CDS + "GG");
    const result = await plan({
      document,
      selection: [range(4, 16)],
    });
    expect(result.scope.source).toBe("selection");
    expect(result.scope.documentStart).toBe(4);
    expect(result.replaceSpan).toEqual({ kind: "range", start: 4, end: 16 });
    expect(result.candidates[0]?.residues).toBe(WITH_SITE);
    expect(result.candidates[0]?.changes[0]?.position).toBe(13);
  });

  it("presents a candidate whose site starts in the frame offset", async () => {
    // Frame 2 keeps the first base; the occurrence at 0..5 is created by the
    // synonymous GAC -> GAT change in the first codon at 0-based position 3.
    const result = await plan({
      document: dnaDocument("GGACCCTGCTTAA"),
      frame: 2,
      maxChanges: 1,
    });

    expect(result.protein).toBe("DPA*");
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.changes).toEqual([
      {
        position: 4,
        from: "C",
        to: "T",
        originalCodon: "GAC",
        codon: "GAT",
        aminoAcid: "D",
      },
    ]);
    expect(result.candidates[0]?.createdSites).toEqual([{ position: 0, strand: 1 }]);
    expect(result.candidates[0]?.residues).toBe("GGATCCTGCTTAA");
  });

  it("surfaces the operation's refusal for a site that is absent", async () => {
    const outcome = await computeSilentSites(ENGINE, request({ mode: "destroy" }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.silent-site.no-site");
    expect(outcome.scope?.source).toBe("document");
  });

  it("refuses an empty enzyme before the science runs", async () => {
    const outcome = await computeSilentSites(ENGINE, request({ enzyme: "  " }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("silent-site.no-enzyme");
  });

  it("refuses several selection ranges instead of folding them", async () => {
    const outcome = await computeSilentSites(
      ENGINE,
      request({ selection: [range(0, 3), range(6, 9)] }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("silent-site.multi-range");
  });

  it("refuses a non-DNA document", async () => {
    const protein = { ...dnaDocument("MGS"), molecule: "protein" as const };
    const outcome = await computeSilentSites(ENGINE, request({ document: protein }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("silent-site.not-dna");
  });

  it("shows a plan only for its own controls", async () => {
    const result = await plan();
    expect(visibleSilentSite(result, "create", "BamHI", 1)).toBe(result);
    expect(visibleSilentSite(result, "destroy", "BamHI", 1)).toBeNull();
    expect(visibleSilentSite(result, "create", "EcoRI", 1)).toBeNull();
    expect(visibleSilentSite(result, "create", "BamHI", 2)).toBeNull();
  });

  it("caps only the rendered rows", async () => {
    const result = await plan({
      document: dnaDocument(WITH_SITE),
      mode: "destroy",
      maxChanges: 2,
    });
    expect(result.totalCandidates).toBeLessThanOrEqual(SILENT_SITE_ROW_LIMIT);
    expect(result.truncated).toBe(false);
  });
});

describe("applySilentSite", () => {
  it("submits exactly one replace of the region and publishes the status", async () => {
    const result = await plan();
    const chosen = result.candidates[0] as SilentSiteCandidateView;
    const fake = fakeStore();

    const applied = await applySilentSite(ENGINE, fake.store, result, chosen);

    expect(applied).toEqual({ ok: true });
    expect(fake.submissions).toEqual([
      {
        documentId: "doc-silent-site",
        surfaceId: "surface-1",
        operation: {
          kind: "replace",
          span: { kind: "range", start: 0, end: 12 },
          residues: WITH_SITE,
        },
      },
    ]);
    expect(fake.refreshes()).toBe(1);
    expect(fake.statuses()).toEqual(["Created 1 BamHI site (1 base changed)"]);
    expect(silentSiteStatus(result, chosen)).toBe("Created 1 BamHI site (1 base changed)");
  });

  it("refuses a stale plan before a command exists", async () => {
    const result = await plan();
    const fake = fakeStore({ document: dnaDocument(CDS, 3) });

    const applied = await applySilentSite(
      ENGINE,
      fake.store,
      result,
      result.candidates[0] as SilentSiteCandidateView,
    );

    expect(applied).toEqual({
      ok: false,
      code: "silent-site.stale",
      message:
        "The document changed after the silent-site search; no edit was made. " +
        "Run the search again on the current sequence.",
    });
    expect(fake.submissions).toEqual([]);
  });

  it("refuses a candidate that is the current region", async () => {
    const result = await plan();
    const fake = fakeStore();

    const applied = await applySilentSite(ENGINE, fake.store, result, candidate(CDS));

    expect(applied.ok).toBe(false);
    expect(applied.code).toBe("silent-site.no-op");
    expect(fake.submissions).toEqual([]);
  });

  it("refuses a candidate that changes the region length", async () => {
    const result = await plan();
    const fake = fakeStore();

    const applied = await applySilentSite(ENGINE, fake.store, result, candidate("ATGGGATCCTA"));

    expect(applied.ok).toBe(false);
    expect(applied.code).toBe("silent-site.length-change");
    expect(fake.submissions).toEqual([]);
  });

  it("refuses a candidate that does not translate to the planned protein", async () => {
    const result = await plan();
    const fake = fakeStore();
    // GGA -> AAA is a lysine, so the protein changes from MGS* to MKS*.
    const shifted = "ATGAAATCCTAA";

    const applied = await applySilentSite(ENGINE, fake.store, result, candidate(shifted));

    expect(applied.ok).toBe(false);
    expect(applied.code).toBe("silent-site.invariant");
    expect(fake.submissions).toEqual([]);
  });

  it("reports a rejected authority result without inventing a status", async () => {
    const result = await plan();
    const fake = fakeStore({
      result: {
        status: "rejected",
        diagnostics: [{ severity: "error", code: "document.stale", message: "revision moved" }],
      },
    });

    const applied = await applySilentSite(
      ENGINE,
      fake.store,
      result,
      result.candidates[0] as SilentSiteCandidateView,
    );

    expect(applied).toEqual({
      ok: false,
      code: "document.stale",
      message: "revision moved",
    });
    expect(fake.statuses()).toEqual([]);
  });

  it("refuses to apply when no document is open", async () => {
    const result = await plan();
    const store = {
      ...fakeStore().store,
      activeDocumentId: () => null,
    };

    const applied = await applySilentSite(
      ENGINE,
      store,
      result,
      result.candidates[0] as SilentSiteCandidateView,
    );

    expect(applied.ok).toBe(false);
    expect(applied.code).toBe("silent-site.no-document");
  });
});

describe("failure shapes", () => {
  it("returns the engine's diagnostic for a region the operation refuses", async () => {
    const outcome = await computeSilentSites(
      ENGINE,
      request({ document: dnaDocument("ATGGGATCTTAAA"), maxChanges: 1 }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.silent-site.region-not-codon-multiple");
  });
});
