/**
 * Pure dialog state helpers for the Gateway cloning wizard.
 *
 * Source capture, site extraction/declaration validation, science planning and
 * creation stay with the frozen Gateway models; this module only turns their
 * values into the dialog's role list, one-blocker readiness, preview facts and
 * reaction schematic. No sequence geometry, site chemistry or recombination is
 * recomputed here.
 */
import type { MoleculeDocument } from "@slapgene/core";
import type {
  GatewayAttKind,
  GatewayAttVariant,
  GatewayCompositionRole,
  GatewayStrand,
  GatewayTopology,
} from "@slapgene/science";

import type { CreateDocumentPayload, DocumentCreateResponse } from "../../../../shared/ipc";
import {
  captureGatewaySource,
  declareGatewaySites,
  extractGatewaySites,
  validateGatewaySiteRecord,
  type GatewayExplicitSite,
  type GatewaySiteRefusal,
  type GatewaySourceRange,
  type GatewaySourceSiteDeclaration,
  type GatewaySourceSnapshot,
} from "../../gateway-sites";
import {
  type GatewayBpLrInputs,
  type GatewayBpInputs,
  type GatewayCommand,
  type GatewayLrInputs,
  type GatewayPlanInputs,
  type GatewayPlanOutcome,
  type GatewayPlanSuccess,
  type GatewayScienceOperation,
  type GatewaySourceSelection,
  type GatewayProductView,
} from "../../gateway-model";
import {
  gatewayCreateProgressAfterFailure,
  runGatewayCreateSteps,
  type GatewayCreateProgress,
  type GatewayCreateRunResult,
  type GatewayCreationPlanOutcome,
  type GatewayCreationPlanSuccess,
  type GatewayCreatedStep,
} from "../../gateway-creation";
import type { ReactionSchematicView } from "../wizard/ReactionSchematic";

type GatewayRoleKind = GatewayCompositionRole;

export interface GatewayRoleSpec {
  readonly key: string;
  readonly label: string;
  readonly kind: GatewayRoleKind;
  readonly requiredTopology: GatewayTopology;
  readonly pairIndex?: number;
  readonly entryIndex?: number;
}

const CONSERVATIVE_FRAGMENT_PAIR_COUNT = 4;

function pairLabel(base: string, index: number, arity: number): string {
  return arity === 1 ? base : `${base} ${String(index + 1)}`;
}

/** The role rows for one Gateway command, in dialog order. */
export function gatewayRolesForCommand(command: GatewayCommand): readonly GatewayRoleSpec[] {
  if (command.mode === "bp") {
    return [
      {
        key: "insert",
        label: "attB Fragment",
        kind: "insert",
        requiredTopology: "linear",
      },
      {
        key: "donor",
        label: "Donor Vector",
        kind: "donor",
        requiredTopology: "circular",
      },
    ];
  }
  const arity = Math.max(1, Math.min(CONSERVATIVE_FRAGMENT_PAIR_COUNT, command.arity));
  if (command.mode === "lr") {
    const entries: GatewayRoleSpec[] = [];
    for (let index = 0; index < arity; index += 1) {
      entries.push({
        key: `entry-${String(index + 1)}`,
        label: `Entry Clone ${String(index + 1)}`,
        kind: "entry",
        requiredTopology: "circular",
        entryIndex: index,
      });
    }
    return [
      ...entries,
      {
        key: "destination",
        label: "Destination Vector",
        kind: "destination",
        requiredTopology: "circular",
      },
    ];
  }
  const pairs: GatewayRoleSpec[] = [];
  for (let index = 0; index < arity; index += 1) {
    pairs.push(
      {
        key: `pair-${String(index + 1)}-insert`,
        label: pairLabel("attB Fragment", index, arity),
        kind: "insert",
        requiredTopology: "linear",
        pairIndex: index,
      },
      {
        key: `pair-${String(index + 1)}-donor`,
        label: pairLabel("Donor Vector", index, arity),
        kind: "donor",
        requiredTopology: "circular",
        pairIndex: index,
      },
    );
  }
  return [
    ...pairs,
    {
      key: "destination",
      label: "Destination Vector",
      kind: "destination",
      requiredTopology: "circular",
    },
  ];
}

export function gatewayDialogTitle(command: GatewayCommand): string {
  if (command.mode === "bp") return "Gateway BP Cloning";
  if (command.mode === "lr") {
    return `Gateway LR Cloning (${String(command.arity)} Fragment${command.arity === 1 ? "" : "s"})`;
  }
  return `Gateway BP + LR Cloning (${String(command.arity)} Fragment Pair${command.arity === 1 ? "" : "s"})`;
}

