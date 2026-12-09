'use client'

import { useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Check, Plus, Undo2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useStepUp } from '@/components/auth/StepUpDialog'
import { formatCurrency } from '@/lib/formatter'
import { cn } from '@/lib/utils'
import { uploadReceiptAction } from '@/models/eajo/actions'
import {
  approveBankPostingAction,
  cancelBankPostingAction,
  draftBankPostingAction,
  rejectBankPostingAction,
  reverseBankPostingAction,
  type BankPostingFilter,
} from '@/models/reconciliation/bank-postings'
import type { BankPostingView } from '@/lib/services/bank-statement-posting.service'

type Kind = 'BANK_CHARGE' | 'BANK_INTEREST'

export const BANK_POSTING_STATUS_STYLE: Record<string, string> = {
  PENDING_APPROVAL: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  POSTED: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  REJECTED: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  CANCELLED: 'bg-slate-500/15 text-slate-700 dark:text-slate-300',
  REVERSED: 'bg-slate-500/15 text-slate-700 dark:text-slate-300',
}
export const BANK_POSTING_STATUS_LABEL: Record<string, string> = {
  PENDING_APPROVAL: 'Waiting for owner',
  POSTED: 'Posted',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  REVERSED: 'Reversed',
}

const FILTERS: { id: BankPostingFilter; label: string }[] = [
  { id: 'PENDING_APPROVAL', label: 'Waiting for owner' },
  { id: 'POSTED', label: 'Posted' },
  { id: 'REJECTED', label: 'Rejected' },
  { id: 'CANCELLED', label: 'Cancelled' },
  { id: 'REVERSED', label: 'Reversed' },
  { id: 'ALL', label: 'All' },
]

type DialogState =
  | { kind: 'draft' }
  | { kind: 'approve'; row: BankPostingView }
  | { kind: 'reject'; row: BankPostingView }
  | { kind: 'cancel'; row: BankPostingView }
  | { kind: 'reverse'; row: BankPostingView }
  | null

const newKey = () => crypto.randomUUID()

interface Props {
  filter: BankPostingFilter
  rows: BankPostingView[]
  isOwner: boolean
  actorId: string
  reconciledThrough: string | null
  today: string
}

