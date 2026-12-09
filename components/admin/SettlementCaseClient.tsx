'use client'

import React, { useEffect, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { AlertTriangle, ArrowLeft, FileText, Lock, Phone, Users } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { displayNextOfKinValue, isUnspecifiedNextOfKinValue } from '@/lib/domain/next-of-kin'
import { Textarea } from '@/components/ui/textarea'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { useStepUp } from '@/components/auth/StepUpDialog'
import {
  addSettlementContactAction,
  addSettlementPayeeAction,
  approveSettlementAction,
  cancelSettlementCaseAction,
  closeSettlementCaseAction,
  computeSettlementAction,
  markAwaitingClaimAction,
  openSettlementCaseAction,
  recordSettlementPayeePaidAction,
  removeSettlementPayeeAction,
  searchMembersForSettlementAction,
  startSettlementPayoutsAction,
  uploadSettlementDocumentAction,
  listSettlementBanksAction,
} from '@/models/settlements/actions'
import type { SettlementCaseView, SettlementListRow } from '@/models/settlements/query'

const STATUS: Record<string, { label: string; className: string }> = {
  OPEN: { label: 'Open', className: 'bg-warning-container/30 text-on-warning' },
  AWAITING_CLAIM: { label: 'Awaiting claim', className: 'bg-warning-container/30 text-on-warning' },
  COMPUTED: { label: 'Figures computed', className: 'bg-primary/10 text-primary' },
  APPROVED: { label: 'Approved', className: 'bg-primary/10 text-primary' },
  PAYING: { label: 'Paying', className: 'bg-primary/10 text-primary' },
  CLOSED: { label: 'Closed', className: 'bg-success-container/30 text-on-success' },
  CANCELLED: { label: 'Cancelled', className: 'bg-muted text-muted-foreground' },
}
const TYPE_LABEL: Record<string, string> = { DECEASED: 'Death', EXIT: 'Exit', OTHER: 'Other' }
const METHODS = ['PHONE', 'IN_PERSON', 'EMAIL', 'SMS', 'LETTER', 'OTHER']
const RELATIONSHIPS = [
  'SPOUSE', 'SIBLING', 'PARENT', 'CHILD', 'FRIEND', 'COLLEAGUE', 'NEIGHBOR', 'ACQUAINTANCE', 'RELATIVE', 'EMPLOYER', 'EMPLOYEE', 'OTHER',
]
const DOCUMENT_KINDS = ['DEATH_CERTIFICATE', 'EXIT_LETTER', 'ID_DOCUMENT', 'LETTER_OF_ADMINISTRATION', 'AFFIDAVIT', 'OTHER']

const selectClass = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm'

function naira(v: string | number | null | undefined) {
  const n = Number(v ?? 0)
  return `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
function words(v: string) {
  return v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, ' ')
}
function today() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })
}

export function SettlementStatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, className: 'bg-muted text-muted-foreground' }
  return <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${s.className}`}>{s.label}</span>
}

