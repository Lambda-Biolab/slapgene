import {
  createRootHistory,
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  parseMoleculeDocument,
  type HistoryGraph,
  type MoleculeDocument,
  type Timestamp,
} from "@slapgene/core";
import type { GatewayFragment } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import { appendCreatedHistory } from "../../src/main/created-history";
import type { CreateDocumentPayload, DocumentCreateResponse } from "../../src/shared/ipc";
import {
  buildGatewayCreationPlan,
  createdGatewayStepsForPlan,
  gatewayCreateProgressAfterFailure,
  runGatewayCreateSteps,
  type GatewayCreationPlanSuccess,
} from "../../src/renderer/src/gateway-creation";
import {
  gatewayPlanGateway,
  type GatewayBpInputs,
  type GatewayBpLrInputs,
  type GatewayLrInputs,
  type GatewayPlanInputs,
  type GatewaySourceSelection,
} from "../../src/renderer/src/gateway-model";
import {
  BPLR_SCHEMES,
  DEST_SUFFIX,
  DONOR_PREFIX,
  DONOR_STUFFER,
  ENTRY_BACKBONES,
  INSERT_BODIES,
  bpExpectedSites,
  destinationFragment,
  donorFragment,
  entryFragment,
  fixtureSiteLabel,
  insertFragment,
  linearFragment,
  oracleProduct,
  reverseComplement,
} from "../fixtures/gateway/chemistry";
import {
  fragmentDocument,
  primerWith,
  regionFeature,
  requireSelection,
} from "../fixtures/gateway/sources";

const NOW = "2026-12-20T00:00:00.000Z" as Timestamp;
const GATEWAY_BP_HISTORY_LABEL = "GATEWAY BP CLONING";
const GATEWAY_LR_HISTORY_LABEL = "GATEWAY LR CLONING";

type GatewayCreateStep = Parameters<typeof runGatewayCreateSteps>[0][number];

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

function selectionFor(document: MoleculeDocument): GatewaySourceSelection {
  return requireSelection(document);
}

function withRevision(document: MoleculeDocument, revision: number): MoleculeDocument {
  return { ...document, revision };
}

function bpFixture(): {
  readonly inputs: GatewayBpInputs;
  readonly donorDocument: MoleculeDocument;
  readonly insertDocument: MoleculeDocument;
  readonly donor: GatewayFragment;
  readonly insert: GatewayFragment;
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
  const [leftResult, rightResult] = bpExpectedSites(descriptor);
  const oracle = oracleProduct(donor, [insert], [leftResult, rightResult]);
  const insertLeftEnd = insert.sites[0]?.end ?? 0;
  const bodyFeatureStart = insertLeftEnd + 2;
  const bodyFeatureEnd = bodyFeatureStart + 12;
  const reverseFeatureStart = insertLeftEnd + 4;
  const reverseFeatureEnd = reverseFeatureStart + 12;
  const donorRight = donor.sites[1];
  if (donorRight === undefined) throw new Error("donor site missing");
  const donorCrossStart = donorRight.coreEnd - 5;
  const donorCrossEnd = donorRight.coreEnd + 5;
  const donorSuffixStart = donorRight.end;
  const insertBody = descriptor.body;
  const forwardPrimer = insertBody.slice(0, 10);
  const reversePrimer = reverseComplement(insertBody.slice(2, 12));
  const donorDocument = fragmentDocument({
    documentId: "doc-bp-donor",
    name: "Donor Vector",
    fragment: donor,
    features: [
      regionFeature("shared", "Donor marker", donorSuffixStart + 2, donorSuffixStart + 9),
      regionFeature("donor-cross", "Donor crossing", donorCrossStart, donorCrossEnd),
    ],
    primers: [
      primerWith("donor-kept", "Donor kept", DONOR_PREFIX),
      primerWith("donor-gone", "Donor gone", DONOR_STUFFER),
    ],
  });
  const insertDocument = fragmentDocument({
    documentId: "doc-bp-insert",
    name: "attB Insert",
    fragment: insert,
    features: [
      regionFeature("shared", "Body feature", bodyFeatureStart, bodyFeatureEnd),
      regionFeature(
        "body-reverse",
        "Body reverse feature",
        reverseFeatureStart,
        reverseFeatureEnd,
        "reverse",
      ),
    ],
    primers: [
      primerWith("body-forward", "Body forward", forwardPrimer),
      primerWith("body-reverse-primer", "Body reverse", reversePrimer),
    ],
  });
  return {
    inputs: {
      mode: "bp",
      donor: selectionFor(donorDocument),
      insert: selectionFor(insertDocument),
    },
    donorDocument,
    insertDocument,
    donor,
    insert,
    oracle,
  };
}

