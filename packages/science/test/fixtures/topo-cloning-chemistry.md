# TOPO cloning chemistry note

Scope: the pure science contract and handlers for `topo-ta-cloning`,
`topo-blunt-cloning` and `topo-directional-cloning`. This note records the
public chemistry basis and the independent derivation of the synthetic expected
products used by `packages/science/test/topo-cloning.test.ts`.

## Public sources

Consulted on 2026-12-20:

1. Invitrogen TOPO TA Cloning Kit User Guide, Pub. no. MAN0000047, Rev A.0,
   https://documents.thermofisher.com/TFS-Assets/LSG/manuals/topota_man.pdf
2. Invitrogen pTrcHis-TOPO and pTrcHis2-TOPO manual,
   https://documents.thermofisher.com/TFS-Assets/LSG/manuals/ptrchistopo_man.pdf
   (linearized vector supplied with single 3'-thymidine overhangs; Taq adds a
   non-templated 3'-adenosine to PCR products).
3. Invitrogen TOPO PCR Cloning brochure,
   https://documents.thermofisher.com/TFS-Assets/LSG/brochures/topo-pcr-cloning-brochure.pdf
   (TA 3'-T vector with Taq 3'-A insert; blunt vectors and blunt inserts;
   directional TOPO figure with 5' CACC on the PCR product).
4. Thermo Fisher Directional TOPO Cloning resource page,
   https://www.thermofisher.com/us/en/home/life-science/cloning/topo/topo-resources/directional-topo-cloning.html
   (vector has a single-strand 5' GTGG overhang and a blunt 3' end; the CACC
   sequence in the 5' primer anneals to the overhang).
5. Thermo Fisher Directional TOPO Cloning PCR protocol,
   https://www.thermofisher.com/us/en/home/references/protocols/nucleic-acid-amplification-and-expression-profiling/pcr-protocol/directional-topo-cloning.html
   (forward primer must carry 5' CACC; CACC base pairs with the vector overhang;
   a reverse primer complementary to the overhang can produce opposite
   orientation).
6. SnapGene guide, How to Perform TOPO Cloning: TA, Blunt-end and Directional,
   https://www.snapgene.com/guides/topo-cloning (TA exploits Taq 3'-A; blunt
   inserts and blunt linearized vectors; TA and blunt are bidirectional while
   directional fixes a preferred orientation).
7. SnapGene Simulate TOPO Cloning series,
   https://www.snapgene.com/series/simulate-topo-cloning (TA and blunt output
   forward and reverse products; directional output is forward only).

The Python `topo_cloning` oracle and the old parity fixtures are not used as a
source. They infer ends from terminal letters, insert at a midpoint, append or
trim bases, double-count GTGG/CACC, and ignore declared vector ends, orientation
and provenance.

## Physical-end model

Each substrate is one explicitly prepared linear fragment:

```ts
type TopoPreparedFragment = {
  residues: string;
  topology: "linear" | "circular";
  leftEnd: DnaEnd;
  rightEnd: DnaEnd;
};
type DnaEnd = { kind: "5'" | "3'" | "blunt"; sequence: string };
```

`sequence` is read 5' to 3' on the protruding strand, matching
`packages/science/src/operations/primitives.ts`. A circular topology is admitted
by the shape guard only so the handler can refuse it with a named
`science.topo-*` rejection; raw circular molecules are never silently opened.
Terminal letters of `residues` never declare or change an end; they must only
agree with a declared right-end 3' overhang suffix on the protruding top strand
(or left-end 5' overhang prefix) so an inconsistent preparation is refused.

Two ends ligate when `endsCompatible(leftEnd, rightEnd)` holds in
`packages/science/src/cloning.ts`: the kinds match and the sequences are reverse
complements.

The product is the exact top-strand concatenation `vector.residues +
orientedInsert.residues`, circular. The top strand of a fragment carries a
right-end 3' overhang as its suffix (`residues` ends in T for the TA vector and
A for the TA insert) and carries a left-end 5' overhang as its prefix (`CACC`
for the directional insert). For the reverse insert orientation of a
non-directional mode, the physical opposite strand is used: the old right 3'
overhang suffix is stripped, the paired region is reverse-complemented, and
the old left-end 3' overhang sequence is retained at the new right end. Blunt
inserts simply reverse-complement. No overhang bases are added, trimmed or
duplicated. A forward product has `composition` entries
`{fragment: 0, orientation: 1}` (vector) and `{fragment: 1, orientation: 1}`
(insert); a reverse insert candidate uses orientation `-1`.

Each product records two validated joins in circular-offset order:

- `position = 0`: the closing join where the oriented insert right end meets the
  vector left end (`leftEnd` is the insert right end, `rightEnd` the vector left
  end).
- `position = vector.length`: the vector-to-insert join (`leftEnd` is the vector
  right end, `rightEnd` the oriented insert left end).

## Mode rules and expected products

### TA TOPO

Sources 1, 2, 3 and 6: Taq polymerase adds a non-templated 3'-A to each end of
the PCR product; the linearized TA vector carries a 3'-T overhang at both ends.
TA ligation is non-directional, so both insert orientations are candidate
products in deterministic forward-then-reverse order.

