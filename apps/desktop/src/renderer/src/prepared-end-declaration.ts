/**
 * Explicit prepared-end declarations for physical-end cloning.
 *
 * A declaration is session-local UI state bound to one opened DNA document's
 * id, revision, molecule and linear topology. It never reads terminal residues,
 * never mutates the source document and is never persisted. Closing the dialog
 * discards it, and a changed source revision or a closed document makes the
 * declaration stale so the user must declare the ends again.
 */
import type { MoleculeDocument } from "@slapgene/core";
import type { DnaEnd } from "@slapgene/science";

export type PhysicalCloningMode = "ta" | "gc" | "topo-ta" | "topo-blunt" | "topo-directional";
export type PhysicalCloningRole = "vector" | "insert";

export interface DeclaredEnds {
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
}

export interface DeclaredSource extends DeclaredEnds {
  readonly role: PhysicalCloningRole;
  readonly documentId: string;
  readonly documentName: string;
  readonly revision: number;
  readonly molecule: MoleculeDocument["molecule"];
  readonly topology: MoleculeDocument["topology"];
  readonly length: number;
}

export interface EndPreset extends DeclaredEnds {
  readonly id: string;
  readonly label: string;
}

export interface DeclarationRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

type DnaEndValidation = { readonly ok: true; readonly end: DnaEnd } | DeclarationRefusal;

type DeclarationOutcome =
  | { readonly ok: true; readonly declaration: DeclaredSource }
  | DeclarationRefusal;

const ACGT_ONLY = /^[ACGT]+$/u;

const BLUNT: DnaEnd = Object.freeze({ kind: "blunt", sequence: "" });
const THREE_T: DnaEnd = Object.freeze({ kind: "3'", sequence: "T" });
const THREE_A: DnaEnd = Object.freeze({ kind: "3'", sequence: "A" });
const THREE_C: DnaEnd = Object.freeze({ kind: "3'", sequence: "C" });
const THREE_G: DnaEnd = Object.freeze({ kind: "3'", sequence: "G" });
const FIVE_GGTG: DnaEnd = Object.freeze({ kind: "5'", sequence: "GGTG" });
const FIVE_CACC: DnaEnd = Object.freeze({ kind: "5'", sequence: "CACC" });

function refusal(code: string, message: string): DeclarationRefusal {
  return { ok: false, code, message };
}

/**
 * Validate one explicit physical end. The shape is exactly `{ kind, sequence }`
 * with `blunt` carrying `""` and `5'`/`3'` carrying non-empty ACGT because the
 * science contract refuses any other shape. The source residues are never
 * consulted, so a declared end may disagree with the document's terminal base.
 */
function cohesiveEnd(kind: "5'" | "3'", sequence: unknown, label: string): DnaEndValidation {
  if (typeof sequence !== "string" || !ACGT_ONLY.test(sequence)) {
    return refusal(
      "physical-cloning.end.sequence",
      `The ${label} overhang must be a non-empty uppercase A/C/G/T sequence, received ${JSON.stringify(
        sequence,
      )}`,
    );
  }
  return { ok: true, end: { kind, sequence } };
}

function bluntEnd(sequence: unknown, label: string): DnaEndValidation {
  if (sequence !== "") {
    return refusal(
      "physical-cloning.end.blunt-sequence",
      `The blunt ${label} must have an empty sequence, not ${JSON.stringify(sequence)}`,
    );
  }
  return { ok: true, end: BLUNT };
}

function endFields(
  value: unknown,
  label: string,
): { readonly ok: true; readonly kind: unknown; readonly sequence: unknown } | DeclarationRefusal {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return refusal(
      "physical-cloning.end.invalid",
      `The ${label} must carry a kind and an ACGT sequence`,
    );
  }
  const record = value as Readonly<Record<string, unknown>>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !keys.includes("kind") || !keys.includes("sequence")) {
    return refusal(
      "physical-cloning.end.invalid",
      `The ${label} must contain only kind and sequence`,
    );
  }
  return { ok: true, kind: record["kind"], sequence: record["sequence"] };
}

export function validateDnaEnd(value: unknown, label = "end"): DnaEndValidation {
  const fields = endFields(value, label);
  if (!fields.ok) return fields;
  if (fields.kind === "blunt") return bluntEnd(fields.sequence, label);
  if (fields.kind !== "5'" && fields.kind !== "3'") {
    return refusal(
      "physical-cloning.end.kind",
      `The ${label} kind must be 5', 3' or blunt, received ${JSON.stringify(fields.kind)}`,
    );
  }
  return cohesiveEnd(fields.kind, fields.sequence, label);
}

/** Validate both ends of one substrate, left then right. */
export function validateEndPair(
  leftValue: unknown,
  rightValue: unknown,
): { readonly ok: true; readonly ends: DeclaredEnds } | DeclarationRefusal {
  const left = validateDnaEnd(leftValue, "left end");
  if (!left.ok) return left;
  const right = validateDnaEnd(rightValue, "right end");
  if (!right.ok) return right;
  return { ok: true, ends: { leftEnd: left.end, rightEnd: right.end } };
}

/** Display text for one declared physical end. */
export function formatDnaEnd(end: DnaEnd): string {
  return end.kind === "blunt" ? "blunt" : `${end.kind} ${end.sequence}`;
}

/**
 * Why one opened source cannot be used as a prepared substrate, or null when it
 * can. A raw circular molecule is refused with the explicit linearisation
 * routes; this wizard never rotates or changes topology silently.
 */
