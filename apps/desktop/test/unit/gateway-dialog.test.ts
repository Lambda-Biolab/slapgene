import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { DocumentCreateResponse } from "../../src/shared/ipc";
import {
  buildGatewayCreationPlan,
  createdGatewayStepsForPlan,
  type GatewayCreatedStep,
} from "../../src/renderer/src/gateway-creation";
import {
  gatewayPlanGateway,
  type GatewayBpInputs,
  type GatewayBpLrInputs,
  type GatewayLrInputs,
  type GatewayPlanInputs,
  type GatewaySourceSelection,
} from "../../src/renderer/src/gateway-model";
import { GatewayDialog } from "../../src/renderer/src/components/gateway/GatewayDialog";
import { GatewaySourcePanel } from "../../src/renderer/src/components/gateway/gateway-source-panel";
import {
  GatewayCreationOrder,
  GatewayOverview,
  GatewayProductPreview,
} from "../../src/renderer/src/components/gateway/gateway-product-preview";
import {
  EMPTY_GATEWAY_ROLE_SOURCE,
  buildGatewayPlanInputs,
  declareGatewayDraft,
  emptyGatewayExplicitDraft,
  emptyGatewayRoleSources,
  gatewayCompositionDisplays,
  gatewayCreationOrderLines,
  gatewayDialogTitle,
  gatewayJunctionDisplays,
  gatewayPreviewItems,
  gatewayReadiness,
  gatewayRolesForCommand,
  gatewaySchematicView,
  resolveGatewayRole,
  resolveGatewayRoles,
  runGatewayDialogCreation,
  type GatewayExplicitDraft,
  type GatewayRoleSourceState,
} from "../../src/renderer/src/components/gateway/gateway-dialog-model";
import {
  BPLR_SCHEMES,
  ENTRY_BACKBONES,
  bpExpectedSites,
  destinationFragment,
  donorFragment,
  entryFragment,
  fixtureSiteLabel,
  insertFragment,
  oracleProduct,
} from "../fixtures/gateway/chemistry";
import type { GatewayFragment } from "@slapgene/science";
import { fragmentDocument, regionFeature, requireSelection } from "../fixtures/gateway/sources";

const GATEWAY_BP_HISTORY_LABEL = "GATEWAY BP CLONING";
const GATEWAY_LR_HISTORY_LABEL = "GATEWAY LR CLONING";

const noop = (): void => undefined;
const createNull = async (): Promise<null> => null;

async function planGatewayCreation(inputs: GatewayPlanInputs) {
  const run = await gatewayPlanGateway(inputs);
  if (!run.ok) {
    return {
      ok: false as const,
      code: run.code,
      message: run.message,
      inputSignature: run.inputSignature,
      diagnostics: run.diagnostics,
    };
  }
  return buildGatewayCreationPlan(inputs, run);
}

function pick<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new RangeError(`fixture item ${String(index)} missing`);
  return value;
}

function circularFragmentFromProduct(product: ReturnType<typeof oracleProduct>): GatewayFragment {
  return { residues: product.residues, topology: "circular", sites: product.sites };
}

function bpFixtures(): {
  readonly donorDocument: MoleculeDocument;
  readonly insertDocument: MoleculeDocument;
  readonly inputs: GatewayBpInputs;
  readonly donor: ReturnType<typeof donorFragment>;
  readonly insert: ReturnType<typeof insertFragment>;
  readonly oracle: ReturnType<typeof oracleProduct>;
} {
  const descriptor = pick(BPLR_SCHEMES[1].fragments, 0);
  const donor = donorFragment(
    descriptor.leftVariant,
    descriptor.leftStrand,
    descriptor.rightVariant,
    descriptor.rightStrand,
  );
  const insert = insertFragment(
    descriptor.leftVariant,
    descriptor.leftStrand,
    descriptor.body,
    descriptor.rightVariant,
    descriptor.rightStrand,
  );
  const donorDocument = fragmentDocument({
    documentId: "doc-bp-donor",
    name: "BP Donor Vector",
    fragment: donor,
    features: [regionFeature("donor-marker", "Donor marker", 4, 12)],
  });
  const insertDocument = fragmentDocument({
    documentId: "doc-bp-insert",
    name: "BP attB Insert",
    fragment: insert,
    features: [regionFeature("insert-body", "Insert body", 8, 20)],
  });
  return {
    donorDocument,
    insertDocument,
    inputs: {
      mode: "bp",
      donor: requireSelection(donorDocument),
      insert: requireSelection(insertDocument),
    },
    donor,
    insert,
    oracle: oracleProduct(donor, [insert], bpExpectedSites(descriptor)),
  };
}

function lrFixtures(count: 1 | 2 | 3 | 4): {
  readonly destinationDocument: MoleculeDocument;
  readonly entryDocuments: readonly MoleculeDocument[];
  readonly inputs: GatewayLrInputs;
  readonly entries: ReturnType<typeof entryFragment>[];
  readonly oracle: ReturnType<typeof oracleProduct>;
} {
  const scheme = BPLR_SCHEMES[count];
  const destination = destinationFragment();
  const entries = scheme.fragments.map((descriptor, index) => {
    const [left, right] = bpExpectedSites(descriptor);
    return entryFragment(left, descriptor.body, right, pick(ENTRY_BACKBONES, index));
  });
  const destinationDocument = fragmentDocument({
    documentId: "doc-lr-destination",
    name: "LR Destination Vector",
    fragment: destination,
    features: [regionFeature("dest-marker", "Destination marker", 2, 10)],
  });
  const entryDocuments = entries.map((fragment, index) =>
    fragmentDocument({
      documentId: `doc-lr-entry-${String(index + 1)}`,
      name: `LR Entry Clone ${String(index + 1)}`,
      fragment,
    }),
  );
  return {
    destinationDocument,
    entryDocuments,
    inputs: {
      mode: "lr",
      destination: requireSelection(destinationDocument),
      entryClones: entryDocuments.map((document) => requireSelection(document)),
    },
    entries,
    oracle: oracleProduct(destination, entries, scheme.expectedSites),
  };
}

