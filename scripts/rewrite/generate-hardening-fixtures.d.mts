export declare const FIXTURE_SEED: number;

export declare const TIER_RESIDUES: {
  readonly small: number;
  readonly medium: number;
  readonly large: number;
  readonly annotationHeavy: number;
};

export interface MoleculeFixtureSet {
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly seed: number;
  readonly tierResidues: typeof TIER_RESIDUES;
}

export declare function buildMoleculeFixtures(): MoleculeFixtureSet;

export declare function createRandom(seed?: number): () => number;

export declare function describeFixtureFiles(
  files: ReadonlyMap<string, Uint8Array>,
): readonly { readonly path: string; readonly bytes: number; readonly sha256: string }[];

export declare function sequenceFor(residues: number, seed?: number): string;
