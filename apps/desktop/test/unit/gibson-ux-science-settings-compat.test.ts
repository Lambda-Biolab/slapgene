/**
 * GU-A / GU3: the overlap settings are additive. A GP13 file with the original
 * four or five members still loads, an older file gains the documented defaults,
 * and only a malformed present value is refused by its own field name. There is
 * no persisted-format change and no rewrite of a committed design.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_OVERLAP_SETTINGS,
  assemblySettingsEqual,
  readAssemblySettings,
} from "../../src/shared/assembly-settings";

const GP13_1 = {
  targetTmCelsius: 60,
  overlapTmTarget: 50,
  overlapMode: "tm",
  keepOpenAfterAssemble: false,
};
const GP13 = { ...GP13_1, phosphorylate5Prime: false };

describe("additive assembly overlap settings", () => {
  it("loads both older member sets and fills the documented defaults", () => {
    for (const old of [GP13_1, GP13]) {
      const read = readAssemblySettings(old);
      expect(read.ok).toBe(true);
      if (!read.ok) continue;
      expect(read.assembly).toEqual({
        ...old,
        // The GP13-1 four-member group gains the already-documented flag default.
        phosphorylate5Prime: false,
        ...DEFAULT_OVERLAP_SETTINGS,
      });
      expect(read.assembly.fixedOverlapLength).toBe(40);
      expect(read.assembly.overlapLengthMin).toBe(15);
      expect(read.assembly.overlapLengthMax).toBe(25);
      expect(read.assembly.overlapLengthTarget).toBe(20);
      expect(assemblySettingsEqual(read.assembly, { ...read.assembly })).toBe(true);
    }
  });

  it("reads a saved editable value and refuses only a malformed one", () => {
    const saved = readAssemblySettings({ ...GP13, fixedOverlapLength: 28, overlapLengthMin: 18 });
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.assembly.fixedOverlapLength).toBe(28);
      expect(saved.assembly.overlapLengthMin).toBe(18);
      expect(saved.assembly.overlapLengthMax).toBe(25);
    }
    for (const bad of [0, -1, 12.5, "28"]) {
      const refused = readAssemblySettings({ ...GP13, fixedOverlapLength: bad });
      expect(refused).toMatchObject({ ok: false, kind: "field", field: "fixedOverlapLength" });
    }
  });
});
