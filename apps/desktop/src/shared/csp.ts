/**
 * Content-Security-Policy for every asset served by the `app:` protocol.
 * `index.html` repeats this value in a meta tag because the policy must also
 * apply when the document is parsed before the response policy is evaluated.
 *
 * There is intentionally no `unsafe-inline`, no remote origin, no `data:` script
 * and no network connection allowance.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
