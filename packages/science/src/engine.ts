/**
 * Framework-independent dispatch boundary for the science port.
 *
 * The returned object implements the frozen `@slapgene/core` `ScienceEngine`
 * interface. It owns no document, revision or I/O: it validates a core request,
 * checks the operation, capability version and typed parameters, and invokes an
 * injected handler. Every failure is an explicit core error result; an unknown
 * operation or a handler failure never produces a fabricated value.
 */
import {
  appendDiagnostic,
  parseScienceRequest,
  parseScienceResult,
  type Diagnostic,
  type JsonValue,
  type ScienceCapability,
  type ScienceErrorResult,
  type ScienceEngine,
  type ScienceRequest,
  type ScienceResult,
  type ScienceSequenceInput,
} from "@slapgene/core";

import type { ScienceOperationSpec } from "./contract.js";

export interface ScienceHandler {
  readonly spec: ScienceOperationSpec<JsonValue, JsonValue>;
  readonly run: (parameters: JsonValue, inputs: readonly ScienceSequenceInput[]) => unknown;
}

/**
 * A handler-detected, contract-named rejection.
 *
 * The engine maps it to an error result that keeps the handler's own diagnostic
 * code, so a rejected request is distinguishable from a crash. A handler must
 * throw this instead of returning an empty or default output when a request is
 * scientifically impossible.
 */
export class ScienceHandlerRejection extends Error {
  readonly code: string;
  readonly path: string;

  constructor(code: string, message: string, path = "$") {
    super(message);
    this.name = "ScienceHandlerRejection";
    this.code = code;
    this.path = path;
  }
}

/**
 * A handler's successful output plus non-fatal diagnostics.
 *
 * Most handlers return the output value alone. An operation that can complete
 * with a scientific caveat (for example a Golden Gate junction whose overhang
 * is self-complementary) returns this wrapper so the engine carries the warning
 * into the standard `ScienceResult.diagnostics` array instead of dropping it.
 * Errors are still thrown as `ScienceHandlerRejection`; this type never carries
 * an error diagnostic.
 */
export class ScienceHandlerResult<E extends JsonValue = JsonValue> {
  readonly value: E;
  readonly diagnostics: readonly Diagnostic[];

  constructor(value: E, diagnostics: readonly Diagnostic[]) {
    this.value = value;
    this.diagnostics = diagnostics;
  }
}

/** Attach warning diagnostics to a successful handler output. */
export function withScienceDiagnostics<E extends JsonValue>(
  value: E,
  diagnostics: readonly Diagnostic[],
): ScienceHandlerResult<E> {
  return new ScienceHandlerResult(value, diagnostics);
}

/**
 * Pair a typed spec with a typed handler while erasing to the registry shape.
 * The single cast is the safe point: `run` is only reachable after
 * `spec.validateParameters` has narrowed the same value.
 */
export function defineScienceHandler<P extends JsonValue, E extends JsonValue>(
  spec: ScienceOperationSpec<P, E>,
  run: (
    parameters: P,
    inputs: readonly ScienceSequenceInput[],
  ) => E | ScienceHandlerResult<E> | Promise<E | ScienceHandlerResult<E>>,
): ScienceHandler {
  return {
    spec,
    run: (parameters, inputs) => run(parameters as P, inputs),
  };
}

export interface ScienceEngineConfig {
  readonly id: string;
  readonly version: string;
  readonly handlers: readonly ScienceHandler[];
}

