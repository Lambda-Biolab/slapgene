import { describe, expect, it } from "vitest";

import { primerRowFacts } from "../../src/renderer/src/primer-row-model";
import type { AssemblyPrimerView } from "../../src/renderer/src/assembly-model";

/** A designed Gibson forward primer: 40 bp tail, full science fields. */
const DESIGNED: AssemblyPrimerView = {
  name: "fragment_2_forward",
  sequence: "TTGCTTTTGGGGGAAAACCCCGGGGTTTAGCTAGCTAGCTAGCTAGCTAG",
  bindingRegion: "GCTAGCTAGCTAGCTAGCTAG",
  tail: "TTGCTTTTGGGGGAAAACCCCGGGGTTTAGCAACGTACGT",
  siteExtension: "CCCGGG",
  overlapLength: 40,
  tmCelsius: 61.24,
  overlapTmCelsius: 52.04,
  gcPercent: 55,
  bindingStart: 20,
  bindingEnd: 40,
};

describe("primerRowFacts", () => {
  it("renders a designed pair's facts line with its tail and site extension", () => {
    const facts = primerRowFacts(DESIGNED, 0, { start: 0, end: 60, length: 140 });
    expect(facts).toEqual({
      heading: "Primer 1",
      prefixText: "Primer 1 fragment_2_forward: ",
      tmText: "Tm 61.2 °C",
      tmValueText: "61.2 °C",
      bindingText: "binding 21–40",
      bindingValueText: "21–40",
      tailText: "5' tail 40 nt · overlap Tm 52.0 °C",
      overlapTmValueText: "52.0 °C",
      tailLengthText: "40 nt",
      bindingLengthText: "21 nt",
      lengthText: "50 nt",
      siteExtensionText: "+CCCGGG",
      ampliconText: "Amplified region 1..60 · 140 bp with tails",
      factsText:
        "Primer 1 fragment_2_forward: TTGCTTTTGGGGGAAAACCCCGGGGTTTAGCTAGCTAGCTAGCTAGCTAG · Tm 61.2 °C · binding 21–40 · 5' tail 40 nt · overlap Tm 52.0 °C · site extension +CCCGGG",
    });
  });

  it("keeps the reverse side's own position and heading", () => {
    const facts = primerRowFacts({ ...DESIGNED, name: "fragment_2_reverse" }, 1, null);
    expect(facts.heading).toBe("Primer 2");
    expect(facts.prefixText).toBe("Primer 2 fragment_2_reverse: ");
    expect(facts.ampliconText).toBeNull();
  });

  it("names an unavailable Tm for an edited pair rather than guessing one", () => {
    const facts = primerRowFacts(
      {
        ...DESIGNED,
        name: "typed",
        tail: "ACGT",
        overlapTmCelsius: null,
        tmCelsius: null,
        bindingStart: null,
        bindingEnd: null,
        siteExtension: "",
      },
      0,
      null,
    );
    expect(facts.tmText).toBe("Tm unavailable");
    expect(facts.tmValueText).toBe("unavailable");
    expect(facts.bindingText).toBe("binding unavailable");
    expect(facts.bindingValueText).toBe("unavailable");
    expect(facts.tailText).toBe("5' tail 4 nt · overlap Tm unavailable");
    expect(facts.overlapTmValueText).toBe("unavailable");
    expect(facts.tailLengthText).toBe("4 nt");
    expect(facts.bindingLengthText).toBe("21 nt");
    expect(facts.siteExtensionText).toBeNull();
    expect(facts.factsText).toBe(
      "Primer 1 typed: TTGCTTTTGGGGGAAAACCCCGGGGTTTAGCTAGCTAGCTAGCTAGCTAG · Tm unavailable · binding unavailable · 5' tail 4 nt · overlap Tm unavailable",
    );
  });

  it("keeps a one-base tail without an overlap Tm", () => {
    const facts = primerRowFacts({ ...DESIGNED, tail: "A", overlapTmCelsius: null }, 0, null);
    expect(facts.tailText).toBe("5' tail 1 nt · overlap Tm unavailable");
  });

  it("says no tail when the primer has none", () => {
    const facts = primerRowFacts({ ...DESIGNED, tail: "", overlapTmCelsius: null }, 0, null);
    expect(facts.tailText).toBe("no 5' tail");
    expect(facts.overlapTmValueText).toBeNull();
    expect(facts.tailLengthText).toBe("0 nt");
    expect(facts.factsText).not.toContain("overlap Tm");
  });

  it("group-thousands the amplicon length like the row does", () => {
    const facts = primerRowFacts(DESIGNED, 0, { start: 0, end: 4000, length: 4123 });
    expect(facts.ampliconText).toBe("Amplified region 1..4000 · 4,123 bp with tails");
  });

  it("uses the en dash for the binding span and the two-dot range for the amplicon", () => {
    const facts = primerRowFacts(DESIGNED, 0, { start: 0, end: 60, length: 140 });
    expect(facts.bindingText).toContain("–");
    expect(facts.bindingText).not.toContain("-");
    expect(facts.ampliconText).toContain("1..60");
  });
});