function bplrFixtures(count: 1 | 2 | 3 | 4): {
  readonly destinationDocument: MoleculeDocument;
  readonly documents: readonly MoleculeDocument[];
  readonly inputs: GatewayBpLrInputs;
  readonly intermediateOracles: readonly ReturnType<typeof oracleProduct>[];
  readonly finalOracle: ReturnType<typeof oracleProduct>;
  readonly pairDocuments: readonly {
    readonly insertDocument: MoleculeDocument;
    readonly donorDocument: MoleculeDocument;
  }[];
} {
  const scheme = BPLR_SCHEMES[count];
  const destinationDocument = fragmentDocument({
    documentId: "doc-bplr-destination",
    name: "BP+LR Destination Vector",
    fragment: destinationFragment(),
  });
  const pairDescriptions = scheme.fragments.map((descriptor, index) => {
    const insert = insertFragment(
      descriptor.leftVariant,
      descriptor.leftStrand,
      descriptor.body,
      descriptor.rightVariant,
      descriptor.rightStrand,
    );
    const donor = donorFragment(
      descriptor.leftVariant,
      descriptor.leftStrand,
      descriptor.rightVariant,
      descriptor.rightStrand,
    );
    const insertDocument = fragmentDocument({
      documentId: `doc-bplr-insert-${String(index + 1)}`,
      name: `BP+LR Insert ${String(index + 1)}`,
      fragment: insert,
    });
    const donorDocument = fragmentDocument({
      documentId: `doc-bplr-donor-${String(index + 1)}`,
      name: `BP+LR Donor ${String(index + 1)}`,
      fragment: donor,
    });
    return { descriptor, insert, donor, insertDocument, donorDocument };
  });
  const intermediateOracles = pairDescriptions.map((pair) =>
    oracleProduct(pair.donor, [pair.insert], bpExpectedSites(pair.descriptor)),
  );
  const entryFragments = intermediateOracles.map((oracle) => circularFragmentFromProduct(oracle));
  return {
    destinationDocument,
    documents: [
      destinationDocument,
      ...pairDescriptions.flatMap((pair) => [pair.insertDocument, pair.donorDocument]),
    ],
    inputs: {
      mode: "bp-lr",
      destination: requireSelection(destinationDocument),
      fragments: pairDescriptions.map((pair) => ({
        insert: requireSelection(pair.insertDocument),
        donor: requireSelection(pair.donorDocument),
      })),
    },
    intermediateOracles,
    finalOracle: oracleProduct(destinationFragment(), entryFragments, scheme.expectedSites),
    pairDocuments: pairDescriptions.map((pair) => ({
      insertDocument: pair.insertDocument,
      donorDocument: pair.donorDocument,
    })),
  };
}

async function runAndPlan(inputs: GatewayPlanInputs): Promise<{
  readonly run: Awaited<ReturnType<typeof gatewayPlanGateway>>;
  readonly plan: ReturnType<typeof buildGatewayCreationPlan>;
}> {
  const run = await gatewayPlanGateway(inputs);
  if (!run.ok) throw new Error(`${run.code}: ${run.message}`);
  const plan = buildGatewayCreationPlan(inputs, run);
  if (!plan.ok) throw new Error(`${plan.code}: ${plan.message}`);
  return { run, plan };
}

function successfulCreate(documentId: string): DocumentCreateResponse {
  return {
    ok: true,
    documentId,
    formatId: "genbank",
    document: moleculeDocumentFromDraft({
      documentId,
      name: documentId,
      molecule: "dna",
      topology: "circular",
      residues: "ACGT",
    }),
    history: null,
    savedRevision: null,
    savedHistoryFingerprint: null,
    recovered: false,
    diagnostics: [],
  };
}

function refusalCreate(): DocumentCreateResponse {
  return {
    ok: false,
    code: "internal-error",
    message: "create channel refused the document",
    diagnostics: [],
  };
}

function explicitDraftFrom(selection: GatewaySourceSelection): GatewayExplicitDraft {
  const first = pick(selection.declaration.sites, 0);
  const second = pick(selection.declaration.sites, 1);
  return {
    site1: {
      kind: first.kind,
      variant: first.variant,
      strand: first.strand,
      start: String(first.start),
      end: "",
    },
    site2: {
      kind: second.kind,
      variant: second.variant,
      strand: second.strand,
      start: String(second.start),
      end: "",
    },
  };
}

function renderDialog(command: {
  readonly mode: "bp" | "lr" | "bp-lr";
  readonly arity: 1 | 2 | 3 | 4;
}): string {
  return renderToStaticMarkup(
    createElement(GatewayDialog, {
      command,
      documents: [],
      activeDocument: null,
      selection: [],
      caret: null,
      busy: false,
      recent: [],
      onOpenRecent: async () => null,
      onSelectFile: async () => null,
      onDropSource: async () => null,
      onCreate: createNull,
      onClose: noop,
    }),
  );
}

