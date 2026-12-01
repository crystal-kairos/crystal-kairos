import { describe, expect, it } from 'vitest'
import { deliveryFilename } from '@/lib/storage/deliver-file'

describe('deliveryFilename', () => {
  it('always ends in the extension of the content type', () => {
    expect(deliveryFilename('CK-EVD-2026-0001', 'application/pdf', 'x')).toBe('CK-EVD-2026-0001.pdf')
    expect(deliveryFilename('receipt.PDF', 'application/pdf', 'x')).toBe('receipt.pdf')
    expect(deliveryFilename('photo.jpeg', 'image/jpeg', 'x')).toBe('photo.jpg')
  })
  it('uses the fallback for empty names and strips unsafe characters', () => {
    expect(deliveryFilename(null, 'application/pdf', 'consent-abc')).toBe('consent-abc.pdf')
    expect(deliveryFilename('my "bank" slip?.png', 'image/png', 'x')).toBe('my-bank-slip.png')
  })
})
