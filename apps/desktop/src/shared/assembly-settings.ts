/**
 * Persisted assembly-wizard design parameters.
 *
 * These are the primer design parameters a fresh dialog starts with: the
 * binding Tm target, the overlap-duplex Tm target, the overlap rule and the
 * optional 5' phosphorylation request. They are read when the dialog opens and
 * written only after a successful Assemble, so a committed design is never
 * redesigned by a later session.
 *
 * Per-assembly choices stay with the dialog: the declared product topology, the
 * optional vector amplification and the opt-in PCR documents describe one
 * product, not a durable preference, so persisting them would change every
 * later dialog. Document- and selection-derived values (`gibsonVectorDefaults`)
 * are deliberately not part of this shape either.
 *
 * The keep-open choice is the one member the Preferences dialog owns; the
 * wizard only reads it. Everything here follows the hybridization group: the
 * settings file is untrusted input, so the reader refuses a malformed member by
 * name and a missing group on an older file falls back to the defaults below.
 */
import { SCIENCE_PARAMETER_LIMITS } from "@slapgene/science";

/** The primer design's overlap rule: a duplex Tm target or a fixed length. */
export type AssemblyOverlapMode = "tm" | "length";

/**
 * GX5: what an overlap number means. `v1-arm` (the legacy default) is a homology
 * arm added to each primer; `v2-shared` is the requested shared terminal
 * overlap at a junction. An old saved 40 is always `v1-arm`.
 */
export type OverlapSemantics = "v1-arm" | "v2-shared";

export interface AssemblySettings {
  /** Binding Tm target for designed primers; the guide's default is 60 °C. */
  readonly targetTmCelsius: number;
  /** Independent overlap-duplex Tm target; the guide's default is 50 °C. */
  readonly overlapTmTarget: number;
  /** Whether the overlap is chosen by Tm target or by fixed length. */
  readonly overlapMode: AssemblyOverlapMode;
  /**
   * Request 5' phosphorylation on every designed oligo. This is optional
   * synthesis metadata: it is forwarded to the science parameter of the same
   * name and never changes the assembled residues or the overlap choice.
   */
  readonly phosphorylate5Prime: boolean;
  /** Leave the Assemble dialog open after a product is created. */
  readonly keepOpenAfterAssemble: boolean;
  /**
   * Editable overlap request. All four are optional: an older settings file
   * loads with the documented defaults, and only a malformed present value is
   * refused. The fixed length may exceed the documented window when a neighbour
   * is long enough; the science refuses a shortfall by name.
   */
  readonly fixedOverlapLength?: number;
  readonly overlapLengthMin?: number;
  readonly overlapLengthMax?: number;
  readonly overlapLengthTarget?: number;
  /** GX5: absent means the legacy `v1-arm` meaning, never a silent reinterpretation. */
  readonly overlapSemantics?: OverlapSemantics;
}

/** The overlap rules the wizard can express. */
export const ASSEMBLY_OVERLAP_MODES = ["tm", "length"] as const;

/**
 * Bounds the persisted settings reader; the wizard validates its own request
 * against the science window, and a value outside this range is refused.
 */
export const ASSEMBLY_SETTINGS_LIMITS = Object.freeze({
  /** The annealing target shares the science's documented bound set. */
  targetTmCelsius: SCIENCE_PARAMETER_LIMITS.targetTmCelsius,
  // The persisted overlap-duplex target keeps the wider 0-100 range so an older
  // file still loads; the science refuses a value outside its supported window
  // by name instead of clamping it.
  overlapTmTarget: Object.freeze({ min: 0, max: 100 }),
});

/**
 * The editable overlap defaults, drawn from the science's documented window.
 * They are applied by the reader when an older file omits the new optional
 * fields, and the writer emits the full set explicitly so a later session reads
 * back the same four numbers.
 */
export const DEFAULT_OVERLAP_SETTINGS = Object.freeze({
  fixedOverlapLength: SCIENCE_PARAMETER_LIMITS.overlapLength.max,
  overlapLengthMin: SCIENCE_PARAMETER_LIMITS.overlapLength.min,
  overlapLengthMax: 25,
  overlapLengthTarget: 20,
});

/**
 * The documented SlapGene defaults. They are the values the wizard used before
 * they were persisted, so an older settings file changes nothing.
 */
export const DEFAULT_ASSEMBLY_SETTINGS: AssemblySettings = Object.freeze({
  targetTmCelsius: 60,
  overlapTmTarget: 50,
  overlapMode: "tm",
  phosphorylate5Prime: false,
  keepOpenAfterAssemble: false,
  // GU1: the editable overlap request is part of the documented defaults, so a
  // missing group and an older file both load one complete value.
  ...DEFAULT_OVERLAP_SETTINGS,
});

