'use client'

import { Loader2, Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { describeWalletApplication } from '@/lib/domain/wallet-apply'

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * Asks the member to confirm a wallet payment before any money moves. Shows how much will be taken:
 * the whole available wallet when it does not cover what is needed, otherwise only the amount needed.
 */
export function WalletApplyConfirmDialog({
  open,
  onOpenChange,
  needed,
  available,
  purpose,
  shortfallNote,
  pending,
  error,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** What the member needs to pay (due amount, or the amount they asked to pay). */
  needed: number
  /** Available wallet balance (excludes money held for withdrawals). */
  available: number
  /** What it pays for, e.g. "your loan" or "Month 3 of your e-ajo". */
  purpose: string
  /** Optional extra sentence when the wallet does not cover everything. */
  shortfallNote?: string
  pending?: boolean
  error?: string | null
  onConfirm: () => void
}) {
  const plan = describeWalletApplication(needed, available)
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-w-md bg-surface rounded-md p-6 border-0 shadow-lg">
        <DialogHeader>
          <DialogTitle className="text-primary font-bold text-base flex items-center gap-2">
            <Wallet className="w-5 h-5" /> Pay from your wallet?
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {plan.usesWholeWallet ? (
              <>
                All the money in your wallet, <strong>{naira(plan.deducted)}</strong>, will be applied to {purpose}.
                {plan.stillOwed > 0 ? (
                  <>
                    {' '}
                    <strong>{naira(plan.stillOwed)}</strong> will still be owed.{shortfallNote ? ` ${shortfallNote}` : ''}
                  </>
                ) : null}
              </>
            ) : (
              <>
                <strong>{naira(plan.deducted)}</strong> will be deducted from your wallet and applied to {purpose}.{' '}
                {naira(plan.remaining)} will stay in your wallet.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {error ? <p className="text-xs text-error">{error}</p> : null}
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={onConfirm} disabled={pending || plan.deducted <= 0}>
            {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            Proceed
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