function Row({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 text-sm ${strong ? 'font-semibold' : ''}`}>
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  )
}

function useRun() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const run = <T extends { success: boolean; error?: string }>(fn: () => Promise<T>, ok: string, after?: (res: T) => void) =>
    startTransition(async () => {
      const res = await fn()
      if (res.success) {
        toast.success(ok)
        after?.(res)
        router.refresh()
      } else {
        toast.error(res.error ?? 'Something went wrong.')
      }
    })
  return { pending, run }
}

// =============================================================================================
// Queue
// =============================================================================================

export function SettlementQueueTable({ rows }: { rows: SettlementListRow[] }) {
  if (rows.length === 0) return <Card className="p-6 text-sm text-muted-foreground">No settlement cases here.</Card>
  return (
    <>
      <div className="space-y-3 md:hidden">
        {rows.map((r) => (
          <Card key={r.id} className="p-3.5 space-y-2 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <Link href={`/admin/settlements/${r.id}`} className="font-semibold text-primary underline">
                  {r.caseNumber}
                </Link>
                <div className="text-xs text-foreground mt-0.5 truncate">
                  {r.member.name}
                  {r.member.membershipNumber && (
                    <span className="text-muted-foreground"> · {r.member.membershipNumber}</span>
                  )}
                </div>
              </div>
              <SettlementStatusBadge status={r.status} />
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 pt-2 border-t border-border/60 text-xs">
              <div>
                <div className="text-[11px] text-muted-foreground">Type & event</div>
                <div className="font-medium text-foreground">
                  {TYPE_LABEL[r.type] ?? r.type} · {r.eventDate}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[11px] text-muted-foreground">Net payable</div>
                <div className="font-semibold text-foreground">{r.netAmount ? naira(r.netAmount) : '—'}</div>
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Card className="hidden md:block overflow-hidden">
        <ScrollableTable>
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground border-b">
              <tr>
                <th className="text-left p-3">Case</th>
                <th className="text-left p-3">Member</th>
                <th className="text-left p-3">Type</th>
                <th className="text-left p-3">Event date</th>
                <th className="text-left p-3">Status</th>
                <th className="text-right p-3">Net payable</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b last:border-0 hover:bg-muted/40">
                  <td className="p-3">
                    <Link href={`/admin/settlements/${r.id}`} className="font-semibold text-primary underline">
                      {r.caseNumber}
                    </Link>
                  </td>
                  <td className="p-3">
                    {r.member.name}
                    {r.member.membershipNumber && <span className="text-xs text-muted-foreground"> · {r.member.membershipNumber}</span>}
                  </td>
                  <td className="p-3">{TYPE_LABEL[r.type] ?? r.type}</td>
                  <td className="p-3">{r.eventDate}</td>
                  <td className="p-3">
                    <SettlementStatusBadge status={r.status} />
                  </td>
                  <td className="p-3 text-right">{r.netAmount ? naira(r.netAmount) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTable>
      </Card>
    </>
  )
}

export function OpenSettlementCaseForm() {
  const router = useRouter()
  const { withStepUp, stepUpDialog } = useStepUp()
  const { pending, run } = useRun()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Array<{ id: string; name: string; membershipNumber: string | null; existingCase: string | null }>>([])
  const [member, setMember] = useState<{ id: string; name: string } | null>(null)
  const [type, setType] = useState('DECEASED')
  const [eventDate, setEventDate] = useState('')
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [confirm, setConfirm] = useState(false)

  const search = async () => {
    const res = await searchMembersForSettlementAction(query)
    if (res.success) setResults(res.data)
    else toast.error(res.error ?? 'Search failed.')
  }

  return (
    <Card className="p-4 space-y-3">
      {stepUpDialog}
      <div className="text-sm font-bold text-primary">Open a settlement case</div>
      <p className="text-xs text-muted-foreground">
        Opening a case freezes the member&apos;s account at once: they cannot sign in, open products or withdraw, and open
        wallet withdrawals are rejected. Late penalties stop from the date of death or exit.
      </p>
      {!member ? (
        <div className="space-y-2">
          <div className="flex gap-2">
            <Input
              aria-label="Search for a member by name, email or membership number"
              title="Search for a member by name, email or membership number"
              placeholder="Search member or ID…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button type="button" variant="outline" onClick={search} disabled={query.trim().length < 2}>
              Search
            </Button>
          </div>
          {results.map((m) => (
            <div key={m.id} className="flex items-center justify-between gap-2 border rounded-md p-2 text-sm">
              <span>
                {m.name} {m.membershipNumber && <span className="text-muted-foreground">· {m.membershipNumber}</span>}
              </span>
              {m.existingCase ? (
                <span className="text-xs text-muted-foreground">Case {m.existingCase}</span>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setMember({ id: m.id, name: m.name })}>
                  Choose
                </Button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <Row label="Member" value={<span>{member.name} <button className="underline text-xs" onClick={() => setMember(null)}>change</button></span>} />
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label>Type</Label>
              <select className={selectClass} value={type} onChange={(e) => setType(e.target.value)}>
                <option value="DECEASED">Death</option>
                <option value="EXIT">Exit from the cooperative</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
            <div>
              <Label>Date of death / exit</Label>
              <Input type="date" max={today()} value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
            </div>
          </div>
          <div>
            <Label>Reason (how the cooperative learned of it)</Label>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div>
            <Label>Notes (optional)</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-1" />
            I understand this freezes {member.name}&apos;s account now.
          </label>
          <Button
            disabled={pending || !confirm || !eventDate || reason.trim().length < 3}
            onClick={() =>
              run(
                () => withStepUp(() => openSettlementCaseAction({ memberId: member.id, type: type as 'DECEASED', eventDate, reason, notes })),
                'Settlement case opened.',
                (res) => {
                  if ('data' in res && res.data) router.push(`/admin/settlements/${(res.data as { id: string }).id}`)
                },
              )
            }
          >
            Open case and freeze account
          </Button>
        </div>
      )}
    </Card>
  )
}

// =============================================================================================
// Case page
// =============================================================================================

export function SettlementCaseClient({ data }: { data: SettlementCaseView }) {
  const { withStepUp, stepUpDialog } = useStepUp()
  const { pending, run } = useRun()
  const s = data.summary
  const computable = ['OPEN', 'AWAITING_CLAIM', 'COMPUTED'].includes(data.status)
  const payeesEditable = ['OPEN', 'AWAITING_CLAIM', 'COMPUTED', 'APPROVED'].includes(data.status)

  const [cancelReason, setCancelReason] = useState('')
  const [approveConfirm, setApproveConfirm] = useState(false)
  const [closeNote, setCloseNote] = useState('')

  return (
    <div className="container mx-auto py-6 space-y-5">
      {stepUpDialog}
      <Link href="/admin/settlements" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary">
        <ArrowLeft className="w-3.5 h-3.5" /> All settlement cases
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-primary">
            {data.caseNumber} — {data.member.name}
          </h1>
          <p className="text-sm text-muted-foreground">
            {TYPE_LABEL[data.type]} on {data.eventDate} · opened by {data.openedByName} on {data.openedAt.slice(0, 10)}
            {data.member.membershipNumber && ` · member ${data.member.membershipNumber}`} ·{' '}
            <Link href={`/admin/members/${data.member.id}`} className="underline">
              member record
            </Link>
          </p>
        </div>
        <SettlementStatusBadge status={data.status} />
      </div>

      <div className="flex gap-2 items-start rounded-lg border bg-muted/40 p-3 text-sm">
        <Lock className="w-4 h-4 mt-0.5 shrink-0" />
        <span>
          The account is {data.member.isActive ? 'active' : `frozen (${(data.member.deactivationReason ?? 'deactivated').toLowerCase()})`}. No late
          penalty accrues on or after {data.eventDate}. Reason: {data.reason}
          {data.notes ? ` — ${data.notes}` : ''}
        </span>
      </div>

      {data.status === 'CANCELLED' && (
        <Card className="p-4 text-sm">
          Cancelled by {data.cancelledByName} on {data.cancelledAt?.slice(0, 10)}: {data.cancelReason}
        </Card>
      )}

      {/* ---------------- figures ---------------- */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-bold text-primary">Settlement figures</div>
          <div className="flex gap-2">
            {data.status === 'OPEN' && (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => markAwaitingClaimAction({ caseId: data.id }), 'Marked as waiting for the claim.')}>
                Waiting for claim documents
              </Button>
            )}
            {computable && (
              <Button size="sm" disabled={pending} onClick={() => run(() => computeSettlementAction({ caseId: data.id }), 'Figures computed.')}>
                {s ? 'Recompute' : 'Compute figures'}
              </Button>
            )}
          </div>
        </div>
        {!s ? (
          <p className="text-sm text-muted-foreground">Not computed yet. Computing moves no money.</p>
        ) : (
          <SummaryView summary={s} />
        )}
        {s && data.status === 'COMPUTED' && s.blockers.length > 0 && (
          <div className="flex gap-2 items-start rounded-lg border border-warning-container bg-warning-container/20 p-3 text-sm">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <ul className="list-disc pl-4 space-y-1">
              {s.blockers.map((b) => (
                <li key={b.code + b.message}>{b.message}</li>
              ))}
            </ul>
          </div>
        )}
        {data.computedAt && (
          <p className="text-xs text-muted-foreground">
            Computed by {data.computedByName} on {data.computedAt.slice(0, 10)}
            {data.approvedAt && ` · approved by ${data.approvedByName} on ${data.approvedAt.slice(0, 10)} (net ${naira(data.netAmount)})`}
          </p>
        )}
        {data.status === 'COMPUTED' && s && s.blockers.length === 0 && (
          data.viewer.isOwner ? (
            <div className="space-y-2 border-t pt-3">
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={approveConfirm} onChange={(e) => setApproveConfirm(e.target.checked)} className="mt-1" />
                I approve these figures. Savings and e-ajo contributions go to the wallet, the wallet pays {naira(s.appliedToObligations)} of
                obligations, and {naira(s.netPayable)} becomes payable to the payees.
              </label>
              <Button
                disabled={pending || !approveConfirm}
                onClick={() => run(() => withStepUp(() => approveSettlementAction({ caseId: data.id, expectedNet: s.netPayable })), 'Settlement approved.')}
              >
                Approve figures
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground border-t pt-3">Waiting for the owner to approve the figures.</p>
          )
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <NextOfKinCard data={data} />
        <ContactLogCard data={data} open={data.status !== 'CANCELLED'} />
      </div>

      <PayeesCard data={data} editable={payeesEditable} withStepUp={withStepUp} />
      <DocumentsCard data={data} open={data.status !== 'CANCELLED'} />

      {/* ---------------- close / cancel ---------------- */}
      {['APPROVED', 'PAYING'].includes(data.status) && (
        <Card className="p-4 space-y-2">
          <div className="text-sm font-bold text-primary">Close the case</div>
          {data.closingBlockers.length > 0 ? (
            <ul className="list-disc pl-4 text-sm space-y-1">
              {data.closingBlockers.map((b) => (
                <li key={b.code}>{b.message}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Everything is paid and cleared. The account stays deactivated after closing.</p>
          )}
          <Textarea placeholder="Closing note (optional)" value={closeNote} onChange={(e) => setCloseNote(e.target.value)} />
          <Button disabled={pending || data.closingBlockers.length > 0} onClick={() => run(() => closeSettlementCaseAction({ caseId: data.id, note: closeNote }), 'Case closed.')}>
            Close case
          </Button>
        </Card>
      )}
      {data.status === 'CLOSED' && (
        <Card className="p-4 text-sm">
          Closed by {data.closedByName} on {data.closedAt?.slice(0, 10)}
          {data.closeNote ? `: ${data.closeNote}` : '.'}
        </Card>
      )}
      {computable && data.viewer.isOwner && (
        <Card className="p-4 space-y-2">
          <div className="text-sm font-bold text-primary">Cancel the case (opened in error)</div>
          <p className="text-xs text-muted-foreground">Restores the account as it was before the case and lets late penalties catch up.</p>
          <Textarea placeholder="Reason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
          <Button
            variant="destructive"
            disabled={pending || cancelReason.trim().length < 3}
            onClick={() => run(() => withStepUp(() => cancelSettlementCaseAction({ caseId: data.id, reason: cancelReason })), 'Case cancelled.')}
          >
            Cancel case
          </Button>
        </Card>
      )}
    </div>
  )
}

function SummaryView({ summary: s }: { summary: NonNullable<SettlementCaseView['summary']> }) {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <div className="space-y-1">
        <div className="text-xs font-semibold uppercase text-muted-foreground">Money held for the member</div>
        <Row label="Savings principal" value={naira(s.savingsPrincipal)} />
        <Row label={`Savings interest to ${s.eventDate}`} value={naira(s.savingsInterest)} />
        <Row label="Wallet (available)" value={naira(s.wallet.available)} />
        <Row label="E-ajo contributions returned" value={naira(s.eajoRefunds)} />
        <Row label="Total" value={naira(s.fundsTotal)} strong />
      </div>
      <div className="space-y-1">
        <div className="text-xs font-semibold uppercase text-muted-foreground">Owed by the member</div>
        {s.loans.map((l) => (
          <Row
            key={l.loanId}
            label={`Loan ${l.loanId.slice(0, 8)}${l.guarantorName ? ` (guarantor ${l.guarantorName})` : ''}`}
            value={`${naira(l.total)}`}
          />
        ))}
        {s.eajo
          .filter((e) => e.action === 'PAY')
          .map((e) => (
            <Row key={e.eajoMemberId} label={`E-ajo ${e.groupName} (after payout)`} value={naira(e.outstanding)} />
          ))}
        {s.fees.map((f) => (
          <Row key={f.feeId} label={`Fee (${words(f.feeType)})`} value={naira(f.outstanding)} />
        ))}
        <Row label="Total" value={naira(s.obligationsTotal)} strong />
      </div>
      <div className="space-y-1">
        <div className="text-xs font-semibold uppercase text-muted-foreground">Result</div>
        <Row label="Paid from the member's money" value={naira(s.appliedToObligations)} />
        <Row label="Net payable to payees" value={naira(s.netPayable)} strong />
        <Row label="Still owed (shortfall)" value={naira(s.shortfall)} />
        {Number(s.shortfall) > 0 && (
          <p className="text-xs text-muted-foreground">
            A shortfall stays an obligation: it follows recovery cases (the guarantor stage needs the owner) or the owner writes it off.
          </p>
        )}
      </div>
      {s.guaranteesGiven.length > 0 && (
        <div className="md:col-span-3 text-sm">
          <div className="text-xs font-semibold uppercase text-muted-foreground">Guarantees the member gives</div>
          {s.guaranteesGiven.map((g) => (
            <Row key={g.reservationId} label={`${words(g.type)} of ${g.borrowerName} (${words(g.state)})`} value={naira(g.amount)} />
          ))}
        </div>
      )}
    </div>
  )
}

function NextOfKinCard({ data }: { data: SettlementCaseView }) {
  const n = data.nextOfKin
  return (
    <Card className="p-4 space-y-1">
      <div className="text-sm font-bold text-primary flex items-center gap-1">
        <Users className="w-4 h-4" /> Next of kin on record
      </div>
      {!n ? (
        <p className="text-sm text-muted-foreground">The member recorded no next of kin.</p>
      ) : (
        <>
          <Row label="Name" value={n.name} />
          <Row label="Relationship" value={words(n.relationship)} />
          <Row label="Phone" value={n.phoneNumber} />
          <Row label="Address" value={displayNextOfKinValue(n.address)} />
          <Row
            label="Bank (on record)"
            value={
              isUnspecifiedNextOfKinValue(n.bankName) || isUnspecifiedNextOfKinValue(n.accountName)
                ? displayNextOfKinValue(null)
                : `${n.bankName} · ${n.accountName} · ${n.accountNumberMasked}`
            }
          />
          <p className="text-xs text-muted-foreground pt-1">Viewing these details is logged.</p>
        </>
      )}
    </Card>
  )
}

function ContactLogCard({ data, open }: { data: SettlementCaseView; open: boolean }) {
  const { pending, run } = useRun()
  const [form, setForm] = useState({ contactedOn: today(), method: 'PHONE', contactPerson: '', relationship: '', linkNok: false, summary: '' })
  return (
    <Card className="p-4 space-y-3">
      <div className="text-sm font-bold text-primary flex items-center gap-1">
        <Phone className="w-4 h-4" /> Contact log
      </div>
      {data.contactLogs.length === 0 && <p className="text-sm text-muted-foreground">No contact recorded yet.</p>}
      <ul className="space-y-2 max-h-72 overflow-y-auto">
        {data.contactLogs.map((l) => (
          <li key={l.id} className="text-sm border-b pb-2 last:border-0">
            <div className="text-xs text-muted-foreground">
              {l.contactedOn} · {words(l.method)} · {l.contactPerson}
              {l.relationship ? ` (${words(l.relationship)})` : ''}
              {l.linkedToNextOfKin ? ' · next of kin on record' : ''} · by {l.staffName}
            </div>
            <div className="whitespace-pre-wrap">{l.summary}</div>
          </li>
        ))}
      </ul>
      {open && (
        <div className="space-y-2 border-t pt-3">
          <div className="grid gap-2 sm:grid-cols-3">
            <Input type="date" max={today()} value={form.contactedOn} onChange={(e) => setForm({ ...form, contactedOn: e.target.value })} />
            <select className={selectClass} value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
              {METHODS.map((m) => (
                <option key={m} value={m}>
                  {words(m)}
                </option>
              ))}
            </select>
            <select className={selectClass} value={form.relationship} onChange={(e) => setForm({ ...form, relationship: e.target.value })}>
              <option value="">Relationship…</option>
              {RELATIONSHIPS.map((r) => (
                <option key={r} value={r}>
                  {words(r)}
                </option>
              ))}
            </select>
          </div>
          <Input placeholder="Person contacted" value={form.contactPerson} onChange={(e) => setForm({ ...form, contactPerson: e.target.value })} />
          {data.nextOfKin && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.linkNok} onChange={(e) => setForm({ ...form, linkNok: e.target.checked })} />
              This is the next of kin on record ({data.nextOfKin.name})
            </label>
          )}
          <Textarea placeholder="What was discussed" value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} />
          <Button
            size="sm"
            disabled={pending || form.contactPerson.trim().length < 2 || form.summary.trim().length < 5}
            onClick={() =>
              run(
                () =>
                  addSettlementContactAction({
                    caseId: data.id,
                    contactedOn: form.contactedOn,
                    method: form.method as 'PHONE',
                    contactPerson: form.contactPerson,
                    relationship: (form.relationship || null) as 'SPOUSE' | null,
                    nextOfKinId: form.linkNok && data.nextOfKin ? data.nextOfKin.id : null,
                    summary: form.summary,
                  }),
                'Contact recorded.',
                () => setForm({ ...form, contactPerson: '', summary: '', linkNok: false }),
              )
            }
          >
            Record contact
          </Button>
        </div>
      )}
    </Card>
  )
}

function PayeesCard({
  data,
  editable,
  withStepUp,
}: {
  data: SettlementCaseView
  editable: boolean
  withStepUp: ReturnType<typeof useStepUp>['withStepUp']
}) {
  const { pending, run } = useRun()
  const [banks, setBanks] = useState<Array<{ code: string; name: string }>>([])
  const [form, setForm] = useState({ name: '', relationship: 'CHILD', nextOfKin: false, bankCode: '', accountNumber: '', percentage: '' })
  const [removeReason, setRemoveReason] = useState('')
  const [paying, setPaying] = useState<string | null>(null)
  const [payForm, setPayForm] = useState({ valueDate: today(), bankReference: '', file: null as File | null })

  useEffect(() => {
    if (!editable) return
    listSettlementBanksAction().then((res) => {
      if (res.success) setBanks(res.data)
    })
  }, [editable])

  const active = data.payees.filter((p) => p.status !== 'REMOVED')
  const net = Number(data.netAmount ?? 0)

  return (
    <Card className="p-4 space-y-3">
      <div className="text-sm font-bold text-primary">Payees</div>
      <p className="text-xs text-muted-foreground">
        The net amount is shared by percentage; the shares must total exactly 100%. Each account is checked with the bank and must be in the
        payee&apos;s name.
      </p>
      {active.length === 0 && <p className="text-sm text-muted-foreground">No payees yet.</p>}
      {active.length > 0 && (
        <div className="space-y-1">
          <ScrollableTable>
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground border-b">
                <tr>
                  <th className="text-left p-2">Payee</th>
                  <th className="text-left p-2">Account</th>
                  <th className="text-right p-2">Share</th>
                  <th className="text-right p-2">Amount</th>
                  <th className="text-left p-2">Status</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {active.map((p) => (
                  <tr key={p.id} className="border-b last:border-0 align-top">
                    <td className="p-2">
                      {p.name}
                      <div className="text-xs text-muted-foreground">{words(p.relationship)}</div>
                    </td>
                    <td className="p-2">
                      {p.bankName} · {p.accountNumberMasked}
                      <div className="text-xs text-muted-foreground">
                        {p.accountName} {p.isVerified ? '· verified' : '· not verified'}
                      </div>
                    </td>
                    <td className="p-2 text-right">{p.percentage}%</td>
                    <td className="p-2 text-right">{p.amount ? naira(p.amount) : net > 0 ? naira((net * Number(p.percentage)) / 100) : '—'}</td>
                    <td className="p-2">
                      {p.status === 'PAID' ? (
                        <span className="text-xs">
                          Paid {p.valueDate} · ref {p.bankReference} · {p.disbursementNumber}
                        </span>
                      ) : p.disbursementNumber ? (
                        `Awaiting transfer (${p.disbursementNumber})`
                      ) : (
                        'Pending'
                      )}
                    </td>
                    <td className="p-2 text-right space-y-1">
                      {editable && p.status === 'PENDING' && (
                        <div className="flex gap-1 justify-end">
                          <Input className="h-8 w-36" placeholder="Reason to remove" value={removeReason} onChange={(e) => setRemoveReason(e.target.value)} />
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={pending || removeReason.trim().length < 3}
                            onClick={() => run(() => removeSettlementPayeeAction({ caseId: data.id, payeeId: p.id, reason: removeReason }), 'Payee removed.', () => setRemoveReason(''))}
                          >
                            Remove
                          </Button>
                        </div>
                      )}
                      {data.status === 'PAYING' && p.status === 'PENDING' && p.disbursementNumber && (
                        <Button size="sm" variant="outline" onClick={() => setPaying(paying === p.id ? null : p.id)}>
                          Record transfer
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
          <div className="text-xs text-right pt-1">Total share: {data.percentageTotal}%</div>
        </div>
      )}

      {paying && (
        <div className="grid gap-2 sm:grid-cols-4 border rounded-md p-3">
          <div>
            <Label>Paid on</Label>
            <Input type="date" max={today()} value={payForm.valueDate} onChange={(e) => setPayForm({ ...payForm, valueDate: e.target.value })} />
          </div>
          <div>
            <Label>Bank reference</Label>
            <Input value={payForm.bankReference} onChange={(e) => setPayForm({ ...payForm, bankReference: e.target.value })} />
          </div>
          <div>
            <Label>Transfer evidence</Label>
            <Input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setPayForm({ ...payForm, file: e.target.files?.[0] ?? null })} />
          </div>
          <div className="flex items-end">
            <Button
              disabled={pending || !payForm.file || payForm.bankReference.trim().length < 3}
              onClick={() => {
                const fd = new FormData()
                fd.set('caseId', data.id)
                fd.set('payeeId', paying)
                fd.set('valueDate', payForm.valueDate)
                fd.set('bankReference', payForm.bankReference)
                if (payForm.file) fd.set('file', payForm.file)
                run(() => withStepUp(() => recordSettlementPayeePaidAction(fd)), 'Transfer recorded.', () => {
                  setPaying(null)
                  setPayForm({ valueDate: today(), bankReference: '', file: null })
                })
              }}
            >
              Save transfer
            </Button>
          </div>
        </div>
      )}

      {data.status === 'APPROVED' && net > 0 && (
        <Button disabled={pending || data.percentageTotal !== '100.00'} onClick={() => run(() => startSettlementPayoutsAction({ caseId: data.id }), 'Payouts started.')}>
          Start payouts of {naira(net)}
        </Button>
      )}

      {editable && (
        <div className="space-y-2 border-t pt-3">
          <div className="text-xs font-semibold uppercase text-muted-foreground">Add a payee</div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Input placeholder="Full legal name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <select className={selectClass} value={form.relationship} onChange={(e) => setForm({ ...form, relationship: e.target.value })}>
              {RELATIONSHIPS.map((r) => (
                <option key={r} value={r}>
                  {words(r)}
                </option>
              ))}
            </select>
            <Input placeholder="Share %, e.g. 50" value={form.percentage} onChange={(e) => setForm({ ...form, percentage: e.target.value })} />
            <select className={selectClass} value={form.bankCode} onChange={(e) => setForm({ ...form, bankCode: e.target.value })}>
              <option value="">Bank…</option>
              {banks.map((b) => (
                <option key={b.code} value={b.code}>
                  {b.name}
                </option>
              ))}
            </select>
            <Input placeholder="10-digit account number" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} />
            {data.nextOfKin && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.nextOfKin}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      nextOfKin: e.target.checked,
                      name: e.target.checked && !form.name ? data.nextOfKin!.name : form.name,
                      relationship: e.target.checked ? data.nextOfKin!.relationship : form.relationship,
                    })
                  }
                />
                Next of kin on record
              </label>
            )}
          </div>
          <Button
            size="sm"
            disabled={pending || !form.name || !form.bankCode || !/^\d{10}$/.test(form.accountNumber) || !form.percentage}
            onClick={() =>
              run(
                () =>
                  addSettlementPayeeAction({
                    caseId: data.id,
                    name: form.name,
                    relationship: form.relationship as 'CHILD',
                    nextOfKinId: form.nextOfKin && data.nextOfKin ? data.nextOfKin.id : null,
                    bankCode: form.bankCode,
                    accountNumber: form.accountNumber,
                    percentage: form.percentage,
                  }),
                'Payee added and account verified.',
                () => setForm({ name: '', relationship: 'CHILD', nextOfKin: false, bankCode: '', accountNumber: '', percentage: '' }),
              )
            }
          >
            Add payee
          </Button>
        </div>
      )}
    </Card>
  )
}

function DocumentsCard({ data, open }: { data: SettlementCaseView; open: boolean }) {
  const { pending, run } = useRun()
  const [kind, setKind] = useState(DOCUMENT_KINDS[0])
  const [description, setDescription] = useState('')
  const [file, setFile] = useState<File | null>(null)
  return (
    <Card className="p-4 space-y-3">
      <div className="text-sm font-bold text-primary flex items-center gap-1">
        <FileText className="w-4 h-4" /> Documents (private)
      </div>
      {data.documents.length === 0 && <p className="text-sm text-muted-foreground">No documents yet.</p>}
      <ul className="space-y-1">
        {data.documents.map((d) => (
          <li key={d.id} className="text-sm flex justify-between gap-2">
            <a href={`/api/files/${d.fileId}`} target="_blank" rel="noreferrer" className="underline">
              {words(d.kind)}
              {d.description ? ` — ${d.description}` : ''}
            </a>
            <span className="text-xs text-muted-foreground">
              {d.uploadedByName} · {d.createdAt.slice(0, 10)}
            </span>
          </li>
        ))}
      </ul>
      {open && (
        <div className="grid gap-2 sm:grid-cols-4 border-t pt-3">
          <select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value)}>
            {DOCUMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {words(k)}
              </option>
            ))}
          </select>
          <Input placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} />
          <Input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <Button
            size="sm"
            disabled={pending || !file}
            onClick={() => {
              const fd = new FormData()
              fd.set('caseId', data.id)
              fd.set('kind', kind)
              fd.set('description', description)
              if (file) fd.set('file', file)
              run(() => uploadSettlementDocumentAction(fd), 'Document uploaded.', () => {
                setDescription('')
                setFile(null)
              })
            }}
          >
            Upload
          </Button>
        </div>
      )}
    </Card>
  )
}