export function isAssemblyOverlapMode(value: unknown): value is AssemblyOverlapMode {
  return ASSEMBLY_OVERLAP_MODES.some((mode) => mode === value);
}

/**
 * The four optional overlap members compare by their documented defaults, and
 * the additive version field compares by its legacy `v1-arm` default. A group
 * that omits the field therefore equals one that explicitly stores `v1-arm`:
 * they mean the same thing and neither may trigger a settings rewrite.
 */
function overlapSettingsEqual(left: AssemblySettings, right: AssemblySettings): boolean {
  for (const field of OVERLAP_KEYS) {
    const fallback = DEFAULT_OVERLAP_SETTINGS[field];
    if ((left[field] ?? fallback) !== (right[field] ?? fallback)) return false;
  }
  return overlapSemanticsOf(left) === overlapSemanticsOf(right);
}

/** Check one group member for equality; every member is a primitive. */
export function assemblySettingsEqual(left: AssemblySettings, right: AssemblySettings): boolean {
  return (
    left.targetTmCelsius === right.targetTmCelsius &&
    left.overlapTmTarget === right.overlapTmTarget &&
    left.overlapMode === right.overlapMode &&
    left.phosphorylate5Prime === right.phosphorylate5Prime &&
    left.keepOpenAfterAssemble === right.keepOpenAfterAssemble &&
    overlapSettingsEqual(left, right)
  );
}

/** One member a persisted group reader can refuse by name. */
export type AssemblySettingsField = keyof AssemblySettings;

/**
 * The result of reading an untrusted assembly group.
 *
 * `shape` means the value is not a group at all (a wrong type, a missing
 * member or an unknown key). A field issue names the member and one message, so
 * the settings validator can refuse it by its own path.
 */
type AssemblySettingsRead =
  | { readonly ok: true; readonly assembly: AssemblySettings }
  | { readonly ok: false; readonly kind: "shape" }
  | {
      readonly ok: false;
      readonly kind: "field";
      readonly field: AssemblySettingsField;
      readonly message: string;
    };

const ASSEMBLY_KEYS = [
  "targetTmCelsius",
  "overlapTmTarget",
  "overlapMode",
  "phosphorylate5Prime",
  "keepOpenAfterAssemble",
  "fixedOverlapLength",
  "overlapLengthMin",
  "overlapLengthMax",
  "overlapLengthTarget",
  "overlapSemantics",
] as const satisfies readonly AssemblySettingsField[];

/**
 * The four members GP13-1 shipped before `phosphorylate5Prime` existed. They are
 * still required, so an older file loads with the new member defaulted to false
 * instead of the whole settings file being refused on upgrade.
 */
const ASSEMBLY_GP13_1_KEYS = [
  "targetTmCelsius",
  "overlapTmTarget",
  "overlapMode",
  "keepOpenAfterAssemble",
] as const satisfies readonly AssemblySettingsField[];

const ASSEMBLY_KEY_SET: ReadonlySet<string> = new Set(ASSEMBLY_KEYS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * True for the current five-member group and for the four-member group GP13-1
 * wrote. Every legacy member is still required and no unknown key is accepted,
 * so this only widens the reader by the one optional member; the writer always
 * emits all five.
 */
function hasRecognizedKeys(value: Record<string, unknown>): boolean {
  if (!ASSEMBLY_GP13_1_KEYS.every((key) => Object.hasOwn(value, key))) return false;
  return Object.keys(value).every((key) => ASSEMBLY_KEY_SET.has(key));
}

function readTemperature(
  value: unknown,
  limits: { readonly min: number; readonly max: number },
  label: string,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < limits.min ||
    value > limits.max
  ) {
    return {
      ok: false,
      message: `${label} must be a number from ${String(limits.min)} to ${String(limits.max)}`,
    };
  }
  return { ok: true, value };
}

function readBoolean(
  value: unknown,
  label: string,
):
  | { readonly ok: true; readonly value: boolean }
  | { readonly ok: false; readonly message: string } {
  if (typeof value !== "boolean") return { ok: false, message: `${label} must be a boolean` };
  return { ok: true, value };
}

/**
 * One optional overlap length. Absent means the documented default; a present
 * value must be a positive whole number of bases. No upper bound is invented:
 * a longer request is allowed when a neighbour can supply it, and the science
 * refuses a shortfall by name.
 */
function readOptionalLength(
  group: Record<string, unknown>,
  field: keyof typeof DEFAULT_OVERLAP_SETTINGS,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  if (!Object.hasOwn(group, field)) return { ok: true, value: DEFAULT_OVERLAP_SETTINGS[field] };
  const value = group[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return { ok: false, message: `${field} must be a positive whole number of bases` };
  }
  return { ok: true, value };
}

