import { describe, expect, it } from "vitest";
import { diagnostic, topologySchema, type Diagnostic } from "@slapgene/core";
import {
  ORIGIN_ROTATION_UNAVAILABLE,
  TOPOLOGY_CHOICES,
  isTopologyChange,
  setTopologyOperation,
  topologyRefusal,
  topologyWarning,
} from "../../src/renderer/src/topology-model";

/**
 * The dialog maps one choice onto one core `set-topology` command. These tests
 * pin the mapping to the core enum, the same-value rule that keeps History
 * clean, and the named refusals the authority already owns.
 */
describe("set topology model", () => {
  it("offers exactly the core topology values", () => {
    expect(TOPOLOGY_CHOICES).toEqual([...topologySchema.options]);
    expect(TOPOLOGY_CHOICES).toEqual(["linear", "circular"]);
  });

  it("builds the one command the choice needs", () => {
    expect(setTopologyOperation("circular")).toEqual({
      kind: "set-topology",
      topology: "circular",
      origin: 0,
    });
    expect(setTopologyOperation("linear")).toEqual({
      kind: "set-topology",
      topology: "linear",
      origin: null,
    });
  });

  it("treats the current topology as no change and the other value as a change", () => {
    expect(isTopologyChange("circular", "circular")).toBe(false);
    expect(isTopologyChange("linear", "linear")).toBe(false);
    expect(isTopologyChange("circular", "linear")).toBe(true);
    expect(isTopologyChange("linear", "circular")).toBe(true);
  });

  it("states that a same-value apply submits nothing and touches no History", () => {
    const warning = topologyWarning("circular", "circular");
    expect(warning.tone).toBe("info");
    expect(warning.message).toContain("already circular");
    expect(warning.message).toContain("submits nothing");
    expect(warning.message).toContain("History");
  });

  it("warns that linearizing can meet a junction-crossing feature, names the refusal, and keeps primers", () => {
    const warning = topologyWarning("circular", "linear");
    expect(warning.tone).toBe("caution");
    expect(warning.message).toContain("wraps the origin");
    expect(warning.message).toContain("feature.wrap-on-linear");
    expect(warning.message).toContain("truncating");
    // The authority validates feature locations, not primer metadata, so a
    // primer wrap is retained rather than refused. The warning must not claim
    // a refusal the store's one command never raises.
    expect(warning.message).toContain(
      "Primer records carry no core location and are retained unchanged",
    );
    expect(warning.message).not.toContain("feature or primer");
  });

  it("states that circularizing closes the molecule at origin 0 and keeps residues", () => {
    const warning = topologyWarning("linear", "circular");
    expect(warning.tone).toBe("info");
    expect(warning.message).toContain("closes the molecule");
    expect(warning.message).toContain("origin 0");
    expect(warning.message).toContain("Residues and annotations are unchanged");
    expect(ORIGIN_ROTATION_UNAVAILABLE).toContain("not available");
    expect(ORIGIN_ROTATION_UNAVAILABLE).toContain("origin 0");
  });

  it("keeps the authority's first error by code and message", () => {
    const refusal = topologyRefusal([
      diagnostic(
        "feature.wrap-on-linear",
        "$.operation.topology",
        'Feature "wrap" has a circular-wrap location and cannot exist on a linear molecule',
      ),
    ]);
    expect(refusal).toEqual({
      code: "feature.wrap-on-linear",
      message: 'Feature "wrap" has a circular-wrap location and cannot exist on a linear molecule',
    });
  });

  it("prefers an error over a warning and returns null when there is no diagnostic", () => {
    const warning: Diagnostic = diagnostic(
      "command.note",
      "$.operation",
      "A non-blocking note",
      "warning",
    );
    const error = diagnostic("authority.origin-unsupported", "$.operation.origin", "Refused");
    expect(topologyRefusal([warning, error])?.code).toBe("authority.origin-unsupported");
    expect(topologyRefusal([warning])).toEqual({
      code: "command.note",
      message: "A non-blocking note",
    });
    expect(topologyRefusal([])).toBeNull();
  });
});
