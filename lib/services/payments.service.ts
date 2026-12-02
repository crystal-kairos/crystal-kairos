import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  AllocationStatus,
  AllocationTargetType,
  PaymentComponentType,
  PaymentPeriodStatus,
  PaymentSource,
  PaymentStatus,
  PaymentSubmissionStatus,
  SubmissionPurpose,
} from '@/generated/prisma/client'
import { AppError } from '@/lib/errors/app-error'
import { lockMembers, transition } from '@/lib/db/concurrency'
import { normaliseBankReference } from '@/lib/domain/bank-reference'
import { lockSequence } from '@/lib/db/sequence'
import {
  calculatePaymentAllocation,
  AllocationPeriodItem,
  CalculatedAllocation,
} from '@/lib/services/allocation.service'
import { formatSequentialNumber, nextSequenceAfter } from '@/lib/domain/payment-reference'
import {
  applyLoanAllocation,
  getFeeOutstanding,
  getLoanAllocationPeriods,
  refreshFeeAssessment,
  refreshLoanAfterPayment,
} from '@/lib/services/loans.service'
import { postJournalEntry, reverseJournalEntry } from '@/lib/services/ledger.service'
import { LedgerAccountType } from '@/generated/prisma/enums'
import { recordAuditEvent, AuditAction, AuditOutcome } from '@/lib/services/audit.service'
import {
  applySavingsPlanCapacity,
  onSavingsAllocationsConfirmed,
  onSavingsAllocationsReversed,
  onSavingsSubmissionRejected,
  prepareSavingsTargetsForConfirmation,
  refreshSavingsSubmissionTargets,
} from '@/lib/services/savings.service'
import {
  afterEAjoAllocationsChanged,
  getEAjoContributionCreditAccounts,
} from '@/lib/services/eajo.service'
import { EAjoMemberStatus } from '@/generated/prisma/enums'
import { recalculateLatenessInTx } from '@/lib/services/lateness.service'
import { addDays, formatDateOnly, lagosToday } from '@/lib/domain/dates'

export interface CreatePaymentSubmissionInput {
  memberId: string
  claimedAmount: number | Prisma.Decimal
  paidOn: Date | string
  purpose?: SubmissionPurpose
  receivingBankAccountId?: string
  bankReference?: string
  payerAccountName?: string
  receiptFileId?: string
  fileHash?: string
  narration?: string
  targets: {
    targetType: AllocationTargetType
    targetId: string
    targetPeriodId?: string
    requestedAmount: number | Prisma.Decimal
  }[]
}

export interface ConfirmPaymentSubmissionInput {
  submissionId: string
  confirmedById: string
  confirmedAmount?: number | Prisma.Decimal
  valueDate?: Date | string
  valueDateChangeReason?: string
  allowDuplicateOverride?: boolean
  isOwner?: boolean
}

export interface ReversePaymentInput {
  paymentId: string
  reversedById: string
  reversalReason: string
  isOwner?: boolean
}

/** P3-07: shortest rejection reason accepted (the member must understand what to fix). */
export const MIN_REJECTION_REASON_LENGTH = 5

/** P3-07: a reviewer never confirms or rejects a receipt they submitted themselves. */
function assertNotOwnSubmission(memberId: string, reviewerId: string) {
  if (memberId === reviewerId) {
    throw new AppError('SELF_REVIEW_FORBIDDEN', 'You cannot review your own payment receipt.', {
      statusCode: 403,
    })
  }
}

export { normaliseBankReference } from '@/lib/domain/bank-reference'

/**
 * P3-07 (§2.10): an already CONFIRMED submission that duplicates this one — the same receipt
 * file (hash), or the same bank reference + claimed amount + paid-on date.
 */
export async function findConfirmedDuplicate(
  db: Prisma.TransactionClient | typeof prisma,
  submission: { id: string; fileHash: string | null; bankReference: string | null; claimedAmount: Prisma.Decimal | number; paidOn: Date },
): Promise<{ kind: 'FILE' | 'REFERENCE'; submissionId: string; submissionNumber: string } | null> {
  if (submission.fileHash) {
    const byFile = await db.paymentSubmission.findFirst({
      where: { fileHash: submission.fileHash, status: PaymentSubmissionStatus.CONFIRMED, id: { not: submission.id } },
      select: { id: true, submissionNumber: true },
    })
    if (byFile) return { kind: 'FILE', submissionId: byFile.id, submissionNumber: byFile.submissionNumber }
  }
  const ref = normaliseBankReference(submission.bankReference)
  if (ref) {
    const candidates = await db.paymentSubmission.findMany({
      where: {
        status: PaymentSubmissionStatus.CONFIRMED,
        id: { not: submission.id },
        claimedAmount: submission.claimedAmount,
        paidOn: submission.paidOn,
        bankReference: { not: null },
      },
      select: { id: true, submissionNumber: true, bankReference: true },
    })
    const byRef = candidates.find((c) => normaliseBankReference(c.bankReference) === ref)
    if (byRef) return { kind: 'REFERENCE', submissionId: byRef.id, submissionNumber: byRef.submissionNumber }
  }
  return null
}

/**
 * Creates a member payment submission (§2.10, §3.4.1)
 * Enforces date validations, duplicate detection, and sequential numbering.
 */
