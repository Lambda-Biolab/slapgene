/**
 * Named enzyme sets: the bundled list, the menu source, user-set validation and
 * a tabular set file.
 *
 * This module never carries a second enzyme table. `enzyme-model.ts` owns the
 * 612-record science catalog; a bundled set is a deterministic predicate over
 * `ENZYME_CATALOG`, and a set the catalog cannot express is listed in
 * `OMITTED_BUILT_IN_SETS` with the reason instead of being approximated.
 *
 * A set is a flat list of catalog names. New names are unique case-insensitively
 * across the bundled and saved sets, because the menu action id and the set
 * resolver key on the name. A set stored by an older build with a colliding name
 * gets a namespaced action id instead, so it stays reachable from the menu.
 */
import type { EnzymeDefinition } from "@slapgene/science";

import { SETTINGS_ENZYME_SET_LIMITS, type EnzymeSetEntry } from "../../shared/ipc";
import {
  DEFAULT_ENZYME_SELECTION,
  DEFAULT_ENZYME_SET_NAME,
  ENZYME_CATALOG,
  ENZYME_SET_LIMITS,
  doubleCutterRefusal,
  normaliseEnzymeSelection,
  unrecognisedEnzymeNames,
  type EnzymeAnalysisFailure,
} from "./enzyme-model";

export type { EnzymeSetEntry } from "../../shared/ipc";

/** Settings bound for a named set; the dialog and this module share one object. */
export { ENZYME_SET_LIMITS } from "./enzyme-model";

/** A bundled set derived from the shipped catalog. */
export interface BuiltInEnzymeSet {
  /** Stable id, independent of the display name. */
  readonly id: string;
  readonly name: string;
  /** Catalog-ordered enzyme names. */
  readonly enzymes: readonly string[];
  readonly count: number;
}

/** A reviewed bundled set the catalog cannot express, with the named reason. */
export interface OmittedEnzymeSet {
  readonly name: string;
  readonly reason: string;
}

/**
 * Type IIS cuts outside the recognition site; the catalog carries the cut
 * offsets, so the predicate is exact and needs no supplier metadata.
 *
 * This yields 96 records. The reviewed SnapGene submenu shows 70 or 71,
 * depending on the capture, because its supplier database flags Type IIS
 * independently; the count shown here is the one this catalog supports, and
 * the unit test locks it against the catalog.
 */
export function isTypeIisEnzyme(enzyme: EnzymeDefinition): boolean {
  return enzyme.cutFwd > enzyme.site.length || enzyme.cutRev > enzyme.site.length;
}

const COMMON_CUTTERS: BuiltInEnzymeSet = Object.freeze({
  id: "common-cutters",
  name: DEFAULT_ENZYME_SET_NAME,
  enzymes: Object.freeze([...DEFAULT_ENZYME_SELECTION]),
  count: DEFAULT_ENZYME_SELECTION.length,
});

const TYPE_IIS_ENZYMES: readonly string[] = Object.freeze(
  ENZYME_CATALOG.filter(isTypeIisEnzyme).map((enzyme) => enzyme.name),
);

const TYPE_IIS: BuiltInEnzymeSet = Object.freeze({
  id: "type-iis",
  name: "Type IIS",
  enzymes: TYPE_IIS_ENZYMES,
  count: TYPE_IIS_ENZYMES.length,
});

/** The bundled list, in menu order; only sets the catalog can express. */
export const BUILT_IN_ENZYME_SETS: readonly BuiltInEnzymeSet[] = Object.freeze([
  COMMON_CUTTERS,
  TYPE_IIS,
]);

/**
 * Every reviewed bundled set that is deliberately absent.
 *
 * Supplier sets need a supplier field; cutter-count sets need the open
 * sequence's site count; Golden Gate is a curated vendor kit list; the catalog
 * describes double-strand cuts only, so it has no nicking records. Each is
 * omitted by name rather than guessed from a proxy.
 */
