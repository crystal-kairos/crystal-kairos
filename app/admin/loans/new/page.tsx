import Link from 'next/link'
import { Info } from 'lucide-react'

/**
 * P3-07: staff do not create loans directly (any status, fallback rates). A loan always starts as
 * the member's own application; staff review it on the Loans page. See OQ-19.
 */
export default function NewLoanPage() {
  return (
    <div className='max-w-xl mx-auto py-10 flex flex-col gap-4'>
      <h1 className='text-2xl font-bold text-primary'>Loans start with the member</h1>
      <div className='flex items-start gap-3 rounded-md bg-surface-container p-4 text-sm'>
        <Info className='w-5 h-5 shrink-0 text-primary mt-0.5' />
        <p>
          Staff cannot create loans directly. The member applies from their own Loans page (with the
          real rates, a guarantor and their consent), and you review and approve the application from{' '}
          <Link href='/admin/loans' className='underline font-semibold'>
            Loan Management
          </Link>
          .
        </p>
      </div>
    </div>
  )
}
