import { describe, expect, it } from "vitest";

import {
  GATEWAY_ACTIONS,
  gatewayCommandForAction,
  gatewayInputsSignature,
  gatewayPlanGateway,
  type GatewayBpLrInputs,
  type GatewayBpInputs,
  type GatewayLrInputs,
  type GatewayPlanInputs,
  type GatewaySourceSelection,
} from "../../src/renderer/src/gateway-model";
import type { GatewayFragment, GatewayProduct } from "@slapgene/science";
import {
  BPLR_SCHEMES,
  DEST_PREFIX,
  ENTRY_BACKBONES,
  INSERT_BODIES,
  INSERT_PREFIX,
  bpExpectedSites,
  destinationFragment,
  donorFragment,
  entryFragment,
  fixtureSiteLabel,
  insertFragment,
  linearFragment,
  oracleProduct,
} from "../fixtures/gateway/chemistry";
import { fragmentDocument, requireSelection } from "../fixtures/gateway/sources";

function pick<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new RangeError(`fixture item ${String(index)} missing`);
  return value;
}

function selectionFor(
  documentId: string,
  name: string,
  fragment: GatewayFragment,
): GatewaySourceSelection {
  return requireSelection(
    fragmentDocument({
      documentId,
      name,
      fragment,
    }),
  );
}

function bpInputs(): GatewayBpInputs {
  const descriptor = pick(BPLR_SCHEMES[1].fragments, 0);
  return {
    mode: "bp",
    donor: selectionFor(
      "doc-bp-donor",
      "BP Donor",
      donorFragment(
        descriptor.leftVariant,
        descriptor.leftStrand,
        descriptor.rightVariant,
        descriptor.rightStrand,
      ),
    ),
    insert: selectionFor(
      "doc-bp-insert",
      "BP Insert",
      insertFragment(
        descriptor.leftVariant,
        descriptor.leftStrand,
        descriptor.body,
        descriptor.rightVariant,
        descriptor.rightStrand,
      ),
    ),
  };
}

function lrInputs(count: 1 | 2 | 3 | 4): GatewayLrInputs {
  const scheme = BPLR_SCHEMES[count];
  const entries = scheme.fragments.map((descriptor, index) => {
    const [left, right] = bpExpectedSites(descriptor);
    return selectionFor(
      `doc-lr-entry-${String(index + 1)}`,
      `Entry clone ${String(index + 1)}`,
      entryFragment(left, descriptor.body, right, pick(ENTRY_BACKBONES, index)),
    );
  });
  return {
    mode: "lr",
    destination: selectionFor("doc-lr-dest", "LR Destination", destinationFragment()),
    entryClones: entries,
  };
}

function bplrInputs(count: 1 | 2 | 3 | 4): GatewayBpLrInputs {
  const scheme = BPLR_SCHEMES[count];
  const fragments = scheme.fragments.map((descriptor, index) => ({
    insert: selectionFor(
      `doc-bplr-insert-${String(index + 1)}`,
      `BP+LR insert ${String(index + 1)}`,
      insertFragment(
        descriptor.leftVariant,
        descriptor.leftStrand,
        descriptor.body,
        descriptor.rightVariant,
        descriptor.rightStrand,
      ),
    ),
    donor: selectionFor(
      `doc-bplr-donor-${String(index + 1)}`,
      `BP+LR donor ${String(index + 1)}`,
      donorFragment(
        descriptor.leftVariant,
        descriptor.leftStrand,
        descriptor.rightVariant,
        descriptor.rightStrand,
      ),
    ),
  }));
  return {
    mode: "bp-lr",
    destination: selectionFor("doc-bplr-dest", "BP+LR Destination", destinationFragment()),
    fragments,
  };
}

function expectedAnnotations(product: {
  readonly sites: readonly {
    kind: GatewayProduct["sites"][number]["kind"];
    variant: number;
    strand: 1 | -1;
  }[];
}): readonly string[] {
  return product.sites.map(
    (site) => `${site.kind}${String(site.variant)}${site.strand === -1 ? "r" : ""}`,
  );
}

