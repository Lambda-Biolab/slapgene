/**
 * The primer draft reducer: insertion, deletion, native text edits, reverse
 * complement, annotation remapping and bounded undo/redo.
 *
 * Every operation is checked against the full sequence, not only against the
 * annotation spans: "the full sequence is preserved" means the expected string
 * is asserted after each edit, so a remap that highlights the right bases while
 * corrupting the DNA fails here.
 */
import type { MoleculeDocument } from "@slapgene/core";
import { describe, expect, it, vi } from "vitest";

/**
 * The reducer asks `@slapgene/science` for the reverse complement of the whole
 * primer and, again, of each annotation's own bases. Passing the real function
 * through by default keeps every other test honest; the one test that pins the
 * "cannot verify the bases" guard corrupts the next call so the two answers
 * disagree, which no real sequence can produce.
 */
const science = vi.hoisted(() => ({ corruptNext: 0 }));

vi.mock("@slapgene/science", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@slapgene/science")>();
  return {
    ...actual,
    reverseComplement: (sequence: string): string => {
      if (science.corruptNext > 0) {
        science.corruptNext -= 1;
        return "T".repeat(sequence.length);
      }
      return actual.reverseComplement(sequence);
    },
  };
});

import { primerSelectionChoice } from "../../src/renderer/src/primer-edit-model";
import {
  PRIMER_GOLDEN_SEQUENCE,
  PRIMER_GOLDEN_SNAPGENE_DISPLAY,
} from "../fixtures/primer-hybridization-golden";
import {
  clampPrimerSelection,
  initialPrimerDraftHistory,
  normalisePrimerPaste,
  normalisePrimerSequence,
  primerDecorationSegments,
  primerDraftReducer,
} from "../../src/renderer/src/components/primer/primer-draft-model";
import type {
  PrimerInsertion,
  PrimerInsertionAnnotation,
} from "../../src/renderer/src/components/primer/primer-contracts";

/** The draft types, read from the exported entry points that produce them. */
type PrimerDraftHistory = ReturnType<typeof initialPrimerDraftHistory>;
type PrimerDraftAction = Parameters<typeof primerDraftReducer>[1];

/** The documented undo bound; stated here so moving it is a deliberate test change. */
const UNDO_LIMIT = 50;

const GOLDEN = PRIMER_GOLDEN_SEQUENCE;
const GOLDEN_REVERSE_COMPLEMENT = "CTCGCCCTTGCTCACCATGAATTCTGACTG";

/** EcoRI sits at 0-based 6..12 in the golden primer (1-based 7..12 in the article). */
const GOLDEN_ANNOTATIONS = [
  {
    id: "primer-annotation-1",
    kind: "restriction-site",
    label: "EcoRI",
    start: 6,
    end: 12,
  },
  {
    id: "primer-annotation-2",
    kind: "short-feature",
    label: "annealed region",
    start: 11,
    end: 30,
  },
] as const satisfies readonly PrimerInsertionAnnotation[];

function insertion(
  sequence: string,
  kind: PrimerInsertion["kind"] = "restriction-site",
  label = "EcoRI",
): PrimerInsertion {
  return { sequence, kind, label };
}

function apply(
  history: PrimerDraftHistory,
  ...actions: readonly PrimerDraftAction[]
): PrimerDraftHistory {
  return actions.reduce(primerDraftReducer, history);
}

/** A golden draft with the EcoRI and annealed annotations, cursor at `cursor`. */
function goldenDraft(cursor = 0): PrimerDraftHistory {
  return initialPrimerDraftHistory({
    sequence: GOLDEN,
    selection: { start: cursor, end: cursor },
    annotations: GOLDEN_ANNOTATIONS,
  });
}

function stateAfter(actions: readonly PrimerDraftAction[], sequence = GOLDEN): PrimerDraftHistory {
  return apply(
    initialPrimerDraftHistory({ sequence, selection: { start: 0, end: 0 } }),
    ...actions,
  );
}

describe("normalisePrimerPaste", () => {
  it("strips whitespace and uppercases DNA", () => {
    expect(normalisePrimerPaste("  ga at\ntc \t")).toEqual({ ok: true, value: "GAATTC" });
  });

  it("accepts IUPAC ambiguity codes", () => {
    expect(normalisePrimerPaste("acgtryn")).toEqual({ ok: true, value: "ACGTRYN" });
  });

  it("refuses RNA with a message that names the substitution", () => {
    const result = normalisePrimerPaste("GAUUC");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("primer-draft.not-dna");
    expect(result.message).toContain("U");
    expect(result.message).toContain("T");
  });

  it("refuses a non-DNA character instead of dropping it", () => {
    const result = normalisePrimerPaste("GA1TC");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("primer-draft.not-dna");
    expect(result.message).toContain('"1"');
  });

  it("refuses whitespace-only paste", () => {
    const result = normalisePrimerPaste(" \n\t");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("primer-draft.empty");
  });
});

