/**
 * Independent History visual-review capture supplement.
 *
 * This spec drives the real Electron application, the real core authority and
 * the pinned OVE static previews. It opens only synthetic `.sdna` fixtures
 * generated in isolated temporary workspaces, writes PNGs and a hash manifest
 * outside Git, and asserts that each requested state was reached with no
 * clipping or overlap for the measured scope. It does not declare a visual
 * PASS; the independent review agent decides Level 1.
 *
 * The official HV-R01/R04/R05/R06 images are review references only. No native
 * SnapGene 8.x/9.x run or Level 2 claim is made here.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import type {
  HistoryEvent,
  HistoryGraph,
  HistoryState,
  MoleculeDocument,
  Timestamp,
} from "@slapgene/core";

import { createProjectFile, writeProjectFile } from "../../../../packages/formats/src/project";
import { writeMultiParentHistoryFixture } from "../fixtures/history-prototype";
import { forceExit } from "./force-exit";

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "history-dna-visual-qa-supplement-e2e";
const CAPTURE_DIR =
  process.env.SLAPGENE_VISUAL_SUPPLEMENT_CAPTURE_DIR ??
  process.env.SLAPGENE_QA_CAPTURE_DIR ??
  path.join("/tmp/opencode", "history-dna-qa", "visual-supplement-c86d0e7b");
const CAPTURE_MANIFEST = path.join(CAPTURE_DIR, "captures.json");
const CAPTURE_LABEL =
  process.env.SLAPGENE_VISUAL_SUPPLEMENT_LABEL ??
  process.env.SLAPGENE_QA_LABEL ??
  "visual-supplement-c86d0e7b";
const CAPTURE_BASE_SHA =
  process.env.SLAPGENE_VISUAL_SUPPLEMENT_BASE_SHA ??
  process.env.SLAPGENE_QA_BASE_SHA ??
  "c86d0e7b866feb9d7c0c090ac4401690b0aadc68"; // pragma: allowlist secret (Git commit SHA for capture provenance)
const FIXTURE_TIME = "2026-12-21T12:00:00.000Z" as Timestamp;

const THEMES = ["light", "dark"] as const;
const VIEWPORTS = [
  { label: "960x640", width: 960, height: 640 },
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1440x900", width: 1440, height: 900 },
  { label: "1920x1080", width: 1920, height: 1080 },
] as const;
const COMPACT_WORKING_VIEWPORTS = [VIEWPORTS[0], VIEWPORTS[1]] as const;

const SHARED_DOCUMENT_ID = "doc-hv-qa-shared-ancestor";
const SHARED_EVENTS = {
  root: "qa-root",
  ancestor: "qa-ancestor",
  selected: "qa-selected",
  independent: "qa-independent",
  product: "qa-product",
} as const;
const SHARED_LABELS = {
  root: "Shared vector root",
  ancestor: "Exclusive ancestor insert",
  selected: "Selected branch edit",
  independent: "Independent branch edit",
  product: "Shared product",
} as const;

const PROJECTION_DOCUMENT_ID = "doc-hv-supplement-projection";
const PROJECTION_ROOT_NAME = "Projection root construct";
const PROJECTION_PRODUCT_NAME = "Projection product construct";

const INCOMPLETE_DOCUMENT_ID = "doc-hv-supplement-incomplete";
const INCOMPLETE_PRODUCT_NAME = "Incomplete history product";

const WIDE_DOCUMENT_ID = "doc-hv-supplement-wide";
const WIDE_INPUT_COUNT = 10;
const WIDE_PRODUCT_NAME = "Wide ten-input product";

const LONG_DOCUMENT_ID = "doc-hv-supplement-long-name";
const LONG_NAMES = {
  root: "Initial long-name construct with a descriptive operation label that wraps cleanly",
  branch:
    "Amplify the long-name insert with a detailed primer context and hyphenated-identifier-for-wrapping",
  product: "Final long-name product carrying the complete experimental context without truncation",
  rootDocument: "Root plasmid with a long descriptive document name for compact caption checks",
  branchDocument: "Linear insert with a long descriptive document name for caption wrapping checks",
  productDocument:
    "Product plasmid with a long descriptive document name for compact caption checks",
} as const;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly multiParent: string;
  readonly multiParentSha256: string;
  readonly sharedAncestor: string;
  readonly sharedAncestorSha256: string;
  readonly projection: string;
  readonly projectionSha256: string;
  readonly incomplete: string;
  readonly incompleteSha256: string;
  readonly wide: string;
  readonly wideSha256: string;
  readonly longName: string;
  readonly longNameSha256: string;
}

interface CaptureRecord {
  readonly id: string;
  readonly reference: "HV-R01" | "HV-R04" | "HV-R05" | "HV-R06";
  readonly state: string;
  readonly label: string;
  readonly theme: "light" | "dark";
  readonly viewport: { readonly width: number; readonly height: number };
  readonly fixture: string;
  readonly fixtureSha256: string;
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly capturedAt: string;
}

function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

function fixtureDocument(relative: string): MoleculeDocument {
  return JSON.parse(
    readFileSync(path.resolve(__dirname, "../../../../", relative), "utf8"),
  ) as MoleculeDocument;
}

function snapshotState(
  stateId: string,
  sourceId: string,
  document: MoleculeDocument,
): Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "available" }> {
  return {
    kind: "snapshot",
    availability: "available",
    stateId,
    sourceId,
    documentId: document.documentId,
    revision: document.revision,
    document,
  };
}

function occurrence(occurrenceId: string, state: HistoryState): HistoryEvent["inputs"][number] {
  return {
    occurrenceId,
    stateId: state.stateId,
    sourceId: state.sourceId,
    revision: state.revision,
    role: null,
    contribution: null,
  };
}

function fixtureEvent(input: {
  readonly id: string;
  readonly branchId: string;
  readonly parents: readonly string[];
  readonly children: readonly string[];
  readonly label: string;
  readonly author: string;
  readonly parameters: HistoryEvent["operation"]["parameters"];
  readonly execution: HistoryEvent["operation"]["execution"];
  readonly revision: number;
  readonly inputs?: readonly HistoryEvent["inputs"][number][];
  readonly output: HistoryState;
}): HistoryEvent {
  return {
    id: input.id,
    branchId: input.branchId,
    parents: input.parents,
    children: input.children,
    operation: {
      operationId: `${input.id}-operation`,
      label: input.label,
      parameters: input.parameters,
      execution: input.execution,
    },
    author: input.author,
    timestamp: FIXTURE_TIME,
    revision: input.revision,
    inputs: input.inputs ?? [],
    outputStateIds: [input.output.stateId],
    legacyBlocks: [],
  };
}

function variant(
  base: MoleculeDocument,
  revision: number,
  name: string,
  topology: MoleculeDocument["topology"],
  documentId: string,
): MoleculeDocument {
  return {
    ...base,
    documentId,
    revision,
    name,
    topology,
  };
}

function writeHistoryProject(
  target: string,
  projectId: string,
  document: MoleculeDocument,
  history: HistoryGraph | null,
): void {
  const clock = { now: () => FIXTURE_TIME };
  const created = createProjectFile(
    {
      projectId,
      documents: [{ document, history }],
    },
    clock,
  );
  if (!created.ok) {
    throw new Error(created.diagnostics.map((entry) => entry.message).join("; "));
  }
  const written = writeProjectFile(created.value, clock);
  if (!written.ok) {
    throw new Error(written.diagnostics.map((entry) => entry.message).join("; "));
  }
  writeFileSync(target, written.value);
}

function writeSharedAncestorHistoryFixture(target: string): void {
  const circular = fixtureDocument("packages/core/test/fixtures/annotated-circular.document.json");
  const linear = fixtureDocument("packages/core/test/fixtures/annotated-linear.document.json");
  const rootDocument = variant(circular, 0, SHARED_LABELS.root, "circular", SHARED_DOCUMENT_ID);
  const ancestorDocument = variant(linear, 1, SHARED_LABELS.ancestor, "linear", SHARED_DOCUMENT_ID);
  const selectedDocument = variant(
    circular,
    2,
    SHARED_LABELS.selected,
    "circular",
    SHARED_DOCUMENT_ID,
  );
  const independentDocument = variant(
    linear,
    3,
    SHARED_LABELS.independent,
    "linear",
    SHARED_DOCUMENT_ID,
  );
  const productDocument = variant(
    circular,
    4,
    SHARED_LABELS.product,
    "circular",
    SHARED_DOCUMENT_ID,
  );
  const rootState = snapshotState("qa-root-state", "qa-source-root", rootDocument);
  const ancestorState = snapshotState("qa-ancestor-state", "qa-source-ancestor", ancestorDocument);
  const selectedState = snapshotState("qa-selected-state", "qa-source-selected", selectedDocument);
  const independentState = snapshotState(
    "qa-independent-state",
    "qa-source-independent",
    independentDocument,
  );
  const productState = snapshotState("qa-product-state", "qa-source-product", productDocument);
  const insert = {
    kind: "insert" as const,
    at: { kind: "caret" as const, start: 120, end: 120 },
    residues: "ACGT",
  };
  const independentInsert = {
    kind: "insert" as const,
    at: { kind: "caret" as const, start: 40, end: 40 },
    residues: "GCTA",
  };
  const events: HistoryEvent[] = [
    fixtureEvent({
      id: SHARED_EVENTS.root,
      branchId: "qa-main",
      parents: [],
      children: [SHARED_EVENTS.ancestor, SHARED_EVENTS.independent],
      label: SHARED_LABELS.root,
      author: "Ada Lovelace",
      parameters: { source: "annotated_circular fixture" },
      execution: { kind: "root" },
      revision: 0,
      output: rootState,
    }),
    fixtureEvent({
      id: SHARED_EVENTS.ancestor,
      branchId: "qa-main",
      parents: [SHARED_EVENTS.root],
      children: [SHARED_EVENTS.selected],
      label: SHARED_LABELS.ancestor,
      author: "Ada Lovelace",
      parameters: { operation: insert },
      execution: { kind: "mutation", operation: insert },
      revision: 1,
      inputs: [occurrence("qa-occ-ancestor", rootState)],
      output: ancestorState,
    }),
    fixtureEvent({
      id: SHARED_EVENTS.selected,
      branchId: "qa-main",
      parents: [SHARED_EVENTS.ancestor],
      children: [SHARED_EVENTS.product],
      label: SHARED_LABELS.selected,
      author: "Grace Hopper",
      parameters: { snapgene: { manipulation: { action: "change methylation" } } },
      execution: { kind: "unavailable", reason: null },
      revision: 2,
      inputs: [occurrence("qa-occ-selected", ancestorState)],
      output: selectedState,
    }),
    fixtureEvent({
      id: SHARED_EVENTS.independent,
      branchId: "qa-main",
      parents: [SHARED_EVENTS.root],
      children: [SHARED_EVENTS.product],
      label: SHARED_LABELS.independent,
      author: "Ada Lovelace",
      parameters: { operation: independentInsert },
      execution: { kind: "mutation", operation: independentInsert },
      revision: 3,
      inputs: [occurrence("qa-occ-independent", rootState)],
      output: independentState,
    }),
    fixtureEvent({
      id: SHARED_EVENTS.product,
      branchId: "qa-main",
      parents: [SHARED_EVENTS.selected, SHARED_EVENTS.independent],
      children: [],
      label: SHARED_LABELS.product,
      author: "SlapGene Core",
      parameters: {
        snapgene: {
          manipulation: {
            action: "insert fragments",
            fragment_names: [SHARED_LABELS.selected, SHARED_LABELS.independent],
            overlap: 20,
          },
        },
      },
      execution: { kind: "unavailable", reason: null },
      revision: 4,
      inputs: [
        occurrence("qa-occ-product-selected", selectedState),
        occurrence("qa-occ-product-independent", independentState),
      ],
      output: productState,
    }),
  ];

  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: SHARED_DOCUMENT_ID,
    states: [rootState, ancestorState, selectedState, independentState, productState],
    events,
    branches: [
      {
        id: "qa-main",
        name: "main",
        headEventId: SHARED_EVENTS.product,
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "qa-main",
    currentEventId: SHARED_EVENTS.product,
    currentStateId: productState.stateId,
  };

  writeHistoryProject(target, "qa-shared-ancestor-prototype", productDocument, history);
}

/**
 * Two-event chart whose current product event carries a typed replace that
 * matches the live document for Map and Sequence History Colors projections.
 */
