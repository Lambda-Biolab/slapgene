import { describe, expect, it } from "vitest";

import {
  assemblePlannedParts,
  attachPrimerDesigns,
  gibsonProductSpans,
  gibsonVectorDefaults,
  matchVectorSelection,
  originalSpan,
  originalSpanLabel,
  planAssembly,
  planFragment,
  planVector,
  primerRegenerationTarget,
  rotateCircular,
  selectDeclaredProducts,
  sliceRegion,
  substituteVectorAmplicon,
  vectorCutSites,
  vectorInsertionSites,
  wizardDrafts,
  type FragmentPlanRequest,
  type Orientation,
  type PlannedPart,
  type VectorPlanRequest,
  type WizardPlan,
  requireVectorAmplicon,
} from "../../src/renderer/src/assembly-wizard-model";

/**
 * One 20 bp DNA source. The literals in this file are hand-computed:
 *
 *   SRC          = ACGTTGCAAGTCCTAGGCTA (20 bp)
 *   SRC rotated 3 = TTGCAAGTCCTAGGCTAACG
 *   reverseComplement(SRC) = TAGCCTAGGACTTGCAACGT
 */
const SRC = "ACGTTGCAAGTCCTAGGCTA";
const SRC_ROTATED_3 = "TTGCAAGTCCTAGGCTAACG";
const SRC_REVERSE_COMPLEMENT = "TAGCCTAGGACTTGCAACGT";

const LINEAR = "linear" as const;
const CIRCULAR = "circular" as const;

function source(documentId: string, residues: string, topology: "linear" | "circular" = LINEAR) {
  return { documentId, name: `${documentId} name`, residues, topology };
}

function vector(overrides: Partial<VectorPlanRequest> = {}): VectorPlanRequest {
  return {
    source: source("doc-vec", SRC, CIRCULAR),
    region: "whole",
    selection: null,
    position: null,
    linearise: false,
    orientation: "+",
    ...overrides,
  };
}

function fragment(overrides: Partial<FragmentPlanRequest> = {}): FragmentPlanRequest {
  return {
    rowKey: "row-1",
    name: "Insert one",
    source: null,
    pasted: SRC,
    region: "whole",
    selection: null,
    orientation: "+",
    ...overrides,
  };
}

/** The vector part of a vector-entry plan; such a plan always has one. */
function vectorPart(plan: WizardPlan): PlannedPart {
  if (plan.vector === null) throw new Error("this plan has no vector part");
  return plan.vector;
}

describe("assembly wizard rotation", () => {
  it("returns the residues unchanged at position 0", () => {
    const result = rotateCircular(SRC, 0);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.residues).toBe(SRC);
  });

  it("rotates a circular molecule so the cut sits at the origin", () => {
    const result = rotateCircular(SRC, 3);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.residues).toBe(SRC_ROTATED_3);
      expect(result.residues.length).toBe(SRC.length);
    }
  });

  it("treats a cut at the full length as the origin", () => {
    const result = rotateCircular(SRC, SRC.length);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.residues).toBe(SRC);
  });

  it("refuses a negative or fractional cut by name", () => {
    for (const cut of [-1, 1.5, Number.NaN]) {
      const result = rotateCircular(SRC, cut);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe("assembly.wizard.invalid-position");
    }
  });

  it("refuses rotation of an empty molecule", () => {
    const result = rotateCircular("", 0);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.empty-molecule");
  });
});

