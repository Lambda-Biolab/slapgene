import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";

import { PhysicalCloningDialog } from "../../src/renderer/src/components/physical-cloning/PhysicalCloningDialog";
import {
  EMPTY_END_DRAFT,
  endsToDraft,
  PhysicalCloningSourcePanel,
} from "../../src/renderer/src/components/physical-cloning/physical-cloning-source-panel";
import { WizardFooter } from "../../src/renderer/src/components/wizard/WizardFooter";
import { declareSourceEnds, modeEndPreset } from "../../src/renderer/src/prepared-end-declaration";

const noop = (): void => undefined;

function dna(
  id: string,
  name: string,
  residues: string,
  topology: "linear" | "circular" = "linear",
  revision = 0,
): MoleculeDocument {
  const draft = moleculeDocumentFromDraft({
    documentId: id,
    name,
    molecule: "dna",
    topology,
    residues,
  });
  return revision === 0 ? draft : { ...draft, revision };
}

function renderDialog(mode: "ta" | "gc" | "topo-ta" | "topo-blunt" | "topo-directional"): string {
  return renderToStaticMarkup(
    createElement(PhysicalCloningDialog, {
      mode,
      documents: [],
      activeDocument: null,
      busy: false,
      recent: [],
      onOpenRecent: async () => null,
      onSelectFile: async () => null,
      onDropSource: async () => null,
      onCreate: async () => null,
      onClose: noop,
    }),
  );
}

function sourcePanel(document: MoleculeDocument | null, declared = false): string {
  const mode = "ta" as const;
  const role = "vector" as const;
  const declaration =
    document !== null && declared
      ? (() => {
          const outcome = declareSourceEnds({
            role,
            document,
            ...modeEndPreset(mode, role),
          });
          if (!outcome.ok) throw new Error(outcome.message);
          return outcome.declaration;
        })()
      : null;
  return renderToStaticMarkup(
    createElement(PhysicalCloningSourcePanel, {
      role,
      documents: document === null ? [] : [document],
      documentId: document?.documentId ?? "",
      document,
      declaration,
      draft: declaration === null ? EMPTY_END_DRAFT : endsToDraft(declaration),
      preset: modeEndPreset(mode, role),
      busy: false,
      recent: [],
      sourceListOpen: false,
      sourceNotice: null,
      onPickDocument: noop,
      onDraftChange: noop,
      onDeclareEnds: noop,
      onApplyPreset: noop,
      onToggleSourceList: noop,
      onBrowse: noop,
      onChooseRecent: noop,
      onDropFile: noop,
      onDropRefusal: noop,
    }),
  );
}

describe("PhysicalCloningDialog shared shell", () => {
  it("renders the shared three-step shell, quadrants, Clone footer and pending readiness", () => {
    const markup = renderDialog("ta");
    expect(markup).toContain("TA Cloning");
    expect(markup).toContain('data-testid="physical-cloning-dialog"');
    expect(markup).toContain('role="tablist"');
    for (const step of ["vector", "fragment", "product"]) {
      expect(markup).toContain(`data-testid="physical-cloning-tab-${step}"`);
    }
    expect((markup.match(/data-quadrant=/gu) ?? []).length).toBe(4);
    expect(markup).toContain("How this step works");
    expect(markup).toContain('data-testid="physical-cloning-limits"');
    expect(markup).toContain('data-testid="physical-cloning-readiness"');
    expect(markup).toContain('data-state="pending"');
    expect(markup).toContain("physical-cloning.vector.source-missing");
    expect(markup).toContain('data-testid="physical-cloning-product-create"');
    expect(markup).toContain(">Clone</button>");
    expect(markup).not.toContain(">Assemble</button>");
    expect(markup).toContain('data-testid="physical-cloning-cancel"');
  });

  it("renders each mode title from the one mode union", () => {
    expect(renderDialog("gc")).toContain("GC Cloning");
    expect(renderDialog("topo-ta")).toContain("TOPO TA Cloning");
    expect(renderDialog("topo-blunt")).toContain("TOPO Blunt Cloning");
    expect(renderDialog("topo-directional")).toContain("Directional TOPO Cloning");
  });

  it("keeps the shared footer default Assemble while Clone is opt-in", () => {
    const defaultMarkup = renderToStaticMarkup(
      createElement(WizardFooter, {
        productName: "Product",
        onProductNameChange: noop,
        blocked: null,
        createDisabled: false,
        onCreate: noop,
      }),
    );
    expect(defaultMarkup).toContain(">Assemble</button>");
    const cloneMarkup = renderToStaticMarkup(
      createElement(WizardFooter, {
        productName: "Product",
        onProductNameChange: noop,
        blocked: null,
        createDisabled: false,
        onCreate: noop,
        createLabel: "Clone",
      }),
    );
    expect(cloneMarkup).toContain(">Clone</button>");
  });
});

