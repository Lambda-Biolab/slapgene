/**
 * G05 PCR depth: 5' tails, polymerase end changes and a requested target Tm.
 *
 * These tests pin the behaviour the merged `pcr-depth.spec.ts` drives through
 * the dialog, one layer down: the tailed primer is resolved to its exact 3'
 * annealing footprint and the tail is carried into the product, Taq appends its
 * non-templated 3' A to both ends while a proofreading polymerase leaves them
 * blunt, an unknown polymerase is refused by name, and the primer design honours
 * a target Tm (and refuses one its template cannot reach) while still producing
 * the same product when the pair is fed back through `pcr-amplification`.
 *
 * Expected residues are derived from the committed pUC19 template and the
 * primers in the test, never typed as a golden amplicon.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  PCR_POLYMERASES,
  PRIMER_BINDING_TM_TARGET,
  reverseComplement,
  type PcrOutput,
  type PcrPrimerDesignOutput,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

const M13_FORWARD = "GTAAAACGACGGCCAGT";
const M13_REVERSE = "CAGGAAACAGCTATGAC";
/** A clamp plus an EcoRI site; none of it occurs in pUC19. */
const FIVE_PRIME_TAIL = "GCGCGAATTC";
const TAILED_FORWARD = FIVE_PRIME_TAIL + M13_FORWARD;

const LINEAR_TEMPLATE = "AAAAGTAAAACGACGGCCAGTACGTACGTACGTACGTACGTCAGGAAACAGCTATGACTTTT";

function dna(residues: string, topology: "linear" | "circular" = "linear"): ScienceSequenceInput {
  return { kind: "sequence", molecule: "dna", topology, strandedness: "double", residues };
}

function request(
  operation: string,
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: `${operation}-g05`,
    operation,
    capabilityVersion: "1.0",
    parameters: parameters as unknown as ScienceRequest["parameters"],
    inputs,
  };
}

function pUC19(): string {
  const file = readFileSync(path.resolve(__dirname, "../../../tests/data/pUC19.gb"), "utf8");
  const origin = file.slice(file.indexOf("ORIGIN"));
  const residues: string[] = [];
  for (const line of origin.split("\n").slice(1)) {
    if (line.startsWith("//")) break;
    residues.push(line.replace(/[^A-Za-z]/gu, ""));
  }
  return residues.join("").toUpperCase();
}

const PUC19 = pUC19();
const FORWARD_SITE = PUC19.indexOf(M13_FORWARD);
/** The M13 reverse primer anneals as its reverse complement on the top strand. */
const REVERSE_SITE = PUC19.indexOf(reverseComplement(M13_REVERSE));

function circular(residues: string): ScienceSequenceInput {
  return dna(residues, "circular");
}

async function amplify(
  parameters: Record<string, unknown>,
  residues = PUC19,
  topology: "linear" | "circular" = "circular",
): Promise<PcrOutput> {
  const result = await ENGINE.run(
    request("pcr-amplification", { circular: topology === "circular", ...parameters }, [
      dna(residues, topology),
    ]),
  );
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) throw new Error("ok result without an output");
  return output.value as PcrOutput;
}

async function rejection(
  parameters: Record<string, unknown>,
  residues = PUC19,
): Promise<ScienceResult> {
  return await ENGINE.run(
    request("pcr-amplification", { circular: true, ...parameters }, [circular(residues)]),
  );
}

function errorCodes(result: ScienceResult): readonly string[] {
  if (result.status !== "error") throw new Error("expected an error result");
  return result.diagnostics
    .filter((entry) => entry.severity === "error")
    .map((entry) => entry.code);
}