export function sourceRefusal(
  document: MoleculeDocument,
  role: PhysicalCloningRole,
): DeclarationRefusal | null {
  if (document.molecule !== "dna") {
    return refusal(
      "physical-cloning.source.non-dna",
      `The ${role} source "${document.name}" is a ${document.molecule} document; choose an opened DNA document.`,
    );
  }
  if (document.topology === "circular") {
    return refusal(
      "physical-cloning.source.circular",
      `The ${role} source "${document.name}" is circular. Linearise it explicitly with Digest into Fragments, PCR or Set Topology to linear, then declare its ends; this wizard never rotates or sets topology.`,
    );
  }
  return null;
}

/**
 * Declare both ends for one selected opened DNA document. The result captures
 * the document id, revision, molecule, topology and length; no source document
 * field is written and no residue is inspected or changed.
 */
export function declareSourceEnds(args: {
  readonly role: PhysicalCloningRole;
  readonly document: MoleculeDocument;
  readonly leftEnd: unknown;
  readonly rightEnd: unknown;
}): DeclarationOutcome {
  const sourceProblem = sourceRefusal(args.document, args.role);
  if (sourceProblem !== null) return sourceProblem;
  const ends = validateEndPair(args.leftEnd, args.rightEnd);
  if (!ends.ok) return ends;
  return {
    ok: true,
    declaration: {
      role: args.role,
      documentId: args.document.documentId,
      documentName: args.document.name,
      revision: args.document.revision,
      molecule: args.document.molecule,
      topology: args.document.topology,
      length: args.document.residues.length,
      leftEnd: ends.ends.leftEnd,
      rightEnd: ends.ends.rightEnd,
    },
  };
}

/**
 * Why a captured declaration no longer describes the current source, or null
 * when it still matches. A closed source or a changed revision refuses by name
 * so create cannot proceed against a stale molecule.
 */
export function declarationRefusal(
  declaration: DeclaredSource,
  currentDocument: MoleculeDocument | null | undefined,
): DeclarationRefusal | null {
  const role = declaration.role;
  if (currentDocument === null || currentDocument === undefined) {
    return refusal(
      "physical-cloning.source.closed",
      `The ${role} source "${declaration.documentName}" is no longer open; reopen it or choose another DNA document and declare the ends again.`,
    );
  }
  if (currentDocument.documentId !== declaration.documentId) {
    return refusal(
      "physical-cloning.declaration.source-changed",
      `The declared ${role} ends belong to a different document; declare the ends for "${currentDocument.name}" again.`,
    );
  }
  if (currentDocument.molecule !== "dna" || declaration.molecule !== "dna") {
    return refusal(
      "physical-cloning.source.non-dna",
      `The ${role} source "${currentDocument.name}" is not a DNA document; choose an opened DNA document.`,
    );
  }
  if (currentDocument.topology !== "linear" || declaration.topology !== "linear") {
    return refusal(
      "physical-cloning.source.circular",
      `The ${role} source "${currentDocument.name}" is circular. Linearise it explicitly with Digest into Fragments, PCR or Set Topology to linear, then declare its ends; this wizard never rotates or sets topology.`,
    );
  }
  if (
    currentDocument.revision !== declaration.revision ||
    currentDocument.residues.length !== declaration.length
  ) {
    return refusal(
      "physical-cloning.declaration.stale-revision",
      `The ${role} source "${currentDocument.name}" changed from revision ${String(
        declaration.revision,
      )} to revision ${String(
        currentDocument.revision,
      )} after its ends were declared; declare the ends again.`,
    );
  }
  return null;
}

/** The explicit end preset for a mode and substrate role. */
export function modeEndPreset(mode: PhysicalCloningMode, role: PhysicalCloningRole): EndPreset {
  switch (mode) {
    case "ta":
      return role === "vector"
        ? {
            id: "ta-vector-3t",
            label: "TA vector ends (3' T both ends)",
            leftEnd: THREE_T,
            rightEnd: THREE_T,
          }
        : {
            id: "ta-insert-3a",
            label: "TA insert ends (3' A both ends)",
            leftEnd: THREE_A,
            rightEnd: THREE_A,
          };
    case "gc":
      return role === "vector"
        ? {
            id: "gc-vector-3c",
            label: "GC vector ends (3' C both ends)",
            leftEnd: THREE_C,
            rightEnd: THREE_C,
          }
        : {
            id: "gc-insert-3g",
            label: "GC insert ends (3' G both ends)",
            leftEnd: THREE_G,
            rightEnd: THREE_G,
          };
    case "topo-ta":
      return role === "vector"
        ? {
            id: "topo-ta-vector-3t",
            label: "TOPO TA vector ends (3' T both ends)",
            leftEnd: THREE_T,
            rightEnd: THREE_T,
          }
        : {
            id: "topo-ta-insert-3a",
            label: "TOPO TA insert ends (3' A both ends)",
            leftEnd: THREE_A,
            rightEnd: THREE_A,
          };
    case "topo-blunt":
      return {
        id: `topo-blunt-${role}-blunt`,
        label: `Blunt TOPO ${role} ends (blunt both ends)`,
        leftEnd: BLUNT,
        rightEnd: BLUNT,
      };
    case "topo-directional":
      return role === "vector"
        ? {
            id: "topo-directional-vector",
            label: "Directional TOPO vector (left blunt, right 5' GGTG)",
            leftEnd: BLUNT,
            rightEnd: FIVE_GGTG,
          }
        : {
            id: "topo-directional-insert",
            label: "Directional TOPO insert (left 5' CACC, right blunt)",
            leftEnd: FIVE_CACC,
            rightEnd: BLUNT,
          };
  }
}
