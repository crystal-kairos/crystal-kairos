/**
 * Unidentified-deposit ageing alert (P3-10 hand-over, P4-02). Deposits still `UNMATCHED` whose
 * value date is more than `unidentifiedDepositAlertDays` (default 7) ago are flagged once each
 * (`RECONCILIATION.DEPOSIT_AGEING_FLAGGED` audit event), and reconciliation staff get one
 * `UNIDENTIFIED_DEPOSIT_AGEING` notice per run that flags new deposits (in-app and email).
 * Same cut-off as `getAgeingUnmatchedDeposits` (the `/admin` banner). Moves no money.
 * Idempotent and catch-up safe (takes `today`). The scheduler/registry is P4-04.
 */
import { prisma } from '@/lib/prisma'
import { AdminPermission, NotificationEventType, UnidentifiedDepositStatus } from '@/generated/prisma/enums'
import { addDays, formatDateOnly, lagosToday } from '@/lib/domain/dates'
import { formatNaira, roundMoney } from '@/lib/domain/money'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { notify } from '@/features/notification/notification.service'
import { getStaffRecipientIds } from '@/features/notification/recipients'

export interface UnidentifiedDepositAgeingJobOptions {
  /** Lagos calendar day (YYYY-MM-DD) the run is for; defaults to today. */
  today?: string
  db?: typeof prisma
  /** Send the staff notice (default true). */
  notify?: boolean
}

export async function runUnidentifiedDepositAgeingJob(options: UnidentifiedDepositAgeingJobOptions = {}) {
  const db = options.db ?? prisma
  const today = options.today ?? lagosToday()
  const alertDays = await getSocietySetting('unidentifiedDepositAlertDays')
  const cutoff = addDays(today, -alertDays)

  const ageing = await db.unidentifiedDeposit.findMany({
    where: { status: UnidentifiedDepositStatus.UNMATCHED, valueDate: { lt: cutoff } },
    select: { id: true, depositNumber: true, amount: true, valueDate: true },
    orderBy: [{ valueDate: 'asc' }, { depositNumber: 'asc' }],
  })
  if (ageing.length === 0) return { alertDays, ageing: 0, newlyFlagged: 0, depositIds: [] as string[] }

  const alreadyFlagged = new Set(
    (
      await db.auditEvent.findMany({
        where: {
          action: AuditAction.UNIDENTIFIED_DEPOSIT_AGEING_FLAGGED,
          entityType: 'UnidentifiedDeposit',
          entityId: { in: ageing.map((d) => d.id) },
        },
        select: { entityId: true },
      })
    ).map((e) => e.entityId),
  )

  const flagged: typeof ageing = []
  for (const d of ageing) {
    if (alreadyFlagged.has(d.id)) continue
    await recordAuditEvent({
      actorId: null,
      action: AuditAction.UNIDENTIFIED_DEPOSIT_AGEING_FLAGGED,
      entityType: 'UnidentifiedDeposit',
      entityId: d.id,
      outcome: AuditOutcome.PENDING,
      metadata: {
        depositNumber: d.depositNumber,
        amount: d.amount.toFixed(2),
        valueDate: formatDateOnly(d.valueDate),
        alertDays,
        asOf: today,
      },
    })
    flagged.push(d)
  }

  if (flagged.length > 0 && options.notify !== false) {
    const total = roundMoney(ageing.reduce((sum, d) => sum.plus(d.amount), roundMoney(0)))
    const listed = flagged
      .slice(0, 10)
      .map((d) => `- ${d.depositNumber}: ${formatNaira(d.amount)} received on ${formatDateOnly(d.valueDate)}`)
      .join('\n')
    const more = flagged.length > 10 ? `\n- and ${flagged.length - 10} more` : ''
    const staffIds = await getStaffRecipientIds([AdminPermission.RECONCILIATION_MANAGE], db)
    await notify({
      event: NotificationEventType.UNIDENTIFIED_DEPOSIT_AGEING,
      recipientIds: staffIds,
      title: 'Unidentified deposits waiting too long',
      message:
        `${flagged.length} unidentified deposit(s) have now been unmatched for more than ${alertDays} days:\n\n` +
        `${listed}${more}\n\n` +
        `In total ${ageing.length} deposit(s) worth ${formatNaira(total)} are over the limit. ` +
        'Please assign, match or refund them.',
      link: { staff: '/admin/reconciliation/unidentified' },
      dedupeKey: `unidentified-deposit-ageing:${flagged[0].id}`,
    })
  }

  return { alertDays, ageing: ageing.length, newlyFlagged: flagged.length, depositIds: flagged.map((d) => d.id) }
}
