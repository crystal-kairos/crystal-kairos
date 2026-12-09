'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertCircle, ArrowRight, Upload, Wallet } from 'lucide-react'
import { Button } from '../ui/button'
import { UploadAjoReceiptDialog } from './UploadAjoReceiptDialog'
import { decideGuarantorRequestAction } from '@/models/loans/actions'
import { payEAjoFromWalletAction } from '@/models/eajo/actions'
import { WalletApplyConfirmDialog } from '@/components/wallet/WalletApplyConfirmDialog'
import { MemberPageHeader } from '@/components/members/MemberPageHeader'
import { describeWalletApplication } from '@/lib/domain/wallet-apply'
import type { getMyEAjoGuaranteeRequests, getOpenEAjoGroups, getUserEAjoMemberships } from '@/models/eajo/query'
import { formatDate } from '@/lib/domain/format-date'

type Membership = NonNullable<Awaited<ReturnType<typeof getUserEAjoMemberships>>['data']>[number]
type OpenGroup = NonNullable<Awaited<ReturnType<typeof getOpenEAjoGroups>>['data']>[number]
type GuaranteeRequest = Awaited<ReturnType<typeof getMyEAjoGuaranteeRequests>>['data'][number]

const naira = (v: number) =>
  new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(v)

const STYLES: Record<string, string> = {
  PENDING: 'bg-amber-50 text-amber-700 border-amber-200',
  APPROVED: 'bg-blue-50 text-blue-700 border-blue-200',
  ACTIVE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  COMPLETED: 'bg-slate-100 text-slate-600 border-slate-200',
  ONGOING: 'bg-blue-50 text-blue-700 border-blue-200',
  IN_REVIEW: 'bg-amber-50 text-amber-700 border-amber-200',
  OVERDUE: 'bg-red-50 text-red-700 border-red-200',
  REJECTED: 'bg-red-50 text-red-700 border-red-200',
  CANCELLED: 'bg-red-50 text-red-600 border-red-200',
  NOT_ELIGIBLE: 'bg-slate-100 text-slate-600 border-slate-200',
  ELIGIBLE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  HELD: 'bg-amber-50 text-amber-700 border-amber-200',
  PAID: 'bg-blue-50 text-blue-700 border-blue-200',
  CONSENTED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  DECLINED: 'bg-red-50 text-red-700 border-red-200',
  RELEASED: 'bg-slate-100 text-slate-600 border-slate-200',
}

const LABELS: Record<string, string> = {
  IN_REVIEW: 'Payment under review',
  ONGOING: 'Part paid',
  COMPLETED: 'Paid',
  NOT_ELIGIBLE: 'Not yet eligible',
  ELIGIBLE: 'Eligible — awaiting approval',
  APPROVED: 'Approved — being paid',
  HELD: 'On hold',
  CONSENTED: 'Consented',
  WITHDRAWN_BEFORE_ACTIVATION: 'Withdrawn',
}

