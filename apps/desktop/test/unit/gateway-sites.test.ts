import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  captureGatewaySource,
  declareGatewaySites,
  extractGatewaySites,
  validateGatewaySiteRecord,
} from "../../src/renderer/src/gateway-sites";
import {
  DEST_PREFIX,
  DONOR_PREFIX,
  DONOR_STUFFER,
  DONOR_SUFFIX,
  INSERT_BODIES,
  INSERT_PREFIX,
  INSERT_SUFFIX,
  circularFragment,
  destinationFragment,
  donorFragment,
  fixtureDeclaration,
  fixtureSiteLabel,
  insertFragment,
  linearFragment,
} from "../fixtures/gateway/chemistry";
import {
  fragmentDocument,
  primerWith,
  regionFeature,
  requireSelection,
  selectionFromDocument,
} from "../fixtures/gateway/sources";

const KINDS = ["attB", "attP", "attL", "attR"] as const;
const VARIANTS = [1, 2, 3, 4, 5] as const;
const SECOND_VARIANTS = { 1: 2, 2: 3, 3: 4, 4: 5, 5: 4 } as const;

function rawDocument(args: {
  readonly documentId?: string;
  readonly name?: string;
  readonly topology?: "linear" | "circular";
  readonly residues: string;
  readonly features?: readonly Feature[];
  readonly molecule?: "dna" | "rna";
}): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: args.documentId ?? "doc-raw",
    name: args.name ?? "Raw source",
    molecule: args.molecule ?? "dna",
    topology: args.topology ?? "linear",
    residues: args.residues,
    features: args.features ?? [],
  });
}

function extractionRefusal(document: MoleculeDocument): {
  readonly code: string;
  readonly message: string;
} {
  const captured = captureGatewaySource(document);
  expect(captured.ok).toBe(true);
  if (!captured.ok) throw new Error("capture failed");
  const extracted = extractGatewaySites(captured.snapshot);
  expect(extracted.ok).toBe(false);
  if (extracted.ok) throw new Error("expected extraction refusal");
  return { code: extracted.code, message: extracted.message };
}

function extractedDeclaration(
  kind: (typeof KINDS)[number],
  variant: (typeof VARIANTS)[number],
  strand: 1 | -1,
) {
  const label = `${kind}${String(variant)}${strand === -1 ? "r" : ""}`;
  const secondVariant = SECOND_VARIANTS[variant];
  const fragment = linearFragment([
    "AAAA",
    { kind, variant, strand },
    "CCCC",
    { kind, variant: secondVariant, strand },
    "GGGG",
  ]);
  const document = fragmentDocument({
    documentId: `doc-${label}`,
    name: `Parsed ${label}`,
    fragment,
  });
  const captured = captureGatewaySource(document);
  expect(captured.ok).toBe(true);
  if (!captured.ok) throw new Error("capture failed");
  const extracted = extractGatewaySites(captured.snapshot);
  expect(extracted.ok).toBe(true);
  if (!extracted.ok) throw new Error(`${extracted.code}: ${extracted.message}`);
  return extracted.declaration;
}

describe("Gateway att-site labels", () => {
  it("parses every documented kind, variant and reverse suffix", () => {
    for (const kind of KINDS) {
      for (const variant of VARIANTS) {
        for (const strand of [1, -1] as const) {
          const label = `${kind}${String(variant)}${strand === -1 ? "r" : ""}`;
          const secondVariant = SECOND_VARIANTS[variant];
          const secondLabel = `${kind}${String(secondVariant)}${strand === -1 ? "r" : ""}`;
          const declaration = extractedDeclaration(kind, variant, strand);
          expect(declaration.labels).toEqual([label, secondLabel]);
          expect(declaration.sites.map((site) => [site.kind, site.variant, site.strand])).toEqual([
            [kind, variant, strand],
            [kind, secondVariant, strand],
          ]);
        }
      }
    }
  });

  it("ignores non-att feature names and refuses malformed att-like labels", () => {
    const ordinary = extractionRefusal(
      rawDocument({
        residues: "ACGT",
        features: [regionFeature("ordinary", "GFP CDS", 0, 2)],
      }),
    );
    expect(ordinary.code).toBe("gateway.sites.missing");

    const badVariant = extractionRefusal(
      rawDocument({
        residues: "ACGT",
        features: [regionFeature("bad-variant", "attB6", 0, 2)],
      }),
    );
    expect(badVariant.code).toBe("gateway.sites.invalid-variant");

    const badKind = extractionRefusal(
      rawDocument({
        residues: "ACGT",
        features: [regionFeature("bad-kind", "attX1", 0, 2)],
      }),
    );
    expect(badKind.code).toBe("gateway.sites.invalid-label");

    const extraSuffix = extractionRefusal(
      rawDocument({
        residues: "ACGT",
        features: [regionFeature("extra-suffix", "attB1rr", 0, 2)],
      }),
    );
    expect(extraSuffix.code).toBe("gateway.sites.invalid-label");
  });
});

