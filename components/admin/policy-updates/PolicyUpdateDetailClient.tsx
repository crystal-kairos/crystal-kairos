'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  Eye,
  Loader2,
  Mail,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react'
import {
  NotificationAudienceType,
  NotificationCampaignCategory,
  NotificationChannel,
  NotificationStatus,
  PolicyUpdateStatus,
} from '@/generated/prisma/enums'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { SendConfirmationDialog } from '@/components/admin/notifications/SendConfirmationDialog'
import { POLICY_NOTICE_LIMITS, policyChangeKindLabel } from '@/lib/domain/policy-notice'
import type { PolicyUpdateDraftDetail } from '@/lib/services/policy-notice.service'
import type { CampaignPreviewResult } from '@/features/notification/campaigns/campaign.service'
import {
  discardPolicyUpdateDraftAction,
  previewPolicyUpdateDraftAction,
  regeneratePolicyUpdateDraftAction,
  retryPolicyUpdateEmailAction,
  sendPolicyUpdateDraftAction,
  sendPolicyUpdateTestAction,
  updatePolicyUpdateDraftAction,
} from '@/models/notifications/policy-notices'

const SELECT_CLASS = 'h-9 rounded-md border border-input bg-background px-2.5 text-sm w-full'

function formatDateTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-NG', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function PolicyUpdateDetailClient({
  detail,
  channelFilter,
  statusFilter,
  canManageNotifications,
}: {
  detail: PolicyUpdateDraftDetail
  channelFilter: NotificationChannel | null
  statusFilter: NotificationStatus | null
  canManageNotifications: boolean
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [title, setTitle] = useState(detail.title)
  const [bodyText, setBodyText] = useState(detail.bodyText)
  const [templateId, setTemplateId] = useState<string>(detail.templateId ?? '')
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(detail.updatedAt)
  const [preview, setPreview] = useState<CampaignPreviewResult | null>(detail.preview)
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [sendDialogOpen, setSendDialogOpen] = useState(false)
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false)
  const [discardReason, setDiscardReason] = useState('')
  const [retryingId, setRetryingId] = useState<string | null>(null)

  const isDraft = detail.status === PolicyUpdateStatus.DRAFT
  const hasUnsavedEdits =
    title !== detail.title ||
    bodyText !== detail.bodyText ||
    (templateId || null) !== detail.templateId

  const refreshPreview = () => {
    setErrorBanner(null)
    startTransition(async () => {
      const res = await previewPolicyUpdateDraftAction({
        id: detail.id,
        title,
        bodyText,
        templateId: templateId || null,
      })
      if (!res.success) {
        setErrorBanner(res.error ?? 'Could not refresh preview.')
        toast.error(res.error ?? 'Could not refresh preview.')
        return
      }
      setPreview(res.data)
      toast.success('Preview updated.')
    })
  }

  const handleSave = () => {
    setErrorBanner(null)
    startTransition(async () => {
      const res = await updatePolicyUpdateDraftAction({
        id: detail.id,
        title,
        bodyText,
        templateId: templateId || null,
        expectedUpdatedAt,
      })
      if (!res.success) {
        setErrorBanner(res.error ?? 'Failed to save draft.')
        toast.error(res.error ?? 'Failed to save draft.')
        return
      }
      setExpectedUpdatedAt(res.data.updatedAt)
      toast.success('Draft saved.')
      router.refresh()
    })
  }

  const handleRegenerate = () => {
    setErrorBanner(null)
    startTransition(async () => {
      const res = await regeneratePolicyUpdateDraftAction({ id: detail.id })
      if (!res.success) {
        setErrorBanner(res.error ?? 'Could not regenerate draft text.')
        toast.error(res.error ?? 'Could not regenerate draft text.')
        return
      }
      setTitle(res.data.title)
      setBodyText(res.data.bodyText)
      setExpectedUpdatedAt(res.data.updatedAt)
      toast.success('Draft copy reset from the recorded changes.')
      router.refresh()
    })
  }

  const handleSendTest = () => {
    setErrorBanner(null)
    startTransition(async () => {
      const res = await sendPolicyUpdateTestAction({
        id: detail.id,
        title,
        bodyText,
        templateId: templateId || null,
      })
      if (!res.success) {
        setErrorBanner(res.error ?? 'Could not send test email.')
        toast.error(res.error ?? 'Could not send test email.')
        return
      }
      toast.success('Test email sent to your own address.')
    })
  }

  const handleOpenSendDialog = () => {
    setErrorBanner(null)
    startTransition(async () => {
      const res = await previewPolicyUpdateDraftAction({
        id: detail.id,
        title,
        bodyText,
        templateId: templateId || null,
      })
      if (!res.success) {
        setErrorBanner(res.error ?? 'Fix validation issues before sending.')
        toast.error(res.error ?? 'Fix validation issues before sending.')
        return
      }
      setPreview(res.data)
      if (res.data.recipientCount === 0) {
        setErrorBanner('There are no active members to send this announcement to.')
        toast.error('There are no active members to send this announcement to.')
        return
      }
      setSendDialogOpen(true)
    })
  }

  const handleConfirmSend = () => {
    if (!preview) return
    setErrorBanner(null)
    startTransition(async () => {
      const res = await sendPolicyUpdateDraftAction({
        id: detail.id,
        title,
        bodyText,
        templateId: templateId || null,
        confirmed: true,
        expectedRecipientCount: preview.recipientCount,
        expectedUpdatedAt,
      })
      if (!res.success) {
        setSendDialogOpen(false)
        setErrorBanner(res.error ?? 'Could not send policy update.')
        toast.error(res.error ?? 'Could not send policy update.')
        return
      }
      setSendDialogOpen(false)
      toast.success(
        `Policy update sent to ${res.data.recipientCount} active ${res.data.recipientCount === 1 ? 'member' : 'members'}.`,
      )
      router.refresh()
    })
  }

  const handleDiscard = () => {
    setErrorBanner(null)
    startTransition(async () => {
      const res = await discardPolicyUpdateDraftAction({
        id: detail.id,
        reason: discardReason.trim() || null,
      })
      if (!res.success) {
        setDiscardDialogOpen(false)
        setErrorBanner(res.error ?? 'Could not discard draft.')
        toast.error(res.error ?? 'Could not discard draft.')
        return
      }
      setDiscardDialogOpen(false)
      toast.success('Policy update draft discarded.')
      router.refresh()
    })
  }

  const handleRetryEmail = (notificationId: string) => {
    setRetryingId(notificationId)
    startTransition(async () => {
      const res = await retryPolicyUpdateEmailAction({
        draftId: detail.id,
        notificationId,
      })
      setRetryingId(null)
      if (!res.success) {
        toast.error(res.error ?? 'Email retry failed.')
        return
      }
      toast.success('Email delivery retried.')
      router.refresh()
    })
  }

  const navigateDelivery = (next: {
    page?: number
    channel?: NotificationChannel | null
    status?: NotificationStatus | null
  }) => {
    const params = new URLSearchParams()
    const ch = next.channel !== undefined ? next.channel : channelFilter
    const st = next.status !== undefined ? next.status : statusFilter
    const pg = next.page ?? 1
    if (ch) params.set('channel', ch)
    if (st) params.set('status', st)
    if (pg > 1) params.set('page', String(pg))
    const qs = params.toString()
    router.push(qs ? `/admin/policy-updates/${detail.id}?${qs}` : `/admin/policy-updates/${detail.id}`)
  }

  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Link
          href='/admin/policy-updates'
          className='inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-primary'
        >
          <ArrowLeft className='w-4 h-4' /> Back to policy updates
        </Link>

        {detail.status === PolicyUpdateStatus.SENT && detail.campaignId && canManageNotifications && (
          <Button asChild variant='outline' size='sm'>
            <Link href={`/admin/notifications/broadcasts/${detail.campaignId}`}>
              Open broadcast delivery log
            </Link>
          </Button>
        )}
      </div>

      {/* Header */}
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <div className='flex flex-wrap items-center gap-2'>
            <h1 className='text-2xl font-bold font-heading text-primary'>{detail.title}</h1>
            {detail.status === PolicyUpdateStatus.DRAFT && (
              <span className='inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30'>
                Draft · not sent
              </span>
            )}
            {detail.status === PolicyUpdateStatus.SENT && (
              <span className='inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30'>
                <CheckCircle2 className='w-3.5 h-3.5' /> Sent
              </span>
            )}
            {detail.status === PolicyUpdateStatus.DISCARDED && (
              <span className='inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30'>
                <XCircle className='w-3.5 h-3.5' /> Discarded
              </span>
            )}
          </div>
          <p className='text-xs text-muted-foreground mt-1'>
            Created {formatDateTime(detail.createdAt)}
            {detail.createdByName ? ` by ${detail.createdByName}` : ''}
            {detail.editedAt ? ` · Last edited ${formatDateTime(detail.editedAt)}` : ''}
            {detail.editedByName ? ` by ${detail.editedByName}` : ''}
          </p>
        </div>

        <div className='inline-flex items-center gap-1.5 text-xs text-muted-foreground bg-muted/40 border rounded-lg px-3 py-2'>
          <ShieldCheck className='w-4 h-4 text-primary shrink-0' />
          <span>Existing active loans and savings plans keep their snapshotted terms.</span>
        </div>
      </div>

      {errorBanner && (
        <div
          role='alert'
          className='bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 rounded-lg p-3 text-xs flex items-start gap-2'
        >
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>{errorBanner}</span>
        </div>
      )}

      {/* Recorded policy changes table */}
      <Card className='shadow-none'>
        <CardContent className='p-4 space-y-3'>
          <div className='flex items-center justify-between'>
            <h2 className='text-sm font-semibold'>
              Included rate & policy changes ({detail.changesCount})
            </h2>
            <span className='text-xs text-muted-foreground'>
              Captured automatically from rate updates
            </span>
          </div>
          {detail.changes.length === 0 ? (
            <p className='text-xs text-muted-foreground'>No individual change lines recorded.</p>
          ) : (
            <div className='border rounded-lg overflow-hidden'>
              <ScrollableTable>
                <table className='w-full text-xs'>
                  <thead className='text-left text-muted-foreground bg-muted/30 border-b'>
                    <tr>
                      <th className='p-2.5'>Category</th>
                      <th className='p-2.5'>Product / Term</th>
                      <th className='p-2.5'>Previous</th>
                      <th className='p-2.5'>New</th>
                      <th className='p-2.5'>Effective from</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.changes.map((c, idx) => (
                      <tr key={`${c.productOrTerm}-${c.recordedAt}-${idx}`} className='border-b last:border-0'>
                        <td className='p-2.5 whitespace-nowrap font-medium'>
                          {policyChangeKindLabel(c.kind)}
                        </td>
                        <td className='p-2.5 font-medium'>{c.productOrTerm}</td>
                        <td className='p-2.5 text-muted-foreground'>{c.oldSummary}</td>
                        <td className='p-2.5 font-medium text-foreground'>{c.newSummary}</td>
                        <td className='p-2.5 whitespace-nowrap'>{c.effectiveFrom || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollableTable>
            </div>
          )}
        </CardContent>
      </Card>

      {/* DRAFT editor + live preview */}
      {isDraft ? (
        <div className='grid grid-cols-1 lg:grid-cols-2 gap-6'>
          <Card className='shadow-none'>
            <CardContent className='p-5 space-y-4'>
              <div className='flex items-center justify-between gap-2'>
                <h2 className='text-base font-semibold'>Edit announcement copy</h2>
                <Button
                  type='button'
                  size='sm'
                  variant='ghost'
                  disabled={isPending}
                  onClick={handleRegenerate}
                >
                  <RotateCcw className='w-3.5 h-3.5 mr-1.5' />
                  Reset from changes
                </Button>
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='policy-title'>Headline / subject</Label>
                <Input
                  id='policy-title'
                  value={title}
                  maxLength={POLICY_NOTICE_LIMITS.titleMax}
                  onChange={(e) => setTitle(e.target.value)}
                  disabled={isPending}
                />
                <p className='text-[11px] text-muted-foreground'>
                  {title.trim().length}/{POLICY_NOTICE_LIMITS.titleMax} characters
                </p>
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='policy-body'>Announcement message (plain text)</Label>
                <Textarea
                  id='policy-body'
                  rows={12}
                  value={bodyText}
                  maxLength={POLICY_NOTICE_LIMITS.bodyTextMax}
                  onChange={(e) => setBodyText(e.target.value)}
                  disabled={isPending}
                  className='font-sans text-sm leading-relaxed'
                />
                <p className='text-[11px] text-muted-foreground'>
                  {bodyText.trim().length}/{POLICY_NOTICE_LIMITS.bodyTextMax} characters. Text is
                  automatically HTML-escaped before sending; blank lines create paragraphs.
                </p>
              </div>

              <div className='space-y-1.5'>
                <div className='flex items-center justify-between'>
                  <Label htmlFor='policy-template'>Email template</Label>
                  {canManageNotifications && detail.defaultTemplateId && (
                    <Link
                      href={`/admin/notifications/templates/${templateId || detail.defaultTemplateId}`}
                      className='text-xs text-primary hover:underline'
                    >
                      Edit template in P4-03 editor
                    </Link>
                  )}
                </div>
                <select
                  id='policy-template'
                  className={SELECT_CLASS}
                  value={templateId}
                  onChange={(e) => setTemplateId(e.target.value)}
                  disabled={isPending}
                >
                  <option value=''>Default ({detail.defaultTemplateName})</option>
                  {detail.availableTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.isSystem ? ' (System)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className='pt-2 border-t flex flex-wrap items-center gap-2'>
                <Button type='button' variant='outline' disabled={isPending} onClick={handleSave}>
                  {isPending ? (
                    <Loader2 className='w-4 h-4 mr-1.5 animate-spin' />
                  ) : (
                    <Save className='w-4 h-4 mr-1.5' />
                  )}
                  Save draft
                </Button>
                <Button
                  type='button'
                  variant='outline'
                  disabled={isPending}
                  onClick={refreshPreview}
                >
                  <Eye className='w-4 h-4 mr-1.5' />
                  Refresh preview
                </Button>
                <Button
                  type='button'
                  variant='outline'
                  disabled={isPending}
                  onClick={handleSendTest}
                >
                  <Mail className='w-4 h-4 mr-1.5' />
                  Send test to myself
                </Button>
              </div>

              <div className='pt-3 border-t flex flex-wrap items-center justify-between gap-2'>
                <Button
                  type='button'
                  variant='outline'
                  className='text-rose-600 hover:text-rose-700 border-rose-500/30 hover:bg-rose-500/10'
                  disabled={isPending}
                  onClick={() => setDiscardDialogOpen(true)}
                >
                  <Trash2 className='w-4 h-4 mr-1.5' />
                  Discard draft
                </Button>

                <Button type='button' disabled={isPending} onClick={handleOpenSendDialog}>
                  <Send className='w-4 h-4 mr-1.5' />
                  Send to all active members
                </Button>
              </div>

              {hasUnsavedEdits && (
                <p className='text-[11px] text-amber-700 dark:text-amber-300'>
                  You have unsaved edits. Clicking “Save draft” saves them; clicking “Send” sends
                  your current edits.
                </p>
              )}
            </CardContent>
          </Card>

          {/* Live preview panel */}
          <Card className='shadow-none'>
            <CardContent className='p-5 space-y-4'>
              <div className='flex items-center justify-between gap-2'>
                <h2 className='text-base font-semibold'>Delivery & preview</h2>
                {preview && (
                  <span className='inline-flex items-center gap-1.5 text-xs font-medium bg-primary/10 text-primary px-2.5 py-1 rounded-full'>
                    <Users className='w-3.5 h-3.5' />
                    {preview.recipientCount} active{' '}
                    {preview.recipientCount === 1 ? 'member' : 'members'}
                  </span>
                )}
              </div>

              <p className='text-xs text-muted-foreground'>
                Sends 1 email and 1 in-app notification per active member through the bulk
                notification pipeline (batched, per-recipient delivery tracking, retriable on
                failure). Staff and inactive accounts are automatically excluded.
              </p>

              {preview ? (
                <Tabs defaultValue='email' className='w-full'>
                  <TabsList className='grid grid-cols-2 w-full'>
                    <TabsTrigger value='email'>
                      <Mail className='w-3.5 h-3.5 mr-1.5' /> Email preview
                    </TabsTrigger>
                    <TabsTrigger value='inapp'>
                      <Bell className='w-3.5 h-3.5 mr-1.5' /> In-app preview
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value='email' className='mt-3 space-y-2'>
                    {preview.emailPreview ? (
                      <>
                        <div className='text-xs space-y-0.5 rounded-lg border bg-muted/30 p-2.5'>
                          <div>
                            <span className='text-muted-foreground'>Subject: </span>
                            <span className='font-medium'>{preview.emailPreview.subject}</span>
                          </div>
                          <div>
                            <span className='text-muted-foreground'>Template: </span>
                            <span>{preview.emailPreview.templateName}</span>
                          </div>
                        </div>
                        <iframe
                          title='Policy update email preview'
                          sandbox=''
                          srcDoc={preview.emailPreview.html}
                          className='w-full h-[420px] rounded-lg border bg-white'
                        />
                      </>
                    ) : (
                      <p className='text-xs text-muted-foreground'>Email preview unavailable.</p>
                    )}
                  </TabsContent>

                  <TabsContent value='inapp' className='mt-3'>
                    {preview.inAppPreview ? (
                      <div className='rounded-lg border p-4 space-y-2 bg-muted/20'>
                        <div className='flex items-center justify-between gap-2'>
                          <span className='text-[11px] font-medium uppercase tracking-wide text-primary'>
                            Policy update
                          </span>
                          <span className='text-[11px] text-muted-foreground'>Just now</span>
                        </div>
                        <p className='font-semibold text-sm'>{preview.inAppPreview.title}</p>
                        <p className='text-xs text-muted-foreground whitespace-pre-wrap leading-relaxed'>
                          {preview.inAppPreview.message}
                        </p>
                      </div>
                    ) : null}
                  </TabsContent>
                </Tabs>
              ) : (
                <div className='p-6 text-center text-xs text-muted-foreground border rounded-lg'>
                  Click “Refresh preview” to render the email and member count.
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        /* Read-only SENT or DISCARDED view */
        <div className='space-y-6'>
          <Card className='shadow-none'>
            <CardContent className='p-5 space-y-4'>
              <div className='grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs border-b pb-4'>
                {detail.status === PolicyUpdateStatus.SENT ? (
                  <>
                    <div>
                      <div className='text-muted-foreground'>Sent at</div>
                      <div className='font-semibold text-sm mt-0.5'>
                        {formatDateTime(detail.sentAt)}
                      </div>
                    </div>
                    <div>
                      <div className='text-muted-foreground'>Sent by</div>
                      <div className='font-semibold text-sm mt-0.5'>
                        {detail.sentByName ?? 'Staff'}
                      </div>
                    </div>
                    <div>
                      <div className='text-muted-foreground'>Recipients</div>
                      <div className='font-semibold text-sm mt-0.5'>
                        {detail.recipientCount ?? 0} active{' '}
                        {detail.recipientCount === 1 ? 'member' : 'members'}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <div className='text-muted-foreground'>Discarded at</div>
                      <div className='font-semibold text-sm mt-0.5'>
                        {formatDateTime(detail.discardedAt)}
                      </div>
                    </div>
                    <div>
                      <div className='text-muted-foreground'>Discarded by</div>
                      <div className='font-semibold text-sm mt-0.5'>
                        {detail.discardedByName ?? 'Staff'}
                      </div>
                    </div>
                    <div>
                      <div className='text-muted-foreground'>Reason</div>
                      <div className='font-semibold text-sm mt-0.5'>
                        {detail.discardReason || 'None recorded'}
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div>
                <h2 className='text-sm font-semibold mb-2'>Announcement copy</h2>
                <div className='rounded-lg border bg-muted/20 p-4 text-sm whitespace-pre-wrap leading-relaxed'>
                  {detail.bodyText}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Per-recipient delivery breakdown & retry for SENT drafts */}
          {detail.status === PolicyUpdateStatus.SENT && detail.campaignDelivery && (
            <Card className='shadow-none'>
              <CardContent className='p-5 space-y-4'>
                <div className='flex flex-wrap items-center justify-between gap-3'>
                  <h2 className='text-base font-semibold'>Per-recipient delivery status</h2>
                  <div className='flex flex-wrap gap-2 text-xs'>
                    <span className='px-2 py-1 rounded bg-muted'>
                      In-app delivered: {detail.campaignDelivery.delivery.inAppDelivered} (read:{' '}
                      {detail.campaignDelivery.delivery.inAppRead})
                    </span>
                    <span className='px-2 py-1 rounded bg-muted'>
                      Email sent/delivered:{' '}
                      {detail.campaignDelivery.delivery.emailSent +
                        detail.campaignDelivery.delivery.emailDelivered}
                    </span>
                    <span className='px-2 py-1 rounded bg-muted'>
                      Email pending: {detail.campaignDelivery.delivery.emailPending}
                    </span>
                    {detail.campaignDelivery.delivery.emailFailed > 0 && (
                      <span className='px-2 py-1 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 font-medium'>
                        Email failed: {detail.campaignDelivery.delivery.emailFailed}
                      </span>
                    )}
                  </div>
                </div>

                {/* Delivery filters */}
                <HorizontalScrollStrip
                  activeKey={`${channelFilter ?? 'ALL'}-${statusFilter ?? 'ALL'}`}
                  label='Filter recipient delivery status'
                  contentClassName='gap-2 pb-1'
                >
                  <Button
                    type='button'
                    size='sm'
                    aria-pressed={channelFilter === null && statusFilter === null}
                    variant={channelFilter === null ? 'default' : 'outline'}
                    className='shrink-0 whitespace-nowrap'
                    onClick={() => navigateDelivery({ channel: null, page: 1 })}
                  >
                    All channels
                  </Button>
                  <Button
                    type='button'
                    size='sm'
                    aria-pressed={channelFilter === NotificationChannel.EMAIL}
                    variant={channelFilter === NotificationChannel.EMAIL ? 'default' : 'outline'}
                    className='shrink-0 whitespace-nowrap'
                    onClick={() =>
                      navigateDelivery({ channel: NotificationChannel.EMAIL, page: 1 })
                    }
                  >
                    Email
                  </Button>
                  <Button
                    type='button'
                    size='sm'
                    aria-pressed={channelFilter === NotificationChannel.IN_APP}
                    variant={channelFilter === NotificationChannel.IN_APP ? 'default' : 'outline'}
                    className='shrink-0 whitespace-nowrap'
                    onClick={() =>
                      navigateDelivery({ channel: NotificationChannel.IN_APP, page: 1 })
                    }
                  >
                    In-app
                  </Button>
                  <Button
                    type='button'
                    size='sm'
                    aria-pressed={statusFilter === NotificationStatus.FAILED}
                    variant={statusFilter === NotificationStatus.FAILED ? 'default' : 'outline'}
                    className='shrink-0 whitespace-nowrap'
                    onClick={() =>
                      navigateDelivery({
                        status:
                          statusFilter === NotificationStatus.FAILED
                            ? null
                            : NotificationStatus.FAILED,
                        page: 1,
                      })
                    }
                  >
                    Failed only
                  </Button>
                </HorizontalScrollStrip>

                <div className='border rounded-lg overflow-hidden'>
                  <ScrollableTable>
                    <table className='w-full text-xs'>
                      <thead className='text-left text-muted-foreground bg-muted/30 border-b'>
                        <tr>
                          <th className='p-2.5'>Member</th>
                          <th className='p-2.5'>Channel</th>
                          <th className='p-2.5'>Status</th>
                          <th className='p-2.5'>Attempts</th>
                          <th className='p-2.5'>Updated</th>
                          <th className='p-2.5 text-right'>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.campaignDelivery.recipients.length === 0 ? (
                          <tr>
                            <td colSpan={6} className='p-6 text-center text-muted-foreground'>
                              No recipient records match the selected filter.
                            </td>
                          </tr>
                        ) : (
                          detail.campaignDelivery.recipients.map((r) => (
                            <tr key={r.id} className='border-b last:border-0'>
                              <td className='p-2.5 font-medium'>
                                {r.recipientName}
                                {r.memberNumber ? (
                                  <span className='ml-1.5 text-muted-foreground font-normal'>
                                    ({r.memberNumber})
                                  </span>
                                ) : null}
                              </td>
                              <td className='p-2.5'>
                                {r.channel === NotificationChannel.EMAIL ? 'Email' : 'In-app'}
                              </td>
                              <td className='p-2.5'>
                                <span className='font-medium'>{r.status}</span>
                                {r.errorMsg && (
                                  <div className='text-rose-600 dark:text-rose-400 mt-0.5'>
                                    {r.errorMsg}
                                  </div>
                                )}
                              </td>
                              <td className='p-2.5'>{r.attemptCount}</td>
                              <td className='p-2.5 text-muted-foreground'>
                                {formatDateTime(
                                  r.readAt ?? r.deliveredAt ?? r.sentAt ?? r.failedAt ?? null,
                                )}
                              </td>
                              <td className='p-2.5 text-right'>
                                {r.channel === NotificationChannel.EMAIL &&
                                r.status === NotificationStatus.FAILED ? (
                                  <Button
                                    type='button'
                                    size='sm'
                                    variant='outline'
                                    disabled={isPending || retryingId === r.id}
                                    onClick={() => handleRetryEmail(r.id)}
                                  >
                                    <RefreshCw
                                      className={`w-3 h-3 mr-1 ${retryingId === r.id ? 'animate-spin' : ''}`}
                                    />
                                    Retry
                                  </Button>
                                ) : (
                                  '—'
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </ScrollableTable>
                </div>

                {detail.campaignDelivery.recipientsTotalPages > 1 && (
                  <div className='flex items-center justify-between text-xs text-muted-foreground'>
                    <span>
                      Page {detail.campaignDelivery.recipientsPage} of{' '}
                      {detail.campaignDelivery.recipientsTotalPages}
                    </span>
                    <div className='flex gap-2'>
                      <Button
                        type='button'
                        size='sm'
                        variant='outline'
                        disabled={detail.campaignDelivery.recipientsPage <= 1}
                        onClick={() =>
                          navigateDelivery({
                            page: detail.campaignDelivery!.recipientsPage - 1,
                          })
                        }
                      >
                        Previous
                      </Button>
                      <Button
                        type='button'
                        size='sm'
                        variant='outline'
                        disabled={
                          detail.campaignDelivery.recipientsPage >=
                          detail.campaignDelivery.recipientsTotalPages
                        }
                        onClick={() =>
                          navigateDelivery({
                            page: detail.campaignDelivery!.recipientsPage + 1,
                          })
                        }
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Explicit send confirmation dialog */}
      <SendConfirmationDialog
        open={sendDialogOpen}
        onOpenChange={setSendDialogOpen}
        mode='send_now'
        audienceType={NotificationAudienceType.ALL_ACTIVE_MEMBERS}
        recipientCount={preview?.recipientCount ?? 0}
        channels={[NotificationChannel.IN_APP, NotificationChannel.EMAIL]}
        category={NotificationCampaignCategory.ESSENTIAL}
        title={title}
        requiresExplicitPhrase
        busy={isPending}
        onConfirm={handleConfirmSend}
      />

      {/* Discard confirmation dialog */}
      <Dialog open={discardDialogOpen} onOpenChange={(o) => !isPending && setDiscardDialogOpen(o)}>
        <DialogContent mobileSheet>
          <DialogHeader>
            <DialogTitle>Discard policy-update draft?</DialogTitle>
            <DialogDescription>
              No email or in-app notification will be sent. The draft is kept in history as
              discarded, and future rate changes will start a fresh draft.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className='space-y-1.5'>
              <Label htmlFor='discard-reason' className='text-xs'>
                Reason (optional)
              </Label>
              <Textarea
                id='discard-reason'
                rows={3}
                value={discardReason}
                maxLength={POLICY_NOTICE_LIMITS.discardReasonMax}
                onChange={(e) => setDiscardReason(e.target.value)}
                placeholder='e.g. Superseded by a later rate adjustment'
                disabled={isPending}
              />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              disabled={isPending}
              onClick={() => setDiscardDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type='button'
              variant='destructive'
              disabled={isPending}
              onClick={handleDiscard}
            >
              {isPending ? 'Discarding…' : 'Discard draft'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
