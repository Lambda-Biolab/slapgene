import type { Feature, MoleculeDocument } from "@slapgene/core";
import { reverseComplement } from "@slapgene/science";
import type { PrimerHybridizationOutput, PrimerHybridizationSite } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import {
  PRIMER_GOLDEN_HYBRIDIZATION,
  PRIMER_GOLDEN_SEQUENCE,
  PRIMER_GOLDEN_TEMPLATE,
} from "../fixtures/primer-hybridization-golden";
import {
  PREVIEW_FLANK_BASES,
  PREVIEW_ROW_MARGIN,
  planPrimerHybridizationPreview,
  windowDocumentBase,
  type PrimerHybridizationPreviewPlan,
  type PrimerHybridizationPreviewWindowState,
} from "../../src/renderer/src/primer-preview-model";

/** The measured panel width the dialog reports at both test window sizes. */
const PANEL_WIDTH = 812;
/** A panel narrow enough that the 19-base annealed region cannot fit one row. */
const NARROW_PANEL_WIDTH = 200;

function dnaDocument(
  residues: string = PRIMER_GOLDEN_TEMPLATE,
  topology: MoleculeDocument["topology"] = "linear",
  features: readonly Feature[] = [],
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-hybridization-preview",
    revision: 7,
    name: "pGolden",
    molecule: "dna",
    topology,
    strandedness: "double",
    residues,
    features,
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function feature(id: string, location: Feature["location"]): Feature {
  return {
    id,
    name: id,
    type: "misc_feature",
    strand: "forward",
    location,
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function goldenSite(overrides: Partial<PrimerHybridizationSite> = {}): PrimerHybridizationSite {
  const base = PRIMER_GOLDEN_HYBRIDIZATION.sites[0];
  if (base === undefined) throw new Error("the golden fixture lost its site");
  return { ...base, ...overrides };
}

function outputFor(
  primer: string,
  sites: readonly PrimerHybridizationSite[],
): PrimerHybridizationOutput {
  return {
    primer,
    length: primer.length,
    gcPercent: 50,
    sites,
    preferredSiteMatched: true,
  };
}

/** A top-strand footprint that crosses the origin of the 60-base template. */
function wrappedSite(): PrimerHybridizationSite {
  const footprint = PRIMER_GOLDEN_TEMPLATE.slice(55) + PRIMER_GOLDEN_TEMPLATE.slice(0, 4);
  const extension = "CAGTCAGAATT";
  return {
    start: 55,
    end: 4,
    strand: 1,
    annealedSequence: footprint,
    annealedLength: footprint.length,
    extensionSequence: extension,
    extensionLength: extension.length,
    footprint,
    tmCelsius: null,
    tmStatus: "unknown",
    mismatches: [],
    preferred: false,
  };
}

/** The same wrapped footprint seen by a reverse primer on the bottom strand. */
function wrappedReverseSite(): PrimerHybridizationSite {
  const forward = wrappedSite();
  const annealedSequence = reverseComplement(forward.footprint);
  return { ...forward, strand: -1, annealedSequence };
}

function plan(
  document: MoleculeDocument | null,
  hybridization: PrimerHybridizationOutput | null,
  siteIndex: number | null = 0,
  availableWidth: number = PANEL_WIDTH,
): PrimerHybridizationPreviewPlan {
  return planPrimerHybridizationPreview({ document, hybridization, siteIndex, availableWidth });
}

function windowPlan(value: PrimerHybridizationPreviewPlan): PrimerHybridizationPreviewWindowState {
  if (value.kind !== "window") throw new Error(`${value.kind}: ${value.reason}`);
  return value;
}

describe("primer hybridization preview: extension-aware primer layout", () => {
  it("splits the golden 30-mer into an 11-base 5' extension and a 19-base annealing region", () => {
    const result = windowPlan(plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION));
    const primer = result.site.primer;

    expect(primer.fullSequence).toBe(PRIMER_GOLDEN_SEQUENCE);
    expect(primer.fullLength).toBe(30);
    expect(primer.extension).toEqual({ start: 0, end: 11, sequence: "CAGTCAGAATT" });
    expect(primer.annealing).toEqual({
      start: 11,
      end: 30,
      sequence: "CATGGTGAGCAAGGGCGAG",
    });
    expect(primer.extension.end).toBe(primer.annealing.start);
    expect(primer.extension.sequence.length + primer.annealing.sequence.length).toBe(
      primer.fullLength,
    );
    expect(primer.footprintSequence).toBe("CATGGTGAGCAAGGGCGAG");
    expect(primer.strand).toBe(1);
    expect(primer.strandLabel).toBe("top strand (+)");
    expect(primer.direction).toBe("forward");
    expect(primer.tmCelsius).toBeCloseTo(59.63, 2);
    expect(primer.gcPercent).toBeCloseTo(53.33, 2);
  });

  it("maps the golden footprint to original and window coordinates", () => {
    const result = windowPlan(plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION));

    expect(result.site.siteIndex).toBe(0);
    expect(result.site.ordinal).toBe(1);
    expect(result.site.total).toBe(1);
    expect(result.site.preferred).toBe(true);
    expect(result.site.footprint).toEqual({
      start: 21,
      end: 40,
      label: "22–40",
      wraps: false,
    });
    expect(result.site.localFootprint).toEqual({
      start: 21,
      end: 40,
      label: "22–40",
      wraps: false,
    });
    expect(result.window.topology).toBe("linear");
    expect(result.window.start).toBe(0);
    expect(result.window.length).toBe(60);
    expect(result.window.documentLength).toBe(60);
    expect(result.window.residues).toBe(PRIMER_GOLDEN_TEMPLATE);
    expect(result.window.wraps).toBe(false);
    expect(result.window.label).toBe("1–60");
    expect(result.window.flankLeft).toBe(21);
    expect(result.window.flankRight).toBe(20);
    expect(result.window.charWidth).toBe(12);
    expect(result.window.bpsPerRow).toBe(63);
    expect(result.window.rows).toBe(1);
    expect(result.limitations).toEqual([]);
    expect(result.drawable).toBe(true);
  });

  it("aligns a bottom-strand site by its top-strand footprint", () => {
    const reverse = goldenSite({
      strand: -1,
      annealedSequence: "CTCGCCCTTGCTCACCATG",
    });
    const result = windowPlan(
      plan(dnaDocument(), outputFor("CAGTCAGAATTCATGGTGAGCAAGGGCGAG", [reverse])),
    );

    expect(result.site.primer.strand).toBe(-1);
    expect(result.site.primer.strandLabel).toBe("bottom strand (−)");
    expect(result.site.primer.direction).toBe("reverse");
    expect(result.site.primer.extension).toEqual({
      start: 0,
      end: 11,
      sequence: "CAGTCAGAATT",
    });
    expect(result.site.primer.annealing).toEqual({
      start: 11,
      end: 30,
      sequence: "CTCGCCCTTGCTCACCATG",
    });
    expect(result.site.primer.footprintSequence).toBe("CATGGTGAGCAAGGGCGAG");
    expect(result.site.footprint).toEqual({
      start: 21,
      end: 40,
      label: "22–40",
      wraps: false,
    });
    expect(result.site.localFootprint).toEqual({
      start: 21,
      end: 40,
      label: "22–40",
      wraps: false,
    });
    expect(result.window.residues.slice(21, 40)).toBe("CATGGTGAGCAAGGGCGAG");
  });

  it("chooses the requested site ordinal from the published list", () => {
    const second = goldenSite({
      start: 45,
      end: 59,
      annealedLength: 14,
      annealedSequence: PRIMER_GOLDEN_TEMPLATE.slice(45, 59),
      extensionSequence: "",
      extensionLength: 0,
      footprint: PRIMER_GOLDEN_TEMPLATE.slice(45, 59),
      preferred: false,
    });
    const result = windowPlan(
      plan(dnaDocument(), outputFor(PRIMER_GOLDEN_SEQUENCE, [goldenSite(), second]), 1),
    );

    expect(result.site.siteIndex).toBe(1);
    expect(result.site.ordinal).toBe(2);
    expect(result.site.total).toBe(2);
    expect(result.site.footprint.start).toBe(45);
    expect(result.site.localFootprint.start).toBe(45);
    expect(result.window.start).toBe(0);

    const unchosen = plan(
      dnaDocument(),
      outputFor(PRIMER_GOLDEN_SEQUENCE, [goldenSite(), second]),
      null,
    );
    expect(unchosen.kind).toBe("empty");
    if (unchosen.kind === "empty") {
      expect(unchosen.code).toBe("preview.no-site-chosen");
      expect(unchosen.reason).toContain("2 exact sites");
    }
  });

  it("fills a wide panel with context instead of leaving empty space to the right", () => {
    // Ten copies of the template leave the window free to grow past the
    // 36-base flank target, and an interior site keeps both flanks available,
    // so the panel width, not the template edge, sets the fit.
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE.repeat(10));
    const interior = outputFor(PRIMER_GOLDEN_SEQUENCE, [goldenSite({ start: 200, end: 219 })]);
    const result = windowPlan(plan(document, interior, 0, 1600));
    const usable = 1600 - PREVIEW_ROW_MARGIN;
    const drawn = result.window.length * result.window.charWidth;

    // The row is full: less than two bases of slack remain on the right.
    expect(usable - drawn).toBeGreaterThanOrEqual(0);
    expect(usable - drawn).toBeLessThan(2 * result.window.charWidth);
    // The bases stop widening at 12 px; the flank grows beyond that.
    expect(result.window.charWidth).toBe(12);
    expect(result.window.flankLeft).toBeGreaterThanOrEqual(PREVIEW_FLANK_BASES);
    expect(result.window.flankRight).toBeGreaterThanOrEqual(PREVIEW_FLANK_BASES);
    expect(result.window.rows).toBe(1);
  });

  it("keeps a filled row on one row when the width divides just under an integer", () => {
    // At a 668 px panel the measured row is 618 px and the fit is 60 bases at
    // 10.3 px. Binary rounding makes 618 / 10.3 fall just below 60, so a naive
    // width would let OVE wrap the last base onto a second row.
    const footprint = PRIMER_GOLDEN_TEMPLATE.slice(200, 220);
    const site = goldenSite({
      start: 200,
      end: 220,
      annealedLength: 20,
      annealedSequence: footprint,
      extensionLength: 0,
      extensionSequence: "",
      footprint,
      tmCelsius: null,
    });
    const result = windowPlan(
      plan(dnaDocument(PRIMER_GOLDEN_TEMPLATE.repeat(10)), outputFor(footprint, [site]), 0, 668),
    );
    const usable = 668 - PREVIEW_ROW_MARGIN;

    expect(result.window.rows).toBe(1);
    expect(result.window.length * result.window.charWidth).toBeLessThanOrEqual(usable);
    // RowView floors its bases per row from the same width; the row must hold
    // the whole window at that integer capacity.
    expect(Math.floor(usable / result.window.charWidth)).toBeGreaterThanOrEqual(
      result.window.length,
    );
  });

  it("wraps the primer across rows when the panel is narrow", () => {
    const result = windowPlan(
      plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION, 0, NARROW_PANEL_WIDTH),
    );

    expect(result.window.start).toBe(21);
    expect(result.window.length).toBe(19);
    expect(result.window.charWidth).toBe(9);
    expect(result.window.bpsPerRow).toBe(16);
    expect(result.window.rows).toBe(2);
    expect(result.window.flankLeft).toBe(0);
    expect(result.window.flankRight).toBe(0);
    expect(result.site.localFootprint).toEqual({
      start: 0,
      end: 19,
      label: "1–19",
      wraps: false,
    });
  });
});