describe("Gateway source capture", () => {
  it("captures identity, revision, topology, annotations and primers without mutating source", () => {
    const fragment = destinationFragment();
    const primer = primerWith("p1", "DestF", DEST_PREFIX);
    const document = fragmentDocument({
      documentId: "doc-dest",
      name: "Destination",
      fragment,
      features: [regionFeature("f1", "marker", 100, 130)],
      primers: [primer],
    });
    const before = JSON.stringify(document);
    const captured = captureGatewaySource(document);
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw new Error("expected capture success");
    expect(captured.snapshot).toEqual({
      documentId: "doc-dest",
      name: "Destination",
      revision: document.revision,
      topology: "circular",
      residues: fragment.residues,
      length: fragment.residues.length,
      features: document.features,
      primers: document.primers,
      range: null,
    });
    expect(JSON.stringify(document)).toBe(before);
  });

  it("captures a linear source range with shifted clipped annotations", () => {
    const fragment = insertFragment(1, 1, INSERT_BODIES[0], 2, -1);
    const document = fragmentDocument({
      documentId: "doc-insert",
      name: "Insert",
      fragment,
      features: [
        regionFeature("body", "Body", INSERT_PREFIX.length + 25, INSERT_PREFIX.length + 30),
      ],
    });
    const before = JSON.stringify(document);
    const range = { start: 2, end: fragment.residues.length - 2 };
    const captured = captureGatewaySource(document, range);
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw new Error("expected range capture");
    expect(captured.snapshot.topology).toBe("linear");
    expect(captured.snapshot.range).toEqual(range);
    expect(captured.snapshot.residues).toBe(fragment.residues.slice(range.start, range.end));
    const siteFeatures = captured.snapshot.features.filter((feature) =>
      feature.name.startsWith("att"),
    );
    expect(siteFeatures).toHaveLength(2);
    expect(siteFeatures[0]?.location.segments[0]?.start).toBe(
      (fragment.sites[0]?.start ?? 0) - range.start,
    );
    expect(JSON.stringify(document)).toBe(before);
  });

  it("accepts a whole circular range but refuses a proper circular range", () => {
    const document = fragmentDocument({
      documentId: "doc-dest",
      name: "Destination",
      fragment: destinationFragment(),
    });
    const whole = captureGatewaySource(document, {
      start: 0,
      end: document.residues.length,
    });
    expect(whole.ok).toBe(true);
    if (!whole.ok) throw new Error("expected whole circular capture");
    expect(whole.snapshot.topology).toBe("circular");
    expect(whole.snapshot.range).toBeNull();

    const partial = captureGatewaySource(document, { start: 0, end: 20 });
    expect(partial.ok).toBe(false);
    if (partial.ok) throw new Error("expected proper circular range refusal");
    expect(partial.code).toBe("gateway.sites.range-topology");
  });

  it("refuses non-DNA sources and out-of-range captures by name", () => {
    const rna = rawDocument({
      documentId: "doc-rna",
      name: "RNA",
      molecule: "rna",
      residues: "ACGU",
    });
    const rnaCapture = captureGatewaySource(rna);
    expect(rnaCapture.ok).toBe(false);
    if (rnaCapture.ok) throw new Error("expected RNA refusal");
    expect(rnaCapture.code).toBe("gateway.sites.unsupported-molecule");

    const linear = rawDocument({ residues: "ACGTACGT" });
    const badRange = captureGatewaySource(linear, { start: 2, end: 12 });
    expect(badRange.ok).toBe(false);
    if (badRange.ok) throw new Error("expected range refusal");
    expect(badRange.code).toBe("gateway.sites.out-of-range");
  });
});

