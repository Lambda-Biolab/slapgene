/**
 * GP10: restriction preparation physical ends and site policies.
 *
 * Every fixture is a literal molecule with the recognition site placed by hand,
 * and every expected coordinate/overhang is a slice of that literal computed
 * outside the production module. The tests exercise the shipped resolver, so
 * they pin behaviour the Vector tab and the planner actually read.
 *
 * Site retention, validated half-site regeneration and explicit removal are
 * separate facts: `siteRetained` on each end, the existing primer path (not
 * touched here), and the `removed` disposition. A split site is never reported
 * as removed, and no test claims that unchecking a regeneration box removes a
 * residual site.
 */
import { describe, expect, it } from "vitest";
import { openEnzymeDefinitions, reverseComplement } from "@slapgene/science";
import type { EnzymeDefinition } from "@slapgene/science";

import { primerRegenerationTarget } from "../../src/renderer/src/assembly-wizard-model";
import {
  describeVectorPreparation,
  resolveVectorPreparation,
  type ResolvedCut,
  type VectorPreparationFacts,
  type VectorSource,
} from "../../src/renderer/src/vector-preparation";

/** BsaI is Type IIS and lives in the full catalogue, not the shipped open set. */
const BSAI: EnzymeDefinition = {
  name: "BsaI",
  site: "GGTCTC",
  cutFwd: 7,
  cutRev: 11,
  overhang: "5'",
};

const CATALOGUE = [...openEnzymeDefinitions(), BSAI];

function circular(residues: string): VectorSource {
  return { documentId: "doc-gp10", name: "GP10 fixture", residues, topology: "circular" };
}

/** One catalogue nick: `recognition` is the site start, `topNick` the top strand. */
function cut(
  enzyme: string,
  recognition: number,
  topNick: number,
  strand: "+" | "-" = "+",
): ResolvedCut {
  return { enzyme, cut: topNick, recognition, strand, label: `${enzyme} (${topNick})` };
}

function resolveSingle(
  source: VectorSource,
  first: ResolvedCut,
  enzymes: readonly EnzymeDefinition[] | null = null,
): VectorPreparationFacts {
  const outcome = resolveVectorPreparation({
    source,
    selection: null,
    declared: "restriction",
    cuts: { first, second: null },
    enzymes,
  });
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.facts;
}

function resolvePair(
  source: VectorSource,
  first: ResolvedCut,
  second: ResolvedCut,
  enzymes: readonly EnzymeDefinition[] | null = null,
): VectorPreparationFacts {
  const outcome = resolveVectorPreparation({
    source,
    selection: null,
    declared: "restriction",
    cuts: { first, second },
    enzymes,
  });
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.facts;
}