Required ends:

- vector `leftEnd` and `rightEnd`: `{ kind: "3'", sequence: "T" }`
- insert `leftEnd` and `rightEnd`: `{ kind: "3'", sequence: "A" }`

`endsCompatible({kind:"3'",sequence:"T"}, {kind:"3'",sequence:"A"})` holds
because reverse complement of `T` is `A`, and the closing join is compatible in
the same way. Blunt, 5' ends, wrong bases (including GC 3'-C/3'-G and swapped
roles), circular raw input, empty or non-ACGT residues are refused by name.

Synthetic fixture (`fixtures/topo-cloning/synthetic.ts`):

- vector 39 bp: `GCTAAGCCGTATCGATCGTAGCGTTAACCGGATCCGTAT` (starts G, ends with its right 3'-T overhang)
- insert 32 bp: `GCCTTAGGCAATGCGTACAGTTGCCATGCTAA` (starts G, ends with its right 3'-A overhang)
- forward product: `VECTOR_TA + INSERT_TA` (71 bp)
- reverse product: `VECTOR_TA + revcomp(INSERT_TA without the right A) + A` (71 bp)
- a declared 3'-T vector whose residues do not end in T, or a declared 3'-A insert whose residues do not end in A, is refused by name as `science.topo-ta-cloning.terminal-end-mismatch`

### Blunt TOPO

Sources 3 and 6: proofreading polymerases leave blunt-ended PCR products, and
blunt TOPO vectors are linearized with blunt ends. Blunt ligation is
non-directional, so both insert orientations are returned.

Required ends: all four ends are `{ kind: "blunt", sequence: "" }`. Any cohesive
end, including a TA 3'-T/3'-A pair or a 5' extension, is refused by name.

Synthetic fixture:

- vector 33 bp: `AACCGGTTACGATCGTGCTAGCTAACGTTCGGA`
- insert 31 bp: `TTGGCATCCGTAGCTTACGGAACCTGATCGT`
- forward product: `VECTOR_BLUNT + INSERT_BLUNT` (64 bp)
- reverse product: `VECTOR_BLUNT + revcomp(INSERT_BLUNT)` (64 bp)
- terminal letters are again not used: the vector ends in A and the insert ends
  in T, yet both are declared blunt and accepted only through their ends.

### Directional TOPO

Sources 4, 5 and 7: the linearized vector has a 5' single-strand overhang at one
end and a blunt end at the other, and the PCR insert carries a 5' CACC extension
at one end (from the forward primer) and is blunt at the other. CACC anneals to
the vector overhang and fixes the insert orientation; the CACC sequence remains
in the product once.

In the `DnaEnd` convention the sequence is read 5' to 3' on the protruding
strand. The insert extension is `{ kind: "5'", sequence: "CACC" }` on the top
strand, so the prepared insert residues must begin with `CACC`; a missing
prefix is refused as `science.topo-directional-cloning.terminal-end-mismatch`.
The vector overhang that pairs with it must satisfy
`reverseComplement(vector.sequence) === "CACC"`, which gives
`{ kind: "5'", sequence: "GGTG" }` (`revcomp("GGTG") == "CACC"`). The public
"GTGG" vector-overhang name is the complement read in the opposite polarity;
it is not the literal `DnaEnd.sequence` and a literal `{ kind: "5'", sequence:
"GTGG" }` is refused as a wrong overhang.

Required ends:

- vector `leftEnd`: blunt; vector `rightEnd`: `{ kind: "5'", sequence: "GGTG" }`
- insert `leftEnd`: `{ kind: "5'", sequence: "CACC" }`; insert `rightEnd`: blunt

Joins checked with `endsCompatible`:

- vector right (`5' GGTG`) with insert left (`5' CACC`): reverse complement of
  `GGTG` is `CACC`, compatible.
- insert right (blunt) with vector left (blunt): compatible.

Only the forward product is returned. A reversed insert (CACC declared at
`rightEnd`, blunt at `leftEnd`) is refused even when the residues start with
CACC, because orientation comes from the declared ends, not terminal letters. A
vector overhang on `leftEnd`, a literal `GTGG`, a missing CACC, an undeclared
all-blunt preparation, circular raw input and cross-mode TA/blunt ends are all
refused by name.

Synthetic fixture:

- vector 36 bp: `TGCAGGTACCTTGACCGTAAGTCCGATACGTTAGCG`
- insert 35 bp: `CACCATGCCGTAACGTTCAGGCATCGATGGCATAC` (begins with the 5'
  CACC extension, payload 31 bp)
- forward-only product: `VECTOR_DIRECTIONAL + INSERT_DIRECTIONAL` (71 bp)
- the expected product contains CACC exactly once (the insert's own bases) and
  contains neither GTGG nor GGTG; the vector overhang is a physical end only and
  is not appended to the sequence.

No directional PCR primer design or additional vector-end chemistry is modelled
in this lane; the contract consumes explicitly prepared fragments and records no
blocker for the directional end rules above.