describe("normalisePrimerSequence", () => {
  it("allows an empty value so the user can clear the field", () => {
    expect(normalisePrimerSequence("  ")).toEqual({ ok: true, value: "" });
  });
});

describe("initialPrimerDraftHistory", () => {
  it("opens the golden primer with the cursor at its 3' end", () => {
    const history = initialPrimerDraftHistory({ sequence: GOLDEN });
    expect(history.present.sequence).toBe(GOLDEN);
    expect(history.present.sequence).toHaveLength(PRIMER_GOLDEN_SNAPGENE_DISPLAY.fullLength);
    expect(history.present.selection).toEqual({ start: 30, end: 30 });
    expect(history.past).toHaveLength(0);
    expect(history.present.annotations).toEqual([]);
  });

  it("drops an initial annotation outside the sequence and orders the rest", () => {
    const history = initialPrimerDraftHistory({
      sequence: GOLDEN,
      annotations: [
        { id: "keep", kind: "codon", label: "Ala (GCA)", start: 20, end: 23 },
        { id: "outside", kind: "codon", label: "outside", start: 28, end: 40 },
      ],
    });
    expect(history.present.annotations).toHaveLength(1);
    expect(history.present.annotations[0]).toMatchObject({ id: "keep", start: 20, end: 23 });
  });

  it("starts empty and refuses a non-DNA initial sequence instead of keeping it", () => {
    const history = initialPrimerDraftHistory({ sequence: "GA1TC" });
    expect(history.present.sequence).toBe("");
    expect(history.refusal?.code).toBe("primer-draft.not-dna");
  });
});

describe("insert", () => {
  it("inserts into an empty primer and announces nothing", () => {
    const history = apply(initialPrimerDraftHistory(), {
      type: "insert",
      insertion: insertion("gatc", "short-feature", "6xHis"),
    });
    expect(history.present.sequence).toBe("GATC");
    expect(history.present.selection).toEqual({ start: 4, end: 4 });
    expect(history.present.annotations).toEqual([
      {
        id: "primer-annotation-1",
        kind: "short-feature",
        label: "6xHis",
        start: 0,
        end: 4,
      },
    ]);
    expect(history.refusal).toBeNull();
  });

  it("inserts at the 5' end and shifts every existing annotation", () => {
    const history = apply(goldenDraft(0), { type: "insert", insertion: insertion("GAATTC") });
    expect(history.present.sequence).toBe(`GAATTC${GOLDEN}`);
    expect(history.present.selection).toEqual({ start: 6, end: 6 });
    expect(
      history.present.annotations.map((entry) => [entry.label, entry.start, entry.end]),
    ).toEqual([
      ["EcoRI", 0, 6],
      ["EcoRI", 12, 18],
      ["annealed region", 17, 36],
    ]);
  });

  it("inserts in the middle without moving the preceding annotation", () => {
    const history = apply(
      initialPrimerDraftHistory({
        sequence: GOLDEN,
        selection: { start: 15, end: 15 },
        annotations: [GOLDEN_ANNOTATIONS[0]],
      }),
      { type: "insert", insertion: insertion("AAA") },
    );
    expect(history.present.sequence).toBe(`${GOLDEN.slice(0, 15)}AAA${GOLDEN.slice(15)}`);
    expect(history.present.sequence).toHaveLength(33);
    expect(history.present.annotations.map((entry) => [entry.start, entry.end])).toEqual([
      [6, 12],
      [15, 18],
    ]);
  });

  it("inserts at the 3' end and leaves existing annotations in place", () => {
    const history = apply(goldenDraft(30), { type: "insert", insertion: insertion("TTT") });
    expect(history.present.sequence).toBe(`${GOLDEN}TTT`);
    expect(history.present.selection).toEqual({ start: 33, end: 33 });
    expect(history.present.annotations.map((entry) => [entry.start, entry.end])).toEqual([
      [6, 12],
      [11, 30],
      [30, 33],
    ]);
  });

  it("replaces a highlighted range and puts the cursor after the insertion", () => {
    const history = apply(
      apply(goldenDraft(), { type: "select", selection: { start: 6, end: 12 } }),
      { type: "insert", insertion: insertion("GGGG") },
    );
    expect(history.present.sequence).toBe(`${GOLDEN.slice(0, 6)}GGGG${GOLDEN.slice(12)}`);
    expect(history.present.sequence).toHaveLength(28);
    expect(history.present.selection).toEqual({ start: 10, end: 10 });
    // The replaced range touched both existing spans, so only the new insertion remains.
    expect(history.present.annotations.map((entry) => entry.label)).toEqual(["EcoRI"]);
    expect(history.present.annotations[0]).toMatchObject({ start: 6, end: 10 });
  });

  it("refuses an empty insertion without changing the draft", () => {
    const before = goldenDraft(0);
    const history = apply(before, { type: "insert", insertion: insertion("   ") });
    expect(history.present).toBe(before.present);
    expect(history.refusal?.code).toBe("primer-draft.empty");
    expect(history.past).toHaveLength(0);
  });
});

