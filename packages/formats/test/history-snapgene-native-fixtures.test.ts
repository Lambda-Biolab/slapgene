import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { HistoryEvent, HistoryGraph, HistoryState } from "@slapgene/core";
import { initWasmSync } from "lzma-wasm";
import { describe, expect, it } from "vitest";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { parseSnapGeneDna } from "../src/snapgene.js";

initWasmSync();

const SOURCE_CASE_ID = "HVWAVE-RF01-SYN-LINEAR-NOHISTORY";
const EDITED_CASE_ID = "HVWAVE-HV06-SYN-MANUAL-REPLACE-01";
const SOURCE_RESIDUES = "ACGT".repeat(6);
const EDITED_RESIDUES = "TCGTACGTACGTACGTACGTACGT";

interface ManifestFixture {
  readonly path?: unknown;
  readonly sha256?: unknown;
  readonly computed_sha256?: unknown;
  readonly hash_status?: unknown;
}

interface ManifestEntry {
  readonly case_id?: unknown;
  readonly fixture?: ManifestFixture;
}

interface VerifiedFixture {
  readonly bytes: Uint8Array;
}

const manifestPath = process.env.SLAPGENE_NATIVE_HISTORY_WAVE_MANIFEST?.trim() ?? "";
const manifestAvailable = manifestPath.length > 0;

function formatDiagnostics(
  diagnostics: readonly {
    readonly code: string;
    readonly path: string;
    readonly message: string;
  }[],
): string {
  return diagnostics.map((entry) => `${entry.code} at ${entry.path}: ${entry.message}`).join(" | ");
}

function manifestEntries(value: unknown): readonly ManifestEntry[] {
  if (typeof value !== "object" || value === null) {
    throw new Error("Native history fixture manifest root must be an object");
  }
  const entries = (value as { readonly entries?: unknown }).entries;
  if (!Array.isArray(entries)) {
    throw new Error("Native history fixture manifest entries must be an array");
  }
  return entries as readonly ManifestEntry[];
}

async function loadVerifiedFixture(
  caseId: string,
  source = manifestPath,
): Promise<VerifiedFixture> {
  const manifestText = await readFile(source, "utf8");
  const parsedManifest: unknown = JSON.parse(manifestText);
  const entry = manifestEntries(parsedManifest).find((candidate) => candidate.case_id === caseId);
  if (entry === undefined) {
    throw new Error(`Native history fixture manifest is missing case ${caseId}`);
  }
  const fixture = entry.fixture;
  if (fixture === undefined) {
    throw new Error(`Native history fixture manifest case ${caseId} has no fixture record`);
  }
  const fixturePath = fixture.path;
  const expectedSha256 = fixture.sha256;
  if (typeof fixturePath !== "string" || fixturePath.length === 0) {
    throw new Error(`Native history fixture manifest case ${caseId} has no fixture path`);
  }
  if (typeof expectedSha256 !== "string" || expectedSha256.length === 0) {
    throw new Error(`Native history fixture manifest case ${caseId} has no sha256`);
  }

  if (fixture.hash_status !== undefined) {
    expect(fixture.hash_status).toBe("verified");
  }
  if (fixture.computed_sha256 !== undefined) {
    expect(fixture.computed_sha256).toBe(expectedSha256);
  }

  const bytes = new Uint8Array(await readFile(fixturePath));
  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  expect(actualSha256, `sha256 mismatch for manifest case ${caseId}`).toBe(expectedSha256);
  return { bytes };
}

function parseFixture(bytes: Uint8Array, name: string) {
  const parsed = parseSnapGeneDna(bytes, { documentId: name, revision: 0, name });
  expect(parsed.ok, formatDiagnostics(parsed.diagnostics)).toBe(true);
  if (!parsed.ok) {
    throw new Error(
      `parseSnapGeneDna failed for ${name}: ${formatDiagnostics(parsed.diagnostics)}`,
    );
  }
  return parsed.value;
}

