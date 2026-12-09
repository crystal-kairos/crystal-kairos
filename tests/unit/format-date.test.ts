import { describe, expect, it } from 'vitest'
import { formatDate, formatDateTime, formatMonthYear } from '@/lib/domain/format-date'

describe('formatDate (UF-12)', () => {
  it('formats a @db.Date value as day, short month, year', () => {
    expect(formatDate(new Date(Date.UTC(1992, 4, 15)))).toBe('15 May 1992')
  })

  it('formats a YYYY-MM-DD string as that calendar day', () => {
    expect(formatDate('1992-05-15')).toBe('15 May 1992')
    expect(formatDate('2026-09-01')).toBe('1 Sep 2026')
  })

  it('uses the Lagos calendar day for timestamps', () => {
    // 23:30 UTC on 31 Dec is 00:30 on 1 Jan in Lagos (UTC+1).
    expect(formatDate('2026-12-31T23:30:00Z')).toBe('1 Jan 2027')
    expect(formatDate('2026-12-31T22:59:00Z')).toBe('31 Dec 2026')
  })

  it('can leave out the year', () => {
    expect(formatDate('2026-03-07', { withoutYear: true })).toBe('7 Mar')
  })

  it('returns the fallback for missing or invalid dates', () => {
    expect(formatDate(null)).toBe('—')
    expect(formatDate(undefined, { fallback: 'N/A' })).toBe('N/A')
    expect(formatDate('not a date')).toBe('—')
    expect(formatDate(new Date(Number.NaN))).toBe('—')
  })
})

describe('formatDateTime (UF-12)', () => {
  it('shows the Lagos time on a 24-hour clock', () => {
    expect(formatDateTime('2026-12-09T13:05:00Z')).toBe('9 Dec 2026, 14:05')
    expect(formatDateTime('2026-12-31T23:30:00Z')).toBe('1 Jan 2027, 00:30')
  })
})

describe('formatMonthYear (UF-12)', () => {
  it('shows the short month and year', () => {
    expect(formatMonthYear('2027-05-01')).toBe('May 2027')
    expect(formatMonthYear(null, { fallback: 'Month 3' })).toBe('Month 3')
  })
})
