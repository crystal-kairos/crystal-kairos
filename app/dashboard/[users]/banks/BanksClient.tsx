'use client'

import React, { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { BankAccountCard } from '@/components/members/BankAccountCard'
import { AddBankAccountDialog } from '@/components/members/AddBankAccountDialog'
import { EditBankDetailsDialog } from '@/components/members/EditBankDetailsDialog'
import { deleteBankAccountAction } from '@/models/members/actions'
import { requestPrimaryBankAccountChangeAction } from '@/models/members/profile-change-actions'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Landmark, ArrowLeft, Star, Trash2, AlertTriangle } from 'lucide-react'
import Link from 'next/link'
import {
  BANK_NAME_POLICY_LABELS,
  type BankNamePolicy,
} from '@/lib/domain/bank-name-policy'

interface BankAccount {
  id: string
  accountNumber: string
  accountName: string
  bankName: string
  isPrimary: boolean
  isVerified?: boolean
  policyCompliant?: boolean
  nameCheckOverridden?: boolean
  policyReason?: string
}

interface BanksClientProps {
  userId: string
  bankAccounts: BankAccount[]
  bankNamePolicy?: BankNamePolicy
  pendingPrimaryAccountId?: string | null
  pendingDetailsAccountId?: string | null
  /** Only the member themself submits change requests from this page. */
  canManage?: boolean
}

export default function BanksClient({
  userId,
  bankAccounts,
  bankNamePolicy = 'PARTIAL',
  pendingPrimaryAccountId,
  pendingDetailsAccountId,
  canManage = true,
}: BanksClientProps) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()

  const primaryAccount = bankAccounts.find((a) => a.isPrimary)
  const primaryFailsPolicy = Boolean(
    primaryAccount && primaryAccount.policyCompliant === false,
  )

  const handleSetPrimary = async (accountId: string) => {
    const result = await requestPrimaryBankAccountChangeAction(accountId)
    if (result.success) {
      toast.success(
        'Primary account change requested. An administrator will review your change before it takes effect.',
      )
      startTransition(() => {
        router.refresh()
      })
    } else {
      toast.error(result.error || 'Failed to request primary account change.')
    }
  }

  const handleDelete = async (accountId: string) => {
    const result = await deleteBankAccountAction(userId, accountId)
    if (result.success) {
      toast.success('Bank account removed successfully.')
      startTransition(() => {
        router.refresh()
      })
    } else {
      toast.error(result.error || 'Failed to delete bank account.')
    }
  }

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 py-4 sm:py-6 flex flex-col gap-5">
      {/* Navigation & Header */}
      <div className="flex flex-col gap-3">
        <Link
          href={`/dashboard/${userId}/profile`}
          className="text-xs text-muted-foreground hover:text-primary flex items-center gap-1 w-fit transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to profile</span>
        </Link>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-md bg-secondary/10 flex items-center justify-center text-secondary shrink-0">
              <Landmark className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div className="flex flex-col min-w-0">
              <h2 className="text-xl sm:text-2xl font-bold font-heading tracking-tight">
                Bank Accounts
              </h2>
              <p className="text-xs sm:text-sm text-muted-foreground">
                Manage nominated bank accounts for payouts and withdrawals. Active name-match rule:{' '}
                <span className="font-semibold text-foreground">
                  {BANK_NAME_POLICY_LABELS[bankNamePolicy]}
                </span>
                .
              </p>
            </div>
          </div>
          {canManage && (
            <div className="shrink-0">
              <AddBankAccountDialog userId={userId} onSuccess={() => router.refresh()} />
            </div>
          )}
        </div>
      </div>

      {/* Policy-mismatch action banner */}
      {primaryFailsPolicy && (
        <div
          role="alert"
          className="rounded-lg border border-error/40 bg-error-container/20 p-4 flex items-start gap-3 text-xs sm:text-sm text-error"
        >
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">Action required: update your primary bank account</p>
            <p className="leading-relaxed">
              Your primary bank account ({primaryAccount?.accountName}) does not match your
              registered name under the cooperative’s{' '}
              {BANK_NAME_POLICY_LABELS[bankNamePolicy].toLowerCase()} name-match policy. Update
              your bank account or make a matching account primary to continue using products and
              requesting payouts.
            </p>
          </div>
        </div>
      )}

      {/* Accounts List (single flat card per account — no double card nesting on mobile) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {bankAccounts.length === 0 ? (
          <div className="md:col-span-2 p-8 sm:p-12 bg-surface-container rounded-lg border border-dashed border-outline-variant text-center flex flex-col items-center gap-3">
            <Landmark className="w-10 h-10 text-muted-foreground" />
            <h4 className="font-semibold text-sm text-primary">No bank accounts registered</h4>
            <p className="text-xs text-muted-foreground max-w-xs">
              Add at least one verified bank account in your name to receive payouts and
              withdrawals.
            </p>
          </div>
        ) : (
          bankAccounts.map((account) => {
            const hasPendingPrimary = pendingPrimaryAccountId === account.id
            const hasPendingDetails = pendingDetailsAccountId === account.id
            const isCompliant = account.policyCompliant !== false
            const removeBlockedReason = account.isPrimary
              ? 'Your primary account cannot be removed. Request another account as primary first.'
              : hasPendingPrimary || hasPendingDetails
                ? 'This account has a pending change request.'
                : null
            const setPrimaryBlockedReason = !isCompliant
              ? 'This account fails the current bank name-match policy and cannot be made primary.'
              : pendingPrimaryAccountId && !hasPendingPrimary
                ? 'Another primary account request is already under review'
                : undefined

            return (
              <BankAccountCard
                key={account.id}
                bankName={account.bankName}
                accountNumber={account.accountNumber}
                accountName={account.accountName}
                isPrimary={account.isPrimary}
                isVerified={account.isVerified ?? true}
                isPendingPrimary={hasPendingPrimary}
                isPendingDetails={hasPendingDetails}
                policyCompliant={isCompliant}
                nameCheckOverridden={account.nameCheckOverridden}
                policyReason={account.policyReason}
                footer={
                  canManage ? (
                    <>
                      {!account.isPrimary && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={
                            isPending ||
                            hasPendingPrimary ||
                            Boolean(pendingPrimaryAccountId) ||
                            !isCompliant
                          }
                          onClick={() => handleSetPrimary(account.id)}
                          title={setPrimaryBlockedReason}
                          className="cursor-pointer h-8 text-[11px] font-semibold flex items-center gap-1"
                        >
                          <Star className="w-3.5 h-3.5 text-secondary" />
                          <span>{hasPendingPrimary ? 'Review pending' : 'Set as primary'}</span>
                        </Button>
                      )}
                      <EditBankDetailsDialog
                        userId={userId}
                        bankAccountId={account.id}
                        currentBankName={account.bankName}
                        disabled={isPending || Boolean(pendingDetailsAccountId)}
                        isPendingForThisAccount={hasPendingDetails}
                        disabledReason={
                          hasPendingDetails
                            ? 'A details change for this account is under review'
                            : 'Another bank details change is already under review'
                        }
                        onSuccess={() => startTransition(() => router.refresh())}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isPending || Boolean(removeBlockedReason)}
                        onClick={() => handleDelete(account.id)}
                        title={removeBlockedReason ?? 'Delete account'}
                        className="cursor-pointer h-8 text-[11px] font-semibold text-error hover:text-error hover:bg-error/10 flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </Button>
                    </>
                  ) : undefined
                }
              />
            )
          })
        )}
      </div>
    </div>
  )
}
