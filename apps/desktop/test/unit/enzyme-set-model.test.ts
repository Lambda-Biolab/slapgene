import { describe, expect, it } from "vitest";

import {
  DEFAULT_ENZYME_SELECTION,
  DEFAULT_ENZYME_SET_NAME,
  ENZYME_CATALOG,
  ENZYME_CATALOG_SIZE,
  ENZYME_SET_LIMITS,
  normaliseEnzymeSelection,
  type EnzymeSetEntry,
} from "../../src/renderer/src/enzyme-model";
import {
  BUILT_IN_ENZYME_SETS,
  ENZYME_SET_ACTION_PREFIX,
  ENZYME_SET_FILE_HEADER,
  OMITTED_BUILT_IN_SETS,
  activeEnzymeSetName,
  enzymeSetActionId,
  enzymeSetExportFile,
  enzymeSetMenuItems,
  importEnzymeSetFile,
  isTypeIisEnzyme,
  parseEnzymeSetFile,
  removeEnzymeSet,
  renameEnzymeSet,
  resolveEnzymeSet,
  serialiseEnzymeSets,
  slugifyEnzymeSetName,
  validateEnzymeSet,
} from "../../src/renderer/src/enzyme-set-model";

const REVIEWED_SET_NAMES = [
  "All Commercial",
  "Nonredundant Commercial",
  "NEB",
  "Thermo Fisher",
  "SibEnzyme",
  "Unique Cutters",
  "Unique & Dual Cutters",
  "6+ Cutters",
  "Unique 6+ Cutters",
  "Type IIS",
  "Golden Gate",
  "Nicking Endonucleases",
] as const;

const CATALOG_NAMES = new Set(ENZYME_CATALOG.map((enzyme) => enzyme.name));

function saved(name: string, enzymes: readonly string[]): EnzymeSetEntry {
  return { name, enzymes };
}

