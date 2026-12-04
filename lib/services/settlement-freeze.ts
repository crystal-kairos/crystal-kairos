/**
 * P3-11 (§2.13, A-16): read-only checks other services use to respect a member settlement case.
 * Kept free of other service imports so the lateness engine, withdrawals, recovery and the product
 * services can call it without import cycles.
 *
 * A case that is not CANCELLED (open or CLOSED) means the member died or left: their account stays
 * frozen, no new product, payout or withdrawal may start, and no late penalty accrues on or after
 * the case's event date.
 */
import { Prisma } from '@/generated/prisma/client'
import { SettlementCaseStatus } from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import { toLagosDateString } from '@/lib/domain/dates'

type Db = Prisma.TransactionClient | typeof prisma

/** Statuses in which a case is still being worked on (money may still move). */
export const OPEN_SETTLEMENT_STATUSES: readonly SettlementCaseStatus[] = [
  SettlementCaseStatus.OPEN,
  SettlementCaseStatus.AWAITING_CLAIM,
  SettlementCaseStatus.COMPUTED,
  SettlementCaseStatus.APPROVED,
  SettlementCaseStatus.PAYING,
]

/** The member's settlement case that is not cancelled (open or closed), if any. */
export async function findSettlementCaseForMember(db: Db, memberId: string) {
  return db.memberSettlementCase.findFirst({
    where: { memberId, status: { not: SettlementCaseStatus.CANCELLED } },
    select: { id: true, caseNumber: true, status: true, eventDate: true, type: true },
  })
}

/** True when the member has a settlement case that is still open. */
export async function hasOpenSettlementCaseFor(db: Db, memberId: string): Promise<boolean> {
  const found = await db.memberSettlementCase.findFirst({
    where: { memberId, status: { in: [...OPEN_SETTLEMENT_STATUSES] } },
    select: { id: true },
  })
  return found !== null
}

/**
 * The member's date of death/exit as `YYYY-MM-DD` when a (non-cancelled) settlement case exists:
 * the lateness engine accrues no penalty and forfeits no savings interest on or after it (A-16).
 */
export async function getSettlementPenaltyStopDate(db: Db, memberId: string): Promise<string | null> {
  const found = await findSettlementCaseForMember(db, memberId)
  return found ? toLagosDateString(found.eventDate) : null
}

/**
 * Refuses an action that would start something new for (or pay money to) a member who has a
 * settlement case. Settlement handles the member's money from then on.
 */
export async function assertNoSettlementCase(db: Db, memberId: string, what = 'This action'): Promise<void> {
  const found = await findSettlementCaseForMember(db, memberId)
  if (found) {
    throw new AppError(
      'MEMBER_IN_SETTLEMENT',
      `${what} is not allowed: the member has settlement case ${found.caseNumber}. Handle their money through the settlement case.`,
      { statusCode: 409 },
    )
  }
}