function expectUnavailableSnapshot(
  graph: HistoryGraph,
  stateId: string,
): Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "unavailable" }> {
  const state = graph.states.find((candidate) => candidate.stateId === stateId);
  if (state?.kind !== "snapshot" || state.availability !== "unavailable") {
    throw new Error(`expected unavailable snapshot state ${stateId}`);
  }
  return state;
}

function expectAvailableSnapshot(
  graph: HistoryGraph,
  stateId: string,
): Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "available" }> {
  const state = graph.states.find((candidate) => candidate.stateId === stateId);
  if (state?.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`expected available snapshot state ${stateId}`);
  }
  return state;
}

function expectEditedDerivativeGraph(
  graph: HistoryGraph,
  diagnostics: readonly {
    readonly code: string;
    readonly path: string;
    readonly severity: string;
  }[],
): void {
  expect(graph.events).toHaveLength(2);
  expect(graph.states).toHaveLength(2);
  const rootEvent = graph.events.find((event) => event.parents.length === 0);
  const currentEvent = graph.events.find((event) => event.parents.length === 1);
  expect(rootEvent?.operation.label).toBe("hv-wave-synthetic-linear-24bp-edit.dna");
  expect(rootEvent?.operation.execution.kind).toBe("unavailable");
  expect(currentEvent?.operation.label).toBe("replace");
  expect(rootEvent?.children).toEqual([currentEvent?.id]);
  expect(currentEvent?.parents).toEqual([rootEvent?.id]);
  expect(currentEvent?.inputs.map((input) => input.stateId)).toEqual(["snapgene:native:state:0"]);
  expect(graph.currentEventId).toBe(currentEvent?.id);
  expect(graph.currentStateId).toBe("snapgene:native:state:1");
  const rootState = expectUnavailableSnapshot(graph, "snapgene:native:state:0");
  expect(rootState.reason).toContain("leading type 29");
  expect(rootState.reason).toContain("without a complete document snapshot");
  expect("document" in rootState).toBe(false);
  const currentState = expectAvailableSnapshot(graph, "snapgene:native:state:1");
  expect(currentState.document.residues).toBe(EDITED_RESIDUES);
  expect(
    diagnostics.some(
      (entry) =>
        entry.code === "codec.history.native-snapshot-unavailable" &&
        entry.severity === "warning" &&
        entry.path === "$.history.tree.nodes[0]",
    ),
  ).toBe(true);
  expect(diagnostics.every((entry) => entry.severity === "warning")).toBe(true);
}

const DRIVE_MANIFEST_ENV_VARS = [
  "SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST",
  "SLAPGENE_DRIVE_NATIVE_FIXTURE_MANIFEST",
] as const;

function resolveDriveManifestPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  for (const name of DRIVE_MANIFEST_ENV_VARS) {
    const value = env[name]?.trim() ?? "";
    if (value.length > 0) return value;
  }
  return "";
}

const driveManifestPath = resolveDriveManifestPath();
const driveManifestAvailable = driveManifestPath.length > 0;

function expectRetainedParentLinks(graph: HistoryGraph): void {
  const byId = new Map(graph.events.map((event) => [event.id, event]));
  for (const event of graph.events) {
    for (const parentId of event.parents) {
      expect(byId.get(parentId)?.children).toContain(event.id);
    }
    for (const childId of event.children) {
      expect(byId.get(childId)?.parents).toContain(event.id);
    }
  }
}

function unavailableSnapshotStates(
  graph: HistoryGraph,
): readonly Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "unavailable" }
>[] {
  return graph.states.filter(
    (
      state,
    ): state is Extract<
      HistoryState,
      { readonly kind: "snapshot"; readonly availability: "unavailable" }
    > => state.kind === "snapshot" && state.availability === "unavailable",
  );
}

