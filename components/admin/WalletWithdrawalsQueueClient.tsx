'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { AlertTriangle, Check, Clock, Landmark, Send, X } from 'lucide-react'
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
import { Textarea } from '@/components/ui/textarea'
import { useStepUp } from '@/components/auth/StepUpDialog'
import { WalletWithdrawalStatusBadge } from '@/components/wallet/WalletWithdrawalStatusBadge'
import { formatCurrency } from '@/lib/formatter'
import { cn } from '@/lib/utils'
import { uploadReceiptAction } from '@/models/eajo/actions'
import {
  approveWalletWithdrawalAction,
  markWalletWithdrawalFailedAction,
  recordWalletWithdrawalPaidAction,
  rejectWalletWithdrawalAction,
} from '@/models/wallet/actions'
import type { WalletWithdrawalQueueFilter, WalletWithdrawalRow } from '@/models/wallet/query'

export interface QueueRow extends WalletWithdrawalRow {
  member: { id: string; name: string; username: string }
  memberCheck: { availableBalance: number; heldBalance: number; overdueCount: number } | null
  /** Open and waiting longer than the ageing-alert setting (OQ-26). */
  isAgeing: boolean
}

interface Props {
  actorId: string
  filter: WalletWithdrawalQueueFilter
  ageingAlertHours: number
  ageingCount: number
  page: number
  pageSize: number
  total: number
  rows: QueueRow[]
}

const FILTERS: { id: WalletWithdrawalQueueFilter; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'requested', label: 'To approve' },
  { id: 'approved', label: 'To pay' },
  { id: 'paid', label: 'Paid' },
  { id: 'closed', label: 'Rejected / cancelled / failed' },
  { id: 'all', label: 'All' },
]

type DialogState =
  | { kind: 'approve'; row: QueueRow }
  | { kind: 'reject'; row: QueueRow }
  | { kind: 'fail'; row: QueueRow }
  | { kind: 'paid'; row: QueueRow }
  | null

const todayLagos = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date())

