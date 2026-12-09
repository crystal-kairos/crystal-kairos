import React from 'react'
import { Landmark, Trash2, ShieldCheck, Clock, AlertTriangle, ShieldAlert } from 'lucide-react'
import { Card, CardContent } from '../ui/card'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'

interface BankAccountCardProps {
  bankName: string
  accountNumber: string
  accountName: string
  isPrimary?: boolean
  isVerified?: boolean
  isPendingPrimary?: boolean
  isPendingDetails?: boolean
  /** UF-09: false when the account fails the society's live bankNamePolicy. */
  policyCompliant?: boolean
  /** UF-09: true when staff explicitly recorded a name-policy override on this account. */
  nameCheckOverridden?: boolean
  policyReason?: string
  onMakePrimary?: () => void
  onDelete?: () => void
  /** Optional action bar rendered inside the same flat card (avoids double card nesting on phones). */
  footer?: React.ReactNode
}

export const BankAccountCard = ({
  bankName,
  accountNumber,
  accountName,
  isPrimary = false,
  isVerified = true,
  isPendingPrimary = false,
  isPendingDetails = false,
  policyCompliant = true,
  nameCheckOverridden = false,
  policyReason,
  onMakePrimary,
  onDelete,
  footer,
}: BankAccountCardProps) => {
  return (
    <Card
      className={`overflow-hidden rounded-lg shadow-none transition-colors duration-200 ${
        !policyCompliant
          ? 'border border-error/40 bg-error-container/10'
          : 'border border-outline-variant/25 bg-surface-container-lowest'
      }`}
    >
      <CardContent className='p-4 sm:p-5 flex flex-col gap-3'>
        <div className='flex items-start gap-3'>
          <div className='w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary shrink-0'>
            <Landmark className='w-4 h-4 sm:w-5 sm:h-5' />
          </div>

          <div className='flex-1 flex flex-col gap-1 min-w-0'>
            <div className='flex items-center gap-1.5 flex-wrap'>
              <h4 className='font-semibold text-sm text-primary break-words'>{bankName}</h4>
              {isPrimary && (
                <Badge className='bg-success-container text-on-success border-0 px-2 py-0 h-5 text-[10px] font-semibold rounded-full select-none'>
                  Primary
                </Badge>
              )}
              {isVerified && (
                <Badge
                  variant='outline'
                  className='text-[10px] text-success border-success/30 px-1.5 py-0 h-4.5 flex items-center gap-0.5 rounded-full'
                >
                  <ShieldCheck className='w-3 h-3' /> Verified
                </Badge>
              )}
              {!policyCompliant && (
                <Badge
                  variant='outline'
                  className='text-[10px] text-error border-error/40 bg-error-container/20 px-1.5 py-0 h-4.5 flex items-center gap-0.5 rounded-full'
                >
                  <AlertTriangle className='w-3 h-3' /> Name mismatch
                </Badge>
              )}
              {nameCheckOverridden && (
                <Badge
                  variant='outline'
                  className='text-[10px] text-primary border-primary/30 px-1.5 py-0 h-4.5 flex items-center gap-0.5 rounded-full'
                >
                  <ShieldAlert className='w-3 h-3' /> Staff override
                </Badge>
              )}
              {isPendingPrimary && (
                <Badge
                  variant='outline'
                  className='text-[10px] text-warning border-warning/40 px-1.5 py-0 h-4.5 flex items-center gap-1 rounded-full'
                >
                  <Clock className='w-3 h-3' /> Primary Switch Pending
                </Badge>
              )}
              {isPendingDetails && (
                <Badge
                  variant='outline'
                  className='text-[10px] text-warning border-warning/40 px-1.5 py-0 h-4.5 flex items-center gap-1 rounded-full'
                >
                  <Clock className='w-3 h-3' /> Details Change Pending
                </Badge>
              )}
            </div>

            <p className='font-mono text-base font-medium tracking-wider text-on-surface-variant'>
              {accountNumber}
            </p>

            <p className='text-xs text-muted-foreground break-words uppercase tracking-wide'>
              {accountName}
            </p>

            {!policyCompliant && (
              <p className='text-xs text-error mt-1 leading-relaxed'>
                {policyReason ||
                  'This account name does not match your registered name under the society’s bank name policy.'}
              </p>
            )}
          </div>

          {(onMakePrimary || onDelete) && (
            <div className='flex flex-col gap-2 shrink-0'>
              {!isPrimary && !isPendingPrimary && onMakePrimary && (
                <Button
                  type='button'
                  variant='ghost'
                  size='sm'
                  onClick={onMakePrimary}
                  disabled={!policyCompliant}
                  className='text-xs text-secondary hover:text-secondary hover:bg-secondary/10 cursor-pointer h-8 px-2'
                >
                  Make primary
                </Button>
              )}
              {isPendingPrimary && (
                <span className='text-[11px] text-muted-foreground italic px-2 py-1'>
                  In Review
                </span>
              )}
              {onDelete && (
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  onClick={onDelete}
                  disabled={isPrimary || isPendingPrimary}
                  className='text-muted-foreground hover:text-error hover:bg-error/10 cursor-pointer w-8 h-8 rounded-full disabled:opacity-30 disabled:pointer-events-none'
                >
                  <Trash2 className='w-4 h-4' />
                </Button>
              )}
            </div>
          )}
        </div>

        {footer && (
          <div className='flex gap-2 justify-end flex-wrap border-t border-outline-variant/25 pt-3'>
            {footer}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
export default BankAccountCard
