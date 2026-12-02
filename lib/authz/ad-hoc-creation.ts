import { AppError } from '@/lib/errors/app-error'
import type { UserRole } from '@/generated/prisma/enums'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'

export type AdHocRecordKind = 'LOAN' | 'SAVINGS_PLAN' | 'EAJO_PARTICIPANT' | 'TRANSACTION'

const MESSAGES: Record<AdHocRecordKind, string> = {
  LOAN: 'Staff cannot create loans directly. The member applies from their Loans page, and staff review the application.',
  SAVINGS_PLAN: 'Staff cannot open savings plans for members. The member subscribes from their Savings page.',
  EAJO_PARTICIPANT: 'Staff cannot add members to an e-ajo group. The member applies from their e-ajo page.',
  TRANSACTION: 'Staff cannot record payments for members. The member uploads the receipt, and staff review it in the payment queue.',
}

/**
 * P3-07 (guide §P3-07): staff may not create savings, loan, e-ajo or payment records ad hoc
 * until the owners decide otherwise (OQ-19). Enforced in every server action that could do it,
 * not only hidden in the UI. Each blocked attempt is audited. Historical data comes in through a
 * controlled import (P5-04), not through these screens.
 */
export async function refuseAdHocCreation(
  actor: { id: string; role?: UserRole | null },
  kind: AdHocRecordKind,
  context: { affectedUserId?: string | null } = {},
): Promise<never> {
  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role ?? null,
    affectedUserId: context.affectedUserId ?? null,
    action: AuditAction.AD_HOC_CREATION_BLOCKED,
    entityType: kind,
    outcome: AuditOutcome.DENIED,
    metadata: { kind },
  }).catch(() => {})
  throw new AppError('AD_HOC_CREATION_DISABLED', MESSAGES[kind], { statusCode: 403 })
}
