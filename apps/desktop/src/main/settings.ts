/**
 * Persistent application preferences (documented SnapGene 9 navigation).
 *
 * The settings file is one versioned JSON file in the application user-data
 * directory. It is untrusted input on every read: a missing file yields the
 * defaults, but a present file that fails validation is a named refusal and
 * every write is refused, so corrupt bytes are never overwritten. Writes go
 * through the durable-write contract supplied by the Node port.
 *
 * Only preferences with a real consumer are stored. Unsupported preferences
 * are rendered as `Unavailable` with an owner in the renderer and never reach
 * this file. The renderer receives values only; no path crosses IPC.
 */
import type { Diagnostic } from "@slapgene/core";
import { diagnostic } from "@slapgene/formats";

import { DEFAULT_OVERLAP_SETTINGS } from "../shared/assembly-settings";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  DEFAULT_GOLDEN_GATE_SETTINGS,
  DEFAULT_HYBRIDIZATION_SETTINGS,
  DEFAULT_SETTINGS,
  HYBRIDIZATION_POLICY_LIMITS,
  SETTINGS_ENZYME_SET_LIMITS,
  THEME_PREFERENCES,
  documentRefusal,
  readAssemblySettings,
  readGoldenGateSettings,
  readHybridizationPolicy,
  isThemePreference,
  type AssemblySettings,
  type DisplayPreferences,
  type DocumentRefusal,
  type EnzymeSetEntry,
  type GoldenGateSettings,
  type HybridizationPolicy,
  type HybridizationSettings,
  type SettingsResponse,
  type SettingsValues,
  type ThemePreference,
} from "../shared/ipc";
import { DEFAULT_DISPLAY_VIEW_OPTIONS, type DisplayViewOptions } from "../shared/view-options";

export const SETTINGS_FILE_VERSION = 1 as const;

/** The display group's own key, then the three persisted view toggles. */
const VIEW_KEYS = ["showFeatureLabels", "showCutsiteLabels", "showReverseStrand"] as const;

/** Every key the display group may hold, in the order the file writes them. */
export function expectedDisplayKeys(
  viewPresent: boolean,
  appearancePresent: boolean,
): readonly string[] {
  return [
    "showInfoPanel",
    ...(viewPresent ? VIEW_KEYS : []),
    ...(appearancePresent ? (["appearance"] as const) : []),
  ];
}

/**
 * A settings file written before appearance existed keeps today's look rather
 * than adopting the new-install default of `system`. The value is only ever a
 * read-path fallback; the next save writes the user's real preference.
 */
export const LEGACY_SETTINGS_APPEARANCE: ThemePreference = "light";

export const SETTINGS_LIMITS = Object.freeze({
  maxFileBytes: 256 * 1024,
});

export { DEFAULT_SETTINGS };

export interface SettingsFilePort {
  /** Raw file text, or null when the file does not exist. */
  readSettings(): string | null;
  /** Atomic replacement through the formats durable-write contract. */
  writeSettings(bytes: Uint8Array): void;
}

export interface SettingsService {
  read(): SettingsResponse;
  update(payload: unknown): SettingsResponse;
}

