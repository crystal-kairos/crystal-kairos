/**
 * Due reminders (P4-04). One `DUE_DATE_UPCOMING` notice per member per run day (in-app + email)
 * listing what needs their attention:
 * - loan repayments, e-ajo contributions and regular-savings deposits due in `dueReminderLeadDays`
 *   (default 3) days, and on the due date (or later during the 7 grace days after an outage);
 * - savings plans maturing in `dueReminderLeadDays` days;
 * - guarantor requests still waiting for the member's decision `dueReminderLeadDays` days after
 *   they were sent.
 *
 * Catch-up by date: the run handles trigger dates in `(since, today]` (see
 * `lib/domain/reminders.ts`); the registry passes `since` = day of the last successful run, so a
 * missed day is caught up and nothing is reminded twice. Items already paid, or with a receipt in
 * review, are skipped. Daily plans get no reminders (OQ-37, owner-confirmed). Moves no money.
 * Idempotent: notice key `due-reminders:{memberId}:{today}`.
 */
import { prisma } from '@/lib/prisma'
import {
  EAjoFrequency,
  EAjoMemberStatus,
  EAjoStatus,
  GuaranteeState,
  LoanStatus,
  NotificationEventType,
  PaymentPeriodStatus,
  PaymentSubmissionStatus,
  SavingsFrequency,
  SavingsStatus,
  SavingsType,
} from '@/generated/prisma/enums'
import { addDays, formatDateOnly, lagosToday, toLagosDateString } from '@/lib/domain/dates'
import { formatNaira, toDecimal } from '@/lib/domain/money'
import { instalmentOutstanding } from '@/lib/domain/loan-workflow'
import { getEAjoPeriodOutstanding } from '@/lib/services/schedules.service'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { graceEndDate, isInWindow, reminderKindFor, reminderWindow, type ReminderKind } from '@/lib/domain/reminders'
import { notify } from '@/features/notification/notification.service'
import type { JobBatchOptions, JobBatchResult } from '@/lib/jobs/batch'

export interface DueRemindersJobOptions extends JobBatchOptions {
  /** Lagos day of this run (YYYY-MM-DD); defaults to today. */
  today?: string
  /** Last day already handled (exclusive); defaults to yesterday. Capped at 14 days back. */
  since?: string | null
  /** Override `dueReminderLeadDays`. */
  leadDays?: number
  /** Send the notices (default true). */
  notify?: boolean
}

export interface DueReminderItem {
  memberId: string
  /** Sort key and line of the notice. */
  sortDate: string
  line: string
  kind: ReminderKind | 'MATURITY' | 'CONSENT'
}

export interface DueRemindersJobSummary extends JobBatchResult {
  today: string
  since: string
  items: number
  members: number
  notified: number
}

const ACTIVE_LOAN = [LoanStatus.DISBURSED, LoanStatus.ACTIVE, LoanStatus.OVERDUE]
const UNPAID = { notIn: [PaymentPeriodStatus.COMPLETED, PaymentPeriodStatus.WAIVED] }

