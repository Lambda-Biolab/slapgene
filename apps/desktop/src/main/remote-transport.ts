/**
 * Production transport for the opt-in remote client.
 *
 * The Node fetch implementation never follows a redirect (`manual`), reads at
 * most one byte past the caller's budget so the client can refuse an oversized
 * body by name, and forwards the abort signal from the timeout. It is created
 * only in `main.ts` and only reached through `slapgene:remote-operation`; it has
 * no retry logic and no analytics hook.
 */
import type { RemoteTransport, RemoteTransportResponse } from "./remote-client";

export function createNodeRemoteTransport(): RemoteTransport {
  return {
    async send(request, options): Promise<RemoteTransportResponse> {
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        redirect: "manual",
        signal: options.signal,
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });

      const chunks: Uint8Array[] = [];
      let total = 0;
      const body = response.body;
      if (body !== null) {
        const reader = body.getReader();
        while (total <= options.maxBytes) {
          const chunk = await reader.read();
          if (chunk.done === true) break;
          const value: unknown = chunk.value;
          if (value instanceof Uint8Array) {
            chunks.push(value);
            total += value.byteLength;
          }
        }
        if (total > options.maxBytes) {
          await reader.cancel().catch(() => undefined);
        }
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { status: response.status, headers, body: merged };
    },
  };
}
