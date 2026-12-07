/**
 * Scheduled custom-notification dispatch job (P4-05).
 *
 * Registered in `lib/jobs/registry.ts` with `cadence: 'frequent'` (runs hourly before
 * `notification-dispatch`, and also in the daily set). Pure, idempotent, catch-up by timestamp:
 * every `SCHEDULED` campaign with `scheduledFor <= now` is claimed atomically, expanded into
 * per-recipient `Notification` rows, and marked `SENT`. Campaigns scheduled for the future or
 * cancelled before dispatch are never sent.
 */
import { dispatchDueCampaigns, type DispatchDueCampaignsSummary } from '@/features/notification/campaigns/campaign.service'
import type { JobBatchOptions } from '@/lib/jobs/batch'

export interface ScheduledCampaignsJobOptions extends JobBatchOptions {
  now?: Date
}

export async function runScheduledCampaignsJob(
  options: ScheduledCampaignsJobOptions = {},
): Promise<DispatchDueCampaignsSummary> {
  return dispatchDueCampaigns({
    now: options.now ?? new Date(),
    afterId: options.afterId,
    limit: options.limit,
  })
}
