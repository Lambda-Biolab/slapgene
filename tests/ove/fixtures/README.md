# OVE public regression fixtures

These fixtures are small, inspectable, authored inputs for the OVE adapter,
format codec and desktop regressions. No vendor sample files or private plasmid
bytes are stored here, and every committed input can be regenerated from the
public repository without private Python modules or external services.

| File | Topology | Content | SHA-256 |
|---|---|---|---|
| `annotated_linear.gb` | linear | 240 bp; 3 features (forward CDS, reverse promoter, forward misc marker) | `5f2ebaec280136bf8b7198a72b7c6e9526a929db2c521bcedc6f452bacc25f9e` |
| `annotated_circular.dna` | circular | Same bases and 3 features as `annotated_linear.gb`, SnapGene TLV blocks | `634fdb3512ee125895ab6f44abd9a69f6e82ded4089ceb6069c469357efab1ba` |
| `annotated_primers.sdna` | circular | Same bases and 3 features plus 2 primers | `02278b4f8760432adf750281686e28837359631fcfcb6a18f40010aab3c57108` |
| `synthetic_dense_vector.dna` | circular | Authored 7,235 bp, 8-feature, 4-primer dense vector for desktop density, overflow, minimap and property tests | `373ea974c5bc61ed3554356cc9d7b0181f8234e13983a4b3c45784c2d0e345ca` |
| `synthetic_notes_vector.dna` | circular | Authored 360 bp vector with notes metadata and a 2-binding-site primer | `5027902bff63fa3029bde7c4f96a0c367ca98caca157f36998fc5a13e1c20312` |
| `testing_primers.gb` | linear | Authored 27 bp GenBank record with six-space feature indentation and primer features | `7ca1aad74ebbf6dfd05df585fc8bfd47680791e7a889255279c565cee46aa534` |

## Regeneration

The deterministic generators live with the fixtures:

```bash
python3 tests/ove/fixtures/generate_ove_e2e_fixtures.py
python3 tests/ove/fixtures/generate_ove_public_fixtures.py
```

`generate_ove_e2e_fixtures.py` uses only the Python standard library to write
the three 240 bp fixtures. The SQLite page layout of `annotated_primers.sdna`
is not byte-stable across SQLite/library versions, so the decoded content is
deterministic while the committed copy pins one valid page layout; tests assert
decoded bases, topology, features and primers rather than the SQLite page bytes.

`generate_ove_public_fixtures.py` writes `synthetic_dense_vector.dna`,
`synthetic_notes_vector.dna`, `testing_primers.gb`, their adjacent provenance
JSON records, the synthetic Geneious fixtures under
`web/ove/packages/bio-parsers/test/testData/geneious/`, and the package-local
copies of `synthetic_notes_vector.dna` used by the vendored OVE parser and
Cypress tests. It is pure standard-library Python and deterministic.

The expected bases, feature spans/strands and primer sequences are asserted as
literals or provenance in the tests.