describe("enzyme-set-model > bundled sets", () => {
  it("derives every bundled set from the science catalog", () => {
    const names = BUILT_IN_ENZYME_SETS.map((set) => set.name);
    expect(names).toEqual([DEFAULT_ENZYME_SET_NAME, "Type IIS"]);
    for (const set of BUILT_IN_ENZYME_SETS) {
      expect(set.count).toBe(set.enzymes.length);
      expect(new Set(set.enzymes).size).toBe(set.enzymes.length);
      expect(normaliseEnzymeSelection(set.enzymes)).toEqual(set.enzymes);
      for (const name of set.enzymes) {
        expect(CATALOG_NAMES.has(name), `${name} is a catalog record`).toBe(true);
      }
    }
    const common = BUILT_IN_ENZYME_SETS[0];
    expect(common?.enzymes).toEqual(DEFAULT_ENZYME_SELECTION);
    expect(common?.count).toBe(14);
    expect(common?.enzymes).toEqual(expect.arrayContaining(["EcoRI", "BamHI", "HindIII", "NotI"]));
    // The curated 4- and 5-base controls stay one picker click away.
    expect(common?.enzymes).not.toContain("MboI");
    expect(common?.enzymes).not.toContain("EcoRII");
  });

  it("locks the Type IIS predicate to the catalog and names the expected cutters", () => {
    const typeIis = BUILT_IN_ENZYME_SETS.find((set) => set.name === "Type IIS");
    expect(typeIis).toBeDefined();
    if (typeIis === undefined) return;
    const fromCatalog = ENZYME_CATALOG.filter(isTypeIisEnzyme).map((enzyme) => enzyme.name);
    expect(typeIis.enzymes).toEqual(fromCatalog);
    // 96 records under the cut-outside-site rule; the reviewed SnapGene
    // submenu shows 70 or 71 because its supplier database flags Type IIS
    // separately.
    expect(typeIis.count).toBe(96);
    expect(typeIis.enzymes).toEqual(
      expect.arrayContaining(["BsaI", "BsmBI", "BbsI", "SapI", "Esp3I"]),
    );
    expect(typeIis.enzymes).not.toContain("EcoRI");
    for (const name of typeIis.enzymes) {
      const enzyme = ENZYME_CATALOG.find((entry) => entry.name === name);
      expect(enzyme).toBeDefined();
      if (enzyme === undefined) continue;
      expect(
        enzyme.cutFwd > enzyme.site.length || enzyme.cutRev > enzyme.site.length,
        `${name} cuts outside its recognition site`,
      ).toBe(true);
    }
  });

  it("omits each reviewed set the catalog cannot express, with a named reason", () => {
    const covered = new Set<string>([
      ...BUILT_IN_ENZYME_SETS.map((set) => set.name),
      ...OMITTED_BUILT_IN_SETS.map((set) => set.name),
    ]);
    for (const name of REVIEWED_SET_NAMES) {
      expect(covered.has(name), `${name} is bundled or explicitly omitted`).toBe(true);
    }
    expect(OMITTED_BUILT_IN_SETS.map((set) => set.name)).toEqual([
      "All Commercial",
      "Nonredundant Commercial",
      "NEB",
      "Thermo Fisher",
      "SibEnzyme",
      "Unique Cutters",
      "Unique & Dual Cutters",
      "6+ Cutters",
      "Unique 6+ Cutters",
      "Golden Gate",
      "Nicking Endonucleases",
    ]);
    for (const set of OMITTED_BUILT_IN_SETS) {
      expect(set.reason.length).toBeGreaterThan(20);
    }
    expect(OMITTED_BUILT_IN_SETS.some((set) => set.name === "Type IIS")).toBe(false);
  });

  it("keeps bundled ids and action ids unique and stable", () => {
    expect(new Set(BUILT_IN_ENZYME_SETS.map((set) => set.id)).size).toBe(
      BUILT_IN_ENZYME_SETS.length,
    );
    const actions = BUILT_IN_ENZYME_SETS.map((set) => enzymeSetActionId(set.name));
    expect(new Set(actions).size).toBe(actions.length);
    expect(actions).toContain(`${ENZYME_SET_ACTION_PREFIX}type-iis`);
  });

  it("slugs set names into a stable action id", () => {
    expect(slugifyEnzymeSetName("Pair plus MboI")).toBe("pair-plus-mboi");
    expect(slugifyEnzymeSetName("  Type IIS  ")).toBe("type-iis");
    expect(slugifyEnzymeSetName("6+ Cutters")).toBe("6-cutters");
    expect(slugifyEnzymeSetName("***")).toBe("set");
    expect(enzymeSetActionId("My Set")).toBe("enzymes:use-set:my-set");
  });
});

describe("enzyme-set-model > menu source", () => {
  it("orders bundled then saved sets and checks the exact selection", () => {
    const items = enzymeSetMenuItems(DEFAULT_ENZYME_SELECTION, [saved("Mine", ["EcoRI", "BamHI"])]);
    expect(items.map((item) => item.name)).toEqual([DEFAULT_ENZYME_SET_NAME, "Type IIS", "Mine"]);
    expect(items.map((item) => item.checked)).toEqual([true, false, false]);
    expect(items.map((item) => item.kind)).toEqual(["built-in", "built-in", "user"]);
    expect(items[2]?.actionId).toBe(`${ENZYME_SET_ACTION_PREFIX}mine`);
    expect(items[2]?.count).toBe(2);
  });

  it("checks a saved set only on an exact, order-insensitive match", () => {
    const user = [saved("Mine", ["EcoRI", "BamHI"])];
    expect(enzymeSetMenuItems(["BamHI", "EcoRI"], user).map((item) => item.checked)).toEqual([
      false,
      false,
      true,
    ]);
    expect(enzymeSetMenuItems(["EcoRI"], user).every((item) => !item.checked)).toBe(true);
    expect(activeEnzymeSetName(["BamHI", "EcoRI"], user)).toBe("Mine");
    expect(activeEnzymeSetName([], user)).toBeNull();
  });

  it("is deterministic across calls and does not depend on selection order", () => {
    const user = [saved("Mine", ["EcoRI"])];
    const first = enzymeSetMenuItems(["EcoRI", "BamHI"], user);
    const second = enzymeSetMenuItems(["BamHI", "EcoRI"], user);
    expect(first).toEqual(second);
    expect(enzymeSetMenuItems(DEFAULT_ENZYME_SELECTION, user)[0]?.checked).toBe(true);
  });

  it("keeps every bundled and saved menu id and action id unique", () => {
    const items = enzymeSetMenuItems(DEFAULT_ENZYME_SELECTION, [
      saved("Mine", ["EcoRI"]),
      saved("Other", ["BamHI"]),
    ]);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(new Set(items.map((item) => item.actionId)).size).toBe(items.length);
  });

  it("keeps legacy names that collide with a bundled or saved slug resolvable", () => {
    const user = [saved("Type IIS", ["BsaI"]), saved("A B", ["EcoRI"]), saved("A-B", ["BamHI"])];
    const items = enzymeSetMenuItems(DEFAULT_ENZYME_SELECTION, user);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(new Set(items.map((item) => item.actionId)).size).toBe(items.length);
    for (const item of items.filter((entry) => entry.kind === "user")) {
      const resolved = resolveEnzymeSet(item.actionId, user);
      expect(resolved.ok, item.name).toBe(true);
      if (resolved.ok) expect(resolved.set.name).toBe(item.name);
    }
  });
});

