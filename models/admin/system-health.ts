'use server'

import { requireOwner } from '@/lib/authz/guards'
import { getSystemHealth } from '@/lib/services/system-health.service'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { SCHEDULER_ALERT_AREAS, type HealthIssue } from '@/lib/domain/system-health'

/** Owner-only operations health (P5-05): every area, with counts. */
export const getSystemHealthForOwner = async () => {
  try {
    await requireOwner()
    const staleAfterHours = await getSocietySetting('jobStaleAlertHours')
    const data = await getSystemHealth(new Date(), { staleAfterHours })
    return { success: true as const, data, error: null }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getSystemHealthForOwner',
      fallbackMessage: 'Failed to load system health.',
    })
    return { success: false as const, data: null, error: err.error }
  }
}

/**
 * Dashboard alert for the OWNER: health issues other than jobs/email (the P4-04 scheduler alert
 * already shows those). Null for everyone else or when there is nothing to show.
 */
export const getSystemHealthAlert = async () => {
  try {
    await requireOwner()
    // Jobs and email are on the P4-04 scheduler alert; skip their queries here (the page polls).
    const h = await getSystemHealth(new Date(), { includeScheduler: false })
    const issues: HealthIssue[] = h.issues.filter((i) => !SCHEDULER_ALERT_AREAS.has(i.area))
    return { success: true as const, data: issues.length > 0 ? issues : null }
  } catch {
    return { success: false as const, data: null }
  }
}
