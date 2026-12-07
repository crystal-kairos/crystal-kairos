import { AdminPermission } from '@/generated/prisma/enums'
import { requireAnyPermission } from '@/lib/authz/guards'
import { ADMIN_NAV_SECTION_PERMISSIONS, hasPermissionInSet } from '@/lib/authz/permissions'
import { getOpenPolicyUpdateDraftSummary } from '@/lib/services/policy-notice.service'
import { getAllSavingsProducts, getAllUserSavings } from '@/models/admin/query'
import { AdminSavingsClient } from '@/components/admin/AdminSavingsClient'
import { PendingPolicyDraftBanner } from '@/components/admin/PendingPolicyDraftBanner'

const SavingsPage = async () => {
  const actor = await requireAnyPermission(ADMIN_NAV_SECTION_PERMISSIONS.savings)

  const [productsRes, userSavingsRes, openDraft] = await Promise.all([
    getAllSavingsProducts(),
    getAllUserSavings(),
    getOpenPolicyUpdateDraftSummary(),
  ])

  const products = productsRes.success && productsRes.data ? productsRes.data : []
  const userSavings = userSavingsRes.success && userSavingsRes.data ? userSavingsRes.data : []
  const canManagePolicyNotices = hasPermissionInSet(
    actor.role,
    actor.permissions,
    AdminPermission.POLICY_NOTICES_MANAGE,
  )

  return (
    <div className='p-6 w-full space-y-4'>
      {openDraft && (
        <div className='max-w-7xl mx-auto'>
          <PendingPolicyDraftBanner
            draft={openDraft}
            canManagePolicyNotices={canManagePolicyNotices}
          />
        </div>
      )}
      <AdminSavingsClient products={products} userSavings={userSavings as any} />
    </div>
  )
}

export default SavingsPage
