import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const DIRECTORY = new URL("../fixtures/remote/", import.meta.url);

interface ManifestEntry {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

interface Manifest {
  readonly fixtures: readonly ManifestEntry[];
}

function readText(name: string): string {
  return readFileSync(new URL(name, DIRECTORY), "utf8");
}

function readBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(name, DIRECTORY)));
}

const manifest = JSON.parse(readText("manifest.json")) as Manifest;
const provenance = readText("PROVENANCE.md");

describe("remote response fixture provenance", () => {
  it("records every fixture with its exact byte length and SHA-256", () => {
    const dataFiles = readdirSync(DIRECTORY)
      .filter((name) => name !== "manifest.json" && name !== "PROVENANCE.md")
      .sort();
    expect(manifest.fixtures.map((entry) => entry.file).sort()).toEqual(dataFiles);
    for (const entry of manifest.fixtures) {
      const bytes = readBytes(entry.file);
      expect(bytes.byteLength, entry.file).toBe(entry.bytes);
      expect(createHash("sha256").update(bytes).digest("hex"), entry.file).toBe(entry.sha256);
    }
  });

  it("states that the samples are representative, not network captures", () => {
    expect(provenance).toContain("representative samples, not network captures");
    expect(provenance).toContain("HTTP status");
    for (const entry of manifest.fixtures) {
      expect(provenance, entry.file).toContain(entry.file);
      expect(provenance, entry.file).toContain(entry.sha256);
    }
  });

  it("contains no credential, cookie or authorization material", () => {
    const forbidden = /(api[_-]?key|authorization|cookie|set-cookie|bearer\s|password)/iu;
    for (const entry of manifest.fixtures) {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(readBytes(entry.file));
      expect(forbidden.test(text), entry.file).toBe(false);
    }
  });
});
