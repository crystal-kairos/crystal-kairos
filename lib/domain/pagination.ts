/**
 * Server-side pagination rules (P5-03). Pure and client-safe.
 *
 * Every paged list must:
 *  - normalise `page`/`pageSize` from the browser (integers, clamped), never trusting them;
 *  - order by a **unique** key last (the row id), so rows that share a timestamp — e.g. audit
 *    events written in one transaction all get the transaction's `now()` — keep a stable order and
 *    never appear on two pages or on none;
 *  - return the same meta shape.
 */

export interface PageRequest {
  page?: number | string | null
  pageSize?: number | string | null
}

export interface PageWindow {
  page: number
  pageSize: number
  skip: number
  take: number
}

export interface PageMeta {
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export const DEFAULT_PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 100
/** Beyond this, offset pagination gets slow and nobody pages that far by hand; use filters. */
export const MAX_PAGE = 10_000

function toInt(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return null
  return Math.floor(n)
}

/** Clamp a requested page/page size into a safe window. */
export function normalisePage(
  req: PageRequest = {},
  opts: { defaultPageSize?: number; maxPageSize?: number } = {},
): PageWindow {
  const maxPageSize = opts.maxPageSize ?? MAX_PAGE_SIZE
  const defaultPageSize = Math.min(opts.defaultPageSize ?? DEFAULT_PAGE_SIZE, maxPageSize)
  const rawSize = toInt(req.pageSize)
  const pageSize = rawSize === null || rawSize < 1 ? defaultPageSize : Math.min(rawSize, maxPageSize)
  const rawPage = toInt(req.page)
  const page = rawPage === null || rawPage < 1 ? 1 : Math.min(rawPage, MAX_PAGE)
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize }
}

export function pageMeta(total: number, window: Pick<PageWindow, 'page' | 'pageSize'>): PageMeta {
  return {
    total,
    page: window.page,
    pageSize: window.pageSize,
    totalPages: Math.max(1, Math.ceil(total / window.pageSize)),
  }
}

/** Accept a sort field only when it is on the allow-list; otherwise use the fallback. */
export function pickSortField<T extends string>(requested: unknown, allowed: readonly T[], fallback: T): T {
  return typeof requested === 'string' && (allowed as readonly string[]).includes(requested) ? (requested as T) : fallback
}

export function pickSortDirection(requested: unknown, fallback: 'asc' | 'desc' = 'desc'): 'asc' | 'desc' {
  return requested === 'asc' || requested === 'desc' ? requested : fallback
}

/**
 * `orderBy` for Prisma with the row id as the final tie-breaker, in the same direction as the
 * primary key so an index on `(column, id)`/`(column)` can still be scanned in one direction.
 */
export function stableOrderBy<F extends string>(
  field: F,
  direction: 'asc' | 'desc',
): [Record<F, 'asc' | 'desc'>, { id: 'asc' | 'desc' }] {
  return [{ [field]: direction } as Record<F, 'asc' | 'desc'>, { id: direction }]
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/**
 * Turn a "from"/"to" filter into an instant range for a timestamp column. A date-only value
 * (`YYYY-MM-DD`, what a date picker sends) is an Africa/Lagos calendar day (UTC+1, no DST): "from"
 * starts at that day's Lagos midnight and "to" includes the whole day (`lt` the next Lagos midnight).
 * Any other value is used as an exact instant. Invalid values are ignored.
 */
export function instantRangeFilter(
  from?: Date | string | null,
  to?: Date | string | null,
): { gte?: Date; lt?: Date; lte?: Date } | undefined {
  const out: { gte?: Date; lt?: Date; lte?: Date } = {}
  if (from) {
    const d = typeof from === 'string' && DATE_ONLY.test(from) ? new Date(`${from}T00:00:00+01:00`) : new Date(from)
    if (!Number.isNaN(d.getTime())) out.gte = d
  }
  if (to) {
    if (typeof to === 'string' && DATE_ONLY.test(to)) {
      const d = new Date(`${to}T00:00:00+01:00`)
      if (!Number.isNaN(d.getTime())) out.lt = new Date(d.getTime() + 86_400_000)
    } else {
      const d = new Date(to)
      if (!Number.isNaN(d.getTime())) out.lte = d
    }
  }
  return Object.keys(out).length ? out : undefined
}
