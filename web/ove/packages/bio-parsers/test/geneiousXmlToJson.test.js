import geneiousXmlToJson from "../src/geneiousXmlToJson";
import anyToJson from "../src/anyToJson";
import path from "path";
import fs from "fs";
import * as chai from "chai";
import chaiSubset from "chai-subset";
chai.use(chaiSubset);
chai.use(require("chai-things"));
chai.should();

describe("geneiousXmlToJson", function () {
  it("should parse an geneious xml file to our json representation correctly", async function () {
    const string = fs.readFileSync(
      path.join(__dirname, "./testData/geneious/synthetic_vector.geneious"),
      "utf8"
    );
    const result = await geneiousXmlToJson(string);

    result[0].parsedSequence.name.should.equal("synthetic_geneious_plain");
    result[0].parsedSequence.circular.should.equal(true);
    result[0].parsedSequence.features.length.should.equal(4);
    result[0].parsedSequence.features.should.containSubset([
      {
        end: 89,
        name: "marker CDS",
        start: 0,
        strand: 1,
        type: "CDS"
      },
      {
        end: 179,
        name: "split feature",
        start: 100,
        strand: 1,
        type: "misc_feature",
        locations: [
          {
            start: 100,
            end: 129
          },
          {
            start: 150,
            end: 179
          }
        ]
      },
      {
        arrowheadType: "NONE",
        end: 239,
        name: "blunt marker",
        start: 230,
        strand: -1,
        type: "misc_feature"
      }
    ]);
    result[0].parsedSequence.sequence.length.should.equal(240);
  });
  it("anyToJson should parse a plain geneious XML file", async function () {
    const string = fs.readFileSync(
      path.join(__dirname, "./testData/geneious/synthetic_vector.geneious")
    );
    const result = await anyToJson(string, {
      fileName: "synthetic_vector.geneious"
    });

    result[0].parsedSequence.name.should.equal("synthetic_geneious_plain");
    result[0].parsedSequence.circular.should.equal(true);
    result[0].parsedSequence.features.length.should.equal(4);
  });
  it("should parse a zipped geneious xml file to our json representation correctly", async function () {
    const string = fs.readFileSync(
      path.join(__dirname, "./testData/geneious/synthetic_zipped.geneious")
    );
    const result = await anyToJson(string, {
      fileName: "synthetic_zipped.geneious"
    });

    result[0].parsedSequence.name.should.equal(
      "synthetic_geneious_zipped"
    );
    result[0].parsedSequence.circular.should.equal(false);
    result[0].parsedSequence.features.length.should.equal(2);
    result[0].parsedSequence.sequence.length.should.equal(120);
  });
  it("should parse a multi-document geneious xml file, keeping the sequence document", async function () {
    const string = fs.readFileSync(
      path.join(__dirname, "./testData/geneious/synthetic_multi.geneious")
    );
    const result = await anyToJson(string, {
      fileName: "synthetic_multi.geneious"
    });

    result[0].parsedSequence.name.should.equal(
      "synthetic_geneious_multi"
    );
    result[0].parsedSequence.circular.should.equal(true);
    result[0].parsedSequence.features.length.should.equal(4);
    result[0].parsedSequence.sequence.length.should.equal(180);
  });
  it("should return an error (not throw an error) when trying to parse a genbank string", async function () {
    const string = fs.readFileSync(
      path.join(__dirname, "./testData/genbank/genbankThatBrokeSbolImport.gb"),
      "utf8"
    );
    const results = await geneiousXmlToJson(string);
    results[0].success.should.equal(false);
  });
});