describe("GP10 physical ends", () => {
  it("models a blunt SmaI cut (CCC^GGG) as two blunt ends", () => {
    // CCCGGG at 0; cutFwd = cutRev = 3, so both strands break at 3.
    const source = circular("CCCGGG" + "ACGTACGTACGTACG");
    const facts = resolveSingle(source, cut("SmaI", 0, 3));

    expect(facts.digestEnds).toEqual([
      {
        enzyme: "SmaI",
        side: "left",
        topStrandCut: 3,
        bottomStrandCut: 3,
        overhang: { length: 0, polarity: "blunt", sequence: "" },
        siteRetained: false,
      },
      {
        enzyme: "SmaI",
        side: "right",
        topStrandCut: 3,
        bottomStrandCut: 3,
        overhang: { length: 0, polarity: "blunt", sequence: "" },
        siteRetained: false,
      },
    ]);
    expect(facts.sitePolicies).toEqual([
      { enzyme: "SmaI", recognitionStart: 0, recognitionLength: 6, disposition: "regeneratable" },
    ]);
    expect(describeVectorPreparation(facts)).toContain("left blunt site cut");
  });

  it("models a 5' EcoRI overhang (G^AATT_C) exactly", () => {
    // GAATTC at 0; top nick 1, bottom nick 5, overhang residues[1,5) = AATT.
    const source = circular("GAATTC" + "ACGTACGTACGTACG");
    const facts = resolveSingle(source, cut("EcoRI", 0, 1));

    expect(facts.digestEnds).toEqual([
      {
        enzyme: "EcoRI",
        side: "left",
        topStrandCut: 1,
        bottomStrandCut: 5,
        overhang: { length: 4, polarity: "5'", sequence: "AATT" },
        siteRetained: false,
      },
      {
        enzyme: "EcoRI",
        side: "right",
        topStrandCut: 1,
        bottomStrandCut: 5,
        overhang: { length: 4, polarity: "5'", sequence: "AATT" },
        siteRetained: false,
      },
    ]);
    expect(facts.sitePolicies[0]?.disposition).toBe("regeneratable");
    expect(describeVectorPreparation(facts)).toContain("EcoRI half-site at the junction");
  });

  it("models a 3' KpnI overhang (G_GTAC^C) exactly", () => {
    // GGTACC at 0; top nick 5, bottom nick 1, overhang residues[1,5) = GTAC.
    const source = circular("GGTACC" + "ACGTACGTACGTACG");
    const facts = resolveSingle(source, cut("KpnI", 0, 5));

    expect(facts.digestEnds).toEqual([
      {
        enzyme: "KpnI",
        side: "left",
        topStrandCut: 5,
        bottomStrandCut: 1,
        overhang: { length: 4, polarity: "3'", sequence: "GTAC" },
        siteRetained: false,
      },
      {
        enzyme: "KpnI",
        side: "right",
        topStrandCut: 5,
        bottomStrandCut: 1,
        overhang: { length: 4, polarity: "3'", sequence: "GTAC" },
        siteRetained: false,
      },
    ]);
    expect(facts.sitePolicies[0]?.disposition).toBe("regeneratable");
  });

  it("keeps a Type IIS site on one side of a BsaI cut and leaves a non-palindromic overhang", () => {
    // GGTCTCA GTCA CCCC TTTTT: recognition [0,6), top nick 7, bottom nick 11,
    // overhang residues[7,11) = GTCA (non-palindromic; its complement is TGAC).
    const source = circular("GGTCTC" + "A" + "GTCA" + "CCCC" + "TTTTT");
    const facts = resolveSingle(source, cut("BsaI", 0, 7), CATALOGUE);

    const [left, right] = facts.digestEnds;
    expect(left).toEqual({
      enzyme: "BsaI",
      side: "left",
      topStrandCut: 7,
      bottomStrandCut: 11,
      overhang: { length: 4, polarity: "5'", sequence: "GTCA" },
      siteRetained: false,
    });
    expect(right).toEqual({
      enzyme: "BsaI",
      side: "right",
      topStrandCut: 7,
      bottomStrandCut: 11,
      overhang: { length: 4, polarity: "5'", sequence: "TGAC" },
      siteRetained: true,
    });
    // The two ends are exact reverse complements, and the overhang is not a
    // palindrome, so the two sequences must differ.
    expect(right?.overhang.sequence).toBe(reverseComplement(left?.overhang.sequence ?? ""));
    expect(left?.overhang.sequence).not.toBe(right?.overhang.sequence);
    expect(facts.sitePolicies).toEqual([
      { enzyme: "BsaI", recognitionStart: 0, recognitionLength: 6, disposition: "retained" },
    ]);
    const sentence = describeVectorPreparation(facts);
    expect(sentence).toContain("left 5' GTCA (4 nt) site cut");
    expect(sentence).toContain("right 5' TGAC (4 nt) site retained");
  });

  it("reports the kept backbone's two ends for a double-enzyme replacement", () => {
    // EcoRI at 0 and BamHI at 20 on a 40 bp circle; removed arc [1,21).
    const source = circular("GAATTC" + "ACGTACGTACGTAC" + "GGATCC" + "ACGTACGTACGTAC");
    const facts = resolvePair(source, cut("EcoRI", 0, 1), cut("BamHI", 20, 21));

    expect(facts.removed).toEqual({ kind: "range", start: 1, end: 21 });
    expect(facts.kept).toEqual([
      { kind: "range", start: 21, end: 40 },
      { kind: "range", start: 0, end: 1 },
    ]);
    // Prepared 5'->3' order: the backbone starts at the second cut and ends at
    // the first, so BamHI's left end precedes EcoRI's right end.
    expect(facts.digestEnds).toEqual([
      {
        enzyme: "BamHI",
        side: "left",
        topStrandCut: 21,
        bottomStrandCut: 25,
        overhang: { length: 4, polarity: "5'", sequence: "GATC" },
        siteRetained: false,
      },
      {
        enzyme: "EcoRI",
        side: "right",
        topStrandCut: 1,
        bottomStrandCut: 5,
        overhang: { length: 4, polarity: "5'", sequence: "AATT" },
        siteRetained: false,
      },
    ]);
    expect(facts.sitePolicies.map((policy) => policy.enzyme)).toEqual(["EcoRI", "BamHI"]);
    // The final backbone residues are the kept arcs of the literal fixture.
    const backbone = facts.kept.map((arc) => source.residues.slice(arc.start, arc.end)).join("");
    expect(backbone).toBe("GATCCACGTACGTACGTACG");
  });

  it("marks a recognition wholly inside the removed arc as explicitly removed", () => {
    // A reverse BsaI site at 6 cuts at 1/5 with its recognition at [6,12), so
    // both cuts remove the site; EcoRI at 20 closes the removed arc at 21.
    const source = circular(
      "C" + "TTTT" + "C" + "GAGACC" + "ACGTACGT" + "GAATTC" + "ACGTACGTACGTAC",
    );
    const facts = resolvePair(source, cut("BsaI", 6, 1, "-"), cut("EcoRI", 20, 21), CATALOGUE);

    expect(facts.digestEnds).toEqual([
      {
        enzyme: "EcoRI",
        side: "left",
        topStrandCut: 21,
        bottomStrandCut: 25,
        overhang: { length: 4, polarity: "5'", sequence: "AATT" },
        siteRetained: false,
      },
      {
        enzyme: "BsaI",
        side: "right",
        topStrandCut: 1,
        bottomStrandCut: 5,
        overhang: { length: 4, polarity: "5'", sequence: "AAAA" },
        siteRetained: false,
      },
    ]);
    expect(facts.sitePolicies).toEqual([
      { enzyme: "BsaI", recognitionStart: 6, recognitionLength: 6, disposition: "removed" },
      { enzyme: "EcoRI", recognitionStart: 20, recognitionLength: 6, disposition: "regeneratable" },
    ]);
    expect(describeVectorPreparation(facts)).toContain("BsaI site removed");
  });

  it("uses the named cut when the molecule carries several sites", () => {
    // Two EcoRI sites (0 and 12); the second is the named cut, so the ends are
    // its nicks, not the first site the search would have reported.
    const source = circular("GAATTC" + "CCCCCC" + "GAATTC" + "ACGTACGT");
    const facts = resolveSingle(source, cut("EcoRI", 12, 13));

    expect(facts.cuts).toHaveLength(1);
    expect(facts.junction).toEqual({ position: 13, kind: "cut" });
    expect(facts.digestEnds).toEqual([
      {
        enzyme: "EcoRI",
        side: "left",
        topStrandCut: 13,
        bottomStrandCut: 17,
        overhang: { length: 4, polarity: "5'", sequence: "AATT" },
        siteRetained: false,
      },
      {
        enzyme: "EcoRI",
        side: "right",
        topStrandCut: 13,
        bottomStrandCut: 17,
        overhang: { length: 4, polarity: "5'", sequence: "AATT" },
        siteRetained: false,
      },
    ]);
    expect(facts.digestEnds.every((end) => end.topStrandCut !== 1)).toBe(true);
  });

  it("wraps a 5' overhang across position zero and folds the bottom nick", () => {
    // GAATTC wraps: recognition at 18, top nick 19, bottom nick 23 = 3 mod 20.
    const source = circular("ATTC" + "CCCCCCCCCCCCCC" + "GA");
    const facts = resolveSingle(source, cut("EcoRI", 18, 19));

    expect(facts.digestEnds.map((end) => end.bottomStrandCut)).toEqual([3, 3]);
    expect(facts.digestEnds.map((end) => end.topStrandCut)).toEqual([19, 19]);
    expect(facts.digestEnds.map((end) => end.overhang.sequence)).toEqual(["AATT", "AATT"]);
    expect(facts.digestEnds.map((end) => end.siteRetained)).toEqual([false, false]);
  });

  it("reports a wrapped split site as unavailable because the primer path cannot find it", () => {
    // EcoRI GAATTC wraps a 20 bp circle from 18. The physical ends model the
    // wrapped site exactly, but primerRegenerationTarget searches the linear
    // residues and cannot report cut 19, so no half-site can be restored.
    const source = circular("ATTC" + "CCCCCCCCCCCCCC" + "GA");
    const facts = resolveSingle(source, cut("EcoRI", 18, 19));
    const target = primerRegenerationTarget(source.residues, "EcoRI", 19, "forward");
    expect(target.ok).toBe(false);
    expect(facts.sitePolicies[0]?.disposition).toBe("split-unavailable");
    expect(describeVectorPreparation(facts)).toContain(
      "EcoRI site split; half-site restoration unavailable",
    );
  });

  it("retains a wrapping recognition on the downstream side of a reverse cut", () => {
    // GAGACC (reverse BsaI) wraps from 18 through 3; nicks at 13/17 leave the
    // recognition wholly on the downstream fragment.
    const source = circular("GACC" + "TTTTTTTTTTTTTT" + "GA");
    const facts = resolveSingle(source, cut("BsaI", 18, 13, "-"), CATALOGUE);

    expect(facts.digestEnds.map((end) => end.topStrandCut)).toEqual([13, 13]);
    expect(facts.digestEnds.map((end) => end.bottomStrandCut)).toEqual([17, 17]);
    expect(facts.digestEnds.map((end) => end.overhang.sequence)).toEqual(["TTTT", "AAAA"]);
    expect(facts.digestEnds.map((end) => end.siteRetained)).toEqual([true, false]);
    expect(facts.sitePolicies[0]?.disposition).toBe("retained");
  });

  it("models a cutFwd=0 enzyme only when the recognition really starts at the anchor", () => {
    // MboI cuts ^GATC (0/4): the top nick sits at the recognition start, so the
    // wizard's `recognition = cut` fallback reproduces it for any position. A
    // real GATC at 5 is modelled; the guard must not reject it.
    const facts = resolveSingle(circular("AAAAA" + "GATC" + "AAAAAAAAAAA"), cut("MboI", 5, 5));

    expect(facts.digestEnds).toEqual([
      {
        enzyme: "MboI",
        side: "left",
        topStrandCut: 5,
        bottomStrandCut: 9,
        overhang: { length: 4, polarity: "5'", sequence: "GATC" },
        siteRetained: false,
      },
      {
        enzyme: "MboI",
        side: "right",
        topStrandCut: 5,
        bottomStrandCut: 9,
        overhang: { length: 4, polarity: "5'", sequence: "GATC" },
        siteRetained: false,
      },
    ]);
    // The nick sits at offset 0, so primerRegenerationTarget refuses it as a
    // cut outside the site; the policy must not promise a half-site.
    expect(facts.sitePolicies[0]?.disposition).toBe("split-unavailable");
    expect(describeVectorPreparation(facts)).toContain(
      "MboI site split; half-site restoration unavailable",
    );
  });

  it("reports a degenerate EcoRII split as unavailable for half-site restoration", () => {
    // EcoRII CCWGG cuts ^CCWGG (0/5): the top nick is at the recognition start
    // and the site carries a degenerate W, so there is no concrete top-strand
    // half-site for the primer path to restore.
    const facts = resolveSingle(circular("AAAAA" + "CCAGG" + "AAAAAAAAAAA"), cut("EcoRII", 5, 5));

    expect(facts.sitePolicies[0]?.disposition).toBe("split-unavailable");
    expect(describeVectorPreparation(facts)).toContain(
      "EcoRII site split; half-site restoration unavailable",
    );
  });

  it("reports a caller-catalogue enzyme outside the open set as split-unavailable", () => {
    // The caller's catalogue authorises this preparation and its physical ends,
    // but regeneration reads the shipped open catalogue, which does not know
    // this enzyme, so its split site cannot be restored.
    const synthetic: EnzymeDefinition = {
      name: "SynthI",
      site: "GAATTC",
      cutFwd: 2,
      cutRev: 4,
      overhang: "5'",
    };
    const facts = resolveSingle(circular("GAATTC" + "ACGTACGTACGTACG"), cut("SynthI", 0, 2), [
      synthetic,
    ]);

    expect(facts.sitePolicies[0]?.disposition).toBe("split-unavailable");
    expect(describeVectorPreparation(facts)).toContain(
      "SynthI site split; half-site restoration unavailable",
    );
  });

  it("models no physical ends outside the restriction mechanism", () => {
    for (const declared of ["whole", "insertion-point", "pcr"] as const) {
      const outcome = resolveVectorPreparation({
        source: circular("GAATTC" + "ACGTACGTACGTACG"),
        selection: { kind: "caret", start: 2, end: 2 },
        declared,
        position: 2,
      });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.facts.digestEnds).toEqual([]);
      expect(outcome.facts.sitePolicies).toEqual([]);
    }
  });
});

