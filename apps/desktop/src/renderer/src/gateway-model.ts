/**
 * Pure Gateway cloning model for the desktop renderer.
 *
 * The module owns the nine owner-authorized Gateway actions, builds the exact
 * `GatewayBpParameters`, `GatewayLrParameters` or `GatewayBpLrParameters` from
 * the declared source sites, runs the registered `@slapgene/science` operation
 * and returns the science products verbatim. It never recomputes recombination
 * or sequence geometry: declarations and canonical sequences come from
 * `gateway-sites.ts` and the public science helpers, and every refusal code and
 * message is passed through unchanged.
 *
 * A plan carries the signature of the captured sources, declarations, order
 * and arity it was computed from, so a changed source revision, site
 * declaration, entry order or arity identifies a stale plan instead of being
 * silently reused.
 */
import type { Diagnostic, ScienceEngine, ScienceSequenceInput } from "@slapgene/core";
import {
  createSlapGeneScienceEngine,
  type GatewayAttKind,
  type GatewayAttVariant,
  type GatewayBpLrParameters,
  type GatewayBpParameters,
  type GatewayCompositionRole,
  type GatewayFragment,
  type GatewayLrParameters,
  type GatewayProduct,
  type GatewayStrand,
  type GatewayTopology,
} from "@slapgene/science";

import {
  gatewayAttSiteLabel,
  validateGatewaySiteRecord,
  type GatewaySourceSiteDeclaration,
  type GatewaySourceSnapshot,
} from "./gateway-sites";

export type GatewayMode = "bp" | "lr" | "bp-lr";
type GatewayArity = 1 | 2 | 3 | 4;
export type GatewayScienceOperation = "gateway-bp" | "gateway-lr" | "gateway-bp-lr";
type GatewayParameters = GatewayBpParameters | GatewayLrParameters | GatewayBpLrParameters;

/** The one typed command state shared by the menu and Gateway dialog. */
export interface GatewayCommand {
  readonly mode: GatewayMode;
  readonly arity: GatewayArity;
}

interface GatewayActionEntry {
  readonly actionId: string;
  readonly label: string;
  readonly command: GatewayCommand;
  readonly operation: GatewayScienceOperation;
}

const ACTIONS: readonly GatewayActionEntry[] = Object.freeze([
  {
    actionId: "actions:gateway-bp",
    label: "BP Cloning…",
    command: { mode: "bp", arity: 1 },
    operation: "gateway-bp",
  },
  {
    actionId: "actions:gateway-lr-1",
    label: "LR Cloning: One Fragment…",
    command: { mode: "lr", arity: 1 },
    operation: "gateway-lr",
  },
  {
    actionId: "actions:gateway-lr-2",
    label: "LR Cloning: Two Fragments…",
    command: { mode: "lr", arity: 2 },
    operation: "gateway-lr",
  },
  {
    actionId: "actions:gateway-lr-3",
    label: "LR Cloning: Three Fragments…",
    command: { mode: "lr", arity: 3 },
    operation: "gateway-lr",
  },
  {
    actionId: "actions:gateway-lr-4",
    label: "LR Cloning: Four Fragments…",
    command: { mode: "lr", arity: 4 },
    operation: "gateway-lr",
  },
  {
    actionId: "actions:gateway-bp-lr-1",
    label: "BP + LR Cloning: One Fragment…",
    command: { mode: "bp-lr", arity: 1 },
    operation: "gateway-bp-lr",
  },
  {
    actionId: "actions:gateway-bp-lr-2",
    label: "BP + LR Cloning: Two Fragments…",
    command: { mode: "bp-lr", arity: 2 },
    operation: "gateway-bp-lr",
  },
  {
    actionId: "actions:gateway-bp-lr-3",
    label: "BP + LR Cloning: Three Fragments…",
    command: { mode: "bp-lr", arity: 3 },
    operation: "gateway-bp-lr",
  },
  {
    actionId: "actions:gateway-bp-lr-4",
    label: "BP + LR Cloning: Four Fragments…",
    command: { mode: "bp-lr", arity: 4 },
    operation: "gateway-bp-lr",
  },
]);

