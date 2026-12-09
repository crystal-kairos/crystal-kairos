'use client'

import { MemberDetails } from '@/types/members.interface'
import InfoCard from './InfoCard'
import { useTranslation } from 'react-i18next'
import { Landmark, ShieldAlert } from 'lucide-react'
import InfoItem from './InfoItem'
import Link from 'next/link'
import { BankNameOverrideDialog } from './BankNameOverrideDialog'

/** UF-09: how one account stands against the live bank name policy (computed on the server). */
export interface BankAccountPolicyState {
  compliant: boolean
  overridden: boolean
  reason?: string
}

export interface BankNamePolicyView {
  memberId: string
  memberName: string
  policyLabel: string
  canOverride: boolean
  accounts: Record<string, BankAccountPolicyState>
}

const BankInfo = ({
  data,
  hasPendingChange = false,
  namePolicy,
}: {
  data: MemberDetails['bankInfo'][]
  hasPendingChange?: boolean
  namePolicy?: BankNamePolicyView
}) => {
  const { t } = useTranslation('admin-members')

  return (
    <InfoCard
      title={t('details.bank_info.title')}
      Icon={Landmark}
      variant='plain'
    >
      <div>
        {hasPendingChange && (
          <div className='mb-4 p-2.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400 text-xs flex items-center justify-between'>
            <span className='flex items-center gap-1.5'>
              <ShieldAlert className='w-4 h-4 shrink-0' />
              <span>Primary bank account change requested.</span>
            </span>
            <Link
              href='/admin/profile-changes'
              className='underline font-semibold text-[11px] hover:text-amber-800 shrink-0 ml-2'
            >
              Open review queue &rarr;
            </Link>
          </div>
        )}
        {data.map((bank, index) => {
          const state = namePolicy?.accounts[bank.id]
          return (
            <div className='mb-4 last:mb-0' key={bank.id ?? index}>
              {state && !state.compliant ? (
                <div
                  role='status'
                  className='mb-3 rounded border border-error/30 bg-error-container/20 p-2.5 text-xs text-error'
                >
                  <p className='flex items-start gap-1.5 font-medium'>
                    <ShieldAlert className='mt-0.5 h-4 w-4 shrink-0' aria-hidden />
                    <span>
                      {bank.isPrimary ? 'Primary account fails' : 'Fails'} the {namePolicy!.policyLabel.toLowerCase()}{' '}
                      bank name policy
                      {bank.isPrimary ? ': the member cannot use products or request payouts until this is fixed.' : '.'}
                    </span>
                  </p>
                  {state.reason ? <p className='mt-1 pl-5.5 text-on-surface-variant'>{state.reason}</p> : null}
                  {namePolicy!.canOverride ? (
                    <div className='mt-2 pl-5.5'>
                      <BankNameOverrideDialog
                        memberId={namePolicy!.memberId}
                        memberName={namePolicy!.memberName}
                        bankAccountId={bank.id}
                        bankName={bank.bankName}
                        accountName={bank.accountName}
                        policyLabel={namePolicy!.policyLabel}
                      />
                    </div>
                  ) : null}
                </div>
              ) : state?.overridden ? (
                <p className='mb-3 flex items-center gap-1.5 text-xs text-on-surface-variant'>
                  <ShieldAlert className='h-3.5 w-3.5 shrink-0' aria-hidden />
                  Accepted by staff despite a name mismatch (staff override).
                </p>
              ) : null}
              <div className='grid gap-5 sm:grid-cols-2'>
                <InfoItem
                  label={t('details.bank_info.bank_name')}
                  value={bank.bankName}
                />
                <InfoItem
                  label={t('details.bank_info.account_number')}
                  value={bank.accountNumber}
                />
                <InfoItem
                  label={t('details.bank_info.account_name')}
                  value={bank.accountName}
                />
              </div>
            </div>
          )
        })}
      </div>
    </InfoCard>
  )
}

export default BankInfo
