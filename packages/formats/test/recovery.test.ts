import { createHash } from "node:crypto";

import {
  DocumentAuthority,
  appendSnapshotEvent,
  createRootHistory,
  type HistoryGraph,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  canonicalJsonBytes,
  crc32Hex,
  createProjectFile,
  decodeRecoveryJournal,
  decideRecovery,
  DURABLE_WRITE_STEPS,
  encodeRecoveryJournal,
  executeDurableWrite,
  executeJournalDiscard,
  executeJournalWrite,
  historyFingerprint,
  JOURNAL_WRITE_STEPS,
  planDurableWrite,
  readProjectFile,
  RECOVERY_CONTRACT,
  RECOVERY_JOURNAL_SUFFIX,
  upsertProjectDocument,
  writeProjectFile,
  type DurableWritePlan,
  type DurableWritePort,
  type FileBinding,
  type RecoveryJournalPayload,
  type RecoverySavedState,
} from "../src/index.js";
import {
  dnaDocument,
  fixedClock,
  historyClock,
  LATER,
  NOW,
  rootHistory,
  savePointFor,
  twoEventHistory,
} from "./helpers/project.js";

/** Assert a discriminated result is the success arm and narrow it. */
function expectOk<T extends { readonly ok: boolean }>(value: T): Extract<T, { readonly ok: true }> {
  expect(value.ok).toBe(true);
  if (!value.ok) {
    throw new Error("expected a successful result");
  }
  return value as Extract<T, { readonly ok: true }>;
}

/** A required value, with a clear failure when it is null or absent. */
function requireNonNull<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) {
    throw new Error(message);
  }
  return value;
}

class SimulatedFileSystem implements DurableWritePort {
  readonly files = new Map<string, Uint8Array>();
  readonly writes: string[] = [];
  readonly steps: string[] = [];
  crashAt: number | null = null;

  private tick(step: string): void {
    this.steps.push(step);
    if (this.crashAt === this.steps.length) {
      throw new Error(`simulated crash at ${step}`);
    }
  }

  writeFile(path: string, bytes: Uint8Array): void {
    this.tick(`write:${path}`);
    this.writes.push(path);
    this.files.set(path, new Uint8Array(bytes));
  }

  fsyncFile(path: string): void {
    this.tick(`fsync-file:${path}`);
  }

  fsyncDirectory(directory: string): void {
    this.tick(`fsync-directory:${directory}`);
  }

  rename(from: string, to: string): void {
    this.tick(`rename:${from}->${to}`);
    const content = this.files.get(from);
    if (content === undefined) {
      throw new Error(`rename source missing: ${from}`);
    }
    this.files.set(to, content);
    this.files.delete(from);
  }

  remove(path: string): void {
    this.tick(`remove:${path}`);
    this.files.delete(path);
  }

  link(from: string, to: string): void {
    this.tick(`link:${from}->${to}`);
    if (this.files.has(to)) {
      const error = new Error(`EEXIST: ${to}`);
      (error as Error & { code?: string }).code = "EEXIST";
      throw error;
    }
    const content = this.files.get(from);
    if (content === undefined) {
      throw new Error(`link source missing: ${from}`);
    }
    this.files.set(to, content);
  }
}

function plan(): DurableWritePlan {
  const result = planDurableWrite("/tmp/project.sdna", "writer-1");
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error("Plan failed");
  }
  return result.value;
}

const JOURNAL_BINDING = {
  canonicalPath: "/tmp/project.sdna",
  fileId: "7:42",
  byteLength: 4,
  sha256: "a".repeat(64),
};

function payload(): RecoveryJournalPayload {
  const base = dnaDocument("journal-doc");
  const { current, history } = twoEventHistory(base);
  return {
    documentId: base.documentId,
    baseRevision: 0,
    revision: 1,
    formatId: "snapgene-dna",
    createdAt: NOW,
    document: current,
    history,
    targetBinding: JOURNAL_BINDING,
  };
}

function encodedPayload(value = payload()): Uint8Array {
  const encoded = encodeRecoveryJournal(value);
  expect(encoded.ok).toBe(true);
  if (!encoded.ok) {
    throw new Error("Journal encoding failed");
  }
  return encoded.value;
}