describe("Gateway dialog roles and titles", () => {
  it("lists the contract roles for BP, LR and BP+LR", () => {
    expect(
      gatewayRolesForCommand({ mode: "bp", arity: 1 }).map((role) => [
        role.key,
        role.label,
        role.requiredTopology,
      ]),
    ).toEqual([
      ["insert", "attB Fragment", "linear"],
      ["donor", "Donor Vector", "circular"],
    ]);
    expect(
      gatewayRolesForCommand({ mode: "lr", arity: 2 }).map((role) => [
        role.key,
        role.label,
        role.requiredTopology,
      ]),
    ).toEqual([
      ["entry-1", "Entry Clone 1", "circular"],
      ["entry-2", "Entry Clone 2", "circular"],
      ["destination", "Destination Vector", "circular"],
    ]);
    expect(
      gatewayRolesForCommand({ mode: "bp-lr", arity: 2 }).map((role) => [
        role.key,
        role.label,
        role.requiredTopology,
      ]),
    ).toEqual([
      ["pair-1-insert", "attB Fragment 1", "linear"],
      ["pair-1-donor", "Donor Vector 1", "circular"],
      ["pair-2-insert", "attB Fragment 2", "linear"],
      ["pair-2-donor", "Donor Vector 2", "circular"],
      ["destination", "Destination Vector", "circular"],
    ]);
    expect(gatewayRolesForCommand({ mode: "bp-lr", arity: 1 }).map((role) => role.label)).toEqual([
      "attB Fragment",
      "Donor Vector",
      "Destination Vector",
    ]);
  });

  it("titles each command and names the operation", () => {
    expect(gatewayDialogTitle({ mode: "bp", arity: 1 })).toBe("Gateway BP Cloning");
    expect(gatewayDialogTitle({ mode: "lr", arity: 3 })).toBe("Gateway LR Cloning (3 Fragments)");
    expect(gatewayDialogTitle({ mode: "bp-lr", arity: 1 })).toBe(
      "Gateway BP + LR Cloning (1 Fragment Pair)",
    );
    expect(gatewayDialogTitle({ mode: "bp-lr", arity: 4 })).toBe(
      "Gateway BP + LR Cloning (4 Fragment Pairs)",
    );
  });
});