describe("primer hybridization preview: circular origin", () => {
  const wrapped = wrappedSite();
  const wrappedOutput = outputFor(wrapped.extensionSequence + wrapped.footprint, [wrapped]);

  it("normalises a wrapped footprint into one contiguous window and keeps its bounds", () => {
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular");
    const result = windowPlan(plan(document, wrappedOutput));

    expect(result.site.footprint).toEqual({
      start: 55,
      end: 4,
      label: "56–60 + 1–4",
      wraps: true,
    });
    expect(result.site.localFootprint).toEqual({
      start: 25,
      end: 34,
      label: "26–34",
      wraps: false,
    });
    expect(result.window.start).toBe(30);
    expect(result.window.wraps).toBe(true);
    expect(result.window.length).toBe(60);
    expect(result.window.residues.slice(25, 34)).toBe(wrapped.footprint);
    expect(result.window.flankLeft).toBe(25);
    expect(result.window.flankRight).toBe(26);

    // The normalized run is drawn; the origin falls inside it at window base 31.
    expect(result.window.originLocalIndex).toBe(30);
    expect(result.limitations).toEqual([]);
    expect(result.drawable).toBe(true);

    // The open document is still the same value.
    expect(document.revision).toBe(7);
    expect(document.residues).toBe(PRIMER_GOLDEN_TEMPLATE);
    expect(document.primers).toHaveLength(0);
  });

  it("draws the wrapped footprint and marks the origin without shifting a coordinate", () => {
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular");
    const result = windowPlan(plan(document, wrappedOutput));
    const footprint = result.site.footprint;
    const local = result.site.localFootprint;

    // The normalized run is drawable; the origin is a visible marker inside it.
    expect(result.drawable).toBe(true);
    expect(result.limitations).toEqual([]);
    expect(result.window.originLocalIndex).toBe(30);

    // The document span names both sides of the origin and is never rewritten as
    // a single increasing span.
    expect(footprint).toEqual({ start: 55, end: 4, label: "56–60 + 1–4", wraps: true });
    // The window span is contiguous, and its numbers are window bases.
    expect(local).toEqual({ start: 25, end: 34, label: "26–34", wraps: false });
    expect(local.label).not.toBe(footprint.label);

    // The window bases are the real contiguous footprint, and mapping their first
    // and last base returns the document coordinates the science result reported.
    expect(result.window.residues.slice(local.start, local.end)).toBe(wrapped.footprint);
    expect(windowDocumentBase(result.window, local.start)).toBe(footprint.start);
    expect(windowDocumentBase(result.window, local.end - 1)).toBe(3);
    // No locally shifted number: the last document base is the physics result's
    // last base, not the window base before it.
    expect(windowDocumentBase(result.window, local.end)).toBe(4);
    expect(result.window.residues[local.end]).toBe(PRIMER_GOLDEN_TEMPLATE[4]);
    // The marker's local index is document base 0.
    expect(windowDocumentBase(result.window, result.window.originLocalIndex ?? -1)).toBe(0);
  });

  it("applies the same wrap rule to a bottom-strand site with its own strand label", () => {
    const reverse = wrappedReverseSite();
    const primer = `${reverse.extensionSequence}${reverse.annealedSequence}`;
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular");
    const result = windowPlan(plan(document, outputFor(primer, [reverse])));

    expect(result.site.primer.strand).toBe(-1);
    expect(result.site.primer.direction).toBe("reverse");
    expect(result.site.primer.strandLabel).toBe("bottom strand (−)");
    // The top-strand footprint is the same run of document bases either way.
    expect(result.site.footprint).toEqual({
      start: 55,
      end: 4,
      label: "56–60 + 1–4",
      wraps: true,
    });
    expect(result.site.primer.footprintSequence).toBe(wrapped.footprint);
    expect(result.site.primer.annealing.sequence).toBe(reverse.annealedSequence);
    expect(result.site.primer.annealing.sequence).toBe(reverseComplement(wrapped.footprint));
    // The split still accounts for the whole oligo, 5' extension first.
    expect(result.site.primer.extension.end + reverse.annealedLength).toBe(primer.length);

    // The same contiguous window footprint and the same honest document mapping.
    expect(result.site.localFootprint).toEqual({
      start: 25,
      end: 34,
      label: "26–34",
      wraps: false,
    });
    expect(result.window.residues.slice(25, 34)).toBe(wrapped.footprint);
    expect(windowDocumentBase(result.window, 25)).toBe(55);
    expect(windowDocumentBase(result.window, 33)).toBe(3);

    expect(result.drawable).toBe(true);
    expect(result.limitations).toEqual([]);
    expect(result.window.originLocalIndex).toBe(30);
  });

  it("maps window-local bases to document bases at the start, the last base and across the origin", () => {
    const full = windowPlan(plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION));
    expect(full.window.start).toBe(0);
    expect(windowDocumentBase(full.window, 0)).toBe(0);
    expect(windowDocumentBase(full.window, full.window.length - 1)).toBe(59);

    const offset = windowPlan(
      plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION, 0, NARROW_PANEL_WIDTH),
    );
    expect(offset.window.start).toBe(21);
    expect(windowDocumentBase(offset.window, 0)).toBe(21);
    expect(windowDocumentBase(offset.window, offset.window.length - 1)).toBe(39);

    const wrappedDocument = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular");
    const wrappedPlan = windowPlan(plan(wrappedDocument, wrappedOutput));
    expect(wrappedPlan.window.wraps).toBe(true);
    expect(wrappedPlan.window.start).toBe(30);
    expect(windowDocumentBase(wrappedPlan.window, 0)).toBe(30);
    expect(windowDocumentBase(wrappedPlan.window, 29)).toBe(59);
    // Window base 30 is the molecule's first base, not a number past its end.
    expect(windowDocumentBase(wrappedPlan.window, 30)).toBe(0);
    expect(windowDocumentBase(wrappedPlan.window, wrappedPlan.window.length - 1)).toBe(29);
  });

  it("carries the document start of every sequence row", () => {
    const offset = windowPlan(
      plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION, 0, NARROW_PANEL_WIDTH),
    );

    expect(offset.window.rows).toBe(2);
    expect(offset.window.rowStarts).toEqual([21, 37]);
    expect(offset.window.rowStarts[0]).toBe(windowDocumentBase(offset.window, 0));
    expect(offset.window.rowStarts[1]).toBe(
      windowDocumentBase(offset.window, offset.window.bpsPerRow),
    );
  });

  it("splits a circular-wrap feature into window-local pieces", () => {
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular", [
      feature("wrap", {
        kind: "circular-wrap",
        segments: [
          { start: 55, end: 60 },
          { start: 0, end: 4 },
        ],
      }),
    ]);
    const result = windowPlan(plan(document, wrappedOutput));

    expect(result.window.features).toEqual([
      {
        id: "wrap",
        name: "wrap",
        type: "misc_feature",
        strand: "forward",
        start: 25,
        end: 30,
        clipped: false,
      },
      {
        id: "wrap",
        name: "wrap",
        type: "misc_feature",
        strand: "forward",
        start: 30,
        end: 34,
        clipped: false,
      },
    ]);
  });
});

