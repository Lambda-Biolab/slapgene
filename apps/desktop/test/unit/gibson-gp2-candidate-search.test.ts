/**
 * GP2 at the wizard seam: the renderer must surface the science's unique-arm
 * selection and its named ambiguity refusal without altering either.
 *
 * The synthetic 1,200 bp template repeats the intended 28-mer at offset 900
 * while a unique 29-mer remains at offset 23; a second fixture repeats the full
 * 30-mer so the window is genuinely exhausted.
 */
import { describe, expect, it } from "vitest";

import { planInsertPcrForRow } from "../../src/renderer/src/assembly-pcr-planning";
import type { WizardSourceDocument } from "../../src/renderer/src/assembly-wizard-model";

function syntheticDna(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    residues += "ACGT".charAt((state >>> 16) & 3);
  }
  return residues;
}

const BASE = syntheticDna(1200, 0x1357_9bdf);
const FORWARD_START = 23;
const REGION_END = 623;
const SITE28 = BASE.slice(FORWARD_START, FORWARD_START + 28);
const SITE29 = BASE.slice(FORWARD_START, FORWARD_START + 29);
const SITE30 = BASE.slice(FORWARD_START, FORWARD_START + 30);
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

function repeated28Template(): string {
  let residues = replaceAt(BASE, DUPLICATE_AT, SITE28);
  const next = DUPLICATE_AT + SITE28.length;
  if (residues.charAt(next) === SITE29.charAt(28)) {
    residues = `${residues.slice(0, next)}${differingBase(
      SITE29.charAt(28),
    )}${residues.slice(next + 1)}`;
  }
  return residues;
}

function exhaustedTemplate(): string {
  return replaceAt(repeated28Template(), EXHAUSTED_AT, SITE30);
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function source(residues: string): WizardSourceDocument {
  return {
    documentId: "doc-gp2",
    name: "GP2 synthetic stand-in",
    residues,
    topology: "linear",
  };
}

function planOn(residues: string) {
  const regionResidues = residues.slice(FORWARD_START, REGION_END);
  return planInsertPcrForRow({
    source: source(residues),
    span: { kind: "range", start: FORWARD_START, end: REGION_END },
    orientation: "+",
    forwardTail: "",
    reverseTail: "",
    expected: regionResidues,
  });
}

describe("planInsertPcrForRow surfaces unique-arm selection", () => {
  it("succeeds with the unique 29-mer when the 28-mer is repeated", () => {
    const template = repeated28Template();
    expect(occurrences(template, SITE28)).toBe(2);
    const outcome = planOn(template);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.pair.forward.bindingRegion).toBe(SITE29);
    expect(occurrences(template, outcome.plan.pair.forward.bindingRegion)).toBe(1);
    expect(outcome.plan.bestEffort).toBe(false);
    expect(outcome.plan.amplicon.residues).toBe(template.slice(FORWARD_START, REGION_END));
  });

  it("passes the named refusal through when every arm is repeated", () => {
    const template = exhaustedTemplate();
    expect(occurrences(template, SITE30)).toBe(2);
    const outcome = planOn(template);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.primer-not-unique");
  });
});
