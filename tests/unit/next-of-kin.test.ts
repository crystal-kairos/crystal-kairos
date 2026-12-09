import { describe, expect, it } from 'vitest'
import {
  displayNextOfKinValue,
  hasNextOfKinBankAccount,
  isUnspecifiedNextOfKinValue,
  nextOfKinFormValue,
  nextOfKinNameSharesToken,
} from '@/lib/domain/next-of-kin'
import { nextOfKinSchema } from '@/schema/auth.schema'
import { nextOfKinProposedSchema } from '@/lib/domain/profile-change'

describe('UF-13 next-of-kin helpers', () => {
  it('treats empty values and the legacy placeholder as unspecified', () => {
    expect(isUnspecifiedNextOfKinValue('Not Specified')).toBe(true)
    expect(isUnspecifiedNextOfKinValue(' not specified ')).toBe(true)
    expect(isUnspecifiedNextOfKinValue('')).toBe(true)
    expect(isUnspecifiedNextOfKinValue(null)).toBe(true)
    expect(isUnspecifiedNextOfKinValue('Zenith Bank')).toBe(false)
    expect(displayNextOfKinValue('Not Specified')).toBe('Not provided')
    expect(displayNextOfKinValue('Trader')).toBe('Trader')
    expect(nextOfKinFormValue('Not Specified')).toBe('')
    expect(nextOfKinFormValue(' 8 Allen Avenue ')).toBe('8 Allen Avenue')
  })

  it('recognises a usable bank account only when every part is real', () => {
    expect(
      hasNextOfKinBankAccount({ bankName: 'Zenith Bank', accountNumber: '0123456789', accountName: 'ADA OBI' }),
    ).toBe(true)
    expect(
      hasNextOfKinBankAccount({ bankName: 'Not Specified', accountNumber: 'Not Specified', accountName: 'Not Specified' }),
    ).toBe(false)
    expect(
      hasNextOfKinBankAccount({ bankName: 'Zenith Bank', accountNumber: '0123456789', accountName: 'Not Specified' }),
    ).toBe(false)
    expect(
      hasNextOfKinBankAccount({ bankName: 'Zenith Bank', accountNumber: '12345', accountName: 'ADA OBI' }),
    ).toBe(false)
  })

  it('warns only when the account name shares no name with the next of kin', () => {
    expect(nextOfKinNameSharesToken('Ada Obi', 'OBI ADAEZE CHIOMA')).toBe(true)
    expect(nextOfKinNameSharesToken('Mrs Ada Obi', 'ADA NWOSU')).toBe(true)
    expect(nextOfKinNameSharesToken('Ada Obi', 'TUNDE BAKARE')).toBe(false)
    // Titles and initials are not names.
    expect(nextOfKinNameSharesToken('Mrs A. Obi', 'MRS A. BAKARE')).toBe(false)
    // Nothing to compare: no warning.
    expect(nextOfKinNameSharesToken('', 'TUNDE BAKARE')).toBe(true)
    expect(nextOfKinNameSharesToken('Ada Obi', '')).toBe(true)
  })

  it('requires a bank code and a looked-up account name on the form', () => {
    const base = {
      name: 'Ada Obi',
      phoneNumber: '08011112222',
      relationship: 'SPOUSE',
      occupation: 'Trader',
      address: '1 Broad Street',
      bankCode: '057',
      bankName: 'Zenith Bank',
      accountNumber: '0123456789',
      accountName: 'ADA OBI',
    }
    expect(nextOfKinSchema.safeParse(base).success).toBe(true)
    expect(nextOfKinSchema.safeParse({ ...base, bankCode: '' }).success).toBe(false)
    expect(nextOfKinSchema.safeParse({ ...base, accountName: '' }).success).toBe(false)
    expect(nextOfKinSchema.safeParse({ ...base, accountNumber: '01234567ab' }).success).toBe(false)
    // Requests stored before UF-13 (no bank code) still parse so staff can reject them.
    const { bankCode: _legacy, ...legacy } = base
    void _legacy
    expect(nextOfKinProposedSchema.safeParse(legacy).success).toBe(true)
  })
})
