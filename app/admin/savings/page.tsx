import { AdminPermission } from '@/generated/prisma/enums'
import { requireAnyPermission } from '@/lib/authz/guards'
import { ADMIN_NAV_SECTION_PERMISSIONS, hasPermissionInSet } from '@/lib/authz/permissions'
import { getOpenPolicyUpdateDraftSummary } from '@/lib/services/policy-notice.service'
import { summariseSavingsTermRates } from '@/lib/domain/rate-policy'
import { getAllSavingsProducts, getAllUserSavings } from '@/models/admin/query'
import { AdminSavingsClient } from '@/components/admin/AdminSavingsClient'
import { PendingPolicyDraftBanner } from '@/components/admin/PendingPolicyDraftBanner'

interface PageProps {
  searchParams: Promise<{ status?: string; q?: string; page?: string }>
}

const SavingsPage = async ({ searchParams }: PageProps) => {
  const sp = await searchParams
  const actor = await requireAnyPermission(ADMIN_NAV_SECTION_PERMISSIONS.savings)

  const [productsRes, userSavingsRes, openDraft] = await Promise.all([
    getAllSavingsProducts(),
    // P5-03: members' plans are filtered and paged in the database.
    getAllUserSavings({ status: sp.status, search: sp.q, page: sp.page }),
    getOpenPolicyUpdateDraftSummary(),
  ])

  // UF-08: plain values only (no Prisma Decimals) for the client, with the card's rate summary.
  const products = (productsRes.success && productsRes.data ? productsRes.data : []).map((p) => ({
    id: p.id,
    type: p.type,
    title: p.title,
    description: p.description,
    badge: p.badge,
    icon: p.icon,
    isActive: p.isActive,
    rateSummary: summariseSavingsTermRates(p.termRates),
  }))
  const userSavingsPage = userSavingsRes.success && userSavingsRes.data ? userSavingsRes.data : null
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
      <AdminSavingsClient
        products={products}
        userSavings={userSavingsPage?.items ?? []}
        meta={userSavingsPage?.meta ?? { total: 0, page: 1, pageSize: 20, totalPages: 1 }}
        statusFilter={userSavingsPage?.status ?? 'ALL'}
        search={userSavingsPage?.search ?? ''}
        loadError={userSavingsRes.success ? null : 'Could not load members’ savings plans.'}
      />
    </div>
  )
}

export default SavingsPage
