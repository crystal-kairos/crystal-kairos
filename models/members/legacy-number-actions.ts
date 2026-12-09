'use server'

import { revalidatePath } from 'next/cache'
import { assertTargetUserIsMember, requireAnyPermission } from '@/lib/authz/guards'
import { LEGACY_NUMBER_EDIT_PERMISSIONS } from '@/lib/domain/member-overview'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { updateLegacyMembershipNumber } from '@/lib/services/membership-legacy-number.service'

/**
 * UF-10: add, correct or remove a member's old membership number from the member detail page.
 * Staff with `MEMBERS_CREATE` (the closest permission to "edit member"; there is no
 * `MEMBERS_EDIT`) or the OWNER. A blank value removes the number. Audited with old and new value.
 */
export async function updateLegacyMembershipNumberAction(memberId: string, value: string | null) {
  try {
    const actor = await requireAnyPermission(LEGACY_NUMBER_EDIT_PERMISSIONS)
    await assertTargetUserIsMember(memberId)

    const result = await updateLegacyMembershipNumber({
      memberId,
      value: typeof value === 'string' ? value : null,
      actor: { id: actor.id, role: actor.role },
    })

    if (result.changed) {
      try {
        revalidatePath(`/admin/members/${memberId}`)
        revalidatePath('/admin/members')
      } catch {}
    }

    return { success: true as const, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'updateLegacyMembershipNumberAction',
      fallbackMessage: 'Failed to update the old membership number.',
      context: { memberId },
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
