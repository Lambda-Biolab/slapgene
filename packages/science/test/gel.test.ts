/**
 * R6c-2 gel migration model.
 *
 * The model is a value-only port of the legacy gel service; these tests pin the
 * legacy quirks (single-band well position, the TBE/TAE buffer factor before the
 * clamp, topology as a label only) and the named rejections. The legacy-derived
 * golden corpus (`tests/science/fixtures/golden/gel-simulation.json`) is the
 * authoritative parity check; these tests keep the local behavior readable.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  agaroseMultiplier,
  createSlapGeneScienceEngine,
  GEL_AGAROSE_MAX_PERCENT,
  GEL_AGAROSE_MIN_PERCENT,
  GEL_DEFAULT_BUFFER,
  GEL_LADDERS,
  GEL_TAE_BUFFER_MULTIPLIER,
  GEL_TBE_BUFFER_MULTIPLIER,
  gelBufferMultiplier,
  gelLadderParameter,
  gelMigrationPosition,
  isGelBuffer,
  runGelSimulation,
  type GelSimulationOutput,
  type GelSimulationParameters,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

/** The frozen envelope needs one sequence input; gel simulation never reads it. */
function placeholder(): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: "",
  };
}

function parameters(overrides: Partial<GelSimulationParameters> = {}): GelSimulationParameters {
  return {
    fragmentSizes: [8000, 500],
    agarosePercent: 0.8,
    topology: "linear",
    ...overrides,
  };
}

function request(
  value: GelSimulationParameters,
  inputs: readonly ScienceSequenceInput[] = [placeholder()],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "gel-simulation-test",
    operation: "gel-simulation",
    capabilityVersion: "1.0",
    parameters: value,
    inputs,
  };
}

function rejectionCode(result: ScienceResult): string {
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  expect(result.reason).toBe("failed");
  return result.diagnostics.map((entry) => entry.code).join(",");
}

