/**
 * testing file for the snapgene parser, which should be able to handle multiple sequences in the same file, comments, and any other sort of vaild snapgene format
 */
import snapgeneToJson from "../src/snapgeneToJson";

import path from "path";
import fs from "fs";
import * as chai from "chai";
import chaiSubset from "chai-subset";
chai.use(require("chai-things"));
chai.use(chaiSubset);
chai.should();

describe("snapgene file parser", function () {
  it(`snapgene protein file should parse correctly`, async () => {
    const fileObj = fs.readFileSync(
      path.join(__dirname, "./testData/prot/3DHZ_B.prot")
    );

    const result = await snapgeneToJson(fileObj, {
      fileName: "3DHZ_B.prot"
    });
    result[0].parsedSequence.isProtein.should.equal(true);
    result[0].parsedSequence.features.should.containSubset([
      {
        name: "source",
        type: "source",
        strand: 1,
        start: 0,
        end: 986
      },
      {
        name: "helix 14",
        type: "SecStr",
        strand: 1,
        start: 12,
        end: 35
      },
      {
        name: "dimer interface [polypeptide binding]",
        type: "Site",
        locations: [
          {
            start: 54,
            end: 56
          },
          {
            start: 87,
            end: 89
          },
          {
            start: 108,
            end: 110
          },
          {
            start: 303,
            end: 308
          },
          {
            start: 315,
            end: 317
          },
          {
            start: 324,
            end: 329
          },
          {
            start: 336,
            end: 338
          },
          {
            start: 345,
            end: 347
          },
          {
            start: 393,
            end: 398
          },
          {
            start: 405,
            end: 407
          }
        ],
        strand: 1,
        start: 54,
        end: 407
      }
    ]);
    result[0].parsedSequence.sequence.should.equal(
      `msneydeyianhtdpvkainwnvipdekdlevwdrltgnfwlpekipvsndiqswnkmtpqeqlatmrvftgltlldtiqgtvgaisllpdaetmheeavytniafmesvhaksysnifmtlastpqineafrwseenenlqrkakiimsyyngddplkkkvastllesflfysgfylpmylssrakltntadiirliirdesvhgyyigykyqqgvkklseaeqeeykaytfdlmydlyeneieytediyddlgwtedvkrflrynankalnnlgyeglfptdetkvspailsslspnadenhdffsgsgssyvigkaedttdddwdf`
    );
    // result[0].parsedSequence.description.should.equal("");
  });
  it(`snapgene protein file should parse correctly`, async () => {
    const fileObj = fs.readFileSync(
      path.join(__dirname, "./testData/prot/ADH67109.prot")
    );

    const result = await snapgeneToJson(fileObj, {
      fileName: "ADH67109.prot"
    });
    result[0].parsedSequence.isProtein.should.equal(true);
    result[0].parsedSequence.sequence.should.equal(
      `msapiaarsartafrplpagtrhlvrlslrrdrvlvtvwlavtvgialggavsadatyptpearqerweqlqsvpmfalfqsrafaasaealvaqqafaaatmcaalgavllvvrgtrteeasgrsellggaplgrhaglagaltvalgsaavlaaviaagllalglpvagsvalalvtaaaagvgaglaavsvqctarpgaaaglalgafyvmhmvrgtgaaagggalwltwavpngwlenvrpfaderwwallpvlawialtvgaafalaerrdlgfalfsrrggpvraarwlrsvpalvwrlhrgsvlvwaaalavmglamgrtgaqamaeyadmpwvramaaelgvepadtffvyvvfafvfpvaahavltalcvraeenagtgelllagptgrtawalahaataftapvvllaalgvavglgaglggervwfdvgrftaltlslapavwvvvavtllaygtvpracaavgwgflalgilteiavkvnlvpdavftlvspfahvnpyyrrtwasypllaalaavltavglwalrrrdlpa`
    );
    // result[0].parsedSequence.description.should.equal("");
  });
  const SYNTHETIC_SEQUENCE = "ggatcgggggaacctgcggatactcattctggggacatacaccccaaggacatggcaccggttaaagcccgccttcctttggaccgcactcagctatggatgatgaatgatacgaagaatgcagaaacttttagcacatacccactttgggtgactcaataccgctgcacccttcgtggtgagctggaacatagacccacgaaactaataagggatgttattgtatgaatggaaaaacgctacacgagaatcgttgtaatgaatgacccgcaactgcgtagagggtcgatcattggcgacgggtcgagtcattgatactatggctacaacatgtggtggtaaggacatggtccggctaaccgcccaacggatttatcaatcatccacggaatgagcagctggatgtgaccttctgcgaagccttttccttgcgcggcatgagttcgactggtgtgtgagacgatgaaaggtgactaacttctcgcctgagactctaatcgctacttcaacctagtggtcgaggggtttctgttttgccgcaccacatcgataggccttctgttcaccggcgaggaccaagtcgggggtctctacacgaaa";
  it(`the description should not include <html><body> text (we should remove it if we see it)`, async () => {
    const fileObj = fs.readFileSync(
      path.join(__dirname, "./testData/dna/synthetic_notes_vector.dna")
    );

    const result = await snapgeneToJson(fileObj, {
      fileName: "synthetic_notes_vector.dna"
    });

    result[0].parsedSequence.description.should.equal(
      "Authored synthetic notes vector for property round-trip tests."
    );
  });
  it(`an invalid file should return an unsuccessful response`, async () => {
    console.info(
      `^^^^^^^^^^^^^^^^^^^^^^^THIS SHOULD FAIL!! ^^^^^^^^^^^^^^^^^^^^^^^`
    );
    const results = await snapgeneToJson(
      { zoink: "berg" },
      {
        fileName: "synthetic_forward_linear.dna"
      }
    );
    results[0].success.should.equal(false);
    console.info(
      `^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^`
    );
  });
  it("linear dna w/feature on forward strand", async function () {
    const fileObj = fs.readFileSync(
      path.join(__dirname, "./testData/dna/synthetic_forward_linear.dna")
    );
    const result = await snapgeneToJson(fileObj, {
      fileName: "synthetic_forward_linear.dna"
    });

    result[0].parsedSequence.name.should.equal("synthetic_forward_linear");
    result[0].parsedSequence.circular.should.equal(false);
    result[0].parsedSequence.sequence.toLowerCase().should.equal(SYNTHETIC_SEQUENCE);
    result[0].parsedSequence.features.should.containSubset([
      {
        // we're returning 0-based
        start: 399,
        end: 499,
        name: "fwdFeature"
      }
    ]);
  });
  it("circular dna w/feature on forward strand", async function () {
    const fileObj = fs.readFileSync(
      path.join(__dirname, "./testData/dna/synthetic_forward_circular.dna")
    );
    const result = await snapgeneToJson(fileObj, {
      fileName: "synthetic_forward_circular.dna"
    });

    result[0].parsedSequence.name.should.equal("synthetic_forward_circular");
    result[0].parsedSequence.circular.should.equal(true);
    result[0].parsedSequence.sequence.toLowerCase().should.equal(SYNTHETIC_SEQUENCE);
    result[0].parsedSequence.features.should.containSubset([
      {
        start: 299,
        end: 399,
        name: "fwdFeature"
      }
    ]);
  });
  it("linear dna w/feature on reverse strand", async function () {
    const fileObj = fs.readFileSync(
      path.join(__dirname, "./testData/dna/synthetic_reverse_linear.dna")
    );
    const result = await snapgeneToJson(fileObj, {
      fileName: "synthetic_reverse_linear.dna"
    });

    result[0].parsedSequence.name.should.equal("synthetic_reverse_linear");
    result[0].parsedSequence.circular.should.equal(false);
    result[0].parsedSequence.sequence.toLowerCase().should.equal(SYNTHETIC_SEQUENCE);
    result[0].parsedSequence.features.should.containSubset([
      {
        // complement(600..699)
        start: 599,
        end: 699,
        name: "revFeature"
      }
    ]);
  });
  it("circular dna w/feature on reverse strand", async function () {
    const fileObj = fs.readFileSync(
      path.join(__dirname, "./testData/dna/synthetic_reverse_circular.dna")
    );
    const result = await snapgeneToJson(fileObj, {
      fileName: "synthetic_reverse_circular.dna"
    });

    result[0].parsedSequence.name.should.equal("synthetic_reverse_circular");
    result[0].parsedSequence.circular.should.equal(true);
    result[0].parsedSequence.sequence.toLowerCase().should.equal(SYNTHETIC_SEQUENCE);
    result[0].parsedSequence.features.should.containSubset([
      {
        // complement(500..599)
        start: 499,
        end: 599,
        name: "revFeature",
        arrowheadType: "BOTTOM",
        strand: -1
      }
    ]);
  });
  it("circular dna w/features on both strands", async function () {
    const fileObj = fs.readFileSync(
      path.join(__dirname, "./testData/dna/synthetic_both_strands.dna")
    );
    const result = await snapgeneToJson(fileObj, {
      fileName: "synthetic_both_strands.dna"
    });
    result[0].parsedSequence.name.should.equal("synthetic_both_strands");
    result[0].parsedSequence.circular.should.equal(true);
    result[0].parsedSequence.sequence.toLowerCase().should.equal(SYNTHETIC_SEQUENCE);
    result[0].parsedSequence.features.should.containSubset([
      {
        end: 199,
        name: "reverseFeature",
        start: 99,
        strand: -1,
        type: "CDS",
        arrowheadType: "BOTTOM"
      },
      {
        end: 59,
        name: "forwardFeature",
        start: 9,
        strand: 1,
        type: "misc_feature",
        arrowheadType: "NONE"
      }
    ]);
  });
  it("should parse colors correctly from synthetic_colors.dna", async function () {
    const fileObj = fs.readFileSync(
      path.join(__dirname, "./testData/dna/synthetic_colors.dna")
    );
    const result = await snapgeneToJson(fileObj, {
      fileName: "synthetic_colors.dna"
    });
    result[0].parsedSequence.features.should.containSubset([
      {
        name: "Synthetic Green",
        color: "#00FF00"
      },
      {
        name: "Synthetic Red",
        color: "#FF0000"
      }
    ]);
  });
});