function writeProjectionHistoryFixture(target: string): void {
  const circular = fixtureDocument("packages/core/test/fixtures/annotated-circular.document.json");
  const rootDocument = variant(
    circular,
    0,
    PROJECTION_ROOT_NAME,
    "circular",
    PROJECTION_DOCUMENT_ID,
  );
  const replacement = "GGGGGGGGGGGGGGGGGGGG";
  const productDocument: MoleculeDocument = {
    ...variant(circular, 1, PROJECTION_PRODUCT_NAME, "circular", PROJECTION_DOCUMENT_ID),
    residues: `${rootDocument.residues.slice(0, 40)}${replacement}${rootDocument.residues.slice(60)}`,
  };
  const rootState = snapshotState("proj-root-state", "proj-source-root", rootDocument);
  const productState = snapshotState("proj-product-state", "proj-source-product", productDocument);
  const replace = {
    kind: "replace" as const,
    span: { kind: "range" as const, start: 40, end: 60 },
    residues: replacement,
  };
  const events: HistoryEvent[] = [
    fixtureEvent({
      id: "proj-root",
      branchId: "proj-main",
      parents: [],
      children: ["proj-product"],
      label: "Initial projection construct",
      author: "Ada Lovelace",
      parameters: { source: "annotated_circular fixture" },
      execution: { kind: "root" },
      revision: 0,
      output: rootState,
    }),
    fixtureEvent({
      id: "proj-product",
      branchId: "proj-main",
      parents: ["proj-root"],
      children: [],
      label: "Replace twenty residues",
      author: "SlapGene Core",
      parameters: { operation: replace },
      execution: { kind: "mutation", operation: replace },
      revision: 1,
      inputs: [occurrence("proj-occ-product", rootState)],
      output: productState,
    }),
  ];

  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: PROJECTION_DOCUMENT_ID,
    states: [rootState, productState],
    events,
    branches: [
      {
        id: "proj-main",
        name: "main",
        headEventId: "proj-product",
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "proj-main",
    currentEventId: "proj-product",
    currentStateId: productState.stateId,
  };

  writeHistoryProject(target, "hv-supplement-projection", productDocument, history);
}

/**
 * Root snapshot, transform-only middle event and current snapshot product.
 * The transform base resolves to the root snapshot, so the graph is valid and
 * the middle node reports the named transform-unresolved refusal.
 */
function writeIncompleteHistoryFixture(target: string): void {
  const circular = fixtureDocument("packages/core/test/fixtures/annotated-circular.document.json");
  const rootDocument = variant(
    circular,
    0,
    "Incomplete root construct",
    "circular",
    INCOMPLETE_DOCUMENT_ID,
  );
  const productDocument = variant(
    circular,
    2,
    INCOMPLETE_PRODUCT_NAME,
    "circular",
    INCOMPLETE_DOCUMENT_ID,
  );
  const rootState = snapshotState("inc-root-state", "inc-source-root", rootDocument);
  const transformOperation = {
    kind: "delete" as const,
    span: { kind: "range" as const, start: 0, end: 1 },
  };
  const transformState: HistoryState = {
    kind: "transform",
    stateId: "inc-transform-state",
    sourceId: "inc-source-root",
    documentId: INCOMPLETE_DOCUMENT_ID,
    revision: 1,
    baseStateId: rootState.stateId,
    baseRevision: 0,
    operation: transformOperation,
  };
  const productState = snapshotState("inc-product-state", "inc-source-product", productDocument);
  const events: HistoryEvent[] = [
    fixtureEvent({
      id: "inc-root",
      branchId: "inc-main",
      parents: [],
      children: ["inc-transform"],
      label: "Initial snapshot",
      author: "Ada Lovelace",
      parameters: { source: "annotated_circular fixture" },
      execution: { kind: "root" },
      revision: 0,
      output: rootState,
    }),
    fixtureEvent({
      id: "inc-transform",
      branchId: "inc-main",
      parents: ["inc-root"],
      children: ["inc-product"],
      label: "Transform-only operation",
      author: "Grace Hopper",
      parameters: { operation: transformOperation },
      execution: { kind: "mutation", operation: transformOperation },
      revision: 1,
      inputs: [occurrence("inc-occ-transform", rootState)],
      output: transformState,
    }),
    fixtureEvent({
      id: "inc-product",
      branchId: "inc-main",
      parents: ["inc-transform"],
      children: [],
      label: "Current product snapshot",
      author: "SlapGene Core",
      parameters: { snapgene: { manipulation: { action: "change methylation" } } },
      execution: { kind: "unavailable", reason: null },
      revision: 2,
      inputs: [occurrence("inc-occ-product", transformState)],
      output: productState,
    }),
  ];

  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: INCOMPLETE_DOCUMENT_ID,
    states: [rootState, transformState, productState],
    events,
    branches: [
      {
        id: "inc-main",
        name: "main",
        headEventId: "inc-product",
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "inc-main",
    currentEventId: "inc-product",
    currentStateId: productState.stateId,
  };

  writeHistoryProject(target, "hv-supplement-incomplete", productDocument, history);
}

/** One root, ten sibling inputs and one converging current product. */
function writeWideHistoryFixture(target: string): void {
  const circular = fixtureDocument("packages/core/test/fixtures/annotated-circular.document.json");
  const linear = fixtureDocument("packages/core/test/fixtures/annotated-linear.document.json");
  const rootDocument = variant(circular, 0, "Wide root construct", "circular", WIDE_DOCUMENT_ID);
  const rootState = snapshotState("wide-root-state", "wide-source-root", rootDocument);
  const insert = {
    kind: "insert" as const,
    at: { kind: "caret" as const, start: 40, end: 40 },
    residues: "GCTA",
  };
  const inputEvents: HistoryEvent[] = [];
  const inputStates: HistoryState[] = [];
  const inputDocuments: MoleculeDocument[] = [];
  for (let index = 0; index < WIDE_INPUT_COUNT; index += 1) {
    const id = `wide-input-${String(index)}`;
    const document = variant(
      index % 2 === 0 ? circular : linear,
      index + 1,
      `Wide input ${String(index + 1)}`,
      index % 2 === 0 ? "circular" : "linear",
      WIDE_DOCUMENT_ID,
    );
    const state = snapshotState(`${id}-state`, `wide-source-${String(index)}`, document);
    inputDocuments.push(document);
    inputStates.push(state);
    inputEvents.push(
      fixtureEvent({
        id,
        branchId: "wide-main",
        parents: ["wide-root"],
        children: ["wide-product"],
        label: `Input branch ${String(index + 1)}`,
        author: "Ada Lovelace",
        parameters: { operation: insert },
        execution: { kind: "mutation", operation: insert },
        revision: index + 1,
        inputs: [occurrence(`wide-occ-input-${String(index)}`, rootState)],
        output: state,
      }),
    );
  }
  const productDocument = variant(
    circular,
    WIDE_INPUT_COUNT + 1,
    WIDE_PRODUCT_NAME,
    "circular",
    WIDE_DOCUMENT_ID,
  );
  const productState = snapshotState("wide-product-state", "wide-source-product", productDocument);
  const inputIds = inputEvents.map((event) => event.id);
  const events: HistoryEvent[] = [
    fixtureEvent({
      id: "wide-root",
      branchId: "wide-main",
      parents: [],
      children: inputIds,
      label: "Wide root",
      author: "Ada Lovelace",
      parameters: { source: "annotated_circular fixture" },
      execution: { kind: "root" },
      revision: 0,
      output: rootState,
    }),
    ...inputEvents,
    fixtureEvent({
      id: "wide-product",
      branchId: "wide-main",
      parents: inputIds,
      children: [],
      label: WIDE_PRODUCT_NAME,
      author: "SlapGene Core",
      parameters: {
        snapgene: {
          manipulation: {
            action: "insert fragments",
            fragment_names: inputDocuments.map((_, index) => `Wide input ${String(index + 1)}`),
            overlap: 20,
          },
        },
      },
      execution: { kind: "unavailable", reason: null },
      revision: WIDE_INPUT_COUNT + 1,
      inputs: inputStates.map((state, index) =>
        occurrence(`wide-occ-product-${String(index)}`, state),
      ),
      output: productState,
    }),
  ];

  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: WIDE_DOCUMENT_ID,
    states: [rootState, ...inputStates, productState],
    events,
    branches: [
      {
        id: "wide-main",
        name: "main",
        headEventId: "wide-product",
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "wide-main",
    currentEventId: "wide-product",
    currentStateId: productState.stateId,
  };

  writeHistoryProject(target, "hv-supplement-wide", productDocument, history);
}

function writeLongNameHistoryFixture(target: string): void {
  const circular = fixtureDocument("packages/core/test/fixtures/annotated-circular.document.json");
  const linear = fixtureDocument("packages/core/test/fixtures/annotated-linear.document.json");
  const rootDocument = variant(circular, 0, LONG_NAMES.rootDocument, "circular", LONG_DOCUMENT_ID);
  const branchDocument = variant(linear, 1, LONG_NAMES.branchDocument, "linear", LONG_DOCUMENT_ID);
  const productDocument = variant(
    circular,
    2,
    LONG_NAMES.productDocument,
    "circular",
    LONG_DOCUMENT_ID,
  );
  const rootState = snapshotState("long-root-state", "long-source-root", rootDocument);
  const branchState = snapshotState("long-branch-state", "long-source-branch", branchDocument);
  const productState = snapshotState("long-product-state", "long-source-product", productDocument);
  const insert = {
    kind: "insert" as const,
    at: { kind: "caret" as const, start: 120, end: 120 },
    residues: "ACGT",
  };
  const events: HistoryEvent[] = [
    fixtureEvent({
      id: "long-root",
      branchId: "long-main",
      parents: [],
      children: ["long-branch"],
      label: LONG_NAMES.root,
      author: "Ada Lovelace",
      parameters: { source: "annotated_circular fixture" },
      execution: { kind: "root" },
      revision: 0,
      output: rootState,
    }),
    fixtureEvent({
      id: "long-branch",
      branchId: "long-main",
      parents: ["long-root"],
      children: ["long-product"],
      label: LONG_NAMES.branch,
      author: "Grace Hopper",
      parameters: { operation: insert },
      execution: { kind: "mutation", operation: insert },
      revision: 1,
      inputs: [occurrence("long-occ-branch", rootState)],
      output: branchState,
    }),
    fixtureEvent({
      id: "long-product",
      branchId: "long-main",
      parents: ["long-branch"],
      children: [],
      label: LONG_NAMES.product,
      author: "SlapGene Core",
      parameters: { snapgene: { manipulation: { action: "change methylation" } } },
      execution: { kind: "unavailable", reason: null },
      revision: 2,
      inputs: [occurrence("long-occ-product", branchState)],
      output: productState,
    }),
  ];
  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: LONG_DOCUMENT_ID,
    states: [rootState, branchState, productState],
    events,
    branches: [
      {
        id: "long-main",
        name: "main",
        headEventId: "long-product",
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "long-main",
    currentEventId: "long-product",
    currentStateId: productState.stateId,
  };
  writeHistoryProject(target, "hv-supplement-long-name", productDocument, history);
}

function writeThemeSettings(userDataDir: string, theme: "light" | "dark"): void {
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        settings: {
          general: { openFilesFullScreen: false },
          display: {
            showInfoPanel: true,
            showFeatureLabels: true,
            showCutsiteLabels: true,
            showReverseStrand: true,
            appearance: theme,
          },
          enzymeSets: { userSets: [] },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function createWorkspace(theme: "light" | "dark"): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-history-dna-visual-qa-"));
  const userDataDir = path.join(root, "user-data");
  writeThemeSettings(userDataDir, theme);
  const multiParent = path.join(root, "two-parent-history.sdna");
  const sharedAncestor = path.join(root, "shared-ancestor-history.sdna");
  const projection = path.join(root, "projection-history.sdna");
  const incomplete = path.join(root, "incomplete-history.sdna");
  const wide = path.join(root, "wide-history.sdna");
  const longName = path.join(root, "long-name-history.sdna");
  writeMultiParentHistoryFixture(multiParent);
  writeSharedAncestorHistoryFixture(sharedAncestor);
  writeProjectionHistoryFixture(projection);
  writeIncompleteHistoryFixture(incomplete);
  writeWideHistoryFixture(wide);
  writeLongNameHistoryFixture(longName);
  return {
    root,
    userDataDir,
    multiParent,
    multiParentSha256: sha256File(multiParent),
    sharedAncestor,
    sharedAncestorSha256: sha256File(sharedAncestor),
    projection,
    projectionSha256: sha256File(projection),
    incomplete,
    incompleteSha256: sha256File(incomplete),
    wide,
    wideSha256: sha256File(wide),
    longName,
    longNameSha256: sha256File(longName),
  };
}

function launchEnvironment(workspace: Workspace, theme: "light" | "dark"): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = `${BUILD_ID}-${theme}`;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  return environment;
}

async function launch(
  workspace: Workspace,
  theme: "light" | "dark",
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace, theme),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function resizeWindow(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await page.bringToFront();
  // The Linux window frame can clamp the maximum content viewport by one CSS
  // pixel in each dimension even when Xvfb is larger than the requested size.
  await expect
    .poll(async () =>
      page.evaluate(
        ({ expectedWidth, expectedHeight }) =>
          Math.abs(window.innerWidth - expectedWidth) <= 1 &&
          Math.abs(window.innerHeight - expectedHeight) <= 1,
        { expectedWidth: width, expectedHeight: height },
      ),
    )
    .toBe(true);
}

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: {
            setNextOpenPath(path: string | null): void;
            setNextSavePath(path: string | null): void;
          };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs = 1,
): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function ensureGraph(page: Page): Promise<void> {
  const toggle = page.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("history-graph")).toBeVisible();
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  });
}