function requestIdOf(input: unknown): string {
  if (typeof input === "object" && input !== null && "requestId" in input) {
    const candidate = (input as { readonly requestId?: unknown }).requestId;
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return "unknown";
}

function errorResult(
  requestId: string,
  reason: ScienceErrorResult["reason"],
  diagnostics: readonly Diagnostic[],
): ScienceErrorResult {
  if (!diagnostics.some((entry) => entry.severity === "error")) {
    throw new Error("science error results require at least one error diagnostic");
  }
  return {
    status: "error",
    schemaVersion: 1,
    requestId,
    reason,
    diagnostics,
  };
}

function unsupportedOperation(
  requestId: string,
  operation: string,
  engineId: string,
): ScienceResult {
  const diagnostics: Diagnostic[] = [];
  appendDiagnostic(
    diagnostics,
    "science.unsupported-operation",
    "$.operation",
    `Operation ${JSON.stringify(operation)} is not implemented by ${engineId}`,
  );
  return errorResult(requestId, "unsupported-operation", diagnostics);
}

function capabilityVersionMismatch(
  requestId: string,
  handler: ScienceHandler,
  received: string,
): ScienceResult {
  const diagnostics: Diagnostic[] = [];
  appendDiagnostic(
    diagnostics,
    "science.capability-version-mismatch",
    "$.capabilityVersion",
    `Operation ${handler.spec.operation} supports capability version ${JSON.stringify(handler.spec.version)}, received ${JSON.stringify(received)}`,
  );
  return errorResult(requestId, "invalid-request", diagnostics);
}

function invalidParameters(requestId: string, handler: ScienceHandler): ScienceResult {
  const diagnostics: Diagnostic[] = [];
  appendDiagnostic(
    diagnostics,
    "science.invalid-parameters",
    "$.parameters",
    `Parameters do not match the ${handler.spec.operation} contract`,
  );
  return errorResult(requestId, "invalid-request", diagnostics);
}

function invalidOutput(requestId: string, handler: ScienceHandler): ScienceResult {
  const diagnostics: Diagnostic[] = [];
  appendDiagnostic(
    diagnostics,
    "science.invalid-output",
    "$.outputs[0].value",
    `Handler for ${handler.spec.operation} returned a value outside its output contract`,
  );
  return errorResult(requestId, "failed", diagnostics);
}

/** The handler's output, or the failed result that replaces it. */
type HandlerOutcome =
  | { readonly ok: true; readonly produced: unknown }
  | { readonly ok: false; readonly result: ScienceResult };

/** Run one handler, mapping its own rejection to a contract-named failure. */
async function runHandler(
  handler: ScienceHandler,
  request: ScienceRequest,
): Promise<HandlerOutcome> {
  try {
    return { ok: true, produced: await handler.run(request.parameters, request.inputs) };
  } catch (error: unknown) {
    const diagnostics: Diagnostic[] = [];
    if (error instanceof ScienceHandlerRejection) {
      appendDiagnostic(diagnostics, error.code, error.path, error.message);
    } else {
      appendDiagnostic(
        diagnostics,
        "science.handler-failed",
        "$",
        `Handler for ${handler.spec.operation} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { ok: false, result: errorResult(requestIdOf(request), "failed", diagnostics) };
  }
}

/** Unwrap a handler's optional diagnostics and validate its published output. */
function completeResult(
  requestId: string,
  handler: ScienceHandler,
  produced: unknown,
): ScienceResult {
  const output: unknown = produced instanceof ScienceHandlerResult ? produced.value : produced;
  const handlerDiagnostics = produced instanceof ScienceHandlerResult ? produced.diagnostics : [];
  if (!handler.spec.validateExpected(output as JsonValue)) {
    return invalidOutput(requestId, handler);
  }
  const result = parseScienceResult({
    status: "ok",
    schemaVersion: 1,
    requestId,
    outputs: [{ kind: handler.spec.outputKind, value: output as JsonValue }],
    diagnostics: [...handlerDiagnostics],
  });
  if (!result.ok) {
    return errorResult(requestId, "failed", result.diagnostics);
  }
  return result.value;
}

async function dispatchScience(
  requestId: string,
  request: ScienceRequest,
  handlers: ReadonlyMap<string, ScienceHandler>,
  engineId: string,
): Promise<ScienceResult> {
  const handler = handlers.get(request.operation);
  if (handler === undefined) {
    return unsupportedOperation(requestId, request.operation, engineId);
  }
  if (request.capabilityVersion !== handler.spec.version) {
    return capabilityVersionMismatch(requestId, handler, request.capabilityVersion);
  }
  if (!handler.spec.validateParameters(request.parameters)) {
    return invalidParameters(requestId, handler);
  }
  const outcome = await runHandler(handler, request);
  return outcome.ok ? completeResult(requestId, handler, outcome.produced) : outcome.result;
}

export function createScienceEngine(config: ScienceEngineConfig): ScienceEngine {
  if (config.id.length === 0 || config.version.length === 0) {
    throw new Error("science engine id and version must be non-empty");
  }
  const handlers = new Map<string, ScienceHandler>();
  for (const handler of config.handlers) {
    if (handlers.has(handler.spec.operation)) {
      throw new Error(`duplicate science operation: ${handler.spec.operation}`);
    }
    handlers.set(handler.spec.operation, handler);
  }

  return {
    id: config.id,
    version: config.version,
    capabilities(): readonly ScienceCapability[] {
      return [...handlers.values()].map((handler) => ({
        operation: handler.spec.operation,
        version: handler.spec.version,
        inputSchema: handler.spec.inputSchema,
        outputSchema: handler.spec.outputSchema,
        description: handler.spec.description,
      }));
    },
    async run(request: ScienceRequest): Promise<ScienceResult> {
      const requestId = requestIdOf(request);
      const parsed = parseScienceRequest(request);
      if (!parsed.ok) {
        return errorResult(requestId, "invalid-request", parsed.diagnostics);
      }
      return dispatchScience(requestId, parsed.value, handlers, config.id);
    },
  };
}