function lrTwoFixture(): {
  readonly inputs: GatewayLrInputs;
  readonly destination: GatewayFragment;
  readonly entries: readonly GatewayFragment[];
  readonly oracle: ReturnType<typeof oracleProduct>;
} {
  const scheme = BPLR_SCHEMES[2];
  const destination = destinationFragment();
  const entries = scheme.fragments.map((descriptor, index) => {
    const [left, right] = bpExpectedSites(descriptor);
    return entryFragment(left, descriptor.body, right, pick(ENTRY_BACKBONES, index));
  });
  const destinationDocument = fragmentDocument({
    documentId: "doc-lr-dest",
    name: "Destination Vector",
    fragment: destination,
    features: [regionFeature("dest-marker", "Dest marker", 2, 8)],
  });
  const entryDocuments = scheme.fragments.map((_descriptor, index) => {
    const fragment = pick(entries, index);
    return fragmentDocument({
      documentId: `doc-lr-entry-${String(index + 1)}`,
      name: `Entry Clone ${String(index + 1)}`,
      fragment,
      features: [
        regionFeature(
          `entry-feature-${String(index + 1)}`,
          `Entry body ${String(index + 1)}`,
          101,
          113,
        ),
      ],
    });
  });
  return {
    inputs: {
      mode: "lr",
      destination: selectionFor(destinationDocument),
      entryClones: entryDocuments.map(selectionFor),
    },
    destination,
    entries,
    oracle: oracleProduct(destination, entries, scheme.expectedSites),
  };
}

function bplrTwoFixture(): {
  readonly inputs: GatewayBpLrInputs;
  readonly destination: GatewayFragment;
  readonly insertDocuments: readonly MoleculeDocument[];
  readonly donorDocuments: readonly MoleculeDocument[];
} {
  const scheme = BPLR_SCHEMES[2];
  const destination = destinationFragment();
  const insertDocuments = scheme.fragments.map((descriptor, index) =>
    fragmentDocument({
      documentId: `doc-bplr-insert-${String(index + 1)}`,
      name: `Insert ${String(index + 1)}`,
      fragment: insertFragment(
        descriptor.leftVariant,
        descriptor.leftStrand,
        descriptor.body,
        descriptor.rightVariant,
        descriptor.rightStrand,
      ),
      features: [
        regionFeature(
          `insert-feature-${String(index + 1)}`,
          `Insert body ${String(index + 1)}`,
          33,
          45,
        ),
      ],
    }),
  );
  const donorDocuments = scheme.fragments.map((descriptor, index) =>
    fragmentDocument({
      documentId: `doc-bplr-donor-${String(index + 1)}`,
      name: `Donor ${String(index + 1)}`,
      fragment: donorFragment(
        descriptor.leftVariant,
        descriptor.leftStrand,
        descriptor.rightVariant,
        descriptor.rightStrand,
      ),
      features: [
        regionFeature(
          `donor-feature-${String(index + 1)}`,
          `Donor marker ${String(index + 1)}`,
          496,
          503,
        ),
      ],
    }),
  );
  const destinationDocument = fragmentDocument({
    documentId: "doc-bplr-dest",
    name: "BP+LR Destination",
    fragment: destination,
    features: [regionFeature("dest-bplr-marker", "Dest marker", 2, 8)],
  });
  const inputs: GatewayBpLrInputs = {
    mode: "bp-lr",
    destination: selectionFor(withRevision(destinationDocument, 4)),
    fragments: scheme.fragments.map((_descriptor, index) => ({
      insert: selectionFor(pick(insertDocuments, index)),
      donor: selectionFor(pick(donorDocuments, index)),
    })),
  };
  return { inputs, destination, insertDocuments, donorDocuments };
}

function payloadValid(payload: CreateDocumentPayload): boolean {
  const parsed = parseMoleculeDocument(
    moleculeDocumentFromDraft({
      documentId: "payload-check",
      name: payload.name,
      molecule: payload.molecule,
      topology: payload.topology,
      residues: payload.residues,
      ...(payload.features === undefined ? {} : { features: payload.features }),
      ...(payload.primers === undefined ? {} : { primers: payload.primers }),
      ...(payload.provenance === undefined ? {} : { provenance: payload.provenance }),
    }),
  );
  return parsed.ok;
}