describe("recovery journal codec", () => {
  it("round-trips a validated document and History graph", () => {
    const value = payload();
    const bytes = encodedPayload(value);
    const decoded = decodeRecoveryJournal(bytes);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }
    expect(decoded.value.payload).toEqual(value);
    expect(decoded.value.checksum).toMatch(/^[0-9a-f]{8}$/u);
    expect(decoded.value.schemaVersion).toBe(2);
  });

  it("encodes deterministically for the same payload", () => {
    const value = payload();
    expect(Buffer.from(encodedPayload(value)).equals(Buffer.from(encodedPayload(value)))).toBe(
      true,
    );
  });

  it("rejects a corrupt checksum", () => {
    const bytes = encodedPayload();
    const text = new TextDecoder().decode(bytes);
    const record = JSON.parse(text) as Record<string, unknown>;
    record["checksum"] = "00000000";
    const decoded = decodeRecoveryJournal(new TextEncoder().encode(JSON.stringify(record)));
    expect(decoded.ok).toBe(false);
    if (decoded.ok) {
      return;
    }
    expect(decoded.diagnostics[0]?.code).toBe("recovery.journal-checksum");
  });

  it("rejects a torn journal", () => {
    const bytes = encodedPayload();
    const decoded = decodeRecoveryJournal(bytes.subarray(0, bytes.length - 20));
    expect(decoded.ok).toBe(false);
  });

  it("refuses an existing journal carrying a v1 History graph instead of migrating it", () => {
    const base = dnaDocument("journal-v1");
    const { current, history } = twoEventHistory(base);
    const legacyHistory = { ...history, schemaVersion: 1 } as unknown as typeof history;
    const legacyPayload: RecoveryJournalPayload = {
      documentId: base.documentId,
      baseRevision: 0,
      revision: current.revision,
      formatId: "snapgene-dna",
      createdAt: NOW,
      document: current,
      history: legacyHistory,
      targetBinding: JOURNAL_BINDING,
    };

    const encodedLegacy = encodeRecoveryJournal(legacyPayload);
    expect(encodedLegacy.ok).toBe(false);
    if (!encodedLegacy.ok) {
      expect(
        encodedLegacy.diagnostics.some((entry) => entry.code === "schema.unsupported-version"),
      ).toBe(true);
    }

    const record = {
      schemaVersion: 2,
      payload: legacyPayload,
      checksum: crc32Hex(canonicalJsonBytes(legacyPayload)),
    };
    const decoded = decodeRecoveryJournal(new TextEncoder().encode(JSON.stringify(record)));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.diagnostics.some((entry) => entry.code === "schema.unsupported-version")).toBe(
        true,
      );
    }
  });

  it("rejects a v1 journal record instead of accepting it under the current schema", () => {
    const value = payload();
    const record = {
      schemaVersion: 1,
      payload: value,
      checksum: crc32Hex(canonicalJsonBytes(value)),
    };
    const decoded = decodeRecoveryJournal(new TextEncoder().encode(JSON.stringify(record)));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(
        decoded.diagnostics.some(
          (entry) => entry.code === "recovery.journal-invalid" && entry.path === "$.schemaVersion",
        ),
      ).toBe(true);
    }
  });

  it("rejects a journal payload without a target binding", () => {
    const { targetBinding: _omitted, ...legacy } = payload();
    const encoded = encodeRecoveryJournal(legacy as RecoveryJournalPayload);
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) {
      expect(
        encoded.diagnostics.some((entry) => entry.code === "recovery.missing-target-binding"),
      ).toBe(true);
    }

    const record = {
      schemaVersion: 2,
      payload: legacy,
      checksum: crc32Hex(canonicalJsonBytes(legacy)),
    };
    const decoded = decodeRecoveryJournal(new TextEncoder().encode(JSON.stringify(record)));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(
        decoded.diagnostics.some(
          (entry) =>
            entry.code === "recovery.journal-invalid" && entry.path === "$.payload.targetBinding",
        ),
      ).toBe(true);
    }
  });

  it("rejects a payload whose document revision disagrees", () => {
    const value = { ...payload(), revision: 5 };
    const encoded = encodeRecoveryJournal(value);
    expect(encoded.ok).toBe(false);
    if (encoded.ok) {
      return;
    }
    expect(encoded.diagnostics.some((entry) => entry.code === "recovery.revision-mismatch")).toBe(
      true,
    );
  });

  it("rejects a journal whose History current snapshot disagrees with its document", () => {
    const value = payload();
    const mismatch: RecoveryJournalPayload = {
      ...value,
      document: { ...value.document, name: "different current document" },
    };
    const encoded = encodeRecoveryJournal(mismatch);
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) {
      expect(
        encoded.diagnostics.some((entry) => entry.code === "recovery.history-snapshot-mismatch"),
      ).toBe(true);
    }
    const record = {
      schemaVersion: 2,
      payload: mismatch,
      checksum: crc32Hex(canonicalJsonBytes(mismatch)),
    };
    const decoded = decodeRecoveryJournal(new TextEncoder().encode(JSON.stringify(record)));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(
        decoded.diagnostics.some((entry) => entry.code === "recovery.history-snapshot-mismatch"),
      ).toBe(true);
    }
  });

  it("rejects a journal whose History document or current revision disagrees", () => {
    const value = payload();
    const otherHistory = twoEventHistory(dnaDocument("another-document", 0)).history;
    const mismatched: RecoveryJournalPayload = { ...value, history: otherHistory };
    const encoded = encodeRecoveryJournal(mismatched);
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) {
      expect(
        encoded.diagnostics.some((entry) => entry.code === "recovery.history-document-mismatch"),
      ).toBe(true);
    }
    const record = {
      schemaVersion: 2,
      payload: mismatched,
      checksum: crc32Hex(canonicalJsonBytes(mismatched)),
    };
    const decoded = decodeRecoveryJournal(new TextEncoder().encode(JSON.stringify(record)));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(
        decoded.diagnostics.some((entry) => entry.code === "recovery.history-document-mismatch"),
      ).toBe(true);
    }

    const wrongRevision: RecoveryJournalPayload = {
      ...value,
      revision: value.revision + 1,
      document: { ...value.document, revision: value.document.revision + 1 },
    };
    const wrongRevisionEncoded = encodeRecoveryJournal(wrongRevision);
    expect(wrongRevisionEncoded.ok).toBe(false);
    if (!wrongRevisionEncoded.ok) {
      expect(
        wrongRevisionEncoded.diagnostics.some(
          (entry) => entry.code === "recovery.history-revision-mismatch",
        ),
      ).toBe(true);
    }
  });

  it("rejects a journal whose History current snapshot is unavailable", () => {
    const value = payload();
    const history = value.history;
    if (history === null) throw new Error("expected History");
    const unavailable: HistoryGraph = {
      ...history,
      states: history.states.map((state) =>
        state.stateId === history.currentStateId
          ? {
              kind: "snapshot" as const,
              availability: "unavailable" as const,
              stateId: state.stateId,
              sourceId: state.sourceId,
              documentId: state.documentId,
              revision: state.revision,
              reason: "withheld",
            }
          : state,
      ),
    };
    const invalid: RecoveryJournalPayload = { ...value, history: unavailable };
    const encoded = encodeRecoveryJournal(invalid);
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) {
      expect(
        encoded.diagnostics.some((entry) => entry.code === "recovery.history-snapshot-unavailable"),
      ).toBe(true);
    }
  });

  it("rejects a base revision newer than the journal revision", () => {
    const value = { ...payload(), baseRevision: 4 };
    const encoded = encodeRecoveryJournal(value);
    expect(encoded.ok).toBe(false);
    if (encoded.ok) {
      return;
    }
    expect(encoded.diagnostics.some((entry) => entry.code === "recovery.base-after-revision")).toBe(
      true,
    );
  });
});