async function capture(
  page: Page,
  input: {
    readonly id: string;
    readonly reference: CaptureRecord["reference"];
    readonly state: string;
    readonly theme: "light" | "dark";
    readonly fixture: string;
    readonly fixtureSha256: string;
  },
): Promise<void> {
  await settle(page);
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  mkdirSync(CAPTURE_DIR, { recursive: true });
  const file = `${input.id}-${input.theme}-${String(viewport.width)}x${String(viewport.height)}.png`;
  const target = path.join(CAPTURE_DIR, file);
  await page.screenshot({ path: target });
  const existing = existsSync(CAPTURE_MANIFEST)
    ? ((
        JSON.parse(readFileSync(CAPTURE_MANIFEST, "utf8")) as {
          readonly captures?: readonly CaptureRecord[];
        }
      ).captures ?? [])
    : [];
  const record: CaptureRecord = {
    id: input.id,
    reference: input.reference,
    state: input.state,
    label: CAPTURE_LABEL,
    theme: input.theme,
    viewport,
    fixture: input.fixture,
    fixtureSha256: input.fixtureSha256,
    file: target,
    bytes: readFileSync(target).byteLength,
    sha256: sha256File(target),
    capturedAt: new Date().toISOString(),
  };
  const records = [...existing.filter((entry) => entry.file !== target), record].sort(
    (left, right) => left.file.localeCompare(right.file),
  );
  writeFileSync(
    CAPTURE_MANIFEST,
    `${JSON.stringify(
      {
        slice: "history-dna-parity visual-review supplement",
        base: CAPTURE_BASE_SHA,
        label: CAPTURE_LABEL,
        captures: records,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface ViewportLayoutFacts {
  readonly body: Box & {
    readonly scrollHeight: number;
    readonly clientHeight: number;
    readonly scrollWidth: number;
    readonly clientWidth: number;
  };
  readonly graph: Box;
  readonly viewport: Box | null;
  readonly events: readonly { readonly id: string; readonly box: Box }[];
}

async function layoutFacts(page: Page): Promise<ViewportLayoutFacts> {
  return page.evaluate(() => {
    const asBox = (rect: DOMRect): Box => ({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    });
    const body = document.querySelector(".view-panel__body");
    const graph = document.querySelector('[data-testid="history-graph"]');
    const frame = document.querySelector('[data-testid="history-graph-viewport"]');
    if (!(body instanceof HTMLElement) || !(graph instanceof HTMLElement)) {
      throw new Error("History graph or view panel body is missing");
    }
    return {
      body: {
        ...asBox(body.getBoundingClientRect()),
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
        scrollWidth: body.scrollWidth,
        clientWidth: body.clientWidth,
      },
      graph: asBox(graph.getBoundingClientRect()),
      viewport: frame instanceof Element ? asBox(frame.getBoundingClientRect()) : null,
      events: [...document.querySelectorAll('[data-testid="history-event"]')].map((element) => ({
        id: element.getAttribute("data-event-id") ?? "",
        box: asBox(element.getBoundingClientRect()),
      })),
    };
  });
}

function expectInsideViewport(inner: Box, outer: Box, description: string): void {
  expect.soft(inner.left, `${description} clipped left`).toBeGreaterThanOrEqual(outer.left - 1);
  expect.soft(inner.right, `${description} clipped right`).toBeLessThanOrEqual(outer.right + 1);
  expect.soft(inner.top, `${description} clipped top`).toBeGreaterThanOrEqual(outer.top - 1);
  expect.soft(inner.bottom, `${description} clipped bottom`).toBeLessThanOrEqual(outer.bottom + 1);
}

async function overlapAreaBetween(
  page: Page,
  selectorA: string,
  selectorB: string,
): Promise<number> {
  return page.evaluate(
    ({ firstSelector, secondSelector }) => {
      const first = document.querySelector(firstSelector);
      const second = document.querySelector(secondSelector);
      if (!(first instanceof Element) || !(second instanceof Element)) {
        throw new Error(`Missing ${firstSelector} or ${secondSelector}`);
      }
      const a = first.getBoundingClientRect();
      const b = second.getBoundingClientRect();
      const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return width * height;
    },
    { firstSelector: selectorA, secondSelector: selectorB },
  );
}

async function expectToolbarClear(
  page: Page,
  description: string,
  includeLegend: boolean,
): Promise<void> {
  expect(
    await overlapAreaBetween(
      page,
      ".view-panel__history-toolbar",
      '[data-testid="history-event-count"]',
    ),
    `${description}: toolbar must not cover the History event heading`,
  ).toBe(0);
  if (includeLegend && (await page.getByTestId("history-colors-legend").count()) > 0) {
    expect(
      await overlapAreaBetween(
        page,
        ".view-panel__history-toolbar",
        '[data-testid="history-colors-legend"]',
      ),
      `${description}: toolbar must not cover the History Colors legend`,
    ).toBe(0);
  }
}

async function expectBodyHorizontalFit(page: Page, description: string): Promise<void> {
  const body = await page.locator(".view-panel__body").evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect
    .soft(body.scrollWidth, `${description}: body must not require horizontal scrolling`)
    .toBeLessThanOrEqual(body.clientWidth + 1);
}

function expectEventsInside(facts: ViewportLayoutFacts, container: Box, description: string): void {
  for (const event of facts.events) {
    expectInsideViewport(event.box, container, `${event.id} at ${description}`);
  }
}

async function tabTo(page: Page, target: Locator, description: string): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let step = 0; step < 400; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`Tab never reached ${description}`);
}

async function focusedOutline(target: Locator): Promise<{
  readonly focusVisible: boolean;
  readonly outlineStyle: string;
  readonly outlineWidth: number;
}> {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      focusVisible: element.matches(":focus-visible"),
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
    };
  });
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("expected a visible bounding box");
  return {
    left: box.x,
    top: box.y,
    right: box.x + box.width,
    bottom: box.y + box.height,
    width: box.width,
    height: box.height,
  };
}

for (const theme of THEMES) {
  test(`HV-R06 Actions menu open, hidden and restored in ${theme} theme across the full viewport matrix`, async () => {
    for (const viewport of VIEWPORTS) {
      const workspace = createWorkspace(theme);
      const { app, page } = await launch(workspace, theme);
      try {
        await resizeWindow(app, page, viewport.width, viewport.height);
        await openFile(page, app, workspace.sharedAncestor);
        await openView(page, "History");
        await ensureGraph(page);
        await expect(page.getByTestId("history-event")).toHaveCount(5);

        const selected = page.locator(
          `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.selected}"]`,
        );
        const ancestor = page.locator(
          `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.ancestor}"]`,
        );
        const root = page.locator(
          `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.root}"]`,
        );
        const independent = page.locator(
          `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.independent}"]`,
        );
        const product = page.locator(
          `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.product}"]`,
        );

        await selected.getByTestId("history-label").click();
        await expect(selected).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("history-colors-unavailable")).toBeVisible();
        await expectToolbarClear(page, `actions-open ${viewport.label}`, true);

        const actions = page.getByTestId("history-actions-trigger");
        await actions.click();
        await expect(actions).toHaveAttribute("aria-expanded", "true");
        const menu = page.getByTestId("history-actions");
        await expect(menu).toBeVisible();
        await expect(
          menu.getByRole("menuitem", {
            name: "Hide Selected Operation Plus Ancestors",
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          menu.getByRole("menuitem", { name: "Show Entire History", exact: true }),
        ).toBeVisible();
        const bodyBox = await boxOf(page.locator(".view-panel__body"));
        expectInsideViewport(await boxOf(menu), bodyBox, `actions menu at ${viewport.label}`);
        await expectBodyHorizontalFit(page, `actions-open ${viewport.label}`);
        await capture(page, {
          id: "hv-r06-actions-menu-open",
          reference: "HV-R06",
          state: "Selected operation with History Actions menu open",
          theme,
          fixture: "inline shared-ancestor .sdna",
          fixtureSha256: workspace.sharedAncestorSha256,
        });

        await menu
          .getByRole("menuitem", { name: "Hide Selected Operation Plus Ancestors", exact: true })
          .click();
        await expect(page.getByTestId("history-actions")).toHaveCount(0);
        await expect(selected).not.toBeVisible();
        await expect(ancestor).not.toBeVisible();
        await expect(root).toBeVisible();
        await expect(independent).toBeVisible();
        await expect(product).toBeVisible();
        await expect(page.getByTestId("history-event")).toHaveCount(3);
        await expect(page.getByTestId("history-edge")).toHaveCount(2);
        await expectToolbarClear(page, `actions-hidden ${viewport.label}`, false);
        await expectBodyHorizontalFit(page, `actions-hidden ${viewport.label}`);
        const hiddenFacts = await layoutFacts(page);
        expectEventsInside(hiddenFacts, hiddenFacts.body, `actions-hidden ${viewport.label}`);
        await capture(page, {
          id: "hv-r06-actions-hidden",
          reference: "HV-R06",
          state: "Shared-ancestor graph after Hide Selected Operation Plus Ancestors",
          theme,
          fixture: "inline shared-ancestor .sdna",
          fixtureSha256: workspace.sharedAncestorSha256,
        });

        await actions.click();
        await expect(page.getByTestId("history-actions")).toBeVisible();
        await page
          .getByTestId("history-actions")
          .getByRole("menuitem", { name: "Show Entire History", exact: true })
          .click();
        await expect(page.getByTestId("history-actions")).toHaveCount(0);
        await expect(page.getByTestId("history-event")).toHaveCount(5);
        await expect(page.getByTestId("history-edge")).toHaveCount(5);
        await expect(selected).toBeVisible();
        await expect(ancestor).toBeVisible();
        await expect(root).toBeVisible();
        await expect(independent).toBeVisible();
        await expect(product).toBeVisible();
        await expect(page.getByTestId("history-colors-unavailable")).toBeVisible();
        await expectToolbarClear(page, `actions-restored ${viewport.label}`, true);
        await expectBodyHorizontalFit(page, `actions-restored ${viewport.label}`);
        const restoredFacts = await layoutFacts(page);
        expectEventsInside(restoredFacts, restoredFacts.body, `actions-restored ${viewport.label}`);
        await capture(page, {
          id: "hv-r06-actions-restored",
          reference: "HV-R06",
          state: "Shared-ancestor graph after Show Entire History",
          theme,
          fixture: "inline shared-ancestor .sdna",
          fixtureSha256: workspace.sharedAncestorSha256,
        });
      } finally {
        await forceExit(app);
        rmSync(workspace.root, { recursive: true, force: true });
      }
    }
  });
}