export async function createPaymentSubmission(
  input: CreatePaymentSubmissionInput,
  db: typeof prisma = prisma,
) {
  const { memberId, claimedAmount, paidOn, targets } = input
  const numAmount = Number(claimedAmount)

  if (numAmount <= 0 || isNaN(numAmount)) {
    throw new AppError(
      'INVALID_AMOUNT',
      'Claimed payment amount must be greater than zero.',
      { statusCode: 400 },
    )
  }

  const member = await db.user.findUnique({
    where: { id: memberId },
    select: { id: true, isActive: true },
  })

  if (!member || member.isActive === false) {
    throw new AppError(
      'MEMBER_INACTIVE',
      'Payment submission rejected: member account is inactive or not found.',
      { statusCode: 403 },
    )
  }

  const paymentDate = new Date(paidOn)
  if (isNaN(paymentDate.getTime())) {
    throw new AppError('INVALID_DATE', 'Invalid payment date.', {
      statusCode: 400,
    })
  }

  // paidOn cannot be in the future (relative to today)
  const now = new Date()
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999)
  if (paymentDate > todayEnd) {
    throw new AppError(
      'FUTURE_DATE_NOT_ALLOWED',
      'Payment date cannot be in the future.',
      { statusCode: 400 },
    )
  }

  // paidOn cannot be older than maxBackdateDays (default 30)
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
  thirtyDaysAgo.setHours(0, 0, 0, 0)
  if (paymentDate < thirtyDaysAgo) {
    throw new AppError(
      'PAYMENT_DATE_TOO_OLD',
      'Payment date cannot be older than 30 days.',
      { statusCode: 400 },
    )
  }

  let hasDuplicateHashWarning = false
  let hasDuplicateReferenceWarning = false

  // Duplicate detection (§2.10)
  if (input.fileHash) {
    const confirmedWithHash = await db.paymentSubmission.findFirst({
      where: {
        fileHash: input.fileHash,
        status: PaymentSubmissionStatus.CONFIRMED,
      },
      select: { id: true },
    })
    if (confirmedWithHash) {
      throw new AppError(
        'DUPLICATE_PAYMENT',
        'Duplicate receipt detected: This file has already been confirmed in another payment.',
        { statusCode: 409 },
      )
    }

    const pendingWithHash = await db.paymentSubmission.findFirst({
      where: {
        fileHash: input.fileHash,
        status: PaymentSubmissionStatus.SUBMITTED,
      },
      select: { id: true },
    })
    if (pendingWithHash) {
      hasDuplicateHashWarning = true
    }
  }

  const normalisedRef = normaliseBankReference(input.bankReference)
  if (normalisedRef) {
    // P3-07: references match ignoring case, spaces and punctuation.
    const sameAmountDay = await db.paymentSubmission.findMany({
      where: {
        claimedAmount: numAmount,
        paidOn: paymentDate,
        bankReference: { not: null },
        status: { in: [PaymentSubmissionStatus.CONFIRMED, PaymentSubmissionStatus.SUBMITTED] },
      },
      select: { status: true, bankReference: true },
    })
    const matches = sameAmountDay.filter((x) => normaliseBankReference(x.bankReference) === normalisedRef)
    if (matches.some((x) => x.status === PaymentSubmissionStatus.CONFIRMED)) {
      throw new AppError(
        'DUPLICATE_PAYMENT',
        'Duplicate payment detected: A confirmed payment with this bank reference, amount, and date already exists.',
        { statusCode: 409 },
      )
    }
    if (matches.length > 0) {
      hasDuplicateReferenceWarning = true
    }
  }

  // Generate sequential submissionNumber (SUB-000001) under the shared sequence lock, so
  // concurrent submitters cannot pick the same number (runs inside the caller's
  // transaction when one is passed in).
  const createWithNumber = async (client: Prisma.TransactionClient) => {
    await lockSequence(client, 'SUB')
    const last = await client.paymentSubmission.findFirst({
      orderBy: { submissionNumber: 'desc' },
      select: { submissionNumber: true },
    })
    const submissionNumber = formatSequentialNumber('SUB', nextSequenceAfter(last?.submissionNumber))

    return client.paymentSubmission.create({
      data: {
        submissionNumber,
        memberId,
        purpose: input.purpose,
        receivingBankAccountId: input.receivingBankAccountId,
        claimedAmount: numAmount,
        paidOn: paymentDate,
        bankReference: input.bankReference,
        payerAccountName: input.payerAccountName,
        receiptFileId: input.receiptFileId,
        fileHash: input.fileHash,
        narration: input.narration,
        status: PaymentSubmissionStatus.SUBMITTED,
        targets: {
          create: targets.map((t) => ({
            targetType: t.targetType,
            targetId: t.targetId,
            targetPeriodId: t.targetPeriodId,
            requestedAmount: Number(t.requestedAmount),
          })),
        },
      },
      include: {
        targets: true,
      },
    })
  }
  const submission =
    typeof (db as { $transaction?: unknown }).$transaction === 'function'
      ? await db.$transaction((tx) => createWithNumber(tx))
      : await createWithNumber(db as unknown as Prisma.TransactionClient)

  await recordAuditEvent({
    actorId: memberId,
    affectedUserId: memberId,
    action: AuditAction.PAYMENT_SUBMITTED,
    entityType: 'PaymentSubmission',
    entityId: submission.id,
    outcome: AuditOutcome.SUCCESS,
    metadata: {
      submissionNumber: submission.submissionNumber,
      claimedAmount: numAmount,
      paidOn: paymentDate.toISOString(),
      bankReference: input.bankReference,
      targetCount: targets.length,
    },
  })

  return {
    submission,
    warnings: {
      hasDuplicateHashWarning,
      hasDuplicateReferenceWarning,
    },
  }
}