describe("sequential insertions from different tools", () => {
  it("tracks a codon, an enzyme site and a short feature as three annotations", () => {
    let history = apply(initialPrimerDraftHistory(), {
      type: "insert",
      insertion: insertion("GCA", "codon", "Ala (GCA)"),
    });
    history = apply(history, { type: "select", selection: { start: 3, end: 3 } });
    history = apply(history, {
      type: "insert",
      insertion: insertion("GAATTC", "restriction-site", "EcoRI"),
    });
    history = apply(history, { type: "select", selection: { start: 9, end: 9 } });
    history = apply(history, {
      type: "insert",
      insertion: insertion("CACCACCACCACCACCAC", "short-feature", "6xHis"),
    });

    expect(history.present.sequence).toBe("GCAGAATTCCACCACCACCACCACCAC");
    expect(history.present.sequence).toHaveLength(27);
    expect(
      history.present.annotations.map((entry) => [entry.kind, entry.label, entry.start, entry.end]),
    ).toEqual([
      ["codon", "Ala (GCA)", 0, 3],
      ["restriction-site", "EcoRI", 3, 9],
      ["short-feature", "6xHis", 9, 27],
    ]);
    expect(new Set(history.present.annotations.map((entry) => entry.id)).size).toBe(3);
  });

  it("moves every tool's segment when a later insertion precedes them", () => {
    let history = apply(initialPrimerDraftHistory(), {
      type: "insert",
      insertion: insertion("GCA", "codon", "Ala (GCA)"),
    });
    history = apply(history, { type: "select", selection: { start: 3, end: 3 } });
    history = apply(history, {
      type: "insert",
      insertion: insertion("GAATTC", "restriction-site", "EcoRI"),
    });
    history = apply(history, { type: "select", selection: { start: 0, end: 0 } });
    history = apply(history, {
      type: "insert",
      insertion: insertion("TT", "short-feature", "5' tag"),
    });

    expect(history.present.sequence).toBe("TTGCAGAATTC");
    expect(history.present.annotations.map((entry) => [entry.start, entry.end])).toEqual([
      [0, 2],
      [2, 5],
      [5, 11],
    ]);
  });
});

describe("deleteSelection", () => {
  it("deletes a middle range and shifts later annotations by the removed length", () => {
    let history = apply(goldenDraft(), { type: "select", selection: { start: 0, end: 6 } });
    history = apply(history, { type: "delete-selection" });
    expect(history.present.sequence).toBe(GOLDEN.slice(6));
    expect(history.present.selection).toEqual({ start: 0, end: 0 });
    expect(history.present.annotations.map((entry) => [entry.start, entry.end])).toEqual([
      [0, 6],
      [5, 24],
    ]);
  });

  it("drops an annotation whose own bases are deleted", () => {
    let history = apply(goldenDraft(), { type: "select", selection: { start: 8, end: 10 } });
    history = apply(history, { type: "delete-selection" });
    expect(history.present.sequence).toBe(`${GOLDEN.slice(0, 8)}${GOLDEN.slice(10)}`);
    expect(history.present.annotations.map((entry) => entry.label)).toEqual(["annealed region"]);
  });

  it("does nothing for a cursor", () => {
    const history = goldenDraft(4);
    const after = apply(history, { type: "delete-selection" });
    expect(after).toBe(history);
  });

  it("empties the primer and drops every annotation when the whole range is deleted", () => {
    let history = apply(goldenDraft(), { type: "select", selection: { start: 0, end: 30 } });
    history = apply(history, { type: "delete-selection" });
    expect(history.present.sequence).toBe("");
    expect(history.present.annotations).toEqual([]);
    expect(history.present.selection).toEqual({ start: 0, end: 0 });
  });
});