for (const theme of THEMES) {
  test(`HV-R04 same selected History event projects to Map and Sequence in ${theme} theme across the viewport matrix`, async () => {
    for (const viewport of VIEWPORTS) {
      const workspace = createWorkspace(theme);
      const { app, page } = await launch(workspace, theme);
      try {
        await resizeWindow(app, page, viewport.width, viewport.height);
        await openFile(page, app, workspace.projection);
        await openView(page, "History");
        await ensureGraph(page);
        await expect(page.getByTestId("history-event")).toHaveCount(2);

        const productEvent = page.locator(
          '[data-testid="history-event"][data-event-id="proj-product"]',
        );
        await productEvent.getByTestId("history-label").click();
        await expect(productEvent).toHaveAttribute("aria-selected", "true");
        const inspector = page.getByRole("region", { name: "Inspector details" });
        await expect(inspector.getByTestId("inspector-history-label")).toHaveText(
          "Replace twenty residues",
        );
        await expect(page.getByTestId("history-colors-legend")).toBeVisible();
        const revision = await page.getByTestId("info-document-revision").textContent();
        const historyCount = await page.getByTestId("info-document-history").textContent();

        await openView(page, "Map");
        await expect(
          page
            .getByRole("tablist", { name: "Document views" })
            .getByRole("tab", { name: "Map", exact: true }),
        ).toHaveAttribute("aria-selected", "true");
        const mapSurface = page.locator('.ove-surface--active[data-panel="map"]');
        await expect(mapSurface).toBeVisible();
        await expect(mapSurface.locator(".history-color--replaced").first()).toBeVisible();
        await expect(mapSurface.locator(".history-color--inserted").first()).toBeVisible();
        await expect(page.getByTestId("history-graph")).toHaveCount(0);
        await capture(page, {
          id: "hv-r04-map-projection",
          reference: "HV-R04",
          state: "Selected current replace History event projected onto the live Map view",
          theme,
          fixture: "inline projection typed-replace .sdna",
          fixtureSha256: workspace.projectionSha256,
        });

        await openView(page, "Sequence");
        await expect(
          page
            .getByRole("tablist", { name: "Document views" })
            .getByRole("tab", { name: "Sequence", exact: true }),
        ).toHaveAttribute("aria-selected", "true");
        const sequenceSurface = page.locator('.ove-surface--active[data-panel="sequence"]');
        await expect(sequenceSurface).toBeVisible();
        await expect(sequenceSurface.locator(".history-color--replaced").first()).toBeVisible();
        await expect(sequenceSurface.locator(".history-color--inserted").first()).toBeVisible();
        await capture(page, {
          id: "hv-r04-sequence-projection",
          reference: "HV-R04",
          state: "Selected current replace History event projected onto the live Sequence view",
          theme,
          fixture: "inline projection typed-replace .sdna",
          fixtureSha256: workspace.projectionSha256,
        });

        expect(await page.getByTestId("info-document-revision").textContent()).toBe(revision);
        expect(await page.getByTestId("info-document-history").textContent()).toBe(historyCount);
      } finally {
        await forceExit(app);
        rmSync(workspace.root, { recursive: true, force: true });
      }
    }
  });
}