export function gatewayDialogHint(command: GatewayCommand): string {
  const operation = gatewayOperationFor(command);
  if (command.mode === "bp") {
    return `Runs the in-process ${operation} operation over one linear attB fragment and one circular attP donor vector. Declare the two ordered att sites on each source from annotations or explicitly; the science products, diagnostics and refusals are authoritative and shown verbatim.`;
  }
  if (command.mode === "lr") {
    return `Runs the in-process ${operation} operation over ${String(command.arity)} ordered circular entry clone${command.arity === 1 ? "" : "s"} and one circular attR destination vector. Declare the two ordered att sites on each source from annotations or explicitly; the science products, diagnostics and refusals are authoritative and shown verbatim.`;
  }
  return `Runs the in-process ${operation} operation over ${String(command.arity)} ordered attB fragment and attP donor pair${command.arity === 1 ? "" : "s"} plus one circular attR destination vector. Each pair yields an intermediate Entry Clone and then the final Expression Clone; every product, diagnostic and refusal comes from the science operation verbatim.`;
}

export function gatewayOperationFor(command: GatewayCommand): GatewayScienceOperation {
  if (command.mode === "bp") return "gateway-bp";
  return command.mode === "lr" ? "gateway-lr" : "gateway-bp-lr";
}

function gatewayRoleLabel(role: GatewayRoleKind, index: number): string {
  switch (role) {
    case "donor":
      return "Donor Vector";
    case "insert":
      return "attB Fragment";
    case "destination":
      return "Destination Vector";
    case "entry":
      return `Entry Clone ${String(index + 1)}`;
  }
}

export interface GatewayRoleSourceState {
  readonly documentId: string;
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly declaration: GatewaySourceSiteDeclaration | null;
  readonly declarationError: GatewaySiteRefusal | null;
}

export const EMPTY_GATEWAY_ROLE_SOURCE: GatewayRoleSourceState = Object.freeze({
  documentId: "",
  rangeStart: "",
  rangeEnd: "",
  declaration: null,
  declarationError: null,
});

export function emptyGatewayRoleSources(
  command: GatewayCommand,
): Readonly<Record<string, GatewayRoleSourceState>> {
  const sources: Record<string, GatewayRoleSourceState> = {};
  for (const role of gatewayRolesForCommand(command)) sources[role.key] = EMPTY_GATEWAY_ROLE_SOURCE;
  return sources;
}

export interface GatewayRoleResolution {
  readonly role: GatewayRoleSpec;
  readonly document: MoleculeDocument | null;
  readonly snapshot: GatewaySourceSnapshot | null;
  readonly declaration: GatewaySourceSiteDeclaration | null;
  readonly declarationSource: "none" | "extracted" | "explicit";
  readonly status: "ready" | "missing" | "refused";
  readonly refusal: GatewaySiteRefusal | null;
  readonly selection: GatewaySourceSelection | null;
  readonly range: GatewaySourceRange | null;
}

function refusalOf(code: string, message: string): GatewaySiteRefusal {
  return { ok: false, code, message };
}

type RangeParse =
  | { readonly ok: true; readonly range: GatewaySourceRange | null }
  | GatewaySiteRefusal;

function parseCapturedRange(state: GatewayRoleSourceState): RangeParse {
  const startText = state.rangeStart.trim();
  const endText = state.rangeEnd.trim();
  if (startText === "" && endText === "") return { ok: true, range: null };
  if (startText === "" || endText === "") {
    return refusalOf(
      "gateway.sites.out-of-range",
      "Enter both start and end of the captured source range, or leave both blank for the whole source",
    );
  }
  const start = Number(startText);
  const end = Number(endText);
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    return refusalOf(
      "gateway.sites.out-of-range",
      `Captured range [${JSON.stringify(startText)}, ${JSON.stringify(endText)}) needs whole 0-based coordinates`,
    );
  }
  return { ok: true, range: { start, end } };
}

function refusedResolution(args: {
  readonly role: GatewayRoleSpec;
  readonly document: MoleculeDocument;
  readonly snapshot: GatewaySourceSnapshot | null;
  readonly declaration: GatewaySourceSiteDeclaration | null;
  readonly declarationSource: GatewayRoleResolution["declarationSource"];
  readonly refusal: GatewaySiteRefusal;
  readonly range: GatewaySourceRange | null;
}): GatewayRoleResolution {
  return {
    role: args.role,
    document: args.document,
    snapshot: args.snapshot,
    declaration: args.declaration,
    declarationSource: args.declarationSource,
    status: "refused",
    refusal: args.refusal,
    selection: null,
    range: args.range,
  };
}

