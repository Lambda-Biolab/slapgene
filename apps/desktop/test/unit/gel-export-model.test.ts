import type { GelDocument } from "@slapgene/core";
import { describe, expect, it } from "vitest";
import {
  GEL_FRAGMENT_FILE_SUFFIX,
  GEL_FRAGMENT_LIST_COLUMNS,
  buildGelFragmentList,
  gelLaneTopologyLabel,
  suggestedGelFragmentFileName,
} from "../../src/renderer/src/gel-export-model";
import { gelCollectionLayout, type GelCollectionSuccess } from "../../src/renderer/src/gel-model";

/**
 * The export reads the outcome the gel view already computed and the drawn
 * layout. These fixtures therefore go through the real `gelCollectionLayout`
 * rather than hand-built layout objects, so lane order and band data are exactly
 * what the view renders.
 */
const OUTCOME: GelCollectionSuccess = {
  ok: true,
  lanes: [
    {
      id: "lane-sample-1",
      label: "pGEL",
      bands: [
        { size: 21, position: 0.94, topology: "linear" },
        { size: 2665, position: 0.12, topology: "linear" },
      ],
      spans: [
        { start: 0, end: 21 },
        { start: 21, end: 2686 },
      ],
      fragments: [],
      siteCount: 2,
      topology: "linear",
    },
    {
      id: "lane-sample-2",
      label: "pGEL digest",
      bands: [{ size: 1594, position: 0.31, topology: "linear" }],
      spans: [{ start: 100, end: 1694 }],
      fragments: [],
      siteCount: 1,
      topology: "linear",
    },
  ],
  ladder: {
    name: "1 kb DNA Ladder",
    bands: [
      { size: 5000, position: 0.2, topology: "linear" },
      { size: 10000, position: 0.02, topology: "linear" },
    ],
  },
};

function gelDocument(): GelDocument {
  return {
    schemaVersion: 1,
    kind: "gel",
    documentId: "gel-1",
    revision: 0,
    name: "Gel 1",
    lanes: [
      {
        id: "lane-marker",
        kind: "marker",
        label: "1 kb DNA Ladder",
        source: null,
        mode: "uncut",
        enzymes: [],
      },
      {
        id: "lane-sample-1",
        kind: "sample",
        label: "pGEL",
        source: { name: "pUC19", residues: "ACGT", topology: "circular" },
        mode: "digest",
        enzymes: ["EcoRI", "BamHI"],
      },
      {
        id: "lane-sample-2",
        kind: "sample",
        label: "pGEL digest",
        source: { name: "pUC19 copy", residues: "ACGT", topology: "circular" },
        mode: "uncut",
        enzymes: [],
      },
    ],
    markerLadderId: "1 kb DNA Ladder",
    agarosePercent: 1,
    buffer: "TBE",
  };
}

function rowsOf(outcome: GelCollectionSuccess, markerPosition = 0): string[][] {
  const built = buildGelFragmentList(gelDocument(), gelCollectionLayout(outcome, markerPosition));
  if (!built.ok) throw new Error(`expected a plan, got ${built.code}: ${built.message}`);
  return built.plan.rows.map((row) => [...row]);
}

