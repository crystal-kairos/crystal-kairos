'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Clock, Download, FileSpreadsheet, Landmark, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { Textarea } from '@/components/ui/textarea'
import { formatCurrency } from '@/lib/formatter'
import { cn } from '@/lib/utils'
import { openBankReconciliationAction } from '@/models/reconciliation/actions'

export interface ReconciliationListRow {
  id: string
  periodStart: string
  asOfDate: string
  status: 'OPEN' | 'RECONCILED' | 'DISCREPANCY'
  statementBalance: string
  ledgerBalance: string
  difference: string
  tickedCount: number
  createdBy: string
  closedBy: string | null
  closedAt: string | null
}

interface Props {
  today: string
  ledgerCashToday: string
  unmatchedDeposits: { count: number; amount: string }
  ageing: { alertDays: number; count: number; totalAmount: string; oldestValueDate: string | null }
  suggestedPeriodStart: string | null
  reconciliations: ReconciliationListRow[]
}

export const RECONCILIATION_STATUS_STYLE: Record<string, string> = {
  OPEN: 'bg-sky-500/15 text-sky-800 dark:text-sky-300',
  RECONCILED: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  DISCREPANCY: 'bg-rose-500/15 text-rose-800 dark:text-rose-300',
}
export const RECONCILIATION_STATUS_LABEL: Record<string, string> = {
  OPEN: 'Open',
  RECONCILED: 'Reconciled',
  DISCREPANCY: 'Discrepancy',
}