/** The nine authorized Gateway actions in menu order. */
export const GATEWAY_ACTIONS: readonly GatewayActionEntry[] = ACTIONS;

/** Resolve a menu action id to its typed command, or null when unavailable. */
export function gatewayCommandForAction(actionId: string): GatewayCommand | null {
  const entry = ACTIONS.find((candidate) => candidate.actionId === actionId);
  return entry === undefined ? null : entry.command;
}

/** Resolve a typed command to its exact menu action id. */
function gatewayActionForCommand(command: GatewayCommand): string | null {
  if (command.mode === "bp") return command.arity === 1 ? "actions:gateway-bp" : null;
  if (!Number.isInteger(command.arity) || command.arity < 1 || command.arity > 4) return null;
  if (command.mode === "lr") return `actions:gateway-lr-${String(command.arity)}`;
  if (command.mode === "bp-lr") return `actions:gateway-bp-lr-${String(command.arity)}`;
  return null;
}

/** The science operation id for a mode, or null for an unknown mode. */
function gatewayOperationForMode(mode: GatewayMode): GatewayScienceOperation | null {
  switch (mode) {
    case "bp":
      return "gateway-bp";
    case "lr":
      return "gateway-lr";
    case "bp-lr":
      return "gateway-bp-lr";
  }
}

/** One source snapshot with its validated site declaration. */
export interface GatewaySourceSelection {
  readonly snapshot: GatewaySourceSnapshot;
  readonly declaration: GatewaySourceSiteDeclaration;
}

export interface GatewayBpInputs {
  readonly mode: "bp";
  readonly donor: GatewaySourceSelection;
  readonly insert: GatewaySourceSelection;
}

export interface GatewayLrInputs {
  readonly mode: "lr";
  readonly destination: GatewaySourceSelection;
  readonly entryClones: readonly GatewaySourceSelection[];
}

export interface GatewayBpLrPairInputs {
  readonly insert: GatewaySourceSelection;
  readonly donor: GatewaySourceSelection;
}

export interface GatewayBpLrInputs {
  readonly mode: "bp-lr";
  readonly destination: GatewaySourceSelection;
  readonly fragments: readonly GatewayBpLrPairInputs[];
}

export type GatewayPlanInputs = GatewayBpInputs | GatewayLrInputs | GatewayBpLrInputs;

interface SourceSelectionSignature {
  readonly snapshot: readonly unknown[];
  readonly declaration: readonly unknown[];
}

function featureSignature(feature: GatewaySourceSnapshot["features"][number]): readonly unknown[] {
  return [
    feature.id,
    feature.name,
    feature.type,
    feature.strand,
    feature.location.kind,
    feature.location.segments.map((segment) => [segment.start, segment.end]),
    feature.color,
    feature.qualifiers.map((qualifier) => [qualifier.key, qualifier.value]),
    feature.originNodeId,
    feature.metadata,
  ];
}

function primerSignature(primer: GatewaySourceSnapshot["primers"][number]): readonly unknown[] {
  return [
    primer.id,
    primer.name,
    primer.sequence,
    primer.notes,
    primer.color,
    primer.phosphorylated5Prime,
    primer.dateAdded,
    primer.metadata,
  ];
}

function selectionSignature(selection: GatewaySourceSelection): SourceSelectionSignature {
  const snapshot = selection.snapshot;
  const declaration = selection.declaration;
  return {
    snapshot: [
      snapshot.documentId,
      snapshot.name,
      snapshot.revision,
      snapshot.topology,
      snapshot.residues,
      snapshot.length,
      snapshot.range === null ? null : [snapshot.range.start, snapshot.range.end],
      snapshot.features.map(featureSignature),
      snapshot.primers.map(primerSignature),
    ],
    declaration: [
      declaration.documentId,
      declaration.documentName,
      declaration.revision,
      declaration.topology,
      declaration.range === null ? null : [declaration.range.start, declaration.range.end],
      declaration.labels,
      declaration.sites.map((site) => [
        site.kind,
        site.variant,
        site.strand,
        site.start,
        site.end,
        site.coreStart,
        site.coreEnd,
      ]),
    ],
  };
}

