/**
 * VF06VR VR07 visual-closure evidence matrix contract.
 *
 * The capture spec writes one JSON sidecar per PNG. This module is the pure
 * manifest/validation layer over those entries: it pins the required 24-state
 * matrix, the V19 forward/reverse, V24 blocked/destination/resolved,
 * V11 final-row and V22/V23 map/preparation split-pair variants, checks
 * complete coverage, required provenance/state fields and duplicate image
 * hashes, and builds the single top-level manifest. No Electron or Playwright
 * import lives here so the desktop unit suite can validate the matrix without
 * launching the app.
 */

export const VR07_THEMES = ["light", "dark"] as const;
export type Vr07Theme = (typeof VR07_THEMES)[number];

export interface Vr07Viewport {
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export const VR07_VIEWPORTS: readonly Vr07Viewport[] = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1280x900", width: 1280, height: 900 },
  { label: "960x640", width: 960, height: 640 },
  { label: "1600x1000", width: 1600, height: 1000 },
];

export interface Vr07StateDefinition {
  readonly id: string;
  readonly requirementId: string;
  readonly relatedRequirements: readonly string[];
  readonly variants: readonly string[];
  readonly description: string;
}

export const VR07_STATES: readonly Vr07StateDefinition[] = [
  {
    id: "V01",
    requirementId: "VR01",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Annotated circular Vector, complete map/labels",
  },
  {
    id: "V02",
    requirementId: "VR01",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Annotated linear Vector, all tracks/ruler",
  },
  {
    id: "V03",
    requirementId: "VR01",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Dense restriction map, selected vs incidental sites",
  },
  {
    id: "V04",
    requirementId: "VR01",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Circular restriction Product, map and title",
  },
  {
    id: "V05",
    requirementId: "VR04",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Restriction reaction, both junctions visible",
  },
  {
    id: "V06",
    requirementId: "VR04",
    relatedRequirements: ["VR01", "VF06VR", "VF07"],
    variants: ["default"],
    description: "Linear Gibson Product, features/primers/ruler",
  },
  {
    id: "V07",
    requirementId: "VR04",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Multi-fragment Product, ordered contributions and joins",
  },
  {
    id: "V08",
    requirementId: "VR04",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Tiny insert, accurate extent and identifiable callout",
  },
  {
    id: "V09",
    requirementId: "VR04",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: ">=6 joins, distinct markers or usable list",
  },
  {
    id: "V10",
    requirementId: "VR04",
    relatedRequirements: ["VR06", "VF06VR", "VF07"],
    variants: ["default"],
    description: "Pending product, planned diagram not fake map",
  },
  {
    id: "V11",
    requirementId: "VR02",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default", "final-row"],
    description: "Sequence hover >1000, actual coordinate, plus final short-row base-7235 hover",
  },
  {
    id: "V12",
    requirementId: "VR02",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Virtualized Sequence hover >3000, exact coordinate",
  },
  {
    id: "V13",
    requirementId: "VR02",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "17-feature dense overview collapsed",
  },
  {
    id: "V14",
    requirementId: "VR02",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "30-feature dense overview expanded/inspectable",
  },
  {
    id: "V15",
    requirementId: "VR03",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Desktop workspace both sidebars open",
  },
  {
    id: "V16",
    requirementId: "VR03",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Desktop workspace both sidebars collapsed",
  },
  {
    id: "V17",
    requirementId: "VR05",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Primer workbench, both rows and nucleotide segments",
  },
  {
    id: "V18",
    requirementId: "VR05",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Long primer workbench, fully accessible sequence",
  },
  {
    id: "V19",
    requirementId: "VR05",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["forward", "reverse"],
    description: "Actual binding inspector, forward AND reverse captures",
  },
  {
    id: "V20",
    requirementId: "VR04",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Homology Join evidence, oriented source intervals",
  },
  {
    id: "V21",
    requirementId: "VR04",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["default"],
    description: "Restriction Join evidence, actual physical ends",
  },
  {
    id: "V22",
    requirementId: "VR04",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["map", "preparation"],
    description: "Golden Gate Vector, selected sites/replacement (map plus preparation split pair)",
  },
  {
    id: "V23",
    requirementId: "VR04",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["map", "preparation"],
    description:
      "Golden Gate resolved prepared vector, retained/removed and ends (map plus preparation split pair)",
  },
  {
    id: "V24",
    requirementId: "VR06",
    relatedRequirements: ["VF06VR", "VF07"],
    variants: ["blocked", "destination", "resolved"],
    description: "Named blocked state plus actual remedy destination and resolved state",
  },
];

