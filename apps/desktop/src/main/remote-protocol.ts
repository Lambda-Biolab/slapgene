/**
 * Typed contract for the opt-in remote integrations.
 *
 * This module is deliberately pure: it builds the exact outbound request and
 * authorizes it against an explicit host allowlist before any transport exists.
 * It is not imported by the renderer, the preload, document load, autosave or
 * startup. Only `remote-ipc.ts` calls `buildRemoteRequest`, and only after a
 * trusted user-triggered `slapgene:remote-operation` message.
 *
 * Every URL is composed from a small typed target, never from a renderer-
 * supplied URL. A request is still re-authorized by `authorizeRemoteUrl` before
 * dispatch so a future caller cannot bypass the allowlist.
 */
import type { Diagnostic, MoleculeType } from "@slapgene/core";

export const REMOTE_CHANNEL = "slapgene:remote-operation" as const;

/** Fixed service hosts. No wildcard, no suffix match, no user-supplied host. */
export const REMOTE_HOSTS = Object.freeze({
  blast: "blast.ncbi.nlm.nih.gov",
  eutils: "eutils.ncbi.nlm.nih.gov",
  ensembl: "rest.ensembl.org",
  addgene: "rest.addgene.org",
} as const);

export const REMOTE_HOST_ALLOWLIST: readonly string[] = Object.freeze(Object.values(REMOTE_HOSTS));

export const REMOTE_LIMITS = Object.freeze({
  /** Per-operation wall clock budget; there is no retry to extend it. */
  timeoutMs: 20_000,
  /** Byte ceiling for a response body, enforced before parsing. */
  maxResponseBytes: 16 * 1024 * 1024,
});

export type RemoteOperationId =
  | "blast-results-xml"
  | "blast-results-json"
  | "ncbi-efetch-genbank"
  | "ncbi-efetch-embl"
  | "ensembl-sequence"
  | "addgene-sequence";

export type RemoteFailureCode =
  | "untrusted-sender"
  | "invalid-payload"
  | "host-not-allowed"
  | "protocol-not-allowed"
  | "timeout"
  | "network-error"
  | "http-status"
  | "redirect-refused"
  | "response-too-large"
  | "content-type-rejected"
  | "invalid-response"
  | "unsupported-response"
  | "multiple-records"
  | "internal-error";

export type RemoteOperationPayload =
  | {
      readonly operation: "blast-results";
      /** BLAST request identifier (RID) from a previous submission. */
      readonly rid: string;
      readonly format: "xml" | "json";
    }
  | {
      readonly operation: "ncbi-efetch";
      readonly database: "nuccore" | "protein";
      readonly id: string;
      readonly format: "genbank" | "embl";
    }
  | {
      readonly operation: "ensembl-sequence";
      readonly stableId: string;
    }
  | {
      readonly operation: "addgene-sequence";
      readonly plasmidId: number;
    };

/**
 * The record of what will leave the machine. It is built and returned before
 * `transport.send` is called, and every success or refusal echoes it back.
 */
export interface RemoteRequest {
  readonly operation: RemoteOperationId;
  /** The typed target (RID, accession, stable ID or plasmid number). */
  readonly target: string;
  readonly url: string;
  readonly method: "GET";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: null;
}

export type RemoteResponseKind = "blast-xml" | "blast-json" | "genbank" | "embl" | "fasta";

/** What the parser expects for a given operation. Not part of the wire request. */
export interface RemoteExpectation {
  readonly kind: RemoteResponseKind;
  readonly acceptedContentTypes: readonly string[];
  readonly molecule?: MoleculeType;
}

export type RemoteRequestBuild =
  | {
      readonly ok: true;
      readonly request: RemoteRequest;
      readonly expectation: RemoteExpectation;
    }
  | {
      readonly ok: false;
      readonly code: "invalid-payload";
      readonly message: string;
    };

const USER_AGENT = "SlapGene-Desktop";

const RID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const ACCESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const STABLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const MAX_PLASMID_ID = 10_000_000;

const PROTEIN_STABLE_ID_PREFIXES = Object.freeze(["ENSP", "ENSMUSP", "ENSDARP", "ENSCAFP"]);

