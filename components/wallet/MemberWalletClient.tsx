'use client'

import { useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { AlertTriangle, ArrowDownToLine, Landmark, Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useStepUp } from '@/components/auth/StepUpDialog'
import { formatCurrency } from '@/lib/formatter'
import { cancelWalletWithdrawalAction, requestWalletWithdrawalAction } from '@/models/wallet/actions'
import type { WalletWithdrawalRow } from '@/models/wallet/query'
import { WalletWithdrawalStatusBadge } from './WalletWithdrawalStatusBadge'

export interface MemberWalletData {
  totalBalance: number
  heldBalance: number
  availableBalance: number
  minimum: number
  overdueCount: number
  overdueTotal: number
  settlementOpen: boolean
  accounts: { id: string; bankName: string; accountName: string; accountNumberMasked: string; isPrimary: boolean }[]
  history: { total: number; page: number; pageSize: number; rows: WalletWithdrawalRow[] }
}

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'

const newKey = () => crypto.randomUUID()

/** Member wallet: balances, the "Withdraw" dialog (P3-08) and withdrawal history. */
export function MemberWalletClient({ userId, data, canAct }: { userId: string; data: MemberWalletData; canAct: boolean }) {
  const router = useRouter()
  const { withStepUp, stepUpDialog } = useStepUp()
  const [isPending, startTransition] = useTransition()
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [accountId, setAccountId] = useState(data.accounts[0]?.id ?? '')
  const [requestKey, setRequestKey] = useState(newKey)
  const [fieldError, setFieldError] = useState<string | null>(null)

  const blockedReason = useMemo(() => {
    if (data.settlementOpen) return 'Withdrawals are paused while a settlement case is open on your account.'
    if (data.overdueCount > 0)
      return `You have ${data.overdueCount} overdue payment(s) totalling ${formatCurrency(data.overdueTotal)}. Your wallet pays overdue items first; clear the rest before withdrawing.`
    if (data.accounts.length === 0) return 'Add and verify a bank account before you can withdraw.'
    if (data.availableBalance < data.minimum)
      return `Your available balance is below the minimum withdrawal of ${formatCurrency(data.minimum)}.`
    return null
  }, [data])

  const openDialog = () => {
    setAmount('')
    setFieldError(null)
    setRequestKey(newKey())
    setOpen(true)
  }

  const submit = () => {
    const value = Number(amount)
    if (!amount.trim() || !Number.isFinite(value) || value <= 0) return setFieldError('Enter an amount.')
    if (value < data.minimum) return setFieldError(`The minimum is ${formatCurrency(data.minimum)}.`)
    if (value > data.availableBalance) return setFieldError(`You can withdraw at most ${formatCurrency(data.availableBalance)}.`)
    setFieldError(null)
    startTransition(async () => {
      const res = await withStepUp(() =>
        requestWalletWithdrawalAction({ amount: amount.trim(), bankAccountId: accountId || null, idempotencyKey: requestKey }),
      )
      if (!res.success) {
        const fe = res.fieldErrors as Record<string, string[] | undefined> | undefined
        setFieldError(fe?.amount?.[0] ?? null)
        toast.error(res.error ?? 'Could not request the withdrawal.')
        return
      }
      toast.success(`Withdrawal ${res.data?.withdrawalNumber} requested. The amount is held until it is paid.`)
      setOpen(false)
      router.refresh()
    })
  }

  const cancel = (id: string) => {
    startTransition(async () => {
      const res = await cancelWalletWithdrawalAction(id)
      if (!res.success) toast.error(res.error ?? 'Could not cancel.')
      else {
        toast.success('Withdrawal cancelled. The amount is available again.')
        router.refresh()
      }
    })
  }

  return (
    <div className='flex flex-col gap-5 sm:gap-6 w-full'>
      {/* Balance stats: compact 2-column grid on phones with Wallet balance (total) wide */}
      <section
        data-testid='wallet-stats-grid'
        className='grid grid-cols-2 sm:grid-cols-3 gap-3 sm:gap-4'
      >
        <Card className='col-span-2 sm:col-span-1 border-0 bg-primary text-on-primary rounded-md shadow-none relative overflow-hidden p-4 sm:p-5 flex flex-col justify-between gap-0'>
          <div className='absolute top-0 right-0 w-32 h-32 bg-white/5 rounded-full blur-2xl pointer-events-none' />
          <p className='text-[10px] font-semibold uppercase tracking-wider opacity-85'>
            Wallet balance
          </p>
          <p className='text-2xl sm:text-3xl font-extrabold mt-1.5 font-mono'>
            {formatCurrency(data.totalBalance)}
          </p>
          <p className='text-[11px] opacity-80 mt-1'>
            Total across available and held funds
          </p>
        </Card>

        <Card className='border-0 bg-surface-container rounded-md shadow-none p-3.5 sm:p-5 flex flex-col justify-between gap-0'>
          <p className='text-[10px] font-semibold uppercase tracking-wider text-muted-foreground leading-tight'>
            Available to use
          </p>
          <p className='text-lg sm:text-2xl font-extrabold text-primary mt-1.5 font-mono break-words'>
            {formatCurrency(data.availableBalance)}
          </p>
          <p className='text-[11px] text-muted-foreground mt-1 leading-snug'>
            Ready to pay or withdraw
          </p>
        </Card>

        <Card className='border-0 bg-surface-container rounded-md shadow-none p-3.5 sm:p-5 flex flex-col justify-between gap-0'>
          <p className='text-[10px] font-semibold uppercase tracking-wider text-muted-foreground leading-tight'>
            Held for withdrawals
          </p>
          <p className='text-lg sm:text-2xl font-extrabold mt-1.5 font-mono break-words'>
            {formatCurrency(data.heldBalance)}
          </p>
          <p className='text-[11px] text-muted-foreground mt-1 leading-snug'>
            Reserved for pending requests
          </p>
        </Card>
      </section>

      {canAct && (
        <Card className='shadow-none py-0'>
          <CardContent className='p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4'>
            <div className='flex items-start gap-3'>
              <div className='w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0'>
                <ArrowDownToLine className='w-4 h-4 sm:w-5 sm:h-5' />
              </div>
              <div className='min-w-0'>
                <p className='font-bold text-sm sm:text-base'>Withdraw to your bank account</p>
                <p className='text-xs sm:text-sm text-muted-foreground mt-0.5'>
                  Staff approve and pay withdrawals to your verified bank account. The amount is held from the moment you
                  ask, so it cannot be used for anything else. Minimum {formatCurrency(data.minimum)}.
                </p>
                {blockedReason && (
                  <p className='text-xs sm:text-sm text-amber-700 dark:text-amber-400 mt-2 flex items-start gap-1.5'>
                    <AlertTriangle className='w-4 h-4 shrink-0 mt-0.5' />
                    <span>
                      {blockedReason}
                      {data.accounts.length === 0 && (
                        <Link className='underline ml-1' href={`/dashboard/${userId}/banks`}>
                          Bank accounts
                        </Link>
                      )}
                    </span>
                  </p>
                )}
              </div>
            </div>
            <Button
              onClick={openDialog}
              disabled={!!blockedReason || isPending}
              className='shrink-0 w-full sm:w-auto'
            >
              <Wallet className='w-4 h-4 mr-1.5' /> Withdraw
            </Button>
          </CardContent>
        </Card>
      )}

      <Card className='shadow-none py-0 gap-0 overflow-hidden'>
        <CardHeader className='px-4 py-3.5 sm:px-6 sm:py-4 border-b border-outline-variant/15'>
          <CardTitle className='text-base'>Withdrawal history</CardTitle>
        </CardHeader>
        <CardContent className='p-0'>
          {data.history.rows.length === 0 ? (
            <p className='p-5 sm:p-6 text-sm text-muted-foreground'>You have not asked for a withdrawal yet.</p>
          ) : (
            <>
              {/* Mobile list layout */}
              <ul className='md:hidden divide-y divide-outline-variant/15'>
                {data.history.rows.map((w) => (
                  <li key={w.id} className='p-4 flex flex-col gap-2 text-xs'>
                    <div className='flex items-start justify-between gap-3'>
                      <div className='min-w-0'>
                        <p className='font-mono font-semibold text-primary'>{w.withdrawalNumber}</p>
                        <p className='text-muted-foreground mt-0.5'>{fmtDate(w.requestedAt)}</p>
                      </div>
                      <div className='flex flex-col items-end gap-1 shrink-0'>
                        <span className='font-mono font-bold text-sm whitespace-nowrap'>
                          {formatCurrency(w.amount)}
                        </span>
                        <WalletWithdrawalStatusBadge status={w.status} />
                      </div>
                    </div>
                    <div className='flex items-center gap-1.5 text-muted-foreground'>
                      <Landmark className='w-3.5 h-3.5 shrink-0' />
                      <span className='truncate'>
                        {w.bankName} · {w.accountNumberMasked}
                      </span>
                    </div>
                    {w.status === 'PAID' && (
                      <p className='text-muted-foreground'>
                        Paid {fmtDate(w.valueDate)} · ref {w.bankReference}
                        {w.evidenceFileId && (
                          <>
                            {' · '}
                            <a className='underline' href={`/api/files/${w.evidenceFileId}`} target='_blank' rel='noreferrer'>
                              evidence
                            </a>
                          </>
                        )}
                      </p>
                    )}
                    {w.status === 'REJECTED' && w.rejectionReason && (
                      <p className='text-muted-foreground'>Reason: {w.rejectionReason}</p>
                    )}
                    {w.status === 'FAILED' && w.failureReason && (
                      <p className='text-muted-foreground'>Reason: {w.failureReason}</p>
                    )}
                    {canAct && w.status === 'REQUESTED' && (
                      <div className='pt-1'>
                        <Button size='sm' variant='outline' disabled={isPending} onClick={() => cancel(w.id)}>
                          Cancel
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>

              {/* Desktop table */}
              <div className='hidden md:block overflow-x-auto'>
                <table className='w-full text-sm'>
                  <thead className='text-left text-[11px] uppercase tracking-wider text-muted-foreground border-b'>
                    <tr>
                      <th className='px-4 py-2'>Reference</th>
                      <th className='px-4 py-2'>Requested</th>
                      <th className='px-4 py-2 text-right'>Amount</th>
                      <th className='px-4 py-2'>To account</th>
                      <th className='px-4 py-2'>Status</th>
                      <th className='px-4 py-2'></th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.history.rows.map((w) => (
                      <tr key={w.id} className='border-b last:border-0 align-top'>
                        <td className='px-4 py-3 font-mono text-xs'>{w.withdrawalNumber}</td>
                        <td className='px-4 py-3 whitespace-nowrap'>{fmtDate(w.requestedAt)}</td>
                        <td className='px-4 py-3 text-right font-mono whitespace-nowrap'>
                          {formatCurrency(w.amount)}
                        </td>
                        <td className='px-4 py-3'>
                          <span className='flex items-center gap-1.5'>
                            <Landmark className='w-3.5 h-3.5 text-muted-foreground shrink-0' />
                            {w.bankName} · {w.accountNumberMasked}
                          </span>
                        </td>
                        <td className='px-4 py-3'>
                          <WalletWithdrawalStatusBadge status={w.status} />
                          {w.status === 'PAID' && (
                            <p className='text-xs text-muted-foreground mt-1'>
                              Paid {fmtDate(w.valueDate)} · ref {w.bankReference}
                              {w.evidenceFileId && (
                                <>
                                  {' · '}
                                  <a className='underline' href={`/api/files/${w.evidenceFileId}`} target='_blank' rel='noreferrer'>
                                    evidence
                                  </a>
                                </>
                              )}
                            </p>
                          )}
                          {w.status === 'REJECTED' && w.rejectionReason && (
                            <p className='text-xs text-muted-foreground mt-1'>Reason: {w.rejectionReason}</p>
                          )}
                          {w.status === 'FAILED' && w.failureReason && (
                            <p className='text-xs text-muted-foreground mt-1'>Reason: {w.failureReason}</p>
                          )}
                        </td>
                        <td className='px-4 py-3 text-right'>
                          {canAct && w.status === 'REQUESTED' && (
                            <Button size='sm' variant='outline' disabled={isPending} onClick={() => cancel(w.id)}>
                              Cancel
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={(o) => !isPending && setOpen(o)}>
        <DialogContent className='max-h-[90dvh] flex flex-col overflow-hidden p-0 gap-0 rounded-2xl sm:rounded-3xl sm:max-w-md'>
          <DialogHeader className='px-4 pt-4 pb-3 sm:px-6 sm:pt-5 shrink-0 border-b border-outline-variant/15 pr-12'>
            <DialogTitle>Withdraw from your wallet</DialogTitle>
            <DialogDescription>
              Available: {formatCurrency(data.availableBalance)}. You will be asked to confirm it is you.
            </DialogDescription>
          </DialogHeader>
          <div className='flex-1 min-h-0 overflow-y-auto px-4 py-3.5 sm:px-6 flex flex-col gap-4'>
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor='wd-amount'>Amount (₦)</Label>
              <Input
                id='wd-amount'
                inputMode='decimal'
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
                placeholder={String(data.availableBalance)}
                aria-invalid={!!fieldError}
              />
              <div className='flex justify-between text-xs text-muted-foreground'>
                <span>Minimum {formatCurrency(data.minimum)}</span>
                <button type='button' className='underline cursor-pointer' onClick={() => setAmount(String(data.availableBalance))}>
                  Use all
                </button>
              </div>
              {fieldError && <p className='text-xs text-error'>{fieldError}</p>}
            </div>
            <div className='flex flex-col gap-1.5'>
              <Label>Pay to</Label>
              <div className='flex flex-col gap-2'>
                {data.accounts.map((a) => (
                  <label
                    key={a.id}
                    className='flex items-center gap-2 rounded-md border p-2.5 text-sm cursor-pointer has-checked:border-primary'
                  >
                    <input
                      type='radio'
                      name='wd-account'
                      value={a.id}
                      checked={accountId === a.id}
                      onChange={() => setAccountId(a.id)}
                    />
                    <span className='min-w-0'>
                      {a.bankName} · {a.accountNumberMasked} · {a.accountName}
                      {a.isPrimary ? ' (primary)' : ''}
                    </span>
                  </label>
                ))}
              </div>
              <p className='text-xs text-muted-foreground'>
                The money goes to this account even if you change your bank details later. Cancel and ask again to use a
                different account.
              </p>
            </div>
          </div>
          <DialogFooter className='px-4 py-3 sm:px-6 sm:py-4 shrink-0 border-t border-outline-variant/15 bg-background'>
            <Button variant='outline' onClick={() => setOpen(false)} disabled={isPending}>
              Close
            </Button>
            <Button onClick={submit} disabled={isPending}>
              {isPending ? 'Requesting…' : 'Request withdrawal'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {stepUpDialog}
    </div>
  )
}
