/**
 * Performance evidence for the standalone Add Primer analysis on a large,
 * repetitive template.
 *
 * The fixture is generated, not a committed literal: 50 kb of a four-base
 * repeat, with a 20-mer primer that pairs at nearly every offset on both
 * strands. That is the worst case the matcher's suffix scan can face, because
 * every length from the primer down to the requested minimum has a placement at
 * almost every start. The analysis publishes the true site count: there is no
 * cap, truncation or sampling, and both mismatch policies run the same fixture.
 *
 * The wall-clock measurements are recorded as benchmark evidence, not as a
 * precise SLA; the assertion only guards a runaway regression (an order of
 * magnitude above the measured time) so it does not flake on a loaded machine.
 */
import type { ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  runPrimerHybridization,
  ScienceHandlerResult,
  type PrimerHybridizationOutput,
  type PrimerHybridizationParameters,
} from "../src/index.js";

type PrimerHybridizationMismatchPolicy = PrimerHybridizationParameters["mismatchPolicy"];

const TEMPLATE_LENGTH = 50_000;
const REPEAT_MOTIF = "ACGT";
/** A 20-mer that recurs at every offset of the four-base repeat. */
const PRIMER = "ACGTACGTACGTACGTACGT";
const TEMPLATE = REPEAT_MOTIF.repeat(TEMPLATE_LENGTH / REPEAT_MOTIF.length);

const BASE_PARAMETERS: PrimerHybridizationParameters = {
  primer: PRIMER,
  minimumAnnealedBases: 8,
  minimumTmCelsius: null,
  mismatchPolicy: "exact",
  naMillimolar: 50,
  oligoNanomolar: 250,
};

function templateInput(): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: TEMPLATE,
  };
}

function outputOf(result: ReturnType<typeof runPrimerHybridization>): PrimerHybridizationOutput {
  return result instanceof ScienceHandlerResult ? result.value : result;
}

interface Analysis {
  readonly output: PrimerHybridizationOutput;
  readonly elapsedMs: number;
}

function analyse(policy: PrimerHybridizationMismatchPolicy): Analysis {
  const started = performance.now();
  const result = runPrimerHybridization({ ...BASE_PARAMETERS, mismatchPolicy: policy }, [
    templateInput(),
  ]);
  return { output: outputOf(result), elapsedMs: performance.now() - started };
}

describe("primer-hybridization > 50 kb repetitive benchmark", () => {
  it("reports the full site count and stays well inside the target for both policies", () => {
    expect(TEMPLATE).toHaveLength(TEMPLATE_LENGTH);

    const exact = analyse("exact");
    const tolerant = analyse("single-isolated");

    // The true counts are part of the evidence: the fixture must not be capped.
    console.info(
      `[primer-hybridization benchmark] template=${String(TEMPLATE.length)} bp ` +
        `exact=${String(exact.output.sites.length)} sites in ${exact.elapsedMs.toFixed(1)} ms; ` +
        `single-isolated=${String(tolerant.output.sites.length)} sites in ${tolerant.elapsedMs.toFixed(1)} ms`,
    );

    // Deterministic true counts: 12,499 anchors per strand, top before bottom.
    expect(exact.output.sites).toHaveLength(24_998);
    expect(tolerant.output.sites).toHaveLength(24_998);
    // The packet target is one analysis under two seconds on this machine; the
    // measured baseline is ~110 ms, so this guards a real regression while
    // leaving generous headroom for a loaded host.
    expect(exact.elapsedMs).toBeLessThan(2_000);
    expect(tolerant.elapsedMs).toBeLessThan(2_000);
  });

  it("returns the same sites and diagnostics on a repeated request", () => {
    const first = analyse("single-isolated");
    const second = analyse("single-isolated");

    expect(second.output).toEqual(first.output);
  });
});
