import { promises as fs } from "node:fs";
import { protocol } from "electron";
import { CONTENT_SECURITY_POLICY } from "../shared/csp";
import { APP_SCHEME, resolveAppAsset } from "./asset-resolver";

export { APP_ENTRY_URL, APP_HOST, APP_SCHEME } from "./asset-resolver";

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": CONTENT_SECURITY_POLICY,
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
};

function secureResponse(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "content-type": "text/plain; charset=utf-8",
    },
  });
}

export function createAppProtocolHandler(rootDir: string): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return secureResponse("method-not-allowed", 405);
    }

    const resolution = await resolveAppAsset(request.url, rootDir);
    if (!resolution.ok) return secureResponse(resolution.reason, resolution.status);

    let body: Buffer;
    try {
      body = await fs.readFile(resolution.filePath);
    } catch {
      return secureResponse("read-failed", 500);
    }

    return new Response(body, {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        "content-type": resolution.contentType,
      },
    });
  };
}

/** Must run before `app.whenReady()`. */
export function registerAppSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: false,
        bypassCSP: false,
        allowServiceWorkers: false,
        codeCache: false,
      },
    },
  ]);
}

/** Must run after `app.whenReady()`. */
export function registerAppProtocol(rootDir: string): void {
  protocol.handle(APP_SCHEME, createAppProtocolHandler(rootDir));
}
