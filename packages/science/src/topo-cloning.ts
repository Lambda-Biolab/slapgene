/**
 * TOPO cloning science handlers: TA, blunt and directional.
 *
 * Every substrate is an explicitly prepared linear fragment
 * `{ residues, topology: "linear", leftEnd, rightEnd }`. The mode rules are
 * distinct and never inferred from terminal letters:
 * - TA TOPO needs both vector ends declared 3'-T and both insert ends 3'-A;
 *   each top strand carries its right-end 3' overhang base as a suffix.
 * - Blunt TOPO needs all four ends declared blunt.
 * - Directional TOPO needs the vector's 5'-GGTG overhang at rightEnd paired
 *   with the insert's 5'-CACC extension at leftEnd, blunt ends at the other
 *   join, and returns only the forward product; the insert top strand carries
 *   its CACC prefix once.
 *
 * Each product is the exact top-strand concatenation of the prepared vector and
 * oriented insert residues, circular, with no trimming, duplication, midpoint
 * insertion or guessed bases. A reversed non-directional insert swaps its
 * physical ends, reverse-complements the paired region and retains the old
 * left-end overhang sequence at the new right end. The joins are validated
 * with `endsCompatible`, so the 5'-GGTG vector overhang is confirmed
 * complementary to 5'-CACC rather than copying the legacy "GTGG" string or
 * double-counting CACC/GTGG.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { endsCompatible } from "./cloning.js";
import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type { DnaEnd } from "./operations/primitives.js";
import type {
  TopoBluntCloningOutput,
  TopoBluntCloningParameters,
  TopoCloningJunction,
  TopoCloningProduct,
  TopoDirectionalCloningOutput,
  TopoDirectionalCloningParameters,
  TopoPreparedFragment,
  TopoTaCloningOutput,
  TopoTaCloningParameters,
} from "./operations/topo-cloning-contract.js";

const PREFIX_TA = "science.topo-ta-cloning";
const PREFIX_BLUNT = "science.topo-blunt-cloning";
const PREFIX_DIRECTIONAL = "science.topo-directional-cloning";

const TA_VECTOR_END: DnaEnd = { kind: "3'", sequence: "T" };
const TA_INSERT_END: DnaEnd = { kind: "3'", sequence: "A" };
const CACC_END: DnaEnd = { kind: "5'", sequence: "CACC" };
const VECTOR_OVERHANG_END: DnaEnd = { kind: "5'", sequence: "GGTG" };

const ACGT_ONLY = /^[ACGT]+$/;

type FragmentLabel = "vector" | "insert";
type EndSide = "leftEnd" | "rightEnd";

interface PreparedMolecule {
  readonly residues: string;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
}

function refusal(prefix: string, code: string, message: string, path: string): never {
  throw new ScienceHandlerRejection(`${prefix}.${code}`, message, path);
}

function sameEnd(left: DnaEnd, right: DnaEnd): boolean {
  return left.kind === right.kind && left.sequence === right.sequence;
}

function endLabel(end: DnaEnd): string {
  return end.kind === "blunt" ? "blunt" : `${end.kind} ${JSON.stringify(end.sequence)}`;
}

function normaliseFragment(
  fragment: TopoPreparedFragment,
  label: FragmentLabel,
  prefix: string,
  path: string,
): PreparedMolecule {
  if (fragment.topology !== "linear") {
    refusal(
      prefix,
      `circular-${label}`,
      `The ${label} must be a prepared linear fragment; a circular raw molecule is refused`,
      `${path}.topology`,
    );
  }
  const residues = fragment.residues.toUpperCase();
  if (residues.length === 0) {
    refusal(prefix, "empty-residues", `The ${label} has no residues`, `${path}.residues`);
  }
  if (!ACGT_ONLY.test(residues)) {
    const offending = [...residues].findIndex((base) => !"ACGT".includes(base));
    refusal(
      prefix,
      "non-acgt-residue",
      `The ${label} contains ${JSON.stringify(
        residues[offending] ?? "?",
      )} at position ${String(offending)}; TOPO end chemistry is defined only over A/C/G/T`,
      `${path}.residues`,
    );
  }
  return { residues, leftEnd: fragment.leftEnd, rightEnd: fragment.rightEnd };
}

function requireTaEnd(
  end: DnaEnd,
  expected: DnaEnd,
  label: FragmentLabel,
  side: EndSide,
  prefix: string,
  path: string,
): void {
  if (sameEnd(end, expected)) {
    return;
  }
  if (end.kind !== expected.kind) {
    refusal(
      prefix,
      `${label}-end-kind`,
      `TA TOPO requires both ${label} ends to be ${endLabel(expected)}; ${path}.${side} is ${endLabel(end)}`,
      `${path}.${side}`,
    );
  }
  refusal(
    prefix,
    `${label}-end-sequence`,
    `TA TOPO requires both ${label} ends to carry ${JSON.stringify(
      expected.sequence,
    )} on a ${expected.kind} overhang; ${path}.${side} is ${endLabel(end)}`,
    `${path}.${side}`,
  );
}

function requireTaEnds(
  fragment: PreparedMolecule,
  label: FragmentLabel,
  expected: DnaEnd,
  prefix: string,
  path: string,
): void {
  requireTaEnd(fragment.leftEnd, expected, label, "leftEnd", prefix, path);
  requireTaEnd(fragment.rightEnd, expected, label, "rightEnd", prefix, path);
}

function requireBluntEnd(
  end: DnaEnd,
  label: FragmentLabel,
  side: EndSide,
  prefix: string,
  path: string,
): void {
  if (end.kind === "blunt") {
    return;
  }
  refusal(
    prefix,
    `${label}-cohesive-end`,
    `Blunt TOPO requires every end to be blunt; ${label}.${side} is ${endLabel(end)}`,
    `${path}.${side}`,
  );
}

function requireBluntEnds(
  fragment: PreparedMolecule,
  label: FragmentLabel,
  prefix: string,
  path: string,
): void {
  requireBluntEnd(fragment.leftEnd, label, "leftEnd", prefix, path);
  requireBluntEnd(fragment.rightEnd, label, "rightEnd", prefix, path);
}

function requireDirectionalVector(fragment: PreparedMolecule, prefix: string): void {
  const path = "$.parameters.vector";
  if (fragment.leftEnd.kind !== "blunt") {
    refusal(
      prefix,
      "vector-overhang-end",
      `Directional TOPO requires vector.leftEnd to be blunt and the 5-prime GGTG overhang at vector.rightEnd; vector.leftEnd is ${endLabel(
        fragment.leftEnd,
      )}`,
      `${path}.leftEnd`,
    );
  }
  if (fragment.rightEnd.kind === "blunt") {
    refusal(
      prefix,
      "undeclared-prep",
      "Directional TOPO requires the vector to declare the 5-prime GGTG overhang that pairs with insert CACC; vector.rightEnd is blunt",
      `${path}.rightEnd`,
    );
  }
  if (!sameEnd(fragment.rightEnd, VECTOR_OVERHANG_END)) {
    refusal(
      prefix,
      "vector-overhang",
      `Directional TOPO requires vector.rightEnd to be a 5-prime GGTG overhang whose reverse complement is CACC; received ${endLabel(
        fragment.rightEnd,
      )}. A literal 5-prime GTGG overhang is not the DnaEnd representation and is refused`,
      `${path}.rightEnd`,
    );
  }
}

function requireDirectionalInsert(fragment: PreparedMolecule, prefix: string): void {
  const path = "$.parameters.insert";
  const caccAtRight = sameEnd(fragment.rightEnd, CACC_END);
  if (caccAtRight && !sameEnd(fragment.leftEnd, CACC_END)) {
    refusal(
      prefix,
      "reversed-orientation",
      `Directional TOPO accepts only the forward insert orientation: CACC must be at insert.leftEnd, not insert.rightEnd; received ${endLabel(
        fragment.leftEnd,
      )} / ${endLabel(fragment.rightEnd)}`,
      `${path}.rightEnd`,
    );
  }
  if (fragment.leftEnd.kind === "blunt") {
    refusal(
      prefix,
      "missing-cacc",
      "Directional TOPO requires insert.leftEnd to be a 5-prime CACC extension; insert.leftEnd is blunt",
      `${path}.leftEnd`,
    );
  }
  if (fragment.leftEnd.kind !== "5'" || fragment.leftEnd.sequence !== "CACC") {
    refusal(
      prefix,
      "insert-cacc-end",
      `Directional TOPO requires insert.leftEnd to be a 5-prime CACC extension; received ${endLabel(
        fragment.leftEnd,
      )}`,
      `${path}.leftEnd`,
    );
  }
  if (fragment.rightEnd.kind !== "blunt") {
    refusal(
      prefix,
      "insert-other-end",
      `Directional TOPO requires insert.rightEnd to be blunt; received ${endLabel(
        fragment.rightEnd,
      )}`,
      `${path}.rightEnd`,
    );
  }
}

function requireCompatibleJoins(
  vector: PreparedMolecule,
  insertLeftEnd: DnaEnd,
  insertRightEnd: DnaEnd,
  prefix: string,
): void {
  if (!endsCompatible(vector.rightEnd, insertLeftEnd)) {
    refusal(
      prefix,
      "incompatible-junction",
      `The vector right end ${endLabel(vector.rightEnd)} cannot join the insert left end ${endLabel(
        insertLeftEnd,
      )}; TOPO ends must be the same kind and reverse complements`,
      "$.parameters.insert.leftEnd",
    );
  }
  if (!endsCompatible(insertRightEnd, vector.leftEnd)) {
    refusal(
      prefix,
      "incompatible-junction",
      `The insert right end ${endLabel(
        insertRightEnd,
      )} cannot close the circle to the vector left end ${endLabel(
        vector.leftEnd,
      )}; TOPO ends must be the same kind and reverse complements`,
      "$.parameters.insert.rightEnd",
    );
  }
}

interface OrientedInsert {
  readonly residues: string;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
}

function orientInsert(insert: PreparedMolecule, orientation: 1 | -1): OrientedInsert {
  if (orientation === 1) {
    return { residues: insert.residues, leftEnd: insert.leftEnd, rightEnd: insert.rightEnd };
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
  };
}

function requireRightOverhangSuffix(
  fragment: PreparedMolecule,
  expected: string,
  label: FragmentLabel,
  prefix: string,
  path: string,
): void {
  if (fragment.rightEnd.kind !== "3'" || fragment.residues.endsWith(expected)) {
    return;
  }
  refusal(
    prefix,
    "terminal-end-mismatch",
    `The ${label} residues must end with ${JSON.stringify(
      expected,
    )} to match its declared right ${endLabel(fragment.rightEnd)}; received ${JSON.stringify(
      fragment.residues,
    )}`,
    `${path}.residues`,
  );
}

function requireLeftOverhangPrefix(
  fragment: PreparedMolecule,
  expected: string,
  label: FragmentLabel,
  prefix: string,
  path: string,
): void {
  if (fragment.leftEnd.kind !== "5'" || fragment.residues.startsWith(expected)) {
    return;
  }
  refusal(
    prefix,
    "terminal-end-mismatch",
    `The ${label} residues must start with ${JSON.stringify(
      expected,
    )} to match its declared left ${endLabel(fragment.leftEnd)}; received ${JSON.stringify(
      fragment.residues,
    )}`,
    `${path}.residues`,
  );
}

function topoProduct(
  vector: PreparedMolecule,
  insert: PreparedMolecule,
  orientation: 1 | -1,
  prefix: string,
): TopoCloningProduct {
  const oriented = orientInsert(insert, orientation);
  requireCompatibleJoins(vector, oriented.leftEnd, oriented.rightEnd, prefix);
  const residues = `${vector.residues}${oriented.residues}`;
  const junctions: readonly TopoCloningJunction[] = [
    { position: 0, leftEnd: oriented.rightEnd, rightEnd: vector.leftEnd },
    {
      position: vector.residues.length,
      leftEnd: vector.rightEnd,
      rightEnd: oriented.leftEnd,
    },
  ];
  return {
    residues,
    length: residues.length,
    topology: "circular",
    circular: true,
    composition: [
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation },
    ],
    junctions,
  };
}

function requireTopoSource(inputs: readonly ScienceSequenceInput[], prefix: string): void {
  if (inputs.length !== 1) {
    refusal(
      prefix,
      "input-count",
      `TOPO cloning expects exactly one DNA source sequence input, received ${String(inputs.length)}; the vector and insert are request parameters`,
      "$.inputs",
    );
  }
  const source = inputs[0];
  if (source === undefined || source.molecule !== "dna") {
    refusal(
      prefix,
      "unsupported-molecule",
      `TOPO cloning requires a DNA source input, received ${source?.molecule ?? "nothing"}`,
      "$.inputs[0].molecule",
    );
  }
}

function normalisePair(
  parameters: TopoTaCloningParameters,
  prefix: string,
): { readonly vector: PreparedMolecule; readonly insert: PreparedMolecule } {
  return {
    vector: normaliseFragment(parameters.vector, "vector", prefix, "$.parameters.vector"),
    insert: normaliseFragment(parameters.insert, "insert", prefix, "$.parameters.insert"),
  };
}

/** TA TOPO: both vector ends 3'-T, both insert ends 3'-A, both insert orientations. */
export function runTopoTaCloning(
  parameters: TopoTaCloningParameters,
  inputs: readonly ScienceSequenceInput[],
): TopoTaCloningOutput {
  requireTopoSource(inputs, PREFIX_TA);
  const { vector, insert } = normalisePair(parameters, PREFIX_TA);
  requireTaEnds(vector, "vector", TA_VECTOR_END, PREFIX_TA, "$.parameters.vector");
  requireTaEnds(insert, "insert", TA_INSERT_END, PREFIX_TA, "$.parameters.insert");
  requireRightOverhangSuffix(
    vector,
    TA_VECTOR_END.sequence,
    "vector",
    PREFIX_TA,
    "$.parameters.vector",
  );
  requireRightOverhangSuffix(
    insert,
    TA_INSERT_END.sequence,
    "insert",
    PREFIX_TA,
    "$.parameters.insert",
  );
  return {
    products: [
      topoProduct(vector, insert, 1, PREFIX_TA),
      topoProduct(vector, insert, -1, PREFIX_TA),
    ],
  };
}