function historyForPayload(payload: CreateDocumentPayload): HistoryGraph {
  const document = moleculeDocumentFromDraft({
    documentId: "created-document",
    name: payload.name,
    molecule: payload.molecule,
    topology: payload.topology,
    residues: payload.residues,
    ...(payload.features === undefined ? {} : { features: payload.features }),
    ...(payload.primers === undefined ? {} : { primers: payload.primers }),
    ...(payload.provenance === undefined ? {} : { provenance: payload.provenance }),
  });
  const root = createRootHistory(document, {
    now: () => NOW,
    nextId: (prefix) => `${prefix}_test`,
    author: "SlapGene",
  });
  const rootEvent = root.events[0];
  const creation = payload.creation;
  if (rootEvent === undefined || creation === undefined) throw new Error("missing root creation");
  const relabelled: HistoryGraph = {
    ...root,
    events: [
      {
        ...rootEvent,
        operation: {
          ...rootEvent.operation,
          label: creation.label,
          parameters: creation.parameters,
        },
      },
    ],
  };
  const graph = appendCreatedHistory(relabelled, document, payload.provenance ?? [], NOW);
  if (graph === null) throw new Error("history append refused");
  return graph;
}

function createdResponse(documentId: string): DocumentCreateResponse {
  return {
    ok: true,
    documentId,
    formatId: "opengene-project",
    document: moleculeDocumentFromDraft({
      documentId,
      name: documentId,
      molecule: "dna",
      topology: "linear",
      residues: "ACGT",
    }),
    history: null,
    savedRevision: null,
    savedHistoryFingerprint: null,
    recovered: false,
    diagnostics: [],
  };
}

function failureResponse(message = "disk full"): DocumentCreateResponse {
  return { ok: false, code: "internal-error", message, diagnostics: [] };
}

