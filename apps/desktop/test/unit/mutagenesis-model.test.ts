import { readFileSync } from "node:fs";
import path from "node:path";
import {
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  type MoleculeDocument,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { createdDocumentHistory } from "../../src/main/created-history";
import {
  MUTAGENESIS_BASE_PRESETS,
  defaultMutagenesisName,
  evaluateMutagenesis,
  initialMutagenesisRow,
  isDegenerateCodon,
  kitLabel,
  mutagenesisPayload,
  mutagenesisScienceEngine,
  mutagenesisTemplate,
  mutationRows,
  normalizeBases,
  preferredCodon,
  previewResidues,
  rowBasesProblem,
  sourceCodon,
  type MutagenesisRow,
} from "../../src/renderer/src/mutagenesis-model";

/** The 170 bp pUC19 window the science corpus designs against. */
const TEMPLATE =
  "TACGCCAGCTGGCGAAAGGGGGATGTGCTGCAAGGCGATTAAGTTGGGTAACGCCAGGGTTTTCCCAGTCACGACGTTGTAAAACGACGG" +
  "CCAGTGAATTCGAGCTCGGTACCCGGGGATCCTCTAGAGTCGACCTGCAGGCATGCAAGCTTGGCGTAATCATGGTCATA";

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

function documentWith(
  residues: string,
  topology: "linear" | "circular" = "linear",
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-mutagenesis",
    name: "pUC19 window",
    molecule: "dna",
    topology,
    residues,
    features: [],
    primers: [],
  });
}

function row(id: string, position: number, bases: string): MutagenesisRow {
  return { id, position, bases };
}

describe("mutagenesis template and rows", () => {
  it("reads the active document and starts with the legacy opening row", () => {
    const document = documentWith(TEMPLATE, "circular");
    expect(mutagenesisTemplate(document)).toEqual({
      kind: "sequence",
      molecule: "dna",
      topology: "circular",
      strandedness: "double",
      residues: TEMPLATE,
    });
    expect(initialMutagenesisRow(TEMPLATE)).toEqual({ id: "row-1", position: 10, bases: "NNK" });
    expect(initialMutagenesisRow("ACGT").position).toBe(1);
    expect(initialMutagenesisRow("AC").position).toBe(0);
  });

  it("drops blank rows the way the legacy dialog's mutations() does", () => {
    expect(mutationRows([row("a", 10, "GCT"), row("b", 20, ""), row("c", 30, "NNK")])).toHaveLength(
      2,
    );
    expect(mutationRows([row("a", 10, "")])).toHaveLength(0);
  });

  it("normalizes typed bases and rejects non-IUPAC characters by name", () => {
    expect(normalizeBases(" gct ")).toBe("GCT");
    expect(rowBasesProblem("NNK")).toBeNull();
    expect(rowBasesProblem("")).toBeNull();
    expect(rowBasesProblem("GCZ")).toContain("not IUPAC DNA");
    expect(isDegenerateCodon("NNK")).toBe(true);
    expect(isDegenerateCodon("GCT")).toBe(false);
    expect(isDegenerateCodon("")).toBe(false);
  });

  it("takes the source codon from the template, and refuses to invent one", () => {
    expect(sourceCodon(TEMPLATE, 60)).toBe(TEMPLATE.slice(60, 63));
    expect(sourceCodon(TEMPLATE, TEMPLATE.length - 2)).toBe("---");
    expect(sourceCodon(TEMPLATE, -1)).toBe("---");
  });

  it("offers the legacy preset codons", () => {
    expect(MUTAGENESIS_BASE_PRESETS).toEqual([
      "NNK",
      "NNN",
      "NDT",
      "NNS",
      "VNS",
      "NNB",
      "ACG",
      "TGG",
      "ATG",
    ]);
  });
});

describe("quick codon insert", () => {
  it("picks the first standard-code codon, the legacy uniform-table tie-break", () => {
    expect(preferredCodon("A")).toBe("GCT");
    expect(preferredCodon("M")).toBe("ATG");
    expect(preferredCodon("W")).toBe("TGG");
    expect(preferredCodon("L")).toBe("TTA");
    expect(preferredCodon("R")).toBe("CGT");
    expect(preferredCodon("*")).toBe("TAA");
    expect(preferredCodon("Z")).toBe("");
  });
});