describe("PhysicalCloningSourcePanel explicit declaration", () => {
  it("renders explicit end pickers and the preset without reading terminal letters", () => {
    const document = dna("vec-1", "pVector", "AACCGGTTAGCG");
    const markup = sourcePanel(document);
    expect(markup).toContain('data-testid="physical-cloning-vector-source"');
    expect(markup).toContain('data-testid="assembly-source-browse-physical-cloning-vector"');
    expect(markup).toContain('data-testid="physical-cloning-vector-left-end-kind"');
    expect(markup).toContain('data-testid="physical-cloning-vector-left-end-sequence"');
    expect(markup).toContain('data-testid="physical-cloning-vector-right-end-kind"');
    expect(markup).toContain('data-testid="physical-cloning-vector-declare"');
    expect(markup).toContain('data-testid="physical-cloning-vector-preset"');
    expect(markup).toContain("TA vector ends (3&#x27; T both ends)");
    expect(markup).toContain("Ends not declared yet");
    expect(markup).not.toContain("physical-cloning-vector-source-refusal");
  });

  it("shows the declared ends bound to the source revision", () => {
    const document = dna("vec-2", "pVector", "AACCGGTTAGCG");
    const markup = sourcePanel(document, true);
    expect(markup).toContain("Declared ends: 3&#x27; T → 3&#x27; T (revision 0)");
    expect(markup).toContain('data-testid="physical-cloning-vector-declare"');
  });

  it("shows an actionable circular-source refusal and offers no end declaration", () => {
    const circular = dna("vec-circ", "pCircular", "AACCGGTTAGCG", "circular");
    const markup = sourcePanel(circular);
    expect(markup).toContain('data-testid="physical-cloning-vector-source-refusal"');
    expect(markup).toContain("physical-cloning.source.circular");
    expect(markup).toContain("Digest into Fragments");
    expect(markup).toContain("Set Topology to linear");
    expect(markup).not.toContain('data-testid="physical-cloning-vector-declare"');
    expect(markup).not.toContain('data-testid="physical-cloning-vector-left-end-kind"');
  });

  it("shows a stale declaration for a changed source revision", () => {
    const original = dna("vec-3", "pVector", "AACCGGTTAGCG", "linear", 0);
    const revised = dna("vec-3", "pVector", "AACCGGTTAGCG", "linear", 1);
    const outcome = declareSourceEnds({
      role: "vector",
      document: original,
      ...modeEndPreset("ta", "vector"),
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const markup = renderToStaticMarkup(
      createElement(PhysicalCloningSourcePanel, {
        role: "vector",
        documents: [revised],
        documentId: "vec-3",
        document: revised,
        declaration: outcome.declaration,
        draft: endsToDraft(outcome.declaration),
        preset: modeEndPreset("ta", "vector"),
        busy: false,
        recent: [],
        sourceListOpen: false,
        sourceNotice: null,
        onPickDocument: noop,
        onDraftChange: noop,
        onDeclareEnds: noop,
        onApplyPreset: noop,
        onToggleSourceList: noop,
        onBrowse: noop,
        onChooseRecent: noop,
        onDropFile: noop,
        onDropRefusal: noop,
      }),
    );
    expect(markup).toContain('data-testid="physical-cloning-vector-stale"');
    expect(markup).toContain("physical-cloning.declaration.stale-revision");
    expect(markup).toContain("revision 1");
  });
});
