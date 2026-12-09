/**
 * Admin dashboard helpers (UF-06). Pure and client-safe.
 */

/**
 * Link from a dashboard "recent admin action" row to the same event on `/admin/activity`.
 * The activity page searches event ids (UF-03), so `?q=<eventId>` lists exactly that event.
 */
export function buildActivityEventHref(eventId: string): string {
  return `/admin/activity?${new URLSearchParams({ q: eventId }).toString()}`
}

/** Short form of a long id (uuid) for a table cell; the full id stays in the link and title. */
export function shortEntityId(id: string | null | undefined): string | null {
  if (!id) return null
  return id.length > 12 ? `${id.slice(0, 8)}…` : id
}

const LAGOS_DATE_TIME = new Intl.DateTimeFormat('en-NG', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

/** Date and time of an event in Lagos, e.g. "8 Dec, 14:05". */
export function formatDashboardEventTime(value: Date | string): string {
  return LAGOS_DATE_TIME.format(new Date(value))
}
