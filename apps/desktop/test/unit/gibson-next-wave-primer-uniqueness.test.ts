/**
 * GP2 — exhaust valid primer candidates before a uniqueness refusal.
 *
 * Independent derivation
 * ----------------------
 * The fixture template is 600 bp. Its insert region is the plain slice
 * `[100, 300)`, 200 bp. The first 28 bases of that region are deliberately
 * copied to `[400, 428)`, followed by a different 29th base. Therefore:
 *
 *   - the 28-mer at the intended site occurs twice (107 positions apart);
 *   - the 29-mer at the intended site occurs once;
 *   - the 28-mer is the shortest annealing window the default 60 °C target
 *     accepts (the nested 27-mer is 57.42 °C and below the 40 % GC floor; the
 *     28-mer is 59.49 °C; see the fixture for the recorded values).
 *
 * A correct chooser must reject the repeated 28-mer and continue to the unique
 * 29-mer. The expected amplicon is then the hand-built region:
 *
 *   plus:  template[100:300]                                  200 bp
 *   minus: forwardTail + revcomp(template[100:300]) + revcomp(reverseTail)
 *          40 + 200 + 40 = 280 bp
 *
 * The current chooser accepts the first in-window 28-mer, then refuses its own
 * choice with `science.gibson-pcr.primer-not-unique`; the production-symbol
 * tests below are the red oracle for that behaviour.
 */
import { describe, expect, it } from "vitest";

import { planInsertPcr } from "@slapgene/science";

import {
  GP2_FORWARD_TAIL,
  GP2_REVERSE_TAIL,
  REPEATED_28,
  REPEAT_29TH,
  UNIQUE_29MER,
  UNIQUENESS_INSERT_START,
  UNIQUENESS_REGION,
  UNIQUENESS_REGION_RESIDUES,
  UNIQUENESS_REPEAT_START,
  UNIQUENESS_TEMPLATE,
  occurrences,
  reverseComplement,
} from "../fixtures/gibson-next-wave/experiment";

const LINEAR_TEMPLATE = { residues: UNIQUENESS_TEMPLATE, topology: "linear" as const };

/** The template with the entire 30-base window repeated, so every permitted
 * annealing length (18–30) has a second exact site. */
function ambiguousTemplate(): string {
  const window = UNIQUENESS_TEMPLATE.slice(UNIQUENESS_INSERT_START, UNIQUENESS_INSERT_START + 30);
  return `${UNIQUENESS_TEMPLATE.slice(0, UNIQUENESS_REPEAT_START)}${window}${UNIQUENESS_TEMPLATE.slice(
    UNIQUENESS_REPEAT_START + window.length,
  )}`;
}

