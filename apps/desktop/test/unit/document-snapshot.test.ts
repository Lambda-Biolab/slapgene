import {
  createRootHistory,
  DocumentAuthority,
  moleculeDocumentFromDraft,
  type StableId,
  type Timestamp,
} from "@slapgene/core";
import type { DocumentWorkspace } from "@slapgene/ove-adapter";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { historyFingerprint } from "../../src/shared/history-fingerprint";
import {
  documentIsClean,
  documentSummary,
  historyLoadedWithLimitationsMessage,
  type DocumentRuntime,
} from "../../src/renderer/src/document-snapshot";
import { StatusBar } from "../../src/renderer/src/components/StatusBar";

const NOW = "2026-12-23T00:00:00.000Z" as Timestamp;

function historyClock() {
  let counter = 0;
  return {
    now: () => NOW,
    nextId: (prefix: string): StableId => {
      counter += 1;
      return `${prefix}:${String(counter)}`;
    },
    author: "SlapGene",
  };
}

function projectWorkspace() {
  const document = moleculeDocumentFromDraft({
    documentId: "doc-snapshot",
    name: "Snapshot test",
    molecule: "dna",
    topology: "linear",
    residues: "ACGTACGT",
  });
  const history = createRootHistory(document, historyClock());
  const authority = DocumentAuthority.create([{ document, history }]);
  if (!authority.ok) throw new Error("test authority refused its valid seed");
  const workspace = {
    document: (documentId: string) => {
      const current = authority.value.getDocument(documentId);
      if (current === null) throw new Error("test document is not managed");
      return current;
    },
    history: (documentId: string) => authority.value.getHistory(documentId),
  } as DocumentWorkspace;
  const runtime: DocumentRuntime = {
    token: "session-snapshot",
    formatId: "opengene-project",
    savedRevision: document.revision,
    savedHistoryFingerprint: historyFingerprint(history),
  };
  return { authority: authority.value, document, history, workspace, runtime };
}

function summaryOf(workspace: DocumentWorkspace, runtime: DocumentRuntime, documentId: string) {
  const history = workspace.history(documentId);
  const entry = {
    documentId,
    canUndo: false,
    canRedo: false,
    historyEvents: history?.events.length ?? null,
  };
  return documentSummary(workspace, entry, new Map([[entry.documentId, runtime]]));
}

describe("document summary History dirty state", () => {
  it("only treats a same-revision History fingerprint change as dirty for project saves", () => {
    expect(documentIsClean("save", 4, 4, "saved", "changed", true)).toBe(false);
    expect(documentIsClean("save", 4, 4, "saved", "saved", true)).toBe(true);
    expect(documentIsClean("save", 4, 4, null, "changed", false)).toBe(true);
  });

  it("marks a same-revision project dirty when History is erased and clean when management undo restores it", () => {
    const { authority, document, history, workspace, runtime } = projectWorkspace();
    expect(summaryOf(workspace, runtime, document.documentId)).toMatchObject({
      revision: document.revision,
      dirty: false,
    });

    const erased = authority.eraseHistory(document.documentId);
    expect(erased.ok).toBe(true);
    expect(workspace.document(document.documentId).revision).toBe(document.revision);
    expect(workspace.history(document.documentId)).toBeNull();
    expect(summaryOf(workspace, runtime, document.documentId)).toMatchObject({
      revision: document.revision,
      historyEvents: null,
      dirty: true,
    });

    const restored = authority.undoHistoryManagement(document.documentId);
    expect(restored.ok).toBe(true);
    expect(workspace.history(document.documentId)).toEqual(history);
    expect(summaryOf(workspace, runtime, document.documentId).dirty).toBe(false);
  });

  it("does not treat session-only History as a flat-file persistence change", () => {
    const { authority, document, workspace, runtime } = projectWorkspace();
    const flatRuntime: DocumentRuntime = {
      ...runtime,
      formatId: "genbank",
      savedHistoryFingerprint: null,
    };
    const erased = authority.eraseHistory(document.documentId);
    expect(erased.ok).toBe(true);
    expect(summaryOf(workspace, flatRuntime, document.documentId).dirty).toBe(false);
  });
});

