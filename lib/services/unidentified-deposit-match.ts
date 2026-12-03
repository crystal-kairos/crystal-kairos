import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { normaliseBankReference } from '@/lib/domain/bank-reference'

/*
 * P3-10: lookups shared by payment confirmation and the reconciliation service (kept apart so
 * payments.service.ts does not import reconciliation.service.ts, which imports it).
 */

type Db = Prisma.TransactionClient | typeof prisma

/**
 * Unidentified deposits with the same bank reference (ignoring case, spaces and punctuation),
 * amount and value date as a receipt — the same bank credit, whatever the deposit's status.
 */
export async function findDepositsLikeReceipt(
  db: Db,
  receipt: { bankReference: string | null; amount: Prisma.Decimal | number | string; date: Date },
) {
  const ref = normaliseBankReference(receipt.bankReference)
  if (!ref) return []
  const candidates = await db.unidentifiedDeposit.findMany({
    where: { amount: new Prisma.Decimal(receipt.amount), valueDate: receipt.date },
    select: { id: true, depositNumber: true, status: true, bankReference: true },
  })
  return candidates.filter((c) => normaliseBankReference(c.bankReference) === ref)
}