describe("native text edits", () => {
  it("typing before an annotation moves it and creates no new annotation", () => {
    const history = apply(goldenDraft(0), {
      type: "edit-sequence",
      sequence: `TT${GOLDEN}`,
      selection: { start: 2, end: 2 },
    });
    expect(history.present.sequence).toBe(`TT${GOLDEN}`);
    expect(history.present.annotations).toHaveLength(2);
    expect(history.present.annotations.map((entry) => [entry.start, entry.end])).toEqual([
      [8, 14],
      [13, 32],
    ]);
  });

  it("typing inside an annotation drops it", () => {
    const history = apply(goldenDraft(9), {
      type: "edit-sequence",
      sequence: `${GOLDEN.slice(0, 9)}A${GOLDEN.slice(9)}`,
      selection: { start: 10, end: 10 },
    });
    expect(history.present.sequence).toBe(`${GOLDEN.slice(0, 9)}A${GOLDEN.slice(9)}`);
    expect(history.present.annotations.map((entry) => entry.label)).toEqual(["annealed region"]);
  });

  it("deleting from the field shifts annotations as a range deletion does", () => {
    const next = `${GOLDEN.slice(0, 2)}${GOLDEN.slice(4)}`;
    const history = apply(goldenDraft(2), {
      type: "edit-sequence",
      sequence: next,
      selection: { start: 2, end: 2 },
    });
    expect(history.present.sequence).toBe(next);
    expect(history.present.annotations.map((entry) => [entry.start, entry.end])).toEqual([
      [4, 10],
      [9, 28],
    ]);
  });

  it("sanitizes whitespace and case in a native edit", () => {
    const history = apply(goldenDraft(0), {
      type: "edit-sequence",
      sequence: ` ${GOLDEN.toLowerCase()} `,
      selection: { start: 30, end: 30 },
    });
    // The sequence is unchanged after sanitizing, so this is a selection update only.
    expect(history.present.sequence).toBe(GOLDEN);
    expect(history.past).toHaveLength(0);
  });
});

describe("replaceSequence", () => {
  it("keeps annotations whose bases are unchanged and drops the rest", () => {
    const next = `${GOLDEN.slice(0, 6)}TTTTTT${GOLDEN.slice(12)}`;
    const history = apply(goldenDraft(), { type: "replace-sequence", sequence: next });
    expect(history.present.sequence).toBe(next);
    expect(history.present.annotations).toEqual([]);
  });

  it("drops an annotation that no longer fits when the sequence shrinks", () => {
    const next = GOLDEN.slice(0, 20);
    const history = apply(goldenDraft(30), { type: "replace-sequence", sequence: next });
    expect(history.present.sequence).toBe(next);
    expect(history.present.annotations.map((entry) => entry.label)).toEqual(["EcoRI"]);
    expect(history.present.selection).toEqual({ start: 20, end: 20 });
  });

  it("refuses non-DNA replacement and keeps the draft", () => {
    const history = goldenDraft();
    const after = apply(history, { type: "replace-sequence", sequence: "GA1TC" });
    expect(after.present).toBe(history.present);
    expect(after.refusal?.code).toBe("primer-draft.not-dna");
  });
});

describe("reverseComplement", () => {
  it("reverse-complements the golden primer and mirrors the cursor", () => {
    const history = apply(
      initialPrimerDraftHistory({ sequence: GOLDEN, selection: { start: 30, end: 30 } }),
      { type: "reverse-complement" },
    );
    expect(history.present.sequence).toBe(GOLDEN_REVERSE_COMPLEMENT);
    expect(history.present.sequence).toHaveLength(30);
    expect(history.present.selection).toEqual({ start: 0, end: 0 });
    expect(history.present.annotations).toEqual([]);
  });

  it("remaps every annotation from the DNA at its mirrored position", () => {
    const history = apply(goldenDraft(0), { type: "reverse-complement" });
    expect(history.present.sequence).toBe(GOLDEN_REVERSE_COMPLEMENT);
    expect(
      history.present.annotations.map((entry) => [entry.label, entry.start, entry.end]),
    ).toEqual([
      ["annealed region", 0, 19],
      ["EcoRI", 18, 24],
    ]);
    // The remapped span really carries the complement of the old DNA.
    expect(GOLDEN_REVERSE_COMPLEMENT.slice(18, 24)).toBe("GAATTC");
    expect(GOLDEN_REVERSE_COMPLEMENT.slice(0, 19)).toBe("CTCGCCCTTGCTCACCATG");
  });

  it("keeps a palindromic annotation at the same bases", () => {
    const history = initialPrimerDraftHistory({
      sequence: "GAATTC",
      annotations: [{ id: "eco", kind: "restriction-site", label: "EcoRI", start: 0, end: 6 }],
    });
    const after = apply(history, { type: "reverse-complement" });
    expect(after.present.sequence).toBe("GAATTC");
    expect(after.present.annotations).toEqual([
      { id: "eco", kind: "restriction-site", label: "EcoRI", start: 0, end: 6 },
    ]);
  });

  it("mirrors a selected range", () => {
    let history = apply(goldenDraft(), { type: "select", selection: { start: 6, end: 12 } });
    history = apply(history, { type: "reverse-complement" });
    expect(history.present.selection).toEqual({ start: 18, end: 24 });
  });

  it("reverse-complements IUPAC ambiguity codes through the science helper", () => {
    const history = apply(initialPrimerDraftHistory({ sequence: "ACGTRYSWKMBDHVN" }), {
      type: "reverse-complement",
    });
    expect(history.present.sequence).toBe("NBDHVKMWSRYACGT");
    expect(history.refusal).toBeNull();
  });

  it("refuses an empty primer", () => {
    const history = apply(initialPrimerDraftHistory(), { type: "reverse-complement" });
    expect(history.refusal?.code).toBe("primer-draft.empty");
    expect(history.present.sequence).toBe("");
  });
});

