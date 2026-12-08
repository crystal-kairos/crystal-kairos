import { describe, expect, it } from 'vitest'
import {
  checkDateOfBirth,
  dateOfBirthBounds,
  localDateToYmd,
  parseYmd,
  subtractYears,
  ymdToLocalDate,
} from '@/lib/domain/date-of-birth'
import { personalInfoSchema } from '@/schema/auth.schema'

describe('date of birth rules (UF-02)', () => {
  it('latest allowed day is today minus 18 years, earliest today minus 100 years', () => {
    expect(dateOfBirthBounds('2026-12-08')).toEqual({
      earliest: '1926-12-08',
      latest: '2008-12-08',
    })
  })

  it('turns 29 February into 28 February in a non-leap year', () => {
    expect(subtractYears('2028-02-29', 18)).toBe('2010-02-28')
    expect(subtractYears('2028-02-29', 20)).toBe('2008-02-29')
  })

  it('accepts exactly 18 and exactly 100 years, refuses one day either side', () => {
    const today = '2026-12-08'
    expect(checkDateOfBirth('2008-12-08', today)).toBe('OK')
    expect(checkDateOfBirth('2008-12-09', today)).toBe('TOO_YOUNG')
    expect(checkDateOfBirth('2026-12-08', today)).toBe('TOO_YOUNG')
    expect(checkDateOfBirth('1926-12-08', today)).toBe('OK')
    expect(checkDateOfBirth('1926-12-07', today)).toBe('TOO_OLD')
  })

  it('refuses dates that are not real calendar days', () => {
    expect(parseYmd('2001-02-29')).toBeNull()
    expect(checkDateOfBirth('2001-13-01', '2026-12-08')).toBe('INVALID')
    expect(checkDateOfBirth('', '2026-12-08')).toBe('INVALID')
  })

  it('converts picker dates to calendar days and back without shifting the day', () => {
    const picked = new Date(1990, 4, 17)
    expect(localDateToYmd(picked)).toBe('1990-05-17')
    expect(localDateToYmd(ymdToLocalDate('1990-05-17')!)).toBe('1990-05-17')
    expect(ymdToLocalDate('')).toBeUndefined()
  })

  describe('registration schema', () => {
    const base = {
      name: 'Ada Obi',
      email: 'ada@example.test',
      address: '1 Marina',
      gender: 'FEMALE',
      phoneNumber: '08012345678',
      occupation: 'Trader',
    }

    it('requires a date of birth and a gender (no defaults)', () => {
      const result = personalInfoSchema.safeParse({ ...base, gender: '', dateOfBirth: undefined })
      expect(result.success).toBe(false)
      const paths = result.error!.issues.map((i) => i.path[0])
      expect(paths).toContain('dateOfBirth')
      expect(paths).toContain('gender')
    })

    it('refuses a member younger than 18', () => {
      const today = new Date()
      const tooYoung = new Date(today.getFullYear() - 17, today.getMonth(), 1)
      const result = personalInfoSchema.safeParse({ ...base, dateOfBirth: tooYoung })
      expect(result.success).toBe(false)
      expect(result.error!.issues[0].message).toMatch(/at least 18/)
    })

    it('accepts an adult', () => {
      const adult = new Date(new Date().getFullYear() - 30, 0, 15)
      expect(personalInfoSchema.safeParse({ ...base, dateOfBirth: adult }).success).toBe(true)
    })
  })
})