export const OMITTED_BUILT_IN_SETS: readonly OmittedEnzymeSet[] = Object.freeze([
  {
    name: "All Commercial",
    reason:
      "The catalog carries no supplier or commercial flag, and the reviewed set counts a 686-record supplier database rather than this 612-record science list",
  },
  {
    name: "Nonredundant Commercial",
    reason:
      "SnapGene derives it from the ordered supplier list; the catalog carries no supplier ranking",
  },
  {
    name: "NEB",
    reason: "Supplier set; the catalog carries no supplier field",
  },
  {
    name: "Thermo Fisher",
    reason: "Supplier set; the catalog carries no supplier field",
  },
  {
    name: "SibEnzyme",
    reason: "Supplier set; the catalog carries no supplier field",
  },
  {
    name: "Unique Cutters",
    reason: "A document property (exactly one site in the open sequence), not a catalog property",
  },
  {
    name: "Unique & Dual Cutters",
    reason: "A document property (one or two sites in the open sequence), not a catalog property",
  },
  {
    name: "6+ Cutters",
    reason: "A document property (six or more sites in the open sequence), not a catalog property",
  },
  {
    name: "Unique 6+ Cutters",
    reason:
      "A document property (exactly one site in the open sequence) restricted to six-base-or-longer enzymes, not a catalog property",
  },
  {
    name: "Golden Gate",
    reason: "A curated nine-enzyme vendor kit list; no catalog field expresses membership",
  },
  {
    name: "Nicking Endonucleases",
    reason:
      "The catalog's cut offsets describe double-strand cuts; it carries no strand-specific nicking record or flag",
  },
]);

/** The action-id prefix the menu and the app shell dispatch on. */
export const ENZYME_SET_ACTION_PREFIX = "enzymes:use-set:" as const;

export type EnzymeSetActionId = `enzymes:use-set:${string}`;

/** A lowercase, dash-separated form of a set name, stable across launches. */
export function slugifyEnzymeSetName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return slug.length === 0 ? "set" : slug;
}

export function enzymeSetActionId(name: string): EnzymeSetActionId {
  return `${ENZYME_SET_ACTION_PREFIX}${slugifyEnzymeSetName(name)}`;
}

/** A namespaced id for a saved set whose plain name slug would collide. */
function namespacedUserSetActionId(index: number, name: string): EnzymeSetActionId {
  return `${ENZYME_SET_ACTION_PREFIX}user:${String(index)}:${slugifyEnzymeSetName(name)}`;
}

/** One entry the Use Enzyme Set source offers, bundled or saved. */
export interface EnzymeSetMenuItem {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly checked: boolean;
  readonly kind: "built-in" | "user";
  readonly actionId: EnzymeSetActionId;
}

/** Order-insensitive equality; a stale set name still has to match exactly. */
function sameNames(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const wanted = new Set(left);
  return right.every((name) => wanted.has(name));
}

/**
 * The menu source: bundled sets first, then saved sets in stored order.
 *
 * The shell renders these and dispatches `actionId`; checked means the session
 * selection is exactly that set, so a hand-edited selection shows no check.
 */
export function enzymeSetMenuItems(
  selected: readonly string[],
  userSets: readonly EnzymeSetEntry[],
): readonly EnzymeSetMenuItem[] {
  const builtIn = BUILT_IN_ENZYME_SETS.map((set) => ({
    id: `built-in:${set.id}`,
    name: set.name,
    count: set.count,
    checked: sameNames(selected, set.enzymes),
    kind: "built-in" as const,
    actionId: enzymeSetActionId(set.name),
  }));
  const usedActionIds = new Set<string>(builtIn.map((item) => item.actionId));
  const saved = userSets.map((set, index) => {
    const slug = slugifyEnzymeSetName(set.name);
    const plainActionId = enzymeSetActionId(set.name);
    // Settings written before the shared validator can hold a name that
    // collides with a bundled set or another saved name. Give that set a
    // namespaced action id so both entries stay reachable rather than silently
    // resolving to the first one.
    const collides = usedActionIds.has(plainActionId);
    const actionId = collides ? namespacedUserSetActionId(index, set.name) : plainActionId;
    usedActionIds.add(actionId);
    return {
      id: `user:${collides ? `${String(index)}:` : ""}${slug}`,
      name: set.name,
      count: set.enzymes.length,
      checked: sameNames(selected, set.enzymes),
      kind: "user" as const,
      actionId,
    };
  });
  return [...builtIn, ...saved];
}

