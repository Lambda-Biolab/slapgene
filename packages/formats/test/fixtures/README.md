# Format test fixtures and provenance

Every fixture in this directory is either authored here or generated from
authored constants by a public, dependency-light script.

| Fixture | Generator / provenance |
|---|---|
| `annotated_preservation.dna` | `packages/formats/scripts/make-preservation-fixture.mjs`; provenance in `annotated_preservation.dna.provenance.json` |
| `annotated_preservation.gb` | `packages/formats/scripts/make-preservation-fixture.mjs`; provenance in `annotated_preservation.gb.provenance.json` |
| `history_annotated.dna` | `packages/formats/test/fixtures/generate-history-fixture.py` (Python standard library only); provenance in `history_annotated.provenance.json` |
| `joined_features.embl`, `multi_record.embl`, `multi_record.fasta`, `multi_record.fastq` | `packages/formats/scripts/make-sequence-format-fixtures.mjs`; adjacent `*.provenance.json` records |

`history_annotated.dna` is an authored legacy single-packet `0x0B` XZ/XML
specimen, not native SnapGene History. Its provenance records that boundary and
the suite keeps native `.dna` History writing disabled. No fixture here depends
on private engine modules, private documents or the original development
environment.
