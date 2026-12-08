'use client'

import { ChevronRight, Percent } from 'lucide-react'
import type { SavingsRateSummary } from '@/lib/domain/rate-policy'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

/**
 * UF-08: short terms/rates summary for a savings product card, built on the server with
 * `summariseSavingsTermRates` (lib/domain/rate-policy.ts). The full table opens in a popover
 * for staff ("View rates") or in a sheet for members ("See all rates").
 */

const RATE_NOTE = {
  staff: 'Rates are simple interest for the whole term. A plan keeps the rate it was subscribed at.',
  member: 'Rates are simple interest for the whole term. Your rate is fixed when you subscribe.',
}

function formatRate(value: number) {
  return `${value.toFixed(2).replace(/\.?0+$/, '')}%`
}

function RatesTable({ terms }: { terms: SavingsRateSummary['terms'] }) {
  return (
    <table className='w-full text-sm'>
      <thead>
        <tr className='text-left text-[11px] uppercase tracking-wider text-muted-foreground'>
          <th scope='col' className='py-1.5 font-semibold'>
            Term
          </th>
          <th scope='col' className='py-1.5 font-semibold text-right'>
            Rate for the term
          </th>
        </tr>
      </thead>
      <tbody>
        {terms.map((t) => (
          <tr key={t.durationMonths} className='border-t border-outline-variant/20'>
            <td className='py-1.5 text-primary'>
              {t.durationMonths} {t.durationMonths === 1 ? 'month' : 'months'}
            </td>
            <td className='py-1.5 text-right font-mono font-semibold text-success-green'>
              {formatRate(t.ratePercent)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

interface RateSummaryProps {
  summary: SavingsRateSummary
  /** Product title, used to label the full table. */
  productTitle: string
  /** `staff`: "View rates" popover. `member`: "See all rates" sheet. */
  audience: 'staff' | 'member'
}

export function RateSummary({ summary, productTitle, audience }: RateSummaryProps) {
  const hasTerms = summary.terms.length > 0

  return (
    <div className='flex flex-col gap-2 text-xs'>
      <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1'>
        <dt className='text-muted-foreground font-medium'>Terms</dt>
        <dd className='font-semibold text-primary text-right'>
          {hasTerms ? summary.termsLabel : 'None available'}
        </dd>
        {hasTerms ? (
          <>
            <dt className='text-muted-foreground font-medium'>Interest</dt>
            <dd className='font-bold text-success-green text-right'>{summary.ratesLabel}</dd>
          </>
        ) : null}
      </dl>

      {hasTerms && audience === 'staff' ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              className='h-8 self-start px-2 -ml-2 text-xs font-semibold text-primary'
              aria-label={`View rates for ${productTitle}`}
            >
              <Percent className='w-3.5 h-3.5' /> View rates
              <ChevronRight className='w-3.5 h-3.5' />
            </Button>
          </PopoverTrigger>
          <PopoverContent align='start' className='w-64 rounded-xl gap-2 p-3'>
            <p className='text-xs font-bold text-primary'>{productTitle}</p>
            <RatesTable terms={summary.terms} />
            <p className='text-[10px] leading-normal text-muted-foreground'>{RATE_NOTE.staff}</p>
          </PopoverContent>
        </Popover>
      ) : null}

      {hasTerms && audience === 'member' ? (
        <Dialog>
          <DialogTrigger asChild>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              className='h-8 self-start px-2 -ml-2 text-xs font-semibold text-primary'
              aria-label={`See all rates for ${productTitle}`}
            >
              <Percent className='w-3.5 h-3.5' /> See all rates
              <ChevronRight className='w-3.5 h-3.5' />
            </Button>
          </DialogTrigger>
          {/* Bottom sheet on phones, centred dialog from `sm` up. */}
          <DialogContent className='top-auto bottom-0 left-0 translate-x-0 translate-y-0 max-w-full rounded-b-none rounded-t-3xl gap-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] max-h-[85dvh] overflow-y-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:max-w-sm sm:rounded-4xl sm:pb-6'>
            <DialogHeader>
              <DialogTitle className='text-primary pr-8'>{productTitle}: rates</DialogTitle>
              <DialogDescription className='text-xs'>{RATE_NOTE.member}</DialogDescription>
            </DialogHeader>
            <RatesTable terms={summary.terms} />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}

export default RateSummary