describe("Gateway site extraction from source annotations", () => {
  it("extracts both strands and r labels with the science helper geometry", () => {
    const fragment = circularFragment([
      DONOR_PREFIX,
      { kind: "attP", variant: 1, strand: 1 },
      DONOR_STUFFER,
      { kind: "attP", variant: 3, strand: -1 },
      DONOR_SUFFIX,
    ]);
    const document = fragmentDocument({
      documentId: "doc-donor",
      name: "Donor",
      fragment,
    });
    const before = JSON.stringify(document);
    const captured = captureGatewaySource(document);
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw new Error("expected capture");
    const extracted = extractGatewaySites(captured.snapshot);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) throw new Error("expected extraction");
    expect(extracted.declaration.labels).toEqual(["attP1", "attP3r"]);
    expect(extracted.declaration.sites).toEqual(fragment.sites);
    expect(extracted.declaration).toMatchObject({
      documentId: "doc-donor",
      documentName: "Donor",
      revision: document.revision,
      topology: "circular",
      range: null,
    });
    expect(extracted.features.map((feature) => feature.id)).toEqual([
      "doc-donor-site-1",
      "doc-donor-site-2",
    ]);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("extracts reverse-labelled attB sites on the negative strand", () => {
    const fragment = linearFragment([
      INSERT_PREFIX,
      { kind: "attB", variant: 5, strand: -1 },
      INSERT_BODIES[1],
      { kind: "attB", variant: 2, strand: 1 },
      INSERT_SUFFIX,
    ]);
    const document = fragmentDocument({
      documentId: "doc-b5r",
      name: "B5r insert",
      fragment,
    });
    const selection = requireSelection(document);
    expect(selection.declaration.labels).toEqual(["attB5r", "attB2"]);
    expect(selection.declaration.sites).toEqual(fragment.sites);
  });

  it("refuses an r suffix that disagrees with the feature strand", () => {
    const fragment = linearFragment([
      INSERT_PREFIX,
      { kind: "attB", variant: 1, strand: 1 },
      INSERT_BODIES[0],
      { kind: "attB", variant: 2, strand: -1 },
      INSERT_SUFFIX,
    ]);
    const base = fragmentDocument({ documentId: "doc-b", name: "B", fragment });
    const features = base.features.map((feature) =>
      feature.name === "attB1" ? { ...feature, strand: "reverse" as const } : feature,
    );
    const wrongForward = rawDocument({
      documentId: "doc-b",
      name: "B",
      residues: fragment.residues,
      features,
    });
    expect(extractionRefusal(wrongForward)).toMatchObject({
      code: "gateway.sites.strand-mismatch",
    });

    const reverseFeatures = base.features.map((feature) =>
      feature.name === "attB2r" ? { ...feature, strand: "forward" as const } : feature,
    );
    const wrongReverse = rawDocument({
      documentId: "doc-b",
      name: "B",
      residues: fragment.residues,
      features: reverseFeatures,
    });
    expect(extractionRefusal(wrongReverse)).toMatchObject({
      code: "gateway.sites.strand-mismatch",
    });
  });

  it("refuses missing, duplicate, ambiguous, mismatched and malformed site features", () => {
    const fragment = insertFragment(1, 1, INSERT_BODIES[0], 2, -1);
    const base = fragmentDocument({ documentId: "doc-b", name: "B", fragment });

    const missing = rawDocument({
      documentId: "doc-b",
      name: "B",
      residues: fragment.residues,
      features: base.features.slice(0, 1),
    });
    expect(extractionRefusal(missing)).toMatchObject({ code: "gateway.sites.missing" });

    const duplicateFragment = linearFragment([
      INSERT_PREFIX,
      { kind: "attB", variant: 1, strand: 1 },
      INSERT_BODIES[0],
      { kind: "attB", variant: 1, strand: 1 },
      INSERT_SUFFIX,
    ]);
    const duplicateDoc = fragmentDocument({
      documentId: "doc-dup",
      name: "Dup",
      fragment: duplicateFragment,
    });
    expect(extractionRefusal(duplicateDoc)).toMatchObject({ code: "gateway.sites.duplicate" });

    const ambiguousFragment = linearFragment([
      INSERT_PREFIX,
      { kind: "attB", variant: 1, strand: 1 },
      INSERT_BODIES[0],
      { kind: "attB", variant: 2, strand: -1 },
      INSERT_BODIES[1],
      { kind: "attB", variant: 3, strand: 1 },
      INSERT_SUFFIX,
    ]);
    const ambiguousDoc = fragmentDocument({
      documentId: "doc-amb",
      name: "Amb",
      fragment: ambiguousFragment,
    });
    expect(extractionRefusal(ambiguousDoc)).toMatchObject({ code: "gateway.sites.ambiguous" });

    const firstSiteStart = base.features[0]?.location.segments[0]?.start ?? 0;
    const mutatedResidues = `${fragment.residues.slice(0, firstSiteStart)}C${fragment.residues.slice(
      firstSiteStart + 1,
    )}`;
    const mismatch = rawDocument({
      documentId: "doc-b",
      name: "B",
      residues: mutatedResidues,
      features: base.features,
    });
    expect(extractionRefusal(mismatch)).toMatchObject({
      code: "gateway.sites.sequence-mismatch",
    });

    const malformedFeatures = [
      ...base.features,
      regionFeature("bad", "attB6", INSERT_PREFIX.length, INSERT_PREFIX.length + 10),
    ];
    const malformed = rawDocument({
      documentId: "doc-b",
      name: "B",
      residues: fragment.residues,
      features: malformedFeatures,
    });
    expect(extractionRefusal(malformed)).toMatchObject({
      code: "gateway.sites.invalid-variant",
    });
  });

  it("refuses wrong spans, malformed feature shapes and out-of-range features", () => {
    const fragment = insertFragment(1, 1, INSERT_BODIES[0], 2, -1);
    const base = fragmentDocument({ documentId: "doc-b", name: "B", fragment });

    const shortFeatures = base.features.map((feature, index) =>
      index === 0
        ? {
            ...feature,
            location: {
              kind: "single" as const,
              segments: [
                {
                  start: feature.location.segments[0]?.start ?? 0,
                  end: (feature.location.segments[0]?.end ?? 1) - 1,
                },
              ],
            },
          }
        : feature,
    );
    const shortDoc = rawDocument({
      documentId: "doc-b",
      name: "B",
      residues: fragment.residues,
      features: shortFeatures,
    });
    expect(extractionRefusal(shortDoc)).toMatchObject({ code: "gateway.sites.span-length" });

    const joinedFeatures = base.features.map((feature, index) =>
      index === 0
        ? {
            ...feature,
            location: {
              kind: "joined" as const,
              segments: [
                { start: 0, end: 12 },
                { start: 13, end: 25 },
              ],
            },
          }
        : feature,
    );
    const joinedDoc = rawDocument({
      documentId: "doc-b",
      name: "B",
      residues: fragment.residues,
      features: joinedFeatures,
    });
    expect(extractionRefusal(joinedDoc)).toMatchObject({ code: "gateway.sites.feature-shape" });

    const outFeatures = base.features.map((feature, index) =>
      index === 0
        ? {
            ...feature,
            location: {
              kind: "single" as const,
              segments: [
                { start: fragment.residues.length - 5, end: fragment.residues.length + 20 },
              ],
            },
          }
        : feature,
    );
    const outDoc = rawDocument({
      documentId: "doc-b",
      name: "B",
      residues: fragment.residues,
      features: outFeatures,
    });
    expect(extractionRefusal(outDoc)).toMatchObject({ code: "gateway.sites.out-of-range" });
  });
});

describe("Explicit session-local site declarations", () => {
  it("declares the same geometry as the independent fixture and validates to the fragment", () => {
    const fragment = insertFragment(1, 1, INSERT_BODIES[2], 2, -1);
    const document = rawDocument({
      documentId: "doc-explicit",
      name: "Explicit insert",
      residues: fragment.residues,
      features: [regionFeature("body", "Body", 40, 50)],
    });
    const captured = captureGatewaySource(document);
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw new Error("expected capture");
    const inputs = fragment.sites.map((site) => ({
      kind: site.kind,
      variant: site.variant,
      strand: site.strand,
      start: site.start,
      end: site.end,
    }));
    const declared = declareGatewaySites(captured.snapshot, inputs);
    expect(declared.ok).toBe(true);
    if (!declared.ok) throw new Error("expected declaration success");
    const first = fragment.sites[0];
    const second = fragment.sites[1];
    if (first === undefined || second === undefined) throw new Error("fixture site missing");
    expect(declared.declaration.sites).toEqual(fragment.sites);
    expect(declared.declaration.labels).toEqual([
      fixtureSiteLabel(first),
      fixtureSiteLabel(second),
    ]);
    expect(declared.declaration).toMatchObject({
      documentId: "doc-explicit",
      revision: document.revision,
      topology: "linear",
      range: null,
    });
    const validated = validateGatewaySiteRecord(captured.snapshot, declared.declaration);
    expect(validated).toEqual({ ok: true, fragment });
  });

  it("declares explicit sites on a circular source without rotating it", () => {
    const fragment = donorFragment(1, 1, 2, -1);
    const document = rawDocument({
      documentId: "doc-explicit-circular",
      name: "Explicit donor",
      topology: "circular",
      residues: fragment.residues,
    });
    const captured = captureGatewaySource(document);
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw new Error("expected capture");
    const declared = declareGatewaySites(
      captured.snapshot,
      fragment.sites.map((site) => ({
        kind: site.kind,
        variant: site.variant,
        strand: site.strand,
        start: site.start,
      })),
    );
    expect(declared.ok).toBe(true);
    if (!declared.ok) throw new Error("expected declaration");
    const validated = validateGatewaySiteRecord(captured.snapshot, declared.declaration);
    expect(validated).toEqual({ ok: true, fragment });
  });

  it("refuses missing, extra, duplicate, ambiguous, ordered, overlapping and invalid input by name", () => {
    const fragment = insertFragment(1, 1, INSERT_BODIES[0], 2, -1);
    const document = rawDocument({
      documentId: "doc-explicit",
      name: "Explicit insert",
      residues: fragment.residues,
    });
    const captured = captureGatewaySource(document);
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw new Error("expected capture");
    const site = fragment.sites[0];
    const second = fragment.sites[1];
    if (site === undefined || second === undefined) throw new Error("fixture sites missing");
    const inputOf = (declaration: typeof site, delta = 0) => ({
      kind: declaration.kind,
      variant: declaration.variant,
      strand: declaration.strand,
      start: declaration.start + delta,
      end: declaration.end + delta,
    });

    const tooFew = declareGatewaySites(captured.snapshot, [inputOf(site)]);
    expect(tooFew).toMatchObject({ ok: false, code: "gateway.sites.missing" });

    const tooMany = declareGatewaySites(captured.snapshot, [
      inputOf(site),
      inputOf(second),
      inputOf(second),
    ]);
    expect(tooMany).toMatchObject({ ok: false, code: "gateway.sites.ambiguous" });

    const duplicate = declareGatewaySites(captured.snapshot, [inputOf(site), inputOf(site)]);
    expect(duplicate).toMatchObject({ ok: false, code: "gateway.sites.duplicate" });

    const reversed = declareGatewaySites(captured.snapshot, [inputOf(second), inputOf(site)]);
    expect(reversed).toMatchObject({ ok: false, code: "gateway.sites.order" });

    const longResidues = "A".repeat(400);
    const longDoc = rawDocument({
      documentId: "doc-long",
      name: "Long",
      residues: longResidues,
    });
    const longCapture = captureGatewaySource(longDoc);
    expect(longCapture.ok).toBe(true);
    if (!longCapture.ok) throw new Error("expected capture");
    const firstDecl = fixtureDeclaration("attB", 1, 1, 0);
    const sameVariant = fixtureDeclaration("attP", 1, 1, 60);
    const ambiguous = declareGatewaySites(longCapture.snapshot, [
      {
        kind: firstDecl.kind,
        variant: firstDecl.variant,
        strand: firstDecl.strand,
        start: firstDecl.start,
        end: firstDecl.end,
      },
      {
        kind: sameVariant.kind,
        variant: sameVariant.variant,
        strand: sameVariant.strand,
        start: sameVariant.start,
        end: sameVariant.end,
      },
    ]);
    expect(ambiguous).toMatchObject({ ok: false, code: "gateway.sites.ambiguous" });

    const overlapSecond = fixtureDeclaration("attB", 2, 1, 20);
    const overlapping = declareGatewaySites(longCapture.snapshot, [
      {
        kind: firstDecl.kind,
        variant: firstDecl.variant,
        strand: firstDecl.strand,
        start: firstDecl.start,
        end: firstDecl.end,
      },
      {
        kind: overlapSecond.kind,
        variant: overlapSecond.variant,
        strand: overlapSecond.strand,
        start: overlapSecond.start,
        end: overlapSecond.end,
      },
    ]);
    expect(overlapping).toMatchObject({ ok: false, code: "gateway.sites.overlapping" });

    const outOfRange = declareGatewaySites(captured.snapshot, [
      { ...inputOf(site), start: fragment.residues.length - 5, end: fragment.residues.length + 20 },
      inputOf(second),
    ]);
    expect(outOfRange).toMatchObject({ ok: false, code: "gateway.sites.out-of-range" });

    const wrongEnd = declareGatewaySites(captured.snapshot, [
      { ...inputOf(site), end: (site.end ?? 0) - 1 },
      inputOf(second),
    ]);
    expect(wrongEnd).toMatchObject({ ok: false, code: "gateway.sites.span-length" });

    const wrongSequence = declareGatewaySites(longCapture.snapshot, [
      {
        kind: firstDecl.kind,
        variant: firstDecl.variant,
        strand: firstDecl.strand,
        start: firstDecl.start,
        end: firstDecl.end,
      },
      {
        kind: overlapSecond.kind,
        variant: overlapSecond.variant,
        strand: overlapSecond.strand,
        start: 100,
        end: 100 + (overlapSecond.end - overlapSecond.start),
      },
    ]);
    expect(wrongSequence).toMatchObject({ ok: false, code: "gateway.sites.sequence-mismatch" });

    const badStrand = declareGatewaySites(captured.snapshot, [
      { ...inputOf(site), strand: 0 as never },
      inputOf(second),
    ]);
    expect(badStrand).toMatchObject({ ok: false, code: "gateway.sites.invalid-strand" });
  });
});

describe("Declaration staleness and source immutability", () => {
  function prepared() {
    const fragment = insertFragment(1, 1, INSERT_BODIES[3], 2, -1);
    const document = fragmentDocument({
      documentId: "doc-stale",
      name: "Stale source",
      fragment,
    });
    const captured = captureGatewaySource(document);
    if (!captured.ok) throw new Error("capture failed");
    const extracted = extractGatewaySites(captured.snapshot);
    if (!extracted.ok) throw new Error("extraction failed");
    return { document, snapshot: captured.snapshot, declaration: extracted.declaration };
  }

  it("refuses stale revision, topology, source and range metadata by name", () => {
    const { snapshot, declaration } = prepared();
    expect(validateGatewaySiteRecord(snapshot, declaration).ok).toBe(true);

    const staleRevision = validateGatewaySiteRecord(
      { ...snapshot, revision: snapshot.revision + 1 },
      declaration,
    );
    expect(staleRevision).toMatchObject({ ok: false, code: "gateway.sites.stale-revision" });

    const topology = validateGatewaySiteRecord({ ...snapshot, topology: "circular" }, declaration);
    expect(topology).toMatchObject({ ok: false, code: "gateway.sites.topology-changed" });

    const source = validateGatewaySiteRecord({ ...snapshot, documentId: "doc-other" }, declaration);
    expect(source).toMatchObject({ ok: false, code: "gateway.sites.source-mismatch" });

    const range = validateGatewaySiteRecord(
      { ...snapshot, range: { start: 0, end: snapshot.length } },
      declaration,
    );
    expect(range).toMatchObject({ ok: false, code: "gateway.sites.range-changed" });

    const siteStart = declaration.sites[0]?.start ?? 0;
    const changedResidues = validateGatewaySiteRecord(
      {
        ...snapshot,
        residues: `${snapshot.residues.slice(0, siteStart)}C${snapshot.residues.slice(siteStart + 1)}`,
      },
      declaration,
    );
    expect(changedResidues).toMatchObject({
      ok: false,
      code: "gateway.sites.sequence-mismatch",
    });
  });

  it("leaves the source document unchanged after selection and validation", () => {
    const { document } = prepared();
    const before = JSON.stringify(document);
    const selection = selectionFromDocument(document);
    expect(selection.ok).toBe(true);
    expect(JSON.stringify(document)).toBe(before);
  });
});