for (const theme of THEMES) {
  test(`HV-R01 empty History states render at compact and working viewports in ${theme} theme`, async () => {
    for (const viewport of COMPACT_WORKING_VIEWPORTS) {
      const hiddenWorkspace = createWorkspace(theme);
      const hiddenApp = await launch(hiddenWorkspace, theme);
      try {
        await resizeWindow(hiddenApp.app, hiddenApp.page, viewport.width, viewport.height);
        await openFile(hiddenApp.page, hiddenApp.app, hiddenWorkspace.sharedAncestor);
        await openView(hiddenApp.page, "History");
        await ensureGraph(hiddenApp.page);
        const product = hiddenApp.page.locator(
          `[data-testid="history-event"][data-event-id="${SHARED_EVENTS.product}"]`,
        );
        await product.getByTestId("history-label").click();
        await expect(product).toHaveAttribute("aria-selected", "true");
        const actions = hiddenApp.page.getByTestId("history-actions-trigger");
        await actions.click();
        await hiddenApp.page
          .getByTestId("history-actions")
          .getByRole("menuitem", { name: "Hide Selected Operation Plus Ancestors", exact: true })
          .click();
        const empty = hiddenApp.page.getByTestId("history-empty-visible");
        await expect(empty).toBeVisible();
        await expect(empty).toContainText("No History operations are currently visible");
        await expect(hiddenApp.page.getByTestId("history-event")).toHaveCount(0);
        await expectBodyHorizontalFit(hiddenApp.page, `hidden-empty ${viewport.label}`);
        await capture(hiddenApp.page, {
          id: "hv-r01-history-empty-hidden-projection",
          reference: "HV-R01",
          state: "All History operations hidden by the reversible display projection",
          theme,
          fixture: "inline shared-ancestor .sdna",
          fixtureSha256: hiddenWorkspace.sharedAncestorSha256,
        });
      } finally {
        await forceExit(hiddenApp.app);
        rmSync(hiddenWorkspace.root, { recursive: true, force: true });
      }
    }
  });
}