/** The name of the set the current selection exactly matches, or null. */
export function activeEnzymeSetName(
  selected: readonly string[],
  userSets: readonly EnzymeSetEntry[],
): string | null {
  return enzymeSetMenuItems(selected, userSets).find((item) => item.checked)?.name ?? null;
}

export type EnzymeSetResolution =
  | {
      readonly ok: true;
      readonly kind: "built-in" | "user";
      readonly id: string;
      readonly set: EnzymeSetEntry;
    }
  | EnzymeAnalysisFailure;

/**
 * Resolve a set by display name, slug, id or action id.
 *
 * The app shell decodes `enzymes:use-set:<slug>` and passes the slug here, so
 * a rename of the display name does not change a dispatch already queued.
 */
export function resolveEnzymeSet(
  reference: string,
  userSets: readonly EnzymeSetEntry[],
): EnzymeSetResolution {
  const raw = reference.trim();
  const needle = raw.toLowerCase();
  const namespaced = userSets.find(
    (set, index) => namespacedUserSetActionId(index, set.name) === raw,
  );
  if (namespaced !== undefined) {
    return {
      ok: true,
      kind: "user",
      id: `user:${slugifyEnzymeSetName(namespaced.name)}`,
      set: namespaced,
    };
  }
  const slug = raw.startsWith(ENZYME_SET_ACTION_PREFIX)
    ? raw.slice(ENZYME_SET_ACTION_PREFIX.length).toLowerCase()
    : slugifyEnzymeSetName(raw);
  for (const set of BUILT_IN_ENZYME_SETS) {
    if (
      set.name.toLowerCase() === needle ||
      set.id === needle ||
      slugifyEnzymeSetName(set.name) === slug
    ) {
      return {
        ok: true,
        kind: "built-in",
        id: set.id,
        set: { name: set.name, enzymes: set.enzymes },
      };
    }
  }
  const saved = userSets.find(
    (set) => set.name.toLowerCase() === needle || slugifyEnzymeSetName(set.name) === slug,
  );
  if (saved !== undefined) {
    return {
      ok: true,
      kind: "user",
      id: slugifyEnzymeSetName(saved.name),
      set: saved,
    };
  }
  return {
    ok: false,
    code: "enzyme-set.unknown-set",
    message: `No enzyme set is named ${JSON.stringify(raw)}; choose a bundled or saved set`,
  };
}

export interface EnzymeSetValidationOptions {
  readonly userSets?: readonly EnzymeSetEntry[];
  /** The set being renamed or replaced; its own name is not a duplicate. */
  readonly ignoreName?: string;
}

export type EnzymeSetValidation =
  | { readonly ok: true; readonly set: EnzymeSetEntry }
  | EnzymeAnalysisFailure;

function existingName(
  userSets: readonly EnzymeSetEntry[],
  name: string,
  ignoreName: string | undefined,
): EnzymeSetEntry | undefined {
  const needle = name.toLowerCase();
  const ignored = ignoreName?.trim().toLowerCase();
  return userSets.find(
    (set) => set.name.toLowerCase() === needle && set.name.toLowerCase() !== ignored,
  );
}

