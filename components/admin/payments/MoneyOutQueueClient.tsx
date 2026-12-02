import Link from 'next/link'
import { ArrowRight, SendHorizontal } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { formatCurrency } from '@/lib/formatter'
import type { MoneyOutItem } from '@/lib/services/money-out-queue.service'

const STAGE_LABEL: Record<MoneyOutItem['stage'], string> = {
  READY_TO_PAY: 'Accepted — ready to pay',
  REQUESTED: 'Waiting for approval',
  APPROVED: 'Approved — waiting for payment',
}

/**
 * P3-07 — money going out. Each kind is a separate operation with its own permission and its
 * own page; this overview shows what is waiting and where to act. Two different staff approve
 * and pay (A-19); only the owner may do both, and only when no second eligible staff exists.
 */
export const MoneyOutQueueClient = ({
  items,
  totals,
}: {
  items: MoneyOutItem[]
  totals: Partial<Record<MoneyOutItem['kind'], { count: number; amount: number }>>
}) => (
  <div className='flex flex-col gap-5 w-full max-w-6xl mx-auto py-2'>
    <header>
      <h1 className='text-2xl font-bold text-primary flex items-center gap-2'>
        <SendHorizontal className='w-6 h-6' /> Payouts
      </h1>
      <p className='text-sm text-muted-foreground mt-1'>
        Money waiting to go out to members, oldest first. Approving and paying are done on each item&apos;s own page;
        the person who approves cannot also pay when another authorised staff member exists.
      </p>
    </header>

    {Object.keys(totals).length > 0 ? (
      <div className='grid grid-cols-2 md:grid-cols-4 gap-3'>
        {Object.entries(totals).map(([kind, t]) => (
          <Card key={kind} className='p-3'>
            <span className='text-[11px] uppercase tracking-wide text-muted-foreground font-semibold'>
              {items.find((i) => i.kind === kind)?.kindLabel ?? kind}
            </span>
            <span className='block text-lg font-bold text-primary font-mono'>{formatCurrency(t!.amount)}</span>
            <span className='text-xs text-muted-foreground'>{t!.count} waiting</span>
          </Card>
        ))}
      </div>
    ) : null}

    {items.length === 0 ? (
      <Card className='p-10 text-center text-sm text-muted-foreground border-dashed'>Nothing is waiting to be paid out.</Card>
    ) : (
      <div className='overflow-x-auto rounded-md border border-outline-variant/20'>
        <table className='w-full text-xs'>
          <thead className='bg-surface-container text-muted-foreground'>
            <tr>
              <th className='text-left p-2'>Kind</th>
              <th className='text-left p-2'>Member</th>
              <th className='text-right p-2'>Amount</th>
              <th className='text-left p-2'>Pay to</th>
              <th className='text-left p-2'>Stage</th>
              <th className='text-left p-2'>Approved by</th>
              <th className='p-2' />
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.key} className='border-t border-outline-variant/10 align-top'>
                <td className='p-2'>
                  <span className='font-semibold'>{i.kindLabel}</span>
                  {i.reference ? <span className='block font-mono text-muted-foreground'>{i.reference}</span> : null}
                </td>
                <td className='p-2'>
                  {i.member.name}
                  {i.member.membershipNumber ? (
                    <span className='block font-mono text-muted-foreground'>{i.member.membershipNumber}</span>
                  ) : null}
                </td>
                <td className='p-2 text-right font-mono font-semibold'>{formatCurrency(i.amount)}</td>
                <td className='p-2'>
                  {i.account ? (
                    <>
                      {i.account.bankName} · <span className='font-mono'>{i.account.accountNumber}</span>
                      <span className='block text-muted-foreground'>{i.account.accountName}</span>
                    </>
                  ) : (
                    <span className='text-error'>No bank account on file</span>
                  )}
                </td>
                <td className='p-2'>{STAGE_LABEL[i.stage]}</td>
                <td className='p-2'>{i.approvedByName ?? '—'}</td>
                <td className='p-2 text-right'>
                  {i.actionHref ? (
                    <Link href={i.actionHref} className='inline-flex items-center gap-1 underline font-semibold'>
                      {i.canAct ? 'Open to act' : 'View'} <ArrowRight className='w-3 h-3' />
                    </Link>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </div>
)
