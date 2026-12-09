/**
 * Shared date display for member screens (UF-12).
 *
 * Every date is shown on the Africa/Lagos calendar as "15 May 1992" (day, short English month, year),
 * never in the browser's locale (a US browser printed `5/15/1992`). Client-safe: no Prisma, no server code.
 *
 * Accepts:
 * - `@db.Date` values (a `Date` at UTC midnight) and `YYYY-MM-DD` strings: shown as that calendar day.
 *   Lagos is UTC+1 with no DST, so UTC midnight is always the same Lagos day.
 * - timestamps (`Date` or ISO strings): shown as their Lagos calendar day.
 */

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

const LAGOS_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Lagos',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export type DateInput = Date | string | number | null | undefined

export interface FormatDateOptions {
  /** Leave out the year ("15 May"). Default: the year is shown. */
  withoutYear?: boolean
  /** Text for a missing or invalid date. Default: "—". */
  fallback?: string
}

interface LagosParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

function toInstant(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = new Date(`${value}T00:00:00Z`)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

function lagosParts(instant: Date): LagosParts {
  const parts = Object.fromEntries(
    LAGOS_PARTS.formatToParts(instant)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute }
}

/** "15 May 1992" on the Lagos calendar; `fallback` ("—") for a missing or invalid date. */
export function formatDate(value: DateInput, options: FormatDateOptions = {}): string {
  const instant = toInstant(value)
  if (!instant) return options.fallback ?? '—'
  const { year, month, day } = lagosParts(instant)
  const dayMonth = `${day} ${MONTHS_SHORT[month - 1]}`
  return options.withoutYear ? dayMonth : `${dayMonth} ${year}`
}

/** "15 May 1992, 14:05" in Lagos time (24-hour clock). */
export function formatDateTime(value: DateInput, options: FormatDateOptions = {}): string {
  const instant = toInstant(value)
  if (!instant) return options.fallback ?? '—'
  const { hour, minute } = lagosParts(instant)
  return `${formatDate(instant, options)}, ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/** "May 2027" on the Lagos calendar (e.g. an e-ajo payout month). */
export function formatMonthYear(value: DateInput, options: Pick<FormatDateOptions, 'fallback'> = {}): string {
  const instant = toInstant(value)
  if (!instant) return options.fallback ?? '—'
  const { year, month } = lagosParts(instant)
  return `${MONTHS_SHORT[month - 1]} ${year}`
}
