/**
 * Annotated direct Gibson fragment: provenance from the science answer.
 *
 * The vector is a linear backbone `B + core + A`; the insert is supplied
 * already carrying both 20 bp homology arms, `A + insert-core + B`. The science
 * therefore keeps the insert's 12 bp core and trims both arms. The plan's direct
 * insert has no designed kept length (null), so only the published contribution
 * spans can place it; this test drives the shipped engine and the model seam.
 */
import type { Feature } from "@slapgene/core";
import { createSlapGeneScienceEngine, type GibsonAssemblyOutput } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import {
  gibsonContributionWindows,
  resolveGibsonContributions,
  type GibsonPartContribution,
} from "../../src/renderer/src/assembly-contribution";
import {
  gibsonProductSpans,
  type GibsonProductPartInput,
} from "../../src/renderer/src/assembly-wizard-model";
import {
  remapGibsonFeatures,
  type GibsonRotatedFeatureWindow,
  type GibsonSliceFeatureWindow,
} from "../../src/renderer/src/annotation-remap";

const ENGINE = createSlapGeneScienceEngine();

const A = "TTGGCCAATTGGCCGTAACC";
const B = "AACCGGTTAACCAAGGCCTT";
const VECTOR_CORE = "CCGCGGATCCGC";
const INSERT_CORE = "TTACGTACGTAA";
const VECTOR = `${B}${VECTOR_CORE}${A}`;
const INSERT = `${A}${INSERT_CORE}${B}`;
const PRODUCT = `${VECTOR}${INSERT_CORE}`;

