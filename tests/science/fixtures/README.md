# Public science test fixtures

This directory contains reviewed fixtures used by the public
`@slapgene/science` test suite. It is included by the narrow
`public-science-test-fixtures` export-policy rule; unrelated private rewrite
material stays excluded.

## Golden corpus (`golden/*.json`)

The 31 JSON fixtures hold synthetic input sequences/parameters and recorded
expected outputs or named rejections for the science operations. They were
derived offline before the public export from synthetic inputs by running
first-party legacy science services and public offline oracles (Biopython 1.87,
pydna 5.5.11, primer3-py 2.3.0 for the oligo secondary-structure expectations,
and MIT-licensed seqfold 0.10.2 for RNA folding). No third-party source code,
dataset files, binaries, vendor samples, proprietary specimens, or private
repository sources are included here.

- License basis: the fixture JSON and this README are first-party test data
  under the repository's Apache-2.0 license. The recorded numerical and string
  expectations are scientific facts or regression results computed from
  synthetic inputs; no third-party code or database is redistributed. The
  oracle packages are not bundled or installed by these fixtures; their own
  terms (Biopython License Agreement, pydna BSD-3-Clause, primer3-py GPL-2.0
  derivation-only oracle, seqfold MIT) apply only to those external tools if a
  licensee chooses to rerun an offline derivation.
- The restriction-digest and enzyme-site-search fixtures carry only small
  textbook enzyme recognition-site and cut facts plus the published BsaI/BsmBI
  definitions needed by existing behavioral cases. They do not include a bulk
  restriction-enzyme database.
- Each fixture records a public-safe `fixtureId`
  (`public-science-golden/<operation>`) and `payloadSha256`, the SHA-256 of the
  canonical payload (everything except provenance). It no longer records any
  private development commit reference. Tests verify the payload digest when
  loading the corpus; historical runtime versions remain descriptive metadata
  and are not required to run the tests.

## Synthetic trace fixtures (`traces/`)

`synthetic-ab1.ab1`, `synthetic-scf.scf` and `traces/expectations.json` are
authored synthetic Sanger trace files generated deterministically by
`generate_trace_fixtures.py` using only the Python standard library. The AB1
base calls are derived from the public-domain pUC19 fixture
`tests/data/pUC19.gb` (NCBI `L09137.2`) with deterministic substitutions; all
other values come from formulas. They are not copies of any vendor, lab,
upstream editor, or private trace bytes. The generator also emits the
expectations and SHA-256 hashes; run:

```bash
python3 tests/science/fixtures/generate_trace_fixtures.py --write
python3 tests/science/fixtures/generate_trace_fixtures.py --check
```

License basis: first-party test data under Apache-2.0. The AB1 read bases
derive from the public-domain pUC19 sequence in `tests/data/pUC19.gb`; all other
trace bytes are generated from deterministic formulas in the script.

## Excluded material

Restricted third-party datasets and private cutover artifacts are intentionally
absent. In particular, the full third-party enzyme catalogue sample fixture is
not exported; the preserved public tests exercise the shipped module constants
and behavior without it.
