/**
 * TA cloning for one prepared linear T-vector and one prepared linear insert.
 *
 * Public TA cloning chemistry uses Taq polymerase's non-templated 3'-A addition
 * to PCR products and a linearized T-vector whose two ends carry 3'-T
 * overhangs. The vector and insert end chemistry is declared explicitly as
 * prepared `DnaEnd` metadata and is never inferred from terminal residues: a
 * right-end 3' overhang is the protruding top strand, so its base is part of
 * the top-strand residues and is refused by name when it disagrees with the
 * declared end.
 *
 * The product is the exact 5'->3' top-strand concatenation of the declared
 * vector and insert residues, circular, with the insert reported in both
 * non-directional orientations (forward then reverse complement) in
 * deterministic order. Flipping the insert swaps its physical ends and
 * reverse-complements the paired region, keeping the old left-end overhang
 * sequence at the new right end. Nothing is trimmed, duplicated,
 * midpoint-inserted or guessed: the prepared residues are the whole product
 * string, and the physical ends are checked with the same compatibility rule as
 * `cloning.endsCompatible`. The chemistry note is
 * `test/fixtures/ta-cloning-chemistry.md`.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { endsCompatible } from "./cloning.js";
import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  TaCloningJunction,
  TaCloningOutput,
  TaCloningParameters,
  TaCloningProduct,
  TaCloningSubstrate,
} from "./operations/ta-cloning-contract.js";
import type { DnaEnd } from "./operations/primitives.js";

const PREFIX = "science.ta-cloning";
const ACGT_ONLY = /^[ACGT]+$/;
const GC_OVERHANG = /[CG]/;

type FragmentRole = "vector" | "insert";
type EndSide = "leftEnd" | "rightEnd";

function refusal(code: string, message: string, path: string): never {
  throw new ScienceHandlerRejection(`${PREFIX}.${code}`, message, path);
}

function describeEnd(end: DnaEnd): string {
  return end.kind === "blunt" ? "blunt" : `${end.kind} ${end.sequence}`;
}

/** Exactly one DNA source input; vector and insert travel as parameters. */
function requireSourceInput(inputs: readonly ScienceSequenceInput[]): void {
  if (inputs.length !== 1) {
    refusal(
      "input-count",
      `TA cloning expects exactly one source sequence input, received ${String(inputs.length)}; the vector and insert travel in the parameters`,
      "$.inputs",
    );
  }
  const source = inputs[0];
  if (source === undefined || source.molecule !== "dna") {
    refusal(
      "unsupported-molecule",
      `TA cloning requires a DNA source input, received ${source?.molecule ?? "nothing"}`,
      "$.inputs[0].molecule",
    );
  }
}

/** Prepared residues: a linear molecule with non-empty ACGT DNA. */
function preparedResidues(substrate: TaCloningSubstrate, role: FragmentRole, path: string): string {
  if (substrate.topology === "circular") {
    refusal(
      `circular-${role}`,
      `The ${role} must be a prepared linear fragment, received a raw circular molecule`,
      `${path}.topology`,
    );
  }
  if (substrate.topology !== "linear") {
    refusal(
      "invalid-topology",
      `The ${role} topology must be linear, received ${JSON.stringify(substrate.topology)}`,
      `${path}.topology`,
    );
  }
  const residues = substrate.residues.toUpperCase();
  if (residues.length === 0) {
    refusal(`empty-${role}`, `The ${role} has no residues`, `${path}.residues`);
  }
  if (!ACGT_ONLY.test(residues)) {
    refusal(
      `invalid-residues-${role}`,
      `The ${role} residues must be non-empty ACGT DNA`,
      `${path}.residues`,
    );
  }
  return residues;
}

/** Each physical end must be a cohesive 3' overhang, not blunt or 5'. */
function requireCohesiveEnd(end: DnaEnd, role: FragmentRole, side: EndSide, path: string): void {
  if (end.kind === "blunt") {
    refusal(
      `blunt-${role}-end`,
      `The ${role} ${side} is blunt; TA cloning requires a 3'-${role === "vector" ? "T" : "A"} overhang`,
      `${path}.${side}`,
    );
  }
  if (end.kind !== "3'") {
    refusal(
      `${role}-end-polarity`,
      `The ${role} ${side} is a ${end.kind} end; TA cloning requires 3' overhangs`,
      `${path}.${side}`,
    );
  }
}

/** Both ends of one substrate must be the same prepared cohesive end. */
function requireUniformEnds(substrate: TaCloningSubstrate, role: FragmentRole, path: string): void {
  requireCohesiveEnd(substrate.leftEnd, role, "leftEnd", path);
  requireCohesiveEnd(substrate.rightEnd, role, "rightEnd", path);
  if (
    substrate.leftEnd.kind !== substrate.rightEnd.kind ||
    substrate.leftEnd.sequence !== substrate.rightEnd.sequence
  ) {
    refusal(
      `mixed-${role}-ends`,
      `The ${role} ends are ambiguous and mixed: left ${describeEnd(substrate.leftEnd)} and right ${describeEnd(substrate.rightEnd)}; both ends must be the same 3' overhang`,
      path,
    );
  }
}