function feature(id: string, name: string, start: number, end: number): Feature {
  return {
    id,
    name,
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

async function assemble(): Promise<GibsonAssemblyOutput> {
  const result = await ENGINE.run({
    schemaVersion: 1,
    requestId: "gibson2-science-contribution",
    operation: "gibson-assembly",
    capabilityVersion: "1.0",
    parameters: {
      fragments: [{ residues: VECTOR }, { residues: INSERT }],
      overlap: 20,
      circular: true,
    },
    inputs: [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "double",
        residues: VECTOR,
      },
    ],
  });
  if (result.status !== "ok") {
    throw new Error(`unexpected rejection: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as GibsonAssemblyOutput;
}

function contributionsOf(output: GibsonAssemblyOutput): readonly GibsonPartContribution[] {
  const product = output.products[0];
  if (product === undefined) {
    throw new Error("the science returned no product");
  }
  return product.contributions.map((entry) => ({
    part: entry.fragment,
    orientation: entry.orientation > 0 ? "+" : "-",
    sourceStart: entry.sourceStart,
    sourceEnd: entry.sourceEnd,
    productStart: entry.productStart,
    productEnd: entry.productEnd,
  }));
}

/** The plan's vector and a direct insert whose kept length the plan cannot state. */
const PARTS: readonly GibsonProductPartInput[] = [
  {
    name: "Vector",
    role: "vector",
    documentId: "doc-vector",
    sourceLength: VECTOR.length,
    keptLength: VECTOR.length,
  },
  {
    name: "Direct insert",
    role: "insert",
    documentId: "doc-insert",
    sourceLength: INSERT.length,
    keptLength: null,
  },
];

describe("annotated direct Gibson fragment provenance", () => {
  it("places the pre-overlapped insert from the science spans", async () => {
    const output = await assemble();
    const contributions = contributionsOf(output);

    const outcome = gibsonProductSpans({
      composition: [
        { name: "Vector", orientation: "+", part: 0 },
        { name: "Direct insert", orientation: "+", part: 1 },
      ],
      parts: PARTS,
      contributions,
      productLength: PRODUCT.length,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.sources).toEqual([
      {
        name: "Vector",
        role: "vector",
        documentId: "doc-vector",
        length: VECTOR.length,
        productSpan: { start: 0, end: 52 },
      },
      {
        name: "Direct insert",
        role: "insert",
        documentId: "doc-insert",
        length: INSERT.length,
        productSpan: { start: 52, end: 64 },
      },
    ]);
  });

  it("remaps the kept core and records the trimmed arms as excluded, not dropped", async () => {
    const output = await assemble();
    const contributions = contributionsOf(output);
    const resolved = resolveGibsonContributions({
      contributions,
      partCount: 2,
      productLength: PRODUCT.length,
    });
    if (!resolved.ok) throw new Error(resolved.message);
    const windows = gibsonContributionWindows({
      resolved,
      parts: [
        {
          part: 0,
          name: "Vector",
          origin: 0,
          length: VECTOR.length,
          sourceLength: VECTOR.length,
          orientation: "+",
        },
        {
          part: 1,
          name: "Direct insert",
          origin: 0,
          length: INSERT.length,
          sourceLength: INSERT.length,
          orientation: "+",
        },
      ],
      productLength: PRODUCT.length,
    });
    expect(windows.ok).toBe(true);
    if (!windows.ok) return;
    // Vector: whole; insert: only its core, both 20 bp arms trimmed.
    expect(windows.windows).toEqual([
      { part: 0, name: "Vector", sourceStart: 0, sourceLength: 52, productStart: 0 },
      { part: 1, name: "Direct insert", sourceStart: 20, sourceLength: 12, productStart: 52 },
    ]);

    const vectorWindow: GibsonRotatedFeatureWindow = {
      kind: "rotated",
      role: "vector",
      partName: "Vector",
      documentId: "doc-vector",
      features: [feature("vec-core", "VECTOR_CORE", 20, 32)],
      productStart: 0,
      windowLength: VECTOR.length,
      productLength: PRODUCT.length,
      sourceLength: VECTOR.length,
      rotation: 0,
      reversed: false,
    };
    const insertWindow: GibsonSliceFeatureWindow = {
      kind: "window",
      role: "insert",
      partName: "Direct insert",
      documentId: "doc-insert",
      // ARM_CORE sits in the trimmed left arm; INSERT_CORE is the kept 12 bp.
      features: [
        feature("arm-core", "ARM_CORE", 0, 20),
        feature("insert-core", "INSERT_CORE", 20, 32),
      ],
      productStart: 52,
      windowLength: 12,
      productLength: PRODUCT.length,
      sourceStart: 20,
      sourceEnd: 32,
      reversed: false,
    };

    const remap = remapGibsonFeatures([vectorWindow, insertWindow], PRODUCT.length, "circular");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    expect(remap.features.map((entry) => entry.name)).toEqual(["VECTOR_CORE", "INSERT_CORE"]);
    expect(remap.features[1]?.location).toEqual({
      kind: "single",
      segments: [{ start: 52, end: 64 }],
    });
    expect(remap.excluded).toEqual([
      {
        id: "arm-core",
        name: "ARM_CORE",
        role: "insert",
        partName: "Direct insert",
        reason: "outside-window",
      },
    ]);
  });

  it("maps a reverse-oriented direct row's kept window back to the forward source", () => {
    const resolved = resolveGibsonContributions({
      contributions: [
        {
          part: 0,
          orientation: "+",
          sourceStart: 0,
          sourceEnd: 50,
          productStart: 0,
          productEnd: 50,
        },
        {
          part: 1,
          orientation: "+",
          sourceStart: 20,
          sourceEnd: 40,
          productStart: 50,
          productEnd: 70,
        },
      ],
      partCount: 2,
      productLength: 70,
    });
    if (!resolved.ok) throw new Error(resolved.message);
    const windows = gibsonContributionWindows({
      resolved,
      parts: [
        { part: 0, name: "Vector", origin: 0, length: 50, sourceLength: 50, orientation: "+" },
        {
          part: 1,
          name: "Reverse insert",
          origin: 10,
          length: 100,
          sourceLength: 120,
          orientation: "-",
        },
      ],
      productLength: 70,
    });
    expect(windows.ok).toBe(true);
    if (!windows.ok) return;
    expect(windows.windows[1]).toEqual({
      part: 1,
      name: "Reverse insert",
      // The contribution is on the reverse-complemented part: oriented 20..40
      // is forward source 10 + 100 - 40 .. 10 + 100 - 20.
      sourceStart: 70,
      sourceLength: 20,
      productStart: 50,
    });
  });

  it("still refuses a direct insert when no span is published", () => {
    const outcome = gibsonProductSpans({
      composition: [
        { name: "Vector", orientation: "+" },
        { name: "Direct insert", orientation: "+" },
      ],
      parts: PARTS,
      productLength: PRODUCT.length,
    });
    expect(outcome).toMatchObject({
      ok: false,
      code: "assembly.gibson.provenance-unsupported",
    });
  });

  it("refuses a duplicate part span instead of guessing its placement", async () => {
    const contributions = contributionsOf(await assemble());
    const duplicate = [contributions[0]!, contributions[0]!];
    const resolved = resolveGibsonContributions({
      contributions: duplicate,
      partCount: 2,
      productLength: PRODUCT.length,
    });
    expect(resolved).toMatchObject({
      ok: false,
      code: "assembly.gibson.provenance-unsupported",
    });
    if (resolved.ok) return;
    expect(resolved.message).toContain("same planned part");
  });

  it("refuses spans that leave a gap in the product", async () => {
    const contributions = contributionsOf(await assemble());
    const gapped = [contributions[0]!, { ...contributions[1]!, productStart: 53, productEnd: 65 }];
    const resolved = resolveGibsonContributions({
      contributions: gapped,
      partCount: 2,
      productLength: PRODUCT.length,
    });
    expect(resolved).toMatchObject({
      ok: false,
      code: "assembly.gibson.provenance-unsupported",
    });
    if (resolved.ok) return;
    expect(resolved.message).toContain("gap");
  });
});
