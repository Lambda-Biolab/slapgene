/**
 * VF06L: atomicity and duplicate prevention for sequential assembly creation.
 *
 * The optional PCR intermediates are created before the assembled product. A
 * failure after an earlier document succeeded leaves that document open, so a
 * retry must resume the remaining steps instead of recreating the completed
 * ones, and the error must name the partial result honestly.
 */
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createProgressAfterFailure,
  createdStepsForPlan,
  runAssemblyCreateSteps,
  type AssemblyCreateProgress,
} from "../../src/renderer/src/components/assembly/assembly-creation";
import type { CreateDocumentPayload, DocumentCreateResponse } from "../../src/shared/ipc";

type AssemblyCreateStep = Parameters<typeof runAssemblyCreateSteps>[0][number];

interface CreateCall {
  readonly payload: CreateDocumentPayload;
  readonly summary: string;
}

function step(name: string, residues: string): AssemblyCreateStep {
  return {
    payload: { name, molecule: "dna", topology: "linear", residues },
    summary: `Created ${name}`,
  };
}

function createdResponse(documentId: string): DocumentCreateResponse {
  return {
    ok: true,
    documentId,
    formatId: "opengene-project",
    document: moleculeDocumentFromDraft({
      documentId,
      name: documentId,
      molecule: "dna",
      topology: "linear",
      residues: "ACGT",
    }),
    history: null,
    savedRevision: null,
    savedHistoryFingerprint: null,
    recovered: false,
    diagnostics: [],
  };
}

function failureResponse(message = "disk full"): DocumentCreateResponse {
  return { ok: false, code: "internal-error", message, diagnostics: [] };
}