/** The declared vector and insert ends must be the TA 3'-T / 3'-A pair. */
function requireTaChemistry(vectorEnd: string, insertEnd: string): void {
  if (vectorEnd === "A" && insertEnd === "T") {
    refusal(
      "roles-swapped",
      "The vector carries 3'-A insert ends and the insert carries 3'-T vector ends; correct the declared fragment roles or swap vector and insert",
      "$.parameters",
    );
  }
  if (GC_OVERHANG.test(vectorEnd) || GC_OVERHANG.test(insertEnd)) {
    refusal(
      "cross-chemistry",
      `TA cloning requires a 3'-T vector and a 3'-A insert; vector ${JSON.stringify(vectorEnd)} and insert ${JSON.stringify(insertEnd)} carry C/G overhang chemistry`,
      "$.parameters",
    );
  }
  if (vectorEnd !== "T") {
    refusal(
      "vector-end-letter",
      `Both vector ends must be 3'-T for TA cloning, received 3'-${vectorEnd}`,
      "$.parameters.vector.leftEnd",
    );
  }
  if (insertEnd !== "A") {
    refusal(
      "insert-end-letter",
      `Both insert ends must be 3'-A for TA cloning, received 3'-${insertEnd}`,
      "$.parameters.insert.leftEnd",
    );
  }
}

/** The physical top strand carries a right-end 3' overhang as its suffix. */
function requireOverhangResidues(
  substrate: TaCloningSubstrate,
  residues: string,
  role: FragmentRole,
  path: string,
): void {
  if (substrate.rightEnd.kind !== "3'" || residues.endsWith(substrate.rightEnd.sequence)) {
    return;
  }
  refusal(
    "terminal-end-mismatch",
    `The ${role} residues must end with ${JSON.stringify(
      substrate.rightEnd.sequence,
    )} to match its declared right ${describeEnd(
      substrate.rightEnd,
    )}; received ${JSON.stringify(residues)}`,
    `${path}.residues`,
  );
}

interface OrientedInsert {
  readonly residues: string;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
}

/**
 * A reverse orientation is the physical opposite strand: swap the ends,
 * reverse-complement the paired region and retain the old left-end overhang
 * sequence at the new right end.
 */
function orientInsert(
  insert: TaCloningSubstrate,
  residues: string,
  orientation: 1 | -1,
): OrientedInsert {
  if (orientation === 1) {
    return { residues, leftEnd: insert.leftEnd, rightEnd: insert.rightEnd };
  }
  const suffix = insert.rightEnd.kind === "3'" ? insert.rightEnd.sequence.length : 0;
  const prefix = insert.leftEnd.kind === "5'" ? insert.leftEnd.sequence.length : 0;
  const paired = residues.slice(prefix, residues.length - suffix);
  const head = insert.rightEnd.kind === "5'" ? insert.rightEnd.sequence : "";
  const tail = insert.leftEnd.kind === "3'" ? insert.leftEnd.sequence : "";
  return {
    residues: head + reverseComplement(paired) + tail,
    leftEnd: insert.rightEnd,
    rightEnd: insert.leftEnd,
  };
}

/** Validate one join with the shared physical-end convention and describe it. */
function validatedJoin(
  leftEnd: DnaEnd,
  rightEnd: DnaEnd,
  offset: number,
  leftFragment: 0 | 1,
  rightFragment: 0 | 1,
  closing: boolean,
  path: string,
): TaCloningJunction {
  if (!endsCompatible(leftEnd, rightEnd)) {
    refusal(
      "incompatible-join",
      `The join at offset ${String(offset)} connects ${describeEnd(leftEnd)} to ${describeEnd(rightEnd)}; both joins must be reverse-complementary 3' ends`,
      path,
    );
  }
  return { offset, leftFragment, rightFragment, leftEnd, rightEnd, closing };
}

function productForOrientation(
  vector: TaCloningSubstrate,
  vectorResidues: string,
  insert: TaCloningSubstrate,
  insertResidues: string,
  orientation: 1 | -1,
): TaCloningProduct {
  const oriented = orientInsert(insert, insertResidues, orientation);
  const vectorToInsert = validatedJoin(
    vector.rightEnd,
    oriented.leftEnd,
    vectorResidues.length,
    0,
    1,
    false,
    "$.parameters.vector.rightEnd",
  );
  const insertToVector = validatedJoin(
    oriented.rightEnd,
    vector.leftEnd,
    0,
    1,
    0,
    true,
    "$.parameters.insert.rightEnd",
  );
  const residues = vectorResidues + oriented.residues;
  return {
    residues,
    length: residues.length,
    topology: "circular",
    circular: true,
    composition: [
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation },
    ],
    junctions: [vectorToInsert, insertToVector],
  };
}

/**
 * Handler for `ta-cloning`: validates prepared ends, then returns the exact
 * circular product for the forward insert and for its reverse complement.
 */
export function runTaCloning(
  parameters: TaCloningParameters,
  inputs: readonly ScienceSequenceInput[],
): TaCloningOutput {
  requireSourceInput(inputs);
  const vectorResidues = preparedResidues(parameters.vector, "vector", "$.parameters.vector");
  const insertResidues = preparedResidues(parameters.insert, "insert", "$.parameters.insert");
  requireUniformEnds(parameters.vector, "vector", "$.parameters.vector");
  requireUniformEnds(parameters.insert, "insert", "$.parameters.insert");
  requireTaChemistry(parameters.vector.leftEnd.sequence, parameters.insert.leftEnd.sequence);
  requireOverhangResidues(parameters.vector, vectorResidues, "vector", "$.parameters.vector");
  requireOverhangResidues(parameters.insert, insertResidues, "insert", "$.parameters.insert");
  return {
    products: [
      productForOrientation(
        parameters.vector,
        vectorResidues,
        parameters.insert,
        insertResidues,
        1,
      ),
      productForOrientation(
        parameters.vector,
        vectorResidues,
        parameters.insert,
        insertResidues,
        -1,
      ),
    ],
  };
}