describe("durable write plan", () => {
  it("places temporary and journal files beside the target", () => {
    const writePlan = plan();
    expect(writePlan.targetPath).toBe("/tmp/project.sdna");
    expect(writePlan.directory).toBe("/tmp");
    expect(writePlan.temporaryPath).toBe("/tmp/project.sdna.writer-1.tmp");
    expect(writePlan.journalPath).toBe(`/tmp/project.sdna${RECOVERY_JOURNAL_SUFFIX}`);
    expect(DURABLE_WRITE_STEPS).toEqual([
      "write-temporary",
      "fsync-temporary",
      "fsync-directory",
      "rename-temporary-over-target",
      "fsync-directory-after-rename",
    ]);
    expect(JOURNAL_WRITE_STEPS).toHaveLength(5);
  });

  it("rejects an unsafe temporary token", () => {
    expect(planDurableWrite("/tmp/project.sdna", "../escape").ok).toBe(false);
    expect(planDurableWrite("/tmp/project.sdna", "").ok).toBe(false);
  });

  it("keeps a Windows drive-root target beside the root directory", () => {
    const result = planDurableWrite("C:\\project.sdna", "writer-1");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.directory).toBe("C:\\");
    expect(result.value.temporaryPath).toBe("C:\\project.sdna.writer-1.tmp");
  });

  it("documents the promotion and discard rules", () => {
    expect(RECOVERY_CONTRACT.journalPath).toContain(RECOVERY_JOURNAL_SUFFIX);
    expect(RECOVERY_CONTRACT.invariants.join(" ")).toContain("never opened for writing");
    expect(RECOVERY_CONTRACT.promotion.length).toBeGreaterThan(0);
    expect(RECOVERY_CONTRACT.discard.length).toBeGreaterThan(0);
  });
});

