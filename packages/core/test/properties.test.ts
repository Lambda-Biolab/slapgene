import { describe, expect, it } from "vitest";

import {
  EMPTY_DOCUMENT_PROPERTIES,
  documentPropertiesFromMetadata,
  documentPropertiesIssues,
  parseDocumentProperties,
  type DocumentProperties,
  type MutationOperation,
} from "../src/index.js";
import { at, expectIssue, expectValid } from "./helpers.js";
import {
  commandFor,
  createAuthority,
  expectAccepted,
  makeDocument,
  seed,
} from "./runtime/helpers.js";

function properties(overrides: Partial<DocumentProperties> = {}): DocumentProperties {
  return {
    ...EMPTY_DOCUMENT_PROPERTIES,
    description: "A test plasmid",
    comments: "Built for the properties contract",
    author: "Test Agent",
    organism: "E. coli",
    sequenceClass: "Plasmid",
    accession: "ACC-1",
    code: "CODE-1",
    natural: false,
    created: "2026-01-01",
    modified: "2026-01-02",
    references: [
      {
        title: "A reference",
        authors: "Author A, Author B",
        journal: "Journal",
        pubmedId: "123456",
      },
    ],
    ...overrides,
  };
}

describe("DocumentProperties", () => {
  it("round-trips a full value through JSON", () => {
    const value = properties();
    const parsed = expectValid(
      parseDocumentProperties(JSON.parse(JSON.stringify(value)) as unknown),
    );
    expect(parsed).toEqual(value);
  });

  it("accepts the empty value", () => {
    expect(expectValid(parseDocumentProperties(EMPTY_DOCUMENT_PROPERTIES))).toEqual(
      EMPTY_DOCUMENT_PROPERTIES,
    );
    expect(EMPTY_DOCUMENT_PROPERTIES).toEqual({
      description: "",
      comments: "",
      author: "",
      organism: "",
      host: "",
      strain: "",
      sequenceClass: "",
      accession: "",
      code: "",
      natural: null,
      created: "",
      modified: "",
      references: [],
    });
  });

  it("defaults a missing optional strain to empty", () => {
    const { strain: _strain, ...withoutStrain } = properties();
    const parsed = expectValid(parseDocumentProperties(withoutStrain));
    expect(parsed.strain).toBe("");
  });

  it("rejects unknown top-level and reference keys", () => {
    const topLevel = parseDocumentProperties({ ...properties(), extra: true });
    expect(topLevel.ok).toBe(false);
    if (!topLevel.ok) {
      expectIssue(topLevel.diagnostics, "schema.unrecognized_keys");
    }

    const nested = parseDocumentProperties({
      ...properties(),
      references: [{ title: "T", authors: "A", journal: "J", pubmedId: "1", extra: true }],
    });
    expect(nested.ok).toBe(false);
    if (!nested.ok) {
      expectIssue(nested.diagnostics, "schema.unrecognized_keys");
    }
  });

  it("reports documentPropertiesIssues with the properties.invalid code and path", () => {
    const issues = documentPropertiesIssues({
      ...properties(),
      references: [{ title: "T", authors: "A", journal: 7, pubmedId: "1" }],
    });
    const issue = expectIssue(issues, "properties.invalid");
    expect(issue.path).toBe("$.references[0].journal");
    expect(issue.severity).toBe("error");
    expect(documentPropertiesIssues(properties())).toEqual([]);
  });
});

describe("documentPropertiesFromMetadata", () => {
  it("returns null when the document has no properties", () => {
    expect(documentPropertiesFromMetadata({})).toBeNull();
    expect(documentPropertiesFromMetadata({ snapgene: { notesExtras: {} } })).toBeNull();
  });

  it("returns null when the stored value is not valid properties", () => {
    expect(documentPropertiesFromMetadata({ properties: { description: 1 } })).toBeNull();
    expect(documentPropertiesFromMetadata({ properties: { unknown: true } })).toBeNull();
    expect(documentPropertiesFromMetadata({ properties: null })).toBeNull();
  });

  it("returns the parsed properties when the stored value is valid", () => {
    const value = properties();
    expect(documentPropertiesFromMetadata({ properties: value })).toEqual(value);
  });
});

describe("authority: set-document-properties", () => {
  it("commits properties and a rename as one undoable history event", () => {
    const document = makeDocument({ name: "before", residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const value = properties();
    const operation: MutationOperation = {
      kind: "set-document-properties",
      name: "after",
      properties: value,
    };

    const result = expectAccepted(
      authority.execute(commandFor(document, operation, { transactionId: "tx-properties" })),
    );
    expect(result.revision).toBe(1);
    expect(result.document.name).toBe("after");
    expect(result.document.residues).toBe("ACGT");
    expect(result.document.features).toEqual([]);
    expect(documentPropertiesFromMetadata(result.document.metadata)).toEqual(value);

    const history = authority.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected history");
    }
    const event = at(history.events, 1);
    expect(event.operation.label).toBe("Set document properties");
    expect(event.revision).toBe(1);

    const undone = expectAccepted(authority.undo(document.documentId));
    expect(undone.document.name).toBe("before");
    expect(undone.document.metadata["properties"]).toBeUndefined();
    expect(undone.document.residues).toBe("ACGT");

    const redone = expectAccepted(authority.redo(document.documentId));
    expect(redone.document.name).toBe("after");
    expect(documentPropertiesFromMetadata(redone.document.metadata)).toEqual(value);
  });

  it("keeps the current name when the operation omits one", () => {
    const document = makeDocument({ name: "unchanged", residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const result = expectAccepted(
      authority.execute(
        commandFor(
          document,
          { kind: "set-document-properties", properties: properties() },
          { transactionId: "tx-properties-no-name" },
        ),
      ),
    );
    expect(result.document.name).toBe("unchanged");
    expect(documentPropertiesFromMetadata(result.document.metadata)).toEqual(properties());
  });
});