describe("primer hybridization preview: features", () => {
  it("clips and remaps features instead of copying document coordinates", () => {
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "linear", [
      feature("straddle", { kind: "single", segments: [{ start: 15, end: 35 }] }),
      feature("before", { kind: "single", segments: [{ start: 0, end: 10 }] }),
      feature("after", { kind: "single", segments: [{ start: 55, end: 60 }] }),
    ]);
    const result = windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION, 0, NARROW_PANEL_WIDTH));

    expect(result.window.start).toBe(21);
    expect(result.window.features).toEqual([
      {
        id: "straddle",
        name: "straddle",
        type: "misc_feature",
        strand: "forward",
        start: 0,
        end: 14,
        clipped: true,
      },
    ]);
  });
});

describe("primer hybridization preview: dense windows", () => {
  /** A 400 bp template with a 30 bp site in the middle, away from either edge. */
  const DENSE_RESIDUES = "ACGT".repeat(100);
  const DENSE_SITE_START = 185;

  function denseSite(overrides: Partial<PrimerHybridizationSite> = {}): PrimerHybridizationSite {
    const footprint = DENSE_RESIDUES.slice(DENSE_SITE_START, DENSE_SITE_START + 30);
    return {
      start: DENSE_SITE_START,
      end: DENSE_SITE_START + 30,
      strand: 1,
      annealedSequence: footprint,
      annealedLength: footprint.length,
      extensionSequence: "",
      extensionLength: 0,
      footprint,
      tmCelsius: null,
      tmStatus: "unknown",
      mismatches: [],
      preferred: true,
      ...overrides,
    };
  }

  /** Five exact sites, so the chosen one has ordinals to state. */
  function denseOutput(): PrimerHybridizationOutput {
    const sites = Array.from({ length: 5 }, (_entry, index) => {
      const start = DENSE_SITE_START + index;
      const footprint = DENSE_RESIDUES.slice(start, start + 30);
      return denseSite({
        start,
        end: start + 30,
        footprint,
        annealedSequence: footprint,
        preferred: index === 3,
      });
    });
    const chosen = sites[3];
    if (chosen === undefined) throw new Error("the dense fixture lost its chosen site");
    return outputFor(chosen.annealedSequence, sites);
  }

  /**
   * Features wholly inside the plan's window: one base each, cycling over the
   * window positions, so the window carries 200 stacked annotations rather than a
   * comfortable handful. The window is read from the plan first so the fixture
   * follows the panel's real geometry.
   */
  function denseFeatures(
    windowStart: number,
    windowLength: number,
    count: number,
  ): readonly Feature[] {
    return Array.from({ length: count }, (_entry, index) => {
      const start = windowStart + (index % windowLength);
      return feature(`dense-${String(index).padStart(3, "0")}`, {
        kind: "single",
        segments: [{ start, end: start + 1 }],
      });
    });
  }

  it("renders 200 in-window features once, keeps the chosen site and stays fast", () => {
    const geometry = windowPlan(plan(dnaDocument(DENSE_RESIDUES), denseOutput(), 3));
    const document = dnaDocument(
      DENSE_RESIDUES,
      "linear",
      denseFeatures(geometry.window.start, geometry.window.length, 200),
    );

    const startedAt = performance.now();
    const result = windowPlan(plan(document, denseOutput(), 3));
    const elapsedMs = performance.now() - startedAt;
    console.info(
      `dense window plan: ${String(result.window.features.length)} features in ` +
        `${String(result.window.length)} bp built in ${elapsedMs.toFixed(3)} ms`,
    );

    expect(result.window.features).toHaveLength(200);
    expect(new Set(result.window.features.map((entry) => entry.id)).size).toBe(200);
    for (const entry of result.window.features) {
      expect(entry.start).toBeGreaterThanOrEqual(0);
      expect(entry.end).toBeLessThanOrEqual(result.window.length);
      expect(entry.end).toBe(entry.start + 1);
      expect(entry.clipped).toBe(false);
    }

    // The chosen site is identifiable by its own counts.
    expect(result.site.siteIndex).toBe(3);
    expect(result.site.ordinal).toBe(4);
    expect(result.site.total).toBe(5);
    expect(result.site.localFootprint.start).toBe(DENSE_SITE_START + 3 - result.window.start);

    // A single call is far below the frame budget this preview has to fit in.
    expect(elapsedMs).toBeLessThan(500);
  });

  it("builds the same dense window in a bounded time across repeated calls", () => {
    const geometry = windowPlan(plan(dnaDocument(DENSE_RESIDUES), denseOutput(), 3));
    const document = dnaDocument(
      DENSE_RESIDUES,
      "linear",
      denseFeatures(geometry.window.start, geometry.window.length, 200),
    );
    const hybridization = denseOutput();

    const startedAt = performance.now();
    for (let call = 0; call < 20; call += 1) {
      windowPlan(plan(document, hybridization, 3));
    }
    const perCallMs = (performance.now() - startedAt) / 20;
    console.info(`dense window plan: ${perCallMs.toFixed(3)} ms per call over 20 calls`);
    expect(perCallMs).toBeLessThan(100);
  });
});

