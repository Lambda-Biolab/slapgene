/**
 * Shared presentation projection for physical-end cloning junctions.
 *
 * Every value comes from the normalized science candidate and the declared
 * source names: the real prepared physical ends, closure flags and product
 * offsets. No homology, Tm or overlap is inferred; physical joins carry the
 * `physical-ends` evidence shape the shared JunctionEvidenceView already reads.
 */
import type { DnaEnd } from "@slapgene/science";

import { formatDnaEnd, type PhysicalCloningRole } from "./prepared-end-declaration";
import type { PhysicalCloningCandidate, PhysicalCloningJunction } from "./physical-cloning-model";

const JUNCTION_WINDOW_HALF = 30;
const NO_OVERLAP_TM = "No overlap Tm is published for physical-end ligation joins.";

interface PhysicalCloningTerminalSide {
  readonly occurrenceId: string | null;
  readonly partName: string;
  readonly junctionSide: "left" | "right";
  readonly partEnd: "left" | "right" | null;
  readonly orientation: "+" | "-" | null;
  readonly sequence: string | null;
  readonly physicalEnd: DnaEnd | null;
  readonly preparedStart: number | null;
  readonly preparedEnd: number | null;
  readonly wraps: boolean | null;
}

interface PhysicalCloningJunctionEvidence {
  readonly candidateKey: string;
  readonly junctionKey: string;
  readonly status: "resolved";
  readonly fusionBoundary: number | null;
  readonly closure: boolean | null;
  readonly wraps: boolean | null;
  readonly evidence: {
    readonly kind: "physical-ends";
    readonly left: DnaEnd;
    readonly right: DnaEnd;
  };
  readonly overlapTm: { readonly kind: "unavailable"; readonly reason: string };
  readonly sides: readonly never[];
  readonly terminalSides: readonly PhysicalCloningTerminalSide[];
  readonly compatible: boolean | null;
}

export interface PhysicalCloningJunctionView {
  readonly id: string;
  readonly index: number;
  readonly position: number | null;
  readonly positionLabel: string;
  readonly overlapLength: number | null;
  readonly tmCelsius: number | null;
  readonly overlap: string;
  readonly leftLabel: string;
  readonly rightLabel: string;
  readonly windows: readonly { readonly start: number; readonly end: number }[];
  readonly sequence: string;
  readonly evidence: PhysicalCloningJunctionEvidence;
}

interface PhysicalCloningSchematicContribution {
  readonly key: string;
  readonly name: string;
  readonly length: number | null;
  readonly orientation: "+" | "-" | null;
  readonly placement?: { readonly start: number; readonly end: number } | null | undefined;
}

interface PhysicalCloningSchematicJoin {
  readonly key: string;
  readonly number: number;
  readonly status: "resolved" | "pending" | "unavailable";
  readonly closure: boolean | null;
  readonly afterKey: string | null;
  readonly fusionBoundary: number | null;
  readonly detail: string | null;
}

interface PhysicalCloningSchematicView {
  readonly state: "ready";
  readonly note: null;
  readonly topology: "circular";
  readonly productLength: number;
  readonly contributions: readonly PhysicalCloningSchematicContribution[];
  readonly joins: readonly PhysicalCloningSchematicJoin[];
}

interface SourceNames {
  readonly vectorName: string;
  readonly insertName: string;
  readonly vectorDocumentId: string;
  readonly insertDocumentId: string;
}

function roleOfFragment(fragment: 0 | 1): PhysicalCloningRole {
  return fragment === 0 ? "vector" : "insert";
}

function roleDocumentId(role: PhysicalCloningRole, names: SourceNames): string {
  return role === "vector" ? names.vectorDocumentId : names.insertDocumentId;
}

function roleOccurrenceId(role: PhysicalCloningRole, names: SourceNames): string {
  return `${role}:${roleDocumentId(role, names)}`;
}

function roleOrientation(
  role: PhysicalCloningRole,
  candidate: PhysicalCloningCandidate,
): "+" | "-" {
  if (role === "vector") return "+";
  return candidate.orientation === 1 ? "+" : "-";
}

function roleLabel(
  role: PhysicalCloningRole,
  candidate: PhysicalCloningCandidate,
  names: SourceNames,
): string {
  if (role === "vector") return names.vectorName;
  return candidate.orientation === -1 ? `${names.insertName} (reverse)` : names.insertName;
}

function terminalSide(args: {
  readonly junction: PhysicalCloningJunction;
  readonly side: "left" | "right";
  readonly candidate: PhysicalCloningCandidate;
  readonly names: SourceNames;
}): PhysicalCloningTerminalSide {
  const role = roleOfFragment(
    args.side === "left" ? args.junction.leftFragment : args.junction.rightFragment,
  );
  const end = args.side === "left" ? args.junction.leftEnd : args.junction.rightEnd;
  return {
    occurrenceId: roleOccurrenceId(role, args.names),
    partName: roleLabel(role, args.candidate, args.names),
    junctionSide: args.side,
    partEnd: args.side === "left" ? "right" : "left",
    orientation: roleOrientation(role, args.candidate),
    sequence: end.kind === "blunt" ? "" : end.sequence,
    physicalEnd: end,
    preparedStart: null,
    preparedEnd: null,
    wraps: null,
  };
}