/**
 * Confirms a payment submission atomically under lockMembers (§2.10, §2.12).
 * Applies allocation waterfall, updates periods, posts double-entry journal entry,
 * and updates submission status.
 */
export async function confirmPaymentSubmission(
  input: ConfirmPaymentSubmissionInput,
  db: typeof prisma = prisma,
) {
  const { submissionId, confirmedById } = input

  return db.$transaction(async (tx) => {
    const submission = await tx.paymentSubmission.findUnique({
      where: { id: submissionId },
      include: { targets: true, payment: true },
    })

    if (!submission) {
      throw new AppError('NOT_FOUND', 'Payment submission not found.', {
        statusCode: 404,
      })
    }

    // Idempotent replay: if already confirmed, return existing payment
    if (submission.status === PaymentSubmissionStatus.CONFIRMED && submission.payment) {
      return {
        payment: submission.payment,
        submission,
        isReplay: true,
      }
    }

    if (submission.status !== PaymentSubmissionStatus.SUBMITTED) {
      throw new AppError(
        'INVALID_STATUS',
        `Payment submission is in ${submission.status} status and cannot be confirmed.`,
        { statusCode: 400 },
      )
    }

    // P3-07: nobody reviews their own receipt (staff are never members, D-15, but guard anyway).
    assertNotOwnSubmission(submission.memberId, confirmedById)

    // 1. Advisory Lock for member
    await lockMembers(tx, [submission.memberId])

    // P3-07 (§2.10): confirming a duplicate of an already confirmed payment is blocked — same
    // receipt file, or same bank reference + amount + paid-on date. Only the owner may override.
    const duplicateOverride = input.allowDuplicateOverride === true && input.isOwner === true
    if (!duplicateOverride) {
      const duplicate = await findConfirmedDuplicate(tx, submission)
      if (duplicate) {
        throw new AppError(
          'DUPLICATE_PAYMENT',
          duplicate.kind === 'FILE'
            ? `This receipt file was already confirmed in ${duplicate.submissionNumber}. Only the owner can override.`
            : `A payment with the same bank reference, amount and date was already confirmed (${duplicate.submissionNumber}). Only the owner can override.`,
          { statusCode: 409 },
        )
      }
    }

    const confirmedAmount = input.confirmedAmount !== undefined
      ? Number(input.confirmedAmount)
      : Number(submission.claimedAmount)

    if (confirmedAmount <= 0) {
      throw new AppError(
        'INVALID_AMOUNT',
        'Confirmed amount must be greater than zero.',
        { statusCode: 400 },
      )
    }

    const valueDate = input.valueDate
      ? new Date(input.valueDate)
      : new Date(submission.paidOn)

    if (
      input.valueDate &&
      new Date(input.valueDate).toDateString() !== new Date(submission.paidOn).toDateString() &&
      !input.valueDateChangeReason
    ) {
      throw new AppError(
        'REASON_REQUIRED',
        'A reason is required when changing the payment value date.',
        { statusCode: 400 },
      )
    }

    // 2a. Pre-sync lateness on targeted LOAN and EAJO obligations as of (valueDate - 1 day)
    // so any penalties accrued on >= valueDate are reversed before allocation and any unshielded days < valueDate are accrued.
    const valueDateStr = formatDateOnly(valueDate)
    const preSyncAsOf = addDays(valueDateStr, -1)
    const preSyncedLoanIds = new Set<string>()
    const preSyncedEAjoIds = new Set<string>()
    for (const target of submission.targets) {
      if (target.targetType === AllocationTargetType.LOAN && !preSyncedLoanIds.has(target.targetId)) {
        preSyncedLoanIds.add(target.targetId)
        await recalculateLatenessInTx(tx, {
          obligationType: 'LOAN',
          obligationId: target.targetId,
          asOf: preSyncAsOf,
          actorId: confirmedById,
          excludeSubmissionIds: [submission.id],
          reverseAccrualsAfterAsOf: true,
        })
      } else if (target.targetType === AllocationTargetType.EAJO && !preSyncedEAjoIds.has(target.targetId)) {
        preSyncedEAjoIds.add(target.targetId)
        await recalculateLatenessInTx(tx, {
          obligationType: 'EAJO',
          obligationId: target.targetId,
          asOf: preSyncAsOf,
          actorId: confirmedById,
          excludeSubmissionIds: [submission.id],
          reverseAccrualsAfterAsOf: true,
        })
      }
    }

    // 2. Fetch target periods
    const periodItems: AllocationPeriodItem[] = []

    // Savings (P3-03): activates a PENDING plan on its first deposit (value date = start date)
    // and returns period items (regular) or plan capacities (fixed/staggered).
    const savingsPrep = await prepareSavingsTargetsForConfirmation(tx, {
      memberId: submission.memberId,
      targets: submission.targets,
      valueDate,
      actorId: confirmedById,
    })
    periodItems.push(...savingsPrep.periodItems)

    for (const target of submission.targets) {
      if (target.targetType === AllocationTargetType.LOAN) {
        // P3-04: a period pays that instalment; no period pays the whole loan oldest first
        const loanPeriods = await getLoanAllocationPeriods(tx, {
          memberId: submission.memberId,
          loanId: target.targetId,
          instalmentId: target.targetPeriodId,
        })
        for (const lp of loanPeriods) {
          if (!periodItems.some((p) => p.periodId === lp.periodId)) periodItems.push(lp)
        }
      } else if (target.targetType === AllocationTargetType.SAVINGS) {
        // handled by prepareSavingsTargetsForConfirmation above
      } else if (target.targetType === AllocationTargetType.EAJO && target.targetPeriodId) {
        const period = await tx.eAjoContributionPeriod.findUnique({
          where: { id: target.targetPeriodId },
          include: { eajoMember: { select: { userId: true, status: true } } },
        })
        // P3-05: only the submitting member's own ACTIVE participation can receive the money;
        // anything else (cancelled/completed participant, foreign period) falls through to the wallet.
        if (
          period &&
          period.eajoMember.userId === submission.memberId &&
          period.eajoMember.status === EAjoMemberStatus.ACTIVE
        ) {
          const penaltyDue = Math.max(
            0,
            Number(period.penaltyAssessed) -
              Number(period.penaltyPaid) -
              Number(period.penaltyWaived),
          )
          const principalDue = Math.max(
            0,
            Number(period.contributionDue) - Number(period.contributionPaid) - Number(period.contributionWrittenOff),
          )

          periodItems.push({
            periodId: period.id,
            targetType: 'EAJO',
            targetId: period.eajoMemberId,
            periodNumber: period.periodNumber,
            dueDate: period.dueDate,
            penaltyDue,
            interestDue: 0,
            principalDue,
          })
        }
      } else if (target.targetType === AllocationTargetType.EAJO && !target.targetPeriodId) {
        const memberPart = await tx.eAjoMember.findUnique({
          where: { id: target.targetId },
          include: {
            contributionPeriods: {
              where: { status: { not: PaymentPeriodStatus.COMPLETED } },
              orderBy: { periodNumber: 'asc' },
            },
          },
        })
        if (
          memberPart &&
          memberPart.userId === submission.memberId &&
          memberPart.status === EAjoMemberStatus.ACTIVE
        ) {
          for (const period of memberPart.contributionPeriods) {
            const penaltyDue = Math.max(
              0,
              Number(period.penaltyAssessed) -
                Number(period.penaltyPaid) -
                Number(period.penaltyWaived),
            )
            const principalDue = Math.max(
              0,
              Number(period.contributionDue) - Number(period.contributionPaid) - Number(period.contributionWrittenOff),
            )
            if (penaltyDue + principalDue > 0 && !periodItems.some((p) => p.periodId === period.id)) {
              periodItems.push({
                periodId: period.id,
                targetType: 'EAJO',
                targetId: period.eajoMemberId,
                periodNumber: period.periodNumber,
                dueDate: period.dueDate,
                penaltyDue,
                interestDue: 0,
                principalDue,
              })
            }
          }
        }
      }
    }

    // 2b. Loan application fees (P3-04, A-14) are paid before any period
    const feeAllocations: CalculatedAllocation[] = []
    let amountForPeriods = Math.round(confirmedAmount * 100) / 100
    for (const target of submission.targets) {
      if (target.targetType !== AllocationTargetType.FEE || amountForPeriods <= 0) continue
      const { fee, outstanding } = await getFeeOutstanding(tx, target.targetId)
      if (fee.memberId !== submission.memberId) {
        throw new AppError('INVALID_TARGET', 'The fee does not belong to this member.', { statusCode: 422 })
      }
      const pay = Math.min(amountForPeriods, outstanding.toNumber())
      if (pay > 0) {
        feeAllocations.push({
          targetType: AllocationTargetType.FEE,
          targetId: fee.id,
          periodId: null,
          componentType: PaymentComponentType.FEE,
          amount: pay,
        })
        amountForPeriods = Math.round((amountForPeriods - pay) * 100) / 100
      }
    }

    // 3. Compute allocation waterfall (respecting LOAN -> EAJO -> SAVINGS priority when multiple products are targeted)
    const distinctTargetTypes = new Set(periodItems.map((p) => p.targetType))
    const baseAllocation = calculatePaymentAllocation({
      amount: amountForPeriods,
      memberId: submission.memberId,
      periods: periodItems,
      preserveCrossProductPriority: distinctTargetTypes.size > 1,
    })
    // Savings (P3-03): fixed/staggered plans take the excess up to their capacity.
    const savingsAdjusted = applySavingsPlanCapacity(
      baseAllocation.allocations,
      savingsPrep.planCapacities,
    )
    const allocationResult = {
      ...baseAllocation,
      // P3-04: loan application fees were allocated first
      allocations: [...feeAllocations, ...savingsAdjusted.allocations].filter((a) => a.amount > 0),
      excessToWallet: savingsAdjusted.excessToWallet,
    }

    // 4. Create Payment record
    await lockSequence(tx, 'PAY') // shared with the wallet payment paths
    const lastPayment = await tx.payment.findFirst({
      orderBy: { paymentNumber: 'desc' },
      select: { paymentNumber: true },
    })
    const paymentNumber = formatSequentialNumber('PAY', nextSequenceAfter(lastPayment?.paymentNumber))
    const idempotencyKey = `payment:${submission.id}`

    const payment = await tx.payment.create({
      data: {
        paymentNumber,
        source: PaymentSource.RECEIPT,
        submissionId: submission.id,
        memberId: submission.memberId,
        totalConfirmedAmount: confirmedAmount,
        valueDate,
        status: PaymentStatus.CONFIRMED,
        confirmedById,
        idempotencyKey,
      },
    })

    // 5. Create PaymentAllocation records & update period records
    const createdAllocations = []
    for (const alloc of allocationResult.allocations) {
      const createdAlloc = await tx.paymentAllocation.create({
        data: {
          paymentId: payment.id,
          targetType: alloc.targetType,
          targetId: alloc.targetId,
          periodId: alloc.periodId,
          componentType: alloc.componentType,
          amount: alloc.amount,
          status: AllocationStatus.ACTIVE,
        },
      })
      createdAllocations.push(createdAlloc)

      // Apply to periods
      if (alloc.periodId) {
        if (alloc.targetType === AllocationTargetType.LOAN) {
          // P3-04: balances here; statuses are derived in refreshLoanAfterPayment below
          await applyLoanAllocation(tx, alloc)
        } else if (alloc.targetType === AllocationTargetType.SAVINGS) {
          // Savings periods, lots and balances: onSavingsAllocationsConfirmed below (P3-03)
        } else if (alloc.targetType === AllocationTargetType.EAJO) {
          const updateData: Prisma.EAjoContributionPeriodUpdateInput = {}
          if (alloc.componentType === PaymentComponentType.PENALTY) {
            updateData.penaltyPaid = { increment: alloc.amount }
          } else if (alloc.componentType === PaymentComponentType.CONTRIBUTION) {
            updateData.contributionPaid = { increment: alloc.amount }
          }
          await tx.eAjoContributionPeriod.update({
            where: { id: alloc.periodId },
            data: updateData,
          })
          const refreshed = await tx.eAjoContributionPeriod.findUnique({
            where: { id: alloc.periodId },
          })
          if (
            refreshed &&
            Number(refreshed.contributionPaid) + Number(refreshed.contributionWrittenOff) >= Number(refreshed.contributionDue) &&
            Number(refreshed.penaltyPaid) >=
              Number(refreshed.penaltyAssessed) - Number(refreshed.penaltyWaived)
          ) {
            await tx.eAjoContributionPeriod.update({
              where: { id: alloc.periodId },
              data: { status: PaymentPeriodStatus.COMPLETED },
            })
          }
        }
      }
    }

    // P3-05: e-ajo contributions credit the contribution liability before the participant's
    // payout and the advance receivable after it (§2.8 rule 5, §2.12)
    const eajoCreditAccounts = await getEAjoContributionCreditAccounts(
      tx,
      allocationResult.allocations
        .filter((a) => a.targetType === AllocationTargetType.EAJO)
        .map((a) => a.targetId),
    )

    // 6. Post Double-Entry Journal Entry (§2.12)
    const journalLines: {
      accountType: LedgerAccountType
      debit: number
      credit: number
      memberId?: string
      accountRefType?: string
      accountRefId?: string
    }[] = [
      {
        accountType: LedgerAccountType.COOPERATIVE_CASH,
        debit: confirmedAmount,
        credit: 0,
      },
    ]

    for (const alloc of allocationResult.allocations) {
      let accountType: LedgerAccountType = LedgerAccountType.MEMBER_WALLET_LIABILITY
      if (alloc.targetType === AllocationTargetType.SAVINGS) {
        accountType = LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY
      } else if (alloc.targetType === AllocationTargetType.LOAN) {
        if (alloc.componentType === PaymentComponentType.PRINCIPAL) {
          accountType = LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL
        } else if (alloc.componentType === PaymentComponentType.INTEREST) {
          accountType = LedgerAccountType.LOAN_INTEREST_RECEIVABLE
        } else if (alloc.componentType === PaymentComponentType.PENALTY) {
          accountType = LedgerAccountType.LOAN_PENALTY_RECEIVABLE
        }
      } else if (alloc.targetType === AllocationTargetType.EAJO) {
        if (alloc.componentType === PaymentComponentType.PENALTY) {
          accountType = LedgerAccountType.EAJO_PENALTY_RECEIVABLE
        } else {
          accountType =
            eajoCreditAccounts.get(alloc.targetId) ?? LedgerAccountType.EAJO_CONTRIBUTION_LIABILITY
        }
      } else if (alloc.targetType === AllocationTargetType.FEE) {
        accountType = LedgerAccountType.FEE_INCOME
      }

      journalLines.push({
        accountType,
        debit: 0,
        credit: alloc.amount,
        memberId: submission.memberId,
        accountRefType: alloc.targetType,
        accountRefId: alloc.targetId,
      })
    }

    const journalEntry = await postJournalEntry(tx, {
      sourceType: 'PAYMENT',
      sourceId: payment.id,
      idempotencyKey,
      description: `Payment confirmation for ${submission.submissionNumber}`,
      effectiveDate: valueDate,
      postedById: confirmedById,
      lines: journalLines,
    })

    // Update payment allocations with journalEntryId
    await tx.paymentAllocation.updateMany({
      where: { paymentId: payment.id },
      data: { journalEntryId: journalEntry.id },
    })

    // P3-05: re-derive payout eligibility, guarantee reservation and completion
    await afterEAjoAllocationsChanged(
      tx,
      allocationResult.allocations
        .filter((a) => a.targetType === AllocationTargetType.EAJO)
        .map((a) => a.targetId),
      { actorId: confirmedById },
    )

    // 7. Update PaymentSubmission status (conditional: a receipt is confirmed only once)
    await transition(
      tx.paymentSubmission,
      submission.id,
      PaymentSubmissionStatus.SUBMITTED,
      {
        status: PaymentSubmissionStatus.CONFIRMED,
        confirmedAt: new Date(),
        confirmedById,
        valueDate,
      },
      'This receipt was already reviewed by someone else. Refresh the queue.',
    )
    const updatedSubmission = await tx.paymentSubmission.findUniqueOrThrow({ where: { id: submission.id } })

    // Savings (P3-03): lots, balances, period amounts, forfeiture and statuses.
    await onSavingsAllocationsConfirmed(tx, {
      paymentId: payment.id,
      memberId: submission.memberId,
      valueDate,
      actorId: confirmedById,
    })
    await refreshSavingsSubmissionTargets(tx, submission.id, confirmedById)

    // 7b. P3-04 (after the submission left review, so it no longer shields): derive loan/instalment statuses (completion releases guarantees) and fee status
    const confirmedLoanIds = new Set([
      ...submission.targets
        .filter((t) => t.targetType === AllocationTargetType.LOAN)
        .map((t) => t.targetId),
      ...allocationResult.allocations
        .filter((a) => a.targetType === AllocationTargetType.LOAN)
        .map((a) => a.targetId),
    ])
    const confirmedEAjoIds = new Set([
      ...submission.targets
        .filter((t) => t.targetType === AllocationTargetType.EAJO)
        .map((t) => t.targetId),
      ...allocationResult.allocations
        .filter((a) => a.targetType === AllocationTargetType.EAJO)
        .map((a) => a.targetId),
    ])
    const confirmedSavingsIds = new Set([
      ...submission.targets
        .filter((t) => t.targetType === AllocationTargetType.SAVINGS)
        .map((t) => t.targetId),
      ...allocationResult.allocations
        .filter((a) => a.targetType === AllocationTargetType.SAVINGS)
        .map((a) => a.targetId),
    ])

    for (const loanId of confirmedLoanIds) {
      await refreshLoanAfterPayment(tx, loanId, { actorId: confirmedById, valueDate })
    }
    for (const feeAlloc of feeAllocations) {
      await refreshFeeAssessment(tx, feeAlloc.targetId, confirmedById)
    }

    // 7c. P3-06: Run recalculateLatenessInTx across all touched obligations as of max(lagosToday, valueDate)
    const recalcAsOf = valueDateStr > lagosToday() ? valueDateStr : lagosToday()
    for (const loanId of confirmedLoanIds) {
      await recalculateLatenessInTx(tx, {
        obligationType: 'LOAN',
        obligationId: loanId,
        asOf: recalcAsOf,
        actorId: confirmedById,
      })
    }
    for (const eajoId of confirmedEAjoIds) {
      await recalculateLatenessInTx(tx, {
        obligationType: 'EAJO',
        obligationId: eajoId,
        asOf: recalcAsOf,
        actorId: confirmedById,
      })
    }
    for (const savingsId of confirmedSavingsIds) {
      await recalculateLatenessInTx(tx, {
        obligationType: 'SAVINGS',
        obligationId: savingsId,
        asOf: recalcAsOf,
        actorId: confirmedById,
      })
    }

    await recordAuditEvent(
      {
        actorId: confirmedById,
        affectedUserId: submission.memberId,
        action: AuditAction.PAYMENT_CONFIRMED,
        entityType: 'Payment',
        entityId: payment.id,
        outcome: AuditOutcome.SUCCESS,
        metadata: {
          submissionId: submission.id,
          paymentNumber: payment.paymentNumber,
          totalConfirmedAmount: confirmedAmount,
          claimedAmount: Number(submission.claimedAmount),
          valueDate: valueDate.toISOString(),
          paidOn: new Date(submission.paidOn).toISOString(),
          valueDateChangeReason: input.valueDateChangeReason ?? null,
          duplicateOverride,
          allocationCount: createdAllocations.length,
          excessToWallet: allocationResult.excessToWallet,
        },
      },
      tx,
    )

    return {
      payment,
      allocations: createdAllocations,
      submission: updatedSubmission,
      journalEntry,
    }
  })
}