describe("Gateway action and mode table", () => {
  it("maps the nine authorized actions to exact commands and science operations", () => {
    expect(
      GATEWAY_ACTIONS.map((entry) => [entry.actionId, entry.label, entry.command, entry.operation]),
    ).toEqual([
      ["actions:gateway-bp", "BP Cloning…", { mode: "bp", arity: 1 }, "gateway-bp"],
      ["actions:gateway-lr-1", "LR Cloning: One Fragment…", { mode: "lr", arity: 1 }, "gateway-lr"],
      [
        "actions:gateway-lr-2",
        "LR Cloning: Two Fragments…",
        { mode: "lr", arity: 2 },
        "gateway-lr",
      ],
      [
        "actions:gateway-lr-3",
        "LR Cloning: Three Fragments…",
        { mode: "lr", arity: 3 },
        "gateway-lr",
      ],
      [
        "actions:gateway-lr-4",
        "LR Cloning: Four Fragments…",
        { mode: "lr", arity: 4 },
        "gateway-lr",
      ],
      [
        "actions:gateway-bp-lr-1",
        "BP + LR Cloning: One Fragment…",
        { mode: "bp-lr", arity: 1 },
        "gateway-bp-lr",
      ],
      [
        "actions:gateway-bp-lr-2",
        "BP + LR Cloning: Two Fragments…",
        { mode: "bp-lr", arity: 2 },
        "gateway-bp-lr",
      ],
      [
        "actions:gateway-bp-lr-3",
        "BP + LR Cloning: Three Fragments…",
        { mode: "bp-lr", arity: 3 },
        "gateway-bp-lr",
      ],
      [
        "actions:gateway-bp-lr-4",
        "BP + LR Cloning: Four Fragments…",
        { mode: "bp-lr", arity: 4 },
        "gateway-bp-lr",
      ],
    ]);
    for (const entry of GATEWAY_ACTIONS) {
      expect(gatewayCommandForAction(entry.actionId)).toEqual(entry.command);
    }
    expect(gatewayCommandForAction("actions:gateway-bp-2")).toBeNull();
  });
});

