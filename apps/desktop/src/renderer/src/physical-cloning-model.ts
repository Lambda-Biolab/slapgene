/**
 * Physical-end cloning view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module never concatenates
 * residues, reverse-complements an insert, checks end compatibility or infers
 * a terminal base. It owns the mode table, the exact request construction over
 * explicit declarations, the one in-process science call, refusal passthrough,
 * candidate normalization across the three science product shapes, product
 * naming and the single-blocker readiness projection.
 */
import type {
  JsonObject,
  MoleculeDocument,
  ScienceEngine,
  ScienceRequest,
  ScienceResult,
  ScienceSequenceInput,
} from "@slapgene/core";
import { createSlapGeneScienceEngine, type DnaEnd } from "@slapgene/science";

import {
  declarationRefusal,
  sourceRefusal,
  validateDnaEnd,
  validateEndPair,
  type DeclaredSource,
  type DeclarationRefusal,
  type PhysicalCloningMode,
  type PhysicalCloningRole,
} from "./prepared-end-declaration";

export type { PhysicalCloningMode, PhysicalCloningRole } from "./prepared-end-declaration";

interface PhysicalCloningModeSpec {
  readonly mode: PhysicalCloningMode;
  readonly operation: string;
  readonly title: string;
  readonly shortLabel: string;
  readonly productNameTag: string;
  readonly historyLabel: string;
  readonly candidateMode: "both" | "forward-only";
}

export const PHYSICAL_CLONING_MODES: Readonly<
  Record<PhysicalCloningMode, PhysicalCloningModeSpec>
> = Object.freeze({
  ta: {
    mode: "ta",
    operation: "ta-cloning",
    title: "TA Cloning",
    shortLabel: "TA",
    productNameTag: "TA cloning",
    historyLabel: "TA CLONING",
    candidateMode: "both",
  },
  gc: {
    mode: "gc",
    operation: "gc-cloning",
    title: "GC Cloning",
    shortLabel: "GC",
    productNameTag: "GC cloning",
    historyLabel: "GC CLONING",
    candidateMode: "both",
  },
  "topo-ta": {
    mode: "topo-ta",
    operation: "topo-ta-cloning",
    title: "TOPO TA Cloning",
    shortLabel: "TOPO TA",
    productNameTag: "TOPO TA cloning",
    historyLabel: "TOPO TA CLONING",
    candidateMode: "both",
  },
  "topo-blunt": {
    mode: "topo-blunt",
    operation: "topo-blunt-cloning",
    title: "TOPO Blunt Cloning",
    shortLabel: "TOPO blunt",
    productNameTag: "TOPO blunt cloning",
    historyLabel: "TOPO BLUNT CLONING",
    candidateMode: "both",
  },
  "topo-directional": {
    mode: "topo-directional",
    operation: "topo-directional-cloning",
    title: "Directional TOPO Cloning",
    shortLabel: "TOPO directional",
    productNameTag: "TOPO directional cloning",
    historyLabel: "TOPO DIRECTIONAL CLONING",
    candidateMode: "forward-only",
  },
});

/** One normalized physical-end join of a science product. */
export interface PhysicalCloningJunction {
  readonly index: number;
  /** 0-based product offset where the right-hand fragment starts. */
  readonly position: number;
  readonly closing: boolean;
  readonly leftFragment: 0 | 1;
  readonly rightFragment: 0 | 1;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
}

interface PhysicalCloningCompositionEntry {
  readonly fragment: 0 | 1;
  readonly orientation: 1 | -1;
}

/** One science product in the uniform view across TA, GC and TOPO. */
export interface PhysicalCloningCandidate {
  readonly index: number;
  /** Insert orientation in the product: 1 is prepared forward, -1 reverse. */
  readonly orientation: 1 | -1;
  readonly orientationLabel: "forward" | "reverse";
  readonly residues: string;
  readonly length: number;
  readonly topology: "circular";
  readonly circular: true;
  readonly composition: readonly PhysicalCloningCompositionEntry[];
  readonly junctions: readonly PhysicalCloningJunction[];
}

interface PhysicalCloningRefusal {
  readonly code: string;
  readonly message: string;
  readonly origin: "science" | "request";
}

