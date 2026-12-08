import crypto from 'node:crypto'

/**
 * Generates a valid minimal 1x1 PNG buffer with a unique trailing tEXt chunk so
 * every receipt upload has a distinct SHA-256 hash unless callers intentionally
 * reuse the same buffer (e.g. to test duplicate-receipt detection).
 */
export function createTinyPngBuffer(tag?: string): Buffer {
  // Valid 1x1 transparent PNG
  const basePng = Buffer.from(
    '89504e470d0a1a0a' +
      '0000000d49484452000000010000000108060000001f15c489' +
      '0000000d49444154789c6360000000020001e221bc33' +
      '0000000049454e44ae426082',
    'hex',
  )
  const suffix = Buffer.from(tag ?? crypto.randomBytes(8).toString('hex'), 'utf8')
  // PNG decoders ignore bytes after IEND, and server magic-byte validation only inspects the header.
  return Buffer.concat([basePng, suffix])
}

/**
 * Generates a valid minimal PDF buffer with a unique comment so every test PDF
 * upload has a distinct SHA-256 hash and passes strict magic-byte validation.
 */
export function createTinyPdfBuffer(tag?: string): Buffer {
  const unique = tag ?? crypto.randomBytes(8).toString('hex')
  const pdf = [
    '%PDF-1.4',
    `% E2E-TEST-FILE ${unique}`,
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
    'xref',
    '0 4',
    '0000000000 65535 f ',
    '0000000030 00000 n ',
    '0000000080 00000 n ',
    '0000000137 00000 n ',
    'trailer << /Size 4 /Root 1 0 R >>',
    'startxref',
    '210',
    '%%EOF',
  ].join('\n')
  return Buffer.from(pdf, 'utf8')
}
