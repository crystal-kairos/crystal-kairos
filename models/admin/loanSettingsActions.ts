'use server'

import { prisma } from '@/lib/prisma'
import { revalidatePath } from 'next/cache'
import { AdminPermission, PenaltyCapType, PolicyUpdateStatus } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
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

export const getLoanTermRatesAction = async () => {
  try {
    // Staff with LOAN_SETTINGS_MANAGE only (the settings page is the only caller). Rates are never
    // created here: missing terms are shown empty on the page and set through saveLoanTermRateAction
    // (audited, appended to the policy-update draft); the seed script provides example rates.
    await requirePermission(AdminPermission.LOAN_SETTINGS_MANAGE)

    const activeRates = await getActiveLoanTermRates()
    const openDraft = await prisma.policyUpdateDraft.findFirst({
      where: { status: PolicyUpdateStatus.DRAFT },
      orderBy: { createdAt: 'desc' },
    })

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
