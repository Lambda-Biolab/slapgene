import { expect } from "vitest";

import {
  commandScopeForOperation,
  DocumentAuthority,
  parseHistoryGraph,
  parseMoleculeDocument,
  parseTransactionResult,
  type AcceptedTransaction,
  type AuthorityOptions,
  type AuthoritySeed,
  type DocumentOperation,
  type HistoryGraph,
  type MoleculeDocument,
  type RejectedTransaction,
  type TransactionRejectionReason,
  type TransactionResult,
} from "../../src/index.js";
import { stableJson } from "../../src/runtime/stable-json.js";
import { cloneJson, expectValid, fixtureRecord, minimalDocument } from "../helpers.js";

let idCounter = 0;
let transactionCounter = 0;

export function makeDocument(overrides: Record<string, unknown> = {}): MoleculeDocument {
  return expectValid(parseMoleculeDocument({ ...minimalDocument(), ...overrides }));
}

export function fixtureDocument(name: string): MoleculeDocument {
  return expectValid(parseMoleculeDocument(cloneJson(fixtureRecord(name))));
}

export function fixtureHistory(name: string): HistoryGraph {
  return expectValid(parseHistoryGraph(cloneJson(fixtureRecord(name))));
}

export function seed(document: MoleculeDocument): AuthoritySeed {
  return { document };
}

export function location(
  kind: "single" | "joined" | "circular-wrap",
  segments: readonly (readonly [number, number])[],
): Record<string, unknown> {
  return {
    kind,
    segments: segments.map(([start, end]) => ({ start, end })),
  };
}

export function feature(
  id: string,
  start: number,
  end: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    name: id,
    type: "misc_feature",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
    ...overrides,
  };
}

export function translation(
  id: string,
  start: number,
  end: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    residues: "M",
    source: { kind: "range", start, end },
    frame: 1,
    codonTable: 1,
    sourceStrand: "forward",
    notes: "",
    metadata: {},
    ...overrides,
  };
}

export interface CommandOverrides {
  readonly transactionId?: string;
  readonly commandId?: string;
  readonly surfaceId?: string;
  readonly baseRevision?: number;
  readonly documentId?: string;
}

export function commandFor(
  document: MoleculeDocument,
  operation: DocumentOperation,
  overrides: CommandOverrides = {},
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    commandId: overrides.commandId ?? "cmd-1",
    documentId: overrides.documentId ?? document.documentId,
    surfaceId: overrides.surfaceId ?? "surface-main",
    transactionId: overrides.transactionId ?? `tx-${String(++transactionCounter)}`,
    baseRevision: overrides.baseRevision ?? document.revision,
    scope: commandScopeForOperation(operation),
    operation,
  };
}

export function testOptions(overrides: Partial<AuthorityOptions> = {}): AuthorityOptions {
  return {
    authorityId: "auth-test",
    author: "Test Agent",
    now: () => "2026-02-01T00:00:00Z",
    idFactory: (prefix: string) => `${prefix}-${String(++idCounter)}`,
    ...overrides,
  };
}

export function createAuthority(
  seeds: readonly AuthoritySeed[],
  overrides: Partial<AuthorityOptions> = {},
): DocumentAuthority {
  return expectValid(DocumentAuthority.create(seeds, testOptions(overrides)));
}

export function expectAccepted(result: TransactionResult): AcceptedTransaction {
  expect(result.status).toBe("accepted");
  if (result.status !== "accepted") {
    throw new Error("Expected an accepted transaction");
  }
  expectValid(parseTransactionResult(result));
  return result;
}

export function expectRejected(
  result: TransactionResult,
  reason: TransactionRejectionReason,
  code?: string,
): RejectedTransaction {
  expect(result.status).toBe("rejected");
  if (result.status !== "rejected") {
    throw new Error("Expected a rejected transaction");
  }
  expect(result.reason).toBe(reason);
  if (code !== undefined) {
    expect(result.diagnostics.map((entry) => entry.code)).toContain(code);
  }
  expectValid(parseTransactionResult(result));
  return result;
}

export function sameContent(left: MoleculeDocument, right: MoleculeDocument): boolean {
  return stableJson({ ...left, revision: 0 }) === stableJson({ ...right, revision: 0 });
}

export function contentText(document: MoleculeDocument): string {
  return stableJson({ ...document, revision: 0 });
}
