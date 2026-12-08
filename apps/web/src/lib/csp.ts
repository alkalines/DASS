// Strict app-page CSP. connect-src is same-origin plus the one exact
// configured signaling origin (never a wildcard, never api.github.com:
// the update check runs server-side in dass-web).

export function signalingConnectSrcOrigin(signalingUrl: string | undefined): string | undefined {
  if (!signalingUrl) return undefined;
  try {
    const url = new URL(signalingUrl);
    if (url.protocol === "wss:" || url.protocol === "https:") return `wss://${url.host}`;
    if (url.protocol === "ws:" || url.protocol === "http:") return `ws://${url.host}`;
  } catch {
    return undefined;
  }
  return undefined;
}

export function buildContentSecurityPolicy(nonce: string | undefined, signalingOrigin: string | undefined): string {
  const scriptSrc = nonce ? `'self' 'nonce-${nonce}'` : "'self'";
  const styleSrc = nonce ? `'self' 'nonce-${nonce}'` : "'self'";
  const connectSrc = signalingOrigin ? `'self' ${signalingOrigin}` : "'self'";
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    `style-src ${styleSrc}`,
    `connect-src ${connectSrc}`,
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
}