export type PhysicalCloningOutcome =
  | {
      readonly ok: true;
      readonly mode: PhysicalCloningMode;
      readonly candidates: readonly PhysicalCloningCandidate[];
    }
  | {
      readonly ok: false;
      readonly mode: PhysicalCloningMode;
      readonly refusal: PhysicalCloningRefusal;
    };

type NormalizationOutcome =
  | { readonly ok: true; readonly candidates: readonly PhysicalCloningCandidate[] }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** One substrate's current opened document and its session-local declaration. */
export interface PhysicalCloningSourceInput {
  readonly document: MoleculeDocument | null;
  readonly declaration: DeclaredSource | null;
}

interface PhysicalCloningRequestInput {
  readonly mode: PhysicalCloningMode;
  readonly vector: PhysicalCloningSourceInput;
  readonly insert: PhysicalCloningSourceInput;
}

type PhysicalCloningRequestOutcome =
  | { readonly ok: true; readonly request: ScienceRequest }
  | { readonly ok: false; readonly code: string; readonly message: string };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sequenceInput(document: MoleculeDocument): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
    residues: document.residues,
  };
}

function endOf(value: unknown): DnaEnd | null {
  const validated = validateDnaEnd(value);
  return validated.ok ? validated.end : null;
}

function endsPendingMessage(role: PhysicalCloningRole, document: MoleculeDocument): string {
  return `Declare both physical ends of the ${role} source "${document.name}".`;
}

function sourceInputRefusal(
  role: PhysicalCloningRole,
  source: PhysicalCloningSourceInput,
): DeclarationRefusal | null {
  if (source.document === null) {
    if (source.declaration !== null) {
      return {
        ok: false,
        code: "physical-cloning.source.closed",
        message: `The ${role} source "${source.declaration.documentName}" is no longer open; reopen it or choose another DNA document and declare the ends again.`,
      };
    }
    return {
      ok: false,
      code: `physical-cloning.${role}.source-missing`,
      message: `Choose an opened linear DNA ${role} document.`,
    };
  }
  if (source.declaration === null) {
    return {
      ok: false,
      code: `physical-cloning.${role}.ends-pending`,
      message: endsPendingMessage(role, source.document),
    };
  }
  if (source.declaration.role !== role) {
    return {
      ok: false,
      code: "physical-cloning.declaration.source-changed",
      message: `The declared ends are not bound to the ${role} role; declare the ${role} ends again.`,
    };
  }
  const sourceIssue = sourceRefusal(source.document, role);
  if (sourceIssue !== null) return sourceIssue;
  const declarationIssue = declarationRefusal(source.declaration, source.document);
  if (declarationIssue !== null) return declarationIssue;
  const ends = validateEndPair(source.declaration.leftEnd, source.declaration.rightEnd);
  if (!ends.ok) return ends;
  return null;
}

function substrateParameters(source: PhysicalCloningSourceInput): JsonObject {
  const declaration = source.declaration;
  if (declaration === null) {
    throw new Error("The request builder validated the declaration before building parameters");
  }
  return {
    residues: source.document?.residues ?? "",
    topology: source.document?.topology ?? "linear",
    leftEnd: {
      kind: declaration.leftEnd.kind,
      sequence: declaration.leftEnd.sequence,
    },
    rightEnd: {
      kind: declaration.rightEnd.kind,
      sequence: declaration.rightEnd.sequence,
    },
  };
}

/**
 * Build the exact science request for one prepared-end cloning mode.
 *
 * Both substrates travel as declared parameters unchanged; the vector document
 * is the operation's one DNA source input. A missing source, a stale or closed
 * declaration, or a circular source refuses before the engine is called.
 */
