# Gateway att-site chemistry manifest

This fixture documents the frozen `att`-site chemistry used by
`packages/science/src/gateway.ts`, its public sources, and the independent
derivation used by the Gateway tests. It is a sequence manifest only: no vendor
plasmid file, vector backbone file, reverse-engineering evidence, or legacy
Python Gateway behaviour was copied. Tests use synthetic asymmetric backbones
and insert bodies built from the literals in
`packages/science/test/fixtures/gateway/chemistry.ts`.

## Public sources

1. Hartley, J. L., Temple, G. F. and Brasch, M. A. (2000), "DNA cloning using
   in vitro site-specific recombination", _Genome Research_ 10:1788-1795
   (PMC310948, https://pmc.ncbi.nlm.nih.gov/articles/PMC310948/). Defines the
   BP (`attB x attP -> attL x attR`) and LR (`attL x attR -> attB x attP`)
   recombinational cloning reactions, conservative recombination without net
   gain or loss of nucleotides, hybrid sites assembled from parental arms, the
   ~25 bp `attB` substrate, and variant-specific site pairing.
2. Thermo Fisher Scientific, _Gateway(R) Technology User Guide_,
   MAN0000282 Rev. 1.0,
   https://documents.thermofisher.com/TFS-Assets/LSG/manuals/gatewayman.pdf.
   States that recombination is conservative and proceeds through homologous
   15-bp core regions on the two sites, gives the nominal site lengths
   (`attB` 25 bp, `attP` 200 bp, `attL` 100 bp, `attR` 125 bp), documents the
   modified `attB1`/`attB2` adapter primers (`GGGGACAAGTTTGTACAAAAAAGCAGGCT`
   and `GGGGACCACTTTGTACAAGAAAGCTGGGT`), and notes that a 43-bp portion of
   `attR` is removed in Gateway destination vectors and that vector-specific
   point mutations can exist among `attP` sequences.
3. Thermo Fisher Scientific, _MultiSite Gateway(R) Pro_ user guide (public PDF
   copy at http://sekelsky.bio.unc.edu/lab/Gateway_Multisite.pdf). Documents
   variants 1-5, site orientation and the `r` (reverse-orientation) naming
   rule, the `attB1`/`attB2`/`attB3`/`attB4`/`attB5`/`attB5r`/`attB4r`/`attB3r`
   PCR primer sequences used below, strict `Bn`/`Pn` and `Ln`/`Rn` pairing,
   and the 1-4 fragment entry-clone/destination schemes.
4. Invitrogen PCT publication WO2000052027A1 and US8883988B2 (Hartley et al.),
   sequence paragraphs and Figure 9 descriptions, for the classic reference
   `attB1` (`ACAAGTTTGTACAAAAAAGCAGGCT`), `attB2`
   (`ACCCAGCTTTCTTGTACAAAGTGGT`, whose reverse complement is the manual
   `attB2` primer site), `attP1`/`attP2`, `attL1`/`attL2` and
   `attR1`/`attR2` sequences used to cross-check the arm scaffold and the
   orientation of the right-flank `attB2` site.
5. Kwan lab Tol2Kit wiki, "Att seq list" (Invitrogen Version D documentation),
   https://tol2kitkwan.genetics.utah.edu/index.php/Att_seq_list. Public list of
   `attB`/`attP`/`attL`/`attR` 1-4 sequences and shared core stretches,
   including the note that a few documentation single-base differences exist
   among published clone sequences; those were resolved against sources 2-4.
6. pydna Gateway module documentation (BSD-3-Clause),
   https://pydna-group.github.io/pydna/_modules/pydna/gateway.html. Public
   IUPAC consensus patterns for variants 1-5, used only as a cross-check that
   the arm blocks outside the core are shared across variants and that the
   variant-specific difference lies in the seven-base overlap inside the
   15-bp core.

## Frozen derivation

Conservative recombination exchanges the two arms around a 15-bp homologous
core. For each variant `v` in `1..5`:

- `attB(v) = B_left(v) + core(v) + B_right(v)`
- `attP(v) = P_left + core(v) + P_right`
- `attL(v) = P_left + core(v) + B_right(v)`
- `attR(v) = B_left(v) + core(v) + P_right`

The 15-bp cores, the variant-specific `attB` flanks and the seven-base overlap
inside each core are:

| Variant | B_left | 15-bp core | 7-bp overlap | B_right | attB length |
| ------- | ------ | ---------- | ------------ | ------- | ----------- |

| 1 | `ACAAG` | `TTTGTACAAAAAAGC` | `GTACAAA` | `AGGCT` | 25 |
| 2 | `ACCAC` | `TTTGTACAAGAAAGC` | `GTACAAG` | `TGGGT` | 25 |
| 3 | `ACAAC` | `TTTGTATAATAAAGT` | `GTATAAT` | `TG` | 22 |
| 4 | `ACAAC` | `TTTGTATAGAAAAGT` | `GTATAGA` | `TG` | 22 |
| 5 | `ACAAC` | `TTTGTATACAAAAGT` | `GTATACA` | `TG` | 22 |

The shared P arms (79 bp left, 138 bp right) are frozen from the classic
public `attP1`/`attL1`/`attR1` sequences, resolving documented vector
polymorphisms to the concrete bases shown here:

- `P_left` (79 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAAC`
- `P_right` (138 bp): `TGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`

The MultiSite manual's nominal sizes are rounded/modified: the manual also
notes a 43-bp deletion in destination `attR` cassettes and vector-specific
`attP` point mutations, so public full-length site sequences vary around the
nominal ~200/~100/~125 bp description. This slice freezes the full published
scaffold above, giving `attP(v)` = 232 bp, `attL(1..2)` = 99 bp,
`attL(3..5)` = 96 bp, and `attR(v)` = 158 bp. Variants 1 and 2 keep the
25-bp classic `attB` sites; variants 3-5 keep the 22-bp MultiSite primer sites.

## Exact canonical forward site sequences

Each line is the 5'->3' top-strand sequence for a site placed in forward
orientation (`strand = +1`); `strand = -1` uses its reverse complement. The
15-bp core starts after the canonical left arm (offset `left arm length`).

### attB

- `attB1` (25 bp): `ACAAGTTTGTACAAAAAAGCAGGCT`
- `attB2` (25 bp): `ACCACTTTGTACAAGAAAGCTGGGT`
- `attB3` (22 bp): `ACAACTTTGTATAATAAAGTTG`
- `attB4` (22 bp): `ACAACTTTGTATAGAAAAGTTG`
- `attB5` (22 bp): `ACAACTTTGTATACAAAAGTTG`

### attP

- `attP1` (232 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTACAAAAAAGCTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`
- `attP2` (232 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTACAAGAAAGCTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`
- `attP3` (232 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTATAATAAAGTTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`
- `attP4` (232 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTATAGAAAAGTTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`
- `attP5` (232 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTATACAAAAGTTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`

### attL

- `attL1` (99 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTACAAAAAAGCAGGCT`
- `attL2` (99 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTACAAGAAAGCTGGGT`
- `attL3` (96 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTATAATAAAGTTG`
- `attL4` (96 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTATAGAAAAGTTG`
- `attL5` (96 bp): `AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAACTTTGTATACAAAAGTTG`

### attR

- `attR1` (158 bp): `ACAAGTTTGTACAAAAAAGCTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`
- `attR2` (158 bp): `ACCACTTTGTACAAGAAAGCTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`
- `attR3` (158 bp): `ACAACTTTGTATAATAAAGTTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`
- `attR4` (158 bp): `ACAACTTTGTATAGAAAAGTTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`
- `attR5` (158 bp): `ACAACTTTGTATACAAAAGTTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA`

## Orientation and ordering rules

A site is not palindromic. On a declared fragment top strand, `strand = +1`
means the canonical sequence above appears in the 5'->3' direction; `strand =
-1` means its reverse complement appears. Paired recombination sites must share
the same variant, use the compatible BP (`attB`/`attP`) or LR
(`attL`/`attR`) kinds, and share the same top-strand orientation (direct
alignment). A pair whose top-strand signs differ is refused as inverted; no
inversion product is fabricated. For LR, a junction whose retained arms would
yield `attP` rather than `attB` in the expression clone is refused as inverted
or unproductive.

When two paired sites are joined in product top-strand order, the result site
uses the left parent's canonical left arm and the right parent's canonical
right arm for a `+1` pair, and the reverse-parent arm order with reverse
complement orientation for a `-1` pair. Consequently BP yields `attL` for a
`P|B` pair and `attR` for a `B|P` pair on the `+1` strand (swapped on `-1`),
which is why a MultiSite `attB5r`/`attP5r` junction produces `attR5` in the
entry clone. The authentic MultiSite entry-clone flanks exercised by the tests
are:

- 1 fragment: `attL1 ... attL2`
- 2 fragments: `attL1 ... attR5` and `attL5 ... attL2` (final
  `attB1-attB5-attB2`)
- 3 fragments: `attL1 ... attL4`, `attR4 ... attR3`, `attL3 ... attL2`
  (final `attB1-attB4-attB3-attB2`)
- 4 fragments: `attL1 ... attR5`, `attL5 ... attL4`, `attR4 ... attR3`,
  `attL3 ... attL2` (final `attB1-attB5-attB4-attB3-attB2`)

Each fragment declares two ordered sites; the first by 0-based start is the
left flank and the second the right flank. A product is circular and starts at
the 0-based start of its first result site (the host's left-site start). A
result site span is `start`/`end` half-open on the product top strand with
`coreStart`/`coreEnd` the 15-bp core; a junction `position` is the product
offset where the right parent's suffix begins, equal to the result site's
`coreEnd`.

## Independent expected-product derivation

`packages/science/test/fixtures/gateway/chemistry.ts` duplicates the literal
site strings and cores in this manifest without importing `src/gateway.ts`. Its
`oracleProduct(host, sources, resultSiteSpecs)` builds the expected circular
product by concatenating, in product order:

1. the first result-site top sequence (`siteTop(kind, variant, strand)`);
2. for each source molecule, the source body strictly between its two full
   declared site spans (`residues.slice(left.end, right.start)`);
3. the next result-site top sequence;
4. finally the host arc outside its two full sites (host residues after the
   right site's `end`, wrapping to the left site's `start`).

Tests supply the expected result-site kind, variant and strand for each
junction from the orientation rules above; the handler must match the oracle's
residues, result-site coordinates and strand, length, topology, and
composition/junction ordering. The synthetic prefix, stuffer, suffix, entry
backbone and per-fragment body strings live in `packages/science/test/gateway.test.ts`
and are arbitrary A/C/G/T sequences, not sequences copied from a vector file.
