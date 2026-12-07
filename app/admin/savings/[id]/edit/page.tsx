import { AdminPermission } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { getOpenPolicyUpdateDraftSummary } from '@/lib/services/policy-notice.service'
import { EditSavingsProductClient } from '@/components/admin/EditSavingsProductClient'
import { PendingPolicyDraftBanner } from '@/components/admin/PendingPolicyDraftBanner'
import { prisma } from '@/lib/prisma'

const EditSavingsProductPage = async ({
  params,
}: {
  params: Promise<{ id: string }>
}) => {
  const actor = await requirePermission(AdminPermission.SAVINGS_MANAGE)
  const { id } = await params

  const [product, openDraft] = await Promise.all([
    prisma.savingsProduct.findUnique({
      where: { id },
      include: {
        termRates: {
          where: { isActive: true },
          orderBy: { durationMonths: 'asc' },
          select: { durationMonths: true, ratePercent: true },
        },
      },
    }),
    getOpenPolicyUpdateDraftSummary(),
  ])

  if (!product) {
    return <div className='p-12 text-center text-muted-foreground'>Savings Product not found.</div>
  }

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
      <EditSavingsProductClient
        product={{
          id: product.id,
          type: product.type,
          title: product.title,
          description: product.description,
          badge: product.badge,
          icon: product.icon,
          termRates: product.termRates.map((t) => ({
            durationMonths: t.durationMonths,
            ratePercent: Number(t.ratePercent),
          })),
        }}
      />
    </div>
  )
}

export default EditSavingsProductPage
