/**
 * GC cloning handler: explicit prepared 3'-C vector and 3'-G insert ends,
 * exact circular products in both insert orientations.
 *
 * The chemistry is independently sourced from public Lucigen/GC cloning
 * documentation (see `packages/science/test/fixtures/gc-cloning-chemistry.md`):
 * a linearized vector carries 3'-C overhangs and a prepared insert carries
 * 3'-G overhangs. Ends are never inferred from terminal residue letters: the
 * declared chemistry is checked explicitly, and a right-end 3' overhang base
 * on the top strand must be present as the residues suffix or the inconsistent
 * preparation is refused by name. No base is trimmed, duplicated, added at a
 * midpoint or guessed. Both products are the exact top-strand concatenation of
 * the prepared residues, circular, ordered forward then reverse, with the
 * validated declared ends at both joins. A reverse insert swaps its physical
 * ends, reverse-complements the paired region and keeps the old left-end
 * overhang sequence at the new right end. No homology, Tm or overlap fields are
 * produced.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { endsCompatible } from "./cloning.js";
import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  GcCloningCompositionEntry,
  GcCloningFragment,
  GcCloningJunction,
  GcCloningOutput,
  GcCloningParameters,
  GcCloningProduct,
} from "./operations/gc-cloning-contract.js";
import type { DnaEnd } from "./operations/primitives.js";

const PREFIX = "science.gc-cloning";
const ACGT_ONLY = /^[ACGT]+$/;

function refusal(code: string, message: string, path: string): never {
  throw new ScienceHandlerRejection(`${PREFIX}.${code}`, message, path);
}

function describeEnd(end: DnaEnd): string {
  return end.kind === "blunt" ? "blunt" : `${end.kind} ${end.sequence}`;
}

/** Exactly one DNA source input; the prepared vector and insert are parameters. */
function requireGcSource(inputs: readonly ScienceSequenceInput[]): void {
  if (inputs.length !== 1) {
    refusal(
      "input-count",
      `GC cloning expects exactly one DNA source input, received ${String(
        inputs.length,
      )}; the prepared vector and insert are request parameters`,
      "$.inputs",
    );
  }
  const source = inputs[0];
  if (source === undefined || source.molecule !== "dna") {
    refusal(
      "unsupported-molecule",
      `GC cloning requires a DNA source input, received ${source?.molecule ?? "nothing"}`,
      "$.inputs[0].molecule",
    );
  }
}

function normaliseResidues(residues: string, label: string, path: string): string {
  const upper = residues.toUpperCase();
  if (upper.length === 0) {
    refusal(
      "empty-sequence",
      `The ${label} has no residues; GC cloning needs a prepared sequence to concatenate`,
      `${path}.residues`,
    );
  }
  if (!ACGT_ONLY.test(upper)) {
    const offending = [...upper].findIndex((base) => !"ACGT".includes(base));
    refusal(
      "non-acgt-residue",
      `The ${label} contains ${JSON.stringify(
        upper[offending] ?? "?",
      )} at position ${String(offending)}; GC cloning is defined only over A/C/G/T residues`,
      `${path}.residues`,
    );
  }
  return upper;
}

function requireEndShape(end: DnaEnd, label: string, path: string): void {
  if (end.kind === "blunt") {
    refusal(
      "blunt-end",
      `The ${label} is blunt; GC cloning requires prepared 3' overhangs, not blunt ends`,
      path,
    );
  }
  if (end.kind !== "3'") {
    refusal(
      "wrong-end-polarity",
      `The ${label} is a ${end.kind} end; GC cloning requires a 3' overhang at both ends`,
      path,
    );
  }
  if (!ACGT_ONLY.test(end.sequence)) {
    refusal(
      "invalid-end-sequence",
      `The ${label} overhang ${JSON.stringify(end.sequence)} is not an A/C/G/T sequence`,
      path,
    );
  }
  if (end.sequence.length !== 1) {
    refusal(
      "wrong-overhang-length",
      `The ${label} 3' overhang ${JSON.stringify(
        end.sequence,
      )} has ${String(end.sequence.length)} bases; GC cloning requires a single-base 3' overhang`,
      path,
    );
  }
}

