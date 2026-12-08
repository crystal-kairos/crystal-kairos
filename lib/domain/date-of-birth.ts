/**
 * Date-of-birth rules (UF-02). Pure and client-safe: used by the registration calendar, the
 * registration schema and `register` on the server.
 *
 * A date of birth is a calendar date, handled as a `YYYY-MM-DD` string so that time zones never
 * move it by a day. A member must be at least 18 years old and at most 100 years old.
 */

export const MIN_MEMBER_AGE_YEARS = 18
export const MAX_MEMBER_AGE_YEARS = 100

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/

export type DateOfBirthCheck = 'OK' | 'INVALID' | 'TOO_YOUNG' | 'TOO_OLD'

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0')
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysIn(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
}

/** Parses a strict `YYYY-MM-DD` calendar date; `null` when it is not a real date. */
export function parseYmd(value: string): { year: number; month: number; day: number } | null {
  const match = YMD.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) return null
  return { year, month, day }
}

/** The same calendar day `years` years earlier (29 February becomes 28 February). */
export function subtractYears(ymd: string, years: number): string {
  const parsed = parseYmd(ymd)
  if (!parsed) throw new Error(`Invalid calendar date: ${ymd}`)
  const year = parsed.year - years
  const day = Math.min(parsed.day, daysIn(year, parsed.month))
  return `${pad(year, 4)}-${pad(parsed.month)}-${pad(day)}`
}

/** Earliest and latest allowed date of birth on `todayYmd`, both inclusive. */
export function dateOfBirthBounds(todayYmd: string): { earliest: string; latest: string } {
  return {
    earliest: subtractYears(todayYmd, MAX_MEMBER_AGE_YEARS),
    latest: subtractYears(todayYmd, MIN_MEMBER_AGE_YEARS),
  }
}

/** Checks a `YYYY-MM-DD` date of birth against the age rule on `todayYmd`. */
export function checkDateOfBirth(dobYmd: string, todayYmd: string): DateOfBirthCheck {
  if (!parseYmd(dobYmd)) return 'INVALID'
  const { earliest, latest } = dateOfBirthBounds(todayYmd)
  // Zero-padded YYYY-MM-DD strings compare in calendar order.
  if (dobYmd > latest) return 'TOO_YOUNG'
  if (dobYmd < earliest) return 'TOO_OLD'
  return 'OK'
}

export const DATE_OF_BIRTH_MESSAGES: Record<Exclude<DateOfBirthCheck, 'OK'>, string> = {
  INVALID: 'Enter a valid date of birth.',
  TOO_YOUNG: `You must be at least ${MIN_MEMBER_AGE_YEARS} years old to register.`,
  TOO_OLD: `Enter a date of birth within the last ${MAX_MEMBER_AGE_YEARS} years.`,
}

/** The calendar day a browser `Date` (e.g. from a date picker) shows, as `YYYY-MM-DD`. */
export function localDateToYmd(date: Date): string {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** A `YYYY-MM-DD` date as a local-midnight `Date` for a date picker; `undefined` if invalid. */
export function ymdToLocalDate(ymd: string | null | undefined): Date | undefined {
  if (!ymd) return undefined
  const parsed = parseYmd(ymd)
  if (!parsed) return undefined
  return new Date(parsed.year, parsed.month - 1, parsed.day)
}