describe("History limitation classification", () => {
  const REVISION_DERIVED = {
    code: "codec.history.native-revision-derived",
    path: "$.history.tree",
    message:
      "Native history records no document revision; ancestor state revisions were derived from tree depth",
    severity: "warning" as const,
  };
  const UNAVAILABLE_SNAPSHOT = {
    code: "codec.history.native-snapshot-unavailable",
    path: "$.history.tree.nodes[1]",
    message:
      "No 0x0B snapshot packet was retained for history node 1; state recorded as unavailable",
    severity: "warning" as const,
  };
  const SNAPSHOT_NOTICE_PREFIX =
    "History loaded with limitations: Some history snapshots are unavailable or mismatched;";

  function renderStatus(message: string): { readonly text: string; readonly title: string } {
    const markup = renderToStaticMarkup(
      createElement(StatusBar, {
        info: { status: "loading" },
        document: null,
        message,
        busy: false,
      }),
    );
    const note = /<span[^>]*data-testid="status-message"[^>]*>([^<]*)<\/span>/.exec(markup);
    if (note === null || note[1] === undefined) {
      throw new Error("status-message was not rendered");
    }
    const title = /title="([^"]*)"/.exec(note[0])?.[1] ?? "";
    return { text: note[1], title };
  }

  it("reports a parser warning decoded from a native snapshot as a History limitation", () => {
    expect(
      historyLoadedWithLimitationsMessage([
        {
          code: "codec.dna.feature-attribute-unknown",
          path: "$.history.tree.nodes[0].snapshot.features.Feature[0]",
          message: "Unknown Feature attributes retained: custom",
          severity: "warning",
        },
      ]),
    ).toBe("History loaded with limitations: Unknown Feature attributes retained: custom");
  });

  it("keeps the single-warning contract for an unavailable snapshot", () => {
    expect(historyLoadedWithLimitationsMessage([UNAVAILABLE_SNAPSHOT])).toBe(
      `History loaded with limitations: ${UNAVAILABLE_SNAPSHOT.message}`,
    );
  });

  it("does not report an ordinary document parser warning as a History limitation", () => {
    expect(
      historyLoadedWithLimitationsMessage([
        {
          code: "codec.dna.feature-attribute-unknown",
          path: "$.features.Feature[0]",
          message: "Unknown Feature attributes retained: custom",
          severity: "warning",
        },
      ]),
    ).toBeNull();
    expect(
      historyLoadedWithLimitationsMessage([
        {
          code: "codec.dna.feature-attribute-unknown",
          path: "$.history.tree.nodes[0].snapshot.features.Feature[0]",
          message: "Snapshot parser error",
          severity: "error",
        },
      ]),
    ).toBeNull();
  });

  it.each([
    ["revision-derived first", [REVISION_DERIVED, UNAVAILABLE_SNAPSHOT]],
    ["unavailable-snapshot first", [UNAVAILABLE_SNAPSHOT, REVISION_DERIVED]],
  ])("renders the snapshot notice in the visible status prefix with %s", (_label, diagnostics) => {
    const message = historyLoadedWithLimitationsMessage(diagnostics);
    expect(message).not.toBeNull();
    if (message === null) return;

    const rendered = renderStatus(message);
    expect(rendered.text.startsWith(SNAPSHOT_NOTICE_PREFIX)).toBe(true);
    expect(rendered.text).toContain(REVISION_DERIVED.message);
    expect(rendered.text).toContain(UNAVAILABLE_SNAPSHOT.message);
    expect(rendered.title).toBe(message);
    expect(message.startsWith(SNAPSHOT_NOTICE_PREFIX)).toBe(true);
    expect(message).toContain(REVISION_DERIVED.message);
    expect(message).toContain(UNAVAILABLE_SNAPSHOT.message);
    expect(message).not.toContain("more)");
  });

  it("prioritizes the snapshot notice ahead of a snapshot-mismatch detail", () => {
    const mismatch = {
      code: "codec.history.native-snapshot-mismatch",
      path: "$.history.tree.nodes[0].circular",
      message:
        "History tree topology differs from the node snapshot flags; the snapshot flags are used",
      severity: "warning" as const,
    };
    const message = historyLoadedWithLimitationsMessage([REVISION_DERIVED, mismatch]);
    expect(message).not.toBeNull();
    if (message === null) return;

    const rendered = renderStatus(message);
    expect(rendered.text.startsWith(SNAPSHOT_NOTICE_PREFIX)).toBe(true);
    expect(rendered.text).toContain(mismatch.message);
    expect(rendered.title).toBe(message);
    expect(message.startsWith(SNAPSHOT_NOTICE_PREFIX)).toBe(true);
    expect(message).toContain(mismatch.message);
    expect(message).toContain(REVISION_DERIVED.message);
  });

  it("keeps a snapshot parser warning from obscuring an unavailable-snapshot limitation", () => {
    const message = historyLoadedWithLimitationsMessage([
      {
        code: "codec.dna.feature-attribute-unknown",
        path: "$.history.tree.nodes[0].snapshot.features.Feature[0]",
        message: "Unknown Feature attributes retained: custom",
        severity: "warning",
      },
      UNAVAILABLE_SNAPSHOT,
      {
        code: "codec.dna.feature-attribute-unknown",
        path: "$.features.Feature[0]",
        message: "Ordinary document warning",
        severity: "warning",
      },
    ]);
    expect(message).not.toBeNull();
    if (message === null) return;

    const rendered = renderStatus(message);
    expect(rendered.text.startsWith(SNAPSHOT_NOTICE_PREFIX)).toBe(true);
    expect(rendered.text).toContain(UNAVAILABLE_SNAPSHOT.message);
    expect(rendered.title).toBe(message);
    expect(message.startsWith(SNAPSHOT_NOTICE_PREFIX)).toBe(true);
    expect(message).toContain("Unknown Feature attributes retained: custom");
    expect(message).toContain(UNAVAILABLE_SNAPSHOT.message);
    expect(message).not.toContain("Ordinary document warning");
  });
});

