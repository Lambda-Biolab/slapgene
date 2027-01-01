# `@slapgene/science`

Typed science operation specs, the framework-independent `ScienceEngine`
dispatch boundary and the golden conformance harness for SlapGene. See
the [workspace architecture](../../docs/architecture.md#workspace-boundaries).

The package is an npm workspace with an exports map pointing at source. It
depends only on `@slapgene/core`; the loader in `src/node.ts` is exported as
`@slapgene/science/node`, and no test-only Node built-in is reachable from the
bundle-safe entry point.

```bash
npm run check -w @slapgene/science   # typecheck + vitest
npm run science:check                # same, from the repository root
```

Every registered operation has a value-only handler: reverse complement,
translation and ORF finding across the 27 NCBI genetic codes defined in the
1-33 range, nearest-neighbour melting temperature, restriction digest, the PCR
and cloning operations, a methylation-aware enzyme-site search, global/local
pairwise alignment, an
end-anchored contig overlap check, CRISPR guide enumeration (with an explicitly
unsupported Cas-OFFinder off-target operation), and codon-usage scoring plus
deterministic protein recoding over a caller-supplied table. The package also
decodes AB1/SCF Sanger traces into a typed model with bounds-checked, named
diagnostics. The default enzyme catalog is a small curated set with per-entry
provenance; the separate `fullEnzymeDefinitions()` export exposes the
612-record LibreGene-derived catalog with pinned source metadata. Only a uniform
codon table is shipped: the Kazusa TSVs are not embedded.