describe("crash-safe write simulation", () => {
  const oldBytes = new TextEncoder().encode("old saved file");
  const newBytes = new TextEncoder().encode("new complete file");

  it("never leaves a partially written target at any crash point", () => {
    const writePlan = plan();
    for (let crashAt = 1; crashAt <= 5; crashAt += 1) {
      const fileSystem = new SimulatedFileSystem();
      fileSystem.files.set(writePlan.targetPath, oldBytes);
      fileSystem.crashAt = crashAt;
      expect(() => executeDurableWrite(fileSystem, writePlan, newBytes)).toThrow(
        /simulated crash/u,
      );
      const target = fileSystem.files.get(writePlan.targetPath);
      expect(target).toBeDefined();
      if (crashAt <= 4) {
        expect(Buffer.from(target as Uint8Array).equals(Buffer.from(oldBytes))).toBe(true);
      } else {
        expect(Buffer.from(target as Uint8Array).equals(Buffer.from(newBytes))).toBe(true);
      }
      // The saved target is never opened for writing. A crash before the first
      // write leaves no temporary file at all.
      expect(fileSystem.writes).not.toContain(writePlan.targetPath);
      if (crashAt === 1) {
        expect(fileSystem.writes).toHaveLength(0);
      } else {
        expect(fileSystem.writes).toContain(writePlan.temporaryPath);
      }
    }
  });

  it("completes the save when no crash occurs", () => {
    const fileSystem = new SimulatedFileSystem();
    const writePlan = plan();
    fileSystem.files.set(writePlan.targetPath, oldBytes);
    executeDurableWrite(fileSystem, writePlan, newBytes);
    expect(
      Buffer.from(fileSystem.files.get(writePlan.targetPath) as Uint8Array).equals(
        Buffer.from(newBytes),
      ),
    ).toBe(true);
    expect(fileSystem.files.has(writePlan.temporaryPath)).toBe(false);
  });

  it("leaves either no journal or a complete journal, and never touches the target", () => {
    const writePlan = plan();
    const journal = encodedPayload();
    for (let crashAt = 1; crashAt <= 5; crashAt += 1) {
      const fileSystem = new SimulatedFileSystem();
      fileSystem.files.set(writePlan.targetPath, oldBytes);
      fileSystem.crashAt = crashAt;
      expect(() => executeJournalWrite(fileSystem, writePlan, journal)).toThrow(/simulated crash/u);
      expect(
        Buffer.from(fileSystem.files.get(writePlan.targetPath) as Uint8Array).equals(
          Buffer.from(oldBytes),
        ),
      ).toBe(true);
      const writtenJournal = fileSystem.files.get(writePlan.journalPath);
      if (crashAt < 4) {
        expect(writtenJournal).toBeUndefined();
      } else if (writtenJournal !== undefined) {
        expect(Buffer.from(writtenJournal).equals(Buffer.from(journal))).toBe(true);
      }
      expect(fileSystem.writes).not.toContain(writePlan.targetPath);
    }
  });

  it("removes the journal only after a durable save rename", () => {
    const fileSystem = new SimulatedFileSystem();
    const writePlan = plan();
    fileSystem.files.set(writePlan.targetPath, oldBytes);
    const journal = encodedPayload();
    executeJournalWrite(fileSystem, writePlan, journal);
    expect(fileSystem.files.has(writePlan.journalPath)).toBe(true);
    executeDurableWrite(fileSystem, writePlan, newBytes);
    expect(
      Buffer.from(fileSystem.files.get(writePlan.targetPath) as Uint8Array).equals(
        Buffer.from(newBytes),
      ),
    ).toBe(true);
    expect(fileSystem.files.has(writePlan.journalPath)).toBe(true);
    executeJournalDiscard(fileSystem, writePlan);
    expect(fileSystem.files.has(writePlan.journalPath)).toBe(false);
    expect(
      Buffer.from(fileSystem.files.get(writePlan.targetPath) as Uint8Array).equals(
        Buffer.from(newBytes),
      ),
    ).toBe(true);
  });
});

