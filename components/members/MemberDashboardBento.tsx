'use client'

import React from 'react'
import {
  Wallet,
  UserPlus,
  Banknote,
  PiggyBank,
  Receipt,
  Calendar,
  ArrowRight,
  Landmark,
  Users,
  ArrowUpRight,
  ArrowDownLeft,
} from 'lucide-react'
import { Button } from '../ui/button'
import { StatusPill } from '../ui/StatusPill'
import { MembershipNumber } from './MembershipNumber'
import { MemberPageHeader } from './MemberPageHeader'
import { SocietyAccountBanner } from '../payments/SocietyAccountBanner'
import Link from 'next/link'
import type { MemberRecentReceiptSummary } from '@/models/members/query'
import type { MemberMoneyActivity } from '@/models/transactions/actions'

interface AjoRecord {
  id: string
  groupId: string
  groupTitle: string
  contributionAmount: number
  frequency: string
  totalSlots: number
  payoutPosition: number
  expectedPayout: number
  status: string
}

export interface DashboardSocietyAccount {
  bankName: string
  accountNumber: string
  accountName: string
}

export interface MemberDashboardBentoProps {
  userId: string
  memberName: string
  /** Canonical new membership number (UF-07 / UF-11). */
  membershipNumber?: string | null
  /** Optional old membership number from pre-app records. */
  legacyMembershipNumber?: string | null
  /** Server-resolved `showLegacyMembershipNumber` society setting. */
  showLegacyMembershipNumber?: boolean
  /** Active society receiving account shown in the compact collapsible banner below the greeting. */
  societyAccount?: DashboardSocietyAccount | null
  /** Optional server-rendered banners (guarantee requests notice, profile completion card). */
  notices?: React.ReactNode
  /** Available journal wallet balance (total minus amounts held for withdrawals). */
  walletBalance: number
  /** Wallet money held for pending withdrawals (shown only when above zero). */
  heldBalance?: number
  ajoRecords: AjoRecord[]
  /** Payments without a receipt (wallet, recovery) and payouts to the member. */
  moneyActivity?: MemberMoneyActivity[]
  /** Recent payment receipt submissions (P4-06: updates near-live as staff confirm/reject). */
  recentReceipts?: MemberRecentReceiptSummary[]
  hasBankAccounts: boolean
  hasNextOfKin: boolean
}