describe("Gateway BP creation payload, annotation remap and History", () => {
  // eslint-disable-next-line complexity -- one integrated creation scenario asserts the payload, remap, exclusions, primers and History in sequence.
  it("builds the exact preflighted payload, excludes replaced sites and maps retained features and primers", async () => {
    const fixture = bpFixture();
    const before = JSON.stringify({
      donor: fixture.donorDocument,
      insert: fixture.insertDocument,
      donorSelection: fixture.inputs.donor,
      insertSelection: fixture.inputs.insert,
    });
    const outcome = await planGatewayCreation(fixture.inputs);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(`BP creation failed: ${outcome.code}`);
    const plan = outcome;
    expect(plan.intermediateEntryClones).toEqual([]);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.payload).toBe(plan.productDocument.payload);
    expect(plan.productDocument.kind).toBe("entry-clone");
    expect(plan.productDocument.label).toBe(GATEWAY_BP_HISTORY_LABEL);
    expect(plan.productDocument.productName).toBe("attB Insert + Donor Vector Entry Clone");
    expect(plan.productDocument.length).toBe(fixture.oracle.residues.length);

    const payload = plan.productDocument.payload;
    expect(payloadValid(payload)).toBe(true);
    expect(payload).toMatchObject({
      name: "attB Insert + Donor Vector Entry Clone",
      molecule: "dna",
      topology: "circular",
      residues: fixture.oracle.residues,
      creation: {
        label: GATEWAY_BP_HISTORY_LABEL,
      },
    });
    expect(payload.creation?.label).toBe(GATEWAY_BP_HISTORY_LABEL);
    expect(payload.provenance).toHaveLength(1);
    expect(JSON.stringify(payload.creation?.parameters)).not.toContain(fixture.oracle.residues);

    const projection = plan.productDocument.projection;
    const excludedNames = projection.excluded.map((entry) => entry.name).sort();
    expect(excludedNames).toEqual(["attB1", "attB2r", "attP1", "attP2r"]);
    expect(projection.excluded.every((entry) => entry.reason === "replaced-att-site")).toBe(true);
    expect(projection.excluded.map((entry) => [entry.role, entry.index]).sort()).toEqual([
      ["donor", 0],
      ["donor", 0],
      ["insert", 0],
      ["insert", 0],
    ]);

    const insertedSites = fixture.insert.sites.map((site) => site.end);
    const insertLeftEnd = fixture.insert.sites[0]?.end ?? 0;
    const bodyStart = fixture.oracle.sites[0]?.end ?? 0;
    const insertOffset = bodyStart - insertLeftEnd;
    const donorRight = fixture.donor.sites[1];
    if (donorRight === undefined) throw new Error("donor right site missing");
    const outerStart = fixture.oracle.sites[1]?.end ?? 0;
    const donorOffset = outerStart - donorRight.end;

    const featureById = new Map(payload.features?.map((feature) => [feature.id, feature]) ?? []);
    expect(featureById.size).toBe(payload.features?.length ?? 0);
    expect(Array.from(featureById.keys())).toEqual(
      expect.arrayContaining([
        "gateway:donor:0:shared",
        "gateway:insert:0:shared",
        "gateway:donor:0:donor-cross",
        "gateway:insert:0:body-reverse",
        "gateway:site:0:attL1",
        "gateway:site:1:attL2r",
      ]),
    );

    const donorMarker = featureById.get("gateway:donor:0:shared");
    expect(donorMarker).toMatchObject({
      name: "Donor marker",
      strand: "forward",
      location: {
        kind: "single",
        segments: [
          { start: donorOffset + donorRight.end + 2, end: donorOffset + donorRight.end + 9 },
        ],
      },
    });
    const bodyFeature = featureById.get("gateway:insert:0:shared");
    expect(bodyFeature).toMatchObject({
      name: "Body feature",
      strand: "forward",
      location: {
        kind: "single",
        segments: [
          { start: insertOffset + insertLeftEnd + 2, end: insertOffset + insertLeftEnd + 14 },
        ],
      },
    });
    const reverseFeature = featureById.get("gateway:insert:0:body-reverse");
    expect(reverseFeature).toMatchObject({
      name: "Body reverse feature",
      strand: "reverse",
      location: {
        kind: "single",
        segments: [
          { start: insertOffset + insertLeftEnd + 4, end: insertOffset + insertLeftEnd + 16 },
        ],
      },
    });
    const crossing = featureById.get("gateway:donor:0:donor-cross");
    expect(crossing?.location).toEqual({
      kind: "single",
      segments: [
        {
          start: donorOffset + donorRight.coreEnd,
          end: donorOffset + donorRight.coreEnd + 5,
        },
      ],
    });
    expect(crossing?.qualifiers.some((qualifier) => qualifier.key === "note")).toBe(true);
    expect(projection.partial.map((entry) => entry.productFeatureId)).toContain(
      "gateway:donor:0:donor-cross",
    );

    const siteFeatures =
      payload.features?.filter((feature) => feature.name.startsWith("att")) ?? [];
    expect(siteFeatures.map((feature) => feature.name)).toEqual(["attL1", "attL2r"]);
    expect(siteFeatures.map((feature) => feature.strand)).toEqual(["forward", "reverse"]);
    expect(siteFeatures.map((feature) => feature.location)).toEqual([
      {
        kind: "single",
        segments: [
          {
            start: fixture.oracle.sites[0]?.start,
            end: fixture.oracle.sites[0]?.end,
          },
        ],
      },
      {
        kind: "single",
        segments: [
          {
            start: fixture.oracle.sites[1]?.start,
            end: fixture.oracle.sites[1]?.end,
          },
        ],
      },
    ]);

    const primerIds = payload.primers?.map((primer) => primer.id).sort();
    expect(primerIds).toEqual(["body-forward", "body-reverse-primer", "donor-kept"]);
    expect(payload.primers?.find((primer) => primer.id === "body-reverse-primer")?.sequence).toBe(
      reverseComplement(INSERT_BODIES[0].slice(2, 12)),
    );
    expect(projection.excludedPrimers.map((entry) => entry.primerId)).toEqual(["donor-gone"]);
    expect(insertedSites).toHaveLength(2);

    const creation = payload.creation?.parameters;
    expect(creation).toMatchObject({
      operation: "gateway-bp",
      mode: "bp",
      arity: 1,
      productLength: fixture.oracle.residues.length,
      sourceDocumentIds: ["doc-bp-donor", "doc-bp-insert"],
      sourceRevisions: [fixture.donorDocument.revision, fixture.insertDocument.revision],
    });
    const creationSources = creation?.["sources"];
    expect(Array.isArray(creationSources)).toBe(true);
    if (!Array.isArray(creationSources)) throw new Error("sources missing");
    expect(creationSources).toMatchObject([
      {
        role: "donor",
        index: 0,
        documentId: "doc-bp-donor",
        documentName: "Donor Vector",
        revision: fixture.donorDocument.revision,
        topology: "circular",
        siteLabels: ["attP1", "attP2r"],
        sites: fixture.donor.sites,
      },
      {
        role: "insert",
        index: 0,
        documentId: "doc-bp-insert",
        documentName: "attB Insert",
        revision: fixture.insertDocument.revision,
        topology: "linear",
        siteLabels: ["attB1", "attB2r"],
        sites: fixture.insert.sites,
      },
    ]);
    const provenanceRecord = payload.provenance?.[0];
    expect(provenanceRecord?.detail["operation"]).toBe("gateway-bp");
    expect(JSON.stringify(provenanceRecord ?? {})).not.toContain(fixture.oracle.residues);

    const history = historyForPayload(payload);
    expect(history.events.map((event) => event.operation.label)).toEqual([
      GATEWAY_BP_HISTORY_LABEL,
    ]);
    expect(parseHistoryGraph(history).ok).toBe(true);

    expect(
      JSON.stringify({
        donor: fixture.donorDocument,
        insert: fixture.insertDocument,
        donorSelection: fixture.inputs.donor,
        insertSelection: fixture.inputs.insert,
      }),
    ).toBe(before);
  });

  it("refuses duplicate product feature ids and unrepresentable source locations by name", async () => {
    const fixture = bpFixture();
    const duplicateInsert = fragmentDocument({
      documentId: "doc-dup-feature",
      name: "Duplicate feature insert",
      fragment: fixture.insert,
      features: [
        regionFeature("dup", "First dup", 33, 40),
        regionFeature("dup", "Second dup", 41, 46),
      ],
    });
    const duplicate = await planGatewayCreation({
      mode: "bp",
      donor: selectionFor(fixture.donorDocument),
      insert: selectionFor(duplicateInsert),
    });
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok) throw new Error("expected duplicate refusal");
    expect(duplicate.code).toBe("gateway.creation.duplicate-feature-id");
    expect(duplicate.message).toContain("gateway:insert:0:dup");

    const unrepresentableInsert = fragmentDocument({
      documentId: "doc-bad-location",
      name: "Bad location insert",
      fragment: fixture.insert,
      features: [
        regionFeature(
          "bad-location",
          "Out of range feature",
          fixture.insert.residues.length - 3,
          fixture.insert.residues.length + 4,
        ),
      ],
    });
    const unrepresentable = await planGatewayCreation({
      mode: "bp",
      donor: selectionFor(fixture.donorDocument),
      insert: selectionFor(unrepresentableInsert),
    });
    expect(unrepresentable.ok).toBe(false);
    if (unrepresentable.ok) throw new Error("expected unrepresentable refusal");
    expect(unrepresentable.code).toBe("gateway.creation.feature-unrepresentable");
    expect(unrepresentable.message).toContain("Out of range feature");
  });

  it("refuses a stale plan when inputs no longer match the computed run", async () => {
    const fixture = bpFixture();
    const run = await gatewayPlanGateway(fixture.inputs);
    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error("expected run");
    const changed: GatewayPlanInputs = {
      ...fixture.inputs,
      donor: {
        ...fixture.inputs.donor,
        snapshot: {
          ...fixture.inputs.donor.snapshot,
          revision: fixture.inputs.donor.snapshot.revision + 1,
        },
      },
    };
    const stale = buildGatewayCreationPlan(changed, run);
    expect(stale.ok).toBe(false);
    if (stale.ok) throw new Error("expected stale plan refusal");
    expect(stale.code).toBe("gateway.creation.stale-plan");
  });

  it("passes a science refusal through creation planning with no payload", async () => {
    const fixture = bpFixture();
    const linearDonor = linearFragment([
      DONOR_PREFIX,
      { kind: "attP", variant: 1, strand: 1 },
      INSERT_BODIES[1],
      { kind: "attP", variant: 2, strand: -1 },
      "TTGCAAGGTC",
    ]);
    const document = fragmentDocument({
      documentId: "doc-linear-donor",
      name: "Linear donor",
      fragment: linearDonor,
    });
    const outcome = await planGatewayCreation({
      mode: "bp",
      donor: selectionFor(document),
      insert: fixture.inputs.insert,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected science refusal");
    expect(outcome.code).toBe("science.gateway.topology-mismatch");
    expect(outcome.message).toBe("The donor attP vector must be circular; received linear");
    expect(outcome.diagnostics.some((entry) => entry.code === outcome.code)).toBe(true);
    expect("steps" in outcome).toBe(false);
    expect("productDocument" in outcome).toBe(false);
  });
});

