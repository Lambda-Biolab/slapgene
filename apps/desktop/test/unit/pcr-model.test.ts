import { readFileSync } from "node:fs";
import path from "node:path";
import { moleculeDocumentFromDraft, type MoleculeDocument, type Primer } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { createPayloadFromProduct } from "../../src/shared/document-creation";
import {
  annotationStrandMismatch,
  defaultProductName,
  describeAnnealing,
  describePolymerase,
  describePrimerAnnotation,
  emptyPcrTemplate,
  pcrProvenanceRecord,
  pcrScienceEngine,
  pcrTemplateFromDocument,
  previewProduct,
  primerAnnotations,
  runAmplification,
  runInversePcr,
  runOverlapExtension,
  selectPrimerAnnotation,
  typedPrimer,
  type PcrFragmentRequest,
  type PcrMode,
  type PcrTemplate,
} from "../../src/renderer/src/pcr-model";

/**
 * The R5a corpus answers, copied from
 * `tests/rewrite/science/fixtures/pcr-*.json`. Asserting these literals proves
 * the view model returns the science output byte-for-byte instead of
 * assembling an amplicon from the document locally.
 */
const CORPUS_LINEAR_TEMPLATE = "AAAAGTAAAACGACGGCCAGTACGTACGTACGTACGTACGTCAGGAAACAGCTATGACTTTT";
const M13_FORWARD = "GTAAAACGACGGCCAGT";
const CORPUS_REVERSE = "GTCATAGCTGTTTCCTG";

const CORPUS_CIRCULAR_TEMPLATE = "CAGGAAACAGCTATGACGTAAAACGACGGCCAGTACGTACGTCCCC";
const CORPUS_CIRCULAR_PRODUCT = "GTAAAACGACGGCCAGTACGTACGTCCCCCAGGAAACAGCTATGAC";

const CORPUS_OVERLAP_FRAGMENTS = [
  {
    residues: "GGGGAACCGGTTACGTACCATTGCATGCGGATCCTAA",
    forwardPrimer: "AACCGGTTACGTACCA",
    reversePrimer: "TTAGGATCCGCATGCAA",
  },
  {
    residues: "TTGCATGCGGATCCTAACCGGAATTCCGGTTAAC",
    forwardPrimer: "TTGCATGCGGATCCTAA",
    reversePrimer: "GTTAACCGGAATTCCGG",
  },
] as const;
const CORPUS_OVERLAP_PRODUCT = "AACCGGTTACGTACCATTGCATGCGGATCCTAACCGGAATTCCGGTTAAC";

const CORPUS_INVERSE_TEMPLATE = "AACCGGTTACGTACCATTGCATGCGGATCCTAA";
const CORPUS_INVERSE_PRODUCT = "TTGCATGCGGATCCTAAAACCGGTTACGTACCA";

const PUC19_M13_PRODUCT =
  "GTAAAACGACGGCCAGTGAATTCGAGCTCGGTACCCGGGGATCCTCTAGAGTCGACCTGCAGGCATGCAAGCTTGGCGTAATCATGGTCATAGCTGTTTCCTG";
/** pUC19 M13 reverse primer sequence (the top-strand site is its reverse complement). */
const PUC19_M13_REVERSE = "CAGGAAACAGCTATGAC";

/** The committed pUC19 reference, read without modifying the fixture. */
function puc19Residues(): string {
  const file = readFileSync(path.resolve(__dirname, "../../../../tests/data/pUC19.gb"), "utf8");
  const origin = file.slice(file.indexOf("ORIGIN"));
  const residues: string[] = [];
  for (const line of origin.split("\n").slice(1)) {
    if (line.startsWith("//")) break;
    residues.push(line.replace(/[^A-Za-z]/gu, ""));
  }
  return residues.join("").toUpperCase();
}

function template(residues: string, topology: "linear" | "circular" = "linear"): PcrTemplate {
  return {
    documentId: "doc-template",
    name: "template",
    residues,
    molecule: "dna",
    topology,
    strandedness: "double",
  };
}

function request(
  residues: string,
  forwardPrimer: string,
  reversePrimer: string,
  topology: "linear" | "circular" = "linear",
): PcrFragmentRequest {
  return { template: template(residues, topology), forwardPrimer, reversePrimer };
}

function primer(
  id: string,
  name: string,
  sequence: string,
  metadata: Primer["metadata"] = {},
): Primer {
  return {
    id,
    name,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata,
  };
}

