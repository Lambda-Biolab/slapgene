import { describe, expect, it } from "vitest";

import { remapProjectedFeature, type FeatureSegment } from "../src/index.js";

function segment(start: number, end: number): FeatureSegment {
  return { start, end };
}

describe("remapProjectedFeature: the refuse policy", () => {
  it("keeps a feature the projection mapped exactly", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "single",
        pieces: [segment(10, 20)],
        exact: true,
        productLength: 100,
      }),
    ).toEqual({ kind: "keep", location: { kind: "single", segments: [segment(10, 20)] } });
  });

  it("keeps a joined template's pieces as a joined location", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "joined",
        pieces: [segment(10, 20), segment(40, 50)],
        exact: true,
        productLength: 100,
      }),
    ).toEqual({
      kind: "keep",
      location: { kind: "joined", segments: [segment(10, 20), segment(40, 50)] },
    });
  });

  it("collapse a wrap template whose pieces became adjacent", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "circular-wrap",
        pieces: [segment(10, 20), segment(20, 30)],
        exact: true,
        productLength: 100,
      }),
    ).toEqual({ kind: "keep", location: { kind: "single", segments: [segment(10, 30)] } });
  });

  it("refuses a wrap template whose pieces are no longer adjacent", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "circular-wrap",
        pieces: [segment(10, 20), segment(40, 50)],
        exact: true,
        productLength: 100,
      }),
    ).toEqual({ kind: "refuse", reason: "unrepresentable" });
  });

  it("refuses a projection that dropped or shortened part of the feature", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "single",
        pieces: [segment(10, 20)],
        exact: false,
        productLength: 100,
      }),
    ).toEqual({ kind: "refuse", reason: "partial" });
  });

  it("drops a feature with no surviving piece instead of refusing it", () => {
    // Nothing to place is the caller's exclusion, not a refusal: the feature is
    // not part of this product at all.
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "single",
        pieces: [],
        exact: true,
        productLength: 100,
      }),
    ).toEqual({ kind: "drop" });
  });

  it("keeps the wrap pair that meets across the product origin", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "single",
        pieces: [segment(90, 100), segment(0, 10)],
        exact: true,
        originCrossing: [segment(90, 100), segment(0, 10)],
        productLength: 100,
      }),
    ).toEqual({
      kind: "keep",
      location: {
        kind: "circular-wrap",
        segments: [segment(90, 100), segment(0, 10)],
      },
    });
  });

  it("refuses an origin-crossing shape that is not a wrap pair", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "single",
        pieces: [segment(80, 90)],
        exact: true,
        originCrossing: [segment(80, 90)],
        productLength: 100,
      }),
    ).toEqual({ kind: "refuse", reason: "unrepresentable" });
  });
});

describe("remapProjectedFeature: the clip policy", () => {
  it("keeps the pieces that survive a projection that lost residues", () => {
    expect(
      remapProjectedFeature({
        policy: "clip",
        template: "joined",
        pieces: [segment(10, 20), segment(40, 50)],
        exact: false,
        productLength: 100,
      }),
    ).toEqual({
      kind: "keep",
      location: { kind: "joined", segments: [segment(10, 20), segment(40, 50)] },
    });
  });

  it("drops a feature only when no piece survives", () => {
    expect(
      remapProjectedFeature({
        policy: "clip",
        template: "joined",
        pieces: [],
        exact: false,
        productLength: 100,
      }),
    ).toEqual({ kind: "drop" });
  });

  it("drops a wrap template whose pieces are no longer adjacent", () => {
    expect(
      remapProjectedFeature({
        policy: "clip",
        template: "circular-wrap",
        pieces: [segment(10, 20), segment(40, 50)],
        exact: false,
        productLength: 100,
      }),
    ).toEqual({ kind: "drop" });
  });

  it("falls back to the pieces when an origin-crossing shape is not a wrap pair", () => {
    // Refusing would block the deletion; dropping would erase residues that
    // survive. The pieces themselves are a valid joined location.
    expect(
      remapProjectedFeature({
        policy: "clip",
        template: "single",
        pieces: [segment(40, 50), segment(80, 90)],
        exact: false,
        originCrossing: [segment(40, 50), segment(80, 90)],
        productLength: 100,
      }),
    ).toEqual({
      kind: "keep",
      location: { kind: "joined", segments: [segment(40, 50), segment(80, 90)] },
    });
  });
});

describe("wrapLocationFromPieces", () => {
  it("orders the high piece first whatever the input order", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "single",
        pieces: [segment(0, 10), segment(90, 100)],
        exact: true,
        originCrossing: [segment(0, 10), segment(90, 100)],
        productLength: 100,
      }),
    ).toEqual({
      kind: "keep",
      location: {
        kind: "circular-wrap",
        segments: [segment(90, 100), segment(0, 10)],
      },
    });
  });

  it("refuses an origin-crossing shape without exactly two pieces", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "single",
        pieces: [segment(90, 100)],
        exact: true,
        originCrossing: [segment(90, 100)],
        productLength: 100,
      }),
    ).toEqual({ kind: "refuse", reason: "unrepresentable" });
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "joined",
        pieces: [segment(90, 100), segment(0, 10), segment(20, 30)],
        exact: true,
        originCrossing: [segment(90, 100), segment(0, 10), segment(20, 30)],
        productLength: 100,
      }),
    ).toEqual({ kind: "refuse", reason: "unrepresentable" });
  });

  it("refuses pieces that do not touch the product ends", () => {
    for (const pieces of [
      [segment(10, 20), segment(40, 50)],
      [segment(0, 10), segment(40, 50)],
      [segment(10, 20), segment(80, 100)],
    ]) {
      expect(
        remapProjectedFeature({
          policy: "refuse",
          template: "joined",
          pieces,
          exact: true,
          originCrossing: pieces,
          productLength: 100,
        }),
      ).toEqual({ kind: "refuse", reason: "unrepresentable" });
    }
  });

  it("refuses a low piece that would cover the whole product", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "single",
        pieces: [segment(0, 100), segment(90, 100)],
        exact: true,
        originCrossing: [segment(0, 100), segment(90, 100)],
        productLength: 100,
      }),
    ).toEqual({ kind: "refuse", reason: "unrepresentable" });
  });

  it("is not a wrap on a product of zero length", () => {
    expect(
      remapProjectedFeature({
        policy: "refuse",
        template: "single",
        pieces: [segment(0, 1)],
        exact: true,
        originCrossing: [segment(0, 1)],
        productLength: 0,
      }),
    ).toEqual({ kind: "refuse", reason: "unrepresentable" });
  });
});