interface PreparedFragment {
  readonly residues: string;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
}

function prepareFragment(
  fragment: GcCloningFragment,
  role: "vector" | "insert",
  path: string,
): PreparedFragment {
  if (fragment.topology !== "linear") {
    refusal(
      "circular-input",
      `The ${role} must be a prepared linear fragment; received topology ${JSON.stringify(
        fragment.topology,
      )}. GC cloning does not open a circular raw molecule`,
      `${path}.topology`,
    );
  }
  const residues = normaliseResidues(fragment.residues, role, path);
  requireEndShape(fragment.leftEnd, `${role} left end`, `${path}.leftEnd`);
  requireEndShape(fragment.rightEnd, `${role} right end`, `${path}.rightEnd`);
  return { residues, leftEnd: fragment.leftEnd, rightEnd: fragment.rightEnd };
}

/**
 * Require the independent GC chemistry: vector ends both 3'-C and insert ends
 * both 3'-G. Mixed ends, swapped roles, TA-style ends and wrong letters are
 * refused by name rather than inferred from terminal residue letters.
 */
function uniformEndBase(
  fragment: PreparedFragment,
  role: "vector" | "insert",
  path: string,
  expected: "C" | "G",
): string {
  const left = fragment.leftEnd.sequence;
  const right = fragment.rightEnd.sequence;
  if (left !== right) {
    refusal(
      "mixed-chemistry",
      `The ${role} ends mix 3'-${left} and 3'-${right}; both ${role} ends must be the GC 3'-${expected} overhang`,
      path,
    );
  }
  return left;
}

function isTaPair(vectorBase: string, insertBase: string): boolean {
  return (vectorBase === "T" && insertBase === "A") || (vectorBase === "A" && insertBase === "T");
}

function requireGcEndPair(vectorBase: string, insertBase: string): void {
  if (vectorBase === "C" && insertBase === "G") {
    return;
  }
  if (vectorBase === "G" && insertBase === "C") {
    refusal(
      "swapped-roles",
      "The vector carries 3'-G ends and the insert 3'-C ends; GC cloning requires vector 3'-C and insert 3'-G, so the roles are reversed",
      "$.parameters",
    );
  }
  if (isTaPair(vectorBase, insertBase)) {
    refusal(
      "cross-chemistry",
      "The declared ends are TA cloning ends (3'-T vector, 3'-A insert), not GC cloning ends (3'-C vector, 3'-G insert)",
      "$.parameters",
    );
  }
  if (vectorBase !== "C") {
    refusal(
      "wrong-vector-end",
      `The vector ends must be 3'-C overhangs for GC cloning, found 3'-${vectorBase}`,
      "$.parameters.vector.leftEnd",
    );
  }
  refusal(
    "wrong-insert-end",
    `The insert ends must be 3'-G overhangs for GC cloning, found 3'-${insertBase}`,
    "$.parameters.insert.leftEnd",
  );
}

function requireGcChemistry(vector: PreparedFragment, insert: PreparedFragment): void {
  const vectorBase = uniformEndBase(vector, "vector", "$.parameters.vector", "C");
  const insertBase = uniformEndBase(insert, "insert", "$.parameters.insert", "G");
  requireGcEndPair(vectorBase, insertBase);
}

/** The physical top strand carries a right-end 3' overhang as its suffix. */
function requireOverhangResidues(
  fragment: PreparedFragment,
  role: "vector" | "insert",
  path: string,
): void {
  if (fragment.rightEnd.kind !== "3'" || fragment.residues.endsWith(fragment.rightEnd.sequence)) {
    return;
  }
  refusal(
    "terminal-end-mismatch",
    `The ${role} residues must end with ${JSON.stringify(
      fragment.rightEnd.sequence,
    )} to match its declared right ${describeEnd(
      fragment.rightEnd,
    )}; received ${JSON.stringify(fragment.residues)}`,
    `${path}.residues`,
  );
}

