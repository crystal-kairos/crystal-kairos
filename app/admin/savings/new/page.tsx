import { Metadata } from 'next'
import { AdminPermission } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { getOpenPolicyUpdateDraftSummary } from '@/lib/services/policy-notice.service'
import { NewSavingsProductClient } from '@/components/admin/NewSavingsProductClient'
import { PendingPolicyDraftBanner } from '@/components/admin/PendingPolicyDraftBanner'

export const metadata: Metadata = {
  title: 'Create Savings Product | Crystal Kairos Admin',
}

export default async function NewSavingsPage() {
  const actor = await requirePermission(AdminPermission.SAVINGS_MANAGE)
  const openDraft = await getOpenPolicyUpdateDraftSummary()
  const canManagePolicyNotices = hasPermissionInSet(
    actor.role,
    actor.permissions,
    AdminPermission.POLICY_NOTICES_MANAGE,
  )

  return (
    <div className='p-6 w-full space-y-4'>
      {openDraft && (
        <div className='max-w-2xl mx-auto'>
          <PendingPolicyDraftBanner
            draft={openDraft}
            canManagePolicyNotices={canManagePolicyNotices}
          />
        </div>
      )}
      <NewSavingsProductClient />
    </div>
  )
}