const CONTENT_TYPES = Object.freeze({
  blastXml: Object.freeze(["application/xml", "text/xml"]),
  blastJson: Object.freeze(["application/json"]),
  genbank: Object.freeze(["text/plain", "chemical/seq-na-genbank", "text/x-genbank"]),
  embl: Object.freeze(["text/plain", "chemical/seq-na-embl", "text/x-embl"]),
  fasta: Object.freeze(["text/plain", "text/x-fasta", "text/fasta", "chemical/seq-na-fasta"]),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return (
    own.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function invalidPayload(message: string): RemoteRequestBuild {
  return { ok: false, code: "invalid-payload", message };
}

function token(
  value: unknown,
  pattern: RegExp,
): { readonly ok: true; readonly value: string } | { readonly ok: false } {
  if (typeof value !== "string" || !pattern.test(value)) return { ok: false };
  return { ok: true, value };
}

/** A static table lookup for an untrusted discriminator; null when absent. */
function lookupFormat<T>(table: Readonly<Record<string, T>>, value: unknown): T | null {
  if (typeof value !== "string") return null;
  if (!Object.prototype.hasOwnProperty.call(table, value)) return null;
  return table[value] ?? null;
}

function headers(accept: string): Readonly<Record<string, string>> {
  return Object.freeze({
    Accept: accept,
    "User-Agent": USER_AGENT,
  });
}

function request(
  operation: RemoteOperationId,
  target: string,
  url: string,
  accept: string,
): RemoteRequest {
  return Object.freeze({
    operation,
    target,
    url,
    method: "GET",
    headers: headers(accept),
    body: null,
  });
}

function ensemblMolecule(stableId: string): MoleculeType {
  const upper = stableId.toUpperCase();
  return PROTEIN_STABLE_ID_PREFIXES.some((prefix) => upper.startsWith(prefix)) ? "protein" : "dna";
}

/**
 * Validate an untrusted IPC payload and build the typed request. Exact keys are
 * required so a caller cannot add a `url` or `headers` override.
 *
 * Each operation is one builder behind a static table, so the dispatch cannot
 * drift from the documented operation set and no branch can skip a payload
 * validation.
 */
export function buildRemoteRequest(input: unknown): RemoteRequestBuild {
  if (!isRecord(input)) return invalidPayload("remote payload must be an object");
  const operation = input["operation"];
  const builder = lookupFormat(OPERATION_BUILDERS, operation);
  if (builder === null) {
    return invalidPayload(
      "operation must be blast-results, ncbi-efetch, ensembl-sequence or addgene-sequence",
    );
  }
  return builder(input);
}

const BLAST_FORMATS = Object.freeze({
  xml: Object.freeze({
    operationId: "blast-results-xml" as const,
    urlFormat: "XML",
    accept: "application/xml",
    kind: "blast-xml" as const,
    contentTypes: CONTENT_TYPES.blastXml,
  }),
  json: Object.freeze({
    operationId: "blast-results-json" as const,
    urlFormat: "JSON",
    accept: "application/json",
    kind: "blast-json" as const,
    contentTypes: CONTENT_TYPES.blastJson,
  }),
});

function buildBlastResults(input: Record<string, unknown>): RemoteRequestBuild {
  if (!hasExactKeys(input, ["operation", "rid", "format"])) {
    return invalidPayload("blast-results payload must contain exactly operation, rid, format");
  }
  const rid = token(input["rid"], RID_PATTERN);
  if (!rid.ok) return invalidPayload("rid must be 1-64 characters of [A-Za-z0-9_-]");
  const spec = lookupFormat(BLAST_FORMATS, input["format"]);
  if (spec === null) return invalidPayload("format must be xml or json");
  const url = `https://${REMOTE_HOSTS.blast}/Blast.cgi?CMD=Get&FORMAT_TYPE=${spec.urlFormat}&RID=${encodeURIComponent(rid.value)}`;
  return {
    ok: true,
    request: request(spec.operationId, rid.value, url, spec.accept),
    expectation: { kind: spec.kind, acceptedContentTypes: spec.contentTypes },
  };
}

const EFETCH_FORMATS = Object.freeze({
  genbank: Object.freeze({
    operationId: "ncbi-efetch-genbank" as const,
    kind: "genbank" as const,
    contentTypes: CONTENT_TYPES.genbank,
  }),
  embl: Object.freeze({
    operationId: "ncbi-efetch-embl" as const,
    kind: "embl" as const,
    contentTypes: CONTENT_TYPES.embl,
  }),
});

function isNcbiDatabase(value: unknown): value is "nuccore" | "protein" {
  return value === "nuccore" || value === "protein";
}

/** `rettype` follows the format, except a protein record is `gp`. */
function efetchRettype(format: "genbank" | "embl", database: "nuccore" | "protein"): string {
  if (format === "embl") return "embl";
  return database === "protein" ? "gp" : "gbwithparts";
}

function buildNcbiEfetch(input: Record<string, unknown>): RemoteRequestBuild {
  if (!hasExactKeys(input, ["operation", "database", "id", "format"])) {
    return invalidPayload(
      "ncbi-efetch payload must contain exactly operation, database, id, format",
    );
  }
  const database = input["database"];
  if (!isNcbiDatabase(database)) return invalidPayload("database must be nuccore or protein");
  const id = token(input["id"], ACCESSION_PATTERN);
  if (!id.ok) return invalidPayload("id must be an accession of [A-Za-z0-9._-]");
  const spec = lookupFormat(EFETCH_FORMATS, input["format"]);
  if (spec === null) return invalidPayload("format must be genbank or embl");
  if (spec.kind === "embl" && database !== "nuccore") {
    return invalidPayload("EMBL retrieval is only available for the nuccore database");
  }
  const rettype = efetchRettype(spec.kind, database);
  const url = `https://${REMOTE_HOSTS.eutils}/entrez/eutils/efetch.fcgi?db=${database}&id=${encodeURIComponent(
    id.value,
  )}&rettype=${rettype}&retmode=text`;
  return {
    ok: true,
    request: request(spec.operationId, id.value, url, "text/plain"),
    expectation: { kind: spec.kind, acceptedContentTypes: spec.contentTypes },
  };
}

function buildEnsemblSequence(input: Record<string, unknown>): RemoteRequestBuild {
  if (!hasExactKeys(input, ["operation", "stableId"])) {
    return invalidPayload("ensembl-sequence payload must contain exactly operation, stableId");
  }
  const stableId = token(input["stableId"], STABLE_ID_PATTERN);
  if (!stableId.ok) {
    return invalidPayload("stableId must be a stable identifier of [A-Za-z0-9._-]");
  }
  const url = `https://${REMOTE_HOSTS.ensembl}/sequence/id/${encodeURIComponent(
    stableId.value,
  )}?content-type=text/x-fasta`;
  return {
    ok: true,
    request: request("ensembl-sequence", stableId.value, url, "text/x-fasta"),
    expectation: {
      kind: "fasta",
      acceptedContentTypes: CONTENT_TYPES.fasta,
      molecule: ensemblMolecule(stableId.value),
    },
  };
}

function isPlasmidId(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_PLASMID_ID
  );
}

function buildAddgeneSequence(input: Record<string, unknown>): RemoteRequestBuild {
  if (!hasExactKeys(input, ["operation", "plasmidId"])) {
    return invalidPayload("addgene-sequence payload must contain exactly operation, plasmidId");
  }
  const plasmidId = input["plasmidId"];
  if (!isPlasmidId(plasmidId)) {
    return invalidPayload(`plasmidId must be an integer in 1-${String(MAX_PLASMID_ID)}`);
  }
  const url = `https://${REMOTE_HOSTS.addgene}/plasmid/${String(plasmidId)}.gbk`;
  return {
    ok: true,
    request: request("addgene-sequence", String(plasmidId), url, "text/plain"),
    expectation: { kind: "genbank", acceptedContentTypes: CONTENT_TYPES.genbank },
  };
}

const OPERATION_BUILDERS: Readonly<
  Record<string, (input: Record<string, unknown>) => RemoteRequestBuild>
> = Object.freeze({
  "blast-results": buildBlastResults,
  "ncbi-efetch": buildNcbiEfetch,
  "ensembl-sequence": buildEnsemblSequence,
  "addgene-sequence": buildAddgeneSequence,
});

export type RemoteAuthorization =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "host-not-allowed" | "protocol-not-allowed";
      readonly message: string;
    };

/**
 * Re-authorize a built request. HTTPS only, an exact allowlisted host, no
 * userinfo and only the default port; a redirect is refused later because the
 * transport never follows one.
 */
export function authorizeRemoteUrl(target: string): RemoteAuthorization {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return { ok: false, code: "protocol-not-allowed", message: "The request URL is not absolute" };
  }
  if (url.protocol !== "https:") {
    return {
      ok: false,
      code: "protocol-not-allowed",
      message: `Only https is allowed, not ${url.protocol}`,
    };
  }
  if (url.username !== "" || url.password !== "") {
    return {
      ok: false,
      code: "host-not-allowed",
      message: "Request URLs must not carry credentials",
    };
  }
  if (url.port !== "" && url.port !== "443") {
    return {
      ok: false,
      code: "protocol-not-allowed",
      message: `Only the default https port is allowed, not ${url.port}`,
    };
  }
  if (!REMOTE_HOST_ALLOWLIST.includes(url.hostname)) {
    return {
      ok: false,
      code: "host-not-allowed",
      message: `${url.hostname} is not on the remote host allowlist`,
    };
  }
  return { ok: true };
}

/** MIME type without parameters, lowercased. */
export function mediaType(contentType: string | undefined): string | null {
  if (contentType === undefined) return null;
  const [type] = contentType.split(";", 1);
  if (type === undefined) return null;
  const trimmed = type.trim().toLowerCase();
  return trimmed === "" ? null : trimmed;
}

export function diagnostic(code: string, path: string, message: string): Diagnostic {
  return { code, path, message, severity: "error" };
}
