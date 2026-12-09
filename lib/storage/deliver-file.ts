import { NextResponse } from 'next/server'
import { recordOpsSignal } from '@/lib/services/ops-signals.service'

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  Pragma: 'no-cache',
}

/** Types the browser may show in a tab (PDF viewer / image). Anything else is downloaded. */
const INLINE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])

const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

/** A safe ASCII file name that ends in the extension of its content type. */
export function deliveryFilename(name: string | null | undefined, contentType: string, fallback: string): string {
  const ext = EXTENSIONS[contentType]
  const base = (name ?? '')
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  const stem = base || fallback
  return ext ? `${stem}.${ext}` : stem
}

/**
 * Sends a private Cloudinary file to the browser through this app instead of redirecting to
 * Cloudinary. Cloudinary's signed download URLs return raw files without a content type or a
 * file name with an extension, so a PDF was saved as an unnamed file the operating system could
 * not open. Here the response carries the stored content type and a proper file name, and PDFs
 * and images open in the browser.
 */
export async function deliverStoredFile(
  signedUrl: string,
  opts: { contentType: string; filename: string },
): Promise<NextResponse> {
  // Tests and local runs without Cloudinary use a relative mock URL.
  if (signedUrl.startsWith('/')) {
    return new NextResponse(null, { status: 302, headers: { ...NO_STORE_HEADERS, Location: signedUrl } })
  }

  let upstream: Response
  try {
    upstream = await fetch(signedUrl, { cache: 'no-store' })
  } catch {
    // P5-05: storage unreachable — counted on the owner's System health page.
    void recordOpsSignal('STORAGE_ERROR', { operation: 'download', stage: 'network' })
    return new NextResponse('The file could not be loaded. Please try again.', {
      status: 502,
      headers: NO_STORE_HEADERS,
    })
  }
  if (!upstream.ok || !upstream.body) {
    void recordOpsSignal('STORAGE_ERROR', { operation: 'download', stage: 'provider', httpStatus: upstream.status })
    return new NextResponse('The file could not be loaded. Please try again.', {
      status: 502,
      headers: NO_STORE_HEADERS,
    })
  }

  const contentType = opts.contentType || 'application/octet-stream'
  const disposition = INLINE_TYPES.has(contentType) ? 'inline' : 'attachment'
  return new NextResponse(upstream.body, {
    status: 200,
    headers: {
      ...NO_STORE_HEADERS,
      'Content-Type': contentType,
      'Content-Disposition': `${disposition}; filename="${opts.filename}"`,
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
