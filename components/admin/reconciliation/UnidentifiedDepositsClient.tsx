'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Clock, Link2, Plus, Search, Undo2, UserCheck } from 'lucide-react'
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
import { formatCurrency } from '@/lib/formatter'
import { cn } from '@/lib/utils'
import { uploadReceiptAction } from '@/models/eajo/actions'
import {
  assignUnidentifiedDepositAction,
  matchUnidentifiedDepositAction,
  recordUnidentifiedDepositAction,
  refundUnidentifiedDepositAction,
} from '@/models/reconciliation/actions'
import {
  getDepositMatchSuggestions,
  searchMembersForAssignment,
  type AssignableMember,
  type DepositFilter,
  type UnidentifiedDepositRow,
} from '@/models/reconciliation/query'
import type { MatchSuggestion } from '@/lib/services/reconciliation.service'

interface Props {
  filter: DepositFilter
  page: number
  pageSize: number
  total: number
  rows: UnidentifiedDepositRow[]
  suspenseBalance: string
  ageing: { alertDays: number; count: number; totalAmount: string; oldestValueDate: string | null }
  today: string
}

const FILTERS: { id: DepositFilter; label: string }[] = [
  { id: 'UNMATCHED', label: 'In suspense' },
  { id: 'ASSIGNED', label: 'Assigned' },
  { id: 'MATCHED', label: 'Matched' },
  { id: 'REFUNDED', label: 'Refunded' },
  { id: 'ALL', label: 'All' },
]

const STATUS_STYLE: Record<string, string> = {
  UNMATCHED: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  ASSIGNED: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  MATCHED: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  REFUNDED: 'bg-slate-500/15 text-slate-700 dark:text-slate-300',
}
const STATUS_LABEL: Record<string, string> = {
  UNMATCHED: 'In suspense',
  ASSIGNED: 'Assigned',
  MATCHED: 'Matched to receipt',
  REFUNDED: 'Refunded',
}

type DialogState =
  | { kind: 'record' }
  | { kind: 'assign'; row: UnidentifiedDepositRow }
  | { kind: 'match'; row: UnidentifiedDepositRow }
  | { kind: 'refund'; row: UnidentifiedDepositRow }
  | null

/** Per-form request key so a double click or retry records the deposit once. */
const newKey = () => crypto.randomUUID()

async function uploadEvidence(file: File | null): Promise<string | null> {
  if (!file) {
    toast.error('Attach the evidence (statement extract or transfer slip).')
    return null
  }
  const fd = new FormData()
  fd.append('file', file)
  const up = await uploadReceiptAction(fd)
  if (!up.success || !up.fileId) {
    toast.error(up.error ?? 'Evidence upload failed.')
    return null
  }
  return up.fileId as string
}

