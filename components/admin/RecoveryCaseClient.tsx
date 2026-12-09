'use client'

import React, { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { AlertTriangle, ArrowLeft, Gavel, PauseCircle, PlayCircle, ShieldAlert, Wallet } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { useStepUp } from '@/components/auth/StepUpDialog'
import {
  executeRecoveryAction,
  holdRecoveryCaseAction,
  issueFinalNoticeAction,
  releaseRecoveryHoldAction,
  waiveRecoveryPenaltiesAction,
  writeOffRecoveryCaseAction,
} from '@/models/recovery/actions'
import { GUARANTEE_USAGE_NOTICE } from '@/components/recovery/GuaranteeUsageRecords'
import type { RecoveryCaseDetail, RecoveryCaseListRow, SerializedWaterfallPlan } from '@/models/recovery/query'

const STATUS_LABELS: Record<string, { label: string; className: string }> = {
  ELIGIBLE: { label: 'Eligible', className: 'bg-warning-container/30 text-on-warning' },
  NOTICE_ISSUED: { label: 'Notice issued', className: 'bg-warning-container/30 text-on-warning' },
  READY_FOR_EXECUTION: { label: 'Ready for execution', className: 'bg-error-container/15 text-error' },
  ON_HOLD: { label: 'On hold', className: 'bg-muted text-muted-foreground' },
  EXECUTED: { label: 'Partly recovered', className: 'bg-error-container/15 text-error' },
  CLOSED_PAID: { label: 'Closed — paid', className: 'bg-success-container/30 text-on-success' },
  CLOSED_WAIVED: { label: 'Closed — waived', className: 'bg-success-container/30 text-on-success' },
  CLOSED_WRITTEN_OFF: { label: 'Closed — written off', className: 'bg-muted text-muted-foreground' },
}

const ACTION_LABELS: Record<string, string> = {
  OPENED: 'Case opened',
  REOPENED: 'Case reopened',
  NOTICE_ISSUED: 'Final notice issued',
  MARKED_READY: 'Notice period ended',
  HELD: 'Put on hold',
  HOLD_RELEASED: 'Hold released',
  PENALTIES_WAIVED: 'Penalties waived',
  EXECUTED: 'Recovery executed',
  CLOSED_PAID: 'Closed as paid',
  CLOSED_WAIVED: 'Closed as waived',
  WRITTEN_OFF: 'Written off',
}

function naira(v: string | number | null | undefined) {
  const n = Number(v ?? 0)
  return `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function RecoveryStatusBadge({ status }: { status: string }) {
  const s = STATUS_LABELS[status] ?? { label: status, className: 'bg-muted text-muted-foreground' }
  return <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${s.className}`}>{s.label}</span>
}

