/**
 * P5-05 security baseline, sent on every response (`next.config.ts` → `headers()`). No CSP yet:
 * the framework's inline scripts/styles need a nonce setup of their own. Email previews use
 * `srcDoc` iframes, which `X-Frame-Options` does not affect.
 */
export const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
]

export function securityHeaderRules() {
  return [{ source: '/(.*)', headers: SECURITY_HEADERS.map((h) => ({ ...h })) }]
}
