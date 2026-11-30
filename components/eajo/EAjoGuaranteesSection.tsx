'use client'

import React, { useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/formatter'
import { decideGuarantorRequestAction } from '@/models/loans/actions'
import type { getMyEAjoGuaranteeRequests } from '@/models/eajo/query'

type EAjoGuaranteeRow = Awaited<ReturnType<typeof getMyEAjoGuaranteeRequests>>['data'][number]

const STATE_LABELS: Record<string, string> = {
  PENDING: 'New request',
  CONSENTED: 'You accepted',
  DECLINED: 'You declined',
  WITHDRAWN_BEFORE_ACTIVATION: 'Withdrawn',
  AWAITING_RECONSENT: 'Waiting for your decision',
  REPLACED: 'Replaced by another guarantor',
  RELEASED: 'Released — their contributions are complete',
}

const naira = (n: number) => formatCurrency(n)

/**
 * E-ajo guarantee requests addressed to the member (§2.8): accept or decline a request and see
 * the e-ajo places they guarantee. Shown on the Guarantees page next to the loan guarantees;
 * uses the same decision action as the e-ajo dashboard.
 */
export const EAjoGuaranteesSection = ({
  rows,
  canAct,
  eajoHref,
}: {
  rows: EAjoGuaranteeRow[]
  canAct: boolean
  eajoHref: string
}) => {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()

  const open = rows.filter((r) => r.state === 'PENDING')
  const active = rows.filter((r) => r.state === 'CONSENTED')
  const past = rows.filter((r) => !open.includes(r) && !active.includes(r))

  const decide = (reservationId: string, decision: 'ACCEPT' | 'DECLINE') =>
    startTransition(async () => {
      const res = await decideGuarantorRequestAction({ reservationId, decision })
      if (res.success) {
        toast.success(decision === 'ACCEPT' ? 'You accepted the e-ajo guarantee.' : 'You declined the e-ajo guarantee.')
        router.refresh()
      } else {
        toast.error(res.error ?? 'Your decision could not be saved.')
      }
    })

  const slotText = (r: EAjoGuaranteeRow) =>
    r.slotNumber ? ` (slot ${r.slotNumber}${r.totalSlots ? ` of ${r.totalSlots}` : ''})` : ''

  return (
    <>
      <section className='flex flex-col gap-3'>
        <h2 className='text-sm font-bold text-primary uppercase tracking-wide'>E-ajo requests waiting for your decision</h2>
        {open.length === 0 && <p className='text-xs text-muted-foreground'>No e-ajo guarantee requests are waiting for you.</p>}
        {open.map((r) => (
          <article key={r.id} className='bg-surface-container border border-amber-300/60 rounded-lg p-5 flex flex-col gap-3'>
            <div className='flex flex-col gap-1'>
              <span className='text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400'>
                {STATE_LABELS[r.state]}
              </span>
              <h3 className='font-semibold text-sm'>
                {r.applicantName} asks you to guarantee their e-ajo place in “{r.groupTitle}”{slotText(r)}.
              </h3>
              <p className='text-xs text-muted-foreground'>
                Monthly contribution {naira(r.contributionAmount)}.{' '}
                {r.amount > 0
                  ? `If you accept, ${naira(r.amount)} of your savings is reserved until their contributions are complete. It reduces as they pay after their payout.`
                  : 'This slot needs no advance, so none of your savings is reserved, but your consent is still required.'}
              </p>
            </div>
            {canAct ? (
              <div className='flex gap-2'>
                <Button size='sm' disabled={isPending} onClick={() => decide(r.id, 'ACCEPT')}>Accept</Button>
                <Button size='sm' variant='outline' disabled={isPending} onClick={() => decide(r.id, 'DECLINE')}>Decline</Button>
              </div>
            ) : null}
          </article>
        ))}
      </section>

      <section className='flex flex-col gap-3'>
        <h2 className='text-sm font-bold text-primary uppercase tracking-wide'>E-ajo places you guarantee</h2>
        {active.length === 0 && <p className='text-xs text-muted-foreground'>You are not guaranteeing any e-ajo places.</p>}
        {active.map((r) => (
          <article key={r.id} className='bg-surface-container rounded-lg p-5 flex flex-col gap-1 text-xs'>
            <h3 className='font-semibold text-sm'>
              {r.applicantName} · “{r.groupTitle}”{slotText(r)}
            </h3>
            <p className='text-muted-foreground'>
              {r.amount > 0
                ? `${naira(r.amount)} of your savings is reserved for this guarantee.`
                : 'No savings are reserved for this slot.'}
              {r.participantStatus ? ` Their e-ajo status: ${r.participantStatus.toLowerCase().replace(/_/g, ' ')}.` : ''}
            </p>
          </article>
        ))}
      </section>

      {past.length > 0 && (
        <section className='flex flex-col gap-3'>
          <h2 className='text-sm font-bold text-primary uppercase tracking-wide'>Earlier e-ajo requests</h2>
          {past.map((r) => (
            <div key={r.id} className='bg-surface-container rounded-lg p-4 flex flex-wrap items-center justify-between gap-2 text-xs'>
              <span>
                {r.applicantName} · “{r.groupTitle}”{slotText(r)}
              </span>
              <span className='text-muted-foreground'>{STATE_LABELS[r.state] ?? r.state}</span>
            </div>
          ))}
        </section>
      )}

      <p className='text-xs text-muted-foreground'>
        Your own e-ajo groups are on your <Link href={eajoHref} className='underline'>e-ajo page</Link>.
      </p>
    </>
  )
}