/**
 * Stable signature of the molecule-affecting inputs of one Gateway plan:
 * source identity and revision, topology, residues, annotations, declaration
 * coordinates, ordered source order and arity. Names/labels are included where
 * the default product name derives from them.
 */
export function gatewayInputsSignature(inputs: GatewayPlanInputs): string {
  switch (inputs.mode) {
    case "bp":
      return JSON.stringify([
        "gateway-inputs-v1",
        "bp",
        1,
        selectionSignature(inputs.donor),
        selectionSignature(inputs.insert),
      ]);
    case "lr":
      return JSON.stringify([
        "gateway-inputs-v1",
        "lr",
        inputs.entryClones.length,
        selectionSignature(inputs.destination),
        inputs.entryClones.map(selectionSignature),
      ]);
    case "bp-lr":
      return JSON.stringify([
        "gateway-inputs-v1",
        "bp-lr",
        inputs.fragments.length,
        selectionSignature(inputs.destination),
        inputs.fragments.map((pair) => [
          selectionSignature(pair.insert),
          selectionSignature(pair.donor),
        ]),
      ]);
  }
}

interface GatewayDefaultNames {
  readonly entryCloneNames: readonly string[];
  readonly productName: string;
}

/** Default product names for the dialog's create action and History label. */
function defaultGatewayProductNames(inputs: GatewayPlanInputs): GatewayDefaultNames {
  switch (inputs.mode) {
    case "bp":
      return {
        entryCloneNames: [],
        productName: `${inputs.insert.snapshot.name} + ${inputs.donor.snapshot.name} Entry Clone`,
      };
    case "lr": {
      const entryNames = inputs.entryClones.map((entry) => entry.snapshot.name);
      return {
        entryCloneNames: [],
        productName: `${[...entryNames, inputs.destination.snapshot.name].join(" + ")} Expression Clone`,
      };
    }
    case "bp-lr": {
      const entryCloneNames = inputs.fragments.map(
        (pair) => `${pair.insert.snapshot.name} + ${pair.donor.snapshot.name} Entry Clone`,
      );
      return {
        entryCloneNames,
        productName: `${[...entryCloneNames, inputs.destination.snapshot.name].join(" + ")} Expression Clone`,
      };
    }
  }
}

/** One contribution entry in normalized preview coordinates. */
interface GatewayCompositionViewEntry {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly orientation: GatewayStrand;
  readonly strandLabel: "+" | "-";
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly sourceStart: number;
}

/** One result site normalized for previews and annotation names. */
interface GatewayResultSiteView {
  readonly name: string;
  readonly kind: GatewayAttKind;
  readonly variant: GatewayAttVariant;
  readonly strand: GatewayStrand;
  readonly strandLabel: "+" | "-";
  readonly start: number;
  readonly end: number;
  readonly coreStart: number;
  readonly coreEnd: number;
  readonly length: number;
}

/** One recombination junction normalized for previews (never a homology). */
interface GatewayJunctionView {
  readonly index: number;
  readonly name: string;
  readonly kind: GatewayAttKind;
  readonly variant: GatewayAttVariant;
  readonly strand: GatewayStrand;
  readonly strandLabel: "+" | "-";
  readonly position: number;
  readonly leftRole: GatewayCompositionRole;
  readonly leftIndex: number;
  readonly rightRole: GatewayCompositionRole;
  readonly rightIndex: number;
}

/** Exact rendered view of one science product; no sequence is recomputed. */
export interface GatewayProductView {
  readonly residues: string;
  readonly length: number;
  readonly topology: GatewayTopology;
  readonly circular: boolean;
  readonly composition: readonly GatewayCompositionViewEntry[];
  readonly sites: readonly GatewayResultSiteView[];
  readonly junctions: readonly GatewayJunctionView[];
}

function strandLabel(strand: GatewayStrand): "+" | "-" {
  return strand === 1 ? "+" : "-";
}

