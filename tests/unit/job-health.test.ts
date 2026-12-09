import { describe, expect, it } from 'vitest'
import { classifyJobHealth, isJobOverdue, matchesJobStatusFilter, parseJobCategoryFilter, parseJobStatusFilter } from '@/lib/domain/job-health'

const now = new Date('2026-12-09T12:00:00Z')
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000)
const base = { now, staleAfterHours: 36 }

describe('scheduled-job health', () => {
  it('a job no run has reached yet waits for its first run and is not overdue', () => {
    const input = { ...base, lastSuccessAt: null, lastRunStatus: null }
    expect(isJobOverdue(input)).toBe(false)
    expect(classifyJobHealth(input)).toBe('WAITING_FIRST_RUN')
  })

  it('a job that ran but never succeeded is overdue (and failed when its last run failed)', () => {
    expect(isJobOverdue({ ...base, lastSuccessAt: null, lastRunStatus: 'RUNNING' })).toBe(true)
    expect(classifyJobHealth({ ...base, lastSuccessAt: null, lastRunStatus: 'RUNNING' })).toBe('OVERDUE')
    expect(classifyJobHealth({ ...base, lastSuccessAt: null, lastRunStatus: 'FAILED' })).toBe('FAILED')
  })

  it('uses the threshold on the last success', () => {
    expect(classifyJobHealth({ ...base, lastSuccessAt: hoursAgo(35), lastRunStatus: 'SUCCEEDED' })).toBe('OK')
    expect(classifyJobHealth({ ...base, lastSuccessAt: hoursAgo(37), lastRunStatus: 'SUCCEEDED' })).toBe('OVERDUE')
    expect(classifyJobHealth({ ...base, lastSuccessAt: hoursAgo(2), lastRunStatus: 'RUNNING' })).toBe('RUNNING')
    expect(classifyJobHealth({ ...base, lastSuccessAt: hoursAgo(2), lastRunStatus: 'FAILED' })).toBe('FAILED')
  })

  it('filters by status', () => {
    expect(matchesJobStatusFilter('FAILED', 'attention')).toBe(true)
    expect(matchesJobStatusFilter('OVERDUE', 'attention')).toBe(true)
    expect(matchesJobStatusFilter('WAITING_FIRST_RUN', 'attention')).toBe(false)
    expect(matchesJobStatusFilter('RUNNING', 'ok')).toBe(true)
    expect(matchesJobStatusFilter('WAITING_FIRST_RUN', 'waiting')).toBe(true)
    expect(matchesJobStatusFilter('OK', 'all')).toBe(true)
  })

  it('ignores unknown filter values from the URL', () => {
    expect(parseJobStatusFilter('nonsense')).toBe('all')
    expect(parseJobStatusFilter('attention')).toBe('attention')
    expect(parseJobCategoryFilter('SAVINGS')).toBe('SAVINGS')
    expect(parseJobCategoryFilter('savings; drop')).toBe('all')
    expect(parseJobCategoryFilter(undefined)).toBe('all')
  })
})
