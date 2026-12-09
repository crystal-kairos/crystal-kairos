'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { AlertTriangle, ArrowLeft, CheckCircle2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { Textarea } from '@/components/ui/textarea'
import { formatCurrency } from '@/lib/formatter'
import { cn } from '@/lib/utils'
import {
  closeBankReconciliationAction,
  setReconciliationItemMatchedAction,
  updateBankReconciliationAction,
} from '@/models/reconciliation/actions'
import { RECONCILIATION_STATUS_LABEL, RECONCILIATION_STATUS_STYLE } from './ReconciliationOverviewClient'
import { BANK_POSTING_STATUS_LABEL, BANK_POSTING_STATUS_STYLE } from './BankPostingsClient'

export interface ReconciliationEntry {
  journalEntryId: string
  effectiveDate: string
  category: string
  description: string
  amount: string
  reference: string | null
  memberName: string | null
  membershipNumber: string | null
  postedBy: string | null
  matched: boolean
  matchedBy: string | null
}

export interface ReconciliationDetail {
  id: string
  periodStart: string
  asOfDate: string
  status: 'OPEN' | 'RECONCILED' | 'DISCREPANCY'
  statementBalance: string
  savedLedgerBalance: string
  liveLedgerBalance: string
  difference: string
  ledgerChangedSinceSaved: boolean
  notes: string | null
  differenceExplanation: string | null
  createdBy: string
  closedBy: string | null
  closedAt: string | null
  entries: ReconciliationEntry[]
  totals: { moneyIn: string; moneyOut: string; entryCount: number; unmatchedCount: number; unmatchedIn: string; unmatchedOut: string }
  depositsInPeriod: { id: string; depositNumber: string; amount: string; valueDate: string; bankReference: string; status: string }[]
  suspense: { unmatchedCount: number; unmatchedAmount: string }
  bankPostingsInPeriod: {
    id: string
    postingNumber: string
    kind: 'BANK_CHARGE' | 'BANK_INTEREST'
    amount: string
    valueDate: string
    statementNarration: string
    status: string
  }[]
}

