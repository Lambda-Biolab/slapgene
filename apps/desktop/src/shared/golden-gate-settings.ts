/**
 * Persisted Golden Gate preferences.
 *
 * Golden Gate Assembly is restricted to the nine supported Type IIS enzymes
 * in the `@slapgene/science` catalog. The user may enable a subset for a
 * simulation, choose which enabled enzyme a fresh dialog starts on, and decide
 * whether the enabled set is chosen when simulating Golden Gate Assembly.
 *
 * Like the other settings groups, the stored group is untrusted input: a
 * missing group in an older settings file maps to the defaults on read, while
 * a present malformed group is refused by its own named field. The writer
 * always emits the full group.
 */
import {
  GOLDEN_GATE_DEFAULT_ENZYME,
  GOLDEN_GATE_ENZYMES,
  type GoldenGateEnzyme,
} from "@slapgene/science";

/** One supported Golden Gate enzyme name. */
export type GoldenGateEnzymeName = GoldenGateEnzyme;

/** The supported enzymes in the science catalog's documented menu order. */
export const GOLDEN_GATE_SETTINGS_ENZYME_NAMES: readonly GoldenGateEnzymeName[] = Object.freeze(
  GOLDEN_GATE_ENZYMES.map((enzyme) => enzyme.name as GoldenGateEnzymeName),
);

/** The persisted Golden Gate preferences group. */
export interface GoldenGateSettings {
  /** Non-empty subset of the supported names, without duplicates. */
  readonly enabledEnzymes: readonly GoldenGateEnzymeName[];
  /** The default enzyme a fresh simulation starts on; must be enabled. */
  readonly defaultEnzyme: GoldenGateEnzymeName;
  /** Whether to choose the enabled enzyme set when simulating. */
  readonly chooseSetWhenSimulating: boolean;
}

/** The documented defaults: every supported enzyme, BsaI, choose-set on. */
export const DEFAULT_GOLDEN_GATE_SETTINGS: GoldenGateSettings = Object.freeze({
  enabledEnzymes: Object.freeze([...GOLDEN_GATE_SETTINGS_ENZYME_NAMES]),
  defaultEnzyme: GOLDEN_GATE_DEFAULT_ENZYME,
  chooseSetWhenSimulating: true,
});

/** True for a supported Golden Gate enzyme name. */
function isGoldenGateEnzymeName(value: unknown): value is GoldenGateEnzymeName {
  return (
    typeof value === "string" &&
    GOLDEN_GATE_SETTINGS_ENZYME_NAMES.includes(value as GoldenGateEnzymeName)
  );
}

/**
 * Equality of two groups. The enabled list is a set by meaning, so the same
 * names in a different order are equal; duplicates are not valid settings.
 */
export function goldenGateSettingsEqual(
  left: GoldenGateSettings,
  right: GoldenGateSettings,
): boolean {
  if (
    left.defaultEnzyme !== right.defaultEnzyme ||
    left.chooseSetWhenSimulating !== right.chooseSetWhenSimulating ||
    left.enabledEnzymes.length !== right.enabledEnzymes.length
  ) {
    return false;
  }
  const rightEnabled = new Set(right.enabledEnzymes);
  return left.enabledEnzymes.every((name) => rightEnabled.has(name));
}

/**
 * The first user-facing validity problem with a draft, or null when valid.
 * The dialog uses this for its visible refusal and disabled Save state; the
 * settings reader reports the same rules by named field with paths.
 */
export function goldenGateSettingsProblem(settings: GoldenGateSettings): string | null {
  const enabled = settings.enabledEnzymes;
  if (enabled.length === 0) return "Select at least one Golden Gate enzyme.";
  const seen = new Set<string>();
  for (const name of enabled) {
    if (!isGoldenGateEnzymeName(name)) {
      return `${String(name)} is not a supported Golden Gate enzyme.`;
    }
    if (seen.has(name)) {
      return `The enabled set repeats ${name}; each enzyme may be selected once.`;
    }
    seen.add(name);
  }
  if (!isGoldenGateEnzymeName(settings.defaultEnzyme)) {
    return "Choose a supported Golden Gate default enzyme.";
  }
  if (!seen.has(settings.defaultEnzyme)) {
    return "The default Golden Gate enzyme must be one of the enabled enzymes.";
  }
  if (typeof settings.chooseSetWhenSimulating !== "boolean") {
    return "Choose the enabled set when simulating must be true or false.";
  }
  return null;
}