interface OrientedInsert {
  readonly residues: string;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
  readonly orientation: 1 | -1;
}

/**
 * A reverse orientation is the physical opposite strand: swap the ends,
 * reverse-complement the paired region and retain the old left-end overhang
 * sequence at the new right end.
 */
function orientInsert(insert: PreparedFragment, orientation: 1 | -1): OrientedInsert {
  if (orientation === 1) {
    return {
      residues: insert.residues,
      leftEnd: insert.leftEnd,
      rightEnd: insert.rightEnd,
      orientation,
    };
  }
  const suffix = insert.rightEnd.kind === "3'" ? insert.rightEnd.sequence.length : 0;
  const prefix = insert.leftEnd.kind === "5'" ? insert.leftEnd.sequence.length : 0;
  const paired = insert.residues.slice(prefix, insert.residues.length - suffix);
  const head = insert.rightEnd.kind === "5'" ? insert.rightEnd.sequence : "";
  const tail = insert.leftEnd.kind === "3'" ? insert.leftEnd.sequence : "";
  return {
    residues: head + reverseComplement(paired) + tail,
    leftEnd: insert.rightEnd,
    rightEnd: insert.leftEnd,
    orientation,
  };
}

function requireCompatibleJoin(
  leftName: string,
  rightName: string,
  leftEnd: DnaEnd,
  rightEnd: DnaEnd,
): void {
  if (!endsCompatible(leftEnd, rightEnd)) {
    refusal(
      "incompatible-ends",
      `The join from the ${leftName} right end (${describeEnd(
        leftEnd,
      )}) to the ${rightName} left end (${describeEnd(
        rightEnd,
      )}) is not cohesive: ends must share a kind and be reverse complements`,
      "$.parameters",
    );
  }
}

function productOf(vector: PreparedFragment, insert: OrientedInsert): GcCloningProduct {
  requireCompatibleJoin("vector", "insert", vector.rightEnd, insert.leftEnd);
  requireCompatibleJoin("insert", "vector", insert.rightEnd, vector.leftEnd);
  const residues = vector.residues + insert.residues;
  const composition: readonly GcCloningCompositionEntry[] = [
    { fragment: 0, orientation: 1 },
    { fragment: 1, orientation: insert.orientation },
  ];
  const junctions: readonly GcCloningJunction[] = [
    {
      position: 0,
      leftEnd: insert.rightEnd,
      rightEnd: vector.leftEnd,
      closing: true,
    },
    {
      position: vector.residues.length,
      leftEnd: vector.rightEnd,
      rightEnd: insert.leftEnd,
      closing: false,
    },
  ];
  return {
    residues,
    length: residues.length,
    topology: "circular",
    circular: true,
    composition,
    junctions,
  };
}

/**
 * Handler for `gc-cloning`. The request carries one DNA source input and the
 * parameters carry the explicitly prepared vector and insert. Both insert
 * orientations are always returned, forward then reverse, even when a
 * symmetric insert makes the two residue strings identical.
 */
export function runGcCloning(
  parameters: GcCloningParameters,
  inputs: readonly ScienceSequenceInput[],
): GcCloningOutput {
  requireGcSource(inputs);
  const vector = prepareFragment(parameters.vector, "vector", "$.parameters.vector");
  const insert = prepareFragment(parameters.insert, "insert", "$.parameters.insert");
  requireGcChemistry(vector, insert);
  requireOverhangResidues(vector, "vector", "$.parameters.vector");
  requireOverhangResidues(insert, "insert", "$.parameters.insert");
  return {
    products: [
      productOf(vector, orientInsert(insert, 1)),
      productOf(vector, orientInsert(insert, -1)),
    ],
  };
}
