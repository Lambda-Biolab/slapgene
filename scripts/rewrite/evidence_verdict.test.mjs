import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterEach, describe, it } from "node:test";

import { REQUIRED_GRADERS, aggregateVerdicts, validateGrader } from "./evidence_verdict.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "evidence_verdict.mjs");
const temporary = [];

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "opengene-verdict-"));
  temporary.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function grader(verdict, overrides = {}) {
  return {
    grader: "vision",
    model: "claude-sonnet-4-6",
    verdict,
    gaps: [],
    code_refs: ["apps/desktop/src/renderer/src/components/OveSurface.tsx"],
    reference_path: "evidence/rewrite/run/reference.png",
    ...overrides,
  };
}

describe("grader validation", () => {
  it("accepts the documented schema with string and object gaps", () => {
    assert.equal(validateGrader(grader("STRONG")).ok, true);
    assert.equal(
      validateGrader(
        grader("PARTIAL", {
          gaps: [
            "status bar is dense",
            { code: "toolbar", note: "no split button", functional: false },
          ],
        }),
      ).ok,
      true,
    );
  });

  it("rejects a malformed artifact with every field named", () => {
    const result = validateGrader({ verdict: "GOOD", gaps: "none" });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.includes("grader must be")));
    assert.ok(result.errors.some((error) => error.includes("model must be")));
    assert.ok(result.errors.some((error) => error.includes("verdict must be one of")));
    assert.ok(result.errors.some((error) => error.includes("gaps must be an array")));
    assert.ok(result.errors.some((error) => error.includes("reference_path must be")));
  });
});

describe("consensus", () => {
  const agree = (verdict) => [grader(verdict), grader(verdict), grader(verdict)];

  it("records a 3-0 consensus", () => {
    const result = aggregateVerdicts({
      captureId: "capture",
      graders: agree("STRONG"),
      referenceAvailable: true,
    });
    assert.equal(result.status, "CONDITIONED");
    assert.equal(result.verdict, "STRONG");
    assert.deepEqual(result.tally, { STRONG: 3, PARTIAL: 0, WEAK: 0 });
  });

  it("records a 2-1 majority without averaging", () => {
    const result = aggregateVerdicts({
      captureId: "capture",
      graders: [grader("PARTIAL"), grader("PARTIAL"), grader("STRONG")],
      referenceAvailable: true,
    });
    assert.equal(result.status, "CONDITIONED");
    assert.equal(result.verdict, "PARTIAL");
    assert.equal(result.tally.PARTIAL, 2);
    assert.equal(result.tally.STRONG, 1);
  });

  it("never upgrades a 2-2 tie", () => {
    const result = aggregateVerdicts({
      captureId: "capture",
      graders: [grader("STRONG"), grader("STRONG"), grader("WEAK"), grader("WEAK")],
      referenceAvailable: true,
    });
    assert.equal(result.status, "UNRESOLVED");
    assert.equal(result.verdict, null);
    assert.equal(result.reason, "tie");
  });

  it("refuses a split with no strict majority", () => {
    const result = aggregateVerdicts({
      captureId: "capture",
      graders: [grader("STRONG"), grader("PARTIAL"), grader("WEAK"), grader("WEAK")],
      referenceAvailable: true,
    });
    assert.equal(result.status, "UNRESOLVED");
    assert.equal(result.verdict, null);
    assert.equal(result.reason, "no-majority");
  });

  it("refuses a functional break even when two graders say STRONG", () => {
    const result = aggregateVerdicts({
      captureId: "capture",
      graders: [grader("STRONG"), grader("STRONG"), grader("PARTIAL", { functional_break: true })],
      referenceAvailable: true,
    });
    assert.equal(result.status, "UNRESOLVED");
    assert.equal(result.verdict, null);
    assert.equal(result.reason, "functional-break");
    assert.equal(result.functional_break, true);
  });

  it("detects a functional break declared on a gap object", () => {
    const result = aggregateVerdicts({
      captureId: "capture",
      graders: [
        grader("STRONG"),
        grader("STRONG"),
        grader("STRONG", {
          gaps: [{ code: "open", note: "Open File is inert", functional: true }],
        }),
      ],
      referenceAvailable: true,
    });
    assert.equal(result.status, "UNRESOLVED");
    assert.equal(result.reason, "functional-break");
  });

  it(`refuses fewer than ${String(REQUIRED_GRADERS)} graders`, () => {
    const result = aggregateVerdicts({
      captureId: "capture",
      graders: [grader("STRONG"), grader("STRONG")],
      referenceAvailable: true,
    });
    assert.equal(result.status, "UNRESOLVED");
    assert.equal(result.verdict, null);
    assert.equal(result.reason, "insufficient-graders");
    assert.equal(result.grader_count, 2);
  });

  it("emits NO_REFERENCE when the reference image is missing", () => {
    const result = aggregateVerdicts({
      captureId: "capture",
      graders: agree("STRONG"),
      referenceAvailable: false,
    });
    assert.equal(result.status, "NO_REFERENCE");
    assert.equal(result.verdict, null);
    assert.equal(result.reason, "missing-reference");
  });

  it("emits UNRESOLVED for a malformed grader instead of dropping it", () => {
    const result = aggregateVerdicts({
      captureId: "capture",
      graders: [grader("STRONG"), grader("STRONG"), { grader: "vision" }],
      referenceAvailable: true,
    });
    assert.equal(result.status, "UNRESOLVED");
    assert.equal(result.verdict, null);
    assert.equal(result.reason, "invalid-grader");
    assert.equal(result.invalid_graders.length, 1);
    assert.ok(result.invalid_graders[0].errors.length > 0);
  });
});

describe("cli", () => {
  it("writes verdicts.json and exits 0 for a conditioned capture", () => {
    const dir = tempDir();
    const reference = path.join(dir, "reference.png");
    writeFileSync(reference, "not-a-real-png");
    const files = [grader("STRONG"), grader("STRONG"), grader("STRONG")].map((value, index) => {
      const file = path.join(dir, `grader-${String(index)}.json`);
      writeFileSync(file, JSON.stringify(value));
      return file;
    });
    const out = path.join(dir, "verdicts.json");
    const run = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--capture",
        "capture",
        "--reference",
        reference,
        "--out",
        out,
        ...files.flatMap((file) => ["--grader", file]),
      ],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
    const verdict = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(verdict.status, "CONDITIONED");
    assert.equal(verdict.verdict, "STRONG");
  });

  it("exits 1 and writes NO_REFERENCE when the reference image is absent", () => {
    const dir = tempDir();
    const files = [grader("STRONG"), grader("STRONG"), grader("STRONG")].map((value, index) => {
      const file = path.join(dir, `grader-${String(index)}.json`);
      writeFileSync(file, JSON.stringify(value));
      return file;
    });
    const out = path.join(dir, "verdicts.json");
    const run = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--capture",
        "capture",
        "--reference",
        path.join(dir, "missing.png"),
        "--out",
        out,
        ...files.flatMap((file) => ["--grader", file]),
      ],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 1);
    assert.equal(JSON.parse(readFileSync(out, "utf8")).status, "NO_REFERENCE");
  });
});