describe("primer hybridization preview: explicit states", () => {
  it("reports loading while the hybridization result is null", () => {
    const result = plan(dnaDocument(), null);

    expect(result.kind).toBe("loading");
    if (result.kind === "loading") {
      expect(result.code).toBe("preview.analysis-running");
      expect(result.reason).toContain("Checking the primer");
    }
  });

  it("reports empty for a missing document or an empty site list", () => {
    const noDocument = plan(null, PRIMER_GOLDEN_HYBRIDIZATION);
    expect(noDocument.kind).toBe("empty");
    if (noDocument.kind === "empty") {
      expect(noDocument.code).toBe("preview.no-document");
    }

    const noSites = plan(dnaDocument(), outputFor(PRIMER_GOLDEN_SEQUENCE, []));
    expect(noSites.kind).toBe("empty");
    if (noSites.kind === "empty") {
      expect(noSites.code).toBe("preview.no-sites");
      expect(noSites.reason).toContain("no exact site");
    }
  });

  it("refuses a non-DNA document as unsupported", () => {
    const rna: MoleculeDocument = { ...dnaDocument(), molecule: "rna" };
    const result = plan(rna, PRIMER_GOLDEN_HYBRIDIZATION);

    expect(result.kind).toBe("unsupported");
    if (result.kind === "unsupported") {
      expect(result.code).toBe("preview.unsupported-molecule");
      expect(result.reason).toContain("pGolden is RNA");
    }
  });

  it("refuses unusable spans, widths and site indexes by name", () => {
    const outside = plan(
      dnaDocument(),
      outputFor(PRIMER_GOLDEN_SEQUENCE, [goldenSite({ start: 55, end: 70 })]),
    );
    expect(outside.kind).toBe("refused");
    if (outside.kind === "refused") expect(outside.code).toBe("preview.site-out-of-range");

    const zero = plan(
      dnaDocument(),
      outputFor(PRIMER_GOLDEN_SEQUENCE, [goldenSite({ start: 10, end: 10 })]),
    );
    expect(zero.kind).toBe("refused");
    if (zero.kind === "refused") expect(zero.code).toBe("preview.site-zero-length");

    const reversed = plan(
      dnaDocument(),
      outputFor(PRIMER_GOLDEN_SEQUENCE, [goldenSite({ start: 20, end: 10 })]),
    );
    expect(reversed.kind).toBe("refused");
    if (reversed.kind === "refused") {
      expect(reversed.code).toBe("preview.site-reversed-linear");
    }

    const tooLong = plan(
      dnaDocument("A".repeat(500)),
      outputFor(PRIMER_GOLDEN_SEQUENCE, [goldenSite({ start: 0, end: 401 })]),
    );
    expect(tooLong.kind).toBe("refused");
    if (tooLong.kind === "refused") expect(tooLong.code).toBe("preview.site-too-long");

    const noWidth = plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION, 0, 0);
    expect(noWidth.kind).toBe("refused");
    if (noWidth.kind === "refused") expect(noWidth.code).toBe("preview.invalid-width");

    const second = goldenSite({ start: 45, end: 59 });
    const invalidIndex = plan(
      dnaDocument(),
      outputFor(PRIMER_GOLDEN_SEQUENCE, [goldenSite(), second]),
      5,
    );
    expect(invalidIndex.kind).toBe("refused");
    if (invalidIndex.kind === "refused") {
      expect(invalidIndex.code).toBe("preview.site-index-invalid");
    }
  });

  it("does not mutate the open document while planning", () => {
    const document = dnaDocument();
    const features = document.features;

    windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION));

    expect(document.revision).toBe(7);
    expect(document.residues).toBe(PRIMER_GOLDEN_TEMPLATE);
    expect(document.features).toBe(features);
    expect(document.primers).toHaveLength(0);
  });
});