describe("gel migration model", () => {
  it("keeps larger fragments nearer the well and clamps the extremes", () => {
    const output = runGelSimulation(parameters({ fragmentSizes: [10000, 1000, 100] }), [
      placeholder(),
    ]);

    const positions = output.bands.map((band) => band.position);
    expect(positions[0]).toBe(0);
    expect(positions[1]).toBeGreaterThan(0);
    expect(positions[1]).toBeLessThan(positions[2] ?? 0);
    expect(positions[2]).toBe(1);
  });

  it("places a single fragment at the well (legacy hi <= lo quirk)", () => {
    const output = runGelSimulation(parameters({ fragmentSizes: [1000] }), [placeholder()]);

    expect(output.bands).toEqual([{ size: 1000, position: 0, topology: "linear" }]);
  });

  it("shares one scale between sample and ladder bands", () => {
    const ladder = gelLadderParameter(GEL_LADDERS[0]!);
    const withLadder = runGelSimulation(parameters({ fragmentSizes: [5000, 1000], ladder }), [
      placeholder(),
    ]);

    expect(withLadder.ladder?.name).toBe("1 kb DNA Ladder");
    expect(withLadder.ladder?.bands[0]).toMatchObject({ size: 10000, position: 0 });
    expect(withLadder.ladder?.bands.at(-1)?.position).toBe(1);
    for (const band of withLadder.bands) {
      expect(band.position).toBe(gelMigrationPosition(band.size, 500, 10000, 0.8));
    }
    expect(withLadder.bands[0]?.position).toBeGreaterThan(0);

    const withoutLadder = runGelSimulation(parameters({ fragmentSizes: [5000, 1000] }), [
      placeholder(),
    ]);
    expect(withoutLadder.bands[0]?.position).toBe(0);
    expect(withoutLadder.ladder).toBeNull();
  });

  it("labels ladder bands linear regardless of the sample topology", () => {
    const output = runGelSimulation(
      parameters({
        fragmentSizes: [300],
        agarosePercent: 1.5,
        topology: "supercoiled",
        ladder: gelLadderParameter(GEL_LADDERS[3]!),
      }),
      [placeholder()],
    );

    expect(output.bands.every((band) => band.topology === "supercoiled")).toBe(true);
    expect(output.ladder?.bands.every((band) => band.topology === "linear")).toBe(true);
  });

  it("does not change migration between linear and supercoiled (legacy label-only topology)", () => {
    const linear = runGelSimulation(
      parameters({ fragmentSizes: [8000, 2000, 500], topology: "linear" }),
      [placeholder()],
    );
    const supercoiled = runGelSimulation(
      parameters({ fragmentSizes: [8000, 2000, 500], topology: "supercoiled" }),
      [placeholder()],
    );

    expect(supercoiled.bands.map((band) => band.position)).toEqual(
      linear.bands.map((band) => band.position),
    );
    expect(supercoiled.topology).toBe("supercoiled");
  });

  it("compresses the spread on a 2 % gel relative to a 0.8 % gel", () => {
    const low = runGelSimulation(
      parameters({ fragmentSizes: [3000, 1500, 750, 250], agarosePercent: 0.8 }),
      [placeholder()],
    );
    const high = runGelSimulation(
      parameters({ fragmentSizes: [3000, 1500, 750, 250], agarosePercent: 2.0 }),
      [placeholder()],
    );
    const spread = (output: GelSimulationOutput): number => {
      const positions = output.bands.map((band) => band.position);
      return Math.max(...positions) - Math.min(...positions);
    };

    expect(spread(high)).toBeLessThan(spread(low));
  });

  it("reproduces the legacy piecewise-linear agarose multiplier", () => {
    expect(GEL_AGAROSE_MIN_PERCENT).toBe(0.5);
    expect(GEL_AGAROSE_MAX_PERCENT).toBe(2.0);
    expect(agaroseMultiplier(0.5)).toBeCloseTo(1.4, 12);
    expect(agaroseMultiplier(0.8)).toBeCloseTo(1.16, 12);
    expect(agaroseMultiplier(1.0)).toBeCloseTo(1.0, 12);
    expect(agaroseMultiplier(1.5)).toBeCloseTo(0.75, 12);
    expect(agaroseMultiplier(2.0)).toBeCloseTo(0.55, 12);
  });

  it("uses the legacy buffer factors and the TBE default", () => {
    expect(GEL_TBE_BUFFER_MULTIPLIER).toBe(1.05);
    expect(GEL_TAE_BUFFER_MULTIPLIER).toBe(0.95);
    expect(GEL_DEFAULT_BUFFER).toBe("TBE");
    expect(gelBufferMultiplier("TBE")).toBe(1.05);
    expect(gelBufferMultiplier("TAE")).toBe(0.95);
    expect(isGelBuffer("TBE")).toBe(true);
    expect(isGelBuffer("TAE")).toBe(true);
    for (const other of ["tbe", "tae", "TAE ", "MOPS", ""]) {
      expect(isGelBuffer(other)).toBe(false);
    }
    // An omitted buffer is the legacy `buffer: str = "TBE"` default.
    expect(gelMigrationPosition(500, 500, 10000, 0.8)).toBe(
      gelMigrationPosition(500, 500, 10000, 0.8, "TBE"),
    );
    expect(gelMigrationPosition(500, 500, 10000, 0.8)).toBe(1);
    expect(gelMigrationPosition(500, 500, 10000, 1.0, "TAE")).toBeCloseTo(0.95, 12);
  });

  it("keeps an omitted buffer byte-identical to an explicit TBE", () => {
    const sizes = [3000, 1500, 750, 250];
    const omitted = runGelSimulation(parameters({ fragmentSizes: sizes, agarosePercent: 1.0 }), [
      placeholder(),
    ]);
    const explicitTbe = runGelSimulation(
      parameters({ fragmentSizes: sizes, agarosePercent: 1.0, buffer: "TBE" }),
      [placeholder()],
    );

    expect(explicitTbe).toEqual(omitted);
  });

  it("applies the legacy TAE factor so positions move toward the well", () => {
    const sizes = [3000, 1500, 750, 250];
    const tbe = runGelSimulation(parameters({ fragmentSizes: sizes, agarosePercent: 1.0 }), [
      placeholder(),
    ]);
    const tae = runGelSimulation(
      parameters({ fragmentSizes: sizes, agarosePercent: 1.0, buffer: "TAE" }),
      [placeholder()],
    );

    // Legacy band_positions(sizes, (250, 3000), agarose_pct=1.0, buffer="TAE").
    const taePositions = tae.bands.map((band) => band.position);
    expect(taePositions[0]).toBe(0);
    expect(taePositions[1]).toBeCloseTo(0.2649957983685733, 12);
    expect(taePositions[2]).toBeCloseTo(0.5299915967371466, 12);
    expect(taePositions[3]).toBeCloseTo(0.95, 12);
    for (let index = 1; index < tbe.bands.length; index += 1) {
      expect(taePositions[index] ?? 1).toBeLessThan(tbe.bands[index]?.position ?? 0);
    }
  });

  it("clamps after applying the TAE factor, not before", () => {
    // 0.8 % agarose multiplies by 1.16, so the smallest full-range band is
    // 1.16 * 0.95 = 1.102 before the clamp and must publish exactly 1.0.
    const clamped = runGelSimulation(
      parameters({ fragmentSizes: [8000, 500], agarosePercent: 0.8, buffer: "TAE" }),
      [placeholder()],
    );
    expect(clamped.bands.at(-1)?.position).toBe(1);

    // 1.0 % agarose multiplies by 1.0, so 0.95 survives without clamping.
    const unclamped = runGelSimulation(
      parameters({ fragmentSizes: [8000, 500], agarosePercent: 1.0, buffer: "TAE" }),
      [placeholder()],
    );
    expect(unclamped.bands.at(-1)?.position).toBeCloseTo(0.95, 12);
  });

  it("applies the TAE factor to ladder bands on the shared scale", () => {
    const tae = runGelSimulation(
      parameters({
        fragmentSizes: [5000, 1000],
        ladder: gelLadderParameter(GEL_LADDERS[0]!),
        buffer: "TAE",
      }),
      [placeholder()],
    );

    expect(tae.bands[1]?.position).toBeCloseTo(0.8470212090979452, 12);
    expect(tae.bands[1]?.position).toBe(tae.ladder?.bands[8]?.position);
    expect(tae.ladder?.bands.at(-1)?.position).toBe(1);
  });

  it("returns empty bands for an empty fragment list", () => {
    const output = runGelSimulation(parameters({ fragmentSizes: [] }), [placeholder()]);

    expect(output).toEqual({ topology: "linear", bands: [], ladder: null });
  });

  it("ships the five legacy ladders in descending size order with provenance", () => {
    expect(GEL_LADDERS.map((ladder) => ladder.name)).toEqual([
      "1 kb DNA Ladder",
      "1 kb Plus DNA Ladder",
      "100 bp DNA Ladder",
      "50 bp DNA Ladder",
      "Lambda DNA/HindIII",
    ]);
    expect(GEL_LADDERS[0]?.sizes).toEqual([
      10000, 8000, 6000, 5000, 4000, 3000, 2000, 1500, 1000, 500,
    ]);
    expect(GEL_LADDERS[4]?.sizes).toEqual([23130, 9416, 6557, 4361, 2322, 2027, 564, 125]);
    for (const ladder of GEL_LADDERS) {
      expect(ladder.sizes.length).toBeGreaterThan(0);
      expect(ladder.sizes.every((size) => Number.isInteger(size) && size > 0)).toBe(true);
      expect(ladder.sizes).toEqual([...ladder.sizes].sort((left, right) => right - left));
      expect(ladder.source.length).toBeGreaterThan(0);
      expect(ladder.license.length).toBeGreaterThan(0);
    }
  });
});

