# GC cloning overhang chemistry and expected-product derivation

Independent chemistry note for the `gc-cloning` science slice. Verified on
2026-12-20 before freezing the expected ends and products. This note records
the public sources checked, the end polarity convention, the product derivation
and the refusal table. The TS handler was not used to derive any expected
chemistry or sequence in this note.

## Sources checked

1. Lucigen patent `US20080166773A1` / granted `US7723103B2`, "Vectors, kits and
   methods for cloning DNA", Google Patents
   (https://patents.google.com/patent/US20080166773A1/en and
   https://patents.google.com/patent/US7723103B2/en).
   - Abstract: vector preparations have two 3' termini whose overhang
     hybridizes to a single unpaired dGMP; the vector overhang is a single
     unpaired dCMP and the insert overhang is a single unpaired dGMP.
   - Description: the vector is "C-tailed" with a single, unpaired 3' dCMP on
     each 3' terminus, and the insert is prepared with a single, unpaired 3'
     dGMP. Non-proofreading polymerases are described as appending single 3'
     overhangs, either in PCR or by incubating blunt-ended DNA with the enzyme
     and dGTP. The examples prepare pSMARTGC HK/LK and pGC Blue by AhdI
     digestion, which leaves a single-base 3' overhang, and ligate G-tailed
     inserts.
2. SnapGene plasmid entry for Lucigen `pSMART GC LK (linearized)`
   (https://snapgene.com/plasmids/lucigen_vectors/pSMART_GC_LK_(linearized)):
   "Linearized and dephosphorylated low copy-number vector with 3'-C tails for
   transcription-free GC cloning of PCR products."
3. Lucigen pJAZZ article, Godiska et al., Nucleic Acids Research 2010,
   `PMC2847241` (https://pmc.ncbi.nlm.nih.gov/articles/PMC2847241/):
   "The pJAZZ vectors were digested with SmaI (blunt) or AhdI (3'C; overhang)
   to excise the lacZ-alpha stuffer fragment"; separately, "a single 3'G tail
   was added to the blunt DNA with PyroPhage 3173 DNA polymerase (Lucigen).
   G-tailed DNA was ligated to an AhdI digest of a pJAZZ vector."
4. Public Lucigen/GC kit descriptions found in search results, including the
   BioCat Messenger Vol. 4 2008 snippet (EconoTaq adds the 3'-G overhang and
   ligates to the complementary C overhang of the pSMART GC vector) and the
   Lucigen pSMART GC / pGC Blue kit text: "GC cloning vectors pSMART GC and
   pGC Blue contain a single 3'-C overhang, which is compatible with the single
   3'-G overhang on the inserts." The Lucigen manual `MA034`
   (`MA034-pSMART-GC-Cloning-&-Amplification-Kit.pdf`) was identified by search
   result; the old Lucigen URL now serves HTML rather than the PDF, so the
   accessible patent and SnapGene entry are the primary citations for the rule.
5. SnapGene TA and GC cloning overview
   (https://www.snapgene.com/series/simulate-ta-cloning): GC cloning uses
   complementary overhangs at a linearized vector and PCR product and is
   non-directional, with both possible insert orientations simulated.

Source finding on non-proofreading polymerases: the checked sources confirm
that the cloning-compatible insert tail is 3'-G and that it can be added by a
non-proofreading polymerase or a separate G-tailing reaction. They do not
justify treating every PCR product as exclusively G-tailed. This slice
therefore models an explicitly prepared 3'-G insert and does not predict an
A/G tail mixture or infer any tail from the terminal bases of a sequence.

## Chosen GC end rule

- Prepared linear vector: both physical ends are declared
  `{ kind: "3'", sequence: "C" }`.
- Prepared linear insert: both physical ends are declared
  `{ kind: "3'", sequence: "G" }`.
- These are GC cloning ends (vector 3'-C, insert 3'-G), not TA cloning ends
  (vector 3'-T, insert 3'-A). The rule is not derived by swapping letters in a
  TA recipe and is not inferred from terminal residue letters.
- Both fragments must be supplied as prepared linear molecules with explicit
  `leftEnd` and `rightEnd` descriptors. Circular raw input, blunt ends, wrong
  overhang polarity, wrong letters, mixed ends on one fragment, swapped
  vector/insert roles and TA-style T/A ends are refused by name.

## Polarity convention and join validation

`DnaEnd.sequence` is the single-strand overhang read 5' to 3' on the protruding
strand, matching `packages/science/src/operations/primitives.ts`. A right-end
3' overhang protrudes on the top strand, so its base is part of the prepared
top-strand residues: a vector residue string must end with C and an insert
residue string must end with G, or the handler refuses the inconsistent
preparation as `science.gc-cloning.terminal-end-mismatch`. The left-end 3'
overhang is on the bottom strand and is therefore not a top-strand prefix.

A 3'-C overhang on one end of a fragment pairs with a 3'-G overhang on the
opposing end. Join compatibility uses the existing physical-end convention
`endsCompatible(rightEnd, leftEnd)`: both ends have the same kind and
`reverseComplement(rightEnd.sequence) === leftEnd.sequence`.

- Vector right end 3'-C with insert left end 3'-G:
  `reverseComplement("C") = "G"`, compatible.
- Insert right end 3'-G with vector left end 3'-C:
  `reverseComplement("G") = "C"`, compatible.

Because both insert ends are 3'-G and both vector ends are 3'-C, the insert can
ligate in either orientation (non-directional GC cloning). Reversing the insert
is the physical opposite strand: swap its ends, strip the old right-end 3'-G
overhang from the top strand, reverse-complement the paired region, and retain
the old left-end bottom 3'-G overhang sequence as the new top-strand suffix.
The descriptor remains a 3'-G end because flipping a physical overhang does not
change its kind or protruding-strand read.

## Expected-product derivation

The product is the exact 5' to 3' top-strand concatenation of the prepared
residues. No base is trimmed, duplicated, guessed or inserted at a midpoint, and
no overhang base is added beyond the residues already present in the prepared
fragments.

- Forward candidate: `vector.residues + insert.residues`, composition
  `[{ fragment: 0, orientation: 1 }, { fragment: 1, orientation: 1 }]`.
- Reverse candidate: `vector.residues + flipped(insert.residues)`, where
  `flipped(insert) = reverseComplement(insert without its right 3'-G suffix) + G`,
  composition
  `[{ fragment: 0, orientation: 1 }, { fragment: 1, orientation: -1 }]`.
- Both candidates are circular with `length` equal to the sum of the prepared
  fragment lengths. They are reported deterministically in the order forward,
  then reverse, even when the insert core is symmetric or palindromic and the
  two residue strings are identical.

Junction offsets are 0-based product positions at which the right-hand
fragment of the join begins:

- Closing join: offset `0`, joining the oriented insert right end to the
  vector left end (`closing: true`).
- Insertion join: offset `vector.residues.length`, joining the vector right
  end to the oriented insert left end (`closing: false`).

Each junction descriptor carries `leftEnd` (the right end of the fragment left
of the join), `rightEnd` (the left end of the fragment right of the join) and
`closing`, using only the validated declared ends.

Worked synthetic example:

- Vector residues: `AACCGGTTACGTC` (13 bases, ends with right 3'-C), both ends 3'-C.
- Insert residues: `GGCATTACAGCG` (12 bases, ends with right 3'-G), both ends 3'-G.
- Forward product: `AACCGGTTACGTCGGCATTACAGCG`, length 25, insertion junction
  offset 13.
- Reverse-complement the insert paired region `GGCATTACAGC` to
  `GCTGTAATGCC`, retain the old left 3'-G suffix, flip to `GCTGTAATGCCG`.
  Reverse product: `AACCGGTTACGTCGCTGTAATGCCG`, length 25, insertion junction
  offset 13, composition insert orientation -1.

## Refusal table

Every handler refusal is a `ScienceHandlerRejection` with a
`science.gc-cloning.*` code and a JSON path.

| Code                                       | Condition                                                        | Path                                                             |
| ------------------------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ---------- |
| `science.gc-cloning.input-count`           | Source input count is not exactly one                            | `$.inputs`                                                       |
| `science.gc-cloning.unsupported-molecule`  | Source input is not DNA                                          | `$.inputs[0].molecule`                                           |
| `science.gc-cloning.circular-input`        | Vector or insert topology is not linear                          | `$.parameters.vector.topology` or `$.parameters.insert.topology` |
| `science.gc-cloning.empty-sequence`        | Residues are empty after uppercasing                             | `$.parameters.<role>.residues`                                   |
| `science.gc-cloning.non-acgt-residue`      | Residues contain a character outside A/C/G/T                     | `$.parameters.<role>.residues`                                   |
| `science.gc-cloning.blunt-end`             | Any declared end is blunt                                        | `$.parameters.<role>.<leftEnd                                    | rightEnd>` |
| `science.gc-cloning.wrong-end-polarity`    | Any declared cohesive end is 5' rather than 3'                   | `$.parameters.<role>.<leftEnd                                    | rightEnd>` |
| `science.gc-cloning.invalid-end-sequence`  | A cohesive end sequence is empty or not A/C/G/T                  | `$.parameters.<role>.<leftEnd                                    | rightEnd>` |
| `science.gc-cloning.wrong-overhang-length` | A 3' end sequence is not a single base                           | `$.parameters.<role>.<leftEnd                                    | rightEnd>` |
| `science.gc-cloning.mixed-chemistry`       | The two ends of one fragment have different bases                | `$.parameters.vector` or `$.parameters.insert`                   |
| `science.gc-cloning.swapped-roles`         | Vector has 3'-G ends and insert has 3'-C ends                    | `$.parameters`                                                   |
| `science.gc-cloning.cross-chemistry`       | Ends are TA-style 3'-T vector / 3'-A insert (either orientation) | `$.parameters`                                                   |
| `science.gc-cloning.wrong-vector-end`      | Vector ends are not both 3'-C                                    | `$.parameters.vector.leftEnd`                                    |
| `science.gc-cloning.wrong-insert-end`      | Insert ends are not both 3'-G                                    | `$.parameters.insert.leftEnd`                                    |
| `science.gc-cloning.terminal-end-mismatch` | Right-end 3' overhang base disagrees with residues               | `$.parameters.<role>.residues`                                   |
| `science.gc-cloning.incompatible-ends`     | A validated join fails `endsCompatible`                          | `$.parameters`                                                   |

Malformed parameter objects fail the strict `gcCloningSpec` parameter guard
before the handler runs and surface as the engine's
`science.invalid-parameters` diagnostic.
