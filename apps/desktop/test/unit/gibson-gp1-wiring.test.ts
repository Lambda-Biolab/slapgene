import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AssemblyFragmentDraft,
  AssemblyPrimerPairView,
} from "../../src/renderer/src/assembly-model";
import type { FragmentRow } from "../../src/renderer/src/components/assembly/assembly-helpers";
import type { WizardSourceDocument } from "../../src/renderer/src/assembly-wizard-model";

/**
 * GP1 action wiring: the primer dialog's requested annealing Tm must reach the
 * source-template replanning.
 *
 * The science already resolves `targetTmCelsius ?? 60`; the defect was that the
 * row was replanned without the dialog's value, so an explicit 56 °C silently
 * became 60 °C. This test pins the request the action builds. The science's own
 * response to 56/64 °C is proved separately in the science unit tests.
 */

const { planInsertPcrForRow } = vi.hoisted(() => ({ planInsertPcrForRow: vi.fn() }));

vi.mock("../../src/renderer/src/assembly-pcr-planning", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/renderer/src/assembly-pcr-planning")>();
  return { ...actual, planInsertPcrForRow };
});

const { designTemplateRow } = await import(
  "../../src/renderer/src/components/assembly/assembly-wizard-actions"
);

const RESIDUES =
  "ACGTTGCAAGCTCAGGTACCTGACTGATCGTAGCTAGGCTAACCGGTTACGATCGTAGCTAGCATCGATCGGATCCGATCGATCGTAGCTAGCTAGCTAGCATCGATCGATCGTAGCTAGCTAGCATCGATCGTAGCTAGCTA";

const SOURCE: WizardSourceDocument = {
  documentId: "doc-insert",
  name: "Insert source",
  residues: RESIDUES,
  topology: "linear",
};

const ROW: FragmentRow = {
  rowKey: "row-1",
  kind: "document",
  documentId: "doc-insert",
  name: "Insert",
  pastedResidues: "",
  region: "selection",
  selection: { kind: "range", start: 10, end: 110 },
  orientation: "+",
  sourceMode: "template",
  design: null,
};

const DRAFT: AssemblyFragmentDraft = {
  key: "row-1",
  name: "Insert",
  residues: RESIDUES,
  topology: "linear",
};

function primerView(tail: string, name: string): AssemblyPrimerPairView["forward"] {
  return {
    name,
    sequence: `${tail}ACGTACGTACGT`,
    bindingRegion: "ACGTACGTACGT",
    tail,
    siteExtension: "",
    overlapLength: tail.length,
    tmCelsius: 58,
    overlapTmCelsius: 52,
    gcPercent: 50,
    bindingStart: 10,
    bindingEnd: 22,
  };
}

const PAIR: AssemblyPrimerPairView = {
  forward: primerView("GGTACCTGACTGATCGTAGC", "row-1_forward"),
  reverse: primerView("TCGATCGGATCCGATCGATC", "row-1_reverse"),
};

describe("designTemplateRow", () => {
  beforeEach(async () => {
    const actual = await vi.importActual<
      typeof import("../../src/renderer/src/assembly-pcr-planning")
    >("../../src/renderer/src/assembly-pcr-planning");
    planInsertPcrForRow.mockReset();
    planInsertPcrForRow.mockImplementation(actual.planInsertPcrForRow);
  });

  it("forwards an explicit annealing target to the source-template planner", () => {
    const outcome = designTemplateRow({
      row: ROW,
      index: 0,
      draft: DRAFT,
      pair: PAIR,
      source: SOURCE,
      region: { kind: "range", start: 10, end: 110 },
      circularAssembly: true,
      targetTmCelsius: 56,
    });

    expect(planInsertPcrForRow).toHaveBeenCalledTimes(1);
    expect(planInsertPcrForRow.mock.calls[0]?.[0]).toMatchObject({ targetTmCelsius: 56 });
    expect(outcome.ok).toBe(true);
  });

  it("reaches the science with the requested target, not the default", () => {
    designTemplateRow({
      row: ROW,
      index: 0,
      draft: DRAFT,
      pair: PAIR,
      source: SOURCE,
      region: { kind: "range", start: 10, end: 110 },
      circularAssembly: true,
      targetTmCelsius: 64,
    });

    expect(planInsertPcrForRow.mock.calls[0]?.[0]).toMatchObject({ targetTmCelsius: 64 });
  });

  it("keeps the overlap design's binding-region GC on the replanned row primer", () => {
    const outcome = designTemplateRow({
      row: ROW,
      index: 0,
      draft: DRAFT,
      pair: PAIR,
      source: SOURCE,
      region: { kind: "range", start: 10, end: 110 },
      circularAssembly: true,
      targetTmCelsius: 56,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.design.pair.forward.gcPercent).toBe(PAIR.forward.gcPercent);
    expect(outcome.design.pair.reverse.gcPercent).toBe(PAIR.reverse.gcPercent);
    const fullOligoGc =
      ((outcome.design.pair.forward.sequence.match(/[GC]/gu)?.length ?? 0) /
        outcome.design.pair.forward.sequence.length) *
      100;
    expect(outcome.design.pair.forward.gcPercent).not.toBeCloseTo(fullOligoGc, 1);
  });
});
