'use client'

import React, { useState } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  HelpCircle,
  Landmark,
  ShieldCheck,
} from 'lucide-react'
import { toast } from 'sonner'
import { DepositInstructionsModal } from './DepositInstructionsModal'
import { generateMemberPaymentReference } from '@/lib/domain/payment-reference'
import { MembershipNumber } from '@/components/members/MembershipNumber'

export interface SocietyAccountBannerProps {
  societyAccount: {
    bankName: string
    accountNumber: string
    accountName: string
  } | null
  /** Canonical new membership number; always used for payment narration. */
  membershipNumber?: string | null
  /** Optional legacy membership number from pre-app society records. */
  legacyMembershipNumber?: string | null
  /** Server-resolved `showLegacyMembershipNumber` society setting. */
  showLegacyMembershipNumber?: boolean
  /** Collapsed by default so the greeting and wallet stay above the fold on phones (UF-11). */
  defaultExpanded?: boolean
}

export const SocietyAccountBanner = ({
  societyAccount,
  membershipNumber,
  legacyMembershipNumber,
  showLegacyMembershipNumber = false,
  defaultExpanded = false,
}: SocietyAccountBannerProps) => {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [modalOpen, setModalOpen] = useState(false)
  const [copiedAccount, setCopiedAccount] = useState(false)
  const [copiedNarration, setCopiedNarration] = useState(false)

  if (!societyAccount) return null

  // Always derive transfer narration from the canonical new membership number (UF-07 / UF-11).
  const generalNarration = membershipNumber
    ? generateMemberPaymentReference(membershipNumber, 'SAV')
    : 'CK000000 SAV'

  const copyAccount = async () => {
    try {
      await navigator.clipboard.writeText(societyAccount.accountNumber)
      setCopiedAccount(true)
      setTimeout(() => setCopiedAccount(false), 2000)
      toast.success('Society account number copied to clipboard.')
    } catch {
      toast.error('Failed to copy account number.')
    }
  }

  const copyNarration = async () => {
    try {
      await navigator.clipboard.writeText(generalNarration)
      setCopiedNarration(true)
      setTimeout(() => setCopiedNarration(false), 2000)
      toast.success('Transfer narration copied to clipboard.')
    } catch {
      toast.error('Failed to copy transfer narration.')
    }
  }

  return (
    <>
      <Card className='border border-primary/20 bg-linear-to-r from-primary/5 via-surface-container to-surface-container rounded-xl shadow-none overflow-hidden py-0'>
        <CardContent className='p-3 sm:p-4 flex flex-col gap-3'>
          {/* Compact summary bar */}
          <div className='flex items-center justify-between gap-2.5'>
            <div className='flex items-center gap-2.5 min-w-0'>
              <div className='w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0'>
                <Landmark className='w-4 h-4' />
              </div>
              <div className='min-w-0'>
                <p className='text-[10px] font-bold text-primary uppercase tracking-wider leading-tight'>
                  Cooperative receiving account
                </p>
                <div className='flex items-baseline gap-x-2 gap-y-0.5 flex-wrap mt-0.5'>
                  <span className='font-semibold text-xs sm:text-sm text-foreground truncate'>
                    {societyAccount.bankName}
                  </span>
                  <span className='font-mono font-bold text-sm sm:text-base text-primary tracking-wider'>
                    {societyAccount.accountNumber}
                  </span>
                </div>
              </div>
            </div>

            <div className='flex items-center gap-1.5 shrink-0'>
              <Button
                type='button'
                variant='outline'
                size='sm'
                onClick={copyAccount}
                aria-label='Copy account number'
                className='h-8 px-2.5 text-xs gap-1 cursor-pointer rounded-lg'
              >
                {copiedAccount ? (
                  <>
                    <Check className='w-3.5 h-3.5 text-success' />
                    <span className='hidden sm:inline'>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className='w-3.5 h-3.5' />
                    <span className='hidden sm:inline'>Copy Account</span>
                  </>
                )}
              </Button>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                onClick={() => setExpanded((prev) => !prev)}
                aria-expanded={expanded}
                aria-controls='receiving-account-details'
                className='h-8 px-2 text-xs gap-1 text-primary cursor-pointer rounded-lg'
              >
                <span>{expanded ? 'Hide' : 'Details'}</span>
                {expanded ? (
                  <ChevronUp className='w-3.5 h-3.5' />
                ) : (
                  <ChevronDown className='w-3.5 h-3.5' />
                )}
              </Button>
            </div>
          </div>

          {/* Collapsible details: account name, membership number, narration, how to pay */}
          {expanded ? (
            <div
              id='receiving-account-details'
              className='pt-3 border-t border-outline-variant/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs'
            >
              <div className='flex flex-col gap-1.5 min-w-0'>
                <div className='text-muted-foreground'>
                  Account name:{' '}
                  <span className='font-semibold text-foreground uppercase'>
                    {societyAccount.accountName}
                  </span>
                </div>

                {membershipNumber ? (
                  <>
                    <div className='flex items-center gap-1.5 flex-wrap text-muted-foreground'>
                      <span>Member ID:</span>
                      <MembershipNumber
                        number={membershipNumber}
                        legacyNumber={legacyMembershipNumber}
                        showLegacy={showLegacyMembershipNumber}
                        copyable
                        numberClassName='font-semibold text-foreground'
                      />
                    </div>
                    <div className='flex items-center gap-2 flex-wrap text-muted-foreground'>
                      <span className='inline-flex items-center gap-1 font-medium'>
                        <ShieldCheck className='w-3.5 h-3.5 text-primary' />
                        Narration:
                      </span>
                      <code className='bg-surface-container-high px-1.5 py-0.5 rounded font-mono font-bold text-foreground text-[11px]'>
                        {generalNarration}
                      </code>
                      <button
                        type='button'
                        onClick={copyNarration}
                        className='text-primary hover:underline inline-flex items-center gap-0.5 text-[11px] font-semibold cursor-pointer'
                      >
                        {copiedNarration ? 'Copied!' : 'Copy narration'}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>

              <div className='flex items-center gap-2 shrink-0'>
                <Button
                  type='button'
                  variant='default'
                  size='sm'
                  onClick={() => setModalOpen(true)}
                  className='h-8 px-3 text-xs gap-1.5 cursor-pointer rounded-lg bg-primary text-on-primary'
                >
                  <HelpCircle className='w-3.5 h-3.5' /> How to Pay
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <DepositInstructionsModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        membershipNumber={membershipNumber}
        legacyMembershipNumber={legacyMembershipNumber}
        showLegacyMembershipNumber={showLegacyMembershipNumber}
        societyAccount={societyAccount}
      />
    </>
  )
}
