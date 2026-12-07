'use server'

import { revalidatePath } from 'next/cache'
import { AdminPermission } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { validateAmount } from '@/lib/validation/money'
import { approveLoan, disburseLoan, rejectLoan } from '@/lib/services/loans.service'
import { runLoanOfferExpiryJob } from '@/lib/jobs/loan-offers.job'
import { serializeLoanQuote } from '@/lib/loans'

const errorResult = (error: unknown, actionName: string, fallbackMessage: string, context?: Record<string, unknown>) =>
  toActionErrorResult(error, { actionName, fallbackMessage, context })

function revalidateAdminLoan(loanId: string, memberId?: string) {
  try {
    revalidatePath('/admin/loans')
    revalidatePath(`/admin/loans/${loanId}`)
    if (memberId) {
      revalidatePath(`/dashboard/${memberId}/loans`)
      revalidatePath(`/dashboard/${memberId}/loans/${loanId}`)
    }
  } catch {}
}

/**
 * Admin approves a loan (P3-04, D-07). The admin may approve the requested
 * amount and term, or a lower amount / different term, which needs borrower
 * acceptance and guarantor re-consent (D-10). Never automatic.
 */
export const approveLoanAction = async (
  loanId: string,
  approvedAmount: number,
  options: { approvedTermMonths?: number; note?: string } = {},
) => {
  try {
    const actor = await requirePermission(AdminPermission.LOANS_REVIEW)
    const amount = validateAmount(approvedAmount, 'approvedAmount')
    const term =
      options.approvedTermMonths === undefined || options.approvedTermMonths === null
        ? undefined
        : Number(options.approvedTermMonths)
    const result = await approveLoan({
      loanId: String(loanId),
      actor,
      approvedAmount: amount,
      approvedTermMonths: term,
      note: typeof options.note === 'string' ? options.note.slice(0, 500) : undefined,
    })
    revalidateAdminLoan(result.loan.id, result.loan.userId)
    return {
      success: true,
      data: {
        id: result.loan.id,
        status: result.loan.status as string,
        termsChanged: result.termsChanged,
        quote: serializeLoanQuote(result.quote),
      },
    }
  } catch (error) {
    const err = errorResult(error, 'approveLoanAction', 'Failed to approve loan.', { loanId })
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/**
 * Admin rejects a loan with a mandatory reason; reservations are released.
 */
export const rejectLoanAction = async (loanId: string, rejectionReason: string) => {
  try {
    const actor = await requirePermission(AdminPermission.LOANS_REVIEW)
    const loan = await rejectLoan({ loanId: String(loanId), actor, reason: String(rejectionReason ?? '') })
    revalidateAdminLoan(loan.id, loan.userId)
    return { success: true, data: { id: loan.id, status: loan.status as string } }
  } catch (error) {
    const err = errorResult(error, 'rejectLoanAction', 'Failed to reject loan.', { loanId })
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/**
 * Records the offline loan disbursement (ACCEPTED → ACTIVE): amount, value
 * date (schedule anchor), bank reference and evidence. Dual control (A-19):
 * the approver cannot disburse when another eligible staff user exists.
 */
export const disburseLoanAction = async (
  loanId: string,
  input: {
    amount: number
    valueDate: string
    bankReference: string
    evidenceFileId: string
    bankAccountId?: string
  },
) => {
  try {
    const actor = await requirePermission(AdminPermission.LOANS_DISBURSE)
    const amount = validateAmount(input?.amount, 'amount')
    const result = await disburseLoan({
      loanId: String(loanId),
      actor,
      amount,
      valueDate: String(input?.valueDate ?? ''),
      bankReference: String(input?.bankReference ?? ''),
      evidenceFileId: String(input?.evidenceFileId ?? ''),
      bankAccountId: input?.bankAccountId ? String(input.bankAccountId) : undefined,
    })
    revalidateAdminLoan(result.loan.id, result.loan.userId)
    return {
      success: true,
      data: {
        id: result.loan.id,
        status: result.loan.status as string,
        disbursementNumber: result.disbursement.disbursementNumber,
        isReplay: result.isReplay,
      },
    }
  } catch (error) {
    const err = errorResult(error, 'disburseLoanAction', 'Failed to disburse loan.', { loanId })
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/** Runs the offer-expiry job on demand (until P4-04 schedules it). */
export const expireLoanOffersAction = async () => {
  try {
    await requirePermission(AdminPermission.LOANS_REVIEW)
    const result = await runLoanOfferExpiryJob()
    try {
      revalidatePath('/admin/loans')
    } catch {}
    return { success: true, data: result }
  } catch (error) {
    const err = errorResult(error, 'expireLoanOffersAction', 'Failed to expire loan offers.')
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}