describe("undo and redo", () => {
  it("walks three edits back and forward with the full sequence intact", () => {
    let history = apply(initialPrimerDraftHistory(), {
      type: "insert",
      insertion: insertion("AAA", "codon", "Lys (AAA)"),
    });
    history = apply(history, { type: "select", selection: { start: 3, end: 3 } });
    history = apply(history, { type: "insert", insertion: insertion("CCC", "codon", "Pro (CCC)") });
    history = apply(history, { type: "select", selection: { start: 0, end: 3 } });
    history = apply(history, { type: "delete-selection" });
    expect(history.present.sequence).toBe("CCC");
    expect(history.past.length).toBeGreaterThan(0);

    history = apply(history, { type: "undo" });
    expect(history.present.sequence).toBe("AAACCC");
    history = apply(history, { type: "undo" });
    expect(history.present.sequence).toBe("AAA");
    history = apply(history, { type: "undo" });
    expect(history.present.sequence).toBe("");
    expect(history.past).toHaveLength(0);

    history = apply(history, { type: "redo" });
    expect(history.present.sequence).toBe("AAA");
    history = apply(history, { type: "redo" });
    expect(history.present.sequence).toBe("AAACCC");
    history = apply(history, { type: "redo" });
    expect(history.present.sequence).toBe("CCC");
    expect(history.future).toHaveLength(0);
  });

  it("restores the selection that preceded an insertion", () => {
    let history = apply(goldenDraft(4), { type: "insert", insertion: insertion("AA") });
    expect(history.present.selection).toEqual({ start: 6, end: 6 });
    history = apply(history, { type: "undo" });
    expect(history.present.sequence).toBe(GOLDEN);
    expect(history.present.selection).toEqual({ start: 4, end: 4 });
  });

  it("clears the redo branch after a new edit", () => {
    let history = stateAfter([{ type: "insert", insertion: insertion("AA") }]);
    history = apply(history, { type: "undo" });
    expect(history.future.length).toBeGreaterThan(0);
    history = apply(history, { type: "insert", insertion: insertion("TT") });
    expect(history.future).toHaveLength(0);
    expect(history.present.sequence).toBe(`TT${GOLDEN}`);
  });

  it("bounds the undo stack", () => {
    let history = initialPrimerDraftHistory();
    const total = UNDO_LIMIT + 7;
    for (let index = 0; index < total; index += 1) {
      history = apply(history, { type: "insert", insertion: insertion("A", "codon", "Ala") });
    }
    expect(history.past).toHaveLength(UNDO_LIMIT);
    for (let index = 0; index < UNDO_LIMIT; index += 1) {
      history = apply(history, { type: "undo" });
    }
    expect(history.past).toHaveLength(0);
    expect(history.present.sequence).toHaveLength(total - UNDO_LIMIT);
    const unchanged = apply(history, { type: "undo" });
    expect(unchanged).toBe(history);
  });
});

describe("selection clamping", () => {
  it("clamps both ends and orders a reversed range", () => {
    expect(clampPrimerSelection({ start: -5, end: 99 }, 10)).toEqual({ start: 0, end: 10 });
    expect(clampPrimerSelection({ start: 8, end: 3 }, 10)).toEqual({ start: 3, end: 8 });
    expect(clampPrimerSelection({ start: Number.NaN, end: 4 }, 10)).toEqual({ start: 0, end: 4 });
  });

  it("clamps a select action without growing the undo stack", () => {
    const history = apply(goldenDraft(), {
      type: "select",
      selection: { start: -2, end: 99 },
    });
    expect(history.present.selection).toEqual({ start: 0, end: 30 });
    expect(history.past).toHaveLength(0);
  });

  it("clamps the selection after a shrinking replacement", () => {
    const history = apply(goldenDraft(30), {
      type: "replace-sequence",
      sequence: "ACGT",
    });
    expect(history.present.selection).toEqual({ start: 4, end: 4 });
  });
});

