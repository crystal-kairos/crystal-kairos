/**
 * Penalty notices (P4-04, P4-02 catalogue `PENALTY_CHARGED`). One digest per member per run day
 * listing the late-payment penalties charged on days `(since, today]` that are still in force
 * (not reversed by a value-date recalculation). Runs after the penalty job, so after an outage the
 * back-filled days are reported once, in one notice. Moves no money.
 * Idempotent: notice key `penalty-notices:{memberId}:{today}`; windows of consecutive runs do not
 * overlap (`lib/domain/reminders.ts`).
 */
import { prisma } from '@/lib/prisma'
import { NotificationEventType } from '@/generated/prisma/enums'
import { addDays, formatDateOnly, lagosToday } from '@/lib/domain/dates'
import { formatNaira, roundMoney } from '@/lib/domain/money'
import { reminderWindow } from '@/lib/domain/reminders'
import { notify } from '@/features/notification/notification.service'
import type { JobBatchOptions, JobBatchResult } from '@/lib/jobs/batch'
import type { Prisma } from '@/generated/prisma/client'

export interface PenaltyNoticesJobOptions extends JobBatchOptions {
  today?: string
  since?: string | null
  notify?: boolean
}

export interface PenaltyNoticesJobSummary extends JobBatchResult {
  today: string
  since: string
  accruals: number
  members: number
  notified: number
}

interface Group {
  label: string
  first: string
  last: string
  days: number
  total: Prisma.Decimal
}

export async function runPenaltyNoticesJob(options: PenaltyNoticesJobOptions = {}): Promise<PenaltyNoticesJobSummary> {
  const today = options.today ?? lagosToday()
  const { since } = reminderWindow(today, options.since ?? null)
  const range = { gt: addDays(since, 0), lte: addDays(today, 0) }
  const scope = options.memberIds ? { in: options.memberIds } : undefined

  const [loanAccruals, eajoAccruals] = await Promise.all([
    prisma.loanPenaltyAccrual.findMany({
      where: { penaltyDate: range, reversedAt: null, ...(scope ? { instalment: { loan: { userId: scope } } } : {}) },
      select: {
        penaltyDate: true,
        amount: true,
        instalment: { select: { id: true, instalmentNumber: true, loan: { select: { userId: true } } } },
      },
    }),
    prisma.eAjoPenaltyAccrual.findMany({
      where: { penaltyDate: range, reversedAt: null, ...(scope ? { period: { eajoMember: { userId: scope } } } : {}) },
      select: {
        penaltyDate: true,
        amount: true,
        period: {
          select: { id: true, periodNumber: true, eajoMember: { select: { userId: true, group: { select: { title: true } } } } },
        },
      },
    }),
  ])

  const byMember = new Map<string, Map<string, Group>>()
  const add = (memberId: string, key: string, label: string, date: Date, amount: Prisma.Decimal) => {
    const groups = byMember.get(memberId) ?? new Map<string, Group>()
    byMember.set(memberId, groups)
    const day = formatDateOnly(date)
    const g = groups.get(key) ?? { label, first: day, last: day, days: 0, total: roundMoney(0) }
    g.first = day < g.first ? day : g.first
    g.last = day > g.last ? day : g.last
    g.days++
    g.total = roundMoney(g.total.plus(amount))
    groups.set(key, g)
  }
  for (const a of loanAccruals) {
    add(a.instalment.loan.userId, `L:${a.instalment.id}`, `Loan repayment #${a.instalment.instalmentNumber}`, a.penaltyDate, a.amount)
  }
  for (const a of eajoAccruals) {
    add(
      a.period.eajoMember.userId,
      `E:${a.period.id}`,
      `E-ajo contribution #${a.period.periodNumber} (${a.period.eajoMember.group.title})`,
      a.penaltyDate,
      a.amount,
    )
  }

  const recipients = [...byMember.keys()].sort().filter((id) => !options.afterId || id > options.afterId)
  const thisCall = recipients.slice(0, options.limit ?? recipients.length)
  const nextCursor = thisCall.length < recipients.length ? (thisCall[thisCall.length - 1] ?? options.afterId ?? '') : null

  let notified = 0
  for (const memberId of thisCall) {
    const groups = [...byMember.get(memberId)!.values()].sort((a, b) => a.first.localeCompare(b.first))
    const lines = groups.map((g) => {
      const when = g.first === g.last ? `on ${g.first}` : `for ${g.days} days (${g.first} to ${g.last})`
      return `- ${g.label}: ${formatNaira(g.total)} late-payment penalty ${when}.`
    })
    if (options.notify === false) continue
    const res = await notify({
      event: NotificationEventType.PENALTY_CHARGED,
      recipientIds: [memberId],
      title: 'Late-payment penalty charged',
      message:
        `${lines.join('\n')}\n\n` +
        'A daily penalty is charged on overdue amounts until they are paid (up to the cap in your agreement). ' +
        'If you have already paid, upload your receipt: a confirmed payment dated earlier removes penalties charged after that date.',
      link: { member: '' },
      dedupeKey: `penalty-notices:${memberId}:${today}`,
    })
    if (res && res.inAppIds.length + res.emailIds.length > 0) notified++
  }

  return {
    today,
    since,
    accruals: loanAccruals.length + eajoAccruals.length,
    members: byMember.size,
    notified,
    nextCursor,
  }
}
