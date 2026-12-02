/**
 * Daily recovery-case job (P3-06B, §2.4). Pure, idempotent and catch-up by `asOf`; it never moves
 * money. P4-04 registers it after the penalty job (so balances include the day's penalties).
 *
 * 1. Advances open cases: closes paid ones, releases holds whose until-date passed, and moves
 *    NOTICE_ISSUED → READY_FOR_EXECUTION once the notice deadline passed (not while a receipt is
 *    in review).
 * 2. Opens one case per obligation that reached day +15 with an outstanding balance and no
 *    receipt in review, and tells the staff who hold RECOVERY_MANAGE.
 */
import { prisma } from '@/lib/prisma'
import { RecoveryCaseStatus } from '@/generated/prisma/enums'
import { lagosToday, parseDateOnly, toLagosDateString } from '@/lib/domain/dates'
import { RECOVERY_OPEN_STATUSES } from '@/lib/domain/recovery'
import {
  advanceCase,
  findRecoveryCandidates,
  getRecoveryManagerIds,
  openCaseIfEligible,
  type RecoveryNotice,
} from '@/lib/services/recovery.service'
import { deliverRecoveryNotices, type RecoveryNotifier } from '@/lib/services/recovery-notifications'

const TX_OPTIONS = { maxWait: 10000, timeout: 30000 }

export interface RecoveryCasesJobOptions {
  asOf?: Date | string
  actorId?: string | null
  /** Send notifications (default true). Tests pass a stub or `false`. */
  notify?: RecoveryNotifier | false
}

export interface RecoveryCasesJobSummary {
  asOf: string
  opened: string[]
  reopened: string[]
  closedPaid: string[]
  holdsReleased: string[]
  readyForExecution: string[]
  errors: Array<{ ref: string; message: string }>
  notices: RecoveryNotice[]
}

export async function runRecoveryCasesJob(options: RecoveryCasesJobOptions = {}): Promise<RecoveryCasesJobSummary> {
  const asOf = options.asOf ? toLagosDateString(parseDateOnly(options.asOf)) : lagosToday()
  const actorId = options.actorId ?? null
  const summary: RecoveryCasesJobSummary = {
    asOf,
    opened: [],
    reopened: [],
    closedPaid: [],
    holdsReleased: [],
    readyForExecution: [],
    errors: [],
    notices: [],
  }

  // 1. Advance open cases (each in its own transaction so one failure does not block the rest).
  const open = await prisma.recoveryCase.findMany({
    where: { status: { in: [...RECOVERY_OPEN_STATUSES] } },
    select: { id: true },
    orderBy: { openedAt: 'asc' },
  })
  for (const c of open) {
    try {
      const outcome = await prisma.$transaction((tx) => advanceCase(tx, { caseId: c.id, asOf, actorId }), TX_OPTIONS)
      if (outcome === 'CLOSED_PAID') summary.closedPaid.push(c.id)
      else if (outcome === 'HOLD_RELEASED') {
        summary.holdsReleased.push(c.id)
        const after = await prisma.recoveryCase.findUnique({ where: { id: c.id }, select: { status: true } })
        if (after?.status === RecoveryCaseStatus.READY_FOR_EXECUTION) summary.readyForExecution.push(c.id)
      } else if (outcome === 'READY') summary.readyForExecution.push(c.id)
    } catch (e) {
      summary.errors.push({ ref: c.id, message: (e as Error).message })
    }
  }

  // 2. Open new cases.
  const candidates = await findRecoveryCandidates(prisma, asOf)
  for (const cand of candidates) {
    try {
      const res = await prisma.$transaction(
        (tx) => openCaseIfEligible(tx, { ...cand, asOf, actorId }),
        TX_OPTIONS,
      )
      if (res.created && res.caseId) summary.opened.push(res.caseId)
      if (res.reopened && res.caseId) summary.reopened.push(res.caseId)
    } catch (e) {
      summary.errors.push({ ref: `${cand.obligationType}:${cand.obligationId}`, message: (e as Error).message })
    }
  }

  const newCases = summary.opened.length + summary.reopened.length
  if (newCases > 0 || summary.readyForExecution.length > 0) {
    const staffIds = await getRecoveryManagerIds()
    const lines: string[] = []
    if (newCases > 0) lines.push(`${newCases} overdue obligation(s) became eligible for recovery and need review.`)
    if (summary.readyForExecution.length > 0) {
      lines.push(`${summary.readyForExecution.length} case(s) passed their final-notice deadline and are ready for an execution decision.`)
    }
    for (const id of staffIds) {
      summary.notices.push({
        recipientId: id,
        event: 'RECOVERY_CASE_OPENED',
        link: { staff: '/admin/recovery' },
        dedupeKey: `recovery-cases-attention:${asOf}`,
        subject: 'Recovery cases need attention',
        message: `${lines.join(' ')} Open Admin → Recovery to review them. No money has been moved.`,
      })
    }
  }

  if (options.notify !== false && summary.notices.length > 0) {
    await deliverRecoveryNotices(summary.notices, actorId, options.notify || undefined)
  }
  return summary
}
