'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FileEdit,
  Mail,
  ScrollText,
  XCircle,
} from 'lucide-react'
import { PolicyUpdateStatus } from '@/generated/prisma/enums'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { policyChangeKindLabel } from '@/lib/domain/policy-notice'
import type { PolicyUpdatesOverview } from '@/models/notifications/policy-notices'

const STATUS_BADGES: Record<PolicyUpdateStatus, { label: string; className: string }> = {
  DRAFT: {
    label: 'Draft',
    className: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
  },
  SENT: {
    label: 'Sent',
    className: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
  },
  DISCARDED: {
    label: 'Discarded',
    className: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
  },
}

const FILTER_TABS: Array<{ value: PolicyUpdateStatus | null; label: string }> = [
  { value: null, label: 'All' },
  { value: PolicyUpdateStatus.DRAFT, label: 'Open draft' },
  { value: PolicyUpdateStatus.SENT, label: 'Sent' },
  { value: PolicyUpdateStatus.DISCARDED, label: 'Discarded' },
]

function formatDateTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-NG', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function PolicyUpdatesClient({
  overview,
  statusFilter,
  canManageTemplates,
}: {
  overview: PolicyUpdatesOverview
  statusFilter: PolicyUpdateStatus | null
  canManageTemplates: boolean
}) {
  const router = useRouter()

  const navigateWith = (next: { status?: PolicyUpdateStatus | null; page?: number }) => {
    const params = new URLSearchParams()
    const st = next.status !== undefined ? next.status : statusFilter
    if (st) params.set('status', st)
    if (next.page && next.page > 1) params.set('page', String(next.page))
    const qs = params.toString()
    router.push(qs ? `/admin/policy-updates?${qs}` : '/admin/policy-updates')
  }

  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-2xl font-bold font-heading text-primary flex items-center gap-2'>
            <ScrollText className='w-6 h-6' />
            Policy updates & announcements
          </h1>
          <p className='text-sm text-muted-foreground max-w-2xl mt-1'>
            Changes to loan term rates, penalty caps, or savings plan rates accumulate into an
            open draft here. Nothing is ever sent automatically — review the copy, preview it, and
            send it explicitly to all active members (staff are never recipients).
          </p>
        </div>

        {canManageTemplates && (
          <Button asChild variant='outline' size='sm'>
            <Link href='/admin/notifications/templates'>
              <Mail className='w-4 h-4 mr-1.5' />
              Email templates
            </Link>
          </Button>
        )}
      </div>

      {/* Highlighted open draft banner */}
      {overview.openDraft ? (
        <Card className='border-amber-500/40 bg-amber-500/5 shadow-none'>
          <CardContent className='p-5 flex flex-col md:flex-row md:items-center justify-between gap-4'>
            <div className='flex items-start gap-3'>
              <AlertCircle className='w-5 h-5 text-amber-600 mt-0.5 shrink-0' />
              <div>
                <div className='flex flex-wrap items-center gap-2'>
                  <span className='font-semibold text-base'>{overview.openDraft.title}</span>
                  <span className='inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30'>
                    {overview.openDraft.changesCount}{' '}
                    {overview.openDraft.changesCount === 1 ? 'rate change' : 'rate changes'} pending
                  </span>
                </div>
                <p className='text-xs text-muted-foreground mt-1'>
                  Last updated {formatDateTime(overview.openDraft.updatedAt)}. Review the draft
                  wording, send a test to yourself, discard it, or broadcast it to every active
                  member.
                </p>
              </div>
            </div>
            <Button asChild className='shrink-0'>
              <Link href={`/admin/policy-updates/${overview.openDraft.id}`}>
                <FileEdit className='w-4 h-4 mr-1.5' />
                Review & send draft
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Card className='border-dashed shadow-none'>
          <CardContent className='p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-muted-foreground'>
            <div>
              <p className='font-medium text-foreground'>No unsent policy-update draft</p>
              <p className='text-xs mt-0.5'>
                When an administrator updates a loan term rate, penalty cap, or savings plan term
                rate, a draft announcement will appear here automatically.
              </p>
            </div>
            <div className='flex items-center gap-2 shrink-0'>
              <Button asChild variant='outline' size='sm'>
                <Link href='/admin/loans/settings'>Loan rates</Link>
              </Button>
              <Button asChild variant='outline' size='sm'>
                <Link href='/admin/savings'>Savings plans</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Filter tabs */}
      <div className='flex flex-col sm:flex-row sm:items-center justify-between gap-2'>
        <HorizontalScrollStrip
          activeKey={statusFilter ?? 'ALL'}
          label='Filter policy updates by status'
          contentClassName='gap-2 pb-1'
        >
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.value
            return (
              <Button
                key={tab.label}
                type='button'
                size='sm'
                aria-pressed={active}
                variant={active ? 'default' : 'outline'}
                className='shrink-0 whitespace-nowrap'
                onClick={() => navigateWith({ status: tab.value, page: 1 })}
              >
                {tab.label}
              </Button>
            )
          })}
        </HorizontalScrollStrip>
        <span className='text-xs text-muted-foreground shrink-0'>
          {overview.total} {overview.total === 1 ? 'record' : 'records'}
        </span>
      </div>

      {/* Stacked mobile cards */}
      <div className='space-y-3 md:hidden'>
        {overview.items.length === 0 ? (
          <Card className='shadow-none p-8 text-center text-sm text-muted-foreground'>
            No policy-update notices match this filter.
          </Card>
        ) : (
          overview.items.map((item) => {
            const badge = STATUS_BADGES[item.status]
            const kinds = [...new Set(item.changes.map((c) => policyChangeKindLabel(c.kind)))]
            return (
              <Card key={item.id} className='shadow-none p-3.5 space-y-2.5 text-xs'>
                <div className='flex items-start justify-between gap-2'>
                  <div className='min-w-0'>
                    <Link
                      href={`/admin/policy-updates/${item.id}`}
                      className='font-medium text-sm text-primary hover:underline block'
                    >
                      {item.title}
                    </Link>
                    <div className='text-muted-foreground mt-0.5'>
                      Created {formatDateTime(item.createdAt)}
                      {kinds.length > 0 ? ` · ${kinds.join(', ')}` : ''}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${badge.className}`}
                  >
                    {item.status === PolicyUpdateStatus.SENT && <CheckCircle2 className='w-3 h-3' />}
                    {item.status === PolicyUpdateStatus.DISCARDED && <XCircle className='w-3 h-3' />}
                    {item.status === PolicyUpdateStatus.DRAFT && <FileEdit className='w-3 h-3' />}
                    {badge.label}
                  </span>
                </div>
                <div className='pt-2 border-t border-border/60 space-y-1 text-muted-foreground'>
                  <div className='font-medium text-foreground'>
                    {item.changesCount} {item.changesCount === 1 ? 'change' : 'changes'}
                  </div>
                  {item.status === PolicyUpdateStatus.SENT ? (
                    <div>
                      Sent to {item.recipientCount ?? 0} active{' '}
                      {item.recipientCount === 1 ? 'member' : 'members'} · {formatDateTime(item.sentAt)}
                      {item.sentByName ? ` · by ${item.sentByName}` : ''}
                    </div>
                  ) : item.status === PolicyUpdateStatus.DISCARDED ? (
                    <div>
                      Discarded {formatDateTime(item.discardedAt)}
                      {item.discardedByName ? ` · by ${item.discardedByName}` : ''}
                      {item.discardReason ? ` — “${item.discardReason}”` : ''}
                    </div>
                  ) : (
                    <div>Updated {formatDateTime(item.updatedAt)} · awaiting review</div>
                  )}
                </div>
                <div className='pt-2 border-t border-border/60 flex justify-end'>
                  <Button
                    asChild
                    size='sm'
                    variant={item.status === PolicyUpdateStatus.DRAFT ? 'default' : 'outline'}
                  >
                    <Link href={`/admin/policy-updates/${item.id}`}>
                      {item.status === PolicyUpdateStatus.DRAFT ? 'Review' : 'View'}
                      <ArrowRight className='w-3.5 h-3.5 ml-1' />
                    </Link>
                  </Button>
                </div>
              </Card>
            )
          })
        )}
      </div>

      {/* History table (desktop) */}
      <Card className='hidden md:block shadow-none'>
        <CardContent className='p-0'>
          {overview.items.length === 0 ? (
            <div className='p-10 text-center text-sm text-muted-foreground'>
              No policy-update notices match this filter.
            </div>
          ) : (
            <ScrollableTable>
              <table className='w-full text-sm'>
                <thead className='text-left text-xs text-muted-foreground border-b bg-muted/30'>
                  <tr>
                    <th className='p-3'>Announcement</th>
                    <th className='p-3'>Status</th>
                    <th className='p-3'>Changes</th>
                    <th className='p-3'>Delivery / Decision</th>
                    <th className='p-3 text-right'>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.items.map((item) => {
                    const badge = STATUS_BADGES[item.status]
                    const kinds = [...new Set(item.changes.map((c) => policyChangeKindLabel(c.kind)))]
                    return (
                      <tr key={item.id} className='border-b last:border-0 hover:bg-muted/20'>
                        <td className='p-3'>
                          <Link
                            href={`/admin/policy-updates/${item.id}`}
                            className='font-medium text-primary hover:underline block'
                          >
                            {item.title}
                          </Link>
                          <div className='text-xs text-muted-foreground mt-0.5'>
                            Created {formatDateTime(item.createdAt)}
                            {kinds.length > 0 ? ` · ${kinds.join(', ')}` : ''}
                          </div>
                        </td>
                        <td className='p-3'>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${badge.className}`}
                          >
                            {item.status === PolicyUpdateStatus.SENT && (
                              <CheckCircle2 className='w-3 h-3' />
                            )}
                            {item.status === PolicyUpdateStatus.DISCARDED && (
                              <XCircle className='w-3 h-3' />
                            )}
                            {item.status === PolicyUpdateStatus.DRAFT && (
                              <FileEdit className='w-3 h-3' />
                            )}
                            {badge.label}
                          </span>
                        </td>
                        <td className='p-3 text-xs'>
                          <span className='font-medium'>
                            {item.changesCount} {item.changesCount === 1 ? 'change' : 'changes'}
                          </span>
                        </td>
                        <td className='p-3 text-xs text-muted-foreground'>
                          {item.status === PolicyUpdateStatus.SENT ? (
                            <div>
                              <div className='text-foreground font-medium'>
                                Sent to {item.recipientCount ?? 0} active{' '}
                                {item.recipientCount === 1 ? 'member' : 'members'}
                              </div>
                              <div>
                                {formatDateTime(item.sentAt)}
                                {item.sentByName ? ` · by ${item.sentByName}` : ''}
                              </div>
                            </div>
                          ) : item.status === PolicyUpdateStatus.DISCARDED ? (
                            <div>
                              <div>
                                Discarded {formatDateTime(item.discardedAt)}
                                {item.discardedByName ? ` · by ${item.discardedByName}` : ''}
                              </div>
                              {item.discardReason && (
                                <div className='truncate max-w-xs italic'>“{item.discardReason}”</div>
                              )}
                            </div>
                          ) : (
                            <div>Updated {formatDateTime(item.updatedAt)} · awaiting review</div>
                          )}
                        </td>
                        <td className='p-3 text-right'>
                          <Button asChild size='sm' variant={item.status === PolicyUpdateStatus.DRAFT ? 'default' : 'outline'}>
                            <Link href={`/admin/policy-updates/${item.id}`}>
                              {item.status === PolicyUpdateStatus.DRAFT ? 'Review' : 'View'}
                              <ArrowRight className='w-3.5 h-3.5 ml-1' />
                            </Link>
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </ScrollableTable>
          )}
        </CardContent>
      </Card>

      {/* Pagination */}
      {overview.totalPages > 1 && (
        <div className='flex items-center justify-between text-xs text-muted-foreground'>
          <span>
            Page {overview.page} of {overview.totalPages}
          </span>
          <div className='flex gap-2'>
            <Button
              type='button'
              size='sm'
              variant='outline'
              disabled={overview.page <= 1}
              onClick={() => navigateWith({ page: overview.page - 1 })}
            >
              Previous
            </Button>
            <Button
              type='button'
              size='sm'
              variant='outline'
              disabled={overview.page >= overview.totalPages}
              onClick={() => navigateWith({ page: overview.page + 1 })}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