function readyResolution(args: {
  readonly role: GatewayRoleSpec;
  readonly document: MoleculeDocument;
  readonly snapshot: GatewaySourceSnapshot;
  readonly declaration: GatewaySourceSiteDeclaration;
  readonly declarationSource: "extracted" | "explicit";
  readonly range: GatewaySourceRange | null;
}): GatewayRoleResolution {
  return {
    role: args.role,
    document: args.document,
    snapshot: args.snapshot,
    declaration: args.declaration,
    declarationSource: args.declarationSource,
    status: "ready",
    refusal: null,
    selection: { snapshot: args.snapshot, declaration: args.declaration },
    range: args.range,
  };
}

function missingRoleResolution(role: GatewayRoleSpec): GatewayRoleResolution {
  return {
    role,
    document: null,
    snapshot: null,
    declaration: null,
    declarationSource: "none",
    status: "missing",
    refusal: refusalOf(
      "gateway.dialog.source-missing",
      `Choose an open DNA document as the ${role.label}.`,
    ),
    selection: null,
    range: null,
  };
}

function resolveSnapshotSites(args: {
  readonly role: GatewayRoleSpec;
  readonly document: MoleculeDocument;
  readonly snapshot: GatewaySourceSnapshot;
  readonly state: GatewayRoleSourceState;
  readonly range: GatewaySourceRange | null;
}): GatewayRoleResolution {
  const { role, document, snapshot, state, range } = args;
  if (state.declarationError !== null) {
    return refusedResolution({
      role,
      document,
      snapshot,
      declaration: state.declaration,
      declarationSource: state.declaration === null ? "none" : "explicit",
      refusal: state.declarationError,
      range,
    });
  }
  if (state.declaration !== null) {
    const validated = validateGatewaySiteRecord(snapshot, state.declaration);
    if (!validated.ok) {
      return refusedResolution({
        role,
        document,
        snapshot,
        declaration: state.declaration,
        declarationSource: "explicit",
        refusal: validated,
        range,
      });
    }
    return readyResolution({
      role,
      document,
      snapshot,
      declaration: state.declaration,
      declarationSource: "explicit",
      range,
    });
  }
  const extracted = extractGatewaySites(snapshot);
  if (!extracted.ok) {
    return refusedResolution({
      role,
      document,
      snapshot,
      declaration: null,
      declarationSource: "none",
      refusal: extracted,
      range,
    });
  }
  return readyResolution({
    role,
    document,
    snapshot,
    declaration: extracted.declaration,
    declarationSource: "extracted",
    range,
  });
}

/** Resolve one role's current source, range and sites without mutating it. */
export function resolveGatewayRole(
  role: GatewayRoleSpec,
  documents: readonly MoleculeDocument[],
  state: GatewayRoleSourceState,
): GatewayRoleResolution {
  const document = documents.find((entry) => entry.documentId === state.documentId) ?? null;
  if (document === null) return missingRoleResolution(role);
  const parsedRange = parseCapturedRange(state);
  if (!parsedRange.ok) {
    return refusedResolution({
      role,
      document,
      snapshot: null,
      declaration: null,
      declarationSource: "none",
      refusal: parsedRange,
      range: null,
    });
  }
  const captured = captureGatewaySource(document, parsedRange.range ?? undefined);
  if (!captured.ok) {
    return refusedResolution({
      role,
      document,
      snapshot: null,
      declaration: null,
      declarationSource: "none",
      refusal: captured,
      range: parsedRange.range,
    });
  }
  return resolveSnapshotSites({
    role,
    document,
    snapshot: captured.snapshot,
    state,
    range: parsedRange.range,
  });
}

export function resolveGatewayRoles(
  command: GatewayCommand,
  documents: readonly MoleculeDocument[],
  sources: Readonly<Record<string, GatewayRoleSourceState>>,
): readonly GatewayRoleResolution[] {
  return gatewayRolesForCommand(command).map((role) =>
    resolveGatewayRole(role, documents, sources[role.key] ?? EMPTY_GATEWAY_ROLE_SOURCE),
  );
}

function selectionFor(
  resolutions: readonly GatewayRoleResolution[],
  key: string,
): GatewaySourceSelection | null {
  const resolution = resolutions.find((entry) => entry.role.key === key);
  return resolution?.selection ?? null;
}