describe("pcr-amplification 5' tails", () => {
  it("keeps a non-annealing 5' tail in the product and reports the annealed portion", async () => {
    const output = await amplify({
      forwardPrimer: TAILED_FORWARD,
      reversePrimer: M13_REVERSE,
    });

    // The operation's own boundaries, read back through the template.
    const forward = output.annealing?.forward;
    const reverse = output.annealing?.reverse;
    expect(forward).toBeDefined();
    expect(reverse).toBeDefined();
    if (forward === undefined || reverse === undefined) return;

    const coreLength = reverse.bindingEnd - forward.bindingStart;
    const core = PUC19.slice(forward.bindingStart, reverse.bindingEnd);
    expect(output.product).toBe(FIVE_PRIME_TAIL + core);
    expect(output.length).toBe(output.product.length);
    expect(output.length).toBe(coreLength + FIVE_PRIME_TAIL.length);
    expect(forward).toEqual({
      primerLength: TAILED_FORWARD.length,
      annealedLength: M13_FORWARD.length,
      tailLength: FIVE_PRIME_TAIL.length,
      bindingStart: FORWARD_SITE,
      bindingEnd: FORWARD_SITE + M13_FORWARD.length,
    });
    expect(reverse).toMatchObject({
      annealedLength: M13_REVERSE.length,
      tailLength: 0,
      bindingStart: REVERSE_SITE,
      bindingEnd: REVERSE_SITE + M13_REVERSE.length,
    });
  });

  it("appends the reverse primer's tail as its reverse complement", async () => {
    const reverseTail = "TTTTGGGG";
    const output = await amplify({
      forwardPrimer: M13_FORWARD,
      reversePrimer: reverseTail + M13_REVERSE,
    });

    const forward = output.annealing?.forward;
    const reverse = output.annealing?.reverse;
    if (forward === undefined || reverse === undefined) return;
    const core = PUC19.slice(forward.bindingStart, reverse.bindingEnd);
    expect(output.product).toBe(core + reverseComplement(reverseTail));
    expect(reverse.tailLength).toBe(reverseTail.length);
    expect(forward.tailLength).toBe(0);
  });

  it("keeps a tail on a circular amplicon that crosses the origin", async () => {
    // The reverse primer's 20-base 3' footprint starts at 2670 on the 2686 bp
    // pUC19 circle and crosses the origin, so its reported span is a wrap.
    const forwardStart = 2500;
    const reverseStart = 2670;
    const reverseTail = "TTTTGGGG";
    const reverseSite = PUC19.slice(reverseStart) + PUC19.slice(0, 4);
    const output = await amplify({
      forwardPrimer: PUC19.slice(forwardStart, forwardStart + 17),
      reversePrimer: reverseTail + reverseComplement(reverseSite),
    });

    const forward = output.annealing?.forward;
    const reverse = output.annealing?.reverse;
    expect(forward).toMatchObject({
      annealedLength: 17,
      tailLength: 0,
      bindingStart: forwardStart,
      bindingEnd: forwardStart + 17,
    });
    expect(reverse).toMatchObject({
      annealedLength: 20,
      tailLength: reverseTail.length,
      bindingStart: reverseStart,
      // The repository's circular-span convention: end < start means a wrap.
      bindingEnd: 4,
    });
    expect(output.product).toBe(
      PUC19.slice(forwardStart) + PUC19.slice(0, 4) + reverseComplement(reverseTail),
    );
    expect(output.length).toBe(PUC19.length - forwardStart + 4 + reverseTail.length);
  });

  it("does not turn a 3' terminal mismatch into a tail", async () => {
    const forward = await rejection({
      forwardPrimer: "GTAAAACGACGGCCAGA",
      reversePrimer: M13_REVERSE,
    });
    expect(errorCodes(forward)).toContain("science.pcr.forward-primer-not-annealed");

    const reverse = await rejection({
      forwardPrimer: M13_FORWARD,
      reversePrimer: "CAGGAAACAGCTATGAA",
    });
    expect(errorCodes(reverse)).toContain("science.pcr.reverse-primer-not-annealed");
  });

  it("leaves a pair with no tail on the minimal {product, length} answer", async () => {
    const output = await amplify({
      forwardPrimer: M13_FORWARD,
      reversePrimer: M13_REVERSE,
    });
    expect(Object.keys(output).sort()).toEqual(["length", "product"]);
    expect(output.product).toBe(PUC19.slice(FORWARD_SITE, REVERSE_SITE + M13_REVERSE.length));
  });

  it("still refuses a primer that does not anneal over the 13-base floor", async () => {
    // Only the primer's last ten bases occur on the template, but the legacy
    // footprint floor is 13, so this is a failed annealing, not a tail.
    const result = await rejection({
      forwardPrimer: M13_FORWARD,
      reversePrimer: "GGGGGGG" + M13_REVERSE.slice(-10),
    });
    expect(errorCodes(result)).toContain("science.pcr.reverse-primer-not-annealed");
  });
});