/** Evidence projections for every junction of one normalized candidate. */
function physicalCloningJunctionEvidence(args: {
  readonly candidateKey: string;
  readonly candidate: PhysicalCloningCandidate;
  readonly vectorName: string;
  readonly insertName: string;
  readonly vectorDocumentId: string;
  readonly insertDocumentId: string;
}): readonly PhysicalCloningJunctionEvidence[] {
  const names: SourceNames = {
    vectorName: args.vectorName,
    insertName: args.insertName,
    vectorDocumentId: args.vectorDocumentId,
    insertDocumentId: args.insertDocumentId,
  };
  return args.candidate.junctions.map((junction, index) => ({
    candidateKey: args.candidateKey,
    junctionKey: `junction-${String(index)}`,
    status: "resolved",
    fusionBoundary: junction.position,
    closure: junction.closing,
    wraps: null,
    evidence: {
      kind: "physical-ends",
      left: junction.leftEnd,
      right: junction.rightEnd,
    },
    overlapTm: { kind: "unavailable", reason: NO_OVERLAP_TM },
    sides: [],
    terminalSides: [
      terminalSide({ junction, side: "left", candidate: args.candidate, names }),
      terminalSide({ junction, side: "right", candidate: args.candidate, names }),
    ],
    compatible: true,
  }));
}

function physicalJoinWindows(
  position: number,
  closing: boolean,
  productLength: number,
): readonly { readonly start: number; readonly end: number }[] {
  if (productLength <= 0) return [];
  if (closing) {
    return [
      { start: Math.max(0, productLength - JUNCTION_WINDOW_HALF), end: productLength },
      { start: 0, end: Math.min(productLength, JUNCTION_WINDOW_HALF) },
    ].filter((window) => window.end > window.start);
  }
  const start = Math.max(0, position - JUNCTION_WINDOW_HALF);
  const end = Math.min(productLength, position + JUNCTION_WINDOW_HALF);
  return end > start ? [{ start, end }] : [];
}

function physicalJoinSequence(residues: string, position: number, closing: boolean): string {
  if (residues.length === 0) return "";
  if (closing) {
    const tail = residues.slice(Math.max(0, residues.length - JUNCTION_WINDOW_HALF));
    const head = residues.slice(0, Math.min(residues.length, JUNCTION_WINDOW_HALF));
    return `${tail}|${head}`;
  }
  const clamped = Math.min(Math.max(position, 0), residues.length);
  return `${residues.slice(Math.max(0, clamped - JUNCTION_WINDOW_HALF), clamped)}|${residues.slice(
    clamped,
    Math.min(residues.length, clamped + JUNCTION_WINDOW_HALF),
  )}`;
}

/** Junction views the shared JunctionPanel and ProductInspector consume. */
export function physicalCloningJunctionViews(args: {
  readonly candidateKey: string;
  readonly candidate: PhysicalCloningCandidate;
  readonly vectorName: string;
  readonly insertName: string;
  readonly vectorDocumentId: string;
  readonly insertDocumentId: string;
}): readonly PhysicalCloningJunctionView[] {
  const names: SourceNames = {
    vectorName: args.vectorName,
    insertName: args.insertName,
    vectorDocumentId: args.vectorDocumentId,
    insertDocumentId: args.insertDocumentId,
  };
  const evidence = physicalCloningJunctionEvidence(args);
  return args.candidate.junctions.map((junction, index) => {
    const windows = physicalJoinWindows(junction.position, junction.closing, args.candidate.length);
    const projection = evidence[index];
    if (projection === undefined) {
      throw new Error("A normalized junction must carry its evidence projection");
    }
    return {
      id: `junction-${String(index)}`,
      index,
      position: junction.position,
      positionLabel: `+${String(junction.position)}`,
      overlapLength: null,
      tmCelsius: null,
      overlap: "",
      leftLabel: roleLabel(roleOfFragment(junction.leftFragment), args.candidate, names),
      rightLabel: roleLabel(roleOfFragment(junction.rightFragment), args.candidate, names),
      windows,
      sequence: physicalJoinSequence(args.candidate.residues, junction.position, junction.closing),
      evidence: projection,
    };
  });
}

/** The ready shared ReactionSchematic view over one normalized candidate. */
export function physicalCloningSchematicView(args: {
  readonly candidate: PhysicalCloningCandidate;
  readonly vectorName: string;
  readonly insertName: string;
  readonly vectorLength: number;
  readonly insertLength: number;
}): PhysicalCloningSchematicView {
  const total = args.vectorLength + args.insertLength;
  const placeable = total === args.candidate.length;
  const contributions: readonly PhysicalCloningSchematicContribution[] = [
    {
      key: "vector",
      name: args.vectorName,
      length: args.vectorLength,
      orientation: "+",
      placement: placeable ? { start: 0, end: args.vectorLength } : null,
    },
    {
      key: "insert",
      name: args.insertName,
      length: args.insertLength,
      orientation: args.candidate.orientation === 1 ? "+" : "-",
      placement: placeable ? { start: args.vectorLength, end: args.candidate.length } : null,
    },
  ];
  const joins: readonly PhysicalCloningSchematicJoin[] = args.candidate.junctions.map(
    (junction, index) => ({
      key: `junction-${String(index)}`,
      number: index + 1,
      status: "resolved",
      closure: junction.closing,
      afterKey: junction.leftFragment === 0 ? "vector" : "insert",
      fusionBoundary: junction.position,
      detail: `${formatDnaEnd(junction.leftEnd)} → ${formatDnaEnd(junction.rightEnd)}`,
    }),
  );
  return {
    state: "ready",
    note: null,
    topology: "circular",
    productLength: args.candidate.length,
    contributions,
    joins,
  };
}
