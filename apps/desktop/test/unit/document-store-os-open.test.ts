import { moleculeDocumentFromDraft } from "@slapgene/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentStore } from "../../src/renderer/src/document-store";
import type {
  DocumentOpenAnyResponse,
  DocumentOpenSuccess,
  SlapGeneBridge,
} from "../../src/shared/ipc";

const TOKEN = "token-os-open";

function openedDocument(name = "OS open plasmid"): DocumentOpenSuccess {
  const document = moleculeDocumentFromDraft({
    documentId: "doc-os-open",
    name,
    molecule: "dna",
    topology: "circular",
    residues: "ACGTACGT",
  });
  return {
    ok: true,
    documentId: TOKEN,
    formatId: "genbank",
    document,
    history: null,
    savedRevision: 0,
    savedHistoryFingerprint: null,
    recovered: false,
    diagnostics: [],
  };
}

function installWindow(
  openOsFile: (payload: { requestId: string }) => Promise<DocumentOpenAnyResponse>,
): void {
  vi.stubGlobal("window", {
    slapgene: { openOsFile } as unknown as SlapGeneBridge,
    setTimeout: (handler: () => void, timeout?: number) => setTimeout(handler, timeout),
    clearTimeout: (id: number) => {
      clearTimeout(id);
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DocumentStore OS-open integration", () => {
  it("keeps the Focused status when an OS request targets an already-open document", async () => {
    const response = openedDocument();
    const openOsFile = vi.fn(async () => response);
    installWindow(openOsFile);
    const store = new DocumentStore();

    expect(await store.openOsFile("os_open_1")).toEqual(response);
    expect(store.getSnapshot().message).toBeNull();

    expect(await store.openOsFile("os_open_2")).toEqual(response);
    expect(openOsFile).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().message).toBe("Focused OS open plasmid");
    expect(store.getSnapshot().busy).toBe(false);
  });
});