/** Normalize one science product into preview rows preserving every value. */
function gatewayProductView(product: GatewayProduct): GatewayProductView {
  const sites = product.sites.map(
    (site): GatewayResultSiteView => ({
      name: gatewayAttSiteLabel(site.kind, site.variant, site.strand),
      kind: site.kind,
      variant: site.variant,
      strand: site.strand,
      strandLabel: strandLabel(site.strand),
      start: site.start,
      end: site.end,
      coreStart: site.coreStart,
      coreEnd: site.coreEnd,
      length: site.end - site.start,
    }),
  );
  return {
    residues: product.residues,
    length: product.length,
    topology: product.topology,
    circular: product.circular,
    composition: product.composition.map((entry) => ({
      role: entry.role,
      index: entry.index,
      orientation: entry.orientation,
      strandLabel: strandLabel(entry.orientation),
      start: entry.start,
      end: entry.end,
      length: entry.length,
      sourceStart: entry.sourceStart,
    })),
    sites,
    junctions: product.junctions.map((junction, index) => ({
      index,
      name: gatewayAttSiteLabel(junction.kind, junction.variant, junction.strand),
      kind: junction.kind,
      variant: junction.variant,
      strand: junction.strand,
      strandLabel: strandLabel(junction.strand),
      position: junction.position,
      leftRole: junction.leftRole,
      leftIndex: junction.leftIndex,
      rightRole: junction.rightRole,
      rightIndex: junction.rightIndex,
    })),
  };
}

interface GatewayBuildRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly inputSignature: string;
  readonly command: GatewayCommand | null;
  readonly operation: GatewayScienceOperation | null;
}

interface GatewayBuiltRequest {
  readonly ok: true;
  readonly actionId: string;
  readonly command: GatewayCommand;
  readonly operation: GatewayScienceOperation;
  readonly inputSignature: string;
  readonly parameters: GatewayParameters;
  readonly scienceInput: ScienceSequenceInput;
  readonly host: GatewaySourceSnapshot;
}

type GatewayBuildOutcome = GatewayBuiltRequest | GatewayBuildRefusal;

function validateSelection(
  selection: GatewaySourceSelection,
  subject: string,
):
  | { readonly ok: true; readonly fragment: GatewayFragment }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
    } {
  if (
    typeof selection !== "object" ||
    selection === null ||
    typeof selection.snapshot !== "object" ||
    selection.snapshot === null ||
    typeof selection.declaration !== "object" ||
    selection.declaration === null
  ) {
    return {
      ok: false,
      code: "gateway.model.invalid-input",
      message: `${subject} needs a captured source snapshot and its site declaration`,
    };
  }
  const validated = validateGatewaySiteRecord(selection.snapshot, selection.declaration);
  if (!validated.ok) return validated;
  return { ok: true, fragment: validated.fragment };
}

function scienceInputFor(host: GatewaySourceSnapshot): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: host.topology,
    strandedness: "double",
    residues: host.residues,
  };
}

function commandFailure(
  inputSignature: string,
  code: string,
  message: string,
  command: GatewayCommand | null = null,
): GatewayBuildRefusal {
  return {
    ok: false,
    code,
    message,
    inputSignature,
    command,
    operation: command === null ? null : gatewayOperationForMode(command.mode),
  };
}

function fragmentFailure(
  inputSignature: string,
  command: GatewayCommand,
  code: string,
  message: string,
): GatewayBuildRefusal {
  return {
    ok: false,
    code,
    message,
    inputSignature,
    command,
    operation: gatewayOperationForMode(command.mode),
  };
}

function buildBpRequest(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "bp" }>,
  inputSignature: string,
): GatewayBuildOutcome {
  const command: GatewayCommand = { mode: "bp", arity: 1 };
  const actionId = gatewayActionForCommand(command);
  if (actionId === null) {
    return commandFailure(
      inputSignature,
      "gateway.model.invalid-mode",
      "Invalid BP Gateway command",
    );
  }
  const donor = validateSelection(inputs.donor, "BP donor vector");
  if (!donor.ok) return fragmentFailure(inputSignature, command, donor.code, donor.message);
  const insert = validateSelection(inputs.insert, "BP insert fragment");
  if (!insert.ok) return fragmentFailure(inputSignature, command, insert.code, insert.message);
  const parameters: GatewayBpParameters = {
    donor: donor.fragment,
    insert: insert.fragment,
  };
  return {
    ok: true,
    actionId,
    command,
    operation: "gateway-bp",
    inputSignature,
    parameters,
    scienceInput: scienceInputFor(inputs.donor.snapshot),
    host: inputs.donor.snapshot,
  };
}

