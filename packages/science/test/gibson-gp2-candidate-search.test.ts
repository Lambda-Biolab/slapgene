/**
 * GP2: exhaust every viable annealer before refusing.
 *
 * The fixture makes the intended forward 28-mer repeated elsewhere in the
 * template while a unique 29-mer still exists at the same start. The 28-mer is
 * a legitimate Tm/GC candidate, so a search that accepted the first qualifying
 * arm would refuse the whole design; the planner must skip the repeated arm and
 * accept the unique one. The second fixture duplicates the full 30-mer, so the
 * window really is exhausted and the named specificity refusal must stand.
 *
 * The template is a deterministic synthetic 1,200 bp molecule; the expected
 * amplicons are plain slices of it, never the planner's own output.
 */
import { describe, expect, it } from "vitest";

import {
  PRIMER_TM_NA_MILLIMOLAR,
  PRIMER_TM_OLIGO_NANOMOLAR,
  expectedInsertPcrProduct,
  planInsertPcr,
  reverseComplement,
  runMeltingTemperature,
} from "../src/index.js";
import { syntheticDna } from "./fixtures/gibson-prep/synthetic.js";

const BASE = syntheticDna(1200, 0x1357_9bdf);

/** The intended forward footprint starts here; the region ends before the repeat. */
const FORWARD_START = 23;
const REGION_END = 623;
const SITE28 = BASE.slice(FORWARD_START, FORWARD_START + 28);
const SITE29 = BASE.slice(FORWARD_START, FORWARD_START + 29);
const SITE30 = BASE.slice(FORWARD_START, FORWARD_START + 30);

/** Where the repeated 28-mer (and, for the exhausted case, the 30-mer) is copied. */
const DUPLICATE_AT = 900;
const EXHAUSTED_AT = 1050;

function replaceAt(template: string, at: number, replacement: string): string {
  return `${template.slice(0, at)}${replacement}${template.slice(at + replacement.length)}`;
}

function differingBase(base: string): string {
  const replacement = ["A", "C", "G", "T"].find((candidate) => candidate !== base);
  if (replacement === undefined) throw new Error("No differing DNA base");
  return replacement;
}

/** A 1,200 bp template whose intended 28-mer is repeated at `DUPLICATE_AT`. */
function repeated28Template(): string {
  let residues = replaceAt(BASE, DUPLICATE_AT, SITE28);
  // Keep the unique 29-mer unique: the copy's 29th base must differ from the
  // intended site's 29th base, or the 29-mer would be repeated too.
  const next = DUPLICATE_AT + SITE28.length;
  if (residues.charAt(next) === SITE29.charAt(28)) {
    residues = `${residues.slice(0, next)}${differingBase(
      SITE29.charAt(28),
    )}${residues.slice(next + 1)}`;
  }
  return residues;
}

/** A template where every arm length 18-30 at the intended start is repeated. */
function exhaustedTemplate(): string {
  const repeated = repeated28Template();
  return replaceAt(repeated, EXHAUSTED_AT, SITE30);
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function tm(region: string): number {
  return runMeltingTemperature(
    { naMillimolar: PRIMER_TM_NA_MILLIMOLAR, oligoNanomolar: PRIMER_TM_OLIGO_NANOMOLAR },
    [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "single",
        residues: region,
      },
    ],
  ).celsius;
}

function gcPercent(region: string): number {
  let gc = 0;
  for (const base of region) if (base === "G" || base === "C") gc += 1;
  return (gc / region.length) * 100;
}

function planOn(residues: string, orientation: "+" | "-" = "+") {
  const regionResidues = residues.slice(FORWARD_START, REGION_END);
  return planInsertPcr({
    template: { residues, topology: "linear" },
    region: { start: FORWARD_START, end: REGION_END },
    orientation,
    forwardTail: "",
    reverseTail: "",
    expected: expectedInsertPcrProduct(regionResidues, orientation, "", ""),
  });
}

describe("planInsertPcr exhausts viable annealers before a uniqueness refusal", () => {
  it("skips a repeated qualifying 28-mer and accepts the unique 29-mer", () => {
    const template = repeated28Template();
    // The fixture really reproduces the defect: the 28-mer is a legitimate
    // Tm/GC candidate that anneals at two sites, while the 29-mer is unique.
    expect(occurrences(template, SITE28)).toBe(2);
    expect(occurrences(template, SITE29)).toBe(1);
    expect(Math.abs(tm(SITE28) - 60)).toBeLessThanOrEqual(2);
    expect(gcPercent(SITE28)).toBeGreaterThanOrEqual(40);
    expect(gcPercent(SITE28)).toBeLessThanOrEqual(60);

    const outcome = planOn(template);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const plan = outcome.plan;
    expect(plan.forward.annealedLength).toBe(29);
    expect(plan.forward.templateBinding).toBe(SITE29);
    expect(plan.forward.bindingStart).toBe(FORWARD_START);
    expect(occurrences(template, plan.forward.bindingRegion)).toBe(1);
    expect(plan.bestEffort).toBe(false);
    expect(plan.amplicon.residues).toBe(template.slice(FORWARD_START, REGION_END));
  });

  it("exhausts the window and names the refusal when every arm is repeated", () => {
    const template = exhaustedTemplate();
    expect(occurrences(template, SITE30)).toBe(2);
    const outcome = planOn(template);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.primer-not-unique");
    expect(outcome.message).toContain("anneals at");
  });

  it("designs the same unique physical pair for a reverse-oriented row", () => {
    const template = repeated28Template();
    const outcome = planOn(template, "-");
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const plan = outcome.plan;
    const regionResidues = template.slice(FORWARD_START, REGION_END);
    expect(plan.orientation).toBe("-");
    expect(plan.forward.annealedLength).toBe(29);
    expect(occurrences(template, plan.forward.bindingRegion)).toBe(1);
    expect(plan.product).toBe(regionResidues);
    expect(plan.amplicon.residues).toBe(reverseComplement(regionResidues));
  });

  it("replans against edited source residues and picks the now-unique 28-mer", () => {
    const original = repeated28Template();
    const before = planOn(original);
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    expect(before.plan.forward.annealedLength).toBe(29);

    // Edit one base of the duplicate's last position: the 28-mer becomes unique
    // while its 27-base prefix stays repeated.
    const last = DUPLICATE_AT + SITE28.length - 1;
    const edited = `${original.slice(0, last)}${differingBase(
      original.charAt(last),
    )}${original.slice(last + 1)}`;
    expect(occurrences(edited, SITE28)).toBe(1);
    expect(occurrences(edited, SITE28.slice(0, 27))).toBe(2);

    const after = planOn(edited);
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.plan.forward.annealedLength).toBe(28);
    expect(after.plan.forward.templateBinding).toBe(SITE28);
    expect(occurrences(edited, after.plan.forward.bindingRegion)).toBe(1);
    expect(after.plan.amplicon.residues).toBe(edited.slice(FORWARD_START, REGION_END));
  });
});