describe("Status bar full-details disclosure", () => {
  const STYLES_CSS = readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/renderer/src/styles.css"),
    "utf8",
  );

  function renderMarkup(message: string): string {
    return renderToStaticMarkup(
      createElement(StatusBar, {
        info: { status: "loading" },
        document: null,
        message,
        busy: false,
      }),
    );
  }

  it("renders a visible, keyboard-focusable disclosure around the clipped status message", () => {
    const message =
      "History loaded with limitations: Some history snapshots are unavailable or mismatched; Native history records no document revision; ancestor state revisions were derived from tree depth";
    const markup = renderMarkup(message);

    const toggle = /<button[^>]*data-testid="status-details-toggle"[^>]*>/u.exec(markup)?.[0];
    expect(toggle, "the status bar exposes a details disclosure button").toBeDefined();
    expect(toggle).toContain('type="button"');
    expect(toggle).toContain('aria-expanded="false"');

    // The existing note remains the single live status region and keeps both
    // its full text and its title tooltip.
    const note = /<span[^>]*data-testid="status-message"[^>]*>([^<]*)<\/span>/u.exec(markup);
    expect(note?.[1]).toBe(message);
    expect(note?.[0]).toContain(`title="${message}"`);
    expect(markup.match(/role="status"/gu) ?? []).toHaveLength(1);

    // Closed by default, so no stale panel or duplicated message is present.
    expect(markup).not.toContain('data-testid="status-details"');
    expect(markup).not.toContain('data-testid="status-details-text"');
  });

  it("keeps the disclosure token-only and overlays a scrollable, wrapping details panel", () => {
    expect(STYLES_CSS).toMatch(/\.status-bar\s*\{[\s\S]*?position:\s*relative;/u);
    expect(STYLES_CSS).toMatch(
      /\.status-bar\[data-details-open="true"\]\s*\{[^}]*overflow:\s*visible;/u,
    );
    expect(STYLES_CSS).toMatch(
      /\.status-bar__note-button\s*\{[^}]*min-height:\s*var\(--og-space-9\);[^}]*border:\s*1px solid var\(--og-color-status-border\);/u,
    );
    expect(STYLES_CSS).toMatch(
      /\.status-bar__details\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*calc\(100% \+ var\(--og-space-2\)\);[^}]*max-height:[^;]+;[^}]*overflow-y:\s*auto;/u,
    );
    expect(STYLES_CSS).toMatch(
      /\.status-bar__details-body\s*\{[^}]*white-space:\s*pre-wrap;[^}]*overflow-wrap:\s*anywhere;/u,
    );
    expect(STYLES_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/u);
    // The compact two-row bar must keep its baseline line height: a 24 px tall
    // toggle grows the bar and shrinks the rail beneath it.
    expect(STYLES_CSS).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.status-bar__note-button\s*\{[^}]*min-height:\s*var\(--og-space-7\);[^}]*height:\s*var\(--og-space-7\);/u,
    );
  });
});
