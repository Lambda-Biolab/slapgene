# Offline remote-response fixtures (R6c-3)

**Capture status: representative samples, not network captures.** This slice ran
on a machine where the test and build contract forbids network access, so no
fixture below was downloaded. Each file was authored on 2026-11-12 from the
public response schema named in its row, with a deliberately small payload. No
credentials, cookies, personal data or real submitter identity are present.
Every value is plausible but does not reproduce a specific live query, and the
HTTP status is therefore "not captured".

`manifest.json` records the exact bytes and SHA-256 of each file. The unit test
`apps/desktop/test/unit/remote-fixtures.test.ts` recomputes them and fails on
drift, and checks that each hash in this table matches.

| Fixture | Operation and expected request URL | HTTP status | Source of the shape | SHA-256 |
|---|---|---|---|---|
| `blast-result.xml` | `blast-results` (`format: "xml"`), `https://blast.ncbi.nlm.nih.gov/Blast.cgi?CMD=Get&FORMAT_TYPE=XML&RID=...` | not captured | NCBI BLAST `BlastOutput` XML DTD (`NCBI_BlastOutput.dtd`) | `b044a16b5d579d95ab3f9119be8163b4fa6eabcbf184a0bdef4192524be6594e` |
| `blast-result.json` | `blast-results` (`format: "json"`), `https://blast.ncbi.nlm.nih.gov/Blast.cgi?CMD=Get&FORMAT_TYPE=JSON&RID=...` | not captured | NCBI BLAST outfmt 13 `BlastOutput2` JSON envelope | `59a2de3f324bd81b13b886af47ec5e72bcc5c1da4963ebbeffb549ec4391234e` |
| `ncbi-efetch-nuccore.gb` | `ncbi-efetch` (`database: "nuccore"`, `format: "genbank"`), `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=nuccore&id=...&rettype=gbwithparts&retmode=text` | not captured | GenBank flat-file specification, `LOCUS`/`FEATURES`/`ORIGIN` layout | `d41e72eabb116b157b5d7f245efa5801bfb20c9b45f50e4f496ed61a6fb7896c` |
| `ncbi-efetch-nuccore.embl` | `ncbi-efetch` (`database: "nuccore"`, `format: "embl"`), same efetch URL with `rettype=embl` | not captured | EMBL flat-file specification, `ID`/`FT`/`SQ` layout | `c99babfcea76035b073d04851ff42aba3762d923e7723ce570663169f5723361` |
| `ensembl-sequence.fasta` | `ensembl-sequence`, `https://rest.ensembl.org/sequence/id/...?content-type=text/x-fasta` | not captured | Ensembl REST `sequence/id` FASTA response | `911ee460afb1a8c4ac0326aecc2030fc2b839cc5b7903aa5f7121a65bb3f07eb` |
| `addgene-plasmid.gbk` | `addgene-sequence`, `https://rest.addgene.org/plasmid/....gbk` | not captured | Addgene REST `.gbk` download, GenBank flat-file layout | `9f412dcb89d724e5db742e9ed135b907c4e9c7970c1cb32e29c0d3cfe23492c3` |

Shared content: a 120 bp circular DNA molecule (`pOpenGene-Reporter` /
`REPRESENTATIVE` / `ENST00000646891.1` depending on the file) with one `CDS`
feature at 1..90. The BLAST files describe two hits against a 2,686 bp subject.

When replacing these with real captures, keep the file name, update
`manifest.json` and the hash column here, and record the capture date, exact
URL, HTTP status and content type.
