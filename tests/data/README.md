# Test data fixtures

Real-world sequence fixtures for end-to-end workflow tests (cloning, PCR,
assembly) that the synthetic in-test sequences cannot exercise faithfully.

## Provenance (clean-room)

These are **public-domain reference sequences** retrieved from NCBI GenBank.
They predate and are independent of any SnapGene curated database. They are
*not* derived from SnapGene assets.

| File | Construct | NCBI accession | Length | Topology |
|------|-----------|----------------|--------|----------|
| `pUC19.gb` | Cloning vector pUC19c | `L09137.2` (a.k.a. X02514) | 2686 bp | circular |

To refresh a fixture from its public accession, fetch it from NCBI E-utilities:

```sh
curl -fsSL "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=nuccore&id=L09137.2&rettype=gb&retmode=text" \
  -o tests/data/pUC19.gb
```
