/**
 * Pure science port.
 *
 * Core passes value copies in and receives serializable outputs out. A science
 * engine never receives a mutable document and never owns a revision; the
 * caller applies an accepted result through a core mutation command.
 *
 * This slice deliberately ships no algorithm implementation. v1 freezes the
 * request/result/capability envelope so R5 can add versioned algorithms without
 * another cross-package interface break.
 */
import * as z from "zod";

import {
  DOCUMENT_LIMITS,
  findInvalidResidue,
  moleculeTypeSchema,
  strandednessSchema,
  topologySchema,
} from "./document.js";
import { jsonObjectSchema, jsonValueSchema } from "./json.js";
import { displayTextSchema, nonEmptyTextSchema } from "./scalars.js";
import {
  appendDiagnostic,
  diagnosticSchema,
  parseContract,
  schemaVersionSchema,
  type Diagnostic,
  type ValidationResult,
} from "./validation.js";

const scienceSequenceInputSchema = z
  .strictObject({
    kind: z.literal("sequence"),
    molecule: moleculeTypeSchema,
    topology: topologySchema,
    strandedness: strandednessSchema,
    residues: z.string().max(DOCUMENT_LIMITS.maxResidues),
  })
  .readonly();
export type ScienceSequenceInput = z.infer<typeof scienceSequenceInputSchema>;

const scienceInputSchema = z.discriminatedUnion("kind", [scienceSequenceInputSchema]);

const scienceOutputSchema = z
  .strictObject({
    kind: nonEmptyTextSchema,
    value: jsonValueSchema,
  })
  .readonly();
export type ScienceOutput = z.infer<typeof scienceOutputSchema>;

const scienceCapabilitySchema = z
  .strictObject({
    operation: nonEmptyTextSchema,
    version: nonEmptyTextSchema,
    inputSchema: nonEmptyTextSchema,
    outputSchema: nonEmptyTextSchema,
    description: displayTextSchema,
  })
  .readonly();
export type ScienceCapability = z.infer<typeof scienceCapabilitySchema>;

const scienceRequestSchema = z
  .strictObject({
    schemaVersion: schemaVersionSchema,
    requestId: nonEmptyTextSchema,
    operation: nonEmptyTextSchema,
    capabilityVersion: nonEmptyTextSchema,
    parameters: jsonObjectSchema,
    inputs: z.array(scienceInputSchema).min(1).max(1_000).readonly(),
  })
  .readonly();
export type ScienceRequest = z.infer<typeof scienceRequestSchema>;

const scienceOkResultSchema = z
  .strictObject({
    status: z.literal("ok"),
    schemaVersion: schemaVersionSchema,
    requestId: nonEmptyTextSchema,
    outputs: z.array(scienceOutputSchema).min(1).max(10_000).readonly(),
    diagnostics: z.array(diagnosticSchema).max(10_000).readonly(),
  })
  .readonly();

const scienceErrorResultSchema = z
  .strictObject({
    status: z.literal("error"),
    schemaVersion: schemaVersionSchema,
    requestId: nonEmptyTextSchema,
    reason: z.enum(["unsupported-operation", "invalid-request", "failed"]),
    diagnostics: z.array(diagnosticSchema).min(1).max(10_000).readonly(),
  })
  .readonly();

const scienceResultSchema = z.discriminatedUnion("status", [
  scienceOkResultSchema,
  scienceErrorResultSchema,
]);
export type ScienceErrorResult = z.infer<typeof scienceErrorResultSchema>;
export type ScienceResult = z.infer<typeof scienceResultSchema>;

export interface ScienceEngine {
  readonly id: string;
  readonly version: string;
  capabilities(): readonly ScienceCapability[];
  run(request: ScienceRequest): Promise<ScienceResult>;
}

function sequenceInputIssues(input: ScienceSequenceInput, path: string): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (input.topology === "circular" && input.residues.length === 0) {
    appendDiagnostic(
      issues,
      "science.empty-circular",
      `${path}.residues`,
      "An empty circular sequence is invalid",
    );
  }
  if (input.molecule === "protein") {
    if (input.topology !== "linear") {
      appendDiagnostic(
        issues,
        "science.protein-topology",
        `${path}.topology`,
        "Protein inputs must be linear",
      );
    }
    if (input.strandedness !== "single") {
      appendDiagnostic(
        issues,
        "science.protein-strandedness",
        `${path}.strandedness`,
        "Protein inputs must be single-stranded",
      );
    }
  }
  const invalid = findInvalidResidue(input.residues, input.molecule);
  if (invalid !== null) {
    appendDiagnostic(
      issues,
      "science.invalid-residues",
      `${path}.residues`,
      `Residue ${JSON.stringify(invalid.residue)} at index ${String(invalid.index)} is not in the ${input.molecule} IUPAC alphabet`,
    );
  }
  return issues;
}

function scienceRequestIssues(request: ScienceRequest): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  request.inputs.forEach((input, index) => {
    issues.push(...sequenceInputIssues(input, `$.inputs[${String(index)}]`));
  });
  return issues;
}

function scienceResultIssues(result: ScienceResult): readonly Diagnostic[] {
  if (result.status === "error") {
    if (!result.diagnostics.some((entry) => entry.severity === "error")) {
      return [
        {
          code: "science.error-without-diagnostic",
          path: "$.diagnostics",
          message: "A science error result must include at least one error diagnostic",
          severity: "error",
        },
      ];
    }
  }
  return [];
}

export function parseScienceCapability(input: unknown): ValidationResult<ScienceCapability> {
  return parseContract(input, scienceCapabilitySchema, () => []);
}

export function validateScienceCapability(input: unknown): readonly Diagnostic[] {
  const parsed = parseScienceCapability(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

export function parseScienceRequest(input: unknown): ValidationResult<ScienceRequest> {
  return parseContract(input, scienceRequestSchema, scienceRequestIssues);
}

export function validateScienceRequest(input: unknown): readonly Diagnostic[] {
  const parsed = parseScienceRequest(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

export function parseScienceResult(input: unknown): ValidationResult<ScienceResult> {
  return parseContract(input, scienceResultSchema, scienceResultIssues);
}

export function validateScienceResult(input: unknown): readonly Diagnostic[] {
  const parsed = parseScienceResult(input);
  return parsed.ok ? [] : parsed.diagnostics;
}
