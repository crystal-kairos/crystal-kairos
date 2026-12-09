'use server'

import { revalidatePath } from 'next/cache'
import { UserRole } from '@/generated/prisma/enums'
import { requireAnyPermission, requireOwner, type StaffActor } from '@/lib/authz/guards'
import { requireStepUp } from '@/lib/authz/step-up'
import { AppError } from '@/lib/errors/app-error'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import {
  SOCIETY_SETTINGS_FIELDS,
  SOCIETY_SETTINGS_READ_PERMISSIONS,
  getSocietySettingField,
  validateSocietySettingValue,
  type SocietySettingKey,
  type SocietySettingValue,
} from '@/lib/domain/society-settings-fields'
import {
  getSocietySettingInTx,
  getSocietySettings,
  setSocietySettingInTx,
  type SocietySettingsMap,
} from '@/lib/services/society-settings.service'
import { notifyMembersAffectedByBankPolicyTightening } from '@/lib/services/bank-policy-notifications'
import { normaliseBankNamePolicy } from '@/lib/domain/bank-name-policy'
import { prisma } from '@/lib/prisma'

export interface SocietySettingsTabData {
  canEdit: boolean
  values: Partial<Record<SocietySettingKey, SocietySettingValue>>
  updatedAt: Partial<Record<SocietySettingKey, string | null>>
}

export interface SocietySettingUpdateInput {
  key: string
  value: unknown
}

function revalidateSocietySettingPaths() {
  try {
    revalidatePath('/admin/settings')
    revalidatePath('/admin/members')
    revalidatePath('/admin/members/[memberId]', 'page')
    revalidatePath('/admin/profile-changes')
    revalidatePath('/dashboard/[users]', 'layout')
  } catch {
    // Ignored outside a Next.js request (e.g. unit/integration tests)
  }
}

async function loadTabData(canEdit: boolean): Promise<SocietySettingsTabData> {
  const keys = SOCIETY_SETTINGS_FIELDS.map((field) => field.key)
  const snapshots = await getSocietySettings(keys)

  const values: Partial<Record<SocietySettingKey, SocietySettingValue>> = {}
  const updatedAt: Partial<Record<SocietySettingKey, string | null>> = {}

  for (const field of SOCIETY_SETTINGS_FIELDS) {
    const snap = snapshots[field.key]
    values[field.key] = (snap?.value ?? field.defaultValue) as SocietySettingValue
    updatedAt[field.key] = snap?.updatedAt ? snap.updatedAt.toISOString() : null
  }

  return { canEdit, values, updatedAt }
}

