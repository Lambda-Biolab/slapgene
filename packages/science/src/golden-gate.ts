/**
 * Golden Gate assembly (Type IIS digest then ligate) for one or more inserted
 * fragments.
 *
 * A vector and each insert must carry exactly two recognition sites for the
 * selected Type IIS enzyme. The enzyme cuts outside its recognition site, so a
 * site's two nicks are computed by the shared `restriction.geometryOf`
 * convention and a circular molecule's origin-spanning site is found by
 * scanning one duplicated turn. Fragment boundaries and their cohesive ends use
 * the same `digestFragments` and `cloning.endsAt` helpers as `cloning-digest`;
 * no cut arithmetic is repeated here or in the renderer.
 *
 * The assembly itself is the standard Golden Gate topology:
 * - the vector contributes the arc between its two cuts whose ends are
 *   cohesive with the first and last insert's ends, and the other arc is the
 *   region to replace;
 * - each insert contributes the piece between its two cuts (its recognition
 *   sites are outside that piece), forward or reverse complement as declared;
 * - the product is the vector arc followed by every kept piece in declared
 *   order, circular, with one junction per piece read from that piece's left
 *   end. Every adjacent pair must be cohesive, including the last insert to the
 *   vector, which is what closes the circle.
 *
 * Only an assembly that cannot be determined is refused: no sites, the wrong
 * number of sites, an empty kept piece, an insert that is already the whole
 * molecule, a non-cohesive junction (the first one is named by index with both
 * cohesive ends), a repeated junction overhang when more than one insert makes
 * the order ambiguous, an ambiguous or non-cohesive vector arc, and a request
 * for a linear product. A palindromic junction overhang is legal in SnapGene
 * and is reported as a warning with the assembly still produced; the warning
 * states that the Potapov 2018 overhang-mispairing dataset is absent, so no
 * fidelity is predicted. The operation never invents a percentage.
 *
 * Out of scope, and named as later slices rather than approximated: overhang
 * adjustment, the fidelity matrix, the PCR-then-digest path (primer design),
 * non-Type IIS vector cuts, multi-enzyme mixes and odd overhang lengths.
 */
import { diagnostic, type Diagnostic, type ScienceSequenceInput } from "@slapgene/core";

import { endsAt, endsCompatible } from "./cloning.js";
import { reverseComplement, sliceRegion } from "./dna.js";
import { ScienceHandlerRejection, ScienceHandlerResult, withScienceDiagnostics } from "./engine.js";
import { GOLDEN_GATE_ENZYME_NAMES } from "./operations.js";
import type {
  DnaEnd,
  EnzymeDefinition,
  GoldenGateAssemblyCompositionEntry,
  GoldenGateAssemblyJunction,
  GoldenGateAssemblyOutput,
  GoldenGateAssemblyParameters,
  GoldenGateAssemblyProduct,
  GoldenGateAssemblySequence,
  GoldenGateEnzyme,
} from "./operations.js";
import { findSites, digestFragments, geometryOf, type RestrictionGeometry } from "./restriction.js";

/** BsaI is the guide's checked default. */
export const GOLDEN_GATE_DEFAULT_ENZYME: GoldenGateEnzyme = "BsaI";

/**
 * The nine Golden Gate enzymes the SnapGene menu documents. Recognition sites,
 * 0-based cut offsets and the 5' overhang kind are the same facts as the full
 * LibreGene-derived catalog; a test cross-checks every entry against
 * `FULL_ENZYME_CATALOG` so the two tables cannot drift.
 *
 * The overhang length is `cutRev - cutFwd`: 4 bases for every entry except the
 * SapI/BspQI family, which leaves 3.
 */
export const GOLDEN_GATE_ENZYMES: readonly EnzymeDefinition[] = [
  { name: "BbsI", site: "GAAGAC", cutFwd: 8, cutRev: 12, overhang: "5'" },
  { name: "BfuAI", site: "ACCTGC", cutFwd: 10, cutRev: 14, overhang: "5'" },
  { name: "BsaI", site: "GGTCTC", cutFwd: 7, cutRev: 11, overhang: "5'" },
  { name: "BsmBI", site: "CGTCTC", cutFwd: 7, cutRev: 11, overhang: "5'" },
  { name: "BspQI", site: "GCTCTTC", cutFwd: 8, cutRev: 11, overhang: "5'" },
  { name: "BtgZI", site: "GCGATG", cutFwd: 16, cutRev: 20, overhang: "5'" },
  { name: "Esp3I", site: "CGTCTC", cutFwd: 7, cutRev: 11, overhang: "5'" },
  { name: "PaqCI", site: "CACCTGC", cutFwd: 11, cutRev: 15, overhang: "5'" },
  { name: "SapI", site: "GCTCTTC", cutFwd: 8, cutRev: 11, overhang: "5'" },
];

/** The operation's diagnostic prefix. */
const PREFIX = "science.golden-gate-assembly";

/**
 * The exact wording every fidelity-related refusal and warning carries: the
 * product tab never shows a percentage and no diagnostic may imply one.
 */