function human(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(`${date}T00:00:00Z`) : date
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function dueLine(kind: ReminderKind, what: string, amount: string, dueDate: Date, today: string): string {
  const due = formatDateOnly(dueDate)
  if (kind === 'UPCOMING') return `${what}: ${amount} is due on ${human(due)}.`
  if (due === today) {
    return `${what}: ${amount} is due today. Late penalties start after ${human(graceEndDate(due))} if it is still unpaid.`
  }
  return `${what}: ${amount} was due on ${human(due)}. Please pay by ${human(graceEndDate(due))} to avoid late penalties.`
}

/** Collects the reminder items of the window (no side effects). */
export async function collectDueReminderItems(params: {
  today: string
  since: string
  leadDays: number
  memberIds?: string[]
}): Promise<DueReminderItem[]> {
  const window = { since: params.since, today: params.today }
  const lead = params.leadDays
  const scope = params.memberIds ? { in: params.memberIds } : undefined
  // Due dates that can produce a reminder in this window: (since, today + lead].
  const dueRange = { gt: addDays(window.since, 0), lte: addDays(window.today, lead) }
  const items: DueReminderItem[] = []

  const [instalments, eajoPeriods, savingsPeriods] = await Promise.all([
    prisma.loanInstalment.findMany({
      where: { dueDate: dueRange, status: UNPAID, loan: { status: { in: ACTIVE_LOAN }, ...(scope ? { userId: scope } : {}) } },
      include: { loan: { select: { id: true, userId: true } } },
    }),
    prisma.eAjoContributionPeriod.findMany({
      where: {
        dueDate: dueRange,
        status: UNPAID,
        eajoMember: {
          status: EAjoMemberStatus.ACTIVE,
          group: { status: EAjoStatus.ACTIVE, frequency: { not: EAjoFrequency.DAILY } },
          ...(scope ? { userId: scope } : {}),
        },
      },
      include: { eajoMember: { select: { userId: true, group: { select: { title: true } } } } },
    }),
    prisma.savingsPeriod.findMany({
      where: {
        dueDate: dueRange,
        status: UNPAID,
        savings: {
          savingsType: SavingsType.REGULAR,
          status: SavingsStatus.ACTIVE,
          // OQ-37 (owner-confirmed): daily plans are paid every day; a reminder per day would be noise.
          frequency: { not: SavingsFrequency.DAILY },
          ...(scope ? { userId: scope } : {}),
        },
      },
      include: { savings: { select: { userId: true, frequency: true } } },
    }),
  ])

  // Skip periods with a receipt in review: the member already paid and is waiting for staff.
  const periodIds = [...instalments, ...eajoPeriods, ...savingsPeriods].map((p) => p.id)
  const inReview = new Set(
    periodIds.length === 0
      ? []
      : (
          await prisma.submissionTarget.findMany({
            where: { targetPeriodId: { in: periodIds }, submission: { status: PaymentSubmissionStatus.SUBMITTED } },
            select: { targetPeriodId: true },
          })
        ).map((t) => t.targetPeriodId),
  )

  for (const inst of instalments) {
    const kind = reminderKindFor(inst.dueDate, window, lead)
    if (!kind || inReview.has(inst.id)) continue
    const owed = instalmentOutstanding(inst).total
    if (owed.lte(0)) continue
    items.push({
      memberId: inst.loan.userId,
      sortDate: formatDateOnly(inst.dueDate),
      kind,
      line: dueLine(kind, `Loan repayment #${inst.instalmentNumber}`, formatNaira(owed), inst.dueDate, window.today),
    })
  }
  for (const p of eajoPeriods) {
    const kind = reminderKindFor(p.dueDate, window, lead)
    if (!kind || inReview.has(p.id)) continue
    const owed = getEAjoPeriodOutstanding(p).totalOutstanding
    if (owed.lte(0)) continue
    items.push({
      memberId: p.eajoMember.userId,
      sortDate: formatDateOnly(p.dueDate),
      kind,
      line: dueLine(kind, `E-ajo contribution #${p.periodNumber} (${p.eajoMember.group.title})`, formatNaira(owed), p.dueDate, window.today),
    })
  }
  for (const p of savingsPeriods) {
    const kind = reminderKindFor(p.dueDate, window, lead)
    if (!kind || inReview.has(p.id)) continue
    const owed = toDecimal(p.amountDue).minus(toDecimal(p.amountPaid))
    if (owed.lte(0)) continue
    const plan = p.savings.frequency === SavingsFrequency.WEEKLY ? 'weekly' : 'monthly'
    // Savings have no penalty, but a late deposit loses that period's interest (§2.5).
    const line =
      kind === 'UPCOMING'
        ? `Savings deposit #${p.periodNumber} (${plan} plan): ${formatNaira(owed)} is due on ${human(p.dueDate)}.`
        : `Savings deposit #${p.periodNumber} (${plan} plan): ${formatNaira(owed)} ${
            formatDateOnly(p.dueDate) === window.today ? 'is due today' : `was due on ${human(p.dueDate)}`
          }. Pay by ${human(graceEndDate(p.dueDate))} to keep this period's interest.`
    items.push({ memberId: p.savings.userId, sortDate: formatDateOnly(p.dueDate), kind, line })
  }

  // Savings plans maturing in `lead` days (the maturity job sends SAVINGS_MATURED on the day).
  if (lead > 0) {
    const maturing = await prisma.savings.findMany({
      where: {
        status: SavingsStatus.ACTIVE,
        maturityDate: { gt: addDays(window.since, lead), lte: addDays(window.today, lead) },
        ...(scope ? { userId: scope } : {}),
      },
      select: { userId: true, maturityDate: true, currentBalance: true },
    })
    for (const s of maturing) {
      if (!s.maturityDate || formatDateOnly(s.maturityDate) <= window.today) continue
      if (!isInWindow(addDays(s.maturityDate, -lead), window)) continue
      items.push({
        memberId: s.userId,
        sortDate: formatDateOnly(s.maturityDate),
        kind: 'MATURITY',
        line: `Your savings plan (balance ${formatNaira(s.currentBalance)}) matures on ${human(s.maturityDate)}.`,
      })
    }
  }

  // Guarantor requests still waiting `lead` days after they were sent.
  const consentFrom = new Date(addDays(window.since, -lead).getTime() - 2 * 3_600_000)
  const pending = await prisma.guaranteeReservation.findMany({
    where: {
      state: { in: [GuaranteeState.PENDING, GuaranteeState.AWAITING_RECONSENT] },
      createdAt: { gte: consentFrom },
      ...(scope ? { guarantorId: scope } : {}),
    },
    select: {
      guarantorId: true,
      guaranteeType: true,
      createdAt: true,
      requestedAmount: true,
      applicant: { select: { name: true } },
    },
  })
  for (const g of pending) {
    const sent = toLagosDateString(g.createdAt)
    if (lead <= 0 || !isInWindow(addDays(sent, lead), window)) continue
    const what = g.guaranteeType === 'LOAN' ? 'loan' : 'e-ajo place'
    items.push({
      memberId: g.guarantorId,
      sortDate: sent,
      kind: 'CONSENT',
      line: `${g.applicant.name ?? 'A member'} is still waiting for your answer to guarantee their ${what} (${formatNaira(
        g.requestedAmount,
      )}), asked on ${human(sent)}. Please accept or decline on the Guarantees page.`,
    })
  }

  return items
}

export async function runDueRemindersJob(options: DueRemindersJobOptions = {}): Promise<DueRemindersJobSummary> {
  const today = options.today ?? lagosToday()
  const { since } = reminderWindow(today, options.since ?? null)
  const leadDays = options.leadDays ?? (await getSocietySetting('dueReminderLeadDays'))
  const items = await collectDueReminderItems({ today, since, leadDays, memberIds: options.memberIds })

  const byMember = new Map<string, DueReminderItem[]>()
  for (const item of items) {
    const list = byMember.get(item.memberId) ?? []
    list.push(item)
    byMember.set(item.memberId, list)
  }
  const recipients = [...byMember.keys()].sort().filter((id) => !options.afterId || id > options.afterId)
  const limit = options.limit ?? recipients.length
  const thisCall = recipients.slice(0, limit)
  const nextCursor = thisCall.length < recipients.length ? (thisCall[thisCall.length - 1] ?? options.afterId ?? '') : null

  let notified = 0
  for (const memberId of thisCall) {
    const list = byMember.get(memberId)!.sort((a, b) => a.sortDate.localeCompare(b.sortDate))
    const dueNow = list.some((i) => i.kind === 'DUE')
    if (options.notify !== false) {
      const res = await notify({
        event: NotificationEventType.DUE_DATE_UPCOMING,
        recipientIds: [memberId],
        title: dueNow ? 'Payment due' : 'Upcoming payments and requests',
        message:
          `${list.map((i) => `- ${i.line}`).join('\n')}\n\n` +
          'If you have already paid, upload your receipt so staff can confirm it. Receipts in review are not listed.',
        link: { member: '' },
        dedupeKey: `due-reminders:${memberId}:${today}`,
      })
      if (res && res.inAppIds.length + res.emailIds.length > 0) notified++
    }
  }

  return { today, since, items: items.length, members: byMember.size, notified, nextCursor }
}