/** Unidentified deposits (P3-10): record, assign to a member, match a pending receipt, refund. */
export function UnidentifiedDepositsClient({ filter, page, pageSize, total, rows, suspenseBalance, ageing, today }: Props) {
  const router = useRouter()
  const { withStepUp, stepUpDialog } = useStepUp()
  const [isPending, startTransition] = useTransition()
  const [dialog, setDialog] = useState<DialogState>(null)

  // shared form fields
  const [reason, setReason] = useState('')
  const [evidence, setEvidence] = useState<File | null>(null)
  // record
  const [amount, setAmount] = useState('')
  const [valueDate, setValueDate] = useState(today)
  const [bankReference, setBankReference] = useState('')
  const [senderName, setSenderName] = useState('')
  const [narration, setNarration] = useState('')
  const recordKey = useRef(newKey())
  // assign
  const [memberQuery, setMemberQuery] = useState('')
  const [members, setMembers] = useState<AssignableMember[]>([])
  const [memberId, setMemberId] = useState<string | null>(null)
  const [target, setTarget] = useState<string>('WALLET')
  // match
  const [suggestions, setSuggestions] = useState<MatchSuggestion[] | null>(null)
  const [submissionId, setSubmissionId] = useState<string | null>(null)
  // refund
  const [recipientName, setRecipientName] = useState('')
  const [bankName, setBankName] = useState('')
  const [accountNumber, setAccountNumber] = useState('')

  const open = (d: DialogState) => {
    setReason('')
    setEvidence(null)
    setAmount('')
    setValueDate(today)
    setBankReference('')
    setSenderName('')
    setNarration('')
    recordKey.current = newKey()
    setMemberQuery('')
    setMembers([])
    setMemberId(null)
    setTarget('WALLET')
    setSuggestions(null)
    setSubmissionId(null)
    setRecipientName(d && d.kind === 'refund' ? d.row.senderName ?? '' : '')
    setBankName('')
    setAccountNumber('')
    setDialog(d)
    if (d?.kind === 'match') {
      getDepositMatchSuggestions(d.row.id).then((res) => {
        if (res.success && res.data) setSuggestions(res.data)
        else {
          setSuggestions([])
          toast.error(res.error ?? 'Could not load matching receipts.')
        }
      })
    }
  }

  // member search for assignment (debounced)
  useEffect(() => {
    if (dialog?.kind !== 'assign') return
    const q = memberQuery.trim()
    if (q.length < 2) return
    const t = setTimeout(async () => {
      const res = await searchMembersForAssignment(q)
      if (res.success && res.data) setMembers(res.data)
    }, 300)
    return () => clearTimeout(t)
  }, [memberQuery, dialog?.kind])

  const done = (msg: string) => {
    toast.success(msg)
    setDialog(null)
    router.refresh()
  }

  const submit = () => {
    if (!dialog) return
    startTransition(async () => {
      if (dialog.kind === 'record') {
        const fileId = await uploadEvidence(evidence)
        if (!fileId) return
        const res = await recordUnidentifiedDepositAction({
          amount,
          valueDate,
          bankReference,
          senderName: senderName || null,
          narration: narration || null,
          evidenceFileId: fileId,
          reason,
          idempotencyKey: recordKey.current,
        })
        if (!res.success) return void toast.error(res.error ?? 'Could not record the deposit.')
        return done(`${res.data?.depositNumber} recorded in suspense.`)
      }
      const row = dialog.row
      if (dialog.kind === 'assign') {
        if (!memberId) return void toast.error('Choose the member.')
        const [targetType, targetId] = target.split(':') as ['WALLET' | 'LOAN' | 'EAJO' | 'SAVINGS', string | undefined]
        const res = await assignUnidentifiedDepositAction({ depositId: row.id, memberId, targetType, targetId: targetId ?? null, reason })
        if (!res.success) return void toast.error(res.error ?? 'Could not assign the deposit.')
        return done(`${row.depositNumber} assigned (${res.data?.paymentNumber}).`)
      }
      if (dialog.kind === 'match') {
        if (!submissionId) return void toast.error('Choose the receipt.')
        const res = await matchUnidentifiedDepositAction({ depositId: row.id, submissionId, reason })
        if (!res.success) return void toast.error(res.error ?? 'Could not match the deposit.')
        return done(`${row.depositNumber} matched; the receipt is confirmed (${res.data?.paymentNumber}).`)
      }
      const fileId = await uploadEvidence(evidence)
      if (!fileId) return
      const res = await withStepUp(() =>
        refundUnidentifiedDepositAction({
          depositId: row.id,
          recipientName,
          bankName,
          accountNumber,
          bankReference,
          valueDate,
          evidenceFileId: fileId,
          reason,
        }),
      )
      if (!res.success) return void toast.error(res.error ?? 'Could not record the refund.')
      return done(`${row.depositNumber} refunded.`)
    })
  }

  // results of an older, longer query are hidden once the box has fewer than 2 characters
  const visibleMembers = memberQuery.trim().length >= 2 ? members : []
  const selectedMember = members.find((m) => m.id === memberId) ?? null
  const reasonOk = reason.trim().length >= 5
  const canSubmit =
    !isPending &&
    reasonOk &&
    (dialog?.kind === 'record'
      ? Number(amount) > 0 && !!valueDate && bankReference.trim().length > 0 && !!evidence
      : dialog?.kind === 'assign'
        ? !!memberId
        : dialog?.kind === 'match'
          ? !!submissionId
          : dialog?.kind === 'refund'
            ? !!recipientName.trim() && !!bankName.trim() && /^\d{10}$/.test(accountNumber.trim()) && !!bankReference.trim() && !!evidence
            : false)

  const lastPage = Math.max(1, Math.ceil(total / pageSize))
  const href = (f: DepositFilter, p = 1) => `/admin/reconciliation/unidentified?filter=${f}&page=${p}`

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <Link href='/admin/reconciliation' className='text-xs text-muted-foreground hover:underline inline-flex items-center gap-1'>
            <ArrowLeft className='w-3 h-3' /> Reconciliation
          </Link>
          <h1 className='text-xl font-black text-primary'>Unidentified deposits</h1>
          <p className='text-sm text-muted-foreground max-w-3xl'>
            Money on the bank statement with no matching receipt. Recording it puts it in suspense. Then assign it to a
            member, match it to a member&apos;s pending receipt, or refund it to the sender. The member&apos;s payment is
            dated on the day the money arrived.
          </p>
        </div>
        <Button onClick={() => open({ kind: 'record' })} disabled={isPending}>
          <Plus className='w-4 h-4 mr-1' /> Record deposit
        </Button>
      </div>

      <div className='flex flex-wrap gap-3 text-sm'>
        <div className='rounded-lg border px-3 py-2'>
          <p className='text-[11px] uppercase tracking-wider text-muted-foreground'>Suspense balance (ledger)</p>
          <p className='font-mono font-semibold'>{formatCurrency(Number(suspenseBalance))}</p>
        </div>
        {ageing.count > 0 && (
          <div
            role='status'
            className='flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-300'
          >
            <Clock className='w-4 h-4 shrink-0 mt-0.5' />
            <span>
              {ageing.count} deposit{ageing.count === 1 ? ' has' : 's have'} been in suspense for more than {ageing.alertDays}{' '}
              days ({formatCurrency(Number(ageing.totalAmount))}, oldest {ageing.oldestValueDate}).
            </span>
          </div>
        )}
      </div>

      <HorizontalScrollStrip activeKey={filter} as='nav' aria-label='Filter unidentified deposits'>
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
            <Card key={r.id} className='shadow-none p-3.5 space-y-2 text-xs'>
              <div className='flex items-start justify-between gap-2'>
                <div className='min-w-0'>
                  <p className='font-mono font-semibold text-primary'>{r.depositNumber}</p>
                  <p className='text-muted-foreground'>
                    Arrived {r.valueDate}
                    {r.status === 'UNMATCHED' && ` · ${r.ageDays}d in suspense`}
                  </p>
                </div>
                <div className='text-right shrink-0'>
                  <p className='font-mono font-bold text-sm text-primary'>{formatCurrency(Number(r.amount))}</p>
                  <span className={cn('inline-block mt-0.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', STATUS_STYLE[r.status])}>
                    {STATUS_LABEL[r.status]}
                  </span>
                </div>
              </div>

              <div className='space-y-0.5 text-muted-foreground'>
                <p className='font-mono text-foreground break-all'>Ref: {r.bankReference}</p>
                {r.senderName && <p className='text-foreground'>{r.senderName}</p>}
                {r.narration && <p>{r.narration}</p>}
                <p>
                  Recorded by {r.recordedBy} ·{' '}
                  <a className='underline text-primary' href={`/api/files/${r.evidenceFileId}`} target='_blank' rel='noreferrer'>
                    evidence
                  </a>
                </p>
                {r.memberName && (
                  <p className='text-foreground'>
                    {r.memberName}
                    {r.membershipNumber && <span className='text-muted-foreground'> · {r.membershipNumber}</span>}
                  </p>
                )}
                {r.paymentNumber && (
                  <p>
                    {r.paymentNumber}
                    {r.submissionNumber && ` · receipt ${r.submissionNumber}`}
                  </p>
                )}
                {r.refund && (
                  <p>
                    Refunded to {r.refund.recipientName} · {r.refund.bankName} {r.refund.accountNumberMasked} · {r.refund.valueDate}
                  </p>
                )}
                {r.resolutionReason && <p>Reason: {r.resolutionReason}</p>}
              </div>

              {r.status === 'UNMATCHED' && (
                <div className='flex flex-wrap gap-2 pt-2 border-t border-outline-variant/15'>
                  <Button size='sm' disabled={isPending} onClick={() => open({ kind: 'match', row: r })}>
                    <Link2 className='w-3.5 h-3.5 mr-1' /> Match receipt
                  </Button>
                  <Button size='sm' variant='outline' disabled={isPending} onClick={() => open({ kind: 'assign', row: r })}>
                    <UserCheck className='w-3.5 h-3.5 mr-1' /> Assign
                  </Button>
                  <Button size='sm' variant='outline' disabled={isPending} onClick={() => open({ kind: 'refund', row: r })}>
                    <Undo2 className='w-3.5 h-3.5 mr-1' /> Refund
                  </Button>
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
                    <th className='px-4 py-2'>Deposit</th>
                    <th className='px-4 py-2 text-right'>Amount</th>
                    <th className='px-4 py-2'>From the statement</th>
                    <th className='px-4 py-2'>Status</th>
                    <th className='px-4 py-2 text-right'>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className='border-b last:border-0 align-top'>
                      <td className='px-4 py-3'>
                        <p className='font-mono text-xs'>{r.depositNumber}</p>
                        <p className='text-xs text-muted-foreground'>
                          Arrived {r.valueDate}
                          {r.status === 'UNMATCHED' && ` · ${r.ageDays}d in suspense`}
                        </p>
                        <p className='text-xs text-muted-foreground'>Recorded by {r.recordedBy}</p>
                      </td>
                      <td className='px-4 py-3 text-right font-mono'>{formatCurrency(Number(r.amount))}</td>
                      <td className='px-4 py-3'>
                        <p className='font-mono text-xs'>{r.bankReference}</p>
                        {r.senderName && <p className='text-xs'>{r.senderName}</p>}
                        {r.narration && <p className='text-xs text-muted-foreground'>{r.narration}</p>}
                        <a className='text-xs underline' href={`/api/files/${r.evidenceFileId}`} target='_blank' rel='noreferrer'>
                          evidence
                        </a>
                      </td>
                      <td className='px-4 py-3'>
                        <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', STATUS_STYLE[r.status])}>
                          {STATUS_LABEL[r.status]}
                        </span>
                        {r.memberName && (
                          <p className='text-xs mt-1'>
                            {r.memberName}
                            {r.membershipNumber && <span className='text-muted-foreground'> · {r.membershipNumber}</span>}
                          </p>
                        )}
                        {r.paymentNumber && (
                          <p className='text-xs text-muted-foreground'>
                            {r.paymentNumber}
                            {r.submissionNumber && ` · receipt ${r.submissionNumber}`}
                          </p>
                        )}
                        {r.refund && (
                          <p className='text-xs text-muted-foreground mt-1'>
                            To {r.refund.recipientName} · {r.refund.bankName} {r.refund.accountNumberMasked} · {r.refund.valueDate} · ref{' '}
                            {r.refund.bankReference}
                            {r.refund.evidenceFileId && (
                              <>
                                {' · '}
                                <a className='underline' href={`/api/files/${r.refund.evidenceFileId}`} target='_blank' rel='noreferrer'>
                                  evidence
                                </a>
                              </>
                            )}
                          </p>
                        )}
                        {r.resolutionReason && <p className='text-xs text-muted-foreground mt-1'>Reason: {r.resolutionReason}</p>}
                      </td>
                      <td className='px-4 py-3'>
                        {r.status === 'UNMATCHED' && (
                          <div className='flex flex-wrap justify-end gap-2'>
                            <Button size='sm' disabled={isPending} onClick={() => open({ kind: 'match', row: r })}>
                              <Link2 className='w-3.5 h-3.5 mr-1' /> Match receipt
                            </Button>
                            <Button size='sm' variant='outline' disabled={isPending} onClick={() => open({ kind: 'assign', row: r })}>
                              <UserCheck className='w-3.5 h-3.5 mr-1' /> Assign
                            </Button>
                            <Button size='sm' variant='outline' disabled={isPending} onClick={() => open({ kind: 'refund', row: r })}>
                              <Undo2 className='w-3.5 h-3.5 mr-1' /> Refund
                            </Button>
                          </div>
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
          {total} deposit(s) · page {page} of {lastPage}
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
        <DialogContent mobileSheet className='sm:max-w-lg'>
          {dialog && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {dialog.kind === 'record' && 'Record an unidentified deposit'}
                  {dialog.kind === 'assign' && 'Assign to a member'}
                  {dialog.kind === 'match' && 'Match to a pending receipt'}
                  {dialog.kind === 'refund' && 'Record a refund made offline'}
                </DialogTitle>
                <DialogDescription>
                  {dialog.kind === 'record'
                    ? 'A credit on the bank statement that nobody uploaded a receipt for. It is added to cash and held in suspense.'
                    : `${dialog.row.depositNumber} · ${formatCurrency(Number(dialog.row.amount))} · arrived ${dialog.row.valueDate} · ref ${dialog.row.bankReference}`}
                </DialogDescription>
              </DialogHeader>

              <DialogBody>
                {dialog.kind === 'record' && (
                  <div className='flex flex-col gap-3'>
                    <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
                      <div className='flex flex-col gap-1.5'>
                        <Label htmlFor='ud-amount'>Amount (₦)</Label>
                        <Input id='ud-amount' inputMode='decimal' value={amount} onChange={(e) => setAmount(e.target.value)} />
                      </div>
                      <div className='flex flex-col gap-1.5'>
                        <Label htmlFor='ud-date'>Date on statement</Label>
                        <Input id='ud-date' type='date' max={today} value={valueDate} onChange={(e) => setValueDate(e.target.value)} />
                      </div>
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='ud-ref'>Bank reference</Label>
                      <Input id='ud-ref' value={bankReference} onChange={(e) => setBankReference(e.target.value)} />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='ud-sender'>Sender name (if shown)</Label>
                      <Input id='ud-sender' value={senderName} onChange={(e) => setSenderName(e.target.value)} />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='ud-narr'>Narration (if shown)</Label>
                      <Input id='ud-narr' value={narration} onChange={(e) => setNarration(e.target.value)} />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='ud-ev'>Evidence (statement extract, image or PDF)</Label>
                      <Input id='ud-ev' type='file' accept='image/*,application/pdf' onChange={(e) => setEvidence(e.target.files?.[0] ?? null)} />
                    </div>
                  </div>
                )}

                {dialog.kind === 'assign' && (
                  <div className='flex flex-col gap-3'>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='ud-member'>Member (name, email or membership number)</Label>
                      <div className='relative'>
                        <Search className='w-4 h-4 absolute left-2.5 top-2.5 text-muted-foreground' />
                        <Input id='ud-member' className='pl-8' placeholder='Search member…' value={memberQuery} onChange={(e) => setMemberQuery(e.target.value)} />
                      </div>
                    </div>
                    {visibleMembers.length > 0 && (
                      <div className='flex flex-col gap-1 max-h-48 overflow-y-auto rounded-md border p-1'>
                        {visibleMembers.map((m) => (
                          <button
                            key={m.id}
                            type='button'
                            onClick={() => {
                              setMemberId(m.id)
                              setTarget('WALLET')
                            }}
                            className={cn(
                              'text-left rounded px-2 py-1.5 text-sm hover:bg-muted',
                              memberId === m.id && 'bg-primary/10 font-semibold',
                            )}
                          >
                            {m.name}
                            {m.membershipNumber && <span className='text-muted-foreground'> · {m.membershipNumber}</span>}
                          </button>
                        ))}
                      </div>
                    )}
                    {selectedMember && (
                      <div className='flex flex-col gap-1.5'>
                        <Label htmlFor='ud-target'>Pay into</Label>
                        <select
                          id='ud-target'
                          className='h-9 rounded-md border bg-background px-2 text-base md:text-sm'
                          value={target}
                          onChange={(e) => setTarget(e.target.value)}
                        >
                          <option value='WALLET'>Wallet (applied to due payments automatically)</option>
                          {selectedMember.targets.map((t) => (
                            <option key={t.id} value={`${t.type}:${t.id}`}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                        <p className='text-xs text-muted-foreground'>
                          The whole deposit is credited on {dialog.row.valueDate}. What the chosen item does not need goes to
                          the member&apos;s wallet.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {dialog.kind === 'match' && (
                  <div className='flex flex-col gap-2'>
                    {suggestions === null ? (
                      <p className='text-sm text-muted-foreground'>Looking for pending receipts…</p>
                    ) : suggestions.length === 0 ? (
                      <p className='text-sm text-muted-foreground'>
                        No pending receipt has the same reference, or the same amount within a few days. Assign the deposit
                        instead.
                      </p>
                    ) : (
                      suggestions.map((s) => (
                        <button
                          key={s.submissionId}
                          type='button'
                          onClick={() => setSubmissionId(s.submissionId)}
                          className={cn(
                            'text-left rounded-md border px-3 py-2 text-sm hover:bg-muted',
                            submissionId === s.submissionId && 'border-primary bg-primary/10',
                          )}
                        >
                          <p className='font-semibold'>
                            {s.memberName}
                            {s.membershipNumber && <span className='text-muted-foreground font-normal'> · {s.membershipNumber}</span>}
                          </p>
                          <p className='text-xs text-muted-foreground'>
                            {s.submissionNumber} · claims {formatCurrency(Number(s.claimedAmount))} paid {s.paidOn} · ref{' '}
                            {s.bankReference ?? '—'}
                          </p>
                          <p className='text-xs'>
                            {s.sameReference && <span className='mr-2 text-emerald-700 dark:text-emerald-400'>same reference</span>}
                            {s.sameAmount ? (
                              <span className='mr-2 text-emerald-700 dark:text-emerald-400'>same amount</span>
                            ) : (
                              <span className='mr-2 text-amber-700 dark:text-amber-400'>different amount</span>
                            )}
                            {s.dayGap > 0 && <span className='text-muted-foreground'>{s.dayGap} day(s) apart</span>}
                          </p>
                        </button>
                      ))
                    )}
                    <p className='text-xs text-muted-foreground'>
                      The receipt is confirmed for the deposit amount ({formatCurrency(Number(dialog.row.amount))}) on the date
                      the money arrived. No new cash is added.
                    </p>
                  </div>
                )}

                {dialog.kind === 'refund' && (
                  <div className='flex flex-col gap-3'>
                    <p className='text-sm text-muted-foreground'>
                      Transfer the money back offline first, then record it here. You will be asked to confirm it is you.
                    </p>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='rf-name'>Account name</Label>
                      <Input id='rf-name' value={recipientName} onChange={(e) => setRecipientName(e.target.value)} />
                    </div>
                    <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
                      <div className='flex flex-col gap-1.5'>
                        <Label htmlFor='rf-bank'>Bank</Label>
                        <Input id='rf-bank' value={bankName} onChange={(e) => setBankName(e.target.value)} />
                      </div>
                      <div className='flex flex-col gap-1.5'>
                        <Label htmlFor='rf-acct'>Account number</Label>
                        <Input id='rf-acct' inputMode='numeric' maxLength={10} value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} />
                      </div>
                    </div>
                    <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
                      <div className='flex flex-col gap-1.5'>
                        <Label htmlFor='rf-date'>Transfer date</Label>
                        <Input id='rf-date' type='date' min={dialog.row.valueDate} max={today} value={valueDate} onChange={(e) => setValueDate(e.target.value)} />
                      </div>
                      <div className='flex flex-col gap-1.5'>
                        <Label htmlFor='rf-ref'>Transfer reference</Label>
                        <Input id='rf-ref' value={bankReference} onChange={(e) => setBankReference(e.target.value)} />
                      </div>
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='rf-ev'>Transfer evidence (image or PDF)</Label>
                      <Input id='rf-ev' type='file' accept='image/*,application/pdf' onChange={(e) => setEvidence(e.target.files?.[0] ?? null)} />
                    </div>
                  </div>
                )}

                <div className='flex flex-col gap-1.5'>
                  <Label htmlFor='ud-reason'>Reason (kept in the audit log)</Label>
                  <Textarea id='ud-reason' rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
                </div>
              </DialogBody>

              <DialogFooter>
                <Button variant='outline' onClick={() => setDialog(null)} disabled={isPending}>
                  Close
                </Button>
                <Button onClick={submit} disabled={!canSubmit} variant={dialog.kind === 'refund' ? 'destructive' : 'default'}>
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
