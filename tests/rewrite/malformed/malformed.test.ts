/**
 * R8b malformed-input harness.
 *
 * The committed corpus under `corpus/` is driven through the public codecs and
 * the history decoder. Every case must produce a named diagnostic, must not
 * throw, must leave the input bytes unchanged and must finish inside the
 * manifest's time bound while the process stays under the memory bound.
 *
 * A synchronous runaway cannot be preempted in-process; the vitest file timeout
 * is the outer guard, and the per-case elapsed assertion reports the overrun.
 * `tests/rewrite/malformed/make-corpus.mjs` regenerates both the bytes and the
 * manifest.
 */
import { readFileSync } from "node:fs";

import type { MoleculeDocument } from "@slapgene/core";
import {
  decodeSnapgeneHistory,
  parseEmbl,
  parseFasta,
  parseFastq,
  parseGenbank,
  parseSnapGeneDna,
  readProjectFile,
  type CodecResult,
} from "@slapgene/formats";
import { describe, expect, it } from "vitest";

import { validProject } from "./make-corpus.mjs";

interface CorpusCase {
  readonly id: string;
  readonly codec: "dna" | "genbank" | "fasta" | "fastq" | "embl" | "project" | "history";
  readonly file: string;
  readonly code: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly maxMilliseconds: number;
  readonly description: string;
}

interface CorpusManifest {
  readonly maxRssMegabytes: number;
  readonly cases: readonly CorpusCase[];
}

const MANIFEST = JSON.parse(
  readFileSync(new URL("./manifest.json", import.meta.url), "utf8"),
) as CorpusManifest;
const CORPUS = new URL("./corpus/", import.meta.url);

function bytesOf(file: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(file, CORPUS)));
}

function textOf(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function peakRssMb(): number {
  return process.resourceUsage().maxRSS / 1024;
}

function runCase(
  entry: Pick<CorpusCase, "codec">,
  bytes: Uint8Array,
  document: MoleculeDocument,
): CodecResult<unknown> {
  switch (entry.codec) {
    case "dna":
      return parseSnapGeneDna(bytes, { documentId: "corpus", revision: 0 });
    case "genbank":
      return parseGenbank(textOf(bytes), { documentId: "corpus", revision: 0 });
    case "fasta":
      return parseFasta(textOf(bytes), { documentId: "corpus", revision: 0 });
    case "fastq":
      return parseFastq(textOf(bytes), { documentId: "corpus", revision: 0 });
    case "embl":
      return parseEmbl(textOf(bytes), { documentId: "corpus", revision: 0 });
    case "project":
      return readProjectFile(bytes);
    case "history":
      return decodeSnapgeneHistory(bytes, {
        document,
        requireMatchingSnapshot: true,
      });
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function fixture(relativePath: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`../../../${relativePath}`, import.meta.url)));
}

const HISTORY_DOCUMENT = JSON.parse(
  new TextDecoder().decode(fixture("packages/core/test/fixtures/annotated-circular.document.json")),
) as MoleculeDocument;

describe("R8b malformed-input corpus", () => {
  it("covers every codec and every hostile-input category", () => {
    const codecs = new Set(MANIFEST.cases.map((entry) => entry.codec));
    expect([...codecs].sort()).toEqual([
      "dna",
      "embl",
      "fasta",
      "fastq",
      "genbank",
      "history",
      "project",
    ]);
    const ids = MANIFEST.cases.map((entry) => entry.id).join(" ");
    for (const category of [
      /truncated/,
      /declared-length-lie|quality-length-lie|oversized-entry/,
      /duplicate/,
      /zip-bomb|xz-size-bomb|xz-ratio-bomb/,
      /traversal/,
      /nul/,
      /non-utf8/,
      /oversized/,
    ]) {
      expect(ids).toMatch(category);
    }
    // The corpus must not be a reject-everything test. Drive the valid tier
    // files through the same per-codec driver so an over-broad rejection also
    // fails this harness.
    const controls: ReadonlyArray<readonly [CorpusCase["codec"], Uint8Array]> = [
      ["dna", fixture("packages/formats/test/fixtures/annotated_preservation.dna")],
      ["genbank", fixture("packages/formats/test/fixtures/annotated_preservation.gb")],
      ["fasta", new TextEncoder().encode(">valid dna\nACGT\n")],
      ["fastq", new TextEncoder().encode("@valid dna\nACGT\n+\nIIII\n")],
      ["embl", fixture("packages/formats/test/fixtures/joined_features.embl")],
      ["project", validProject()],
    ];
    for (const [codec, bytes] of controls) {
      const result = runCase({ codec }, bytes, HISTORY_DOCUMENT);
      expect(result.ok, `${codec} valid control`).toBe(true);
    }
  });

  for (const entry of MANIFEST.cases) {
    it(
      `${entry.id} rejects with ${entry.code}`,
      () => {
        const bytes = bytesOf(entry.file);
        const original = bytes.slice();
        const started = performance.now();
        let result: CodecResult<unknown>;
        let thrown: unknown = null;
        try {
          result = runCase(entry, bytes, HISTORY_DOCUMENT);
        } catch (error: unknown) {
          thrown = error;
          result = { ok: false, diagnostics: [] };
        }
        const elapsed = performance.now() - started;

        expect(thrown).toBeNull();
        expect(result.ok).toBe(false);
        // A rejection carries diagnostics only; a partially trusted value is a
        // contract violation even when the result is otherwise marked failed.
        expect("value" in result).toBe(false);
        const expected = result.diagnostics.filter((diagnostic) => diagnostic.code === entry.code);
        expect(expected.length).toBeGreaterThan(0);
        expect(expected.every((diagnostic) => diagnostic.severity === "error")).toBe(true);

        expect(sameBytes(bytes, original)).toBe(true);
        expect(elapsed).toBeLessThanOrEqual(entry.maxMilliseconds);
        expect(peakRssMb()).toBeLessThanOrEqual(MANIFEST.maxRssMegabytes);
      },
      entry.maxMilliseconds + 30_000,
    );
  }
});