for (const theme of THEMES) {
  test(`HV-R01 incomplete History keeps the unresolved transform node named in ${theme} theme`, async () => {
    for (const viewport of COMPACT_WORKING_VIEWPORTS) {
      const workspace = createWorkspace(theme);
      const { app, page } = await launch(workspace, theme);
      try {
        await resizeWindow(app, page, viewport.width, viewport.height);
        await openFile(page, app, workspace.incomplete);
        await openView(page, "History");
        await ensureGraph(page);
        await expect(page.getByTestId("history-event")).toHaveCount(3);
        const unresolved = page.getByTestId("history-node-unresolved");
        await expect(unresolved).toHaveCount(1);
        await expect(unresolved).toHaveAttribute(
          "data-refusal-code",
          "history.transform-unresolved",
        );
        await expect(unresolved).toContainText("the event stores a transform");
        await expect(page.getByTestId("history-product-map")).toBeVisible();
        await expect(page.getByTestId("history-node-map")).toHaveCount(1);
        await expectToolbarClear(page, `incomplete ${viewport.label}`, false);
        await expectBodyHorizontalFit(page, `incomplete ${viewport.label}`);
        const facts = await layoutFacts(page);
        expectEventsInside(facts, facts.body, `incomplete ${viewport.label}`);
        await capture(page, {
          id: "hv-r01-history-incomplete-transform",
          reference: "HV-R01",
          state: "Incomplete History with one transform-only unresolved event",
          theme,
          fixture: "inline incomplete transform .sdna",
          fixtureSha256: workspace.incompleteSha256,
        });
      } finally {
        await forceExit(app);
        rmSync(workspace.root, { recursive: true, force: true });
      }
    }
  });
}