/** Blunt TOPO: every end blunt, both insert orientations. */
export function runTopoBluntCloning(
  parameters: TopoBluntCloningParameters,
  inputs: readonly ScienceSequenceInput[],
): TopoBluntCloningOutput {
  requireTopoSource(inputs, PREFIX_BLUNT);
  const { vector, insert } = normalisePair(parameters, PREFIX_BLUNT);
  requireBluntEnds(vector, "vector", PREFIX_BLUNT, "$.parameters.vector");
  requireBluntEnds(insert, "insert", PREFIX_BLUNT, "$.parameters.insert");
  return {
    products: [
      topoProduct(vector, insert, 1, PREFIX_BLUNT),
      topoProduct(vector, insert, -1, PREFIX_BLUNT),
    ],
  };
}

/** Directional TOPO: one forward product only, CACC retained in the insert. */
export function runTopoDirectionalCloning(
  parameters: TopoDirectionalCloningParameters,
  inputs: readonly ScienceSequenceInput[],
): TopoDirectionalCloningOutput {
  requireTopoSource(inputs, PREFIX_DIRECTIONAL);
  const { vector, insert } = normalisePair(parameters, PREFIX_DIRECTIONAL);
  requireDirectionalVector(vector, PREFIX_DIRECTIONAL);
  requireDirectionalInsert(insert, PREFIX_DIRECTIONAL);
  requireLeftOverhangPrefix(
    insert,
    CACC_END.sequence,
    "insert",
    PREFIX_DIRECTIONAL,
    "$.parameters.insert",
  );
  return { products: [topoProduct(vector, insert, 1, PREFIX_DIRECTIONAL)] };
}