function buildBpPlanInputs(resolutions: readonly GatewayRoleResolution[]): GatewayBpInputs | null {
  const donor = selectionFor(resolutions, "donor");
  const insert = selectionFor(resolutions, "insert");
  if (donor === null || insert === null) return null;
  return { mode: "bp", donor, insert };
}

function buildLrPlanInputs(
  resolutions: readonly GatewayRoleResolution[],
  arity: number,
): GatewayLrInputs | null {
  const destination = selectionFor(resolutions, "destination");
  if (destination === null) return null;
  const entryClones: GatewaySourceSelection[] = [];
  for (let index = 1; index <= arity; index += 1) {
    const entry = selectionFor(resolutions, `entry-${String(index)}`);
    if (entry === null) return null;
    entryClones.push(entry);
  }
  return { mode: "lr", destination, entryClones };
}

function buildBpLrPlanInputs(
  resolutions: readonly GatewayRoleResolution[],
  arity: number,
): GatewayBpLrInputs | null {
  const destination = selectionFor(resolutions, "destination");
  if (destination === null) return null;
  const fragments: {
    readonly insert: GatewaySourceSelection;
    readonly donor: GatewaySourceSelection;
  }[] = [];
  for (let index = 1; index <= arity; index += 1) {
    const insert = selectionFor(resolutions, `pair-${String(index)}-insert`);
    const donor = selectionFor(resolutions, `pair-${String(index)}-donor`);
    if (insert === null || donor === null) return null;
    fragments.push({ insert, donor });
  }
  return { mode: "bp-lr", destination, fragments };
}

/** Build the exact pure-model inputs when every role is ready, else null. */
export function buildGatewayPlanInputs(
  command: GatewayCommand,
  resolutions: readonly GatewayRoleResolution[],
): GatewayPlanInputs | null {
  if (resolutions.some((entry) => entry.status !== "ready" || entry.selection === null)) {
    return null;
  }
  switch (command.mode) {
    case "bp":
      return buildBpPlanInputs(resolutions);
    case "lr":
      return buildLrPlanInputs(resolutions, command.arity);
    case "bp-lr":
      return buildBpLrPlanInputs(resolutions, command.arity);
  }
}

export interface GatewayBlocker {
  readonly code: string;
  readonly message: string;
  readonly remedy: string;
  readonly origin: "pending" | "refused";
  readonly scienceRefusal: boolean;
}

interface GatewayReadiness {
  readonly phase: "ready" | "pending" | "refused";
  readonly blocker: GatewayBlocker | null;
}

const SOURCE_MISSING_REMEDY =
  "Choose an open DNA document for this role, or open one with Browse…, Recent… or by dropping a single DNA file.";

const STALE_SITE_CODES = new Set([
  "gateway.sites.stale-revision",
  "gateway.sites.topology-changed",
  "gateway.sites.range-changed",
  "gateway.sites.source-changed",
  "gateway.sites.source-mismatch",
]);

const EXACT_REMEDIES: Readonly<Record<string, string>> = {
  "gateway.sites.range-topology":
    "Leave the captured range blank for a circular source or use a linear source; Gateway never rotates or linearises a molecule silently.",
  "gateway.sites.missing":
    "Annotate the source with exactly two ordered documented att site features (for example attB1 and attB2r), or declare two ordered sites explicitly for the captured source.",
  "science.gateway.topology-mismatch":
    "Choose a source with the required topology: attB fragments and donor/entry substrates are matched as described in the hint; Gateway never changes topology silently.",
  "gateway.dialog.source-missing": SOURCE_MISSING_REMEDY,
};

/** One actionable remedy for a named Gateway/site/science refusal code. */
function gatewayRemedyForRefusal(code: string): string {
  if (STALE_SITE_CODES.has(code)) {
    return "Declare the two ordered sites again on the current source revision, range and topology.";
  }
  const exact = EXACT_REMEDIES[code];
  if (exact !== undefined) return exact;
  if (code.startsWith("gateway.sites.")) {
    return "Correct the declared site kind, variant, strand, start or range, or fix the source att site feature annotations named above.";
  }
  if (code.startsWith("science.gateway.")) {
    return "Check the declared att site kinds, variants, order and strand orientation on the sources named above.";
  }
  if (code.startsWith("gateway.creation.")) {
    return "Resolve the named annotation projection issue before creating the product; the source documents are never modified.";
  }
  return "Resolve the named refusal named above and try again.";
}

