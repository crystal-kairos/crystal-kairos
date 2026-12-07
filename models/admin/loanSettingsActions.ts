'use server'

import { prisma } from '@/lib/prisma'
import { revalidatePath } from 'next/cache'
import { AdminPermission, PenaltyCapType, PolicyUpdateStatus, UserRole } from '@/generated/prisma/enums'
import {
  requireAuthenticatedSession,
  requirePermission,
} from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import {
  getActiveLoanTermRates,
  setLoanTermRate,
} from '@/lib/services/rate-policy.service'
import { toLagosDateString } from '@/lib/domain/dates'

export interface LoanTermRateDto {
  id?: string
  durationMonths: number
  monthlyInterestPercent: number
  latePenaltyDailyPercent: number
  penaltyCapType: PenaltyCapType
  penaltyCapValue: number
  version: number
  effectiveFrom: string
  effectiveTo: string | null
}

/**
 * Ensures initial default rates (1..12 months) exist if none configured.
 */
async function ensureDefaultRatesSeeded(actorId: string) {
  const count = await prisma.loanTermRate.count()
  if (count === 0) {
    const today = toLagosDateString(new Date())
    for (let m = 1; m <= 12; m++) {
      await prisma.loanTermRate.create({
        data: {
          durationMonths: m,
          monthlyInterestPercent: 5.0,
          latePenaltyDailyPercent: 0.5,
          penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
          penaltyCapValue: 10.0,
          version: 1,
          effectiveFrom: new Date(today),
          effectiveTo: null,
          createdById: actorId,
        },
      })
    }
  }
}

export const getLoanTermRatesAction = async () => {
  try {
    const user = await requireAuthenticatedSession()
    await ensureDefaultRatesSeeded(user.id)

    const activeRates = await getActiveLoanTermRates()
    // Unsent policy-update drafts are internal: only staff see them (this action is callable by
    // any signed-in user, members included).
    const isStaff = user.role === UserRole.OWNER || user.role === UserRole.ADMIN
    const openDraft = isStaff
      ? await prisma.policyUpdateDraft.findFirst({
          where: { status: PolicyUpdateStatus.DRAFT },
          orderBy: { createdAt: 'desc' },
        })
      : null

    return {
      success: true,
      data: {
        rates: activeRates.map((r) => ({
          durationMonths: r.durationMonths,
          monthlyInterestPercent: Number(r.monthlyInterestPercent),
          latePenaltyDailyPercent: Number(r.latePenaltyDailyPercent),
          penaltyCapType: r.penaltyCapType,
          penaltyCapValue: Number(r.penaltyCapValue),
          version: r.version,
          effectiveFrom: toLagosDateString(r.effectiveFrom),
          effectiveTo: r.effectiveTo ? toLagosDateString(r.effectiveTo) : null,
        })),
        openDraft: openDraft
          ? {
              id: openDraft.id,
              title: openDraft.title,
              changesCount: Array.isArray(openDraft.changes)
                ? openDraft.changes.length
                : 0,
            }
          : null,
      },
    }
  } catch (error: unknown) {
    const err = toActionErrorResult(error, {
      actionName: 'getLoanTermRatesAction',
      fallbackMessage: 'Failed to fetch loan term rates',
    })
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

export const saveLoanTermRateAction = async (data: {
  durationMonths: number
  monthlyInterestPercent: number
  latePenaltyDailyPercent: number
  penaltyCapType: PenaltyCapType
  penaltyCapValue: number
  effectiveFrom: string
}) => {
  try {
    const actor = await requirePermission(AdminPermission.LOAN_SETTINGS_MANAGE)

    const created = await setLoanTermRate(actor.id, {
      durationMonths: data.durationMonths,
      monthlyInterestPercent: data.monthlyInterestPercent,
      latePenaltyDailyPercent: data.latePenaltyDailyPercent,
      penaltyCapType: data.penaltyCapType,
      penaltyCapValue: data.penaltyCapValue,
      effectiveFrom: data.effectiveFrom,
    })

    try {
      revalidatePath('/admin/loans')
      revalidatePath('/admin/loans/settings')
      revalidatePath('/admin/policy-updates')
    } catch {}

    return {
      success: true,
      data: {
        id: created.id,
        durationMonths: created.durationMonths,
        version: created.version,
      },
    }
  } catch (error: unknown) {
    const err = toActionErrorResult(error, {
      actionName: 'saveLoanTermRateAction',
      fallbackMessage: 'Failed to save loan term rate',
      context: { durationMonths: data.durationMonths },
    })
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}