function arityCommandFailure(
  inputSignature: string,
  mode: "lr" | "bp-lr",
  arity: number,
  label: string,
): GatewayBuildRefusal {
  return commandFailure(
    inputSignature,
    "gateway.model.arity",
    `${label} accepts 1 to 4 ordered ${mode === "lr" ? "entry clones" : "fragment pairs"}, received ${String(arity)}`,
  );
}

function lrCommand(
  inputSignature: string,
  arity: number,
):
  | { readonly ok: true; readonly command: GatewayCommand; readonly actionId: string }
  | { readonly ok: false; readonly refusal: GatewayBuildRefusal } {
  if (!Number.isInteger(arity) || arity < 1 || arity > 4) {
    return {
      ok: false,
      refusal: arityCommandFailure(inputSignature, "lr", arity, "Gateway LR"),
    };
  }
  const command: GatewayCommand = { mode: "lr", arity: arity as GatewayArity };
  const actionId = gatewayActionForCommand(command);
  if (actionId === null) {
    return {
      ok: false,
      refusal: commandFailure(
        inputSignature,
        "gateway.model.arity",
        "Invalid LR Gateway arity",
        command,
      ),
    };
  }
  return { ok: true, command, actionId };
}

function bplrCommand(
  inputSignature: string,
  arity: number,
):
  | { readonly ok: true; readonly command: GatewayCommand; readonly actionId: string }
  | { readonly ok: false; readonly refusal: GatewayBuildRefusal } {
  if (!Number.isInteger(arity) || arity < 1 || arity > 4) {
    return {
      ok: false,
      refusal: arityCommandFailure(inputSignature, "bp-lr", arity, "Gateway BP + LR"),
    };
  }
  const command: GatewayCommand = { mode: "bp-lr", arity: arity as GatewayArity };
  const actionId = gatewayActionForCommand(command);
  if (actionId === null) {
    return {
      ok: false,
      refusal: commandFailure(
        inputSignature,
        "gateway.model.arity",
        "Invalid BP + LR Gateway arity",
        command,
      ),
    };
  }
  return { ok: true, command, actionId };
}

function validateEntryClones(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "lr" }>,
):
  | { readonly ok: true; readonly fragments: readonly GatewayFragment[] }
  | { readonly ok: false; readonly code: string; readonly message: string } {
  const fragments: GatewayFragment[] = [];
  for (const [index, entry] of inputs.entryClones.entries()) {
    const validated = validateSelection(entry, `LR entry clone ${String(index + 1)}`);
    if (!validated.ok) return { ok: false, code: validated.code, message: validated.message };
    fragments.push(validated.fragment);
  }
  return { ok: true, fragments };
}

function validateBpLrPairs(inputs: Extract<GatewayPlanInputs, { readonly mode: "bp-lr" }>):
  | {
      readonly ok: true;
      readonly fragments: readonly {
        readonly insert: GatewayFragment;
        readonly donor: GatewayFragment;
      }[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string } {
  const fragments: { readonly insert: GatewayFragment; readonly donor: GatewayFragment }[] = [];
  for (const [index, pair] of inputs.fragments.entries()) {
    if (typeof pair !== "object" || pair === null) {
      return {
        ok: false,
        code: "gateway.model.invalid-input",
        message: `BP + LR pair ${String(index + 1)} needs an insert and a donor vector`,
      };
    }
    const insert = validateSelection(pair.insert, `BP + LR pair ${String(index + 1)} insert`);
    if (!insert.ok) return { ok: false, code: insert.code, message: insert.message };
    const donor = validateSelection(pair.donor, `BP + LR pair ${String(index + 1)} donor`);
    if (!donor.ok) return { ok: false, code: donor.code, message: donor.message };
    fragments.push({ insert: insert.fragment, donor: donor.fragment });
  }
  return { ok: true, fragments };
}

function buildLrRequest(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "lr" }>,
  inputSignature: string,
): GatewayBuildOutcome {
  const commandResult = lrCommand(inputSignature, inputs.entryClones.length);
  if (!commandResult.ok) return commandResult.refusal;
  const { command, actionId } = commandResult;
  const destination = validateSelection(inputs.destination, "LR destination vector");
  if (!destination.ok) {
    return fragmentFailure(inputSignature, command, destination.code, destination.message);
  }
  const entries = validateEntryClones(inputs);
  if (!entries.ok) {
    return fragmentFailure(inputSignature, command, entries.code, entries.message);
  }
  const parameters: GatewayLrParameters = {
    destination: destination.fragment,
    entryClones: [...entries.fragments],
  };
  return {
    ok: true,
    actionId,
    command,
    operation: "gateway-lr",
    inputSignature,
    parameters,
    scienceInput: scienceInputFor(inputs.destination.snapshot),
    host: inputs.destination.snapshot,
  };
}