type OverlapFields = Pick<
  AssemblySettings,
  "fixedOverlapLength" | "overlapLengthMin" | "overlapLengthMax" | "overlapLengthTarget"
>;

const OVERLAP_KEYS = [
  "fixedOverlapLength",
  "overlapLengthMin",
  "overlapLengthMax",
  "overlapLengthTarget",
] as const satisfies readonly (keyof OverlapFields)[];

/** Read the optional overlap members, naming the first malformed one. */
function readOverlapFields(
  group: Record<string, unknown>,
):
  | { readonly ok: true; readonly fields: OverlapFields }
  | { readonly ok: false; readonly field: AssemblySettingsField; readonly message: string } {
  const fields: Partial<{ -readonly [K in keyof OverlapFields]: OverlapFields[K] }> = {};
  for (const field of OVERLAP_KEYS) {
    const read = readOptionalLength(group, field);
    if (!read.ok) return { ok: false, field, message: read.message };
    fields[field] = read.value;
  }
  return { ok: true, fields };
}

function fieldIssue(
  field: AssemblySettingsField,
  message: string,
): Extract<AssemblySettingsRead, { readonly ok: false; readonly kind: "field" }> {
  return { ok: false, kind: "field", field, message };
}

/**
 * Read one untrusted assembly group, or say which member is wrong.
 *
 * This is the single shape/bounds reader the settings validator calls, so an
 * invalid value is refused by its own path instead of being repaired. A
 * GP13-1 group without `phosphorylate5Prime` is the one accepted older shape:
 * the absent member becomes false, never a rewritten or guessed value.
 */
// eslint-disable-next-line complexity -- GX5: the additive versioned overlap semantics field joins the existing validated setting fields; one reader keeps old groups unchanged
export function readAssemblySettings(value: unknown): AssemblySettingsRead {
  if (!isRecord(value) || !hasRecognizedKeys(value)) {
    return { ok: false, kind: "shape" };
  }
  const targetTmCelsius = readTemperature(
    value["targetTmCelsius"],
    ASSEMBLY_SETTINGS_LIMITS.targetTmCelsius,
    "targetTmCelsius",
  );
  if (!targetTmCelsius.ok) return fieldIssue("targetTmCelsius", targetTmCelsius.message);
  const overlapTmTarget = readTemperature(
    value["overlapTmTarget"],
    ASSEMBLY_SETTINGS_LIMITS.overlapTmTarget,
    "overlapTmTarget",
  );
  if (!overlapTmTarget.ok) return fieldIssue("overlapTmTarget", overlapTmTarget.message);
  const overlapMode = value["overlapMode"];
  if (!isAssemblyOverlapMode(overlapMode)) {
    return fieldIssue(
      "overlapMode",
      `overlapMode must be one of ${ASSEMBLY_OVERLAP_MODES.join(", ")}`,
    );
  }
  const phosphorylate5Prime = Object.hasOwn(value, "phosphorylate5Prime")
    ? readBoolean(value["phosphorylate5Prime"], "phosphorylate5Prime")
    : ({ ok: true, value: false } as const);
  if (!phosphorylate5Prime.ok)
    return fieldIssue("phosphorylate5Prime", phosphorylate5Prime.message);
  const keepOpenAfterAssemble = readBoolean(
    value["keepOpenAfterAssemble"],
    "keepOpenAfterAssemble",
  );
  if (!keepOpenAfterAssemble.ok)
    return fieldIssue("keepOpenAfterAssemble", keepOpenAfterAssemble.message);
  const overlap = readOverlapFields(value);
  if (!overlap.ok) return fieldIssue(overlap.field, overlap.message);
  let semantics: OverlapSemantics | undefined;
  if (Object.hasOwn(value, "overlapSemantics")) {
    const candidate = value["overlapSemantics"];
    if (candidate !== "v1-arm" && candidate !== "v2-shared") {
      return fieldIssue(
        "overlapSemantics",
        "overlapSemantics must be v1-arm or v2-shared; an old setting without it stays v1-arm",
      );
    }
    semantics = candidate;
  }
  return {
    ok: true,
    assembly: {
      targetTmCelsius: targetTmCelsius.value,
      overlapTmTarget: overlapTmTarget.value,
      overlapMode,
      phosphorylate5Prime: phosphorylate5Prime.value,
      keepOpenAfterAssemble: keepOpenAfterAssemble.value,
      ...overlap.fields,
      ...(semantics === undefined ? {} : { overlapSemantics: semantics }),
    },
  };
}

/**
 * GX5: a saved group without the version field is legacy per-primer-arm
 * settings. No History fact is rewritten on load.
 */
export function overlapSemanticsOf(settings: {
  readonly overlapSemantics?: OverlapSemantics;
}): OverlapSemantics {
  return settings.overlapSemantics === "v2-shared" ? "v2-shared" : "v1-arm";
}
