import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  buildRemoteRequest,
  type RemoteExpectation,
  type RemoteRequest,
} from "../../src/main/remote-protocol";
import {
  createRemoteClient,
  type RemoteResponse,
  type RemoteTransport,
  type RemoteTransportRequestOptions,
  type RemoteTransportResponse,
} from "../../src/main/remote-client";

const FIXTURES = new URL("../fixtures/remote/", import.meta.url);

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(name, FIXTURES)));
}

class FakeTransport implements RemoteTransport {
  readonly calls: RemoteRequest[] = [];
  readonly options: RemoteTransportRequestOptions[] = [];
  readonly handler: (request: RemoteRequest) => Promise<RemoteTransportResponse>;

  constructor(handler: (request: RemoteRequest) => Promise<RemoteTransportResponse>) {
    this.handler = handler;
  }

  async send(
    request: RemoteRequest,
    options: RemoteTransportRequestOptions,
  ): Promise<RemoteTransportResponse> {
    this.calls.push(request);
    this.options.push(options);
    return this.handler(request);
  }
}

function response(body: Uint8Array, contentType: string, status = 200): RemoteTransportResponse {
  return {
    status,
    headers: { "content-type": contentType },
    body,
  };
}

function client(
  transport: RemoteTransport,
  overrides: {
    readonly timeoutMs?: number;
    readonly maxResponseBytes?: number;
  } = {},
) {
  let counter = 0;
  return createRemoteClient({
    transport,
    ids: {
      documentId: () => {
        counter += 1;
        return `remote_doc_${String(counter)}`;
      },
    },
    ...overrides,
  });
}

function mustBuild(payload: unknown): {
  readonly request: RemoteRequest;
  readonly expectation: RemoteExpectation;
} {
  const built = buildRemoteRequest(payload);
  if (!built.ok) throw new Error(`payload was refused: ${built.message}`);
  return built;
}

function expectRefusal(result: RemoteResponse, code: string): void {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.code).toBe(code);
}

describe("remote client authorization", () => {
  it("makes no request when the operation is never invoked", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("ensembl-sequence.fasta"), "text/x-fasta"),
    );
    client(transport);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(transport.calls).toHaveLength(0);
  });

  it("refuses a host outside the allowlist before the transport is called", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("ensembl-sequence.fasta"), "text/x-fasta"),
    );
    const remote = client(transport);
    const built = mustBuild({ operation: "ensembl-sequence", stableId: "ENST00000646891" });
    const tampered: RemoteRequest = Object.freeze({
      ...built.request,
      url: "https://malicious.example/sequence/id/ENST00000646891",
    });
    const result = await remote.fetchRemote(tampered, built.expectation);
    expectRefusal(result, "host-not-allowed");
    expect(transport.calls).toHaveLength(0);
    if (!result.ok) expect(result.request?.target).toBe("ENST00000646891");
  });

  it("refuses a non-https URL and a credentialed URL before transport", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("ensembl-sequence.fasta"), "text/x-fasta"),
    );
    const remote = client(transport);
    const built = mustBuild({ operation: "ensembl-sequence", stableId: "ENST00000646891" });
    const plain = await remote.fetchRemote(
      { ...built.request, url: built.request.url.replace("https:", "http:") },
      built.expectation,
    );
    expectRefusal(plain, "protocol-not-allowed");
    const credentialed = await remote.fetchRemote(
      { ...built.request, url: "https://user:secret@rest.ensembl.org/sequence/id/ENST00000646891" },
      built.expectation,
    );
    expectRefusal(credentialed, "host-not-allowed");
    expect(transport.calls).toHaveLength(0);
  });

  it("refuses an invalid or extended payload without calling transport", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("ensembl-sequence.fasta"), "text/x-fasta"),
    );
    const remote = client(transport);
    expectRefusal(
      await remote.lookup({ operation: "blast-results", rid: "../etc/passwd", format: "xml" }),
      "invalid-payload",
    );
    expectRefusal(
      await remote.lookup({
        operation: "ensembl-sequence",
        stableId: "ENST00000646891",
        headers: { Accept: "*/*" },
      }),
      "invalid-payload",
    );
    expect(transport.calls).toHaveLength(0);
  });

  it("builds a protein efetch request with the GenPept rettype", () => {
    const built = mustBuild({
      operation: "ncbi-efetch",
      database: "protein",
      id: "NP_000001.1",
      format: "genbank",
    });
    expect(built.request.url).toContain("db=protein");
    expect(built.request.url).toContain("rettype=gp");
    expect(built.request.url).not.toContain("gbwithparts");
  });
});