describe("Gateway exact request builders across all nine actions", () => {
  it("builds the exact BP parameters with one DNA source input", async () => {
    const inputs = bpInputs();
    const descriptor = pick(BPLR_SCHEMES[1].fragments, 0);
    const expectedDonor = donorFragment(
      descriptor.leftVariant,
      descriptor.leftStrand,
      descriptor.rightVariant,
      descriptor.rightStrand,
    );
    const expectedInsert = insertFragment(
      descriptor.leftVariant,
      descriptor.leftStrand,
      descriptor.body,
      descriptor.rightVariant,
      descriptor.rightStrand,
    );
    const outcome = await gatewayPlanGateway(inputs);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("expected BP success");
    expect(outcome.actionId).toBe("actions:gateway-bp");
    expect(outcome.command).toEqual({ mode: "bp", arity: 1 });
    expect(outcome.operation).toBe("gateway-bp");
    expect(outcome.parameters).toEqual({ donor: expectedDonor, insert: expectedInsert });
    expect(Object.keys(outcome.parameters).sort()).toEqual(["donor", "insert"]);
    expect(outcome.scienceInput).toEqual({
      kind: "sequence",
      molecule: "dna",
      topology: "circular",
      strandedness: "double",
      residues: expectedDonor.residues,
    });
    const oracle = oracleProduct(expectedDonor, [expectedInsert], bpExpectedSites(descriptor));
    expect(outcome.product.residues).toBe(oracle.residues);
    expect(outcome.product.length).toBe(oracle.residues.length);
    expect(outcome.product.sites).toEqual(oracle.sites);
    expect(outcome.product.topology).toBe("circular");
    expect(outcome.product.circular).toBe(true);
    expect(outcome.entryClones).toEqual([]);
    expect(outcome.entryCloneViews).toEqual([]);
    expect(outcome.productName).toBe("BP Insert + BP Donor Entry Clone");
    expect(outcome.view.sites.map((site) => site.name)).toEqual(
      expectedAnnotations(outcome.product),
    );
    const firstResultSite = oracle.sites[0];
    if (firstResultSite === undefined) throw new Error("oracle missing first site");
    expect(outcome.view.sites[0]).toMatchObject({
      name: fixtureSiteLabel(firstResultSite),
      start: firstResultSite.start,
      end: firstResultSite.end,
      coreStart: firstResultSite.coreStart,
      coreEnd: firstResultSite.coreEnd,
      strand: firstResultSite.strand,
      strandLabel: firstResultSite.strand === 1 ? "+" : "-",
      length: firstResultSite.end - firstResultSite.start,
    });
    outcome.product.junctions.forEach((junction, index) => {
      expect(outcome.view.junctions[index]).toMatchObject({
        position: junction.position,
        leftRole: junction.leftRole,
        leftIndex: junction.leftIndex,
        rightRole: junction.rightRole,
        rightIndex: junction.rightIndex,
      });
      expect(outcome.view.sites[index]?.coreEnd).toBe(junction.position);
    });
    expect(outcome.product.composition.map((entry) => [entry.role, entry.index])).toEqual([
      ["donor", 0],
      ["insert", 0],
      ["donor", 0],
      ["donor", 0],
    ]);
    expect(outcome.view).toEqual({
      residues: outcome.product.residues,
      length: outcome.product.length,
      topology: outcome.product.topology,
      circular: outcome.product.circular,
      composition: outcome.product.composition.map((entry) => ({
        role: entry.role,
        index: entry.index,
        orientation: entry.orientation,
        strandLabel: entry.orientation === 1 ? "+" : "-",
        start: entry.start,
        end: entry.end,
        length: entry.length,
        sourceStart: entry.sourceStart,
      })),
      sites: outcome.product.sites.map((site) => ({
        name: fixtureSiteLabel(site),
        kind: site.kind,
        variant: site.variant,
        strand: site.strand,
        strandLabel: site.strand === 1 ? "+" : "-",
        start: site.start,
        end: site.end,
        coreStart: site.coreStart,
        coreEnd: site.coreEnd,
        length: site.end - site.start,
      })),
      junctions: outcome.product.junctions.map((junction, index) => ({
        index,
        name: fixtureSiteLabel(junction),
        kind: junction.kind,
        variant: junction.variant,
        strand: junction.strand,
        strandLabel: junction.strand === 1 ? "+" : "-",
        position: junction.position,
        leftRole: junction.leftRole,
        leftIndex: junction.leftIndex,
        rightRole: junction.rightRole,
        rightIndex: junction.rightIndex,
      })),
    });
  });

  it.each([1, 2, 3, 4] as const)(
    "builds exact LR parameters and matches the oracle for %i entry clone(s)",
    async (count) => {
      const inputs = lrInputs(count);
      const scheme = BPLR_SCHEMES[count];
      const destination = destinationFragment();
      const entries = scheme.fragments.map((descriptor, index) => {
        const [left, right] = bpExpectedSites(descriptor);
        return entryFragment(left, descriptor.body, right, pick(ENTRY_BACKBONES, index));
      });
      const outcome = await gatewayPlanGateway(inputs);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("expected LR success");
      expect(outcome.actionId).toBe(`actions:gateway-lr-${String(count)}`);
      expect(outcome.command).toEqual({ mode: "lr", arity: count });
      expect(outcome.operation).toBe("gateway-lr");
      expect(outcome.parameters).toEqual({ destination, entryClones: entries });
      expect(Object.keys(outcome.parameters).sort()).toEqual(["destination", "entryClones"]);
      expect(outcome.scienceInput).toEqual({
        kind: "sequence",
        molecule: "dna",
        topology: "circular",
        strandedness: "double",
        residues: destination.residues,
      });
      const oracle = oracleProduct(destination, entries, scheme.expectedSites);
      expect(outcome.product.residues).toBe(oracle.residues);
      expect(outcome.product.sites).toEqual(oracle.sites);
      expect(outcome.product.length).toBe(oracle.residues.length);
      expect(outcome.entryClones).toEqual([]);
      expect(outcome.productName).toBe(
        `${inputs.entryClones.map((entry) => entry.snapshot.name).join(" + ")} + LR Destination Expression Clone`,
      );
      expect(outcome.entryCloneNames).toEqual([]);
    },
  );

  it.each([1, 2, 3, 4] as const)(
    "builds exact BP+LR parameters and intermediate/final products for %i pair(s)",
    async (count) => {
      const inputs = bplrInputs(count);
      const scheme = BPLR_SCHEMES[count];
      const destination = destinationFragment();
      const expectedFragments = scheme.fragments.map((descriptor) => ({
        insert: insertFragment(
          descriptor.leftVariant,
          descriptor.leftStrand,
          descriptor.body,
          descriptor.rightVariant,
          descriptor.rightStrand,
        ),
        donor: donorFragment(
          descriptor.leftVariant,
          descriptor.leftStrand,
          descriptor.rightVariant,
          descriptor.rightStrand,
        ),
      }));
      const outcome = await gatewayPlanGateway(inputs);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("expected BP+LR success");
      expect(outcome.actionId).toBe(`actions:gateway-bp-lr-${String(count)}`);
      expect(outcome.operation).toBe("gateway-bp-lr");
      expect(outcome.parameters).toEqual({
        fragments: expectedFragments,
        destination,
      });
      expect(Object.keys(outcome.parameters).sort()).toEqual(["destination", "fragments"]);
      expect(outcome.scienceInput).toEqual({
        kind: "sequence",
        molecule: "dna",
        topology: "circular",
        strandedness: "double",
        residues: destination.residues,
      });
      const expectedEntries = scheme.fragments.map((descriptor, index) => {
        const donor = pick(expectedFragments, index).donor;
        const insert = pick(expectedFragments, index).insert;
        const oracle = oracleProduct(donor, [insert], bpExpectedSites(descriptor));
        return oracle;
      });
      expect(outcome.entryClones.map((product) => product.residues)).toEqual(
        expectedEntries.map((entry) => entry.residues),
      );
      outcome.entryClones.forEach((product, index) => {
        expect(product.sites).toEqual(expectedEntries[index]?.sites);
      });
      const entryFragments: GatewayFragment[] = expectedEntries.map((entry) => ({
        residues: entry.residues,
        topology: "circular",
        sites: entry.sites.map((site) => ({ ...site })),
      }));
      const finalOracle = oracleProduct(destination, entryFragments, scheme.expectedSites);
      expect(outcome.product.residues).toBe(finalOracle.residues);
      expect(outcome.product.sites).toEqual(finalOracle.sites);
      expect(outcome.product.length).toBe(finalOracle.residues.length);
      expect(outcome.entryCloneNames).toHaveLength(count);
      expect(outcome.entryCloneViews.map((view) => view.sites.map((site) => site.name))).toEqual(
        outcome.entryClones.map(expectedAnnotations),
      );
      expect(outcome.entryCloneNames[0]).toBe("BP+LR insert 1 + BP+LR donor 1 Entry Clone");
      expect(outcome.entryCloneNames).toEqual(
        inputs.fragments.map(
          (pair) => `${pair.insert.snapshot.name} + ${pair.donor.snapshot.name} Entry Clone`,
        ),
      );
      expect(outcome.productName).toBe(
        `${[...outcome.entryCloneNames, inputs.destination.snapshot.name].join(" + ")} Expression Clone`,
      );
    },
  );
});