describe("Gateway LR creation payload and History", () => {
  // eslint-disable-next-line complexity -- one LR scenario verifies the payload, feature remap, exclusions and History together.
  it("remaps retained features, excludes replaced sites and carries no invented primers", async () => {
    const fixture = lrTwoFixture();
    const outcome = await planGatewayCreation(fixture.inputs);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(`LR creation failed: ${outcome.code}`);
    expect(outcome.intermediateEntryClones).toEqual([]);
    expect(outcome.productDocument.kind).toBe("expression-clone");
    expect(outcome.productDocument.label).toBe(GATEWAY_LR_HISTORY_LABEL);
    expect(outcome.steps).toHaveLength(1);
    const payload = outcome.productDocument.payload;
    expect(payloadValid(payload)).toBe(true);
    expect(payload.residues).toBe(fixture.oracle.residues);
    expect(payload.topology).toBe("circular");
    expect(payload.name).toBe(
      "Entry Clone 1 + Entry Clone 2 + Destination Vector Expression Clone",
    );
    expect(payload.creation?.label).toBe(GATEWAY_LR_HISTORY_LABEL);
    expect(payload.creation?.parameters).toMatchObject({
      operation: "gateway-lr",
      mode: "lr",
      arity: 2,
      productLength: fixture.oracle.residues.length,
      sourceDocumentIds: ["doc-lr-dest", "doc-lr-entry-1", "doc-lr-entry-2"],
    });
    expect(payload.primers).toBeUndefined();

    const projection = outcome.productDocument.projection;
    expect(projection.primers).toEqual([]);
    expect(projection.excluded).toHaveLength(6);
    expect(projection.excluded.every((entry) => entry.reason === "replaced-att-site")).toBe(true);

    const featureById = new Map(payload.features?.map((feature) => [feature.id, feature]) ?? []);
    const firstEntryFeature = featureById.get("gateway:entry:0:entry-feature-1");
    expect(firstEntryFeature).toMatchObject({
      name: "Entry body 1",
      strand: "forward",
      location: {
        kind: "single",
        segments: [
          {
            start: (fixture.oracle.sites[0]?.end ?? 0) + 2,
            end: (fixture.oracle.sites[0]?.end ?? 0) + 14,
          },
        ],
      },
    });
    const destinationMarker = featureById.get("gateway:destination:0:dest-marker");
    const destinationLength = fixture.destination.residues.length;
    const lastSiteEnd = fixture.oracle.sites.at(-1)?.end ?? 0;
    expect(destinationMarker).toMatchObject({
      name: "Dest marker",
      location: {
        kind: "single",
        segments: [
          {
            start: lastSiteEnd + DEST_SUFFIX.length + 2,
            end: lastSiteEnd + DEST_SUFFIX.length + 8,
          },
        ],
      },
    });
    expect(destinationLength).toBeGreaterThan(lastSiteEnd);
    expect(
      payload.features
        ?.filter((feature) => feature.name.startsWith("att"))
        .map((feature) => feature.name),
    ).toEqual(fixture.oracle.sites.map((site) => fixtureSiteLabel(site)));
    const history = historyForPayload(payload);
    expect(history.events.map((event) => event.operation.label)).toEqual([
      GATEWAY_LR_HISTORY_LABEL,
    ]);
    expect(parseHistoryGraph(history).ok).toBe(true);
  });
});