export function RecoveryQueueTable({ rows }: { rows: RecoveryCaseListRow[] }) {
  if (rows.length === 0) {
    return <Card className="p-6 text-sm text-muted-foreground text-center">No recovery cases in this list.</Card>
  }
  return (
    <>
      <div className="space-y-3 md:hidden">
        {rows.map((r) => (
          <Card key={r.id} className="p-3.5 space-y-2.5 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-primary truncate">{r.borrowerName}</div>
                {r.guarantorName && (
                  <div className="text-xs text-muted-foreground truncate">Guarantor: {r.guarantorName}</div>
                )}
              </div>
              <RecoveryStatusBadge status={r.status} />
            </div>
            <div className="text-xs text-muted-foreground">{r.label}</div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-2 border-t border-border/60 text-xs">
              <div>
                <div className="text-[11px] text-muted-foreground">Outstanding</div>
                <div className="font-semibold text-foreground">{naira(r.outstanding)}</div>
              </div>
              <div className="text-right">
                <div className="text-[11px] text-muted-foreground">Overdue</div>
                <div className="font-medium text-foreground">{r.daysPastDue} days · due {r.dueDate}</div>
              </div>
              {r.noticeDeadline && (
                <div className="col-span-2 text-muted-foreground">
                  Notice deadline: <span className="text-foreground">{r.noticeDeadline}</span>
                </div>
              )}
              {r.holdReason && (
                <div className="col-span-2 text-muted-foreground">Hold: {r.holdReason}</div>
              )}
            </div>
            <div className="pt-2 border-t border-border/60 flex justify-end">
              <Link href={`/admin/recovery/${r.id}`} className="text-xs font-semibold text-primary underline">
                Open case
              </Link>
            </div>
          </Card>
        ))}
      </div>

      <Card className="hidden md:block p-0 overflow-hidden">
        <ScrollableTable>
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="text-left p-3">Member</th>
                <th className="text-left p-3">Obligation</th>
                <th className="text-left p-3">Due date</th>
                <th className="text-right p-3">Days overdue</th>
                <th className="text-right p-3">Outstanding</th>
                <th className="text-left p-3">Status</th>
                <th className="text-left p-3">Notice deadline</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="p-3">
                    <div className="font-semibold text-primary">{r.borrowerName}</div>
                    {r.guarantorName && <div className="text-xs text-muted-foreground">Guarantor: {r.guarantorName}</div>}
                  </td>
                  <td className="p-3">{r.label}</td>
                  <td className="p-3">{r.dueDate}</td>
                  <td className="p-3 text-right">{r.daysPastDue}</td>
                  <td className="p-3 text-right font-semibold">{naira(r.outstanding)}</td>
                  <td className="p-3">
                    <RecoveryStatusBadge status={r.status} />
                    {r.holdReason && <div className="text-xs text-muted-foreground mt-1">{r.holdReason}</div>}
                  </td>
                  <td className="p-3">{r.noticeDeadline ?? '—'}</td>
                  <td className="p-3 text-right">
                    <Link href={`/admin/recovery/${r.id}`} className="text-xs font-semibold text-primary underline">
                      Open
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTable>
      </Card>
    </>
  )
}