function documentWith(primers: readonly Primer[]): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-pcr",
    name: "PCR template",
    molecule: "dna",
    topology: "circular",
    residues: CORPUS_LINEAR_TEMPLATE,
    features: [],
    primers,
  });
}

describe("PCR primer sources", () => {
  it("maps a SnapGene binding site to strand, half-open span and 1-based display", () => {
    const document = documentWith([
      primer("p-fwd", "M13 forward", M13_FORWARD, {
        snapgene: { bindingSite: { location: "3-19", boundStrand: "0" } },
      }),
      primer("p-rev", "M13 reverse", PUC19_M13_REVERSE, {
        snapgene: { bindingSite: { location: "48-64", boundStrand: "1" } },
      }),
    ]);

    const annotations = primerAnnotations(document);
    const forward = annotations[0];
    expect(forward?.primerId).toBe("p-fwd");
    expect(forward?.strand).toBe("forward");
    expect(forward?.span).toEqual({ kind: "range", start: 3, end: 20 });
    expect(forward?.bindingStart).toBe(4);
    expect(forward?.bindingEnd).toBe(20);
    expect(describePrimerAnnotation(forward!)).toBe("M13 forward · forward strand · bases 4–20");

    const reverse = annotations[1];
    expect(reverse?.strand).toBe("reverse");
    expect(reverse?.span).toEqual({ kind: "range", start: 48, end: 65 });
    expect(reverse?.bindingStart).toBe(49);
    expect(reverse?.bindingEnd).toBe(65);
  });

  it("keeps a primer without a stored site and ignores a malformed one", () => {
    const document = documentWith([
      primer("p-none", "No site", "ACGTACGTACGTACGT"),
      primer("p-bad", "Bad site", "TTTTACGTACGTACGT", {
        snapgene: { bindingSite: { location: "10", boundStrand: "0" } },
      }),
      primer("p-strand", "Bad strand", "GGGGACGTACGTACGT", {
        snapgene: { bindingSite: { location: "1-4", boundStrand: "2" } },
      }),
    ]);
    const annotations = primerAnnotations(document);
    expect(annotations.map((entry) => entry.span)).toEqual([null, null, null]);
    expect(annotations.map((entry) => entry.strand)).toEqual([null, null, null]);
    expect(describePrimerAnnotation(annotations[0]!)).toBe("No site · no stored binding site");
  });

  it("copies the stored sequence when an annotation is chosen and flags a strand mismatch", () => {
    const annotation = {
      primerId: "p-rev",
      name: "M13 reverse",
      sequence: PUC19_M13_REVERSE,
      span: { kind: "range" as const, start: 48, end: 65 },
      strand: "reverse" as const,
      bindingStart: 49,
      bindingEnd: 65,
    };
    const choice = selectPrimerAnnotation(annotation);
    expect(choice).toEqual({ sequence: PUC19_M13_REVERSE, annotation });
    expect(typedPrimer("acgt").annotation).toBeNull();
    expect(annotationStrandMismatch(annotation, "reverse")).toBe(false);
    expect(annotationStrandMismatch(annotation, "forward")).toBe(true);
    expect(annotationStrandMismatch(null, "forward")).toBe(false);
  });

  it("reads the circular flag from the document topology", () => {
    const document = documentWith([]);
    expect(pcrTemplateFromDocument(document)).toEqual({
      documentId: "doc-pcr",
      name: "PCR template",
      residues: CORPUS_LINEAR_TEMPLATE,
      molecule: "dna",
      topology: "circular",
      strandedness: "double",
    });
    expect(emptyPcrTemplate().topology).toBe("linear");
    expect(emptyPcrTemplate().documentId).toBeNull();
  });
});

