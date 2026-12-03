/**
 * Reminder and notice windows for the scheduled jobs (P4-04). Pure date rules, unit-tested.
 *
 * A run for Lagos day `today` handles every trigger date in the window `(since, today]`, where
 * `since` is the last day an earlier run already handled. The windows of consecutive runs never
 * overlap, so each reminder is produced once; after an outage the next run's window covers the
 * missed days, and only reminders that are still relevant are sent (catch-up, §P4-04).
 */
import { addDays, diffDays, formatDateOnly, parseDateOnly } from '@/lib/domain/dates'

export type ReminderKind = 'UPCOMING' | 'DUE'

export interface ReminderWindow {
  /** Last Lagos day already handled (exclusive), YYYY-MM-DD. */
  since: string
  /** Lagos day of this run (inclusive), YYYY-MM-DD. */
  today: string
}

/** Grace days after the due date before late penalties start (§2.6: penalties from day +8). */
export const GRACE_DAYS = 7
/** A run never looks back further than this many days, however long the outage was. */
export const MAX_CATCH_UP_DAYS = 14

function iso(d: Date | string): string {
  return typeof d === 'string' ? formatDateOnly(parseDateOnly(d)) : formatDateOnly(d)
}

/**
 * The window a run should handle. `lastHandled` is the run date of the job's last successful
 * run (null on the first run: only today). Clamped to `MAX_CATCH_UP_DAYS`.
 */
export function reminderWindow(today: string, lastHandled: string | null): ReminderWindow {
  const floor = iso(addDays(today, -MAX_CATCH_UP_DAYS))
  const yesterday = iso(addDays(today, -1))
  let since = lastHandled ?? yesterday
  if (since < floor) since = floor
  if (since >= today) since = yesterday
  return { since, today }
}

/** Whether `trigger` falls in `(since, today]`. */
export function isInWindow(trigger: Date | string, window: ReminderWindow): boolean {
  const t = iso(trigger)
  return t > window.since && t <= window.today
}

/**
 * Which reminder (if any) an unpaid obligation due on `dueDate` gets in this window:
 * - `UPCOMING`: `leadDays` before the due date, while the due date is still ahead;
 * - `DUE`: on the due date, or — after an outage — later during the grace days (day +1…+7).
 * When an outage covered both trigger dates, only the more relevant `DUE` reminder is sent.
 */
export function reminderKindFor(dueDate: Date | string, window: ReminderWindow, leadDays: number): ReminderKind | null {
  const due = iso(dueDate)
  if (isInWindow(due, window)) {
    return diffDays(due, window.today) <= GRACE_DAYS ? 'DUE' : null
  }
  if (leadDays > 0 && due > window.today && isInWindow(addDays(due, -leadDays), window)) return 'UPCOMING'
  return null
}

/** Last day of grace: penalties start the day after (§2.6). */
export function graceEndDate(dueDate: Date | string): string {
  return iso(addDays(dueDate, GRACE_DAYS))
}