describe("Gateway source resolution and site declarations", () => {
  it("extracts revision-bound sites from annotations and builds exact inputs", () => {
    const bp = bpFixtures();
    const roles = gatewayRolesForCommand({ mode: "bp", arity: 1 });
    const sources = {
      ...emptyGatewayRoleSources({ mode: "bp", arity: 1 }),
      insert: { ...EMPTY_GATEWAY_ROLE_SOURCE, documentId: bp.insertDocument.documentId },
      donor: { ...EMPTY_GATEWAY_ROLE_SOURCE, documentId: bp.donorDocument.documentId },
    };
    const resolutions = resolveGatewayRoles(
      { mode: "bp", arity: 1 },
      [bp.donorDocument, bp.insertDocument],
      sources,
    );
    expect(
      resolutions.map((entry) => [entry.role.key, entry.status, entry.declarationSource]),
    ).toEqual([
      ["insert", "ready", "extracted"],
      ["donor", "ready", "extracted"],
    ]);
    const donor = resolutions.find((entry) => entry.role.key === "donor");
    expect(donor?.declaration?.labels).toEqual([
      fixtureSiteLabel(pick(bp.donor.sites, 0)),
      fixtureSiteLabel(pick(bp.donor.sites, 1)),
    ]);
    const inputs = buildGatewayPlanInputs({ mode: "bp", arity: 1 }, resolutions);
    expect(inputs).not.toBeNull();
    if (inputs === null || inputs.mode !== "bp") throw new Error("expected BP inputs");
    expect(inputs.donor.snapshot.residues).toBe(bp.donor.residues);
    expect(inputs.insert.snapshot.residues).toBe(bp.insert.residues);
    expect(roles).toHaveLength(2);
  });

  it("refuses missing sources and unannotated sources by name", () => {
    const bp = bpFixtures();
    const missing = resolveGatewayRole(
      pick(gatewayRolesForCommand({ mode: "bp", arity: 1 }), 0),
      [bp.insertDocument],
      EMPTY_GATEWAY_ROLE_SOURCE,
    );
    expect(missing.status).toBe("missing");
    expect(missing.refusal?.code).toBe("gateway.dialog.source-missing");

    const raw = moleculeDocumentFromDraft({
      documentId: "doc-raw",
      name: "Raw insert",
      molecule: "dna",
      topology: "linear",
      residues: "ACGT".repeat(20),
    });
    const unannotated = resolveGatewayRole(
      pick(gatewayRolesForCommand({ mode: "bp", arity: 1 }), 0),
      [raw],
      { ...EMPTY_GATEWAY_ROLE_SOURCE, documentId: raw.documentId },
    );
    expect(unannotated.status).toBe("refused");
    expect(unannotated.refusal?.code).toBe("gateway.sites.missing");
    const unannotatedReadiness = gatewayReadiness({
      resolutions: [unannotated],
      running: false,
      outcome: null,
      creationOutcome: null,
      operation: "gateway-bp",
    });
    expect(unannotatedReadiness.blocker?.remedy).toContain("explicitly");
  });

  it("declares explicit sites from kind, variant, strand and start without annotations", () => {
    const descriptor = pick(BPLR_SCHEMES[1].fragments, 0);
    const insert = insertFragment(
      descriptor.leftVariant,
      descriptor.leftStrand,
      descriptor.body,
      descriptor.rightVariant,
      descriptor.rightStrand,
    );
    const raw = moleculeDocumentFromDraft({
      documentId: "doc-explicit-insert",
      name: "Unannotated insert",
      molecule: "dna",
      topology: "linear",
      residues: insert.residues,
    });
    const role = pick(gatewayRolesForCommand({ mode: "bp", arity: 1 }), 0);
    const selection = requireSelection(
      fragmentDocument({
        documentId: "doc-explicit-insert",
        name: "Unannotated insert",
        fragment: insert,
      }),
      undefined,
    );
    const draft = explicitDraftFrom(selection);
    const baseState: GatewayRoleSourceState = {
      ...EMPTY_GATEWAY_ROLE_SOURCE,
      documentId: raw.documentId,
    };
    const capturedRole = resolveGatewayRole(role, [raw], baseState);
    expect(capturedRole.snapshot).not.toBeNull();
    const snapshot = capturedRole.snapshot;
    if (snapshot === null) throw new Error("expected snapshot");
    const declared = declareGatewayDraft(snapshot, draft);
    expect(declared.ok).toBe(true);
    if (!declared.ok) throw new Error("expected explicit declaration");
    expect(declared.declaration.labels).toEqual(selection.declaration.labels);
    const resolved = resolveGatewayRole(role, [raw], {
      ...baseState,
      declaration: declared.declaration,
    });
    expect(resolved.status).toBe("ready");
    expect(resolved.declarationSource).toBe("explicit");
    expect(resolved.selection?.declaration.labels).toEqual(selection.declaration.labels);
  });

  it("rebases explicit site coordinates from the source document onto a captured range", () => {
    const descriptor = pick(BPLR_SCHEMES[1].fragments, 0);
    const insert = insertFragment(
      descriptor.leftVariant,
      descriptor.leftStrand,
      descriptor.body,
      descriptor.rightVariant,
      descriptor.rightStrand,
    );
    const prefix = "GGGGCCCC";
    const suffix = "TTTTAAAA";
    const document = moleculeDocumentFromDraft({
      documentId: "doc-range-explicit",
      name: "Range insert",
      molecule: "dna",
      topology: "linear",
      residues: `${prefix}${insert.residues}${suffix}`,
    });
    const range = { start: prefix.length, end: prefix.length + insert.residues.length };
    const role = pick(gatewayRolesForCommand({ mode: "bp", arity: 1 }), 0);
    const baseState: GatewayRoleSourceState = {
      ...EMPTY_GATEWAY_ROLE_SOURCE,
      documentId: document.documentId,
      rangeStart: String(range.start),
      rangeEnd: String(range.end),
    };
    const capturedRole = resolveGatewayRole(role, [document], baseState);
    expect(capturedRole.snapshot).not.toBeNull();
    const snapshot = capturedRole.snapshot;
    if (snapshot === null) throw new Error("expected range snapshot");
    expect(snapshot.range).toEqual(range);

    const first = pick(insert.sites, 0);
    const second = pick(insert.sites, 1);
    const draft: GatewayExplicitDraft = {
      site1: {
        kind: first.kind,
        variant: first.variant,
        strand: first.strand,
        start: String(first.start + range.start),
        end: String(first.end + range.start),
      },
      site2: {
        kind: second.kind,
        variant: second.variant,
        strand: second.strand,
        start: String(second.start + range.start),
        end: "",
      },
    };
    const declared = declareGatewayDraft(snapshot, draft);
    expect(declared.ok).toBe(true);
    if (!declared.ok) throw new Error(`expected explicit declaration: ${declared.message}`);
    expect(declared.declaration.range).toEqual(range);
    expect(declared.declaration.sites).toEqual(insert.sites);

    const resolved = resolveGatewayRole(role, [document], {
      ...baseState,
      declaration: declared.declaration,
    });
    expect(resolved.status).toBe("ready");
    expect(resolved.declarationSource).toBe("explicit");
    expect(resolved.selection?.declaration.sites).toEqual(insert.sites);

    const markup = renderToStaticMarkup(
      createElement(GatewaySourcePanel, {
        role,
        resolution: resolved,
        documents: [document],
        sourceState: { ...baseState, declaration: declared.declaration },
        draft,
        busy: false,
        recent: [],
        sourceListOpen: false,
        sourceNotice: null,
        selection: {
          kind: "range",
          start: first.start + range.start,
          end: first.end + range.start,
        },
        onPickDocument: noop,
        onRangeChange: noop,
        onClearRange: noop,
        onDraftChange: noop,
        onDeclare: noop,
        onClearDeclaration: noop,
        onToggleSourceList: noop,
        onBrowse: noop,
        onChooseRecent: noop,
        onDropFile: noop,
        onDropRefusal: noop,
      }),
    );
    expect(markup).toContain("Declared sites:");
    expect(markup).toContain(
      `[${String(first.start + range.start)}, ${String(first.end + range.start)})`,
    );
    expect(markup).toContain(
      `[${String(second.start + range.start)}, ${String(second.end + range.start)})`,
    );

    const outside = declareGatewayDraft(snapshot, {
      ...draft,
      site1: { ...draft.site1, start: String(range.start - 1), end: "" },
    });
    expect(outside.ok).toBe(false);
    if (outside.ok) throw new Error("expected out-of-range refusal");
    expect(outside.code).toBe("gateway.sites.out-of-range");
    expect(outside.message).toContain(`[${String(range.start)}, ${String(range.end)})`);
  });

  it("refuses malformed explicit drafts with named codes", () => {
    const bp = bpFixtures();
    const role = pick(gatewayRolesForCommand({ mode: "bp", arity: 1 }), 0);
    const capturedRole = resolveGatewayRole(role, [bp.insertDocument], {
      ...EMPTY_GATEWAY_ROLE_SOURCE,
      documentId: bp.insertDocument.documentId,
    });
    const snapshot = capturedRole.snapshot;
    if (snapshot === null) throw new Error("expected snapshot");
    const draft = emptyGatewayExplicitDraft();
    const missingKind = declareGatewayDraft(snapshot, draft);
    expect(missingKind.ok).toBe(false);
    if (missingKind.ok) throw new Error("expected missing kind refusal");
    expect(missingKind.code).toBe("gateway.sites.invalid-kind");

    const noStart = declareGatewayDraft(snapshot, {
      ...draft,
      site1: { ...draft.site1, kind: "attB" },
    });
    expect(noStart.ok).toBe(false);
    if (noStart.ok) throw new Error("expected start refusal");
    expect(noStart.code).toBe("gateway.sites.out-of-range");

    const badStart = declareGatewayDraft(snapshot, {
      ...draft,
      site1: { ...draft.site1, kind: "attB", start: "x" },
    });
    expect(badStart.ok).toBe(false);
  });

  it("refuses a stale revision, changed range, circular range and wrong topology by name", () => {
    const bp = bpFixtures();
    const role = pick(gatewayRolesForCommand({ mode: "bp", arity: 1 }), 0);
    const insertSelection = bp.inputs.insert;
    const document = bp.insertDocument;
    const declaration = insertSelection.declaration;
    const revised: MoleculeDocument = { ...document, revision: document.revision + 1 };
    const stale = resolveGatewayRole(role, [revised], {
      ...EMPTY_GATEWAY_ROLE_SOURCE,
      documentId: document.documentId,
      declaration,
    });
    expect(stale.status).toBe("refused");
    expect(stale.refusal?.code).toBe("gateway.sites.stale-revision");
    const staleReadiness = gatewayReadiness({
      resolutions: [stale],
      running: false,
      outcome: null,
      creationOutcome: null,
      operation: "gateway-bp",
    });
    expect(staleReadiness.blocker?.remedy).toContain("Declare");

    const rangeChanged = resolveGatewayRole(role, [document], {
      ...EMPTY_GATEWAY_ROLE_SOURCE,
      documentId: document.documentId,
      rangeStart: "1",
      rangeEnd: String(document.residues.length - 1),
      declaration,
    });
    expect(rangeChanged.status).toBe("refused");
    expect(rangeChanged.refusal?.code).toBe("gateway.sites.range-changed");

    const rangeInvalid = resolveGatewayRole(role, [document], {
      ...EMPTY_GATEWAY_ROLE_SOURCE,
      documentId: document.documentId,
      rangeStart: "0",
      rangeEnd: "",
    });
    expect(rangeInvalid.status).toBe("refused");
    expect(rangeInvalid.refusal?.code).toBe("gateway.sites.out-of-range");

    const circular = moleculeDocumentFromDraft({
      documentId: "doc-circular-insert",
      name: "Circular insert",
      molecule: "dna",
      topology: "circular",
      residues: document.residues,
    });
    const circularRange = resolveGatewayRole(role, [circular], {
      ...EMPTY_GATEWAY_ROLE_SOURCE,
      documentId: circular.documentId,
      rangeStart: "0",
      rangeEnd: "10",
    });
    expect(circularRange.status).toBe("refused");
    expect(circularRange.refusal?.code).toBe("gateway.sites.range-topology");
  });
});