for (const theme of THEMES) {
  test(`HV-R01 wide History graph fits every branch in ${theme} theme at compact and working viewports`, async () => {
    for (const viewport of COMPACT_WORKING_VIEWPORTS) {
      const workspace = createWorkspace(theme);
      const { app, page } = await launch(workspace, theme);
      try {
        await resizeWindow(app, page, viewport.width, viewport.height);
        await openFile(page, app, workspace.wide);
        await openView(page, "History");
        await ensureGraph(page);
        await expect(page.getByTestId("history-event")).toHaveCount(WIDE_INPUT_COUNT + 2);
        await expect(
          page.locator('[data-testid="history-event"][data-event-id="wide-product"]'),
        ).toContainText(WIDE_PRODUCT_NAME);

        const graph = page.getByTestId("history-graph");
        const pannable = (await graph.getAttribute("data-graph-pannable")) === "true";
        if (pannable) {
          const fit = page.getByTestId("history-fit-history");
          await expect(fit).toBeVisible();
          await fit.click();
          await settle(page);
        }
        await expectToolbarClear(page, `wide ${viewport.label}`, false);
        await expectBodyHorizontalFit(page, `wide ${viewport.label}`);
        const facts = await layoutFacts(page);
        expect(facts.events).toHaveLength(WIDE_INPUT_COUNT + 2);
        const container = facts.viewport ?? facts.body;
        expectEventsInside(facts, container, `wide ${viewport.label}`);
        await capture(page, {
          id: "hv-r01-history-wide-ten-input",
          reference: "HV-R01",
          state: pannable
            ? "Wide ten-input branching History graph after Fit Entire History"
            : "Wide ten-input branching History graph fitted in the viewport",
          theme,
          fixture: "inline wide ten-input .sdna",
          fixtureSha256: workspace.wideSha256,
        });
      } finally {
        await forceExit(app);
        rmSync(workspace.root, { recursive: true, force: true });
      }
    }
  });
}

