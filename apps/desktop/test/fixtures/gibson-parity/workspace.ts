/**
 * Write the synthetic Gibson-parity experiment to a temporary workspace.
 *
 * The real `.dna` files named in the ledger are absent, so the E2E suite runs
 * against these clearly labelled synthetic molecules. `REAL_FILES_AVAILABLE`
 * stays false and the ledger records the real experiment as unverified.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  INSERT_FEATURES,
  INSERT_NAME,
  INSERT_RESIDUES,
  MIXED_DIRECT_NAME,
  MIXED_PCR_NAME,
  MIXED_VECTOR_NAME,
  VECTOR_FEATURES,
  VECTOR_NAME,
  VECTOR_RESIDUES,
  directScenario,
  genbank,
  mixedScenario,
  shortOverlapScenario,
} from "./experiment";

export interface ParityWorkspace {
  readonly root: string;
  readonly vector: string;
  readonly insert: string;
  readonly directVector: string;
  readonly directInsert: string;
  readonly shortVector: string;
  readonly shortInsert: string;
  readonly mixedVector: string;
  readonly mixedDirect: string;
  readonly mixedPcr: string;
}

function write(
  directory: string,
  file: string,
  name: string,
  topology: "linear" | "circular",
  residues: string,
  features: Parameters<typeof genbank>[3],
): string {
  const target = path.join(directory, file);
  writeFileSync(target, genbank(name, topology, residues, features), "utf8");
  return target;
}

export function writeParityFixtures(root: string): ParityWorkspace {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  const direct = directScenario();
  const short = shortOverlapScenario();
  const mixed = mixedScenario();
  return {
    root,
    vector: write(
      directory,
      "pIDMv5K-synthetic.gb",
      VECTOR_NAME,
      "circular",
      VECTOR_RESIDUES,
      VECTOR_FEATURES,
    ),
    insert: write(
      directory,
      "CAGA12-Luc2-synthetic.gb",
      INSERT_NAME,
      "linear",
      INSERT_RESIDUES,
      INSERT_FEATURES,
    ),
    directVector: write(
      directory,
      "direct-vector-synthetic.gb",
      "DIRECT_VEC_synth",
      "linear",
      direct.vector,
      [],
    ),
    directInsert: write(
      directory,
      "direct-insert-synthetic.gb",
      "DIRECT_INS_synth",
      "linear",
      direct.insert,
      [],
    ),
    shortVector: write(
      directory,
      "short-vector-synthetic.gb",
      "SHORT_VEC_synth",
      "linear",
      short.vector,
      [],
    ),
    shortInsert: write(
      directory,
      "short-insert-synthetic.gb",
      "SHORT_INS_synth",
      "linear",
      short.insert,
      [],
    ),
    mixedVector: write(
      directory,
      "mixed-vector-synthetic.gb",
      MIXED_VECTOR_NAME,
      // An already-prepared linear gate; the wizard may use it directly with
      // no restriction cut and no vector PCR, as the mixed scenario requires.
      "linear",
      mixed.vector,
      mixed.vectorFeatures,
    ),
    mixedDirect: write(
      directory,
      "mixed-direct-synthetic.gb",
      MIXED_DIRECT_NAME,
      "linear",
      mixed.direct,
      mixed.directFeatures,
    ),
    mixedPcr: write(
      directory,
      "mixed-pcr-synthetic.gb",
      MIXED_PCR_NAME,
      "linear",
      mixed.pcrSource,
      mixed.pcrFeatures,
    ),
  };
}