describe("pcr-amplification polymerase end changes", () => {
  it("offers the supported polymerases, including the 3' A-overhang one", () => {
    expect(PCR_POLYMERASES.map((entry) => entry.id)).toContain("taq");
    expect(PCR_POLYMERASES.find((entry) => entry.id === "taq")?.threePrimeAddition).toBe("A");
    expect(
      PCR_POLYMERASES.filter((entry) => entry.threePrimeAddition === "").length,
    ).toBeGreaterThan(0);
  });

  it("adds Taq's non-templated 3' A overhang to both ends without rewriting the product", async () => {
    const output = await amplify({
      forwardPrimer: M13_FORWARD,
      reversePrimer: M13_REVERSE,
      polymerase: "taq",
    });
    expect(output.product).toBe(PUC19.slice(FORWARD_SITE, REVERSE_SITE + M13_REVERSE.length));
    expect(output.polymerase).toEqual({
      id: "taq",
      name: "Taq",
      left: { kind: "3'", sequence: "A" },
      right: { kind: "3'", sequence: "A" },
    });
  });

  it("leaves blunt ends for a proofreading polymerase", async () => {
    const output = await amplify({
      forwardPrimer: M13_FORWARD,
      reversePrimer: M13_REVERSE,
      polymerase: "pfu",
    });
    expect(output.polymerase?.left).toEqual({ kind: "blunt", sequence: "" });
    expect(output.polymerase?.right).toEqual({ kind: "blunt", sequence: "" });
  });

  it("refuses an unsupported polymerase by name", async () => {
    const result = await rejection({
      forwardPrimer: M13_FORWARD,
      reversePrimer: M13_REVERSE,
      polymerase: "not-a-polymerase",
    });
    expect(errorCodes(result)).toContain("science.pcr.unsupported-polymerase");
    if (result.status !== "error") return;
    const message = result.diagnostics.find(
      (entry) => entry.code === "science.pcr.unsupported-polymerase",
    )?.message;
    expect(message).toContain('"not-a-polymerase"');
    expect(message).toContain("Taq (taq)");
  });
});

async function design(
  parameters: Record<string, unknown>,
  residues = LINEAR_TEMPLATE,
): Promise<PcrPrimerDesignOutput> {
  const result = await ENGINE.run(request("pcr-primer-design", parameters, [dna(residues)]));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) throw new Error("ok result without an output");
  return output.value as PcrPrimerDesignOutput;
}

describe("pcr-primer-design target Tm", () => {
  it("keeps the legacy pair when no target is requested", async () => {
    expect(await design({})).toEqual(await design({ targetTmCelsius: PRIMER_BINDING_TM_TARGET }));
  });

  it("designs a pair around a requested target whose product is the template exactly", async () => {
    const output = await design({ targetTmCelsius: 60 });
    expect(output.forward.tmCelsius).toBeGreaterThanOrEqual(58);
    expect(output.forward.tmCelsius).toBeLessThanOrEqual(62);
    expect(output.reverse.tmCelsius).toBeGreaterThanOrEqual(58);
    expect(output.reverse.tmCelsius).toBeLessThanOrEqual(62);

    const product = await amplify(
      { forwardPrimer: output.forward.sequence, reversePrimer: output.reverse.sequence },
      LINEAR_TEMPLATE,
      "linear",
    );
    expect(product.product).toBe(LINEAR_TEMPLATE);
  });

  it("moves the designed pair when the target moves down, still matching the template", async () => {
    const standard = await design({ targetTmCelsius: PRIMER_BINDING_TM_TARGET });
    const lower = await design({ targetTmCelsius: 56 });
    expect(lower.forward.tmCelsius).toBeGreaterThanOrEqual(54);
    expect(lower.forward.tmCelsius).toBeLessThanOrEqual(58);
    expect(lower.forward.tmCelsius).toBeLessThan(standard.forward.tmCelsius);
    const product = await amplify(
      { forwardPrimer: lower.forward.sequence, reversePrimer: lower.reverse.sequence },
      LINEAR_TEMPLATE,
      "linear",
    );
    expect(product.product).toBe(LINEAR_TEMPLATE);
  });

  it("refuses a target the template's edge candidates cannot reach", async () => {
    const result = await ENGINE.run(
      request("pcr-primer-design", { targetTmCelsius: 95 }, [dna(LINEAR_TEMPLATE)]),
    );
    expect(errorCodes(result)).toContain("science.pcr-primer-design.unsatisfiable-target-tm");
    if (result.status !== "error") return;
    const message = result.diagnostics.find(
      (entry) => entry.code === "science.pcr-primer-design.unsatisfiable-target-tm",
    )?.message;
    expect(message).toContain("95 °C");
    expect(message).toContain("edge candidates run from");
  });
});
