import { describe, expect, it } from 'vitest'
import {
  MAX_PAGE,
  MAX_PAGE_SIZE,
  instantRangeFilter,
  normalisePage,
  pageMeta,
  pickSortDirection,
  pickSortField,
  stableOrderBy,
} from '@/lib/domain/pagination'

describe('normalisePage (P5-03)', () => {
  it('uses defaults when nothing is given', () => {
    expect(normalisePage()).toEqual({ page: 1, pageSize: 20, skip: 0, take: 20 })
    expect(normalisePage({}, { defaultPageSize: 5 })).toEqual({ page: 1, pageSize: 5, skip: 0, take: 5 })
  })

  it('computes skip from page and size, accepting numeric strings from the URL', () => {
    expect(normalisePage({ page: '3', pageSize: '10' })).toEqual({ page: 3, pageSize: 10, skip: 20, take: 10 })
  })

  it('clamps invalid, negative, fractional and oversized values', () => {
    expect(normalisePage({ page: -4, pageSize: 0 })).toMatchObject({ page: 1, pageSize: 20 })
    expect(normalisePage({ page: 'abc', pageSize: 'NaN' })).toMatchObject({ page: 1, pageSize: 20 })
    expect(normalisePage({ page: 2.9, pageSize: 7.6 })).toMatchObject({ page: 2, pageSize: 7, skip: 7 })
    expect(normalisePage({ pageSize: 1_000_000 }).pageSize).toBe(MAX_PAGE_SIZE)
    expect(normalisePage({ pageSize: 80 }, { maxPageSize: 50 }).pageSize).toBe(50)
    expect(normalisePage({ page: Number.MAX_SAFE_INTEGER }).page).toBe(MAX_PAGE)
    expect(normalisePage({ page: Infinity }).page).toBe(1)
  })

  it('never lets the default exceed the maximum', () => {
    expect(normalisePage({}, { defaultPageSize: 500, maxPageSize: 50 }).pageSize).toBe(50)
  })
})

describe('pageMeta', () => {
  it('reports at least one page and rounds up', () => {
    expect(pageMeta(0, { page: 1, pageSize: 20 })).toEqual({ total: 0, page: 1, pageSize: 20, totalPages: 1 })
    expect(pageMeta(41, { page: 2, pageSize: 20 }).totalPages).toBe(3)
    expect(pageMeta(40, { page: 2, pageSize: 20 }).totalPages).toBe(2)
  })
})

describe('sorting helpers', () => {
  it('accepts only allow-listed sort fields', () => {
    const allowed = ['createdAt', 'name'] as const
    expect(pickSortField('name', allowed, 'createdAt')).toBe('name')
    expect(pickSortField('passwordHash', allowed, 'createdAt')).toBe('createdAt')
    expect(pickSortField({ toString: () => 'name' }, allowed, 'createdAt')).toBe('createdAt')
  })

  it('accepts only asc/desc', () => {
    expect(pickSortDirection('asc')).toBe('asc')
    expect(pickSortDirection('DROP TABLE')).toBe('desc')
    expect(pickSortDirection(undefined, 'asc')).toBe('asc')
  })

  it('always ends the order with the id in the same direction', () => {
    expect(stableOrderBy('createdAt', 'desc')).toEqual([{ createdAt: 'desc' }, { id: 'desc' }])
  })
})

describe('instantRangeFilter (Africa/Lagos calendar days)', () => {
  it('treats date-only values as whole Lagos days, end day included', () => {
    expect(instantRangeFilter('2026-12-01', '2026-12-08')).toEqual({
      gte: new Date('2026-11-30T23:00:00.000Z'),
      lt: new Date('2026-12-08T23:00:00.000Z'),
    })
  })

  it('includes an event at 23:30 Lagos time on the end day and excludes the next day', () => {
    const range = instantRangeFilter(undefined, '2026-12-08')!
    const lateOnEndDay = new Date('2026-12-08T22:30:00.000Z') // 23:30 in Lagos
    const nextDay = new Date('2026-12-08T23:00:00.000Z') // 00:00 on 9 Dec in Lagos
    expect(lateOnEndDay < range.lt!).toBe(true)
    expect(nextDay < range.lt!).toBe(false)
  })

  it('uses full timestamps as exact bounds and ignores invalid values', () => {
    expect(instantRangeFilter('2026-12-01T10:00:00Z', '2026-12-02T10:00:00Z')).toEqual({
      gte: new Date('2026-12-01T10:00:00Z'),
      lte: new Date('2026-12-02T10:00:00Z'),
    })
    expect(instantRangeFilter('not-a-date', '')).toBeUndefined()
    expect(instantRangeFilter()).toBeUndefined()
  })
})
