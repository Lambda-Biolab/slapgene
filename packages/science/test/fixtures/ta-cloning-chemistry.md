# TA cloning chemistry note

Scope: `ta-cloning` science operation in `packages/science/src/ta-cloning.ts`.
This note records the public chemistry basis and the independent derivation of
the test fixtures and expected products; it is not derived from the handler.

## Public chemistry sources

- Thermo Fisher Scientific, _TOPO TA Cloning Kit User Guide_, Pub. no.
  MAN0000047, Rev A.0 (2014), p. 1 and p. 25:
  <https://documents.thermofisher.com/TFS-Assets/LSG/manuals/topota_man.pdf>.
  States that the supplied linearized plasmid has "Single 3'-thymidine (T)
  overhangs for TA Cloning" and that Taq polymerase "has a nontemplate-dependent
  terminal transferase activity that adds a single deoxyadenosine (A) to the 3'
  ends of PCR products."
- Thermo Fisher Scientific, _Cloning of A-tailed PCR fragments using conventional
  ligase method_:
  <https://www.thermofisher.com/us/en/home/references/protocols/cloning/ligation-protocol/cloning-of-a-tailed-pcr-fragments-using-conventional-ligase-method.html>.
  Repeats that Taq adds a single 3'-A to PCR products and the linearized vector
  has single 3'-T residues, and that proofreading polymerase removes the 3'-A
  overhang.
- Thermo Fisher Scientific, _Common Cloning Applications and Strategies_:
  <https://www.thermofisher.com/us/en/home/life-science/cloning/cloning-learning-center/invitrogen-school-of-molecular-biology/molecular-cloning/cloning/common-applications-strategies.html>.
  States that Taq has terminal transferase activity adding an extra
  deoxyadenine at the 3' end, vectors carry complementary 3' deoxythymine
  overhangs, and TA cloning cannot clone inserts directionally.
- New England Biolabs, _Molecular Cloning Technical Guide_, A-tailing section:
  <https://media.neb.com/asset/80adba78-1d3a-4697-acc0-8460b202c86d/MolCloning_Tech_Guide.pdf>.
  Describes TA cloning as stabilizing the single-base 3' adenosine extension
  produced by Taq polymerase with the complementary thymidine of the T-vector
  prior to ligation, and states the method is non-directional: "the insert can
  go into the vector in both orientations."
- SnapGene, _How to Perform TOPO Cloning: TA, Blunt-end & Directional_:
  <https://www.snapgene.com/guides/topo-cloning>.
  States that TA cloning exploits Taq polymerase adding a single deoxyadenosine
  to the 3'-end of PCR products, and that despite the single-base overhang TA
  cloning is not directional: "the insert can be ligated into the vector in
  either orientation." Its TA cloning flow also documents the both-orientation
  preview.
- Zhou, M.-Y. and Gomez-Sanchez, C. E., "Universal TA Cloning", _Curr. Issues
  Mol. Biol._ (2000) 2(1): 1-7; PubMed 11464915:
  <https://pubmed.ncbi.nlm.nih.gov/11464915/>. Review describing Taq
  non-template-dependent 3'-A addition and a linearized T-vector with single
  3'-T overhangs at both ends.

Sources accessed 2026-12-20.

## Physical-end convention

A `DnaEnd` names the protruding strand kind and its sequence read 5' to 3'
(`packages/science/src/operations/primitives.ts`). A prepared linear fragment is
`{ residues, topology: "linear", leftEnd, rightEnd }` where the ends are explicit
metadata; terminal residues are never inspected to infer an end, but a declared
3' right-end overhang protrudes on the top strand, so its base is physically the
last base of `residues` and a disagreement is refused by name rather than
silently accepted.

- T-vector: both ends are `{ kind: "3'", sequence: "T" }`; the top strand ends in
  the right 3'-T overhang base (the left 3'-T overhang is on the bottom strand).