describe("assembly create atomicity", () => {
  const P = step("P PCR product", "AAAA");
  const Q = step("Q PCR product", "CCCC");
  const PRODUCT = step("Assembled", "GGGG");
  const STEPS = [P, Q, PRODUCT] as const;

  it("stops on a failed second intermediate and retries only the remaining steps", async () => {
    const calls: CreateCall[] = [];
    const documentIds: Readonly<Record<string, string>> = {
      "P PCR product": "doc-p",
      "Q PCR product": "doc-q",
      Assembled: "doc-product",
    };
    let failingName: string | null = "Q PCR product";
    const create = async (
      payload: CreateDocumentPayload,
      summary: string,
    ): Promise<DocumentCreateResponse | null> => {
      calls.push({ payload, summary });
      if (payload.name === failingName) return failureResponse();
      return createdResponse(documentIds[payload.name] ?? "doc-unknown");
    };

    const failed = await runAssemblyCreateSteps(STEPS, create);

    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.createdSteps).toMatchObject([
      { index: 0, name: "P PCR product", documentId: "doc-p" },
    ]);
    expect(failed.failedStep).toBe(1);
    expect(failed.failedName).toBe("Q PCR product");
    expect(failed.canResume).toBe(true);
    expect(failed.message).toBe(
      "internal-error: disk full. Already created and left open: P PCR product (doc-p). Retry Assemble to create the remaining 2 documents without recreating these documents.",
    );
    expect(calls.map((call) => call.payload.name)).toEqual(["P PCR product", "Q PCR product"]);

    calls.length = 0;
    failingName = null;
    const resumed = await runAssemblyCreateSteps(STEPS, create, failed.createdSteps);

    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.createdSteps.map((entry) => entry.name)).toEqual([
      "P PCR product",
      "Q PCR product",
      "Assembled",
    ]);
    expect(resumed.createdSteps.map((entry) => entry.documentId)).toEqual([
      "doc-p",
      "doc-q",
      "doc-product",
    ]);
    expect(calls.map((call) => call.payload.name)).toEqual(["Q PCR product", "Assembled"]);
  });

  it("reports intermediates still open when the product fails and retries only the product", async () => {
    const calls: CreateCall[] = [];
    const documentIds: Readonly<Record<string, string>> = {
      "P PCR product": "doc-p",
      "Q PCR product": "doc-q",
      Assembled: "doc-product",
    };
    let productFails = true;
    const create = async (
      payload: CreateDocumentPayload,
      summary: string,
    ): Promise<DocumentCreateResponse | null> => {
      calls.push({ payload, summary });
      if (payload.name === "Assembled" && productFails) return failureResponse("write denied");
      return createdResponse(documentIds[payload.name] ?? "doc-unknown");
    };

    const failed = await runAssemblyCreateSteps(STEPS, create);

    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.createdSteps.map((entry) => entry.name)).toEqual([
      "P PCR product",
      "Q PCR product",
    ]);
    expect(failed.failedStep).toBe(2);
    expect(failed.failedName).toBe("Assembled");
    expect(failed.message).toBe(
      "internal-error: write denied. Already created and left open: P PCR product (doc-p), Q PCR product (doc-q). Retry Assemble to create the remaining 1 document without recreating these documents.",
    );
    expect(calls.map((call) => call.payload.name)).toEqual([
      "P PCR product",
      "Q PCR product",
      "Assembled",
    ]);

    calls.length = 0;
    productFails = false;
    const resumed = await runAssemblyCreateSteps(STEPS, create, failed.createdSteps);

    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(calls.map((call) => call.payload.name)).toEqual(["Assembled"]);
    expect(resumed.createdSteps.map((entry) => entry.documentId)).toEqual([
      "doc-p",
      "doc-q",
      "doc-product",
    ]);
  });

  it("keeps the single-document success path unchanged", async () => {
    const calls: CreateCall[] = [];
    const create = async (
      payload: CreateDocumentPayload,
      summary: string,
    ): Promise<DocumentCreateResponse | null> => {
      calls.push({ payload, summary });
      return createdResponse("doc-product");
    };

    const result = await runAssemblyCreateSteps([PRODUCT], create);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(calls).toHaveLength(1);
    expect(calls[0]?.payload).toBe(PRODUCT.payload);
    expect(calls[0]?.summary).toBe(PRODUCT.summary);
    expect(result.createdSteps).toMatchObject([
      { index: 0, name: "Assembled", documentId: "doc-product" },
    ]);
  });

  it("writes nothing and records no partial progress when the first step is refused", async () => {
    const calls: CreateCall[] = [];
    const create = async (
      payload: CreateDocumentPayload,
      summary: string,
    ): Promise<DocumentCreateResponse | null> => {
      calls.push({ payload, summary });
      return failureResponse("bad payload");
    };

    const result = await runAssemblyCreateSteps(STEPS, create);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(calls.map((call) => call.payload.name)).toEqual(["P PCR product"]);
    expect(result.createdSteps).toEqual([]);
    expect(result.failedStep).toBe(0);
    expect(result.failedName).toBe("P PCR product");
    expect(result.message).toBe("internal-error: bad payload");
    expect(createProgressAfterFailure({ planKey: "plan-1", result })).toBeNull();
  });

  it("resets retained progress when the plan key changes", async () => {
    const create = async (
      payload: CreateDocumentPayload,
    ): Promise<DocumentCreateResponse | null> =>
      payload.name === "P PCR product" ? createdResponse("doc-p") : failureResponse();
    const result = await runAssemblyCreateSteps(STEPS, create);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const progress: AssemblyCreateProgress | null = createProgressAfterFailure({
      planKey: "plan-1",
      result,
    });
    expect(createdStepsForPlan(progress, "plan-1")).toEqual(result.createdSteps);
    expect(createdStepsForPlan(progress, "plan-2")).toEqual([]);
    expect(createdStepsForPlan(progress, null)).toEqual([]);
    expect(createdStepsForPlan(null, "plan-1")).toEqual([]);

    // A new plan key must run every step of the new plan, not skip by index.
    const retryCalls: string[] = [];
    const retry = await runAssemblyCreateSteps(
      STEPS,
      async (payload) => {
        retryCalls.push(payload.name);
        return createdResponse(`doc-${retryCalls.length}`);
      },
      createdStepsForPlan(progress, "plan-2"),
    );
    expect(retry.ok).toBe(true);
    expect(retryCalls).toEqual(["P PCR product", "Q PCR product", "Assembled"]);
  });

  it("does not reuse an earlier index when the step list changes", async () => {
    const documentIds: Readonly<Record<string, string>> = {
      "P PCR product": "doc-p",
      Assembled: "doc-product",
    };
    const create = async (
      payload: CreateDocumentPayload,
    ): Promise<DocumentCreateResponse | null> =>
      payload.name === "Assembled"
        ? failureResponse()
        : createdResponse(documentIds[payload.name] ?? "doc-unknown");
    const failed = await runAssemblyCreateSteps([P, PRODUCT], create);

    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.createdSteps.map((entry) => entry.name)).toEqual(["P PCR product"]);

    // Unchecking the PCR box leaves only the product at index 0. The retained
    // P entry must not be treated as the completed product step.
    const calls: string[] = [];
    const resumed = await runAssemblyCreateSteps(
      [PRODUCT],
      async (payload) => {
        calls.push(payload.name);
        return createdResponse("doc-product");
      },
      failed.createdSteps,
    );
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(calls).toEqual(["Assembled"]);
    expect(resumed.createdSteps).toMatchObject([
      { index: 0, name: "Assembled", documentId: "doc-product" },
    ]);
  });
});