function pendingBlocker(code: string, message: string, remedy: string): GatewayBlocker {
  return { code, message, remedy, origin: "pending", scienceRefusal: false };
}

function refusedBlocker(code: string, message: string, remedy: string): GatewayBlocker {
  return {
    code,
    message,
    remedy,
    origin: "refused",
    scienceRefusal: code.startsWith("science."),
  };
}

interface GatewayReadinessArgs {
  readonly resolutions: readonly GatewayRoleResolution[];
  readonly running: boolean;
  readonly outcome: GatewayPlanOutcome | null;
  readonly creationOutcome: GatewayCreationPlanOutcome | null;
  readonly operation: GatewayScienceOperation;
}

function roleReadiness(resolutions: readonly GatewayRoleResolution[]): GatewayReadiness | null {
  for (const resolution of resolutions) {
    if (resolution.status === "ready") continue;
    const refusal = resolution.refusal;
    const code = refusal?.code ?? "gateway.dialog.source-missing";
    const message =
      refusal?.message ?? `Choose an open DNA document as the ${resolution.role.label}.`;
    if (resolution.status === "missing") {
      return {
        phase: "pending",
        blocker: pendingBlocker(code, message, SOURCE_MISSING_REMEDY),
      };
    }
    return {
      phase: "refused",
      blocker: refusedBlocker(code, message, gatewayRemedyForRefusal(code)),
    };
  }
  return null;
}

function scienceReadiness(args: {
  readonly outcome: GatewayPlanOutcome | null;
  readonly running: boolean;
  readonly operation: GatewayScienceOperation;
}): GatewayReadiness | null {
  if (args.outcome === null) {
    return {
      phase: "pending",
      blocker: pendingBlocker(
        args.running ? "gateway.request.running" : "gateway.request.pending",
        args.running
          ? `Running the Gateway ${args.operation} operation…`
          : "The Gateway operation has not run yet.",
        "Wait for the science operation to answer, or change a source or site declaration.",
      ),
    };
  }
  if (args.outcome.ok) return null;
  return {
    phase: "refused",
    blocker: refusedBlocker(
      args.outcome.code,
      args.outcome.message,
      gatewayRemedyForRefusal(args.outcome.code),
    ),
  };
}

function creationReadiness(creationOutcome: GatewayCreationPlanOutcome | null): GatewayReadiness {
  if (creationOutcome === null) {
    return {
      phase: "pending",
      blocker: pendingBlocker(
        "gateway.creation.pending",
        "Projecting the science product annotations…",
        "Wait for the product annotation projection to answer.",
      ),
    };
  }
  if (!creationOutcome.ok) {
    return {
      phase: "refused",
      blocker: refusedBlocker(
        creationOutcome.code,
        creationOutcome.message,
        gatewayRemedyForRefusal(creationOutcome.code),
      ),
    };
  }
  return { phase: "ready", blocker: null };
}

/** One-blocker readiness in role, request, science and creation order. */
export function gatewayReadiness(args: GatewayReadinessArgs): GatewayReadiness {
  const role = roleReadiness(args.resolutions);
  if (role !== null) return role;
  const science = scienceReadiness({
    outcome: args.outcome,
    running: args.running,
    operation: args.operation,
  });
  if (science !== null) return science;
  return creationReadiness(args.creationOutcome);
}

export interface GatewaySiteDraftFields {
  readonly kind: "" | GatewayAttKind;
  readonly variant: GatewayAttVariant;
  readonly strand: GatewayStrand;
  readonly start: string;
  readonly end: string;
}

export interface GatewayExplicitDraft {
  readonly site1: GatewaySiteDraftFields;
  readonly site2: GatewaySiteDraftFields;
}
// Draft starts and ends are 0-based coordinates on the selected source
// document (the same frame the workspace selection uses); declareGatewayDraft
// rebases them onto the captured range snapshot before science validation.

function emptySiteDraft(): GatewaySiteDraftFields {
  return { kind: "", variant: 1, strand: 1, start: "", end: "" };
}

export function emptyGatewayExplicitDraft(): GatewayExplicitDraft {
  return { site1: emptySiteDraft(), site2: emptySiteDraft() };
}

type ExplicitDraftParse =
  | { readonly ok: true; readonly sites: readonly [GatewayExplicitSite, GatewayExplicitSite] }
  | GatewaySiteRefusal;