export type SettingsParseResult =
  | { readonly ok: true; readonly settings: SettingsValues }
  | { readonly ok: false; readonly message: string; readonly diagnostics: readonly Diagnostic[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return (
    own.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

type SettingsFailure = Extract<SettingsParseResult, { readonly ok: false }>;

function invalidSettings(message: string, path: string): SettingsFailure {
  return {
    ok: false,
    message,
    diagnostics: [diagnostic("settings.invalid", path, message)],
  };
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** The `general` group: exactly `openFilesFullScreen`, and it must be a boolean. */
function parseGeneral(
  value: unknown,
): { readonly ok: true; readonly general: SettingsValues["general"] } | SettingsFailure {
  if (!isRecord(value) || !hasExactKeys(value, ["openFilesFullScreen"])) {
    return invalidSettings("general must contain exactly openFilesFullScreen", "$.general");
  }
  const openFilesFullScreen = value["openFilesFullScreen"];
  if (typeof openFilesFullScreen !== "boolean") {
    return invalidSettings(
      "openFilesFullScreen must be a boolean",
      "$.general.openFilesFullScreen",
    );
  }
  return { ok: true, general: { openFilesFullScreen } };
}

/**
 * The three view toggles are one group: a file that names any of them must name
 * all three, and only the read path may omit the group.
 */
function parseViewOptions(
  display: Record<string, unknown>,
  viewPresent: boolean,
  allowMissing: boolean | undefined,
): { readonly ok: true; readonly viewOptions: DisplayViewOptions } | SettingsFailure {
  if (!viewPresent) {
    if (allowMissing === true) return { ok: true, viewOptions: DEFAULT_DISPLAY_VIEW_OPTIONS };
    return invalidSettings(`display must include ${VIEW_KEYS.join(", ")}`, "$.display");
  }
  const showFeatureLabels = display["showFeatureLabels"];
  const showCutsiteLabels = display["showCutsiteLabels"];
  const showReverseStrand = display["showReverseStrand"];
  if (typeof showFeatureLabels !== "boolean") {
    return invalidSettings("showFeatureLabels must be a boolean", "$.display.showFeatureLabels");
  }
  if (typeof showCutsiteLabels !== "boolean") {
    return invalidSettings("showCutsiteLabels must be a boolean", "$.display.showCutsiteLabels");
  }
  if (typeof showReverseStrand !== "boolean") {
    return invalidSettings("showReverseStrand must be a boolean", "$.display.showReverseStrand");
  }
  return { ok: true, viewOptions: { showFeatureLabels, showCutsiteLabels, showReverseStrand } };
}

function parseAppearance(
  display: Record<string, unknown>,
  appearancePresent: boolean,
  allowMissing: boolean | undefined,
): { readonly ok: true; readonly appearance: ThemePreference } | SettingsFailure {
  if (!appearancePresent) {
    if (allowMissing === true) {
      return { ok: true, appearance: LEGACY_SETTINGS_APPEARANCE };
    }
    return invalidSettings("display must include appearance", "$.display.appearance");
  }
  const stored = display["appearance"];
  // Reason: any other value is refused by name instead of being repaired, so
  // a file this build does not understand is never down-converted on save.
  if (!isThemePreference(stored)) {
    return invalidSettings(
      `appearance must be one of ${THEME_PREFERENCES.join(", ")}`,
      "$.display.appearance",
    );
  }
  return { ok: true, appearance: stored };
}

/** The `display` group: exact keys for the groups the file actually carries. */
function parseDisplay(
  value: unknown,
  options: {
    readonly allowMissingViewOptions?: boolean;
    readonly allowMissingAppearance?: boolean;
  },
): { readonly ok: true; readonly display: DisplayPreferences } | SettingsFailure {
  const viewPresent = isRecord(value) && hasOwn(value, "showFeatureLabels");
  const appearancePresent = isRecord(value) && hasOwn(value, "appearance");
  const displayKeys = expectedDisplayKeys(viewPresent, appearancePresent);
  if (!isRecord(value) || !hasExactKeys(value, displayKeys)) {
    return invalidSettings(`display must contain exactly ${displayKeys.join(", ")}`, "$.display");
  }
  const showInfoPanel = value["showInfoPanel"];
  if (typeof showInfoPanel !== "boolean") {
    return invalidSettings("showInfoPanel must be a boolean", "$.display.showInfoPanel");
  }
  const view = parseViewOptions(value, viewPresent, options.allowMissingViewOptions);
  if (!view.ok) return view;
  const appearance = parseAppearance(value, appearancePresent, options.allowMissingAppearance);
  if (!appearance.ok) return appearance;
  return {
    ok: true,
    display: { showInfoPanel, ...view.viewOptions, appearance: appearance.appearance },
  };
}

/** A missing `enzymeSets` group is the empty set on the read path only. */
function parseEnzymeSetsGroup(
  value: Record<string, unknown>,
  present: boolean,
  allowMissing: boolean | undefined,
): EnzymeSetsParseResult {
  if (present) return validateEnzymeSets(value["enzymeSets"]);
  if (allowMissing === true) return { ok: true, userSets: [] };
  return invalidSettings("Settings must include enzymeSets", "$.enzymeSets");
}

type HybridizationParseResult =
  | { readonly ok: true; readonly hybridization: HybridizationSettings }
  | SettingsFailure;

function parseHybridizationPolicy(
  value: unknown,
  path: string,
): { readonly ok: true; readonly policy: HybridizationPolicy } | SettingsFailure {
  const read = readHybridizationPolicy(value);
  if (read.ok) return read;
  if (read.kind === "field") {
    return invalidSettings(read.message, `${path}.${read.field}`);
  }
  return invalidSettings(
    `The policy at ${path} must contain mismatchPolicy, minimumAnnealedBases and minimumTmCelsius, and may contain anchoring`,
    path,
  );
}

/** The small/large threshold, refused by its own path when out of bounds. */
function parseLargeTemplateThreshold(value: unknown): number | SettingsFailure {
  const limits = HYBRIDIZATION_POLICY_LIMITS.largeTemplateThresholdBases;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < limits.min ||
    value > limits.max
  ) {
    return invalidSettings(
      `largeTemplateThresholdBases must be an integer from ${String(limits.min)} to ${String(limits.max)}`,
      "$.hybridization.largeTemplateThresholdBases",
    );
  }
  return value;
}

/** A missing `hybridization` group is the frozen default on the read path only. */
function parseHybridizationGroup(
  value: Record<string, unknown>,
  present: boolean,
  allowMissing: boolean | undefined,
): HybridizationParseResult {
  if (!present) {
    if (allowMissing === true) {
      return { ok: true, hybridization: DEFAULT_HYBRIDIZATION_SETTINGS };
    }
    return invalidSettings("Settings must include hybridization", "$.hybridization");
  }
  const group = value["hybridization"];
  if (
    !isRecord(group) ||
    !hasExactKeys(group, [
      "smallTemplatePolicy",
      "largeTemplatePolicy",
      "largeTemplateThresholdBases",
    ])
  ) {
    return invalidSettings(
      "hybridization must contain exactly smallTemplatePolicy, largeTemplatePolicy and largeTemplateThresholdBases",
      "$.hybridization",
    );
  }
  const small = parseHybridizationPolicy(
    group["smallTemplatePolicy"],
    "$.hybridization.smallTemplatePolicy",
  );
  if (!small.ok) return small;
  const large = parseHybridizationPolicy(
    group["largeTemplatePolicy"],
    "$.hybridization.largeTemplatePolicy",
  );
  if (!large.ok) return large;
  const threshold = parseLargeTemplateThreshold(group["largeTemplateThresholdBases"]);
  if (typeof threshold !== "number") return threshold;
  return {
    ok: true,
    hybridization: {
      smallTemplatePolicy: small.policy,
      largeTemplatePolicy: large.policy,
      largeTemplateThresholdBases: threshold,
    },
  };
}

/** A missing `assembly` group is the frozen default on the read path only. */
function parseAssemblyGroup(
  value: Record<string, unknown>,
  present: boolean,
  allowMissing: boolean | undefined,
): { readonly ok: true; readonly assembly: AssemblySettings } | SettingsFailure {
  if (!present) {
    if (allowMissing === true) return { ok: true, assembly: DEFAULT_ASSEMBLY_SETTINGS };
    return invalidSettings("Settings must include assembly", "$.assembly");
  }
  const read = readAssemblySettings(value["assembly"]);
  if (read.ok) return read;
  if (read.kind === "field") {
    return invalidSettings(read.message, `$.assembly.${read.field}`);
  }
  return invalidSettings(
    "assembly must contain targetTmCelsius, overlapTmTarget, overlapMode, phosphorylate5Prime and keepOpenAfterAssemble, with only the optional overlap fields in addition",
    "$.assembly",
  );
}

/**
 * A missing `goldenGate` group is the documented default on the read path
 * only; a malformed member is refused at its own path.
 */
function parseGoldenGateGroup(
  value: Record<string, unknown>,
  present: boolean,
  allowMissing: boolean | undefined,
): { readonly ok: true; readonly goldenGate: GoldenGateSettings } | SettingsFailure {
  if (!present) {
    if (allowMissing === true) return { ok: true, goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS };
    return invalidSettings("Settings must include goldenGate", "$.goldenGate");
  }
  const read = readGoldenGateSettings(value["goldenGate"]);
  if (read.ok) return { ok: true, goldenGate: read.goldenGate };
  if (read.kind === "field") {
    return invalidSettings(read.message, `$.goldenGate.${read.field}`);
  }
  return invalidSettings(
    "goldenGate must contain exactly enabledEnzymes, defaultEnzyme and chooseSetWhenSimulating",
    "$.goldenGate",
  );
}

/**
 * The exact top-level key list for the groups the file actually carries. The
 * read path omits a group an older file predates; an update must name them all.
 */
function settingsKeys(present: {
  readonly enzymeSets: boolean;
  readonly hybridization: boolean;
  readonly assembly: boolean;
  readonly goldenGate: boolean;
}): string[] {
  const keys = ["general", "display"];
  if (present.enzymeSets) keys.push("enzymeSets");
  if (present.hybridization) keys.push("hybridization");
  if (present.assembly) keys.push("assembly");
  if (present.goldenGate) keys.push("goldenGate");
  return keys;
}

/**
 * Validate the document-bound settings shape. Unknown keys are refused so a
 * corrupt or future file cannot be silently down-converted and overwritten.
 *
 * `enzymeSets`, the display view toggles, `appearance`, `hybridization`,
 * `assembly` and `goldenGate` are optional when reading an older file so a
 * settings file written before they existed still loads; a missing section
 * becomes the documented default. Updates require all of them, so an outdated
 * renderer cannot silently erase saved sets, reset the user's view choices,
 * revert the appearance, change the primer analysis policy, reset the assembly
 * defaults or reset the Golden Gate preferences.
 */
function validateSettingsValues(
  value: unknown,
  options: {
    readonly allowMissingEnzymeSets?: boolean;
    readonly allowMissingViewOptions?: boolean;
    readonly allowMissingAppearance?: boolean;
    readonly allowMissingHybridization?: boolean;
    readonly allowMissingAssembly?: boolean;
    readonly allowMissingGoldenGate?: boolean;
  } = {},
): SettingsParseResult {
  if (!isRecord(value)) return invalidSettings("Settings must be an object", "$");
  const enzymeSetsPresent = hasOwn(value, "enzymeSets");
  const hybridizationPresent = hasOwn(value, "hybridization");
  const assemblyPresent = hasOwn(value, "assembly");
  const goldenGatePresent = hasOwn(value, "goldenGate");
  const keys = settingsKeys({
    enzymeSets: enzymeSetsPresent,
    hybridization: hybridizationPresent,
    assembly: assemblyPresent,
    goldenGate: goldenGatePresent,
  });
  if (!hasExactKeys(value, keys)) {
    return invalidSettings(`Settings must contain exactly ${keys.join(", ")}`, "$");
  }
  const general = parseGeneral(value["general"]);
  if (!general.ok) return general;
  const display = parseDisplay(value["display"], options);
  if (!display.ok) return display;
  const enzymeSets = parseEnzymeSetsGroup(value, enzymeSetsPresent, options.allowMissingEnzymeSets);
  if (!enzymeSets.ok) return enzymeSets;
  const hybridization = parseHybridizationGroup(
    value,
    hybridizationPresent,
    options.allowMissingHybridization,
  );
  if (!hybridization.ok) return hybridization;
  const assembly = parseAssemblyGroup(value, assemblyPresent, options.allowMissingAssembly);
  if (!assembly.ok) return assembly;
  const goldenGate = parseGoldenGateGroup(value, goldenGatePresent, options.allowMissingGoldenGate);
  if (!goldenGate.ok) return goldenGate;
  return {
    ok: true,
    settings: {
      general: general.general,
      display: display.display,
      enzymeSets: { userSets: enzymeSets.userSets },
      hybridization: hybridization.hybridization,
      assembly: assembly.assembly,
      goldenGate: goldenGate.goldenGate,
    },
  };
}

type EnzymeSetsParseResult =
  | { readonly ok: true; readonly userSets: readonly EnzymeSetEntry[] }
  | { readonly ok: false; readonly message: string; readonly diagnostics: readonly Diagnostic[] };

type EnzymeSetsFailure = Extract<EnzymeSetsParseResult, { readonly ok: false }>;

function invalidEnzymeSets(message: string, path: string): EnzymeSetsFailure {
  return {
    ok: false,
    message,
    diagnostics: [diagnostic("settings.invalid", path, message)],
  };
}

function parseSetName(
  value: unknown,
  path: string,
): { readonly ok: true; readonly name: string } | EnzymeSetsFailure {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) {
    return invalidEnzymeSets(`A set at ${path} must have a non-empty trimmed name`, `${path}.name`);
  }
  if (value.length > SETTINGS_ENZYME_SET_LIMITS.maxNameLength) {
    return invalidEnzymeSets(
      `A set name must be at most ${String(SETTINGS_ENZYME_SET_LIMITS.maxNameLength)} characters`,
      `${path}.name`,
    );
  }
  return { ok: true, name: value };
}

/** Set names are unique case-insensitively; the first spelling wins. */
function registerSetName(
  name: string,
  path: string,
  seen: Set<string>,
): { readonly ok: true } | EnzymeSetsFailure {
  const key = name.toLowerCase();
  if (seen.has(key)) {
    return invalidEnzymeSets(
      `Set names must be unique; ${JSON.stringify(name)} appears more than once`,
      `${path}.name`,
    );
  }
  seen.add(key);
  return { ok: true };
}

function parseEnzymeNames(
  value: unknown,
  path: string,
): { readonly ok: true; readonly names: readonly string[] } | EnzymeSetsFailure {
  if (!Array.isArray(value)) {
    return invalidEnzymeSets(`The enzymes at ${path} must be an array`, `${path}.enzymes`);
  }
  if (value.length > SETTINGS_ENZYME_SET_LIMITS.maxEnzymes) {
    return invalidEnzymeSets(
      `A set must hold at most ${String(SETTINGS_ENZYME_SET_LIMITS.maxEnzymes)} enzyme names`,
      `${path}.enzymes`,
    );
  }
  const names: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const enzyme: unknown = value[index];
    if (typeof enzyme !== "string" || enzyme.length === 0 || enzyme.length > 40) {
      return invalidEnzymeSets(
        `The enzyme at ${path}.enzymes[${String(index)}] must be a non-empty name of at most 40 characters`,
        `${path}.enzymes[${String(index)}]`,
      );
    }
    names.push(enzyme);
  }
  return { ok: true, names };
}

function parseEnzymeSetEntry(
  value: unknown,
  index: number,
  seen: Set<string>,
): { readonly ok: true; readonly entry: EnzymeSetEntry } | EnzymeSetsFailure {
  const path = `$.enzymeSets.userSets[${String(index)}]`;
  if (!isRecord(value) || !hasExactKeys(value, ["name", "enzymes"])) {
    return invalidEnzymeSets(`A set at ${path} must contain exactly name and enzymes`, path);
  }
  const name = parseSetName(value["name"], path);
  if (!name.ok) return name;
  const unique = registerSetName(name.name, path, seen);
  if (!unique.ok) return unique;
  const enzymes = parseEnzymeNames(value["enzymes"], path);
  if (!enzymes.ok) return enzymes;
  return { ok: true, entry: { name: name.name, enzymes: [...enzymes.names] } };
}

function validateEnzymeSets(value: unknown): EnzymeSetsParseResult {
  if (!isRecord(value) || !hasExactKeys(value, ["userSets"])) {
    return invalidEnzymeSets("enzymeSets must contain exactly userSets", "$.enzymeSets");
  }
  const sets = value["userSets"];
  if (!Array.isArray(sets)) {
    return invalidEnzymeSets("userSets must be an array", "$.enzymeSets.userSets");
  }
  if (sets.length > SETTINGS_ENZYME_SET_LIMITS.maxSets) {
    return invalidEnzymeSets(
      `At most ${String(SETTINGS_ENZYME_SET_LIMITS.maxSets)} named enzyme sets are supported`,
      "$.enzymeSets.userSets",
    );
  }
  const seen = new Set<string>();
  const parsed: EnzymeSetEntry[] = [];
  for (let index = 0; index < sets.length; index += 1) {
    const entry = parseEnzymeSetEntry(sets[index], index, seen);
    if (!entry.ok) return entry;
    parsed.push(entry.entry);
  }
  return { ok: true, userSets: parsed };
}

/** Parse the settings file. A null file is the default settings. */
export function parseSettingsFile(text: string | null): SettingsParseResult {
  if (text === null) return { ok: true, settings: DEFAULT_SETTINGS };
  if (text.length > SETTINGS_LIMITS.maxFileBytes) {
    return {
      ok: false,
      message: "The settings file exceeds the supported size",
      diagnostics: [
        diagnostic(
          "settings.file-too-large",
          "$",
          `Settings file must be at most ${String(SETTINGS_LIMITS.maxFileBytes)} bytes`,
        ),
      ],
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return {
      ok: false,
      message: "The settings file is not valid JSON",
      diagnostics: [diagnostic("settings.invalid-json", "$", "Settings file is not valid JSON")],
    };
  }
  if (!isRecord(raw) || !hasExactKeys(raw, ["schemaVersion", "settings"])) {
    return {
      ok: false,
      message: "The settings file has an unexpected shape",
      diagnostics: [
        diagnostic(
          "settings.invalid-envelope",
          "$",
          "Settings file must contain exactly schemaVersion and settings",
        ),
      ],
    };
  }
  if (raw["schemaVersion"] !== SETTINGS_FILE_VERSION) {
    return {
      ok: false,
      message: "The settings file has an unsupported schema version",
      diagnostics: [
        diagnostic(
          "settings.unsupported-version",
          "$.schemaVersion",
          `Expected schema version ${String(SETTINGS_FILE_VERSION)}`,
        ),
      ],
    };
  }
  return validateSettingsValues(raw["settings"], {
    allowMissingEnzymeSets: true,
    allowMissingViewOptions: true,
    // Reason: an install that predates dark mode has no appearance key; it must
    // keep today's light look, so the missing key maps to light, not system.
    allowMissingAppearance: true,
    // Reason: a settings file written before the policy existed keeps the
    // frozen exact/8-base/10 °C analysis instead of refusing to load.
    allowMissingHybridization: true,
    // Reason: a settings file written before the wizard parameters were
    // persisted keeps the documented 60 °C/50 °C/Tm defaults instead of
    // refusing to load.
    allowMissingAssembly: true,
    // Reason: a settings file written before Golden Gate settings existed
    // keeps all nine enzymes, BsaI and choose-set on instead of refusing.
    allowMissingGoldenGate: true,
  });
}

export function serializeSettingsFile(settings: SettingsValues): string {
  return `${JSON.stringify(
    {
      schemaVersion: SETTINGS_FILE_VERSION,
      settings: {
        general: { openFilesFullScreen: settings.general.openFilesFullScreen },
        display: {
          showInfoPanel: settings.display.showInfoPanel,
          showFeatureLabels: settings.display.showFeatureLabels,
          showCutsiteLabels: settings.display.showCutsiteLabels,
          showReverseStrand: settings.display.showReverseStrand,
          appearance: settings.display.appearance,
        },
        enzymeSets: {
          userSets: settings.enzymeSets.userSets.map((set) => ({
            name: set.name,
            enzymes: [...set.enzymes],
          })),
        },
        hybridization: {
          smallTemplatePolicy: { ...settings.hybridization.smallTemplatePolicy },
          largeTemplatePolicy: { ...settings.hybridization.largeTemplatePolicy },
          largeTemplateThresholdBases: settings.hybridization.largeTemplateThresholdBases,
        },
        assembly: {
          targetTmCelsius: settings.assembly.targetTmCelsius,
          overlapTmTarget: settings.assembly.overlapTmTarget,
          overlapMode: settings.assembly.overlapMode,
          phosphorylate5Prime: settings.assembly.phosphorylate5Prime,
          keepOpenAfterAssemble: settings.assembly.keepOpenAfterAssemble,
          // GU1: the editable overlap request is additive. A value the reader
          // defaulted is written explicitly so the next session sees the same
          // numbers, and an older file simply gains them on its next save.
          fixedOverlapLength:
            settings.assembly.fixedOverlapLength ?? DEFAULT_OVERLAP_SETTINGS.fixedOverlapLength,
          overlapLengthMin:
            settings.assembly.overlapLengthMin ?? DEFAULT_OVERLAP_SETTINGS.overlapLengthMin,
          overlapLengthMax:
            settings.assembly.overlapLengthMax ?? DEFAULT_OVERLAP_SETTINGS.overlapLengthMax,
          overlapLengthTarget:
            settings.assembly.overlapLengthTarget ?? DEFAULT_OVERLAP_SETTINGS.overlapLengthTarget,
          // R3: the version field is additive and presence-only. A legacy group
          // that never stored it writes back byte-identically; a group that has
          // it (including a deliberate v2-shared choice) round-trips its value.
          ...(settings.assembly.overlapSemantics === undefined
            ? {}
            : { overlapSemantics: settings.assembly.overlapSemantics }),
        },
        goldenGate: {
          enabledEnzymes: [...settings.goldenGate.enabledEnzymes],
          defaultEnzyme: settings.goldenGate.defaultEnzyme,
          chooseSetWhenSimulating: settings.goldenGate.chooseSetWhenSimulating,
        },
      },
    },
    null,
    2,
  )}\n`;
}

function failure(code: "invalid-settings" | "settings-failed", message: string): DocumentRefusal {
  return documentRefusal(code, message);
}

export function createSettings(ports: { readonly files: SettingsFilePort }): SettingsService {
  function readState():
    | { readonly kind: "ok"; readonly settings: SettingsValues }
    | { readonly kind: "refused"; readonly refusal: DocumentRefusal } {
    let text: string | null;
    try {
      text = ports.files.readSettings();
    } catch {
      return {
        kind: "refused",
        refusal: failure("invalid-settings", "The settings file could not be read"),
      };
    }
    const parsed = parseSettingsFile(text);
    if (!parsed.ok) {
      return {
        kind: "refused",
        refusal: documentRefusal("invalid-settings", parsed.message, parsed.diagnostics),
      };
    }
    return { kind: "ok", settings: parsed.settings };
  }

  return {
    read(): SettingsResponse {
      const state = readState();
      if (state.kind === "refused") return state.refusal;
      return { ok: true, settings: state.settings };
    },

    update(payload: unknown): SettingsResponse {
      const state = readState();
      if (state.kind === "refused") return state.refusal;
      const validated = validateSettingsValues(payload);
      if (!validated.ok) {
        return documentRefusal("invalid-payload", validated.message, validated.diagnostics);
      }
      const bytes = new TextEncoder().encode(serializeSettingsFile(validated.settings));
      if (bytes.length > SETTINGS_LIMITS.maxFileBytes) {
        return failure("settings-failed", "The settings file would exceed the supported size");
      }
      try {
        ports.files.writeSettings(bytes);
      } catch {
        return failure("settings-failed", "The settings file could not be written");
      }
      return { ok: true, settings: validated.settings };
    },
  };
}
