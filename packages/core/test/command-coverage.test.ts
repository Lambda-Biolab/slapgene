import { describe, expect, it } from "vitest";

import {
  commandAgainstDocumentIssues,
  parseDocumentCommand,
  parseDocumentCommandJson,
  validateDocumentCommand,
  type DocumentCommand,
  type MoleculeDocument,
} from "../src/index.js";
import {
  array,
  at,
  cloneJson,
  expectIssue,
  expectValid,
  fixtureRecord,
  record,
} from "./helpers.js";
import { feature, fixtureDocument, makeDocument, translation } from "./runtime/helpers.js";

function commandWithOperation(operation: unknown): Record<string, unknown> {
  const command = cloneJson(fixtureRecord("command-compound.json"));
  command["operation"] = operation;
  return command;
}

interface DocumentIdentity {
  readonly documentId: string;
  readonly revision: number;
}

function commandForDocument(
  operation: unknown,
  document: DocumentIdentity,
): Record<string, unknown> {
  const command = commandWithOperation(operation);
  command["documentId"] = document.documentId;
  command["baseRevision"] = document.revision;
  return command;
}

function parsedAgainstDocument(operation: unknown, document: MoleculeDocument): DocumentCommand {
  return expectValid(parseDocumentCommand(commandForDocument(operation, document)));
}

function range(start: number, end: number): Record<string, unknown> {
  return { kind: "range", start, end };
}

function caret(position: number): Record<string, unknown> {
  return { kind: "caret", start: position, end: position };
}

describe("command: operation-specific local validation", () => {
  it("validates a targeted reverse complement as a non-empty range", () => {
    expect(
      validateDocumentCommand(
        commandWithOperation({
          kind: "reverse-complement",
          target: { kind: "range", span: range(0, 4) },
        }),
      ),
    ).toEqual([]);

    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "reverse-complement",
          target: { kind: "range", span: caret(2) },
        }),
      ),
      "command.reverse-complement-requires-range",
    );
  });

  it("validates translation shape, residues and frame/strand agreement", () => {
    expect(
      validateDocumentCommand(
        commandWithOperation({
          kind: "add-translation",
          translation: translation("t1", 0, 6),
        }),
      ),
    ).toEqual([]);

    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "update-translation",
          translationId: "t-other",
          translation: translation("t1", 0, 6),
        }),
      ),
      "command.update-translation-id-mismatch",
    );

    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "add-translation",
          translation: translation("t1", 0, 6, { source: caret(2) }),
        }),
      ),
      "command.translation-source-not-range",
    );
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "add-translation",
          translation: translation("t1", 0, 6, {
            frame: -1,
            sourceStrand: "forward",
          }),
        }),
      ),
      "command.translation-strand-frame-mismatch",
    );
    expect(
      validateDocumentCommand(
        commandWithOperation({
          kind: "add-translation",
          translation: translation("t1", 0, 6, {
            frame: -2,
            sourceStrand: "reverse",
          }),
        }),
      ),
    ).toEqual([]);
  });

  it("rejects a feature segment with no residues", () => {
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "add-feature",
          feature: feature("empty", 3, 3, {
            location: { kind: "single", segments: [{ start: 3, end: 3 }] },
          }),
        }),
      ),
      "feature.segment-empty",
    );
  });

  it("parses a command from JSON text and reports malformed text", () => {
    const text = JSON.stringify(fixtureRecord("command-compound.json"));
    const parsed = expectValid(parseDocumentCommandJson(text));
    expect(parsed.operation.kind).toBe("compound");
    expect(parseDocumentCommandJson("{").ok).toBe(false);
  });
});

describe("command: replacement biology against a document", () => {
  const linear = fixtureDocument("annotated-linear.document.json");

  it("accepts a replace inside the molecule, including an empty replacement", () => {
    expect(
      commandAgainstDocumentIssues(
        parsedAgainstDocument({ kind: "replace", span: range(0, 10), residues: "TT" }, linear),
        linear,
      ),
    ).toEqual([]);
    expect(
      commandAgainstDocumentIssues(
        parsedAgainstDocument({ kind: "replace", span: range(0, 10), residues: "" }, linear),
        linear,
      ),
    ).toEqual([]);
  });

  it("rejects replacement residues outside the DNA alphabet", () => {
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument({ kind: "replace", span: range(0, 10), residues: "X" }, linear),
        linear,
      ),
      "command.invalid-residues",
    );
  });

  it("checks a targeted reverse-complement span against the molecule length", () => {
    expect(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          {
            kind: "reverse-complement",
            target: { kind: "range", span: range(0, 10) },
          },
          linear,
        ),
        linear,
      ),
    ).toEqual([]);
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          {
            kind: "reverse-complement",
            target: { kind: "range", span: range(0, 500) },
          },
          linear,
        ),
        linear,
      ),
      "span.range-out-of-bounds",
    );
  });
});

