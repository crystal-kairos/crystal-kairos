'use client'

import React, { useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  ReceiptText,
  Search,
  ShieldCheck,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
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
import { formatCurrency } from '@/lib/formatter'
import {
  confirmReceiptAction,
  correctPaymentValueDateAction,
  rejectReceiptAction,
} from '@/models/admin/paymentReviewActions'
import type { ReviewQueueItem } from '@/lib/services/payment-review.service'

type Product = 'SAVINGS' | 'LOAN' | 'FEE' | 'EAJO' | 'WALLET'

const PRODUCT_LABELS: Record<Product, string> = {
  SAVINGS: 'Savings',
  LOAN: 'Loans',
  FEE: 'Fees',
  EAJO: 'E-ajo',
  WALLET: 'Wallet top-ups',
}

interface QueueData {
  items: ReviewQueueItem[]
  page: number
  totalPages: number
  total: number
  slaHours: number
  overdueCount: number
  totalWaiting: number
  countsByProduct: Partial<Record<Product, number>>
  reviewableProducts: Product[]
}

interface ConfirmedRow {
  submissionId: string
  submissionNumber: string
  member: { id: string; name: string; membershipNumber: string | null }
  paidOn: string
  confirmedAt: string | null
  confirmedByName: string | null
  payment: { id: string; paymentNumber: string; valueDate: string; status: string; amount: number } | null
  targets: { productLabel: string; periodLabel: string | null }[]
  receiptUrl: string | null
}

interface ConfirmedData {
  items: ConfirmedRow[]
  page: number
  totalPages: number
  total: number
}

const naira = (n: number) => formatCurrency(n)
const ageText = (h: number) => (h < 1 ? 'under an hour' : h < 48 ? `${Math.floor(h)} h` : `${Math.floor(h / 24)} days`)

/**
 * P3-07 — one queue for every member receipt. Filters live in the URL (shareable, survive a
 * refresh); confirm/reject go through the central payment service via guarded actions.
 */
export const PaymentReviewQueueClient = ({
  tab,
  queue,
  confirmed,
  isOwner,
}: {
  tab: 'queue' | 'confirmed'
  queue: QueueData | null
  confirmed: ConfirmedData | null
  isOwner: boolean
}) => {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const [isNavigating, startNav] = useTransition()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const [reviewing, setReviewing] = useState<ReviewQueueItem | null>(null)
  const [correcting, setCorrecting] = useState<ConfirmedRow | null>(null)
  const [optimisticRemovedIds, setOptimisticRemovedIds] = useState<Set<string>>(() => new Set())
  const [syncedQueue, setSyncedQueue] = useState(queue)

  if (syncedQueue !== queue) {
    setSyncedQueue(queue)
    const serverIds = new Set(queue?.items.map((i) => i.id) ?? [])
    setOptimisticRemovedIds((prev) => {
      if (prev.size === 0) return prev
      const next = new Set<string>()
      for (const id of prev) {
        if (serverIds.has(id)) next.add(id)
      }
      return next
    })
  }

  const visibleQueueItems = queue ? queue.items.filter((i) => !optimisticRemovedIds.has(i.id)) : []
  const optimisticRemovedCount = queue ? queue.items.length - visibleQueueItems.length : 0
  const displayedWaiting = queue ? Math.max(0, queue.totalWaiting - optimisticRemovedCount) : 0

  /**
   * Hides a reviewed receipt at once after the server accepted the decision, until the next
   * server snapshot (router.refresh / live refresh) no longer lists it.
   */
  const hideReviewed = (id: string) => {
    setOptimisticRemovedIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  // The review dialog stays open (with a spinner) until the server answers, so a refusal
  // (duplicate needing the owner's override, already reviewed, step-up…) is shown in the dialog
  // where the reviewer can act on it. Only an accepted decision closes it.
  const handleConfirmSubmission = async (
    item: ReviewQueueItem,
    payload: ReviewConfirmPayload,
  ): Promise<string | null> => {
    try {
      const res = await confirmReceiptAction({ submissionId: item.id, ...payload })
      if (!res.success) return res.error ?? 'The receipt could not be confirmed.'
    } catch {
      return 'The receipt could not be confirmed.'
    }
    hideReviewed(item.id)
    setReviewing(null)
    toast.success(`Receipt ${item.submissionNumber} confirmed.`)
    router.refresh()
    return null
  }

  const handleRejectSubmission = async (item: ReviewQueueItem, reason: string): Promise<string | null> => {
    try {
      const res = await rejectReceiptAction({ submissionId: item.id, reason })
      if (!res.success) return res.error ?? 'The receipt could not be rejected.'
    } catch {
      return 'The receipt could not be rejected.'
    }
    hideReviewed(item.id)
    setReviewing(null)
    toast.success(`Receipt ${item.submissionNumber} rejected. The member can upload a new one.`)
    router.refresh()
    return null
  }

  const setParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString())
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k)
      else next.set(k, v)
    }
    if (!('page' in patch)) next.delete('page')
    startNav(() => router.push(`${pathname}?${next.toString()}`))
  }

  const product = (params.get('product') as Product | null) ?? 'ALL'
  const overdueOnly = params.get('overdue') === '1'

  return (
    <div className='flex flex-col gap-5 w-full max-w-6xl mx-auto py-2'>
      <header className='flex flex-col md:flex-row md:items-end justify-between gap-3'>
        <div>
          <h1 className='text-2xl font-bold text-primary flex items-center gap-2'>
            <ReceiptText className='w-6 h-6' /> Payment review
          </h1>
          <p className='text-sm text-muted-foreground mt-1'>
            Every receipt members upload, oldest first. Check each against the bank statement before you confirm it.
            The queue refreshes automatically every ~15 seconds while open.
          </p>
        </div>
        <div className='flex gap-2'>
          <Button variant={tab === 'queue' ? 'default' : 'outline'} size='sm' onClick={() => setParams({ tab: null })}>
            Waiting {queue ? `(${displayedWaiting})` : ''}
          </Button>
          <Button variant={tab === 'confirmed' ? 'default' : 'outline'} size='sm' onClick={() => setParams({ tab: 'confirmed' })}>
            Recently confirmed
          </Button>
        </div>
      </header>

      <form
        className='flex gap-2'
        onSubmit={(e) => {
          e.preventDefault()
          setParams({ q: search.trim() || null })
        }}
      >
        <div className='relative flex-1 min-w-0'>
          <Search className='absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground' />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder='Search member, receipt or ref…'
            className='pl-9 h-9 text-sm'
            aria-label='Search receipts by member name, email or membership number, receipt number or bank reference'
            title='Search receipts by member name, email or membership number, receipt number or bank reference'
          />
        </div>
        <Button type='submit' size='sm' className='h-9 shrink-0' disabled={isNavigating}>
          {isNavigating ? <Loader2 className='w-4 h-4 animate-spin' /> : 'Search'}
        </Button>
      </form>

      {tab === 'queue' && queue ? (
        <>
          <HorizontalScrollStrip
            activeKey={`${product}-${overdueOnly}`}
            aria-label='Filter receipts by product'
          >
            <FilterChip active={product === 'ALL' && !overdueOnly} onClick={() => setParams({ product: null, overdue: null })}>
              All ({displayedWaiting})
            </FilterChip>
            {queue.reviewableProducts.map((p) => (
              <FilterChip key={p} active={product === p} onClick={() => setParams({ product: p })}>
                {PRODUCT_LABELS[p]} ({queue.countsByProduct[p] ?? 0})
              </FilterChip>
            ))}
            <FilterChip active={overdueOnly} tone='warn' onClick={() => setParams({ overdue: overdueOnly ? null : '1' })}>
              <Clock className='w-3.5 h-3.5' /> Over {queue.slaHours} h ({queue.overdueCount})
            </FilterChip>
          </HorizontalScrollStrip>

          {visibleQueueItems.length === 0 ? (
            <Card className='p-10 text-center text-sm text-muted-foreground border-dashed'>
              {params.get('q') || product !== 'ALL' || overdueOnly
                ? 'No receipts match these filters.'
                : 'No receipts are waiting for review.'}
            </Card>
          ) : (
            <ul className='flex flex-col gap-3'>
              {visibleQueueItems.map((item) => (
                <li key={item.id}>
                  <QueueCard item={item} slaHours={queue.slaHours} onReview={() => setReviewing(item)} />
                </li>
              ))}
            </ul>
          )}
          <Pager page={queue.page} totalPages={queue.totalPages} onPage={(p) => setParams({ page: String(p) })} />
        </>
      ) : null}

      {tab === 'confirmed' && confirmed ? (
        <>
          <p className='text-xs text-muted-foreground'>
            Correct a value date here when the bank statement shows the money arrived on a different day. Late penalties,
            savings interest and forfeiture are recalculated.
          </p>
          {confirmed.items.length === 0 ? (
            <Card className='p-10 text-center text-sm text-muted-foreground border-dashed'>No confirmed receipts found.</Card>
          ) : (
            <>
              <div className='md:hidden space-y-2.5'>
                {confirmed.items.map((r) => (
                  <Card key={r.submissionId} className='p-3.5 space-y-2 text-xs'>
                    <div className='flex items-start justify-between gap-2'>
                      <div className='min-w-0'>
                        <p className='font-semibold text-sm text-primary truncate'>{r.member.name}</p>
                        <p className='font-mono text-muted-foreground'>{r.submissionNumber}</p>
                      </div>
                      <span className='font-mono font-bold text-sm text-primary shrink-0'>
                        {r.payment ? naira(r.payment.amount) : '—'}
                      </span>
                    </div>
                    <p className='text-muted-foreground'>
                      {r.targets.map((t) => t.productLabel).join(', ')}
                    </p>
                    <div className='flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground'>
                      <span>Paid {r.paidOn}</span>
                      <span>
                        Value date <strong className='text-foreground'>{r.payment?.valueDate ?? '—'}</strong>
                      </span>
                      {r.confirmedByName ? <span>By {r.confirmedByName}</span> : null}
                    </div>
                    <div className='flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-outline-variant/15'>
                      {r.payment?.status === 'CONFIRMED' ? (
                        <>
                          <Button size='sm' variant='outline' className='h-8 text-xs' onClick={() => setCorrecting(r)}>
                            Correct value date
                          </Button>
                          <Button asChild size='sm' variant='ghost' className='h-8 text-xs'>
                            <Link href={`/admin/reversals?q=${encodeURIComponent(r.payment.paymentNumber)}`}>Reverse…</Link>
                          </Button>
                        </>
                      ) : (
                        <span className='text-muted-foreground'>{r.payment?.status === 'REVERSED' ? 'Reversed' : ''}</span>
                      )}
                    </div>
                  </Card>
                ))}
              </div>

              <div className='hidden md:block rounded-md border border-outline-variant/20 overflow-hidden'>
                <ScrollableTable>
                  <table className='w-full text-xs'>
                    <thead className='bg-surface-container text-muted-foreground'>
                      <tr>
                        <th className='text-left p-2'>Receipt</th>
                        <th className='text-left p-2'>Member</th>
                        <th className='text-left p-2'>For</th>
                        <th className='text-right p-2'>Amount</th>
                        <th className='text-left p-2'>Paid on</th>
                        <th className='text-left p-2'>Value date</th>
                        <th className='text-left p-2'>Confirmed by</th>
                        <th className='p-2' />
                      </tr>
                    </thead>
                    <tbody>
                      {confirmed.items.map((r) => (
                        <tr key={r.submissionId} className='border-t border-outline-variant/10'>
                          <td className='p-2 font-mono'>{r.submissionNumber}</td>
                          <td className='p-2'>{r.member.name}</td>
                          <td className='p-2'>{r.targets.map((t) => t.productLabel).join(', ')}</td>
                          <td className='p-2 text-right font-mono'>{r.payment ? naira(r.payment.amount) : '—'}</td>
                          <td className='p-2 whitespace-nowrap'>{r.paidOn}</td>
                          <td className='p-2 whitespace-nowrap font-semibold'>{r.payment?.valueDate ?? '—'}</td>
                          <td className='p-2'>{r.confirmedByName ?? '—'}</td>
                          <td className='p-2 text-right'>
                            {r.payment?.status === 'CONFIRMED' ? (
                              <span className='inline-flex gap-1'>
                                <Button size='sm' variant='outline' className='h-7 text-xs' onClick={() => setCorrecting(r)}>
                                  Correct value date
                                </Button>
                                {/* P3-09: reversal needs PAYMENTS_REVERSE (checked on that page) */}
                                <Button asChild size='sm' variant='ghost' className='h-7 text-xs'>
                                  <Link href={`/admin/reversals?q=${encodeURIComponent(r.payment.paymentNumber)}`}>Reverse…</Link>
                                </Button>
                              </span>
                            ) : (
                              <span className='text-muted-foreground'>{r.payment?.status === 'REVERSED' ? 'Reversed' : ''}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollableTable>
              </div>
            </>
          )}
          <Pager page={confirmed.page} totalPages={confirmed.totalPages} onPage={(p) => setParams({ page: String(p) })} />
        </>
      ) : null}

      {reviewing ? (
        <ReviewDialog
          item={reviewing}
          isOwner={isOwner}
          onClose={() => setReviewing(null)}
          onSubmitConfirm={(payload) => handleConfirmSubmission(reviewing, payload)}
          onSubmitReject={(reason) => handleRejectSubmission(reviewing, reason)}
        />
      ) : null}
      {correcting ? (
        <CorrectValueDateDialog
          row={correcting}
          onClose={() => setCorrecting(null)}
          onDone={() => {
            setCorrecting(null)
            router.refresh()
          }}
        />
      ) : null}
    </div>
  )
}

const FilterChip = ({
  active,
  tone,
  onClick,
  children,
}: {
  active: boolean
  tone?: 'warn'
  onClick: () => void
  children: React.ReactNode
}) => (
  <button
    type='button'
    onClick={onClick}
    aria-pressed={active}
    className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
      active
        ? tone === 'warn'
          ? 'bg-amber-600 text-white border-amber-600'
          : 'bg-primary text-on-primary border-primary'
        : 'bg-surface-container-lowest border-outline-variant/30 hover:bg-surface-container'
    }`}
  >
    {children}
  </button>
)

const Pager = ({ page, totalPages, onPage }: { page: number; totalPages: number; onPage: (p: number) => void }) =>
  totalPages > 1 ? (
    <div className='flex items-center justify-end gap-2 text-xs'>
      <Button size='sm' variant='outline' disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <span>
        Page {page} of {totalPages}
      </span>
      <Button size='sm' variant='outline' disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </div>
  ) : null

const QueueCard = ({ item, slaHours, onReview }: { item: ReviewQueueItem; slaHours: number; onReview: () => void }) => {
  const confirmedDuplicate = item.duplicates.some((d) => d.status === 'CONFIRMED')
  return (
    <Card className={`p-4 flex flex-col gap-3 ${item.slaBreached ? 'border-amber-400' : ''}`}>
      <div className='flex flex-col md:flex-row md:items-start justify-between gap-3'>
        <div className='flex flex-col gap-1 min-w-0'>
          <div className='flex flex-wrap items-center gap-2 text-sm'>
            <span className='font-semibold text-primary'>{item.member.name}</span>
            {item.member.membershipNumber ? (
              <span className='text-xs text-muted-foreground font-mono'>{item.member.membershipNumber}</span>
            ) : null}
            <span className='text-xs text-muted-foreground font-mono'>{item.submissionNumber}</span>
          </div>
          <div className='text-xs text-muted-foreground'>
            {item.targets.map((t, i) => (
              <span key={i}>
                {i > 0 ? ' · ' : ''}
                {t.adminHref ? (
                  <Link href={t.adminHref} className='underline'>
                    {t.productLabel}
                  </Link>
                ) : (
                  t.productLabel
                )}
                {t.periodLabel ? ` — ${t.periodLabel}` : ''}
              </span>
            ))}
          </div>
          <div className='text-xs flex flex-wrap gap-x-4 gap-y-1'>
            <span>
              Paid on <strong>{item.paidOn}</strong>
            </span>
            <span>Ref: {item.bankReference ?? '—'}</span>
            {item.payerAccountName ? <span>Payer: {item.payerAccountName}</span> : null}
          </div>
        </div>
        <div className='flex md:flex-col items-center md:items-end gap-2 shrink-0'>
          <span className='text-lg font-bold font-mono text-primary'>{naira(item.claimedAmount)}</span>
          <span
            className={`inline-flex items-center gap-1 text-[11px] font-semibold rounded-full px-2 py-0.5 ${
              item.slaBreached ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300' : 'bg-surface-container text-muted-foreground'
            }`}
            title={`Review target: ${slaHours} hours`}
          >
            <Clock className='w-3 h-3' /> Waiting {ageText(item.ageHours)}
          </span>
        </div>
      </div>

      {item.duplicates.length > 0 ? (
        <div className={`flex items-start gap-2 rounded-md p-2 text-xs ${confirmedDuplicate ? 'bg-error-container/30 text-error' : 'bg-amber-50 dark:bg-amber-500/10'}`}>
          <AlertTriangle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>
            Possible duplicate of{' '}
            {item.duplicates
              .map((d) => `${d.submissionNumber} (${d.kind === 'FILE' ? 'same receipt file' : 'same reference, amount and date'}, ${d.status.toLowerCase()}, ${d.memberName})`)
              .join('; ')}
            .{confirmedDuplicate ? ' Confirming it is blocked unless the owner overrides.' : ''}
          </span>
        </div>
      ) : null}
      {item.priorRejections.length > 0 ? (
        <div className='text-xs rounded-md bg-surface-container p-2'>
          Replaces rejected receipt{item.priorRejections.length > 1 ? 's' : ''}:{' '}
          {item.priorRejections.map((r) => `${r.submissionNumber} (“${r.reason ?? 'no reason'}”)`).join('; ')}
        </div>
      ) : null}

      <div className='flex flex-wrap items-center justify-between gap-2'>
        {item.receiptUrl ? (
          <a href={item.receiptUrl} target='_blank' rel='noreferrer' className='inline-flex items-center gap-1 text-xs underline'>
            <FileText className='w-3.5 h-3.5' /> View receipt <ExternalLink className='w-3 h-3' />
          </a>
        ) : (
          <span className='text-xs text-error'>No receipt file attached</span>
        )}
        <Button size='sm' onClick={onReview}>
          Review
        </Button>
      </div>
    </Card>
  )
}

type ReviewConfirmPayload = {
  confirmedAmount: string
  valueDate: string
  valueDateChangeReason?: string
  allowDuplicateOverride?: boolean
}

const ReviewDialog = ({
  item,
  isOwner,
  onClose,
  onSubmitConfirm,
  onSubmitReject,
}: {
  item: ReviewQueueItem
  isOwner: boolean
  onClose: () => void
  /** Resolves with an error message to show in the dialog, or null when the decision was accepted. */
  onSubmitConfirm: (payload: ReviewConfirmPayload) => Promise<string | null>
  onSubmitReject: (reason: string) => Promise<string | null>
}) => {
  const [isPending, startTransition] = useTransition()
  const [mode, setMode] = useState<'confirm' | 'reject'>('confirm')
  const [amount, setAmount] = useState(String(item.claimedAmount))
  const [valueDate, setValueDate] = useState(item.paidOn)
  const [dateReason, setDateReason] = useState('')
  const [rejectReason, setRejectReason] = useState('')
  const [override, setOverride] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dateChanged = valueDate !== item.paidOn
  const amountDiffers = Number(amount) !== item.claimedAmount
  const confirmedDuplicate = item.duplicates.some((d) => d.status === 'CONFIRMED')
  const today = useMemo(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date()), [])

  const confirm = () => {
    setError(null)
    if (dateChanged && dateReason.trim().length < 5) {
      setError('Say why the value date differs from the paid-on date.')
      return
    }
    startTransition(async () => {
      const failure = await onSubmitConfirm({
        confirmedAmount: amount,
        valueDate,
        valueDateChangeReason: dateChanged ? dateReason.trim() : undefined,
        allowDuplicateOverride: override || undefined,
      })
      if (failure) setError(failure)
    })
  }
  const reject = () => {
    setError(null)
    if (rejectReason.trim().length < 5) {
      setError('Give the member a clear reason (at least 5 characters).')
      return
    }
    startTransition(async () => {
      const failure = await onSubmitReject(rejectReason.trim())
      if (failure) setError(failure)
    })
  }

  return (
    <Dialog open onOpenChange={(o) => (!o && !isPending ? onClose() : undefined)}>
      <DialogContent mobileSheet className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>
            Review {item.submissionNumber} · {item.member.name}
          </DialogTitle>
          <DialogDescription>
            Claimed {naira(item.claimedAmount)}, paid on {item.paidOn}
            {item.bankReference ? `, reference ${item.bankReference}` : ''}.
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          {item.receivingAccount ? (
            <p className='text-xs text-muted-foreground'>
              Paid into {item.receivingAccount.bankName} · {item.receivingAccount.accountNumber} ({item.receivingAccount.accountName})
            </p>
          ) : null}
          {item.shieldNote ? (
            <p className='flex items-start gap-2 text-xs rounded-md bg-surface-container p-2'>
              <ShieldCheck className='w-4 h-4 shrink-0 mt-0.5 text-primary' /> {item.shieldNote}
            </p>
          ) : null}

          <div className='flex gap-2'>
            <Button size='sm' variant={mode === 'confirm' ? 'default' : 'outline'} onClick={() => setMode('confirm')} disabled={isPending}>
              Confirm
            </Button>
            <Button size='sm' variant={mode === 'reject' ? 'destructive' : 'outline'} onClick={() => setMode('reject')} disabled={isPending}>
              Reject
            </Button>
          </div>

          {mode === 'confirm' ? (
            <div className='flex flex-col gap-3'>
              <div className='grid gap-1'>
                <Label htmlFor='rv-amount' className='text-xs'>Amount received (₦)</Label>
                <Input id='rv-amount' inputMode='decimal' value={amount} onChange={(e) => setAmount(e.target.value)} />
                {amountDiffers ? (
                  <span className='text-[11px] text-amber-700'>Differs from the claimed {naira(item.claimedAmount)}.</span>
                ) : null}
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='rv-date' className='text-xs'>Value date (the day the money reached the account)</Label>
                <Input id='rv-date' type='date' max={today} value={valueDate} onChange={(e) => setValueDate(e.target.value)} />
              </div>
              {dateChanged ? (
                <div className='grid gap-1'>
                  <Label htmlFor='rv-date-reason' className='text-xs'>Why the value date differs from the paid-on date</Label>
                  <Textarea id='rv-date-reason' rows={2} value={dateReason} onChange={(e) => setDateReason(e.target.value)} />
                </div>
              ) : null}
              {confirmedDuplicate && isOwner ? (
                <label className='flex items-start gap-2 text-xs'>
                  <input type='checkbox' checked={override} onChange={(e) => setOverride(e.target.checked)} className='mt-0.5' />
                  Owner override: I checked the bank statement and this is a separate payment, not a duplicate.
                </label>
              ) : null}
              {error ? <p role='alert' className='text-xs text-error'>{error}</p> : null}
            </div>
          ) : (
            <div className='flex flex-col gap-3'>
              <div className='grid gap-1'>
                <Label htmlFor='rv-reject' className='text-xs'>Reason (the member sees this)</Label>
                <Textarea
                  id='rv-reject'
                  rows={3}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder='For example: the amount on the receipt does not match the bank statement.'
                />
              </div>
              {error ? <p role='alert' className='text-xs text-error'>{error}</p> : null}
            </div>
          )}
        </DialogBody>

        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          {mode === 'confirm' ? (
            <Button onClick={confirm} disabled={isPending}>
              {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null} Confirm {amount ? naira(Number(amount) || 0) : ''}
            </Button>
          ) : (
            <Button variant='destructive' onClick={reject} disabled={isPending}>
              {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null} Reject receipt
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const CorrectValueDateDialog = ({
  row,
  onClose,
  onDone,
}: {
  row: ConfirmedRow
  onClose: () => void
  onDone: () => void
}) => {
  const [isPending, startTransition] = useTransition()
  const [date, setDate] = useState(row.payment?.valueDate ?? '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const today = useMemo(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date()), [])

  const submit = () => {
    if (!row.payment) return
    setError(null)
    if (reason.trim().length < 5) {
      setError('Say why the value date is being corrected.')
      return
    }
    startTransition(async () => {
      const res = await correctPaymentValueDateAction({ paymentId: row.payment!.id, newValueDate: date, reason: reason.trim() })
      if (res.success) {
        toast.success(`Value date of ${row.payment!.paymentNumber} corrected to ${date}.`)
        onDone()
      } else setError(res.error ?? 'The value date could not be corrected.')
    })
  }

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent mobileSheet className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>Correct value date · {row.payment?.paymentNumber}</DialogTitle>
          <DialogDescription>
            {row.member.name} · currently {row.payment?.valueDate} (paid on {row.paidOn}). Late penalties, savings interest and
            forfeiture are recalculated from the new date.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className='grid gap-1'>
            <Label htmlFor='cv-date' className='text-xs'>New value date</Label>
            <Input id='cv-date' type='date' max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className='grid gap-1'>
            <Label htmlFor='cv-reason' className='text-xs'>Reason (for example, what the bank statement shows)</Label>
            <Textarea id='cv-reason' rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          {error ? <p role='alert' className='text-xs text-error'>{error}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={isPending || !date || date === row.payment?.valueDate}>
            {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null} Save value date
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
