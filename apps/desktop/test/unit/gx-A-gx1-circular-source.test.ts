/**
 * GX1 — an intact circular donor never becomes a linear prepared part.
 *
 * Independent fixture: a 24 bp circular donor written once in its file
 * serialization. Rotating the string must not change preparation eligibility:
 * the rotation is an index operation on the same molecule, not a cut. Expected
 * lengths are derived by hand from the 24 bp source (no planner is involved).
 */
import { describe, expect, it } from "vitest";

import type { FragmentRow } from "../../src/renderer/src/components/assembly/assembly-helpers";
import { circularTerminalRefusal } from "../../src/renderer/src/components/assembly/assembly-refusals";
import {
  planFragment,
  planVector,
  rotateCircular,
  type WizardSourceDocument,
} from "../../src/renderer/src/assembly-wizard-model";
import { resolveVectorPreparation } from "../../src/renderer/src/vector-preparation";

const DONOR = "ACGTTGCAACGTACGTTGCAACGT"; // 24 bp, hand counted: ACGT x6
const CIRCULAR: WizardSourceDocument = {
  documentId: "doc-circular-donor",
  name: "intact circular donor",
  residues: DONOR,
  topology: "circular",
};
const LINEAR: WizardSourceDocument = { ...CIRCULAR, documentId: "doc-linear", topology: "linear" };

function rotate(source: string, cut: number): string {
  if (cut === 0) return source;
  return `${source.slice(cut)}${source.slice(0, cut)}`;
}

function directRow(): FragmentRow {
  return {
    rowKey: "row-donor",
    kind: "document",
    documentId: CIRCULAR.documentId,
    name: "donor",
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "direct",
    design: null,
  };
}

function planned(part: ReturnType<typeof planFragment>) {
  if (!part.ok) throw new Error(`${part.code}: ${part.message}`);
  return [{ plan: { part: part.part } }];
}

describe("GX1 circular donor preparation", () => {
  it("refuses direct preparation of the uncut circle at every serialized origin and both closing intents", () => {
    for (let cut = 0; cut < DONOR.length; cut += 1) {
      const rotated: WizardSourceDocument = { ...CIRCULAR, residues: rotate(DONOR, cut) };
      const resolved = resolveVectorPreparation({
        source: rotated,
        selection: null,
        declared: "direct",
        cuts: null,
        position: null,
      });
      expect(resolved.ok, `rotation ${String(cut)}`).toBe(false);
      if (!resolved.ok) expect(resolved.code).toBe("assembly.vector.direct-requires-linear");

      const plan = planVector({
        source: rotated,
        region: "whole",
        selection: null,
        position: null,
        linearise: false,
        orientation: "+",
        linearization: "direct",
      });
      expect(plan.ok, `rotation ${String(cut)}`).toBe(false);
    }
    // The pure rotation helper preserves residues and length (24 bp), so a view
    // transform cannot manufacture ends.
    const spun = rotateCircular(DONOR, 7);
    expect(spun.ok).toBe(true);
    if (spun.ok) expect(spun.residues).toHaveLength(DONOR.length);
  });

  it("refuses a circular direct row under both closing intents", () => {
    const whole = planFragment({
      rowKey: "row-donor",
      name: "donor",
      source: CIRCULAR,
      pasted: null,
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "direct",
      amplicon: null,
    });
    expect(whole.ok).toBe(true);
    for (const circularOnly of [false, true]) {
      const refusal = circularTerminalRefusal({
        rows: [directRow()],
        planned: planned(whole),
        circularOnly,
      });
      expect(refusal, `circularOnly=${String(circularOnly)}`).not.toBeNull();
      expect(refusal?.code).toBe("assembly.wizard.circular-terminal-row");
    }
  });

  it("refuses a selected interval on a circular donor until a real preparation is declared", () => {
    const interval = planFragment({
      rowKey: "row-donor",
      name: "donor",
      source: CIRCULAR,
      pasted: null,
      region: "selection",
      selection: { kind: "range", start: 2, end: 10 },
      orientation: "+",
      sourceMode: "direct",
      amplicon: null,
    });
    expect(interval.ok).toBe(true);
    if (!interval.ok) return;
    // Hand derived: the interval is bases 2..9 of the 24 bp donor, 8 bp, and
    // carries no physical ends just because a gesture selected it.
    expect(interval.part.residues).toBe(DONOR.slice(2, 10));
    expect(interval.part.residues).toHaveLength(8);
    expect(interval.part.sourceTopology).toBe("circular");
    expect(interval.part.physicalEnds).toBe("design-region");
    for (const circularOnly of [false, true]) {
      expect(
        circularTerminalRefusal({
          rows: [
            {
              ...directRow(),
              region: "selection",
              selection: { kind: "range", start: 2, end: 10 },
            },
          ],
          planned: planned(interval),
          circularOnly,
        })?.code,
        `circularOnly=${String(circularOnly)}`,
      ).toBe("assembly.wizard.circular-terminal-row");
    }
  });

  it("keeps an already linear source, a PCR insert and a PCR-prepared circle eligible", () => {
    const linear = planFragment({
      rowKey: "row-linear",
      name: "linear donor",
      source: LINEAR,
      pasted: null,
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "direct",
      amplicon: null,
    });
    expect(linear.ok).toBe(true);
    expect(
      circularTerminalRefusal({
        rows: [directRow()],
        planned: planned(linear),
        circularOnly: false,
      }),
    ).toBeNull();

    const prepared = planVector({
      source: CIRCULAR,
      region: "whole",
      selection: { kind: "range", start: 2, end: 10 },
      position: null,
      linearise: false,
      orientation: "+",
      linearization: "replace-region",
    });
    expect(prepared.ok).toBe(true);
    if (prepared.ok) {
      expect(prepared.part.physicalEnds).toBe("pcr");
      expect(prepared.part.topology).toBe("linear");
    }
  });
});
