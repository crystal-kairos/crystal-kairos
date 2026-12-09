'use client'

import React, { useState, useTransition } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { AlertTriangle, Loader2, Search, ShieldAlert, Undo2 } from 'lucide-react'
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
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { useStepUp } from '@/components/auth/StepUpDialog'
import { formatCurrency } from '@/lib/formatter'
import {
  getPaymentForReversalAction,
  resolveCapacityAlertAction,
  resolveManualCorrectionAction,
  reverseDisbursementAction,
  reversePaymentAction,
} from '@/models/reversals/actions'
import type { PaymentForReversal, ReversalSearchResult } from '@/lib/services/reversal-query.service'

const naira = (n: number) => formatCurrency(n)
const day = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', dateStyle: 'medium' }).format(new Date(iso))

const PURPOSE_LABELS: Record<string, string> = {
  WALLET_WITHDRAWAL: 'Wallet withdrawal',
  EAJO_PAYOUT: 'E-ajo payout',
  LOAN_DISBURSEMENT: 'Loan disbursement',
}
const SOURCE_LABELS: Record<string, string> = {
  RECEIPT: 'Receipt',
  WALLET: 'From wallet',
  RECOVERY: 'Recovery',
  SUSPENSE_MATCH: 'Unidentified deposit',
}
const ALERT_LABELS: Record<string, string> = {
  LOAN_SUPPORT_UNCOVERED: "Borrower's loans no longer covered by savings and guarantees",
  GUARANTOR_UNDERFUNDED: "Guarantor's savings no longer cover what they guarantee",
}

type Disbursement = ReversalSearchResult['disbursements'][number]

/**
 * P3-09 — reverse a confirmed payment (§2.10 cascade) or a paid payout (failed-payout path).
 * Every reversal needs a reason and step-up; the owner is needed for old or large ones (A-13).
 */
