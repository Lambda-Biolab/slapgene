import type { MoleculeDocument } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import {
  analysePrimerSequence,
  type PrimerBindingCandidate,
  type PrimerSequenceAnalysis,
} from "../../src/renderer/src/primer-edit-model";
import {
  PREVIEW_FLANK_BASES,
  PREVIEW_ROW_MARGIN,
  PREVIEW_MAX_WINDOW_BASES,
  PREVIEW_MIN_CHAR_WIDTH,
  PREVIEW_PREFERRED_CHAR_WIDTH,
  PREVIEW_PRIMER_ID,
  planPrimerBindingPreview,
  previewAriaLabel,
  previewSiteLabel,
  previewWindowDocument,
  type PrimerPreviewPlan,
  type PrimerPreviewWindow,
} from "../../src/renderer/src/primer-preview-model";

const ENGINE = createSlapGeneScienceEngine();

/** R5h `gc-balanced-300-bp`, the template the primer dialog spec uses. */
const TEMPLATE =
  "GGTAATCCAGCACAATTCGCGTGTGCTGTTAAATCGTACGACCCGCACCCATTTACACGCCCCTTAGAACTTTGAGCTATCGGAGTCAGTCGCGCCCGTTTAGATGGAAGAGTGTTGGGGACCTGACTGCTGAACAGTCGTTTGATAGACGCTTGGTTCGTACCCCAAGGGTTGTATACTTACCGGAAAAGTGACGTTACTCGCCAGGTGTTTCTTCGCGCCGACTATCAGCTGAGGTGAAATCCGGCGATAAATAACTAAACCGCGGCGTGATAATGGTCCCGCGATGAAATGTGGTAG";
const UNIQUE_PRIMER = "GGTAATCCAGCACAATTCGCG";
const TWO_SITE_PRIMER = "GACG";
const ABSENT_PRIMER = "AAAAAAAAAAAAAAAAAAAA";
const BOTTOM_PRIMER = "TGCG";
/** The measured panel width the dialog reports at both test window sizes. */
const PANEL_WIDTH = 812;