/** Name-shape refusals: trimmed non-empty, bounded, no tabs/newlines, no comment marker. */
function enzymeSetNameRefusal(trimmed: string): EnzymeAnalysisFailure | null {
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: "enzyme-set.empty-name",
      message: "Give the set a name before saving it",
    };
  }
  if (trimmed.length > SETTINGS_ENZYME_SET_LIMITS.maxNameLength) {
    return {
      ok: false,
      code: "enzyme-set.name-too-long",
      message: `A set name must be at most ${String(SETTINGS_ENZYME_SET_LIMITS.maxNameLength)} characters`,
    };
  }
  if (/[\t\r\n]/u.test(trimmed)) {
    return {
      ok: false,
      code: "enzyme-set.invalid-name",
      message: "A set name cannot contain tabs or line breaks",
    };
  }
  // The set file treats a line starting with # as a comment, so such a name
  // could be exported but never imported; refuse it at the source instead.
  if (trimmed.startsWith("#")) {
    return {
      ok: false,
      code: "enzyme-set.invalid-name",
      message: "A set name cannot start with #; set files reserve that start for comments",
    };
  }
  return null;
}

/** Name-collision refusals against the bundled sets and the saved sets. */
function enzymeSetCollisionRefusal(
  trimmed: string,
  options: EnzymeSetValidationOptions,
): EnzymeAnalysisFailure | null {
  const slug = slugifyEnzymeSetName(trimmed);
  const reserved = BUILT_IN_ENZYME_SETS.find(
    (set) =>
      set.name.toLowerCase() === trimmed.toLowerCase() || slugifyEnzymeSetName(set.name) === slug,
  );
  if (reserved !== undefined) {
    return {
      ok: false,
      code: "enzyme-set.reserved-name",
      message: `${JSON.stringify(trimmed)} collides with the bundled set ${JSON.stringify(reserved.name)}; choose another name`,
    };
  }
  const duplicateName = existingName(options.userSets ?? [], trimmed, options.ignoreName);
  if (duplicateName !== undefined) {
    return {
      ok: false,
      code: "enzyme-set.duplicate-name",
      message: `A saved set is already named ${JSON.stringify(duplicateName.name)}; rename or delete it first`,
    };
  }
  const ignored = options.ignoreName?.trim().toLowerCase();
  const slugCollision = (options.userSets ?? []).find(
    (set) => slugifyEnzymeSetName(set.name) === slug && set.name.toLowerCase() !== ignored,
  );
  if (slugCollision !== undefined) {
    return {
      ok: false,
      code: "enzyme-set.duplicate-name",
      message: `A saved set named ${JSON.stringify(slugCollision.name)} already uses the action id ${JSON.stringify(enzymeSetActionId(trimmed))}; choose a name that differs by more than punctuation`,
    };
  }
  return null;
}

function repeatedEnzymeNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const candidate of names) {
    if (seen.has(candidate)) repeated.add(candidate);
    else seen.add(candidate);
  }
  return [...repeated];
}

/** Enzyme-list refusals: non-empty, bounded, unique, single-cutter, known. */
function enzymeSetEnzymeRefusal(names: readonly string[]): EnzymeAnalysisFailure | null {
  if (names.length === 0) {
    return {
      ok: false,
      code: "enzyme-set.empty-selection",
      message: "Select at least one catalog enzyme before saving a set",
    };
  }
  if (names.length > ENZYME_SET_LIMITS.maxEnzymes) {
    return {
      ok: false,
      code: "enzyme-set.limit",
      message: `A set may name at most ${String(ENZYME_SET_LIMITS.maxEnzymes)} enzymes`,
    };
  }
  const repeated = repeatedEnzymeNames(names);
  if (repeated.length > 0) {
    return {
      ok: false,
      code: "enzyme-set.duplicate-enzyme",
      message: `The set names ${repeated.map((value) => JSON.stringify(value)).join(", ")} more than once`,
    };
  }
  const excluded = doubleCutterRefusal(names);
  if (excluded !== null) return excluded;
  const unknown = unrecognisedEnzymeNames(names);
  if (unknown.length > 0) {
    return {
      ok: false,
      code: "enzyme-set.unknown-enzyme",
      message: `The set names ${unknown.map((value) => JSON.stringify(value)).join(", ")}, which ${
        unknown.length === 1 ? "is" : "are"
      } not in the ${String(ENZYME_CATALOG.length)}-enzyme catalog`,
    };
  }
  return null;
}