describe("mutagenesis evaluation", () => {
  it("designs the pUC19 window pair through the science operation", async () => {
    const evaluation = await evaluateMutagenesis(
      mutagenesisScienceEngine(),
      mutagenesisTemplate(documentWith(TEMPLATE)),
      [row("row-1", 60, "GCT")],
      "site_directed",
    );
    expect(evaluation.mutationCount).toBe(1);
    expect(evaluation.validCount).toBe(1);
    const entry = evaluation.rows[0];
    if (entry === undefined || !entry.ok) throw new Error("expected a valid row");
    expect(entry.pair.forward).toBe("TGGGTAACGCCAGGGTGCTCCCAGTCACGACGTTG");
    expect(entry.pair.reverse).toBe("CAACGTCGTGACTGGGAGCACCCTGGCGTTACCCA");
    expect(entry.pair.mutationOffset).toBe(16);
    expect(entry.pair.degenerate).toBe(false);
    expect(evaluation.product?.residues).toBe(`${TEMPLATE.slice(0, 60)}GCT${TEMPLATE.slice(63)}`);
    expect(evaluation.product?.inserted).toBe(3);
    expect(evaluation.product?.deleted).toBe(3);
    expect(evaluation.applyCode).toBeNull();
  });

  it("reports every invalid row with the operation's own code", async () => {
    const evaluation = await evaluateMutagenesis(
      mutagenesisScienceEngine(),
      mutagenesisTemplate(documentWith(TEMPLATE)),
      [row("a", 60, "GCT"), row("b", 2, "GCT"), row("c", 60, "ACGT")],
      "site_directed",
    );
    expect(evaluation.mutationCount).toBe(3);
    expect(evaluation.validCount).toBe(1);
    expect(evaluation.product).toBeNull();
    const codes = evaluation.rows.map((entry) => entry.code);
    expect(codes).toEqual([
      null,
      "science.mutagenesis-primer-design.flank-too-short",
      "science.mutagenesis-primer-design.non-codon-row",
    ]);
    // The diagnostic's path names the row input the dialog marks: a short flank
    // is a position refusal, a non-codon row a bases refusal.
    const fields = evaluation.rows.map((entry) => (entry.ok ? null : entry.field));
    expect(fields).toEqual([null, "position", "bases"]);
  });

  it("marks a degenerate codon and still publishes the template-annealed Tm", async () => {
    const evaluation = await evaluateMutagenesis(
      mutagenesisScienceEngine(),
      mutagenesisTemplate(documentWith(TEMPLATE)),
      [row("a", 70, "NNK")],
      "site_directed",
    );
    const entry = evaluation.rows[0];
    if (entry === undefined || !entry.ok) throw new Error("expected a valid row");
    expect(entry.pair.degenerate).toBe(true);
    expect(entry.pair.forward.slice(16, 19)).toBe("NNK");
    expect(entry.pair.tmCelsius).toBeGreaterThan(0);
  });

  it("names overlapping rows through the apply operation", async () => {
    const evaluation = await evaluateMutagenesis(
      mutagenesisScienceEngine(),
      mutagenesisTemplate(documentWith(TEMPLATE)),
      [row("a", 60, "AAA"), row("b", 61, "CCC")],
      "site_directed",
    );
    expect(evaluation.validCount).toBe(2);
    expect(evaluation.product).toBeNull();
    expect(evaluation.applyCode).toBe("science.mutagenesis-apply.overlapping-rows");
  });

  it("sends the kit, which only changes the primer length", async () => {
    const siteDirected = await evaluateMutagenesis(
      mutagenesisScienceEngine(),
      mutagenesisTemplate(documentWith(TEMPLATE)),
      [row("a", 60, "GCT")],
      "site_directed",
    );
    const q5 = await evaluateMutagenesis(
      mutagenesisScienceEngine(),
      mutagenesisTemplate(documentWith(TEMPLATE)),
      [row("a", 60, "GCT")],
      "q5",
    );
    const first = siteDirected.rows[0];
    const second = q5.rows[0];
    if (first === undefined || !first.ok || second === undefined || !second.ok) {
      throw new Error("expected valid rows");
    }
    expect(first.pair.forward).toHaveLength(35);
    expect(second.pair.forward).toHaveLength(25);
    expect(siteDirected.product?.residues).toBe(q5.product?.residues);
  });

  it("reads the real pUC19 reference at the corpus position", async () => {
    const puc19 = puc19Residues();
    const evaluation = await evaluateMutagenesis(
      mutagenesisScienceEngine(),
      mutagenesisTemplate(documentWith(puc19.slice(300, 470))),
      [row("a", 60, "GCT")],
      "site_directed",
    );
    const product = evaluation.product?.residues ?? "";
    expect(product).toHaveLength(170);
    expect(product.slice(0, 60)).toBe(puc19.slice(300, 360));
    expect(product.slice(60, 63)).toBe("GCT");
    expect(product.slice(63)).toBe(puc19.slice(363, 470));
  });
});

