import { describe, expect, it } from "vitest";

import {
  commandAgainstDocumentIssues,
  EMPTY_DOCUMENT_PROPERTIES,
  mutationOperationIssues,
  parseDocumentCommand,
  parseMoleculeDocument,
  validateDocumentCommand,
  type DocumentCommand,
  type MutationOperation,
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
import { fixtureDocument } from "./runtime/helpers.js";

function commandWithOperation(operation: unknown): Record<string, unknown> {
  const command = cloneJson(fixtureRecord("command-compound.json"));
  command["operation"] = operation;
  return command;
}

function commandForDocument(
  operation: unknown,
  document: { readonly documentId: string; readonly revision: number },
): Record<string, unknown> {
  const command = commandWithOperation(operation);
  command["documentId"] = document.documentId;
  command["baseRevision"] = document.revision;
  return command;
}

function parsedCommand(): DocumentCommand {
  return expectValid(parseDocumentCommand(fixtureRecord("command-compound.json")));
}

describe("DocumentCommand", () => {
  it("parses an atomic compound sequence and annotation command", () => {
    const command = parsedCommand();
    expect(command.scope).toBe("mutation");
    expect(command.baseRevision).toBe(5);
    expect(command.operation.kind).toBe("compound");
    if (command.operation.kind === "compound") {
      expect(command.operation.edits.map((edit) => edit.kind)).toEqual(["add-feature", "insert"]);
    }
  });

  it("validates the compound command against its document", () => {
    const command = parsedCommand();
    const document = expectValid(
      parseMoleculeDocument(fixtureRecord("annotated-linear.document.json")),
    );

    expect(commandAgainstDocumentIssues(command, document)).toEqual([]);
  });

  it("round-trips through JSON", () => {
    const command = parsedCommand();
    const text = JSON.stringify(command);
    const reparsed = expectValid(parseDocumentCommand(JSON.parse(text) as unknown));
    expect(reparsed).toEqual(command);
    expect(JSON.stringify(reparsed)).toBe(text);
  });

  it("rejects a scope that does not match the operation", () => {
    const fixture = cloneJson(fixtureRecord("command-compound.json"));
    fixture["scope"] = "selection";
    expectIssue(validateDocumentCommand(fixture), "command.scope-mismatch");

    const selectionAsMutation = commandWithOperation({
      kind: "set-caret",
      position: 4,
    });
    selectionAsMutation["scope"] = "mutation";
    expectIssue(validateDocumentCommand(selectionAsMutation), "command.scope-mismatch");
  });

  it("requires a caret anchor for insertion and a range for delete and replace", () => {
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "insert",
          at: { kind: "range", start: 10, end: 11 },
          residues: "A",
        }),
      ),
      "command.insert-requires-caret",
    );
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "delete",
          span: { kind: "caret", start: 10, end: 10 },
        }),
      ),
      "command.edit-requires-range",
    );
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "replace",
          span: { kind: "caret", start: 10, end: 10 },
          residues: "AA",
        }),
      ),
      "command.edit-requires-range",
    );
  });

  it("rejects nested compound commands", () => {
    const nested = commandWithOperation({
      kind: "compound",
      edits: [
        {
          kind: "compound",
          edits: [{ kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "A" }],
        },
      ],
    });
    expectIssue(validateDocumentCommand(nested), "command.nested-compound");
  });

  it("keeps updated feature and primer IDs consistent with their target IDs", () => {
    const linear = cloneJson(fixtureRecord("annotated-linear.document.json"));
    const feature = cloneJson(at(array(linear["features"]), 0));
    record(feature)["id"] = "feat-other";
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "update-feature",
          featureId: "feat-cds-test",
          feature,
        }),
      ),
      "command.update-feature-id-mismatch",
    );

    const circular = cloneJson(fixtureRecord("annotated-circular.document.json"));
    const primer = cloneJson(at(array(circular["primers"]), 0));
    record(primer)["id"] = "primer-other";
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "update-primer",
          primerId: "primer-fwd",
          primer,
        }),
      ),
      "command.update-primer-id-mismatch",
    );
  });

  it("makes circular origin and topology changes explicit", () => {
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "set-topology",
          topology: "linear",
          origin: 0,
        }),
      ),
      "command.linear-origin",
    );
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "set-topology",
          topology: "circular",
          origin: null,
        }),
      ),
      "command.circular-origin-required",
    );
  });

  it("rejects stale revisions, wrong documents and out-of-bounds edits against a document", () => {
    const document = expectValid(
      parseMoleculeDocument(fixtureRecord("annotated-linear.document.json")),
    );
    const nextRevision = cloneJson(fixtureRecord("annotated-linear.document.json"));
    nextRevision["revision"] = 6;
    const nextDocument = expectValid(parseMoleculeDocument(nextRevision));

    expectIssue(
      commandAgainstDocumentIssues(parsedCommand(), nextDocument),
      "command.base-revision-mismatch",
    );

    const otherDocument = cloneJson(fixtureRecord("annotated-linear.document.json"));
    otherDocument["documentId"] = "doc-other";
    const parsedOther = expectValid(parseMoleculeDocument(otherDocument));
    expectIssue(
      commandAgainstDocumentIssues(parsedCommand(), parsedOther),
      "command.document-id-mismatch",
    );

    const beyondEnd = expectValid(
      parseDocumentCommand(
        commandWithOperation({
          kind: "insert",
          at: { kind: "caret", start: 241, end: 241 },
          residues: "A",
        }),
      ),
    );
    expectIssue(commandAgainstDocumentIssues(beyondEnd, document), "span.caret-out-of-bounds");
  });

  it("rejects residues outside the target molecule alphabet", () => {
    const document = expectValid(
      parseMoleculeDocument(fixtureRecord("annotated-linear.document.json")),
    );
    const invalidInsert = expectValid(
      parseDocumentCommand(
        commandWithOperation({
          kind: "insert",
          at: { kind: "caret", start: 240, end: 240 },
          residues: "X",
        }),
      ),
    );
    expectIssue(commandAgainstDocumentIssues(invalidInsert, document), "command.invalid-residues");

    const protein = expectValid(
      parseMoleculeDocument({
        schemaVersion: 1,
        documentId: "doc-protein",
        revision: 0,
        name: "protein",
        molecule: "protein",
        topology: "linear",
        strandedness: "single",
        residues: "MKT",
        features: [],
        primers: [],
        translations: [],
        editMarkers: [],
        methylation: { dam: false, dcm: false, ecoki: false },
        metadata: {},
        provenance: [],
      }),
    );
    const reverseComplement = expectValid(
      parseDocumentCommand(
        commandWithOperation({ kind: "reverse-complement", target: { kind: "whole" } }),
      ),
    );
    expectIssue(
      commandAgainstDocumentIssues(reverseComplement, protein),
      "command.reverse-complement-protein",
    );
  });

  it("detects missing and duplicate annotation identities", () => {
    const document = expectValid(
      parseMoleculeDocument(fixtureRecord("annotated-linear.document.json")),
    );
    const missing = expectValid(
      parseDocumentCommand(
        commandWithOperation({ kind: "remove-feature", featureId: "feat-missing" }),
      ),
    );
    expectIssue(commandAgainstDocumentIssues(missing, document), "command.feature-not-found");

    const duplicateFeature = cloneJson(
      at(array(fixtureRecord("annotated-linear.document.json")["features"]), 0),
    );
    const duplicate = expectValid(
      parseDocumentCommand(
        commandWithOperation({ kind: "add-feature", feature: duplicateFeature }),
      ),
    );
    expectIssue(commandAgainstDocumentIssues(duplicate, document), "command.feature-id-exists");
  });

  it("validates selection and query scopes without touching the revision contract", () => {
    const document = expectValid(
      parseMoleculeDocument(fixtureRecord("annotated-linear.document.json")),
    );
    const selection = cloneJson(fixtureRecord("command-compound.json"));
    selection["scope"] = "selection";
    selection["operation"] = {
      kind: "set-selection",
      spans: [
        { kind: "range", start: 0, end: 10 },
        { kind: "range", start: 20, end: 30 },
      ],
    };
    const parsedSelection = expectValid(parseDocumentCommand(selection));
    expect(commandAgainstDocumentIssues(parsedSelection, document)).toEqual([]);

    const caretCommand = commandWithOperation({ kind: "set-caret", position: 240 });
    caretCommand["scope"] = "selection";
    const caret = expectValid(parseDocumentCommand(caretCommand));
    expect(commandAgainstDocumentIssues(caret, document)).toEqual([]);

    const beyondCaretCommand = commandWithOperation({ kind: "set-caret", position: 241 });
    beyondCaretCommand["scope"] = "selection";
    const beyondCaret = expectValid(parseDocumentCommand(beyondCaretCommand));
    expectIssue(commandAgainstDocumentIssues(beyondCaret, document), "command.caret-out-of-bounds");

    const missingFeatureCommand = commandWithOperation({
      kind: "get-feature",
      featureId: "feat-missing",
    });
    missingFeatureCommand["scope"] = "query";
    const missingFeature = expectValid(parseDocumentCommand(missingFeatureCommand));
    expectIssue(
      commandAgainstDocumentIssues(missingFeature, document),
      "command.feature-not-found",
    );
  });

  it("applies compound edits in order when checking evolving coordinate bounds", () => {
    const document = expectValid(
      parseMoleculeDocument(fixtureRecord("annotated-linear.document.json")),
    );
    const feature = cloneJson(
      at(array(fixtureRecord("annotated-linear.document.json")["features"]), 0),
    );
    record(feature)["id"] = "feat-after-insert";
    const location = record(record(feature)["location"]);
    location["segments"] = [{ start: 240, end: 242 }];

    const insertThenAdd = expectValid(
      parseDocumentCommand(
        commandWithOperation({
          kind: "compound",
          edits: [
            {
              kind: "insert",
              at: { kind: "caret", start: 240, end: 240 },
              residues: "GG",
            },
            { kind: "add-feature", feature },
          ],
        }),
      ),
    );
    expect(commandAgainstDocumentIssues(insertThenAdd, document)).toEqual([]);

    const addThenInsert = expectValid(
      parseDocumentCommand(
        commandWithOperation({
          kind: "compound",
          edits: [
            { kind: "add-feature", feature },
            {
              kind: "insert",
              at: { kind: "caret", start: 240, end: 240 },
              residues: "GG",
            },
          ],
        }),
      ),
    );
    expectIssue(
      commandAgainstDocumentIssues(addThenInsert, document),
      "feature.segment-out-of-bounds",
    );
  });

  it("applies compound topology changes before validating later wrap locations", () => {
    const linear = expectValid(
      parseMoleculeDocument(cloneJson(fixtureRecord("annotated-linear.document.json"))),
    );
    const circular = expectValid(
      parseMoleculeDocument(cloneJson(fixtureRecord("annotated-circular.document.json"))),
    );
    const wrap = cloneJson(
      at(array(fixtureRecord("annotated-circular.document.json")["features"]), 1),
    );
    record(wrap)["id"] = "feat-after-topology-change";

    const toCircular = expectValid(
      parseDocumentCommand(
        commandForDocument(
          {
            kind: "compound",
            edits: [
              { kind: "set-topology", topology: "circular", origin: 0 },
              { kind: "add-feature", feature: wrap },
            ],
          },
          linear,
        ),
      ),
    );
    expect(commandAgainstDocumentIssues(toCircular, linear)).toEqual([]);

    const toLinear = expectValid(
      parseDocumentCommand(
        commandForDocument(
          {
            kind: "compound",
            edits: [
              { kind: "set-topology", topology: "linear", origin: null },
              { kind: "add-feature", feature: wrap },
            ],
          },
          circular,
        ),
      ),
    );
    expectIssue(commandAgainstDocumentIssues(toLinear, circular), "feature.wrap-on-linear");
  });

  it("rejects a topology change that would leave an existing wrap location on a linear document", () => {
    const circular = expectValid(
      parseMoleculeDocument(cloneJson(fixtureRecord("annotated-circular.document.json"))),
    );
    const toLinear = expectValid(
      parseDocumentCommand(
        commandForDocument({ kind: "set-topology", topology: "linear", origin: null }, circular),
      ),
    );
    expectIssue(commandAgainstDocumentIssues(toLinear, circular), "feature.wrap-on-linear");

    const wrapId = "feat-origin-spanner";
    const removeThenLinear = expectValid(
      parseDocumentCommand(
        commandForDocument(
          {
            kind: "compound",
            edits: [
              { kind: "remove-feature", featureId: wrapId },
              { kind: "set-topology", topology: "linear", origin: null },
            ],
          },
          circular,
        ),
      ),
    );
    expect(commandAgainstDocumentIssues(removeThenLinear, circular)).toEqual([]);
  });

  it("rejects unsupported versions and unknown operation kinds", () => {
    const future = cloneJson(fixtureRecord("command-compound.json"));
    future["schemaVersion"] = 2;
    expectIssue(validateDocumentCommand(future), "schema.unsupported-version");

    const unknown = commandWithOperation({ kind: "teleport" });
    expect(validateDocumentCommand(unknown)).not.toHaveLength(0);
  });
});