/** Compact list for the admin loan and e-ajo pages. */
export function RecoveryCasesPanel({
  cases,
}: {
  cases: Array<{ id: string; status: string; label: string; borrowerName: string; dueDate: string; outstanding: string; noticeDeadline: string | null }>
}) {
  if (cases.length === 0) return null
  return (
    <Card className="p-4 space-y-2 border-error-container/40">
      <div className="flex items-center gap-2 text-sm font-bold text-primary">
        <ShieldAlert className="w-4 h-4 text-error" /> Recovery cases
      </div>
      <ul className="divide-y divide-border text-sm">
        {cases.map((c) => (
          <li key={c.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
            <span>
              {c.borrowerName} — {c.label} (due {c.dueDate}) · {naira(c.outstanding)} outstanding
              {c.noticeDeadline ? ` · notice deadline ${c.noticeDeadline}` : ''}
            </span>
            <span className="flex items-center gap-2">
              <RecoveryStatusBadge status={c.status} />
              <Link href={`/admin/recovery/${c.id}`} className="text-xs font-semibold text-primary underline">
                Open case
              </Link>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function Row({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-4 py-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={strong ? 'font-bold text-primary' : 'font-medium'}>{value}</span>
    </div>
  )
}

function PlanTable({ plan, title }: { plan: SerializedWaterfallPlan; title: string }) {
  return (
    <div className="rounded-lg border border-border p-3 space-y-1">
      <div className="text-xs font-bold uppercase text-muted-foreground">{title}</div>
      <Row label="1. Wallet credit" value={naira(plan.wallet)} />
      <Row label="2. Member's own savings" value={naira(plan.ownSavings)} />
      <Row label="3. Guarantor's savings" value={naira(plan.guarantor)} />
      <Row label="Total recovered" value={naira(plan.total)} strong />
      <Row
        label="Applied to"
        value={`penalties ${naira(plan.applied.penalty)} · interest ${naira(plan.applied.interest)} · principal ${naira(plan.applied.principal)}`}
      />
      <Row label="Still due afterwards" value={naira(plan.residualTotal)} />
    </div>
  )
}

export function RecoveryCaseClient({ data }: { data: RecoveryCaseDetail }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const { withStepUp, stepUpDialog } = useStepUp()
  const [holdReason, setHoldReason] = useState('')
  const [holdUntil, setHoldUntil] = useState('')
  const [waiveReason, setWaiveReason] = useState('')
  const [waiveAmount, setWaiveAmount] = useState('')
  const [confirmGuarantor, setConfirmGuarantor] = useState(false)
  const [confirmExecution, setConfirmExecution] = useState(false)
  const [writeOffReason, setWriteOffReason] = useState('')
  const [confirmWriteOff, setConfirmWriteOff] = useState(false)

  const isOpen = ['ELIGIBLE', 'NOTICE_ISSUED', 'READY_FOR_EXECUTION', 'ON_HOLD', 'EXECUTED'].includes(data.status)
  const executable = ['READY_FOR_EXECUTION', 'EXECUTED'].includes(data.status)
  const preview = data.preview
  const guarantorStageAvailable = Boolean(preview && Number(preview.withGuarantor.guarantor) > 0)
  const chosenPlan = preview ? (confirmGuarantor ? preview.withGuarantor : preview.withoutGuarantor) : null
  // The preview brings penalties up to yesterday (as an execution today would); prefer its figures.
  const due = preview?.due ?? data.due

  const run = <T extends { success: boolean; error?: string }>(fn: () => Promise<T>, ok: string, after?: () => void) =>
    startTransition(async () => {
      const res = await fn()
      if (res.success) {
        toast.success(ok)
        after?.()
        router.refresh()
      } else {
        toast.error(res.error ?? 'Something went wrong.')
      }
    })

  return (
    <div className="container mx-auto py-6 space-y-5">
      {stepUpDialog}
      <Link href="/admin/recovery" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary">
        <ArrowLeft className="w-3.5 h-3.5" /> All recovery cases
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-primary">
            {data.label} — {data.borrower.name}
          </h1>
          <p className="text-sm text-muted-foreground">
            Due {data.dueDate} · {data.daysPastDue} days overdue
            {data.productHref && (
              <>
                {' · '}
                <Link href={data.productHref} className="underline">
                  View {data.obligationType === 'LOAN_INSTALMENT' ? 'loan' : 'e-ajo group'}
                </Link>
              </>
            )}
          </p>
        </div>
        <RecoveryStatusBadge status={data.status} />
      </div>

      {data.inReview.length > 0 && (
        <div className="flex gap-2 items-start rounded-lg border border-warning-container bg-warning-container/20 p-3 text-sm">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            A receipt for this obligation is waiting for review ({data.inReview.map((r) => `${r.submissionNumber}, ${naira(r.claimedAmount)} paid ${r.paidOn}`).join('; ')}). The case is paused until it is reviewed.
          </span>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="p-4 space-y-1">
          <div className="text-sm font-bold text-primary mb-1">Amount due now</div>
          {due ? (
            <>
              <Row label="Penalties" value={naira(due.penalty)} />
              <Row label="Interest" value={naira(due.interest)} />
              <Row label={data.obligationType === 'LOAN_INSTALMENT' ? 'Principal' : 'Contribution'} value={naira(due.principal)} />
              <Row label="Total" value={naira(due.total)} strong />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">The obligation could not be loaded.</p>
          )}
          <Row label="Recovered so far" value={naira(data.totalRecovered)} />
        </Card>
        <Card className="p-4 space-y-1">
          <div className="text-sm font-bold text-primary mb-1">Final notice</div>
          <Row label="Issued" value={data.notice.issuedAt ? new Date(data.notice.issuedAt).toLocaleString('en-NG') : 'Not yet'} />
          <Row label="Deadline" value={data.notice.deadline ?? '—'} />
          <Row label="Amount in notice" value={data.notice.amountDue ? naira(data.notice.amountDue) : '—'} />
          {data.status === 'ON_HOLD' && (
            <>
              <Row label="On hold because" value={data.hold.reason ?? '—'} />
              <Row label="Hold until" value={data.hold.until ?? 'Until released'} />
            </>
          )}
          {data.closureReason && <Row label="Closed" value={data.closureReason} />}
        </Card>
        <Card className="p-4 space-y-1">
          <div className="text-sm font-bold text-primary mb-1">Guarantor</div>
          {data.guarantor ? (
            <>
              <Row label="Name" value={data.guarantor.name} />
              <Row label="Reserved for this obligation" value={data.reservation ? naira(data.reservation.reservedAmount) : '—'} />
              <Row label="Consented" value={data.reservation ? naira(data.reservation.consentedAmount) : '—'} />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No guarantor reservation is attached.</p>
          )}
        </Card>
      </div>

      {preview && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-primary">
            <Wallet className="w-4 h-4" /> Waterfall preview (as of {preview.asOf}, attempt {preview.nextAttemptNumber})
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <PlanTable plan={preview.withoutGuarantor} title="Without the guarantor stage" />
            <PlanTable plan={preview.withGuarantor} title="With the guarantor stage confirmed" />
          </div>
          <div className="text-xs text-muted-foreground space-y-0.5">
            <div>Wallet available: {naira(preview.availability.walletAvailable)} · own savings available: {naira(preview.availability.ownSavingsAvailable)}</div>
            {preview.availability.ownSavingsNote && <div>{preview.availability.ownSavingsNote}</div>}
            {preview.availability.guarantorName && (
              <div>
                Guarantor {preview.availability.guarantorName}: reservation {naira(preview.availability.reservedAmount)}, usable {naira(preview.availability.guarantorAvailable)}
              </div>
            )}
            {preview.availability.guarantorNote && <div>{preview.availability.guarantorNote}</div>}
            <div>Savings taken from a plan before its maturity lose their accrued interest, as on an early withdrawal.</div>
          </div>
        </Card>
      )}
      {data.previewError && <p className="text-xs text-error">Preview unavailable: {data.previewError}</p>}

      {isOpen && (
        <div className="grid gap-4 md:grid-cols-2">
          {data.permissions.canManage && data.status === 'ELIGIBLE' && (
            <Card className="p-4 space-y-2">
              <div className="flex items-center gap-2 text-sm font-bold text-primary">
                <Gavel className="w-4 h-4" /> Issue the final notice
              </div>
              <p className="text-xs text-muted-foreground">
                The member (and the guarantor, if their savings may be used) is told the amount due, the deadline and what will be recovered from whom.
              </p>
              <Button
                disabled={pending || data.inReview.length > 0}
                onClick={() => run(() => issueFinalNoticeAction(data.id), 'Final notice issued.')}
              >
                Issue final notice
              </Button>
            </Card>
          )}

          {data.permissions.canExecute && executable && preview && chosenPlan && (
            <Card className="p-4 space-y-3 border-error-container/50">
              <div className="flex items-center gap-2 text-sm font-bold text-primary">
                <PlayCircle className="w-4 h-4" /> Approve recovery (attempt {preview.nextAttemptNumber})
              </div>
              {data.permissions.issuedNotice && (
                <p className="text-xs text-warning">
                  You issued the final notice. Another authorised staff member must approve the execution, unless you are the only one.
                </p>
              )}
              {guarantorStageAvailable && (
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={confirmGuarantor}
                    onChange={(e) => setConfirmGuarantor(e.target.checked)}
                  />
                  <span>
                    I confirm the guarantor stage: take up to {naira(preview.withGuarantor.guarantor)} from{' '}
                    {preview.availability.guarantorName ?? 'the guarantor'}&apos;s reserved savings, because the member&apos;s wallet and savings are exhausted.
                  </span>
                </label>
              )}
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={confirmExecution} onChange={(e) => setConfirmExecution(e.target.checked)} />
                <span>
                  Recover {naira(chosenPlan.total)} now ({naira(chosenPlan.wallet)} wallet, {naira(chosenPlan.ownSavings)} savings,{' '}
                  {naira(chosenPlan.guarantor)} guarantor). {naira(chosenPlan.residualTotal)} stays due.
                </span>
              </label>
              <Button
                variant="destructive"
                disabled={pending || !confirmExecution || Number(chosenPlan.total) <= 0 || data.inReview.length > 0}
                onClick={() =>
                  run(
                    () =>
                      withStepUp(() =>
                        executeRecoveryAction({
                          caseId: data.id,
                          attemptNumber: preview.nextAttemptNumber,
                          confirmGuarantorStage: confirmGuarantor,
                          expected: {
                            wallet: chosenPlan.wallet,
                            ownSavings: chosenPlan.ownSavings,
                            guarantor: chosenPlan.guarantor,
                          },
                        }),
                      ),
                    'Recovery executed.',
                    () => {
                      setConfirmExecution(false)
                      setConfirmGuarantor(false)
                    },
                  )
                }
              >
                Approve and execute
              </Button>
            </Card>
          )}

          {data.permissions.canManage && data.status !== 'ON_HOLD' && (
            <Card className="p-4 space-y-2">
              <div className="flex items-center gap-2 text-sm font-bold text-primary">
                <PauseCircle className="w-4 h-4" /> Put on hold
              </div>
              <Label htmlFor="hold-reason">Reason</Label>
              <Textarea id="hold-reason" value={holdReason} onChange={(e) => setHoldReason(e.target.value)} rows={2} />
              <Label htmlFor="hold-until">Until (optional)</Label>
              <Input id="hold-until" type="date" value={holdUntil} onChange={(e) => setHoldUntil(e.target.value)} />
              <Button
                variant="outline"
                disabled={pending || holdReason.trim().length < 3}
                onClick={() =>
                  run(
                    () => holdRecoveryCaseAction({ caseId: data.id, reason: holdReason, holdUntil }),
                    'Case put on hold.',
                    () => {
                      setHoldReason('')
                      setHoldUntil('')
                    },
                  )
                }
              >
                Hold case
              </Button>
            </Card>
          )}

          {data.permissions.canManage && data.status === 'ON_HOLD' && (
            <Card className="p-4 space-y-2">
              <div className="text-sm font-bold text-primary">Release the hold</div>
              <p className="text-xs text-muted-foreground">The case returns to {data.statusBeforeHold ? STATUS_LABELS[data.statusBeforeHold]?.label : 'its previous state'}.</p>
              <Button variant="outline" disabled={pending} onClick={() => run(() => releaseRecoveryHoldAction(data.id), 'Hold released.')}>
                Release hold
              </Button>
            </Card>
          )}

          {data.permissions.canWaive && due && Number(due.penalty) > 0 && (
            <Card className="p-4 space-y-2">
              <div className="text-sm font-bold text-primary">Waive penalties</div>
              <p className="text-xs text-muted-foreground">
                Outstanding penalties: {naira(due.penalty)}. Leave the amount empty to waive all of them. A waiver is recorded, never deleted.
              </p>
              <Label htmlFor="waive-amount">Amount (optional)</Label>
              <Input id="waive-amount" inputMode="decimal" value={waiveAmount} onChange={(e) => setWaiveAmount(e.target.value)} />
              <Label htmlFor="waive-reason">Reason</Label>
              <Textarea id="waive-reason" value={waiveReason} onChange={(e) => setWaiveReason(e.target.value)} rows={2} />
              <Button
                variant="outline"
                disabled={pending || waiveReason.trim().length < 3}
                onClick={() =>
                  run(
                    () => waiveRecoveryPenaltiesAction({ caseId: data.id, reason: waiveReason, amount: waiveAmount }),
                    'Penalties waived.',
                    () => {
                      setWaiveAmount('')
                      setWaiveReason('')
                    },
                  )
                }
              >
                Waive
              </Button>
            </Card>
          )}

          {data.permissions.isOwner && (
            <Card className="p-4 space-y-2">
              <div className="text-sm font-bold text-primary">Write off (owner only)</div>
              <p className="text-xs text-muted-foreground">
                Everything still due on this {data.obligationType === 'LOAN_INSTALMENT' ? 'instalment' : 'contribution'}
                {due ? ` (${naira(due.total)})` : ''} stops being owed and is booked as bad debt. Penalties stop from today.
                {data.obligationType === 'EAJO_PERIOD' ? ' E-ajo arrears can only be written off after the payout.' : ''}
              </p>
              <Label htmlFor="writeoff-reason">Reason</Label>
              <Textarea id="writeoff-reason" value={writeOffReason} onChange={(e) => setWriteOffReason(e.target.value)} rows={2} />
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={confirmWriteOff} onChange={(e) => setConfirmWriteOff(e.target.checked)} />
                <span>I understand this closes the case and cannot be undone here.</span>
              </label>
              <Button
                variant="destructive"
                disabled={pending || !confirmWriteOff || writeOffReason.trim().length < 3 || data.inReview.length > 0}
                onClick={() =>
                  run(
                    () => withStepUp(() => writeOffRecoveryCaseAction({ caseId: data.id, reason: writeOffReason })),
                    'Debt written off.',
                    () => {
                      setWriteOffReason('')
                      setConfirmWriteOff(false)
                    },
                  )
                }
              >
                Write off
              </Button>
            </Card>
          )}
        </div>
      )}

      {data.guarantorUsage.length > 0 && (
        <Card className="p-4 space-y-2">
          <div className="text-sm font-bold text-primary">Guarantor savings used</div>
          <ul className="text-sm space-y-1">
            {data.guarantorUsage.map((u) => (
              <li key={u.id}>
                {u.usedOn}: {naira(u.amount)} from {u.guarantorName}&apos;s savings (attempt {u.attemptNumber ?? '—'})
                {u.reversed ? ' — reversed' : ''}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{GUARANTEE_USAGE_NOTICE}</p>
        </Card>
      )}

      <Card className="p-4 space-y-2">
        <div className="text-sm font-bold text-primary">Payments on this obligation</div>
        {data.payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payments yet.</p>
        ) : (
          <ScrollableTable>
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="text-left py-1 pr-3 whitespace-nowrap">Payment</th>
                  <th className="text-left py-1 pr-3 whitespace-nowrap">Source</th>
                  <th className="text-left py-1 pr-3 whitespace-nowrap">Value date</th>
                  <th className="text-left py-1 pr-3 whitespace-nowrap">Component</th>
                  <th className="text-right py-1 whitespace-nowrap">Amount</th>
                  <th className="text-left py-1 pl-3 whitespace-nowrap">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.payments.map((p) => (
                  <tr key={p.id} className="border-t border-border">
                    <td className="py-1 pr-3 whitespace-nowrap">{p.paymentNumber}</td>
                    <td className="py-1 pr-3 whitespace-nowrap">{p.source}</td>
                    <td className="py-1 pr-3 whitespace-nowrap">{p.valueDate}</td>
                    <td className="py-1 pr-3 whitespace-nowrap">{p.componentType}</td>
                    <td className="py-1 text-right whitespace-nowrap">{naira(p.amount)}</td>
                    <td className="py-1 pl-3 whitespace-nowrap">{p.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        )}
      </Card>

      <Card className="p-4 space-y-2">
        <div className="text-sm font-bold text-primary">Case history</div>
        <ol className="space-y-2 text-sm">
          {data.history.map((h) => (
            <li key={h.id} className="border-l-2 border-border pl-3">
              <div className="font-semibold">
                {ACTION_LABELS[h.type] ?? h.type}
                {h.attemptNumber ? ` (attempt ${h.attemptNumber})` : ''}
                {h.amount ? ` · ${naira(h.amount)}` : ''}
              </div>
              <div className="text-xs text-muted-foreground">
                {new Date(h.createdAt).toLocaleString('en-NG')} · {h.actorName}
                {h.isSingleOperator ? ' · single operator' : ''}
                {h.reason ? ` · ${h.reason}` : ''}
              </div>
            </li>
          ))}
        </ol>
      </Card>
    </div>
  )
}