describe("command: annotation identity against a document", () => {
  const circular = fixtureDocument("annotated-circular.document.json");
  const linear = fixtureDocument("annotated-linear.document.json");
  const circularRecord = fixtureRecord("annotated-circular.document.json");
  const existingPrimer = cloneJson(at(array(circularRecord["primers"]), 0));

  it("rejects a duplicate primer and a missing primer target", () => {
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument({ kind: "add-primer", primer: existingPrimer }, circular),
        circular,
      ),
      "command.primer-id-exists",
    );
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          {
            kind: "update-primer",
            primerId: "primer-missing",
            primer: { ...record(existingPrimer), id: "primer-missing" },
          },
          circular,
        ),
        circular,
      ),
      "command.primer-not-found",
    );
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument({ kind: "remove-primer", primerId: "primer-missing" }, circular),
        circular,
      ),
      "command.primer-not-found",
    );
  });

  it("accepts updates and removals of an existing primer", () => {
    expect(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          { kind: "update-primer", primerId: "primer-fwd", primer: existingPrimer },
          circular,
        ),
        circular,
      ),
    ).toEqual([]);
    expect(
      commandAgainstDocumentIssues(
        parsedAgainstDocument({ kind: "remove-primer", primerId: "primer-fwd" }, circular),
        circular,
      ),
    ).toEqual([]);
  });

  it("rejects duplicate, missing and malformed translation targets", () => {
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          { kind: "add-translation", translation: translation("trans-cds-test", 0, 6) },
          linear,
        ),
        linear,
      ),
      "command.translation-id-exists",
    );
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          {
            kind: "update-translation",
            translationId: "trans-missing",
            translation: translation("trans-missing", 0, 6),
          },
          linear,
        ),
        linear,
      ),
      "command.translation-not-found",
    );
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          { kind: "remove-translation", translationId: "trans-missing" },
          linear,
        ),
        linear,
      ),
      "command.translation-not-found",
    );
  });

  it("accepts a fresh translation and existing update/removal", () => {
    expect(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          { kind: "add-translation", translation: translation("trans-new", 0, 6) },
          linear,
        ),
        linear,
      ),
    ).toEqual([]);
    expect(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          {
            kind: "update-translation",
            translationId: "trans-cds-test",
            translation: translation("trans-cds-test", 0, 6, { notes: "edited" }),
          },
          linear,
        ),
        linear,
      ),
    ).toEqual([]);
    expect(
      commandAgainstDocumentIssues(
        parsedAgainstDocument(
          { kind: "remove-translation", translationId: "trans-cds-test" },
          linear,
        ),
        linear,
      ),
    ).toEqual([]);
  });
});

describe("command: topology biology against a document", () => {
  it("accepts a circular change with a legal origin", () => {
    const linear = fixtureDocument("annotated-linear.document.json");
    expect(
      commandAgainstDocumentIssues(
        parsedAgainstDocument({ kind: "set-topology", topology: "circular", origin: 0 }, linear),
        linear,
      ),
    ).toEqual([]);
  });

  it("rejects an empty molecule becoming circular and an origin at the end", () => {
    const empty = makeDocument({ residues: "" });
    const emptyIssues = commandAgainstDocumentIssues(
      parsedAgainstDocument({ kind: "set-topology", topology: "circular", origin: 0 }, empty),
      empty,
    );
    expectIssue(emptyIssues, "command.empty-circular");
    expectIssue(emptyIssues, "command.origin-out-of-bounds");

    const linear = fixtureDocument("annotated-linear.document.json");
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument({ kind: "set-topology", topology: "circular", origin: 240 }, linear),
        linear,
      ),
      "command.origin-out-of-bounds",
    );
  });

  it("refuses to make a protein circular", () => {
    const protein = makeDocument({
      molecule: "protein",
      strandedness: "single",
      residues: "MKT",
    });
    expectIssue(
      commandAgainstDocumentIssues(
        parsedAgainstDocument({ kind: "set-topology", topology: "circular", origin: 0 }, protein),
        protein,
      ),
      "command.protein-circular",
    );
  });
});
