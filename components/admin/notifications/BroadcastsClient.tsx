'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  Ban,
  CalendarClock,
  Eye,
  Mail,
  Megaphone,
  Send,
  TestTube2,
  Users,
} from 'lucide-react'
import {
  NotificationAudienceType,
  NotificationCampaignCategory,
  NotificationCampaignStatus,
  NotificationChannel,
} from '@/generated/prisma/enums'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  ALLOWED_MEMBER_LINKS,
  CAMPAIGN_CATEGORY_OPTIONS,
  CAMPAIGN_LIMITS,
  audienceLabel,
  type AudienceSpec,
} from '@/features/notification/campaigns/rules'
import type { AudienceRecipient } from '@/features/notification/campaigns/audience'
import type { CampaignListItem, CampaignPreviewResult } from '@/features/notification/campaigns/campaign.service'
import {
  cancelScheduledCampaignAction,
  previewCustomNotificationAction,
  scheduleCustomNotificationAction,
  sendCustomNotificationNowAction,
  sendCustomNotificationTestAction,
  type BroadcastsOverview,
} from '@/models/notifications/campaigns'
import { AudienceBuilder } from './AudienceBuilder'
import { SendConfirmationDialog } from './SendConfirmationDialog'

const SELECT = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm'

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

function statusBadgeClass(status: NotificationCampaignStatus): string {
  switch (status) {
    case NotificationCampaignStatus.SCHEDULED:
      return 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
    case NotificationCampaignStatus.DISPATCHING:
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
    case NotificationCampaignStatus.SENT:
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
    case NotificationCampaignStatus.CANCELLED:
      return 'bg-slate-500/15 text-slate-600 dark:text-slate-400'
    case NotificationCampaignStatus.FAILED:
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
  }
}

/**
 * Custom and bulk notifications workspace (P4-05), gated by NOTIFICATIONS_MANAGE.
 */
