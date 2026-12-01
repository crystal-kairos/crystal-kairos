import Link from 'next/link'
import { Landmark } from 'lucide-react'

export interface LoanPayoutAccount {
  bankName: string
  accountName: string
  accountNumberMasked: string
  isPrimary: boolean
}

/** Tells the member which of their bank accounts the loan will be paid into. */
export const LoanPayoutAccountNote = ({
  account,
  userId,
  amountText,
}: {
  account: LoanPayoutAccount | null
  userId: string
  /** e.g. "₦300,000" — omitted while the amount is not known yet. */
  amountText?: string
}) => (
  <div className='flex items-start gap-2 rounded-md bg-surface-container p-3 text-xs'>
    <Landmark className='w-4 h-4 shrink-0 mt-0.5 text-primary' />
    {account ? (
      <p>
        {amountText ? `Once approved and accepted, ${amountText}` : 'Once approved and accepted, the loan'} will be paid
        into your {account.isPrimary ? 'primary' : ''} account{' '}
        <span className='font-semibold'>
          {account.bankName} · {account.accountNumberMasked} · {account.accountName}
        </span>
        . To use another account, make it your primary account on the{' '}
        <Link href={`/dashboard/${userId}/banks`} className='underline'>
          bank accounts page
        </Link>{' '}
        before the loan is paid.
      </p>
    ) : (
      <p className='text-error'>
        You have no bank account on file, so the loan cannot be paid out.{' '}
        <Link href={`/dashboard/${userId}/banks`} className='underline'>
          Add a bank account
        </Link>
        .
      </p>
    )}
  </div>
)