/** One statement reconciliation (P3-10): tick entries, adjust the balance, close. */
export function ReconciliationDetailClient({ rec }: { rec: ReconciliationDetail }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [statementBalance, setStatementBalance] = useState(rec.statementBalance)
  const [notes, setNotes] = useState(rec.notes ?? '')
  const [explanation, setExplanation] = useState(rec.differenceExplanation ?? '')
  const [showUnmatchedOnly, setShowUnmatchedOnly] = useState(false)
  const editable = rec.status !== 'RECONCILED'
  const difference = Number(rec.difference)
  const needsExplanation = difference !== 0 || rec.totals.unmatchedCount > 0

  const run = (fn: () => Promise<{ success: boolean; error?: string }>, ok?: string) =>
    startTransition(async () => {
      const res = await fn()
      if (!res.success) return void toast.error(res.error ?? 'Something went wrong.')
      if (ok) toast.success(ok)
      router.refresh()
    })

  const rows = showUnmatchedOnly ? rec.entries.filter((e) => !e.matched) : rec.entries

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <Link href='/admin/reconciliation' className='text-xs text-muted-foreground hover:underline inline-flex items-center gap-1'>
          <ArrowLeft className='w-3 h-3' /> Reconciliation
        </Link>
        <h1 className='text-xl font-black text-primary flex flex-wrap items-center gap-2'>
          Statement of {rec.asOfDate}
          <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-semibold', RECONCILIATION_STATUS_STYLE[rec.status])}>
            {RECONCILIATION_STATUS_LABEL[rec.status]}
          </span>
        </h1>
        <p className='text-sm text-muted-foreground'>
          Cash movements from {rec.periodStart} to {rec.asOfDate}. Started by {rec.createdBy}
          {rec.closedBy && ` · closed by ${rec.closedBy}`}.
        </p>
      </div>

      {rec.ledgerChangedSinceSaved && (
        <div role='status' className='flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300'>
          <AlertTriangle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>
            Entries dated on or before {rec.asOfDate} were posted after this was saved: the ledger was{' '}
            {formatCurrency(Number(rec.savedLedgerBalance))} and is now {formatCurrency(Number(rec.liveLedgerBalance))}.
          </span>
        </div>
      )}

      <div className='grid gap-3 sm:grid-cols-3'>
        <Card className='shadow-none'>
          <CardContent className='p-4'>
            <p className='text-[11px] uppercase tracking-wider text-muted-foreground'>Ledger cash at {rec.asOfDate}</p>
            <p className='font-mono text-lg font-semibold'>{formatCurrency(Number(rec.liveLedgerBalance))}</p>
            <p className='text-xs text-muted-foreground'>
              In {formatCurrency(Number(rec.totals.moneyIn))} · out {formatCurrency(Number(rec.totals.moneyOut))} in the period
            </p>
          </CardContent>
        </Card>
        <Card className='shadow-none'>
          <CardContent className='p-4 flex flex-col gap-1.5'>
            <Label htmlFor='rd-bal' className='text-[11px] uppercase tracking-wider text-muted-foreground'>
              Statement closing balance
            </Label>
            {editable ? (
              <div className='flex gap-2'>
                <Input id='rd-bal' inputMode='decimal' value={statementBalance} onChange={(e) => setStatementBalance(e.target.value)} />
                <Button
                  variant='outline'
                  disabled={isPending || statementBalance === rec.statementBalance}
                  onClick={() => run(() => updateBankReconciliationAction({ reconciliationId: rec.id, statementBalance }), 'Saved.')}
                >
                  Save
                </Button>
              </div>
            ) : (
              <p className='font-mono text-lg font-semibold'>{formatCurrency(Number(rec.statementBalance))}</p>
            )}
          </CardContent>
        </Card>
        <Card className={cn('shadow-none', difference !== 0 && 'border-rose-500/40')}>
          <CardContent className='p-4'>
            <p className='text-[11px] uppercase tracking-wider text-muted-foreground'>Difference (ledger − statement)</p>
            <p className={cn('font-mono text-lg font-semibold', difference !== 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600')}>
              {formatCurrency(difference)}
            </p>
            <p className='text-xs text-muted-foreground'>
              {rec.totals.unmatchedCount} of {rec.totals.entryCount} entries not ticked
              {rec.totals.unmatchedCount > 0 &&
                ` (in ${formatCurrency(Number(rec.totals.unmatchedIn))}, out ${formatCurrency(Number(rec.totals.unmatchedOut))})`}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card className='shadow-none overflow-hidden'>
        <CardContent className='p-0'>
          <div className='flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b'>
            <h2 className='font-semibold'>Cash movements in the ledger</h2>
            <label className='flex items-center gap-2 text-xs'>
              <Checkbox checked={showUnmatchedOnly} onCheckedChange={(v) => setShowUnmatchedOnly(v === true)} />
              Show only entries not yet ticked
            </label>
          </div>
          {rows.length === 0 ? (
            <p className='p-6 text-sm text-muted-foreground'>No cash movements.</p>
          ) : (
            <>
              <div className='md:hidden divide-y'>
                {rows.map((e) => (
                  <div key={e.journalEntryId} className={cn('p-3.5 flex items-start gap-3 text-xs', e.matched && 'bg-emerald-500/5')}>
                    <Checkbox
                      aria-label={`Found ${e.reference ?? e.description} on the statement`}
                      checked={e.matched}
                      disabled={!editable || isPending}
                      className='mt-0.5'
                      onCheckedChange={(v) =>
                        run(() =>
                          setReconciliationItemMatchedAction({
                            reconciliationId: rec.id,
                            journalEntryId: e.journalEntryId,
                            matched: v === true,
                          }),
                        )
                      }
                    />
                    <div className='flex-1 min-w-0 space-y-1'>
                      <div className='flex items-start justify-between gap-2'>
                        <p className='font-semibold text-sm text-foreground'>{e.category}</p>
                        <span className={cn('font-mono font-semibold text-sm shrink-0', Number(e.amount) < 0 && 'text-rose-600 dark:text-rose-400')}>
                          {formatCurrency(Number(e.amount))}
                        </span>
                      </div>
                      <p className='text-muted-foreground'>
                        {e.effectiveDate}
                        {e.reference ? ` · ${e.reference}` : ''}
                      </p>
                      {e.memberName && (
                        <p className='text-muted-foreground'>
                          {e.memberName}
                          {e.membershipNumber && ` · ${e.membershipNumber}`}
                        </p>
                      )}
                      {e.matchedBy && <p className='text-[11px] text-muted-foreground'>Ticked by {e.matchedBy}</p>}
                    </div>
                  </div>
                ))}
              </div>

              <div className='hidden md:block'>
                <ScrollableTable>
                  <table className='w-full text-sm'>
                    <thead className='text-left text-[11px] uppercase tracking-wider text-muted-foreground border-b'>
                      <tr>
                        <th className='px-4 py-2 w-10'>On statement</th>
                        <th className='px-4 py-2'>Date</th>
                        <th className='px-4 py-2'>What</th>
                        <th className='px-4 py-2'>Reference</th>
                        <th className='px-4 py-2 text-right'>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((e) => (
                        <tr key={e.journalEntryId} className={cn('border-b last:border-0 align-top', e.matched && 'bg-emerald-500/5')}>
                          <td className='px-4 py-3'>
                            <Checkbox
                              aria-label={`Found ${e.reference ?? e.description} on the statement`}
                              checked={e.matched}
                              disabled={!editable || isPending}
                              onCheckedChange={(v) =>
                                run(() =>
                                  setReconciliationItemMatchedAction({
                                    reconciliationId: rec.id,
                                    journalEntryId: e.journalEntryId,
                                    matched: v === true,
                                  }),
                                )
                              }
                            />
                          </td>
                          <td className='px-4 py-3 whitespace-nowrap'>{e.effectiveDate}</td>
                          <td className='px-4 py-3'>
                            <p className='font-semibold'>{e.category}</p>
                            {e.memberName && (
                              <p className='text-xs text-muted-foreground'>
                                {e.memberName}
                                {e.membershipNumber && ` · ${e.membershipNumber}`}
                              </p>
                            )}
                            {e.matchedBy && <p className='text-[11px] text-muted-foreground'>Ticked by {e.matchedBy}</p>}
                          </td>
                          <td className='px-4 py-3 font-mono text-xs'>{e.reference ?? '—'}</td>
                          <td className={cn('px-4 py-3 text-right font-mono', Number(e.amount) < 0 && 'text-rose-600 dark:text-rose-400')}>
                            {formatCurrency(Number(e.amount))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollableTable>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card className='shadow-none'>
        <CardContent className='p-4 flex flex-col gap-2'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <h2 className='font-semibold'>Unidentified deposits dated in this period</h2>
            {editable && (
              <Button asChild size='sm' variant='outline'>
                <Link href='/admin/reconciliation/unidentified'>
                  <Plus className='w-3.5 h-3.5 mr-1' /> Record a statement credit with no receipt
                </Link>
              </Button>
            )}
          </div>
          {rec.depositsInPeriod.length === 0 ? (
            <p className='text-sm text-muted-foreground'>None.</p>
          ) : (
            <ul className='text-sm divide-y'>
              {rec.depositsInPeriod.map((d) => (
                <li key={d.id} className='py-1.5 flex flex-wrap justify-between gap-2'>
                  <span>
                    <span className='font-mono text-xs'>{d.depositNumber}</span> · {d.valueDate} · ref {d.bankReference}
                  </span>
                  <span className='font-mono'>
                    {formatCurrency(Number(d.amount))} · {d.status.toLowerCase()}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className='text-xs text-muted-foreground'>
            Still in suspense up to {rec.asOfDate}: {rec.suspense.unmatchedCount} deposit(s),{' '}
            {formatCurrency(Number(rec.suspense.unmatchedAmount))}.
          </p>
        </CardContent>
      </Card>

      <Card className='shadow-none'>
        <CardContent className='p-4 flex flex-col gap-2'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <h2 className='font-semibold'>Bank charges and interest dated in this period</h2>
            {editable && (
              <Button asChild size='sm' variant='outline'>
                <Link href='/admin/reconciliation/bank-postings'>
                  <Plus className='w-3.5 h-3.5 mr-1' /> Record a charge or interest from the statement
                </Link>
              </Button>
            )}
          </div>
          {rec.bankPostingsInPeriod.length === 0 ? (
            <p className='text-sm text-muted-foreground'>None.</p>
          ) : (
            <ul className='text-sm divide-y'>
              {rec.bankPostingsInPeriod.map((b) => (
                <li key={b.id} className='py-1.5 flex flex-wrap items-center justify-between gap-2'>
                  <span>
                    <span className='font-mono text-xs'>{b.postingNumber}</span> · {b.valueDate} ·{' '}
                    {b.kind === 'BANK_CHARGE' ? 'Charge' : 'Interest'}: {b.statementNarration}
                  </span>
                  <span className='flex items-center gap-2'>
                    <span className='font-mono'>
                      {b.kind === 'BANK_CHARGE' ? '−' : '+'}
                      {formatCurrency(Number(b.amount))}
                    </span>
                    <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', BANK_POSTING_STATUS_STYLE[b.status])}>
                      {BANK_POSTING_STATUS_LABEL[b.status]}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {rec.bankPostingsInPeriod.some((b) => b.status === 'PENDING_APPROVAL') && (
            <p className='text-xs text-amber-700 dark:text-amber-300'>
              Items waiting for the owner are not in the ledger yet, so they are still part of the difference.
            </p>
          )}
        </CardContent>
      </Card>

      <Card className='shadow-none'>
        <CardContent className='p-4 flex flex-col gap-3'>
          <h2 className='font-semibold'>Notes and closing</h2>
          {editable ? (
            <>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor='rd-notes'>Notes</Label>
                <div className='flex gap-2'>
                  <Textarea id='rd-notes' rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
                  <Button
                    variant='outline'
                    disabled={isPending || notes === (rec.notes ?? '')}
                    onClick={() => run(() => updateBankReconciliationAction({ reconciliationId: rec.id, notes }), 'Notes saved.')}
                  >
                    Save
                  </Button>
                </div>
              </div>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor='rd-exp'>
                  Explanation of the difference and of entries not ticked {needsExplanation ? '(required)' : '(not needed)'}
                </Label>
                <Textarea id='rd-exp' rows={3} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
              </div>
              <div className='flex flex-wrap gap-2'>
                <Button
                  disabled={isPending || (needsExplanation && explanation.trim().length < 10)}
                  onClick={() =>
                    run(
                      () => closeBankReconciliationAction({ reconciliationId: rec.id, outcome: 'RECONCILED', explanation: explanation || null }),
                      'Marked as reconciled.',
                    )
                  }
                >
                  <CheckCircle2 className='w-4 h-4 mr-1' /> Mark reconciled
                </Button>
                {needsExplanation && (
                  <Button
                    variant='outline'
                    disabled={isPending || explanation.trim().length < 10}
                    onClick={() =>
                      run(
                        () => closeBankReconciliationAction({ reconciliationId: rec.id, outcome: 'DISCREPANCY', explanation }),
                        'Recorded as a discrepancy.',
                      )
                    }
                  >
                    Record discrepancy (still investigating)
                  </Button>
                )}
              </div>
              <p className='text-xs text-muted-foreground'>
                Once marked reconciled the record cannot be changed. A discrepancy can be updated and reconciled later.
              </p>
            </>
          ) : (
            <div className='text-sm'>
              {rec.notes && <p>Notes: {rec.notes}</p>}
              {rec.differenceExplanation && <p>Explanation: {rec.differenceExplanation}</p>}
              {!rec.notes && !rec.differenceExplanation && <p className='text-muted-foreground'>No notes.</p>}
            </div>
          )}
          {rec.status === 'DISCREPANCY' && rec.differenceExplanation && (
            <p className='text-xs text-muted-foreground'>Recorded discrepancy: {rec.differenceExplanation}</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