export function buildPhysicalCloningRequest(
  input: PhysicalCloningRequestInput,
  capabilityVersion = "1.0",
): PhysicalCloningRequestOutcome {
  const vectorProblem = sourceInputRefusal("vector", input.vector);
  if (vectorProblem !== null) {
    return { ok: false, code: vectorProblem.code, message: vectorProblem.message };
  }
  const insertProblem = sourceInputRefusal("insert", input.insert);
  if (insertProblem !== null) {
    return { ok: false, code: insertProblem.code, message: insertProblem.message };
  }
  if (input.vector.document === null || input.insert.document === null) {
    return {
      ok: false,
      code: "physical-cloning.source.missing",
      message: "Choose both a vector and an insert source document.",
    };
  }
  const spec = PHYSICAL_CLONING_MODES[input.mode];
  const request: ScienceRequest = {
    schemaVersion: 1,
    requestId: `physical-cloning:${input.mode}`,
    operation: spec.operation,
    capabilityVersion,
    parameters: {
      vector: substrateParameters(input.vector),
      insert: substrateParameters(input.insert),
    },
    inputs: [sequenceInput(input.vector.document)],
  };
  return { ok: true, request };
}

function capabilityVersionFor(engine: ScienceEngine, operation: string): string | null {
  return engine.capabilities().find((entry) => entry.operation === operation)?.version ?? null;
}

function scienceFailure(
  result: Extract<ScienceResult, { readonly status: "error" }>,
): PhysicalCloningRefusal {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
    origin: "science",
  };
}

/**
 * Run the mode's operation through the one in-process science engine. Science
 * diagnostic codes and messages are returned verbatim; no local rule replaces
 * an operation refusal.
 */
export async function runPhysicalCloning(
  engine: ScienceEngine,
  input: PhysicalCloningRequestInput,
): Promise<PhysicalCloningOutcome> {
  const spec = PHYSICAL_CLONING_MODES[input.mode];
  const version = capabilityVersionFor(engine, spec.operation);
  if (version === null) {
    return {
      ok: false,
      mode: input.mode,
      refusal: {
        code: "physical-cloning.operation-unavailable",
        message: `The science engine does not advertise ${spec.operation}.`,
        origin: "request",
      },
    };
  }
  const built = buildPhysicalCloningRequest(input, version);
  if (!built.ok) {
    return {
      ok: false,
      mode: input.mode,
      refusal: { code: built.code, message: built.message, origin: "request" },
    };
  }
  const result = await engine.run(built.request);
  if (result.status !== "ok") {
    return { ok: false, mode: input.mode, refusal: scienceFailure(result) };
  }
  const normalized = normalizePhysicalCloningOutput(input.mode, result.outputs[0]?.value);
  if (!normalized.ok) {
    return {
      ok: false,
      mode: input.mode,
      refusal: {
        code: normalized.code,
        message: normalized.message,
        origin: "request",
      },
    };
  }
  return { ok: true, mode: input.mode, candidates: normalized.candidates };
}

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function physicalCloningScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = createSlapGeneScienceEngine();
  }
  return sharedEngine;
}

function invalidOutput(message: string): NormalizationOutcome {
  return { ok: false, code: "physical-cloning.output.invalid", message };
}

function fragmentIndex(value: unknown): 0 | 1 | null {
  return value === 0 || value === 1 ? value : null;
}

function orientationValue(value: unknown): 1 | -1 | null {
  return value === 1 || value === -1 ? value : null;
}

function parseComposition(value: unknown): readonly PhysicalCloningCompositionEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: PhysicalCloningCompositionEntry[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const fragment = fragmentIndex(entry["fragment"]);
    const orientation = orientationValue(entry["orientation"]);
    if (fragment === null || orientation === null) return null;
    entries.push({ fragment, orientation });
  }
  return entries;
}

function closingJunctionFragments(closing: boolean): {
  readonly leftFragment: 0 | 1;
  readonly rightFragment: 0 | 1;
} {
  return closing ? { leftFragment: 1, rightFragment: 0 } : { leftFragment: 0, rightFragment: 1 };
}

