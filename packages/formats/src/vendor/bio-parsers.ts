/**
 * Typed bridge to the pinned MIT `@teselagen/bio-parsers` source vendored under
 * `web/ove`.
 *
 * SlapGene consumes the vendored source directly (not a registry copy, not a
 * built artifact) so the GenBank reader and writer are exactly the approved
 * upstream revision. `test/pinned-source.test.ts` asserts the public upstream
 * identity and the SHA-256 of the two imported files; if either differs, the
 * suite fails closed. The vendored workspace packages are mapped to source in
 * `vitest.config.ts` and `vite.config.ts`.
 *
 * Only the GenBank surface is used. The library's SnapGene reader is lossy and
 * is deliberately not used for `.dna`; see `docs/formats/compatibility.md`.
 */

export interface BioParserGenbankLocation {
  readonly start: number;
  readonly end: number;
}

export interface BioParserGenbankFeature {
  readonly locations: readonly BioParserGenbankLocation[];
  readonly strand: number;
  readonly type: string;
  readonly name?: string;
  readonly notes?: Readonly<Record<string, readonly (string | number)[]>>;
  readonly start?: number;
  readonly end?: number;
  readonly [key: string]: unknown;
}

export interface BioParserParsedSequence {
  readonly name?: string;
  readonly description?: string;
  readonly definition?: string;
  readonly sequence?: string | readonly string[];
  readonly circular?: boolean;
  readonly features?: readonly BioParserGenbankFeature[];
  readonly isDNA?: boolean;
  readonly isRna?: boolean;
  readonly isProtein?: boolean;
  readonly isSingleStrandedDNA?: boolean;
  readonly isDoubleStrandedDNA?: boolean;
  readonly gbDivision?: string;
  readonly comments?: readonly string[];
  readonly extraLines?: readonly string[];
  readonly [key: string]: unknown;
}

export interface BioParserGenbankResult {
  readonly success: boolean;
  readonly parsedSequence?: BioParserParsedSequence;
  readonly messages?: readonly string[];
}

export interface BioParserGenbankOptions {
  readonly inclusive1BasedStart?: boolean;
  readonly inclusive1BasedEnd?: boolean;
  /**
   * Keep `primer_bind` annotations in `parsedSequence.features`. The library
   * otherwise moves them into a separate `primers` array, which would drop
   * them from the core feature list.
   */
  readonly primersAsFeatures?: boolean;
}

export interface BioParserFeatureForWrite {
  type?: string;
  name?: string;
  strand?: number;
  start?: number;
  end?: number;
  locations?: { start: number; end: number }[];
  notes?: Record<string, (string | number)[]>;
  color?: string;
  bases?: string;
  [key: string]: unknown;
}

export interface BioParserSequenceForWrite {
  name?: string;
  sequence?: string | string[];
  circular?: boolean;
  type?: string;
  isProtein?: boolean;
  isDNA?: boolean;
  doubleStranded?: boolean;
  sequenceTypeFromLocus?: string;
  gbDivision?: string;
  definition?: string;
  description?: string;
  accession?: string;
  version?: string;
  extraLines?: string[];
  comments?: string[];
  features?: BioParserFeatureForWrite[];
  [key: string]: unknown;
}

// @ts-expect-error -- vendored, untyped JavaScript; the interface above declares the used surface.
import genbankToJsonImpl from "../../../../web/ove/packages/bio-parsers/src/genbankToJson.js";
// @ts-expect-error -- vendored, untyped JavaScript; the interface above declares the used surface.
import jsonToGenbankImpl from "../../../../web/ove/packages/bio-parsers/src/jsonToGenbank.js";

export const genbankToJson = genbankToJsonImpl as (
  text: string,
  options?: BioParserGenbankOptions,
) => BioParserGenbankResult[];

export interface JsonToGenbankOptions {
  readonly reformatSeqName?: boolean;
  readonly inclusive1BasedStart?: boolean;
  readonly inclusive1BasedEnd?: boolean;
}

export const jsonToGenbank = jsonToGenbankImpl as (
  sequence: BioParserSequenceForWrite,
  options?: JsonToGenbankOptions,
) => string | false;