describe("remote client failure paths", () => {
  it("refuses a timeout by name and aborts the transport signal", async () => {
    const transport = new FakeTransport(
      async () => new Promise<RemoteTransportResponse>(() => undefined),
    );
    const remote = client(transport, { timeoutMs: 5 });
    const result = await remote.lookup({
      operation: "ensembl-sequence",
      stableId: "ENST00000646891",
    });
    expectRefusal(result, "timeout");
    expect(transport.calls).toHaveLength(1);
    expect(transport.options[0]?.signal.aborted).toBe(true);
  });

  it("refuses an oversized body by name", async () => {
    const transport = new FakeTransport(async () => response(new Uint8Array(11), "text/x-fasta"));
    const remote = client(transport, { maxResponseBytes: 10 });
    expectRefusal(
      await remote.lookup({ operation: "ensembl-sequence", stableId: "ENST00000646891" }),
      "response-too-large",
    );
  });

  it("refuses an unexpected content type by name", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("ensembl-sequence.fasta"), "text/html"),
    );
    const remote = client(transport);
    expectRefusal(
      await remote.lookup({ operation: "ensembl-sequence", stableId: "ENST00000646891" }),
      "content-type-rejected",
    );
  });

  it("refuses a redirect by name and does not follow it", async () => {
    const transport = new FakeTransport(async () => ({
      status: 302,
      headers: { location: "https://evil.example/steal", "content-type": "text/plain" },
      body: new Uint8Array(),
    }));
    const remote = client(transport);
    const result = await remote.lookup({ operation: "addgene-sequence", plasmidId: 12345 });
    expectRefusal(result, "redirect-refused");
    expect(transport.calls).toHaveLength(1);
    if (!result.ok) expect(result.message).toContain("302");
  });

  it("refuses a non-2xx status and a transport failure by name, without retrying", async () => {
    const failing = new FakeTransport(async () => response(new Uint8Array(), "text/plain", 503));
    const remote = client(failing);
    expectRefusal(
      await remote.lookup({ operation: "addgene-sequence", plasmidId: 12345 }),
      "http-status",
    );
    expect(failing.calls).toHaveLength(1);

    const broken = new FakeTransport(async () => {
      throw new Error("ECONNRESET");
    });
    expectRefusal(
      await client(broken).lookup({ operation: "addgene-sequence", plasmidId: 12345 }),
      "network-error",
    );
    expect(broken.calls).toHaveLength(1);
  });

  it("refuses truncated XML, unknown JSON and non-UTF-8 bodies by name", async () => {
    const truncated = new FakeTransport(async () =>
      response(fixture("blast-result.xml").slice(0, 800), "text/xml"),
    );
    expectRefusal(
      await client(truncated).lookup({
        operation: "blast-results",
        rid: "representative1",
        format: "xml",
      }),
      "invalid-response",
    );

    const unknown = new FakeTransport(async () =>
      response(new TextEncoder().encode('{"results":[]}'), "application/json"),
    );
    expectRefusal(
      await client(unknown).lookup({
        operation: "blast-results",
        rid: "representative1",
        format: "json",
      }),
      "unsupported-response",
    );

    const binary = new FakeTransport(async () =>
      response(new Uint8Array([0xff, 0xfe, 0xff]), "text/plain"),
    );
    expectRefusal(
      await client(binary).lookup({ operation: "addgene-sequence", plasmidId: 12345 }),
      "invalid-response",
    );
  });
});

describe("remote client successful parsing", () => {
  it("parses BLAST XML into typed hits", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("blast-result.xml"), "text/xml; charset=utf-8"),
    );
    const result = await client(transport).lookup({
      operation: "blast-results",
      rid: "representative1",
      format: "xml",
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.result.kind !== "blast-hits") return;
    expect(result.result.program).toBe("blastn");
    expect(result.result.hits).toHaveLength(2);
    expect(result.result.hits[0]).toMatchObject({
      accession: "representative_blast",
      subjectLength: 2686,
      bitScore: 221.9,
      evalue: 4e-56,
      identityPercent: 100,
      alignmentLength: 120,
      queryStart: 1,
      queryEnd: 120,
      subjectStart: 1540,
      subjectEnd: 1659,
    });
    expect(result.result.hits[1]?.identityPercent).toBe(90);
    expect(result.request.headers.Accept).toBe("application/xml");
    expect(result.request.body).toBeNull();
    expect(result.request.url).toBe(
      "https://blast.ncbi.nlm.nih.gov/Blast.cgi?CMD=Get&FORMAT_TYPE=XML&RID=representative1",
    );
  });

  it("parses BLAST JSON into typed hits", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("blast-result.json"), "application/json"),
    );
    const result = await client(transport).lookup({
      operation: "blast-results",
      rid: "representative1",
      format: "json",
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.result.kind !== "blast-hits") return;
    expect(result.result.hits).toHaveLength(2);
    expect(result.result.hits[0]?.accession).toBe("representative_blast");
  });

  it("parses GenBank efetch text through the existing codec", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("ncbi-efetch-nuccore.gb"), "text/plain"),
    );
    const result = await client(transport).lookup({
      operation: "ncbi-efetch",
      database: "nuccore",
      id: "representative_ncbi",
      format: "genbank",
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.result.kind !== "document") return;
    expect(result.result.document.residues).toHaveLength(120);
    expect(result.result.document.molecule).toBe("dna");
    expect(result.result.document.topology).toBe("circular");
    expect(result.result.document.features.some((feature) => feature.type === "CDS")).toBe(true);
  });

  it("parses EMBL efetch text through the existing codec", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("ncbi-efetch-nuccore.embl"), "chemical/seq-na-embl"),
    );
    const result = await client(transport).lookup({
      operation: "ncbi-efetch",
      database: "nuccore",
      id: "representative_embl",
      format: "embl",
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.result.kind !== "document") return;
    expect(result.result.document.residues).toHaveLength(120);
    expect(result.result.document.features.some((feature) => feature.type === "CDS")).toBe(true);
  });

  it("parses an Ensembl FASTA response into a document", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("ensembl-sequence.fasta"), "text/x-fasta"),
    );
    const result = await client(transport).lookup({
      operation: "ensembl-sequence",
      stableId: "ENST00000646891.1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.result.kind !== "document") return;
    expect(result.result.document.name).toBe("ENST00000646891.1");
    expect(result.result.document.molecule).toBe("dna");
    expect(result.result.document.residues).toHaveLength(120);
  });

  it("parses an Addgene GenBank response into a document", async () => {
    const transport = new FakeTransport(async () =>
      response(fixture("addgene-plasmid.gbk"), "text/plain"),
    );
    const result = await client(transport).lookup({
      operation: "addgene-sequence",
      plasmidId: 12345,
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.result.kind !== "document") return;
    expect(result.result.document.residues).toHaveLength(120);
    expect(result.request.url).toBe("https://rest.addgene.org/plasmid/12345.gbk");
  });
});