export const MemberDashboardBento = ({
  userId,
  memberName,
  membershipNumber,
  legacyMembershipNumber,
  showLegacyMembershipNumber = false,
  societyAccount = null,
  notices,
  walletBalance,
  heldBalance = 0,
  ajoRecords,
  moneyActivity = [],
  recentReceipts = [],
  hasBankAccounts,
  hasNextOfKin,
}: MemberDashboardBentoProps) => {
  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency',
      currency: 'NGN',
      minimumFractionDigits: 2,
    }).format(val)
  }

  const activityRows = [
    ...recentReceipts.map((r) => ({
      key: `receipt-${r.id}`,
      label: r.categoryLabel,
      sublabel: `${r.submissionNumber} · ${new Date(r.submittedAt).toLocaleDateString('en-NG', {
        day: 'numeric',
        month: 'short',
      })}`,
      amount: r.claimedAmount,
      isDeposit: true,
      status: r.status,
      rejectionReason: r.rejectionReason,
      ts: new Date(r.submittedAt).getTime(),
    })),
    ...moneyActivity.map((m) => ({
      key: `money-${m.id}`,
      label: m.label,
      sublabel: `${m.reference} · ${new Date(m.occurredAt).toLocaleDateString('en-NG', {
        day: 'numeric',
        month: 'short',
      })}`,
      amount: m.amount,
      isDeposit: m.direction === 'IN',
      status: m.status,
      rejectionReason: null as string | null,
      ts: new Date(m.occurredAt).getTime(),
    })),
  ]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 5)

  return (
    <div className='flex flex-col gap-5 sm:gap-6'>
      {/* 1. Greeting first (UF-11) with MembershipNumber */}
      <MemberPageHeader
        title={`Welcome back, ${memberName}`}
        description='Here is a summary of your cooperative activities.'
        meta={
          membershipNumber || (showLegacyMembershipNumber && legacyMembershipNumber) ? (
            <div className='inline-flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap'>
              <span className='font-medium'>Member ID:</span>
              <MembershipNumber
                number={membershipNumber}
                legacyNumber={legacyMembershipNumber}
                showLegacy={showLegacyMembershipNumber}
                copyable
                numberClassName='font-semibold text-primary'
              />
            </div>
          ) : null
        }
        action={
          <div className='hidden md:flex items-center gap-2 bg-surface-container-lowest px-4 py-1.5 rounded-full border border-outline-variant/35 shadow-sm text-xs font-semibold text-muted-foreground'>
            <Calendar className='w-4 h-4 text-outline' />
            <span>
              Today,{' '}
              {new Date().toLocaleDateString('en-NG', {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })}
            </span>
          </div>
        }
      />

      {/* 2. Compact collapsible receiving account card (below greeting) */}
      {societyAccount ? (
        <SocietyAccountBanner
          societyAccount={societyAccount}
          membershipNumber={membershipNumber}
          legacyMembershipNumber={legacyMembershipNumber}
          showLegacyMembershipNumber={showLegacyMembershipNumber}
        />
      ) : null}

      {/* 3. Guarantee / profile completion notices passed from server */}
      {notices}

      {/* 4. Onboarding nudges */}
      {(!hasBankAccounts || !hasNextOfKin) && (
        <section className='flex flex-col gap-3'>
          {!hasBankAccounts && (
            <div className='bg-primary/5 border border-primary/20 rounded-lg p-3.5 sm:p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3'>
              <div className='flex items-start gap-3'>
                <Landmark className='w-5 h-5 text-primary shrink-0 mt-0.5' />
                <div>
                  <h2 className='font-bold text-primary text-sm'>
                    Complete your profile
                  </h2>
                  <p className='text-muted-foreground text-xs mt-0.5'>
                    Add a bank account to receive payouts securely.
                  </p>
                </div>
              </div>
              <Button
                asChild
                size='sm'
                className='cursor-pointer rounded-sm bg-primary text-on-primary hover:bg-primary/90 h-9 px-4 shrink-0'
              >
                <Link href={`/dashboard/${userId}/banks`}>Add bank account</Link>
              </Button>
            </div>
          )}

          {!hasNextOfKin && (
            <div className='bg-warning-container/60 border border-warning/30 rounded-lg p-3.5 sm:p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3'>
              <div className='flex items-start gap-3'>
                <Users className='w-5 h-5 text-warning shrink-0 mt-0.5' />
                <div>
                  <h2 className='font-bold text-on-warning text-sm'>
                    Action required
                  </h2>
                  <p className='text-muted-foreground text-xs mt-0.5'>
                    Add your next of kin to ensure your assets are protected.
                  </p>
                </div>
              </div>
              <Button
                asChild
                size='sm'
                className='cursor-pointer rounded-sm bg-warning hover:bg-warning/90 text-on-warning border-0 h-9 px-4 shrink-0'
              >
                <Link href={`/dashboard/${userId}/profile`}>Update profile</Link>
              </Button>
            </div>
          )}
        </section>
      )}

      {/* 5. Bento Grid */}
      <div className='grid grid-cols-1 md:grid-cols-12 gap-4 sm:gap-6'>
        {/* A. Wallet Balance Card (col-span-8) */}
        <div className='col-span-1 md:col-span-8 bg-surface-container-lowest rounded-lg p-4 sm:p-6 border border-outline-variant/15 shadow-[0_4px_12px_rgba(0,0,0,0.03)] relative overflow-hidden group flex flex-col justify-between gap-4'>
          <div className='absolute inset-0 bg-linear-to-br from-primary/5 to-transparent pointer-events-none' />
          <div className='relative z-10'>
            <div className='flex items-center gap-2 text-muted-foreground'>
              <Wallet className='w-4 h-4 text-outline' />
              <span className='text-[10px] font-bold uppercase tracking-wider'>
                Wallet Balance
              </span>
            </div>
            <p className='text-3xl sm:text-4xl font-extrabold font-mono tracking-tight text-primary mt-2 sm:mt-3'>
              {formatCurrency(walletBalance)}
            </p>
            <p className='text-xs text-muted-foreground mt-1'>
              Available to use
              {heldBalance > 0 ? ` · ${formatCurrency(heldBalance)} held for a withdrawal` : ''}
            </p>
          </div>

          <div className='relative z-10 flex flex-wrap gap-2.5'>
            <Button
              asChild
              className='cursor-pointer rounded-sm bg-primary text-on-primary hover:bg-primary/95 flex items-center gap-1.5 h-9 sm:h-10 px-4 sm:px-5'
            >
              <Link href={`/dashboard/${userId}/wallet`}>
                <Wallet className='w-4 h-4' />
                <span>Manage wallet</span>
                <ArrowRight className='w-3.5 h-3.5' />
              </Link>
            </Button>
          </div>
        </div>

        {/* B. Quick Actions (col-span-4) */}
        <div className='col-span-1 md:col-span-4 bg-surface-container-lowest rounded-lg p-4 sm:p-6 border border-outline-variant/15 shadow-[0_4px_12px_rgba(0,0,0,0.03)] flex flex-col justify-between'>
          <h2 className='font-bold text-sm text-primary uppercase tracking-wide mb-3 sm:mb-4'>
            Quick Actions
          </h2>
          <div className='grid grid-cols-2 gap-2.5 sm:gap-3'>
            {!hasBankAccounts || !hasNextOfKin ? (
              <div
                title='Complete your profile (Bank & Next of Kin) to join e-ajo'
                className='flex flex-col items-center justify-center p-3 bg-surface-container-low rounded-lg border border-outline-variant/10 opacity-60 cursor-not-allowed'
              >
                <div className='w-9 h-9 rounded-full bg-primary/10 text-primary flex items-center justify-center mb-1.5'>
                  <UserPlus className='w-4 h-4' />
                </div>
                <span className='text-xs font-semibold text-on-surface'>
                  Join Ajo
                </span>
              </div>
            ) : (
              <Link
                href={`/dashboard/${userId}/eajo`}
                className='flex flex-col items-center justify-center p-3 bg-surface-container-low hover:bg-primary/5 rounded-lg border border-outline-variant/10 group transition-all duration-200'
              >
                <div className='w-9 h-9 rounded-full bg-primary/10 text-primary flex items-center justify-center mb-1.5 group-hover:scale-110 transition-transform'>
                  <UserPlus className='w-4 h-4' />
                </div>
                <span className='text-xs font-semibold text-on-surface'>
                  Join Ajo
                </span>
              </Link>
            )}

            {!hasBankAccounts || !hasNextOfKin ? (
              <div
                title='Complete your profile (Bank & Next of Kin) to get a loan'
                className='flex flex-col items-center justify-center p-3 bg-surface-container-low rounded-lg border border-outline-variant/10 opacity-60 cursor-not-allowed'
              >
                <div className='w-9 h-9 rounded-full bg-secondary/15 text-secondary flex items-center justify-center mb-1.5'>
                  <Banknote className='w-4 h-4' />
                </div>
                <span className='text-xs font-semibold text-on-surface'>
                  Get Loan
                </span>
              </div>
            ) : (
              <Link
                href={`/dashboard/${userId}/loans`}
                className='flex flex-col items-center justify-center p-3 bg-surface-container-low hover:bg-secondary/5 rounded-lg border border-outline-variant/10 group transition-all duration-200'
              >
                <div className='w-9 h-9 rounded-full bg-secondary/15 text-secondary flex items-center justify-center mb-1.5 group-hover:scale-110 transition-transform'>
                  <Banknote className='w-4 h-4' />
                </div>
                <span className='text-xs font-semibold text-on-surface'>
                  Get Loan
                </span>
              </Link>
            )}

            {!hasBankAccounts || !hasNextOfKin ? (
              <div
                title='Complete your profile (Bank & Next of Kin) to start saving'
                className='flex flex-col items-center justify-center p-3 bg-surface-container-low rounded-lg border border-outline-variant/10 opacity-60 cursor-not-allowed'
              >
                <div className='w-9 h-9 rounded-full bg-success/10 text-success flex items-center justify-center mb-1.5'>
                  <PiggyBank className='w-4 h-4' />
                </div>
                <span className='text-xs font-semibold text-on-surface'>
                  My Savings
                </span>
              </div>
            ) : (
              <Link
                href={`/dashboard/${userId}/savings`}
                className='flex flex-col items-center justify-center p-3 bg-surface-container-low hover:bg-success/5 rounded-lg border border-outline-variant/10 group transition-all duration-200'
              >
                <div className='w-9 h-9 rounded-full bg-success/10 text-success flex items-center justify-center mb-1.5 group-hover:scale-110 transition-transform'>
                  <PiggyBank className='w-4 h-4' />
                </div>
                <span className='text-xs font-semibold text-on-surface'>
                  My Savings
                </span>
              </Link>
            )}

            <Link
              href={`/dashboard/${userId}/banks`}
              className='flex flex-col items-center justify-center p-3 bg-surface-container-low hover:bg-secondary-container/5 rounded-lg border border-outline-variant/10 group transition-all duration-200'
            >
              <div className='w-9 h-9 rounded-full bg-secondary-container/15 text-secondary flex items-center justify-center mb-1.5 group-hover:scale-110 transition-transform'>
                <Receipt className='w-4 h-4' />
              </div>
              <span className='text-xs font-semibold text-on-surface'>
                Bank Accounts
              </span>
            </Link>
          </div>
        </div>

        {/* C. Active Ajo Groups (col-span-6) */}
        <div className='col-span-1 md:col-span-6 bg-surface-container-lowest rounded-lg p-4 sm:p-6 border border-outline-variant/15 shadow-[0_4px_12px_rgba(0,0,0,0.03)] flex flex-col'>
          <div className='flex justify-between items-center mb-3 sm:mb-4 pb-2 border-b border-outline-variant/20'>
            <h2 className='font-bold text-sm text-primary uppercase tracking-wide'>
              My Active Ajo Groups
            </h2>
            <Link
              href={`/dashboard/${userId}/eajo`}
              className='text-xs text-secondary font-semibold hover:underline flex items-center gap-0.5'
            >
              <span>View All</span>
              <ArrowRight className='w-3 h-3' />
            </Link>
          </div>

          <div className='flex flex-col gap-3 flex-1 justify-start'>
            {ajoRecords.length === 0 ? (
              <div className='py-8 sm:py-12 text-center text-xs text-muted-foreground font-medium select-none flex-1 flex items-center justify-center'>
                No e-ajo groups joined yet.
              </div>
            ) : (
              ajoRecords.slice(0, 2).map((ajo) => (
                <div
                  key={ajo.id}
                  className='bg-surface-container-low p-3.5 sm:p-4 rounded-lg border border-outline-variant/25 hover:border-primary/40 transition-colors'
                >
                  <div className='flex justify-between items-start gap-2 mb-2'>
                    <div className='min-w-0'>
                      <h3 className='font-semibold text-primary text-sm truncate'>
                        {ajo.groupTitle}
                      </h3>
                      <p className='text-muted-foreground text-xs'>
                        {formatCurrency(ajo.contributionAmount)} /{' '}
                        {ajo.frequency.toLowerCase()}
                      </p>
                    </div>
                    <StatusPill status={ajo.status} className='h-5 text-[9px] px-2 py-0 shrink-0' />
                  </div>
                  <div className='flex justify-between text-[11px] text-muted-foreground mt-2'>
                    <span>Slot {ajo.payoutPosition} of {ajo.totalSlots}</span>
                    <span className='font-mono'>Payout: {formatCurrency(ajo.expectedPayout)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* D. Recent Activity Ledger (col-span-6) */}
        <div className='col-span-1 md:col-span-6 bg-surface-container-lowest rounded-lg border border-outline-variant/15 shadow-[0_4px_12px_rgba(0,0,0,0.03)] overflow-hidden flex flex-col'>
          <div className='px-4 py-3.5 sm:p-5 border-b border-outline-variant/15 flex justify-between items-center bg-surface-bright/50'>
            <h2 className='font-bold text-sm text-primary uppercase tracking-wide'>
              Recent Activity
            </h2>
          </div>

          {activityRows.length === 0 ? (
            <div className='py-10 text-center text-xs text-muted-foreground font-medium flex-1 flex items-center justify-center'>
              No recent activity.
            </div>
          ) : (
            <>
              {/* Mobile list layout (UF-11): title + date on the left, non-wrapping amount + status on the right */}
              <ul
                data-testid='recent-activity-mobile-list'
                className='md:hidden divide-y divide-outline-variant/15 flex-1'
              >
                {activityRows.map((row) => (
                  <li
                    key={row.key}
                    className='flex items-start justify-between gap-3 px-4 py-3'
                  >
                    <div className='flex items-start gap-2.5 min-w-0 flex-1'>
                      <div className='w-7 h-7 rounded bg-surface-container flex items-center justify-center text-outline shrink-0 mt-0.5'>
                        {row.isDeposit ? (
                          <ArrowDownLeft className='w-4 h-4' />
                        ) : (
                          <ArrowUpRight className='w-4 h-4' />
                        )}
                      </div>
                      <div className='min-w-0 flex-1'>
                        <p className='font-semibold text-xs text-primary capitalize leading-snug line-clamp-2'>
                          {row.label}
                        </p>
                        <p className='text-[11px] text-muted-foreground mt-0.5 truncate'>
                          {row.sublabel}
                        </p>
                        {row.status === 'REJECTED' && row.rejectionReason ? (
                          <p className='text-[11px] text-error mt-0.5 leading-snug'>
                            {row.rejectionReason}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div className='flex flex-col items-end gap-1 shrink-0 text-right'>
                      <span
                        className={`font-mono font-bold text-xs whitespace-nowrap ${
                          row.isDeposit ? 'text-on-success' : 'text-error'
                        }`}
                      >
                        {row.isDeposit ? '+' : '-'}
                        {formatCurrency(row.amount)}
                      </span>
                      <StatusPill
                        status={row.status}
                        className='h-5 text-[9px] px-2 py-0'
                      />
                    </div>
                  </li>
                ))}
              </ul>

              {/* Desktop table layout */}
              <div className='hidden md:block overflow-x-auto flex-1'>
                <table className='w-full text-left border-collapse text-xs'>
                  <thead>
                    <tr className='bg-primary text-on-primary'>
                      <th className='px-4 py-2 font-semibold tracking-wider'>
                        Transaction
                      </th>
                      <th className='px-4 py-2 font-semibold tracking-wider text-right'>
                        Amount
                      </th>
                      <th className='px-4 py-2 font-semibold tracking-wider text-right'>
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody className='divide-y divide-outline-variant/15 bg-surface-container-lowest'>
                    {activityRows.map((row) => (
                      <tr
                        key={row.key}
                        className='hover:bg-surface-container-low transition-colors group'
                      >
                        <td className='px-4 py-3'>
                          <div className='flex items-center gap-2'>
                            <div className='w-7 h-7 rounded bg-surface-container flex items-center justify-center text-outline shrink-0 group-hover:bg-primary/10 group-hover:text-primary transition-colors'>
                              {row.isDeposit ? (
                                <ArrowDownLeft className='w-4 h-4' />
                              ) : (
                                <ArrowUpRight className='w-4 h-4' />
                              )}
                            </div>
                            <div className='min-w-0'>
                              <div className='font-semibold text-primary capitalize'>
                                {row.label}
                              </div>
                              <div className='text-[10px] text-muted-foreground'>
                                {row.sublabel}
                              </div>
                              {row.status === 'REJECTED' && row.rejectionReason ? (
                                <div className='text-[10px] text-error mt-0.5'>
                                  {row.rejectionReason}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-bold whitespace-nowrap ${
                            row.isDeposit ? 'text-on-success' : 'text-error'
                          }`}
                        >
                          {row.isDeposit ? '+' : '-'}
                          {formatCurrency(row.amount)}
                        </td>
                        <td className='px-4 py-3 text-right whitespace-nowrap'>
                          <StatusPill
                            status={row.status}
                            className='h-5 text-[9px] px-2 py-0'
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div className='p-3 text-center border-t border-outline-variant/15 bg-surface-bright/50'>
            <Link
              href={`/dashboard/${userId}/wallet`}
              className='text-secondary text-xs font-semibold hover:underline inline-flex items-center gap-1 cursor-pointer'
            >
              <span>View wallet &amp; history</span>
              <ArrowRight className='w-3.5 h-3.5' />
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