describe("GP2 primer uniqueness fixture", () => {
  it("repeats exactly the 28-mer and leaves the 29-mer unique", () => {
    expect(UNIQUENESS_TEMPLATE).toHaveLength(600);
    expect(UNIQUENESS_REGION_RESIDUES).toHaveLength(200);
    expect(REPEATED_28).toHaveLength(28);
    expect(UNIQUE_29MER).toHaveLength(29);
    expect(occurrences(UNIQUENESS_TEMPLATE, REPEATED_28)).toBe(2);
    expect(occurrences(UNIQUENESS_TEMPLATE, UNIQUE_29MER)).toBe(1);
    // The second copy differs only at the 29th base.
    expect(UNIQUENESS_TEMPLATE.slice(UNIQUENESS_REPEAT_START, UNIQUENESS_REPEAT_START + 28)).toBe(
      REPEATED_28,
    );
    expect(UNIQUENESS_TEMPLATE.charAt(UNIQUENESS_REPEAT_START + 28)).toBe(REPEAT_29TH);
    expect(UNIQUENESS_TEMPLATE.charAt(UNIQUENESS_INSERT_START + 28)).not.toBe(REPEAT_29TH);
    expect(UNIQUENESS_TEMPLATE.slice(UNIQUENESS_INSERT_START, UNIQUENESS_INSERT_START + 29)).toBe(
      UNIQUE_29MER,
    );
  });

  it("refuses the genuinely ambiguous 30-mer window by name", () => {
    const template = ambiguousTemplate();
    // Every permitted annealing length 18–30 is a prefix of the repeated window.
    const window = template.slice(100, 130);
    for (let length = 18; length <= 30; length += 1) {
      expect(
        occurrences(template, window.slice(0, length)),
        `a ${String(length)}-mer must be repeated`,
      ).toBe(2);
    }
    const outcome = planInsertPcr({
      template: { residues: template, topology: "linear" },
      region: { ...UNIQUENESS_REGION },
      orientation: "+",
      forwardTail: "",
      reverseTail: "",
      expected: template.slice(100, 300),
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.primer-not-unique");
    expect(outcome.message).toContain("2 sites");
  });
});

describe("GP2 uniqueness-aware chooser", () => {
  it("chooses the unique 29-mer and amplifies the hand-built region", () => {
    const outcome = planInsertPcr({
      template: LINEAR_TEMPLATE,
      region: { ...UNIQUENESS_REGION },
      orientation: "+",
      forwardTail: "",
      reverseTail: "",
      expected: UNIQUENESS_REGION_RESIDUES,
    });
    expect(outcome.ok, outcome.ok ? "planned" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.forward.bindingRegion).toBe(UNIQUE_29MER);
    expect(outcome.plan.forward.annealedLength).toBe(29);
    expect(outcome.plan.forward.sequence).toBe(UNIQUE_29MER);
    expect(outcome.plan.forward.tail).toBe("");
    expect(outcome.plan.forward.bindingStart).toBe(UNIQUENESS_INSERT_START);
    expect(outcome.plan.forward.bindingEnd).toBe(UNIQUENESS_INSERT_START + 29);
    // The chosen primer has exactly one exact binding site on the molecule.
    expect(occurrences(UNIQUENESS_TEMPLATE, outcome.plan.forward.bindingRegion)).toBe(1);
    // The reverse primer ends on the selected region's last base.
    expect(outcome.plan.reverse.bindingEnd).toBe(UNIQUENESS_REGION.end);
    expect(outcome.plan.amplicon.residues).toBe(UNIQUENESS_REGION_RESIDUES);
    expect(outcome.plan.amplicon.length).toBe(200);
    expect(outcome.plan.product).toBe(UNIQUENESS_REGION_RESIDUES);
  });

  it("chooses the unique 29-mer on the reverse orientation and reverses the product", () => {
    const expected = `${GP2_FORWARD_TAIL}${reverseComplement(
      UNIQUENESS_REGION_RESIDUES,
    )}${reverseComplement(GP2_REVERSE_TAIL)}`;
    const outcome = planInsertPcr({
      template: LINEAR_TEMPLATE,
      region: { ...UNIQUENESS_REGION },
      orientation: "-",
      forwardTail: GP2_FORWARD_TAIL,
      reverseTail: GP2_REVERSE_TAIL,
      expected,
    });
    expect(outcome.ok, outcome.ok ? "planned" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.forward.bindingRegion).toBe(UNIQUE_29MER);
    expect(outcome.plan.forward.annealedLength).toBe(29);
    // A reversed row swaps which homology tail each physical primer carries.
    expect(outcome.plan.forward.tail).toBe(GP2_REVERSE_TAIL);
    expect(outcome.plan.reverse.tail).toBe(GP2_FORWARD_TAIL);
    // The physical top strand, before orientation: reverseTail + region + rc(forwardTail).
    expect(outcome.plan.product).toBe(
      `${GP2_REVERSE_TAIL}${UNIQUENESS_REGION_RESIDUES}${reverseComplement(GP2_FORWARD_TAIL)}`,
    );
    // The oriented amplicon is the assembly input, byte for byte.
    expect(outcome.plan.amplicon.residues).toBe(expected);
    expect(outcome.plan.amplicon.length).toBe(280);
  });
});
