import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export interface FixtureProvenance {
  readonly fixture: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly generator: string;
  readonly format: string;
  readonly purpose: string;
  readonly [key: string]: unknown;
}

export interface LoadedFixture {
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly provenance: FixtureProvenance;
}

/**
 * Load a generated fixture and its recorded provenance, asserting nothing.
 * Tests compare the recorded hash and length against the bytes on disk.
 */
export async function loadFixture(name: string): Promise<LoadedFixture> {
  const bytes = new Uint8Array(await readFile(new URL(`../fixtures/${name}`, import.meta.url)));
  const provenance = JSON.parse(
    await readFile(new URL(`../fixtures/${name}.provenance.json`, import.meta.url), "utf8"),
  ) as FixtureProvenance;
  return { bytes, text: new TextDecoder("utf-8").decode(bytes), provenance };
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