- Insert: both ends are `{ kind: "3'", sequence: "A" }` (Taq 3'-A); the top
  strand ends in the right 3'-A overhang base.

A join is compatible when both ends share a kind and their sequences are reverse
complements, equivalently `endsCompatible(rightEnd, leftEnd)` from
`packages/science/src/cloning.ts`. `reverseComplement("T") = "A"` and
`reverseComplement("A") = "T"`, so vector-right joins insert-left and
insert-right joins vector-left to close the circle. The two joins are validated
with that shared rule, then reported with their prepared ends.

Flipping the insert to the reverse orientation is the physical opposite strand,
not a bare reverse complement of the full top-strand string: the old right 3'
overhang suffix is removed, the paired region is reverse-complemented, and the
old left bottom 3' overhang sequence becomes the new top-strand suffix.

## Independent fixture derivation

The test fixture is deliberately asymmetric so offsets, orientation and role
mix-ups are observable:

- Vector prepared residues (12 nt, starts `A` and ends with the right 3'-T
  overhang): `AACCGGTTAGCT`.
- Insert prepared residues (10 nt, starts `G` and ends with the right 3'-A
  overhang): `GATTACAGTA`.

Expected products are the exact top-strand concatenations, computed by hand
without the handler:

- Forward insert (`orientation: 1`): `vector + insert`
  = `AACCGGTTAGCTGATTACAGTA`, length 22.
- Reverse insert (`orientation: -1`): flip the insert. The paired region is
  `GATTACAGT`; its reverse complement is `ACTGTAATC`; retaining the old left
  3'-A overhang at the new right end gives `ACTGTAATCA`. Concatenate
  = `AACCGGTTAGCTACTGTAATCA`, length 22.

Coordinates are 0-based on that circular product string, which starts at the
vector's prepared 5' base:

- Vector-to-insert join: offset `12` (`vector.length`, the first inserted base),
  `leftEnd` = vector right 3'-T, `rightEnd` = insert left 3'-A.
- Closing insert-to-vector join: offset `0` (the first vector base after
  wrapping past the last product base), `leftEnd` = insert right 3'-A,
  `rightEnd` = vector left 3'-T.

Reverse orientation swaps the insert's physical left/right ends while
reverse-complementing the paired region; because both prepared insert ends are
3'-A, the reported end values stay 3'-A. Composition is `[{ fragment: 0,
orientation: 1 }, { fragment: 1, orientation: 1 }]` for the forward candidate
and `[{ fragment: 0, orientation: 1 }, { fragment: 1, orientation: -1 }]` for the
reverse candidate. Both candidates are always returned in that order.

A palindromic insert core `GAATTC` with its right 3'-A overhang is `GAATTCA`;
flipping it keeps the same residues while remaining two separately identified
products, forward then reverse.

Terminal-letter independence uses insert `TACGA` (ends with the required 3'-A
overhang): forward product `AACCGGTTAGCTTACGA` and reverse flipped insert
`CGTAA`, so product `AACCGGTTAGCTCGTAA`. The same residues with declared 3'-T
ends are refused as `science.ta-cloning.insert-end-letter`, and a vector ending
in `T` is refused as `science.ta-cloning.vector-end-letter` when its declared
ends are 3'-A. A declared 3'-T vector whose top strand does not end in T is
refused as `science.ta-cloning.terminal-end-mismatch`; an insert whose top
strand does not end in A is refused with the same code.

No bases are added, trimmed, duplicated or midpoint-inserted beyond the
prepared residues; the operation reports no homology, Tm or overlap fields and
does not use the Python `ta_gc_cloning` routine (which inspects terminal
letters, trims/adds bases and inserts at the midpoint).

## Refusal table

All refusals are `ScienceHandlerRejection` errors with `science.ta-cloning.*`
codes:

| Cause                                            | Code suffix                                           | Path                           |
| ------------------------------------------------ | ----------------------------------------------------- | ------------------------------ |
| Input count not 1                                | `input-count`                                         | `$.inputs`                     |
| Source input not DNA                             | `unsupported-molecule`                                | `$.inputs[0].molecule`         |
| Raw circular vector/insert                       | `circular-vector` / `circular-insert`                 | `$.parameters.<role>.topology` |
| Unknown topology                                 | `invalid-topology`                                    | `$.parameters.<role>.topology` |
| Empty vector/insert                              | `empty-vector` / `empty-insert`                       | `$.parameters.<role>.residues` |
| Non-ACGT vector/insert                           | `invalid-residues-vector` / `invalid-residues-insert` | `$.parameters.<role>.residues` |
| Blunt end                                        | `blunt-vector-end` / `blunt-insert-end`               | `$.parameters.<role>.<side>`   |
| 5' (wrong polarity) end                          | `vector-end-polarity` / `insert-end-polarity`         | `$.parameters.<role>.<side>`   |
| Left/right ends differ                           | `mixed-vector-ends` / `mixed-insert-ends`             | `$.parameters.<role>`          |
| Vector/insert roles swapped (A vector, T insert) | `roles-swapped`                                       | `$.parameters`                 |
| C/G (GC) overhang chemistry                      | `cross-chemistry`                                     | `$.parameters`                 |
| Wrong vector 3' letter                           | `vector-end-letter`                                   | `$.parameters.vector.leftEnd`  |
| Wrong insert 3' letter                           | `insert-end-letter`                                   | `$.parameters.insert.leftEnd`  |
| Right 3' overhang base disagrees with residues  | `terminal-end-mismatch`                               | `$.parameters.<role>.residues` |
| Join not reverse-complementary                   | `incompatible-join`                                   | joining end path               |
| Malformed parameter/output shape                 | engine `science.invalid-parameters` / output guard    | `$.parameters`                 |
