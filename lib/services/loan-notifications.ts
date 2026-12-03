/**
 * Loan and guarantee notifications (P4-02). Enqueued inside the loan/guarantee transactions
 * through `enqueueNotificationsSafely`, so they commit with the change and never fail it.
 */
import { Prisma } from '@/generated/prisma/client'
import { GuaranteeType, NotificationEventType } from '@/generated/prisma/enums'
import { enqueueNotificationsSafely } from '@/features/notification/notification.service'
import { formatNaira, type DecimalValue } from '@/lib/domain/money'
import { formatDateOnly, toLagosDateString } from '@/lib/domain/dates'

type Tx = Prisma.TransactionClient

async function nameOf(tx: Tx, userId: string) {
  const u = await tx.user.findUnique({ where: { id: userId }, select: { name: true } })
  return u?.name ?? 'A member'
}

export async function enqueueGuarantorConsentRequested(
  tx: Tx,
  params: {
    reservationId: string
    guarantorId: string
    applicantId: string
    kind: 'LOAN' | 'EAJO'
    amount: DecimalValue
    reconsent?: boolean
    termsVersion?: number
  },
) {
  const applicant = await nameOf(tx, params.applicantId)
  const what = params.kind === 'LOAN' ? 'loan' : 'e-ajo advance'
  await enqueueNotificationsSafely(tx, {
    event: params.reconsent
      ? NotificationEventType.GUARANTOR_RECONSENT_REQUESTED
      : NotificationEventType.GUARANTOR_CONSENT_REQUESTED,
    recipientIds: [params.guarantorId],
    title: params.reconsent ? 'Please confirm the new guarantee terms' : 'Guarantee request',
    message: params.reconsent
      ? `The terms of the ${what} you guarantee for ${applicant} changed. Please accept or decline the new terms ` +
        `(up to ${formatNaira(params.amount)} of your savings may be held).`
      : `${applicant} asked you to guarantee a ${what}. Up to ${formatNaira(params.amount)} of your savings would ` +
        'be held while the guarantee lasts. Please accept or decline.',
    link: { member: 'guarantees' },
    dedupeKey: `guarantor-consent:${params.reservationId}:${params.termsVersion ?? 1}`,
    triggeredBy: params.applicantId,
  })
}

export async function enqueueGuarantorDecision(
  tx: Tx,
  params: {
    reservationId: string
    applicantId: string
    guarantorId: string
    guaranteeType: GuaranteeType
    loanId?: string | null
    accepted: boolean
    withdrawn?: boolean
    termsVersion: number
  },
) {
  const guarantor = await nameOf(tx, params.guarantorId)
  const what = params.guaranteeType === GuaranteeType.LOAN ? 'loan' : 'e-ajo application'
  const verb = params.withdrawn ? 'withdrew their guarantee for' : params.accepted ? 'agreed to guarantee' : 'declined to guarantee'
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.GUARANTOR_DECISION,
    recipientIds: [params.applicantId],
    title: params.accepted && !params.withdrawn ? 'Your guarantor agreed' : 'Guarantor update',
    message:
      `${guarantor} ${verb} your ${what}.` +
      (params.accepted && !params.withdrawn ? '' : ' You may need to choose another guarantor.'),
    link: { member: params.guaranteeType === GuaranteeType.LOAN && params.loanId ? `loans/${params.loanId}` : 'eajo' },
    dedupeKey: `guarantor-decision:${params.reservationId}:${params.termsVersion}:${params.withdrawn ? 'withdrawn' : params.accepted ? 'accepted' : 'declined'}`,
    triggeredBy: params.guarantorId,
  })
}

export async function enqueueLoanOfferReady(
  tx: Tx,
  params: {
    loanId: string
    borrowerId: string
    principal: DecimalValue
    termMonths: number
    monthlyInstalment: DecimalValue
    offerExpiresAt: Date
    termsChanged: boolean
    termsVersion: number
    actorId: string
  },
) {
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.LOAN_OFFER_READY,
    recipientIds: [params.borrowerId],
    title: 'Your loan offer is ready',
    message:
      `Your loan was approved: ${formatNaira(params.principal)} over ${params.termMonths} months, ` +
      `about ${formatNaira(params.monthlyInstalment)} a month. ` +
      (params.termsChanged ? 'The terms differ from your application, so your guarantor must also confirm them. ' : '') +
      `Please accept or decline the offer before ${toLagosDateString(params.offerExpiresAt)}.`,
    link: { member: `loans/${params.loanId}` },
    dedupeKey: `loan-offer-ready:${params.loanId}:${params.termsVersion}`,
    triggeredBy: params.actorId,
  })
}

export async function enqueueLoanEnded(
  tx: Tx,
  params: { loanId: string; borrowerId: string; outcome: 'REJECTED' | 'EXPIRED'; reason?: string | null; actorId?: string | null },
) {
  const rejected = params.outcome === 'REJECTED'
  await enqueueNotificationsSafely(tx, {
    event: rejected ? NotificationEventType.LOAN_APPLICATION_DECIDED : NotificationEventType.LOAN_OFFER_EXPIRED,
    recipientIds: [params.borrowerId],
    title: rejected ? 'Loan application not approved' : 'Loan offer expired',
    message: rejected
      ? `Your loan application was not approved.${params.reason ? `\n\nReason: ${params.reason}` : ''}`
      : 'Your loan offer expired because it was not accepted in time. Your guarantor\'s savings are no longer held for it. You can apply again.',
    link: { member: `loans/${params.loanId}` },
    dedupeKey: `loan-ended:${params.loanId}:${params.outcome}`,
    triggeredBy: params.actorId ?? null,
  })
}

export async function enqueueLoanDisbursed(
  tx: Tx,
  params: {
    loanId: string
    borrowerId: string
    amount: DecimalValue
    valueDate: string
    firstDueDate?: Date | null
    actorId: string
  },
) {
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.PAYOUT_DISBURSED,
    recipientIds: [params.borrowerId],
    title: 'Loan paid out',
    message:
      `${formatNaira(params.amount)} of your loan was sent to your bank account on ${params.valueDate}.` +
      (params.firstDueDate ? ` Your first repayment is due on ${formatDateOnly(params.firstDueDate)}.` : ''),
    link: { member: `loans/${params.loanId}` },
    dedupeKey: `loan-disbursed:${params.loanId}`,
    triggeredBy: params.actorId,
  })
}