export const GOLDEN_GATE_FIDELITY_ABSENCE =
  "Assembly fidelity is not predicted: the Potapov 2018 overhang-mispairing dataset is not part of this build.";

const ACGT_ONLY = /^[ACGT]+$/;
const BLUNT_END: DnaEnd = { kind: "blunt", sequence: "" };

function refusal(code: string, message: string, path: string): never {
  throw new ScienceHandlerRejection(`${PREFIX}.${code}`, message, path);
}

function normaliseEnzyme(name: string): EnzymeDefinition {
  const enzyme = GOLDEN_GATE_ENZYMES.find((entry) => entry.name === name);
  if (enzyme === undefined) {
    refusal(
      "unsupported-enzyme",
      `${JSON.stringify(name)} is not a Golden Gate enzyme in this slice; choose one of ${GOLDEN_GATE_ENZYME_NAMES.join(
        ", ",
      )}`,
      "$.parameters.enzyme",
    );
  }
  return enzyme;
}

function normaliseSequence(value: GoldenGateAssemblySequence, label: string, path: string): string {
  const residues = value.residues.toUpperCase();
  if (residues.length === 0) {
    refusal(
      "empty-sequence",
      `The ${label} has no residues; Golden Gate needs a sequence with its Type IIS sites`,
      `${path}.residues`,
    );
  }
  if (!ACGT_ONLY.test(residues)) {
    const offending = [...residues].findIndex((base) => !"ACGT".includes(base));
    refusal(
      "non-acgt-residue",
      `The ${label} contains ${JSON.stringify(
        residues[offending] ?? "?",
      )} at position ${String(offending)}; cut geometry and cohesive ends are defined only over A/C/G/T`,
      `${path}.residues`,
    );
  }
  return residues;
}

interface ScannedSite {
  readonly position: number;
  readonly strand: 1 | -1;
  /** Top-strand nick reduced to the molecule's 0-based coordinates. */
  readonly cut: number;
  /** Raw nicks for `endsAt`, which slices a circular molecule itself. */
  readonly geometry: RestrictionGeometry;
}

function normalisePosition(position: number, size: number): number {
  return ((position % size) + size) % size;
}

/**
 * Find the enzyme's sites on both strands. A circular molecule is scanned as
 * one duplicated turn so a site that spans the origin is found exactly once at
 * its original position; the cut is then reduced to the circle.
 */
