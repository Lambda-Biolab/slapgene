import { describe, expect, it } from "vitest";

import { parseBlastJson, parseBlastXml } from "../src/index.js";

const XML = `<?xml version="1.0"?>
<!DOCTYPE BlastOutput PUBLIC "-//NCBI//NCBI BlastOutput/EN" "http://www.ncbi.nlm.nih.gov/dtd/NCBI_BlastOutput.dtd">
<BlastOutput>
  <BlastOutput_program>blastn</BlastOutput_program>
  <BlastOutput_version>BLASTN 2.16.0+</BlastOutput_version>
  <BlastOutput_db>nt</BlastOutput_db>
  <BlastOutput_iterations>
    <Iteration>
      <Iteration_iter-num>1</Iteration_iter-num>
      <Iteration_hits>
        <Hit>
          <Hit_num>1</Hit_num>
          <Hit_id>gnl|BL_ORD_ID|0</Hit_id>
          <Hit_def>Escherichia coli plasmid pUC19, complete sequence</Hit_def>
          <Hit_accession>M77789</Hit_accession>
          <Hit_len>2686</Hit_len>
          <Hit_hsps>
            <Hsp>
              <Hsp_num>1</Hsp_num>
              <Hsp_bit-score>204.6</Hsp_bit-score>
              <Hsp_score>102</Hsp_score>
              <Hsp_evalue>2e-51</Hsp_evalue>
              <Hsp_query-from>1</Hsp_query-from>
              <Hsp_query-to>100</Hsp_query-to>
              <Hsp_hit-from>1550</Hsp_hit-from>
              <Hsp_hit-to>1649</Hsp_hit-to>
              <Hsp_identity>98</Hsp_identity>
              <Hsp_positive>100</Hsp_positive>
              <Hsp_gaps>0</Hsp_gaps>
              <Hsp_align-len>100</Hsp_align-len>
              <Hsp_qseq>ACGT</Hsp_qseq>
              <Hsp_hseq>ACGT</Hsp_hseq>
            </Hsp>
            <Hsp>
              <Hsp_num>2</Hsp_num>
              <Hsp_bit-score>40.1</Hsp_bit-score>
              <Hsp_score>20</Hsp_score>
              <Hsp_evalue>0.003</Hsp_evalue>
              <Hsp_query-from>5</Hsp_query-from>
              <Hsp_query-to>24</Hsp_query-to>
              <Hsp_hit-from>10</Hsp_hit-from>
              <Hsp_hit-to>29</Hsp_hit-to>
              <Hsp_identity>19</Hsp_identity>
              <Hsp_positive>20</Hsp_positive>
              <Hsp_gaps>0</Hsp_gaps>
              <Hsp_align-len>20</Hsp_align-len>
              <Hsp_qseq>ACGT</Hsp_qseq>
              <Hsp_hseq>ACGT</Hsp_hseq>
            </Hsp>
          </Hit_hsps>
        </Hit>
      </Iteration_hits>
    </Iteration>
  </BlastOutput_iterations>
</BlastOutput>`;

const JSON_TEXT = JSON.stringify({
  BlastOutput2: [
    {
      report: {
        program: "blastn",
        version: "BLASTN 2.16.0+",
        results: {
          search: {
            query_title: "test query",
            hits: [
              {
                num: 1,
                id: "gnl|BL_ORD_ID|0",
                description: [
                  {
                    id: "gnl|BL_ORD_ID|0",
                    accession: "M77789",
                    title: "Escherichia coli plasmid pUC19, complete sequence",
                  },
                ],
                len: 2686,
                hsps: [
                  {
                    num: 1,
                    bit_score: 204.6,
                    score: 102,
                    evalue: 2e-51,
                    identity: 98,
                    align_len: 100,
                    query_from: 1,
                    query_to: 100,
                    hit_from: 1550,
                    hit_to: 1649,
                    qseq: "ACGT",
                    hseq: "ACGT",
                  },
                ],
              },
            ],
          },
        },
      },
    },
  ],
});

function mutateXml(search: string, replacement: string): string {
  if (!XML.includes(search)) throw new Error(`fixture is missing ${search}`);
  return XML.replace(search, replacement);
}

function jsonHit(index: number): Record<string, unknown> {
  return {
    id: `id${String(index)}`,
    description: [{ accession: `ACC${String(index)}`, title: "definition" }],
    len: 10,
    hsps: [
      {
        bit_score: 1,
        evalue: 1,
        identity: 1,
        align_len: 1,
        query_from: 1,
        query_to: 1,
        hit_from: 1,
        hit_to: 1,
        qseq: "A",
        hseq: "A",
      },
    ],
  };
}