export function BroadcastsClient({ overview }: { overview: BroadcastsOverview }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()

  // Delivery mode: strictly separated "Send now" vs "Schedule campaign"
  const [mode, setMode] = useState<'send_now' | 'schedule'>('send_now')

  // Draft state
  const [audience, setAudience] = useState<AudienceSpec>({
    type: NotificationAudienceType.SPECIFIC_MEMBERS,
    memberIds: [],
  })
  const [selectedMembers, setSelectedMembers] = useState<AudienceRecipient[]>([])
  const [inAppEnabled, setInAppEnabled] = useState(true)
  const [emailEnabled, setEmailEnabled] = useState(true)
  const [category, setCategory] = useState<NotificationCampaignCategory>(
    NotificationCampaignCategory.ANNOUNCEMENT,
  )
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [memberLinkPath, setMemberLinkPath] = useState<string>('')
  const [templateId, setTemplateId] = useState<string>('')
  const [eventDedupeKey, setEventDedupeKey] = useState<string>('')
  const [scheduledLocal, setScheduledLocal] = useState<string>('')

  // Preview + confirmation state
  const [preview, setPreview] = useState<CampaignPreviewResult | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)

  // Cancel scheduled campaign dialog
  const [cancellingCampaign, setCancellingCampaign] = useState<CampaignListItem | null>(null)
  const [cancelReason, setCancelReason] = useState('')

  // History status filter
  const [statusFilter, setStatusFilter] = useState<string>('ALL')

  const channels: Array<typeof NotificationChannel.IN_APP | typeof NotificationChannel.EMAIL> = [
    ...(inAppEnabled ? [NotificationChannel.IN_APP] : []),
    ...(emailEnabled ? [NotificationChannel.EMAIL] : []),
  ]

  const invalidatePreview = () => {
    if (preview) setPreview(null)
  }

  const buildDraftPayload = () => ({
    audience,
    channels,
    category,
    title,
    message,
    memberLinkPath: memberLinkPath === '__none__' ? null : memberLinkPath,
    templateId: templateId || null,
    eventDedupeKey: eventDedupeKey.trim() || null,
  })

  const handlePreview = () => {
    if (channels.length === 0) {
      toast.error('Select at least one delivery channel (In-app and/or Email).')
      return
    }
    startTransition(async () => {
      const res = await previewCustomNotificationAction(buildDraftPayload())
      if (!res.success) {
        toast.error(res.error ?? 'Could not preview this message.')
        return
      }
      setPreview(res.data)
      if (res.data.recipientCount === 0) {
        toast.warning('No active members currently match this audience filter.')
      }
    })
  }

  const handleSendTest = () => {
    startTransition(async () => {
      const res = await sendCustomNotificationTestAction({
        title,
        message,
        memberLinkPath: memberLinkPath === '__none__' ? null : memberLinkPath,
        templateId: templateId || null,
        channels,
      })
      if (!res.success) {
        toast.error(res.error ?? 'Could not send test email.')
        return
      }
      toast.success('Test email sent to your own account email.')
    })
  }

  const openConfirm = () => {
    if (!preview) {
      toast.error('Preview the audience and message first.')
      return
    }
    if (preview.recipientCount === 0) {
      toast.error('Cannot send to 0 matching recipients.')
      return
    }
    if (mode === 'schedule') {
      if (!scheduledLocal) {
        toast.error('Choose a future date and time to schedule this campaign.')
        return
      }
      const parsed = new Date(scheduledLocal)
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        toast.error('Scheduled time must be in the future.')
        return
      }
    }
    setConfirmOpen(true)
  }

  const executeConfirmed = () => {
    if (!preview) return
    startTransition(async () => {
      if (mode === 'send_now') {
        const res = await sendCustomNotificationNowAction({
          ...buildDraftPayload(),
          confirmed: true,
          expectedRecipientCount: preview.recipientCount,
        })
        if (!res.success) {
          toast.error(res.error ?? 'Failed to send notification.')
          setConfirmOpen(false)
          if (res.code === 'AUDIENCE_CHANGED') setPreview(null)
          return
        }
        setConfirmOpen(false)
        setPreview(null)
        setTitle('')
        setMessage('')
        setEventDedupeKey('')
        toast.success(
          `Notification queued for ${res.data.recipientCount} member${res.data.recipientCount === 1 ? '' : 's'}.`,
        )
        router.refresh()
      } else {
        const iso = new Date(scheduledLocal).toISOString()
        const res = await scheduleCustomNotificationAction({
          ...buildDraftPayload(),
          scheduledFor: iso,
          confirmed: true,
          expectedRecipientCount: preview.recipientCount,
        })
        if (!res.success) {
          toast.error(res.error ?? 'Failed to schedule notification.')
          setConfirmOpen(false)
          if (res.code === 'AUDIENCE_CHANGED') setPreview(null)
          return
        }
        setConfirmOpen(false)
        setPreview(null)
        setTitle('')
        setMessage('')
        setEventDedupeKey('')
        setScheduledLocal('')
        toast.success('Campaign scheduled. You can cancel it any time before dispatch.')
        router.refresh()
      }
    })
  }

  const handleCancelCampaign = () => {
    if (!cancellingCampaign) return
    startTransition(async () => {
      const res = await cancelScheduledCampaignAction({
        campaignId: cancellingCampaign.id,
        reason: cancelReason.trim() || null,
      })
      if (!res.success) {
        toast.error(res.error ?? 'Could not cancel the scheduled campaign.')
        return
      }
      toast.success('Scheduled campaign cancelled.')
      setCancellingCampaign(null)
      setCancelReason('')
      router.refresh()
    })
  }

  const filteredCampaigns =
    statusFilter === 'ALL'
      ? overview.campaigns
      : overview.campaigns.filter((c) => c.status === statusFilter)

  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-xl font-semibold flex items-center gap-2'>
            <Megaphone className='w-5 h-5 text-primary' /> Custom & bulk notifications
          </h1>
          <p className='text-sm text-muted-foreground max-w-2xl'>
            Send announcements or reminders to one member, a defined member group or all active members.
            Every recipient gets their own notification and delivery record; staff accounts are never included.
          </p>
        </div>
        <Link href='/admin/notifications/templates'>
          <Button variant='outline' size='sm'>
            <Mail className='w-4 h-4 mr-1.5' /> Manage email templates
          </Button>
        </Link>
      </div>

      <Card>
        <CardHeader className='pb-3'>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <CardTitle className='text-base'>Compose notification</CardTitle>
            <div className='inline-flex rounded-lg border p-0.5 bg-muted/40'>
              <button
                type='button'
                onClick={() => setMode('send_now')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  mode === 'send_now'
                    ? 'bg-background shadow-sm text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Send className='w-3.5 h-3.5' /> Send now
              </button>
              <button
                type='button'
                onClick={() => setMode('schedule')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  mode === 'schedule'
                    ? 'bg-background shadow-sm text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <CalendarClock className='w-3.5 h-3.5' /> Schedule campaign
              </button>
            </div>
          </div>
        </CardHeader>

        <CardContent className='space-y-5'>
          <AudienceBuilder
            value={audience}
            onChange={(next) => {
              setAudience(next)
              invalidatePreview()
            }}
            selectedMembers={selectedMembers}
            onSelectedMembersChange={setSelectedMembers}
            eajoGroups={overview.eajoGroups}
            disabled={isPending}
          />

          <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
            <div className='space-y-2'>
              <Label className='text-sm font-medium'>Delivery channels</Label>
              <div className='flex flex-wrap gap-4 pt-1'>
                <label className='inline-flex items-center gap-2 text-sm cursor-pointer'>
                  <input
                    type='checkbox'
                    checked={inAppEnabled}
                    disabled={isPending}
                    onChange={(e) => {
                      setInAppEnabled(e.target.checked)
                      invalidatePreview()
                    }}
                  />
                  In-app notification
                </label>
                <label className='inline-flex items-center gap-2 text-sm cursor-pointer'>
                  <input
                    type='checkbox'
                    checked={emailEnabled}
                    disabled={isPending}
                    onChange={(e) => {
                      setEmailEnabled(e.target.checked)
                      invalidatePreview()
                    }}
                  />
                  Email (per-recipient via Resend)
                </label>
              </div>
            </div>

            <div className='space-y-1.5'>
              <Label htmlFor='campaign-category' className='text-sm font-medium'>
                Notice category
              </Label>
              <select
                id='campaign-category'
                className={SELECT}
                disabled={isPending}
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value as NotificationCampaignCategory)
                  invalidatePreview()
                }}
              >
                {CAMPAIGN_CATEGORY_OPTIONS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
            <div className='space-y-1.5'>
              <Label htmlFor='campaign-link'>In-app destination link</Label>
              <select
                id='campaign-link'
                className={SELECT}
                disabled={isPending}
                value={memberLinkPath}
                onChange={(e) => {
                  setMemberLinkPath(e.target.value)
                  invalidatePreview()
                }}
              >
                <option value='__none__'>No link</option>
                {ALLOWED_MEMBER_LINKS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div className='space-y-1.5'>
              <Label htmlFor='campaign-template'>Email template (optional)</Label>
              <select
                id='campaign-template'
                className={SELECT}
                disabled={isPending || !emailEnabled}
                value={templateId}
                onChange={(e) => {
                  setTemplateId(e.target.value)
                  invalidatePreview()
                }}
              >
                <option value=''>Default announcement template</option>
                {overview.templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.isSystem ? ' (System)' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className='space-y-1.5'>
            <Label htmlFor='campaign-title'>Headline / subject</Label>
            <Input
              id='campaign-title'
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                invalidatePreview()
              }}
              maxLength={CAMPAIGN_LIMITS.titleMax}
              placeholder='e.g. Monthly general meeting reminder'
              disabled={isPending}
            />
          </div>

          <div className='space-y-1.5'>
            <Label htmlFor='campaign-message'>Message</Label>
            <Textarea
              id='campaign-message'
              value={message}
              onChange={(e) => {
                setMessage(e.target.value)
                invalidatePreview()
              }}
              rows={5}
              maxLength={CAMPAIGN_LIMITS.messageMax}
              placeholder='Plain text; blank lines separate paragraphs. All text is automatically escaped when rendered to email.'
              disabled={isPending}
            />
            <div className='text-xs text-muted-foreground text-right'>
              {message.length} / {CAMPAIGN_LIMITS.messageMax}
            </div>
          </div>

          <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
            {mode === 'schedule' && (
              <div className='space-y-1.5'>
                <Label htmlFor='campaign-scheduled-for'>Send at (your local time)</Label>
                <Input
                  id='campaign-scheduled-for'
                  type='datetime-local'
                  value={scheduledLocal}
                  onChange={(e) => setScheduledLocal(e.target.value)}
                  disabled={isPending}
                />
                <p className='text-xs text-muted-foreground'>
                  Dispatched automatically on the next hourly scheduler run at or after this time.
                </p>
              </div>
            )}

            <div className='space-y-1.5'>
              <Label htmlFor='campaign-event-key'>
                Event deduplication key <span className='text-muted-foreground font-normal'>(optional)</span>
              </Label>
              <Input
                id='campaign-event-key'
                value={eventDedupeKey}
                onChange={(e) => {
                  setEventDedupeKey(e.target.value)
                  invalidatePreview()
                }}
                maxLength={CAMPAIGN_LIMITS.eventDedupeKeyMax}
                placeholder='e.g. agm-2026-reminder'
                disabled={isPending}
              />
              <p className='text-xs text-muted-foreground'>
                Prevents sending the same event reminder twice to the same member across campaigns.
              </p>
            </div>
          </div>

          <div className='flex flex-wrap items-center gap-2 pt-2 border-t'>
            <Button type='button' variant='secondary' onClick={handlePreview} disabled={isPending}>
              <Eye className='w-4 h-4 mr-1.5' /> Preview audience & message
            </Button>
            {emailEnabled && (
              <Button
                type='button'
                variant='outline'
                onClick={handleSendTest}
                disabled={isPending || title.trim().length < 3 || message.trim().length < 5}
              >
                <TestTube2 className='w-4 h-4 mr-1.5' /> Send test to myself
              </Button>
            )}
            <div className='flex-1' />
            <Button
              type='button'
              disabled={isPending || !preview || preview.recipientCount === 0}
              onClick={openConfirm}
            >
              {mode === 'send_now' ? (
                <>
                  <Send className='w-4 h-4 mr-1.5' /> Send now
                </>
              ) : (
                <>
                  <CalendarClock className='w-4 h-4 mr-1.5' /> Schedule campaign
                </>
              )}
            </Button>
          </div>

          {preview && (
            <div className='rounded-lg border bg-muted/20 p-4 space-y-4'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <div className='flex items-center gap-2 text-sm font-semibold'>
                  <Users className='w-4 h-4 text-primary' />
                  <span>
                    {preview.recipientCount} matching active member
                    {preview.recipientCount === 1 ? '' : 's'}
                  </span>
                </div>
                {preview.requiresConfirmation && (
                  <span className='rounded bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300'>
                    Explicit confirmation required before sending
                  </span>
                )}
              </div>

              {preview.excludedCount > 0 && (
                <p className='text-xs text-amber-700 dark:text-amber-300'>
                  {preview.excludedCount} selected ID{preview.excludedCount === 1 ? '' : 's'} excluded
                  (inactive, staff, or unknown account).
                </p>
              )}

              {preview.sampleRecipients.length > 0 && (
                <div className='space-y-1'>
                  <div className='text-xs text-muted-foreground'>
                    Sample recipients (first {preview.sampleRecipients.length} of {preview.recipientCount}):
                  </div>
                  <div className='flex flex-wrap gap-1.5'>
                    {preview.sampleRecipients.map((r) => (
                      <span
                        key={r.id}
                        className='rounded bg-background border px-2 py-0.5 text-xs'
                      >
                        {r.name}
                        {r.memberNumber ? ` (${r.memberNumber})` : ''}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className='grid grid-cols-1 lg:grid-cols-2 gap-4'>
                {preview.inAppPreview && (
                  <div className='space-y-1.5'>
                    <div className='text-xs font-medium text-muted-foreground'>In-app preview</div>
                    <div className='rounded-md border bg-background p-3 space-y-1'>
                      <div className='text-sm font-semibold'>{preview.inAppPreview.title}</div>
                      <p className='text-xs whitespace-pre-wrap text-muted-foreground'>
                        {preview.inAppPreview.message}
                      </p>
                      {preview.inAppPreview.linkPath && (
                        <div className='text-[11px] text-primary pt-1'>
                          Link: {preview.inAppPreview.linkPath}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {preview.emailPreview && (
                  <div className='space-y-1.5'>
                    <div className='text-xs font-medium text-muted-foreground'>
                      Email preview ({preview.emailPreview.templateName}) — Subject:{' '}
                      <span className='text-foreground'>{preview.emailPreview.subject}</span>
                    </div>
                    <iframe
                      title='Email preview'
                      sandbox=''
                      srcDoc={preview.emailPreview.html}
                      className='w-full h-64 rounded-md border bg-white'
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <div className='space-y-3'>
        <div className='flex flex-col sm:flex-row sm:items-center justify-between gap-2'>
          <h2 className='text-base font-semibold'>Scheduled & sent campaigns</h2>
          <HorizontalScrollStrip activeKey={statusFilter} label='Filter campaigns by status' contentClassName='gap-1.5 pb-1'>
            {(['ALL', 'SCHEDULED', 'SENT', 'CANCELLED', 'FAILED'] as const).map((st) => (
              <Button
                key={st}
                type='button'
                size='sm'
                aria-pressed={statusFilter === st}
                variant={statusFilter === st ? 'default' : 'outline'}
                className='shrink-0 whitespace-nowrap'
                onClick={() => setStatusFilter(st)}
              >
                {st === 'ALL' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
              </Button>
            ))}
          </HorizontalScrollStrip>
        </div>

        {/* Stacked mobile cards */}
        <div className='space-y-3 md:hidden'>
          {filteredCampaigns.length === 0 ? (
            <Card className='p-6 text-center text-sm text-muted-foreground'>
              No campaigns found.
            </Card>
          ) : (
            filteredCampaigns.map((c) => (
              <Card key={c.id} className='p-3.5 space-y-2.5 text-xs'>
                <div className='flex items-start justify-between gap-2'>
                  <div className='min-w-0'>
                    <Link
                      href={`/admin/notifications/broadcasts/${c.id}`}
                      className='font-medium text-sm text-primary hover:underline block truncate'
                    >
                      {c.title}
                    </Link>
                    <div className='text-muted-foreground mt-0.5'>
                      {audienceLabel(c.audienceType)} ·{' '}
                      {c.channels
                        .map((ch) => (ch === NotificationChannel.IN_APP ? 'In-app' : 'Email'))
                        .join(' + ')}
                      {c.category === NotificationCampaignCategory.ESSENTIAL ? ' · Essential' : ''}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 inline-flex rounded px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass(c.status)}`}
                  >
                    {c.status}
                  </span>
                </div>

                <div className='grid grid-cols-2 gap-x-3 gap-y-1 pt-2 border-t border-border/60'>
                  <div>
                    <div className='text-[11px] text-muted-foreground'>Recipients</div>
                    <div className='font-medium text-foreground'>
                      {c.recipientCount} member{c.recipientCount === 1 ? '' : 's'}
                    </div>
                  </div>
                  <div className='text-right'>
                    <div className='text-[11px] text-muted-foreground'>Time (Lagos)</div>
                    <div className='font-medium text-foreground'>
                      {c.status === NotificationCampaignStatus.SCHEDULED
                        ? formatDateTime(c.scheduledFor)
                        : c.dispatchedAt
                          ? formatDateTime(c.dispatchedAt)
                          : formatDateTime(c.createdAt)}
                    </div>
                  </div>
                  {c.status === NotificationCampaignStatus.SENT && (
                    <div className='col-span-2 text-[11px] text-muted-foreground'>
                      {c.enqueuedInAppCount > 0 && (
                        <span>
                          In-app: {c.delivery.inAppRead}/{c.delivery.inAppDelivered} read
                        </span>
                      )}
                      {c.enqueuedInAppCount > 0 && c.enqueuedEmailCount > 0 && ' · '}
                      {c.enqueuedEmailCount > 0 && (
                        <span>
                          Email: {c.delivery.emailSent + c.delivery.emailDelivered} sent
                          {c.delivery.emailPending > 0 ? `, ${c.delivery.emailPending} pending` : ''}
                          {c.delivery.emailFailed > 0 ? (
                            <span className='text-rose-600 font-medium'>
                              , {c.delivery.emailFailed} failed
                            </span>
                          ) : null}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className='flex items-center justify-between gap-2 pt-2 border-t border-border/60'>
                  <span className='text-[11px] text-muted-foreground truncate'>By {c.createdByName}</span>
                  <div className='flex items-center gap-2 shrink-0'>
                    <Link
                      href={`/admin/notifications/broadcasts/${c.id}`}
                      className='text-xs font-medium text-primary hover:underline'
                    >
                      Details
                    </Link>
                    {c.status === NotificationCampaignStatus.SCHEDULED && (
                      <Button
                        type='button'
                        size='sm'
                        variant='outline'
                        disabled={isPending}
                        onClick={() => setCancellingCampaign(c)}
                      >
                        <Ban className='w-3.5 h-3.5 mr-1' /> Cancel
                      </Button>
                    )}
                  </div>
                </div>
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
                    <th className='p-3'>Headline</th>
                    <th className='p-3'>Audience</th>
                    <th className='p-3'>Status</th>
                    <th className='p-3'>Recipients / delivery</th>
                    <th className='p-3'>Time (Lagos)</th>
                    <th className='p-3'>Created by</th>
                    <th className='p-3 text-right'>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCampaigns.length === 0 ? (
                    <tr>
                      <td colSpan={7} className='p-6 text-center text-sm text-muted-foreground'>
                        No campaigns found.
                      </td>
                    </tr>
                  ) : (
                    filteredCampaigns.map((c) => (
                      <tr key={c.id} className='border-b last:border-0'>
                        <td className='p-3'>
                          <Link
                            href={`/admin/notifications/broadcasts/${c.id}`}
                            className='font-medium text-primary hover:underline'
                          >
                            {c.title}
                          </Link>
                          <div className='text-xs text-muted-foreground'>
                            {c.channels
                              .map((ch) => (ch === NotificationChannel.IN_APP ? 'In-app' : 'Email'))
                              .join(' + ')}
                            {c.category === NotificationCampaignCategory.ESSENTIAL ? ' · Essential' : ''}
                          </div>
                        </td>
                        <td className='p-3 text-xs'>{audienceLabel(c.audienceType)}</td>
                        <td className='p-3'>
                          <span
                            className={`inline-flex rounded px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass(c.status)}`}
                          >
                            {c.status}
                          </span>
                        </td>
                        <td className='p-3 text-xs'>
                          <div>
                            {c.recipientCount} member{c.recipientCount === 1 ? '' : 's'}
                          </div>
                          {c.status === NotificationCampaignStatus.SENT && (
                            <div className='text-[11px] text-muted-foreground'>
                              {c.enqueuedInAppCount > 0 && (
                                <span>
                                  In-app: {c.delivery.inAppRead}/{c.delivery.inAppDelivered} read
                                </span>
                              )}
                              {c.enqueuedInAppCount > 0 && c.enqueuedEmailCount > 0 && ' · '}
                              {c.enqueuedEmailCount > 0 && (
                                <span>
                                  Email: {c.delivery.emailSent + c.delivery.emailDelivered} sent
                                  {c.delivery.emailPending > 0 ? `, ${c.delivery.emailPending} pending` : ''}
                                  {c.delivery.emailFailed > 0 ? (
                                    <span className='text-rose-600 font-medium'>
                                      , {c.delivery.emailFailed} failed
                                    </span>
                                  ) : null}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className='p-3 text-xs'>
                          {c.status === NotificationCampaignStatus.SCHEDULED
                            ? `Scheduled: ${formatDateTime(c.scheduledFor)}`
                            : c.dispatchedAt
                              ? `Sent: ${formatDateTime(c.dispatchedAt)}`
                              : formatDateTime(c.createdAt)}
                        </td>
                        <td className='p-3 text-xs'>{c.createdByName}</td>
                        <td className='p-3 text-right space-x-2'>
                          <Link
                            href={`/admin/notifications/broadcasts/${c.id}`}
                            className='text-xs text-primary hover:underline'
                          >
                            Details
                          </Link>
                          {c.status === NotificationCampaignStatus.SCHEDULED && (
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              disabled={isPending}
                              onClick={() => setCancellingCampaign(c)}
                            >
                              <Ban className='w-3.5 h-3.5 mr-1' /> Cancel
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
      </div>

      {preview && (
        <SendConfirmationDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          mode={mode}
          audienceType={audience.type}
          recipientCount={preview.recipientCount}
          channels={channels}
          category={category}
          title={title}
          scheduledForDisplay={
            mode === 'schedule' && scheduledLocal
              ? formatDateTime(new Date(scheduledLocal).toISOString())
              : null
          }
          requiresExplicitPhrase={preview.requiresConfirmation}
          busy={isPending}
          onConfirm={executeConfirmed}
        />
      )}

      <Dialog
        open={Boolean(cancellingCampaign)}
        onOpenChange={(o) => !isPending && !o && setCancellingCampaign(null)}
      >
        <DialogContent mobileSheet>
          <DialogHeader>
            <DialogTitle>Cancel scheduled campaign</DialogTitle>
            <DialogDescription>
              Cancel “{cancellingCampaign?.title}” scheduled for{' '}
              {formatDateTime(cancellingCampaign?.scheduledFor ?? null)}? No member notifications will be sent.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className='space-y-1.5'>
              <Label htmlFor='cancel-campaign-reason'>Reason (optional)</Label>
              <Input
                id='cancel-campaign-reason'
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                maxLength={500}
                placeholder='e.g. Date of meeting changed'
                disabled={isPending}
              />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              disabled={isPending}
              onClick={() => setCancellingCampaign(null)}
            >
              Keep scheduled
            </Button>
            <Button
              type='button'
              variant='destructive'
              disabled={isPending}
              onClick={handleCancelCampaign}
            >
              {isPending ? 'Cancelling…' : 'Cancel campaign'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
