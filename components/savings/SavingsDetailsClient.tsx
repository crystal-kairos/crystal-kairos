'use client'

import React, { useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Landmark,
  Loader2,
  Upload,
  Wallet,
} from 'lucide-react'
import { Card } from '../ui/card'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { ReceiptDropzone } from '../ui/ReceiptDropzone'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'
import { SavingsStatusBadge } from './SavingsStatusBadge'
import {
  cancelSavingsWithdrawalAction,
  paySavingsFromWalletAction,
  requestSavingsWithdrawalAction,
  submitSavingsDepositAction,
} from '@/models/savings/actions'
import { uploadReceiptAction } from '@/models/eajo/actions'
import type { SavingsPlanDetails } from '@/models/savings/query'
import { WalletApplyConfirmDialog } from '@/components/wallet/WalletApplyConfirmDialog'
import { describeWalletApplication } from '@/lib/domain/wallet-apply'

const naira = (v: number) =>
  new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 2 }).format(v)

const fmtDate = (iso: string | null) =>
  iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'

interface Props {
  userId: string
  savingsPlan: SavingsPlanDetails
  /** True when a member views their own plan (staff see a read-only view). */
  canAct: boolean
  backHref?: string
  backLabel?: string
}

export const SavingsDetailsClient = ({ userId, savingsPlan: plan, canAct, backHref, backLabel }: Props) => {
  const router = useRouter()
  const [depositOpen, setDepositOpen] = useState(false)
  const [walletPayOpen, setWalletPayOpen] = useState(false)
  const [walletAmount, setWalletAmount] = useState('')
  const [walletConfirmOpen, setWalletConfirmOpen] = useState(false)
  const [resubmissionOfId, setResubmissionOfId] = useState<string | undefined>()
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const [isPending, startTransition] = useTransition()
  const [actionError, setActionError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [optimisticSubmissions, setOptimisticSubmissions] = useState<SavingsPlanDetails['submissions']>([])
  const [syncedSubmissions, setSyncedSubmissions] = useState(plan.submissions)

  if (syncedSubmissions !== plan.submissions) {
    setSyncedSubmissions(plan.submissions)
    const serverIds = new Set(plan.submissions.map((s) => s.id))
    const serverNumbers = new Set(plan.submissions.map((s) => s.submissionNumber))
    setOptimisticSubmissions((prev) =>
      prev.filter((o) => !serverIds.has(o.id) && !serverNumbers.has(o.submissionNumber)),
    )
  }

  const visibleSubmissions = useMemo(() => {
    const serverIds = new Set(plan.submissions.map((s) => s.id))
    const extras = optimisticSubmissions.filter((o) => !serverIds.has(o.id))
    return [...extras, ...plan.submissions]
  }, [optimisticSubmissions, plan.submissions])

  const openPeriods = plan.periods.filter((p) => p.outstanding > 0)
  const isEarly = plan.maturityDate ? plan.today < plan.maturityDate : true
  const canDeposit =
    canAct &&
    (plan.status === 'PENDING' || plan.status === 'ACTIVE') &&
    !(plan.status === 'PENDING' && visibleSubmissions.some((s) => s.status === 'SUBMITTED')) &&
    !(plan.savingsType === 'FIXED' && plan.status === 'ACTIVE' && plan.targetAmount !== null && plan.currentBalance >= plan.targetAmount) &&
    !(plan.savingsType === 'REGULAR' && plan.status === 'ACTIVE' && openPeriods.length === 0)
  const canWithdraw = canAct && (plan.status === 'ACTIVE' || plan.status === 'MATURED') && plan.currentBalance > 0

  const openDeposit = (resubmitId?: string) => {
    setResubmissionOfId(resubmitId)
    setDepositOpen(true)
  }

  const copyReference = async () => {
    if (!plan.paymentReference) return
    try {
      await navigator.clipboard.writeText(plan.paymentReference)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard can be blocked; the reference stays visible.
    }
  }

  const requestWithdrawal = () => {
    setActionError(null)
    startTransition(async () => {
      const res = await requestSavingsWithdrawalAction(userId, plan.id)
      if (res.success) {
        setWithdrawOpen(false)
        router.refresh()
      } else {
        setActionError(res.error ?? 'Could not request the withdrawal.')
      }
    })
  }

  const cancelWithdrawal = () => {
    setActionError(null)
    startTransition(async () => {
      const res = await cancelSavingsWithdrawalAction(userId, plan.id)
      if (res.success) router.refresh()
      else setActionError(res.error ?? 'Could not cancel the withdrawal.')
    })
  }

  // What the member wants to pay: the amount typed, else what the next open period needs.
  const walletNeeded = walletAmount.trim()
    ? Number(walletAmount.trim()) || 0
    : openPeriods[0]?.outstanding || plan.targetAmount || plan.availableWallet

  const payFromWallet = () => {
    setActionError(null)
    // The whole wallet when it does not cover the amount, otherwise only the amount (confirmed in a popup first).
    const amtToUse = describeWalletApplication(walletNeeded, plan.availableWallet).deducted
    startTransition(async () => {
      const res = await paySavingsFromWalletAction(userId, {
        savingsId: plan.id,
        amount: amtToUse,
        periodIds: openPeriods.map((p) => p.id),
      })
      setWalletConfirmOpen(false)
      if (res.success) {
        setWalletPayOpen(false)
        setWalletAmount('')
        toast.success(
          res.data && res.data.totalSpent > 0
            ? `${naira(res.data.totalSpent)} paid from your wallet.`
            : 'Nothing was due, so no wallet money was used.',
        )
        router.refresh()
      } else {
        setActionError(res.error ?? 'Could not pay from wallet.')
      }
    })
  }

  return (
    <div className='flex flex-col gap-6 w-full max-w-5xl mx-auto py-6 px-4 md:px-0'>
      <Link
        href={backHref ?? `/dashboard/${userId}/savings`}
        className='flex items-center gap-1.5 text-muted-foreground hover:text-primary text-xs font-semibold w-fit'
      >
        <ArrowLeft className='w-4 h-4' /> {backLabel ?? 'Back to Savings Hub'}
      </Link>

      <header className='flex flex-col md:flex-row md:items-start justify-between gap-4'>
        <div>
          <h2 className='text-2xl font-bold text-primary flex items-center gap-2 flex-wrap'>
            {plan.title}
            {plan.badge ? (
              <span className='px-2 py-0.5 rounded-full bg-light-blue text-primary text-[9px] font-bold uppercase tracking-wider'>
                {plan.badge}
              </span>
            ) : null}
          </h2>
          <p className='text-sm text-muted-foreground mt-1'>
            {plan.ratePercentSnapshot}% simple interest for {plan.durationMonths} month
            {plan.durationMonths === 1 ? '' : 's'} ·{' '}
            <span className='capitalize'>{plan.savingsType.toLowerCase()}</span>
            {plan.savingsType === 'REGULAR' ? ` · ${plan.frequency.toLowerCase()}` : ''}
            {plan.targetAmount ? ` · ${plan.savingsType === 'REGULAR' ? 'per period' : 'target'} ${naira(plan.targetAmount)}` : ''}
          </p>
          {!canAct ? (
            <p className='text-sm mt-1'>
              Member: <span className='font-semibold text-primary'>{plan.memberName}</span>
            </p>
          ) : null}
        </div>
        <div className='flex items-center gap-2 flex-wrap'>
          <SavingsStatusBadge kind='plan' status={plan.status} />
          {canDeposit ? (
            <Button onClick={() => openDeposit()} className='h-9'>
              <Upload className='w-4 h-4' />
              {plan.status === 'PENDING' ? 'Upload first deposit' : 'Upload deposit receipt'}
            </Button>
          ) : null}
          {canDeposit && plan.availableWallet > 0 ? (
            <Button variant='outline' onClick={() => setWalletPayOpen(true)} className='h-9'>
              <Wallet className='w-4 h-4' />
              Pay from wallet ({naira(plan.availableWallet)})
            </Button>
          ) : null}
          {canWithdraw ? (
            <Button variant='outline' onClick={() => setWithdrawOpen(true)} className='h-9'>
              Withdraw
            </Button>
          ) : null}
        </div>
      </header>

      {actionError ? (
        <div role='alert' className='flex items-start gap-2 text-xs text-error'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          {actionError}
        </div>
      ) : null}

      {plan.status === 'PENDING' ? (
        <div className='bg-warning-container/20 rounded-md p-4 text-sm'>
          {visibleSubmissions.some((s) => s.status === 'SUBMITTED') ? (
            canAct ? (
              <p>Your first deposit is being reviewed. The plan starts on the date the money reached our account.</p>
            ) : (
              <p>
                The member&apos;s first deposit receipt is waiting for review. Confirming it starts the plan on the
                value date (the day the money reached the cooperative&apos;s account).
              </p>
            )
          ) : canAct ? (
            <p>
              Make your first deposit and upload the receipt by <strong>{fmtDate(plan.firstDepositDeadline)}</strong>,
              or the plan will be cancelled. The plan starts on the date the money reaches our account.
            </p>
          ) : (
            <p>
              Waiting for the member&apos;s first deposit receipt. If none is uploaded by{' '}
              <strong>{fmtDate(plan.firstDepositDeadline)}</strong>, the plan is cancelled automatically.
            </p>
          )}
        </div>
      ) : null}
      {plan.status === 'CANCELLED' ? (
        <div className='bg-surface-container rounded-md p-4 text-sm text-muted-foreground'>
          This plan was cancelled{plan.cancellationReason ? `: ${plan.cancellationReason}` : ''}.
          {canAct
            ? ' You can subscribe again from the Savings Hub; a new plan uses the current rate.'
            : ' The member can subscribe again; a new plan uses the current rate.'}
        </div>
      ) : null}

      <section className='grid grid-cols-2 lg:grid-cols-4 gap-3'>
        {[
          { label: 'Confirmed principal', value: naira(plan.currentBalance) },
          { label: 'Interest accrued so far', value: naira(plan.accruedInterest) },
          { label: 'Interest at maturity (current deposits)', value: naira(plan.projectedInterest) },
          {
            label: canAct ? 'Available wallet' : "Member's available wallet",
            value:
              plan.walletSummary.heldBalance > 0
                ? `${naira(plan.availableWallet)} (${naira(plan.walletSummary.heldBalance)} held)`
                : naira(plan.availableWallet),
          },
        ].map((s) => (
          <Card key={s.label} className='border-0 bg-surface-container rounded-md shadow-none p-4'>
            <span className='text-[10px] uppercase tracking-wider text-muted-foreground font-semibold'>{s.label}</span>
            <span className='block text-base font-bold text-primary mt-1 font-mono'>{s.value}</span>
          </Card>
        ))}
      </section>

      {plan.withdrawal ? (
        <section className='bg-surface-container rounded-md p-4 flex flex-col gap-2 text-sm'>
          <div className='flex items-center justify-between gap-2 flex-wrap'>
            <h3 className='font-bold text-primary'>
              {plan.withdrawal.kind === 'EARLY' ? 'Early withdrawal' : 'Maturity withdrawal'}
            </h3>
            <SavingsStatusBadge kind='payout' status={plan.withdrawal.status} />
          </div>
          <p className='text-muted-foreground'>
            {naira(plan.withdrawal.amount)} (principal {naira(plan.withdrawal.principal)}, interest{' '}
            {naira(plan.withdrawal.interest)}) to {plan.withdrawal.bankName} {plan.withdrawal.accountNumberMasked}.
            {plan.withdrawal.kind === 'EARLY' ? ' Accrued interest is forfeited on early withdrawal.' : ''}
          </p>
          {canAct && plan.status === 'WITHDRAWAL_PENDING' && plan.withdrawal.status === 'REQUESTED' ? (
            <Button variant='outline' className='w-fit h-8' disabled={isPending} onClick={cancelWithdrawal}>
              {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null}
              Cancel withdrawal request
            </Button>
          ) : null}
        </section>
      ) : null}

      {(plan.status === 'PENDING' || plan.status === 'ACTIVE') && plan.receivingAccount ? (
        <section className='bg-surface-container-lowest border border-outline-variant/20 rounded-md p-4 flex flex-col gap-2 text-sm'>
          <h3 className='font-bold text-primary flex items-center gap-2'>
            <Landmark className='w-4 h-4' /> {canAct ? 'How to pay' : 'How the member pays'}
          </h3>
          <p className='text-muted-foreground'>
            Transfer to <strong>{plan.receivingAccount.bankName}</strong>, account{' '}
            <strong className='font-mono'>{plan.receivingAccount.accountNumber}</strong> ({plan.receivingAccount.accountName}).
          </p>
          {plan.paymentReference ? (
            <p className='flex items-center gap-2 flex-wrap'>
              <span className='text-muted-foreground'>{canAct ? 'Use this narration:' : 'Narration the member should use:'}</span>
              <code className='font-mono font-bold bg-surface-container px-2 py-0.5 rounded-sm'>{plan.paymentReference}</code>
              <Button variant='ghost' size='sm' className='h-7' onClick={copyReference} aria-label='Copy narration'>
                {copied ? <CheckCircle2 className='w-4 h-4' /> : <Copy className='w-4 h-4' />}
              </Button>
            </p>
          ) : null}
        </section>
      ) : null}

      {plan.savingsType === 'REGULAR' && plan.periods.length > 0 ? (
        <section className='flex flex-col gap-2'>
          <h3 className='font-bold text-sm text-primary uppercase tracking-wide'>Schedule</h3>
          <div className='overflow-x-auto rounded-md border border-outline-variant/20'>
            <table className='w-full text-xs'>
              <thead className='bg-surface-container text-muted-foreground'>
                <tr>
                  <th className='text-left p-2'>#</th>
                  <th className='text-left p-2'>Due</th>
                  <th className='text-right p-2'>Amount</th>
                  <th className='text-right p-2'>Paid</th>
                  <th className='text-right p-2'>Still owed</th>
                  <th className='text-left p-2'>Status</th>
                  <th className='p-2' />
                </tr>
              </thead>
              <tbody>
                {plan.periods.map((p) => (
                  <tr key={p.id} className='border-t border-outline-variant/10'>
                    <td className='p-2'>{p.periodNumber}</td>
                    <td className='p-2 whitespace-nowrap'>{fmtDate(p.dueDate)}</td>
                    <td className='p-2 text-right font-mono'>{naira(p.amountDue)}</td>
                    <td className='p-2 text-right font-mono'>{naira(p.amountPaid)}</td>
                    <td className='p-2 text-right font-mono'>{p.outstanding > 0 ? naira(p.outstanding) : '—'}</td>
                    <td className='p-2'>
                      <div className='flex flex-col gap-1 items-start'>
                        <SavingsStatusBadge kind='period' status={p.status} />
                        {p.status === 'IN_REVIEW' ? (
                          <span className='text-[10px] text-amber-700'>Payment under review — shielded from late forfeiture</span>
                        ) : null}
                        {p.interestForfeited ? (
                          <span className='text-[10px] text-error'>Interest forfeited (paid after the 7-day grace)</span>
                        ) : null}
                      </div>
                    </td>
                    <td className='p-2 text-right'>
                      {canAct && p.status === 'REJECTED' && plan.status === 'ACTIVE' ? (
                        <Button
                          size='sm'
                          variant='outline'
                          className='h-7'
                          onClick={() =>
                            openDeposit(plan.submissions.find((s) => s.status === 'REJECTED' && s.periodIds.includes(p.id))?.id)
                          }
                        >
                          Re-upload
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className='flex flex-col gap-2'>
        <h3 className='font-bold text-sm text-primary uppercase tracking-wide'>Receipts</h3>
        {visibleSubmissions.length === 0 ? (
          <p className='text-xs text-muted-foreground border border-dashed border-outline-variant/30 rounded-md p-6 text-center'>
            No receipts uploaded yet.
          </p>
        ) : (
          <ul className='flex flex-col gap-2'>
            {visibleSubmissions.map((s) => (
              <li key={s.id} className='bg-surface-container rounded-md p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2'>
                <div>
                  <span className='font-semibold text-primary'>{s.submissionNumber}</span> · {naira(s.claimedAmount)} paid on{' '}
                  {fmtDate(s.paidOn)}
                  {s.status === 'CONFIRMED' && s.valueDate ? ` · received ${fmtDate(s.valueDate)}` : ''}
                  {s.status === 'REJECTED' && s.rejectionReason ? (
                    <span className='block text-error mt-1'>Reason: {s.rejectionReason}</span>
                  ) : null}
                </div>
                <div className='flex items-center gap-2'>
                  <SavingsStatusBadge kind='receipt' status={s.status} />
                  {canAct && s.status === 'REJECTED' && canDeposit && s.periodIds.length === 0 ? (
                    <Button size='sm' variant='outline' className='h-7' onClick={() => openDeposit(s.id)}>
                      Re-upload
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {plan.payments && plan.payments.length > 0 ? (
        <section className='flex flex-col gap-2'>
          <h3 className='font-bold text-sm text-primary uppercase tracking-wide'>Confirmed payment breakdown</h3>
          <ul className='flex flex-col gap-1.5 text-xs'>
            {plan.payments.map((pay) => (
              <li key={pay.id} className='bg-surface-container rounded-md p-3 flex flex-wrap items-center justify-between gap-2'>
                <div>
                  <span className='font-semibold text-primary font-mono'>{pay.paymentNumber}</span>{' '}
                  <span className='text-muted-foreground'>({pay.source.toLowerCase()})</span> · value date {fmtDate(pay.valueDate)}
                </div>
                <div className='font-mono text-muted-foreground'>
                  Covered: Principal {naira(pay.breakdown.principal)}
                  {pay.breakdown.interest > 0 ? ` · Interest ${naira(pay.breakdown.interest)}` : ''}
                  {pay.breakdown.penalty > 0 ? ` · Penalty ${naira(pay.breakdown.penalty)}` : ''}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {plan.lots.length > 0 ? (
        <section className='flex flex-col gap-2'>
          <h3 className='font-bold text-sm text-primary uppercase tracking-wide'>Confirmed deposits</h3>
          <ul className='flex flex-col gap-1 text-xs'>
            {plan.lots.map((l) => (
              <li key={l.id} className='flex justify-between gap-2 border-b border-outline-variant/10 py-1.5'>
                <span>
                  {fmtDate(l.valueDate)} · {naira(l.principal)}
                </span>
                <span className={l.interestBearing ? 'text-success-green' : 'text-muted-foreground'}>
                  {l.voided
                    ? 'Reversed'
                    : l.interestBearing
                      ? `Earning interest · accrued ${naira(l.accrued)}`
                      : l.forfeitReason === 'EARLY_WITHDRAWAL'
                        ? 'Interest forfeited (early withdrawal)'
                        : 'No interest (late period)'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {canAct ? (
        <DepositDialog
          open={depositOpen}
          onOpenChange={setDepositOpen}
          userId={userId}
          plan={plan}
          resubmissionOfId={resubmissionOfId}
          onOptimisticStart={(entry) => setOptimisticSubmissions((prev) => [entry, ...prev])}
          onOptimisticConfirm={(tempId, confirmed) =>
            setOptimisticSubmissions((prev) => prev.map((s) => (s.id === tempId ? confirmed : s)))
          }
          onOptimisticRevert={(tempId) =>
            setOptimisticSubmissions((prev) => prev.filter((s) => s.id !== tempId))
          }
        />
      ) : null}

      <Dialog open={walletPayOpen} onOpenChange={setWalletPayOpen}>
        <DialogContent className='max-w-md bg-surface rounded-md p-6 border-0 shadow-lg'>
          <DialogHeader>
            <DialogTitle className='text-primary font-bold text-base flex items-center gap-2'>
              <Wallet className='w-5 h-5' /> Pay savings from wallet
            </DialogTitle>
            <DialogDescription className='text-xs text-muted-foreground'>
              Available wallet balance: <strong>{naira(plan.availableWallet)}</strong>
              {plan.walletSummary.heldBalance > 0
                ? ` (${naira(plan.walletSummary.heldBalance)} held for pending cash-out)`
                : ''}
              . Wallet payments apply immediately on today&apos;s value date (oldest open period first).
            </DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-3 mt-2'>
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor='wallet-sav-amount' className='text-xs font-semibold text-muted-foreground'>
                Amount to apply from wallet (₦)
              </Label>
              <Input
                id='wallet-sav-amount'
                inputMode='decimal'
                value={walletAmount}
                placeholder={String(openPeriods[0]?.outstanding || plan.targetAmount || plan.availableWallet)}
                onChange={(e) => setWalletAmount(e.target.value)}
              />
            </div>
            {actionError ? <p className='text-xs text-error'>{actionError}</p> : null}
            <div className='flex justify-end gap-2 mt-2'>
              <Button variant='outline' onClick={() => setWalletPayOpen(false)} disabled={isPending}>
                Cancel
              </Button>
              <Button onClick={() => setWalletConfirmOpen(true)} disabled={isPending || walletNeeded <= 0}>
                {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null}
                Apply wallet
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <WalletApplyConfirmDialog
        open={walletConfirmOpen}
        onOpenChange={setWalletConfirmOpen}
        needed={walletNeeded}
        available={plan.availableWallet}
        purpose='this savings plan'
        pending={isPending}
        onConfirm={payFromWallet}
      />

      <Dialog open={withdrawOpen} onOpenChange={setWithdrawOpen}>
        <DialogContent className='max-w-md bg-surface rounded-md p-6 border-0 shadow-lg'>
          <DialogHeader>
            <DialogTitle className='text-primary font-bold text-base flex items-center gap-2'>
              <AlertTriangle className='w-5 h-5' /> Withdraw this plan?
            </DialogTitle>
            <DialogDescription className='text-sm text-muted-foreground'>
              {isEarly
                ? `This plan matures on ${fmtDate(plan.maturityDate)}. Withdrawing now returns your principal of ${naira(plan.currentBalance)} and forfeits all interest (${naira(plan.accruedInterest)} accrued so far).`
                : `Your plan has matured. You will receive your principal of ${naira(plan.currentBalance)} plus the interest earned.`}{' '}
              The money is frozen until staff confirm the payment to your primary bank account. Withdrawal is not possible
              while you have a loan or while your savings secure someone else&apos;s guarantee.
            </DialogDescription>
          </DialogHeader>
          {actionError ? <p className='text-xs text-error'>{actionError}</p> : null}
          <div className='flex justify-end gap-2 mt-4'>
            <Button variant='outline' onClick={() => setWithdrawOpen(false)} disabled={isPending}>
              Keep saving
            </Button>
            <Button onClick={requestWithdrawal} disabled={isPending}>
              {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null}
              {isEarly ? 'Withdraw early' : 'Request payout'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function DepositDialog({
  open,
  onOpenChange,
  userId,
  plan,
  resubmissionOfId,
  onOptimisticStart,
  onOptimisticConfirm,
  onOptimisticRevert,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  userId: string
  plan: SavingsPlanDetails
  resubmissionOfId?: string
  onOptimisticStart: (entry: SavingsPlanDetails['submissions'][number]) => void
  onOptimisticConfirm: (tempId: string, confirmed: SavingsPlanDetails['submissions'][number]) => void
  onOptimisticRevert: (tempId: string) => void
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const openPeriods = useMemo(() => plan.periods.filter((p) => p.outstanding > 0), [plan.periods])
  const isRegularActive = plan.savingsType === 'REGULAR' && plan.status === 'ACTIVE'
  const [selected, setSelected] = useState<string[]>(openPeriods[0] ? [openPeriods[0].id] : [])
  const suggested = isRegularActive
    ? openPeriods.filter((p) => selected.includes(p.id)).reduce((s, p) => s + p.outstanding, 0)
    : plan.status === 'PENDING' && plan.targetAmount
      ? plan.targetAmount
      : plan.savingsType === 'FIXED' && plan.targetAmount
        ? Math.max(0, plan.targetAmount - plan.currentBalance)
        : 0
  const [amount, setAmount] = useState('')
  const [paidOn, setPaidOn] = useState(plan.today)
  const [bankReference, setBankReference] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const toggle = (id: string) =>
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!file) {
      setError('Upload your payment receipt.')
      return
    }
    if (isRegularActive && selected.length === 0) {
      setError('Choose at least one period to pay.')
      return
    }

    const tempId = `optimistic-${
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')
    }`
    const claimedAmount = Number(amount || suggested) || 0
    const optimisticEntry: SavingsPlanDetails['submissions'][number] = {
      id: tempId,
      submissionNumber: 'Submitting…',
      purpose: 'SAVINGS_DEPOSIT',
      claimedAmount,
      paidOn,
      status: 'SUBMITTED',
      rejectionReason: null,
      submittedAt: new Date().toISOString(),
      valueDate: null,
      confirmedAmount: null,
      bankReference: bankReference.trim() || null,
      receiptFileId: null,
      periodIds: isRegularActive ? [...selected] : [],
    }
    onOptimisticStart(optimisticEntry)

    const revert = (message: string) => {
      onOptimisticRevert(tempId)
      setError(message)
      toast.error(message)
    }

    startTransition(async () => {
      try {
        const fd = new FormData()
        fd.append('file', file)
        const up = await uploadReceiptAction(fd)
        if (!up.success || !up.url) {
          revert(up.error ?? 'The receipt could not be uploaded.')
          return
        }
        const res = await submitSavingsDepositAction(userId, {
          savingsId: plan.id,
          amount: amount || String(suggested),
          paidOn,
          periodIds: isRegularActive ? selected : undefined,
          receiptUrl: up.url,
          bankReference: bankReference.trim() || undefined,
          resubmissionOfId,
        })
        if (res.success) {
          onOptimisticConfirm(tempId, {
            ...optimisticEntry,
            id: res.data?.submissionId ?? tempId,
            submissionNumber: res.data?.submissionNumber ?? 'Submitted',
          })
          setDone(true)
          setFile(null)
          router.refresh()
          setTimeout(() => {
            setDone(false)
            onOpenChange(false)
          }, 1500)
        } else {
          revert(res.error ?? 'The receipt could not be submitted.')
        }
      } catch {
        revert('The receipt could not be submitted.')
      }
    })
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !isPending && onOpenChange(o)}>
      <DialogContent className='max-h-[90dvh] flex flex-col overflow-hidden p-0 gap-0 rounded-2xl sm:rounded-3xl sm:max-w-md bg-surface border-0 shadow-lg'>
        <DialogHeader className='px-4 pt-4 pb-3 sm:px-6 sm:pt-5 shrink-0 border-b border-outline-variant/15 pr-12'>
          <DialogTitle className='text-primary font-bold text-base flex items-center gap-2'>
            <Upload className='w-5 h-5 shrink-0' />
            {plan.status === 'PENDING' ? 'Upload your first deposit' : 'Upload a deposit receipt'}
          </DialogTitle>
          <DialogDescription className='text-xs text-muted-foreground'>
            Staff check the receipt against the bank statement. Nothing is added to your plan until it is confirmed.
          </DialogDescription>
        </DialogHeader>
        {done ? (
          <p className='flex items-center gap-2 text-sm text-success px-4 py-6 sm:px-6'>
            <CheckCircle2 className='w-5 h-5 shrink-0' /> Receipt submitted for review.
          </p>
        ) : (
          <form onSubmit={submit} className='flex flex-col flex-1 min-h-0'>
            <div className='flex-1 min-h-0 overflow-y-auto px-4 py-3.5 sm:px-6 flex flex-col gap-3.5'>
              {isRegularActive ? (
                <fieldset className='flex flex-col gap-1'>
                  <legend className='text-xs font-semibold text-muted-foreground mb-1'>Periods this payment covers</legend>
                  <div className='max-h-36 overflow-y-auto flex flex-col gap-1.5 border border-outline-variant/20 rounded-lg p-2.5'>
                    {openPeriods.map((p) => (
                      <label key={p.id} className='flex items-start gap-2 text-xs'>
                        <input type='checkbox' className='mt-0.5' checked={selected.includes(p.id)} onChange={() => toggle(p.id)} />
                        <span>Period {p.periodNumber} · due {fmtDate(p.dueDate)} · owed {naira(p.outstanding)}</span>
                      </label>
                    ))}
                  </div>
                  <span className='text-[10px] text-muted-foreground'>
                    Payments go to the oldest selected period first. Anything above what you selected goes to your wallet.
                  </span>
                </fieldset>
              ) : null}
              <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
                <div className='flex flex-col gap-1.5'>
                  <Label htmlFor='dep-amount' className='text-xs font-semibold text-muted-foreground'>
                    Amount paid (₦)
                  </Label>
                  <Input
                    id='dep-amount'
                    inputMode='decimal'
                    value={amount}
                    placeholder={suggested > 0 ? String(suggested) : 'e.g. 10000'}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </div>
                <div className='flex flex-col gap-1.5'>
                  <Label htmlFor='dep-date' className='text-xs font-semibold text-muted-foreground'>
                    Date you paid
                  </Label>
                  <Input id='dep-date' type='date' max={plan.today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
                </div>
              </div>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor='dep-ref' className='text-xs font-semibold text-muted-foreground'>
                  Bank reference (optional)
                </Label>
                <Input id='dep-ref' value={bankReference} onChange={(e) => setBankReference(e.target.value)} />
              </div>
              <div className='flex flex-col gap-1.5'>
                <Label className='text-xs font-semibold text-muted-foreground'>Receipt (JPG, PNG or PDF, up to 5 MB)</Label>
                <ReceiptDropzone onFileSelected={setFile} value={file} maxSizeMb={5} />
              </div>
              {error ? (
                <p role='alert' className='text-xs text-error flex items-start gap-1.5'>
                  <AlertCircle className='w-4 h-4 shrink-0' />
                  {error}
                </p>
              ) : null}
            </div>
            <div className='px-4 py-3 sm:px-6 sm:py-4 shrink-0 border-t border-outline-variant/15 bg-surface flex flex-col-reverse sm:flex-row sm:justify-end gap-2'>
              <Button type='button' variant='outline' disabled={isPending} onClick={() => onOpenChange(false)}>
                Close
              </Button>
              <Button type='submit' disabled={isPending} className='h-10'>
                {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null}
                Submit receipt
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

export default SavingsDetailsClient