function eventLowercaseRanges(
  graph: HistoryGraph,
  eventId: string,
): readonly { readonly start: number; readonly end: number }[] {
  const event = graph.events.find((candidate) => candidate.id === eventId);
  const parameters = event?.operation.parameters as
    | {
        readonly snapgene?: {
          readonly lowercaseRanges?: readonly { readonly start: number; readonly end: number }[];
        };
      }
    | undefined;
  return parameters?.snapgene?.lowercaseRanges ?? [];
}

const importManifest = process.env.SLAPGENE_NATIVE_IMPORT_MANIFEST?.trim() ?? "";

function expectSelectionGraph(
  result: ReturnType<typeof decodeSnapgeneNativeDocumentHistory>,
): void {
  expect(result.ok, formatDiagnostics(result.diagnostics)).toBe(true);
  if (!result.ok) return;
  const graph = result.value;
  expect(graph).not.toBeNull();
  if (!graph) return;
  expect(graph.states).toHaveLength(2);
  expect(graph.events).toHaveLength(2);
  const root = graph.events.find((event) => event.parents.length === 0);
  const child = graph.events.find((event) => event.parents.length === 1);
  expect(root?.operation.label).toBe("annotated.dna");
  expect(child?.operation.label).toBe("newFileFromSelection");
  expect(child?.operation.execution.kind).toBe("unavailable");
  expect(child?.parents).toEqual([root?.id]);
  expect(root?.children).toEqual([child?.id]);
  expect(result.diagnostics.map((entry) => entry.code)).toEqual(
    expect.arrayContaining([
      "codec.history.native-revision-derived",
      "codec.dna.feature-attribute-unknown",
      "codec.history.native-unknown-tree-element",
    ]),
  );
}

describe.skipIf(!importManifest)(
  "native import family (requires SLAPGENE_NATIVE_IMPORT_MANIFEST)",
  () => {
    for (const name of ["control", "annotated", "selection"]) {
      it(`reads the ${name} document without inventing operation semantics`, async () => {
        const id = `HV1150-${name}`;
        const { bytes } = await loadVerifiedFixture(id, importManifest);
        const document = parseFixture(bytes, id);
        expect(document.residues).toBe("AC".repeat(16));
        expect(document.topology).toBe("linear");
        expect(document.features.map((feature) => feature.name)).toEqual(
          name === "control" ? [] : ["Display control"],
        );
        const result = decodeSnapgeneNativeDocumentHistory(document);
        if (name === "selection") {
          expectSelectionGraph(result);
          return;
        }
        expect(result.ok, formatDiagnostics(result.diagnostics)).toBe(true);
        if (!result.ok) return;
        expect(result.value).toBeNull();
        expect(result.diagnostics).toEqual([]);
      });
    }
  },
);

describe.skipIf(!manifestAvailable)(
  "native SnapGene private wave fixtures (requires SLAPGENE_NATIVE_HISTORY_WAVE_MANIFEST)",
  () => {
    it("opens the synthetic 24 bp linear source and decodes no History", async () => {
      const { bytes } = await loadVerifiedFixture(SOURCE_CASE_ID);

      const document = parseFixture(bytes, SOURCE_CASE_ID);
      expect(document.molecule).toBe("dna");
      expect(document.topology).toBe("linear");
      expect(document.strandedness).toBe("double");
      expect(document.residues).toBe(SOURCE_RESIDUES);

      const decoded = decodeSnapgeneNativeDocumentHistory(document);
      expect(decoded.ok, formatDiagnostics(decoded.diagnostics)).toBe(true);
      if (!decoded.ok) return;
      expect(decoded.value).toBeNull();
      expect(decoded.diagnostics).toEqual([]);
    });

    it("opens the edited derivative and exposes the type-29 root with an unavailable state", async () => {
      const { bytes } = await loadVerifiedFixture(EDITED_CASE_ID);

      const document = parseFixture(bytes, EDITED_CASE_ID);
      expect(document.molecule).toBe("dna");
      expect(document.topology).toBe("linear");
      expect(document.strandedness).toBe("double");
      expect(document.residues).toBe(EDITED_RESIDUES);

      // The current root keeps its available snapshot and links to the retained
      // type-29 root event, whose old contents are explicitly unavailable rather
      // than fabricated or recoverable.
      const decoded = decodeSnapgeneNativeDocumentHistory(document);
      expect(decoded.ok, formatDiagnostics(decoded.diagnostics)).toBe(true);
      if (!decoded.ok) return;
      const graph = decoded.value;
      expect(graph).not.toBeNull();
      if (graph === null) return;
      expectEditedDerivativeGraph(graph, decoded.diagnostics);
    });
  },
);