function explicitStart(text: string, subject: string): number | GatewaySiteRefusal {
  const trimmed = text.trim();
  if (trimmed === "") {
    return refusalOf(
      "gateway.sites.out-of-range",
      `${subject} start is blank; enter a 0-based start coordinate or select a range on the workspace`,
    );
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 0) {
    return refusalOf(
      "gateway.sites.out-of-range",
      `${subject} start ${JSON.stringify(text)} is not a non-negative integer`,
    );
  }
  return value;
}

function explicitEnd(text: string, subject: string): number | undefined | GatewaySiteRefusal {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 0) {
    return refusalOf(
      "gateway.sites.span-length",
      `${subject} end ${JSON.stringify(text)} is not a non-negative integer`,
    );
  }
  return value;
}

function explicitSiteFromDraft(
  draft: GatewaySiteDraftFields,
  subject: string,
): GatewayExplicitSite | GatewaySiteRefusal {
  if (draft.kind === "") {
    return refusalOf(
      "gateway.sites.invalid-kind",
      `${subject} has no att kind; choose attB, attP, attL or attR`,
    );
  }
  const start = explicitStart(draft.start, subject);
  if (typeof start !== "number") return start;
  const end = explicitEnd(draft.end, subject);
  if (end !== undefined && typeof end !== "number") return end;
  return {
    kind: draft.kind,
    variant: draft.variant,
    strand: draft.strand,
    start,
    ...(end === undefined ? {} : { end }),
  };
}

/** Parse the explicit site form into the pure `declareGatewaySites` input. */
function explicitSitesFromDraft(draft: GatewayExplicitDraft): ExplicitDraftParse {
  const first = explicitSiteFromDraft(draft.site1, "Explicit Gateway site 1");
  if ("ok" in first) return first;
  const second = explicitSiteFromDraft(draft.site2, "Explicit Gateway site 2");
  if ("ok" in second) return second;
  return { ok: true, sites: [first, second] };
}

interface GatewayDeclarationOutcome {
  readonly ok: true;
  readonly declaration: GatewaySourceSiteDeclaration;
}

function snapshotRelativeSite(
  site: GatewayExplicitSite,
  snapshot: GatewaySourceSnapshot,
  index: number,
): { readonly ok: true; readonly site: GatewayExplicitSite } | GatewaySiteRefusal {
  const range = snapshot.range;
  if (range === null) return { ok: true, site };
  const subject = `Explicit Gateway site ${String(index + 1)}`;
  const outsideStart = site.start < range.start || site.start >= range.end;
  const outsideEnd = site.end !== undefined && (site.end <= range.start || site.end > range.end);
  if (outsideStart || outsideEnd) {
    return refusalOf(
      "gateway.sites.out-of-range",
      `${subject} coordinates (start ${String(site.start)}${
        site.end === undefined ? "" : `, end ${String(site.end)}`
      }) must lie inside the captured source range [${String(range.start)}, ${String(range.end)})`,
    );
  }
  return {
    ok: true,
    site: {
      ...site,
      start: site.start - range.start,
      ...(site.end === undefined ? {} : { end: site.end - range.start }),
    },
  };
}

function snapshotRelativeSites(
  snapshot: GatewaySourceSnapshot,
  sites: readonly [GatewayExplicitSite, GatewayExplicitSite],
): ExplicitDraftParse {
  const first = snapshotRelativeSite(sites[0], snapshot, 0);
  if (!first.ok) return first;
  const second = snapshotRelativeSite(sites[1], snapshot, 1);
  if (!second.ok) return second;
  return { ok: true, sites: [first.site, second.site] };
}

/** Validate and build an explicit declaration against the captured snapshot. */
export function declareGatewayDraft(
  snapshot: GatewaySourceSnapshot,
  draft: GatewayExplicitDraft,
): GatewayDeclarationOutcome | GatewaySiteRefusal {
  const parsed = explicitSitesFromDraft(draft);
  if (!parsed.ok) return parsed;
  const rebased = snapshotRelativeSites(snapshot, parsed.sites);
  if (!rebased.ok) return rebased;
  const declared = declareGatewaySites(snapshot, rebased.sites);
  if (!declared.ok) return declared;
  return { ok: true, declaration: declared.declaration };
}

export interface GatewayPreviewItem {
  readonly key: string;
  readonly label: string;
  readonly kind: "entry-clone" | "expression-clone";
  readonly index: number;
  readonly productName: string;
  readonly length: number;
  readonly historyLabel: string;
  readonly payload: CreateDocumentPayload;
  readonly view: GatewayProductView;
  readonly projection: GatewayCreationPlanSuccess["productDocument"]["projection"];
  readonly sourceNames: Readonly<Record<string, string>>;
}