/**
 * Rejects a payment submission with a mandatory reason (§2.10).
 */
export async function rejectPaymentSubmission(params: {
  submissionId: string
  reviewerId: string
  rejectionReason: string
}) {
  const { submissionId, reviewerId } = params
  const rejectionReason = (params.rejectionReason ?? '').trim()

  // P3-07: a meaningful reason — the member sees it and re-uploads against it.
  if (rejectionReason.length < MIN_REJECTION_REASON_LENGTH) {
    throw new AppError(
      'REJECTION_REASON_REQUIRED',
      `Give the member a clear reason for the rejection (at least ${MIN_REJECTION_REASON_LENGTH} characters).`,
      { statusCode: 400 },
    )
  }

  const submission = await prisma.paymentSubmission.findUnique({
    where: { id: submissionId },
    include: { targets: true },
  })

  if (!submission) {
    throw new AppError('NOT_FOUND', 'Payment submission not found.', {
      statusCode: 404,
    })
  }

  assertNotOwnSubmission(submission.memberId, reviewerId)

  if (submission.status !== PaymentSubmissionStatus.SUBMITTED) {
    throw new AppError(
      'INVALID_STATUS',
      `Payment submission is in ${submission.status} status and cannot be rejected.`,
      { statusCode: 400 },
    )
  }

  // Conditional transition and its audit event in one transaction: two reviewers acting at
  // once cannot both reject, or reject a receipt that is being confirmed.
  const updated = await prisma.$transaction(async (tx) => {
    await transition(
      tx.paymentSubmission,
      submission.id,
      PaymentSubmissionStatus.SUBMITTED,
      {
        status: PaymentSubmissionStatus.REJECTED,
        rejectionReason,
        confirmedAt: new Date(),
        confirmedById: reviewerId,
      },
      'This receipt was already reviewed by someone else. Refresh the queue.',
    )
    await recordAuditEvent(
      {
        actorId: reviewerId,
        affectedUserId: submission.memberId,
        action: AuditAction.PAYMENT_REJECTED,
        entityType: 'PaymentSubmission',
        entityId: submission.id,
        outcome: AuditOutcome.SUCCESS,
        metadata: {
          submissionNumber: submission.submissionNumber,
          rejectionReason,
        },
      },
      tx,
    )
    return tx.paymentSubmission.findUniqueOrThrow({ where: { id: submission.id } })
  })

  // Savings (P3-03): lift the review shield and refresh the targeted periods.
  await onSavingsSubmissionRejected(submission.id, reviewerId)

  // P3-04 & P3-06: the review shield ends; back-fill any missed penalties/forfeitures and re-derive statuses
  const loanIds = new Set(
    submission.targets.filter((t) => t.targetType === AllocationTargetType.LOAN).map((t) => t.targetId),
  )
  const eajoIds = new Set(
    submission.targets.filter((t) => t.targetType === AllocationTargetType.EAJO).map((t) => t.targetId),
  )
  const savingsIds = new Set(
    submission.targets.filter((t) => t.targetType === AllocationTargetType.SAVINGS).map((t) => t.targetId),
  )

  await prisma.$transaction(async (tx) => {
    for (const loanId of loanIds) {
      await recalculateLatenessInTx(tx, {
        obligationType: 'LOAN',
        obligationId: loanId,
        actorId: reviewerId,
      })
    }
    for (const eajoId of eajoIds) {
      await recalculateLatenessInTx(tx, {
        obligationType: 'EAJO',
        obligationId: eajoId,
        actorId: reviewerId,
      })
    }
    for (const savingsId of savingsIds) {
      await recalculateLatenessInTx(tx, {
        obligationType: 'SAVINGS',
        obligationId: savingsId,
        actorId: reviewerId,
      })
    }
  })

  return updated
}