async function applyValidatedSettingUpdates(
  owner: StaffActor,
  rawUpdates: readonly SocietySettingUpdateInput[],
): Promise<{
  updatedKeys: SocietySettingKey[]
  bankPolicyAffectedCount: number
  tabData: SocietySettingsTabData
}> {
  if (!Array.isArray(rawUpdates) || rawUpdates.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Provide at least one setting to update.', {
      statusCode: 400,
    })
  }

  // Validate every entry up front so a bad field is reported before anything is written.
  const validated = new Map<SocietySettingKey, SocietySettingValue>()
  const fieldErrors: Record<string, string[]> = {}

  for (const entry of rawUpdates) {
    if (!entry || typeof entry.key !== 'string') {
      throw new AppError('VALIDATION_ERROR', 'Invalid setting update payload.', {
        statusCode: 400,
      })
    }

    const field = getSocietySettingField(entry.key)
    if (!field) {
      throw new AppError(
        'UNKNOWN_SETTING',
        `Unknown or unmanaged society setting: ${entry.key}`,
        { statusCode: 400 },
      )
    }

    const check = validateSocietySettingValue(field, entry.value)
    if (!check.ok) {
      fieldErrors[field.key] = [check.error]
    } else {
      validated.set(field.key, check.value)
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    const firstMessage = Object.values(fieldErrors)[0]?.[0] ?? 'Check the highlighted settings.'
    throw new AppError('VALIDATION_ERROR', firstMessage, {
      statusCode: 422,
      fieldErrors,
    })
  }

  // One transaction for the whole save: every changed setting, its audit event, and any
  // bank-policy-tightening notifications commit together, or nothing changes (UF-05 / UF-09).
  const { updatedKeys, bankPolicyAffectedCount } = await prisma.$transaction(async (tx) => {
    const changed: SocietySettingKey[] = []
    let affectedCount = 0

    for (const [key, nextValue] of validated.entries()) {
      const prevValue = await getSocietySettingInTx(tx, key)
      if (prevValue === nextValue) continue

      await setSocietySettingInTx(
        tx,
        key,
        nextValue as SocietySettingsMap[typeof key],
        owner.id,
        { actorRole: owner.role },
      )
      changed.push(key)

      if (key === 'bankNamePolicy') {
        const affected = await notifyMembersAffectedByBankPolicyTightening(tx, {
          previousPolicy: normaliseBankNamePolicy(prevValue),
          nextPolicy: normaliseBankNamePolicy(nextValue),
          actorId: owner.id,
        })
        affectedCount = affected.length
      }
    }
    return { updatedKeys: changed, bankPolicyAffectedCount: affectedCount }
  })

  if (updatedKeys.length > 0) {
    revalidateSocietySettingPaths()
  }

  const tabData = await loadTabData(true)
  return { updatedKeys, bankPolicyAffectedCount, tabData }
}

/**
 * Loads all society settings managed by the Admin Settings -> Society tab.
 * Readable by staff who can access Settings (OWNER, STAFF_MANAGE or SOCIETY_SETTINGS_MANAGE);
 * only the OWNER receives `canEdit: true`.
 */
export const getSocietySettingsAction = async () => {
  try {
    const actor = await requireAnyPermission([...SOCIETY_SETTINGS_READ_PERMISSIONS])
    const data = await loadTabData(actor.role === UserRole.OWNER)
    return { success: true as const, data }
  } catch (error: unknown) {
    const err = toActionErrorResult(error, {
      actionName: 'getSocietySettingsAction',
      fallbackMessage: 'Failed to load society settings.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/**
 * Updates one managed society setting. OWNER-only with step-up verification; every change
 * is written via `setSocietySetting` and audited with old and new values.
 */
export const updateSocietySettingAction = async (input: SocietySettingUpdateInput) => {
  try {
    const owner = await requireOwner()
    await requireStepUp(owner)
    const { updatedKeys, bankPolicyAffectedCount, tabData } =
      await applyValidatedSettingUpdates(owner, [input])
    return {
      success: true as const,
      data: {
        updatedKeys,
        bankPolicyAffectedCount,
        ...tabData,
      },
    }
  } catch (error: unknown) {
    const err = toActionErrorResult(error, {
      actionName: 'updateSocietySettingAction',
      fallbackMessage: 'Failed to update society setting.',
      context: { key: input?.key },
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/**
 * Updates one or more managed society settings in one step-up-verified action.
 * OWNER-only with step-up verification; each changed key is audited with old and new values.
 */
export const updateSocietySettingsAction = async (updates: SocietySettingUpdateInput[]) => {
  try {
    const owner = await requireOwner()
    await requireStepUp(owner)
    const { updatedKeys, bankPolicyAffectedCount, tabData } =
      await applyValidatedSettingUpdates(owner, updates)
    return {
      success: true as const,
      data: {
        updatedKeys,
        bankPolicyAffectedCount,
        ...tabData,
      },
    }
  } catch (error: unknown) {
    const err = toActionErrorResult(error, {
      actionName: 'updateSocietySettingsAction',
      fallbackMessage: 'Failed to update society settings.',
      context: { keys: Array.isArray(updates) ? updates.map((u) => u?.key) : [] },
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}
