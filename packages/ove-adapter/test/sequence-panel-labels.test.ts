import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SURFACE_SOURCE = readFileSync(new URL("../src/surface.tsx", import.meta.url), "utf8");

describe("main Sequence label passthrough", () => {
  it("does not disable the fork's label-fit rule editor-wide", () => {
    const editor = /<Editor[\s\S]*?\/>/u.exec(SURFACE_SOURCE)?.[0];
    expect(editor).toBeDefined();
    expect(editor).not.toContain("onlyShowLabelsThatDoNotFit");
  });

  it("keeps the full external label row on every interactive panel", () => {
    expect(SURFACE_SOURCE).toMatch(
      /RowItemProps:\s*\{\s*onlyShowLabelsThatDoNotFit:\s*false\s*\}/u,
    );
    // The rule belongs to the panel entry, never to the Editor-wide props.
    const entry = /const panelEntry[\s\S]*?return \{[\s\S]*?\};/u.exec(SURFACE_SOURCE)?.[0];
    expect(entry).toContain("onlyShowLabelsThatDoNotFit: false");
    expect(entry).not.toMatch(/nextPanel === "(?:rail|circular)"/u);
  });
});
