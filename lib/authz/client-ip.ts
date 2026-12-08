import { headers } from 'next/headers'

/**
 * Best-effort client IP of the current request (UF-02), for rate limiting only.
 *
 * Uses the first `x-forwarded-for` entry (set by the hosting platform's proxy), then `x-real-ip`.
 * Outside a request (tests, scripts) or without those headers it returns `'unknown'`, so all such
 * callers share one bucket.
 */
export async function getRequestClientIp(): Promise<string> {
  try {
    const list = await headers()
    const forwarded = list.get('x-forwarded-for')?.split(',')[0]?.trim()
    if (forwarded) return forwarded
    const realIp = list.get('x-real-ip')?.trim()
    if (realIp) return realIp
  } catch {
    // headers() is unavailable outside a Next.js request.
  }
  return 'unknown'
}
