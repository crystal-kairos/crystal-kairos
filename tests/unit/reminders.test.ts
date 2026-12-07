import { describe, expect, it } from 'vitest'
import { graceEndDate, isInWindow, reminderKindFor, reminderWindow } from '@/lib/domain/reminders'
import { forEachInBatches, parsePhasedCursor } from '@/lib/jobs/batch'
import { safeErrorSummary } from '@/lib/jobs/error-summary'

describe('P4-04 reminder windows', () => {
  it('handles (since, today]: yesterday by default, the last run after an outage, at most 14 days back', () => {
    expect(reminderWindow('2027-03-10', null)).toEqual({ since: '2027-03-09', today: '2027-03-10' })
    expect(reminderWindow('2027-03-10', '2027-03-06')).toEqual({ since: '2027-03-06', today: '2027-03-10' })
    expect(reminderWindow('2027-03-10', '2027-01-01')).toEqual({ since: '2027-02-24', today: '2027-03-10' })
    expect(reminderWindow('2027-03-10', '2027-03-10')).toEqual({ since: '2027-03-09', today: '2027-03-10' })
    expect(isInWindow('2027-03-09', { since: '2027-03-09', today: '2027-03-10' })).toBe(false)
    expect(isInWindow('2027-03-10', { since: '2027-03-09', today: '2027-03-10' })).toBe(true)
  })

  it('reminds 3 days ahead and on the due date (day 0)', () => {
    const due = '2027-03-01'
    const on = (today: string) => reminderKindFor(due, reminderWindow(today, null), 3)
    expect(on('2027-02-25')).toBeNull()
    expect(on('2027-02-26')).toBe('UPCOMING') // due − 3
    expect(on('2027-02-27')).toBeNull()
    expect(on('2027-03-01')).toBe('DUE')
    expect(on('2027-03-02')).toBeNull()
  })

  it('after an outage sends only what is still relevant: DUE up to day +7, nothing from day +8', () => {
    const due = '2027-03-01'
    expect(reminderKindFor(due, { since: '2027-02-24', today: '2027-03-03' }, 3)).toBe('DUE') // both missed → DUE only
    expect(reminderKindFor(due, { since: '2027-02-27', today: '2027-03-08' }, 3)).toBe('DUE') // day +7
    expect(reminderKindFor(due, { since: '2027-02-27', today: '2027-03-09' }, 3)).toBeNull() // day +8: penalties instead
    expect(reminderKindFor(due, { since: '2027-02-20', today: '2027-02-27' }, 3)).toBe('UPCOMING')
    expect(reminderKindFor(due, { since: '2027-02-20', today: '2027-02-27' }, 0)).toBeNull()
    expect(graceEndDate(due)).toBe('2027-03-08')
  })
})

describe('P4-04 batching helpers', () => {
  it('pages in id order, stops at the limit and resumes after the cursor', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }))
    const fetch = async (after: string | undefined, take: number) => ids.filter((r) => !after || r.id > after).slice(0, take)
    const seen: string[] = []
    const first = await forEachInBatches({ limit: 3, pageSize: 2 }, fetch, async (r) => void seen.push(r.id))
    expect(first).toEqual({ nextCursor: 'c', handled: 3 })
    const second = await forEachInBatches({ afterId: first.nextCursor, limit: 3, pageSize: 2 }, fetch, async (r) => void seen.push(r.id))
    expect(second).toEqual({ nextCursor: null, handled: 2 })
    expect(seen).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect((await forEachInBatches({ limit: 0 }, fetch, async () => {})).nextCursor).toBe('')
  })

  it('parses phased cursors', () => {
    const phases = ['LOAN', 'EAJO', 'SAVINGS'] as const
    expect(parsePhasedCursor(null, phases)).toEqual({ phaseIndex: 0, afterId: undefined })
    expect(parsePhasedCursor('EAJO:', phases)).toEqual({ phaseIndex: 1, afterId: undefined })
    expect(parsePhasedCursor('SAVINGS:abc', phases)).toEqual({ phaseIndex: 2, afterId: 'abc' })
    expect(parsePhasedCursor('BOGUS:abc', phases)).toEqual({ phaseIndex: 0, afterId: undefined })
  })

  it('keeps personal data out of stored error summaries', () => {
    const s = safeErrorSummary(new Error('failed for ada@example.com account 0123456789\nline two'))
    expect(s).toBe('Error: failed for [email] account [number] line two')
  })
})