function jsonReport(hitCount: number, offset: number): Record<string, unknown> {
  return {
    report: {
      program: "blastn",
      results: {
        search: {
          hits: Array.from({ length: hitCount }, (_, index) => jsonHit(offset + index)),
        },
      },
    },
  };
}

describe("BLAST result reader", () => {
  it("parses XML hits with accession, definition, scores and spans", () => {
    const parsed = parseBlastXml(XML);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.program).toBe("blastn");
    expect(parsed.value.hits).toHaveLength(2);
    const [first, second] = parsed.value.hits;
    expect(first).toMatchObject({
      accession: "M77789",
      definition: "Escherichia coli plasmid pUC19, complete sequence",
      subjectLength: 2686,
      bitScore: 204.6,
      evalue: 2e-51,
      identityPercent: 98,
      alignmentLength: 100,
      queryStart: 1,
      queryEnd: 100,
      subjectStart: 1550,
      subjectEnd: 1649,
      queryAlignment: "ACGT",
      subjectAlignment: "ACGT",
    });
    expect(second?.identityPercent).toBe(95);
  });

  it("parses the BlastOutput2 JSON envelope", () => {
    const parsed = parseBlastJson(JSON_TEXT);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.program).toBe("blastn");
    expect(parsed.value.hits).toHaveLength(1);
    expect(parsed.value.hits[0]).toMatchObject({
      accession: "M77789",
      definition: "Escherichia coli plasmid pUC19, complete sequence",
      subjectLength: 2686,
      bitScore: 204.6,
      evalue: 2e-51,
      identityPercent: 98,
      alignmentLength: 100,
      queryStart: 1,
      queryEnd: 100,
      subjectStart: 1550,
      subjectEnd: 1649,
    });
  });

  it("refuses a truncated XML payload instead of returning partial hits", () => {
    const parsed = parseBlastXml(XML.slice(0, 900));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.diagnostics[0]?.code).toBe("codec.blast.invalid");
  });

  it("refuses a non-BLAST XML root by name", () => {
    const parsed = parseBlastXml("<html><body>proxy error</body></html>");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.diagnostics[0]?.code).toBe("codec.blast.unsupported-shape");
  });

  it("refuses truncated JSON and unknown JSON envelopes", () => {
    const truncated = parseBlastJson(JSON_TEXT.slice(0, 40));
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) expect(truncated.diagnostics[0]?.code).toBe("codec.blast.invalid");

    const unknown = parseBlastJson(JSON.stringify({ results: [] }));
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.diagnostics[0]?.code).toBe("codec.blast.unsupported-shape");
    }
  });

  it("refuses a JSON hit with a missing numeric field", () => {
    const mutated = JSON.parse(JSON_TEXT) as {
      BlastOutput2: Array<{ report: { results: { search: { hits: unknown[] } } } }>;
    };
    const hits = mutated.BlastOutput2[0]?.report.results.search.hits;
    if (hits === undefined) throw new Error("fixture shape changed");
    const hit = hits[0] as { hsps: Array<Record<string, unknown>> };
    delete hit.hsps[0]?.["align_len"];
    const parsed = parseBlastJson(JSON.stringify(mutated));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.diagnostics[0]?.code).toBe("codec.blast.invalid");
  });

  it("refuses empty, hex or otherwise non-decimal XML numbers", () => {
    for (const [field, value] of [
      ["Hsp_bit-score", "204.6"],
      ["Hsp_evalue", "2e-51"],
      ["Hsp_identity", "98"],
      ["Hit_len", "2686"],
    ] as const) {
      const empty = parseBlastXml(
        mutateXml(`<${field}>${value}</${field}>`, `<${field}></${field}>`),
      );
      expect(empty.ok, `${field} empty`).toBe(false);
      if (!empty.ok) expect(empty.diagnostics[0]?.code).toBe("codec.blast.invalid");
    }
    const hex = parseBlastXml(
      mutateXml("<Hsp_identity>98</Hsp_identity>", "<Hsp_identity>0x10</Hsp_identity>"),
    );
    expect(hex.ok).toBe(false);
    if (!hex.ok) expect(hex.diagnostics[0]?.code).toBe("codec.blast.invalid");
  });

  it("refuses XML hits without a definition, HSPs or alignment text", () => {
    const noDefinition = parseBlastXml(
      mutateXml(
        "          <Hit_def>Escherichia coli plasmid pUC19, complete sequence</Hit_def>\n",
        "",
      ),
    );
    expect(noDefinition.ok).toBe(false);

    const firstHsps = /<Hit_hsps>[\s\S]*?<\/Hit_hsps>/u.exec(XML)?.[0];
    if (firstHsps === undefined) throw new Error("fixture has no Hit_hsps");
    const noHsps = parseBlastXml(mutateXml(firstHsps, "<Hit_hsps></Hit_hsps>"));
    expect(noHsps.ok).toBe(false);

    const noAlignment = parseBlastXml(mutateXml("              <Hsp_qseq>ACGT</Hsp_qseq>\n", ""));
    expect(noAlignment.ok).toBe(false);
  });

  it("refuses an XML envelope with no iteration", () => {
    const parsed = parseBlastXml(XML.replace(/<Iteration>[\s\S]*?<\/Iteration>/u, ""));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.diagnostics[0]?.code).toBe("codec.blast.invalid");
  });

  it("refuses DTD internal subsets, entity declarations and expansion payloads", () => {
    const internalEntity = XML.replace(
      "<BlastOutput>",
      '<!DOCTYPE BlastOutput [<!ENTITY acc "SPOOFED">]><BlastOutput>',
    ).replace("<Hit_accession>M77789</Hit_accession>", "<Hit_accession>&acc;</Hit_accession>");
    const entityResult = parseBlastXml(internalEntity);
    expect(entityResult.ok).toBe(false);
    if (!entityResult.ok) expect(entityResult.diagnostics[0]?.code).toBe("codec.blast.invalid");

    const externalEntity = XML.replace(
      "<BlastOutput>",
      '<!DOCTYPE BlastOutput [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><BlastOutput>',
    ).replace(
      "<Hit_def>Escherichia coli plasmid pUC19, complete sequence</Hit_def>",
      "<Hit_def>&xxe;</Hit_def>",
    );
    const externalResult = parseBlastXml(externalEntity);
    expect(externalResult.ok).toBe(false);

    const laughs = XML.replace(
      "<BlastOutput>",
      `<!DOCTYPE BlastOutput [
<!ENTITY a "AAAAAAAAAA">
<!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">
<!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">
]><BlastOutput>`,
    ).replace(
      "<Hit_def>Escherichia coli plasmid pUC19, complete sequence</Hit_def>",
      "<Hit_def>&c;</Hit_def>",
    );
    const laughsResult = parseBlastXml(laughs);
    expect(laughsResult.ok).toBe(false);
  });

  it("bounds the XML node count and rejects unterminated tag storms quickly", () => {
    const nodes = parseBlastXml("<a/>".repeat(500_001));
    expect(nodes.ok).toBe(false);
    if (!nodes.ok) expect(nodes.diagnostics[0]?.code).toBe("codec.blast.too-large");

    const storm = parseBlastXml("<a".repeat(1_000_000));
    expect(storm.ok).toBe(false);
    if (!storm.ok) expect(storm.diagnostics[0]?.code).toBe("codec.blast.invalid");
  }, 10_000);

  it("refuses deeply nested and empty BLAST JSON envelopes", () => {
    const deep = `{"BlastOutput2":${"[".repeat(200)}${"]".repeat(200)}}`;
    const deepResult = parseBlastJson(deep);
    expect(deepResult.ok).toBe(false);
    if (!deepResult.ok) expect(deepResult.diagnostics[0]?.code).toBe("codec.blast.too-large");

    const empty = parseBlastJson(JSON.stringify({ BlastOutput2: [] }));
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.diagnostics[0]?.code).toBe("codec.blast.invalid");
  });

  it("refuses JSON hits with no HSP, empty descriptions or a total hit overflow", () => {
    const noHsps = JSON.parse(JSON_TEXT) as {
      BlastOutput2: Array<{
        report: { results: { search: { hits: Array<{ hsps: unknown[] }> } } };
      }>;
    };
    const firstHit = noHsps.BlastOutput2[0]?.report.results.search.hits[0];
    if (firstHit === undefined) throw new Error("fixture shape changed");
    firstHit.hsps = [];
    const noHspsResult = parseBlastJson(JSON.stringify(noHsps));
    expect(noHspsResult.ok).toBe(false);

    const noDescription = JSON.parse(JSON_TEXT) as {
      BlastOutput2: Array<{
        report: { results: { search: { hits: Array<{ description: unknown[] }> } } };
      }>;
    };
    const describedHit = noDescription.BlastOutput2[0]?.report.results.search.hits[0];
    if (describedHit === undefined) throw new Error("fixture shape changed");
    describedHit.description = [];
    const noDescriptionResult = parseBlastJson(JSON.stringify(noDescription));
    expect(noDescriptionResult.ok).toBe(false);

    const overflow = parseBlastJson(
      JSON.stringify({
        BlastOutput2: [jsonReport(5_001, 0), jsonReport(5_001, 5_001)],
      }),
    );
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.diagnostics[0]?.code).toBe("codec.blast.invalid");
  }, 10_000);
});