describe("GP10 refusals", () => {
  it("refuses a cut the declared catalogue cannot represent, by a shipped code", () => {
    const outcome = resolveVectorPreparation({
      source: circular("GGTCTC" + "A" + "GTCA" + "CCCC" + "TTTTT"),
      selection: null,
      declared: "restriction",
      cuts: { first: cut("BsaI", 0, 7), second: null },
      enzymes: openEnzymeDefinitions(),
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.invalid-cut-site");
    expect(outcome.message).toContain("BsaI");
  });

  it("keeps an archived enzyme name resolving without modelled ends", () => {
    // No declared catalogue means the resolver cannot tell an archived name
    // from a miss, so the shipped preparation result is preserved unchanged.
    const outcome = resolveVectorPreparation({
      source: circular("GAATTC" + "ACGTACGTACGTACG"),
      selection: null,
      declared: "restriction",
      cuts: { first: cut("ArchivedI", 0, 1), second: null },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.digestEnds).toEqual([]);
    expect(outcome.facts.sitePolicies).toEqual([]);
  });

  it("models no ends when the recognition anchor does not reproduce the stated nick", () => {
    // `resolvedCut` anchors `recognition` at the nick itself when the catalogue
    // search did not report the cut; modelling that anchor would invent a site.
    const outcome = resolveVectorPreparation({
      source: circular("GAATTC" + "ACGTACGTACGTACG"),
      selection: null,
      declared: "restriction",
      cuts: { first: cut("EcoRI", 0, 0), second: null },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.digestEnds).toEqual([]);
    expect(outcome.facts.sitePolicies).toEqual([]);
  });

  it("models no ends for a cutFwd=0 anchor with no recognition sequence", () => {
    // MboI's top nick is at offset 0, so `recognition = cut` reproduces the nick
    // anywhere; the sequence must still confirm the site instead of inventing one.
    const outcome = resolveVectorPreparation({
      source: circular("AAAAAAAAAAAAAAAAAAAA"),
      selection: null,
      declared: "restriction",
      cuts: { first: cut("MboI", 5, 5), second: null },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.digestEnds).toEqual([]);
    expect(outcome.facts.sitePolicies).toEqual([]);
  });

  it("refuses a nick that is not a base of the molecule", () => {
    const outcome = resolveVectorPreparation({
      source: circular("GAATTC" + "ACGTACGTACGTACG"),
      selection: null,
      declared: "restriction",
      cuts: { first: cut("EcoRI", 0, 21), second: null },
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.invalid-cut-site");
  });
});
