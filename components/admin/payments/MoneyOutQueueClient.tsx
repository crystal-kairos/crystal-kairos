import Link from 'next/link'
import { ArrowRight, SendHorizontal } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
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
      <>
        <div className='md:hidden space-y-2.5'>
          {items.map((i) => (
            <Card key={i.key} className='p-3.5 space-y-2 text-xs'>
              <div className='flex items-start justify-between gap-2'>
                <div className='min-w-0'>
                  <p className='font-semibold text-sm text-primary truncate'>{i.member.name}</p>
                  <p className='text-muted-foreground'>
                    <span className='font-semibold text-foreground'>{i.kindLabel}</span>
                    {i.reference ? <span className='font-mono'> · {i.reference}</span> : null}
                  </p>
                </div>
                <span className='font-mono font-bold text-sm text-primary shrink-0'>
                  {formatCurrency(i.amount)}
                </span>
              </div>

              <div className='text-muted-foreground space-y-0.5'>
                {i.account ? (
                  <p>
                    {i.account.bankName} · <span className='font-mono text-foreground'>{i.account.accountNumber}</span>
                    <span className='block truncate'>{i.account.accountName}</span>
                  </p>
                ) : (
                  <p className='text-error'>No bank account on file</p>
                )}
              </div>

              <div className='flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-outline-variant/15'>
                <div>
                  <span className='font-medium text-foreground'>{STAGE_LABEL[i.stage]}</span>
                  {i.approvedByName ? (
                    <span className='block text-[11px] text-muted-foreground'>Approved by {i.approvedByName}</span>
                  ) : null}
                </div>
                {i.actionHref ? (
                  <Link href={i.actionHref} className='inline-flex items-center gap-1 underline font-semibold text-primary shrink-0'>
                    {i.canAct ? 'Open to act' : 'View'} <ArrowRight className='w-3.5 h-3.5' />
                  </Link>
                ) : null}
              </div>
            </Card>
          ))}
        </div>

        <div className='hidden md:block rounded-md border border-outline-variant/20 overflow-hidden'>
          <ScrollableTable>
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
          </ScrollableTable>
        </div>
      </>
    )}
  </div>
)