function sourceNameKey(role: GatewayCompositionRole, index: number): string {
  return `${role}:${String(index)}`;
}

function finalSourceNames(
  inputs: GatewayPlanInputs,
  run: GatewayPlanSuccess,
): Readonly<Record<string, string>> {
  if (inputs.mode === "bp") {
    return {
      [sourceNameKey("donor", 0)]: inputs.donor.snapshot.name,
      [sourceNameKey("insert", 0)]: inputs.insert.snapshot.name,
    };
  }
  if (inputs.mode === "lr") {
    const names: Record<string, string> = {
      [sourceNameKey("destination", 0)]: inputs.destination.snapshot.name,
    };
    inputs.entryClones.forEach((entry, index) => {
      names[sourceNameKey("entry", index)] = entry.snapshot.name;
    });
    return names;
  }
  const names: Record<string, string> = {
    [sourceNameKey("destination", 0)]: inputs.destination.snapshot.name,
  };
  inputs.fragments.forEach((pair, index) => {
    names[sourceNameKey("entry", index)] =
      run.entryCloneNames[index] ??
      `${pair.insert.snapshot.name} + ${pair.donor.snapshot.name} Entry Clone`;
  });
  return names;
}

function intermediateSourceNames(
  inputs: Extract<GatewayPlanInputs, { readonly mode: "bp-lr" }>,
  index: number,
): Readonly<Record<string, string>> {
  const pair = inputs.fragments[index];
  if (pair === undefined) return {};
  return {
    [sourceNameKey("donor", 0)]: pair.donor.snapshot.name,
    [sourceNameKey("insert", 0)]: pair.insert.snapshot.name,
  };
}

/**
 * Exact preview items in creation order: BP+LR intermediate Entry Clones then
 * the final Expression Clone (or the sole Entry Clone for BP).
 */
export function gatewayPreviewItems(
  inputs: GatewayPlanInputs,
  run: GatewayPlanSuccess,
  plan: GatewayCreationPlanSuccess,
): readonly GatewayPreviewItem[] {
  const items: GatewayPreviewItem[] = [];
  plan.intermediateEntryClones.forEach((document, index) => {
    const view = run.entryCloneViews[index];
    if (view === undefined) return;
    items.push({
      key: `entry-${String(index)}`,
      label: `Entry Clone ${String(index + 1)}`,
      kind: "entry-clone",
      index,
      productName: document.productName,
      length: document.length,
      historyLabel: document.label,
      payload: document.payload,
      view,
      projection: document.projection,
      sourceNames: inputs.mode === "bp-lr" ? intermediateSourceNames(inputs, index) : {},
    });
  });
  const finalDocument = plan.productDocument;
  items.push({
    key: "final",
    label: finalDocument.kind === "entry-clone" ? "Entry Clone" : "Expression Clone",
    kind: finalDocument.kind,
    index: finalDocument.index,
    productName: finalDocument.productName,
    length: finalDocument.length,
    historyLabel: finalDocument.label,
    payload: finalDocument.payload,
    view: run.view,
    projection: finalDocument.projection,
    sourceNames: finalSourceNames(inputs, run),
  });
  return items;
}

interface GatewayCompositionDisplay {
  readonly index: number;
  readonly key: string;
  readonly roleLabel: string;
  readonly sourceName: string | null;
  readonly strandLabel: "+" | "-";
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly sourceStart: number;
}

interface GatewayJunctionDisplay {
  readonly id: string;
  readonly index: number;
  readonly name: string;
  readonly kind: GatewayAttKind;
  readonly variant: GatewayAttVariant;
  readonly strandLabel: "+" | "-";
  readonly position: number;
  readonly leftLabel: string;
  readonly rightLabel: string;
}

export function gatewayCompositionDisplays(
  view: GatewayProductView,
  sourceNames: Readonly<Record<string, string>>,
): readonly GatewayCompositionDisplay[] {
  return view.composition.map((entry, index) => ({
    index,
    key: `${entry.role}:${String(entry.index)}:${String(entry.start)}:${String(index)}`,
    roleLabel: gatewayRoleLabel(entry.role, entry.index),
    sourceName: sourceNames[sourceNameKey(entry.role, entry.index)] ?? null,
    strandLabel: entry.strandLabel,
    start: entry.start,
    end: entry.end,
    length: entry.length,
    sourceStart: entry.sourceStart,
  }));
}