describe("Gateway readiness, exact previews and schematic", () => {
  it("reports one blocker with science refusal passthrough and remedy", async () => {
    const descriptors = BPLR_SCHEMES[1];
    const pair = pick(descriptors.fragments, 0);
    const insert = insertFragment(
      pair.leftVariant,
      pair.leftStrand,
      pair.body,
      pair.rightVariant,
      pair.rightStrand,
    );
    const donor = donorFragment(
      pair.leftVariant,
      pair.leftStrand,
      pair.rightVariant,
      pair.rightStrand,
    );
    // A circular insert is extracted, then refused by the science topology rule.
    const circularInsert = moleculeDocumentFromDraft({
      documentId: "doc-circular-insert",
      name: "Circular insert",
      molecule: "dna",
      topology: "circular",
      residues: insert.residues,
      features: insert.sites.map(
        (site, index): Feature => ({
          id: `site-${String(index)}`,
          name: fixtureSiteLabel(site),
          type: "misc_feature",
          strand: site.strand === 1 ? "forward" : "reverse",
          location: {
            kind: "single",
            segments: [{ start: site.start, end: site.end }],
          },
          color: null,
          qualifiers: [],
          originNodeId: null,
          metadata: {},
        }),
      ),
    });
    const donorDocument = fragmentDocument({
      documentId: "doc-bp-donor-refusal",
      name: "Donor",
      fragment: donor,
    });
    const inputs: GatewayBpInputs = {
      mode: "bp",
      insert: requireSelection(circularInsert),
      donor: requireSelection(donorDocument),
    };
    const outcome = await gatewayPlanGateway(inputs);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected science refusal");
    expect(outcome.code).toBe("science.gateway.topology-mismatch");
    const resolutions = resolveGatewayRoles(
      { mode: "bp", arity: 1 },
      [circularInsert, donorDocument],
      {
        ...emptyGatewayRoleSources({ mode: "bp", arity: 1 }),
        insert: { ...EMPTY_GATEWAY_ROLE_SOURCE, documentId: circularInsert.documentId },
        donor: { ...EMPTY_GATEWAY_ROLE_SOURCE, documentId: donorDocument.documentId },
      },
    );
    const readiness = gatewayReadiness({
      resolutions,
      running: false,
      outcome,
      creationOutcome: null,
      operation: "gateway-bp",
    });
    expect(readiness.phase).toBe("refused");
    expect(readiness.blocker?.code).toBe("science.gateway.topology-mismatch");
    expect(readiness.blocker?.scienceRefusal).toBe(true);
    expect(readiness.blocker?.message).toBe(outcome.message);
    expect(readiness.blocker?.remedy).toContain("topology");
  });

  it("builds the BP preview with the exact Entry Clone product and History label", async () => {
    const bp = bpFixtures();
    const bpRun = await runAndPlan(bp.inputs);
    if (!bpRun.run.ok || !bpRun.plan.ok) throw new Error("BP fixtures must plan");
    const bpItems = gatewayPreviewItems(bp.inputs, bpRun.run, bpRun.plan);
    expect(bpItems.map((item) => [item.key, item.label, item.historyLabel])).toEqual([
      ["final", "Entry Clone", GATEWAY_BP_HISTORY_LABEL],
    ]);
    expect(bpItems[0]?.view.residues).toBe(bp.oracle.residues);
    expect(bpItems[0]?.payload.residues).toBe(bp.oracle.residues);
    expect(bpItems[0]?.payload.creation?.label).toBe(GATEWAY_BP_HISTORY_LABEL);
  });

  it("builds the LR preview with the exact Expression Clone product and parameters", async () => {
    const lr = lrFixtures(2);
    const lrRun = await runAndPlan(lr.inputs);
    if (!lrRun.run.ok || !lrRun.plan.ok) throw new Error("LR fixtures must plan");
    const lrItems = gatewayPreviewItems(lr.inputs, lrRun.run, lrRun.plan);
    expect(lrItems.map((item) => [item.key, item.historyLabel])).toEqual([
      ["final", GATEWAY_LR_HISTORY_LABEL],
    ]);
    expect(lrItems[0]?.view.residues).toBe(lr.oracle.residues);
    expect(lrItems[0]?.payload.creation?.parameters).toMatchObject({
      operation: "gateway-lr",
      mode: "lr",
      arity: 2,
    });
  });

  // eslint-disable-next-line complexity -- one test asserts BP+LR preview order, payload provenance and creation order lines
  it("builds BP+LR previews in creation order with intermediate Entry Clones then the final Expression Clone", async () => {
    const bplr = bplrFixtures(2);
    const bplrRun = await runAndPlan(bplr.inputs);
    if (!bplrRun.run.ok || !bplrRun.plan.ok) throw new Error("BP+LR fixtures must plan");
    const bplrItems = gatewayPreviewItems(bplr.inputs, bplrRun.run, bplrRun.plan);
    expect(bplrItems.map((item) => [item.key, item.label, item.historyLabel])).toEqual([
      ["entry-0", "Entry Clone 1", GATEWAY_BP_HISTORY_LABEL],
      ["entry-1", "Entry Clone 2", GATEWAY_BP_HISTORY_LABEL],
      ["final", "Expression Clone", GATEWAY_LR_HISTORY_LABEL],
    ]);
    expect(bplrItems[0]?.view.residues).toBe(pick(bplr.intermediateOracles, 0).residues);
    expect(bplrItems[1]?.view.residues).toBe(pick(bplr.intermediateOracles, 1).residues);
    expect(bplrItems[2]?.view.residues).toBe(bplr.finalOracle.residues);
    expect(bplrItems[2]?.payload.creation?.label).toBe(GATEWAY_LR_HISTORY_LABEL);
    expect(bplrItems[2]?.payload.creation?.parameters).toMatchObject({
      operation: "gateway-bp-lr",
      mode: "bp-lr",
      arity: 2,
      provenanceChildren: [
        { index: 0, label: GATEWAY_BP_HISTORY_LABEL },
        { index: 1, label: GATEWAY_BP_HISTORY_LABEL },
      ],
    });
    expect(bplrItems[2]?.payload.provenance?.map((entry) => entry.detail.history)).toEqual([
      expect.objectContaining({ label: GATEWAY_BP_HISTORY_LABEL }),
      expect.objectContaining({ label: GATEWAY_BP_HISTORY_LABEL }),
    ]);
    expect(bplrItems[2]?.payload.provenance?.length).toBe(2);
    expect(gatewayCreationOrderLines(bplrRun.plan).length).toBe(3);
  });

  it("maps result sites, att-site joins and composition without homology claims", async () => {
    const bplr = bplrFixtures(1);
    const { run, plan } = await runAndPlan(bplr.inputs);
    if (!run.ok || !plan.ok) throw new Error("BP+LR fixture must plan");
    const item = pick(gatewayPreviewItems(bplr.inputs, run, plan), 1);
    const junctions = gatewayJunctionDisplays(item.view, item.sourceNames);
    const composition = gatewayCompositionDisplays(item.view, item.sourceNames);
    expect(junctions.map((junction) => junction.name)).toEqual(
      item.view.sites.map((site) => site.name),
    );
    expect(
      junctions.every(
        (junction) => junction.leftLabel.length > 0 && junction.rightLabel.length > 0,
      ),
    ).toBe(true);
    expect(composition.length).toBe(item.view.composition.length);
    const schematic = gatewaySchematicView({
      view: item.view,
      sourceNames: item.sourceNames,
      blocker: null,
    });
    expect(schematic.state).toBe("ready");
    expect(schematic.productLength).toBe(item.view.length);
    expect(schematic.contributions.length).toBe(composition.length);
    expect(schematic.joins.length).toBe(junctions.length);
    for (const join of schematic.joins) {
      expect(join.detail).toContain("att-site join");
      expect(join.detail).not.toMatch(/homology|overlap|physical/iu);
      expect(join.closure).toBe(false);
    }
    const markup = renderToStaticMarkup(
      createElement(GatewayOverview, {
        items: [item],
        selectedKey: item.key,
        blocker: null,
        onSelect: noop,
      }),
    );
    expect(markup).toContain(item.view.residues);
    expect(markup).toContain("attB1");
    expect(markup).toContain("Result sites");
    expect(markup).toContain("att-site recombination joins");
    expect(markup).toContain("Composition");
    expect(markup).not.toMatch(/homology|physical end|overlap/iu);
    const pendingMarkup = renderToStaticMarkup(
      createElement(GatewayOverview, {
        items: [],
        selectedKey: "final",
        blocker: {
          code: "gateway.sites.missing",
          message: "Exactly two ordered Gateway sites are required",
          remedy: "Declare two ordered sites explicitly.",
          origin: "refused",
          scienceRefusal: false,
        },
        onSelect: noop,
      }),
    );
    expect(pendingMarkup).toContain('data-state="refused"');
    expect(pendingMarkup).toContain("Exactly two ordered Gateway sites are required");
  });
});