function buildBpLrRequest(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "bp-lr" }>,
  inputSignature: string,
): GatewayBuildOutcome {
  const commandResult = bplrCommand(inputSignature, inputs.fragments.length);
  if (!commandResult.ok) return commandResult.refusal;
  const { command, actionId } = commandResult;
  const destination = validateSelection(inputs.destination, "BP + LR destination vector");
  if (!destination.ok) {
    return fragmentFailure(inputSignature, command, destination.code, destination.message);
  }
  const pairs = validateBpLrPairs(inputs);
  if (!pairs.ok) return fragmentFailure(inputSignature, command, pairs.code, pairs.message);
  const parameters: GatewayBpLrParameters = {
    fragments: [...pairs.fragments],
    destination: destination.fragment,
  };
  return {
    ok: true,
    actionId,
    command,
    operation: "gateway-bp-lr",
    inputSignature,
    parameters,
    scienceInput: scienceInputFor(inputs.destination.snapshot),
    host: inputs.destination.snapshot,
  };
}

/**
 * Build the exact Gateway request parameters and the one DNA science input.
 *
 * Every declaration is validated against its captured snapshot first (so a
 * stale revision or topology refuses as `gateway.sites.*`); topology and kind
 * pairing rules remain the science operation's own refusals, passed verbatim.
 */
function buildGatewayRequest(inputs: GatewayPlanInputs): GatewayBuildOutcome {
  const inputSignature = gatewayInputsSignature(inputs);
  switch (inputs.mode) {
    case "bp":
      return buildBpRequest(inputs, inputSignature);
    case "lr":
      return buildLrRequest(inputs, inputSignature);
    case "bp-lr":
      return buildBpLrRequest(inputs, inputSignature);
  }
}

let sharedEngine: ScienceEngine | null = null;

/** The shared in-process science engine the renderer uses; no IPC boundary. */
export function gatewayScienceEngine(): ScienceEngine {
  sharedEngine ??= createSlapGeneScienceEngine();
  return sharedEngine;
}

interface GatewayPlanOptions {
  readonly engine?: ScienceEngine;
  readonly requestId?: string;
}

interface GatewayPlanFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly diagnostics: readonly Diagnostic[];
  readonly inputSignature: string;
  readonly command: GatewayCommand | null;
  readonly operation: GatewayScienceOperation | null;
  readonly parameters: GatewayParameters | null;
}

export interface GatewayPlanSuccess {
  readonly ok: true;
  readonly actionId: string;
  readonly command: GatewayCommand;
  readonly operation: GatewayScienceOperation;
  readonly inputSignature: string;
  readonly parameters: GatewayParameters;
  /** One DNA source input sent with the request. */
  readonly scienceInput: ScienceSequenceInput;
  /** BP: the Entry Clone; LR/BP+LR: the final Expression Clone. */
  readonly product: GatewayProduct;
  /** BP+LR intermediate Entry Clones in order; empty for BP and LR. */
  readonly entryClones: readonly GatewayProduct[];
  readonly productName: string;
  readonly entryCloneNames: readonly string[];
  readonly view: GatewayProductView;
  readonly entryCloneViews: readonly GatewayProductView[];
}

export type GatewayPlanOutcome = GatewayPlanSuccess | GatewayPlanFailure;

