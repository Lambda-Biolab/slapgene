/**
 * Opt-in remote client. The transport is injected, so unit tests never open a
 * socket and the production fetch implementation exists only in `main.ts`.
 *
 * One call performs exactly one request: there is no queue, no timer and no
 * retry. The typed request is built by `remote-protocol.ts`, re-authorized
 * against the host allowlist here, recorded in the result, and only then handed
 * to the transport. A timeout aborts the transport; a response is accepted only
 * with a 2xx status, an allowlisted content type, a bounded body and a payload
 * that one of the existing codecs parses without coercion.
 */
import type { Diagnostic, MoleculeDocument } from "@slapgene/core";
import {
  isBlastOverflowDiagnostic,
  parseBlastJson,
  parseBlastXml,
  parseEmblDocuments,
  parseFasta,
  parseGenbank,
  type BlastHit,
} from "@slapgene/formats";

import {
  REMOTE_LIMITS,
  authorizeRemoteUrl,
  buildRemoteRequest,
  mediaType,
  type RemoteExpectation,
  type RemoteFailureCode,
  type RemoteRequest,
} from "./remote-protocol";

export type { BlastHit };

export interface RemoteTransportRequestOptions {
  readonly signal: AbortSignal;
  /** The transport may stop reading once the body exceeds this many bytes. */
  readonly maxBytes: number;
}