export const ReversalsClient = ({
  data,
  isOwner,
  initialQuery,
}: {
  data: ReversalSearchResult
  isOwner: boolean
  initialQuery: string
}) => {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const [isNavigating, startNav] = useTransition()
  const [search, setSearch] = useState(initialQuery)
  const [payment, setPayment] = useState<PaymentForReversal | null>(null)
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [disbursement, setDisbursement] = useState<Disbursement | null>(null)
  const [resolving, setResolving] = useState<{ type: 'alert' | 'task'; id: string; label: string } | null>(null)

  const go = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString())
    for (const [k, v] of Object.entries(patch)) {
      if (!v) next.delete(k)
      else next.set(k, v)
    }
    startNav(() => router.push(`${pathname}?${next.toString()}`))
  }

  const openPayment = async (id: string) => {
    setLoadingId(id)
    const res = await getPaymentForReversalAction(id)
    setLoadingId(null)
    if (res.success) setPayment(res.data)
    else toast.error(res.error ?? 'The payment could not be loaded.')
  }

  return (
    <div className='flex flex-col gap-5 w-full max-w-6xl mx-auto py-2'>
      <header>
        <h1 className='text-2xl font-bold text-primary flex items-center gap-2'>
          <Undo2 className='w-6 h-6' /> Reversals
        </h1>
        <p className='text-sm text-muted-foreground mt-1'>
          Reverse a payment that was confirmed by mistake, or a payout whose transfer did not reach the member. Nothing is
          deleted: every step is posted and audited. Reversals of payments confirmed more than 30 days ago or above{' '}
          {naira(data.threshold)} need the owner.
        </p>
      </header>

      {data.tasks.length > 0 || data.alerts.length > 0 ? (
        <Card className='p-4 flex flex-col gap-3 border-amber-500/40'>
          <h2 className='text-sm font-semibold flex items-center gap-2'>
            <ShieldAlert className='w-4 h-4 text-amber-600' /> Needs attention
          </h2>
          {data.tasks.map((t) => (
            <div key={t.id} className='text-xs flex flex-col md:flex-row md:items-center justify-between gap-2 border-t pt-2'>
              <div>
                <p className='font-semibold'>
                  Owner correction · {t.member.name} · payment {t.paymentNumber} ({naira(t.amount)})
                </p>
                <p className='text-muted-foreground'>
                  The payment started a savings plan that has later deposits, so it cannot be reversed automatically.
                  Requested by {t.requestedBy} on {day(t.createdAt)}: {t.reason}
                </p>
              </div>
              {isOwner ? (
                <Button size='sm' variant='outline' className='h-7 text-xs' onClick={() => setResolving({ type: 'task', id: t.id, label: `payment ${t.paymentNumber}` })}>
                  Mark corrected
                </Button>
              ) : (
                <span className='text-muted-foreground'>Owner only</span>
              )}
            </div>
          ))}
          {data.alerts.map((a) => (
            <div key={a.id} className='text-xs flex flex-col md:flex-row md:items-center justify-between gap-2 border-t pt-2'>
              <div>
                <p className='font-semibold'>
                  {ALERT_LABELS[a.kind] ?? a.kind} · {a.member.name}
                </p>
                <p className='text-muted-foreground'>
                  Needed {naira(a.requiredAmount)}, covered {naira(a.availableAmount)}, short {naira(a.shortfall)} (after a{' '}
                  {a.sourceType === 'DISBURSEMENT_REVERSAL' ? 'payout' : 'payment'} reversal on {day(a.createdAt)}). Nothing was
                  taken from anyone; follow up with the member.
                </p>
              </div>
              <Button size='sm' variant='outline' className='h-7 text-xs' onClick={() => setResolving({ type: 'alert', id: a.id, label: a.member.name })}>
                Resolve
              </Button>
            </div>
          ))}
        </Card>
      ) : null}

      <form
        className='flex gap-2'
        onSubmit={(e) => {
          e.preventDefault()
          go({ q: search.trim() || null, page: null })
        }}
      >
        <Input
          placeholder='Search payment or member…'
          aria-label='Search by payment or payout number, or by member name or username'
          title='Search by payment or payout number, or by member name or username'
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Button type='submit' variant='outline' className='shrink-0' disabled={isNavigating}>
          {isNavigating ? <Loader2 className='w-4 h-4 animate-spin' /> : <Search className='w-4 h-4' />} Search
        </Button>
      </form>

      <section className='flex flex-col gap-2'>
        <h2 className='text-sm font-semibold'>Payments</h2>
        {data.payments.length === 0 ? (
          <Card className='p-8 text-center text-sm text-muted-foreground border-dashed'>No payments found.</Card>
        ) : (
          <>
            <div className='md:hidden space-y-2.5'>
              {data.payments.map((p) => (
                <Card key={p.id} className='p-3.5 space-y-2 text-xs'>
                  <div className='flex items-start justify-between gap-2'>
                    <div className='min-w-0'>
                      <p className='font-semibold text-sm text-primary truncate'>{p.member.name}</p>
                      <p className='font-mono text-muted-foreground'>{p.paymentNumber}</p>
                    </div>
                    <span className='font-mono font-bold text-sm text-primary shrink-0'>{naira(p.amount)}</span>
                  </div>
                  <div className='flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground'>
                    <span>{SOURCE_LABELS[p.source] ?? p.source}</span>
                    <span>{p.products.join(', ')}</span>
                    <span>Value date {p.valueDate}</span>
                  </div>
                  <div className='flex items-center justify-end pt-2 border-t border-outline-variant/15'>
                    {p.status === 'REVERSED' ? (
                      <span className='text-muted-foreground'>Reversed</span>
                    ) : p.needsOwner && !isOwner ? (
                      <span className='text-muted-foreground'>Owner only</span>
                    ) : (
                      <Button size='sm' variant='outline' className='h-8 text-xs' disabled={loadingId === p.id} onClick={() => openPayment(p.id)}>
                        {loadingId === p.id ? <Loader2 className='w-3 h-3 animate-spin' /> : null} Reverse…
                      </Button>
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
                      <th className='text-left p-2'>Payment</th>
                      <th className='text-left p-2'>Member</th>
                      <th className='text-left p-2'>Source</th>
                      <th className='text-left p-2'>For</th>
                      <th className='text-right p-2'>Amount</th>
                      <th className='text-left p-2'>Value date</th>
                      <th className='p-2' />
                    </tr>
                  </thead>
                  <tbody>
                    {data.payments.map((p) => (
                      <tr key={p.id} className='border-t border-outline-variant/10'>
                        <td className='p-2 font-mono'>{p.paymentNumber}</td>
                        <td className='p-2'>{p.member.name}</td>
                        <td className='p-2'>{SOURCE_LABELS[p.source] ?? p.source}</td>
                        <td className='p-2'>{p.products.join(', ')}</td>
                        <td className='p-2 text-right font-mono'>{naira(p.amount)}</td>
                        <td className='p-2 whitespace-nowrap'>{p.valueDate}</td>
                        <td className='p-2 text-right whitespace-nowrap'>
                          {p.status === 'REVERSED' ? (
                            <span className='text-muted-foreground'>Reversed</span>
                          ) : p.needsOwner && !isOwner ? (
                            <span className='text-muted-foreground'>Owner only</span>
                          ) : (
                            <Button size='sm' variant='outline' className='h-7 text-xs' disabled={loadingId === p.id} onClick={() => openPayment(p.id)}>
                              {loadingId === p.id ? <Loader2 className='w-3 h-3 animate-spin' /> : null} Reverse…
                            </Button>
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
        {data.totalPages > 1 ? (
          <div className='flex items-center justify-end gap-2 text-xs'>
            <Button size='sm' variant='outline' disabled={data.page <= 1} onClick={() => go({ page: String(data.page - 1) })}>
              Previous
            </Button>
            <span>
              Page {data.page} of {data.totalPages}
            </span>
            <Button size='sm' variant='outline' disabled={data.page >= data.totalPages} onClick={() => go({ page: String(data.page + 1) })}>
              Next
            </Button>
          </div>
        ) : null}
      </section>

      <section className='flex flex-col gap-2'>
        <h2 className='text-sm font-semibold'>Paid payouts</h2>
        <p className='text-xs text-muted-foreground'>
          Use this when the bank returned a transfer. The loan, withdrawal or e-ajo payout goes back to approved so it can be paid
          again; the member owes nothing because of it.
        </p>
        {data.disbursements.length === 0 ? (
          <Card className='p-8 text-center text-sm text-muted-foreground border-dashed'>No paid payouts found.</Card>
        ) : (
          <>
            <div className='md:hidden space-y-2.5'>
              {data.disbursements.map((d) => (
                <Card key={d.id} className='p-3.5 space-y-2 text-xs'>
                  <div className='flex items-start justify-between gap-2'>
                    <div className='min-w-0'>
                      <p className='font-semibold text-sm text-primary truncate'>{d.recipient.name}</p>
                      <p className='font-mono text-muted-foreground'>{d.disbursementNumber}</p>
                    </div>
                    <span className='font-mono font-bold text-sm text-primary shrink-0'>{naira(d.amount)}</span>
                  </div>
                  <div className='flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground'>
                    <span>{PURPOSE_LABELS[d.purpose] ?? d.purpose}</span>
                    <span>Value date {d.valueDate}</span>
                  </div>
                  <div className='flex items-center justify-end pt-2 border-t border-outline-variant/15'>
                    {d.needsOwner && !isOwner ? (
                      <span className='text-muted-foreground'>Owner only</span>
                    ) : (
                      <Button size='sm' variant='outline' className='h-8 text-xs' onClick={() => setDisbursement(d)}>
                        Transfer failed…
                      </Button>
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
                      <th className='text-left p-2'>Payout</th>
                      <th className='text-left p-2'>Member</th>
                      <th className='text-left p-2'>Kind</th>
                      <th className='text-right p-2'>Amount</th>
                      <th className='text-left p-2'>Value date</th>
                      <th className='p-2' />
                    </tr>
                  </thead>
                  <tbody>
                    {data.disbursements.map((d) => (
                      <tr key={d.id} className='border-t border-outline-variant/10'>
                        <td className='p-2 font-mono'>{d.disbursementNumber}</td>
                        <td className='p-2'>{d.recipient.name}</td>
                        <td className='p-2'>{PURPOSE_LABELS[d.purpose] ?? d.purpose}</td>
                        <td className='p-2 text-right font-mono'>{naira(d.amount)}</td>
                        <td className='p-2 whitespace-nowrap'>{d.valueDate}</td>
                        <td className='p-2 text-right whitespace-nowrap'>
                          {d.needsOwner && !isOwner ? (
                            <span className='text-muted-foreground'>Owner only</span>
                          ) : (
                            <Button size='sm' variant='outline' className='h-7 text-xs' onClick={() => setDisbursement(d)}>
                              Transfer failed…
                            </Button>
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
      </section>

      {payment ? (
        <ReversePaymentDialog payment={payment} isOwner={isOwner} onClose={() => setPayment(null)} onDone={() => { setPayment(null); router.refresh() }} />
      ) : null}
      {disbursement ? (
        <ReverseDisbursementDialog disbursement={disbursement} onClose={() => setDisbursement(null)} onDone={() => { setDisbursement(null); router.refresh() }} />
      ) : null}
      {resolving ? (
        <ResolveDialog item={resolving} onClose={() => setResolving(null)} onDone={() => { setResolving(null); router.refresh() }} />
      ) : null}
    </div>
  )
}

const ReasonField = ({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) => (
  <div className='grid gap-1'>
    <Label htmlFor={id} className='text-xs'>Reason (shown to the member and kept in the audit log)</Label>
    <Textarea id={id} rows={2} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} />
  </div>
)

const ReversePaymentDialog = ({
  payment,
  isOwner,
  onClose,
  onDone,
}: {
  payment: PaymentForReversal
  isOwner: boolean
  onClose: () => void
  onDone: () => void
}) => {
  const [isPending, startTransition] = useTransition()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const { withStepUp, stepUpDialog } = useStepUp()
  const blockedByOwner = payment.needsOwner && !isOwner
  const canReverse = payment.status === 'CONFIRMED' && !blockedByOwner

  const submit = () => {
    setError(null)
    if (reason.trim().length < 5) {
      setError('Say why the payment is being reversed (at least 5 characters).')
      return
    }
    startTransition(async () => {
      const res = await withStepUp(() => reversePaymentAction({ paymentId: payment.id, reason: reason.trim() }))
      if (res.success) {
        const d = res.data
        const extra = [
          Number(d.shortfall) > 0 ? `${naira(Number(d.shortfall))} already spent from the wallet is now owed by the member` : null,
          d.reopenedPayments > 0 ? `${d.reopenedPayments} wallet payment(s) reopened` : null,
          d.capacityAlerts > 0 ? `${d.capacityAlerts} capacity alert(s) raised` : null,
        ].filter(Boolean)
        toast.success(`Payment ${d.paymentNumber} reversed.${extra.length ? ` ${extra.join('; ')}.` : ''}`)
        onDone()
      } else {
        setError(res.error ?? 'The payment could not be reversed.')
      }
    })
  }

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent mobileSheet className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>Reverse payment {payment.paymentNumber}</DialogTitle>
          <DialogDescription>
            {payment.member.name} · {naira(payment.amount)} · {SOURCE_LABELS[payment.source] ?? payment.source} · value date{' '}
            {payment.valueDate}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className='text-xs flex flex-col gap-1'>
            <p className='font-semibold'>What it paid (all of it is reversed):</p>
            <ul className='list-disc pl-5'>
              {payment.allocations.map((a) => (
                <li key={a.id}>
                  {a.product} · {a.component.toLowerCase().replace('_', ' ')} · {naira(a.amount)}
                  {a.status === 'REVERSED' ? ' (already reversed)' : ''}
                </li>
              ))}
            </ul>
            {payment.walletCredit > 0 ? (
              <p className='text-amber-700'>
                {naira(payment.walletCredit)} went to the member&apos;s wallet. It is taken back from the wallet; if it was already
                used, those wallet payments are reopened, and anything withdrawn becomes a debt the member owes.
              </p>
            ) : null}
            {payment.firstDepositBlocked ? (
              <p className='text-error flex gap-1'>
                <AlertTriangle className='w-3 h-3 mt-0.5 shrink-0' /> This payment started a savings plan that has later deposits. The
                reversal will be refused and the owner given a correction task.
              </p>
            ) : null}
            {payment.needsOwner ? (
              <p className={blockedByOwner ? 'text-error' : 'text-muted-foreground'}>
                {payment.tooOld ? 'Confirmed more than 30 days ago' : `Above ${naira(payment.threshold)}`}: only the owner can reverse
                it.
              </p>
            ) : null}
            {payment.status === 'REVERSED' ? (
              <p className='text-muted-foreground'>
                Already reversed by {payment.reversedBy ?? 'staff'}: {payment.reversalReason}
              </p>
            ) : null}
          </div>
          {canReverse ? <ReasonField id='rp-reason' value={reason} onChange={setReason} /> : null}
          {error ? (
            <p role='alert' className='text-xs text-error'>
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose} disabled={isPending}>
            Close
          </Button>
          {canReverse ? (
            <Button variant='destructive' onClick={submit} disabled={isPending}>
              {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null} Reverse payment
            </Button>
          ) : null}
        </DialogFooter>
        {stepUpDialog}
      </DialogContent>
    </Dialog>
  )
}

const ReverseDisbursementDialog = ({
  disbursement,
  onClose,
  onDone,
}: {
  disbursement: Disbursement
  onClose: () => void
  onDone: () => void
}) => {
  const [isPending, startTransition] = useTransition()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const { withStepUp, stepUpDialog } = useStepUp()

  const submit = () => {
    setError(null)
    if (reason.trim().length < 5) {
      setError('Say what happened to the transfer (at least 5 characters).')
      return
    }
    startTransition(async () => {
      const res = await withStepUp(() => reverseDisbursementAction({ disbursementId: disbursement.id, reason: reason.trim() }))
      if (res.success) {
        toast.success(`Payout ${res.data.disbursementNumber} reversed; it is approved and can be paid again.`)
        onDone()
      } else {
        setError(res.error ?? 'The payout could not be reversed.')
      }
    })
  }

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent mobileSheet className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>Transfer failed · {disbursement.disbursementNumber}</DialogTitle>
          <DialogDescription>
            {PURPOSE_LABELS[disbursement.purpose]} of {naira(disbursement.amount)} to {disbursement.recipient.name} (value date{' '}
            {disbursement.valueDate}). The payout journal is reversed and the{' '}
            {disbursement.purpose === 'LOAN_DISBURSEMENT'
              ? 'loan goes back to approved, awaiting disbursement; its repayment schedule is removed'
              : disbursement.purpose === 'WALLET_WITHDRAWAL'
                ? 'withdrawal goes back to approved and holds the wallet again'
                : 'payout goes back to approved'}
            .
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <ReasonField id='rd-reason' value={reason} onChange={setReason} />
          {error ? (
            <p role='alert' className='text-xs text-error'>
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button variant='destructive' onClick={submit} disabled={isPending}>
            {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null} Reverse payout
          </Button>
        </DialogFooter>
        {stepUpDialog}
      </DialogContent>
    </Dialog>
  )
}

const ResolveDialog = ({
  item,
  onClose,
  onDone,
}: {
  item: { type: 'alert' | 'task'; id: string; label: string }
  onClose: () => void
  onDone: () => void
}) => {
  const [isPending, startTransition] = useTransition()
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = () => {
    setError(null)
    if (note.trim().length < 5) {
      setError('Describe what was done (at least 5 characters).')
      return
    }
    startTransition(async () => {
      const res =
        item.type === 'alert'
          ? await resolveCapacityAlertAction({ alertId: item.id, note: note.trim() })
          : await resolveManualCorrectionAction({ taskId: item.id, note: note.trim() })
      if (res.success) {
        toast.success('Marked as resolved.')
        onDone()
      } else setError(res.error ?? 'Could not be resolved.')
    })
  }
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent mobileSheet className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>{item.type === 'alert' ? 'Resolve capacity alert' : 'Mark correction done'}</DialogTitle>
          <DialogDescription>{item.label}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className='grid gap-1'>
            <Label htmlFor='rs-note' className='text-xs'>What was done</Label>
            <Textarea id='rs-note' rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {error ? (
            <p role='alert' className='text-xs text-error'>
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={isPending}>
            {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