interface NormalizedRawJunction {
  readonly position: number;
  readonly closing: boolean;
  readonly leftFragment: 0 | 1;
  readonly rightFragment: 0 | 1;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function taJunction(
  value: Readonly<Record<string, unknown>>,
  leftEnd: DnaEnd,
  rightEnd: DnaEnd,
): NormalizedRawJunction | null {
  const position = nonNegativeInteger(value["offset"]);
  const closing = value["closing"];
  const leftFragment = fragmentIndex(value["leftFragment"]);
  const rightFragment = fragmentIndex(value["rightFragment"]);
  if (
    position === null ||
    typeof closing !== "boolean" ||
    leftFragment === null ||
    rightFragment === null
  ) {
    return null;
  }
  return { position, closing, leftFragment, rightFragment, leftEnd, rightEnd };
}

function gcJunction(
  value: Readonly<Record<string, unknown>>,
  leftEnd: DnaEnd,
  rightEnd: DnaEnd,
): NormalizedRawJunction | null {
  const position = nonNegativeInteger(value["position"]);
  const closing = value["closing"];
  if (position === null || typeof closing !== "boolean") return null;
  return { position, closing, ...closingJunctionFragments(closing), leftEnd, rightEnd };
}

function topoJunction(
  value: Readonly<Record<string, unknown>>,
  leftEnd: DnaEnd,
  rightEnd: DnaEnd,
): NormalizedRawJunction | null {
  const position = nonNegativeInteger(value["position"]);
  if (position === null) return null;
  // TOPO publishes no closing field; closure is the join at product offset 0.
  const closing = position === 0;
  return { position, closing, ...closingJunctionFragments(closing), leftEnd, rightEnd };
}

function normalizeRawJunction(
  mode: PhysicalCloningMode,
  value: unknown,
): NormalizedRawJunction | null {
  if (!isRecord(value)) return null;
  const leftEnd = endOf(value["leftEnd"]);
  const rightEnd = endOf(value["rightEnd"]);
  if (leftEnd === null || rightEnd === null) return null;
  if (mode === "ta") return taJunction(value, leftEnd, rightEnd);
  if (mode === "gc") return gcJunction(value, leftEnd, rightEnd);
  return topoJunction(value, leftEnd, rightEnd);
}

type ProductNormalization =
  | { readonly ok: true; readonly candidate: PhysicalCloningCandidate }
  | { readonly ok: false; readonly message: string };

interface ProductShape {
  readonly residues: string;
  readonly length: number;
}

function productShape(value: Readonly<Record<string, unknown>>): ProductShape | null {
  const residues = value["residues"];
  const length = value["length"];
  if (
    typeof residues !== "string" ||
    typeof length !== "number" ||
    !Number.isInteger(length) ||
    length !== residues.length
  ) {
    return null;
  }
  if (value["topology"] !== "circular" || value["circular"] !== true) return null;
  return { residues, length };
}

function normalizedJunctions(
  mode: PhysicalCloningMode,
  value: unknown,
): readonly PhysicalCloningJunction[] | null {
  if (!Array.isArray(value)) return null;
  const junctions: PhysicalCloningJunction[] = [];
  for (const [junctionIndex, raw] of value.entries()) {
    const normalized = normalizeRawJunction(mode, raw);
    if (normalized === null) return null;
    junctions.push({ index: junctionIndex, ...normalized });
  }
  return junctions;
}

function normalizeProduct(
  mode: PhysicalCloningMode,
  value: unknown,
  index: number,
): ProductNormalization {
  if (!isRecord(value)) return { ok: false, message: "A product is not an object" };
  const shape = productShape(value);
  if (shape === null) {
    return { ok: false, message: "A product has no consistent circular residues and length" };
  }
  const composition = parseComposition(value["composition"]);
  if (composition === null) return { ok: false, message: "A product has a malformed composition" };
  const insertEntry = composition.find((entry) => entry.fragment === 1);
  if (insertEntry === undefined) {
    return { ok: false, message: "A product names no insert orientation" };
  }
  if (mode === "topo-directional" && insertEntry.orientation !== 1) {
    return { ok: false, message: "Directional TOPO returned a non-forward insert orientation" };
  }
  const junctions = normalizedJunctions(mode, value["junctions"]);
  if (junctions === null) return { ok: false, message: "A product has malformed junctions" };
  return {
    ok: true,
    candidate: {
      index,
      orientation: insertEntry.orientation,
      orientationLabel: insertEntry.orientation === 1 ? "forward" : "reverse",
      residues: shape.residues,
      length: shape.length,
      topology: "circular",
      circular: true,
      composition,
      junctions,
    },
  };
}

/**
 * Normalize one science output into the uniform product and junction view.
 *
 * TA offsets become `position`; GC and TOPO positions stay `position`; each
 * junction gains normalized fragment indices; TOPO closure is the join at 0
 * because its contract carries no `closing` field.
 */
function normalizePhysicalCloningOutput(
  mode: PhysicalCloningMode,
  output: unknown,
): NormalizationOutcome {
  if (!isRecord(output)) return invalidOutput("The science operation returned no output object");
  const products = output["products"];
  if (!Array.isArray(products)) return invalidOutput("The science operation returned no products");
  const expected = PHYSICAL_CLONING_MODES[mode].candidateMode === "forward-only" ? 1 : 2;
  if (products.length !== expected) {
    return invalidOutput(
      `The ${PHYSICAL_CLONING_MODES[mode].operation} operation returned ${String(
        products.length,
      )} product(s), expected ${String(expected)}`,
    );
  }
  const candidates: PhysicalCloningCandidate[] = [];
  for (const [index, raw] of products.entries()) {
    const normalized = normalizeProduct(mode, raw, index);
    if (!normalized.ok) return invalidOutput(normalized.message);
    candidates.push(normalized.candidate);
  }
  return { ok: true, candidates };
}

/** An orientation-distinct default product name for one candidate. */
export function defaultPhysicalCloningProductName(args: {
  readonly mode: PhysicalCloningMode;
  readonly vectorName: string;
  readonly insertName: string;
  readonly orientation: 1 | -1;
}): string {
  const spec = PHYSICAL_CLONING_MODES[args.mode];
  const vectorName = args.vectorName.trim() === "" ? "vector" : args.vectorName.trim();
  const insertName = args.insertName.trim() === "" ? "insert" : args.insertName.trim();
  return `${insertName} in ${vectorName} (${spec.productNameTag}, ${
    args.orientation === 1 ? "forward" : "reverse"
  })`;
}

function documentInputKey(document: MoleculeDocument | null): unknown {
  if (document === null) return null;
  return [document.documentId, document.revision, document.topology, document.residues.length];
}

function declarationInputKey(declaration: DeclaredSource | null): unknown {
  if (declaration === null) return null;
  return [
    declaration.documentId,
    declaration.revision,
    declaration.leftEnd.kind,
    declaration.leftEnd.sequence,
    declaration.rightEnd.kind,
    declaration.rightEnd.sequence,
  ];
}

/** Stable key for the molecule-affecting inputs of one request. */
export function physicalCloningInputKey(input: PhysicalCloningRequestInput): string {
  const source = (entry: PhysicalCloningSourceInput): unknown => [
    documentInputKey(entry.document),
    declarationInputKey(entry.declaration),
  ];
  return JSON.stringify([input.mode, source(input.vector), source(input.insert)]);
}

/** One blocker and its executable remedy, in the closed readiness vocabulary. */
interface PhysicalCloningBlocker {
  readonly code: string;
  readonly message: string;
  readonly remedy: string;
  readonly origin: "pending" | "declaration" | "science" | "request" | "creation";
}

export interface PhysicalCloningReadiness {
  readonly phase: "pending" | "refused" | "ready";
  readonly blocker: PhysicalCloningBlocker | null;
  readonly scienceRefusal: { readonly code: string; readonly message: string } | null;
  readonly selectedCandidate: PhysicalCloningCandidate | null;
  readonly selectedIndex: number | null;
}

interface PhysicalCloningReadinessInput extends PhysicalCloningRequestInput {
  readonly outcome: PhysicalCloningOutcome | null;
  readonly selectedIndex: number | null;
  readonly running: boolean;
  readonly createdSame?: boolean;
}

function pending(blocker: PhysicalCloningBlocker): PhysicalCloningReadiness {
  return {
    phase: "pending",
    blocker,
    scienceRefusal: null,
    selectedCandidate: null,
    selectedIndex: null,
  };
}

function refused(
  blocker: PhysicalCloningBlocker,
  scienceRefusal: { readonly code: string; readonly message: string } | null,
  selected: { readonly candidate: PhysicalCloningCandidate; readonly index: number } | null = null,
): PhysicalCloningReadiness {
  return {
    phase: "refused",
    blocker,
    scienceRefusal,
    selectedCandidate: selected?.candidate ?? null,
    selectedIndex: selected?.index ?? null,
  };
}

function sourceAvailabilityBlocker(
  mode: PhysicalCloningMode,
  role: PhysicalCloningRole,
  source: PhysicalCloningSourceInput,
): PhysicalCloningBlocker | null {
  const stepName = role === "vector" ? "Vector" : "Fragment";
  if (source.document === null) {
    return source.declaration === null
      ? {
          code: `physical-cloning.${role}.source-missing`,
          message: `Choose an opened linear DNA ${role} document.`,
          remedy: `Choose the ${role} source on the ${stepName} step.`,
          origin: "pending",
        }
      : {
          code: "physical-cloning.source.closed",
          message: `The ${role} source "${source.declaration.documentName}" is no longer open; reopen it or choose another DNA document and declare the ends again.`,
          remedy: `Choose the ${role} source on the ${stepName} step and declare its ends again.`,
          origin: "declaration",
        };
  }
  const sourceIssue = sourceRefusal(source.document, role);
  if (sourceIssue !== null) {
    return {
      code: sourceIssue.code,
      message: sourceIssue.message,
      remedy:
        sourceIssue.code === "physical-cloning.source.circular"
          ? "Linearise the source explicitly through Digest into Fragments, PCR or Set Topology to linear, then choose it again."
          : "Choose an opened DNA document.",
      origin: "declaration",
    };
  }
  if (source.declaration === null) {
    return {
      code: `physical-cloning.${role}.ends-pending`,
      message: endsPendingMessage(role, source.document),
      remedy: `Choose each end's kind and ACGT sequence or apply the ${PHYSICAL_CLONING_MODES[mode].shortLabel} preset, then declare the ends.`,
      origin: "pending",
    };
  }
  return null;
}

function declarationChangeBlocker(
  role: PhysicalCloningRole,
  declaration: DeclaredSource,
  document: MoleculeDocument,
): PhysicalCloningBlocker | null {
  const changed = {
    code: "physical-cloning.declaration.source-changed",
    remedy: `Declare the ${role} ends for the selected source.`,
    origin: "declaration" as const,
  };
  if (declaration.role !== role) {
    return {
      ...changed,
      message: `The declared ends are not bound to the ${role} role; declare the ${role} ends again.`,
    };
  }
  if (declaration.documentId !== document.documentId) {
    return {
      ...changed,
      message:
        "The selected document changed after its ends were declared; declare the ends again.",
    };
  }
  return null;
}

function declarationSourceBlocker(
  role: PhysicalCloningRole,
  document: MoleculeDocument,
  declaration: DeclaredSource,
): PhysicalCloningBlocker | null {
  const changeProblem = declarationChangeBlocker(role, declaration, document);
  if (changeProblem !== null) return changeProblem;
  const declarationIssue = declarationRefusal(declaration, document);
  if (declarationIssue !== null) {
    return {
      code: declarationIssue.code,
      message: declarationIssue.message,
      remedy:
        declarationIssue.code === "physical-cloning.source.circular"
          ? "Linearise the source explicitly through Digest into Fragments, PCR or Set Topology to linear, then declare its ends."
          : `Declare the ${role} ends again for the current source.`,
      origin: "declaration",
    };
  }
  const ends = validateEndPair(declaration.leftEnd, declaration.rightEnd);
  if (!ends.ok) {
    return {
      code: ends.code,
      message: ends.message,
      remedy: `Correct the ${role} declared ends and declare them again.`,
      origin: "declaration",
    };
  }
  return null;
}

function sourceBlocker(
  mode: PhysicalCloningMode,
  role: PhysicalCloningRole,
  source: PhysicalCloningSourceInput,
): PhysicalCloningBlocker | null {
  const availability = sourceAvailabilityBlocker(mode, role, source);
  if (availability !== null) return availability;
  if (source.document === null || source.declaration === null) return null;
  return declarationSourceBlocker(role, source.document, source.declaration);
}

function selectionOf(
  mode: PhysicalCloningMode,
  outcome: Extract<PhysicalCloningOutcome, { readonly ok: true }>,
  selectedIndex: number | null,
): { readonly candidate: PhysicalCloningCandidate; readonly index: number } | null {
  const spec = PHYSICAL_CLONING_MODES[mode];
  if (spec.candidateMode === "forward-only" && outcome.candidates.length === 1) {
    const only = outcome.candidates[0];
    return only === undefined ? null : { candidate: only, index: 0 };
  }
  if (selectedIndex === null || !Number.isInteger(selectedIndex)) return null;
  const candidate = outcome.candidates[selectedIndex];
  return candidate === undefined ? null : { candidate, index: selectedIndex };
}

function scienceRemedy(mode: PhysicalCloningMode): string {
  const spec = PHYSICAL_CLONING_MODES[mode];
  return `Adjust the declared ends or source residues so they satisfy ${spec.title}, then the operation is sent again.`;
}

/**
 * Project the one readiness blocker, science refusal, selection and create
 * gate. Pending no-end states are pending, not science refusals; science
 * refusal codes and messages pass through verbatim; stale or closed sources
 * refuse by name.
 */
function pendingScience(code: string, message: string, remedy: string): PhysicalCloningReadiness {
  return pending({ code, message, remedy, origin: "pending" });
}

function outcomeRefusalReadiness(
  mode: PhysicalCloningMode,
  outcome: Extract<PhysicalCloningOutcome, { readonly ok: false }>,
): PhysicalCloningReadiness {
  const science = outcome.refusal.origin === "science";
  return refused(
    {
      code: outcome.refusal.code,
      message: outcome.refusal.message,
      remedy: science
        ? scienceRemedy(mode)
        : "Correct the source or declared ends; the request is sent again once both declarations are current.",
      origin: outcome.refusal.origin,
    },
    science ? { code: outcome.refusal.code, message: outcome.refusal.message } : null,
  );
}

function pendingChoiceReadiness(spec: PhysicalCloningModeSpec): PhysicalCloningReadiness {
  const forwardOnly = spec.candidateMode === "forward-only";
  return pendingScience(
    "physical-cloning.candidate.choice-required",
    forwardOnly
      ? "The directional TOPO product is not available yet."
      : "Choose the forward or reverse insert candidate before cloning.",
    forwardOnly
      ? "Wait for the science operation to return the single forward product."
      : "Select the forward or reverse candidate on the Product step.",
  );
}

function createdRefusalReadiness(selected: {
  readonly candidate: PhysicalCloningCandidate;
  readonly index: number;
}): PhysicalCloningReadiness {
  return refused(
    {
      code: "physical-cloning.product-created",
      message:
        "This product has already been created; change the candidate, declarations or product name before creating another.",
      remedy: "Choose another candidate or edit the product name.",
      origin: "creation",
    },
    null,
    selected,
  );
}

export function physicalCloningReadiness(
  input: PhysicalCloningReadinessInput,
): PhysicalCloningReadiness {
  const spec = PHYSICAL_CLONING_MODES[input.mode];
  const blocker =
    sourceBlocker(input.mode, "vector", input.vector) ??
    sourceBlocker(input.mode, "insert", input.insert);
  if (blocker !== null) {
    return blocker.origin === "declaration" ? refused(blocker, null) : pending(blocker);
  }
  if (input.running) {
    return pendingScience(
      "physical-cloning.calculating",
      `Running the ${spec.operation} operation.`,
      "Wait for the science answer before choosing or creating a product.",
    );
  }
  const outcome = input.outcome;
  if (outcome === null || outcome.mode !== input.mode) {
    return pendingScience(
      "physical-cloning.awaiting-science",
      `Waiting for the ${spec.operation} operation to return products.`,
      "Wait for the operation to finish.",
    );
  }
  if (!outcome.ok) return outcomeRefusalReadiness(input.mode, outcome);
  const selected = selectionOf(input.mode, outcome, input.selectedIndex);
  if (selected === null) return pendingChoiceReadiness(spec);
  if (input.createdSame === true) return createdRefusalReadiness(selected);
  return {
    phase: "ready",
    blocker: null,
    scienceRefusal: null,
    selectedCandidate: selected.candidate,
    selectedIndex: selected.index,
  };
}