function dnaDocument(
  residues: string,
  topology: MoleculeDocument["topology"] = "linear",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-primer-preview",
    revision: 0,
    name: "pPreview",
    molecule: "dna",
    topology,
    strandedness: "double",
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

async function analyse(
  primer: string,
  document: MoleculeDocument = dnaDocument(TEMPLATE),
): Promise<PrimerSequenceAnalysis> {
  return analysePrimerSequence(ENGINE, document, primer);
}

function windowPlan(plan: PrimerPreviewPlan): PrimerPreviewWindow {
  if (plan.kind !== "window") throw new Error(`expected a window, got ${plan.reason}`);
  return plan.window;
}

function candidate(overrides: Partial<PrimerBindingCandidate> = {}): PrimerBindingCandidate {
  return {
    start: 0,
    end: 21,
    strand: 1,
    spanLabel: "1–21",
    strandLabel: "top strand (+)",
    directionLabel: "forward",
    primerSequence: UNIQUE_PRIMER,
    wholeSequence: UNIQUE_PRIMER,
    tailBases: "",
    annealedLength: UNIQUE_PRIMER.length,
    boundStrand: "0",
    footprint: UNIQUE_PRIMER,
    tm: 58.4,
    gcPercent: 52.4,
    mismatches: [],
    tmStatus: "evaluated",
    ...overrides,
  };
}

function syntheticAnalysis(site: PrimerBindingCandidate): PrimerSequenceAnalysis {
  return {
    ok: true,
    sequence: site.primerSequence,
    length: site.primerSequence.length,
    tm: site.tm,
    gcPercent: site.gcPercent,
    sites: [site],
  };
}

function planForSite(
  site: PrimerBindingCandidate,
  document: MoleculeDocument = dnaDocument(TEMPLATE),
): PrimerPreviewPlan {
  return planPrimerBindingPreview({
    document,
    sequenceChanged: true,
    analysis: syntheticAnalysis(site),
    siteIndex: 0,
    availableWidth: PANEL_WIDTH,
  });
}

describe("primer preview window geometry", () => {
  it("centres a middle site with the flank target on both sides", () => {
    const window = windowPlan(
      planForSite(candidate({ start: 100, end: 121, spanLabel: "101–121" })),
    );

    expect(PREVIEW_FLANK_BASES).toBe(36);
    expect(window.start).toBe(73);
    expect(window.length).toBe(75);
    expect(window.label).toBe("74–148");
    expect(window.wraps).toBe(false);
    expect(window.localStart).toBe(27);
    expect(window.localEnd).toBe(48);
    expect(window.flankLeft).toBe(27);
    expect(window.flankRight).toBe(27);
    expect(window.residues).toBe(TEMPLATE.slice(73, 148));
    expect(window.availableWidth).toBe(PANEL_WIDTH);
    // The fit fills the measured row; the leftover is under one base.
    expect(window.charWidth).toBe(10.16);
    expect(window.bpsPerRow).toBe(75);
    expect(window.charWidth * window.length).toBeCloseTo(PANEL_WIDTH - PREVIEW_ROW_MARGIN, 1);
    expect(window.rows).toBe(1);
  });

  it("keeps the whole site near the 5' end and keeps only the context that exists", () => {
    const window = windowPlan(planForSite(candidate({ start: 0, end: 21 })));

    expect(window.start).toBe(0);
    expect(window.length).toBe(75);
    expect(window.label).toBe("1–75");
    expect(window.localStart).toBe(0);
    expect(window.localEnd).toBe(21);
    expect(window.flankLeft).toBe(0);
    expect(window.flankRight).toBe(54);
    expect(window.residues).toBe(TEMPLATE.slice(0, 75));
  });

  it("keeps the whole site near the 3' end and shifts the window inward", () => {
    const window = windowPlan(
      planForSite(candidate({ start: 279, end: 300, spanLabel: "280–300" })),
    );

    expect(window.start).toBe(225);
    expect(window.length).toBe(75);
    expect(window.label).toBe("226–300");
    expect(window.localStart).toBe(54);
    expect(window.localEnd).toBe(75);
    expect(window.flankLeft).toBe(54);
    expect(window.flankRight).toBe(0);
    expect(window.residues).toBe(TEMPLATE.slice(225, 300));
  });

  it("cuts a circular window through the origin as one contiguous string", () => {
    const document = dnaDocument(TEMPLATE, "circular");
    const window = windowPlan(
      planForSite(candidate({ start: 5, end: 26, spanLabel: "6–26" }), document),
    );

    expect(window.start).toBe(278);
    expect(window.length).toBe(75);
    expect(window.wraps).toBe(true);
    expect(window.label).toBe("279–300 + 1–53");
    // 22 bases before the origin plus 53 after it, with no gap or repeat.
    expect(window.residues).toBe(TEMPLATE.slice(278) + TEMPLATE.slice(0, 53));
    expect(window.residues).toHaveLength(75);
    expect(window.localStart).toBe(27);
    expect(window.localEnd).toBe(48);
  });

  it("keeps a site at the circular origin centred across the cut", () => {
    const document = dnaDocument(TEMPLATE, "circular");
    const window = windowPlan(planForSite(candidate({ start: 0, end: 21 }), document));

    expect(window.start).toBe(273);
    expect(window.wraps).toBe(true);
    expect(window.label).toBe("274–300 + 1–48");
    expect(window.localStart).toBe(27);
    expect(window.localEnd).toBe(48);
    expect(window.flankLeft).toBe(27);
    expect(window.flankRight).toBe(27);
  });

  it("trims the flank so the window still fits one row in the measured panel", () => {
    const window = windowPlan(
      planForSite(candidate({ start: 100, end: 132, spanLabel: "101–132" })),
    );

    expect(window.charWidth).toBeCloseTo(PREVIEW_PREFERRED_CHAR_WIDTH, 1);
    expect(window.bpsPerRow).toBe(76);
    expect(window.length).toBe(76);
    expect(window.flankLeft).toBe(22);
    expect(window.flankRight).toBe(22);
    expect(window.rows).toBe(1);
    expect(window.start).toBe(78);
    expect(window.label).toBe("79–154");
  });

  it("reduces the type to keep a long primer on one row and wraps only past the floor", () => {
    const longPrimer = windowPlan(
      planForSite(candidate({ start: 100, end: 250, spanLabel: "101–250" })),
    );
    expect(longPrimer.charWidth).toBe(PREVIEW_MIN_CHAR_WIDTH);
    expect(longPrimer.bpsPerRow).toBe(84);
    expect(longPrimer.length).toBe(150);
    expect(longPrimer.flankLeft).toBe(0);
    expect(longPrimer.rows).toBe(2);
  });

  it("refuses a site longer than the window instead of drawing an unbounded view", () => {
    const document = dnaDocument("A".repeat(1_000));
    const plan = planForSite(
      candidate({
        start: 0,
        end: PREVIEW_MAX_WINDOW_BASES + 1,
        spanLabel: `1–${String(PREVIEW_MAX_WINDOW_BASES + 1)}`,
        primerSequence: "A".repeat(PREVIEW_MAX_WINDOW_BASES + 1),
      }),
      document,
    );

    expect(plan.kind).toBe("empty");
    if (plan.kind === "empty") {
      expect(plan.reason).toContain(`at most ${String(PREVIEW_MAX_WINDOW_BASES)} bp`);
    }
  });
});

describe("primer preview window projection", () => {
  it("shifts a bottom-strand site into window coordinates and keeps its strand", async () => {
    const document = dnaDocument(TEMPLATE);
    const analysis = await analyse(BOTTOM_PRIMER, document);
    if (!analysis.ok) throw new Error(analysis.message);
    const site = analysis.sites[0];
    if (site === undefined) throw new Error("no site");

    const window = windowPlan(
      planPrimerBindingPreview({
        document,
        sequenceChanged: true,
        analysis,
        siteIndex: 0,
        availableWidth: PANEL_WIDTH,
      }),
    );
    expect(window.start).toBe(7);
    expect(window.length).toBe(76);
    expect(window.label).toBe("8–83");
    expect(window.localStart).toBe(36);
    expect(window.localEnd).toBe(40);
    expect(window.residues).toBe(TEMPLATE.slice(7, 83));

    const preview = previewWindowDocument(document, window, null);
    expect(preview.residues).toBe(TEMPLATE.slice(7, 83));
    expect(preview.topology).toBe("linear");
    expect(preview.name).toContain("window 8–83");
    expect(preview.primers).toHaveLength(1);
    expect(preview.primers[0]).toMatchObject({
      id: PREVIEW_PRIMER_ID,
      sequence: BOTTOM_PRIMER,
      metadata: {
        snapgene: { bindingSite: { location: "36-39", boundStrand: "1" } },
      },
    });
  });

  it("adds only the candidate to a copy and leaves the document untouched", async () => {
    const document = dnaDocument(TEMPLATE);
    const analysis = await analyse(UNIQUE_PRIMER, document);
    if (!analysis.ok) throw new Error(analysis.message);
    const site = analysis.sites[0];
    if (site === undefined) throw new Error("no site");
    const window = windowPlan(
      planPrimerBindingPreview({
        document,
        sequenceChanged: true,
        analysis,
        siteIndex: 0,
        availableWidth: PANEL_WIDTH,
      }),
    );

    const preview = previewWindowDocument(document, window, "#3366cc");

    expect(preview).not.toBe(document);
    expect(preview.documentId).toBe("doc-primer-preview:preview-window");
    expect(preview.features).toEqual([]);
    expect(preview.translations).toEqual([]);
    expect(preview.primers).toHaveLength(1);
    expect(preview.primers[0]).toMatchObject({
      id: PREVIEW_PRIMER_ID,
      color: "#3366cc",
      metadata: {
        snapgene: { bindingSite: { location: "0-20", boundStrand: "0" } },
      },
    });
    // The open document is a value: no primer, revision or residue moved.
    expect(document.primers).toHaveLength(0);
    expect(document.revision).toBe(0);
    expect(document.topology).toBe("linear");
    expect(document.residues).toBe(TEMPLATE);
  });
});

describe("primer preview empty states", () => {
  it("uses the analysis refusal when the sequence has no exact site", async () => {
    const document = dnaDocument(TEMPLATE);
    const plan = planPrimerBindingPreview({
      document,
      sequenceChanged: true,
      analysis: await analyse(ABSENT_PRIMER, document),
      siteIndex: null,
      availableWidth: PANEL_WIDTH,
    });

    expect(plan.kind).toBe("empty");
    if (plan.kind !== "empty") return;
    expect(plan.reason).toContain("primer-edit.no-exact-site");
    expect(plan.reason).toContain(ABSENT_PRIMER);
  });

  it("asks for a choice when several sites exist and none is selected", async () => {
    const document = dnaDocument(TEMPLATE);
    const plan = planPrimerBindingPreview({
      document,
      sequenceChanged: true,
      analysis: await analyse(TWO_SITE_PRIMER, document),
      siteIndex: null,
      availableWidth: PANEL_WIDTH,
    });

    expect(plan.kind).toBe("empty");
    if (plan.kind === "empty") {
      expect(plan.reason).toContain("2 exact sites");
      expect(plan.reason).toContain("Choose one in the binding-site table");
    }
  });

  it("windows a selected site among several exact sites", async () => {
    const document = dnaDocument(TEMPLATE);
    const window = windowPlan(
      planPrimerBindingPreview({
        document,
        sequenceChanged: true,
        analysis: await analyse(TWO_SITE_PRIMER, document),
        siteIndex: 1,
        availableWidth: PANEL_WIDTH,
      }),
    );

    expect(window.ordinal).toBe(2);
    expect(window.total).toBe(2);
    expect(window.site.spanLabel).toBe("193–196");
    expect(window.localStart).toBe(36);
    expect(window.localEnd).toBe(40);
  });

  it("refuses a site that wraps the circular origin by name", () => {
    const document = dnaDocument("TTTAAAGGG", "circular");
    const plan = planForSite(
      candidate({
        start: 6,
        end: 3,
        spanLabel: "7–3",
        primerSequence: "GGGTTT",
        footprint: "GGGTTT",
        tm: null,
      }),
      document,
    );

    expect(plan.kind).toBe("empty");
    if (plan.kind === "empty") {
      expect(plan.reason).toContain("adapter.wrapped-primer-unsupported");
      expect(plan.reason).toContain("wraps the circular origin");
    }
  });

  it("refuses zero-length, out-of-range and reversed-linear spans", () => {
    const zero = planForSite(candidate({ start: 10, end: 10, spanLabel: "11–10" }));
    expect(zero.kind).toBe("empty");
    if (zero.kind === "empty") expect(zero.reason).toContain("zero-length span");

    const outside = planForSite(candidate({ start: 0, end: 301, spanLabel: "1–301" }));
    expect(outside.kind).toBe("empty");
    if (outside.kind === "empty") expect(outside.reason).toContain("outside the 300 bp");

    const reversed = planForSite(candidate({ start: 20, end: 10, spanLabel: "21–10" }));
    expect(reversed.kind).toBe("empty");
    if (reversed.kind === "empty") expect(reversed.reason).toContain("ends before it starts");
  });

  it("previews nothing for an unchanged sequence, a running check or no document", () => {
    const document = dnaDocument(TEMPLATE);
    for (const input of [
      {
        document,
        sequenceChanged: false,
        analysis: null,
        siteIndex: null,
        availableWidth: PANEL_WIDTH,
      },
      {
        document,
        sequenceChanged: true,
        analysis: null,
        siteIndex: null,
        availableWidth: PANEL_WIDTH,
      },
      {
        document: null,
        sequenceChanged: true,
        analysis: null,
        siteIndex: null,
        availableWidth: PANEL_WIDTH,
      },
    ]) {
      expect(planPrimerBindingPreview(input).kind).toBe("empty");
    }
  });
});

describe("primer preview wording", () => {
  it("names the true site span, document and window in the readout", async () => {
    const document = dnaDocument(TEMPLATE);
    const plan = planPrimerBindingPreview({
      document,
      sequenceChanged: true,
      analysis: await analyse(UNIQUE_PRIMER, document),
      siteIndex: 0,
      availableWidth: PANEL_WIDTH,
    });
    if (plan.kind !== "window") throw new Error(plan.reason);

    expect(previewSiteLabel(plan)).toBe("Window bases 1–75 of the 300 bp linear document");
    expect(previewAriaLabel(plan)).toBe(
      "Binding preview: 75 bp sequence window around selected site (1/1) 1–21 on the " +
        "top strand (+), forward primer, 21 bases; window bases 1–75 of the 300 bp " +
        "linear document.",
    );
  });

  it("labels a wrapped circular window with both pieces", () => {
    const document = dnaDocument(TEMPLATE, "circular");
    const plan = planForSite(candidate({ start: 5, end: 26, spanLabel: "6–26" }), document);
    if (plan.kind !== "window") throw new Error(plan.reason);

    expect(previewSiteLabel(plan)).toContain(
      "Window bases 279–300 + 1–53 of the 300 bp circular document",
    );
    expect(previewAriaLabel(plan)).toContain(
      "window bases 279–300 + 1–53 of the 300 bp circular document (crosses the origin)",
    );
  });
});