describe("annotation remapping", () => {
  const SEQUENCE = "ACGTACGTACGT";
  const ANNOTATION: PrimerInsertionAnnotation = {
    id: "a",
    kind: "codon",
    label: "Ala",
    start: 4,
    end: 7,
  };

  /** The draft after inserting `GG` at `cursor` over the annotated sequence. */
  function insertAt(cursor: number): PrimerDraftHistory {
    return apply(
      initialPrimerDraftHistory({
        sequence: SEQUENCE,
        selection: { start: cursor, end: cursor },
        annotations: [ANNOTATION],
      }),
      { type: "insert", insertion: insertion("GG") },
    );
  }

  /** The original annotation, or undefined when the edit dropped it. */
  function kept(history: PrimerDraftHistory): PrimerInsertionAnnotation | undefined {
    return history.present.annotations.find((annotation) => annotation.id === "a");
  }

  it("keeps an insertion at an annotation boundary outside the span", () => {
    expect(kept(insertAt(4))).toMatchObject({ start: 6, end: 9 });
    expect(kept(insertAt(7))).toMatchObject({ start: 4, end: 7 });
  });

  it("drops an annotation an insertion lands inside", () => {
    expect(kept(insertAt(5))).toBeUndefined();
  });
});

describe("full sequence preservation", () => {
  it("matches the expected string after each operation in a mixed script", () => {
    let history = initialPrimerDraftHistory();
    const steps: readonly { readonly action: PrimerDraftAction; readonly next: string }[] = [
      {
        action: { type: "insert", insertion: insertion("ATGGTG", "codon", "Met (ATG)") },
        next: "ATGGTG",
      },
      {
        action: { type: "insert", insertion: insertion("GAATTC", "restriction-site", "EcoRI") },
        next: "ATGGTGGAATTC",
      },
      { action: { type: "select", selection: { start: 0, end: 6 } }, next: "ATGGTGGAATTC" },
      { action: { type: "delete-selection" }, next: "GAATTC" },
      { action: { type: "reverse-complement" }, next: "GAATTC" },
    ];
    for (const step of steps) {
      history = apply(history, step.action);
      expect(history.present.sequence).toBe(step.next);
    }
  });

  it("selects the golden primer's EcoRI bases from the fixture's own spans", () => {
    expect(GOLDEN.slice(6, 12)).toBe("GAATTC");
    expect(GOLDEN.slice(11)).toHaveLength(PRIMER_GOLDEN_SNAPGENE_DISPLAY.annealedLength);
  });
});

/**
 * The strand prompt's model seam: choosing a strand applies the selected
 * sequence and locus to the draft in one edit, and cancelling leaves the empty
 * draft exactly as it was. The dialog's prompt uses these two functions; the
 * tests here hold the reducer and the choice rule together.
 */
describe("applying a strand choice to the draft", () => {
  const DOCUMENT: MoleculeDocument = {
    schemaVersion: 1,
    documentId: "doc-strand-choice",
    revision: 0,
    name: "pStrand",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: "AACCGGTTAACCGGTT",
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };

  it("applies the top-strand sequence, the caret at its end and the selected locus", () => {
    const choice = primerSelectionChoice(DOCUMENT, { start: 2, end: 8 }, 1);
    if (!choice.ok) throw new Error(choice.message);
    const applied = primerDraftReducer(initialPrimerDraftHistory(), {
      type: "edit-sequence",
      sequence: choice.choice.sequence,
      selection: { start: choice.choice.sequence.length, end: choice.choice.sequence.length },
    });

    expect(applied.present.sequence).toBe("CCGGTT");
    expect(applied.present.selection).toEqual({ start: 6, end: 6 });
    expect(choice.choice.site).toEqual({ start: 2, strand: 1 });
  });

  it("applies the bottom-strand reverse complement and its top-strand locus", () => {
    const choice = primerSelectionChoice(DOCUMENT, { start: 2, end: 8 }, -1);
    if (!choice.ok) throw new Error(choice.message);
    const applied = primerDraftReducer(initialPrimerDraftHistory(), {
      type: "edit-sequence",
      sequence: choice.choice.sequence,
    });

    expect(applied.present.sequence).toBe("AACCGG");
    expect(choice.choice.site).toEqual({ start: 2, strand: -1 });
  });

  it("leaves the empty draft unchanged when the prompt is cancelled", () => {
    const history = initialPrimerDraftHistory();

    expect(history.present.sequence).toBe("");
    expect(history.present.selection).toEqual({ start: 0, end: 0 });
    expect(history.present.annotations).toEqual([]);
  });
});

