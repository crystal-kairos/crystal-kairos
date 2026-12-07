/**
 * Bounded, resumable iteration for job functions (P4-04).
 *
 * Job functions stay pure and catch-up by date; these options only decide *which slice* of their
 * work one call handles, so the registry (`lib/jobs/registry.ts`) can stop inside a time budget
 * and resume from the stored cursor. Without options a job processes everything, as before.
 */
export interface JobBatchOptions {
  /** Resume after this cursor (exclusive). Opaque to callers; `nextCursor` of the previous call. */
  afterId?: string | null
  /** Handle at most this many items in this call. Omitted: all of them. */
  limit?: number
  /** Restrict the job to these members (tests and targeted re-runs). Never taken from a request. */
  memberIds?: string[]
}

export interface JobBatchResult {
  /** Where the next call resumes; `null` when the job has nothing left for this date. */
  nextCursor: string | null
}

const DEFAULT_PAGE = 50

/**
 * Pages through `fetch` in id order (`id > afterId`), calling `handle` for each row until the rows
 * run out (`nextCursor = null`) or `limit` rows were handled (`nextCursor` = last id handled).
 */
export async function forEachInBatches<T extends { id: string }>(
  options: { afterId?: string | null; limit?: number; pageSize?: number },
  fetch: (afterId: string | undefined, take: number) => Promise<T[]>,
  handle: (row: T) => Promise<void>,
): Promise<{ nextCursor: string | null; handled: number }> {
  const pageSize = Math.max(1, options.pageSize ?? DEFAULT_PAGE)
  let remaining = options.limit ?? Number.POSITIVE_INFINITY
  let cursor = options.afterId ?? undefined
  let handled = 0
  for (;;) {
    // Limit reached: there may be more. '' means "from the start" (nothing handled yet).
    if (remaining <= 0) return { nextCursor: cursor ?? '', handled }
    const take = Math.min(pageSize, remaining)
    const rows = await fetch(cursor, take)
    for (const row of rows) {
      await handle(row)
      handled++
      remaining--
      cursor = row.id
    }
    if (rows.length < take) return { nextCursor: null, handled }
  }
}

/** `where` fragment for `id > afterId`. */
export function idAfter(afterId: string | undefined) {
  return afterId ? { id: { gt: afterId } } : {}
}

/** Splits a phased cursor `PHASE:id` (penalties, recovery). */
export function parsePhasedCursor<P extends string>(
  cursor: string | null | undefined,
  phases: readonly P[],
): { phaseIndex: number; afterId: string | undefined } {
  if (!cursor) return { phaseIndex: 0, afterId: undefined }
  const sep = cursor.indexOf(':')
  const phase = (sep < 0 ? cursor : cursor.slice(0, sep)) as P
  const idx = phases.indexOf(phase)
  if (idx < 0) return { phaseIndex: 0, afterId: undefined }
  const id = sep < 0 ? '' : cursor.slice(sep + 1)
  return { phaseIndex: idx, afterId: id || undefined }
}