/** Bank reconciliation overview (P3-10): start a statement reconciliation, list past ones, export. */
export function ReconciliationOverviewClient({
  today,
  ledgerCashToday,
  unmatchedDeposits,
  ageing,
  suggestedPeriodStart,
  reconciliations,
}: Props) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [asOfDate, setAsOfDate] = useState(today)
  const [periodStart, setPeriodStart] = useState(suggestedPeriodStart ?? `${today.slice(0, 8)}01`)
  const [statementBalance, setStatementBalance] = useState('')
  const [notes, setNotes] = useState('')
  const [exportFrom, setExportFrom] = useState(today)
  const [exportTo, setExportTo] = useState(today)

  const start = () =>
    startTransition(async () => {
      const res = await openBankReconciliationAction({ asOfDate, periodStart, statementBalance, notes: notes || null })
      if (!res.success || !res.data) return void toast.error(res.error ?? 'Could not start the reconciliation.')
      toast.success('Reconciliation started.')
      router.push(`/admin/reconciliation/${res.data.id}`)
    })

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <h1 className='text-xl font-black text-primary'>Bank reconciliation</h1>
        <p className='text-sm text-muted-foreground max-w-3xl'>
          Compare the cooperative&apos;s cash in the ledger with the bank statement. Enter the statement&apos;s closing
          balance for a date, tick each payment and payout you find on the statement, and explain any difference before
          closing it. Credits on the statement that nobody sent a receipt for are recorded as unidentified deposits.
          Charges or interest the bank posted are recorded under{' '}
          <Link href='/admin/reconciliation/bank-postings' className='underline'>
            bank charges and interest
          </Link>{' '}
          and reach the ledger once the owner approves them.
        </p>
      </div>

      <div className='grid gap-3 sm:grid-cols-3'>
        <Card className='shadow-none'>
          <CardContent className='p-4'>
            <p className='text-[11px] uppercase tracking-wider text-muted-foreground flex items-center gap-1'>
              <Landmark className='w-3 h-3' /> Ledger cash today
            </p>
            <p className='font-mono text-lg font-semibold'>{formatCurrency(Number(ledgerCashToday))}</p>
          </CardContent>
        </Card>
        <Card className='shadow-none'>
          <CardContent className='p-4'>
            <p className='text-[11px] uppercase tracking-wider text-muted-foreground'>Deposits in suspense</p>
            <p className='font-mono text-lg font-semibold'>
              {unmatchedDeposits.count} · {formatCurrency(Number(unmatchedDeposits.amount))}
            </p>
            <Link href='/admin/reconciliation/unidentified' className='text-xs underline'>
              Unidentified deposits
            </Link>
          </CardContent>
        </Card>
        <Card className={cn('shadow-none', ageing.count > 0 && 'border-amber-500/40')}>
          <CardContent className='p-4'>
            <p className='text-[11px] uppercase tracking-wider text-muted-foreground flex items-center gap-1'>
              <Clock className='w-3 h-3' /> In suspense over {ageing.alertDays} days
            </p>
            <p className={cn('font-mono text-lg font-semibold', ageing.count > 0 && 'text-amber-700 dark:text-amber-400')}>
              {ageing.count}
              {ageing.count > 0 && ` · oldest ${ageing.oldestValueDate}`}
            </p>
          </CardContent>
        </Card>
      </div>

      <div className='grid gap-4 lg:grid-cols-2'>
        <Card className='shadow-none'>
          <CardContent className='p-4 flex flex-col gap-3'>
            <h2 className='font-semibold flex items-center gap-1.5'>
              <Plus className='w-4 h-4' /> Start a reconciliation
            </h2>
            <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor='br-from'>Period start</Label>
                <Input id='br-from' type='date' max={asOfDate} value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
              </div>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor='br-asof'>Statement date</Label>
                <Input id='br-asof' type='date' max={today} value={asOfDate} onChange={(e) => setAsOfDate(e.target.value)} />
              </div>
            </div>
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor='br-bal'>Statement closing balance (₦)</Label>
              <Input id='br-bal' inputMode='decimal' value={statementBalance} onChange={(e) => setStatementBalance(e.target.value)} />
              <p className='text-xs text-muted-foreground'>
                Closing balance of the society&apos;s bank account on this date, as shown on the statement.
              </p>
            </div>
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor='br-notes'>Notes</Label>
              <Textarea id='br-notes' rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
            <div>
              <Button onClick={start} disabled={isPending || !asOfDate || !periodStart || statementBalance.trim() === ''}>
                {isPending ? 'Working…' : 'Start'}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className='shadow-none'>
          <CardContent className='p-4 flex flex-col gap-3'>
            <h2 className='font-semibold flex items-center gap-1.5'>
              <FileSpreadsheet className='w-4 h-4' /> Export cash movements
            </h2>
            <p className='text-sm text-muted-foreground'>
              One row per payment, payout and deposit: reference, member number, amount, value date, category, who posted it
              and the journal entry. No names or account numbers.
            </p>
            <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor='ex-from'>From</Label>
                <Input id='ex-from' type='date' max={today} value={exportFrom} onChange={(e) => setExportFrom(e.target.value)} />
              </div>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor='ex-to'>To</Label>
                <Input id='ex-to' type='date' max={today} value={exportTo} onChange={(e) => setExportTo(e.target.value)} />
              </div>
            </div>
            <div>
              <Button asChild variant='outline' disabled={!exportFrom || !exportTo || exportFrom > exportTo}>
                <a href={`/api/admin/reconciliation/export?from=${exportFrom}&to=${exportTo}`}>
                  <Download className='w-4 h-4 mr-1' /> Download CSV
                </a>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Mobile stacked cards */}
      <div className='md:hidden space-y-2.5'>
        {reconciliations.length === 0 ? (
          <Card className='shadow-none p-6 text-sm text-muted-foreground'>No reconciliations yet.</Card>
        ) : (
          reconciliations.map((r) => (
            <Card key={r.id} className='shadow-none p-3.5 space-y-2 text-xs'>
              <div className='flex items-start justify-between gap-2'>
                <div>
                  <Link className='font-semibold text-sm text-primary hover:underline' href={`/admin/reconciliation/${r.id}`}>
                    {r.asOfDate}
                  </Link>
                  <p className='text-muted-foreground'>from {r.periodStart}</p>
                </div>
                <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-semibold shrink-0', RECONCILIATION_STATUS_STYLE[r.status])}>
                  {RECONCILIATION_STATUS_LABEL[r.status]}
                </span>
              </div>
              <div className='grid grid-cols-3 gap-2 pt-2 border-t border-outline-variant/15'>
                <div>
                  <span className='text-[10px] uppercase text-muted-foreground block'>Statement</span>
                  <span className='font-mono font-semibold'>{formatCurrency(Number(r.statementBalance))}</span>
                </div>
                <div>
                  <span className='text-[10px] uppercase text-muted-foreground block'>Ledger</span>
                  <span className='font-mono font-semibold'>{formatCurrency(Number(r.ledgerBalance))}</span>
                </div>
                <div>
                  <span className='text-[10px] uppercase text-muted-foreground block'>Diff</span>
                  <span className={cn('font-mono font-semibold', Number(r.difference) !== 0 && 'text-rose-600 dark:text-rose-400')}>
                    {formatCurrency(Number(r.difference))}
                  </span>
                </div>
              </div>
              <p className='text-muted-foreground'>
                {r.closedBy ? `Closed by ${r.closedBy}` : `Started by ${r.createdBy}`}
              </p>
            </Card>
          ))
        )}
      </div>

      <Card className='hidden md:block shadow-none overflow-hidden'>
        <CardContent className='p-0'>
          {reconciliations.length === 0 ? (
            <p className='p-6 text-sm text-muted-foreground'>No reconciliations yet.</p>
          ) : (
            <ScrollableTable>
              <table className='w-full text-sm'>
                <thead className='text-left text-[11px] uppercase tracking-wider text-muted-foreground border-b'>
                  <tr>
                    <th className='px-4 py-2'>Statement date</th>
                    <th className='px-4 py-2 text-right'>Statement</th>
                    <th className='px-4 py-2 text-right'>Ledger</th>
                    <th className='px-4 py-2 text-right'>Difference</th>
                    <th className='px-4 py-2'>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {reconciliations.map((r) => (
                    <tr key={r.id} className='border-b last:border-0'>
                      <td className='px-4 py-3'>
                        <Link className='font-semibold hover:underline' href={`/admin/reconciliation/${r.id}`}>
                          {r.asOfDate}
                        </Link>
                        <p className='text-xs text-muted-foreground'>from {r.periodStart}</p>
                      </td>
                      <td className='px-4 py-3 text-right font-mono'>{formatCurrency(Number(r.statementBalance))}</td>
                      <td className='px-4 py-3 text-right font-mono'>{formatCurrency(Number(r.ledgerBalance))}</td>
                      <td className={cn('px-4 py-3 text-right font-mono', Number(r.difference) !== 0 && 'text-rose-600 dark:text-rose-400')}>
                        {formatCurrency(Number(r.difference))}
                      </td>
                      <td className='px-4 py-3'>
                        <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-semibold', RECONCILIATION_STATUS_STYLE[r.status])}>
                          {RECONCILIATION_STATUS_LABEL[r.status]}
                        </span>
                        <p className='text-xs text-muted-foreground mt-1'>
                          {r.closedBy ? `Closed by ${r.closedBy}` : `Started by ${r.createdBy}`}
                        </p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