export function gatewayJunctionDisplays(
  view: GatewayProductView,
  sourceNames: Readonly<Record<string, string>>,
): readonly GatewayJunctionDisplay[] {
  return view.junctions.map((junction) => {
    const leftName = sourceNames[sourceNameKey(junction.leftRole, junction.leftIndex)] ?? null;
    const rightName = sourceNames[sourceNameKey(junction.rightRole, junction.rightIndex)] ?? null;
    return {
      id: `gateway-junction-${String(junction.index)}`,
      index: junction.index,
      name: junction.name,
      kind: junction.kind,
      variant: junction.variant,
      strandLabel: junction.strandLabel,
      position: junction.position,
      leftLabel:
        leftName === null
          ? gatewayRoleLabel(junction.leftRole, junction.leftIndex)
          : `${gatewayRoleLabel(junction.leftRole, junction.leftIndex)} (${leftName})`,
      rightLabel:
        rightName === null
          ? gatewayRoleLabel(junction.rightRole, junction.rightIndex)
          : `${gatewayRoleLabel(junction.rightRole, junction.rightIndex)} (${rightName})`,
    };
  });
}

/** Reaction schematic for the selected science product; joins are att sites. */
export function gatewaySchematicView(args: {
  readonly view: GatewayProductView | null;
  readonly sourceNames: Readonly<Record<string, string>>;
  readonly blocker: GatewayBlocker | null;
}): ReactionSchematicView {
  if (args.view === null) {
    const state =
      args.blocker !== null && args.blocker.origin === "refused" ? "unavailable" : "pending";
    return {
      state,
      note:
        args.blocker?.message ??
        "Choose every Gateway source and declare its sites to see the product schematic.",
      topology: "circular",
      productLength: null,
      contributions: [],
      joins: [],
    };
  }
  const view = args.view;
  const composition = gatewayCompositionDisplays(view, args.sourceNames);
  const contributions = composition.map((entry) => ({
    key: entry.key,
    name: entry.sourceName === null ? entry.roleLabel : `${entry.roleLabel} · ${entry.sourceName}`,
    length: entry.length,
    orientation: entry.strandLabel,
    placement: { start: entry.start, end: entry.end },
  }));
  const joins = view.junctions.map((junction, index) => {
    const after =
      composition.find(
        (entry) =>
          entry.end === junction.position &&
          entry.roleLabel === gatewayRoleLabel(junction.leftRole, junction.leftIndex),
      ) ?? composition.find((entry) => entry.end === junction.position);
    return {
      key: `junction-${String(index)}`,
      number: index + 1,
      status: "resolved" as const,
      closure: false,
      afterKey: after?.key ?? null,
      fusionBoundary: junction.position,
      detail: `${junction.name} · ${junction.strandLabel} strand · att-site join`,
    };
  });
  return {
    state: "ready",
    note: null,
    topology: view.topology,
    productLength: view.length,
    contributions,
    joins,
  };
}

export function gatewayCreationOrderLines(plan: GatewayCreationPlanSuccess): readonly string[] {
  return plan.steps.map((step, index) => {
    const kind = step.kind === "entry-clone" ? "Entry Clone" : "Expression Clone";
    return `${String(index + 1)}. ${step.payload.name} · ${kind} · ${step.payload.topology ?? "circular"}`;
  });
}

interface GatewayDialogCreateArgs {
  readonly plan: GatewayCreationPlanSuccess;
  readonly alreadyCreated: readonly GatewayCreatedStep[];
  readonly isCancelled?: () => boolean;
  readonly onCreate: (
    payload: CreateDocumentPayload,
    summary: string,
  ) => Promise<DocumentCreateResponse | null>;
}

interface GatewayDialogCreateOutcome {
  readonly result: GatewayCreateRunResult;
  readonly progress: GatewayCreateProgress | null;
}

/**
 * Run the dialog's preflighted create steps in plan order through the shared
 * `runGatewayCreateSteps` helper, retaining partial progress for resume.
 */
export async function runGatewayDialogCreation(
  args: GatewayDialogCreateArgs,
): Promise<GatewayDialogCreateOutcome> {
  const result = await runGatewayCreateSteps(
    args.plan.steps,
    args.onCreate,
    args.alreadyCreated,
    args.isCancelled === undefined ? {} : { isCancelled: args.isCancelled },
  );
  const progress = result.ok
    ? null
    : gatewayCreateProgressAfterFailure({ planKey: args.plan.planKey, result });
  return { result, progress };
}
