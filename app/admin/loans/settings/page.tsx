import { AdminPermission } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { getLoanTermRatesAction } from '@/models/admin/loanSettingsActions'
import { AdminLoanSettingsClient } from '@/components/admin/AdminLoanSettingsClient'

export const metadata = {
  title: 'Loan Settings | Crystal Kairos',
}

const AdminLoanSettingsPage = async () => {
  const actor = await requirePermission(AdminPermission.LOAN_SETTINGS_MANAGE)

  const settingsRes = await getLoanTermRatesAction()
  const initialRates = settingsRes.success && settingsRes.data?.rates ? settingsRes.data.rates : []
  const openDraft = settingsRes.success && settingsRes.data?.openDraft ? settingsRes.data.openDraft : null
  const canManagePolicyNotices = hasPermissionInSet(
    actor.role,
    actor.permissions,
    AdminPermission.POLICY_NOTICES_MANAGE,
  )

  return (
    <div className='p-6 w-full'>
      <AdminLoanSettingsClient
        initialRates={initialRates}
        openDraft={openDraft}
        canManagePolicyNotices={canManagePolicyNotices}
      />
    </div>
  )
}

export default AdminLoanSettingsPage