/** Bank charges and interest (P3-10B, OQ-30): staff draft, the owner approves, rejects or reverses. */
export function BankPostingsClient({ filter, rows, isOwner, actorId, reconciledThrough, today }: Props) {
  const router = useRouter()
  const { withStepUp, stepUpDialog } = useStepUp()
  const [isPending, startTransition] = useTransition()
  const [dialog, setDialog] = useState<DialogState>(null)
  const [postingKind, setPostingKind] = useState<Kind>('BANK_CHARGE')
  const [amount, setAmount] = useState('')
  const [valueDate, setValueDate] = useState(today)
  const [narration, setNarration] = useState('')
  const [bankReference, setBankReference] = useState('')
  const [evidence, setEvidence] = useState<File | null>(null)
  const [text, setText] = useState('')
  const draftKey = useRef(newKey())

  const open = (d: DialogState) => {
    setText('')
    if (d?.kind === 'draft') {
      setPostingKind('BANK_CHARGE')
      setAmount('')
      setValueDate(today)
      setNarration('')
      setBankReference('')
      setEvidence(null)
      draftKey.current = newKey()
    }
    setDialog(d)
  }

  const done = (msg: string) => {
    toast.success(msg)
    setDialog(null)
    router.refresh()
  }

  const submit = () => {
    if (!dialog) return
    startTransition(async () => {
      if (dialog.kind === 'draft') {
        if (!evidence) return void toast.error('Attach the statement extract.')
        const fd = new FormData()
        fd.append('file', evidence)
        const up = await uploadReceiptAction(fd)
        if (!up.success || !up.fileId) return void toast.error(up.error ?? 'Evidence upload failed.')
        const res = await draftBankPostingAction({
          kind: postingKind,
          amount,
          valueDate,
          statementNarration: narration,
          bankReference: bankReference || null,
          evidenceFileId: up.fileId as string,
          reason: text,
          idempotencyKey: draftKey.current,
        })
        if (!res.success) return void toast.error(res.error ?? 'Could not save the item.')
        return done(`${res.data?.postingNumber} saved; it waits for the owner's approval.`)
      }
      const row = dialog.row
      if (dialog.kind === 'approve') {
        const res = await withStepUp(() => approveBankPostingAction({ postingId: row.id, note: text || null }))
        if (!res.success) return void toast.error(res.error ?? 'Could not approve.')
        return done(`${row.postingNumber} posted to the ledger.`)
      }
      if (dialog.kind === 'reject') {
        const res = await rejectBankPostingAction({ postingId: row.id, reason: text })
        if (!res.success) return void toast.error(res.error ?? 'Could not reject.')
        return done(`${row.postingNumber} rejected.`)
      }
      if (dialog.kind === 'cancel') {
        const res = await cancelBankPostingAction({ postingId: row.id, reason: text || null })
        if (!res.success) return void toast.error(res.error ?? 'Could not cancel.')
        return done(`${row.postingNumber} cancelled.`)
      }
      const res = await withStepUp(() => reverseBankPostingAction({ postingId: row.id, reason: text }))
      if (!res.success) return void toast.error(res.error ?? 'Could not reverse.')
      return done(`${row.postingNumber} reversed.`)
    })
  }

  const textOk = text.trim().length >= 5
  const canSubmit =
    !isPending &&
    (dialog?.kind === 'draft'
      ? Number(amount) > 0 && !!valueDate && narration.trim().length > 0 && !!evidence && textOk
      : dialog?.kind === 'reject' || dialog?.kind === 'reverse'
        ? textOk
        : !!dialog)

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <Link href='/admin/reconciliation' className='text-xs text-muted-foreground hover:underline inline-flex items-center gap-1'>
            <ArrowLeft className='w-3 h-3' /> Reconciliation
          </Link>
          <h1 className='text-xl font-black text-primary'>Bank charges and interest</h1>
          <p className='text-sm text-muted-foreground max-w-3xl'>
            Items on the bank statement that are not in the ledger yet: charges, stamp duty, SMS or VAT fees the bank took,
            or interest it paid. Staff record them with the statement extract; they reach the ledger only when the owner
            approves them.
            {reconciledThrough && ` Statements up to ${reconciledThrough} are reconciled, so items must be dated after that.`}
          </p>
        </div>
        <Button onClick={() => open({ kind: 'draft' })} disabled={isPending}>
          <Plus className='w-4 h-4 mr-1' /> Record a charge or interest
        </Button>
      </div>

      <HorizontalScrollStrip activeKey={filter} as='nav' aria-label='Filter bank postings'>
        {FILTERS.map((f) => (
          <Link
            key={f.id}
            href={`/admin/reconciliation/bank-postings?filter=${f.id}`}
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
          rows.map((r) => {
            const pending = r.status === 'PENDING_APPROVAL'
            const canCancel = pending && (isOwner || r.requestedById === actorId)
            return (
              <Card key={r.id} className='shadow-none p-3.5 space-y-2 text-xs'>
                <div className='flex items-start justify-between gap-2'>
                  <div className='min-w-0'>
                    <p className='font-semibold text-sm text-primary'>{r.kindLabel}</p>
                    <p className='font-mono text-muted-foreground'>{r.postingNumber}</p>
                  </div>
                  <div className='text-right shrink-0'>
                    <p
                      className={cn(
                        'font-mono font-bold text-sm whitespace-nowrap',
                        r.kind === 'BANK_CHARGE' ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400',
                      )}
                    >
                      {r.kind === 'BANK_CHARGE' ? '−' : '+'}
                      {formatCurrency(Number(r.amount))}
                    </p>
                    <span className={cn('inline-block mt-0.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', BANK_POSTING_STATUS_STYLE[r.status])}>
                      {BANK_POSTING_STATUS_LABEL[r.status]}
                    </span>
                  </div>
                </div>

                <div className='space-y-0.5 text-muted-foreground'>
                  <p className='text-foreground'>{r.statementNarration}</p>
                  <p>
                    Statement date {r.valueDate} · recorded by {r.requestedBy ?? '—'}
                  </p>
                  {r.bankReference && <p className='font-mono'>Ref: {r.bankReference}</p>}
                  <p>Reason: {r.reason}</p>
                  <a className='underline text-primary inline-block' href={`/api/files/${r.evidenceFileId}`} target='_blank' rel='noreferrer'>
                    statement extract
                  </a>
                  {r.decidedBy && !pending && (
                    <p>
                      {r.status === 'CANCELLED' ? 'Cancelled' : 'Decided'} by {r.decidedBy}
                      {r.decisionNote && `: ${r.decisionNote}`}
                    </p>
                  )}
                  {r.reversedBy && (
                    <p>
                      Reversed by {r.reversedBy}: {r.reversalReason}
                    </p>
                  )}
                </div>

                {(pending && (isOwner || canCancel)) || (r.status === 'POSTED' && isOwner) ? (
                  <div className='flex flex-wrap gap-2 pt-2 border-t border-outline-variant/15'>
                    {pending && isOwner && (
                      <>
                        <Button size='sm' onClick={() => open({ kind: 'approve', row: r })} disabled={isPending}>
                          <Check className='w-3.5 h-3.5 mr-1' /> Approve
                        </Button>
                        <Button size='sm' variant='outline' onClick={() => open({ kind: 'reject', row: r })} disabled={isPending}>
                          <X className='w-3.5 h-3.5 mr-1' /> Reject
                        </Button>
                      </>
                    )}
                    {canCancel && (
                      <Button size='sm' variant='ghost' onClick={() => open({ kind: 'cancel', row: r })} disabled={isPending}>
                        Cancel
                      </Button>
                    )}
                    {r.status === 'POSTED' && isOwner && (
                      <Button size='sm' variant='outline' onClick={() => open({ kind: 'reverse', row: r })} disabled={isPending}>
                        <Undo2 className='w-3.5 h-3.5 mr-1' /> Reverse
                      </Button>
                    )}
                  </div>
                ) : pending && !isOwner ? (
                  <p className='text-muted-foreground pt-1'>Waiting for the owner</p>
                ) : null}
              </Card>
            )
          })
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
                    <th className='px-4 py-2'>Item</th>
                    <th className='px-4 py-2 text-right'>Amount</th>
                    <th className='px-4 py-2'>From the statement</th>
                    <th className='px-4 py-2'>Status</th>
                    <th className='px-4 py-2 text-right'>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const pending = r.status === 'PENDING_APPROVAL'
                    const canCancel = pending && (isOwner || r.requestedById === actorId)
                    return (
                      <tr key={r.id} className='border-b last:border-0 align-top'>
                        <td className='px-4 py-3'>
                          <p className='font-semibold'>{r.kindLabel}</p>
                          <p className='font-mono text-xs'>{r.postingNumber}</p>
                          <p className='text-xs text-muted-foreground'>
                            Statement date {r.valueDate} · recorded by {r.requestedBy ?? '—'}
                          </p>
                          <p className='text-xs text-muted-foreground'>Reason: {r.reason}</p>
                        </td>
                        <td
                          className={cn(
                            'px-4 py-3 text-right font-mono whitespace-nowrap',
                            r.kind === 'BANK_CHARGE' ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400',
                          )}
                        >
                          {r.kind === 'BANK_CHARGE' ? '−' : '+'}
                          {formatCurrency(Number(r.amount))}
                        </td>
                        <td className='px-4 py-3'>
                          <p className='text-xs'>{r.statementNarration}</p>
                          {r.bankReference && <p className='font-mono text-xs text-muted-foreground'>{r.bankReference}</p>}
                          <a className='text-xs underline' href={`/api/files/${r.evidenceFileId}`} target='_blank' rel='noreferrer'>
                            statement extract
                          </a>
                        </td>
                        <td className='px-4 py-3'>
                          <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', BANK_POSTING_STATUS_STYLE[r.status])}>
                            {BANK_POSTING_STATUS_LABEL[r.status]}
                          </span>
                          {r.decidedBy && !pending && (
                            <p className='text-xs text-muted-foreground mt-1'>
                              {r.status === 'CANCELLED' ? 'Cancelled' : 'Decided'} by {r.decidedBy}
                              {r.decisionNote && `: ${r.decisionNote}`}
                            </p>
                          )}
                          {r.reversedBy && (
                            <p className='text-xs text-muted-foreground'>
                              Reversed by {r.reversedBy}: {r.reversalReason}
                            </p>
                          )}
                        </td>
                        <td className='px-4 py-3'>
                          <div className='flex flex-wrap justify-end gap-1.5'>
                            {pending && isOwner && (
                              <>
                                <Button size='sm' onClick={() => open({ kind: 'approve', row: r })} disabled={isPending}>
                                  <Check className='w-3.5 h-3.5 mr-1' /> Approve
                                </Button>
                                <Button size='sm' variant='outline' onClick={() => open({ kind: 'reject', row: r })} disabled={isPending}>
                                  <X className='w-3.5 h-3.5 mr-1' /> Reject
                                </Button>
                              </>
                            )}
                            {canCancel && (
                              <Button size='sm' variant='ghost' onClick={() => open({ kind: 'cancel', row: r })} disabled={isPending}>
                                Cancel
                              </Button>
                            )}
                            {r.status === 'POSTED' && isOwner && (
                              <Button size='sm' variant='outline' onClick={() => open({ kind: 'reverse', row: r })} disabled={isPending}>
                                <Undo2 className='w-3.5 h-3.5 mr-1' /> Reverse
                              </Button>
                            )}
                            {pending && !isOwner && !canCancel && <span className='text-xs text-muted-foreground'>Waiting for the owner</span>}
                          </div>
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

      <Dialog open={!!dialog} onOpenChange={(o) => !o && !isPending && setDialog(null)}>
        <DialogContent mobileSheet className='sm:max-w-lg'>
          {dialog && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {dialog.kind === 'draft' && 'Record a bank charge or interest'}
                  {dialog.kind === 'approve' && 'Approve and post to the ledger'}
                  {dialog.kind === 'reject' && 'Reject this item'}
                  {dialog.kind === 'cancel' && 'Cancel this item'}
                  {dialog.kind === 'reverse' && 'Reverse a posted item'}
                </DialogTitle>
                <DialogDescription>
                  {dialog.kind === 'draft'
                    ? 'Nothing is posted until the owner approves it.'
                    : `${dialog.row.postingNumber} · ${dialog.row.kindLabel} · ${formatCurrency(Number(dialog.row.amount))} · statement date ${dialog.row.valueDate}`}
                </DialogDescription>
              </DialogHeader>

              <DialogBody>
                {dialog.kind === 'draft' ? (
                  <div className='flex flex-col gap-3'>
                    <fieldset className='flex flex-col gap-1.5'>
                      <legend className='text-sm font-medium mb-1'>What is it?</legend>
                      <label className='flex items-center gap-2 text-sm'>
                        <input type='radio' name='bp-kind' checked={postingKind === 'BANK_CHARGE'} onChange={() => setPostingKind('BANK_CHARGE')} />
                        Bank charge (money the bank took: fees, stamp duty, SMS, VAT)
                      </label>
                      <label className='flex items-center gap-2 text-sm'>
                        <input type='radio' name='bp-kind' checked={postingKind === 'BANK_INTEREST'} onChange={() => setPostingKind('BANK_INTEREST')} />
                        Bank interest (money the bank paid in)
                      </label>
                    </fieldset>
                    <div className='grid gap-3 sm:grid-cols-2'>
                      <div className='flex flex-col gap-1.5'>
                        <Label htmlFor='bp-amount'>Amount (₦)</Label>
                        <Input id='bp-amount' inputMode='decimal' value={amount} onChange={(e) => setAmount(e.target.value)} />
                      </div>
                      <div className='flex flex-col gap-1.5'>
                        <Label htmlFor='bp-date'>Date on the statement</Label>
                        <Input id='bp-date' type='date' max={today} value={valueDate} onChange={(e) => setValueDate(e.target.value)} />
                      </div>
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='bp-narration'>Statement narration</Label>
                      <Input id='bp-narration' value={narration} onChange={(e) => setNarration(e.target.value)} placeholder='e.g. SMS ALERT CHARGES NOV' />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='bp-ref'>Bank reference (if shown)</Label>
                      <Input id='bp-ref' value={bankReference} onChange={(e) => setBankReference(e.target.value)} />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='bp-ev'>Statement extract (image or PDF)</Label>
                      <Input id='bp-ev' type='file' accept='image/*,application/pdf' onChange={(e) => setEvidence(e.target.files?.[0] ?? null)} />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='bp-reason'>Reason (kept in the audit log)</Label>
                      <Textarea id='bp-reason' rows={2} value={text} onChange={(e) => setText(e.target.value)} />
                    </div>
                  </div>
                ) : (
                  <div className='flex flex-col gap-3'>
                    <p className='text-sm'>{dialog.row.statementNarration}</p>
                    {dialog.kind === 'approve' && (
                      <p className='text-sm text-muted-foreground'>
                        {dialog.row.kind === 'BANK_CHARGE'
                          ? 'Posts a bank-charges expense and takes the amount out of ledger cash'
                          : 'Adds the amount to ledger cash as bank interest income'}
                        {`, dated ${dialog.row.valueDate}. You will be asked to confirm it is you.`}
                      </p>
                    )}
                    {dialog.kind === 'reverse' && (
                      <p className='text-sm text-muted-foreground'>
                        A reversing entry dated today cancels the posting. You will be asked to confirm it is you.
                      </p>
                    )}
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='bp-text'>
                        {dialog.kind === 'approve' ? 'Note (optional)' : dialog.kind === 'cancel' ? 'Reason (optional)' : 'Reason'}
                      </Label>
                      <Textarea id='bp-text' rows={2} value={text} onChange={(e) => setText(e.target.value)} />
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
                  disabled={!canSubmit}
                  variant={dialog.kind === 'reject' || dialog.kind === 'reverse' ? 'destructive' : 'default'}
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