describe("recovery decision record", () => {
  const value = payload();

  it("discards when no journal exists", () => {
    expect(
      decideRecovery({
        journalBytes: null,
        saved: null,
        target: { status: "missing" },
      }),
    ).toEqual({
      action: "discard",
      reason: "no-journal",
      diagnostics: [],
    });
  });

  it("promotes a valid journal when the target is missing", () => {
    const decision = decideRecovery({
      journalBytes: encodedPayload(),
      saved: null,
      target: { status: "missing" },
    });
    expect(decision.action).toBe("promote");
    expect(decision.reason).toBe("target-missing");
  });

  it("promotes a newer unsaved journal", () => {
    const decision = decideRecovery({
      journalBytes: encodedPayload(),
      saved: { documentId: value.documentId, revision: 0, history: null },
      target: { status: "present", binding: JOURNAL_BINDING },
    });
    expect(decision.action).toBe("promote");
    expect(decision.reason).toBe("newer-unsaved");
    expect(decision.diagnostics).toEqual([]);
  });

  it("discards an already-saved or superseded journal", () => {
    expect(
      decideRecovery({
        journalBytes: encodedPayload(),
        saved: { documentId: value.documentId, revision: 1, history: value.history },
        target: { status: "present", binding: JOURNAL_BINDING },
      }).reason,
    ).toBe("already-saved");
    expect(
      decideRecovery({
        journalBytes: encodedPayload(),
        saved: { documentId: value.documentId, revision: 2, history: value.history },
        target: { status: "present", binding: JOURNAL_BINDING },
      }).reason,
    ).toBe("already-saved");
    expect(
      decideRecovery({
        journalBytes: encodedPayload(),
        saved: { documentId: "another-doc", revision: 0, history: null },
        target: { status: "present", binding: JOURNAL_BINDING },
      }).reason,
    ).toBe("document-mismatch");
  });

  it("compares the History graph at the same molecular revision", () => {
    const savedWithGraph = {
      documentId: value.documentId,
      revision: value.revision,
      history: value.history,
    };
    expect(
      decideRecovery({
        journalBytes: encodedPayload(),
        saved: savedWithGraph,
        target: { status: "present", binding: JOURNAL_BINDING },
      }),
    ).toEqual({ action: "discard", reason: "already-saved", diagnostics: [] });

    const alternate = rootHistory(value.document);
    expect(historyFingerprint(alternate)).not.toBe(historyFingerprint(value.history));
    expect(
      decideRecovery({
        journalBytes: encodedPayload(),
        saved: {
          documentId: value.documentId,
          revision: value.revision,
          historyFingerprint: historyFingerprint(alternate),
        },
        target: { status: "present", binding: JOURNAL_BINDING },
      }),
    ).toMatchObject({ action: "promote", reason: "newer-unsaved" });

    expect(
      decideRecovery({
        journalBytes: encodedPayload(),
        saved: { documentId: value.documentId, revision: value.revision, history: null },
        target: { status: "present", binding: JOURNAL_BINDING },
      }).action,
    ).toBe("promote");
  });

  it("refuses a same-revision journal when the saved History baseline is missing or invalid", () => {
    const missing = decideRecovery({
      journalBytes: encodedPayload(),
      saved: {
        documentId: value.documentId,
        revision: value.revision,
      } as unknown as RecoverySavedState,
      target: { status: "present", binding: JOURNAL_BINDING },
    });
    expect(missing).toMatchObject({ action: "refuse", reason: "target-invalid" });
    expect(
      missing.diagnostics.some((entry) => entry.code === "recovery.saved-history-unavailable"),
    ).toBe(true);

    const invalidGraph = decideRecovery({
      journalBytes: encodedPayload(),
      saved: {
        documentId: value.documentId,
        revision: value.revision,
        history: { ...(value.history ?? {}), schemaVersion: 1 },
      } as unknown as RecoverySavedState,
      target: { status: "present", binding: JOURNAL_BINDING },
    });
    expect(invalidGraph).toMatchObject({ action: "refuse", reason: "target-invalid" });

    const malformedFingerprint = decideRecovery({
      journalBytes: encodedPayload(),
      saved: {
        documentId: value.documentId,
        revision: value.revision,
        historyFingerprint: "not-a-digest",
      },
      target: { status: "present", binding: JOURNAL_BINDING },
    });
    expect(malformedFingerprint).toMatchObject({ action: "refuse", reason: "target-invalid" });
  });

  it("refuses a stale pre-trim journal against the trimmed project bytes", () => {
    const marker = "STALE_PRE_TRIM_JOURNAL_MARKER_2c7b";
    const base = dnaDocument("trim-journal-doc", 0);
    const removedOnlyDocument = {
      ...base,
      revision: 1,
      name: marker,
      features: base.features.map((feature, index) =>
        index === 0 ? { ...feature, name: `${marker}-feature` } : feature,
      ),
    };
    const currentDocument = {
      ...base,
      revision: 2,
      name: "trimmed current",
    };
    const clock = historyClock();
    const root = createRootHistory(base, clock);
    const operation = {
      kind: "set-methylation" as const,
      flags: { dam: true, dcm: false, ecoki: false },
    };
    const withRemovedEvent = appendSnapshotEvent(root, {
      inputDocument: base,
      outputDocument: removedOnlyDocument,
      label: `Removed operation ${marker}`,
      parameters: { marker },
      operation,
      clock,
    });
    const preTrimHistory = appendSnapshotEvent(withRemovedEvent, {
      inputDocument: removedOnlyDocument,
      outputDocument: currentDocument,
      label: "Current edit",
      parameters: {},
      operation,
      clock,
    });
    const created = expectOk(
      createProjectFile(
        {
          projectId: "project-stale-pretrim-journal",
          documents: [
            {
              document: currentDocument,
              history: preTrimHistory,
              savePoint: savePointFor(currentDocument, NOW, preTrimHistory),
            },
          ],
        },
        fixedClock(NOW),
      ),
    );
    const preWrite = expectOk(writeProjectFile(created.value, fixedClock(NOW)));
    const preBytes = preWrite.value;
    const preRead = expectOk(readProjectFile(preBytes));
    expect(JSON.stringify(preRead.value)).toContain(marker);
    const preBinding: FileBinding = {
      canonicalPath: "/tmp/project-stale-pretrim.sdna",
      fileId: "7:42",
      byteLength: preBytes.length,
      sha256: createHash("sha256").update(preBytes).digest("hex"),
    };

    const unsavedDocument = {
      ...currentDocument,
      revision: currentDocument.revision + 1,
      name: "Unsaved pre-trim edit",
    };
    const unsavedHistory = appendSnapshotEvent(preTrimHistory, {
      inputDocument: currentDocument,
      outputDocument: unsavedDocument,
      label: "Unsaved pre-trim edit",
      parameters: {},
      operation,
      clock,
    });
    const encodedJournal = expectOk(
      encodeRecoveryJournal({
        documentId: currentDocument.documentId,
        baseRevision: currentDocument.revision,
        revision: unsavedDocument.revision,
        formatId: "opengene-project",
        createdAt: NOW,
        document: unsavedDocument,
        history: unsavedHistory,
        targetBinding: preBinding,
      }),
    );
    const journalBytes = encodedJournal.value;
    const decodedJournal = expectOk(decodeRecoveryJournal(journalBytes));
    expect(JSON.stringify(decodedJournal.value.payload.history)).toContain(marker);

    const authority = expectOk(
      DocumentAuthority.create([{ document: currentDocument, history: preTrimHistory }]),
    );
    const trimmed = expectOk(authority.value.trimHistoryByDepth(currentDocument.documentId, 0));
    const trimmedHistory = requireNonNull(trimmed.value, "expected trimmed History");
    const upserted = expectOk(
      upsertProjectDocument(
        preRead.value,
        {
          document: currentDocument,
          history: trimmedHistory,
          savePoint: savePointFor(currentDocument, LATER, trimmedHistory),
        },
        "project-stale-pretrim-journal",
        fixedClock(LATER),
      ),
    );
    const postWrite = expectOk(writeProjectFile(upserted.value, fixedClock(LATER)));
    const postBytes = postWrite.value;
    expect(createHash("sha256").update(postBytes).digest("hex")).not.toBe(
      createHash("sha256").update(preBytes).digest("hex"),
    );
    const postRead = expectOk(readProjectFile(postBytes));
    const postRecord = requireNonNull(
      postRead.value.documents[0],
      "expected trimmed project record",
    );
    expect(postRecord.history).toEqual(trimmedHistory);
    expect(JSON.stringify(postRead.value)).not.toContain(marker);

    const postBinding: FileBinding = {
      canonicalPath: preBinding.canonicalPath,
      fileId: "7:43",
      byteLength: postBytes.length,
      sha256: createHash("sha256").update(postBytes).digest("hex"),
    };
    const decision = decideRecovery({
      journalBytes,
      saved: {
        documentId: postRecord.document.documentId,
        revision: postRecord.document.revision,
        history: postRecord.history,
      },
      target: { status: "present", binding: postBinding },
    });
    expect(decision).toMatchObject({ action: "refuse", reason: "target-changed" });
    expect(decision.diagnostics.some((entry) => entry.code === "recovery.target-changed")).toBe(
      true,
    );
  });

  it("discards a journal based on an older saved revision", () => {
    const base = dnaDocument("journal-doc", 0);
    const current = { ...base, revision: 3 };
    const history = twoEventHistory({ ...base, revision: 2 }).history;
    const journal = {
      ...value,
      baseRevision: 0,
      revision: 3,
      document: current,
      history,
    };
    const decision = decideRecovery({
      journalBytes: encodedPayload(journal),
      saved: { documentId: base.documentId, revision: 2, history: null },
      target: { status: "present", binding: JOURNAL_BINDING },
    });
    expect(decision.reason).toBe("superseded");
  });

  it("discards a corrupt journal instead of promoting it", () => {
    const decision = decideRecovery({
      journalBytes: encodedPayload().subarray(0, 12),
      saved: { documentId: value.documentId, revision: 0, history: null },
      target: { status: "present", binding: JOURNAL_BINDING },
    });
    expect(decision.action).toBe("discard");
    expect(decision.reason).toBe("invalid-journal");
    expect(decision.diagnostics.length).toBeGreaterThan(0);
  });

  it("rejects a legacy v1 journal instead of promoting it", () => {
    const { targetBinding: _omitted, ...legacy } = payload();
    const legacyBytes = new TextEncoder().encode(
      JSON.stringify({
        schemaVersion: 1,
        payload: legacy,
        checksum: crc32Hex(canonicalJsonBytes(legacy)),
      }),
    );
    const decision = decideRecovery({
      journalBytes: legacyBytes,
      saved: { documentId: value.documentId, revision: 0, history: null },
      target: {
        status: "present",
        binding: { ...JOURNAL_BINDING, sha256: "b".repeat(64) },
      },
    });
    expect(decision).toMatchObject({ action: "discard", reason: "invalid-journal" });
    expect(decision.diagnostics.some((entry) => entry.path === "$.schemaVersion")).toBe(true);
  });

  it("allows the session to discard a promoted journal", () => {
    const fileSystem = new SimulatedFileSystem();
    const writePlan = plan();
    fileSystem.files.set(writePlan.targetPath, new TextEncoder().encode("saved"));
    executeJournalWrite(fileSystem, writePlan, encodedPayload());
    executeJournalDiscard(fileSystem, writePlan);
    expect(fileSystem.files.has(writePlan.journalPath)).toBe(false);
    expect(fileSystem.files.has(writePlan.targetPath)).toBe(true);
  });
});

