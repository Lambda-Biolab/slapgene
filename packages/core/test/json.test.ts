import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  checkJsonResourceBounds,
  formatPath,
  parseJsonText,
  parseMoleculeDocumentJson,
} from "../src/index.js";
import { expectIssue, expectValid } from "./helpers.js";

describe("JSON contract helpers", () => {
  it("reports JSON syntax errors as serializable diagnostics", () => {
    const result = parseJsonText("{not json");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expectIssue(result.diagnostics, "json.syntax");
    }
  });

  it("parses a document directly from JSON text", () => {
    const text = readFileSync(
      new URL("./fixtures/annotated-linear.document.json", import.meta.url),
      "utf8",
    );
    expect(expectValid(parseMoleculeDocumentJson(text)).documentId).toBe("doc-annotated-linear");
  });

  it("formats diagnostic paths with identifiers and quoted keys", () => {
    expect(formatPath([])).toBe("$");
    expect(formatPath(["features", 0, "location"])).toBe("$.features[0].location");
    expect(formatPath(["metadata", "odd key"])).toBe('$.metadata["odd key"]');
  });

  it("detects cycles without recursing forever", () => {
    const cyclic: Record<string, unknown> = { value: 1 };
    cyclic["self"] = cyclic;
    const issues = checkJsonResourceBounds(cyclic);
    expect(issues.map((issue) => issue.code)).toContain("json.cycle");
  });
});