describe("assembly wizard region slicing", () => {
  it("slices a half-open range", () => {
    const result = sliceRegion(SRC, { kind: "range", start: 2, end: 6 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.residues).toBe(SRC.slice(2, 6));
  });

  it("refuses a range outside the document by name", () => {
    const result = sliceRegion(SRC, { kind: "range", start: 15, end: 30 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("assembly.wizard.region-outside-document");
      expect(result.message).toContain("30");
    }
  });

  it("refuses a caret span as a slice", () => {
    const result = sliceRegion(SRC, { kind: "caret", start: 4, end: 4 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.empty-region");
  });
});

describe("assembly wizard vector planning", () => {
  it("uses a whole circular vector directly", () => {
    const result = planVector(vector());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.part).toMatchObject({
      rowKey: "doc-vec",
      residues: SRC,
      topology: CIRCULAR,
      orientation: "+",
      origin: 0,
      length: SRC.length,
    });
  });

  // GX1/GX2: these three gestures used to publish a linear part from an
  // uncut circle by rotating its serialized origin. They are design moves,
  // not physical preparations, and now name the preparation requirement.
  it("refuses to linearise a circular vector by rotating at the insertion point", () => {
    const result = planVector(vector({ linearise: true, position: 3, orientation: "+" }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("assembly.wizard.preparation-needed");
      expect(result.message).toMatch(/prepare|PCR|restrict/u);
    }
  });

  it("refuses to publish a captured selection as a linear vector", () => {
    const result = planVector(
      vector({
        region: "selection",
        selection: { kind: "range", start: 2, end: 6 },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("assembly.wizard.preparation-needed");
      expect(result.message).toMatch(/prepare|PCR|restrict/u);
    }
  });

  it("refuses an insertion-point region opening on a circular vector", () => {
    const result = planVector(
      vector({ region: "insertion", selection: { kind: "caret", start: 3, end: 3 } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("assembly.wizard.preparation-needed");
      expect(result.message).toMatch(/prepare|PCR|restrict/u);
    }
  });

  it("reverses orientation through the science reverse complement", () => {
    const result = planVector(vector({ orientation: "-" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.part.residues).toBe(SRC_REVERSE_COMPLEMENT);
    expect(result.part.orientation).toBe("-");
  });

  it("refuses an empty vector by name", () => {
    const result = planVector(vector({ source: source("doc-empty", "") }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.empty-vector");
  });

  it("refuses a missing vector by name", () => {
    const result = planVector(vector({ source: null }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.empty-vector");
  });

  it("refuses a selection region with no captured selection", () => {
    const result = planVector(vector({ region: "selection" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.no-selection");
  });

  it("refuses an insertion point on a linear vector by name", () => {
    const result = planVector(
      vector({
        source: source("doc-lin", SRC, LINEAR),
        region: "insertion",
        selection: { kind: "caret", start: 2, end: 2 },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.caret-requires-circular");
  });

  it("refuses linearisation of a linear vector by name", () => {
    const result = planVector(
      vector({ source: source("doc-lin", SRC, LINEAR), linearise: true, position: 2 }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.rotate-requires-circular");
  });
});

/**
 * A 24 bp circular vector with one EcoRI site at index 4 (cut at 5) and one
 * SmaI site at index 10 (blunt cut at 13). The literals are hand-checked:
 *
 *   AAAAGAATTCCCCGGGTTTTAAAA
 *       ^EcoRI  ^SmaI
 */
const RESTRICTION_VECTOR = "AAAAGAATTCCCCGGGTTTTAAAA";
const ECO_RI_CUT = 5;
const SMA_I_CUT = 13;

function firstCut(key: string) {
  return vectorInsertionSites(RESTRICTION_VECTOR, "EcoRI", null).find((site) => site.key === key);
}

describe("assembly wizard Gibson vector linearisation", () => {
  it("lists the science cut sites with the guide's 1-based cut label", () => {
    const sites = vectorCutSites(RESTRICTION_VECTOR, ["EcoRI"]);
    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({
      enzyme: "EcoRI",
      siteStart: 4,
      cut: ECO_RI_CUT,
      label: "EcoRI (6)",
    });
    expect(vectorCutSites(RESTRICTION_VECTOR, ["NotI"])).toEqual([]);
  });

  it("lists one cut as a site of insertion and a pair as a removed region", () => {
    const single = vectorInsertionSites(RESTRICTION_VECTOR, "EcoRI", null);
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({
      key: `EcoRI:${String(ECO_RI_CUT)}`,
      label: "EcoRI (6)",
      enzyme: "EcoRI",
      secondEnzyme: null,
      cut: ECO_RI_CUT,
      endCut: null,
    });

    const pair = vectorInsertionSites(RESTRICTION_VECTOR, "EcoRI", "SmaI");
    expect(pair).toHaveLength(1);
    expect(pair[0]).toMatchObject({
      label: "EcoRI (6)–SmaI (14)",
      enzyme: "EcoRI",
      secondEnzyme: "SmaI",
      cut: ECO_RI_CUT,
      endCut: SMA_I_CUT,
    });
    expect(vectorInsertionSites(RESTRICTION_VECTOR, null, "SmaI")).toEqual([]);
  });

  it("matches a captured caret or range to the site and enzyme", () => {
    const caret = matchVectorSelection(source("vec", RESTRICTION_VECTOR, CIRCULAR), {
      kind: "caret",
      start: ECO_RI_CUT,
      end: ECO_RI_CUT,
    });
    expect(caret?.enzyme).toBe("EcoRI");
    expect(caret?.site.label).toBe("EcoRI (6)");

    const range = matchVectorSelection(source("vec", RESTRICTION_VECTOR, CIRCULAR), {
      kind: "range",
      start: 3,
      end: 12,
    });
    expect(range?.enzyme).toBe("EcoRI");
    expect(
      matchVectorSelection(source("vec", RESTRICTION_VECTOR, CIRCULAR), {
        kind: "caret",
        start: 20,
        end: 20,
      }),
    ).toBeNull();
  });

  it("defaults a caret to an insertion-point PCR, a range to replacement, direct for linear", () => {
    // A gesture is not a cut: a caret inserts at one base and a range replaces
    // exactly itself. Restriction becomes an explicit choice, and its site
    // match still runs when the user makes it.
    expect(
      gibsonVectorDefaults(source("vec", RESTRICTION_VECTOR, CIRCULAR), {
        kind: "caret",
        start: ECO_RI_CUT,
        end: ECO_RI_CUT,
      }),
    ).toEqual({ mode: "pcr", enzyme: "", cutKey: "" });
    expect(
      gibsonVectorDefaults(source("vec", RESTRICTION_VECTOR, CIRCULAR), {
        kind: "range",
        start: 2,
        end: 8,
      }),
    ).toEqual({ mode: "replace-region", enzyme: "", cutKey: "" });
    expect(gibsonVectorDefaults(source("lin", RESTRICTION_VECTOR, LINEAR), null).mode).toBe(
      "direct",
    );
    expect(gibsonVectorDefaults(source("none", "A".repeat(24), CIRCULAR), null).mode).toBe("pcr");
  });

  it("opens a circular vector at the chosen cut", () => {
    const site = firstCut(`EcoRI:${String(ECO_RI_CUT)}`);
    expect(site).toBeDefined();
    const result = planVector(
      vector({
        source: source("vec", RESTRICTION_VECTOR, CIRCULAR),
        linearization: "restriction",
        cutSite: {
          enzyme: "EcoRI",
          secondEnzyme: null,
          cut: ECO_RI_CUT,
          endCut: null,
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.part.residues).toBe(
      `${RESTRICTION_VECTOR.slice(ECO_RI_CUT)}${RESTRICTION_VECTOR.slice(0, ECO_RI_CUT)}`,
    );
    expect(result.part.topology).toBe(LINEAR);
    expect(result.part.origin).toBe(ECO_RI_CUT);
    expect(result.part.length).toBe(RESTRICTION_VECTOR.length);
  });

  it("removes the span between two cuts when a pair is chosen", () => {
    const result = planVector(
      vector({
        source: source("vec", RESTRICTION_VECTOR, CIRCULAR),
        linearization: "restriction",
        cutSite: {
          enzyme: "EcoRI",
          secondEnzyme: "SmaI",
          cut: ECO_RI_CUT,
          endCut: SMA_I_CUT,
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const removed = SMA_I_CUT - ECO_RI_CUT;
    expect(result.part.length).toBe(RESTRICTION_VECTOR.length - removed);
    expect(result.part.topology).toBe(LINEAR);
    expect(result.part.origin).toBe(SMA_I_CUT);
    // The labelled span between the cuts is the replaced one, so the kept
    // vector starts at the second cut and ends at the first.
    expect(result.part.residues).toBe(
      `${RESTRICTION_VECTOR.slice(SMA_I_CUT)}${RESTRICTION_VECTOR.slice(0, ECO_RI_CUT)}`,
    );
    expect(result.part.residues).not.toContain(RESTRICTION_VECTOR.slice(ECO_RI_CUT, SMA_I_CUT));
  });

  it("plans PCR as the whole molecule and direct only for a linear vector", () => {
    const pcr = planVector(vector({ linearization: "pcr" }));
    expect(pcr.ok).toBe(true);
    if (pcr.ok) {
      expect(pcr.part.residues).toBe(SRC);
      expect(pcr.part.topology).toBe(LINEAR);
      expect(pcr.part.origin).toBe(0);
    }
    const direct = planVector(vector({ linearization: "direct" }));
    expect(direct.ok).toBe(false);
    if (!direct.ok) expect(direct.code).toBe("assembly.wizard.direct-requires-linear");
    const directLinear = planVector(
      vector({
        source: source("lin", SRC, LINEAR),
        linearization: "direct",
      }),
    );
    expect(directLinear.ok).toBe(true);
    if (directLinear.ok) {
      expect(directLinear.part.residues).toBe(SRC);
      expect(directLinear.part.topology).toBe(LINEAR);
    }
  });

  it("moves the PCR junction to the chosen position in the original frame", () => {
    const chosen = planVector(vector({ linearization: "pcr", position: 3 }));
    expect(chosen.ok).toBe(true);
    if (chosen.ok) {
      expect(chosen.part.residues).toBe(SRC_ROTATED_3);
      expect(chosen.part.topology).toBe(LINEAR);
      expect(chosen.part.origin).toBe(3);
    }

    // The resolved cut is the fallback position when no caret was set.
    const fromCut = planVector(
      vector({
        linearization: "pcr",
        cutSite: { enzyme: "EcoRI", secondEnzyme: null, cut: ECO_RI_CUT, endCut: null },
      }),
    );
    expect(fromCut.ok).toBe(true);
    if (fromCut.ok) {
      expect(fromCut.part.origin).toBe(ECO_RI_CUT);
      expect(fromCut.part.residues).toBe(`${SRC.slice(ECO_RI_CUT)}${SRC.slice(0, ECO_RI_CUT)}`);
    }

    // No chosen position keeps position 0, the old whole-molecule plan.
    const noPosition = planVector(vector({ linearization: "pcr" }));
    expect(noPosition.ok).toBe(true);
    if (noPosition.ok) {
      expect(noPosition.part.residues).toBe(SRC);
      expect(noPosition.part.origin).toBe(0);
    }

    // A linear template has no circle to open, so whole-vector PCR refuses by
    // name rather than silently using the molecule.
    const linear = planVector(
      vector({
        source: source("lin", SRC, LINEAR),
        linearization: "pcr",
        position: 3,
      }),
    );
    expect(linear.ok).toBe(false);
    if (!linear.ok) expect(linear.code).toBe("assembly.vector.pcr-requires-circular");
  });

  it("refuses restriction mode with no cut site or on a linear vector", () => {
    const missing = planVector(vector({ linearization: "restriction", cutSite: null }));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("assembly.wizard.no-cut-site");

    const linear = planVector(
      vector({
        source: source("lin", SRC, LINEAR),
        linearization: "restriction",
        cutSite: { enzyme: "EcoRI", secondEnzyme: null, cut: 2, endCut: null },
      }),
    );
    expect(linear.ok).toBe(false);
    if (!linear.ok) expect(linear.code).toBe("assembly.wizard.restriction-requires-circular");
  });

  it("refuses a range replacement on a linear vector", () => {
    const outcome = planVector(
      vector({
        source: source("lin", SRC, LINEAR),
        selection: { kind: "range", start: 2, end: 8 },
        linearization: "replace-region",
      }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.replacement-requires-circular");
  });

  it("keeps the ambiguity refusal's own name instead of a generic no-cut-site", () => {
    const outcome = planVector(
      vector({
        source: source("two-sites", "GAATTCAAGAATTCAAAA", CIRCULAR),
        selection: { kind: "range", start: 0, end: 18 },
        linearization: "restriction",
        cutSite: null,
      }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.ambiguous-cut");
  });

  it("keeps the historical invalid-cut-site refusal outside the molecule", () => {
    const over = planVector(
      vector({
        linearization: "restriction",
        cutSite: { enzyme: "EcoRI", secondEnzyme: null, cut: SRC.length, endCut: null },
      }),
    );
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.code).toBe("assembly.wizard.invalid-cut-site");
      expect(over.message).toContain(`0 to ${String(SRC.length - 1)}`);
    }
    const second = planVector(
      vector({
        linearization: "restriction",
        cutSite: {
          enzyme: "EcoRI",
          secondEnzyme: "SmaI",
          cut: 2,
          endCut: SRC.length,
        },
      }),
    );
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.code).toBe("assembly.wizard.invalid-cut-site");
      expect(second.message).toContain("second cut");
    }
  });

  it("explains a replacement that keeps nothing instead of naming cut sites", () => {
    const outcome = planVector(
      vector({
        selection: { kind: "range", start: 0, end: SRC.length },
        linearization: "replace-region",
      }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.wizard.empty-replaced-region");
    expect(outcome.message).toContain("every base");
    expect(outcome.message).not.toContain("cut sites");
  });

  it("requires a designed amplicon for a template row", () => {
    const missing = planFragment(
      fragment({
        source: source("doc-a", SRC),
        pasted: null,
        sourceMode: "template",
      }),
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe("assembly.wizard.primers-required");
      expect(missing.message).toContain("Insert one");
    }
    const designed = planFragment(
      fragment({
        source: source("doc-a", SRC),
        pasted: null,
        sourceMode: "template",
        amplicon: {
          residues: "TTTTGGGGCCCCAAAA",
          length: 16,
          start: 2,
          end: 18,
          sourceLength: 16,
        },
      }),
    );
    expect(designed.ok).toBe(true);
    if (designed.ok) {
      expect(designed.part.residues).toBe("TTTTGGGGCCCCAAAA");
      expect(designed.part.origin).toBe(2);
      expect(designed.part.length).toBe(16);
    }
  });

  it("uses a designed amplicon on the row's strand without reversing it again", () => {
    // choosePrimers designs the pair from the already-oriented row draft, so
    // the amplicon it stores is the PCR product on that strand. Oracle: SRC
    // reversed once is SRC_REVERSE_COMPLEMENT; the plan must return SRC.
    const designed = planFragment(
      fragment({
        source: source("doc-a", SRC),
        pasted: null,
        orientation: "-",
        sourceMode: "template",
        amplicon: {
          residues: SRC,
          length: SRC.length,
          start: 0,
          end: SRC.length,
          sourceLength: SRC.length,
        },
      }),
    );
    expect(designed.ok).toBe(true);
    if (!designed.ok) return;
    expect(designed.part.residues).toBe(SRC);
    expect(designed.part.orientation).toBe("-");
    expect(designed.part.residues).not.toBe(SRC_REVERSE_COMPLEMENT);
  });

  it("attaches primer metadata without changing any residue", () => {
    const basis = planAssembly(vector(), [fragment()]);
    expect(basis.ok).toBe(true);
    if (!basis.ok) return;
    const pair = {
      forward: {
        name: "fragment_2_forward",
        sequence: "TTTTGGGGCCCCAAAA",
        bindingRegion: "GGGGCCCC",
        tail: "TTTT",
        overlapLength: 4,
        tmCelsius: 55,
        overlapTmCelsius: 50,
        gcPercent: 50,
      },
      reverse: {
        name: "fragment_2_reverse",
        sequence: "AAAACCCCGGGGTTTT",
        bindingRegion: "CCCCGGGG",
        tail: "AAAA",
        overlapLength: 4,
        tmCelsius: 55,
        overlapTmCelsius: 50,
        gcPercent: 50,
      },
    };
    const attached = attachPrimerDesigns(basis.plan, [
      {
        rowKey: "row-1",
        pair,
        amplicon: {
          residues: "TTTTGGGGCCCCAAAA",
          length: 16,
          start: 0,
          end: 20,
          sourceLength: 20,
        },
      },
    ]);
    expect(attached.fragments[0]?.residues).toBe(basis.plan.fragments[0]?.residues);
    expect(attached.fragments[0]?.primers).toBe(pair);
    expect(attached.fragments[0]?.amplicon?.length).toBe(16);
  });
});

describe("assembly wizard fragment planning", () => {
  it("slices a fragment region and keeps its row identity", () => {
    const result = planFragment(
      fragment({
        source: source("doc-a", SRC),
        pasted: null,
        region: "selection",
        selection: { kind: "range", start: 0, end: 5 },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.part).toMatchObject({
      rowKey: "row-1",
      name: "Insert one",
      residues: SRC.slice(0, 5),
      topology: LINEAR,
      origin: 0,
      length: 5,
    });
  });

  it("reverses a fragment through the science reverse complement", () => {
    const result = planFragment(fragment({ orientation: "-" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.part.residues).toBe(SRC_REVERSE_COMPLEMENT);
  });

  it("refuses a pasted sequence that is not IUPAC DNA", () => {
    const result = planFragment(fragment({ pasted: "ACGTZZZ" }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("assembly.paste.non-iupac");
      expect(result.message).toContain("Z");
    }
  });

  it("refuses an empty fragment by name", () => {
    const result = planFragment(fragment({ source: source("doc-empty", ""), pasted: null }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("assembly.wizard.empty-fragment");
      expect(result.message).toContain("Insert one");
    }
  });
});

describe("assembly wizard planning", () => {
  it("keeps the vector first and the fragment rows in order", () => {
    const result = planAssembly(vector({ source: source("doc-vec", SRC, CIRCULAR) }), [
      fragment({ rowKey: "row-1", name: "Insert one", pasted: SRC }),
      fragment({ rowKey: "row-2", name: "Insert two", pasted: "GGGTTTAAACCC" }),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.parts.map((part) => part.rowKey)).toEqual(["doc-vec", "row-1", "row-2"]);
    expect(vectorPart(result.plan).rowKey).toBe("doc-vec");
    expect(result.plan.fragments.map((part) => part.name)).toEqual(["Insert one", "Insert two"]);
  });

  it("maps the plan to the operation's ordered drafts", () => {
    const result = planAssembly(vector(), [fragment()]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(wizardDrafts(result.plan)).toEqual([
      {
        key: "doc-vec",
        name: "doc-vec name",
        residues: SRC,
        topology: CIRCULAR,
        preparation: "direct",
      },
      {
        key: "row-1",
        name: "Insert one",
        residues: SRC,
        topology: LINEAR,
        preparation: "direct",
      },
    ]);
  });

  it("refuses fewer than two parts by name", () => {
    const result = planAssembly(vector(), []);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("assembly.wizard.too-few-parts");
      expect(result.message).toContain("at least");
    }
  });

  it("returns the first failing row's named refusal", () => {
    const result = planAssembly(vector(), [
      fragment({ rowKey: "row-1", name: "Insert one" }),
      fragment({ rowKey: "row-2", name: "Insert two", pasted: "ACGT!" }),
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("assembly.paste.non-iupac");
      expect(result.message).toContain("!");
    }
  });

  it("propagates a vector refusal before any fragment is planned", () => {
    const result = planAssembly(vector({ source: null }), [fragment()]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.empty-vector");
  });
});

describe("assemblePlannedParts seam equivalence", () => {
  /**
   * The rotated whole-circle amplicon a junction at 3 produces for SRC, the
   * same fixture the vector PCR identity block plans with.
   */
  const PCR_AMPLICON = {
    residues: SRC_ROTATED_3,
    length: SRC_ROTATED_3.length,
    start: 0,
    end: SRC_ROTATED_3.length,
    sourceLength: SRC_ROTATED_3.length,
  };

  it("assembles the planned vector and rows to exactly planAssembly's plan", () => {
    const vectorRequest = vector({ linearization: "pcr", position: 3 });
    const requests = [fragment()];
    // The seam the run uses: plan the vector once, substitute its PCR product,
    // plan each row, then assemble the planned parts.
    const vectorPlan = planVector(vectorRequest);
    if (!vectorPlan.ok) throw new Error("the vector plan refused");
    const substituted = substituteVectorAmplicon(vectorPlan, PCR_AMPLICON);
    if (!substituted.ok) throw new Error("the vector substitution refused");
    const fragments: PlannedPart[] = [];
    for (const request of requests) {
      const part = planFragment(request);
      if (!part.ok) throw new Error("a fragment row refused");
      fragments.push(part.part);
    }
    const assembled = assemblePlannedParts({
      vector: substituted.part,
      fragments,
      ...(vectorPlan.facts === undefined ? {} : { vectorPreparation: vectorPlan.facts }),
    });
    // The whole-wizard planner must amount to exactly the same plan, so the run
    // seam and the Product UI can never describe different assemblies.
    const direct = planAssembly(vectorRequest, requests, PCR_AMPLICON);
    expect(assembled).toEqual(direct);
    if (assembled.ok && direct.ok) {
      expect(assembled.plan.vector?.residues).toBe(SRC_ROTATED_3);
      expect(direct.plan.parts).toHaveLength(2);
    }
  });
});

describe("assembly wizard restriction half-site derivation", () => {
  it("derives the top-strand occurrence and nick from the science site search", () => {
    const ecori = primerRegenerationTarget(RESTRICTION_VECTOR, "EcoRI", ECO_RI_CUT, "forward");
    expect(ecori.ok).toBe(true);
    if (ecori.ok) {
      expect(ecori.target).toEqual({
        primer: "forward",
        enzyme: "EcoRI",
        label: "EcoRI (6)",
        recognition: "GAATTC",
        cutOffset: 1,
      });
    }

    const smai = primerRegenerationTarget(RESTRICTION_VECTOR, "SmaI", SMA_I_CUT, "reverse");
    expect(smai.ok).toBe(true);
    if (smai.ok) {
      expect(smai.target).toMatchObject({
        primer: "reverse",
        label: "SmaI (14)",
        recognition: "CCCGGG",
        cutOffset: 3,
      });
    }
  });

  it("refuses a degenerate enzyme recognition by the science's code", () => {
    const result = primerRegenerationTarget("AAAACCAGGTTTT", "EcoRII", 5, "forward");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("science.overlapping-primer-design.degenerate-recognition");
      expect(result.message).toContain("CCWGG");
    }
  });

  it("refuses a cut outside the site by the science's code", () => {
    // MboI's cutFwd is 0, so the nick sits before the recognition sequence.
    const result = primerRegenerationTarget("AAAAGATCTTTT", "MboI", 4, "forward");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("science.overlapping-primer-design.cut-outside-site");
    }
  });

  it("refuses an enzyme the catalogue does not know", () => {
    const result = primerRegenerationTarget(RESTRICTION_VECTOR, "BsaI", 0, "forward");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.regeneration-unknown-enzyme");
  });

  it("refuses a cut the site search does not report", () => {
    const result = primerRegenerationTarget(RESTRICTION_VECTOR, "EcoRI", 4, "forward");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("assembly.wizard.regeneration-site-not-found");
  });
});

describe("assembly wizard original-frame coordinates", () => {
  it("maps a rotated span back through the plan's origin", () => {
    expect(originalSpanLabel(originalSpan(0, 20, 0, 5), 20)).toBe("1–5");
    expect(originalSpanLabel(originalSpan(3, 20, 0, 5), 20)).toBe("4–8");
  });

  it("splits a span that crosses the original origin", () => {
    expect(originalSpan(18, 20, 0, 5)).toEqual({ start: 18, end: 3, wraps: true });
    expect(originalSpanLabel(originalSpan(18, 20, 0, 5), 20)).toBe("19–20 + 1–3");
  });

  it("keeps a span that only ends at the origin contiguous", () => {
    expect(originalSpan(2, 20, 5, 18)).toEqual({ start: 7, end: 20, wraps: false });
    expect(originalSpanLabel(originalSpan(2, 20, 5, 18), 20)).toBe("8–20");
  });

  it("does not unwrap a span wholly past the origin", () => {
    expect(originalSpan(18, 20, 2, 4)).toEqual({ start: 0, end: 2, wraps: false });
    expect(originalSpanLabel(originalSpan(18, 20, 2, 4), 20)).toBe("1–2");
  });
});

describe("gibsonProductSpans", () => {
  const composition = [
    { name: "GIBSON_VEC", orientation: "+" as const },
    { name: "GIBSON_INS", orientation: "+" as const },
  ];
  const parts = [
    {
      name: "GIBSON_VEC",
      role: "vector" as const,
      documentId: "doc-vector",
      sourceLength: 200,
      keptLength: 200,
    },
    {
      name: "GIBSON_INS",
      role: "insert" as const,
      documentId: "doc-insert",
      sourceLength: 120,
      keptLength: 60,
    },
  ];
  const input = { composition, parts, productLength: 260 };

  it("writes the hand-derived vector and insert spans", () => {
    expect(gibsonProductSpans(input)).toEqual({
      ok: true,
      sources: [
        {
          name: "GIBSON_VEC",
          role: "vector",
          documentId: "doc-vector",
          length: 200,
          productSpan: { start: 0, end: 200 },
        },
        {
          name: "GIBSON_INS",
          role: "insert",
          documentId: "doc-insert",
          length: 120,
          productSpan: { start: 200, end: 260 },
        },
      ],
    });
  });

  it("tiles a three-part product in declared order", () => {
    const inserts = ["A", "B", "C"].map((name) => ({
      name,
      role: "insert" as const,
      documentId: `doc-${name}`,
      sourceLength: 120,
      keptLength: 60,
    }));
    const outcome = gibsonProductSpans({
      composition: [
        { name: "VEC", orientation: "+" },
        ...inserts.map((part) => ({
          name: part.name,
          orientation: "+" as const,
        })),
      ],
      parts: [
        {
          name: "VEC",
          role: "vector",
          documentId: "doc-vector",
          sourceLength: 200,
          keptLength: 200,
        },
        ...inserts,
      ],
      productLength: 380,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.sources.map((source) => source.productSpan)).toEqual([
      { start: 0, end: 200 },
      { start: 200, end: 260 },
      { start: 260, end: 320 },
      { start: 320, end: 380 },
    ]);
    expect(outcome.sources.map((source) => source.role)).toEqual([
      "vector",
      "insert",
      "insert",
      "insert",
    ]);
  });

  it("refuses a composition that is not the planned order", () => {
    expect(
      gibsonProductSpans({
        ...input,
        composition: [composition[1]!, composition[0]!],
      }),
    ).toMatchObject({ ok: false, code: "assembly.gibson.composition-order" });
    expect(gibsonProductSpans({ ...input, composition: [composition[0]!] })).toMatchObject({
      ok: false,
      code: "assembly.gibson.composition-order",
    });
    expect(
      gibsonProductSpans({
        ...input,
        composition: [composition[0]!, { name: "NOT_PLANNED", orientation: "+" }],
      }),
    ).toMatchObject({ ok: false, code: "assembly.gibson.composition-orientation" });
  });

  it("refuses a part placed on the reverse strand", () => {
    expect(
      gibsonProductSpans({
        ...input,
        composition: [composition[0]!, { name: "GIBSON_INS", orientation: "-" }],
      }),
    ).toMatchObject({ ok: false, code: "assembly.gibson.composition-orientation" });
  });

  it("refuses a kept length that does not tile the science's product", () => {
    // 200 + 59 !== 260: the science kept a different region than the plan.
    const shortParts = [parts[0]!, { ...parts[1]!, keptLength: 59 }];
    const outcome = gibsonProductSpans({ ...input, parts: shortParts });
    expect(outcome).toMatchObject({ ok: false, code: "assembly.gibson.provenance-unsupported" });
    if (outcome.ok) return;
    expect(outcome.message).toContain("sum to 259 bp");
    expect(outcome.message).toContain("260 bp");
    expect(
      gibsonProductSpans({
        ...input,
        parts: [parts[0]!, { ...parts[1]!, keptLength: null }],
      }),
    ).toMatchObject({ ok: false, code: "assembly.gibson.provenance-unsupported" });
  });

  it("allows two planned parts with the same name when their occurrences differ", () => {
    const distinct = gibsonProductSpans({
      composition: [
        composition[0]!,
        { name: "GIBSON_INS", orientation: "+" },
        { name: "GIBSON_INS", orientation: "+" },
      ],
      parts: [
        { ...parts[0]!, occurrenceId: "vector" },
        { ...parts[1]!, occurrenceId: "row-a" },
        { ...parts[1]!, occurrenceId: "row-b", documentId: "doc-other" },
      ],
      productLength: 320,
    });
    expect(distinct).toMatchObject({ ok: true });
    if (!distinct.ok) return;
    expect(distinct.sources.map((source) => source.role)).toEqual(["vector", "insert", "insert"]);
  });

  it("refuses two planned parts with the same occurrence identity", () => {
    expect(
      gibsonProductSpans({
        ...input,
        composition: [
          composition[0]!,
          { name: "GIBSON_INS", orientation: "+" },
          { name: "GIBSON_INS", orientation: "+" },
        ],
        parts: [
          { ...parts[0]!, occurrenceId: "vector" },
          { ...parts[1]!, occurrenceId: "row-same" },
          { ...parts[1]!, occurrenceId: "row-same", documentId: "doc-other" },
        ],
        productLength: 320,
      }),
    ).toMatchObject({ ok: false, code: "assembly.gibson.provenance-unsupported" });
  });
});

describe("assembly wizard vector PCR identity", () => {
  /**
   * The rotated whole-circle amplicon a junction at 3 produces for SRC. A
   * whole-circle amplification's source region is the whole template, so its
   * span is `0..length`; a span starting at the junction and running past the
   * molecule's end would not be a source coordinate.
   */
  const AMPLICON = {
    residues: SRC_ROTATED_3,
    length: SRC_ROTATED_3.length,
    start: 0,
    end: SRC_ROTATED_3.length,
    sourceLength: SRC_ROTATED_3.length,
  };

  function pcrVector(): VectorPlanRequest {
    return vector({
      source: source("doc-vec", SRC, CIRCULAR),
      linearization: "pcr",
      position: 3,
    });
  }

  it("uses the identical PCR product as the vector input", () => {
    const result = planAssembly(pcrVector(), [fragment()], AMPLICON);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const plannedVector = vectorPart(result.plan);
    expect(plannedVector.residues).toBe(SRC_ROTATED_3);
    expect(plannedVector.length).toBe(SRC.length);
    expect(plannedVector.amplicon).toBe(AMPLICON);
    expect(result.plan.parts[0]).toBe(plannedVector);
    expect(result.plan.vectorPreparation?.preparation.kind).toBe("pcr-whole");
    expect(result.plan.vectorPreparation?.requiresPcr).toBe(true);
    expect(plannedVector.source).toEqual({
      documentId: "doc-vec",
      span: { kind: "range", start: 0, end: SRC.length },
      preparation: "pcr-whole",
    });
    expect(wizardDrafts(result.plan)[0]).toMatchObject({
      key: "doc-vec",
      residues: SRC_ROTATED_3,
    });
  });

  it("refuses a same-length product that is not the planned vector", () => {
    const result = planAssembly(pcrVector(), [fragment()], {
      ...AMPLICON,
      residues: SRC,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("assembly.wizard.vector-pcr-identity");
    expect(result.message).toContain("20 bp");
    expect(result.message).toContain("must be identical");
  });

  it("plans a PCR preparation without the product, and the run gate refuses it", () => {
    // Planning must proceed so the insert pairs can be designed against the
    // planned arc before the vector pair exists; only the run may not.
    const result = planAssembly(pcrVector(), [fragment()]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const refusal = requireVectorAmplicon(result.plan);
    expect(refusal?.code).toBe("assembly.wizard.vector-pcr-identity");
    expect(refusal?.message).toContain("20 bp");
    expect(refusal?.message).toContain("must be identical");
  });

  it("ignores a product on a restriction plan", () => {
    const plan = planAssembly(
      vector({
        source: source("vec", RESTRICTION_VECTOR, CIRCULAR),
        linearization: "restriction",
        cutSite: { enzyme: "EcoRI", secondEnzyme: null, cut: ECO_RI_CUT, endCut: null },
      }),
      [fragment()],
      {
        residues: "T".repeat(RESTRICTION_VECTOR.length),
        length: RESTRICTION_VECTOR.length,
        start: 0,
        end: RESTRICTION_VECTOR.length,
        sourceLength: RESTRICTION_VECTOR.length,
      },
    );
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const plannedVector = vectorPart(plan.plan);
    expect(plannedVector.residues).toBe(
      `${RESTRICTION_VECTOR.slice(ECO_RI_CUT)}${RESTRICTION_VECTOR.slice(0, ECO_RI_CUT)}`,
    );
    expect(plannedVector.amplicon).toBeUndefined();
    expect(plan.plan.vectorPreparation?.preparation.kind).toBe("single-cut");
  });
});

describe("selectDeclaredProducts", () => {
  /** Vector then two rows, so a permutation is distinguishable by rowKey. */
  function threePartPlan() {
    const planned = planAssembly(vector({ source: source("doc-vec", SRC, CIRCULAR) }), [
      fragment({ rowKey: "row-1", name: "Insert one", pasted: SRC }),
      fragment({ rowKey: "row-2", name: "Insert two", pasted: "GGGTTTAAACCC" }),
    ]);
    if (!planned.ok) throw new Error(planned.message);
    return planned.plan;
  }

  const declared = [
    { part: 0, orientation: "+" as const },
    { part: 1, orientation: "+" as const },
    { part: 2, orientation: "+" as const },
  ];

  function product(
    residues: string,
    composition: readonly {
      readonly part: number;
      readonly orientation: Orientation;
    }[] = declared,
  ) {
    return { residues, length: residues.length, topology: "linear" as const, composition };
  }

  it("selects the product the declared rows can express", () => {
    const plan = threePartPlan();
    const candidate = { ...product("ACGTACGT"), junctions: [] };
    const outcome = selectDeclaredProducts(plan, [candidate]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    expect(outcome.products[0]).toBe(candidate);
    expect(outcome.products[0]?.junctions).toEqual([]);
  });

  it("refuses a permuted product using the declared row names, never internal row keys", () => {
    const outcome = selectDeclaredProducts(threePartPlan(), [
      product("ACGTACGT", [
        { part: 1, orientation: "+" },
        { part: 0, orientation: "+" },
        { part: 2, orientation: "+" },
      ]),
    ]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.wizard.candidate-not-declarable");
    expect(outcome.message).toContain("Insert one");
    expect(outcome.message).toContain("doc-vec name");
    expect(outcome.message).not.toContain("row-1");
    expect(outcome.message).not.toContain("row-2");
    expect(outcome.message).not.toContain("doc-vec →");
  });

  it("refuses a reverse placement by name without leaking internal row keys", () => {
    const outcome = selectDeclaredProducts(threePartPlan(), [
      product("ACGTACGT", [
        { part: 0, orientation: "+" },
        { part: 1, orientation: "-" },
        { part: 2, orientation: "+" },
      ]),
    ]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.wizard.candidate-not-declarable");
    expect(outcome.message).toContain("Insert one");
    expect(outcome.message).toContain("reverse");
    expect(outcome.message).not.toContain("row-1");
  });

  it("returns two declarable candidates in the science's order", () => {
    const plan = threePartPlan();
    const first = product("ACGTACGT");
    const second = product("TTTTGGGG");
    const outcome = selectDeclaredProducts(plan, [first, second]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toEqual([first, second]);
  });

  it("refuses a composition index the plan does not declare", () => {
    const outcome = selectDeclaredProducts(threePartPlan(), [
      product("ACGTACGT", [
        { part: 0, orientation: "+" },
        { part: 1, orientation: "+" },
        { part: 9, orientation: "+" },
      ]),
    ]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.wizard.candidate-not-declarable");
    expect(outcome.message).toContain("9");
  });
});
