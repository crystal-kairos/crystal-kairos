/**
 * Scheduled-job health rules (P4-04, owner's jobs page and dashboard alert). Pure and client-safe.
 *
 * The runner records a `JobRun` row for every job a run reaches, so a job with no row at all has not
 * been reached by any run since it was added (typically a job added by a deploy after that day's
 * daily run). It is shown as "waiting for its first run" and does not raise the overdue alert: if the
 * scheduler itself had stopped, every other job would already be overdue.
 */

export type JobHealthState = 'OK' | 'RUNNING' | 'FAILED' | 'OVERDUE' | 'WAITING_FIRST_RUN'

export const JOB_CATEGORIES = ['LOANS', 'SAVINGS', 'EAJO', 'WALLET', 'LATENESS', 'PAYMENTS', 'MEMBERS', 'NOTIFICATIONS'] as const
export type JobCategory = (typeof JOB_CATEGORIES)[number]

export const JOB_CATEGORY_LABEL: Record<JobCategory, string> = {
  LOANS: 'Loans',
  SAVINGS: 'Savings',
  EAJO: 'E-ajo',
  WALLET: 'Wallet',
  LATENESS: 'Penalties & recovery',
  PAYMENTS: 'Payments & reconciliation',
  MEMBERS: 'Members',
  NOTIFICATIONS: 'Notifications',
}

export interface JobHealthInput {
  lastSuccessAt: Date | null
  /** Status of the latest run, or null when the job has never been reached by a run. */
  lastRunStatus: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | string | null
  now: Date
  staleAfterHours: number
}

/** True when the job has run before but has not completed within `staleAfterHours`. */
export function isJobOverdue({ lastSuccessAt, lastRunStatus, now, staleAfterHours }: JobHealthInput): boolean {
  if (lastRunStatus === null) return false
  if (!lastSuccessAt) return true
  return now.getTime() - lastSuccessAt.getTime() > staleAfterHours * 3_600_000
}

/** One state per job for the jobs page: a failed last run wins over overdue, overdue over running. */
export function classifyJobHealth(input: JobHealthInput): JobHealthState {
  if (input.lastRunStatus === null) return 'WAITING_FIRST_RUN'
  if (input.lastRunStatus === 'FAILED') return 'FAILED'
  if (isJobOverdue(input)) return 'OVERDUE'
  if (input.lastRunStatus === 'RUNNING') return 'RUNNING'
  return 'OK'
}

export type JobStatusFilter = 'all' | 'attention' | 'failed' | 'overdue' | 'waiting' | 'ok'

export const JOB_STATUS_FILTERS: { value: JobStatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'failed', label: 'Failed' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'waiting', label: 'Waiting for first run' },
  { value: 'ok', label: 'OK' },
]

export function parseJobStatusFilter(value: string | null | undefined): JobStatusFilter {
  return JOB_STATUS_FILTERS.some((f) => f.value === value) ? (value as JobStatusFilter) : 'all'
}

export function parseJobCategoryFilter(value: string | null | undefined): JobCategory | 'all' {
  return (JOB_CATEGORIES as readonly string[]).includes(value ?? '') ? (value as JobCategory) : 'all'
}

export function matchesJobStatusFilter(state: JobHealthState, filter: JobStatusFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'attention':
      return state === 'FAILED' || state === 'OVERDUE'
    case 'failed':
      return state === 'FAILED'
    case 'overdue':
      return state === 'OVERDUE'
    case 'waiting':
      return state === 'WAITING_FIRST_RUN'
    case 'ok':
      return state === 'OK' || state === 'RUNNING'
  }
}
