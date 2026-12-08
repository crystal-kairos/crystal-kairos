import { getAllLoansQuery } from '@/models/admin/query'
import { AdminLoansClient } from '@/components/admin/AdminLoansClient'
import { requireStaffSession } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { AdminPermission } from '@/generated/prisma/enums'

export const metadata = {
  title: 'Loan Management | Admin Dashboard',
}

interface PageProps {
  searchParams: Promise<{ status?: string; q?: string; page?: string }>
}

export default async function AdminLoansPage({ searchParams }: PageProps) {
  const actor = await requireStaffSession()
  const canManageSettings = hasPermissionInSet(actor.role, actor.permissions, AdminPermission.LOAN_SETTINGS_MANAGE)
  const sp = await searchParams
  // P5-03: filter and page in the database; the query validates every value from the URL.
  const result = await getAllLoansQuery({ status: sp.status, search: sp.q, page: sp.page })

  if (!result.success || !result.data) {
    return (
      <div className="p-6 text-red-500">
        Failed to load loans: {result.error}
      </div>
    )
  }

  return (
    <AdminLoansClient
      loans={result.data.items}
      meta={result.data.meta}
      counts={result.data.counts}
      statusFilter={result.data.status ?? 'ALL'}
      search={result.data.search}
      canManageSettings={canManageSettings}
    />
  )
}