/**
 * Re-upload / resubmission chaining (§2.10, rule 2):
 * Creates a new submission linking to the previous rejected submission, preserving the original.
 */
export async function resubmitPaymentSubmission(
  rejectedSubmissionId: string,
  input: Omit<CreatePaymentSubmissionInput, 'memberId'>,
  db: typeof prisma = prisma,
) {
  const original = await db.paymentSubmission.findUnique({
    where: { id: rejectedSubmissionId },
    select: { id: true, memberId: true, status: true },
  })

  if (!original) {
    throw new AppError('NOT_FOUND', 'Original payment submission not found.', {
      statusCode: 404,
    })
  }

  if (original.status !== PaymentSubmissionStatus.REJECTED) {
    throw new AppError(
      'INVALID_STATUS',
      'Only rejected payment submissions can be resubmitted.',
      { statusCode: 400 },
    )
  }

  const created = await createPaymentSubmission(
    {
      ...input,
      memberId: original.memberId,
    },
    db,
  )

  const updatedSubmission = await db.paymentSubmission.update({
    where: { id: created.submission.id },
    data: { resubmissionOfId: original.id },
    include: { targets: true },
  })

  await recordAuditEvent({
    actorId: original.memberId,
    affectedUserId: original.memberId,
    action: AuditAction.PAYMENT_RESUBMITTED,
    entityType: 'PaymentSubmission',
    entityId: created.submission.id,
    outcome: AuditOutcome.SUCCESS,
    metadata: {
      newSubmissionId: created.submission.id,
      resubmissionOfId: original.id,
    },
  })

  return {
    submission: updatedSubmission,
    warnings: created.warnings,
  }
}