describe("drive manifest environment alias", () => {
  it("accepts the shared Desktop name and the existing Formats name", () => {
    expect(resolveDriveManifestPath({})).toBe("");
    expect(
      resolveDriveManifestPath({
        SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST: " /external/canonical.json ",
      }),
    ).toBe("/external/canonical.json");
    expect(
      resolveDriveManifestPath({
        SLAPGENE_DRIVE_NATIVE_FIXTURE_MANIFEST: " /external/legacy.json ",
      }),
    ).toBe("/external/legacy.json");
    expect(
      resolveDriveManifestPath({
        SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST: " /external/canonical.json ",
        SLAPGENE_DRIVE_NATIVE_FIXTURE_MANIFEST: " /external/legacy.json ",
      }),
    ).toBe("/external/canonical.json");
    expect(
      resolveDriveManifestPath({
        SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST: "   ",
        SLAPGENE_DRIVE_NATIVE_FIXTURE_MANIFEST: "/external/legacy.json",
      }),
    ).toBe("/external/legacy.json");
  });

  it("loads a synthetic manifest fixture and enforces its declared SHA-256", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "opengene-native-fixtures-manifest-"));
    try {
      const fixturePath = path.join(dir, "synthetic-drive.dna");
      const fixtureBytes = new Uint8Array([0, 1, 2, 3]);
      writeFileSync(fixturePath, fixtureBytes);
      const fixtureSha256 = createHash("sha256").update(fixtureBytes).digest("hex");
      const manifestPath = path.join(dir, "manifest.json");
      writeFileSync(
        manifestPath,
        JSON.stringify({
          entries: [
            {
              case_id: "SYNTHETIC-DRIVE-CASE",
              fixture: { path: fixturePath, sha256: fixtureSha256, hash_status: "verified" },
            },
          ],
        }),
      );
      const { bytes } = await loadVerifiedFixture("SYNTHETIC-DRIVE-CASE", manifestPath);
      expect(bytes).toEqual(fixtureBytes);
      const mismatchPath = path.join(dir, "mismatch-manifest.json");
      writeFileSync(
        mismatchPath,
        JSON.stringify({
          entries: [
            {
              case_id: "SYNTHETIC-DRIVE-CASE",
              fixture: { path: fixturePath, sha256: "0".repeat(64) },
            },
          ],
        }),
      );
      await expect(loadVerifiedFixture("SYNTHETIC-DRIVE-CASE", mismatchPath)).rejects.toThrow(
        /sha256 mismatch/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

type SnapshotAvailability = "available" | "unavailable";

interface ObservedLeadEvent {
  readonly id: string;
  readonly label: string;
  readonly parents: readonly string[];
  readonly children: readonly string[];
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly outputAvailability: readonly SnapshotAvailability[];
  readonly inputSummaryManipulations?: readonly string[];
}

// Observed raw labels and graph links only: these structural leads do not
// assign row semantics, provenance, acceptance or Event/No event outcomes.
const MRUBY_LEAD_EVENTS: readonly ObservedLeadEvent[] = [
  {
    id: "snapgene:native:event:6",
    label: "remove",
    parents: ["snapgene:native:event:5"],
    children: ["snapgene:native:event:7"],
    inputs: ["snapgene:native:state:5"],
    outputs: ["snapgene:native:state:6"],
    outputAvailability: ["unavailable"],
  },
  {
    id: "snapgene:native:event:12",
    label: "remove",
    parents: ["snapgene:native:event:11"],
    children: ["snapgene:native:event:13"],
    inputs: ["snapgene:native:state:11"],
    outputs: ["snapgene:native:state:12"],
    outputAvailability: ["unavailable"],
  },
  {
    id: "snapgene:native:event:17",
    label: "remove",
    parents: ["snapgene:native:event:16"],
    children: ["snapgene:native:event:18"],
    inputs: ["snapgene:native:state:16"],
    outputs: ["snapgene:native:state:17"],
    outputAvailability: ["unavailable"],
  },
  {
    id: "snapgene:native:event:18",
    label: "remove",
    parents: ["snapgene:native:event:17"],
    children: ["snapgene:native:event:19"],
    inputs: ["snapgene:native:state:17"],
    outputs: ["snapgene:native:state:18"],
    outputAvailability: ["unavailable"],
  },
];

const MRR_LEAD_EVENTS: readonly ObservedLeadEvent[] = [
  {
    id: "snapgene:native:event:3",
    label: "flip",
    parents: ["snapgene:native:event:2"],
    children: ["snapgene:native:event:32"],
    inputs: ["snapgene:native:state:2"],
    outputs: ["snapgene:native:state:3"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:7",
    label: "insertFragment",
    parents: ["snapgene:native:event:4", "snapgene:native:event:6"],
    children: ["snapgene:native:event:32"],
    inputs: ["snapgene:native:state:4", "snapgene:native:state:6"],
    outputs: ["snapgene:native:state:7"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:14",
    label: "remove",
    parents: ["snapgene:native:event:13"],
    children: ["snapgene:native:event:15"],
    inputs: ["snapgene:native:state:13"],
    outputs: ["snapgene:native:state:14"],
    outputAvailability: ["unavailable"],
  },
  {
    id: "snapgene:native:event:25",
    label: "remove",
    parents: ["snapgene:native:event:24"],
    children: ["snapgene:native:event:26"],
    inputs: ["snapgene:native:state:24"],
    outputs: ["snapgene:native:state:25"],
    outputAvailability: ["unavailable"],
  },
  {
    id: "snapgene:native:event:26",
    label: "flip",
    parents: ["snapgene:native:event:25"],
    children: ["snapgene:native:event:27"],
    inputs: ["snapgene:native:state:25"],
    outputs: ["snapgene:native:state:26"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:28",
    label: "hifiAssembly",
    parents: ["snapgene:native:event:22", "snapgene:native:event:27"],
    children: ["snapgene:native:event:29"],
    inputs: ["snapgene:native:state:22", "snapgene:native:state:27"],
    outputs: ["snapgene:native:state:28"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:30",
    label: "insertFragment",
    parents: ["snapgene:native:event:8", "snapgene:native:event:29"],
    children: ["snapgene:native:event:32"],
    inputs: ["snapgene:native:state:8", "snapgene:native:state:29"],
    outputs: ["snapgene:native:state:30"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:32",
    label: "insertFragments",
    parents: [
      "snapgene:native:event:3",
      "snapgene:native:event:7",
      "snapgene:native:event:30",
      "snapgene:native:event:31",
    ],
    children: ["snapgene:native:event:35"],
    inputs: [
      "snapgene:native:state:3",
      "snapgene:native:state:7",
      "snapgene:native:state:30",
      "snapgene:native:state:31",
    ],
    outputs: ["snapgene:native:state:32"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:35",
    label: "insertFragments",
    parents: [
      "snapgene:native:event:0",
      "snapgene:native:event:1",
      "snapgene:native:event:32",
      "snapgene:native:event:33",
      "snapgene:native:event:34",
    ],
    children: ["snapgene:native:event:36"],
    inputs: [
      "snapgene:native:state:0",
      "snapgene:native:state:1",
      "snapgene:native:state:32",
      "snapgene:native:state:33",
      "snapgene:native:state:34",
    ],
    outputs: ["snapgene:native:state:35"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:37",
    label: "remove",
    parents: ["snapgene:native:event:36"],
    children: ["snapgene:native:event:38"],
    inputs: ["snapgene:native:state:36"],
    outputs: ["snapgene:native:state:37"],
    outputAvailability: ["unavailable"],
  },
  {
    id: "snapgene:native:event:38",
    label: "remove",
    parents: ["snapgene:native:event:37"],
    children: ["snapgene:native:event:39"],
    inputs: ["snapgene:native:state:37"],
    outputs: ["snapgene:native:state:38"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:40",
    label: "circularize",
    parents: ["snapgene:native:event:39"],
    children: [],
    inputs: ["snapgene:native:state:39"],
    outputs: ["snapgene:native:state:40"],
    outputAvailability: ["available"],
  },
];

const P1302_LEAD_EVENTS: readonly ObservedLeadEvent[] = [
  {
    id: "snapgene:native:event:16",
    label: "insertFragment",
    parents: ["snapgene:native:event:7", "snapgene:native:event:15"],
    children: ["snapgene:native:event:17"],
    inputs: ["snapgene:native:state:7", "snapgene:native:state:15"],
    outputs: ["snapgene:native:state:16"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:17",
    label: "insertFragments",
    parents: ["snapgene:native:event:1", "snapgene:native:event:5", "snapgene:native:event:16"],
    children: [],
    inputs: ["snapgene:native:state:1", "snapgene:native:state:5", "snapgene:native:state:16"],
    outputs: ["snapgene:native:state:17"],
    outputAvailability: ["available"],
  },
  {
    id: "snapgene:native:event:11",
    label: "insertRestrictionSite",
    parents: ["snapgene:native:event:10"],
    children: ["snapgene:native:event:12"],
    inputs: ["snapgene:native:state:10"],
    outputs: ["snapgene:native:state:11"],
    outputAvailability: ["unavailable"],
    inputSummaryManipulations: ["insertNamed"],
  },
];

function expectInputSummaryManipulations(
  event: HistoryEvent,
  observation: ObservedLeadEvent,
): void {
  if (observation.inputSummaryManipulations === undefined) return;
  const snapgene = event.operation.parameters["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) {
    throw new Error(`expected SnapGene parameters on ${observation.id}`);
  }
  const summaries = (snapgene as { readonly [key: string]: unknown })["inputSummaries"];
  const manipulations = Array.isArray(summaries)
    ? summaries.flatMap((summary) => {
        if (typeof summary !== "object" || summary === null || Array.isArray(summary)) return [];
        const manipulation = summary["manipulation"];
        return typeof manipulation === "string" ? [manipulation] : [];
      })
    : [];
  expect(manipulations).toEqual(observation.inputSummaryManipulations);
}

function expectObservedLeadEvents(
  graph: HistoryGraph,
  observations: readonly ObservedLeadEvent[],
): void {
  const expectedIdsByLabel = new Map<string, string[]>();
  for (const observation of observations) {
    const ids = expectedIdsByLabel.get(observation.label) ?? [];
    ids.push(observation.id);
    expectedIdsByLabel.set(observation.label, ids);
  }
  for (const [label, expectedIds] of expectedIdsByLabel) {
    const actualIds = graph.events
      .filter((candidate) => candidate.operation.label === label)
      .map((candidate) => candidate.id)
      .sort();
    expect(actualIds).toEqual([...expectedIds].sort());
  }
  for (const observation of observations) {
    const event = graph.events.find((candidate) => candidate.id === observation.id);
    if (event === undefined) throw new Error(`expected observed event ${observation.id}`);
    expect(event.operation.label).toBe(observation.label);
    expect(event.parents).toEqual(observation.parents);
    expect(event.parents.length).toBeGreaterThan(0);
    expect(event.children).toEqual(observation.children);
    expect(event.operation.execution.kind).toBe("unavailable");
    expectInputSummaryManipulations(event, observation);
    expect(event.inputs.map((input) => input.stateId)).toEqual(observation.inputs);
    expect(event.outputStateIds).toEqual(observation.outputs);
    const outputAvailability = event.outputStateIds.map((stateId) => {
      const state = graph.states.find((candidate) => candidate.stateId === stateId);
      if (state?.kind !== "snapshot") throw new Error(`expected snapshot state ${stateId}`);
      return state.availability;
    });
    expect(outputAvailability).toEqual(observation.outputAvailability);
  }
}

describe.skipIf(!driveManifestAvailable)(
  "native SnapGene private drive fixtures (requires SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST or SLAPGENE_DRIVE_NATIVE_FIXTURE_MANIFEST)",
  () => {
    it("decodes the 22-node XZ mRuby tree while keeping unavailable type-29 states explicit", async () => {
      const { bytes } = await loadVerifiedFixture("HVDRIVE-MRUBY", driveManifestPath);
      const document = parseFixture(bytes, "HVDRIVE-MRUBY");
      expect(document.molecule).toBe("dna");
      expect(document.topology).toBe("linear");
      expect(document.strandedness).toBe("double");
      expect(document.residues).toHaveLength(768);

      const decoded = decodeSnapgeneNativeDocumentHistory(document);
      expect(decoded.ok, formatDiagnostics(decoded.diagnostics)).toBe(true);
      if (!decoded.ok) return;
      const graph = decoded.value;
      expect(graph).not.toBeNull();
      if (graph === null) return;
      expect(graph.events).toHaveLength(22);
      expect(graph.states).toHaveLength(22);
      expect(graph.currentEventId).toBe("snapgene:native:event:21");
      expect(graph.currentStateId).toBe("snapgene:native:state:21");
      const currentEvent = graph.events.find((event) => event.id === graph.currentEventId);
      expect(currentEvent?.parents).toEqual(["snapgene:native:event:20"]);
      expectRetainedParentLinks(graph);
      expectObservedLeadEvents(graph, MRUBY_LEAD_EVENTS);
      const current = expectAvailableSnapshot(graph, graph.currentStateId);
      expect(current.document.residues).toBe(document.residues);
      const source = expectAvailableSnapshot(graph, "snapgene:native:state:0");
      expect(source.document.residues).toHaveLength(711);
      const unavailable = unavailableSnapshotStates(graph);
      expect(unavailable).toHaveLength(20);
      for (const state of unavailable) {
        expect(state.reason).toContain("leading type 29");
      }
      expect(decoded.diagnostics.filter((entry) => entry.severity === "error")).toEqual([]);
    });

    it("decodes the 41-node XZ Mrr tree with retained parent links and lowercase metadata", async () => {
      const { bytes } = await loadVerifiedFixture("HVDRIVE-MRR", driveManifestPath);
      const document = parseFixture(bytes, "HVDRIVE-MRR");
      expect(document.molecule).toBe("dna");
      expect(document.topology).toBe("circular");
      expect(document.strandedness).toBe("double");
      expect(document.residues).toHaveLength(7784);

      const decoded = decodeSnapgeneNativeDocumentHistory(document);
      expect(decoded.ok, formatDiagnostics(decoded.diagnostics)).toBe(true);
      if (!decoded.ok) return;
      const graph = decoded.value;
      expect(graph).not.toBeNull();
      if (graph === null) return;
      expect(graph.events).toHaveLength(41);
      expect(graph.states).toHaveLength(41);
      expect(graph.currentEventId).toBe("snapgene:native:event:40");
      expect(graph.currentStateId).toBe("snapgene:native:state:40");
      const currentEvent = graph.events.find((event) => event.id === graph.currentEventId);
      expect(currentEvent?.parents).toEqual(["snapgene:native:event:39"]);
      expectRetainedParentLinks(graph);
      expectObservedLeadEvents(graph, MRR_LEAD_EVENTS);
      const current = expectAvailableSnapshot(graph, graph.currentStateId);
      expect(current.document.residues).toBe(document.residues);
      const ranges = eventLowercaseRanges(graph, "snapgene:native:event:38");
      expect(ranges).toHaveLength(12);
      expect(ranges[0]).toEqual({ start: 6, end: 206 });
      expect(ranges[ranges.length - 1]).toEqual({ start: 7763, end: 7783 });
      for (const state of unavailableSnapshotStates(graph)) {
        expect(state.reason ?? "").not.toBe("");
      }
      const node9State = expectUnavailableSnapshot(graph, "snapgene:native:state:9");
      expect(node9State.reason).toContain("History node 9 snapshot could not be decoded");
      expect(node9State.reason).toContain("History node snapshot could not be validated");
      expect(node9State.reason).toContain("[961, 961)");
      expect("document" in node9State).toBe(false);
      const node9Event = graph.events.find((event) => event.id === "snapgene:native:event:9");
      expect(node9Event?.parents).toEqual([]);
      expect(node9Event?.operation.execution).toEqual({
        kind: "unavailable",
        reason: node9State.reason,
      });
      expect(
        decoded.diagnostics.some(
          (entry) =>
            entry.code === "codec.history.native-snapshot-unavailable" &&
            entry.severity === "warning" &&
            entry.path === "$.history.tree.nodes[9]",
        ),
      ).toBe(true);
      expect(decoded.diagnostics.filter((entry) => entry.severity === "error")).toEqual([]);
    });

    it("decodes the 18-node plain-XML p1302 tree with exact current state and explicit unavailable spans", async () => {
      const { bytes } = await loadVerifiedFixture("HVDRIVE-P1302", driveManifestPath);
      const document = parseFixture(bytes, "HVDRIVE-P1302");
      expect(document.molecule).toBe("dna");
      expect(document.topology).toBe("circular");
      expect(document.strandedness).toBe("double");
      expect(document.residues).toHaveLength(11087);

      const decoded = decodeSnapgeneNativeDocumentHistory(document);
      expect(decoded.ok, formatDiagnostics(decoded.diagnostics)).toBe(true);
      if (!decoded.ok) return;
      const graph = decoded.value;
      expect(graph).not.toBeNull();
      if (graph === null) return;
      expect(graph.events).toHaveLength(18);
      expect(graph.states).toHaveLength(18);
      expect(graph.currentEventId).toBe("snapgene:native:event:17");
      expect(graph.currentStateId).toBe("snapgene:native:state:17");
      const currentEvent = graph.events.find((event) => event.id === graph.currentEventId);
      expect(currentEvent?.parents).toEqual([
        "snapgene:native:event:1",
        "snapgene:native:event:5",
        "snapgene:native:event:16",
      ]);
      expectRetainedParentLinks(graph);
      expectObservedLeadEvents(graph, P1302_LEAD_EVENTS);
      const current = expectAvailableSnapshot(graph, graph.currentStateId);
      expect(current.document.residues).toBe(document.residues);
      expect(eventLowercaseRanges(graph, "snapgene:native:event:15")).toEqual([
        { start: 5, end: 7 },
        { start: 9, end: 195 },
        { start: 197, end: 799 },
      ]);
      expect(eventLowercaseRanges(graph, "snapgene:native:event:2")).toEqual([
        { start: 0, end: 3224 },
      ]);
      const unavailable = unavailableSnapshotStates(graph);
      expect(unavailable.map((state) => state.stateId)).toEqual([
        "snapgene:native:state:14",
        "snapgene:native:state:13",
        "snapgene:native:state:12",
        "snapgene:native:state:11",
      ]);
      for (const state of unavailable) {
        expect(state.reason).toContain("trailing lowercase range tail");
      }
      expect(decoded.diagnostics.filter((entry) => entry.severity === "error")).toEqual([]);
    });
  },
);