describe("command: set-document-properties", () => {
  function properties(): Record<string, unknown> {
    return {
      ...EMPTY_DOCUMENT_PROPERTIES,
      description: "A test plasmid",
      natural: true,
      references: [{ title: "T", authors: "A", journal: "J", pubmedId: "1" }],
    };
  }

  it("parses an optional rename with the properties payload", () => {
    const parsed = expectValid(
      parseDocumentCommand(
        commandWithOperation({
          kind: "set-document-properties",
          name: "Renamed",
          properties: properties(),
        }),
      ),
    );
    expect(parsed.scope).toBe("mutation");
    expect(parsed.operation).toEqual({
      kind: "set-document-properties",
      name: "Renamed",
      properties: properties(),
    });

    const withoutName = expectValid(
      parseDocumentCommand(
        commandWithOperation({ kind: "set-document-properties", properties: properties() }),
      ),
    );
    expect(withoutName.operation.kind).toBe("set-document-properties");
    if (withoutName.operation.kind === "set-document-properties") {
      expect(withoutName.operation.name).toBeUndefined();
    }
  });

  it("rejects unknown property keys and untrimmed names", () => {
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "set-document-properties",
          properties: { ...properties(), extra: true },
        }),
      ),
      "schema.unrecognized_keys",
    );
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "set-document-properties",
          name: " padded",
          properties: properties(),
        }),
      ),
      "command.name-blank",
    );
    expectIssue(
      validateDocumentCommand(
        commandWithOperation({
          kind: "set-document-properties",
          name: "   ",
          properties: properties(),
        }),
      ),
      "command.name-blank",
    );
  });

  it("reports properties issues as properties.invalid under the operation path", () => {
    const operation = {
      kind: "set-document-properties",
      properties: { ...EMPTY_DOCUMENT_PROPERTIES, description: "x".repeat(1_000_001) },
    } as unknown as MutationOperation;
    const issue = expectIssue(mutationOperationIssues(operation), "properties.invalid");
    expect(issue.path).toBe("$.properties.description");
  });

  it("adds no document-specific constraints", () => {
    const document = fixtureDocument("annotated-linear.document.json");
    const parsed = expectValid(
      parseDocumentCommand(
        commandForDocument({ kind: "set-document-properties", properties: properties() }, document),
      ),
    );
    expect(commandAgainstDocumentIssues(parsed, document)).toEqual([]);
  });
});
