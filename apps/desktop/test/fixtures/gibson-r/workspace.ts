/**
 * GenBank workspace for the R6 mixed / reversed / wrapped Electron flows.
 *
 * Only the fixture sequences from `./oracles` are written; no production
 * planner or remapper is used. The feature coordinates are 1-based inclusive,
 * matching the GenBank codec and the source picker's selection readout.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { genbank } from "../gibson-parity/experiment";
import {
  DIRECT_VECTOR_600,
  INSERT_SOURCE_39,
  INSERT_TEMPLATE_300,
  VECTOR_TEMPLATE_300,
  WRAPPED_CDS_SPAN,
} from "./oracles";

export const R6_VECTOR_NAME = "R6_DIRECT_VECTOR";
export const R6_INSERT_NAME = "R6_PCR_INSERT";
export const R6_WRAP_SOURCE_NAME = "R6_WRAP_SOURCE";
export const R6_VECTOR_PCR_NAME = "R6_VECTOR_PCR_SOURCE";

export interface R6Workspace {
  readonly root: string;
  readonly vector: string;
  readonly insert: string;
  readonly wrapSource: string;
  readonly vectorPcrSource: string;
}

function write(
  directory: string,
  file: string,
  name: string,
  topology: "linear" | "circular",
  residues: string,
  features: readonly {
    readonly label: string;
    readonly type: "CDS" | "misc_feature";
    readonly start: number;
    readonly end: number;
  }[],
): string {
  const target = path.join(directory, file);
  writeFileSync(target, genbank(name, topology, residues, features), "utf8");
  return target;
}

export function writeR6Fixtures(root: string): R6Workspace {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return {
    root,
    vector: write(directory, "r6-vector.gb", R6_VECTOR_NAME, "linear", DIRECT_VECTOR_600, [
      { label: "R6_BACKBONE", type: "misc_feature", start: 41, end: 560 },
    ]),
    insert: write(directory, "r6-insert.gb", R6_INSERT_NAME, "linear", INSERT_SOURCE_39, [
      { label: "R6_INSERT_MARK", type: "misc_feature", start: 1, end: 39 },
    ]),
    wrapSource: write(
      directory,
      "r6-wrap-source.gb",
      R6_WRAP_SOURCE_NAME,
      "circular",
      INSERT_TEMPLATE_300,
      [
        {
          label: "R6_WRAP_CDS",
          type: "CDS",
          start: WRAPPED_CDS_SPAN.start + 1,
          end: WRAPPED_CDS_SPAN.end,
        },
      ],
    ),
    vectorPcrSource: write(
      directory,
      "r6-vector-pcr-source.gb",
      R6_VECTOR_PCR_NAME,
      "circular",
      VECTOR_TEMPLATE_300,
      [{ label: "R6_VECTOR_MARK", type: "misc_feature", start: 31, end: 120 }],
    ),
  };
}
