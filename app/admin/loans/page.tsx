import { getAllLoansQuery } from '@/models/admin/query'
import { AdminLoansClient } from '@/components/admin/AdminLoansClient'
import { requireStaffSession } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { AdminPermission } from '@/generated/prisma/enums'

export const metadata = {
  title: 'Loan Management | Admin Dashboard',
}

export default async function AdminLoansPage() {
  const actor = await requireStaffSession()
  const canManageSettings = hasPermissionInSet(actor.role, actor.permissions, AdminPermission.LOAN_SETTINGS_MANAGE)
  const result = await getAllLoansQuery()

  if (!result.success || !result.data) {
    return (
      <div className="p-6 text-red-500">
        Failed to load loans: {result.error}
      </div>
    )
  }

  return <AdminLoansClient loans={result.data as any} canManageSettings={canManageSettings} />
}