describe("Gateway BP+LR ordered creation, provenance children and resume", () => {
  // eslint-disable-next-line complexity -- one multi-step scenario asserts order, payloads, provenance, History and source immutability.
  it("creates preflighted intermediates before the final expression clone with BP provenance children", async () => {
    const fixture = bplrTwoFixture();
    const before = JSON.stringify({
      destination: fixture.inputs.destination,
      fragments: fixture.inputs.fragments,
    });
    const outcome = await planGatewayCreation(fixture.inputs);
    expect(outcome.ok, outcome.ok ? "" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) throw new Error(`BP+LR creation failed: ${outcome.code}`);
    const plan: GatewayCreationPlanSuccess = outcome;
    expect(plan.intermediateEntryClones).toHaveLength(2);
    expect(plan.steps).toHaveLength(3);
    expect(plan.steps.map((step) => step.kind)).toEqual([
      "entry-clone",
      "entry-clone",
      "expression-clone",
    ]);
    expect(plan.steps.map((step) => step.payload.name)).toEqual([
      "Insert 1 + Donor 1 Entry Clone",
      "Insert 2 + Donor 2 Entry Clone",
      plan.productDocument.productName,
    ]);
    expect(plan.steps[2]?.payload).toBe(plan.productDocument.payload);
    expect(plan.intermediateEntryClones.map((entry) => entry.creation.label)).toEqual([
      GATEWAY_BP_HISTORY_LABEL,
      GATEWAY_BP_HISTORY_LABEL,
    ]);
    expect(plan.productDocument.label).toBe(GATEWAY_LR_HISTORY_LABEL);
    expect(plan.productDocument.kind).toBe("expression-clone");
    const finalPayload = plan.productDocument.payload;
    expect(payloadValid(finalPayload)).toBe(true);
    expect(finalPayload.creation?.label).toBe(GATEWAY_LR_HISTORY_LABEL);
    expect(finalPayload.creation?.parameters).toMatchObject({
      operation: "gateway-bp-lr",
      mode: "bp-lr",
      arity: 2,
      sourceDocumentIds: [
        "doc-bplr-dest",
        "doc-bplr-donor-1",
        "doc-bplr-insert-1",
        "doc-bplr-donor-2",
        "doc-bplr-insert-2",
      ],
      sourceRevisions: [4, 0, 0, 0, 0],
    });
    expect(finalPayload.provenance).toHaveLength(2);
    for (const [index, record] of (finalPayload.provenance ?? []).entries()) {
      const history = record.detail["history"];
      expect(history).toMatchObject({
        label: GATEWAY_BP_HISTORY_LABEL,
        parameters: {
          operation: "gateway-bp",
          mode: "bp",
          arity: 1,
          pairIndex: index,
        },
      });
      expect(JSON.stringify(record)).not.toContain(finalPayload.residues);
    }

    const intermediateZero = pick(plan.intermediateEntryClones, 0);
    expect(intermediateZero.payload.creation?.label).toBe(GATEWAY_BP_HISTORY_LABEL);
    expect(intermediateZero.payload.creation?.parameters).toMatchObject({
      operation: "gateway-bp",
      mode: "bp",
      arity: 1,
      workflowOperation: "gateway-bp-lr",
      workflowMode: "bp-lr",
      workflowArity: 2,
      pairIndex: 0,
      sourceDocumentIds: ["doc-bplr-donor-1", "doc-bplr-insert-1"],
    });
    expect(
      intermediateZero.payload.features?.some(
        (feature) => feature.id === "gateway:insert:0:insert-feature-1",
      ),
    ).toBe(true);
    expect(intermediateZero.payload.features?.map((feature) => feature.name)).toContain("attL1");
    const intermediateOne = pick(plan.intermediateEntryClones, 1);
    expect(
      intermediateOne.payload.features?.some(
        (feature) => feature.id === "gateway:insert:0:insert-feature-2",
      ),
    ).toBe(true);

    const finalFeatureNames =
      finalPayload.features
        ?.filter((feature) => feature.name.startsWith("att"))
        .map((feature) => feature.name) ?? [];
    expect(finalFeatureNames).toEqual(
      BPLR_SCHEMES[2].expectedSites.map((site) => fixtureSiteLabel(site)),
    );
    expect(
      finalPayload.features?.some(
        (feature) => feature.id === "gateway:entry:0:gateway:insert:0:insert-feature-1",
      ),
    ).toBe(true);
    expect(
      finalPayload.features?.some(
        (feature) => feature.id === "gateway:entry:1:gateway:insert:0:insert-feature-2",
      ),
    ).toBe(true);
    const finalExcluded = plan.productDocument.projection.excluded;
    expect(finalExcluded.filter((entry) => entry.reason === "replaced-att-site")).toHaveLength(6);
    expect(
      finalExcluded
        .filter((entry) => entry.reason === "outside-retained")
        .map((entry) => entry.name)
        .sort(),
    ).toEqual(["Donor marker 1", "Donor marker 2"]);

    const history = historyForPayload(finalPayload);
    expect(history.events.map((event) => event.operation.label)).toEqual([
      GATEWAY_LR_HISTORY_LABEL,
      GATEWAY_BP_HISTORY_LABEL,
      GATEWAY_BP_HISTORY_LABEL,
    ]);
    expect(history.events[0]?.operation.parameters).toMatchObject({ operation: "gateway-bp-lr" });
    expect(history.events[1]?.operation.parameters).toMatchObject({
      operation: "gateway-bp",
      pairIndex: 0,
    });
    expect(history.events[2]?.operation.parameters).toMatchObject({
      operation: "gateway-bp",
      pairIndex: 1,
    });
    expect(parseHistoryGraph(history).ok).toBe(true);

    const intermediateHistory = historyForPayload(intermediateZero.payload);
    expect(intermediateHistory.events.map((event) => event.operation.label)).toEqual([
      GATEWAY_BP_HISTORY_LABEL,
    ]);
    expect(
      JSON.stringify({
        destination: fixture.inputs.destination,
        fragments: fixture.inputs.fragments,
      }),
    ).toBe(before);
  });

  it("runs ordered create steps, resumes after a partial failure and never duplicates writes", async () => {
    const plan = await planGatewayCreation(bplrTwoFixture().inputs);
    expect(plan.ok).toBe(true);
    if (!plan.ok) throw new Error("expected plan");
    const calls: GatewayCreateStep[] = [];
    const ids: Record<string, string> = {
      "Insert 1 + Donor 1 Entry Clone": "doc-entry-1",
      "Insert 2 + Donor 2 Entry Clone": "doc-entry-2",
      [plan.productDocument.productName]: "doc-final",
    };
    let failingName: string | null = plan.productDocument.productName;
    const create = async (
      payload: CreateDocumentPayload,
      summary: string,
    ): Promise<DocumentCreateResponse | null> => {
      const step = { payload, summary };
      calls.push(step);
      if (payload.name === failingName) return failureResponse();
      return createdResponse(ids[payload.name] ?? "doc-unknown");
    };

    const failed = await runGatewayCreateSteps(plan.steps, create);
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error("expected partial failure");
    expect(failed.createdSteps.map((entry) => [entry.index, entry.name, entry.documentId])).toEqual(
      [
        [0, "Insert 1 + Donor 1 Entry Clone", "doc-entry-1"],
        [1, "Insert 2 + Donor 2 Entry Clone", "doc-entry-2"],
      ],
    );
    expect(failed.failedStep).toBe(2);
    expect(failed.failedName).toBe(plan.productDocument.productName);
    expect(failed.canResume).toBe(true);
    expect(failed.cancelled).toBe(false);
    expect(failed.message).toContain("Retry Create to create the remaining 1 document");
    expect(calls.map((step) => step.payload.name)).toEqual(
      plan.steps.map((step) => step.payload.name),
    );

    const progress = gatewayCreateProgressAfterFailure({
      planKey: plan.planKey,
      result: failed,
    });
    expect(progress).not.toBeNull();
    expect(createdGatewayStepsForPlan(progress, plan.planKey)).toEqual(failed.createdSteps);
    expect(createdGatewayStepsForPlan(progress, "other-plan")).toEqual([]);
    expect(
      createdGatewayStepsForPlan(
        { planKey: plan.planKey, createdSteps: failed.createdSteps },
        null,
      ),
    ).toEqual([]);

    calls.length = 0;
    failingName = null;
    const resumed = await runGatewayCreateSteps(plan.steps, create, failed.createdSteps);
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) throw new Error("expected resume success");
    expect(calls.map((step) => step.payload.name)).toEqual([plan.productDocument.productName]);
    expect(resumed.createdSteps.map((entry) => [entry.index, entry.documentId])).toEqual([
      [0, "doc-entry-1"],
      [1, "doc-entry-2"],
      [2, "doc-final"],
    ]);

    calls.length = 0;
    const duplicate = await runGatewayCreateSteps(plan.steps, create, resumed.createdSteps);
    expect(duplicate.ok).toBe(true);
    if (!duplicate.ok) throw new Error("expected duplicate guard success");
    expect(calls).toEqual([]);
    expect(duplicate.createdSteps).toEqual(resumed.createdSteps);
  });

  it("cancels before writing any document", async () => {
    const plan = await planGatewayCreation(bplrTwoFixture().inputs);
    expect(plan.ok).toBe(true);
    if (!plan.ok) throw new Error("expected plan");
    const calls: string[] = [];
    const create = async (
      payload: CreateDocumentPayload,
    ): Promise<DocumentCreateResponse | null> => {
      calls.push(payload.name);
      return createdResponse("doc-should-not-exist");
    };
    const cancelled = await runGatewayCreateSteps(plan.steps, create, [], {
      isCancelled: () => true,
    });
    expect(cancelled.ok).toBe(false);
    if (cancelled.ok) throw new Error("expected cancellation result");
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.createdSteps).toEqual([]);
    expect(cancelled.failedStep).toBe(0);
    expect(cancelled.message).toContain("no documents were written");
    expect(calls).toEqual([]);

    let cancelAfterFirst = false;
    calls.length = 0;
    const midCancel = await runGatewayCreateSteps(
      plan.steps,
      async (payload) => {
        calls.push(payload.name);
        return createdResponse(idsFor(payload.name));
      },
      [],
      {
        isCancelled: () => {
          if (calls.length === 1) cancelAfterFirst = true;
          return cancelAfterFirst;
        },
      },
    );
    expect(midCancel.ok).toBe(false);
    if (midCancel.ok) throw new Error("expected mid cancellation");
    expect(midCancel.cancelled).toBe(true);
    expect(midCancel.createdSteps).toHaveLength(1);
    expect(calls).toEqual([plan.steps[0]?.payload.name]);

    calls.length = 0;
    const noResponse = await runGatewayCreateSteps(plan.steps, async (payload) => {
      calls.push(payload.name);
      return null;
    });
    expect(noResponse.ok).toBe(false);
    if (noResponse.ok) throw new Error("expected failure");
    expect(noResponse.createdSteps).toEqual([]);
    expect(noResponse.cancelled).toBe(false);
    expect(noResponse.message).toBe("The document service did not respond");
  });
});

function idsFor(name: string): string {
  return `doc-${name.replace(/\W+/gu, "-").toLowerCase()}`;
}