export const VR07_EXPECTED_ENTRY_COUNT =
  VR07_STATES.reduce((total, state) => total + state.variants.length, 0) *
  VR07_THEMES.length *
  VR07_VIEWPORTS.length;

export interface Vr07RuntimeProvenance {
  readonly runtimeCommit: string;
  readonly runtimeTree: string;
  readonly buildId: string;
  readonly ovePin: string;
}

export interface Vr07FixtureFile {
  readonly name: string;
  readonly role: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface Vr07FixtureRecord {
  readonly id: string;
  readonly source: string;
  readonly synthetic: boolean;
  readonly stressHarness: boolean;
  readonly files: readonly Vr07FixtureFile[];
  readonly note: string | null;
}

export interface Vr07ReviewRecord {
  readonly reviewer: string | null;
  readonly date: string | null;
  readonly verdict: "PENDING_INDEPENDENT_REVIEW" | "PASS" | "FAIL" | "BLOCKED" | "N/A";
  readonly residual: string | null;
}

export interface Vr07CaptureEntry {
  readonly schemaVersion: 1;
  readonly requirementSystem: "VF06VR";
  readonly requirementId: string;
  readonly relatedRequirements: readonly string[];
  readonly stateId: string;
  readonly state: string;
  readonly variant: string;
  readonly captureId: string;
  readonly theme: Vr07Theme;
  readonly viewport: Vr07Viewport;
  readonly deviceScaleFactor: number;
  readonly zoom: number;
  readonly runtime: Vr07RuntimeProvenance;
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly nodeVersion: string;
  readonly fixture: Vr07FixtureRecord;
  readonly expected: Readonly<Record<string, unknown>>;
  readonly workflow: Readonly<Record<string, unknown>>;
  readonly applicationState: Readonly<Record<string, unknown>>;
  readonly measurements: Readonly<Record<string, unknown>>;
  readonly assertions: readonly string[];
  readonly capturedAt: string;
  readonly testName: string;
  readonly screenshotPath: string;
  readonly screenshotSha256: string;
  readonly screenshotWidth: number;
  readonly screenshotHeight: number;
  readonly screenshotBytes: number;
  readonly jsonPath: string;
  readonly review: Vr07ReviewRecord;
}

export interface Vr07DuplicateHash {
  readonly sha256: string;
  readonly captureIds: readonly string[];
}

export interface Vr07CoverageSummary {
  readonly totalEntries: number;
  readonly expectedEntries: number;
  readonly uniqueScreenshotHashes: number;
  readonly duplicates: readonly Vr07DuplicateHash[];
  readonly byState: Readonly<Record<string, number>>;
  readonly byTheme: Readonly<Record<string, number>>;
  readonly byViewport: Readonly<Record<string, number>>;
  readonly byStateVariant: Readonly<Record<string, number>>;
}

export interface Vr07Manifest {
  readonly schemaVersion: 1;
  readonly requirementSystem: "VF06VR";
  readonly generatedAt: string;
  readonly runtime: Vr07RuntimeProvenance & {
    readonly electronVersion: string;
    readonly chromiumVersion: string;
    readonly platform: string;
    readonly arch: string;
    readonly nodeVersion: string;
  };
  readonly requiredMatrix: {
    readonly themes: readonly Vr07Theme[];
    readonly viewports: readonly Vr07Viewport[];
    readonly states: readonly Vr07StateDefinition[];
    readonly expectedEntries: number;
  };
  readonly coverage: Vr07CoverageSummary;
  readonly entries: readonly Vr07CaptureEntry[];
}

function expectedKey(
  stateId: string,
  variant: string,
  theme: Vr07Theme,
  viewportLabel: string,
): string {
  return `${stateId}|${variant}|${theme}|${viewportLabel}`;
}

function expectedKeys(): readonly string[] {
  const keys: string[] = [];
  for (const state of VR07_STATES) {
    for (const variant of state.variants) {
      for (const theme of VR07_THEMES) {
        for (const viewport of VR07_VIEWPORTS) {
          keys.push(expectedKey(state.id, variant, theme, viewport.label));
        }
      }
    }
  }
  return keys;
}

function countBy(
  entries: readonly Vr07CaptureEntry[],
  keyOf: (entry: Vr07CaptureEntry) => string,
): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const entry of entries) {
    const key = keyOf(entry);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function duplicateHashes(entries: readonly Vr07CaptureEntry[]): readonly Vr07DuplicateHash[] {
  const byHash = new Map<string, string[]>();
  for (const entry of entries) {
    const ids = byHash.get(entry.screenshotSha256);
    if (ids === undefined) byHash.set(entry.screenshotSha256, [entry.captureId]);
    else ids.push(entry.captureId);
  }
  return [...byHash.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([sha256, captureIds]) => ({ sha256, captureIds: [...captureIds].sort() }))
    .sort((left, right) => left.sha256.localeCompare(right.sha256));
}

export function summarizeVr07Coverage(entries: readonly Vr07CaptureEntry[]): Vr07CoverageSummary {
  const duplicates = duplicateHashes(entries);
  const uniqueScreenshotHashes = new Set(entries.map((entry) => entry.screenshotSha256)).size;
  return {
    totalEntries: entries.length,
    expectedEntries: VR07_EXPECTED_ENTRY_COUNT,
    uniqueScreenshotHashes,
    duplicates,
    byState: countBy(entries, (entry) => entry.stateId),
    byTheme: countBy(entries, (entry) => entry.theme),
    byViewport: countBy(entries, (entry) => entry.viewport.label),
    byStateVariant: countBy(entries, (entry) => `${entry.stateId}:${entry.variant}`),
  };
}

// eslint-disable-next-line complexity -- one fixture record validates id, source, file hashes/sizes and synthetic flags
function checkFixtureFields(entry: Vr07CaptureEntry, label: string, errors: string[]): void {
  if (entry.fixture.id.trim() === "") errors.push(`${label}: fixture.id`);
  if (entry.fixture.source.trim() === "") errors.push(`${label}: fixture.source`);
  if (entry.fixture.files.length === 0) errors.push(`${label}: fixture.files`);
  for (const [index, file] of entry.fixture.files.entries()) {
    if (file.name.trim() === "") errors.push(`${label}: fixture.files[${index}].name`);
    if (file.role.trim() === "") errors.push(`${label}: fixture.files[${index}].role`);
    if (!/^[0-9a-f]{64}$/u.test(file.sha256)) {
      errors.push(`${label}: fixture.files[${index}].sha256`);
    }
    if (file.bytes <= 0) errors.push(`${label}: fixture.files[${index}].bytes`);
  }
  if (entry.fixture.stressHarness && !entry.fixture.synthetic) {
    errors.push(`${label}: stressHarness fixture must also be marked synthetic`);
  }
}

function checkStateFields(entry: Vr07CaptureEntry, label: string, errors: string[]): void {
  if (Object.keys(entry.expected).length === 0) errors.push(`${label}: expected`);
  if (Object.keys(entry.workflow).length === 0) errors.push(`${label}: workflow`);
  if (Object.keys(entry.applicationState).length === 0) errors.push(`${label}: applicationState`);
  if (Object.keys(entry.measurements).length === 0) errors.push(`${label}: measurements`);
  if (entry.assertions.length === 0) errors.push(`${label}: assertions`);
  if (!entry.screenshotPath.endsWith(`/${entry.captureId}.png`)) {
    errors.push(`${label}: screenshotPath does not match captureId`);
  }
  if (!entry.jsonPath.endsWith(`/${entry.captureId}.json`)) {
    errors.push(`${label}: jsonPath does not match captureId`);
  }
  if (Number.isNaN(Date.parse(entry.capturedAt))) errors.push(`${label}: capturedAt`);
  const verdicts: readonly string[] = [
    "PENDING_INDEPENDENT_REVIEW",
    "PASS",
    "FAIL",
    "BLOCKED",
    "N/A",
  ];
  if (!verdicts.includes(entry.review.verdict)) errors.push(`${label}: review.verdict`);
}

function checkRequiredText(entry: Vr07CaptureEntry, label: string, errors: string[]): void {
  const requiredText: readonly (readonly [string, string])[] = [
    ["runtimeCommit", entry.runtime.runtimeCommit],
    ["runtimeTree", entry.runtime.runtimeTree],
    ["buildId", entry.runtime.buildId],
    ["ovePin", entry.runtime.ovePin],
    ["electronVersion", entry.electronVersion],
    ["chromiumVersion", entry.chromiumVersion],
    ["platform", entry.platform],
    ["arch", entry.arch],
    ["nodeVersion", entry.nodeVersion],
    ["screenshotSha256", entry.screenshotSha256],
    ["screenshotPath", entry.screenshotPath],
    ["jsonPath", entry.jsonPath],
    ["testName", entry.testName],
    ["capturedAt", entry.capturedAt],
  ];
  for (const [field, value] of requiredText) {
    if (value.trim() === "") errors.push(`${label}: ${field}`);
  }
  checkFixtureFields(entry, label, errors);
  checkStateFields(entry, label, errors);
}

function checkScreenshotFields(entry: Vr07CaptureEntry, label: string, errors: string[]): void {
  if (entry.screenshotBytes <= 0) errors.push(`${label}: screenshotBytes`);
  if (entry.deviceScaleFactor <= 0) errors.push(`${label}: deviceScaleFactor`);
  if (entry.zoom !== 1) errors.push(`${label}: zoom must be 1`);
  const expectedWidth = Math.round(entry.viewport.width * entry.deviceScaleFactor);
  const expectedHeight = Math.round(entry.viewport.height * entry.deviceScaleFactor);
  if (entry.screenshotWidth !== expectedWidth || entry.screenshotHeight !== expectedHeight) {
    errors.push(
      `${label}: screenshot ${String(entry.screenshotWidth)}x${String(entry.screenshotHeight)} does not match ${String(expectedWidth)}x${String(expectedHeight)}`,
    );
  }
}

function checkEntryFields(entry: Vr07CaptureEntry, errors: string[]): void {
  const label = entry.captureId === "" ? "(empty captureId)" : entry.captureId;
  if (entry.requirementSystem !== "VF06VR") errors.push(`${label}: requirementSystem`);
  if (entry.schemaVersion !== 1) errors.push(`${label}: schemaVersion`);
  checkRequiredText(entry, label, errors);
  if (entry.runtime.buildId !== `tree-${entry.runtime.runtimeTree}`) {
    errors.push(`${label}: buildId does not match runtimeTree`);
  }
  checkScreenshotFields(entry, label, errors);
}

function checkMatrixKeys(entries: readonly Vr07CaptureEntry[], errors: string[]): void {
  const expected = new Set(expectedKeys());
  const seen = new Set<string>();
  const captureIds = new Set<string>();
  for (const entry of entries) {
    const key = expectedKey(entry.stateId, entry.variant, entry.theme, entry.viewport.label);
    if (!expected.has(key)) {
      errors.push(`unexpected matrix entry ${key}`);
      continue;
    }
    if (seen.has(key)) errors.push(`duplicate matrix entry ${key}`);
    seen.add(key);
    if (captureIds.has(entry.captureId)) errors.push(`duplicate captureId ${entry.captureId}`);
    captureIds.add(entry.captureId);
  }
  for (const key of expected) {
    if (!seen.has(key)) errors.push(`missing matrix entry ${key}`);
  }
}

function checkCrossEntryConsistency(entries: readonly Vr07CaptureEntry[], errors: string[]): void {
  const first = entries[0];
  if (first === undefined) return;
  const fields: readonly (readonly [string, (entry: Vr07CaptureEntry) => string])[] = [
    ["runtimeCommit", (entry) => entry.runtime.runtimeCommit],
    ["runtimeTree", (entry) => entry.runtime.runtimeTree],
    ["buildId", (entry) => entry.runtime.buildId],
    ["ovePin", (entry) => entry.runtime.ovePin],
    ["electronVersion", (entry) => entry.electronVersion],
    ["chromiumVersion", (entry) => entry.chromiumVersion],
    ["platform", (entry) => entry.platform],
  ];
  for (const entry of entries) {
    for (const [field, read] of fields) {
      if (read(entry) !== read(first)) {
        errors.push(`${entry.captureId}: ${field} differs from the run`);
      }
    }
  }
}

function checkDuplicateAndStress(entries: readonly Vr07CaptureEntry[], errors: string[]): void {
  for (const duplicate of duplicateHashes(entries)) {
    errors.push(
      `duplicate screenshot hash ${duplicate.sha256}: ${duplicate.captureIds.join(", ")}`,
    );
  }
  for (const entry of entries) {
    if (entry.stateId === "V09" && !entry.fixture.stressHarness) {
      errors.push(`${entry.captureId}: V09 must be labelled as the synthetic stress harness`);
    }
  }
}

export function validateVr07Entries(entries: readonly Vr07CaptureEntry[]): readonly string[] {
  const errors: string[] = [];
  if (entries.length < VR07_EXPECTED_ENTRY_COUNT) {
    errors.push(
      `matrix has ${String(entries.length)} entries; expected at least ${String(VR07_EXPECTED_ENTRY_COUNT)}`,
    );
  }
  checkMatrixKeys(entries, errors);
  for (const entry of entries) checkEntryFields(entry, errors);
  checkCrossEntryConsistency(entries, errors);
  checkDuplicateAndStress(entries, errors);
  return errors;
}

export function buildVr07Manifest(input: {
  readonly generatedAt: string;
  readonly entries: readonly Vr07CaptureEntry[];
}): Vr07Manifest {
  const errors = validateVr07Entries(input.entries);
  if (errors.length > 0) {
    throw new Error(`VR07 evidence matrix is incomplete:\n${errors.join("\n")}`);
  }
  const first = input.entries[0];
  if (first === undefined) throw new Error("VR07 manifest needs at least one entry");
  return {
    schemaVersion: 1,
    requirementSystem: "VF06VR",
    generatedAt: input.generatedAt,
    runtime: {
      ...first.runtime,
      electronVersion: first.electronVersion,
      chromiumVersion: first.chromiumVersion,
      platform: first.platform,
      arch: first.arch,
      nodeVersion: first.nodeVersion,
    },
    requiredMatrix: {
      themes: VR07_THEMES,
      viewports: VR07_VIEWPORTS,
      states: VR07_STATES,
      expectedEntries: VR07_EXPECTED_ENTRY_COUNT,
    },
    coverage: summarizeVr07Coverage(input.entries),
    entries: input.entries,
  };
}
