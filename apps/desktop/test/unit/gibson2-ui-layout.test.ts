/**
 * The assembly wizard's measurable layout fixes.
 *
 * The unit suite has no layout engine, so the contract that can be checked at
 * this level is the authored stylesheet: the step strip scrolls instead of
 * clipping its last label, a tab keeps its intrinsic width inside that
 * scroller, and the one-insert source block is styled as a first-class panel
 * rather than secondary prose. A browser run validates the pixels; this test
 * stops the rules from being dropped in the meantime.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const STYLES = readFileSync(path.resolve(TEST_DIR, "../../src/renderer/src/styles.css"), "utf8");

/** The declaration block of one top-level rule, without a descendant prefix. */
function ruleBody(selector: string): string {
  const pattern = new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} \\{`, "mu");
  const match = pattern.exec(STYLES);
  expect(match, `no rule for ${selector}`).not.toBeNull();
  if (match === null) return "";
  const start = match.index + match[0].length;
  const end = STYLES.indexOf("\n}", start);
  expect(end, `unterminated rule for ${selector}`).toBeGreaterThan(start);
  return STYLES.slice(start, end);
}

describe("assembly wizard layout rules", () => {
  it("scrolls the step strip instead of clipping a tab label", () => {
    const body = ruleBody(".assembly-wizard__tabs");
    expect(body).toContain("overflow-x: auto");
    expect(body).toContain("min-width: 0");
    expect(body).toContain("scrollbar-gutter: stable");
  });

  it("keeps each tab at its intrinsic width inside the scroller", () => {
    const body = ruleBody(".assembly-wizard__tab");
    expect(body).toContain("flex: 0 0 auto");
    expect(body).toContain("white-space: nowrap");
  });

  it("styles the one-insert source block as a first-class panel", () => {
    const body = ruleBody(".assembly-insert__source");
    expect(body).toContain("border-left: 3px solid var(--og-color-accent)");
    expect(body).toContain("background: var(--og-color-accent-soft)");
    expect(body).toContain("min-width: 0");
  });
});