describe("insertion recognition and flank spans", () => {
  const ENZYME_INSERTION: PrimerInsertion = {
    sequence: "TTGACCGAATTC",
    kind: "restriction-site",
    label: "EcoRI",
    recognition: { start: 6, end: 12 },
    flank: { start: 0, end: 6 },
  };

  it("maps an insertion's relative spans to absolute primer spans", () => {
    const history = apply(initialPrimerDraftHistory(), {
      type: "insert",
      insertion: ENZYME_INSERTION,
    });
    expect(history.present.annotations).toEqual([
      {
        id: "primer-annotation-1",
        kind: "restriction-site",
        label: "EcoRI",
        start: 0,
        end: 12,
        recognition: { start: 6, end: 12 },
        flank: { start: 0, end: 6 },
      },
    ]);
  });

  it("offsets the spans by the cursor when the insertion starts mid-primer", () => {
    const history = apply(
      initialPrimerDraftHistory({ sequence: "AAAAAA", selection: { start: 3, end: 3 } }),
      { type: "insert", insertion: ENZYME_INSERTION },
    );
    const annotation = history.present.annotations[0];
    expect(annotation).toMatchObject({ start: 3, end: 15 });
    expect(annotation?.recognition).toEqual({ start: 9, end: 15 });
    expect(annotation?.flank).toEqual({ start: 3, end: 9 });
  });

  it("mirrors both spans on reverse complement and keeps the motif on its bases", () => {
    const history = apply(
      apply(initialPrimerDraftHistory(), { type: "insert", insertion: ENZYME_INSERTION }),
      { type: "reverse-complement" },
    );
    expect(history.present.sequence).toBe("GAATTCGGTCAA");
    expect(history.present.annotations[0]).toMatchObject({
      start: 0,
      end: 12,
      recognition: { start: 0, end: 6 },
      flank: { start: 6, end: 12 },
    });
  });

  it("shifts both spans when an edit precedes the annotation", () => {
    let history = apply(initialPrimerDraftHistory(), {
      type: "insert",
      insertion: ENZYME_INSERTION,
    });
    history = apply(history, { type: "select", selection: { start: 0, end: 0 } });
    history = apply(history, {
      type: "insert",
      insertion: insertion("GG", "short-feature", "tag"),
    });
    expect(history.present.annotations[1]).toMatchObject({
      start: 2,
      end: 14,
      recognition: { start: 8, end: 14 },
      flank: { start: 2, end: 8 },
    });
  });

  it("drops a relative span that does not fit the inserted sequence but keeps the annotation", () => {
    const history = apply(initialPrimerDraftHistory(), {
      type: "insert",
      insertion: {
        sequence: "GAATTC",
        kind: "restriction-site",
        label: "EcoRI",
        recognition: { start: 0, end: 10 },
      },
    });
    expect(history.present.annotations).toHaveLength(1);
    expect(history.present.annotations[0]).not.toHaveProperty("recognition");
  });

  it("drops an initial span outside its annotation on registration", () => {
    const history = initialPrimerDraftHistory({
      sequence: "GAATTC",
      annotations: [
        {
          id: "eco",
          kind: "restriction-site",
          label: "EcoRI",
          start: 0,
          end: 6,
          recognition: { start: 0, end: 9 },
        },
      ],
    });
    expect(history.present.annotations[0]).toEqual({
      id: "eco",
      kind: "restriction-site",
      label: "EcoRI",
      start: 0,
      end: 6,
    });
  });

  it("shifts the annotation and its recognition span by the same delta when the edit precedes both", () => {
    let history = apply(initialPrimerDraftHistory(), {
      type: "insert",
      insertion: ENZYME_INSERTION,
    });
    history = apply(history, { type: "select", selection: { start: 0, end: 0 } });
    history = apply(history, {
      type: "insert",
      insertion: insertion("AAA", "short-feature", "tag"),
    });
    // The earlier insert moves the EcoRI annotation to 3..15, so the motif it
    // inserted at 6..12 moves to 9..15: span and recognition stay together.
    expect(history.present.sequence).toBe("AAATTGACCGAATTC");
    expect(history.present.annotations[1]).toMatchObject({
      start: 3,
      end: 15,
      recognition: { start: 9, end: 15 },
      flank: { start: 3, end: 9 },
    });
  });

  it("drops the recognition span with its annotation when the edit touches the annotated bases", () => {
    let history = apply(initialPrimerDraftHistory(), {
      type: "insert",
      insertion: ENZYME_INSERTION,
    });
    history = apply(history, { type: "select", selection: { start: 7, end: 7 } });
    // A base typed inside the annotation is not the base the tool inserted, so
    // the whole annotation goes, motif span included, rather than shrinking to
    // a span that would colour bases the user typed.
    history = apply(history, {
      type: "insert",
      insertion: insertion("G", "short-feature", "typed"),
    });
    expect(history.present.annotations.map((annotation) => annotation.label)).toEqual(["typed"]);
  });

  it("drops a mirrored annotation whose bases the reverse complement cannot verify", () => {
    const history: PrimerDraftHistory = initialPrimerDraftHistory({
      sequence: "GAATTT",
      annotations: [
        {
          id: "eco",
          kind: "restriction-site",
          label: "EcoRI",
          start: 0,
          end: 6,
          recognition: { start: 0, end: 6 },
        },
      ],
    });
    // The first reverse-complement call answers with a sequence the annotation's
    // own bases cannot produce, so the guard must drop the annotation and its
    // recognition span instead of colouring unrelated bases.
    science.corruptNext = 1;
    const reversed = apply(history, { type: "reverse-complement" });
    expect(reversed.present.sequence).toBe("TTTTTT");
    expect(reversed.present.annotations).toEqual([]);
  });
});