const ageLabel = (iso: string) => {
  const hours = Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000)
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`
}

/** Admin wallet-withdrawal queue (P3-08): approve, record payment (dual control), reject, mark failed. */
export function WalletWithdrawalsQueueClient({
  actorId,
  filter,
  ageingAlertHours,
  ageingCount,
  page,
  pageSize,
  total,
  rows,
}: Props) {
  const router = useRouter()
  const { withStepUp, stepUpDialog } = useStepUp()
  const [isPending, startTransition] = useTransition()
  const [dialog, setDialog] = useState<DialogState>(null)
  const [reason, setReason] = useState('')
  const [reference, setReference] = useState('')
  const [valueDate, setValueDate] = useState(todayLagos())
  const [evidence, setEvidence] = useState<File | null>(null)

  const open = (d: DialogState) => {
    setReason('')
    setReference('')
    setValueDate(todayLagos())
    setEvidence(null)
    setDialog(d)
  }

  const done = (msg: string) => {
    toast.success(msg)
    setDialog(null)
    router.refresh()
  }

  const submit = () => {
    if (!dialog) return
    const row = dialog.row
    startTransition(async () => {
      if (dialog.kind === 'approve') {
        const res = await withStepUp(() => approveWalletWithdrawalAction(row.id))
        if (!res.success) return void toast.error(res.error ?? 'Could not approve.')
        return done(`${row.withdrawalNumber} approved. Another staff member records the transfer.`)
      }
      if (dialog.kind === 'reject') {
        const res = await rejectWalletWithdrawalAction(row.id, reason)
        if (!res.success) return void toast.error(res.error ?? 'Could not reject.')
        return done(`${row.withdrawalNumber} rejected; the hold is released.`)
      }
      if (dialog.kind === 'fail') {
        const res = await markWalletWithdrawalFailedAction(row.id, reason)
        if (!res.success) return void toast.error(res.error ?? 'Could not update.')
        return done(`${row.withdrawalNumber} marked as failed; the hold is released.`)
      }
      // paid
      if (!evidence) return void toast.error('Attach the transfer evidence.')
      const fd = new FormData()
      fd.append('file', evidence)
      const up = await uploadReceiptAction(fd)
      if (!up.success || !up.fileId) return void toast.error(up.error ?? 'Evidence upload failed.')
      const res = await withStepUp(() =>
        recordWalletWithdrawalPaidAction({
          withdrawalId: row.id,
          valueDate,
          bankReference: reference,
          evidenceFileId: up.fileId as string,
        }),
      )
      if (!res.success) return void toast.error(res.error ?? 'Could not record the payment.')
      return done(
        res.data?.singleOperator
          ? `${row.withdrawalNumber} recorded as paid (single operator — flagged in the audit log).`
          : `${row.withdrawalNumber} recorded as paid.`,
      )
    })
  }

  const lastPage = Math.max(1, Math.ceil(total / pageSize))
  const href = (f: WalletWithdrawalQueueFilter, p = 1) => `/admin/wallet-withdrawals?filter=${f}&page=${p}`

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <h1 className='text-xl font-black text-primary'>Wallet withdrawals</h1>
        <p className='text-sm text-muted-foreground'>
          Members ask to withdraw wallet money to their verified bank account. Approve, then a different staff member
          transfers the money offline and records it with the evidence. Rejecting or failing a request releases the held
          amount.
        </p>
      </div>

      {ageingCount > 0 && (
        <div
          role='status'
          className='flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300'
        >
          <Clock className='w-4 h-4 shrink-0 mt-0.5' />
          <span>
            {ageingCount} open withdrawal request{ageingCount === 1 ? ' has' : 's have'} been waiting more than{' '}
            {ageingAlertHours} hours. Members&apos; money is held until they are paid or rejected.
          </span>
        </div>
      )}

      <HorizontalScrollStrip activeKey={filter} as='nav' aria-label='Filter withdrawals'>
        {FILTERS.map((f) => (
          <Link
            key={f.id}
            href={href(f.id)}
            aria-current={f.id === filter ? 'page' : undefined}
            className={cn(
              'shrink-0 rounded-full border px-3 py-1 text-xs font-semibold',
              f.id === filter ? 'bg-primary text-on-primary border-primary' : 'hover:bg-muted',
            )}
          >
            {f.label}
          </Link>
        ))}
      </HorizontalScrollStrip>

      {/* Mobile stacked cards */}
      <div className='md:hidden space-y-2.5'>
        {rows.length === 0 ? (
          <Card className='shadow-none p-6 text-sm text-muted-foreground'>Nothing here.</Card>
        ) : (
          rows.map((r) => (
            <Card key={r.id} className='shadow-none p-3.5 space-y-2.5 text-xs'>
              <div className='flex items-start justify-between gap-2'>
                <div className='min-w-0'>
                  <Link className='font-semibold text-sm text-primary hover:underline block truncate' href={`/dashboard/${r.member.id}/wallet`}>
                    {r.member.name}
                  </Link>
                  <p className='font-mono text-muted-foreground'>
                    {r.withdrawalNumber} · {ageLabel(r.requestedAt)}
                  </p>
                </div>
                <div className='text-right shrink-0'>
                  <p className='font-mono font-bold text-sm text-primary'>{formatCurrency(r.amount)}</p>
                  <div className='mt-0.5'>
                    <WalletWithdrawalStatusBadge status={r.status} />
                  </div>
                </div>
              </div>

              {r.isAgeing && (
                <span className='inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300'>
                  <Clock className='w-3 h-3' /> Over {ageingAlertHours}h
                </span>
              )}

              <div className='space-y-0.5 text-muted-foreground'>
                <p className='flex items-center gap-1.5 text-foreground'>
                  <Landmark className='w-3.5 h-3.5 text-muted-foreground shrink-0' />
                  <span className='truncate'>{r.bankName} · <span className='font-mono'>{r.accountNumber ?? r.accountNumberMasked}</span></span>
                </p>
                <p className='truncate'>{r.accountName}</p>
                {r.memberCheck && (
                  <p>
                    Available {formatCurrency(r.memberCheck.availableBalance)} · held {formatCurrency(r.memberCheck.heldBalance)}
                  </p>
                )}
                {r.memberCheck && r.memberCheck.overdueCount > 0 && (
                  <p className='text-amber-700 dark:text-amber-400 flex items-center gap-1'>
                    <AlertTriangle className='w-3 h-3' /> {r.memberCheck.overdueCount} overdue payment(s)
                  </p>
                )}
                {r.approvedByName && <p>Approved by {r.approvedByName}</p>}
                {r.status === 'PAID' && (
                  <p>
                    Paid {r.valueDate} by {r.paidByName} · ref {r.bankReference}
                    {r.evidenceFileId && (
                      <>
                        {' · '}
                        <a className='underline' href={`/api/files/${r.evidenceFileId}`} target='_blank' rel='noreferrer'>
                          evidence
                        </a>
                      </>
                    )}
                  </p>
                )}
                {r.rejectionReason && <p>Reason: {r.rejectionReason}</p>}
                {r.failureReason && <p>Reason: {r.failureReason}</p>}
              </div>

              {(r.status === 'REQUESTED' || r.status === 'APPROVED') && (
                <div className='pt-2 border-t border-outline-variant/15 space-y-1.5'>
                  <div className='flex flex-wrap gap-2'>
                    {r.status === 'REQUESTED' && (
                      <Button size='sm' disabled={isPending} onClick={() => open({ kind: 'approve', row: r })}>
                        <Check className='w-3.5 h-3.5 mr-1' /> Approve
                      </Button>
                    )}
                    {r.status === 'APPROVED' && (
                      <Button size='sm' disabled={isPending} onClick={() => open({ kind: 'paid', row: r })}>
                        <Send className='w-3.5 h-3.5 mr-1' /> Record payment
                      </Button>
                    )}
                    {r.status === 'APPROVED' && (
                      <Button size='sm' variant='outline' disabled={isPending} onClick={() => open({ kind: 'fail', row: r })}>
                        Transfer failed
                      </Button>
                    )}
                    <Button size='sm' variant='outline' disabled={isPending} onClick={() => open({ kind: 'reject', row: r })}>
                      <X className='w-3.5 h-3.5 mr-1' /> Reject
                    </Button>
                  </div>
                  {r.status === 'APPROVED' && r.approvedById === actorId && (
                    <p className='text-[11px] text-muted-foreground'>
                      You approved this; a different staff member should record the payment.
                    </p>
                  )}
                </div>
              )}
            </Card>
          ))
        )}
      </div>

      {/* Desktop table */}
      <Card className='hidden md:block shadow-none overflow-hidden'>
        <CardContent className='p-0'>
          {rows.length === 0 ? (
            <p className='p-6 text-sm text-muted-foreground'>Nothing here.</p>
          ) : (
            <ScrollableTable>
              <table className='w-full text-sm'>
                <thead className='text-left text-[11px] uppercase tracking-wider text-muted-foreground border-b'>
                  <tr>
                    <th className='px-4 py-2'>Request</th>
                    <th className='px-4 py-2'>Member</th>
                    <th className='px-4 py-2 text-right'>Amount</th>
                    <th className='px-4 py-2'>Pay to (snapshot)</th>
                    <th className='px-4 py-2'>Status</th>
                    <th className='px-4 py-2 text-right'>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className='border-b last:border-0 align-top'>
                      <td className='px-4 py-3'>
                        <p className='font-mono text-xs'>{r.withdrawalNumber}</p>
                        <p className='text-xs text-muted-foreground'>{ageLabel(r.requestedAt)}</p>
                        {r.isAgeing && (
                          <span className='mt-1 inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300'>
                            <Clock className='w-3 h-3' /> Over {ageingAlertHours}h
                          </span>
                        )}
                      </td>
                      <td className='px-4 py-3'>
                        <Link className='font-semibold hover:underline' href={`/dashboard/${r.member.id}/wallet`}>
                          {r.member.name}
                        </Link>
                        {r.memberCheck && (
                          <p className='text-xs text-muted-foreground'>
                            Available {formatCurrency(r.memberCheck.availableBalance)} · held{' '}
                            {formatCurrency(r.memberCheck.heldBalance)}
                          </p>
                        )}
                        {r.memberCheck && r.memberCheck.overdueCount > 0 && (
                          <p className='text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1'>
                            <AlertTriangle className='w-3 h-3' /> {r.memberCheck.overdueCount} overdue payment(s)
                          </p>
                        )}
                      </td>
                      <td className='px-4 py-3 text-right font-mono'>{formatCurrency(r.amount)}</td>
                      <td className='px-4 py-3'>
                        <p className='flex items-center gap-1.5'>
                          <Landmark className='w-3.5 h-3.5 text-muted-foreground' /> {r.bankName}
                        </p>
                        <p className='font-mono text-xs'>{r.accountNumber ?? r.accountNumberMasked}</p>
                        <p className='text-xs text-muted-foreground'>{r.accountName}</p>
                      </td>
                      <td className='px-4 py-3'>
                        <WalletWithdrawalStatusBadge status={r.status} />
                        {r.approvedByName && (
                          <p className='text-xs text-muted-foreground mt-1'>Approved by {r.approvedByName}</p>
                        )}
                        {r.status === 'PAID' && (
                          <p className='text-xs text-muted-foreground mt-1'>
                            Paid {r.valueDate} by {r.paidByName} · ref {r.bankReference}
                            {r.evidenceFileId && (
                              <>
                                {' · '}
                                <a className='underline' href={`/api/files/${r.evidenceFileId}`} target='_blank' rel='noreferrer'>
                                  evidence
                                </a>
                              </>
                            )}
                          </p>
                        )}
                        {r.rejectionReason && <p className='text-xs text-muted-foreground mt-1'>Reason: {r.rejectionReason}</p>}
                        {r.failureReason && <p className='text-xs text-muted-foreground mt-1'>Reason: {r.failureReason}</p>}
                      </td>
                      <td className='px-4 py-3'>
                        <div className='flex flex-wrap justify-end gap-2'>
                          {r.status === 'REQUESTED' && (
                            <Button size='sm' disabled={isPending} onClick={() => open({ kind: 'approve', row: r })}>
                              <Check className='w-3.5 h-3.5 mr-1' /> Approve
                            </Button>
                          )}
                          {r.status === 'APPROVED' && (
                            <Button size='sm' disabled={isPending} onClick={() => open({ kind: 'paid', row: r })}>
                              <Send className='w-3.5 h-3.5 mr-1' /> Record payment
                            </Button>
                          )}
                          {r.status === 'APPROVED' && (
                            <Button size='sm' variant='outline' disabled={isPending} onClick={() => open({ kind: 'fail', row: r })}>
                              Transfer failed
                            </Button>
                          )}
                          {(r.status === 'REQUESTED' || r.status === 'APPROVED') && (
                            <Button size='sm' variant='outline' disabled={isPending} onClick={() => open({ kind: 'reject', row: r })}>
                              <X className='w-3.5 h-3.5 mr-1' /> Reject
                            </Button>
                          )}
                        </div>
                        {r.status === 'APPROVED' && r.approvedById === actorId && (
                          <p className='text-[11px] text-muted-foreground text-right mt-1'>
                            You approved this; a different staff member should record the payment.
                          </p>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          )}
        </CardContent>
      </Card>

      <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
        <span>
          {total} request(s) · page {page} of {lastPage}
        </span>
        <div className='flex gap-2'>
          <Button asChild size='sm' variant='outline' disabled={page <= 1}>
            <Link aria-disabled={page <= 1} href={href(filter, Math.max(1, page - 1))}>Previous</Link>
          </Button>
          <Button asChild size='sm' variant='outline' disabled={page >= lastPage}>
            <Link aria-disabled={page >= lastPage} href={href(filter, Math.min(lastPage, page + 1))}>Next</Link>
          </Button>
        </div>
      </div>

      <Dialog open={!!dialog} onOpenChange={(o) => !o && !isPending && setDialog(null)}>
        <DialogContent mobileSheet className='sm:max-w-md'>
          {dialog && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {dialog.kind === 'approve' && 'Approve withdrawal'}
                  {dialog.kind === 'reject' && 'Reject withdrawal'}
                  {dialog.kind === 'fail' && 'Transfer failed'}
                  {dialog.kind === 'paid' && 'Record the transfer'}
                </DialogTitle>
                <DialogDescription>
                  {dialog.row.withdrawalNumber} · {dialog.row.member.name} · {formatCurrency(dialog.row.amount)} to{' '}
                  {dialog.row.bankName} {dialog.row.accountNumber ?? dialog.row.accountNumberMasked} ({dialog.row.accountName})
                </DialogDescription>
              </DialogHeader>

              <DialogBody>
                {dialog.kind === 'approve' && (
                  <p className='text-sm text-muted-foreground'>
                    The member must have nothing overdue. After approval a different staff member transfers the money and
                    records it. You will be asked to confirm it is you.
                  </p>
                )}

                {(dialog.kind === 'reject' || dialog.kind === 'fail') && (
                  <div className='flex flex-col gap-1.5'>
                    <Label htmlFor='ww-reason'>Reason (shown to the member)</Label>
                    <Textarea id='ww-reason' value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
                  </div>
                )}

                {dialog.kind === 'paid' && (
                  <div className='flex flex-col gap-3'>
                    <p className='text-sm text-muted-foreground'>
                      Pay exactly this amount to the account shown above (the account the member chose when asking).
                    </p>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='ww-date'>Transfer date</Label>
                      <Input id='ww-date' type='date' max={todayLagos()} value={valueDate} onChange={(e) => setValueDate(e.target.value)} />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='ww-ref'>Bank reference</Label>
                      <Input id='ww-ref' value={reference} onChange={(e) => setReference(e.target.value)} />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='ww-ev'>Transfer evidence (image or PDF)</Label>
                      <Input id='ww-ev' type='file' accept='image/*,application/pdf' onChange={(e) => setEvidence(e.target.files?.[0] ?? null)} />
                    </div>
                  </div>
                )}
              </DialogBody>

              <DialogFooter>
                <Button variant='outline' onClick={() => setDialog(null)} disabled={isPending}>
                  Close
                </Button>
                <Button
                  onClick={submit}
                  disabled={
                    isPending ||
                    ((dialog.kind === 'reject' || dialog.kind === 'fail') && reason.trim().length < 5) ||
                    (dialog.kind === 'paid' && (!reference.trim() || !evidence || !valueDate))
                  }
                  variant={dialog.kind === 'reject' || dialog.kind === 'fail' ? 'destructive' : 'default'}
                >
                  {isPending ? 'Working…' : 'Confirm'}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      {stepUpDialog}
    </div>
  )
}