/** One member a persisted group reader can refuse by name. */
type GoldenGateSettingsField = keyof GoldenGateSettings;

type GoldenGateSettingsRead =
  | { readonly ok: true; readonly goldenGate: GoldenGateSettings }
  | { readonly ok: false; readonly kind: "shape" }
  | {
      readonly ok: false;
      readonly kind: "field";
      readonly field: GoldenGateSettingsField;
      readonly message: string;
    };

const GOLDEN_GATE_KEYS = [
  "enabledEnzymes",
  "defaultEnzyme",
  "chooseSetWhenSimulating",
] as const satisfies readonly GoldenGateSettingsField[];

const GOLDEN_GATE_KEY_SET: ReadonlySet<string> = new Set(GOLDEN_GATE_KEYS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldIssue(
  field: GoldenGateSettingsField,
  message: string,
): Extract<GoldenGateSettingsRead, { readonly ok: false; readonly kind: "field" }> {
  return { ok: false, kind: "field", field, message };
}

type EnabledEnzymesRead =
  | { readonly ok: true; readonly enabled: readonly GoldenGateEnzymeName[] }
  | { readonly ok: false; readonly message: string };

function hasGoldenGateKeys(value: Record<string, unknown>): boolean {
  const own = Object.keys(value);
  return (
    own.length === GOLDEN_GATE_KEYS.length &&
    GOLDEN_GATE_KEYS.every((key) => Object.hasOwn(value, key)) &&
    own.every((key) => GOLDEN_GATE_KEY_SET.has(key))
  );
}

function readEnabledEnzymes(value: unknown): EnabledEnzymesRead {
  if (!Array.isArray(value)) {
    return {
      ok: false,
      message: "enabledEnzymes must be an array of supported Golden Gate enzyme names",
    };
  }
  if (value.length === 0) {
    return { ok: false, message: "enabledEnzymes must name at least one Golden Gate enzyme" };
  }
  const seen = new Set<string>();
  const enabled: GoldenGateEnzymeName[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const candidate: unknown = value[index];
    if (!isGoldenGateEnzymeName(candidate)) {
      return {
        ok: false,
        message: `enabledEnzymes[${String(index)}] must be one of ${GOLDEN_GATE_SETTINGS_ENZYME_NAMES.join(", ")}`,
      };
    }
    if (seen.has(candidate)) {
      return {
        ok: false,
        message: `enabledEnzymes repeats ${candidate}; each enzyme may appear once`,
      };
    }
    seen.add(candidate);
    enabled.push(candidate);
  }
  return { ok: true, enabled };
}

/**
 * Read one untrusted Golden Gate group. An unknown or missing key is a shape
 * failure; a malformed member names its own field and one message so the
 * settings validator can refuse it by path.
 */
export function readGoldenGateSettings(value: unknown): GoldenGateSettingsRead {
  if (!isRecord(value) || !hasGoldenGateKeys(value)) {
    return { ok: false, kind: "shape" };
  }
  const enabledRead = readEnabledEnzymes(value["enabledEnzymes"]);
  if (!enabledRead.ok) return fieldIssue("enabledEnzymes", enabledRead.message);
  const enabled = enabledRead.enabled;
  const rawDefault = value["defaultEnzyme"];
  if (!isGoldenGateEnzymeName(rawDefault)) {
    return fieldIssue(
      "defaultEnzyme",
      `defaultEnzyme must be one of ${GOLDEN_GATE_SETTINGS_ENZYME_NAMES.join(", ")}`,
    );
  }
  if (!enabled.includes(rawDefault)) {
    return fieldIssue("defaultEnzyme", "defaultEnzyme must be one of the enabled enzymes");
  }
  const rawChoose = value["chooseSetWhenSimulating"];
  if (typeof rawChoose !== "boolean") {
    return fieldIssue("chooseSetWhenSimulating", "chooseSetWhenSimulating must be a boolean");
  }
  return {
    ok: true,
    goldenGate: {
      enabledEnzymes: enabled,
      defaultEnzyme: rawDefault,
      chooseSetWhenSimulating: rawChoose,
    },
  };
}
