import { describe, expect, it } from 'vitest'
import { normaliseBankReference } from '@/lib/domain/bank-reference'

describe('normaliseBankReference (P3-07 duplicate matching)', () => {
  it('ignores case, spaces and punctuation', () => {
    expect(normaliseBankReference('LOCAL-CHECK-1')).toBe('LOCALCHECK1')
    expect(normaliseBankReference('local check 1')).toBe('LOCALCHECK1')
    expect(normaliseBankReference(' TRF/123.456 ')).toBe(normaliseBankReference('trf123456'))
  })
  it('treats empty references as no reference', () => {
    expect(normaliseBankReference('')).toBeNull()
    expect(normaliseBankReference(' - ')).toBeNull()
    expect(normaliseBankReference(null)).toBeNull()
  })
})
