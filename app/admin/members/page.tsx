import MembersData from '@/components/admin/MembersData'
import { Suspense } from 'react'
import PageLoading from '@/components/layout/PageLoading'
import { AdminPermission } from '@/generated/prisma/enums'
import { requireStaffSession } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'

const MembersPage = async () => {
  let canCreateMembers = false
  let canExportMembers = false

  try {
    const actor = await requireStaffSession()
    canCreateMembers = hasPermissionInSet(
      actor.role,
      actor.permissions,
      AdminPermission.MEMBERS_CREATE,
    )
    canExportMembers = hasPermissionInSet(
      actor.role,
      actor.permissions,
      AdminPermission.MEMBERS_READ,
    )
  } catch {
    // Admin layout enforces authentication; fallback keeps buttons hidden.
  }

  return (
    <div className='container mx-auto py-4 md:py-6'>
      <Suspense fallback={<PageLoading />}>
        <MembersData
          canCreateMembers={canCreateMembers}
          canExportMembers={canExportMembers}
        />
      </Suspense>
    </div>
  )
}

export default MembersPage