describe("Gateway dialog creation flow", () => {
  it("creates intermediates before the final product and records progress on failure", async () => {
    const bplr = bplrFixtures(2);
    const plan = await planGatewayCreation(bplr.inputs);
    if (!plan.ok) throw new Error(`${plan.code}: ${plan.message}`);
    const createdIds: string[] = [];
    let call = 0;
    let failSecond = true;
    const firstRun = await runGatewayDialogCreation({
      plan,
      alreadyCreated: [],
      onCreate: async (payload) => {
        call += 1;
        if (failSecond && call === 2) return refusalCreate();
        const id = `created-${String(call)}-${payload.name}`;
        createdIds.push(id);
        return successfulCreate(id);
      },
    });
    expect(firstRun.result.ok).toBe(false);
    if (firstRun.result.ok) throw new Error("expected failure");
    expect(firstRun.result.createdSteps.map((step) => step.name)).toEqual([
      plan.intermediateEntryClones[0]?.productName,
    ]);
    expect(firstRun.progress?.planKey).toBe(plan.planKey);
    expect(createdIds).toHaveLength(1);

    failSecond = false;
    const retryRun = await runGatewayDialogCreation({
      plan,
      alreadyCreated: createdGatewayStepsForPlan(firstRun.progress, plan.planKey),
      onCreate: async (payload) => {
        call += 1;
        const id = `created-${String(call)}-${payload.name}`;
        createdIds.push(id);
        return successfulCreate(id);
      },
    });
    expect(retryRun.result.ok).toBe(true);
    if (!retryRun.result.ok) throw new Error("expected retry success");
    expect(retryRun.result.createdSteps.map((step) => step.name)).toEqual([
      ...plan.intermediateEntryClones.map((doc) => doc.productName),
      plan.productDocument.productName,
    ]);
    expect(retryRun.result.createdSteps.map((step) => step.index)).toEqual([0, 1, 2]);
  });

  it("writes nothing further after cancellation and never recreates completed steps", async () => {
    const bplr = bplrFixtures(2);
    const plan = await planGatewayCreation(bplr.inputs);
    if (!plan.ok) throw new Error(`${plan.code}: ${plan.message}`);
    let created = 0;
    const cancelled = await runGatewayDialogCreation({
      plan,
      alreadyCreated: [],
      isCancelled: () => created >= 1,
      onCreate: async (payload) => {
        created += 1;
        return successfulCreate(`cancel-${String(created)}-${payload.name}`);
      },
    });
    expect(cancelled.result.ok).toBe(false);
    if (cancelled.result.ok) throw new Error("expected cancellation");
    expect(cancelled.result.cancelled).toBe(true);
    expect(cancelled.result.createdSteps).toHaveLength(1);
    expect(created).toBe(1);
    expect(cancelled.result.failedStep).toBe(1);
    expect(cancelled.result.message).toContain("no further documents were written");

    // A fully completed plan guard: every step matches alreadyCreated -> no writes.
    const createdAll: GatewayCreatedStep[] = plan.steps.map((step, index) => ({
      index,
      name: step.payload.name,
      documentId: `existing-${String(index)}`,
      signature: JSON.stringify(step.payload),
    }));
    let writes = 0;
    const duplicate = await runGatewayDialogCreation({
      plan,
      alreadyCreated: createdAll,
      onCreate: async () => {
        writes += 1;
        return successfulCreate("unexpected");
      },
    });
    expect(duplicate.result.ok).toBe(true);
    expect(writes).toBe(0);
  });
});