describe("Gateway signature and staleness invalidation", () => {
  it("changes the plan signature on source, declaration, order, arity and mode changes", () => {
    const bp = bpInputs();
    const bpSignature = gatewayInputsSignature(bp);
    expect(gatewayInputsSignature(bp)).toBe(bpSignature);
    expect(gatewayInputsSignature(lrInputs(1))).not.toBe(bpSignature);

    const donor = bp.donor;
    const revisionChanged: GatewayPlanInputs = {
      ...bp,
      donor: {
        ...donor,
        snapshot: { ...donor.snapshot, revision: donor.snapshot.revision + 1 },
      },
    };
    expect(gatewayInputsSignature(revisionChanged)).not.toBe(bpSignature);

    const declarationChanged: GatewayPlanInputs = {
      ...bp,
      donor: {
        ...donor,
        declaration: {
          ...donor.declaration,
          labels: ["attP1", "attP3r"],
        },
      },
    };
    expect(gatewayInputsSignature(declarationChanged)).not.toBe(bpSignature);

    const trimmedFeatures: GatewayPlanInputs = {
      ...bp,
      insert: {
        ...bp.insert,
        snapshot: { ...bp.insert.snapshot, features: bp.insert.snapshot.features.slice(1) },
      },
    };
    expect(gatewayInputsSignature(trimmedFeatures)).not.toBe(bpSignature);

    const lrOne = lrInputs(1);
    const lrTwo = lrInputs(2);
    expect(gatewayInputsSignature(lrOne)).not.toBe(gatewayInputsSignature(lrTwo));

    const lrReordered: GatewayLrInputs = {
      ...lrTwo,
      entryClones: [...lrTwo.entryClones].reverse(),
    };
    expect(gatewayInputsSignature(lrReordered)).not.toBe(gatewayInputsSignature(lrTwo));
  });

  it("keeps a plan current only for the exact captured inputs and never mutates sources", async () => {
    const inputs = bpInputs();
    const before = JSON.stringify({
      donor: inputs.donor.snapshot,
      insert: inputs.insert.snapshot,
      donorDeclaration: inputs.donor.declaration,
      insertDeclaration: inputs.insert.declaration,
    });
    const outcome = await gatewayPlanGateway(inputs);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("expected plan");
    expect(outcome.inputSignature).toBe(gatewayInputsSignature(inputs));
    expect(gatewayInputsSignature(lrInputs(1))).not.toBe(outcome.inputSignature);
    expect(
      JSON.stringify({
        donor: inputs.donor.snapshot,
        insert: inputs.insert.snapshot,
        donorDeclaration: inputs.donor.declaration,
        insertDeclaration: inputs.insert.declaration,
      }),
    ).toBe(before);
  });
});