describe("buildGelFragmentList", () => {
  it("writes the six columns in the declared order with one header", () => {
    const built = buildGelFragmentList(gelDocument(), gelCollectionLayout(OUTCOME, 0));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.columns).toEqual([
      "Lane",
      "Source",
      "Enzyme(s)",
      "Mode",
      "Fragment (bp)",
      "Topology",
    ]);
    expect(built.plan.columns).toEqual([...GEL_FRAGMENT_LIST_COLUMNS]);
    const lines = built.plan.text.split("\n");
    expect(lines[0]).toBe("Lane\tSource\tEnzyme(s)\tMode\tFragment (bp)\tTopology");
    expect(lines).toHaveLength(built.plan.rowCount + 2);
  });

  it("starts with the marker lane and then follows the drawn lane order", () => {
    const rows = rowsOf(OUTCOME, 0);
    expect(rows.map((row) => row[0])).toEqual([
      "1 kb DNA Ladder",
      "1 kb DNA Ladder",
      "pGEL",
      "pGEL",
      "pGEL digest",
    ]);
    // A moved marker keeps its drawn position: the list is the figure, not a
    // fixed marker-first sort.
    const moved = rowsOf(OUTCOME, 2);
    expect(moved.map((row) => row[0])).toEqual([
      "pGEL",
      "pGEL",
      "pGEL digest",
      "1 kb DNA Ladder",
      "1 kb DNA Ladder",
    ]);
  });

  it("orders each lane's fragments by descending size", () => {
    const rows = rowsOf(OUTCOME, 0);
    expect(rows.slice(0, 2).map((row) => row[4])).toEqual(["10,000", "5,000"]);
    expect(rows.slice(2, 4).map((row) => row[4])).toEqual(["2,665", "21"]);
    // The outcome lists the small band first, so this proves the export sorts
    // rather than copying the simulation order.
    expect(OUTCOME.lanes[0]?.bands.map((band) => band.size)).toEqual([21, 2665]);
  });

  it("uses the labels and formatters the view shows", () => {
    const rows = rowsOf(OUTCOME, 0);
    expect(rows[0]).toEqual(["1 kb DNA Ladder", "", "", "Uncut", "10,000", ""]);
    expect(rows[2]).toEqual([
      "pGEL",
      "pUC19",
      "EcoRI, BamHI",
      "Digest",
      "2,665",
      "Circular source",
    ]);
    expect(rows[4]).toEqual(["pGEL digest", "pUC19 copy", "", "Uncut", "1,594", "Supercoiled"]);
    // The number cell is the fragment table's formatter, not a raw String().
    expect(rows[2]?.[4]).toBe((2665).toLocaleString("en-US"));
  });

  it("names the topology exactly as the lane rows do", () => {
    const base = {
      id: "lane",
      kind: "sample" as const,
      label: "lane",
      source: { name: "src", residues: "ACGT", topology: "circular" as const },
      enzymes: [],
    };
    expect(gelLaneTopologyLabel({ ...base, mode: "uncut" })).toBe("Supercoiled");
    expect(gelLaneTopologyLabel({ ...base, mode: "digest", enzymes: ["EcoRI"] })).toBe(
      "Circular source",
    );
    expect(
      gelLaneTopologyLabel({
        ...base,
        mode: "digest",
        enzymes: ["EcoRI"],
        source: { name: "src", residues: "ACGT", topology: "linear" },
      }),
    ).toBe("Linear source");
    expect(
      gelLaneTopologyLabel({
        id: "marker",
        kind: "marker",
        label: "ladder",
        source: null,
        mode: "uncut",
        enzymes: [],
      }),
    ).toBeNull();
  });

  it("refuses an absent outcome by name", () => {
    const built = buildGelFragmentList(gelDocument(), null);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.code).toBe("gel-export.no-outcome");
    expect(built.message).toContain("no computed");
  });

  it("refuses an outcome with no fragments by name", () => {
    const empty: GelCollectionSuccess = {
      ok: true,
      lanes: [
        {
          id: "lane-sample-1",
          label: "pGEL",
          bands: [],
          spans: [],
          fragments: [],
          siteCount: 0,
          topology: "linear",
        },
      ],
      ladder: { name: "1 kb DNA Ladder", bands: [] },
    };
    const built = buildGelFragmentList(gelDocument(), gelCollectionLayout(empty, 0));
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.code).toBe("gel-export.no-fragments");
    expect(built.message).toContain("no fragments");
  });

  it("writes one line per row, tab-separated, CR-free and newline-terminated", () => {
    const built = buildGelFragmentList(gelDocument(), gelCollectionLayout(OUTCOME, 0));
    if (!built.ok) throw new Error(built.message);
    expect(built.plan.text.endsWith("\n")).toBe(true);
    expect(built.plan.text.endsWith("\n\n")).toBe(false);
    expect(built.plan.text).not.toContain("\r");
    expect(built.plan.rowCount).toBe(5);
    for (const line of built.plan.text.split("\n").slice(0, -1)) {
      expect(line.split("\t")).toHaveLength(6);
    }
  });

  it("replaces a tab or line break inside a cell with one space", () => {
    const withTab: GelCollectionSuccess = {
      ...OUTCOME,
      lanes: OUTCOME.lanes.map((lane) =>
        lane.id === "lane-sample-2" ? { ...lane, label: "pGEL\tcopy\n2" } : lane,
      ),
    };
    const built = buildGelFragmentList(gelDocument(), gelCollectionLayout(withTab, 0));
    if (!built.ok) throw new Error(built.message);
    expect(built.plan.text).toContain("pGEL copy 2\tpUC19 copy");
    expect(built.plan.text.split("\n")).toHaveLength(7);
  });

  it("suggests the sanitised gel name plus the fragments suffix", () => {
    expect(suggestedGelFragmentFileName("Gel 1")).toBe(`Gel_1${GEL_FRAGMENT_FILE_SUFFIX}`);
    expect(suggestedGelFragmentFileName("Gel 1")).toBe("Gel_1 fragments.tsv");
    // An empty or punctuation-only name falls back to `gel`, never a bare
    // leading space.
    expect(suggestedGelFragmentFileName("")).toBe("gel fragments.tsv");
    expect(suggestedGelFragmentFileName("   ")).toBe("gel fragments.tsv");
    const long = suggestedGelFragmentFileName("A".repeat(400));
    expect(long.endsWith(GEL_FRAGMENT_FILE_SUFFIX)).toBe(true);
    expect(long.length).toBe(255);
    const built = buildGelFragmentList(gelDocument(), gelCollectionLayout(OUTCOME, 0));
    if (!built.ok) throw new Error(built.message);
    expect(built.plan.suggestedFileName).toBe("Gel_1 fragments.tsv");
  });

  it("does not mutate the document or the layout", () => {
    const document = gelDocument();
    const layout = gelCollectionLayout(OUTCOME, 1);
    const documentBefore = structuredClone(document);
    const layoutBefore = structuredClone(layout);
    buildGelFragmentList(document, layout);
    expect(document).toEqual(documentBefore);
    expect(layout).toEqual(layoutBefore);
  });
});