describe("gel-simulation rejections", () => {
  it("names a non-positive fragment size", async () => {
    const result = await ENGINE.run(request(parameters({ fragmentSizes: [1000, 0] })));
    expect(rejectionCode(result)).toContain("science.gel.invalid-fragment-size");
  });

  it("names a non-integer fragment size", async () => {
    const result = await ENGINE.run(request(parameters({ fragmentSizes: [1000.5] })));
    expect(rejectionCode(result)).toContain("science.gel.invalid-fragment-size");
  });

  it("names a non-positive ladder size", async () => {
    const result = await ENGINE.run(
      request(
        parameters({
          ladder: { name: "Broken ladder", sizes: [500, 0] },
        }),
      ),
    );
    expect(rejectionCode(result)).toContain("science.gel.invalid-ladder-size");
  });

  it("names an agarose percentage outside 0.5-2.0 %", async () => {
    for (const agarosePercent of [0.4, 2.1]) {
      const result = await ENGINE.run(request(parameters({ agarosePercent })));
      expect(rejectionCode(result)).toContain("science.gel.agarose-out-of-range");
    }
  });

  it("names an unknown topology, including the legacy circular label", async () => {
    const result = await ENGINE.run(request(parameters({ topology: "circular" })));
    expect(rejectionCode(result)).toContain("science.gel.unknown-topology");
  });

  it("names an unknown buffer instead of folding it into TAE", async () => {
    // The legacy code maps every non-TBE string to TAE (`buffer.upper() == "TBE"`),
    // so "tbe" and "MOPS" silently answer with a known buffer there.
    for (const buffer of ["MOPS", "tbe", "TAE "]) {
      const result = await ENGINE.run(request(parameters({ buffer })));
      expect(rejectionCode(result)).toContain("science.gel.unknown-buffer");
    }
  });

  it("names an empty ladder", async () => {
    const result = await ENGINE.run(
      request(parameters({ ladder: { name: "Empty ladder", sizes: [] } })),
    );
    expect(rejectionCode(result)).toContain("science.gel.empty-ladder");
  });

  it("names a wrong placeholder input count instead of ignoring extra inputs", async () => {
    const result = await ENGINE.run(request(parameters(), [placeholder(), placeholder()]));
    expect(rejectionCode(result)).toContain("science.gel.input-count");
  });
});