const Pill = ({ status, participation }: { status: string; participation?: boolean }) => (
  <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${STYLES[status] ?? 'bg-slate-100 text-slate-600 border-slate-200'}`}>
    {participation && status === 'COMPLETED' ? 'Completed' : participation && status === 'APPROVED' ? 'Approved' : (LABELS[status] ?? status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' '))}
  </span>
)

interface Props {
  userId: string
  today: string
  memberships: Membership[]
  openGroups: OpenGroup[]
  guaranteeRequests: GuaranteeRequest[]
  canActAsGuarantor: boolean
}

export const EAjoDashboardClient = ({ userId, today, memberships, openGroups, guaranteeRequests, canActAsGuarantor }: Props) => {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [uploadFor, setUploadFor] = useState<Membership | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [optimisticReviewPeriodIds, setOptimisticReviewPeriodIds] = useState<Set<string>>(() => new Set())
  const [syncedMemberships, setSyncedMemberships] = useState(memberships)

  if (syncedMemberships !== memberships) {
    setSyncedMemberships(memberships)
    const serverInReview = new Set(
      memberships.flatMap((m) => m.periods.filter((p) => p.inReview).map((p) => p.id)),
    )
    setOptimisticReviewPeriodIds((prev) => {
      if (prev.size === 0) return prev
      const next = new Set<string>()
      for (const id of prev) {
        if (!serverInReview.has(id)) next.add(id)
      }
      return next
    })
  }
  const [walletConfirmFor, setWalletConfirmFor] = useState<Membership | null>(null)

  const joined = new Set(memberships.map((m) => m.group.id))
  const available = openGroups.filter((g) => !joined.has(g.id))
  const pendingRequests = guaranteeRequests.filter((r) => r.state === 'PENDING')

  const decide = (reservationId: string, decision: 'ACCEPT' | 'DECLINE') => {
    setError(null)
    startTransition(async () => {
      const res = await decideGuarantorRequestAction({ reservationId, decision })
      if (!res.success) setError(res.error ?? 'Your decision could not be saved.')
      else router.refresh()
    })
  }

  const payFromWallet = (m: Membership) => {
    setError(null)
    const openPeriods = m.periods.filter((p) => p.totalOutstanding > 0)
    const nextPeriod = openPeriods[0]
    if (!nextPeriod) return
    // The whole wallet when it does not cover the month, otherwise only what the month needs.
    const amt = describeWalletApplication(nextPeriod.totalOutstanding, m.availableWallet).deducted
    startTransition(async () => {
      const res = await payEAjoFromWalletAction(userId, m.id, {
        amount: amt,
        periodIds: [nextPeriod.id],
      })
      setWalletConfirmFor(null)
      if (!res.success) setError(res.error ?? 'Could not apply wallet to E-Ajo contribution.')
      else router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-5 sm:gap-6 w-full">
      <MemberPageHeader
        title="E-ajo"
        description="Monthly contributions with a guaranteed payout in the month you choose."
      />

      {error && (
        <div className="bg-error-container/10 border border-error-container/30 text-error p-3 rounded-lg flex gap-2 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {pendingRequests.length > 0 && (
        <section className="bg-amber-50/60 border border-amber-200 rounded-xl p-4 sm:p-5 flex flex-col gap-3">
          <h2 className="text-sm font-bold text-primary">Guarantee requests for you</h2>
          {pendingRequests.map((r) => (
            <div key={r.id} className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-surface-container-lowest rounded-lg p-3 border border-outline-variant/10 text-xs">
              <div>
                <p className="font-semibold text-primary">
                  {r.applicantName} asks you to guarantee their e-ajo in “{r.groupTitle}” (slot {r.slotNumber} of {r.totalSlots}).
                </p>
                <p className="text-muted-foreground">
                  {r.amount > 0
                    ? `If you accept, ${naira(r.amount)} of your savings is reserved until their contributions are complete. It reduces as they pay after their payout.`
                    : 'This slot needs no advance, so none of your savings is reserved, but your consent is still required.'}
                </p>
              </div>
              {canActAsGuarantor && (
                <div className="flex gap-2 shrink-0">
                  <Button size="sm" disabled={isPending} onClick={() => decide(r.id, 'ACCEPT')}>Accept</Button>
                  <Button size="sm" variant="outline" disabled={isPending} onClick={() => decide(r.id, 'DECLINE')}>Decline</Button>
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-bold text-primary uppercase tracking-wide">My groups</h2>
        {memberships.length === 0 && <p className="text-xs text-muted-foreground">You have not joined an e-ajo group yet.</p>}
        {memberships.map((m) => {
          const showSchedule = m.periods.length > 0
          const nextOpenPeriod = m.periods.find((p) => p.totalOutstanding > 0)
          return (
            <div key={m.id} className="bg-surface-container-lowest border border-outline-variant/10 rounded-xl p-4 sm:p-5 flex flex-col gap-4">
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                <div className="flex flex-col gap-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Pill status={m.status} participation />
                    <span className="text-xs text-muted-foreground">Slot {m.slotNumber} of {m.group.totalSlots}</span>
                  </div>
                  <h3 className="text-lg font-bold text-primary">{m.group.title}</h3>
                  <p className="text-xs text-muted-foreground">
                    {naira(m.group.contributionAmount)} monthly
                    {m.group.startDate ? ` · started ${m.group.startDate}` : ' · starts when the group is activated'}
                  </p>
                  {m.guarantee && (
                    <p className="text-xs text-muted-foreground">
                      Guarantor: {m.guarantee.guarantorName} · <Pill status={m.guarantee.state} />
                    </p>
                  )}
                  {(m.rejectionReason || m.cancellationReason) && (
                    <p className="text-xs text-error">{m.rejectionReason ?? m.cancellationReason}</p>
                  )}
                </div>

                <div className="bg-surface-bright border border-outline-variant/10 rounded-lg p-3 text-xs w-full md:w-auto md:min-w-[240px] flex flex-col gap-1">
                  <span className="text-muted-foreground uppercase text-[10px] font-semibold">Your payout</span>
                  <span className="text-xl font-bold font-mono text-success">{naira(m.payout?.netPayout ?? m.preview.netPayout)}</span>
                  <span className="text-muted-foreground">
                    {naira(m.payout?.expectedPayout ?? m.preview.expectedPayout)} − early-slot penalty{' '}
                    {naira(m.payout?.earlySlotPenalty ?? m.preview.earlySlotPenalty)}
                  </span>
                  {m.payout && (
                    <>
                      <span>Payout month: {m.payout.payoutDueDate}</span>
                      <div className="w-fit"><Pill status={m.payout.status} /></div>
                      {m.payout.status === 'NOT_ELIGIBLE' && m.payout.eligibilityReason && (
                        <span className="text-muted-foreground">{m.payout.eligibilityReason}</span>
                      )}
                      {m.payout.status === 'PAID' && (
                        <span>
                          Paid on {m.payout.paidOn}
                          {m.payout.evidenceFileId && (
                            <>
                              {' · '}
                              <a className="underline" href={`/api/files/${m.payout.evidenceFileId}`} target="_blank" rel="noreferrer">evidence</a>
                            </>
                          )}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>

              {showSchedule && (
                <>
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                    <span>Confirmed: <strong className="font-mono">{naira(m.totals.confirmed)}</strong></span>
                    <span>Outstanding now: <strong className="font-mono">{naira(m.totals.outstanding)}</strong></span>
                    <span>
                      Available wallet: <strong className="font-mono">{naira(m.availableWallet)}</strong>
                      {m.walletSummary.heldBalance > 0 ? ` (${naira(m.walletSummary.heldBalance)} held)` : ''}
                    </span>
                    {m.totals.overdueCount > 0 && <span className="text-error">{m.totals.overdueCount} overdue month(s)</span>}
                  </div>

                  {/* Mobile schedule list */}
                  <ul className="md:hidden divide-y divide-outline-variant/15 border border-outline-variant/15 rounded-lg overflow-hidden text-xs">
                    {m.periods.map((p) => {
                      const effectiveStatus = optimisticReviewPeriodIds.has(p.id) && !p.inReview ? 'IN_REVIEW' : p.status
                      const showShield = p.inReview || optimisticReviewPeriodIds.has(p.id)
                      return (
                        <li
                          key={p.id}
                          className={`p-3 flex flex-col gap-1.5 ${p.periodNumber === m.slotNumber ? 'bg-primary/5' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-primary">
                              Month {p.periodNumber}
                              {p.periodNumber === m.slotNumber && (
                                <span className="ml-1.5 text-[10px] font-medium text-secondary uppercase">payout</span>
                              )}
                              <span className="ml-2 font-normal text-muted-foreground">due {formatDate(p.dueDate)}</span>
                            </span>
                            <Pill status={effectiveStatus} />
                          </div>
                          <div className="grid grid-cols-3 gap-2 text-[11px] pt-1">
                            <div>
                              <span className="text-muted-foreground block">Due</span>
                              <span className="font-mono font-semibold">{naira(p.contributionDue)}</span>
                            </div>
                            <div>
                              <span className="text-muted-foreground block">Paid</span>
                              <span className="font-mono font-semibold">{naira(p.contributionPaid)}</span>
                            </div>
                            <div>
                              <span className="text-muted-foreground block">Penalty</span>
                              <span className="font-mono font-semibold">
                                {p.penaltyOutstanding > 0 ? naira(p.penaltyOutstanding) : '—'}
                              </span>
                            </div>
                          </div>
                          {showShield && (
                            <span className="text-[10px] text-amber-700">
                              {p.inReview ? 'Shielded while receipt is under review' : 'Submitting receipt — shielded while under review'}
                            </span>
                          )}
                        </li>
                      )
                    })}
                  </ul>

                  {/* Desktop schedule table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="text-muted-foreground text-left">
                        <tr>
                          <th className="py-1.5 pr-3">Month</th>
                          <th className="py-1.5 pr-3">Due</th>
                          <th className="py-1.5 pr-3">Contribution</th>
                          <th className="py-1.5 pr-3">Paid</th>
                          <th className="py-1.5 pr-3">Late penalty</th>
                          <th className="py-1.5 pr-3">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {m.periods.map((p) => (
                          <tr key={p.id} className={`border-t border-outline-variant/15 ${p.periodNumber === m.slotNumber ? 'bg-primary/5' : ''}`}>
                            <td className="py-1.5 pr-3 font-mono">
                              {p.periodNumber}
                              {p.periodNumber === m.slotNumber && <span className="ml-1 text-[10px] text-primary font-sans">payout</span>}
                            </td>
                            <td className="py-1.5 pr-3">{formatDate(p.dueDate)}</td>
                            <td className="py-1.5 pr-3 font-mono">{naira(p.contributionDue)}</td>
                            <td className="py-1.5 pr-3 font-mono">{naira(p.contributionPaid)}</td>
                            <td className="py-1.5 pr-3 font-mono">{p.penaltyOutstanding > 0 ? naira(p.penaltyOutstanding) : '—'}</td>
                            <td className="py-1.5 pr-3">
                              <div className="flex flex-col gap-0.5">
                                <Pill status={optimisticReviewPeriodIds.has(p.id) && !p.inReview ? 'IN_REVIEW' : p.status} />
                                {(p.inReview || optimisticReviewPeriodIds.has(p.id)) && (
                                  <span className="text-[10px] text-amber-700">
                                    {p.inReview ? 'Shielded while receipt is under review' : 'Submitting receipt — shielded while under review'}
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {m.payments && m.payments.length > 0 && (
                    <div className="flex flex-col gap-1 text-xs bg-surface-container rounded-lg p-3">
                      <span className="font-semibold text-primary">Confirmed payment breakdown</span>
                      {m.payments.map((pay) => (
                        <div key={pay.id} className="flex flex-wrap justify-between gap-2 text-muted-foreground font-mono">
                          <span>
                            {pay.paymentNumber} ({pay.source.toLowerCase()}) · value date {pay.valueDate}
                          </span>
                          <span>
                            Covered: Penalty {naira(pay.breakdown.penalty)} · Contribution {naira(pay.breakdown.contribution)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {m.status === 'ACTIVE' && (
                    <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
                      <Button size="sm" className="w-full sm:w-fit gap-1.5" onClick={() => setUploadFor(m)}>
                        <Upload className="w-4 h-4" /> Upload contribution receipt
                      </Button>
                      {m.availableWallet > 0 && nextOpenPeriod && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isPending}
                          className="w-full sm:w-fit gap-1.5"
                          onClick={() => setWalletConfirmFor(m)}
                        >
                          <Wallet className="w-4 h-4" />
                          Pay Month {nextOpenPeriod.periodNumber} from wallet (
                          {naira(describeWalletApplication(nextOpenPeriod.totalOutstanding, m.availableWallet).deducted)})
                        </Button>
                      )}
                    </div>
                  )}
                </>
              )}
              {!showSchedule && m.status === 'PENDING' && (
                <p className="text-xs text-muted-foreground">
                  {m.guarantee?.state === 'CONSENTED'
                    ? 'Your guarantor has consented. Waiting for an administrator to approve your application.'
                    : 'Waiting for your guarantor to consent.'}
                </p>
              )}
              {!showSchedule && m.status === 'APPROVED' && (
                <p className="text-xs text-muted-foreground">Approved. Your contribution schedule appears when the group is activated.</p>
              )}
            </div>
          )
        })}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-bold text-primary uppercase tracking-wide">Open groups</h2>
        {available.length === 0 ? (
          <p className="text-xs text-muted-foreground">No groups are open for applications right now.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {available.map((g) => (
              <div key={g.id} className="bg-surface-container-lowest border border-outline-variant/10 rounded-xl p-5 flex flex-col gap-2">
                <h3 className="font-bold text-primary">{g.title}</h3>
                {g.description && <p className="text-xs text-muted-foreground line-clamp-2">{g.description}</p>}
                <p className="text-xs">
                  {naira(g.contributionAmount)} monthly · {g.totalSlots} months · payout up to {naira(g.expectedPayout)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {g.availableSlots} of {g.totalSlots} slots open{g.startDate ? ` · starts ${g.startDate}` : ''}
                </p>
                <Link href={`/dashboard/${userId}/eajo/new?groupId=${g.id}`} className="mt-auto">
                  <Button size="sm" className="w-full gap-1.5">Choose a slot <ArrowRight className="w-4 h-4" /></Button>
                </Link>
              </div>
            ))}
          </div>
        )}
      </section>

      {uploadFor && (
        <UploadAjoReceiptDialog
          open={uploadFor !== null}
          onOpenChange={(o) => !o && setUploadFor(null)}
          userId={userId}
          eAjoMemberId={uploadFor.id}
          groupTitle={uploadFor.group.title}
          today={today}
          periods={uploadFor.periods.map((p) => ({
            id: p.id,
            periodNumber: p.periodNumber,
            dueDate: p.dueDate,
            totalOutstanding: p.totalOutstanding,
            penaltyOutstanding: p.penaltyOutstanding,
            inReview: p.inReview || optimisticReviewPeriodIds.has(p.id),
          }))}
          onOptimisticStart={(periodIds) =>
            setOptimisticReviewPeriodIds((prev) => {
              const next = new Set(prev)
              for (const id of periodIds) next.add(id)
              return next
            })
          }
          onOptimisticRevert={(periodIds) =>
            setOptimisticReviewPeriodIds((prev) => {
              const next = new Set(prev)
              for (const id of periodIds) next.delete(id)
              return next
            })
          }
        />
      )}

      {walletConfirmFor && (
        <WalletApplyConfirmDialog
          open
          onOpenChange={(o) => !o && setWalletConfirmFor(null)}
          needed={walletConfirmFor.periods.find((p) => p.totalOutstanding > 0)?.totalOutstanding ?? 0}
          available={walletConfirmFor.availableWallet}
          purpose={`Month ${walletConfirmFor.periods.find((p) => p.totalOutstanding > 0)?.periodNumber ?? ''} of ${walletConfirmFor.group.title}`}
          pending={isPending}
          onConfirm={() => payFromWallet(walletConfirmFor)}
        />
      )}
    </div>
  )
}