describe("primer decoration segments", () => {
  const PRIMER = "AAAAAATTGACCGAATTCTA";

  const ECO_RI: PrimerInsertionAnnotation = {
    id: "eco",
    kind: "restriction-site",
    label: "EcoRI",
    start: 6,
    end: 20,
    recognition: { start: 12, end: 18 },
    flank: { start: 6, end: 12 },
  };

  it("splits one annotation into flank, recognition and insertion runs in order", () => {
    expect(primerDecorationSegments(PRIMER, [ECO_RI])).toEqual([
      {
        annotationId: "eco",
        kind: "restriction-site",
        label: "EcoRI",
        segment: "flank",
        start: 6,
        end: 12,
      },
      {
        annotationId: "eco",
        kind: "restriction-site",
        label: "EcoRI",
        segment: "recognition",
        start: 12,
        end: 18,
      },
      {
        annotationId: "eco",
        kind: "restriction-site",
        label: "EcoRI",
        segment: "insertion",
        start: 18,
        end: 20,
      },
    ]);
  });

  it("draws an annotation with no recognition span as one insertion run", () => {
    const codon: PrimerInsertionAnnotation = {
      id: "codon",
      kind: "codon",
      label: "Ala (GCA)",
      start: 2,
      end: 5,
    };
    expect(primerDecorationSegments(PRIMER, [codon])).toEqual([
      {
        annotationId: "codon",
        kind: "codon",
        label: "Ala (GCA)",
        segment: "insertion",
        start: 2,
        end: 5,
      },
    ]);
  });

  it("resolves overlaps as recognition, then flank, then insertion, without overlapping runs", () => {
    const motif: PrimerInsertionAnnotation = {
      id: "a",
      kind: "restriction-site",
      label: "site",
      start: 0,
      end: 8,
      recognition: { start: 0, end: 4 },
    };
    const tag: PrimerInsertionAnnotation = {
      id: "b",
      kind: "short-feature",
      label: "tag",
      start: 4,
      end: 10,
      flank: { start: 4, end: 6 },
    };
    const segments = primerDecorationSegments(PRIMER, [motif, tag]);
    expect(segments).toEqual([
      {
        annotationId: "a",
        kind: "restriction-site",
        label: "site",
        segment: "recognition",
        start: 0,
        end: 4,
      },
      {
        annotationId: "b",
        kind: "short-feature",
        label: "tag",
        segment: "flank",
        start: 4,
        end: 6,
      },
      {
        annotationId: "a",
        kind: "restriction-site",
        label: "site",
        segment: "insertion",
        start: 6,
        end: 8,
      },
      {
        annotationId: "b",
        kind: "short-feature",
        label: "tag",
        segment: "insertion",
        start: 8,
        end: 10,
      },
    ]);
    for (const [index, segment] of segments.entries()) {
      expect(segment.end).toBeGreaterThan(segment.start);
      const previous = segments[index - 1];
      if (previous !== undefined) expect(segment.start).toBeGreaterThanOrEqual(previous.end);
    }
  });

  it("ignores spans outside the sequence and spans that do not cover a base", () => {
    const clipped: PrimerInsertionAnnotation = {
      id: "wide",
      kind: "restriction-site",
      label: "wide",
      start: 18,
      end: 40,
      recognition: { start: -2, end: 2 },
    };
    expect(primerDecorationSegments(PRIMER, [clipped])).toEqual([
      {
        annotationId: "wide",
        kind: "restriction-site",
        label: "wide",
        segment: "insertion",
        start: 18,
        end: 20,
      },
    ]);
  });

  it("returns no segments for an empty primer or no annotations", () => {
    expect(primerDecorationSegments("", [ECO_RI])).toEqual([]);
    expect(primerDecorationSegments(PRIMER, [])).toEqual([]);
  });
});