describe("PCR amplification", () => {
  it("returns the corpus product byte-for-byte on a linear template", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, M13_FORWARD, CORPUS_REVERSE),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.mode).toBe("amplify");
    expect(outcome.product).toBe("GTAAAACGACGGCCAGTACGTACGTACGTACGTACGTCAGGAAACAGCTATGAC");
    expect(outcome.length).toBe(54);
    expect(outcome.templateCount).toBe(1);
    expect(outcome.junctions).toBeNull();
  });

  it("amplifies across the origin of a circular template exactly once", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_CIRCULAR_TEMPLATE, M13_FORWARD, CORPUS_REVERSE, "circular"),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.product).toBe(CORPUS_CIRCULAR_PRODUCT);
    expect(outcome.length).toBe(46);
  });

  it("returns the pUC19 M13 product and length the operation publishes", async () => {
    const residues = puc19Residues();
    expect(residues.length).toBe(2686);
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(residues, M13_FORWARD, PUC19_M13_REVERSE, "circular"),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.product).toBe(PUC19_M13_PRODUCT);
    expect(outcome.length).toBe(103);
  });

  it("uses the document topology as the circular flag and never slices a linear template across an origin", async () => {
    const recorded: unknown[] = [];
    const engine = {
      id: "recording",
      version: "1",
      capabilities: () => [
        {
          operation: "pcr-amplification",
          version: "1.0",
          inputSchema: "x",
          outputSchema: "y",
          outputKind: "pcr-product",
          description: "d",
        },
      ],
      run: (scienceRequest: unknown) => {
        recorded.push(scienceRequest);
        return Promise.resolve({
          status: "ok",
          schemaVersion: 1,
          requestId: "pcr-amplification-view",
          outputs: [{ kind: "pcr-product", value: { product: "ACGT", length: 4 } }],
          diagnostics: [],
        });
      },
    } as unknown as Parameters<typeof runAmplification>[0];

    const outcome = await runAmplification(
      engine,
      request("ACGTACGT", M13_FORWARD, CORPUS_REVERSE, "circular"),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.product).toBe("ACGT");
    expect(outcome.length).toBe(4);
    expect(recorded).toHaveLength(1);
    const sent = recorded[0] as {
      operation: string;
      parameters: { circular: boolean; forwardPrimer: string };
      inputs: readonly { topology: string; residues: string }[];
    };
    expect(sent.operation).toBe("pcr-amplification");
    expect(sent.parameters.circular).toBe(true);
    expect(sent.parameters.forwardPrimer).toBe(M13_FORWARD);
    expect(sent.inputs[0]?.topology).toBe("circular");
    expect(sent.inputs[0]?.residues).toBe("ACGTACGT");
  });

  it("returns the operation's product verbatim instead of assembling one", async () => {
    const engine = {
      id: "sentinel",
      version: "1",
      capabilities: () => [
        {
          operation: "pcr-amplification",
          version: "1.0",
          inputSchema: "x",
          outputSchema: "y",
          outputKind: "pcr-product",
          description: "d",
        },
      ],
      run: () =>
        Promise.resolve({
          status: "ok",
          schemaVersion: 1,
          requestId: "pcr-amplification-view",
          outputs: [{ kind: "pcr-product", value: { product: "TTTT", length: 4 } }],
          diagnostics: [],
        }),
    } as unknown as Parameters<typeof runAmplification>[0];
    const outcome = await runAmplification(
      engine,
      request(CORPUS_LINEAR_TEMPLATE, M13_FORWARD, CORPUS_REVERSE),
    );
    expect(outcome).toEqual({
      ok: true,
      mode: "amplify",
      product: "TTTT",
      length: 4,
      templateCount: 1,
      junctions: null,
      annealing: null,
      polymerase: null,
    });
  });
});

describe("PCR refusals are the operation's named diagnostics", () => {
  it("refuses a primer with no exact binding site", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, "AAAAAAAAAAAAAAAAAAAA", CORPUS_REVERSE),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr.forward-primer-not-annealed");
    expect(outcome.message.length).toBeGreaterThan(0);
  });

  it("refuses a non-ACGT primer with the same named diagnostic", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, "GTAAAACGACGGCCAGN", CORPUS_REVERSE),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr.forward-primer-not-annealed");
  });

  it("refuses a primer that matches only in the wrong orientation", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, "ACTGGCCGTCGTTTTAC", CORPUS_REVERSE),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr.primer-orientation-mismatch");
  });

  it("refuses a primer that is too short for the legacy annealing minimum", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, "GTAAA", CORPUS_REVERSE),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr.primer-too-short");
  });

  it("surfaces the parameter contract when a primer is missing", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, "", CORPUS_REVERSE),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.invalid-parameters");
    expect(outcome.message).toContain("pcr-amplification");
  });

  it("refuses an ambiguous pair instead of picking one product", async () => {
    const duplicated = M13_FORWARD + "AAAA" + M13_FORWARD + "CCCC" + "CAGGAAACAGCTATGAC";
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(duplicated, M13_FORWARD, CORPUS_REVERSE),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr.ambiguous-product");
  });

  it("refuses a reverse primer that has no exact binding site", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, M13_FORWARD, "AAAAAAAAAAAAAAAAAAAA"),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr.reverse-primer-not-annealed");
  });
});