describe("file binding and guarded target decisions", () => {
  const binding = JOURNAL_BINDING;

  it("round-trips a journal bound to an exact target identity and fingerprint", () => {
    const value: RecoveryJournalPayload = { ...payload(), targetBinding: binding };
    const encoded = encodeRecoveryJournal(value);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    const decoded = decodeRecoveryJournal(encoded.value);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.payload.targetBinding).toEqual(binding);
  });

  it("promotes only when the target binding still matches and refuses changed, unreadable or invalid targets", () => {
    const value: RecoveryJournalPayload = { ...payload(), targetBinding: binding };
    const encoded = encodeRecoveryJournal(value);
    if (!encoded.ok) throw new Error("encode failed");
    const saved = { documentId: value.documentId, revision: 0, history: null };

    const matched = decideRecovery({
      journalBytes: encoded.value,
      saved,
      target: { status: "present", binding },
    });
    expect(matched).toMatchObject({ action: "promote", reason: "newer-unsaved" });

    const changed = decideRecovery({
      journalBytes: encoded.value,
      saved,
      target: {
        status: "present",
        binding: {
          ...binding,
          fileId: "7:43",
          canonicalPath: "/tmp/replaced.sdna",
          sha256: "b".repeat(64),
        },
      },
    });
    expect(changed).toMatchObject({ action: "refuse", reason: "target-changed" });
    expect(changed.diagnostics.some((entry) => entry.code === "recovery.target-changed")).toBe(
      true,
    );

    const unreadable = decideRecovery({
      journalBytes: encoded.value,
      saved,
      target: { status: "unreadable" },
    });
    expect(unreadable).toMatchObject({ action: "refuse", reason: "target-unreadable" });

    const invalid = decideRecovery({
      journalBytes: encoded.value,
      saved,
      target: { status: "invalid" },
    });
    expect(invalid).toMatchObject({ action: "refuse", reason: "target-invalid" });

    const missing = decideRecovery({
      journalBytes: encoded.value,
      saved,
      target: { status: "missing" },
    });
    expect(missing).toMatchObject({ action: "promote", reason: "target-missing" });
  });

  const oldBytes = new TextEncoder().encode("old saved file");
  const newBytes = new TextEncoder().encode("new complete file");

  it("runs the pre-commit guard after temporary durability and before replacement", () => {
    const fileSystem = new SimulatedFileSystem();
    const writePlan = plan();
    fileSystem.files.set(writePlan.targetPath, oldBytes);
    const order: string[] = [];
    const originalRename = fileSystem.rename.bind(fileSystem);
    fileSystem.rename = (from: string, to: string): void => {
      order.push("rename");
      originalRename(from, to);
    };

    executeDurableWrite(fileSystem, writePlan, newBytes, {
      beforeCommit: () => {
        order.push(`guard:${fileSystem.steps.length}`);
      },
    });

    expect(fileSystem.steps).toEqual([
      `write:${writePlan.temporaryPath}`,
      `fsync-file:${writePlan.temporaryPath}`,
      `fsync-directory:${writePlan.directory}`,
      `rename:${writePlan.temporaryPath}->${writePlan.targetPath}`,
      `fsync-directory:${writePlan.directory}`,
    ]);
    expect(order).toEqual(["guard:3", "rename"]);
    expect(fileSystem.files.has(writePlan.temporaryPath)).toBe(false);
  });

  it("commits a new target through an atomic no-replace link and refuses an existing one", () => {
    const fileSystem = new SimulatedFileSystem();
    const writePlan = plan();
    executeDurableWrite(fileSystem, writePlan, newBytes, { mode: "create" });
    expect(fileSystem.files.get(writePlan.targetPath)).toEqual(newBytes);
    expect(fileSystem.files.has(writePlan.temporaryPath)).toBe(false);
    expect(fileSystem.steps).toContain(`link:${writePlan.temporaryPath}->${writePlan.targetPath}`);

    const collisionPlan = planDurableWrite("/tmp/other.sdna", "writer-2");
    if (!collisionPlan.ok) throw new Error("plan failed");
    fileSystem.files.set(collisionPlan.value.targetPath, oldBytes);
    expect(() => {
      executeDurableWrite(fileSystem, collisionPlan.value, newBytes, { mode: "create" });
    }).toThrow("EEXIST");
    expect(fileSystem.files.get(collisionPlan.value.targetPath)).toEqual(oldBytes);
  });
});