export interface RemoteTransportResponse {
  readonly status: number;
  /** Header names lowercased; repeated headers joined with ", ". */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface RemoteTransport {
  send(
    request: RemoteRequest,
    options: RemoteTransportRequestOptions,
  ): Promise<RemoteTransportResponse>;
}

export type RemoteResult =
  | {
      readonly kind: "blast-hits";
      readonly program: string | null;
      readonly hits: readonly BlastHit[];
    }
  | {
      readonly kind: "document";
      readonly document: MoleculeDocument;
    };

export interface RemoteSuccess {
  readonly ok: true;
  readonly request: RemoteRequest;
  readonly result: RemoteResult;
  readonly diagnostics: readonly Diagnostic[];
}

export interface RemoteRefusal {
  readonly ok: false;
  readonly code: RemoteFailureCode;
  readonly message: string;
  /** Null only when the payload was rejected before a request could be built. */
  readonly request: RemoteRequest | null;
  readonly diagnostics: readonly Diagnostic[];
}

export type RemoteResponse = RemoteSuccess | RemoteRefusal;

export interface RemoteClientOptions {
  readonly transport: RemoteTransport;
  readonly ids: { readonly documentId: () => string };
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

export interface RemoteClient {
  /** Validate the untrusted payload, build the request, then fetch it. */
  lookup(payload: unknown): Promise<RemoteResponse>;
  /** Fetch an already-built request; exposed for the authorization boundary. */
  fetchRemote(request: RemoteRequest, expectation: RemoteExpectation): Promise<RemoteResponse>;
}

class RemoteTimeout extends Error {}

function refusal(
  code: RemoteFailureCode,
  message: string,
  request: RemoteRequest | null,
  diagnostics: readonly Diagnostic[] = [],
): RemoteRefusal {
  return { ok: false, code, message, request, diagnostics };
}

function blame(
  request: RemoteRequest,
  diagnostics: readonly Diagnostic[],
  defaultCode: RemoteFailureCode,
): RemoteRefusal {
  const first = diagnostics[0];
  if (first === undefined) {
    return refusal(defaultCode, "The response could not be parsed", request);
  }
  let code = defaultCode;
  if (isBlastOverflowDiagnostic(first) || first.code.endsWith(".too-large")) {
    code = "response-too-large";
  } else if (first.code.includes("unsupported")) {
    code = "unsupported-response";
  } else if (first.code.includes("multiple-records")) {
    code = "multiple-records";
  }
  return refusal(code, first.message, request, diagnostics);
}

function decodeBody(request: RemoteRequest, body: Uint8Array): string | RemoteRefusal {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return refusal("invalid-response", "The response is not valid UTF-8 text", request);
  }
}

function isRefusal(value: string | RemoteRefusal): value is RemoteRefusal {
  return typeof value !== "string";
}

function parseBlastResponse(
  request: RemoteRequest,
  kind: "blast-xml" | "blast-json",
  text: string,
): RemoteResponse {
  const parsed = kind === "blast-xml" ? parseBlastXml(text) : parseBlastJson(text);
  if (!parsed.ok) return blame(request, parsed.diagnostics, "invalid-response");
  return {
    ok: true,
    request,
    result: { kind: "blast-hits", program: parsed.value.program, hits: parsed.value.hits },
    diagnostics: parsed.diagnostics,
  };
}

function parseEmblResponse(
  request: RemoteRequest,
  documentId: string,
  text: string,
): RemoteResponse {
  const parsed = parseEmblDocuments(text, { documentId, revision: 0 });
  if (!parsed.ok) return blame(request, parsed.diagnostics, "invalid-response");
  if (parsed.value.length !== 1) {
    return refusal(
      "multiple-records",
      `The EMBL response contains ${String(parsed.value.length)} records; one document was expected`,
      request,
    );
  }
  const document = parsed.value[0];
  if (document === undefined) {
    return refusal("invalid-response", "The EMBL response is empty", request);
  }
  return {
    ok: true,
    request,
    result: { kind: "document", document },
    diagnostics: parsed.diagnostics,
  };
}

function parseFastaResponse(
  request: RemoteRequest,
  expectation: RemoteExpectation,
  documentId: string,
  text: string,
): RemoteResponse {
  const parsed =
    expectation.molecule === undefined
      ? parseFasta(text, { documentId, revision: 0, name: request.target })
      : parseFasta(text, {
          documentId,
          revision: 0,
          name: request.target,
          molecule: expectation.molecule,
        });
  if (!parsed.ok) return blame(request, parsed.diagnostics, "invalid-response");
  return {
    ok: true,
    request,
    result: { kind: "document", document: parsed.value },
    diagnostics: parsed.diagnostics,
  };
}

function parseGenbankResponse(
  request: RemoteRequest,
  documentId: string,
  text: string,
): RemoteResponse {
  const parsed = parseGenbank(text, { documentId, revision: 0 });
  if (!parsed.ok) return blame(request, parsed.diagnostics, "invalid-response");
  return {
    ok: true,
    request,
    result: { kind: "document", document: parsed.value },
    diagnostics: parsed.diagnostics,
  };
}

function checkResponseStatus(
  request: RemoteRequest,
  response: RemoteTransportResponse,
): RemoteResponse | null {
  if (response.status >= 300 && response.status < 400) {
    return refusal(
      "redirect-refused",
      `The server answered with redirect status ${String(response.status)}; redirects are not followed`,
      request,
    );
  }
  if (response.status < 200 || response.status >= 300) {
    return refusal(
      "http-status",
      `The server answered with HTTP ${String(response.status)}`,
      request,
    );
  }
  return null;
}

function checkContentType(
  request: RemoteRequest,
  expectation: RemoteExpectation,
  response: RemoteTransportResponse,
): RemoteResponse | null {
  const contentType = mediaType(response.headers["content-type"]);
  if (contentType === null || !expectation.acceptedContentTypes.includes(contentType)) {
    return refusal(
      "content-type-rejected",
      `Content type ${contentType ?? "(missing)"} is not accepted for a ${expectation.kind} response`,
      request,
    );
  }
  return null;
}

interface SendLimits {
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
}

type SendOutcome =
  | { readonly ok: true; readonly response: RemoteTransportResponse }
  | { readonly ok: false; readonly response: RemoteResponse };

/** The one transport call, raced against the per-operation deadline. */
async function sendWithDeadline(
  options: RemoteClientOptions,
  request: RemoteRequest,
  limits: SendLimits,
): Promise<SendOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new RemoteTimeout());
    }, limits.timeoutMs);
  });

  try {
    const response = await Promise.race([
      options.transport.send(request, {
        signal: controller.signal,
        maxBytes: limits.maxResponseBytes,
      }),
      deadline,
    ]);
    return { ok: true, response };
  } catch (error) {
    if (timedOut || error instanceof RemoteTimeout) {
      return {
        ok: false,
        response: refusal(
          "timeout",
          `The request did not complete within ${String(limits.timeoutMs)} ms`,
          request,
        ),
      };
    }
    return {
      ok: false,
      response: refusal("network-error", "The request failed before a response arrived", request),
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createRemoteClient(options: RemoteClientOptions): RemoteClient {
  const timeoutMs = options.timeoutMs ?? REMOTE_LIMITS.timeoutMs;
  const maxResponseBytes = options.maxResponseBytes ?? REMOTE_LIMITS.maxResponseBytes;

  function parse(
    request: RemoteRequest,
    expectation: RemoteExpectation,
    text: string,
  ): RemoteResponse {
    const documentId = options.ids.documentId();
    if (expectation.kind === "blast-xml" || expectation.kind === "blast-json") {
      return parseBlastResponse(request, expectation.kind, text);
    }
    if (expectation.kind === "embl") return parseEmblResponse(request, documentId, text);
    if (expectation.kind === "fasta") {
      return parseFastaResponse(request, expectation, documentId, text);
    }
    return parseGenbankResponse(request, documentId, text);
  }

  async function fetchRemote(
    request: RemoteRequest,
    expectation: RemoteExpectation,
  ): Promise<RemoteResponse> {
    const authorization = authorizeRemoteUrl(request.url);
    if (!authorization.ok) {
      return refusal(authorization.code, authorization.message, request);
    }

    const sent = await sendWithDeadline(options, request, { timeoutMs, maxResponseBytes });
    if (!sent.ok) return sent.response;
    const response = sent.response;

    const statusRefusal = checkResponseStatus(request, response);
    if (statusRefusal !== null) return statusRefusal;
    const contentTypeRefusal = checkContentType(request, expectation, response);
    if (contentTypeRefusal !== null) return contentTypeRefusal;
    if (response.body.byteLength > maxResponseBytes) {
      return refusal(
        "response-too-large",
        `The response body is ${String(response.body.byteLength)} bytes; the limit is ${String(maxResponseBytes)}`,
        request,
      );
    }
    const decoded = decodeBody(request, response.body);
    if (isRefusal(decoded)) return decoded;
    return parse(request, expectation, decoded);
  }

  return {
    async lookup(payload: unknown): Promise<RemoteResponse> {
      const built = buildRemoteRequest(payload);
      if (!built.ok) return refusal(built.code, built.message, null);
      return fetchRemote(built.request, built.expectation);
    },
    fetchRemote,
  };
}