describe("product naming and payload", () => {
  it("puts provenance in the name", () => {
    expect(defaultMutagenesisName("pUC19 window", 170, 2, "site_directed")).toBe(
      "pUC19 window mutagenesis 2 mut 170 bp (site-directed)",
    );
    expect(defaultMutagenesisName("  ", 170, 1, "q5")).toBe(
      "Mutagenesis mutagenesis 1 mut 170 bp (Q5)",
    );
    expect(kitLabel("q5")).toBe("Q5");
    expect(kitLabel("site_directed")).toBe("site-directed");
  });

  it("copies the source topology and records the actual mutation provenance", () => {
    const source = documentWith(TEMPLATE, "circular");
    const product = {
      residues: `${TEMPLATE.slice(0, 60)}GCT${TEMPLATE.slice(63)}`,
      length: TEMPLATE.length,
      inserted: 3,
      deleted: 3,
    };
    const mutations = [{ position: 60, bases: "GCT" }];
    const label = `Site-directed mutagenesis: pUC19 window · 60:GCT · site-directed · ${String(
      TEMPLATE.length,
    )} bp`;
    const parameters = {
      operation: "mutagenesis-apply",
      source: {
        documentId: "doc-mutagenesis",
        documentName: "pUC19 window",
        revision: 0,
        molecule: "dna",
        topology: "circular",
        length: TEMPLATE.length,
      },
      mutations: [{ position: 60, bases: "GCT" }],
      kit: "site_directed",
      productLength: TEMPLATE.length,
      inserted: 3,
      deleted: 3,
    };
    expect(mutagenesisPayload(source, "product", mutations, "site_directed", product)).toEqual({
      name: "product",
      molecule: "dna",
      topology: "circular",
      residues: product.residues,
      provenance: [
        {
          id: `mutagenesis:doc-mutagenesis:${String(TEMPLATE.length)}`,
          source: label,
          timestamp: null,
          detail: {
            ...parameters,
            history: { label, parameters },
          },
        },
      ],
    });
    // The Q5 choice is recorded as the raw kit value and the kit label.
    const q5 = mutagenesisPayload(source, "product", mutations, "q5", product);
    expect(q5.provenance?.[0]?.detail).toMatchObject({
      kit: "q5",
      history: {
        label: `Site-directed mutagenesis: pUC19 window · 60:GCT · Q5 · ${String(
          TEMPLATE.length,
        )} bp`,
        parameters: { kit: "q5" },
      },
    });
  });

  it("turns the provenance request into one v2 History event with null contribution", () => {
    const source = documentWith(TEMPLATE, "circular");
    const product = {
      residues: `${TEMPLATE.slice(0, 60)}GCT${TEMPLATE.slice(63)}`,
      length: TEMPLATE.length,
      inserted: 3,
      deleted: 3,
    };
    const payload = mutagenesisPayload(
      source,
      "product",
      [{ position: 60, bases: "GCT" }],
      "site_directed",
      product,
    );
    const productDocument = moleculeDocumentFromDraft({
      documentId: "doc-mutagenesis-product",
      name: payload.name,
      molecule: payload.molecule,
      topology: payload.topology,
      residues: payload.residues,
      ...(payload.provenance === undefined ? {} : { provenance: payload.provenance }),
    });
    const graph = createdDocumentHistory(
      productDocument,
      payload.provenance ?? [],
      "2026-01-02T03:04:05.000Z",
    );
    if (graph === null) throw new Error("expected a created History graph");
    expect(parseHistoryGraph(graph).ok).toBe(true);
    expect(graph.events.map((event) => event.operation.label)).toEqual([
      "Initial",
      `Site-directed mutagenesis: pUC19 window · 60:GCT · site-directed · ${String(
        TEMPLATE.length,
      )} bp`,
    ]);
    const node = graph.events[1];
    if (node === undefined) throw new Error("expected the mutagenesis event");
    expect(node.operation).toMatchObject({
      label: expect.stringContaining("Site-directed mutagenesis"),
      parameters: {
        operation: "mutagenesis-apply",
        mutations: [{ position: 60, bases: "GCT" }],
        kit: "site_directed",
        productLength: TEMPLATE.length,
        inserted: 3,
        deleted: 3,
      },
      execution: { kind: "unavailable", reason: null },
    });
    // The science operation publishes no source-to-product spans, so the
    // existing product-history path records an honest null contribution.
    expect(node.inputs).toHaveLength(1);
    expect(node.inputs[0]?.contribution).toBeNull();
    expect(graph.states.find((state) => state.stateId === graph.currentStateId)).toMatchObject({
      kind: "snapshot",
      availability: "available",
      document: productDocument,
    });
    // Building the create payload never edits the source document.
    expect(source).toEqual(documentWith(TEMPLATE, "circular"));
  });

  it("bounds the preview without altering the product", () => {
    expect(previewResidues("ACGT")).toEqual({ text: "ACGT", truncated: false, total: 4 });
    const long = "A".repeat(200);
    const preview = previewResidues(long);
    expect(preview.truncated).toBe(true);
    expect(preview.total).toBe(200);
    expect(preview.text).toHaveLength(120);
  });
});