/**
 * Validate a named set before it is saved, renamed or imported.
 *
 * Duplicate names are refused rather than replaced: the Manage dialog offers
 * Rename and Delete, so silently overwriting a set during a create or an import
 * would lose content. Names are also unique against the bundled sets, keeping
 * the menu action ids and `resolveEnzymeSet` unambiguous.
 */
export function validateEnzymeSet(
  name: string,
  enzymes: readonly string[],
  options: EnzymeSetValidationOptions = {},
): EnzymeSetValidation {
  const trimmed = name.trim();
  const nameFailure = enzymeSetNameRefusal(trimmed);
  if (nameFailure !== null) return nameFailure;
  const collisionFailure = enzymeSetCollisionRefusal(trimmed, options);
  if (collisionFailure !== null) return collisionFailure;
  const names = enzymes.map((value) => value.trim()).filter((value) => value.length > 0);
  const enzymeFailure = enzymeSetEnzymeRefusal(names);
  if (enzymeFailure !== null) return enzymeFailure;
  return {
    ok: true,
    set: { name: trimmed, enzymes: normaliseEnzymeSelection(names) },
  };
}

export type EnzymeSetRenameResult =
  | { readonly ok: true; readonly sets: readonly EnzymeSetEntry[] }
  | EnzymeAnalysisFailure;

/** Rename a saved set, refusing a name that collides with anyone else. */
export function renameEnzymeSet(
  userSets: readonly EnzymeSetEntry[],
  fromName: string,
  toName: string,
): EnzymeSetRenameResult {
  const index = userSets.findIndex(
    (set) => set.name.toLowerCase() === fromName.trim().toLowerCase(),
  );
  if (index === -1) {
    return {
      ok: false,
      code: "enzyme-set.unknown-set",
      message: `No saved set is named ${JSON.stringify(fromName.trim())}`,
    };
  }
  const current = userSets[index];
  if (current === undefined) {
    return {
      ok: false,
      code: "enzyme-set.unknown-set",
      message: `No saved set is named ${JSON.stringify(fromName.trim())}`,
    };
  }
  const validation = validateEnzymeSet(toName, current.enzymes, {
    userSets,
    ignoreName: current.name,
  });
  if (!validation.ok) return validation;
  return {
    ok: true,
    sets: userSets.map((set, position) => (position === index ? validation.set : set)),
  };
}

/** Delete a saved set by case-insensitive name; an absent name is a no-op. */
export function removeEnzymeSet(
  userSets: readonly EnzymeSetEntry[],
  name: string,
): readonly EnzymeSetEntry[] {
  const needle = name.trim().toLowerCase();
  return userSets.filter((set) => set.name.toLowerCase() !== needle);
}

/**
 * Set-file header. The format is one set per line:
 *
 *   <set name><TAB><enzyme>,<enzyme>,...
 *
 * Blank lines and lines starting with `#` are ignored, so the header and hand
 * annotations are safe. The name comes first and is tab-free by validation;
 * enzyme names never contain commas.
 */
export const ENZYME_SET_FILE_HEADER =
  "# SlapGene enzyme sets: one set per line, <name><TAB>enzyme,enzyme,..." as const;

export const ENZYME_SET_FILE_EXTENSION = "txt" as const;

/** Serialise sets for export; stored order and enzyme order are preserved. */
export function serialiseEnzymeSets(sets: readonly EnzymeSetEntry[]): string {
  const lines: string[] = [ENZYME_SET_FILE_HEADER];
  for (const set of sets) {
    const enzymes = set.enzymes
      .map((name) => name.trim())
      .filter((name) => name.length > 0)
      .join(",");
    lines.push(`${set.name.trim()}\t${enzymes}`);
  }
  return `${lines.join("\n")}\n`;
}

export type EnzymeSetFileParse =
  | { readonly ok: true; readonly sets: readonly EnzymeSetEntry[] }
  | EnzymeAnalysisFailure;

