'use server'

import { requireOwner } from '@/lib/authz/guards'
import { getSchedulerHealth, type SchedulerHealth } from '@/lib/jobs/registry'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { toActionErrorResult } from '@/lib/errors/to-action-result'

/** Scheduled-job health for the owner (P4-04): last success per job, failures, email backlog. */
export const getSchedulerHealthForOwner = async () => {
  try {
    await requireOwner()
    const staleAfterHours = await getSocietySetting('jobStaleAlertHours')
    const data: SchedulerHealth = await getSchedulerHealth(new Date(), staleAfterHours)
    return { success: true as const, data, error: null }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getSchedulerHealthForOwner',
      fallbackMessage: 'Failed to load scheduled jobs.',
    })
    return { success: false as const, data: null, error: err.error }
  }
}

/**
 * Dashboard alert for the OWNER: jobs with no success within `jobStaleAlertHours` (36 h), failed
 * runs and emails that could not be delivered. Null for everyone else or when all is well.
 */
export const getSchedulerAlert = async () => {
  try {
    await requireOwner()
    const staleAfterHours = await getSocietySetting('jobStaleAlertHours')
    const h = await getSchedulerHealth(new Date(), staleAfterHours)
    if (h.staleJobs.length === 0 && h.failedJobs.length === 0 && h.undeliverableEmails === 0) {
      return { success: true as const, data: null }
    }
    return {
      success: true as const,
      data: {
        staleJobs: h.staleJobs,
        failedJobs: h.failedJobs,
        undeliverableEmails: h.undeliverableEmails,
        staleAfterHours,
      },
    }
  } catch {
    return { success: false as const, data: null }
  }
}