describe("enzyme-set-model > resolve", () => {
  it("resolves a bundled set by name, slug, id or action id", () => {
    for (const reference of [
      "Common cutters",
      "common CUTTERS",
      "common-cutters",
      "enzymes:use-set:common-cutters",
    ]) {
      const resolved = resolveEnzymeSet(reference, []);
      expect(resolved.ok, reference).toBe(true);
      if (!resolved.ok) continue;
      expect(resolved.kind).toBe("built-in");
      expect(resolved.set.name).toBe(DEFAULT_ENZYME_SET_NAME);
      expect(resolved.set.enzymes).toEqual(DEFAULT_ENZYME_SELECTION);
    }
  });

  it("resolves a saved set without changing its stored name", () => {
    const resolved = resolveEnzymeSet("mine", [saved("Mine", ["EcoRI"])]);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.kind).toBe("user");
    expect(resolved.set.name).toBe("Mine");
  });

  it("refuses an unknown set by name", () => {
    const resolved = resolveEnzymeSet("Nope", []);
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.code).toBe("enzyme-set.unknown-set");
    expect(resolved.message).toContain("Nope");
  });
});

describe("enzyme-set-model > validation", () => {
  it("normalises a valid name and enzyme list to catalog order", () => {
    const result = validateEnzymeSet("  Mine  ", ["BamHI", "EcoRI", "EcoRI "]);
    expect(result).toMatchObject({
      ok: false,
      code: "enzyme-set.duplicate-enzyme",
    });

    const valid = validateEnzymeSet("  Mine  ", ["BamHI", "EcoRI"]);
    expect(valid).toEqual({
      ok: true,
      set: { name: "Mine", enzymes: ["EcoRI", "BamHI"] },
    });
  });

  it("refuses an empty, long, tabbed or bundled name", () => {
    expect(validateEnzymeSet("   ", ["EcoRI"])).toMatchObject({
      ok: false,
      code: "enzyme-set.empty-name",
    });
    expect(
      validateEnzymeSet("x".repeat(ENZYME_SET_LIMITS.maxNameLength + 1), ["EcoRI"]),
    ).toMatchObject({ ok: false, code: "enzyme-set.name-too-long" });
    expect(validateEnzymeSet("Bad\tname", ["EcoRI"])).toMatchObject({
      ok: false,
      code: "enzyme-set.invalid-name",
    });
    // A leading # is the set file's comment marker, so it cannot be a name.
    const comment = validateEnzymeSet("# Mine", ["EcoRI"]);
    expect(comment).toMatchObject({ ok: false, code: "enzyme-set.invalid-name" });
    if (comment.ok) return;
    expect(comment.message).toContain("comment");
    expect(validateEnzymeSet("type iis", ["BsaI"])).toMatchObject({
      ok: false,
      code: "enzyme-set.reserved-name",
    });
    expect(validateEnzymeSet("Type-IIS", ["BsaI"])).toMatchObject({
      ok: false,
      code: "enzyme-set.reserved-name",
    });
  });

  it("refuses a saved name that would share a menu action id", () => {
    const existing = [saved("A B", ["EcoRI"])];
    const collision = validateEnzymeSet("A-B", ["BamHI"], { userSets: existing });
    expect(collision).toMatchObject({ ok: false, code: "enzyme-set.duplicate-name" });
    if (collision.ok) return;
    expect(collision.message).toContain("more than punctuation");
    // Renaming the same set to a punctuation variant is still its own name.
    expect(validateEnzymeSet("A-B", ["EcoRI"], { userSets: existing, ignoreName: "A B" }).ok).toBe(
      true,
    );
  });

  it("refuses a duplicate saved name unless it is the set being renamed", () => {
    const existing = [saved("Mine", ["EcoRI"])];
    const duplicate = validateEnzymeSet("mine", ["BamHI"], { userSets: existing });
    expect(duplicate).toMatchObject({ ok: false, code: "enzyme-set.duplicate-name" });
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok) return;
    expect(duplicate.message).toContain("Mine");
    const renamed = validateEnzymeSet("mine", ["BamHI"], {
      userSets: existing,
      ignoreName: "Mine",
    });
    expect(renamed.ok).toBe(true);
  });

  it("refuses an empty selection, repeated, unknown and double-cutter names", () => {
    expect(validateEnzymeSet("Mine", [])).toMatchObject({
      ok: false,
      code: "enzyme-set.empty-selection",
    });
    expect(validateEnzymeSet("Mine", ["EcoRI", "EcoRI"])).toMatchObject({
      ok: false,
      code: "enzyme-set.duplicate-enzyme",
    });
    expect(validateEnzymeSet("Mine", ["EcoRI", "NopeI"])).toMatchObject({
      ok: false,
      code: "enzyme-set.unknown-enzyme",
    });
    const double = validateEnzymeSet("Mine", ["AloI"]);
    expect(double).toMatchObject({ ok: false, code: "enzyme.double-cutter" });
    if (double.ok) return;
    expect(double.message).toContain("AloI cuts twice");
  });

  it("refuses more enzymes than the settings bound", () => {
    const many = Array.from(
      { length: ENZYME_SET_LIMITS.maxEnzymes + 1 },
      (_unused, index) => `Unknown${String(index)}I`,
    );
    expect(validateEnzymeSet("Mine", many)).toMatchObject({
      ok: false,
      code: "enzyme-set.limit",
    });
  });

  it("renames, refuses a colliding rename and deletes a saved set", () => {
    const existing = [saved("Mine", ["EcoRI"]), saved("Other", ["BamHI"])];
    const renamed = renameEnzymeSet(existing, "mine", "Renamed");
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.sets.map((set) => set.name)).toEqual(["Renamed", "Other"]);

    const caseOnly = renameEnzymeSet(existing, "Mine", "MINE");
    expect(caseOnly).toMatchObject({ ok: true });

    expect(renameEnzymeSet(existing, "Mine", "Other")).toMatchObject({
      ok: false,
      code: "enzyme-set.duplicate-name",
    });
    expect(renameEnzymeSet(existing, "Nope", "Anything")).toMatchObject({
      ok: false,
      code: "enzyme-set.unknown-set",
    });

    expect(removeEnzymeSet(existing, "mine").map((set) => set.name)).toEqual(["Other"]);
    expect(removeEnzymeSet(existing, "Nope")).toEqual(existing);
  });
});

