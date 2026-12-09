'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Ban, RefreshCw } from 'lucide-react'
import {
  NotificationCampaignCategory,
  NotificationCampaignStatus,
  NotificationChannel,
  NotificationStatus,
} from '@/generated/prisma/enums'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { audienceLabel } from '@/features/notification/campaigns/rules'
import type { CampaignDetail } from '@/features/notification/campaigns/campaign.service'
import {
  cancelScheduledCampaignAction,
  retryCampaignEmailAction,
} from '@/models/notifications/campaigns'

function formatDateTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Lagos',
  })
}

function deliveryStatusBadge(status: NotificationStatus, readAt: string | null): string {
  if (readAt) return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
  switch (status) {
    case NotificationStatus.DELIVERED:
    case NotificationStatus.SENT:
    case NotificationStatus.READ:
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
    case NotificationStatus.PENDING:
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
    case NotificationStatus.FAILED:
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
  }
}

/**
 * Campaign delivery detail view (P4-05): shows per-recipient delivery rows and allows retrying
 * individual failed emails without affecting any other recipient.
 */
export function CampaignDetailClient({
  detail,
  channelFilter,
  statusFilter,
}: {
  detail: CampaignDetail
  channelFilter: string | null
  statusFilter: string | null
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [retryingId, setRetryingId] = useState<string | null>(null)

  const handleCancel = () => {
    startTransition(async () => {
      const res = await cancelScheduledCampaignAction({ campaignId: detail.id })
      if (!res.success) {
        toast.error(res.error ?? 'Could not cancel the campaign.')
        return
      }
      toast.success('Scheduled campaign cancelled.')
      router.refresh()
    })
  }

  const handleRetryEmail = (notificationId: string) => {
    setRetryingId(notificationId)
    startTransition(async () => {
      const res = await retryCampaignEmailAction({ campaignId: detail.id, notificationId })
      setRetryingId(null)
      if (!res.success) {
        toast.error(res.error ?? 'Could not retry email delivery.')
        return
      }
      if (res.data.delivered) toast.success('Email delivery retried and accepted by provider.')
      else toast.error(res.data.error ?? 'Retry attempt failed.')
      router.refresh()
    })
  }

  const basePath = `/admin/notifications/broadcasts/${detail.id}`
  const buildFilterUrl = (next: { channel?: string | null; status?: string | null; page?: number }) => {
    const sp = new URLSearchParams()
    const ch = next.channel !== undefined ? next.channel : channelFilter
    const st = next.status !== undefined ? next.status : statusFilter
    if (ch) sp.set('channel', ch)
    if (st) sp.set('status', st)
    if (next.page && next.page > 1) sp.set('page', String(next.page))
    const q = sp.toString()
    return q ? `${basePath}?${q}` : basePath
  }

  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='space-y-1'>
          <Link
            href='/admin/notifications/broadcasts'
            className='inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline'
          >
            <ArrowLeft className='w-3.5 h-3.5' /> Back to broadcasts
          </Link>
          <h1 className='text-xl font-semibold'>{detail.title}</h1>
          <p className='text-xs text-muted-foreground'>
            {audienceLabel(detail.audienceType)} ·{' '}
            {detail.category === NotificationCampaignCategory.ESSENTIAL ? 'Essential notice' : 'Announcement'} ·
            Created by {detail.createdByName} on {formatDateTime(detail.createdAt)} (Lagos)
          </p>
        </div>

        {detail.status === NotificationCampaignStatus.SCHEDULED && (
          <Button variant='destructive' size='sm' disabled={isPending} onClick={handleCancel}>
            <Ban className='w-4 h-4 mr-1.5' /> Cancel scheduled send
          </Button>
        )}
      </div>

      <div className='grid grid-cols-2 md:grid-cols-4 gap-3'>
        <Card>
          <CardContent className='p-4'>
            <div className='text-xs text-muted-foreground'>Status</div>
            <div className='text-lg font-semibold mt-1'>{detail.status}</div>
            <div className='text-[11px] text-muted-foreground mt-0.5'>
              {detail.status === NotificationCampaignStatus.SCHEDULED
                ? `Scheduled: ${formatDateTime(detail.scheduledFor)}`
                : detail.dispatchedAt
                  ? `Dispatched: ${formatDateTime(detail.dispatchedAt)}`
                  : detail.cancelledAt
                    ? `Cancelled: ${formatDateTime(detail.cancelledAt)}`
                    : '—'}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className='p-4'>
            <div className='text-xs text-muted-foreground'>Matched members</div>
            <div className='text-lg font-semibold mt-1'>{detail.recipientCount}</div>
            <div className='text-[11px] text-muted-foreground mt-0.5'>
              {detail.confirmedLargeSend ? 'Large send explicitly confirmed' : 'Standard send'}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className='p-4'>
            <div className='text-xs text-muted-foreground'>In-app notifications</div>
            <div className='text-lg font-semibold mt-1'>{detail.delivery.inAppDelivered}</div>
            <div className='text-[11px] text-muted-foreground mt-0.5'>
              {detail.delivery.inAppRead} read by recipients
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className='p-4'>
            <div className='text-xs text-muted-foreground'>Email deliveries</div>
            <div className='text-lg font-semibold mt-1'>
              {detail.delivery.emailSent + detail.delivery.emailDelivered} sent
            </div>
            <div className='text-[11px] text-muted-foreground mt-0.5'>
              {detail.delivery.emailPending} pending ·{' '}
              <span className={detail.delivery.emailFailed > 0 ? 'text-rose-600 font-medium' : ''}>
                {detail.delivery.emailFailed} failed
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className='pb-2'>
          <CardTitle className='text-sm'>Message content</CardTitle>
        </CardHeader>
        <CardContent className='space-y-2 text-sm'>
          <p className='whitespace-pre-wrap'>{detail.message}</p>
          <div className='flex flex-wrap gap-4 pt-2 text-xs text-muted-foreground border-t'>
            <span>
              Channels:{' '}
              {detail.channels
                .map((c) => (c === NotificationChannel.IN_APP ? 'In-app' : 'Email'))
                .join(', ')}
            </span>
            {detail.templateName && <span>Template: {detail.templateName}</span>}
            {detail.eventDedupeKey && <span>Event key: {detail.eventDedupeKey}</span>}
            {detail.cancellationReason && <span>Cancellation reason: {detail.cancellationReason}</span>}
            {detail.errorMsg && <span className='text-rose-600'>Error: {detail.errorMsg}</span>}
          </div>
        </CardContent>
      </Card>

      <div className='space-y-3'>
        <div className='flex flex-col sm:flex-row sm:items-center justify-between gap-2'>
          <h2 className='text-base font-semibold'>
            Per-recipient delivery records ({detail.recipientsTotal})
          </h2>
          <HorizontalScrollStrip
            activeKey={`${channelFilter ?? 'ALL'}-${statusFilter ?? 'ALL'}`}
            label='Filter recipients'
            contentClassName='gap-1.5 pb-1 text-xs'
          >
            <Link
              href={buildFilterUrl({ channel: null, status: null, page: 1 })}
              aria-current={!channelFilter && !statusFilter ? 'page' : undefined}
              className='shrink-0'
            >
              <Button size='sm' variant={!channelFilter && !statusFilter ? 'default' : 'outline'}>
                All
              </Button>
            </Link>
            <Link
              href={buildFilterUrl({ channel: NotificationChannel.EMAIL, status: null, page: 1 })}
              aria-current={channelFilter === NotificationChannel.EMAIL && !statusFilter ? 'page' : undefined}
              className='shrink-0'
            >
              <Button
                size='sm'
                variant={channelFilter === NotificationChannel.EMAIL && !statusFilter ? 'default' : 'outline'}
              >
                Email
              </Button>
            </Link>
            <Link
              href={buildFilterUrl({ channel: NotificationChannel.IN_APP, status: null, page: 1 })}
              aria-current={channelFilter === NotificationChannel.IN_APP && !statusFilter ? 'page' : undefined}
              className='shrink-0'
            >
              <Button
                size='sm'
                variant={channelFilter === NotificationChannel.IN_APP && !statusFilter ? 'default' : 'outline'}
              >
                In-app
              </Button>
            </Link>
            <Link
              href={buildFilterUrl({
                channel: NotificationChannel.EMAIL,
                status: NotificationStatus.FAILED,
                page: 1,
              })}
              aria-current={statusFilter === NotificationStatus.FAILED ? 'page' : undefined}
              className='shrink-0'
            >
              <Button
                size='sm'
                variant={statusFilter === NotificationStatus.FAILED ? 'default' : 'outline'}
              >
                Failed emails
              </Button>
            </Link>
          </HorizontalScrollStrip>
        </div>

        {/* Stacked mobile cards */}
        <div className='space-y-3 md:hidden'>
          {detail.recipients.length === 0 ? (
            <Card className='p-6 text-center text-sm text-muted-foreground'>
              {detail.status === NotificationCampaignStatus.SCHEDULED
                ? 'No notifications created yet — this campaign has not dispatched.'
                : 'No delivery rows match this filter.'}
            </Card>
          ) : (
            detail.recipients.map((r) => (
              <Card key={r.id} className='p-3.5 space-y-2 text-xs'>
                <div className='flex items-start justify-between gap-2'>
                  <div className='min-w-0'>
                    <div className='font-medium text-foreground truncate'>{r.recipientName}</div>
                    {r.memberNumber && (
                      <div className='text-[11px] text-muted-foreground'>{r.memberNumber}</div>
                    )}
                  </div>
                  <span
                    className={`shrink-0 inline-flex rounded px-2 py-0.5 text-[11px] font-medium ${deliveryStatusBadge(r.status, r.readAt)}`}
                  >
                    {r.channel === NotificationChannel.IN_APP && r.readAt ? 'READ' : r.status}
                  </span>
                </div>
                <div className='grid grid-cols-2 gap-x-3 gap-y-1 pt-2 border-t border-border/60'>
                  <div>
                    <span className='text-muted-foreground'>Channel: </span>
                    <span className='font-medium'>
                      {r.channel === NotificationChannel.IN_APP ? 'In-app' : 'Email'}
                    </span>
                  </div>
                  <div className='text-right'>
                    <span className='text-muted-foreground'>Attempts: </span>
                    <span className='font-medium'>{r.attemptCount}</span>
                  </div>
                  <div className='col-span-2 text-muted-foreground'>
                    {r.readAt
                      ? `Read: ${formatDateTime(r.readAt)}`
                      : r.deliveredAt
                        ? `Delivered: ${formatDateTime(r.deliveredAt)}`
                        : r.sentAt
                          ? `Sent: ${formatDateTime(r.sentAt)}`
                          : r.failedAt
                            ? `Failed: ${formatDateTime(r.failedAt)}`
                            : 'Pending'}
                  </div>
                  {r.errorMsg && (
                    <div className='col-span-2 text-rose-600 dark:text-rose-400 break-words'>
                      {r.errorMsg}
                    </div>
                  )}
                </div>
                {r.channel === NotificationChannel.EMAIL && r.status === NotificationStatus.FAILED && (
                  <div className='pt-2 border-t border-border/60 flex justify-end'>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      disabled={isPending}
                      onClick={() => handleRetryEmail(r.id)}
                    >
                      <RefreshCw className='w-3.5 h-3.5 mr-1' />
                      {retryingId === r.id ? 'Retrying…' : 'Retry'}
                    </Button>
                  </div>
                )}
              </Card>
            ))
          )}
        </div>

        <Card className='hidden md:block'>
          <CardContent className='p-0'>
            <ScrollableTable>
              <table className='w-full text-sm'>
                <thead className='text-left text-xs text-muted-foreground border-b'>
                  <tr>
                    <th className='p-3'>Member</th>
                    <th className='p-3'>Channel</th>
                    <th className='p-3'>Status</th>
                    <th className='p-3'>Attempts</th>
                    <th className='p-3'>Timestamp</th>
                    <th className='p-3'>Details</th>
                    <th className='p-3 text-right'>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.recipients.length === 0 ? (
                    <tr>
                      <td colSpan={7} className='p-6 text-center text-sm text-muted-foreground'>
                        {detail.status === NotificationCampaignStatus.SCHEDULED
                          ? 'No notifications created yet — this campaign has not dispatched.'
                          : 'No delivery rows match this filter.'}
                      </td>
                    </tr>
                  ) : (
                    detail.recipients.map((r) => (
                      <tr key={r.id} className='border-b last:border-0'>
                        <td className='p-3'>
                          <div className='font-medium text-xs'>{r.recipientName}</div>
                          {r.memberNumber && (
                            <div className='text-[11px] text-muted-foreground'>{r.memberNumber}</div>
                          )}
                        </td>
                        <td className='p-3 text-xs'>
                          {r.channel === NotificationChannel.IN_APP ? 'In-app' : 'Email'}
                        </td>
                        <td className='p-3'>
                          <span
                            className={`inline-flex rounded px-2 py-0.5 text-[11px] font-medium ${deliveryStatusBadge(r.status, r.readAt)}`}
                          >
                            {r.channel === NotificationChannel.IN_APP && r.readAt ? 'READ' : r.status}
                          </span>
                        </td>
                        <td className='p-3 text-xs'>{r.attemptCount}</td>
                        <td className='p-3 text-xs'>
                          {r.readAt
                            ? `Read: ${formatDateTime(r.readAt)}`
                            : r.deliveredAt
                              ? `Delivered: ${formatDateTime(r.deliveredAt)}`
                              : r.sentAt
                                ? `Sent: ${formatDateTime(r.sentAt)}`
                                : r.failedAt
                                  ? `Failed: ${formatDateTime(r.failedAt)}`
                                  : 'Pending'}
                        </td>
                        <td className='p-3 text-xs text-muted-foreground max-w-xs truncate'>
                          {r.errorMsg ?? '—'}
                        </td>
                        <td className='p-3 text-right'>
                          {r.channel === NotificationChannel.EMAIL && r.status === NotificationStatus.FAILED && (
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              disabled={isPending}
                              onClick={() => handleRetryEmail(r.id)}
                            >
                              <RefreshCw className='w-3.5 h-3.5 mr-1' />
                              {retryingId === r.id ? 'Retrying…' : 'Retry'}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </ScrollableTable>
          </CardContent>
        </Card>

        {detail.recipientsTotalPages > 1 && (
          <div className='flex items-center justify-between text-xs'>
            <span className='text-muted-foreground'>
              Page {detail.recipientsPage} of {detail.recipientsTotalPages}
            </span>
            <div className='flex gap-2'>
              {detail.recipientsPage > 1 && (
                <Link href={buildFilterUrl({ page: detail.recipientsPage - 1 })}>
                  <Button size='sm' variant='outline'>
                    Previous
                  </Button>
                </Link>
              )}
              {detail.recipientsPage < detail.recipientsTotalPages && (
                <Link href={buildFilterUrl({ page: detail.recipientsPage + 1 })}>
                  <Button size='sm' variant='outline'>
                    Next
                  </Button>
                </Link>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