function failureDiagnostic(
  result: Extract<Awaited<ReturnType<ScienceEngine["run"]>>, { readonly status: "error" }>,
): { readonly code: string; readonly message: string } {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

function requestPlanFailure(
  built: GatewayBuiltRequest,
  code: string,
  message: string,
  diagnostics: readonly Diagnostic[] = [],
): GatewayPlanFailure {
  return {
    ok: false,
    code,
    message,
    diagnostics,
    inputSignature: built.inputSignature,
    command: built.command,
    operation: built.operation,
    parameters: built.parameters,
  };
}

function extractedProducts(
  operation: GatewayScienceOperation,
  value: unknown,
): { readonly product: GatewayProduct; readonly entryClones: readonly GatewayProduct[] } | null {
  if (operation === "gateway-bp" || operation === "gateway-lr") {
    const output = value as { readonly product?: GatewayProduct };
    if (output.product === undefined) return null;
    return { product: output.product, entryClones: [] };
  }
  const output = value as {
    readonly entryClones?: readonly GatewayProduct[];
    readonly product?: GatewayProduct;
  };
  if (output.product === undefined || output.entryClones === undefined) return null;
  return { product: output.product, entryClones: output.entryClones };
}

function planSuccessFromProducts(
  inputs: GatewayPlanInputs,
  built: GatewayBuiltRequest,
  products: { readonly product: GatewayProduct; readonly entryClones: readonly GatewayProduct[] },
): GatewayPlanSuccess {
  const names = defaultGatewayProductNames(inputs);
  return {
    ok: true,
    actionId: built.actionId,
    command: built.command,
    operation: built.operation,
    inputSignature: built.inputSignature,
    parameters: built.parameters,
    scienceInput: built.scienceInput,
    product: products.product,
    entryClones: [...products.entryClones],
    productName: names.productName,
    entryCloneNames: names.entryCloneNames,
    view: gatewayProductView(products.product),
    entryCloneViews: products.entryClones.map(gatewayProductView),
  };
}

function outcomeFromScienceResult(
  inputs: GatewayPlanInputs,
  built: GatewayBuiltRequest,
  result: Awaited<ReturnType<ScienceEngine["run"]>>,
): GatewayPlanOutcome {
  if (result.status !== "ok") {
    const failure = failureDiagnostic(result);
    return requestPlanFailure(built, failure.code, failure.message, result.diagnostics);
  }
  const value = result.outputs[0]?.value;
  if (value === undefined) {
    return requestPlanFailure(
      built,
      "science.invalid-output",
      `The ${built.operation} operation returned no output`,
    );
  }
  const products = extractedProducts(built.operation, value);
  if (products === null) {
    return requestPlanFailure(
      built,
      "science.invalid-output",
      `The ${built.operation} operation returned an incomplete product`,
    );
  }
  return planSuccessFromProducts(inputs, built, products);
}

/**
 * Plan and run one Gateway action. The exact science parameters are built
 * first; a successful run returns the science products and their normalized
 * views, while any refusal returns with no product field.
 */
export async function gatewayPlanGateway(
  inputs: GatewayPlanInputs,
  options: GatewayPlanOptions = {},
): Promise<GatewayPlanOutcome> {
  const built = buildGatewayRequest(inputs);
  if (!built.ok) {
    return {
      ok: false,
      code: built.code,
      message: built.message,
      diagnostics: [],
      inputSignature: built.inputSignature,
      command: built.command,
      operation: built.operation,
      parameters: null,
    };
  }
  const engine = options.engine ?? gatewayScienceEngine();
  const capability = engine.capabilities().find((entry) => entry.operation === built.operation);
  if (capability === undefined) {
    return requestPlanFailure(
      built,
      "science.unsupported-operation",
      `The science engine does not advertise ${built.operation}`,
    );
  }
  const requestId = options.requestId ?? `gateway-${built.operation}`;
  const result = await engine.run({
    schemaVersion: 1,
    requestId,
    operation: built.operation,
    capabilityVersion: capability.version,
    parameters: built.parameters,
    inputs: [built.scienceInput],
  });
  return outcomeFromScienceResult(inputs, built, result);
}