describe("enzyme-set-model > set file", () => {
  const SETS: readonly EnzymeSetEntry[] = [
    saved("Pair", ["EcoRI", "BamHI"]),
    saved("One", ["HindIII"]),
  ];

  it("round-trips multiple sets through the documented tab format", () => {
    const text = serialiseEnzymeSets(SETS);
    expect(text.startsWith(ENZYME_SET_FILE_HEADER)).toBe(true);
    expect(text).toContain("Pair\tEcoRI,BamHI\n");
    const parsed = parseEnzymeSetFile(text);
    expect(parsed).toEqual({ ok: true, sets: SETS });
  });

  it("accepts CRLF, comments and blank lines, and ignores the header", () => {
    const text = [
      ENZYME_SET_FILE_HEADER,
      "",
      "# a note",
      "Pair\tEcoRI,BamHI",
      "",
      "One\tHindIII",
    ].join("\r\n");
    expect(parseEnzymeSetFile(text)).toEqual({ ok: true, sets: SETS });
  });

  it("refuses a malformed line, an empty file and an unknown enzyme by line", () => {
    const malformed = parseEnzymeSetFile("Pair EcoRI\n");
    expect(malformed).toMatchObject({ ok: false, code: "enzyme-set.import-format" });
    if (malformed.ok) return;
    expect(malformed.message).toContain("Line 1");

    expect(parseEnzymeSetFile("\n# only a note\n")).toMatchObject({
      ok: false,
      code: "enzyme-set.import-empty",
    });

    const unknown = parseEnzymeSetFile("# header\nPair\tEcoRI,NopeI\n");
    expect(unknown).toMatchObject({ ok: false, code: "enzyme-set.unknown-enzyme" });
    if (unknown.ok) return;
    expect(unknown.message).toContain("Line 2");
    expect(unknown.message).toContain("NopeI");
  });

  it("refuses a repeated set name, a repeated enzyme and a bundled name", () => {
    expect(parseEnzymeSetFile("Mine\tEcoRI\nmine\tBamHI\n")).toMatchObject({
      ok: false,
      code: "enzyme-set.duplicate-name",
    });
    expect(parseEnzymeSetFile("Mine\tEcoRI,EcoRI\n")).toMatchObject({
      ok: false,
      code: "enzyme-set.duplicate-enzyme",
    });
    expect(parseEnzymeSetFile("Type IIS\tBsaI\n")).toMatchObject({
      ok: false,
      code: "enzyme-set.reserved-name",
    });
  });

  it("merges a set file atomically and refuses a name already saved", () => {
    const imported = importEnzymeSetFile(
      [saved("Saved", ["HindIII"])],
      serialiseEnzymeSets([SETS[0] ?? saved("Pair", [])]),
    );
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.sets.map((set) => set.name)).toEqual(["Saved", "Pair"]);
    expect(imported.imported).toHaveLength(1);

    const collision = importEnzymeSetFile([saved("saved", ["HindIII"])], "Saved\tEcoRI\n");
    expect(collision).toMatchObject({ ok: false, code: "enzyme-set.duplicate-name" });
    if (collision.ok) return;
    expect(collision.message).toContain("nothing was imported");
  });

  it("refuses an import whose name would share a saved menu action id", () => {
    const collision = importEnzymeSetFile([saved("A B", ["EcoRI"])], "A-B\tBamHI\n");
    expect(collision).toMatchObject({ ok: false, code: "enzyme-set.duplicate-name" });
    if (collision.ok) return;
    expect(collision.message).toContain("nothing was imported");
  });

  it("refuses an import that would exceed the set limit", () => {
    const existing = Array.from({ length: ENZYME_SET_LIMITS.maxSets }, (_unused, index) =>
      saved(`Set ${String(index)}`, ["EcoRI"]),
    );
    expect(importEnzymeSetFile(existing, "One more\tBamHI\n")).toMatchObject({
      ok: false,
      code: "enzyme-set.limit",
    });
  });

  it("suggests a slug-based txt file for one set", () => {
    const file = enzymeSetExportFile(saved("My Set", ["EcoRI"]));
    expect(file.fileName).toBe("my-set.txt");
    expect(file.text).toBe(`${ENZYME_SET_FILE_HEADER}\nMy Set\tEcoRI\n`);
  });

  it("counts the catalog it validates against", () => {
    expect(ENZYME_CATALOG_SIZE).toBe(612);
  });
});