describe("Gateway refusals", () => {
  it("refuses stale declarations before running science", async () => {
    const inputs = bpInputs();
    const stale: GatewayBpInputs = {
      ...inputs,
      donor: {
        ...inputs.donor,
        snapshot: { ...inputs.donor.snapshot, revision: inputs.donor.snapshot.revision + 1 },
      },
    };
    const outcome = await gatewayPlanGateway(stale);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected stale refusal");
    expect(outcome.code).toBe("gateway.sites.stale-revision");
    expect(outcome.parameters).toBeNull();
    expect("product" in outcome).toBe(false);
  });

  it("passes science topology and kind refusals through verbatim with no product", async () => {
    const descriptor = pick(BPLR_SCHEMES[1].fragments, 0);
    const linearDonorFragment: GatewayFragment = linearFragment([
      DEST_PREFIX,
      { kind: "attP", variant: descriptor.leftVariant, strand: descriptor.leftStrand },
      INSERT_BODIES[0],
      { kind: "attP", variant: descriptor.rightVariant, strand: descriptor.rightStrand },
      INSERT_BODIES[1],
    ]);
    const insertSelection = selectionFor(
      "doc-insert",
      "Insert",
      insertFragment(
        descriptor.leftVariant,
        descriptor.leftStrand,
        descriptor.body,
        descriptor.rightVariant,
        descriptor.rightStrand,
      ),
    );
    const donorSelection = selectionFor("doc-donor-linear", "Donor linear", linearDonorFragment);
    const topology = await gatewayPlanGateway({
      mode: "bp",
      donor: donorSelection,
      insert: insertSelection,
    });
    expect(topology.ok).toBe(false);
    if (topology.ok) throw new Error("expected topology refusal");
    expect(topology.code).toBe("science.gateway.topology-mismatch");
    expect(topology.message).toBe("The donor attP vector must be circular; received linear");
    expect(topology.parameters).not.toBeNull();
    expect("product" in topology).toBe(false);
    expect(topology.diagnostics.some((entry) => entry.code === topology.code)).toBe(true);

    const wrongKindInsert = linearFragment([
      INSERT_PREFIX,
      { kind: "attL", variant: 1, strand: 1 },
      INSERT_BODIES[0],
      { kind: "attL", variant: 2, strand: -1 },
      "GGATCC",
    ]);
    const kind = await gatewayPlanGateway({
      mode: "bp",
      donor: bpInputs().donor,
      insert: selectionFor("doc-kind", "Wrong kind", wrongKindInsert),
    });
    expect(kind.ok).toBe(false);
    if (kind.ok) throw new Error("expected kind refusal");
    expect(kind.code).toBe("science.gateway.kind-mismatch");
    expect(kind.message).toBe("The linear attB fragment must carry attB sites; site 0 is attL");
    expect("product" in kind).toBe(false);
  });

  it("refuses LR and BP+LR arities outside 1 to 4 without calling science", async () => {
    const one = lrInputs(1);
    const zeroEntries = await gatewayPlanGateway({ ...one, entryClones: [] });
    expect(zeroEntries.ok).toBe(false);
    if (zeroEntries.ok) throw new Error("expected arity refusal");
    expect(zeroEntries.code).toBe("gateway.model.arity");
    expect(zeroEntries.parameters).toBeNull();

    const entrySelection = pick(one.entryClones, 0);
    const fiveEntries = await gatewayPlanGateway({
      ...one,
      entryClones: [entrySelection, entrySelection, entrySelection, entrySelection, entrySelection],
    });
    expect(fiveEntries.ok).toBe(false);
    if (fiveEntries.ok) throw new Error("expected arity refusal");
    expect(fiveEntries.code).toBe("gateway.model.arity");

    const bplr = bplrInputs(1);
    const zeroPairs = await gatewayPlanGateway({ ...bplr, fragments: [] });
    expect(zeroPairs.ok).toBe(false);
    if (zeroPairs.ok) throw new Error("expected arity refusal");
    expect(zeroPairs.code).toBe("gateway.model.arity");
  });
});