function scanSites(
  residues: string,
  topology: "linear" | "circular",
  enzyme: EnzymeDefinition,
): readonly ScannedSite[] {
  const size = residues.length;
  const circular = topology === "circular";
  const raw = findSites(circular ? residues + residues : residues, [enzyme]);
  const seen = new Set<string>();
  const sites: ScannedSite[] = [];
  for (const site of raw) {
    if (site.position >= size) {
      continue;
    }
    const key = `${String(site.position)}:${String(site.strand)}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const geometry = geometryOf(site, enzyme);
    sites.push({
      position: site.position,
      strand: site.strand,
      cut: circular ? normalisePosition(geometry.top, size) : geometry.top,
      geometry,
    });
  }
  return sites.sort((left, right) => left.cut - right.cut || left.position - right.position);
}

/**
 * A linear molecule cannot carry a cut at or beyond its ends. The count checks
 * run first so a molecule with the wrong number of sites is refused by count,
 * not by a geometry detail of one of them.
 */
function requireCutsInRange(
  sites: readonly ScannedSite[],
  size: number,
  topology: "linear" | "circular",
  enzyme: EnzymeDefinition,
): void {
  if (topology === "circular") {
    return;
  }
  for (const site of sites) {
    const { top, bottom } = site.geometry;
    if (top < 0 || top > size || bottom < 0 || bottom > size) {
      refusal(
        "cut-out-of-range",
        `The ${enzyme.name} site at ${String(site.position)} cuts outside a linear molecule of ${String(
          size,
        )} bases`,
        "$.parameters",
      );
    }
  }
}

interface Piece {
  readonly start: number;
  readonly end: number;
  readonly residues: string;
  readonly left: DnaEnd;
  readonly right: DnaEnd;
}

function geometryByCut(
  sites: readonly ScannedSite[],
  enzymeName: string,
): ReadonlyMap<number, RestrictionGeometry> {
  const map = new Map<number, RestrictionGeometry>();
  for (const site of sites) {
    if (map.has(site.cut)) {
      refusal(
        "duplicate-cut",
        `Two ${enzymeName} sites cut at the same top-strand position ${String(
          site.cut,
        )}; the two fragments cannot be told apart`,
        "$.parameters",
      );
    }
    map.set(site.cut, site.geometry);
  }
  return map;
}

/**
 * Build every fragment the sites produce, with its cohesive ends. This is the
 * `cloning-digest` model read back through `digestFragments` and `endsAt`; a
 * fragment boundary at the end of a linear molecule is blunt.
 */
function digestPieces(
  residues: string,
  topology: "linear" | "circular",
  sites: readonly ScannedSite[],
  enzymeName: string,
): readonly Piece[] {
  const size = residues.length;
  const circular = topology === "circular";
  const geometries = geometryByCut(sites, enzymeName);
  const cuts = [...geometries.keys()].sort((left, right) => left - right);
  const fragments = digestFragments(size, cuts, topology);
  return fragments.map((fragment) => {
    const start = circular ? normalisePosition(fragment.start, size) : fragment.start;
    const end = circular ? normalisePosition(fragment.end, size) : fragment.end;
    const leftGeometry = geometries.get(start);
    const rightGeometry = geometries.get(end);
    const left =
      leftGeometry === undefined ? BLUNT_END : endsAt(leftGeometry, residues, circular).left;
    const right =
      rightGeometry === undefined ? BLUNT_END : endsAt(rightGeometry, residues, circular).right;
    return {
      start,
      end,
      residues: sliceRegion(residues, fragment.start, fragment.length, circular),
      left,
      right,
    };
  });
}

/**
 * The fragment bounds used by `digestFragments` are the shared helper's; this
 * module does not repeat the cut arithmetic.
 */

/** Why a site-count rule failed; shared by the handler and the UI summaries. */
function siteCountRefusal(
  codeLabel: "vector" | "insert",
  displayLabel: string,
  path: string,
  count: number,
  enzymeName: string,
): never {
  if (codeLabel === "insert" && count === 0) {
    refusal(
      "pcr-then-digest-unsupported",
      `The ${displayLabel} has no ${enzymeName} recognition site. Building the sites by PCR and then digesting needs primer design, which is not part of this slice; add an insert that already carries two flanking ${enzymeName} sites`,
      path,
    );
  }
  refusal(
    `${codeLabel}-site-count`,
    `Golden Gate assembly needs exactly two ${enzymeName} sites on the ${displayLabel}, found ${String(
      count,
    )}; ${count < 2 ? "fewer" : "more"} than two sites define ${count < 2 ? "no piece boundary" : "a different piece set"}`,
    path,
  );
}

function describeEnds(piece: Piece): string {
  return `${piece.left.sequence || "blunt"}/${piece.right.sequence || "blunt"}`;
}

function describeEnd(end: DnaEnd): string {
  return end.kind === "blunt" ? "a blunt end" : `a ${end.kind} end ${JSON.stringify(end.sequence)}`;
}

/**
 * The warnings a completed assembly carries. Palindromic overhangs and
 * complementary overhangs at different junctions are legal and still
 * assembled; each one is flagged because the Potapov fidelity model is absent
 * and no percentage can be shown. With more than one insert a repeated junction
 * overhang is refused instead, because it cannot identify the declared order;
 * the two-junction wording of the merged single-insert slice is kept verbatim.
 */
function junctionWarnings(overhangs: readonly string[], enzymeName: string): readonly Diagnostic[] {
  const warnings = palindromicOverhangWarnings(overhangs, enzymeName);
  return overhangs.length === 2
    ? [...warnings, ...twoJunctionWarnings(overhangs, enzymeName)]
    : [...warnings, ...crossJunctionWarnings(overhangs, enzymeName)];
}

/** Self-complementary junction overhangs can ligate to themselves: legal, low fidelity. */
function palindromicOverhangWarnings(
  overhangs: readonly string[],
  enzymeName: string,
): Diagnostic[] {
  const palindromic = overhangs.filter(
    (overhang) => overhang.length > 0 && reverseComplement(overhang) === overhang,
  );
  if (palindromic.length === 0) {
    return [];
  }
  return [
    diagnostic(
      `${PREFIX}.palindromic-overhang`,
      "$.parameters",
      `${enzymeName} junction overhang${palindromic.length === 1 ? "" : "s"} ${palindromic
        .map((overhang) => JSON.stringify(overhang))
        .join(
          ", ",
        )} are self-complementary, so they can ligate to themselves; the assembly is legal but low fidelity. ${GOLDEN_GATE_FIDELITY_ABSENCE}`,
      "warning",
    ),
  ];
}

/** One insert has two junctions: a repeated or complementary pair is a warning. */
function twoJunctionWarnings(overhangs: readonly string[], enzymeName: string): Diagnostic[] {
  const first = overhangs[0] ?? "";
  const second = overhangs[1] ?? "";
  if (first.length > 0 && second.length > 0 && first !== second) {
    if (reverseComplement(first) === second) {
      return [
        diagnostic(
          `${PREFIX}.complementary-overhangs`,
          "$.parameters",
          `The two ${enzymeName} junction overhangs ${JSON.stringify(first)} and ${JSON.stringify(
            second,
          )} are complementary, so the insert can ligate in either orientation; the requested orientation is still reported. ${GOLDEN_GATE_FIDELITY_ABSENCE}`,
          "warning",
        ),
      ];
    }
    return [];
  }
  if (first.length > 0 && first === second) {
    return [
      diagnostic(
        `${PREFIX}.repeated-overhang`,
        "$.parameters",
        `Both ${enzymeName} junctions use the overhang ${JSON.stringify(
          first,
        )}; the two junctions cannot be distinguished by their cohesive ends. ${GOLDEN_GATE_FIDELITY_ABSENCE}`,
        "warning",
      ),
    ];
  }
  return [];
}

/**
 * Multi-fragment: repeated overhangs were refused before the output was built,
 * so only the cross-junction complementary pairs remain to report.
 */
function crossJunctionWarnings(overhangs: readonly string[], enzymeName: string): Diagnostic[] {
  const warnings: Diagnostic[] = [];
  for (let left = 0; left < overhangs.length; left += 1) {
    for (let right = left + 1; right < overhangs.length; right += 1) {
      const first = overhangs[left] ?? "";
      const second = overhangs[right] ?? "";
      if (first.length === 0 || second.length === 0 || first === second) {
        continue;
      }
      if (reverseComplement(first) === second) {
        warnings.push(
          diagnostic(
            `${PREFIX}.complementary-overhangs`,
            "$.parameters",
            `Junctions ${String(left)} and ${String(right)} use the complementary ${enzymeName} overhangs ${JSON.stringify(
              first,
            )} and ${JSON.stringify(
              second,
            )}, so the two junctions can mispair; the declared order is still reported. ${GOLDEN_GATE_FIDELITY_ABSENCE}`,
            "warning",
          ),
        );
      }
    }
  }
  return warnings;
}

/**
 * One insert after its own region, orientation, cuts and cohesive ends are
 * resolved. `label` is the wording a refusal uses ("insert" for one fragment,
 * "insert fragment 2" and so on for an ordered list).
 */
interface KeptInsert {
  readonly piece: Piece;
  readonly orientation: "forward" | "reverse";
  readonly label: string;
}

/**
 * The product, from the cut geometry: the backbone arc followed by every kept
 * piece in declared order. Each junction is the left cohesive end of the piece
 * that starts there, so the junction list has one entry per piece and repeats
 * the backbone's left end at position 0, exactly as the merged single-insert
 * slice reported its two junctions.
 */
function assemblyOutput(
  backbone: Piece,
  inserts: readonly KeptInsert[],
  enzymeName: string,
): ScienceHandlerResult<GoldenGateAssemblyOutput> {
  const pieces: readonly Piece[] = [backbone, ...inserts.map((insert) => insert.piece)];
  const overhangs = pieces.map((piece) => piece.left.sequence);
  const junctions: GoldenGateAssemblyJunction[] = [];
  let position = 0;
  for (const piece of pieces) {
    junctions.push({ position, overhang: piece.left.sequence });
    position += piece.residues.length;
  }
  const product: GoldenGateAssemblyProduct = {
    residues: pieces.map((piece) => piece.residues).join(""),
    circular: true,
    composition: [
      { fragment: 0, orientation: 1 as const },
      ...inserts.map(
        (insert, index): GoldenGateAssemblyCompositionEntry => ({
          fragment: index + 1,
          orientation: insert.orientation === "reverse" ? -1 : 1,
        }),
      ),
    ],
    junctions,
  };
  return withScienceDiagnostics({ products: [product] }, junctionWarnings(overhangs, enzymeName));
}

/**
 * One insert list entry as the handler reads it: the residues, the topology
 * they were entered with, the orientation to read, and the wording and JSON
 * path its refusals use.
 */
interface InsertSpec {
  readonly residues: string;
  readonly topology: "linear" | "circular";
  readonly orientation: "forward" | "reverse";
  readonly label: string;
  readonly path: string;
}

/**
 * The ordered inserts a request names. The merged single-insert form and the
 * ordered `fragments` list are mutually exclusive; each is refused by name
 * rather than being silently preferred.
 */
function insertSpecs(parameters: GoldenGateAssemblyParameters): readonly InsertSpec[] {
  const single = parameters.insert;
  const list = parameters.fragments;
  if (single !== undefined && list !== undefined) {
    refusal(
      "conflicting-insert-parameters",
      "Golden Gate takes either the single `insert` or an ordered `fragments` list, not both; send one form",
      "$.parameters",
    );
  }
  if (list !== undefined) {
    if (list.length === 0) {
      refusal(
        "empty-fragment-list",
        "The `fragments` list is empty; Golden Gate needs at least one insert fragment in declared order",
        "$.parameters.fragments",
      );
    }
    return list.map((fragment, index) => ({
      residues: fragment.residues,
      topology: fragment.topology,
      orientation: fragment.orientation ?? "forward",
      label: list.length === 1 ? "insert" : `insert fragment ${String(index + 1)}`,
      path: `$.parameters.fragments[${String(index)}]`,
    }));
  }
  if (single === undefined) {
    refusal(
      "no-inserts",
      "Golden Gate needs at least one insert fragment; supply `insert` or a non-empty `fragments` list",
      "$.parameters",
    );
  }
  return [
    {
      residues: single.residues,
      topology: single.topology,
      orientation: parameters.insertOrientation ?? "forward",
      label: "insert",
      path: "$.parameters.insert",
    },
  ];
}

/**
 * Resolve one insert to its kept piece and cohesive ends. A reverse-orientation
 * request is a different substrate, not a reversed product string: the whole
 * molecule is reverse-complemented and the same cut geometry finds the kept
 * piece on it. Reverse-complementing only the kept piece would lose the
 * asymmetric one-base spacer at one end.
 */
/** The insert as the requested orientation sees it: the whole molecule is flipped. */
function orientInsert(
  spec: InsertSpec,
  residues: string,
  sites: readonly ScannedSite[],
  enzyme: EnzymeDefinition,
): { readonly residues: string; readonly sites: readonly ScannedSite[] } {
  if (spec.orientation !== "reverse") {
    return { residues, sites };
  }
  const reversed = reverseComplement(residues);
  return { residues: reversed, sites: scanSites(reversed, "linear", enzyme) };
}

/** The two cuts must bound a non-empty piece with flanks on both sides. */
function insertCutBounds(
  spec: InsertSpec,
  orientedResidues: string,
  sites: readonly ScannedSite[],
  enzyme: EnzymeDefinition,
): { readonly first: number; readonly second: number } {
  requireCutsInRange(sites, orientedResidues.length, "linear", enzyme);
  const first = sites[0]?.cut;
  const second = sites[1]?.cut;
  if (first === undefined || second === undefined) {
    siteCountRefusal("insert", spec.label, `${spec.path}.residues`, sites.length, enzyme.name);
  }
  if (second <= first) {
    refusal(
      "empty-kept-piece",
      `The two ${enzyme.name} cuts on the ${spec.label} are at ${String(first)} and ${String(
        second,
      )}; the piece between them is empty`,
      `${spec.path}.residues`,
    );
  }
  if (first <= 0 || second >= orientedResidues.length) {
    refusal(
      "insert-covers-whole-molecule",
      `The two ${enzyme.name} sites leave no flanking sequence on at least one side of the ${spec.label}'s kept piece (cuts at ${String(
        first,
      )} and ${String(
        second,
      )}), so the insert is not bounded by two sites and nothing can be discarded and ligated`,
      `${spec.path}.residues`,
    );
  }
  return { first, second };
}

/** The single non-empty piece between the two cuts. */
function keptPiece(
  spec: InsertSpec,
  orientedResidues: string,
  sites: readonly ScannedSite[],
  enzyme: EnzymeDefinition,
  firstCut: number,
  secondCut: number,
): Piece {
  const pieces = digestPieces(orientedResidues, "linear", sites, enzyme.name);
  const piece = pieces.find(
    (candidate) =>
      candidate.start === firstCut && candidate.end === secondCut && candidate.residues.length > 0,
  );
  if (piece === undefined) {
    refusal(
      "empty-kept-piece",
      `No non-empty ${spec.label} piece lies between the ${enzyme.name} cuts at ${String(
        firstCut,
      )} and ${String(secondCut)}`,
      `${spec.path}.residues`,
    );
  }
  return piece;
}

function prepareInsert(spec: InsertSpec, enzyme: EnzymeDefinition): KeptInsert {
  const residues = normaliseSequence(
    { residues: spec.residues, topology: spec.topology },
    spec.label,
    spec.path,
  );
  if (spec.topology !== "linear") {
    refusal(
      "circular-insert",
      `The ${spec.label} must be linear: a circular molecule with two sites has two possible kept pieces, so the piece cannot be chosen unambiguously`,
      `${spec.path}.topology`,
    );
  }
  const sites = scanSites(residues, "linear", enzyme);
  if (sites.length !== 2) {
    siteCountRefusal("insert", spec.label, `${spec.path}.residues`, sites.length, enzyme.name);
  }
  const oriented = orientInsert(spec, residues, sites, enzyme);
  if (oriented.sites.length !== 2) {
    siteCountRefusal(
      "insert",
      spec.label,
      `${spec.path}.residues`,
      oriented.sites.length,
      enzyme.name,
    );
  }
  const { first, second } = insertCutBounds(spec, oriented.residues, oriented.sites, enzyme);
  const piece = keptPiece(spec, oriented.residues, oriented.sites, enzyme, first, second);
  return { piece, orientation: spec.orientation, label: spec.label };
}

/** One joined pair in product order, named by the pieces it joins. */
interface Junction {
  readonly index: number;
  readonly leftName: string;
  readonly rightName: string;
  readonly right: DnaEnd;
  readonly left: DnaEnd;
}

/**
 * The junctions a candidate backbone would make with the ordered inserts:
 * vector to fragment 1, fragment N to fragment N+1, and the last fragment back
 * to the vector that closes the circle.
 */
function junctionsOf(backbone: Piece, inserts: readonly KeptInsert[]): readonly Junction[] {
  const count = inserts.length;
  const junctions: Junction[] = [];
  for (let index = 0; index <= count; index += 1) {
    const leftPiece = index === 0 ? backbone : inserts[index - 1]?.piece;
    const rightPiece = index === count ? backbone : inserts[index]?.piece;
    if (leftPiece === undefined || rightPiece === undefined) {
      continue;
    }
    junctions.push({
      index,
      leftName: index === 0 ? "vector" : `fragment ${String(index)}`,
      rightName: index === count ? "vector" : `fragment ${String(index + 1)}`,
      right: leftPiece.right,
      left: rightPiece.left,
    });
  }
  return junctions;
}

function allJunctionsCohesive(backbone: Piece, inserts: readonly KeptInsert[]): boolean {
  return junctionsOf(backbone, inserts).every((junction) =>
    endsCompatible(junction.right, junction.left),
  );
}

/**
 * How far one candidate backbone gets through the junction chain, with the
 * first junction it cannot close. When no arc closes every junction, the arc
 * that fits the most junctions is the one whose refusal is worth naming: it is
 * the closest reading of the requested order, and it tells the user which
 * junction to fix.
 */
function junctionScore(
  backbone: Piece,
  inserts: readonly KeptInsert[],
): { readonly cohesive: number; readonly firstFailure: Junction | undefined } {
  let cohesive = 0;
  let firstFailure: Junction | undefined;
  for (const junction of junctionsOf(backbone, inserts)) {
    if (endsCompatible(junction.right, junction.left)) {
      cohesive += 1;
    } else if (firstFailure === undefined) {
      firstFailure = junction;
    }
  }
  return { cohesive, firstFailure };
}

/**
 * The first junction the closest candidate arc cannot close. When no arc closes
 * every junction, the arc that fits the most junctions is the one whose refusal
 * is worth naming: it is the closest reading of the requested order and tells
 * the user which junction to fix. Ties keep the first arc in cut order.
 */
function closestFirstFailure(
  candidates: readonly Piece[],
  inserts: readonly KeptInsert[],
): Junction | undefined {
  let best: { readonly cohesive: number; readonly failure: Junction | undefined } | undefined;
  for (const candidate of candidates) {
    const score = junctionScore(candidate, inserts);
    if (best === undefined || score.cohesive > best.cohesive) {
      best = { cohesive: score.cohesive, failure: score.firstFailure };
    }
  }
  return best?.failure;
}

/**
 * With more than one insert, two junctions that share an overhang cannot
 * identify the declared order: the same ends would let the fragments ligate
 * the other way round. A repeated overhang is still a legal warning for one
 * insert (where it only mirrors the insert's two ends).
 */
function refuseDuplicateOverhangs(
  backbone: Piece,
  inserts: readonly KeptInsert[],
  enzymeName: string,
): void {
  if (inserts.length < 2) {
    return;
  }
  const overhangs = [
    backbone.left.sequence,
    ...inserts.map((insert) => insert.piece.left.sequence),
  ];
  for (let left = 0; left < overhangs.length; left += 1) {
    for (let right = left + 1; right < overhangs.length; right += 1) {
      const overhang = overhangs[left] ?? "";
      if (overhang.length === 0 || overhang !== overhangs[right]) {
        continue;
      }
      refusal(
        "duplicate-overhang",
        `Junctions ${String(left)} and ${String(right)} both use the ${enzymeName} overhang ${JSON.stringify(
          overhang,
        )}; with more than one insert the fragments could ligate in a different order, so the declared order cannot be guaranteed. ${GOLDEN_GATE_FIDELITY_ABSENCE}`,
        "$.parameters.fragments",
      );
    }
  }
}

/** Exactly one DNA source input: the vector and inserts are parameters. */
function requireGoldenGateSource(inputs: readonly ScienceSequenceInput[]): void {
  if (inputs.length !== 1) {
    refusal(
      "input-count",
      `Golden Gate assembly expects exactly one source sequence input, received ${String(
        inputs.length,
      )}; the vector and inserts are request parameters`,
      "$.inputs",
    );
  }
  const source = inputs[0];
  if (source === undefined || source.molecule !== "dna") {
    refusal(
      "unsupported-molecule",
      `Golden Gate assembly requires a DNA source input, received ${source?.molecule ?? "nothing"}`,
      "$.inputs[0].molecule",
    );
  }
}

/** Golden Gate ligates cohesive ends into a circle; a linear request is refused. */
function requireCircularRequest(parameters: GoldenGateAssemblyParameters): void {
  if ((parameters.circular ?? true) === false) {
    refusal(
      "non-circular-request",
      "Golden Gate ligates cohesive ends into a closed circle; a linear product request is refused instead of returning an unligated fragment",
      "$.parameters.circular",
    );
  }
}

/** The vector arcs whose two cuts leave a cohesive 5' end on both sides. */
function vectorCandidates(
  parameters: GoldenGateAssemblyParameters,
  enzyme: EnzymeDefinition,
): readonly Piece[] {
  const residues = normaliseSequence(parameters.vector, "vector", "$.parameters.vector");
  const sites = scanSites(residues, parameters.vector.topology, enzyme);
  if (sites.length !== 2) {
    siteCountRefusal("vector", "vector", "$.parameters.vector.residues", sites.length, enzyme.name);
  }
  requireCutsInRange(sites, residues.length, parameters.vector.topology, enzyme);
  const pieces = digestPieces(residues, parameters.vector.topology, sites, enzyme.name);
  const candidates = pieces.filter(
    (piece) => piece.left.kind === "5'" && piece.right.kind === "5'",
  );
  if (candidates.length === 0) {
    refusal(
      "vector-cut-out-of-range",
      `The two ${enzyme.name} cuts do not bound a vector piece with cohesive ends; check that both sites are inside the molecule and point away from the region to replace`,
      "$.parameters.vector.residues",
    );
  }
  return candidates;
}

/** The closest reading of the requested order: its first junction that cannot close. */
function incompatibleJunctionMessage(
  inserts: readonly KeptInsert[],
  candidates: readonly Piece[],
): string {
  const firstFailure = closestFirstFailure(candidates, inserts);
  if (firstFailure === undefined) {
    return `No vector arc is cohesive with the ${String(
      inserts.length,
    )} insert fragments. ${GOLDEN_GATE_FIDELITY_ABSENCE}`;
  }
  return `Junction ${String(firstFailure.index)} (${firstFailure.leftName} to ${firstFailure.rightName}) joins ${describeEnd(
    firstFailure.right,
  )} to ${describeEnd(
    firstFailure.left,
  )}; the two cohesive ends must be reverse complements. Check the declared fragment order and each orientation. ${GOLDEN_GATE_FIDELITY_ABSENCE}`;
}

/** No arc closes every junction: name the single-insert case, else the closest arc. */
function refuseNoCohesiveArc(candidates: readonly Piece[], inserts: readonly KeptInsert[]): never {
  const only = inserts.length === 1 ? inserts[0] : undefined;
  if (only !== undefined) {
    refusal(
      "non-complementary-overhangs",
      `No vector arc is cohesive with the ${only.orientation} insert. Vector ends: ${candidates
        .map(describeEnds)
        .join(" or ")}. Insert ends: ${describeEnds(
        only.piece,
      )}. The two junctions must be reverse complements at both ends. ${GOLDEN_GATE_FIDELITY_ABSENCE}`,
      "$.parameters.insert.residues",
    );
  }
  refusal(
    "incompatible-junction",
    incompatibleJunctionMessage(inserts, candidates),
    "$.parameters.fragments",
  );
}

/** Both arcs are cohesive, so the overhangs cannot identify the backbone. */
function refuseAmbiguousBackbone(
  compatible: readonly Piece[],
  inserts: readonly KeptInsert[],
): never {
  const noun = inserts.length === 1 ? "the insert" : `${String(inserts.length)} insert fragments`;
  return refusal(
    "ambiguous-vector-backbone",
    `Both vector arcs are cohesive with ${noun} (${compatible
      .map(describeEnds)
      .join(
        " or ",
      )}); the same overhangs on both sides cannot identify which arc is the backbone. ${GOLDEN_GATE_FIDELITY_ABSENCE}`,
    "$.parameters.vector.residues",
  );
}

/** The one arc cohesive with every junction. */
function requireCompatibleBackbone(
  candidates: readonly Piece[],
  inserts: readonly KeptInsert[],
): Piece {
  const compatible = candidates.filter((candidate) => allJunctionsCohesive(candidate, inserts));
  if (compatible.length === 0) {
    refuseNoCohesiveArc(candidates, inserts);
  }
  if (compatible.length > 1) {
    refuseAmbiguousBackbone(compatible, inserts);
  }
  const backbone = compatible[0];
  if (backbone === undefined) {
    refusal(
      "non-complementary-overhangs",
      `No vector arc is cohesive with the insert. ${GOLDEN_GATE_FIDELITY_ABSENCE}`,
      "$.parameters.vector.residues",
    );
  }
  return backbone;
}

/**
 * Handler for `golden-gate-assembly`.
 *
 * The envelope's one input is the vector (the operation is parameter-complete,
 * exactly as the terminal-homology operations are); its residues are checked for
 * molecule kind only. The vector and every insert travel in the parameters
 * because the frozen core request admits one `inputs` sequence and each
 * molecule needs its own topology.
 */
export function runGoldenGateAssembly(
  parameters: GoldenGateAssemblyParameters,
  inputs: readonly ScienceSequenceInput[],
): ScienceHandlerResult<GoldenGateAssemblyOutput> {
  requireGoldenGateSource(inputs);
  const enzymeName = parameters.enzyme ?? GOLDEN_GATE_DEFAULT_ENZYME;
  const enzyme = normaliseEnzyme(enzymeName);
  requireCircularRequest(parameters);
  const candidates = vectorCandidates(parameters, enzyme);
  const inserts = insertSpecs(parameters).map((spec) => prepareInsert(spec, enzyme));
  const backbone = requireCompatibleBackbone(candidates, inserts);
  refuseDuplicateOverhangs(backbone, inserts, enzyme.name);
  return assemblyOutput(backbone, inserts, enzymeName);
}

/** One site as the wizard displays it. */
export interface GoldenGateSiteView {
  readonly position: number;
  readonly strand: 1 | -1;
  readonly cut: number;
}

export type GoldenGateSiteSummary =
  | {
      readonly ok: true;
      readonly sites: readonly GoldenGateSiteView[];
      /**
       * The arc between the two site starts, when there are exactly two. It is
       * the guide's "Region to replace" reading: site positions, not cuts.
       */
      readonly region: {
        readonly start: number;
        readonly end: number;
        readonly length: number;
      } | null;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

function summaryFailure(error: unknown): {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
} {
  if (error instanceof ScienceHandlerRejection) {
    return { ok: false, code: error.code, message: error.message };
  }
  throw error;
}

function summarySequence(residues: string, label: "vector" | "insert"): string {
  return normaliseSequence({ residues, topology: "linear" }, label, `$.parameters.${label}`);
}

/**
 * The vector's "Region to replace" reading: the arc from the reverse site to
 * the forward site, the stuffer the two outward-facing sites flank. Positions
 * are 0-based starts and the length is the clockwise distance, so a region that
 * crosses the origin stays positive (`start` may be greater than `end`). A
 * vector whose two sites share one strand is not the standard outward pair;
 * fall back to the cut-sorted pair so the summary still names a region instead
 * of returning a negative distance.
 */
function regionBetween(
  sites: readonly GoldenGateSiteView[],
  size: number,
): { readonly start: number; readonly end: number; readonly length: number } | null {
  if (sites.length !== 2) return null;
  const startSite = sites.find((site) => site.strand === -1) ?? sites[0];
  const forwardSite = sites.find((site) => site.strand === 1);
  const endSite = forwardSite !== undefined && forwardSite !== startSite ? forwardSite : sites[1];
  if (startSite === undefined || endSite === undefined) return null;
  return {
    start: startSite.position,
    end: endSite.position,
    length: (((endSite.position - startSite.position) % size) + size) % size,
  };
}

/**
 * The Vector tab's read-only site summary. It never throws: a refusal is
 * returned with the operation's own code so the dialog shows the same wording a
 * run would.
 */
export function goldenGateSiteSummary(
  residues: string,
  topology: "linear" | "circular",
  enzymeName: string,
): GoldenGateSiteSummary {
  try {
    const enzyme = normaliseEnzyme(enzymeName);
    const normalised = summarySequence(residues, "vector");
    const scanned = scanSites(normalised, topology, enzyme);
    requireCutsInRange(scanned, normalised.length, topology, enzyme);
    const sites = scanned.map((site) => ({
      position: site.position,
      strand: site.strand,
      cut: site.cut,
    }));
    return {
      ok: true,
      sites,
      region: regionBetween(sites, normalised.length),
    };
  } catch (error: unknown) {
    return summaryFailure(error);
  }
}

/** The Fragment tab's read-only overhang summary for a linear insert. */
export type GoldenGateInsertSummary =
  | {
      readonly ok: true;
      /** Top-strand sequence at the left cut and its complement. */
      readonly left: string;
      readonly leftComplement: string;
      /** Top-strand sequence at the right cut and its complement. */
      readonly right: string;
      readonly rightComplement: string;
      readonly pieceStart: number;
      readonly pieceEnd: number;
      readonly pieceLength: number;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * The overhang blocks the guide shows on the Fragment tab. Inserts are expected
 * linear; a circular one is refused by name because its kept piece is
 * ambiguous, so a row shows the same refusal a run would.
 */
export function goldenGateInsertSummary(
  residues: string,
  enzymeName: string,
  topology: "linear" | "circular" = "linear",
): GoldenGateInsertSummary {
  try {
    const enzyme = normaliseEnzyme(enzymeName);
    const normalised = summarySequence(residues, "insert");
    if (topology !== "linear") {
      refusal(
        "circular-insert",
        "The insert must be linear: a circular molecule with two sites has two possible kept pieces, so the piece cannot be chosen unambiguously",
        "$.parameters.insert.topology",
      );
    }
    const sites = scanSites(normalised, "linear", enzyme);
    if (sites.length !== 2) {
      siteCountRefusal(
        "insert",
        "insert",
        "$.parameters.insert.residues",
        sites.length,
        enzyme.name,
      );
    }
    requireCutsInRange(sites, normalised.length, "linear", enzyme);
    const first = sites[0];
    const second = sites[1];
    if (first === undefined || second === undefined) {
      siteCountRefusal(
        "insert",
        "insert",
        "$.parameters.insert.residues",
        sites.length,
        enzyme.name,
      );
    }
    if (second.cut <= first.cut) {
      refusal(
        "empty-kept-piece",
        `The two ${enzyme.name} cuts on the insert are at ${String(first.cut)} and ${String(
          second.cut,
        )}; the piece between them is empty`,
        "$.parameters.insert.residues",
      );
    }
    if (first.cut <= 0 || second.cut >= normalised.length) {
      refusal(
        "insert-covers-whole-molecule",
        `The two ${enzyme.name} sites leave no flanking sequence on at least one side of the kept piece (cuts at ${String(
          first.cut,
        )} and ${String(
          second.cut,
        )}), so the insert is not bounded by two sites and nothing can be discarded and ligated`,
        "$.parameters.insert.residues",
      );
    }
    const length = second.cut - first.cut;
    const overhangLength = enzyme.cutRev - enzyme.cutFwd;
    const left = normalised.slice(first.cut, first.cut + overhangLength);
    const right = normalised.slice(second.cut, second.cut + overhangLength);
    return {
      ok: true,
      left,
      leftComplement: reverseComplement(left),
      right,
      rightComplement: reverseComplement(right),
      pieceStart: first.cut,
      pieceEnd: second.cut,
      pieceLength: length,
    };
  } catch (error: unknown) {
    return summaryFailure(error);
  }
}