describe("Inverse PCR", () => {
  it("returns the corpus product across the circular origin", async () => {
    const outcome = await runInversePcr(
      pcrScienceEngine(),
      request(CORPUS_INVERSE_TEMPLATE, "TTGCATGCGGATCCTAA", "TGGTACGTAACCGGTT", "circular"),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.mode).toBe("inverse");
    expect(outcome.product).toBe(CORPUS_INVERSE_PRODUCT);
    expect(outcome.length).toBe(33);
  });

  it("refuses a linear template with the operation's name", async () => {
    const outcome = await runInversePcr(
      pcrScienceEngine(),
      request(CORPUS_INVERSE_TEMPLATE, "TTGCATGCGGATCCTAA", "TGGTACGTAACCGGTT", "linear"),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr.template-not-circular");
  });
});

describe("Overlap extension", () => {
  it("fuses two corpus fragments and reports the junction count", async () => {
    const outcome = await runOverlapExtension(
      pcrScienceEngine(),
      CORPUS_OVERLAP_FRAGMENTS.map((fragment) =>
        request(fragment.residues, fragment.forwardPrimer, fragment.reversePrimer),
      ),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.mode).toBe("overlap");
    expect(outcome.product).toBe(CORPUS_OVERLAP_PRODUCT);
    expect(outcome.length).toBe(50);
    expect(outcome.templateCount).toBe(2);
    expect(outcome.junctions).toBe(1);
  });

  it("surfaces the operation's diagnostic for an empty fragment definition", async () => {
    const outcome = await runOverlapExtension(pcrScienceEngine(), [
      {
        template: template(CORPUS_OVERLAP_FRAGMENTS[0].residues),
        forwardPrimer: "",
        reversePrimer: "",
      },
      request(
        CORPUS_OVERLAP_FRAGMENTS[1].residues,
        CORPUS_OVERLAP_FRAGMENTS[1].forwardPrimer,
        CORPUS_OVERLAP_FRAGMENTS[1].reversePrimer,
      ),
    ]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.invalid-parameters");
    expect(outcome.templateCount).toBe(2);
  });

  it("surfaces the operation's diagnostic for a fragment with no template", async () => {
    const outcome = await runOverlapExtension(pcrScienceEngine(), [
      request(
        CORPUS_OVERLAP_FRAGMENTS[0].residues,
        CORPUS_OVERLAP_FRAGMENTS[0].forwardPrimer,
        CORPUS_OVERLAP_FRAGMENTS[0].reversePrimer,
      ),
      {
        template: emptyPcrTemplate(),
        forwardPrimer: "AACCGGTTACGTACCA",
        reversePrimer: "TTAGGATCCGCATGCAA",
      },
    ]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr.forward-primer-not-annealed");
  });
});

describe("Product conversion and naming", () => {
  it("copies the operation's product and the chosen topology into the create payload", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, M13_FORWARD, CORPUS_REVERSE),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const payload = createPayloadFromProduct({
      product: outcome.product,
      name: defaultProductName("amplify", ["pUC19"], outcome.length),
      topology: "linear",
    });
    expect(payload).toEqual({
      name: "pUC19 PCR product 54 bp",
      molecule: "dna",
      topology: "linear",
      residues: outcome.product,
    });
  });

  it("names each mode with its template provenance", () => {
    const modes: ReadonlyArray<readonly [PcrMode, readonly string[], number, string]> = [
      ["amplify", ["pUC19"], 103, "pUC19 PCR product 103 bp"],
      ["inverse", ["pUC19"], 162, "pUC19 inverse PCR product 162 bp"],
      ["overlap", ["frag A", "frag B"], 50, "frag A + frag B overlap product 50 bp"],
    ];
    for (const [mode, names, length, expected] of modes) {
      expect(defaultProductName(mode, names, length)).toBe(expected);
    }
    expect(defaultProductName("amplify", [], 10)).toBe("PCR PCR product 10 bp");
  });

  it("bounds the preview without changing the product", () => {
    expect(previewProduct("ACGT")).toEqual({ text: "ACGT", truncated: false, total: 4 });
    const long = "ACGT".repeat(40);
    const preview = previewProduct(long);
    expect(preview.total).toBe(160);
    expect(preview.truncated).toBe(true);
    expect(preview.text).toBe(long.slice(0, 120));
    expect(preview.text.length).toBe(120);
  });

  it("keeps the pUC19 M13 literal stable for the E2E oracle", () => {
    expect(PUC19_M13_PRODUCT.length).toBe(103);
    expect(PUC19_M13_PRODUCT.startsWith(M13_FORWARD)).toBe(true);
    expect(PUC19_M13_PRODUCT.endsWith("GTCATAGCTGTTTCCTG")).toBe(true);
  });
});

describe("PCR depth: tails, polymerase ends and provenance", () => {
  const FIVE_PRIME_TAIL = "GCGCGAATTC";

  it("carries the science's tailed product and annealing report through", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(puc19Residues(), FIVE_PRIME_TAIL + M13_FORWARD, PUC19_M13_REVERSE, "circular"),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.length).toBe(113);
    expect(outcome.product.startsWith(FIVE_PRIME_TAIL)).toBe(true);
    expect(outcome.polymerase).toBeNull();
    expect(outcome.annealing?.forward.tailLength).toBe(FIVE_PRIME_TAIL.length);
    const forward = outcome.annealing?.forward;
    if (forward === undefined) return;
    expect(describeAnnealing("Forward", forward)).toContain("17 of 27 bases anneal at bases");
    expect(describeAnnealing("Forward", forward)).toContain("10-base 5′ tail is kept");
  });

  it("describes a circular footprint that crosses the origin without an out-of-range end", () => {
    const description = describeAnnealing("Reverse", {
      primerLength: 28,
      annealedLength: 20,
      tailLength: 8,
      bindingStart: 2670,
      bindingEnd: 4,
    });
    expect(description).toContain("bases 2671 to the origin and 1–4 (crosses the origin)");
    expect(description).not.toContain("2690");
    expect(description).toContain("8-base 5′ tail is kept");
  });

  it("sends the polymerase id unchanged and reports its end change", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, M13_FORWARD, CORPUS_REVERSE),
      "taq",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.polymerase).toMatchObject({ id: "taq", name: "Taq" });
    const polymerase = outcome.polymerase;
    if (polymerase === null) return;
    expect(describePolymerase(polymerase)).toBe(
      "Taq polymerase adds a non-templated 3' overhang A to both product ends.",
    );
  });

  it("shows the operation's named refusal for an unsupported polymerase", async () => {
    const outcome = await runAmplification(
      pcrScienceEngine(),
      request(CORPUS_LINEAR_TEMPLATE, M13_FORWARD, CORPUS_REVERSE),
      "not-a-polymerase",
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr.unsupported-polymerase");
    expect(outcome.message).toContain("not-a-polymerase");
  });

  it("describes a proofreading polymerase's blunt ends", () => {
    expect(
      describePolymerase({
        id: "pfu",
        name: "Pfu",
        left: { kind: "blunt", sequence: "" },
        right: { kind: "blunt", sequence: "" },
      }),
    ).toBe("Pfu polymerase leaves both product ends blunt.");
  });

  it("builds a provenance record that asks for one History node naming every input", () => {
    const annealing = {
      forward: {
        primerLength: 27,
        annealedLength: 17,
        tailLength: 10,
        bindingStart: 378,
        bindingEnd: 395,
      },
      reverse: {
        primerLength: 17,
        annealedLength: 17,
        tailLength: 0,
        bindingStart: 464,
        bindingEnd: 481,
      },
    };
    const record = pcrProvenanceRecord({
      mode: "amplify",
      parts: [
        {
          templateName: "SYNPUC19CV",
          forwardPrimer: FIVE_PRIME_TAIL + M13_FORWARD,
          reversePrimer: PUC19_M13_REVERSE,
        },
      ],
      polymeraseName: "Taq",
      length: 113,
      annealing,
    });
    expect(record.source).toContain("SYNPUC19CV");
    expect(record.source).toContain(FIVE_PRIME_TAIL + M13_FORWARD);
    expect(record.source).toContain(PUC19_M13_REVERSE);
    expect(record.source).toMatch(/polymerase/iu);
    expect(record.source).toContain("113 bp");
    const history = record.detail["history"];
    expect(history).toMatchObject({ label: record.source });
    expect(history).toMatchObject({
      parameters: {
        operation: "pcr-amplification",
        templates: ["SYNPUC19CV"],
        polymerase: "Taq",
        length: 113,
        annealing,
      },
    });
  });

  it("names the fragments and drops the polymerase for an overlap product", () => {
    const record = pcrProvenanceRecord({
      mode: "overlap",
      parts: [
        { templateName: "A", forwardPrimer: "AAAA", reversePrimer: "TTTT" },
        { templateName: "B", forwardPrimer: "CCCC", reversePrimer: "GGGG" },
      ],
      polymeraseName: null,
      length: 50,
      annealing: null,
    });
    expect(record.source).toContain("A + B");
    expect(record.source).not.toMatch(/polymerase/iu);
    expect(record.detail["history"]).toMatchObject({
      parameters: { operation: "pcr-overlap-extension", polymerase: null },
    });
  });
});