for (const theme of THEMES) {
  test(`HV-R01 long-name History graph wraps labels in ${theme} theme at compact and working viewports`, async () => {
    for (const viewport of COMPACT_WORKING_VIEWPORTS) {
      const workspace = createWorkspace(theme);
      const { app, page } = await launch(workspace, theme);
      try {
        await resizeWindow(app, page, viewport.width, viewport.height);
        await openFile(page, app, workspace.longName);
        await openView(page, "History");
        await ensureGraph(page);
        await expect(page.getByTestId("history-event")).toHaveCount(3);
        const labels = await page.locator('[data-testid="history-label"]').allTextContents();
        expect(labels.map((label) => label.trim())).toEqual([
          LONG_NAMES.root,
          LONG_NAMES.branch,
          LONG_NAMES.product,
        ]);
        await expectToolbarClear(page, `long-name ${viewport.label}`, false);
        await expectBodyHorizontalFit(page, `long-name ${viewport.label}`);
        const facts = await layoutFacts(page);
        expectEventsInside(facts, facts.body, `long-name ${viewport.label}`);
        expect
          .soft(
            facts.body.scrollHeight,
            `${viewport.label}: long-name body must not require vertical scrolling`,
          )
          .toBeLessThanOrEqual(facts.body.clientHeight + 1);
        const panelLayout = await page.evaluate(() =>
          [...document.querySelectorAll('[data-testid="history-event"]')].map((node) => {
            const nodeBox = node.getBoundingClientRect();
            const panel = node.querySelector('[data-testid="history-operation-panel"]');
            if (!(panel instanceof Element)) {
              throw new Error("missing caption panel");
            }
            const panelBox = panel.getBoundingClientRect();
            return {
              id: node.getAttribute("data-event-id") ?? "",
              node: {
                left: nodeBox.left,
                right: nodeBox.right,
                top: nodeBox.top,
                bottom: nodeBox.bottom,
              },
              panel: {
                left: panelBox.left,
                right: panelBox.right,
                top: panelBox.top,
                bottom: panelBox.bottom,
              },
            };
          }),
        );
        expect(panelLayout).toHaveLength(3);
        for (const entry of panelLayout) {
          expect
            .soft(entry.panel.left, `${entry.id} caption clipped left at ${viewport.label}`)
            .toBeGreaterThanOrEqual(entry.node.left - 1);
          expect
            .soft(entry.panel.right, `${entry.id} caption clipped right at ${viewport.label}`)
            .toBeLessThanOrEqual(entry.node.right + 1);
          expect
            .soft(entry.panel.top, `${entry.id} caption clipped top at ${viewport.label}`)
            .toBeGreaterThanOrEqual(entry.node.top - 1);
          expect
            .soft(entry.panel.bottom, `${entry.id} caption clipped bottom at ${viewport.label}`)
            .toBeLessThanOrEqual(entry.node.bottom + 1);
        }
        for (let left = 0; left < panelLayout.length; left += 1) {
          for (let right = left + 1; right < panelLayout.length; right += 1) {
            const first = panelLayout[left]!;
            const second = panelLayout[right]!;
            const overlapX =
              Math.min(first.panel.right, second.panel.right) -
              Math.max(first.panel.left, second.panel.left);
            const overlapY =
              Math.min(first.panel.bottom, second.panel.bottom) -
              Math.max(first.panel.top, second.panel.top);
            expect
              .soft(
                Math.min(overlapX, overlapY),
                `${first.id}/${second.id} captions overlap at ${viewport.label}`,
              )
              .toBeLessThanOrEqual(1);
          }
        }
        const overflow = await page.evaluate(() =>
          [...document.querySelectorAll('[data-testid="history-operation-panel"]')].map(
            (element) => ({
              clientWidth: (element as HTMLElement).clientWidth,
              scrollWidth: (element as HTMLElement).scrollWidth,
            }),
          ),
        );
        expect(overflow).toHaveLength(3);
        for (const entry of overflow) {
          expect
            .soft(
              entry.scrollWidth,
              `${viewport.label}: long-name caption content must wrap inside its panel`,
            )
            .toBeLessThanOrEqual(entry.clientWidth + 1);
        }
        await capture(page, {
          id: "hv-r01-history-long-name",
          reference: "HV-R01",
          state: "History graph with long operation labels and long document names",
          theme,
          fixture: "inline long-name .sdna",
          fixtureSha256: workspace.longNameSha256,
        });
      } finally {
        await forceExit(app);
        rmSync(workspace.root, { recursive: true, force: true });
      }
    }
  });
}

for (const theme of THEMES) {
  test(`History mode, Actions and Print controls show keyboard focus in ${theme} theme`, async () => {
    for (const viewport of COMPACT_WORKING_VIEWPORTS) {
      const workspace = createWorkspace(theme);
      const { app, page } = await launch(workspace, theme);
      try {
        await resizeWindow(app, page, viewport.width, viewport.height);
        await openFile(page, app, workspace.multiParent);
        await openView(page, "History");
        await ensureGraph(page);

        const controls = [
          {
            id: "focus-mode",
            reference: "HV-R01" as const,
            testId: "history-mode-toggle",
            state: "Keyboard focus on the History graphical mode toggle",
          },
          {
            id: "focus-actions",
            reference: "HV-R06" as const,
            testId: "history-actions-trigger",
            state: "Keyboard focus on the History Actions control",
          },
          {
            id: "focus-print",
            reference: "HV-R05" as const,
            testId: "history-print-open",
            state: "Keyboard focus on the History print control",
          },
        ] as const;

        for (const control of controls) {
          const target = page.getByTestId(control.testId);
          await expect(target).toBeVisible();
          await tabTo(page, target, control.testId);
          await expect(target).toBeFocused();
          const outline = await focusedOutline(target);
          expect(outline.focusVisible, `${control.testId} must match :focus-visible`).toBe(true);
          expect(outline.outlineStyle, `${control.testId} must paint a solid focus ring`).toBe(
            "solid",
          );
          expect(outline.outlineWidth, `${control.testId} focus ring width`).toBeGreaterThanOrEqual(
            2,
          );
          await expectToolbarClear(page, `${control.id} ${viewport.label}`, false);
          await capture(page, {
            id: control.id,
            reference: control.reference,
            state: control.state,
            theme,
            fixture: "history-prototype multi-parent .sdna",
            fixtureSha256: workspace.multiParentSha256,
          });
        }
      } finally {
        await forceExit(app);
        rmSync(workspace.root, { recursive: true, force: true });
      }
    }
  });
}