/** Parse a set file, refusing the whole file on the first bad line. */
export function parseEnzymeSetFile(text: string): EnzymeSetFileParse {
  const sets: EnzymeSetEntry[] = [];
  const lines = text.split(/\r?\n/u);
  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    const lineNumber = index + 1;
    if (line.length === 0 || line.startsWith("#")) continue;
    const separator = line.indexOf("\t");
    if (separator <= 0) {
      return {
        ok: false,
        code: "enzyme-set.import-format",
        message: `Line ${String(lineNumber)} is not "<set name><TAB>enzyme list>"`,
      };
    }
    const name = line.slice(0, separator).trim();
    const enzymes = line
      .slice(separator + 1)
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    if (enzymes.length === 0) {
      return {
        ok: false,
        code: "enzyme-set.import-format",
        message: `Line ${String(lineNumber)} names no enzyme`,
      };
    }
    const validation = validateEnzymeSet(name, enzymes, { userSets: sets });
    if (!validation.ok) {
      return {
        ok: false,
        code: validation.code,
        message: `Line ${String(lineNumber)}: ${validation.message}`,
      };
    }
    sets.push(validation.set);
  }
  if (sets.length === 0) {
    return {
      ok: false,
      code: "enzyme-set.import-empty",
      message: "The file contains no enzyme set lines",
    };
  }
  if (sets.length > ENZYME_SET_LIMITS.maxSets) {
    return {
      ok: false,
      code: "enzyme-set.limit",
      message: `The file contains ${String(sets.length)} sets; at most ${String(ENZYME_SET_LIMITS.maxSets)} are supported`,
    };
  }
  return { ok: true, sets };
}

export type EnzymeSetImport =
  | {
      readonly ok: true;
      readonly sets: readonly EnzymeSetEntry[];
      readonly imported: readonly EnzymeSetEntry[];
    }
  | EnzymeAnalysisFailure;

/**
 * Parse a set file and merge it into the saved sets, atomically.
 *
 * A name already saved is refused with its own message instead of overwriting
 * the saved set, and no line is applied when any line or the merged total fails.
 */
export function importEnzymeSetFile(
  userSets: readonly EnzymeSetEntry[],
  text: string,
): EnzymeSetImport {
  const parsed = parseEnzymeSetFile(text);
  if (!parsed.ok) return parsed;
  if (userSets.length + parsed.sets.length > ENZYME_SET_LIMITS.maxSets) {
    return {
      ok: false,
      code: "enzyme-set.limit",
      message: `Importing ${String(parsed.sets.length)} set(s) would exceed the ${String(ENZYME_SET_LIMITS.maxSets)}-set limit; nothing was imported`,
    };
  }
  const savedNames = new Set(userSets.map((set) => set.name.toLowerCase()));
  const savedSlugs = new Map(userSets.map((set) => [slugifyEnzymeSetName(set.name), set.name]));
  const colliding = parsed.sets.filter(
    (set) =>
      savedNames.has(set.name.toLowerCase()) || savedSlugs.has(slugifyEnzymeSetName(set.name)),
  );
  if (colliding.length > 0) {
    return {
      ok: false,
      code: "enzyme-set.duplicate-name",
      message: `Already saved or sharing a menu action id: ${colliding
        .map((set) => JSON.stringify(set.name))
        .join(", ")}; rename or delete before importing, and nothing was imported`,
    };
  }
  return {
    ok: true,
    sets: [...userSets, ...parsed.sets],
    imported: parsed.sets,
  };
}

export interface EnzymeSetExportFile {
  readonly fileName: string;
  readonly text: string;
}

/** One set as an export file with a slug-based suggested name. */
export function enzymeSetExportFile(set: EnzymeSetEntry): EnzymeSetExportFile {
  return {
    fileName: `${slugifyEnzymeSetName(set.name)}.${ENZYME_SET_FILE_EXTENSION}`,
    text: serialiseEnzymeSets([set]),
  };
}