describe("Gateway dialog rendering", () => {
  it("renders the single-view shell, quadrants, role selector and Clone/Recombine footer", () => {
    const bpMarkup = renderDialog({ mode: "bp", arity: 1 });
    expect(bpMarkup).toContain("Gateway BP Cloning");
    expect(bpMarkup).toContain('data-testid="gateway-dialog"');
    expect(bpMarkup).not.toContain("assembly-wizard__tabs");
    expect(bpMarkup).not.toContain("gateway-tab-");
    expect(bpMarkup).toContain("gateway-role-insert");
    expect(bpMarkup).toContain("gateway-role-donor");
    expect(bpMarkup).toContain('data-quadrant="dna"');
    expect(bpMarkup).toContain('data-quadrant="config"');
    expect(bpMarkup).toContain('data-quadrant="primers"');
    expect(bpMarkup).toContain('data-quadrant="validation"');
    expect(bpMarkup).toContain('data-testid="gateway-readiness"');
    expect(bpMarkup).toContain('data-state="pending"');
    expect(bpMarkup).toContain("gateway.dialog.source-missing");
    expect(bpMarkup).toContain('data-testid="gateway-remedy"');
    expect(bpMarkup).toContain('data-testid="gateway-limits"');
    expect(bpMarkup).toContain(">Clone</button>");
    expect(bpMarkup).not.toContain(">Assemble</button>");
    expect(bpMarkup).toContain('data-testid="gateway-cancel"');

    const lrMarkup = renderDialog({ mode: "lr", arity: 2 });
    expect(lrMarkup).toContain("Gateway LR Cloning (2 Fragments)");
    expect(lrMarkup).toContain("gateway-role-entry-1");
    expect(lrMarkup).toContain("gateway-role-entry-2");
    expect(lrMarkup).toContain("gateway-role-destination");
    expect(lrMarkup).toContain(">Recombine</button>");

    const bplrMarkup = renderDialog({ mode: "bp-lr", arity: 2 });
    expect(bplrMarkup).toContain("Gateway BP + LR Cloning (2 Fragment Pairs)");
    expect(bplrMarkup).toContain("gateway-role-pair-1-insert");
    expect(bplrMarkup).toContain("gateway-role-pair-2-donor");
    expect(bplrMarkup).toContain("gateway-role-destination");
    expect(bplrMarkup).toContain(">Recombine</button>");
  });

  it("renders the source panel with extraction, explicit declaration fields and pending preview", () => {
    const bp = bpFixtures();
    const role = pick(gatewayRolesForCommand({ mode: "bp", arity: 1 }), 1);
    const state: GatewayRoleSourceState = {
      ...EMPTY_GATEWAY_ROLE_SOURCE,
      documentId: bp.donorDocument.documentId,
    };
    const resolution = resolveGatewayRole(role, [bp.donorDocument], state);
    const markup = renderToStaticMarkup(
      createElement(GatewaySourcePanel, {
        role,
        resolution,
        documents: [bp.donorDocument],
        sourceState: state,
        draft: emptyGatewayExplicitDraft(),
        busy: false,
        recent: [],
        sourceListOpen: false,
        sourceNotice: null,
        selection: { kind: "range", start: 2, end: 8 },
        onPickDocument: noop,
        onRangeChange: noop,
        onClearRange: noop,
        onDraftChange: noop,
        onDeclare: noop,
        onClearDeclaration: noop,
        onToggleSourceList: noop,
        onBrowse: noop,
        onChooseRecent: noop,
        onDropFile: noop,
        onDropRefusal: noop,
      }),
    );
    expect(markup).toContain("gateway-donor-source");
    expect(markup).toContain("assembly-source-browse-gateway-donor");
    expect(markup).toContain("BP Donor Vector");
    expect(markup).toContain("circular DNA");
    expect(markup).toContain("Extracted sites:");
    expect(markup).toContain("gateway-donor-site-1-kind");
    expect(markup).toContain("gateway-donor-site-2-start");
    expect(markup).toContain("gateway-donor-sites-declare");
    expect(markup).toContain("Workspace selection [2, 8)");
    expect(markup).toContain("gateway-donor-range-start");

    const roundTrip = renderToStaticMarkup(
      createElement(GatewayProductPreview, {
        item: null,
        blocker: {
          code: "gateway.sites.missing",
          message: "Exactly two ordered Gateway sites are required",
          remedy: "Declare two ordered sites explicitly.",
          origin: "refused",
          scienceRefusal: false,
        },
        selection: null,
        onSelectionChange: noop,
      }),
    );
    expect(roundTrip).toContain('data-testid="gateway-product-placeholder"');
    expect(roundTrip).toContain("Exactly two ordered Gateway sites are required");
  });

  it("renders creation order and preview selector facts for multi-step BP+LR", async () => {
    const bplr = bplrFixtures(2);
    const { run, plan } = await runAndPlan(bplr.inputs);
    if (!run.ok || !plan.ok) throw new Error("BP+LR fixture must plan");
    const items = gatewayPreviewItems(bplr.inputs, run, plan);
    const markup = renderToStaticMarkup(
      createElement(GatewayOverview, {
        items,
        selectedKey: "final",
        blocker: null,
        onSelect: noop,
      }),
    );
    expect(markup).toContain("gateway-preview-entry-0");
    expect(markup).toContain("gateway-preview-entry-1");
    expect(markup).toContain("gateway-preview-final");
    expect(markup).toContain("Expression Clone facts");
    expect(markup).toContain(bplr.finalOracle.residues);
    const orderMarkup = renderToStaticMarkup(createElement(GatewayCreationOrder, { plan }));
    expect(orderMarkup).toContain("BP+LR Insert 1 + BP+LR Donor 1 Entry Clone");
    expect(orderMarkup).toContain("gateway-creation-order-step-2");
    expect(orderMarkup).toContain("Expression Clone");
  });
});
