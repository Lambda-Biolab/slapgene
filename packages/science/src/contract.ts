/**
 * Science operation contract: values, tolerances and typed operation specs.
 *
 * These types extend the frozen `@slapgene/core` `ScienceEngine` envelope. They
 * do not modify core: a request is a core `ScienceRequest`, a result is a core
 * `ScienceResult`, and an implementation is a core `ScienceEngine`. What this
 * package adds is the per-operation parameter/output typing, the versioned
 * capability descriptors, the golden comparison rules and the dispatch
 * boundary. No scientific algorithm is implemented here.
 */
import type { JsonValue, ScienceSequenceInput } from "@slapgene/core";

/** Capability version shared by every operation in this slice. */
export const SCIENCE_CONTRACT_VERSION = "1.0" as const;

/**
 * Comparison rule for one numeric quantity in a golden expectation.
 *
 * `path` is a canonical expectation path: `$` root, `.key` for objects and
 * `[]` for array elements (for example `$.fragments[].length`). Every numeric
 * leaf in a golden expected value must have exactly one rule; a universal
 * tolerance is prohibited because integer coordinates and a floating-point
 * thermodynamic quantity do not share an error model.
 */
export type ToleranceSpec =
  | {
      readonly path: string;
      readonly mode: "exact";
      readonly justification: string;
    }
  | {
      readonly path: string;
      readonly mode: "absolute";
      readonly value: number;
      readonly unit: string;
      readonly justification: string;
    };

/**
 * One versioned science operation.
 *
 * `validateParameters` and `validateExpected` are runtime guards, so a fixture,
 * a caller or a handler cannot smuggle an untyped value past the boundary.
 * `outputKind` names the single core `ScienceOutput.kind` the operation emits.
 */
export interface ScienceOperationSpec<
  P extends JsonValue = JsonValue,
  E extends JsonValue = JsonValue,
> {
  readonly operation: string;
  readonly version: string;
  readonly inputSchema: string;
  readonly outputSchema: string;
  readonly outputKind: string;
  readonly description: string;
  readonly tolerances: readonly ToleranceSpec[];
  readonly validateParameters: (value: JsonValue) => value is P;
  readonly validateExpected: (value: JsonValue) => value is E;
}

/** A handler is a pure value-in/value-out function; it never sees a document. */
export interface ScienceHandlerSpec<P extends JsonValue, E extends JsonValue> {
  readonly spec: ScienceOperationSpec<P, E>;
  readonly run: (parameters: P, inputs: readonly ScienceSequenceInput[]) => E | Promise<E>;
}