/**
 * Reverses a confirmed payment per §2.10 reversal cascade.
 * Posts reversing journal entries, recomputes periods, marks allocations reversed,
 * and handles audit trails.
 */
export async function reversePayment(
  input: ReversePaymentInput,
  db: typeof prisma = prisma,
) {
  const { paymentId, reversedById, reversalReason, isOwner } = input

  if (!reversalReason || reversalReason.trim().length === 0) {
    throw new AppError('REASON_REQUIRED', 'A reversal reason is required.', {
      statusCode: 400,
    })
  }

  return db.$transaction(async (tx) => {
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      include: { allocations: true },
    })

    if (!payment) {
      throw new AppError('NOT_FOUND', 'Payment not found.', { statusCode: 404 })
    }

    if (payment.status === PaymentStatus.REVERSED) {
      return { payment, isReplay: true }
    }

    // A-13: Reversals older than 30 days or above threshold (500,000 NGN) require OWNER
    const paymentAgeDays =
      (Date.now() - new Date(payment.confirmedAt).getTime()) /
      (1000 * 60 * 60 * 24)
    const isAboveThreshold = Number(payment.totalConfirmedAmount) >= 500000
    if ((paymentAgeDays > 30 || isAboveThreshold) && !isOwner) {
      throw new AppError(
        'OWNER_APPROVAL_REQUIRED',
        'Reversals older than 30 days or for amounts of ₦500,000 and above require owner authority.',
        { statusCode: 403 },
      )
    }

    // Lock member
    await lockMembers(tx, [payment.memberId])

    // 1. Revert period increments from allocations (newest first)
    const reversedAllocations = [...payment.allocations].reverse()
    for (const alloc of reversedAllocations) {
      if (alloc.periodId) {
        if (alloc.targetType === AllocationTargetType.LOAN) {
          const updateData: Prisma.LoanInstalmentUpdateInput = {}
          if (alloc.componentType === PaymentComponentType.PENALTY) {
            updateData.penaltyPaid = { decrement: alloc.amount }
          } else if (alloc.componentType === PaymentComponentType.INTEREST) {
            updateData.interestPaid = { decrement: alloc.amount }
          } else if (alloc.componentType === PaymentComponentType.PRINCIPAL) {
            updateData.principalPaid = { decrement: alloc.amount }
          }
          await tx.loanInstalment.update({
            where: { id: alloc.periodId },
            data: updateData,
          })
          // Mark ONGOING / PARTIALLY_PAID if previously marked PAID
          await tx.loanInstalment.update({
            where: { id: alloc.periodId },
            data: { status: PaymentPeriodStatus.ONGOING },
          })
        } else if (alloc.targetType === AllocationTargetType.SAVINGS) {
          // Savings: onSavingsAllocationsReversed below (P3-03)
        } else if (alloc.targetType === AllocationTargetType.EAJO) {
          const updateData: Prisma.EAjoContributionPeriodUpdateInput = {}
          if (alloc.componentType === PaymentComponentType.PENALTY) {
            updateData.penaltyPaid = { decrement: alloc.amount }
          } else if (alloc.componentType === PaymentComponentType.CONTRIBUTION) {
            updateData.contributionPaid = { decrement: alloc.amount }
          }
          await tx.eAjoContributionPeriod.update({
            where: { id: alloc.periodId },
            data: updateData,
          })
          await tx.eAjoContributionPeriod.update({
            where: { id: alloc.periodId },
            data: { status: PaymentPeriodStatus.ONGOING },
          })
        }
      }
    }

    // 2. Mark allocations as REVERSED
    await tx.paymentAllocation.updateMany({
      where: { paymentId: payment.id },
      data: {
        status: AllocationStatus.REVERSED,
        reversedAt: new Date(),
      },
    })

    // Savings (P3-03): void lots, reverse their accrued interest, recompute balances/periods.
    await onSavingsAllocationsReversed(tx, {
      paymentId: payment.id,
      memberId: payment.memberId,
      actorId: reversedById,
      reason: reversalReason.trim(),
    })

    // 3. Reverse Journal Entry
    const origJournal = await tx.journalEntry.findFirst({
      where: {
        sourceType: { in: ['PAYMENT', 'WALLET_APPLICATION'] },
        sourceId: payment.id,
      },
    })
    if (origJournal) {
      await reverseJournalEntry(tx, {
        originalJournalEntryId: origJournal.id,
        idempotencyKey: `reversal:${payment.id}`,
        reason: reversalReason.trim(),
        postedById: reversedById,
      })
    }

    // P3-05: e-ajo eligibility/reservation follow the remaining allocations
    await afterEAjoAllocationsChanged(
      tx,
      payment.allocations
        .filter((a) => a.targetType === AllocationTargetType.EAJO)
        .map((a) => a.targetId),
      { actorId: reversedById },
    )

    // 4. Update Payment status
    const updatedPayment = await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: PaymentStatus.REVERSED,
        reversedAt: new Date(),
        reversedById,
        reversalReason: reversalReason.trim(),
      },
    })

    // 5. P3-06: Re-evaluate lateness, penalty accruals, forfeitures, and statuses on all affected obligations
    const touchedLoanIds = new Set(
      payment.allocations
        .filter((a) => a.targetType === AllocationTargetType.LOAN)
        .map((a) => a.targetId),
    )
    const touchedEAjoIds = new Set(
      payment.allocations
        .filter((a) => a.targetType === AllocationTargetType.EAJO)
        .map((a) => a.targetId),
    )
    const touchedSavingsIds = new Set(
      payment.allocations
        .filter((a) => a.targetType === AllocationTargetType.SAVINGS)
        .map((a) => a.targetId),
    )

    for (const loanId of touchedLoanIds) {
      await recalculateLatenessInTx(tx, {
        obligationType: 'LOAN',
        obligationId: loanId,
        actorId: reversedById,
        skipStatusRefresh: true,
      })
    }
    for (const eajoId of touchedEAjoIds) {
      await recalculateLatenessInTx(tx, {
        obligationType: 'EAJO',
        obligationId: eajoId,
        actorId: reversedById,
        skipStatusRefresh: true,
      })
    }
    for (const savingsId of touchedSavingsIds) {
      await recalculateLatenessInTx(tx, {
        obligationType: 'SAVINGS',
        obligationId: savingsId,
        actorId: reversedById,
      })
    }

    await recordAuditEvent(
      {
        actorId: reversedById,
        affectedUserId: payment.memberId,
        action: AuditAction.PAYMENT_REVERSED,
        entityType: 'Payment',
        entityId: payment.id,
        outcome: AuditOutcome.SUCCESS,
        metadata: {
          paymentId: payment.id,
          reversalReason: reversalReason.trim(),
          amount: Number(payment.totalConfirmedAmount),
        },
      },
      tx,
    )

    return { payment: updatedPayment }
  })
}
