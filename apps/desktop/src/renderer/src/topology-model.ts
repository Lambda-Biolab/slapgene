/**
 * Set Topology dialog model.
 *
 * The core owns topology: `Topology` is exactly `"linear" | "circular"`, and a
 * `set-topology` operation carries the new value plus the origin. This slice
 * never rotates an origin, so circularizing always writes origin 0 and
 * linearizing writes `null`. The helpers here only map the dialog's choice onto
 * that operation, detect a same-value apply, and name the refusal the core
 * already raises for a truncating change; no topology rule is reimplemented.
 */
import type { Diagnostic, SetTopologyOperation, Topology } from "@slapgene/core";

/** The two topology values, in the order the dialog lists them. */
export const TOPOLOGY_CHOICES: readonly Topology[] = ["linear", "circular"];

/** Origin rotation is not part of this slice; stated in the dialog, never attempted. */
export const ORIGIN_ROTATION_UNAVAILABLE =
  "Origin rotation is not available in this slice: a circular document is written with origin 0 and its start cannot be moved.";

export interface TopologyWarning {
  readonly tone: "info" | "caution";
  readonly message: string;
}

/** The one `set-topology` command for a chosen topology. */
export function setTopologyOperation(choice: Topology): SetTopologyOperation {
  return {
    kind: "set-topology",
    topology: choice,
    origin: choice === "circular" ? 0 : null,
  };
}

/** A same-value apply submits nothing, so it creates no revision and no History. */
export function isTopologyChange(current: Topology, choice: Topology): boolean {
  return current !== choice;
}

/**
 * The warning that belongs to the change, not to the destination alone: a
 * circular-to-linear change can meet an origin-wrapping feature, while a
 * linear-to-circular change only closes the molecule. Primer records carry no
 * core location, so linearizing retains them instead of refusing the change.
 */
export function topologyWarning(current: Topology, choice: Topology): TopologyWarning {
  if (!isTopologyChange(current, choice)) {
    return {
      tone: "info",
      message: `The document is already ${choice}. Applying submits nothing, so the revision, dirty state and History stay unchanged.`,
    };
  }
  if (choice === "linear") {
    return {
      tone: "caution",
      message:
        "Linearizing opens the circle. A feature whose location wraps the origin cannot exist on a linear molecule, so the core refuses the change as feature.wrap-on-linear instead of truncating the annotation; remove or re-place those features first. Primer records carry no core location and are retained unchanged.",
    };
  }
  return {
    tone: "info",
    message:
      "Circularizing closes the molecule and sets origin 0. Residues and annotations are unchanged.",
  };
}

export interface TopologyRefusal {
  readonly code: string;
  readonly message: string;
}

/**
 * The authority's first error, kept by code so the dialog shows the named
 * refusal (`feature.wrap-on-linear`, `authority.origin-unsupported`, …) rather
 * than a generic failure.
 */
export function topologyRefusal(diagnostics: readonly Diagnostic[]): TopologyRefusal | null {
  const error = diagnostics.find((diagnostic) => diagnostic.severity === "error") ?? diagnostics[0];
  if (error === undefined) return null;
  return { code: error.code, message: error.message };
}
